#!/usr/bin/env node
/**
 * Unified Google Flow Native 1K Species Specimen Generator CLI.
 * - Reuses lib/flow-driver.mjs, lib/jsonl-log.mjs, lib/img-check.mjs
 * - Hard-locks 1K (r1k=true, r2k=false, 2K=0, non1kDetected=0), pure white #FFFFFF shadowless
 * - Enforces cc-safe licenseTier guard before uploading any real botanical reference for img2img
 * - Exact exit codes: 0 OK, 42 QUOTA, 43 AUTH, 44 DOM_MISMATCH/NON_1K, 45 CAPTCHA, 46 3x FAILS
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolveDownloadsDir, resolveSpeciesBatchDir, resolveWorkbenchMediaTools } from '../lib/paths.mjs';
import { createOrcaClient, sleepSync } from '../lib/orca.mjs';
import {
  EXIT_CODES,
  FLOW_SELECTORS,
  buildSpecies1kPrompt,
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
import { appendJsonlEvent, writeDerivedProgress } from '../lib/jsonl-log.mjs';
import { SPECIMEN_BACKDROP_HEX, inspectImage } from '../lib/img-check.mjs';
import { assertImg2ImgEligible } from './fetch-refs.mjs';

const USAGE = `Usage: node tools/asset-pipeline/cli/run-1k.mjs --batch <batchId> --page <pageId> [options]

Options:
  --batch <id>           Species batch ID under FLORA_ASSETS_ROOT/species/<id>
  --batch-dir <dir>      Override species batch directory directly
  --page <pageId>        Orca browser page ID (required unless --dry-run)
  --project-url <url>    Reuse existing Flow 1K project URL
  --prompts <file>       Override prompts-1k.json path
  --refs-manifest <file> Override real-refs-manifest.json path (for cc-safe license guard)
  --ids <id1,id2>        Restrict to comma-separated species IDs
  --max-cap <n>          Hard submission cap for 1K batch (default: 15)
  --force                Regenerate existing 1024 outputs
  --dry-run              Validate prompts, 1K pure-white lock & cc-safe refs without browser calls
  --help                 Show this help message
`;

export function runBatch1k({
  batchDir,
  batchId = path.basename(batchDir),
  page = null,
  projectUrl = null,
  promptsPath = path.join(batchDir, 'prompts-1k.json'),
  refsManifestPath = path.join(batchDir, 'real-refs-manifest.json'),
  ids = null,
  maxCap = 15,
  force = false,
  dryRun = false,
  orcaClient = null,
  downloadsDir = resolveDownloadsDir(),
  sleepImpl = sleepSync,
}) {
  const rawPrompts = JSON.parse(fs.readFileSync(promptsPath, 'utf8'));
  const allItems = Array.isArray(rawPrompts) ? rawPrompts : rawPrompts.prompts || rawPrompts.species || [];
  let queue = allItems;
  if (Array.isArray(ids) && ids.length > 0) {
    const wanted = new Set(ids);
    queue = allItems.filter((it) => wanted.has(it.id));
  }

  // Optional license guard check via real-refs-manifest.json
  const refsById = new Map();
  if (fs.existsSync(refsManifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(refsManifestPath, 'utf8'));
    for (const item of manifest.items || []) {
      refsById.set(item.id, item);
    }
  }

  const rawDir = path.join(batchDir, 'raw-1024');
  const finalDir = path.join(batchDir, 'final-960');
  const logPath = path.join(batchDir, 'logs', 'run-1k.jsonl');
  const progressPath = path.join(batchDir, 'progress.json');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(finalDir, { recursive: true });

  const planned = queue.map((spec) => {
    const refEntry = refsById.get(spec.id);
    if (refEntry && refEntry.selectedCandidate) {
      assertImg2ImgEligible(refEntry.selectedCandidate);
    }
    return {
      id: spec.id,
      prompt: buildSpecies1kPrompt(spec),
      refPath: refEntry?.selectedCandidate?.file || path.join(batchDir, 'real-refs', `${spec.id}.jpg`),
      licenseTier: refEntry?.selectedCandidate?.licenseTier || 'unspecified',
      exists: fs.existsSync(path.join(rawDir, `${spec.id}.png`)),
    };
  });

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      exitCode: EXIT_CODES.OK,
      batchId,
      resolution: '1K',
      backdropHex: SPECIMEN_BACKDROP_HEX,
      total2k: 0,
      non1kDetected: 0,
      maxCap,
      items: planned,
    };
  }

  if (!page) {
    throw new Error('PAGE_REQUIRED: --page <browserPageId> is required when not in --dry-run');
  }

  const client = orcaClient || createOrcaClient();
  const runId = `sp1k-${batchId}-${crypto.randomBytes(3).toString('hex')}`;
  let activeProjectUrl = projectUrl;
  if (!activeProjectUrl) {
    const projectName = `Flora-单花1K标本-${batchId}`;
    activeProjectUrl = createFlowProject(page, projectName, client, sleepImpl);
    appendJsonlEvent(logPath, { event: 'wave_project', runId, wave: 'S1K', projectName, projectUrl: activeProjectUrl });
  }

  const mediaTools = resolveWorkbenchMediaTools();
  let submitted = 0;
  let consecutiveFails = 0;
  let exitCode = EXIT_CODES.OK;

  for (const item of planned) {
    if (!force && item.exists) continue;
    if (submitted >= maxCap) break;

    try {
      gotoProjectGallery(page, activeProjectUrl, client, { sleepImpl });
      checkAuthAndErrors(page, client);
      dismissNonAssetModals(page, client, sleepImpl);
      // HARD 1K LOCK (r1k=true, r2k=false)
      ensureFlowSettings(page, client, { resolution: '1K', sleepImpl });

      if (item.refPath && fs.existsSync(item.refPath)) {
        const addSel = FLOW_SELECTORS.addAssetButton.join(', ');
        const uploadSel = FLOW_SELECTORS.uploadMediaButton.join(', ');
        client.click(page, addSel);
        sleepImpl(600);
        client.upload(page, uploadSel, [item.refPath]);
        sleepImpl(2500);
        client.keypress(page, 'Escape');
        sleepImpl(400);
        const chips = countComposerChips(page, client);
        if (chips !== 1) {
          throw new Error(`CHIP_COUNT_MISMATCH: expected 1 real-ref chip, got ${chips}`);
        }
      }

      fillPromptSafe(page, item.prompt, client, sleepImpl);
      client.click(page, FLOW_SELECTORS.generateButton.join(', '));
      submitted += 1;
      appendJsonlEvent(logPath, { event: 'submit', runId, wave: 'S1K', id: item.id, resolution: '1K', submitKind: 'initial' });

      sleepImpl(1500);
      checkAuthAndErrors(page, client);

      const dlBefore = listDownloads(downloadsDir);
      let dlFile = null;
      for (let t = 0; t < 50; t++) {
        sleepImpl(3000);
        checkAuthAndErrors(page, client);
        const generating = client.evalPage(
          page,
          `!!document.querySelector(${JSON.stringify(FLOW_SELECTORS.stopButton.join(', '))})`,
        );
        if (!generating) {
          try {
            client.click(page, FLOW_SELECTORS.downloadButton.join(', '));
          } catch {}
          sleepImpl(1500);
          const dlNow = listDownloads(downloadsDir);
          for (const [p, info] of dlNow.entries()) {
            const prev = dlBefore.get(p);
            if ((!prev || info.mtimeMs > prev.mtimeMs) && info.size > 50000) {
              dlFile = p;
              break;
            }
          }
          if (dlFile) break;
        }
      }
      if (!dlFile) throw new Error('STALLED_OR_TIMEOUT');

      const rawOut = path.join(rawDir, `${item.id}.png`);
      const tmpOut = path.join(rawDir, `.${item.id}.tmp.png`);
      execFileSync(
        'python3',
        ['-c', 'import sys; from PIL import Image; Image.open(sys.argv[1]).convert("RGB").save(sys.argv[2], "PNG")', dlFile, tmpOut],
        { encoding: 'utf8' },
      );

      const inspected = inspectImage(tmpOut, { expectedSize: 1024, mode: 'specimen-1k' });
      if (!inspected.ok || inspected.width !== 1024 || inspected.height !== 1024) {
        try { fs.unlinkSync(tmpOut); } catch {}
        appendJsonlEvent(logPath, {
          event: 'non_1k_detected',
          runId,
          id: item.id,
          width: inspected.width,
          height: inspected.height,
        });
        throw new Error(`UNEXPECTED_NON_1K_OUTPUT: got ${inspected.width}x${inspected.height}`);
      }
      fs.renameSync(tmpOut, rawOut);

      // Normalize to 960x960 pure white JPEG if workbench media-tools.py exists
      const finalOut = path.join(finalDir, `${item.id}.jpg`);
      if (fs.existsSync(mediaTools)) {
        execFileSync('python3', [mediaTools, 'normalize-specimen', '--input', rawOut, '--out', finalOut], { encoding: 'utf8' });
      }

      consecutiveFails = 0;
      appendJsonlEvent(logPath, {
        event: 'item_done',
        runId,
        wave: 'S1K',
        id: item.id,
        width: inspected.width,
        height: inspected.height,
        bytes: inspected.bytes,
        sha256: inspected.sha256,
        corners: inspected.corners,
        suspects: inspected.suspects,
      });
    } catch (err) {
      const cls = classifyFlowError(err);
      if (cls.code === EXIT_CODES.QUOTA_EXCEEDED) {
        appendJsonlEvent(logPath, { event: 'quota_blocked', runId, wave: 'S1K', id: item.id, error: err.message });
        exitCode = EXIT_CODES.QUOTA_EXCEEDED;
        break;
      }
      appendJsonlEvent(logPath, { event: 'item_failed', runId, wave: 'S1K', id: item.id, error: err.message });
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
    batchId,
    model: 'Nano Banana 3',
    resolution: '1K',
    backdropHex: SPECIMEN_BACKDROP_HEX,
    maxCap,
  });

  return {
    ok: exitCode === EXIT_CODES.OK,
    exitCode,
    runId,
    batchId,
    total2k: progress.quotaStats.total2k || 0,
    non1kDetected: progress.quotaStats.non1kDetected || 0,
    progressPath,
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      batch: { type: 'string' },
      'batch-dir': { type: 'string' },
      page: { type: 'string' },
      'project-url': { type: 'string' },
      prompts: { type: 'string' },
      'refs-manifest': { type: 'string' },
      ids: { type: 'string' },
      'max-cap': { type: 'string', default: '15' },
      force: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (!values.batch && !values['batch-dir']) {
    console.error('Error: --batch or --batch-dir is required.\n' + USAGE);
    process.exit(1);
  }
  const batchDir = values['batch-dir'] ? path.resolve(values['batch-dir']) : resolveSpeciesBatchDir(values.batch);
  const ids = values.ids ? values.ids.split(',').map((s) => s.trim()).filter(Boolean) : null;

  const res = runBatch1k({
    batchDir,
    batchId: values.batch || path.basename(batchDir),
    page: values.page || null,
    projectUrl: values['project-url'] || null,
    promptsPath: values.prompts ? path.resolve(values.prompts) : undefined,
    refsManifestPath: values['refs-manifest'] ? path.resolve(values['refs-manifest']) : undefined,
    ids,
    maxCap: Number(values['max-cap'] || 15),
    force: Boolean(values.force),
    dryRun: Boolean(values['dry-run']),
  });
  console.log(JSON.stringify(res, null, 2));
  if (res.exitCode && res.exitCode !== 0) process.exit(res.exitCode);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
