import { ERROR_CODES, FloraError } from '../errors.mjs';
function isDocNotFoundError(err) {
  if (!err || typeof err !== 'object') return false;
  const code = String(err.errCode ?? err.code ?? '').toUpperCase();
  const msg = String(err.errMsg ?? err.message ?? '').toLowerCase();
  return (
    code === 'DOCUMENT_NOT_FOUND' ||
    code === 'DATABASE_DOCUMENT_NOT_FOUND' ||
    code === '-502005' ||
    msg.includes('does not exist') ||
    msg.includes('cannot find document') ||
    msg.includes('doc not found')
  );
}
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
            try {
              const res = await rawDoc.get();
              if (!res) return { data: null };
              const data = Array.isArray(res.data) ? (res.data[0] ?? null) : (res.data ?? null);
              return { data };
            } catch (err) {
              if (isDocNotFoundError(err)) return { data: null };
              throw err;
            }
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
