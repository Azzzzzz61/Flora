import type { FloraAppOption } from '../../../app';
import { FEATURES } from '../../../config/features';
import { resolveMediaUrl } from '../../../config/media';
import {
  getAiQuickPrompts,
  getInitialAiConversation,
  requestAiFloralAdvice,
} from '../../../services/ai-advisor';
import { getBouquetById } from '../../../services/bouquet';
import type { AiConversationItem, OpenAIChatMessage } from '../../../types/ai';

interface InlineBouquetCard {
  readonly id: string;
  readonly name: string;
  readonly coverUrl: string;
  readonly reason: string;
}

interface ChatMessageView {
  readonly id: string;
  readonly role: 'bot' | 'user';
  readonly text: string;
  readonly cards?: readonly InlineBouquetCard[];
  readonly greetingCard?: string;
}

async function hydrateConversationItem(item: AiConversationItem): Promise<ChatMessageView> {
  if (!item.bouquetIds || item.bouquetIds.length === 0) {
    return {
      id: item.id,
      role: item.role,
      text: item.text,
      greetingCard: item.greetingCard,
    };
  }
  const resolved = await Promise.all(
    item.bouquetIds.map(async (id) => {
      const b = await getBouquetById(id);
      if (!b) {
        return null;
      }
      return {
        id: b.id,
        name: b.name,
        coverUrl: resolveMediaUrl(b.coverImageKey),
        reason: item.bouquetReasons?.[id] || b.aiReason,
      };
    })
  );
  return {
    id: item.id,
    role: item.role,
    text: item.text,
    cards: resolved.filter((x): x is InlineBouquetCard => Boolean(x)),
    greetingCard: item.greetingCard,
  };
}

Page({
  data: {
    messages: [] as ChatMessageView[],
    quickPrompts: getAiQuickPrompts(),
    inputValue: '',
    sending: false,
  },

  async onLoad() {
    const seeds = getInitialAiConversation();
    const hydrated = await Promise.all(seeds.map(hydrateConversationItem));
    this.setData({ messages: hydrated });
  },

  onInputChange(e: WechatMiniprogram.Input) {
    this.setData({ inputValue: e.detail.value });
  },

  onTapQuickPrompt(e: WechatMiniprogram.BaseEvent) {
    const msg = (e.currentTarget.dataset as { msg?: string }).msg;
    if (!msg) {
      return;
    }
    this.sendMessage(msg);
  },

  onSend() {
    const text = this.data.inputValue.trim();
    if (!text) {
      return;
    }
    this.setData({ inputValue: '' });
    this.sendMessage(text);
  },

  async sendMessage(userText: string) {
    if (this.data.sending) {
      return;
    }
    const userMsg: ChatMessageView = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: userText,
    };
    const nextList = [...this.data.messages, userMsg];
    this.setData({ messages: nextList, sending: true });

    try {
      const app = getApp<FloraAppOption>();
      const history: OpenAIChatMessage[] = nextList.map((m) => ({
        role: m.role === 'user' ? 'user' : 'assistant',
        content: m.text,
      }));
      const reply = await requestAiFloralAdvice({
        season: app.globalData.season || FEATURES.DEFAULT_SEASON,
        messages: history,
        maxRecommendations: 2,
      });
      const botView = await hydrateConversationItem({
        id: `b-${Date.now()}`,
        role: 'bot',
        text: reply.replyText,
        bouquetIds: reply.recommendedBouquetIds,
        bouquetReasons: reply.bouquetReasons,
        greetingCard: reply.greetingCard,
      });
      this.setData({
        messages: [...this.data.messages, botView],
        sending: false,
      });
    } catch {
      this.setData({ sending: false });
      wx.showToast({ title: '花艺顾问开小差了，请稍后再试', icon: 'none' });
    }
  },

  onOpenDetail(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) {
      return;
    }
    wx.navigateTo({ url: `/pkg-tiaohua/pages/bouquet-detail/index?id=${encodeURIComponent(id)}` });
  },

  onOpenRecipe(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) {
      return;
    }
    wx.navigateTo({ url: `/pkg-tiaohua/pages/recipe-card/index?bouquetId=${encodeURIComponent(id)}` });
  },

  onCopyGreeting(e: WechatMiniprogram.BaseEvent) {
    const text = (e.currentTarget.dataset as { text?: string }).text;
    if (!text) {
      return;
    }
    wx.setClipboardData({
      data: text,
      success() {
        wx.showToast({ title: '贺卡语已复制', icon: 'none' });
      },
    });
  },
});
