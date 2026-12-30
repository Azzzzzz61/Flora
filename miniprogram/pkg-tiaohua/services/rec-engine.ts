import { FEATURES } from '../../config/features';
import {
  bootstrapCatalog,
  clampLimit,
  decodeLocalCursor,
  fetchVerifiedCatalogObject,
  getBouquetsIndex,
  getCatalogManifest,
  getFirstShelfPage,
  getSimilarIndex,
  getSpeciesIndex,
  hasBouquetsIndexInMemory,
  isCatalogDegraded,
  localPage,
} from '../../services/catalog-client';
import { MOCK_DATA } from '../../services/mock-data';
import {
  filterBouquets,
  isDefaultShelfQuery,
  listBouquetPage,
  normalizeBouquetQuery,
  rankBouquetsForShelf,
  rememberBouquetSummaries,
  toBouquetSummary,
} from '../../services/bouquet';
import { ERROR_CODES, FloraApiError, mockDelay } from '../../services/request';
import { bouquetFormOf, normalizeBouquetRecord } from '../../types/bouquet';
import type { BouquetItem, BouquetListQuery, BouquetSummary, Page } from '../../types/bouquet';
import type { ColorFamilyKey } from '../../types/scene-picker';
import type { FlowerSpecies, SpeciesSummary } from '../../types/species';
import { canonicalJson, sha256Text } from '../../utils/sha256';
import { getRecSessionId, isPersonalizationEnabled } from '../../services/rec-bridge';
import type {
  RecBouquetPageOptions,
  RecEngineApi,
  RecRankRequest,
  RecRankResult,
  RecSignalEvent,
} from './rec-types';
import {
  classifySeasonSpecies,
  formatLocalDateIso,
  getActiveEditorialBoost,
  getActiveFestivals,
  getMothersDayDate,
  getSeasonKeyForDate,
  scoreBouquetFestival,
  scoreBouquetSeasonality,
} from './rec-calendar';
import {
  clearRecProfileStorage,
  decayHalfLife,
  flushBufferedEvents,
  getConvertedPenalty,
  getDecayedDimensionScore,
  getImpressionFatiguePenalty,
  hasProfileSignals,
  loadRecImpressions,
  loadRecProfile,
  recordProfileImpressions,
  recordProfileSignal,
  resetRecProfileMemoryForTest,
  type RecImpressionsState,
  type RecProfileState,
} from './rec-profile';
import { resolveBouquetColorFamily } from './scene-picker';

type AnyBouquet = BouquetSummary | BouquetItem;
type AnySpecies = SpeciesSummary | FlowerSpecies;

const COLOR_INDEX: Readonly<Record<ColorFamilyKey, number>> = {
  pink: 0,
  cream: 1,
  peach: 2,
  crimson: 3,
  cool: 4,
  green: 5,
};
const NUM_COLORS = 6;

// 70 / 20 / 10 画廊流节奏（0=投你所好 A，1=时令节庆主推 B，2=跨界惊喜 C）
const SLOT_TRACK_PATTERN: readonly (0 | 1 | 2)[] = [0, 0, 1, 0, 0, 0, 1, 0, 2, 0];
const FIRST_SCREEN_EDITORIAL2_CAP = 3;
const CHUNK_SIZE = 120;
const MMR_WINDOW = 6;
const MAX_SESSION_CACHE = 16;

interface PreparedCandidate {
  readonly index: number;
  readonly bouquet: BouquetSummary;
  readonly colorIdx: number;
  readonly colorFamily: ColorFamilyKey;
  readonly form: string;
  readonly mainSpecies: string;
  readonly clusterKey: string;
  readonly shopSig: string;
  readonly wrappingPalette: string;
  readonly editorialLevel: 0 | 1 | 2;
  readonly trackScores: readonly [number, number, number];
}

interface TrackQueues {
  readonly all: Int32Array;
  allPtr: number;
  readonly byColor: readonly Int32Array[];
  readonly colorPtr: Int32Array;
}

interface SessionLockEntry {
  readonly candidates: readonly PreparedCandidate[];
  readonly used: Uint8Array;
  readonly tracks: readonly [TrackQueues, TrackQueues, TrackQueues];
  readonly ordered: BouquetSummary[];
  readonly recentMeta: PreparedCandidate[];
  editorial2InFirst12: number;
  readonly total: number;
}

// 按 (catalogVersion, bouquetsRef, speciesRef) 缓存全库 6 色系，避免重复计算
let colorCacheKey = '';
let colorCacheBouquetsRef: readonly AnyBouquet[] | null = null;
let colorCacheSpeciesRef: readonly AnySpecies[] | null = null;
let colorCacheMap = new Map<string, ColorFamilyKey>();

const sessionCache = new Map<string, SessionLockEntry>();

function hash32(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function sessionJitter(sessionId: number, bouquetId: string, salt = 0): number {
  return (hash32(`${sessionId}:${salt}:${bouquetId}`) & 0xffff) / 65536;
}

function getColorFamilyMap(
  catalogVersion: string,
  bouquets: readonly AnyBouquet[],
  species: readonly AnySpecies[],
  speciesMap: ReadonlyMap<string, AnySpecies>,
): ReadonlyMap<string, ColorFamilyKey> {
  if (
    colorCacheKey === catalogVersion &&
    colorCacheBouquetsRef === bouquets &&
    colorCacheSpeciesRef === species
  ) {
    return colorCacheMap;
  }
  const map = new Map<string, ColorFamilyKey>();
  for (let i = 0; i < bouquets.length; i += 1) {
    const b = bouquets[i];
    if (!b || b.materialType === 'artificial') continue;
    map.set(b.id, resolveBouquetColorFamily(b, speciesMap));
  }
  colorCacheKey = catalogVersion;
  colorCacheBouquetsRef = bouquets;
  colorCacheSpeciesRef = species;
  colorCacheMap = map;
  return map;
}

function normAffinity(val: number, scale: number): number {
  if (val <= 0) return 0;
  return val / (val + scale);
}

function buildSimilarBoostMap(
  profile: RecProfileState,
  similarMap: Readonly<Record<string, readonly string[]>> | undefined,
  now: number,
): Map<string, number> {
  const boost = new Map<string, number>();
  if (!similarMap || !profile.recentSeedIds.length) return boost;
  const SHORT_HL = 4 * 3600 * 1000;
  const LONG_HL = 21 * 24 * 3600 * 1000;
  for (const seed of profile.recentSeedIds) {
    const neighbors = similarMap[seed.id];
    if (!neighbors?.length) continue;
    const dt = Math.max(0, now - seed.t);
    const effW = seed.w * (0.65 * decayHalfLife(1, dt, SHORT_HL) + 0.35 * decayHalfLife(1, dt, LONG_HL));
    if (effW < 0.05) continue;
    const len = Math.min(12, neighbors.length);
    for (let rank = 0; rank < len; rank += 1) {
      const nbId = neighbors[rank];
      if (!nbId || nbId === seed.id) continue;
      const weight = effW * ((12 - rank) / 12);
      boost.set(nbId, (boost.get(nbId) || 0) + weight);
    }
  }
  return boost;
}

function buildTrackQueues(candidates: readonly PreparedCandidate[], track: 0 | 1 | 2): TrackQueues {
  const n = candidates.length;
  const indices = new Array<number>(n);
  for (let i = 0; i < n; i += 1) indices[i] = i;
  indices.sort((a, b) => {
    const diff = candidates[b].trackScores[track] - candidates[a].trackScores[track];
    return diff !== 0 ? diff : a - b;
  });
  const all = Int32Array.from(indices);
  const bucketCounts = new Int32Array(NUM_COLORS);
  for (let i = 0; i < n; i += 1) {
    bucketCounts[candidates[all[i]].colorIdx] += 1;
  }
  const byColor: Int32Array[] = [];
  const offsets = new Int32Array(NUM_COLORS);
  for (let c = 0; c < NUM_COLORS; c += 1) {
    byColor.push(new Int32Array(bucketCounts[c]));
  }
  for (let i = 0; i < n; i += 1) {
    const candIdx = all[i];
    const c = candidates[candIdx].colorIdx;
    byColor[c][offsets[c]++] = candIdx;
  }
  return {
    all,
    allPtr: 0,
    byColor,
    colorPtr: new Int32Array(NUM_COLORS),
  };
}

function computeMmrPenalty(
  cand: PreparedCandidate,
  recentMeta: readonly PreparedCandidate[],
  pos: number,
  skipFormDiversity: boolean,
): number {
  const rLen = recentMeta.length;
  if (!rLen) return 0;
  const col = pos % 2;
  const start = Math.max(0, rLen - MMR_WINDOW);
  let penalty = 0;

  for (let r = rLen - 1; r >= start; r -= 1) {
    const prev = recentMeta[r];
    const dist = rLen - r;
    let geo: number;
    if (dist === 1) {
      // dist=1：右侧位与左侧位同排紧邻权重 1.0；新行左位与上行右位斜对角权重 0.35
      geo = col === 1 ? 1.0 : 0.35;
    } else if (dist === 2) {
      // dist=2：正上方同列紧邻权重 0.85
      geo = 0.85;
    } else if (dist === 3) {
      geo = 0.35;
    } else {
      geo = Math.max(0.1, 0.22 - (dist - 4) * 0.05);
    }

    let dimPen = 0;
    if (cand.clusterKey && cand.clusterKey === prev.clusterKey) dimPen += 12.0;
    if (cand.colorIdx === prev.colorIdx) dimPen += 4.5;
    if (cand.mainSpecies && cand.mainSpecies === prev.mainSpecies) dimPen += 4.0;
    if (cand.shopSig && cand.shopSig === prev.shopSig) dimPen += 4.2;
    if (!skipFormDiversity && cand.form === prev.form) dimPen += 3.8;
    if (cand.wrappingPalette && cand.wrappingPalette === prev.wrappingPalette) dimPen += 0.8;
    if (dimPen > 0) penalty += dimPen * geo;
  }
  return penalty;
}

function advanceSessionLock(
  state: SessionLockEntry,
  targetCount: number,
  skipFormDiversity: boolean,
): void {
  const limit = Math.min(state.total, targetCount);
  const { candidates, used, tracks, ordered, recentMeta } = state;
  const scratch: number[] = [];
  const seenStamp = new Int32Array(candidates.length);
  let stamp = 0;

  while (ordered.length < limit) {
    const pos = ordered.length;
    const track = SLOT_TRACK_PATTERN[pos % SLOT_TRACK_PATTERN.length];
    const queue = tracks[track];
    const blockEditorial2 = pos < 12 && state.editorial2InFirst12 >= FIRST_SCREEN_EDITORIAL2_CAP;

    stamp += 1;
    scratch.length = 0;

    // 1. 推进全局队头指针并收集前 8 个未选高分候选
    while (queue.allPtr < queue.all.length && used[queue.all[queue.allPtr]]) {
      queue.allPtr += 1;
    }
    let collectedGlobal = 0;
    for (let i = queue.allPtr; i < queue.all.length && collectedGlobal < 8; i += 1) {
      const idx = queue.all[i];
      if (used[idx]) continue;
      if (blockEditorial2 && candidates[idx].editorialLevel === 2) continue;
      if (seenStamp[idx] !== stamp) {
        seenStamp[idx] = stamp;
        scratch.push(idx);
        collectedGlobal += 1;
      }
    }

    // 2. 6 色系分桶队头指针各取前 2 位 + 额外 1 位异形态/异花店候选，消除单一形态/主色垄断撞脸
    const col = pos % 2;
    const leftCand = col === 1 && recentMeta.length >= 1 ? recentMeta[recentMeta.length - 1] : null;
    const upCand = recentMeta.length >= 2 ? recentMeta[recentMeta.length - 2] : null;
    for (let c = 0; c < NUM_COLORS; c += 1) {
      const bucket = queue.byColor[c];
      let ptr = queue.colorPtr[c];
      while (ptr < bucket.length && used[bucket[ptr]]) ptr += 1;
      queue.colorPtr[c] = ptr;
      let taken = 0;
      let gotAltForm = skipFormDiversity;
      let scanned = 0;
      for (let i = ptr; i < bucket.length && (taken < 2 || !gotAltForm) && scanned < 14; i += 1) {
        const idx = bucket[i];
        if (used[idx]) continue;
        scanned += 1;
        const cand = candidates[idx];
        if (blockEditorial2 && cand.editorialLevel === 2) continue;
        const diffForm = !leftCand?.form || cand.form !== leftCand.form;
        const diffUpForm = !upCand?.form || cand.form !== upCand.form;
        const isAlt = diffForm && diffUpForm;
        if (taken < 2 || (!gotAltForm && isAlt)) {
          if (seenStamp[idx] !== stamp) {
            seenStamp[idx] = stamp;
            scratch.push(idx);
          }
          if (isAlt) gotAltForm = true;
          taken += 1;
        }
      }
    }

    // 极端兜底（若剩余全是 editorial=2）：放开上限取首个未选
    if (scratch.length === 0) {
      for (let i = queue.allPtr; i < queue.all.length; i += 1) {
        const idx = queue.all[i];
        if (!used[idx]) {
          scratch.push(idx);
          break;
        }
      }
      if (scratch.length === 0) break;
    }

    let bestIdx = scratch[0];
    let bestObjective = -Infinity;
    for (let i = 0; i < scratch.length; i += 1) {
      const idx = scratch[i];
      const cand = candidates[idx];
      const penalty = computeMmrPenalty(cand, recentMeta, pos, skipFormDiversity);
      const objective = cand.trackScores[track] - penalty;
      if (objective > bestObjective) {
        bestObjective = objective;
        bestIdx = idx;
      }
    }

    used[bestIdx] = 1;
    const chosen = candidates[bestIdx];
    ordered.push(chosen.bouquet);
    recentMeta.push(chosen);
    if (recentMeta.length > MMR_WINDOW) recentMeta.shift();
    if (pos < 12 && chosen.editorialLevel === 2) {
      state.editorial2InFirst12 += 1;
    }
  }
}

function createSessionLockState(req: RecRankRequest): SessionLockEntry {
  const nowDate = req.now || new Date();
  const nowMs = nowDate.getTime();
  const todayIso = formatLocalDateIso(nowDate);
  const season = getSeasonKeyForDate(nowDate);
  const activeFestivals = getActiveFestivals(nowDate);
  const speciesMap = new Map<string, AnySpecies>(req.species.map((sp) => [sp.id, sp]));
  const seasonSets = classifySeasonSpecies(speciesMap, season);
  const colorMap = getColorFamilyMap(req.catalogVersion, req.bouquets, req.species, speciesMap);

  const personalized = req.personalized !== false;
  const profile: RecProfileState | null = personalized ? loadRecProfile(nowMs) : null;
  const impressions: RecImpressionsState | null = personalized ? loadRecImpressions() : null;
  const usePersonalSignals = Boolean(personalized && profile && hasProfileSignals(profile, nowMs));
  const simBoostMap = usePersonalSignals && profile
    ? buildSimilarBoostMap(profile, req.similarMap, nowMs)
    : new Map<string, number>();

  const candidates: PreparedCandidate[] = [];
  const byIdIndex = new Map<string, number>();

  for (let i = 0; i < req.bouquets.length; i += 1) {
    const raw = req.bouquets[i];
    if (!raw || raw.materialType === 'artificial') continue;
    const b = normalizeBouquetRecord(raw);
    if (byIdIndex.has(b.id)) continue;

    const colorFamily = colorMap.get(b.id) || resolveBouquetColorFamily(b, speciesMap);
    const colorIdx = COLOR_INDEX[colorFamily] ?? 0;
    const form = bouquetFormOf(b);
    const mainSpecies = b.mainSpeciesIds?.[0] || b.speciesIds?.[0] || '';
    const clusterKey = b.clusterKey || `${form}::${mainSpecies}`;
    const wrappingStyle = b.wrappingStyle || '';
    const wrappingPalette = b.wrappingPalette || '';
    const shopSig = ('shopBucket' in b && b.shopBucket) || (wrappingStyle || wrappingPalette ? `${wrappingStyle}|${wrappingPalette}` : '');
    const editorialLevel = getActiveEditorialBoost(b as BouquetSummary, todayIso);
    const quality = b.shelfTier === 'primary' ? 0.35 : 0;

    const seasonScore = scoreBouquetSeasonality(b, speciesMap, season, seasonSets);
    let festivalScore = 0;
    for (let f = 0; f < activeFestivals.length; f += 1) {
      const fest = activeFestivals[f];
      const match = scoreBouquetFestival(b, speciesMap, colorFamily, fest.key);
      if (match > 0) {
        const weighted = fest.strength * match;
        if (weighted > festivalScore) festivalScore = weighted;
      }
    }

    const jitterA = sessionJitter(req.sessionId, b.id, 11) * 0.28;
    const jitterB = sessionJitter(req.sessionId, b.id, 29) * 0.22;
    const jitterC = sessionJitter(req.sessionId, b.id, 47) * 0.32;

    const fatigue = personalized && impressions ? getImpressionFatiguePenalty(impressions, b.id, nowMs) : 0;
    const convertedPen = personalized && profile ? getConvertedPenalty(profile, b.id, nowMs) : 0;

    let trackA: number;
    let novelty = 0.5 + sessionJitter(req.sessionId, b.id, 83) * 0.5;

    if (usePersonalSignals && profile) {
      const colorAff = normAffinity(getDecayedDimensionScore(profile.colorFamily[colorFamily], nowMs), 5.0);
      const formAff = normAffinity(getDecayedDimensionScore(profile.form[form], nowMs), 5.0);
      const wrapAff = normAffinity(getDecayedDimensionScore(profile.wrappingStyle[wrappingStyle], nowMs), 4.5);
      const petAff = normAffinity(
        getDecayedDimensionScore(profile.petSafe[b.petSafe ? 'true' : 'false'], nowMs),
        4.0,
      );
      const matAff = normAffinity(
        getDecayedDimensionScore(profile.materialType[b.materialType || 'fresh'], nowMs),
        6.0,
      );

      let spMax = 0;
      const mains = b.mainSpeciesIds?.length ? b.mainSpeciesIds : b.speciesIds || [];
      for (let s = 0; s < mains.length; s += 1) {
        const v = getDecayedDimensionScore(profile.species[mains[s]], nowMs);
        if (v > spMax) spMax = v;
      }
      const spAff = normAffinity(spMax, 4.0);
      const dimAffinity =
        colorAff * 0.30 +
        spAff * 0.32 +
        formAff * 0.18 +
        wrapAff * 0.12 +
        petAff * 0.05 +
        matAff * 0.03;

      const rawSim = simBoostMap.get(b.id) || 0;
      const simBoost = rawSim > 0 ? (rawSim / (rawSim + 2.5)) * 1.8 : 0;

      trackA =
        dimAffinity * 1.35 +
        simBoost +
        quality * 0.45 +
        seasonScore * 0.25 +
        festivalScore * 0.2 +
        (editorialLevel === 2 ? 0.3 : editorialLevel === 1 ? 0.14 : 0) +
        convertedPen +
        fatigue +
        jitterA;

      novelty = Math.max(0, 1 - colorAff * 0.65 - formAff * 0.35);
    } else {
      // 无画像或用户关闭个性化：纯时令 + 节庆 + 策展质量 + 人工主推 + 确定性微扰
      trackA =
        quality * 0.85 +
        seasonScore * 0.55 +
        festivalScore * 0.45 +
        (editorialLevel === 2 ? 0.4 : editorialLevel === 1 ? 0.2 : 0) +
        fatigue +
        jitterA;
    }

    const trackB =
      editorialLevel * 1.45 +
      festivalScore * 1.35 +
      seasonScore * 0.95 +
      quality * 0.35 +
      convertedPen * 0.6 +
      fatigue * 0.7 +
      jitterB;

    const trackC =
      (b.shelfTier === 'primary' ? 1.25 : 0.2) +
      novelty * 0.9 +
      seasonScore * 0.2 +
      convertedPen +
      fatigue +
      jitterC;

    const candIdx = candidates.length;
    byIdIndex.set(b.id, candIdx);
    const summary: BouquetSummary = b.thumbImageKey
      ? (b as BouquetSummary)
      : ({ ...b, thumbImageKey: b.coverImageKey } as BouquetSummary);
    candidates.push({
      index: candIdx,
      bouquet: summary,
      colorIdx,
      colorFamily,
      form,
      mainSpecies,
      clusterKey,
      shopSig,
      wrappingPalette,
      editorialLevel,
      trackScores: [trackA, trackB, trackC],
    });
  }

  const state: SessionLockEntry = {
    candidates,
    used: new Uint8Array(candidates.length),
    tracks: [
      buildTrackQueues(candidates, 0),
      buildTrackQueues(candidates, 1),
      buildTrackQueues(candidates, 2),
    ],
    ordered: [],
    recentMeta: [],
    editorial2InFirst12: 0,
    total: candidates.length,
  };

  // 锁定冷启首屏已渲染的 pinnedPrefixIds，取末尾 6 张作为 MMR initialPlaced 无缝衔接第 13 张
  if (req.pinnedPrefixIds?.length) {
    for (const id of req.pinnedPrefixIds) {
      const idx = byIdIndex.get(id);
      if (idx === undefined || state.used[idx]) continue;
      state.used[idx] = 1;
      const cand = candidates[idx];
      const pos = state.ordered.length;
      state.ordered.push(cand.bouquet);
      state.recentMeta.push(cand);
      if (state.recentMeta.length > MMR_WINDOW) state.recentMeta.shift();
      if (pos < 12 && cand.editorialLevel === 2) {
        state.editorial2InFirst12 += 1;
      }
    }
  }

  return state;
}

function buildLockKey(req: RecRankRequest): string {
  const pinSig = req.pinnedPrefixIds?.length
    ? `${req.pinnedPrefixIds.length}:${req.pinnedPrefixIds[0]}:${req.pinnedPrefixIds[req.pinnedPrefixIds.length - 1]}`
    : '';
  const daySig = req.now ? formatLocalDateIso(req.now) : '';
  return `${req.scopeKey}|${req.sessionId}|${req.catalogVersion}|${req.personalized === false ? '0' : '1'}|${pinSig}|${daySig}`;
}

export function rankBouquetSlice(req: RecRankRequest): RecRankResult {
  const offset = Math.max(0, Math.floor(req.offset || 0));
  const limit = Math.max(1, Math.floor(req.limit || 12));
  const key = buildLockKey(req);

  let state = sessionCache.get(key);
  if (!state) {
    state = createSessionLockState(req);
    sessionCache.set(key, state);
    while (sessionCache.size > MAX_SESSION_CACHE) {
      const oldest = sessionCache.keys().next().value;
      if (oldest !== undefined) sessionCache.delete(oldest);
      else break;
    }
  } else {
    // 刷新 LRU 位置
    sessionCache.delete(key);
    sessionCache.set(key, state);
  }

  const needed = offset + limit;
  if (needed > state.ordered.length && state.ordered.length < state.total) {
    const chunkedTarget = Math.min(
      state.total,
      Math.max(state.ordered.length + CHUNK_SIZE, Math.ceil(needed / CHUNK_SIZE) * CHUNK_SIZE),
    );
    advanceSessionLock(state, chunkedTarget, Boolean(req.skipFormDiversity));
  }

  return {
    items: state.ordered.slice(offset, offset + limit),
    total: state.total,
  };
}

export function clearSessionCache(): void {
  sessionCache.clear();
}

export function recordSignal(event: RecSignalEvent): void {
  recordProfileSignal(event);
}

export function recordImpressions(ids: readonly string[], now?: number): void {
  recordProfileImpressions(ids, now);
}

export function clearProfileStorage(removePersisted = true): void {
  clearRecProfileStorage(removePersisted);
  sessionCache.clear();
}

export function resetRecEngineForTest(): void {
  sessionCache.clear();
  colorCacheKey = '';
  colorCacheBouquetsRef = null;
  colorCacheSpeciesRef = null;
  colorCacheMap = new Map();
  resetRecProfileMemoryForTest();
}

export async function prefetchCatalogIndexes(): Promise<void> {
  if (FEATURES.USE_MOCK_DATA) return;
  const ptr = await bootstrapCatalog().catch(() => null);
  if (!ptr || ptr.empty || !ptr.version) return;
  await Promise.all([
    getBouquetsIndex(ptr).catch(() => null),
    getSpeciesIndex(ptr).catch(() => null),
    getSimilarIndex(ptr).catch(() => null),
  ]);
}

export async function listRecommendedPage(
  query: BouquetListQuery = {},
  cursor: string | null = null,
  limit = 12,
  opts: RecBouquetPageOptions = {},
): Promise<Page<BouquetSummary>> {
  const safeLimit = clampLimit(limit);
  const norm = normalizeBouquetQuery(query);
  const sessionId = opts.sessionId ?? getRecSessionId();
  const personalized = opts.personalized ?? isPersonalizationEnabled();
  const digest = sha256Text(canonicalJson({ kind: 'rec', query: norm, sessionId, p: personalized ? 1 : 0 }));
  const isDefault = isDefaultShelfQuery(norm);
  // 切入「花束」保留内部韩式/法式/迷你/创意打散；切入抱抱桶/花盒/花篮/瓶插跳过同容器惩罚
  const skipFormDiversity = norm.form !== 'all'
    || Boolean(norm.primaryForm && norm.primaryForm !== 'bouquet');

  if (FEATURES.USE_MOCK_DATA) {
    const ver = 'mock-v1';
    const offset = cursor ? decodeLocalCursor(cursor, ver, digest, 'bouquet') : 0;
    const pool = filterBouquets(MOCK_DATA.bouquets, norm, MOCK_DATA.species, true);
    const res = rankBouquetSlice({
      scopeKey: digest,
      sessionId,
      catalogVersion: ver,
      bouquets: pool,
      species: MOCK_DATA.species,
      offset,
      limit: safeLimit,
      pinnedPrefixIds: opts.pinnedPrefixIds,
      skipFormDiversity,
      personalized,
      now: opts.now,
    });
    const items = res.items.map((b) => toBouquetSummary(normalizeBouquetRecord(b)));
    rememberBouquetSummaries(items);
    return mockDelay(localPage(ver, digest, offset, items, res.total));
  }

  if (isCatalogDegraded() && (norm.petSafeOnly || norm.king === 'pet')) {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '目录待更新，暂时停用养宠安全筛选');
  }
  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) return { version: '', items: [], total: 0, nextCursor: null };
  const ver = ptr.version;
  const offset = cursor ? decodeLocalCursor(cursor, ver, digest, 'bouquet') : 0;

  if (isDefault && safeLimit === 12 && opts.preferFastFirstPage !== false && !hasBouquetsIndexInMemory(ptr)) {
    try {
      if (offset === 0) {
        const first = await getFirstShelfPage();
        if (first && first.version === ver) {
          const items = first.page.items.map((b) => toBouquetSummary(normalizeBouquetRecord(b)));
          rememberBouquetSummaries(items);
          return localPage(ver, digest, 0, items, first.page.total);
        }
      } else {
        const loaded = await getCatalogManifest(ptr);
        const ref = loaded?.manifest.shelfPages.find((p) => p.offset === offset);
        if (loaded && ref) {
          const obj = await fetchVerifiedCatalogObject<{ readonly total: number; readonly items: readonly BouquetSummary[] }>(
            ver, ref.key, ref.sha256,
          );
          const items = (obj.items || []).map((b) => toBouquetSummary(normalizeBouquetRecord(b)));
          rememberBouquetSummaries(items);
          return localPage(ver, digest, offset, items, obj.total);
        }
      }
    } catch {
      // 回退全量索引推荐
    }
  }

  const [bIdx, sIdx, simIdx] = await Promise.all([
    getBouquetsIndex(ptr).catch(() => null),
    getSpeciesIndex(ptr).catch(() => null),
    getSimilarIndex(ptr).catch(() => null),
  ]);
  if (bIdx && bIdx.version === ver) {
    const pool = filterBouquets(bIdx.items, norm, sIdx?.items || [], false);
    const res = rankBouquetSlice({
      scopeKey: digest,
      sessionId,
      catalogVersion: ver,
      bouquets: pool,
      species: sIdx?.items || [],
      similarMap: simIdx?.map,
      offset,
      limit: safeLimit,
      pinnedPrefixIds: opts.pinnedPrefixIds,
      skipFormDiversity,
      personalized,
      now: opts.now,
    });
    const items = res.items.map((b) => toBouquetSummary(normalizeBouquetRecord(b)));
    rememberBouquetSummaries(items);
    return localPage(ver, digest, offset, items, res.total);
  }
  if (offset === 0) return listBouquetPage(query, null, safeLimit);
  const fallbackPool = filterBouquets([], norm, [], false);
  return localPage(ver, digest, offset, rankBouquetsForShelf(fallbackPool, { strictClusterCap: isDefault }), 0);
}

const recEngineApi: RecEngineApi = {
  page: listRecommendedPage,
  prefetch: prefetchCatalogIndexes,
  flush: flushBufferedEvents,
  reset: clearSessionCache,
  clear: clearProfileStorage,
};

export default recEngineApi;
export {
  classifySeasonSpecies,
  flushBufferedEvents,
  formatLocalDateIso,
  getActiveEditorialBoost,
  getActiveFestivals,
  getMothersDayDate,
  getSeasonKeyForDate,
  loadRecImpressions,
  loadRecProfile,
  scoreBouquetFestival,
  scoreBouquetSeasonality,
};
