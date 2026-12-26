#!/usr/bin/env node
/**
 * Flora Legacy Shop Lossless Migration Engine (Codex 7-Step Protocol).
 *
 * Guarantees:
 * - Zero deletion: 100% of raw/ and ALL boards/ (_overview-sheets, _review-boards,
 *   _qa-boards, _sheets, boards/) are preserved intact.
 * - Zero implicit cloud download: detects dataless / cloud-only files
 *   (st_blocks === 0 && st_size > 0, or metadata-map cloudOnly=true), uses
 *   metadata sha256Checksum when available, or blocks plan with explicit report.
 * - --dry-run --plan-out <dir>: zero writes to source or target; emits
 *   migration-plan.json + migration-plan.sha256 with oldRel/newRel/kind/bytes/
 *   sha256/hashSource/action and collision precheck.
 * - --apply --plan-sha256 <hash>: verifies plan SHA-256, copies into an isolated
 *   new generation directory (never mutates source), verifies per-file streaming
 *   SHA-256 + byte-size multiset reconciliation, emits dual-read crosswalk.json,
 *   verify-report.json, and inverse rollback-log.json.
 * - --rollback --rollback-log <file>: cleanly removes the isolated new generation
 *   directory without ever modifying the original source directory.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { assertWithinRoot, resolveShopDir, safeRealpath } from '../lib/paths.mjs';
import { atomicWriteJson } from '../lib/jsonl-log.mjs';
import { sha256File } from '../lib/img-check.mjs';

const IGNORED_JUNK_NAMES = new Set(['.DS_Store', 'Thumbs.db']);

const USAGE = `Usage:
  Dry-run plan:
    node tools/asset-pipeline/cli/migrate-shop.mjs --shop <slug> --dry-run --plan-out <dir> [--source-dir <dir>] [--metadata-map <json>]

  Apply verified plan into isolated new generation:
    node tools/asset-pipeline/cli/migrate-shop.mjs --shop <slug> --apply --plan-sha256 <hash> --plan-dir <dir> [--target-dir <dir>]

  Rollback isolated new generation:
    node tools/asset-pipeline/cli/migrate-shop.mjs --rollback --rollback-log <file>

Options:
  --shop <slug>            Shop slug
  --source-dir <dir>       Override legacy source directory (default: FLORA_ASSETS_ROOT/shops/<slug>)
  --dry-run                Generate lossless migration plan (zero writes to source/target)
  --plan-out <dir>         Directory to write migration-plan.json & migration-plan.sha256
  --metadata-map <file>    Optional JSON map { "<oldRel>": { "sha256Checksum": "...", "bytes": N, "cloudOnly": true } }
  --apply                  Execute verified migration plan into isolated new generation
  --plan-dir <dir>         Directory containing migration-plan.json (defaults to --plan-out)
  --plan-sha256 <hash>     Required 64-hex SHA-256 matching migration-plan.json
  --target-dir <dir>       Isolated new-generation destination directory (must not equal source)
  --rollback               Undo an --apply by removing only the isolated new-generation directory
  --rollback-log <file>    Path to rollback-log.json produced by --apply
  --help                   Show this help message
`;

export function classifyLegacyRelPath(oldRel) {
  const norm = oldRel.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = norm.split('/');
  const top = parts[0];
  const rest = parts.slice(1).join('/');

  if (top === 'raw') {
    return { kind: 'raw', newRel: norm };
  }
  if (top === '_overview-sheets') {
    return { kind: 'board', newRel: `boards/overview/${rest}` };
  }
  if (top === '_review-boards') {
    return { kind: 'board', newRel: `boards/review/${rest}` };
  }
  if (top === '_qa-boards') {
    return { kind: 'board', newRel: `boards/qa/${rest}` };
  }
  if (top === '_sheets') {
    return { kind: 'board', newRel: `boards/sheets/${rest}` };
  }
  if (top === 'boards') {
    return { kind: 'board', newRel: norm };
  }
  if (top === '_generated-2k' || top === 'generated-2k') {
    return { kind: 'generated-2k', newRel: `generated-2k/${rest}` };
  }
  if (top === 'drafts-selected' || top === 'drafts-overflow' || top === 'drafts' || top === 'staging' || top === 'waves' || top === 'logs' || top === 'reports') {
    return { kind: top, newRel: norm };
  }
  if (parts.length === 1) {
    if (norm === 'shop.json') return { kind: 'config', newRel: 'shop.json' };
    if (/\.log$/i.test(norm)) return { kind: 'log', newRel: `logs/legacy/${norm}` };
    if (/\.md$/i.test(norm)) return { kind: 'report', newRel: `reports/${norm}` };
    if (/\.(mjs|js|cjs|py|sh)$/i.test(norm)) return { kind: 'legacy-script', newRel: `legacy-scripts/${norm}` };
    if (norm.endsWith('-progress.json')) return { kind: 'progress', newRel: `logs/legacy/${norm}` };
    if (norm.endsWith('.json')) return { kind: 'metadata', newRel: norm };
  }
  // Preserve any other nested legacy directories (e.g. alice-all/, pilot-alice-01/) losslessly
  if (/(^|\/)(_sheets|_qa-boards|_review-boards|_overview-sheets|boards)(\/|$)/i.test(norm)) {
    return { kind: 'board', newRel: `boards/legacy/${norm}` };
  }
  if (/(^|\/)(raw|posts)(\/|$)/i.test(norm)) {
    return { kind: 'raw', newRel: `raw/legacy/${norm}` };
  }
  return { kind: 'legacy-misc', newRel: `legacy-misc/${norm}` };
}

function isLikelyCloudPlaceholder(stat, metaEntry) {
  if (metaEntry && metaEntry.cloudOnly === true) return true;
  // On macOS / POSIX, a dataless cloud-stub file reports size > 0 with 0 allocated blocks.
  if (typeof stat?.blocks === 'number' && stat.size > 0 && stat.blocks === 0) {
    return true;
  }
  return false;
}

function walkFiles(baseDir, currentDir = baseDir, acc = []) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (IGNORED_JUNK_NAMES.has(entry.name)) continue;
    const abs = path.join(currentDir, entry.name);
    const rel = path.relative(baseDir, abs).replace(/\\/g, '/');
    if (entry.isSymbolicLink()) {
      throw new Error(`SYMLINK_NOT_ALLOWED_IN_MIGRATION: ${rel}`);
    }
    if (entry.isDirectory()) {
      walkFiles(baseDir, abs, acc);
    } else if (entry.isFile()) {
      acc.push({ abs, rel });
    }
  }
  return acc;
}

function canonicalPlanHash(planObj) {
  const raw = JSON.stringify(planObj, null, 2) + '\n';
  return {
    raw,
    sha256: crypto.createHash('sha256').update(raw, 'utf8').digest('hex'),
  };
}

function multisetKey(bytes, sha256) {
  return `${bytes}:${sha256}`;
}

function buildMultiset(entries) {
  const map = new Map();
  for (const e of entries) {
    const k = multisetKey(e.bytes, e.sha256);
    map.set(k, (map.get(k) || 0) + 1);
  }
  return map;
}

function compareMultisets(a, b) {
  const diffs = [];
  const keys = new Set([...a.keys(), ...b.keys()]);
  for (const k of keys) {
    const ca = a.get(k) || 0;
    const cb = b.get(k) || 0;
    if (ca !== cb) diffs.push({ key: k, sourceCount: ca, targetCount: cb });
  }
  return diffs;
}

/**
 * Steps 1-3: Dry-run lossless migration planner (zero writes to source/target).
 */
export function buildMigrationPlan({ shopSlug, sourceDir, planOutDir, metadataMap = {} }) {
  const realSource = safeRealpath(sourceDir);
  if (!fs.existsSync(realSource) || !fs.statSync(realSource).isDirectory()) {
    throw new Error(`Source shop directory does not exist: ${sourceDir}`);
  }

  const files = walkFiles(realSource);
  const entries = [];
  const seenNewRel = new Map();
  const collisions = [];
  const cloudPlaceholderBlocked = [];
  let rawCount = 0;
  let boardCount = 0;
  let totalBytes = 0;

  for (const { abs, rel } of files) {
    const stat = fs.statSync(abs);
    const meta = metadataMap[rel] || null;
    const { kind, newRel } = classifyLegacyRelPath(rel);
    const cloudOnly = isLikelyCloudPlaceholder(stat, meta);

    let sha256 = null;
    let hashSource = null;
    let bytes = stat.size;
    let action = 'copy';

    if (cloudOnly) {
      if (meta && typeof meta.sha256Checksum === 'string' && /^[0-9a-f]{64}$/i.test(meta.sha256Checksum)) {
        sha256 = meta.sha256Checksum.toLowerCase();
        hashSource = 'metadata-sha256Checksum';
        bytes = typeof meta.bytes === 'number' ? meta.bytes : stat.size;
        action = 'cloud-deferred-copy';
      } else {
        hashSource = 'unmaterialized-cloud-placeholder';
        action = 'blocked-cloud-placeholder';
        cloudPlaceholderBlocked.push({ oldRel: rel, bytes: stat.size });
      }
    } else {
      // File is locally materialized on disk -> safe streaming SHA-256 without cloud download
      sha256 = sha256File(abs);
      hashSource = 'local-stream-sha256';
    }

    if (seenNewRel.has(newRel)) {
      collisions.push({ newRel, firstOldRel: seenNewRel.get(newRel), duplicateOldRel: rel });
    } else {
      seenNewRel.set(newRel, rel);
    }

    if (kind === 'raw') rawCount += 1;
    if (kind === 'board') boardCount += 1;
    totalBytes += bytes;

    entries.push({
      oldRel: rel,
      newRel,
      kind,
      bytes,
      sha256,
      hashSource,
      action,
    });
  }

  const plan = {
    version: 1,
    protocol: 'codex-7-step-lossless',
    shop: shopSlug,
    sourceDir: realSource,
    createdAt: new Date().toISOString(),
    summary: {
      totalFiles: entries.length,
      totalBytes,
      rawFiles: rawCount,
      boardFiles: boardCount,
      collisionCount: collisions.length,
      cloudPlaceholderBlockedCount: cloudPlaceholderBlocked.length,
      deleteCount: 0,
    },
    collisions,
    cloudPlaceholderBlocked,
    entries,
  };

  const { raw, sha256: planSha256 } = canonicalPlanHash(plan);
  fs.mkdirSync(planOutDir, { recursive: true });
  const planPath = path.join(planOutDir, 'migration-plan.json');
  const hashPath = path.join(planOutDir, 'migration-plan.sha256');
  fs.writeFileSync(planPath, raw, 'utf8');
  fs.writeFileSync(hashPath, `${planSha256}  migration-plan.json\n`, 'utf8');

  return {
    ok: collisions.length === 0 && cloudPlaceholderBlocked.length === 0,
    planPath,
    hashPath,
    planSha256,
    summary: plan.summary,
    collisions,
    cloudPlaceholderBlocked,
  };
}

/**
 * Steps 4-7: Apply verified plan into isolated new generation, reconcile byte &
 * SHA-256 multisets, emit dual-read crosswalk & inverse rollback log.
 */
export function applyMigrationPlan({ shopSlug, planDir, expectedPlanSha256, targetDir = null }) {
  const planPath = path.join(planDir, 'migration-plan.json');
  if (!fs.existsSync(planPath)) {
    throw new Error(`Missing migration-plan.json in ${planDir}`);
  }
  const actualSha = sha256File(planPath);
  if (!expectedPlanSha256 || actualSha.toLowerCase() !== expectedPlanSha256.toLowerCase()) {
    throw new Error(`PLAN_SHA256_MISMATCH: expected=${expectedPlanSha256}, actual=${actualSha}`);
  }

  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  if (plan.shop !== shopSlug) {
    throw new Error(`PLAN_SHOP_MISMATCH: plan.shop=${plan.shop}, requested=${shopSlug}`);
  }
  if ((plan.collisions || []).length > 0) {
    throw new Error(`PLAN_HAS_COLLISIONS: ${plan.collisions.length} collision(s) must be resolved before apply`);
  }
  if ((plan.cloudPlaceholderBlocked || []).length > 0) {
    throw new Error(`PLAN_HAS_CLOUD_PLACEHOLDERS: ${plan.cloudPlaceholderBlocked.length} unmaterialized cloud file(s)`);
  }

  const realSource = safeRealpath(plan.sourceDir);
  const runId = `mig-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const resolvedTarget = safeRealpath(
    targetDir || path.join(path.dirname(realSource), `${shopSlug}.migrated-${runId}`),
  );

  if (resolvedTarget === realSource || resolvedTarget.startsWith(realSource + path.sep)) {
    throw new Error(`ISOLATION_VIOLATION: targetDir must be isolated outside sourceDir (${realSource})`);
  }
  if (fs.existsSync(resolvedTarget) && fs.readdirSync(resolvedTarget).length > 0) {
    throw new Error(`TARGET_NOT_EMPTY: isolated targetDir already exists and is non-empty: ${resolvedTarget}`);
  }

  fs.mkdirSync(resolvedTarget, { recursive: true });
  const createdFiles = [];
  const createdDirs = new Set([resolvedTarget]);
  const targetVerifiedEntries = [];
  const crosswalkOldToNew = {};
  const crosswalkNewToOld = {};

  for (const entry of plan.entries) {
    if (entry.action !== 'copy') {
      throw new Error(`UNAPPLIABLE_ACTION: ${entry.oldRel} has action="${entry.action}" (materialize file before apply)`);
    }
    const srcAbs = assertWithinRoot(realSource, path.join(realSource, entry.oldRel), 'sourceFile');
    const dstAbs = assertWithinRoot(resolvedTarget, path.join(resolvedTarget, entry.newRel), 'targetFile');

    const dstParent = path.dirname(dstAbs);
    if (!fs.existsSync(dstParent)) {
      fs.mkdirSync(dstParent, { recursive: true });
    }
    // Track all intermediate directories inside target for inverse rollback
    let cur = dstParent;
    while (cur !== resolvedTarget && cur.startsWith(resolvedTarget + path.sep)) {
      createdDirs.add(cur);
      cur = path.dirname(cur);
    }

    fs.copyFileSync(srcAbs, dstAbs);
    const dstStat = fs.statSync(dstAbs);
    const dstSha = sha256File(dstAbs);
    if (dstStat.size !== entry.bytes || dstSha !== entry.sha256) {
      throw new Error(
        `COPY_VERIFY_FAILED for ${entry.oldRel} -> ${entry.newRel}: bytes ${dstStat.size}/${entry.bytes}, sha ${dstSha}/${entry.sha256}`,
      );
    }

    createdFiles.push(entry.newRel);
    targetVerifiedEntries.push({
      oldRel: entry.oldRel,
      newRel: entry.newRel,
      kind: entry.kind,
      bytes: dstStat.size,
      sha256: dstSha,
    });
    crosswalkOldToNew[entry.oldRel] = entry.newRel;
    crosswalkNewToOld[entry.newRel] = entry.oldRel;
  }

  // Full multiset reconciliation (bytes + SHA-256) + 0 missing raw/ & boards/
  const srcMultiset = buildMultiset(plan.entries);
  const dstMultiset = buildMultiset(targetVerifiedEntries);
  const multisetDiffs = compareMultisets(srcMultiset, dstMultiset);

  const srcRawCount = plan.entries.filter((e) => e.kind === 'raw').length;
  const dstRawCount = targetVerifiedEntries.filter((e) => e.kind === 'raw').length;
  const srcBoardCount = plan.entries.filter((e) => e.kind === 'board').length;
  const dstBoardCount = targetVerifiedEntries.filter((e) => e.kind === 'board').length;

  if (multisetDiffs.length > 0 || srcRawCount !== dstRawCount || srcBoardCount !== dstBoardCount) {
    throw new Error(
      `MULTISET_RECONCILIATION_FAILED: diffs=${multisetDiffs.length}, raw=${dstRawCount}/${srcRawCount}, boards=${dstBoardCount}/${srcBoardCount}`,
    );
  }

  const metaDir = path.join(planDir, `apply-${runId}`);
  fs.mkdirSync(metaDir, { recursive: true });

  const crosswalkPath = path.join(metaDir, 'crosswalk.json');
  atomicWriteJson(crosswalkPath, {
    version: 1,
    runId,
    shop: shopSlug,
    planSha256: actualSha,
    sourceDir: realSource,
    targetDir: resolvedTarget,
    oldToNew: crosswalkOldToNew,
    newToOld: crosswalkNewToOld,
  });

  // Also place a copy of crosswalk inside target migration-meta for dual-read consumers
  const targetCrosswalkPath = path.join(resolvedTarget, 'migration-crosswalk.json');
  fs.copyFileSync(crosswalkPath, targetCrosswalkPath);
  createdFiles.push('migration-crosswalk.json');

  const rollbackLogPath = path.join(metaDir, 'rollback-log.json');
  const sortedDirsDeepestFirst = [...createdDirs].sort((a, b) => b.length - a.length);
  atomicWriteJson(rollbackLogPath, {
    version: 1,
    runId,
    shop: shopSlug,
    planSha256: actualSha,
    appliedAt: new Date().toISOString(),
    sourceDir: realSource,
    targetDir: resolvedTarget,
    inverseOperations: [
      ...createdFiles.map((rel) => ({ op: 'unlink', rel })),
      ...sortedDirsDeepestFirst.map((absDir) => ({ op: 'rmdir', dir: absDir })),
    ],
  });

  const verifyReportPath = path.join(metaDir, 'verify-report.json');
  const verifyReport = {
    ok: true,
    runId,
    shop: shopSlug,
    planSha256: actualSha,
    sourceDir: realSource,
    targetDir: resolvedTarget,
    verifiedFiles: targetVerifiedEntries.length,
    totalBytes: targetVerifiedEntries.reduce((s, e) => s + e.bytes, 0),
    rawPreserved: `${dstRawCount}/${srcRawCount}`,
    boardsPreserved: `${dstBoardCount}/${srcBoardCount}`,
    multisetDiffs: 0,
    crosswalkPath,
    rollbackLogPath,
  };
  atomicWriteJson(verifyReportPath, verifyReport);

  return verifyReport;
}

export function rollbackMigration({ rollbackLogPath }) {
  const log = JSON.parse(fs.readFileSync(rollbackLogPath, 'utf8'));
  const targetDir = safeRealpath(log.targetDir);
  const sourceDir = safeRealpath(log.sourceDir);
  if (targetDir === sourceDir) {
    throw new Error('ROLLBACK_ABORTED: targetDir equals sourceDir');
  }

  let removedFiles = 0;
  let removedDirs = 0;

  for (const op of log.inverseOperations || []) {
    if (op.op === 'unlink') {
      const abs = assertWithinRoot(targetDir, path.join(targetDir, op.rel), 'rollbackFile');
      if (fs.existsSync(abs)) {
        fs.unlinkSync(abs);
        removedFiles += 1;
      }
    } else if (op.op === 'rmdir') {
      const abs = assertWithinRoot(targetDir, op.dir, 'rollbackDir');
      if (fs.existsSync(abs)) {
        fs.rmdirSync(abs);
        removedDirs += 1;
      }
    }
  }

  return {
    ok: !fs.existsSync(targetDir),
    runId: log.runId,
    shop: log.shop,
    targetDir,
    sourceDirIntact: fs.existsSync(sourceDir),
    removedFiles,
    removedDirs,
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      shop: { type: 'string' },
      'source-dir': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'plan-out': { type: 'string' },
      'metadata-map': { type: 'string' },
      apply: { type: 'boolean', default: false },
      'plan-dir': { type: 'string' },
      'plan-sha256': { type: 'string' },
      'target-dir': { type: 'string' },
      rollback: { type: 'boolean', default: false },
      'rollback-log': { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    console.log(USAGE);
    return;
  }

  if (values.rollback) {
    if (!values['rollback-log']) {
      console.error('Error: --rollback requires --rollback-log <file>.\n' + USAGE);
      process.exit(1);
    }
    const res = rollbackMigration({ rollbackLogPath: path.resolve(values['rollback-log']) });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exit(1);
    return;
  }

  if (!values.shop) {
    console.error('Error: --shop <slug> is required.\n' + USAGE);
    process.exit(1);
  }

  if (values['dry-run']) {
    if (!values['plan-out']) {
      console.error('Error: --dry-run requires --plan-out <dir>.\n' + USAGE);
      process.exit(1);
    }
    const sourceDir = values['source-dir'] ? path.resolve(values['source-dir']) : resolveShopDir(values.shop);
    const metadataMap = values['metadata-map']
      ? JSON.parse(fs.readFileSync(path.resolve(values['metadata-map']), 'utf8'))
      : {};
    const res = buildMigrationPlan({
      shopSlug: values.shop,
      sourceDir,
      planOutDir: path.resolve(values['plan-out']),
      metadataMap,
    });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exit(1);
    return;
  }

  if (values.apply) {
    const planDir = values['plan-dir'] || values['plan-out'];
    if (!planDir || !values['plan-sha256']) {
      console.error('Error: --apply requires --plan-dir <dir> and --plan-sha256 <hash>.\n' + USAGE);
      process.exit(1);
    }
    const res = applyMigrationPlan({
      shopSlug: values.shop,
      planDir: path.resolve(planDir),
      expectedPlanSha256: values['plan-sha256'],
      targetDir: values['target-dir'] ? path.resolve(values['target-dir']) : null,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.error('Error: specify one of --dry-run, --apply, or --rollback.\n' + USAGE);
  process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
