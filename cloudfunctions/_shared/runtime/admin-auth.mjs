import crypto from 'node:crypto';
import { canonicalJson } from '../validation-core.mjs';

const SERVER = new Set(['wx_scf', 'scf', 'tcb_sdk', 'tcb_admin', 'tcb-iam-admin', 'cam_invoke', 'server']);
const required = (v) => typeof v === 'string' && v.trim().length > 0;

// Inspect all nested platform evidence, including request metadata and HTTP headers.
// Bound traversal and reject malformed/cyclic context instead of ignoring it.
function serverEvidence(ctx, depth = 0, budget = { remaining: 2048 }) {
  if (!ctx || typeof ctx !== 'object' || depth > 8) return false;
  for (const [name, value] of Object.entries(ctx)) {
    if (--budget.remaining < 0) return false;
    const key = name.replace(/[-_]/g, '').toUpperCase();
    if (key.endsWith('OPENID')) return false;
    if (['SOURCE', 'WXSOURCE', 'TCBSOURCE', 'XWXSOURCE', 'REQUESTSOURCE'].includes(key)) {
      if (!required(value) || !value.split(',').every(t => SERVER.has(t.trim().toLowerCase()))) return false;
    }
    if (['WXCONTEXT','REQUESTWXCONTEXT','TCBCONTEXT','CLIENTCONTEXT','HEADERS'].includes(key) &&
        value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value))) return false;
    if (value && typeof value === 'object' && !serverEvidence(value, depth + 1, budget)) return false;
  }
  return true;
}

// A request proof is additional evidence only. Never derive IAM identity from the payload.
export function createRuntimeVerifyAdminCaller({ env = process.env, clock = Date.now } = {}) {
  const principals = new Set((env.FLORA_PUBLISH_ALLOWED_PRINCIPALS || '').split(',').map(s => s.trim()).filter(Boolean));
  const secret = env.FLORA_PUBLISH_ADMIN_SECRET?.trim();
  const enforce = env.FLORA_PUBLISH_REQUIRE_ADMIN_SECRET;
  return (context, event) => {
    const iam = context?.iamAuth;
    if (iam?.verifiedByPlatform !== true || iam.channel !== 'tcb-iam-admin' || !principals.has(iam.principal)) return false;
    if (!serverEvidence(context) || !serverEvidence(env)) return false;
    if (enforce !== undefined && !['true','false'].includes(enforce)) return false;
    if (!secret) return enforce !== 'true' && env.FLORA_PUBLISH_ADMIN_SECRET === undefined && event?.proof === undefined;
    const { proof, ...request } = event || {};
    if (!proof || !Number.isSafeInteger(proof.timestamp) || Math.abs(clock() - proof.timestamp) > 60000 ||
        typeof proof.mac !== 'string' || !/^[a-f0-9]{64}$/.test(proof.mac) ||
        Object.keys(proof).some(k => !['mac','timestamp'].includes(k))) return false;
    const mac = crypto.createHmac('sha256', secret).update(canonicalJson({ request, timestamp: proof.timestamp })).digest();
    return crypto.timingSafeEqual(mac, Buffer.from(proof.mac, 'hex'));
  };
}
