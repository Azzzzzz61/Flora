import type { FloraAppOption } from '../../app';
import { FEATURES, type SeasonKey } from '../../config/features';
import { getSeasonMeta, SEASON_CONFIG, SEASON_ORDER } from '../../config/seasons';
import { getTabMist } from '../../utils/tab-mist';
import {
  closeAllOverlays,
  getOverlayStack,
  getOverlayStackSnapshot,
  notifyOverlayHostRefresh,
  subscribeOverlayStack,
} from '../../utils/overlay-stack';
import { parseTabIntent, takeTabIntent, type TabIndex, type TabIntent } from '../../utils/tab-shell';
import { buildSplashMistStyles, consumeStartupSplashMode, SPLASH_DURATIONS, type SplashPhase } from '../../utils/splash';

interface TabView {
  syncSeason(): void;
  activate(speciesId?: string): void;
  deactivate(): void;
  resetScroll(animated?: boolean): void;
  releaseNodes(): void;
  onResize(): void;
}

interface ProfileView extends TabView {
  refresh(): Promise<void>;
  onOpenLogin(): void;
  onOpenLegal(): void;
  onClearCache(): void;
  onLogout(): Promise<void>;
}

Page({
  initial: undefined as TabIntent | undefined,
  revision: 0,
  releaseHidden: undefined as (() => void) | undefined,
  unsubOverlay: undefined as (() => void) | undefined,

  data: {
    ...getTabMist(),
    activeTab: 1 as TabIndex,
    mounted: [false, false, false],
    seasonClass: '',
    currentSeason: FEATURES.DEFAULT_SEASON as SeasonKey,
    currentSeasonLabel: '',
    seasons: SEASON_ORDER.map(key => ({ key, shortLabel: SEASON_CONFIG[key].shortLabel })),
    settingsOpen: false,
    overlayActive: false,
    overlayCardActive: false,
    overlayCardBackdrop: false,
    overlayRefreshTick: 0,
    isLoggedIn: false,
    maskedPhone: '',
    splashVisible: false,
    splashPhase: 'idle' as SplashPhase,
    splashMode: 'full' as 'full' | 'short',
    splashSeason: FEATURES.DEFAULT_SEASON as SeasonKey,
    splashKey: 0,
    splashSkipExit: false,
    splashRevealMs: SPLASH_DURATIONS.fullReveal as number,
    splashHandoffMs: SPLASH_DURATIONS.fullHandoff as number,
    splashMist: buildSplashMistStyles(FEATURES.DEFAULT_SEASON),
  },

  onLoad(query = {}) {
    this.initial = parseTabIntent(query);
    this.setData({ activeTab: this.initial.tab });
    this.syncSeason();
    if (this.initial.tab === 1 && !this.initial.replaySplash) {
      const mode = consumeStartupSplashMode();
      if (mode !== 'none') this.openSplash(mode, this.data.currentSeason);
    }
    this.releaseHidden = () => {
      for (const tab of [0, 1, 2] as const) {
        if (tab !== this.data.activeTab) this.view(tab)?.releaseNodes();
      }
    };
    wx.onMemoryWarning?.(this.releaseHidden);
    const syncOverlay = (snapshot: ReturnType<typeof getOverlayStackSnapshot>) => {
      const active = snapshot.activeCount > 0;
      const cardActive = snapshot.activeCardCount > 0;
      const cardBackdrop = snapshot.hasCardInStack;
      const wasActive = this.data.overlayActive;
      if (
        active !== wasActive ||
        cardActive !== this.data.overlayCardActive ||
        cardBackdrop !== this.data.overlayCardBackdrop
      ) {
        this.setData({
          overlayActive: active,
          overlayCardActive: cardActive,
          overlayCardBackdrop: cardBackdrop,
        });
        if (wasActive && !active && this.data.activeTab === 2) {
          this.profileView()?.refresh?.();
        }
      }
    };
    syncOverlay(getOverlayStackSnapshot());
    this.unsubOverlay = subscribeOverlayStack((snapshot) => {
      syncOverlay(snapshot);
    });
  },

  onShow() {
    if (!this.initial) this.syncSeason();
    const pendingIntent = this.initial ? undefined : takeTabIntent();
    if (pendingIntent) {
      closeAllOverlays();
    } else if (getOverlayStack().length > 0) {
      const tick = notifyOverlayHostRefresh();
      this.setData({ overlayRefreshTick: tick });
    }
    const intent = this.initial || pendingIntent || { tab: this.data.activeTab };
    this.initial = undefined;
    this.applyIntent(intent);
  },

  onHide() {
    this.revision++;
    this.view()?.deactivate();
    this.onCloseSettings();
    this.closeSplash();
  },

  onUnload() {
    this.onHide();
    if (this.releaseHidden) wx.offMemoryWarning?.(this.releaseHidden);
    if (this.unsubOverlay) {
      this.unsubOverlay();
      this.unsubOverlay = undefined;
    }
  },

  onResize() {
    for (const tab of [0, 1, 2] as const) this.view(tab)?.onResize();
  },

  view(tab?: TabIndex): TabView | null {
    return this.selectComponent('#tab-' + (tab ?? this.data.activeTab)) as unknown as TabView | null;
  },

  profileView() {
    return this.view(2) as ProfileView | null;
  },

  applyIntent(intent: TabIntent) {
    const revision = ++this.revision;
    const { tab, speciesId, replaySplash, scrollTop } = intent;
    if (tab !== this.data.activeTab) {
      this.view()?.deactivate();
      this.closeSplash();
      this.onCloseSettings();
    }
    if (replaySplash) this.openSplash('full', this.data.currentSeason);
    const mounted = this.data.mounted.slice();
    mounted[tab] = true;
    this.setData({ activeTab: tab, mounted }, () => {
      if (revision !== this.revision) return;
      const view = this.view(tab);
      view?.activate(speciesId);
      if (scrollTop || replaySplash) view?.resetScroll(!replaySplash);
    });
  },

  onDockIntent(e: WechatMiniprogram.CustomEvent<{ index: TabIndex }>) {
    if (this.data.settingsOpen || this.data.splashVisible || this.data.overlayActive) return;
    // 连点时组件属性可能尚未追上宿主，以宿主当前槽位裁定。
    if (e.detail.index !== this.data.activeTab) this.applyIntent({ tab: e.detail.index });
    else this.view()?.resetScroll();
  },

  syncSeason() {
    const currentSeason = getApp<FloraAppOption>().globalData.season || FEATURES.DEFAULT_SEASON;
    const meta = getSeasonMeta(currentSeason);
    this.setData({ currentSeason, currentSeasonLabel: meta.label, seasonClass: meta.className });
  },

  onSwitchSeason(e: WechatMiniprogram.CustomEvent<{ season: SeasonKey }>) {
    const { season } = e.detail;
    if (!SEASON_ORDER.includes(season) || season === this.data.currentSeason) return;
    getApp<FloraAppOption>().setSeason(season);
    this.syncSeason();
    this.view(2)?.syncSeason();
    wx.showToast({ title: '已切换：' + this.data.currentSeasonLabel, icon: 'none' });
  },

  onOpenSettings(e: WechatMiniprogram.CustomEvent<{ isLoggedIn: boolean; maskedPhone: string }>) {
    if (this.data.activeTab !== 2 || this.data.overlayActive) return;
    const { isLoggedIn, maskedPhone } = e.detail;
    this.setData({ settingsOpen: true, isLoggedIn, maskedPhone });
  },
  onOpenLogin() { this.onCloseSettings(); this.profileView()?.onOpenLogin(); },
  onOpenLegal() { this.onCloseSettings(); this.profileView()?.onOpenLegal(); },
  onClearCache() { this.profileView()?.onClearCache(); },
  onLogout() {
    if (!this.data.settingsOpen || !this.data.isLoggedIn) return;
    this.onCloseSettings();
    return this.profileView()?.onLogout();
  },

  onCloseSettings() {
    if (this.data.settingsOpen) this.setData({ settingsOpen: false, maskedPhone: '' });
  },

  openSplash(mode: 'full' | 'short', season: SeasonKey) {
    const s = mode === 'short';
    this.setData({
      splashVisible: true,
      splashPhase: 'enter',
      splashMode: mode,
      splashSeason: season,
      splashKey: this.data.splashKey + 1,
      splashSkipExit: false,
      splashRevealMs: s ? SPLASH_DURATIONS.shortReveal : SPLASH_DURATIONS.fullReveal,
      splashHandoffMs: s ? SPLASH_DURATIONS.shortHandoff : SPLASH_DURATIONS.fullHandoff,
      splashMist: buildSplashMistStyles(season),
    });
  },

  onSplashPhaseChange(
    e: WechatMiniprogram.CustomEvent<{ phase?: SplashPhase; skipExit?: boolean; revealMs?: number; handoffMs?: number }>,
  ) {
    if (!this.data.splashVisible) return;
    const d = e?.detail;
    if (d?.phase === 'exiting') {
      this.setData({ splashPhase: 'exiting', splashSkipExit: Boolean(d.skipExit) });
    } else if (d?.phase === 'reveal') {
      const ms = d.revealMs && d.revealMs > 0 ? d.revealMs : SPLASH_DURATIONS.fullReveal;
      this.setData({ splashPhase: 'reveal', splashRevealMs: ms });
    } else if (d?.phase === 'handoff') {
      const ms = d.handoffMs && d.handoffMs > 0 ? d.handoffMs : SPLASH_DURATIONS.fullHandoff;
      this.setData({ splashPhase: 'handoff', splashHandoffMs: ms });
    }
  },

  closeSplash() {
    if (this.data.splashVisible || this.data.splashPhase !== 'idle' || this.data.splashSkipExit) {
      this.setData({ splashVisible: false, splashPhase: 'idle', splashSkipExit: false });
    }
  },

  onSplashFinish() {
    this.closeSplash();
  },
});
