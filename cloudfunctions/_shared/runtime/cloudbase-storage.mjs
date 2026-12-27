// Offline contract tests only. Production entries use role-specific storage modules.
import { publishStore } from './storage-publish.mjs';
import { privateStore } from './storage-user.mjs';
export { writableCos as createCosStorageClientAdapter } from './storage-write.mjs';
export { createTcbStorageClientAdapter } from './storage-catalog.mjs';
export function createCloudBaseObjectStore(options) {
  return { ...publishStore(options), ...privateStore(options) };
}
