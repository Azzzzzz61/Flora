import { config } from '../_shared/runtime/base.mjs';
import { bootstrapUserRuntime } from '../_shared/runtime/user.mjs';
import { errorEnvelope } from '../_shared/errors.mjs';
import { createUserHandler } from './handler.mjs';
import { createPersistentRateLimiter } from '../_shared/runtime/rate-limiter.mjs';
import { createRuntimeWXContextResolver } from '../_shared/runtime/identity.mjs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let resolver;

let pending;
export async function main(event, context = {}) {
  try {
    config(process.env, true);
    resolver ??= createRuntimeWXContextResolver({ wxServerSdk: require('wx-server-sdk'), envId: process.env.FLORA_ENV_ID });
    const identity = resolver(context);
    pending ??= bootstrapUserRuntime({}, process.env, { createPersistentRateLimiter })
      .then(runtime => createUserHandler({ ...runtime, getWXContext: ctx => ctx.identity }))
      .catch(error => { pending = undefined; throw error; });
    const handler = await pending;
    return await handler(event, { identity });
  } catch (error) {
    return errorEnvelope(error);
  }
}
export { createUserHandler };
