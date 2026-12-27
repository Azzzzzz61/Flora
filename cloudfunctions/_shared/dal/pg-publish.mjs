import { checkPlan, memberDigest } from '../release-integrity.mjs';
import { ERROR_CODES, FloraError } from '../errors.mjs';
import { normalizeIsoNow } from './time.mjs';
import { withPgTransaction } from './transaction.mjs';
import { createPgReader } from './pg-reader.mjs';
export function createPostgresCatalogRepo({ pgPool, clock = () => Date.now() }) {
  if (!pgPool || typeof pgPool.connect !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:pgPool');
  }

  async function activateTx(client, expectedEpoch, version, approvalDigest) {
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
  }

  return {
    driver: 'postgres',
    ...createPgReader({ pgPool, clock }),
    async release(version) {
      const res = await pgPool.query(
        'SELECT version, state, manifest_key, first_key, pet_digest, approval_digest, species_n, bouquet_n, min_schema, created_at, updated_at, plan_digest, object_digest, member_digest, promotion FROM flora.releases WHERE version = $1',
        [version],
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        version: row.version,
        state: row.state, planDigest: row.plan_digest, objectDigest: row.object_digest,
        memberDigest: row.member_digest, promotion: row.promotion, membersReady: Boolean(row.plan_digest),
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
    async putPage(hash, rows) {
      await pgPool.query('INSERT INTO flora.publish_pages (page_key, payload) VALUES ($1, $2::jsonb) ON CONFLICT DO NOTHING',
        ['p' + hash, JSON.stringify(rows)]);
    },
    async getPage(hash) {
      const result = await pgPool.query('SELECT payload FROM flora.publish_pages WHERE page_key = $1', ['p' + hash]);
      return result.rows[0]?.payload;
    },
    async mergeEvidence(plan, page, entries) {
      await pgPool.query(`INSERT INTO flora.publish_pages (page_key, payload) VALUES ($1, $2::jsonb)
        ON CONFLICT (page_key) DO UPDATE SET payload = flora.publish_pages.payload || EXCLUDED.payload`,
        ['j' + plan + ':' + page, JSON.stringify(entries)]);
    },
    async readEvidence(plan, page) {
      const result = await pgPool.query('SELECT payload FROM flora.publish_pages WHERE page_key = $1', ['j' + plan + ':' + page]);
      return result.rows[0]?.payload;
    },
    async stage(batch) {
      return withPgTransaction(pgPool, null, async (client) => {
        const existingRes = await client.query(
          'SELECT version, state, manifest_key, first_key, pet_digest, approval_digest, species_n, bouquet_n, min_schema, created_at, updated_at, plan_digest, object_digest, member_digest FROM flora.releases WHERE version = $1 FOR UPDATE',
          [batch.version],
        );
        const existing = existingRes.rows[0];
        if (existing) {
          checkPlan({ state: existing.state, planDigest: existing.plan_digest }, batch.planDigest);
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
        const inserted = await client.query(
          `INSERT INTO flora.releases (version, state, manifest_key, first_key, pet_digest, approval_digest, species_n, bouquet_n, min_schema, created_at, updated_at, plan_digest, object_digest, member_digest)
           VALUES ($1, 'staging', $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11, $12)
           ON CONFLICT (version) DO NOTHING`,
          [batch.version, batch.manifestKey, batch.firstKey, batch.petDigest, batch.approvalDigest, batch.speciesN,
            batch.bouquetN, batch.minSchema ?? 1, now, batch.planDigest, batch.objectDigest, batch.memberDigest],
        );
        if (inserted.rowCount !== 1) throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '发布计划并发冲突');
        // 两次参数化集合写入。表约束和事务内封存复核仍独立于应用层执行。
        for (const b of batch.bouquets || []) {
          if (!['fresh','dried-preserved'].includes(b.materialType) || (b.petSafe && b.materialType !== 'fresh')) {
            throw new FloraError(ERROR_CODES.BAD_REQUEST, '非法材质或养宠标记');
          }
        }
        await client.query(
          `INSERT INTO flora.bouquets (version, id, detail_key, material_type, pet_safe)
           SELECT $1, id, "detailKey", "materialType", "petSafe"
           FROM jsonb_to_recordset($2::jsonb) AS m(id text, "detailKey" text, "materialType" text, "petSafe" boolean)`,
          [batch.version, JSON.stringify(batch.bouquets || [])]);
        await client.query(
          `INSERT INTO flora.species (version, id, detail_key, pet_safe)
           SELECT $1, id, "detailKey", "petSafe"
           FROM jsonb_to_recordset($2::jsonb) AS m(id text, "detailKey" text, "petSafe" boolean)`,
          [batch.version, JSON.stringify(batch.species || [])]);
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
    async updatePromotion(version, update) {
      return withPgTransaction(pgPool, null, async (client) => {
        const head = await client.query("SELECT epoch FROM flora.catalog_head WHERE slot = 'live' FOR UPDATE", []);
        const { rows: [row] } = await client.query(
          'SELECT version, state, manifest_key, plan_digest, object_digest, promotion FROM flora.releases WHERE version = $1 FOR UPDATE', [version]);
        const promotion = update(row && {
          state: row.state, planDigest: row.plan_digest, objectDigest: row.object_digest,
          membersReady: Boolean(row.plan_digest), promotion: row.promotion,
        }, Number(head.rows[0]?.epoch ?? 0));
        const result = await client.query("UPDATE flora.releases SET promotion = $2 WHERE version = $1 AND state IN ('staging', 'committed')",
          [version, promotion]);
        if (result.rowCount !== 1) throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
        return promotion;
      });
    },
    async seal(version, planDigest, members, activation, proof) {
      return withPgTransaction(pgPool, null, async (client) => {
        if (activation) await client.query("SELECT epoch FROM flora.catalog_head WHERE slot = 'live' FOR UPDATE", []);
        const res = await client.query(
          'SELECT version, state, manifest_key, first_key, pet_digest, approval_digest, species_n, bouquet_n, min_schema, created_at, updated_at, plan_digest, object_digest, member_digest, promotion FROM flora.releases WHERE version = $1 FOR UPDATE',
          [version],
        );
        const rel = res.rows[0];
        if (!rel) throw new FloraError(ERROR_CODES.NOT_FOUND, '待封存版本不存在', 'release_not_found');
        checkPlan({ state: rel.state, planDigest: rel.plan_digest }, planDigest);
        if (!proof || proof !== rel.promotion?.digest || rel.promotion.bits.includes('0')) throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
        const bouquets = await client.query('SELECT id, detail_key, material_type, pet_safe FROM flora.bouquets WHERE version = $1', [version]);
        const species = await client.query('SELECT id, detail_key, pet_safe FROM flora.species WHERE version = $1', [version]);
        const convert = r => ({ id: r.id, detailKey: r.detail_key, petSafe: r.pet_safe, ...(r.material_type ? { materialType: r.material_type } : {}) });
        const actual = memberDigest({ bouquets: bouquets.rows.map(convert), species: species.rows.map(convert) });
        if (actual !== rel.member_digest || actual !== memberDigest(members)) throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '成员索引未就绪');
        if (rel.state === 'revoked') {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '已撤销版本不可重新封存', 'release_revoked');
        }
        const now = normalizeIsoNow(clock);
        if (rel.state === 'staging') {
          const cas = await client.query("UPDATE flora.releases SET state = 'ready', updated_at = $2 WHERE version = $1 AND plan_digest = $3 AND state = 'staging'", [version, now, planDigest]);
          if (cas.rowCount !== 1) throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
        }
        if (activation) return { state: 'ready', ...await activateTx(client, activation.expectedEpoch, version, activation.approvalDigest) };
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
        return activateTx(client, expectedEpoch, version, approvalDigest);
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
