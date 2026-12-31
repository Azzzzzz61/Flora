#!/usr/bin/env node
/**
 * Flora Studio 端到端自动化测试（v2 模块 2）
 * 运行：node workbench/tests/run.mjs
 */

import assert from 'node:assert/strict';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { auditDatabase, auditSnapshot } from '../../tools/asset-pipeline/lib/pet-audit.mjs';
import { checkAvalanche } from '../../tools/asset-pipeline/lib/avalanche.mjs';
import { computeBouquetApprovalFingerprint, recomputeCanonicalQaDigest } from '../../tools/asset-pipeline/lib/cloudbase-pack.mjs';
import { contact, walk } from '../shared/compliance.mjs';
import { PET_LABELS, decision } from '../shared/pet-safety.mjs';
import * as schemaModule from '../shared/schema.mjs';
import {
  deriveClusterKey,
  deriveRecipeSummary,
  deriveSpeciesIds,
  deriveStems,
  deriveStemsSummary,
  isSafeRelativeMediaKey,
  normalizeIngredient,
  resolveMaterialType,
  validateBouquet,
  validateFlowerSpecies,
} from '../shared/schema.mjs';
import {
  buildPreviewModel,
  renderPhoneHTML,
  FORM_LABELS as PREVIEW_FORM_LABELS,
  LEGACY_FORM_LABELS as PREVIEW_LEGACY_FORM_LABELS,
  PRIMARY_FORMS as PREVIEW_PRIMARY_FORMS,
  PRIMARY_FORM_LABELS as PREVIEW_PRIMARY_FORM_LABELS,
  SUB_FORM_OPTIONS_BY_PRIMARY as PREVIEW_SUB_FORM_OPTIONS_BY_PRIMARY,
  SUB_FORM_LABELS as PREVIEW_SUB_FORM_LABELS,
  resolvePreviewTaxonomy as previewResolveTaxonomy,
  normalizeFormValue as previewNormalizeFormValue,
  formDisplayLabel as previewFormDisplayLabel,
} from '../web/preview.js';
import { resolveAutoBouquetSizeTier, resolveBouquetSizeTier, resolveBouquetTaxonomy } from '../shared/catalog-algo.mjs';
import { buildDashboardData } from '../server/analytics.mjs';
import { PET_DB_DIGEST, computePetSafety, findPetRecord, reconcilePetRecord, runAutoQA, runSpeciesAutoQa } from '../server/auto-qa.mjs';
import { buildExportBouquet, exportBouquet, validateQaForExport } from '../server/exporter.mjs';
import { depositJobNewSpeciesToLibrary, resolvePublishedCatalog } from '../server/pipeline.mjs';
import * as imageProviderModule from '../server/providers/image.mjs';
import { acquireStudioLock, readStudioLock } from '../server/studio-lock.mjs';
import { startServer } from '../server/index.mjs';
import { createStore, readStudioPrefs } from '../server/store.mjs';
import { createSpeciesStore } from '../server/species-store.mjs';
import { SPECIES_MASTERS_DIR, buildBouquetIngredients } from '../server/catalog.mjs';
import { loadConfig, redactSecrets } from '../server/env.mjs';
import { createFeedbackClient } from '../server/feedback-client.mjs';
import {
  resolveDefaultStudioDataDir,
  resolveExternalStudioDataDir,
  resolveLegacyStudioDataDir,
} from '../server/paths.mjs';
import { extractSpeciesDraft, visionAnalyze } from '../server/providers/vision.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(THIS_DIR, '..', '..');
const WORKBENCH = path.join(ROOT, 'workbench');
const MEDIA_TOOLS = path.join(WORKBENCH, 'server', 'media-tools.py');
const MOCK_IMAGE = path.join(ROOT, 'miniprogram', 'assets', 'mock', 'tiaohua', 'bouquet-marigold-sculpture.jpg');
const MOCK_SPECIES_IMAGE = path.join(ROOT, 'miniprogram', 'assets', 'mock', 'tiaohua', 'species-peony.jpg');
const BRAND_ICON = path.join(ROOT, 'miniprogram', 'assets', 'brand', 'flora-icon.png');

const SECRET_VISION = 'test-vision-secret-9f3a2b1c4d5e6f7a';
const SECRET_IMAGE = 'test-image-secret-7a8b9c0d1e2f3a4b';
const SECRETS = [SECRET_VISION, SECRET_IMAGE];

const FLORA_BASE_IDS = [
  'rose',
  'pieris',
  'peony',
  'eucalyptus',
  'tulip',
  'spiraea',
  'camellia',
  'enkianthus',
  'olive',
  'carnation',
  'hydrangea',
  'nandina',
  'ranunculus',
  'calla',
  'sunflower',
  'lisianthus',
  'orchid',
  'chamomile',
  'rose-cappuccino',
  'rose-carola',
  'delphinium',
  'gypsophila',
  'tweedia',
  'lily',
];

let addedAssertions = 0;
let assertionCount = 0;
let stepCursor = 0;

function check(condition, message) {
  assert.ok(condition, message);
  assertionCount += 1;
}

function checkEqual(actual, expected, message) {
  assert.deepEqual(actual, expected, message);
  assertionCount += 1;
}

function step(title) {
  stepCursor += 1;
  process.stdout.write(`\n[${String(stepCursor).padStart(2, '0')}] ${title}\n`);
}

function info(message) {
  process.stdout.write(`     ${message}\n`);
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function assertNoSecrets(value, label) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of SECRETS) {
    check(!text.includes(secret), `${label} 不应泄露 API Key 原文`);
  }
}

function walkFiles(dir, base = dir) {
  const result = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...walkFiles(full, base));
    else if (entry.isFile()) {
      result.push({
        rel: path.relative(base, full).split(path.sep).join('/'),
        full,
      });
    }
  }
  return result.sort((a, b) => a.rel.localeCompare(b.rel));
}

function collectMediaKeys(value, out = []) {
  if (Array.isArray(value)) {
    value.forEach((item) => collectMediaKeys(item, out));
    return out;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (/imageKey$/i.test(key) && typeof child === 'string') out.push(child);
      else collectMediaKeys(child, out);
    }
  }
  return out;
}

function findKeyPaths(value, predicate, currentPath = '$', out = []) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => findKeyPaths(item, predicate, `${currentPath}[${index}]`, out));
    return out;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (predicate(key, child)) out.push(`${currentPath}.${key}`);
      findKeyPaths(child, predicate, `${currentPath}.${key}`, out);
    }
  }
  return out;
}

function runPython(args) {
  const proc = spawnSync('python3', [MEDIA_TOOLS, ...args], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    throw new Error(`media-tools ${args[0]} 失败：${proc.stderr || proc.stdout}`);
  }
  return JSON.parse(proc.stdout);
}

function auditImage(filePath, kind, expectedWidth, expectedHeight) {
  const args = ['audit-image', '--input', filePath, '--kind', kind];
  if (expectedWidth) args.push('--expected-width', String(expectedWidth));
  if (expectedHeight) args.push('--expected-height', String(expectedHeight));
  return runPython(args);
}

async function failRenameOnce(predicate, run) {
  const rename = fs.renameSync;
  let injected = false;
  fs.renameSync = (from, to) => {
    if (!injected && predicate(from, to)) {
      injected = true;
      throw new Error('injected rename failure');
    }
    return rename(from, to);
  };
  try {
    const result = await run();
    check(injected, '应命中指定的临时目录 rename 故障点');
    return result;
  } finally {
    fs.renameSync = rename;
  }
}

async function requestJson(baseUrl, pathname, options = {}) {
  if (['POST', 'PATCH'].includes(options.method)) {
    const headers = new Headers(options.headers);
    if (!headers.has('Origin')) headers.set('Origin', baseUrl);
    if (!['/api/imports/batch', '/api/jobs/batch-approve'].includes(pathname)) {
      const { body } = await rawRequest(baseUrl, '/api/status');
      headers.set('X-Flora-Studio-Token', body.csrfToken);
    }
    if (options.body == null) headers.set('Content-Type', 'application/json');
    options = { ...options, headers, body: options.body ?? '{}' };
  }
  return rawRequest(baseUrl, pathname, options);
}

async function rawRequest(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status, headers: response.headers, text, body };
}

function jobMediaPaths(dataDir, jobId) {
  const jobDir = path.join(dataDir, 'jobs', jobId);
  return {
    jobDir,
    cover: path.join(jobDir, 'media', 'cover', 'cover.jpg'),
    coverThumb: path.join(jobDir, 'media', 'cover', 'cover-600.jpg'),
    freesia: path.join(jobDir, 'media', 'species', 'freesia.jpg'),
  };
}

function verifyBouquetPackage(pkgDir, expectedBouquetId, expectedUserPrompt, options = {}) {
  const expectNewSpeciesId = options.expectNewSpeciesId || 'freesia';
  for (const rel of [
    'images/cover.jpg',
    'images/cover-600.jpg',
    'bouquet.json',
    'new-species.json',
    'qa-report.json',
    'provenance.json',
  ]) {
    check(fs.existsSync(path.join(pkgDir, rel)), `导出包缺少 ${rel}`);
  }
  check(!fs.existsSync(path.join(pkgDir, 'images', 'spin')), '导出包不应再包含 360° spin 帧目录');
  check(!fs.existsSync(path.join(pkgDir, 'images', 'exploded.jpg')), '导出包不应再包含已下线的爆炸图');

  const coverAudit = auditImage(path.join(pkgDir, 'images', 'cover.jpg'), 'cover');
  check(coverAudit.ok && coverAudit.width === 1200 && coverAudit.height === 1200, '导出 cover.jpg 应为 1200×1200 合规 JPEG');
  const thumbAudit = auditImage(path.join(pkgDir, 'images', 'cover-600.jpg'), 'cover', 600, 600);
  check(thumbAudit.ok && thumbAudit.width === 600 && thumbAudit.height === 600, '导出 cover-600.jpg 应为 600×600');
  if (!options.expectEmptyNewSpecies) {
    const spAudit = auditImage(path.join(pkgDir, 'images', 'species', `${expectNewSpeciesId}.jpg`), 'specimen');
    check(spAudit.ok && spAudit.width === 960 && spAudit.height === 960, '导出新单花应为 960×960 纯白标本图');
  }

  const bouquetText = fs.readFileSync(path.join(pkgDir, 'bouquet.json'), 'utf8');
  const bouquet = JSON.parse(bouquetText);
  const newSpecies = JSON.parse(fs.readFileSync(path.join(pkgDir, 'new-species.json'), 'utf8'));
  const qaReport = JSON.parse(fs.readFileSync(path.join(pkgDir, 'qa-report.json'), 'utf8'));
  const provenance = JSON.parse(fs.readFileSync(path.join(pkgDir, 'provenance.json'), 'utf8'));

  checkEqual(bouquet.id, expectedBouquetId, 'bouquet.json id 应与任务一致');
  check(bouquet.shortName.length <= 10, '导出 shortName 不得超过 10 字');
  check(typeof bouquet.dailyLight === 'boolean', 'bouquet.json 应包含布尔 dailyLight');
  check(!bouquetText.includes('priceMax'), 'bouquet.json 严禁出现 priceMax');
  check(!bouquetText.includes('spinAsset'), 'bouquet.json 严禁出现 spinAsset');
  check(!bouquetText.includes('turntable'), 'bouquet.json 严禁出现 turntable');
  check(!bouquetText.includes('explodedImageKey'), 'bouquet.json 严禁出现 explodedImageKey');
  check(!('wrapping' in (bouquet.recipeSummary || {})), 'bouquet.json recipeSummary 不应含 wrapping');
  check(bouquet.stems.every((stem) => stem.role !== 'wrapping'), 'bouquet.json stems 不应含 wrapping 项');
  check(
    bouquet.stems.every((stem) => !('quantity' in stem) && !('count' in stem)),
    'bouquet.json stems 不应含 quantity 或 count',
  );
  check(
    !/\d+\s*[枝支片扎朵把束]/.test(Object.values(bouquet.recipeSummary || {}).join(' ')),
    'bouquet.json recipeSummary 不应含枝数或数量词',
  );
  checkEqual(findKeyPaths(bouquet, (key) => ['priceMax', 'spin', 'spinAsset', 'channel', 'explodedImageKey'].includes(key)).length, 0, 'bouquet.json 不应残留旧字段');
  const bouquetValidation = validateBouquet(bouquet);
  check(bouquetValidation.valid, `bouquet.json 应通过 BouquetItem Schema：${bouquetValidation.errors.join('; ')}`);
  checkEqual(bouquet.coverImageKey, 'images/cover.jpg', 'coverImageKey 应为包内相对路径');
  const keys = collectMediaKeys(bouquet);
  check(keys.length > 0, 'bouquet.json 应包含媒体键');
  for (const key of keys) {
    check(isSafeRelativeMediaKey(key), `导出媒体键必须为安全相对路径：${key}`);
    check(!path.isAbsolute(key) && !key.split('/').includes('..'), `导出媒体键不得为绝对路径或含 ..：${key}`);
  }
  check(!bouquetText.includes(ROOT), 'bouquet.json 不应含绝对工作目录');
  check(!/\.\.\//.test(bouquetText), 'bouquet.json 不应含 .. 路径穿越片段');

  check(Array.isArray(newSpecies), 'new-species.json 应为数组');
  if (options.expectEmptyNewSpecies) {
    checkEqual(newSpecies.length, 0, 'Flora 基准花束导出包 new-species.json 应为空数组');
  } else {
    const targetNewSpecies = newSpecies.find((sp) => sp.id === expectNewSpeciesId);
    check(Boolean(targetNewSpecies), `new-species.json 应包含 ${expectNewSpeciesId}`);
    checkEqual(targetNewSpecies.imageKey, `images/species/${expectNewSpeciesId}.jpg`, '新单花 imageKey 应为包内相对路径');
    const spValidation = validateFlowerSpecies(targetNewSpecies, { requireImageKey: true });
    check(spValidation.valid, `new-species.json 应通过 FlowerSpecies Schema：${spValidation.errors.join('; ')}`);
  }

  check(qaReport.summary?.canApprove === true, 'qa-report.json canApprove 应为 true');
  check(qaReport.summary?.blocked === 0, 'qa-report.json 不应存在 block');
  check(!qaReport.checks.some((item) => item.id === 'media.spin'), 'qa-report.json 不应存在 360° 检查项');
  check(typeof qaReport.approvedBy === 'string' && qaReport.approvedBy.length > 0, 'qa-report.json 应有签核人');
  check(!Number.isNaN(Date.parse(qaReport.approvedAt)), 'qa-report.json 应有合法签核时间');
  const allFiles = walkFiles(pkgDir);
  const hashEntries = Object.entries(qaReport.fileHashes || {});
  const expectedHashed = allFiles.filter((file) => file.rel !== 'qa-report.json');
  checkEqual(hashEntries.length, expectedHashed.length, 'qa-report.json 应包含除自身外全部导出文件 SHA-256');
  for (const file of expectedHashed) {
    check(typeof qaReport.fileHashes[file.rel] === 'string', `fileHashes 缺少 ${file.rel}`);
    checkEqual(qaReport.fileHashes[file.rel], sha256File(file.full), `${file.rel} SHA-256 应与文件一致`);
  }
  check(!Object.prototype.hasOwnProperty.call(qaReport.fileHashes || {}, 'qa-report.json'), 'qa-report.json 不应写入自引用哈希');

  checkEqual(provenance.bouquetId, expectedBouquetId, 'provenance bouquetId 应一致');
  checkEqual(provenance.userPrompt, expectedUserPrompt, 'provenance 应完整记录 userPrompt');
  check(!Object.prototype.hasOwnProperty.call(provenance, 'channel'), 'provenance 不应再包含 channel 通道字段');
  check(!Object.prototype.hasOwnProperty.call(provenance, 'spin'), 'provenance 不应再包含 spin');
  check(!Object.prototype.hasOwnProperty.call(provenance, 'turntable'), 'provenance 不应再包含 turntable');
  check(provenance.modelProviders?.vision?.provider === 'demo', 'provenance 应记录 vision provider');
  check(provenance.modelProviders?.image?.provider === 'demo', 'provenance 应记录 image provider');
  check(provenance.secretsIncluded === false, 'provenance 应声明未包含密钥');
  const provenanceText = JSON.stringify(provenance);
  check(!provenanceText.includes(ROOT), 'provenance 不应含绝对工作目录');
  check(!provenanceText.includes('/Users/'), 'provenance 不应含本机绝对路径');
  check(!/\.\.\//.test(provenanceText), 'provenance 不应含 .. 路径穿越');
  assertNoSecrets(provenanceText, 'provenance.json');

  for (const secret of SECRETS) {
    for (const file of allFiles) {
      const buf = fs.readFileSync(file.full);
      check(!buf.includes(secret), `导出文件 ${file.rel} 不得包含 API Key 原文`);
    }
  }
  for (const file of allFiles) {
    if (!/\.(json|txt)$/i.test(file.rel)) continue;
    const text = fs.readFileSync(file.full, 'utf8');
    check(!text.includes(ROOT), `导出文本 ${file.rel} 不得包含本机绝对工作目录`);
  }
  return { bouquet, newSpecies, qaReport, provenance, allFiles };
}

function verifySpeciesPackage(pkgDir, expectedSpeciesId, expectedUserPrompt) {
  for (const rel of ['images/specimen.jpg', 'species.json', 'qa-report.json', 'provenance.json']) {
    check(fs.existsSync(path.join(pkgDir, rel)), `单花导出包缺少 ${rel}`);
  }
  const specimenAudit = auditImage(path.join(pkgDir, 'images', 'specimen.jpg'), 'specimen');
  check(
    specimenAudit.ok && specimenAudit.width === 960 && specimenAudit.height === 960,
    '单花导出包 images/specimen.jpg 应为 960×960 纯白底合规 JPEG',
  );
  const speciesText = fs.readFileSync(path.join(pkgDir, 'species.json'), 'utf8');
  const exportedSpecies = JSON.parse(speciesText);
  checkEqual(exportedSpecies.id, expectedSpeciesId, 'species.json id 应一致');
  checkEqual(exportedSpecies.imageKey, 'images/specimen.jpg', 'species.json imageKey 应为包内相对路径');
  const validation = validateFlowerSpecies(exportedSpecies, { requireImageKey: true });
  check(validation.valid, `species.json 应通过 FlowerSpecies Schema：${validation.errors.join('; ')}`);
  check(!speciesText.includes('priceMax'), 'species.json 严禁出现 priceMax');
  check(!speciesText.includes('spinAsset'), 'species.json 严禁出现 spinAsset');

  const provenance = JSON.parse(fs.readFileSync(path.join(pkgDir, 'provenance.json'), 'utf8'));
  checkEqual(provenance.speciesId, expectedSpeciesId, 'provenance speciesId 应一致');
  checkEqual(provenance.userPrompt, expectedUserPrompt, '单花 provenance 应完整记录 userPrompt');
  check(provenance.secretsIncluded === false, '单花 provenance 应声明未包含密钥');
  const provenanceText = JSON.stringify(provenance);
  assertNoSecrets(provenanceText, 'species provenance.json');
  check(!provenanceText.includes(ROOT), '单花 provenance 不应含绝对工作目录');
  check(!provenanceText.includes('/Users/'), '单花 provenance 不应含本机绝对路径');

  const qaReport = JSON.parse(fs.readFileSync(path.join(pkgDir, 'qa-report.json'), 'utf8'));
  check(qaReport.summary?.canApprove === true && qaReport.summary?.blocked === 0, '单花 qa-report 应全绿');
  const allFiles = walkFiles(pkgDir);
  const expectedHashed = allFiles.filter((file) => file.rel !== 'qa-report.json');
  checkEqual(
    Object.keys(qaReport.fileHashes || {}).length,
    expectedHashed.length,
    '单花 qa-report 应包含除自身外全部文件 SHA-256',
  );
  for (const file of expectedHashed) {
    checkEqual(qaReport.fileHashes[file.rel], sha256File(file.full), `单花 ${file.rel} SHA-256 应与文件一致`);
  }
  for (const secret of SECRETS) {
    for (const file of allFiles) {
      check(!fs.readFileSync(file.full).includes(secret), `单花导出文件 ${file.rel} 不得包含 API Key 原文`);
    }
  }
  return { exportedSpecies, provenance, qaReport, allFiles };
}

async function checkFeedbackInbox(tempRoot) {
  step('用户来信同源令牌、云端双因子代理、脱敏与离线降级');
  const keys = ['CLOUDBASE_APIKEY', 'FLORA_PUBLISH_ADMIN_SECRET', 'TENCENT_SECRET_ID',
    'TENCENT_SECRET_KEY', 'TENCENT_SESSION_TOKEN', 'TENCENTCLOUD_SECRETKEY', 'TENCENTCLOUD_SESSIONTOKEN'];
  const credentials = Object.fromEntries(keys.map(k => [k, crypto.randomUUID()]));
  const env = { ...credentials, FLORA_ENV_ID: 'test-feedback', FLORA_ALLOWED_ENVS: 'test-feedback',
    FLORA_STAGING_BUCKET: 'staging', FLORA_PUBLISH_FUNCTION: 'flora-catalog-publish' };
  const hasSecret = str => Object.values(credentials).some(secret => str.includes(secret));
  check(!hasSecret(redactSecrets(JSON.stringify(credentials), env)), 'CloudBase 与腾讯凭据必须完全脱敏');
  const calls = [];
  const row = { id: 'fb_1_x', senderTag: 'u_ba001234', _openid: 'private-id',
    clientMeta: { openid: 'private-id' }, contact: '选填联系', status: 'unread', devNote: '' };
  const counts = { all: 1, unread: 1, read: 0, archived: 0 };
  let offline = false;
  const client = createFeedbackClient({ env, repoRoot: tempRoot, fetchImpl: async (url, init) => {
    if (offline) throw new Error(credentials.TENCENT_SECRET_KEY);
    const { op, input } = JSON.parse(init.body);
    calls.push({ url, op, input, authorized: init.headers.Authorization === 'Bearer ' + credentials.CLOUDBASE_APIKEY &&
      init.headers['X-Flora-Admin-Secret'] === credentials.FLORA_PUBLISH_ADMIN_SECRET });
    const data = op === 'feedback.admin.list'
      ? { items: [row], total: 1, counts, hasMore: false }
      : { ...row, devNote: input.devNote, status: input.status };
    return Response.json({ result: { code: 0, data } });
  } });
  checkEqual(await client.getConfigStatus(), { configured: true }, '配置查询只提供布尔值');
  const options = { port: 0, seed: false, dataDir: path.join(tempRoot, 'feedback-data'),
    distDir: path.join(tempRoot, 'feedback-dist'), env: {}, repoRoot: tempRoot, envPath: path.join(tempRoot, 'missing') };
  const app = await startServer({ ...options, feedbackClient: client });
  try {
    const status = await rawRequest(app.url, '/api/status');
    check(status.body.feedbackConfigured && !hasSecret(status.text), '状态含就绪标识且不得泄露云端凭据');
    const headers = { Origin: app.url, 'Content-Type': 'application/json', 'X-Flora-Studio-Token': status.body.csrfToken };
    const path = '/api/feedback';
    const itemPath = path + '/' + row.id;
    for (const method of ['GET', 'PATCH']) {
      for (const bad of [{ Origin: app.url, 'Content-Type': 'application/json' },
        { ...headers, 'X-Flora-Studio-Token': 'wrong' }, { ...headers, Origin: 'https://foreign.invalid' },
        { ...headers, 'Sec-Fetch-Site': 'cross-site' }]) {
        const res = await rawRequest(app.url, method === 'GET' ? path : itemPath, { method, headers: bad });
        checkEqual(res.status, 403, method + ' 跨源或无有效令牌必须被拒');
        check(!res.text.includes(row.contact), '拒绝响应不可泄露联系方式');
      }
    }
    checkEqual(calls.length, 0, '拒绝访问时不可调用云端');
    const list = await rawRequest(app.url, path + '?category=bug&status=unread&limit=12&offset=0',
      { headers: { 'X-Flora-Studio-Token': status.body.csrfToken } });
    checkEqual(list.status, 200, '同源 GET 仅带有效令牌可查询');
    checkEqual(list.body.counts, counts, '收件箱统计应透传');
    checkEqual(list.body.items[0].senderTag, row.senderTag, '保留匿名标识');
    checkEqual(list.body.items[0].contact, row.contact, '已授权用户可查选填联系');
    checkEqual(list.headers.get('cache-control'), 'no-store', '敏感响应不可缓存');
    checkEqual(calls[0].input, { env: env.FLORA_ENV_ID, category: 'bug', status: 'unread', limit: 12, offset: 0 },
      '查询参数应转换为云端约定类型并携带绑定环境');
    const patch = { status: 'read', devNote: '已跟进' };
    const result = await rawRequest(app.url, itemPath, { method: 'PATCH', headers, body: JSON.stringify(patch) });
    checkEqual(result.status, 200, '同源 PATCH 可更新');
    checkEqual([result.body.item.status, result.body.item.devNote], ['read', '已跟进'], '状态与备注可更新');
    checkEqual(calls[1].input, { ...patch, id: row.id, env: env.FLORA_ENV_ID }, '更新只提交允许的字段');
    checkEqual(calls.map(c => c.op), ['feedback.admin.list', 'feedback.admin.updateStatus'], '只访问来信管理操作');
    check(calls.every(c => c.authorized && c.url.endsWith('/functions/flora-catalog-publish')), '双因子只发到发布函数');
    for (const res of [list, result]) {
      check(!/openid|private-id/i.test(res.text) && !hasSecret(res.text), '来信响应二次递归剥离身份与密钥');
    }
    checkEqual((await rawRequest(app.url, itemPath, { method: 'PATCH', headers,
      body: JSON.stringify({ ...patch, id: 'other' }) })).status, 400, '不可覆盖路径中的目标');
    checkEqual((await rawRequest(app.url, path + '?limit=101', { headers })).status, 400, '拒绝过大的页');
    offline = true;
    const down = await rawRequest(app.url, path, { headers });
    check(down.status === 503 && down.body.configured && !down.body.reachable && !hasSecret(down.text),
      '断网时返回安全的结构化错误');
  } finally {
    await app.close();
  }
  const unconfigured = await startServer(options);
  try {
    const status = await rawRequest(unconfigured.url, '/api/status');
    checkEqual(status.body.feedbackConfigured, false, '未配置时状态明确且不影响 Studio 启动');
    const res = await rawRequest(unconfigured.url, '/api/feedback', {
      headers: { 'X-Flora-Studio-Token': status.body.csrfToken },
    });
    check(res.status === 503 && !res.body.ok && !res.body.configured && !res.body.reachable &&
      res.body.error.includes('未配置'), '无凭据时本地降级');
  } finally {
    await unconfigured.close();
  }
}

function testAutoSizeTiers() {
  const paper = { form: 'korean-bouquet' };
  const six = ['a', 'b', 'c', 'd', 'e', 'f'];
  for (const [sizeSpec, extra, expected] of [
    ['中号 · 约 34×42cm', { shortName: '奶香玫瑰蝶兰束' }, 'standard'],
    ['中号 · 约 34×44cm', { shortName: '冰蓝白玫瑰捧花' }, 'standard'],
    ['小中号 · 32×42', {}, 'standard'], ['中小号 · 32×42', {}, 'standard'],
    ['新娘手捧 · 32×42', {}, 'standard'], ['袖珍 · 32×42', {}, 'handheld'],
    ['迷你 · 26×32', { form: 'mini-bouquet', speciesIds: six }, 'standard'],
    ['迷你 · 25×32', { form: 'mini-bouquet', speciesIds: six }, 'handheld'],
    ['中号 · 28×45', { speciesIds: six }, 'handheld'], ['中号 · 28×46', {}, 'standard'],
    ['中长瀑布 · 26×55', {}, 'standard'], ['中号 · 28×40', { name: '瀑布式捧花' }, 'standard'],
    ['中号 · 30×40', { mainSpeciesIds: ['a', 'b'], accentSpeciesIds: ['b', 'c'] }, 'handheld'],
    ['中号 · 30×40', { stemsSummary: '甲 · 乙 · 丙 · 丁' }, 'standard'],
    ['中号 · 30×40', { form: 'french-bouquet', speciesIds: six }, 'handheld'],
    ['中大号 · 约 42×50cm', { name: '白玫大花束' }, 'grand'],
    ['中大号 · 约 42×52cm', { name: '求婚大圆束' }, 'grand'],
    ['中大号 · 约 38×45cm', { name: '玫瑰轻束', flowers: ['甲', '乙'] }, 'handheld'],
    ['中大号 · 约 38×50cm', { name: '甜筒小束', speciesIds: six }, 'standard'],
    ['中号 · 约 38×45cm', { name: '玫瑰大束' }, 'standard'],
    ['大号 · 44×48', {}, 'grand'], ['大号 · 44×56', {}, 'grand'],
    ['大号 · 44×52', { name: '瀑布手捧' }, 'standard'],
    ['大号 · 30×72', {}, 'standard'], ['中大号 · 44×52', {}, 'standard'],
    ['特大号 · 40×42', {}, 'grand'], ['中号 · 46×52', { form: 'mini-bouquet' }, 'grand'],
    ['中号 · 28×38', { name: '奢华玫瑰' }, 'grand'], ['', {}, 'standard'],
  ]) {
    const item = { ...paper, ...extra, sizeSpec, sizeTierOverride: 'standard' };
    checkEqual(resolveAutoBouquetSizeTier(item), expected, '自动档 ' + sizeSpec + JSON.stringify(extra));
    checkEqual(resolveBouquetSizeTier(item), 'standard', '覆写优先于自动档');
  }
  checkEqual(resolveBouquetTaxonomy({ form: 'table-vase' }).displayFormLabel, '瓶插', '瓶插展示名');
}

async function testSizeTierApi(tempRoot, source) {
  const options = { port: 0, seed: false, dataDir: path.join(tempRoot, 'tiers'),
    distDir: path.join(tempRoot, 'tiers-dist'), env: { FLORA_SKIP_FLORA_BASE: '1' } };
  const app = await startServer(options);
  const job = structuredClone(source);
  const url = '/api/jobs/' + job.id;
  const route = url + '/size-tier';
  const patch = (payload, endpoint = route) => requestJson(app.url, endpoint, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  try {
    job.status = 'published';
    const cover = 'a'.repeat(64);
    const fp = computeBouquetApprovalFingerprint(job, cover);
    job.approvals = [fp];
    app.store.createJob(job);
    app.store.createJob({ id: 'vase', bouquet: { form: 'table-vase', wrappingStyle: 'acrylic-case' } });
    const auto = resolveAutoBouquetSizeTier(job.bouquet);
    for (const value of [undefined, null, '', 'handheld', 'standard', 'grand']) {
      check(validateBouquet({ ...job.bouquet, sizeTierOverride: value }).valid, '合法覆写 ' + value);
    }
    for (const value of [false, 1, ' small ', 'grand ', [], {}]) {
      check(!validateBouquet({ ...job.bouquet, sizeTierOverride: value }).valid, '非法档位必须拒绝');
      checkEqual((await patch({ sizeTierOverride: value })).status, 400, '拒绝非法档位');
    }
    for (const payload of [{}, null, [], { sizeTierOverride: 'grand', petSafe: true }]) {
      checkEqual((await patch(payload)).status, 400, '拒绝缺字段和夹带字段');
    }
    for (const value of ['grand', null]) {
      checkEqual((await patch({ sizeTierOverride: value }, '/api/jobs/vase/size-tier')).status, 400, '非花束不可挪档');
    }
    for (const headers of [{ Origin: app.url }, { Origin: 'https://example.org', 'X-Flora-Studio-Token': app.sessionToken }]) {
      const res = await rawRequest(app.url, route, { method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ sizeTierOverride: 'grand' }) });
      checkEqual(res.status, 403, '校验同源和会话令牌');
    }
    const originalCache = sha256File(app.store.qaCacheFile);
    const failed = await failRenameOnce((from, to) => to === app.store.jobsFile, () => patch({ sizeTierOverride: 'grand' }));
    check(failed.status >= 400, '模拟落盘失败');
    checkEqual(sha256File(app.store.qaCacheFile), originalCache, '失败回滚缓存');
    checkEqual(app.store.getJob(job.id), job, '失败不污染内存');
    let before = null;
    for (const value of ['grand', 'standard', '', 'handheld', null]) {
      const tier = value || auto;
      const response = await patch({ sizeTierOverride: value });
      checkEqual(response.status, 200, '挪档成功');
      const saved = app.store.getJob(job.id);
      const summary = (await requestJson(app.url, '/api/jobs?view=summary&subForm=' + tier)).body;
      checkEqual([summary.total, summary.counts.bySubForm[tier]], [1, 1], '按生效档筛选计数');
      for (const row of [response.body, (await requestJson(app.url, url)).body, summary.rows[0]]) {
        checkEqual([row.sizeTier, row.subForm, row.autoSizeTier, row.sizeTierOverride, row.qaStale],
          [tier, tier, auto, value || null, false], '详情和摘要展示同一档位，预审保持新鲜');
      }
      const dash = (await requestJson(app.url, '/api/dashboard')).body;
      checkEqual(dash.subFormBreakdown.byPrimary.bouquet.items.filter(i => i.count).map(i => i.id), [tier], '看板跟随覆写');
      checkEqual(saved.history.at(-1).action, 'size_tier_updated', '调整留痕');
      checkEqual(JSON.parse(saved.history.at(-1).detail), { before, after: value || null }, '还原审计前后值');
      before = value || null;
      checkEqual(saved.approvals, job.approvals, '挪档保留签核');
      checkEqual(computeBouquetApprovalFingerprint(saved, cover), fp, '挪档和清空不改变指纹');
      const cache = JSON.parse(fs.readFileSync(app.store.qaCacheFile)).entries[job.id];
      checkEqual(cache.jobUpdatedAt, saved.updatedAt, '同步预审时间戳');
      checkEqual(cache.qa, JSON.parse(JSON.stringify(job.qa)), '不重写预审内容');
    }
    check(!Object.hasOwn(app.store.getJob(job.id).bouquet, 'sizeTierOverride'), '恢复自动时省略字段');
    const concurrent = await Promise.all([
      patch({ sizeTierOverride: 'grand' }), patch({ editorialBoost: 2 }, url + '/editorial'),
    ]);
    checkEqual(concurrent.map(r => r.status), [200, 200], '并发主推与挪档请求均成功');
    const saved = app.store.getJob(job.id);
    checkEqual(saved.bouquet, { ...job.bouquet, sizeTierOverride: 'grand', editorialBoost: 2 }, '两条免审通道互不覆盖');
    checkEqual(computeBouquetApprovalFingerprint(saved, cover), fp, '并发调整后签核不变');
    const cache = JSON.parse(fs.readFileSync(app.store.qaCacheFile));
    checkEqual(cache.entries[job.id].jobUpdatedAt, saved.updatedAt, '并发后缓存与主库时间一致');
    cache.entries[job.id].jobUpdatedAt = '2000-01-01T00:00:00.000Z';
    fs.writeFileSync(app.store.qaCacheFile, JSON.stringify(cache));
    const stale = await patch({ sizeTierOverride: null });
    checkEqual([stale.status, stale.body.qaStale], [200, true], '挪档不能将已过期的预审变为有效');
    checkEqual(JSON.parse(fs.readFileSync(app.store.qaCacheFile)).entries[job.id], cache.entries[job.id],
      '过期条目的时间戳与预审内容都不得推进');
  } finally {
    await app.close();
  }
}

async function main() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-studio-test-'));
  const dataDir = path.join(tempRoot, 'data');
  const distDir = path.join(tempRoot, 'dist-packages');
  const mockBefore = sha256File(MOCK_IMAGE);
  const mockSpeciesBefore = sha256File(MOCK_SPECIES_IMAGE);
  const brandIconBefore = sha256File(BRAND_ICON);
  let app = null;
  try {
    step('校验 Schema 纯函数、8 大形态、360°/价格/爆炸图/包装移除与 ASPCA 毒理库');
    check(!('validateBouquetSpinAsset' in schemaModule), 'schema 应彻底移除 BouquetSpinAsset 校验');
    check(!('SPIN_FRAME_COUNTS' in schemaModule), 'schema 应移除 360° 帧常量');
    checkEqual(schemaModule.BOUQUET_FORMS, ['korean-bouquet', 'mini-bouquet', 'french-bouquet', 'hug-bucket', 'gift-box', 'table-vase', 'hand-basket', 'creative-bouquet'], '形态分类应按顺序覆盖 8 项');
    checkEqual(Object.entries(PREVIEW_FORM_LABELS), Object.entries(schemaModule.BOUQUET_FORM_LABELS), '工作台与后端形态顺序及标签一致');
    for (const [form, expected] of Object.entries(schemaModule.LEGACY_FORM_REMAP)) {
      checkEqual(previewNormalizeFormValue(form), expected, '工作台兼容旧形态 ' + form);
    }
    for (const style of ['korean-matte', 'organza-lace', 'french-minimal', 'blindbox-wing']) {
      checkEqual(previewNormalizeFormValue('bouquet', style), schemaModule.normalizeBouquetForm('bouquet', style), '预览手捧按包装映射 ' + style);
    }
    checkEqual(schemaModule.STEM_ROLES, ['main', 'secondary', 'foliage'], '花材角色应仅保留 main/secondary/foliage');
    // FlowerSpecies 可选字段回归：zodiac 与 birthMonth 缺省或空串合法，非空时校验合法性/长度/禁词
    const optionalArchiveSample = {
      id: 'sample-foliage',
      category: 'foliage',
      name: '示例绿枝',
      latin: 'Pieris japonica · 日本马醉木',
      vibe: '常青观叶',
      orb: ['#DAF79A', '#E7F6EE', '#156B40'],
      season: '全年常青观叶',
      peakMonths: [3, 4, 5],
      vaseLife: '水养 2–3 个月',
      careDifficulty: '省心好养',
      scent: '淡清木叶香',
      petSafe: false,
      petLabel: '对猫狗有毒，请高处摆放',
      tags: ['minimal'],
      meaning: '油亮深绿叶枝舒展自然，适合书房长久静置观赏。',
      meaningShort: '静谧守望',
      story: '油亮深绿的窄叶沿着木本枝梢层层舒展，不争艳，只用漫长青绿陪你把日子过慢。',
      giftFor: ['乔迁新居', '书房清供'],
      careSteps: ['去水下叶片并斜剪枝底。', '每三至五天换清水。', '置于散射光通风处。'],
      buyingTips: ['选叶片油亮挺立的枝条。'],
      rescueTips: ['发软时剪去黑口换清水缓养。'],
      vaseStyling: '配厚底高口玻璃瓶留出舒展空间。',
      alternatives: [{ name: '吊钟', hex: '#94AB81' }],
      relatedBouquetIds: [],
    };
    check(
      validateFlowerSpecies(optionalArchiveSample).valid,
      'validateFlowerSpecies 应放行缺省 zodiac 与 birthMonth 的合法花材',
    );
    check(
      validateFlowerSpecies({ ...optionalArchiveSample, zodiac: '', birthMonth: '' }).valid,
      'validateFlowerSpecies 应放行空串 zodiac 与 birthMonth',
    );
    check(
      validateFlowerSpecies({ ...optionalArchiveSample, zodiac: '金牛座 · 天秤座', birthMonth: '六月诞生花' }).valid,
      'validateFlowerSpecies 应放行合法非空 zodiac 与 birthMonth',
    );
    check(
      !validateFlowerSpecies({ ...optionalArchiveSample, zodiac: '无' }).valid,
      'validateFlowerSpecies 应拦截无效占位或过短 zodiac',
    );
    check(
      !validateFlowerSpecies({ ...optionalArchiveSample, birthMonth: '全网最低诞生花' }).valid,
      'validateFlowerSpecies 应拦截含禁词的 birthMonth',
    );
    check(
      !validateFlowerSpecies({ ...optionalArchiveSample, zodiac: 123 }).valid,
      'validateFlowerSpecies 应拦截非字符串 zodiac',
    );
    const sampleIngredients = [
      { role: 'main', speciesId: 'rose', name: '玫瑰', isNewSpecies: false },
      { role: 'secondary', speciesId: 'spiraea', name: '雪柳', isNewSpecies: false },
      { role: 'foliage', speciesId: 'eucalyptus', name: '尤加利', isNewSpecies: false },
    ];
    const normalizedLegacy = normalizeIngredient({
      role: 'main',
      speciesId: 'rose',
      name: '玫瑰',
      vibe: '经典柔粉',
      quantity: '5 枝',
      count: 5,
      countText: '5 枝',
      isNewSpecies: false,
    });
    check(
      normalizedLegacy.name === '玫瑰' &&
        normalizedLegacy.role === 'main' &&
        normalizedLegacy.speciesId === 'rose' &&
        normalizedLegacy.vibe === '经典柔粉' &&
        !('quantity' in normalizedLegacy) &&
        !('count' in normalizedLegacy) &&
        !('countText' in normalizedLegacy),
      'normalizeIngredient 应保留品种/角色/vibe 并剥离历史 quantity/count/countText',
    );
    const derivedStems = deriveStems([normalizedLegacy, ...sampleIngredients.slice(1)]);
    check(
      derivedStems.length === 3 && derivedStems.every((stem) => !('quantity' in stem) && !('count' in stem)),
      'deriveStems 不应编造 quantity 或 count',
    );
    const multiMainRecipe = deriveRecipeSummary([
      { role: 'main', speciesId: 'rose', name: '荔枝玫瑰', quantity: '5 枝', count: 5 },
      { role: 'main', speciesId: 'rose-pink-avalanche', name: '粉红雪山玫瑰', countText: '8 枝' },
      { role: 'secondary', speciesId: 'spiraea', name: '雪柳' },
      { role: 'foliage', speciesId: 'eucalyptus', name: '银叶尤加利' },
    ]);
    checkEqual(
      multiMainRecipe,
      { main: '荔枝玫瑰、粉红雪山玫瑰', secondary: '雪柳', foliage: '银叶尤加利' },
      'deriveRecipeSummary 应按角色用顿号拼接纯品种名且零数量',
    );
    const legacyLeaves = buildBouquetIngredients({
      speciesIds: ['aspidistra-leaf', 'olive', 'noble-fir'],
      recipeSummary: { foliage: '一叶兰 3 片 · 橄榄枝 2 把 · 诺贝松枝 1 扎' },
    });
    checkEqual(legacyLeaves.map((row) => row.name), ['一叶兰', '橄榄枝', '诺贝松枝'], '清除旧叶材数量且保留品种名中的枝');
    for (const name of ['橄榄枝', '诺贝松枝', '一枝黄花', '荔枝玫瑰']) {
      for (const suffix of ['', ' 3–5 枝', '２支', '4朵', ' 1 扎', ' 少量']) {
        checkEqual(normalizeIngredient({ name: name + suffix }).name, name, '仅剥离明确的数量后缀');
      }
    }
    const originalFetch = globalThis.fetch;
    try {
      for (const ingredients of [[], [{ role: 'main', speciesId: 'rose', name: '荔枝玫瑰 5 枝', count: 5 }]]) {
        const output = { ingredients, recipeSummary: { main: '错误摘要 9 枝' } };
        globalThis.fetch = async () => Response.json({ output_text: JSON.stringify(output) });
        const { draft } = await visionAnalyze({ config: { visionProvider: 'openai-compat', visionApiKey: SECRET_VISION } });
        checkEqual(draft.ingredients.length, ingredients.length, '实时识图为空不能回填演示配方');
        checkEqual(draft.recipeSummary.main, ingredients.length ? '荔枝玫瑰' : '—', '忽略模型提供的原始摘要');
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
    const previewModel = buildPreviewModel({
      job: {
        id: 'preview-check',
        ingredients: [
          { role: 'main', speciesId: 'rose', name: '荔枝玫瑰' },
          { role: 'secondary', speciesId: 'spiraea', name: '雪柳' },
        ],
        bouquet: {
          name: '预览测试束',
          shortName: '预览测试束',
          form: 'bouquet',
          badgeText: '应季主推',
          badgeTone: 'blush',
          sizeSpec: '中号',
          vaseLife: '瓶插 5–7 天',
        },
      },
    });
    const previewDetailHtml = renderPhoneHTML(previewModel, { tab: 'detail' }).content;
    check(
      previewDetailHtml.includes('所用花材') &&
        !previewDetailHtml.includes('花材清单') &&
        !previewDetailHtml.includes('花材百科') &&
        !previewDetailHtml.includes('1 枝') &&
        previewModel.stems.every((s) => ['主花', '配花', '叶材'].includes(s.caption)),
      '工作台预览详情页应合并「所用花材」且副标仅显示角色、零数量',
    );
    const missingStemName = validateBouquet({
      stems: [{ ...derivedStems[0], name: '' }],
    });
    check(missingStemName.details.some((e) => e.field === 'stems[0].name'), '非空 stems 仍强制要求单花名称非空');
    const badStemQtyType = validateBouquet({
      stems: [{ ...derivedStems[0], quantity: 5 }],
    });
    check(badStemQtyType.details.some((e) => e.field === 'stems[0].quantity'), '若传入非字符串 quantity 应报错');
    checkEqual(deriveStemsSummary(sampleIngredients), '玫瑰 · 雪柳 · 尤加利', 'stemsSummary 应由花材与叶材派生');
    checkEqual(deriveSpeciesIds(sampleIngredients), ['rose', 'spiraea', 'eucalyptus'], 'speciesIds 应与花材一致');
    const mains = [...sampleIngredients, sampleIngredients[0], { role: 'main', speciesId: ' peony ' }];
    checkEqual(deriveClusterKey('box', mains), 'box::peony+rose', '聚类只取去重、排序后的主花 ID');
    checkEqual(deriveClusterKey('box', mains.toReversed()), 'box::peony+rose', '花材顺序不得影响聚类');
    checkEqual(deriveClusterKey('basket', [
      ...sampleIngredients.slice(1), { role: 'wrapping', speciesId: 'paper' }, { name: '未映射' },
    ]), 'basket::eucalyptus+spiraea', '无主花时只使用全部有效花材 ID');
    for (const [key, values] of Object.entries(schemaModule.CURATION_ENUMS)) {
      check(Object.isFrozen(values), `${key} 枚举应冻结`);
      for (const value of [undefined, null, '', ...values]) {
        check(!validateBouquet({ [key]: value }).details.some((error) => error.field === key), `${key} 应允许缺省和合法枚举`);
      }
      for (const value of ['unknown', false, 0, []]) {
        check(validateBouquet({ [key]: value }).details.some((error) => error.field === key), `${key} 应拒绝非法枚举`);
      }
    }
    checkEqual(schemaModule.MATERIAL_TYPES, ['fresh', 'dried-preserved', 'artificial'], '材质枚举固定为三档');
    check(schemaModule.CURATION_ENUMS.materialType === schemaModule.MATERIAL_TYPES, '策展与材质共用冻结枚举');
    checkEqual(resolveMaterialType({}), 'fresh', '历史未标材质默认鲜花');
    checkEqual(resolveMaterialType({ materialType: 'invalid' }), 'fresh', '未知材质不得豁免植物门禁');
    const fromSource = { sourceMeta: { materialType: 'artificial' } };
    checkEqual(resolveMaterialType(fromSource), 'artificial', '可从来源读取材质');
    const fromJob = { ...fromSource, materialType: 'dried-preserved' };
    checkEqual(resolveMaterialType(fromJob), 'dried-preserved', '任务优先于来源');
    checkEqual(resolveMaterialType({ ...fromJob, bouquet: { materialType: 'fresh' } }), 'fresh', '花束优先于任务');
    checkEqual(deriveClusterKey('box', [], 'artificial'), 'box::artificial', '空仿真花束独立聚类');
    checkEqual(deriveClusterKey('box', [{ name: '纸花' }], 'artificial'), 'box::artificial', '工艺词不得充当植物 ID');
    checkEqual(deriveClusterKey('box', []), 'box::', '历史空聚类键保持原样');
    const qaLevel = (qa, id) => qa.checks.find((item) => item.id === id)?.level;
    for (const materialType of [undefined, 'fresh', 'dried-preserved']) {
      const bouquet = { materialType, petSafe: false, stems: [] };
      check(validateBouquet(bouquet).details.some((e) => e.field === 'stems'), `${materialType} 必须有非空 stems`);
      for (const field of ['name', 'speciesId', 'role']) {
        const invalid = { ...derivedStems[0], [field]: undefined };
        const result = validateBouquet({ ...bouquet, speciesIds: ['rose'], stems: [invalid] });
        check(result.details.some((e) => e.field === `stems[0].${field}`), `${materialType} 缺少 ${field} 必须阻断`);
      }
      const invalidRole = normalizeIngredient({ ...sampleIngredients[1], role: 'invalid' });
      const invalidJob = { ingredients: [invalidRole], bouquet: { ...bouquet, ...schemaModule.deriveBouquetFields([invalidRole]) } };
      checkEqual(qaLevel(runAutoQA(invalidJob), 'catalog.references'), 'block', '非法角色不能默认为配花');
      const banned = runAutoQA({ bouquet, ingredients: [{ ...sampleIngredients[0], vibe: '绝对安全' }],
        sourceNote: '测试', copyrightNote: '测试' });
      checkEqual(qaLevel(banned, 'compliance.content'), 'block', `${materialType} 花材禁用词必须阻断`);
      const empty = runAutoQA({ bouquet, ingredients: [] });
      checkEqual(qaLevel(empty, 'catalog.references'), 'block', `${materialType} 缺单花必须阻断`);
      const unknown = runAutoQA({ bouquet, ingredients: sampleIngredients }, { petSafetyDb: [] });
      checkEqual(qaLevel(unknown, 'pet-safety.aspca'), 'block', `${materialType} 未核实 ASPCA 必须阻断`);
    }
    const conflict = runAutoQA({ bouquet: { plushiePlacement: 'none' }, sourceMeta: { plushiePlacement: 'detached' } });
    checkEqual(conflict.checks.find((c) => c.id === 'plushie.placement').level, 'block', '来源外置标记不可被花束字段掩盖');
    const recipe = deriveRecipeSummary(sampleIngredients);
    check(
      recipe.main === '玫瑰' &&
        recipe.secondary === '雪柳' &&
        recipe.foliage === '尤加利' &&
        !('wrapping' in recipe),
      'recipeSummary 应仅含主花/配花/叶材纯品种名，不含 wrapping 与数量',
    );
    const petDb = JSON.parse(fs.readFileSync(path.join(WORKBENCH, 'shared', 'pet-safety-db.json'), 'utf8'));
    check(Array.isArray(petDb) && petDb.length >= 36, 'pet-safety-db 至少包含 36 种花材');
    for (const item of petDb) {
      check(typeof item.id === 'string' && Array.isArray(item.names) && item.names.length > 0, `毒理库条目 ${item.id} 应含 names`);
      check(typeof item.latin === 'string' && item.source && item.plantEvidence?.scope && item.processing?.kinds.length &&
        Object.values(PET_LABELS).includes(item.petLabel) && Object.entries(decision(item)).every(([k, v]) => item[k] === v),
        item.id + ' 必须有植物证据和加工来源且成品判断一致');
      check(item.petSafe === (item.catSafe && item.dogSafe), `毒理库条目 ${item.id} petSafe 应等于 catSafe && dogSafe`);
      check(typeof item.riskNote === 'string' && item.riskNote.length > 0, `毒理库条目 ${item.id} 应有 riskNote`);
    }
    // 按完整学名独立核验，防止仅凭品种 ID 或中文名命中而漏掉拼写差异。
    const unsafeLatin = [
      'Nerine bowdenii',
      'Abies procera',
      'Hyacinthus orientalis',
      "Paeonia lactiflora 'Bowl of Cream'",
      'Dahlia pinnata',
      'Dahlia × pinnata',
      'Ornithogalum thyrsoides',
      'Thlaspi arvense',
      "Oxypetalum coeruleum 'White'",
      'Prunus serrulata',
      'Santolina chamaecyparissus',
      "Paeonia lactiflora 'Shy Queen'",
      'Trachymene coerulea',
      'Delphinium × belladonna',
      'Stipa tenuissima',
      "Tulipa 'Queensland'",
      'Alstroemeria aurea',
      "Paeonia lactiflora 'Pink Avalanche'",
      'Narcissus × hybridus',
      'Panicum elegans',
      'Iris × hollandica',
      'Campanula medium',
      'Cotinus coggygria',
      'Juniperus × pfitzeriana',
      'Astilbe × arendsii',
      "Tulipa gesneriana 'Crispa'",
      "Nerine bowdenii 'Alba'",
      'Symphyotrichum novi-belgii',
      'Bryophyta spp.',
      'Scabiosa stellata',
      // Shefloral 的有毒及慎用学名。真百合的猫犬结论分开校验。
      'Achillea filipendulina',
      "Aeonium arboreum 'Zwartkop'",
      'Allium giganteum',
      'Allium sphaerocephalon',
      'Allium stipitatum',
      'Alocasia reginula',
      "Amaranthus caudatus 'Velvet Curtain'",
      "Amaranthus caudatus 'Viridis'",
      'Anigozanthos flavidus',
      'Asclepias tuberosa',
      'Begonia maculata',
      'Briza maxima',
      'Caladium bicolor',
      'Carthamus tinctorius',
      'Celastrus orbiculatus',
      'Cosmos atrosanguineus',
      'Cosmos bipinnatus',
      'Cosmos sulphureus',
      'Curcuma alismatifolia',
      "Dianthus barbatus 'Green Trick'",
      'Echinacea purpurea',
      'Fritillaria imperialis',
      'Fritillaria meleagris',
      'Gentiana scabra',
      'Gloriosa superba',
      'Grevillea banksii',
      'Helleborus orientalis',
      'Helleborus × hybridus',
      'Hippeastrum × hybridum',
      'Leucadendron salignum',
      'Matteuccia struthiopteris',
      'Narcissus pseudonarcissus',
      'Pinus thunbergii',
      'Plumeria alba',
      'Rubus fruticosus',
      'Sanguisorba officinalis',
      'Sarracenia purpurea',
      "Scabiosa atropurpurea 'Black Knight'",
      'Setaria viridis',
      'Symphoricarpos albus',
      'Tagetes erecta',
      'Taraxacum officinale',
      'Tillandsia usneoides',
      "Tulipa gesneriana 'Viridiflora'",
      'Vanda coerulea',
      'Veronica spicata',
      'Viburnum opulus',
      'Vitis vinifera',
      'Xerophyllum tenax',
      "Zantedeschia 'Black Star'",
      "Zantedeschia 'Odessa'",
      'Zantedeschia elliottiana',
      "Zantedeschia rehmannii 'Mango'",
      'Zingiber spectabile',
      // @fantakfloral 12 款新增花材中的 11 款非安全学名（含异名及 2 款喷色/染色玫瑰限定学名）。
      'Bupleurum rotundifolium',
      'Cordyline fruticosa',
      'Cordyline terminalis',
      'Cortaderia selloana',
      'Fagus sylvatica',
      'Pennisetum setaceum',
      'Cenchrus setaceus',
      'Renanthera coccinea',
      'Salix matsudana',
      'Sandersonia aurantiaca',
      'Serruria florida',
      "Rosa hybrida 'Black Dyed'",
      "Rosa hybrida 'Blue-Pink Dyed'",
      // @toki_______ 13 款新增花材中的 10 款非安全学名（含异名及 3 款染色/漂白限定学名）。
      "Gerbera jamesonii 'Blue Dyed'",
      "Nephrolepis exaltata 'Bleached'",
      "Lagurus ovatus 'Pink Dyed'",
      'Xerochrysum bracteatum',
      'Helichrysum bracteatum',
      'Banksia hookeriana',
      'Nigella damascena',
      'Livistona chinensis',
      'Astrantia major',
      'Phlox drummondii',
      'Papaver nudicaule',
      // @fleurine.bkk 2 款 B 类新增非安全学名（吸色洋桔梗限定学名隔离 + 牛角瓜/白皇冠花蕾及其基异名）。
      "Eustoma grandiflorum 'Blue Dyed'",
      'Calotropis gigantea',
      'Asclepias gigantea',
      // @starrystudioest_2018 14 款 B 类新增非安全学名（切花白花椰菜 + 13 款吸色/永生/干花/染色限定学名隔离，含雏菊省乘号异名）。
      'Brassica oleracea var. botrytis',
      "Rosa hybrida 'Klein Blue Dyed'",
      "Rosa hybrida 'Preserved Pink'",
      "Rosa hybrida 'Preserved Cream'",
      "Rosa hybrida 'Preserved Gray'",
      "Rosa hybrida 'Preserved Terracotta'",
      "Hydrangea macrophylla 'Preserved White'",
      "Hydrangea macrophylla 'Preserved Crimson'",
      "Gossypium hirsutum 'Dried'",
      "Chrysanthemum × morifolium 'Dried White'",
      "Chrysanthemum morifolium 'Dried White'",
      "Gypsophila paniculata 'Preserved'",
      "Limonium caspia 'Dried'",
      "Cortaderia selloana 'Pink Dyed'",
      "Lagurus ovatus 'Black Dyed'",
    ];
    const safeLatin = [
      'Antirrhinum majus',
      'Celosia cristata',
      'Celosia argentea',
      'Celosia plumosa',
      'Celosia argentea var. plumosa',
      'Echinops ritro',
      'Foeniculum vulgare',
      'Goeppertia insignis',
      'Calathea lancifolia',
      'Calathea insignis',
      'Goeppertia lancifolia',
      'Liriope muscari',
      'Muscari armeniacum',
      'Peperomia argyreia',
      "Rosa 'Eva'",
      "Rosa 'White O'Hara'",
      'Stephanotis floribunda',
      'Zinnia elegans',
      'Zinnia violacea',
    ];
    for (const latin of [...unsafeLatin, ...safeLatin]) {
      const record = findPetRecord('', '', latin, petDb);
      const safe = safeLatin.includes(latin);
      check(
        record && record.catSafe === safe && record.dogSafe === safe && record.petSafe === safe,
        `${latin} 的猫狗安全判定应为 ${safe}`,
      );
    }
    for (const [name, latin] of [['浅粉大丽花', 'Dahlia pinnata'], ['柔粉珊瑚大丽花', 'Dahlia × pinnata']]) {
      const match = reconcilePetRecord('dahlia-pink', name, latin, petDb);
      check(match.record?.id === 'dahlia-pink' && !match.unmatchedFields.length, `${name} 应三字段精确命中`);
    }
    for (const [id, name, latin] of [
      ['peperomia-argyreia', '西瓜皮椒草', 'Peperomia argyreia'],
      ['dandelion-pink-preserved', '干花粉绒蒲公英', 'Taraxacum officinale'],
    ]) {
      const match = reconcilePetRecord(id, name, latin, petDb);
      check(match.record?.id === id && !match.conflict && !match.unmatchedFields.length, `${name} 应三字段精确命中`);
    }
    const dandelion = findPetRecord('', '', 'Taraxacum officinale', petDb);
    check(
      /未见.*无毒/.test(dandelion?.riskNote) && /染色.*干花/.test(dandelion?.riskNote) && /保存/.test(dandelion?.riskNote),
      '蒲公英应区分名录缺少无毒依据与染色干花的保存处理风险',
    );
    const hybridLily = findPetRecord('', '', 'Lilium × hybrida', petDb);
    check(
      hybridLily?.catSafe === false && hybridLily.dogSafe === true && hybridLily.petSafe === false &&
        /剧毒/.test(hybridLily.petLabel) && /肾衰竭/.test(hybridLily.riskNote),
      '真百合对猫剧毒，犬无同类肾毒性，整束不得标为养宠安全',
    );
    check(/犬.*肾损伤/.test(findPetRecord('', '', 'Vitis vinifera', petDb)?.riskNote), '葡萄必须提示犬肾损伤');
    check(/秋水仙碱/.test(findPetRecord('', '', 'Gloriosa superba', petDb)?.riskNote), '嘉兰必须提示秋水仙碱风险');

    // 同一款在不同原稿中出现的完整学名都要登记，但不得自动剥离未知品种后缀。
    for (const [id, name, latins] of [
      ['calla-black', '黑紫马蹄莲', ["Zantedeschia 'Odessa'", "Zantedeschia 'Black Star'"]],
      ['calla-orange', '珊瑚橘马蹄莲', ['Zantedeschia rehmannii', "Zantedeschia rehmannii 'Mango'"]],
      ['amaranthus-green', '翠绿垂丝苋', ['Amaranthus caudatus', "Amaranthus caudatus 'Viridis'"]],
      ['amaranthus-burgundy', '酒红垂丝苋', ['Amaranthus caudatus', "Amaranthus caudatus 'Velvet Curtain'"]],
      ['scabiosa-black', '墨黑松虫草', ["Scabiosa atropurpurea 'Black Knight'"]],
    ]) {
      for (const latin of latins) {
        const match = reconcilePetRecord(id, name, latin, petDb);
        check(match.record?.id === id && !match.unmatchedFields.length, `${id} 与 ${latin} 应三字段精确命中`);
      }
    }
    const unknownCultivar = reconcilePetRecord('scabiosa-black', '墨黑松虫草', "Scabiosa atropurpurea 'Unknown'", petDb);
    check(unknownCultivar.unverifiedLatin && !unknownCultivar.record, '未登记的松虫草品种不得回退到基础种或已知 ID');

    // @fantakfloral 12 款新增花材（10 种 B 类新学名 + 2 款喷色/染色玫瑰）三字段精确命中与临床风险提示回归。
    for (const [id, name, latin, expectedSafe] of [
      ['bupleurum-green', '绿柴胡（黄金柴胡）', 'Bupleurum rotundifolium', false],
      ['cordyline-chocolate', '黑紫朱蕉叶', 'Cordyline fruticosa', false],
      ['cortaderia-pampas', '蒲苇羽穗（芦苇）', 'Cortaderia selloana', false],
      ['echinops-blue', '冰蓝星球（蓝刺头球）', 'Echinops ritro', true],
      ['fagus-autumn-leaf', '秋色山毛榉叶', 'Fagus sylvatica', false],
      ['pennisetum-purple', '紫红狼尾草', 'Pennisetum setaceum', false],
      ['renanthera-red', '火焰兰（红兰花）', 'Renanthera coccinea', false],
      ['salix-curly', '龙柳枝（曲柳）', 'Salix matsudana', false],
      ['sandersonia-red', '红铃铛（染色宫灯百合）', 'Sandersonia aurantiaca', false],
      ['serruria-blushing-bride', '帝王新娘花（羞怯新娘）', 'Serruria florida', false],
      ['rose-black-dyed', '厄瓜多尔黑玫瑰', "Rosa hybrida 'Black Dyed'", false],
      ['rose-blue-pink', '蓝粉渐变碎冰玫瑰', "Rosa hybrida 'Blue-Pink Dyed'", false],
    ]) {
      const match = reconcilePetRecord(id, name, latin, petDb);
      check(
        match.record?.id === id &&
          !match.conflict &&
          !match.unmatchedFields.length &&
          match.record.catSafe === expectedSafe &&
          match.record.dogSafe === expectedSafe &&
          match.record.petSafe === expectedSafe,
        `${id}（${name} / ${latin}）应三字段精确命中且 petSafe=${expectedSafe}`,
      );
      if (!expectedSafe) {
        check(!/友好/.test(match.record.petLabel), `${id} petLabel 严禁标为友好`);
      }
    }
    check(/皂苷/.test(findPetRecord('', '', 'Cordyline fruticosa', petDb)?.riskNote), '黑紫朱蕉叶必须提示皂苷中毒风险');
    const sandersonia = findPetRecord('', '', 'Sandersonia aurantiaca', petDb);
    check(
      /剧毒/.test(sandersonia?.petLabel) && /秋水仙碱/.test(sandersonia?.riskNote),
      '红铃铛（宫灯百合）必须标明剧毒并提示秋水仙碱风险',
    );
    const salixCurly = findPetRecord('', '', 'Salix matsudana', petDb);
    check(
      /水杨苷/.test(salixCurly?.riskNote) && /猫/.test(salixCurly?.riskNote),
      '龙柳枝必须提示柳属水杨苷对猫的敏感中毒风险',
    );
    const pampas = findPetRecord('', '', 'Cortaderia selloana', petDb);
    check(
      /无化学毒性/.test(pampas?.riskNote) && /割伤/.test(pampas?.riskNote) && /干燥|漂白|定型/.test(pampas?.riskNote),
      '蒲苇羽穗应区分鲜活无化学毒性与锯齿割伤/干燥加工风险',
    );
    for (const [id, name, latin] of [
      ['rose-black-dyed', '厄瓜多尔黑玫瑰', "Rosa hybrida 'Black Dyed'"],
      ['rose-blue-pink', '蓝粉渐变碎冰玫瑰', "Rosa hybrida 'Blue-Pink Dyed'"],
    ]) {
      const rec = findPetRecord(id, name, latin, petDb);
      check(
        /本种/.test(rec?.riskNote) && /喷色|染色/.test(rec?.riskNote),
        `${id} 应区分玫瑰本种无毒与化学喷色/染色涂层误食风险`,
      );
      // 若上游误传裸 Rosa hybrida，必须触发字段冲突并红灯拦截，绝不可误放为 petSafe=true。
      const driftMatch = reconcilePetRecord(id, name, 'Rosa hybrida', petDb);
      check(driftMatch.conflict && !driftMatch.record, `${id} 若误传裸 Rosa hybrida 必须报冲突拦截`);
      const driftQa = runAutoQA(
        { bouquet: { petSafe: true }, ingredients: [{ speciesId: id, name, latin: 'Rosa hybrida' }] },
        { petSafetyDb: petDb },
      );
      const driftGate = driftQa.checks.find((item) => item.id === 'pet-safety.aspca');
      check(!driftQa.computedPetSafe && driftGate?.level === 'block', `${id} 误传裸 Rosa hybrida 不得放行 petSafe=true`);
    }
    // 普通未染色 Rosa hybrida 花材必须继续零冲突命中 rose 安全记录（保护既有 537 束与无毒玫瑰）。
    for (const [id, name] of [
      ['rose-pink-spray', '浅粉多头泡泡玫瑰'],
      ['rose-red-spray', '红泡泡多头花园玫瑰'],
      ['rose-yellow-bubble', '金黄泡泡多头玫瑰'],
    ]) {
      const safeRose = reconcilePetRecord(id, name, 'Rosa hybrida', petDb);
      check(
        safeRose.record?.id === 'rose' && !safeRose.conflict && safeRose.record.petSafe === true,
        `普通未染色玫瑰 ${id}（Rosa hybrida）应继续无冲突命中 rose 安全记录`,
      );
    }

    // @toki_______ 13 款新增花材（10 种独立新学名 + 3 款化学染色/漂白限定学名）三字段精确命中、隔离防冲突与临床风险回归。
    for (const [id, name, latin, expectedSafe] of [
      ['gerbera-blue-dyed', '染蓝非洲菊', "Gerbera jamesonii 'Blue Dyed'", false],
      ['fern-bleached', '漂白干花山苏蕨叶', "Nephrolepis exaltata 'Bleached'", false],
      ['lagurus-pink-dyed', '染粉兔尾草', "Lagurus ovatus 'Pink Dyed'", false],
      ['helichrysum-dried', '干花麦秆菊', 'Xerochrysum bracteatum', false],
      ['banksia-dried', '干花班克木', 'Banksia hookeriana', false],
      ['celosia-plumosa-orange', '羽状橘色鸡冠花', 'Celosia argentea', true],
      ['nigella-blue', '蓝雾黑种草', 'Nigella damascena', false],
      ['zinnia-orange', '橘色百日菊', 'Zinnia elegans', true],
      ['calathea-lancifolia-leaf', '响尾蛇竹芋叶', 'Goeppertia insignis', true],
      ['palm-spear-dried', '干花扇叶葵', 'Livistona chinensis', false],
      ['astrantia-white', '白星芹', 'Astrantia major', false],
      ['phlox-cream', '奶杏福禄考', 'Phlox drummondii', false],
      ['poppy-iceland-orange', '橘色冰岛虞美人', 'Papaver nudicaule', false],
    ]) {
      const match = reconcilePetRecord(id, name, latin, petDb);
      check(
        match.record?.id === id &&
          !match.conflict &&
          !match.unmatchedFields.length &&
          match.record.catSafe === expectedSafe &&
          match.record.dogSafe === expectedSafe &&
          match.record.petSafe === expectedSafe,
        `${id}（${name} / ${latin}）应三字段精确命中且 petSafe=${expectedSafe}`,
      );
      if (!expectedSafe) {
        check(!/友好/.test(match.record.petLabel), `${id} petLabel 严禁标为友好`);
      }
    }
    check(
      /大马士革宁|Damascenine/i.test(findPetRecord('', '', 'Nigella damascena', petDb)?.riskNote) &&
        /皂苷/.test(findPetRecord('', '', 'Nigella damascena', petDb)?.riskNote),
      '蓝雾黑种草必须提示毛茛科生物碱（大马士革宁）及皂苷风险',
    );
    check(
      /异喹啉|生物碱/.test(findPetRecord('', '', 'Papaver nudicaule', petDb)?.riskNote) &&
        /中枢神经|嗜睡/.test(findPetRecord('', '', 'Papaver nudicaule', petDb)?.riskNote),
      '橘色冰岛虞美人必须提示罂粟科生物碱及中枢神经毒性风险',
    );
    check(
      /Phlox subulata/.test(findPetRecord('', '', 'Phlox drummondii', petDb)?.riskNote) &&
        /跨种/.test(findPetRecord('', '', 'Phlox drummondii', petDb)?.riskNote),
      '奶杏福禄考必须明确区分 ASPCA 仅收录 Phlox subulata 且不跨种外推',
    );
    check(
      /未收录/.test(findPetRecord('', '', 'Xerochrysum bracteatum', petDb)?.riskNote) &&
        /干花/.test(findPetRecord('', '', 'Xerochrysum bracteatum', petDb)?.riskNote),
      '干花麦秆菊应注明 ASPCA 未收录及干花总苞/加工风险',
    );
    check(
      /未收录/.test(findPetRecord('', '', 'Banksia hookeriana', petDb)?.riskNote) &&
        /干花/.test(findPetRecord('', '', 'Banksia hookeriana', petDb)?.riskNote),
      '干花班克木应注明 ASPCA 未收录及干花木质花柱/加工风险',
    );
    check(
      /未单列/.test(findPetRecord('', '', 'Livistona chinensis', petDb)?.riskNote) &&
        /干花/.test(findPetRecord('', '', 'Livistona chinensis', petDb)?.riskNote),
      '干花扇叶葵应注明 ASPCA 未单列及干花修剪/漂白加工风险',
    );
    check(
      /伞形科/.test(findPetRecord('', '', 'Astrantia major', petDb)?.riskNote) &&
        /未收录/.test(findPetRecord('', '', 'Astrantia major', petDb)?.riskNote),
      '白星芹应注明伞形科及 ASPCA 未收录保守原则',
    );
    // 勘误回归：lace-flower（Ammi majus）不再误占「白星芹」，与 astrantia-white（Astrantia major）各归其位且零冲突。
    const laceCheck = reconcilePetRecord('lace-flower', '白色蕾丝花', 'Ammi majus', petDb);
    check(
      laceCheck.record?.id === 'lace-flower' &&
        !laceCheck.conflict &&
        !laceCheck.record.names.includes('白星芹'),
      'lace-flower 应保留 4 个规范别名且不再包含误植的「白星芹」',
    );
    // 3 款染色/漂白花材隔离回归：误传裸原种学名必须触发冲突并阻断 petSafe=true，同时不破坏原有安全同种。
    for (const [id, name, qualifiedLatin, bareLatin, riskRegex] of [
      ['gerbera-blue-dyed', '染蓝非洲菊', "Gerbera jamesonii 'Blue Dyed'", 'Gerbera jamesonii', /本种.*染/],
      ['fern-bleached', '漂白干花山苏蕨叶', "Nephrolepis exaltata 'Bleached'", 'Nephrolepis exaltata', /本种.*漂白/],
      ['lagurus-pink-dyed', '染粉兔尾草', "Lagurus ovatus 'Pink Dyed'", 'Lagurus ovatus', /染色.*干花/],
    ]) {
      const rec = findPetRecord(id, name, qualifiedLatin, petDb);
      check(riskRegex.test(rec?.riskNote || ''), `${id} 应明确说明染色/漂白工艺风险`);
      const driftMatch = reconcilePetRecord(id, name, bareLatin, petDb);
      check(driftMatch.conflict && !driftMatch.record, `${id} 若误传裸学名 ${bareLatin} 必须报冲突拦截`);
      const driftQa = runAutoQA(
        { bouquet: { petSafe: true }, ingredients: [{ speciesId: id, name, latin: bareLatin }] },
        { petSafetyDb: petDb },
      );
      const driftGate = driftQa.checks.find((item) => item.id === 'pet-safety.aspca');
      check(!driftQa.computedPetSafe && driftGate?.level === 'block', `${id} 误传裸学名 ${bareLatin} 不得放行 petSafe=true`);
    }
    // 普通未染色非洲菊与鲜排草必须继续零冲突命中原安全记录（保护 A 类与历史花束）。
    for (const [id, name, latin, expectedRecordId] of [
      ['gerbera-burgundy', '酒红黑心非洲菊', 'Gerbera jamesonii', 'gerbera-cream'],
      ['gerbera-magenta', '玫粉非洲菊', 'Gerbera jamesonii', 'gerbera-cream'],
      ['gerbera-orange', '亮橘非洲菊', 'Gerbera jamesonii', 'gerbera-cream'],
      ['gerbera-yellow', '明黄非洲菊', 'Gerbera jamesonii', 'gerbera-cream'],
      ['sword-fern', '排草', 'Nephrolepis exaltata', 'sword-fern'],
    ]) {
      const safeOrig = reconcilePetRecord(id, name, latin, petDb);
      check(
        safeOrig.record?.id === expectedRecordId && !safeOrig.conflict && safeOrig.record.petSafe === true,
        `天然未染色/漂白花材 ${id}（${latin}）应继续无冲突命中 ${expectedRecordId} 安全记录`,
      );
    }

    // @fleurine.bkk 2 款 B 类新花材（化学吸色洋桔梗限定学名隔离 + 夹竹桃科白皇冠花蕾/牛角瓜）三字段精确命中与防漂移回归。
    for (const [id, name, latin, expectedSafe] of [
      ['lisianthus-blue-dyed', '雾蓝吸色洋桔梗', "Eustoma grandiflorum 'Blue Dyed'", false],
      ['calotropis-white', '白皇冠花蕾', 'Calotropis gigantea', false],
      ['calotropis-white', '牛角瓜', 'Calotropis gigantea', false],
      ['calotropis-white', '白皇冠花蕾', 'Asclepias gigantea', false],
    ]) {
      const match = reconcilePetRecord(id, name, latin, petDb);
      check(
        match.record?.id === id &&
          !match.conflict &&
          !match.unmatchedFields.length &&
          match.record.catSafe === expectedSafe &&
          match.record.dogSafe === expectedSafe &&
          match.record.petSafe === expectedSafe,
        `${id}（${name} / ${latin}）应三字段精确命中且 petSafe=${expectedSafe}`,
      );
      check(!/友好/.test(match.record.petLabel), `${id} petLabel 严禁标为友好`);
    }
    const calotropisRec = findPetRecord('', '', 'Calotropis gigantea', petDb);
    check(
      /夹竹桃科/.test(calotropisRec?.riskNote || '') &&
        /乳汁/.test(calotropisRec?.riskNote || '') &&
        /强心苷/.test(calotropisRec?.riskNote || '') &&
        /cardiac glycosides/i.test(calotropisRec?.riskNote || '') &&
        /心律失常/.test(calotropisRec?.riskNote || ''),
      '白皇冠花蕾（Calotropis gigantea）必须注明夹竹桃科、乳汁与强心苷类心律失常毒性风险',
    );
    // 勘误与防串扰回归：tweedia（Oxypetalum coeruleum）不再误占「牛角瓜」，与 calotropis-white（Calotropis gigantea）互不串扰。
    const tweediaClean = reconcilePetRecord('tweedia', '蓝星花', 'Oxypetalum coeruleum', petDb);
    check(
      tweediaClean.record?.id === 'tweedia' &&
        !tweediaClean.conflict &&
        !tweediaClean.record.names.includes('牛角瓜') &&
        tweediaClean.record.names.length === 4,
      'tweedia 应保留 4 个规范蓝星花别名且不再误占「牛角瓜」',
    );
    const tweediaCross = reconcilePetRecord('tweedia', '牛角瓜', 'Oxypetalum coeruleum', petDb);
    check(
      tweediaCross.conflict && !tweediaCross.record,
      'tweedia 若传入已归还 calotropis-white 的「牛角瓜」别名必须触发冲突拦截',
    );
    const calotropisCross = reconcilePetRecord('calotropis-white', '蓝星花', 'Calotropis gigantea', petDb);
    check(
      calotropisCross.conflict && !calotropisCross.record,
      'calotropis-white 若误传「蓝星花」别名必须触发冲突拦截，确保与 tweedia 互不串扰',
    );
    // 化学吸色洋桔梗隔离回归：误传裸原种学名 Eustoma grandiflorum 必须触发冲突并阻断 petSafe=true，绝不可借天然洋桔梗漂白。
    const dyedLisianthusRec = findPetRecord('lisianthus-blue-dyed', '雾蓝吸色洋桔梗', "Eustoma grandiflorum 'Blue Dyed'", petDb);
    check(
      /本种/.test(dyedLisianthusRec?.riskNote || '') && /吸色|染色/.test(dyedLisianthusRec?.riskNote || ''),
      'lisianthus-blue-dyed 应区分洋桔梗本种无毒与人工吸色/染色残留风险',
    );
    const lisianthusDrift = reconcilePetRecord('lisianthus-blue-dyed', '雾蓝吸色洋桔梗', 'Eustoma grandiflorum', petDb);
    check(lisianthusDrift.conflict && !lisianthusDrift.record, 'lisianthus-blue-dyed 误传裸学名 Eustoma grandiflorum 必须报冲突拦截');
    const lisianthusDriftQa = runAutoQA(
      {
        bouquet: { petSafe: true },
        ingredients: [{ speciesId: 'lisianthus-blue-dyed', name: '雾蓝吸色洋桔梗', latin: 'Eustoma grandiflorum' }],
      },
      { petSafetyDb: petDb },
    );
    const lisianthusDriftGate = lisianthusDriftQa.checks.find((item) => item.id === 'pet-safety.aspca');
    check(
      !lisianthusDriftQa.computedPetSafe && lisianthusDriftGate?.level === 'block',
      'lisianthus-blue-dyed 误传裸学名 Eustoma grandiflorum 不得放行 petSafe=true',
    );
    // 天然洋桔梗全色系必须继续零冲突命中 petSafe=true（绝不被吸色洋桔梗污染），且同束混用时判定清晰分离。
    for (const [id, name, latin, expectedRecordId] of [
      ['lisianthus', '奶白洋桔梗', 'Eustoma grandiflorum', 'lisianthus'],
      ['lisianthus-pink', '浅粉重瓣洋桔梗', 'Eustoma grandiflorum', 'lisianthus'],
      ['lisianthus-purple', '深紫重瓣洋桔梗', 'Eustoma grandiflorum', 'lisianthus'],
      ['lisianthus-chocolate', '焦糖黑巧洋桔梗', 'Eustoma grandiflorum', 'lisianthus'],
      ['lisianthus-purple-edge', '紫边洋桔梗', 'Eustoma grandiflorum', 'lisianthus-purple-edge'],
      ['lisianthus-green', '浅绿洋桔梗', "Eustoma grandiflorum 'Arena Green'", 'lisianthus-green'],
      ['lisianthus-peach', '香槟粉洋桔梗', "Eustoma grandiflorum 'Rosanne'", 'lisianthus-peach'],
    ]) {
      const naturalLisianthus = reconcilePetRecord(id, name, latin, petDb);
      check(
        naturalLisianthus.record?.id === expectedRecordId &&
          !naturalLisianthus.conflict &&
          naturalLisianthus.record.catSafe === true &&
          naturalLisianthus.record.dogSafe === true &&
          naturalLisianthus.record.petSafe === true,
        `天然洋桔梗 ${id}（${latin}）应继续无冲突命中 ${expectedRecordId} 安全记录`,
      );
    }
    const mixedLisianthusSafety = computePetSafety(
      [
        { role: 'main', speciesId: 'lisianthus-blue-dyed', name: '雾蓝吸色洋桔梗', latin: "Eustoma grandiflorum 'Blue Dyed'" },
        { role: 'secondary', speciesId: 'lisianthus', name: '奶白洋桔梗', latin: 'Eustoma grandiflorum' },
      ],
      petDb,
      [],
    );
    check(
      mixedLisianthusSafety.conflicts.length === 0 &&
        mixedLisianthusSafety.unknownSpecies.length === 0 &&
        mixedLisianthusSafety.computedPetSafe === false &&
        mixedLisianthusSafety.records.find((r) => r.speciesId === 'lisianthus')?.petSafe === true &&
        mixedLisianthusSafety.records.find((r) => r.speciesId === 'lisianthus-blue-dyed')?.petSafe === false,
      '同一束同时含天然洋桔梗与雾蓝吸色洋桔梗时应零冲突且准确分离判定',
    );
    // @fleurine.bkk 7 款 A 类新单花在 277 条毒理库下零冲突命中既有权威记录。
    for (const [id, name, latin, expectedRecordId, expectedSafe] of [
      ['rose-yellow', '明黄切花玫瑰', 'Rosa hybrida', 'rose', true],
      ['hydrangea-lavender', '丁香紫绣球', 'Hydrangea macrophylla', 'hydrangea', false],
      ['carnation-yellow', '奶黄康乃馨', 'Dianthus caryophyllus', 'carnation', false],
      ['gerbera-pink', '樱粉非洲菊', 'Gerbera jamesonii', 'gerbera-cream', true],
      ['stock-pink', '浅粉紫罗兰', 'Matthiola incana', 'stock', false],
      ['rose-moab', '摩洛哥赤陶玫瑰', 'Rosa hybrida', 'rose', true],
      ['rose-quicksand', '流沙裸粉玫瑰', 'Rosa hybrida', 'rose', true],
    ]) {
      const aMatch = reconcilePetRecord(id, name, latin, petDb);
      check(
        aMatch.record?.id === expectedRecordId &&
          !aMatch.conflict &&
          aMatch.record.petSafe === expectedSafe,
        `@fleurine.bkk A 类新单花 ${id}（${latin}）应无冲突命中 ${expectedRecordId}（petSafe=${expectedSafe}）`,
      );
    }

    // @starrystudioest_2018 14 款 B 类新花材与 1 款 A 类新花材三字段精确命中、临床/加工风险及防漂移隔离回归。
    check(petDb.length >= 291, 'pet-safety-db 增补 @starrystudioest_2018 14 款 B 类后应至少包含 291 条记录');
    for (const [id, name, latin] of [
      ['cauliflower-white', '切花白花椰菜', 'Brassica oleracea var. botrytis'],
      ['rose-klein-blue-dyed', '克莱因蓝吸色玫瑰', "Rosa hybrida 'Klein Blue Dyed'"],
      ['rose-preserved-pink', '浅粉永生玫瑰', "Rosa hybrida 'Preserved Pink'"],
      ['rose-preserved-cream', '奶白香槟永生玫瑰', "Rosa hybrida 'Preserved Cream'"],
      ['rose-preserved-gray', '雾灰蓝永生玫瑰', "Rosa hybrida 'Preserved Gray'"],
      ['rose-preserved-terracotta', '焦糖橘永生玫瑰', "Rosa hybrida 'Preserved Terracotta'"],
      ['hydrangea-preserved-white', '漂白永生绣球', "Hydrangea macrophylla 'Preserved White'"],
      ['hydrangea-preserved-crimson', '酒红永生绣球', "Hydrangea macrophylla 'Preserved Crimson'"],
      ['cotton-boll-dried', '干花棉花枝', "Gossypium hirsutum 'Dried'"],
      ['daisy-dried-white', '干花白雏菊', "Chrysanthemum × morifolium 'Dried White'"],
      ['daisy-dried-white', '干花白雏菊', "Chrysanthemum morifolium 'Dried White'"],
      ['gypsophila-preserved', '干花永生满天星', "Gypsophila paniculata 'Preserved'"],
      ['limonium-dried', '干花情人草', "Limonium caspia 'Dried'"],
      ['cortaderia-pampas-pink-dyed', '染粉芦苇羽穗', "Cortaderia selloana 'Pink Dyed'"],
      ['lagurus-black-dyed', '炭黑染兔尾草', "Lagurus ovatus 'Black Dyed'"],
    ]) {
      const match = reconcilePetRecord(id, name, latin, petDb);
      check(
        match.record?.id === id &&
          !match.conflict &&
          !match.unmatchedFields.length &&
          match.record.catSafe === false &&
          match.record.dogSafe === false &&
          match.record.petSafe === false,
        `@starrystudioest_2018 B 类 ${id}（${name} / ${latin}）应三字段精确命中且 petSafe=false`,
      );
      check(!/友好/.test(match.record.petLabel), `${id} petLabel 严禁标为友好`);
    }
    // @starrystudioest_2018 1 款 A 类新单花（cosmos-orange）应零冲突继承 cosmos-yellow 保守结论 false。
    const cosmosOrangeMatch = reconcilePetRecord('cosmos-orange', '橘色黄秋英', 'Cosmos sulphureus', petDb);
    check(
      cosmosOrangeMatch.record?.id === 'cosmos-yellow' &&
        !cosmosOrangeMatch.conflict &&
        cosmosOrangeMatch.record.catSafe === false &&
        cosmosOrangeMatch.record.dogSafe === false &&
        cosmosOrangeMatch.record.petSafe === false,
      '@starrystudioest_2018 A 类新单花 cosmos-orange（Cosmos sulphureus）应无冲突命中 cosmos-yellow（petSafe=false）',
    );
    // 关键临床与加工风险说明回归。
    const cauliflowerRec = findPetRecord('cauliflower-white', '切花白花椰菜', 'Brassica oleracea var. botrytis', petDb);
    check(
      cauliflowerRec?.reasonCode === 'unknown' && cauliflowerRec.source === 'Flora' &&
        /证据/.test(cauliflowerRec.riskNote) && !/ASPCA/.test(cauliflowerRec.riskNote) &&
        /保鲜剂|农残/.test(cauliflowerRec?.riskNote || ''),
      'cauliflower-white 应写清 同种证据不足和切花保鲜/农残风险',
    );
    const cottonRec = findPetRecord('cotton-boll-dried', '干花棉花枝', "Gossypium hirsutum 'Dried'", petDb);
    check(
      cottonRec?.plantEvidence.refs[0].organization === 'MSD Veterinary Manual' && /棉酚|gossypol/i.test(cottonRec?.riskNote || '') &&
        /异物|梗阻/.test(cottonRec?.riskNote || '') &&
        /干花/.test(cottonRec?.riskNote || ''),
      'cotton-boll-dried 应写清棉酚（gossypol）、纤维异物梗阻与干花加工风险',
    );
    for (const [id, name, latin] of [
      ['hydrangea-preserved-white', '漂白永生绣球', "Hydrangea macrophylla 'Preserved White'"],
      ['hydrangea-preserved-crimson', '酒红永生绣球', "Hydrangea macrophylla 'Preserved Crimson'"],
    ]) {
      const rec = findPetRecord(id, name, latin, petDb);
      check(
        rec?.plantEvidence.refs[0].organization === 'NCSU' && /生氰苷|cyanogenic/i.test(rec?.riskNote || '') && /保鲜/.test(rec?.riskNote || ''),
        `${id} 应注明绣球生氰苷毒性及漂白/染色保鲜加工风险`,
      );
    }
    check(
      /除虫菊酯|pyrethrins/i.test(findPetRecord('', '', "Chrysanthemum × morifolium 'Dried White'", petDb)?.riskNote || '') &&
        /干花/.test(findPetRecord('', '', "Chrysanthemum × morifolium 'Dried White'", petDb)?.riskNote || ''),
      'daisy-dried-white 应注明菊属除虫菊酯毒性及干花加工风险',
    );
    for (const id of ['gypsophila', 'gypsophila-pink', 'gypsophila-preserved']) {
      const r = petDb.find(item => item.id === id);
      check(r.petSafe === false && r.plantEvidence.cat === 'unknown' && r.plantEvidence.dog === 'unknown'
        && r.plantEvidence.refs[0].latin === 'Gypsophila elegans' && /无毒.*胃肠不适.*paniculata/.test(r.riskNote)
        && !/皂苷|轻毒/.test(r.riskNote + r.petLabel), id + ' 不可跨种推论');
      if (id.endsWith('preserved')) check(r.reasonCode === 'processing' && /永生保鲜/.test(r.riskNote), '永生满天星加工风险');
    }
    // 吸色/永生/干花严格防漂移隔离回归：误传裸原种学名必须触发冲突并阻断 petSafe=true。
    for (const [id, name, qualifiedLatin, bareLatin, riskRegex] of [
      ['rose-klein-blue-dyed', '克莱因蓝吸色玫瑰', "Rosa hybrida 'Klein Blue Dyed'", 'Rosa hybrida', /玫瑰属.*吸色.*加工/],
      ['rose-preserved-pink', '浅粉永生玫瑰', "Rosa hybrida 'Preserved Pink'", 'Rosa hybrida', /玫瑰属.*永生.*加工/],
      ['rose-preserved-cream', '奶白香槟永生玫瑰', "Rosa hybrida 'Preserved Cream'", 'Rosa hybrida', /玫瑰属.*永生.*加工/],
      ['rose-preserved-gray', '雾灰蓝永生玫瑰', "Rosa hybrida 'Preserved Gray'", 'Rosa hybrida', /玫瑰属.*永生.*加工/],
      ['rose-preserved-terracotta', '焦糖橘永生玫瑰', "Rosa hybrida 'Preserved Terracotta'", 'Rosa hybrida', /玫瑰属.*永生.*加工/],
      ['hydrangea-preserved-white', '漂白永生绣球', "Hydrangea macrophylla 'Preserved White'", 'Hydrangea macrophylla', /漂白.*保鲜/],
      ['hydrangea-preserved-crimson', '酒红永生绣球', "Hydrangea macrophylla 'Preserved Crimson'", 'Hydrangea macrophylla', /保鲜.*染色/],
      ['daisy-dried-white', '干花白雏菊', "Chrysanthemum × morifolium 'Dried White'", 'Chrysanthemum × morifolium', /除虫菊酯.*干花/],
      ['gypsophila-preserved', '干花永生满天星', "Gypsophila paniculata 'Preserved'", 'Gypsophila paniculata', /风干|保鲜/],
      ['limonium-dried', '干花情人草', "Limonium caspia 'Dried'", 'Limonium caspia', /本种.*干花/],
      ['cortaderia-pampas-pink-dyed', '染粉芦苇羽穗', "Cortaderia selloana 'Pink Dyed'", 'Cortaderia selloana', /染粉.*干燥/],
      ['lagurus-black-dyed', '炭黑染兔尾草', "Lagurus ovatus 'Black Dyed'", 'Lagurus ovatus', /炭黑.*染色干花/],
    ]) {
      const rec = findPetRecord(id, name, qualifiedLatin, petDb);
      check(riskRegex.test(rec?.riskNote || ''), `${id} 应明确说明吸色/永生/干花/染色加工风险`);
      const driftMatch = reconcilePetRecord(id, name, bareLatin, petDb);
      check(driftMatch.conflict && !driftMatch.record, `${id} 若误传裸学名 ${bareLatin} 必须触发冲突拦截`);
      const driftQa = runAutoQA(
        { bouquet: { petSafe: true }, ingredients: [{ speciesId: id, name, latin: bareLatin }] },
        { petSafetyDb: petDb },
      );
      const driftGate = driftQa.checks.find((item) => item.id === 'pet-safety.aspca');
      check(!driftQa.computedPetSafe && driftGate?.level === 'block', `${id} 误传裸学名 ${bareLatin} 不得放行 petSafe=true`);
    }
    // 天然 rose / limonium / hydrangea / cortaderia / gypsophila 必须零串扰、保持原权威裁决。
    for (const [id, name, latin, expectedRecordId, expectedSafe] of [
      ['rose', '玫瑰', 'Rosa hybrida', 'rose', true],
      ['rose-avalanche', '白雪山玫瑰', "Rosa 'Avalanche'", 'rose-avalanche', true],
      ['rose-moab', '摩洛哥赤陶玫瑰', 'Rosa hybrida', 'rose', true],
      ['rose-quicksand', '流沙裸粉玫瑰', 'Rosa hybrida', 'rose', true],
      ['limonium-purple', '紫色情人草', 'Limonium caspia', 'limonium-purple', true],
      ['hydrangea', '雾蓝绣球', 'Hydrangea macrophylla', 'hydrangea', false],
      ['hydrangea-white', '纯白绣球', 'Hydrangea macrophylla', 'hydrangea-white', false],
      ['cortaderia-pampas', '蒲苇羽穗（芦苇）', 'Cortaderia selloana', 'cortaderia-pampas', false],
      ['gypsophila', '白色满天星', 'Gypsophila paniculata', 'gypsophila', false],
    ]) {
      const natMatch = reconcilePetRecord(id, name, latin, petDb);
      check(
        natMatch.record?.id === expectedRecordId &&
          !natMatch.conflict &&
          natMatch.record.catSafe === expectedSafe &&
          natMatch.record.dogSafe === expectedSafe &&
          natMatch.record.petSafe === expectedSafe,
        `天然花材 ${id}（${latin}）应零污染命中 ${expectedRecordId}（petSafe=${expectedSafe}）`,
      );
    }
    // 同束混用天然与加工花材（天然玫瑰 + 吸色/永生玫瑰；天然情人草 + 干花情人草）应零冲突且准确分离判定。
    const mixedRoseProcessedSafety = computePetSafety(
      [
        { role: 'main', speciesId: 'rose', name: '玫瑰', latin: 'Rosa hybrida' },
        { role: 'main', speciesId: 'rose-klein-blue-dyed', name: '克莱因蓝吸色玫瑰', latin: "Rosa hybrida 'Klein Blue Dyed'" },
        { role: 'secondary', speciesId: 'rose-preserved-pink', name: '浅粉永生玫瑰', latin: "Rosa hybrida 'Preserved Pink'" },
      ],
      petDb,
      [],
    );
    check(
      mixedRoseProcessedSafety.conflicts.length === 0 &&
        mixedRoseProcessedSafety.unknownSpecies.length === 0 &&
        mixedRoseProcessedSafety.computedPetSafe === false &&
        mixedRoseProcessedSafety.records.find((r) => r.speciesId === 'rose')?.petSafe === true &&
        mixedRoseProcessedSafety.records.find((r) => r.speciesId === 'rose-klein-blue-dyed')?.petSafe === false &&
        mixedRoseProcessedSafety.records.find((r) => r.speciesId === 'rose-preserved-pink')?.petSafe === false,
      '同一束同时含天然玫瑰与吸色/永生玫瑰时应零冲突且准确分离判定',
    );
    const mixedLimoniumSafety = computePetSafety(
      [
        { role: 'secondary', speciesId: 'limonium-purple', name: '紫色情人草', latin: 'Limonium caspia' },
        { role: 'secondary', speciesId: 'limonium-dried', name: '干花情人草', latin: "Limonium caspia 'Dried'" },
      ],
      petDb,
      [],
    );
    check(
      mixedLimoniumSafety.conflicts.length === 0 &&
        mixedLimoniumSafety.unknownSpecies.length === 0 &&
        mixedLimoniumSafety.computedPetSafe === false &&
        mixedLimoniumSafety.records.find((r) => r.speciesId === 'limonium-purple')?.petSafe === true &&
        mixedLimoniumSafety.records.find((r) => r.speciesId === 'limonium-dried')?.petSafe === false,
      '同一束同时含天然情人草与干花情人草时应零冲突且准确分离判定',
    );

    for (const latin of [
      'Bryophyta spp.', 'Nerine bowdenii', 'Alstroemeria aurea',
      'Lilium × hybrida', 'Vitis vinifera', 'Gloriosa superba', "Zantedeschia 'Odessa'",
      'Taraxacum officinale',
      'Bupleurum rotundifolium', 'Cordyline fruticosa', 'Cortaderia selloana',
      'Fagus sylvatica', 'Pennisetum setaceum', 'Renanthera coccinea',
      'Salix matsudana', 'Sandersonia aurantiaca', 'Serruria florida',
      "Rosa hybrida 'Black Dyed'", "Rosa hybrida 'Blue-Pink Dyed'",
      "Gerbera jamesonii 'Blue Dyed'", "Nephrolepis exaltata 'Bleached'", "Lagurus ovatus 'Pink Dyed'",
      'Xerochrysum bracteatum', 'Banksia hookeriana', 'Nigella damascena',
      'Livistona chinensis', 'Astrantia major', 'Phlox drummondii', 'Papaver nudicaule',
      "Eustoma grandiflorum 'Blue Dyed'", 'Calotropis gigantea',
      'Brassica oleracea var. botrytis',
      "Rosa hybrida 'Klein Blue Dyed'",
      "Rosa hybrida 'Preserved Pink'",
      "Rosa hybrida 'Preserved Cream'",
      "Rosa hybrida 'Preserved Gray'",
      "Rosa hybrida 'Preserved Terracotta'",
      "Hydrangea macrophylla 'Preserved White'",
      "Hydrangea macrophylla 'Preserved Crimson'",
      "Gossypium hirsutum 'Dried'",
      "Chrysanthemum × morifolium 'Dried White'",
      "Gypsophila paniculata 'Preserved'",
      "Limonium caspia 'Dried'",
      "Cortaderia selloana 'Pink Dyed'",
      "Lagurus ovatus 'Black Dyed'",
    ]) {
      const ingredients = [{ latin: "Rosa 'Eva'" }, { latin }];
      const qa = runAutoQA({ bouquet: { petSafe: true }, ingredients }, { petSafetyDb: petDb });
      const gate = qa.checks.find((item) => item.id === 'pet-safety.aspca');
      check(!qa.computedPetSafe && gate?.level === 'block', `含 ${latin} 的混合花束不可宣称养宠安全`);
    }

    {
      step('核对 @flooverish 三种月季的栽培品种、别名与加工隔离');
      for (const [speciesId, name, latin] of [
        ['rose-cocotte', '可爱瓷玫瑰', "Rosa 'Cocotte'"],
        ['rose-strawberry-macaron', '草莓杏仁饼多头玫瑰', "Rosa 'Strawberry Macaron'"],
        ['rose-mansfield-park', '曼斯菲尔德公园多头玫瑰', "Rosa 'Mansfield Park'"],
        ['rose-mansfield-park', '酷皮玫瑰', "Rosa 'Mansfield Park'"],
      ]) {
        const { record, unmatchedFields } = reconcilePetRecord(speciesId, name, latin, petDb);
        check(record?.id === speciesId && !unmatchedFields.length && record.plantEvidence.taxonId === latin &&
          record.plantEvidence.refs.some(ref => ref.organization === 'ASPCA' && ref.scope === 'genus' &&
            ref.latin === 'Rosa Species' && ref.animals === 'cat,dog'), name + ' 应精确命中本品种与蔷薇属证据');
        const item = { role: 'main', speciesId, name, latin };
        check(record.petSafe === true && computePetSafety([item], petDb).computedPetSafe === true &&
          deriveStems([item])[0].petSafe === true, name + ' 天然鲜切分卡和整束均应友好');
        for (const kind of ['dyed', 'preserved', 'sprayed', 'bleached']) {
          const processing = { kinds: [kind], verified: true };
          const processed = { ...item, processing, petSafe: true };
          check(deriveStems([processed])[0].petSafe === false &&
            computePetSafety([processed], petDb).computedPetSafe === false &&
            computePetSafety([item], petDb, [{ id: speciesId, name, latin, processing }]).computedPetSafe === false,
            name + ' 明细或内嵌单花标记 ' + kind + ' 时不得继承天然友好结论');
        }
        for (const material of ['dried-preserved', 'artificial']) {
          check(!computePetSafety([item], petDb, [], material).computedPetSafe, name + ' 非鲜切材质不得放行');
        }
      }
      for (const name of ['沙漠玫瑰', '圣诞玫瑰', '非洲玫瑰', '海棠', '铁筷子（圣诞玫瑰）', '斑点竹节秋海棠叶']) {
        check(!findPetRecord('', name, '', petDb)?.petSafe &&
          reconcilePetRecord('rose-cocotte', name, "Rosa 'Cocotte'", petDb).conflict,
          name + ' 不得凭相近名称或冒用月季编号与学名获得友好标');
      }
    }

    {
      step('核对 Fafa 与 Bloom & Box 的 11 款花材、同种证据和成品判定');
      const greenRose = { role: 'secondary', speciesId: 'rose-super-green', name: '绿瓣花园玫瑰', latin: "Rosa 'Super Green'" };
      for (const [speciesId, name, latin, kind, parent] of [
        ['anthurium-silver-sprayed', '银色喷色安祖花', "Anthurium andraeanum 'Silver Sprayed'", 'sprayed', 'anthurium-red'],
        ['carnation-black-dyed', '暗黑染色康乃馨', "Dianthus caryophyllus 'Black Dyed'", 'dyed', 'carnation'],
        ['orchid-charcoal-dyed', '黑灰吸色蝴蝶兰', "Phalaenopsis hybrida 'Charcoal Dyed'", 'dyed', 'orchid-pink'],
        ['anthurium-rose-gold-painted', '玫瑰金喷色安祖花', "Anthurium andraeanum 'Rose Gold Painted'", 'sprayed', 'anthurium-red'],
        ['asparagus-plumosus-black-dyed', '炭黑染蓬莱松', "Asparagus plumosus 'Black Dyed'", 'dyed', 'asparagus-setaceus'],
      ]) {
        const r = findPetRecord(speciesId, name, latin, petDb);
        const natural = petDb.find(row => row.id === parent);
        check(r?.id === speciesId && r.inheritsFrom === parent && r.processing.verified, name + ' 应绑定加工记录与正确母本');
        checkEqual(r.processing.kinds, [kind], name + ' 工艺不可漂移');
        checkEqual(r.plantEvidence, natural.plantEvidence, name + ' 仅共享植物本体证据');
        const orchid = speciesId === 'orchid-charcoal-dyed';
        checkEqual([r.catSafe, r.dogSafe, r.petSafe, r.reasonCode, natural.petSafe],
          [false, false, false, orchid ? 'processing' : 'toxic', orchid], name + ' 工艺和原种分别裁决');
        const item = { role: 'main', speciesId, name, latin, petSafe: true };
        const mixed = computePetSafety([greenRose, item], petDb);
        check(!mixed.computedPetSafe && !mixed.conflicts.length && !mixed.unknownSpecies.length &&
          mixed.riskySpecies.length === 1 && mixed.riskySpecies[0].speciesId === speciesId &&
          deriveStems([item])[0].petSafe === false, name + ' 不得借天然花材或手填标记放行');
        for (const drift of [{ latin: natural.latin }, { processing: { kinds: ['fresh'], verified: true } }]) {
          const result = computePetSafety([{ ...item, ...drift }], petDb);
          check(!result.computedPetSafe && result.conflicts.length === 1, name + ' 裸学名或伪报鲜切应冲突');
        }
        const qa = runAutoQA({ bouquet: { petSafe: true }, ingredients: [item] }, { petSafetyDb: petDb });
        check(qa.checks.some(c => c.id === 'pet-safety.aspca' && c.level === 'block'), name + ' 须阻断错误友好标');
      }
      for (const [speciesId, name, latin, scope, cat, dog, reason] of [
        ['anthurium-yellow', '奶黄安祖花', 'Anthurium andraeanum', 'species', 'toxic', 'toxic', 'toxic'],
        ['arachnis-leopard', '豹纹蜘蛛兰', 'Arachnis flos-aeris', 'unknown', 'unknown', 'unknown', 'unknown'],
        ['lily-asiatic-yellow', '鹅黄亚洲百合', 'Lilium asiaticum', 'genus', 'toxic', 'nonToxic', 'toxic'],
        ['ozothamnus-pink', '淡粉米花', 'Ozothamnus diosmifolius', 'unknown', 'unknown', 'unknown', 'unknown'],
        ['pittosporum-variegated', '花叶海桐枝', "Pittosporum tenuifolium 'Variegatum'", 'otherSpecies', 'unknown', 'unknown', 'unknown'],
        [greenRose.speciesId, greenRose.name, greenRose.latin, 'genus', 'nonToxic', 'nonToxic', null],
      ]) {
        const { record, unmatchedFields } = reconcilePetRecord(speciesId, name, latin, petDb);
        check(record && !unmatchedFields.length && record.processing.verified, name + ' 三字段应精确命中');
        const e = record.plantEvidence;
        checkEqual([e.scope, e.cat, e.dog, record.processing.kinds, record.reasonCode],
          [scope, cat, dog, ['fresh'], reason], name + ' 不得跨种套用证据');
        const item = { role: 'main', speciesId, name, latin };
        const safe = reason === null;
        checkEqual([record.petSafe, deriveStems([item])[0].petSafe, computePetSafety([item], petDb).computedPetSafe],
          [safe, safe, safe], name + ' 成品、分卡和整束应一致');
        if (speciesId === 'lily-asiatic-yellow') {
          check(record.petLabel === PET_LABELS.catDanger && /花粉.*花瓶水.*急性肾衰竭/.test(record.riskNote) &&
            e.refs.some(ref => ref.organization === 'ASPCA' && ref.latin === 'Lilium species'), '亚洲百合须保留猫最高风险警示');
        }
        if (scope === 'otherSpecies') check(e.refs[0].latin === 'Pittosporum tobira', '海桐无毒记录仅供异种对照');
        if (safe) check(e.refs.some(ref => ref.organization === 'ASPCA' && ref.latin === 'Rosa Species'), '天然绿瓣玫瑰须有蔷薇属证据');
      }
      for (const kind of ['dyed', 'sprayed', 'unknown']) {
        const processing = { kinds: [kind], verified: true };
        check(!computePetSafety([{ ...greenRose, processing }], petDb).computedPetSafe &&
          !computePetSafety([greenRose], petDb, [{ ...greenRose, id: greenRose.speciesId, processing }]).computedPetSafe,
          '绿瓣玫瑰加工或工艺存疑时不得继承天然友好标');
      }
      const bucket = computePetSafety([greenRose,
        { role: 'secondary', speciesId: 'dianthus-green-trick', name: '绿球石竹', latin: "Dianthus barbatus 'Green Trick'" },
        { role: 'foliage', speciesId: 'pittosporum-variegated', name: '花叶海桐枝', latin: "Pittosporum tenuifolium 'Variegatum'" },
      ], petDb);
      checkEqual([bucket.computedPetSafe, bucket.riskySpecies.map(row => row.reasonCode)],
        [false, ['toxic', 'unknown']], 'bloombox-072 仍有绿球石竹和花叶海桐枝两项独立风险');
    }

    {
      step('核对加工变体、天然同种、旧分卡和材质伪装');
      const rose = petDb.find(r => r.id === 'rose-avalanche');
      const ingredientOf = r => ({ role: 'main', speciesId: r.id, name: r.names[0], latin: r.latin });
      const roseItem = ingredientOf(rose);
      const natural = { ingredients: [roseItem], bouquet: { ...schemaModule.deriveBouquetFields([roseItem]), petSafe: true } };
      const petGate = job => runAutoQA(job).checks.find(c => c.id === 'pet-safety.aspca');
      check(petGate(natural).level === 'pass', '天然白雪山保持友好');
      for (const id of ['rose-royal-blue', 'orchid-blue', 'rose-mint', 'rose-ice-blue']) {
        const r = petDb.find(item => item.id === id);
        const variant = ingredientOf(r);
        const mixed = computePetSafety([roseItem, variant]);
        check(mixed.records[0].petSafe && mixed.records[1].petSafe === false && !mixed.conflicts.length &&
          !mixed.computedPetSafe && mixed.riskySpecies[0].riskLevel === 'processing' && r.reasonCode === 'processing'
          && !/有毒|剧毒|严禁|食用级/.test(r.petLabel + r.riskNote), id + ' 禁止加工风险冒充植物毒性');
        check(petGate({ ingredients: [variant], bouquet: { petSafe: true } }).level === 'block', id + ' 不可发友好标');
        check(!findPetRecord('', '', r.latin)?.petSafe, id + ' 裸学名不得直接返回友好');
        const stale = { ...variant, petSafe: true, petLabel: PET_LABELS.friendly };
        const [stem] = deriveStems([stale], { catalog: [{ ...stale, id }] });
        check(!stem.petSafe && stem.petLabel === r.petLabel, '陈旧明细和母库不能覆盖当前判定');
      }
      for (const fake of [
        { ...roseItem, speciesId: 'new-dried', name: '未知干花' }, { ...roseItem, name: '新喷色玫瑰' },
        { ...roseItem, latin: rose.latin + ' · 喷色' }, { ...roseItem, speciesId: '' },
        { ...roseItem, processing: { kinds: ['dried'], verified: true } },
        { ...roseItem, materialType: 'dried-preserved' }, { latin: 'Rosa hybrida' },
      ]) check(!computePetSafety([fake]).computedPetSafe, '未知或加工商品不能按裸学名继承安全');
      check(!findPetRecord('', '风铃草', '')?.petSafe && !findPetRecord('bells-of-ireland', '贝壳花', 'Moluccella laevis').petSafe &&
        reconcilePetRecord('bells-of-ireland', '风铃草', 'Campanula spp.').conflict, '历史错配词条隔离');
      for (const materialType of ['dried-preserved', 'artificial']) {
        for (const mixed of [
          { ...natural, bouquet: { ...natural.bouquet, materialType } },
          { ...natural, sourceMeta: { materialType }, bouquet: { ...natural.bouquet, materialType: 'fresh' } },
        ]) check(petGate(mixed).level === 'block', '材质被伪装为 fresh 也要阻断');
      }
      const staleOncidium = { ...ingredientOf(petDb.find(r => r.id === 'oncidium-yellow')), petSafe: true, petLabel: PET_LABELS.friendly };
      const [correctStem] = deriveStems([staleOncidium]);
      check(correctStem.petSafe === false && correctStem.petLabel === PET_LABELS.unknown, '跳舞兰分卡从 DB 重建');
      const staleJob = { ingredients: [ingredientOf(petDb.find(r => r.id === 'oncidium-yellow'))],
        bouquet: { petSafe: false, stems: [correctStem] } };
      check(petGate(staleJob).level === 'pass', '正确跳舞兰警示无冲突');
      for (const change of [{ petSafe: true }, { petLabel: PET_LABELS.friendly }, { petLabel: '未知旧标' }]) {
        const changed = structuredClone(staleJob);
        Object.assign(changed.bouquet.stems[0], change);
        check(petGate(changed).level === 'block', '陈旧分卡阻断');
        assert.throws(() => buildExportBouquet(changed), /分卡/, '旧 QA 不得覆盖导出复检');
      }
      const recipes = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/asset-pipeline/fixtures/avalanche.json'), 'utf8'));
      checkEqual(checkAvalanche(recipes, petDb), { natural: 123, sprayed: 2, conflicts: 0 }, '125 束白雪山同学名真实配方');
      info('历史配方天然 123 束、喷色 2 束，125 束身份冲突为 0');
      for (const [code, mutate] of [
        ['STRUCTURE', r => { r.version = 0; }], ['DUPLICATE_ID', r => { r.id = 'rose'; }],
        ['ALIAS_COLLISION', r => { r.names.push('玫瑰'); }], ['PROCESSING', r => { r.processing.kinds = ['fresh']; }],
        ['INHERITANCE', r => { r.inheritsFrom = r.id; }], ['INHERITANCE', r => { r.inheritsFrom = 'orchid'; }],
        ['DECISION', r => { r.reasonCode = 'toxic'; }], ['EVIDENCE', r => { r.plantEvidence.refs = []; }],
      ]) {
        const copy = structuredClone(petDb);
        mutate(copy.find(r => r.id === 'rose-ice-blue'));
        const errors = [];
        auditDatabase(copy, kind => errors.push(kind));
        check(errors.includes(code), code + ' 变异样本必须触发门禁');
      }
      for (const [id, kind, parent] of [
        ['rose-ice-blue', 'sprayed', 'rose-avalanche'], ['rose-mint', 'sprayed', 'rose'],
        ['rose-royal-blue', 'dyed', 'rose'], ['orchid-blue', 'dyed', 'orchid'],
      ]) {
        const variant = petDb.find(r => r.id === id);
        checkEqual([variant.processing.kinds, variant.inheritsFrom], [[kind], parent], id + ' 固定工艺和母本');
        for (const fake of ['fresh', kind === 'dyed' ? 'sprayed' : 'dyed']) {
          const copy = structuredClone(petDb);
          const row = copy.find(r => r.id === id);
          row.processing.kinds = [fake];
          const errors = [];
          auditDatabase(copy, (code, target) => { if (target === id) errors.push(code); });
          check(errors.includes('PROCESSING'), id + ' 工艺篡改必须独立报告 PROCESSING');
          Object.assign(row, { catSafe: true, dogSafe: true, petSafe: true, petLabel: PET_LABELS.friendly });
          check(!computePetSafety([ingredientOf(row)], copy).computedPetSafe, id + ' 工艺及三布尔同时篡改仍禁绿');
        }
      }
      const snapshot = { species: [{ ...correctStem, id: 'oncidium-yellow' }], jobs: [{ ...staleJob, id: 'test',
        sourceMeta: { draftId: 'old-stem' }, bouquet: { ...staleJob.bouquet, speciesIds: ['oncidium-yellow'],
          stems: [{ ...correctStem, petSafe: true, petLabel: PET_LABELS.friendly }] } }] };
      const before = JSON.stringify(snapshot);
      const report = auditSnapshot(snapshot, petDb, () => {});
      check(report.affected === 1 && report.staleStems === 1 && report.repairs[0].draft === 'old-stem' &&
        report.repairs[0].fixes[0].index === 0 && before === JSON.stringify(snapshot), '只读快照干跑定位到具体分卡且绝不修改输入');

      step('单花、花束与嵌入来源共用的联系方式和精确路径回归');
      const codes = 'DeVxYxmR_tx DVxPEe0kf3u DVf13c9kUvX DVXt13hEWau DUIdUVXkRRy DOvXD1oAfab DVXvlKtgVur DKl02vXJiIj DKOcehlyVxU DezKIVXHSll DaVXUuxHbDa CeYMUS1vXw3'.split(' ');
      const registry = new Set(codes);
      checkEqual(registry.size, 12, '不同真实短码样本数');
      const complianceOf = qa => qa.checks.find(c => c.id === 'compliance.content');
      const jobContent = data => complianceOf(runAutoQA({ sourceNote: '授权素材', copyrightNote: '仅测试', ...data }, { sourcePostCodes: registry }));
      const speciesContent = data => complianceOf(runSpeciesAutoQa(data, { sourcePostCodes: registry }));
      for (const postCode of codes) {
        const postUrl = 'https://www.instagram.com/p/' + postCode + '/';
        const sourceMeta = { platform: 'instagram', postCode, postUrl, sourcePostCodes: [postCode] };
        const species = { sourcePostCodes: [postCode], provenance: { sourcePostCodes: [postCode] } };
        const job = { sourceMeta, provenance: { sourceMeta: { ...sourceMeta, postUrl: postUrl + '?img_index=1' } }, newSpecies: [species] };
        for (let n = 0; n < 2; n++) {
          check(!contact(postCode) && speciesContent(species).level === 'pass' && jobContent(job).level === 'pass',
            'IG 短码与 URL 不能误伤 ' + postCode);
        }
      }
      const blockedContacts = ['加vx：abc123', '微信：xxx', 'V信', 'vX', 'ＶＸ：abc123', 'v . x', 'v_x123', 'v\u200bx',
        'VXabcdef', 'vx123456', '加V', '加 v', '+v', '➕Ｖ', '加我薇', '加个V', '加一下V', '加微', '微❤️信', '薇芯',
        '微\u200d信', 'w e c h a t', 'WeChat', 'WX：user01', '找我V', '私聊V', 'V：abc', 'xxVX:abc123', 'v1234567',
        '138 0000 1234', '１３８００００１２３４', '010-88888888', '０２１ ８８８８ ８８８８', '花店 test@flora.test',
        'https://flora.test', 'http://flora.test', 'www.flora.test', 'Q Q 号', '公众 号', '二 维 码', '威訫', '搜我wx', 'v ID', '微-芯'];
      const allowedTexts = ['加VIP', '加 VIP 会员', '增加VIP等级', 'V形花束', '花期5-7天', 'MVX100', 'abvxcd', '增加花量',
        '加维生素', '加一枝玫瑰', '修剪 V 型枝条', '花瓶直径 15 cm', '清水养护', '花艺练习'];
      checkEqual([blockedContacts.length, allowedTexts.length], [44, 14], '拦截与放行样本数');
      for (const value of [...blockedContacts, ...allowedTexts]) {
        const blocked = blockedContacts.includes(value);
        check(contact(value) === blocked && [speciesContent({ story: value }), jobContent({ card: { greeting: value } })]
          .every(c => c.issues.some(issue => issue.type === 'contact') === blocked), '联系方式判定 ' + value);
      }
      const validSource = { platform: 'instagram', postCode: codes[0], postUrl: 'https://www.instagram.com/p/' + codes[0] + '/' };
      for (const postUrl of [validSource.postUrl + '?img_index=0', validSource.postUrl + '?story=加V',
        validSource.postUrl.replace('.com/', '.com.invalid/'), validSource.postUrl + '#foo',
        validSource.postUrl.replace('https:', 'http:'), validSource.postUrl.replace('www.', 'user@www.'),
        validSource.postUrl.replace('.com/', '.com:443/'), validSource.postUrl.replace('/p/', '/%70/')]) {
        check(jobContent({ sourceMeta: { ...validSource, postUrl } }).level === 'block', '伪造来源链接拒绝');
      }
      for (const sourcePostCodes of [[codes[0], '13800001234'], [13800001234], [{}], [codes[0] + '\n'], [codes[0] + 'X'],
        ['ZZZZZZZZZZZ'], { 0: codes[0] }, Array(1)]) {
        check(speciesContent({ sourcePostCodes }).level === 'block' &&
          jobContent({ newSpecies: [{ provenance: { sourcePostCodes } }] }).level === 'block', '拒绝非法短码或数组形状');
      }
      for (const bad of [{ story: '加V' }, { provenance: { sourceNote: '微信' } }, { 'sourceMeta.postCode': codes[0] },
        { sourceMeta: { ...validSource, platform: 'other' } }, { sourceMeta: { ...validSource, postCode: codes[1] } },
        { provenance: { sourceMeta: { ...validSource, apiKey: 'private' } } }, { card: { greeting: validSource.postUrl } },
        { newSpecies: [{ sourcePostCodes: codes, story: '加V' }] }, { bouquet: { stems: [{ meaning: '联系我v' }] } }]) {
        check(jobContent({ sourceMeta: validSource, ...bad }).level === 'block', '精确路径豁免不得吞掉相邻问题');
      }
      check(speciesContent({ sourcePostCodes: codes, story: '加V' }).level === 'block', '单花短码旁仍检测正文');
      check(walk({ sourcePostCodes: codes, provenance: { apiKey: 'test' } }, [], { kind: 'species', registry })
        .some(issue => issue.type === 'secret-leak'), '来源豁免不跳过密钥检查');
      check(walk(Array.from({ length: 35 }).reduce(v => ({ v }), '加V')).some(i => i.type === 'schema'), '过深对象阻断');
      const untrusted = { sourcePostCodes: ['vx123456789'] };
      check(walk(untrusted, [], { kind: 'species' }).some(issue => issue.type === 'contact'), '无受信短码时不能借字段名发布账号');
      check(walk({ sourceMeta: validSource, copyrightNote: '全网最低' }).some(issue => issue.type === 'ad-law'),
        '有效来源旁广告法扫描仍生效');
      check(walk({ sourceMeta: validSource, story: '可食用' }).some(issue => issue.type === 'exaggeration'),
        '有效来源旁危险用语扫描仍生效');
      check(jobContent({ sourceMeta: validSource, copyrightNote: '' }).level === 'block', '有效短码不能绕过版权检查');
      info('12 个真实短码、44 个拦截、14 个放行，两个入口及精确路径防绕行通过');

    }
    step('离线快照入口、待入库批次与只读修补清单');
    {
      const dir = path.join(tempRoot, 'pet-snapshot');
      const file = path.join(dir, 'jobs.json');
      const invoke = () => spawnSync(process.execPath, [
        path.join(ROOT, 'tools/asset-pipeline/cli/pet-db-audit.mjs'),
        '--snapshot', dir, '--require-complete', '--json',
      ], { encoding: 'utf8' });
      fs.mkdirSync(path.join(dir, 'species'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'batches'), { recursive: true });
      checkEqual(invoke().status, 2, '缺失必要输入返回 2');
      const r = petDb.find(item => item.id === 'oncidium-yellow');
      const sp = { id: r.id, name: r.names[0], latin: r.latin, petSafe: r.petSafe, petLabel: r.petLabel };
      const ingredients = [{ speciesId: r.id, name: sp.name, latin: sp.latin, role: 'main' }];
      const job = { id: 'example', ingredients, newSpecies: [], suggestedPetSafe: false,
        bouquet: { ...schemaModule.deriveBouquetFields(ingredients), petSafe: false } };
      job.qa = runAutoQA(job);
      const save = () => fs.writeFileSync(file, JSON.stringify({ version: 2, jobs: [job] }));
      save();
      fs.writeFileSync(path.join(dir, 'species', 'species.json'), JSON.stringify({ version: 1, species: [sp] }));
      const batch = path.join(dir, 'batches', 'test.json');
      fs.writeFileSync(batch, JSON.stringify([{ ...sp, petSafe: true }]));
      checkEqual(invoke().status, 1, '批次单花违规返回 1');
      fs.writeFileSync(batch, JSON.stringify([sp]));
      checkEqual(invoke().status, 0, '完整、无漂移快照返回 0');
      Object.assign(job.bouquet.stems[0], { petSafe: true, petLabel: PET_LABELS.friendly });
      save();
      const digest = sha256File(file);
      const result = invoke();
      const report = JSON.parse(result.stdout);
      checkEqual([result.status, report.affected, report.staleStems, report.repairs[0].fixes[0].speciesId, sha256File(file)],
        [1, 1, 1, 'oncidium-yellow', digest], '旧分卡只读定位，不能修改原文件');
      check(report.findings.some(f => f.code === 'REVISION'), '绑定配方的审批摘要必须随分卡失效');
      fs.writeFileSync(batch, '[{"id":"test","id":"test"}]');
      check(JSON.parse(invoke().stdout).counts.DUPLICATE_KEY === 1, '拒绝重复 JSON 键');
    }

    // 通过正式合规入口扫描两个完整源文件，不在测试里复制或裁剪正则。
    for (const file of ['miniprogram/mock/species.ts', 'workbench/shared/studio-species-catalog.json']) {
      const sourceNote = fs.readFileSync(path.join(ROOT, file), 'utf8');
      const qa = runAutoQA({ sourceNote, copyrightNote: 'Flora 词表合规回归' });
      const gate = qa.checks.find((item) => item.id === 'compliance.content');
      check(gate?.level === 'pass', `${file} 不应包含合规违规词，${gate?.message}`);
    }
    for (const id of FLORA_BASE_IDS) {
      const record = petDb.find((item) => item.id === id);
      check(Boolean(record), `毒理库应精准登记 24 款基准花材 ${id}`);
    }
    for (const id of ['rose-cappuccino', 'rose-carola']) {
      const record = petDb.find((item) => item.id === id);
      check(record.catSafe === true && record.dogSafe === true && record.petSafe === true, `${id} 应为猫狗安全玫瑰品种`);
    }
    for (const id of ['delphinium', 'gypsophila', 'tweedia', 'lily']) {
      const record = petDb.find((item) => item.id === id);
      check(
        record.catSafe === false && record.dogSafe === false && record.petSafe === false,
        `${id} 必须登记为猫狗不安全花材`,
      );
      check(!/友好/.test(record.petLabel), `${id} petLabel 严禁标为友好`);
    }
    const lilyRecord = petDb.find((item) => item.id === 'lily');
    check(
      /Lilium/i.test(lilyRecord.latin) && /剧毒/.test(lilyRecord.petLabel) && /肾衰竭/.test(lilyRecord.riskNote),
      'lily（Lilium）必须对猫剧毒并说明肾衰竭风险',
    );
    const tweediaRecord = petDb.find((item) => item.id === 'tweedia');
    check(
      /Oxypetalum coeruleum/i.test(tweediaRecord.latin) && /乳汁|强心苷/.test(tweediaRecord.riskNote),
      'tweedia（Oxypetalum coeruleum）必须登记乳汁刺激性风险',
    );
    for (const id of [
      'delphinium',
      'lily',
      'gypsophila',
      'dusty-miller',
      'hyacinth',
      'narcissus',
      'lily-of-the-valley',
      'tweedia',
      'pieris',
      'eucalyptus',
      'gardenia',
      'mint',
      'ruscus',
    ]) {
      check(Boolean(petDb.find((item) => item.id === id)), `毒理库应覆盖 ${id}`);
    }
    for (const [id, name] of [
      ['gardenia', '栀子'],
      ['mint', '薄荷'],
      ['ruscus', '叶上花'],
    ]) {
      const item = petDb.find((entry) => entry.id === id);
      check(Boolean(item), `毒理库应包含 ${id}`);
      check(
        item.catSafe === false && item.dogSafe === false && item.petSafe === false,
        `${id}（${name}）必须按 ASPCA 口径标记为猫狗不安全`,
      );
      check(!/友好/.test(item.petLabel), `${id}（${name}）petLabel 严禁标为友好`);
      const safety = computePetSafety(
        [
          {
            role: 'main',
            speciesId: id,
            name,
            latin: item.latin,
            quantity: '1 枝',
            count: 1,
            isNewSpecies: false,
            petSafe: false,
          },
        ],
        petDb,
        [],
      );
      check(
        safety.computedPetSafe === false &&
          safety.riskySpecies.some((entry) => entry.speciesId === id && entry.riskLevel === (id === 'ruscus' ? 'unknown' : 'toxic')),
        `${name} 不得被判定为安全花材`,
      );
    }
    for (const [id, name] of [
      ['gardenia', '栀子花'],
      ['mint', '薄荷'],
      ['sweet-pea-white', '纯白香豌豆'],
      ['oncidium-yellow', '浅黄跳舞兰'],
    ]) {
      const record = petDb.find((entry) => entry.id === id);
      const qa = runAutoQA({
        bouquet: { petSafe: true },
        ingredients: [
          {
            role: 'main',
            speciesId: id,
            name,
            latin: record.latin,
            quantity: '1 枝',
            count: 1,
            isNewSpecies: false,
            petSafe: true,
          },
        ],
        newSpecies: [{ id, name, latin: record.latin, petSafe: true }],
        sourceNote: '回归测试来源备注',
        copyrightNote: '回归测试版权备注',
      });
      const petCheck = qa.checks.find((item) => item.id === 'pet-safety.aspca');
      check(petCheck && petCheck.level === 'block', `${name} 标 petSafe=true 必须触发红灯拦截`);
      check(petCheck.computedPetSafe === false, `${name} 标 petSafe=true 时 computedPetSafe 必须为 false`);
      check(
        Array.isArray(petCheck.issues) && petCheck.issues.some((issue) => issue.includes('petSafe')),
        `${name} 标 petSafe=true 时红灯文案应指出 petSafe 误标`,
      );
      if (id === 'sweet-pea-white' || id === 'oncidium-yellow') {
        const single = runSpeciesAutoQa(
          { id, name, latin: record.latin, petSafe: true, petLabel: '对猫狗友好' },
          { speciesDir: path.join(tempRoot, 'missing-species-dir'), petSafetyDb: petDb },
        ).checks.find((item) => item.id === 'pet-safety.aspca');
        check(single?.level === 'block', `${name} 单花误标安全必须拦截`);
        for (const gate of [petCheck, single]) {
          check(gate.message.includes('未确认安全') && !gate.message.includes('有毒'),
            `${name} 缺乏无毒依据时不得宣称已证实有毒`);
        }
      }
    }
    const conflictIdentity = reconcilePetRecord('rose', '马醉木', 'Rosa hybrida', petDb);
    check(conflictIdentity.conflict === true && conflictIdentity.record === null, 'rose 配马醉木必须判定字段冲突');
    check(findPetRecord('rose', '马醉木', 'Rosa hybrida', petDb) === null, '冲突记录不得回退返回任一物种');
    const conflictQa = runAutoQA({
      bouquet: { petSafe: false },
      ingredients: [
        {
          role: 'main',
          speciesId: 'rose',
          name: '马醉木',
          latin: 'Rosa hybrida',
          quantity: '1 枝',
          count: 1,
          isNewSpecies: false,
        },
      ],
      newSpecies: [],
      sourceNote: '回归测试来源备注',
      copyrightNote: '回归测试版权备注',
    });
    const conflictCheck = conflictQa.checks.find((item) => item.id === 'pet-safety.aspca');
    check(conflictCheck && conflictCheck.level === 'block', 'speciesId=rose 配 name=马醉木 必须触发红灯拦截');
    check(conflictCheck.computedPetSafe === false, '物种字段冲突时 computedPetSafe 必须为 false');
    check(conflictCheck.riskySpecies.some((item) => item.riskLevel === 'conflict'), '冲突项应标记 riskLevel=conflict');
    check(conflictCheck.message.includes('冲突'), '冲突红灯文案应清晰说明字段冲突');
    // 同种多色栽培款允许共享规范种名（不误判冲突），但跨种学名仍须严格拦截
    const sameSpeciesPinkHydrangea = reconcilePetRecord(
      'hydrangea-pink',
      '浅粉绣球',
      'Hydrangea macrophylla · 樱粉八仙花',
      petDb,
    );
    check(
      sameSpeciesPinkHydrangea.conflict === false &&
        sameSpeciesPinkHydrangea.record?.id === 'hydrangea-pink' &&
        sameSpeciesPinkHydrangea.record?.petSafe === false,
      '同种多色浅粉绣球应精确命中自身且不误判冲突',
    );
    const crossSpeciesLatinConflict = reconcilePetRecord(
      'hydrangea-pink',
      '浅粉绣球',
      "Rosa 'Carola' · 经典正红切花月季",
      petDb,
    );
    check(
      crossSpeciesLatinConflict.conflict === true && crossSpeciesLatinConflict.record === null,
      '浅粉绣球混配玫瑰学名必须严格判定冲突',
    );
    const waxflowerRec = reconcilePetRecord('waxflower-pink', '澳洲蜡花（澳梅）', 'Chamelaucium uncinatum · 杰拉尔顿蜡花', petDb);
    check(
      waxflowerRec.conflict === false && waxflowerRec.record?.petSafe === true,
      '澳洲蜡花（澳梅）应独立匹配且 ASPCA 猫狗安全',
    );
    const dianthusRec = reconcilePetRecord('dianthus-sweet-william', '相思梅', 'Dianthus barbatus · 切花石竹梅', petDb);
    check(
      dianthusRec.conflict === false && dianthusRec.record?.petSafe === false,
      '石竹科相思梅应独立匹配且 ASPCA 标为对猫狗不安全',
    );
    // Codex P0/P1 安全红线回归：
    // 1) 已登记安全 ID/名称 + 未登记剧毒学名（铁炮百合 / 苏铁）必须阻断，绝不放行
    const roseWithLilyQa = runSpeciesAutoQa({
      id: 'rose',
      name: '玫瑰',
      latin: 'Lilium longiflorum · 铁炮百合',
      petSafe: true,
    });
    const roseWithLilyCheck = roseWithLilyQa.checks.find((item) => item.id === 'pet-safety.aspca');
    check(
      roseWithLilyCheck && roseWithLilyCheck.level === 'block' && roseWithLilyCheck.computedPetSafe === false,
      'rose 配未登记学名 Lilium longiflorum 必须红灯阻断且 computedPetSafe=false',
    );
    const palmWithCycas = reconcilePetRecord('palm-leaf', '散尾葵叶', 'Cycas revoluta', petDb);
    check(
      palmWithCycas.conflict === true && palmWithCycas.record === null,
      '散尾葵叶配未登记剧毒学名 Cycas revoluta 必须阻断',
    );
    // 2) 同规范学名集合内存在安全三元组分歧时，即使 speciesId/name 命中安全记录也必须先判全组冲突
    const roseRecord = petDb.find((r) => r.id === 'rose');
    const divergentGroup = reconcilePetRecord('rose', '玫瑰', roseRecord.latin, [
      roseRecord,
      { ...roseRecord, id: 'other-toxic-same-latin', names: [], catSafe: false, dogSafe: false, petSafe: false },
    ]);
    check(
      divergentGroup.conflict === true && divergentGroup.record === null,
      '同规范学名集合内安全属性分歧时必须先判冲突，不得仅凭 speciesId 返回安全记录',
    );
    // 3) Codex P1 畸形前导点号学名与非字符串学名（数组）在单花与花束审核中均必须阻断
    const leadingDotSpeciesQa = runSpeciesAutoQa({
      id: 'rose',
      name: '玫瑰',
      latin: '· Lilium longiflorum',
      petSafe: true,
    });
    const leadingDotSpeciesCheck = leadingDotSpeciesQa.checks.find((item) => item.id === 'pet-safety.aspca');
    check(
      leadingDotSpeciesCheck &&
        leadingDotSpeciesCheck.level === 'block' &&
        leadingDotSpeciesCheck.computedPetSafe === false,
      '畸形前导点号学名 "· Lilium longiflorum" 在单花审核必须红灯阻断',
    );
    const leadingDotBouquetQa = runAutoQA({
      bouquet: { petSafe: true },
      ingredients: [
        {
          role: 'main',
          speciesId: 'rose',
          name: '玫瑰',
          latin: '· Lilium longiflorum',
          quantity: '3 枝',
          count: 3,
          isNewSpecies: false,
        },
      ],
      newSpecies: [],
      sourceNote: '回归测试来源备注',
      copyrightNote: '回归测试版权备注',
    });
    const leadingDotBouquetCheck = leadingDotBouquetQa.checks.find((item) => item.id === 'pet-safety.aspca');
    check(
      leadingDotBouquetCheck &&
        leadingDotBouquetCheck.level === 'block' &&
        leadingDotBouquetCheck.computedPetSafe === false,
      '畸形前导点号学名 "· Lilium longiflorum" 在花束审核必须红灯阻断',
    );
    const nonStringLatinQa = runSpeciesAutoQa({
      id: 'rose',
      name: '玫瑰',
      latin: ['Lilium longiflorum'],
      petSafe: true,
    });
    const nonStringLatinCheck = nonStringLatinQa.checks.find((item) => item.id === 'pet-safety.aspca');
    check(
      nonStringLatinCheck && nonStringLatinCheck.level === 'block' && nonStringLatinCheck.computedPetSafe === false,
      '非字符串学名数组 ["Lilium longiflorum"] 在单花审核必须红灯阻断',
    );
    const nonBoolGroup = reconcilePetRecord('rose', '玫瑰', roseRecord.latin, [
      roseRecord,
      { ...roseRecord, id: 'other-str-false', names: [], catSafe: 'false', dogSafe: true, petSafe: true },
    ]);
    check(
      nonBoolGroup.conflict === true && nonBoolGroup.record === null,
      '毒理库安全字段非严格布尔类型（如字符串 "false"）必须阻断，不得被 Boolean() 误判为 true',
    );
    check(findPetRecord('rosa-unknown', '未知月季', 'Rosa unknown', petDb) === null, 'Rosa unknown 不得模糊命中 rose');
    check(findPetRecord('', '', 'Rosa unknown', petDb) === null, '仅凭 Rosa unknown 不得模糊命中 rose');
    const unknownQa = runAutoQA({
      bouquet: { petSafe: false },
      ingredients: [
        {
          role: 'foliage',
          speciesId: 'rosa-unknown',
          name: '未知月季',
          latin: 'Rosa unknown',
          quantity: '1 枝',
          count: 1,
          isNewSpecies: false,
        },
      ],
      newSpecies: [],
      sourceNote: '回归测试来源备注',
      copyrightNote: '回归测试版权备注',
    });
    const unknownCheck = unknownQa.checks.find((item) => item.id === 'pet-safety.aspca');
    check(unknownCheck && unknownCheck.level === 'block', '未知 Rosa unknown 不可判安全，必须红灯拦截');
    check(unknownCheck.computedPetSafe === false, '未知物种 computedPetSafe 必须为 false');
    check(unknownCheck.riskySpecies.some((item) => item.riskLevel === 'unknown'), '未知物种应标记 riskLevel=unknown');

    // 单花预审：栀子 / 薄荷 / 飞燕草 / 百合 / 马醉木 / 未知种均不得误放行
    const speciesDraftConfig = { visionProvider: 'demo', imageProvider: 'demo' };
    const toxicHints = ['栀子花', '薄荷', '飞燕草', '百合', '马醉木'];
    for (const hint of toxicHints) {
      const result = await extractSpeciesDraft({ config: speciesDraftConfig, nameHint: hint });
      checkEqual(result.draft.petSafe, false, `${hint} 草稿 petSafe 必须为 false`);
      const mislabeled = { ...result.draft, petSafe: true, petLabel: '对猫狗友好' };
      const qa = runSpeciesAutoQa(mislabeled, {
        speciesDir: path.join(tempRoot, 'missing-species-dir'),
        petSafetyDb: petDb,
      });
      const petCheck = qa.checks.find((item) => item.id === 'pet-safety.aspca');
      check(petCheck && petCheck.level === 'block', `${hint} 误标 petSafe=true 必须被单花 ASPCA 硬门禁拦截`);
      check(/有毒|不安全|冲突/.test(petCheck.message), `${hint} 拦截文案应说明有毒/不安全`);
    }
    const unknownSpeciesDraft = await extractSpeciesDraft({
      config: speciesDraftConfig,
      nameHint: '绝对未知测试花',
    });
    const unknownSpeciesQa = runSpeciesAutoQa(
      { ...unknownSpeciesDraft.draft, petSafe: false },
      { speciesDir: path.join(tempRoot, 'missing-species-dir'), petSafetyDb: petDb },
    );
    const unknownSpeciesCheck = unknownSpeciesQa.checks.find((item) => item.id === 'pet-safety.aspca');
    check(unknownSpeciesCheck && unknownSpeciesCheck.level === 'block', '未知新种必须被单花 ASPCA 硬门禁拦截');
    check(unknownSpeciesCheck.message.includes('未收录'), '未知种拦截文案应写明未收录');
    info(`毒理库 ${petDb.length} 种花材；Schema 派生纯函数与单花毒理硬门禁通过`);

    step('校验旧版 jobs.json 无痛迁移（清理 spin / priceMax / channel）');
    const legacyDir = path.join(tempRoot, 'legacy-data');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(
      path.join(legacyDir, 'jobs.json'),
      JSON.stringify({
        version: 1,
        jobs: [
          {
            id: 'legacy-job',
            status: 'exported',
            approvedAt: '2024-01-01T00:00:00.000Z',
            channel: 'real-photo',
            turntableSource: 'source/turntable.mp4',
            priceMax: 328,
            stats: { count: 8 },
            ingredients: [{ ...sampleIngredients[0], quantity: '3 枝', count: 3, countText: '3 枝' }],
            bouquet: {
              id: 'legacy-job', shortName: '旧任务', priceMax: 328,
              stems: [{ ...derivedStems[0], quantity: '3 枝', count: 3 }],
              recipeSummary: { main: '玫瑰 3 枝 · 诺贝松枝 1 扎', secondary: '', foliage: '' },
            },
            media: { cover: 'media/cover/cover.jpg', spin: { manifestPath: 'media/spin/spin-manifest.json' } },
            provenance: { channel: 'real-photo', spin: { frameCount: 24 }, spinAsset: { kind: 'turntable' } },
            sourceFiles: [{ role: 'turntable', path: 'source/turntable.mp4' }],
            qa: {
              summary: { total: 2, passed: 2, warned: 0, blocked: 0, canApprove: true },
              checks: [{ id: 'media.spin', level: 'pass' }, { id: 'schema.bouquet', level: 'pass' }],
            },
          },
        ],
      }),
      'utf8',
    );
    const legacyStore = createStore({ dataDir: legacyDir, distDir: path.join(tempRoot, 'legacy-dist') });
    let legacyInitError = null;
    try {
      legacyStore.init();
    } catch (error) {
      legacyInitError = error;
    }
    check(legacyInitError === null, '旧版 jobs.json 迁移不得报错');
    const migratedJob = legacyStore.getJob('legacy-job');
    check(Boolean(migratedJob), '迁移后仍应保留旧任务');
    checkEqual(
      findKeyPaths(migratedJob, (key) => ['spin', 'spinAsset', 'priceMax', 'channel', 'turntable', 'turntableSource'].includes(key)).length,
      0,
      '迁移后任务记录不应残留 spin / priceMax / channel / turntable 字段',
    );
    checkEqual(migratedJob.stats.count, 8, '不得清除非花材统计');
    checkEqual(migratedJob.bouquet.recipeSummary.main, '玫瑰、诺贝松枝', '旧摘要去数量并保留枝字');
    checkEqual(findKeyPaths(migratedJob, (key) => ['countText', 'count', 'quantity'].includes(key)),
      ['$.stats.count'], '旧任务花材与分卡同步去除数量字段');
    checkEqual(migratedJob.bouquet.dailyLight, false, '迁移后花束默认 dailyLight=false');
    checkEqual(migratedJob.userPrompt, '', '迁移后任务补齐默认 userPrompt');
    check(!migratedJob.sourceFiles.some((item) => item.role === 'turntable'), '迁移后源文件不应保留转盘视频');
    check(!migratedJob.qa.checks.some((item) => item.id === 'media.spin'), '迁移后 QA 不应保留 360° 检查项');
    checkEqual(migratedJob.status, 'published', '旧版 exported 状态应无痛迁移为 published');
    checkEqual(migratedJob.publishedAt, '2024-01-01T00:00:00.000Z', '旧版已发布任务应补齐 publishedAt');
    const legacyBaseJobs = legacyStore.listJobs().filter((job) => job.origin === 'flora-base');
    checkEqual(legacyBaseJobs.length, 24, '升级旧版 jobs.json 时应自动补齐 Flora 24 款基准花束');
    check(
      legacyBaseJobs.every((job) => job.status === 'published'),
      '补齐的基准花束状态均应为 published',
    );
    info('旧版 jobs.json 自动迁移无异常');

    await checkFeedbackInbox(tempRoot);
    step('启动随机端口服务、校验品牌图标与花材库预加载 139 种（63 小程序 + 76 母库）');
    app = await startServer({
      port: 0,
      dataDir,
      distDir,
      env: {
        ...process.env,
        STUDIO_PORT: '0',
        VISION_PROVIDER: 'demo',
        IMAGE_PROVIDER: 'demo',
        VISION_API_KEY: SECRET_VISION,
        IMAGE_API_KEY: SECRET_IMAGE,
      },
    });
    check(app.port > 0, '应使用随机空闲端口');
    check(app.url.startsWith('http://127.0.0.1:'), '应仅监听 127.0.0.1');
    check(Boolean(app.speciesStore), '服务应初始化花材库 speciesStore');

    const statusRes = await requestJson(app.url, '/api/status');
    checkEqual(statusRes.status, 200, '/api/status 应返回 200');
    const status = statusRes.body;
    checkEqual(status.mode, 'demo', 'demo provider 应进入 demo 模式');
    checkEqual(status.catalogCount, 139, '/api/status 应列出 Flora 全量 139 种花鉴词表');
    checkEqual(status.catalog.length, 139, '/api/status catalog 长度应为 139');
    check(status.speciesCount >= 139, '/api/status 应返回花材库数量');
    check(status.hasVisionKey === true && status.hasImageKey === true, '状态应只暴露 hasVisionKey / hasImageKey 布尔值');
    assertNoSecrets(statusRes.text, '/api/status');
    const catalogIds = new Set(status.catalog.map((sp) => sp.id));
    for (const id of FLORA_BASE_IDS) check(catalogIds.has(id), `Flora 词表应含 ${id}`);
    for (const id of ['delphinium', 'gypsophila', 'lily', 'rose-cappuccino', 'rose-carola', 'tweedia']) {
      check(catalogIds.has(id), `Flora 24 款词表应含新增 ${id}`);
    }

    const brandRes = await fetch(`${app.url}/brand/flora-icon.png`);
    checkEqual(brandRes.status, 200, 'GET /brand/flora-icon.png 应返回 200');
    checkEqual(brandRes.headers.get('content-type'), 'image/png', '品牌图标应返回 image/png');
    const brandBytes = Buffer.from(await brandRes.arrayBuffer());
    check(
      brandBytes.length > 1000 &&
        brandBytes[0] === 0x89 &&
        brandBytes[1] === 0x50 &&
        brandBytes[2] === 0x4e &&
        brandBytes[3] === 0x47,
      '品牌图标应为真实 PNG 文件',
    );
    checkEqual(sha256File(BRAND_ICON), brandIconBefore, '品牌图标源文件不得被修改');
    const brandEscape = await fetch(`${app.url}/brand/..%2F..%2Fpackage.json`);
    check([400, 403, 404].includes(brandEscape.status), '品牌路径穿越应被拒绝');
    const brandEscapeText = await brandEscape.text();
    check(!brandEscapeText.includes('flora-miniprogram'), '品牌路径穿越响应不得泄露仓库文件');

    const speciesRes = await requestJson(app.url, '/api/species');
    checkEqual(speciesRes.status, 200, 'GET /api/species 应返回 200');
    check(Array.isArray(speciesRes.body.species) && Array.isArray(speciesRes.body.items), 'GET /api/species 应返回 species/items 数组');
    checkEqual(speciesRes.body.species.length, speciesRes.body.items.length, 'species 与 items 数量应一致');
    check(Boolean(speciesRes.body.counts) && speciesRes.body.counts.floraBase === 139, '花材库应预加载 Flora 全量 139 种花材');
    check(speciesRes.body.counts.total >= 139, '花材库总数应不少于 139');
    const speciesIds = new Set(speciesRes.body.items.map((item) => item.id));
    for (const id of FLORA_BASE_IDS) check(speciesIds.has(id), `花材库应预加载 ${id}`);
    for (const id of [
      'rose-avalanche',
      'rose-ice-blue',
      'peony-coral',
      'hydrangea-snowball',
      'monstera',
      'winterberry',
      'sword-fern',
      'protea-king',
      'pussy-willow',
      'waxflower-pink',
      'dianthus-sweet-william',
      'rose-champagne',
      'rose-pink-avalanche',
      'rose-highland-red',
      'anthurium-red',
      'anthurium-green',
      'ranunculus-butterfly',
      'bird-of-paradise',
      'clematis-purple',
      'hydrangea-white',
      'water-lily',
      'cymbidium-green',
      'eryngium',
      'liatris',
      'leucospermum',
      'asparagus-setaceus',
      'aspidistra-leaf',
      'lotus-pod',
      'persimmon-branch',
    ]) {
      check(speciesIds.has(id), `花材库 127 款应包含 ${id}`);
    }
    const mpSynced = speciesRes.body.items.filter((sp) => sp.syncScope === 'miniprogram');
    const studioMasterOnly = speciesRes.body.items.filter((sp) => sp.syncScope === 'studio-master');
    checkEqual(mpSynced.length, 63, '小程序同步花材应精准为 63 款');
    checkEqual(studioMasterOnly.length, 76, '工作台母库专属花材应精准为 76 款');
    for (const conservativeId of ['water-lily', 'eryngium', 'leucospermum', 'lotus-pod', 'persimmon-branch']) {
      const item = speciesRes.body.items.find((sp) => sp.id === conservativeId);
      checkEqual(item.petSafe, false, `未入 ASPCA 独立白名单或带尖刺/硬果核的 ${conservativeId} 必须保守标为 petSafe=false`);
      const rec = reconcilePetRecord(item.id, item.name, item.latin, petDb);
      checkEqual(rec.record?.petSafe, false, `毒理库中保守条目 ${conservativeId} 必须为 petSafe=false`);
    }
    for (const toxicNewId of [
      'anthurium-red',
      'anthurium-green',
      'ranunculus-butterfly',
      'bird-of-paradise',
      'clematis-purple',
      'hydrangea-white',
      'asparagus-setaceus',
    ]) {
      const item = speciesRes.body.items.find((sp) => sp.id === toxicNewId);
      checkEqual(item.petSafe, false, `ASPCA 明确有毒的新增花材 ${toxicNewId} 必须独立断言 petSafe=false`);
      const rec = reconcilePetRecord(item.id, item.name, item.latin, petDb);
      checkEqual(rec.record?.petSafe, false, `毒理库中有毒花材 ${toxicNewId} 必须为 petSafe=false`);
    }
    for (const safeId of ['rose-champagne', 'rose-pink-avalanche', 'rose-highland-red', 'cymbidium-green', 'liatris', 'aspidistra-leaf']) {
      const item = speciesRes.body.items.find((sp) => sp.id === safeId);
      checkEqual(item.petSafe, true, `ASPCA 确认无毒的 ${safeId} 应为 petSafe=true`);
    }
    for (const item of speciesRes.body.items.filter((sp) => sp.origin === 'flora-base')) {
      checkEqual(item.status, 'published', `Flora 基础花材 ${item.id} 状态应为 published`);
      check(['rose', 'main', 'filler', 'foliage-branch'].includes(item.subGroup), `${item.id} 应有合法 subGroup`);
      check(item.latin.includes(' · ') && !item.latin.includes(' / '), `${item.id} 学名必须统一为双段式且不含斜杠`);
      const petMatch = reconcilePetRecord(item.id, item.name, item.latin, petDb);
      check(
        !petMatch.conflict &&
          Boolean(petMatch.record) &&
          petMatch.record.petSafe === item.petSafe &&
          petMatch.unmatchedFields.length === 0,
        `${item.id} 必须与 ASPCA 毒理库三字段全对齐且零未匹配字段`,
      );
      for (const field of [
        'category',
        'name',
        'latin',
        'imageKey',
        'orb',
        'vibe',
        'season',
        'peakMonths',
        'vaseLife',
        'careDifficulty',
        'scent',
        'petSafe',
        'petLabel',
        'tags',
        'buyingTips',
        'rescueTips',
        'vaseStyling',
        'meaning',
        'meaningShort',
        'story',
        'giftFor',
        'careSteps',
        'alternatives',
        'relatedBouquetIds',
      ]) {
        check(item[field] !== undefined && item[field] !== null, `预加载花材 ${item.id} 应含字段 ${field}`);
      }
      for (const optField of ['zodiac', 'birthMonth']) {
        check(
          item[optField] === undefined || (typeof item[optField] === 'string' && item[optField].trim().length > 0),
          `预加载花材 ${item.id} 可选字段 ${optField} 若存在须为非空字符串`,
        );
      }
      check(typeof item.specimenUrl === 'string' && item.specimenUrl.startsWith(`/species-files/${item.id}/`), '花材应返回可访问 specimenUrl');
    }
    // 同属 100% 统一与叶材清零回归断言（覆盖全部 139 款预加载基准花材）
    {
      const genusBirth = new Map();
      const genusZodiac = new Map();
      for (const item of speciesRes.body.items.filter((sp) => sp.origin === 'flora-base')) {
        const genus = String(item.latin || '').split('·')[0].trim().split(/\s+/)[0].toLowerCase();
        if (item.category === 'foliage') {
          check(item.zodiac === undefined, `基准叶材 ${item.id} 不应含 zodiac`);
          if (genus === 'ilex') {
            checkEqual(item.birthMonth, '十二月诞生花', `冬青 ${item.id} 应保留十二月诞生花`);
          } else {
            check(item.birthMonth === undefined, `非冬青叶材 ${item.id} 不应含 birthMonth`);
          }
        }
        if (item.birthMonth) {
          if (!genusBirth.has(genus)) genusBirth.set(genus, new Set());
          genusBirth.get(genus).add(item.birthMonth);
        }
        if (item.zodiac) {
          if (!genusZodiac.has(genus)) genusZodiac.set(genus, new Set());
          genusZodiac.get(genus).add(item.zodiac);
        }
      }
      for (const [genus, set] of genusBirth.entries()) {
        checkEqual(set.size, 1, `预加载基准库同属 ${genus} birthMonth 不得冲突：${[...set].join(', ')}`);
      }
      for (const [genus, set] of genusZodiac.entries()) {
        checkEqual(set.size, 1, `预加载基准库同属 ${genus} zodiac 不得冲突：${[...set].join(', ')}`);
      }
      const allRoses = speciesRes.body.items.filter(
        (sp) => sp.origin === 'flora-base' && /^Rosa\b/i.test(sp.latin || ''),
      );
      check(
        allRoses.length >= 20 && allRoses.every((sp) => sp.birthMonth === '六月诞生花' && sp.zodiac === '金牛座 · 天秤座'),
        '基准库全部 Rosa 属玫瑰必须 100% 统一为六月诞生花与金牛座 · 天秤座',
      );
    }
    check(speciesIds.has('tweedia'), 'Flora 24 款母库应含 tweedia');
    const tweediaItem = speciesRes.body.items.find((item) => item.id === 'tweedia');
    checkEqual(tweediaItem.origin, 'flora-base', 'tweedia 已升级为 Flora 基准花材');
    checkEqual(tweediaItem.status, 'published', 'tweedia 基准花材状态应为 published');
    checkEqual(tweediaItem.petSafe, false, 'tweedia 必须标记为 petSafe=false');
    const lilyItem = speciesRes.body.items.find((item) => item.id === 'lily');
    checkEqual(lilyItem.petSafe, false, 'lily 必须标记为 petSafe=false');
    check(
      speciesRes.body.items.filter((item) => item.origin === 'flora-base').length === 139,
      '花材库预加载的 Flora 基准花材应为 139 种',
    );
    check(speciesRes.body.counts.published >= 139, '花材库 counts 应统计 published 状态');
    assertNoSecrets(speciesRes.text, 'GET /api/species');

    const roseRes = await requestJson(app.url, '/api/species/rose');
    checkEqual(roseRes.status, 200, 'GET /api/species/rose 应返回 200');
    check(Boolean(roseRes.body.qaReport) && Array.isArray(roseRes.body.qaReport.checks), '单花详情应返回 qaReport');
    checkEqual(roseRes.body.qaReport.summary.blocked, 0, '预加载玫瑰单花预审应无 block');
    check(roseRes.body.qaReport.checks.some((c) => c.id === 'pet-safety.aspca' && c.level === 'pass'), '玫瑰应通过 ASPCA 硬门禁');
    const roseSpecimenRes = await fetch(`${app.url}${roseRes.body.specimenUrl}`);
    checkEqual(roseSpecimenRes.status, 200, '预加载花材标本图应可访问');
    check((roseSpecimenRes.headers.get('content-type') || '').startsWith('image/jpeg'), '花材标本图应返回 image/jpeg');
    const roseSpecimenBytes = Buffer.from(await roseSpecimenRes.arrayBuffer());
    const roseAuditPath = path.join(tempRoot, 'rose-specimen.jpg');
    fs.writeFileSync(roseAuditPath, roseSpecimenBytes);
    const roseAudit = auditImage(roseAuditPath, 'specimen');
    check(roseAudit.ok && roseAudit.width === 960 && roseAudit.height === 960, '预加载花材标本图应为 960×960 纯白底');
    const roseMasterPath = path.join(SPECIES_MASTERS_DIR, 'rose.jpg');
    if (fs.existsSync(roseMasterPath)) {
      check(
        roseSpecimenBytes.equals(fs.readFileSync(roseMasterPath)),
        '本机存在 960px 高清母版时，工作台标本图应优先选用高清母版',
      );
    }
    const brandMonoRes = await fetch(`${app.url}/brand/flora-icon-mono.png`);
    checkEqual(brandMonoRes.status, 200, 'GET /brand/flora-icon-mono.png 应返回 200');
    check((brandMonoRes.headers.get('content-type') || '').startsWith('image/png'), '单色品牌角标应返回 image/png');
    const brandEnRes = await fetch(`${app.url}/brand/flora-wordmark-en.png`);
    checkEqual(brandEnRes.status, 200, 'GET /brand/flora-wordmark-en.png 应返回 200');
    check((brandEnRes.headers.get('content-type') || '').startsWith('image/png'), 'Flora 艺术英文应返回 image/png');
    info(`品牌图标 PNG ${brandBytes.length} bytes；花材库预加载 ${speciesRes.body.counts.total} 种（63 小程序 + 76 母库 = 139）`);

    // 旧版物种库（仅含人工修改过的 1 条记录）增量同步到 139 款基准花材，且不覆盖用户修改
    const legacySpeciesDataDir = path.join(tempRoot, 'legacy-species-data');
    fs.mkdirSync(path.join(legacySpeciesDataDir, 'species'), { recursive: true });
    fs.writeFileSync(
      path.join(legacySpeciesDataDir, 'species', 'species.json'),
      JSON.stringify({
        version: 1,
        species: [
          {
            id: 'rose',
            origin: 'flora-base',
            status: 'published',
            name: '我改过的荔枝玫瑰',
            latin: 'Rosa hybrida · 切花月季 / 花园玫瑰',
            media: { specimen: 'images/specimen.jpg' },
          },
        ],
      }),
      'utf8',
    );
    const legacySpeciesStore = createSpeciesStore({
      dataDir: legacySpeciesDataDir,
      distDir: path.join(tempRoot, 'legacy-species-dist'),
    });
    legacySpeciesStore.init();
    const legacySpeciesList = legacySpeciesStore.listSpecies();
    checkEqual(legacySpeciesList.length, 139, '旧版 species.json 应自动增量补齐到 139 款基准花材');
    checkEqual(
      legacySpeciesList.find((item) => item.id === 'rose').name,
      '我改过的荔枝玫瑰',
      '增量同步不得覆盖用户已修改的花材记录',
    );
    const legacySpeciesIds = new Set(legacySpeciesList.map((item) => item.id));
    for (const id of FLORA_BASE_IDS) check(legacySpeciesIds.has(id), `增量同步后应含基准花材 ${id}`);
    check(
      legacySpeciesList.filter((item) => item.origin === 'flora-base').length === 139,
      '增量同步后 139 款基准花材 origin 均为 flora-base',
    );

    step('校验 Flora 24 款基准花束预加载与 3 个内置示例任务');
    const jobsRes = await requestJson(app.url, '/api/jobs');
    checkEqual(jobsRes.status, 200, 'GET /api/jobs 应返回 200');
    checkEqual(jobsRes.body.jobs.length, 27, '首次启动应预置 24 款 Flora 基准花束 + 3 个示例任务');
    assertNoSecrets(jobsRes.text, 'GET /api/jobs');
    const floraBaseJobs = jobsRes.body.jobs.filter((job) => job.origin === 'flora-base');
    checkEqual(floraBaseJobs.length, 24, '应预加载全部 24 款 Flora 基准花束');
    const baseBouquetIds = [
      'marigold-sculpture',
      'tulip-moss-box',
      'red-rose-wing-bucket',
      'pink-gerbera-leaf',
      'white-orchid-vase',
      'pink-rose-basket',
      'champagne-orchid-bouquet',
      'red-rose-acrylic-box',
      'noble-fir-bucket',
      'calla-green-cascade',
      'lavender-iris-mini',
      'burgundy-anthurium-table',
      'ice-blue-rose-bouquet',
      'bunny-sweetpea-box',
      'calla-arc-bouquet',
      'pink-yellow-tulip-mini',
      'black-cone-red-rose',
      'manta-oat-bouquet',
      'pink-orchid-pot',
      'white-rose-ribbon-box',
      'blue-delphinium-basket',
      'pink-dandelion-preserved',
      'black-manta-bouquet',
      'pink-peony-basket',
    ];
    for (const baseBouquetId of baseBouquetIds) {
      const baseJob = floraBaseJobs.find((job) => job.id === `flora-${baseBouquetId}`);
      check(Boolean(baseJob), `应预加载基准花束 flora-${baseBouquetId}`);
      checkEqual(baseJob.status, 'published', `基准花束 flora-${baseBouquetId} 状态应为 published`);
      checkEqual(baseJob.origin, 'flora-base', `基准花束 flora-${baseBouquetId} origin 应为 flora-base`);
      check(!Number.isNaN(Date.parse(baseJob.publishedAt)), `基准花束 flora-${baseBouquetId} 应有合法 publishedAt`);
      check(
        typeof baseJob.coverUrl === 'string' && baseJob.coverUrl.startsWith('/catalog-files/'),
        `基准花束 flora-${baseBouquetId} coverUrl 应指向 /catalog-files/`,
      );
      check(
        Array.isArray(baseJob.ingredients) && baseJob.ingredients.length >= 1,
        `基准花束 flora-${baseBouquetId} 应有结构化 ingredients`,
      );
      check(
        baseJob.ingredients.every((item) => item.role !== 'wrapping'),
        `基准花束 flora-${baseBouquetId} ingredients 不应再含包装项`,
      );
      check(
        baseJob.ingredients.every(
          (item) =>
            item.speciesId &&
            item.latin &&
            item.isNewSpecies === false &&
            !('quantity' in item) &&
            !('count' in item),
        ),
        `基准花束 flora-${baseBouquetId} 花材与叶材应精确关联 speciesId/latin 且不含 quantity/count`,
      );
      check(
        Boolean(baseJob.qa && baseJob.qa.summary && baseJob.qa.summary.canApprove === true && baseJob.qa.summary.blocked === 0),
        `基准花束 flora-${baseBouquetId} 初始预审应合法且可通过`,
      );
      check(
        Boolean(
          baseJob.bouquet?.recipeSummary?.main &&
            !('wrapping' in (baseJob.bouquet?.recipeSummary || {})) &&
            Array.isArray(baseJob.bouquet?.stems) &&
            baseJob.bouquet.stems.length > 0 &&
            baseJob.bouquet.stems.every((s) => s.role !== 'wrapping'),
        ),
        `基准花束 flora-${baseBouquetId} 应可直接展示完整花材叶材配方且不含包装项`,
      );
    }
    const baseFirst = floraBaseJobs.find((job) => job.id === 'flora-pink-rose-basket');
    checkEqual(baseFirst.explodedUrl, undefined, '基准花束不应再提供 explodedUrl');
    check(
      baseFirst.bouquet.recipeSummary.main.includes('荔枝玫瑰'),
      '基准花束应保留基准配方文案',
    );
    const legacyExport = structuredClone(baseFirst);
    legacyExport.bouquet.recipeSummary.main = '荔枝玫瑰 6 枝 · 粉红雪山玫瑰 8 枝';
    Object.assign(legacyExport.bouquet.stems[0], { name: '荔枝玫瑰 6 枝', quantity: '6 枝', count: 6, countText: '6 枝' });
    legacyExport.bouquet.stems[0].alternatives.push({ name: '白玫瑰', hex: '#FFFFFF', quantity: '5 支', count: 5 });
    check(validateBouquet(legacyExport.bouquet).details.some((e) => e.field === 'recipeSummary'), '植物旧摘要必须先去数量');
    const cleaned = buildExportBouquet(legacyExport);
    checkEqual(cleaned.recipeSummary, baseFirst.bouquet.recipeSummary, '直接导出不得复用带数量的旧配方摘要');
    checkEqual(cleaned.stems[0].name, '荔枝玫瑰', '直接导出应清除分卡品种名数量');
    checkEqual(findKeyPaths(cleaned, (key) => ['countText', 'count', 'quantity'].includes(key)), [], '导出零数量字段');
    const extra = structuredClone(baseFirst);
    extra.bouquet.stems.push({ ...extra.bouquet.stems[0], id: 'unchecked', name: '百合' });
    checkEqual(qaLevel(runAutoQA(extra), 'catalog.references'), 'block', '阻断未经核验的额外单花分卡');
    const baseBox = floraBaseJobs.find((job) => job.id === 'flora-tulip-moss-box');
    checkEqual(baseBox.bouquet.form, 'gift-box', '粉郁金香花盒应归入精致花盒');
    const baseChampagne = floraBaseJobs.find((job) => job.id === 'flora-champagne-orchid-bouquet');
    check(
      baseChampagne.ingredients.some((item) => item.speciesId === 'rose-cream-bubble') &&
        baseChampagne.ingredients.some((item) => item.speciesId === 'rose-champagne') &&
        baseChampagne.ingredients.some((item) => item.speciesId === 'orchid'),
      'flora-champagne-orchid-bouquet 应关联 rose-cream-bubble + rose-champagne + orchid',
    );
    check(
      floraBaseJobs.find((job) => job.id === 'flora-pink-gerbera-leaf').ingredients.some(
        (item) => item.speciesId === 'gypsophila',
      ),
      'flora-pink-gerbera-leaf 应关联 gypsophila',
    );
    check(
      floraBaseJobs.find((job) => job.id === 'flora-ice-blue-rose-bouquet').ingredients.some(
        (item) => item.speciesId === 'delphinium',
      ),
      'flora-ice-blue-rose-bouquet 应关联 delphinium',
    );
    const seedLychee = jobsRes.body.jobs.find((job) => job.id === 'lychee-spiraea');
    const seedCappuccino = jobsRes.body.jobs.find((job) => job.id === 'cappuccino-bucket');
    const seedBlue = jobsRes.body.jobs.find((job) => job.id === 'blue-star-bouquet');
    check(seedLychee && seedCappuccino && seedBlue, '应含 3 个指定示范任务');
    checkEqual(seedLychee.status, 'ready_for_review', '荔枝玫瑰雪柳应为 ready_for_review');
    check(seedLychee.qa.summary.passed === seedLychee.qa.summary.total && seedLychee.qa.summary.canApprove, '荔枝玫瑰雪柳机器预审应全绿');
    check(
      seedLychee.newSpecies.length === 0 &&
        seedLychee.ingredients.some((item) => item.speciesId === 'delphinium' && item.isNewSpecies === false),
      '飞燕草已进入 Flora 24 款基准词表，不应再被误当作缺花新物种',
    );
    check(typeof seedLychee.userPrompt === 'string' && seedLychee.userPrompt.length > 0, '示例任务应带真实 userPrompt 示例');
    checkEqual(findKeyPaths(seedLychee, (key) => ['spin', 'spinAsset', 'turntable', 'turntableSource', 'priceMax', 'channel'].includes(key)).length, 0, '示例任务不应含 360°/价格/通道字段');
    checkEqual(seedLychee.media.spin, undefined, '示例任务媒体不应含 spin');
    checkEqual(seedLychee.mediaUrls.spin, undefined, '示例任务 mediaUrls 不应含 spin');
    checkEqual(seedCappuccino.status, 'needs_attention', '奶油卡布奇诺抱抱桶应为 needs_attention');
    checkEqual(seedCappuccino.qa.summary.warned, 1, '奶油卡布奇诺抱抱桶应有 1 条黄灯提示');
    checkEqual(seedCappuccino.qa.summary.blocked, 0, '奶油卡布奇诺抱抱桶不应有红灯 ' + seedCappuccino.qa.checks.filter(c => c.level === 'block').map(c => c.message));
    check(seedCappuccino.qa.checks.some((c) => c.id === 'newSpecies.review' && c.level === 'warn'), '黄灯应来自待确认新花材');
    checkEqual(seedBlue.status, 'published', '蓝星花法式手捧应为 published');
    check(seedBlue.exports.length >= 1 && seedBlue.exports[0].version === 1, '蓝星花法式手捧应已导出 v1');
    check(
      seedBlue.newSpecies.length === 0 &&
        seedBlue.ingredients.some((item) => item.speciesId === 'tweedia' && item.isNewSpecies === false),
      '蓝星花已进入 Flora 24 款基准词表，不应再被误当作缺花新物种',
    );
    check(fs.existsSync(path.join(distDir, 'blue-star-bouquet', 'v1', 'qa-report.json')), '示例导出包应落盘 dist-packages');
    verifyBouquetPackage(
      path.join(distDir, 'blue-star-bouquet', 'v1'),
      'blue-star-bouquet',
      seedBlue.userPrompt,
      { expectEmptyNewSpecies: true },
    );
    assertNoSecrets(seedBlue, 'seedBlue');
    info(`基准花束 ${floraBaseJobs.length} 款已预加载；示例任务：${seedLychee.id}(${seedLychee.status}) / ${seedCappuccino.id}(${seedCappuccino.status}) / ${seedBlue.id}(${seedBlue.status})`);

    step('校验 /catalog-files 只读托管基准图与路径穿越拦截');
    const catalogCoverRes = await fetch(`${app.url}/catalog-files/tiaohua/bouquet-marigold-sculpture.jpg`);
    checkEqual(catalogCoverRes.status, 200, 'GET /catalog-files 基准封面应返回 200');
    check(
      (catalogCoverRes.headers.get('content-type') || '').startsWith('image/jpeg'),
      '/catalog-files 基准封面应返回 image/jpeg',
    );
    const catalogCoverBytes = Buffer.from(await catalogCoverRes.arrayBuffer());
    check(
      catalogCoverBytes.equals(fs.readFileSync(MOCK_IMAGE)),
      '/catalog-files 应只读返回 miniprogram/assets/mock 原始基准图字节',
    );
    const catalogHeadRes = await fetch(`${app.url}/catalog-files/tiaohua/bouquet-marigold-sculpture.jpg`, {
      method: 'HEAD',
    });
    checkEqual(catalogHeadRes.status, 200, 'HEAD /catalog-files 基准封面应返回 200');
    const catalogMissingRes = await fetch(`${app.url}/catalog-files/tiaohua/not-exist.jpg`);
    checkEqual(catalogMissingRes.status, 404, '不存在的基准图应返回 404');
    for (const attackPath of [
      '/catalog-files/..%2f..%2fpackage.json',
      '/catalog-files/%2e%2e/%2e%2e/package.json',
      '/catalog-files/guanghua/..%2f..%2f..%2fpackage.json',
      '/catalog-files/..%5C..%5Cpackage.json',
      '/catalog-files/%00..%2fpackage.json',
    ]) {
      const attack = await fetch(`${app.url}${attackPath}`);
      check([400, 403, 404].includes(attack.status), `基准图路径穿越应被拒绝：${attackPath} -> ${attack.status}`);
      const attackText = await attack.text();
      check(!attackText.includes('flora-miniprogram'), '基准图路径穿越响应不应泄露仓库文件');
    }
    info('基准图只读托管 200 JPEG，目录穿越与编码攻击均被拦截');

    step('校验 360° 接口已移除（/upload-turntable 返回 404）');
    const turntableRes = await requestJson(app.url, '/api/jobs/lychee-spiraea/upload-turntable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    checkEqual(turntableRes.status, 404, '/upload-turntable 应已移除并返回 404');
    const turntableCli = spawnSync('python3', [MEDIA_TOOLS, 'extract-turntable', '--help'], { encoding: 'utf8' });
    check(turntableCli.status !== 0, 'media-tools 应已移除 extract-turntable 子命令');
    const demospinCli = spawnSync('python3', [MEDIA_TOOLS, 'demo-spin', '--help'], { encoding: 'utf8' });
    check(demospinCli.status !== 0, 'media-tools 应已移除 demo-spin 子命令');
    info('360° 路由与 media-tools 子命令均已移除');

    step('POST /api/jobs（多角度参考图 + userPrompt + authorCaption + sourceMeta）跑通完整产出');
    const imageBuffer = fs.readFileSync(MOCK_IMAGE);
    const imageBuffer2 = fs.readFileSync(MOCK_SPECIES_IMAGE);
    const userPrompt = '保持浅粉荔枝玫瑰与奶白雾面纸，去掉原图手部与杂物，背景干净纯白。';
    const authorCaption = 'Soft pink peony & white tulip bouquet #flowers #bouquet';
    const sourceMeta = {
      platform: 'instagram',
      handle: 'aliceflower.sg',
      postUrl: 'https://www.instagram.com/p/DgP_ustHdHh/',
      authorCaption,
      tags: ['flowers', 'bouquet'],
      draftId: 'alice-001',
      blogger: 'aliceflower.sg',
      postCode: 'DgP_ustHdHh',
      slides: [1, ' 02 ', null, {}, false, ''],
      missingSpecies: [' 雪柳 ', 42, null, ''],
      hasPlushie: true,
      plushiePlacement: 'embedded',
      visualNotes: '内嵌玩偶',
      wrappingPalette: 'cream-white',
    };
    const form = new FormData();
    form.append('sourceNote', '端到端测试上传多角度参考图，已获授权用于 Flora Studio 测试。');
    form.append('copyrightNote', '端到端测试素材，仅限本地测试使用。');
    form.append('userPrompt', userPrompt);
    form.append('authorCaption', authorCaption);
    form.append('sourceMeta', JSON.stringify(sourceMeta));
    form.append('bouquet', JSON.stringify({ wrappingStyle: 'korean-matte', shelfTier: 'primary' }));
    form.append('images', new Blob([imageBuffer], { type: 'image/jpeg' }), 'bouquet-1.jpg');
    form.append('images', new Blob([imageBuffer2], { type: 'image/jpeg' }), 'bouquet-2.jpg');
    const createRes = await requestJson(app.url, '/api/jobs', { method: 'POST', body: form });
    checkEqual(createRes.status, 201, 'POST /api/jobs 应返回 201');
    assertNoSecrets(createRes.text, 'POST /api/jobs');
    const created = createRes.body;
    const jobId = created.id;
    check(typeof jobId === 'string' && jobId.length > 0, '新任务应有 id');
    checkEqual(created.status, 'ready_for_review', 'Demo 新任务应在完整产出后进入 ready_for_review');
    checkEqual(created.qa.summary.blocked, 0, '新任务不应有 block');
    check(created.qa.summary.canApprove === true, '新任务机器预审应通过');
    checkEqual(created.userPrompt, userPrompt, '任务记录应完整保存 userPrompt');
    checkEqual(created.authorCaption, authorCaption, '任务记录应完整保存 authorCaption');
    checkEqual(created.sourceMeta?.handle, 'aliceflower.sg', '任务记录应完整保存 sourceMeta');
    for (const key of ['draftId', 'blogger', 'postCode', 'hasPlushie', 'plushiePlacement', 'visualNotes']) {
      checkEqual(created.sourceMeta[key], sourceMeta[key], `sourceMeta 应保留 ${key}`);
    }
    checkEqual(created.sourceMeta.slides, [1, '02'], 'slides 仅保留数字和非空字符串');
    checkEqual(created.sourceMeta.missingSpecies, ['雪柳'], '缺失物种仅保留非空字符串');
    checkEqual(created.bouquet.wrappingPalette, 'cream-white', '来源包装色应写入花束');
    checkEqual(created.bouquet.wrappingStyle, 'korean-matte', '草稿包装风格应写入花束');
    checkEqual(created.bouquet.shelfTier, 'primary', '草稿层级应写入花束');
    checkEqual(created.bouquet.plushiePlacement, 'embedded', '来源玩偶位置应写入花束');
    checkEqual(created.qa.checks.find((c) => c.id === 'plushie.placement').level, 'pass', '内嵌玩偶应放行');
    checkEqual(created.clusterKey, deriveClusterKey(created.bouquet.form, created.ingredients), '任务聚类键应实时派生');
    const clusterCheck = created.qa.checks.find((c) => c.id === 'curation.cluster');
    checkEqual([clusterCheck.level, clusterCheck.clusterKey], ['pass', created.clusterKey], '聚类提示不得阻断签核');
    checkEqual(created.referenceUrls.length, 2, '多图上传应返回 2 个安全 referenceUrls');
    checkEqual(created.provenance.userPrompt, userPrompt, '任务 provenance 应保存 userPrompt');
    checkEqual(created.provenance.authorCaption, authorCaption, '任务 provenance 应保存 authorCaption');
    check(!created.qa.checks.some((c) => c.id === 'media.spin' || c.id === 'media.exploded'), '新任务 QA 不应含 360° 或爆炸图检查项');
    checkEqual(findKeyPaths(created, (key) => ['spin', 'spinAsset', 'turntable', 'turntableSource', 'priceMax', 'channel', 'explodedImageKey', 'explodedUrl'].includes(key)).length, 0, '新任务不应含 360°/价格/爆炸图/通道字段');
    check(created.newSpecies.some((sp) => sp.id === 'freesia' && sp.name === '小苍兰'), '新任务应自动建档新花材小苍兰');
    const catalogExisting = ['rose', 'spiraea', 'eucalyptus'];
    for (const id of catalogExisting) {
      check(created.ingredients.some((item) => item.speciesId === id && item.isNewSpecies === false), `Demo 草稿应含已有花材 ${id}`);
    }
    check(created.ingredients.some((item) => item.speciesId === 'freesia' && item.isNewSpecies === true), 'Demo 草稿应含新花材 freesia');
    check(created.ingredients.every((item) => item.role !== 'wrapping'), 'Demo 草稿不应再含包装项');
    checkEqual(created.qa.computedPetSafe, false, '含尤加利时系统建议 computedPetSafe=false');
    checkEqual(created.bouquet.petSafe, false, 'Demo 任务应正确标 petSafe=false');
    check(typeof created.bouquet.dailyLight === 'boolean', '花束应带 dailyLight 布尔字段');
    checkEqual(created.media.cover, 'media/cover/cover.jpg', '任务媒体键应为任务内相对路径');
    checkEqual(created.media.exploded, undefined, '新任务 media 不应含 exploded');
    check(created.mediaUrls.cover.startsWith(`/files/${jobId}/`), '应生成安全 /files 媒体 URL');
    checkEqual(created.mediaUrls.spin, undefined, '新任务 mediaUrls 不应含 spin');
    checkEqual(created.media.spin, undefined, '新任务 media 不应含 spin');

    step('策展字段、聚类与玩偶筛选，独立外置玩偶阻断签核和导出');
    const patchCuration = async (body) => {
      const result = await requestJson(app.url, `/api/jobs/${jobId}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      checkEqual(result.status, 200, 'PATCH 策展字段应成功');
      return result.body;
    };
    const changedAfterQA = structuredClone(created);
    changedAfterQA.bouquet.stems[0].petLabel = '陈旧分卡';
    assert.throws(() => exportBouquet(changedAfterQA, {
      distDir, jobDir: path.join(dataDir, 'jobs', jobId), qaReport: created.qa,
    }), /养宠库或花束配方已变更/, '旧 QA 不能放行签核后被改动的分卡');
    assertionCount += 1;
    check(!fs.existsSync(path.join(distDir, jobId)), '独立导出被旧 QA 拒绝后不可遗留空目录');
    addedAssertions++;
    const clusterRes = await requestJson(app.url, '/api/clusters');
    checkEqual(clusterRes.status, 200, 'GET /api/clusters 成功');
    const { totalJobs, clusters, clusterCount, multiItemClusters } = clusterRes.body;
    checkEqual(totalJobs, jobsRes.body.jobs.length + 1, '聚类应覆盖现有任务和新任务');
    checkEqual(clusterCount, clusters.length, '聚类总数准确');
    checkEqual(multiItemClusters, clusters.filter((c) => c.size > 1).length, '多成员簇数准确');
    check(clusters.every((c, i) => !i || c.size <= clusters[i - 1].size), '簇按大小降序');
    checkEqual(clusters.flatMap((c) => c.jobIds).sort(), [...jobsRes.body.jobs.map((j) => j.id), jobId].sort(), '每个任务仅计一次');
    const cluster = clusters.find((c) => c.clusterKey === created.clusterKey);
    check(cluster.size > 1 && cluster.size === created.clusterSize, '示例与上传任务同簇，大小应实时更新');
    checkEqual(`${cluster.form}::${cluster.mainSpeciesIds.join('+')}`, created.clusterKey, '聚类形态与主花一致');
    checkEqual(cluster.members.find((m) => m.id === jobId), {
      id: jobId, shortName: created.bouquet.shortName, status: created.status, wrappingPalette: 'cream-white',
      materialType: 'fresh',
      wrappingStyle: 'korean-matte', shelfTier: 'primary', plushiePlacement: 'embedded',
    }, '成员应完整返回策展摘要');
    const queryJobs = async (params) => (await requestJson(app.url, `/api/jobs?${new URLSearchParams(params)}`)).body.jobs;
    const siblings = await queryJobs({ clusterKey: created.clusterKey });
    checkEqual(siblings.map((j) => j.id), cluster.jobIds, '按簇筛选返回全部成员');
    const embedded = await queryJobs({ clusterKey: created.clusterKey, plushie: 'embedded' });
    checkEqual(embedded.map((j) => j.id), [jobId], '可组合筛选同簇内嵌玩偶');
    checkEqual(embedded[0].clusterSize, siblings.length, '筛选不改变全局簇大小');
    const detached = await patchCuration({
      bouquet: { plushiePlacement: 'detached', wrappingStyle: 'organza-lace', clusterKey: 'forged' },
      wrappingPalette: 'mint-sage', shelfTier: 'variant',
      ingredients: created.ingredients.map((item) => item.speciesId === 'spiraea' ? { ...item, role: 'main' } : item),
    });
    check(detached.clusterKey !== created.clusterKey && detached.clusterKey.includes('+'), '修改主花后应重算簇键');
    checkEqual(detached.bouquet.clusterKey, deriveClusterKey(detached.bouquet.form, detached.ingredients), '拒绝写入伪造簇键');
    checkEqual((await queryJobs({ clusterKey: detached.clusterKey })).map((j) => j.id), [jobId], '支持编码后的多主花键');
    checkEqual((await queryJobs({ clusterKey: created.clusterKey }))[0].clusterSize, cluster.size - 1, '换簇后原簇实时减员');
    checkEqual(detached.qa.checks.find((c) => c.id === 'plushie.placement').level, 'block', '外置玩偶必须红灯');
    checkEqual(detached.canApprove, false, '外置玩偶不可签核');
    for (const plushie of ['detached', 'any']) {
      checkEqual((await queryJobs({ plushie })).map((j) => j.id), [jobId], `${plushie} 应匹配外置玩偶`);
    }
    const blocked = await requestJson(app.url, `/api/jobs/${jobId}/approve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approver: '测试员' }),
    });
    checkEqual(blocked.status, 400, '外置玩偶签核应拒绝');
    check(blocked.body.error.includes('独立外置玩偶'), '阻断原因应含独立外置玩偶');
    assert.throws(() => exportBouquet(detached, { distDir, jobDir: path.join(dataDir, 'jobs', jobId), qaReport: created.qa }),
      /独立外置玩偶/, '旧绿灯报告也不能绕过导出门禁');
    assertionCount += 1;
    check(!fs.existsSync(path.join(distDir, jobId, 'v1')), '外置玩偶不得产生资产包');
    const cleared = await patchCuration({ ingredients: created.ingredients, sourceMeta: { hasPlushie: false }, plushiePlacement: 'none' });
    checkEqual(cleared.sourceMeta.hasPlushie, false, '仅有 false 的来源元数据也必须保留');
    checkEqual(cleared.qa.checks.find((c) => c.id === 'plushie.placement').level, 'pass', '去玩偶后放行');
    checkEqual(cleared.canApprove, true, '无玩偶可签核');
    checkEqual(await queryJobs({ plushie: 'any' }), [], '无玩偶不进入玩偶队列');
    const legacyPlushie = await patchCuration({ sourceMeta: { hasPlushie: true }, plushiePlacement: null });
    checkEqual(legacyPlushie.canApprove, true, '历史玩偶任务未填位置时向后兼容');
    checkEqual((await queryJobs({ plushie: 'any' })).map((j) => j.id), [jobId], '旧任务可根据 hasPlushie 筛选');
    checkEqual(await queryJobs({ plushie: 'embedded' }), [], '旧任务不可擅自判为内嵌');
    const restored = await patchCuration({ sourceMeta, plushiePlacement: 'embedded' });
    checkEqual(restored.bouquet.wrappingPalette, 'mint-sage', '重传来源信息不得抹掉已审校包装色');

    const pendingSpeciesRes = await requestJson(app.url, '/api/pending-species');
    checkEqual(pendingSpeciesRes.status, 200, 'GET /api/pending-species 应返回 200');
    check(pendingSpeciesRes.body.items.some((s) => s.id === 'freesia'), '待补单花池应汇总未入库新花材 freesia');

    const mediaPaths = jobMediaPaths(dataDir, jobId);
    const coverAudit = auditImage(mediaPaths.cover, 'cover');
    check(coverAudit.ok && coverAudit.width === 1200 && coverAudit.height === 1200, '影棚主图应为 1200×1200 安全 JPEG');
    const thumbAudit = auditImage(mediaPaths.coverThumb, 'cover', 600, 600);
    check(thumbAudit.ok && thumbAudit.width === 600 && thumbAudit.height === 600, '缩略图应为 600×600');
    const specimenAudit = auditImage(mediaPaths.freesia, 'specimen');
    check(specimenAudit.ok && specimenAudit.width === 960 && specimenAudit.height === 960, '新单花标本图应为 960×960 纯白');
    info(`新任务 ${jobId} · ${created.bouquet.shortName} · 多图 ${created.referenceUrls.length} 张 · QA ${created.qa.summary.passed}/${created.qa.summary.total} 通过`);

    step('校验静态文件、路径穿越与零 Key 泄露');
    const coverResponse = await fetch(`${app.url}${created.mediaUrls.cover}`);
    checkEqual(coverResponse.status, 200, '/files 应可安全访问任务媒体');
    check((coverResponse.headers.get('content-type') || '').startsWith('image/jpeg'), '/files 封面应返回 image/jpeg');
    const coverBytes = await coverResponse.arrayBuffer();
    check(coverBytes.byteLength > 1000, '/files 返回的封面应非空');
    for (const attackPath of [
      `/files/${jobId}/..%2F..%2Fpackage.json`,
      `/files/${jobId}/%2e%2e/%2e%2e/package.json`,
      `/files/${jobId}/media/..%2F..%2F..%2Fjobs.json`,
      `/files/${jobId}/..%5C..%5Cpackage.json`,
      `/species-files/rose/..%2F..%2F..%2Fpackage.json`,
    ]) {
      const attack = await fetch(`${app.url}${attackPath}`);
      check([400, 403, 404].includes(attack.status), `路径穿越请求应被拒绝：${attackPath} -> ${attack.status}`);
      const attackText = await attack.text();
      check(!attackText.includes('flora-miniprogram'), '路径穿越响应不应泄露仓库文件');
    }
    const rootRes = await fetch(`${app.url}/`);
    check(rootRes.status === 200, '根路径应可访问');
    const rootHtml = await rootRes.text();
    check(
      (rootRes.headers.get('content-type') || '').includes('text/html') &&
        rootHtml.includes('Flora Studio') &&
        rootHtml.includes('芙洛拉工作台'),
      'GET / 应返回工作台 HTML',
    );
    const dbOnDisk = fs.readFileSync(path.join(dataDir, 'jobs.json'), 'utf8');
    assertNoSecrets(dbOnDisk, 'jobs.json 持久化文件');
    const speciesOnDisk = fs.readFileSync(path.join(dataDir, 'species', 'species.json'), 'utf8');
    assertNoSecrets(speciesOnDisk, 'species.json 持久化文件');
    info('路径穿越拦截与 jobs.json / species.json 零 Key 校验通过');

    step('符号链接逃逸拦截与绝对路径边界校验');
    const escapeTarget = path.join(ROOT, 'package.json');
    const escapeRel = 'media/cover/escape-link.jpg';
    const escapeAbs = path.join(mediaPaths.jobDir, ...escapeRel.split('/'));
    fs.symlinkSync(escapeTarget, escapeAbs);
    const escapeRes = await fetch(`${app.url}/files/${jobId}/${escapeRel}`);
    check([400, 403, 404].includes(escapeRes.status), `任务媒体符号链接逃逸应被拒绝：${escapeRes.status}`);
    const escapeText = await escapeRes.text();
    check(!escapeText.includes('flora-miniprogram'), '符号链接逃逸响应不得泄露仓库文件');
    const staticEscapeLink = path.join(WORKBENCH, 'web', `.symlink-escape-${process.pid}.txt`);
    try {
      fs.symlinkSync(escapeTarget, staticEscapeLink);
      const staticEscapeRes = await fetch(`${app.url}/.symlink-escape-${process.pid}.txt`);
      check([400, 403, 404].includes(staticEscapeRes.status), `静态资源符号链接逃逸应被拒绝：${staticEscapeRes.status}`);
      const staticEscapeText = await staticEscapeRes.text();
      check(!staticEscapeText.includes('flora-miniprogram'), '静态符号链接逃逸响应不得泄露仓库文件');
    } finally {
      try {
        fs.unlinkSync(staticEscapeLink);
      } catch {
        // 忽略清理异常
      }
    }
    check(!validateQaForExport({ summary: created.qa.summary, checks: [] }).ok, '伪造绿灯但无明细必须拒绝');
    addedAssertions++;
    let symlinkExportRejected = false;
    try {
      exportBouquet(
        {
          id: jobId,
          bouquet: { id: jobId },
          media: {
            cover: escapeRel,
            coverThumb: 'media/cover/cover-600.jpg',
          },
          newSpecies: [],
        },
        {
          distDir: path.join(tempRoot, 'symlink-dist'),
          jobDir: mediaPaths.jobDir,
          qaReport: created.qa,
        },
      );
    } catch (error) {
      symlinkExportRejected = error?.statusCode === 400 && /符号链接|越出/.test(String(error.message || ''));
    }
    check(symlinkExportRejected, '导出读取应拒绝指向任务目录外部的符号链接');
    const badImagePathRes = await requestJson(app.url, `/api/jobs/${jobId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        newSpecies: [{ id: 'evil-flower', name: '恶意花', imagePath: '/etc/passwd' }],
      }),
    });
    checkEqual(badImagePathRes.status, 400, 'newSpecies 传入越界绝对 imagePath 应返回 400');
    check(String(badImagePathRes.body?.error || '').includes('imagePath'), '越界 imagePath 拒绝原因应指出 imagePath');
    info('任务媒体 / 静态资源 / 导出读取符号链接与绝对 imagePath 越界均被拦截');

    step('PATCH 误标 petSafe=true 触发 ASPCA 红灯与 approve 400');
    const badPatch = await requestJson(app.url, `/api/jobs/${jobId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bouquet: { petSafe: true } }),
    });
    checkEqual(badPatch.status, 200, 'PATCH petSafe=true 应保存成功以便进入预审');
    assertNoSecrets(badPatch.text, 'PATCH petSafe=true');
    checkEqual(badPatch.body.bouquet.petSafe, true, '人工修改应保留 petSafe=true 原值');
    check(badPatch.body.qa.summary.blocked >= 1, '误标 petSafe=true 应触发至少 1 个 block');
    checkEqual(badPatch.body.qa.summary.canApprove, false, '存在 block 时 canApprove 必须为 false');
    const petCheck = badPatch.body.qa.checks.find((c) => c.id === 'pet-safety.aspca');
    check(petCheck && petCheck.level === 'block', 'ASPCA 养宠安全应为 block 红灯');
    check(petCheck.computedPetSafe === false, '养宠预审应同步给出 computedPetSafe=false');
    check(petCheck.message.includes('尤加利'), '红灯文案应写明风险花材尤加利');
    check(petCheck.riskySpecies.some((item) => item.name.includes('尤加利')), '风险花材列表应含尤加利');
    check(petCheck.riskySpecies.some((item) => item.name.includes('尤加利')), '风险花材列表应含尤加利');
    checkEqual(badPatch.body.suggestedPetSafe, false, '系统建议 suggestedPetSafe 应为 false');
    const badApprove = await requestJson(app.url, `/api/jobs/${jobId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approver: '测试审校员', note: '不应通过' }),
    });
    checkEqual(badApprove.status, 400, '红灯状态调用 approve 必须返回 400 拒绝导出');
    check(String(badApprove.body.error).includes('拒绝导出'), 'approve 400 应返回清晰拒绝原因');
    check(!fs.existsSync(path.join(distDir, jobId, 'v1')), '红灯状态不得产生 v1 导出目录');
    assertNoSecrets(badApprove.text, 'approve 400');
    info(`红灯拦截：${petCheck.message.slice(0, 120)}…`);

    step('修正 petSafe=false、重抽 userPrompt 并验证 regenerate 切换');
    const fixPatch = await requestJson(app.url, `/api/jobs/${jobId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bouquet: { petSafe: false } }),
    });
    checkEqual(fixPatch.status, 200, 'PATCH petSafe=false 应成功');
    check(fixPatch.body.qa.summary.canApprove === true && fixPatch.body.qa.summary.blocked === 0, '修正后 QA 应通过');
    checkEqual(fixPatch.body.qa.computedPetSafe, false, '修正后 computedPetSafe 仍应提示系统建议');
    const qaRes = await requestJson(app.url, `/api/jobs/${jobId}/qa`, { method: 'POST' });
    checkEqual(qaRes.status, 200, 'POST /qa 应返回 200');
    check(qaRes.body.qa.summary.canApprove === true, '重跑 QA 应通过');
    const updatedPrompt = '保留浅粉荔枝玫瑰与小苍兰，奶白雾面纸更极简，完全去除原图手部与杂物。';
    const coverRegen = await requestJson(app.url, `/api/jobs/${jobId}/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'cover', userPrompt: updatedPrompt }),
    });
    checkEqual(coverRegen.status, 200, 'regenerate cover 应返回 200');
    checkEqual(coverRegen.body.userPrompt, updatedPrompt, '重抽单图传入新 userPrompt 应更新并生效');
    checkEqual(coverRegen.body.provenance.userPrompt, updatedPrompt, '重抽后 provenance.userPrompt 应同步更新');
    check(auditImage(mediaPaths.cover, 'cover').ok, '重抽封面应保持 1200×1200 合规');
    const legacyExplodedAi = await requestJson(app.url, `/api/jobs/${jobId}/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'exploded-ai' }),
    });
    checkEqual(legacyExplodedAi.status, 400, '已下线的 exploded-ai 重抽应返回 400');
    const legacyExplodedCompose = await requestJson(app.url, `/api/jobs/${jobId}/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'exploded-compose' }),
    });
    checkEqual(legacyExplodedCompose.status, 400, '已下线的 exploded-compose 重抽应返回 400');
    const specimenRegen = await requestJson(app.url, `/api/jobs/${jobId}/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'specimen', speciesId: 'freesia' }),
    });
    checkEqual(specimenRegen.status, 200, 'regenerate specimen 应返回 200');
    check(auditImage(mediaPaths.freesia, 'specimen').ok, '重抽新单花标本图应保持 960×960 合规');
    const badTarget = await requestJson(app.url, `/api/jobs/${jobId}/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'not-a-target' }),
    });
    checkEqual(badTarget.status, 400, '非法 regenerate target 应返回 400');
    info('已验证爆炸图 target 返回 400；cover/specimen 重抽与 userPrompt 更新通过');

    step('测试 replace-image 与 reject/QA 接口');
    const replaceRes = await requestJson(app.url, `/api/jobs/${jobId}/replace-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target: 'cover',
        imageBase64: `data:image/jpeg;base64,${imageBuffer.toString('base64')}`,
      }),
    });
    checkEqual(replaceRes.status, 200, 'replace-image cover 应返回 200');
    check(replaceRes.body.qa.summary.canApprove === true, 'replace-image 后 QA 应通过');
    check(auditImage(mediaPaths.cover, 'cover').ok, '替换封面应经过标准化为 1200×1200 合规');
    const cleanIngredients = replaceRes.body.ingredients.map((item) => ({
      role: item.role,
      speciesId: item.speciesId,
      name: item.name,
      latin: item.latin,
      isNewSpecies: item.isNewSpecies,
    }));
    const cleanPatch = await requestJson(app.url, `/api/jobs/${jobId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ingredients: cleanIngredients }),
    });
    checkEqual(cleanPatch.status, 200, '仅传品种与角色 PATCH ingredients 应返回 200');
    check(cleanPatch.body.qa.summary.canApprove === true, '仅传品种与角色 PATCH ingredients 应通过全部门禁');
    // 历史遗留字段回流防御：即使请求体带了 quantity/count/countText，也必须自动清洗剥离
    const legacyQuantityIngredients = cleanIngredients.map((item) =>
      item.speciesId === 'rose' && item.role === 'main'
        ? { ...item, quantity: '5 枝', count: 5, countText: '5 枝' }
        : item,
    );
    const ingredientPatch = await requestJson(app.url, `/api/jobs/${jobId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ingredients: legacyQuantityIngredients }),
    });
    checkEqual(ingredientPatch.status, 200, '带历史数量字段 PATCH ingredients 应返回 200 并自动清洗');
    check(
      ingredientPatch.body.ingredients.every(
        (item) => !('quantity' in item) && !('count' in item) && !('countText' in item),
      ),
      'PATCH ingredients 后应剥离历史 quantity/count/countText',
    );
    check(
      ingredientPatch.body.bouquet.recipeSummary.main.includes('荔枝玫瑰') &&
        !ingredientPatch.body.bouquet.recipeSummary.main.includes('5 枝') &&
        !/\d+\s*[枝支片扎朵把束]/.test(ingredientPatch.body.bouquet.recipeSummary.main),
      'PATCH ingredients 后 recipeSummary 仅保留纯品种名、绝不含 5 枝',
    );
    check(
      ingredientPatch.body.bouquet.stems.every((stem) => !('quantity' in stem) && !('count' in stem)),
      'PATCH ingredients 后派生的 stems 不含 quantity/count',
    );
    check(
      typeof ingredientPatch.body.bouquet.stemsSummary === 'string' &&
        ingredientPatch.body.bouquet.stemsSummary.includes('荔枝玫瑰'),
      'PATCH ingredients 后应即时重算 stemsSummary',
    );
    check(ingredientPatch.body.qa.summary.canApprove === true, 'PATCH ingredients 后应自动重跑 QA 并通过');
    const emptyReject = await requestJson(app.url, '/api/jobs/cappuccino-bucket/reject', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: '' }),
    });
    checkEqual(emptyReject.status, 400, '空驳回原因应返回 400');
    const rejectRes = await requestJson(app.url, '/api/jobs/cappuccino-bucket/reject', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: '请确认银叶菊新花材词条后再送审', reviewer: '测试审校员' }),
    });
    checkEqual(rejectRes.status, 200, 'reject 应返回 200');
    checkEqual(rejectRes.body.status, 'needs_attention', '驳回后状态应为 needs_attention');
    check(rejectRes.body.rejections.some((item) => item.reason.includes('银叶菊')), '驳回原因应记录在任务中');
    const badApprove2 = await requestJson(app.url, '/api/jobs/cappuccino-bucket/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approver: '测试审校员' }),
    });
    checkEqual(badApprove2.status, 400, '带黄灯待确认的任务 approve 应返回 400');
    info('replace-image 标准化与 reject 记录、黄灯拒绝导出均通过');

    step('发布事务：单花提交失败与主库提交失败都须恢复磁盘和内存');
    {
      const start = assertionCount;
      const before = structuredClone(app.store.getJob(jobId));
      const spHash = sha256File(app.speciesStore.speciesFile);
      const jobsHash = sha256File(app.store.jobsFile);
      const submit = () => requestJson(app.url, '/api/jobs/batch-approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Flora-Studio-Token': app.sessionToken },
        body: JSON.stringify({ items: [{ id: jobId, expectedUpdatedAt: before.updatedAt }] }),
      });
      for (const target of [app.speciesStore.speciesFile, app.store.jobsFile]) {
        const failed = await failRenameOnce((from, to) => to === target, submit);
        if (target === app.speciesStore.speciesFile) {
          checkEqual(failed.body.rejected[0].code, 'SPECIES_COMMIT_FAILED', '母库提交失败须逐项拒绝');
        } else {
          checkEqual(failed.status, 500, '主库提交失败须明确拒绝整批');
        }
        checkEqual(sha256File(app.speciesStore.speciesFile), spHash, '单花索引须逐字节恢复');
        checkEqual(sha256File(app.store.jobsFile), jobsHash, '花束索引须逐字节恢复');
        checkEqual(app.speciesStore.getSpecies('freesia'), null, '不得误留已发布单花');
        checkEqual(app.store.getJob(jobId), before, '内存任务和审批记录须恢复');
        check(!fs.existsSync(path.join(distDir, jobId, 'v1')), '失败不得遗留正式导出包');
        check(!fs.existsSync(path.join(distDir, jobId)), '首次发布失败不得遗留空目录');
        check(!fs.existsSync(app.speciesStore.speciesDir('freesia')), '失败不得遗留单花目录');
      }
      addedAssertions += assertionCount - start;
    }
    step('花束终审导出合规包、新单花自动沉淀花材库');
    const approveRes = await requestJson(app.url, `/api/jobs/${jobId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approver: '测试审校员', note: '端到端测试终审签核通过' }),
    });
    checkEqual(approveRes.status, 200, 'approve 应返回 200');
    assertNoSecrets(approveRes.text, 'approve 200');
    checkEqual(approveRes.body.status, 'published', '签核后任务状态应为 published');
    checkEqual(approveRes.body.version, 1, '首次签核应导出 v1');
    const pkgDir = path.join(distDir, jobId, 'v1');
    check(fs.existsSync(pkgDir), '应生成 dist-packages/<bouquet-id>/v1');
    const pkg = verifyBouquetPackage(pkgDir, jobId, updatedPrompt, { expectNewSpeciesId: 'freesia' });
    check(!Object.hasOwn(pkg.bouquet, 'materialType'), '历史未标材质不应强行回填到导出文件');
    const exportedCuration = {
      clusterKey: created.clusterKey, plushiePlacement: 'embedded', wrappingPalette: 'mint-sage',
      wrappingStyle: 'organza-lace', shelfTier: 'variant',
    };
    for (const [key, value] of Object.entries(exportedCuration)) {
      checkEqual(pkg.bouquet[key], value, `导出应保留顶层 ${key}`);
    }
    checkEqual(findKeyPaths([pkg.bouquet.recipeSummary, pkg.bouquet.stems],
      (key) => key === 'wrapping' || Object.hasOwn(exportedCuration, key)), [], '配方及花材不得混入包装和内部策展字段');
    checkEqual(pkg.qaReport.approvedBy, '测试审校员', 'qa-report 应记录签核人');
    checkEqual(pkg.qaReport.approvalNote, '端到端测试终审签核通过', 'qa-report 应记录签核备注');
    check(pkg.provenance.modelProviders.mode === 'demo', 'provenance 应记录 demo 模式');
    check(pkg.allFiles.every((file) => file.rel !== '..'), '导出文件路径应安全');
    const depositedRes = await requestJson(app.url, '/api/species/freesia');
    checkEqual(depositedRes.status, 200, '花束终审后小苍兰应自动沉淀进花材库');
    checkEqual(depositedRes.body.origin, 'workbench', '沉淀小苍兰应为工作台单花');
    checkEqual(depositedRes.body.status, 'published', '沉淀小苍兰状态应为 published');
    checkEqual(depositedRes.body.userPrompt, updatedPrompt, '沉淀小苍兰应继承任务 userPrompt');
    check(depositedRes.body.referenceImages.length >= 1, '沉淀小苍兰应保留参考图以便对比');
    check(
      depositedRes.body.referenceImages.every((item) => typeof item.url === 'string' && item.url.startsWith('/species-files/freesia/')),
      '沉淀小苍兰参考图应返回可访问 URL',
    );
    check(depositedRes.body.qaReport?.summary?.canApprove === true, '沉淀小苍兰应带通过的单花预审报告');
    info(`导出包 ${path.relative(tempRoot, pkgDir)}：${pkg.allFiles.length} 个文件；小苍兰已沉淀花材库`);

    step('已发布母库单花：旧绿灯不得跳过最新毒理和真图复验');
    {
      const start = assertionCount;
      const record = app.speciesStore.getSpecies('freesia');
      for (const omitted of ['schema.species', 'media.specimen', 'pet-safety.aspca', 'compliance.content']) {
        const incomplete = { ...record.qaReport, checks: record.qaReport.checks.filter((item) => item.id !== omitted) };
        check(!validateQaForExport(incomplete, { species: true }).ok, '缺少核心单花 QA 不得放行 ' + omitted);
      }
      const specimen = app.speciesStore.resolveSpeciesPath(record.id, record.media.specimen);
      const original = fs.readFileSync(specimen);
      const submit = () => requestJson(app.url, '/api/jobs/' + jobId + '/approve', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approver: '测试员' }),
      });
      try {
        app.speciesStore.saveSpecies({ ...record, petSafe: !record.petSafe });
        const blocked = await submit();
        checkEqual(blocked.status, 400, '已发布母库毒理冲突必须阻断');
        check(blocked.body.error.includes('复验'), '明确回报母库复验失败');
        app.speciesStore.saveSpecies(record);
        fs.writeFileSync(specimen, 'not a specimen');
        checkEqual((await submit()).status, 400, '文件存在但无效也必须拒绝');
        check(!fs.existsSync(path.join(distDir, jobId, 'v2')), '复验拦截不得产生下一版本');
        checkEqual(app.store.getJob(jobId).exports.length, 1, '拒绝项不得增加导出历史');
      } finally {
        fs.writeFileSync(specimen, original);
        app.speciesStore.saveSpecies(record);
      }
      addedAssertions += assertionCount - start;
    }
    step('花材库替换单花图后，单花标本保持 960×960 且独立于花束任务');
    const beforeSpeciesSpecimenHash = sha256File(path.join(dataDir, 'species', 'freesia', 'images', 'specimen.jpg'));
    const jobSpecimenBeforeHash = sha256File(mediaPaths.freesia);
    const alternateImageBase64 = fs.readFileSync(MOCK_SPECIES_IMAGE).toString('base64');
    const replaceSpeciesRes = await requestJson(app.url, '/api/species/freesia/replace-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: `data:image/jpeg;base64,${alternateImageBase64}` }),
    });
    checkEqual(replaceSpeciesRes.status, 200, 'species replace-image 应返回 200');
    checkEqual(replaceSpeciesRes.body.status, 'published', '替换已发布单花图后应保持 published');
    checkEqual(replaceSpeciesRes.body.qaReport.summary.blocked, 0, '替换单花图后预审应通过');
    const afterSpeciesSpecimenHash = sha256File(path.join(dataDir, 'species', 'freesia', 'images', 'specimen.jpg'));
    check(afterSpeciesSpecimenHash !== beforeSpeciesSpecimenHash, '花材库单花图应已被替换');
    check(auditImage(path.join(dataDir, 'species', 'freesia', 'images', 'specimen.jpg'), 'specimen').ok, '替换后的单花图应为 960×960 纯白底');
    checkEqual(sha256File(mediaPaths.freesia), jobSpecimenBeforeHash, '花束任务内旧新单花图不应被改写');
    info('花材库母库单花替换与 960×960 纯白底校验通过');

    step('花材库全流程：POST /api/species（userPrompt）→ 误标拦截 400 → 修正终审导出 v1');
    const speciesPrompt = '保持单朵栀子花居中原貌，去掉背景叶片与手部，纯白底标本。';
    const speciesForm = new FormData();
    speciesForm.append('nameHint', '栀子花');
    speciesForm.append('userPrompt', speciesPrompt);
    speciesForm.append(
      'referenceImages',
      new Blob([fs.readFileSync(MOCK_SPECIES_IMAGE)], { type: 'image/jpeg' }),
      'gardenia-ref.jpg',
    );
    const createSpeciesRes = await requestJson(app.url, '/api/species', { method: 'POST', body: speciesForm });
    checkEqual(createSpeciesRes.status, 201, 'POST /api/species 应返回 201');
    assertNoSecrets(createSpeciesRes.text, 'POST /api/species');
    const gardenia = createSpeciesRes.body;
    checkEqual(gardenia.id, 'gardenia', '识花应识别出栀子花 id=gardenia');
    checkEqual(gardenia.origin, 'workbench', '新建单花 origin 应为 workbench');
    checkEqual(gardenia.status, 'draft', '新建单花初始状态应为 draft');
    checkEqual(gardenia.userPrompt, speciesPrompt, '新建单花应记录 userPrompt');
    checkEqual(gardenia.petSafe, false, '有毒栀子花 petSafe 必须为 false');
    check(String(gardenia.petLabel).includes('毒'), '栀子花 petLabel 应提示有毒');
    check(Array.isArray(gardenia.referenceImages) && gardenia.referenceImages.length === 1, '新建单花应返回 referenceImages 以便对比原图');
    check(typeof gardenia.referenceImages[0].url === 'string', '参考图应带可访问 URL');
    check(typeof gardenia.specimenUrl === 'string' && gardenia.specimenUrl.startsWith('/species-files/gardenia/'), '单花应返回标本图 URL');
    check(Boolean(gardenia.qaReport) && gardenia.qaReport.summary.blocked === 0, '正确标为有毒的栀子花预审应通过');
    const refFetch = await fetch(`${app.url}${gardenia.referenceImages[0].url}`);
    checkEqual(refFetch.status, 200, '单花参考图应可访问');
    const specimenFetch = await fetch(`${app.url}${gardenia.specimenUrl}`);
    checkEqual(specimenFetch.status, 200, '单花标本图应可访问');
    const gardeniaSpecimenPath = path.join(tempRoot, 'gardenia-specimen.jpg');
    fs.writeFileSync(gardeniaSpecimenPath, Buffer.from(await specimenFetch.arrayBuffer()));
    const gardeniaAudit = auditImage(gardeniaSpecimenPath, 'specimen');
    check(gardeniaAudit.ok && gardeniaAudit.width === 960 && gardeniaAudit.height === 960, '新建单花标本图应为 960×960 纯白底');
    info(`新建单花 ${gardenia.id}：petSafe=${gardenia.petSafe}，QA ${gardenia.qaReport.summary.passed}/${gardenia.qaReport.summary.total}`);

    const mislabelRes = await requestJson(app.url, '/api/species/gardenia', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ petSafe: true, petLabel: '对猫狗友好' }),
    });
    checkEqual(mislabelRes.status, 200, 'PATCH 误标 petSafe=true 应保存成功以便进入预审');
    check(mislabelRes.body.qaReport.summary.blocked >= 1, '误标有毒花 petSafe=true 应被单花预审 block');
    const speciesPetCheck = mislabelRes.body.qaReport.checks.find((c) => c.id === 'pet-safety.aspca');
    check(speciesPetCheck && speciesPetCheck.level === 'block', '单花 ASPCA 硬门禁应为 block');
    check(speciesPetCheck.message.includes('栀子') || speciesPetCheck.message.includes('petSafe'), '单花红灯文案应写明物种与 petSafe');
    const badSpeciesApprove = await requestJson(app.url, '/api/species/gardenia/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approver: '测试审校员', note: '不应放行' }),
    });
    checkEqual(badSpeciesApprove.status, 400, '单花存在 ASPCA 红灯时 approve 必须返回 400 拒绝入库');
    check(String(badSpeciesApprove.body.error).includes('拒绝入库'), '单花 approve 400 应返回清晰拒绝原因');
    check(!fs.existsSync(path.join(distDir, 'species', 'gardenia', 'v1')), '红灯状态不得产生单花导出目录');
    assertNoSecrets(badSpeciesApprove.text, 'species approve 400');
    const fixSpeciesRes = await requestJson(app.url, '/api/species/gardenia', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ petSafe: false, petLabel: PET_LABELS.toxic }),
    });
    checkEqual(fixSpeciesRes.status, 200, '修正栀子花 petSafe=false 应成功');
    checkEqual(fixSpeciesRes.body.qaReport.summary.blocked, 0, '修正后单花预审应无 block');
    {
      const start = assertionCount;
      const original = structuredClone(app.speciesStore.getSpecies('gardenia'));
      const failed = await failRenameOnce((from, to) => to === app.speciesStore.speciesFile,
        () => requestJson(app.url, '/api/species/gardenia/approve', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approver: '测试员' }),
        }));
      check(failed.status >= 400, '单花落盘失败须拒绝');
      check(!fs.existsSync(path.join(distDir, 'species', 'gardenia', 'v1')), '单花落盘失败不得遗留导出包');
      check(!fs.existsSync(path.join(distDir, 'species', 'gardenia')), '单花失败不得遗留空目录');
      checkEqual(app.speciesStore.getSpecies('gardenia'), original, '单花落盘失败不得污染内存');
      addedAssertions += assertionCount - start;
    }
    const approveSpeciesRes = await requestJson(app.url, '/api/species/gardenia/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approver: '测试审校员', note: '栀子花单花终审入库' }),
    });
    checkEqual(approveSpeciesRes.status, 200, '修正后单花 approve 应返回 200');
    checkEqual(approveSpeciesRes.body.status, 'published', '单花终审后状态应为 published');
    checkEqual(approveSpeciesRes.body.version, 1, '单花首次终审应导出 v1');
    const speciesPkgDir = path.join(distDir, 'species', 'gardenia', 'v1');
    check(fs.existsSync(speciesPkgDir), '应生成 dist-packages/species/<id>/v1');
    const speciesPkg = verifySpeciesPackage(speciesPkgDir, 'gardenia', speciesPrompt);
    checkEqual(speciesPkg.exportedSpecies.name, '栀子花', '单花导出 species.json 名称应为栀子花');
    checkEqual(speciesPkg.exportedSpecies.petSafe, false, '单花导出 petSafe 应为 false');

    const speciesUnpublishRes = await requestJson(app.url, '/api/species/gardenia/unpublish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    checkEqual(speciesUnpublishRes.status, 200, 'POST /api/species/:id/unpublish 应返回 200');
    checkEqual(speciesUnpublishRes.body.status, 'ready_for_review', '单花撤回后状态应为 ready_for_review');
    checkEqual(speciesUnpublishRes.body.exports.length, 1, '单花撤回应保留历史导出记录');
    checkEqual(speciesUnpublishRes.body.latestExport?.version, 1, '单花撤回应保留 latestExport');
    checkEqual(speciesUnpublishRes.body.qaReport.summary.blocked, 0, '单花撤回后重跑 QA 应无 block');
    check(fs.existsSync(speciesPkgDir), '单花撤回不应删除硬盘导出包 v1');
    check(
      speciesUnpublishRes.body.referenceImages.length >= 1,
      '单花撤回应保留已有图片/参考图',
    );
    const approveSpeciesAfterUnpublish = await requestJson(app.url, '/api/species/gardenia/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approver: '测试审校员', note: '撤回待审后重新终审入库' }),
    });
    checkEqual(approveSpeciesAfterUnpublish.status, 200, '单花撤回后再次 approve 应返回 200');
    checkEqual(approveSpeciesAfterUnpublish.body.status, 'published', '单花撤回后再次终审应恢复 published');
    checkEqual(approveSpeciesAfterUnpublish.body.version, 2, '单花撤回后再次终审应递增为 v2');
    check(
      fs.existsSync(path.join(distDir, 'species', 'gardenia', 'v2', 'qa-report.json')),
      '应生成单花重新发布 v2 导出包',
    );

    const updatedSpeciesPrompt = '保持单朵栀子花居中，更干净的纯白背景，完全去除所有背景杂物。';
    const regenerateSpeciesRes = await requestJson(app.url, '/api/species/gardenia/regenerate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userPrompt: updatedSpeciesPrompt }),
    });
    checkEqual(regenerateSpeciesRes.status, 200, 'POST /api/species/:id/regenerate 应返回 200');
    checkEqual(regenerateSpeciesRes.body.userPrompt, updatedSpeciesPrompt, '单花重抽传入新 userPrompt 应更新并生效');
    checkEqual(regenerateSpeciesRes.body.qaReport.summary.blocked, 0, '单花重抽后预审应通过');
    const approveSpeciesV3 = await requestJson(app.url, '/api/species/gardenia/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approver: '测试审校员', note: '单花重抽后再次终审' }),
    });
    checkEqual(approveSpeciesV3.status, 200, '单花再次 approve 应返回 200');
    checkEqual(approveSpeciesV3.body.version, 3, '单花再次终审应递增为 v3');
    check(fs.existsSync(path.join(distDir, 'species', 'gardenia', 'v3', 'qa-report.json')), '应生成单花 v3 导出包');
    verifySpeciesPackage(path.join(distDir, 'species', 'gardenia', 'v3'), 'gardenia', updatedSpeciesPrompt);
    const v1SpeciesProvenance = JSON.parse(
      fs.readFileSync(path.join(speciesPkgDir, 'provenance.json'), 'utf8'),
    );
    checkEqual(v1SpeciesProvenance.userPrompt, speciesPrompt, '单花 v1 历史包 provenance 不应被覆盖');
    const speciesQaRes = await requestJson(app.url, '/api/species/gardenia/qa', { method: 'POST' });
    checkEqual(speciesQaRes.status, 200, 'POST /api/species/:id/qa 应返回 200');
    checkEqual(speciesQaRes.body.qaReport.summary.blocked, 0, '单花重跑 QA 应通过');
    const emptySpeciesReject = await requestJson(app.url, '/api/species/gardenia/reject', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: '' }),
    });
    checkEqual(emptySpeciesReject.status, 400, '单花空驳回原因应返回 400');
    const rejectSpeciesRes = await requestJson(app.url, '/api/species/gardenia/reject', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: '请补充花语故事后再送审', reviewer: '测试审校员' }),
    });
    checkEqual(rejectSpeciesRes.status, 200, '单花 reject 应返回 200');
    checkEqual(rejectSpeciesRes.body.status, 'rejected', '单花驳回后状态应为 rejected');
    check(rejectSpeciesRes.body.rejections.some((item) => item.reason.includes('花语故事')), '单花驳回原因应记录');
    const openMissingSpecies = await requestJson(app.url, '/api/species/not-a-real-flower/open-export', { method: 'POST' });
    checkEqual(openMissingSpecies.status, 404, '单花 open-export 不存在花材应返回 404');
    info(`花材库全流程：${'gardenia'} 误标拦截 → 修正终审 v1/v2/v3 → 撤回待审再发布 → 驳回记录通过`);

    step('再次签核验证花束版本号自动递增 v2');
    const approveV2 = await requestJson(app.url, `/api/jobs/${jobId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approver: '测试审校员', note: '二次签核版本递增验证' }),
    });
    checkEqual(approveV2.status, 200, '二次 approve 应返回 200');
    checkEqual(approveV2.body.version, 2, '再次签核应自动递增为 v2');
    check(fs.existsSync(path.join(distDir, jobId, 'v2', 'qa-report.json')), '应生成 v2 导出包');
    const v1Again = JSON.parse(fs.readFileSync(path.join(pkgDir, 'qa-report.json'), 'utf8'));
    check(v1Again.export?.version === 1, 'v1 历史导出包不应被覆盖');
    checkEqual(approveV2.body.exports.length, 2, '任务应记录 2 次导出');
    const openMissing = await requestJson(app.url, '/api/jobs/not-a-real-job/open-export', { method: 'POST' });
    checkEqual(openMissing.status, 404, 'open-export 不存在任务应返回 404');
    info('版本递增 v2 通过，v1 保留完整');

    step('Flora 基准花束直接更新发布 v1、撤回待审与恢复发布 v2');
    const baseJobId = 'flora-tulip-moss-box';
    const approveBaseV1 = await requestJson(app.url, `/api/jobs/${baseJobId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approver: '测试审校员', note: '基准花束直接更新发布 v1' }),
    });
    checkEqual(approveBaseV1.status, 200, '基准花束更新发布应返回 200（读取 mock 基准封面不报错）');
    assertNoSecrets(approveBaseV1.text, '基准花束 approve v1');
    checkEqual(approveBaseV1.body.status, 'published', '基准花束发布后状态应为 published');
    checkEqual(approveBaseV1.body.version, 1, '基准花束首次更新发布应导出 v1');
    const basePkgV1 = path.join(distDir, baseJobId, 'v1');
    check(fs.existsSync(path.join(basePkgV1, 'qa-report.json')), '应生成基准花束 dist-packages/<id>/v1');
    const basePkg = verifyBouquetPackage(basePkgV1, baseJobId, '', { expectEmptyNewSpecies: true });
    checkEqual(basePkg.qaReport.approvedBy, '测试审校员', '基准花束导出包应记录签核人');

    step('基准花束撤回待审并再次发布 v2，保留历史导出与图片');
    const unpublishBaseRes = await requestJson(app.url, `/api/jobs/${baseJobId}/unpublish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    checkEqual(unpublishBaseRes.status, 200, 'POST /api/jobs/:id/unpublish 应返回 200');
    checkEqual(unpublishBaseRes.body.status, 'ready_for_review', '花束撤回后状态应为 ready_for_review');
    checkEqual(unpublishBaseRes.body.exports.length, 1, '花束撤回应保留历史导出记录');
    checkEqual(unpublishBaseRes.body.latestExport?.version, 1, '花束撤回应保留 latestExport');
    checkEqual(unpublishBaseRes.body.qa.summary.canApprove, true, '花束撤回后重跑 QA 应保持通过');
    check(fs.existsSync(path.join(basePkgV1, 'qa-report.json')), '花束撤回不应删除硬盘导出包 v1');
    const approveBaseV2 = await requestJson(app.url, `/api/jobs/${baseJobId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approver: '测试审校员', note: '基准花束撤回待审后重新发布 v2' }),
    });
    checkEqual(approveBaseV2.status, 200, '花束撤回后再次 approve 应返回 200');
    checkEqual(approveBaseV2.body.status, 'published', '花束撤回后再次发布应恢复 published');
    checkEqual(approveBaseV2.body.version, 2, '花束撤回后再次发布应递增为 v2');
    check(fs.existsSync(path.join(distDir, baseJobId, 'v2', 'qa-report.json')), '应生成花束 v2 导出包');
    const baseV1Again = JSON.parse(fs.readFileSync(path.join(basePkgV1, 'qa-report.json'), 'utf8'));
    checkEqual(baseV1Again.export?.version, 1, '基准花束 v1 历史包不应被覆盖');
    assertNoSecrets(approveBaseV2.text, '基准花束 approve v2');

    step('其他基准花束可直接更新发布 v1（无爆炸图依赖）');
    const approveSecondRes = await requestJson(app.url, '/api/jobs/flora-pink-rose-basket/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approver: '测试审校员', note: '基准花束更新发布验证' }),
    });
    checkEqual(approveSecondRes.status, 200, '基准花束 flora-pink-rose-basket approve 应返回 200');
    checkEqual(approveSecondRes.body.status, 'published', '基准花束直接发布后应保持 published');
    checkEqual(approveSecondRes.body.version, 1, '基准花束直接发布应导出 v1');
    const secondPkgV1 = path.join(distDir, 'flora-pink-rose-basket', 'v1');
    check(fs.existsSync(path.join(secondPkgV1, 'qa-report.json')), '应生成 flora-pink-rose-basket v1 标准包');
    verifyBouquetPackage(secondPkgV1, 'flora-pink-rose-basket', '', { expectEmptyNewSpecies: true });
    assertNoSecrets(approveSecondRes.text, '基准花束 flora-pink-rose-basket approve');

    step('待补单花延迟模式：deferNewSpeciesSpecimens 不阻塞花束建档且保留 ASPCA 门禁');
    // 前序步骤已将 freesia 正式发布入母库；撤回为未发布状态以验证未入库新花材进入待补单花池（同时验证未发布单花不进入运行时词表）
    const unpubFreesiaForDefer = await requestJson(app.url, '/api/species/freesia/unpublish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    checkEqual(unpubFreesiaForDefer.status, 200, '测试前将 freesia 撤回待审应返回 200');
    const deferForm = new FormData();
    deferForm.append('deferNewSpeciesSpecimens', 'true');
    deferForm.append('authorCaption', 'Deferred specimen test bouquet');
    deferForm.append('images', new Blob([imageBuffer], { type: 'image/jpeg' }), 'defer-1.jpg');
    const deferRes = await requestJson(app.url, '/api/jobs', { method: 'POST', body: deferForm });
    checkEqual(deferRes.status, 201, 'deferNewSpeciesSpecimens=true 创建花束应返回 201');
    const deferSpecCheck = deferRes.body.qa.checks.find((c) => c.id === 'media.specimen');
    checkEqual(deferSpecCheck?.level, 'warn', '延迟补拍单花时 media.specimen 应为 warn 而非 block');
    checkEqual(deferRes.body.qa.summary.blocked, 0, '延迟补拍单花不应阻塞任务建档');
    const deferPool = await requestJson(app.url, '/api/pending-species');
    check(deferPool.body.items.some((s) => s.id === 'freesia' && s.specimenPending === true), '待补单花池应标记 specimenPending=true');
    const deferToxicPatch = await requestJson(app.url, `/api/jobs/${deferRes.body.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bouquet: { petSafe: true } }),
    });
    checkEqual(deferToxicPatch.status, 200, '延迟模式误标 petSafe=true 的 PATCH 应正常写回并重跑 QA');
    const deferPetCheck = deferToxicPatch.body.qa.checks.find((c) => c.id === 'pet-safety.aspca');
    checkEqual(deferPetCheck?.level, 'block', '延迟补拍模式下 ASPCA 养宠毒理依然保持硬红灯拦截');
    const deferBlockedApprove = await requestJson(app.url, `/api/jobs/${deferRes.body.id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approver: '测试审校员' }),
    });
    checkEqual(deferBlockedApprove.status, 400, '延迟补拍模式下触发毒理红灯时严禁批准导出');
    info('基准花束发布/撤回/v2 升级与待补单花延迟流程（含 ASPCA 硬门禁）均通过');

    step('极简直传成品图与零白边输出校验（花束 + 单花）');
    const directForm = new FormData();
    directForm.append('coverImage', new Blob([imageBuffer], { type: 'image/jpeg' }), 'studio-finished.jpg');
    directForm.append('nameHint', '测试直传手捧花');
    directForm.append('authorCaption', 'Direct studio upload caption');
    directForm.append(
      'ingredients',
      JSON.stringify([
        { speciesId: 'rose', name: '荔枝玫瑰', role: 'main' },
        { speciesId: 'spiraea', name: '雪柳', role: 'foliage' },
      ]),
    );
    directForm.append(
      'bouquet',
      JSON.stringify({
        name: '直传无白边测试手捧',
        shortName: '直传测试束',
        form: 'bouquet',
        petSafe: true,
      }),
    );
    const directRes = await requestJson(app.url, '/api/jobs', { method: 'POST', body: directForm });
    checkEqual(directRes.status, 201, '直传 coverImage 创建花束应返回 201');
    checkEqual(directRes.body.provenance?.image?.provider, 'direct-upload', '直传成品图 provenance 应标记 direct-upload');
    checkEqual(directRes.body.referenceImages?.length || 0, 0, '未附原帖图时 referenceImages 应为空而不把成品图混入');
    checkEqual(directRes.body.bouquet?.name, '直传无白边测试手捧', '预填花束名称应原样保留');
    checkEqual(directRes.body.qa?.summary?.canApprove, true, '直传规范成品图与全安全花材应通过全部机器预审');
    const directCoverAbs = path.join(dataDir, 'jobs', directRes.body.id, directRes.body.media.cover);
    const directEdge = JSON.parse(
      spawnSync(
        'python3',
        [
          '-c',
          'import json,sys; from PIL import Image; im=Image.open(sys.argv[1]).convert("RGB"); w,h=im.size; print(json.dumps({"w":w,"h":h,"c00":list(im.getpixel((0,0)))}))',
          directCoverAbs,
        ],
        { encoding: 'utf8' },
      ).stdout,
    );
    checkEqual(directEdge.w, 1200, '直传成品主图宽应为 1200');
    checkEqual(directEdge.h, 1200, '直传成品主图高应为 1200');
    check(directEdge.c00[0] < 238, `零白边输出不应在灰底成品图四角硬刷 #F6F6F8 白边（实测 ${directEdge.c00.join(',')}）`);

    const directSpForm = new FormData();
    directSpForm.append('specimenImage', new Blob([fs.readFileSync(MOCK_SPECIES_IMAGE)], { type: 'image/jpeg' }), 'specimen-finished.jpg');
    directSpForm.append('nameHint', '重瓣洋桔梗直传测试');
    directSpForm.append('category', 'cut-flower');
    const directSpRes = await requestJson(app.url, '/api/species', { method: 'POST', body: directSpForm });
    checkEqual(directSpRes.status, 201, '直传 specimenImage 新增单花应返回 201');
    checkEqual(directSpRes.body.species?.provenance?.image?.provider, 'direct-upload', '单花直传 provenance 应标记 direct-upload');
    const appJsText = fs.readFileSync(path.resolve(THIS_DIR, '..', 'web', 'app.js'), 'utf8');
    check(!appJsText.includes('提前给模型的提示词'), '极简直传弹窗应已移除「提前给模型的提示词」文案');
    check(!appJsText.includes('data-action="regen-cover"'), '极简直传主舞台应已移除花束「重抽」按钮');
    info('极简直传成品图、零白边像素校验与前端按钮清理均通过');

    step('仿真工艺花束独立质检、母库隔离与组合筛选');
    const libraryFile = path.join(dataDir, 'species', 'species.json');
    const libraryBefore = sha256File(libraryFile);
    const craftForm = new FormData();
    craftForm.append('images', new Blob([imageBuffer], { type: 'image/jpeg' }), 'craft.jpg');
    craftForm.append('sourceMeta', JSON.stringify({ materialType: 'artificial', plushiePlacement: 'embedded' }));
    craftForm.append('bouquet', JSON.stringify({ form: 'box', petSafe: false }));
    craftForm.append('ingredients', '[]');
    const craftRes = await requestJson(app.url, '/api/jobs', { method: 'POST', body: craftForm });
    checkEqual(craftRes.status, 201, '仿真空配料导入成功');
    const craft = craftRes.body;
    checkEqual([craft.status, craft.qa.summary.canApprove, craft.suggestedPetSafe], ['ready_for_review', true, false],
      '仿真花束全绿且不可建议植物无毒');
    checkEqual([craft.materialType, craft.bouquet.materialType, craft.sourceMeta.materialType],
      Array(3).fill('artificial'), '来源材质透传至花束和任务');
    checkEqual([craft.ingredients, craft.newSpecies, craft.bouquet.stems, craft.bouquet.speciesIds],
      [[], [], [], []], '仿真花束不得从识图草稿回填植物');
    checkEqual([craft.bouquet.stemsSummary, craft.bouquet.recipeSummary.main],
      ['仿真工艺花束', '仿真工艺花材（不入花鉴）'], '空配料保留工艺摘要');
    checkEqual(craft.clusterKey, 'gift-box::artificial', '仿真任务独立聚类');
    for (const id of ['catalog.references', 'pet-safety.aspca']) {
      checkEqual(qaLevel(craft.qa, id), 'pass', `合规仿真花束通过 ${id}`);
    }
    for (const stems of [null, undefined, '']) {
      check(!validateBouquet({ ...craft.bouquet, stems }).valid, '仿真花束仍要求 stems 为数组');
    }
    const polluted = { ...craft, newSpecies: [{ id: 'fake-rose', name: '仿真玫瑰' }] };
    const unsafe = { ...craft, bouquet: { ...craft.bouquet, petSafe: true } };
    for (const petSafe of [true, undefined, null, 'false', 0]) {
      check(validateBouquet({ ...craft.bouquet, petSafe }).details.some((e) => e.field === 'petSafe'),
        '仿真花束只接受严格布尔值 false');
    }
    const linked = { ...craft, ingredients: sampleIngredients };
    const orphan = { ...craft, bouquet: { ...craft.bouquet, stems: [{ ...derivedStems[0], speciesId: undefined }] } };
    const craftPreview = buildPreviewModel({ job: { ...craft, ingredients: [{ role: 'main', name: '玫瑰' }] } });
    checkEqual(craftPreview.stems, [], '仿真花材不显示单花分卡');
    checkEqual(craftPreview.recipe.main, craft.bouquet.recipeSummary.main, '仿真预览保留工艺摘要');
    for (const dirty of [polluted, linked, unsafe, orphan]) {
      const qa = runAutoQA(dirty);
      checkEqual(qaLevel(qa, dirty === unsafe ? 'pet-safety.aspca' : 'catalog.references'), 'block',
        '误带物种、植物引用或伪造安全标必须阻断');
      if (dirty === polluted) checkEqual(qaLevel(qa, 'pet-safety.aspca'), 'block', '仿真新物种不得跳过毒理门禁');
      checkEqual(depositJobNewSpeciesToLibrary({ job: dirty, speciesStore: {
        getSpecies() { assert.fail('仿真花束不得访问单花母库'); },
        saveSpecies() { assert.fail('仿真花束不得写入单花母库'); },
      } }), [], '即使绕过 QA 也不得沉淀仿真物种');
      assert.throws(() => buildExportBouquet(dirty), /仿真工艺花束/, '导出必须独立复查材质红线');
    }
    assert.throws(() => buildExportBouquet(craft, ['fake-rose']), /仿真工艺花束/, '禁止外部传入待导出仿真物种');
    const patchCraft = (body) => requestJson(app.url, `/api/jobs/${craft.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    checkEqual((await patchCraft({ materialType: 'plastic' })).status, 400, '非法材质不得落库');
    checkEqual((await patchCraft({ newSpecies: polluted.newSpecies })).status, 400, '禁止追加仿真物种');
    const mappedCraft = await patchCraft({ ingredients: sampleIngredients });
    checkEqual(qaLevel(mappedCraft.body.qa, 'catalog.references'), 'block', '人工挂靠植物必须阻断');
    const unlinkedCraft = await patchCraft({ ingredients: [{ role: 'main', name: '玫瑰' }] });
    checkEqual([unlinkedCraft.body.ingredients[0].speciesId, unlinkedCraft.body.bouquet.speciesIds,
      unlinkedCraft.body.newSpecies], [null, [], []], '工艺原料即使与植物同名也不得自动匹配');
    const dried = await patchCraft({ materialType: 'dried-preserved', ingredients: [] });
    checkEqual(qaLevel(dried.body.qa, 'catalog.references'), 'block', '切换为干花后恢复植物门禁');
    checkEqual((await queryJobs({ materialType: 'dried-preserved' })).map((j) => j.id), [craft.id], '仅命中干花');
    const craftPatch = await patchCraft({ bouquet: {
      materialType: 'artificial', stemsSummary: '手工纸花', recipeSummary: { main: '皱纹纸花' },
    } });
    checkEqual([craftPatch.status, craftPatch.body.status, craftPatch.body.bouquet.petSafe],
      [200, 'ready_for_review', false], '切回仿真应再次全绿');
    const craftFilter = { materialType: 'artificial', clusterKey: craft.clusterKey, plushie: 'embedded', status: 'ready_for_review' };
    checkEqual((await queryJobs(craftFilter)).map((j) => j.id), [craft.id], '仿真、聚类、玩偶与状态可组合筛选');
    for (const mismatch of [{ status: 'published' }, { plushie: 'none' }, { clusterKey: 'box::' }, { materialType: 'fresh' }]) {
      checkEqual(await queryJobs({ ...craftFilter, ...mismatch }), [], '任一条件不符均应排除');
    }
    const freshJobs = await queryJobs({ materialType: 'fresh' });
    check(freshJobs.some((j) => j.id === jobId && !j.bouquet.materialType) &&
      freshJobs.every((j) => j.materialType === 'fresh' && j.id !== craft.id), '鲜花命中未标任务并排除仿真花');
    const craftClusters = (await requestJson(app.url, '/api/clusters')).body.clusters;
    checkEqual(craftClusters.flatMap((c) => c.members).find((m) => m.id === craft.id).materialType,
      'artificial', '聚类成员保留材质');
    checkEqual(sha256File(libraryFile), libraryBefore, '仿真导入与编辑不得改变母库');

    step('重启服务：基准花束幂等预加载且不覆盖用户修改');
    const totalJobsBeforeRestart = (await requestJson(app.url, '/api/jobs')).body.jobs.length;
    await app.close();
    app = null;
    app = await startServer({
      port: 0,
      dataDir,
      distDir,
      env: {
        ...process.env,
        STUDIO_PORT: '0',
        VISION_PROVIDER: 'demo',
        IMAGE_PROVIDER: 'demo',
        VISION_API_KEY: SECRET_VISION,
        IMAGE_API_KEY: SECRET_IMAGE,
      },
    });
    const restartedJobsRes = await requestJson(app.url, '/api/jobs');
    checkEqual(restartedJobsRes.status, 200, '重启后 GET /api/jobs 应返回 200');
    checkEqual(
      restartedJobsRes.body.jobs.length,
      totalJobsBeforeRestart,
      '重启后不应重复预加载基准花束',
    );
    const restartedBaseJobs = restartedJobsRes.body.jobs.filter((job) => job.origin === 'flora-base');
    const restartedJob = restartedJobsRes.body.jobs.find((job) => job.id === jobId);
    checkEqual(restartedJob.sourceMeta.draftId, sourceMeta.draftId, '重启迁移保留 draftId');
    checkEqual(restartedJob.bouquet.wrappingStyle, 'organza-lace', '重启迁移保留包装风格');
    checkEqual(restartedBaseJobs.length, 24, '重启后基准花束数量应保持 24');
    const cakeAfterRestart = restartedJobsRes.body.jobs.find((job) => job.id === baseJobId);
    checkEqual(cakeAfterRestart.status, 'published', '重启后用户重新发布状态不应被覆盖');
    checkEqual(cakeAfterRestart.exports.length, 2, '重启后用户导出历史不应被覆盖');
    checkEqual(cakeAfterRestart.latestExport?.version, 2, '重启后 latestExport 应保留');
    check(
      fs.existsSync(path.join(distDir, baseJobId, 'v2', 'images', 'cover.jpg')),
      '重启后用户发布的 v2 成品图不应被覆盖或删除',
    );
    checkEqual(cakeAfterRestart.media?.exploded, undefined, '重启后基准花束不应残留 exploded 字段');
    check(
      JSON.parse(fs.readFileSync(path.join(basePkgV1, 'qa-report.json'), 'utf8')).export?.version === 1,
      '重启后 v1 导出历史包仍应保留',
    );
    assertNoSecrets(restartedJobsRes.text, '重启后 GET /api/jobs');
    info(`重启后任务数仍为 ${totalJobsBeforeRestart}，基准花束用户修改与历史导出均完整保留`);

    step('重启后签核仿真花束，验证导出与母库零写入');
    const restoredCraft = (await queryJobs({ materialType: 'artificial' }))[0];
    checkEqual([restoredCraft.id, restoredCraft.bouquet.materialType, restoredCraft.bouquet.stemsSummary,
      restoredCraft.bouquet.recipeSummary.main], [craft.id, 'artificial', '手工纸花', '皱纹纸花'], '材质与工艺摘要持久化');
    const beforeApproval = sha256File(libraryFile);
    const craftApproval = await requestJson(app.url, `/api/jobs/${craft.id}/approve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approver: '工艺审校员' }),
    });
    checkEqual(craftApproval.status, 200, '仿真花束终审可导出');
    const craftPackage = verifyBouquetPackage(path.join(distDir, craft.id, 'v1'), craft.id, craft.userPrompt,
      { expectEmptyNewSpecies: true });
    checkEqual([craftPackage.bouquet.materialType, craftPackage.bouquet.petSafe, craftPackage.bouquet.stems,
      craftPackage.newSpecies], ['artificial', false, [], []], '仿真导出禁止安全标与植物条目');
    checkEqual(sha256File(libraryFile), beforeApproval, '签核导出不得改变花鉴母库');

    step('防复活配置（studio-prefs.json 与环境变量）：跳过 3 条演示与 24 条 flora-base');
    const prefsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-studio-prefs-test-'));
    let prefsApp = null;
    let envOnlyApp = null;
    try {
      const prefsDataDir = path.join(prefsRoot, 'data');
      const prefsDistDir = path.join(prefsRoot, 'dist-packages');
      fs.mkdirSync(prefsDataDir, { recursive: true });
      const cleanEnv = {
        ...process.env,
        STUDIO_PORT: '0',
        VISION_PROVIDER: 'demo',
        IMAGE_PROVIDER: 'demo',
        VISION_API_KEY: SECRET_VISION,
        IMAGE_API_KEY: SECRET_IMAGE,
        FLORA_SKIP_SEED_JOBS: '',
        FLORA_SKIP_FLORA_BASE: '',
      };
      checkEqual(
        readStudioPrefs(prefsDataDir, cleanEnv),
        { skipSeedJobs: false, skipFloraBase: false },
        '缺少 studio-prefs.json 时默认不跳过预加载',
      );
      fs.writeFileSync(path.join(prefsDataDir, 'studio-prefs.json'), '{}\n', 'utf8');
      checkEqual(
        readStudioPrefs(prefsDataDir, cleanEnv),
        { skipSeedJobs: false, skipFloraBase: false },
        'studio-prefs.json 缺少字段时默认不跳过预加载',
      );
      checkEqual(
        readStudioPrefs(prefsDataDir, {
          ...cleanEnv,
          FLORA_SKIP_SEED_JOBS: '1',
          FLORA_SKIP_FLORA_BASE: '1',
        }),
        { skipSeedJobs: true, skipFloraBase: true },
        '环境变量 FLORA_SKIP_SEED_JOBS=1 与 FLORA_SKIP_FLORA_BASE=1 应覆盖为 true',
      );

      fs.writeFileSync(
        path.join(prefsDataDir, 'studio-prefs.json'),
        JSON.stringify({ skipSeedJobs: true, skipFloraBase: true }, null, 2) + '\n',
        'utf8',
      );
      checkEqual(
        readStudioPrefs(prefsDataDir, cleanEnv),
        { skipSeedJobs: true, skipFloraBase: true },
        'readStudioPrefs 应正确读取 studio-prefs.json 中的防复活配置',
      );

      prefsApp = await startServer({
        port: 0,
        dataDir: prefsDataDir,
        distDir: prefsDistDir,
        env: cleanEnv,
      });
      const emptyJobsRes = await requestJson(prefsApp.url, '/api/jobs');
      checkEqual(emptyJobsRes.status, 200, '防复活模式空库 GET /api/jobs 应返回 200');
      checkEqual(emptyJobsRes.body.jobs.length, 0, '防复活模式下 3 条演示与 24 条 flora-base 均不得复活');
      const emptyClustersRes = await requestJson(prefsApp.url, '/api/clusters');
      checkEqual(emptyClustersRes.status, 200, '防复活模式空库 GET /api/clusters 应返回 200');
      checkEqual(emptyClustersRes.body.totalJobs, 0, '防复活模式空库聚类总数应为 0');
      const prefsSpeciesRes = await requestJson(prefsApp.url, '/api/species');
      checkEqual(prefsSpeciesRes.status, 200, '防复活模式 GET /api/species 应正常运行');
      check(prefsSpeciesRes.body.species.length > 0, '防复活模式单花母库应正常加载');

      const realForm = new FormData();
      realForm.append('coverImage', new Blob([imageBuffer], { type: 'image/jpeg' }), 'real-shop.jpg');
      realForm.append(
        'ingredients',
        JSON.stringify([
          { speciesId: 'rose', name: '荔枝玫瑰', role: 'main', countText: '5 枝' },
          { speciesId: 'spiraea', name: '雪柳', role: 'foliage', countText: '2 枝' },
        ]),
      );
      realForm.append(
        'bouquet',
        JSON.stringify({
          name: '防复活真实花店测试束',
          shortName: '真实花店束',
          form: 'bouquet',
          petSafe: true,
        }),
      );
      const createRealRes = await requestJson(prefsApp.url, '/api/jobs', { method: 'POST', body: realForm });
      checkEqual(createRealRes.status, 201, '防复活模式下写入真实花店任务应返回 201');
      check(
        createRealRes.body.ingredients.every((item) => !('quantity' in item) && !('count' in item) && !('countText' in item)) &&
          createRealRes.body.bouquet.recipeSummary.main === '荔枝玫瑰' &&
          createRealRes.body.bouquet.recipeSummary.foliage === '雪柳',
        '新录入即使遗留 countText 也应自动剥离并在 recipeSummary 仅输出纯品种名',
      );
      const realJobId = createRealRes.body.id;

      await prefsApp.close();
      prefsApp = null;
      prefsApp = await startServer({
        port: 0,
        dataDir: prefsDataDir,
        distDir: prefsDistDir,
        env: cleanEnv,
      });
      const restartedPrefsJobsRes = await requestJson(prefsApp.url, '/api/jobs');
      checkEqual(restartedPrefsJobsRes.status, 200, '防复活模式重启后 GET /api/jobs 应返回 200');
      checkEqual(restartedPrefsJobsRes.body.jobs.length, 1, '防复活模式重启后应仅保留 1 条真实花店任务');
      checkEqual(restartedPrefsJobsRes.body.jobs[0].id, realJobId, '防复活模式重启后应精准保留原真实任务 ID');
      check(
        !restartedPrefsJobsRes.body.jobs.some(
          (job) =>
            job.origin === 'flora-base' ||
            ['lychee-spiraea', 'cappuccino-bucket', 'blue-star-bouquet'].includes(job.id),
        ),
        '防复活模式重启后不得出现任何 flora-base 或演示任务',
      );
      const restartedClustersRes = await requestJson(prefsApp.url, '/api/clusters');
      checkEqual(restartedClustersRes.status, 200, '防复活模式重启后 GET /api/clusters 应返回 200');
      checkEqual(restartedClustersRes.body.totalJobs, 1, '防复活模式重启后聚类总数应为 1');

      const envDataDir = path.join(prefsRoot, 'env-only-data');
      const envDistDir = path.join(prefsRoot, 'env-only-dist');
      envOnlyApp = await startServer({
        port: 0,
        dataDir: envDataDir,
        distDir: envDistDir,
        env: {
          ...cleanEnv,
          FLORA_SKIP_SEED_JOBS: '1',
          FLORA_SKIP_FLORA_BASE: '1',
        },
      });
      const envJobsRes = await requestJson(envOnlyApp.url, '/api/jobs');
      checkEqual(envJobsRes.status, 200, '纯环境变量防复活模式 GET /api/jobs 应返回 200');
      checkEqual(envJobsRes.body.jobs.length, 0, '纯环境变量防复活模式同样应跳过 27 条占位/演示任务');
      info('防复活配置（studio-prefs.json 与环境变量双通道）及重启幂等性通过');
    } finally {
      if (envOnlyApp) {
        try {
          await envOnlyApp.close();
        } catch {
          // 忽略关闭异常
        }
      }
      if (prefsApp) {
        try {
          await prefsApp.close();
        } catch {
          // 忽略关闭异常
        }
      }
      try {
        fs.rmSync(prefsRoot, { recursive: true, force: true });
      } catch {
        // 忽略清理异常
      }
    }

    step('Phase 1-A：compliance.mjs 64-hex sha256 与私有 authorCaption 回归 + exporter 零透出');
    {
      const complianceOf = (qa) => qa.checks.find((c) => c.id === 'compliance.content');
      const jobContent = (data, config = {}) =>
        complianceOf(runAutoQA({ sourceNote: '授权素材', copyrightNote: '仅测试', ...data }, { config }));
      // 含连续 10 位 0 开头数字子串（0108888888）的合法 64 位十六进制 SHA-256
      const shaWithZeroLandline = 'a1b2c3d4e501088888889f0123456789abcdef0123456789abcdef0123456789';
      check(contact(shaWithZeroLandline), '裸 64-hex 含 0 开头 10 位数字子串本身会命中座机正则');
      checkEqual(
        jobContent({
          sourceFiles: [{ role: 'reference', path: 'source/ref-1.jpg', sha256: shaWithZeroLandline }],
          provenance: { referenceFiles: [{ name: 'ref-1.jpg', sha256: shaWithZeroLandline }] },
        }).level,
        'pass',
        '精确路径 sourceFiles[i].sha256 与 provenance.referenceFiles[i].sha256 的纯 64-hex 必须放行',
      );
      // 非 64-hex 伪装或非精确路径必须拦截
      for (const badShaCase of [
        { sourceFiles: [{ sha256: shaWithZeroLandline.slice(0, 63) }] },
        { sourceFiles: [{ sha256: shaWithZeroLandline + 'a' }] },
        { sourceFiles: [{ sha256: '010-88888888' }] },
        { sourceFiles: [{ sha256: '加V联系我' }] },
        { provenance: { referenceFiles: [{ sha256: 'https://evil.test/' + shaWithZeroLandline }] } },
        { bouquet: { name: shaWithZeroLandline } },
        { card: { greeting: shaWithZeroLandline } },
        { sourceFiles: { sha256: shaWithZeroLandline } },
        { provenance: { otherFiles: [{ sha256: shaWithZeroLandline }] } },
        { 'sourceFiles.0.sha256': shaWithZeroLandline },
      ]) {
        checkEqual(jobContent(badShaCase).level, 'block', '非 64-hex 或非精确 sha256 路径必须拦截');
      }
      // 私有非导出 authorCaption 含 IG 联系方式/广告极限词应放行，但含密钥/凭据必须拦截
      const noisyCaption = 'Order via DM / WeChat: floral_shop888 / 微信 13800001234 全网最低 100% 绝对安全 https://instagram.com/demo';
      checkEqual(
        jobContent({
          authorCaption: noisyCaption,
          provenance: { authorCaption: noisyCaption, sourceMeta: { authorCaption: noisyCaption } },
          sourceMeta: { authorCaption: noisyCaption },
        }).level,
        'pass',
        '私有非导出原帖 authorCaption 含联系方式/宣传词不得触发公开内容误报',
      );
      const fakeSk = 'sk-' + 'leakTest1234567890';
      for (const secretCaption of [
        { authorCaption: `note ${fakeSk}` },
        { provenance: { authorCaption: `token ${SECRET_VISION}` } },
        { sourceMeta: { authorCaption: 'api_key=abcdef1234567890' } },
        { authorCaption: '-----BEGIN PRIVATE KEY-----' },
      ]) {
        const res = jobContent(secretCaption, { visionApiKey: SECRET_VISION });
        check(
          res.level === 'block' && res.issues.some((i) => i.type === 'secret-leak'),
          '私有 authorCaption 含密钥或敏感凭据必须触发 secret-leak 拦截',
        );
      }
      // 公开可发布字段仍然 100% 严格拦截
      for (const publicBad of [
        { bouquet: { aiReason: '欢迎加微信 13800001234' } },
        { card: { greeting: '全网最低价' } },
        { sourceNote: '联系 WeChat: demo' },
        { copyrightNote: '百分百无毒无害' },
        { ingredients: [{ role: 'main', name: '绝对安全玫瑰' }] },
        { newSpecies: [{ id: 'demo-sp', story: '加V看实拍' }] },
      ]) {
        checkEqual(jobContent(publicBad).level, 'block', '可发布公开字段违规必须 100% 拦截');
      }
      // 核验 exporter 产出的全部公开文件严禁透出 authorCaption
      const exportedPkgDir = path.join(distDir, jobId, 'v1');
      for (const file of walkFiles(exportedPkgDir)) {
        if (!file.rel.endsWith('.json')) continue;
        const parsed = JSON.parse(fs.readFileSync(file.full, 'utf8'));
        checkEqual(
          findKeyPaths(parsed, (k) => k === 'authorCaption').length,
          0,
          `导出包 ${file.rel} 严禁透出 authorCaption`,
        );
      }
      info('64-hex sha256 精确豁免、私有 authorCaption 密钥保留与 exporter 零透出全部通过');
    }

    const beforeHardening = assertionCount;
    step('Phase 1 安全回归：单条签核、跨端口和状态变更鉴权');
    {
      const status = await rawRequest(app.url, '/api/status');
      checkEqual(status.headers.get('set-cookie'), null, '状态接口不得写跨端口 Cookie');
      check(status.body.csrfToken === app.sessionToken, '同源状态返回有效令牌');
      for (const headers of [{ Origin: 'http://127.0.0.1:1' }, { 'Sec-Fetch-Site': 'same-site' }, { Origin: 'http://localhost:' + app.port }]) {
        const foreign = await rawRequest(app.url, '/api/status', { headers });
        check(!foreign.body.csrfToken && !foreign.headers.has('access-control-allow-origin'), '非同源不可获取令牌');
      }
      const origin = app.url;
      const json = { 'Content-Type': 'application/json' };
      const token = { 'X-Flora-Studio-Token': app.sessionToken };
      const auth = { ...json, Origin: origin, ...token };
      const valid = JSON.stringify({ approver: '测试员' });
      for (const route of ['/api/jobs/lychee-spiraea', '/api/species/rose']) {
        for (const [headers, body, expected] of [
          [{ ...json, Origin: origin }, valid, 403],
          [{ ...json, Origin: origin, Cookie: 'flora_studio_csrf=' + app.sessionToken }, valid, 403],
          [{ ...json, Origin: origin, 'X-Flora-CSRF-Token': app.sessionToken }, valid, 403],
          [{ ...auth, 'X-Flora-Studio-Token': 'x'.repeat(app.sessionToken.length) }, valid, 403],
          [{ ...auth, 'X-Flora-Studio-Token': 'x' }, valid, 403],
          [{ ...auth, Origin: 'http://127.0.0.1:1' }, valid, 403],
          [{ ...json, ...token }, valid, 403],
          [{ ...auth, 'Sec-Fetch-Site': 'cross-site' }, valid, 403],
          [{ ...auth, 'Content-Type': 'application/jsonx' }, valid, 415],
          ...['', '   ', 'null', '[]', '{', '{}', '{"approver":[]}'].map((body) => [auth, body, 400]),
        ]) {
          const res = await rawRequest(origin, route + '/approve', { method: 'POST', headers, body });
          checkEqual(res.status, expected, route + ' 非法签核请求必须被拦截');
        }
        for (const suffix of ['', '/qa', '/replace-image', '/regenerate', '/unpublish', '/reject', '/open-export']) {
          const res = await rawRequest(origin, route + suffix, { method: suffix ? 'POST' : 'PATCH', headers: { ...json, Origin: origin }, body: '{}' });
          checkEqual(res.status, 403, route + suffix + ' 必须带令牌');
        }
      }
      for (const route of ['/api/jobs', '/api/species']) {
        const res = await rawRequest(origin, route, { method: 'POST', headers: { Origin: origin }, body: new FormData() });
        checkEqual(res.status, 403, '创建上传接口必须鉴权');
      }
    }
    step('Phase 1 锁回归：强杀、所有权与陈旧锁');
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-lock-'));
      try {
        const lock = acquireStudioLock(dir);
        fs.writeFileSync(lock.lockPath, JSON.stringify({ ...lock.meta, token: 'replaced' }));
        check(!lock.isHeld(), '同 inode 已替换所有者时必须失效');
        check(!lock.release() && fs.existsSync(lock.lockPath), '不得释放其他所有者的锁');
        fs.unlinkSync(lock.lockPath);
        const script = "import { acquireStudioLock } from './workbench/server/studio-lock.mjs'; acquireStudioLock(process.argv[1]); process.kill(process.pid, 'SIGKILL');";
        const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, dir], { cwd: ROOT });
        checkEqual(child.signal, 'SIGKILL', '强杀真实临时写进程');
        const previous = fs.readFileSync(lock.lockPath, 'utf8');
        assert.throws(() => acquireStudioLock(dir), { code: 'STUDIO_LOCK_STALE' });
        assertionCount++;
        checkEqual(fs.readFileSync(lock.lockPath, 'utf8'), previous, '陈旧锁仅诊断，绝不偷锁');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    addedAssertions += assertionCount - beforeHardening;

    step('Phase 1-B：跨进程 .studio.lock 独占互斥锁（第二进程禁先 init/seed、inode 不变、仅释放自有锁）');
    {
      const lockBeforeStat = fs.lstatSync(app.lockPath);
      const lockMeta = readStudioLock(dataDir);
      checkEqual(lockMeta.pid, process.pid, '.studio.lock 应记录当前主进程 PID');
      checkEqual(lockMeta.port, app.port, '.studio.lock 应原地更新已绑定端口');
      check(typeof lockMeta.host === 'string' && lockMeta.host.length > 0, '.studio.lock 应记录 host');
      check(typeof lockMeta.owner === 'string' && lockMeta.owner.length > 0, '.studio.lock 应记录 owner');
      check(!Number.isNaN(Date.parse(lockMeta.startedAt)), '.studio.lock 应记录合法 startedAt');
      const jobsJsonPath = path.join(dataDir, 'jobs.json');
      const jobsDigestBefore = sha256File(jobsJsonPath);
      const jobsMtimeBefore = fs.statSync(jobsJsonPath).mtimeMs;

      // 启动真实第二子进程争抢同一 dataDir：必须先被 .studio.lock 拦截，绝不触碰 jobs.json 或误删主进程锁
      const contenderScript = `
        import { startServer } from ${JSON.stringify(path.join(WORKBENCH, 'server', 'index.mjs'))};
        import { createStore } from ${JSON.stringify(path.join(WORKBENCH, 'server', 'store.mjs'))};
        let serverCode = '';
        let storeCode = '';
        try {
          await startServer({ port: 0, dataDir: ${JSON.stringify(dataDir)}, distDir: ${JSON.stringify(distDir)} });
        } catch (err) {
          serverCode = err?.code || err?.message || 'ERR';
        }
        try {
          const s = createStore({ dataDir: ${JSON.stringify(dataDir)}, distDir: ${JSON.stringify(distDir)} });
          s.init();
        } catch (err) {
          storeCode = err?.code || err?.message || 'ERR';
        }
        process.stdout.write(JSON.stringify({ serverCode, storeCode }));
      `;
      const contender = spawnSync(process.execPath, ['--input-type=module', '-e', contenderScript], {
        encoding: 'utf8',
        timeout: 15000,
      });
      checkEqual(contender.status, 0, `第二进程争锁探测脚本应正常退出：${contender.stderr}`);
      const contenderOut = JSON.parse(contender.stdout);
      checkEqual(contenderOut.serverCode, 'STUDIO_LOCKED', '第二进程 startServer 必须在 init/seed 前因 STUDIO_LOCKED 拒绝');
      checkEqual(contenderOut.storeCode, 'STUDIO_LOCKED', '第二进程直接调用 store.init() 必须被 STUDIO_LOCKED 拒绝');
      check(fs.existsSync(app.lockPath), '第二进程失败退出绝不可误删第一进程持有的 .studio.lock');
      const lockAfterStat = fs.lstatSync(app.lockPath);
      checkEqual(lockAfterStat.ino, lockBeforeStat.ino, '.studio.lock inode 必须保持不变');
      checkEqual(sha256File(jobsJsonPath), jobsDigestBefore, '第二进程争锁失败期间 jobs.json 内容必须零改动');
      checkEqual(fs.statSync(jobsJsonPath).mtimeMs, jobsMtimeBefore, '第二进程争锁失败期间 jobs.json mtime 必须零改动');
      info(`跨进程 .studio.lock 拦截验证通过（pid=${lockMeta.pid}, port=${lockMeta.port}, ino=${lockBeforeStat.ino}）`);
    }

    step('Phase 1-C：受控批量导入 POST /api/imports/batch（安全鉴权、拒绝直写发布、幂等重放、409 冲突与并发串行）');
    {
      const batchCoverB64 = imageBuffer.toString('base64');
      const baseImportItem = {
        shopId: 'starry-shop',
        draftId: 'starry-phase1-001',
        sourceRevision: 'rev-1',
        sourceNote: '批量导入测试来源备注，已获本地测试授权。',
        copyrightNote: '仅用于本地自动化测试。',
        userPrompt: '干净白底法式玫瑰手捧。',
        authorCaption: 'DM @starry WeChat 13800001234 全网最低',
        coverImage: { filename: 'starry-001.jpg', dataBase64: batchCoverB64 },
        bouquet: {
          name: '星语柔粉玫瑰手捧',
          shortName: '星语柔粉玫瑰',
          form: 'bouquet',
          petSafe: true,
        },
        ingredients: [
          { role: 'main', speciesId: 'rose', name: '荔枝玫瑰', latin: 'Rosa hybrida', isNewSpecies: false },
          { role: 'secondary', speciesId: 'lisianthus', name: '奶白洋桔梗', latin: 'Eustoma grandiflorum', isNewSpecies: false },
        ],
      };

      // 安全红线：无令牌 / 错令牌 / 非法 Origin / 跨站 Sec-Fetch-Site / 非 JSON Content-Type / 企图直写 published
      const noTokenRes = await requestJson(app.url, '/api/imports/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [baseImportItem] }),
      });
      checkEqual(noTokenRes.status, 403, '缺少本地受保护令牌调用 /api/imports/batch 必须返回 403');

      const badOriginRes = await requestJson(app.url, '/api/imports/batch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Flora-Studio-Token': app.sessionToken,
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ items: [baseImportItem] }),
      });
      checkEqual(badOriginRes.status, 403, '非本机允许 Origin 必须返回 403');

      const wrongPortOriginRes = await requestJson(app.url, '/api/imports/batch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Flora-Studio-Token': app.sessionToken,
          Origin: `http://127.0.0.1:${app.port === 55555 ? 55556 : 55555}`,
        },
        body: JSON.stringify({ items: [baseImportItem] }),
      });
      checkEqual(wrongPortOriginRes.status, 403, '其他 localhost 端口 Origin 必须返回 403');

      const crossSiteRes = await requestJson(app.url, '/api/imports/batch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Flora-Studio-Token': app.sessionToken,
          'Sec-Fetch-Site': 'cross-site',
        },
        body: JSON.stringify({ items: [baseImportItem] }),
      });
      checkEqual(crossSiteRes.status, 403, 'Sec-Fetch-Site: cross-site 必须返回 403');

      const nonJsonRes = await requestJson(app.url, '/api/imports/batch', {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain',
          'X-Flora-Studio-Token': app.sessionToken,
        },
        body: JSON.stringify({ items: [baseImportItem] }),
      });
      checkEqual(nonJsonRes.status, 415, '非 application/json Content-Type 必须返回 415');

      for (const forbiddenStatus of ['approved', 'published', 'exported']) {
        const forgedStatus = await requestJson(app.url, '/api/imports/batch', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Flora-Studio-Token': app.sessionToken,
          },
          body: JSON.stringify({ items: [{ ...baseImportItem, status: forbiddenStatus }] }),
        });
        checkEqual(forgedStatus.status, 400, `服务端必须拒绝客户端直写 status=${forbiddenStatus}`);
      }

      // 合法批量导入（同时并发两条相同幂等键请求，检验串行写队列与幂等去重）
      const importItem2 = {
        ...baseImportItem,
        draftId: 'starry-phase1-002',
        bouquet: {
          name: '星语奶油抱抱桶',
          shortName: '星语奶油抱桶',
          form: 'bucket',
          petSafe: true,
        },
      };
      const importHeaders = {
        'Content-Type': 'application/json',
        'X-Flora-Studio-Token': app.sessionToken,
        Origin: app.url,
      };
      const [concurrentA, concurrentB] = await Promise.all([
        requestJson(app.url, '/api/imports/batch', {
          method: 'POST',
          headers: importHeaders,
          body: JSON.stringify({ items: [baseImportItem, importItem2] }),
        }),
        requestJson(app.url, '/api/imports/batch', {
          method: 'POST',
          headers: importHeaders,
          body: JSON.stringify({ items: [baseImportItem, importItem2] }),
        }),
      ]);
      checkEqual([concurrentA.status, concurrentB.status], [200, 200], '并发同键同内容导入应全部 200');
      const totalImportedAcrossBoth = concurrentA.body.importedCount + concurrentB.body.importedCount;
      const totalReplayedAcrossBoth = concurrentA.body.replayedCount + concurrentB.body.replayedCount;
      checkEqual([totalImportedAcrossBoth, totalReplayedAcrossBoth], [2, 2], '并发同键同内容必须仅实际落库 1 次、另 1 次幂等重放');
      const importedJobId1 = concurrentA.body.results[0].jobId;
      const importedJobId2 = concurrentA.body.results[1].jobId;
      checkEqual(importedJobId1, concurrentB.body.results[0].jobId, '并发幂等重放必须返回相同 jobId');
      checkEqual(concurrentA.body.results[0].status, 'ready_for_review', '批量导入后由服务端重算 QA 决定 ready_for_review 状态');
      checkEqual(concurrentA.body.results[0].canApprove, true, '合规批量导入项应通过服务端重算 QA');

      // 同键异内容必须返回 409 Conflict
      const conflictRes = await requestJson(app.url, '/api/imports/batch', {
        method: 'POST',
        headers: importHeaders,
        body: JSON.stringify({
          items: [
            {
              ...baseImportItem,
              bouquet: { ...baseImportItem.bouquet, shortName: '篡改同键花束' },
            },
          ],
        }),
      });
      checkEqual(conflictRes.status, 409, '同幂等键 (shopId, draftId, sourceRevision) 不同内容必须返回 409');

      // 验证批量导入后的紧凑 JSON 存储 + qa-cache.json 拆分
      const rawJobsText = fs.readFileSync(path.join(dataDir, 'jobs.json'), 'utf8');
      check(!rawJobsText.includes('\n  "jobs":'), 'jobs.json 必须以紧凑 JSON 持久化（零缩进）');
      const parsedDiskJobs = JSON.parse(rawJobsText);
      check(typeof parsedDiskJobs.generation === 'string' && parsedDiskJobs.generation.length > 0, 'jobs.json 应含同代 generation');
      check(parsedDiskJobs.jobs.every((j) => !('qa' in j)), 'jobs.json 主记录不应再内嵌可重算派生 qa');
      const diskApprovedJob = parsedDiskJobs.jobs.find((j) => j.id === jobId);
      check(
        Array.isArray(diskApprovedJob.approvals) &&
          diskApprovedJob.approvals.length > 0 &&
          Array.isArray(diskApprovedJob.exports) &&
          diskApprovedJob.exports.length > 0 &&
          Array.isArray(diskApprovedJob.history) &&
          diskApprovedJob.history.length > 0,
        'jobs.json 主记录必须原样保留不可变的 approvals / exports / history 审计字段',
      );
      const qaCachePath = path.join(dataDir, 'qa-cache.json');
      check(fs.existsSync(qaCachePath), '应同目录拆分落盘 qa-cache.json');
      const parsedQaCache = JSON.parse(fs.readFileSync(qaCachePath, 'utf8'));
      checkEqual(parsedQaCache.generation, parsedDiskJobs.generation, 'qa-cache.json 必须与 jobs.json 同代 generation 绑定');
      checkEqual(parsedQaCache.petDbDigest, PET_DB_DIGEST, 'qa-cache.json 必须绑定当前 pet-safety-db 摘要');
      check(Boolean(parsedQaCache.entries[importedJobId1]?.qa), 'qa-cache.json 应包含新导入任务的派生 QA');

      step('批量导入：替换中断、账本写序与待审单花');
      {
        const start = assertionCount;
        const dir = app.store.jobDir(importedJobId1);
        const oldInode = fs.statSync(dir).ino;
        const ledgerFile = app.store.importLedgerFile;
        const indexes = [app.store.qaCacheFile, app.store.jobsFile, ledgerFile];
        const hashes = indexes.map(sha256File);
        const snapshot = app.store.getVersion();
        const replacement = {
          ...baseImportItem, sourceRevision: 'rev-2',
          ingredients: [...baseImportItem.ingredients, { role: 'secondary', speciesId: 'freesia', name: '小苍兰', isNewSpecies: true }],
          newSpecies: [{ id: 'freesia', name: '小苍兰', latin: 'Freesia refracta', needsReview: true, vibe: '原始待审词条' }],
        };
        const submit = () => requestJson(app.url, '/api/imports/batch', {
          method: 'POST', headers: importHeaders, body: JSON.stringify({ items: [replacement] }),
        });
        for (const target of [dir, app.store.jobsFile, ledgerFile]) {
          const order = [];
          const failed = await failRenameOnce((from, to) => {
            if (indexes.includes(to) && from.includes('.tmp-')) order.push(to);
            return to === target && (target !== dir || path.basename(from).startsWith('.import-'));
          }, submit);
          checkEqual(failed.status, 500, '导入改名失败必须返回错误');
          checkEqual(fs.statSync(dir).ino, oldInode, '旧目录原 inode 恢复');
          checkEqual(indexes.map(sha256File), hashes, '失败后主库、索引、账本原样恢复');
          checkEqual(snapshot, app.store.getVersion(), '失败不能推进内存代际');
          check(!fs.readdirSync(app.store.jobsRoot).some((name) => /\.backup-|^\.import-/.test(name)), '无遗留备份和暂存目录');
          if (target === ledgerFile) checkEqual(order, indexes, '写盘顺序须为媒体后 QA、主库、账本');
          if (target === app.store.jobsFile) check(!order.includes(ledgerFile), '主库失败前不可发布幂等账本');
        }
        const pending = await requestJson(app.url, '/api/imports/batch', {
          method: 'POST', headers: importHeaders,
          body: JSON.stringify({ items: [{ ...replacement, draftId: 'starry-pending' }] }),
        });
        checkEqual(pending.body.importedCount, 1, '单花和配料同传可完整导入');
        const item = app.store.getJob(pending.body.results[0].jobId);
        checkEqual(item.newSpecies[0].vibe, '原始待审词条', '同传配料不得抹去单花原稿');
        checkEqual([item.newSpecies[0].reviewStatus, item.newSpecies[0].needsReview], ['pending', true], '仅 needsReview 也不可默认为确认');
        checkEqual(qaLevel(item.qa, 'newSpecies.review'), 'warn', '待审单花必须保留黄灯');
        checkEqual(item.qa.summary.canApprove, false, '待审单花不得通过审核');
        addedAssertions += assertionCount - start;
      }
      step('Phase 1-D：GET /api/jobs?view=summary 游标分页、多维筛选与字节体积实测对比');
      const fullListRes = await requestJson(app.url, '/api/jobs');
      const summaryPage1 = await requestJson(app.url, '/api/jobs?view=summary&limit=50');
      checkEqual(summaryPage1.status, 200, 'GET /api/jobs?view=summary 应返回 200');
      checkEqual(summaryPage1.body.view, 'summary', 'view=summary 响应应标记 view="summary"');
      check(!('jobs' in summaryPage1.body) && !('items' in summaryPage1.body), 'view=summary 不得返回冗余 jobs/items 字段');
      check(Array.isArray(summaryPage1.body.rows), 'view=summary 应返回单份精简 rows');
      check(
        summaryPage1.body.rows.every((r) => !('job' in r) && !('qaReport' in r) && !('qa' in r)),
        'view=summary 行对象不得嵌套 job / qaReport / 全量 qa',
      );
      check(typeof summaryPage1.body.version === 'string' && summaryPage1.body.version.length > 0, 'view=summary 应返回 version');
      check(summaryPage1.body.counts && summaryPage1.body.counts.all === fullListRes.body.jobs.length, 'view=summary counts.all 应与全量一致');
      const fullBytes = Buffer.byteLength(fullListRes.text, 'utf8');
      const summaryBytes = Buffer.byteLength(summaryPage1.text, 'utf8');
      check(summaryBytes * 4 < fullBytes, `view=summary 体积应远小于全量接口（${summaryBytes} vs ${fullBytes} bytes）`);

      // 游标分页完整遍历（limit=5）
      const pagedIds = [];
      let cursor = '';
      let pageGuard = 0;
      do {
        const qs = `/api/jobs?view=summary&limit=5${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        const page = await requestJson(app.url, qs);
        checkEqual(page.status, 200, `游标分页第 ${pageGuard + 1} 页应返回 200`);
        for (const r of page.body.rows) pagedIds.push(r.id);
        cursor = page.body.nextCursor || '';
        pageGuard += 1;
      } while (cursor && pageGuard < 30);
      checkEqual(new Set(pagedIds).size, fullListRes.body.jobs.length, '游标分页遍历应不重不漏覆盖全部任务');
      checkEqual(pagedIds.length, fullListRes.body.jobs.length, '游标分页总数应与全量一致');

      // 多维筛选：shop / status / form / petSafe
      const shopFilterRes = await requestJson(app.url, '/api/jobs?view=summary&shop=starry-shop&status=ready_for_review&form=bucket&petSafe=true');
      checkEqual(shopFilterRes.status, 200, 'view=summary 组合筛选应返回 200');
      checkEqual(shopFilterRes.body.rows.map((r) => r.id), [importedJobId2], 'shop+status+form+petSafe 组合筛选应精准命中');
      info(`view=summary 体积实测：全量 ${fullBytes} bytes -> summary ${summaryBytes} bytes（缩减 ${((1 - summaryBytes / fullBytes) * 100).toFixed(1)}%）`);

      step('批量勾选与分页：真实前端函数跨刷新保留原版，游标失效回到首页');
      {
        const start = assertionCount;
        const source = fs.readFileSync(path.join(WORKBENCH, 'web', 'app.js'), 'utf8');
        const fn = (name) => {
          const i = source.indexOf('function ' + name + '(');
          return source.slice(source.lastIndexOf('\n', i) + 1, source.indexOf('\n}', i) + 2);
        };
        const state = {
          selectedJobs: new Map(), jobsSummary: { rows: [], counts: {} }, jobs: [], jobDetails: new Map(),
          leftTab: 'pending', modal: { type: 'batch-approve' }, busy: {}, csrfToken: app.sessionToken,
        };
        const noop = () => {};
        const requests = [];
        const ui = vm.createContext({
          state, Headers, SUMMARY_PAGE_LIMIT: 1,
          $: noop, renderModal: noop, renderBatchReviewBar: noop, renderQueueList: noop, renderAll: noop,
          toast: noop, refreshClusters: async () => {}, loadSpeciesList: async () => {}, ensureJobDetail: async () => {},
          summaryRowToJobStub: (r) => r, ensureVersions: noop, isPendingJob: () => true,
          buildSummaryJobsUrl: ({ cursor }) => '/api/jobs?view=summary&shop=starry-shop&limit=1&cursor=' + cursor,
          fetch: async (route, options) => {
            const headers = new Headers(options.headers);
            headers.set('Origin', app.url);
            requests.push({ route, headers, body: options.body });
            return fetch(app.url + route, { ...options, headers });
          },
        });
        vm.runInContext('let summaryRequest = 0;\n' + ['apiFetch', 'apiGet', 'loadJobsSummary', 'toggleSelectJobForBatch', 'submitBatchApprove'].map(fn).join('\n'), ui);
        await ui.loadJobsSummary();
        const selected = app.store.getJob(importedJobId2);
        const firstVersion = selected.updatedAt;
        const cursor = state.jobsSummary.nextCursor;
        check(Boolean(cursor), '第一页应返回游标');
        ui.toggleSelectJobForBatch(selected.id, true, firstVersion);
        const edited = await ui.apiFetch('/api/jobs/' + selected.id + '/qa', { method: 'POST' });
        check(edited.updatedAt !== firstVersion, '后台修改须推进版本');
        const stale = await requestJson(app.url, '/api/jobs?view=summary&cursor=' + cursor);
        checkEqual([stale.status, stale.body.code], [409, 'STALE_CURSOR'], '并发编辑后拒绝旧游标');
        await ui.loadJobsSummary({ append: true });
        checkEqual(state.jobsSummary.version, app.store.getVersion(), '前端遇到过期游标须重取首页');
        checkEqual(state.jobsSummary.rows.length, 1, '不得将新旧快照混合追加');
        checkEqual(state.jobsSummary.rows[0].id, selected.id, '更新后的任务应稳定排在最前');
        const writes = requests.length;
        await ui.submitBatchApprove();
        const request = requests[writes];
        check(request.headers.get('X-Flora-Studio-Token') === app.sessionToken, '前端写请求统一附带 Studio 令牌');
        checkEqual(JSON.parse(request.body).items, [{ id: selected.id, expectedUpdatedAt: firstVersion }], '勾选后不得偷偷更新为新版本');
        checkEqual(state.modal.result.rejected[0].code, 'STALE_REVISION', '旧版勾选须明确报冲突');
        checkEqual(state.selectedJobs.size, 0, '冲突后必须人工重新勾选');
        const form = new FormData();
        const upload = ui.apiFetch('/api/jobs', { method: 'POST', body: form });
        const multipart = requests.at(-1);
        check(multipart.headers.get('X-Flora-Studio-Token') === app.sessionToken, '前端上传须附带 Studio 令牌');
        check(!multipart.headers.has('Content-Type') && multipart.body === form, '前端不得覆盖浏览器生成的 multipart boundary');
        await assert.rejects(upload, (err) => err.status === 400);
        assertionCount++;
        checkEqual(app.store.getJob(selected.id).approvals.length, 0, '后台修改后的新版没有被误签');
        const missing = await requestJson(app.url, '/api/jobs/batch-approve', {
          method: 'POST', headers: importHeaders, body: JSON.stringify({ items: [{ id: selected.id }] }),
        });
        checkEqual(missing.body.rejected[0].code, 'MISSING_REVISION', '缺少勾选版本不可签核');
        addedAssertions += assertionCount - start;
      }
      step('Phase 1-E：POST /api/jobs/batch-approve 批量辅助签核（放行合规勾选 + 明示拒绝过期与红灯项）');
      const detail1 = (await requestJson(app.url, `/api/jobs/${importedJobId1}`)).body;
      const detail2 = (await requestJson(app.url, `/api/jobs/${importedJobId2}`)).body;
      const blockedCandidate = (await requestJson(app.url, '/api/jobs/cappuccino-bucket')).body;

      // 缺少 CSRF 令牌拒绝
      const batchNoCsrf = await requestJson(app.url, '/api/jobs/batch-approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [{ id: importedJobId1, expectedUpdatedAt: detail1.updatedAt }] }),
      });
      checkEqual(batchNoCsrf.status, 403, '缺少 CSRF 令牌调用 batch-approve 必须返回 403');

      // 混合批量签核：1 条正常 + 1 条 revision 过期 + 1 条黄灯/红灯未通过
      const mixedBatchRes = await requestJson(app.url, '/api/jobs/batch-approve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Flora-Studio-Token': app.sessionToken,
          Origin: app.url,
        },
        body: JSON.stringify({
          reviewer: 'Phase1 批量终审员',
          note: '人工逐束复核通过',
          items: [
            { id: importedJobId1, expectedUpdatedAt: detail1.updatedAt },
            { id: importedJobId2, expectedUpdatedAt: '2020-01-01T00:00:00.000Z' },
            { id: blockedCandidate.id, expectedUpdatedAt: blockedCandidate.updatedAt },
          ],
        }),
      });
      checkEqual(mixedBatchRes.status, 200, 'POST /api/jobs/batch-approve 应返回 200');
      checkEqual(mixedBatchRes.body.approvedCount, 1, '仅 1 条合规且版本匹配的勾选花束应签核通过');
      checkEqual(mixedBatchRes.body.rejectedCount, 2, '过期版本与 QA 未通过项必须被明示拒绝，不得静默放行');
      checkEqual(mixedBatchRes.body.approved[0].id, importedJobId1, '合规勾选花束应通过');
      checkEqual(mixedBatchRes.body.approved[0].petDbDigest, PET_DB_DIGEST, '签核结果应绑定当前 petDbDigest');
      check(typeof mixedBatchRes.body.approved[0].qaDigest === 'string' && mixedBatchRes.body.approved[0].qaDigest.length === 64, '签核结果应含 64-hex qaDigest');
      checkEqual(
        mixedBatchRes.body.rejected.find((r) => r.id === importedJobId2)?.code,
        'STALE_REVISION',
        'revision 过期项必须报 STALE_REVISION',
      );
      checkEqual(
        mixedBatchRes.body.rejected.find((r) => r.id === blockedCandidate.id)?.code,
        'QA_FAILED',
        'QA 未通过项必须报 QA_FAILED',
      );
      const afterApprove1 = (await requestJson(app.url, `/api/jobs/${importedJobId1}`)).body;
      checkEqual(afterApprove1.status, 'published', '批量签核通过项应变为 published');
      const lastApproval = afterApprove1.approvals[afterApprove1.approvals.length - 1];
      checkEqual(lastApproval.reviewer, 'Phase1 批量终审员', 'approvals 应写入 reviewer');
      checkEqual(lastApproval.petDbDigest, PET_DB_DIGEST, 'approvals 应写入 petDbDigest');
      check(typeof lastApproval.qaDigest === 'string' && lastApproval.qaDigest.length === 64, 'approvals 应写入 qaDigest');
      check(!Number.isNaN(Date.parse(lastApproval.approvedAt)), 'approvals 应写入 approvedAt');
      info('batch-approve 正常签核 + STALE_REVISION / QA_FAILED 明示拒绝全部通过');

      step('Phase 1-F：qa-cache.json 缺失与摘要过期强置 canApprove=false + pipeline 缺图阻断发布');
      // 1) 删除 qa-cache.json 后重启 -> 所有任务 canApprove=false 且 qaStale=true
      await app.close();
      app = null;
      const ledgerFile = path.join(dataDir, 'import-ledger.json');
      const ledger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
      check(Object.keys(ledger.entries).length > 0, '重启前已有同代账本');
      fs.writeFileSync(ledgerFile, JSON.stringify({ ...ledger, generation: 'interrupted-write' }));
      fs.rmSync(qaCachePath, { force: true });
      app = await startServer({
        port: 0,
        dataDir,
        distDir,
        env: {
          ...process.env,
          STUDIO_PORT: '0',
          VISION_PROVIDER: 'demo',
          IMAGE_PROVIDER: 'demo',
          VISION_API_KEY: SECRET_VISION,
          IMAGE_API_KEY: SECRET_IMAGE,
        },
      });
      checkEqual(app.store.getImportLedgerSnapshot(), {}, '模拟掉电重启，忽略与主库不同代的回执');
      addedAssertions += 2;
      const staleMissingSummary = await requestJson(app.url, `/api/jobs?view=summary&shop=starry-shop`);
      check(
        staleMissingSummary.body.rows.every((r) => r.qaStale === true && r.canApprove === false),
        'qa-cache.json 缺失时必须强制 canApprove=false 且 qaStale=true',
      );
      const staleDetail = (await requestJson(app.url, `/api/jobs/${importedJobId2}`)).body;
      checkEqual([staleDetail.qaStale, staleDetail.canApprove], [true, false], '缺失 qa-cache 时详情页同样强置 canApprove=false');

      // 2) 篡改 qa-cache.json 过期 petDbDigest 后重启 -> 同样强制 canApprove=false
      await app.close();
      app = null;
      const diskGen = JSON.parse(fs.readFileSync(path.join(dataDir, 'jobs.json'), 'utf8')).generation;
      fs.writeFileSync(
        qaCachePath,
        JSON.stringify({
          version: 1,
          generation: diskGen,
          rulesDigest: 'stale-rules-digest',
          petDbDigest: 'stale-pet-db-digest',
          entries: { [importedJobId2]: { jobUpdatedAt: detail2.updatedAt, qa: { summary: { canApprove: true, blocked: 0, warned: 0 } } } },
        }),
        'utf8',
      );
      app = await startServer({
        port: 0,
        dataDir,
        distDir,
        env: {
          ...process.env,
          STUDIO_PORT: '0',
          VISION_PROVIDER: 'demo',
          IMAGE_PROVIDER: 'demo',
          VISION_API_KEY: SECRET_VISION,
          IMAGE_API_KEY: SECRET_IMAGE,
        },
      });
      const staleTampered = (await requestJson(app.url, `/api/jobs/${importedJobId2}`)).body;
      checkEqual([staleTampered.qaStale, staleTampered.canApprove], [true, false], '过期 rulesDigest/petDbDigest 的 qa-cache 必须强制 canApprove=false');
      // 重跑 QA 后恢复鲜活可签核
      const refreshedQa = await requestJson(app.url, `/api/jobs/${importedJobId2}/qa`, { method: 'POST' });
      checkEqual([refreshedQa.status, refreshedQa.body.qaStale, refreshedQa.body.canApprove], [200, false, true], '重跑 QA 后应恢复鲜活并可签核');

      // 3) pipeline.mjs 缺图阻断发布（不再 continue 标成发布，也不在单花 QA 未通过时标 published）
      const brokenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-phase1-pipeline-'));
      try {
        const brokenSpeciesStore = createSpeciesStore({ dataDir: brokenDir, distDir: path.join(brokenDir, 'dist') });
        brokenSpeciesStore.init();
        const missingSpecimenJobDir = path.join(brokenDir, 'jobs', 'missing-specimen-job');
        fs.mkdirSync(missingSpecimenJobDir, { recursive: true });
        const missingSpecimenJob = {
          id: 'missing-specimen-job',
          userPrompt: '测试缺图阻断',
          media: { species: { 'freesia-missing': 'media/species/freesia-missing.jpg' } },
          referenceImages: [],
          newSpecies: [
            {
              id: 'freesia-missing',
              category: 'cut-flower',
              name: '小苍兰',
              latin: 'Freesia refracta',
              vibe: '淡香清甜',
              orb: ['#F4E29A', '#FCF5D6', '#7BA87A'],
              season: '冬春 1–4 月',
              peakMonths: [1, 2, 3, 4],
              vaseLife: '瓶插 5–7 天',
              careDifficulty: '日常照料',
              scent: '淡甜花香',
              petSafe: true,
              petLabel: '对猫狗友好',
              tags: ['romantic'],
              meaning: '温柔清香的小苍兰适合装点窗边。',
              meaningShort: '纯真清甜',
              story: '淡黄与奶白小苍兰沿着纤细花茎依次绽放，清甜香气克制耐闻，适合在春天送给自己与好友。',
              giftFor: ['日常悦己'],
              careSteps: ['去水下叶。', '斜剪枝底。', '每两天换水。'],
              buyingTips: ['选花苞饱满的枝条。'],
              rescueTips: ['剪去底部发软段换清水。'],
              vaseStyling: '适合透明细口玻璃瓶。',
              alternatives: [{ name: '白洋桔梗', hex: '#F4EFE4' }],
              relatedBouquetIds: [],
            },
          ],
        };
        assert.throws(
          () =>
            depositJobNewSpeciesToLibrary({
              job: missingSpecimenJob,
              jobDir: missingSpecimenJobDir,
              speciesStore: brokenSpeciesStore,
              config: {},
              approver: '测试员',
            }),
          /标本图缺失|阻断发布/,
          '新花材标本图缺失时 depositJobNewSpeciesToLibrary 必须抛错阻断，严禁 continue 静默跳过',
        );
        checkEqual(
          brokenSpeciesStore.getSpecies('freesia-missing'),
          null,
          '缺图阻断后母库绝不可写入半完成 published 记录',
        );

        // 单花 QA 不通过（petSafe=true 但实为有毒百合）时同样必须抛错阻断，严禁先标 published
        const badQaJobDir = path.join(brokenDir, 'jobs', 'bad-species-qa-job');
        const badSpecimenPath = path.join(badQaJobDir, 'media', 'species', 'bad-lily.jpg');
        fs.mkdirSync(path.dirname(badSpecimenPath), { recursive: true });
        runPython(['normalize-specimen', '--input', MOCK_SPECIES_IMAGE, '--out', badSpecimenPath]);
        const badQaJob = {
          ...missingSpecimenJob,
          id: 'bad-species-qa-job',
          media: { species: { 'bad-lily': 'media/species/bad-lily.jpg' } },
          newSpecies: [
            {
              ...missingSpecimenJob.newSpecies[0],
              id: 'bad-lily',
              name: '香水百合',
              latin: 'Lilium × hybrida',
              petSafe: true,
              petLabel: '对猫狗友好',
            },
          ],
        };
        assert.throws(
          () =>
            depositJobNewSpeciesToLibrary({
              job: badQaJob,
              jobDir: badQaJobDir,
              speciesStore: brokenSpeciesStore,
              config: {},
              approver: '测试员',
            }),
          /未通过单花 QA|禁止标记已发布/,
          '新花材未通过单花 QA 时必须阻断，严禁先标 published',
        );
        checkEqual(
          brokenSpeciesStore.getSpecies('bad-lily'),
          null,
          '单花 QA 失败后母库绝不可残留 published 记录',
        );
      } finally {
        fs.rmSync(brokenDir, { recursive: true, force: true });
      }
      info('qa-cache 缺失/过期禁审与 pipeline 缺图/单花 QA 阻断发布验证通过');

      step('Phase 1-G：爆炸图残留清理、media-tools.py CIELAB 软色差告警与前端 UI 契约检查');
      // 1) 爆炸图残留已彻底清理
      check(!('generateAiExploded' in imageProviderModule), 'providers/image.mjs 应已移除 generateAiExploded');
      check(!('generateExploded' in imageProviderModule), 'providers/image.mjs 应已移除 generateExploded');
      for (const removedCmd of ['compose-exploded', 'normalize-exploded']) {
        const proc = spawnSync('python3', [MEDIA_TOOLS, removedCmd], { encoding: 'utf8' });
        check(proc.status !== 0, `media-tools.py 已移除 ${removedCmd} 子命令`);
      }

      // 2) CIELAB ΔE 软色差告警（中心 60% 裁切、非叶材剔除叶绿、白/奶白花改检杂色串染、仅 warn 不硬拦截）
      const colorDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-phase1-color-'));
      try {
        const genScript = `
from PIL import Image
import os, sys
out = sys.argv[1]
def make_img(name, bg, center, leaf_bar=False):
    im = Image.new("RGB", (960, 960), bg)
    # 中心 60% 主花区 (192..768)
    for y in range(260, 700):
        for x in range(260, 700):
            im.putpixel((x, y), center)
    if leaf_bar:
        # 在中心 60% 内加入大片叶绿 (H≈120°)，测试非叶材剔除叶绿区间
        for y in range(520, 740):
            for x in range(220, 740):
                im.putpixel((x, y), (48, 152, 56))
    im.save(os.path.join(out, name), "JPEG", quality=95)

make_img("pink-ref-with-leaf.jpg", (255, 255, 255), (236, 148, 178), leaf_bar=True)
make_img("pink-1k-clean.jpg", (255, 255, 255), (238, 152, 180), leaf_bar=False)
make_img("blue-1k-drift.jpg", (255, 255, 255), (56, 108, 224), leaf_bar=False)
make_img("white-ref.jpg", (255, 255, 255), (242, 238, 230), leaf_bar=False)
make_img("white-1k-clean.jpg", (255, 255, 255), (244, 240, 232), leaf_bar=False)
make_img("white-1k-bleed.jpg", (255, 255, 255), (235, 118, 198), leaf_bar=False)
make_img("foliage-green-ref.jpg", (255, 255, 255), (52, 146, 66), leaf_bar=False)
make_img("foliage-purple-drift.jpg", (255, 255, 255), (146, 62, 168), leaf_bar=False)
`;
        const genProc = spawnSync('python3', ['-c', genScript, colorDir], { encoding: 'utf8' });
        checkEqual(genProc.status, 0, `生成 CIELAB 测试图失败：${genProc.stderr}`);

        const pinkSame = runPython([
          'compare-color',
          '--reference', path.join(colorDir, 'pink-ref-with-leaf.jpg'),
          '--output', path.join(colorDir, 'pink-1k-clean.jpg'),
          '--category', 'cut-flower',
        ]);
        check(
          pinkSame.ok === true &&
            pinkSame.level === 'pass' &&
            pinkSame.leafGreenFiltered === true &&
            pinkSame.reference.filteredLeafGreen > 0 &&
            pinkSame.deltaE < 10,
          '非叶材参考图含叶绿时应剔除 H∈[70°,160°] 且同色粉花通过',
        );

        const pinkToBlue = runPython([
          'compare-color',
          '--reference', path.join(colorDir, 'pink-ref-with-leaf.jpg'),
          '--output', path.join(colorDir, 'blue-1k-drift.jpg'),
          '--category', 'cut-flower',
        ]);
        check(
          pinkToBlue.ok === true && pinkToBlue.advisoryOnly === true && pinkToBlue.level === 'warn' && pinkToBlue.deltaE >= 16,
          '粉花参考图 vs 蓝花成品应触发 CIELAB ΔE 软色差 warn（非硬拦截）',
        );

        const whiteClean = runPython([
          'compare-color',
          '--reference', path.join(colorDir, 'white-ref.jpg'),
          '--output', path.join(colorDir, 'white-1k-clean.jpg'),
          '--category', 'cut-flower',
        ]);
        check(
          whiteClean.ok === true && whiteClean.mode === 'white-cream-contamination' && whiteClean.level === 'pass',
          '低饱和白/奶白花正常成品应走杂色串染检测并 pass',
        );

        const whiteBleed = runPython([
          'compare-color',
          '--reference', path.join(colorDir, 'white-ref.jpg'),
          '--output', path.join(colorDir, 'white-1k-bleed.jpg'),
          '--category', 'cut-flower',
        ]);
        check(
          whiteBleed.ok === true && whiteBleed.advisoryOnly === true && whiteBleed.mode === 'white-cream-contamination' && whiteBleed.level === 'warn',
          '低饱和白/奶白花成品杂色串染应触发软告警 warn',
        );

        const foliageDrift = runPython([
          'compare-color',
          '--reference', path.join(colorDir, 'foliage-green-ref.jpg'),
          '--output', path.join(colorDir, 'foliage-purple-drift.jpg'),
          '--category', 'foliage',
        ]);
        check(
          foliageDrift.ok === true && foliageDrift.leafGreenFiltered === false && foliageDrift.level === 'warn',
          '叶材不应剔除叶绿区间且大幅色偏应触发 warn',
        );

        // audit-image 携带 --reference 时即使触发色差 warn，audit.ok 仍为 true（绝不硬拦截）
        const auditWithWarn = runPython([
          'audit-image',
          '--input', path.join(colorDir, 'blue-1k-drift.jpg'),
          '--kind', 'specimen',
          '--reference', path.join(colorDir, 'pink-ref-with-leaf.jpg'),
          '--category', 'cut-flower',
        ]);
        check(
          auditWithWarn.ok === true && auditWithWarn.colorDiff?.level === 'warn',
          'audit-image 软色差告警绝不可把 ok 置为 false（非硬拦截）',
        );
      } finally {
        fs.rmSync(colorDir, { recursive: true, force: true });
      }

      // 3) 前端静态契约核验：使用 view=summary 分页 + 人工勾选批量签核（默认全不勾选）
      const appJsSource = fs.readFileSync(path.join(WORKBENCH, 'web', 'app.js'), 'utf8');
      const indexHtmlSource = fs.readFileSync(path.join(WORKBENCH, 'web', 'index.html'), 'utf8');
      check(appJsSource.includes('view=summary') && appJsSource.includes("params.set('view', 'summary')"), '前端列表应切换使用 view=summary 分页接口');
      check(appJsSource.includes('selectedJobs: new Map()'), '批量签核默认必须全不勾选');
      check(appJsSource.includes('/api/jobs/batch-approve') && appJsSource.includes('批量签核所选'), '前端应接入 POST /api/jobs/batch-approve 与批量签核所选按钮');
      check(indexHtmlSource.includes('id="batchReviewBar"'), 'index.html 应提供 batchReviewBar 挂载点');
      info('爆炸图残留清理、CIELAB ΔE 软色差告警与前端 UI 契约全部通过');
    }

    step('外部运行数据目录 3 级优先级与 studio-lock 协同回归（resolveDefaultStudioDataDir）');
    {
      const pathTestRoot = path.join(tempRoot, 'paths-priority');
      const fakeHome = path.join(pathTestRoot, 'home');
      const fakeRepo = path.join(pathTestRoot, 'repo');
      fs.mkdirSync(fakeHome, { recursive: true });
      fs.mkdirSync(fakeRepo, { recursive: true });

      const expectedDarwinExt = path.join(fakeHome, 'Library', 'Application Support', 'Flora-Studio', 'data');
      const expectedLinuxExt = path.join(fakeHome, '.flora-studio', 'data');
      const expectedLegacy = path.join(fakeRepo, 'workbench', 'data');

      checkEqual(
        resolveExternalStudioDataDir({ homeDir: fakeHome, platform: 'darwin' }),
        expectedDarwinExt,
        'macOS 外部默认目录应为 ~/Library/Application Support/Flora-Studio/data',
      );
      checkEqual(
        resolveExternalStudioDataDir({ homeDir: fakeHome, platform: 'linux' }),
        expectedLinuxExt,
        '非 macOS 外部默认目录应为 ~/.flora-studio/data',
      );
      checkEqual(
        resolveLegacyStudioDataDir({ repoRoot: fakeRepo }),
        expectedLegacy,
        '旧仓库回退路径应为 <repo>/workbench/data',
      );

      // 3c. 全新环境（外部与旧仓库均不存在）默认走外部目录
      checkEqual(
        resolveDefaultStudioDataDir({ env: {}, homeDir: fakeHome, repoRoot: fakeRepo, platform: 'darwin' }),
        expectedDarwinExt,
        '全新环境（macOS）应默认使用外部目录而非仓库内 workbench/data',
      );
      checkEqual(
        resolveDefaultStudioDataDir({ env: {}, homeDir: fakeHome, repoRoot: fakeRepo, platform: 'linux' }),
        expectedLinuxExt,
        '全新环境（非 macOS）应默认使用 ~/.flora-studio/data',
      );

      // 3b. 外部目录尚未建立、旧仓库 workbench/data 已存在时平滑回退旧路径
      fs.mkdirSync(expectedLegacy, { recursive: true });
      checkEqual(
        resolveDefaultStudioDataDir({ env: {}, homeDir: fakeHome, repoRoot: fakeRepo, platform: 'darwin' }),
        expectedLegacy,
        '迁移前旧仓库 workbench/data 已存在且外部目录不存在时应平滑回退旧目录',
      );

      // 3a. 外部目录已存在时优先于旧仓库目录
      fs.mkdirSync(expectedDarwinExt, { recursive: true });
      checkEqual(
        resolveDefaultStudioDataDir({ env: {}, homeDir: fakeHome, repoRoot: fakeRepo, platform: 'darwin' }),
        expectedDarwinExt,
        '外部目录与旧仓库目录同时存在时必须优先选用外部目录',
      );

      // 2. 环境变量覆盖（FLORA_STUDIO_DATA_DIR > FLORA_WORKBENCH_DATA_DIR > .env.local）
      const envStudioDir = path.join(pathTestRoot, 'env-studio');
      const envWorkbenchDir = path.join(pathTestRoot, 'env-workbench');
      const fileMapDir = path.join(pathTestRoot, 'file-map-data');
      checkEqual(
        resolveDefaultStudioDataDir({
          env: {},
          fileMap: { FLORA_STUDIO_DATA_DIR: fileMapDir },
          homeDir: fakeHome,
          repoRoot: fakeRepo,
          platform: 'darwin',
        }),
        fileMapDir,
        '.env.local 中的 FLORA_STUDIO_DATA_DIR 应覆盖默认外部目录',
      );
      checkEqual(
        resolveDefaultStudioDataDir({
          env: { FLORA_WORKBENCH_DATA_DIR: envWorkbenchDir },
          fileMap: { FLORA_STUDIO_DATA_DIR: fileMapDir },
          homeDir: fakeHome,
          repoRoot: fakeRepo,
          platform: 'darwin',
        }),
        envWorkbenchDir,
        '进程环境变量 FLORA_WORKBENCH_DATA_DIR 应优先于 .env.local',
      );
      checkEqual(
        resolveDefaultStudioDataDir({
          env: { FLORA_STUDIO_DATA_DIR: envStudioDir, FLORA_WORKBENCH_DATA_DIR: envWorkbenchDir },
          homeDir: fakeHome,
          repoRoot: fakeRepo,
          platform: 'darwin',
        }),
        envStudioDir,
        'FLORA_STUDIO_DATA_DIR 应优先于 FLORA_WORKBENCH_DATA_DIR',
      );
      checkEqual(
        resolveDefaultStudioDataDir({
          env: { FLORA_STUDIO_DATA_DIR: '~/custom-flora-data' },
          homeDir: fakeHome,
          repoRoot: fakeRepo,
          platform: 'darwin',
        }),
        path.join(fakeHome, 'custom-flora-data'),
        '环境变量中的 ~/ 应按 homeDir 展开',
      );

      // 1. 显式参数最高优先级
      const explicitDir = path.join(pathTestRoot, 'explicit-data');
      checkEqual(
        resolveDefaultStudioDataDir({
          dataDir: explicitDir,
          env: { FLORA_STUDIO_DATA_DIR: envStudioDir, FLORA_WORKBENCH_DATA_DIR: envWorkbenchDir },
          homeDir: fakeHome,
          repoRoot: fakeRepo,
          platform: 'darwin',
        }),
        explicitDir,
        '显式 dataDir 参数必须高于 FLORA_STUDIO_DATA_DIR 与外部默认目录',
      );
      checkEqual(resolveDefaultStudioDataDir(explicitDir), explicitDir, '字符串直传显式路径应原样解析');

      // loadConfig + startServer + studio-lock.mjs 外部目录协同验证（不显式传 dataDir）
      const extRunDir = path.join(pathTestRoot, 'live-ext-data');
      const extConfig = loadConfig({
        env: { FLORA_STUDIO_DATA_DIR: extRunDir },
        loadFile: false,
      });
      checkEqual(extConfig.dataDir, extRunDir, 'loadConfig 应从 FLORA_STUDIO_DATA_DIR 动态解析外部数据目录');

      const extApp = await startServer({
        port: 0,
        env: { FLORA_STUDIO_DATA_DIR: extRunDir },
        envPath: path.join(pathTestRoot, 'nonexistent.env'),
        distDir: path.join(pathTestRoot, 'ext-dist'),
        seed: false,
      });
      try {
        const extReal = fs.realpathSync(extRunDir);
        checkEqual(extApp.dataDir, extReal, 'startServer 应绑定至外部目录真实路径');
        const extLock = readStudioLock(extRunDir);
        check(extLock && extLock.pid === process.pid && extLock.port === extApp.port, '外部目录下 .studio.lock 应记录当前 PID 与端口');
        check(fs.existsSync(path.join(extReal, '.studio.token')), '外部目录下应生成 .studio.token');
        assert.throws(
          () => acquireStudioLock(extRunDir, { owner: 'conflict-check' }),
          (err) => err && err.code === 'STUDIO_LOCKED',
          '外部目录下重复抢锁必须被 .studio.lock 拦截',
        );
      } finally {
        await extApp.close();
      }
      check(!fs.existsSync(path.join(extRunDir, '.studio.lock')), '关闭外部目录服务后应释放自有 .studio.lock');
      check(!fs.existsSync(path.join(extRunDir, '.studio.token')), '关闭外部目录服务后应清理自有 .studio.token');

      // macOS 启动器脚本不得再硬编码拉回 $PROJECT_DIR/workbench/data
      const launcherSrc = fs.readFileSync(path.join(WORKBENCH, 'scripts', 'create-mac-launcher.mjs'), 'utf8');
      check(
        !/^\s*DATA_DIR="\$PROJECT_DIR\/workbench\/data"/m.test(launcherSrc),
        'create-mac-launcher.mjs 不得再将 DATA_DIR 硬编码为 $PROJECT_DIR/workbench/data',
      );
      check(
        launcherSrc.includes('workbench/server/env.mjs') && launcherSrc.includes('Library/Application Support/Flora-Studio/data'),
        'create-mac-launcher.mjs 应与 start.mjs 统一解析外部数据目录',
      );
      info('外部运行数据目录 3 级优先级、startServer/.studio.lock 协同与启动器静态契约全部通过');
    }

    step('运行时实时已发布词表对齐回归（第 140–381 号已发布单花单条/批量签核 + 未发布/不存在单花拒签）');
    {
      const vocabBefore = assertionCount;
      // 1) 在 speciesStore 中发布不在旧 139 静态列表中的第 140 号单花 anthurium-pink，并写入一条 draft 单花 nerine-pink
      const anthuriumPet = findPetRecord('anthurium-pink', '粉色安祖花（粉掌）', 'Anthurium andraeanum');
      const nerinePet = findPetRecord('nerine-pink', '粉色尼润百合（钻石百合）', 'Nerine bowdenii');
      const anthuriumDir = app.speciesStore.ensureSpeciesDir('anthurium-pink');
      const anthuriumSpecimenAbs = app.speciesStore.resolveSpeciesPath('anthurium-pink', 'images/specimen.jpg');
      fs.mkdirSync(path.dirname(anthuriumSpecimenAbs), { recursive: true });
      spawnSync('python3', [MEDIA_TOOLS, 'normalize-specimen', '--input', MOCK_SPECIES_IMAGE, '--out', anthuriumSpecimenAbs], {
        encoding: 'utf8',
      });
      const anthuriumRecord = {
        id: 'anthurium-pink',
        category: 'cut-flower',
        name: '粉色安祖花（粉掌）',
        latin: 'Anthurium andraeanum',
        imageKey: 'tiaohua/species-anthurium-pink.jpg',
        orb: ['#F2B5C4', '#FCEAF0', '#5E8A58'],
        vibe: '陶瓷粉掌',
        season: '四季稳定供应',
        peakMonths: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        vaseLife: '瓶插 14–21 天',
        careDifficulty: '省心好养',
        scent: '无明显香味',
        petSafe: anthuriumPet.petSafe,
        petLabel: anthuriumPet.petLabel,
        tags: ['minimal'],
        buyingTips: ['选佛焰苞饱满有光泽、边缘无褐斑的切花。'],
        rescueTips: ['花梗底端斜剪 2cm 换清水并轻拭叶面。'],
        vaseStyling: '单枝高低错落插入素色直筒瓷瓶，留出干净画廊感。',
        meaning: '粉润如瓷的心形佛焰苞挺括亮泽，线条简洁而充满现代张力。',
        meaningShort: '温柔笃定',
        story: '粉色安祖花自带温润瓷感与干净的雕塑轮廓，哪怕只配几枝白花，也能把整束花的画廊感稳稳托起。',
        giftFor: ['乔迁新居', '极简审美', '职场祝贺'],
        careSteps: ['拆束后 45° 斜剪花梗 2cm 放入中低水位清水。', '每 3–4 天换水并冲洗花梗。'],
        alternatives: [{ name: '白掌安祖花', hex: '#F4F3EF' }],
        relatedBouquetIds: [],
        longLasting: true,
        origin: 'workbench',
        status: 'published',
        media: { specimen: 'images/specimen.jpg' },
      };
      anthuriumRecord.qaReport = runSpeciesAutoQa(anthuriumRecord, { speciesDir: anthuriumDir });
      app.speciesStore.saveSpecies(anthuriumRecord);

      const nerineRecord = {
        ...anthuriumRecord,
        id: 'nerine-pink',
        name: '粉色尼润百合（钻石百合）',
        latin: 'Nerine bowdenii',
        imageKey: 'tiaohua/species-nerine-pink.jpg',
        petSafe: nerinePet.petSafe,
        petLabel: nerinePet.petLabel,
        status: 'draft',
      };
      app.speciesStore.saveSpecies(nerineRecord);

      const runtimeCatalog = resolvePublishedCatalog(app.speciesStore);
      check(runtimeCatalog.some((sp) => sp.id === 'anthurium-pink'), '运行时已发布词表必须包含第 140 号已发布单花 anthurium-pink');
      check(!runtimeCatalog.some((sp) => sp.id === 'nerine-pink'), '运行时已发布词表严禁包含 draft 状态单花 nerine-pink');
      checkEqual(resolvePublishedCatalog(null).length, 139, '未传 speciesStore 时必须安全回退静态 139 词表');

      // 2) 创建两束引用第 140 号已发布单花 anthurium-pink 的花束（分别测单条 approveJob 与批量 batchApproveJobs）
      const makePubVocabItem = (draftId, shortName) => ({
        shopId: 'vocab-regress-shop',
        draftId,
        sourceRevision: 'rev-1',
        sourceNote: '运行时词表回归测试素材（本地授权）',
        copyrightNote: '仅用于 Flora 工作台词表一致性回归测试',
        coverImage: `data:image/jpeg;base64,${imageBuffer.toString('base64')}`,
        bouquet: {
          shortName,
          name: `${shortName} · 画廊手捧`,
          form: 'bouquet',
          subFilters: ['minimal', 'gift'],
          orb: ['#F2B5C4', '#FCEAF0', '#5E8A58'],
          toneLabel: '柔粉极简',
          badgeText: '画廊精选',
          badgeTone: 'blush',
          sizeSpec: '中号 · 约 30×38cm',
          vaseLife: '瓶插花期 7–10 天',
          dailyLight: false,
          petSafe: false,
          defaultGreeting: '把一束干净舒展的温柔粉掌送给认真生活的你。',
          aiReason: '粉色安祖花与白玫瑰构成克制柔粉层次。',
        },
        ingredients: [
          { role: 'main', speciesId: 'anthurium-pink', name: '粉色安祖花（粉掌）', latin: 'Anthurium andraeanum', isNewSpecies: false },
          { role: 'secondary', speciesId: 'rose', name: '荔枝玫瑰', latin: "Rosa 'Pink O'Hara'", isNewSpecies: false },
        ],
        newSpecies: [],
      });

      const importVocabRes = await requestJson(app.url, '/api/imports/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Flora-Studio-Token': app.sessionToken },
        body: JSON.stringify({
          items: [
            makePubVocabItem('vocab-single-1', '粉掌白玫单审束'),
            makePubVocabItem('vocab-batch-1', '粉掌白玫批审束'),
          ],
        }),
      });
      checkEqual(importVocabRes.status, 200, '引用已发布新单花批量导入应返回 200');
      const [singleImported, batchImported] = importVocabRes.body.results;
      checkEqual(singleImported.canApprove, true, '使用第 140 号已发布单花导入后 QA 应绿灯可签核');
      checkEqual(batchImported.canApprove, true, '批审测试束导入后 QA 应绿灯可签核');

      // 单条 approveJob
      const singleApprove = await requestJson(app.url, `/api/jobs/${singleImported.jobId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approver: '词表回归审校员', note: '单条签核第 140 号单花花束' }),
      });
      checkEqual(singleApprove.status, 200, '单条 approveJob 签核含第 140 号已发布单花的花束必须返回 200');
      checkEqual(singleApprove.body.status, 'published', '单条签核后应变为 published');

      // 批量 batchApproveJobs
      const batchJobBefore = app.store.getJob(batchImported.jobId);
      const batchApprove = await requestJson(app.url, '/api/jobs/batch-approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Flora-Studio-Token': app.sessionToken },
        body: JSON.stringify({
          reviewer: '词表回归审校员',
          note: '批量签核第 140 号单花花束',
          items: [{ id: batchImported.jobId, expectedUpdatedAt: batchJobBefore.updatedAt }],
        }),
      });
      checkEqual(batchApprove.status, 200, '批量 batchApproveJobs 应返回 200');
      checkEqual(batchApprove.body.approvedCount, 1, '批量签核应成功放行含第 140 号已发布单花的花束');
      checkEqual(batchApprove.body.rejectedCount, 0, '批量签核不应出现误拒');

      // 校验单条与批量签核后的 qa-cache 7 字段规范摘要与 cloudbase-pack 复跑 100% 一致
      const qaCacheDisk = JSON.parse(fs.readFileSync(app.store.qaCacheFile, 'utf8'));
      for (const targetJobId of [singleImported.jobId, batchImported.jobId]) {
        const savedJob = app.store.getJob(targetJobId);
        const cacheEntry = qaCacheDisk.entries[targetJobId];
        const recomputed = recomputeCanonicalQaDigest(cacheEntry?.qa);
        const lastApproval = savedJob.approvals[savedJob.approvals.length - 1];
        check(Boolean(recomputed), `${targetJobId} 应能重算 7 字段规范 qaDigest`);
        checkEqual(recomputed, cacheEntry.qaDigest, `${targetJobId} qa-cache 摘要应与 7 字段重算值一致`);
        checkEqual(recomputed, cacheEntry.qa.qaDigest, `${targetJobId} qa.qaDigest 应与 7 字段重算值一致`);
        checkEqual(lastApproval.qaDigest, recomputed, `${targetJobId} approval.qaDigest 应与 cloudbase-pack 7 字段摘要 100% 一致`);
        const cloudpackQa = runAutoQA(savedJob, {
          jobDir: app.store.jobDir(targetJobId),
          catalog: runtimeCatalog,
        });
        checkEqual(cloudpackQa.summary.blocked, 0, `${targetJobId} 按 cloudbase-pack 口径复跑应 0 红灯`);
        checkEqual(cloudpackQa.summary.warned, 0, `${targetJobId} 按 cloudbase-pack 口径复跑应 0 黄灯`);
        checkEqual(recomputeCanonicalQaDigest(cloudpackQa), cloudpackQa.qaDigest, `${targetJobId} 复跑摘要应自洽`);
      }

      // 3) 安全红线绝不放宽：引用 draft 未发布单花、根本不存在的 slug、以及已发布单花仍残留 isNewSpecies=true 均须坚决拒签
      const draftJob = structuredClone(app.store.getJob(singleImported.jobId));
      draftJob.id = 'vocab-draft-reject-job';
      draftJob.status = 'ready_for_review';
      draftJob.approvals = [];
      draftJob.exports = [];
      draftJob.ingredients = [
        { role: 'main', speciesId: 'nerine-pink', name: '粉色尼润百合（钻石百合）', latin: 'Nerine bowdenii', isNewSpecies: false },
        { role: 'secondary', speciesId: 'rose', name: '荔枝玫瑰', latin: "Rosa 'Pink O'Hara'", isNewSpecies: false },
      ];
      draftJob.bouquet = { ...draftJob.bouquet, id: draftJob.id, speciesIds: ['nerine-pink', 'rose'] };
      fs.cpSync(app.store.jobDir(singleImported.jobId), app.store.jobDir(draftJob.id), { recursive: true });
      app.store.createJob(draftJob);

      const draftSingleReject = await requestJson(app.url, `/api/jobs/${draftJob.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approver: '词表回归审校员' }),
      });
      checkEqual(draftSingleReject.status, 400, '引用 draft 未发布单花时单条 approveJob 必须 400 拒签');
      const draftRefCheck = draftSingleReject.body.qa?.checks?.find((c) => c.id === 'catalog.references');
      checkEqual(draftRefCheck?.level, 'block', 'draft 未发布单花必须触发 catalog.references 红灯');
      const draftFresh = app.store.getJob(draftJob.id);
      const draftBatchReject = await requestJson(app.url, '/api/jobs/batch-approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Flora-Studio-Token': app.sessionToken },
        body: JSON.stringify({
          reviewer: '词表回归审校员',
          items: [{ id: draftJob.id, expectedUpdatedAt: draftFresh.updatedAt }],
        }),
      });
      checkEqual(draftBatchReject.body.approvedCount, 0, '引用 draft 未发布单花时批量签核必须 0 放行');
      checkEqual(draftBatchReject.body.rejected[0]?.code, 'QA_FAILED', '引用 draft 未发布单花时批量签核必须返回 QA_FAILED');

      const unknownJob = structuredClone(draftJob);
      unknownJob.id = 'vocab-unknown-reject-job';
      unknownJob.ingredients = [
        { role: 'main', speciesId: 'nonexistent-alien-flower', name: '外星不存在花', latin: 'Alienus none', isNewSpecies: false },
      ];
      unknownJob.bouquet = { ...unknownJob.bouquet, id: unknownJob.id, speciesIds: ['nonexistent-alien-flower'] };
      fs.cpSync(app.store.jobDir(singleImported.jobId), app.store.jobDir(unknownJob.id), { recursive: true });
      app.store.createJob(unknownJob);

      const unknownSingleReject = await requestJson(app.url, `/api/jobs/${unknownJob.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approver: '词表回归审校员' }),
      });
      checkEqual(unknownSingleReject.status, 400, '引用不存在单花 slug 时单条 approveJob 必须 400 拒签');
      const unknownFresh = app.store.getJob(unknownJob.id);
      const unknownBatchReject = await requestJson(app.url, '/api/jobs/batch-approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Flora-Studio-Token': app.sessionToken },
        body: JSON.stringify({
          reviewer: '词表回归审校员',
          items: [{ id: unknownJob.id, expectedUpdatedAt: unknownFresh.updatedAt }],
        }),
      });
      checkEqual(unknownBatchReject.body.approvedCount, 0, '引用不存在单花 slug 时批量签核必须 0 放行');
      checkEqual(unknownBatchReject.body.rejected[0]?.code, 'QA_FAILED', '引用不存在单花 slug 时批量签核必须返回 QA_FAILED');

      const staleFlagJob = structuredClone(app.store.getJob(singleImported.jobId));
      staleFlagJob.id = 'vocab-stale-flag-reject-job';
      staleFlagJob.status = 'ready_for_review';
      staleFlagJob.approvals = [];
      staleFlagJob.exports = [];
      staleFlagJob.ingredients = staleFlagJob.ingredients.map((item) =>
        item.speciesId === 'anthurium-pink' ? { ...item, isNewSpecies: true } : item,
      );
      staleFlagJob.newSpecies = [{ ...anthuriumRecord }];
      staleFlagJob.bouquet = { ...staleFlagJob.bouquet, id: staleFlagJob.id };
      fs.cpSync(app.store.jobDir(singleImported.jobId), app.store.jobDir(staleFlagJob.id), { recursive: true });
      app.store.createJob(staleFlagJob);

      const staleSingleReject = await requestJson(app.url, `/api/jobs/${staleFlagJob.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approver: '词表回归审校员' }),
      });
      checkEqual(staleSingleReject.status, 400, '已发布单花仍残留 isNewSpecies=true 时必须维持 L523 严格 400 拒签');
      const staleRefCheck = staleSingleReject.body.qa?.checks?.find((c) => c.id === 'catalog.references');
      check(
        staleRefCheck?.level === 'block' && String(staleRefCheck?.message || '').includes('不应标记 isNewSpecies=true'),
        '已发布单花残留 isNewSpecies=true 必须精准命中 auto-qa L523 阻断',
      );

      info(`运行时词表对齐与安全红线回归通过（新增 ${assertionCount - vocabBefore} 项断言）`);
    }

    step('待终审多列网格总览、勾选同步、禁选未通过项、下钻精修与分页筛选联动（前端 VM 回归）');
    {
      const gridBefore = assertionCount;
      const appJsSource = fs.readFileSync(path.join(WORKBENCH, 'web', 'app.js'), 'utf8');
      const indexHtmlSource = fs.readFileSync(path.join(WORKBENCH, 'web', 'index.html'), 'utf8');
      const stylesCssSource = fs.readFileSync(path.join(WORKBENCH, 'web', 'styles.css'), 'utf8');

      // 1) 静态视觉与交互契约检查
      check(indexHtmlSource.includes('id="reviewViewSwitch"'), 'index.html 应提供单束精修顶部视图切换挂载点');
      check(appJsSource.includes("pendingView: 'grid'"), '待终审默认视图必须为 grid 网格总览');
      check(appJsSource.includes('const SUMMARY_PAGE_LIMIT = 48;'), '待终审网格分页大小应为 48（适配 4/3/2 列无尾行空洞）');
      check(appJsSource.includes('loading="lazy" decoding="async"'), '网格大图卡片必须开启 loading="lazy" 与 decoding="async"');
      check(appJsSource.includes('← 返回待终审网格'), '单束精修页顶部必须提供「← 返回待终审网格」返回按钮');
      check(stylesCssSource.includes('.gallery-media-pending') && stylesCssSource.includes('aspect-ratio: 4 / 5'), '待终审大图卡片应锁定 4:5 比例');
      check(stylesCssSource.includes('content-visibility: auto'), '画廊卡片应开启 content-visibility: auto 优化长列表渲染');
      check(!/data-action="select-all|全库全选|一键全选/.test(appJsSource), '严禁出现全库一键全选或盲签入口');

      // 2) 导入 3 条待终审花束用于网格回归（2 条可签核不同形态 + 1 条预审未通过项）
      const makeGridItem = (draftId, shortName, form, petSafe, ingredients) => ({
        shopId: 'grid-ui-shop',
        draftId,
        sourceRevision: 'rev-1',
        sourceNote: '待终审网格前端回归测试素材（本地授权）',
        copyrightNote: '仅用于 Flora Studio 网格回归测试',
        coverImage: `data:image/jpeg;base64,${imageBuffer.toString('base64')}`,
        bouquet: {
          shortName,
          name: `${shortName} · 网格测试束`,
          form,
          subFilters: ['minimal', 'gift'],
          orb: ['#F2B5C4', '#FCEAF0', '#5E8A58'],
          toneLabel: '柔粉极简',
          badgeText: '画廊精选',
          badgeTone: 'blush',
          sizeSpec: '中号 · 约 30×38cm',
          vaseLife: '瓶插花期 7–10 天',
          dailyLight: form === 'bouquet',
          petSafe,
          defaultGreeting: '愿这束花带给你温柔好心情。',
          aiReason: '花材层次干净，适合网格审片回归。',
        },
        ingredients,
        newSpecies: [],
      });

      const gridImportRes = await requestJson(app.url, '/api/imports/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Flora-Studio-Token': app.sessionToken },
        body: JSON.stringify({
          items: [
            makeGridItem('grid-ok-1', '奶白玫瑰抱抱桶', 'bucket', true, [
              { role: 'main', speciesId: 'rose', name: '荔枝玫瑰', latin: "Rosa 'Pink O'Hara'", isNewSpecies: false },
            ]),
            makeGridItem('grid-ok-2', '雪柳粉玫手捧束', 'bouquet', true, [
              { role: 'main', speciesId: 'rose', name: '荔枝玫瑰', latin: "Rosa 'Pink O'Hara'", isNewSpecies: false },
              { role: 'secondary', speciesId: 'spiraea', name: '雪柳', latin: 'Spiraea thunbergii', isNewSpecies: false },
            ]),
            makeGridItem('grid-blocked-1', '毒理误标拦截束', 'bouquet', true, [
              { role: 'main', speciesId: 'eucalyptus', name: '银叶尤加利', latin: 'Eucalyptus cinerea', isNewSpecies: false },
            ]),
          ],
        }),
      });
      checkEqual(gridImportRes.status, 200, '待终审网格回归测试花束导入应返回 200');
      const [gridOk1Res, gridOk2Res, gridBlockedRes] = gridImportRes.body.results;
      checkEqual([gridOk1Res.canApprove, gridOk2Res.canApprove, gridBlockedRes.canApprove], [true, true, false], '前两束应可签核、第三束因尤加利标 petSafe=true 应不可签核');

      // 3) 在 VM 中直接运行真实 app.js 前端函数，验证完整交互链路
      const extractFn = (name) => {
        const i = appJsSource.indexOf(`function ${name}(`);
        check(i >= 0, `app.js 应定义函数 ${name}`);
        return appJsSource.slice(appJsSource.lastIndexOf('\n', i) + 1, appJsSource.indexOf('\n}', i) + 2);
      };
      const makeEl = (id = '') => {
        const classes = new Set();
        const attrs = new Map();
        return {
          id,
          hidden: false,
          innerHTML: '',
          textContent: '',
          value: '',
          scrollTop: 0,
          dataset: {},
          classList: {
            add: (...xs) => xs.forEach((x) => classes.add(x)),
            remove: (...xs) => xs.forEach((x) => classes.delete(x)),
            toggle: (x, f) => (f === undefined ? (classes.has(x) ? classes.delete(x) : classes.add(x)) : f ? classes.add(x) : classes.delete(x)),
            contains: (x) => classes.has(x),
          },
          setAttribute: (k, v) => attrs.set(k, String(v)),
          getAttribute: (k) => attrs.get(k) || '',
          querySelector: () => null,
          querySelectorAll: () => [],
        };
      };
      const domMap = new Map([
        ['#galleryView', makeEl('galleryView')],
        ['#galleryGrid', makeEl('galleryGrid')],
        ['#galleryCount', makeEl('galleryCount')],
        ['#pendingBatchBar', makeEl('pendingBatchBar')],
        ['#pendingActiveFilters', makeEl('pendingActiveFilters')],
        ['#galleryClusterBanner', makeEl('galleryClusterBanner')],
        ['#galleryScroll', makeEl('galleryScroll')],
        ['#gallerySearchInput', makeEl('gallerySearchInput')],
        ['#reviewScroll', makeEl('reviewScroll')],
        ['#publishedBackBtn', makeEl('publishedBackBtn')],
        ['#publishedDetailBadge', makeEl('publishedDetailBadge')],
        ['#publishedFinderBtn', makeEl('publishedFinderBtn')],
        ['#reviewViewSwitch', makeEl('reviewViewSwitch')],
        ['#reviewTitle', makeEl('reviewTitle')],
        ['#batchReviewBar', makeEl('batchReviewBar')],
        ['#queueList', makeEl('queueList')],
        ['.workspace', makeEl('workspace')],
      ]);
      const vmState = {
        status: { catalog: [] },
        csrfToken: app.sessionToken,
        jobs: [],
        jobDetails: new Map(),
        jobsSummary: { rows: [], nextCursor: null, total: 0, version: '', counts: null, loading: false },
        selectedJobs: new Map(),
        selectedJobMeta: new Map(),
        species: [],
        clusters: null,
        clusterMap: new Map(),
        activeJobId: null,
        activeSpeciesId: null,
        mode: 'bouquet',
        modeTabs: { bouquet: 'pending', species: 'pending' },
        leftTab: 'pending',
        pendingView: 'grid',
        publishedView: 'grid',
        pendingGridScrollTop: 0,
        publishedGridScrollTop: 0,
        queueCuration: {
          shop: 'grid-ui-shop',
          form: '',
          status: '',
          materialType: '',
          petSafe: '',
          dailyLightOnly: false,
          multiClusterOnly: false,
          plushieOnly: false,
          clusterKey: '',
          query: '',
        },
        bouquetGallery: { filter: 'all', query: '', multiClusterOnly: false, plushieOnly: false, clusterKey: '' },
        speciesGallery: { filter: 'all', query: '' },
        assetVersions: new Map(),
        editRevisions: new Map(),
        savedRevisions: new Map(),
        saveState: { id: null, status: 'idle', at: null, message: '' },
        stageTab: 'cover',
        previewTab: 'detail',
        previewDetailTab: 'cover',
        previewSpeciesTab: 'story',
        previewSaved: true,
        qaExpanded: false,
        qaSpeciesExpanded: false,
        compareRefIndex: 0,
        busy: {},
        modal: null,
      };
      const vmRequests = [];
      const escapeSimple = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const vmDoc = {
        querySelector: (sel) => domMap.get(sel) || null,
        querySelectorAll: () => [],
        getElementById: (id) => domMap.get(`#${id}`) || null,
      };
      let centerRenderCalls = 0;
      const gridVm = vm.createContext({
        state: vmState,
        document: vmDoc,
        Headers,
        URLSearchParams,
        SUMMARY_PAGE_LIMIT: 2,
        PUBLISHED_STATUSES: ['published', 'exported', 'approved'],
        BOUQUET_GALLERY_FILTERS: [
          ['all', '全部'],
          ...PREVIEW_PRIMARY_FORMS.map((k) => [k, PREVIEW_PRIMARY_FORM_LABELS[k]]),
          ['dailyLight', '日常轻束'],
          ['petSafe', '养宠友好'],
        ],
        PRIMARY_FORMS: PREVIEW_PRIMARY_FORMS,
        PRIMARY_FORM_LABELS: PREVIEW_PRIMARY_FORM_LABELS,
        SUB_FORM_OPTIONS_BY_PRIMARY: PREVIEW_SUB_FORM_OPTIONS_BY_PRIMARY,
        SUB_FORM_LABELS: PREVIEW_SUB_FORM_LABELS,
        resolvePreviewTaxonomy: previewResolveTaxonomy,
        QUEUE_MATERIAL_FILTERS: [
          ['', '全部材质'],
          ['fresh', '鲜切花'],
          ['dried-preserved', '干花·永生'],
          ['artificial', '仿真工艺'],
        ],
        QUEUE_STATUS_FILTERS: [
          ['', '全部待审'],
          ['ready_for_review', '预审通过'],
          ['needs_attention', '需修正'],
        ],
        FORM_LABELS: PREVIEW_FORM_LABELS,
        LEGACY_FORM_LABELS: PREVIEW_LEGACY_FORM_LABELS,
        PRIMARY_FORMS: PREVIEW_PRIMARY_FORMS,
        PRIMARY_FORM_LABELS: PREVIEW_PRIMARY_FORM_LABELS,
        SUB_FORM_OPTIONS_BY_PRIMARY: PREVIEW_SUB_FORM_OPTIONS_BY_PRIMARY,
        SUB_FORM_LABELS: PREVIEW_SUB_FORM_LABELS,
        SIZE_TIER_LABELS: { handheld: '小束', standard: '中束', grand: '大束' },
        SIZE_TIER_SHORT_LABELS: { handheld: '小', standard: '中', grand: '大' },
        resolvePreviewTaxonomy: previewResolveTaxonomy,
        normalizeFormValue: previewNormalizeFormValue,
        formDisplayLabel: previewFormDisplayLabel,
        CHECK_SVG: '<svg></svg>',
        LEAF_SVG: '<svg></svg>',
        escapeHtml: escapeSimple,
        escapeAttr: escapeSimple,
        $: (sel) => domMap.get(sel) || null,
        $$: () => [],
        revisionOf: () => 0,
        savedRevisionOf: () => 0,
        ensureVersions: () => {},
        bust: (_job, _key, url) => url || '',
        buildAssets: (job) => ({ cover: job.coverUrl || '', coverThumb: job.coverThumbUrl || job.coverUrl || '' }),
        detailPublishInfo: () => ({ label: '已发布', kind: 'published', version: 0 }),
        hasExportRecord: () => false,
        formatClusterLabel: (k) => k,
        toast: () => {},
        renderTopbar: () => {},
        renderModal: () => {},
        renderCenter: () => {
          centerRenderCalls += 1;
          gridVm.renderReviewHead();
        },
        renderRight: () => {},
        renderModeSwitch: () => {},
        renderQueueTabs: () => {},
        renderQueueCurationBar: () => {},
        renderLeft: () => {
          gridVm.renderBatchReviewBar();
          gridVm.renderQueueList();
        },
        refreshClusters: async () => {},
        loadSpeciesList: async () => {},
        ensureJobDetail: async () => null,
        fetch: async (route, options = {}) => {
          const headers = new Headers(options.headers);
          headers.set('Origin', app.url);
          vmRequests.push({ route, method: options.method || 'GET', headers, body: options.body });
          return fetch(app.url + route, { ...options, headers });
        },
      });
      const gridVmFns = [
        'apiFetch',
        'apiGet',
        'findJob',
        'activeJob',
        'summaryRowToJobStub',
        'buildSummaryJobsUrl',
        'loadJobsSummary',
        'isPublishedStatus',
        'isPublishedJob',
        'isPendingJob',
        'pendingJobs',
        'publishedJobs',
        'isPendingGridView',
        'isPublishedGalleryView',
        'isGalleryView',
        'isJobCheckableForBatch',
        'jobUncheckableReason',
        'hasPendingCurationFilter',
        'jobStatusPill',
        'jobClusterKey',
        'jobClusterSize',
        'jobPlushiePlacement',
        'isPlushieJob',
        'jobMaterialType',
        'bouquetStemsSummary',
        'bouquetMatchesQuery',
        'filteredQueueJobs',
        'renderJobCard',
        'renderBatchReviewBar',
        'renderQueueList',
        'renderReviewHead',
        'renderWorkspace',
        'renderAll',
        'isPendingMainFilterActive',
        'resolveJobTaxonomyClient',
        'renderTaxonomyTagHTML',
        'renderSizeTierQuickBarHTML',
        'renderPendingGalleryCard',
        'renderPendingBatchBarHTML',
        'renderPendingActiveFilterChipsHTML',
        'syncPendingGridSelectionUI',
        'renderPendingFilterState',
        'renderPendingClusterBanner',
        'renderPendingGalleryGrid',
        'renderPendingGallery',
        'renderGalleryGrid',
        'renderGalleryFilterState',
        'renderGalleryClusterBanner',
        'renderGallery',
        'captureGalleryScrollTop',
        'restoreGalleryScrollTop',
        'resetWorkspaceScroll',
        'applyJobSelection',
        'openPendingJob',
        'setPendingView',
        'backToGallery',
        'syncQueueJobsFromApi',
        'applyPendingMainFilter',
        'setQueueFilter',
        'resetQueueCuration',
        'toggleSelectJobForBatch',
        'renderBatchApproveModalHTML',
        'submitBatchApprove',
      ];
      vm.runInContext(`let summaryRequest = 0;\n${gridVmFns.map(extractFn).join('\n')}`, gridVm);

      // 3-a) 默认进入待终审网格，分页每页 2 条（3 条共 2 页）
      checkEqual(gridVm.isPendingGridView(), true, '默认 bouquet pending 模式应处于待终审网格总览');
      checkEqual(gridVm.isGalleryView(), true, '待终审网格应激活宽幅画廊布局');
      await gridVm.loadJobsSummary({ append: false, autoSelectFirst: false, tab: 'pending' });
      gridVm.renderAll();
      checkEqual(vmState.jobsSummary.rows.length, 2, '第 1 页应仅加载 2 条（模拟 48 条分页）');
      check(Boolean(vmState.jobsSummary.nextCursor), '3 条待审在每页 2 条下应返回下一页游标');
      const galleryViewHtml = domMap.get('#galleryView').innerHTML;
      const galleryGridHtml = domMap.get('#galleryGrid').innerHTML;
      check(galleryViewHtml.includes('待终审花束') && galleryViewHtml.includes('网格总览') && galleryViewHtml.includes('单束精修'), '待终审网格应渲染标题与视图切换');
      check(galleryViewHtml.includes('批量签核所选 (0 束)') && galleryViewHtml.includes('清空勾选'), '待终审网格顶部应渲染批量操作条');
      check(galleryGridHtml.includes('加载更多（已显示 2 / 3 束'), '多页待终审网格底部应渲染分页加载更多按钮');
      check(galleryGridHtml.includes('loading="lazy" decoding="async"'), '网格卡片图片应启用懒加载与异步解码');

      // 加载第 2 页覆盖全部 3 条测试花束
      await gridVm.loadJobsSummary({ append: true, autoSelectFirst: false, tab: 'pending' });
      gridVm.renderAll();
      checkEqual(vmState.jobsSummary.rows.length, 3, '点击加载更多后应累计显示全部 3 条');
      checkEqual(vmState.jobsSummary.nextCursor, null, '加载完最后一页后 nextCursor 应为空');

      // 3-b) 禁止未通过项勾选（前端卡片 disabled + toggleSelectJobForBatch 硬拦截）
      const blockedJob = gridVm.findJob(gridBlockedRes.jobId);
      const okJob1 = gridVm.findJob(gridOk1Res.jobId);
      const okJob2 = gridVm.findJob(gridOk2Res.jobId);
      checkEqual(gridVm.isJobCheckableForBatch(blockedJob), false, 'QA 未通过花束不得允许勾选');
      const blockedCardHtml = gridVm.renderPendingGalleryCard(blockedJob);
      const blockedQueueHtml = gridVm.renderJobCard(blockedJob);
      check(blockedCardHtml.includes('disabled') && blockedCardHtml.includes('需精修'), '网格中未通过项复选框必须 disabled 并给出需精修提示');
      check(blockedQueueHtml.includes('disabled'), '左侧队列中未通过项复选框同样必须 disabled');
      gridVm.toggleSelectJobForBatch(blockedJob.id, true, blockedJob.updatedAt);
      checkEqual(vmState.selectedJobs.size, 0, '强行调用 toggleSelectJobForBatch 勾选未通过项必须被拒绝');

      // 3-c) 人工勾选同步（网格卡片 <-> 左侧队列 <-> 顶部批签条）
      gridVm.toggleSelectJobForBatch(okJob1.id, true, okJob1.updatedAt);
      checkEqual(vmState.selectedJobs.size, 1, '勾选预审通过花束应加入 selectedJobs');
      const checkedEntry = vmState.selectedJobs.get(okJob1.id);
      checkEqual(
        { id: checkedEntry?.id, expectedUpdatedAt: checkedEntry?.expectedUpdatedAt },
        { id: okJob1.id, expectedUpdatedAt: okJob1.updatedAt },
        '勾选必须精确绑定 reviewVersion (expectedUpdatedAt)',
      );
      check(gridVm.renderPendingGalleryCard(okJob1).includes('is-batch-checked') && gridVm.renderPendingGalleryCard(okJob1).includes('已选'), '勾选后网格卡片应高亮并显示已选角标');
      check(gridVm.renderJobCard(okJob1).includes('is-batch-checked') && gridVm.renderJobCard(okJob1).includes('checked'), '勾选状态应与左侧队列卡片 100% 同步');
      check(domMap.get('#batchReviewBar').innerHTML.includes('批量签核所选（1 束）'), '左侧批量栏计数应同步更新为 1 束');
      check(domMap.get('#pendingBatchBar').innerHTML.includes('批量签核所选 (1 束)'), '网格顶部批量条应同步更新为 1 束');

      // 3-d) 顶部形态胶囊筛选与左侧队列筛选联动 + 跨筛选保留已人工勾选集合（兼容旧值与新 8 形态）
      const previewModelLegacy = buildPreviewModel({
        job: { id: 'legacy-preview', bouquet: { name: '旧桶预览', shortName: '旧桶预览', form: 'bucket', sizeSpec: '约 28×38cm', vaseLife: '5–7 天' } },
      });
      checkEqual(previewModelLegacy.form, 'hug-bucket', '预览模型应自动兼容映射旧 bucket 到 hug-bucket');
      checkEqual(previewModelLegacy.formLabel, '抱抱桶', '预览模型应展示新形态名');
      const scanHtml = renderPhoneHTML(previewModelLegacy, { tab: 'scan' }).content;
      for (const label of ['推荐', '花束', '抱抱桶', '花盒', '花篮', '瓶插']) {
        check(scanHtml.includes(label), `预览顶栏应包含 ${label}`);
      }
      await gridVm.applyPendingMainFilter('bouquet');
      checkEqual(vmState.queueCuration.primaryForm, 'bouquet', '点击顶部花束胶囊应同步更新 queueCuration.primaryForm');
      check(vmState.jobs.every((j) => j.primaryForm === 'bouquet'), '筛选花束后后端返回结果应全部属于花束一级容器');
      check(vmState.selectedJobs.has(okJob1.id), '切换筛选条件时必须保留跨页/跨筛选已人工勾选的花束');
      check(gridVm.renderPendingBatchBarHTML().includes('含跨页/其他筛选 1 束'), '顶部批量条应明确提示存在跨筛选已勾选项');
      vmState.modal = { type: 'batch-approve', reviewer: '网格审校员', note: '', submitting: false, result: null };
      check(gridVm.renderBatchApproveModalHTML().includes('奶白玫瑰抱抱桶'), '批量签核确认弹窗应通过元数据完整展示跨筛选已勾选花束');
      vmState.modal = null;

      // 再勾选当前筛选下的手捧花 okJob2 -> 累计 2 束
      gridVm.toggleSelectJobForBatch(okJob2.id, true, okJob2.updatedAt);
      checkEqual(vmState.selectedJobs.size, 2, '跨筛选再勾选第二束后应累计 2 束');

      // 3-e) 切入单束精修 & 返回待终审网格（保留筛选条件与滚动位置）
      domMap.get('#galleryScroll').scrollTop = 420;
      gridVm.openPendingJob(okJob2.id);
      checkEqual(vmState.pendingView, 'detail', '点击卡片后应切入单束精修 detail 视图');
      checkEqual(vmState.activeJobId, okJob2.id, '切入单束精修应选中目标花束');
      checkEqual(vmState.pendingGridScrollTop, 420, '切入单束精修应记录网格原滚动位置');
      check(centerRenderCalls > 0, '切入单束精修应渲染三栏审片与预览工作区');
      checkEqual(domMap.get('#publishedBackBtn').hidden, false, '单束精修顶部应显示返回按钮');
      checkEqual(domMap.get('#publishedBackBtn').textContent, '← 返回待终审网格', '返回按钮文案应为「← 返回待终审网格」');
      checkEqual(domMap.get('#reviewViewSwitch').hidden, false, '单束精修顶部应显示视图切换胶囊');

      domMap.get('#galleryScroll').scrollTop = 0;
      gridVm.backToGallery();
      checkEqual(vmState.pendingView, 'grid', '点击返回后应切回待终审网格');
      checkEqual(vmState.queueCuration.primaryForm, 'bouquet', '返回网格后原筛选条件不得丢失');
      checkEqual(domMap.get('#galleryScroll').scrollTop, 420, '返回网格后应恢复原滚动位置');

      // 视图切换器（网格总览 <-> 单束精修）
      gridVm.setPendingView('detail');
      checkEqual(vmState.pendingView, 'detail', '通过视图切换器应可切入单束精修');
      gridVm.setPendingView('grid');
      checkEqual(vmState.pendingView, 'grid', '通过视图切换器应可切回网格总览');

      // 3-f) 网格内触发 batch-approve（绑定 reviewVersion）并实时刷新网格与计数
      vmState.modal = { type: 'batch-approve', reviewer: '网格审校员', note: '网格批量签核', submitting: false, result: null };
      const reqBeforeBatch = vmRequests.length;
      await gridVm.submitBatchApprove();
      const batchReq = vmRequests[reqBeforeBatch];
      checkEqual(batchReq.route, '/api/jobs/batch-approve', '网格批量签核应调用 POST /api/jobs/batch-approve');
      checkEqual(batchReq.headers.get('X-Flora-Studio-Token'), app.sessionToken, '网格批量签核应附带 CSRF 令牌');
      const sentItems = JSON.parse(batchReq.body).items;
      checkEqual(
        sentItems,
        [
          { id: okJob1.id, expectedUpdatedAt: okJob1.updatedAt },
          { id: okJob2.id, expectedUpdatedAt: okJob2.updatedAt },
        ],
        '网格批量签核必须逐条绑定人工勾选时的 expectedUpdatedAt',
      );
      checkEqual(vmState.modal.result.approvedCount, 2, '两束合规人工勾选花束应全部签核发布');
      checkEqual(vmState.modal.result.rejectedCount, 0, '两束合规花束不应被拒绝');
      checkEqual(vmState.selectedJobs.size, 0, '签核成功后已发布项应从勾选集合清空');
      checkEqual(app.store.getJob(okJob1.id).status, 'published', 'okJob1 应变为 published');
      checkEqual(app.store.getJob(okJob2.id).status, 'published', 'okJob2 应变为 published');
      checkEqual(vmState.pendingView, 'grid', '网格内批量签核后应保持在待终审网格视图');
      check(!vmState.jobs.some((j) => j.id === okJob1.id || j.id === okJob2.id), '签核后两束已发布花束应实时移出待终审网格');

      info(`待终审多列网格总览前端 VM 回归通过（新增 ${assertionCount - gridBefore} 项断言）`);
    }

    step('指挥中心后端契约：仿真批签硬锁、sourceNote 店铺回退、多维筛选与 facets、单花瘦身与反查、总览看板、gzip/缓存、batch-qa 与可选贺卡语');
    {
      const cmdBefore = assertionCount;

      // 1) P2: defaultGreeting 可选兼容（空串与省略均合法，非字符串拦截）
      const sampleJobForSchema = app.store.listJobs().find((j) => j && resolveMaterialType(j) === 'fresh' && j.bouquet?.stems?.length > 0);
      check(Boolean(sampleJobForSchema), '应存在鲜花样本用于检验 defaultGreeting 可选性');
      const emptyGreetingValid = validateBouquet({ ...sampleJobForSchema.bouquet, defaultGreeting: '' });
      checkEqual(emptyGreetingValid.valid, true, 'defaultGreeting 允许留空字符串');
      const omittedBouquet = { ...sampleJobForSchema.bouquet };
      delete omittedBouquet.defaultGreeting;
      checkEqual(validateBouquet(omittedBouquet).valid, true, 'defaultGreeting 允许省略');
      checkEqual(validateBouquet({ ...sampleJobForSchema.bouquet, defaultGreeting: 12345 }).valid, false, 'defaultGreeting 非字符串必须被拦截');

      // 2) P0 仿真花批量签核硬拦截 (ARTIFICIAL_ISOLATED) + 单条仍放行 + P0 sourceNote 店铺回退
      const artCreate = await requestJson(app.url, '/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          coverImage: { filename: 'art-guard.jpg', mimeType: 'image/jpeg', base64: fs.readFileSync(MOCK_IMAGE).toString('base64') },
          sourceNote: 'Ins @aliceflower.sg · alice-guard-01',
          sourceMeta: {
            platform: 'instagram',
            handle: '',
            draftId: 'alice-guard-01',
            materialType: 'artificial',
          },
          bouquet: {
            shortName: '仿真丝带小束',
            name: '仿真丝带工艺花束',
            form: 'creative-bouquet',
            materialType: 'artificial',
            stemsSummary: '手工丝带玫瑰',
            recipeSummary: { main: '手工丝带玫瑰', secondary: '', foliage: '' },
            petSafe: false,
            defaultGreeting: '',
            aiReason: '仿真工艺款用于验证批量签核硬隔离。',
          },
        }),
      });
      checkEqual(artCreate.status, 201, '新建合规仿真花束（留空 defaultGreeting）应返回 201');
      const artId = artCreate.body.id;
      checkEqual(artCreate.body.shop, 'aliceflower.sg', 'jobShopId 应从 sourceNote 回退解析出 aliceflower.sg');
      checkEqual(artCreate.body.petBucket, 'artificial', '仿真花束 petBucket 应为 artificial');
      checkEqual(artCreate.body.bouquet.defaultGreeting, '', '新建留空 defaultGreeting 应保持空串');

      const artBatchRes = await requestJson(app.url, '/api/jobs/batch-approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Flora-Studio-Token': app.sessionToken },
        body: JSON.stringify({
          reviewer: '安全测试员',
          items: [{ id: artId, expectedUpdatedAt: artCreate.body.updatedAt }],
        }),
      });
      checkEqual(artBatchRes.status, 200, '批量签核接口应返回 200 并在 rejected 中明示拦截');
      checkEqual(artBatchRes.body.approvedCount, 0, '仿真花束绝不得通过批量签核发布');
      checkEqual(artBatchRes.body.rejectedCount, 1, '仿真花束应计入 rejected');
      checkEqual(artBatchRes.body.rejected[0]?.code, 'ARTIFICIAL_ISOLATED', '仿真花批量拒签错误码必须为 ARTIFICIAL_ISOLATED');
      check(
        String(artBatchRes.body.rejected[0]?.reason || '').includes('仿真花处于隔离保护态'),
        '仿真花批量拒签应返回明确中文保护原因',
      );
      checkEqual(app.store.getJob(artId).status, 'ready_for_review', '被拒签的仿真花束状态应保持待审');

      // 3) 多维组合筛选 + 全库 facets + petBucket / toxicIngredients
      const sumWithShop = await requestJson(app.url, '/api/jobs?view=summary&shop=aliceflower.sg&limit=2');
      checkEqual(sumWithShop.status, 200, '按回退解析的 shop=aliceflower.sg 筛选应返回 200');
      check(sumWithShop.body.rows.some((r) => r.id === artId), 'shop=aliceflower.sg 应精准命中 sourceNote 回退解析出的花束');
      check(Boolean(sumWithShop.body.facets), 'GET /api/jobs?view=summary 应返回 facets 对象');
      checkEqual(sumWithShop.body.facets.totalInQueue, app.store.listJobs().length, 'facets.totalInQueue 必须按全队列计算而非当前页 limit=2');
      checkEqual(sumWithShop.body.facets.filteredTotal, sumWithShop.body.total, 'facets.filteredTotal 应与过滤后总数一致');
      checkEqual(Object.keys(sumWithShop.body.facets.forms).length, 8, 'facets.forms 应完整包含 8 格形态');
      checkEqual(Object.keys(sumWithShop.body.facets.petBuckets).length, 5, 'facets.petBuckets 应完整包含 5 桶');
      checkEqual(Object.keys(sumWithShop.body.facets.topics).length, 5, 'facets.topics 应完整包含 5 大专题');
      checkEqual(Object.keys(sumWithShop.body.facets.colorFamilies).length, 6, 'facets.colorFamilies 应完整包含 6 大色系');
      checkEqual(Object.keys(sumWithShop.body.facets.qaHealth).length, 4, 'facets.qaHealth 应包含 pass/warn/fail/stale');
      check((sumWithShop.body.facets.shops['aliceflower.sg'] || 0) >= 1, 'facets.shops 应包含回退解析出的 aliceflower.sg');

      const nonArtRes = await requestJson(app.url, '/api/jobs?view=summary&materialType=non-artificial&limit=200');
      checkEqual(nonArtRes.status, 200, 'materialType=non-artificial 筛选应返回 200');
      check(nonArtRes.body.rows.every((r) => r.materialType !== 'artificial'), 'non-artificial 筛选不得包含仿真花束');

      const artBucketRes = await requestJson(app.url, '/api/jobs?view=summary&petBucket=artificial&limit=50');
      check(artBucketRes.body.rows.some((r) => r.id === artId), 'petBucket=artificial 应命中仿真花束');
      check(artBucketRes.body.rows.every((r) => r.petBucket === 'artificial'), 'petBucket=artificial 返回项 petBucket 均应为 artificial');

      const topicPetRes = await requestJson(app.url, '/api/jobs?view=summary&topic=pet&limit=100');
      checkEqual(topicPetRes.status, 200, 'topic=pet 筛选应返回 200');
      check(topicPetRes.body.rows.every((r) => r.petSafe === true && r.materialType === 'fresh'), 'topic=pet 应仅返回鲜花养宠友好束');

      const colorPinkRes = await requestJson(app.url, '/api/jobs?view=summary&colorFamily=pink&limit=50');
      checkEqual(colorPinkRes.status, 200, 'colorFamily=pink 筛选应返回 200');
      check(colorPinkRes.body.rows.every((r) => r.colorFamily === 'pink'), 'colorFamily=pink 返回项色系应全部为 pink');

      const speciesFilterRes = await requestJson(app.url, '/api/jobs?view=summary&speciesId=rose&limit=50');
      checkEqual(speciesFilterRes.status, 200, 'speciesId=rose 反查筛选应返回 200');
      check(speciesFilterRes.body.total > 0, 'speciesId=rose 应命中含玫瑰的花束');

      const warnOrDangerRow = nonArtRes.body.rows.find((r) => r.petBucket === 'warn' || r.petBucket === 'danger');
      check(Boolean(warnOrDangerRow && Array.isArray(warnOrDangerRow.toxicIngredients) && warnOrDangerRow.toxicIngredients.length > 0), '非安全花束摘要应附带 toxicIngredients 列表');
      if (warnOrDangerRow) {
        const firstToxic = warnOrDangerRow.toxicIngredients[0];
        check(
          typeof firstToxic.name === 'string' && ['warn', 'danger'].includes(firstToxic.severity) && typeof firstToxic.reason === 'string',
          'toxicIngredients 条目应含 name / severity / reason',
        );
      }

      // 单条 POST /api/jobs/:id/approve 仍兼容合规仿真花束（留空 defaultGreeting 也可导出）
      const artSingleApprove = await requestJson(app.url, `/api/jobs/${artId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approver: '单条兼容审校员' }),
      });
      checkEqual(artSingleApprove.status, 200, '单条 POST /api/jobs/:id/approve 对合规仿真花束仍应保持 200 兼容');

      // 4) GET /api/species?view=summary 瘦身 + GET /api/species/:id relatedBouquets + gzip + 版本化缓存
      const fullSpeciesRes = await requestJson(app.url, '/api/species');
      const summarySpeciesRes = await requestJson(app.url, '/api/species?view=summary');
      checkEqual(summarySpeciesRes.status, 200, 'GET /api/species?view=summary 应返回 200');
      checkEqual(summarySpeciesRes.body.view, 'summary', '单花摘要响应应标明 view=summary');
      check(Array.isArray(summarySpeciesRes.body.rows) && summarySpeciesRes.body.rows.length >= 139, '单花摘要 rows 数量应不少于 139');
      checkEqual(summarySpeciesRes.body.species, undefined, '单花摘要不得重复返回顶层 species 数组');
      checkEqual(summarySpeciesRes.body.items, undefined, '单花摘要不得重复返回顶层 items 数组');
      const sampleSpRow = summarySpeciesRes.body.rows[0];
      checkEqual(sampleSpRow.species, undefined, '单花摘要行不得含嵌套 .species');
      checkEqual(sampleSpRow.item, undefined, '单花摘要行不得含嵌套 .item');
      checkEqual(sampleSpRow.qaReport, undefined, '单花摘要行不得含大块 .qaReport');
      for (const field of ['id', 'name', 'latin', 'category', 'status', 'source', 'syncScope', 'petSafe', 'petSeverity', 'petLabel', 'season', 'vibe', 'shortMeta', 'specimenUrl', 'thumbUrl', 'bouquetCount', 'publishedBouquetCount', 'updatedAt', 'qaPass', 'qaStale']) {
        check(Object.prototype.hasOwnProperty.call(sampleSpRow, field), `单花摘要行应包含字段 ${field}`);
      }
      const summaryMpCount = summarySpeciesRes.body.rows.filter((sp) => sp.syncScope === 'miniprogram').length;
      const fullMpCount = fullSpeciesRes.body.items.filter((sp) => sp.syncScope === 'miniprogram').length;
      checkEqual(summaryMpCount, fullMpCount, '单花摘要 syncScope=miniprogram 计数应与全量接口一致');
      checkEqual(summaryMpCount, 63, '单花摘要中「小程序已同步」数量应精准为 63');
      check(
        Buffer.byteLength(summarySpeciesRes.text, 'utf8') < 300 * 1024,
        'GET /api/species?view=summary 原始体积应远低于 300 KB',
      );
      check(
        Buffer.byteLength(summarySpeciesRes.text, 'utf8') < Buffer.byteLength(fullSpeciesRes.text, 'utf8') * 0.2,
        'GET /api/species?view=summary 原始体积应较全量接口大幅瘦身（< 20%）',
      );

      const roseDetailRes = await requestJson(app.url, '/api/species/rose');
      checkEqual(roseDetailRes.status, 200, 'GET /api/species/rose 应返回 200');
      check(Array.isArray(roseDetailRes.body.relatedBouquets), 'GET /api/species/:id 应返回 relatedBouquets 数组');
      check(Number.isInteger(roseDetailRes.body.relatedBouquetTotal) && roseDetailRes.body.relatedBouquetTotal >= roseDetailRes.body.relatedBouquets.length, 'relatedBouquetTotal 应为有效计数');
      if (roseDetailRes.body.relatedBouquets.length > 0) {
        const rb = roseDetailRes.body.relatedBouquets[0];
        for (const field of ['id', 'shortName', 'name', 'form', 'primaryForm', 'subForm', 'sizeTier', 'displayFormLabel', 'status', 'materialType', 'petSafe', 'thumbUrl', 'shop']) {
          check(Object.prototype.hasOwnProperty.call(rb, field), `relatedBouquets 项应含 ${field}`);
        }
      }

      // Raw HTTP gzip verification
      const gzipCheck = await new Promise((resolve, reject) => {
        const req = http.get(
          `${app.url}/api/species?view=summary`,
          { headers: { 'Accept-Encoding': 'gzip' } },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              const wire = Buffer.concat(chunks);
              const inflated = zlib.gunzipSync(wire).toString('utf8');
              resolve({ status: res.statusCode, headers: res.headers, wireBytes: wire.length, rawBytes: Buffer.byteLength(inflated, 'utf8'), parsed: JSON.parse(inflated) });
            });
          },
        );
        req.on('error', reject);
      });
      checkEqual(gzipCheck.status, 200, 'gzip 请求 GET /api/species?view=summary 应返回 200');
      checkEqual(gzipCheck.headers['content-encoding'], 'gzip', '响应头应返回 Content-Encoding: gzip');
      check(String(gzipCheck.headers.vary || '').toLowerCase().includes('accept-encoding'), '响应头 Vary 应包含 Accept-Encoding');
      check(gzipCheck.wireBytes < gzipCheck.rawBytes * 0.45, 'gzip 传输体积应明显小于原始 JSON');
      checkEqual(gzipCheck.parsed.rows.length, summarySpeciesRes.body.rows.length, 'gzip 解压内容应与原文完全一致');

      // Versioned media cache control check
      const spVersioned = await fetch(`${app.url}/species-files/rose/images/specimen.jpg?v=2026`);
      const spUnversioned = await fetch(`${app.url}/species-files/rose/images/specimen.jpg`);
      checkEqual(spVersioned.headers.get('cache-control'), 'private, max-age=3600', '带 ?v= 的 /species-files/ 应返回 max-age=3600');
      checkEqual(spUnversioned.headers.get('cache-control'), 'private, max-age=30', '无 ?v= 的 /species-files/ 应保持 max-age=30');
      const jobVersioned = await fetch(`${app.url}/files/${artId}/media/cover/cover.jpg?v=2026`);
      const jobUnversioned = await fetch(`${app.url}/files/${artId}/media/cover/cover.jpg`);
      checkEqual(jobVersioned.headers.get('cache-control'), 'private, max-age=3600', '带 ?v= 的 /files/ 应返回 max-age=3600');
      checkEqual(jobUnversioned.headers.get('cache-control'), 'private, max-age=30', '无 ?v= 的 /files/ 应保持 max-age=30');

      // 5) GET /api/dashboard 结构与对账
      const dashRes = await requestJson(app.url, '/api/dashboard');
      checkEqual(dashRes.status, 200, 'GET /api/dashboard 应返回 200');
      const rr = dashRes.body.releaseReadiness;
      for (const key of ['totalJobs', 'publishedNonArtificial', 'pendingNonArtificial', 'isolatedArtificialPending', 'totalSpecies', 'publishedSpecies', 'pendingSpecies', 'qaPassCount', 'qaWarnCount', 'qaFailCount', 'qaStaleCount', 'petDigestMismatchCount', 'currentPetDbDigest', 'petDbRecordCount', 'missingShopCount']) {
        check(Object.prototype.hasOwnProperty.call(rr, key), `releaseReadiness 应含字段 ${key}`);
      }
      checkEqual(rr.currentPetDbDigest, PET_DB_DIGEST, 'releaseReadiness.currentPetDbDigest 应与服务端一致');
      check(Array.isArray(dashRes.body.shopMatrix) && dashRes.body.shopMatrix.length > 0, 'dashboard.shopMatrix 应为非空数组');
      check(dashRes.body.shopMatrix.some((s) => s.shop === 'aliceflower.sg'), 'dashboard.shopMatrix 应含回退解析出的 aliceflower.sg');
      for (const matrixKey of ['allNonArtificial', 'petSafeOnly']) {
        const m = dashRes.body.gapMatrix[matrixKey];
        check(Boolean(m && m.byForm && m.byPrimaryForm && m.byColor && m.cells), `gapMatrix.${matrixKey} 结构应完整`);
        checkEqual(m.forms, ['bouquet', 'hug-bucket', 'gift-box', 'hand-basket', 'table-vase'], `gapMatrix.${matrixKey} 应按 5 大一级物理容器排序`);
        checkEqual(Object.keys(m.byForm).length, 5, `gapMatrix.${matrixKey}.byForm 应为 5 大一级物理容器`);
        checkEqual(Object.keys(m.cells).length, 5, `gapMatrix.${matrixKey}.cells 应为 5 行`);
        const formSum = Object.values(m.byForm).reduce((a, b) => a + b, 0);
        const colorSum = Object.values(m.byColor).reduce((a, b) => a + b, 0);
        checkEqual(formSum, m.total, `gapMatrix.${matrixKey}.byForm 总和应等于 total`);
        checkEqual(colorSum, m.total, `gapMatrix.${matrixKey}.byColor 总和应等于 total`);
        const legacy = dashRes.body.legacyFormMatrix?.[matrixKey];
        check(Boolean(legacy && legacy.byForm && legacy.byColor && legacy.cells), `legacyFormMatrix.${matrixKey} 应保留 8×6 向后兼容`);
        checkEqual(Object.keys(legacy.byForm).length, 8, `legacyFormMatrix.${matrixKey}.byForm 应保留 8 形态`);
        checkEqual(Object.values(legacy.byForm).reduce((a, b) => a + b, 0), legacy.total, `legacyFormMatrix.${matrixKey}.byForm 总和应等于 total`);
      }
      const sfb = dashRes.body.subFormBreakdown;
      check(Boolean(sfb && sfb.byPrimary && Array.isArray(sfb.groups)), 'dashboard.subFormBreakdown 结构应完整');
      checkEqual(sfb.minVisibleBucket, 4, 'subFormBreakdown.minVisibleBucket 应为 4');
      checkEqual(sfb.groups.map((g) => g.primaryForm), ['bouquet', 'hug-bucket', 'gift-box', 'hand-basket', 'table-vase'], 'subFormBreakdown.groups 应按 5 大容器有序排列');
      checkEqual(sfb.byPrimary.bouquet.items.map((x) => x.id), ['handheld', 'standard', 'grand'], 'bouquet 二级细分应为 handheld/standard/grand');
      checkEqual(sfb.byPrimary['gift-box'].items.map((x) => x.id), ['box-regular', 'box-cake'], 'gift-box 二级细分应为 box-regular/box-cake');
      checkEqual(sfb.byPrimary['hand-basket'].items.map((x) => x.id), ['basket-hand', 'basket-opening'], 'hand-basket 二级细分应为 basket-hand/basket-opening');
      checkEqual(sfb.byPrimary['hug-bucket'].items.length, 0, 'hug-bucket 不设二级细分');
      checkEqual(sfb.byPrimary['table-vase'].items.length, 0, 'table-vase 不设二级细分');
      checkEqual(
        sfb.groups.reduce((sum, g) => sum + g.total, 0),
        dashRes.body.gapMatrix.allNonArtificial.total,
        'subFormBreakdown 5 组总和应等于已发布非仿真总数',
      );
      check(Array.isArray(dashRes.body.topGaps), 'dashboard.topGaps 应为数组');
      checkEqual(dashRes.body.topicCoverage.length, 5, 'dashboard.topicCoverage 应包含 5 大专题');

      // 5b) GET /api/jobs?view=summary 两级纯物理形态字段 + primaryForm / subForm 精准筛选（同时保留 form 兼容）
      const allSumRes = await requestJson(app.url, '/api/jobs?view=summary&limit=200');
      checkEqual(allSumRes.status, 200, 'GET /api/jobs?view=summary 应返回 200');
      checkEqual(Object.keys(allSumRes.body.facets.primaryForms).length, 5, 'facets.primaryForms 应含 5 大物理容器');
      checkEqual(Object.keys(allSumRes.body.facets.subForms).length, 7, 'facets.subForms 应含 7 项二级细分');
      checkEqual(Object.keys(allSumRes.body.counts.byPrimaryForm).length, 5, 'counts.byPrimaryForm 应含 5 大物理容器');
      check(
        allSumRes.body.rows.every(
          (r) =>
            ['bouquet', 'hug-bucket', 'gift-box', 'hand-basket', 'table-vase'].includes(r.primaryForm) &&
            typeof r.displayFormLabel === 'string' &&
            r.displayFormLabel.length > 0 &&
            'subForm' in r &&
            'sizeTier' in r,
        ),
        'view=summary 每行必须包含 primaryForm / subForm / sizeTier / displayFormLabel',
      );
      const bqPrimaryRes = await requestJson(app.url, '/api/jobs?view=summary&primaryForm=bouquet&limit=200');
      checkEqual(bqPrimaryRes.status, 200, 'primaryForm=bouquet 筛选应返回 200');
      check(bqPrimaryRes.body.rows.every((r) => r.primaryForm === 'bouquet' && ['handheld', 'standard', 'grand'].includes(r.sizeTier)), 'primaryForm=bouquet 仅返回花束容器且带合法 sizeTier');
      const bqSubRes = await requestJson(app.url, '/api/jobs?view=summary&primaryForm=bouquet&subForm=handheld&limit=200');
      checkEqual(bqSubRes.status, 200, 'primaryForm=bouquet&subForm=handheld 组合筛选应返回 200');
      check(bqSubRes.body.rows.every((r) => r.primaryForm === 'bouquet' && r.subForm === 'handheld' && r.displayFormLabel === '花束 · 小束'), '小束二级筛选应精准匹配且 displayFormLabel 为 花束 · 小束');
      const legacyFormCompatRes = await requestJson(app.url, '/api/jobs?view=summary&form=korean-bouquet&limit=200');
      checkEqual(legacyFormCompatRes.status, 200, '原有 form=korean-bouquet 筛选应继续 100% 兼容');
      check(legacyFormCompatRes.body.rows.every((r) => r.form === 'korean-bouquet'), '原有 form=korean-bouquet 仍按底层细形态筛选');

      // 5c) analytics 纯函数对亚克力盒 / 蛋糕花 / 开业花架 / 缺口级别阈值（<4 critical, <10 low, >=10 ok）的精准校验
      const syntheticDash = buildDashboardData({
        jobs: [
          // 12 束标准花束 -> ok
          ...Array.from({ length: 12 }, (_, idx) => ({
            id: `syn-std-${idx}`,
            status: 'published',
            materialType: 'fresh',
            bouquet: { id: `syn-std-${idx}`, shortName: '奶油白玫瑰束', name: '雪山白玫瑰中大号束', form: 'korean-bouquet', sizeSpec: '中大号 · 约 38×45cm', petSafe: true, orb: ['#FFF5F0', '#F5E8DE', '#89A886'] },
          })),
          // 1 束亚克力盒（table-vase + acrylic-case）-> 归 gift-box / box-regular
          {
            id: 'syn-acrylic-1',
            status: 'published',
            materialType: 'fresh',
            bouquet: { id: 'syn-acrylic-1', shortName: '白芍药苔藓盒', name: '白芍药苔藓亚克力盒', form: 'table-vase', wrappingStyle: 'acrylic-case', sizeSpec: '方形亚克力花园盒 · 约 24×24cm', petSafe: false, orb: ['#FFFFFF', '#DCE8D5', '#688F62'] },
          },
          // 4 束蛋糕花 -> gift-box / box-cake（4 < 10 -> low）
          ...Array.from({ length: 4 }, (_, idx) => ({
            id: `syn-cake-${idx}`,
            status: 'published',
            materialType: 'fresh',
            bouquet: { id: `syn-cake-${idx}`, shortName: '粉玫瑰蛋糕花盒', name: '粉荔枝玫瑰鲜花蛋糕礼盒', form: 'gift-box', wrappingStyle: 'hatbox-bucket', sizeSpec: '圆筒礼盒 · 约 20×22cm', petSafe: false, orb: ['#F7B9CA', '#FCE6ED', '#79AE7A'] },
          })),
          // 1 束开业大花架（table-vase）-> 归 hand-basket / basket-opening（1 < 4 -> critical）
          {
            id: 'syn-opening-1',
            status: 'published',
            materialType: 'fresh',
            bouquet: { id: 'syn-opening-1', shortName: '粉蓝极光开业花架', name: '极光白纱粉掌蓝飞燕开业大花架', form: 'table-vase', wrappingStyle: 'organza-lace', sizeSpec: '大型摆件 · 约 42×60cm', petSafe: false, orb: ['#A6C8F0', '#F2B8CC', '#7BA484'] },
          },
          // 10 束手提花篮 -> hand-basket / basket-hand（>=10 -> ok）
          ...Array.from({ length: 10 }, (_, idx) => ({
            id: `syn-basket-${idx}`,
            status: 'published',
            materialType: 'fresh',
            bouquet: { id: `syn-basket-${idx}`, shortName: '粉藤提篮', name: '柔粉玫瑰手提藤编花篮', form: 'hand-basket', wrappingStyle: 'rattan-basket', sizeSpec: '中大号花篮 · 约 34×32cm', petSafe: false, orb: ['#F7B9CA', '#FCE6ED', '#79AE7A'] },
          })),
          // 1 束常规瓶插桌花 -> table-vase
          {
            id: 'syn-vase-1',
            status: 'published',
            materialType: 'fresh',
            bouquet: { id: 'syn-vase-1', shortName: '白兰陶瓶桌花', name: '白蝴蝶兰陶瓷瓶插桌花', form: 'table-vase', wrappingStyle: 'ceramic-vase', sizeSpec: '中号 · 约 30×36cm', petSafe: true, orb: ['#FFFFFF', '#EFE6D5', '#79AE7A'] },
          },
        ],
        speciesList: [],
      });
      checkEqual(syntheticDash.gapMatrix.allNonArtificial.byForm, { bouquet: 12, 'hug-bucket': 0, 'gift-box': 5, 'hand-basket': 11, 'table-vase': 1 }, '合成样本 5 大一级物理容器计数应精确归位（亚克力归花盒、开业花架归花篮）');
      const synBoxCake = syntheticDash.subFormBreakdown.byPrimary['gift-box'].items.find((x) => x.id === 'box-cake');
      const synOpening = syntheticDash.subFormBreakdown.byPrimary['hand-basket'].items.find((x) => x.id === 'basket-opening');
      const synBasketHand = syntheticDash.subFormBreakdown.byPrimary['hand-basket'].items.find((x) => x.id === 'basket-hand');
      checkEqual(synBoxCake.count, 4, '合成蛋糕花应为 4 束');
      checkEqual(synBoxCake.severity, 'low', '蛋糕花 4 束（<10）应标 low');
      checkEqual(synOpening.count, 1, '合成开业花篮应为 1 束');
      checkEqual(synOpening.severity, 'critical', '开业花篮 1 束（<4）应标 critical');
      checkEqual(synBasketHand.severity, 'ok', '手提花篮 10 束（>=10）应标 ok');
      checkEqual(syntheticDash.subFormBreakdown.byPrimary['hand-basket'].subTabsActive, false, '花篮仅 1 个子类>=4 时 subTabsActive 应为 false');
      check(syntheticDash.topGaps.some((g) => g.id === 'subform-hand-basket-basket-opening' && g.severity === 'critical'), 'topGaps 应高亮开业花篮 critical 缺口');

      step('大小分档、免审挪档与五容器专题计数');
      testAutoSizeTiers();
      checkEqual(sfb.byPrimary.bouquet.items.map(i => [i.label, i.fullLabel]),
        [['小束', '小束'], ['中束', '中束'], ['大束', '大束']], '看板长短标签一致');
      checkEqual(syntheticDash.topicCoverage.find(t => t.key === 'festival').count, 16, '节日礼器含亚克力盒和开业花架');
      for (const topic of dashRes.body.topicCoverage.filter(t => ['daily', 'pet'].includes(t.key))) {
        checkEqual(Object.keys(topic.byPrimaryForm), sfb.groups.map(g => g.primaryForm), '专题按五容器统计');
        checkEqual(Object.values(topic.byPrimaryForm).reduce((n, v) => n + v, 0), topic.count, '专题计数无漏分');
      }
      await testSizeTierApi(tempRoot, app.store.listJobs().find(j => j.qa && !j.qaStale &&
        resolveMaterialType(j) === 'fresh' && resolveBouquetTaxonomy(j.bouquet).primaryForm === 'bouquet' &&
        validateBouquet(j.bouquet).valid));

      step('主推排期校验、免审 PATCH、筛选与过期 QA 防洗白');
      const { isValidIsoDate, resolveEditorialStatus, EDITORIAL_BOOST_VALUES } = schemaModule;
      checkEqual(EDITORIAL_BOOST_VALUES, [0, 1, 2], '三档主推值');
      check(Object.isFrozen(EDITORIAL_BOOST_VALUES), '主推枚举须冻结');
      for (const invalid of ['0000-01-01', '1900-02-29', '2026-02-29', '2026-04-31', '2026-13-01',
        '2026-00-01', '2026-1-1', '2026-01-01T00:00:00Z', '2026-01-01 ', null, 20260101]) {
        check(!isValidIsoDate(invalid), '拒绝非法公历日期 ' + invalid);
      }
      const day = '2000-02-29';
      const dated = { editorialBoost: 2, editorialStartDate: day, editorialEndDate: day };
      check(isValidIsoDate(day), '400 年整闰年应合法');
      checkEqual(resolveEditorialStatus(dated, day), 'active', '首尾日期均含当天');
      checkEqual(resolveEditorialStatus(dated, '2000-02-28'), 'scheduled', '生效前');
      checkEqual(resolveEditorialStatus(dated, '2000-03-01'), 'expired', '结束后');
      checkEqual(resolveEditorialStatus({}, day), 'none', '默认无主推');
      const schemaBouquet = sampleJobForSchema.bouquet;
      check(validateBouquet({ ...schemaBouquet, ...dated }).valid, '同日排期合法');
      for (const patch of [{ editorialStartDate: day }, { editorialBoost: 0, editorialEndDate: day },
        { editorialBoost: true }, { editorialBoost: 1, editorialStartDate: '2026-13-01' },
        { ...dated, editorialEndDate: '1999-01-01' }]) {
        check(!validateBouquet({ ...schemaBouquet, ...patch }).valid, '拒绝非法排期 ' + JSON.stringify(patch));
      }
      const patchEditorial = (id, payload) => requestJson(app.url, '/api/jobs/' + id + '/editorial', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const targets = app.store.listJobs().filter(j => resolveMaterialType(j) === 'fresh' && j.bouquet && !j.qaStale);
      const [first, second, third] = targets;
      const before = structuredClone(first);
      const forbidden = await patchEditorial(artId, { editorialBoost: 1 });
      checkEqual(forbidden.status, 400, '拒绝仿真花主推');
      checkEqual(forbidden.body.code, 'ARTIFICIAL_EDITORIAL_FORBIDDEN', '仿真花错误码');
      checkEqual((await patchEditorial('missing-editorial', dated)).status, 404, '不存在任务返回 404');
      const unauth = await rawRequest(app.url, '/api/jobs/' + first.id + '/editorial', {
        method: 'PATCH', headers: { Origin: app.url, 'Content-Type': 'application/json' }, body: JSON.stringify(dated),
      });
      checkEqual(unauth.status, 403, '主推快路径仍校验 CSRF 令牌');
      for (const payload of [{}, { editorialBoost: '2' }, { editorialBoost: 3 }, { editorialBoost: null },
        { editorialBoost: -1 }, { editorialBoost: 1.5 }, { ...dated, editorialStartDate: '2026-02-29' },
        { ...dated, editorialEndDate: '1999-12-31' }, { ...dated, petSafe: true }, { ...dated, bouquet: {} }]) {
        checkEqual((await patchEditorial(first.id, payload)).status, 400, '快路径拒绝 ' + JSON.stringify(payload));
      }
      checkEqual(app.store.getJob(first.id), before, '拒绝输入不留内存改动');
      const originalCache = sha256File(app.store.qaCacheFile);
      const deniedWrite = await failRenameOnce((from, to) => to === app.store.jobsFile,
        () => patchEditorial(first.id, dated));
      check(deniedWrite.status >= 400, '主推写入中断必须拒绝');
      checkEqual(sha256File(app.store.qaCacheFile), originalCache, '主推写入中断应完整回滚 QA 缓存');
      checkEqual(app.store.getJob(first.id), before, '主推写入中断不污染内存');
      const scopes = [
        [first, { editorialBoost: 1 }, 'active'],
        [second, { editorialBoost: 2, editorialStartDate: '9999-01-01' }, 'scheduled'],
        [third, dated, 'expired'],
      ];
      for (const [target, payload] of scopes) {
        const res = await patchEditorial(target.id, payload);
        checkEqual(res.status, 200, '可调整主推');
        const saved = app.store.getJob(target.id);
        checkEqual(saved.bouquet, { ...target.bouquet, ...payload }, '仅写入排期白名单');
        checkEqual(saved.qa, target.qa, '不得重跑预审');
        checkEqual(saved.approvals, target.approvals, '不得修改审批历史');
        check(saved.updatedAt > target.updatedAt, '推进版本时间');
        checkEqual(saved.history.at(-1).action, 'editorial_updated', '写入主推审计');
        checkEqual(JSON.parse(saved.history.at(-1).detail), { before: { editorialBoost: 0 }, after: payload }, '审计可追溯');
      }
      for (const filter of ['any', 'active', 'scheduled', 'expired', '1', '2']) {
        const res = await requestJson(app.url, '/api/jobs?view=summary&editorialBoost=' + filter);
        const expected = scopes.filter(([, p, status]) => [status, 'any', String(p.editorialBoost)].includes(filter));
        checkEqual(res.body.rows.map(r => r.id).sort(), expected.map(([t]) => t.id).sort(), '主推筛选 ' + filter);
        for (const [target, payload, status] of expected) {
          const row = res.body.rows.find(r => r.id === target.id);
          checkEqual([row.editorialStatus, row.editorialBoost, row.editorialStartDate, row.editorialEndDate],
            [status, payload.editorialBoost, payload.editorialStartDate || '', payload.editorialEndDate || ''], '摘要排期');
        }
      }
      checkEqual((await requestJson(app.url, '/api/dashboard')).body.editorialSummary, {
        totalTagged: 3, activeCount: 1, scheduledCount: 1, expiredCount: 1, boost1Count: 1, boost2Count: 2,
      }, '主推总览与筛选一致');
      const cachePath = app.store.qaCacheFile;
      const cacheDoc = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      const staleEntry = cacheDoc.entries[third.id];
      staleEntry.jobUpdatedAt = '2000-01-01T00:00:00.000Z';
      delete cacheDoc.entries[second.id];
      fs.writeFileSync(cachePath, JSON.stringify(cacheDoc));
      for (const [target] of scopes) {
        const cleared = await patchEditorial(target.id, { ...dated, editorialBoost: 0 });
        checkEqual(cleared.status, 200, '可回落常规');
        checkEqual(app.store.getJob(target.id).bouquet, target.bouquet, '回落常规删除三字段');
        check(!schemaModule.EDITORIAL_FIELDS.some(key => key in cleared.body.bouquet), '响应也应省略已删除字段');
        checkEqual(app.store.getJob(target.id).qaStale, target !== first, '缺失和时间错位的缓存保持过期');
      }
      const entries = JSON.parse(fs.readFileSync(cachePath, 'utf8')).entries;
      checkEqual(entries[third.id], staleEntry, '过期 QA 时间戳不推进');
      check(!Object.hasOwn(entries, second.id), '不补建缺失条目');
      checkEqual(entries[first.id].jobUpdatedAt, app.store.getJob(first.id).updatedAt, '新鲜缓存同步推进');

      // 6) 受控 POST /api/jobs/batch-qa（仅重算 QA，绝不改 status / 不签核发布）
      const unauthBatchQa = await fetch(`${app.url}/api/jobs/batch-qa`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: app.url },
        body: JSON.stringify({ staleOnly: true }),
      });
      checkEqual(unauthBatchQa.status, 403, '无 CSRF 令牌调用 POST /api/jobs/batch-qa 应返回 403');

      const overLimitBatchQa = await requestJson(app.url, '/api/jobs/batch-qa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Flora-Studio-Token': app.sessionToken },
        body: JSON.stringify({ ids: Array.from({ length: 201 }, (_, i) => `job-x-${i}`) }),
      });
      checkEqual(overLimitBatchQa.status, 400, 'batch-qa 超过 200 条上限必须返回 400');

      // 将一条待审与一条已发布花束在内存中标为 qaStale=true 验证 staleOnly 刷新且绝不改状态
      const stalePendingTarget = app.store.listJobs().find((j) => j && j.status === 'ready_for_review' && resolveMaterialType(j) !== 'artificial')
        || app.store.listJobs().find((j) => j && j.status === 'needs_attention');
      const stalePubTarget = app.store.listJobs().find((j) => j && j.status === 'published' && resolveMaterialType(j) !== 'artificial');
      check(Boolean(stalePubTarget), '应存在已发布花束用于验证 batch-qa');
      const trackedIds = [stalePendingTarget?.id, stalePubTarget.id].filter(Boolean);
      const beforeSnapshots = new Map(trackedIds.map((id) => {
        const j = app.store.getJob(id);
        j.qa = null;
        j.qaStale = true;
        return [id, { status: j.status, updatedAt: j.updatedAt, exportsLen: (j.exports || []).length }];
      }));

      const staleFilterRes = await requestJson(app.url, '/api/jobs?view=summary&qaHealth=stale&limit=50');
      check(staleFilterRes.body.total >= trackedIds.length, 'qaHealth=stale 应精准筛出过期任务');

      const batchQaRes = await requestJson(app.url, '/api/jobs/batch-qa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Flora-Studio-Token': app.sessionToken },
        body: JSON.stringify({ staleOnly: true, limit: 50 }),
      });
      checkEqual(batchQaRes.status, 200, 'POST /api/jobs/batch-qa staleOnly 应返回 200');
      check(batchQaRes.body.processedCount >= trackedIds.length, 'batch-qa 应处理所有过期任务');
      checkEqual(batchQaRes.body.remainingStaleCount, 0, 'batch-qa 刷新后不应残留过期任务');
      for (const [id, snap] of beforeSnapshots.entries()) {
        const after = app.store.getJob(id);
        checkEqual(after.qaStale, false, `batch-qa 后 ${id} 应清除 qaStale`);
        check(Boolean(after.qa && after.qa.summary), `batch-qa 后 ${id} 应生成最新 QA 报告`);
        checkEqual(after.status, snap.status, `batch-qa 严禁修改 ${id} 的 status`);
        checkEqual(after.updatedAt, snap.updatedAt, `batch-qa 应保持 ${id} 的 updatedAt 不变`);
        checkEqual((after.exports || []).length, snap.exportsLen, `batch-qa 严禁自动签核导出 ${id}`);
      }

      info(`指挥中心后端契约回归通过（新增 ${assertionCount - cmdBefore} 项断言）`);
    }

    step('指挥中心前端升级回归：总览看板、中栏统一筛选、键盘极速审图流、QA 过期解锁、仿真硬锁、单花轻载反查与无贺卡语残留');
    {
      const feBefore = assertionCount;
      const appJsSource = fs.readFileSync(path.join(WORKBENCH, 'web', 'app.js'), 'utf8');
      const indexHtmlSource = fs.readFileSync(path.join(WORKBENCH, 'web', 'index.html'), 'utf8');
      const previewJsSource = fs.readFileSync(path.join(WORKBENCH, 'web', 'preview.js'), 'utf8');
      const stylesCssSource = fs.readFileSync(path.join(WORKBENCH, 'web', 'styles.css'), 'utf8');

      // 1) 静态契约断言
      check(indexHtmlSource.includes('id="workbenchSwitch"') && indexHtmlSource.includes('data-mode="overview"'), 'index.html 顶栏切换器应包含独立「总览」一级标签');
      check(indexHtmlSource.includes('id="overviewView"') && indexHtmlSource.includes('id="isolationBannerMount"'), 'index.html 应包含总览容器与仿真隔离横幅挂载点');
      check(indexHtmlSource.includes('id="reviewNavBar"') && indexHtmlSource.includes('id="reviewShortcutBar"') && indexHtmlSource.includes('id="relatedBouquetsMount"'), 'index.html 应包含极速审图导航栏、快捷键提示条与单花关联花束挂载点');
      check(appJsSource.includes('/api/dashboard') && appJsSource.includes('/api/jobs/batch-qa'), 'app.js 应接入 GET /api/dashboard 与 POST /api/jobs/batch-qa');
      check(appJsSource.includes('/api/species?view=summary'), 'app.js 单花列表与启动加载应改用 GET /api/species?view=summary');
      check(!appJsSource.includes('data-edit="bouquet.defaultGreeting"') && !appJsSource.includes('手写贺卡语'), 'app.js 应已彻底移除停用的手写贺卡语 UI');
      check(!appJsSource.includes('18 种预加载') && !appJsSource.includes('127 花材库映射') && !appJsSource.includes('上云图床后一键全量放开'), 'app.js 应已清理 3 处过期旧文案');
      check(appJsSource.includes('仿真花处于隔离保护态，禁止快捷签核') && appJsSource.includes('仿真隔离禁批签'), 'app.js 应内置仿真花键盘快捷签核硬锁与网格禁批签标注');
      check(
        appJsSource.includes('/size-tier') && appJsSource.includes('data-action="set-size-tier"') && appJsSource.includes('item.displayFormLabel || resolvePreviewTaxonomy(item).displayFormLabel'),
        'app.js 须接入 PATCH /api/jobs/:id/size-tier 一键切档交互，且单花反查卡片须采用 displayFormLabel 而非旧 formDisplayLabel',
      );
      const relatedFnMatch = appJsSource.match(/function renderSpeciesRelatedBouquets\(\)[\s\S]*?\n\}/);
      check(Boolean(relatedFnMatch) && !relatedFnMatch[0].includes('formDisplayLabel('), 'renderSpeciesRelatedBouquets 严禁残留旧 formDisplayLabel()');
      check(stylesCssSource.includes('.size-tier-bar') && stylesCssSource.includes('.is-manual-tier'), 'styles.css 须包含一键切档条与手动覆写徽标样式');
      checkEqual(
        PREVIEW_SUB_FORM_OPTIONS_BY_PRIMARY.bouquet.map((row) => [row[0], row[1], row[2]]),
        [['handheld', '小束', '小束'], ['standard', '中束', '中束'], ['grand', '大束', '大束']],
        'preview.js 花束二级细分口径须统一为 小束 / 中束 / 大束',
      );
      checkEqual(previewResolveTaxonomy({ form: 'table-vase' }).fullLabel, '瓶插', 'preview.js 瓶插 fullLabel 须精简为 瓶插');
      check(!previewJsSource.includes('附手写贺卡语') && !previewJsSource.includes('pv-ticket-greeting'), 'preview.js 花束卡实时预览应彻底移除附手写贺卡语残留');
      check(stylesCssSource.includes('.topbar-mode-switch') && stylesCssSource.includes('.ov-heatmap-table') && stylesCssSource.includes('.unified-filter-bar') && stylesCssSource.includes('.related-bouquets-grid'), 'styles.css 应包含总览热力表、统一筛选栏与单花反查样式');

      // 2) 花束卡实时预览函数实测无手写贺卡语残留
      const cardPreviewModel = buildPreviewModel({
        job: {
          id: 'card-no-greeting',
          ingredients: [{ role: 'main', speciesId: 'rose', name: '荔枝玫瑰' }],
          bouquet: {
            name: '清雅粉玫手捧',
            shortName: '清雅粉玫',
            form: 'korean-bouquet',
            sizeSpec: '中号',
            vaseLife: '瓶插 5–7 天',
            defaultGreeting: '这条历史贺卡语不应再出现在预览卡中',
          },
        },
      });
      const cardHtml = renderPhoneHTML(cardPreviewModel, { tab: 'card' }).content;
      check(!cardHtml.includes('附手写贺卡语') && !cardHtml.includes('历史贺卡语不应再出现'), 'renderPhoneHTML(card) 渲染结果不得含手写贺卡语');

      // 3) VM 实测总览、统一筛选、QA 解锁、键盘流、仿真硬锁、单花轻载与反查
      const extractFn = (name) => {
        const i = appJsSource.indexOf(`function ${name}(`);
        check(i >= 0, `app.js 应定义函数 ${name}`);
        return appJsSource.slice(appJsSource.lastIndexOf('\n', i) + 1, appJsSource.indexOf('\n}', i) + 2);
      };
      const makeEl = (id = '') => {
        const classes = new Set();
        const attrs = new Map();
        return {
          id,
          hidden: false,
          innerHTML: '',
          textContent: '',
          value: '',
          scrollTop: 0,
          dataset: {},
          classList: {
            add: (...xs) => xs.forEach((x) => classes.add(x)),
            remove: (...xs) => xs.forEach((x) => classes.delete(x)),
            toggle: (x, f) => (f === undefined ? (classes.has(x) ? classes.delete(x) : classes.add(x)) : f ? classes.add(x) : classes.delete(x)),
            contains: (x) => classes.has(x),
          },
          setAttribute: (k, v) => attrs.set(k, String(v)),
          getAttribute: (k) => attrs.get(k) || '',
          querySelector: () => null,
          querySelectorAll: () => [],
        };
      };
      const domMap = new Map([
        ['#overviewView', makeEl('overviewView')],
        ['#galleryView', makeEl('galleryView')],
        ['#qaMount', makeEl('qaMount')],
        ['#isolationBannerMount', makeEl('isolationBannerMount')],
        ['#relatedBouquetsMount', makeEl('relatedBouquetsMount')],
        ['#queueCurationBar', makeEl('queueCurationBar')],
        ['#queueList', makeEl('queueList')],
        ['#batchReviewBar', makeEl('batchReviewBar')],
        ['.workspace', makeEl('workspace')],
      ]);
      const vmState = {
        status: { catalog: [] },
        csrfToken: app.sessionToken,
        jobs: [],
        jobDetails: new Map(),
        jobsSummary: { rows: [], nextCursor: null, total: 0, version: '', counts: null, facets: null, loading: false },
        dashboard: { data: null, loading: false, error: '', heatmapMode: 'all', batchQaBusy: false },
        selectedJobs: new Map(),
        selectedJobMeta: new Map(),
        species: [],
        speciesSummaryCounts: null,
        speciesQueueLimit: 48,
        speciesGalleryLimit: 48,
        speciesModeVisited: false,
        shortcutHintOpen: false,
        clusters: null,
        clusterMap: new Map(),
        activeJobId: null,
        activeSpeciesId: null,
        mode: 'overview',
        modeTabs: { bouquet: 'pending', species: 'pending' },
        leftTab: 'pending',
        pendingView: 'detail',
        publishedView: 'grid',
        pendingGridScrollTop: 0,
        publishedGridScrollTop: 0,
        queueCuration: {
          shop: '', form: '', status: '', materialType: '', topic: '', colorFamily: '',
          petSafe: '', petBucket: '', qaHealth: '', speciesId: '', speciesName: '',
          dailyLightOnly: false, multiClusterOnly: false, plushieOnly: false, clusterKey: '', query: '',
        },
        bouquetGallery: { filter: 'all', query: '', multiClusterOnly: false, plushieOnly: false, clusterKey: '' },
        speciesGallery: { filter: 'all', query: '' },
        speciesSearch: '',
        assetVersions: new Map(),
        editRevisions: new Map(),
        savedRevisions: new Map(),
        speciesEditRevisions: new Map(),
        speciesSavedRevisions: new Map(),
        saveState: { id: null, status: 'idle', at: null, message: '' },
        speciesSaveState: { id: null, status: 'idle', at: null, message: '' },
        stageTab: 'cover',
        previewTab: 'detail',
        previewDetailTab: 'cover',
        previewSpeciesTab: 'story',
        previewSaved: true,
        qaExpanded: false,
        qaSpeciesExpanded: false,
        compareRefIndex: 0,
        busy: {},
        modal: null,
      };
      const feToasts = [];
      const feRequests = [];
      let feApproveCalls = 0;
      let feRejectOpenCalls = 0;
      let feStageRenderCalls = 0;
      const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const feVm = vm.createContext({
        state: vmState,
        document: {
          querySelector: (sel) => domMap.get(sel) || null,
          querySelectorAll: () => [],
          getElementById: (id) => domMap.get(`#${id}`) || null,
        },
        Headers,
        URLSearchParams,
        SUMMARY_PAGE_LIMIT: 48,
        SPECIES_PAGE_LIMIT: 48,
        PUBLISHED_STATUSES: ['published', 'exported', 'approved'],
        COLOR_FAMILIES: ['pink', 'cream', 'peach', 'crimson', 'cool', 'green'],
        COLOR_FAMILY_LABELS: { pink: '柔粉主花', cream: '奶白香槟', peach: '蜜桃暖阳', crimson: '浓郁酒红', cool: '清冷蓝紫', green: '森系绿意' },
        UNIFIED_MATERIAL_OPTIONS: [['', '全部材质'], ['non-artificial', '排除仿真'], ['fresh', '鲜切花'], ['dried-preserved', '干花·永生'], ['artificial', '仿真工艺']],
        TOPIC_FILTER_OPTIONS: [['', '全部专题'], ['daily', '日常见面'], ['festival', '节日限定'], ['season', '当季花信'], ['cool', '冷感酷黑'], ['pet', '养宠友好']],
        COLOR_FILTER_OPTIONS: [['', '全部色系'], ['pink', '柔粉主花'], ['cream', '奶白香槟'], ['peach', '蜜桃暖阳'], ['crimson', '浓郁酒红'], ['cool', '清冷蓝紫'], ['green', '森系绿意']],
        PET_BUCKET_OPTIONS: [['', '全部养宠'], ['safe', '养宠友好'], ['warn', '有毒慎用'], ['danger', '对猫剧毒'], ['dried-preserved', '干花·永生'], ['artificial', '仿真隔离']],
        QA_HEALTH_OPTIONS: [['', '全部预审'], ['pass', '预审通过'], ['warn', '有提醒'], ['fail', '红灯拦截'], ['stale', '缓存过期']],
        SEASON_LABELS: { spring: '春', summer: '夏', autumn: '秋', winter: '冬' },
        SPECIES_SUBGROUP_LABELS: { rose: '玫瑰', main: '主花', filler: '配花', 'foliage-branch': '叶枝果材' },
        MATERIAL_TYPE_OPTIONS: [['fresh', '鲜切花'], ['dried-preserved', '干花·永生'], ['artificial', '仿真工艺']],
        PLUSHIE_PLACEMENT_OPTIONS: [['', '未标记'], ['none', '无玩偶'], ['embedded', '内嵌玩偶'], ['detached', '外置玩偶']],
        WRAPPING_PALETTE_OPTIONS: [['', '未标记'], ['cream-white', '奶白米杏']],
        WRAPPING_STYLE_OPTIONS: [['', '未标记'], ['korean-matte', '韩式雾面纸']],
        SHELF_TIER_OPTIONS: [['', '未分级'], ['primary', '主推代表款']],
        EDITORIAL_BOOST_OPTIONS: [[0, '常规（0）'], [1, '主推加权（+1）'], [2, '首页强推（+2）']],
        EDITORIAL_FILTER_OPTIONS: [['', '全部主推'], ['any', '已标主推'], ['active', '生效中'], ['scheduled', '排期待生效'], ['expired', '已过期'], ['1', '+1 主推'], ['2', '+2 强推']],
        FORM_LABELS: PREVIEW_FORM_LABELS,
        LEGACY_FORM_LABELS: PREVIEW_LEGACY_FORM_LABELS,
        PRIMARY_FORMS: PREVIEW_PRIMARY_FORMS,
        PRIMARY_FORM_LABELS: PREVIEW_PRIMARY_FORM_LABELS,
        SUB_FORM_OPTIONS_BY_PRIMARY: PREVIEW_SUB_FORM_OPTIONS_BY_PRIMARY,
        SUB_FORM_LABELS: PREVIEW_SUB_FORM_LABELS,
        SIZE_TIER_LABELS: { handheld: '小束', standard: '中束', grand: '大束' },
        SIZE_TIER_SHORT_LABELS: { handheld: '小', standard: '中', grand: '大' },
        resolvePreviewTaxonomy: previewResolveTaxonomy,
        normalizeFormValue: previewNormalizeFormValue,
        formDisplayLabel: previewFormDisplayLabel,
        syncPhoneLive: () => {},
        renderGalleryGrid: () => {},
        LEAF_SVG: '<svg></svg>',
        escapeHtml: esc,
        escapeAttr: esc,
        formatTimeLabel: () => '21:00:00',
        $: (sel) => domMap.get(sel) || null,
        $$: () => [],
        revisionOf: () => 0,
        savedRevisionOf: () => 0,
        speciesRevisionOf: () => 0,
        speciesSavedRevisionOf: () => 0,
        ensureVersions: () => {},
        speciesSpecimenUrl: (sp) => sp?.specimenUrl || '',
        speciesSubGroupOf: (sp) => (sp?.category === 'foliage' ? 'foliage-branch' : 'main'),
        seasonShortLabel: (sp) => sp?.season || '',
        galleryBadgeLabel: () => '已发布',
        publishedVersionOf: () => 0,
        speciesNameById: (id) => (vmState.species.find((s) => s.id === id)?.name || id),
        buildAssets: (job) => ({ cover: '', coverThumb: '', references: job?.referenceUrls || [] }),
        prioritizeChecksForSummary: (c) => c,
        qaPillLabel: (c) => c.title || c.id,
        renderQaCheckRow: () => '',
        captureSpeciesDraft: () => ({}),
        applySpeciesDraft: () => {},
        toast: (msg, kind) => feToasts.push({ msg, kind }),
        renderLeft: () => {},
        renderCenter: () => {},
        renderRight: () => {},
        renderStage: () => { feStageRenderCalls += 1; },
        renderAll: () => {},
        resetWorkspaceScroll: () => {},
        ensureJobDetail: async () => null,
        approveJob: () => { feApproveCalls += 1; },
        openRejectModal: () => { feRejectOpenCalls += 1; },
        closeModal: () => { vmState.modal = null; },
        isNewJobModalLocked: () => false,
        handleAction: () => {},
        flushPendingSave: () => {},
        flushPendingSpeciesSave: () => {},
        submitReject: () => {},
        submitRegenPrompt: () => {},
        fetch: async (route, options = {}) => {
          const headers = new Headers(options.headers);
          headers.set('Origin', app.url);
          feRequests.push({ route, method: options.method || 'GET' });
          return fetch(app.url + route, { ...options, headers });
        },
      });
      const feVmFns = [
        'apiFetch',
        'apiGet',
        'findJob',
        'activeJob',
        'findSpecies',
        'activeSpecies',
        'indexOfSpecies',
        'isPublishedStatus',
        'isPublishedJob',
        'isPendingJob',
        'isPublishedSpecies',
        'isPendingSpecies',
        'pendingJobs',
        'publishedJobs',
        'pendingSpeciesList',
        'publishedSpeciesList',
        'isPendingGridView',
        'isPublishedGalleryView',
        'isGalleryView',
        'jobMaterialType',
        'jobClusterKey',
        'jobClusterSize',
        'jobPlushiePlacement',
        'isPlushieJob',
        'isJobCheckableForBatch',
        'hasPendingCurationFilter',
        'summaryRowToJobStub',
        'buildSummaryJobsUrl',
        'loadJobsSummary',
        'parseSpeciesListResponse',
        'loadSpeciesList',
        'ensureSpeciesDetail',
        'heatmapCellClass',
        'editorialTodayIso',
        'jobEditorialMeta',
        'editorialDateRangeLabel',
        'renderEditorialBadgeHTML',
        'renderCurationSelectOptions',
        'renderCurationDetailsHTML',
        'bouquetStemsSummary',
        'replaceJob',
        'resolveJobTaxonomyClient',
        'renderTaxonomyTagHTML',
        'renderSizeTierQuickBarHTML',
        'renderEditorTaxonomyHTML',
        'setJobSizeTier',
        'renderBouquetGalleryCard',
        'loadDashboard',
        'renderOverview',
        'jumpFromDashboard',
        'renderBouquetUnifiedFilterBarHTML',
        'renderQueueCurationBar',
        'renderIsolationBanner',
        'renderQA',
        'renderSpeciesGalleryCard',
        'renderSpeciesRelatedBouquets',
        'applyJobSelection',
        'filteredQueueJobs',
        'bouquetMatchesQuery',
        'navigateReviewJob',
        'cycleReferenceImage',
        'quickApproveActiveJob',
        'isTextInputFocused',
        'onDocumentKeydown',
        'setWorkbenchMode',
      ];
      vm.runInContext(`let summaryRequest = 0;\n${feVmFns.map(extractFn).join('\n')}`, feVm);

      // 3-a) 总览看板加载 + 渲染 + 点击热力格与二级细分跳转联动
      const dashData = await feVm.loadDashboard({ force: true });
      check(Boolean(dashData && dashData.ok), 'loadDashboard 应成功拉取 GET /api/dashboard');
      const ovHtml = domMap.get('#overviewView').innerHTML;
      check(ovHtml.includes('Flora Studio · 资产指挥总览') && ovHtml.includes('5 物理形态 × 6 主花色系缺口热力表'), '总览看板应渲染指挥标题与 5×6 物理形态热力表');
      check(ovHtml.includes('二级细分实时存量与缺口条') && ovHtml.includes('ov-subform-pill'), '总览看板应渲染二级细分实时存量与缺口条');
      check(ovHtml.includes('aliceflower.sg') && ovHtml.includes('5 大专题覆盖度') && ovHtml.includes('Top 选源补货缺口雷达'), '总览看板应渲染花店贡献（含 aliceflower.sg）、专题覆盖与缺口雷达');

      // 手机实时预览 scan 视图同步为 6 枚一级容器与「灵感挑花」（零 AI 帮挑）
      const scanHtml = renderPhoneHTML(cardPreviewModel, { tab: 'scan' }).content;
      check(scanHtml.includes('灵感挑花') && !scanHtml.includes('AI 帮挑') && scanHtml.includes('抱抱桶') && scanHtml.includes('瓶插'), 'preview.js 挑花预览应同步 6 枚容器且移除 AI 帮挑');

      feVm.jumpFromDashboard({ status: 'published', materialType: 'non-artificial', primaryForm: 'gift-box', subForm: 'box-cake', colorFamily: 'pink', speciesId: 'rose', speciesName: '荔枝玫瑰' });
      await new Promise((r) => setTimeout(r, 80));
      checkEqual(vmState.mode, 'bouquet', '点击总览跳转应切入花束工作台');
      checkEqual(vmState.leftTab, 'published', '点击已发布缺口格应落入已发布队列');
      const builtUrl = feVm.buildSummaryJobsUrl({ tab: 'published' });
      check(
        builtUrl.includes('status=published') &&
          builtUrl.includes('materialType=non-artificial') &&
          builtUrl.includes('primaryForm=gift-box') &&
          builtUrl.includes('subForm=box-cake') &&
          builtUrl.includes('colorFamily=pink') &&
          builtUrl.includes('speciesId=rose'),
        'buildSummaryJobsUrl 应在已发布视图透传一级物理形态与二级细分及全维度筛选',
      );
      const unifiedBarHtml = feVm.renderBouquetUnifiedFilterBarHTML();
      check(
        unifiedBarHtml.includes('data-bouquet-filter="primaryForm"') &&
          unifiedBarHtml.includes('data-bouquet-filter="subForm"') &&
          unifiedBarHtml.includes('data-bouquet-filter="shop"') &&
          unifiedBarHtml.includes('data-bouquet-filter="topic"') &&
          unifiedBarHtml.includes('data-bouquet-filter="petBucket"') &&
          unifiedBarHtml.includes('data-bouquet-filter="editorialBoost"') &&
          unifiedBarHtml.includes('单花反查'),
        '中栏统一筛选栏应渲染一级物理形态与联动二级细分下拉、主推筛选与单花反查芯片',
      );
      check(ovHtml.includes('ov-editorial-card') && ovHtml.includes('首页主推排期') && ovHtml.includes('排期待生效') && ovHtml.includes('已过期'), '总览看板应渲染首页主推排期摘要卡与状态跳转按钮');
      feVm.jumpFromDashboard({ status: 'published', editorialBoost: 'active' });
      check(feVm.buildSummaryJobsUrl({ tab: 'published' }).includes('editorialBoost=active'), '点击主推状态跳转应透传 editorialBoost=active');
      check(feVm.renderBouquetGalleryCard({ id: 'tax-badge-1', status: 'published', materialType: 'fresh', displayFormLabel: '花盒 · 蛋糕花', bouquet: { id: 'tax-badge-1', shortName: '蛋糕花盒', form: 'gift-box' } }).includes('花盒 · 蛋糕花'), '画廊卡片应清晰展示小程序归属位置徽标');

      // 3-a2) Studio 主推排期 UI + 金色星标角标 + 仿真花禁用守卫
      const edStrongJob = { id: 'ed-strong', status: 'published', materialType: 'fresh', bouquet: { id: 'ed-strong', shortName: '强推花束', form: 'korean-bouquet', editorialBoost: 2 } };
      const edSchedJob = { id: 'ed-sched', status: 'published', materialType: 'fresh', bouquet: { id: 'ed-sched', shortName: '排期花束', form: 'korean-bouquet', editorialBoost: 1, editorialStartDate: '2099-05-01', editorialEndDate: '2099-05-20' } };
      const edExpJob = { id: 'ed-exp', status: 'published', materialType: 'fresh', bouquet: { id: 'ed-exp', shortName: '过期花束', form: 'korean-bouquet', editorialBoost: 1, editorialStartDate: '2020-01-01', editorialEndDate: '2020-01-10' } };
      const edArtJob = { id: 'ed-art', status: 'pending', materialType: 'artificial', bouquet: { id: 'ed-art', shortName: '仿真花束', form: 'gift-box', materialType: 'artificial' } };
      check(feVm.renderBouquetGalleryCard(edStrongJob).includes('★ 强推') && feVm.renderBouquetGalleryCard(edStrongJob).includes('is-editorial-strong'), '已发布画廊强推卡片应渲染金色 ★ 强推角标');
      check(feVm.renderBouquetGalleryCard(edSchedJob).includes('★ 排期中') && feVm.renderBouquetGalleryCard(edSchedJob).includes('2099-05-01 ~ 2099-05-20'), '排期待生效卡片应渲染 ★ 排期中与日期悬停提示');
      check(feVm.renderBouquetGalleryCard(edExpJob).includes('★ 已过期') && feVm.renderBouquetGalleryCard(edExpJob).includes('is-editorial-expired'), '过期主推卡片应渲染低饱和 ★ 已过期角标');
      const strongCurationHtml = feVm.renderCurationDetailsHTML(edStrongJob);
      check(strongCurationHtml.includes('首页主推排期（免重审）') && strongCurationHtml.includes('data-action="save-editorial"') && strongCurationHtml.includes('data-editorial-input="editorialStartDate"') && strongCurationHtml.includes('留空表示长期有效'), '单束精修内部策展排序区应渲染首页主推排期卡片与独立免重审保存按钮');
      const artCurationHtml = feVm.renderCurationDetailsHTML(edArtJob);
      check(artCurationHtml.includes('仿真花不可设为首页主推') && artCurationHtml.includes('data-action="save-editorial" disabled'), '仿真花单束精修页必须禁用主推保存按钮并显示明确提示');
      const webAppSrc = fs.readFileSync(path.join(ROOT, 'workbench', 'web', 'app.js'), 'utf8');
      check(webAppSrc.includes('/editorial') && !/AI\s*推荐|大模型|人工智能/.test(strongCurationHtml), 'Studio 主推保存应直连 PATCH /api/jobs/:id/editorial 且零 AI 禁词');
      feVm.renderQueueCurationBar();
      checkEqual(domMap.get('#queueCurationBar').hidden, true, '左栏旧冗余筛选区应已隐藏瘦身');

      // 3-b) 单束精修 QA 过期死锁解锁
      const staleMockJob = { id: 'stale-qa-job', status: 'ready_for_review', materialType: 'fresh', qa: null, qaStale: true, qaStaleReason: '毒理库已更新' };
      vmState.mode = 'bouquet';
      vmState.leftTab = 'pending';
      vmState.pendingView = 'detail';
      vmState.jobs = [staleMockJob];
      vmState.activeJobId = staleMockJob.id;
      feVm.renderQA();
      const staleQaHtml = domMap.get('#qaMount').innerHTML;
      check(staleQaHtml.includes('data-action="qa-rerun"') && staleQaHtml.includes('重跑预审'), 'job.qa 为 null 或 qaStale=true 时必须始终渲染可点击的「重跑预审」按钮');

      // 3-c) 仿真花隔离横幅 + 禁止批签 + 键盘极速审图流（含输入框静默保护与仿真花硬锁）
      const artMockJob = {
        id: 'art-kb-job',
        status: 'ready_for_review',
        materialType: 'artificial',
        canApprove: true,
        qaStale: false,
        referenceUrls: ['/ref1.jpg', '/ref2.jpg'],
        bouquet: { form: 'gift-box', materialType: 'artificial', shortName: '仿真礼盒' },
      };
      const freshMockJob = {
        id: 'fresh-kb-job',
        status: 'ready_for_review',
        materialType: 'fresh',
        canApprove: true,
        qaStale: false,
        referenceUrls: ['/refA.jpg', '/refB.jpg'],
        bouquet: { form: 'korean-bouquet', materialType: 'fresh', shortName: '鲜花手捧' },
      };
      vmState.queueCuration.shop = '';
      vmState.queueCuration.form = '';
      vmState.queueCuration.materialType = '';
      vmState.queueCuration.colorFamily = '';
      vmState.queueCuration.speciesId = '';
      vmState.jobs = [artMockJob, freshMockJob];
      vmState.activeJobId = artMockJob.id;
      checkEqual(feVm.isJobCheckableForBatch(artMockJob), false, '前端 isJobCheckableForBatch 必须拦截仿真花束');
      feVm.renderIsolationBanner();
      check(domMap.get('#isolationBannerMount').innerHTML.includes('仿真工艺 · 隔离保护'), '仿真花单束精修页应渲染红琥珀隔离横幅');

      // 输入框聚焦时快捷键必须静默
      const fakeInputEvent = { key: 'a', target: { tagName: 'INPUT' }, preventDefault() {} };
      feVm.onDocumentKeydown(fakeInputEvent);
      checkEqual(feToasts.length, 0, 'INPUT 聚焦按 A 键必须静默不触发快捷签核');
      checkEqual(feApproveCalls, 0, 'INPUT 聚焦按 A 键不得调用 approveJob');

      // 弹窗打开时快捷键必须静默
      vmState.modal = { type: 'status' };
      feVm.onDocumentKeydown({ key: 'ArrowRight', target: { tagName: 'BODY' }, preventDefault() {} });
      checkEqual(vmState.activeJobId, artMockJob.id, '弹窗打开时按方向键不得切束');
      vmState.modal = null;

      // 仿真花按 A 键必须红提示硬拦截
      feVm.onDocumentKeydown({ key: 'a', target: { tagName: 'BODY' }, preventDefault() {} });
      checkEqual(feApproveCalls, 0, '仿真花束按 A 键绝不可调用 approveJob');
      check(feToasts.some((t) => t.kind === 'error' && t.msg.includes('仿真花处于隔离保护态，禁止快捷签核')), '仿真花按 A 键应弹出醒目红提示');

      // Space 轮换原帖多图
      let spacePrevented = false;
      feVm.onDocumentKeydown({ key: ' ', target: { tagName: 'BODY' }, preventDefault() { spacePrevented = true; } });
      checkEqual(spacePrevented, true, 'Space 切原图应调用 preventDefault 防页面滚动');
      checkEqual(vmState.compareRefIndex, 1, 'Space 应切换至下一张参考图');
      check(feStageRenderCalls > 0, 'Space 切图应重绘舞台');

      // ArrowRight 切到下一束鲜花，按 A 触发签核，按 R 打开驳回弹窗
      feVm.onDocumentKeydown({ key: 'ArrowRight', target: { tagName: 'BODY' }, preventDefault() {} });
      checkEqual(vmState.activeJobId, freshMockJob.id, 'ArrowRight 应切换至下一束花束');
      feVm.onDocumentKeydown({ key: 'a', target: { tagName: 'BODY' }, preventDefault() {} });
      checkEqual(feApproveCalls, 1, '合规非仿真待审花束按 A 键应触发签核');
      feVm.onDocumentKeydown({ key: 'r', target: { tagName: 'BODY' }, preventDefault() {} });
      checkEqual(feRejectOpenCalls, 1, '按 R 键应打开驳回弹窗');

      // 3-d) 单花 384 瘦身加载 + 剧毒红标 + 关联花束反查 + 待审为 0 自动落入已发布
      const spLoaded = await feVm.loadSpeciesList();
      check(feRequests.some((r) => r.route === '/api/species?view=summary'), 'loadSpeciesList 必须请求 GET /api/species?view=summary');
      check(Array.isArray(spLoaded) && spLoaded.length >= 139, 'loadSpeciesList 应正确解析 summary rows');
      const dangerSp = spLoaded.find((s) => s.petSeverity === 'danger') || { id: 'lily-test', name: '百合', petSafe: false, petSeverity: 'danger', bouquetCount: 12, specimenUrl: '/species-files/rose/images/specimen.jpg?v=1' };
      const spCardHtml = feVm.renderSpeciesGalleryCard(dangerSp);
      check(spCardHtml.includes('对猫剧毒') && spCardHtml.includes('is-danger') && spCardHtml.includes('loading="lazy" decoding="async"'), '单花剧毒卡片应渲染红色「对猫剧毒」徽章并启用懒加载');

      // 切入花材且待审数为 0 时自动落入「已发布」
      vmState.species = spLoaded.map((s) => ({ ...s, status: 'published' }));
      vmState.mode = 'bouquet';
      vmState.modeTabs.species = 'pending';
      feVm.setWorkbenchMode('species');
      checkEqual(vmState.leftTab, 'published', '切入花材工作台且待终审为 0 时应自动落入「已发布」');

      const roseDetail = await feVm.ensureSpeciesDetail('rose', { force: true });
      check(Boolean(roseDetail && roseDetail._hasFullDetail && Array.isArray(roseDetail.relatedBouquets)), 'ensureSpeciesDetail 应按需拉取单花详情与 relatedBouquets');
      vmState.activeSpeciesId = 'rose';
      feVm.renderSpeciesRelatedBouquets();
      const relHtml = domMap.get('#relatedBouquetsMount').innerHTML;
      check(relHtml.includes('出现在') && relHtml.includes('束花束中'), '单花详情应渲染「出现在 X 束花束中」反查区块');
      if (roseDetail.relatedBouquetTotal > 0) {
        check(relHtml.includes('在花束库查看全部') && relHtml.includes('loading="lazy" decoding="async"'), '单花反查区块应渲染懒加载花束缩略图与一键查看全部按钮');
        check(!/迷你小束|韩式手捧|法式自然|瓶插桌花|精致礼器|手捧花束|抱桶花盒|瓶插花篮/.test(relHtml), '单花反查卡片标签严禁残留旧展示词');
      }

      // 3-d2) Studio 前端画廊 & 单束精修「一键改小/中/大束」免重审切档回归
      const liveSum = await requestJson(app.url, '/api/jobs?view=summary&status=published&limit=50');
      const liveBqRow = liveSum.body.rows.find((r) => r.primaryForm === 'bouquet');
      const liveNonBqRow = liveSum.body.rows.find((r) => r.primaryForm !== 'bouquet');
      check(Boolean(liveBqRow), '应存在已发布花束样本以验证一键切档');
      const bqCardBefore = feVm.renderBouquetGalleryCard(liveBqRow);
      check(
        bqCardBefore.includes('data-action="set-size-tier"')
          && bqCardBefore.includes('>自动<')
          && bqCardBefore.includes('>小<')
          && bqCardBefore.includes('>中<')
          && bqCardBefore.includes('>大<'),
        '花束画廊卡片须渲染 4 态紧凑一键切档条（自动 / 小 / 中 / 大）',
      );
      if (liveNonBqRow) {
        const nonBqCard = feVm.renderBouquetGalleryCard(liveNonBqRow);
        check(!nonBqCard.includes('data-action="set-size-tier"'), '非花束容器画廊卡片严禁展示小/中/大束切档条');
      }
      const editorTaxHtml = feVm.renderEditorTaxonomyHTML(liveBqRow);
      check(
        editorTaxHtml.includes('自动(') && editorTaxHtml.includes('>小束<') && editorTaxHtml.includes('>中束<') && editorTaxHtml.includes('>大束<'),
        '单束精修侧栏小程序归属旁须渲染完整 4 态切档组（自动(X束) / 小束 / 中束 / 大束）',
      );
      vmState.mode = 'bouquet';
      vmState.leftTab = 'published';
      vmState.publishedView = 'grid';
      vmState.jobsSummary.rows = [JSON.parse(JSON.stringify(liveBqRow))];
      vmState.jobsSummary.facets = { subForms: { handheld: 5, standard: 10, grand: 2 } };
      vmState.jobsSummary.counts = { bySubForm: { handheld: 5, standard: 10, grand: 2 } };
      const reqBeforeTier = feRequests.length;
      await feVm.setJobSizeTier(liveBqRow.id, 'grand');
      const tierPatchReq = feRequests.slice(reqBeforeTier).find((r) => r.method === 'PATCH' && r.route.endsWith('/size-tier'));
      check(Boolean(tierPatchReq), '点击「大」须调用 PATCH /api/jobs/:id/size-tier');
      checkEqual(vmState.jobsSummary.rows[0].sizeTierOverride, 'grand', '挪档成功后本地摘要行须原地更新 sizeTierOverride=grand');
      checkEqual(vmState.jobsSummary.rows[0].displayFormLabel, '花束 · 大束', '挪档成功后归属标签须原地更新为 花束 · 大束');
      const bqCardAfter = feVm.renderBouquetGalleryCard(vmState.jobsSummary.rows[0]);
      check(bqCardAfter.includes('手动·大束') && bqCardAfter.includes('is-manual-tier'), '存在人工覆写时须高亮显示「手动·大束」徽标');
      await feVm.setJobSizeTier(liveBqRow.id, '');
      checkEqual(vmState.jobsSummary.rows[0].sizeTierOverride, null, '点击「自动」须一键清除覆写回退自动推荐');

      // 回归护栏：summaryRowToJobStub（冷加载与详情缓存双路径）必须完整透传 autoSizeTier 与 sizeTierOverride
      const rawOverriddenRow = {
        ...JSON.parse(JSON.stringify(liveBqRow)),
        id: 'stub-size-tier-override-check',
        primaryForm: 'bouquet',
        subForm: 'handheld',
        sizeTier: 'handheld',
        autoSizeTier: 'standard',
        sizeTierOverride: 'handheld',
        displayFormLabel: '花束 · 小束',
      };
      vmState.jobDetails.delete(rawOverriddenRow.id);
      const coldStub = feVm.summaryRowToJobStub(rawOverriddenRow);
      checkEqual(coldStub.autoSizeTier, 'standard', '冷加载 summaryRowToJobStub 须保留 autoSizeTier');
      checkEqual(coldStub.sizeTierOverride, 'handheld', '冷加载 summaryRowToJobStub 须保留 sizeTierOverride');
      checkEqual(coldStub.bouquet.sizeTierOverride, 'handheld', '冷加载 stub.bouquet 须保留 sizeTierOverride');
      const coldCard = feVm.renderBouquetGalleryCard(coldStub);
      check(
        coldCard.includes('手动·小束')
          && coldCard.includes('is-manual-tier')
          && coldCard.includes('is-overridden')
          && coldCard.includes('is-active is-manual')
          && coldCard.includes('自动推荐：中束'),
        '冷加载画廊卡片须亮出手动覆写徽标「手动·小束」并高亮「小」而非「自动」',
      );
      vmState.jobDetails.set(rawOverriddenRow.id, {
        ...coldStub,
        sizeTierOverride: null,
        bouquet: { ...coldStub.bouquet, sizeTierOverride: null },
      });
      const cachedStub = feVm.summaryRowToJobStub(rawOverriddenRow);
      checkEqual(cachedStub.autoSizeTier, 'standard', '缓存命中 summaryRowToJobStub 须同步 autoSizeTier');
      checkEqual(cachedStub.sizeTierOverride, 'handheld', '缓存命中 summaryRowToJobStub 须同步最新 sizeTierOverride');
      checkEqual(cachedStub.bouquet.sizeTierOverride, 'handheld', '缓存命中 stub.bouquet 须同步最新 sizeTierOverride');
      vmState.jobDetails.delete(rawOverriddenRow.id);

      // 3-e) Studio 前端「用户来信」Tab、未读红点与收件箱标记回归
      const indexHtmlSrc = fs.readFileSync(path.join(ROOT, 'workbench/web/index.html'), 'utf8');
      const stylesCssSrc = fs.readFileSync(path.join(ROOT, 'workbench/web/styles.css'), 'utf8');
      check(
        indexHtmlSrc.includes('data-view="feedback"')
          && indexHtmlSrc.includes('data-mode="feedback"')
          && indexHtmlSrc.includes('用户来信')
          && indexHtmlSrc.includes('id="feedbackUnreadDot"')
          && indexHtmlSrc.includes('id="feedbackUnreadCount"')
          && indexHtmlSrc.includes('id="feedbackView"'),
        'Studio index.html 顶栏须包含第 4 枚「用户来信」Tab、未读红点与独立收件箱容器',
      );
      check(
        stylesCssSrc.includes('.workspace.is-feedback')
          && stylesCssSrc.includes('.feedback-unread-dot')
          && stylesCssSrc.includes('.fb-layout'),
        'Studio styles.css 须包含用户来信视图与未读红点样式',
      );
      const fbDom = new Map([
        ['#feedbackUnreadDot', { hidden: true }],
        ['#feedbackUnreadCount', { hidden: true, textContent: '0' }],
        ['#feedbackView', { hidden: true, innerHTML: '' }],
      ]);
      const fbRequests = [];
      let fbRow = {
        id: 'fb_ui_001',
        senderTag: 'u_1234abcd',
        category: 'feature',
        content: '希望能按花期筛选耐放花束',
        contact: 'wx_demo_88',
        status: 'unread',
        devNote: '',
        clientMeta: { appVersion: '1.0.3', platform: 'ios', model: 'iPhone 15', recEnabled: true },
        createdAt: '2026-12-30T07:00:00.000Z',
        updatedAt: '2026-12-30T07:00:00.000Z',
      };
      const fbState = {
        csrfToken: 'studio_csrf_test_token',
        status: { feedbackConfigured: true },
        mode: 'feedback',
        feedback: {
          configured: true,
          reachable: true,
          loaded: false,
          loading: false,
          saving: false,
          error: '',
          statusFilter: 'unread',
          categoryFilter: 'all',
          items: [],
          total: 0,
          hasMore: false,
          counts: { all: 0, unread: 0, read: 0, archived: 0 },
          unreadBadge: 0,
          selectedId: null,
          noteDrafts: {},
        },
      };
      const fbVm = vm.createContext({
        state: fbState,
        Headers,
        URLSearchParams,
        escapeHtml: esc,
        $: (sel) => fbDom.get(sel) || null,
        toast: () => {},
        fetch: async (route, options = {}) => {
          const headers = new Headers(options.headers);
          fbRequests.push({ route, method: options.method || 'GET', token: headers.get('X-Flora-Studio-Token'), body: options.body });
          if (route.startsWith('/api/feedback?')) {
            const unread = fbRow.status === 'unread' ? 1 : 0;
            const read = fbRow.status === 'read' ? 1 : 0;
            const archived = fbRow.status === 'archived' ? 1 : 0;
            const statusParam = new URL('http://local' + route).searchParams.get('status') || 'all';
            const items = statusParam === 'all' || statusParam === fbRow.status ? [fbRow] : [];
            return new Response(JSON.stringify({
              ok: true, configured: true, reachable: true,
              items, total: items.length, hasMore: false,
              counts: { all: 1, unread, read, archived },
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          if (route === '/api/feedback/' + fbRow.id && options.method === 'PATCH') {
            const patch = JSON.parse(options.body || '{}');
            fbRow = { ...fbRow, ...patch, updatedAt: '2026-12-30T07:10:00.000Z' };
            return new Response(JSON.stringify({ ok: true, configured: true, reachable: true, item: fbRow }), {
              status: 200, headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response('{}', { status: 200 });
        },
      });
      vm.runInContext(
        `const FEEDBACK_CATEGORY_LABELS = { feature: '想要新功能', flower: '找花建议', bug: '体验问题', other: '其他' };
         const FEEDBACK_STATUS_LABELS = { unread: '未读', read: '已读', archived: '已归档' };
         const FEEDBACK_STATUS_PILLS = [['unread', '未读'], ['all', '全部'], ['read', '已读'], ['archived', '已归档']];\n` +
        ['apiFetch', 'apiGet', 'formatFeedbackDate', 'normalizeFeedbackNoteForPatch', 'renderFeedbackBadge',
          'probeFeedbackUnreadCount', 'loadFeedbackList', 'patchFeedbackItem', 'saveFeedbackNote',
          'updateFeedbackStatus', 'renderFeedbackMetaChips', 'renderFeedbackView']
          .map(extractFn)
          .join('\n'),
        fbVm,
      );
      await fbVm.probeFeedbackUnreadCount();
      checkEqual(fbRequests[0].token, 'studio_csrf_test_token', '启动未读探测 GET /api/feedback 必须携带 X-Flora-Studio-Token');
      checkEqual(fbDom.get('#feedbackUnreadDot').hidden, false, '未读数 > 0 时须点亮顶栏红点');
      checkEqual(fbDom.get('#feedbackUnreadCount').textContent, '1', '顶栏未读角标须显示 1');

      await fbVm.loadFeedbackList({ silent: false });
      const fbHtml = fbDom.get('#feedbackView').innerHTML;
      check(
        fbHtml.includes('希望能按花期筛选耐放花束')
          && fbHtml.includes('u_1234abcd')
          && fbHtml.includes('一键复制')
          && fbHtml.includes('保存备注')
          && fbHtml.includes('标为已读')
          && fbHtml.includes('归档')
          && !fbHtml.includes('feedback-delete')
          && !fbHtml.includes('删除来信'),
        '收件箱视图须展示完整正文、senderTag、一键复制、备注与状态操作且严禁物理删除按钮',
      );
      fbState.feedback.noteDrafts[fbRow.id] = '已排入下版\n跟进';
      await fbVm.saveFeedbackNote(fbRow.id);
      const notePatchReq = fbRequests.find((r) => r.method === 'PATCH');
      checkEqual(notePatchReq.token, 'studio_csrf_test_token', 'PATCH /api/feedback/:id 必须携带 X-Flora-Studio-Token');
      checkEqual(JSON.parse(notePatchReq.body).devNote, '已排入下版 跟进', '备注换行须安全规整后再提交');
      await fbVm.updateFeedbackStatus(fbRow.id, 'read');
      checkEqual(fbRow.status, 'read', '标为已读须更新状态');
      checkEqual(fbDom.get('#feedbackUnreadDot').hidden, true, '无未读来信时顶栏红点须自动隐藏');

      info(`指挥中心前端升级回归通过（新增 ${assertionCount - feBefore} 项断言）`);
    }

    step('收尾校验：mock 原图与品牌图标未被修改');
    checkEqual(sha256File(MOCK_IMAGE), mockBefore, 'miniprogram/assets/mock 原始图片不得被修改');
    checkEqual(sha256File(MOCK_SPECIES_IMAGE), mockSpeciesBefore, 'miniprogram 单花 mock 图不得被修改');
    checkEqual(sha256File(BRAND_ICON), brandIconBefore, 'miniprogram 品牌图标不得被修改');
    checkEqual(
      findKeyPaths(JSON.parse(fs.readFileSync(path.join(dataDir, 'jobs.json'), 'utf8')), (key) =>
        ['spin', 'spinAsset', 'turntable', 'priceMax', 'channel'].includes(key),
      ).length,
      0,
      'jobs.json 持久化文件中不应残留旧字段',
    );
    info(`原始 mock 图 SHA-256 保持不变：${mockBefore.slice(0, 16)}…`);

    info('Phase 1 加固新增断言 ' + addedAssertions + ' 项');
    process.stdout.write(`\n✅ 全部 ${assertionCount} 项断言通过（${stepCursor} 个测试阶段）\n`);
  } finally {
    if (app) {
      try {
        await app.close();
      } catch {
        // 忽略关闭异常
      }
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // 忽略清理异常
    }
  }
}

main().catch((error) => {
  process.stderr.write(`\n❌ 测试失败：${error?.stack || error}\n`);
  process.exit(1);
});
