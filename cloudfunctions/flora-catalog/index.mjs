import { bootstrapCatalogRuntime } from '../_shared/runtime/catalog.mjs';
import { errorEnvelope } from '../_shared/errors.mjs';
import { createCatalogHandler } from './handler.mjs';

let pending;
export async function main(event, context = {}) {
  try {
    pending ??= bootstrapCatalogRuntime({}, process.env, {})
      .then(runtime => createCatalogHandler({ ...runtime }))
      .catch(error => { pending = undefined; throw error; });
    const handler = await pending;
    return await handler(event, context);
  } catch (error) {
    return errorEnvelope(error);
  }
}
export { createCatalogHandler };
