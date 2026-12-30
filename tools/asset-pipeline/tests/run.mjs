#!/usr/bin/env node
/**
 * Full offline automated test suite for tools/asset-pipeline/.
 * Zero browser, zero network, zero port 4321, zero hardcoded user paths.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  assertWithinRoot,
  resolveAssetsRoot,
  resolveDefaultStudioDataDir,
  resolveExternalStudioDataDir,
  resolveMediaRoot,
  resolveOrcaCli,
  resolveRepoRoot,
  resolveShopDir,
  resolveSpeciesBatchDir,
  resolveWorkbenchDataDir,
  safeRealpath,
} from '../lib/paths.mjs';
import { createCloudbaseAdminTransport, loadRepoDotEnv } from '../lib/cloudbase-transport.mjs';
import { MEDIA_ENCODER_SPEC, sha256Buffer, transcodeMediaBatch } from '../lib/cloudbase-media.mjs';
import { parseSyncCliArgs, publishBundle } from '../cli/sync-cloudbase.mjs';
import { freezePlan } from '../../../cloudfunctions/_shared/release-integrity.mjs';
import { createOrcaClient, isTransientOrcaError } from '../lib/orca.mjs';
import {
  EXIT_CODES,
  FLOW_SELECTORS,
  MIN_FLOW_VIEWPORT,
  attachAssetsToPrompt,
  buildBouquetStudioPrompt,
  buildSpecies1kPrompt,
  checkAuthAndErrors,
  classifyFlowError,
  classifyGenerationErrorText,
  clickLatestGeneratedDownload,
  ensureFlowSettings,
  ensureMinViewport,
  resolveUploadMediaSelector,
  selectGeneratedDownloadCandidate,
  waitForGeneratedDownload,
} from '../lib/flow-driver.mjs';
import { appendJsonlEvent, recomputeProgressFromLog, writeDerivedProgress } from '../lib/jsonl-log.mjs';
import { STUDIO_BACKDROP_HEX, batchPrecheck, evaluateImageSuspects, inspectImage, sha256File } from '../lib/img-check.mjs';
import { validateAgainstSchema } from '../lib/schema-validator.mjs';
import { createShopWorkspace } from '../cli/shop-new.mjs';
import { createRateLimitTracker, runIgCrawl } from '../cli/ig-crawl.mjs';
import { buildOverviewBoards } from '../cli/overview.mjs';
import { buildReviewBoards } from '../cli/boards.mjs';
import { buildQaBoards } from '../cli/qa-board.mjs';
import { buildSpeciesCompareBoard } from '../cli/compare.mjs';
import { buildStage1 } from '../cli/stage1-build.mjs';
import { verifyStage1 } from '../cli/stage1-verify.mjs';
import { runWave2k, writeWaveDoneManifest } from '../cli/run-2k.mjs';
import { runBatch1k } from '../cli/run-1k.mjs';
import {
  LICENSE_TIERS,
  assertImg2ImgEligible,
  classifyLicenseTier,
  storeRefInCache,
  validateRefsManifestForImg2Img,
} from '../cli/fetch-refs.mjs';
import {
  computeIdempotencyKey,
  computeItemIdempotencyKey,
  readStudioLock,
  readStudioToken,
  runImportWorkbench,
} from '../cli/import-workbench.mjs';
import { applyMigrationPlan, buildMigrationPlan, rollbackMigration } from '../cli/migrate-shop.mjs';
import {
  assertNoActiveStudioLock,
  reconcileJobSpeciesFlags,
  reconcileSpeciesFlags,
} from '../cli/reconcile-species-flags.mjs';
import { buildSync } from 'esbuild';
import { migrateFormsV2 } from '../cli/migrate-forms-v2.mjs';
import { BOUQUET_FORMS, normalizeBouquetForm } from '../../../workbench/shared/schema.mjs';
import {
  FORM_DIRECTORY_META,
  FORM_LABEL_MAP,
  PRIMARY_FORMS,
  PRIMARY_FORM_FULL_LABEL,
  PRIMARY_FORM_SHORT_LABEL,
  PRIMARY_FORM_TABS,
  SUB_FORM_MIN_BUCKET_COUNT,
  SUB_FORM_TABS_BY_PRIMARY,
  matchesPrimaryAndSubForm,
  queryAndRankBouquets,
  resolveBouquetSizeTier,
  resolveBouquetTaxonomy,
} from '../../../workbench/shared/catalog-algo.mjs';
import {
  buildCloudbaseReleaseBundle,
  computeBouquetApprovalFingerprint,
  deepZeroLeakScan,
  diffBundleAgainstPrevious,
  explicitMaterialType,
  recomputeCanonicalQaDigest,
  shopBucketForJob,
} from '../lib/cloudbase-pack.mjs';
import { startServer as startStudioServer } from '../../../workbench/server/index.mjs';
import { createStore } from '../../../workbench/server/store.mjs';
import { updateJobEditorial } from '../../../workbench/server/pipeline.mjs';
import { acquireStudioLock } from '../../../workbench/server/studio-lock.mjs';
import { PET_DB_DIGEST, QA_CACHE_VERSION, QA_RULES_DIGEST, runAutoQA, runSpeciesAutoQa } from '../../../workbench/server/auto-qa.mjs';
import { deriveBouquetFields } from '../../../workbench/shared/schema.mjs';
import { PET_SAFETY_DB, computePetSafety, findPetRecord } from '../../../workbench/shared/pet-safety.mjs';
import { petRevision } from '../../../workbench/shared/pet-revision.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_DIR = path.resolve(THIS_DIR, '..', 'cli');

const results = [];

async function runTest(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`✓ ${name} (${Date.now() - t0}ms)`);
  } catch (err) {
    results.push({ name, ok: false, error: err.stack || err.message });
    console.error(`✖ ${name}: ${err.message}`);
  }
}

function makeTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `flora-pipe-${prefix}-`)));
}

function makeTestPng(filePath, { width = 256, height = 256, bg = [246, 246, 248], center = [210, 90, 130], edgeIntrusion = false } = {}) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  execFileSync(
    'python3',
    [
      '-c',
      `
import json, sys
from PIL import Image, ImageDraw
cfg = json.loads(sys.argv[1])
im = Image.new("RGB", (cfg["width"], cfg["height"]), tuple(cfg["bg"]))
d = ImageDraw.Draw(im)
w, h = cfg["width"], cfg["height"]
d.ellipse([w*0.25, h*0.25, w*0.75, h*0.75], fill=tuple(cfg["center"]))
if cfg["edgeIntrusion"]:
    d.rectangle([0, 0, w, max(16, h // 16)], fill=(40, 20, 20))
im.save(cfg["path"], "PNG")
`,
      JSON.stringify({ path: filePath, width, height, bg, center, edgeIntrusion }),
    ],
    { encoding: 'utf8' },
  );
}

function makeTestJpg(filePath, { width = 320, height = 320, color = [235, 190, 205] } = {}) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  execFileSync(
    'python3',
    [
      '-c',
      `
import json, sys
from PIL import Image
cfg = json.loads(sys.argv[1])
im = Image.new("RGB", (cfg["width"], cfg["height"]), tuple(cfg["color"]))
im.save(cfg["path"], "JPEG", quality=88)
`,
      JSON.stringify({ path: filePath, width, height, color }),
    ],
    { encoding: 'utf8' },
  );
}

const ALL_NEW_CLIS = [
  'shop-new.mjs',
  'ig-crawl.mjs',
  'overview.mjs',
  'boards.mjs',
  'qa-board.mjs',
  'compare.mjs',
  'stage1-build.mjs',
  'stage1-verify.mjs',
  'run-2k.mjs',
  'run-1k.mjs',
  'fetch-refs.mjs',
  'import-workbench.mjs',
  'migrate-shop.mjs',
  'migrate-forms-v2.mjs',
  'reconcile-species-flags.mjs',
  'sync-cloudbase.mjs',
];

await runTest('1. All 16 new CLIs support --help with exit code 0', () => {
  for (const cli of ALL_NEW_CLIS) {
    const abs = path.join(CLI_DIR, cli);
    assert.ok(fs.existsSync(abs), `Missing CLI: ${cli}`);
    const out = execFileSync(process.execPath, [abs, '--help'], { encoding: 'utf8' });
    assert.match(out, /Usage:/i, `${cli} --help should print Usage`);
  }
});

await runTest('2. Phase 0 pet-db-audit.mjs --tracked stays intact', () => {
  const out = execFileSync(process.execPath, [path.join(CLI_DIR, 'pet-db-audit.mjs'), '--tracked'], { encoding: 'utf8' });
  assert.match(out, /Flora pet-db-audit/);
  assert.match(out, /通过/);
});

await runTest('3. paths.mjs resolves env overrides & symlink realpath with zero hardcoding', () => {
  const tmp = makeTempDir('paths');
  try {
    const realAssets = path.join(tmp, 'real-assets');
    const linkAssets = path.join(tmp, 'link-assets');
    fs.mkdirSync(path.join(realAssets, 'shops', 'demo-shop'), { recursive: true });
    fs.symlinkSync(realAssets, linkAssets);

    const env = {
      FLORA_REPO_ROOT: tmp,
      FLORA_ASSETS_ROOT: linkAssets,
      FLORA_MEDIA_ROOT: path.join(linkAssets, 'media-cdn'),
      ORCA_CLI_COMMAND: '/usr/local/bin/custom-orca',
      HOME: tmp,
    };

    assert.equal(resolveRepoRoot(env), safeRealpath(tmp));
    assert.equal(resolveAssetsRoot(env), safeRealpath(realAssets));
    assert.equal(resolveMediaRoot(env), path.join(safeRealpath(realAssets), 'media-cdn'));
    assert.equal(resolveOrcaCli(env), '/usr/local/bin/custom-orca');
    assert.equal(resolveShopDir('demo-shop', env), path.join(safeRealpath(realAssets), 'shops', 'demo-shop'));

    assert.throws(() => resolveShopDir('../escape', env), /Invalid shop slug/);
    assert.throws(() => assertWithinRoot(realAssets, path.join(tmp, 'outside.txt')), /escapes root/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await runTest('4. All 5 JSON Schemas pass valid docs and reject invalid docs', () => {
  const validShop = {
    slug: 'demo-shop',
    igHandle: '@demo.shop',
    blogger: 'demo.shop',
    draftPrefix: 'demo',
    studioBackdropHex: '#F6F6F8',
    brandEraseTerms: ['Demo Florist'],
    waveDefs: [{ wave: 'W1', projectName: 'Flora-demo-2K-W1', startIdx: 0, endIdx: 36, projectUrl: null }],
  };
  assert.equal(validateAgainstSchema('shop', validShop).ok, true);
  assert.equal(validateAgainstSchema('shop', { ...validShop, studioBackdropHex: '#F8F7F5' }).ok, false);

  const validDraft = {
    draftId: 'demo-001a',
    postIndex: 1,
    postCode: 'ABC123',
    sourcePostCodes: ['ABC123'],
    shortName: '奶白荔枝玫瑰束',
    name: '韩系奶白荔枝玫瑰洋桔梗手捧花束',
    form: 'korean-bouquet',
    materialType: 'fresh',
    plushiePlacement: 'none',
    wrappingPalette: 'cream-white',
    wrappingStyle: 'korean-matte',
    shelfTier: 'primary',
    petSafe: true,
    ingredients: [{ role: 'main', speciesId: 'rose-lychee', name: '荔枝玫瑰', latin: 'Rosa', isNewSpecies: false }],
    speciesIds: ['rose-lychee'],
    missingSpecies: [],
    stemsSummary: '荔枝玫瑰',
    recipeSummary: { main: '荔枝玫瑰', secondary: '无', foliage: '无' },
    clusterKey: 'bouquet:fresh:rose-lychee',
    genSlides: [{ postIndex: 1, postCode: 'ABC123', slide: 1 }],
    refSlides: [1],
  };
  assert.equal(validateAgainstSchema('draft', validDraft).ok, true);
  assert.equal(
    validateAgainstSchema('draft', {
      ...validDraft,
      ingredients: [{ ...validDraft.ingredients[0], count: 6 }],
    }).ok,
    false,
  );
  assert.equal(
    validateAgainstSchema('draft', {
      ...validDraft,
      materialType: 'artificial',
      petSafe: true,
    }).ok,
    false,
  );

  const validDone = {
    runId: 'demo-W1-abc',
    wave: 'W1',
    attempt: 1,
    ids: ['demo-001a'],
    sha256: { 'demo-001a': 'a'.repeat(64) },
    autoSuspects: [],
    startedAt: '2026-12-26T00:00:00.000Z',
    finishedAt: '2026-12-26T00:05:00.000Z',
    quotaStats: { totalSubmitted: 1, initialSubmitted: 1, retrySubmitted: 0, retakeSubmitted: 0, quotaBlocked: 0 },
  };
  assert.equal(validateAgainstSchema('wave-done', validDone).ok, true);
  assert.equal(validateAgainstSchema('wave-done', { ...validDone, sha256: { 'demo-001a': 'not-a-hash' } }).ok, false);

  const validQa = {
    runId: 'demo-W1-abc',
    wave: 'W1',
    pass: ['demo-001a'],
    retake: [{ id: 'demo-002a', reason: 'paper crop', promptPatch: 'increase margin to 12%' }],
    boards: ['boards/qa/qa-demo-W1-01.jpg'],
  };
  assert.equal(validateAgainstSchema('wave-qa', validQa).ok, true);
  assert.equal(validateAgainstSchema('wave-qa', { ...validQa, retake: [{ id: 'demo-002a' }] }).ok, false);

  const validReg = {
    version: 1,
    updatedAt: '2026-12-26T00:00:00.000Z',
    shops: [
      {
        slug: 'demo-shop',
        igHandle: '@demo.shop',
        blogger: 'demo.shop',
        draftPrefix: 'demo',
        status: 'init',
        flowProjects: { W1: 'https://flow.google.com/project/demo' },
        speciesBatch: null,
      },
    ],
  };
  assert.equal(validateAgainstSchema('shop-registry', validReg).ok, true);
  assert.equal(validateAgainstSchema('shop-registry', { ...validReg, shops: [{ slug: 'bad' }] }).ok, false);
});

await runTest('5. orca.mjs transient retry + flow-driver exit codes, #F6F6F8 lock & 1K hard guard', () => {
  assert.equal(isTransientOrcaError('browser_user_composing'), true);
  assert.equal(isTransientOrcaError('fatal_error'), false);

  let calls = 0;
  const mockOrca = createOrcaClient({
    command: 'mock-orca',
    retryDelayMs: 0,
    sleepImpl: () => {},
    execImpl: () => {
      calls += 1;
      if (calls === 1) throw new Error('browser_user_composing');
      return JSON.stringify({ ok: true, result: { result: '42' } });
    },
  });
  assert.equal(mockOrca.evalPage('p1', '1+1'), 42);
  assert.equal(calls, 2);

  assert.equal(EXIT_CODES.OK, 0);
  assert.equal(EXIT_CODES.QUOTA_EXCEEDED, 42);
  assert.equal(EXIT_CODES.AUTH_EXPIRED, 43);
  assert.equal(EXIT_CODES.DOM_MISMATCH, 44);
  assert.equal(EXIT_CODES.CAPTCHA, 45);
  assert.equal(EXIT_CODES.CONSECUTIVE_FAILS, 46);

  assert.equal(classifyFlowError(new Error('FLOW_QUOTA_EXCEEDED')).code, 42);
  assert.equal(classifyFlowError(new Error('FLOW_QUOTA_EXCEEDED')).retryable, false);
  assert.equal(classifyFlowError(new Error('AUTH_EXPIRED')).code, 43);
  assert.equal(classifyFlowError(new Error('ABORT_NOT_1K')).code, 44);
  assert.equal(classifyFlowError(new Error('CAPTCHA_DETECTED')).code, 45);
  assert.equal(classifyFlowError(new Error('SINGLE_ITEM_3_FAILS')).code, 46);

  // Verify #F6F6F8 enforcement normalizes legacy #F8F7F5 and #FFFFFF
  const prompt2k = buildBouquetStudioPrompt(
    {
      form: 'bouquet',
      materialType: 'fresh',
      plushiePlacement: 'detached',
      stemsSummary: '荔枝玫瑰',
      studioPrompt: 'Seamless soft warm-white gallery studio product photograph (#F8F7F5 background) on #FFFFFF',
    },
    { brandEraseTerms: ['LegacyShop', 'RibbonLogo'] },
  );
  assert.ok(prompt2k.includes('#F6F6F8'), 'Prompt must include #F6F6F8');
  assert.equal(prompt2k.includes('#F8F7F5'), false, 'Legacy #F8F7F5 must be replaced');
  assert.equal(prompt2k.includes('#FFFFFF'), false, 'Legacy #FFFFFF must be replaced for bouquets');
  assert.ok(prompt2k.includes('LegacyShop') && prompt2k.includes('RibbonLogo'));
  assert.ok(/erase any detached/i.test(prompt2k));

  // Verify 1K specimen prompt locks pure white #FFFFFF
  const prompt1k = buildSpecies1kPrompt({ id: 'rose-yellow', nameEn: 'Yellow Rose', latin: 'Rosa' });
  assert.ok(prompt1k.includes('#FFFFFF'));
  assert.ok(/shadowless/i.test(prompt1k));

  // Verify bilingual selectors exist
  assert.ok(FLOW_SELECTORS.settingsTrigger.some((s) => s.includes('设置触发器')));
  assert.ok(FLOW_SELECTORS.settingsTrigger.some((s) => s.includes('Settings')));

  // Verify ensureFlowSettings aborts if 1K requested but Flow stayed on 2K
  const fakeBad1kOrca = {
    evalPage: (_p, expr) => {
      if (expr.includes('document.querySelectorAll(\'[role=radio]\').length')) return 6;
      if (expr.includes('hasRemoveCmd')) {
        return { img: 'true', hasRemoveCmd: true, r2k: 'true', r1k: 'false', rHigh: 'true', rx1: 'true', ratio: '宽高比 1:1', model: 'Nano Banana 3' };
      }
      return true;
    },
    keypress: () => ({ ok: true }),
    typeText: () => ({ ok: true }),
  };
  assert.throws(() => ensureFlowSettings('p1', fakeBad1kOrca, { resolution: '1K', sleepImpl: () => {} }), /ABORT_NOT_1K/);
});

await runTest('6. jsonl-log.mjs appends events & deterministically derives progress.json', () => {
  const tmp = makeTempDir('jsonl');
  try {
    const logPath = path.join(tmp, 'logs', 'run-2k.jsonl');
    const progPath = path.join(tmp, 'progress.json');
    appendJsonlEvent(logPath, { event: 'wave_project', wave: 'W1', projectName: 'Flora-demo-W1', projectUrl: 'https://flow.google.com/project/p1' });
    appendJsonlEvent(logPath, { event: 'submit', wave: 'W1', id: 'demo-001a', resolution: '2K', submitKind: 'initial' });
    appendJsonlEvent(logPath, { event: 'item_done', wave: 'W1', id: 'demo-001a', width: 2048, height: 2048, sha256: 'b'.repeat(64) });
    appendJsonlEvent(logPath, { event: 'submit', wave: 'W1', id: 'demo-002a', resolution: '2K', submitKind: 'initial' });
    appendJsonlEvent(logPath, { event: 'quota_blocked', wave: 'W1', id: 'demo-002a', error: 'FLOW_QUOTA_EXCEEDED' });

    const p1 = writeDerivedProgress(logPath, progPath, { shop: 'demo' });
    const p2 = recomputeProgressFromLog(logPath, { shop: 'demo' });
    assert.equal(p1.summary.done, 1);
    assert.equal(p1.summary.quotaStopped, 1);
    assert.equal(p1.quotaStats.totalSubmitted, 2);
    assert.equal(p1.quotaStats.quotaBlocked, 1);
    assert.equal(p2.waves.W1.projectUrl, 'https://flow.google.com/project/p1');
    assert.ok(fs.existsSync(progPath));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await runTest('7. img-check.mjs detects dimensions, duplicate SHA-256, |R-B| studio cast & edge crop', () => {
  const tmp = makeTempDir('imgcheck');
  try {
    const cleanImg = path.join(tmp, 'clean.png');
    const dupImg = path.join(tmp, 'dup.png');
    const warmCastImg = path.join(tmp, 'warm.png');
    const croppedImg = path.join(tmp, 'cropped.png');

    makeTestPng(cleanImg, { width: 256, height: 256, bg: [246, 246, 248] });
    fs.copyFileSync(cleanImg, dupImg);
    makeTestPng(warmCastImg, { width: 256, height: 256, bg: [252, 240, 224] }); // |R-B| = 28 > 8
    makeTestPng(croppedImg, { width: 256, height: 256, bg: [246, 246, 248], edgeIntrusion: true });

    const cleanRes = inspectImage(cleanImg, { expectedSize: 256, mode: 'bouquet-2k' });
    assert.equal(cleanRes.ok, true);
    assert.equal(cleanRes.suspects.length, 0);

    const batch = batchPrecheck(
      [
        { id: 'b1', path: cleanImg },
        { id: 'b2', path: dupImg },
        { id: 'b3', path: warmCastImg },
        { id: 'b4', path: croppedImg },
      ],
      { expectedSize: 256, mode: 'bouquet-2k' },
    );

    assert.equal(batch.duplicates.length, 1);
    assert.equal(batch.duplicates[0].id, 'b2');
    const byId = new Map(batch.autoSuspects.map((s) => [s.id, s.reasons]));
    assert.ok(byId.get('b2').some((r) => r.startsWith('DUPLICATE_SHA256')));
    assert.ok(byId.get('b3').some((r) => r.startsWith('STUDIO_CAST_RB_DELTA')));
    assert.ok(byId.get('b4').some((r) => r.startsWith('EDGE_CROP_TOP')));

    const badDimReasons = evaluateImageSuspects({ ok: true, width: 1024, height: 1024, maxRbDelta: 1, minCornerLum: 245 }, { expectedSize: 2048 });
    assert.ok(badDimReasons.some((r) => r.startsWith('BAD_DIMENSIONS')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await runTest('8. shop-new + stage1-build + stage1-verify end-to-end & redline interceptions', async () => {
  const tmp = makeTempDir('stage1');
  try {
    const shopDir = path.join(tmp, 'shops', 'test-shop');
    const registryPath = path.join(tmp, 'registry', 'shops-registry.json');
    const created = createShopWorkspace({
      slug: 'test-shop',
      igHandle: '@test.shop',
      draftPrefix: 'test',
      brandEraseTerms: ['TestShopSecret'],
      shopDir,
      registryPath,
    });
    assert.equal(created.shopConfig.studioBackdropHex, STUDIO_BACKDROP_HEX);
    assert.ok(fs.existsSync(registryPath));

    const slideImg = path.join(shopDir, 'raw', 'post-001', 'slide-01.jpg');
    makeTestJpg(slideImg);
    fs.writeFileSync(
      path.join(shopDir, 'raw', 'posts-manifest.json'),
      JSON.stringify([
        { postIndex: 1, postCode: 'P001', isReel: false, slideCount: 1, caption: 'rose bouquet', slides: [{ index: 1, file: slideImg }] },
        { postIndex: 2, postCode: 'P002', isReel: false, slideCount: 1, caption: 'craft tulip', slides: [{ index: 1, file: slideImg }] },
      ]),
    );

    const draft1 = {
      draftId: 'test-001a',
      postIndex: 1,
      postCode: 'P001',
      shortName: '奶白荔枝玫瑰束',
      name: '韩系奶白荔枝玫瑰手捧花束',
      form: 'bouquet',
      materialType: 'fresh',
      plushiePlacement: 'none',
      wrappingPalette: 'cream-white',
      wrappingStyle: 'korean-matte',
      wrapTag: '奶白哑光雾面纸',
      ingredients: [{ role: 'main', speciesId: 'rose-lychee', name: '荔枝玫瑰', latin: 'Rosa' }],
      genSlides: [{ postIndex: 1, postCode: 'P001', slide: 1 }],
      refSlides: [1],
      defaultGreeting: '愿这份温柔常伴左右。',
      aiReason: '清透韩系柔白配色，适合日常赠礼。',
    };
    const draft2 = {
      draftId: 'test-002a',
      postIndex: 2,
      postCode: 'P002',
      shortName: '钩织毛线郁金香束',
      name: '手工钩织毛线郁金香工艺迷你花束',
      form: 'mini',
      materialType: 'artificial',
      plushiePlacement: 'embedded',
      wrappingPalette: 'blush-pink',
      wrappingStyle: 'korean-matte',
      wrapTag: '柔粉哑光纸',
      ingredients: [],
      stemsSummary: '手工钩织毛线郁金香',
      recipeSummary: { main: '手工钩织毛线郁金香', secondary: '无', foliage: '无' },
      genSlides: [{ postIndex: 2, postCode: 'P002', slide: 1 }],
      refSlides: [1],
    };

    fs.writeFileSync(path.join(shopDir, 'drafts', 'test-001a.json'), JSON.stringify(draft1, null, 2));
    fs.writeFileSync(path.join(shopDir, 'drafts', 'test-002a.json'), JSON.stringify(draft2, null, 2));

    const built = await buildStage1({ shopDir });
    assert.equal(built.ok, true);
    assert.equal(built.selectedCount, 2);

    const verifiedOk = verifyStage1({ shopDir });
    assert.equal(verifiedOk.ok, true, `Expected 0 errors, got: ${JSON.stringify(verifiedOk.errors)}`);

    // Now inject redline violations and verify stage1-verify catches every single one!
    const badPath = path.join(shopDir, 'drafts-selected', 'test-001a.json');
    const badDraft = JSON.parse(fs.readFileSync(badPath, 'utf8'));
    badDraft.ingredients[0].count = 9;
    badDraft.name = '全网最佳9枝TestShopSecret玩偶花束';
    badDraft.plushiePlacement = 'detached';
    badDraft.materialType = 'plastic-fake';
    badDraft.studioPrompt = 'pure white #FFFFFF';
    fs.writeFileSync(badPath, JSON.stringify(badDraft, null, 2));

    const verifiedBad = verifyStage1({ shopDir });
    assert.equal(verifiedBad.ok, false);
    const codes = new Set(verifiedBad.errors.map((e) => e.code));
    assert.ok(codes.has('FORBIDDEN_QTY_KEY'), 'Must catch count key');
    assert.ok(codes.has('NUMERIC_QTY_TEXT'), 'Must catch numeric quantity 9枝');
    assert.ok(codes.has('AD_LAW_WORD'), 'Must catch ad-law 最佳');
    assert.ok(codes.has('BRAND_LEAK'), 'Must catch TestShopSecret brand leak');
    assert.ok(codes.has('DETACHED_PLUSHIE_TITLE'), 'Must catch detached plushie in title');
    assert.ok(codes.has('DRAFT_SCHEMA'), 'Must catch invalid materialType');
    assert.ok(codes.has('BACKDROP_MISMATCH'), 'Must catch non-#F6F6F8 studioPrompt');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await runTest('9. ig-crawl.mjs enforces --page, viewport reset, and 3x HTTP 429 circuit breaker', () => {
  const tmp = makeTempDir('ig');
  try {
    assert.throws(() => runIgCrawl({ page: '', shopDir: tmp, blogger: 'demo' }), /IG_PAGE_REQUIRED/);
    const tracker = createRateLimitTracker({ maxConsecutive: 3 });
    assert.equal(tracker.recordStatus(429).tripped, false);
    assert.equal(tracker.recordStatus(429).tripped, false);
    assert.equal(tracker.recordStatus(429).tripped, true);
    assert.equal(tracker.recordStatus(200).consecutive429, 0);

    const viewports = [];
    const mockClient = {
      setViewport: (_p, w, h, s) => viewports.push([w, h, s]),
      goto: () => ({ ok: true }),
      evalPage: () => ({ href: 'https://www.instagram.com/demo/', is429: false, links: ['/p/AAA111/', '/reel/BBB222/'] }),
    };
    const res = runIgCrawl({ page: 'p1', shopDir: tmp, blogger: 'demo', orcaClient: mockClient, sleepImpl: () => {} });
    assert.equal(res.ok, true);
    assert.equal(res.totalIndexed, 1, 'Reels excluded by default');
    assert.deepEqual(viewports, [
      [1440, 900, 2],
      [1280, 800, 1],
    ]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await runTest('10. overview, boards, qa-board (with W1.done -> W1.qa) & compare all produce <= 1.5 MB JPEGs', async () => {
  const tmp = makeTempDir('boards');
  try {
    const shopDir = path.join(tmp, 'shops', 'board-shop');
    createShopWorkspace({ slug: 'board-shop', igHandle: '@board.shop', draftPrefix: 'brd', shopDir, registryPath: path.join(tmp, 'reg.json') });

    const slide = path.join(shopDir, 'raw', 'p1', 'slide-01.jpg');
    makeTestJpg(slide);
    fs.writeFileSync(
      path.join(shopDir, 'raw', 'posts-manifest.json'),
      JSON.stringify([{ postIndex: 1, postCode: 'C001', isReel: false, slideCount: 1, caption: 'test', slides: [{ index: 1, file: slide }] }]),
    );
    fs.writeFileSync(
      path.join(shopDir, 'drafts', 'brd-001a.json'),
      JSON.stringify({
        draftId: 'brd-001a',
        postIndex: 1,
        postCode: 'C001',
        shortName: '柔粉玫瑰花束',
        name: '韩系柔粉玫瑰清透手捧花束',
        form: 'bouquet',
        materialType: 'fresh',
        plushiePlacement: 'none',
        wrappingPalette: 'blush-pink',
        wrappingStyle: 'korean-matte',
        ingredients: [{ role: 'main', speciesId: 'rose-lychee', name: '荔枝玫瑰', latin: 'Rosa' }],
        genSlides: [{ postIndex: 1, postCode: 'C001', slide: 1 }],
        refSlides: [1],
      }),
    );
    await buildStage1({ shopDir });

    const genImg = path.join(shopDir, 'generated-2k', 'brd-001a.png');
    makeTestPng(genImg, { width: 2048, height: 2048, bg: [246, 246, 248] });

    const ov = buildOverviewBoards({ shopDir });
    assert.equal(ov.ok, true);
    assert.ok(ov.boards[0].bytes <= 1_572_864);

    const rev = buildReviewBoards({ shopDir });
    assert.equal(rev.ok, true);
    assert.ok(rev.boards.kept[0].bytes <= 1_572_864);

    // Emit W1.done.json via run-2k helper & feed into qa-board.mjs
    const doneRes = writeWaveDoneManifest({
      shopDir,
      shopSlug: 'board-shop',
      wave: 'W1',
      runId: 'board-shop-W1-test',
      ids: ['brd-001a'],
      startedAt: '2026-12-26T00:00:00.000Z',
      finishedAt: '2026-12-26T00:01:00.000Z',
      quotaStats: { totalSubmitted: 1, initialSubmitted: 1, retrySubmitted: 0, retakeSubmitted: 0, quotaBlocked: 0 },
    });
    assert.ok(fs.existsSync(doneRes.donePath));

    const qa = buildQaBoards({ shopDir, wave: 'W1' });
    assert.equal(qa.ok, true);
    assert.ok(qa.boards[0].bytes <= 1_572_864);
    assert.ok(fs.existsSync(qa.qaSkeletonPath));
    assert.equal(validateAgainstSchema('wave-qa', qa.qaSkeleton).ok, true);

    // Dry-run run-2k confirms #F6F6F8
    const dry2k = runWave2k({ shopDir, wave: 'W1', dryRun: true });
    assert.equal(dry2k.ok, true);
    assert.equal(dry2k.backdropHex, '#F6F6F8');

    // Compare board for species batch
    const batchDir = path.join(tmp, 'species', 'demo-sp');
    fs.mkdirSync(path.join(batchDir, 'real-refs'), { recursive: true });
    fs.mkdirSync(path.join(batchDir, '_shop-crops'), { recursive: true });
    fs.mkdirSync(path.join(batchDir, 'final-960'), { recursive: true });
    makeTestJpg(path.join(batchDir, 'real-refs', 'rose-yellow.jpg'));
    makeTestJpg(path.join(batchDir, '_shop-crops', 'rose-yellow.jpg'));
    makeTestJpg(path.join(batchDir, 'final-960', 'rose-yellow.jpg'), { width: 960, height: 960, color: [255, 255, 255] });
    fs.writeFileSync(
      path.join(batchDir, 'prompts-1k.json'),
      JSON.stringify({ prompts: [{ id: 'rose-yellow', nameZh: '黄玫瑰', latin: 'Rosa' }] }),
    );
    const cmp = buildSpeciesCompareBoard({ batchDir });
    assert.equal(cmp.ok, true);
    assert.ok(cmp.boards[0].bytes <= 1_572_864);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await runTest('11. fetch-refs.mjs licenseTier blocks commercial-ref-only from img2img & deduplicates cache', () => {
  const tmp = makeTempDir('refs');
  try {
    assert.equal(classifyLicenseTier('CC BY-SA 4.0', 'wikimedia-commons'), LICENSE_TIERS.CC_SAFE);
    assert.equal(classifyLicenseTier('CC0 1.0 Public Domain', 'wikimedia-commons'), LICENSE_TIERS.CC_SAFE);
    assert.equal(classifyLicenseTier('CC BY-NC 4.0', 'inaturalist'), LICENSE_TIERS.COMMERCIAL_REF_ONLY);
    assert.equal(classifyLicenseTier('All Rights Reserved', 'shutterstock'), LICENSE_TIERS.COMMERCIAL_REF_ONLY);
    assert.equal(classifyLicenseTier('', ''), LICENSE_TIERS.COMMERCIAL_REF_ONLY);

    assert.equal(assertImg2ImgEligible({ id: 'ok', licenseTier: 'cc-safe' }), true);
    assert.throws(() => assertImg2ImgEligible({ id: 'bad', licenseTier: 'commercial-ref-only' }), /COMMERCIAL_REF_BLOCKED/);

    const cacheDir = path.join(tmp, 'cache');
    const bytes = Buffer.from('fake-jpeg-payload-123456');
    const first = storeRefInCache({ cacheDir, sourceUrl: 'https://example.org/a.jpg', bytes, license: 'CC BY 4.0' });
    const second = storeRefInCache({ cacheDir, sourceUrl: 'https://example.org/b.jpg', bytes, license: 'CC BY 4.0' });
    assert.equal(first.deduplicated, false);
    assert.equal(second.deduplicated, true);
    assert.equal(first.sha256, second.sha256);

    const badManifest = path.join(tmp, 'real-refs-manifest.json');
    fs.writeFileSync(
      badManifest,
      JSON.stringify({
        items: [
          { id: 'sp-1', selectedCandidate: { file: first.file, licenseTier: 'cc-safe' } },
          { id: 'sp-2', selectedCandidate: { file: first.file, licenseTier: 'commercial-ref-only', title: 'stock.jpg' } },
        ],
      }),
    );
    const gate = validateRefsManifestForImg2Img(badManifest);
    assert.equal(gate.ok, false);
    assert.equal(gate.summary.commercialBlocked, 1);

    // run-1k.mjs dry-run MUST also block commercial-ref-only references!
    const promptsPath = path.join(tmp, 'prompts-1k.json');
    fs.writeFileSync(promptsPath, JSON.stringify({ prompts: [{ id: 'sp-2', nameZh: '测试花', latin: 'Testus' }] }));
    assert.throws(() => runBatch1k({ batchDir: tmp, dryRun: true }), /COMMERCIAL_REF_BLOCKED/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await runTest('12. import-workbench.mjs aligns with Phase 1 POST /api/imports/batch (.studio.lock, .studio.token, idempotency & replay)', async () => {
  const tmp = makeTempDir('import');
  try {
    const dataDir = path.join(tmp, 'wb-data');
    fs.mkdirSync(dataDir, { recursive: true });
    const session = { pid: process.pid, port: 49999, startedAt: new Date().toISOString() };
    fs.writeFileSync(path.join(dataDir, '.studio.lock'), JSON.stringify(session));
    const lock = readStudioLock(dataDir);
    assert.equal(lock.present, true);
    assert.equal(lock.pidAlive, true);
    assert.equal(lock.port, 49999);

    const shopDir = path.join(tmp, 'shops', 'imp-shop');
    createShopWorkspace({ slug: 'imp-shop', igHandle: '@imp.shop', draftPrefix: 'imp', shopDir, registryPath: path.join(tmp, 'reg.json') });
    fs.writeFileSync(
      path.join(shopDir, 'drafts-selected', 'imp-001a.json'),
      JSON.stringify({
        draftId: 'imp-001a',
        postIndex: 1,
        postCode: 'IMP1',
        sourcePostCodes: ['IMP1'],
        shortName: '奶白玫瑰手捧束',
        name: '韩系奶白玫瑰手捧花束',
        form: 'bouquet',
        materialType: 'fresh',
        plushiePlacement: 'none',
        wrappingPalette: 'cream-white',
        wrappingStyle: 'korean-matte',
        shelfTier: 'primary',
        petSafe: true,
        ingredients: [{ role: 'main', speciesId: 'rose', name: '荔枝玫瑰', latin: 'Rosa hybrida', isNewSpecies: false }],
        speciesIds: ['rose'],
        missingSpecies: [],
        stemsSummary: '荔枝玫瑰',
        recipeSummary: { main: '荔枝玫瑰', secondary: '无', foliage: '无' },
        clusterKey: 'bouquet:fresh:rose',
        genSlides: [{ postIndex: 1, postCode: 'IMP1', slide: 1 }],
        refSlides: [1],
      }),
    );
    makeTestPng(path.join(shopDir, 'generated-2k', 'imp-001a.png'), { width: 1200, height: 1200 });

    const offlineRes = await runImportWorkbench({ shopDir, dataDir, offline: true });
    assert.equal(offlineRes.ok, true);
    assert.equal(offlineRes.bouquetCount, 1);
    assert.equal(offlineRes.previewPayload.shopId, 'imp-shop');
    assert.equal(offlineRes.previewPayload.items.length, 1);
    assert.equal(
      offlineRes.itemIdempotencyKeys[0],
      computeItemIdempotencyKey({
        shopId: 'imp-shop',
        draftId: 'imp-001a',
        sourceRevision: offlineRes.previewPayload.items[0].sourceRevision,
      }),
    );

    const key2 = computeIdempotencyKey({
      shopSlug: 'imp-shop',
      items: [{ draftId: 'imp-001a', generatedSha256: sha256File(path.join(shopDir, 'generated-2k', 'imp-001a.png')), materialType: 'fresh' }],
    });
    assert.equal(offlineRes.idempotencyKey, key2);

    // Live call without .studio.token MUST fail cleanly before sending HTTP
    const noTokenRes = await runImportWorkbench({ shopDir, dataDir, offline: false });
    assert.equal(noTokenRes.ok, false);
    assert.equal(noTokenRes.tokenPresent, false);

    // Write .studio.token and test mocked HTTP POST /api/imports/batch
    fs.writeFileSync(path.join(dataDir, '.studio.token'), JSON.stringify({ token: 'tok-mock-123', ...session }));
    const tokInfo = readStudioToken(dataDir);
    assert.equal(tokInfo.present, true);
    assert.equal(tokInfo.token, 'tok-mock-123');

    let captured = null;
    const httpRes = await runImportWorkbench({
      shopDir,
      dataDir,
      offline: false,
      fetchImpl: async (url, init) => {
        captured = { url, headers: init.headers, body: JSON.parse(init.body) };
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, importedCount: 1, replayedCount: 0 }) };
      },
    });
    assert.equal(httpRes.ok, true);
    assert.equal(captured.url, 'http://127.0.0.1:49999/api/imports/batch');
    assert.equal(captured.headers['X-Flora-Studio-Token'], 'tok-mock-123');
    assert.equal(captured.headers.Origin, 'http://127.0.0.1:49999');
    assert.equal(captured.headers['Idempotency-Key'], offlineRes.idempotencyKey);
    assert.equal(captured.body.shopId, 'imp-shop');
    assert.equal(captured.body.items.length, 1);
    assert.equal(captured.body.items[0].draftId, 'imp-001a');
    assert.ok(typeof captured.body.items[0].coverImage.dataBase64 === 'string' && captured.body.items[0].coverImage.dataBase64.length > 100);

    const denyNetwork = () => assert.fail('Invalid Studio session must be rejected before HTTP');
    for (const studioUrl of ['http://example.invalid:49999', 'http://127.0.0.1:49998', 'http://127.0.0.1:49999@evil.invalid',
      'http://localhost.evil.invalid:49999', 'https://localhost:49999', 'http://[::ffff:192.0.2.1]:49999']) {
      const bad = await runImportWorkbench({ shopDir, dataDir, studioUrl, fetchImpl: denyNetwork });
      assert.equal(bad.ok, false, studioUrl);
    }
    for (const patch of [{ pid: process.pid + 1 }, { port: 49998 }, { startedAt: '2020-01-01T00:00:00Z' }, { startedAt: null }]) {
      fs.writeFileSync(tokInfo.tokenPath, JSON.stringify({ token: tokInfo.token, ...session, ...patch }));
      const mismatch = await runImportWorkbench({ shopDir, dataDir, fetchImpl: denyNetwork });
      assert.equal(mismatch.ok, false);
    }

    // A real 307 would otherwise forward both custom headers and the entire media body.
    let leaks = 0;
    let redirects = 0;
    const sink = http.createServer((req, res) => { leaks++; res.end('{}'); });
    const redirect = http.createServer((req, res) => {
      redirects++;
      req.resume();
      res.writeHead(307, { Location: 'http://127.0.0.1:' + sink.address().port + '/sink' });
      res.end();
    });
    try {
      for (const server of [sink, redirect]) {
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      }
      const active = { ...session, port: redirect.address().port };
      fs.writeFileSync(lock.lockPath, JSON.stringify(active));
      fs.writeFileSync(tokInfo.tokenPath, JSON.stringify({ token: tokInfo.token, ...active }));
      const failed = await runImportWorkbench({ shopDir, dataDir });
      assert.equal(failed.ok, false);
      assert.equal(redirects, 1);
      assert.equal(leaks, 0);
    } finally {
      for (const server of [redirect, sink]) await new Promise((resolve) => server.close(resolve));
    }

    // Real end-to-end integration against Phase 1 Flora Studio on an ephemeral port (0)
    const liveDataDir = path.join(tmp, 'live-studio-data');
    const liveDistDir = path.join(tmp, 'live-studio-dist');
    const app = await startStudioServer({
      port: 0,
      dataDir: liveDataDir,
      distDir: liveDistDir,
      seed: false,
      env: { ...process.env, FLORA_SKIP_SEED_JOBS: '1', FLORA_SKIP_FLORA_BASE: '1' },
    });
    try {
      const otherInterface = await runImportWorkbench({
        shopDir, dataDir: liveDataDir, studioUrl: 'http://[::1]:' + app.port, fetchImpl: denyNetwork,
      });
      assert.equal(otherInterface.ok, false);
      const liveFirst = await runImportWorkbench({ shopDir, dataDir: liveDataDir, offline: false });
      assert.equal(liveFirst.ok, true, `Live import failed: ${JSON.stringify(liveFirst)}`);
      assert.equal(liveFirst.importedCount, 1);
      assert.equal(liveFirst.replayedCount, 0);

      const liveReplay = await runImportWorkbench({ shopDir, dataDir: liveDataDir, offline: false });
      assert.equal(liveReplay.ok, true);
      assert.equal(liveReplay.importedCount, 0);
      assert.equal(liveReplay.replayedCount, 1);
      assert.equal(liveReplay.response.results[0].jobId, liveFirst.response.results[0].jobId);

      const draftPath = path.join(shopDir, 'drafts-selected', 'imp-001a.json');
      const draft = JSON.parse(fs.readFileSync(draftPath, 'utf8'));
      draft.ingredients.push({ speciesId: 'freesia', name: '小苍兰', role: 'secondary', isNewSpecies: true, latin: 'Freesia refracta' });
      draft.newSpecies = [{ id: 'freesia', name: '小苍兰', latin: 'Freesia refracta', reviewStatus: 'pending', needsReview: true, vibe: '原稿待复核' }];
      fs.writeFileSync(draftPath, JSON.stringify(draft));
      const preview = await runImportWorkbench({ shopDir, dataDir: liveDataDir, offline: true });
      assert.deepEqual(preview.previewPayload.items[0].newSpecies, draft.newSpecies);
      const pending = await runImportWorkbench({ shopDir, dataDir: liveDataDir });
      assert.equal(pending.ok, true, JSON.stringify(pending.errors));
      const job = app.store.getJob(pending.response.results[0].jobId);
      assert.equal(job.newSpecies[0].vibe, '原稿待复核');
      assert.equal(job.newSpecies[0].reviewStatus, 'pending');
      assert.equal(job.newSpecies[0].needsReview, true);
      assert.equal(job.qa.summary.canApprove, false);
    } finally {
      await app.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await runTest('13. migrate-shop.mjs full Codex 7-step lifecycle: dry-run -> apply -> verify -> rollback', () => {
  const tmp = makeTempDir('migrate');
  try {
    const legacyShop = path.join(tmp, 'legacy-shop');
    const planDir = path.join(tmp, 'plan-out');
    const targetDir = path.join(tmp, 'migrated-gen2');

    // Create mock legacy shop layout mimicking real 7 shops
    const filesToCreate = [
      ['raw/posts-manifest.json', JSON.stringify([{ postIndex: 1, postCode: 'L001' }])],
      ['raw/p001/slide-01.jpg', 'RAW-SLIDE-BYTES-001'],
      ['_overview-sheets/ov-01.jpg', 'OVERVIEW-BOARD-001'],
      ['_review-boards/kept-01.jpg', 'REVIEW-BOARD-001'],
      ['_qa-boards/qa-01.jpg', 'QA-BOARD-001'],
      ['_generated-2k/legacy-001a.png', 'PNG-2K-BYTES-001'],
      ['drafts-selected/legacy-001a.json', '{"draftId":"legacy-001a"}'],
      ['drafts-overflow/legacy-002a.json', '{"draftId":"legacy-002a"}'],
      ['staging/legacy-001a-L001-s01.jpg', 'STAGED-SLIDE-001'],
      ['run-2k.log', 'log line 1\n'],
      ['stage1-report.md', '# Stage 1\n'],
      ['run-legacy-2k.mjs', '// old script\n'],
    ];
    for (const [rel, content] of filesToCreate) {
      const abs = path.join(legacyShop, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, 'utf8');
    }

    // 13a. Dry-run with cloud metadata entry check (zero implicit download)
    const cloudDummy = path.join(legacyShop, 'raw', 'cloud-stub.jpg');
    fs.writeFileSync(cloudDummy, 'stub');
    const cloudPlanDir = path.join(tmp, 'plan-cloud');
    const cloudPlan = buildMigrationPlan({
      shopSlug: 'legacy-shop',
      sourceDir: legacyShop,
      planOutDir: cloudPlanDir,
      metadataMap: {
        'raw/cloud-stub.jpg': { cloudOnly: true, bytes: 4096, sha256Checksum: 'c'.repeat(64) },
      },
    });
    const parsedCloudPlan = JSON.parse(fs.readFileSync(cloudPlan.planPath, 'utf8'));
    const cloudEntry = parsedCloudPlan.entries.find((e) => e.oldRel === 'raw/cloud-stub.jpg');
    assert.equal(cloudEntry.hashSource, 'metadata-sha256Checksum');
    assert.equal(cloudEntry.action, 'cloud-deferred-copy');
    fs.unlinkSync(cloudDummy);

    // 13b. Dry-run on materialized legacy shop
    const planRes = buildMigrationPlan({ shopSlug: 'legacy-shop', sourceDir: legacyShop, planOutDir: planDir });
    assert.equal(planRes.ok, true);
    assert.equal(planRes.summary.totalFiles, filesToCreate.length);
    assert.equal(planRes.summary.rawFiles, 2);
    assert.equal(planRes.summary.boardFiles, 3);
    assert.equal(planRes.summary.deleteCount, 0);
    assert.equal(fs.existsSync(targetDir), false, 'dry-run must NOT create targetDir');

    // 13c. Apply MUST reject mismatched plan-sha256
    assert.throws(
      () => applyMigrationPlan({ shopSlug: 'legacy-shop', planDir, expectedPlanSha256: '0'.repeat(64), targetDir }),
      /PLAN_SHA256_MISMATCH/,
    );

    // 13d. Apply with valid plan-sha256 -> isolated target + multiset verification + crosswalk + rollback log
    const applied = applyMigrationPlan({
      shopSlug: 'legacy-shop',
      planDir,
      expectedPlanSha256: planRes.planSha256,
      targetDir,
    });
    assert.equal(applied.ok, true);
    assert.equal(applied.verifiedFiles, filesToCreate.length);
    assert.equal(applied.rawPreserved, '2/2');
    assert.equal(applied.boardsPreserved, '3/3');
    assert.equal(applied.multisetDiffs, 0);
    assert.ok(fs.existsSync(path.join(targetDir, 'boards/overview/ov-01.jpg')));
    assert.ok(fs.existsSync(path.join(targetDir, 'boards/review/kept-01.jpg')));
    assert.ok(fs.existsSync(path.join(targetDir, 'boards/qa/qa-01.jpg')));
    assert.ok(fs.existsSync(path.join(targetDir, 'raw/p001/slide-01.jpg')));
    assert.ok(fs.existsSync(path.join(targetDir, 'generated-2k/legacy-001a.png')));
    assert.ok(fs.existsSync(applied.crosswalkPath));
    assert.ok(fs.existsSync(applied.rollbackLogPath));

    const crosswalk = JSON.parse(fs.readFileSync(applied.crosswalkPath, 'utf8'));
    assert.equal(crosswalk.oldToNew['_qa-boards/qa-01.jpg'], 'boards/qa/qa-01.jpg');
    assert.equal(crosswalk.newToOld['boards/qa/qa-01.jpg'], '_qa-boards/qa-01.jpg');

    // 13e. Rollback removes isolated target cleanly & leaves source 100% intact
    const rb = rollbackMigration({ rollbackLogPath: applied.rollbackLogPath });
    assert.equal(rb.ok, true);
    assert.equal(rb.sourceDirIntact, true);
    assert.equal(fs.existsSync(targetDir), false);
    assert.equal(fs.readFileSync(path.join(legacyShop, 'raw/p001/slide-01.jpg'), 'utf8'), 'RAW-SLIDE-BYTES-001');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await runTest('14. CLI subprocess end-to-end: migrate-shop + fetch-refs --assert-img2img', () => {
  const tmp = makeTempDir('cli-e2e');
  try {
    const srcShop = path.join(tmp, 'src-shop');
    const planOut = path.join(tmp, 'plans');
    const target = path.join(tmp, 'gen2');
    fs.mkdirSync(path.join(srcShop, 'raw'), { recursive: true });
    fs.mkdirSync(path.join(srcShop, '_qa-boards'), { recursive: true });
    fs.writeFileSync(path.join(srcShop, 'raw', 'a.jpg'), 'RAW-A');
    fs.writeFileSync(path.join(srcShop, '_qa-boards', 'q1.jpg'), 'QA-1');

    const migrateCli = path.join(CLI_DIR, 'migrate-shop.mjs');
    const dryOut = JSON.parse(
      execFileSync(
        process.execPath,
        [migrateCli, '--shop', 'subproc-shop', '--source-dir', srcShop, '--dry-run', '--plan-out', planOut],
        { encoding: 'utf8' },
      ),
    );
    assert.equal(dryOut.ok, true);

    const applyOut = JSON.parse(
      execFileSync(
        process.execPath,
        [migrateCli, '--shop', 'subproc-shop', '--apply', '--plan-dir', planOut, '--plan-sha256', dryOut.planSha256, '--target-dir', target],
        { encoding: 'utf8' },
      ),
    );
    assert.equal(applyOut.ok, true);
    assert.equal(applyOut.rawPreserved, '1/1');
    assert.equal(applyOut.boardsPreserved, '1/1');

    const rbOut = JSON.parse(
      execFileSync(process.execPath, [migrateCli, '--rollback', '--rollback-log', applyOut.rollbackLogPath], { encoding: 'utf8' }),
    );
    assert.equal(rbOut.ok, true);
    assert.equal(rbOut.sourceDirIntact, true);

    // fetch-refs --assert-img2img subprocess exit code 0 vs 1
    const fetchCli = path.join(CLI_DIR, 'fetch-refs.mjs');
    const okManifest = path.join(tmp, 'ok-refs.json');
    const badManifest = path.join(tmp, 'bad-refs.json');
    fs.writeFileSync(okManifest, JSON.stringify({ items: [{ id: 'r1', selectedCandidate: { licenseTier: 'cc-safe' } }] }));
    fs.writeFileSync(badManifest, JSON.stringify({ items: [{ id: 'r2', selectedCandidate: { licenseTier: 'commercial-ref-only' } }] }));

    const okRes = JSON.parse(execFileSync(process.execPath, [fetchCli, '--assert-img2img', okManifest], { encoding: 'utf8' }));
    assert.equal(okRes.ok, true);

    let failedCode = 0;
    try {
      execFileSync(process.execPath, [fetchCli, '--assert-img2img', badManifest], { encoding: 'utf8', stdio: 'pipe' });
    } catch (err) {
      failedCode = err.status;
    }
    assert.equal(failedCode, 1, 'commercial-ref-only manifest must exit 1');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await runTest('15. pet-db-audit.mjs --snapshot merges split qa-cache.json, catches generation drift & preserves legacy inline qa', () => {
  const tmp = makeTempDir('pet-qa-cache');
  try {
    const auditCli = path.join(CLI_DIR, 'pet-db-audit.mjs');
    const roseRec = PET_SAFETY_DB.find((r) => r.id === 'rose-avalanche');
    assert.ok(roseRec, 'rose-avalanche must exist in PET_SAFETY_DB');

    const speciesRow = {
      id: roseRec.id,
      name: roseRec.names[0],
      latin: roseRec.latin,
      petSafe: roseRec.petSafe,
      catSafe: roseRec.catSafe,
      dogSafe: roseRec.dogSafe,
      petLabel: roseRec.petLabel,
      petRiskNote: roseRec.riskNote,
      petSafetySource: roseRec.source,
      petSafetyRecordId: roseRec.id,
    };
    const ingredients = [{ role: 'main', speciesId: roseRec.id, name: roseRec.names[0], latin: roseRec.latin }];
    const computed = computePetSafety(ingredients, PET_SAFETY_DB, [], 'fresh');
    const jobBase = {
      id: 'job-split-001',
      status: 'ready_for_review',
      updatedAt: '2026-12-26T12:00:00.000Z',
      sourceMeta: { draftId: 'split-001' },
      ingredients,
      newSpecies: [],
      suggestedPetSafe: computed.computedPetSafe,
      bouquet: {
        id: 'job-split-001',
        petSafe: computed.computedPetSafe,
        speciesIds: [roseRec.id],
        stems: [
          {
            role: 'main',
            speciesId: roseRec.id,
            name: roseRec.names[0],
            latin: roseRec.latin,
            petSafe: roseRec.petSafe,
            catSafe: roseRec.catSafe,
            dogSafe: roseRec.dogSafe,
            petLabel: roseRec.petLabel,
            petRiskNote: roseRec.riskNote,
            petSafetySource: roseRec.source,
            petSafetyRecordId: roseRec.id,
          },
        ],
      },
    };
    const qaObj = {
      petRevision: petRevision(jobBase, PET_SAFETY_DB),
      computedPetSafe: computed.computedPetSafe,
      checks: [
        {
          id: 'pet-safety.aspca',
          level: 'pass',
          computedPetSafe: computed.computedPetSafe,
          records: computed.records,
        },
      ],
      summary: { total: 1, passed: 1, warned: 0, blocked: 0, canApprove: true },
    };

    // 15a. Valid split jobs.json + qa-cache.json must pass with exit 0
    const splitDir = path.join(tmp, 'split-ok');
    fs.mkdirSync(path.join(splitDir, 'species'), { recursive: true });
    fs.writeFileSync(path.join(splitDir, 'species', 'species.json'), JSON.stringify({ version: 1, species: [speciesRow] }));
    fs.writeFileSync(
      path.join(splitDir, 'jobs.json'),
      JSON.stringify({ version: 2, generation: 'gen-split-1', jobs: [jobBase] }),
    );
    fs.writeFileSync(
      path.join(splitDir, 'qa-cache.json'),
      JSON.stringify({
        version: 1,
        generation: 'gen-split-1',
        entries: {
          [jobBase.id]: {
            jobUpdatedAt: jobBase.updatedAt,
            petRevision: qaObj.petRevision,
            qa: qaObj,
          },
        },
      }),
    );

    const okOut = JSON.parse(
      execFileSync(process.execPath, [auditCli, '--snapshot', splitDir, '--require-complete', '--json'], { encoding: 'utf8' }),
    );
    assert.equal(okOut.findings.length, 0, `Expected 0 findings, got: ${JSON.stringify(okOut.findings)}`);
    assert.equal(okOut.legacyQa, 0);

    // 15b. Mismatched qa-cache.json generation MUST fail with exit 1 & QA_CACHE finding
    fs.writeFileSync(
      path.join(splitDir, 'qa-cache.json'),
      JSON.stringify({
        version: 1,
        generation: 'gen-stale-999',
        entries: {
          [jobBase.id]: {
            jobUpdatedAt: jobBase.updatedAt,
            petRevision: qaObj.petRevision,
            qa: qaObj,
          },
        },
      }),
    );
    let staleCode = 0;
    let staleOut = '';
    try {
      execFileSync(process.execPath, [auditCli, '--snapshot', splitDir, '--require-complete', '--json'], { encoding: 'utf8', stdio: 'pipe' });
    } catch (err) {
      staleCode = err.status;
      staleOut = err.stdout;
    }
    assert.equal(staleCode, 1, 'Stale qa-cache generation must exit 1');
    const staleParsed = JSON.parse(staleOut);
    assert.ok(staleParsed.findings.some((f) => f.code === 'QA_CACHE'));

    // 15c. Legacy inline qa without qa-cache.json remains backward compatible (exit 0)
    const legacyDir = path.join(tmp, 'legacy-inline');
    fs.mkdirSync(path.join(legacyDir, 'species'), { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'species', 'species.json'), JSON.stringify({ version: 1, species: [speciesRow] }));
    fs.writeFileSync(
      path.join(legacyDir, 'jobs.json'),
      JSON.stringify({ version: 2, jobs: [{ ...jobBase, qa: qaObj }] }),
    );
    const legacyOut = JSON.parse(
      execFileSync(process.execPath, [auditCli, '--snapshot', legacyDir, '--require-complete', '--json'], { encoding: 'utf8' }),
    );
    assert.equal(legacyOut.findings.length, 0);
    assert.equal(legacyOut.legacyQa, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await runTest('16. resolveWorkbenchDataDir 3-level priority & import-workbench.mjs external dir coordination with studio-lock.mjs', async () => {
  const tmp = makeTempDir('ext-studio');
  const prevStudioEnv = process.env.FLORA_STUDIO_DATA_DIR;
  const prevWorkbenchEnv = process.env.FLORA_WORKBENCH_DATA_DIR;
  let extApp = null;
  try {
    const fakeHome = path.join(tmp, 'home');
    const fakeRepo = path.join(tmp, 'repo');
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(fakeRepo, { recursive: true });

    const darwinExt = safeRealpath(path.join(fakeHome, 'Library', 'Application Support', 'Flora-Studio', 'data'));
    const linuxExt = safeRealpath(path.join(fakeHome, '.flora-studio', 'data'));
    const legacyDir = safeRealpath(path.join(fakeRepo, 'workbench', 'data'));

    assert.equal(resolveExternalStudioDataDir({ homeDir: fakeHome, platform: 'darwin' }), path.join(fakeHome, 'Library', 'Application Support', 'Flora-Studio', 'data'));
    assert.equal(resolveExternalStudioDataDir({ homeDir: fakeHome, platform: 'linux' }), path.join(fakeHome, '.flora-studio', 'data'));

    // Fresh environment -> external default dir
    assert.equal(
      resolveWorkbenchDataDir({ HOME: fakeHome, FLORA_REPO_ROOT: fakeRepo }, { platform: 'darwin' }),
      darwinExt,
    );
    assert.equal(
      resolveWorkbenchDataDir({ HOME: fakeHome, FLORA_REPO_ROOT: fakeRepo }, { platform: 'linux' }),
      linuxExt,
    );

    // Legacy fallback when external does not exist
    fs.mkdirSync(legacyDir, { recursive: true });
    assert.equal(
      resolveWorkbenchDataDir({ HOME: fakeHome, FLORA_REPO_ROOT: fakeRepo }, { platform: 'darwin' }),
      legacyDir,
    );

    // External wins over legacy when both exist
    fs.mkdirSync(darwinExt, { recursive: true });
    assert.equal(
      resolveWorkbenchDataDir({ HOME: fakeHome, FLORA_REPO_ROOT: fakeRepo }, { platform: 'darwin' }),
      darwinExt,
    );

    // Env overrides: FLORA_STUDIO_DATA_DIR > FLORA_WORKBENCH_DATA_DIR > external/legacy
    const envWb = safeRealpath(path.join(tmp, 'env-wb'));
    const envStudio = safeRealpath(path.join(tmp, 'env-studio'));
    assert.equal(
      resolveWorkbenchDataDir({ HOME: fakeHome, FLORA_REPO_ROOT: fakeRepo, FLORA_WORKBENCH_DATA_DIR: envWb }, { platform: 'darwin' }),
      envWb,
    );
    assert.equal(
      resolveWorkbenchDataDir(
        { HOME: fakeHome, FLORA_REPO_ROOT: fakeRepo, FLORA_WORKBENCH_DATA_DIR: envWb, FLORA_STUDIO_DATA_DIR: envStudio },
        { platform: 'darwin' },
      ),
      envStudio,
    );

    // Explicit dataDir option beats env vars
    const explicitDir = safeRealpath(path.join(tmp, 'explicit-dir'));
    assert.equal(
      resolveWorkbenchDataDir(
        { HOME: fakeHome, FLORA_REPO_ROOT: fakeRepo, FLORA_STUDIO_DATA_DIR: envStudio },
        { dataDir: explicitDir, platform: 'darwin' },
      ),
      explicitDir,
    );
    assert.equal(resolveDefaultStudioDataDir(explicitDir), explicitDir);

    // End-to-end external directory mode: startStudioServer + studio-lock + import-workbench (no explicit dataDir)
    const liveExtDataDir = path.join(fakeHome, 'Library', 'Application Support', 'Flora-Studio', 'live-ext-test');
    process.env.FLORA_STUDIO_DATA_DIR = liveExtDataDir;
    delete process.env.FLORA_WORKBENCH_DATA_DIR;

    const shopDir = path.join(tmp, 'shop-ext');
    fs.mkdirSync(path.join(shopDir, 'drafts-selected'), { recursive: true });
    fs.mkdirSync(path.join(shopDir, 'generated-2k'), { recursive: true });
    fs.writeFileSync(
      path.join(shopDir, 'shop.json'),
      JSON.stringify({ slug: 'ext-shop', igHandle: '@ext.shop', blogger: 'ext.shop', draftPrefix: 'ext', studioBackdropHex: '#F6F6F8', brandEraseTerms: [], waveDefs: [] }),
    );
    fs.writeFileSync(
      path.join(shopDir, 'drafts-selected', 'ext-001a.json'),
      JSON.stringify({
        draftId: 'ext-001a',
        postIndex: 1,
        postCode: 'EXT1',
        sourcePostCodes: ['EXT1'],
        shortName: '奶油玫瑰外置测试束',
        name: '奶油白玫瑰洋桔梗外置数据目录测试手捧',
        form: 'bouquet',
        materialType: 'fresh',
        plushiePlacement: 'none',
        wrappingPalette: 'cream-white',
        wrappingStyle: 'korean-matte',
        shelfTier: 'primary',
        petSafe: true,
        ingredients: [{ role: 'main', speciesId: 'rose', name: '玫瑰', latin: 'Rosa', isNewSpecies: false }],
        speciesIds: ['rose'],
        missingSpecies: [],
        stemsSummary: '玫瑰',
        recipeSummary: { main: '玫瑰', secondary: '无', foliage: '无' },
        clusterKey: 'bouquet:fresh:rose',
        genSlides: [{ postIndex: 1, postCode: 'EXT1', slide: 1 }],
        refSlides: [1],
      }),
    );
    makeTestPng(path.join(shopDir, 'generated-2k', 'ext-001a.png'), { width: 256, height: 256 });

    extApp = await startStudioServer({
      port: 0,
      distDir: path.join(tmp, 'ext-dist'),
      seed: false,
    });
    const realLiveExt = safeRealpath(liveExtDataDir);
    assert.equal(extApp.dataDir, realLiveExt);

    // Default readStudioLock() & readStudioToken() pick up external dir automatically
    const lock = readStudioLock();
    assert.equal(lock.present, true);
    assert.equal(lock.pidAlive, true);
    assert.equal(lock.port, extApp.port);
    assert.equal(lock.lockPath, path.join(realLiveExt, '.studio.lock'));

    const tok = readStudioToken();
    assert.equal(tok.present, true);
    assert.equal(tok.pidAlive, true);
    assert.ok(tok.token.length >= 16);

    // Live import & idempotent replay via default resolved external dataDir
    const first = await runImportWorkbench({ shopDir, offline: false });
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.importedCount, 1);
    assert.equal(first.replayedCount, 0);

    const replay = await runImportWorkbench({ shopDir, offline: false });
    assert.equal(replay.ok, true, JSON.stringify(replay));
    assert.equal(replay.importedCount, 0);
    assert.equal(replay.replayedCount, 1);
  } finally {
    if (extApp) await extApp.close();
    if (prevStudioEnv === undefined) delete process.env.FLORA_STUDIO_DATA_DIR;
    else process.env.FLORA_STUDIO_DATA_DIR = prevStudioEnv;
    if (prevWorkbenchEnv === undefined) delete process.env.FLORA_WORKBENCH_DATA_DIR;
    else process.env.FLORA_WORKBENCH_DATA_DIR = prevWorkbenchEnv;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await runTest('CloudBase V2 CLI selects one profile only on apply and rejects links or missing files', () => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-v2-profile-'));
  try {
    const local = path.join(repoRoot, '.env.cloudbase.local');
    const named = path.join(repoRoot, 'named');
    const opts = parseSyncCliArgs(['--apply', '--env', 'offline', '--env-file', named, '--expected-epoch', '0']);
    assert.equal(opts.envFilePath, named);
    assert.equal(parseSyncCliArgs(['--dry-run', '--env-file', named]).dryRun, true);
    assert.throws(() => parseSyncCliArgs(['--env-file', '--apply']));
    assert.throws(() => parseSyncCliArgs(['--env-file', named, '--env-file', local]));
    const load = envFilePath => loadRepoDotEnv({ repoRoot, baseEnv: { OVERRIDE: 'base' }, envFilePath });
    assert.throws(() => load(named), /CONFIG_UNVERIFIED/);
    fs.writeFileSync(path.join(repoRoot, '.env'), 'ID=default\nEXTRA=ignored');
    assert.equal(load().ID, 'default');
    fs.writeFileSync(local, 'ID=local\nOVERRIDE=file');
    assert.deepEqual(load(), { ID: 'local', OVERRIDE: 'base' });
    fs.writeFileSync(named, 'ID=named');
    assert.equal(load(opts.envFilePath).ID, 'named');
    fs.symlinkSync(named, named + '.link');
    assert.throws(() => load(named + '.link'), /CONFIG_UNVERIFIED/);
  } finally {
    fs.rmSync(repoRoot, { recursive: true, force: true });
  }
});

await runTest('CloudBase sync bounds upload concurrency and retries only replayable V2 requests', async () => {
  assert.equal(parseSyncCliArgs([]).uploadConcurrency, 2);
  for (const n of [1, 8]) assert.equal(parseSyncCliArgs(['--concurrency', String(n)]).uploadConcurrency, n);
  for (const bad of [[], ['0'], ['9'], ['-1'], ['2.5'], ['3e0'], ['2', '--concurrency', '2']]) {
    assert.throws(() => parseSyncCliArgs(['--concurrency', ...bad]), /INVALID_ARG/);
  }
  const env = 'flora-offline';
  const envVars = {
    FLORA_ENV_ID: env, FLORA_ALLOWED_ENVS: env, FLORA_STAGING_BUCKET: 'staging',
    FLORA_PUBLISH_FUNCTION: 'flora-catalog-publish', CLOUDBASE_APIKEY: crypto.randomUUID(),
    FLORA_PUBLISH_ADMIN_SECRET: crypto.randomUUID(),
  };
  const waits = [];
  const replies = [];
  const calls = [];
  const client = createCloudbaseAdminTransport({ envVars, random: () => 0.5,
    sleep: async ms => waits.push(ms), fetchImpl: async (url, init) => {
      calls.push(init);
      return replies.shift();
    } });
  const bytes = Buffer.from('{}');
  const key = 'objects/' + crypto.createHash('sha256').update(bytes).digest('hex') + '.json';
  replies.push(Response.json({ code: 'STORAGE_SLOW_DOWN' }, { status: 429, headers: { 'Retry-After': '2' } }),
    new Response(null, { status: 503 }), Response.json({ code: 'STORAGE_KEY_ALREADY_EXISTS' }, { status: 409 }));
  assert.equal((await client.uploadStaging(key, bytes)).created, false);
  assert.deepEqual(waits, [2000, 300]);
  assert.equal(client.retryCount, 2);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => c.redirect === 'manual' && c.body === bytes && !new Headers(c.headers).has('x-upsert')));
  for (const action of ['planPart','plan','probe','promote','seal','cleanup']) {
    for (const error of [new DOMException('超时','TimeoutError'), new DOMException('取消','AbortError'),
      Object.assign(new Error(), { code: 'ETIMEDOUT' }), new Response(null, { status: 504 })]) {
      let attempts = 0;
      const timed = createCloudbaseAdminTransport({ envVars, sleep: async () => {}, fetchImpl: async () => {
        attempts++;
        if (error instanceof Response) return error;
        throw error;
      } });
      await assert.rejects(timed.callAdmin('catalog.admin.' + action, { env }), /ADMIN_CALL_FAILED/);
      assert.equal(attempts, 1);
      assert.equal(timed.retryCount, 0);
    }
  }
  const promote = () => client.callAdmin('catalog.admin.promote', { env, offset: 100, limit: 100, expectedEpoch: 0 });
  replies.push(...[502, 503, 429].map(status => new Response(null, { status })), Response.json({ code: 0, data: {} }));
  assert.equal((await promote()).code, 0);
  assert.equal(client.retryCount, 5);
  assert.equal(new Set(calls.slice(3).map(c => c.body)).size, 1);
  for (const status of [400, 401, 403, 404, 409, 302]) {
    const before = calls.length;
    replies.push(new Response(null, { status }));
    await assert.rejects(promote(), /ADMIN_CALL_FAILED/);
    assert.equal(calls.length - before, 1);
  }
  replies.push(new Response(null, { status: 503 }));
  await assert.rejects(client.callAdmin('catalog.admin.seal', { env }), /ADMIN_CALL_FAILED/);
  assert.equal(client.retryCount, 5);
  replies.push(...Array.from({ length: 6 }, () => new Response(null, { status: 429 })));
  await assert.rejects(client.uploadStaging(key, bytes), err => err.message === '[STAGING_UPLOAD_FAILED]');
  assert.equal(client.retryCount, 10);
  assert.equal(replies.length, 0);
});

await runTest('同一分片的网络错误、网关错误与云函数不可用共用三次退避额度', async () => {
  const env = 'flora-offline';
  const envVars = {
    FLORA_ENV_ID: env, FLORA_ALLOWED_ENVS: env, FLORA_STAGING_BUCKET: 'staging',
    FLORA_PUBLISH_FUNCTION: 'flora-catalog-publish', CLOUDBASE_APIKEY: crypto.randomUUID(),
    FLORA_PUBLISH_ADMIN_SECRET: crypto.randomUUID(),
  };
  const objectList = ['{}', '[]'].map(text => {
    const sha256 = crypto.createHash('sha256').update(text).digest('hex');
    return { key: 'objects/' + sha256 + '.json', bytes: 2, sha256, contentType: 'application/json' };
  });
  const version = objectList[0].sha256;
  const members = { species: [], bouquets: [] };
  const meta = { version, manifestKey: objectList[0].key, firstKey: objectList[1].key,
    minSchema: 1, petDigest: version, approvalDigest: version, speciesN: 0, bouquetN: 0 };
  const { planDigest } = freezePlan(meta, objectList, members);
  const bundle = { ...meta, members, objectList };
  for (const timeout of [false, true]) {
    const bodies = [];
    const waits = [];
    const adminTransport = createCloudbaseAdminTransport({ envVars, fetchImpl: async (_, init) => {
      const { op } = JSON.parse(init.body);
      if (op === 'catalog.admin.plan') return Response.json({ code: 0, data: {
        version, planDigest, totalObjects: 2, epoch: 0, noOp: false, promoteOffset: 0,
      } });
      bodies.push(init.body);
      if (timeout) throw new DOMException('超时', 'TimeoutError');
      if (bodies.length === 1) throw Object.assign(new Error(), { code: 'ECONNRESET' });
      if (bodies.length === 2) return Response.json({ code: 50301 });
      return new Response(null, { status: 502 });
    } });
    await assert.rejects(publishBundle({ ok: true, bundle }, {
      apply: true, env, expectedEpoch: 0, adminTransport, allowedEnvs: [env], sleep: async ms => waits.push(ms),
    }), /ADMIN_CALL_FAILED/);
    assert.equal(bodies.length, timeout ? 1 : 4);
    assert.equal(new Set(bodies).size, 1);
    assert.deepEqual(waits.map(ms => Math.floor(ms / 1000)), timeout ? [] : [2,5,10]);
  }
});

await runTest('CloudBase V2 transport pins both hosts, rejects redirects, skips only storage duplicates and redacts failures', async () => {
  const env = 'flora-offline';
  const envVars = {
    FLORA_ENV_ID: env, FLORA_ALLOWED_ENVS: env, FLORA_STAGING_BUCKET: 'staging',
    FLORA_PUBLISH_FUNCTION: 'flora-catalog-publish', CLOUDBASE_APIKEY: crypto.randomUUID(),
    FLORA_PUBLISH_ADMIN_SECRET: crypto.randomUUID(),
  };
  const calls = [];
  const replies = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init });
    const response = replies.shift();
    if (!response) throw new Error(envVars.CLOUDBASE_APIKEY);
    return response;
  };
  const client = createCloudbaseAdminTransport({ envVars, fetchImpl, sleep: async () => {} });
  const bytes = Buffer.from('{"flora":1}');
  const key = `objects/${crypto.createHash('sha256').update(bytes).digest('hex')}.json`;
  const upload = () => client.uploadStaging(key, bytes, { uploadUrl: 'https://evil.invalid/file' });
  const invoke = () => client.callAdmin('catalog.admin.status', { env });
  for (const patch of [{ FLORA_PUBLISH_ADMIN_SECRET: '' }, { FLORA_PUBLISH_ADMIN_SECRET: 'x'.repeat(31) },
    { FLORA_ALLOWED_ENVS: '' }, { FLORA_ENV_ID: 'evil.example' }, { FLORA_STAGING_BUCKET: 'public' },
    { FLORA_PUBLISH_FUNCTION: '../other' }]) {
    assert.throws(() => createCloudbaseAdminTransport({ envVars: { ...envVars, ...patch }, fetchImpl }));
  }
  await assert.rejects(client.callAdmin('catalog.admin.plan', { env: 'other' }));
  await assert.rejects(client.uploadStaging(key, Buffer.from('wrong')));
  assert.equal(calls.length, 0);
  replies.push(Response.json({ code: 0, data: { head: {} } }), new Response(null),
    Response.json({ code: 'STORAGE_KEY_ALREADY_EXISTS' }, { status: 409 }),
    Response.json({ code: 'UNKNOWN' }, { status: 409 }));
  assert.equal((await invoke()).code, 0);
  assert.equal((await upload()).created, true);
  assert.equal((await upload()).created, false);
  await assert.rejects(upload(), /STAGING_UPLOAD_FAILED/);
  const base = `https://${env}.api.tcloudbasegateway.com/v1`;
  assert.equal(calls[0].url, base + '/functions/flora-catalog-publish');
  assert.equal(calls[0].headers['X-Flora-Admin-Secret'], envVars.FLORA_PUBLISH_ADMIN_SECRET);
  assert.deepEqual(JSON.parse(calls[0].body), { apiVersion: 1, op: 'catalog.admin.status', input: { env } });
  assert.equal(calls[1].url, base + '/storages/object/staging/' + key);
  assert.equal(calls[1].headers['X-Flora-Admin-Secret'], undefined);
  assert.equal(calls[1].headers['Content-Type'], 'application/json');
  assert.equal(calls[1].headers['Cache-Control'], 'no-store');
  for (const status of [301, 302, 307, 308, 401, 500]) {
    replies.push(new Response(null, { status }), new Response(null, { status }));
    await assert.rejects(invoke(), /ADMIN_CALL_FAILED/);
    await assert.rejects(upload(), /STAGING_UPLOAD_FAILED/);
  }
  await assert.rejects(invoke(), e => e.message === '[ADMIN_CALL_FAILED]');
  await assert.rejects(upload(), e => e.message === '[STAGING_UPLOAD_FAILED]');
  for (const call of calls) {
    assert.equal(call.method, 'POST');
    assert.equal(call.redirect, 'manual');
    assert.equal(call.headers.Authorization, 'Bearer ' + envVars.CLOUDBASE_APIKEY);
    assert.equal(new Headers(call.headers).has('x-upsert'), false);
  }
  for (const secret of [envVars.CLOUDBASE_APIKEY, envVars.FLORA_PUBLISH_ADMIN_SECRET]) {
    assert.ok(!JSON.stringify(client.config).includes(secret));
  }
});

await runTest('首发签核兼容：旧摘要、排期免审与媒体绑定', () => {
  const job = {
    id: 'compat-rose', sourceNote: '归档来源', referenceImages: ['source/test.jpg'],
    media: { cover: 'media/cover/cover.jpg', coverThumb: 'media/cover/cover-600.jpg', species: {}, catalogSpecies: { rose: 'media/catalog/rose.jpg' } },
    ingredients: [{ speciesId: 'rose', role: 'main' }],
    bouquet: {
      id: 'compat-rose', shortName: '晴日', name: '晴日玫瑰', form: 'mini-bouquet',
      coverImageKey: 'media/cover/cover.jpg', clusterKey: 'mini-bouquet::rose', aiReason: '内部选材记录',
      speciesIds: ['rose'], petSafe: true, materialType: 'fresh', wrappingStyle: 'korean-matte',
      orb: ['#EEEEEE'], stems: [{ speciesId: 'rose', role: 'main', isMain: true }],
    },
  };
  const cover = 'b'.repeat(64);
  const fp = computeBouquetApprovalFingerprint(job, cover);
  // 由 33b9bab 的原始算法对上述独立样本计算，不能用当前实现生成期望值。
  assert.equal(fp.contentSha256, '862ef4b97fa15f19cfca3d67311afa33fe21d550f043ed3773542e77f83aa7ee');
  for (const schedule of [
    { editorialBoost: 0 }, { editorialBoost: 1 },
    { editorialBoost: 2, editorialStartDate: '2027-01-01', editorialEndDate: '2027-03-01' },
  ]) {
    assert.deepEqual(computeBouquetApprovalFingerprint({ ...job, bouquet: { ...job.bouquet, ...schedule } }, cover), fp);
  }
  for (const media of [
    { cover: 'media/cover/other.jpg' }, { coverThumb: 'media/cover/other-thumb.jpg' },
    { catalogSpecies: { rose: 'media/catalog/other.jpg' } },
  ]) {
    assert.notEqual(computeBouquetApprovalFingerprint({ ...job, media: { ...job.media, ...media } }, cover).contentSha256,
      fp.contentSha256);
  }
});

await runTest('shopBucket: 明确归属、来源回退、稳定短码与零明文泄露', () => {
  const id = 'example.studio';
  const expected = 's' + crypto.createHash('sha256').update('flora-shop-bucket-v1:' + id).digest('hex').slice(0, 5);
  for (const source of [
    { sourceMeta: { shopId: id }, sourceNote: 'Ins @other' },
    { sourceMeta: { handle: '@' + id } },
    { sourceNote: 'Ins @' + id + ' · archive' },
    { sourceFiles: [{ name: '@' + id + '.jpg' }] },
    { sourceFiles: [{ path: 'shops/' + id + '/originals/reference.png' }] },
    { sourceFiles: [{ shopId: id }] },
  ]) {
    const shopBucket = shopBucketForJob(source);
    assert.equal(shopBucket, expected);
    assert.match(shopBucket, /^s[a-f0-9]{5}$/);
    assert.deepEqual(deepZeroLeakScan({ shopBucket }, { privateTexts: [id] }), []);
  }
  assert.equal(shopBucketForJob({ sourceFiles: [{ name: 'cover.jpg' }] }), undefined);
});

await runTest('Studio 旧形态只读投影不落盘、不改审批，保存其他任务不触发全库迁移', () => {
  const dir = makeTempDir('legacy-form-view');
  try {
    const file = path.join(dir, 'jobs.json');
    const jobs = ['bouquet', 'box', 'bucket', 'basket', 'mini', 'table', 'bag', 'cake', 'lace-bouquet', 'box-bucket'].map(form => ({
      id: form, userPrompt: '', updatedAt: '2026-12-01', status: 'published',
      approvals: [{ approvedBy: 'test' }],
      bouquet: { form, dailyLight: false, wrappingStyle: 'faux-fur', clusterKey: form + '::rose' },
      ingredients: [{ role: 'main', speciesId: 'rose' }],
    }));
    fs.writeFileSync(file, JSON.stringify({ version: 2, generation: 'before', jobs }));
    const before = sha256File(file);
    const store = createStore({ dataDir: dir, env: { FLORA_SKIP_FLORA_BASE: '1' } }).init();
    assert.equal(sha256File(file), before);
    assert.deepEqual(store.listJobs().map(j => j.bouquet.form), [
      'creative-bouquet', 'gift-box', 'hug-bucket', 'hand-basket', 'mini-bouquet',
      'table-vase', 'mini-bouquet', 'gift-box', 'korean-bouquet', 'gift-box',
    ]);
    assert.equal(store.getJob('bouquet').bouquet.clusterKey, 'creative-bouquet::rose');
    store.createJob({ id: 'new', bouquet: { form: 'hand-basket' } });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).jobs.slice(0, jobs.length), jobs);
    const tagged = updateJobEditorial(store, 'bouquet', { editorialBoost: 2 });
    assert.equal(tagged.qaStale, true);
    store.flush();
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).jobs[0].bouquet,
      { ...jobs[0].bouquet, editorialBoost: 2 });
    const cache = JSON.parse(fs.readFileSync(store.qaCacheFile, 'utf8'));
    cache.rulesDigest = 'expired-rules';
    cache.entries.bouquet = { jobUpdatedAt: tagged.updatedAt, qa: { summary: { canApprove: true } } };
    fs.writeFileSync(store.qaCacheFile, JSON.stringify(cache));
    assert.equal(updateJobEditorial(store, 'bouquet', { editorialBoost: 0 }).qaStale, true);
    const stale = JSON.parse(fs.readFileSync(store.qaCacheFile, 'utf8'));
    assert.equal(stale.rulesDigest, cache.rulesDigest);
    assert.deepEqual(stale.entries, cache.entries);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await runTest('normalizeBouquetForm: 双端映射、旧查询、规格去重与养宠轻筛', async () => {
  const { outputFiles } = buildSync({
    stdin: {
      contents: `
        export * from './services/bouquet';
        export { queryCollectionBouquets } from './pkg-tiaohua/services/collection';
        export { FORM_LABEL_MAP } from './config/catalog-constants';
        export { MOCK_BOUQUETS } from './mock/bouquets';
      `,
      resolveDir: path.resolve(THIS_DIR, '../../../miniprogram'),
    },
    bundle: true, write: false, format: 'esm',
  });
  const mini = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
  assert.deepEqual(mini.FORM_LABEL_MAP, FORM_LABEL_MAP);
  assert.deepEqual(new Set(mini.MOCK_BOUQUETS.map(b => b.form)), new Set(BOUQUET_FORMS));
  const cases = [
    ['bouquet', 'korean-matte', 0], ['bouquet', 'organza-lace', 0], ['bouquet', 'french-minimal', 2],
    ['bag', '', 1], ['mini', '', 1], ['bucket', '', 3], ['box', '', 4], ['cake', '', 4],
    ['lace-bouquet', '', 0], ['box-bucket', 'hatbox-bucket', 4],
    ['bouquet', 'blindbox-wing', 7], ['bouquet', 'acrylic-case', 7], ['bouquet', 'christmas-knit', 7],
    ['table', '', 5], ['basket', '', 6], ['bouquet', 'faux-fur', 7], ['bouquet', undefined, 7],
  ];
  const old = cases.map(([form, wrappingStyle, index], i) => {
    const canonical = BOUQUET_FORMS[index];
    for (const normalize of [normalizeBouquetForm, mini.normalizeBouquetForm]) {
      assert.equal(normalize(form, wrappingStyle), canonical);
      assert.equal(normalize(canonical, 'organza-lace'), canonical);
    }
    return { ...mini.MOCK_BOUQUETS[0], id: String(i), form, wrappingStyle, clusterKey: form + '::rose', petSafe: i < 2 };
  });
  const next = old.map(b => mini.toBouquetSummary(b));
  assert.ok(next.every(b => b.clusterKey === b.form + '::rose'));
  for (const form of [...BOUQUET_FORMS, 'bouquet', 'mini', 'box', 'bucket', 'table', 'basket', 'bag', 'cake', 'lace-bouquet', 'box-bucket']) {
    const ids = items => queryAndRankBouquets(items, { form }).map(b => b.id);
    assert.ok(ids(old).length);
    assert.deepEqual(ids(old), ids(next));
  }
  for (const keyword of ['抱抱桶', '手捧花', '桌花', '花篮', '花盒', '迷你束']) {
    assert.ok(queryAndRankBouquets(old, { keyword }).length > 0);
  }
  const page = mini.queryCollectionBouquets(old, [], { channel: 'pet', limit: 1 });
  assert.deepEqual(page.subTabs.map(tab => tab.key), ['all', 'bouquet-group']);
  assert.equal(page.totalMatched, 2);
  assert.equal(mini.formatBouquetFormSpec('bucket', '', '抱抱桶 · 抱抱桶 · 中号'), '抱抱桶 · 中号');
  assert.equal(mini.formatBouquetFormSpec('box-bucket', '', '精致花盒 · 花盒 · 中号'), '礼盒花盒 · 中号');
  assert.equal(mini.formatBouquetFormSpec('bouquet', 'korean-matte', '手捧花 · 中大号 · 约 42×50cm'),
    '标准花束 · 中大号 · 约 42×50cm');
  assert.equal(mini.formatBouquetFormSpec('table', '', '瓶插桌花 · 桌面花艺 · 约 30×44cm'),
    '瓶插桌花 · 约 30×44cm');
});

await runTest('reconcile-species-flags: dry-run, live lock guard, SHA-256 backup, apply & safety isolation', async () => {
  const dir = makeTempDir('reconcile-vocab');
  try {
    const anthuriumPet = findPetRecord('anthurium-pink', '粉色安祖花（粉掌）', 'Anthurium andraeanum', PET_SAFETY_DB);
    const rosePet = findPetRecord('rose', '', '', PET_SAFETY_DB);
    const nerinePet = findPetRecord('nerine-pink', '粉色尼润百合（钻石百合）', 'Nerine bowdenii', PET_SAFETY_DB);
    assert.ok(anthuriumPet && rosePet && nerinePet);

    const publishedAnthurium = {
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
      buyingTips: ['选佛焰苞饱满有光泽的切花。'],
      rescueTips: ['底部斜剪 2cm 换清水。'],
      vaseStyling: '插素色瓷瓶即可。',
      meaning: '粉润如瓷的心形佛焰苞挺括亮泽。',
      meaningShort: '温柔笃定',
      story: '粉色安祖花自带温润瓷感与干净轮廓，为花束托起画廊感。',
      giftFor: ['乔迁新居', '极简审美'],
      careSteps: [
        '拆束后 45° 斜剪花梗 2cm 放入中低水位清水。',
        '每 2–3 天换水并复剪 1cm 保持切口新鲜。',
        '放置明亮散射光处，避开空调直吹与宠物接触。',
      ],
      alternatives: [{ name: '白掌安祖花', hex: '#F4F3EF' }],
      relatedBouquetIds: [],
      status: 'published',
      media: { specimen: 'images/specimen.jpg' },
    };
    const publishedRose = {
      ...publishedAnthurium,
      id: 'rose',
      name: '荔枝玫瑰',
      latin: "Rosa 'Pink O'Hara'",
      imageKey: 'tiaohua/species-rose.jpg',
      petSafe: rosePet.petSafe,
      petLabel: rosePet.petLabel,
      status: 'published',
    };
    const draftNerine = {
      ...publishedAnthurium,
      id: 'nerine-pink',
      name: '粉色尼润百合（钻石百合）',
      latin: 'Nerine bowdenii',
      imageKey: 'tiaohua/species-nerine-pink.jpg',
      petSafe: nerinePet.petSafe,
      petLabel: nerinePet.petLabel,
      status: 'draft',
    };

    fs.mkdirSync(path.join(dir, 'species'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'species', 'species.json'),
      JSON.stringify({ version: 1, updatedAt: '2026-12-27T00:00:00.000Z', species: [publishedRose, publishedAnthurium, draftNerine] }, null, 2) + '\n',
      'utf8',
    );

    const makeStudioSubjectJpg = (filePath, width, height, bg, center = [210, 90, 130]) => {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      execFileSync(
        'python3',
        [
          '-c',
          `
import json, sys
from PIL import Image, ImageDraw
cfg = json.loads(sys.argv[1])
im = Image.new("RGB", (cfg["w"], cfg["h"]), tuple(cfg["bg"]))
d = ImageDraw.Draw(im)
w, h = cfg["w"], cfg["h"]
d.ellipse([w*0.25, h*0.25, w*0.75, h*0.75], fill=tuple(cfg["center"]))
im.save(cfg["path"], "JPEG", quality=92)
`,
          JSON.stringify({ path: filePath, w: width, h: height, bg, center }),
        ],
        { encoding: 'utf8' },
      );
    };

    const makeStudioCover = (jobId) => {
      const jobDir = path.join(dir, 'jobs', jobId);
      makeStudioSubjectJpg(path.join(jobDir, 'media', 'cover', 'cover.jpg'), 1200, 1200, [246, 246, 248]);
      makeStudioSubjectJpg(path.join(jobDir, 'media', 'cover', 'cover-600.jpg'), 600, 600, [246, 246, 248]);
      return jobDir;
    };

    // Job 1: 命中待清洗（anthurium-pink 已发布但残留 isNewSpecies: true 与 job.newSpecies）
    const job1Id = 'job-stale-hit';
    const job1Dir = makeStudioCover(job1Id);
    const job1Ingredients = [
      { role: 'main', speciesId: 'anthurium-pink', name: '粉色安祖花（粉掌）', latin: 'Anthurium andraeanum', isNewSpecies: true, imagePath: 'media/species/anthurium-pink.jpg' },
      { role: 'secondary', speciesId: 'rose', name: '荔枝玫瑰', latin: "Rosa 'Pink O'Hara'", isNewSpecies: false, imagePath: 'media/catalog/rose.jpg' },
    ];
    const job1Derived = deriveBouquetFields(job1Ingredients, {
      catalog: [publishedRose, publishedAnthurium],
      newSpecies: [publishedAnthurium],
      petSafetyDb: PET_SAFETY_DB,
      relatedBouquetIds: [job1Id],
    });
    const job1 = {
      id: job1Id,
      status: 'ready_for_review',
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T01:00:00.000Z',
      sourceNote: '测试来源备注（本地隔离测试）',
      copyrightNote: '仅用于离线测试',
      sourceMeta: { shopId: 'shefloral_sg' },
      materialType: 'fresh',
      media: { cover: 'media/cover/cover.jpg', coverThumb: 'media/cover/cover-600.jpg', species: {}, catalogSpecies: {} },
      ingredients: job1Ingredients,
      newSpecies: [{ ...publishedAnthurium, status: undefined, media: undefined }],
      approvals: [{ approvedBy: 'audit-preserve', approvedAt: '2026-12-20T01:00:00.000Z' }],
      bouquet: {
        id: job1Id,
        shortName: '粉掌玫瑰清洗束',
        name: '粉掌玫瑰清洗束 · 隔离测试',
        form: 'creative-bouquet',
        subFilters: ['gentle'],
        orb: ['#F2B5C4', '#FCEAF0', '#5E8A58'],
        toneLabel: '柔粉极简',
        badgeText: '精选',
        badgeTone: 'blush',
        sizeSpec: '中号 · 约 30×38cm',
        vaseLife: '瓶插花期 7–10 天',
        dailyLight: false,
        petSafe: false,
        defaultGreeting: '愿温柔的粉掌陪你度过好天气。',
        aiReason: '粉色安祖花配荔枝玫瑰层次柔和。',
        coverImageKey: 'media/cover/cover.jpg',
        materialType: 'fresh',
        ...job1Derived,
      },
    };

    // Job 2: 引用 draft 未发布单花 nerine-pink（严禁被误清）
    const job2Id = 'job-draft-untouched';
    const job2Dir = makeStudioCover(job2Id);
    makeStudioSubjectJpg(path.join(job2Dir, 'media', 'species', 'nerine-pink.jpg'), 960, 960, [255, 255, 255]);
    const job2Ingredients = [
      { role: 'main', speciesId: 'nerine-pink', name: '粉色尼润百合（钻石百合）', latin: 'Nerine bowdenii', isNewSpecies: true, imagePath: 'media/species/nerine-pink.jpg' },
    ];
    const job2NewSp = {
      ...draftNerine,
      imageKey: 'media/species/nerine-pink.jpg',
      reviewStatus: 'confirmed',
      needsReview: false,
    };
    const job2Derived = deriveBouquetFields(job2Ingredients, {
      catalog: [publishedRose, publishedAnthurium],
      newSpecies: [job2NewSp],
      petSafetyDb: PET_SAFETY_DB,
      relatedBouquetIds: [job2Id],
    });
    const job2 = {
      ...structuredClone(job1),
      id: job2Id,
      sourceMeta: { shopId: 'draft_shop' },
      media: { cover: 'media/cover/cover.jpg', coverThumb: 'media/cover/cover-600.jpg', species: { 'nerine-pink': 'media/species/nerine-pink.jpg' }, catalogSpecies: {} },
      ingredients: job2Ingredients,
      newSpecies: [job2NewSp],
      bouquet: { ...structuredClone(job1.bouquet), id: job2Id, shortName: '未发布单花束', ...job2Derived },
    };

    // Job 3: artificial 仿真花束（严禁被触碰）
    const job3Id = 'job-artificial-untouched';
    makeStudioCover(job3Id);
    const job3 = {
      id: job3Id,
      status: 'ready_for_review',
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T01:00:00.000Z',
      sourceNote: '测试仿真来源备注',
      copyrightNote: '仅用于离线测试',
      materialType: 'artificial',
      media: { cover: 'media/cover/cover.jpg', coverThumb: 'media/cover/cover-600.jpg', species: {}, catalogSpecies: {} },
      ingredients: [{ role: 'main', name: '仿真粉掌', isNewSpecies: true, speciesId: 'anthurium-pink' }],
      newSpecies: [{ id: 'anthurium-pink', name: '仿真粉掌' }],
      bouquet: {
        id: job3Id,
        shortName: '仿真工艺测试束',
        name: '仿真工艺测试束',
        form: 'bouquet',
        materialType: 'artificial',
        speciesIds: [],
        stems: [],
        petSafe: false,
      },
    };

    const initialGen = 'g-initial-test-1';
    const jobsPath = path.join(dir, 'jobs.json');
    const qaCachePath = path.join(dir, 'qa-cache.json');
    fs.writeFileSync(
      jobsPath,
      JSON.stringify({ version: 2, generation: initialGen, updatedAt: '2026-12-20T01:00:00.000Z', jobs: [job1, job2, job3] }) + '\n',
      'utf8',
    );
    const oldQa1 = runAutoQA(job1, { jobDir: job1Dir, catalog: [publishedRose], petSafetyDb: PET_SAFETY_DB });
    const oldQa2 = runAutoQA(job2, { jobDir: job2Dir, catalog: [publishedRose, publishedAnthurium], petSafetyDb: PET_SAFETY_DB });
    fs.writeFileSync(
      qaCachePath,
      JSON.stringify({
        version: QA_CACHE_VERSION,
        generation: initialGen,
        rulesDigest: QA_RULES_DIGEST,
        petDbDigest: PET_DB_DIGEST,
        updatedAt: '2026-12-20T01:00:00.000Z',
        entries: {
          [job1Id]: { jobUpdatedAt: job1.updatedAt, petRevision: oldQa1.petRevision, rulesDigest: QA_RULES_DIGEST, petDbDigest: PET_DB_DIGEST, qaDigest: oldQa1.qaDigest, qa: oldQa1 },
          [job2Id]: { jobUpdatedAt: job2.updatedAt, petRevision: oldQa2.petRevision, rulesDigest: QA_RULES_DIGEST, petDbDigest: PET_DB_DIGEST, qaDigest: oldQa2.qaDigest, qa: oldQa2 },
        },
      }) + '\n',
      'utf8',
    );

    const jobsShaBefore = sha256File(jobsPath);
    const qaShaBefore = sha256File(qaCachePath);

    // 1. --dry-run 严格零写盘
    const dryReport = reconcileSpeciesFlags({ dataDir: dir, apply: false });
    assert.equal(dryReport.ok, true);
    assert.equal(dryReport.written, false);
    assert.equal(dryReport.stats.affectedJobsCount, 1);
    assert.deepEqual(dryReport.affectedJobIds, [job1Id]);
    assert.equal(dryReport.stats.clearedIngredientFlags, 1);
    assert.equal(dryReport.stats.removedNewSpeciesEntries, 1);
    assert.equal(dryReport.stats.skippedArtificialJobs, 1);
    assert.equal(dryReport.stats.blockedCount, 0);
    assert.equal(dryReport.stats.warnedCount, 0);
    assert.equal(sha256File(jobsPath), jobsShaBefore, '--dry-run 不得修改 jobs.json');
    assert.equal(sha256File(qaCachePath), qaShaBefore, '--dry-run 不得修改 qa-cache.json');
    assert.equal(fs.existsSync(path.join(dir, '_backups')), false, '--dry-run 不得创建备份目录');

    // 2. 存活 .studio.lock 必须立即拒写
    const liveLock = acquireStudioLock(dir, { owner: 'mock-studio-4321', port: 4321 });
    try {
      assert.throws(
        () => assertNoActiveStudioLock(dir),
        (err) => err && err.code === 'STUDIO_LOCK_ACTIVE',
        '存活 .studio.lock 必须抛出 STUDIO_LOCK_ACTIVE',
      );
      assert.throws(
        () => reconcileSpeciesFlags({ dataDir: dir, apply: true }),
        (err) => err && err.code === 'STUDIO_LOCK_ACTIVE',
        '存在存活 .studio.lock 时 --apply 必须立即拒绝',
      );
      assert.equal(sha256File(jobsPath), jobsShaBefore, '锁阻断后 jobs.json 零改动');
      assert.equal(sha256File(qaCachePath), qaShaBefore, '锁阻断后 qa-cache.json 零改动');
    } finally {
      liveLock.release();
    }

    // 3. 无锁时执行 --apply：SHA-256 备份 + 精确清洗 + 原子更新 qa-cache
    const applyReport = reconcileSpeciesFlags({ dataDir: dir, apply: true });
    assert.equal(applyReport.ok, true);
    assert.equal(applyReport.written, true);
    assert.ok(applyReport.backup && fs.existsSync(applyReport.backup.backupDir), '必须生成 SHA-256 备份目录');
    assert.match(path.basename(applyReport.backup.backupDir), /^\d{8}-pre-vocab-reconcile$/);
    assert.equal(sha256File(path.join(applyReport.backup.backupDir, 'jobs.json')), jobsShaBefore);
    assert.equal(sha256File(path.join(applyReport.backup.backupDir, 'qa-cache.json')), qaShaBefore);
    assert.equal(applyReport.backup.files['jobs.json'].sha256, jobsShaBefore);
    assert.equal(applyReport.backup.files['qa-cache.json'].sha256, qaShaBefore);
    assert.equal(fs.existsSync(path.join(dir, '.studio.lock')), false, '--apply 结束后必须释放自有锁');

    // 4. 校验回写结果：仅清洗 job1，绝不触碰其他字段、draft 单花或 artificial 花束
    const afterJobsDoc = JSON.parse(fs.readFileSync(jobsPath, 'utf8'));
    const afterQaDoc = JSON.parse(fs.readFileSync(qaCachePath, 'utf8'));
    assert.equal(afterJobsDoc.generation, afterQaDoc.generation, 'jobs.json 与 qa-cache.json generation 必须同代同步');
    const afterJob1 = afterJobsDoc.jobs.find((j) => j.id === job1Id);
    const afterJob2 = afterJobsDoc.jobs.find((j) => j.id === job2Id);
    const afterJob3 = afterJobsDoc.jobs.find((j) => j.id === job3Id);

    assert.equal(afterJob1.ingredients[0].isNewSpecies, false, '已发布单花 isNewSpecies 必须清为 false');
    assert.deepEqual(afterJob1.newSpecies, [], '已发布单花必须从 job.newSpecies 移除');
    assert.equal(afterJob1.status, job1.status, '不得修改 status');
    assert.deepEqual(afterJob1.approvals, job1.approvals, '不得修改 approvals');
    assert.deepEqual(afterJob1.media, job1.media, '不得修改 media');
    assert.equal(afterJob1.bouquet.petSafe, job1.bouquet.petSafe, '不得修改 petSafe');
    assert.equal(afterJob1.updatedAt, job1.updatedAt, '不得擅改 updatedAt');

    assert.deepEqual(afterJob2, job2, '未发布 draft 单花任务严禁被误清');
    assert.deepEqual(afterJob3, job3, 'artificial 仿真花束严禁被任何字段触碰');
    assert.equal(reconcileJobSpeciesFlags(job3, new Set(['anthurium-pink'])).changed, false);

    const qaEntry1 = afterQaDoc.entries[job1Id];
    assert.ok(qaEntry1 && qaEntry1.qa, '受影响任务的 qa-cache 条目必须存在');
    assert.equal(qaEntry1.qa.summary.blocked, 0);
    assert.equal(qaEntry1.qa.summary.warned, 0);
    assert.equal(recomputeCanonicalQaDigest(qaEntry1.qa), qaEntry1.qaDigest, '7 字段规范 qaDigest 必须一致');
    assert.equal(qaEntry1.qa.qaDigest, qaEntry1.qaDigest);

    // 5. 幂等二次 --dry-run 命中为 0
    const secondDry = reconcileSpeciesFlags({ dataDir: dir, apply: false });
    assert.equal(secondDry.ok, true);
    assert.equal(secondDry.stats.affectedJobsCount, 0);
    assert.equal(secondDry.stats.blockedCount, 0);
    assert.equal(secondDry.stats.warnedCount, 0);

    // 复用已通过完整预审的临时花束和封面，构造旧版已签核快照。
    await runTest('migrate-forms-v2: 验签、隔离、锁、备份、原子回滚与幂等复跑', () => {
      const published = structuredClone(afterJob1);
      published.status = 'published';
      published.bouquet.form = 'bouquet';
      const cover = sha256File(path.join(job1Dir, 'media/cover/cover.jpg'));
      published.approvals[0] = {
        ...published.approvals[0], qaDigest: qaEntry1.qaDigest, petDbDigest: PET_DB_DIGEST,
        ...computeBouquetApprovalFingerprint(published, cover),
      };
      const craft = { ...job3, ingredients: [], newSpecies: [], approvals: [] };
      const ledgerPath = path.join(dir, 'import-ledger.json');
      fs.writeFileSync(ledgerPath, JSON.stringify({ generation: afterJobsDoc.generation, entries: {} }));
      const write = () => fs.writeFileSync(jobsPath, JSON.stringify({ ...afterJobsDoc, jobs: [published, craft] }));
      const expected = { total: 2, artificial: 1, published: [0,0,0,0,0,0,0,1], pet: Array(8).fill(0) };
      const run = apply => migrateFormsV2({ dataDir: dir, expected, apply });
      craft.approvals.push({ approvedBy: 'invalid' });
      write();
      assert.throws(() => run(true), /仿真隔离/);
      craft.approvals.pop();
      const approved = published.approvals.pop();
      write();
      assert.throws(() => run(true), /签核/);
      published.approvals.push(approved);
      write();
      const files = [jobsPath, qaCachePath, ledgerPath];
      const before = files.map(sha256File);
      const lock = acquireStudioLock(dir, { owner: 'test' });
      try {
        assert.equal(run(false).changed, 2);
        assert.throws(() => run(true), /锁|lock/);
      } finally { lock.release(); }
      assert.deepEqual(files.map(sha256File), before);
      const rename = fs.renameSync;
      try {
        fs.renameSync = (src, dst) => {
          if (dst === jobsPath && src.includes('.tmp-')) throw new Error('模拟写入中断');
          return rename(src, dst);
        };
        assert.throws(() => run(true), /模拟写入中断/);
      } finally { fs.renameSync = rename; }
      assert.deepEqual(files.map(sha256File), before);
      const result = run(true);
      assert.equal(result.written, true);
      assert.deepEqual(files.map(f => sha256File(path.join(result.backup, path.basename(f)))), before);
      const [doc, cache, ledger] = files.map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
      assert.equal(doc.generation, cache.generation);
      assert.equal(doc.generation, ledger.generation);
      const [migrated, isolated] = doc.jobs;
      assert.equal(isolated.status, 'ready_for_review');
      assert.deepEqual(isolated.approvals, []);
      assert.equal(isolated.bouquet.clusterKey, 'creative-bouquet::artificial');
      assert.equal(migrated.bouquet.form, 'creative-bouquet');
      assert.equal(migrated.approvals.length, 1);
      assert.deepEqual(migrated.approvals[0], {
        ...approved, ...computeBouquetApprovalFingerprint(migrated, cover),
        qaDigest: cache.entries[migrated.id].qaDigest,
      });
      assert.notEqual(migrated.approvals[0].contentSha256, approved.contentSha256);
      const after = files.map(sha256File);
      assert.equal(run(true).written, false);
      assert.deepEqual(files.map(sha256File), after);
    });

    await runTest('editorial / size-tier PATCH → cloudbase-pack: 免审、零详情重传、业务改动强制拒签', async () => {
      const dataDir = path.join(dir, 'editorial');
      const app = await startStudioServer({
        port: 0, dataDir, seed: false, env: { FLORA_SKIP_FLORA_BASE: '1' },
        config: { mode: 'demo' }, distDir: path.join(dir, 'editorial-dist'),
      });
      const schedule = { editorialBoost: 2, editorialStartDate: '2028-02-29', editorialEndDate: '2028-03-01' };
      const pack = () => buildCloudbaseReleaseBundle({ dataDir, cacheDir: path.join(dir, 'editorial-cache') });
      const read = name => JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8'));
      const write = (name, doc) => fs.writeFileSync(path.join(dataDir, name), JSON.stringify(doc));
      const unpack = () => {
        const result = pack();
        assert.equal(result.ok, true, JSON.stringify(result.findings.slice(0, 3)));
        const { manifest, objects } = result.bundle;
        const summary = JSON.parse(objects.get(manifest.indexes.bouquetsKey).buffer).items[0];
        assert.deepEqual(JSON.parse(objects.get(manifest.firstKey).buffer).items, [summary]);
        const detail = objects.get(summary.detailKey).buffer;
        assert.doesNotMatch(detail.toString(), /editorial|shopBucket|shefloral_sg|sizeTier|subForm/);
        assert.deepEqual(deepZeroLeakScan(summary, { privateTexts: ['shefloral_sg'] }), []);
        assert.doesNotMatch(JSON.stringify(summary), /sizeTierOverride|autoSizeTier/);
        return { summary, detail, version: result.bundle.version, bundle: result.bundle };
      };
      try {
        const speciesDir = path.join(dataDir, 'species', 'rose');
        const rose = { ...publishedRose, imageKey: 'images/specimen.jpg' };
        makeStudioSubjectJpg(path.join(speciesDir, rose.imageKey), 960, 960, [255, 255, 255]);
        rose.qaReport = runSpeciesAutoQa(rose, { speciesDir });
        assert.equal(rose.qaReport.summary.canApprove, true, JSON.stringify(rose.qaReport.checks.filter(c => c.level !== 'pass')));
        write('species/species.json', { version: 1, species: [rose] });
        const job = structuredClone(afterJob1);
        const jobDir = path.join(dataDir, 'jobs', job.id);
        fs.cpSync(job1Dir, jobDir, { recursive: true });
        const cover = sha256File(path.join(jobDir, job.media.cover));
        job.ingredients = [{ ...job.ingredients[1], role: 'main' }];
        Object.assign(job.bouquet, deriveBouquetFields(job.ingredients, { catalog: [rose], petSafetyDb: PET_SAFETY_DB }));
        job.status = 'published';
        job.bouquet.petSafe = job.suggestedPetSafe = true;
        job.qa = runAutoQA(job, { jobDir, catalog: [rose] });
        assert.equal(job.qa.summary.canApprove, true, JSON.stringify(job.qa.checks.filter(c => c.level !== 'pass')));
        const fp = computeBouquetApprovalFingerprint(job, cover);
        job.approvals = [{ ...job.approvals[0], ...fp, qaDigest: job.qa.qaDigest, petDbDigest: PET_DB_DIGEST }];
        app.store.createJob(job);
        const before = unpack();
        assert.equal(before.summary.shopBucket, shopBucketForJob(job));
        assert.doesNotMatch(JSON.stringify(before.summary), /editorial/);
        const sizePath = app.url + '/api/jobs/' + job.id + '/size-tier';
        for (const sizeTierOverride of ['grand', 'handheld', 'standard', null]) {
          const patched = await fetch(sizePath, {
            method: 'PATCH', body: JSON.stringify({ sizeTierOverride }),
            headers: { Origin: app.url, 'Content-Type': 'application/json', 'X-Flora-Studio-Token': app.sessionToken },
          });
          assert.equal(patched.status, 200);
          const current = unpack();
          const sizeTier = sizeTierOverride || before.summary.sizeTier;
          assert.deepEqual(current.summary, { ...before.summary, sizeTier });
          assert.equal(current.summary.detailKey, before.summary.detailKey);
          assert.deepEqual(current.detail, before.detail);
          const delta = diffBundleAgainstPrevious(current.bundle, new Set(before.bundle.objects.keys()));
          assert.equal(delta.toUpload.some(obj => obj.key === before.summary.detailKey), false);
          if (sizeTier !== before.summary.sizeTier) {
            assert.notEqual(current.bundle.manifest.indexes.bouquetsKey, before.bundle.manifest.indexes.bouquetsKey);
          }
        }
        assert.equal(unpack().version, before.version);
        assert.ok(deepZeroLeakScan({ nested: { sizeTierOverride: 'grand' } }).some(f => f.code === 'FORBIDDEN_PUBLIC_KEY'));
        const res = await fetch(app.url + '/api/jobs/' + job.id + '/editorial', {
          method: 'PATCH', body: JSON.stringify(schedule),
          headers: { Origin: app.url, 'Content-Type': 'application/json', 'X-Flora-Studio-Token': app.sessionToken },
        });
        assert.equal(res.status, 200);
        const doc = read('jobs.json');
        const updated = doc.jobs[0];
        assert.deepEqual(updated.approvals, job.approvals);
        assert.deepEqual(read('qa-cache.json').entries[job.id].qa, JSON.parse(JSON.stringify(job.qa)));
        assert.deepEqual(computeBouquetApprovalFingerprint(updated, sha256File(path.join(jobDir, job.media.cover))), fp);
        const after = unpack();
        assert.deepEqual(after.summary, { ...before.summary, ...schedule });
        assert.deepEqual(after.detail, before.detail);
        assert.notEqual(after.version, before.version);
        assert.equal(unpack().version, after.version);
        // 物理换图时，内容哈希仍遵循旧版口径，原件哈希和联合指纹必须变化并触发拒签。
        const coverFile = path.join(jobDir, job.media.cover);
        const originalBytes = fs.readFileSync(coverFile);
        makeStudioSubjectJpg(coverFile, 1200, 1200, [246, 246, 248], [190, 120, 150]);
        const replaced = computeBouquetApprovalFingerprint(updated, sha256File(coverFile));
        assert.equal(replaced.contentSha256, fp.contentSha256);
        assert.notEqual(replaced.coverSha256, fp.coverSha256);
        assert.notEqual(replaced.bindingDigest, fp.bindingDigest);
        assert.ok(pack().findings.some(f => f.code === 'BOUQUET_APPROVAL_MISSING'));
        fs.writeFileSync(coverFile, originalBytes);
        const unsigned = structuredClone(updated);
        delete unsigned.approvals[0].contentSha256;
        write('jobs.json', { ...doc, jobs: [unsigned] });
        assert.ok(pack().findings.some(f => f.code === 'BOUQUET_APPROVAL_MISSING'));

        const hash = changed => computeBouquetApprovalFingerprint(changed, cover).contentSha256;
        for (const mutation of [
          { shortName: '新花名' }, { sizeSpec: '约 55×60cm' }, { form: 'table-vase' }, { materialType: 'dried-preserved' },
          { orb: ['#FFFFFF'] }, { mainSpeciesIds: ['other'] }, { coverImageKey: 'images/new.jpg' },
          { stems: [{ ...updated.bouquet.stems[0], editorialBoost: 2 }] }, { futureBusinessField: 1 },
        ]) {
          assert.notEqual(hash({ ...updated, bouquet: { ...updated.bouquet, ...mutation } }), fp.contentSha256);
        }
        const initialCache = read('qa-cache.json');
        for (const mutate of [
          j => { j.bouquet.name += '春'; },
          j => { j.ingredients[0].imagePath = 'media/catalog/new.jpg'; },
          j => { j.bouquet.wrappingStyle = 'korean-matte'; },
          j => { j.bouquet.petSafe = false; },
        ]) {
          const changed = structuredClone(updated);
          mutate(changed);
          assert.notEqual(hash(changed), fp.contentSha256);
          write('jobs.json', { ...doc, jobs: [changed] });
          // 每个负例独立还原缓存。花名和养宠标记也参与 petRevision，需要先重算预审。
          const cache = structuredClone(initialCache);
          if (petRevision(changed).input !== petRevision(updated).input) {
            const qa = runAutoQA(changed, { jobDir, catalog: [rose] });
            Object.assign(cache.entries[job.id], { qa, petRevision: qa.petRevision, qaDigest: qa.qaDigest });
          }
          write('qa-cache.json', cache);
          const rejected = pack();
          assert.equal(rejected.ok, false);
          assert.ok(rejected.findings.some(f => f.code === 'BOUQUET_APPROVAL_MISSING'));
        }
      } finally {
        await app.close();
      }
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await runTest('flow-driver: new Flow DOM selectors, min viewport guard, multi-asset attach, prompt dedupe & zero bleach', () => {
  // 1. Selector compatibility: new Flow sidebar-upload-btn + detail-add-to-prompt-btn + legacy fallbacks
  assert.ok(FLOW_SELECTORS.uploadMediaButton.includes('button.sidebar-upload-btn'));
  assert.ok(FLOW_SELECTORS.uploadMediaButton.includes('div.sidebar-footer button.sidebar-upload-btn'));
  assert.ok(FLOW_SELECTORS.uploadMediaButton.some((s) => s.includes('上传媒体')));
  assert.ok(FLOW_SELECTORS.uploadMediaButton.some((s) => s.includes('Upload media')));
  assert.ok(FLOW_SELECTORS.confirmAddToPromptButton.includes('button.detail-add-to-prompt-btn'));
  assert.ok(FLOW_SELECTORS.assetChipButton.includes('button.chip-container'));
  assert.equal(MIN_FLOW_VIEWPORT.width, 1280);
  assert.equal(MIN_FLOW_VIEWPORT.height, 900);

  // 2. Auto viewport guard resizes narrow tabs (e.g. 132x857 -> 1280x900) and skips wide tabs
  const resizedCalls = [];
  const narrowMock = {
    evalPage: () => ({ width: 132, height: 857 }),
    setViewport: (_p, w, h, s) => resizedCalls.push([w, h, s]),
  };
  const vpRes1 = ensureMinViewport('p1', narrowMock, { sleepImpl: () => {} });
  assert.equal(vpRes1.resized, true);
  assert.deepEqual(resizedCalls, [[1280, 900, 1]]);

  const wideMock = {
    evalPage: () => ({ width: 1440, height: 960 }),
    setViewport: () => assert.fail('Must not resize when viewport already >= 1280x900'),
  };
  const vpRes2 = ensureMinViewport('p1', wideMock, { sleepImpl: () => {} });
  assert.equal(vpRes2.resized, false);

  // 3. New Flow popover upload + detail-add-to-prompt-btn confirmation for 2 reference files
  let chips = 0;
  let pickerOpen = false;
  let uploadingPolls = 0;
  const uploadedFiles = [];
  const newFlowMock = {
    click: (_p, sel) => {
      if (sel.includes('在提示框中添加素材')) pickerOpen = true;
    },
    upload: (_p, sel, files) => {
      assert.equal(sel, 'div.sidebar-footer button.sidebar-upload-btn');
      uploadedFiles.push(...files);
      uploadingPolls = 2; // simulate 1 uploading poll before ready
    },
    keypress: (_p, key) => {
      if (key === 'Escape') pickerOpen = false;
    },
    evalPage: (_p, expr) => {
      if (expr.includes('data-flora-upload-btn')) {
        return pickerOpen ? 'div.sidebar-footer button.sidebar-upload-btn' : null;
      }
      if (expr.includes('anc.tagName !== \'MAIN\'')) {
        return chips;
      }
      if (expr.includes('clickedConfirm')) {
        if (uploadingPolls > 1) {
          uploadingPolls -= 1;
          return { pickerOpen: true, hasConfirmBtn: true, disabled: true, optUploading: true, hasProgress: true };
        }
        chips += 1;
        pickerOpen = false;
        return { pickerOpen: true, hasConfirmBtn: true, clickedConfirm: true };
      }
      if (expr.includes('button.sidebar-upload-btn, button[aria-label="上传媒体"]')) {
        return pickerOpen;
      }
      return false;
    },
  };
  const attachedCount = attachAssetsToPrompt('p1', ['/tmp/slide-01.jpg', '/tmp/slide-02.jpg'], newFlowMock, {
    sleepImpl: () => {},
    uploadTimeoutMs: 5000,
  });
  assert.equal(attachedCount, 2);
  assert.deepEqual(uploadedFiles, ['/tmp/slide-01.jpg', '/tmp/slide-02.jpg']);

  // 4. Legacy auto-attach UI & fallback upload selector compatibility
  let legacyChips = 0;
  let legacyDialogOpen = false;
  const legacyMock = {
    click: () => { legacyDialogOpen = true; },
    upload: (_p, sel) => {
      assert.equal(sel, 'button[data-flora-upload-btn="1"]');
      legacyChips += 1;
    },
    keypress: (_p, key) => {
      if (key === 'Escape') legacyDialogOpen = false;
    },
    evalPage: (_p, expr) => {
      if (expr.includes('data-flora-upload-btn')) {
        return legacyDialogOpen ? 'button[data-flora-upload-btn="1"]' : null;
      }
      if (expr.includes('anc.tagName !== \'MAIN\'')) return legacyChips;
      return legacyDialogOpen;
    },
  };
  assert.equal(resolveUploadMediaSelector('p1', legacyMock), null);
  const legacyCount = attachAssetsToPrompt('p1', ['/tmp/ref.jpg'], legacyMock, { sleepImpl: () => {}, uploadTimeoutMs: 3000 });
  assert.equal(legacyCount, 1);
  assert.equal(legacyDialogOpen, false);

  // 5. buildBouquetStudioPrompt: zero bleach, zero 漂白, and strict idempotency (no tail doubling)
  const rawDraft = {
    draftId: 'demo-bleach-001',
    form: 'bouquet',
    materialType: 'dried-preserved',
    plushiePlacement: 'embedded',
    stemsSummary: '漂白蓬莱松（白羽叶材）',
    wrapTag: '柔粉韩系哑光折纸',
    promptNote: 'Soft pastel bouquet with dyed preserved asparagus fern.',
  };
  const shopCfg = { brandEraseTerms: ['DemoBrand'] };
  const firstPrompt = buildBouquetStudioPrompt(rawDraft, shopCfg);
  assert.equal(/bleach/i.test(firstPrompt), false, 'Prompt must contain zero bleach wording');
  assert.equal(firstPrompt.includes('漂白'), false, 'Prompt must sanitize 漂白 wording');
  assert.ok(firstPrompt.includes('NEVER wash out or lighten dark or colored wrapping paper into white'));

  // Simulate stage1-build saving studioPrompt (including legacy NEVER bleach wording) and run-2k rebuilding it
  const legacyStage1Draft = {
    ...rawDraft,
    studioPrompt: firstPrompt.replace(
      'NEVER wash out or lighten dark or colored wrapping paper into white',
      'NEVER bleach dark or colored wrapping paper into white',
    ),
  };
  const secondPrompt = buildBouquetStudioPrompt(legacyStage1Draft, shopCfg);
  assert.equal(secondPrompt, firstPrompt, 'Passing stage1 studioPrompt into buildBouquetStudioPrompt must be idempotent and never double tails');
  assert.equal((secondPrompt.match(/Place the entire floral arrangement centered upright/g) || []).length, 1);
  assert.equal((secondPrompt.match(/85mm studio lens/g) || []).length, 1);
  assert.equal(/bleach/i.test(secondPrompt), false);

  // Raw override with legacy bleach must also be sanitized without appending tails
  const rawOverridePrompt = buildBouquetStudioPrompt(rawDraft, shopCfg, {
    raw: true,
    prompt: 'Custom prompt on #F8F7F5 — NEVER bleach dark paper.',
  });
  assert.equal(/bleach/i.test(rawOverridePrompt), false);
  assert.ok(rawOverridePrompt.includes('#F6F6F8'));
  assert.equal(rawOverridePrompt.includes('85mm studio lens'), false);
});

await runTest('flow-driver: filter 0x0 hidden & uploaded rows, SHA-256 ref guard, fast error banner exit & resolveSpeciesBatchDir', () => {
  // 1. selectGeneratedDownloadCandidate mirrors live Flow 8-button gallery:
  //    4 hidden 0x0 hover buttons + 3 visible uploaded reference rows + 1 visible generated row
  const mockEntries = [
    {
      rowIdx: 0,
      btnIdx: 0,
      key: 'https://flow.google.com/asb/ref-mansfield',
      infoText: 'download delete 创建时间：2026年12月28日 已上传的图片 crop_landscape 4:3',
      isUploaded: true,
      hasReusePrompt: false,
      hasGenMetadata: false,
      resolutionTag: null,
      button: { visible: false, disabled: false, width: 0, height: 0, x: 0, y: 0, className: 'download-button dark' },
    },
    {
      rowIdx: 0,
      btnIdx: 1,
      key: 'https://flow.google.com/asb/ref-mansfield',
      infoText: 'download delete 创建时间：2026年12月28日 已上传的图片 crop_landscape 4:3',
      isUploaded: true,
      hasReusePrompt: false,
      hasGenMetadata: false,
      resolutionTag: null,
      button: { visible: true, disabled: false, width: 28, height: 28, x: 852, y: 136, className: 'mat-mdc-tooltip-trigger' },
    },
    {
      rowIdx: 1,
      btnIdx: 0,
      key: 'https://flow.google.com/asb/gen-macaron-1k',
      infoText: 'download undo delete Strawberry Macaron ... Nano Banana 3 • 思考等级 高 • 1K crop_square 1:1',
      isUploaded: false,
      hasReusePrompt: true,
      hasGenMetadata: true,
      resolutionTag: '1K',
      button: { visible: false, disabled: false, width: 0, height: 0, x: 0, y: 0, className: 'download-button dark' },
    },
    {
      rowIdx: 1,
      btnIdx: 1,
      key: 'https://flow.google.com/asb/gen-macaron-1k',
      infoText: 'download undo delete Strawberry Macaron ... Nano Banana 3 • 思考等级 高 • 1K crop_square 1:1',
      isUploaded: false,
      hasReusePrompt: true,
      hasGenMetadata: true,
      resolutionTag: '1K',
      button: { visible: true, disabled: false, width: 28, height: 28, x: 852, y: 293, className: 'mat-mdc-tooltip-trigger' },
    },
    {
      rowIdx: 2,
      btnIdx: 0,
      key: 'https://flow.google.com/asb/ref-macaron',
      infoText: 'Uploaded image 4:3',
      isUploaded: false, // test regex fallback when isUploaded flag wasn't pre-set
      hasReusePrompt: false,
      hasGenMetadata: false,
      resolutionTag: null,
      button: { visible: false, disabled: false, width: 0, height: 0, x: 0, y: 0, className: 'download-button dark' },
    },
    {
      rowIdx: 2,
      btnIdx: 1,
      key: 'https://flow.google.com/asb/ref-macaron',
      infoText: 'Uploaded image 4:3',
      isUploaded: false,
      hasReusePrompt: false,
      hasGenMetadata: false,
      resolutionTag: null,
      button: { visible: true, disabled: false, width: 28, height: 28, x: 852, y: 547, className: 'mat-mdc-tooltip-trigger' },
    },
    {
      rowIdx: 3,
      btnIdx: 0,
      key: 'https://flow.google.com/asb/ref-cocotte',
      infoText: '已上传的图片 2:3',
      isUploaded: true,
      hasReusePrompt: false,
      hasGenMetadata: false,
      resolutionTag: null,
      button: { visible: false, disabled: false, width: 0, height: 0, x: 0, y: 0, className: 'download-button dark' },
    },
    {
      rowIdx: 3,
      btnIdx: 1,
      key: 'https://flow.google.com/asb/ref-cocotte',
      infoText: '已上传的图片 2:3',
      isUploaded: true,
      hasReusePrompt: false,
      hasGenMetadata: false,
      resolutionTag: null,
      button: { visible: true, disabled: false, width: 28, height: 28, x: 852, y: 703, className: 'mat-mdc-tooltip-trigger' },
    },
  ];

  const picked = selectGeneratedDownloadCandidate(mockEntries, { expectedResolution: '1K' });
  assert.ok(picked.candidate, 'Must locate the visible generated 1K button');
  assert.equal(picked.candidate.key, 'https://flow.google.com/asb/gen-macaron-1k');
  assert.equal(picked.candidate.button.width, 28);
  assert.equal(picked.candidate.button.height, 28);
  assert.equal(picked.stats.totalButtons, 8);
  assert.equal(picked.stats.filteredHidden, 4);
  assert.equal(picked.stats.filteredUploaded, 3);
  assert.equal(picked.stats.eligibleCount, 1);

  // Already-known generated key must be excluded so stale images are never re-downloaded
  const skippedKnown = selectGeneratedDownloadCandidate(mockEntries, {
    excludeKeys: ['https://flow.google.com/asb/gen-macaron-1k'],
  });
  assert.equal(skippedKnown.candidate, null);
  assert.equal(skippedKnown.stats.filteredAlreadyKnown, 1);

  // clickLatestGeneratedDownload must NOT silently swallow click exceptions
  const clickFailMock = {
    evalPage: (_p, expr) => {
      if (expr.includes('parseResTag')) return { layout: 'batch-container', entries: mockEntries };
      if (expr.includes('data-flora-download-target')) return { tagged: true, rect: { x: 852, y: 293, w: 28, h: 28 } };
      return true;
    },
    click: () => {
      throw new Error('CLICK_INTERCEPTED_BY_OVERLAY');
    },
  };
  assert.throws(() => clickLatestGeneratedDownload('p1', clickFailMock), /CLICK_INTERCEPTED_BY_OVERLAY/);

  // 2. Generation error banner classification & strict distinction from quota (42) / auth (43) / captcha (45)
  // Standalone billing disclaimer MUST NEVER trigger quota_exceeded (42)
  assert.equal(classifyGenerationErrorText('本次生成不计费。'), null);
  assert.equal(classifyGenerationErrorText('You were not charged for this generation.'), null);
  assert.equal(classifyGenerationErrorText('9,191 个 Google Flow 点数'), null);
  assert.equal(classifyGenerationErrorText('flooverish-429'), null);

  // Transient errors (even with trailing "本次生成不计费。" / "not charged") -> generation_failed (retryable, NEVER 42)
  const transientZh = classifyGenerationErrorText('失败\n出了点问题，请重试。\n本次生成不计费。');
  assert.equal(transientZh?.kind, 'generation_failed');
  assert.ok(transientZh?.text.includes('出了点问题，请重试。'), 'Must preserve full reason before 。');
  assert.ok(transientZh?.text.includes('本次生成不计费。'), 'Must preserve full parent container text');
  assert.equal(classifyGenerationErrorText('出了点问题，请重试。')?.kind, 'generation_failed');
  assert.equal(classifyGenerationErrorText('出了点问题，请重试。本次生成不计费。')?.kind, 'generation_failed');
  assert.equal(classifyGenerationErrorText('Flow 目前的使用人数过多，请稍后重试。本次生成不计费。')?.kind, 'generation_failed');
  assert.equal(classifyGenerationErrorText('Something went wrong. Please try again. You were not charged for this generation.')?.kind, 'generation_failed');
  assert.equal(classifyGenerationErrorText('Service temporarily unavailable. You were not charged.')?.kind, 'generation_failed');

  // Policy blocks (even with trailing "本次生成不计费。" / "not charged") -> policy_blocked (retryable, NEVER 42)
  const policyZh = classifyGenerationErrorText('违反政策。本次生成不计费。');
  assert.equal(policyZh?.kind, 'policy_blocked');
  assert.ok(policyZh?.text.includes('违反政策。') && policyZh?.text.includes('本次生成不计费。'));
  assert.equal(classifyGenerationErrorText('此回答可能违反了我们的安全政策，因此已被屏蔽。本次生成不计费。')?.kind, 'policy_blocked');
  assert.equal(classifyGenerationErrorText('此提示违反了安全政策，无法生成。')?.kind, 'policy_blocked');
  assert.equal(classifyGenerationErrorText('This prompt violates our content policy. You were not charged.')?.kind, 'policy_blocked');

  // Explicit quota limits -> quota_exceeded (42, non-retryable)
  const quotaZh = classifyGenerationErrorText('已达每日限额，本次生成不计费。');
  assert.equal(quotaZh?.kind, 'quota_exceeded');
  assert.ok(quotaZh?.text.includes('已达每日限额'));
  assert.equal(classifyGenerationErrorText('您已达到用量限额，请稍后再试')?.kind, 'quota_exceeded');
  assert.equal(classifyGenerationErrorText('您已达到用量限额，请稍后重试。本次生成不计费。')?.kind, 'quota_exceeded');
  assert.equal(classifyGenerationErrorText('您已达到智能体的配额上限。请明天回来接着对话。')?.kind, 'quota_exceeded');
  assert.equal(classifyGenerationErrorText('今日生成次数已用完，请明天再试。')?.kind, 'quota_exceeded');
  assert.equal(classifyGenerationErrorText('Daily limit reached. You were not charged.')?.kind, 'quota_exceeded');
  assert.equal(classifyGenerationErrorText('You are out of credits.')?.kind, 'quota_exceeded');
  assert.equal(classifyGenerationErrorText('Rate limit exceeded: Too Many Requests')?.kind, 'quota_exceeded');

  assert.equal(classifyFlowError(new Error('FLOW_GENERATION_FAILED: 出了点问题，请重试。本次生成不计费。')).kind, 'generation_failed');
  assert.equal(classifyFlowError(new Error('FLOW_GENERATION_FAILED: 出了点问题，请重试。本次生成不计费。')).retryable, true);
  assert.notEqual(classifyFlowError(new Error('FLOW_GENERATION_FAILED: 出了点问题，请重试。本次生成不计费。')).code, EXIT_CODES.QUOTA_EXCEEDED);
  assert.equal(classifyFlowError(new Error('FLOW_POLICY_BLOCKED: 违反政策。本次生成不计费。')).kind, 'policy_blocked');
  assert.equal(classifyFlowError(new Error('FLOW_POLICY_BLOCKED: 违反政策。本次生成不计费。')).retryable, true);
  assert.notEqual(classifyFlowError(new Error('FLOW_POLICY_BLOCKED: 违反政策。本次生成不计费。')).code, EXIT_CODES.QUOTA_EXCEEDED);
  assert.notEqual(classifyFlowError(new Error('本次生成不计费。')).code, EXIT_CODES.QUOTA_EXCEEDED);
  assert.equal(classifyFlowError(new Error('FLOW_QUOTA_EXCEEDED: 已达每日限额，本次生成不计费。')).code, EXIT_CODES.QUOTA_EXCEEDED);
  assert.equal(classifyFlowError(new Error('FLOW_QUOTA_EXCEEDED: 已达每日限额，本次生成不计费。')).retryable, false);
  assert.equal(classifyFlowError(new Error('AUTH_EXPIRED')).code, EXIT_CODES.AUTH_EXPIRED);
  assert.equal(classifyFlowError(new Error('AUTH_EXPIRED')).retryable, false);
  assert.equal(classifyFlowError(new Error('CAPTCHA_DETECTED')).code, EXIT_CODES.CAPTCHA);
  assert.equal(classifyFlowError(new Error('CAPTCHA_DETECTED')).retryable, false);

  let capturedCheckExpr = '';
  const bannerMockClient = {
    evalPage: (_p, expr) => {
      capturedCheckExpr = expr;
      return {
        href: 'https://flow.google.com/project/demo',
        needLogin: false,
        quotaErr: false,
        quotaText: '',
        captcha: false,
        bannerTexts: ['出了点问题，请重试。本次生成不计费。'],
        errorTileTexts: ['出了点问题，请重试。本次生成不计费。'],
        hasErrorTile: true,
        hasReportRetryHeader: true,
      };
    },
  };
  const preSt = checkAuthAndErrors('p1', bannerMockClient);
  assert.ok(capturedCheckExpr.includes('flow-error-tile'), 'checkAuthAndErrors must inspect flow-error-tile containers');
  assert.equal(preSt.generationErr, true);
  assert.equal(preSt.generationErrKind, 'generation_failed');
  assert.equal(preSt.generationErrText, '出了点问题，请重试。本次生成不计费。');
  assert.throws(
    () => checkAuthAndErrors('p1', bannerMockClient, { throwOnGenerationError: true }),
    /FLOW_GENERATION_FAILED: 出了点问题，请重试。本次生成不计费。/,
  );

  // Policy error tile with "本次生成不计费。" must classify as policy_blocked (NEVER throw 42)
  const policyMockClient = {
    evalPage: () => ({
      href: 'https://flow.google.com/project/demo',
      needLogin: false,
      quotaErr: false,
      quotaText: '',
      captcha: false,
      bannerTexts: ['违反政策。本次生成不计费。'],
      errorTileTexts: ['违反政策。本次生成不计费。'],
      hasErrorTile: true,
      hasReportRetryHeader: false,
    }),
  };
  const policySt = checkAuthAndErrors('p1', policyMockClient);
  assert.equal(policySt.generationErr, true);
  assert.equal(policySt.generationErrKind, 'policy_blocked');
  assert.throws(
    () => checkAuthAndErrors('p1', policyMockClient, { throwOnGenerationError: true }),
    /FLOW_POLICY_BLOCKED: 违反政策。本次生成不计费。/,
  );

  // Real quota error tile with "本次生成不计费。" MUST throw FLOW_QUOTA_EXCEEDED (42)
  const quotaMockClient = {
    evalPage: () => ({
      href: 'https://flow.google.com/project/demo',
      needLogin: false,
      quotaErr: false,
      quotaText: '',
      captcha: false,
      bannerTexts: ['已达每日限额，本次生成不计费。'],
      errorTileTexts: ['已达每日限额，本次生成不计费。'],
      hasErrorTile: true,
      hasReportRetryHeader: false,
    }),
  };
  assert.throws(
    () => checkAuthAndErrors('p1', quotaMockClient),
    /FLOW_QUOTA_EXCEEDED: 已达每日限额，本次生成不计费。/,
  );

  // Standalone disclaimer without quota/policy/transient wording MUST NOT throw 42
  const disclaimerOnlyClient = {
    evalPage: () => ({
      href: 'https://flow.google.com/project/demo',
      needLogin: false,
      quotaErr: false,
      quotaText: '',
      captcha: false,
      bannerTexts: ['本次生成不计费。'],
      errorTileTexts: [],
      hasErrorTile: false,
      hasReportRetryHeader: false,
    }),
  };
  const disclaimerSt = checkAuthAndErrors('p1', disclaimerOnlyClient, { throwOnGenerationError: true });
  assert.equal(disclaimerSt.generationErr, false);

  // Unknown-wording visible flow-error-tile falls back to retryable generation_failed (NEVER 42)
  const unknownTileClient = {
    evalPage: () => ({
      href: 'https://flow.google.com/project/demo',
      needLogin: false,
      quotaErr: false,
      quotaText: '',
      captcha: false,
      bannerTexts: ['失败 未能处理此媒体。本次生成不计费。'],
      errorTileTexts: ['失败 未能处理此媒体。本次生成不计费。'],
      hasErrorTile: true,
      hasReportRetryHeader: false,
    }),
  };
  const unknownTileSt = checkAuthAndErrors('p1', unknownTileClient);
  assert.equal(unknownTileSt.generationErr, true);
  assert.equal(unknownTileSt.generationErrKind, 'generation_failed');
  assert.throws(
    () => checkAuthAndErrors('p1', unknownTileClient, { throwOnGenerationError: true }),
    /FLOW_GENERATION_FAILED: 失败 未能处理此媒体。本次生成不计费。/,
  );

  // Auth (43) and Captcha (45) stay strict and unaffected
  assert.throws(
    () =>
      checkAuthAndErrors('p1', {
        evalPage: () => ({
          href: 'https://accounts.google.com/ServiceLogin',
          needLogin: true,
          quotaErr: false,
          captcha: false,
          bannerTexts: [],
        }),
      }),
    /AUTH_EXPIRED/,
  );
  assert.throws(
    () =>
      checkAuthAndErrors('p1', {
        evalPage: () => ({
          href: 'https://flow.google.com/project/demo',
          needLogin: false,
          quotaErr: false,
          captcha: true,
          bannerTexts: [],
        }),
      }),
    /CAPTCHA_DETECTED/,
  );

  // 3. waitForGeneratedDownload fast-fails immediately on error banner instead of 50-poll timeout
  const tmpDl = makeTempDir('flow-dl');
  try {
    let pollCalls = 0;
    const fastFailEvents = [];
    const fastFailClient = {
      evalPage: (_p, expr) => {
        if (expr.includes('hasReportRetryHeader')) {
          pollCalls += 1;
          // Poll 1: generating=true (must NOT abort while generating); Poll 2: stopped + banner -> instant fail!
          return {
            href: 'https://flow.google.com/project/demo',
            needLogin: false,
            quotaErr: false,
            quotaText: '',
            captcha: false,
            bannerTexts: ['出了点问题，请重试。'],
            hasReportRetryHeader: true,
          };
        }
        if (expr.includes('停止') && expr.includes('Stop')) {
          return pollCalls === 1;
        }
        if (expr.includes('parseResTag')) {
          return { layout: 'batch-container', entries: mockEntries };
        }
        return false;
      },
      click: () => assert.fail('Must not click when only already-known generated items exist'),
    };
    assert.throws(
      () =>
        waitForGeneratedDownload('p1', fastFailClient, {
          downloadsDir: tmpDl,
          excludeKeys: ['https://flow.google.com/asb/gen-macaron-1k'],
          maxPolls: 50,
          sleepImpl: () => {},
          onEvent: (ev) => fastFailEvents.push(ev),
        }),
      /FLOW_GENERATION_FAILED: 出了点问题，请重试。/,
    );
    assert.equal(pollCalls, 2, 'Must exit right after generation stops with error banner (never wait 50 polls)');
    assert.ok(fastFailEvents.some((e) => e.event === 'generation_error_banner' && e.kind === 'generation_failed'));

    // 4. waitForGeneratedDownload SHA-256 anti-reference-reuse guard blocks matching ref hash
    const refFile = path.join(tmpDl, 'ref-input.jpg');
    fs.writeFileSync(refFile, Buffer.alloc(60000, 0xab));
    const refHash = sha256File(refFile);
    const dlBefore = new Map([[refFile, { mtimeMs: 0, size: 60000 }]]);
    const refReuseClient = {
      evalPage: (_p, expr) => {
        if (expr.includes('hasReportRetryHeader')) {
          return { href: 'https://flow.google.com/project/demo', needLogin: false, quotaErr: false, captcha: false, bannerTexts: [] };
        }
        if (expr.includes('停止') && expr.includes('Stop')) return false;
        if (expr.includes('parseResTag')) return { layout: 'batch-container', entries: mockEntries };
        if (expr.includes('data-flora-download-target')) return { tagged: true, rect: { x: 852, y: 293, w: 28, h: 28 } };
        return true;
      },
      click: () => {
        // Simulate browser writing a file with the exact same bytes as the uploaded reference
        fs.writeFileSync(path.join(tmpDl, 'accidental-ref.jpg'), Buffer.alloc(60000, 0xab));
      },
    };
    assert.throws(
      () =>
        waitForGeneratedDownload('p1', refReuseClient, {
          downloadsDir: tmpDl,
          beforeDownloads: dlBefore,
          refFileHashes: [refHash],
          minBytes: 50000,
          maxPolls: 3,
          downloadWaitPolls: 2,
          sleepImpl: () => {},
        }),
      /DOWNLOAD_MATCHED_REFERENCE_SHA256/,
    );
  } finally {
    fs.rmSync(tmpDl, { recursive: true, force: true });
  }

  // 5. resolveSpeciesBatchDir: prefers species/batches/<batchId>, defaults new batches there, falls back to legacy species/<batchId>
  const tmpPaths = makeTempDir('sp-batch-dir');
  try {
    const assetsRoot = path.join(tmpPaths, 'Flora-Assets');
    const env = { FLORA_ASSETS_ROOT: assetsRoot };

    // Case A: neither exists -> defaults to species/batches/<batchId>
    assert.equal(
      resolveSpeciesBatchDir('new-batch-1', env),
      path.join(safeRealpath(assetsRoot), 'species', 'batches', 'new-batch-1'),
    );

    // Case B: legacy species/<batchId> exists, batches/<batchId> does not -> falls back to legacy
    const legacyDir = path.join(assetsRoot, 'species', 'legacy-batch');
    fs.mkdirSync(legacyDir, { recursive: true });
    assert.equal(resolveSpeciesBatchDir('legacy-batch', env), safeRealpath(legacyDir));

    // Case C: both exist -> prefers species/batches/<batchId>
    const modernDir = path.join(assetsRoot, 'species', 'batches', 'flooverish-3');
    const legacyShadow = path.join(assetsRoot, 'species', 'flooverish-3');
    fs.mkdirSync(modernDir, { recursive: true });
    fs.mkdirSync(legacyShadow, { recursive: true });
    assert.equal(resolveSpeciesBatchDir('flooverish-3', env), safeRealpath(modernDir));

    // Case D: invalid batchId rejected & 'batches' does not collide with species/batches container
    assert.throws(() => resolveSpeciesBatchDir('../escape', env), /Invalid species batch id/);
    assert.equal(
      resolveSpeciesBatchDir('batches', env),
      path.join(safeRealpath(assetsRoot), 'species', 'batches', 'batches'),
    );
  } finally {
    fs.rmSync(tmpPaths, { recursive: true, force: true });
  }
});

await runTest('cloudbase-media: Plan A spec (640px WebP q80 + 1200/960px progressive JPG q85) & cache invalidation', () => {
  assert.deepEqual(MEDIA_ENCODER_SPEC, {
    specVersion: 'flora-media-v2',
    thumbMaxWidth: 640,
    webpQuality: 80,
    bouquetMainMaxWidth: 1200,
    speciesMainMaxWidth: 960,
    jpegQuality: 85,
  });

  const tmp = makeTempDir('cb-media-plan-a');
  try {
    const bqSrc = path.join(tmp, 'bq-1200.jpg');
    const spSrc = path.join(tmp, 'sp-1200.jpg');
    const cacheDir = path.join(tmp, 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    makeTestJpg(bqSrc, { width: 1200, height: 1200, color: [246, 246, 248] });
    makeTestJpg(spSrc, { width: 1200, height: 1200, color: [255, 255, 255] });

    // Seed a legacy flora-media-v1 cache entry for the exact same source bytes: must NOT be reused
    const bqSha = sha256Buffer(fs.readFileSync(bqSrc));
    const legacySpec = {
      specVersion: 'flora-media-v1',
      thumbMaxWidth: 480,
      webpQuality: 80,
      bouquetMainMaxWidth: 1080,
      speciesMainMaxWidth: 960,
      jpegQuality: 78,
    };
    const legacyKey = sha256Buffer(
      Buffer.from(JSON.stringify({ sourceSha256: bqSha, kind: 'bouquet', spec: legacySpec }), 'utf8'),
    );
    const fakeBytes = Buffer.from('legacy-v1-stale');
    const fakeSha = sha256Buffer(fakeBytes);
    fs.writeFileSync(path.join(cacheDir, `${legacyKey}.thumb.webp`), fakeBytes);
    fs.writeFileSync(path.join(cacheDir, `${legacyKey}.main.jpg`), fakeBytes);
    fs.writeFileSync(
      path.join(cacheDir, `${legacyKey}.meta.json`),
      JSON.stringify({
        sourceSha256: bqSha,
        sourceWidth: 1200,
        sourceHeight: 1200,
        thumb: { sha256: fakeSha, bytes: fakeBytes.length, width: 480, height: 480 },
        main: { sha256: fakeSha, bytes: fakeBytes.length, width: 1080, height: 1080 },
      }),
    );

    const first = transcodeMediaBatch(
      [
        { refId: 'bouquet:demo', kind: 'bouquet', sourcePath: bqSrc },
        { refId: 'species:demo', kind: 'species', sourcePath: spSrc },
      ],
      { cacheDir },
    );
    assert.equal(first.encodedCount, 2, 'Legacy v1 cache must be bypassed and re-encoded under v2 spec');
    assert.equal(first.cachedCount, 0);

    const bqRes = first.resultsById.get('bouquet:demo');
    const spRes = first.resultsById.get('species:demo');
    assert.equal(bqRes.thumb.width, 640);
    assert.equal(bqRes.thumb.height, 640);
    assert.equal(bqRes.main.width, 1200);
    assert.equal(bqRes.main.height, 1200);
    assert.equal(spRes.thumb.width, 640);
    assert.equal(spRes.thumb.height, 640);
    assert.equal(spRes.main.width, 960);
    assert.equal(spRes.main.height, 960);

    // Verify progressive JPEG (SOF2 marker 0xFF 0xC2) on main outputs
    const bqMainBuf = first.objects.get(bqRes.mainKey).buffer;
    const spMainBuf = first.objects.get(spRes.mainKey).buffer;
    assert.ok(bqMainBuf.includes(Buffer.from([0xff, 0xc2])), 'Bouquet main JPG must be progressive');
    assert.ok(spMainBuf.includes(Buffer.from([0xff, 0xc2])), 'Species main JPG must be progressive');

    // Second run with same cacheDir must hit v2 cache cleanly
    const second = transcodeMediaBatch(
      [
        { refId: 'bouquet:demo', kind: 'bouquet', sourcePath: bqSrc },
        { refId: 'species:demo', kind: 'species', sourcePath: spSrc },
      ],
      { cacheDir },
    );
    assert.equal(second.encodedCount, 0);
    assert.equal(second.cachedCount, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await runTest('taxonomy v2 SSOT: S1-v3 尺寸档位、瀑布保护、亚克力/蛋糕/开业归位与精简摘要降级', async () => {
  assert.deepEqual(PRIMARY_FORMS, ['bouquet', 'hug-bucket', 'gift-box', 'hand-basket', 'table-vase']);
  assert.deepEqual(PRIMARY_FORM_TABS.map((t) => t.label), ['推荐', '花束', '抱抱桶', '花盒', '花篮', '瓶插']);
  assert.equal(PRIMARY_FORM_SHORT_LABEL['table-vase'], '瓶插');
  assert.equal(PRIMARY_FORM_FULL_LABEL['table-vase'], '瓶插');
  assert.equal(SUB_FORM_MIN_BUCKET_COUNT, 4);
  assert.deepEqual(SUB_FORM_TABS_BY_PRIMARY.bouquet.map((t) => t.id), ['all', 'handheld', 'standard', 'grand']);
  assert.deepEqual(SUB_FORM_TABS_BY_PRIMARY['gift-box'].map((t) => t.id), ['all', 'box-regular', 'box-cake']);
  assert.deepEqual(SUB_FORM_TABS_BY_PRIMARY['hand-basket'].map((t) => t.id), ['all', 'basket-hand', 'basket-opening']);
  assert.deepEqual(SUB_FORM_TABS_BY_PRIMARY['hug-bucket'], []);
  assert.deepEqual(SUB_FORM_TABS_BY_PRIMARY['table-vase'], []);

  // 搜索别名更新：去除过时毛绒花束，补齐折翼/折纸/雕塑/盲盒/蛋糕花/开业花篮/巨型花束/手捧花束且保留旧词
  assert.ok(!FORM_DIRECTORY_META['creative-bouquet'].aliases.includes('毛绒花束'));
  for (const term of ['折翼花束', '折纸花束', '雕塑花束', '盲盒花束', '创意花束']) {
    assert.ok(FORM_DIRECTORY_META['creative-bouquet'].aliases.includes(term), `creative-bouquet 应含别名 ${term}`);
  }
  assert.ok(FORM_DIRECTORY_META['gift-box'].aliases.includes('蛋糕花'));
  assert.ok(FORM_DIRECTORY_META['gift-box'].aliases.includes('鲜花蛋糕'));
  assert.ok(FORM_DIRECTORY_META['hand-basket'].aliases.includes('开业花篮'));
  assert.ok(FORM_DIRECTORY_META['hand-basket'].aliases.includes('开业花架'));
  assert.ok(FORM_DIRECTORY_META['korean-bouquet'].aliases.includes('手捧花束'));
  assert.ok(FORM_DIRECTORY_META['korean-bouquet'].aliases.includes('巨型花束'));

  for (const term of ['小束', '中束', '大束', '小花束', '大花束']) {
    assert.ok(FORM_DIRECTORY_META['korean-bouquet'].aliases.split(' ').includes(term));
  }
  // 明示瀑布或窄长束保护，24cm 未标瀑布仍属小束。
  assert.equal(resolveBouquetSizeTier({ form: 'french-bouquet', shortName: '纯白长瀑手捧', sizeSpec: '瀑布手捧 · 约 28×66cm' }), 'standard');
  assert.equal(resolveBouquetSizeTier({ form: 'french-bouquet', shortName: '弧线白马蹄莲', sizeSpec: '约24×54cm' }), 'handheld');
  assert.equal(resolveBouquetSizeTier({ form: 'korean-bouquet', shortName: '百合蓝星花束', sizeSpec: '中号 · 约 34×42cm' }), 'standard');
  assert.equal(resolveBouquetSizeTier({ form: 'mini-bouquet', shortName: '燕麦甜粉迷你束', sizeSpec: '小巧迷你 · 约 22×28cm' }), 'handheld');

  // 大束标题校准 + 干扰词排除（大丽/大结/巨结/大折纸/大蝴蝶结不得误判为 grand）
  assert.equal(resolveBouquetSizeTier({ form: 'korean-bouquet', shortName: '繁花粉芍药巨束', name: '莎拉粉芍药盛大圆球纯白褶皱巨型花束', sizeSpec: '中大号 · 约 42×50cm' }), 'grand');
  assert.equal(resolveBouquetSizeTier({ form: 'korean-bouquet', shortName: '百朵粉玫盛大束', name: '戴安娜浅粉玫瑰超大型纯白波浪手捧花束', sizeSpec: '中大号 · 约 42×50cm' }), 'grand');
  assert.equal(resolveBouquetSizeTier({ form: 'korean-bouquet', shortName: '粉大丽大折纸束', name: '奶油大丽花配白色大蝴蝶结大结花束', sizeSpec: '中大号 · 约 42×50cm' }), 'standard');
  assert.equal(resolveBouquetSizeTier({ form: 'korean-bouquet', shortName: '女王芍药粉束', sizeSpec: '中大号 · 约 44×50cm' }), 'standard');
  assert.equal(resolveBouquetSizeTier({ form: 'gift-box', shortName: '粉玫瑰礼盒', sizeSpec: '大号 · 约 46×30cm' }), null);

  // 8 束亚克力盒归花盒、4 束蛋糕花精准命中且不误伤韩式蛋糕束与郁金香花箱
  const acrylicBox = resolveBouquetTaxonomy({ form: 'table-vase', wrappingStyle: 'acrylic-case', shortName: '粉白郁金香花箱', name: '粉白郁金香透明亚克力花箱', sizeSpec: '方形亚克力花园盒 · 约 28×28cm' });
  assert.equal(acrylicBox.primaryForm, 'gift-box');
  assert.equal(acrylicBox.subForm, 'box-regular');
  assert.equal(acrylicBox.displayFormLabel, '花盒 · 礼盒');

  const cakeBox = resolveBouquetTaxonomy({ form: 'gift-box', wrappingStyle: 'hatbox-bucket', shortName: '粉绣球雏菊蛋糕盒', name: '浅粉绣球洋甘菊草莓千日红鲜花蛋糕礼', badgeText: '鲜花蛋糕', sizeSpec: '6寸蛋糕礼 · 约 20×24cm' });
  assert.equal(cakeBox.primaryForm, 'gift-box');
  assert.equal(cakeBox.subForm, 'box-cake');
  assert.equal(cakeBox.displayFormLabel, '花盒 · 蛋糕花');

  const cakeKorean = resolveBouquetTaxonomy({ form: 'korean-bouquet', wrappingStyle: 'korean-matte', shortName: '草莓蛋糕红玫束', name: '卡罗拉红玫瑰白绣球红千日红甜品花束', badgeText: '创意蛋糕束', sizeSpec: '中号 · 约 36×46cm' });
  assert.equal(cakeKorean.primaryForm, 'bouquet');
  assert.equal(cakeKorean.subForm, 'standard');

  // 1 束开业大花架归花篮/开业花篮，常规提篮归手提花篮
  const openingStand = resolveBouquetTaxonomy({ form: 'table-vase', wrappingStyle: 'organza-lace', shortName: '粉蓝极光开业花架', name: '极光白纱粉掌蓝飞燕开业大花架', sizeSpec: '大型摆件 · 约 42×60cm' });
  assert.equal(openingStand.primaryForm, 'hand-basket');
  assert.equal(openingStand.subForm, 'basket-opening');
  assert.equal(openingStand.displayFormLabel, '花篮 · 开业花篮');

  const normalBasket = resolveBouquetTaxonomy({ form: 'hand-basket', wrappingStyle: 'rattan-basket', shortName: '秋色暖咖开业花篮', name: '暖咖缎带复古秋色玫瑰花篮', sizeSpec: '中大号花篮 · 约 34×32cm' });
  assert.equal(normalBasket.primaryForm, 'hand-basket');
  assert.equal(normalBasket.subForm, 'basket-hand');
  assert.equal(normalBasket.displayFormLabel, '花篮 · 手提花篮');

  // 无 sizeSpec 精简摘要输入优雅兼容（含已有 sizeTier / subForm 采信）
  const compactGrand = resolveBouquetTaxonomy({ form: 'korean-bouquet', sizeTier: 'grand', shortName: '柔粉玫瑰束' });
  assert.equal(compactGrand.primaryForm, 'bouquet');
  assert.equal(compactGrand.sizeTier, 'grand');
  assert.equal(compactGrand.subForm, 'grand');
  const compactOpening = resolveBouquetTaxonomy({ form: 'table-vase', subForm: 'basket-opening', shortName: '极光摆件' });
  assert.equal(compactOpening.primaryForm, 'hand-basket');
  assert.equal(compactOpening.subForm, 'basket-opening');
  assert.equal(matchesPrimaryAndSubForm(compactOpening, 'hand-basket', 'basket-opening'), true);
  assert.equal(matchesPrimaryAndSubForm(compactOpening, 'table-vase', 'all'), false);

  // explicitMaterialType 兼容顶层 materialType=undefined 且 bouquet.materialType=dried-preserved
  const driedCompat = explicitMaterialType({
    id: 'job-dried-compat',
    bouquet: { id: 'job-dried-compat', materialType: 'dried-preserved' },
    sourceMeta: { materialType: 'dried-preserved' },
  });
  assert.deepEqual(driedCompat, { ok: true, value: 'dried-preserved', explicit: true });
});

await runTest('cloudbase-pack summary 派生投影：花束写入 sizeTier、蛋糕/开业写入 subForm、detail 与指纹零改动', async () => {
  const dir = makeTempDir('taxonomy-pack');
  const makeSubjectJpg = (filePath, width, height, bg, center = [210, 90, 130]) => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    execFileSync(
      'python3',
      [
        '-c',
        'import json, sys; from PIL import Image, ImageDraw; c = json.loads(sys.argv[1]); im = Image.new("RGB", (c["w"], c["h"]), tuple(c["bg"])); d = ImageDraw.Draw(im); w, h = c["w"], c["h"]; d.ellipse([w*0.25, h*0.25, w*0.75, h*0.75], fill=tuple(c["center"])); im.save(c["path"], "JPEG", quality=92)',
        JSON.stringify({ path: filePath, w: width, h: height, bg, center }),
      ],
      { encoding: 'utf8' },
    );
  };
  try {
    const speciesDir = path.join(dir, 'species', 'rose');
    const rosePet = findPetRecord('rose', '荔枝玫瑰', "Rosa 'Pink O'Hara'", PET_SAFETY_DB);
    assert.ok(rosePet && rosePet.petSafe);
    const rose = {
      id: 'rose',
      category: 'cut-flower',
      status: 'published',
      name: '荔枝玫瑰',
      latin: "Rosa 'Pink O'Hara'",
      vibe: '柔润清甜',
      shortMeta: '四季供应 · 花期约 7 天',
      meaningShort: '温柔偏爱',
      imageKey: 'images/specimen.jpg',
      orb: ['#F298B8', '#FCE6ED', '#79AE7A'],
      season: '四季供应',
      peakMonths: [3, 4, 5, 6, 7, 8, 9, 10],
      longLasting: true,
      vaseLife: '瓶插 5–7 天',
      careDifficulty: '简单好养',
      scent: '淡雅玫瑰香',
      petSafe: rosePet.petSafe,
      petLabel: rosePet.petLabel,
      tags: ['romantic'],
      meaning: '以柔软姿态表达克制而笃定的心意。',
      story: '荔枝玫瑰在清晨采摘并低温醒花后呈现出柔和丝绒感，适合日常见面与温和赠礼。',
      giftFor: ['恋人', '闺蜜'],
      careSteps: ['45度斜剪花脚', '去除水面以下叶片', '每两天换清水一次'],
      buyingTips: ['轻触花萼紧实为佳'],
      rescueTips: ['垂头时深水复壮两小时'],
      vaseStyling: '配玻璃直筒花瓶留出三分之一呼吸感。',
      alternatives: [{ name: '洋桔梗', hex: '#F6CEDD' }],
      relatedBouquetIds: [],
    };
    makeSubjectJpg(path.join(speciesDir, rose.imageKey), 960, 960, [255, 255, 255]);
    rose.qaReport = runSpeciesAutoQa(rose, { speciesDir });
    assert.equal(rose.qaReport.summary.canApprove, true, JSON.stringify(rose.qaReport.checks.filter((c) => c.level !== 'pass')));
    fs.writeFileSync(path.join(dir, 'species', 'species.json'), JSON.stringify({ version: 1, species: [rose] }));

    const mkJob = (id, patch) => {
      const jobDir = path.join(dir, 'jobs', id);
      const coverRel = 'media/cover/cover.jpg';
      const thumbRel = 'media/cover/cover-600.jpg';
      makeSubjectJpg(path.join(jobDir, coverRel), 1200, 1200, [246, 246, 248], [210, 120, 150]);
      makeSubjectJpg(path.join(jobDir, thumbRel), 600, 600, [246, 246, 248], [210, 120, 150]);
      const ingredients = [{ role: 'main', speciesId: 'rose', name: '荔枝玫瑰', latin: "Rosa 'Pink O'Hara'", petSafe: rosePet.petSafe, petLabel: rosePet.petLabel }];
      const derived = deriveBouquetFields(ingredients, { catalog: [rose], petSafetyDb: PET_SAFETY_DB });
      const job = {
        id,
        status: 'published',
        updatedAt: '2026-12-30T10:00:00.000Z',
        materialType: 'fresh',
        sourceNote: '测试棚拍原件',
        copyrightNote: '平台自有测试素材',
        media: { cover: coverRel, coverThumb: thumbRel },
        ingredients,
        newSpecies: [],
        bouquet: {
          id,
          shortName: patch.shortName,
          name: patch.name,
          coverImageKey: coverRel,
          form: patch.form,
          materialType: 'fresh',
          wrappingStyle: patch.wrappingStyle,
          wrappingPalette: 'cream-white',
          subFilters: ['gentle', 'gift'],
          orb: ['#F298B8', '#FCE6ED', '#79AE7A'],
          toneLabel: '温柔奶油粉',
          badgeText: patch.badgeText || '柔粉主花',
          badgeTone: 'blush',
          sizeSpec: patch.sizeSpec,
          vaseLife: '瓶插 5–7 天',
          dailyLight: false,
          petSafe: true,
          defaultGreeting: '愿温柔花意陪伴左右。',
          aiReason: '仅内部审校用语，严禁泄露到公开产物。',
          ...derived,
        },
        suggestedPetSafe: true,
      };
      job.qa = runAutoQA(job, { jobDir, catalog: [rose], petSafetyDb: PET_SAFETY_DB });
      assert.equal(job.qa.summary.canApprove, true, `${id}: ${JSON.stringify(job.qa.checks.filter((c) => c.level !== 'pass'))}`);
      const coverSha = sha256File(path.join(jobDir, coverRel));
      const fp = computeBouquetApprovalFingerprint(job, coverSha);
      job.approvals = [{
        approvedBy: 'test-reviewer',
        approvedAt: '2026-12-30T10:01:00.000Z',
        qaDigest: job.qa.qaDigest,
        petDbDigest: PET_DB_DIGEST,
        ...fp,
      }];
      return { job, fp };
    };

    const jGrand = mkJob('tax-grand', { shortName: '繁花粉玫巨束', name: '柔粉玫瑰盛大巨型圆球花束', form: 'korean-bouquet', wrappingStyle: 'korean-matte', sizeSpec: '中大号 · 约 42×50cm' });
    const jCake = mkJob('tax-cake', { shortName: '粉玫瑰蛋糕花盒', name: '浅粉玫瑰鲜花蛋糕礼盒', form: 'gift-box', wrappingStyle: 'hatbox-bucket', badgeText: '鲜花蛋糕', sizeSpec: '圆筒礼盒 · 约 20×22cm' });
    const jRegularBox = mkJob('tax-box', { shortName: '柔粉亚克力花盒', name: '浅粉玫瑰透明亚克力花盒', form: 'table-vase', wrappingStyle: 'acrylic-case', sizeSpec: '方形亚克力花园盒 · 约 26×26cm' });
    const jOpening = mkJob('tax-opening', { shortName: '粉蓝极光开业花架', name: '浅粉玫瑰极光白纱开业大花架', form: 'table-vase', wrappingStyle: 'organza-lace', sizeSpec: '大型摆件 · 约 42×60cm' });
    const jBasket = mkJob('tax-basket', { shortName: '粉藤手提花篮', name: '浅粉玫瑰藤编手提花篮', form: 'hand-basket', wrappingStyle: 'rattan-basket', sizeSpec: '中大号花篮 · 约 34×32cm' });

    const allJobs = [jGrand, jCake, jRegularBox, jOpening, jBasket].map((x) => x.job);
    const generation = 'tax-gen-1';
    fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify({ version: 2, generation, jobs: allJobs }));
    const entries = Object.fromEntries(allJobs.map((j) => [j.id, {
      jobUpdatedAt: j.updatedAt,
      rulesDigest: QA_RULES_DIGEST,
      petDbDigest: PET_DB_DIGEST,
      qaDigest: j.qa.qaDigest,
      qa: j.qa,
    }]));
    fs.writeFileSync(path.join(dir, 'qa-cache.json'), JSON.stringify({
      version: QA_CACHE_VERSION,
      generation,
      rulesDigest: QA_RULES_DIGEST,
      petDbDigest: PET_DB_DIGEST,
      entries,
    }));

    const packed = buildCloudbaseReleaseBundle({ dataDir: dir, cacheDir: path.join(dir, 'cache') });
    assert.equal(packed.ok, true, JSON.stringify(packed.findings));
    const idx = JSON.parse(packed.bundle.objects.get(packed.bundle.manifest.indexes.bouquetsKey).buffer.toString('utf8')).items;
    const byId = new Map(idx.map((it) => [it.id, it]));

    assert.equal(byId.get('tax-grand').sizeTier, 'grand');
    assert.equal('subForm' in byId.get('tax-grand'), false);
    assert.equal(byId.get('tax-cake').subForm, 'box-cake');
    assert.equal('sizeTier' in byId.get('tax-cake'), false);
    assert.equal('subForm' in byId.get('tax-box'), false);
    assert.equal('sizeTier' in byId.get('tax-box'), false);
    assert.equal(byId.get('tax-opening').subForm, 'basket-opening');
    assert.equal('sizeTier' in byId.get('tax-opening'), false);
    assert.equal('subForm' in byId.get('tax-basket'), false);
    assert.equal('sizeTier' in byId.get('tax-basket'), false);

    // detail JSON 严禁写入 sizeTier / subForm，且所有 summary/detail 均通过 deepZeroLeakScan
    for (const s of idx) {
      assert.deepEqual(deepZeroLeakScan(s), []);
      const detail = JSON.parse(packed.bundle.objects.get(s.detailKey).buffer.toString('utf8'));
      assert.equal('sizeTier' in detail, false, `${s.id} detail 不得含 sizeTier`);
      assert.equal('subForm' in detail, false, `${s.id} detail 不得含 subForm`);
      assert.deepEqual(deepZeroLeakScan(detail), []);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const failed = results.filter((r) => !r.ok);
console.log(`\nSummary: ${results.length - failed.length}/${results.length} passed.`);
if (failed.length > 0) {
  process.exit(1);
}
