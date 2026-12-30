import { ERROR_CODES, FloraApiError } from '../../../services/request';
import { goToTab } from '../../../utils/tab-shell';
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CONTACT_MAX,
  FEEDBACK_CONTENT_MAX,
  readFeedbackDraft,
  saveFeedbackDraft,
  submitUserFeedback,
  type FeedbackCategory,
} from '../../services/feedback';

const RAW_SDK_ERR_RE = /:fail\b|\berr(?:Code|Msg|no)\b|TypeError|ReferenceError|SyntaxError|ENOTFOUND|ETIMEDOUT|\bcloud\.|\bwx\./i;

function formatSubmitError(error: unknown): string {
  if (error instanceof FloraApiError) {
    if (error.code === ERROR_CODES.RATE_LIMITED) {
      return '提交太频繁啦，请 1 小时后再试';
    }
    const msg = error.message.trim();
    if (msg && /[\u4e00-\u9fa5]/.test(msg) && !RAW_SDK_ERR_RE.test(msg)) {
      return msg;
    }
    if (error.code === ERROR_CODES.BAD_REQUEST) {
      return '请检查输入内容后再试';
    }
    if (error.code === ERROR_CODES.NETWORK_ERROR) {
      return '网络不太顺畅，草稿已保留，请稍后重试';
    }
  }
  return '发送失败，草稿已保留，请稍后重试';
}

Page({
  _draftTimer: 0 as number,

  data: {
    categories: FEEDBACK_CATEGORIES,
    contentMax: FEEDBACK_CONTENT_MAX,
    contactMax: FEEDBACK_CONTACT_MAX,
    scrolled: false,
    kbOpen: false,
    focusedField: '',
    category: '' as FeedbackCategory | '',
    content: '',
    contact: '',
    contentLength: 0,
    canSubmit: false,
    contentError: '',
    submitting: false,
    submitted: false,
    submittedMode: '' as '' | 'mock' | 'cloud',
  },

  onLoad() {
    const draft = readFeedbackDraft();
    const contentLength = draft.content.length;
    this.setData({
      category: draft.category,
      content: draft.content,
      contact: draft.contact,
      contentLength,
      canSubmit: draft.content.trim().length > 0,
    });
  },

  onHide() {
    this.flushDraft();
  },

  onUnload() {
    this.flushDraft();
  },

  onPageScroll(e: WechatMiniprogram.Page.IPageScrollOption) {
    const scrolled = e.scrollTop > 8;
    if (scrolled !== this.data.scrolled) {
      this.setData({ scrolled });
    }
  },

  scheduleDraftSave() {
    if (this.data.submitted) return;
    if (this._draftTimer) clearTimeout(this._draftTimer);
    this._draftTimer = setTimeout(() => {
      this._draftTimer = 0;
      saveFeedbackDraft({
        category: this.data.category,
        content: this.data.content,
        contact: this.data.contact,
      });
    }, 280) as unknown as number;
  },

  flushDraft() {
    if (this._draftTimer) {
      clearTimeout(this._draftTimer);
      this._draftTimer = 0;
    }
    if (!this.data.submitted) {
      saveFeedbackDraft({
        category: this.data.category,
        content: this.data.content,
        contact: this.data.contact,
      });
    }
  },

  onToggleCategory(e: WechatMiniprogram.BaseEvent) {
    if (this.data.submitting) return;
    const key = (e.currentTarget.dataset as { category?: FeedbackCategory }).category;
    if (!key) return;
    const next = this.data.category === key ? '' : key;
    this.setData({ category: next });
    this.scheduleDraftSave();
  },

  onFieldFocus(e: WechatMiniprogram.BaseEvent) {
    const field = (e.currentTarget.dataset as { field?: string }).field || '';
    this.setData({ focusedField: field, kbOpen: true });
  },

  onFieldBlur() {
    this.setData({ focusedField: '', kbOpen: false });
  },

  onContentInput(e: WechatMiniprogram.Input) {
    const content = (e.detail.value || '').slice(0, FEEDBACK_CONTENT_MAX);
    this.setData({
      content,
      contentLength: content.length,
      canSubmit: content.trim().length > 0,
      contentError: '',
    });
    this.scheduleDraftSave();
  },

  onContactInput(e: WechatMiniprogram.Input) {
    const contact = (e.detail.value || '').slice(0, FEEDBACK_CONTACT_MAX);
    this.setData({ contact });
    this.scheduleDraftSave();
  },

  async onSubmit() {
    if (this.data.submitting || this.data.submitted) return;
    const trimmed = this.data.content.trim();
    if (!trimmed) {
      this.setData({ contentError: '请先写下你的想法或建议', canSubmit: false });
      return;
    }

    this.setData({ submitting: true, contentError: '', kbOpen: false, focusedField: '' });
    try {
      const result = await submitUserFeedback({
        category: this.data.category,
        content: this.data.content,
        contact: this.data.contact,
      });
      if (this._draftTimer) {
        clearTimeout(this._draftTimer);
        this._draftTimer = 0;
      }
      this.setData({
        submitting: false,
        submitted: true,
        submittedMode: result.mode,
      });
    } catch (error) {
      saveFeedbackDraft({
        category: this.data.category,
        content: this.data.content,
        contact: this.data.contact,
      });
      const message = formatSubmitError(error);
      this.setData({ submitting: false });
      wx.showToast({ title: message, icon: 'none', duration: 2800 });
    }
  },

  onBack() {
    wx.navigateBack({
      fail: () => goToTab(2),
    });
  },
});
