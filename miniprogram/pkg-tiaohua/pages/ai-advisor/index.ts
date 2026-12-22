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

import { getSeasonMeta } from '../../../config/seasons';
import type { BouquetItem } from '../../../types/bouquet';

interface InlineBouquetCard extends Pick<BouquetItem, 'id' | 'shortName' | 'badgeText' | 'badgeTone'> {
  readonly coverUrl: string;
  readonly reason: string;
}

interface ChatMessageView {
  readonly id: string;
  readonly role: 'bot' | 'user';
  readonly text: string;
  readonly cards?: readonly InlineBouquetCard[];
  readonly greetingCard?: string;
  readonly reuseCards?: readonly InlineBouquetCard[];
}

const WRITE_GREETING_MESSAGE = '帮我写一句温柔克制的手写贺卡语';
const allQuickPrompts = getAiQuickPrompts();
const greetingPrompt = allQuickPrompts.find(prompt => prompt.id === 'card');
const quickPrompts = allQuickPrompts.filter(prompt => prompt.id !== 'card'
  && prompt.label !== '写一句贺卡'
  && prompt.label !== '换一句贺卡'
  && prompt.userMessage !== WRITE_GREETING_MESSAGE);

function hasGreetingIn(messages: readonly ChatMessageView[]): boolean {
  return messages.some(m => Boolean(m.greetingCard));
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
        shortName: b.shortName,
        badgeText: b.badgeText,
        badgeTone: b.badgeTone,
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
    quickPrompts,
    rewrite: greetingPrompt?.userMessage || '',
    writeGreetingMessage: WRITE_GREETING_MESSAGE,
    hasGreeting: false,
    inputValue: '',
    sending: false,
    ready: false,
    loadFailed: false,
    seasonClass: '',
    anchor: '',
    failedId: '',
    copied: {} as Record<string, boolean>,
    chatScrolled: false,
    kbHeight: 0,
    inputFocused: false,
  },

  disposed: false,
  messageIndex: 0,
  copyTimers: undefined as Map<string, ReturnType<typeof setTimeout>> | undefined,

  onLoad() {
    this.copyTimers = new Map();
    this.syncSeason();
    this.loadConversation();
  },

  onShow() {
    this.syncSeason();
  },

  syncSeason() {
    const season = getApp<FloraAppOption>().globalData.season || FEATURES.DEFAULT_SEASON;
    this.setData({ seasonClass: getSeasonMeta(season).className });
  },

  onChatScroll(e: WechatMiniprogram.ScrollViewScroll) {
    const chatScrolled = e.detail.scrollTop > 8;
    if (chatScrolled !== this.data.chatScrolled) this.setData({ chatScrolled });
  },

  async loadConversation() {
    if (this.data.sending) return;
    this.setData({ sending: true, loadFailed: false });
    try {
      const messages = await Promise.all(getInitialAiConversation().map(hydrateConversationItem));
      if (!this.disposed) this.setData({ messages, hasGreeting: hasGreetingIn(messages), ready: true, sending: false });
    } catch {
      if (!this.disposed) this.setData({ loadFailed: true, sending: false });
    }
  },

  onUnload() {
    this.disposed = true;
    this.copyTimers?.forEach(timer => clearTimeout(timer));
    this.copyTimers?.clear();
  },

  scrollToLatest() {
    if (this.disposed) return;
    this.setData({ anchor: this.data.anchor === 'chat-end-a' ? 'chat-end-b' : 'chat-end-a' });
  },

  onInputChange(e: WechatMiniprogram.Input) {
    this.setData({ inputValue: e.detail.value });
  },

  onInputFocus() {
    if (!this.data.inputFocused) this.setData({ inputFocused: true });
  },

  onInputBlur() {
    if (this.data.inputFocused || this.data.kbHeight !== 0) {
      this.setData({ inputFocused: false, kbHeight: 0 });
    }
  },

  onKeyboardHeightChange(e: WechatMiniprogram.CustomEvent<{ height?: number }>) {
    const height = Math.max(0, Number(e.detail?.height) || 0);
    if (height !== this.data.kbHeight) {
      this.setData({ kbHeight: height }, () => {
        if (height > 0) this.scrollToLatest();
      });
    }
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
    if (!text || this.data.sending || !this.data.ready) {
      return;
    }
    this.setData({ inputValue: '' });
    this.sendMessage(text);
  },

  sendMessage(userText: string) {
    if (this.data.sending || !this.data.ready) {
      return;
    }
    const userMsg: ChatMessageView = {
      id: `u-${++this.messageIndex}`,
      role: 'user',
      text: userText,
    };
    const nextList = [...this.data.messages, userMsg];
    this.requestReply(nextList);
  },

  onRetry() {
    if (!this.data.failedId || this.data.sending) return;
    this.requestReply(this.data.messages);
  },

  async requestReply(nextList: ChatMessageView[]) {
    this.setData({ messages: nextList, hasGreeting: hasGreetingIn(nextList), sending: true, failedId: '' }, () => this.scrollToLatest());

    try {
      const app = getApp<FloraAppOption>();
      const history: OpenAIChatMessage[] = nextList.map((m) => ({
        role: m.role === 'user' ? 'user' : 'assistant',
        content: [m.text, ...(m.cards || []).map(card => card.shortName), m.greetingCard]
          .filter(Boolean).join('\n'),
      }));
      const reply = await requestAiFloralAdvice({
        season: app.globalData.season || FEATURES.DEFAULT_SEASON,
        messages: history,
        maxRecommendations: 2,
      });
      const botView = await hydrateConversationItem({
        id: `b-${++this.messageIndex}`,
        role: 'bot',
        text: reply.replyText,
        bouquetIds: reply.recommendedBouquetIds,
        bouquetReasons: reply.bouquetReasons,
        greetingCard: reply.greetingCard,
      });
      if (this.disposed) return;
      // 单独改写贺卡时仍可带着新文案打开上一轮的推荐。
      const lastPicks = nextList.slice().reverse().find(turn => turn.cards?.length);
      const response = botView.greetingCard && !botView.cards?.length && lastPicks
        ? { ...botView, reuseCards: lastPicks.cards } : botView;
      const nextMessages = [...this.data.messages, response];
      this.setData({
        messages: nextMessages,
        hasGreeting: hasGreetingIn(nextMessages),
        sending: false,
      }, () => this.scrollToLatest());
    } catch {
      if (!this.disposed) this.setData({ sending: false, failedId: nextList[nextList.length - 1].id }, () => this.scrollToLatest());
    }
  },

  onPickCard(e: WechatMiniprogram.BaseEvent) {
    const { id, message, action } = e.currentTarget.dataset;
    const turn = this.data.messages.find(item => item.id === message);
    if (!id || !turn) return;
    const target = action === 'recipe' ? 'recipe-card/index?bouquetId=' : 'bouquet-detail/index?id=';
    const greeting = turn.greetingCard ? '&greeting=' + encodeURIComponent(turn.greetingCard) : '';
    wx.navigateTo({ url: '/pkg-tiaohua/pages/' + target + encodeURIComponent(id) + greeting });
  },

  onCopyGreeting(e: WechatMiniprogram.BaseEvent) {
    const { id } = e.currentTarget.dataset;
    const text = this.data.messages.find(message => message.id === id)?.greetingCard;
    if (!text) return;
    wx.setClipboardData({
      data: text,
      success: () => {
        if (this.disposed) return;
        const previous = this.copyTimers?.get(id);
        if (previous !== undefined) clearTimeout(previous);
        this.setData({ copied: { ...this.data.copied, [id]: true } });
        this.copyTimers?.set(id, setTimeout(() => {
          this.copyTimers?.delete(id);
          if (this.disposed) return;
          this.setData({ copied: { ...this.data.copied, [id]: false } });
        }, 2400));
      },
      fail: () => wx.showToast({ title: '复制未完成，请再点一次', icon: 'none' }),
    });
  },
});
