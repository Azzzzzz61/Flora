import { ERROR_CODES, FloraError } from '../errors.mjs';
function reject() {
  throw new FloraError(ERROR_CODES.UNAUTHORIZED, '平台请求身份缺失或不一致');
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

function requestIdentity(ctx, envId, appId, allowDevtools) {
  const sources = [ctx?.extendedContext?.environment, ctx?.environment].filter(v => v !== undefined);
  if (!sources.length || sources.some(v => !v || typeof v !== 'object' || Array.isArray(v))) reject();
  const [first, other] = sources;
  for (const key of FIELDS) {
    if (other && first[key] !== other[key]) reject();
    const value = first[key];
    if (value !== undefined && (typeof value !== 'string' || !value || value !== value.trim())) reject();
  }
  function field(...keys) {
    const values = keys.map(k => first[k]).filter(v => v !== undefined);
    if (!values.length || new Set(values).size !== 1) reject();
    return values[0];
  }
  const OPENID = field('WX_OPENID', 'OPENID');
  const APPID = field('WX_APPID', 'APPID');
  const ENV = field('TCB_ENV', 'ENV');
  if (APPID !== appId || ENV !== envId) reject();
  // tcbgw identifies the gateway, never a WeChat user channel by itself.
  const SOURCE = first.TCB_SOURCE === 'tcbgw' ? field('WX_SOURCE', 'SOURCE') : field('WX_SOURCE', 'SOURCE', 'TCB_SOURCE');
  if (!SOURCE.split(',').every(t => ['wx_client', 'wx_miniprogram'].includes(t.trim()) ||
      (allowDevtools && t.trim() === 'wx_devtools'))) reject();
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
