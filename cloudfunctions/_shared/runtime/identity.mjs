import { ERROR_CODES, FloraError } from '../errors.mjs';
import { isPlainObject } from '../validation-core.mjs';

function reject(message = '平台请求身份不一致') {
  throw new FloraError(ERROR_CODES.UNAUTHORIZED, message);
}
function normalize(ctx) {
  const result = {};
  for (const field of ['OPENID', 'APPID', 'ENV', 'SOURCE']) {
    if (typeof ctx?.[field] !== 'string' || !ctx[field].trim()) reject();
    result[field] = ctx[field].trim();
  }
  result.SOURCE = result.SOURCE.split(',').map(t => t.trim()).join(',');
  if (result.SOURCE.split(',').includes('')) reject();
  return result;
}

// Only platform-owned, per-invocation environments are identity sources in CBF.
const FIELDS = ['WX_OPENID', 'OPENID', 'WX_APPID', 'APPID', 'TCB_ENV', 'ENV', 'TCB_SOURCE', 'WX_SOURCE', 'SOURCE'];

// @cloudbase/node-sdk 4.2.4 parseContext 对 environment 做 JSON.parse。
// 仅解码本次请求的环境，不使用会合并进程变量的 getCloudbaseContext。
function requestEnvironment(value) {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      reject('平台请求上下文格式错误');
    }
  }
  if (!isPlainObject(value)) reject('平台请求上下文格式错误');
  return value;
}

function requestIdentity(ctx, envId, appId, allowDevtools) {
  const [first, other] = [ctx?.extendedContext?.environment, ctx?.environment]
    .filter(v => v !== undefined).map(requestEnvironment);
  if (!first) reject('平台请求上下文缺失');
  for (const key of FIELDS) {
    if (other && first[key] !== other[key]) reject();
    const value = first[key];
    if (value !== undefined && (typeof value !== 'string' || !value || value !== value.trim())) {
      reject('平台请求身份字段格式错误');
    }
  }
  function field(keys, missingMessage = '平台请求身份字段缺失') {
    const values = keys.filter(k => Object.hasOwn(first, k)).map(k => first[k]).filter(v => v !== undefined);
    if (!values.length) reject(missingMessage);
    if (new Set(values).size !== 1) reject();
    return values[0];
  }
  const OPENID = field(['WX_OPENID', 'OPENID']);
  const APPID = field(['WX_APPID', 'APPID']);
  const ENV = field(['TCB_ENV', 'ENV']);
  if (APPID !== appId || ENV !== envId) reject();
  // tcbgw identifies the gateway, never a WeChat user channel by itself.
  const channels = first.TCB_SOURCE === 'tcbgw' ? ['WX_SOURCE', 'SOURCE'] : ['WX_SOURCE', 'SOURCE', 'TCB_SOURCE'];
  const SOURCE = field(channels, '平台请求渠道缺失');
  const tokens = SOURCE.split(',').map(t => t.trim());
  if (!allowDevtools && tokens.includes('wx_devtools')) reject('开发者工具渠道未开放');
  if (!tokens.every(t => ['wx_client', 'wx_miniprogram', 'wx_devtools'].includes(t))) reject('平台请求渠道不受支持');
  return Object.freeze({ OPENID, APPID, ENV, SOURCE });
}

export function createRuntimeWXContextResolver({ wxServerSdk, env = process.env,
  envId = env.FLORA_ENV_ID, appId = env.FLORA_APP_ID } = {}) {
  if (!wxServerSdk || env.TENCENTCLOUD_RUNENV === 'CBF') {
    const allowDevtools = env.FLORA_ALLOW_DEVTOOLS_CHANNEL === 'true';
    return ctx => requestIdentity(ctx, envId, appId, allowDevtools);
  }
  wxServerSdk?.init?.({ env: envId });
  return (ctx = {}) => {
    const sdk = normalize(wxServerSdk?.getWXContext?.());
    const sources = [ctx.requestWxContext, ctx.wxContext].filter(x => x !== undefined);
    if (!sources.length) reject();
    for (const source of sources) {
      const req = normalize(source);
      if (Object.keys(sdk).some(key => sdk[key] !== req[key])) reject();
    }
    for (const source of [ctx, ...sources]) {
      for (const key of Object.keys(sdk)) {
        for (const alias of [key, 'WX_' + key]) {
          if (!(alias in source)) continue;
          const value = source[alias];
          if (typeof value !== 'string') reject();
          const normalized = key === 'SOURCE' ? value.split(',').map(s => s.trim()).join(',') : value.trim();
          if (normalized !== sdk[key]) reject();
        }
      }
    }
    if ('requestOpenId' in ctx && ctx.requestOpenId !== sdk.OPENID) reject();
    return Object.freeze(sdk);
  };
}
