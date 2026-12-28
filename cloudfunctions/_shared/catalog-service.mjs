import crypto from 'node:crypto';
import {
  CATALOG_ALGO_VERSION,
  FORM_LABEL_MAP,
  LEGACY_BOUQUET_FORM_MAP,
  buildSimilarBouquetsIndex,
  buildSpeciesBouquetIndex,
  matchScenePickerBouquets,
  normalizeBouquetRecord,
  queryAndRankBouquets,
  querySpeciesList,
} from '../../workbench/shared/catalog-algo.mjs';
import { ERROR_CODES, FloraError } from './errors.mjs';
import {
  MAX_BATCH_IDS,
  assertAllowedKeys,
  assertNonNegativeInt,
  assertSafeId,
  assertSha256,
  canonicalJson,
  sha256Hex,
  validateKeyword,
} from './validation-core.mjs';

/**
 * 公开只读目录领域服务（供 cloudfunctions/flora-catalog 独占调用）
 *
 * 严格遵循 cloudbase-arch-contract.md §1.2 & §2.1：
 * - 只读已提交且未撤销版本（state === 'committed'）；
 * - 实例内 single-flight + LRU 最多缓存 2 个公开目录版本，严禁混入任何用户身份或私有数据；
 * - 游标带完整 HMAC 签名校验（version + queryDigest + algoVersion + offset），篡改返 40001，跨版返 40903；
 * - 零任何写接口或提权逻辑。
 */

const DEFAULT_PAGE_LIMIT = 12;
const MAX_PAGE_LIMIT = 30;
const BOOTSTRAP_TTL_MS = 60 * 1000;
const MAX_CACHED_VERSIONS = 2;

const ALLOWED_FORMS = new Set(['all', ...Object.keys(FORM_LABEL_MAP), ...Object.keys(LEGACY_BOUQUET_FORM_MAP)]);
const ALLOWED_SUBS = new Set(['all', 'gentle', 'gift', 'long']);
const ALLOWED_KINGS = new Set(['', 'all', 'hot', 'season', 'gift', 'daily', 'pet']);
const ALLOWED_SEASONS = new Set(['', 'spring', 'summer', 'autumn', 'winter']);
const ALLOWED_SPECIES_FILTERS = new Set(['all', 'seasonal', 'romantic', 'elder', 'minimal', 'longLasting', 'petSafe']);
const ALLOWED_SPECIES_CATS = new Set(['all', 'cut-flower', 'foliage']);
const ALLOWED_SEASON_TABS = new Set(['', 'all', 'hot', 'spring', 'summer', 'autumn', 'winter', 'evergreen']);
const ALLOWED_RECIPIENTS = new Set(['', 'lover', 'elder', 'mom', 'friend', 'male', 'self']);
const ALLOWED_COLOR_FAMILIES = new Set(['', 'pink', 'cream', 'peach', 'crimson', 'cool', 'green']);
const ALLOWED_VIBES = new Set(['', 'fresh', 'cool', 'warm', 'mild']);

export function createCatalogService({ catalogRepo, objectStore, cursorSecret, clock = () => Date.now() }) {
  const hmacKey = cursorSecret || crypto.randomBytes(32).toString('hex');
  // 实例级热缓存仅存公开不可变目录，LRU 上限 2 版，绝不存用户态
  const versionCache = new Map();
  const inflightLoads = new Map();

  function signCursor(payload) {
    const body = Buffer.from(canonicalJson(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', hmacKey).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  function verifyCursor(token) {
    if (typeof token !== 'string' || !token.includes('.')) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '分页游标格式不合法', 'cursor_malformed');
    }
    const parts = token.split('.');
    if (parts.length !== 2) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '分页游标格式不合法', 'cursor_parts');
    }
    const [body, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', hmacKey).update(body).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '分页游标校验失败', 'cursor_tampered');
    }
    try {
      const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        typeof parsed.version !== 'string' ||
        typeof parsed.queryDigest !== 'string' ||
        !Number.isInteger(parsed.offset) ||
        parsed.offset < 0 ||
        parsed.algoVersion !== CATALOG_ALGO_VERSION
      ) {
        throw new Error('bad_cursor_shape');
      }
      return parsed;
    } catch {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '分页游标解析失败', 'cursor_parse_error');
    }
  }

  async function loadCommittedVersionBundle(version) {
    assertSha256(version, 'version');
    const rel = await catalogRepo.release(version);
    if (!rel || rel.state !== 'committed') {
      throw new FloraError(ERROR_CODES.SNAPSHOT_STALE, '目录版本已失效或不可用，请刷新首页', 'version_not_committed');
    }

    if (versionCache.has(version)) {
      const cached = versionCache.get(version);
      versionCache.delete(version);
      versionCache.set(version, cached);
      return cached;
    }

    if (inflightLoads.has(version)) {
      return inflightLoads.get(version);
    }

    const loader = (async () => {
      const manifestEntry = await objectStore.getPublic(rel.manifestKey);
      if (!manifestEntry) {
        throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '目录清单暂不可用', 'manifest_missing');
      }
      const manifestText = manifestEntry.bytes.toString('utf8');
      const manifestSha = sha256Hex(manifestEntry.bytes);
      if (manifestSha !== version) {
        throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '目录清单校验失败', 'manifest_hash_mismatch');
      }
      const manifest = JSON.parse(manifestText);
      const bouquetsIndex = await objectStore.getPublicJson(manifest.indexes.bouquetsKey);
      const speciesIndex = await objectStore.getPublicJson(manifest.indexes.speciesKey);
      const similarIndex = manifest.indexes.similarKey
        ? await objectStore.getPublicJson(manifest.indexes.similarKey)
        : buildSimilarBouquetsIndex(bouquetsIndex.items || [], 12);
      const speciesBouquetIndex = manifest.indexes.speciesBouquetKey
        ? await objectStore.getPublicJson(manifest.indexes.speciesBouquetKey)
        : buildSpeciesBouquetIndex(bouquetsIndex.items || []);
      const sceneConfig = manifest.indexes.sceneConfigKey
        ? await objectStore.getPublicJson(manifest.indexes.sceneConfigKey)
        : { recipientAffinity: {}, vibeAffinity: {}, defaultOrder: [] };

      const bouquets = Array.isArray(bouquetsIndex?.items) ? bouquetsIndex.items.map(normalizeBouquetRecord) : [];
      const species = Array.isArray(speciesIndex?.items) ? speciesIndex.items : [];
      const bundle = {
        version,
        manifest,
        bouquets,
        bouquetsById: new Map(bouquets.map((b) => [b.id, b])),
        species,
        speciesById: new Map(species.map((s) => [s.id, s])),
        similarIndex: similarIndex || {},
        speciesBouquetIndex: speciesBouquetIndex || { speciesToBouquetIds: {}, counts: {} },
        sceneConfig,
      };

      versionCache.set(version, bundle);
      while (versionCache.size > MAX_CACHED_VERSIONS) {
        const oldestKey = versionCache.keys().next().value;
        versionCache.delete(oldestKey);
      }
      return bundle;
    })();

    inflightLoads.set(version, loader);
    try {
      return await loader;
    } finally {
      inflightLoads.delete(version);
    }
  }

  return {
    async bootstrap(input = {}) {
      assertAllowedKeys(input, ['knownEpoch'], 'bootstrap.input');
      let knownEpoch = null;
      if (input.knownEpoch !== undefined) {
        knownEpoch = assertNonNegativeInt(input.knownEpoch, 'knownEpoch');
      }
      const head = await catalogRepo.head();
      const expiresAt = new Date(clock() + BOOTSTRAP_TTL_MS).toISOString();
      if (!head.version) {
        return {
          empty: true,
          unchanged: false,
          epoch: head.epoch,
          version: null,
          manifestKey: null,
          manifestSha256: null,
          firstKey: null,
          minSchema: 1,
          expiresAt,
        };
      }
      const unchanged = knownEpoch !== null && knownEpoch === head.epoch;
      return {
        empty: false,
        unchanged,
        epoch: head.epoch,
        version: head.version,
        manifestKey: head.manifestKey,
        manifestSha256: head.version,
        firstKey: head.firstKey,
        minSchema: head.minSchema ?? 1,
        expiresAt,
      };
    },

    async page(input = {}) {
      assertAllowedKeys(input, ['version', 'kind', 'query', 'cursor', 'limit'], 'page.input');
      const version = assertSha256(input.version, 'version');
      const kind = input.kind;
      if (kind !== 'bouquet' && kind !== 'species') {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '不支持的目录分页类型', 'bad_kind');
      }
      const limit = input.limit === undefined
        ? DEFAULT_PAGE_LIMIT
        : assertNonNegativeInt(input.limit, 'limit', MAX_PAGE_LIMIT);
      if (limit < 1) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '分页条数必须大于 0', 'limit_too_small');
      }

      const rawQuery = input.query === undefined ? {} : input.query;
      let normalizedQuery;
      if (kind === 'bouquet') {
        assertAllowedKeys(rawQuery, ['form', 'sub', 'king', 'season', 'speciesId', 'petSafeOnly', 'keyword'], 'page.query');
        const form = rawQuery.form ?? 'all';
        const sub = rawQuery.sub ?? 'all';
        const king = rawQuery.king ?? '';
        const season = rawQuery.season ?? '';
        if (!ALLOWED_FORMS.has(form)) throw new FloraError(ERROR_CODES.BAD_REQUEST, '形态筛选不合法', 'bad_form');
        if (!ALLOWED_SUBS.has(sub)) throw new FloraError(ERROR_CODES.BAD_REQUEST, '细类筛选不合法', 'bad_sub');
        if (!ALLOWED_KINGS.has(king)) throw new FloraError(ERROR_CODES.BAD_REQUEST, '金刚筛选不合法', 'bad_king');
        if (!ALLOWED_SEASONS.has(season)) throw new FloraError(ERROR_CODES.BAD_REQUEST, '季节筛选不合法', 'bad_season');
        const speciesId = rawQuery.speciesId ? assertSafeId(rawQuery.speciesId, 'speciesId') : '';
        if (rawQuery.petSafeOnly !== undefined && typeof rawQuery.petSafeOnly !== 'boolean') {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '养宠筛选必须为布尔值', 'bad_petSafeOnly');
        }
        normalizedQuery = {
          form,
          sub,
          king,
          season,
          speciesId,
          petSafeOnly: Boolean(rawQuery.petSafeOnly),
          keyword: validateKeyword(rawQuery.keyword),
        };
      } else {
        assertAllowedKeys(rawQuery, ['category', 'filter', 'season', 'seasonTab', 'keyword'], 'page.query');
        const category = rawQuery.category ?? 'all';
        const filter = rawQuery.filter ?? 'all';
        const season = rawQuery.season ?? 'spring';
        const seasonTab = rawQuery.seasonTab ?? '';
        if (!ALLOWED_SPECIES_CATS.has(category)) throw new FloraError(ERROR_CODES.BAD_REQUEST, '花材分类不合法', 'bad_cat');
        if (!ALLOWED_SPECIES_FILTERS.has(filter)) throw new FloraError(ERROR_CODES.BAD_REQUEST, '花材筛选不合法', 'bad_filter');
        if (!ALLOWED_SEASONS.has(season)) throw new FloraError(ERROR_CODES.BAD_REQUEST, '季节不合法', 'bad_season');
        if (!ALLOWED_SEASON_TABS.has(seasonTab)) throw new FloraError(ERROR_CODES.BAD_REQUEST, '时令页签不合法', 'bad_season_tab');
        normalizedQuery = {
          category,
          filter,
          season,
          seasonTab,
          keyword: validateKeyword(rawQuery.keyword),
        };
      }

      const queryDigest = sha256Hex(canonicalJson({ kind, query: normalizedQuery }));
      let offset = 0;
      if (input.cursor !== undefined && input.cursor !== null && input.cursor !== '') {
        const parsedCursor = verifyCursor(input.cursor);
        if (parsedCursor.version !== version) {
          throw new FloraError(ERROR_CODES.SNAPSHOT_STALE, '目录版本已切换，请从首页重新加载', 'cursor_version_mismatch');
        }
        if (parsedCursor.queryDigest !== queryDigest) {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '筛选条件已变化，请从第一页重新加载', 'cursor_query_mismatch');
        }
        offset = parsedCursor.offset;
      }

      const bundle = await loadCommittedVersionBundle(version);
      const fullList = kind === 'bouquet'
        ? queryAndRankBouquets(bundle.bouquets, normalizedQuery, bundle.species)
        : querySpeciesList(bundle.species, normalizedQuery);
      const items = fullList.slice(offset, offset + limit);
      const nextOffset = offset + items.length;
      const nextCursor = nextOffset < fullList.length
        ? signCursor({ version, queryDigest, algoVersion: CATALOG_ALGO_VERSION, offset: nextOffset })
        : null;

      return {
        version,
        items,
        total: fullList.length,
        nextCursor,
      };
    },

    async detail(input = {}) {
      assertAllowedKeys(input, ['version', 'kind', 'id', 'bouquetId'], 'detail.input');
      const version = assertSha256(input.version, 'version');
      const kind = input.kind;
      const id = assertSafeId(input.id, 'id');
      if (kind !== 'bouquet' && kind !== 'species' && kind !== 'stem') {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '不支持的详情类型', 'bad_detail_kind');
      }

      const bundle = await loadCommittedVersionBundle(version);
      if (kind === 'stem') {
        const bouquetId = assertSafeId(input.bouquetId, 'bouquetId');
        const summary = bundle.bouquetsById.get(bouquetId);
        if (!summary) {
          throw new FloraError(ERROR_CODES.NOT_FOUND, '花束不存在或未公开', 'bouquet_not_found');
        }
        const detail = await objectStore.getPublicJson(summary.detailKey);
        const stem = detail?.stems?.find((s) => s.id === id);
        if (!stem) {
          throw new FloraError(ERROR_CODES.NOT_FOUND, '花材分卡不存在', 'stem_not_found');
        }
        return { version, item: stem };
      }

      const summary = kind === 'bouquet'
        ? bundle.bouquetsById.get(id)
        : bundle.speciesById.get(id);
      if (!summary) {
        throw new FloraError(ERROR_CODES.NOT_FOUND, '目标不存在或未公开', 'detail_not_found');
      }
      const detail = await objectStore.getPublicJson(summary.detailKey);
      if (!detail) {
        throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '详情对象暂不可用', 'detail_object_missing');
      }
      return { version, item: kind === 'bouquet' ? normalizeBouquetRecord(detail) : detail };
    },

    async batch(input = {}) {
      assertAllowedKeys(input, ['version', 'kind', 'ids'], 'batch.input');
      const version = assertSha256(input.version, 'version');
      const kind = input.kind;
      if (kind !== 'bouquet' && kind !== 'species') {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '不支持的批量查询类型', 'bad_batch_kind');
      }
      if (!Array.isArray(input.ids) || input.ids.length === 0) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '批量查询 ID 列表不能为空', 'empty_batch_ids');
      }
      const deduped = [];
      const seen = new Set();
      for (const rawId of input.ids) {
        const id = assertSafeId(rawId, 'ids[]');
        if (!seen.has(id)) {
          seen.add(id);
          deduped.push(id);
        }
      }
      if (deduped.length > MAX_BATCH_IDS) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, `单次最多查询 ${MAX_BATCH_IDS} 个条目`, 'batch_limit_exceeded');
      }

      const bundle = await loadCommittedVersionBundle(version);
      const map = kind === 'bouquet' ? bundle.bouquetsById : bundle.speciesById;
      const items = deduped.map((id) => {
        const found = map.get(id);
        return found
          ? { id, status: 'available', item: found }
          : { id, status: 'unavailable', item: null };
      });
      return { version, items, total: items.length };
    },

    async similar(input = {}) {
      assertAllowedKeys(input, ['version', 'bouquetId', 'limit'], 'similar.input');
      const version = assertSha256(input.version, 'version');
      const bouquetId = assertSafeId(input.bouquetId, 'bouquetId');
      const limit = input.limit === undefined ? 4 : assertNonNegativeInt(input.limit, 'limit', 12);
      const bundle = await loadCommittedVersionBundle(version);
      if (!bundle.bouquetsById.has(bouquetId)) {
        throw new FloraError(ERROR_CODES.NOT_FOUND, '花束不存在或未公开', 'similar_target_missing');
      }
      const ids = Array.isArray(bundle.similarIndex[bouquetId]) ? bundle.similarIndex[bouquetId] : [];
      const items = ids
        .filter((id) => id !== bouquetId && bundle.bouquetsById.has(id))
        .slice(0, limit)
        .map((id) => bundle.bouquetsById.get(id));
      return { version, items, total: ids.length };
    },

    async scene(input = {}) {
      assertAllowedKeys(input, [
        'version', 'recipient', 'vibe', 'form', 'colorFamily', 'petSafeOnly',
        'mildScentOnly', 'longLastingOnly', 'offset', 'limit', 'shuffleSeed',
      ], 'scene.input');
      const version = assertSha256(input.version, 'version');
      const recipient = input.recipient ?? '';
      const vibe = input.vibe ?? '';
      const form = input.form ?? 'all';
      if (!ALLOWED_RECIPIENTS.has(recipient)) throw new FloraError(ERROR_CODES.BAD_REQUEST, '送礼对象参数不合法', 'bad_recipient');
      if (!ALLOWED_VIBES.has(vibe)) throw new FloraError(ERROR_CODES.BAD_REQUEST, '氛围参数不合法', 'bad_vibe');
      if (!ALLOWED_FORMS.has(form)) throw new FloraError(ERROR_CODES.BAD_REQUEST, '形态参数不合法', 'bad_form');
      const colorFamily = input.colorFamily ?? '';
      if (!ALLOWED_COLOR_FAMILIES.has(colorFamily)) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '花色参数不合法', 'bad_colorFamily');
      }
      for (const key of ['petSafeOnly', 'mildScentOnly', 'longLastingOnly']) {
        if (input[key] !== undefined && typeof input[key] !== 'boolean') {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '偏好筛选必须为布尔值', `bad_${key}`);
        }
      }
      for (const key of ['offset', 'limit', 'shuffleSeed']) {
        if (input[key] !== undefined) assertNonNegativeInt(input[key], key);
      }
      const bundle = await loadCommittedVersionBundle(version);
      const matched = matchScenePickerBouquets(
        { ...input, recipient, vibe, form, colorFamily },
        bundle.bouquets,
        bundle.species,
        {
          recipientAffinity: bundle.sceneConfig?.recipientAffinity,
          vibeAffinity: bundle.sceneConfig?.vibeAffinity,
          defaultOrder: bundle.sceneConfig?.defaultOrder,
        },
      );
      // 旧客户端通过 total 读取命中数。
      return { version, ...matched, total: matched.totalMatched };
    },

    async bySpecies(input = {}) {
      assertAllowedKeys(input, ['version', 'speciesId', 'limit'], 'bySpecies.input');
      const version = assertSha256(input.version, 'version');
      const speciesId = assertSafeId(input.speciesId, 'speciesId');
      const limit = input.limit === undefined ? 30 : assertNonNegativeInt(input.limit, 'limit', 30);
      const bundle = await loadCommittedVersionBundle(version);
      const ids = bundle.speciesBouquetIndex?.speciesToBouquetIds?.[speciesId] || [];
      const items = ids
        .slice(0, limit)
        .map((id) => bundle.bouquetsById.get(id))
        .filter(Boolean);
      return {
        version,
        speciesId,
        items,
        total: ids.length,
      };
    },
  };
}
