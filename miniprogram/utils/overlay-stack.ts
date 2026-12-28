export type OverlayKind = 'search' | 'scene-picker' | 'bouquet-detail' | 'species-detail' | 'recipe-card';
export type MotionType = 'in-place' | 'stacked-card';
export type OverlayPhase = 'entering' | 'open' | 'leaving';
export type OverlayLeavingMode = 'default' | 'drag';
export type OverlayParams = Readonly<Record<string, string | undefined>>;

export interface OverlaySeed {
  readonly coverUrl?: string;
  readonly name?: string;
  readonly shortName?: string;
  readonly badgeText?: string;
  readonly badgeTone?: string;
  readonly meaningShort?: string;
  readonly subtitle?: string;
}

export interface OverlayEntry {
  readonly key: string;
  readonly kind: OverlayKind;
  readonly params: Readonly<Record<string, string>>;
  readonly seed?: OverlaySeed;
  readonly motionType: MotionType;
  readonly phase: OverlayPhase;
  readonly leavingMode?: OverlayLeavingMode;
  readonly scrollTop: number;
}

export interface OverlayStackSnapshot {
  readonly stack: readonly OverlayEntry[];
  readonly visibleWindow: readonly OverlayEntry[];
  readonly activeCount: number;
  readonly activeCardCount: number;
  readonly hasCardInStack: boolean;
  readonly top: OverlayEntry | null;
  readonly lazyFallback: boolean;
  readonly refreshTick: number;
}

export type OverlayRouteResult =
  | { readonly mode: 'overlay'; readonly entry: OverlayEntry }
  | { readonly mode: 'navigate'; readonly url: string }
  | { readonly mode: 'redirect'; readonly url: string };

interface MutableEntry {
  readonly key: string;
  readonly kind: OverlayKind;
  readonly params: Readonly<Record<string, string>>;
  readonly seed?: OverlaySeed;
  readonly motionType: MotionType;
  readonly openedAt: number;
  phase: OverlayPhase;
  leavingMode?: OverlayLeavingMode;
  scrollTop: number;
}

type Listener = (snapshot: OverlayStackSnapshot) => void;

const HOST_ROUTE = 'pages/tiaohua/index';
export const MAX_OVERLAY_DEPTH = 6;
export const VISIBLE_WINDOW_SIZE = 2;
export const NATIVE_PAGE_STACK_REDIRECT_THRESHOLD = 8;
const RAPID_DEDUP_WINDOW_MS = 260;

export const DEFAULT_OVERLAY_MOTION: Readonly<Record<OverlayKind, MotionType>> = {
  search: 'in-place',
  'scene-picker': 'stacked-card',
  'bouquet-detail': 'stacked-card',
  'species-detail': 'stacked-card',
  'recipe-card': 'stacked-card',
};

export const OVERLAY_ENTER_DURATION_MS: Readonly<Record<MotionType, number>> = {
  'in-place': 260,
  'stacked-card': 380,
};

export const OVERLAY_LEAVE_DURATION_MS: Readonly<Record<MotionType, number>> = {
  'in-place': 200,
  'stacked-card': 300,
};

export const OVERLAY_DRAG_LEAVE_MS = 240;
export const OVERLAY_LEAVE_BUFFER_MS = 60;

// 路线 B2 全量开放 5 类高频主体验浮层。
export const OVERLAY_ENABLED_KINDS: Readonly<Record<OverlayKind, boolean>> = {
  search: true,
  'scene-picker': true,
  'bouquet-detail': true,
  'species-detail': true,
  'recipe-card': true,
};

export const OVERLAY_ROUTE_MAP: Readonly<Record<OverlayKind, string>> = {
  search: '/pkg-tiaohua/pages/search/index',
  'scene-picker': '/pkg-tiaohua/pages/scene-picker/index',
  'bouquet-detail': '/pkg-tiaohua/pages/bouquet-detail/index',
  'species-detail': '/pkg-tiaohua/pages/species-detail/index',
  'recipe-card': '/pkg-tiaohua/pages/recipe-card/index',
};

const stack: MutableEntry[] = [];
const listeners = new Set<Listener>();
let seq = 0;
let lazyFallback = false;
let lazyFallbackReason = '';
let refreshTick = 0;

function cleanParams(params?: OverlayParams): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!params) return out;
  for (const [k, v] of Object.entries(params)) if (typeof v === 'string' && v) out[k] = v;
  return out;
}

function cleanSeed(seed?: OverlaySeed): OverlaySeed | undefined {
  if (!seed || typeof seed !== 'object') return undefined;
  const out: Record<string, string> = {};
  const keys: ReadonlyArray<keyof OverlaySeed> = [
    'coverUrl', 'name', 'shortName', 'badgeText', 'badgeTone', 'meaningShort', 'subtitle',
  ];
  for (const k of keys) {
    const v = seed[k];
    if (typeof v === 'string' && v.trim()) out[k] = v.trim();
  }
  return Object.keys(out).length ? (out as OverlaySeed) : undefined;
}

function sameParams(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (a[k] !== b[k]) return false;
  return true;
}

const clone = (e: MutableEntry): OverlayEntry => ({
  key: e.key,
  kind: e.kind,
  params: { ...e.params },
  ...(e.seed ? { seed: { ...e.seed } } : {}),
  motionType: e.motionType,
  phase: e.phase,
  ...(e.leavingMode ? { leavingMode: e.leavingMode } : {}),
  scrollTop: e.scrollTop,
});

function pruneLeaving(keepLatest = 0) {
  let kept = 0;
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].phase === 'leaving') {
      if (kept < keepLatest) {
        kept += 1;
      } else {
        stack.splice(i, 1);
      }
    }
  }
}

function evictIfFull(kind: OverlayKind) {
  const activeIndices: number[] = [];
  for (let i = 0; i < stack.length; i++) {
    if (stack[i].phase !== 'leaving') activeIndices.push(i);
  }
  if (activeIndices.length < MAX_OVERLAY_DEPTH) return;
  const same = activeIndices.find((idx) => stack[idx].kind === kind);
  if (same !== undefined) { stack.splice(same, 1); return; }
  const counts = new Map<OverlayKind, number>();
  for (const idx of activeIndices) {
    const k = stack[idx].kind;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const dup = activeIndices.find((idx) => (counts.get(stack[idx].kind) || 0) > 1);
  stack.splice(dup !== undefined ? dup : activeIndices[0], 1);
}

const makeEntry = (kind: OverlayKind, params?: OverlayParams, seed?: OverlaySeed): MutableEntry => ({
  key: `${kind}-${++seq}`,
  kind,
  params: cleanParams(params),
  seed: cleanSeed(seed),
  motionType: DEFAULT_OVERLAY_MOTION[kind],
  openedAt: Date.now(),
  phase: 'entering',
  scrollTop: 0,
});

function computeVisibleWindow(all: readonly OverlayEntry[]): readonly OverlayEntry[] {
  const active = all.filter((e) => e.phase !== 'leaving');
  const leaving = all.filter((e) => e.phase === 'leaving');
  if (!leaving.length) return active.slice(-VISIBLE_WINDOW_SIZE);
  // 保持活动窗口不提前卸载，同时保留最多 1 层正在退场的浮层播完尾帧
  const activeWindow = active.slice(-VISIBLE_WINDOW_SIZE);
  const tailLeaving = leaving[leaving.length - 1];
  const keepKeys = new Set(activeWindow.map((e) => e.key));
  keepKeys.add(tailLeaving.key);
  return all.filter((e) => keepKeys.has(e.key));
}

export function getOverlayStack(): readonly OverlayEntry[] { return stack.map(clone); }
export function getVisibleOverlayWindow(): readonly OverlayEntry[] { return computeVisibleWindow(stack.map(clone)); }

export function getOverlayStackSnapshot(): OverlayStackSnapshot {
  const all = stack.map(clone);
  const active = all.filter((e) => e.phase !== 'leaving');
  const activeCardCount = active.filter((e) => e.motionType === 'stacked-card').length;
  const hasCardInStack = all.some((e) => e.motionType === 'stacked-card');
  return {
    stack: all,
    visibleWindow: computeVisibleWindow(all),
    activeCount: active.length,
    activeCardCount,
    hasCardInStack,
    top: active.length ? active[active.length - 1] : null,
    lazyFallback,
    refreshTick,
  };
}

function emit() {
  if (!listeners.size) return;
  const snap = getOverlayStackSnapshot();
  for (const fn of [...listeners]) fn(snap);
}

export function subscribeOverlayStack(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function openOverlay(kind: OverlayKind, params?: OverlayParams, seed?: OverlaySeed): OverlayEntry {
  const cleanedParams = cleanParams(params);
  // 防连点防重：若栈顶刚在 260ms 内打开完全相同的浮层并仍在入场中，直接复用
  let topActive: MutableEntry | null = null;
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].phase !== 'leaving') { topActive = stack[i]; break; }
  }
  if (
    topActive &&
    topActive.phase === 'entering' &&
    topActive.kind === kind &&
    sameParams(topActive.params, cleanedParams) &&
    Date.now() - topActive.openedAt < RAPID_DEDUP_WINDOW_MS
  ) {
    return clone(topActive);
  }
  // 无活动层时保留 1 层退场中节点平滑播完退场，避免暴力闪消；多出旧退场层及时清理
  const activeCount = stack.reduce((n, e) => n + (e.phase !== 'leaving' ? 1 : 0), 0);
  pruneLeaving(activeCount === 0 ? 1 : 0);
  evictIfFull(kind);
  const entry = makeEntry(kind, cleanedParams, seed);
  stack.push(entry);
  emit();
  return clone(entry);
}

export function replaceTopOverlay(kind: OverlayKind, params?: OverlayParams, seed?: OverlaySeed): OverlayEntry {
  pruneLeaving(0);
  const entry = makeEntry(kind, params, seed);
  if (stack.length) stack[stack.length - 1] = entry;
  else stack.push(entry);
  emit();
  return clone(entry);
}

export function settleOverlay(key: string) {
  const e = stack.find((x) => x.key === key);
  if (!e || e.phase !== 'entering') return;
  e.phase = 'open';
  emit();
}

export function beginPopOverlay(key?: string, mode: OverlayLeavingMode = 'default'): OverlayEntry | null {
  let idx = -1;
  if (key) idx = stack.findIndex((e) => e.key === key && e.phase !== 'leaving');
  else for (let i = stack.length - 1; i >= 0; i--) if (stack[i].phase !== 'leaving') { idx = i; break; }
  if (idx < 0) return null;
  stack[idx].phase = 'leaving';
  stack[idx].leavingMode = mode;
  const snap = clone(stack[idx]);
  emit();
  return snap;
}

export function finishPopOverlay(key: string): boolean {
  const idx = stack.findIndex((e) => e.key === key);
  if (idx < 0) return false;
  stack.splice(idx, 1);
  emit();
  return true;
}

export function popOverlay(): OverlayEntry | null {
  if (!stack.length) return null;
  let idx = -1;
  for (let i = stack.length - 1; i >= 0; i--) if (stack[i].phase !== 'leaving') { idx = i; break; }
  if (idx < 0) {
    const tail = stack.pop();
    emit();
    return tail ? clone(tail) : null;
  }
  const [removed] = stack.splice(idx, 1);
  pruneLeaving(0);
  emit();
  return clone(removed);
}

export function closeAllOverlays() {
  if (!stack.length) return;
  stack.length = 0;
  emit();
}

export function updateOverlayScrollTop(key: string, top: number) {
  const e = stack.find((x) => x.key === key);
  if (e) e.scrollTop = Math.max(0, Number.isFinite(top) ? Math.round(top) : 0);
}

export function getOverlayScrollTop(key: string): number {
  return stack.find((x) => x.key === key)?.scrollTop || 0;
}

export function markLazyLoadFallback(reason = 'lazy_load_error') {
  const prev = lazyFallback;
  lazyFallback = true;
  lazyFallbackReason = reason;
  if (stack.length) { stack.length = 0; emit(); }
  else if (!prev) emit();
}

export function isLazyLoadFallbackActive(): boolean { return lazyFallback; }
export function getLazyLoadFallbackReason(): string { return lazyFallbackReason; }

export function notifyOverlayHostRefresh(): number {
  refreshTick += 1;
  if (stack.length) emit();
  return refreshTick;
}

export function buildOverlayRouteUrl(kind: OverlayKind, params?: OverlayParams): string {
  const q = Object.entries(cleanParams(params))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  return q ? `${OVERLAY_ROUTE_MAP[kind]}?${q}` : OVERLAY_ROUTE_MAP[kind];
}

export function openFloraRoute(kind: OverlayKind, params?: OverlayParams, seed?: OverlaySeed): OverlayRouteResult {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
  const top = pages.length ? pages[pages.length - 1] : null;
  if (OVERLAY_ENABLED_KINDS[kind] && !lazyFallback && top?.route === HOST_ROUTE) {
    return { mode: 'overlay', entry: openOverlay(kind, params, seed) };
  }
  const url = buildOverlayRouteUrl(kind, params);
  if (pages.length >= NATIVE_PAGE_STACK_REDIRECT_THRESHOLD) {
    wx.redirectTo({ url });
    return { mode: 'redirect', url };
  }
  wx.navigateTo({ url });
  return { mode: 'navigate', url };
}

export function resetOverlayStackForTest() {
  stack.length = 0;
  seq = 0;
  lazyFallback = false;
  lazyFallbackReason = '';
  refreshTick = 0;
  emit();
}
