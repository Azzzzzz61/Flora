import type { FloraAppOption } from '../../app';
import { FEATURES, type SeasonKey } from '../../config/features';
import { resolveMediaUrl } from '../../config/media';
import { getSeasonMeta, SEASON_CONFIG, SEASON_ORDER } from '../../config/seasons';
import { getBouquetById } from '../../services/bouquet';
import {
  getUserSession,
  listMyLikes,
  listMyWorks,
  listSavedBouquets,
} from '../../services/user';
import type { OrbPalette } from '../../types/species';
import type { UserProfile } from '../../types/user';

type MeTabKey = 'saved' | 'works' | 'likes';

interface SavedBouquetCardView {
  readonly bouquetId: string;
  readonly shortName: string;
  readonly name: string;
  readonly coverUrl: string;
  readonly orb: OrbPalette;
  readonly hasNote: boolean;
}

interface NoteTileView {
  readonly postId: string;
  readonly title: string;
  readonly coverUrl: string;
  readonly likeCount: number;
}

interface TabBarSyncTarget {
  syncState?: (selectedIndex: number, season?: SeasonKey) => void;
}

Page({
  data: {
    currentSeason: FEATURES.DEFAULT_SEASON as SeasonKey,
    seasonClass: '',
    seasons: SEASON_ORDER.map((k) => ({
      key: k,
      shortLabel: SEASON_CONFIG[k].shortLabel,
    })),
    enableGuanghua: FEATURES.ENABLE_GUANGHUA,
    enableUgcPosting: FEATURES.ENABLE_UGC_POSTING,
    isLoggedIn: true,
    profile: null as UserProfile | null,
    profileAvatarUrl: '',
    activeTab: 'saved' as MeTabKey,
    savedCards: [] as SavedBouquetCardView[],
    works: [] as NoteTileView[],
    likes: [] as NoteTileView[],
  },

  onShow() {
    const app = getApp<FloraAppOption>();
    const season = app.globalData.season || FEATURES.DEFAULT_SEASON;
    const meta = getSeasonMeta(season);
    this.setData({
      currentSeason: season,
      seasonClass: meta.className,
    });
    const tabBar = this.getTabBar?.() as TabBarSyncTarget | undefined;
    tabBar?.syncState?.(1, season);
    this.loadProfileData();
  },

  async loadProfileData() {
    const [session, savedRecords, worksList, likesList] = await Promise.all([
      getUserSession(),
      listSavedBouquets(),
      FEATURES.ENABLE_GUANGHUA ? listMyWorks() : [],
      FEATURES.ENABLE_GUANGHUA ? listMyLikes() : [],
    ]);

    const resolvedSaved = await Promise.all(
      savedRecords.map(async (rec) => {
        const bouquet = await getBouquetById(rec.bouquetId);
        if (!bouquet) {
          return null;
        }
        return {
          bouquetId: bouquet.id,
          shortName: bouquet.shortName,
          name: bouquet.name,
          coverUrl: resolveMediaUrl(bouquet.coverImageKey),
          orb: bouquet.orb,
          hasNote: Boolean(rec.customNote.trim()),
        };
      })
    );

    const savedCards = resolvedSaved.filter((x): x is SavedBouquetCardView => Boolean(x));

    this.setData({
      isLoggedIn: session.isLoggedIn,
      profile: session.profile,
      profileAvatarUrl: session.profile ? resolveMediaUrl(session.profile.avatarKey) : '',
      savedCards,
      works: worksList.map((w) => ({
        postId: w.postId,
        title: w.title,
        coverUrl: resolveMediaUrl(w.coverImageKey),
        likeCount: w.likeCount,
      })),
      likes: likesList.map((l) => ({
        postId: l.postId,
        title: l.title,
        coverUrl: resolveMediaUrl(l.coverImageKey),
        likeCount: l.likeCount,
      })),
    });
  },

  onSwitchSeason(e: WechatMiniprogram.BaseEvent) {
    const season = (e.currentTarget.dataset as { season?: SeasonKey }).season;
    if (!season || season === this.data.currentSeason) {
      return;
    }
    const app = getApp<FloraAppOption>();
    app.setSeason(season);
    const meta = getSeasonMeta(season);
    this.setData({
      currentSeason: season,
      seasonClass: meta.className,
    });
    const tabBar = this.getTabBar?.() as TabBarSyncTarget | undefined;
    tabBar?.syncState?.(1, season);
    wx.showToast({ title: `已切换：${meta.label}`, icon: 'none' });
  },

  onSelectTab(e: WechatMiniprogram.BaseEvent) {
    const tab = (e.currentTarget.dataset as { tab?: MeTabKey }).tab;
    if (!tab || tab === this.data.activeTab) {
      return;
    }
    this.setData({ activeTab: tab });
  },

  onOpenRecipeCard(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) {
      return;
    }
    wx.navigateTo({
      url: `/pkg-tiaohua/pages/recipe-card/index?source=saved&bouquetId=${encodeURIComponent(id)}`,
    });
  },

  onOpenProfileEdit(e: WechatMiniprogram.BaseEvent) {
    const mode = (e.currentTarget.dataset as { mode?: string }).mode || 'share';
    wx.navigateTo({ url: `/pkg-wode/pages/profile-edit/index?mode=${mode}` });
  },

  onOpenLogin() {
    wx.navigateTo({ url: '/pkg-wode/pages/login/index' });
  },

  onOpenLoginOrSettings() {
    wx.navigateTo({ url: '/pkg-wode/pages/login/index' });
  },

  onOpenPost(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) {
      return;
    }
    wx.navigateTo({ url: `/pkg-guanghua/pages/post-detail/index?id=${encodeURIComponent(id)}` });
  },

  onGoTiaohua() {
    wx.switchTab({ url: '/pages/tiaohua/index' });
  },

  onGoGuanghua() {
    wx.switchTab({ url: '/pages/guanghua/index' });
  },
});
