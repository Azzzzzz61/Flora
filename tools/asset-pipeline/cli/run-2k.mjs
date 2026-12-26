#!/usr/bin/env node
/**
 * Unified Google Flow Native 2K Bouquet Generator CLI.
 * - Reuses lib/flow-driver.mjs, lib/jsonl-log.mjs, lib/img-check.mjs
 * - Enforces #F6F6F8 studio backdrop + Nano Banana 3 + 1:1 + 2K + High + x1
 * - Single-writer atomic write of waves/W<n>.done.json + logs/run-2k.jsonl + derived progress.json
 * - Exact exit codes: 0 OK, 42 QUOTA (zero retry), 43 AUTH, 44 DOM_MISMATCH, 45 CAPTCHA, 46 3x FAILS
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolveDownloadsDir, resolveShopDir } from '../lib/paths.mjs';
import { createOrcaClient, sleepSync } from '../lib/orca.mjs';
import {
  EXIT_CODES,
  FLOW_SELECTORS,
  buildBouquetStudioPrompt,
  checkAuthAndErrors,
  classifyFlowError,
  countComposerChips,
  createFlowProject,
  dismissNonAssetModals,
  ensureFlowSettings,
  fillPromptSafe,
  gotoProjectGallery,
  listDownloads,
} from '../lib/flow-driver.mjs';
import { appendJsonlEvent, atomicWriteJson, writeDerivedProgress } from '../lib/jsonl-log.mjs';
import { STUDIO_BACKDROP_HEX, batchPrecheck, buildHashIndex, inspectImage } from '../lib/img-check.mjs';
import { validateAgainstSchema } from '../lib/schema-validator.mjs';

const USAGE = `Usage: node tools/asset-pipeline/cli/run-2k.mjs --shop <slug> --wave W1 --page <pageId> [options]

Options:
  --shop <slug>                Shop slug under FLORA_ASSETS_ROOT/shops/<slug>
  --shop-dir <dir>             Override shop directory directly
  --wave <W1..Wn>              Wave identifier (default: W1)
  --page <pageId>              Orca browser page ID (required unless --dry-run)
  --project-url <url>          Reuse existing Flow project URL
  --retake                     Retake mode (backs up existing PNG before replacing)
  --ids <id1,id2,...>          Restrict run to explicit comma-separated draftIds
  --prompt-override-file <f>   Optional JSON map of draftId -> override prompt
  --limit <n>                  Limit items processed in this run
  --force                      Regenerate even if PNG already exists
  --dry-run                    Build prompt plan & precheck existing outputs without browser calls
  --help                       Show this help message
`;

function loadSelectedDrafts(shopDir) {
  const dir = path.join(shopDir, 'drafts-selected');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
}

export function writeWaveDoneManifest({ shopDir, shopSlug, wave, runId, attempt = 1, ids, startedAt, finishedAt, quotaStats }) {
  const outDir = path.join(shopDir, 'generated-2k');
  const existingHashes = buildHashIndex(outDir);
  const targets = ids
    .map((id) => ({ id, path: path.join(outDir, `${id}.png`) }))
    .filter((x) => fs.existsSync(x.path));

  const precheck = batchPrecheck(targets, {
    expectedSize: 2048,
    mode: 'bouquet-2k',
    existingHashes: new Map(), // check uniqueness within wave + disk separately
  });

  // Also check cross-wave duplicates against all other files on disk
  const crossDupIds = new Set(ids);
  for (const [id, hash] of Object.entries(precheck.sha256)) {
    const owner = existingHashes.get(hash);
    if (owner && owner !== id && !crossDupIds.has(owner)) {
      const existing = precheck.autoSuspects.find((s) => s.id === id);
      const reason = `CROSS_WAVE_DUPLICATE_SHA256:${owner}`;
      if (existing) existing.reasons.push(reason);
      else precheck.autoSuspects.push({ id, reasons: [reason], metrics: {} });
    }
  }

  const doneDoc = {
    version: 1,
    runId,
    shop: shopSlug,
    wave,
    attempt,
    ids,
    sha256: precheck.sha256,
    autoSuspects: precheck.autoSuspects,
    startedAt,
    finishedAt,
    quotaStats: {
      totalSubmitted: quotaStats.totalSubmitted || 0,
      initialSubmitted: quotaStats.initialSubmitted || 0,
      retrySubmitted: quotaStats.retrySubmitted || 0,
      retakeSubmitted: quotaStats.retakeSubmitted || 0,
      quotaBlocked: quotaStats.quotaBlocked || 0,
    },
  };

  const check = validateAgainstSchema('wave-done', doneDoc);
  if (!check.ok) {
    throw new Error(`Invalid wave-done manifest: ${check.errors.join('; ')}`);
  }
  const donePath = path.join(shopDir, 'waves', `${wave}.done.json`);
  atomicWriteJson(donePath, doneDoc);
  return { donePath, doneDoc };
}

function convertDownloadToPng(srcPath, dstPath) {
  execFileSync(
    'python3',
    [
      '-c',
      'import sys; from PIL import Image; Image.open(sys.argv[1]).convert("RGB").save(sys.argv[2], "PNG")',
      srcPath,
      dstPath,
    ],
    { encoding: 'utf8' },
  );
}

export function runWave2k({
  shopDir,
  wave = 'W1',
  page = null,
  projectUrl = null,
  retake = false,
  ids = null,
  promptOverrides = {},
  limit = null,
  force = false,
  dryRun = false,
  orcaClient = null,
  downloadsDir = resolveDownloadsDir(),
  sleepImpl = sleepSync,
}) {
  const shopJsonPath = path.join(shopDir, 'shop.json');
  const shopConfig = fs.existsSync(shopJsonPath)
    ? JSON.parse(fs.readFileSync(shopJsonPath, 'utf8'))
    : { slug: path.basename(shopDir), studioBackdropHex: STUDIO_BACKDROP_HEX, brandEraseTerms: [], waveDefs: [] };

  const drafts = loadSelectedDrafts(shopDir);
  const waveDef = (shopConfig.waveDefs || []).find((w) => w.wave === wave) || {
    wave,
    projectName: `Flora-${shopConfig.draftPrefix || shopConfig.slug}-2K-${wave}`,
    startIdx: 0,
    endIdx: drafts.length,
    projectUrl: null,
  };

  let queue;
  if (Array.isArray(ids) && ids.length > 0) {
    const byId = new Map(drafts.map((d) => [d.draftId, d]));
    queue = ids.map((id) => {
      if (!byId.has(id)) throw new Error(`Unknown draftId in --ids: ${id}`);
      return byId.get(id);
    });
  } else {
    queue = drafts.slice(waveDef.startIdx, waveDef.endIdx);
  }

  const outDir = path.join(shopDir, 'generated-2k');
  const backupDir = path.join(outDir, '_replaced-backup');
  const stageDir = path.join(shopDir, 'staging');
  const logPath = path.join(shopDir, 'logs', 'run-2k.jsonl');
  const progressPath = path.join(shopDir, 'progress.json');
  fs.mkdirSync(outDir, { recursive: true });

  const planned = queue.map((d) => ({
    draftId: d.draftId,
    exists: fs.existsSync(path.join(outDir, `${d.draftId}.png`)),
    prompt: buildBouquetStudioPrompt(d, shopConfig, promptOverrides[d.draftId]),
  }));

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      exitCode: EXIT_CODES.OK,
      shop: shopConfig.slug,
      wave,
      backdropHex: STUDIO_BACKDROP_HEX,
      totalInWave: planned.length,
      pendingCount: planned.filter((p) => force || retake || !p.exists).length,
      items: planned,
    };
  }

  if (!page) {
    throw new Error('PAGE_REQUIRED: --page <browserPageId> is required when not in --dry-run');
  }

  const client = orcaClient || createOrcaClient();
  const startedAt = new Date().toISOString();
  const runId = `${shopConfig.slug}-${wave}-${crypto.randomBytes(3).toString('hex')}`;
  const stageManifestPath = path.join(stageDir, 'manifest.json');
  const stageManifest = fs.existsSync(stageManifestPath)
    ? JSON.parse(fs.readFileSync(stageManifestPath, 'utf8'))
    : { items: [] };
  const stageById = new Map((stageManifest.items || []).map((x) => [x.draftId, x]));

  let activeProjectUrl = projectUrl || waveDef.projectUrl || null;
  if (!activeProjectUrl) {
    activeProjectUrl = createFlowProject(page, waveDef.projectName, client, sleepImpl);
    appendJsonlEvent(logPath, {
      event: 'wave_project',
      runId,
      wave,
      projectName: waveDef.projectName,
      projectUrl: activeProjectUrl,
    });
  }

  const pending = queue.filter((d) => force || retake || !fs.existsSync(path.join(outDir, `${d.draftId}.png`)));
  const batch = limit !== null ? pending.slice(0, limit) : pending;

  let consecutiveFails = 0;
  let exitCode = EXIT_CODES.OK;

  for (const draft of batch) {
    const id = draft.draftId;
    const mItem = stageById.get(id);
    const stagedNames = Array.isArray(mItem?.stagedFiles) ? mItem.stagedFiles : [];
    const fullPrompt = buildBouquetStudioPrompt(draft, shopConfig, promptOverrides[id]);

    try {
      gotoProjectGallery(page, activeProjectUrl, client, { sleepImpl });
      checkAuthAndErrors(page, client);
      dismissNonAssetModals(page, client, sleepImpl);
      ensureFlowSettings(page, client, { resolution: '2K', sleepImpl });

      if (stagedNames.length > 0) {
        const missingLocal = stagedNames.filter((s) => !fs.existsSync(path.join(stageDir, s)));
        if (missingLocal.length > 0) {
          throw new Error(`MISSING_STAGED_SLIDE: ${missingLocal.join(', ')}`);
        }
        const uploadSel = FLOW_SELECTORS.uploadMediaButton.join(', ');
        const addSel = FLOW_SELECTORS.addAssetButton.join(', ');
        client.click(page, addSel);
        sleepImpl(600);
        client.upload(page, uploadSel, stagedNames.map((s) => path.join(stageDir, s)));
        sleepImpl(2500);
        client.keypress(page, 'Escape');
        sleepImpl(400);

        const chips = countComposerChips(page, client);
        if (chips !== stagedNames.length) {
          throw new Error(`CHIP_COUNT_MISMATCH: got ${chips}, expected ${stagedNames.length}`);
        }
      }

      fillPromptSafe(page, fullPrompt, client, sleepImpl);
      const genSel = FLOW_SELECTORS.generateButton.join(', ');
      client.click(page, genSel);
      appendJsonlEvent(logPath, {
        event: 'submit',
        runId,
        wave,
        id,
        resolution: '2K',
        submitKind: retake ? 'retake' : 'initial',
      });

      sleepImpl(1500);
      checkAuthAndErrors(page, client);

      // Wait for download appearance
      const dlBefore = listDownloads(downloadsDir);
      const dlSel = FLOW_SELECTORS.downloadButton.join(', ');
      let dlFile = null;
      for (let t = 0; t < 60; t++) {
        sleepImpl(3000);
        checkAuthAndErrors(page, client);
        const generating = client.evalPage(
          page,
          `!!document.querySelector(${JSON.stringify(FLOW_SELECTORS.stopButton.join(', '))})`,
        );
        if (!generating) {
          try {
            client.click(page, dlSel);
          } catch {
            // retry next poll
          }
          sleepImpl(1500);
          const dlNow = listDownloads(downloadsDir);
          for (const [p, info] of dlNow.entries()) {
            const prev = dlBefore.get(p);
            if ((!prev || info.mtimeMs > prev.mtimeMs) && info.size > 100000) {
              dlFile = p;
              break;
            }
          }
          if (dlFile) break;
        }
      }
      if (!dlFile) throw new Error('STALLED_OR_TIMEOUT');

      const outPath = path.join(outDir, `${id}.png`);
      const tmpPath = path.join(outDir, `.${id}.tmp.png`);
      convertDownloadToPng(dlFile, tmpPath);

      const inspected = inspectImage(tmpPath, { expectedSize: 2048, mode: 'bouquet-2k' });
      if (!inspected.ok || inspected.width !== 2048 || inspected.height !== 2048) {
        try { fs.unlinkSync(tmpPath); } catch {}
        throw new Error(`UNEXPECTED_NON_2K_OUTPUT: ${inspected.width}x${inspected.height}`);
      }

      const existingHashes = buildHashIndex(outDir, { excludeId: id });
      if (existingHashes.has(inspected.sha256)) {
        const dupId = existingHashes.get(inspected.sha256);
        try { fs.unlinkSync(tmpPath); } catch {}
        throw new Error(`DUPLICATE_OUTPUT_HASH: matches ${dupId}`);
      }

      if (fs.existsSync(outPath) && (retake || force)) {
        fs.mkdirSync(backupDir, { recursive: true });
        const bp = path.join(backupDir, `${id}.png`);
        if (!fs.existsSync(bp)) fs.copyFileSync(outPath, bp);
      }
      fs.renameSync(tmpPath, outPath);

      consecutiveFails = 0;
      appendJsonlEvent(logPath, {
        event: 'item_done',
        runId,
        wave,
        id,
        width: inspected.width,
        height: inspected.height,
        bytes: inspected.bytes,
        sha256: inspected.sha256,
        corners: inspected.corners,
        suspects: inspected.suspects,
        isRetake: retake,
      });
    } catch (err) {
      const cls = classifyFlowError(err);
      if (cls.code === EXIT_CODES.QUOTA_EXCEEDED) {
        appendJsonlEvent(logPath, { event: 'quota_blocked', runId, wave, id, error: err.message });
        exitCode = EXIT_CODES.QUOTA_EXCEEDED;
        break;
      }
      appendJsonlEvent(logPath, { event: 'item_failed', runId, wave, id, error: err.message });
      if (!cls.retryable) {
        exitCode = cls.code;
        break;
      }
      consecutiveFails += 1;
      if (consecutiveFails >= 3) {
        exitCode = EXIT_CODES.CONSECUTIVE_FAILS;
        break;
      }
    }
  }

  const progress = writeDerivedProgress(logPath, progressPath, {
    shop: shopConfig.slug,
    model: 'Nano Banana 3',
    resolution: '2K',
    backdropHex: STUDIO_BACKDROP_HEX,
  });

  const finishedAt = new Date().toISOString();
  const waveIds = queue.map((d) => d.draftId);
  const { donePath, doneDoc } = writeWaveDoneManifest({
    shopDir,
    shopSlug: shopConfig.slug,
    wave,
    runId,
    attempt: retake ? 2 : 1,
    ids: waveIds,
    startedAt,
    finishedAt,
    quotaStats: progress.quotaStats.byWave[wave] || progress.quotaStats,
  });

  return {
    ok: exitCode === EXIT_CODES.OK,
    exitCode,
    runId,
    wave,
    donePath,
    doneDoc,
    progressPath,
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      shop: { type: 'string' },
      'shop-dir': { type: 'string' },
      wave: { type: 'string', default: 'W1' },
      page: { type: 'string' },
      'project-url': { type: 'string' },
      retake: { type: 'boolean', default: false },
      ids: { type: 'string' },
      'prompt-override-file': { type: 'string' },
      limit: { type: 'string' },
      force: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (!values.shop && !values['shop-dir']) {
    console.error('Error: --shop or --shop-dir is required.\n' + USAGE);
    process.exit(1);
  }
  const shopDir = values['shop-dir'] ? path.resolve(values['shop-dir']) : resolveShopDir(values.shop);
  const overrides = values['prompt-override-file']
    ? JSON.parse(fs.readFileSync(path.resolve(values['prompt-override-file']), 'utf8'))
    : {};
  const ids = values.ids ? values.ids.split(',').map((s) => s.trim()).filter(Boolean) : null;

  const res = runWave2k({
    shopDir,
    wave: values.wave,
    page: values.page || null,
    projectUrl: values['project-url'] || null,
    retake: Boolean(values.retake),
    ids,
    promptOverrides: overrides,
    limit: values.limit !== undefined ? Number(values.limit) : null,
    force: Boolean(values.force),
    dryRun: Boolean(values['dry-run']),
  });
  console.log(JSON.stringify(res, null, 2));
  if (res.exitCode && res.exitCode !== 0) process.exit(res.exitCode);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
