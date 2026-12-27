import { bootstrapPublishRuntime } from '../_shared/runtime/publish.mjs';
import { errorEnvelope } from '../_shared/errors.mjs';
import { createPublishHandler } from './handler.mjs';

let pending;
export async function main(event, context = {}) {
  try {
    pending ??= bootstrapPublishRuntime({}, process.env, {})
      .then(runtime => createPublishHandler({ ...runtime }))
      .catch(error => { pending = undefined; throw error; });
    const handler = await pending;
    return await handler(event, context);
  } catch (error) {
    return errorEnvelope(error);
  }
}
export { createPublishHandler };
