import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveRepoRoot } from './paths.mjs';

/**
 * Flora CloudBase 发布端受控传输层（tools/asset-pipeline/lib/cloudbase-transport.mjs）
 *
 * 严格遵循 Phase C G3 与 cloudbase-arch-contract.md §3：
 * - 仅在 `sync-cloudbase.mjs --apply` 路径中按需加载（`--dry-run` 零加载、零读 `.env`、零网络）；
 * - 轻量零依赖 `.env` 读取器（仅读仓库根 `.env`，绝不覆盖已有 process.env，绝不打印密钥）；
 * - 发任何请求前强制校验目标 envId 命中 FLORA_ALLOWED_ENVS 白名单；
 * - callAdmin(op, input)：通过 @cloudbase/node-sdk 或标准 TC3-HMAC-SHA256 签名调用 `flora-catalog-publish`
 *   （绝不走公网匿名 HTTP）；
 * - uploadStaging(key, buffer, meta)：优先走 plan 返回的单对象预签名 HTTPS PUT，
 *   否则走最小权限 COS PutObject 至 `staging/${key}`，带精确 Content-Type 与本地字节 SHA-256 校验。
 */

const SAFE_ENV_REGEX = /^[a-z0-9][a-z0-9-]{1,63}$/;
const SAFE_BUCKET_REGEX = /^[a-z0-9][a-z0-9-]{0,62}$/;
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
  const targetFile = envFilePath || path.join(repoRoot, '.env');
  if (fs.existsSync(targetFile) && fs.statSync(targetFile).isFile()) {
    const parsed = parseDotEnvText(fs.readFileSync(targetFile, 'utf8'));
    for (const [k, v] of Object.entries(parsed)) {
      if (merged[k] === undefined || merged[k] === '') {
        merged[k] = v;
      }
    }
  }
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
export function signCosPutRequest({
  secretId,
  secretKey,
  bucket,
  region,
  objectPath,
  contentType,
  nowSec = Math.floor(Date.now() / 1000),
  expiresSec = 300,
}) {
  const host = `${bucket}.cos.${region}.myqcloud.com`;
  const keyTime = `${nowSec};${nowSec + expiresSec}`;
  const signKey = hmacSha1Hex(secretKey, keyTime);
  const normalizedPath = `/${objectPath.replace(/^\/+/, '')}`;
  const headerList = 'content-type;host';
  const httpHeaders = `content-type=${encodeURIComponent(contentType).toLowerCase()}&host=${encodeURIComponent(host).toLowerCase()}`;
  const httpString = `put\n${normalizedPath}\n\n${httpHeaders}\n`;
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

  const headers = {
    Host: host,
    'Content-Type': contentType,
  };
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

  const allowedEnvs = Array.isArray(options.allowedEnvs)
    ? options.allowedEnvs.map((s) => String(s).trim()).filter(Boolean)
    : String(env.FLORA_ALLOWED_ENVS || '').split(',').map((s) => s.trim()).filter(Boolean);

  if (allowedEnvs.length === 0 || !allowedEnvs.includes(envId)) {
    throw new Error('[ENV_NOT_AUTHORIZED] 目标环境未命中 FLORA_ALLOWED_ENVS 授权白名单，拒绝执行任何云端请求');
  }

  const stagingBucket = String(options.stagingBucket || env.FLORA_STAGING_BUCKET || 'staging').trim();
  if (!SAFE_BUCKET_REGEX.test(stagingBucket)) {
    throw new Error('[CONFIG_UNVERIFIED] FLORA_STAGING_BUCKET 逻辑桶名不合法');
  }

  const cosBucket = String(options.cosBucket || env.FLORA_COS_BUCKET || '').trim();
  const cosRegion = String(options.cosRegion || env.FLORA_COS_REGION || 'ap-shanghai').trim();
  const secretId = String(env.TENCENT_SECRET_ID || '').trim();
  const secretKey = String(env.TENCENT_SECRET_KEY || '').trim();
  const adminSecret = String(env.FLORA_PUBLISH_ADMIN_SECRET || '').trim();
  const publishFunctionName = String(env.FLORA_PUBLISH_FUNCTION || 'flora-catalog-publish').trim();

  if (!options.allowMissingCredentials) {
    if (!secretId || !secretKey) {
      throw new Error('[CONFIG_UNVERIFIED] 缺少腾讯云最小权限 CAM 凭据（请配置根 .env 中的 TENCENT_SECRET_ID 与 TENCENT_SECRET_KEY）');
    }
    if (!SAFE_COS_BUCKET_REGEX.test(cosBucket) || !SAFE_REGION_REGEX.test(cosRegion)) {
      throw new Error('[CONFIG_UNVERIFIED] 缺少合法的 FLORA_COS_BUCKET 或 FLORA_COS_REGION 配置');
    }
  }

  return {
    envId,
    allowedEnvs,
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
    throw new Error(`[INVALID_UPLOAD_KEY] 非法发布对象键: ${key}`);
  }
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const actualSha = sha256Hex(buf);
  if (meta.sha256 && actualSha !== meta.sha256) {
    throw new Error(`[UPLOAD_SHA_MISMATCH] 本地对象摘要不匹配: ${key}`);
  }
  if (typeof meta.bytes === 'number' && buf.length !== meta.bytes) {
    throw new Error(`[UPLOAD_SIZE_MISMATCH] 本地对象字节数不匹配: ${key}`);
  }
  const contentType = meta.contentType || (key.endsWith('.json') ? 'application/json' : (key.endsWith('.webp') ? 'image/webp' : 'image/jpeg'));
  if (!ALLOWED_CONTENT_TYPES.has(contentType)) {
    throw new Error(`[INVALID_CONTENT_TYPE] 不支持的上传 MIME 类型: ${contentType}`);
  }
  return { buf, actualSha, contentType };
}

function assertSafePresignedUrl(rawUrl, cosBucket, cosRegion) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('[INVALID_PRESIGNED_URL] 预签名上传地址非法');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('[INVALID_PRESIGNED_URL] 预签名上传地址仅允许干净 HTTPS');
  }
  if (cosBucket && cosRegion) {
    const expectedHost = `${cosBucket}.cos.${cosRegion}.myqcloud.com`;
    if (parsed.hostname.toLowerCase() !== expectedHost.toLowerCase()) {
      throw new Error('[INVALID_PRESIGNED_URL] 预签名上传主机与配置存储桶不一致');
    }
  }
  return parsed.toString();
}

/**
 * 构造 CloudBase 受控发布传输层（供 sync-cloudbase.mjs --apply 使用）
 */
export function createCloudbaseAdminTransport(options = {}) {
  const cfg = resolveCloudbaseTransportConfig({
    ...options,
    allowMissingCredentials: Boolean(options.tcbClient || options.fetchImpl),
  });
  const fetchFn = options.fetchImpl || globalThis.fetch;

  function assertEnvAuthorizedBeforeRequest() {
    if (!cfg.allowedEnvs.includes(cfg.envId)) {
      throw new Error('[ENV_NOT_AUTHORIZED] 目标环境未命中 FLORA_ALLOWED_ENVS 白名单');
    }
  }

  return {
    config: Object.freeze({
      envId: cfg.envId,
      cosBucket: cfg.cosBucket,
      cosRegion: cfg.cosRegion,
      stagingBucket: cfg.stagingBucket,
      publishFunctionName: cfg.publishFunctionName,
    }),

    async callAdmin(op, input) {
      assertEnvAuthorizedBeforeRequest();
      const envelope = {
        apiVersion: 1,
        op,
        input,
      };

      // 优先使用注入的 tcbClient（用于离线单测或已初始化 @cloudbase/node-sdk）
      if (options.tcbClient && typeof options.tcbClient.callFunction === 'function') {
        const res = await options.tcbClient.callFunction({
          name: cfg.publishFunctionName,
          data: envelope,
        });
        return res?.result ?? res;
      }

      // 尝试按需加载 @cloudbase/node-sdk；若仓库根未安装则自动回落至标准 TC3-HMAC-SHA256 SCF Invoke
      if (!options.forceTc3 && !options.fetchImpl) {
        try {
          const mod = await import('@cloudbase/node-sdk');
          const sdk = mod.default || mod;
          const app = sdk.init({
            env: cfg.envId,
            secretId: cfg.secretId,
            secretKey: cfg.secretKey,
          });
          const res = await app.callFunction({
            name: cfg.publishFunctionName,
            data: envelope,
          });
          return res?.result ?? res;
        } catch (err) {
          if (err && err.code !== 'ERR_MODULE_NOT_FOUND' && err.code !== 'MODULE_NOT_FOUND') {
            throw err;
          }
        }
      }

      if (!cfg.secretId || !cfg.secretKey) {
        throw new Error('[CONFIG_UNVERIFIED] 缺少腾讯云最小权限 CAM 凭据');
      }
      if (typeof fetchFn !== 'function') {
        throw new Error('[RUNTIME_ERROR] 当前 Node 运行时缺少 fetch 支持');
      }

      const clientContextPayload = {
        source: 'tcb_sdk',
        envId: cfg.envId,
        ...(cfg.adminSecret ? { adminSecret: cfg.adminSecret } : {}),
      };
      const scfPayload = {
        FunctionName: cfg.publishFunctionName,
        Namespace: cfg.envId,
        InvocationType: 'RequestResponse',
        ClientContext: JSON.stringify(envelope),
        ...(cfg.adminSecret
          ? { CustomClientContext: Buffer.from(JSON.stringify(clientContextPayload), 'utf8').toString('base64') }
          : {}),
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

      const resp = await fetchFn('https://scf.tencentcloudapi.com/', {
        method: 'POST',
        headers: signed.headers,
        body: signed.body,
      });
      if (!resp.ok) {
        throw new Error(`[ADMIN_CALL_FAILED] 云函数签名调用失败 (HTTP ${resp.status})`);
      }
      const json = await resp.json();
      if (json?.Response?.Error) {
        const code = json.Response.Error.Code || 'SCF_ERROR';
        throw new Error(`[ADMIN_CALL_FAILED] 远端平台返回错误: ${code}`);
      }
      const retMsg = json?.Response?.Result?.RetMsg;
      if (typeof retMsg === 'string' && retMsg.trim()) {
        return JSON.parse(retMsg);
      }
      throw new Error('[ADMIN_CALL_FAILED] 云函数返回空响应体');
    },

    async uploadStaging(key, buffer, meta = {}) {
      assertEnvAuthorizedBeforeRequest();
      const { buf, actualSha, contentType } = assertValidUploadTarget(key, buffer, meta);
      const storagePath = `${cfg.stagingBucket}/${key}`;

      if (typeof fetchFn !== 'function') {
        throw new Error('[RUNTIME_ERROR] 当前 Node 运行时缺少 fetch 支持');
      }

      // 优先走远端 plan 签发的单对象预签名 HTTPS PUT URL
      if (typeof meta.uploadUrl === 'string' && meta.uploadUrl.trim()) {
        const safeUrl = assertSafePresignedUrl(meta.uploadUrl.trim(), cfg.cosBucket, cfg.cosRegion);
        const resp = await fetchFn(safeUrl, {
          method: 'PUT',
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(buf.length),
          },
          body: buf,
        });
        if (!resp.ok) {
          throw new Error(`[STAGING_UPLOAD_FAILED] 预签名上传失败 (${key}, HTTP ${resp.status})`);
        }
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
        objectPath: storagePath,
        contentType,
      });
      const resp = await fetchFn(signed.url, {
        method: 'PUT',
        headers: {
          ...signed.headers,
          'Content-Length': String(buf.length),
        },
        body: buf,
      });
      if (!resp.ok) {
        throw new Error(`[STAGING_UPLOAD_FAILED] COS 暂存上传失败 (${key}, HTTP ${resp.status})`);
      }
      return { key, storagePath, sha256: actualSha, bytes: buf.length, mode: 'cos-put' };
    },
  };
}
