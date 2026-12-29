import { getNavMetrics } from '../../utils/nav';
import {
  beginPopOverlay, finishPopOverlay, getOverlayStackSnapshot,
  OVERLAY_DRAG_LEAVE_MS, OVERLAY_ENTER_DURATION_MS, OVERLAY_LEAVE_BUFFER_MS, OVERLAY_LEAVE_DURATION_MS,
  settleOverlay, subscribeOverlayStack, updateOverlayScrollTop,
  type MotionType, type OverlayEntry, type OverlayLeavingMode, type OverlayStackSnapshot,
} from '../../utils/overlay-stack';

interface LayerView extends OverlayEntry {
  readonly isTop: boolean;
  readonly isUnder: boolean;
  readonly isLeaving: boolean;
  readonly isDragLeaving: boolean;
}

const VALID_ENTER_ANIMS = new Set(['overlayInPlaceEnter', 'overlayAiryEnter']);

function schedulePostUpdate(fn: () => void): void {
  if (typeof wx !== 'undefined' && typeof wx.nextTick === 'function') {
    wx.nextTick(fn);
  } else {
    Promise.resolve().then(fn);
  }
}

Component({
  options: { pureDataPattern: /^_/ },
  properties: {
    seasonClass: { type: String, value: '' },
    refreshTick: { type: Number, value: 0 },
  },
  data: {
    _unsub: null as (() => void) | null,
    _enterT: {} as Record<string, ReturnType<typeof setTimeout>>,
    _leaveT: {} as Record<string, ReturnType<typeof setTimeout>>,
    _topKey: '',
    _lastActiveKeys: '',
    _detached: false,
    _pendingReady: [] as string[],
    _readyFlushScheduled: false,
    navTotalHeight: 88,
    visibleWindow: [] as LayerView[],
    readyMap: {} as Record<string, boolean>,
    hasActive: false,
    topMotion: 'in-place' as MotionType,
    topAtScrollTop: true,
    dragSyncTick: 0,
  },

  lifetimes: {
    attached() {
      this.data._detached = false;
      this.applySnapshot(getOverlayStackSnapshot());
      this.data._unsub = subscribeOverlayStack((s) => this.applySnapshot(s));
    },
    detached() {
      this.data._detached = true;
      this.data._pendingReady = [];
      this.data._readyFlushScheduled = false;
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
      const navTotalHeight = getNavMetrics().totalHeaderHeight;
      if (navTotalHeight !== this.data.navTotalHeight) this.setData({ navTotalHeight });
    },

    applySnapshot(s: OverlayStackSnapshot) {
      const topActive = s.top;
      const topActiveKey = topActive?.key || '';
      const topActiveMotion: MotionType = topActive?.motionType || (s.visibleWindow[s.visibleWindow.length - 1]?.motionType ?? 'in-place');
      const hasTopActive = Boolean(topActive);

      const win: LayerView[] = s.visibleWindow.map((item) => {
        const isLeaving = item.phase === 'leaving';
        const isTop = !isLeaving && item.key === topActiveKey;
        const isUnder = !isLeaving && !isTop && hasTopActive;
        return {
          ...item,
          isTop,
          isUnder,
          isLeaving,
          isDragLeaving: isLeaving && item.leavingMode === 'drag',
        };
      });

      const present = new Set(win.map((x) => x.key));
      for (const map of [this.data._enterT, this.data._leaveT]) {
        for (const k of Object.keys(map)) if (!present.has(k)) { clearTimeout(map[k]); delete map[k]; }
      }
      for (const item of win) {
        if (item.phase === 'entering' && !this.data._enterT[item.key]) {
          this.data._enterT[item.key] = setTimeout(() => {
            delete this.data._enterT[item.key];
            settleOverlay(item.key);
          }, OVERLAY_ENTER_DURATION_MS[item.motionType] + 40);
        }
      }

      // 清理已卸载层的 ready 标记，并合入待提交的就绪队列
      let nextReadyMap: Record<string, boolean> | null = null;
      for (const k of Object.keys(this.data.readyMap)) {
        if (!present.has(k)) {
          if (!nextReadyMap) nextReadyMap = { ...this.data.readyMap };
          delete nextReadyMap[k];
        }
      }
      if (this.data._pendingReady.length) {
        const queued = this.data._pendingReady.splice(0);
        for (const k of queued) {
          if (present.has(k) && !(nextReadyMap || this.data.readyMap)[k]) {
            if (!nextReadyMap) nextReadyMap = { ...this.data.readyMap };
            nextReadyMap[k] = true;
          }
        }
      }

      // 仅在无正在 drag 退场的层时，栈顶变更或退场完成后同步重置 WXS 拖拽状态
      const hasDragLeaving = win.some((x) => x.isDragLeaving);
      const activeKeysSig = win.map((x) => `${x.key}:${x.phase}`).join('|');
      const shouldSyncDrag = !hasDragLeaving && activeKeysSig !== this.data._lastActiveKeys;
      this.data._lastActiveKeys = activeKeysSig;
      this.data._topKey = topActiveKey;

      const navTotalHeight = getNavMetrics().totalHeaderHeight;
      const patch: Record<string, unknown> = {
        visibleWindow: win,
        hasActive: s.activeCount > 0,
        topMotion: topActiveMotion,
        topAtScrollTop: topActive ? topActive.scrollTop <= 2 : true,
      };
      if (navTotalHeight !== this.data.navTotalHeight) patch.navTotalHeight = navTotalHeight;
      if (nextReadyMap) patch.readyMap = nextReadyMap;
      if (shouldSyncDrag) patch.dragSyncTick = this.data.dragSyncTick + 1;
      this.setData(patch);
    },

    dismissOverlay(key?: string, mode: OverlayLeavingMode = 'default') {
      const leaving = beginPopOverlay(key, mode);
      if (!leaving) return;
      if (this.data._enterT[leaving.key]) { clearTimeout(this.data._enterT[leaving.key]); delete this.data._enterT[leaving.key]; }
      if (this.data._leaveT[leaving.key]) clearTimeout(this.data._leaveT[leaving.key]);
      const baseMs = mode === 'drag' ? OVERLAY_DRAG_LEAVE_MS : OVERLAY_LEAVE_DURATION_MS[leaving.motionType];
      // 退场定时器在 CSS/WXS 动画时长之上增加 +60ms 安全余量，杜绝提前卸载砍断动画尾帧
      this.data._leaveT[leaving.key] = setTimeout(() => {
        delete this.data._leaveT[leaving.key];
        finishPopOverlay(leaving.key);
      }, baseMs + OVERLAY_LEAVE_BUFFER_MS);
    },

    onOverlayClose(e: WechatMiniprogram.CustomEvent<{ key?: string }>) { this.dismissOverlay(e?.detail?.key, 'default'); },

    // 子浮层在 attached() 期间同步派发 ready 时，推迟至当前更新周期结束后的 nextTick 批量落盘，杜绝 recursive update 警告
    onOverlayReady(e: WechatMiniprogram.CustomEvent<{ key?: string }>) {
      const key = e?.detail?.key;
      if (!key || this.data.readyMap[key] || this.data._pendingReady.includes(key)) return;
      this.data._pendingReady.push(key);
      if (this.data._readyFlushScheduled) return;
      this.data._readyFlushScheduled = true;
      schedulePostUpdate(() => {
        this.data._readyFlushScheduled = false;
        if (this.data._detached) {
          this.data._pendingReady = [];
          return;
        }
        const queued = this.data._pendingReady.splice(0);
        if (!queued.length) return;
        const present = new Set(this.data.visibleWindow.map((item) => item.key));
        let nextReadyMap: Record<string, boolean> | null = null;
        for (const k of queued) {
          if (present.has(k) && !this.data.readyMap[k]) {
            if (!nextReadyMap) nextReadyMap = { ...this.data.readyMap };
            nextReadyMap[k] = true;
          }
        }
        if (nextReadyMap) this.setData({ readyMap: nextReadyMap });
      });
    },

    onOverlayScrollTop(e: WechatMiniprogram.CustomEvent<{ key?: string; scrollTop?: number }>) {
      const key = e?.detail?.key;
      if (!key) return;
      const top = Number(e.detail.scrollTop) || 0;
      updateOverlayScrollTop(key, top);
      // 仅在是否位于顶部边界翻转时做一次轻量 setData，滚动中零高频桥接开销
      if (key === this.data._topKey) {
        const atTop = top <= 2;
        if (atTop !== this.data.topAtScrollTop) this.setData({ topAtScrollTop: atTop });
      }
    },

    onScrimTap() {
      const top = this.data.visibleWindow.find((item) => item.isTop);
      if (top && !top.isLeaving && top.motionType === 'fullscreen-airy') this.dismissOverlay(top.key, 'default');
    },

    onLayerAnimationEnd(e: WechatMiniprogram.CustomEvent<{ animationName?: string }>) {
      const key = (e.currentTarget?.dataset as { key?: string } | undefined)?.key;
      if (!key) return;
      // 严格校验事件来源仅为当前 .overlay-layer 自身及对应入场动画名，杜绝子组件动画冒泡误杀
      const currentId = e.currentTarget?.id || '';
      const targetId = e.target?.id || '';
      if (currentId && targetId !== currentId) return;
      const animName = e.detail?.animationName;
      if (animName && !VALID_ENTER_ANIMS.has(animName)) return;
      if (this.data._enterT[key]) { clearTimeout(this.data._enterT[key]); delete this.data._enterT[key]; }
      settleOverlay(key);
    },

    // WXS 视图层开始下拉拖拽时通知逻辑层结算入场态
    onWxsDragStart(detail?: { key?: string }) {
      const key = detail?.key;
      if (!key) return;
      if (this.data._enterT[key]) { clearTimeout(this.data._enterT[key]); delete this.data._enterT[key]; }
      settleOverlay(key);
    },

    // WXS 视图层已顺滑从当前 y 续滑出屏，逻辑层触发轻震动并静默收尾出栈（零二次动画、零回弹）
    onWxsDragDismiss(detail?: { key?: string }) {
      const key = detail?.key;
      if (!key) return;
      try { wx.vibrateShort?.({ type: 'light' }); } catch { /* noop */ }
      this.dismissOverlay(key, 'drag');
    },
  },
});
