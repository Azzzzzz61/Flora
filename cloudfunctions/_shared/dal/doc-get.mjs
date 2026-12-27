import { ERROR_CODES, FloraError } from '../errors.mjs';
import { canonicalJson } from '../validation-core.mjs';

function assertKeyMatch(doc, expectedParts) {
  if (!doc) return;
  if (Array.isArray(doc._keyParts) && canonicalJson(doc._keyParts) !== canonicalJson(expectedParts)) {
    throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '文档主键哈希冲突', 'doc_key_collision');
  }
}

// Only explicit SDK miss codes are safe. Proxy and permission errors can share the same text.
export function isDocNotFoundError(err) {
  const status = Number(err?.statusCode ?? err?.status ?? err?.response?.status);
  if (status >= 500 || status === 401 || status === 403) return false;
  return ['DOCUMENT_NOT_FOUND', 'DATABASE_DOCUMENT_NOT_FOUND', '-502005'].includes(String(err?.code ?? err?.errCode));
}

export async function readDocument(ref) {
  try {
    const { data } = await ref.get();
    return (Array.isArray(data) ? data[0] : data) ?? null;
  } catch (err) {
    if (isDocNotFoundError(err)) return null;
    throw err;
  }
}

export async function getDocOrNull(collection, id, expectedParts = null) {
  const data = await readDocument(collection.doc(id));
  if (expectedParts) assertKeyMatch(data, expectedParts);
  return data;
}
