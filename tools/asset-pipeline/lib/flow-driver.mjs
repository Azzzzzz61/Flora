import fs from 'node:fs';
import path from 'node:path';
import { sleepSync } from './orca.mjs';
import { STUDIO_BACKDROP_HEX, SPECIMEN_BACKDROP_HEX, sha256File } from './img-check.mjs';

/**
 * Exact Google Flow exit code contract (shared by run-2k and run-1k).
 */
export const EXIT_CODES = Object.freeze({
  OK: 0,
  QUOTA_EXCEEDED: 42,
  AUTH_EXPIRED: 43,
  DOM_MISMATCH: 44,
  CAPTCHA: 45,
  CONSECUTIVE_FAILS: 46,
});

/**
 * Minimum safe viewport for Google Flow composer & asset picker controls
 * (prevents narrow-viewport settings-summary wrapping from occluding add-asset button).
 */
export const MIN_FLOW_VIEWPORT = Object.freeze({
  width: 1280,
  height: 900,
});

/**
 * Bilingual (Chinese + English) aria-label & new Flow DOM fallbacks for Google Flow controls.
 */
export const FLOW_SELECTORS = Object.freeze({
  settingsTrigger: [
    'button[aria-label="设置触发器"]',
    'button[aria-label="Settings trigger"]',
    'button[aria-label="Generation settings"]',
    'button[aria-label="Settings"]',
  ],
  addAssetButton: [
    'button[aria-label="在提示框中添加素材"]',
    'button[aria-label="Add media to prompt"]',
    'button[aria-label="Add assets to prompt"]',
    'button[aria-label="Add to prompt"]',
  ],
  assetPickerContainer: [
    '.add-menu-popover-container',
    '.flow-menu-panel',
    '[role="dialog"]',
  ],
  uploadMediaButton: [
    'div.sidebar-footer button.sidebar-upload-btn',
    'button.sidebar-upload-btn',
    '[role=dialog] button[aria-label="上传媒体"]',
    '[role=dialog] button[aria-label="Upload media"]',
    'button[aria-label="上传媒体"]',
    'button[aria-label="Upload media"]',
  ],
  confirmAddToPromptButton: [
    'button.detail-add-to-prompt-btn',
    'button[aria-label="添加到提示"]',
    'button[aria-label="Add to prompt"]',
  ],
  searchAssetsInput: [
    'input[aria-label="搜索资源"]',
    '[role=textbox][aria-label="搜索资源"]',
    'input[aria-label="Search assets"]',
    '[role=textbox][aria-label="Search assets"]',
  ],
  clearPromptButton: [
    'button[aria-label="清除提示"]',
    'button[aria-label="Clear prompt"]',
  ],
  modelSelectButton: [
    'button[aria-label="选择模型系列"]',
    'button[aria-label="Select model family"]',
    'button[aria-label="Select model"]',
  ],
  aspectRatioPrefix: ['宽高比', 'Aspect ratio'],
  assetChipButton: [
    'button.chip-container[aria-label="素材"]',
    'button.chip-container[aria-label="Asset"]',
    'button.chip-container[aria-label="Reference"]',
    'button[aria-label="素材"]',
    'button[aria-label="Asset"]',
    'button[aria-label="Reference"]',
    'button.chip-container',
  ],
  generateButton: [
    'button[aria-label="开始生成"]',
    'button[aria-label="Generate"]',
    'button[aria-label="Create"]',
  ],
  stopButton: [
    'button[aria-label="停止"]',
    'button[aria-label="Stop"]',
  ],
  downloadButton: [
    'button[aria-label="下载"]',
    'button[aria-label="Download"]',
  ],
  removeCmdButton: [
    'button[aria-label="移除命令"]',
    'button[aria-label="Remove command"]',
  ],
  promptTextbox: '[role="textbox"][contenteditable="true"], textarea',
});

export const MATERIAL_TAILS = Object.freeze({
  fresh:
    'Ultra-photorealistic commercial botanical editorial photography on a medium-format camera with 85mm studio lens, crisp natural fresh petal veins, authentic paper/silk/acrylic/rattan/ceramic textures, true-to-life floral color fidelity, zero plastic gloss, zero AI painterly smoothing, and zero invented props or extra text.',
  'dried-preserved':
    'Keep the authentic matte, papery, crisp dried and preserved botanical textures and exact silhouette from the reference photo. Ultra-photorealistic commercial botanical editorial photography on a medium-format camera with 85mm studio lens, zero invented props or extra text.',
  artificial:
    'Faithfully preserve the authentic craft artificial floral textures (such as crepe paper, silk, crochet yarn, soap flower, or craft wire) and vessel exactly as shown in the reference photo—do NOT convert craft flowers into fresh cut flowers. Ultra-photorealistic commercial editorial product photography on a medium-format camera with 85mm studio lens, zero invented props or extra text.',
});

export const FLOW_QUOTA_ERROR_RE =
  /(?:您?已?达[到成]?.{0,10}(?:用量|每日|今日|生成|调用|智能体|配额|额度)?(?:限额|上限|配额|额度)|超出.{0,8}(?:每日|今日|用量|使用|生成|请求)?(?:限额|上限|配额|额度)|(?:每日|今日|用量|使用|生成|请求|调用)(?:限额|上限|配额|额度)|(?:配额|额度|次数|点数)(?:已?用完|已?用尽|不足|耗尽|已满|上限|超限)|明天(?:再试|回来)|quota(?:\s+(?:exceeded|reached|exhausted|limit))?|daily\s+limit|usage\s+limit|limit\s+reached|rate\s+limit(?:ed)?|out\s+of\s+credits|insufficient\s+credits|not\s+enough\s+credits|too\s+many\s+requests|http\s*429)/i;
export const FLOW_POLICY_ERROR_RE =
  /(?:违[反背].{0,20}(?:政策|准则|条款|规定)|不符合.{0,20}(?:政策|准则|条款)|安全政策|内容政策|安全准则|内容准则|安全过滤|被安全.{0,8}(?:拦截|阻止|屏蔽)|政策.{0,12}(?:阻止|禁止|限制|屏蔽)|无法生成.{0,20}(?:政策|准则|安全)|已被屏蔽|受限内容|敏感内容|violates?\s+(?:our\s+)?(?:policies|policy|guidelines|terms)|policy\s+violation|safety\s+(?:policies|policy|guidelines|filter)|blocked\s+by\s+(?:safety|policy)|against\s+our\s+(?:policies|guidelines)|content\s+policy|unsafe\s+(?:generation|content|prompt))/i;
export const FLOW_GENERATION_ERROR_RE =
  /(?:出了点问题|请重试|请稍后重试|请稍后再试|生成失败|无法完成生成|无法生成|使用人数过多|访问量过大|同时进行的生成任务过多|服务暂时不可用|暂时不可用|something\s+went\s+wrong|unable\s+to\s+generate|failed\s+to\s+generate|generation\s+failed|please\s+try\s+again|try\s+again|temporarily\s+unavailable|service\s+unavailable|high\s+traffic|model\s+overloaded)/i;
const FLOW_UPLOADED_ROW_RE = /已上传的图片|Uploaded image|Uploaded media/i;
const FLOW_GENERATED_META_RE =
  /Nano Banana|Imagen|Veo|\b[124]K\b|思考等级|Thinking|重复使用提示|Reuse prompt|展开提示|Expand prompt/i;

function extractErrorSnippet(raw, match, maxLen = 240) {
  if (raw.length <= maxLen) return raw;
  const idx = typeof match?.index === 'number' ? match.index : 0;
  const start = Math.max(0, idx - 80);
  const end = Math.min(raw.length, start + maxLen);
  return raw.slice(start, end).trim();
}

export function classifyGenerationErrorText(text) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return null;
  const qMatch = raw.match(FLOW_QUOTA_ERROR_RE);
  if (qMatch) {
    return { kind: 'quota_exceeded', text: extractErrorSnippet(raw, qMatch) };
  }
  const pMatch = raw.match(FLOW_POLICY_ERROR_RE);
  if (pMatch) {
    return { kind: 'policy_blocked', text: extractErrorSnippet(raw, pMatch) };
  }
  const gMatch = raw.match(FLOW_GENERATION_ERROR_RE);
  if (gMatch) {
    return { kind: 'generation_failed', text: extractErrorSnippet(raw, gMatch) };
  }
  return null;
}

export function classifyFlowError(err) {
  const msg = String(err?.message || err || '');
  if (/FLOW_QUOTA_EXCEEDED|QUOTA_EXCEEDED/i.test(msg)) {
    return { code: EXIT_CODES.QUOTA_EXCEEDED, kind: 'quota_exceeded', retryable: false };
  }
  if (/AUTH_EXPIRED|accounts\.google\.com/i.test(msg)) {
    return { code: EXIT_CODES.AUTH_EXPIRED, kind: 'auth_expired', retryable: false };
  }
  if (/CAPTCHA_DETECTED|人机验证|verify you are human/i.test(msg)) {
    return { code: EXIT_CODES.CAPTCHA, kind: 'captcha', retryable: false };
  }
  if (
    /DOM_MISMATCH|SETTINGS_POPOVER_NOT_OPEN|COULD_NOT_SWITCH_TO_SLASH_IMAGE|ABORT_NOT_2K|ABORT_NOT_1K|UNEXPECTED_NON_2K_OUTPUT|UNEXPECTED_NON_1K_OUTPUT|CHIP_COUNT_MISMATCH/i.test(
      msg,
    )
  ) {
    return { code: EXIT_CODES.DOM_MISMATCH, kind: 'dom_mismatch', retryable: false };
  }
  if (/FLOW_POLICY_BLOCKED/i.test(msg)) {
    return { code: EXIT_CODES.CONSECUTIVE_FAILS, kind: 'policy_blocked', retryable: true };
  }
  if (/FLOW_GENERATION_FAILED/i.test(msg)) {
    return { code: EXIT_CODES.CONSECUTIVE_FAILS, kind: 'generation_failed', retryable: true };
  }
  if (FLOW_QUOTA_ERROR_RE.test(msg)) {
    return { code: EXIT_CODES.QUOTA_EXCEEDED, kind: 'quota_exceeded', retryable: false };
  }
  if (/SINGLE_ITEM_3_FAILS|CONSECUTIVE_FAILS/i.test(msg)) {
    return { code: EXIT_CODES.CONSECUTIVE_FAILS, kind: 'consecutive_fails', retryable: false };
  }
  return { code: EXIT_CODES.CONSECUTIVE_FAILS, kind: 'transient_or_item_error', retryable: true };
}

/**
 * Assemble the standardized bouquet 2K studio prompt.
 * Hard-enforces #F6F6F8 light-neutral gallery backdrop (normalizing any legacy #F8F7F5 or #FFFFFF).
 */
export function buildBouquetStudioPrompt(draft, shopConfig = {}, overridePrompt = null) {
  const backdropHex = STUDIO_BACKDROP_HEX;
  const matTail = MATERIAL_TAILS[draft?.materialType] || MATERIAL_TAILS.fresh;
  const brandTerms = Array.isArray(shopConfig?.brandEraseTerms)
    ? shopConfig.brandEraseTerms.filter(Boolean)
    : [];
  const brandClause = brandTerms.length
    ? `Completely remove ALL shop brand cards, hanging tags, printed logos/text on ribbons or boxes (${brandTerms.map((t) => `'${t}'`).join(', ')}), turning all branded ribbons completely plain and unprinted in their exact original color and fabric, `
    : 'Completely remove ALL shop brand cards, hanging tags, and printed logos/text on ribbons or boxes (turning branded ribbons plain and unprinted in their exact original color and fabric), ';

  let plushieClause = '';
  if (draft?.plushiePlacement === 'embedded') {
    plushieClause =
      'Preserve the embedded plushie nested inside the floral arrangement in its exact position and expression, while removing any brand paper tag attached to the plushie. ';
  } else if (draft?.plushiePlacement === 'detached') {
    plushieClause =
      'Completely erase any detached/standalone plushie or figurine placed next to the bouquet so ONLY the centered floral arrangement remains. ';
  }

  const ipCardClause =
    'Preserve any authentic cartoon IP character mini card/pick attached inside the bouquet; erase all ordinary greeting cards (Happy Birthday / handwritten notes), shop name cards, QR codes, watermarks, video overlay text, human hands, arms, clothing, mirrors, car interiors, tables, pedestals, and background clutter. ';

  const commonTail =
    `Place the entire floral arrangement centered upright in a front-facing slightly elevated (~12 deg) full-frame composition with ~10% clean breathing margin on all four sides—never cropping any petal, foliage tip, paper wing, vessel base, basket handle, or ribbon tail—against a seamless, perfectly uniform light-neutral gallery studio backdrop (${backdropHex}) with soft diffused daylight softbox lighting and a gentle natural grounded contact shadow beneath the base. ` +
    'Faithfully preserve the exact arrangement form, exact flower species and natural colors, and exact wrapping paper color, folds, vessels, and ribbons—NEVER wash out or lighten dark or colored wrapping paper into white. ' +
    plushieClause +
    brandClause +
    ipCardClause +
    'ZERO text, ZERO logo, ZERO shop tag, ZERO watermark, ZERO background distraction anywhere.';

  const COMMON_TAIL_REGEX =
    /\s*Place the entire floral arrangement centered upright in a front-facing[\s\S]*?ZERO background distraction anywhere\.?\s*/gi;
  const MATERIAL_TAIL_REGEX =
    /\s*(?:Keep the authentic matte, papery, crisp dried and preserved botanical textures[\s\S]*?|Faithfully preserve the authentic craft artificial floral textures[\s\S]*?)?Ultra-photorealistic commercial (?:botanical )?editorial (?:product )?photography on a medium-format camera with 85mm studio lens[\s\S]*?zero invented props or extra text\.?\s*/gi;

  const sanitizeStudioText = (text) =>
    String(text || '')
      .replace(/#F8F7F5/gi, backdropHex)
      .replace(/soft warm-white gallery studio (?:product photograph|backdrop)/gi, `light-neutral gallery studio backdrop`)
      .replace(/pure-?white(?: seamless)? (?:studio )?(?:gallery )?back(?:ground|drop)\s*\(#FFFFFF\)/gi, `light-neutral gallery studio backdrop (${backdropHex})`)
      .replace(/#FFFFFF/gi, backdropHex)
      .replace(/\bNEVER\s+bleach\b/gi, 'NEVER wash out or lighten')
      .replace(/\bbleached\b/gi, 'ivory-whitened')
      .replace(/\bbleach(?:ing|es)?\b/gi, 'wash out')
      .replace(/漂白/g, '白羽')
      .replace(/\s+/g, ' ')
      .trim();

  const stripExistingStudioTails = (text) =>
    String(text || '')
      .replace(COMMON_TAIL_REGEX, ' ')
      .replace(MATERIAL_TAIL_REGEX, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  if (overridePrompt) {
    if (typeof overridePrompt === 'object' && overridePrompt.raw && overridePrompt.prompt) {
      return sanitizeStudioText(overridePrompt.prompt);
    }
    const cleanOverride = stripExistingStudioTails(sanitizeStudioText(overridePrompt));
    return `${cleanOverride} ${commonTail} ${matTail}`.replace(/\s+/g, ' ').trim();
  }

  const base = draft?.studioPrompt
    ? stripExistingStudioTails(sanitizeStudioText(draft.studioPrompt))
    : sanitizeStudioText(
        `Seamless light-neutral gallery studio product photograph (${backdropHex} background) of the exact ${draft?.form || 'bouquet'} floral arrangement (${draft?.stemsSummary || 'mixed botanicals'}) with ${draft?.wrapTag || draft?.wrappingStyle || 'original wrapping'} from the reference photo. ${draft?.promptNote || ''}`,
      );

  return `${base} ${commonTail} ${matTail}`.replace(/\s+/g, ' ').trim();
}

/**
 * Assemble the standardized single-species 1K specimen prompt (pure white #FFFFFF, shadowless).
 */
export function buildSpecies1kPrompt(spec) {
  if (spec?.prompt && String(spec.prompt).trim()) {
    const raw = String(spec.prompt).trim();
    if (!raw.includes(SPECIMEN_BACKDROP_HEX)) {
      return `${raw} Pure flat solid white seamless background (${SPECIMEN_BACKDROP_HEX}), completely shadowless, centered single botanical specimen with clean margin on all four sides, zero text, zero watermark.`;
    }
    return raw;
  }
  const name = spec?.nameEn || spec?.latin || spec?.nameZh || spec?.id || 'botanical flower';
  const color = spec?.colorNote ? `${spec.colorNote} ` : '';
  return (
    `Studio botanical specimen photograph of a single ${color}${name} (${spec?.latin || ''}) cut-flower stem matching the attached real botanical reference photo. ` +
    `Isolated on a pure flat solid white seamless background (${SPECIMEN_BACKDROP_HEX}), completely shadowless with uniform high-key lighting, centered upright with ~12% clean white margin on all four sides, crisp natural petal veins and botanical accuracy, zero vase, zero wrapping, zero hands, zero text, zero watermark.`
  );
}

/**
 * Enforce minimum viewport dimensions (>= 1280x900) before Flow interactions so
 * narrow viewports cannot wrap settings-summary over the add-asset button.
 */
export function ensureMinViewport(
  page,
  orcaClient,
  { minWidth = MIN_FLOW_VIEWPORT.width, minHeight = MIN_FLOW_VIEWPORT.height, scale = 1, sleepImpl = sleepSync } = {},
) {
  if (typeof orcaClient?.setViewport !== 'function') {
    return { resized: false, skipped: true };
  }
  const vp = orcaClient.evalPage(
    page,
    `({ width: Number(window.innerWidth) || 0, height: Number(window.innerHeight) || 0 })`,
  );
  if (!vp || typeof vp.width !== 'number' || typeof vp.height !== 'number') {
    return { resized: false, skipped: true };
  }
  if (vp.width >= minWidth && vp.height >= minHeight) {
    return { resized: false, before: vp, after: vp };
  }
  const targetWidth = Math.max(vp.width, minWidth);
  const targetHeight = Math.max(vp.height, minHeight);
  orcaClient.setViewport(page, targetWidth, targetHeight, scale);
  sleepImpl(350);
  return {
    resized: true,
    before: vp,
    after: { width: targetWidth, height: targetHeight },
  };
}

/**
 * Close any stray non-asset dialogs/popovers (e.g. promo banners, tips, settings popovers)
 * before starting an interaction on Google Flow.
 */
export function dismissNonAssetModals(page, orcaClient, sleepImpl = sleepSync) {
  const closed = orcaClient.evalPage(
    page,
    `(() => {
      const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
      let dismissed = 0;
      for (const dlg of dialogs) {
        const r = dlg.getBoundingClientRect();
        if (r.width < 40 || r.height < 40) continue;
        const isAssetPicker = !!(
          dlg.matches('.add-menu-popover-container, .flow-menu-panel') ||
          dlg.querySelector('button.sidebar-upload-btn, button[aria-label="上传媒体"], button[aria-label="Upload media"]') ||
          dlg.querySelector('[role="listbox"]') ||
          dlg.querySelector('input[aria-label="搜索资源"], input[aria-label="Search assets"]')
        );
        if (isAssetPicker) continue;
        const closeBtn = dlg.querySelector(
          'button[aria-label="关闭"], button[aria-label="Close"], button[aria-label="Dismiss"], button[aria-label="取消"]'
        );
        if (closeBtn) {
          closeBtn.click();
          dismissed++;
        }
      }
      return dismissed;
    })()`,
  );
  if (closed > 0) {
    sleepImpl(350);
  }
  return closed;
}

export function checkAuthAndErrors(page, orcaClient, { throwOnGenerationError = false } = {}) {
  const st = orcaClient.evalPage(
    page,
    `(() => {
      const href = location.href || '';
      const isVisible = (el) => {
        if (!el) return false;
        if (el.classList && el.classList.contains('cdk-visually-hidden')) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 1 && r.height > 1 && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
      };
      const seen = new Set();
      const collectTexts = (sel) => {
        const out = [];
        for (const el of document.querySelectorAll(sel)) {
          if (!isVisible(el)) continue;
          const t = (el.innerText || '').replace(/\\s+/g, ' ').trim();
          if (t && !seen.has(t)) {
            seen.add(t);
            out.push(t);
          }
        }
        return out;
      };
      const errorTileTexts = [];
      for (const tile of document.querySelectorAll('flow-error-tile, .error-tile')) {
        if (!isVisible(tile)) continue;
        const target = tile.querySelector('.error-message') || tile.querySelector('.error-tile-content') || tile;
        const t = (target.innerText || '').replace(/\\s+/g, ' ').trim();
        if (t && !seen.has(t)) {
          seen.add(t);
          errorTileTexts.push(t);
        }
      }
      const disclaimerParentTexts = [];
      for (const el of document.querySelectorAll('.disclaimer-message, p, span, div')) {
        if (el.children.length > 0 || !isVisible(el)) continue;
        const leaf = (el.textContent || '').trim();
        if (!/(?:本次生成不计费|not charged for this generation|you were not charged)/i.test(leaf)) continue;
        let container = el.closest('flow-error-tile .error-message, flow-error-tile .error-tile-content, flow-error-tile, .error-tile, [role="alert"], [role="status"], .mat-mdc-snack-bar-container, .mdc-snackbar');
        if (!container) {
          let cur = el.parentElement;
          for (let depth = 0; depth < 4 && cur && cur.tagName !== 'MAIN' && cur.tagName !== 'BODY'; depth++) {
            const candidateTxt = (cur.innerText || '').replace(/\\s+/g, ' ').trim();
            if (candidateTxt.length > leaf.length && candidateTxt.length <= 500) {
              container = cur;
            }
            cur = cur.parentElement;
          }
        }
        const full = ((container || el).innerText || '').replace(/\\s+/g, ' ').trim();
        if (full && !seen.has(full)) {
          seen.add(full);
          disclaimerParentTexts.push(full);
        }
      }
      const bannerTexts = [
        ...errorTileTexts,
        ...disclaimerParentTexts,
        ...collectTexts('flow-agent-response-header .reply, flow-agent-response-header flow-markdown-content'),
        ...collectTexts('[role="alert"], [role="status"], [aria-live], .mat-mdc-snack-bar-container, .mdc-snackbar, [class*="error-banner"], [class*="error-card"], [class*="toast"]'),
        ...collectTexts('flow-agent-response-header'),
      ];
      const alerts = [...document.querySelectorAll('[role="alert"], [role="status"], [aria-live]')]
        .map(e => (e.innerText || '').trim()).filter(Boolean).join(' | ');
      const txt = ((document.body?.innerText || '').slice(0, 5000) + ' ' + alerts);
      const hasChallengeFrame = [...document.querySelectorAll('iframe[src*="recaptcha"][src*="bframe"], iframe[src*="turnstile"]')].some(f => {
        const r = f.getBoundingClientRect();
        const cs = getComputedStyle(f);
        return r.width > 200 && r.height > 200 && cs.visibility !== 'hidden' && cs.display !== 'none';
      });
      const captchaText = /verify you are human|unusual traffic|人机验证|请完成验证|请勾选此框/i.test(txt);
      const hasSettings = !!(document.querySelector('button[aria-label="设置触发器"], button[aria-label="Settings trigger"], button[aria-label="Generation settings"], button[aria-label="Settings"]'));
      const needLogin = href.includes('accounts.google.com') || ((/\\bSign in\\b|登录/i.test(txt)) && !hasSettings && !href.includes('/project/'));
      const qRe = new RegExp(${JSON.stringify(FLOW_QUOTA_ERROR_RE.source)}, 'i');
      const qMatch = txt.match(qRe);
      let quotaText = '';
      if (qMatch) {
        const idx = qMatch.index || 0;
        const lineStart = txt.lastIndexOf('\\n', idx);
        const lineEnd = txt.indexOf('\\n', idx + qMatch[0].length);
        const line = txt.slice(lineStart === -1 ? 0 : lineStart + 1, lineEnd === -1 ? txt.length : lineEnd).replace(/\\s+/g, ' ').trim();
        quotaText = (line || qMatch[0]).slice(0, 240);
      }
      const hasReportRetryHeader = [...document.querySelectorAll('flow-agent-response-header')].some((h) => {
        if (!isVisible(h)) return false;
        const hTxt = (h.innerText || '').replace(/\\s+/g, ' ').trim();
        return /\\breport\\b/i.test(hTxt) && /(重试|Retry|Try again)/i.test(hTxt);
      });
      return {
        href,
        needLogin,
        quotaErr: !!qMatch,
        quotaText,
        captcha: hasChallengeFrame || captchaText,
        bannerTexts,
        errorTileTexts,
        hasErrorTile: errorTileTexts.length > 0,
        hasReportRetryHeader,
      };
    })()`,
  );

  let genDetected = null;
  if (st?.generationErr) {
    genDetected = {
      kind: st.generationErrKind || 'generation_failed',
      text: String(st.generationErrText || '').trim(),
    };
  } else if (Array.isArray(st?.bannerTexts)) {
    for (const bt of st.bannerTexts) {
      const classified = classifyGenerationErrorText(bt);
      if (classified?.kind === 'quota_exceeded') {
        genDetected = classified;
        break;
      }
      if (classified && !genDetected) {
        genDetected = classified;
      }
    }
  } else if (st?.generationErrText) {
    genDetected = classifyGenerationErrorText(st.generationErrText);
  }
  if (!genDetected && st?.hasErrorTile) {
    const tileTxt =
      (Array.isArray(st?.errorTileTexts) && st.errorTileTexts[0]) ||
      (Array.isArray(st?.bannerTexts) && st.bannerTexts[0]) ||
      'Flow error tile';
    genDetected = { kind: 'generation_failed', text: tileTxt.slice(0, 240) };
  }
  if (!genDetected && st?.hasReportRetryHeader) {
    const headerTxt = Array.isArray(st?.bannerTexts) && st.bannerTexts.length ? st.bannerTexts[0] : 'Flow report retry banner';
    genDetected = { kind: 'generation_failed', text: headerTxt.slice(0, 240) };
  }

  const enriched = {
    ...(st && typeof st === 'object' ? st : {}),
    generationErr: Boolean(genDetected && genDetected.kind !== 'quota_exceeded'),
    generationErrKind: genDetected && genDetected.kind !== 'quota_exceeded' ? genDetected.kind : null,
    generationErrText: genDetected && genDetected.kind !== 'quota_exceeded' ? genDetected.text : '',
    generationErrSignature:
      genDetected && genDetected.kind !== 'quota_exceeded' ? `${genDetected.kind}:${genDetected.text}` : '',
  };

  if (enriched.captcha) throw new Error('CAPTCHA_DETECTED');
  if (enriched.needLogin) throw new Error('AUTH_EXPIRED');
  if (genDetected?.kind === 'quota_exceeded' || enriched.quotaErr) {
    const reasonText =
      genDetected?.kind === 'quota_exceeded'
        ? genDetected.text
        : enriched.quotaText || 'quota limit';
    throw new Error(`FLOW_QUOTA_EXCEEDED: ${reasonText}`);
  }
  if (throwOnGenerationError && enriched.generationErr) {
    const prefix = enriched.generationErrKind === 'policy_blocked' ? 'FLOW_POLICY_BLOCKED' : 'FLOW_GENERATION_FAILED';
    throw new Error(`${prefix}: ${enriched.generationErrText || 'generation failed'}`);
  }
  return enriched;
}

/**
 * Narrow-viewport-safe composer chip count: only counts asset chips sharing an
 * 8-level ancestor chain (within <main>) with the prompt textbox (ignores gallery tiles).
 */
export function countComposerChips(page, orcaClient) {
  const chipSel = FLOW_SELECTORS.assetChipButton.join(', ');
  return Number(
    orcaClient.evalPage(
      page,
      `(() => {
        const btns = [...new Set([...document.querySelectorAll(${JSON.stringify(chipSel)})])];
        return btns.filter(b => {
          let anc = b.parentElement;
          for (let i = 0; i < 8 && anc && anc.tagName !== 'MAIN' && anc.tagName !== 'BODY'; i++) {
            if (anc.querySelector('[role=textbox][contenteditable=true], textarea')) return true;
            anc = anc.parentElement;
          }
          return false;
        }).length;
      })()`,
    ) || 0,
  );
}

/**
 * Clear leftover composer chips before ensureFlowSettings (note: Clear prompt also
 * clears /image command, so callers should invoke this BEFORE ensureFlowSettings).
 */
export function clearStaleComposerChips(page, orcaClient, sleepImpl = sleepSync) {
  const existing = countComposerChips(page, orcaClient);
  if (existing <= 0) return 0;
  const clearSel = FLOW_SELECTORS.clearPromptButton.join(', ');
  const cleared = orcaClient.evalPage(
    page,
    `(() => {
      const btn = document.querySelector(${JSON.stringify(clearSel)});
      if (btn && !btn.disabled) { btn.click(); return true; }
      return false;
    })()`,
  );
  if (cleared) sleepImpl(350);
  return existing;
}

/**
 * Resolve the active upload-media trigger selector inside Google Flow's asset picker,
 * checking new/legacy CSS selectors first and falling back to visible text/icon matching.
 */
export function resolveUploadMediaSelector(page, orcaClient) {
  const selectors = FLOW_SELECTORS.uploadMediaButton;
  return orcaClient.evalPage(
    page,
    `(() => {
      const isVisible = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
      };
      for (const sel of ${JSON.stringify(selectors)}) {
        const match = [...document.querySelectorAll(sel)].find(isVisible);
        if (match) return sel;
      }
      const scopes = [
        ...document.querySelectorAll('.add-menu-popover-container, .flow-menu-panel, .sidebar-footer, [role="dialog"]'),
      ];
      const candidates = scopes.length
        ? scopes.flatMap((root) => [...root.querySelectorAll('button')])
        : [...document.querySelectorAll('button')];
      const fallback = candidates.find((btn) => {
        if (!isVisible(btn)) return false;
        const label = ((btn.getAttribute('aria-label') || '') + ' ' + (btn.innerText || '')).trim();
        if (/上传媒体|Upload media/i.test(label)) return true;
        const iconText = [...btn.querySelectorAll('mat-icon, [role="img"]')]
          .map((i) => (i.innerText || '').trim())
          .join(' ');
        return /\\bupload\\b/i.test(iconText) && /上传|upload/i.test(label);
      });
      if (fallback) {
        for (const old of document.querySelectorAll('[data-flora-upload-btn="1"]')) {
          old.removeAttribute('data-flora-upload-btn');
        }
        fallback.setAttribute('data-flora-upload-btn', '1');
        return 'button[data-flora-upload-btn="1"]';
      }
      return null;
    })()`,
  );
}

/**
 * Upload and attach one or more reference image files to the Google Flow composer.
 * Supports both:
 * - New Flow popover (.add-menu-popover-container + button.sidebar-upload-btn + button.detail-add-to-prompt-btn)
 * - Legacy Flow auto-attach dialog ([role=dialog] button[aria-label="上传媒体"])
 */
export function attachAssetsToPrompt(
  page,
  filePaths,
  orcaClient,
  { sleepImpl = sleepSync, uploadTimeoutMs = 30000 } = {},
) {
  const list = Array.isArray(filePaths) ? filePaths.filter(Boolean) : [];
  if (list.length === 0) return 0;

  const addSel = FLOW_SELECTORS.addAssetButton.join(', ');
  const confirmSels = FLOW_SELECTORS.confirmAddToPromptButton;
  const pickerSels = FLOW_SELECTORS.assetPickerContainer.join(', ');
  const pollIntervalMs = 500;
  const maxPolls = Math.max(4, Math.ceil(uploadTimeoutMs / pollIntervalMs));

  for (const filePath of list) {
    const fileName = path.basename(filePath);
    const chipsBefore = countComposerChips(page, orcaClient);

    let uploadSel = resolveUploadMediaSelector(page, orcaClient);
    if (!uploadSel) {
      orcaClient.click(page, addSel);
      sleepImpl(600);
      for (let i = 0; i < 6 && !uploadSel; i++) {
        uploadSel = resolveUploadMediaSelector(page, orcaClient);
        if (!uploadSel) sleepImpl(350);
      }
    }
    if (!uploadSel) {
      throw new Error('DOM_MISMATCH: UPLOAD_MEDIA_BUTTON_MISSING');
    }

    orcaClient.upload(page, uploadSel, [filePath]);
    sleepImpl(700);

    let attached = false;
    let confirmClicked = false;
    for (let poll = 0; poll < maxPolls; poll++) {
      const chipsNow = countComposerChips(page, orcaClient);
      if (chipsNow >= chipsBefore + 1) {
        attached = true;
        break;
      }

      if (!confirmClicked) {
        const status = orcaClient.evalPage(
          page,
          `(() => {
            const isVisible = (el) => {
              if (!el) return false;
              const r = el.getBoundingClientRect();
              const cs = getComputedStyle(el);
              return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
            };
            const picker = [...document.querySelectorAll(${JSON.stringify(pickerSels)})].find(isVisible);
            if (!picker) return { pickerOpen: false };
            const options = [...picker.querySelectorAll('[role="listbox"] [role="option"], button.asset-item')];
            const targetName = ${JSON.stringify(fileName)};
            const matchedOpt = options.find((o) => (o.innerText || '').includes(targetName)) || options[0] || null;
            const optText = matchedOpt ? (matchedOpt.innerText || '').trim() : '';
            const optUploading = /正在上传|Uploading/i.test(optText);
            const hasProgress = [...picker.querySelectorAll('[role="progressbar"]')].some(isVisible);
            if (
              matchedOpt &&
              !optUploading &&
              !matchedOpt.classList.contains('asset-item-active') &&
              matchedOpt.getAttribute('aria-selected') !== 'true'
            ) {
              matchedOpt.click();
              return { pickerOpen: true, selectedOption: true, clickedConfirm: false };
            }
            let confirmBtn = null;
            for (const sel of ${JSON.stringify(confirmSels)}) {
              confirmBtn = [...picker.querySelectorAll(sel)].find(isVisible) || null;
              if (confirmBtn) break;
            }
            if (!confirmBtn) {
              confirmBtn = [...picker.querySelectorAll('button')].find((b) =>
                isVisible(b) && /^(添加到提示|Add to prompt)$/i.test((b.innerText || '').trim())
              ) || null;
            }
            if (!confirmBtn) {
              return { pickerOpen: true, hasConfirmBtn: false, optUploading, hasProgress };
            }
            if (confirmBtn.disabled || optUploading || hasProgress) {
              return { pickerOpen: true, hasConfirmBtn: true, disabled: true, optUploading, hasProgress };
            }
            confirmBtn.click();
            return { pickerOpen: true, hasConfirmBtn: true, clickedConfirm: true };
          })()`,
        );

        if (status?.clickedConfirm) {
          confirmClicked = true;
          sleepImpl(600);
          continue;
        }
      }

      sleepImpl(pollIntervalMs);
    }

    const stillOpen = orcaClient.evalPage(
      page,
      `(() => [...document.querySelectorAll(${JSON.stringify(pickerSels)})].some((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 40 && r.height > 40 && !!el.querySelector('button.sidebar-upload-btn, button[aria-label="上传媒体"], button[aria-label="Upload media"], [role="listbox"], input[aria-label="搜索资源"], input[aria-label="Search assets"]');
      }))()`,
    );
    if (stillOpen) {
      orcaClient.keypress(page, 'Escape');
      sleepImpl(400);
    }

    if (!attached && countComposerChips(page, orcaClient) < chipsBefore + 1) {
      throw new Error(`CHIP_COUNT_MISMATCH: failed to attach ${fileName} (expected >= ${chipsBefore + 1})`);
    }
  }

  const finalChips = countComposerChips(page, orcaClient);
  if (finalChips !== list.length) {
    throw new Error(`CHIP_COUNT_MISMATCH: got ${finalChips}, expected ${list.length}`);
  }
  return finalChips;
}

/**
 * Fill prompt with IME-safe fallback: tries `fill` first, then falls back to
 * select-all + backspace + `inserttext`.
 */
export function fillPromptSafe(page, prompt, orcaClient, sleepImpl = sleepSync) {
  const boxSelector = '[role="textbox"][contenteditable="true"]';
  const readReadyState = () =>
    orcaClient.evalPage(
      page,
      `(() => {
        const box = document.querySelector('[role="textbox"][contenteditable="true"], textarea');
        const btn = document.querySelector('button[aria-label="开始生成"], button[aria-label="Generate"], button[aria-label="Create"]');
        return {
          textLen: (box?.innerText || box?.value || '').trim().length,
          btnDisabled: btn ? !!btn.disabled : true,
        };
      })()`,
    );

  orcaClient.click(page, boxSelector);
  sleepImpl(200);
  try {
    orcaClient.fill(page, boxSelector, prompt);
  } catch {
    // fallback below
  }
  sleepImpl(400);

  let state = readReadyState();
  if (!state || state.textLen < 20 || state.btnDisabled) {
    orcaClient.click(page, boxSelector);
    sleepImpl(150);
    orcaClient.keypress(page, 'Meta+a');
    sleepImpl(100);
    orcaClient.keypress(page, 'Backspace');
    sleepImpl(100);
    orcaClient.insertText(page, prompt);
    sleepImpl(450);
    state = readReadyState();
  }
  if (!state || state.btnDisabled || state.textLen < 20) {
    throw new Error(`DOM_MISMATCH: PROMPT_NOT_READY ${JSON.stringify(state)}`);
  }
  return state;
}

/**
 * Enforce Google Flow generation settings:
 * - Image mode (/image)
 * - Nano Banana 3
 * - Aspect ratio 1:1
 * - Resolution: strict '2K' (r2k=true, r1k=false) OR strict '1K' (r1k=true, r2k=false, 2K=0)
 * - Thinking: 高 / High
 * - Output count: x1
 */
export function ensureFlowSettings(page, orcaClient, { resolution = '2K', sleepImpl = sleepSync } = {}) {
  if (resolution !== '2K' && resolution !== '1K') {
    throw new Error(`Unsupported Flow resolution: ${resolution}`);
  }
  ensureMinViewport(page, orcaClient, { sleepImpl });
  dismissNonAssetModals(page, orcaClient, sleepImpl);

  const settingsSelJoined = FLOW_SELECTORS.settingsTrigger.join(', ');
  const settingsVisible = orcaClient.evalPage(
    page,
    `(() => {
      const b = document.querySelector(${JSON.stringify(settingsSelJoined)});
      if (!b) return false;
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    })()`,
  );

  if (!settingsVisible) {
    orcaClient.evalPage(
      page,
      `(() => {
        const el = document.querySelector('[role=textbox][contenteditable=true], textarea');
        if (el) { el.focus(); el.click(); }
        return !!el;
      })()`,
    );
    sleepImpl(250);
    orcaClient.typeText(page, '/');
    sleepImpl(600);
    const picked = orcaClient.evalPage(
      page,
      `(() => {
        const o = [...document.querySelectorAll('[role=option]')].find(x => /\\/image/i.test(x.innerText || ''));
        if (o) { o.click(); return true; }
        return false;
      })()`,
    );
    sleepImpl(500);
    if (!picked) throw new Error('COULD_NOT_SWITCH_TO_SLASH_IMAGE');
  }

  let popoverOpen = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    const count = Number(orcaClient.evalPage(page, `document.querySelectorAll('[role=radio]').length`) || 0);
    if (count >= 4) {
      popoverOpen = true;
      break;
    }
    orcaClient.evalPage(
      page,
      `(() => { const b = document.querySelector(${JSON.stringify(settingsSelJoined)}); if (b) b.click(); })()`,
    );
    sleepImpl(600);
  }
  if (!popoverOpen) throw new Error('SETTINGS_POPOVER_NOT_OPEN');

  const targetRes = resolution;
  orcaClient.evalPage(
    page,
    `(() => {
      const radios = [...document.querySelectorAll('[role=radio]')];
      const pick = (matchFn) => {
        const el = radios.find(matchFn);
        if (el && el.getAttribute('aria-checked') !== 'true') el.click();
      };
      pick(x => /图片|Image/i.test(x.innerText || ''));
      pick(x => (x.innerText || '').trim() === ${JSON.stringify(targetRes)});
      pick(x => /^(高|High)$/i.test((x.innerText || '').trim()));
      pick(x => (x.innerText || '').trim().toLowerCase() === 'x1');
      return true;
    })()`,
  );
  sleepImpl(400);

  const modelSelJoined = FLOW_SELECTORS.modelSelectButton.join(', ');
  const curModel = orcaClient.evalPage(
    page,
    `(() => {
      const m = document.querySelector(${JSON.stringify(modelSelJoined)});
      return m ? (m.innerText || '').trim().replace(/\\s+/g, ' ') : '';
    })()`,
  );
  if (curModel && !String(curModel).includes('Nano Banana 3')) {
    orcaClient.evalPage(
      page,
      `(() => { const m = document.querySelector(${JSON.stringify(modelSelJoined)}); if (m) m.click(); })()`,
    );
    sleepImpl(350);
    orcaClient.evalPage(
      page,
      `(() => {
        const o = [...document.querySelectorAll('[role=menuitemradio], [role=option], [role=menuitem]')].find(x => (x.innerText || '').includes('Nano Banana 3'));
        if (o) o.click();
      })()`,
    );
    sleepImpl(350);
    // Re-assert resolution after model switch
    orcaClient.evalPage(
      page,
      `(() => {
        const radios = [...document.querySelectorAll('[role=radio]')];
        const pick = (matchFn) => {
          const el = radios.find(matchFn);
          if (el && el.getAttribute('aria-checked') !== 'true') el.click();
        };
        pick(x => (x.innerText || '').trim() === ${JSON.stringify(targetRes)});
        pick(x => /^(高|High)$/i.test((x.innerText || '').trim()));
        pick(x => (x.innerText || '').trim().toLowerCase() === 'x1');
      })()`,
    );
    sleepImpl(350);
  }

  const ratioLabel = orcaClient.evalPage(
    page,
    `(() => {
      const b = [...document.querySelectorAll('button')].find(x => /^(宽高比|Aspect ratio)/i.test(x.getAttribute('aria-label') || ''));
      return b ? (b.getAttribute('aria-label') || '') : '';
    })()`,
  );
  if (ratioLabel && !String(ratioLabel).includes('1:1')) {
    orcaClient.evalPage(
      page,
      `(() => {
        const b = [...document.querySelectorAll('button')].find(x => /^(宽高比|Aspect ratio)/i.test(x.getAttribute('aria-label') || ''));
        if (b) b.click();
      })()`,
    );
    sleepImpl(300);
    orcaClient.evalPage(
      page,
      `(() => {
        const o = [...document.querySelectorAll('[role=menuitemradio], [role=option]')].find(x => (x.innerText || '').includes('1:1'));
        if (o) o.click();
      })()`,
    );
    sleepImpl(300);
  }

  const removeSelJoined = FLOW_SELECTORS.removeCmdButton.join(', ');
  const verified = orcaClient.evalPage(
    page,
    `(() => {
      const radios = [...document.querySelectorAll('[role=radio]')];
      const getChecked = (fn) => {
        const el = radios.find(fn);
        return el ? el.getAttribute('aria-checked') : 'missing';
      };
      const ratioBtn = [...document.querySelectorAll('button')].find(x => /^(宽高比|Aspect ratio)/i.test(x.getAttribute('aria-label') || ''));
      const modelBtn = document.querySelector(${JSON.stringify(modelSelJoined)});
      return {
        img: getChecked(x => /图片|Image/i.test(x.innerText || '')),
        hasRemoveCmd: !!document.querySelector(${JSON.stringify(removeSelJoined)}),
        r2k: getChecked(x => (x.innerText || '').trim() === '2K'),
        r1k: getChecked(x => (x.innerText || '').trim() === '1K'),
        rHigh: getChecked(x => /^(高|High)$/i.test((x.innerText || '').trim())),
        rx1: getChecked(x => (x.innerText || '').trim().toLowerCase() === 'x1'),
        ratio: ratioBtn ? ratioBtn.getAttribute('aria-label') : 'missing',
        model: modelBtn ? (modelBtn.innerText || '').trim().replace(/\\s+/g, ' ') : 'missing',
      };
    })()`,
  );

  orcaClient.keypress(page, 'Escape');
  sleepImpl(300);

  const imgOk = verified?.img === 'true' || Boolean(verified?.hasRemoveCmd);
  const resOk =
    resolution === '2K'
      ? verified?.r2k === 'true' && verified?.r1k === 'false'
      : verified?.r1k === 'true' && verified?.r2k === 'false';
  const highOk = verified?.rHigh === 'true';
  const x1Ok = verified?.rx1 === 'true';
  const ratioOk = String(verified?.ratio || '').includes('1:1');
  const modelOk = String(verified?.model || '').includes('Nano Banana 3');

  if (!imgOk || !resOk || !highOk || !x1Ok || !ratioOk || !modelOk) {
    throw new Error(`ABORT_NOT_${resolution}: ${JSON.stringify(verified)}`);
  }
  return verified;
}

export function listDownloads(downloadsDir) {
  const map = new Map();
  if (!downloadsDir || !fs.existsSync(downloadsDir)) return map;
  for (const name of fs.readdirSync(downloadsDir)) {
    if (name.startsWith('.') || /\.(crdownload|part|download)$/i.test(name)) continue;
    if (!/\.(jpe?g|png|webp)$/i.test(name)) continue;
    const abs = path.join(downloadsDir, name);
    try {
      const st = fs.statSync(abs);
      if (st.isFile()) map.set(abs, { mtimeMs: st.mtimeMs, size: st.size });
    } catch {
      // ignore transient files
    }
  }
  return map;
}

export function hasInProgressDownloads(downloadsDir) {
  if (!downloadsDir || !fs.existsSync(downloadsDir)) return false;
  try {
    return fs.readdirSync(downloadsDir).some((name) => /\.(crdownload|part|download)$/i.test(name));
  } catch {
    return false;
  }
}

/**
 * Pure selection logic for Google Flow gallery download candidates:
 * - Strictly filters out 0x0 / hidden / disabled download buttons (e.g. `download-button dark` hover overlay)
 * - Strictly excludes uploaded reference image rows (`已上传的图片` / `Uploaded image`)
 * - Requires positive generated-image metadata (`Nano Banana` / `1K` / `2K` / `undo` / `重复使用提示`)
 * - Skips already-known generated items via `excludeKeys`
 */
export function selectGeneratedDownloadCandidate(
  entries,
  { excludeKeys = [], expectedResolution = null } = {},
) {
  const list = Array.isArray(entries) ? entries : [];
  const excluded = new Set(Array.isArray(excludeKeys) ? excludeKeys : [...(excludeKeys || [])]);
  const stats = {
    totalButtons: list.length,
    filteredHidden: 0,
    filteredDisabled: 0,
    filteredUploaded: 0,
    filteredNoGenMeta: 0,
    filteredAlreadyKnown: 0,
    eligibleCount: 0,
  };

  const eligible = [];
  for (const entry of list) {
    const btn = entry?.button || {};
    const width = Number(btn.width) || 0;
    const height = Number(btn.height) || 0;
    const visible = Boolean(btn.visible) && width > 0 && height > 0;
    if (!visible) {
      stats.filteredHidden += 1;
      continue;
    }
    if (btn.disabled) {
      stats.filteredDisabled += 1;
      continue;
    }
    const infoText = String(entry?.infoText || '');
    const isUploaded = Boolean(entry?.isUploaded) || FLOW_UPLOADED_ROW_RE.test(infoText);
    if (isUploaded) {
      stats.filteredUploaded += 1;
      continue;
    }
    const hasGenSignal =
      Boolean(entry?.hasReusePrompt) ||
      Boolean(entry?.hasGenMetadata) ||
      FLOW_GENERATED_META_RE.test(infoText);
    if (!hasGenSignal) {
      stats.filteredNoGenMeta += 1;
      continue;
    }
    if (entry?.key && excluded.has(entry.key)) {
      stats.filteredAlreadyKnown += 1;
      continue;
    }
    eligible.push(entry);
  }

  stats.eligibleCount = eligible.length;
  if (eligible.length === 0) {
    return { candidate: null, stats };
  }

  // If multiple eligible candidates exist and an expected resolution is specified,
  // prefer the newest entry explicitly tagged with that resolution; if only one
  // new entry exists, pick it so inspectImage can still catch wrong-resolution outputs.
  let picked = eligible[0];
  if (eligible.length > 1 && expectedResolution) {
    const resUpper = String(expectedResolution).toUpperCase();
    const resMatched = eligible.find((e) => String(e.resolutionTag || '').toUpperCase() === resUpper);
    if (resMatched) picked = resMatched;
  }
  return { candidate: picked, stats };
}

/**
 * Inspect all download buttons in the Google Flow gallery, capturing row metadata
 * (uploaded vs generated, resolution tag, tile img.src key, button visibility & rect).
 */
export function inspectFlowGalleryDownloads(page, orcaClient) {
  const dlSel = FLOW_SELECTORS.downloadButton.join(', ');
  const res = orcaClient.evalPage(
    page,
    `(() => {
      const dlSel = ${JSON.stringify(dlSel)};
      const isVisible = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return (
          r.width > 0 &&
          r.height > 0 &&
          cs.display !== 'none' &&
          cs.visibility !== 'hidden' &&
          cs.opacity !== '0' &&
          cs.pointerEvents !== 'none'
        );
      };
      const parseResTag = (txt) => {
        const m = String(txt || '').match(/\\b([124]K)\\b/i);
        return m ? m[1].toUpperCase() : null;
      };
      const rows = [...document.querySelectorAll('.batch-container')];
      const entries = [];
      if (rows.length > 0) {
        rows.forEach((row, rowIdx) => {
          const infoEl = row.querySelector('flow-batch-info') || row;
          const fullInfoText = (infoEl.innerText || row.innerText || '').replace(/\\s+/g, ' ').trim();
          const infoText = fullInfoText.length > 420
            ? fullInfoText.slice(0, 180) + ' ... ' + fullInfoText.slice(-220)
            : fullInfoText;
          const tileImg = row.querySelector('flow-image-tile img, flow-grid-tile-container img, img');
          const imgSrc = tileImg ? String(tileImg.getAttribute('src') || '') : '';
          const isUploaded = /已上传的图片|Uploaded image|Uploaded media/i.test(fullInfoText);
          const hasReusePrompt =
            !!row.querySelector('button[aria-label="重复使用提示"], button[aria-label="Reuse prompt"]') ||
            [...row.querySelectorAll('.batch-toolbar mat-icon, .batch-toolbar button')].some((el) =>
              /\\bundo\\b/i.test((el.innerText || '').trim())
            );
          const hasGenMetadata =
            /Nano Banana|Imagen|Veo|\\b[124]K\\b|思考等级|Thinking|展开提示|Expand prompt/i.test(fullInfoText);
          const resolutionTag = parseResTag(fullInfoText.slice(-260)) || parseResTag(fullInfoText);
          const key = imgSrc || ('row:' + rowIdx + ':' + infoText.slice(0, 80));
          const btns = [...row.querySelectorAll(dlSel)];
          btns.forEach((btn, btnIdx) => {
            const r = btn.getBoundingClientRect();
            const vis = isVisible(btn);
            entries.push({
              rowIdx,
              btnIdx,
              domButtonIndex: -1,
              key,
              infoText,
              imgSrc,
              isUploaded,
              hasReusePrompt,
              hasGenMetadata,
              resolutionTag,
              inBatchToolbar: !!btn.closest('.batch-toolbar'),
              button: {
                visible: vis,
                disabled: Boolean(btn.disabled),
                width: Math.round(r.width),
                height: Math.round(r.height),
                x: Math.round(r.x),
                y: Math.round(r.y),
                className: typeof btn.className === 'string' ? btn.className : '',
              },
            });
          });
        });
        return { layout: 'batch-container', entries };
      }

      // Fallback for non-batch-container / legacy gallery layouts
      const allBtns = [...document.querySelectorAll(dlSel)];
      allBtns.forEach((btn, domButtonIndex) => {
        let container = btn.closest('flow-grid-tile-container, flow-tile-container, [role="listitem"], [role="group"]');
        if (!container) {
          let anc = btn.parentElement;
          for (let d = 0; d < 8 && anc && anc.tagName !== 'BODY'; d++) {
            if (anc.querySelector('img') && anc.querySelectorAll(dlSel).length <= 2) {
              container = anc;
              break;
            }
            anc = anc.parentElement;
          }
        }
        const fullInfoText = ((container?.innerText || '').replace(/\\s+/g, ' ').trim());
        const infoText = fullInfoText.length > 420
          ? fullInfoText.slice(0, 180) + ' ... ' + fullInfoText.slice(-220)
          : fullInfoText;
        const tileImg = container ? container.querySelector('img') : null;
        const imgSrc = tileImg ? String(tileImg.getAttribute('src') || '') : '';
        const isUploaded = /已上传的图片|Uploaded image|Uploaded media/i.test(fullInfoText);
        const hasReusePrompt = !!(container && container.querySelector('button[aria-label="重复使用提示"], button[aria-label="Reuse prompt"]'));
        const hasGenMetadata = /Nano Banana|Imagen|Veo|\\b[124]K\\b|思考等级|Thinking|展开提示|Expand prompt/i.test(fullInfoText);
        const resolutionTag = parseResTag(fullInfoText.slice(-260)) || parseResTag(fullInfoText);
        const key = imgSrc || ('btn:' + domButtonIndex + ':' + infoText.slice(0, 80));
        const r = btn.getBoundingClientRect();
        entries.push({
          rowIdx: -1,
          btnIdx: -1,
          domButtonIndex,
          key,
          infoText,
          imgSrc,
          isUploaded,
          hasReusePrompt,
          hasGenMetadata,
          resolutionTag,
          inBatchToolbar: !!btn.closest('.batch-toolbar'),
          button: {
            visible: isVisible(btn),
            disabled: Boolean(btn.disabled),
            width: Math.round(r.width),
            height: Math.round(r.height),
            x: Math.round(r.x),
            y: Math.round(r.y),
            className: typeof btn.className === 'string' ? btn.className : '',
          },
        });
      });
      return { layout: 'fallback', entries };
    })()`,
  );
  return {
    layout: res?.layout || 'fallback',
    entries: Array.isArray(res?.entries) ? res.entries : [],
  };
}

/**
 * Snapshot all currently-present generated gallery keys before submitting a new
 * prompt so we never re-download an older generated item on failure or stall.
 */
export function snapshotGeneratedGallery(page, orcaClient) {
  const { entries } = inspectFlowGalleryDownloads(page, orcaClient);
  const keys = new Set();
  for (const entry of entries) {
    const infoText = String(entry?.infoText || '');
    const isUploaded = Boolean(entry?.isUploaded) || FLOW_UPLOADED_ROW_RE.test(infoText);
    const hasGenSignal =
      Boolean(entry?.hasReusePrompt) ||
      Boolean(entry?.hasGenMetadata) ||
      FLOW_GENERATED_META_RE.test(infoText);
    if (!isUploaded && hasGenSignal && entry?.key) {
      keys.add(entry.key);
    }
  }
  return keys;
}

/**
 * Locate and click the visible download button of the newest eligible generated
 * image row (excluding 0x0 hidden hover buttons, uploaded reference rows, and
 * previously-known items). Never silently swallows click failures.
 */
export function clickLatestGeneratedDownload(
  page,
  orcaClient,
  { excludeKeys = [], expectedResolution = null } = {},
) {
  const scan = inspectFlowGalleryDownloads(page, orcaClient);
  const { candidate, stats } = selectGeneratedDownloadCandidate(scan.entries, {
    excludeKeys,
    expectedResolution,
  });
  if (!candidate) {
    return {
      clicked: false,
      reason: 'NO_NEW_GENERATED_DOWNLOAD_BUTTON',
      layout: scan.layout,
      candidate: null,
      stats,
    };
  }

  const dlSel = FLOW_SELECTORS.downloadButton.join(', ');
  const tagged = orcaClient.evalPage(
    page,
    `(() => {
      const dlSel = ${JSON.stringify(dlSel)};
      const targetRowIdx = ${JSON.stringify(candidate.rowIdx)};
      const targetBtnIdx = ${JSON.stringify(candidate.btnIdx)};
      const targetDomIdx = ${JSON.stringify(candidate.domButtonIndex)};
      const targetKey = ${JSON.stringify(candidate.key)};
      for (const old of document.querySelectorAll('[data-flora-download-target="1"]')) {
        old.removeAttribute('data-flora-download-target');
      }
      const isVisible = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return (
          r.width > 0 &&
          r.height > 0 &&
          cs.display !== 'none' &&
          cs.visibility !== 'hidden' &&
          cs.opacity !== '0' &&
          cs.pointerEvents !== 'none'
        );
      };
      let btn = null;
      const rows = [...document.querySelectorAll('.batch-container')];
      if (rows.length > 0 && targetRowIdx >= 0) {
        // Prefer matching by stable img.src key first in case virtual list shifted indices
        let row = rows.find((r) => {
          const im = r.querySelector('flow-image-tile img, flow-grid-tile-container img, img');
          return im && String(im.getAttribute('src') || '') === targetKey;
        }) || rows[targetRowIdx] || null;
        if (row) {
          const rowBtns = [...row.querySelectorAll(dlSel)];
          const exact = targetBtnIdx >= 0 ? rowBtns[targetBtnIdx] : null;
          btn = (exact && isVisible(exact) && !exact.disabled)
            ? exact
            : rowBtns.find((b) => isVisible(b) && !b.disabled) || null;
        }
      } else if (targetDomIdx >= 0) {
        const allBtns = [...document.querySelectorAll(dlSel)];
        const exact = allBtns[targetDomIdx] || null;
        if (exact && isVisible(exact) && !exact.disabled) btn = exact;
      }
      if (!btn) return { tagged: false };
      btn.scrollIntoView({ block: 'center', inline: 'nearest' });
      btn.setAttribute('data-flora-download-target', '1');
      const r = btn.getBoundingClientRect();
      return {
        tagged: r.width > 0 && r.height > 0,
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      };
    })()`,
  );

  if (!tagged?.tagged) {
    throw new Error(
      `DOM_MISMATCH: GENERATED_DOWNLOAD_BUTTON_NOT_TAGGABLE (key=${candidate.key}, layout=${scan.layout})`,
    );
  }

  try {
    orcaClient.click(page, 'button[data-flora-download-target="1"]');
  } finally {
    try {
      orcaClient.evalPage(
        page,
        `(() => {
          for (const el of document.querySelectorAll('[data-flora-download-target="1"]')) {
            el.removeAttribute('data-flora-download-target');
          }
          return true;
        })()`,
      );
    } catch {
      // best-effort cleanup
    }
  }

  return {
    clicked: true,
    layout: scan.layout,
    candidate,
    rect: tagged.rect || null,
    stats,
  };
}

/**
 * Shared generation wait + fast error-banner exit + visible generated-image
 * download + SHA-256 anti-reference-reuse guard (used by both run-1k and run-2k).
 */
export function waitForGeneratedDownload(
  page,
  orcaClient,
  {
    downloadsDir,
    beforeDownloads,
    excludeKeys = [],
    expectedResolution = null,
    refFileHashes = [],
    minBytes = 50000,
    maxPolls = 50,
    pollIntervalMs = 3000,
    downloadWaitPolls = 12,
    downloadWaitIntervalMs = 1000,
    initialBannerSignature = '',
    sleepImpl = sleepSync,
    onEvent = null,
  } = {},
) {
  const refHashSet = new Set((refFileHashes || []).filter(Boolean));
  const dlBefore = beforeDownloads || listDownloads(downloadsDir);
  const stopSel = FLOW_SELECTORS.stopButton.join(', ');

  let sawGenerating = false;
  let bannerClearedSinceSubmit = !initialBannerSignature;
  let staleBannerPolls = 0;
  let downloadClickAttempts = 0;

  const findNewDownloadFile = () => {
    const dlNow = listDownloads(downloadsDir);
    let newest = null;
    for (const [p, info] of dlNow.entries()) {
      const prev = dlBefore.get(p);
      if ((!prev || info.mtimeMs > prev.mtimeMs) && info.size >= minBytes) {
        if (!newest || info.mtimeMs > newest.mtimeMs) {
          newest = { filePath: p, mtimeMs: info.mtimeMs, size: info.size };
        }
      }
    }
    return newest;
  };

  for (let t = 0; t < maxPolls; t++) {
    sleepImpl(pollIntervalMs);
    const status = checkAuthAndErrors(page, orcaClient);
    const generating = Boolean(
      orcaClient.evalPage(
        page,
        `(() => {
          const sel = ${JSON.stringify(stopSel)};
          return [...document.querySelectorAll(sel)].some((el) => {
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden';
          });
        })()`,
      ),
    );

    if (generating) {
      sawGenerating = true;
      if (!status.generationErr) bannerClearedSinceSubmit = true;
      continue;
    }

    if (!status.generationErr) {
      bannerClearedSinceSubmit = true;
      staleBannerPolls = 0;
    }

    const clickRes = clickLatestGeneratedDownload(page, orcaClient, {
      excludeKeys,
      expectedResolution,
    });

    if (clickRes.clicked) {
      downloadClickAttempts += 1;
      onEvent?.({
        event: 'download_clicked',
        key: clickRes.candidate?.key || null,
        resolutionTag: clickRes.candidate?.resolutionTag || null,
        rect: clickRes.rect || null,
        locatorStats: clickRes.stats,
        attempt: downloadClickAttempts,
      });

      let extraWaits = 0;
      for (let w = 0; w < downloadWaitPolls + extraWaits; w++) {
        sleepImpl(downloadWaitIntervalMs);
        const found = findNewDownloadFile();
        if (found) {
          const dlSha256 = sha256File(found.filePath);
          if (refHashSet.has(dlSha256)) {
            throw new Error(
              `DOWNLOAD_MATCHED_REFERENCE_SHA256: ${path.basename(found.filePath)} matches uploaded reference (${dlSha256.slice(0, 12)})`,
            );
          }
          return {
            filePath: found.filePath,
            size: found.size,
            sha256: dlSha256,
            candidate: clickRes.candidate,
            locatorStats: clickRes.stats,
          };
        }
        if (w === downloadWaitPolls - 1 && extraWaits < 8 && hasInProgressDownloads(downloadsDir)) {
          extraWaits += 4;
        }
      }

      if (downloadClickAttempts >= 3) {
        throw new Error(
          `DOWNLOAD_NOT_RECEIVED: clicked visible generated download button ${downloadClickAttempts} times with no file landed`,
        );
      }
      continue;
    }

    // No new generated item in gallery yet and generation has stopped:
    // fast-fail immediately when Flow shows a generation error or policy banner.
    if (status.generationErr) {
      const freshError =
        sawGenerating ||
        bannerClearedSinceSubmit ||
        status.generationErrSignature !== initialBannerSignature;
      if (freshError || ++staleBannerPolls >= 2) {
        onEvent?.({
          event: 'generation_error_banner',
          kind: status.generationErrKind,
          text: status.generationErrText,
          poll: t + 1,
          sawGenerating,
        });
        const prefix = status.generationErrKind === 'policy_blocked' ? 'FLOW_POLICY_BLOCKED' : 'FLOW_GENERATION_FAILED';
        throw new Error(`${prefix}: ${status.generationErrText || 'generation failed'}`);
      }
    }
  }

  throw new Error('STALLED_OR_TIMEOUT');
}

export function createFlowProject(page, projectName, orcaClient, sleepImpl = sleepSync) {
  ensureMinViewport(page, orcaClient, { sleepImpl });
  orcaClient.goto(page, 'https://flow.google.com/');
  sleepImpl(3200);
  checkAuthAndErrors(page, orcaClient);
  dismissNonAssetModals(page, orcaClient, sleepImpl);

  orcaClient.evalPage(
    page,
    `(() => {
      const tabs = [...document.querySelectorAll('button[role="tab"], [role="tab"]')];
      const projTab = tabs.find(t => /项目|Projects/i.test(t.innerText || '')) || tabs[1];
      if (projTab) projTab.click();
      return tabs.length;
    })()`,
  );
  sleepImpl(1000);

  const clicked = orcaClient.evalPage(
    page,
    `(() => {
      const b = [...document.querySelectorAll('button, a')].find(x =>
        /新建项目|新项目|New project/i.test((x.innerText || '') + ' ' + (x.getAttribute('aria-label') || ''))
      );
      if (b) { b.click(); return (b.innerText || b.getAttribute('aria-label') || 'clicked').trim(); }
      return 'missing';
    })()`,
  );
  if (clicked === 'missing') throw new Error('DOM_MISMATCH: NEW_PROJECT_BUTTON_MISSING');

  let newUrl = null;
  for (let i = 0; i < 25; i++) {
    sleepImpl(800);
    const href = String(orcaClient.evalPage(page, 'location.href') || '');
    if (href.includes('accounts.google.com')) throw new Error('AUTH_EXPIRED');
    const m = href.match(/https:\/\/flow\.google\.com\/project\/[a-z0-9-]+/i);
    if (m) {
      newUrl = m[0];
      break;
    }
  }
  if (!newUrl) throw new Error('DOM_MISMATCH: PROJECT_URL_DID_NOT_CHANGE');
  sleepImpl(1500);

  // Best-effort project rename
  try {
    const focused = orcaClient.evalPage(
      page,
      `(() => {
        const h1 = document.querySelector('navigation h1, nav h1, header h1, h1');
        if (h1) h1.click();
        const inp = document.querySelector('[aria-label="可编辑文本"], input[aria-label*="项目"], input[aria-label*="project" i], input[aria-label*="title" i]');
        if (inp) { inp.focus(); return true; }
        return false;
      })()`,
    );
    if (focused) {
      sleepImpl(250);
      orcaClient.keypress(page, 'Meta+a');
      sleepImpl(100);
      orcaClient.insertText(page, projectName);
      sleepImpl(150);
      orcaClient.keypress(page, 'Enter');
      sleepImpl(400);
    }
  } catch {
    // non-fatal
  }
  return newUrl;
}

export function gotoProjectGallery(page, projectUrl, orcaClient, { forceReload = false, sleepImpl = sleepSync } = {}) {
  ensureMinViewport(page, orcaClient, { sleepImpl });
  const addSel = FLOW_SELECTORS.addAssetButton.join(', ');
  const setSel = FLOW_SELECTORS.settingsTrigger.join(', ');
  const alreadyReady =
    !forceReload &&
    orcaClient.evalPage(
      page,
      `(() => {
        const href = location.href || '';
        if (!href.startsWith(${JSON.stringify(projectUrl)})) return false;
        if (href.includes('/chat')) return false;
        const hasInput = !!document.querySelector('[role=textbox][contenteditable=true], textarea');
        const hasCtrl = !!document.querySelector(${JSON.stringify(addSel)}) || !!document.querySelector(${JSON.stringify(setSel)});
        return hasInput && hasCtrl;
      })()`,
    );
  if (alreadyReady) {
    dismissNonAssetModals(page, orcaClient, sleepImpl);
    sleepImpl(300);
    return;
  }
  orcaClient.goto(page, projectUrl);
  for (let i = 0; i < 35; i++) {
    sleepImpl(500);
    const state = orcaClient.evalPage(
      page,
      `(() => {
        const href = location.href || '';
        if (href.includes('accounts.google.com')) return { authExpired: true };
        const txt = (document.body?.innerText || '').slice(0, 4000);
        if (/verify you are human|unusual traffic|人机验证|captcha/i.test(txt)) return { captcha: true };
        const hasInput = !!document.querySelector('[role=textbox][contenteditable=true], textarea');
        const hasCtrl = !!document.querySelector(${JSON.stringify(addSel)}) || !!document.querySelector(${JSON.stringify(setSel)});
        return { ready: hasInput && hasCtrl, authExpired: false, captcha: false };
      })()`,
    );
    if (state?.captcha) throw new Error('CAPTCHA_DETECTED');
    if (state?.authExpired) throw new Error('AUTH_EXPIRED');
    if (state?.ready) {
      dismissNonAssetModals(page, orcaClient, sleepImpl);
      sleepImpl(800);
      return;
    }
  }
  throw new Error('DOM_MISMATCH: PROJECT_GALLERY_LOAD_TIMEOUT');
}
