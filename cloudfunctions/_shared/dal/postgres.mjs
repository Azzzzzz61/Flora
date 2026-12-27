import crypto from 'node:crypto';
import { ERROR_CODES, FloraError } from '../errors.mjs';
import {
  IDEMPOTENCY_TTL_MS,
  MAX_SAVED_BOUQUETS,
  UNDO_TTL_MS,
  canonicalJson,
  sha256Hex,
} from '../validation.mjs';
import { normalizeIsoNow } from './interface.mjs';

/**
 * Flora CloudBase PostgreSQL 适配器（v1）
 *
 * 严格遵循 cloudbase-arch-contract.md §1.3 & §4：
 * - 单实例连接池上限 max=2，要求 TLS 连接配置；
 * - 所有查询严格参数化（$1, $2...），严禁字符串拼接 SQL；
 * - 私有用户事务在同一连接内先 `SELECT set_config('flora.owner', $1, true)`，
 *   所有 SQL 额外显式限定 `_openid = $1`（RLS + DAL 双保险）；
 * - 异常必须 ROLLBACK 后释放连接，绝不泄漏脏会话上下文。
 */

export const RECOMMENDED_PG_POOL_MAX = 2;

export function assertSafePgPoolConfig(poolConfig = {}) {
  const max = poolConfig.max ?? RECOMMENDED_PG_POOL_MAX;
  if (!Number.isInteger(max) || max < 1 || max > RECOMMENDED_PG_POOL_MAX) {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '数据库连接池配置超出预算', 'CONFIG_UNVERIFIED:pg_pool_max');
  }
}

async function withPgTransaction(pgPool, owner, fn) {
  const client = await pgPool.connect();
  try {
    await client.query('BEGIN', []);
    if (owner !== null) {
      if (typeof owner !== 'string' || !owner.trim()) {
        throw new FloraError(ERROR_CODES.UNAUTHORIZED, '身份上下文缺失', 'missing_owner');
      }
      await client.query("SELECT set_config('flora.owner', $1, true)", [owner]);
    }
    const result = await fn(client);
    await client.query('COMMIT', []);
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK', []);
    } catch {
      // 忽略回滚二次错误，保留原错误
    }
    throw error;
  } finally {
    client.release();
  }
}

export function createPostgresCatalogRepo({ pgPool, clock = () => Date.now() }) {
  if (!pgPool || typeof pgPool.connect !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:pgPool');
  }

  return {
    driver: 'postgres',
    async head() {
      const res = await pgPool.query(
        'SELECT slot, epoch, version, previous, updated_at, manifest_key, first_key, min_schema FROM flora.live_head WHERE slot = $1',
        ['live'],
      );
      const row = res.rows[0];
      if (!row) {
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
      return {
        slot: row.slot,
        epoch: Number(row.epoch),
        version: row.version ?? null,
        previous: row.previous ?? null,
        updatedAt: row.updated_at,
        manifestKey: row.manifest_key ?? null,
        firstKey: row.first_key ?? null,
        minSchema: Number(row.min_schema ?? 1),
      };
    },
    async release(version) {
      const res = await pgPool.query(
        'SELECT version, state, manifest_key, first_key, pet_digest, approval_digest, species_n, bouquet_n, min_schema, created_at, updated_at FROM flora.releases WHERE version = $1',
        [version],
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        version: row.version,
        state: row.state,
        manifestKey: row.manifest_key,
        firstKey: row.first_key,
        petDigest: row.pet_digest,
        approvalDigest: row.approval_digest,
        speciesN: Number(row.species_n),
        bouquetN: Number(row.bouquet_n),
        minSchema: Number(row.min_schema),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    },
    async contains(version, kind, id) {
      const table = kind === 'species' ? 'flora.species' : 'flora.bouquets';
      const res = await pgPool.query(
        `SELECT 1 FROM ${table} t JOIN flora.committed_releases r ON r.version = t.version WHERE t.version = $1 AND t.id = $2`,
        [version, id],
      );
      return res.rows.length > 0;
    },
    async getMember(version, kind, id) {
      const table = kind === 'species' ? 'flora.species' : 'flora.bouquets';
      const cols = kind === 'species'
        ? 't.version, t.id, t.detail_key, t.pet_safe'
        : 't.version, t.id, t.detail_key, t.material_type, t.pet_safe';
      const res = await pgPool.query(
        `SELECT ${cols} FROM ${table} t JOIN flora.committed_releases r ON r.version = t.version WHERE t.version = $1 AND t.id = $2`,
        [version, id],
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        version: row.version,
        id: row.id,
        detailKey: row.detail_key,
        ...(row.material_type ? { materialType: row.material_type } : {}),
        petSafe: Boolean(row.pet_safe),
      };
    },
    async stage(batch) {
      return withPgTransaction(pgPool, null, async (client) => {
        const existingRes = await client.query(
          'SELECT version, state, manifest_key, first_key, pet_digest, approval_digest, species_n, bouquet_n, min_schema, created_at, updated_at FROM flora.releases WHERE version = $1 FOR UPDATE',
          [batch.version],
        );
        const existing = existingRes.rows[0];
        if (existing && (existing.state === 'committed' || existing.state === 'revoked')) {
          return {
            version: existing.version,
            state: existing.state,
            manifestKey: existing.manifest_key,
            firstKey: existing.first_key,
            petDigest: existing.pet_digest,
            approvalDigest: existing.approval_digest,
            speciesN: Number(existing.species_n),
            bouquetN: Number(existing.bouquet_n),
            minSchema: Number(existing.min_schema),
            createdAt: existing.created_at,
            updatedAt: existing.updated_at,
          };
        }
        const now = normalizeIsoNow(clock);
        await client.query(
          `INSERT INTO flora.releases (version, state, manifest_key, first_key, pet_digest, approval_digest, species_n, bouquet_n, min_schema, created_at, updated_at)
           VALUES ($1, 'staging', $2, $3, $4, $5, $6, $7, $8, $9, $9)
           ON CONFLICT (version) DO UPDATE SET manifest_key = EXCLUDED.manifest_key, first_key = EXCLUDED.first_key, pet_digest = EXCLUDED.pet_digest, approval_digest = EXCLUDED.approval_digest, species_n = EXCLUDED.species_n, bouquet_n = EXCLUDED.bouquet_n, updated_at = EXCLUDED.updated_at`,
          [batch.version, batch.manifestKey, batch.firstKey, batch.petDigest, batch.approvalDigest, batch.speciesN, batch.bouquetN, batch.minSchema ?? 1, now],
        );
        if (Array.isArray(batch.bouquets)) {
          for (const b of batch.bouquets) {
            if (b.materialType === 'artificial') {
              throw new FloraError(ERROR_CODES.BAD_REQUEST, '仿真花束禁止进入目录库', 'artificial_forbidden');
            }
            if (b.petSafe && b.materialType !== 'fresh') {
              throw new FloraError(ERROR_CODES.BAD_REQUEST, '非鲜切花束禁止标记养宠友好', 'non_fresh_petsafe');
            }
            await client.query(
              `INSERT INTO flora.bouquets (version, id, detail_key, material_type, pet_safe)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (version, id) DO NOTHING`,
              [batch.version, b.id, b.detailKey, b.materialType, Boolean(b.petSafe)],
            );
          }
        }
        if (Array.isArray(batch.species)) {
          for (const s of batch.species) {
            await client.query(
              `INSERT INTO flora.species (version, id, detail_key, pet_safe)
               VALUES ($1, $2, $3, $4)
               ON CONFLICT (version, id) DO NOTHING`,
              [batch.version, s.id, s.detailKey, Boolean(s.petSafe)],
            );
          }
        }
        return {
          version: batch.version,
          state: 'staging',
          manifestKey: batch.manifestKey,
          firstKey: batch.firstKey,
          petDigest: batch.petDigest,
          approvalDigest: batch.approvalDigest,
          speciesN: batch.speciesN,
          bouquetN: batch.bouquetN,
          minSchema: batch.minSchema ?? 1,
          createdAt: existing?.created_at || now,
          updatedAt: now,
        };
      });
    },
    async seal(version) {
      return withPgTransaction(pgPool, null, async (client) => {
        const res = await client.query(
          'SELECT version, state, manifest_key, first_key, pet_digest, approval_digest, species_n, bouquet_n, min_schema, created_at, updated_at FROM flora.releases WHERE version = $1 FOR UPDATE',
          [version],
        );
        const rel = res.rows[0];
        if (!rel) throw new FloraError(ERROR_CODES.NOT_FOUND, '待封存版本不存在', 'release_not_found');
        if (rel.state === 'revoked') {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '已撤销版本不可重新封存', 'release_revoked');
        }
        const now = normalizeIsoNow(clock);
        if (rel.state === 'staging') {
          await client.query("UPDATE flora.releases SET state = 'ready', updated_at = $2 WHERE version = $1", [version, now]);
        }
        return {
          version: rel.version,
          state: rel.state === 'staging' ? 'ready' : rel.state,
          manifestKey: rel.manifest_key,
          firstKey: rel.first_key,
          petDigest: rel.pet_digest,
          approvalDigest: rel.approval_digest,
          speciesN: Number(rel.species_n),
          bouquetN: Number(rel.bouquet_n),
          minSchema: Number(rel.min_schema),
          createdAt: rel.created_at,
          updatedAt: now,
        };
      });
    },
    async activate(expectedEpoch, version, { approvalDigest } = {}) {
      return withPgTransaction(pgPool, null, async (client) => {
        const headRes = await client.query(
          "SELECT slot, epoch, version, previous FROM flora.catalog_head WHERE slot = 'live' FOR UPDATE",
          [],
        );
        const headRow = headRes.rows[0] || { slot: 'live', epoch: 0, version: null, previous: null };
        if (Number(headRow.epoch) !== expectedEpoch) {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '发布代际已变更，请重新检查状态', 'epoch_conflict');
        }
        const relRes = await client.query(
          'SELECT version, state, approval_digest FROM flora.releases WHERE version = $1 FOR UPDATE',
          [version],
        );
        const rel = relRes.rows[0];
        if (!rel) throw new FloraError(ERROR_CODES.NOT_FOUND, '目标发布版本不存在', 'release_not_found');
        if (rel.state === 'revoked') {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '目标版本已被撤销', 'release_revoked');
        }
        if (approvalDigest && rel.approval_digest !== approvalDigest) {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '签核摘要不匹配', 'approval_digest_mismatch');
        }
        if (headRow.version === version && rel.state === 'committed') {
          return { noOp: true, epoch: Number(headRow.epoch), version: headRow.version, previous: headRow.previous };
        }
        if (rel.state !== 'ready' && rel.state !== 'committed') {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '目标版本尚未完成封存', 'release_not_ready');
        }
        const now = normalizeIsoNow(clock);
        await client.query("UPDATE flora.releases SET state = 'committed', updated_at = $2 WHERE version = $1", [version, now]);
        const nextEpoch = Number(headRow.epoch) + 1;
        const upd = await client.query(
          "UPDATE flora.catalog_head SET epoch = $1, version = $2, previous = $3, updated_at = $4 WHERE slot = 'live' AND epoch = $5",
          [nextEpoch, version, headRow.version, now, expectedEpoch],
        );
        if (upd.rowCount !== 1) {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '并发发布冲突', 'cas_failed');
        }
        return { noOp: false, epoch: nextEpoch, version, previous: headRow.version };
      });
    },
    async rollback(expectedEpoch, targetVersion) {
      return withPgTransaction(pgPool, null, async (client) => {
        const headRes = await client.query(
          "SELECT slot, epoch, version, previous FROM flora.catalog_head WHERE slot = 'live' FOR UPDATE",
          [],
        );
        const headRow = headRes.rows[0];
        if (!headRow || Number(headRow.epoch) !== expectedEpoch) {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '发布代际已变更，无法回滚', 'epoch_conflict');
        }
        const relRes = await client.query(
          'SELECT version, state FROM flora.releases WHERE version = $1',
          [targetVersion],
        );
        const rel = relRes.rows[0];
        if (!rel || rel.state !== 'committed') {
          throw new FloraError(ERROR_CODES.NOT_FOUND, '目标回滚版本不存在或不可用', 'rollback_target_invalid');
        }
        const now = normalizeIsoNow(clock);
        const nextEpoch = Number(headRow.epoch) + 1;
        await client.query(
          "UPDATE flora.catalog_head SET epoch = $1, version = $2, previous = $3, updated_at = $4 WHERE slot = 'live' AND epoch = $5",
          [nextEpoch, targetVersion, headRow.version, now, expectedEpoch],
        );
        return { epoch: nextEpoch, version: targetVersion, previous: headRow.version };
      });
    },
    async revoke(version) {
      return withPgTransaction(pgPool, null, async (client) => {
        const relRes = await client.query('SELECT version, state FROM flora.releases WHERE version = $1 FOR UPDATE', [version]);
        const rel = relRes.rows[0];
        if (!rel) throw new FloraError(ERROR_CODES.NOT_FOUND, '版本不存在', 'release_not_found');
        const now = normalizeIsoNow(clock);
        await client.query("UPDATE flora.releases SET state = 'revoked', updated_at = $2 WHERE version = $1", [version, now]);
        const headRes = await client.query("SELECT epoch, version FROM flora.catalog_head WHERE slot = 'live' FOR UPDATE", []);
        const headRow = headRes.rows[0];
        if (headRow && headRow.version === version) {
          await client.query(
            "UPDATE flora.catalog_head SET epoch = $1, version = NULL, previous = $2, updated_at = $3 WHERE slot = 'live'",
            [Number(headRow.epoch) + 1, version, now],
          );
        }
        return { version, state: 'revoked', updatedAt: now };
      });
    },
  };
}

export function createPostgresUserRepo({ pgPool, clock = () => Date.now() }) {
  if (!pgPool || typeof pgPool.connect !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:pgPool');
  }

  return {
    driver: 'postgres',
    async read(owner) {
      return withPgTransaction(pgPool, owner, async (client) => {
        const res = await client.query(
          'SELECT profile_id, profile, policy_version, rev, saved_total FROM flora.user_profiles WHERE _openid = $1',
          [owner],
        );
        const row = res.rows[0];
        if (!row) {
          return { hasProfile: false, policyAgreed: false, profile: null, rev: 0, savedTotal: 0 };
        }
        return {
          hasProfile: Boolean(row.profile),
          policyAgreed: Boolean(row.policy_version),
          profile: row.profile ? JSON.parse(JSON.stringify(row.profile)) : null,
          rev: Number(row.rev),
          savedTotal: Number(row.saved_total),
        };
      });
    },
    async getSaved(owner, bouquetId) {
      return withPgTransaction(pgPool, owner, async (client) => {
        const res = await client.query(
          'SELECT bouquet_id, saved_at, recipe FROM flora.saved_bouquets WHERE _openid = $1 AND bouquet_id = $2',
          [owner, bouquetId],
        );
        const row = res.rows[0];
        if (!row) return null;
        return {
          bouquetId: row.bouquet_id,
          savedAt: row.saved_at,
          recipe: JSON.parse(JSON.stringify(row.recipe)),
        };
      });
    },
    async page(owner, afterCursor = null, limit = 20) {
      return withPgTransaction(pgPool, owner, async (client) => {
        const rootRes = await client.query(
          'SELECT rev, saved_total FROM flora.user_profiles WHERE _openid = $1',
          [owner],
        );
        const root = rootRes.rows[0];
        if (!root) {
          return { items: [], rev: 0, savedTotal: 0, nextCursor: null };
        }
        const rev = Number(root.rev);
        if (afterCursor && typeof afterCursor.rev === 'number' && afterCursor.rev !== rev) {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '收藏列表已更新，请从首页刷新', 'page_rev_changed');
        }
        let rowsRes;
        if (afterCursor) {
          rowsRes = await client.query(
            `SELECT bouquet_id, saved_at, recipe FROM flora.saved_bouquets
             WHERE _openid = $1 AND (saved_at < $2 OR (saved_at = $2 AND bouquet_id > $3))
             ORDER BY saved_at DESC, bouquet_id ASC LIMIT $4`,
            [owner, afterCursor.savedAt, afterCursor.bouquetId, limit + 1],
          );
        } else {
          rowsRes = await client.query(
            `SELECT bouquet_id, saved_at, recipe FROM flora.saved_bouquets
             WHERE _openid = $1
             ORDER BY saved_at DESC, bouquet_id ASC LIMIT $2`,
            [owner, limit + 1],
          );
        }
        const hasMore = rowsRes.rows.length > limit;
        const slice = rowsRes.rows.slice(0, limit).map((r) => ({
          bouquetId: r.bouquet_id,
          savedAt: r.saved_at,
          recipe: JSON.parse(JSON.stringify(r.recipe)),
        }));
        const last = slice[slice.length - 1];
        return {
          items: slice,
          rev,
          savedTotal: Number(root.saved_total),
          nextCursor: hasMore && last
            ? { rev, savedAt: last.savedAt, bouquetId: last.bouquetId }
            : null,
        };
      });
    },
    async mutate(owner, mutation) {
      return withPgTransaction(pgPool, owner, async (client) => {
        const nowMs = clock();
        const nowIso = new Date(nowMs).toISOString();
        const newProfileId = `u_${crypto.randomBytes(12).toString('hex')}`;

        // 1. INSERT ON CONFLICT DO NOTHING 建根 + SELECT FOR UPDATE 锁根
        await client.query(
          `INSERT INTO flora.user_profiles (_openid, profile_id, rev, saved_total, updated_at)
           VALUES ($1, $2, 0, 0, $3)
           ON CONFLICT (_openid) DO NOTHING`,
          [owner, newProfileId, nowIso],
        );
        const rootRes = await client.query(
          'SELECT _openid, profile_id, profile, policy_version, policy_agreed_at, rev, saved_total FROM flora.user_profiles WHERE _openid = $1 FOR UPDATE',
          [owner],
        );
        const root = rootRes.rows[0];
        let rev = Number(root.rev);
        let savedTotal = Number(root.saved_total);

        // 2. 幂等记录检查（24h）
        const mutationId = mutation.mutationId;
        const requestHash = sha256Hex(canonicalJson({ type: mutation.type, payload: mutation.payload }));
        if (mutationId) {
          const opRes = await client.query(
            'SELECT request_hash, result, expires_at FROM flora.user_ops WHERE _openid = $1 AND mutation_id = $2',
            [owner, mutationId],
          );
          const existingOp = opRes.rows[0];
          if (existingOp && new Date(existingOp.expires_at).getTime() > nowMs) {
            if (existingOp.request_hash !== requestHash) {
              throw new FloraError(ERROR_CODES.IDEMPOTENCY_CONFLICT, '重复请求标识与内容不一致', 'idempotency_mismatch');
            }
            return JSON.parse(JSON.stringify(existingOp.result));
          }
        }

        // 3. 乐观锁 rev 检查
        if (mutation.expectedRev !== undefined && mutation.expectedRev !== rev) {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '数据版本已更新，请刷新后重试', 'rev_conflict');
        }

        async function assertBouquetInLiveSql(bouquetId) {
          const liveRes = await client.query(
            `SELECT 1 FROM flora.live_head h
             JOIN flora.bouquets b ON b.version = h.version AND b.id = $1
             WHERE h.slot = 'live' AND h.version IS NOT NULL`,
            [bouquetId],
          );
          if (liveRes.rows.length === 0) {
            throw new FloraError(ERROR_CODES.NOT_FOUND, '花束不存在或已下架', 'bouquet_not_in_live');
          }
        }

        let result;
        if (mutation.type === 'saved.set') {
          const { bouquetId, saved } = mutation.payload;
          const curRes = await client.query(
            'SELECT bouquet_id, saved_at, recipe FROM flora.saved_bouquets WHERE _openid = $1 AND bouquet_id = $2',
            [owner, bouquetId],
          );
          const existing = curRes.rows[0];
          if (saved) {
            if (existing) {
              result = {
                rev,
                savedTotal,
                saved: true,
                record: { bouquetId: existing.bouquet_id, savedAt: existing.saved_at, recipe: existing.recipe },
                undoId: null,
              };
            } else {
              await assertBouquetInLiveSql(bouquetId);
              if (savedTotal >= MAX_SAVED_BOUQUETS) {
                throw new FloraError(ERROR_CODES.LIMIT_EXCEEDED, '收藏数量已达 200 束上限', 'saved_limit_200');
              }
              const defaultRecipe = { selectedPrefs: [], customNote: '', customGreeting: '', budget: '', pickupTime: '' };
              await client.query(
                'INSERT INTO flora.saved_bouquets (_openid, bouquet_id, saved_at, recipe) VALUES ($1, $2, $3, $4)',
                [owner, bouquetId, nowIso, defaultRecipe],
              );
              savedTotal += 1;
              rev += 1;
              await client.query(
                'UPDATE flora.user_profiles SET rev = $2, saved_total = $3, updated_at = $4 WHERE _openid = $1',
                [owner, rev, savedTotal, nowIso],
              );
              result = {
                rev,
                savedTotal,
                saved: true,
                record: { bouquetId, savedAt: nowIso, recipe: defaultRecipe },
                undoId: null,
              };
            }
          } else if (!existing) {
            result = { rev, savedTotal, saved: false, record: null, undoId: null };
          } else {
            await client.query(
              'DELETE FROM flora.saved_bouquets WHERE _openid = $1 AND bouquet_id = $2',
              [owner, bouquetId],
            );
            savedTotal = Math.max(0, savedTotal - 1);
            rev += 1;
            await client.query(
              'UPDATE flora.user_profiles SET rev = $2, saved_total = $3, updated_at = $4 WHERE _openid = $1',
              [owner, rev, savedTotal, nowIso],
            );
            const undoId = crypto.randomUUID();
            await client.query(
              'INSERT INTO flora.user_undos (_openid, undo_id, bouquet_id, snapshot, consumed, expires_at) VALUES ($1, $2, $3, $4, false, $5)',
              [
                owner,
                undoId,
                bouquetId,
                { bouquetId: existing.bouquet_id, savedAt: existing.saved_at, recipe: existing.recipe },
                new Date(nowMs + UNDO_TTL_MS).toISOString(),
              ],
            );
            result = { rev, savedTotal, saved: false, record: null, undoId };
          }
        } else if (mutation.type === 'saved.restore') {
          const { undoId } = mutation.payload;
          const uRes = await client.query(
            'SELECT _openid, bouquet_id, snapshot, consumed, expires_at FROM flora.user_undos WHERE _openid = $1 AND undo_id = $2 FOR UPDATE',
            [owner, undoId],
          );
          const ticket = uRes.rows[0];
          if (!ticket) {
            throw new FloraError(ERROR_CODES.NOT_FOUND, '撤销票据不存在或已失效', 'undo_not_found');
          }
          if (ticket.consumed) {
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '撤销票据已使用', 'undo_already_consumed');
          }
          if (new Date(ticket.expires_at).getTime() <= nowMs) {
            await client.query('DELETE FROM flora.user_undos WHERE _openid = $1 AND undo_id = $2', [owner, undoId]);
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '撤销票据已过期', 'undo_expired');
          }
          const dupRes = await client.query(
            'SELECT 1 FROM flora.saved_bouquets WHERE _openid = $1 AND bouquet_id = $2',
            [owner, ticket.bouquet_id],
          );
          if (dupRes.rows.length > 0) {
            await client.query('UPDATE flora.user_undos SET consumed = true WHERE _openid = $1 AND undo_id = $2', [owner, undoId]);
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '该花束已被重新收藏，无法撤销', 'undo_overwritten');
          }
          await assertBouquetInLiveSql(ticket.bouquet_id);
          if (savedTotal >= MAX_SAVED_BOUQUETS) {
            throw new FloraError(ERROR_CODES.LIMIT_EXCEEDED, '收藏数量已达 200 束上限', 'saved_limit_200');
          }
          await client.query('UPDATE flora.user_undos SET consumed = true WHERE _openid = $1 AND undo_id = $2', [owner, undoId]);
          await client.query(
            'INSERT INTO flora.saved_bouquets (_openid, bouquet_id, saved_at, recipe) VALUES ($1, $2, $3, $4)',
            [owner, ticket.snapshot.bouquetId, ticket.snapshot.savedAt, ticket.snapshot.recipe],
          );
          savedTotal += 1;
          rev += 1;
          await client.query(
            'UPDATE flora.user_profiles SET rev = $2, saved_total = $3, updated_at = $4 WHERE _openid = $1',
            [owner, rev, savedTotal, nowIso],
          );
          result = { rev, savedTotal, record: ticket.snapshot };
        } else if (mutation.type === 'recipe.put') {
          const { bouquetId, recipe, addIfMissing } = mutation.payload;
          const curRes = await client.query(
            'SELECT bouquet_id, saved_at FROM flora.saved_bouquets WHERE _openid = $1 AND bouquet_id = $2',
            [owner, bouquetId],
          );
          let savedAt = curRes.rows[0]?.saved_at;
          if (!curRes.rows[0]) {
            if (!addIfMissing) {
              throw new FloraError(ERROR_CODES.NOT_FOUND, '请先收藏该花束再保存配方备注', 'saved_record_missing');
            }
            await assertBouquetInLiveSql(bouquetId);
            if (savedTotal >= MAX_SAVED_BOUQUETS) {
              throw new FloraError(ERROR_CODES.LIMIT_EXCEEDED, '收藏数量已达 200 束上限', 'saved_limit_200');
            }
            savedAt = nowIso;
            await client.query(
              'INSERT INTO flora.saved_bouquets (_openid, bouquet_id, saved_at, recipe) VALUES ($1, $2, $3, $4)',
              [owner, bouquetId, savedAt, recipe],
            );
            savedTotal += 1;
          } else {
            await client.query(
              'UPDATE flora.saved_bouquets SET recipe = $3 WHERE _openid = $1 AND bouquet_id = $2',
              [owner, bouquetId, recipe],
            );
          }
          rev += 1;
          await client.query(
            'UPDATE flora.user_profiles SET rev = $2, saved_total = $3, updated_at = $4 WHERE _openid = $1',
            [owner, rev, savedTotal, nowIso],
          );
          result = { rev, savedTotal, record: { bouquetId, savedAt, recipe } };
        } else if (mutation.type === 'profile.put') {
          const { nickname, avatarKey, city, bio, policyVersion } = mutation.payload;
          if (!root.policy_version && !policyVersion) {
            throw new FloraError(ERROR_CODES.BAD_REQUEST, '请先阅读并同意用户协议与隐私政策', 'policy_required');
          }
          const nextPolicyVersion = policyVersion || root.policy_version;
          const nextPolicyAgreedAt = policyVersion ? nowIso : root.policy_agreed_at;
          const previousAvatar = root.profile?.avatarKey || '';
          const nextProfile = {
            id: root.profile_id,
            nickname,
            avatarKey,
            city,
            bio,
            authMode: 'openid_profile',
          };
          rev += 1;
          await client.query(
            'UPDATE flora.user_profiles SET profile = $2, policy_version = $3, policy_agreed_at = $4, rev = $5, updated_at = $6 WHERE _openid = $1',
            [owner, nextProfile, nextPolicyVersion, nextPolicyAgreedAt, rev, nowIso],
          );
          result = {
            rev,
            savedTotal,
            hasProfile: true,
            policyAgreed: Boolean(nextPolicyVersion),
            profile: nextProfile,
            previousAvatarKey: previousAvatar !== avatarKey ? previousAvatar : '',
          };
        } else if (mutation.type === 'profile.clear') {
          const previousAvatar = root.profile?.avatarKey || '';
          rev += 1;
          await client.query(
            'UPDATE flora.user_profiles SET profile = NULL, rev = $2, updated_at = $3 WHERE _openid = $1',
            [owner, rev, nowIso],
          );
          result = {
            rev,
            savedTotal,
            hasProfile: false,
            policyAgreed: Boolean(root.policy_version),
            profile: null,
            previousAvatarKey: previousAvatar,
          };
        } else if (mutation.type === 'avatar.ticket.create') {
          const { ticketId, fileId, stagingFileId, expiresAtMs } = mutation.payload;
          await client.query(
            `INSERT INTO flora.user_avatar_tickets (_openid, ticket_id, file_id, staging_file_id, status, expires_at)
             VALUES ($1, $2, $3, $4, 'pending', $5)`,
            [owner, ticketId, fileId, stagingFileId, new Date(expiresAtMs).toISOString()],
          );
          result = { ticketId, fileId, stagingFileId, expiresAt: new Date(expiresAtMs).toISOString() };
        } else if (mutation.type === 'avatar.ticket.read') {
          const { ticketId } = mutation.payload;
          const tRes = await client.query(
            'SELECT file_id, staging_file_id, status, expires_at FROM flora.user_avatar_tickets WHERE _openid = $1 AND ticket_id = $2 FOR UPDATE',
            [owner, ticketId],
          );
          const ticket = tRes.rows[0];
          if (!ticket) throw new FloraError(ERROR_CODES.NOT_FOUND, '头像上传票据不存在', 'avatar_ticket_missing');
          if (ticket.status !== 'pending') throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '头像上传票据已失效', 'avatar_ticket_used');
          if (new Date(ticket.expires_at).getTime() <= nowMs) {
            await client.query("UPDATE flora.user_avatar_tickets SET status = 'revoked' WHERE _openid = $1 AND ticket_id = $2", [owner, ticketId]);
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '头像上传票据已过期', 'avatar_ticket_expired');
          }
          result = { ticketId, fileId: ticket.file_id, stagingFileId: ticket.staging_file_id };
        } else if (mutation.type === 'avatar.ticket.commit') {
          const { ticketId } = mutation.payload;
          const tRes = await client.query(
            'SELECT file_id, staging_file_id, status, expires_at FROM flora.user_avatar_tickets WHERE _openid = $1 AND ticket_id = $2 FOR UPDATE',
            [owner, ticketId],
          );
          const ticket = tRes.rows[0];
          if (!ticket) throw new FloraError(ERROR_CODES.NOT_FOUND, '头像上传票据不存在', 'avatar_ticket_missing');
          if (ticket.status !== 'pending') throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '头像上传票据已失效', 'avatar_ticket_used');
          if (new Date(ticket.expires_at).getTime() <= nowMs) {
            await client.query("UPDATE flora.user_avatar_tickets SET status = 'revoked' WHERE _openid = $1 AND ticket_id = $2", [owner, ticketId]);
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '头像上传票据已过期', 'avatar_ticket_expired');
          }
          await client.query("UPDATE flora.user_avatar_tickets SET status = 'committed' WHERE _openid = $1 AND ticket_id = $2", [owner, ticketId]);
          result = { ticketId, fileId: ticket.file_id, stagingFileId: ticket.staging_file_id };
        } else if (mutation.type === 'avatar.verifyOwner') {
          const { fileId } = mutation.payload;
          const vRes = await client.query(
            "SELECT 1 FROM flora.user_avatar_tickets WHERE _openid = $1 AND file_id = $2 AND status = 'committed'",
            [owner, fileId],
          );
          if (vRes.rows.length === 0) {
            throw new FloraError(ERROR_CODES.FORBIDDEN, '头像不属于当前账号或未完成校验', 'avatar_not_owned');
          }
          result = { ok: true };
        } else {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '不支持的写操作类型', 'unknown_mutation');
        }

        if (mutationId) {
          await client.query(
            `INSERT INTO flora.user_ops (_openid, mutation_id, request_hash, result, expires_at)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (_openid, mutation_id) DO UPDATE SET request_hash = EXCLUDED.request_hash, result = EXCLUDED.result, expires_at = EXCLUDED.expires_at`,
            [owner, mutationId, requestHash, result, new Date(nowMs + IDEMPOTENCY_TTL_MS).toISOString()],
          );
        }
        return JSON.parse(JSON.stringify(result));
      });
    },
  };
}

/**
 * 离线测试用 PostgreSQL 连接池模拟器：
 * - 强制校验 max <= 2；
 * - 模拟 `set_config('flora.owner', $1, true)` 行级安全 RLS 拦截（未设置或 owner 不匹配均不可见）；
 * - 模拟事务 BEGIN / COMMIT / ROLLBACK 快照隔离与行级锁串行化；
 * - 记录所有执行 SQL 与参数以便单测审计 100% 参数化与 RLS 绑定。
 */
export function createMockPostgresPool({ max = 2 } = {}) {
  assertSafePgPoolConfig({ max });
  const db = {
    releases: new Map(),
    catalog_head: { slot: 'live', epoch: 0, version: null, previous: null, updated_at: new Date().toISOString() },
    bouquets: new Map(),
    species: new Map(),
    user_profiles: new Map(),
    saved_bouquets: new Map(),
    user_ops: new Map(),
    user_undos: new Map(),
    user_avatar_tickets: new Map(),
    rate_limits: new Map(),
  };
  const queryLog = [];
  let txChain = Promise.resolve();

  function cloneState(src) {
    return {
      releases: new Map([...src.releases.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      catalog_head: JSON.parse(JSON.stringify(src.catalog_head)),
      bouquets: new Map([...src.bouquets.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      species: new Map([...src.species.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      user_profiles: new Map([...src.user_profiles.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      saved_bouquets: new Map([...src.saved_bouquets.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      user_ops: new Map([...src.user_ops.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      user_undos: new Map([...src.user_undos.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      user_avatar_tickets: new Map([...src.user_avatar_tickets.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      rate_limits: new Map([...src.rate_limits.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
    };
  }

  function executeOnState(state, rlsOwnerRef, sql, params) {
    const norm = sql.replace(/\s+/g, ' ').trim();
    queryLog.push({ sql: norm, params: params.length, rlsOwner: rlsOwnerRef.value });

    if (norm === 'BEGIN' || norm === 'COMMIT' || norm === 'ROLLBACK') {
      return { rows: [], rowCount: 0 };
    }
    if (norm.startsWith("SELECT set_config('flora.owner'")) {
      rlsOwnerRef.value = params[0];
      return { rows: [{ set_config: params[0] }], rowCount: 1 };
    }

    // RLS 守卫：所有私表查询必须绑定 rlsOwner 且与 params[0] 一致
    const checkRls = (targetOwner) => {
      if (!rlsOwnerRef.value || rlsOwnerRef.value !== targetOwner) return false;
      return true;
    };

    if (norm.includes('FROM flora.live_head WHERE slot = $1')) {
      const h = state.catalog_head;
      const rel = h.version ? state.releases.get(h.version) : null;
      const okRel = rel && rel.state === 'committed' ? rel : null;
      return {
        rows: [{
          ...h,
          manifest_key: okRel ? okRel.manifest_key : null,
          first_key: okRel ? okRel.first_key : null,
          min_schema: okRel ? okRel.min_schema : 1,
        }],
        rowCount: 1,
      };
    }
    if (norm.includes('FROM flora.live_head h JOIN flora.bouquets b')) {
      const h = state.catalog_head;
      const rel = h.version ? state.releases.get(h.version) : null;
      const b = h.version && rel?.state === 'committed' ? state.bouquets.get(`${h.version}|${params[0]}`) : null;
      return { rows: b ? [{ '?column?': 1 }] : [], rowCount: b ? 1 : 0 };
    }
    if (norm.startsWith('SELECT version, state, manifest_key') && norm.includes('FROM flora.releases WHERE version = $1')) {
      const r = state.releases.get(params[0]);
      return { rows: r ? [JSON.parse(JSON.stringify(r))] : [], rowCount: r ? 1 : 0 };
    }
    if (norm.startsWith('SELECT version, state, approval_digest FROM flora.releases')) {
      const r = state.releases.get(params[0]);
      return { rows: r ? [JSON.parse(JSON.stringify(r))] : [], rowCount: r ? 1 : 0 };
    }
    if (norm.startsWith('SELECT version, state FROM flora.releases WHERE version = $1')) {
      const r = state.releases.get(params[0]);
      return { rows: r ? [JSON.parse(JSON.stringify(r))] : [], rowCount: r ? 1 : 0 };
    }
    if (norm.startsWith('INSERT INTO flora.releases')) {
      const [version, manifest_key, first_key, pet_digest, approval_digest, species_n, bouquet_n, min_schema, now] = params;
      const existing = state.releases.get(version);
      state.releases.set(version, {
        version, state: 'staging', manifest_key, first_key, pet_digest, approval_digest,
        species_n, bouquet_n, min_schema, created_at: existing?.created_at || now, updated_at: now,
      });
      return { rows: [], rowCount: 1 };
    }
    if (norm.startsWith("UPDATE flora.releases SET state = 'ready'")) {
      const r = state.releases.get(params[0]);
      if (r) { r.state = 'ready'; r.updated_at = params[1]; }
      return { rows: [], rowCount: r ? 1 : 0 };
    }
    if (norm.startsWith("UPDATE flora.releases SET state = 'committed'")) {
      const r = state.releases.get(params[0]);
      if (r) { r.state = 'committed'; r.updated_at = params[1]; }
      return { rows: [], rowCount: r ? 1 : 0 };
    }
    if (norm.startsWith("UPDATE flora.releases SET state = 'revoked'")) {
      const r = state.releases.get(params[0]);
      if (r) { r.state = 'revoked'; r.updated_at = params[1]; }
      return { rows: [], rowCount: r ? 1 : 0 };
    }
    if (norm.startsWith('INSERT INTO flora.bouquets')) {
      const [version, id, detail_key, material_type, pet_safe] = params;
      const k = `${version}|${id}`;
      if (!state.bouquets.has(k)) {
        state.bouquets.set(k, { version, id, detail_key, material_type, pet_safe });
      }
      return { rows: [], rowCount: 1 };
    }
    if (norm.startsWith('INSERT INTO flora.species')) {
      const [version, id, detail_key, pet_safe] = params;
      const k = `${version}|${id}`;
      if (!state.species.has(k)) {
        state.species.set(k, { version, id, detail_key, pet_safe });
      }
      return { rows: [], rowCount: 1 };
    }
    if (norm.includes('FROM flora.bouquets t JOIN flora.committed_releases')) {
      const r = state.releases.get(params[0]);
      const b = r?.state === 'committed' ? state.bouquets.get(`${params[0]}|${params[1]}`) : null;
      return { rows: b ? [JSON.parse(JSON.stringify(b))] : [], rowCount: b ? 1 : 0 };
    }
    if (norm.includes('FROM flora.species t JOIN flora.committed_releases')) {
      const r = state.releases.get(params[0]);
      const s = r?.state === 'committed' ? state.species.get(`${params[0]}|${params[1]}`) : null;
      return { rows: s ? [JSON.parse(JSON.stringify(s))] : [], rowCount: s ? 1 : 0 };
    }
    if (norm.includes("FROM flora.catalog_head WHERE slot = 'live' FOR UPDATE")) {
      return { rows: [JSON.parse(JSON.stringify(state.catalog_head))], rowCount: 1 };
    }
    if (norm.startsWith('UPDATE flora.catalog_head SET epoch = $1, version = $2')) {
      const [nextEpoch, version, previous, updated_at, expectedEpoch] = params;
      if (Number(state.catalog_head.epoch) !== Number(expectedEpoch)) return { rows: [], rowCount: 0 };
      state.catalog_head = { slot: 'live', epoch: nextEpoch, version, previous, updated_at };
      return { rows: [], rowCount: 1 };
    }
    if (norm.startsWith('UPDATE flora.catalog_head SET epoch = $1, version = NULL')) {
      const [nextEpoch, previous, updated_at] = params;
      state.catalog_head = { slot: 'live', epoch: nextEpoch, version: null, previous, updated_at };
      return { rows: [], rowCount: 1 };
    }
    // Private tables (RLS enforced)
    if (norm.startsWith('INSERT INTO flora.user_profiles')) {
      const [owner, profile_id, now] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation on flora.user_profiles');
      if (!state.user_profiles.has(owner)) {
        state.user_profiles.set(owner, {
          _openid: owner, profile_id, profile: null, policy_version: null, policy_agreed_at: null,
          rev: 0, saved_total: 0, updated_at: now,
        });
      }
      return { rows: [], rowCount: 1 };
    }
    if (norm.startsWith('SELECT') && norm.includes('FROM flora.user_profiles WHERE _openid = $1')) {
      if (!checkRls(params[0])) return { rows: [], rowCount: 0 };
      const u = state.user_profiles.get(params[0]);
      return { rows: u ? [JSON.parse(JSON.stringify(u))] : [], rowCount: u ? 1 : 0 };
    }
    if (norm.startsWith('UPDATE flora.user_profiles SET rev = $2, saved_total = $3')) {
      const [owner, rev, saved_total, updated_at] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation');
      const u = state.user_profiles.get(owner);
      if (u) { u.rev = rev; u.saved_total = saved_total; u.updated_at = updated_at; }
      return { rows: [], rowCount: u ? 1 : 0 };
    }
    if (norm.startsWith('UPDATE flora.user_profiles SET profile = $2')) {
      const [owner, profile, policy_version, policy_agreed_at, rev, updated_at] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation');
      const u = state.user_profiles.get(owner);
      if (u) {
        u.profile = JSON.parse(JSON.stringify(profile));
        u.policy_version = policy_version;
        u.policy_agreed_at = policy_agreed_at;
        u.rev = rev;
        u.updated_at = updated_at;
      }
      return { rows: [], rowCount: u ? 1 : 0 };
    }
    if (norm.startsWith('UPDATE flora.user_profiles SET profile = NULL')) {
      const [owner, rev, updated_at] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation');
      const u = state.user_profiles.get(owner);
      if (u) { u.profile = null; u.rev = rev; u.updated_at = updated_at; }
      return { rows: [], rowCount: u ? 1 : 0 };
    }
    if (norm.startsWith('SELECT') && norm.includes('FROM flora.saved_bouquets WHERE _openid = $1 AND bouquet_id = $2')) {
      if (!checkRls(params[0])) return { rows: [], rowCount: 0 };
      const s = state.saved_bouquets.get(`${params[0]}|${params[1]}`);
      return { rows: s ? [JSON.parse(JSON.stringify(s))] : [], rowCount: s ? 1 : 0 };
    }
    if (norm.startsWith('SELECT') && norm.includes('FROM flora.saved_bouquets WHERE _openid = $1')) {
      if (!checkRls(params[0])) return { rows: [], rowCount: 0 };
      let rows = [...state.saved_bouquets.values()].filter((r) => r._openid === params[0]);
      rows.sort((a, b) => {
        if (a.saved_at !== b.saved_at) return a.saved_at < b.saved_at ? 1 : -1;
        return a.bouquet_id < b.bouquet_id ? -1 : a.bouquet_id > b.bouquet_id ? 1 : 0;
      });
      if (norm.includes('saved_at < $2')) {
        const [, savedAt, bouquetId, limit] = params;
        rows = rows.filter((r) => r.saved_at < savedAt || (r.saved_at === savedAt && r.bouquet_id > bouquetId)).slice(0, limit);
      } else {
        rows = rows.slice(0, params[1]);
      }
      return { rows: rows.map((r) => JSON.parse(JSON.stringify(r))), rowCount: rows.length };
    }
    if (norm.startsWith('INSERT INTO flora.saved_bouquets')) {
      const [owner, bouquet_id, saved_at, recipe] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation');
      state.saved_bouquets.set(`${owner}|${bouquet_id}`, { _openid: owner, bouquet_id, saved_at, recipe: JSON.parse(JSON.stringify(recipe)) });
      return { rows: [], rowCount: 1 };
    }
    if (norm.startsWith('UPDATE flora.saved_bouquets SET recipe = $3')) {
      const [owner, bouquet_id, recipe] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation');
      const s = state.saved_bouquets.get(`${owner}|${bouquet_id}`);
      if (s) s.recipe = JSON.parse(JSON.stringify(recipe));
      return { rows: [], rowCount: s ? 1 : 0 };
    }
    if (norm.startsWith('DELETE FROM flora.saved_bouquets')) {
      const [owner, bouquet_id] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation');
      const deleted = state.saved_bouquets.delete(`${owner}|${bouquet_id}`) ? 1 : 0;
      return { rows: [], rowCount: deleted };
    }
    if (norm.startsWith('SELECT') && norm.includes('FROM flora.user_ops WHERE _openid = $1 AND mutation_id = $2')) {
      if (!checkRls(params[0])) return { rows: [], rowCount: 0 };
      const op = state.user_ops.get(`${params[0]}|${params[1]}`);
      return { rows: op ? [JSON.parse(JSON.stringify(op))] : [], rowCount: op ? 1 : 0 };
    }
    if (norm.startsWith('INSERT INTO flora.user_ops')) {
      const [owner, mutation_id, request_hash, result, expires_at] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation');
      state.user_ops.set(`${owner}|${mutation_id}`, {
        _openid: owner, mutation_id, request_hash, result: JSON.parse(JSON.stringify(result)), expires_at,
      });
      return { rows: [], rowCount: 1 };
    }
    if (norm.startsWith('INSERT INTO flora.user_undos')) {
      const [owner, undo_id, bouquet_id, snapshot, expires_at] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation');
      state.user_undos.set(`${owner}|${undo_id}`, {
        _openid: owner, undo_id, bouquet_id, snapshot: JSON.parse(JSON.stringify(snapshot)), consumed: false, expires_at,
      });
      return { rows: [], rowCount: 1 };
    }
    if (norm.startsWith('SELECT') && norm.includes('FROM flora.user_undos WHERE _openid = $1 AND undo_id = $2')) {
      if (!checkRls(params[0])) return { rows: [], rowCount: 0 };
      const u = state.user_undos.get(`${params[0]}|${params[1]}`);
      return { rows: u ? [JSON.parse(JSON.stringify(u))] : [], rowCount: u ? 1 : 0 };
    }
    if (norm.startsWith('UPDATE flora.user_undos SET consumed = true')) {
      const [owner, undo_id] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation');
      const u = state.user_undos.get(`${owner}|${undo_id}`);
      if (u) u.consumed = true;
      return { rows: [], rowCount: u ? 1 : 0 };
    }
    if (norm.startsWith('DELETE FROM flora.user_undos')) {
      const [owner, undo_id] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation');
      state.user_undos.delete(`${owner}|${undo_id}`);
      return { rows: [], rowCount: 1 };
    }
    if (norm.startsWith('INSERT INTO flora.user_avatar_tickets')) {
      const [owner, ticket_id, file_id, staging_file_id, expires_at] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation');
      state.user_avatar_tickets.set(`${owner}|${ticket_id}`, {
        _openid: owner, ticket_id, file_id, staging_file_id, status: 'pending', expires_at,
      });
      return { rows: [], rowCount: 1 };
    }
    if (norm.includes('FROM flora.user_avatar_tickets WHERE _openid = $1 AND ticket_id = $2')) {
      if (!checkRls(params[0])) return { rows: [], rowCount: 0 };
      const t = state.user_avatar_tickets.get(`${params[0]}|${params[1]}`);
      return { rows: t ? [JSON.parse(JSON.stringify(t))] : [], rowCount: t ? 1 : 0 };
    }
    if (norm.includes("FROM flora.user_avatar_tickets WHERE _openid = $1 AND file_id = $2 AND status = 'committed'")) {
      if (!checkRls(params[0])) return { rows: [], rowCount: 0 };
      const found = [...state.user_avatar_tickets.values()].some(
        (t) => t._openid === params[0] && t.file_id === params[1] && t.status === 'committed',
      );
      return { rows: found ? [{ '?column?': 1 }] : [], rowCount: found ? 1 : 0 };
    }
    if (norm.startsWith("UPDATE flora.user_avatar_tickets SET status = 'committed'")) {
      const [owner, ticket_id] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation');
      const t = state.user_avatar_tickets.get(`${owner}|${ticket_id}`);
      if (t) t.status = 'committed';
      return { rows: [], rowCount: t ? 1 : 0 };
    }
    if (norm.startsWith("UPDATE flora.user_avatar_tickets SET status = 'revoked'")) {
      const [owner, ticket_id] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation');
      const t = state.user_avatar_tickets.get(`${owner}|${ticket_id}`);
      if (t) t.status = 'revoked';
      return { rows: [], rowCount: t ? 1 : 0 };
    }
    if (norm.startsWith('INSERT INTO flora.rate_limits')) {
      const [owner, bucket, window_start] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation on flora.rate_limits');
      const k = `${owner}|${bucket}|${window_start}`;
      const existing = state.rate_limits.get(k);
      const nextHits = (existing ? existing.hits : 0) + 1;
      state.rate_limits.set(k, { _openid: owner, bucket, window_start, hits: nextHits });
      return { rows: [{ hits: nextHits }], rowCount: 1 };
    }

    throw new Error(`Unsupported mock PG SQL: ${norm}`);
  }

  return {
    max,
    queryLog,
    async query(sql, params = []) {
      return executeOnState(db, { value: null }, sql, params);
    },
    async connect() {
      // 串行化事务以忠实模拟 SELECT FOR UPDATE 锁语义
      let releaseLock;
      const myTurn = txChain;
      txChain = new Promise((resolve) => {
        releaseLock = resolve;
      });
      await myTurn;

      let working = cloneState(db);
      let inTx = false;
      const rlsOwnerRef = { value: null };
      let released = false;

      return {
        async query(sql, params = []) {
          const norm = sql.replace(/\s+/g, ' ').trim();
          if (norm === 'BEGIN') {
            inTx = true;
            working = cloneState(db);
            rlsOwnerRef.value = null;
            return { rows: [], rowCount: 0 };
          }
          if (norm === 'COMMIT') {
            Object.assign(db, working);
            inTx = false;
            rlsOwnerRef.value = null;
            return { rows: [], rowCount: 0 };
          }
          if (norm === 'ROLLBACK') {
            inTx = false;
            rlsOwnerRef.value = null;
            return { rows: [], rowCount: 0 };
          }
          return executeOnState(inTx ? working : db, rlsOwnerRef, sql, params);
        },
        release() {
          if (!released) {
            released = true;
            releaseLock();
          }
        },
      };
    },
  };
}
