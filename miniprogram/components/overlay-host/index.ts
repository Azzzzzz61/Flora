import { getNavMetrics } from '../../utils/nav';
import {
  beginPopOverlay, finishPopOverlay, getOverlayScrollTop, getOverlayStackSnapshot,
  OVERLAY_ENTER_DURATION_MS, OVERLAY_LEAVE_DURATION_MS, settleOverlay,
  subscribeOverlayStack, updateOverlayScrollTop,
  type MotionType, type OverlayEntry, type OverlayStackSnapshot,
} from '../../utils/overlay-stack';

interface Gesture {
  active: boolean;
  decided: 'none' | 'drag' | 'scroll';
  key: string;
  motion: MotionType;
  startX: number;
  startY: number;
  startTime: number;
  dy: number;
}

const idleGesture = (): Gesture => ({
  active: false, decided: 'none', key: '', motion: 'bottom-sheet', startX: 0, startY: 0, startTime: 0, dy: 0,
});

Component({
  options: { pureDataPattern: /^_/ },
  properties: {
    seasonClass: { type: String, value: '' },
    refreshTick: { type: Number, value: 0 },
  },
  data: {
    _unsub: null as (() => void) | null,
    _g: idleGesture() as Gesture,
    _enterT: {} as Record<string, ReturnType<typeof setTimeout>>,
    _leaveT: {} as Record<string, ReturnType<typeof setTimeout>>,
    sheetTop: 44,
    visibleWindow: [] as OverlayEntry[],
    hasActive: false,
    topMotion: 'in-place' as MotionType,
    draggingKey: '',
    dragStyle: '',
    scrimDragStyle: '',
  },

  lifetimes: {
    attached() {
      this.syncLayout();
      this.applySnapshot(getOverlayStackSnapshot());
      this.data._unsub = subscribeOverlayStack((s) => this.applySnapshot(s));
    },
    detached() {
      this.data._unsub?.();
      this.data._unsub = null;
      for (const t of [...Object.values(this.data._enterT), ...Object.values(this.data._leaveT)]) clearTimeout(t);
      this.data._enterT = {};
      this.data._leaveT = {};
    },
  },
  pageLifetimes: { resize() { this.syncLayout(); } },

  methods: {
    syncLayout() {
      const top = getNavMetrics().statusBarHeight;
      if (top !== this.data.sheetTop) this.setData({ sheetTop: top });
    },

    applySnapshot(s: OverlayStackSnapshot) {
      const win = [...s.visibleWindow];
      const top = s.top || win[win.length - 1] || null;
      const present = new Set(win.map((x) => x.key));
      for (const map of [this.data._enterT, this.data._leaveT]) {
        for (const k of Object.keys(map)) if (!present.has(k)) { clearTimeout(map[k]); delete map[k]; }
      }
      for (const item of win) {
        if (item.phase === 'entering' && !this.data._enterT[item.key]) {
          this.data._enterT[item.key] = setTimeout(() => {
            delete this.data._enterT[item.key];
            settleOverlay(item.key);
          }, OVERLAY_ENTER_DURATION_MS[item.motionType] + 30);
        }
      }
      const clearDrag = Boolean(this.data.draggingKey && !present.has(this.data.draggingKey));
      this.setData({
        visibleWindow: win,
        hasActive: s.activeCount > 0,
        topMotion: top ? top.motionType : 'in-place',
        ...(clearDrag ? { draggingKey: '', dragStyle: '', scrimDragStyle: '' } : {}),
      });
    },

    dismissOverlay(key?: string) {
      const leaving = beginPopOverlay(key);
      if (!leaving) return;
      if (this.data._enterT[leaving.key]) { clearTimeout(this.data._enterT[leaving.key]); delete this.data._enterT[leaving.key]; }
      if (this.data._leaveT[leaving.key]) clearTimeout(this.data._leaveT[leaving.key]);
      this.data._leaveT[leaving.key] = setTimeout(() => {
        delete this.data._leaveT[leaving.key];
        finishPopOverlay(leaving.key);
      }, OVERLAY_LEAVE_DURATION_MS[leaving.motionType]);
    },

    onOverlayClose(e: WechatMiniprogram.CustomEvent<{ key?: string }>) { this.dismissOverlay(e?.detail?.key); },
    onOverlayScrollTop(e: WechatMiniprogram.CustomEvent<{ key?: string; scrollTop?: number }>) {
      if (e?.detail?.key) updateOverlayScrollTop(e.detail.key, Number(e.detail.scrollTop) || 0);
    },
    onScrimTap() {
      const top = this.data.visibleWindow[this.data.visibleWindow.length - 1];
      if (top && top.phase !== 'leaving' && top.motionType === 'bottom-sheet') this.dismissOverlay(top.key);
    },
    onLayerAnimationEnd(e: WechatMiniprogram.BaseEvent) {
      const key = (e.currentTarget.dataset as { key?: string }).key;
      if (!key) return;
      if (this.data._enterT[key]) { clearTimeout(this.data._enterT[key]); delete this.data._enterT[key]; }
      settleOverlay(key);
    },

    onLayerTouchStart(e: WechatMiniprogram.TouchEvent) {
      if (!e.touches || e.touches.length !== 1) { this.resetDragState(); return; }
      const { key = '', motion = 'in-place' } = e.currentTarget.dataset as { key?: string; motion?: MotionType };
      const top = this.data.visibleWindow[this.data.visibleWindow.length - 1];
      if (!top || top.key !== key || top.phase === 'leaving' || (motion !== 'bottom-sheet' && motion !== 'gallery-zoom') || getOverlayScrollTop(key) > 2) {
        this.data._g = idleGesture();
        return;
      }
      const t = e.touches[0];
      this.data._g = { active: true, decided: 'none', key, motion, startX: t.clientX, startY: t.clientY, startTime: Date.now(), dy: 0 };
    },

    onLayerTouchMove(e: WechatMiniprogram.TouchEvent) {
      const g = this.data._g;
      if (!g.active) return;
      if (!e.touches || e.touches.length !== 1) { this.resetDragState(); return; }
      const dx = e.touches[0].clientX - g.startX;
      const dy = e.touches[0].clientY - g.startY;
      if (g.decided === 'scroll') return;
      if (g.decided === 'none') {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        if (getOverlayScrollTop(g.key) <= 2 && dy > 8 && dy > Math.abs(dx) * 1.25) {
          g.decided = 'drag';
          settleOverlay(g.key);
        } else {
          g.decided = 'scroll';
          return;
        }
      }
      const raw = Math.max(0, dy);
      g.dy = raw;
      const y = raw <= 120 ? Math.round(raw * 0.88) : Math.round(105.6 + (raw - 120) * 0.45);
      const s = g.motion === 'gallery-zoom' ? Math.max(0.92, Number((1 - y / 1400).toFixed(4))) : Math.max(0.97, Number((1 - y / 3200).toFixed(4)));
      this.setData({
        draggingKey: g.key,
        dragStyle: `transform:translate3d(0,${y}px,0) scale(${s});`,
        scrimDragStyle: `opacity:${Math.max(0.15, Number((1 - y / 360).toFixed(3)))};`,
      });
    },

    onLayerTouchEnd() {
      const g = this.data._g;
      if (!g.active || g.decided !== 'drag') { this.data._g = idleGesture(); return; }
      const velocity = g.dy / Math.max(1, Date.now() - g.startTime);
      const dismiss = g.dy >= 90 || (g.dy >= 42 && velocity >= 0.55);
      const key = g.key;
      this.resetDragState();
      if (dismiss) {
        try { wx.vibrateShort?.({ type: 'light' }); } catch { /* noop */ }
        this.dismissOverlay(key);
      }
    },

    onLayerTouchCancel() { this.resetDragState(); },
    resetDragState() {
      this.data._g = idleGesture();
      if (this.data.draggingKey || this.data.dragStyle || this.data.scrimDragStyle) {
        this.setData({ draggingKey: '', dragStyle: '', scrimDragStyle: '' });
      }
    },
  },
});
