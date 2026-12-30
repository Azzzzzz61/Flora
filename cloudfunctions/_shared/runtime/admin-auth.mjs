import crypto from 'node:crypto';
import { canonicalJson } from '../validation-core.mjs';

const SERVER = new Set(['wx_scf', 'scf', 'tcb_sdk', 'tcb_admin', 'tcb-iam-admin', 'cam_invoke', 'server']);
const required = (v) => typeof v === 'string' && v.trim().length > 0;

// Inspect all nested platform evidence, including request metadata and HTTP headers.
// Bound traversal and reject malformed/cyclic context instead of ignoring it.
function serverEvidence(ctx, v2 = false, depth = 0, budget = { remaining: 2048 }) {
  if (!ctx || typeof ctx !== 'object' || depth > 8) return false;
  for (const [name, value] of Object.entries(ctx)) {
    if (--budget.remaining < 0) return false;
    const key = name.replace(/[-_]/g, '').toUpperCase();
    if (key.endsWith('OPENID')) return false;
    if (v2 && typeof value === 'string' && /\bwx_(client|devtools|http|miniprogram)\b/i.test(value)) return false;
    if (['SOURCE', 'WXSOURCE', 'TCBSOURCE', 'XWXSOURCE', 'REQUESTSOURCE'].includes(key) ||
        (v2 && ['XTCBSOURCE', 'TRIGGERSRC', 'XSOURCE'].includes(key))) {
      if (v2 && value === 'tcbgw') continue;
      if (!required(value) || !value.split(',').every(t => SERVER.has(t.trim().toLowerCase()))) return false;
    }
    if (['WXCONTEXT','REQUESTWXCONTEXT','TCBCONTEXT','CLIENTCONTEXT','HEADERS'].includes(key) &&
        value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value))) return false;
    if (value && typeof value === 'object' && !serverEvidence(value, v2, depth + 1, budget)) return false;
  }
  return true;
}

// Header-only secret. Neither context nor its headers ever enter the business payload.
function verifyV2(context, env, principals, secret) {
  const headers = context?.httpContext?.headers;
  const ext = context?.extendedContext;
  if (headers?.['x-administrator'] !== 'true' || headers['x-usertype'] !== 'B_SIDE_USER' ||
      !required(ext?.uin) || !principals.has(ext.uin) || !required(env.FLORA_ENV_ID) ||
      (ext.namespace !== undefined && ext.namespace !== env.FLORA_ENV_ID) ||
      !required(secret) || secret.length < 32 || !serverEvidence(context, true)) return false;
  for (const source of [ext.environment, context.environment]) {
    if (source === undefined) continue;
    if (!source || typeof source !== 'object' || Array.isArray(source) ||
        (source.TCB_ENV !== undefined && source.TCB_ENV !== env.FLORA_ENV_ID)) return false;
  }
  const supplied = headers['x-flora-admin-secret'];
  if (!required(supplied)) return false;
  const digest = value => crypto.createHash('sha256').update(value).digest();
  return crypto.timingSafeEqual(digest(secret), digest(supplied));
}

// A request proof is additional evidence only. Never derive IAM identity from the payload.
export function createRuntimeVerifyAdminCaller({ env = process.env, clock = Date.now } = {}) {
  const principals = new Set((env.FLORA_PUBLISH_ALLOWED_PRINCIPALS || '').split(',').map(s => s.trim()).filter(Boolean));
  const secret = env.FLORA_PUBLISH_ADMIN_SECRET?.trim();
  const enforce = env.FLORA_PUBLISH_REQUIRE_ADMIN_SECRET;
  return (context, event) => {
    if (enforce !== undefined && !['true','false'].includes(enforce)) return false;
    const channel = context?.httpContext !== undefined || context?.extendedContext !== undefined ||
      env.TENCENTCLOUD_RUNENV === 'CBF' ? 'cloudbase-v2-admin' : 'tcb-iam-admin';
    if (channel === 'cloudbase-v2-admin') return verifyV2(context, env, principals, secret);
    const iam = context?.iamAuth;
    if (iam?.verifiedByPlatform !== true || iam.channel !== 'tcb-iam-admin' || !principals.has(iam.principal)) return false;
    if (!serverEvidence(context) || !serverEvidence(env)) return false;
    // 来信可能包含联系方式，旧 IAM 通道也必须有独立签名，不能降级为单因子。
    if (typeof event?.op === 'string' && event.op.trim().startsWith('feedback.admin.') &&
        (!secret || secret.length < 32 || !serverEvidence(context, true))) return false;
    if (!secret) return enforce !== 'true' && env.FLORA_PUBLISH_ADMIN_SECRET === undefined && event?.proof === undefined;
    const { proof, ...request } = event || {};
    if (!proof || !Number.isSafeInteger(proof.timestamp) || Math.abs(clock() - proof.timestamp) > 60000 ||
        typeof proof.mac !== 'string' || !/^[a-f0-9]{64}$/.test(proof.mac) ||
        Object.keys(proof).some(k => !['mac','timestamp'].includes(k))) return false;
    const mac = crypto.createHmac('sha256', secret).update(canonicalJson({ request, timestamp: proof.timestamp })).digest();
    return crypto.timingSafeEqual(mac, Buffer.from(proof.mac, 'hex'));
  };
}
