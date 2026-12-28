#!/usr/bin/env node
/**
 * Unified deterministic Stage-1 verifier (0-error gate before Flow 2K).
 * Validates shop.json, drafts-selected/ + drafts-overflow/, zero count/quantity
 * keys & numeric expressions, 3-tier materialType + artificial isolation,
 * plushiePlacement boundary, #F6F6F8 backdrop lock, ad-law & brandEraseTerms
 * non-leakage, 2x2 cluster caps, and <= 1.5 MB review boards.
 */
import { normalizeBouquetRecord } from '../../../workbench/shared/catalog-algo.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolveShopDir } from '../lib/paths.mjs';
import {
  NUMERIC_QTY_REGEX,
  findForbiddenQuantityKeys,
  validateAgainstSchema,
} from '../lib/schema-validator.mjs';
import { STUDIO_BACKDROP_HEX } from '../lib/img-check.mjs';

const AD_LAW_REGEX =
  /最佳|绝对|第一|顶级|最美|唯一|极致|完美|最好|最强|极品|全网最低|国家级|世界级|无毒无害|完全无毒|百分百|100%|可食用/g;
const PLUSHIE_NAME_REGEX = /玩偶|公仔|小熊|毛绒|熊仔|布偶|plush|teddy|bear|doll/i;
const MAX_BOARD_BYTES = Math.floor(1.5 * 1024 * 1024);

const USAGE = `Usage: node tools/asset-pipeline/cli/stage1-verify.mjs --shop <slug> [options]

Options:
  --shop <slug>          Shop slug under FLORA_ASSETS_ROOT/shops/<slug>
  --shop-dir <dir>       Override shop directory directly
  --max-variants <n>     Override max kept variants per cluster
  --json                 Output structured JSON report
  --help                 Show this help message
`;

function loadDraftDir(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
    .sort()
    .map((f) => ({
      file: f,
      data: normalizeBouquetRecord(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))),
    }));
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function verifyStage1({ shopDir, maxVariants = null }) {
  const errors = [];
  const checks = [];
  const fail = (code, msg) => errors.push({ code, message: msg });
  const pass = (code, msg) => checks.push({ code, message: msg });

  const shopJsonPath = path.join(shopDir, 'shop.json');
  let shopConfig = null;
  if (!fs.existsSync(shopJsonPath)) {
    fail('SHOP_JSON_MISSING', `Missing shop.json at ${shopJsonPath}`);
  } else {
    shopConfig = JSON.parse(fs.readFileSync(shopJsonPath, 'utf8'));
    const shopCheck = validateAgainstSchema('shop', shopConfig);
    if (!shopCheck.ok) {
      for (const e of shopCheck.errors) fail('SHOP_SCHEMA', e);
    } else {
      pass('SHOP_SCHEMA', `shop.json valid (${shopConfig.slug}, backdrop=${shopConfig.studioBackdropHex})`);
    }
  }

  const variantCap = maxVariants ?? shopConfig?.maxVariantsPerCluster ?? 3;
  const brandTerms = (shopConfig?.brandEraseTerms || []).filter(Boolean);
  const brandRegex = brandTerms.length
    ? new RegExp(brandTerms.map(escapeRegExp).join('|'), 'gi')
    : null;

  const selectedEntries = loadDraftDir(path.join(shopDir, 'drafts-selected'));
  const overflowEntries = loadDraftDir(path.join(shopDir, 'drafts-overflow'));
  const allEntries = [...selectedEntries, ...overflowEntries];

  if (allEntries.length === 0) {
    fail('NO_DRAFTS', 'No draft JSON files found in drafts-selected/ or drafts-overflow/');
  }

  const seenIds = new Set();
  const clusterCounts = new Map();

  for (const { file, data: b } of allEntries) {
    const id = b.draftId || file;
    if (seenIds.has(id)) {
      fail('DUPLICATE_DRAFT_ID', `Duplicate draftId: ${id}`);
    }
    seenIds.add(id);

    const schemaRes = validateAgainstSchema('draft', b);
    if (!schemaRes.ok) {
      for (const e of schemaRes.errors) fail('DRAFT_SCHEMA', `${id}: ${e}`);
    }

    const forbiddenKeys = findForbiddenQuantityKeys(b);
    for (const hit of forbiddenKeys) {
      fail('FORBIDDEN_QTY_KEY', `${id}: forbidden key ${hit}`);
    }

    const copyFields = [
      ['shortName', b.shortName],
      ['name', b.name],
      ['stemsSummary', b.stemsSummary],
      ['recipeSummary.main', b.recipeSummary?.main],
      ['recipeSummary.secondary', b.recipeSummary?.secondary],
      ['recipeSummary.foliage', b.recipeSummary?.foliage],
      ['defaultGreeting', b.defaultGreeting],
      ['aiReason', b.aiReason],
      ['visualNotes', b.visualNotes],
    ];

    for (const [field, val] of copyFields) {
      if (typeof val !== 'string' || !val) continue;
      if (NUMERIC_QTY_REGEX.test(val)) {
        fail('NUMERIC_QTY_TEXT', `${id}.${field} contains numeric quantity expression: "${val}"`);
      }
      const adHits = val.match(AD_LAW_REGEX);
      if (adHits) {
        fail('AD_LAW_WORD', `${id}.${field} hit ad-law words: ${[...new Set(adHits)].join(',')}`);
      }
      if (brandRegex) {
        const brandHits = val.match(brandRegex);
        if (brandHits) {
          fail('BRAND_LEAK', `${id}.${field} leaked brand term: ${[...new Set(brandHits)].join(',')}`);
        }
      }
    }

    if (b.plushiePlacement === 'detached') {
      if (PLUSHIE_NAME_REGEX.test(b.shortName || '') || PLUSHIE_NAME_REGEX.test(b.name || '')) {
        fail('DETACHED_PLUSHIE_TITLE', `${id}: detached plushie must not appear in shortName/name`);
      }
    }

    if (b.studioPrompt && !String(b.studioPrompt).includes(STUDIO_BACKDROP_HEX)) {
      fail('BACKDROP_MISMATCH', `${id}: studioPrompt must lock backdrop ${STUDIO_BACKDROP_HEX}`);
    }
  }

  for (const { data: b } of selectedEntries) {
    const ck = b.clusterKey || 'unknown';
    clusterCounts.set(ck, (clusterCounts.get(ck) || 0) + 1);
  }
  for (const [ck, count] of clusterCounts.entries()) {
    if (count > variantCap) {
      fail('CLUSTER_CAP_EXCEEDED', `Cluster ${ck} has ${count} selected items > cap ${variantCap}`);
    }
  }

  // Optional board size check (<= 1.5 MB)
  const boardDirs = [
    path.join(shopDir, 'boards', 'review'),
    path.join(shopDir, '_review-boards'),
  ];
  let boardFilesChecked = 0;
  for (const bd of boardDirs) {
    if (!fs.existsSync(bd)) continue;
    for (const f of fs.readdirSync(bd)) {
      if (!/\.(jpe?g|png)$/i.test(f) || f.startsWith('.')) continue;
      const sz = fs.statSync(path.join(bd, f)).size;
      boardFilesChecked += 1;
      if (sz === 0 || sz > MAX_BOARD_BYTES) {
        fail('BOARD_SIZE_LIMIT', `${path.join(bd, f)} size ${sz}B exceeds limit ${MAX_BOARD_BYTES}B or empty`);
      }
    }
  }

  if (errors.length === 0) {
    pass('ALL_DRAFTS_VALID', `Verified ${selectedEntries.length} selected + ${overflowEntries.length} overflow drafts, 0 errors`);
  }

  return {
    ok: errors.length === 0,
    shopDir,
    selectedCount: selectedEntries.length,
    overflowCount: overflowEntries.length,
    clusterCount: clusterCounts.size,
    boardFilesChecked,
    errorCount: errors.length,
    errors,
    checks,
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      shop: { type: 'string' },
      'shop-dir': { type: 'string' },
      'max-variants': { type: 'string' },
      json: { type: 'boolean', default: false },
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
  const report = verifyStage1({
    shopDir,
    maxVariants: values['max-variants'] ? Number(values['max-variants']) : null,
  });

  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const c of report.checks) console.log(`[PASS] ${c.code}: ${c.message}`);
    for (const e of report.errors) console.error(`[FAIL] ${e.code}: ${e.message}`);
    console.log(`STATUS: ${report.ok ? 'PASS (0 errors)' : `FAIL (${report.errorCount} errors)`}`);
  }

  if (!report.ok) process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
