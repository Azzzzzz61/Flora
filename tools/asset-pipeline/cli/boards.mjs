#!/usr/bin/env node
/**
 * Generate Stage-1 review boards (kept / overflow / rejected) <= 1.5 MB each.
 */
import { bouquetFormOf, FORM_LABEL_MAP } from '../../../workbench/shared/catalog-algo.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveShopDir } from '../lib/paths.mjs';

const RENDERER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'board-render.py');
export const MAX_BOARD_BYTES = Math.floor(1.5 * 1024 * 1024);

const USAGE = `Usage: node tools/asset-pipeline/cli/boards.mjs --shop <slug> [options]

Options:
  --shop <slug>          Shop slug
  --shop-dir <dir>       Override shop directory
  --out-dir <dir>        Override boards/review/ output directory
  --per-page <n>         Items per board (default: 25)
  --help                 Show this help message
`;

function loadDraftDir(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
}

function findImageForBouquet(b, shopDir, postByIdx) {
  const stageManifestPath = path.join(shopDir, 'staging', 'manifest.json');
  if (fs.existsSync(stageManifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(stageManifestPath, 'utf8'));
    const entry = (manifest.items || []).find((x) => x.draftId === b.draftId);
    if (entry && Array.isArray(entry.stagedFiles) && entry.stagedFiles.length > 0) {
      const stagedPath = path.join(shopDir, 'staging', entry.stagedFiles[0]);
      if (fs.existsSync(stagedPath)) return stagedPath;
    }
  }
  const ref = Array.isArray(b.genSlides) ? b.genSlides[0] : null;
  const pIdx = typeof ref === 'object' ? ref.postIndex || ref.post || b.postIndex : b.postIndex;
  const slideNum = typeof ref === 'object' ? ref.slide || 1 : typeof ref === 'number' ? ref : 1;
  const post = postByIdx.get(pIdx);
  if (post && Array.isArray(post.slides)) {
    const sl = post.slides.find((s) => s.index === slideNum) || post.slides[0];
    if (sl?.file) return sl.file;
  }
  return '';
}

function renderSection(spec) {
  const out = execFileSync('python3', [RENDERER], {
    input: JSON.stringify(spec),
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(out.trim()).boards || [];
}

export function buildReviewBoards({
  shopDir,
  outDir = path.join(shopDir, 'boards', 'review'),
  perPage = 25,
}) {
  const shopJsonPath = path.join(shopDir, 'shop.json');
  const shopCfg = fs.existsSync(shopJsonPath) ? JSON.parse(fs.readFileSync(shopJsonPath, 'utf8')) : {};
  const prefix = shopCfg.draftPrefix || path.basename(shopDir);

  const manifestPath = path.join(shopDir, 'raw', 'posts-manifest.json');
  const postByIdx = new Map();
  if (fs.existsSync(manifestPath)) {
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const list = Array.isArray(raw) ? raw : raw.posts || [];
    for (const p of list) postByIdx.set(p.postIndex, p);
  }

  const selected = loadDraftDir(path.join(shopDir, 'drafts-selected'));
  const overflow = loadDraftDir(path.join(shopDir, 'drafts-overflow'));
  const rejectedPath = path.join(shopDir, 'rejected.json');
  const rejected = fs.existsSync(rejectedPath)
    ? (JSON.parse(fs.readFileSync(rejectedPath, 'utf8')).rejectedPosts || [])
    : [];

  const allBoards = { kept: [], overflow: [], rejected: [] };

  if (selected.length) {
    allBoards.kept = renderSection({
      mode: 'review',
      outDir,
      prefix: `${prefix}-kept-`,
      title: `${shopCfg.igHandle || prefix} Selected Bouquets`,
      subtitle: `${selected.length} kept bouquets · max 1.5 MB per board`,
      cols: 5,
      perPage,
      headerBg: [242, 248, 244],
      maxBytes: MAX_BOARD_BYTES,
      items: selected.map((b) => ({
        label: b.draftId,
        badge: `${b.materialType} · ${FORM_LABEL_MAP[bouquetFormOf(b)] || ''} · ${b.wrappingPalette}`,
        image: findImageForBouquet(b, shopDir, postByIdx),
        caption1: b.shortName,
        caption2: `${b.petSafe ? '养宠友好' : '高处摆放'} · ${b.clusterKey}`,
      })),
    });
  }

  if (overflow.length) {
    allBoards.overflow = renderSection({
      mode: 'review',
      outDir,
      prefix: `${prefix}-overflow-`,
      title: `${shopCfg.igHandle || prefix} Overflow Archive`,
      subtitle: `${overflow.length} anti-fatigue overflow bouquets`,
      cols: 5,
      perPage,
      headerBg: [255, 248, 232],
      maxBytes: MAX_BOARD_BYTES,
      items: overflow.map((b) => ({
        label: b.draftId,
        badge: `${FORM_LABEL_MAP[bouquetFormOf(b)] || ''} · ${b.wrappingPalette}`,
        image: findImageForBouquet(b, shopDir, postByIdx),
        caption1: b.shortName,
        caption2: b.precheckReason || 'anti-fatigue overflow',
      })),
    });
  }

  if (rejected.length) {
    allBoards.rejected = renderSection({
      mode: 'review',
      outDir,
      prefix: `${prefix}-rejected-`,
      title: `${shopCfg.igHandle || prefix} Rejected Posts`,
      subtitle: `${rejected.length} rejected posts`,
      cols: 5,
      perPage,
      headerBg: [253, 242, 244],
      maxBytes: MAX_BOARD_BYTES,
      items: rejected.map((r) => {
        const post = postByIdx.get(r.postIndex);
        const img = post?.slides?.[0]?.file || '';
        return {
          label: `#${String(r.postIndex || 0).padStart(3, '0')} ${r.postCode || ''}`.trim(),
          badge: r.reasonCode || 'rejected',
          image: img,
          caption1: r.reason || '',
          caption2: r.isReel ? 'REEL' : 'PHOTO',
        };
      }),
    });
  }

  return { ok: true, outDir, boards: allBoards };
}

function main() {
  const { values } = parseArgs({
    options: {
      shop: { type: 'string' },
      'shop-dir': { type: 'string' },
      'out-dir': { type: 'string' },
      'per-page': { type: 'string', default: '25' },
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
  const res = buildReviewBoards({
    shopDir,
    outDir: values['out-dir'] ? path.resolve(values['out-dir']) : undefined,
    perPage: Number(values['per-page'] || 25),
  });
  console.log(JSON.stringify(res, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
