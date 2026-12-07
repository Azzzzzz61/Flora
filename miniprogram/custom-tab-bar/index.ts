import { FEATURES, type SeasonKey } from '../config/features';
import { getDockHeroIcon, getDockOutlineIcon, type DockTabKey } from '../config/media';
import { getSeasonMeta } from '../config/seasons';
import type { FloraAppOption } from '../app';

interface DockTabItem {
  readonly key: DockTabKey;
  readonly label: string;
  readonly pagePath: string;
  readonly outlineIcon: string;
  readonly heroIcon: string;
}

const DOCK_PAD = 4;
const DOCK_UNIT = 96; // (296 - 4 * 2) / 3

const TAB_DEFS: readonly { readonly key: DockTabKey; readonly label: string; readonly pagePath: string }[] = [
  { key: 'bloom', label: '逛花', pagePath: '/pages/guanghua/index' },
  { key: 'palette', label: '挑花', pagePath: '/pages/tiaohua/index' },
  { key: 'me', label: '我的', pagePath: '/pages/wode/index' },
];

function buildTabs(season: SeasonKey): DockTabItem[] {
  return TAB_DEFS.map((t) => ({
    key: t.key,
    label: t.label,
    pagePath: t.pagePath,
    outlineIcon: getDockOutlineIcon(t.key),
    heroIcon: getDockHeroIcon(season, t.key),
  }));
}

Component({
  data: {
    selected: 0,
    sliderX: DOCK_PAD,
    season: FEATURES.DEFAULT_SEASON as SeasonKey,
    seasonClass: '',
    tabs: buildTabs(FEATURES.DEFAULT_SEASON),
  },

  lifetimes: {
    attached() {
      const app = getApp<FloraAppOption>();
      const season = app?.globalData?.season || FEATURES.DEFAULT_SEASON;
      this.syncState(this.data.selected, season);
    },
  },

  methods: {
    /**
     * 供三个主 Tab 页在 onShow 时调用，保证滑块、激活态与四季图标严格同步
     * （后续 M1-01 在此基础上接入 dock.wxs 60fps 跟手拖拽）
     */
    syncState(selectedIndex: number, season?: SeasonKey) {
      const nextSeason = season || this.data.season || FEATURES.DEFAULT_SEASON;
      const clamped = Math.max(0, Math.min(TAB_DEFS.length - 1, selectedIndex));
      const meta = getSeasonMeta(nextSeason);
      this.setData({
        selected: clamped,
        sliderX: DOCK_PAD + clamped * DOCK_UNIT,
        season: nextSeason,
        seasonClass: meta.className,
        tabs: buildTabs(nextSeason),
      });
    },

    onTabTap(e: WechatMiniprogram.BaseEvent) {
      const dataset = e.currentTarget.dataset as { index?: number; path?: string };
      const index = Number(dataset.index ?? 0);
      const path = dataset.path || TAB_DEFS[index]?.pagePath;
      if (!path) {
        return;
      }
      if (index !== this.data.selected) {
        this.setData({
          selected: index,
          sliderX: DOCK_PAD + index * DOCK_UNIT,
        });
      }
      wx.switchTab({ url: path });
    },
  },
});
