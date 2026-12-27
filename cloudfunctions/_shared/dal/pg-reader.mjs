import { ERROR_CODES, FloraError } from '../errors.mjs';
import { normalizeIsoNow } from './time.mjs';
export function createPgReader({ pgPool, clock = () => Date.now() }) {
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
        'SELECT version, state, manifest_key, first_key, pet_digest, species_n, bouquet_n, min_schema, created_at, updated_at FROM flora.committed_releases WHERE version = $1',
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
        speciesN: Number(row.species_n),
        bouquetN: Number(row.bouquet_n),
        minSchema: Number(row.min_schema),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    },
    async contains(version, kind, id) {
      const table = kind === 'species' ? 'flora.committed_species' : 'flora.committed_bouquets';
      const res = await pgPool.query(
        `SELECT 1 FROM ${table} t WHERE t.version = $1 AND t.id = $2`,
        [version, id],
      );
      return res.rows.length > 0;
    },
    async getMember(version, kind, id) {
      const table = kind === 'species' ? 'flora.committed_species' : 'flora.committed_bouquets';
      const cols = kind === 'species'
        ? 't.version, t.id, t.detail_key, t.pet_safe'
        : 't.version, t.id, t.detail_key, t.material_type, t.pet_safe';
      const res = await pgPool.query(
        `SELECT ${cols} FROM ${table} t WHERE t.version = $1 AND t.id = $2`,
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
  };
}
