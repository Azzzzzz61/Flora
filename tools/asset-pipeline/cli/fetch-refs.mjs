#!/usr/bin/env node
/**
 * Unified real botanical photo reference fetcher + local cache deduplicator +
 * licenseTier guard (cc-safe vs commercial-ref-only).
 *
 * Copyright hard rule:
 * - Only `cc-safe` (CC0 / Public Domain / CC-BY / CC-BY-SA) images may enter
 *   1K img2img generation!
 * - `commercial-ref-only` (All Rights Reserved, NC/ND, commercial stock, shop crops)
 *   are strictly blocked from img2img input via assertImg2ImgEligible().
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolveAssetsRoot, resolveSpeciesBatchDir } from '../lib/paths.mjs';
import { atomicWriteJson } from '../lib/jsonl-log.mjs';
import { sha256File } from '../lib/img-check.mjs';

export const LICENSE_TIERS = Object.freeze({
  CC_SAFE: 'cc-safe',
  COMMERCIAL_REF_ONLY: 'commercial-ref-only',
});

const CC_SAFE_LICENSE_RE =
  /\b(cc0|cc-zero|public\s*domain|pd-|cc[\s-]*by(?:[\s-]*sa)?(?:\s*\d(?:\.\d)?)?)\b/i;
const COMMERCIAL_RESTRICTED_RE =
  /\b(all\s*rights\s*reserved|non-?commercial|cc[\s-]*by[\s-]*nc|cc[\s-]*by[\s-]*nd|nc-sa|nc-nd|copyrighted|editorial\s*use\s*only|shutterstock|getty|alamy|istock|adobe\s*stock|commercial-ref-only)\b/i;

const USAGE = `Usage: node tools/asset-pipeline/cli/fetch-refs.mjs --batch <batchId> [options]

Options:
  --batch <id>           Species batch ID under FLORA_ASSETS_ROOT/species/batches/<id> (legacy fallback: species/<id>)
  --batch-dir <dir>      Override species batch directory directly
  --prompts <file>       Override prompts-1k.json path
  --cache-dir <dir>      Override local reference cache dir (default: <assetsRoot>/_ref-cache)
  --assert-img2img <f>   Offline gate: verify every entry in real-refs-manifest.json is cc-safe
  --offline              Do not make network requests; only validate/dedupe local cache & manifest
  --help                 Show this help message
`;

/**
 * Classify a license string + source into 'cc-safe' or 'commercial-ref-only'.
 * Fail-closed: unknown or NC/ND licenses default to 'commercial-ref-only'.
 */
export function classifyLicenseTier(licenseText, sourceName = '') {
  const combined = `${String(licenseText || '')} ${String(sourceName || '')}`.trim();
  if (!combined) return LICENSE_TIERS.COMMERCIAL_REF_ONLY;
  if (COMMERCIAL_RESTRICTED_RE.test(combined)) {
    return LICENSE_TIERS.COMMERCIAL_REF_ONLY;
  }
  if (CC_SAFE_LICENSE_RE.test(combined)) {
    return LICENSE_TIERS.CC_SAFE;
  }
  return LICENSE_TIERS.COMMERCIAL_REF_ONLY;
}

/**
 * Hard guard: refuses any non-cc-safe image from entering img2img generation.
 */
export function assertImg2ImgEligible(refRecord) {
  if (!refRecord || typeof refRecord !== 'object') {
    throw new Error('COMMERCIAL_REF_BLOCKED: missing reference metadata');
  }
  const tier =
    refRecord.licenseTier ||
    classifyLicenseTier(refRecord.license || refRecord.licenseShortName || '', refRecord.source || '');
  if (tier !== LICENSE_TIERS.CC_SAFE) {
    throw new Error(
      `COMMERCIAL_REF_BLOCKED: "${refRecord.title || refRecord.file || refRecord.id || 'unknown'}" has licenseTier="${tier}" (only "${LICENSE_TIERS.CC_SAFE}" is allowed for img2img input)`,
    );
  }
  return true;
}

/**
 * Local cache store deduplicating downloaded botanical references by URL and SHA-256.
 */
export function storeRefInCache({ cacheDir, sourceUrl, bytes, ext = '.jpg', license = '', source = 'wikimedia-commons' }) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const indexPath = path.join(cacheDir, 'cache-index.json');
  const index = fs.existsSync(indexPath)
    ? JSON.parse(fs.readFileSync(indexPath, 'utf8'))
    : { version: 1, byUrl: {}, bySha256: {} };

  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const licenseTier = classifyLicenseTier(license, source);

  if (index.bySha256[sha256] && fs.existsSync(index.bySha256[sha256].file)) {
    const existing = index.bySha256[sha256];
    if (sourceUrl) index.byUrl[sourceUrl] = sha256;
    atomicWriteJson(indexPath, index);
    return { ...existing, deduplicated: true, licenseTier };
  }

  const safeExt = /^\.[a-z0-9]{2,5}$/i.test(ext) ? ext.toLowerCase() : '.jpg';
  const filePath = path.join(cacheDir, `${sha256.slice(0, 16)}${safeExt}`);
  fs.writeFileSync(filePath, bytes);
  const record = {
    sha256,
    file: filePath,
    bytes: bytes.length,
    sourceUrl: sourceUrl || null,
    source,
    license,
    licenseTier,
    cachedAt: new Date().toISOString(),
  };
  index.bySha256[sha256] = record;
  if (sourceUrl) index.byUrl[sourceUrl] = sha256;
  atomicWriteJson(indexPath, index);
  return { ...record, deduplicated: false };
}

export function validateRefsManifestForImg2Img(manifestPath) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const items = Array.isArray(manifest.items) ? manifest.items : [];
  const errors = [];
  const summary = { total: items.length, ccSafe: 0, commercialBlocked: 0, missing: 0 };

  for (const item of items) {
    const sel = item.selectedCandidate;
    if (!sel) {
      summary.missing += 1;
      errors.push(`${item.id}: missing selectedCandidate`);
      continue;
    }
    try {
      assertImg2ImgEligible(sel);
      summary.ccSafe += 1;
    } catch (err) {
      summary.commercialBlocked += 1;
      errors.push(`${item.id}: ${err.message}`);
    }
  }

  return { ok: errors.length === 0, summary, errors };
}

async function searchWikimediaCommons(query, limit = 8) {
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: `${query} filetype:bitmap`,
    gsrnamespace: '6',
    gsrlimit: String(limit),
    prop: 'imageinfo',
    iiprop: 'url|mime|size|extmetadata',
    iiurlwidth: '960',
    format: 'json',
  });
  const url = `https://commons.wikimedia.org/w/api.php?${params.toString()}`;
  const resp = await fetch(url, {
    headers: { 'User-Agent': 'FloraBotanicalPipeline/2.0 (botanical-qa@flora.local)' },
  });
  if (!resp.ok) throw new Error(`Wikimedia API HTTP ${resp.status}`);
  const data = await resp.json();
  const pages = data?.query?.pages || {};
  const results = [];
  for (const page of Object.values(pages)) {
    const info = page?.imageinfo?.[0];
    if (!info) continue;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(info.mime)) continue;
    if ((info.width || 0) < 400 || (info.height || 0) < 400) continue;
    const ext = info.extmetadata || {};
    const license = String(ext.LicenseShortName?.value || ext.License?.value || '');
    const licenseTier = classifyLicenseTier(license, 'wikimedia-commons');
    results.push({
      title: page.title || '',
      downloadUrl: info.thumburl || info.url,
      sourceUrl: info.descriptionurl || info.url,
      origSize: `${info.width}x${info.height}`,
      license,
      licenseTier,
      source: 'wikimedia-commons',
    });
  }
  return results;
}

export async function fetchBatchRefs({
  batchDir,
  promptsPath = path.join(batchDir, 'prompts-1k.json'),
  cacheDir = path.join(resolveAssetsRoot(), '_ref-cache'),
  offline = false,
}) {
  const raw = JSON.parse(fs.readFileSync(promptsPath, 'utf8'));
  const items = Array.isArray(raw) ? raw : raw.prompts || raw.species || [];
  const outDir = path.join(batchDir, 'real-refs');
  const manifestPath = path.join(batchDir, 'real-refs-manifest.json');
  fs.mkdirSync(outDir, { recursive: true });

  if (offline) {
    if (fs.existsSync(manifestPath)) {
      const check = validateRefsManifestForImg2Img(manifestPath);
      return { ok: check.ok, offline: true, manifestPath, ...check };
    }
    return { ok: true, offline: true, manifestPath, items: [], message: 'No existing manifest to validate' };
  }

  const manifestItems = [];
  for (const spec of items) {
    const query = `${spec.latin || spec.nameEn || spec.id} flower closeup`;
    const candidates = await searchWikimediaCommons(query);
    // Prioritize cc-safe candidates first
    const safeCandidates = candidates.filter((c) => c.licenseTier === LICENSE_TIERS.CC_SAFE);
    const saved = [];
    for (const cand of safeCandidates.slice(0, 3)) {
      const resp = await fetch(cand.downloadUrl, {
        headers: { 'User-Agent': 'FloraBotanicalPipeline/2.0 (botanical-qa@flora.local)' },
      });
      if (!resp.ok) continue;
      const bytes = Buffer.from(await resp.arrayBuffer());
      const cached = storeRefInCache({
        cacheDir,
        sourceUrl: cand.downloadUrl,
        bytes,
        ext: '.jpg',
        license: cand.license,
        source: cand.source,
      });
      saved.push({
        title: cand.title,
        sourceUrl: cand.sourceUrl,
        license: cand.license,
        licenseTier: cached.licenseTier,
        sha256: cached.sha256,
        file: cached.file,
        deduplicated: cached.deduplicated,
      });
    }

    let selected = null;
    if (saved.length > 0) {
      selected = saved[0];
      const dest = path.join(outDir, `${spec.id}.jpg`);
      fs.copyFileSync(selected.file, dest);
      selected = { ...selected, file: dest, sha256: sha256File(dest) };
    }

    manifestItems.push({
      id: spec.id,
      nameZh: spec.nameZh || spec.name || spec.id,
      latin: spec.latin || '',
      selectedCandidate: selected,
      allCandidates: saved,
    });
  }

  atomicWriteJson(manifestPath, {
    version: 2,
    updatedAt: new Date().toISOString(),
    items: manifestItems,
  });

  return { ok: true, manifestPath, count: manifestItems.length };
}

async function main() {
  const { values } = parseArgs({
    options: {
      batch: { type: 'string' },
      'batch-dir': { type: 'string' },
      prompts: { type: 'string' },
      'cache-dir': { type: 'string' },
      'assert-img2img': { type: 'string' },
      offline: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    console.log(USAGE);
    return;
  }

  if (values['assert-img2img']) {
    const res = validateRefsManifestForImg2Img(path.resolve(values['assert-img2img']));
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exit(1);
    return;
  }

  if (!values.batch && !values['batch-dir']) {
    console.error('Error: --batch, --batch-dir, or --assert-img2img is required.\n' + USAGE);
    process.exit(1);
  }
  const batchDir = values['batch-dir'] ? path.resolve(values['batch-dir']) : resolveSpeciesBatchDir(values.batch);
  const res = await fetchBatchRefs({
    batchDir,
    promptsPath: values.prompts ? path.resolve(values.prompts) : undefined,
    cacheDir: values['cache-dir'] ? path.resolve(values['cache-dir']) : undefined,
    offline: Boolean(values.offline),
  });
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
