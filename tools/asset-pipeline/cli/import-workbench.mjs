#!/usr/bin/env node
/**
 * Unified Flora Studio Workbench Import Client.
 * - Inspects <studioDataDir>/.studio.lock and <studioDataDir>/.studio.token
 *   (resolved via resolveDefaultStudioDataDir: --data-dir > FLORA_STUDIO_DATA_DIR >
 *   external local app data dir > legacy workbench/data fallback)
 * - Submits via Phase 1 controlled HTTP batch import API (POST /api/imports/batch)
 *   with X-Flora-Studio-Token local auth, Origin verification, per-item
 *   (shopId::draftId::sourceRevision) idempotency keys, and base64 media payloads
 * - Automatically chunks batches to <= 200 items per request
 * - Supports --offline / --verify-only mode for full offline validation without
 *   touching port 4321 or writing the Studio data directory
 */
import crypto from 'node:crypto';
import { bouquetFormOf, normalizeBouquetRecord } from '../../../workbench/shared/catalog-algo.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolveShopDir, resolveWorkbenchDataDir } from '../lib/paths.mjs';
import { sha256File } from '../lib/img-check.mjs';
import { NUMERIC_QTY_REGEX, findForbiddenQuantityKeys, validateAgainstSchema } from '../lib/schema-validator.mjs';

export const MAX_BATCH_ITEMS = 200;
export const STUDIO_LOCK_FILE = '.studio.lock';
export const STUDIO_TOKEN_FILE = '.studio.token';

const USAGE = `Usage: node tools/asset-pipeline/cli/import-workbench.mjs --shop <slug> [options]

Options:
  --shop <slug>             Shop slug under FLORA_ASSETS_ROOT/shops/<slug>
  --shop-dir <dir>          Override shop directory directly
  --studio-url <url>        Loopback HTTP origin matching the live Studio lock (default: env FLORA_STUDIO_URL or locked address)
  --studio-token <token>    Local Flora Studio session token (default: env FLORA_STUDIO_TOKEN or <dataDir>/.studio.token)
  --data-dir <dir>          Override Studio data directory (default: FLORA_STUDIO_DATA_DIR or external app data dir, falling back to workbench/data)
  --species-batch <dir>     Optional species batch directory containing species-*.json & final-960/
  --source-revision <rev>   Override deterministic per-item sourceRevision
  --offline                 Offline verification mode (alias for --verify-only; zero HTTP calls)
  --verify-only             Validate complete batch payload & media without sending HTTP requests
  --idempotency-key <k>     Override batch-level idempotency key metadata
  --help                    Show this help message
`;

function isPidAlive(pid) {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function mimeFromPath(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

function stripUndefined(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export function readStudioLock(dataDir = resolveWorkbenchDataDir()) {
  const lockPath = path.join(dataDir, STUDIO_LOCK_FILE);
  if (!fs.existsSync(lockPath)) {
    return { present: false, lockPath, info: null, pidAlive: false, port: null };
  }
  const raw = fs.readFileSync(lockPath, 'utf8').trim();
  let info = null;
  try {
    info = JSON.parse(raw);
  } catch {
    info = { raw };
  }
  // CLI 输出只保留诊断元数据，绝不输出锁的所有权令牌。
  if (info) info = { pid: info.pid, host: info.host, startedAt: info.startedAt, port: info.port, owner: info.owner };
  const pidAlive = isPidAlive(info?.pid);
  const port = Number.isInteger(info?.port) ? info.port : null;
  return { present: true, lockPath, info, pidAlive, port };
}

export function readStudioToken(dataDir = resolveWorkbenchDataDir()) {
  const tokenPath = path.join(dataDir, STUDIO_TOKEN_FILE);
  if (!fs.existsSync(tokenPath)) {
    return { present: false, tokenPath, token: '', info: null, pidAlive: false };
  }
  const raw = fs.readFileSync(tokenPath, 'utf8').trim();
  let info = null;
  try {
    info = JSON.parse(raw);
  } catch {
    info = { raw };
  }
  const token = typeof info?.token === 'string' ? info.token.trim() : '';
  const pidAlive = isPidAlive(info?.pid);
  return { present: true, tokenPath, token, info, pidAlive };
}

export function computeItemIdempotencyKey({ shopId, draftId, sourceRevision }) {
  return `${String(shopId).trim()}::${String(draftId).trim()}::${String(sourceRevision).trim()}`;
}

export function computeItemSourceRevision({ draft, generatedSha256, referenceSha256s = [], specimenSha256s = {} }) {
  const material = JSON.stringify({
    draft,
    generatedSha256: generatedSha256 || '',
    referenceSha256s,
    specimenSha256s,
  });
  const digest = crypto.createHash('sha256').update(material).digest('hex').slice(0, 16);
  return `r-${digest}`;
}

export function computeIdempotencyKey({ shopSlug, items }) {
  const canonical = items
    .map((it) => `${it.draftId}:${it.generatedSha256 || ''}:${it.materialType || 'fresh'}`)
    .sort()
    .join('|');
  const digest = crypto.createHash('sha256').update(`${shopSlug}::${canonical}`).digest('hex').slice(0, 24);
  return `flora-import-${shopSlug}-${digest}`;
}

function buildImportItemPayload(entry, { includeMediaBase64 = false } = {}) {
  const { draft, shopConfig, sourceRevision, generatedImagePath, referenceImagePaths, matchedSpecies } = entry;
  const shopId = shopConfig.slug;
  const draftId = entry.draftId;

  const bouquet = stripUndefined({
    shortName: draft.shortName,
    name: draft.name,
    form: bouquetFormOf(draft),
    materialType: draft.materialType,
    plushiePlacement: draft.plushiePlacement,
    wrappingPalette: draft.wrappingPalette,
    wrappingStyle: draft.wrappingStyle,
    shelfTier: draft.shelfTier,
    petSafe: draft.petSafe,
    dailyLight: draft.dailyLight,
    stemsSummary: draft.stemsSummary,
    recipeSummary: draft.recipeSummary,
    defaultGreeting: draft.defaultGreeting,
    aiReason: draft.aiReason,
    toneLabel: draft.toneLabel,
    sizeSpec: draft.sizeSpec,
    vaseLife: draft.vaseLife,
    subFilters: draft.subFilters,
    orb: draft.orb,
    badgeText: draft.badgeText,
    badgeTone: draft.badgeTone,
  });

  const sourceMeta = stripUndefined({
    shopId,
    handle: shopConfig.igHandle || shopId,
    blogger: shopConfig.blogger || shopId,
    draftId,
    sourceRevision,
    postIndex: draft.postIndex,
    postCode: draft.postCode,
    sourcePostCodes: draft.sourcePostCodes,
    wrappingPalette: draft.wrappingPalette,
    wrappingStyle: draft.wrappingStyle,
    shelfTier: draft.shelfTier,
    plushiePlacement: draft.plushiePlacement,
    materialType: draft.materialType,
  });

  const item = stripUndefined({
    shopId,
    draftId,
    sourceRevision,
    sourceNote: typeof draft.sourceNote === 'string' && draft.sourceNote.trim() ? draft.sourceNote.trim() : undefined,
    copyrightNote: typeof draft.copyrightNote === 'string' && draft.copyrightNote.trim() ? draft.copyrightNote.trim() : undefined,
    userPrompt: typeof draft.studioPrompt === 'string' ? draft.studioPrompt : typeof draft.userPrompt === 'string' ? draft.userPrompt : '',
    authorCaption: typeof draft.authorCaption === 'string' ? draft.authorCaption : '',
    sourceMeta,
    bouquet,
    ingredients: Array.isArray(draft.ingredients) ? draft.ingredients : [],
  });

  const records = new Map(matchedSpecies.map((sp) => [sp.id, sp.record]));
  for (const sp of Array.isArray(draft.newSpecies) ? draft.newSpecies : []) {
    const existing = records.get(sp.id);
    const merged = { ...existing, ...sp };
    if ([existing, sp].some((r) => r?.needsReview === true || r?.reviewStatus === 'pending')) {
      merged.reviewStatus = 'pending';
      merged.needsReview = true;
    }
    records.set(sp.id, merged);
  }
  if (records.size) item.newSpecies = [...records.values()];

  if (includeMediaBase64) {
    item.coverImage = {
      filename: path.basename(generatedImagePath),
      mimeType: mimeFromPath(generatedImagePath),
      dataBase64: fs.readFileSync(generatedImagePath).toString('base64'),
    };
    if (referenceImagePaths.length > 0) {
      item.referenceImages = referenceImagePaths.slice(0, 12).map((refPath) => ({
        filename: path.basename(refPath),
        mimeType: mimeFromPath(refPath),
        dataBase64: fs.readFileSync(refPath).toString('base64'),
      }));
    }
    if (matchedSpecies.length > 0) {
      const specimenImages = {};
      for (const sp of matchedSpecies) {
        specimenImages[sp.id] = {
          filename: path.basename(sp.specimenImagePath),
          mimeType: mimeFromPath(sp.specimenImagePath),
          dataBase64: fs.readFileSync(sp.specimenImagePath).toString('base64'),
        };
      }
      item.specimenImages = specimenImages;
    }
  }

  return item;
}

export function prepareImportBatch({ shopDir, speciesBatchDir = null, sourceRevisionOverride = null }) {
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
  const species = [];
  const speciesById = new Map();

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
          const entry = {
            id: sp.id,
            record: sp,
            specimenImagePath: img,
            specimenSha256: sha256File(img),
          };
          species.push(entry);
          speciesById.set(sp.id, entry);
        }
      }
    }
  }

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
      const schemaRes = validateAgainstSchema('draft', normalizeBouquetRecord(draft));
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
        const refSha256s = refPaths.slice(0, 12).map((p) => sha256File(p));

        const referencedSpeciesIds = new Set([
          ...(Array.isArray(draft.ingredients) ? draft.ingredients.map((i) => i?.speciesId).filter(Boolean) : []),
          ...(Array.isArray(draft.missingSpecies) ? draft.missingSpecies.map((m) => (typeof m === 'string' ? m : m?.id)).filter(Boolean) : []),
        ]);
        const matchedSpecies = Array.from(referencedSpeciesIds)
          .map((spId) => speciesById.get(spId))
          .filter(Boolean);
        const specimenSha256s = Object.fromEntries(matchedSpecies.map((sp) => [sp.id, sp.specimenSha256]));

        const sourceRevision =
          typeof sourceRevisionOverride === 'string' && sourceRevisionOverride.trim()
            ? sourceRevisionOverride.trim()
            : computeItemSourceRevision({
                draft,
                generatedSha256: hash,
                referenceSha256s: refSha256s,
                specimenSha256s,
              });
        const itemIdempotencyKey = computeItemIdempotencyKey({
          shopId: shopConfig.slug,
          draftId: id,
          sourceRevision,
        });

        bouquets.push({
          draftId: id,
          shopConfig,
          materialType: draft.materialType,
          sourceRevision,
          idempotencyKey: itemIdempotencyKey,
          draft,
          generatedImagePath: genPath,
          generatedSha256: hash,
          referenceImagePaths: refPaths,
          matchedSpecies,
        });
      }
    }
  }

  const idempotencyKey = computeIdempotencyKey({ shopSlug: shopConfig.slug, items: bouquets });
  const itemIdempotencyKeys = bouquets.map((b) => b.idempotencyKey);

  return {
    ok: errors.length === 0,
    shop: shopConfig.slug,
    idempotencyKey,
    itemIdempotencyKeys,
    bouquetCount: bouquets.length,
    speciesCount: species.length,
    errors,
    entries: bouquets,
    buildHttpPayload: ({ includeMediaBase64 = true, entries = bouquets } = {}) => ({
      shopId: shopConfig.slug,
      items: entries.map((entry) => buildImportItemPayload(entry, { includeMediaBase64 })),
    }),
  };
}

export async function runImportWorkbench({
  shopDir,
  speciesBatchDir = null,
  studioUrl = null,
  studioToken = null,
  dataDir = resolveWorkbenchDataDir(),
  sourceRevision = null,
  offline = false,
  idempotencyKeyOverride = null,
  fetchImpl = globalThis.fetch,
}) {
  const lock = readStudioLock(dataDir);
  const tokenInfo = readStudioToken(dataDir);
  const prepared = prepareImportBatch({ shopDir, speciesBatchDir, sourceRevisionOverride: sourceRevision });
  const key = idempotencyKeyOverride || prepared.idempotencyKey;

  if (!prepared.ok) {
    return {
      ok: false,
      offline,
      lock,
      tokenPresent: Boolean(studioToken || process.env.FLORA_STUDIO_TOKEN || tokenInfo.token),
      idempotencyKey: key,
      itemIdempotencyKeys: prepared.itemIdempotencyKeys,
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
      tokenPresent: Boolean(studioToken || process.env.FLORA_STUDIO_TOKEN || tokenInfo.token),
      idempotencyKey: key,
      itemIdempotencyKeys: prepared.itemIdempotencyKeys,
      bouquetCount: prepared.bouquetCount,
      speciesCount: prepared.speciesCount,
      previewPayload: prepared.buildHttpPayload({ includeMediaBase64: false }),
      errors: [],
    };
  }

  const resolvedToken = String(studioToken || process.env.FLORA_STUDIO_TOKEN || tokenInfo.token || '').trim();
  if (!resolvedToken) {
    return {
      ok: false,
      offline: false,
      lock,
      tokenPresent: false,
      idempotencyKey: key,
      itemIdempotencyKeys: prepared.itemIdempotencyKeys,
      error: `Missing Flora Studio local session token (${tokenInfo.tokenPath}, --studio-token, or FLORA_STUDIO_TOKEN). Start Flora Studio first.`,
    };
  }

  const fail = (error) => ({ ok: false, offline: false, lock, tokenPresent: Boolean(tokenInfo.token), error });
  function validSession(current, credentials) {
    return current.pidAlive && credentials.pidAlive && current.info.pid === credentials.info.pid &&
      (!current.info.host || current.info.host === os.hostname()) &&
      current.port > 0 && current.port <= 65535 && current.port === credentials.info.port &&
      typeof current.info.startedAt === 'string' && Number.isFinite(Date.parse(current.info.startedAt)) &&
      current.info.startedAt === credentials.info.startedAt && credentials.token === resolvedToken;
  }
  if (!validSession(lock, tokenInfo)) return fail('Studio lock/token mismatch or stale session');
  const pinnedHost = tokenInfo.info.address === '::1' ? '[::1]' : '127.0.0.1';
  let target;
  try {
    target = new URL(studioUrl || process.env.FLORA_STUDIO_URL || 'http://' + pinnedHost + ':' + lock.port);
  } catch {
    return fail('Invalid Studio URL');
  }
  if (target.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(target.hostname) ||
      target.username || target.password || target.pathname !== '/' || target.search || target.hash ||
      Number(target.port || 80) !== lock.port) {
    return fail('Studio URL must be a loopback HTTP origin on the locked port');
  }
  // Pin localhost to a literal loopback address so DNS cannot change the destination.
  if (target.hostname === 'localhost') target.hostname = pinnedHost;
  if (tokenInfo.info.address && target.hostname !== pinnedHost) return fail('Studio address mismatch');
  const studioOrigin = target.origin;
  const endpoint = studioOrigin + '/api/imports/batch';

  const chunks = [];
  for (let i = 0; i < prepared.entries.length; i += MAX_BATCH_ITEMS) {
    chunks.push(prepared.entries.slice(i, i + MAX_BATCH_ITEMS));
  }

  const batchResponses = [];
  let totalImported = 0;
  let totalReplayed = 0;

  for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx += 1) {
    const chunkEntries = chunks[chunkIdx];
    const bodyPayload = prepared.buildHttpPayload({ includeMediaBase64: true, entries: chunkEntries });
    const current = readStudioLock(dataDir);
    if (!validSession(current, readStudioToken(dataDir)) || current.port !== lock.port ||
        current.info.pid !== lock.info.pid || current.info.startedAt !== lock.info.startedAt) {
      return fail('Studio session changed before import');
    }
    const resp = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        'X-Flora-Studio-Token': resolvedToken,
        Origin: studioOrigin,
        'Idempotency-Key': chunks.length === 1 ? key : `${key}-part-${chunkIdx + 1}`,
      },
      body: JSON.stringify(bodyPayload),
    });
    if (resp.status >= 300 && resp.status < 400) {
      await resp.body?.cancel();
      return fail('Studio redirects are forbidden');
    }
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
        tokenPresent: true,
        idempotencyKey: key,
        itemIdempotencyKeys: prepared.itemIdempotencyKeys,
        chunkIndex: chunkIdx,
        response: parsed,
      };
    }

    batchResponses.push(parsed);
    totalImported += Number(parsed?.importedCount || 0);
    totalReplayed += Number(parsed?.replayedCount || 0);
  }

  return {
    ok: true,
    offline: false,
    status: 200,
    endpoint,
    lock,
    tokenPresent: true,
    idempotencyKey: key,
    itemIdempotencyKeys: prepared.itemIdempotencyKeys,
    bouquetCount: prepared.bouquetCount,
    speciesCount: prepared.speciesCount,
    importedCount: totalImported,
    replayedCount: totalReplayed,
    response: batchResponses.length === 1 ? batchResponses[0] : { ok: true, batches: batchResponses },
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      shop: { type: 'string' },
      'shop-dir': { type: 'string' },
      'studio-url': { type: 'string' },
      'studio-token': { type: 'string' },
      'data-dir': { type: 'string' },
      'species-batch': { type: 'string' },
      'source-revision': { type: 'string' },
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
    studioUrl: values['studio-url'] || null,
    studioToken: values['studio-token'] || null,
    dataDir: values['data-dir'] ? path.resolve(values['data-dir']) : undefined,
    sourceRevision: values['source-revision'] || null,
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
