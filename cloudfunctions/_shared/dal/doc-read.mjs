import { ERROR_CODES, FloraError } from '../errors.mjs';
import { canonicalJson, deterministicDocKey } from '../validation-core.mjs';
import { normalizeIsoNow } from './time.mjs';
const COLLECTIONS = Object.freeze({
  catalogHead: 'catalog_head',
  releases: 'releases',
  bouquets: 'bouquets',
  species: 'species',
});
function assertKeyMatch(doc, expectedParts) {
  if (!doc) return;
  if (Array.isArray(doc._keyParts) && canonicalJson(doc._keyParts) !== canonicalJson(expectedParts)) {
    throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '文档主键哈希冲突', 'doc_key_collision');
  }
}

function isDocNotFoundError(err) {
  if (!err || typeof err !== 'object') return false;
  const code = String(err.errCode ?? err.code ?? '').toUpperCase();
  const msg = String(err.errMsg ?? err.message ?? '').toLowerCase();
  if (code === 'DOCUMENT_NOT_FOUND' || code === 'DATABASE_DOCUMENT_NOT_FOUND' || code === '-502005') {
    return true;
  }
  if (msg.includes('document.get:fail') && (msg.includes('does not exist') || msg.includes('not exist') || msg.includes('not found'))) {
    return true;
  }
  if (msg.includes('cannot find document') || msg.includes('document does not exist') || msg.includes('doc not found')) {
    return true;
  }
  return false;
}

export async function getDocOrNull(collection, id, expectedParts = null) {
  let res;
  try {
    res = await collection.doc(id).get();
  } catch (err) {
    if (isDocNotFoundError(err)) return null;
    throw err;
  }
  const data = Array.isArray(res?.data) ? res.data[0] : res?.data;
  if (!data) return null;
  if (expectedParts) assertKeyMatch(data, expectedParts);
  return data;
}

export function createDocReader({ dbClient, docKind = 'classic', clock = () => Date.now() }) {
  if (!dbClient || typeof dbClient.runTransaction !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:document_tx');
  }

  return {
    driver: 'document',
    docKind,
    async head() {
      const headDoc = await getDocOrNull(dbClient.collection(COLLECTIONS.catalogHead), 'live');
      if (!headDoc) {
        return {
          slot: 'live',
          epoch: 0,
          version: null,
          previous: null,
          updatedAt: normalizeIsoNow(clock),
          manifestKey: null,
          firstKey: null,
          minSchema: 1,
        };
      }
      const rel = headDoc.version
        ? await getDocOrNull(dbClient.collection(COLLECTIONS.releases), headDoc.version)
        : null;
      return {
        slot: 'live',
        epoch: headDoc.epoch ?? 0,
        version: headDoc.version ?? null,
        previous: headDoc.previous ?? null,
        updatedAt: headDoc.updatedAt,
        manifestKey: rel?.state === 'committed' ? rel.manifestKey : null,
        firstKey: rel?.state === 'committed' ? rel.firstKey : null,
        minSchema: rel?.state === 'committed' ? (rel.minSchema ?? 1) : 1,
      };
    },
    async release(version) {
      const row = await getDocOrNull(dbClient.collection(COLLECTIONS.releases), version);
      if (row?.state !== 'committed') return null;
      const { state, manifestKey, firstKey, minSchema, petDigest, speciesN, bouquetN } = row;
      return { version, state, manifestKey, firstKey, minSchema, petDigest, speciesN, bouquetN };
    },
    async contains(version, kind, id) {
      const rel = await getDocOrNull(dbClient.collection(COLLECTIONS.releases), version);
      if (!rel || rel.state !== 'committed') return false;
      const col = kind === 'species' ? COLLECTIONS.species : COLLECTIONS.bouquets;
      const docId = deterministicDocKey(version, id);
      const doc = await getDocOrNull(dbClient.collection(col), docId, [version, id]);
      return Boolean(doc);
    },
    async getMember(version, kind, id) {
      const rel = await getDocOrNull(dbClient.collection(COLLECTIONS.releases), version);
      if (!rel || rel.state !== 'committed') return null;
      const col = kind === 'species' ? COLLECTIONS.species : COLLECTIONS.bouquets;
      const docId = deterministicDocKey(version, id);
      return getDocOrNull(dbClient.collection(col), docId, [version, id]);
    },
  };
}
