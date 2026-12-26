import { deriveClusterKey } from './schema.mjs';

// 单花、花束及其内嵌单花共用同一判定器。每个正则都无跨调用的 lastIndex。
function contactWindow(s) {
  // 先定位 @，避免在长英文段落中反复回溯整个本地部分。
  if (/(?<!\d)1[3-9]\d{9}(?!\d)|(?<!\d)0\d{2,3}-?\d{7,8}(?!\d)|[\w.+-]@[\w-]+\.[\w.-]+|https?:\/\/|www\./u.test(s)) return true;
  const t = s.replace(/[+➕]/gu, '加').replace(/[\s\p{P}\p{S}]+/gu, ' ');
  return /(?:[微薇威] ?[信芯訫]|v ?信|w ?e ?c ?h ?a ?t|q ?q ?号|公 ?众 ?号|二 ?维 ?码)/u.test(t)
    || /(?:加|联系|私聊|搜|找) ?(?:(?:我|个|一下) ?)?(?:v(?! ?i ?p(?![a-z0-9]))|[微薇]|w ?x)/u.test(t)
    || /(?<![a-z0-9])(?:v|w) ?x|(?<![a-z0-9])v(?: ?号| ?id| ?\d{5,}| [a-z][a-z0-9]{2,})/u.test(t)
    || /(?:vx|wx)\s*[:=]|(?:^|[^a-z0-9])v\s*[:=]/u.test(s)
    || /(?<!\d)1 ?[3-9](?: ?\d){9}(?!\d)|(?<!\d)0(?: ?\d){9,11}(?!\d)/u.test(t);
}

export function contact(text) {
  const s = text.normalize('NFKC').toLowerCase().replace(/[\p{Cf}\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu, '');
  return contactWindow(s);
}

const marketing = [
  ['ad-law', '广告法极限词', /全网最低|最便宜|最低价|第一品牌|销量第一|国家级|世界级|顶级|极品|最佳|最好|最强|包治|根治|药到病除/g],
  ['exaggeration', '夸大承诺/危险表述', /绝对安全|绝对|100%|百分百|可食用|无毒无害|完全无毒|包治百病/g],
];
const secretNames = new Set(['apikey', 'api_key', 'visionapikey', 'imageapikey', 'secret', 'authorization']);
const historyKeys = new Set(['qa', 'qaReport', 'history', 'exports', 'approvals', 'rejections', 'latestExport']);
const exactUrl = /^https:\/\/www\.instagram\.com\/p\/([A-Za-z0-9_-]{11})\/(?:\?img_index=[1-9]\d*)?$/;
const exactSha256 = /^[0-9a-f]{64}$/i;
const secretValuePattern = /sk-[A-Za-z0-9_-]{12,}|(?:api[_-]?key|secret[_-]?key|access[_-]?token|appsecret|authorization)\s*[:=]\s*["']?[A-Za-z0-9._-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i;
const code = v => typeof v === 'string' && /^[A-Za-z0-9_-]{11}$/.test(v) && !/^\d+$/.test(v);
const at = (path, ...parts) => path.length === parts.length && parts.every((p, i) => path[i] === p);

function isSha256Slot(path, kind) {
  if (kind === 'job') {
    if (path.length === 3 && path[0] === 'sourceFiles' && Number.isInteger(path[1]) && path[2] === 'sha256') {
      return true;
    }
    if (
      path.length === 4 &&
      path[0] === 'provenance' &&
      path[1] === 'referenceFiles' &&
      Number.isInteger(path[2]) &&
      path[3] === 'sha256'
    ) {
      return true;
    }
    return false;
  }
  if (kind === 'species') {
    if (path.length === 3 && path[0] === 'referenceImages' && Number.isInteger(path[1]) && path[2] === 'sha256') {
      return true;
    }
    if (
      path.length === 4 &&
      path[0] === 'provenance' &&
      path[1] === 'referenceImages' &&
      Number.isInteger(path[2]) &&
      path[3] === 'sha256'
    ) {
      return true;
    }
  }
  return false;
}

function isPrivateAuthorCaptionSlot(path, kind) {
  if (kind !== 'job') return false;
  return (
    at(path, 'authorCaption') ||
    at(path, 'provenance', 'authorCaption') ||
    at(path, 'sourceMeta', 'authorCaption') ||
    at(path, 'provenance', 'sourceMeta', 'authorCaption')
  );
}

// 精确匹配路径段，不接受伪造的 "sourceMeta.postCode" 或字符串下标。
function sourceSlot(path, kind) {
  const nested = kind === 'job' && path[0] === 'newSpecies' && Number.isInteger(path[1]);
  const p = nested ? path.slice(2) : path;
  const parts = p[0] === 'provenance' ? p.slice(1) : p;
  if (kind === 'species' || nested) return at(parts, 'sourcePostCodes') ? 'codes' : null;
  if (at(parts, 'sourceMeta', 'sourcePostCodes')) return 'codes';
  if (at(parts, 'sourceMeta', 'postCode')) return 'code';
  if (at(parts, 'sourceMeta', 'postUrl')) return 'url';
  if (at(parts, 'sourceMeta')) return 'meta';
  return null;
}

/** registry 由调用方从受信批次传入，永不读取被检对象自称的白名单。 */
export function walk(fields, pathSegments = [], scope = {}) {
  const { kind = 'job', registry, config } = scope;
  const issues = [];
  const secrets = [config?.visionApiKey, config?.imageApiKey].filter(v => typeof v === 'string' && v);
  const allowed = (id, platform) => code(id) && (!platform || platform === 'instagram') &&
    (registry ? registry.has(id) : !contact(id));
  function visit(v, path, platform, exempt = false, internal = false) {
    const field = [...pathSegments, ...path].join('.');
    const issue = (type, label, extra) => issues.push({ type, label, field, ...extra });
    if (path.length > 32) return issue('schema', '字段嵌套过深，须人工复核');
    const slot = sourceSlot(path, kind);
    if (slot === 'meta' && (!v || Array.isArray(v) || typeof v !== 'object')) {
      if (v != null) issue('provenance', '来源元数据格式错误');
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      platform = v.platform ?? platform;
      if (slot === 'meta' && v.postCode != null && v.postUrl != null &&
          exactUrl.exec(v.postUrl)?.[1] !== v.postCode) issue('provenance', '原帖短码与链接不一致');
    }
    if (slot === 'codes' && !Array.isArray(v)) issue('provenance', '原帖短码必须为字符串数组');
    if (slot === 'url' || slot === 'code') {
      const id = slot === 'url' && typeof v === 'string' ? exactUrl.exec(v)?.[1] : v;
      exempt = allowed(id, platform) && (slot !== 'url' || typeof v === 'string' && exactUrl.test(v));
      if (!exempt) issue('provenance', '原帖链接或短码校验失败');
    }
    if (typeof v === 'string') {
      if (secrets.some(secret => v.includes(secret)) || secretValuePattern.test(v)) {
        issue('secret-leak', '疑似 API Key 或敏感凭据泄露');
        return;
      }
      if (internal) return;
      if (v.length > 1_000_000) return issue('schema', '文本过长，须人工复核');
      // 私有非导出原帖配文仅跳过公开宣传/联系方式误报，上方密钥与敏感凭据扫描始终强制执行。
      if (isPrivateAuthorCaptionSlot(path, kind)) return;
      const sha256Exempt = isSha256Slot(path, kind) && exactSha256.test(v);
      if (!exempt && !sha256Exempt && contact(v)) issue('contact', '联系方式/站外导流');
      for (const [type, label, regex] of marketing) {
        for (const match of v.matchAll(regex)) issue(type, label, { term: match[0], offset: match.index });
      }
      return;
    }
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const ok = slot === 'codes' && allowed(v[i], platform);
        if (slot === 'codes' && (!Object.hasOwn(v, i) || !ok)) {
          issue('provenance', '原帖短码无效或不在批次中', { field: field + '.' + i });
        }
        visit(v[i], [...path, i], platform, ok, internal);
      }
    } else if (v && typeof v === 'object') {
      for (const [key, child] of Object.entries(v)) {
        if (secretNames.has(key.toLowerCase())) issue('secret-leak', '数据存在敏感字段', { field: field + '.' + key });
        if (/[.[\]]/.test(key) && /postCode|postUrl|sourceMeta|sourcePostCodes|sha256|authorCaption/i.test(key)) {
          issue('provenance', '伪造的来源字段');
        }
        const history = !path.length && historyKeys.has(key);
        const cluster = kind === 'job' && (!path.length || at(path, 'bouquet')) && key === 'clusterKey' &&
          typeof child === 'string' && child === deriveClusterKey(v.form, v.stems, v.materialType);
        visit(child, [...path, key], platform, false, internal || history || cluster);
      }
    }
  }
  visit(fields, [], fields?.sourceMeta?.platform);
  return issues;
}
