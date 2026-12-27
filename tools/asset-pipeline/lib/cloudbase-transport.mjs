import { retryHttp } from '../../../cloudfunctions/_shared/runtime/http-retry.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../../../cloudfunctions/_shared/validation-core.mjs';
import { writableStorageV2 } from '../../../cloudfunctions/_shared/runtime/storage-v2-write.mjs';
import { resolveRepoRoot } from './paths.mjs';

/**
 * Flora CloudBase 发布端受控传输层（tools/asset-pipeline/lib/cloudbase-transport.mjs）
 *
 * 严格遵循 Phase C G3 与 cloudbase-arch-contract.md §3：
 * - 仅在 `sync-cloudbase.mjs --apply` 路径中按需加载（`--dry-run` 零加载、零读 `.env`、零网络）；
 * - 轻量零依赖 `.env` 读取器（显式文件或仓库根 `.env.cloudbase.local` / `.env`，绝不覆盖已有 process.env，绝不打印密钥）；
 * - 发任何请求前强制校验目标 envId 命中 FLORA_ALLOWED_ENVS 白名单；
 * - callAdmin(op, input)：通过 Function V2、@cloudbase/node-sdk 或标准 TC3-HMAC-SHA256 签名调用 `flora-catalog-publish`
 *   （绝不走公网匿名 HTTP）；
 * - uploadStaging(key, buffer, meta)：API Key 走 Storage V2，CAM 优先走 plan 返回的单对象预签名 HTTPS PUT，
 *   否则走最小权限 COS PutObject 至 `staging/${key}`，带精确 Content-Type 与本地字节 SHA-256 校验。
 */

const SAFE_ENV_REGEX = /^[a-z0-9][a-z0-9-]{1,63}$/;
const SAFE_COS_BUCKET_REGEX = /^[a-z0-9][a-z0-9-]{2,63}$/;
const SAFE_REGION_REGEX = /^[a-z]{2}-[a-z0-9-]+$/;
const OBJECT_KEY_REGEX = /^objects\/[0-9a-f]{64}\.(?:json|webp|jpg)$/;
const ALLOWED_CONTENT_TYPES = new Set(['application/json', 'image/webp', 'image/jpeg']);

/**
 * 轻量零依赖 .env 解析器：不覆盖 baseEnv 已有键，绝不输出敏感值
 */
export function parseDotEnvText(text) {
  const parsed = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const stripped = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIdx = stripped.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = stripped.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = stripped.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    parsed[key] = val;
  }
  return parsed;
}

export function loadRepoDotEnv({ repoRoot = resolveRepoRoot(), baseEnv = process.env, envFilePath = '' } = {}) {
  const merged = { ...baseEnv };
  // Select one credentials profile. Never fill gaps from a second deployment.
  const files = envFilePath ? [envFilePath] : ['.env.cloudbase.local', '.env'].map(name => path.join(repoRoot, name));
  try {
    for (const file of files) {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat && !envFilePath) continue;
      if (!stat?.isFile()) throw new Error();
      const parsed = parseDotEnvText(fs.readFileSync(file, 'utf8'));
      for (const [k, v] of Object.entries(parsed)) {
        if (merged[k] === undefined) merged[k] = v;
      }
      break;
    }
  } catch { throw new Error('[CONFIG_UNVERIFIED]'); }
  return merged;
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function hmacSha256(key, msg, encoding) {
  const h = crypto.createHmac('sha256', key).update(msg);
  return encoding ? h.digest(encoding) : h.digest();
}

function hmacSha1Hex(key, msg) {
  return crypto.createHmac('sha1', key).update(msg).digest('hex');
}

function sha1Hex(input) {
  return crypto.createHash('sha1').update(input).digest('hex');
}

/**
 * 标准腾讯云 API v3 (TC3-HMAC-SHA256) 请求签名
 */
export function signTc3Request({
  secretId,
  secretKey,
  service,
  host,
  action,
  version,
  region,
  payload,
  timestamp = Math.floor(Date.now() / 1000),
}) {
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const bodyStr = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const hashedPayload = sha256Hex(bodyStr);
  const contentType = 'application/json; charset=utf-8';
  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\nx-tc-action:${action.toLowerCase()}\n`;
  const signedHeaders = 'content-type;host;x-tc-action';
  const canonicalRequest = [
    'POST',
    '/',
    '',
    canonicalHeaders,
    signedHeaders,
    hashedPayload,
  ].join('\n');

  const credentialScope = `${date}/${service}/tc3_request`;
  const stringToSign = [
    'TC3-HMAC-SHA256',
    String(timestamp),
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const secretDate = hmacSha256(`TC3${secretKey}`, date);
  const secretService = hmacSha256(secretDate, service);
  const secretSigning = hmacSha256(secretService, 'tc3_request');
  const signature = hmacSha256(secretSigning, stringToSign, 'hex');
  const authValue = `TC3-HMAC-SHA256 Credential=${secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers = {
    'Content-Type': contentType,
    Host: host,
    'X-TC-Action': action,
    'X-TC-Version': version,
    'X-TC-Timestamp': String(timestamp),
    'X-TC-Region': region,
  };
  headers['Authorization'] = authValue;
  return { headers, body: bodyStr };
}

/**
 * 标准腾讯云 COS XML API PutObject 签名（最小权限单对象写入）
 */
// COS XML PUT canonicalization, https://cloud.tencent.com/document/product/436/7778
export function canonicalCosPut(pathname, headers) {
  const sorted = Object.keys(headers).sort();
  const encoded = sorted.map(k => k + '=' + encodeURIComponent(headers[k])
    .replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('&');
  return { httpString: `put\n${pathname}\n\n${encoded}\n`, headerList: sorted.join(';') };
}

export function signCosPutRequest({
  secretId,
  secretKey,
  bucket,
  region,
  objectPath,
  contentType,
  nowSec = Math.floor(Date.now() / 1000),
  expiresSec = 300,
  sessionToken,
}) {
  const host = `${bucket}.cos.${region}.myqcloud.com`;
  const keyTime = `${nowSec};${nowSec + expiresSec}`;
  const signKey = hmacSha1Hex(secretKey, keyTime);
  const normalizedPath = `/${objectPath.replace(/^\/+/, '')}`;
  const signed = { 'content-type': contentType, host, 'x-cos-forbid-overwrite': 'true',
    ...(sessionToken ? { 'x-cos-security-token': sessionToken } : {}) };
  const { headerList, httpString } = canonicalCosPut(normalizedPath, signed);
  const stringToSign = `sha1\n${keyTime}\n${sha1Hex(httpString)}\n`;
  const signature = hmacSha1Hex(signKey, stringToSign);
  const authValue = [
    'q-sign-algorithm=sha1',
    `q-ak=${secretId}`,
    `q-sign-time=${keyTime}`,
    `q-key-time=${keyTime}`,
    `q-header-list=${headerList}`,
    'q-url-param-list=',
    `q-signature=${signature}`,
  ].join('&');

  const headers = signed;
  headers['Authorization'] = authValue;
  return { url: `https://${host}${normalizedPath}`, headers };
}

/**
 * 校验并提取发布传输层配置（未命中 FLORA_ALLOWED_ENVS 白名单直接阻断）
 */
export function resolveCloudbaseTransportConfig(options = {}) {
  const env = options.envVars
    ? { ...options.envVars }
    : loadRepoDotEnv({
      repoRoot: options.repoRoot || resolveRepoRoot(),
      baseEnv: options.baseEnv || process.env,
      envFilePath: options.envFilePath || '',
    });

  const envId = String(options.env || env.FLORA_ENV_ID || '').trim();
  if (!SAFE_ENV_REGEX.test(envId)) {
    throw new Error('[CONFIG_UNVERIFIED] 目标 FLORA_ENV_ID 缺失或格式不合法');
  }

  const allowedEnvs = String(env.FLORA_ALLOWED_ENVS || '').split(',').map((s) => s.trim()).filter(Boolean);

  if (allowedEnvs.length === 0 || !allowedEnvs.includes(envId)) {
    throw new Error('[ENV_NOT_AUTHORIZED] 目标环境未命中 FLORA_ALLOWED_ENVS 授权白名单，拒绝执行任何云端请求');
  }

  // Each credentials profile authorizes exactly one deployment tuple.
  const stagingBucket = env.FLORA_STAGING_BUCKET?.trim();
  const cosBucket = env.FLORA_COS_BUCKET?.trim();
  const cosRegion = env.FLORA_COS_REGION?.trim();
  const publishFunctionName = env.FLORA_PUBLISH_FUNCTION?.trim();
  const apiKey = env.CLOUDBASE_APIKEY?.trim();
  if (envId !== env.FLORA_ENV_ID?.trim() || stagingBucket !== 'staging' || publishFunctionName !== 'flora-catalog-publish' ||
      (!apiKey && (!cosBucket || !SAFE_COS_BUCKET_REGEX.test(cosBucket) ||
        !cosRegion || !SAFE_REGION_REGEX.test(cosRegion) || env.FLORA_COS_VERSIONING !== 'disabled')) ||
      Object.entries({ cosBucket, cosRegion, stagingBucket, publishFunctionName }).some(([k,v]) => k in options && options[k] !== v)) {
    throw new Error('[CONFIG_UNVERIFIED] 未授权的发布目标');
  }
  const secretId = String(env.TENCENT_SECRET_ID || '').trim();
  const secretKey = String(env.TENCENT_SECRET_KEY || '').trim();
  const adminSecret = String(env.FLORA_PUBLISH_ADMIN_SECRET || '').trim();
  if (env.FLORA_PUBLISH_REQUIRE_ADMIN_SECRET !== undefined && !['true', 'false'].includes(env.FLORA_PUBLISH_REQUIRE_ADMIN_SECRET)) {
    throw new Error('[CONFIG_UNVERIFIED]');
  }
  if ((env.FLORA_PUBLISH_REQUIRE_ADMIN_SECRET === 'true' || env.FLORA_PUBLISH_ADMIN_SECRET !== undefined) && !adminSecret) {
    throw new Error('[CONFIG_UNVERIFIED]');
  }
  const sessionToken = env.TENCENT_SESSION_TOKEN?.trim();

  if (apiKey && (adminSecret.length < 32 || /[\r\n]/.test(adminSecret) || /\s/.test(apiKey))) {
    throw new Error('[CONFIG_UNVERIFIED]');
  }
  if (!apiKey && !options.allowMissingCredentials) {
    if (!secretId || !secretKey) {
      throw new Error('[CONFIG_UNVERIFIED] 缺少腾讯云最小权限 CAM 凭据（请配置根 .env 中的 TENCENT_SECRET_ID 与 TENCENT_SECRET_KEY）');
    }
  }

  return {
    envId,
    allowedEnvs, sessionToken, apiKey,
    cosBucket,
    cosRegion,
    stagingBucket,
    secretId,
    secretKey,
    adminSecret,
    publishFunctionName,
  };
}

function assertValidUploadTarget(key, buffer, meta = {}) {
  if (typeof key !== 'string' || !OBJECT_KEY_REGEX.test(key)) {
    throw new Error(`[INVALID_UPLOAD_KEY] 非法发布对象键`);
  }
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const actualSha = sha256Hex(buf);
  if (key.slice(8,72) !== actualSha || (meta.sha256 && actualSha !== meta.sha256)) {
    throw new Error(`[UPLOAD_SHA_MISMATCH] 本地对象摘要不匹配`);
  }
  if (typeof meta.bytes === 'number' && buf.length !== meta.bytes) {
    throw new Error(`[UPLOAD_SIZE_MISMATCH] 本地对象字节数不匹配`);
  }
  const contentType = meta.contentType || (key.endsWith('.json') ? 'application/json' : (key.endsWith('.webp') ? 'image/webp' : 'image/jpeg'));
  if (!ALLOWED_CONTENT_TYPES.has(contentType) || contentType !== (key.endsWith('.json') ? 'application/json' : key.endsWith('.jpg') ? 'image/jpeg' : 'image/webp')) {
    throw new Error(`[INVALID_CONTENT_TYPE] 不支持的上传 MIME 类型`);
  }
  return { buf, actualSha, contentType };
}

function assertSafePresignedUrl(raw, cfg, path) {
  const expected = 'https://' + cfg.cosBucket + '.cos.' + cfg.cosRegion + '.myqcloud.com/' + path;
  const reject = () => { throw new Error('[INVALID_PRESIGNED_URL]'); };
  if (!raw.startsWith(expected + '?') || raw.includes('#') || /\s/.test(raw)) reject();
  let parsed;
  try { parsed = new URL(raw); } catch { reject(); }
  const q = parsed.searchParams;
  const allowed = ['q-sign-algorithm','q-ak','q-sign-time','q-key-time','q-header-list','q-url-param-list','q-signature','x-cos-security-token'];
  for (const key of q.keys()) if (!allowed.includes(key) || q.getAll(key).length !== 1) reject();
  const times = q.get('q-sign-time')?.split(';').map(Number);
  const now = Math.floor(Date.now()/1000);
  if (q.get('q-sign-algorithm') !== 'sha1' || !q.get('q-ak') || !/^[a-f0-9]{40}$/.test(q.get('q-signature') || '') ||
      q.get('q-header-list') !== 'content-type;host;x-cos-forbid-overwrite' || q.get('q-url-param-list') !== '' ||
      !times || times.length !== 2 || !times.every(Number.isSafeInteger) || times[0] > now || times[1] <= now ||
      times[1] - times[0] > 300 || q.get('q-key-time') !== q.get('q-sign-time')) reject();
  return parsed.href;
}

function safeResponse(res) {
  if (!Number.isInteger(res?.code)) throw new Error('[ADMIN_CALL_FAILED]');
  if (res.code !== 0) return { code: res.code, message: '发布请求失败', data: null };
  return { code: 0, data: res.data };
}

/**
 * 构造 CloudBase 受控发布传输层（供 sync-cloudbase.mjs --apply 使用）
 */
export function createCloudbaseAdminTransport(options = {}) {
  const cfg = resolveCloudbaseTransportConfig({
    ...options,
    allowMissingCredentials: Boolean(options.tcbClient || options.fetchImpl),
  });
  let retries = 0;
  const retry = {
    sleep: options.sleep, random: options.random, replayTimeout: false,
    onRetry() { retries++; options.onRetry?.(); },
  };
  const storage = cfg.apiKey && writableStorageV2({
    envId: cfg.envId, apiKey: cfg.apiKey, fetchImpl: options.fetchImpl, ...retry,
  });
  async function fetchFn(url, init, op, consume = response => response, waitForRetry) {
    const send = () => (options.fetchImpl || globalThis.fetch)(url, {
      ...init, redirect: 'manual', signal: AbortSignal.timeout(op ? 125000 : 30000),
    });
    async function accept(resp) {
      if (!Number.isInteger(resp.status) || !resp.ok || resp.redirected || resp.status < 200 || resp.status >= 300) {
        await resp.body?.cancel();
        throw new Error();
      }
      return consume(resp);
    }
    try {
      // 同步客户端对分片统一计数和退避，避免网络重试与业务重试相乘。
      if (waitForRetry && ['catalog.admin.probe', 'catalog.admin.promote', 'catalog.admin.cleanup'].includes(op)) {
        return await retryHttp(send, { ...retry, sleep: waitForRetry, onRetry: undefined }, accept);
      }
      // Never blindly replay an ambiguous head mutation. The CLI reconciles it via status.
      return ['catalog.admin.planPart', 'catalog.admin.plan', 'catalog.admin.probe', 'catalog.admin.promote', 'catalog.admin.cleanup', 'catalog.admin.status'].includes(op)
        ? await retryHttp(send, retry, accept) : await accept(await send());
    } catch { throw new Error('[TRANSPORT_FAILED]'); }
  }

  function assertEnvAuthorizedBeforeRequest() {
    if (!cfg.allowedEnvs.includes(cfg.envId)) {
      throw new Error('[ENV_NOT_AUTHORIZED] 目标环境未命中 FLORA_ALLOWED_ENVS 白名单');
    }
  }

  return {
    get retryCount() { return retries; },
    config: Object.freeze({
      envId: cfg.envId,
      cosBucket: cfg.cosBucket,
      cosRegion: cfg.cosRegion,
      stagingBucket: cfg.stagingBucket,
      publishFunctionName: cfg.publishFunctionName,
    }),

    async callAdmin(op, input, waitForRetry) {
      assertEnvAuthorizedBeforeRequest();
      const envelope = {
        apiVersion: 1,
        op,
        input,
      };

      if (input?.env !== cfg.envId) throw new Error('[ENV_NOT_AUTHORIZED]');
      if (cfg.apiKey) {
        const url = `https://${cfg.envId}.api.tcloudbasegateway.com/v1/functions/${cfg.publishFunctionName}`;
        try {
          const result = await fetchFn(url, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cfg.apiKey}`, 'X-Flora-Admin-Secret': cfg.adminSecret,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(envelope),
          }, op, resp => resp.json(), waitForRetry);
          return safeResponse(result?.result ?? result);
        } catch { throw new Error('[ADMIN_CALL_FAILED]'); }
      }
      if (cfg.adminSecret) {
        const timestamp = Date.now();
        const mac = crypto.createHmac('sha256', cfg.adminSecret)
          .update(canonicalJson({ request: envelope, timestamp })).digest('hex');
        envelope.proof = { timestamp, mac };
      }
      // 优先使用注入的 tcbClient（用于离线单测或已初始化 @cloudbase/node-sdk）
      if (options.tcbClient && typeof options.tcbClient.callFunction === 'function') {
        try {
          const res = await options.tcbClient.callFunction({
            name: cfg.publishFunctionName,
            data: envelope,
          });
          return safeResponse(res?.result ?? res);
        } catch { throw new Error('[ADMIN_CALL_FAILED]'); }
      }

      // 尝试按需加载 @cloudbase/node-sdk；若仓库根未安装则自动回落至标准 TC3-HMAC-SHA256 SCF Invoke
      if (!options.forceTc3 && !options.fetchImpl) {
        let mod;
        try {
          mod = await import('@cloudbase/node-sdk');
        } catch (err) {
          if (!['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'].includes(err?.code)) throw new Error('[ADMIN_CALL_FAILED]');
        }
        if (mod) {
          // Once the SDK has been invoked, an ambiguous result must never trigger a second dispatch.
          try {
            const app = (mod.default || mod).init({
              env: cfg.envId, secretId: cfg.secretId, secretKey: cfg.secretKey, sessionToken: cfg.sessionToken,
            });
            const res = await app.callFunction({ name: cfg.publishFunctionName, data: envelope });
            return safeResponse(res?.result ?? res);
          } catch { throw new Error('[ADMIN_CALL_FAILED]'); }
        }
      }

      if (!cfg.secretId || !cfg.secretKey) {
        throw new Error('[CONFIG_UNVERIFIED] 缺少腾讯云最小权限 CAM 凭据');
      }
      if (typeof fetchFn !== 'function') {
        throw new Error('[RUNTIME_ERROR] 当前 Node 运行时缺少 fetch 支持');
      }

      const scfPayload = {
        FunctionName: cfg.publishFunctionName,
        Namespace: cfg.envId,
        InvocationType: 'RequestResponse',
        ClientContext: JSON.stringify(envelope),
      };

      const signed = signTc3Request({
        secretId: cfg.secretId,
        secretKey: cfg.secretKey,
        service: 'scf',
        host: 'scf.tencentcloudapi.com',
        action: 'Invoke',
        version: '2018-04-16',
        region: cfg.cosRegion,
        payload: scfPayload,
      });

      if (cfg.sessionToken) signed.headers['X-TC-Token'] = cfg.sessionToken;
      const resp = await fetchFn('https://scf.tencentcloudapi.com/', {
        method: 'POST',
        headers: signed.headers,
        body: signed.body,
      }, op, undefined, waitForRetry);
      try {
        const { Response } = await resp.json();
        if (Response?.Error || Response?.Result?.FunctionError) throw new Error();
        return safeResponse(JSON.parse(Response.Result.RetMsg));
      } catch { throw new Error('[ADMIN_CALL_FAILED]'); }
    },

    async uploadStaging(key, buffer, meta = {}) {
      assertEnvAuthorizedBeforeRequest();
      const { buf, actualSha, contentType } = assertValidUploadTarget(key, buffer, meta);
      const storagePath = `${cfg.stagingBucket}/${key}`;

      if (typeof fetchFn !== 'function') {
        throw new Error('[RUNTIME_ERROR] 当前 Node 运行时缺少 fetch 支持');
      }

      if (storage) {
        try {
          const { created } = await storage.putObjectIfAbsent(storagePath, buf, { contentType, cacheControl: 'no-store' });
          return { key, storagePath, sha256: actualSha, bytes: buf.length, mode: 'storage-v2', created };
        } catch { throw new Error('[STAGING_UPLOAD_FAILED]'); }
      }
      // 优先走远端 plan 签发的单对象预签名 HTTPS PUT URL
      if (typeof meta.uploadUrl === 'string' && meta.uploadUrl.trim()) {
        const safeUrl = assertSafePresignedUrl(meta.uploadUrl, cfg, storagePath);
        await fetchFn(safeUrl, {
          method: 'PUT',
          headers: {
            'Content-Type': contentType,
            'x-cos-forbid-overwrite': 'true',
            'Content-Length': String(buf.length),
          },
          body: buf,
        });
        return { key, storagePath, sha256: actualSha, bytes: buf.length, mode: 'presigned-put' };
      }

      if (!cfg.secretId || !cfg.secretKey || !cfg.cosBucket) {
        throw new Error('[CONFIG_UNVERIFIED] 缺少 COS 最小权限上传配置');
      }

      const signed = signCosPutRequest({
        secretId: cfg.secretId,
        secretKey: cfg.secretKey,
        bucket: cfg.cosBucket,
        region: cfg.cosRegion,
        objectPath: storagePath, sessionToken: cfg.sessionToken,
        contentType,
      });
      await fetchFn(signed.url, {
        method: 'PUT',
        headers: {
          ...signed.headers,
          'Content-Length': String(buf.length),
        },
        body: buf,
      });
      return { key, storagePath, sha256: actualSha, bytes: buf.length, mode: 'cos-put' };
    },
  };
}
