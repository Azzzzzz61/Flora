import { FEATURES, type SeasonKey } from '../../config/features';
import { getDockHeroIcon, getDockOutlineIcon, type DockTabKey } from '../../config/media';
import { getSeasonMeta } from '../../config/seasons';

interface DockTabItem {
  readonly key: DockTabKey;
  readonly label: string;
  readonly outlineIcon: string;
  readonly heroIcon: string;
}

const TAB_DEFS: readonly { readonly key: DockTabKey; readonly label: string }[] = [
  { key: 'botany', label: '花鉴' },
  { key: 'bloom', label: '挑花' },
  { key: 'me', label: '我的' },
];

function buildTabs(season: SeasonKey): DockTabItem[] {
  return TAB_DEFS.map((t) => ({
    key: t.key,
    label: t.label,
    outlineIcon: getDockOutlineIcon(t.key),
    heroIcon: getDockHeroIcon(season, t.key),
  }));
}

Component({
  properties: {
    selected: { type: Number, value: 1 },
    season: { type: String, value: FEATURES.DEFAULT_SEASON },
    covered: Boolean,
    concealed: Boolean,
    revealMs: Number,
  },
  data: {
    seasonClass: '',
    tabs: buildTabs(FEATURES.DEFAULT_SEASON),
  },
  observers: {
    season(season: SeasonKey) {
      this.setData({ seasonClass: getSeasonMeta(season).className, tabs: buildTabs(season) });
    },
  },
  methods: {
    onTabTap({ index }: { index: number }) {
      if (!TAB_DEFS[index] || this.data.covered || this.data.concealed) return;
      try {
        wx.vibrateShort({ type: 'light' });
      } catch {
        // 忽略不支持轻触感反馈的环境
      }
      this.triggerEvent(index === this.data.selected ? 'scrolltop' : 'select', { index });
    },
    onDragCommit({ index }: { index: number }) {
      if (index !== this.data.selected) this.onTabTap({ index });
    },
  },
});
