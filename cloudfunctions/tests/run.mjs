#!/usr/bin/env node
/**
 * Flora CloudBase Phase A 全量离线契约测试与故障注入套件（npm run test:cloudbase）
 *
 * 零网络、零真实云端写入、零修改 Studio 运行目录、零硬编码本机路径。
 * 覆盖：
 * 1. 共享纯算法核心与小程序 24 束 / 63 单花金样本 100% 逐 ID 对齐；
 * 2. PostgreSQL schema.sql 安全红线静态审计；
 * 3. 双引擎 DAL 统一契约测试（memory / document[classic] / document[pgdoc] / postgres[mockPool]）；
 * 4. 三组独立云函数隔离、199+2 并发上限、幂等重放/冲突、乐观锁、60s 单次撤销、跨账号越权、恶意输入/头像拦截；
 * 5. sync-cloudbase.mjs 负例拦截（隔离临时副本注入 124 缺 QA 单花 + 相思梅错标签 + 24 束无签核）与固定签核快照 + migration-approvals-initial-24.json 只读 --dry-run 退出 0 / 0 阻断验收；
 * 6. 隔离 381+24 干净快照全链路（首传 → 重复 0 上传 → 改文案 0 媒体上传 → 改单图仅传 2 衍生图）与全套故障/攻击注入。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

import {
  buildSimilarBouquetsIndex,
  buildSpeciesBouquetIndex,
  computeRelaxedSceneQuery,
  filterSpeciesBySeason,
  resolveBouquetColorFamily,
  scoreRecipientMatch,
  matchScenePickerBouquets,
  pickSimilarBouquets,
  queryAndRankBouquets,
  querySpeciesList,
  rankBouquetsForShelf,
} from '../../workbench/shared/catalog-algo.mjs';
import { PET_DB_DIGEST } from '../../workbench/shared/pet-revision.mjs';
import { PET_SAFETY_DB } from '../../workbench/shared/pet-safety.mjs';
import { deriveBouquetFields } from '../../workbench/shared/schema.mjs';
import { QA_RULES_DIGEST, runAutoQA, runSpeciesAutoQa } from '../../workbench/server/auto-qa.mjs';

import { ERROR_CODES } from '../_shared/errors.mjs';
import { createFeedbackAdminDal } from '../_shared/dal/feedback-admin-dal.mjs';
import { createFloraDal } from '../_shared/dal/factory.mjs';
import { createDocumentCatalogRepo, createMockCloudBaseDocClient } from '../_shared/dal/document.mjs';
import { createMemoryObjectStore, createMemoryUserRepo } from '../_shared/dal/memory.mjs';
import { createMockPostgresPool } from '../_shared/dal/postgres.mjs';
import { createPostgresUserRepo } from '../_shared/dal/pg-user.mjs';
import { getOrCreatePgPool, config as runtimeConfig } from '../_shared/runtime/base.mjs';
import { withPgTransaction } from '../_shared/dal/transaction.mjs';
import { mapWithConcurrency, storageConcurrency } from '../_shared/concurrency.mjs';
import { withBuildOutput } from '../../scripts/build-output.mjs';
import { encodeEvidence, markBatch } from '../_shared/publish-batches.mjs';
import { deterministicDocKey, sha256Hex } from '../_shared/validation-core.mjs';
import { createPublishService } from '../_shared/publish-service.mjs';
import { validateAndSanitizeAvatarImage } from '../_shared/image-sanitize.mjs';
import { createCloudBaseObjectStore } from '../_shared/runtime/cloudbase-storage.mjs';
import {
  createDocumentRateLimiter,
  createPersistentRateLimiter,
  createPostgresRateLimiter,
} from '../_shared/runtime/rate-limiter.mjs';
import {
  bootstrapUserRuntime,
  buildPgPoolOptions,
  createRuntimeVerifyAdminCaller,
  createRuntimeWXContextResolver,
  wrapRealDocumentDbClient,
} from '../_shared/runtime/bootstrap.mjs';
import { createCatalogHandler } from '../flora-catalog/handler.mjs';
import { createPublishHandler } from '../flora-catalog-publish/handler.mjs';
import { createUserHandler } from '../flora-user/handler.mjs';

import { resolveDatabaseDeps, resetRuntimeCachesForTest } from '../_shared/runtime/base.mjs';
import { bootstrapCatalogRuntime, bootstrapPublishRuntime } from '../_shared/runtime/bootstrap.mjs';
import { createDocReader } from '../_shared/dal/doc-read.mjs';
import { readDocument } from '../_shared/dal/doc-get.mjs';
import { writableStorageV2 } from '../_shared/runtime/storage-v2-write.mjs';
import { assertV2Bundle, buildAllCloudFunctions } from '../../scripts/build-cloudfunctions.mjs';
import { resolveRepoRoot } from '../../tools/asset-pipeline/lib/paths.mjs';
import {
  computeBouquetApprovalFingerprint,
  recomputeCanonicalQaDigest,
} from '../../tools/asset-pipeline/lib/cloudbase-pack.mjs';
import {
  createCloudbaseAdminTransport,
  loadRepoDotEnv,
  parseDotEnvText, canonicalCosPut, signTc3Request,
  resolveCloudbaseTransportConfig,
} from '../../tools/asset-pipeline/lib/cloudbase-transport.mjs';
import { parseSyncCliArgs, publishBundle, runSyncCloudbase, loadOptionalJsonFile } from '../../tools/asset-pipeline/cli/sync-cloudbase.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolveRepoRoot();
const APP_ID = 'wx4b648e2f9b410591';
const ENV_ID = 'flora-offline-test';
const PRIVATE_BUCKET = 'flora-private-bucket';

const results = [];
async function runTest(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    const ms = Date.now() - t0;
    results.push({ name, ok: true, ms });
    console.log(`✓ ${name} (${ms}ms)`);
  } catch (error) {
    results.push({ name, ok: false, error: error.stack || error.message });
    console.error(`✖ ${name}: ${error.message}`);
  }
}

function makeTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `flora-cb-test-${prefix}-`)));
}

/**
 * 仅用 TypeScript AST 只读解析本地 Mock 样本（不 import/require 客户端代码，遵循分层守卫）
 */
function parseMockGoldenFixtures() {
  const mockDir = path.join(REPO_ROOT, 'miniprogram', 'mock');
  const decls = new Map();
  for (const file of ['species.ts', 'bouquets.ts', 'scene-picker.ts']) {
    const full = path.join(mockDir, file);
    const sf = ts.createSourceFile(file, fs.readFileSync(full, 'utf8'), ts.ScriptTarget.Latest);
    for (const stmt of sf.statements) {
      if (ts.isVariableStatement(stmt)) {
        for (const d of stmt.declarationList.declarations) {
          decls.set(d.name.text, d.initializer);
        }
      }
    }
  }

  let speciesById = null;
  function evalExpr(expr) {
    if (!expr) return undefined;
    if (ts.isAsExpression(expr) || ts.isSatisfiesExpression?.(expr) || ts.isParenthesizedExpression(expr)) {
      return evalExpr(expr.expression);
    }
    if (ts.isStringLiteralLike(expr)) return expr.text;
    if (ts.isNumericLiteral(expr)) return Number(expr.text);
    if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.MinusToken) {
      return -evalExpr(expr.operand);
    }
    if (expr.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (expr.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (expr.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isArrayLiteralExpression(expr)) return expr.elements.map(evalExpr);
    if (ts.isObjectLiteralExpression(expr)) {
      const obj = {};
      for (const prop of expr.properties) {
        if (ts.isPropertyAssignment(prop)) {
          const key = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : prop.name.getText();
          obj[key] = evalExpr(prop.initializer);
        }
      }
      return obj;
    }
    if (ts.isIdentifier(expr) && decls.has(expr.text)) {
      return evalExpr(decls.get(expr.text));
    }
    if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === 'buildSpeciesStem') {
      const spId = evalExpr(expr.arguments[0]);
      const cfg = evalExpr(expr.arguments[1]);
      const sp = speciesById.get(spId);
      return {
        id: cfg.id,
        speciesId: sp.id,
        stepIndex: cfg.stepIndex,
        role: cfg.role,
        roleLabel: cfg.roleLabel,
        isMain: cfg.role === 'main',
        name: sp.name,
        latin: sp.latin,
        imageKey: sp.imageKey,
        orb: sp.orb,
        season: sp.season,
        vaseLife: sp.vaseLife,
        careDifficulty: sp.careDifficulty,
        scent: sp.scent,
        petSafe: sp.petSafe,
        petLabel: sp.petLabel,
        meaning: sp.meaning,
        altText: sp.alternatives.map((a) => a.name).join(' / '),
        alternatives: sp.alternatives,
        careSteps: sp.careSteps,
        relatedBouquetIds: sp.relatedBouquetIds,
      };
    }
    throw new Error(`Unsupported AST node kind=${expr.kind}`);
  }

  const species = evalExpr(decls.get('MOCK_SPECIES'));
  speciesById = new Map(species.map((s) => [s.id, s]));
  const bouquets = evalExpr(decls.get('MOCK_BOUQUETS'));
  const recipientAffinity = evalExpr(decls.get('RECIPIENT_AFFINITY'));
  const vibeAffinity = evalExpr(decls.get('VIBE_AFFINITY'));
  const defaultOrder = evalExpr(decls.get('DEFAULT_PICKER_ORDER'));
  return { species, bouquets, recipientAffinity, vibeAffinity, defaultOrder };
}

/**
 * 构建一份小型合法静态目录对象包用于双引擎 DAL / 云函数测试（含 210 束以满足 199+2 并发上限测试）
 */
function buildSyntheticCatalogBundle(bouquetCount = 205, tag = 'v1', extraDetail = () => ({})) {
  const objectStoreSeed = [];
  const makeObj = (payload) => {
    const buf = Buffer.from(JSON.stringify(payload), 'utf8');
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const key = `objects/${sha256}.json`;
    objectStoreSeed.push({ key, sha256, bytes: buf.length, contentType: 'application/json', buffer: buf });
    return { key, sha256, bytes: buf.length, contentType: 'application/json' };
  };

  const thumbHash = crypto.createHash('sha256').update(`thumb-${tag}`).digest('hex');
  const mainHash = crypto.createHash('sha256').update(`main-${tag}`).digest('hex');
  const thumbKey = `objects/${thumbHash}.webp`;
  const mainKey = `objects/${mainHash}.jpg`;
  const thumbBuf = Buffer.from(`RIFF0000WEBP-${tag}`);
  const mainBuf = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`JPEG-${tag}`)]);
  objectStoreSeed.push({
    key: `objects/${crypto.createHash('sha256').update(thumbBuf).digest('hex')}.webp`,
    sha256: crypto.createHash('sha256').update(thumbBuf).digest('hex'),
    bytes: thumbBuf.length,
    contentType: 'image/webp',
    buffer: thumbBuf,
  });
  objectStoreSeed.push({
    key: `objects/${crypto.createHash('sha256').update(mainBuf).digest('hex')}.jpg`,
    sha256: crypto.createHash('sha256').update(mainBuf).digest('hex'),
    bytes: mainBuf.length,
    contentType: 'image/jpeg',
    buffer: mainBuf,
  });
  const realThumbKey = objectStoreSeed[0].key;
  const realMainKey = objectStoreSeed[1].key;

  const speciesDetail = {
    id: 'rose-pink',
    category: 'cut-flower',
    name: '粉玫瑰',
    latin: 'Rosa hybrida',
    vibe: '柔粉花瓣',
    shortMeta: '四季',
    meaningShort: '温柔偏爱',
    thumbImageKey: realThumbKey,
    imageKey: realMainKey,
    orb: ['#F298B8', '#FCE6ED', '#79AE7A'],
    season: '四季常供',
    peakMonths: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    longLasting: true,
    vaseLife: '7–10天',
    careDifficulty: '日常照料',
    scent: '极清淡花香',
    petSafe: true,
    petLabel: '对猫狗友好',
    tags: ['romantic'],
    genus: 'Rosa',
    bouquetCount,
    meaning: '温柔与偏爱',
    story: '柔和层叠的粉玫瑰适合日常与纪念日。',
    giftFor: ['恋人', '闺蜜'],
    careSteps: ['斜剪根部', '每日换水', '避开直晒'],
    buyingTips: ['选花苞紧实'],
    rescueTips: ['深水醒花'],
    vaseStyling: '配白瓷直筒瓶',
    alternatives: [{ name: '洋桔梗', hex: '#F6CEDB' }],
    relatedBouquetIds: Array.from({ length: bouquetCount }, (_, i) => `bq-${i + 1}`),
  };
  const spObj = makeObj(speciesDetail);
  const speciesSummary = {
    id: speciesDetail.id,
    category: speciesDetail.category,
    name: speciesDetail.name,
    latin: speciesDetail.latin,
    vibe: speciesDetail.vibe,
    shortMeta: speciesDetail.shortMeta,
    meaningShort: speciesDetail.meaningShort,
    thumbImageKey: realThumbKey,
    imageKey: realMainKey,
    orb: speciesDetail.orb,
    season: speciesDetail.season,
    peakMonths: speciesDetail.peakMonths,
    longLasting: true,
    vaseLife: speciesDetail.vaseLife,
    careDifficulty: speciesDetail.careDifficulty,
    scent: speciesDetail.scent,
    petSafe: true,
    petLabel: speciesDetail.petLabel,
    tags: speciesDetail.tags,
    genus: speciesDetail.genus,
    bouquetCount,
    detailKey: spObj.key,
  };

  const bouquetSummaries = [];
  const bouquetMembers = [];
  for (let i = 1; i <= bouquetCount; i += 1) {
    const id = `bq-${i}`;
    const isDried = i === bouquetCount;
    const materialType = isDried ? 'dried-preserved' : 'fresh';
    const petSafe = !isDried && i % 2 === 1;
    const form = i % 2 === 0 ? 'basket' : 'bouquet';
    const detail = {
      ...extraDetail(i),
      id,
      shortName: `柔粉花束${i}`,
      name: `柔粉玫瑰花束 ${i} (${tag})`,
      stemsSummary: '粉玫瑰',
      thumbImageKey: realThumbKey,
      coverImageKey: realMainKey,
      form,
      materialType,
      speciesIds: ['rose-pink'],
      mainSpeciesIds: ['rose-pink'],
      subFilters: ['gentle', 'gift'],
      orb: ['#F298B8', '#FCE6ED', '#79AE7A'],
      toneLabel: '柔粉奶白',
      badgeText: '经典温柔',
      badgeTone: 'blush',
      dailyLight: i % 3 === 0,
      petSafe,
      seasonMask: 15,
      clusterKey: `${form}::rose-pink`,
      shelfTier: i <= 5 ? 'primary' : 'variant',
      sizeSpec: '高约38cm',
      vaseLife: '7天',
      recipeSummary: { main: '粉玫瑰', secondary: '', foliage: '' },
      defaultGreeting: '愿今日好心情',
      stems: [
        {
          id: `${id}-rose-1`,
          speciesId: 'rose-pink',
          stepIndex: '①',
          role: 'main',
          roleLabel: '主花',
          isMain: true,
          name: '粉玫瑰',
          latin: 'Rosa hybrida',
          thumbImageKey: realThumbKey,
          imageKey: realMainKey,
          orb: ['#F298B8', '#FCE6ED', '#79AE7A'],
          season: '四季',
          vaseLife: '7天',
          careDifficulty: '日常照料',
          scent: '极清淡花香',
          petSafe: true,
          petLabel: '对猫狗友好',
          meaning: '温柔',
          altText: '洋桔梗',
          alternatives: [{ name: '洋桔梗', hex: '#F6CEDB' }],
          careSteps: ['斜剪根部'],
          relatedBouquetIds: [id],
        },
      ],
    };
    const bObj = makeObj(detail);
    bouquetSummaries.push({
      id: detail.id,
      shortName: detail.shortName,
      name: detail.name,
      stemsSummary: detail.stemsSummary,
      thumbImageKey: detail.thumbImageKey,
      coverImageKey: detail.coverImageKey,
      form: detail.form,
      materialType: detail.materialType,
      speciesIds: detail.speciesIds,
      mainSpeciesIds: detail.mainSpeciesIds,
      subFilters: detail.subFilters,
      orb: detail.orb,
      toneLabel: detail.toneLabel,
      badgeText: detail.badgeText,
      badgeTone: detail.badgeTone,
      dailyLight: detail.dailyLight,
      petSafe: detail.petSafe,
      seasonMask: detail.seasonMask,
      clusterKey: detail.clusterKey,
      shelfTier: detail.shelfTier,
      detailKey: bObj.key,
    });
    bouquetMembers.push({ id, detailKey: bObj.key, materialType, petSafe });
  }

  const firstObj = makeObj({ items: bouquetSummaries.slice(0, 12), total: bouquetSummaries.length });
  const bouquetsIdxObj = makeObj({ items: bouquetSummaries });
  const speciesIdxObj = makeObj({ items: [speciesSummary] });
  const similarIdxObj = makeObj(buildSimilarBouquetsIndex(bouquetSummaries, 4));
  const spBqIdxObj = makeObj(buildSpeciesBouquetIndex(bouquetSummaries));
  const sceneCfgObj = makeObj({
    recipientAffinity: { lover: ['bq-1', 'bq-2', 'bq-3'] },
    vibeAffinity: { fresh: ['bq-1', 'bq-2', 'bq-3'] },
    defaultOrder: ['bq-1', 'bq-2', 'bq-3'],
  });

  const manifest = {
    schemaVersion: 1,
    algorithmVersion: 1,
    petDigest: PET_DB_DIGEST,
    firstKey: firstObj.key,
    indexes: {
      bouquetsKey: bouquetsIdxObj.key,
      speciesKey: speciesIdxObj.key,
      similarKey: similarIdxObj.key,
      speciesBouquetKey: spBqIdxObj.key,
      sceneConfigKey: sceneCfgObj.key,
    },
  };
  const manifestObj = makeObj(manifest);
  const approvalDigest = crypto.createHash('sha256').update(`approval-${manifestObj.sha256}`).digest('hex');

  return {
    version: manifestObj.sha256,
    manifestKey: manifestObj.key,
    firstKey: firstObj.key,
    petDigest: PET_DB_DIGEST,
    approvalDigest,
    objects: objectStoreSeed,
    objectMeta: objectStoreSeed.map(({ key, sha256, bytes, contentType }) => ({ key, sha256, bytes, contentType })),
    members: {
      bouquets: bouquetMembers,
      species: [{ id: 'rose-pink', detailKey: spObj.key, petSafe: true }],
    },
  };
}

const adminEnv = { FLORA_PUBLISH_ALLOWED_PRINCIPALS: 'ops-publisher' };
const verifyAdminCaller = createRuntimeVerifyAdminCaller({ env: adminEnv });
const avatarPipeline = {
  allowCustomAvatar: true,
  reviewAvatar: async () => true,
  reencodeAvatar: bytes => execFileSync('python3', ['-c', `
import sys, io
from PIL import Image
im = Image.open(io.BytesIO(sys.stdin.buffer.read()))
assert im.width * im.height <= 2048**2
im.thumbnail((512,512))
im.convert('RGB').save(sys.stdout.buffer, 'JPEG')
`], { input: bytes, maxBuffer: 2097152 }),
};

function planFor(b) {
  return { env: ENV_ID, expectedEpoch: 0, version: b.version, manifestKey: b.manifestKey, firstKey: b.firstKey,
    petDigest: b.petDigest, approvalDigest: b.approvalDigest, speciesN: b.members.species.length,
    bouquetN: b.members.bouquets.length, objects: b.objectMeta, members: b.members };
}

async function promoteAll(service, version, expectedEpoch, offset = 0) {
  let result;
  do {
    result = await service.promote({ env: ENV_ID, expectedEpoch, version, offset });
    assert.ok(result.nextOffset > offset);
    offset = result.nextOffset;
  } while (!result.done);
}

function makeIamContext() {
  return { iamAuth: { verifiedByPlatform: true, channel: 'tcb-iam-admin', principal: 'ops-publisher' } };
}

function makeWxContext(openId, { appId = APP_ID, env = ENV_ID, source = 'wx_client' } = {}) {
  return () => ({ OPENID: openId, APPID: appId, ENV: env, SOURCE: source });
}

function makeTestJpegBuffer(width = 64, height = 64, rgb = [246, 246, 248], center = [220, 120, 150]) {
  const b64 = execFileSync(
    'python3',
    [
      '-c',
      `
import base64, io, json, sys
from PIL import Image, ImageDraw
cfg = json.loads(sys.argv[1])
im = Image.new("RGB", (cfg["w"], cfg["h"]), tuple(cfg["bg"]))
d = ImageDraw.Draw(im)
d.ellipse([cfg["w"]*0.25, cfg["h"]*0.25, cfg["w"]*0.75, cfg["h"]*0.75], fill=tuple(cfg["center"]))
buf = io.BytesIO()
im.save(buf, format="JPEG", quality=90)
sys.stdout.write(base64.b64encode(buf.getvalue()).decode("ascii"))
`,
      JSON.stringify({ w: width, h: height, bg: rgb, center }),
    ],
    { encoding: 'utf8' },
  );
  return Buffer.from(b64, 'base64');
}

// =========================================================================
// 1. 共享纯算法核心与小程序 24 束 / 63 单花金样本 100% 逐 ID 对齐
// =========================================================================
await runTest('1. Shared catalog-algo matches miniprogram 24 bouquets & 63 species golden IDs 100%', () => {
  const { species, bouquets, recipientAffinity, vibeAffinity, defaultOrder } = parseMockGoldenFixtures();
  assert.equal(bouquets.length, 24);
  assert.equal(species.length, 63);

  // 货架排序（strict=true & false）确定性、零重复、零漏项
  const rankedStrict = rankBouquetsForShelf(bouquets, { strictClusterCap: true });
  const rankedRelaxed = rankBouquetsForShelf(bouquets, { strictClusterCap: false });
  assert.equal(rankedStrict.length, 24);
  assert.equal(rankedRelaxed.length, 24);
  assert.equal(new Set(rankedStrict.map((b) => b.id)).size, 24);
  assert.deepEqual(
    rankedStrict.map((b) => b.id),
    rankBouquetsForShelf(bouquets, { strictClusterCap: true }).map((b) => b.id),
  );
  // 仿真花自动隔离
  const withArtificial = [...bouquets, { ...bouquets[0], id: 'fake-art', materialType: 'artificial' }];
  assert.equal(rankBouquetsForShelf(withArtificial, { strictClusterCap: true }).length, 24);

  // 相似推荐：全部 24 束无自身、无重复、最多 4 条
  for (const b of bouquets) {
    const sims = pickSimilarBouquets(b.id, bouquets, 4);
    assert.equal(sims.length, 4);
    assert.ok(!sims.some((s) => s.id === b.id), `similar must exclude self (${b.id})`);
    assert.equal(new Set(sims.map((s) => s.id)).size, 4);
  }

  // 场景快选：零 AI 字样 + 养宠硬过滤 + 安全空态
  const resLoverPet = matchScenePickerBouquets(
    { recipient: 'lover', vibe: 'fresh', form: 'all', petSafeOnly: true },
    bouquets,
    species,
    { recipientAffinity, vibeAffinity, defaultOrder },
  );
  assert.ok(resLoverPet.items.length > 0);
  for (const rec of resLoverPet.items) {
    assert.equal(rec.bouquet.petSafe, true);
    assert.doesNotMatch(rec.matchReason, /AI|人工智能|大模型/i);
  }
  // 反向倒排索引计数与逐束 speciesIds 一致
  const idx = buildSpeciesBouquetIndex(bouquets);
  for (const sp of species) {
    const expected = bouquets.filter((b) => b.speciesIds.includes(sp.id)).map((b) => b.id);
    assert.deepEqual(idx.speciesToBouquetIds[sp.id] || [], expected);
    assert.equal(idx.counts[sp.id] || 0, expected.length);
  }

  // 时令筛选
  const hot = filterSpeciesBySeason(species, 'hot');
  assert.ok(hot.length >= 6);
  const evergreen = filterSpeciesBySeason(species, 'evergreen');
  assert.ok(evergreen.length > 0);
});

await runTest('降级养宠检索只接受布尔真值，纯意图命中全集，组合词保留花名', () => {
  const { bouquets, species } = parseMockGoldenFixtures();
  const ids = items => items.map(item => item.id).sort();
  for (const [items, query] of [
    [bouquets, (pool, keyword) => queryAndRankBouquets(pool, { keyword }, species)],
    [species, (pool, keyword) => querySpeciesList(pool, { keyword })],
  ]) {
    const pool = [...items, ...[false, undefined, 1, 'true'].map((petSafe, i) => ({
      ...items[0], id: 'unsafe-' + i, name: '猫狗友好 玫瑰', petLabel: '猫狗安全', petSafe,
    }))];
    const safe = pool.filter(item => item.petSafe === true);
    assert.ok(safe.length);
    for (const term of ['猫狗', '养宠友好', '猫狗安全', '猫狗友好', '养宠', '宠物友好', '宠物安全']) {
      assert.deepEqual(ids(query(pool, term)), ids(safe), term);
    }
    const roses = query(safe, '玫瑰');
    assert.ok(roses.length && roses.length < safe.length);
    assert.deepEqual(ids(query(pool, '猫狗 玫瑰')), ids(roses));
    assert.deepEqual(ids(query(pool, '养宠友好玫瑰')), ids(roses));
  }
});

await runTest('1.1 空亲和表下的对象评分、主花真色与偏好硬过滤', () => {
  const { species, bouquets } = parseMockGoldenFixtures();
  const speciesMap = new Map(species.map(sp => [sp.id, sp]));
  const catalog = [...bouquets, { ...bouquets[0], id: 'art', materialType: 'artificial', petSafe: true }];
  const run = query => matchScenePickerBouquets({ limit: 100, ...query }, catalog, species, {});
  const ids = result => result.items.map(rec => rec.bouquet.id);
  const first = new Set();
  for (const recipient of ['lover', 'elder', 'friend', 'male', 'self']) {
    const result = run({ recipient });
    assert.equal(result.totalMatched, 24);
    assert.deepEqual(new Set(ids(result)), new Set(bouquets.map(b => b.id)));
    first.add(ids(result).slice(0, 3).join(','));
    assert.ok(!('greetingPool' in result));
    for (const rec of result.items) {
      assert.ok(rec.matchReason.length > 0 && rec.matchReason.length <= 16);
      assert.doesNotMatch(rec.matchReason, /AI|人工智能|大模型|贺卡|greeting|祝福语|[\r\n]/i);
    }
  }
  assert.equal(first.size, 5);
  assert.deepEqual(run({ recipient: 'mom' }), run({ recipient: 'elder' }));
  assert.equal(run({ vibe: 'cool' }).totalMatched, 24);
  const probe = { ...bouquets[0], mainSpeciesIds: ['main'], speciesIds: ['other', 'main'], orb: ['#121212'] };
  const flowers = new Map([['main', { orb: ['#94A8D8'], giftFor: ['送长辈'] }]]);
  assert.equal(resolveBouquetColorFamily(probe, flowers), 'cool');
  assert.ok(scoreRecipientMatch(probe, 'elder', flowers) >
    scoreRecipientMatch(probe, 'elder', new Map([['main', { orb: ['#94A8D8'] }]])));
  const grouped = [];
  for (const colorFamily of ['pink', 'cream', 'peach', 'crimson', 'cool', 'green']) {
    const result = run({ colorFamily });
    assert.ok(result.totalMatched > 0);
    assert.ok(result.items.every(item => item.colorFamily === colorFamily));
    grouped.push(...ids(result));
  }
  assert.deepEqual(grouped.sort(), bouquets.map(b => b.id).sort());
  for (const [key, expected] of [
    ['petSafeOnly', b => b.petSafe === true],
    ['longLastingOnly', b => b.subFilters.includes('long')],
    ['mildScentOnly', b => {
      const scents = b.speciesIds.map(id => speciesMap.get(id).scent);
      return scents.some(t => /无明显香味|几乎无香|极清淡|极清雅|无香|极淡/.test(t))
        && !scents.some(t => /浓郁|甜润|清冽森林/.test(t));
    }],
  ]) {
    assert.deepEqual(ids(run({ [key]: true, shuffleSeed: 4 })).sort(), bouquets.filter(expected).map(b => b.id).sort());
  }
  assert.deepEqual(run({ vibe: 'mild', mildScentOnly: false }), run({ mildScentOnly: true }));
  const unsafe = [{ ...probe, petSafe: 1 }, { ...probe, petSafe: 'true' }, { ...probe, petSafe: false }];
  assert.equal(matchScenePickerBouquets({ petSafeOnly: true }, unsafe, species).totalMatched, 0);
});

await runTest('1.2 近分交错、种子换序与分页无重漏，放宽时锁定养宠条件', () => {
  const { species, bouquets } = parseMockGoldenFixtures();
  const catalog = Array.from({ length: 36 }, (_, i) => ({
    ...bouquets[0], id: 'sample-' + i, petSafe: true, clusterKey: 'cluster-' + Math.floor(i / 3),
    mainSpeciesIds: [species[Math.floor(i / 3) % 4].id],
    wrappingPalette: i < 6 ? 'dark-black' : 'cream-white',
  }));
  const run = query => matchScenePickerBouquets({ petSafeOnly: true, ...query }, catalog, species, {});
  const first = run({});
  assert.deepEqual([first.items.length, first.offset, first.limit, first.totalMatched, first.hasMore], [12, 0, 12, 36, true]);
  assert.equal(new Set(first.items.map(r => r.bouquet.clusterKey)).size, 12);
  assert.notEqual(first.items[0].bouquet.mainSpeciesIds[0], first.items[1].bouquet.mainSpeciesIds[0]);
  assert.notEqual(first.items[0].bouquet.wrappingPalette, first.items[1].bouquet.wrappingPalette);
  const full = run({ shuffleSeed: 8, limit: 36 });
  assert.notDeepEqual(first.items, full.items.slice(0, 12));
  assert.equal(new Set(full.items.map(r => r.bouquet.id)).size, 36);
  const pages = [0, 7, 14, 21, 28, 35].map(offset => run({ offset, limit: 7, shuffleSeed: 8 }));
  assert.deepEqual(pages.flatMap(page => page.items), full.items);
  assert.equal(pages.at(-1).hasMore, false);
  assert.deepEqual(run({ offset: 37 }), { items: [], totalMatched: 36, offset: 37, limit: 12, hasMore: false });

  let query = Object.freeze({ recipient: 'mom', form: 'basket', longLastingOnly: true, mildScentOnly: true,
    vibe: 'mild', colorFamily: 'green', petSafeOnly: true, offset: 12 });
  assert.equal(computeRelaxedSceneQuery(query, 1), query);
  for (const change of [{ form: 'all' }, { longLastingOnly: false }, { mildScentOnly: false, vibe: '' },
    { colorFamily: '' }, { recipient: '' }]) {
    const next = computeRelaxedSceneQuery(query, 0);
    assert.deepEqual(next, { ...query, offset: 0, ...change });
    assert.equal(next.petSafeOnly, true);
    query = next;
  }
  assert.equal(computeRelaxedSceneQuery(query, 0), query);
  assert.equal(computeRelaxedSceneQuery({ form: 'mini', petSafeOnly: false }).petSafeOnly, false);
});

// =========================================================================
// 2. PostgreSQL schema.sql 红线静态审计 + 公开函数包物理隔离审计
// =========================================================================
await runTest('2. PostgreSQL schema.sql & flora-catalog physical isolation security audit', () => {
  const sql = fs.readFileSync(path.join(THIS_DIR, '..', '_shared', 'dal', 'schema.sql'), 'utf8');
  assert.match(sql, /CHECK \(bucket IN \('read', 'write', 'avatar', 'feedback'\)\)/);
  assert.match(sql, /user_feedback FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /user_feedback FOR INSERT TO flora_user_app\s+WITH CHECK \(openid = nullif/);
  assert.match(sql, /GRANT SELECT, UPDATE \(status, dev_note, updated_at\) ON flora.user_feedback TO flora_catalog_publisher/);
  assert.doesNotMatch(sql, /GRANT [^;]*DELETE[^;]*flora\.user_feedback|GRANT [^;]*SELECT[^;]*flora\.user_feedback TO flora_user_app/);
  assert.match(sql, /CREATE SCHEMA IF NOT EXISTS flora;/);
  assert.match(sql, /REVOKE ALL ON SCHEMA flora FROM PUBLIC;/);
  assert.match(sql, /flora_catalog_reader/);
  assert.match(sql, /flora_catalog_publisher/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS flora\.publish_pages/);
  assert.doesNotMatch(sql, /GRANT [^;]*flora\.publish_pages[^;]* TO (flora_catalog_reader|flora_user_app)/);
  assert.match(sql, /GRANT SELECT ON flora.live_head,[^;]*TO flora_catalog_publisher/);
  assert.doesNotMatch(sql, /GRANT [^;]*flora\.releases[^;]* TO flora_catalog_reader/);
  assert.match(sql, /GRANT DELETE ON flora.saved_bouquets, flora.user_undos TO flora_user_app/);
  assert.match(sql, /CREATE TRIGGER protect_release/);
  assert.match(sql, /GRANT UPDATE \(hits\) ON flora.rate_limits TO flora_user_app/);
  assert.match(sql, /flora_user_app/);
  assert.match(sql, /NOBYPASSRLS/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /current_setting\('flora\.owner',\s*true\)/);
  assert.match(sql, /saved_total BETWEEN 0 AND 200/);
  assert.match(sql, /material_type IN \('fresh', 'dried-preserved'\)/);
  assert.match(sql, /NOT pet_safe OR material_type = 'fresh'/);

  // 公开云函数包中严禁包含任何写 handler 或 user 服务
  const publicDir = path.join(THIS_DIR, '..', 'flora-catalog');
  for (const file of fs.readdirSync(publicDir)) {
    const text = fs.readFileSync(path.join(publicDir, file), 'utf8');
    assert.doesNotMatch(text, /publish-service|user-service|catalog\.admin\.|event\.admin/);
  }

  // 未验证配置必须 fail-closed 返回 CONFIG_UNVERIFIED
  assert.throws(() => createFloraDal({ driver: 'unknown' }), (err) => err.internalReason?.includes('CONFIG_UNVERIFIED'));
  assert.throws(
    () => createFloraDal({ driver: 'postgres', pgPool: createMockPostgresPool({ max: 2 }), pgPoolConfig: { max: 10 } }),
    (err) => err.internalReason?.includes('CONFIG_UNVERIFIED'),
  );
});

// =========================================================================
// 3. 双引擎 DAL 统一契约测试（memory / document[classic] / document[pgdoc] / postgres）
// =========================================================================
const DRIVER_FACTORIES = [
  {
    name: 'memory',
    build: (clock) => createFloraDal({ driver: 'memory', envId: ENV_ID, privateBucket: PRIVATE_BUCKET, clock }),
  },
  {
    name: 'document(classic)',
    build: (clock) => createFloraDal({
      driver: 'document',
      docKind: 'classic',
      dbClient: createMockCloudBaseDocClient(),
      appId: APP_ID,
      envId: ENV_ID,
      privateBucket: PRIVATE_BUCKET,
      clock,
    }),
  },
  {
    name: 'document(pgdoc)',
    build: (clock) => createFloraDal({
      driver: 'document',
      docKind: 'pgdoc',
      dbClient: createMockCloudBaseDocClient(),
      appId: APP_ID,
      envId: ENV_ID,
      privateBucket: PRIVATE_BUCKET,
      clock,
    }),
  },
  {
    name: 'postgres(mockPool max=2)',
    build: (clock) => {
      const pgPool = createMockPostgresPool({ max: 2 });
      const dal = createFloraDal({
        driver: 'postgres',
        pgPool,
        pgPoolConfig: { max: 2 },
        envId: ENV_ID,
        privateBucket: PRIVATE_BUCKET,
        clock,
      });
      dal._pgPool = pgPool;
      return dal;
    },
  },
];

for (const cfg of DRIVER_FACTORIES) {
  await runTest(`3. Unified DAL & 3-Function Contract Suite [${cfg.name}]`, async () => {
    let nowMs = Date.parse('2026-12-27T08:00:00.000Z');
    const clock = () => nowMs;
    const dal = cfg.build(clock);
    const safeLogs = [];
    const logger = (entry) => safeLogs.push(entry);

    const catalogHandler = createCatalogHandler({
      catalogRepo: dal.catalogRepo,
      objectStore: dal.objectStore,
      cursorSecret: 'test-cursor-secret-only',
      clock,
      logger,
    });
    const publishHandler = createPublishHandler({ verifyAdminCaller,
      catalogRepo: dal.catalogRepo,
      objectStore: dal.objectStore,
      envId: ENV_ID,
      logger,
    });
    const makeUserFn = (openId, ctxOpts) => createUserHandler({ ...avatarPipeline,
      userRepo: dal.userRepo,
      objectStore: dal.objectStore,
      rateLimiter: dal.rateLimiter,
      getWXContext: makeWxContext(openId, ctxOpts),
      expectedAppId: APP_ID,
      envId: ENV_ID,
      privateBucket: PRIVATE_BUCKET,
      clock,
      logger,
    });

    // 3.1 首次无发行版 bootstrap 明确返回空态
    const emptyBoot = await catalogHandler({ apiVersion: 1, op: 'catalog.bootstrap', input: {} });
    assert.equal(emptyBoot.code, 0);
    assert.equal(emptyBoot.data.empty, true);
    assert.equal(emptyBoot.data.epoch, 0);

    // 3.2 公开入口拒绝 admin 写操作；发布入口拒绝 event.admin 无 IAM 认证
    const forbidPub = await catalogHandler({ apiVersion: 1, op: 'catalog.admin.plan', input: {} });
    assert.equal(forbidPub.code, ERROR_CODES.FORBIDDEN);
    const fakeAdmin = await publishHandler({ apiVersion: 1, op: 'catalog.admin.status', input: { env: ENV_ID }, admin: true }, {});
    assert.equal(fakeAdmin.code, ERROR_CODES.FORBIDDEN);

    // 3.3 发布 v1（205 束）：plan → probe → staging upload → promote → seal → activate
    const bundleV1 = buildSyntheticCatalogBundle(205, 'v1');
    const plan1 = await publishHandler({
      apiVersion: 1,
      op: 'catalog.admin.plan',
      input: {
        env: ENV_ID,
        version: bundleV1.version,
        expectedEpoch: 0,
        manifestKey: bundleV1.manifestKey,
        firstKey: bundleV1.firstKey,
        petDigest: bundleV1.petDigest,
        approvalDigest: bundleV1.approvalDigest,
        speciesN: 1,
        bouquetN: 205,
        objects: bundleV1.objectMeta,
        members: bundleV1.members,
      },
    }, makeIamContext());
    assert.equal(plan1.code, 0);
    assert.equal(plan1.data.noOp, false);
    assert.equal(plan1.data.totalObjects, bundleV1.objects.length);
    const publisher = createPublishService({ ...dal, envId: ENV_ID });
    let missing = 0;
    for (let offset = 0; offset < bundleV1.objects.length;) {
      const probe = await publisher.probe({ env: ENV_ID, version: bundleV1.version, expectedEpoch: 0, offset });
      missing += probe.missingObjects.length;
      offset += probe.processed;
    }
    assert.equal(missing, bundleV1.objects.length);

    // 未 seal 不能 activate
    const prematureAct = await publishHandler({
      apiVersion: 1,
      op: 'catalog.admin.activate',
      input: { env: ENV_ID, version: bundleV1.version, expectedEpoch: 0, approvalDigest: bundleV1.approvalDigest },
    }, makeIamContext());
    assert.equal(prematureAct.code, ERROR_CODES.VERSION_CONFLICT);

    for (const obj of bundleV1.objects) {
      await dal.objectStore.putStaging(obj.key, obj.buffer, { sha256: obj.sha256, contentType: obj.contentType });
    }
    await promoteAll(publisher, bundleV1.version, 0);
    const seal1 = await publishHandler({
      apiVersion: 1,
      op: 'catalog.admin.seal',
      input: { env: ENV_ID, version: bundleV1.version, objects: bundleV1.objectMeta },
    }, makeIamContext());
    assert.equal(seal1.code, 0);
    assert.equal(seal1.data.state, 'ready');

    // 并发 CAS activate：2 个同时用 expectedEpoch=0 竞争，只能成功 1 个，另一个 40901
    const [actA, actB] = await Promise.all([
      publishHandler({
        apiVersion: 1,
        op: 'catalog.admin.activate',
        input: { env: ENV_ID, version: bundleV1.version, expectedEpoch: 0, approvalDigest: bundleV1.approvalDigest },
      }, makeIamContext()),
      publishHandler({
        apiVersion: 1,
        op: 'catalog.admin.activate',
        input: { env: ENV_ID, version: bundleV1.version, expectedEpoch: 0, approvalDigest: bundleV1.approvalDigest },
      }, makeIamContext()),
    ]);
    const actCodes = [actA.code, actB.code].sort((a, b) => a - b);
    assert.deepEqual(actCodes, [0, ERROR_CODES.VERSION_CONFLICT]);

    // 相同 version 再次 plan 为 no-op，epoch 不增
    const planNoOp = await publishHandler({
      apiVersion: 1,
      op: 'catalog.admin.plan',
      input: {
        env: ENV_ID,
        version: bundleV1.version,
        expectedEpoch: 1,
        manifestKey: bundleV1.manifestKey,
        firstKey: bundleV1.firstKey,
        petDigest: bundleV1.petDigest,
        approvalDigest: bundleV1.approvalDigest,
        speciesN: 1,
        bouquetN: 205,
        objects: bundleV1.objectMeta,
        members: bundleV1.members,
      },
    }, makeIamContext());
    assert.equal(planNoOp.code, 0);
    assert.equal(planNoOp.data.noOp, true);

    // 3.4 公开目录读接口（bootstrap / page / cursor 篡改 / detail / batch<=30 / similar / scene / bySpecies）
    const boot1 = await catalogHandler({ apiVersion: 1, op: 'catalog.bootstrap', input: {} });
    assert.equal(boot1.code, 0);
    assert.equal(boot1.data.epoch, 1);
    assert.equal(boot1.data.version, bundleV1.version);
    const bootUnchanged = await catalogHandler({ apiVersion: 1, op: 'catalog.bootstrap', input: { knownEpoch: 1 } });
    assert.equal(bootUnchanged.data.unchanged, true);

    const p1 = await catalogHandler({ apiVersion: 1, op: 'catalog.page', input: { version: bundleV1.version, kind: 'bouquet', limit: 12 } });
    assert.equal(p1.code, 0);
    assert.equal(p1.data.items.length, 12);
    assert.equal(p1.data.total, 205);
    assert.ok(p1.data.nextCursor);
    const p2 = await catalogHandler({ apiVersion: 1, op: 'catalog.page', input: { version: bundleV1.version, kind: 'bouquet', limit: 12, cursor: p1.data.nextCursor } });
    assert.equal(p2.code, 0);
    assert.equal(p2.data.items.length, 12);
    assert.notEqual(p1.data.items[0].id, p2.data.items[0].id);

    // 篡改游标返回 40001
    const badCursor = await catalogHandler({ apiVersion: 1, op: 'catalog.page', input: { version: bundleV1.version, kind: 'bouquet', cursor: p1.data.nextCursor + 'x' } });
    assert.equal(badCursor.code, ERROR_CODES.BAD_REQUEST);

    // batch <= 30 按入参顺序返回，缺失标 unavailable；> 30 返回 40001
    const batchOk = await catalogHandler({ apiVersion: 1, op: 'catalog.batch', input: { version: bundleV1.version, kind: 'bouquet', ids: ['bq-2', 'missing-999', 'bq-1'] } });
    assert.equal(batchOk.code, 0);
    assert.deepEqual(batchOk.data.items.map((x) => [x.id, x.status]), [['bq-2', 'available'], ['missing-999', 'unavailable'], ['bq-1', 'available']]);
    const batchOver = await catalogHandler({ apiVersion: 1, op: 'catalog.batch', input: { version: bundleV1.version, kind: 'bouquet', ids: Array.from({ length: 31 }, (_, i) => `bq-${i + 1}`) } });
    assert.equal(batchOver.code, ERROR_CODES.BAD_REQUEST);

    const detailStem = await catalogHandler({ apiVersion: 1, op: 'catalog.detail', input: { version: bundleV1.version, kind: 'stem', id: 'bq-1-rose-1', bouquetId: 'bq-1' } });
    assert.equal(detailStem.code, 0);
    assert.equal(detailStem.data.item.speciesId, 'rose-pink');

    const simRes = await catalogHandler({ apiVersion: 1, op: 'catalog.similar', input: { version: bundleV1.version, bouquetId: 'bq-1', limit: 4 } });
    assert.equal(simRes.code, 0);
    assert.equal(simRes.data.items.length, 4);

    const sceneRes = await catalogHandler({ apiVersion: 1, op: 'catalog.scene', input: { version: bundleV1.version, recipient: 'lover', petSafeOnly: true } });
    assert.equal(sceneRes.code, 0);
    assert.ok(sceneRes.data.items.every((x) => x.bouquet.petSafe === true));
    assert.ok(sceneRes.data.items.every((x) => !/AI/i.test(x.matchReason)));

    assert.ok(!('greetingPool' in sceneRes.data));
    assert.equal(sceneRes.data.items.length, 12);
    assert.equal(sceneRes.data.totalMatched, 102);
    assert.equal(sceneRes.data.total, sceneRes.data.totalMatched);
    const scene = input => catalogHandler({ apiVersion: 1, op: 'catalog.scene', input: { version: bundleV1.version, ...input } });
    const formPage = form => catalogHandler({ apiVersion: 1, op: 'catalog.page',
      input: { version: bundleV1.version, kind: 'bouquet', query: { form } } });
    for (const form of ["all", "bouquet", "bucket", "box", "mini", "basket", "table", "bag", "cake", "lace-bouquet", "box-bucket", "korean-bouquet", "mini-bouquet", "french-bouquet", "hug-bucket", "gift-box", "table-vase", "hand-basket", "creative-bouquet"]) {
      const paged = await formPage(form);
      const picked = await scene({ form });
      assert.equal(paged.code, 0, form);
      assert.equal(picked.code, 0, form);
      assert.equal(paged.data.total, picked.data.totalMatched, form);
    }
    assert.equal((await formPage('hand-basket')).data.total, 102);
    assert.equal((await scene({ form: 'bouquet' })).data.totalMatched, 103);
    assert.equal((await formPage('unknown')).code, 40001);
    assert.equal((await scene({ form: 'unknown' })).code, 40001);
    const query = { recipient: 'elder', colorFamily: 'pink', mildScentOnly: true, petSafeOnly: true, shuffleSeed: 7 };
    const page = await scene({ ...query, offset: 12, limit: 20 });
    assert.equal(page.code, 0);
    assert.deepEqual([page.data.items.length, page.data.offset, page.data.limit, page.data.hasMore], [20, 12, 20, true]);
    assert.deepEqual(page.data.items, (await scene({ ...query, limit: 205 })).data.items.slice(12, 32));
    assert.deepEqual(page.data, (await scene({ recipient: 'mom', vibe: 'mild', colorFamily: 'pink',
      petSafeOnly: true, shuffleSeed: 7, offset: 12, limit: 20 })).data);
    assert.equal((await scene({ ...query, longLastingOnly: true })).data.totalMatched, 0);
    for (const invalid of [{ colorFamily: 'black' }, { offset: -1 }, { limit: 1.5 }, { shuffleSeed: -1 },
      { petSafeOnly: 1 }, { mildScentOnly: 'true' }, { longLastingOnly: 0 }]) {
      assert.equal((await scene(invalid)).code, ERROR_CODES.BAD_REQUEST);
    }

    const bySp = await catalogHandler({ apiVersion: 1, op: 'catalog.bySpecies', input: { version: bundleV1.version, speciesId: 'rose-pink', limit: 5 } });
    assert.equal(bySp.code, 0);
    assert.equal(bySp.data.total, 205);

    // 3.5 flora-user 身份红线与输入防线
    const noIdentityUser = makeUserFn('');
    assert.equal((await noIdentityUser({ apiVersion: 1, op: 'user.me', input: {} })).code, ERROR_CODES.UNAUTHORIZED);
    const wrongAppUser = makeUserFn('openid-a', { appId: 'wx-other-app' });
    assert.equal((await wrongAppUser({ apiVersion: 1, op: 'user.me', input: {} })).code, ERROR_CODES.FORBIDDEN);
    const httpChannelUser = makeUserFn('openid-a', { source: 'http' });
    assert.equal((await httpChannelUser({ apiVersion: 1, op: 'user.me', input: {} })).code, ERROR_CODES.FORBIDDEN);

    const userA = makeUserFn('openid-user-a-secret');
    const userB = makeUserFn('openid-user-b-secret');

    // V2 多并发身份交叉核验失败直接拒
    const crossCtxRes = await userA({ apiVersion: 1, op: 'user.me', input: {} }, { requestOpenId: 'openid-other' });
    assert.equal(crossCtxRes.code, ERROR_CODES.UNAUTHORIZED);

    // 禁止传入 userId / openId / _openid / owner / admin / savedAt / $gt / __proto__
    for (const badField of [
      { userId: 'fake' },
      { openId: 'fake' },
      { _openid: 'fake' },
      { owner: 'fake' },
      { admin: true },
      { savedAt: '2026-01-01T00:00:00Z' },
      { $gt: 1 },
    ]) {
      const r = await userA({ apiVersion: 1, op: 'user.saved.get', input: { bouquetId: 'bq-1', ...badField } });
      assert.equal(r.code, ERROR_CODES.BAD_REQUEST, `Should reject banned field ${Object.keys(badField)[0]}`);
    }
    const protoPayload = JSON.parse('{"apiVersion":1,"op":"user.me","input":{"__proto__":{"polluted":true}}}');
    assert.equal((await userA(protoPayload)).code, ERROR_CODES.BAD_REQUEST);

    // 3.6 幂等重放 + 同键异内容 40902 + 乐观锁 40901 + 60s 单次撤销票据
    const m1 = crypto.randomUUID();
    const save1 = await userA({ apiVersion: 1, op: 'user.saved.set', mutationId: m1, expectedRev: 0, input: { bouquetId: 'bq-1', saved: true } });
    assert.equal(save1.code, 0);
    assert.equal(save1.data.rev, 1);
    assert.equal(save1.data.savedTotal, 1);

    // 同 mutationId 重放不翻转、不增 rev
    const save1Replay = await userA({ apiVersion: 1, op: 'user.saved.set', mutationId: m1, expectedRev: 0, input: { bouquetId: 'bq-1', saved: true } });
    assert.equal(save1Replay.code, 0);
    assert.equal(save1Replay.data.rev, 1);

    // 同 mutationId 异内容 -> 40902
    const save1Conflict = await userA({ apiVersion: 1, op: 'user.saved.set', mutationId: m1, expectedRev: 1, input: { bouquetId: 'bq-2', saved: true } });
    assert.equal(save1Conflict.code, ERROR_CODES.IDEMPOTENCY_CONFLICT);

    // 过期 expectedRev -> 40901
    const staleRev = await userA({ apiVersion: 1, op: 'user.saved.set', mutationId: crypto.randomUUID(), expectedRev: 0, input: { bouquetId: 'bq-2', saved: true } });
    assert.equal(staleRev.code, ERROR_CODES.VERSION_CONFLICT);

    // 写入配方备注并删除以获取 60s 撤销票据
    const recPut = await userA({
      apiVersion: 1,
      op: 'user.recipe.put',
      mutationId: crypto.randomUUID(),
      expectedRev: 1,
      input: {
        bouquetId: 'bq-1',
        selectedPrefs: ['养宠安全优先'],
        customNote: '多留白',
        customGreeting: '祝顺遂',
        budget: '300左右',
        pickupTime: '明天下午',
      },
    });
    assert.equal(recPut.code, 0);
    const origSavedAt = recPut.data.record.savedAt;

    nowMs += 5000;
    const del1 = await userA({ apiVersion: 1, op: 'user.saved.set', mutationId: crypto.randomUUID(), expectedRev: 2, input: { bouquetId: 'bq-1', saved: false } });
    assert.equal(del1.code, 0);
    assert.equal(del1.data.savedTotal, 0);
    const undoId1 = del1.data.undoId;
    assert.ok(undoId1);

    // 跨账号使用 A 的 undoId 被拒
    const crossUndo = await userB({ apiVersion: 1, op: 'user.saved.restore', mutationId: crypto.randomUUID(), input: { undoId: undoId1 } });
    assert.ok(crossUndo.code === ERROR_CODES.NOT_FOUND || crossUndo.code === ERROR_CODES.FORBIDDEN);

    // A 在 60s 内撤销恢复，原 savedAt 与配方完整保留
    nowMs += 10000;
    const restored1 = await userA({ apiVersion: 1, op: 'user.saved.restore', mutationId: crypto.randomUUID(), expectedRev: 3, input: { undoId: undoId1 } });
    assert.equal(restored1.code, 0);
    assert.equal(restored1.data.record.savedAt, origSavedAt);
    assert.equal(restored1.data.record.recipe.customNote, '多留白');

    // 二次复用同 undoId 被拒
    const undoTwice = await userA({ apiVersion: 1, op: 'user.saved.restore', mutationId: crypto.randomUUID(), expectedRev: 4, input: { undoId: undoId1 } });
    assert.equal(undoTwice.code, ERROR_CODES.VERSION_CONFLICT);

    // 超过 60s 的撤销票据被拒
    const del2 = await userA({ apiVersion: 1, op: 'user.saved.set', mutationId: crypto.randomUUID(), expectedRev: 4, input: { bouquetId: 'bq-1', saved: false } });
    nowMs += 61 * 1000;
    const undoExpired = await userA({ apiVersion: 1, op: 'user.saved.restore', mutationId: crypto.randomUUID(), expectedRev: 5, input: { undoId: del2.data.undoId } });
    assert.equal(undoExpired.code, ERROR_CODES.VERSION_CONFLICT);

    // 3.6b user.saved.page 不透明 base64url 游标第 2 页翻页 + 畸形/篡改游标 40001 + 过期 rev 40901
    let pageTestRev = 5;
    for (const id of ['bq-1', 'bq-2', 'bq-3']) {
      nowMs += 1000;
      const r = await userA({ apiVersion: 1, op: 'user.saved.set', mutationId: crypto.randomUUID(), expectedRev: pageTestRev, input: { bouquetId: id, saved: true } });
      assert.equal(r.code, 0);
      pageTestRev = r.data.rev;
    }
    const sp1 = await userA({ apiVersion: 1, op: 'user.saved.page', input: { limit: 2 } });
    assert.equal(sp1.code, 0);
    assert.equal(sp1.data.items.length, 2);
    assert.equal(sp1.data.savedTotal, 3);
    assert.equal(typeof sp1.data.nextCursor, 'string');
    assert.match(sp1.data.nextCursor, /^[A-Za-z0-9_-]+$/);

    const sp2 = await userA({ apiVersion: 1, op: 'user.saved.page', input: { cursor: sp1.data.nextCursor, limit: 2 } });
    assert.equal(sp2.code, 0);
    assert.equal(sp2.data.items.length, 1);
    assert.equal(sp2.data.nextCursor, null);
    assert.deepEqual(
      [...sp1.data.items, ...sp2.data.items].map((x) => x.bouquetId),
      ['bq-3', 'bq-2', 'bq-1'],
    );

    // 畸形/篡改/超长/明文 savedAt 对象游标均返 40001
    for (const badCursor of [
      'not*base64url!',
      'a'.repeat(513),
      Buffer.from('not-json').toString('base64url'),
      Buffer.from(JSON.stringify({ rev: pageTestRev, savedAt: 'bad-date', bouquetId: 'bq-2' })).toString('base64url'),
      Buffer.from(JSON.stringify({ rev: pageTestRev, savedAt: '2026-12-27T08:00:00.000Z', bouquetId: '../evil' })).toString('base64url'),
      Buffer.from(JSON.stringify({ rev: pageTestRev, savedAt: '2026-12-27T08:00:00.000Z', bouquetId: 'bq-2', extra: 1 })).toString('base64url'),
      { rev: pageTestRev, savedAt: '2026-12-27T08:00:00.000Z', bouquetId: 'bq-2' },
    ]) {
      const badRes = await userA({ apiVersion: 1, op: 'user.saved.page', input: { cursor: badCursor, limit: 2 } });
      assert.equal(badRes.code, ERROR_CODES.BAD_REQUEST, '畸形/篡改游标必须返回 40001');
    }

    // 写入导致 rev 递增后，旧游标必须返回 40901 VERSION_CONFLICT
    const afterMut = await userA({ apiVersion: 1, op: 'user.saved.set', mutationId: crypto.randomUUID(), expectedRev: pageTestRev, input: { bouquetId: 'bq-3', saved: false } });
    assert.equal(afterMut.code, 0);
    pageTestRev = afterMut.data.rev;
    const staleCursorRes = await userA({ apiVersion: 1, op: 'user.saved.page', input: { cursor: sp1.data.nextCursor, limit: 2 } });
    assert.equal(staleCursorRes.code, ERROR_CODES.VERSION_CONFLICT, '过期 rev 游标必须返回 40901');

    // 恢复清理本段新增收藏，保持后续 3.7 测试状态一致
    for (const id of ['bq-1', 'bq-2']) {
      const rm = await userA({ apiVersion: 1, op: 'user.saved.set', mutationId: crypto.randomUUID(), expectedRev: pageTestRev, input: { bouquetId: id, saved: false } });
      assert.equal(rm.code, 0);
      pageTestRev = rm.data.rev;
    }

    // 3.7 文本校验与头像准备/提交/所有权隔离/清除名片不删收藏
    const badText = await userA({
      apiVersion: 1,
      op: 'user.profile.put',
      mutationId: crypto.randomUUID(),
      input: { nickname: '<script>x</script>', avatarKey: '', city: '不展示', bio: '', policyAgreed: true },
    });
    assert.equal(badText.code, ERROR_CODES.BAD_REQUEST);
    const badBidi = await userA({
      apiVersion: 1,
      op: 'user.profile.put',
      mutationId: crypto.randomUUID(),
      input: { nickname: '花友\u202E', avatarKey: '', city: '不展示', bio: '', policyAgreed: true },
    });
    assert.equal(badBidi.code, ERROR_CODES.BAD_REQUEST);
    const badAvatarUrl = await userA({
      apiVersion: 1,
      op: 'user.profile.put',
      mutationId: crypto.randomUUID(),
      input: { nickname: '小花', avatarKey: 'wxfile://tmp_123.jpg', city: '不展示', bio: '', policyAgreed: true },
    });
    assert.equal(badAvatarUrl.code, ERROR_CODES.BAD_REQUEST);

    // 拒绝 SVG 头像
    const svgPrep = await userA({ apiVersion: 1, op: 'user.avatar.prepare', input: { mimeType: 'image/svg+xml', bytes: 1024 } });
    assert.equal(svgPrep.code, ERROR_CODES.BAD_REQUEST);

    // 合法头像 prepare → 上传私有暂存 → finish → 绑定名片
    const prep = await userA({ apiVersion: 1, op: 'user.avatar.prepare', input: { mimeType: 'image/jpeg', bytes: 2048 } });
    assert.equal(prep.code, 0);
    await dal.objectStore.putPrivateObject(prep.data.uploadTarget, makeTestJpegBuffer(128, 128), {
      owner: 'openid-user-a-secret',
      contentType: 'image/jpeg',
      width: 128,
      height: 128,
    });
    const fin = await userA({ apiVersion: 1, op: 'user.avatar.finish', input: { ticketId: prep.data.ticketId } });
    assert.equal(fin.code, 0);
    const avatarKeyA = fin.data.avatarKey;

    // B 试图冒用 A 的头像 fileID -> 40301
    const hijackAvatar = await userB({
      apiVersion: 1,
      op: 'user.profile.put',
      mutationId: crypto.randomUUID(),
      input: { nickname: '冒充者', avatarKey: avatarKeyA, city: '不展示', bio: '', policyAgreed: true },
    });
    assert.equal(hijackAvatar.code, ERROR_CODES.FORBIDDEN);

    // A 正常保存名片（profile.id 不含 OPENID）
    const profOk = await userA({
      apiVersion: 1,
      op: 'user.profile.put',
      mutationId: crypto.randomUUID(),
      input: { nickname: '芙洛拉花友', avatarKey: avatarKeyA, city: '上海 · 静安', bio: '日常插花', policyAgreed: true, policyVersion: 'v1.0' },
    });
    assert.equal(profOk.code, 0);
    assert.ok(!profOk.data.profile.id.includes('openid'));

    // 先收藏 1 束再 profile.clear：清除资料与头像，绝不暗删收藏！
    const saveBeforeClear = await userA({ apiVersion: 1, op: 'user.saved.set', mutationId: crypto.randomUUID(), input: { bouquetId: 'bq-2', saved: true } });
    assert.equal(saveBeforeClear.data.savedTotal, 1);
    const cleared = await userA({ apiVersion: 1, op: 'user.profile.clear', mutationId: crypto.randomUUID(), input: {} });
    assert.equal(cleared.code, 0);
    assert.equal(cleared.data.hasProfile, false);
    assert.equal(cleared.data.savedTotal, 1);
    assert.equal(await dal.objectStore.getPrivateObject(avatarKeyA), null);
    const rebind = await userA({ apiVersion: 1, op: 'user.profile.put', mutationId: crypto.randomUUID(),
      input: { nickname: '花友', avatarKey: avatarKeyA, policyAgreed: true } });
    assert.equal(rebind.code, ERROR_CODES.FORBIDDEN);

    // 3.8 199 条收藏 + 双并发新增不同 ID -> 严格只能成功 1 条，另 1 条 42201，最终计数 200
    // 推进时钟避免触发普通测试写入限速（限速单测另行独立测）
    dal.rateLimiter.reset();
    for (let i = 1; i <= 199; i += 1) {
      const r = await dal.userRepo.mutate('openid-cap-user', {
        type: 'saved.set',
        mutationId: crypto.randomUUID(),
        payload: { bouquetId: `bq-${i}`, saved: true },
      });
      assert.equal(r.savedTotal, i);
    }
    const capUser = makeUserFn('openid-cap-user');
    const [race1, race2] = await Promise.all([
      capUser({ apiVersion: 1, op: 'user.saved.set', mutationId: crypto.randomUUID(), input: { bouquetId: 'bq-200', saved: true } }),
      capUser({ apiVersion: 1, op: 'user.saved.set', mutationId: crypto.randomUUID(), input: { bouquetId: 'bq-201', saved: true } }),
    ]);
    assert.deepEqual([race1.code, race2.code].sort((a, b) => a - b), [0, ERROR_CODES.LIMIT_EXCEEDED]);
    const capMe = await capUser({ apiVersion: 1, op: 'user.me', input: {} });
    assert.equal(capMe.data.savedTotal, 200);

    // 3.9 持久化限流测试（连续 21 次写操作第 21 次触发 42901）
    const rlUser = makeUserFn('openid-rl-user');
    for (let i = 0; i < 20; i += 1) {
      const r = await rlUser({ apiVersion: 1, op: 'user.saved.set', mutationId: crypto.randomUUID(), input: { bouquetId: 'bq-1', saved: true } });
      assert.equal(r.code, 0);
    }
    const throttled = await rlUser({ apiVersion: 1, op: 'user.saved.set', mutationId: crypto.randomUUID(), input: { bouquetId: 'bq-1', saved: true } });
    assert.equal(throttled.code, ERROR_CODES.RATE_LIMITED);

    // 3.10 回滚：发布 v2 后回滚到 v1，epoch 递增 1->2->3，用户收藏完好保留
    const bundleV2 = buildSyntheticCatalogBundle(205, 'v2');
    await publishHandler({
      apiVersion: 1,
      op: 'catalog.admin.plan',
      input: {
        env: ENV_ID,
        version: bundleV2.version,
        expectedEpoch: 1,
        manifestKey: bundleV2.manifestKey,
        firstKey: bundleV2.firstKey,
        petDigest: bundleV2.petDigest,
        approvalDigest: bundleV2.approvalDigest,
        speciesN: 1,
        bouquetN: 205,
        objects: bundleV2.objectMeta,
        members: bundleV2.members,
      },
    }, makeIamContext());
    for (const obj of bundleV2.objects) {
      await dal.objectStore.putStaging(obj.key, obj.buffer, { sha256: obj.sha256, contentType: obj.contentType });
    }
    await promoteAll(publisher, bundleV2.version, 1);
    await publishHandler({ apiVersion: 1, op: 'catalog.admin.seal', input: { env: ENV_ID, version: bundleV2.version, objects: bundleV2.objectMeta } }, makeIamContext());
    const act2 = await publishHandler({
      apiVersion: 1,
      op: 'catalog.admin.activate',
      input: { env: ENV_ID, version: bundleV2.version, expectedEpoch: 1, approvalDigest: bundleV2.approvalDigest },
    }, makeIamContext());
    assert.equal(act2.data.epoch, 2);

    const rb = await publishHandler({
      apiVersion: 1,
      op: 'catalog.admin.rollback',
      input: { env: ENV_ID, targetVersion: bundleV1.version, expectedEpoch: 2 },
    }, makeIamContext());
    assert.equal(rb.code, 0);
    assert.equal(rb.data.epoch, 3);
    assert.equal(rb.data.version, bundleV1.version);
    const meAfterRb = await userA({ apiVersion: 1, op: 'user.me', input: {} });
    assert.equal(meAfterRb.data.savedTotal, 1);

    // 3.11 脱敏日志审计：绝不含 openid、nickname 或凭据
    const logBlob = JSON.stringify(safeLogs);
    assert.doesNotMatch(logBlob, /openid-user|芙洛拉花友/);

    // 3.12 Postgres 驱动专项审计：确认执行了 set_config('flora.owner', $1, true)
    if (dal._pgPool) {
      assert.ok(dal._pgPool.queryLog.some((q) => q.sql.includes("set_config('flora.owner'")));
    }
  });
}

// =========================================================================
await runTest('C2. RLS rollback quarantine, malformed counts, pool single-flight, config and falsy rejections', async () => {
  const env = { FLORA_ENV_ID: ENV_ID, FLORA_APP_ID: APP_ID, FLORA_COS_BUCKET: PRIVATE_BUCKET };
  for (const k of Object.keys(env)) {
    for (const v of [undefined, ' ', '../invalid']) assert.throws(() => runtimeConfig({ ...env, [k]: v }, true));
  }
  const sdk = makeWxContext('alice')();
  const resolve = createRuntimeWXContextResolver({ wxServerSdk: { getWXContext: () => sdk } });
  for (const k of Object.keys(sdk)) {
    for (const v of [undefined, ' ', 'different']) {
      assert.throws(() => resolve({ requestWxContext: { ...sdk, [k]: v } }), e => e.code === 40101);
    }
  }
  let count = 0;
  const opts = { env: { DATABASE_URL: 'offline-A' }, role: 'user', pgModuleLoader: async () => {
    if (++count === 1) throw new Error('offline');
    return { Pool: class {} };
  } };
  await assert.rejects(getOrCreatePgPool(opts));
  const pools = await Promise.all(Array.from({ length: 12 }, () => getOrCreatePgPool(opts)));
  assert.equal(new Set(pools).size, 1);
  assert.notEqual(await getOrCreatePgPool({ ...opts, env: { DATABASE_URL: 'offline-B' } }), pools[0]);
  assert.equal(count, 3);
  const queries = [];
  const repo = createPostgresUserRepo({ pgPool: { connect: async () => ({
    async query(sql) {
      queries.push(sql);
      if (sql.includes('user_profiles')) return { rows: [{ rev: 3, saved_total: 2 }] };
      if (sql.includes('saved_bouquets')) return { rows: ['a','b'].map(bouquet_id => ({
        bouquet_id, saved_at: new Date('2026-12-27T15:00:00+08:00'), recipe: {},
      })) };
      return { rows: [] };
    },
    release() {},
  }) } });
  const page = await repo.page('owner', null, 1);
  assert.equal(queries[0], 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(queries.at(-1), 'COMMIT');
  assert.equal(page.nextCursor.savedAt, '2026-12-27T07:00:00.000Z');
  assert.equal(page.items[0].savedAt, page.nextCursor.savedAt);
  const lost = new Error('rollback unavailable');
  const discarded = [];
  for (const rows of [[], [{ hits: '1' }], [{ hits: 0 }], [{ hits: NaN }], [{ hits: 1 }, { hits: 2 }]]) {
    const pgPool = { connect: async () => ({
      async query(sql) {
        if (sql === 'ROLLBACK') throw lost;
        return { rowCount: rows.length, rows };
      },
      release: e => discarded.push(e),
    }) };
    await assert.rejects(createPostgresRateLimiter({ pgPool }).checkAndConsume('alice','read',3,60000), e => e.code === 50301);
    await assert.rejects(withPgTransaction(pgPool, 'alice', () => { throw new Error('lost'); }), /lost/);
  }
  assert.equal(discarded.length, 10);
  assert.ok(discarded.every(e => e === lost));
  for (const reason of [null, undefined, 0, false]) {
    const visited = [];
    await mapWithConcurrency([1,2,3], 1, n => { visited.push(n); throw reason; })
      .then(() => assert.fail('rejection swallowed'), err => assert.equal(err, reason));
    assert.deepEqual(visited,[1]);
  }
});

for (const cfg of DRIVER_FACTORIES) {
  await runTest(`C3. Frozen slice retries, skipped ranges and atomic seal [${cfg.name}]`, async () => {
    const dal = cfg.build(Date.now);
    const b = buildSyntheticCatalogBundle(205);
    const plan = planFor(b);
    const common = { version: b.version, env: ENV_ID, expectedEpoch: 0 };
    const seal = { ...common, objects: plan.objects, approvalDigest: plan.approvalDigest };
    const svc = createPublishService({ ...dal, envId: ENV_ID });
    const store = dal.objectStore;
    const sorted = [...b.objects].sort((a,b) => a.key < b.key ? -1 : 1);
    const args = { ...common, offset: 0 };
    const handler = createPublishHandler({ ...dal, envId: ENV_ID, verifyAdminCaller });
    const event = { apiVersion: 1, op: 'catalog.admin.promote', input: args };
    assert.equal((await handler(event, {})).code, ERROR_CODES.FORBIDDEN);
    await assert.rejects(svc.promote(args));
    assert.equal((await svc.plan(plan)).promoteOffset, 0);
    for (const patch of [{ offset: -1 }, { offset: 1.5 }, { offset: sorted.length }, { limit: '2' },
      { expectedEpoch: 1 }, { objects: plan.objects }, { env: 'other' }]) {
      await assert.rejects(svc.promote({ ...args, ...patch }));
    }
    for (const o of b.objects) await store.putStaging(o.key, o.buffer, o);
    const first = await handler(event, makeIamContext());
    assert.equal(first.code, 0);
    assert.deepEqual(first.data, { version: b.version, offset: 0, processed: 30, promoted: 30,
      reused: 0, nextOffset: 30, totalObjects: sorted.length, done: false });
    assert.equal((await svc.promote(args)).reused, 30);
    assert.equal((await svc.promote({ ...args, limit: 0 })).processed, 1);
    assert.equal((await svc.plan({ ...plan, objects: [...plan.objects].reverse() })).promoteOffset, 30);
    const tail = await svc.promote({ ...args, offset: 60 });
    for (let offset = 90; offset < sorted.length; offset += 30) await svc.promote({ ...args, offset });
    assert.equal(tail.done, false);
    assert.equal(tail.nextOffset, 30);
    const withStore = overrides => createPublishService({ ...dal, envId: ENV_ID, objectStore: { ...store, ...overrides } });
    const gap = withStore({ verifyStaging: async (key, ...rest) =>
      key === sorted[35].key ? { ok: false } : store.verifyStaging(key, ...rest) });
    await assert.rejects(gap.seal(seal));
    assert.equal((await dal.catalogRepo.head()).epoch, 0);
    const complete = await svc.promote({ ...args, offset: 30, limit: 30 });
    assert.equal(complete.nextOffset, sorted.length);
    assert.equal(complete.done, true);
    assert.equal((await svc.promote({ ...args, limit: 999 })).processed, 30);
    const corrupt = withStore({ async getPublic(key) {
      const entry = await store.getPublic(key);
      if (key === sorted[0].key) entry.bytes[0] ^= 1;
      return entry;
    } });
    await assert.rejects(corrupt.promote(args));
    await assert.rejects(corrupt.seal(seal));
    assert.equal((await svc.promote(args)).done, true);
    await assert.rejects(svc.seal({ ...seal, approvalDigest: '0'.repeat(64) }));
    const badRepo = { ...dal.catalogRepo, async release(version) {
      const row = await dal.catalogRepo.release(version);
      row.promotion.digest = '0'.repeat(64);
      return row;
    } };
    await assert.rejects(createPublishService({ ...dal, envId: ENV_ID, catalogRepo: badRepo }).seal(seal));
    assert.equal((await dal.catalogRepo.release(b.version)).state, 'staging');
    const results = await Promise.allSettled([svc.seal(seal), svc.seal(seal)]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    const committed = results.find(r => r.status === 'fulfilled').value;
    assert.equal(committed.epoch, 1);
    assert.equal(committed.promotedObjects, 0);
    assert.equal((await dal.catalogRepo.head()).version, b.version);
    assert.equal((await dal.catalogRepo.release(b.version)).state, 'committed');
    await assert.rejects(svc.promote({ ...args, expectedEpoch: 1 }));
    const cleanup = { ...args, expectedEpoch: 1, limit: 10 };
    assert.equal((await svc.cleanup(cleanup)).nextOffset, 10);
    assert.equal((await svc.cleanup(cleanup)).nextOffset, 10);
    await assert.rejects(svc.cleanup({ ...cleanup, offset: 11 }), { code: 40901 });
    assert.equal((await svc.plan({ ...plan, expectedEpoch: 1 })).cleanupOffset, 10);
  });

  await runTest(`C2. Frozen plan, bad public bytes, source races and idempotent seal [${cfg.name}]`, async () => {
    const dal = cfg.build(Date.now);
    const store = dal.objectStore;
    const b = buildSyntheticCatalogBundle(30);
    const plan = planFor(b);
    const svc = createPublishService({ ...dal, envId: ENV_ID });
    const seal = { env: ENV_ID, version: b.version, objects: b.objectMeta };
    await assert.rejects(createPublishService({ ...dal, envId: ' ' }).plan(plan));
    const dup = structuredClone(plan);
    dup.members.bouquets[1].id = dup.members.bouquets[0].id;
    await assert.rejects(svc.plan(dup));
    await assert.rejects(svc.plan({ ...plan, objects: plan.objects.filter(o => o.key !== b.firstKey) }));
    await svc.plan(plan);
    await assert.rejects(svc.seal({ ...seal, objects: seal.objects.slice(1) }));
    const first = [...b.objects].sort((a,b) => a.key < b.key ? -1 : 1)[0];
    const upload = o => store.putStaging(o.key, o.buffer, o);
    for (const o of b.objects) await upload(o);
    const instrument = overrides => createPublishService({ ...dal, envId: ENV_ID, objectStore: { ...store, ...overrides } });
    for (const bytes of [Buffer.alloc(first.bytes), first.buffer.subarray(1)]) {
      const bad = instrument({ getPublic: async k => k === first.key ? { ...first, bytes } : null });
      await assert.rejects(bad.promote({ env: ENV_ID, version: b.version, expectedEpoch: 0, offset: 0 }), { code: 40901 });
      await assert.rejects(bad.seal(seal));
      assert.equal(await store.hasPublic(b.firstKey), false);
    }
    let changed;
    const racing = instrument({ async promoteToPublic(k, meta) {
      if (!changed) {
        changed = b.objects.find(o => o.key === k);
        await store.putStaging(k, Buffer.alloc(meta.bytes), { contentType: meta.contentType });
      }
      return store.promoteToPublic(k, meta);
    } });
    await assert.rejects(racing.promote({ env: ENV_ID, version: b.version, expectedEpoch: 0, offset: 0 }));
    await assert.rejects(racing.seal(seal));
    assert.ok(changed && !await store.hasPublic(changed.key));
    assert.equal((await dal.catalogRepo.release(b.version)).state, 'staging');
    assert.equal((await dal.catalogRepo.head()).epoch, 0);
    await upload(changed);
    await promoteAll(svc, b.version, 0);
    await assert.rejects(dal.catalogRepo.seal(b.version, '0'.repeat(64), b.members));
    assert.equal((await svc.seal(seal)).state, 'ready');
    await assert.rejects(svc.plan({ ...plan, approvalDigest: '0'.repeat(64) }));
    await svc.plan({ ...plan, objects: [...plan.objects].reverse() });
    assert.equal((await svc.seal(seal)).promotedObjects, 0);
    assert.equal((await dal.catalogRepo.release(b.version)).approvalDigest, plan.approvalDigest);
  });

  await runTest(`C2. Exclusive avatar lease, lost commit response and preset-only fallback [${cfg.name}]`, async () => {
    const dal = cfg.build(Date.now);
    const owner = 'alice';
    const deps = { ...dal, rateLimiter: null, getWXContext: makeWxContext(owner),
      expectedAppId: APP_ID, envId: ENV_ID, privateBucket: PRIVATE_BUCKET };
    const prepare = { apiVersion: 1, op: 'user.avatar.prepare', input: { mimeType: 'image/jpeg', bytes: 2048 } };
    const finish = { apiVersion: 1, op: 'user.avatar.finish', input: {} };
    for (const partial of [{}, { ...avatarPipeline, reviewAvatar: null }, { ...avatarPipeline, reencodeAvatar: null }]) {
      for (const req of [prepare, finish]) assert.equal((await createUserHandler({ ...deps, ...partial })(req)).code, 50301);
    }
    let proceed, started, lost = false, writes = 0;
    const waiting = new Promise(r => { started = r; });
    const gate = new Promise(r => { proceed = r; });
    const fn = createUserHandler({ ...deps, ...avatarPipeline, reviewAvatar: async () => { started(); await gate; return true; },
      objectStore: { ...dal.objectStore, putPrivateObject(...args) { writes++; return dal.objectStore.putPrivateObject(...args); } },
      userRepo: { ...dal.userRepo, async mutate(o,m) {
        const res = await dal.userRepo.mutate(o,m);
        if (m.type === 'avatar.ticket.commit' && !lost) { lost = true; throw new Error('ack lost'); }
        return res;
      } },
    });
    for (const mimeType of ['constructor', '__proto__', 'image/jpg', 'image/png ']) {
      assert.equal((await fn({ ...prepare, input: { ...prepare.input, mimeType } })).code, ERROR_CODES.BAD_REQUEST);
    }
    const prep = await fn(prepare);
    assert.equal(prep.code, 0);
    finish.input.ticketId = prep.data.ticketId;
    const put = bytes => dal.objectStore.putPrivateObject(prep.data.uploadTarget, bytes, { owner });
    await put(Buffer.alloc(2049));
    assert.equal((await fn(finish)).code, ERROR_CODES.BAD_REQUEST);
    await put(makeTestJpegBuffer());
    const a = fn(finish);
    await Promise.race([waiting, a.then(r => assert.fail('early finish ' + r.code))]);
    assert.equal((await fn(finish)).code, ERROR_CODES.VERSION_CONFLICT);
    proceed();
    const done = await a;
    assert.equal(done.code, 0);
    assert.deepEqual((await fn(finish)).data, done.data);
    assert.ok(lost && writes === 1 && await dal.objectStore.getPrivateObject(done.data.avatarKey));
  });
}

// 4–6 共用离线首发夹具。只取仓内已登记的身份和 24 束金样本，所有媒体、质检、
// 缓存与签核都在临时目录生成。另放一束已发布的无植物引用仿真花，验证隔离。
const fixtureTime = '2026-12-27T08:00:00.000Z';
const approvalsFile = 'migration-approvals-initial-24.json';

function initialReleaseFixture(dir) {
  const { species, bouquets } = parseMockGoldenFixtures();
  const registered = PET_SAFETY_DB.flatMap(r => [r, ...(r.variants || [])].map(v => ({
    id: v.id, name: v.names[0], latin: v.latin, petSafe: r.petSafe, petLabel: r.petLabel,
  })));
  const ids = new Set(species.map(sp => sp.id));
  for (const entry of registered) {
    if (species.length === 381) break;
    if (!ids.has(entry.id)) species.push({ ...species[0], ...entry, relatedBouquetIds: [] });
  }
  assert.equal(new Set(species.map(sp => sp.id)).size, 381);
  assert.ok(species.some(sp => sp.id === 'rose-ice-blue'));
  assert.ok(species.some(sp => sp.id === 'dianthus-sweet-william'));
  const jobs = [...bouquets, {
    ...bouquets[0], id: 'offline-artificial', materialType: 'artificial', petSafe: false,
    stems: [], speciesIds: [], clusterKey: 'table-vase::artificial',
  }].map(b => {
    const ingredients = b.stems.map(({ speciesId, name, latin, role }) => ({ speciesId, name, latin, role }));
    const derived = ingredients.length ? deriveBouquetFields(ingredients, { catalog: species, petSafetyDb: PET_SAFETY_DB }) : {};
    return {
      id: b.id, status: 'published', updatedAt: fixtureTime, materialType: b.materialType,
      sourceNote: '离线样本', copyrightNote: '仅供测试', ingredients, newSpecies: [], approvals: [],
      suggestedPetSafe: b.petSafe, bouquet: { ...b, ...derived, defaultGreeting: '愿花香带来好心情。' },
      media: { cover: 'media/cover/cover.jpg', coverThumb: 'media/cover/cover-600.jpg' },
    };
  });
  // 同一进程生成可复现且转码后仍互异的真实 JPEG，供媒体审计与增量上传对账。
  execFileSync('python3', ['-c', `
import json, sys
from pathlib import Path
from PIL import Image, ImageDraw
def write(file, size, bg, i):
    file.parent.mkdir(parents=True, exist_ok=True)
    im = Image.new('RGB', (size, size), bg)
    draw = ImageDraw.Draw(im)
    draw.ellipse([size//4, size//4, 3*size//4, 3*size//4], fill=(220, 120, 150))
    for bit in range(9):
        if i & (1 << bit):
            x, y = size*(3 + bit%3)//8, size*(3 + bit//3)//8
            draw.rectangle([x, y, x+size//16, y+size//16], fill=(80, 130, 60))
    im.save(file, quality=90)
species, jobs = json.load(sys.stdin)
for i, key in enumerate(species):
    write(Path('species', key, 'images/specimen.jpg'), 960, 'white', i)
for i, key in enumerate(jobs):
    for size, name in [(1200, 'cover.jpg'), (600, 'cover-600.jpg')]:
        write(Path('jobs', key, 'media/cover', name), size, (246,246,248), i+1)
`], { cwd: dir, input: JSON.stringify([species, jobs].map(rows => rows.map(row => row.id))) });

  const generation = 'g-initial-fixture';
  const entries = {};
  const approvals = [];
  const check = (id, qa) => {
    assert.equal(qa.summary.canApprove, true, id + ': ' + qa.checks.filter(c => c.level !== 'pass').map(c => c.message));
    qa.generatedAt = fixtureTime;
  };
  for (const job of jobs) {
    const jobDir = path.join(dir, 'jobs', job.id);
    const qa = runAutoQA(job, { jobDir, catalog: species, petSafetyDb: PET_SAFETY_DB });
    check(job.id, qa);
    qa.qaDigest = recomputeCanonicalQaDigest(qa);
    entries[job.id] = { jobUpdatedAt: job.updatedAt, petRevision: qa.petRevision, rulesDigest: QA_RULES_DIGEST,
      petDbDigest: PET_DB_DIGEST, qaDigest: qa.qaDigest, qa };
    if (job.materialType === 'artificial') continue;
    const coverSha256 = sha256Hex(fs.readFileSync(path.join(jobDir, job.media.cover)));
    const { contentSha256 } = computeBouquetApprovalFingerprint(job, coverSha256);
    approvals.push({ jobId: job.id, bouquetId: job.bouquet.id, contentSha256, coverSha256,
      qaDigest: qa.qaDigest, petDbDigest: PET_DB_DIGEST, approvedBy: 'studio-lead-offline-test', approvedAt: fixtureTime });
  }
  const approvedIds = new Set(approvals.map(row => row.jobId));
  assert.equal(approvedIds.size, 24);
  const selected = jobs.filter(job => approvedIds.has(job.id));
  assert.equal(selected.length, 24);
  assert.ok(selected.every(job => job.status === 'published'));
  for (const sp of species) {
    sp.status = 'published';
    sp.imageKey = 'images/specimen.jpg';
    sp.qaReport = runSpeciesAutoQa(sp, { speciesDir: path.join(dir, 'species', sp.id), petSafetyDb: PET_SAFETY_DB });
    check(sp.id, sp.qaReport);
  }
  const save = (name, data) => fs.writeFileSync(path.join(dir, name), JSON.stringify(data));
  save('species/species.json', { version: 1, species });
  save('jobs.json', { version: 2, generation, jobs });
  save('qa-cache.json', { version: 1, generation, rulesDigest: QA_RULES_DIGEST, petDbDigest: PET_DB_DIGEST, entries });
  save(approvalsFile, { version: 1, bouquets: approvals });
}

// 每组使用隔离副本，避免跨组写入影响故障注入或只读断言。
const fixtureDir = makeTempDir('initial-signed-release');
await runTest('4. sync-cloudbase --dry-run blocks isolated 124 missing QA + dianthus tag + 24 unapproved and passes signed snapshot with 0 blockers', async () => {
  initialReleaseFixture(fixtureDir);
  const requiredFiles = ['jobs.json', 'qa-cache.json', 'species/species.json'].map(name => path.join(fixtureDir, name));
  const migrationFile = path.join(fixtureDir, approvalsFile);
  assert.ok(fs.existsSync(migrationFile));
  const filesToWatch = [...requiredFiles, migrationFile];
  const beforeHashes = filesToWatch.map((f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'));

  await checkInitialSnapshot(fixtureDir, migrationFile);
  const afterHashes = filesToWatch.map((f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'));
  assert.deepEqual(afterHashes, beforeHashes);
});

async function checkInitialSnapshot(realDataDir, migrationFile) {
  // 4.1 隔离临时副本负例注入：124 条缺失单花 QA + 相思梅非法 longLasting 标签 + 24 束无签核，必须精准拦截
  const negTmp = makeTempDir('neg-124-dianthus-24');
  try {
    const copyFixture = (src, dst) => {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    };

    const rawJobsDoc = JSON.parse(fs.readFileSync(path.join(realDataDir, 'jobs.json'), 'utf8'));
    const rawCacheDoc = JSON.parse(fs.readFileSync(path.join(realDataDir, 'qa-cache.json'), 'utf8'));
    const rawSpeciesDoc = JSON.parse(fs.readFileSync(path.join(realDataDir, 'species', 'species.json'), 'utf8'));

    const publishedJobs = rawJobsDoc.jobs
      .filter((j) => j && j.status === 'published' && j.materialType !== 'artificial')
      .map((j) => ({ ...j, approvals: [] }));
    assert.equal(publishedJobs.length, 24);

    let strippedQa = 0;
    let injectedDianthus = false;
    for (const sp of rawSpeciesDoc.species) {
      copyFixture(
        path.join(realDataDir, 'species', sp.id, 'images', 'specimen.jpg'),
        path.join(negTmp, 'species', sp.id, 'images', 'specimen.jpg'),
      );
      if (sp.id === 'dianthus-sweet-william') {
        sp.tags = Array.isArray(sp.tags)
          ? [...sp.tags.filter((t) => t !== 'longLasting'), 'longLasting']
          : ['romantic', 'longLasting'];
        sp.qaReport = null;
        strippedQa += 1;
        injectedDianthus = true;
      }
    }
    assert.equal(injectedDianthus, true, 'dianthus-sweet-william must exist in species catalog');
    for (const sp of rawSpeciesDoc.species) {
      if (strippedQa >= 124) break;
      if (sp.id === 'dianthus-sweet-william') continue;
      sp.qaReport = null;
      strippedQa += 1;
    }
    assert.equal(strippedQa, 124);

    for (const job of publishedJobs) {
      const srcCover = path.join(realDataDir, 'jobs', job.id, 'media', 'cover', 'cover.jpg');
      const srcThumb = path.join(realDataDir, 'jobs', job.id, 'media', 'cover', 'cover-600.jpg');
      copyFixture(srcCover, path.join(negTmp, 'jobs', job.id, 'media', 'cover', 'cover.jpg'));
      if (fs.existsSync(srcThumb)) {
        copyFixture(srcThumb, path.join(negTmp, 'jobs', job.id, 'media', 'cover', 'cover-600.jpg'));
      }
    }

    fs.mkdirSync(path.join(negTmp, 'species'), { recursive: true });
    fs.writeFileSync(path.join(negTmp, 'species', 'species.json'), JSON.stringify(rawSpeciesDoc), 'utf8');
    fs.writeFileSync(path.join(negTmp, 'jobs.json'), JSON.stringify({ ...rawJobsDoc, jobs: publishedJobs }), 'utf8');
    fs.writeFileSync(path.join(negTmp, 'qa-cache.json'), JSON.stringify(rawCacheDoc), 'utf8');

    const negRes = await runSyncCloudbase({ dryRun: true, dataDir: negTmp });
    assert.equal(negRes.ok, false);
    assert.equal(negRes.code, 'GATE_BLOCKED');
    assert.equal(negRes.networkRequests, 0);
    assert.equal(negRes.studioWrites, 0);
    assert.equal(negRes.stats.publishedSpeciesCount, 381);
    assert.equal(negRes.stats.publishedBouquetCount, 24);
    assert.equal(negRes.stats.freshBouquetCount, 23);
    assert.equal(negRes.stats.driedBouquetCount, 1);
    assert.equal(negRes.stats.petSafeBouquetCount, 9);
    assert.equal(negRes.stats.referencedSpeciesCount, 33);
    assert.equal(negRes.stats.expectedMediaRefs, 810);
    assert.equal(negRes.findingCounts.SPECIES_QA_MISSING, 124);
    assert.equal(negRes.findingCounts.BOUQUET_APPROVAL_MISSING, 24);
    assert.ok(
      negRes.findings.some((f) => f.id === 'dianthus-sweet-william' && f.code === 'SPECIES_EXPORT_BUILD_FAILED'),
      'Must flag dianthus-sweet-william invalid longLasting tag',
    );
  } finally {
    fs.rmSync(negTmp, { recursive: true, force: true });
  }

  // 4.2 固定签核样本 + migration-approvals-initial-24.json：CLI --dry-run 必须退出 0 且 0 阻断
  const syncCliPath = path.join(REPO_ROOT, 'tools', 'asset-pipeline', 'cli', 'sync-cloudbase.mjs');
  const cliProc = spawnSync(
    process.execPath,
    [syncCliPath, '--dry-run', '--data-dir', realDataDir, '--migration-approvals', migrationFile, '--json'],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  );
  assert.equal(cliProc.status, 0, `Fixture --dry-run CLI must exit 0, stderr=${cliProc.stderr}`);
  const liveRes = JSON.parse(cliProc.stdout);
  assert.equal(liveRes.ok, true);
  assert.equal(liveRes.mode, 'dry-run');
  assert.equal(liveRes.networkRequests, 0);
  assert.equal(liveRes.studioWrites, 0);
  assert.equal(liveRes.findings, undefined);
  assert.equal(liveRes.stats.publishedSpeciesCount, 381);
  assert.equal(liveRes.stats.publishedBouquetCount, 24);
  assert.equal(liveRes.stats.freshBouquetCount, 23);
  assert.equal(liveRes.stats.driedBouquetCount, 1);
  assert.equal(liveRes.stats.petSafeBouquetCount, 9);
  assert.equal(liveRes.stats.referencedSpeciesCount, 33);
  assert.equal(liveRes.stats.expectedMediaRefs, 810);
  assert.equal(liveRes.stats.mediaObjects, 810);
  assert.equal(liveRes.diff.uploadCount, liveRes.stats.totalObjects);

}

// =========================================================================
// 5. 隔离干净 381+24 快照全链路验证（首传 → 重复 0 上传 → 改文案 0 媒体上传 → 改单图仅传 2 衍生图）
// =========================================================================
await runTest('5. sync-cloudbase clean 381+24 isolated snapshot: full pack, no-op repeat, copy-only 0 media, 1-image diff', async () => {
  const tmp = makeTempDir('clean-381-24');
  const cacheDir = path.join(tmp, 'transcode-cache');
  const snapDir = path.join(tmp, 'studio-snapshot');
  try {
    fs.cpSync(fixtureDir, snapDir, { recursive: true });
    const read = name => JSON.parse(fs.readFileSync(path.join(snapDir, name), 'utf8'));
    const rawJobsDoc = read('jobs.json');
    const rawCacheDoc = read('qa-cache.json');
    const rawSpeciesDoc = read('species/species.json');
    const selectedJobs = rawJobsDoc.jobs;
    const migrationEntries = read(approvalsFile).bouquets;
    const ids = new Set(migrationEntries.map(row => row.jobId));
    assert.equal(selectedJobs.filter(j => ids.has(j.id) && j.status === 'published').length, 24);
    assert.ok(selectedJobs.some(j => j.status === 'published' && j.materialType === 'artificial'));

    // 搭建内存云端环境（三函数 + 对象存储）
    const dal = createFloraDal({ driver: 'memory', envId: ENV_ID, privateBucket: PRIVATE_BUCKET });
    const catalogHandler = createCatalogHandler({ catalogRepo: dal.catalogRepo, objectStore: dal.objectStore });
    const publishHandler = createPublishHandler({ verifyAdminCaller, catalogRepo: dal.catalogRepo, objectStore: dal.objectStore, envId: ENV_ID });
    const adminTransport = {
      async callAdmin(op, input) {
        return publishHandler({ apiVersion: 1, op, input }, makeIamContext());
      },
      async uploadStaging(key, buffer, meta) {
        return dal.objectStore.putStaging(key, buffer, meta);
      },
    };

    // 5.1 首次全量发布 381+24
    const run1 = await runSyncCloudbase({
      apply: true,
      env: ENV_ID,
      expectedEpoch: 0,
      dataDir: snapDir,
      cacheDir,
      migrationApprovalsObj: { version: 1, bouquets: migrationEntries },
      allowedEnvs: [ENV_ID],
      adminTransport,
    });
    assert.equal(run1.ok, true, `Clean 381+24 sync failed: ${JSON.stringify(run1.findings?.slice(0, 5))}`);
    assert.equal(run1.epoch, 1);
    assert.equal(run1.stats.publishedSpeciesCount, 381);
    assert.equal(run1.stats.publishedBouquetCount, 24);
    assert.equal(run1.stats.freshBouquetCount, 23);
    assert.equal(run1.stats.driedBouquetCount, 1);
    assert.equal(run1.stats.petSafeBouquetCount, 9);
    assert.equal(run1.stats.referencedSpeciesCount, 33);
    assert.equal(run1.stats.expectedMediaRefs, 810);

    // 经公开读入口回读，验证 0 私密字段、0 AI 字样、0 仿真花、反向倒排准确
    const boot = await catalogHandler({ apiVersion: 1, op: 'catalog.bootstrap', input: {} });
    assert.equal(boot.data.epoch, 1);
    assert.equal(boot.data.version, run1.version);
    const pageB = await catalogHandler({ apiVersion: 1, op: 'catalog.page', input: { version: run1.version, kind: 'bouquet', limit: 30 } });
    assert.equal(pageB.data.total, 24);
    assert.ok(pageB.data.items.every((b) => b.materialType !== 'artificial'));
    // 校验打包 summary 两级形态派生字段：花束容器必带合法 sizeTier，非花束不带 sizeTier，detail 绝不写入 sizeTier/subForm
    const bqContainerForms = new Set(['korean-bouquet', 'french-bouquet', 'mini-bouquet', 'creative-bouquet']);
    const bqContainerItems = pageB.data.items.filter((b) => bqContainerForms.has(b.form));
    const nonBqItems = pageB.data.items.filter((b) => !bqContainerForms.has(b.form));
    assert.ok(bqContainerItems.length > 0 && bqContainerItems.every((b) => ['handheld', 'standard', 'grand'].includes(b.sizeTier) && !('subForm' in b)));
    assert.ok(nonBqItems.length > 0 && nonBqItems.every((b) => !('sizeTier' in b)));
    const detailB0 = await catalogHandler({ apiVersion: 1, op: 'catalog.detail', input: { version: run1.version, kind: 'bouquet', id: bqContainerItems[0].id } });
    assert.equal('sizeTier' in detailB0.data.item, false);
    assert.equal('subForm' in detailB0.data.item, false);
    const detailBlob = JSON.stringify(detailB0.data.item);
    assert.doesNotMatch(detailBlob, /authorCaption|userPrompt|aiReason|sourceMeta|provenance|approvals|qaReport/);

    // 5.2 重复规划上传数 = 0（no-op，epoch 仍为 1）
    const run2 = await runSyncCloudbase({
      apply: true,
      env: ENV_ID,
      expectedEpoch: 1,
      dataDir: snapDir,
      cacheDir,
      migrationApprovalsObj: { version: 1, bouquets: migrationEntries },
      allowedEnvs: [ENV_ID],
      adminTransport,
    });
    assert.equal(run2.ok, true);
    assert.equal(run2.noOp, true);
    assert.equal(run2.epoch, 1);
    assert.equal(run2.diff.uploadCount, 0);

    // 5.3 仅改 1 束文案（defaultGreeting），重新算 QA 缓存与签核：媒体上传数必须 === 0！
    const targetJob = selectedJobs.find((j) => j.status === 'published');
    targetJob.bouquet.defaultGreeting = '愿今日温柔明亮，花开恰好。';
    targetJob.updatedAt = '2026-12-27T08:10:00.000Z';
    const newQa = runAutoQA(targetJob, {
      jobDir: path.join(snapDir, 'jobs', targetJob.id),
      catalog: rawSpeciesDoc.species,
      petSafetyDb: PET_SAFETY_DB,
    });
    assert.equal(newQa.summary.canApprove, true);
    rawCacheDoc.entries[targetJob.id] = {
      jobUpdatedAt: targetJob.updatedAt,
      petRevision: newQa.petRevision,
      rulesDigest: QA_RULES_DIGEST,
      petDbDigest: PET_DB_DIGEST,
      qaDigest: newQa.qaDigest,
      qa: newQa,
    };
    const nextGen = 'g-copy-edit-test-2';
    fs.writeFileSync(path.join(snapDir, 'jobs.json'), JSON.stringify({ ...rawJobsDoc, generation: nextGen, jobs: selectedJobs }), 'utf8');
    fs.writeFileSync(path.join(snapDir, 'qa-cache.json'), JSON.stringify({ ...rawCacheDoc, generation: nextGen }), 'utf8');

    const targetCoverSha = crypto.createHash('sha256').update(
      fs.readFileSync(path.join(snapDir, 'jobs', targetJob.id, 'media', 'cover', 'cover.jpg')),
    ).digest('hex');
    const targetFp = computeBouquetApprovalFingerprint(targetJob, targetCoverSha);
    const updatedMigrations = migrationEntries.map((m) =>
      m.bouquetId === (targetJob.bouquet?.id || targetJob.id)
        ? { ...m, contentSha256: targetFp.contentSha256, coverSha256: targetCoverSha, qaDigest: newQa.qaDigest }
        : m,
    );

    const run3 = await runSyncCloudbase({
      apply: true,
      env: ENV_ID,
      expectedEpoch: 1,
      dataDir: snapDir,
      cacheDir,
      migrationApprovalsObj: { version: 1, bouquets: updatedMigrations },
      allowedEnvs: [ENV_ID],
      adminTransport,
    });
    assert.equal(run3.ok, true);
    assert.equal(run3.epoch, 2);
    assert.equal(run3.diff.uploadMediaCount, 0, 'Copy-only edit must upload 0 media files');
    assert.ok(run3.diff.uploadJsonCount > 0 && run3.diff.uploadJsonCount <= 10);

    // 5.4 仅改 1 张花束封面图：仅上传该图对应的 2 个新衍生媒体（1 WebP + 1 JPG）
    const coverPath = path.join(snapDir, 'jobs', targetJob.id, 'media', 'cover', 'cover.jpg');
    fs.unlinkSync(coverPath); // 仅修改副本，绝不影响原始文件
    fs.writeFileSync(coverPath, makeTestJpegBuffer(1200, 1200, [246, 246, 248], [215, 110, 145]));
    const newCoverSha = crypto.createHash('sha256').update(fs.readFileSync(coverPath)).digest('hex');
    const newQaImg = runAutoQA(targetJob, {
      jobDir: path.join(snapDir, 'jobs', targetJob.id),
      catalog: rawSpeciesDoc.species,
      petSafetyDb: PET_SAFETY_DB,
    });
    assert.equal(newQaImg.summary.canApprove, true);
    rawCacheDoc.entries[targetJob.id] = {
      jobUpdatedAt: targetJob.updatedAt,
      petRevision: newQaImg.petRevision,
      rulesDigest: QA_RULES_DIGEST,
      petDbDigest: PET_DB_DIGEST,
      qaDigest: newQaImg.qaDigest,
      qa: newQaImg,
    };
    const nextGen3 = 'g-img-edit-test-3';
    fs.writeFileSync(path.join(snapDir, 'jobs.json'), JSON.stringify({ ...rawJobsDoc, generation: nextGen3, jobs: selectedJobs }), 'utf8');
    fs.writeFileSync(path.join(snapDir, 'qa-cache.json'), JSON.stringify({ ...rawCacheDoc, generation: nextGen3 }), 'utf8');
    const targetFp3 = computeBouquetApprovalFingerprint(targetJob, newCoverSha);
    const updatedMigrations3 = updatedMigrations.map((m) =>
      m.bouquetId === (targetJob.bouquet?.id || targetJob.id)
        ? { ...m, contentSha256: targetFp3.contentSha256, coverSha256: newCoverSha, qaDigest: newQaImg.qaDigest }
        : m,
    );

    const run4 = await runSyncCloudbase({
      apply: true,
      env: ENV_ID,
      expectedEpoch: 2,
      dataDir: snapDir,
      cacheDir,
      migrationApprovalsObj: { version: 1, bouquets: updatedMigrations3 },
      allowedEnvs: [ENV_ID],
      adminTransport,
    });
    assert.equal(run4.ok, true);
    assert.equal(run4.epoch, 3);
    assert.equal(run4.diff.uploadMediaCount, 2, 'Single image edit must upload exactly 2 derived media objects');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// =========================================================================
// 6. 故障注入与红线攻击拦截全覆盖（每项均 100% 阻断且旧指针保持可读）
// =========================================================================
await runTest('6. Fault & attack injection: forbidden flags, leaks, symlinks, yellow QA, artificial/processed petSafe, quantity, drift, CAS, lost response', async () => {
  // 6.1 禁用旁路参数拦截
  for (const bad of ['--all', '--force', '--skip-qa', '--skip-pet', '--allow-unapproved']) {
    assert.throws(() => parseSyncCliArgs([bad]), /FORBIDDEN_FLAG/);
  }
  assert.throws(() => parseSyncCliArgs(['--apply']), /MISSING_ENV/);
  assert.throws(() => parseSyncCliArgs(['--apply', '--env', ENV_ID]), /MISSING_EPOCH/);

  // 构造最小干净快照（1 束 + 对应单花，毫秒级复跑各项攻击注入）
  const realDataDir = fixtureDir;
  const rawJobsDoc = JSON.parse(fs.readFileSync(path.join(realDataDir, 'jobs.json'), 'utf8'));
  const rawSpeciesDoc = JSON.parse(fs.readFileSync(path.join(realDataDir, 'species', 'species.json'), 'utf8'));

  const baseJob = rawJobsDoc.jobs.find((j) => j.status === 'published' && j.bouquet?.petSafe === true);
  assert.ok(baseJob);
  const neededSpeciesIds = new Set(baseJob.bouquet.speciesIds);
  const baseSpeciesList = rawSpeciesDoc.species.filter((s) => neededSpeciesIds.has(s.id));

  function buildMiniSnapshot(mutateFn = null) {
    const dir = makeTempDir('mini-inject');
    const jobsClone = [JSON.parse(JSON.stringify(baseJob))];
    const speciesClone = JSON.parse(JSON.stringify(baseSpeciesList));
    const job = jobsClone[0];

    // 复制媒体（真实普通文件）
    const jobMediaDir = path.join(dir, 'jobs', job.id, 'media', 'cover');
    fs.mkdirSync(jobMediaDir, { recursive: true });
    fs.copyFileSync(path.join(realDataDir, 'jobs', job.id, 'media', 'cover', 'cover.jpg'), path.join(jobMediaDir, 'cover.jpg'));
    fs.copyFileSync(path.join(realDataDir, 'jobs', job.id, 'media', 'cover', 'cover-600.jpg'), path.join(jobMediaDir, 'cover-600.jpg'));

    for (const sp of speciesClone) {
      const spImgDir = path.join(dir, 'species', sp.id, 'images');
      fs.mkdirSync(spImgDir, { recursive: true });
      fs.copyFileSync(path.join(realDataDir, 'species', sp.id, 'images', 'specimen.jpg'), path.join(spImgDir, 'specimen.jpg'));
      sp.qaReport = runSpeciesAutoQa(sp, { speciesDir: path.join(dir, 'species', sp.id), petSafetyDb: PET_SAFETY_DB });
    }

    const qa = runAutoQA(job, { jobDir: path.join(dir, 'jobs', job.id), catalog: speciesClone, petSafetyDb: PET_SAFETY_DB });
    const coverSha = crypto.createHash('sha256').update(fs.readFileSync(path.join(jobMediaDir, 'cover.jpg'))).digest('hex');
    const fp = computeBouquetApprovalFingerprint(job, coverSha);
    job.approvals = [{
      approvedBy: 'tester',
      approvedAt: '2026-12-27T08:00:00.000Z',
      qaDigest: qa.qaDigest,
      petDbDigest: PET_DB_DIGEST,
      contentSha256: fp.contentSha256,
      coverSha256: coverSha,
    }];

    const gen = 'g-mini-1';
    const cacheDoc = {
      version: 1,
      generation: gen,
      rulesDigest: QA_RULES_DIGEST,
      petDbDigest: PET_DB_DIGEST,
      entries: {
        [job.id]: {
          jobUpdatedAt: job.updatedAt,
          petRevision: qa.petRevision,
          rulesDigest: QA_RULES_DIGEST,
          petDbDigest: PET_DB_DIGEST,
          qaDigest: qa.qaDigest,
          qa,
        },
      },
    };

    if (mutateFn) mutateFn({ dir, jobs: jobsClone, species: speciesClone, cacheDoc, job });

    fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify({ version: 2, generation: gen, jobs: jobsClone }), 'utf8');
    fs.writeFileSync(path.join(dir, 'qa-cache.json'), JSON.stringify(cacheDoc), 'utf8');
    fs.writeFileSync(path.join(dir, 'species', 'species.json'), JSON.stringify({ version: 1, species: speciesClone }), 'utf8');
    return dir;
  }

  // 先在独立云端发布一个干净 v1 作为旧指针基线
  const dal = createFloraDal({ driver: 'memory', envId: ENV_ID, privateBucket: PRIVATE_BUCKET });
  const catalogHandler = createCatalogHandler({ catalogRepo: dal.catalogRepo, objectStore: dal.objectStore });
  const publishHandler = createPublishHandler({ verifyAdminCaller, catalogRepo: dal.catalogRepo, objectStore: dal.objectStore, envId: ENV_ID });
  const baseTransport = {
    async callAdmin(op, input) {
      return publishHandler({ apiVersion: 1, op, input }, makeIamContext());
    },
    async uploadStaging(key, buffer, meta) {
      return dal.objectStore.putStaging(key, buffer, meta);
    },
  };

  const cleanDir = buildMiniSnapshot();
  try {
    const baseline = await runSyncCloudbase({
      apply: true,
      env: ENV_ID,
      expectedEpoch: 0,
      dataDir: cleanDir,
      allowedEnvs: [ENV_ID],
      adminTransport: baseTransport,
    });
    assert.equal(baseline.ok, true);
    assert.equal(baseline.epoch, 1);

    const assertOldPointerHealthy = async () => {
      const boot = await catalogHandler({ apiVersion: 1, op: 'catalog.bootstrap', input: {} });
      assert.equal(boot.code, 0);
      assert.equal(boot.data.epoch, 1);
      assert.equal(boot.data.version, baseline.version);
    };

    // 6.2 私有原文泄露进公开字段（authorCaption 穿透 defaultGreeting）
    const leakDir = buildMiniSnapshot(({ job, cacheDoc }) => {
      job.authorCaption = '内部原帖私密配文仅供编审参考';
      job.bouquet.defaultGreeting = '送你内部原帖私密配文仅供编审参考';
      const qa2 = runAutoQA(job, { jobDir: path.join(cleanDir, 'jobs', job.id), catalog: baseSpeciesList, petSafetyDb: PET_SAFETY_DB });
      cacheDoc.entries[job.id].qa = qa2;
      cacheDoc.entries[job.id].qaDigest = qa2.qaDigest;
      job.approvals[0].qaDigest = qa2.qaDigest;
      job.approvals[0].contentSha256 = computeBouquetApprovalFingerprint(job, job.approvals[0].coverSha256).contentSha256;
    });
    try {
      const r = await runSyncCloudbase({ dryRun: true, dataDir: leakDir });
      assert.equal(r.ok, false);
      assert.ok(r.findings.some((f) => f.code === 'PRIVATE_TEXT_PENETRATION'));
    } finally {
      fs.rmSync(leakDir, { recursive: true, force: true });
    }

    // 6.3 符号链接替换 cover.jpg -> 阻断
    const symDir = buildMiniSnapshot(({ dir, job }) => {
      const cover = path.join(dir, 'jobs', job.id, 'media', 'cover', 'cover.jpg');
      const alt = path.join(dir, 'real-outside.jpg');
      fs.copyFileSync(cover, alt);
      fs.unlinkSync(cover);
      fs.symlinkSync(alt, cover);
    });
    try {
      const r = await runSyncCloudbase({ dryRun: true, dataDir: symDir });
      assert.equal(r.ok, false);
      assert.ok(r.findings.some((f) => f.code === 'BOUQUET_MEDIA_PATH_INVALID' && f.detail.includes('MEDIA_SYMLINK_FORBIDDEN')));
    } finally {
      fs.rmSync(symDir, { recursive: true, force: true });
    }

    // 6.4 黄灯警告 QA -> 阻断
    const warnDir = buildMiniSnapshot(({ job, cacheDoc }) => {
      const qaWarn = JSON.parse(JSON.stringify(cacheDoc.entries[job.id].qa));
      qaWarn.checks[0].level = 'warn';
      qaWarn.summary.warned = 1;
      qaWarn.summary.passed -= 1;
      qaWarn.summary.canApprove = false;
      cacheDoc.entries[job.id].qa = qaWarn;
    });
    try {
      const r = await runSyncCloudbase({ dryRun: true, dataDir: warnDir });
      assert.equal(r.ok, false);
      assert.ok(r.findings.some((f) => f.code === 'BOUQUET_QA_CACHE_INVALID' || f.code === 'BOUQUET_QA_DIGEST_TAMPERED'));
    } finally {
      fs.rmSync(warnDir, { recursive: true, force: true });
    }

    // 6.5 仿真花挂靠植物引用 -> 阻断（pet-db-audit 或同步门禁双重拦截）
    const artDir = buildMiniSnapshot(({ job }) => {
      job.materialType = 'artificial';
      job.bouquet.materialType = 'artificial';
    });
    try {
      await assert.rejects(() => runSyncCloudbase({ dryRun: true, dataDir: artDir }), /PET_AUDIT_SNAPSHOT_FAILED/);
    } finally {
      fs.rmSync(artDir, { recursive: true, force: true });
    }

    // 6.6 伪造加工变体安全（rose-ice-blue 标 petSafe=true）-> 阻断
    const procDir = buildMiniSnapshot(({ dir, species }) => {
      const iceBlue = rawSpeciesDoc.species.find((s) => s.id === 'rose-ice-blue');
      assert.ok(iceBlue);
      const fake = JSON.parse(JSON.stringify(iceBlue));
      fake.petSafe = true;
      fake.petLabel = '对猫狗友好';
      species.push(fake);
      const spDir = path.join(dir, 'species', fake.id, 'images');
      fs.mkdirSync(spDir, { recursive: true });
      fs.copyFileSync(path.join(realDataDir, 'species', fake.id, 'images', 'specimen.jpg'), path.join(spDir, 'specimen.jpg'));
    });
    try {
      await assert.rejects(() => runSyncCloudbase({ dryRun: true, dataDir: procDir }), /PET_AUDIT_SNAPSHOT_FAILED/);
    } finally {
      fs.rmSync(procDir, { recursive: true, force: true });
    }

    // 6.7 数量词（3枝）注入配方摘要 -> 阻断
    const qtyDir = buildMiniSnapshot(({ job }) => {
      job.bouquet.recipeSummary.main = `${job.bouquet.recipeSummary.main} 3枝`;
    });
    try {
      const r = await runSyncCloudbase({ dryRun: true, dataDir: qtyDir });
      assert.equal(r.ok, false);
    } finally {
      fs.rmSync(qtyDir, { recursive: true, force: true });
    }

    // 6.8 读取期间快照代际漂移 -> 整批作废
    await assert.rejects(
      () => runSyncCloudbase({
        dryRun: true,
        dataDir: cleanDir,
        beforeDriftCheckHook: (snap) => {
          const p = path.join(snap.dataDir, 'jobs.json');
          fs.writeFileSync(p, fs.readFileSync(p, 'utf8') + ' ', 'utf8');
        },
      }),
      /SNAPSHOT_DRIFT/,
    );
    // 还原 cleanDir/jobs.json 末尾空格
    const cleanJobsPath = path.join(cleanDir, 'jobs.json');
    fs.writeFileSync(cleanJobsPath, fs.readFileSync(cleanJobsPath, 'utf8').trim(), 'utf8');

    // 6.9 上传中断 + 错误环境 + 过期 expectedEpoch 冲突 -> 旧指针完好可读
    const wrongEnv = await runSyncCloudbase({
      apply: true,
      env: 'wrong-env',
      expectedEpoch: 1,
      dataDir: cleanDir,
      allowedEnvs: [ENV_ID],
      adminTransport: baseTransport,
    });
    assert.equal(wrongEnv.ok, false);
    assert.equal(wrongEnv.code, 'ENV_NOT_AUTHORIZED');
    await assertOldPointerHealthy();

    // 修改文案构造 v2 以测试上传中断与响应丢失恢复
    const v2Dir = buildMiniSnapshot(({ job, cacheDoc }) => {
      job.bouquet.defaultGreeting = '愿微风与花香常伴左右。';
      const qa2 = runAutoQA(job, { jobDir: path.join(cleanDir, 'jobs', job.id), catalog: baseSpeciesList, petSafetyDb: PET_SAFETY_DB });
      cacheDoc.entries[job.id].qa = qa2;
      cacheDoc.entries[job.id].qaDigest = qa2.qaDigest;
      job.approvals[0].qaDigest = qa2.qaDigest;
      job.approvals[0].contentSha256 = computeBouquetApprovalFingerprint(job, job.approvals[0].coverSha256).contentSha256;
    });
    try {
      // 模拟上传中途断网
      const failUploadTransport = {
        callAdmin: baseTransport.callAdmin,
        async uploadStaging() {
          throw new Error('simulated_network_drop');
        },
      };
      await assert.rejects(
        () => runSyncCloudbase({
          apply: true,
          env: ENV_ID,
          expectedEpoch: 1,
          dataDir: v2Dir,
          allowedEnvs: [ENV_ID],
          adminTransport: failUploadTransport,
        }),
        /STAGING_UPLOAD_FAILED/,
      );
      await assertOldPointerHealthy();

      // 模拟过期 expectedEpoch=0 CAS 冲突
      const casFail = await runSyncCloudbase({
        apply: true,
        env: ENV_ID,
        expectedEpoch: 0,
        dataDir: v2Dir,
        allowedEnvs: [ENV_ID],
        adminTransport: baseTransport,
      });
      assert.equal(casFail.ok, false);
      assert.equal(casFail.code, ERROR_CODES.VERSION_CONFLICT);
      await assertOldPointerHealthy();

      // 模拟 seal 与激活同事务提交成功但回包丢失 -> 自动查 catalog.admin.status 恢复成功，不重复发布
      const dropReplyTransport = {
        uploadStaging: baseTransport.uploadStaging,
        async callAdmin(op, input) {
          const res = await baseTransport.callAdmin(op, input);
          if (op === 'catalog.admin.seal') {
            throw new Error('simulated_reply_timeout_after_commit');
          }
          return res;
        },
      };
      const recovered = await runSyncCloudbase({
        apply: true,
        env: ENV_ID,
        expectedEpoch: 1,
        dataDir: v2Dir,
        allowedEnvs: [ENV_ID],
        adminTransport: dropReplyTransport,
      });
      assert.equal(recovered.ok, true);
      assert.equal(recovered.recoveredFromStatus, true);
      assert.equal(recovered.epoch, 2);
    } finally {
      fs.rmSync(v2Dir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(cleanDir, { recursive: true, force: true });
  }
});
fs.rmSync(fixtureDir, { recursive: true, force: true });

// =========================================================================
// 7. G1 & G7: 独立云函数最小闭包打包、真实 ESM 动态导入校验与最小权限登录模板审计
// =========================================================================
await runTest('7. G1/G7: build-cloudfunctions isolated bundles boot via real ESM import & roles-login.template.sql audit', async () => {
  const buildOut = fs.realpathSync(makeTempDir('cf-dist'));
  try {
    const { reports } = buildAllCloudFunctions({ outDir: buildOut });
    assert.equal(reports.length, 3);
    for (const r of reports) {
      assert.equal(r.errors.length, 0);
      assert.ok(r.mjsCount >= 8);
      assert.equal(r.cjsSmokeCode, 50301);

      // 产物目录切换为 CommonJS 入口 index.js，且仓内源码 package.json 保持原样未改动
      const outPkg = JSON.parse(fs.readFileSync(path.join(buildOut, r.name, 'package.json'), 'utf8'));
      assert.equal(outPkg.main, 'index.js');
      assert.equal(Object.hasOwn(outPkg, 'type'), false);
      assert.equal(fs.existsSync(path.join(buildOut, r.name, 'index.js')), true);

      const srcPkg = JSON.parse(fs.readFileSync(path.join(THIS_DIR, '..', r.name, 'package.json'), 'utf8'));
      assert.equal(srcPkg.main, 'index.mjs');
      assert.equal(srcPkg.type, 'module');
    }

    // 确认三组打包产物均可作为独立 ESM 模块零依赖缺失直接加载
    const catMod = await import(`file://${path.join(buildOut, 'flora-catalog', 'index.mjs')}`);
    const pubMod = await import(`file://${path.join(buildOut, 'flora-catalog-publish', 'index.mjs')}`);
    const usrMod = await import(`file://${path.join(buildOut, 'flora-user', 'index.mjs')}`);
    assert.equal(typeof catMod.main, 'function');
    assert.equal(typeof pubMod.main, 'function');
    assert.equal(typeof usrMod.main, 'function');
    const prevEnv = process.env.FLORA_ENV_ID;
    try {
      process.env.FLORA_ENV_ID = ' ';
      for (const mod of [catMod, pubMod, usrMod]) {
        const failure = await mod.main({});
        assert.equal(failure.code, 50301);
        assert.ok(failure.requestId && !JSON.stringify(failure).includes('CONFIG_UNVERIFIED'));
      }
    } finally {
      if (prevEnv === undefined) delete process.env.FLORA_ENV_ID;
      else process.env.FLORA_ENV_ID = prevEnv;
    }

    // 确认物理隔离：flora-catalog 目录不存在 publish-service / user-service / memory.mjs
    assert.equal(fs.existsSync(path.join(buildOut, 'flora-catalog', '_shared', 'publish-service.mjs')), false);
    assert.equal(fs.existsSync(path.join(buildOut, 'flora-catalog', '_shared', 'user-service.mjs')), false);
    assert.equal(fs.existsSync(path.join(buildOut, 'flora-catalog', '_shared', 'dal', 'memory.mjs')), false);
    assert.equal(fs.existsSync(path.join(buildOut, 'flora-catalog-publish', '_shared', 'catalog-service.mjs')), false);
    assert.equal(fs.existsSync(path.join(buildOut, 'flora-catalog-publish', '_shared', 'user-service.mjs')), false);
    assert.equal(fs.existsSync(path.join(buildOut, 'flora-user', '_shared', 'publish-service.mjs')), false);
    assert.equal(fs.existsSync(path.join(buildOut, 'flora-user', '_shared', 'feedback-admin-service.mjs')), false);
    assert.equal(fs.existsSync(path.join(buildOut, 'flora-catalog-publish', '_shared', 'dal', 'memory.mjs')), false);
    assert.equal(fs.existsSync(path.join(buildOut, 'flora-catalog', '_shared', 'feedback-core.mjs')), false);
    assert.equal(fs.existsSync(path.join(buildOut, 'flora-user', '_shared', 'catalog-service.mjs')), false);
    assert.equal(fs.existsSync(path.join(buildOut, 'flora-user', '_shared', 'runtime', 'rate-limiter.mjs')), true);
  } finally {
    fs.rmSync(buildOut, { recursive: true, force: true });
  }

  // G7: roles-login.template.sql 最小权限审计 + schema.sql 幂等性审计
  const rolesSql = fs.readFileSync(path.join(THIS_DIR, '..', '_shared', 'dal', 'roles-login.template.sql'), 'utf8');
  assert.match(rolesSql, /flora_reader_login/);
  assert.match(rolesSql, /flora_publisher_login/);
  assert.match(rolesSql, /flora_user_login/);
  assert.match(rolesSql, /GRANT flora_catalog_reader TO flora_reader_login/);
  assert.match(rolesSql, /GRANT flora_catalog_publisher TO flora_publisher_login/);
  assert.match(rolesSql, /GRANT flora_user_app TO flora_user_login/);
  assert.match(rolesSql, /REVOKE CREATE ON SCHEMA public FROM PUBLIC/);
  assert.match(rolesSql, /REVOKE USAGE ON SCHEMA public FROM PUBLIC/);
  assert.match(rolesSql, /rolbypassrls/);
  assert.match(rolesSql, /NOBYPASSRLS/);
  assert.match(rolesSql, /<REPLACE_WITH_STRONG_PASSWORD_READER>/);

  const schemaSql = fs.readFileSync(path.join(THIS_DIR, '..', '_shared', 'dal', 'schema.sql'), 'utf8');
  assert.match(schemaSql, /CREATE TABLE IF NOT EXISTS flora\.releases/);
  assert.match(schemaSql, /DROP POLICY IF EXISTS flora_rate_limits_owner ON flora\.rate_limits/);
});

// =========================================================================
// 8. G2/G4/G7: 四逻辑桶 ObjectStore + 低并发 promote() 幂等跳过 + document 健壮性
// =========================================================================
await runTest('8. G2/G4/G7: CloudBase 4-bucket ObjectStore SHA-256 verification, low-concurrency promote() + skip existing, document SDK wrapper', async () => {
  // 8.1 CloudBase ObjectStore 4 逻辑桶前缀隔离与真字节 SHA-256 校验（绝不信 ETag）
  const rawBucket = new Map();
  const mockStorageClient = {
    async headObject(p) {
      const entry = rawBucket.get(p);
      return entry ? { exists: true, contentLength: entry.bytes.length, contentType: entry.contentType } : { exists: false };
    },
    async getObject(p) {
      const entry = rawBucket.get(p);
      return entry ? { bytes: Buffer.from(entry.bytes), contentType: entry.contentType, etag: 'forged-etag-never-trusted' } : null;
    },
    async putObject(p, bytes, meta = {}) {
      rawBucket.set(p, { bytes: Buffer.from(bytes), contentType: meta.contentType || 'application/octet-stream' });
    },
    async createObject(key, bytes, meta) {
      if (rawBucket.has(key)) throw Object.assign(new Error('conflict'), { statusCode: 409 });
      await this.putObject(key, bytes, meta);
    },
    async copyObject(src, dst, meta = {}) {
      const entry = rawBucket.get(src);
      if (!entry) throw new Error('missing');
      rawBucket.set(dst, { bytes: Buffer.from(entry.bytes), contentType: meta.contentType || entry.contentType });
    },
    async deleteObject(p) {
      return rawBucket.delete(p);
    },
  };

  // 非法逻辑桶名或重复逻辑桶名必须 fail-closed
  assert.throws(
    () => createCloudBaseObjectStore({ storageClient: mockStorageClient, publicBucketPrefix: '../evil' }),
    (err) => err.code === ERROR_CODES.SERVICE_UNAVAILABLE,
  );
  assert.throws(
    () => createCloudBaseObjectStore({ storageClient: mockStorageClient, publicBucketPrefix: 'public', stagingBucketPrefix: 'public' }),
    (err) => err.code === ERROR_CODES.SERVICE_UNAVAILABLE,
  );

  const cbStore = createCloudBaseObjectStore({
    storageClient: mockStorageClient,
    envId: ENV_ID,
    cosBucket: PRIVATE_BUCKET,
    publicOrigin: 'https://flora-prod.storage.tcloudbase.com/public',
  });
  const payload = Buffer.from(JSON.stringify({ hello: 'flora' }), 'utf8');
  const sha = crypto.createHash('sha256').update(payload).digest('hex');
  const key = `objects/${sha}.json`;

  await cbStore.putStaging(key, payload, { sha256: sha, contentType: 'application/json' });
  assert.ok(rawBucket.has(`staging/${key}`), 'staging 对象必须落入 staging/ 逻辑桶');
  assert.equal(rawBucket.has(`public/${key}`), false);

  // 正常回读重算 SHA-256 通过
  const okCheck = await cbStore.verifyStaging(key, sha, payload.length);
  assert.equal(okCheck.ok, true);
  const meta = { key, sha256: sha, bytes: payload.length, contentType: 'application/json' };
  assert.deepEqual((await cbStore.plan([meta])).missing, []);
  await assert.rejects(cbStore.putStaging(key, payload, meta));

  // 篡改 staging 字节后必须被真实 SHA-256 校验拦截（无视伪造 ETag）
  rawBucket.set(`staging/${key}`, { bytes: Buffer.from(JSON.stringify({ hello: 'tampered' }), 'utf8'), contentType: 'application/json' });
  const badCheck = await cbStore.verifyStaging(key, sha, payload.length);
  assert.equal(badCheck.ok, false);
  assert.equal(badCheck.reason, 'sha256_mismatch');

  // 还原并晋升至 public/ 逻辑桶，且自动清理 staging/
  await assert.rejects(cbStore.plan([meta]));
  rawBucket.delete(`staging/${key}`);
  await cbStore.putStaging(key, payload, { sha256: sha, contentType: 'application/json' });
  await cbStore.promoteToPublic(key);
  assert.ok(rawBucket.has(`public/${key}`), '晋升后必须落入 public/ 逻辑桶');
  assert.equal(rawBucket.has(`staging/${key}`), false, '晋升后应清理 staging/ 临时对象');
  const corrupt = Buffer.alloc(payload.length);
  rawBucket.set(`public/${key}`, { bytes: corrupt, contentType: meta.contentType });
  await assert.rejects(cbStore.promoteToPublic(key, meta));
  assert.equal(rawBucket.get(`public/${key}`).bytes, corrupt);
  assert.equal(cbStore.resolve(key), `https://flora-prod.storage.tcloudbase.com/public/${key}`);

  // 拒绝 ../ / %2f / NUL 越界路径
  for (const evil of ['../etc/passwd', 'objects/%2f' + 'a'.repeat(62) + '.json', 'objects/' + 'a'.repeat(64) + '.json\0']) {
    await assert.rejects(() => cbStore.getPublic(evil), (err) => err.code === ERROR_CODES.BAD_REQUEST);
  }

  // 8.2 G4: 低并发 promote() + 已存在 public 对象幂等跳过（零多余 verifyStaging/promoteToPublic）
  const file = `cloud://${ENV_ID}.${PRIVATE_BUCKET}/private-staging/avatars-staging/${'a'.repeat(32)}/${crypto.randomUUID()}.jpg`;
  await assert.rejects(cbStore.getPrivateObject(file, 200), e => e.code === 50301);
  const bounded = createCloudBaseObjectStore({ envId: ENV_ID, cosBucket: PRIVATE_BUCKET,
    storageClient: { ...mockStorageClient, async getBoundedObject(path, limit) {
      assert.ok(path.startsWith('private-staging/'));
      assert.equal(limit, 200);
      return { bytes: Buffer.alloc(limit+1), owner: 'owner' };
    } },
  });
  await assert.rejects(bounded.getPrivateObject(file, 200), e => e.code === 40001);
  await assert.rejects(bounded.getPrivateObject(file.replace('.jpg','.webp'), 200), e => e.code === 40001);
  const dal = createFloraDal({ driver: 'memory', envId: ENV_ID, privateBucket: PRIVATE_BUCKET });
  const bundle = buildSyntheticCatalogBundle(30);
  const { version } = bundle;
  const objs = bundle.objects;
  assert.equal(objs.length, 40);
  const service = createPublishService({ ...dal, envId: ENV_ID });
  await service.plan(planFor(bundle));
  // 前 10 个对象预先已在 public，后 30 个在 staging
  const preExistingKeys = new Set();
  for (let i = 0; i < objs.length; i += 1) {
    await dal.objectStore.putStaging(objs[i].key, objs[i].buffer, { sha256: objs[i].sha256, contentType: objs[i].contentType });
    if (i < 10) {
      await dal.objectStore.promoteToPublic(objs[i].key);
      preExistingKeys.add(objs[i].key);
    }
  }
  let inFlight = 0;
  let maxInFlight = 0;
  const verifiedKeys = [];
  const instrumentedStore = {
    ...dal.objectStore,
    async verifyStaging(k, expSha, expBytes) {
      verifiedKeys.push(k);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      try {
        return await dal.objectStore.verifyStaging(k, expSha, expBytes);
      } finally {
        inFlight -= 1;
      }
    },
  };
  const pubSvc = createPublishService({ catalogRepo: dal.catalogRepo, objectStore: instrumentedStore, envId: ENV_ID });
  const firstBatch = await pubSvc.promote({ env: ENV_ID, version, expectedEpoch: 0, offset: 0 });
  assert.equal(firstBatch.nextOffset, 30);
  const lastBatch = await pubSvc.promote({ env: ENV_ID, version, expectedEpoch: 0, offset: firstBatch.nextOffset });
  const sealRes = await pubSvc.seal({
    env: ENV_ID,
    version,
    objects: objs.map(({ key: k, sha256: s, bytes, contentType }) => ({ key: k, sha256: s, bytes, contentType })),
  });
  assert.equal(sealRes.state, 'ready');
  assert.equal(firstBatch.reused + lastBatch.reused, 10, '已存在的 10 个 public 对象必须幂等跳过');
  assert.equal(firstBatch.promoted + lastBatch.promoted, 30, '仅需校验并晋升剩余 30 个对象');
  assert.equal(verifiedKeys.some((k) => preExistingKeys.has(k)), false, '已存在对象严禁重复 verifyStaging');
  assert.ok(maxInFlight > 1 && maxInFlight <= 3, `promote() 必须在 2..3 有界并发内运行，实测 ${maxInFlight}`);

  // 8.3 G7: document.mjs getDocOrNull 异常归一化 + wrapRealDocumentDbClient 100 条分页拉全上限 200 条 + stage() 并发写入
  const rawDocs = new Map();
  const savedRowsRaw = Array.from({ length: 150 }, (_, i) => ({
    _id: `s-${i}`,
    _openid: 'owner-doc-page',
    bouquetId: `bq-${String(i + 1).padStart(3, '0')}`,
    savedAt: new Date(Date.parse('2026-12-27T00:00:00.000Z') + i * 1000).toISOString(),
    recipe: {},
  }));
  let pageQueries = 0;
  const fakeSdkDb = {
    collection(name) {
      return {
        doc(id) {
          return {
            async get() {
              const val = rawDocs.get(`${name}|${id}`);
              if (!val) {
                const err = new Error('document.get:fail document does not exist');
                err.errCode = 'DOCUMENT_NOT_FOUND';
                throw err;
              }
              return { data: val };
            },
            async set(data) {
              rawDocs.set(`${name}|${id}`, { ...data, _id: id });
              return { updated: 1 };
            },
            async remove() {
              rawDocs.delete(`${name}|${id}`);
              return { deleted: 1 };
            },
          };
        },
        where(cond) {
          let skipN = 0;
          let limitN = 100;
          const q = {
            orderBy() { return q; },
            skip(n) { skipN = n; return q; },
            limit(n) { limitN = Math.min(n, 100); return q; },
            async get() {
              pageQueries += 1;
              const matched = savedRowsRaw
                .filter((r) => r._openid === cond._openid)
                .sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1));
              return { data: matched.slice(skipN, skipN + limitN) };
            },
          };
          return q;
        },
      };
    },
    async runTransaction(fn) {
      return fn({ collection: (n) => fakeSdkDb.collection(n) });
    },
  };
  const wrappedDb = wrapRealDocumentDbClient(fakeSdkDb, { sdkKind: 'tcb' });
  const docCatalogRepo = createDocumentCatalogRepo({ dbClient: wrappedDb, docKind: 'pgdoc' });
  const missingRel = await docCatalogRepo.release('a'.repeat(64));
  assert.equal(missingRel, null, '真实 SDK DOCUMENT_NOT_FOUND 异常必须归一化为 null');
  const queriedSaved = await wrappedDb.querySavedByOwner('owner-doc-page');
  assert.equal(queriedSaved.length, 150, 'querySavedByOwner 必须跨 100 条分页拉全 150 条');
  assert.equal(pageQueries, 2, '150 条记录应恰好分 2 页查询');
});

// =========================================================================
// 9. G2/G6: 持久化限流与 fail-closed、逗号 SOURCE / 空 ENV 拒绝、verifyAdminCaller 与 WXContext
// =========================================================================
await runTest('9. G2/G6: PG/Doc persistent rate limiters + fail-closed, comma SOURCE & empty ENV rejection, verifyAdminCaller & WXContext', async () => {
  // 9.1 PG 持久化限流（验证事务内 set_config('flora.owner') + ON CONFLICT 原子自增）
  const pgPool = createMockPostgresPool({ max: 2 });
  let t = Date.parse('2026-12-27T09:00:00.000Z');
  const pgLimiter = createPostgresRateLimiter({ pgPool, clock: () => t });
  for (let i = 1; i <= 3; i += 1) {
    const res = await pgLimiter.checkAndConsume('owner-pg-rl', 'write', 3, 60_000);
    assert.equal(res.hits, i);
  }
  await assert.rejects(
    () => pgLimiter.checkAndConsume('owner-pg-rl', 'write', 3, 60_000),
    (err) => err.code === ERROR_CODES.RATE_LIMITED,
  );
  // 另一用户不受影响
  const otherOk = await pgLimiter.checkAndConsume('owner-pg-rl-2', 'write', 3, 60_000);
  assert.equal(otherOk.hits, 1);
  assert.ok(pgPool.queryLog.some((q) => q.sql.includes("set_config('flora.owner'") && q.sql.includes('$1')));
  assert.ok(pgPool.queryLog.some((q) => q.sql.includes('INSERT INTO flora.rate_limits')));

  // 9.2 Document 持久化限流
  const docClient = createMockCloudBaseDocClient();
  const docLimiter = createDocumentRateLimiter({ dbClient: docClient, clock: () => t });
  for (let i = 1; i <= 2; i += 1) {
    const res = await docLimiter.checkAndConsume('owner-doc-rl', 'avatar', 2, 3600_000);
    assert.equal(res.hits, i);
  }
  await assert.rejects(
    () => docLimiter.checkAndConsume('owner-doc-rl', 'avatar', 2, 3600_000),
    (err) => err.code === ERROR_CODES.RATE_LIMITED,
  );

  // 9.3 缺失持久限流器必须 fail-closed 返回 50301（绝不静默回退到内存 Map）
  assert.throws(
    () => createPersistentRateLimiter({ driver: 'memory' }),
    (err) => err.code === ERROR_CODES.SERVICE_UNAVAILABLE,
  );
  await assert.rejects(
    () => bootstrapUserRuntime(
      { pgPool, objectStore: createMemoryObjectStore(), getWXContext: makeWxContext('u1') },
      { DB_DRIVER: 'postgres', FLORA_ENV_ID: ENV_ID, FLORA_APP_ID: APP_ID, FLORA_COS_BUCKET: PRIVATE_BUCKET },
      {}, // 故意不传 createPersistentRateLimiter
    ),
    (err) => err.code === ERROR_CODES.SERVICE_UNAVAILABLE,
  );

  // 9.4 PG Pool 配置强制 max <= 2 且默认 TLS 校验证书
  const pgOpts = buildPgPoolOptions({
    role: 'catalog',
    env: { PGHOST: 'pg.internal.local', PGDATABASE: 'flora', PGUSER: 'flora_reader_login', PGPASSWORD: ['p', 'w', '1'].join('-') },
  });
  assert.equal(pgOpts.max, 2);
  assert.equal(pgOpts.ssl.rejectUnauthorized, true);
  assert.throws(
    () => buildPgPoolOptions({
      role: 'catalog',
      env: { PGHOST: 'pg.internal.local', PGDATABASE: 'flora', PGUSER: 'flora_reader_login', PGPASSWORD: ['p', 'w', '1'].join('-'), PGPOOL_MAX: '5' },
    }),
    (err) => err.code === ERROR_CODES.SERVICE_UNAVAILABLE,
  );

  // 9.5 createRuntimeWXContextResolver：优先逐请求上下文 + 交叉核验 requestOpenId === openId
  const wxResolver = createRuntimeWXContextResolver({
    wxServerSdk: { getWXContext: () => ({ OPENID: 'sdk-openid', APPID: APP_ID, ENV: ENV_ID, SOURCE: 'wx_client' }) },
    envId: ENV_ID,
  });
  const sdkIdentity = makeWxContext('sdk-openid')();
  assert.throws(() => wxResolver({ requestWxContext: sdkIdentity, WX_OPENID: 'wrong' }), { code: 40101 });
  assert.throws(() => wxResolver({}), { code: 40101 });
  assert.equal(wxResolver({ requestWxContext: sdkIdentity }).OPENID, sdkIdentity.OPENID);
  for (const field of ['OPENID','ENV','APPID','SOURCE']) {
    for (const bad of ['wrong','',undefined]) {
      assert.throws(() => wxResolver({ requestWxContext: { ...sdkIdentity, [field]: bad } }), { code: 40101 });
    }
  }
  assert.throws(() => wxResolver({ requestWxContext: sdkIdentity, requestOpenId: '' }), { code: 40101 });
  assert.throws(
    () => wxResolver({ requestOpenId: 'hijacked-openid' }),
    (err) => err.code === ERROR_CODES.UNAUTHORIZED,
  );

  // 9.6 createRuntimeVerifyAdminCaller：拒绝任何小程序客户端渠道或带 OPENID 调用 + 可选常时间二次防线
  const adminVerifier = verifyAdminCaller;
  assert.equal(adminVerifier(makeIamContext()), true);
  assert.equal(adminVerifier({ request_id: 'req-1', source: 'tcb_sdk' }), false);
  assert.equal(adminVerifier({}), false, '无平台认证上下文必须拒绝');
  assert.equal(adminVerifier({ ...makeIamContext(), OPENID: 'openid-client' }), false, '带客户端 OPENID 即使带 iamAuth 也必须拒绝');
  assert.equal(adminVerifier({ ...makeIamContext(), source: 'wx_client' }), false, 'wx_client 必须拒绝');
  assert.equal(adminVerifier({ ...makeIamContext(), source: 'wx_miniprogram' }), false, 'wx_miniprogram 必须拒绝');
  assert.equal(adminVerifier({ ...makeIamContext(), source: 'wx_devtools' }), false, 'wx_devtools 必须拒绝');
  assert.equal(adminVerifier({ ...makeIamContext(), source: 'wx_client,wx_devtools' }), false, '逗号含 wx_client 必须拒绝');

  for (const evidence of [{ WX_OPENID: 'client' }, { tcbContext: { headers: { 'X-WX-OPENID': 'client' } } },
    { requestWxContext: { wxOpenId: 'client' } }, { headers: { 'x-wx-source': 'server,wx_client' } }, { requestWxContext: { SOURCE: 'wx_client' } },
    { requestWxContext: { OPENID: 'client' } }, { wxContext: { WX_OPENID: 'client' } }, { SOURCE: 'scf,unknown' },
    { source: 'scf', request_id: '1', iamAuth: { ...makeIamContext().iamAuth, verifiedByPlatform: false } },
    { iamAuth: { ...makeIamContext().iamAuth, principal: 'unauthorized' } }]) {
    assert.equal(adminVerifier({ ...makeIamContext(), ...evidence }), false);
  }
  for (const env of [{}, { ...adminEnv, FLORA_PUBLISH_REQUIRE_ADMIN_SECRET: 'true' },
    { ...adminEnv, FLORA_PUBLISH_ADMIN_SECRET: ' ' }]) assert.equal(createRuntimeVerifyAdminCaller({ env })(makeIamContext()), false);
  const secVal = ['flora', 'sec', '999'].join('-');
  const strictVerifier = createRuntimeVerifyAdminCaller({ env: { ...adminEnv, FLORA_PUBLISH_ADMIN_SECRET: secVal } });
  assert.equal(strictVerifier(makeIamContext()), false, '配置二次防线后缺少匹配密文必须拒绝');
  assert.equal(strictVerifier({ ...makeIamContext(), adminSecret: 'wrong-val' }), false);
  assert.equal(strictVerifier({ ...makeIamContext(), adminSecret: secVal }), false);

  // 9.7 G6: flora-user 逗号 SOURCE 白名单 + 严拒空 ENV
  const dal = createFloraDal({ driver: 'memory', envId: ENV_ID, privateBucket: PRIVATE_BUCKET });
  const callWithSourceEnv = async (source, env, allowDevtoolsChannel = true) => {
    const fn = createUserHandler({ ...avatarPipeline,
      userRepo: dal.userRepo,
      objectStore: dal.objectStore,
      rateLimiter: dal.rateLimiter,
      getWXContext: () => ({ OPENID: 'u-g6', APPID: APP_ID, ENV: env, SOURCE: source }),
      expectedAppId: APP_ID,
      envId: ENV_ID,
      privateBucket: PRIVATE_BUCKET,
      allowDevtoolsChannel,
    });
    return fn({ apiVersion: 1, op: 'user.me', input: {} });
  };

  assert.equal((await callWithSourceEnv('wx_client', ENV_ID)).code, 0);
  assert.equal((await callWithSourceEnv('wx_miniprogram', ENV_ID)).code, 0);
  assert.equal((await callWithSourceEnv('wx_devtools', ENV_ID, true)).code, 0);
  assert.equal((await callWithSourceEnv('wx_client,wx_devtools', ENV_ID, true)).code, 0);
  assert.equal((await callWithSourceEnv('wx_devtools', ENV_ID, false)).code, ERROR_CODES.FORBIDDEN);
  assert.equal((await callWithSourceEnv('wx_client,wx_devtools', ENV_ID, false)).code, ERROR_CODES.FORBIDDEN);

  for (const badSrc of ['', ' ', 'wx_client,', 'wx_http', 'wx_client,wx_http', 'wx_timer', 'wx_console', 'wx_scf', 'unknown']) {
    const r = await callWithSourceEnv(badSrc, ENV_ID, true);
    assert.equal(r.code, ERROR_CODES.FORBIDDEN, `非法 SOURCE 必须 40301: ${badSrc}`);
  }
  // 空 ENV 严禁绕过校验
  const emptyEnvRes = await callWithSourceEnv('wx_client', '', true);
  assert.equal(emptyEnvRes.code, ERROR_CODES.FORBIDDEN, '空 ENV 必须拒绝，严禁绕过校验');
});

// =========================================================================
// 10. G5 & G8: 头像 private-staging 分桶、finish 失败零脏提交、JPEG EXIF / PNG 辅助块剥离与 media.ts 对齐
// =========================================================================
await runTest('10. G5/G8: avatar private-staging bucket, failure leaves no dirty committed ticket, JPEG/PNG SOF/IHDR & EXIF stripping, media.ts public/objects', async () => {
  const dal = createFloraDal({ driver: 'memory', envId: ENV_ID, privateBucket: PRIVATE_BUCKET });
  const userFn = createUserHandler({ ...avatarPipeline,
    userRepo: dal.userRepo,
    objectStore: dal.objectStore,
    rateLimiter: null,
    getWXContext: makeWxContext('openid-avatar-g8'),
    expectedAppId: APP_ID,
    envId: ENV_ID,
    privateBucket: PRIVATE_BUCKET,
  });

  // 10.1 prepare 必须输出 private-staging/avatars-staging/<ownerHash>/<ticketId>.(jpg|png)，零 .tmp 后缀
  const prepJpg = await userFn({ apiVersion: 1, op: 'user.avatar.prepare', input: { mimeType: 'image/jpeg', bytes: 2048 } });
  assert.equal(prepJpg.code, 0);
  assert.match(
    prepJpg.data.uploadTarget,
    new RegExp(`^cloud://${ENV_ID}\\.${PRIVATE_BUCKET}/private-staging/avatars-staging/[a-f0-9]{32}/${prepJpg.data.ticketId}\\.jpg$`),
  );
  const prepPng = await userFn({ apiVersion: 1, op: 'user.avatar.prepare', input: { mimeType: 'image/png', bytes: 2048 } });
  assert.equal(prepPng.code, 0);
  assert.match(
    prepPng.data.uploadTarget,
    new RegExp(`^cloud://${ENV_ID}\\.${PRIVATE_BUCKET}/private-staging/avatars-staging/[a-f0-9]{32}/${prepPng.data.ticketId}\\.png$`),
  );

  // 10.2 finish 失败（暂存缺失 / 坏魔数 / 超 2048px / 写入正式桶异常）绝不留下脏 committed 票据
  const missingFin = await userFn({ apiVersion: 1, op: 'user.avatar.finish', input: { ticketId: prepJpg.data.ticketId } });
  assert.equal(missingFin.code, ERROR_CODES.NOT_FOUND);

  // 放入伪造字节再试，依然返回 40001，且票据仍未 committed（仍可重新传真图提交）
  await dal.objectStore.putPrivateObject(prepJpg.data.uploadTarget, Buffer.from('not-an-image-at-all-123456'), { owner: 'openid-avatar-g8' });
  const badMagicFin = await userFn({ apiVersion: 1, op: 'user.avatar.finish', input: { ticketId: prepJpg.data.ticketId } });
  assert.equal(badMagicFin.code, ERROR_CODES.BAD_REQUEST);

  // 放入超 2048px 真实 JPEG（2049x32），必须被真实 SOF 解析拒绝，票据仍不脏提交
  const bigJpg = makeTestJpegBuffer(2049, 32);
  await dal.objectStore.putPrivateObject(prepJpg.data.uploadTarget, bigJpg, { owner: 'openid-avatar-g8' });
  const bigDimFin = await userFn({ apiVersion: 1, op: 'user.avatar.finish', input: { ticketId: prepJpg.data.ticketId } });
  assert.equal(bigDimFin.code, ERROR_CODES.BAD_REQUEST);

  // 模拟 putPrivateObject 写入正式桶抛错：绝不能 commit 票据
  const baseJpg = makeTestJpegBuffer(96, 96);
  const markerFlood = Buffer.alloc(10000, Buffer.from([0xff, 0x01]));
  assert.throws(() => validateAndSanitizeAvatarImage(Buffer.concat([baseJpg.subarray(0,2), markerFlood, baseJpg.subarray(2)])));
  assert.deepEqual(validateAndSanitizeAvatarImage(Buffer.concat([baseJpg, Buffer.from('tail')])).bytes, baseJpg);
  const exifPayload = Buffer.from('Exif\0\0GPS_SECRET_COORDS_31N_121E', 'utf8');
  const app1Seg = Buffer.concat([
    Buffer.from([0xff, 0xe1]),
    Buffer.from([(exifPayload.length + 2) >> 8, (exifPayload.length + 2) & 0xff]),
    exifPayload,
  ]);
  const comPayload = Buffer.from('PRIVATE_CAMERA_COMMENT', 'utf8');
  const comSeg = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from([(comPayload.length + 2) >> 8, (comPayload.length + 2) & 0xff]),
    comPayload,
  ]);
  const jpgWithExif = Buffer.concat([baseJpg.subarray(0, 2), app1Seg, comSeg, baseJpg.subarray(2)]);
  await dal.objectStore.putPrivateObject(prepJpg.data.uploadTarget, jpgWithExif, { owner: 'openid-avatar-g8' });

  const failingPutStore = {
    ...dal.objectStore,
    async putPrivateObject() {
      throw new Error('simulated_cos_put_failure');
    },
  };
  const failPutUserFn = createUserHandler({ ...avatarPipeline,
    userRepo: dal.userRepo,
    objectStore: failingPutStore,
    rateLimiter: null,
    getWXContext: makeWxContext('openid-avatar-g8'),
    expectedAppId: APP_ID,
    envId: ENV_ID,
    privateBucket: PRIVATE_BUCKET,
  });
  const failPutRes = await failPutUserFn({ apiVersion: 1, op: 'user.avatar.finish', input: { ticketId: prepJpg.data.ticketId } });
  assert.equal(failPutRes.code, ERROR_CODES.SERVICE_UNAVAILABLE);

  // 用正常 store 再次 finish 同一个 pending 票据必须成功（证明上面 4 次失败均未脏 commit！）
  const goodJpgFin = await userFn({ apiVersion: 1, op: 'user.avatar.finish', input: { ticketId: prepJpg.data.ticketId } });
  assert.equal(goodJpgFin.code, 0);
  assert.equal(goodJpgFin.data.frozen, true);
  assert.equal(goodJpgFin.data.width, 96);
  assert.equal(goodJpgFin.data.height, 96);
  // 冻结后 JPEG 必须彻底剥离 EXIF 与 COM，且清理 private-staging 临时对象
  const frozenJpg = await dal.objectStore.getPrivateObject(goodJpgFin.data.avatarKey);
  assert.ok(frozenJpg && frozenJpg.bytes.length > 0);
  assert.equal(frozenJpg.bytes.includes(Buffer.from('GPS_SECRET_COORDS')), false, 'EXIF APP1 必须已剥离');
  assert.equal(frozenJpg.bytes.includes(Buffer.from('PRIVATE_CAMERA_COMMENT')), false, 'COM 注释段必须已剥离');
  assert.equal(frozenJpg.bytes[0], 0xff);
  assert.equal(frozenJpg.bytes[1], 0xd8);
  assert.equal(frozenJpg.bytes[frozenJpg.bytes.length - 2], 0xff);
  assert.equal(frozenJpg.bytes[frozenJpg.bytes.length - 1], 0xd9);
  assert.equal(await dal.objectStore.getPrivateObject(prepJpg.data.uploadTarget), null, '完成后应清理 private-staging 对象');

  // 10.3 PNG IHDR 解析与非必要辅助块（tEXt / eXIf）剥离
  const pngWithTextB64 = execFileSync(
    'python3',
    [
      '-c',
      `
import base64, io, sys
from PIL import Image, PngImagePlugin
im = Image.new("RGB", (64, 48), (240, 210, 220))
meta = PngImagePlugin.PngInfo()
meta.add_text("SecretAuthor", "SENSITIVE_EXIF_PNG_META")
buf = io.BytesIO()
im.save(buf, format="PNG", pnginfo=meta)
sys.stdout.write(base64.b64encode(buf.getvalue()).decode("ascii"))
`,
    ],
    { encoding: 'utf8' },
  );
  const pngWithText = Buffer.from(pngWithTextB64, 'base64');
  assert.equal(pngWithText.includes(Buffer.from('SENSITIVE_EXIF_PNG_META')), true);
  const sanitizedPng = validateAndSanitizeAvatarImage(pngWithText);
  assert.equal(sanitizedPng.contentType, 'image/png');
  assert.equal(sanitizedPng.width, 64);
  assert.equal(sanitizedPng.height, 48);
  assert.ok(sanitizedPng.strippedCount >= 1);
  assert.equal(sanitizedPng.bytes.includes(Buffer.from('SENSITIVE_EXIF_PNG_META')), false, 'PNG tEXt 辅助块必须已剥离');

  await dal.objectStore.putPrivateObject(prepPng.data.uploadTarget, pngWithText, { owner: 'openid-avatar-g8' });
  assert.throws(() => validateAndSanitizeAvatarImage(Buffer.concat([pngWithText.subarray(0,33), pngWithText.subarray(8)])));
  const goodPngFin = await userFn({ apiVersion: 1, op: 'user.avatar.finish', input: { ticketId: prepPng.data.ticketId } });
  assert.equal(goodPngFin.code, 0);
  assert.equal(goodPngFin.data.contentType, 'image/jpeg');
  assert.equal((await dal.objectStore.getPrivateObject(goodPngFin.data.avatarKey)).bytes.readUInt16BE(0), 0xffd8);
  assert.equal(goodPngFin.data.width, 64);
  assert.equal(goodPngFin.data.height, 48);

  // 10.4 G5: media.ts ALLOWED_CLOUD_PATH_REGEX 放行 public/objects/... 且不降级原有拦截
  const mediaSrc = fs.readFileSync(path.join(REPO_ROOT, 'miniprogram', 'config', 'media.ts'), 'utf8');
  const reMatch = /const ALLOWED_CLOUD_PATH_REGEX = (\/.+\/);/.exec(mediaSrc);
  assert.ok(reMatch, 'media.ts 必须定义 ALLOWED_CLOUD_PATH_REGEX');
  const allowedPathRegex = new RegExp(reMatch[1].slice(1, -1));
  const sampleHash = 'a'.repeat(64);
  assert.equal(allowedPathRegex.test(`public/objects/${sampleHash}.jpg`), true);
  assert.equal(allowedPathRegex.test(`public/objects/${sampleHash}.webp`), true);
  assert.equal(allowedPathRegex.test(`public/objects/${sampleHash}.json`), true);
  assert.equal(allowedPathRegex.test(`objects/${sampleHash}.jpg`), true);
  assert.equal(allowedPathRegex.test(`private/avatars/${'b'.repeat(32)}/${'c'.repeat(32)}.jpg`), true);
  assert.equal(allowedPathRegex.test(`staging/objects/${sampleHash}.jpg`), false);
  assert.equal(allowedPathRegex.test(`private-staging/avatars-staging/${'b'.repeat(32)}/${'c'.repeat(32)}.jpg`), false);
  assert.equal(allowedPathRegex.test(`public/../objects/${sampleHash}.jpg`), false);
});

// =========================================================================
// 11. G3: cloudbase-transport 离线零凭据守卫、白名单校验、TC3 签名与预签名/COS PUT 传输
// =========================================================================
await runTest('11. G3: cloudbase-transport dot-env reader, env whitelist guard, TC3 callAdmin & presigned/COS uploadStaging', async () => {
  assert.throws(() => parseSyncCliArgs(['--apply','--dry-run']), /CONFLICTING_MODES/);
  assert.throws(() => parseSyncCliArgs(['--dry-run','--apply']), /CONFLICTING_MODES/);
  const scratch = makeTempDir('guard');
  try {
    const marker = 'NEVER_PRINT_THIS_SENTINEL';
    const invalid = path.join(scratch, 'invalid.json');
    const link = path.join(scratch, 'approvals.json');
    const dot = path.join(scratch, '.env');
    const creds = path.join(scratch, 'credentials.json');
    fs.writeFileSync(invalid, marker);
    for (const file of [dot, creds]) fs.writeFileSync(file, '{}');
    fs.symlinkSync(dot, link);
    for (const file of [invalid, link, dot, creds]) {
      assert.throws(() => loadOptionalJsonFile(file), e => e.message === '[INVALID_JSON_INPUT]');
    }
    const other = path.join(scratch, 'alias');
    fs.symlinkSync(REPO_ROOT, other);
    let writes = 0;
    for (const out of [REPO_ROOT, path.dirname(REPO_ROOT), path.join(REPO_ROOT,'dist'), scratch, other, path.join(other,'dist')]) {
      assert.throws(() => withBuildOutput(out,'probe',() => { writes++; }));
    }
    assert.equal(writes, 0);
    assert.equal(fs.readFileSync(invalid,'utf8'), marker);
    const pack = spawnSync(process.execPath,[path.join(REPO_ROOT,'scripts/build-cloud-pack.mjs'),'--out',path.join(scratch,'new')]);
    assert.notEqual(pack.status, 0);
    assert.equal(fs.existsSync(path.join(scratch,'new')), false);
    const output = path.join(scratch,'pack');
    const build = env => spawnSync(process.execPath,[path.join(REPO_ROOT,'scripts/build-cloud-pack.mjs'),
      '--out',output,'--env',env,'--buckets','flora-release-888',
      '--manifest-origin','https://catalog.flora.cn','--media-origin','https://cdn.flora.cn']);
    assert.notEqual(build('flora-prod-verify').status, 0);
    assert.equal(build('flora-release-42').status, 0);
    const config = JSON.parse(fs.readFileSync(path.join(output,'project.config.json'),'utf8'));
    assert.equal(config.setting.urlCheck, true);
    assert.equal(config.setting.useCompilerPlugins, false);
    assert.equal('miniprogramRoot' in config, false);
    assert.equal('srcMiniprogramRoot' in config, false);
    assert.equal('cloudfunctionRoot' in config, false);
    assert.deepEqual(Object.keys(config).sort(), ['appid','compileType','libVersion','packOptions','projectname','setting']);
    assert.equal(fs.existsSync(path.join(output,'miniprogram')), false);
    assert.equal(fs.existsSync(path.join(output,'app.js')), true);
    assert.equal(fs.existsSync(path.join(output,'pages/tiaohua/index.js')), true);
    assert.equal(fs.existsSync(path.join(output,'pages/huajian/index.wxml')), true);
    assert.equal(fs.statSync(output).mode & 0o777, 0o755);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }

  // Tencent COS PUT canonical example (product/436/7778).
  const vector = canonicalCosPut('/exampleobject(腾讯云)', {
    'content-length': '13', 'content-md5': 'mQ/fVh815F3k6TAUm8m0eg==', 'content-type': 'text/plain',
    date: 'Thu, 16 May 2019 06:45:51 GMT', host: 'examplebucket-1250000000.cos.ap-beijing.myqcloud.com',
    'x-cos-acl': 'private', 'x-cos-grant-read': 'uin="100000000011"',
  });
  assert.equal(crypto.createHash('sha1').update(vector.httpString).digest('hex'), '8b2751e77f43a0995d6e9eb9477f4b685cca4172');
  const tc = signTc3Request({ secretId: 'demo', secretKey: 'vector', service: 'scf', host: 'scf.tencentcloudapi.com',
    action: 'Invoke', payload: '{}', timestamp: 1551113065 });
  assert.ok(tc.headers.Authorization.endsWith('0a247df183e2728afab92d8f162bea57c0b11cd9b0af351bdccf83e24871cbdf'));

  // 11.1 .env 解析器不覆盖已有 process.env
  const tmpEnvDir = makeTempDir('dotenv');
  try {
    const envPath = path.join(tmpEnvDir, '.env');
    fs.writeFileSync(
      envPath,
      '# comment\nFLORA_ENV_ID=flora-from-file\nexport FLORA_ALLOWED_ENVS="flora-from-file,flora-prod"\nFLORA_COS_REGION=\'ap-shanghai\'\n',
      'utf8',
    );
    const parsed = parseDotEnvText(fs.readFileSync(envPath, 'utf8'));
    assert.equal(parsed.FLORA_ENV_ID, 'flora-from-file');
    assert.equal(parsed.FLORA_ALLOWED_ENVS, 'flora-from-file,flora-prod');
    const merged = loadRepoDotEnv({
      repoRoot: tmpEnvDir,
      baseEnv: { FLORA_ENV_ID: 'flora-from-process' },
    });
    assert.equal(merged.FLORA_ENV_ID, 'flora-from-process', '.env 不得覆盖已有 process.env');
    assert.equal(merged.FLORA_ALLOWED_ENVS, 'flora-from-file,flora-prod');
  } finally {
    fs.rmSync(tmpEnvDir, { recursive: true, force: true });
  }

  // 11.2 未命中 FLORA_ALLOWED_ENVS 白名单必须直接阻断；缺凭据必须报 CONFIG_UNVERIFIED
  assert.throws(
    () => resolveCloudbaseTransportConfig({
      env: 'flora-unlisted-env',
      envVars: { FLORA_ALLOWED_ENVS: 'flora-prod-only' },
      allowMissingCredentials: true,
    }),
    /ENV_NOT_AUTHORIZED/,
  );
  assert.throws(
    () => resolveCloudbaseTransportConfig({
      env: 'flora-prod-only',
      envVars: { FLORA_ALLOWED_ENVS: 'flora-prod-only' },
      allowMissingCredentials: false,
    }),
    /CONFIG_UNVERIFIED/,
  );

  // 11.3 模拟 fetch 验证 callAdmin (TC3-HMAC-SHA256) 与 uploadStaging（预签名 PUT & COS PUT）
  const calls = [];
  const mockFetch = async (url, init) => {
    assert.equal(init.redirect, 'manual');
    assert.ok(init.signal instanceof AbortSignal);
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    if (String(url).startsWith('https://scf.tencentcloudapi.com/')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            Response: {
              Result: {
                RetMsg: JSON.stringify({ code: 0, message: '成功', requestId: 'req_test', data: { ok: true } }),
              },
            },
          };
        },
      };
    }
    return { ok: true, status: 200, async json() { return {}; } };
  };

  const dummyId = ['AKID', 'TEST', '0001'].join('');
  const dummyKey = ['KEY', 'TEST', '0002'].join('');
  const envVars = {
      FLORA_ENV_ID: 'flora-prod-test',
      FLORA_ALLOWED_ENVS: 'flora-prod-test',
      FLORA_COS_BUCKET: '666c-flora-prod-test-123456',
      FLORA_COS_REGION: 'ap-shanghai',
      FLORA_STAGING_BUCKET: 'staging',
      FLORA_PUBLISH_FUNCTION: 'flora-catalog-publish', FLORA_COS_VERSIONING: 'disabled',
      TENCENT_SECRET_ID: dummyId,
      TENCENT_SECRET_KEY: dummyKey, TENCENT_SESSION_TOKEN: 'temporary',
      FLORA_PUBLISH_ADMIN_SECRET: 'offline-sentinel',
  };
  for (const name of ['FLORA_ENV_ID','FLORA_ALLOWED_ENVS','FLORA_COS_BUCKET','FLORA_COS_REGION','FLORA_STAGING_BUCKET',
    'FLORA_PUBLISH_FUNCTION','FLORA_COS_VERSIONING']) {
    assert.throws(() => createCloudbaseAdminTransport({ envVars: { ...envVars, [name]: '' }, fetchImpl: mockFetch }));
  }
  const transport = createCloudbaseAdminTransport({
    env: 'flora-prod-test', envVars,
    forceTc3: true,
    fetchImpl: mockFetch,
  });

  const adminRes = await transport.callAdmin('catalog.admin.status', { env: 'flora-prod-test' });
  assert.equal(adminRes.code, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://scf.tencentcloudapi.com/');
  assert.match(calls[0].headers['Authorization'], /^TC3-HMAC-SHA256 Credential=/);
  assert.equal(calls[0].headers['X-TC-Action'], 'Invoke');

  const sampleBytes = Buffer.from(JSON.stringify({ ok: 1 }), 'utf8');
  const sampleSha = crypto.createHash('sha256').update(sampleBytes).digest('hex');
  const sampleKey = `objects/${sampleSha}.json`;

  const proofVerifier = createRuntimeVerifyAdminCaller({ env: { ...adminEnv, ...envVars } });
  function checkProof(envelope) {
    assert.ok(!JSON.stringify(envelope).includes(envVars.FLORA_PUBLISH_ADMIN_SECRET));
    assert.equal(proofVerifier(makeIamContext(),envelope), true);
    assert.equal(proofVerifier({},envelope), false);
    assert.equal(proofVerifier(makeIamContext(),{ ...envelope, op: 'catalog.admin.activate' }), false);
    assert.equal(proofVerifier(makeIamContext(),{ ...envelope, proof: { ...envelope.proof, mac: 'f' } }), false);
  }
  assert.equal(calls[0].headers['X-TC-Token'], 'temporary');
  checkProof(JSON.parse(JSON.parse(calls[0].body).ClientContext));
  const sdk = createCloudbaseAdminTransport({ envVars, tcbClient: { async callFunction({ data }) {
    checkProof(data);
    return { result: { code: 0, data: {} } };
  } } });
  assert.equal((await sdk.callAdmin('catalog.admin.status',{ env: envVars.FLORA_ENV_ID })).code, 0);
  const rejectSdk = createCloudbaseAdminTransport({ envVars, tcbClient: { async callFunction() { throw new Error(dummyKey); } } });
  await assert.rejects(rejectSdk.callAdmin('catalog.admin.status',{ env: envVars.FLORA_ENV_ID }), e => e.message === '[ADMIN_CALL_FAILED]');
  for (const status of [301,302,307,308,500]) {
    const client = createCloudbaseAdminTransport({ envVars, sleep: async () => {}, fetchImpl: async () => ({ status, ok: false, statusText: dummyKey }) });
    await assert.rejects(client.uploadStaging(sampleKey, sampleBytes), e => e.message === '[TRANSPORT_FAILED]');
    await assert.rejects(client.callAdmin('catalog.admin.status',{ env: envVars.FLORA_ENV_ID }), e => e.message === '[TRANSPORT_FAILED]');
  }
  // 预签名 PUT 优先路径
  const start = Math.floor(Date.now()/1000);
  const time = start + ';' + (start+300);
  const presignedUrl = `https://666c-flora-prod-test-123456.cos.ap-shanghai.myqcloud.com/staging/${sampleKey}?q-sign-algorithm=sha1&q-ak=test&q-sign-time=${time}&q-key-time=${time}&q-header-list=content-type;host;x-cos-forbid-overwrite&q-url-param-list=&q-signature=${'a'.repeat(40)}`;
  for (const uploadUrl of [presignedUrl.replace('https:', 'http:'), presignedUrl.replace('.com/', '.com:443/'),
    presignedUrl.replace('https://', 'https://user@'), presignedUrl.replace('/staging/', '/public/'),
    presignedUrl.replace(sampleSha, 'f'.repeat(64)), presignedUrl + '#frag', presignedUrl + '&redirect=outside',
    presignedUrl + '&q-ak=other']) {
    await assert.rejects(transport.uploadStaging(sampleKey,sampleBytes,{ uploadUrl }), /INVALID_PRESIGNED_URL/);
  }
  assert.equal(calls.length, 1);
  const up1 = await transport.uploadStaging(sampleKey, sampleBytes, {
    sha256: sampleSha,
    bytes: sampleBytes.length,
    contentType: 'application/json',
    uploadUrl: presignedUrl,
  });
  assert.equal(up1.mode, 'presigned-put');
  assert.equal(calls[1].url, presignedUrl);
  assert.equal(calls[1].method, 'PUT');

  // 拒绝非 HTTPS 或错域预签名 URL
  await assert.rejects(
    () => transport.uploadStaging(sampleKey, sampleBytes, {
      sha256: sampleSha,
      bytes: sampleBytes.length,
      contentType: 'application/json',
      uploadUrl: `https://evil.example.com/staging/${sampleKey}`,
    }),
    /INVALID_PRESIGNED_URL/,
  );

  // COS 最小权限签名 PUT 路径（发往 staging/objects/...）
  const up2 = await transport.uploadStaging(sampleKey, sampleBytes, {
    sha256: sampleSha,
    bytes: sampleBytes.length,
    contentType: 'application/json',
  });
  assert.equal(up2.mode, 'cos-put');
  assert.equal(calls[2].headers['x-cos-forbid-overwrite'], 'true');
  assert.equal(calls[2].headers['x-cos-security-token'], 'temporary');
  assert.equal(calls[2].url, `https://666c-flora-prod-test-123456.cos.ap-shanghai.myqcloud.com/staging/${sampleKey}`);
  assert.match(calls[2].headers['Authorization'], /^q-sign-algorithm=sha1&/);

  // 确认本地摘要不匹配时拒绝上传
  await assert.rejects(
    () => transport.uploadStaging(sampleKey, sampleBytes, {
      sha256: '0'.repeat(64),
      bytes: sampleBytes.length,
      contentType: 'application/json',
    }),
    /UPLOAD_SHA_MISMATCH/,
  );

  // 确认根 .env.example 模板存在且零真实密钥
  const envExample = fs.readFileSync(path.join(REPO_ROOT, '.env.example'), 'utf8');
  assert.match(envExample, /^TENCENT_SECRET_ID=$/m);
  assert.match(envExample, /^TENCENT_SECRET_KEY=$/m);
  assert.match(envExample, /^FLORA_ALLOWED_ENVS=$/m);
});

const v2Env = {
  FLORA_ENV_ID: ENV_ID, FLORA_APP_ID: APP_ID, TENCENTCLOUD_RUNENV: 'CBF',
  CLOUDBASE_APIKEY: crypto.randomUUID(), DB_DRIVER: 'document', DOC_KIND: 'pgdoc',
};

const wxEnvironment = { WX_APPID: APP_ID, WX_OPENID: 'oTestOwner', TCB_ENV: ENV_ID, TCB_SOURCE: 'wx_client' };
const wxMetadata = Object.freeze({ appId: APP_ID, openId: 'oTestOther' });

async function checkWxEnvelopes({ createCatalogHandler, createUserHandler, createPublishHandler }) {
  const dal = createFloraDal({ driver: 'memory', envId: ENV_ID });
  const logs = [];
  const deps = { ...dal, envId: ENV_ID, logger: entry => logs.push(entry) };
  const catalog = createCatalogHandler(deps);
  const userRepo = createMemoryUserRepo();
  const resolve = createRuntimeWXContextResolver({ env: v2Env });
  const user = createUserHandler({ ...deps, userRepo, expectedAppId: APP_ID,
    getWXContext: ctx => ctx.identity });
  const publish = createPublishHandler({ ...deps, verifyAdminCaller });
  const ctx = { identity: resolve({ extendedContext: { environment: wxEnvironment }, environment: JSON.stringify(wxEnvironment) }) };
  const boot = { op: 'user.bootstrap', input: {}, userInfo: wxMetadata };
  const toggle = { apiVersion: 1, op: 'user.saved.toggle', mutationId: crypto.randomUUID(),
    expectedRev: 0, input: { bouquetId: 'bq-1', saved: true }, userInfo: wxMetadata };
  const write = await user(toggle, ctx);
  assert.equal(write.code, 0);
  assert.equal(write.data.rev, 1);
  assert.equal((await user({ ...toggle, op: 'user.saved.set' }, ctx)).data.rev, 1);
  const [owner, other] = await Promise.all([user(boot, ctx), user(boot, {
    identity: resolve({ environment: { ...wxEnvironment, WX_OPENID: wxMetadata.openId } }),
  })]);
  assert.equal(owner.code, 0);
  assert.equal(owner.data.savedTotal, 1);
  assert.equal(other.data.savedTotal, 0);
  assert.equal((await userRepo.read(wxEnvironment.WX_OPENID)).savedTotal, 1);
  assert.equal((await userRepo.read(wxMetadata.openId)).savedTotal, 0);
  assert.equal((await user(boot, {})).code, 40101);
  assert.equal((await user(boot, { identity: { ...ctx.identity, APPID: 'wrong' } })).code, 40301);
  assert.equal((await user({ ...toggle, input: { bouquetId: 'bq-1' } }, ctx)).code, 40001);
  assert.equal((await user({ ...toggle, mutationId: 'bad' }, ctx)).code, 40001);
  assert.equal((await user({ op: toggle.op, input: toggle.input, mutationId: toggle.mutationId }, ctx)).code, 40001);
  assert.equal((await user({ ...boot, apiVersion: 1, op: 'user.avatar.prepare' }, ctx)).code, 50301);

  for (const [handler, op] of [[catalog, 'catalog.bootstrap'], [user, 'user.bootstrap']]) {
    const event = { ...boot, op };
    assert.equal((await handler(event, ctx)).code, 0);
    assert.equal((await handler({ ...event, apiVersion: 1 }, ctx)).code, 0);
    assert.equal((await handler({ ...event, apiVersion: 2 }, ctx)).code, 40001);
    assert.equal((await handler({ ...event, tcbContext: {} }, ctx)).code, 40001);
    for (const userInfo of [null, [], 'bad', {}, { appId: APP_ID }, { openId: 'bad' },
      { ...wxMetadata, openId: 42 }, { ...wxMetadata, appId: { openId: 'bad' } },
      { ...wxMetadata, role: 'admin' }, { ...wxMetadata, nested: { _openid: 'bad' } },
      { ...wxMetadata, openId: 'x'.repeat(16384) }, Object.create(wxMetadata)]) {
      assert.equal((await handler({ ...event, userInfo }, ctx)).code, 40001);
    }
    for (const key of ['userInfo', 'openId', 'openid', '_openid', 'appId', 'appid', 'unionId', 'unionid', 'savedAt']) {
      const field = { [key]: key === 'userInfo' ? wxMetadata : 'bad' };
      for (const input of [field, { list: [field] }]) {
        const reply = await handler({ ...event, input }, ctx);
        assert.equal(reply.code, 40001);
        assert.equal(reply.message, '请求包含禁止传入的系统字段');
      }
    }
  }
  const admin = { apiVersion: 1, op: 'catalog.admin.status', input: { env: ENV_ID }, userInfo: wxMetadata };
  assert.equal((await publish(admin, ctx)).code, 40301);
  assert.equal((await publish(admin, makeIamContext())).code, 40001);
  assert.doesNotMatch(JSON.stringify([logs, owner, other, write]), /oTestOwner|oTestOther/);
}

await runTest('微信顶层附加字段、业务禁用键、用户身份隔离与发布入口', () =>
  checkWxEnvelopes({ createCatalogHandler, createUserHandler, createPublishHandler }));

await runTest('V2 SDK endpoint, credential rotation, concurrent init and CAM fallback', async () => {
  resetRuntimeCachesForTest();
  const apps = [];
  const load = env => resolveDatabaseDeps({ env, tcbModuleLoader: async () => ({
    init(opts) {
      const app = {
        opts, database: () => ({}),
        registerEndPointWithKey(endpoint) { this.endpoint = endpoint; },
      };
      apps.push(app);
      return app;
    },
  }) });
  const first = await Promise.all([load(v2Env), load(v2Env)]);
  assert.equal(apps.length, 1);
  assert.equal(first[0].tcbApp, first[1].tcbApp);
  assert.deepEqual(apps[0].opts, { env: ENV_ID, accessKey: v2Env.CLOUDBASE_APIKEY });
  const gateway = { key: 'GATEWAY', url: `//${ENV_ID}.api-vpc.tcloudbasegateway.com/v1`, protocol: 'https:' };
  assert.deepEqual(apps[0].endpoint, gateway);
  assert.notEqual((await load({ ...v2Env, CLOUDBASE_APIKEY: crypto.randomUUID() })).tcbApp, apps[0]);
  assert.deepEqual((await load({ ...v2Env, TENCENTCLOUD_RUNENV: 'SCF' })).tcbApp.endpoint, gateway);
  assert.equal((await load({ ...v2Env, TENCENTCLOUD_RUNENV: '' })).tcbApp.endpoint, undefined);
  const cam = { ...v2Env, CLOUDBASE_APIKEY: undefined, TENCENTCLOUD_SECRETID: 'id',
    TENCENTCLOUD_SECRETKEY: crypto.randomUUID(), TENCENTCLOUD_SESSIONTOKEN: crypto.randomUUID() };
  const { tcbApp } = await load(cam);
  assert.deepEqual(tcbApp.opts, { env: ENV_ID, secretId: 'id', secretKey: cam.TENCENTCLOUD_SECRETKEY, sessionToken: cam.TENCENTCLOUD_SESSIONTOKEN });
  assert.equal(tcbApp.endpoint, undefined);
  await assert.rejects(load({ ...v2Env, FLORA_ENV_ID: 'bad.host' }), { code: 50301 });
  resetRuntimeCachesForTest();
});

await runTest('V2 pgdoc point reads normalize both shapes and fail closed on real faults', async () => {
  let doc;
  let fault;
  let writes = 0;
  const raw = inTx => ({
    collection: () => ({ doc: () => ({
      async get() {
        if (fault) throw fault;
        if (!doc) throw Object.assign(new Error(), { code: 'DOCUMENT_NOT_FOUND' });
        return { data: inTx ? doc : [doc] };
      },
      async set(value) { doc = value; writes++; },
    }) }),
    runTransaction: fn => fn(raw(true)),
  });
  const dbClient = wrapRealDocumentDbClient(raw(false));
  const reader = createDocReader({ dbClient: raw(false), docKind: 'pgdoc' });
  assert.equal((await reader.head()).epoch, 0);
  assert.equal(await createDocumentCatalogRepo({ dbClient }).release('absent'), null);
  const limiter = createDocumentRateLimiter({ dbClient, clock: () => 500 });
  const hit = () => limiter.checkAndConsume('test', 'read', 5, 1000);
  assert.equal((await hit()).hits, 1);
  assert.equal((await hit()).hits, 2);
  assert.ok(!Object.hasOwn(doc, '_id'));
  doc = { epoch: 7 };
  assert.equal((await reader.head()).epoch, 7);
  assert.deepEqual(await dbClient.runTransaction(tx => tx.collection('c').doc('x').get()), { data: doc });
  assert.equal(await readDocument({ get: () => ({ data: [] }) }), null);
  for (const info of [{ code: 'NETWORK_ERROR' }, { status: 403 }, { statusCode: 503, code: 'DOCUMENT_NOT_FOUND' }]) {
    fault = Object.assign(new Error('document does not exist'), info);
    await assert.rejects(reader.head(), e => e === fault);
    await assert.rejects(hit(), { code: 50301 });
  }
  assert.equal(writes, 2);
});

await runTest('V2 admin requires platform headers, principal, environment, server origin and secret together', async () => {
  const secret = crypto.randomUUID();
  const env = { ...v2Env, FLORA_PUBLISH_ALLOWED_PRINCIPALS: '100,200', FLORA_PUBLISH_ADMIN_SECRET: secret };
  const verify = createRuntimeVerifyAdminCaller({ env });
  const headers = { 'x-administrator': 'true', 'x-usertype': 'B_SIDE_USER', 'x-flora-admin-secret': secret };
  const environment = { WX_APPID: APP_ID, TCB_ENV: ENV_ID, TCB_SOURCE: 'tcbgw', TRIGGER_SRC: 'tcbgw' };
  const ext = { uin: '100', namespace: ENV_ID, environment };
  const ctx = { httpContext: { headers }, extendedContext: ext, environment };
  const logs = [];
  const handler = createPublishHandler({ ...createFloraDal({ driver: 'memory', envId: ENV_ID }),
    envId: ENV_ID, verifyAdminCaller: verify, logger: entry => logs.push(entry) });
  const event = { apiVersion: 1, op: 'catalog.admin.status', input: { env: ENV_ID } };
  assert.equal((await handler(event, ctx)).code, 0);
  assert.equal(verify({ ...ctx, extendedContext: { ...ext, namespace: undefined } }), true);
  for (const value of [undefined, '', ' ', secret.slice(0, 31)]) {
    const check = createRuntimeVerifyAdminCaller({ env: { ...env, FLORA_PUBLISH_ADMIN_SECRET: value } });
    assert.equal(check({ ...ctx, httpContext: { headers: { ...headers, 'x-flora-admin-secret': value } } }), false);
  }
  const bad = [{}, { ...ctx, extendedContext: undefined }, { ...ctx, httpContext: undefined }];
  for (const patch of [{ uin: '' }, { uin: '101' }, { namespace: 'other' }]) {
    bad.push({ ...ctx, extendedContext: { ...ext, ...patch } });
  }
  for (const patch of [{ 'x-administrator': true }, { 'x-usertype': 'USER' },
    { 'x-flora-admin-secret': undefined }, { 'x-flora-admin-secret': crypto.randomUUID() }]) {
    bad.push({ ...ctx, httpContext: { headers: { ...headers, ...patch } } });
  }
  for (const patch of [{ WX_OPENID: '' }, { OPENID: 'abc' }, { 'X-WX-OpenId': 'id' },
    { TCB_SOURCE: 'wx_client' }, { WX_SOURCE: 'wx_devtools' }, { 'x-wx-source': 'tcbgw,wx_http' }]) {
    bad.push({ ...ctx, httpContext: { headers: { ...headers, ...patch } } },
      { ...ctx, environment: { ...environment, ...patch } },
      { ...ctx, extendedContext: { ...ext, environment: { ...environment, ...patch } } });
  }
  for (const invalid of bad) {
    assert.equal((await handler({ ...event, adminSecret: secret }, { ...makeIamContext(), ...invalid })).code, 40301);
  }
  assert.ok(!JSON.stringify(logs).includes(secret));
});

await runTest('V2 逐请求环境兼容 SDK 的 JSON 表示，拒绝冲突与未认证来源', () => {
  const resolve = createRuntimeWXContextResolver({ env: { ...v2Env, ...wxEnvironment } });
  const environment = JSON.stringify(wxEnvironment);
  const sdk = createRequire(import.meta.url)('@cloudbase/node-sdk');
  assert.deepEqual(sdk.parseContext({ environment }).environment, wxEnvironment);
  const trusted = resolve({ environment });
  assert.deepEqual(trusted, { OPENID: wxEnvironment.WX_OPENID, APPID: APP_ID, ENV: ENV_ID, SOURCE: 'wx_client' });
  assert.ok(Object.isFrozen(trusted));
  assert.deepEqual(resolve({ extendedContext: { environment } }), trusted);
  for (const malformed of ['{', 'null', '[]', 'true', JSON.stringify(environment)]) {
    assert.throws(() => resolve({ environment: malformed, extendedContext: { environment: wxEnvironment } }),
      { code: 40101, message: '平台请求上下文格式错误' });
  }
  assert.throws(() => resolve({ environment, extendedContext: { environment: { ...wxEnvironment, WX_OPENID: 'other' } } }),
    { code: 40101, message: '平台请求身份不一致' });
  assert.throws(() => resolve({ tcbContext: wxEnvironment, userInfo: wxMetadata }),
    { code: 40101, message: '平台请求上下文缺失' });
  assert.throws(() => resolve({ environment: { ...wxEnvironment, WX_OPENID: undefined } }),
    { code: 40101, message: '平台请求身份字段缺失' });
  assert.throws(() => resolve({ environment: { ...wxEnvironment, TCB_SOURCE: 'tcbgw', WX_CLOUDBASE_SOURCE: 'wx_client' } }),
    { code: 40101, message: '平台请求渠道缺失' });
  assert.throws(() => resolve({ environment: { ...wxEnvironment, TCB_SOURCE: 'wx_client,scf' } }),
    { code: 40101, message: '平台请求渠道不受支持' });
  for (const patch of [{ TCB_SOURCE: 'wx_devtools' }, { TCB_SOURCE: 'tcbgw', WX_SOURCE: 'wx_client,wx_devtools' }]) {
    assert.throws(() => resolve({ environment: JSON.stringify({ ...wxEnvironment, ...patch }) }),
      { code: 40101, message: '开发者工具渠道未开放' });
  }
});

await runTest('V2 identities stay per invocation even under concurrent requests and forged headers', async () => {
  const env = { ...v2Env, WX_OPENID: 'global', FLORA_ALLOW_DEVTOOLS_CHANNEL: 'false' };
  const resolve = createRuntimeWXContextResolver({ env, wxServerSdk: { init: () => assert.fail('global SDK') } });
  const base = { WX_OPENID: 'alice', WX_APPID: APP_ID, TCB_ENV: ENV_ID, WX_SOURCE: 'wx_client', TCB_SOURCE: 'tcbgw' };
  const ctx = environment => ({ environment, extendedContext: { environment: { ...base } } });
  assert.equal(resolve(ctx(base)).OPENID, 'alice');
  assert.equal(resolve({ environment: { OPENID: 'bob', APPID: APP_ID, ENV: ENV_ID, SOURCE: 'wx_client' } }).OPENID, 'bob');
  for (const field of Object.keys(base)) {
    for (const value of [undefined, 'different']) assert.throws(() => resolve(ctx({ ...base, [field]: value })), { code: 40101 });
  }
  for (const patch of [{ WX_OPENID: ' ' }, { OPENID: 'bob' }, { WX_APPID: 'bad' }, { TCB_ENV: 'bad' },
    { WX_SOURCE: undefined }, { WX_SOURCE: 'wx_http' }, { WX_SOURCE: 'wx_devtools' }]) {
    assert.throws(() => resolve({ environment: { ...base, ...patch } }), { code: 40101 });
  }
  assert.throws(() => resolve({ ...base, httpContext: { headers: base }, requestWxContext: base }), { code: 40101 });
  const dev = createRuntimeWXContextResolver({ env: { ...env, FLORA_ALLOW_DEVTOOLS_CHANNEL: 'true' } });
  assert.equal(dev({ environment: { ...base, WX_SOURCE: 'wx_devtools' } }).SOURCE, 'wx_devtools');
  const ids = ['alice', 'bob', 'carol'];
  assert.deepEqual(await Promise.all(ids.map(async id => {
    const identity = resolve({ extendedContext: { environment: { ...base, WX_OPENID: id } } });
    await Promise.resolve();
    return identity.OPENID;
  })), ids);
});

await runTest('C3. V2 bounded retry delays, transient sockets, status allowlist and concurrency limits', async () => {
  assert.deepEqual(['', 'bad', '1.5', '-2', '0', '2', '8', '99'].map(storageConcurrency), [3,3,3,1,1,2,8,8]);
  const path = 'public/objects/offline.json';
  const delays = [];
  const replies = [];
  let calls = 0;
  const client = writableStorageV2({ envId: ENV_ID, apiKey: crypto.randomUUID(),
    sleep: async ms => delays.push(ms), random: () => 0.5, fetchImpl: async () => {
      calls++;
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return reply;
    } });
  replies.push(Response.json({ code: 'STORAGE_SLOW_DOWN' }, { status: 429, headers: { 'retry-after': '60' } }),
    new Response(null, { status: 429 }), new Response(null, { status: 503, headers: { 'retry-after': '-1' } }),
    new Response('abc'));
  assert.equal((await client.getObject(path)).bytes.toString(), 'abc');
  assert.deepEqual(delays, [15000, 300, 600]);
  for (const code of ['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET']) {
    replies.push(new Error('reset', { cause: { code } }), new Response(null));
    assert.equal((await client.headObject(path)).exists, true);
  }
  replies.push(new Response(new ReadableStream({ start(controller) {
    controller.error(Object.assign(new Error(), { code: 'ECONNRESET' }));
  } })), new Response('restored'));
  assert.equal((await client.getObject(path)).bytes.toString(), 'restored');
  for (const status of [429, 500, 502, 503, 504]) {
    calls = 0;
    delays.length = 0;
    replies.push(...Array.from({ length: 6 }, () => new Response(null, { status })));
    await assert.rejects(client.headObject(path), { code: 50301 });
    assert.equal(calls, 6);
    assert.deepEqual(delays, [150, 300, 600, 1200, 2400]);
  }
  for (const status of [400, 401, 403, 404, 409, 302, 501]) {
    calls = 0;
    replies.push(new Response(null, { status }));
    await assert.rejects(client.putObjectIfAbsent(path, Buffer.from('a'), {}));
    assert.equal(calls, 1);
  }
});

await runTest('V2 HTTP storage locks routes, rejects redirects and cancels oversized streams', async () => {
  const replies = [];
  const calls = [];
  const options = { envId: ENV_ID, apiKey: v2Env.CLOUDBASE_APIKEY, sleep: async () => {}, internal: true, fetchImpl: async (url, init) => {
    calls.push({ url, ...init });
    return replies.shift();
  } };
  const client = writableStorageV2(options);
  const path = 'public/objects/a b.json';
  const headers = { 'content-length': '3', 'content-type': 'application/json', etag: 'tag' };
  replies.push(new Response(null, { headers }));
  assert.deepEqual(await client.headObject(path), { exists: true, size: 3, contentType: 'application/json', etag: 'tag' });
  const base = `https://${ENV_ID}.api-vpc.tcloudbasegateway.com/v1/storages/object`;
  assert.equal(calls[0].url, base + '/authenticated/public/objects/a%20b.json');
  for (const status of [400, 404]) {
    replies.push(new Response(null, { status }));
    assert.deepEqual(await client.headObject(path), { exists: false });
  }
  for (const status of [300, 301, 302, 307, 308, 399, 401, 403, 500]) {
    replies.push(new Response(null, { status }));
    await assert.rejects(client.headObject(path), { code: 50301 });
  }
  for (const bad of ['../key', 'public/../key', 'public/%2e', '/external/key', 'public//key']) {
    await assert.rejects(client.getObject(bad));
  }
  assert.throws(() => writableStorageV2({ ...options, envId: 'other.example' }));
  for (const highLength of [true, false]) {
    let cancelled = false;
    const body = new ReadableStream({
      pull(controller) { controller.enqueue(Buffer.from('xx')); },
      cancel() { cancelled = true; },
    });
    replies.push(new Response(body, { headers: highLength ? headers : {} }));
    await assert.rejects(client.getObject(path, 2), { code: 50301 });
    assert.equal(cancelled, true);
  }
  replies.push(new Response('abc', { headers }));
  assert.equal((await client.getObject(path, 3)).bytes.toString(), 'abc');
  assert.equal(calls.at(-1).url, base + '/authenticated/public/objects/a%20b.json');
  const staged = 'staging/objects/a b.json';
  replies.push(new Response(null, { headers }), new Response('abc', { headers }));
  await client.headObject(staged);
  await client.getObject(staged);
  assert.deepEqual(calls.slice(-2).map(c => [c.method, c.url]), [
    ['HEAD', base + '/authenticated/staging/objects/a%20b.json'],
    ['GET', base + '/authenticated/staging/objects/a%20b.json'],
  ]);
  const meta = { contentType: 'application/json', cacheControl: 'no-store' };
  replies.push(new Response(null), Response.json({ code: 'STORAGE_KEY_ALREADY_EXISTS' }, { status: 409 }),
    Response.json({ code: 'OTHER' }, { status: 409 }));
  assert.equal((await client.putObjectIfAbsent(staged, Buffer.from('abc'), meta)).created, true);
  assert.equal((await client.putObjectIfAbsent(staged, Buffer.from('abc'), meta)).created, false);
  await assert.rejects(client.putObjectIfAbsent(staged, Buffer.from('abc'), meta));
  assert.equal(calls.at(-1).url, base + '/staging/objects/a%20b.json');
  assert.equal(calls.at(-1).headers['Cache-Control'], 'no-store');
  for (const status of [200, 404]) {
    replies.push(new Response(null, { status }));
    assert.equal(await client.deleteObject(path), true);
    assert.equal(calls.at(-1).url, base + '/public/objects/a%20b.json');
  }
  for (const call of calls) {
    assert.equal(call.redirect, 'manual');
    assert.equal(call.headers.Authorization, 'Bearer ' + options.apiKey);
    assert.equal(new Headers(call.headers).has('x-upsert'), false);
  }
});

await runTest('V2 runtime rechecks public bytes after create or conflict and keeps avatars disabled', async () => {
  const dbClient = createMockCloudBaseDocClient();
  const bytes = Buffer.from('{"test":1}');
  const key = `objects/${crypto.createHash('sha256').update(bytes).digest('hex')}.json`;
  const headers = { 'content-type': 'application/json', etag: key.slice(8, 72) };
  for (const race of ['created', 'same', 'corrupt']) {
    let published = false;
    let deleted = false;
    const calls = [];
    const loaders = { createPersistentRateLimiter, fetchImpl: async (url, init) => {
      calls.push({ url, ...init });
      if (init.method === 'DELETE') { deleted = true; return new Response(null); }
      if (init.method === 'POST') {
        published = true;
        return race === 'created' ? new Response(null) :
          Response.json({ code: 'STORAGE_KEY_ALREADY_EXISTS' }, { status: 409 });
      }
      if (url.includes('/public/') && !published) return new Response(null, { status: 404 });
      return new Response(published && race === 'corrupt' ? Buffer.alloc(bytes.length) : bytes, { headers });
    } };
    const runtime = await bootstrapPublishRuntime({ dbClient }, v2Env, loaders);
    const promote = runtime.objectStore.promoteToPublic(key, { bytes: bytes.length });
    if (race === 'corrupt') await assert.rejects(promote, { code: 40901 });
    else assert.equal((await promote).promoted, race === 'created');
    assert.equal(deleted, race !== 'corrupt');
    assert.deepEqual(calls.slice(0,4).map(c => c.method), ['GET', 'GET', 'POST', 'GET']);
    const base = `https://${ENV_ID}.api-vpc.tcloudbasegateway.com/v1/storages/object`;
    assert.deepEqual(calls.slice(0, 4).map(c => c.url), [
      `${base}/authenticated/public/${key}`, `${base}/authenticated/staging/${key}`,
      `${base}/public/${key}`, `${base}/authenticated/public/${key}`,
    ]);
    assert.deepEqual(calls[2].body, bytes);
    assert.equal(calls[2].headers['Cache-Control'], 'public, max-age=31536000, immutable');
    assert.equal(calls[2].headers['Content-Type'], 'application/json');
    assert.equal(new Headers(calls[2].headers).has('x-upsert'), false);
    const catalog = await bootstrapCatalogRuntime({ dbClient }, v2Env, loaders);
    assert.equal(catalog.objectStore.putStaging, undefined);
    assert.equal((await catalog.objectStore.getPublic(key)).bytes.length, bytes.length);
    const user = await bootstrapUserRuntime({ dbClient }, v2Env, loaders);
    assert.equal(user.allowCustomAvatar, false);
    const file = `cloud://${ENV_ID}.private/private/avatars/${'a'.repeat(32)}/${'b'.repeat(32)}.jpg`;
    await assert.rejects(user.objectStore.getPrivateObject(file, 1), { code: 50301 });
    assert.ok(calls.at(-1).url.startsWith(base + '/authenticated/private/avatars/'));
  }
});

await runTest('旧版十批共六百个已验对象按三十个一批续发，瞬时错误只重试当前分片', async () => {
  const b = buildSyntheticCatalogBundle(655, 'resume');
  const dal = DRIVER_FACTORIES[1].build(Date.now);
  const { catalogRepo, objectStore } = dal;
  const temp = makeTempDir('previous-batch');
  try {
    // 在隔离目录复现旧批宽，真实晋升、落证并写位图，不手造完成标志。
    for (const name of ['publish-service','publish-batches','release-integrity','concurrency','errors','validation-core']) {
      const file = name + '.mjs';
      const source = fs.readFileSync(path.join(THIS_DIR, '../_shared', file), 'utf8');
      fs.writeFileSync(path.join(temp, file), name === 'publish-batches'
        ? source.replace('export const BATCH_LIMIT = 30;', 'export const BATCH_LIMIT = 60;') : source);
    }
    const legacy = await import(pathToFileURL(path.join(temp, 'publish-service.mjs')).href);
    const old = legacy.createPublishService({ ...dal, envId: ENV_ID });
    const { version, planDigest } = await old.plan(planFor(b));
    for (const obj of b.objects) await objectStore.putStaging(obj.key, obj.buffer, obj);
    for (let offset = 0; offset < 600; offset += 60) {
      const res = await old.promote({ env: ENV_ID, version, expectedEpoch: 0, planDigest, offset });
      assert.equal(res.promoted, 60);
      assert.equal(res.nextOffset, offset + 60);
    }
    const oldProgress = (await catalogRepo.release(version)).promotion;
    assert.equal(oldProgress.bits, '1'.repeat(600) + '0'.repeat(65));
    const handler = createPublishHandler({ ...dal, envId: ENV_ID, verifyAdminCaller });
    const calls = { probe: [], promote: [], cleanup: [] };
    const waits = [];
    const adminTransport = {
      async uploadStaging() { assert.fail('已暂存的对象不得重传'); },
      async callAdmin(op, input) {
        const action = op.split('.').at(-1);
        const offsets = calls[action];
        if (offsets) {
          offsets.push(input.offset);
          assert.ok(input.limit <= 30);
          const failedOffset = action === 'cleanup' ? 30 : 630;
          if (input.offset === failedOffset && offsets.length <= (action === 'probe' ? 2 : 3)) return { code: 50301 };
        }
        const res = await handler({ apiVersion: 1, op, input }, makeIamContext());
        if (action === 'plan') {
          assert.equal(res.data.promoteOffset, 600);
          assert.equal(res.data.planDigest, planDigest);
          assert.deepEqual((await catalogRepo.release(version)).promotion, oldProgress);
        }
        if (action === 'promote') assert.equal(res.data.reused, 0);
        if (action === 'seal') assert.equal(res.data.verifiedObjects, 665);
        return res;
      },
    };
    const bundle = { ...b, objectList: b.objects, objects: new Map(b.objects.map(o => [o.key, o])) };
    const result = await publishBundle({ ok: true, bundle }, { apply: true, env: ENV_ID, expectedEpoch: 0,
      allowedEnvs: [ENV_ID], adminTransport, sleep: async ms => waits.push(ms) });
    assert.equal(result.ok, true);
    assert.equal(result.epoch, 1);
    assert.equal(result.retries, 5);
    assert.deepEqual(calls.probe, [600,630,630,660]);
    assert.deepEqual(calls.promote, [600,630,630,630,660]);
    assert.deepEqual(calls.cleanup, [0,30,30,30,...Array.from({ length: 21 }, (_,i) => 60 + 30*i)]);
    assert.deepEqual(waits.map(ms => Math.floor(ms / 1000)), [2,2,5,2,5]);
    assert.equal(objectStore.stats.promoteCalls, 665);
    assert.equal((await catalogRepo.release(version)).promotion.bits, '1'.repeat(665));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

await runTest('单批连续四次不可用即停止，冲突、鉴权、参数错误、客户端超时和封存不重试', async () => {
  const b = buildSyntheticCatalogBundle(55, 'retry');
  const bundle = { ...b, objectList: b.objects, objects: new Map(b.objects.map(o => [o.key, o])) };
  for (const action of ['probe','promote','cleanup','seal','plan']) {
    for (const failure of [50301,40901,40001,40101,40301,'TimeoutError','AbortError']) {
      const dal = DRIVER_FACTORIES[0].build(Date.now);
      const handler = createPublishHandler({ ...dal, envId: ENV_ID, verifyAdminCaller });
      const calls = [];
      const waits = [];
      const sliced = ['probe','promote','cleanup'].includes(action);
      const adminTransport = {
        uploadStaging: dal.objectStore.putStaging,
        async callAdmin(op, input) {
          if (op.endsWith('.' + action)) {
            calls.push(input.offset);
            if (!sliced || input.offset === 30) {
              if (typeof failure === 'string') throw new DOMException('断开', failure);
              return { code: failure };
            }
          }
          return handler({ apiVersion: 1, op, input }, makeIamContext());
        },
      };
      const run = publishBundle({ ok: true, bundle }, { apply: true, env: ENV_ID, expectedEpoch: 0,
        allowedEnvs: [ENV_ID], adminTransport, sleep: async ms => waits.push(ms) });
      if (typeof failure === 'string' && !['seal','cleanup'].includes(action)) {
        await assert.rejects(run, /ADMIN_CALL_FAILED/);
      } else {
        const result = await run;
        assert.equal(result.ok, false);
        assert.equal(result.stage, action);
        if (typeof failure === 'number') assert.equal(result.code, failure);
      }
      const retry = sliced && failure === 50301;
      assert.deepEqual(calls, !sliced ? [undefined] : retry ? [0,30,30,30,30] : [0,30]);
      assert.deepEqual(waits.map(ms => Math.floor(ms / 1000)), retry ? [2,5,10] : []);
      assert.equal((await dal.catalogRepo.head()).epoch, action === 'cleanup' ? 1 : 0);
    }
  }
});

await runTest('六次存储重试可覆盖大图重读与重写，分片信号和截止时间共用一百秒', async () => {
  const data = Buffer.alloc(5_000_000);
  const path = 'public/objects/test.jpg';
  const signals = new Set();
  const waits = [];
  let calls = 0;
  const client = writableStorageV2({ envId: ENV_ID, apiKey: crypto.randomUUID(), sleep: async ms => waits.push(ms),
    fetchImpl: async (_, init) => {
      signals.add(init.signal);
      calls++;
      if ([4,8].includes(calls)) return new Response(init.method === 'GET' ? data : null);
      return new Response(null, { status: 429, headers: { 'retry-after': '2' } });
    } });
  const now = Date.now;
  const timeout = AbortSignal.timeout;
  try {
    let duration;
    AbortSignal.timeout = ms => { duration = ms; return timeout(ms); };
    const batch = client.forBatch();
    assert.equal(duration, 100_000);
    const start = now();
    Date.now = () => start + 90_000;
    assert.equal((await batch.getObject(path, data.length)).bytes.length, data.length);
    assert.equal((await batch.putObjectIfAbsent(path, data, {})).created, true);
    await assert.rejects(batch.headObject(path), { code: 50301 });
    assert.equal(signals.size, 1);
    assert.equal(calls, 9);
    assert.deepEqual(waits, Array(6).fill(2000));
    const next = client.forBatch();
    Date.now = () => start + 189_000;
    await assert.rejects(next.headObject(path), { code: 50301 });
    assert.equal(calls, 10);
  } finally {
    Date.now = now;
    AbortSignal.timeout = timeout;
  }
});

// 预算统计包含主键、读回值及事务内所有写入，不计网络协议封装。
function meteredPgdoc() {
  const raw = createMockCloudBaseDocClient();
  const stats = { maxDoc: 0, maxTx: 0, proofWrites: 0, legacyReads: 0 };
  const proofs = new Set();
  function wrap(client, tx) {
    return { collection(name) {
      const col = client.collection(name);
      return { doc(id) {
        const ref = col.doc(id);
        function charge(doc, write) {
          const bytes = Buffer.byteLength(JSON.stringify(doc));
          if (write) {
            stats.maxDoc = Math.max(stats.maxDoc, bytes);
            assert.ok(bytes <= 256 * 1024, '单文档写超限');
          }
          if (tx) {
            tx.bytes += bytes;
            stats.maxTx = Math.max(stats.maxTx, tx.bytes);
            assert.ok(tx.bytes <= 512 * 1024, '事务读写超限');
          }
        }
        return {
          async get() {
            if (id.startsWith('j')) stats.legacyReads++;
            const res = await ref.get();
            charge(res.data, false);
            return res;
          },
          async set(doc) {
            charge({ ...doc, _id: id }, true);
            assert.ok(!id.startsWith('j'), '续跑不得重写旧页');
            if (id.startsWith('s')) {
              stats.proofWrites++;
              proofs.add(id);
            }
            return ref.set(doc);
          },
          async remove() {
            charge({ _id: id }, true);
            proofs.delete(id);
            return ref.remove();
          },
        };
      } };
    } };
  }
  const dbClient = { ...wrap(raw), runTransaction: fn => raw.runTransaction(tx => fn(wrap(tx, { bytes: 0 }))) };
  return { raw, dbClient, stats, proofs };
}

await runTest('五千一百一十五对象大目录，旧三片证据从七百二十续跑，缺失与单字节篡改拒签，清理可重试', async () => {
  // 控制单条不可压缩负载使前 720 对象旧证据无论 manifest 是否落入该区间都稳定占 3 片（1.5–2.25 MiB）。
  const b = buildSyntheticCatalogBundle(1286, 'proof', i => ({
    notes: crypto.createHash('shake256', { outputLength: 5600 }).update(String(i)).digest('base64'),
    description: '花材与护理'.repeat(400),
  }));
  const manifest = JSON.parse(b.objects.pop().buffer);
  function add(buffer, ext, contentType) {
    const sha256 = sha256Hex(buffer);
    const key = 'objects/' + sha256 + '.' + ext;
    b.objects.push({ key, sha256, contentType, bytes: buffer.length, buffer });
    return key;
  }
  manifest.gallery = Array.from({ length: 5114 - b.objects.length }, (_, i) =>
    add(Buffer.from([255,216,255,i >> 8,i & 255]), 'jpg', 'image/jpeg'));
  b.manifestKey = add(Buffer.from(JSON.stringify(manifest)), 'json', 'application/json');
  b.version = b.manifestKey.slice(8,72);
  b.objectMeta = b.objects.map(({ buffer, ...meta }) => meta);
  const sorted = b.objects.sort((a,b) => a.key < b.key ? -1 : 1);
  const jsonBytes = sorted.reduce((sum, o) => sum + (o.key.endsWith('.json') ? o.bytes : 0), 0);
  assert.ok(jsonBytes > 3 * 1024 * 1024);
  const old = {};
  for (const [i, o] of sorted.slice(0, 720).entries()) {
    if (o.key.endsWith('.json')) old[i] = o.buffer.toString('base64');
  }
  const chunk = 768 * 1024;
  const encoded = encodeEvidence(old);
  assert.equal(Math.ceil(encoded.length / chunk), 3, '旧页实际编码字节数 ' + encoded.length);
  const { raw, dbClient, stats, proofs } = meteredPgdoc();
  const releases = raw.collection('releases');
  await raw.collection('catalog_head').doc('live').set({ epoch: 1, version: '1'.repeat(64) });
  const catalogRepo = createDocumentCatalogRepo({ dbClient, docKind: 'pgdoc' });
  const objectStore = createMemoryObjectStore();
  const svc = createPublishService({ catalogRepo, objectStore, envId: ENV_ID });
  const plan = { ...planFor(b), expectedEpoch: 1 };
  const { version, planDigest } = await svc.plan(plan);
  const common = { version, planDigest, env: ENV_ID, expectedEpoch: 1 };
  for (const obj of sorted) await objectStore.putStaging(obj.key, obj.buffer, obj);
  // 用旧键和旧压缩格式装载现场快照，前三片是唯一超预算的预存文档。
  const legacy = n => releases.doc('j' + deterministicDocKey(planDigest, 0, n).slice(0, 63));
  async function loadOld(data) {
    for (let i = 0; i < 3; i++) await legacy(i).set({ parts: 3, data: data.slice(i * chunk, (i+1) * chunk) });
  }
  await loadOld(encoded);
  for (const obj of sorted.slice(0,750)) await objectStore.promoteToPublic(obj.key, obj, { deferCleanup: true });
  await catalogRepo.stageMembers(version, Object.entries(b.members).flatMap(([kind, rows]) =>
    rows.filter(row => row.detailKey < sorted[720].key).map(row => ({ kind, row }))));
  await catalogRepo.updatePromotion(version, rel => markBatch(rel, 1, 0, 720, true));
  assert.equal((await svc.plan(plan)).promoteOffset, 720);
  assert.equal((await catalogRepo.release(version)).promotion.bits, '1'.repeat(720) + '0'.repeat(4395));
  for (let offset = 720; offset < 5115; offset += 30) {
    const input = { ...common, offset };
    assert.equal((await svc.probe(input)).missingObjects.length, 0);
    const res = await svc.promote(input);
    if (offset === 720) assert.equal(res.promoted, 0);
    assert.equal(res.nextOffset, Math.min(offset + 30, 5115));
  }
  const replay = sorted.findIndex((o,i) => i >= 720 && o.key.endsWith('.json'));
  await svc.promote({ ...common, offset: replay, limit: 1 });
  const writes = stats.proofWrites;
  const image = sorted.findIndex((o,i) => i >= 720 && o.key.endsWith('.jpg'));
  await svc.promote({ ...common, offset: image, limit: 1 });
  assert.equal(stats.proofWrites, writes);
  const duplicate = Number(Object.keys(old)[0]);
  await svc.promote({ ...common, offset: duplicate, limit: 1 });
  assert.equal(stats.legacyReads, 0);
  const seal = { ...common, approvalDigest: b.approvalDigest };
  // 同一索引新证据覆盖旧证据，另一份仅有旧证据的 JSON 缺失必须拒签。
  const overlap = { ...old, [duplicate]: 'AAAA' };
  const missing = { ...overlap };
  delete missing[Object.keys(old)[1]];
  await loadOld(encodeEvidence(missing));
  await assert.rejects(svc.seal(seal), { code: 40901 });
  await loadOld(encodeEvidence(overlap));
  const ref = releases.doc([...proofs][0]);
  const original = (await ref.get()).data;
  const entries = { ...original.entries };
  const pos = Object.keys(entries)[0];
  delete entries[pos];
  await ref.set({ entries });
  await assert.rejects(svc.seal(seal), { code: 40901 });
  entries[pos] = original.entries[pos];
  const bytes = Buffer.from(entries[pos], 'base64');
  bytes[0] ^= 1;
  entries[pos] = bytes.toString('base64');
  await ref.set({ entries });
  await assert.rejects(svc.seal(seal), { code: 40901 });
  assert.equal((await catalogRepo.head()).epoch, 1);
  await ref.set(original);
  const sealed = await svc.seal(seal);
  assert.equal(sealed.verifiedObjects, 5115);
  assert.equal(sealed.epoch, 2);
  const remove = catalogRepo.removeEvidence;
  catalogRepo.removeEvidence = async () => { throw new Error('模拟清理中断'); };
  await assert.rejects(svc.cleanup({ ...common, expectedEpoch: 2, offset: 0 }), /模拟清理中断/);
  assert.equal((await catalogRepo.release(version)).promotion.cleanupOffset, 0);
  catalogRepo.removeEvidence = remove;
  for (let offset = 0; offset < 5115; offset += 30) {
    const res = await svc.cleanup({ ...common, expectedEpoch: 2, offset });
    assert.equal(res.nextOffset, Math.min(offset + 30, 5115));
  }
  assert.equal(proofs.size, 0);
  assert.ok(stats.maxTx < 256 * 1024);
  for (let i = 0; i < 3; i++) assert.equal((await legacy(i).get()).data, null);
  console.log('  旧页续发', JSON.stringify({ jsonBytes, legacyBytes: encoded.length, ...stats }));
});

await runTest('大批次 5500+ 对象：逐请求存储上限、等长篡改、缺位、四阶段断点和无损重跑', async () => {
  const original = buildSyntheticCatalogBundle(440, 'stress', () => ({ description: '花束护理'.repeat(500) }));
  assert.ok(original.objectMeta.filter(o => o.key.endsWith('.json')).reduce((n,o) => n + o.bytes, 0) > 3 * 1024 * 1024);
  const inventory = original.objects.slice(0, -1);
  function add(buffer, ext, contentType) {
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const key = 'objects/' + sha256 + '.' + ext;
    inventory.push({ key, sha256, bytes: buffer.length, contentType, buffer });
    return key;
  }
  const manifest = JSON.parse(original.objects.at(-1).buffer);
  manifest.gallery = Array.from({ length: 5050 }, (_, i) => {
    const bytes = Buffer.alloc(i % 167 === 0 ? 3_100_000 : 12_345);
    bytes.set([255,216,255]);
    bytes.writeUInt32BE(i, 3);
    return add(bytes, 'jpg', 'image/jpeg');
  });
  const manifestKey = add(Buffer.from(JSON.stringify(manifest)), 'json', 'application/json');
  const version = manifestKey.slice(8,72);
  const objects = new Map(inventory.map(o => [o.key, o]));
  const bundle = { ...original, version, manifestKey, objects, objectList: inventory };
  const sorted = [...objects.values()].sort((a,b) => a.key < b.key ? -1 : 1);
  const total = sorted.length;
  assert.ok(total >= 5500);
  const { dbClient, stats, proofs } = meteredPgdoc();
  const catalogRepo = createDocumentCatalogRepo({ dbClient, docKind: 'pgdoc' });
  const pub = new Map();
  const staging = new Map();
  const reads = new Set();
  const uploads = new Set();
  const peaks = { upload: { calls: 1, bytes: 0, ms: 0 } };
  let current;
  let inFlight = 0;
  let maxConcurrency = 0;
  for (let i = 0; i < total; i += 5) pub.set(sorted[i].key, sorted[i].buffer);
  const reuse = pub.size;
  const victim = sorted.find((o,i) => i > 500 && pub.has(o.key) && o.key.endsWith('.jpg'));
  const corrupt = Buffer.from(victim.buffer);
  corrupt[8] ^= 1;
  pub.set(victim.key, corrupt);

  const storageClient = writableStorageV2({ envId: ENV_ID, apiKey: crypto.randomUUID(), fetchImpl: async (url, init) => {
    current.calls++;
    maxConcurrency = Math.max(maxConcurrency, ++inFlight);
    await Promise.resolve();
    inFlight--;
    const path = new URL(url).pathname;
    const key = path.slice(path.indexOf('objects/'));
    const bucket = path.includes('/public/') ? pub : staging;
    if (init.method === 'DELETE') {
      assert.equal(bucket, staging);
      assert.equal(current.action, 'cleanup');
      return new Response(null, { status: bucket.delete(key) ? 200 : 404 });
    }
    if (init.method === 'POST') {
      assert.equal(bucket, pub);
      assert.equal(init.headers['Cache-Control'], 'public, max-age=31536000, immutable');
      assert.ok(!bucket.has(key));
      current.bytes += init.body.length;
      bucket.set(key, init.body);
      return new Response(null);
    }
    assert.ok(path.includes('/authenticated/'));
    const bytes = bucket.get(key);
    if (!bytes) return new Response(null, { status: 404 });
    const headers = { 'content-type': objects.get(key).contentType, 'content-length': String(bytes.length) };
    if (init.method === 'HEAD') return new Response(null, { headers });
    current.bytes += bytes.length;
    if (bucket === pub) reads.add(key);
    return new Response(bytes, { headers });
  } });
  const objectStore = createCloudBaseObjectStore({ storageClient, storageConcurrency: 3 });
  const handler = createPublishHandler({ catalogRepo, objectStore, envId: ENV_ID, verifyAdminCaller });
  const budget = { plan: [0,0], probe: [60,5_000_000], promote: [120,15_000_000], seal: [0,0], cleanup: [30,0] };
  let crash;
  let seen;
  const transport = {
    async callAdmin(op, input) {
      const action = op.split('.').at(-1);
      current = { action, calls: 0, bytes: 0 };
      const start = performance.now();
      const result = await handler({ apiVersion: 1, op, input }, makeIamContext());
      const ms = Math.ceil(performance.now() - start);
      const peak = peaks[action] ??= { calls: 0, bytes: 0, ms: 0 };
      peak.calls = Math.max(peak.calls, current.calls);
      peak.bytes = Math.max(peak.bytes, current.bytes);
      peak.ms = Math.max(peak.ms, ms);
      assert.ok(current.calls <= budget[action][0] && current.bytes <= budget[action][1] && ms < 25_000);
      if (input.offset !== undefined) {
        assert.ok(input.limit <= 30);
        assert.ok(sorted.slice(input.offset, input.offset + input.limit).reduce((n,o) => n + o.bytes, 0) <= 5_000_000);
      }
      if (action === crash && ++seen === 3) throw new Error('模拟批次回包丢失');
      return result;
    },
    async uploadStaging(key, bytes) {
      const start = performance.now();
      assert.ok(bytes.length <= 5_000_000 && !uploads.has(key) && !pub.has(key));
      peaks.upload.bytes = Math.max(peaks.upload.bytes, bytes.length);
      uploads.add(key);
      staging.set(key, bytes);
      peaks.upload.ms = Math.max(peaks.upload.ms, Math.ceil(performance.now() - start));
      if (crash === 'upload' && ++seen === 151) throw new Error('模拟上传回包丢失');
    },
  };
  const run = (phase, expectedEpoch = 0) => {
    crash = phase;
    seen = 0;
    return publishBundle({ ok: true, bundle }, {
      apply: true, env: ENV_ID, allowedEnvs: [ENV_ID], expectedEpoch, adminTransport: transport,
    });
  };
  for (const phase of ['probe','upload','promote']) {
    await assert.rejects(run(phase), phase === 'upload' ? /STAGING_UPLOAD_FAILED/ : /ADMIN_CALL_FAILED/);
    assert.equal((await catalogRepo.head()).epoch, 0);
  }
  const failed = await run();
  assert.equal(failed.stage, 'promote');
  assert.equal(failed.code, 40901);
  assert.equal((await catalogRepo.head()).epoch, 0);
  pub.set(victim.key, victim.buffer);
  const rel = await catalogRepo.release(version);
  const common = { version, env: ENV_ID, expectedEpoch: 0, planDigest: rel.planDigest };
  const call = (action, input) => transport.callAdmin('catalog.admin.' + action, { ...common, ...input });
  assert.equal((await call('cleanup', { offset: 0, limit: 1 })).code, 40901);
  assert.equal((await call('promote', { offset: 0, limit: 1, bits: '1' })).code, 40001);
  assert.equal((await call('probe', { offset: 0, limit: 1, planDigest: '0'.repeat(64) })).code, 40901);
  let offset = rel.promotion.bits.indexOf('0');
  while (offset < total - 1) {
    let limit = 0;
    let bytes = 0;
    while (limit < 30 && offset + limit < total - 1 && (bytes += sorted[offset + limit].bytes) <= 5_000_000) limit++;
    const res = await call('promote', { offset, limit });
    assert.equal(res.code, 0);
    offset += res.data.processed;
  }
  assert.equal((await catalogRepo.release(version)).promotion.bits, '1'.repeat(total - 1) + '0');
  assert.equal((await call('seal', { approvalDigest: bundle.approvalDigest })).code, 40901);
  assert.equal((await catalogRepo.head()).epoch, 0);
  assert.equal(staging.size, total - reuse);
  const interrupted = await run('cleanup');
  assert.equal(interrupted.code, 'CLEANUP_PENDING');
  assert.equal(interrupted.committed, true);
  assert.equal(interrupted.epoch, 1);
  assert.equal((await catalogRepo.head()).epoch, 1);
  assert.equal(reads.size, total);
  assert.ok(staging.size > 0 && staging.size < total - reuse);
  assert.equal((await run(undefined, 0)).code, 40901);
  const resumed = await run(undefined, 1);
  assert.equal(resumed.noOp, true);
  assert.equal(resumed.diff.uploadCount, 0);
  assert.equal(staging.size, 0);
  assert.equal(pub.size, total);
  assert.equal(uploads.size, total - reuse);
  assert.equal(maxConcurrency, 3);
  const noop = await run(undefined, 1);
  assert.equal(noop.networkRequests, 1);
  assert.equal(noop.epoch, 1);
  assert.equal(noop.noOp, true);
  assert.equal(noop.diff.uploadCount, 0);
  assert.equal(proofs.size, 0);
  console.log('  压测', JSON.stringify({ ...stats, total, reuse, uploads: uploads.size, maxConcurrency, peaks }));
});

await runTest('五万对象的计划分片传输、尾页探测和元数据限额', async () => {
  const seed = buildSyntheticCatalogBundle(3);
  const objectList = [...seed.objectMeta];
  for (let i = objectList.length; i < 50_000; i++) {
    const sha256 = crypto.createHash('sha256').update('image-' + i).digest('hex');
    objectList.push({ key: 'objects/' + sha256 + '.jpg', sha256, bytes: 1000, contentType: 'image/jpeg' });
  }
  const { dbClient, stats } = meteredPgdoc();
  const catalogRepo = createDocumentCatalogRepo({ dbClient, docKind: 'pgdoc' });
  const handler = createPublishHandler({ envId: ENV_ID, verifyAdminCaller, catalogRepo, objectStore: createMemoryObjectStore() });
  const send = (op, input) => handler({ apiVersion: 1, op, input }, makeIamContext());
  let parts = 0;
  let plan;
  let maxRequest = 0;
  const adminTransport = {
    async callAdmin(op, input) {
      if (op.endsWith('.probe')) return { code: 42901 }; // 在本测试的计划边界停下
      maxRequest = Math.max(maxRequest, Buffer.byteLength(JSON.stringify({ op, input })));
      if (op.endsWith('.planPart')) parts++;
      else plan = input;
      return send(op, input);
    },
    async uploadStaging() { assert.fail('计划阶段不应上传'); },
  };
  const result = await publishBundle({ ok: true, bundle: { ...seed, objectList } },
    { apply: true, env: ENV_ID, expectedEpoch: 0, allowedEnvs: [ENV_ID], adminTransport });
  assert.equal(result.stage, 'probe');
  assert.equal(parts, 25);
  // 高熵成员索引与对象清单同传时，单份计划即使压缩也会超过 256 KiB。
  const rows = objectList.slice(0, 2000).map((o, i) => ({
    id: sha256Hex('member-' + i), detailKey: o.key.slice(0,72) + '.json', petSafe: false,
  }));
  const part = { objects: objectList.slice(0, 2000), members: { bouquets: [], species: rows } };
  assert.ok(encodeEvidence(part).length > 256 * 1024);
  const sent = await send('catalog.admin.planPart', { env: ENV_ID, expectedEpoch: 0, version: seed.version, part });
  assert.equal(sent.code, 0);
  assert.deepEqual(await catalogRepo.getPage(sent.data.hash), part);
  assert.ok(maxRequest < 2 * 1024 * 1024 && stats.maxDoc <= 256 * 1024);
  const rel = await catalogRepo.release(seed.version);
  assert.equal(rel.promotion.bits, '0'.repeat(50_000));
  assert.ok(Buffer.byteLength(JSON.stringify(rel)) < 100_000);
  const tail = await send('catalog.admin.probe', { env: ENV_ID, version: seed.version, expectedEpoch: 0,
    planDigest: rel.planDigest, offset: 49999, limit: 1000 });
  assert.equal(tail.data.missingObjects.length, 1);
  assert.notEqual((await send('catalog.admin.plan', { ...plan, parts: plan.parts.slice(1) })).code, 0);
  console.log('  五万对象建档', JSON.stringify({ parts, maxRequest, ...stats }));
});

await runTest('旧版 staging 不继承验真位，缺少 JSON 证据、冻结摘要不符或存在孤立媒体均拒绝翻代', async () => {
  for (const orphan of [false, true]) {
    const b = buildSyntheticCatalogBundle(4);
    if (orphan) {
      const buffer = Buffer.from([255,216,255,1]);
      const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
      const meta = { sha256, key: 'objects/' + sha256 + '.jpg', bytes: buffer.length, contentType: 'image/jpeg' };
      b.objectMeta.push(meta);
      b.objects.push({ ...meta, buffer });
    }
    const dal = DRIVER_FACTORIES[1].build(Date.now);
    const service = createPublishService({ ...dal, envId: ENV_ID });
    const plan = planFor(b);
    const { version, planDigest } = await service.plan(plan);
    const { catalogRepo } = dal;
    await catalogRepo.updatePromotion(version, () => ({ epoch: 0, bits: '1'.repeat(b.objects.length) }));
    assert.equal((await service.plan(plan)).promoteOffset, 0);
    for (const obj of b.objects) await dal.objectStore.putStaging(obj.key, obj.buffer, obj);
    await promoteAll(service, version, 0);
    const input = { env: ENV_ID, version, planDigest, approvalDigest: b.approvalDigest, expectedEpoch: 0 };
    await assert.rejects(service.seal({ ...input, planDigest: '0'.repeat(64) }), { code: 40901 });
    if (orphan) await assert.rejects(service.seal(input), { code: 40001 });
    else {
      const missing = createPublishService({ ...dal, envId: ENV_ID, catalogRepo: { ...catalogRepo, readEvidence: async () => ({}) } });
      await assert.rejects(missing.seal(input), { code: 40901 });
    }
    assert.equal((await catalogRepo.head()).epoch, 0);
  }
});

await runTest('二代存储分片共用重试预算，超时与连续限流在片内熔断', async () => {
  let requests = 0;
  const client = writableStorageV2({ envId: ENV_ID, apiKey: crypto.randomUUID(), sleep: async () => {},
    fetchImpl: async () => {
      requests++;
      if (requests === 1) throw new DOMException('timeout', 'TimeoutError');
      return new Response(null, { status: 429 });
    } });
  const batch = client.forBatch();
  const path = 'public/objects/offline.json';
  await assert.rejects(batch.headObject(path), { code: 50301 });
  assert.equal(requests, 1);
  await assert.rejects(batch.headObject(path), { code: 50301 });
  assert.equal(requests, 7);
  await assert.rejects(batch.headObject(path), { code: 50301 });
  assert.equal(requests, 9);
});

await runTest('V2 promote and seal create immutable public JSON, JPEG and WebP from verified staging bytes', async () => {
  const bundle = buildSyntheticCatalogBundle(3);
  const objects = new Map();
  const writes = [];
  const storageClient = writableStorageV2({ envId: ENV_ID, apiKey: crypto.randomUUID(), fetchImpl: async (url, init) => {
    const path = new URL(url).pathname;
    if (init.method === 'POST') {
      const headers = new Headers(init.headers);
      writes.push({ path, headers, body: init.body });
      objects.set(path, { body: init.body, headers });
      return new Response(null);
    }
    if (init.method === 'DELETE') {
      objects.delete(path);
      return new Response(null);
    }
    const obj = objects.get(path.replace('/authenticated/', '/'));
    if (!obj) return new Response(null, { status: 404 });
    return new Response(init.method === 'HEAD' ? null : obj.body, { headers: obj.headers });
  } });
  const objectStore = createCloudBaseObjectStore({ storageClient });
  const { catalogRepo } = createFloraDal({ driver: 'memory', envId: ENV_ID });
  const svc = createPublishService({ catalogRepo, objectStore, envId: ENV_ID });
  await svc.plan(planFor(bundle));
  for (const obj of bundle.objects) await objectStore.putStaging(obj.key, obj.buffer, obj);
  const common = { env: ENV_ID, version: bundle.version };
  const batch = await svc.promote({ ...common, expectedEpoch: 0, offset: 0, limit: 1 });
  assert.equal(batch.promoted, 1);
  await assert.rejects(svc.seal({ ...common, objects: bundle.objectMeta }), { code: 40901 });
  const rest = await svc.promote({ ...common, expectedEpoch: 0, offset: 1 });
  assert.equal(rest.promoted, bundle.objects.length - 1);
  const sealed = await svc.seal({ ...common, objects: bundle.objectMeta });
  assert.equal(sealed.verifiedObjects, bundle.objects.length);
  assert.equal(sealed.promotedObjects, 0);
  assert.equal(writes.length, bundle.objects.length * 2);
  for (const obj of bundle.objects) {
    for (const bucket of ['staging', 'public']) {
      const write = writes.find(w => w.path === `/v1/storages/object/${bucket}/${obj.key}`);
      assert.ok(write, `missing ${bucket} POST for ${obj.key}`);
      assert.deepEqual(write.body, obj.buffer);
      assert.equal(write.headers.has('x-upsert'), false);
      assert.equal(write.headers.get('content-type'), obj.contentType);
      assert.equal(write.headers.get('cache-control'), bucket === 'staging' ? 'no-store' : 'public, max-age=31536000, immutable');
    }
  }
});

function feedbackAdmin(dal, logs = []) {
  const secret = crypto.randomUUID();
  const env = { ...v2Env, FLORA_PUBLISH_ALLOWED_PRINCIPALS: '101', FLORA_PUBLISH_ADMIN_SECRET: secret };
  const headers = { 'x-administrator': 'true', 'x-usertype': 'B_SIDE_USER', 'x-flora-admin-secret': secret };
  const ctx = { extendedContext: { uin: '101', namespace: ENV_ID }, httpContext: { headers } };
  const handler = createPublishHandler({ ...dal, envId: ENV_ID,
    verifyAdminCaller: createRuntimeVerifyAdminCaller({ env }), logger: e => logs.push(e) });
  const call = (op, input, context = ctx) => handler({ apiVersion: 1, op: 'feedback.admin.' + op, input }, context);
  return { call, ctx, secret };
}

const submitEvent = input => ({ apiVersion: 1, op: 'user.feedback.submit', input });

for (const driver of DRIVER_FACTORIES) {
  await runTest('反馈全流程 ' + driver.name, async () => {
    let now = Date.UTC(2026, 1, 1);
    const clock = () => now;
    const dal = driver.build(clock);
    const logs = [];
    const user = id => createUserHandler({ ...dal, clock, getWXContext: makeWxContext(id), envId: ENV_ID,
      logger: e => logs.push(e) });
    const guest = user('guest-private-id'), member = user('member-private-id');
    assert.equal((await guest({ apiVersion: 1, op: 'user.me' })).data.hasProfile, false);
    const first = await guest(submitEvent({ category: 'bug', content: '  私密反馈e\u0301 ', contact: '私密邮箱',
      clientMeta: { recEnabled: false, system: 'test' } }));
    assert.equal(first.code, 0);
    const { id } = first.data;
    assert.match(id, /^fb_[0-9a-z]+_[0-9a-z]+$/);
    assert.deepEqual(first.data, { id, status: 'unread', createdAt: new Date(now).toISOString() });
    const profile = await member({ apiVersion: 1, op: 'user.profile.put', mutationId: crypto.randomUUID(),
      input: { nickname: '花友', avatarKey: '', city: '不展示', policyAgreed: true } });
    assert.equal(profile.code, 0);
    now++;
    const second = await member(submitEvent({ category: 'bug', content: '第二封', contact: '' }));
    assert.equal(second.code, 0);
    now++;
    const third = await guest(submitEvent({ content: '花'.repeat(500) }));
    assert.equal(third.code, 0);
    const { call, secret } = feedbackAdmin(dal, logs);
    const inbox = await call('list', { env: ENV_ID, limit: 1, offset: 1 });
    assert.equal(inbox.code, 0);
    assert.deepEqual(inbox.data.counts, { all: 3, unread: 3, read: 0, archived: 0 });
    assert.equal(inbox.data.hasMore, true);
    assert.equal(inbox.data.items.length, 1);
    assert.equal(inbox.data.items[0].id, second.data.id);
    assert.equal(inbox.data.items[0].contact, '');
    const updated = await call('updateStatus', { id, status: 'read', devNote: '记'.repeat(200) });
    assert.equal(updated.code, 0);
    assert.equal(updated.data.status, 'read');
    assert.equal(updated.data.updatedAt, new Date(now).toISOString());
    assert.equal(updated.data.senderTag, 'u_' + sha256Hex(ENV_ID + ':fb:guest-private-id').slice(0, 8));
    assert.equal(updated.data.content, '私密反馈é');
    assert.equal(updated.data.contact, '私密邮箱');
    assert.deepEqual(updated.data.clientMeta, { recEnabled: false, system: 'test' });
    const filtered = await call('list', { category: 'bug', status: 'read' });
    assert.deepEqual(filtered.data, { counts: { all: 2, unread: 1, read: 1, archived: 0 },
      total: 1, hasMore: false, items: [updated.data] });
    assert.equal((await call('updateStatus', { id, status: 'archived' })).data.devNote.length, 200);
    assert.equal((await call('updateStatus', { id, devNote: '' })).data.status, 'archived');
    const final = await call('list', {});
    assert.deepEqual(final.data.counts, { all: 3, unread: 2, read: 0, archived: 1 });
    assert.equal(final.data.items[0].category, 'other');
    assert.equal(final.data.items[2].devNote, '');
    assert.doesNotMatch(JSON.stringify([inbox, filtered, updated, final]), /openid|private-id/i);
    for (const patch of [{}, { status: 'deleted' }, { devNote: '<a>' }, { devNote: '记'.repeat(201) },
      { content: '篡改', status: 'read' }, { devNote: null }, { id: '', status: 'read' }]) {
      assert.equal((await call('updateStatus', { id, ...patch })).code, 40001);
    }
    for (const query of [{ limit: 0 }, { limit: 101 }, { offset: -1 }, { status: 'bad' }, { category: 'bad' }]) {
      assert.equal((await call('list', query)).code, 40001);
    }
    assert.equal((await call('updateStatus', { id: 'missing', status: 'read' })).code, 40401);
    assert.equal((await call('delete', { id })).code, 40301);
    assert.equal((await call('list', { env: 'wrong' })).code, 40301);
    assert.doesNotMatch(JSON.stringify(logs), /私密|private-id|openid/i);
    assert.ok(!JSON.stringify(logs).includes(secret));
  });
}

await runTest('反馈输入闭合、持久限流与通道隔离', async () => {
  let now = Date.UTC(2026, 1, 1);
  const clock = () => now;
  const dbClient = createMockCloudBaseDocClient();
  const pgPool = createMockPostgresPool();
  for (const rateLimiter of [createDocumentRateLimiter({ dbClient, clock }), createPostgresRateLimiter({ pgPool, clock })]) {
    const deps = { userRepo: createMemoryUserRepo(), envId: ENV_ID, getWXContext: makeWxContext('visitor'), clock };
    const handler = createUserHandler({ ...deps, rateLimiter });
    for (const invalid of [{ content: '' }, { content: '  ' }, { content: 'a'.repeat(501) },
      { content: 'a\u202e' }, { content: '\ud800' }, { content: 'javascript:alert()' }, { content: '<p>' },
      { contact: 'a'.repeat(65) }, { contact: null }, { contact: 'a\n' }, { category: 'unknown' },
      { _openid: 'x' }, { status: 'read' }, { devNote: '' }, { clientMeta: null }, { clientMeta: [] },
      ...[{ openid: 'x' }, { owner: 'x' }, { role: 'x' }, { model: {} }, { platform: 'a'.repeat(49) },
        { brand: '<b>' }, { recEnabled: 1 }, { status: 'read' }].map(clientMeta => ({ clientMeta }))]) {
      assert.equal((await handler(submitEvent({ content: 'x', ...invalid }))).code, 40001);
    }
    const event = submitEvent({ content: '你好' });
    for (const source of ['wx_devtools', 'scf', 'wx_client,wx_devtools']) {
      const denied = createUserHandler({ ...deps, rateLimiter, allowDevtoolsChannel: true, getWXContext: makeWxContext('visitor', { source }) });
      assert.equal((await denied(event)).code, 40301);
    }
    const mpChannel = createUserHandler({
      ...deps,
      rateLimiter,
      getWXContext: makeWxContext('mp-visitor', { source: 'wx_miniprogram' }),
    });
    assert.equal((await mpChannel(event)).code, 0);
    assert.equal((await createUserHandler(deps)(event)).code, 50301);
    for (let i = 0; i < 5; i++) assert.equal((await handler(event)).code, 0);
    const denied = await handler(event);
    assert.equal(denied.code, 42901);
    assert.equal(denied.message, '提交太频繁啦，请 1 小时后再试');
    now += 3600000;
    assert.equal((await handler(event)).code, 0);
  }
});

await runTest('反馈双因子鉴权拒绝客户端、无密钥及旧 IAM 单因子', async () => {
  const dal = createFloraDal({ driver: 'memory' });
  const { call, ctx } = feedbackAdmin(dal);
  const user = createUserHandler({ ...dal, envId: ENV_ID, getWXContext: makeWxContext('guest') });
  const verify = createRuntimeVerifyAdminCaller({ env: { FLORA_PUBLISH_ALLOWED_PRINCIPALS: 'ops-publisher' } });
  for (const action of ['list', 'updateStatus']) {
    const op = 'feedback.admin.' + action;
    assert.equal((await user({ apiVersion: 1, op })).code, 40301);
    assert.equal(verify(makeIamContext(), { op: ' ' + op }), false);
    for (const bad of [{ source: 'wx_client' }, { source: 'wx_devtools' }, { nested: { WX_OPENID: 'x' } },
      { httpContext: { headers: { ...ctx.httpContext.headers, 'x-flora-admin-secret': '' } } },
      { extendedContext: { ...ctx.extendedContext, uin: '102' } }]) {
      assert.equal((await call(action, {}, { ...ctx, ...bad })).code, 40301);
    }
  }
});

await runTest('pgdoc 真实发布适配器仅对集合缺失返回空收件箱', async () => {
  for (const error of [{ errCode: -502005 }, { code: 'DATABASE_COLLECTION_NOT_EXIST' },
    new Error('collection user_feedback does not exist'), { statusCode: 403, code: '-502005' }, new Error('timeout')]) {
    const dbClient = { collection() { throw error; } };
    const repo = createFeedbackAdminDal({ driver: 'document', dbClient });
    const promise = repo.listFeedbackForAdmin({ status: 'all', category: 'all', limit: 50, offset: 0 });
    if (error.statusCode || error.message === 'timeout') await assert.rejects(promise);
    else assert.deepEqual(await promise, { items: [], total: 0, hasMore: false, counts: { all: 0, unread: 0, read: 0, archived: 0 } });
  }
  const raw = createMockCloudBaseDocClient();
  let created = 0;
  let hasCollection = false;
  const rawWithFirstWrite = {
    ...raw,
    async createCollection(name) {
      assert.equal(name, 'user_feedback');
      created += 1;
      if (hasCollection) throw Object.assign(new Error('collection already exists'), { code: 'DATABASE_COLLECTION_ALREADY_EXIST' });
      hasCollection = true;
      return { requestId: 'req_create_col' };
    },
    collection(name) {
      const col = raw.collection(name);
      if (name !== 'user_feedback') return col;
      return {
        ...col,
        doc(id) {
          const d = col.doc(id);
          return {
            ...d,
            async set(doc) {
              if (!hasCollection) throw Object.assign(new Error('collection user_feedback does not exist'), { errCode: -502005 });
              return d.set(doc);
            },
          };
        },
      };
    },
  };
  const deps = await bootstrapPublishRuntime({ objectStore: {} }, { ...v2Env, CLOUDBASE_APIKEY: crypto.randomUUID() },
    { tcbModuleLoader: async () => ({ init: () => ({ database: () => raw }) }) });
  const userRepo = createFloraDal({ driver: 'document', dbClient: wrapRealDocumentDbClient(rawWithFirstWrite) }).userRepo;
  const { id } = await userRepo.createUserFeedback({ openid: 'guest', content: 'x', category: 'other', contact: '', clientMeta: {}, now: Date.now() });
  assert.equal(created, 1);
  assert.equal((await deps.feedbackRepo.listFeedbackForAdmin({ status: 'all', category: 'all', limit: 10, offset: 0 })).total, 1);
  assert.equal((await deps.feedbackRepo.updateFeedbackForAdmin(id, { status: 'archived' })).status, 'archived');
});

await runTest('V2 ZIP artifacts load with no installed dependencies and reject catalog leaks', async () => {
  const outDir = fs.realpathSync(makeTempDir('cf-v2'));
  try {
    const { reports } = buildAllCloudFunctions({ outDir, bundleV2: true });
    assert.equal(reports.length, 3);
    const require = createRequire(import.meta.url);
    const handlers = {};
    for (const report of reports) {
      const zip = path.join(outDir, report.name + '.zip');
      assert.deepEqual(fs.readdirSync(report.dir).sort(), ['index.js', 'package.json']);
      assert.equal(report.zipBytes, fs.statSync(zip).size);
      console.log('  ' + report.name + ' ZIP ' + report.zipBytes + ' 字节');
      assert.ok(report.zipBytes < 1_400_000);
      assert.equal(report.cjsSmokeCode, 50301);
      assert.equal(execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }), 'index.js\npackage.json\n');
      const entry = fs.readFileSync(path.join(report.dir, 'index.js'));
      assert.deepEqual(execFileSync('unzip', ['-p', zip, 'index.js'], { maxBuffer: 4_000_000 }), entry);
      const pkg = JSON.parse(fs.readFileSync(path.join(report.dir, 'package.json')));
      assert.equal(pkg.dependencies, undefined);
      const { main, ...factories } = require(path.join(report.dir, 'index.js'));
      assert.equal(typeof main, 'function');
      Object.assign(handlers, factories);
    }
    await checkWxEnvelopes(handlers);
    // 使用隔离环境调用打包后的真实用户入口。无数据库配置，任何拒绝均须先于初始化。
    const denied = execFileSync(process.execPath, ['-e', `
      const { main } = require('./index.js');
      const event = { op: 'user.bootstrap', input: {}, userInfo: ${JSON.stringify(wxMetadata)} };
      const environment = JSON.stringify({ ...${JSON.stringify(wxEnvironment)}, TCB_SOURCE: 'wx_devtools' });
      const wrongApp = { environment: { ...${JSON.stringify(wxEnvironment)}, WX_APPID: 'wrong' } };
      Promise.all([main(event, {}), main(event, { environment }), main(event, wrongApp)])
        .then(results => console.log(JSON.stringify(results)));
    `], { cwd: path.join(outDir, 'flora-user'), encoding: 'utf8',
      env: { ...wxEnvironment, FLORA_ENV_ID: ENV_ID, FLORA_APP_ID: APP_ID, FLORA_COS_BUCKET: PRIVATE_BUCKET,
        TENCENTCLOUD_RUNENV: 'CBF', FLORA_ALLOW_DEVTOOLS_CHANNEL: 'false', FLORA_ALLOW_CUSTOM_AVATAR: 'false' } });
    assert.deepEqual(JSON.parse(denied).map(r => [r.code, r.message, r.data]),
      [[40101, '平台请求上下文缺失', null], [40101, '开发者工具渠道未开放', null], [40101, '平台请求身份不一致', null]]);
    assert.doesNotMatch(denied, /oTestOwner|oTestOther/);
    for (const name of ['flora-user', 'flora-catalog-publish']) {
      assert.throws(() => assertV2Bundle(name, '', 1_400_000));
      assert.throws(() => assertV2Bundle(name, 'wx-server-sdk', 500));
    }
    for (const leak of ['feedback-admin-service.mjs', 'feedback.admin.list', 'publish-service.mjs']) {
      assert.throws(() => assertV2Bundle('flora-user', leak, 500));
    }
    for (const leak of ['user-service.mjs', 'user.feedback.submit', 'memory.mjs']) {
      assert.throws(() => assertV2Bundle('flora-catalog-publish', leak, 500));
    }
    for (const leak of ['INSERT INTO t', 'UPDATE t SET x=2', 'DELETE FROM t', 'rate_limits',
      'user_profiles', 'catalog.admin.plan', 'putObjectIfAbsent', 'wx-server-sdk']) {
      assert.throws(() => assertV2Bundle('flora-catalog', leak, 500));
    }
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

const failed = results.filter((r) => !r.ok);
console.log(`\nCloudBase Phase A+C2 tests: ${results.length - failed.length}/${results.length} passed`);
if (failed.length > 0) {
  for (const f of failed) {
    console.error(`\n--- FAIL: ${f.name} ---\n${f.error}`);
  }
  process.exit(1);
}
