#!/usr/bin/env node
/**
 * 历史新花材标记（isNewSpecies / job.newSpecies）确定性清洗与 QA 缓存同步工具。
 *
 * 仅当非仿真花束的 ingredients[].speciesId 或 newSpecies[].id 已在 species/species.json
 * 中存在且 status === 'published' 时，做最小确定性收口：
 *   1. 将对应 ingredients 条目的 isNewSpecies 置为 false；
 *   2. 从 job.newSpecies 中移除该已发布单花 slug；
 *   3. 按实时已发布单花词表（与 cloudbase-pack.mjs 同源）重算并原子更新 qa-cache.json。
 *
 * 严禁触碰任何 artificial 材质标记、未发布/不存在的单花、status、approvals、media、petSafe 等业务字段。
 * --apply 前强制校验 .studio.lock（存活锁立即拒写）并对 jobs.json / qa-cache.json 做 SHA-256 核验备份。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveWorkbenchDataDir, safeRealpath } from '../lib/paths.mjs';
import {
  explicitMaterialType,
  loadReadOnlyStudioSnapshot,
  recomputeCanonicalQaDigest,
} from '../lib/cloudbase-pack.mjs';
import {
  PET_DB_DIGEST,
  PET_SAFETY_DB,
  QA_CACHE_VERSION,
  QA_RULES_DIGEST,
  runAutoQA,
} from '../../../workbench/server/auto-qa.mjs';
import {
  assertQaApprovable,
  buildExportBouquet,
  validateQaForExport,
} from '../../../workbench/server/exporter.mjs';
import { withFileTransaction } from '../../../workbench/server/file-transaction.mjs';
import {
  StudioLockError,
  readStudioLock,
  withStudioLock,
} from '../../../workbench/server/studio-lock.mjs';
import { computePetSafety, petIssues } from '../../../workbench/shared/pet-safety.mjs';
import { resolveMaterialType } from '../../../workbench/shared/schema.mjs';

const USAGE = `Usage: node tools/asset-pipeline/cli/reconcile-species-flags.mjs [options]

Options:
  --data-dir <dir>   Flora Studio 数据目录（默认按 workbench/server/paths.mjs 权威解析）
  --dry-run          只读扫描与全量复跑验证，零写盘（默认）
  --apply            安全加锁、SHA-256 备份并原子回写 jobs.json 与 qa-cache.json
  --verify-all       复跑全部非仿真待审花束 QA（--dry-run 下默认开启）
  --no-verify-all    仅复跑命中的待清洗花束 QA
  --json             以 JSON 格式输出结构化报告
  --help, -h         显示帮助信息
`;

export function parseCliArgs(argv) {
  const opts = {
    dataDir: '',
    apply: false,
    dryRun: false,
    verifyAll: null,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--apply') {
      opts.apply = true;
    } else if (arg === '--verify-all') {
      opts.verifyAll = true;
    } else if (arg === '--no-verify-all') {
      opts.verifyAll = false;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--data-dir') {
      const val = argv[i + 1];
      if (!val || val.startsWith('-')) throw new Error('--data-dir 缺少目录参数');
      opts.dataDir = val;
      i += 1;
    } else if (arg.startsWith('--data-dir=')) {
      opts.dataDir = arg.slice('--data-dir='.length);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  if (opts.apply && opts.dryRun) {
    throw new Error('--dry-run 与 --apply 互斥，请仅指定其一');
  }
  if (!opts.apply) opts.dryRun = true;
  if (opts.verifyAll === null) opts.verifyAll = opts.dryRun;
  return opts;
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function formatYyyymmdd(date = new Date()) {
  const y = String(date.getFullYear());
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function formatHms(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}${mm}${ss}`;
}

function atomicWriteCompactJson(filePath, payload) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(payload) + '\n', {
      encoding: 'utf8',
      flag: 'wx',
      flush: true,
    });
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    throw error;
  }
}

function nextGeneration() {
  return `g-${Date.now().toString(36)}-reconcile-${crypto.randomBytes(3).toString('hex')}`;
}

/**
 * 只读检查 .studio.lock 状态与持锁 PID 存活情况（绝不修改或清理锁文件）。
 */
export function inspectStudioLock(dataDir) {
  const holder = readStudioLock(dataDir);
  if (!holder) {
    return { locked: false, alive: false, holder: null };
  }
  let alive = true;
  if (
    holder.host === os.hostname() &&
    Number.isSafeInteger(holder.pid) &&
    holder.pid > 0
  ) {
    try {
      process.kill(holder.pid, 0);
      alive = true;
    } catch (err) {
      alive = err?.code !== 'ESRCH';
    }
  }
  return { locked: true, alive, holder };
}

/**
 * 写前安全前置：锁存在且 PID 存活（或任何未清理的 .studio.lock）必须立即拒绝退出。
 */
export function assertNoActiveStudioLock(dataDir) {
  const info = inspectStudioLock(dataDir);
  if (!info.locked) return info;
  const h = info.holder || {};
  const detail = h.pid
    ? `pid=${h.pid}, owner=${h.owner || 'unknown'}, port=${h.port ?? 'unknown'}, startedAt=${h.startedAt || 'unknown'}`
    : '锁文件已存在但元数据不可解析';
  if (info.alive) {
    throw new StudioLockError(
      `拒绝 --apply：检测到存活进程持有 .studio.lock（${detail}），请先安全停止运行中的 Flora Studio 后再执行`,
      { code: 'STUDIO_LOCK_ACTIVE', lockPath: h.lockPath || '', holder: h },
    );
  }
  throw new StudioLockError(
    `拒绝 --apply：检测到未清理的 .studio.lock（${detail}），严禁自动偷锁，请人工核实后清理`,
    { code: 'STUDIO_LOCK_STALE', lockPath: h.lockPath || '', holder: h },
  );
}

/**
 * 精确最小清洗单条花束任务：
 * - 仿真花束（artificial）零触碰；
 * - 仅将已在 species.json 中 status === 'published' 的花材条目的 isNewSpecies 置为 false，
 *   并从 job.newSpecies 移除该已发布 slug；
 * - 绝不触碰未发布/不存在单花、status、approvals、media、petSafe、bouquet 等其他业务字段。
 */
export function reconcileJobSpeciesFlags(job, publishedIdSet) {
  if (!job || typeof job !== 'object') {
    return { changed: false, job, clearedIngredientSpeciesIds: [], removedNewSpeciesIds: [] };
  }
  const mat = explicitMaterialType(job);
  if (mat.value === 'artificial' || resolveMaterialType(job) === 'artificial') {
    return { changed: false, job, clearedIngredientSpeciesIds: [], removedNewSpeciesIds: [] };
  }

  const clearedIngredientSpeciesIds = [];
  let ingredientsChanged = false;
  const origIngredients = Array.isArray(job.ingredients) ? job.ingredients : null;
  const nextIngredients = origIngredients
    ? origIngredients.map((item) => {
        if (
          item &&
          typeof item === 'object' &&
          item.role !== 'wrapping' &&
          item.isNewSpecies === true &&
          typeof item.speciesId === 'string' &&
          publishedIdSet.has(item.speciesId)
        ) {
          ingredientsChanged = true;
          clearedIngredientSpeciesIds.push(item.speciesId);
          return { ...item, isNewSpecies: false };
        }
        return item;
      })
    : origIngredients;

  const removedNewSpeciesIds = [];
  let newSpeciesChanged = false;
  const origNewSpecies = Array.isArray(job.newSpecies) ? job.newSpecies : null;
  const nextNewSpecies = origNewSpecies
    ? origNewSpecies.filter((sp) => {
        if (sp && typeof sp === 'object' && typeof sp.id === 'string' && publishedIdSet.has(sp.id)) {
          newSpeciesChanged = true;
          removedNewSpeciesIds.push(sp.id);
          return false;
        }
        return true;
      })
    : origNewSpecies;

  if (!ingredientsChanged && !newSpeciesChanged) {
    return { changed: false, job, clearedIngredientSpeciesIds: [], removedNewSpeciesIds: [] };
  }

  return {
    changed: true,
    job: {
      ...job,
      ...(origIngredients ? { ingredients: nextIngredients } : {}),
      ...(origNewSpecies ? { newSpecies: nextNewSpecies } : {}),
    },
    clearedIngredientSpeciesIds,
    removedNewSpeciesIds,
  };
}

function jobShopLabel(job) {
  return (
    String(job?.sourceMeta?.shopId || job?.sourceMeta?.handle || job?.sourceMeta?.blogger || '').trim() ||
    '(early)'
  );
}

function createVerifiedBackup(dataDir, now = new Date()) {
  const backupsRoot = path.join(dataDir, '_backups');
  fs.mkdirSync(backupsRoot, { recursive: true });
  const baseName = `${formatYyyymmdd(now)}-pre-vocab-reconcile`;
  let backupDir = path.join(backupsRoot, baseName);
  if (fs.existsSync(backupDir) && fs.readdirSync(backupDir).length > 0) {
    backupDir = path.join(backupsRoot, `${baseName}-${formatHms(now)}-${crypto.randomBytes(2).toString('hex')}`);
  }
  fs.mkdirSync(backupDir, { recursive: true });

  const files = {};
  for (const name of ['jobs.json', 'qa-cache.json']) {
    const src = path.join(dataDir, name);
    const dst = path.join(backupDir, name);
    const srcSha = sha256File(src);
    const srcBytes = fs.statSync(src).size;
    fs.copyFileSync(src, dst);
    const dstSha = sha256File(dst);
    const dstBytes = fs.statSync(dst).size;
    if (srcSha !== dstSha || srcBytes !== dstBytes) {
      throw new Error(`备份校验失败（${name} SHA-256 或字节数不一致），已中止写盘`);
    }
    files[name] = { bytes: dstBytes, sha256: dstSha };
  }
  const manifest = {
    createdAt: now.toISOString(),
    dataDir,
    files,
  };
  fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return { backupDir, files };
}

function evaluateJobWithPublishedCatalog(job, dataDir, publishedSpecies) {
  const jobDir = path.join(dataDir, 'jobs', job.id);
  const qa = runAutoQA(job, {
    jobDir,
    catalog: publishedSpecies,
    petSafetyDb: PET_SAFETY_DB,
  });
  const canonicalDigest = recomputeCanonicalQaDigest(qa);
  const digestMatch = Boolean(canonicalDigest) && canonicalDigest === qa.qaDigest;
  const qaValidation = validateQaForExport(qa);
  let approvable = true;
  let approveError = '';
  try {
    assertQaApprovable(qa);
  } catch (err) {
    approvable = false;
    approveError = err?.message || String(err);
  }

  const mat = explicitMaterialType(job);
  const petAssess = computePetSafety(job.ingredients, PET_SAFETY_DB, job.newSpecies, mat.value);
  const pIssues = petIssues(job, PET_SAFETY_DB, publishedSpecies, petAssess);
  if (job.bouquet?.petSafe !== petAssess.computedPetSafe) {
    pIssues.push(`声明 petSafe=${job.bouquet?.petSafe} 与实算 ${petAssess.computedPetSafe} 不一致`);
  }

  let exportOk = true;
  let exportError = '';
  try {
    const newSpeciesIds = (Array.isArray(job.newSpecies) ? job.newSpecies : []).map((sp) => sp.id);
    buildExportBouquet(job, newSpeciesIds, { catalog: publishedSpecies });
  } catch (err) {
    exportOk = false;
    exportError = err?.message || String(err);
  }

  const ok =
    qa.summary.blocked === 0 &&
    qa.summary.warned === 0 &&
    qa.summary.canApprove === true &&
    digestMatch &&
    qaValidation.ok &&
    approvable &&
    pIssues.length === 0 &&
    exportOk;

  return {
    ok,
    qa,
    canonicalDigest,
    digestMatch,
    blocked: qa.summary.blocked,
    warned: qa.summary.warned,
    qaValidation,
    approvable,
    approveError,
    petIssues: pIssues,
    exportOk,
    exportError,
  };
}

/**
 * 执行历史新花材标记清洗（默认 dryRun 严格零写盘；apply 需无存活 .studio.lock）。
 */
export function reconcileSpeciesFlags(options = {}) {
  const apply = options.apply === true;
  const dryRun = !apply;
  const verifyAll = options.verifyAll !== undefined ? Boolean(options.verifyAll) : dryRun;
  const rawDir = options.dataDir ? safeRealpath(options.dataDir) : resolveWorkbenchDataDir(options.env || process.env);
  const lockInfo = inspectStudioLock(rawDir);

  if (apply) {
    assertNoActiveStudioLock(rawDir);
  }

  const execute = () => {
    const snapshot = loadReadOnlyStudioSnapshot(rawDir);
    const publishedSpecies = snapshot.species.filter((sp) => sp && sp.status === 'published');
    const publishedIdSet = new Set(publishedSpecies.map((sp) => sp.id));

    const nextJobs = [];
    const affectedJobs = [];
    const affectedByShop = {};
    let clearedIngredientFlags = 0;
    let removedNewSpeciesEntries = 0;
    let skippedArtificialJobs = 0;
    let nonArtificialPendingCount = 0;

    for (const rawJob of snapshot.jobs) {
      const mat = explicitMaterialType(rawJob);
      const isArtificial = mat.value === 'artificial' || resolveMaterialType(rawJob) === 'artificial';
      if (isArtificial) {
        skippedArtificialJobs += 1;
        nextJobs.push(rawJob);
        continue;
      }
      if (rawJob.status === 'ready_for_review') {
        nonArtificialPendingCount += 1;
      }
      const res = reconcileJobSpeciesFlags(rawJob, publishedIdSet);
      nextJobs.push(res.job);
      if (res.changed) {
        clearedIngredientFlags += res.clearedIngredientSpeciesIds.length;
        removedNewSpeciesEntries += res.removedNewSpeciesIds.length;
        const shop = jobShopLabel(res.job);
        affectedByShop[shop] = (affectedByShop[shop] || 0) + 1;
        affectedJobs.push({
          id: res.job.id,
          status: res.job.status,
          shop,
          clearedIngredientSpeciesIds: res.clearedIngredientSpeciesIds,
          removedNewSpeciesIds: res.removedNewSpeciesIds,
          job: res.job,
        });
      }
    }

    const affectedById = new Map(affectedJobs.map((item) => [item.id, item]));
    const updatedQaById = new Map();
    const failures = [];
    let verifiedCount = 0;
    let verifiedNonArtPendingCount = 0;
    let blockedCount = 0;
    let warnedCount = 0;
    let exportFailedCount = 0;
    let digestMismatchCount = 0;
    let petFailedCount = 0;

    for (const job of nextJobs) {
      const isAffected = affectedById.has(job.id);
      const mat = explicitMaterialType(job);
      const isArtificial = mat.value === 'artificial' || resolveMaterialType(job) === 'artificial';
      const isNonArtPending = !isArtificial && job.status === 'ready_for_review';
      const shouldEvaluate = isAffected || (verifyAll && isNonArtPending);
      if (!shouldEvaluate) continue;

      const evalRes = evaluateJobWithPublishedCatalog(job, snapshot.dataDir, publishedSpecies);
      verifiedCount += 1;
      if (isNonArtPending) verifiedNonArtPendingCount += 1;
      if (isAffected) updatedQaById.set(job.id, evalRes.qa);

      if (evalRes.blocked > 0) blockedCount += 1;
      if (evalRes.warned > 0) warnedCount += 1;
      if (!evalRes.exportOk) exportFailedCount += 1;
      if (!evalRes.digestMatch) digestMismatchCount += 1;
      if (evalRes.petIssues.length > 0) petFailedCount += 1;

      if (!evalRes.ok) {
        failures.push({
          id: job.id,
          status: job.status,
          affected: isAffected,
          blocked: evalRes.blocked,
          warned: evalRes.warned,
          digestMatch: evalRes.digestMatch,
          qaReasons: evalRes.qaValidation.reasons,
          approveError: evalRes.approveError,
          petIssues: evalRes.petIssues,
          exportError: evalRes.exportError,
        });
      }
    }

    let backup = null;
    let written = false;
    let newGeneration = snapshot.fingerprints.jobsGeneration;

    if (apply && affectedJobs.length > 0) {
      const affectedFailures = failures.filter((f) => f.affected);
      if (affectedFailures.length > 0) {
        const preview = affectedFailures
          .slice(0, 5)
          .map((f) => `${f.id}(blocked=${f.blocked},warned=${f.warned})`)
          .join(', ');
        throw new Error(`清洗后 QA 复跑未通过（${affectedFailures.length} 束：${preview}），已中止写盘`);
      }

      const now = new Date();
      const nowIso = now.toISOString();
      backup = createVerifiedBackup(snapshot.dataDir, now);
      newGeneration = nextGeneration();

      const nextEntries = { ...(snapshot.qaCacheDoc?.entries || {}) };
      for (const item of affectedJobs) {
        const qa = updatedQaById.get(item.id);
        const canonicalDigest = recomputeCanonicalQaDigest(qa);
        if (!qa || !canonicalDigest || canonicalDigest !== qa.qaDigest) {
          throw new Error(`任务 ${item.id} 的 qaDigest 与 7 字段规范重算值不一致，已中止写盘`);
        }
        nextEntries[item.id] = {
          jobUpdatedAt: item.job.updatedAt || '',
          petRevision: qa.petRevision || null,
          rulesDigest: qa.rulesDigest || QA_RULES_DIGEST,
          petDbDigest: qa.petDbDigest || PET_DB_DIGEST,
          qaDigest: canonicalDigest,
          qa,
        };
      }

      const nextJobsDoc = {
        ...snapshot.jobsDoc,
        generation: newGeneration,
        updatedAt: nowIso,
        jobs: nextJobs,
      };
      const nextQaCacheDoc = {
        ...snapshot.qaCacheDoc,
        version: QA_CACHE_VERSION,
        generation: newGeneration,
        rulesDigest: QA_RULES_DIGEST,
        petDbDigest: PET_DB_DIGEST,
        updatedAt: nowIso,
        entries: nextEntries,
      };

      const jobsFile = path.join(snapshot.dataDir, 'jobs.json');
      const qaCacheFile = path.join(snapshot.dataDir, 'qa-cache.json');
      const ledgerFile = path.join(snapshot.dataDir, 'import-ledger.json');
      let nextLedgerDoc = null;
      if (fs.existsSync(ledgerFile)) {
        try {
          const parsedLedger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
          if (
            parsedLedger &&
            typeof parsedLedger === 'object' &&
            parsedLedger.generation === snapshot.fingerprints.jobsGeneration
          ) {
            nextLedgerDoc = { ...parsedLedger, generation: newGeneration, updatedAt: nowIso };
          }
        } catch {
          nextLedgerDoc = null;
        }
      }

      withFileTransaction((tx) => {
        tx.snapshot(qaCacheFile);
        tx.snapshot(jobsFile);
        if (nextLedgerDoc) tx.snapshot(ledgerFile);
        atomicWriteCompactJson(qaCacheFile, nextQaCacheDoc);
        atomicWriteCompactJson(jobsFile, nextJobsDoc);
        if (nextLedgerDoc) atomicWriteCompactJson(ledgerFile, nextLedgerDoc);
      });

      // 落盘后只读复验：确认 generation 同步且每条受影响任务的 7 字段摘要完全一致
      const reloaded = loadReadOnlyStudioSnapshot(snapshot.dataDir);
      if (
        reloaded.fingerprints.jobsGeneration !== newGeneration ||
        reloaded.fingerprints.qaCacheGeneration !== newGeneration
      ) {
        throw new Error('回写后 generation 校验不一致');
      }
      for (const item of affectedJobs) {
        const entry = reloaded.qaCacheDoc.entries?.[item.id];
        const recomputed = recomputeCanonicalQaDigest(entry?.qa);
        if (!entry || !recomputed || recomputed !== entry.qaDigest || recomputed !== entry.qa?.qaDigest) {
          throw new Error(`回写后任务 ${item.id} 的 qa-cache 摘要校验失败`);
        }
      }
      written = true;
    }

    return {
      ok: failures.length === 0,
      mode: apply ? 'apply' : 'dry-run',
      dataDir: snapshot.dataDir,
      written,
      backup,
      generation: newGeneration,
      lock: {
        lockedAtStart: lockInfo.locked,
        aliveAtStart: lockInfo.alive,
        pid: lockInfo.holder?.pid ?? null,
        port: lockInfo.holder?.port ?? null,
      },
      stats: {
        publishedSpeciesCount: publishedSpecies.length,
        totalSpeciesCount: snapshot.species.length,
        totalJobs: snapshot.jobs.length,
        nonArtificialPendingCount,
        skippedArtificialJobs,
        affectedJobsCount: affectedJobs.length,
        affectedByShop,
        clearedIngredientFlags,
        removedNewSpeciesEntries,
        verifiedCount,
        verifiedNonArtPendingCount,
        blockedCount,
        warnedCount,
        exportFailedCount,
        digestMismatchCount,
        petFailedCount,
      },
      affectedJobIds: affectedJobs.map((item) => item.id),
      failures,
    };
  };

  if (apply) {
    return withStudioLock(rawDir, { owner: 'reconcile-species-flags' }, () => execute());
  }
  return execute();
}

function printReport(report) {
  const s = report.stats;
  const shopSummary = Object.entries(s.affectedByShop)
    .sort((a, b) => b[1] - a[1])
    .map(([shop, count]) => `${shop}=${count}`)
    .join(', ');
  console.log(`=== Flora 历史新花材标记清洗 (${report.mode}) ===`);
  console.log(`数据目录: ${report.dataDir}`);
  console.log(`已发布单花母库: ${s.publishedSpeciesCount}/${s.totalSpeciesCount}`);
  console.log(`任务总数: ${s.totalJobs}（非仿真待审 ${s.nonArtificialPendingCount} 束，跳过仿真花 ${s.skippedArtificialJobs} 束）`);
  console.log(
    `命中待清洗: ${s.affectedJobsCount} 束（${shopSummary || '无'}）| 清除 isNewSpecies: ${s.clearedIngredientFlags} 项 | 移除 job.newSpecies: ${s.removedNewSpeciesEntries} 项`,
  );
  console.log(
    `统一词表复跑校验: 已核验 ${s.verifiedCount} 束（非仿真待审 ${s.verifiedNonArtPendingCount}/${s.nonArtificialPendingCount}）| 红灯 ${s.blockedCount} | 黄灯 ${s.warnedCount} | 导出失败 ${s.exportFailedCount} | 摘要失配 ${s.digestMismatchCount} | 养宠异常 ${s.petFailedCount}`,
  );
  if (report.lock.lockedAtStart) {
    console.log(
      `锁状态: .studio.lock 存在（pid=${report.lock.pid ?? 'unknown'}, port=${report.lock.port ?? 'unknown'}, alive=${report.lock.aliveAtStart}）`,
    );
  }
  if (report.backup) {
    console.log(`SHA-256 备份目录: ${report.backup.backupDir}`);
    for (const [name, meta] of Object.entries(report.backup.files)) {
      console.log(`  - ${name}: ${meta.bytes} bytes, sha256=${meta.sha256}`);
    }
  }
  if (report.written) {
    console.log(`已原子回写 jobs.json 与 qa-cache.json（generation=${report.generation}）`);
  } else {
    console.log('磁盘状态: 零写盘（只读预览或无需变更）');
  }
  if (report.failures.length > 0) {
    console.error(`发现 ${report.failures.length} 束异常：`);
    for (const fail of report.failures.slice(0, 10)) {
      console.error(`  - ${fail.id}: blocked=${fail.blocked}, warned=${fail.warned}, reasons=${fail.qaReasons.join('；')}`);
    }
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help) {
      process.stdout.write(USAGE);
      process.exit(0);
    }
    const report = reconcileSpeciesFlags(opts);
    if (opts.json) {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    } else {
      printReport(report);
    }
    if (!report.ok) process.exit(1);
  } catch (error) {
    console.error(`✖ ${error?.message || error}`);
    process.exit(1);
  }
}
