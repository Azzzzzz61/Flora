#!/usr/bin/env node
/**
 * Generate side-by-side (ORIG vs 2K Studio) QA comparison boards (<= 1.5 MB each).
 * Supports reading waves/W<n>.done.json and emitting a schema-valid waves/W<n>.qa.json skeleton.
 */
import { bouquetFormOf, FORM_LABEL_MAP } from '../../../workbench/shared/catalog-algo.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveShopDir } from '../lib/paths.mjs';
import { atomicWriteJson } from '../lib/jsonl-log.mjs';
import { validateAgainstSchema } from '../lib/schema-validator.mjs';

const RENDERER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'board-render.py');
export const MAX_BOARD_BYTES = Math.floor(1.5 * 1024 * 1024);

const USAGE = `Usage: node tools/asset-pipeline/cli/qa-board.mjs --shop <slug> --wave W1 [options]

Options:
  --shop <slug>          Shop slug
  --shop-dir <dir>       Override shop directory
  --wave <W1..Wn>        Wave identifier (reads waves/W<n>.done.json if present)
  --done-file <file>     Override waves/W<n>.done.json path
  --qa-out <file>        Override waves/W<n>.qa.json output skeleton path
  --gen-dir <dir>        Override generated-2k directory (also checks _generated-2k)
  --out-dir <dir>        Override boards/qa directory
  --per-page <n>         Pairs per board (default: 21)
  --cols <n>             Pair columns per board (default: 3)
  --no-qa-skeleton       Skip writing waves/W<n>.qa.json skeleton
  --help                 Show this help message
`;

function resolveGenDir(shopDir, explicit) {
  if (explicit) return path.resolve(explicit);
  const modern = path.join(shopDir, 'generated-2k');
  if (fs.existsSync(modern)) return modern;
  const legacy = path.join(shopDir, '_generated-2k');
  if (fs.existsSync(legacy)) return legacy;
  return modern;
}

export function buildQaBoards({
  shopDir,
  wave = 'W1',
  doneFile = path.join(shopDir, 'waves', `${wave}.done.json`),
  qaOut = path.join(shopDir, 'waves', `${wave}.qa.json`),
  genDir = null,
  outDir = path.join(shopDir, 'boards', 'qa'),
  perPage = 21,
  cols = 3,
  writeQaSkeleton = true,
}) {
  const actualGenDir = resolveGenDir(shopDir, genDir);
  const draftsDir = path.join(shopDir, 'drafts-selected');
  const stageDir = path.join(shopDir, 'staging');
  const stageManifestPath = path.join(stageDir, 'manifest.json');
  const stageManifest = fs.existsSync(stageManifestPath)
    ? JSON.parse(fs.readFileSync(stageManifestPath, 'utf8'))
    : { items: [] };
  const stageById = new Map((stageManifest.items || []).map((x) => [x.draftId, x]));

  let doneDoc = null;
  if (fs.existsSync(doneFile)) {
    doneDoc = JSON.parse(fs.readFileSync(doneFile, 'utf8'));
  }

  const draftById = new Map();
  if (fs.existsSync(draftsDir)) {
    for (const f of fs.readdirSync(draftsDir).filter((n) => n.endsWith('.json') && !n.startsWith('.'))) {
      const d = JSON.parse(fs.readFileSync(path.join(draftsDir, f), 'utf8'));
      draftById.set(d.draftId, d);
    }
  }

  const ids = doneDoc?.ids?.length
    ? doneDoc.ids
    : [...draftById.keys()].sort().filter((id) => fs.existsSync(path.join(actualGenDir, `${id}.png`)));

  const suspectSet = new Set((doneDoc?.autoSuspects || []).map((s) => s.id));
  const pairs = ids.map((id, idx) => {
    const d = draftById.get(id) || {};
    const m = stageById.get(id) || {};
    const refFile = Array.isArray(m.stagedFiles) && m.stagedFiles.length ? path.join(stageDir, m.stagedFiles[0]) : '';
    const genFile = path.join(actualGenDir, `${id}.png`);
    const isSuspect = suspectSet.has(id);
    return {
      id,
      suspect: isSuspect,
      header: `#${String(idx + 1).padStart(3, '0')} ${id} · ${d.shortName || ''} [${FORM_LABEL_MAP[bouquetFormOf(d)] || ''}]${isSuspect ? ' [SUSPECT]' : ''}`,
      origImage: refFile,
      genImage: genFile,
      genBadge: isSuspect ? 'SUSPECT' : '2K OK',
    };
  });

  const shopName = path.basename(shopDir);
  const spec = {
    mode: 'qa',
    outDir,
    prefix: `qa-${shopName}-${wave}-`,
    title: `${shopName} ${wave} QA (${pairs.length} pairs, ${suspectSet.size} autoSuspects)`,
    cols,
    perPage,
    maxBytes: MAX_BOARD_BYTES,
    pairs,
  };

  const rendered = JSON.parse(
    execFileSync('python3', [RENDERER], {
      input: JSON.stringify(spec),
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    }).trim(),
  );

  const boardRelPaths = (rendered.boards || []).map((b) => path.relative(shopDir, b.path).replace(/\\/g, '/'));

  let qaSkeleton = null;
  if (writeQaSkeleton) {
    qaSkeleton = {
      version: 1,
      runId: doneDoc?.runId || `${shopName}-${wave}-manual`,
      wave,
      pass: [],
      retake: [],
      pendingReviewIds: ids,
      autoSuspectIds: [...suspectSet],
      boards: boardRelPaths,
      reviewedAt: null,
    };
    const check = validateAgainstSchema('wave-qa', qaSkeleton);
    if (!check.ok) {
      throw new Error(`Generated wave-qa skeleton failed validation: ${check.errors.join('; ')}`);
    }
    atomicWriteJson(qaOut, qaSkeleton);
  }

  return {
    ok: true,
    wave,
    pairCount: pairs.length,
    suspectCount: suspectSet.size,
    boards: rendered.boards || [],
    qaSkeletonPath: writeQaSkeleton ? qaOut : null,
    qaSkeleton,
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      shop: { type: 'string' },
      'shop-dir': { type: 'string' },
      wave: { type: 'string', default: 'W1' },
      'done-file': { type: 'string' },
      'qa-out': { type: 'string' },
      'gen-dir': { type: 'string' },
      'out-dir': { type: 'string' },
      'per-page': { type: 'string', default: '21' },
      cols: { type: 'string', default: '3' },
      'no-qa-skeleton': { type: 'boolean', default: false },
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
  const res = buildQaBoards({
    shopDir,
    wave: values.wave,
    doneFile: values['done-file'] ? path.resolve(values['done-file']) : undefined,
    qaOut: values['qa-out'] ? path.resolve(values['qa-out']) : undefined,
    genDir: values['gen-dir'] ? path.resolve(values['gen-dir']) : undefined,
    outDir: values['out-dir'] ? path.resolve(values['out-dir']) : undefined,
    perPage: Number(values['per-page'] || 21),
    cols: Number(values.cols || 3),
    writeQaSkeleton: !values['no-qa-skeleton'],
  });
  console.log(JSON.stringify(res, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
