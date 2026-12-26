#!/usr/bin/env node
/**
 * Generate raw Instagram post overview contact sheets (<= 1.5 MB each).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveShopDir } from '../lib/paths.mjs';

const RENDERER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'board-render.py');
export const MAX_BOARD_BYTES = Math.floor(1.5 * 1024 * 1024);

const USAGE = `Usage: node tools/asset-pipeline/cli/overview.mjs --shop <slug> [options]

Options:
  --shop <slug>          Shop slug under FLORA_ASSETS_ROOT/shops/<slug>
  --shop-dir <dir>       Override shop directory directly
  --manifest <file>      Override raw/posts-manifest.json path
  --out-dir <dir>        Override boards/overview/ output directory
  --per-page <n>         Items per sheet (default: 25)
  --cols <n>             Columns per sheet (default: 5)
  --help                 Show this help message
`;

export function buildOverviewBoards({
  shopDir,
  manifestPath = path.join(shopDir, 'raw', 'posts-manifest.json'),
  outDir = path.join(shopDir, 'boards', 'overview'),
  perPage = 25,
  cols = 5,
  title = null,
}) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const list = Array.isArray(manifest) ? manifest : manifest.posts || manifest.items || [];
  const shopName = path.basename(shopDir);

  const items = list.map((p) => {
    const firstSlide = Array.isArray(p.slides) && p.slides.length ? p.slides[0] : null;
    let imgPath = firstSlide?.file || '';
    if (imgPath && !path.isAbsolute(imgPath)) {
      imgPath = path.resolve(path.dirname(manifestPath), imgPath);
    }
    if (!imgPath && p.postDir) {
      imgPath = path.join(p.postDir, 'slide-01.jpg');
    }
    return {
      label: `#${String(p.postIndex || 0).padStart(3, '0')} ${p.postCode || ''}`.trim(),
      badge: `${p.isReel ? 'REEL' : 'PHOTO'} × ${p.slideCount || (p.slides || []).length || 1}`,
      image: imgPath,
      caption1: String(p.caption || '').replace(/\s+/g, ' ').slice(0, 32),
      caption2: p.takenAt ? String(p.takenAt).slice(0, 10) : '',
    };
  });

  const spec = {
    mode: 'overview',
    outDir,
    prefix: `${shopName}-overview-`,
    title: title || `${shopName} Raw Posts Overview`,
    subtitle: `Total ${items.length} posts · max 1.5 MB per board`,
    cols,
    perPage,
    maxBytes: MAX_BOARD_BYTES,
    items,
  };

  const out = execFileSync('python3', [RENDERER], {
    input: JSON.stringify(spec),
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(out.trim());
}

function main() {
  const { values } = parseArgs({
    options: {
      shop: { type: 'string' },
      'shop-dir': { type: 'string' },
      manifest: { type: 'string' },
      'out-dir': { type: 'string' },
      'per-page': { type: 'string', default: '25' },
      cols: { type: 'string', default: '5' },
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
  const res = buildOverviewBoards({
    shopDir,
    manifestPath: values.manifest ? path.resolve(values.manifest) : undefined,
    outDir: values['out-dir'] ? path.resolve(values['out-dir']) : undefined,
    perPage: Number(values['per-page'] || 25),
    cols: Number(values.cols || 5),
  });
  console.log(JSON.stringify(res, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
