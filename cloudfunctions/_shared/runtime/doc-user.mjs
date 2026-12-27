import { ERROR_CODES, FloraError } from '../errors.mjs';
import { MAX_SAVED_BOUQUETS } from '../validation.mjs';
import { wrapWritableDb } from './doc-write.mjs';
const DOC_PAGE_SIZE = 100;
export function wrapRealDocumentDbClient(rawDb, opts) {
  return {
    ...wrapWritableDb(rawDb, opts),
    async querySavedByOwner(owner) {
      if (typeof owner !== 'string' || !owner.trim()) {
        throw new FloraError(ERROR_CODES.UNAUTHORIZED, '身份上下文缺失', 'missing_owner');
      }
      const rawCol = rawDb.collection('saved_bouquets');
      const rows = [];
      const seen = new Set();
      for (let offset = 0; offset < MAX_SAVED_BOUQUETS; offset += DOC_PAGE_SIZE) {
        const pageSize = Math.min(DOC_PAGE_SIZE, MAX_SAVED_BOUQUETS - offset);
        let q = rawCol.where({ _openid: owner });
        if (typeof q.orderBy === 'function') {
          q = q.orderBy('savedAt', 'desc').orderBy('bouquetId', 'asc');
        }
        if (offset > 0 && typeof q.skip === 'function') {
          q = q.skip(offset);
        }
        if (typeof q.limit === 'function') {
          q = q.limit(pageSize);
        }
        const res = await q.get();
        const batch = Array.isArray(res?.data) ? res.data : [];
        for (const doc of batch) {
          if (!doc || doc._openid !== owner || seen.has(doc.bouquetId)) continue;
          seen.add(doc.bouquetId);
          rows.push(doc);
          if (rows.length >= MAX_SAVED_BOUQUETS) break;
        }
        if (batch.length < pageSize || rows.length >= MAX_SAVED_BOUQUETS) {
          break;
        }
      }
      rows.sort((a, b) => {
        if (a.savedAt !== b.savedAt) return a.savedAt < b.savedAt ? 1 : -1;
        return a.bouquetId < b.bouquetId ? -1 : a.bouquetId > b.bouquetId ? 1 : 0;
      });
      return rows;
    },
  };
}
