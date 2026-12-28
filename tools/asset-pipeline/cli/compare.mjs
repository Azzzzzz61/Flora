#!/usr/bin/env node
/**
 * Generate 3-column species comparison board (real-ref | shop-crop | final-960) <= 1.5 MB.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveSpeciesBatchDir } from '../lib/paths.mjs';

const RENDERER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'board-render.py');
export const MAX_BOARD_BYTES = Math.floor(1.5 * 1024 * 1024);

const USAGE = `Usage: node tools/asset-pipeline/cli/compare.mjs --batch <batchId> [options]

Options:
  --batch <id>           Species batch ID under FLORA_ASSETS_ROOT/species/batches/<id> (legacy fallback: species/<id>)
  --batch-dir <dir>      Override species batch directory directly
  --prompts <file>       Override prompts-1k.json path
  --out <file>           Override comparison JPEG output path
  --help                 Show this help message
`;

export function buildSpeciesCompareBoard({
  batchDir,
  promptsPath = path.join(batchDir, 'prompts-1k.json'),
  outPath = path.join(batchDir, `_compare-${path.basename(batchDir)}.jpg`),
}) {
  const raw = JSON.parse(fs.readFileSync(promptsPath, 'utf8'));
  const list = Array.isArray(raw) ? raw : raw.prompts || raw.species || [];
  const realDir = path.join(batchDir, 'real-refs');
  const cropDir = path.join(batchDir, '_shop-crops');
  const finalDir = path.join(batchDir, 'final-960');

  const rows = list.map((item) => {
    const id = item.id;
    const findFirst = (dir) => {
      for (const ext of ['.jpg', '.jpeg', '.png', '.webp']) {
        const p = path.join(dir, `${id}${ext}`);
        if (fs.existsSync(p)) return p;
      }
      return '';
    };
    return {
      id,
      nameZh: item.nameZh || item.name || id,
      latin: item.latin || '',
      meta: `1K -> 960x960 #FFFFFF`,
      realRef: findFirst(realDir),
      shopCrop: findFirst(cropDir),
      final960: findFirst(finalDir),
    };
  });

  const spec = {
    mode: 'compare',
    outPath,
    title: `${path.basename(batchDir)} Species 3-Column Compare (Real Ref | Shop Crop | Final 960)`,
    maxBytes: MAX_BOARD_BYTES,
    rows,
  };

  const rendered = JSON.parse(
    execFileSync('python3', [RENDERER], {
      input: JSON.stringify(spec),
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    }).trim(),
  );
  return { ok: true, outPath, boards: rendered.boards || [] };
}

function main() {
  const { values } = parseArgs({
    options: {
      batch: { type: 'string' },
      'batch-dir': { type: 'string' },
      prompts: { type: 'string' },
      out: { type: 'string' },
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
  const res = buildSpeciesCompareBoard({
    batchDir,
    promptsPath: values.prompts ? path.resolve(values.prompts) : undefined,
    outPath: values.out ? path.resolve(values.out) : undefined,
  });
  console.log(JSON.stringify(res, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
