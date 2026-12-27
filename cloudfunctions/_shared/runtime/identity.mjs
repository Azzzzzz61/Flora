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

export function createRuntimeWXContextResolver({ wxServerSdk, envId } = {}) {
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
