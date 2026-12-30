#!/usr/bin/env node
/**
 * Flora CloudBase Phase B 独立 Cloud 进程全链路自检（USE_MOCK_DATA = false）
 *
 * 与 scripts/check-flows.cjs (Mock 进程) 物理分进程运行，使用 Phase A 真实云函数
 * （flora-catalog / flora-catalog-publish / flora-user）+ 内存 DAL + 模拟 wx.cloud / HTTPS / downloadFile 桩：
 * 1. 配置校验与 wx.cloud.init 单次初始化守卫；
 * 2. 24 真实花束 + 1,298 合成花束（1,286 植物 + 12 仿真隔离）静态快路径首屏（0 全详情、0 DB 读、0 重复下载）与全量分页逐 ID 对齐；
 * 3. 40903 快照切换清空重拉与对象 SHA-256 篡改拦截；
 * 4. 指针过期断网只读降级（自动停用正向养宠标签、养宠筛选、正向导出与私有写）；
 * 5. 无身份/异账号/篡改 owner/199+2 并发上限/幂等重放/60s 单次撤销/过期票据/头像 prepare-finish/名片仅取近 3 张；
 * 6. 媒体 URL 红线（拒 HTTP/外域/userinfo/query/fragment/错桶）与 Canvas 2D 统一加载器（并发<=2/禁 WebP/伪 JPG/临时文件被清重下/头像回退/关键图失败禁白图）；
 * 7. Cloud 模式隐私政策与个人主体合规零回流扫描。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { verifyCompiledCloudPack } from './build-cloud-pack.mjs';
import { checkMiniUi } from './check-mini-ui.cjs';

import {
  buildSimilarBouquetsIndex,
  buildSpeciesBouquetIndex,
  computeBouquetSeasonMask,
  matchScenePickerBouquets,
  queryAndRankBouquets,
  querySpeciesList,
  rankBouquetsForShelf,
} from '../workbench/shared/catalog-algo.mjs';
import { createRuntimeVerifyAdminCaller } from '../cloudfunctions/_shared/runtime/admin-auth.mjs';
import { createFloraDal } from '../cloudfunctions/_shared/dal/factory.mjs';
import { createMemoryObjectStore } from '../cloudfunctions/_shared/dal/memory.mjs';
import { canonicalJson, sha256Hex } from '../cloudfunctions/_shared/validation.mjs';
import { createCatalogHandler } from '../cloudfunctions/flora-catalog/handler.mjs';
import { createPublishHandler } from '../cloudfunctions/flora-catalog-publish/handler.mjs';
import { createUserHandler } from '../cloudfunctions/flora-user/handler.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(THIS_DIR, '..');
const SOURCE = path.join(ROOT, 'miniprogram');
const compiled = process.argv[2] === '--pack';
const MP_ROOT = compiled ? path.resolve(process.argv[3]) : SOURCE;
const extension = compiled ? 'js' : 'ts';

const require = createRequire(import.meta.url);
require.extensions['.ts'] = (mod, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  mod._compile(outputText, filename);
};
const REQUIRE_ASYNC_SHIM = "if(typeof require==='function'&&!require.async){require.async=(s)=>Promise.resolve().then(()=>{try{return require(s);}catch(e){if(s.endsWith('.js'))return require(s.slice(0,-3));throw e;}});}\n";
const origModuleCompile = Module.prototype._compile;
Module.prototype._compile = function compileWithRequireAsync(content, filename) {
  if (typeof filename === 'string' && filename.startsWith(MP_ROOT)) {
    const patched = content.startsWith('"use strict";')
      ? '"use strict";\n' + REQUIRE_ASYNC_SHIM + content.slice('"use strict";'.length)
      : REQUIRE_ASYNC_SHIM + content;
    return origModuleCompile.call(this, patched, filename);
  }
  return origModuleCompile.call(this, content, filename);
};

const ENV_ID = 'flora-cloud-test';
const APP_ID = 'wx4b648e2f9b410591';
const PUB_BUCKET = 'flora-public-bucket';
const PRIV_BUCKET = 'flora-private-bucket';
const MANIFEST_ORIGIN = 'https://catalog.flora-tcb.qcloud.la';
const MEDIA_ORIGIN = 'https://media.flora-tcb.qcloud.la';

// 模拟时钟与全局统计
let fakeNowMs = Date.parse('2026-12-27T08:00:00.000Z');
const clock = () => fakeNowMs;
const realDateNow = Date.now;
Date.now = () => fakeNowMs;

const store = new Map();
const tempFs = new Map(); // tempFilePath -> { bytes: Buffer, type: string, width: number, height: number }
const userFs = new Map(); // wxfile://usr/... -> utf8 string (异步目录索引文件缓存)
let wxIdentity = { OPENID: 'openid_user_a', APPID: APP_ID, ENV: ENV_ID, SOURCE: 'wx_client' };
let cloudInitCalls = [];
let forceOfflineHttp = false;
let tamperObjectKey = '';
let httpsDownloadFailKeys = new Set();
let maxConcurrentDownloadsSeen = 0;
let currentDownloadsInFlight = 0;
let downloadDelayMs = 0;
let forceCanvasDecodeErrorSrc = '';

const metrics = {
  staticRequests: 0,
  staticUrlHits: new Map(),
  catalogFnCalls: [],
  userFnCalls: [],
  detailObjectFetches: 0,
  httpsDownloads: 0,
  cloudDownloads: 0,
};

const dal = createFloraDal({ driver: 'memory', clock });
const objectStore = createMemoryObjectStore();
const publishHandler = createPublishHandler({
  verifyAdminCaller: createRuntimeVerifyAdminCaller({ env: { FLORA_PUBLISH_ALLOWED_PRINCIPALS: 'ops-ci' } }),
  catalogRepo: dal.catalogRepo,
  objectStore,
  envId: ENV_ID,
});
const catalogHandler = createCatalogHandler({
  catalogRepo: dal.catalogRepo,
  objectStore,
  cursorSecret: 'phase-b-test-cursor-secret',
  clock,
});
const userHandler = createUserHandler({
  allowCustomAvatar: true, reencodeAvatar: () => VALID_JPEG_BYTES, reviewAvatar: () => true,
  userRepo: dal.userRepo,
  objectStore,
  rateLimiter: null, // 避免 199 压测受单分钟 20 次限流阻塞，限流已在 Phase A 单独验证
  getWXContext: () => wxIdentity,
  expectedAppId: APP_ID,
  envId: ENV_ID,
  privateBucket: PRIV_BUCKET,
  clock,
});

// 真实 16x16 JPEG（含完整 SOI / APP0 / DQT / SOF0 / DHT / SOS / EOI，用于真字节校验与 Canvas 加载）
const VALID_JPEG_BYTES = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3aiiimB//2Q==',
  'base64',
);
const FAKE_WEBP_BYTES = Buffer.from('RIFF\x12\x00\x00\x00WEBPVP8 ', 'latin1');

let staticBootstrapJson = '';
let tempFileCounter = 0;

function makeTempPath(ext = 'jpg') {
  tempFileCounter += 1;
  return `wxfile://tmp/flora_dl_${tempFileCounter}.${ext}`;
}

function applySetDataPatch(target, changes) {
  for (const [key, value] of Object.entries(changes || {})) {
    const arrMatch = /^([a-zA-Z0-9_]+)\[(\d+)\]$/.exec(key);
    if (arrMatch) {
      const arrKey = arrMatch[1];
      const idx = Number(arrMatch[2]);
      if (!Array.isArray(target[arrKey])) target[arrKey] = [];
      target[arrKey][idx] = value;
    } else {
      target[key] = value;
    }
  }
}

let lastPageDef;
let appDef;
global.App = (def) => { appDef = def; };
global.Page = (def) => { lastPageDef = def; };
let lastComponent;
global.Component = def => { lastComponent = def; };
global.getCurrentPages = () => [{}, {}];

const appInstance = {
  globalData: { season: 'spring', cloudReady: false, cloudError: '' },
  setSeason(v) { this.globalData.season = v; },
};
global.getApp = () => appInstance;

global.wx = {
  getStorageInfoSync: () => ({ keys: [...store.keys()] }),
  getStorageSync: (k) => (store.has(k) ? structuredClone(store.get(k)) : ''),
  setStorageSync: (k, v) => { store.set(k, structuredClone(v)); },
  removeStorageSync: (k) => { store.delete(k); },
  showToast() {},
  pageScrollTo() {},
  navigateTo() {},
  redirectTo() {},
  reLaunch() {},
  navigateBack() {},
  previewImage() {},
  enableAlertBeforeUnload() {},
  disableAlertBeforeUnload() {},
  showModal: async () => ({ confirm: true, cancel: false }),
  saveImageToPhotosAlbum: async () => ({}),
  showShareImageMenu: ({ success }) => success?.(),
  openSetting: async () => ({ authSetting: { 'scope.writePhotosAlbum': true } }),
  getSetting: async () => ({ authSetting: { 'scope.writePhotosAlbum': true } }),
  env: { USER_DATA_PATH: 'wxfile://usr' },
  getFileSystemManager: () => ({
    accessSync(filePath) {
      if (!tempFs.has(filePath) && filePath !== 'memory.png') throw new Error('ENOENT');
    },
    getFileInfo({ filePath, success, fail }) {
      const entry = tempFs.get(filePath);
      if (!entry) { fail?.({ errMsg: 'file not found' }); return; }
      success?.({ size: entry.bytes.length });
    },
    mkdir({ success }) {
      setImmediate(() => success?.());
    },
    readFile({ filePath, success, fail }) {
      setImmediate(() => {
        if (userFs.has(filePath)) success?.({ data: userFs.get(filePath) });
        else fail?.({ errMsg: 'ENOENT' });
      });
    },
    writeFile({ filePath, data, success }) {
      userFs.set(filePath, String(data));
      setImmediate(() => success?.());
    },
    readdir({ dirPath, success }) {
      const prefix = dirPath.replace(/\/+$/, '') + '/';
      const files = [...userFs.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length));
      setImmediate(() => success?.({ files }));
    },
    unlink({ filePath, success }) {
      userFs.delete(filePath);
      setImmediate(() => success?.());
    },
  }),
  request({ url, success, fail }) {
    metrics.staticRequests += 1;
    metrics.staticUrlHits.set(url, (metrics.staticUrlHits.get(url) || 0) + 1);
    if (forceOfflineHttp) {
      setImmediate(() => fail?.({ errMsg: 'request:fail offline' }));
      return;
    }
    if (url === `${MANIFEST_ORIGIN}/catalog/bootstrap.json`) {
      if (!staticBootstrapJson) {
        setImmediate(() => success?.({ statusCode: 404, data: '' }));
        return;
      }
      setImmediate(() => success?.({ statusCode: 200, data: staticBootstrapJson }));
      return;
    }
    if (url.startsWith(`${MANIFEST_ORIGIN}/objects/`)) {
      const key = url.slice(`${MANIFEST_ORIGIN}/`.length);
      if (key.endsWith('.json') && !key.includes('index')) {
        // 检查是否为详情对象
      }
      objectStore.getPublic(key).then((entry) => {
        if (!entry) {
          success?.({ statusCode: 404, data: '' });
          return;
        }
        let body = entry.bytes.toString('utf8');
        if (tamperObjectKey && key === tamperObjectKey) {
          body = body + ' ';
        }
        if (entry.contentType === 'application/json' && body.includes('"recipeSummary"')) {
          metrics.detailObjectFetches += 1;
        }
        success?.({ statusCode: 200, data: body });
      });
      return;
    }
    setImmediate(() => fail?.({ errMsg: 'request:fail disallowed host' }));
  },
  downloadFile({ url, success, fail }) {
    metrics.httpsDownloads += 1;
    currentDownloadsInFlight += 1;
    maxConcurrentDownloadsSeen = Math.max(maxConcurrentDownloadsSeen, currentDownloadsInFlight);
    const finish = () => {
      currentDownloadsInFlight -= 1;
      if (forceOfflineHttp || !url.startsWith(`${MEDIA_ORIGIN}/objects/`)) {
        fail?.({ errMsg: 'downloadFile:fail' });
        return;
      }
      const key = url.slice(`${MEDIA_ORIGIN}/`.length);
      if (httpsDownloadFailKeys.has(key)) {
        fail?.({ errMsg: 'downloadFile:fail simulated' });
        return;
      }
      objectStore.getPublic(key).then((entry) => {
        if (!entry) {
          success?.({ statusCode: 404, tempFilePath: '' });
          return;
        }
        const tempFilePath = makeTempPath(key.endsWith('.webp') ? 'webp' : 'jpg');
        const isWebpBytes = entry.bytes.slice(0, 4).toString('latin1') === 'RIFF';
        tempFs.set(tempFilePath, {
          bytes: entry.bytes,
          type: isWebpBytes ? 'webp' : 'jpeg',
          width: entry.bytes.length < 10 ? 0 : 1080,
          height: entry.bytes.length < 10 ? 0 : 1080,
        });
        success?.({ statusCode: 200, tempFilePath });
      });
    };
    if (downloadDelayMs > 0) setTimeout(finish, downloadDelayMs);
    else setImmediate(finish);
  },
  getImageInfo({ src, success, fail }) {
    if (src.startsWith('/assets/') || src === 'memory.png') {
      success?.({ path: src, width: 375, height: 660, type: src.endsWith('.png') ? 'png' : 'jpeg' });
      return;
    }
    const entry = tempFs.get(src);
    if (!entry) {
      fail?.({ errMsg: 'getImageInfo:fail missing' });
      return;
    }
    success?.({ path: src, width: entry.width, height: entry.height, type: entry.type });
  },
  canvasToTempFilePath({ success }) {
    success?.({ tempFilePath: 'memory.png' });
  },
  cloud: {
    init(opts) {
      cloudInitCalls.push(opts);
    },
    callFunction({ name, data, success, fail }) {
      if (forceOfflineHttp) {
        setImmediate(() => fail?.({ errMsg: 'cloud.callFunction:fail offline' }));
        return;
      }
      if (name === 'flora-catalog') {
        metrics.catalogFnCalls.push(data.op);
        catalogHandler(data).then((result) => success?.({ result })).catch(fail);
        return;
      }
      if (name === 'flora-user') {
        metrics.userFnCalls.push(data.op);
        userHandler(data).then((result) => success?.({ result })).catch(fail);
        return;
      }
      setImmediate(() => fail?.({ errMsg: `unknown function ${name}` }));
    },
    downloadFile({ fileID, success, fail }) {
      metrics.cloudDownloads += 1;
      if (forceOfflineHttp) {
        setImmediate(() => fail?.({ errMsg: 'cloud.downloadFile:fail offline' }));
        return;
      }
      const priv = objectStore.getPrivateObject ? objectStore.getPrivateObject(fileID) : Promise.resolve(null);
      priv.then(async (pEntry) => {
        if (pEntry) {
          const tempFilePath = makeTempPath('jpg');
          tempFs.set(tempFilePath, { bytes: pEntry.bytes, type: 'jpeg', width: pEntry.width || 512, height: pEntry.height || 512 });
          success?.({ tempFilePath, statusCode: 200 });
          return;
        }
        const m = /^cloud:\/\/[^/]+\/(objects\/.+)$/.exec(fileID);
        const pubEntry = m ? await objectStore.getPublic(m[1]) : null;
        if (pubEntry) {
          const tempFilePath = makeTempPath('jpg');
          const isWebpBytes = pubEntry.bytes.slice(0, 4).toString('latin1') === 'RIFF';
          tempFs.set(tempFilePath, { bytes: pubEntry.bytes, type: isWebpBytes ? 'webp' : 'jpeg', width: 1080, height: 1080 });
          success?.({ tempFilePath, statusCode: 200 });
          return;
        }
        fail?.({ errMsg: 'cloud.downloadFile:fail not found' });
      });
    },
    uploadFile({ cloudPath, filePath, success, fail }) {
      const entry = tempFs.get(filePath);
      if (!entry) {
        fail?.({ errMsg: 'uploadFile:fail missing local file' });
        return;
      }
      const fileID = `cloud://${ENV_ID}.${PRIV_BUCKET}/${cloudPath}`;
      objectStore.putPrivateObject(fileID, entry.bytes, {
        owner: wxIdentity.OPENID,
        contentType: 'image/jpeg',
        width: entry.width,
        height: entry.height,
      }).then(() => success?.({ fileID, statusCode: 200 })).catch(fail);
    },
  },
};

const load = (rel) => require(path.join(rel.startsWith('mock/') ? SOURCE : MP_ROOT, rel));

function loadComponent(name, props = {}) {
  const rel = name.includes('/') ? name : path.join('components', name);
  const full = require.resolve(path.join(MP_ROOT, rel, 'index.' + extension));
  delete require.cache[full];
  require(full);
  const propValues = {};
  for (const [k, spec] of Object.entries(lastComponent.properties || {})) {
    if (k in props) propValues[k] = props[k];
    else if (spec && typeof spec === 'object' && 'value' in spec) propValues[k] = structuredClone(spec.value);
    else propValues[k] = spec === Boolean ? false : spec === Number ? 0 : '';
  }
  return {
    ...lastComponent.methods,
    properties: propValues,
    data: { ...structuredClone(lastComponent.data), ...propValues },
    triggerEvent() {},
    createSelectorQuery() {
      return { select() { return this; }, scrollOffset() { return { exec() {} }; } };
    },
    setData(changes, done) { applySetDataPatch(this.data, changes); done?.(); },
    attach() { lastComponent.lifetimes?.attached?.call(this); return this; },
    detach() { lastComponent.lifetimes?.detached?.call(this); },
  };
}

function loadPage(rel) {
  const full = require.resolve(path.join(MP_ROOT, rel.includes('/') ? rel : `pkg-tiaohua/pages/${rel}`, 'index.' + extension));
  delete require.cache[full];
  require(full);
  return {
    ...lastPageDef,
    setData(changes, done) {
      applySetDataPatch(this.data, changes);
      done?.();
    },
  };
}

function makeJsonObj(data) {
  const text = canonicalJson(data);
  const bytes = Buffer.from(text, 'utf8');
  const sha256 = sha256Hex(bytes);
  return { key: `objects/${sha256}.json`, sha256, bytes, contentType: 'application/json' };
}

function makeMediaObj(buf, ext) {
  const sha256 = sha256Hex(buf);
  return {
    key: `objects/${sha256}.${ext}`,
    sha256,
    bytes: buf,
    contentType: ext === 'webp' ? 'image/webp' : 'image/jpeg',
  };
}

/**
 * 构造一份符合 Phase A 完整契约并经由 flora-catalog-publish CAS 提交的公开目录发布版
 */
async function publishRelease({ bouquets, species, sceneConfig, expectedEpoch }) {
  const objects = new Map();
  const speciesById = new Map(species.map((s) => [s.id, s]));
  const plantBouquets = bouquets.filter((b) => b.materialType !== 'artificial');
  const speciesBouquetIndex = buildSpeciesBouquetIndex(plantBouquets);

  const speciesSummaries = [];
  const speciesMembers = [];
  for (const sp of species) {
    const thumbObj = makeMediaObj(Buffer.concat([FAKE_WEBP_BYTES, Buffer.from(sp.id)]), 'webp');
    const jpgObj = makeMediaObj(Buffer.concat([VALID_JPEG_BYTES, Buffer.from(sp.id)]), 'jpg');
    objects.set(thumbObj.key, thumbObj);
    objects.set(jpgObj.key, jpgObj);

    const genus = (sp.latin.split(' · ')[0].trim().split(/\s+/)[0] || '');
    const detail = {
      id: sp.id,
      category: sp.category,
      name: sp.name,
      latin: sp.latin,
      vibe: sp.vibe,
      shortMeta: sp.shortMeta || '',
      meaningShort: sp.meaningShort,
      thumbImageKey: thumbObj.key,
      imageKey: jpgObj.key,
      orb: sp.orb,
      season: sp.season,
      peakMonths: sp.peakMonths,
      longLasting: Boolean(sp.longLasting),
      vaseLife: sp.vaseLife,
      careDifficulty: sp.careDifficulty,
      scent: sp.scent,
      petSafe: sp.petSafe,
      petLabel: sp.petLabel,
      tags: sp.tags,
      genus,
      bouquetCount: speciesBouquetIndex.counts[sp.id] || 0,
      meaning: sp.meaning,
      story: sp.story,
      zodiac: sp.zodiac || '',
      birthMonth: sp.birthMonth || '',
      giftFor: sp.giftFor || [],
      careSteps: sp.careSteps || [],
      buyingTips: sp.buyingTips || [],
      rescueTips: sp.rescueTips || [],
      vaseStyling: sp.vaseStyling || '',
      alternatives: sp.alternatives || [],
      relatedBouquetIds: speciesBouquetIndex.speciesToBouquetIds[sp.id] || [],
    };
    const detailObj = makeJsonObj(detail);
    objects.set(detailObj.key, detailObj);
    speciesSummaries.push({
      id: detail.id,
      category: detail.category,
      name: detail.name,
      latin: detail.latin,
      vibe: detail.vibe,
      shortMeta: detail.shortMeta,
      meaningShort: detail.meaningShort,
      thumbImageKey: detail.thumbImageKey,
      imageKey: detail.imageKey,
      orb: detail.orb,
      season: detail.season,
      peakMonths: detail.peakMonths,
      longLasting: detail.longLasting,
      vaseLife: detail.vaseLife,
      careDifficulty: detail.careDifficulty,
      scent: detail.scent,
      petSafe: detail.petSafe,
      petLabel: detail.petLabel,
      tags: detail.tags,
      genus: detail.genus,
      bouquetCount: detail.bouquetCount,
      detailKey: detailObj.key,
    });
    speciesMembers.push({ id: detail.id, detailKey: detailObj.key, petSafe: detail.petSafe });
  }
  const speciesPublicById = new Map(speciesSummaries.map((s) => [s.id, s]));

  const bouquetSummaries = [];
  const bouquetMembers = [];
  for (const b of plantBouquets) {
    const thumbObj = makeMediaObj(Buffer.concat([FAKE_WEBP_BYTES, Buffer.from(b.id)]), 'webp');
    const jpgObj = makeMediaObj(Buffer.concat([VALID_JPEG_BYTES, Buffer.from(b.id)]), 'jpg');
    objects.set(thumbObj.key, thumbObj);
    objects.set(jpgObj.key, jpgObj);

    const stems = (b.stems || []).map((st) => {
      const spPub = st.speciesId ? speciesPublicById.get(st.speciesId) : null;
      return {
        id: st.id,
        speciesId: st.speciesId || '',
        stepIndex: st.stepIndex,
        role: st.role,
        roleLabel: st.roleLabel,
        isMain: st.isMain,
        name: st.name,
        latin: st.latin,
        thumbImageKey: spPub?.thumbImageKey || thumbObj.key,
        imageKey: spPub?.imageKey || jpgObj.key,
        orb: st.orb,
        season: st.season,
        vaseLife: st.vaseLife,
        careDifficulty: st.careDifficulty || '',
        scent: st.scent,
        petSafe: st.petSafe,
        petLabel: st.petLabel || '',
        meaning: st.meaning,
        altText: st.altText || '',
        alternatives: st.alternatives || [],
        careSteps: st.careSteps || [],
        relatedBouquetIds: st.speciesId ? (speciesBouquetIndex.speciesToBouquetIds[st.speciesId] || []) : [],
      };
    });

    const summaryCore = {
      id: b.id,
      shortName: b.shortName,
      name: b.name,
      stemsSummary: b.stemsSummary,
      thumbImageKey: thumbObj.key,
      coverImageKey: jpgObj.key,
      form: b.form,
      materialType: b.materialType || 'fresh',
      speciesIds: b.speciesIds,
      mainSpeciesIds: stems.filter((s) => s.role === 'main' && s.speciesId).map((s) => s.speciesId),
      subFilters: b.subFilters,
      orb: b.orb,
      toneLabel: b.toneLabel,
      badgeText: b.badgeText,
      badgeTone: b.badgeTone,
      dailyLight: Boolean(b.dailyLight),
      petSafe: Boolean(b.petSafe),
      seasonMask: computeBouquetSeasonMask(b, speciesById),
      clusterKey: b.clusterKey || `${b.form}::${b.speciesIds[0] || ''}`,
      wrappingPalette: b.wrappingPalette || '',
      wrappingStyle: b.wrappingStyle || '',
      shelfTier: b.shelfTier || 'primary',
    };
    const detail = {
      ...summaryCore,
      sizeSpec: b.sizeSpec,
      vaseLife: b.vaseLife,
      recipeSummary: b.recipeSummary,
      defaultGreeting: '历史快照字段',
      stems,
    };
    const detailObj = makeJsonObj(detail);
    objects.set(detailObj.key, detailObj);
    bouquetSummaries.push({ ...summaryCore, detailKey: detailObj.key });
    bouquetMembers.push({
      id: b.id,
      detailKey: detailObj.key,
      materialType: summaryCore.materialType,
      petSafe: summaryCore.petSafe,
    });
  }

  const ranked = rankBouquetsForShelf(bouquetSummaries, { strictClusterCap: true });
  const shelfPages = [];
  for (let offset = 0; offset < ranked.length; offset += 12) {
    const pageObj = makeJsonObj({
      schemaVersion: 1,
      algorithmVersion: 1,
      offset,
      limit: 12,
      total: ranked.length,
      items: ranked.slice(offset, offset + 12),
    });
    objects.set(pageObj.key, pageObj);
    shelfPages.push({ offset, key: pageObj.key, sha256: pageObj.sha256, bytes: pageObj.bytes.length });
  }

  const bIdxObj = makeJsonObj({ schemaVersion: 1, items: bouquetSummaries });
  const sIdxObj = makeJsonObj({ schemaVersion: 1, items: speciesSummaries });
  const simObj = makeJsonObj(buildSimilarBouquetsIndex(bouquetSummaries, 12));
  const spBqObj = makeJsonObj(speciesBouquetIndex);
  const sceneObj = makeJsonObj(sceneConfig);
  for (const o of [bIdxObj, sIdxObj, simObj, spBqObj, sceneObj]) objects.set(o.key, o);

  const manifest = {
    schemaVersion: 1,
    algorithmVersion: 1,
    petDigest: sha256Hex('pet-db-test'),
    counts: { species: speciesSummaries.length, bouquets: bouquetSummaries.length },
    firstKey: shelfPages[0].key,
    firstSha256: shelfPages[0].sha256,
    shelfPages,
    indexes: {
      bouquetsKey: bIdxObj.key,
      bouquetsSha256: bIdxObj.sha256,
      speciesKey: sIdxObj.key,
      speciesSha256: sIdxObj.sha256,
      similarKey: simObj.key,
      similarSha256: simObj.sha256,
      speciesBouquetKey: spBqObj.key,
      speciesBouquetSha256: spBqObj.sha256,
      sceneConfigKey: sceneObj.key,
      sceneConfigSha256: sceneObj.sha256,
    },
  };
  const manifestObj = makeJsonObj(manifest);
  objects.set(manifestObj.key, manifestObj);
  const version = manifestObj.sha256;
  const approvalDigest = sha256Hex(`approval:${version}`);
  const objectMetaList = [...objects.values()].map((o) => ({
    key: o.key,
    sha256: o.sha256,
    bytes: o.bytes.length,
    contentType: o.contentType,
  }));

  const adminCtx = { iamAuth: { verifiedByPlatform: true, channel: 'tcb-iam-admin', principal: 'ops-ci' } };
  const planRes = await publishHandler({
    apiVersion: 1,
    op: 'catalog.admin.plan',
    expectedEpoch,
    input: {
      env: ENV_ID,
      version,
      manifestKey: manifestObj.key,
      firstKey: shelfPages[0].key,
      petDigest: manifest.petDigest,
      approvalDigest,
      speciesN: speciesSummaries.length,
      bouquetN: bouquetSummaries.length,
      minSchema: 1,
      objects: objectMetaList,
      members: { bouquets: bouquetMembers, species: speciesMembers },
    },
  }, adminCtx);
  assert.equal(planRes.code, 0, 'publish plan failed: ' + planRes.message);

  const common = { env: ENV_ID, version, expectedEpoch, planDigest: planRes.data.planDigest };
  for (let offset = planRes.data.promoteOffset; offset < objects.size;) {
    const input = { ...common, offset };
    const probe = await publishHandler({ apiVersion: 1, op: 'catalog.admin.probe', input }, adminCtx);
    assert.equal(probe.code, 0);
    for (const miss of probe.data.missingObjects) {
      const obj = objects.get(miss.key);
      await objectStore.putStaging(obj.key, obj.bytes, { contentType: obj.contentType });
    }
    const promoted = await publishHandler({ apiVersion: 1, op: 'catalog.admin.promote', input }, adminCtx);
    assert.equal(promoted.code, 0);
    assert.ok(promoted.data.nextOffset > offset);
    offset = promoted.data.nextOffset;
  }

  const sealRes = await publishHandler({
    apiVersion: 1,
    op: 'catalog.admin.seal',
    input: { env: ENV_ID, version, objects: objectMetaList },
  }, adminCtx);
  assert.equal(sealRes.code, 0, 'publish seal failed: ' + sealRes.message);

  const actRes = await publishHandler({
    apiVersion: 1,
    op: 'catalog.admin.activate',
    expectedEpoch,
    input: { env: ENV_ID, version, approvalDigest },
  }, adminCtx);
  assert.equal(actRes.code, 0, 'publish activate failed: ' + actRes.message);

  // 同步生成静态 bootstrap.json 副本
  const bootRes = await catalogHandler({ apiVersion: 1, op: 'catalog.bootstrap', input: {} });
  assert.equal(bootRes.code, 0);
  staticBootstrapJson = JSON.stringify(bootRes.data);

  return {
    version,
    epoch: actRes.data.epoch,
    manifest,
    bouquetSummaries,
    speciesSummaries,
    firstKey: shelfPages[0].key,
  };
}

// 加载基线样本用于构造测试发布包（仅在测试构造器内读取，小程序 Cloud 运行时零 Mock 依赖）
const { MOCK_BOUQUETS } = load('mock/bouquets');
const { MOCK_SPECIES } = load('mock/species');
const { RECIPIENT_AFFINITY, VIBE_AFFINITY, DEFAULT_PICKER_ORDER } = load('mock/scene-picker');

// 切换小程序 FEATURES 为 Cloud 模式并加载业务模块
const { FEATURES, validateCloudBaseConfig } = load('config/features');
if (compiled) assert.equal(FEATURES.USE_MOCK_DATA, false);
else FEATURES.USE_MOCK_DATA = false;
FEATURES.MOCK_LATENCY_MS = 0;

const appMod = load('app.' + extension);
const requestMod = load('services/request');
const catalogClient = load('services/catalog-client');
const bouquetSvc = load('services/bouquet');
const speciesSvc = load('services/species');
const sceneSvc = load('pkg-tiaohua/services/scene-picker');
const collectionSvc = load('pkg-tiaohua/services/collection');
const userSvc = load('services/user');
const mediaMod = load('config/media');
const canvasImgMod = load('utils/canvas-image');
const recipeCanvasMod = load('pkg-tiaohua/utils/recipe-canvas');
const namecardCanvasMod = load('pkg-wode/utils/namecard-canvas');

function configureValidCloud() {
  FEATURES.CLOUDBASE_ENV_ID = ENV_ID;
  FEATURES.CLOUDBASE_MANIFEST_ORIGIN = MANIFEST_ORIGIN;
  FEATURES.CLOUDBASE_MEDIA_ORIGIN = MEDIA_ORIGIN;
  FEATURES.CLOUDBASE_ALLOWED_BUCKETS = [PUB_BUCKET, PRIV_BUCKET];
  FEATURES.CLOUDBASE_BOOTSTRAP_PATH = '/catalog/bootstrap.json';
  FEATURES.CLOUDBASE_STATIC_FAST_PATH = true;
}

function makeFakeCanvas() {
  const draws = [];
  const gradientStops = [];
  let clipCount = 0;
  let arcToCount = 0;
  let dashCount = 0;
  const ctx = {
    font: '12px sans-serif',
    fillStyle: '#FFFFFF',
    strokeStyle: '#000000',
    lineWidth: 1,
    textAlign: 'left',
    textBaseline: 'top',
    globalAlpha: 1,
    measureText: (t) => ({ width: Array.from(String(t)).length * 8 }),
    fillText(text, x, y) { draws.push({ text, x, y, fillStyle: this.fillStyle }); },
    drawImage() {},
    createLinearGradient: () => ({ addColorStop(offset, color) { gradientStops.push({ offset, color }); } }),
    scale() {}, save() {}, restore() {}, arc() {}, moveTo() {},
    beginPath() {}, closePath() {}, fill() {}, fillRect() {}, stroke() {},
    arcTo() { arcToCount += 1; },
    clip() { clipCount += 1; },
    setLineDash() { dashCount += 1; },
  };
  const createdSrcs = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ctx,
    createImage() {
      let boundOnload = null;
      let boundOnerror = null;
      const img = {
        width: 480,
        height: 480,
        set onload(fn) { boundOnload = fn; },
        get onload() { return boundOnload; },
        set onerror(fn) { boundOnerror = fn; },
        get onerror() { return boundOnerror; },
        set src(val) {
          // 断言：严禁未绑 onload/onerror 就设 src，且严禁传入 https:// 或 cloud:// 或 .webp
          assert.ok(typeof boundOnload === 'function' && typeof boundOnerror === 'function',
            '必须先绑定 onload/onerror 再赋值 image.src');
          assert.ok(!/^(?:https?:|cloud:)\/\//i.test(val), '严禁向 Canvas 2D 直接喂远端或 cloud:// URL: ' + val);
          assert.ok(!/\.webp(?:$|[?#])/i.test(val), '严禁向 Canvas 2D 喂 WebP: ' + val);
          createdSrcs.push(val);
          setImmediate(() => {
            if (forceCanvasDecodeErrorSrc && val === forceCanvasDecodeErrorSrc) {
              boundOnerror?.(new Error('decode failed'));
            } else {
              boundOnload?.();
            }
          });
        },
      };
      return img;
    },
  };
  return {
    canvas,
    createdSrcs,
    draws,
    gradientStops,
    stats: () => ({ clipCount, arcToCount, dashCount }),
  };
}

async function testConfigAndSingleInit() {
  // 缺配置必须返回可恢复错误态，严禁调用 wx.cloud.init
  FEATURES.CLOUDBASE_ENV_ID = '';
  FEATURES.CLOUDBASE_MANIFEST_ORIGIN = 'https://api.flora.example.com';
  FEATURES.CLOUDBASE_MEDIA_ORIGIN = 'http://insecure.example.com';
  FEATURES.CLOUDBASE_ALLOWED_BUCKETS = [];
  assert.equal(validateCloudBaseConfig(FEATURES).ok, false);
  const badInit = appMod.ensureCloudInit();
  assert.equal(badInit.ok, false);
  assert.equal(cloudInitCalls.length, 0, '缺配置严禁调用 wx.cloud.init');
  await assert.rejects(
    requestMod.callFlora('flora-catalog', 'catalog.bootstrap', {}),
    (err) => err.code === requestMod.ERROR_CODES.CONFIG_UNVERIFIED,
  );

  // 合法配置仅初始化一次
  configureValidCloud();
  assert.equal(validateCloudBaseConfig(FEATURES).ok, true);
  assert.equal(appMod.ensureCloudInit().ok, true);
  assert.equal(appMod.ensureCloudInit().ok, true);
  assert.equal(cloudInitCalls.length, 1, 'wx.cloud.init 仅允许调用一次');
  assert.deepEqual(cloudInitCalls[0], { env: ENV_ID, traceUser: false });
}

async function test24And1298PaginationAndParity() {
  // 1) 发布 24 真实花束 + 63 单花，验证静态快路径首屏 0 详情、0 DB 读、单飞去重与全量算法对齐
  const rel24 = await publishRelease({
    bouquets: MOCK_BOUQUETS,
    species: MOCK_SPECIES,
    sceneConfig: { recipientAffinity: RECIPIENT_AFFINITY, vibeAffinity: VIBE_AFFINITY, defaultOrder: DEFAULT_PICKER_ORDER },
    expectedEpoch: 0,
  });

  metrics.catalogFnCalls.length = 0;
  metrics.userFnCalls.length = 0;
  metrics.detailObjectFetches = 0;
  metrics.staticUrlHits.clear();

  // 并发调用 3 次首屏分页，验证 single-flight 仅拉一次 bootstrap 与 firstKey
  const [p1a, p1b, p1c] = await Promise.all([
    bouquetSvc.listBouquetPage({}, null, 12),
    bouquetSvc.listBouquetPage({}, null, 12),
    bouquetSvc.listBouquetPage({}, null, 12),
  ]);
  assert.equal(p1a.items.length, 12);
  assert.equal(p1a.total, 24);
  assert.deepEqual(p1a.items.map((x) => x.id), p1b.items.map((x) => x.id));
  assert.deepEqual(p1a.items.map((x) => x.id), p1c.items.map((x) => x.id));
  assert.equal(metrics.detailObjectFetches, 0, '首屏绝不读全库详情');
  assert.equal(metrics.catalogFnCalls.length, 0, '静态快路径首屏目录数据库/云函数读取为 0');
  assert.equal(metrics.userFnCalls.length, 0, '游客浏览首屏不调用 flora-user');
  const firstKeyUrl = `${MANIFEST_ORIGIN}/${rel24.firstKey}`;
  assert.equal(metrics.staticUrlHits.get(firstKeyUrl), 1, '同一资源并发只下载一次');

  // 挑花页面首屏 + 触底追加：24 束无重漏，且缩略图走 webp、回退走 jpg
  const home = loadComponent('tab-tiaohua');
  await home.activate();
  assert.equal(home.data.bouquets.length, 12);
  assert.ok(home.data.bouquets[0].coverUrl.endsWith('.webp'), '云端列表卡优先使用 WebP 缩略图');
  assert.ok(home.data.bouquets[0].fallbackCoverUrl.endsWith('.jpg'), '云端列表卡保留 JPG 降级图');
  await home.onReachBottom();
  assert.equal(home.data.bouquets.length, 24);
  const expected24 = queryAndRankBouquets(rel24.bouquetSummaries, {}, rel24.speciesSummaries).map((b) => b.id);
  assert.deepEqual(home.data.bouquets.slice(0, 12).map((b) => b.id), expected24.slice(0, 12), '首屏 12 束直出 firstKey 与共享算法对齐');
  assert.deepEqual(new Set(home.data.bouquets.map((b) => b.id)), new Set(expected24), '24 束推荐续排拼接 0 重复、0 漏束');
  const detP2 = await bouquetSvc.listBouquetPage({}, p1a.nextCursor, 12);
  assert.deepEqual([...p1a.items, ...detP2.items].map((b) => b.id), expected24, '确定性 listBouquetPage 24 束分页拼接与共享算法 100% 逐 ID 对齐');

  appInstance.globalData.season = 'summer';
  await home.activate();
  assert.equal(home.data.bouquets.length, 12);
  await home.onReachBottom();
  assert.equal(home.data.bouquets.length, 24, '换季不沿用旧分页游标');
  home.deactivate();
  appInstance.globalData.season = 'spring';

  // 相似花束、单花计数、同属轻索引、场景快选（无 aiReason）全部零全库详情读取
  const sim = await bouquetSvc.listSimilarBouquets(rel24.bouquetSummaries[0].id, 4);
  assert.equal(sim.length, 4);
  assert.ok(!sim.some((x) => x.id === rel24.bouquetSummaries[0].id));
  const similarIds = buildSimilarBouquetsIndex(rel24.bouquetSummaries, 4);
  for (const { id } of rel24.bouquetSummaries) {
    const remote = await catalogHandler({ apiVersion: 1, op: 'catalog.similar',
      input: { version: rel24.version, bouquetId: id, limit: 4 } });
    assert.equal(remote.code, 0);
    assert.deepEqual(remote.data.items.map(b => b.id), similarIds[id]);
    assert.deepEqual(bouquetSvc.pickSimilarBouquets(id, rel24.bouquetSummaries).map(b => b.id), similarIds[id]);
    assert.deepEqual((await bouquetSvc.listSimilarBouquets(id)).map(b => b.id), similarIds[id]);
  }
  const roseCount = await bouquetSvc.countBouquetsBySpecies('rose');
  const roseExpectedCount = rel24.bouquetSummaries.filter((b) => b.speciesIds.includes('rose')).length;
  assert.equal(roseCount, roseExpectedCount);
  const siblings = await speciesSvc.listCultivarSiblingsBySpeciesId('rose');
  assert.equal(siblings.length, 13, '同属轻索引无需详情即命中 13 款玫瑰');
  const sceneRes = await sceneSvc.matchScenePickerBouquetsAsync({ recipient: 'mom', vibe: '', form: 'all', petSafeOnly: false }, 6);
  const picker = loadComponent('pkg-tiaohua/components/overlay-scene-picker');
  await picker.onTogglePetSafe();
  await picker.onRelaxFilters();
  assert.equal(picker.data.petSafeOnly, true, '仅有安全条件时也不可关闭');
  assert.ok(picker.data.recommendations.every(card =>
    rel24.bouquetSummaries.find(b => b.id === card.id)?.petSafe === true));
  const sharedScene = matchScenePickerBouquets(
    { recipient: 'mom', vibe: '', form: 'all', petSafeOnly: false },
    rel24.bouquetSummaries,
    rel24.speciesSummaries,
    { limit: 6, recipientAffinity: RECIPIENT_AFFINITY, vibeAffinity: VIBE_AFFINITY, defaultOrder: DEFAULT_PICKER_ORDER },
  );
  assert.deepEqual(Object.keys(sceneRes).sort(), ['hasMore', 'items', 'limit', 'offset', 'totalMatched']);
  assert.deepEqual(sceneRes, sharedScene, '旧对象参数及显式页长与共享算法完整对齐');
  const mild = { recipient: '', form: 'all', petSafeOnly: false };
  assert.deepEqual(await sceneSvc.matchScenePickerBouquetsAsync({ ...mild, vibe: 'mild' }),
    await sceneSvc.matchScenePickerBouquetsAsync({ ...mild, mildScentOnly: true }), '旧低香参数与新偏好完全等效');
  assert.ok(sceneRes.items.every((r) => r.matchReason && !/\bAI\b|人工智能/i.test(r.matchReason)), '场景快选理由使用审定规则且零 AI 话术');
  assert.equal(metrics.detailObjectFetches, 0, '列表/相似/计数/同属/场景快选全程 0 详情对象读取');

  // 相同快照走静态索引与云函数降级两条路径。破坏客户端收到的索引字节，
  // 服务端对象保持完好，断言确实切换到签名游标，并与预计算结果逐页逐项比对。
  const filters = [{ king: 'gift' }, { king: 'season', season: 'summer', sub: 'gentle' },
    { keyword: '玫瑰', petSafeOnly: true }, { form: 'bouquet' }];
  const scenes = [{ recipient: 'friend', shuffleSeed: 9, limit: 5, offset: 5 },
    { recipient: 'mom', colorFamily: 'pink', petSafeOnly: true, shuffleSeed: 2 },
    { vibe: 'mild', longLastingOnly: true, shuffleSeed: 7 }];
  for (const fallback of [false, true]) {
    catalogClient.invalidateCatalogVersion();
    store.clear();
    tamperObjectKey = fallback ? rel24.manifest.indexes.bouquetsKey : '';
    const start = metrics.catalogFnCalls.length;
    try {
      for (const query of filters) {
        const expected = queryAndRankBouquets(rel24.bouquetSummaries, query, rel24.speciesSummaries);
        let cursor = null;
        for (let offset = 0; offset === 0 || offset < expected.length; offset += 3) {
          const page = await bouquetSvc.listBouquetPage(query, cursor, 3);
          assert.equal(page.total, expected.length);
          assert.deepEqual(page.items.map(b => b.id), expected.slice(offset, offset + 3).map(b => b.id));
          cursor = page.nextCursor;
          assert.equal(Boolean(cursor), offset + 3 < expected.length);
          if (cursor) assert.equal(cursor.startsWith('loc:'), !fallback);
        }
      }
      for (const filter of scenes) {
        const query = { ...mild, ...filter };
        const expected = matchScenePickerBouquets(query, rel24.bouquetSummaries, rel24.speciesSummaries, {
          recipientAffinity: RECIPIENT_AFFINITY, vibeAffinity: VIBE_AFFINITY, defaultOrder: DEFAULT_PICKER_ORDER,
        });
        assert.deepEqual(await sceneSvc.matchScenePickerBouquetsAsync(query), expected);
      }
      const calls = metrics.catalogFnCalls.slice(start);
      assert.equal(calls.includes('catalog.page'), fallback);
      assert.equal(calls.includes('catalog.scene'), fallback);
    } finally {
      tamperObjectKey = '';
    }
  }

  // 2) 合成 1,298 束压测（1,286 植物 + 12 仿真隔离）全量分页无重漏 & 40903 换版重拉
  const syntheticBouquets = [];
  const forms = [
    'korean-bouquet', 'mini-bouquet', 'french-bouquet', 'hug-bucket',
    'gift-box', 'table-vase', 'hand-basket', 'creative-bouquet',
  ];
  // 同一快照混放六种旧形态、历史别名与新值，按下标独立核对八格，避免仅比较两端的同一映射。
  const legacyRows = [
    ['bouquet', 'organza-lace'], ['mini'], ['bouquet', 'french-minimal'], ['bucket'],
    ['box'], ['table'], ['basket'], ['bouquet', 'blindbox-wing'],
    ['lace-bouquet'], ['bag'], ['french-bouquet'], ['hug-bucket'],
    ['box-bucket'], ['table-vase'], ['hand-basket'], ['bouquet', 'acrylic-case'],
    ['bouquet', 'korean-matte'], ['mini-bouquet'], ['french-bouquet'], ['bucket'], ['cake'],
  ];
  const baseBq = MOCK_BOUQUETS[0];
  for (let i = 0; i < 1298; i += 1) {
    const isArt = i >= 1286;
    const spA = MOCK_SPECIES[i % MOCK_SPECIES.length];
    const spB = MOCK_SPECIES[(i + 7) % MOCK_SPECIES.length];
    const petSafe = !isArt && spA.petSafe && spB.petSafe;
    const [form, wrappingStyle = `sty-${i % 4}`] = legacyRows[i] || [forms[i % forms.length]];
    syntheticBouquets.push({
      ...baseBq,
      id: `synth-bq-${String(i + 1).padStart(4, '0')}`,
      shortName: `合成花束${i + 1}`,
      name: `合成标准化花束 ${i + 1}`,
      stemsSummary: `${spA.name} · ${spB.name}`,
      form,
      materialType: isArt ? 'artificial' : (i % 41 === 0 ? 'dried-preserved' : 'fresh'),
      speciesIds: isArt ? [] : [spA.id, spB.id],
      subFilters: i % 3 === 0 ? ['gift'] : ['gentle'],
      toneLabel: i % 2 === 0 ? '柔粉奶白' : '清透浅绿',
      badgeText: i % 5 === 0 ? '人气热推' : '当季精选',
      dailyLight: i % 4 === 0,
      petSafe: isArt || i % 41 === 0 ? false : petSafe,
      clusterKey: `${form}::${spA.id}`,
      wrappingPalette: `pal-${i % 9}`,
      wrappingStyle,
      shelfTier: i % 3 === 0 ? 'primary' : 'variant',
      stems: [],
    });
  }

  // 先在 V1 (24束) 下拿第 1 页游标，再激活 V2 (1,298束) 测试 40903 清空重拉！
  const v1Page1 = await bouquetSvc.listBouquetPage({}, null, 12);
  assert.ok(v1Page1.nextCursor);

  const rel1298 = await publishRelease({
    bouquets: syntheticBouquets,
    species: MOCK_SPECIES,
    sceneConfig: { recipientAffinity: {}, vibeAffinity: {}, defaultOrder: [] },
    expectedEpoch: rel24.epoch,
  });

  // 推进时间触发新版本发现，使用旧 V1 游标必须抛 40903 SNAPSHOT_STALE
  fakeNowMs += 65 * 1000;
  await assert.rejects(
    bouquetSvc.listBouquetPage({}, v1Page1.nextCursor, 12),
    (err) => err.code === requestMod.ERROR_CODES.SNAPSHOT_STALE,
    '跨版本游标必须抛出 40903 防止跨版拼接',
  );

  // 页面级 40903 自动清空并从 V2 第 1 页重拉
  const staleHome = loadComponent('tab-tiaohua');
  staleHome.resumeScroll();
  staleHome.data._catalogVersion = rel24.version;
  staleHome.data._nextCursor = v1Page1.nextCursor;
  staleHome.data.catalogReady = true;
  staleHome.data.bouquets = v1Page1.items.map((x) => ({ id: x.id }));
  await staleHome.onReachBottom();
  assert.equal(staleHome.data._catalogVersion, rel1298.version, '40903 后自动切至新版本');
  assert.equal(staleHome.data.bouquets.length, 12, '40903 后从新版本首页重拉 12 条，绝不混入旧版');
  assert.ok(staleHome.data.bouquets.every((b) => b.id.startsWith('synth-bq-')), '不含任何旧版本条目');

  const ids = syntheticBouquets.slice(0, legacyRows.length).map(b => b.id);
  const batch = await catalogHandler({ apiVersion: 1, op: 'catalog.batch',
    input: { version: rel1298.version, kind: 'bouquet', ids } });
  assert.equal(batch.code, 0);
  assert.deepEqual(batch.data.items.map(entry => entry.item.form), ids.map((_, i) => forms[i % forms.length]));
  const detail = await catalogHandler({ apiVersion: 1, op: 'catalog.detail',
    input: { version: rel1298.version, kind: 'bouquet', id: ids[0] } });
  assert.equal(detail.code, 0);
  assert.equal(detail.data.item.form, 'korean-bouquet');

  // 全量翻完 1,286 植物花束（108 页），验证 0 重复、0 遗漏、0 仿真、与共享算法 100% 一致
  metrics.detailObjectFetches = 0;
  const collectedIds = [];
  let cur = null;
  let pagesRead = 0;
  while (true) {
    const p = await bouquetSvc.listBouquetPage({}, cur, 12);
    pagesRead += 1;
    for (const item of p.items) {
      const expectedForm = forms[(Number(item.id.slice(-4)) - 1) % forms.length];
      assert.equal(item.form, expectedForm, item.id);
      assert.ok(item.clusterKey.startsWith(expectedForm + '::'), item.id);
      collectedIds.push(item.id);
    }
    if (!p.nextCursor) break;
    cur = p.nextCursor;
  }
  assert.equal(pagesRead, Math.ceil(1286 / 12));
  assert.equal(collectedIds.length, 1286);
  assert.equal(new Set(collectedIds).size, 1286, '1,286 束分页零重复零遗漏');
  assert.ok(!collectedIds.some((id) => Number(id.slice(-4)) > 1286), '12 束 artificial 必须彻底隔离');
  const expected1286 = queryAndRankBouquets(rel1298.bouquetSummaries, {}, rel1298.speciesSummaries).map((b) => b.id);
  assert.deepEqual(collectedIds, expected1286, '1,286 束全量分页与共享算法 100% 逐 ID 对齐');

  // 空亲和表下对比完整推荐结果，覆盖对象、花色、偏好、换序和非首页。
  for (const filter of [
    ...['lover', 'elder', 'friend', 'male', 'self'].map(recipient => ({ recipient })),
    ...['pink', 'cream', 'peach', 'crimson', 'cool', 'green'].map(colorFamily => ({ colorFamily })),
    { petSafeOnly: true, mildScentOnly: true }, { longLastingOnly: true },
    { recipient: 'male', offset: 12, limit: 17, shuffleSeed: 7 },
  ]) {
    const query = { recipient: '', form: 'all', petSafeOnly: false, ...filter };
    const expected = matchScenePickerBouquets(query, rel1298.bouquetSummaries, rel1298.speciesSummaries, {});
    if (query.recipient) assert.equal(expected.totalMatched, 1286);
    assert.deepEqual(await sceneSvc.matchScenePickerBouquetsAsync(query), expected, JSON.stringify(query));
  }

  // 1,286 束空 sceneConfig 下组件级端到端回归：首屏 12 束、续载破 6 束上限、对象/花色召回、换序与养宠锁死
  const cloudPicker = loadComponent('pkg-tiaohua/components/overlay-scene-picker', { overlayMode: true, overlayKey: 'picker-1286' });
  await cloudPicker.loadCatalog();
  assert.equal(cloudPicker.data.recommendations.length, 12);
  assert.equal(cloudPicker.data.hasMore, true);
  assert.equal(cloudPicker.data.totalMatched, 1286);
  await cloudPicker.onLoadMore();
  assert.equal(cloudPicker.data.recommendations.length, 24);
  await cloudPicker.onSelectRecipient({ currentTarget: { dataset: { key: 'male' } } });
  assert.equal(cloudPicker.data.totalMatched, 1286);
  assert.equal(cloudPicker.data.recommendations.length, 12);
  await cloudPicker.onSelectColor({ currentTarget: { dataset: { key: 'pink' } } });
  assert.ok(cloudPicker.data.totalMatched > 0 && cloudPicker.data.recommendations.length > 0);
  await cloudPicker.onTogglePetSafe();
  assert.ok(cloudPicker.data.recommendations.every((card) =>
    rel1298.bouquetSummaries.find((b) => b.id === card.id)?.petSafe === true));
  assert.equal(metrics.detailObjectFetches, 0, '1,286 束灵感挑花组件全流程保持 0 详情对象读取');

  // 1,286 束独立专题页 5 频道 + 触底续载 + 养宠 100% 校验 + 0 详情对象下载
  const { COLLECTION_CHANNELS } = load('config/catalog-constants');
  for (const ch of COLLECTION_CHANNELS) {
    const colComp = loadComponent('pkg-tiaohua/components/overlay-collection', {
      overlayMode: true,
      overlayKey: `col-1286-${ch.key}`,
      channel: ch.key,
    });
    colComp.initChannel(ch.key);
    await colComp.loadFirstPage();
    assert.equal(colComp.data.ready, true);
    assert.equal(colComp.data.loadFailed, false);
    assert.equal(colComp.data.degradedBlocked, false);
    if (colComp.data.hasMore) {
      const before = colComp.data.items.length;
      await colComp.onLoadMore();
      assert.ok(colComp.data.items.length > before, `1,286 束 ${ch.key} 触底续载正常`);
    }
    if (ch.key === 'pet') {
      assert.ok(colComp.data.items.length > 0);
      assert.ok(colComp.data.subTabs.length >= 2 && colComp.data.subTabs[0].key === 'all',
        '1,286 束养宠友好专题应返回动态非空轻筛项');
      for (const sub of colComp.data.subTabs.slice(1)) {
        const subPage = await collectionSvc.listCollectionBouquetPage({
          channel: 'pet', subTab: sub.key, season: appInstance.globalData.season, offset: 0, limit: 12,
        });
        assert.ok(subPage.totalMatched > 0, `1,286 束养宠友好轻筛项零空桶: ${sub.key}`);
      }
      assert.ok(colComp.data.items.every((card) => {
        const b = rel1298.bouquetSummaries.find((x) => x.id === card.id);
        return b && b.petSafe === true && b.materialType === 'fresh';
      }), '1,286 束养宠友好专题 100% 严格 petSafe 且隔离仿真');
    }
    if (ch.key !== 'season') {
      const pages = await Promise.all(colComp.data.subTabs.map(({ key }) =>
        collectionSvc.listCollectionBouquetPage({ channel: ch.key, subTab: key, limit: 2000 })));
      const [all, ...parts] = pages;
      const ids = parts.flatMap(part => part.items.map(b => b.id));
      assert.deepEqual(new Set(ids), new Set(all.items.map(b => b.id)), ch.key + ' 不漏分');
      if (ch.key === 'pet') {
        assert.equal(ids.length, all.totalMatched);
        assert.ok(all.items.every(b => b.petSafe === true && b.materialType === 'fresh'));
      }
    }
    const directPage = await collectionSvc.listCollectionBouquetPage({
      channel: ch.key,
      subTab: colComp.data.activeSubTab,
      season: appInstance.globalData.season,
      offset: 0,
      limit: 12,
    });
    assert.equal(directPage.totalMatched, colComp.data.totalMatched);
  }
  const shared = loadPage('pkg-tiaohua/pages/collection');
  shared.onLoad({ key: 'pet' });
  const standalone = loadComponent('pkg-tiaohua/components/overlay-collection', { overlayMode: false });
  standalone.triggerEvent = (name, detail) => {
    if (name === 'sharecover') shared.onShareCover({ detail });
  };
  standalone.initChannel(shared.data.channel);
  await standalone.loadFirstPage();
  const first = rel1298.bouquetSummaries.find(b => b.id === standalone.data.items[0].id);
  assert.ok(shared.onShareAppMessage().imageUrl);
  assert.equal(shared.onShareAppMessage().imageUrl, mediaMod.resolveMediaUrl(first.coverImageKey));
  assert.notEqual(shared.onShareAppMessage().imageUrl, mediaMod.resolveMediaUrl(first.thumbImageKey));
  assert.equal(metrics.detailObjectFetches, 0, '1,286 束 5 专题组件与服务全流程保持 0 详情对象下载');

  // 筛选分页一致性（新 8 形态 + 旧手捧/旧别名兼容 + 养宠 + 关键词）
  for (const q of [
    ...[...forms, 'bouquet', 'bucket', 'box', 'lace-bouquet', 'box-bucket'].map(form => ({ form })),
    { keyword: '抱抱桶' },
    { keyword: '手捧花' },
    { keyword: '花盒' },
    { king: 'pet' },
    { king: 'season', season: 'spring' },
    { keyword: '合成花束10' },
  ]) {
    const paged = [];
    let c = null;
    while (true) {
      const r = await bouquetSvc.listBouquetPage(q, c, 30);
      paged.push(...r.items.map((x) => x.id));
      if (!r.nextCursor) break;
      c = r.nextCursor;
    }
    const exp = queryAndRankBouquets(rel1298.bouquetSummaries, q, rel1298.speciesSummaries).map((b) => b.id);
    assert.deepEqual(paged, exp, '筛选分页逐 ID 一致: ' + JSON.stringify(q));
  }
  assert.equal(metrics.detailObjectFetches, 0, '1,298 束全分页与筛选全程 0 详情对象下载');

  // 校验 SHA-256 篡改拦截（解析前校验内容摘要：同时覆盖远端篡改与本地缓存篡改）
  catalogClient.invalidateCatalogVersion();
  store.clear();
  tamperObjectKey = rel1298.manifest.indexes.speciesKey;
  await assert.rejects(
    catalogClient.fetchVerifiedCatalogObject(rel1298.version, tamperObjectKey),
    (err) => err.code === requestMod.ERROR_CODES.SERVICE_UNAVAILABLE,
    '篡改的 JSON 对象必须在解析前被 SHA-256 拦截',
  );
  tamperObjectKey = '';

  // 1,286 束推荐流全翻验证（0 重复、0 漏束、0 仿真，切换 sessionId 首屏焕新）
  const rec1286Seen = new Set();
  let recCur = null;
  let recFirstS1 = [];
  for (let guard = 0; guard < 60; guard += 1) {
    const rp = await bouquetSvc.listRecommendedBouquetPage({}, recCur, 30, { sessionId: 801, preferFastFirstPage: false });
    if (guard === 0) recFirstS1 = rp.items.slice(0, 12).map((b) => b.id);
    for (const item of rp.items) {
      assert.notEqual(item.materialType, 'artificial', '1,286 推荐流严禁混入仿真花');
      assert.equal(rec1286Seen.has(item.id), false, `1,286 推荐流发现重复花束: ${item.id}`);
      rec1286Seen.add(item.id);
    }
    if (!rp.nextCursor) break;
    recCur = rp.nextCursor;
  }
  assert.equal(rec1286Seen.size, 1286, '1,286 束推荐流全翻必须 0 漏束');
  const recFirstS2 = (await bouquetSvc.listRecommendedBouquetPage({}, null, 12, { sessionId: 802, preferFastFirstPage: false })).items.map((b) => b.id);
  assert.notDeepEqual(recFirstS2, recFirstS1, '1,286 束推荐流切换 sessionId 首屏必须焕新');

  // 切回 24 束版本供后续用户与页面用例使用
  return publishRelease({
    bouquets: MOCK_BOUQUETS,
    species: MOCK_SPECIES,
    sceneConfig: { recipientAffinity: RECIPIENT_AFFINITY, vibeAffinity: VIBE_AFFINITY, defaultOrder: DEFAULT_PICKER_ORDER },
    expectedEpoch: rel1298.epoch,
  });
}

async function testDegradedMode(rel) {
  fakeNowMs += 70 * 1000; // 确保刷新到最新有效指针
  await catalogClient.bootstrapCatalog({ force: true });
  // 预热首屏与单花索引至本地缓存
  await bouquetSvc.listBouquetPage({}, null, 12);
  await speciesSvc.listSpeciesPage({}, null, 24);
  const firstPetSafe = rel.bouquetSummaries.find((b) => b.petSafe);
  assert.ok(firstPetSafe);
  const legacyDetail = await bouquetSvc.getBouquetById(firstPetSafe.id);
  assert.equal(legacyDetail.id, firstPetSafe.id);
  assert.ok(!('defaultGreeting' in legacyDetail), '历史字段不进入详情视图');

  // 推进时钟超出 60s TTL 并模拟断网
  fakeNowMs += 120 * 1000;
  forceOfflineHttp = true;
  try {
    const ptr = await catalogClient.bootstrapCatalog();
    assert.equal(ptr.version, rel.version, '过期断网应回退至最后已校验快照');
    assert.equal(catalogClient.isCatalogDegraded(), true, '必须进入只读降级态');

    // 1) 通用浏览仍可用
    const browsePage = await bouquetSvc.listBouquetPage({}, null, 12);
    assert.equal(browsePage.items.length, 12);

    // 2) 养宠筛选与私有写必须停用
    await assert.rejects(
      bouquetSvc.listBouquetPage({ king: 'pet' }, null, 12),
      (err) => err.code === requestMod.ERROR_CODES.SERVICE_UNAVAILABLE,
    );
    await assert.rejects(
      sceneSvc.matchScenePickerBouquetsAsync({ recipient: '', vibe: '', form: 'all', petSafeOnly: true }, 6),
      (err) => err.code === requestMod.ERROR_CODES.SERVICE_UNAVAILABLE,
    );
    await assert.rejects(
      userSvc.setBouquetSaved(firstPetSafe.id, true),
      (err) => err.code === requestMod.ERROR_CODES.SERVICE_UNAVAILABLE,
    );

    // 3) 详情页与养宠专题页自动屏蔽正向养宠安全标签与列表
    const detail = loadComponent('pkg-tiaohua/components/overlay-bouquet-detail');
    await detail.loadBouquet(firstPetSafe.id);
    assert.notEqual(detail.data.pet?.tone, 'success', '降级待更新态严禁显示绿色猫狗友好标签');
    detail.detach();

    for (const subTab of [undefined, ...collectionSvc.COLLECTION_SUB_TABS.pet.map(t => t.key)]) {
      await assert.rejects(
        collectionSvc.listCollectionBouquetPage({ channel: 'pet', subTab, offset: 0, limit: 12 }),
        (err) => err.code === requestMod.ERROR_CODES.SERVICE_UNAVAILABLE,
        '降级态养宠专题服务必须拦截 ' + subTab,
      );
    }
    const petCol = loadComponent('pkg-tiaohua/components/overlay-collection', {
      overlayMode: true,
      overlayKey: 'col-pet-degraded',
      channel: 'pet',
    });
    petCol.initChannel('pet');
    await petCol.loadFirstPage();
    assert.equal(petCol.data.degradedBlocked, true, '降级态养宠专题组件必须进入安全拦截态');
    assert.equal(petCol.data.items.length, 0, '降级态养宠专题严禁展示未核验花束');
    assert.equal(petCol.data.totalMatched, 0);

    const degradedHome = loadComponent('tab-tiaohua');
    let petToast = '';
    const origToast = wx.showToast;
    wx.showToast = ({ title }) => { petToast = title; };
    try {
      degradedHome.onSelectKing({ currentTarget: { dataset: { key: 'pet' } } });
      assert.match(petToast, /暂时停用养宠安全筛选/, '降级态首页点击养宠专题必须温和提示拦截');
    } finally {
      wx.showToast = origToast;
    }
  } finally {
    forceOfflineHttp = false;
    fakeNowMs += 1000;
    await catalogClient.bootstrapCatalog({ force: true });
    assert.equal(catalogClient.isCatalogDegraded(), false, '恢复联网后自动退出降级态');
  }
  // 恢复联网后养宠专题一键重试恢复展示
  const recoveredPetCol = loadComponent('pkg-tiaohua/components/overlay-collection', {
    overlayMode: true,
    overlayKey: 'col-pet-recovered',
    channel: 'pet',
  });
  recoveredPetCol.initChannel('pet');
  recoveredPetCol.setData({ degradedBlocked: true });
  await recoveredPetCol.onRetry();
  assert.equal(recoveredPetCol.data.degradedBlocked, false);
  assert.ok(recoveredPetCol.data.items.length > 0 && recoveredPetCol.data.items.every((c) =>
    rel.bouquetSummaries.find((b) => b.id === c.id)?.petSafe === true));
}

async function testIdentitySecurityConcurrencyAndUserFlows(rel) {
  userSvc.resetCloudUserStateForTest();

  // 1) 缺失身份 / 错 AppID / 错渠道 -> 拒拦
  const prevIdentity = { ...wxIdentity };
  wxIdentity = { OPENID: '', APPID: APP_ID, ENV: ENV_ID, SOURCE: 'wx_client' };
  await assert.rejects(userSvc.getUserSession(), (err) => err.code === requestMod.ERROR_CODES.UNAUTHORIZED);
  wxIdentity = { OPENID: 'openid_user_a', APPID: 'wx_wrong_app', ENV: ENV_ID, SOURCE: 'wx_client' };
  await assert.rejects(userSvc.getUserSession(), (err) => err.code === requestMod.ERROR_CODES.FORBIDDEN);
  wxIdentity = { OPENID: 'openid_user_a', APPID: APP_ID, ENV: ENV_ID, SOURCE: 'http_trigger' };
  await assert.rejects(userSvc.getUserSession(), (err) => err.code === requestMod.ERROR_CODES.FORBIDDEN);
  wxIdentity = prevIdentity;

  // 2) 客户端篡改 owner / _openid / admin -> 40001 拒拦
  await assert.rejects(
    requestMod.callFlora('flora-user', 'user.me', { owner: 'openid_victim' }),
    (err) => err.code === requestMod.ERROR_CODES.BAD_REQUEST,
  );
  await assert.rejects(
    requestMod.callFlora('flora-user', 'user.saved.set', { bouquetId: 'pink-rose-basket', saved: true, _openid: 'victim' }, { isMutation: true }),
    (err) => err.code === requestMod.ERROR_CODES.BAD_REQUEST,
  );

  // 3) 静默身份获取：不依赖 cached.isLoggedIn，零强登、零预置收藏
  store.delete('flora_session_v1');
  const initialSession = await userSvc.getUserSession();
  assert.equal(initialSession.identityReady, true);
  assert.equal(initialSession.hasProfile, false);
  assert.equal(initialSession.isLoggedIn, false);
  assert.equal(initialSession.savedTotal, 0);

  // 4) 确定性收藏、幂等重放不翻转、60s 单次撤销、过期票据拒拦
  const targetBqId = rel.bouquetSummaries[0].id;
  const mutId = requestMod.generateUuidV4();
  const r1 = await userSvc.setBouquetSaved(targetBqId, true, { mutationId: mutId, expectedRev: 0 });
  const r1Replay = await userSvc.setBouquetSaved(targetBqId, true, { mutationId: mutId, expectedRev: 0 });
  assert.equal(r1.saved, true);
  assert.equal(r1Replay.saved, true, '同 mutationId 重放必须幂等不翻转');
  assert.equal(r1Replay.rev, r1.rev);

  const removed = await userSvc.removeSavedBouquet(targetBqId);
  assert.ok(removed && removed.undoId, '云端取消收藏必须返回服务端签发的短时 undoId');
  await userSvc.restoreSavedBouquet(removed);
  assert.equal(await userSvc.isBouquetSaved(targetBqId), true);
  await assert.rejects(
    userSvc.restoreSavedBouquet(removed),
    (err) => err.code === requestMod.ERROR_CODES.VERSION_CONFLICT,
    'undoId 仅允许一次使用',
  );

  // 过期 >60s 的 undoId 必须拒绝
  const removed2 = await userSvc.removeSavedBouquet(targetBqId);
  fakeNowMs += 65 * 1000;
  await assert.rejects(
    userSvc.restoreSavedBouquet(removed2),
    (err) => err.code === requestMod.ERROR_CODES.VERSION_CONFLICT,
    '超过 60s 的撤销票据必须拒绝',
  );
  // 重新收藏 3 款供名片测试
  for (const bq of rel.bouquetSummaries.slice(0, 3)) {
    await userSvc.setBouquetSaved(bq.id, true);
  }

  // 5) 头像 prepare → uploadFile → finish（合法 JPG 冻结；伪 JPG 拒绝；wxfile 直写拒绝）
  const localAvatarPath = 'wxfile://tmp/user_avatar_good.jpg';
  tempFs.set(localAvatarPath, { bytes: VALID_JPEG_BYTES, type: 'jpeg', width: 512, height: 512 });
  const cloudAvatarKey = await userSvc.uploadUserAvatar(localAvatarPath);
  assert.ok(cloudAvatarKey.startsWith(`cloud://${ENV_ID}.${PRIV_BUCKET}/private/avatars/`));

  for (const suffix of ['.WebP?x=.jpg', '', '.tmp']) {
    const path = 'wxfile://tmp/unsupported' + suffix;
    tempFs.set(path, { bytes: FAKE_WEBP_BYTES, type: 'webp', width: 512, height: 512 });
    await assert.rejects(userSvc.uploadUserAvatar(path), /JPEG 或 PNG/);
  }
  const badAvatarPath = 'wxfile://tmp/user_avatar_fake.jpg';
  tempFs.set(badAvatarPath, { bytes: FAKE_WEBP_BYTES, type: 'webp', width: 512, height: 512 });
  await assert.rejects(userSvc.uploadUserAvatar(badAvatarPath), (err) => err.code === requestMod.ERROR_CODES.BAD_REQUEST);

  // 设置名片资料（必须勾选协议）
  await assert.rejects(
    userSvc.loginWithWeChatOpenId({ nickname: '云端花友', avatarKey: cloudAvatarKey, policyAgreed: false }),
    (err) => err.code === requestMod.ERROR_CODES.BAD_REQUEST,
  );
  const signedIn = await userSvc.loginWithWeChatOpenId({
    nickname: '云端花友',
    avatarKey: cloudAvatarKey,
    policyAgreed: true,
  });
  assert.equal(signedIn.hasProfile, true);
  assert.equal(signedIn.profile.nickname, '云端花友');

  // 禁止持久化 wxfile:// 头像到云端资料
  await assert.rejects(
    userSvc.updateUserProfile({ nickname: '云端花友', avatarKey: 'wxfile://tmp/steal.jpg', city: '上海 · 静安', bio: '' }),
    (err) => err.code === requestMod.ERROR_CODES.BAD_REQUEST,
  );

  // 6) 「我的」与「花艺名片」分页 + 批量摘要（0 详情读取，名片仅取近 3 张）
  metrics.detailObjectFetches = 0;
  metrics.catalogFnCalls.length = 0;
  const wodePage = loadComponent('tab-wode');
  await wodePage.refresh();
  assert.equal(wodePage.data.isLoggedIn, true);
  assert.equal(wodePage.data.savedCards.length, 3);
  assert.equal(wodePage.data.savedTotal, 3);
  assert.ok(wodePage.data.savedCards[0].coverUrl.endsWith('.webp'), '我的页列表使用缩略图');
  assert.ok(wodePage.data.savedCards[0].fallbackCoverUrl.endsWith('.jpg'));
  assert.equal(metrics.detailObjectFetches, 0, '我的页绝不逐条查全详情');

  const editPage = loadPage('pkg-wode/pages/profile-edit');
  await editPage.refresh();
  assert.equal(editPage.data.tiles.length, 3);
  assert.equal(editPage.data.total, 3);
  assert.ok(editPage.data.tiles[0].exportCoverUrl.endsWith('.jpg'), '名片导出强制传递高清 JPG');
  assert.equal(metrics.detailObjectFetches, 0, '名片页绝不查全详情');

  // 7) 跨账号隔离：切换至 User B，零泄露、无法读取 User A 的收藏或资料
  wxIdentity = { OPENID: 'openid_user_b', APPID: APP_ID, ENV: ENV_ID, SOURCE: 'wx_client' };
  userSvc.resetCloudUserStateForTest();
  const sessionB = await userSvc.getUserSession();
  assert.equal(sessionB.hasProfile, false);
  assert.equal(sessionB.savedTotal, 0);
  assert.deepEqual(await userSvc.listSavedBouquets(), []);
  // User B 不能盗用 User A 的私有头像 fileID
  await assert.rejects(
    userSvc.loginWithWeChatOpenId({ nickname: '用户B', avatarKey: cloudAvatarKey, policyAgreed: true }),
    (err) => err.code === requestMod.ERROR_CODES.FORBIDDEN,
    '异账号严禁绑定他人私有头像',
  );

  // 8) 199 + 2 并发上限竞态（直接向隔离用户 C 写入 199 束，随后两机并发新增两个不同 ID）
  const extraBouquets = Array.from({ length: 205 }, (_, i) => ({
    ...MOCK_BOUQUETS[0],
    id: `cap-bq-${String(i + 1).padStart(3, '0')}`,
    shortName: `上限测试${i + 1}`,
    name: `上限测试花束 ${i + 1}`,
    stems: [],
  }));
  const capRel = await publishRelease({
    bouquets: extraBouquets,
    species: MOCK_SPECIES,
    sceneConfig: { recipientAffinity: {}, vibeAffinity: {}, defaultOrder: [] },
    expectedEpoch: rel.epoch,
  });
  fakeNowMs += 70 * 1000;
  await catalogClient.bootstrapCatalog({ force: true });

  wxIdentity = { OPENID: 'openid_user_c', APPID: APP_ID, ENV: ENV_ID, SOURCE: 'wx_client' };
  userSvc.resetCloudUserStateForTest();
  for (let i = 0; i < 199; i += 1) {
    await userSvc.setBouquetSaved(extraBouquets[i].id, true);
  }
  const meC = await userSvc.getUserSession();
  assert.equal(meC.savedTotal, 199);

  // 两机并发各自携带最新 expectedRev（模拟同时新增不同 ID #200 与 #201）
  const [resA, resB] = await Promise.allSettled([
    userSvc.setBouquetSaved(extraBouquets[199].id, true, { expectedRev: meC.rev }),
    userSvc.setBouquetSaved(extraBouquets[200].id, true, { expectedRev: meC.rev }),
  ]);
  const fulfilled = [resA, resB].filter((r) => r.status === 'fulfilled');
  const rejected = [resA, resB].filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1, '199+2 并发新增必须恰好成功一条');
  assert.equal(rejected.length, 1, '199+2 并发新增必须拒绝另一条');
  // 再次用最新 rev 尝试第 201 条必触 42201 上限
  const latestC = await userSvc.getUserSession();
  assert.equal(latestC.savedTotal, 200);
  await assert.rejects(
    userSvc.setBouquetSaved(extraBouquets[201].id, true, { expectedRev: latestC.rev }),
    (err) => err.code === requestMod.ERROR_CODES.LIMIT_EXCEEDED,
    '第 201 条必须触发 42201 上限拦截',
  );
  const allSavedC = await userSvc.listSavedBouquets();
  assert.equal(allSavedC.length, 200, '收藏记录数与 savedTotal 100% 一致');

  const deep = loadComponent('tab-wode');
  await deep.activate();
  assert.equal(deep.data.savedCards.length, 20);
  await deep.onReachBottom();
  assert.equal(deep.data.savedCards.length, 40);
  const cards = deep.data.savedCards;
  deep.onScroll({ detail: { scrollTop: 1900 } });
  deep.deactivate();
  await deep.activate();
  assert.equal(deep.data.savedCards, cards);
  assert.equal(deep.data._top, 1900);

  // 云端增量对账：取消第 22 条收藏返回后原地移除、保留已翻两页不跳顶
  const removedDeepId = deep.data.savedCards[21].bouquetId;
  deep.deactivate();
  await userSvc.setBouquetSaved(removedDeepId, false);
  await deep.activate();
  assert.equal(deep.data.savedCards.length, 39, '云端取消第 22 条收藏返回后原地移除不截断');
  assert.ok(!deep.data.savedCards.some((c) => c.bouquetId === removedDeepId));
  assert.equal(deep.data._top, 1900, '云端增量对账保持原滚动位置');

  // 云端花束卡普通预览秒开：仅按需 user.saved.get，绝不调用 user.saved.page 遍历 200 条收藏
  const beforeSavedPageCalls = metrics.userFnCalls.filter((op) => op === 'user.saved.page').length;
  const directRecipe = loadComponent('pkg-tiaohua/components/overlay-recipe-card');
  await directRecipe.initRecipe({ bouquetId: extraBouquets[0].id, greeting: '%INVALID' });
  assert.ok(directRecipe.data.coverUrl && directRecipe.data.recipe?.recipeSummary.main);
  assert.doesNotMatch(JSON.stringify(directRecipe.data), /greeting|cardMessage|历史快照字段|%INVALID/i);
  const afterSavedPageCalls = metrics.userFnCalls.filter((op) => op === 'user.saved.page').length;
  assert.equal(afterSavedPageCalls, beforeSavedPageCalls, '云端普通花束卡预览绝不调用 user.saved.page');
  assert.equal(directRecipe.data.recipe?.bouquetId, extraBouquets[0].id);

  // 9) 清除云资料（logout / clearUserProfile）不删除云收藏
  wxIdentity = { OPENID: 'openid_user_a', APPID: APP_ID, ENV: ENV_ID, SOURCE: 'wx_client' };
  userSvc.resetCloudUserStateForTest();
  const login = loadPage('pkg-wode/pages/login');
  const sheet = loadComponent('pkg-wode/components/settings-sheet');
  for (const [view, dir] of [[sheet, 'pkg-wode/components/settings-sheet'], [login, 'pkg-wode/pages/login'], [wodePage, 'components/tab-wode']]) {
    assert.equal(view.data.isLocalMode, false);
    const markup = fs.readFileSync(path.join(MP_ROOT, dir, 'index.wxml'), 'utf8');
    assert.ok(markup.includes("isLocalMode ? '本机收藏' : '云端同步收藏'"));
    if (view !== wodePage) assert.ok(markup.includes("isLocalMode ? '退出资料状态' : '清除个人资料'"));
  }
  const showModal = wx.showModal;
  let confirm = false;
  const modals = [];
  const clears = () => metrics.userFnCalls.filter(op => op === 'user.profile.clear').length;
  const before = clears();
  wx.showModal = async options => {
    modals.push(options);
    assert.equal(login.data.busy, false, '退出确认弹窗期间不得提前置 busy 忙态');
    return { confirm, cancel: !confirm };
  };
  const shell = loadPage('pages/tiaohua');
  shell.selectComponent = selector => selector === '#tab-2' ? wodePage : null;
  shell.data.activeTab = 2;
  shell.onOpenSettings({ detail: { isLoggedIn: true, maskedPhone: '' } });
  let clearing;
  sheet.triggerEvent = name => {
    assert.equal(name, 'logout');
    clearing = shell.onLogout();
  };
  try {
    await login.refresh();
    await login.onLogout();
    await sheet.confirmLogout();
    assert.equal(clearing, undefined);
    assert.equal(shell.data.settingsOpen, true);
    assert.equal(clears(), before, '取消确认不得发送清除请求');
    assert.ok(login.data.profile);
    confirm = true;
    await sheet.confirmLogout();
    await clearing;
    assert.equal(shell.data.settingsOpen, false);
    assert.equal(clears(), before + 1);
    assert.equal(wodePage.data.isLoggedIn, false);
    assert.equal((await userSvc.getUserSession()).savedTotal, 3);
    await userSvc.loginWithWeChatOpenId({ nickname: '花友', avatarKey: '', policyAgreed: true });
    await login.refresh();
    await login.onLogout();
    assert.equal(login.data.profile, null);
    assert.equal(clears(), before + 2);
    assert.equal(modals.length, 4);
    for (const modal of modals) {
      assert.equal(modal.title, '清除个人资料');
      assert.match(modal.content, /将清除昵称、简介与云端头像，已收藏的花束会继续保留在云端/);
    }
  } finally {
    wx.showModal = showModal;
  }
  const afterClear = await userSvc.getUserSession();
  assert.equal(afterClear.hasProfile, false);
  assert.equal(afterClear.savedTotal, 3, '清除云端名片资料绝不暗删用户云收藏');

  return { capRel, cloudAvatarKey };
}

async function testMediaAndCanvas2DLoader(rel, cloudAvatarKey) {
  canvasImgMod.resetCanvasImageCacheForTest();
  const sampleBq = rel.bouquetSummaries[0];
  const jpgUrl = mediaMod.resolveMediaUrl(sampleBq.coverImageKey);
  const webpUrl = mediaMod.resolveMediaUrl(sampleBq.thumbImageKey);
  assert.ok(jpgUrl.startsWith(`${MEDIA_ORIGIN}/objects/`) && jpgUrl.endsWith('.jpg'));
  assert.ok(webpUrl.startsWith(`${MEDIA_ORIGIN}/objects/`) && webpUrl.endsWith('.webp'));
  // CloudBase 2.0 逻辑桶前缀对齐：放行 public/objects/... 与无前缀 objects/...
  const publicPrefixedFileId = `cloud://${ENV_ID}.${PUB_BUCKET}/public/${sampleBq.coverImageKey}`;
  assert.equal(mediaMod.resolveMediaUrl(publicPrefixedFileId), publicPrefixedFileId, '必须放行 public/objects/... 逻辑桶 fileID');
  assert.equal(mediaMod.isAllowedCloudFileId(publicPrefixedFileId), true);
  assert.equal(mediaMod.isAllowedCloudFileId(`cloud://${ENV_ID}.${PUB_BUCKET}/staging/${sampleBq.coverImageKey}`), false, '严禁放行 staging 桶 fileID');
  assert.equal(mediaMod.isAllowedCloudFileId(`cloud://${ENV_ID}.${PUB_BUCKET}/public/../private/avatars/${'a'.repeat(32)}/${'b'.repeat(32)}.jpg`), false, '严禁路径穿越');

  // 1) 严格拒绝 HTTP / 任意外域 / userinfo / query / fragment / 错桶 / 路径穿越
  for (const bad of [
    'http://media.flora-tcb.qcloud.la/objects/' + 'a'.repeat(64) + '.jpg',
    'https://evil.com/objects/' + 'a'.repeat(64) + '.jpg',
    'https://user:pass@media.flora-tcb.qcloud.la/objects/' + 'a'.repeat(64) + '.jpg',
    `${jpgUrl}?x=1`,
    `${jpgUrl}#hash`,
    `cloud://wrong-env.${PUB_BUCKET}/${sampleBq.coverImageKey}`,
    `cloud://${ENV_ID}.wrong-bucket/${sampleBq.coverImageKey}`,
    'objects/%252e%252e/secret.jpg',
  ]) {
    assert.equal(mediaMod.resolveMediaUrl(bad), '', '恶意或未授权 URL 必须拒绝: ' + bad);
  }

  // 2) Canvas 2D 严禁加载 WebP、严禁伪 JPG（扩展名 .jpg 但内容为 WebP）、关键图失败抛错、头像失败退预设
  const { canvas } = makeFakeCanvas();
  await assert.rejects(canvasImgMod.loadCanvasImage(canvas, webpUrl, 'cover'), /WebP/);

  const fakeJpgObj = makeMediaObj(FAKE_WEBP_BYTES, 'jpg');
  await objectStore.putStaging(fakeJpgObj.key, fakeJpgObj.bytes, 'image/jpeg');
  await objectStore.promoteToPublic(fakeJpgObj.key);
  await assert.rejects(
    canvasImgMod.loadCanvasImage(canvas, mediaMod.resolveMediaUrl(fakeJpgObj.key), 'cover'),
    /webp|不支持/i,
    '伪装 JPG（实际 WebP 内容）必须被 getImageInfo 拒绝',
  );

  const savedInfo = wx.getImageInfo;
  try {
    for (const getter of [undefined, ({ success }) => success({ width: 12, height: 12, type: '' })]) {
      wx.getImageInfo = getter;
      canvasImgMod.resetCanvasImageCacheForTest();
      await assert.rejects(canvasImgMod.loadCanvasImage(canvas, jpgUrl, 'cover'), /格式/);
      assert.ok(await canvasImgMod.loadCanvasImage(canvas, jpgUrl, 'avatar'));
    }
  } finally { wx.getImageInfo = savedInfo; }
  // 头像加载失败自动回退本地品牌预设图
  const fallbackAvatar = await canvasImgMod.loadCanvasImage(
    canvas,
    `cloud://${ENV_ID}.${PRIV_BUCKET}/private/avatars/${'f'.repeat(32)}/${'e'.repeat(32)}.jpg`,
    'avatar',
  );
  assert.ok(fallbackAvatar && fallbackAvatar.width > 0, '头像失败必须自动回退预设图');

  // 3) 并发上限 2 验证（5 张不同 JPG 同时发起）
  canvasImgMod.resetCanvasImageCacheForTest();
  maxConcurrentDownloadsSeen = 0;
  currentDownloadsInFlight = 0;
  downloadDelayMs = 15;
  try {
    const fiveUrls = rel.bouquetSummaries.slice(0, 5).map((b) => mediaMod.resolveMediaUrl(b.coverImageKey));
    const imgs = await Promise.all(fiveUrls.map((u) => canvasImgMod.loadCanvasImage(canvas, u, 'tile')));
    assert.equal(imgs.length, 5);
    assert.ok(maxConcurrentDownloadsSeen <= 2, `Canvas 下载并发必须 <= 2，实测 ${maxConcurrentDownloadsSeen}`);
  } finally {
    downloadDelayMs = 0;
  }

  // 4) HTTPS 失败 → 至多 1 次 cloud.downloadFile 备用通道验证
  canvasImgMod.resetCanvasImageCacheForTest();
  const fbBq = rel.bouquetSummaries[6];
  const fbUrl = mediaMod.resolveMediaUrl(fbBq.coverImageKey);
  const fbFileId = `cloud://${ENV_ID}.${PUB_BUCKET}/${fbBq.coverImageKey}`;
  httpsDownloadFailKeys.add(fbBq.coverImageKey);
  const beforeCloudDl = metrics.cloudDownloads;
  try {
    const img = await canvasImgMod.loadCanvasImage(canvas, { url: fbUrl, fileID: fbFileId }, 'cover');
    assert.ok(img && img.width > 0);
    assert.equal(metrics.cloudDownloads, beforeCloudDl + 1, 'HTTPS 失败后走一次 cloud.downloadFile 备用通道');
  } finally {
    httpsDownloadFailKeys.delete(fbBq.coverImageKey);
  }

  // 5) 临时目录文件被系统清理后自动重下
  const beforeHttpsDl = metrics.httpsDownloads;
  tempFs.clear();
  const reloadedImg = await canvasImgMod.loadCanvasImage(canvas, jpgUrl, 'cover');
  assert.ok(reloadedImg && reloadedImg.width > 0);
  assert.equal(metrics.httpsDownloads, beforeHttpsDl + 1, '临时文件失效后必须自动重新下载');

  // 6) Canvas 解码失败必须终止并报错（禁出白图）
  const cachedEntryPath = [...tempFs.keys()].at(-1);
  forceCanvasDecodeErrorSrc = cachedEntryPath;
  try {
    await assert.rejects(
      canvasImgMod.loadCanvasImage(canvas, jpgUrl, 'cover'),
      /解码失败/,
      '关键图解码失败必须明确报错禁出白图',
    );
  } finally {
    forceCanvasDecodeErrorSrc = '';
  }

  // 7) 配方卡与名片端到端导出（远端 JPG + 私有 cloud:// 头像 + 形态规格防重一致）
  const recipeCard = {
    bouquetId: sampleBq.id,
    shortName: sampleBq.shortName,
    name: sampleBq.name,
    form: 'table-vase',
    sizeSpec: '桌面花艺 · 高约 38cm',
    coverImageKey: sampleBq.coverImageKey,
    orb: sampleBq.orb,
    recipeSummary: { main: '荔枝玫瑰', secondary: '洋桔梗', foliage: '尤加利' },
    vaseLife: '瓶插 5–7 天',
    selectedPrefs: ['允许当日同色系微调'],
    customNote: '',
    budget: '',
    pickupTime: '',
  };
  const { canvas: rCanvas, draws } = makeFakeCanvas();
  const options = { pet: { tone: 'success', short: '猫狗友好，仍请避免大量啃食' } };
  const rOut = await recipeCanvasMod.renderRecipeCardToTempFile(rCanvas, recipeCard, options);
  assert.equal(rOut.tempFilePath, 'memory.png');
  const texts = draws.map(d => d.text);
  assert.ok(texts.includes('瓶插 · 高约 38cm'), 'Cloud 离屏长图规格行必须前置新形态名并自动去重旧前缀');
  assert.ok(!texts.some(t => t.includes('桌面花艺')), 'Cloud 离屏长图规格行严禁残留重复旧形态前缀');
  for (const label of ['芙洛拉 · 花束卡', '主花', '配花', '叶材', ...Object.values(recipeCard.recipeSummary),
    recipeCard.vaseLife, options.pet.short]) assert.ok(texts.includes(label), label);
  const footerY = draws.find(d => d.text === '生成').y;
  const tagY = draws.find(d => d.text === options.pet.short).y;
  assert.ok(footerY - tagY >= 36 && footerY - tagY <= 46, '标签与页脚之间无空白区块');
  assert.equal(rOut.height / recipeCanvasMod.RECIPE_CANVAS_SPEC.pixelRatio - footerY, 32);
  const legacy = makeFakeCanvas();
  const legacyOut = await recipeCanvasMod.renderRecipeCardToTempFile(legacy.canvas, {
    ...recipeCard, greeting: '旧字段'.repeat(40), cardMessage: '旧卡片',
  }, options);
  assert.deepEqual(legacy.draws, draws);
  assert.equal(legacyOut.height, rOut.height);

  const { canvas: nCanvas, draws: nDraws, gradientStops: nStops, stats: nStats } = makeFakeCanvas();
  const { getSeasonMeta } = load('config/seasons');
  const { CANVAS_COLORS } = load('utils/canvas-tokens');
  const nOut = await namecardCanvasMod.renderNamecard(
    nCanvas,
    { id: 'u1', nickname: '云端花友', avatarKey: cloudAvatarKey, city: '上海 · 静安', bio: '热爱鲜切花', authMode: 'openid_profile' },
    [{ shortName: sampleBq.shortName, coverUrl: webpUrl, exportCoverUrl: jpgUrl }],
    3,
    getSeasonMeta('spring'),
  );
  assert.equal(nOut, 'memory.png');
  const nMetrics = nStats();
  assert.ok(nMetrics.clipCount >= 2 && nMetrics.arcToCount >= 4, 'Cloud 名片三联图须带 12px 圆角 clip 裁切');
  assert.equal(nMetrics.dashCount, 0, 'Cloud 名片落款禁止虚线圆章');
  assert.ok(nStops.some(s => s.color === '#FCEBF2') && nStops.some(s => s.color === '#F8FBF3'),
    'Cloud 名片顶部流雾须使用前端同款清透色阶');
  const summerMeta = getSeasonMeta('summer');
  assert.equal(summerMeta.label, '夏 · 晴海暖阳');
  assert.equal(summerMeta.washStart, '#9BC2FA');
  assert.equal(summerMeta.washMid, '#FDE096');
  const { canvas: sCanvas, gradientStops: sStops } = makeFakeCanvas();
  await namecardCanvasMod.renderNamecard(
    sCanvas,
    { id: 'u1', nickname: '云端花友', avatarKey: cloudAvatarKey, city: '上海 · 静安', bio: '热爱鲜切花', authMode: 'openid_profile' },
    [{ shortName: sampleBq.shortName, coverUrl: webpUrl, exportCoverUrl: jpgUrl }],
    3,
    summerMeta,
  );
  assert.ok(sStops.some(s => s.color === '#DDEAFD') && sStops.some(s => s.color === '#FFF8E8'),
    'Cloud 夏季名片顶部流雾须使用晴海暖阳清透色阶 (#DDEAFD / #FFF8E8)');
  const autumnMeta = getSeasonMeta('autumn');
  assert.equal(autumnMeta.label, '秋 · 银杏红枫');
  assert.equal(autumnMeta.washStart, '#F5C882');
  assert.equal(autumnMeta.washMid, '#EA9E9E');
  const { canvas: aCanvas, gradientStops: aStops } = makeFakeCanvas();
  await namecardCanvasMod.renderNamecard(
    aCanvas,
    { id: 'u1', nickname: '云端花友', avatarKey: cloudAvatarKey, city: '上海 · 静安', bio: '热爱鲜切花', authMode: 'openid_profile' },
    [{ shortName: sampleBq.shortName, coverUrl: webpUrl, exportCoverUrl: jpgUrl }],
    3,
    autumnMeta,
  );
  assert.ok(aStops.some(s => s.color === '#FCECD5') && aStops.some(s => s.color === '#FAEAEA'),
    'Cloud 秋季名片顶部流雾须使用银杏红枫清透色阶 (#FCECD5 / #FAEAEA)');
  const nNick = nDraws.find(d => d.text === '云端花友');
  const nBio = nDraws.find(d => d.text === '热爱鲜切花');
  const nCount = nDraws.find(d => d.text === '已收藏 3 款花束配方');
  assert.ok(nNick && nBio && nNick.x === nBio.x, 'Cloud 名片简介须与昵称齐左对齐');
  assert.ok(nCount && nCount.fillStyle === CANVAS_COLORS.inkSecondary, 'Cloud 名片底部收藏数须使用次要灰字色');
}

async function testCloudLegalAndCompliance() {
  // 1) Cloud 模式隐私与服务协议必须如实披露微信 OpenID 跨设备云同步，零假本地表述、零 AI 话术
  const { buildLegalSections } = load('pkg-wode/pages/legal/index.' + extension);
  const terms = buildLegalSections('terms', false);
  const privacy = buildLegalSections('privacy', false);
  const allText = [...terms, ...privacy].map((s) => `${s.heading}\n${s.body}`).join('\n');
  assert.equal(loadPage('pkg-wode/pages/legal').data.policyVersion, 'v1.0');
  for (const token of ['核验身份后将在 15 个工作日内完成处理', '删除全部云端账号数据', '只读校验云端同步状态',
    '微信系统原生转发菜单', '不读取相册其他内容', '不提供密码或短信验证码登录', '花束卡备注']) {
    assert.ok(allText.includes(token), token);
  }
  assert.ok(!allText.includes('配方偏好'));
  assert.ok(allText.includes('OpenID'), 'Cloud 模式法律文案须如实说明微信 OpenID 同步机制');
  assert.ok(allText.includes('跨设备同步'), 'Cloud 模式法律文案须披露跨设备同步用途');
  assert.ok(allText.includes('删除全部云端账号数据') || allText.includes('清除云端名片资料'), 'Cloud 模式须提供清除与删除入口说明');
  assert.ok(!allText.includes('不上传外部服务器'), 'Cloud 模式严禁宣称不上传外部服务器');
  assert.ok(allText.includes('灵感挑花') && !allText.includes('场景快选'), 'Cloud 模式法律文案须统一更名为灵感挑花');
  assert.ok(allText.includes('意见反馈与联系信息') && allText.includes('1 对 1 回复'), 'Cloud 模式隐私政策须包含意见反馈与联系信息说明');
  assert.ok(!/\bAI\b|人工智能|智能顾问|大模型/.test(allText), 'Cloud 模式法律文案零 AI 话术');

  // 2) 个人主体核心开关与零本地 .webp 复核
  assert.equal(FEATURES.ENABLE_GUANGHUA, false);
  assert.equal(FEATURES.ENABLE_UGC_POSTING, false);
  assert.equal(FEATURES.ENABLE_PHONE_AUTH, false);

  const webpFiles = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.DS_Store') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.webp$/i.test(entry.name)) webpFiles.push(path.relative(ROOT, full));
    }
  };
  walk(MP_ROOT);
  assert.equal(webpFiles.length, 0, 'miniprogram/ 必须 0 个本地 .webp');
}

async function testOverlayStage2AndPackPlaceholderGuard(rel) {
  const stackApi = load('utils/overlay-stack');
  const prevPages = global.getCurrentPages;
  const prevNav = wx.navigateTo;
  const prevRedir = wx.redirectTo;
  const prevCreateSelectorQuery = wx.createSelectorQuery;
  const navUrls = [];
  const redirUrls = [];
  try {
    stackApi.resetOverlayStackForTest();
    wx.navigateTo = ({ url }) => navUrls.push(url);
    wx.redirectTo = ({ url }) => redirUrls.push(url);

    // 1) Cloud 模式下 5 类浮层全量开放 + 组件化运行 + 离屏画布 .in(this) 导出
    const sampleBq = rel.bouquetSummaries[0];
    const searchComp = loadComponent('pkg-tiaohua/components/overlay-search', { scope: 'huajian', overlayMode: true, overlayKey: 'search-cloud' }).attach();
    await searchComp.runSearch('玫瑰');
    assert.ok(searchComp.data.speciesResults.length > 0, 'Cloud 模式 overlay-search 命中单花结果');
    assert.equal(searchComp.data.speciesFirst, true);

    const bqComp = loadComponent('pkg-tiaohua/components/overlay-bouquet-detail', { overlayMode: true, overlayKey: 'bq-cloud', bouquetId: sampleBq.id });
    await bqComp.loadBouquet(sampleBq.id);
    assert.equal(bqComp.data.bouquet?.id, sampleBq.id, 'Cloud 模式 overlay-bouquet-detail 正常加载');
    bqComp.detach();

    const spComp = loadComponent('pkg-tiaohua/components/overlay-species-detail', { overlayMode: true, overlayKey: 'sp-cloud', speciesId: 'rose' });
    await spComp.loadSpecies({ id: 'rose' });
    assert.equal(spComp.data.species?.id, 'rose', 'Cloud 模式 overlay-species-detail 正常加载');
    spComp.onJumpToPetSafety();
    assert.equal(spComp.data.scrollIntoViewId, 'pet-safety-anchor');

    const recipeComp = loadComponent('pkg-tiaohua/components/overlay-recipe-card', { overlayMode: true, overlayKey: 'rc-cloud', bouquetId: sampleBq.id });
    await recipeComp.initRecipe({ bouquetId: sampleBq.id });
    const { canvas } = makeFakeCanvas();
    let inScope = null;
    wx.createSelectorQuery = () => ({
      in(scope) { inScope = scope; return this; },
      select() { return this; },
      fields(_opts, cb) { cb({ node: canvas }); return this; },
      exec() { return this; },
    });
    await recipeComp.onSave();
    assert.equal(inScope, recipeComp, 'Cloud 模式组件态花束卡导出必须显式绑定 .in(this)');

    global.getCurrentPages = () => [{ route: 'pages/tiaohua/index' }];
    for (const kind of ['search', 'scene-picker', 'collection', 'bouquet-detail', 'species-detail', 'recipe-card']) {
      assert.equal(
        stackApi.openFloraRoute(kind, { id: sampleBq.id, bouquetId: sampleBq.id, channel: 'cool' }).mode,
        'overlay',
        `Cloud 模式 ${kind} 走浮层`,
      );
    }
    assert.equal(stackApi.getOverlayStack().length, 6);
    assert.equal(stackApi.getOverlayStackSnapshot().visibleWindow.length, 2);

    const cloudColPage = loadPage('pkg-tiaohua/pages/collection');
    cloudColPage.onLoad({ channel: 'cool' });
    assert.equal(cloudColPage.data.channel, 'cool');
    assert.deepEqual(cloudColPage.onShareAppMessage(), {
      title: '芙洛拉 · 冷感酷黑',
      path: '/pkg-tiaohua/pages/collection/index?channel=cool',
    });

    global.getCurrentPages = () => [{ route: 'pkg-tiaohua/pages/bouquet-detail/index' }];
    assert.equal(stackApi.openFloraRoute('species-detail', { id: 'rose' }).mode, 'navigate');
    assert.equal(navUrls.at(-1), '/pkg-tiaohua/pages/species-detail/index?id=rose');

    global.getCurrentPages = () => Array.from({ length: 8 }, () => ({ route: 'pkg-tiaohua/pages/bouquet-detail/index' }));
    assert.equal(stackApi.openFloraRoute('species-detail', { id: 'rose' }).mode, 'redirect');
    assert.equal(redirUrls.at(-1), '/pkg-tiaohua/pages/species-detail/index?id=rose');

    // 2) build-cloud-pack 构包守卫真负例校验：
    //    仅当 componentPlaceholder 声明合法主包/内置占位时放行跨分包组件，
    //    缺占位、指向分包占位、或主包 .js 静态 require 分包必须继续严格拦截！
    const makeMiniPackFixture = ({ placeholder, badJsRequire = false }) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-pack-guard-'));
      fs.chmodSync(dir, 0o755);
      const write = (relPath, content) => {
        const full = path.join(dir, relPath);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, 'utf8');
      };
      const writeQuad = (base, jsonObj = { component: true }, jsCode = 'Component({});\n') => {
        write(base + '.js', jsCode);
        write(base + '.wxml', '<view></view>\n');
        write(base + '.wxss', '\n');
        write(base + '.json', JSON.stringify(jsonObj, null, 2));
      };
      write('project.config.json', JSON.stringify({
        appid: APP_ID,
        compileType: 'miniprogram',
        libVersion: '3.7.0',
        packOptions: { ignore: [], include: [] },
        projectname: 'flora-miniprogram',
        setting: { urlCheck: true, useCompilerPlugins: false, es6: true, enhance: true, uploadWithSourceMap: false },
      }));
      write('app.js', 'App({});\n');
      write('app.wxss', '\n');
      write('sitemap.json', '{}');
      write('app.json', JSON.stringify({
        pages: ['pages/tiaohua/index'],
        subpackages: [
          { root: 'pkg-tiaohua', pages: ['pages/search/index'] },
          { root: 'pkg-wode', pages: ['pages/login/index'] },
        ],
      }));
      writeQuad('pages/tiaohua/index', {
        usingComponents: {
          'overlay-host': '/components/overlay-host/index',
          'settings-sheet': '/pkg-wode/components/settings-sheet/index',
        },
        componentPlaceholder: { 'settings-sheet': 'view' },
      }, 'Page({});\n');
      for (const comp of ['floating-dock', 'tab-huajian', 'tab-tiaohua', 'tab-wode', 'flora-splash']) {
        writeQuad(`components/${comp}/index`);
      }
      writeQuad('pkg-tiaohua/pages/search/index', {}, 'Page({});\n');
      writeQuad('pkg-tiaohua/components/overlay-search/index');
      write('pkg-tiaohua/services/scene-picker.js', 'module.exports = {};\n');
      write('pkg-tiaohua/services/rec-engine.js', 'module.exports = {};\n');
      write('pkg-tiaohua/utils/recipe-canvas.js', 'module.exports = {};\n');
      writeQuad('pkg-wode/pages/login/index', {}, 'Page({});\n');
      writeQuad('pkg-wode/components/settings-sheet/index');
      write('pkg-wode/utils/profile-action.js', 'module.exports = {};\n');

      const hostJson = {
        component: true,
        usingComponents: { 'overlay-search': '/pkg-tiaohua/components/overlay-search/index' },
        ...(placeholder ? { componentPlaceholder: placeholder } : {}),
      };
      const hostJs = badJsRequire
        ? 'const bad = require("../../pkg-tiaohua/services/scene-picker"); Component({ bad });\n'
        : 'require.async("../../pkg-tiaohua/services/rec-engine.js"); Component({});\n';
      writeQuad('components/overlay-host/index', hostJson, hostJs);

      const jsFiles = [];
      const jsonFiles = [];
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const f = path.join(d, e.name);
          if (e.isDirectory()) walk(f);
          else if (e.name.endsWith('.js')) jsFiles.push(f);
          else if (e.name.endsWith('.json') && path.relative(dir, f) !== 'project.config.json') jsonFiles.push(f);
        }
      };
      walk(dir);
      return { dir, scan: { tsFiles: [], mapFiles: [], jsFiles, jsonFiles } };
    };

    const runFixture = (opts) => {
      const { dir, scan } = makeMiniPackFixture(opts);
      try {
        verifyCompiledCloudPack(dir, scan);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    };

    runFixture({ placeholder: { 'overlay-search': 'view' } });
    assert.throws(() => runFixture({ placeholder: null }), /主包禁止倒引分包/);
    assert.throws(() => runFixture({ placeholder: { 'overlay-search': 'nonexistent-holder' } }), /主包禁止倒引分包/);
    assert.throws(() => runFixture({ placeholder: { 'overlay-search': 'view' }, badJsRequire: true }), /主包禁止倒引分包/);
  } finally {
    stackApi.resetOverlayStackForTest();
    global.getCurrentPages = prevPages;
    wx.navigateTo = prevNav;
    wx.redirectTo = prevRedir;
    if (prevCreateSelectorQuery === undefined) delete wx.createSelectorQuery;
    else wx.createSelectorQuery = prevCreateSelectorQuery;
  }
}

async function testSpeedDetailKeyFileCacheAndWatermark(rel) {
  const wmMod = load('pkg-tiaohua/utils/watermark-canvas');
  wmMod.clearWatermarkedPreviewCache();

  // 1) detailKey 直连快路径：从首屏 firstKey 拿到摘要后点开详情，0 触发 manifest 与 1.40MB bouquetsIndex！
  catalogClient.resetCatalogClientForTest();
  bouquetSvc.resetBouquetCacheForTest();
  store.clear();
  userFs.clear();
  metrics.staticUrlHits.clear();
  metrics.catalogFnCalls.length = 0;

  const firstPage = await bouquetSvc.listBouquetPage({}, null, 12);
  assert.equal(firstPage.items.length, 12);
  const bouquetsIndexUrl = `${MANIFEST_ORIGIN}/${rel.manifest.indexes.bouquetsKey}`;
  const manifestUrl = `${MANIFEST_ORIGIN}/objects/${rel.version}.json`;
  assert.equal(metrics.staticUrlHits.get(bouquetsIndexUrl) || 0, 0, '首屏绝不拉取 bouquetsIndex');
  assert.equal(metrics.staticUrlHits.get(manifestUrl) || 0, 0, '首屏绝不拉取 manifest');

  const firstItem = firstPage.items[0];
  const secondItem = firstPage.items[1];
  assert.ok(firstItem.detailKey && secondItem.detailKey);

  // 显式透传 detailKey 与仅凭内存记忆 knownDetailKeyById 均应零触发 bouquetsIndex
  const d1 = await bouquetSvc.getBouquetById(firstItem.id, { detailKey: firstItem.detailKey });
  const d2 = await bouquetSvc.getBouquetById(secondItem.id);
  assert.equal(d1?.id, firstItem.id);
  assert.equal(d2?.id, secondItem.id);
  assert.equal(metrics.staticUrlHits.get(bouquetsIndexUrl) || 0, 0, 'detailKey 快路径严禁触发 bouquetsIndex 全量拉取');
  assert.equal(metrics.staticUrlHits.get(manifestUrl) || 0, 0, 'detailKey 快路径严禁触发 manifest 串行拉取');
  assert.equal(metrics.catalogFnCalls.length, 0, 'detailKey 快路径零云函数调用');

  // 内存 detailCache 命中：二次读取同一花束 0 网络请求
  const beforeDetailHits = metrics.staticUrlHits.get(`${MANIFEST_ORIGIN}/${firstItem.detailKey}`) || 0;
  const d1Again = await bouquetSvc.getBouquetById(firstItem.id, { detailKey: firstItem.detailKey });
  assert.equal(d1Again?.id, firstItem.id);
  assert.equal(metrics.staticUrlHits.get(`${MANIFEST_ORIGIN}/${firstItem.detailKey}`) || 0, beforeDetailHits);

  // 2) 大索引（>256KB）异步本地文件系统持久化缓存 + 旧哈希自动清理 + clearLocalCache 联动清理
  const largePayload = { items: Array.from({ length: 1800 }, (_, i) => ({ id: 'idx-' + i, pad: 'bouquet-index-cache-'.repeat(8) })) };
  const largeObj = makeJsonObj(largePayload);
  assert.ok(largeObj.bytes.toString('utf8').length > 256 * 1024, '测试索引字符长度必须大于 256K 以触发本地文件系统缓存');
  await objectStore.putStaging(largeObj.key, largeObj.bytes, { contentType: 'application/json' });
  await objectStore.promoteToPublic(largeObj.key);

  const staleFile = `wxfile://usr/flora_cat_cache/bouquets_${'0'.repeat(64)}.json`;
  userFs.set(staleFile, '{"stale":true}');
  const loadedLarge = await catalogClient.fetchVerifiedCatalogObject(rel.version, largeObj.key, largeObj.sha256, 'bouquets');
  assert.equal(loadedLarge.items.length, 1800);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const expectedCacheFile = `wxfile://usr/flora_cat_cache/bouquets_${largeObj.sha256}.json`;
  assert.ok(userFs.has(expectedCacheFile), '大索引应异步写入 USER_DATA_PATH/flora_cat_cache');
  assert.equal(userFs.has(staleFile), false, '写入新哈希索引后必须异步清理同前缀旧哈希文件');

  // 清空内存模拟二次冷启：直接命中本地文件缓存，0 新增远端下载
  catalogClient.resetCatalogClientForTest();
  const largeUrl = `${MANIFEST_ORIGIN}/${largeObj.key}`;
  const hitsBeforeColdRead = metrics.staticUrlHits.get(largeUrl) || 0;
  const fromFileCache = await catalogClient.fetchVerifiedCatalogObject(rel.version, largeObj.key, largeObj.sha256, 'bouquets');
  assert.equal(fromFileCache.items.length, 1800);
  assert.equal(metrics.staticUrlHits.get(largeUrl) || 0, hitsBeforeColdRead, '二次冷启命中大索引文件缓存必须 0 远端重下');

  // 篡改本地缓存文件后必须安全回源重新拉取
  catalogClient.resetCatalogClientForTest();
  userFs.set(expectedCacheFile, '{"tampered":true}');
  const recovered = await catalogClient.fetchVerifiedCatalogObject(rel.version, largeObj.key, largeObj.sha256, 'bouquets');
  assert.equal(recovered.items.length, 1800);
  assert.equal(metrics.staticUrlHits.get(largeUrl) || 0, hitsBeforeColdRead + 1, '损坏文件缓存必须静默回源');
  await new Promise((resolve) => setTimeout(resolve, 30));

  // clearLocalCache 联动清理文件缓存且保留 4 核心用户键
  store.set('flora_session_v1', { keep: true });
  store.set('flora_saved_bouquets_v1', [{ bouquetId: firstItem.id }]);
  store.set('flora_season_v1', 'spring');
  store.set('flora_splash_state_v1', { seen: true });
  assert.equal(await userSvc.clearLocalCache(), true);
  assert.equal(userFs.size, 0, 'clearLocalCache 必须清干净所有大索引文件缓存');
  assert.equal(store.get('flora_season_v1'), 'spring');
  assert.ok(store.has('flora_session_v1') && store.has('flora_saved_bouquets_v1') && store.has('flora_splash_state_v1'));

  // 3) Cloud 详情页：第 0ms seed 并行起跑高清图、相似推荐推迟至主图 load、离屏水印合成严防露裸图
  await catalogClient.bootstrapCatalog({ force: true });
  const thumbUrl = mediaMod.resolveMediaUrl(firstItem.thumbImageKey);
  const hdUrl = mediaMod.resolveMediaUrl(firstItem.coverImageKey);
  const bqComp = loadComponent('pkg-tiaohua/components/overlay-bouquet-detail', {
    overlayMode: true,
    overlayKey: 'bq-speed-cloud',
    bouquetId: firstItem.id,
    seed: {
      coverUrl: thumbUrl,
      hdCoverUrl: hdUrl,
      detailKey: firstItem.detailKey,
      name: firstItem.name,
      shortName: firstItem.shortName,
    },
  }).attach();
  assert.equal(bqComp.data.seedCoverUrl, thumbUrl);
  assert.equal(bqComp.data.coverUrl, hdUrl, 'Cloud 详情页第 0ms 即并发开下高清主图');
  await bqComp.loadBouquet(firstItem.id, firstItem.detailKey);
  assert.equal(bqComp.data.similarBouquets.length, 0, '高清主图未触发 load 前暂缓相似推荐抢带宽');

  // 模拟高清主图 load 后：启动相似推荐、220ms 后再清 seed
  bqComp.onCoverImageLoad();
  assert.equal(bqComp.data.hdCoverReady, true);
  assert.equal(bqComp.data.seedCoverUrl, thumbUrl, '淡入未完前保留底层缩略图零闪灰');
  await new Promise((resolve) => setTimeout(resolve, 260));
  assert.equal(bqComp.data.seedCoverUrl, '');
  assert.ok(bqComp.data.similarBouquets.length > 0, '主图就绪后自动拉齐相似推荐');

  // 离屏 Canvas 1:1 水印合成预览与异常绝不回退裸图防线
  const { canvas: wmCanvas } = makeFakeCanvas();
  const prevCreateSelectorQuery = wx.createSelectorQuery;
  const prevPreview = wx.previewImage;
  const prevToast = wx.showToast;
  let lastPreview = null;
  let lastToast = '';
  wx.previewImage = (opts) => { lastPreview = opts; };
  wx.showToast = (opts) => { lastToast = opts.title || ''; };
  wx.createSelectorQuery = () => ({
    in() { return this; },
    select() { return this; },
    fields(_opts, cb) { cb({ node: wmCanvas }); return this; },
    exec() { return this; },
  });
  try {
    await bqComp.onTapHeroImage();
    assert.deepEqual(lastPreview, { urls: ['memory.png'], current: 'memory.png' }, 'Cloud 大图预览必须传入压印水印后的本地临时图');
    assert.notEqual(lastPreview.urls[0], hdUrl, '严禁将无水印云端裸图 URL 传入 previewImage');

    // 合成失败绝不回退裸图 URL
    wmMod.clearWatermarkedPreviewCache();
    lastPreview = null;
    lastToast = '';
    wx.createSelectorQuery = () => ({
      in() { return this; },
      select() { return this; },
      fields(_opts, cb) { cb({ node: null }); return this; },
      exec() { return this; },
    });
    await bqComp.onTapHeroImage();
    assert.equal(lastPreview, null, 'Cloud 离屏水印失败严禁回退裸图 previewImage');
    assert.equal(lastToast, '大图准备失败，请轻点重试');
  } finally {
    if (prevCreateSelectorQuery === undefined) delete wx.createSelectorQuery;
    else wx.createSelectorQuery = prevCreateSelectorQuery;
    wx.previewImage = prevPreview;
    wx.showToast = prevToast;
    wmMod.clearWatermarkedPreviewCache();
    bqComp.detach();
  }
}

async function testCloudRecEngineAndCollections(rel) {
  const recBridge = load('services/rec-bridge');
  const colSvc = load('pkg-tiaohua/services/collection');

  try {
    catalogClient.resetCatalogClientForTest();
    bouquetSvc.resetBouquetCacheForTest();
    store.clear();
    userFs.clear();
    metrics.staticUrlHits.clear();
    metrics.catalogFnCalls.length = 0;
    recBridge.setPersonalizationEnabled(true);
    recBridge.clearRecMemoryState();

    // 1) 冷启首屏红线：listRecommendedBouquetPage 首屏走 firstKey，0 拉 bouquetsIndex 与 manifest
    const fastP1 = await bouquetSvc.listRecommendedBouquetPage({}, null, 12, { sessionId: 501 });
    assert.equal(fastP1.items.length, 12);
    const bouquetsIndexUrl = `${MANIFEST_ORIGIN}/${rel.manifest.indexes.bouquetsKey}`;
    const manifestUrl = `${MANIFEST_ORIGIN}/objects/${rel.version}.json`;
    assert.equal(metrics.staticUrlHits.get(bouquetsIndexUrl) || 0, 0, '推荐流冷启首屏严禁拉取 bouquetsIndex');
    assert.equal(metrics.staticUrlHits.get(manifestUrl) || 0, 0, '推荐流冷启首屏严禁拉取 manifest');
    assert.equal(catalogClient.hasBouquetsIndexInMemory(), false);

    // 2) 空闲预热 prefetchRecAssets() + 第 2 页 pinnedPrefixIds 无缝衔接零重复
    await bouquetSvc.prefetchRecAssets();
    assert.equal(catalogClient.hasBouquetsIndexInMemory(), true, 'prefetchRecAssets 后 bouquetsIndex 必须进内存');
    const p1Ids = fastP1.items.map((b) => b.id);
    const handoffP2 = await bouquetSvc.listRecommendedBouquetPage({}, fastP1.nextCursor, 12, {
      sessionId: 501,
      pinnedPrefixIds: p1Ids,
    });
    assert.equal(handoffP2.items.length, 12);
    assert.ok(handoffP2.items.every((b) => !p1Ids.includes(b.id)), '第 2 页 pinnedPrefixIds 衔接必须零重复');

    // 3) 1,286 束全量推荐锁序翻页：0 重复、0 漏束、0 仿真花；切换 sessionId 首屏焕新
    const seen = new Set();
    let cursor = null;
    let totalSeen = 0;
    let firstPageS2 = [];
    for (let guard = 0; guard < 60; guard += 1) {
      const page = await bouquetSvc.listRecommendedBouquetPage({}, cursor, 30, {
        sessionId: 502,
        preferFastFirstPage: false,
      });
      if (guard === 0) firstPageS2 = page.items.slice(0, 12).map((b) => b.id);
      for (const item of page.items) {
        assert.notEqual(item.materialType, 'artificial', '推荐流严禁混入仿真花');
        assert.equal(seen.has(item.id), false, `全量翻页发现重复花束: ${item.id}`);
        seen.add(item.id);
      }
      totalSeen += page.items.length;
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    assert.equal(totalSeen, rel.manifest.counts.bouquets, `Cloud ${rel.manifest.counts.bouquets} 束全翻必须 0 漏束，实际 ${totalSeen}`);

    const firstPageS3 = (await bouquetSvc.listRecommendedBouquetPage({}, null, 12, {
      sessionId: 503,
      preferFastFirstPage: false,
    })).items.map((b) => b.id);
    assert.notDeepEqual(firstPageS3, firstPageS2, '切换 sessionId 后首屏必须焕新');

    // 4) 5 大专题接入统一引擎：pet 100% 安全、daily 与 festival 0 交集、全集零漏分
    const fetchAllChannel = async (channel, sessionId) => {
      const out = [];
      let offset = 0;
      while (true) {
        const res = await colSvc.listCollectionBouquetPage({ channel, offset, limit: 60 }, { enabled: true, sessionId });
        out.push(...res.items);
        if (!res.hasMore) {
          assert.equal(out.length, res.totalMatched, `专题 ${channel} 翻页总数必须一致`);
          break;
        }
        offset += res.items.length;
      }
      assert.equal(new Set(out.map((b) => b.id)).size, out.length, `专题 ${channel} 翻页必须 0 重复`);
      return out;
    };
    const petAll = await fetchAllChannel('pet', 601);
    assert.ok(petAll.length > 0 && petAll.every((b) => b.materialType === 'fresh' && b.petSafe === true), 'Cloud pet 专题必须 100% fresh && petSafe');
    const dailyAll = await fetchAllChannel('daily', 601);
    const festAll = await fetchAllChannel('festival', 601);
    const dailyIds = new Set(dailyAll.map((b) => b.id));
    assert.ok(festAll.every((b) => !dailyIds.has(b.id)), 'Cloud daily 与 festival 必须严格 0 交集');

    // 5) 关闭个性化开关 + clearLocalCache 保留开关并清除画像/曝光
    recBridge.setPersonalizationEnabled(false);
    store.set(recBridge.REC_PROFILE_KEY, { v: 1 });
    store.set(recBridge.REC_IMPRESSIONS_KEY, { 'bq-1': { c: 1, t: Date.now() } });
    assert.equal(await userSvc.clearLocalCache(), true);
    assert.equal(store.has(recBridge.REC_PROFILE_KEY), false);
    assert.equal(store.has(recBridge.REC_IMPRESSIONS_KEY), false);
    assert.equal(store.get(recBridge.REC_ENABLED_KEY), false);
  } finally {
    recBridge.setPersonalizationEnabled(true);
    recBridge.clearRecMemoryState();
  }
}

async function testCloudFeedbackSubmissionAndDraftPreservation() {
  const feedbackMod = load('pkg-wode/services/feedback.' + extension);
  const origAccount = wx.getAccountInfoSync;
  const origAppBase = wx.getAppBaseInfo;
  const origDevice = wx.getDeviceInfo;
  const origToast = wx.showToast;
  const origCallFunction = wx.cloud.callFunction;
  const feedbackHandler = createUserHandler({
    userRepo: dal.userRepo,
    objectStore,
    rateLimiter: dal.rateLimiter,
    getWXContext: () => wxIdentity,
    expectedAppId: APP_ID,
    envId: ENV_ID,
    privateBucket: PRIV_BUCKET,
    clock,
  });
  const toasts = [];
  const calls = [];
  let forceRateLimit = false;
  wx.getAccountInfoSync = () => ({ miniProgram: { version: '1.0.3', envVersion: 'trial' } });
  wx.getAppBaseInfo = () => ({ SDKVersion: '3.7.0', version: '8.0.50' });
  wx.getDeviceInfo = () => ({ platform: 'ios', brand: 'iPhone', model: 'iPhone 15', system: 'iOS 18.0' });
  wx.showToast = (opts) => { toasts.push(opts); };
  wx.cloud.callFunction = ({ name, data, success, fail }) => {
    if (name === 'flora-user' && data?.op === 'user.feedback.submit') {
      calls.push(data);
      if (forceRateLimit) {
        setImmediate(() => success?.({
          result: { code: 42901, message: '提交太频繁啦，请 1 小时后再试', requestId: 'req_fb_429', data: null },
        }));
        return;
      }
      feedbackHandler(data).then((result) => success?.({ result })).catch(fail);
      return;
    }
    return origCallFunction({ name, data, success, fail });
  };
  try {
    store.clear();
    const fbPage = loadPage('pkg-wode/pages/feedback');
    fbPage.onLoad();
    fbPage.onToggleCategory({ currentTarget: { dataset: { category: 'bug' } } });
    fbPage.onContentInput({ detail: { value: '第一行建议\n第二行补充' } });
    fbPage.onContactInput({ detail: { value: 'wx_cloud_test' } });

    // 1) 42901 限流失败时保留草稿并展示中文频控提示
    forceRateLimit = true;
    await fbPage.onSubmit();
    assert.equal(fbPage.data.submitted, false, '42901 失败不得进入成功态');
    assert.equal(fbPage.data.submitting, false);
    assert.equal(store.get(feedbackMod.FEEDBACK_DRAFT_KEY)?.content, '第一行建议\n第二行补充', '提交失败须保留已写草稿防丢字');
    assert.ok(toasts.some((t) => String(t?.title || '').includes('提交太频繁啦，请 1 小时后再试')), '42901 须展示明确中文频控提示');

    // 2) 正常 Cloud 提交：直连真实 flora-user handler、载荷严格匹配第 1 棒契约、成功后清空草稿
    forceRateLimit = false;
    await fbPage.onSubmit();
    assert.equal(fbPage.data.submitted, true);
    assert.equal(fbPage.data.submittedMode, 'cloud');
    assert.equal(store.has(feedbackMod.FEEDBACK_DRAFT_KEY), false, 'Cloud 提交成功后须清空草稿');
    const lastPayload = calls.at(-1);
    assert.equal(lastPayload.apiVersion, 1);
    assert.equal(lastPayload.op, 'user.feedback.submit');
    assert.equal(lastPayload.input.category, 'bug');
    assert.equal(lastPayload.input.content, '第一行建议 第二行补充');
    assert.equal(lastPayload.input.contact, 'wx_cloud_test');
    assert.equal(lastPayload.input.clientMeta.appVersion, '1.0.3');
    assert.equal(lastPayload.input.clientMeta.platform, 'ios');
    assert.equal(typeof lastPayload.input.clientMeta.recEnabled, 'boolean');

    // 3) clearLocalCache 同步清理未提交反馈草稿
    feedbackMod.saveFeedbackDraft({ category: 'other', content: '待清理草稿', contact: '' });
    assert.equal(store.has(feedbackMod.FEEDBACK_DRAFT_KEY), true);
    assert.equal(await userSvc.clearLocalCache(), true);
    assert.equal(store.has(feedbackMod.FEEDBACK_DRAFT_KEY), false);
  } finally {
    wx.cloud.callFunction = origCallFunction;
    wx.getAccountInfoSync = origAccount;
    wx.getAppBaseInfo = origAppBase;
    wx.getDeviceInfo = origDevice;
    wx.showToast = origToast;
    store.clear();
  }
}

async function testCloudFormTaxonomyAndNoBadForm(rel) {
  catalogClient.resetCatalogClientForTest();
  bouquetSvc.resetBouquetCacheForTest();
  store.clear();
  userFs.clear();
  metrics.staticUrlHits.clear();
  metrics.catalogFnCalls.length = 0;

  // 1) 首屏默认列表 0 拉 bouquetsIndex，0 云函数调用
  const p0 = await bouquetSvc.listRecommendedBouquetPage({}, null, 12, { sessionId: 101 });
  assert.equal(p0.items.length, 12);
  const bIdxUrl = `${MANIFEST_ORIGIN}/${rel.manifest.indexes.bouquetsKey}`;
  assert.equal(metrics.staticUrlHits.get(bIdxUrl) || 0, 0, '推荐首屏严禁提前拉取 bouquetsIndex');
  assert.equal(metrics.catalogFnCalls.length, 0, '推荐首屏 0 云函数调用');

  // 2) 切入一级物理形态与二级细分全走端侧 bouquetsIndex 过滤，绝不调 catalog.page（防 40001 bad_form）
  const bqPage = await bouquetSvc.listRecommendedBouquetPage({ primaryForm: 'bouquet', subForm: 'all' }, null, 12, { sessionId: 102 });
  assert.ok(bqPage.items.length > 0);
  assert.ok(bqPage.items.every(b => bouquetSvc.matchesPrimaryAndSubForm(b, 'bouquet', 'all')));
  assert.equal(metrics.catalogFnCalls.length, 0, '一级容器筛选 0 云函数调用，绝不触发 40001 bad_form');

  const handheldPage = await bouquetSvc.listRecommendedBouquetPage({ primaryForm: 'bouquet', subForm: 'handheld' }, null, 12, { sessionId: 103 });
  assert.ok(handheldPage.items.every(b => bouquetSvc.matchesPrimaryAndSubForm(b, 'bouquet', 'handheld')));
  assert.equal(metrics.catalogFnCalls.length, 0, '二级细分筛选 0 云函数调用');

  // 3) 防空桶校验：Cloud 24 束索引 <= 50 展示花束非空二级；>50 严格要求同级 >=2 子类各自 >=4
  const mockTabs = await bouquetSvc.listVisibleSubFormTabs('bouquet');
  assert.ok(mockTabs.length >= 2 && mockTabs[0].id === 'all');
  const synth = [
    ...Array.from({ length: 12 }, (_, i) => ({ ...bqPage.items[0], id: 'c-bh-' + i, form: 'mini-bouquet', sizeTier: 'handheld' })),
    ...Array.from({ length: 25 }, (_, i) => ({ ...bqPage.items[0], id: 'c-bs-' + i, form: 'korean-bouquet', sizeTier: 'standard' })),
    ...Array.from({ length: 6 }, (_, i) => ({ ...bqPage.items[0], id: 'c-bg-' + i, form: 'french-bouquet', sizeTier: 'grand' })),
    ...Array.from({ length: 10 }, (_, i) => ({ ...bqPage.items[0], id: 'c-kh-' + i, form: 'hand-basket' })),
    { ...bqPage.items[0], id: 'c-ko-1', form: 'table-vase', shortName: '开业花架', subForm: 'basket-opening' },
  ];
  assert.deepEqual(bouquetSvc.getVisibleSubFormTabs('bouquet', synth).map(t => t.id), ['all', 'handheld', 'standard', 'grand']);
  assert.deepEqual(bouquetSvc.getVisibleSubFormTabs('hand-basket', synth), [], 'Cloud 大库下开业花篮 <4 自动隐藏');
}

async function main() {
  try {
    checkMiniUi(MP_ROOT, extension);
    await testConfigAndSingleInit();
    console.log('✓ [Cloud] configGuardAndSingleInit');

    const rel24 = await test24And1298PaginationAndParity();
    console.log('✓ [Cloud] pagination24And1298ParityAnd40903');

    await testDegradedMode(rel24);
    console.log('✓ [Cloud] degradedReadOnlyMode');

    await testSpeedDetailKeyFileCacheAndWatermark(rel24);
    console.log('✓ [Cloud] speedDetailKeyFileCacheAndWatermark');

    await testCloudRecEngineAndCollections(rel24);
    console.log('✓ [Cloud] cloudRecEngineAndCollections');

    await testCloudFormTaxonomyAndNoBadForm(rel24);
    console.log('✓ [Cloud] cloudFormTaxonomyAndNoBadForm');

    const { capRel, cloudAvatarKey } = await testIdentitySecurityConcurrencyAndUserFlows(rel24);
    console.log('✓ [Cloud] identityConcurrency199Plus2AndUserFlows');

    await testMediaAndCanvas2DLoader(capRel, cloudAvatarKey);
    console.log('✓ [Cloud] mediaSecurityAndCanvas2DLoader');

    await testCloudLegalAndCompliance();
    assert.ok([...store.keys()].some(k => k.startsWith('flora_cat_ptr_')));
    assert.equal(await userSvc.clearLocalCache(), true);
    assert.ok(![...store.keys()].some(k => k.startsWith('flora_cat_')));
    console.log('✓ [Cloud] cloudLegalCopyAndPersonalSubjectCompliance');

    await testCloudFeedbackSubmissionAndDraftPreservation();
    console.log('✓ [Cloud] cloudFeedbackSubmissionAndDraftPreservation');

    await testOverlayStage2AndPackPlaceholderGuard(capRel);
    console.log('✓ [Cloud] overlayStage2AndPackPlaceholderGuard');
  } finally {
    Date.now = realDateNow;
  }
}

main().catch((err) => {
  console.error('✖ [Cloud] 自检失败:', err);
  process.exitCode = 1;
});
