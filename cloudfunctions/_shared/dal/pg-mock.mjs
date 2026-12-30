import { assertSafePgPoolConfig } from './pg-config.mjs';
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
    publish_pages: new Map(),
    catalog_head: { slot: 'live', epoch: 0, version: null, previous: null, updated_at: new Date().toISOString() },
    bouquets: new Map(),
    species: new Map(),
    user_profiles: new Map(),
    saved_bouquets: new Map(),
    user_ops: new Map(),
    user_undos: new Map(),
    user_avatar_tickets: new Map(),
    user_feedback: new Map(),
    rate_limits: new Map(),
  };
  const queryLog = [];
  let txChain = Promise.resolve();

  function cloneState(src) {
    return {
      publish_pages: new Map(src.publish_pages),
      releases: new Map([...src.releases.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      catalog_head: JSON.parse(JSON.stringify(src.catalog_head)),
      bouquets: new Map([...src.bouquets.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      species: new Map([...src.species.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      user_profiles: new Map([...src.user_profiles.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      saved_bouquets: new Map([...src.saved_bouquets.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      user_ops: new Map([...src.user_ops.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      user_undos: new Map([...src.user_undos.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      user_avatar_tickets: new Map([...src.user_avatar_tickets.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      user_feedback: structuredClone(src.user_feedback),
      rate_limits: new Map([...src.rate_limits.entries()].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
    };
  }

  function executeOnState(state, rlsOwnerRef, sql, params) {
    const norm = sql.replace(/\s+/g, ' ').trim();
    queryLog.push({ sql: norm, params: params.length, rlsOwner: rlsOwnerRef.value });

    if (norm.startsWith('BEGIN') || norm === 'COMMIT' || norm === 'ROLLBACK') {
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
    if (norm.includes('FROM flora.live_bouquets')) {
      const h = state.catalog_head;
      const rel = h.version ? state.releases.get(h.version) : null;
      const b = h.version && rel?.state === 'committed' ? state.bouquets.get(`${h.version}|${params[0]}`) : null;
      return { rows: b ? [{ '?column?': 1 }] : [], rowCount: b ? 1 : 0 };
    }
    if (norm.includes('FROM flora.committed_releases WHERE version = $1')) {
      const r = state.releases.get(params[0]);
      return { rows: r?.state === 'committed' ? [r] : [] };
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
    if (norm.startsWith('INSERT INTO flora.publish_pages')) {
      const [key, value] = params;
      const old = state.publish_pages.get(key);
      if (!old || norm.includes('DO UPDATE')) {
        state.publish_pages.set(key, old && norm.includes('||') ? { ...old, ...JSON.parse(value) } : JSON.parse(value));
      }
      return { rows: [], rowCount: 1 };
    }
    if (norm.startsWith('UPDATE flora.publish_pages SET payload')) {
      if (state.publish_pages.has(params[0])) state.publish_pages.set(params[0], {});
      return { rows: [], rowCount: 1 };
    }
    if (norm.startsWith('SELECT payload FROM flora.publish_pages')) {
      const payload = state.publish_pages.get(params[0]);
      return { rows: payload ? [{ payload }] : [], rowCount: payload ? 1 : 0 };
    }
    if (norm.startsWith('INSERT INTO flora.releases')) {
      const [version, manifest_key, first_key, pet_digest, approval_digest, species_n, bouquet_n, min_schema, now, plan_digest, object_digest, member_digest] = params;
      const existing = state.releases.get(version);
      state.releases.set(version, {
        version, state: 'staging', manifest_key, first_key, pet_digest, approval_digest,
        species_n, bouquet_n, min_schema, plan_digest, object_digest, member_digest, created_at: existing?.created_at || now, updated_at: now,
      });
      return { rows: [], rowCount: 1 };
    }
    if (norm.startsWith("UPDATE flora.releases SET promotion = $2")) {
      const row = state.releases.get(params[0]);
      if (!['staging','committed'].includes(row?.state)) return { rows: [], rowCount: 0 };
      row.promotion = structuredClone(params[1]);
      return { rows: [], rowCount: 1 };
    }
    if (norm.startsWith("UPDATE flora.releases SET state = 'ready'")) {
      const r = state.releases.get(params[0]);
      if (r?.plan_digest !== params[2] || r?.state !== 'staging') return { rows: [], rowCount: 0 };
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
    if (norm.startsWith('SELECT id, detail_key,') || norm.startsWith('SELECT count(*) AS n FROM flora.')) {
      const table = norm.includes('flora.bouquets') ? state.bouquets : state.species;
      const rows = [...table.values()].filter(r => r.version === params[0]);
      if (norm.startsWith('SELECT count')) return { rows: [{ n: rows.length }], rowCount: 1 };
      const page = rows.sort((a,b) => a.id.localeCompare(b.id)).slice(params[1], params[1] + 500);
      return { rows: page, rowCount: page.length };
    }
    if (norm.startsWith('INSERT INTO flora.bouquets') || norm.startsWith('INSERT INTO flora.species')) {
      const table = norm.includes('flora.bouquets') ? state.bouquets : state.species;
      const [version, data] = params;
      const rows = JSON.parse(data);
      for (const { id, detailKey, materialType, petSafe } of rows) {
        const key = version + '|' + id;
        if (table.has(key) && norm.includes('DO NOTHING')) continue;
        if (table.has(key)) throw new Error('duplicate member');
        table.set(key, { version, id, detail_key: detailKey, material_type: materialType, pet_safe: petSafe });
      }
      return { rows: [], rowCount: rows.length };
    }
    if (norm.includes('FROM flora.committed_bouquets t')) {
      const r = state.releases.get(params[0]);
      const b = r?.state === 'committed' ? state.bouquets.get(`${params[0]}|${params[1]}`) : null;
      return { rows: b ? [JSON.parse(JSON.stringify(b))] : [], rowCount: b ? 1 : 0 };
    }
    if (norm.includes('FROM flora.committed_species t')) {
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
      const [owner, ticket_id, file_id, staging_file_id, expires_at, metadata] = params;
      if (!checkRls(owner)) throw new Error('RLS policy violation');
      state.user_avatar_tickets.set(`${owner}|${ticket_id}`, {
        _openid: owner, ticket_id, file_id, staging_file_id, status: 'pending', expires_at, metadata,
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
    if (norm.startsWith('UPDATE flora.user_avatar_tickets SET metadata')) {
      const [owner, id, metadata, file_id, status, attemptId] = params;
      const row = state.user_avatar_tickets.get(`${owner}|${id}`);
      if (!checkRls(owner) || row?.status !== 'pending' || (row.metadata.attemptId ?? null) !== attemptId) return { rowCount: 0 };
      Object.assign(row, { metadata, file_id, status });
      return { rowCount: 1 };
    }
    if (norm.startsWith("UPDATE flora.user_avatar_tickets SET status = 'revoked'")) {
      const t = [...state.user_avatar_tickets.values()].find(x => x._openid === params[0] && x.file_id === params[1]);
      if (t && checkRls(params[0])) t.status = 'revoked';
      return { rows: [], rowCount: t ? 1 : 0 };
    }
    if (norm.startsWith('INSERT INTO flora.user_feedback')) {
      const [id, openid, category, content, contact, meta, createdAt] = params;
      if (!checkRls(openid)) throw new Error('RLS policy violation on flora.user_feedback');
      state.user_feedback.set(id, { id, openid, category, content, contact, clientMeta: JSON.parse(meta),
        status: 'unread', devNote: '', createdAt, updatedAt: createdAt });
      return { rows: [], rowCount: 1 };
    }
    if (norm.includes('FROM flora.user_feedback')) {
      const [category, status, limit, offset] = params;
      const rows = [...state.user_feedback.values()].filter(r => category === 'all' || r.category === category);
      if (norm.includes('GROUP BY status')) {
        const counts = new Map();
        for (const r of rows) counts.set(r.status, (counts.get(r.status) || 0) + 1);
        return { rows: [...counts].map(([status, total]) => ({ status, total })), rowCount: counts.size };
      }
      const items = rows.filter(r => status === 'all' || r.status === status)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .slice(offset, offset + limit);
      return { rows: items, rowCount: items.length };
    }
    if (norm.startsWith('UPDATE flora.user_feedback')) {
      const [id, status, note, updatedAt] = params;
      const row = state.user_feedback.get(id);
      if (!row) return { rows: [], rowCount: 0 };
      Object.assign(row, { status: status ?? row.status, devNote: note ?? row.devNote, updatedAt });
      return { rows: [row], rowCount: 1 };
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
          if (norm.startsWith('BEGIN')) {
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
