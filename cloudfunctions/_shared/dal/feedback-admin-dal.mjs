import { ERROR_CODES, FloraError } from '../errors.mjs';
import { FEEDBACK_STATUSES, isMissingFeedbackCollection as missingCollection } from '../feedback-core.mjs';
import { readDocument } from './doc-get.mjs';
import { withPgTransaction } from './transaction.mjs';

// counts 跟随分类，切换状态标签不改变各标签计数。total 为当前标签的命中数。
function page(items, { offset, status }, totals = []) {
  const counts = { all: 0, unread: 0, read: 0, archived: 0 };
  for (const { status: key, total } of totals) {
    if (!FEEDBACK_STATUSES.includes(key) || !Number.isSafeInteger(total) || total < 0) {
      throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE);
    }
    counts[key] = total;
    counts.all += total;
  }
  const total = counts[status];
  return { items, total, hasMore: offset + items.length < total, counts };
}

function documentAdmin(db) {
  return {
    async listFeedbackForAdmin(filters) {
      const { category, status, limit, offset } = filters;
      const base = category === 'all' ? {} : { category };
      const query = key => db.collection('user_feedback').where(key === 'all' ? base : { ...base, status: key });
      try {
        const [result, ...totals] = await Promise.all([
          query(status).orderBy('createdAt', 'desc').orderBy('id', 'desc').skip(offset).limit(limit).get(),
          ...FEEDBACK_STATUSES.map(async key => ({ status: key, total: (await query(key).count()).total })),
        ]);
        return page(result.data, filters, totals);
      } catch (error) {
        if (missingCollection(error)) return page([], filters);
        throw error;
      }
    },
    async updateFeedbackForAdmin(id, patch) {
      return db.runTransaction(async tx => {
        const ref = tx.collection('user_feedback').doc(id);
        const row = await readDocument(ref);
        if (!row) return null;
        const next = { ...row, ...patch };
        await ref.set(next);
        return next;
      });
    },
  };
}

const COLUMNS = `id, openid, category, content, contact, status, dev_note AS "devNote",
  client_meta AS "clientMeta", created_at AS "createdAt", updated_at AS "updatedAt"`;

function postgresAdmin(pool) {
  return {
    async listFeedbackForAdmin(filters) {
      const { category, status, limit, offset } = filters;
      return withPgTransaction(pool, null, async client => {
        const totals = await client.query(
          `SELECT status, count(*)::int AS total FROM flora.user_feedback
           WHERE ($1 = 'all' OR category = $1) GROUP BY status`, [category]);
        const items = await client.query(
          `SELECT ${COLUMNS} FROM flora.user_feedback
           WHERE ($1 = 'all' OR category = $1) AND ($2 = 'all' OR status = $2)
           ORDER BY created_at DESC, id DESC LIMIT $3 OFFSET $4`, [category, status, limit, offset]);
        return page(items.rows, filters, totals.rows);
      }, true);
    },
    async updateFeedbackForAdmin(id, patch) {
      return withPgTransaction(pool, null, async client => {
        const result = await client.query(
          `UPDATE flora.user_feedback SET status = COALESCE($2, status), dev_note = COALESCE($3, dev_note),
           updated_at = $4 WHERE id = $1 RETURNING ${COLUMNS}`,
          [id, patch.status ?? null, patch.devNote ?? null, patch.updatedAt]);
        return result.rows[0] ?? null;
      });
    },
  };
}

export function createFeedbackAdminDal({ driver, dbClient, pgPool, feedback, clock = Date.now }) {
  let repo;
  if (driver === 'document' && dbClient) repo = documentAdmin(dbClient);
  if (driver === 'postgres' && pgPool) repo = postgresAdmin(pgPool);
  if (driver === 'memory' && feedback instanceof Map) repo = {
    async listFeedbackForAdmin(filters) {
      const { status, category, offset, limit } = filters;
      const rows = [...feedback.values()].filter(r => category === 'all' || r.category === category);
      const totals = FEEDBACK_STATUSES.map(key => ({ status: key, total: rows.filter(r => r.status === key).length }));
      const items = rows.filter(r => status === 'all' || r.status === status)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      return page(structuredClone(items.slice(offset, offset + limit)), filters, totals);
    },
    async updateFeedbackForAdmin(id, patch) {
      const row = feedback.get(id);
      if (!row) return null;
      return structuredClone(Object.assign(row, patch));
    },
  };
  if (!repo) throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE);
  return {
    listFeedbackForAdmin: repo.listFeedbackForAdmin,
    async updateFeedbackForAdmin(id, { status, devNote }) {
      const patch = { updatedAt: new Date(clock()).toISOString() };
      if (status !== undefined) patch.status = status;
      if (devNote !== undefined) patch.devNote = devNote;
      let row;
      try {
        row = await repo.updateFeedbackForAdmin(id, patch);
      } catch (error) {
        if (driver !== 'document' || !missingCollection(error)) throw error;
      }
      if (!row) throw new FloraError(ERROR_CODES.NOT_FOUND, '来信不存在');
      return row;
    },
  };
}
