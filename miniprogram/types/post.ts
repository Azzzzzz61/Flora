/**
 * 领域模型 3：逛花花植美学与养护内容流（MECE 六大频道）
 * 对照：prototypes/guanghua.html（S01–S05）
 *
 * 合规说明：
 * - v1.0 个人主体（ENABLE_UGC_POSTING = false）下仅作官方精选只读流与单花/配方卡桥接；
 * - 升级企业/个体户主体开启后复用同一套 FeedPost / PostComment / PostDraft 类型。
 */

export type GuanghuaTopTab = 'follow' | 'recommend';

/** MECE 六大频道分类（严禁恢复「同城」） */
export type GuanghuaChannel =
  | 'all'
  | 'life'
  | 'vase'
  | 'plant'
  | 'care'
  | 'gift';

export type PublishableChannel = Exclude<GuanghuaChannel, 'all'>;

export type PostMediaRatio = '3:4' | '4:5' | '1:1';

export interface PostAuthor {
  readonly id: string;
  readonly name: string;
  readonly avatarKey: string;
  readonly bio: string;
  readonly city: string;
  readonly isOfficialCurator?: boolean;
  readonly following?: boolean;
}

export interface PostComment {
  readonly id: string;
  readonly authorName: string;
  readonly authorInitial: string;
  readonly content: string;
  readonly timeText: string;
  readonly city: string;
  readonly likeCount: number;
}

export interface FeedPost {
  readonly id: string;
  readonly feedBucket: GuanghuaTopTab;
  readonly channels: readonly PublishableChannel[];
  readonly title: string;
  readonly content: string;
  readonly coverImageKey: string;
  readonly galleryImageKeys: readonly string[];
  readonly mediaRatio: PostMediaRatio;
  readonly isVideo: boolean;
  readonly author: PostAuthor;
  readonly likeCount: number;
  readonly commentCount: number;
  readonly likedByMe: boolean;
  readonly publishedAtText: string;
  readonly locationLabel: string;
  readonly hashtags: readonly string[];
  /** 逛花 → 挑花：内嵌轻量单花百科联动标签 */
  readonly linkedSpeciesIds: readonly string[];
  /** 逛花 → 挑花：同款花束爆炸拆解与微信定制配方卡桥接 */
  readonly linkedBouquetId?: string;
  readonly comments: readonly PostComment[];
}

export interface PostListQuery {
  readonly tab?: GuanghuaTopTab;
  readonly channel?: GuanghuaChannel;
  readonly keyword?: string;
  readonly speciesId?: string;
}

/** UGC 开启后的发布草稿数据结构 */
export interface PostDraft {
  readonly title: string;
  readonly content: string;
  readonly mediaPaths: readonly string[];
  readonly channel: PublishableChannel;
  readonly linkedBouquetId?: string;
  readonly locationLabel?: string;
}
