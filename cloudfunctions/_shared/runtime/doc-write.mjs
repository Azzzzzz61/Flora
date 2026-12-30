import { ERROR_CODES, FloraError } from '../errors.mjs';
import { isDocNotFoundError, readDocument } from '../dal/doc-get.mjs';
export function wrapWritableDb(rawDb, { sdkKind = 'tcb' } = {}) {
  if (!rawDb || typeof rawDb.collection !== 'function' || typeof rawDb.runTransaction !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '文档数据库客户端配置不完整', 'CONFIG_UNVERIFIED:raw_doc_db');
  }

  function stripIdForSet(doc) {
    if (!doc || typeof doc !== 'object') return {};
    const copy = { ...doc };
    delete copy._id;
    return copy;
  }

  function wrapCollection(rawCol) {
    return {
      doc(id) {
        const rawDoc = rawCol.doc(id);
        return {
          async get() {
            return { data: await readDocument(rawDoc) };
          },
          async set(doc) {
            const payload = stripIdForSet(doc);
            if (sdkKind === 'wx') {
              return rawDoc.set({ data: payload });
            }
            return rawDoc.set(payload);
          },
          async remove() {
            try {
              return await rawDoc.remove();
            } catch (err) {
              if (isDocNotFoundError(err)) return { deleted: 0 };
              throw err;
            }
          },
        };
      },
    };
  }

  return {
    ...(typeof rawDb.createCollection === 'function'
      ? { createCollection(name) { return rawDb.createCollection(name); } }
      : {}),
    collection(name) {
      return wrapCollection(rawDb.collection(name));
    },
    async runTransaction(fn) {
      return rawDb.runTransaction(async (rawTx) => {
        const wrappedTx = {
          collection(name) {
            return wrapCollection(rawTx.collection(name));
          },
        };
        return fn(wrappedTx);
      });
    },
  };
}
