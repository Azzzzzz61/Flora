#!/usr/bin/env node
/** 花束形态迁移。只读路径不创建目录、不加锁、不启动 Studio。 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolveWorkbenchDataDir } from '../lib/paths.mjs';
import {
  assertSnapshotUnchanged, computeBouquetApprovalFingerprint, explicitMaterialType,
  loadReadOnlyStudioSnapshot, recomputeCanonicalQaDigest,
} from '../lib/cloudbase-pack.mjs';
import { resolveAllowedMediaSource, resolveStrictRegularFile, sha256FileBytes } from '../lib/cloudbase-media.mjs';
import { BOUQUET_FORMS, deriveJobCluster, hasPlantReferences } from '../../../workbench/shared/schema.mjs';
import { currentPetRevision } from '../../../workbench/shared/pet-revision.mjs';
import { assertStudioLockHeld, withStudioLock } from '../../../workbench/server/studio-lock.mjs';
import { withFileTransaction } from '../../../workbench/server/file-transaction.mjs';
import { atomicWriteJson, isValidJobId } from '../../../workbench/server/store.mjs';
import { PET_DB_DIGEST, QA_CACHE_VERSION, QA_RULES_DIGEST, runAutoQA } from '../../../workbench/server/auto-qa.mjs';
import { assertQaApprovable, buildExportBouquet } from '../../../workbench/server/exporter.mjs';

const LEDGER = 'import-ledger.json';

function readOptional(dir, name) {
  if (!fs.existsSync(path.join(dir, name))) return null;
  const file = resolveStrictRegularFile(dir, [name], name);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function inspect(snapshot) {
  const { jobs, dataDir, qaCacheDoc: cache, jobsDoc } = snapshot;
  if (!jobs.length || !jobsDoc.generation || jobsDoc.generation !== cache.generation ||
      cache.version !== QA_CACHE_VERSION || cache.petDbDigest !== PET_DB_DIGEST) {
    throw new Error('任务、预审代际或毒理摘要不一致');
  }
  const ledger = readOptional(dataDir, LEDGER);
  if (ledger && ledger.generation !== jobsDoc.generation) throw new Error('导入回执与任务代际不一致');
  const published = BOUQUET_FORMS.map(() => 0);
  const pet = BOUQUET_FORMS.map(() => 0);
  const seen = new Set();
  const rows = [];
  let artificial = 0;
  let changed = 0;
  for (const job of jobs) {
    const { id, bouquet } = job;
    const material = explicitMaterialType(job);
    if (!isValidJobId(id) || seen.has(id) || !material.ok || !bouquet) throw new Error('任务或材质异常 ' + id);
    seen.add(id);
    const { form, clusterKey } = deriveJobCluster(job);
    const index = BOUQUET_FORMS.indexOf(form);
    if (index < 0) throw new Error('形态无法映射 ' + id);
    if (bouquet.form !== form || bouquet.clusterKey !== clusterKey) changed++;
    const next = { ...job, bouquet: { ...bouquet, form, clusterKey } };
    if (material.value === 'artificial') {
      if (job.status !== 'ready_for_review' || job.approvals?.length || job.approvedAt ||
          bouquet.petSafe !== false || hasPlantReferences(job)) throw new Error('仿真隔离异常 ' + id);
      artificial++;
      rows.push({ next });
      continue;
    }
    if (job.status !== 'published') throw new Error('非仿真任务未发布 ' + id);
    published[index]++;
    if (bouquet.petSafe === true) pet[index]++;
    const entry = cache.entries?.[id];
    const approval = job.approvals?.at(-1);
    const qa = entry?.qa;
    if (!qa || entry.jobUpdatedAt !== job.updatedAt || entry.rulesDigest !== cache.rulesDigest ||
        entry.petDbDigest !== PET_DB_DIGEST || qa.petDbDigest !== PET_DB_DIGEST ||
        qa.rulesDigest !== cache.rulesDigest || !currentPetRevision(job, qa) ||
        recomputeCanonicalQaDigest(qa) !== entry.qaDigest || qa.qaDigest !== entry.qaDigest) {
      throw new Error('预审摘要异常 ' + id);
    }
    assertQaApprovable(qa);
    if (!approval?.approvedBy?.trim() || !approval.approvedAt?.trim() ||
        approval.qaDigest !== entry.qaDigest || approval.petDbDigest !== PET_DB_DIGEST) {
      throw new Error('缺少有效签核或签核摘要不一致 ' + id);
    }
    // 先对原始值验签，不能让归一化把已改动的旧内容伪装成已签核。
    const cover = resolveAllowedMediaSource(dataDir, 'bouquet', id);
    const coverSha = sha256FileBytes(cover);
    const original = computeBouquetApprovalFingerprint(job, coverSha);
    for (const [key, value] of Object.entries(original)) {
      if (approval[key] !== undefined && approval[key] !== value) throw new Error('原签核指纹不一致 ' + id);
    }
    rows.push({ next, coverSha });
  }
  const stats = { total: jobs.length, published, pet, artificial, changed };
  return { stats, rows, ledger };
}

// 此命令针对切流前已核对的整批快照。显式校验数量，防止缺行或错目录被签入。
const BASELINE = {
  total: 1413, published: [576, 186, 176, 135, 99, 75, 74, 73],
  pet: [60, 19, 2, 13, 15, 6, 4, 5], artificial: 19,
};

function verifyCounts(stats, expected) {
  for (const key of Object.keys(BASELINE)) {
    if (JSON.stringify(stats[key]) !== JSON.stringify(expected[key])) {
      throw new Error('快照与迁移基线不符 ' + JSON.stringify(stats));
    }
  }
}

function backupFiles(dir, names, now) {
  const root = path.join(dir, '_backups');
  fs.mkdirSync(root, { recursive: true });
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error('备份目录禁止符号链接');
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(now);
  const target = path.join(root, date + '-pre-form-v2-migration');
  // 同日失败后只复用逐文件一致的备份，绝不覆盖原件。
  if (fs.existsSync(target)) {
    if (fs.lstatSync(target).isSymbolicLink()) throw new Error('备份目录禁止符号链接');
    const saved = readOptional(target, 'sha256.json');
    for (const name of names) {
      const digest = sha256FileBytes(resolveStrictRegularFile(dir, [name], name));
      if (saved?.[name] !== digest || sha256FileBytes(resolveStrictRegularFile(target, [name], name)) !== digest) {
        throw new Error('已有备份不一致 ' + name);
      }
    }
    return target;
  }
  fs.mkdirSync(target, { mode: 0o700 });
  const hashes = {};
  for (const name of names) {
    const src = resolveStrictRegularFile(dir, [name], name);
    const dest = path.join(target, name);
    hashes[name] = sha256FileBytes(src);
    fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
    if (sha256FileBytes(dest) !== hashes[name]) throw new Error('备份校验失败 ' + name);
  }
  atomicWriteJson(path.join(target, 'sha256.json'), hashes);
  return target;
}

function applyMigration(snapshot, plan, expected, lock) {
  const { dataDir, jobsDoc, qaCacheDoc, species } = snapshot;
  const catalog = species.filter(s => s.status === 'published');
  const entries = {};
  const jobs = plan.rows.map(({ next, coverSha }) => {
    const { id } = next;
    const qa = runAutoQA(next, { jobDir: path.join(dataDir, 'jobs', id), catalog });
    if (qa.qaDigest !== recomputeCanonicalQaDigest(qa) || !currentPetRevision(next, qa)) {
      throw new Error('新预审摘要异常 ' + id);
    }
    entries[id] = {
      jobUpdatedAt: next.updatedAt, petRevision: qa.petRevision,
      rulesDigest: QA_RULES_DIGEST, petDbDigest: PET_DB_DIGEST, qaDigest: qa.qaDigest, qa,
    };
    if (next.status !== 'published') return next;
    assertQaApprovable(qa);
    buildExportBouquet(next, (next.newSpecies || []).map(sp => sp.id), { catalog });
    const fingerprint = computeBouquetApprovalFingerprint(next, coverSha);
    const approvals = [...next.approvals];
    const index = approvals.length - 1;
    approvals[index] = { ...approvals[index], ...fingerprint, qaDigest: qa.qaDigest };
    return { ...next, approvals };
  });

  const now = new Date();
  const header = { generation: 'g-form-v2-' + crypto.randomUUID(), updatedAt: now.toISOString() };
  const docs = {
    'qa-cache.json': { ...qaCacheDoc, ...header, rulesDigest: QA_RULES_DIGEST, entries },
    'jobs.json': { ...jobsDoc, ...header, jobs },
  };
  if (plan.ledger) docs[LEDGER] = { ...plan.ledger, ...header };
  assertSnapshotUnchanged(snapshot);
  assertStudioLockHeld(lock, dataDir);
  const backup = backupFiles(dataDir, Object.keys(docs), now);
  assertSnapshotUnchanged(snapshot);
  withFileTransaction(tx => {
    for (const [name, doc] of Object.entries(docs)) {
      assertStudioLockHeld(lock, dataDir);
      const file = path.join(dataDir, name);
      tx.snapshot(file);
      atomicWriteJson(file, doc);
      if (fs.readFileSync(file, 'utf8').trim() !== JSON.stringify(doc)) throw new Error('写入复核失败 ' + name);
    }
    const check = inspect(loadReadOnlyStudioSnapshot(dataDir));
    verifyCounts(check.stats, expected);
    if (check.stats.changed) throw new Error('仍有未迁移形态或聚类键');
  });
  return backup;
}

export function migrateFormsV2({ dataDir, apply = false, expected = BASELINE }) {
  const dir = fs.realpathSync(dataDir);
  function run(lock) {
    const snapshot = loadReadOnlyStudioSnapshot(dir);
    const plan = inspect(snapshot);
    verifyCounts(plan.stats, expected);
    assertSnapshotUnchanged(snapshot);
    const backup = apply && plan.stats.changed ? applyMigration(snapshot, plan, expected, lock) : null;
    return { ...plan.stats, petDbDigest: PET_DB_DIGEST, written: !!backup, backup };
  }
  return apply ? withStudioLock(dir, { owner: 'migrate-forms-v2' }, run) : run();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: {
    help: { type: 'boolean' }, snapshot: { type: 'string' }, 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: node tools/asset-pipeline/cli/migrate-forms-v2.mjs [--snapshot <目录>] [--dry-run | --apply]');
    process.exit(0);
  }
  if (values.apply && values['dry-run']) throw new Error('--apply 与 --dry-run 互斥');
  const dataDir = values.snapshot ?? resolveWorkbenchDataDir();
  console.log(JSON.stringify(migrateFormsV2({ dataDir, apply: values.apply })));
}
