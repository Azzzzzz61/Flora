import { FEATURES } from '../../config/features';
import { GUANGHUA_CHANNELS, MOCK_POSTS, type GuanghuaChannelOption } from '../data/posts';
import type { FeedPost, PostDraft, PostListQuery } from '../../types/post';
import { readStorage, STORAGE_KEYS, writeStorage } from '../../utils/storage';
import { apiRequest, FloraApiError, mockDelay } from '../../services/request';

export function getGuanghuaChannels(): readonly GuanghuaChannelOption[] {
  return GUANGHUA_CHANNELS;
}

function getLikedPostIdSet(): Set<string> {
  const saved = readStorage<string[] | null>(STORAGE_KEYS.LIKED_POST_IDS, null);
  if (saved) {
    return new Set(saved);
  }
  const defaults = MOCK_POSTS.filter((p) => p.likedByMe).map((p) => p.id);
  return new Set(defaults);
}

function hydrateLikeState(post: FeedPost, likedIds: Set<string>): FeedPost {
  const currentlyLiked = likedIds.has(post.id);
  const delta = Number(currentlyLiked) - Number(post.likedByMe);
  return {
    ...post,
    likedByMe: currentlyLiked,
    likeCount: Math.max(0, post.likeCount + delta),
  };
}

export async function listFeedPosts(query: PostListQuery = {}): Promise<FeedPost[]> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<FeedPost[]>({
      path: '/v1/posts',
      data: {
        tab: query.tab || 'recommend',
        channel: query.channel || 'all',
        q: query.keyword || '',
        speciesId: query.speciesId || '',
      },
    });
  }

  const likedIds = getLikedPostIdSet();
  let list = MOCK_POSTS.map((p) => hydrateLikeState(p, likedIds));

  if (query.tab) {
    list = list.filter((p) => p.feedBucket === query.tab);
  }
  if (query.channel && query.channel !== 'all') {
    const ch = query.channel;
    list = list.filter((p) => p.channels.includes(ch));
  }
  if (query.speciesId) {
    const spId = query.speciesId;
    list = list.filter((p) => p.linkedSpeciesIds.includes(spId));
  }
  if (query.keyword && query.keyword.trim()) {
    const kw = query.keyword.trim().toLowerCase();
    list = list.filter(
      (p) =>
        p.title.toLowerCase().includes(kw) ||
        p.content.toLowerCase().includes(kw) ||
        p.hashtags.some((t) => t.toLowerCase().includes(kw)) ||
        p.author.name.toLowerCase().includes(kw)
    );
  }
  return mockDelay(list);
}

export async function getPostById(id: string): Promise<FeedPost | null> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<FeedPost | null>({ path: `/v1/posts/${encodeURIComponent(id)}` });
  }
  const likedIds = getLikedPostIdSet();
  const found = MOCK_POSTS.find((p) => p.id === id);
  return mockDelay(found ? hydrateLikeState(found, likedIds) : null);
}

export async function togglePostLike(postId: string): Promise<{ readonly liked: boolean; readonly likeCount: number }> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<{ readonly liked: boolean; readonly likeCount: number }>({
      path: `/v1/posts/${encodeURIComponent(postId)}/like`,
      method: 'POST',
    });
  }

  const likedIds = getLikedPostIdSet();
  const nextLiked = !likedIds.has(postId);
  if (nextLiked) {
    likedIds.add(postId);
  } else {
    likedIds.delete(postId);
  }
  writeStorage(STORAGE_KEYS.LIKED_POST_IDS, Array.from(likedIds));
  const post = await getPostById(postId);
  return mockDelay({
    liked: nextLiked,
    likeCount: post ? post.likeCount : 0,
  });
}

/**
 * 发布晒花笔记（严格受个人主体合规开关 ENABLE_UGC_POSTING 守卫）
 */
export async function submitPostDraft(draft: PostDraft): Promise<{ readonly postId: string }> {
  if (!FEATURES.ENABLE_UGC_POSTING) {
    throw new FloraApiError(40302, '当前为官方精选图鉴只读模式，暂未开放发布功能');
  }
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<{ readonly postId: string }>({
      path: '/v1/posts',
      method: 'POST',
      data: {
        title: draft.title,
        content: draft.content,
        mediaPaths: draft.mediaPaths,
        channel: draft.channel,
        linkedBouquetId: draft.linkedBouquetId || '',
        locationLabel: draft.locationLabel || '',
      },
    });
  }
  return mockDelay({ postId: `post-local-${Date.now()}` });
}
