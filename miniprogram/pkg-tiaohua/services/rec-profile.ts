import type { RecSignalEvent } from '../../services/rec-bridge';
import { REC_IMPRESSIONS_KEY, REC_PROFILE_KEY } from '../../services/rec-bridge';
import { readStorage, removeStorage, writeStorage } from '../../utils/storage';

const SHORT_HALF_LIFE_MS = 4 * 3600 * 1000;
const LONG_HALF_LIFE_MS = 21 * 24 * 3600 * 1000;
const IMPRESSION_HALF_LIFE_MS = 24 * 3600 * 1000;

const MAX_DIM_ENTRIES = 32;
const MAX_RECENT_SEEDS = 10;
const MAX_CONVERTED = 64;
const MAX_IMPRESSIONS = 240;
const MAX_PROFILE_JSON_BYTES = 7800;

export interface DecayedEntry {
  s: number;
  l: number;
  t: number;
}

export interface RecentSeedEntry {
  id: string;
  w: number;
  t: number;
}

export interface ConvertedEntry {
  w: number;
  t: number;
}

export interface RecProfileState {
  v: 1;
  colorFamily: Record<string, DecayedEntry>;
  form: Record<string, DecayedEntry>;
  species: Record<string, DecayedEntry>;
  wrappingStyle: Record<string, DecayedEntry>;
  petSafe: Record<string, DecayedEntry>;
  materialType: Record<string, DecayedEntry>;
  recentSeedIds: RecentSeedEntry[];
  convertedIds: Record<string, ConvertedEntry>;
  updatedAt: number;
}

export interface RecImpressionEntry {
  c: number;
  t: number;
}

export type RecImpressionsState = Record<string, RecImpressionEntry>;

export interface RecBouquetFeatures {
  readonly colorFamily?: string;
  readonly form?: string;
  readonly speciesIds?: readonly string[];
  readonly wrappingStyle?: string;
  readonly petSafe?: boolean;
  readonly materialType?: string;
}

type DimensionKey = 'colorFamily' | 'form' | 'species' | 'wrappingStyle' | 'petSafe' | 'materialType';
const DIM_KEYS: readonly DimensionKey[] = [
  'colorFamily',
  'form',
  'species',
  'wrappingStyle',
  'petSafe',
  'materialType',
];

let memProfile: RecProfileState | null = null;
let memImpressions: RecImpressionsState | null = null;

function createEmptyProfile(now = Date.now()): RecProfileState {
  return {
    v: 1,
    colorFamily: {},
    form: {},
    species: {},
    wrappingStyle: {},
    petSafe: {},
    materialType: {},
    recentSeedIds: [],
    convertedIds: {},
    updatedAt: now,
  };
}

export function decayHalfLife(value: number, elapsedMs: number, halfLifeMs: number): number {
  if (!value || elapsedMs <= 0) return value;
  return value * Math.pow(0.5, elapsedMs / halfLifeMs);
}

export function getDecayedDimensionScore(entry: DecayedEntry | undefined, now: number): number {
  if (!entry) return 0;
  const dt = Math.max(0, now - entry.t);
  const s = decayHalfLife(entry.s, dt, SHORT_HALF_LIFE_MS);
  const l = decayHalfLife(entry.l, dt, LONG_HALF_LIFE_MS);
  return s * 0.65 + l * 0.35;
}

function sanitizeDimMap(raw: unknown): Record<string, DecayedEntry> {
  const out: Record<string, DecayedEntry> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k || !v || typeof v !== 'object') continue;
    const rec = v as Partial<DecayedEntry>;
    if (typeof rec.s === 'number' && typeof rec.l === 'number' && typeof rec.t === 'number') {
      out[k] = { s: Math.max(0, rec.s), l: Math.max(0, rec.l), t: rec.t };
    }
  }
  return out;
}

export function loadRecProfile(now = Date.now()): RecProfileState {
  if (memProfile) return memProfile;
  const raw = readStorage<Partial<RecProfileState> | null>(REC_PROFILE_KEY, null);
  if (!raw || typeof raw !== 'object' || raw.v !== 1) {
    memProfile = createEmptyProfile(now);
    return memProfile;
  }
  const seeds: RecentSeedEntry[] = Array.isArray(raw.recentSeedIds)
    ? raw.recentSeedIds
        .filter(
          (item): item is RecentSeedEntry =>
            Boolean(item && typeof item.id === 'string' && typeof item.w === 'number' && typeof item.t === 'number'),
        )
        .slice(0, MAX_RECENT_SEEDS)
    : [];
  const converted: Record<string, ConvertedEntry> = {};
  if (raw.convertedIds && typeof raw.convertedIds === 'object') {
    for (const [k, v] of Object.entries(raw.convertedIds)) {
      if (k && v && typeof v.w === 'number' && typeof v.t === 'number') {
        converted[k] = { w: v.w, t: v.t };
      }
    }
  }
  memProfile = {
    v: 1,
    colorFamily: sanitizeDimMap(raw.colorFamily),
    form: sanitizeDimMap(raw.form),
    species: sanitizeDimMap(raw.species),
    wrappingStyle: sanitizeDimMap(raw.wrappingStyle),
    petSafe: sanitizeDimMap(raw.petSafe),
    materialType: sanitizeDimMap(raw.materialType),
    recentSeedIds: seeds,
    convertedIds: converted,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : now,
  };
  return memProfile;
}

export function loadRecImpressions(): RecImpressionsState {
  if (memImpressions) return memImpressions;
  const raw = readStorage<RecImpressionsState | null>(REC_IMPRESSIONS_KEY, null);
  const out: RecImpressionsState = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (k && v && typeof v.c === 'number' && typeof v.t === 'number' && v.c > 0) {
        out[k] = { c: v.c, t: v.t };
      }
    }
  }
  memImpressions = out;
  return memImpressions;
}

function pruneDimensionMap(map: Record<string, DecayedEntry>, now: number, limit: number): void {
  const entries = Object.entries(map)
    .map(([k, v]) => ({ k, v, score: getDecayedDimensionScore(v, now) }))
    .filter((item) => item.score >= 0.02);
  entries.sort((a, b) => b.score - a.score);
  const keep = entries.slice(0, limit);
  for (const key of Object.keys(map)) delete map[key];
  for (const item of keep) {
    map[item.k] = {
      s: Number(item.v.s.toFixed(3)),
      l: Number(item.v.l.toFixed(3)),
      t: item.v.t,
    };
  }
}

function pruneConverted(map: Record<string, ConvertedEntry>, now: number, limit: number): void {
  const entries = Object.entries(map)
    .map(([k, v]) => ({ k, v, eff: decayHalfLife(v.w, Math.max(0, now - v.t), LONG_HALF_LIFE_MS) }))
    .filter((item) => item.eff >= 0.05);
  entries.sort((a, b) => b.v.t - a.v.t);
  const keep = entries.slice(0, limit);
  for (const key of Object.keys(map)) delete map[key];
  for (const item of keep) map[item.k] = item.v;
}

function persistProfile(profile: RecProfileState, now: number): void {
  for (const dim of DIM_KEYS) pruneDimensionMap(profile[dim], now, MAX_DIM_ENTRIES);
  pruneConverted(profile.convertedIds, now, MAX_CONVERTED);
  profile.recentSeedIds = profile.recentSeedIds
    .filter((item) => item.w > 0)
    .sort((a, b) => b.t - a.t)
    .slice(0, MAX_RECENT_SEEDS);
  profile.updatedAt = now;

  // 严格控制序列化 JSON < 8 KB
  let serialized = JSON.stringify(profile);
  if (serialized.length > MAX_PROFILE_JSON_BYTES) {
    pruneDimensionMap(profile.species, now, 16);
    pruneConverted(profile.convertedIds, now, 32);
    serialized = JSON.stringify(profile);
    if (serialized.length > MAX_PROFILE_JSON_BYTES) {
      for (const dim of DIM_KEYS) pruneDimensionMap(profile[dim], now, 12);
    }
  }
  writeStorage(REC_PROFILE_KEY, profile);
}

function persistImpressions(impressions: RecImpressionsState, now: number): void {
  const active = Object.entries(impressions)
    .map(([k, v]) => ({ k, v, eff: decayHalfLife(v.c, Math.max(0, now - v.t), IMPRESSION_HALF_LIFE_MS) }))
    .filter((item) => item.eff >= 0.05);
  active.sort((a, b) => b.v.t - a.v.t);
  const keep = active.slice(0, MAX_IMPRESSIONS);
  for (const key of Object.keys(impressions)) delete impressions[key];
  for (const item of keep) {
    impressions[item.k] = { c: Number(item.v.c.toFixed(2)), t: item.v.t };
  }
  writeStorage(REC_IMPRESSIONS_KEY, impressions);
}

function applyDimDelta(
  map: Record<string, DecayedEntry>,
  key: string,
  deltaS: number,
  deltaL: number,
  now: number,
): void {
  if (!key) return;
  const prev = map[key];
  const prevS = prev ? decayHalfLife(prev.s, Math.max(0, now - prev.t), SHORT_HALF_LIFE_MS) : 0;
  const prevL = prev ? decayHalfLife(prev.l, Math.max(0, now - prev.t), LONG_HALF_LIFE_MS) : 0;
  const nextS = Math.max(0, prevS + deltaS);
  const nextL = Math.max(0, prevL + deltaL);
  if (nextS < 0.01 && nextL < 0.01) {
    delete map[key];
    return;
  }
  map[key] = { s: Number(nextS.toFixed(3)), l: Number(nextL.toFixed(3)), t: now };
}

function upsertRecentSeed(profile: RecProfileState, id: string, weight: number, now: number): void {
  if (!id || weight <= 0) return;
  const existingIdx = profile.recentSeedIds.findIndex((s) => s.id === id);
  if (existingIdx >= 0) {
    const prev = profile.recentSeedIds[existingIdx];
    const decayed = decayHalfLife(prev.w, Math.max(0, now - prev.t), SHORT_HALF_LIFE_MS);
    profile.recentSeedIds.splice(existingIdx, 1);
    profile.recentSeedIds.unshift({ id, w: Number(Math.min(16, Math.max(weight, decayed + weight * 0.5)).toFixed(2)), t: now });
  } else {
    profile.recentSeedIds.unshift({ id, w: weight, t: now });
  }
  if (profile.recentSeedIds.length > MAX_RECENT_SEEDS) {
    profile.recentSeedIds.length = MAX_RECENT_SEEDS;
  }
}

interface SignalWeights {
  readonly short: number;
  readonly long: number;
  readonly seedWeight: number;
  readonly markConverted: boolean;
  readonly clearConverted: boolean;
}

function resolveSignalWeights(event: RecSignalEvent): SignalWeights | null {
  let type = event.type;
  if (type === 'detail_dwell') {
    const dwell = typeof event.dwellMs === 'number' ? event.dwellMs : 0;
    if (dwell < 2500) return null;
    if (dwell >= 8000) type = 'detail_deep';
    else if (dwell >= 3000) type = 'detail_click';
    else return null;
  }

  switch (type) {
    case 'recipe_save':
    case 'share':
      return { short: 8.0, long: 6.0, seedWeight: 8.0, markConverted: true, clearConverted: false };
    case 'favorite':
      return { short: 6.0, long: 5.0, seedWeight: 6.0, markConverted: true, clearConverted: false };
    case 'unfavorite':
      return { short: -3.0, long: -3.0, seedWeight: 0, markConverted: false, clearConverted: true };
    case 'detail_deep':
      return { short: 3.5, long: 2.5, seedWeight: 3.5, markConverted: false, clearConverted: false };
    case 'search_intent':
    case 'scene_intent':
      return { short: 3.0, long: 1.5, seedWeight: 2.0, markConverted: false, clearConverted: false };
    case 'detail_click':
      return { short: 1.5, long: 0.8, seedWeight: 0, markConverted: false, clearConverted: false };
    case 'bounce':
      return null;
  }
}

function applySignalToProfile(
  profile: RecProfileState,
  event: RecSignalEvent,
  resolved?: RecBouquetFeatures,
): boolean {
  const weights = resolveSignalWeights(event);
  if (!weights) return false;
  const now = typeof event.ts === 'number' && Number.isFinite(event.ts) ? event.ts : Date.now();

  const colorFamily = event.colorFamily || resolved?.colorFamily || '';
  const form = event.form || resolved?.form || '';
  const wrappingStyle = event.wrappingStyle || resolved?.wrappingStyle || '';
  const materialType = event.materialType || resolved?.materialType || '';
  const petSafe = typeof event.petSafe === 'boolean' ? event.petSafe : resolved?.petSafe;
  const speciesList = event.speciesIds?.length ? event.speciesIds : resolved?.speciesIds || [];

  if (colorFamily) applyDimDelta(profile.colorFamily, colorFamily, weights.short, weights.long, now);
  if (form && form !== 'all') applyDimDelta(profile.form, form, weights.short, weights.long, now);
  if (wrappingStyle) applyDimDelta(profile.wrappingStyle, wrappingStyle, weights.short, weights.long, now);
  if (materialType) applyDimDelta(profile.materialType, materialType, weights.short, weights.long, now);
  if (typeof petSafe === 'boolean') {
    applyDimDelta(profile.petSafe, petSafe ? 'true' : 'false', weights.short, weights.long, now);
  }
  const uniqueSpecies = [...new Set(speciesList.filter(Boolean))].slice(0, 6);
  const perSpeciesScale = uniqueSpecies.length > 1 ? 1 / Math.sqrt(uniqueSpecies.length) : 1;
  for (const spId of uniqueSpecies) {
    applyDimDelta(profile.species, spId, weights.short * perSpeciesScale, weights.long * perSpeciesScale, now);
  }

  const bid = event.bouquetId || '';
  if (bid) {
    if (weights.markConverted) {
      profile.convertedIds[bid] = { w: 1.0, t: now };
    } else if (weights.clearConverted) {
      delete profile.convertedIds[bid];
      profile.recentSeedIds = profile.recentSeedIds.filter((s) => s.id !== bid);
    }
    if (weights.seedWeight > 0) {
      upsertRecentSeed(profile, bid, weights.seedWeight, now);
    }
  }
  return true;
}

export function recordProfileSignal(
  event: RecSignalEvent,
  resolved?: RecBouquetFeatures,
): boolean {
  const now = typeof event.ts === 'number' && Number.isFinite(event.ts) ? event.ts : Date.now();
  const profile = loadRecProfile(now);
  const changed = applySignalToProfile(profile, event, resolved);
  if (changed) persistProfile(profile, now);
  return changed;
}

export function recordProfileImpressions(ids: readonly string[], now = Date.now()): void {
  if (!ids.length) return;
  const impressions = loadRecImpressions();
  let changed = false;
  for (const id of ids) {
    if (!id) continue;
    const prev = impressions[id];
    const prevCount = prev ? decayHalfLife(prev.c, Math.max(0, now - prev.t), IMPRESSION_HALF_LIFE_MS) : 0;
    impressions[id] = { c: Number(Math.min(8, prevCount + 1).toFixed(2)), t: now };
    changed = true;
  }
  if (changed) persistImpressions(impressions, now);
}

/** 分包就绪后批量吸纳主包早期缓冲信号与曝光 */
export function flushBufferedEvents(
  signals: readonly RecSignalEvent[],
  impressions: readonly string[] = [],
  resolver?: (bouquetId: string) => RecBouquetFeatures | undefined,
): void {
  const now = Date.now();
  if (signals.length) {
    const profile = loadRecProfile(now);
    let changed = false;
    let latestTs = now;
    for (const sig of signals) {
      const features = sig.bouquetId && resolver ? resolver(sig.bouquetId) : undefined;
      if (applySignalToProfile(profile, sig, features)) {
        changed = true;
        if (typeof sig.ts === 'number' && sig.ts > latestTs) latestTs = sig.ts;
      }
    }
    if (changed) persistProfile(profile, latestTs);
  }
  if (impressions.length) {
    recordProfileImpressions(impressions, now);
  }
}

/** 获取列表滑过未点的疲劳降权 [-0.88, 0]（24h 半衰期自动回血，绝不永久拉黑） */
export function getImpressionFatiguePenalty(
  impressions: RecImpressionsState,
  bouquetId: string,
  now: number,
): number {
  const entry = impressions[bouquetId];
  if (!entry || entry.c <= 0) return 0;
  const eff = decayHalfLife(entry.c, Math.max(0, now - entry.t), IMPRESSION_HALF_LIFE_MS);
  if (eff < 0.05) return 0;
  return -0.22 * Math.min(eff, 4);
}

/** 获取已收藏/已导出单品的礼貌退让降权 [-0.35, 0] */
export function getConvertedPenalty(
  profile: RecProfileState,
  bouquetId: string,
  now: number,
): number {
  const entry = profile.convertedIds[bouquetId];
  if (!entry || entry.w <= 0) return 0;
  const eff = decayHalfLife(entry.w, Math.max(0, now - entry.t), LONG_HALF_LIFE_MS);
  if (eff < 0.05) return 0;
  return -0.35 * Math.min(1, eff);
}

export function hasProfileSignals(profile: RecProfileState, now: number): boolean {
  if (profile.recentSeedIds.length > 0) return true;
  for (const dim of DIM_KEYS) {
    for (const entry of Object.values(profile[dim])) {
      if (getDecayedDimensionScore(entry, now) >= 0.05) return true;
    }
  }
  return false;
}

/** 清理画像与曝光缓存（保留用户显式关闭的 flora_rec_enabled_v1） */
export function clearRecProfileStorage(removePersisted = true): void {
  memProfile = null;
  memImpressions = null;
  if (removePersisted) {
    removeStorage(REC_PROFILE_KEY);
    removeStorage(REC_IMPRESSIONS_KEY);
  }
}

export function resetRecProfileMemoryForTest(): void {
  memProfile = null;
  memImpressions = null;
}
