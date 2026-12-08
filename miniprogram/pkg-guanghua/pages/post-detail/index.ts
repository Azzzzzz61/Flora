import { FEATURES } from '../../../config/features';
import { resolveMediaUrl } from '../../../config/media';
import { getBouquetById } from '../../../services/bouquet';
import { getPostById, togglePostLike } from '../../../services/post';
import { getSpeciesById } from '../../../services/species';
import type { BouquetItem } from '../../../types/bouquet';
import type { FeedPost } from '../../../types/post';

interface LinkedSpeciesTag {
  readonly id: string;
  readonly name: string;
}

Page({
  data: {
    enableUgcPosting: FEATURES.ENABLE_UGC_POSTING,
    post: null as FeedPost | null,
    coverUrl: '',
    authorAvatarUrl: '',
    liked: false,
    likeCount: 0,
    linkedSpecies: [] as LinkedSpeciesTag[],
    linkedBouquet: null as BouquetItem | null,
    linkedBouquetCover: '',
  },

  async onLoad(options: Record<string, string | undefined>) {
    if (!FEATURES.ENABLE_GUANGHUA) {
      wx.switchTab({ url: '/pages/tiaohua/index' });
      return;
    }
    const id = options.id || 'post-lychee-bouquet';
    const post = await getPostById(id);
    if (!post) {
      return;
    }

    const speciesList = await Promise.all(post.linkedSpeciesIds.map((spId) => getSpeciesById(spId)));
    const linkedSpecies: LinkedSpeciesTag[] = speciesList
      .filter((sp): sp is NonNullable<typeof sp> => Boolean(sp))
      .map((sp) => ({ id: sp.id, name: sp.name }));

    const linkedBouquet = post.linkedBouquetId ? await getBouquetById(post.linkedBouquetId) : null;

    this.setData({
      post,
      coverUrl: resolveMediaUrl(post.coverImageKey),
      authorAvatarUrl: resolveMediaUrl(post.author.avatarKey),
      liked: post.likedByMe,
      likeCount: post.likeCount,
      linkedSpecies,
      linkedBouquet,
      linkedBouquetCover: linkedBouquet ? resolveMediaUrl(linkedBouquet.coverImageKey) : '',
    });
  },

  async onToggleLike() {
    if (!this.data.post) {
      return;
    }
    const res = await togglePostLike(this.data.post.id);
    this.setData({
      liked: res.liked,
      likeCount: res.likeCount,
    });
  },

  onOpenSpecies(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) {
      return;
    }
    wx.navigateTo({ url: `/pkg-tiaohua/pages/species-detail/index?id=${encodeURIComponent(id)}` });
  },

  onOpenLinkedBouquet() {
    if (!this.data.linkedBouquet) {
      return;
    }
    wx.navigateTo({
      url: `/pkg-tiaohua/pages/bouquet-detail/index?id=${encodeURIComponent(this.data.linkedBouquet.id)}`,
    });
  },

  onOpenRecipeCard() {
    if (!this.data.linkedBouquet) {
      return;
    }
    wx.navigateTo({
      url: `/pkg-tiaohua/pages/recipe-card/index?bouquetId=${encodeURIComponent(this.data.linkedBouquet.id)}`,
    });
  },
});
