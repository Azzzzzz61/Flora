import { FEATURES } from '../../config/features';
import { isPersonalizationEnabled } from '../../services/rec-bridge';
import { callFlora, ERROR_CODES, FloraApiError, mockDelay } from '../../services/request';
import { readStorage, removeStorage, writeStorage } from '../../utils/storage';

export type FeedbackCategory = 'feature' | 'flower' | 'bug' | 'other';

export interface FeedbackCategoryOption {
  readonly key: FeedbackCategory;
  readonly label: string;
}

export const FEEDBACK_CATEGORIES: readonly FeedbackCategoryOption[] = [
  { key: 'feature', label: '想要新功能' },
  { key: 'flower', label: '找花建议' },
  { key: 'bug', label: '体验问题' },
  { key: 'other', label: '其他' },
];

export const FEEDBACK_DRAFT_KEY = 'flora_feedback_draft_v1';
export const FEEDBACK_CONTENT_MAX = 500;
export const FEEDBACK_CONTACT_MAX = 64;

export interface FeedbackDraft {
  readonly category: FeedbackCategory | '';
  readonly content: string;
  readonly contact: string;
}

export interface FeedbackClientMeta {
  readonly appVersion?: string;
  readonly envVersion?: string;
  readonly sdkVersion?: string;
  readonly wechatVersion?: string;
  readonly platform?: string;
  readonly brand?: string;
  readonly model?: string;
  readonly system?: string;
  readonly recEnabled: boolean;
}

export interface FeedbackSubmitInput {
  readonly category?: FeedbackCategory | '';
  readonly content: string;
  readonly contact?: string;
}

export interface FeedbackSubmitResult {
  readonly id: string;
  readonly status: 'unread';
  readonly createdAt: string;
  readonly mode: 'mock' | 'cloud';
}

const VALID_CATEGORIES = new Set<string>(['feature', 'flower', 'bug', 'other']);

function sanitizeSingleLine(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .trim()
    .slice(0, maxLen);
}

function sanitizeMetaText(raw: unknown): string | undefined {
  const cleaned = sanitizeSingleLine(raw, 48).replace(/[<>]/g, '').trim();
  return cleaned || undefined;
}

export function collectFeedbackClientMeta(): FeedbackClientMeta {
  let appVersion: string | undefined;
  let envVersion: string | undefined;
  let sdkVersion: string | undefined;
  let wechatVersion: string | undefined;
  let platform: string | undefined;
  let brand: string | undefined;
  let model: string | undefined;
  let system: string | undefined;

  if (typeof wx !== 'undefined') {
    const wxApi = wx as typeof wx & {
      getAccountInfoSync?: () => { miniProgram?: { version?: string; envVersion?: string } };
      getAppBaseInfo?: () => { SDKVersion?: string; version?: string };
      getDeviceInfo?: () => { platform?: string; brand?: string; model?: string; system?: string };
    };
    try {
      const account = typeof wxApi.getAccountInfoSync === 'function' ? wxApi.getAccountInfoSync() : null;
      appVersion = sanitizeMetaText(account?.miniProgram?.version);
      envVersion = sanitizeMetaText(account?.miniProgram?.envVersion);
    } catch {
      // ignore runtime unavailability
    }
    try {
      const base = typeof wxApi.getAppBaseInfo === 'function' ? wxApi.getAppBaseInfo() : null;
      sdkVersion = sanitizeMetaText(base?.SDKVersion);
      wechatVersion = sanitizeMetaText(base?.version);
    } catch {
      // ignore runtime unavailability
    }
    try {
      const device = typeof wxApi.getDeviceInfo === 'function' ? wxApi.getDeviceInfo() : null;
      platform = sanitizeMetaText(device?.platform);
      brand = sanitizeMetaText(device?.brand);
      model = sanitizeMetaText(device?.model);
      system = sanitizeMetaText(device?.system);
    } catch {
      // ignore runtime unavailability
    }
  }

  const meta: Record<string, string | boolean> = {
    recEnabled: isPersonalizationEnabled(),
  };
  if (appVersion) meta.appVersion = appVersion;
  if (envVersion) meta.envVersion = envVersion;
  if (sdkVersion) meta.sdkVersion = sdkVersion;
  if (wechatVersion) meta.wechatVersion = wechatVersion;
  if (platform) meta.platform = platform;
  if (brand) meta.brand = brand;
  if (model) meta.model = model;
  if (system) meta.system = system;

  return meta as unknown as FeedbackClientMeta;
}

export function readFeedbackDraft(): FeedbackDraft {
  const raw = readStorage<Partial<FeedbackDraft> | null>(FEEDBACK_DRAFT_KEY, null);
  if (!raw || typeof raw !== 'object') {
    return { category: '', content: '', contact: '' };
  }
  const category = typeof raw.category === 'string' && VALID_CATEGORIES.has(raw.category)
    ? (raw.category as FeedbackCategory)
    : '';
  const content = typeof raw.content === 'string' ? raw.content.slice(0, FEEDBACK_CONTENT_MAX) : '';
  const contact = typeof raw.contact === 'string' ? raw.contact.slice(0, FEEDBACK_CONTACT_MAX) : '';
  return { category, content, contact };
}

export function saveFeedbackDraft(draft: FeedbackDraft): void {
  const category = draft.category && VALID_CATEGORIES.has(draft.category) ? draft.category : '';
  const content = typeof draft.content === 'string' ? draft.content.slice(0, FEEDBACK_CONTENT_MAX) : '';
  const contact = typeof draft.contact === 'string' ? draft.contact.slice(0, FEEDBACK_CONTACT_MAX) : '';
  if (!category && !content && !contact) {
    clearFeedbackDraft();
    return;
  }
  writeStorage(FEEDBACK_DRAFT_KEY, { category, content, contact });
}

export function clearFeedbackDraft(): void {
  removeStorage(FEEDBACK_DRAFT_KEY);
}

export async function submitUserFeedback(input: FeedbackSubmitInput): Promise<FeedbackSubmitResult> {
  const content = sanitizeSingleLine(input.content, FEEDBACK_CONTENT_MAX);
  if (!content) {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '请先写下你的想法或建议');
  }
  const contact = sanitizeSingleLine(input.contact || '', FEEDBACK_CONTACT_MAX);
  const category: FeedbackCategory = input.category && VALID_CATEGORIES.has(input.category)
    ? input.category
    : 'other';
  const clientMeta = collectFeedbackClientMeta();

  if (FEATURES.USE_MOCK_DATA) {
    const res = await mockDelay<FeedbackSubmitResult>({
      id: `mock_fb_${Date.now()}`,
      status: 'unread',
      createdAt: new Date().toISOString(),
      mode: 'mock',
    });
    clearFeedbackDraft();
    return res;
  }

  const res = await callFlora<{
    readonly id: string;
    readonly status: 'unread';
    readonly createdAt: string;
  }>(
    'flora-user',
    'user.feedback.submit',
    {
      category,
      content,
      contact,
      clientMeta,
    },
    { maxRetries: 0 },
  );
  clearFeedbackDraft();
  return {
    id: res.id,
    status: res.status || 'unread',
    createdAt: res.createdAt,
    mode: 'cloud',
  };
}
