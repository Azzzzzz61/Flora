import { newFeedbackRecord } from './feedback-record.mjs';
import { transition } from './avatar-ticket.mjs';
import crypto from 'node:crypto';
import { ERROR_CODES, FloraError } from '../errors.mjs';
import {
  IDEMPOTENCY_TTL_MS,
  MAX_SAVED_BOUQUETS,
  UNDO_TTL_MS,
  canonicalJson,
  sha256Hex,
} from '../validation.mjs';
import { withPgTransaction } from './transaction.mjs';
export function createPostgresUserRepo({ pgPool, clock = () => Date.now() }) {
  if (!pgPool || typeof pgPool.connect !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:pgPool');
  }

  return {
    driver: 'postgres',
    async createUserFeedback(input) {
      const row = newFeedbackRecord(input);
      return withPgTransaction(pgPool, row._openid, async client => {
        // INSERT only. RETURNING would require a user SELECT policy.
        await client.query(
          `INSERT INTO flora.user_feedback (id, openid, category, content, contact, client_meta, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $7)`,
          [row.id, row._openid, row.category, row.content, row.contact, JSON.stringify(row.clientMeta), row.createdAt],
        );
        return row;
      });
    },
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
          savedAt: new Date(row.saved_at).toISOString(),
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
          savedAt: new Date(r.saved_at).toISOString(),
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
      }, true);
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
            `SELECT 1 FROM flora.live_bouquets WHERE id = $1`,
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
          if (avatarKey.startsWith('cloud://')) {
            const owned = await client.query(
              "SELECT 1 FROM flora.user_avatar_tickets WHERE _openid = $1 AND file_id = $2 AND status = 'committed'", [owner, avatarKey]);
            if (!owned.rowCount) throw new FloraError(ERROR_CODES.FORBIDDEN, '无权使用该头像');
          }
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
          const { ticketId, fileId, stagingFileId, expiresAtMs, mimeType, maxBytes } = mutation.payload;
          const meta = { mimeType, maxBytes };
          await client.query(
            `INSERT INTO flora.user_avatar_tickets (_openid, ticket_id, file_id, staging_file_id, status, expires_at, metadata)
             VALUES ($1, $2, $3, $4, 'pending', $5, $6)`,
            [owner, ticketId, fileId, stagingFileId, new Date(expiresAtMs).toISOString(), meta],
          );
          result = { ticketId, fileId, stagingFileId, expiresAt: new Date(expiresAtMs).toISOString() };
        } else if (mutation.type.startsWith('avatar.ticket.')) {
          const { ticketId } = mutation.payload;
          const { rows: [row] } = await client.query(
            'SELECT file_id, staging_file_id, status, expires_at, metadata FROM flora.user_avatar_tickets WHERE _openid = $1 AND ticket_id = $2 FOR UPDATE',
            [owner, ticketId]);
          result = transition(row && { ...row.metadata, status: row.status, fileId: row.file_id,
            stagingFileId: row.staging_file_id, expiresAtMs: new Date(row.expires_at).getTime() }, mutation, clock());
          if (row.status !== 'committed') {
            const update = await client.query(
              `UPDATE flora.user_avatar_tickets SET metadata = $3, file_id = $4, status = $5
               WHERE _openid = $1 AND ticket_id = $2 AND status = 'pending'
               AND (metadata->>'attemptId') IS NOT DISTINCT FROM $6::text`,
              [owner, ticketId, result, result.fileId, result.status, row.metadata?.attemptId ?? null]);
            if (update.rowCount !== 1) throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
          }
        } else {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '不支持的写操作类型', 'unknown_mutation');
        }

        if (result.previousAvatarKey?.startsWith('cloud://')) {
          await client.query("UPDATE flora.user_avatar_tickets SET status = 'revoked' WHERE _openid = $1 AND file_id = $2 AND status = 'committed'",
            [owner, result.previousAvatarKey]);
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
