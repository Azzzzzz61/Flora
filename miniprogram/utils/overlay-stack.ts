export type OverlayKind = 'search' | 'scene-picker' | 'bouquet-detail' | 'species-detail' | 'recipe-card';
export type MotionType = 'in-place' | 'gallery-zoom' | 'bottom-sheet';
export type OverlayPhase = 'entering' | 'open' | 'leaving';
export type OverlayParams = Readonly<Record<string, string | undefined>>;

export interface OverlayEntry {
  readonly key: string;
  readonly kind: OverlayKind;
  readonly params: Readonly<Record<string, string>>;
  readonly motionType: MotionType;
  readonly phase: OverlayPhase;
  readonly scrollTop: number;
}

export interface OverlayStackSnapshot {
  readonly stack: readonly OverlayEntry[];
  readonly visibleWindow: readonly OverlayEntry[];
  readonly activeCount: number;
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
  readonly motionType: MotionType;
  phase: OverlayPhase;
  scrollTop: number;
}

type Listener = (snapshot: OverlayStackSnapshot) => void;

const HOST_ROUTE = 'pages/tiaohua/index';
export const MAX_OVERLAY_DEPTH = 6;
export const VISIBLE_WINDOW_SIZE = 2;
export const NATIVE_PAGE_STACK_REDIRECT_THRESHOLD = 8;

export const DEFAULT_OVERLAY_MOTION: Readonly<Record<OverlayKind, MotionType>> = {
  search: 'in-place',
  'scene-picker': 'bottom-sheet',
  'bouquet-detail': 'gallery-zoom',
  'species-detail': 'gallery-zoom',
  'recipe-card': 'bottom-sheet',
};

export const OVERLAY_ENTER_DURATION_MS: Readonly<Record<MotionType, number>> = {
  'in-place': 200,
  'gallery-zoom': 240,
  'bottom-sheet': 280,
};

export const OVERLAY_LEAVE_DURATION_MS: Readonly<Record<MotionType, number>> = {
  'in-place': 180,
  'gallery-zoom': 200,
  'bottom-sheet': 220,
};

// 阶段 1 开启轻浮层；阶段 2 补齐详情与花束卡组件后将对应项置 true。
export const OVERLAY_ENABLED_KINDS: Readonly<Record<OverlayKind, boolean>> = {
  search: true,
  'scene-picker': true,
  'bouquet-detail': false,
  'species-detail': false,
  'recipe-card': false,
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

const clone = (e: MutableEntry): OverlayEntry => ({ ...e, params: { ...e.params } });

function pruneLeaving() {
  for (let i = stack.length - 1; i >= 0; i--) if (stack[i].phase === 'leaving') stack.splice(i, 1);
}

function evictIfFull(kind: OverlayKind) {
  if (stack.length < MAX_OVERLAY_DEPTH) return;
  const same = stack.findIndex((e) => e.kind === kind);
  if (same >= 0) { stack.splice(same, 1); return; }
  const counts = new Map<OverlayKind, number>();
  for (const e of stack) counts.set(e.kind, (counts.get(e.kind) || 0) + 1);
  const dup = stack.findIndex((e) => (counts.get(e.kind) || 0) > 1);
  stack.splice(dup >= 0 ? dup : 0, 1);
}

const makeEntry = (kind: OverlayKind, params?: OverlayParams): MutableEntry => ({
  key: `${kind}-${++seq}`,
  kind,
  params: cleanParams(params),
  motionType: DEFAULT_OVERLAY_MOTION[kind],
  phase: 'entering',
  scrollTop: 0,
});

export function getOverlayStack(): readonly OverlayEntry[] { return stack.map(clone); }
export function getVisibleOverlayWindow(): readonly OverlayEntry[] { return stack.slice(-VISIBLE_WINDOW_SIZE).map(clone); }

export function getOverlayStackSnapshot(): OverlayStackSnapshot {
  const all = stack.map(clone);
  const active = all.filter((e) => e.phase !== 'leaving');
  return {
    stack: all,
    visibleWindow: all.slice(-VISIBLE_WINDOW_SIZE),
    activeCount: active.length,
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

export function openOverlay(kind: OverlayKind, params?: OverlayParams): OverlayEntry {
  pruneLeaving();
  evictIfFull(kind);
  const entry = makeEntry(kind, params);
  stack.push(entry);
  emit();
  return clone(entry);
}

export function replaceTopOverlay(kind: OverlayKind, params?: OverlayParams): OverlayEntry {
  pruneLeaving();
  const entry = makeEntry(kind, params);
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

export function beginPopOverlay(key?: string): OverlayEntry | null {
  let idx = -1;
  if (key) idx = stack.findIndex((e) => e.key === key && e.phase !== 'leaving');
  else for (let i = stack.length - 1; i >= 0; i--) if (stack[i].phase !== 'leaving') { idx = i; break; }
  if (idx < 0) return null;
  stack[idx].phase = 'leaving';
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
  pruneLeaving();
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

export function openFloraRoute(kind: OverlayKind, params?: OverlayParams): OverlayRouteResult {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
  const top = pages.length ? pages[pages.length - 1] : null;
  if (OVERLAY_ENABLED_KINDS[kind] && !lazyFallback && top?.route === HOST_ROUTE) {
    return { mode: 'overlay', entry: openOverlay(kind, params) };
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
