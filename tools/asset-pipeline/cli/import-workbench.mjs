#!/usr/bin/env node
/**
 * Unified Flora Studio Workbench Import Client.
 * - Inspects workbench/data/.studio.lock before submitting or verifying
 * - Submits via controlled HTTP batch import API (POST /api/imports/batch) with
 *   deterministic Idempotency-Key header and payload hash
 * - Supports --offline / --verify-only mode for full offline validation without
 *   touching port 4321 or writing workbench/data/
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolveShopDir, resolveWorkbenchDataDir } from '../lib/paths.mjs';
import { sha256File } from '../lib/img-check.mjs';
import { NUMERIC_QTY_REGEX, findForbiddenQuantityKeys, validateAgainstSchema } from '../lib/schema-validator.mjs';

const USAGE = `Usage: node tools/asset-pipeline/cli/import-workbench.mjs --shop <slug> [options]

Options:
  --shop <slug>          Shop slug under FLORA_ASSETS_ROOT/shops/<slug>
  --shop-dir <dir>       Override shop directory directly
  --studio-url <url>     Flora Studio base URL (default: env FLORA_STUDIO_URL or http://127.0.0.1:4321)
  --data-dir <dir>       Override workbench/data directory (for .studio.lock inspection)
  --species-batch <dir>  Optional species batch directory containing species-*.json & final-960/
  --offline              Offline verification mode (alias for --verify-only; zero HTTP calls)
  --verify-only          Validate complete batch payload & media without sending HTTP requests
  --idempotency-key <k>  Override deterministic idempotency key
  --help                 Show this help message
`;

export function readStudioLock(dataDir = resolveWorkbenchDataDir()) {
  const lockPath = path.join(dataDir, '.studio.lock');
  if (!fs.existsSync(lockPath)) {
    return { present: false, lockPath, info: null };
  }
  const raw = fs.readFileSync(lockPath, 'utf8').trim();
  let info = null;
  try {
    info = JSON.parse(raw);
  } catch {
    info = { raw };
  }
  let pidAlive = false;
  if (info && typeof info.pid === 'number' && info.pid > 0) {
    try {
      process.kill(info.pid, 0);
      pidAlive = true;
    } catch {
      pidAlive = false;
    }
  }
  return { present: true, lockPath, info, pidAlive };
}

export function computeIdempotencyKey({ shopSlug, items }) {
  const canonical = items
    .map((it) => `${it.draftId}:${it.generatedSha256 || ''}:${it.materialType || 'fresh'}`)
    .sort()
    .join('|');
  const digest = crypto.createHash('sha256').update(`${shopSlug}::${canonical}`).digest('hex').slice(0, 24);
  return `flora-import-${shopSlug}-${digest}`;
}

export function prepareImportBatch({ shopDir, speciesBatchDir = null }) {
  const shopJsonPath = path.join(shopDir, 'shop.json');
  const shopConfig = fs.existsSync(shopJsonPath)
    ? JSON.parse(fs.readFileSync(shopJsonPath, 'utf8'))
    : { slug: path.basename(shopDir) };

  const draftsDir = path.join(shopDir, 'drafts-selected');
  const genDir = fs.existsSync(path.join(shopDir, 'generated-2k'))
    ? path.join(shopDir, 'generated-2k')
    : path.join(shopDir, '_generated-2k');
  const stageDir = path.join(shopDir, 'staging');
  const stageManifestPath = path.join(stageDir, 'manifest.json');
  const stageManifest = fs.existsSync(stageManifestPath)
    ? JSON.parse(fs.readFileSync(stageManifestPath, 'utf8'))
    : { items: [] };
  const stageById = new Map((stageManifest.items || []).map((x) => [x.draftId, x]));

  const errors = [];
  const bouquets = [];

  if (!fs.existsSync(draftsDir)) {
    errors.push(`Missing drafts-selected directory: ${draftsDir}`);
  } else {
    const files = fs
      .readdirSync(draftsDir)
      .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
      .sort();

    for (const f of files) {
      const draft = JSON.parse(fs.readFileSync(path.join(draftsDir, f), 'utf8'));
      const id = draft.draftId || f;
      const schemaRes = validateAgainstSchema('draft', draft);
      if (!schemaRes.ok) {
        errors.push(`${id}: schema invalid (${schemaRes.errors.join('; ')})`);
      }
      const forbidden = findForbiddenQuantityKeys(draft);
      if (forbidden.length > 0) {
        errors.push(`${id}: forbidden quantity keys (${forbidden.join(', ')})`);
      }
      for (const field of [draft.shortName, draft.name, draft.stemsSummary, draft.recipeSummary?.main]) {
        if (typeof field === 'string' && NUMERIC_QTY_REGEX.test(field)) {
          errors.push(`${id}: forbidden numeric quantity text "${field}"`);
        }
      }

      const genPath = path.join(genDir, `${id}.png`);
      if (!fs.existsSync(genPath)) {
        errors.push(`${id}: missing 2K generated image ${genPath}`);
      } else {
        const hash = sha256File(genPath);
        const mItem = stageById.get(id);
        const refPaths = (mItem?.stagedFiles || [])
          .map((n) => path.join(stageDir, n))
          .filter((p) => fs.existsSync(p));
        bouquets.push({
          draftId: id,
          materialType: draft.materialType,
          draft,
          generatedImagePath: genPath,
          generatedSha256: hash,
          referenceImagePaths: refPaths,
        });
      }
    }
  }

  const species = [];
  if (speciesBatchDir && fs.existsSync(speciesBatchDir)) {
    const spJson = fs
      .readdirSync(speciesBatchDir)
      .find((n) => /^species-.*\.json$/.test(n));
    if (spJson) {
      const raw = JSON.parse(fs.readFileSync(path.join(speciesBatchDir, spJson), 'utf8'));
      const list = Array.isArray(raw) ? raw : raw.species || [];
      for (const sp of list) {
        const img = path.join(speciesBatchDir, 'final-960', `${sp.id}.jpg`);
        if (!fs.existsSync(img)) {
          errors.push(`species ${sp.id}: missing specimen image ${img}`);
        } else {
          species.push({
            id: sp.id,
            record: sp,
            specimenImagePath: img,
            specimenSha256: sha256File(img),
          });
        }
      }
    }
  }

  const idempotencyKey = computeIdempotencyKey({ shopSlug: shopConfig.slug, items: bouquets });

  return {
    ok: errors.length === 0,
    shop: shopConfig.slug,
    idempotencyKey,
    bouquetCount: bouquets.length,
    speciesCount: species.length,
    errors,
    payload: {
      version: 1,
      shop: shopConfig.slug,
      idempotencyKey,
      species,
      bouquets,
    },
  };
}

export async function runImportWorkbench({
  shopDir,
  speciesBatchDir = null,
  studioUrl = process.env.FLORA_STUDIO_URL || 'http://127.0.0.1:4321',
  dataDir = resolveWorkbenchDataDir(),
  offline = false,
  idempotencyKeyOverride = null,
  fetchImpl = globalThis.fetch,
}) {
  const lock = readStudioLock(dataDir);
  const prepared = prepareImportBatch({ shopDir, speciesBatchDir });
  const key = idempotencyKeyOverride || prepared.idempotencyKey;
  prepared.payload.idempotencyKey = key;

  if (!prepared.ok) {
    return {
      ok: false,
      offline,
      lock,
      idempotencyKey: key,
      bouquetCount: prepared.bouquetCount,
      speciesCount: prepared.speciesCount,
      errors: prepared.errors,
    };
  }

  if (offline) {
    return {
      ok: true,
      offline: true,
      lock,
      idempotencyKey: key,
      bouquetCount: prepared.bouquetCount,
      speciesCount: prepared.speciesCount,
      errors: [],
    };
  }

  const endpoint = `${studioUrl.replace(/\/$/, '')}/api/imports/batch`;
  const resp = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
    },
    body: JSON.stringify(prepared.payload),
  });
  const bodyText = await resp.text();
  let parsed = null;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    parsed = { raw: bodyText };
  }

  if (!resp.ok) {
    return {
      ok: false,
      offline: false,
      status: resp.status,
      endpoint,
      lock,
      idempotencyKey: key,
      response: parsed,
    };
  }

  return {
    ok: true,
    offline: false,
    status: resp.status,
    endpoint,
    lock,
    idempotencyKey: key,
    bouquetCount: prepared.bouquetCount,
    speciesCount: prepared.speciesCount,
    response: parsed,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      shop: { type: 'string' },
      'shop-dir': { type: 'string' },
      'studio-url': { type: 'string' },
      'data-dir': { type: 'string' },
      'species-batch': { type: 'string' },
      offline: { type: 'boolean', default: false },
      'verify-only': { type: 'boolean', default: false },
      'idempotency-key': { type: 'string' },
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
  const res = await runImportWorkbench({
    shopDir,
    speciesBatchDir: values['species-batch'] ? path.resolve(values['species-batch']) : null,
    studioUrl: values['studio-url'] || undefined,
    dataDir: values['data-dir'] ? path.resolve(values['data-dir']) : undefined,
    offline: Boolean(values.offline || values['verify-only']),
    idempotencyKeyOverride: values['idempotency-key'] || null,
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
