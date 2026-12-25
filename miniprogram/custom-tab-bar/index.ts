import { FEATURES, type SeasonKey } from '../config/features';
import { getDockHeroIcon, getDockOutlineIcon, type DockTabKey } from '../config/media';
import { getSeasonMeta } from '../config/seasons';
import type { FloraAppOption } from '../app';

interface DockTabItem {
  readonly key: DockTabKey;
  readonly label: string;
  readonly outlineIcon: string;
  readonly heroIcon: string;
}

const DOCK_UNIT = 92; // (284 - 4 * 2) / 3

const TAB_DEFS: readonly { readonly key: DockTabKey; readonly label: string; readonly pagePath: string }[] = [
  { key: 'botany', label: '花鉴', pagePath: '/pages/huajian/index' },
  { key: 'bloom', label: '挑花', pagePath: '/pages/tiaohua/index' },
  { key: 'me', label: '我的', pagePath: '/pages/wode/index' },
];

function buildTabs(season: SeasonKey): DockTabItem[] {
  return TAB_DEFS.map((t) => ({
    key: t.key,
    label: t.label,
    outlineIcon: getDockOutlineIcon(t.key),
    heroIcon: getDockHeroIcon(season, t.key),
  }));
}

// switchTab displays a different dock instance. Replay click travel on the arriving page.
let arrival: { from: number; to: number } | undefined;

Component({
  data: {
    selected: 1,
    revision: 0,
    switching: false,
    covered: false,
    hidden: false,
    revealMs: 0,
    snap: false,
    arrival: false,
    arrivalOffset: 0,
    season: FEATURES.DEFAULT_SEASON as SeasonKey,
    seasonClass: '',
    tabs: buildTabs(FEATURES.DEFAULT_SEASON),
  },

  lifetimes: {
    attached() {
      const app = getApp<FloraAppOption>();
      const season = app?.globalData?.season || FEATURES.DEFAULT_SEASON;
      const pages = getCurrentPages();
      const currentPage = pages[pages.length - 1] as
        | { route?: string; data?: { splashVisible?: boolean; splashPhase?: string } }
        | undefined;
      const path = '/' + currentPage?.route;
      const index = TAB_DEFS.findIndex((tab) => tab.pagePath === path);
      this.syncState(index >= 0 ? index : this.data.selected, season);
      const phase = currentPage?.data?.splashPhase;
      if (phase === 'enter' || phase === 'exiting' || (!phase && currentPage?.data?.splashVisible)) {
        this.setHidden(true);
      }
    },
  },

  methods: {
    setCovered(covered: boolean) {
      this.setData({ covered, arrival: false });
    },

    setHidden(hidden: boolean, durationMs = 0) {
      const revealMs = !hidden && durationMs > 0 ? durationMs : 0;
      if (this.data.hidden === hidden && this.data.revealMs === revealMs) return;
      this.setData({ hidden, revealMs, arrival: false });
    },

    syncState(selectedIndex: number, season?: SeasonKey) {
      const nextSeason = season || this.data.season;
      const selected = Math.max(0, Math.min(TAB_DEFS.length - 1, selectedIndex));
      const entering = arrival && arrival.to === selected ? arrival : undefined;
      if (entering) arrival = undefined;
      this.setData({
        selected,
        snap: false,
        revision: this.data.revision + 1,
        // attached and page onShow can both synchronize the same arrival.
        arrival: !!entering || (this.data.arrival && selected === this.data.selected),
        arrivalOffset: entering ? (entering.from - selected) * DOCK_UNIT : this.data.arrivalOffset,
        season: nextSeason,
        seasonClass: getSeasonMeta(nextSeason).className,
        tabs: buildTabs(nextSeason),
      });
    },

    onTabTap({ index }: { index: number }) {
      this.navigate(index, true);
    },

    onDragCommit({ index }: { index: number }) {
      this.navigate(index, false);
    },

    navigate(index: number, animateClick: boolean) {
      const tab = TAB_DEFS[index];
      const previous = this.data.selected;
      if (!tab || this.data.switching || this.data.covered || this.data.hidden) return;
      this.setData({ selected: index, revision: this.data.revision + 1, arrival: false, snap: true });
      if (index === previous) return;
      arrival = animateClick ? { from: previous, to: index } : undefined;
      this.setData({ switching: true });
      wx.switchTab({
        url: tab.pagePath,
        fail: () => {
          arrival = undefined;
          this.syncState(previous);
        },
        complete: () => this.setData({ switching: false }),
      });
    },
  },
});
