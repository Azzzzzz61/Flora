#!/usr/bin/env node
/**
 * Flora CloudBase 本地零泄露增量同步客户端（tools/asset-pipeline/cli/sync-cloudbase.mjs）
 *
 * 严格遵循 cloudbase-arch-contract.md §3：
 * - 默认 --dry-run（100% 离线，零读云密钥、零网络请求、零修改 Studio/仓库）；
 * - 显式拒绝任何 --all / --force / --skip-qa / --skip-pet / --allow-unapproved 旁路；
 * - 真实 --apply 强制校验 --env <envId> 与 --expected-epoch <n>，执行
 *   plan → probe → upload(staging) → promote → seal 单事务 CAS → cleanup；
 * - 所有本机路径经 lib/paths.mjs 动态解析（优先 --data-dir，其次 resolveDefaultStudioDataDir）。
 */
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { batchLength, PLAN_PART_SIZE } from '../../../cloudfunctions/_shared/publish-batches.mjs';
import { freezePlan } from '../../../cloudfunctions/_shared/release-integrity.mjs';
import { canonicalJson, sha256Hex } from '../../../cloudfunctions/_shared/validation-core.mjs';
import { mapWithConcurrency } from '../../../cloudfunctions/_shared/concurrency.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveWorkbenchDataDir } from '../lib/paths.mjs';
import { buildCloudbaseReleaseBundle, diffBundleAgainstPrevious } from '../lib/cloudbase-pack.mjs';

const BATCH_BACKOFF_MS = [2000, 5000, 10000];

const FORBIDDEN_FLAGS = new Set([
  '--all',
  '--force',
  '-f',
  '--skip-qa',
  '--skip-pet',
  '--allow-unapproved',
  '--bypass-qa',
]);

export function printHelp() {
  console.log(`Usage: node tools/asset-pipeline/cli/sync-cloudbase.mjs [options]

Flora CloudBase 零泄露增量发布与离线预检 CLI（默认 --dry-run）

Options:
  --dry-run                       默认安全离线模式：零读密钥、零网络、零写 Studio/仓库
  --apply                         执行受控发布状态机（必须同时指定 --env 与 --expected-epoch）
  --env-file <path>               仅 --apply 读取，默认依次查找 .env.cloudbase.local 或 .env
  --env <envId>                   目标 CloudBase 环境 ID（--apply 必填，须命中授权环境）
  --expected-epoch <n>            预期当前目录代际（--apply 必填，非负整数，用于单事务 CAS）
  --concurrency <n>               暂存上传并发数（1..8，默认 2）
  --data-dir <dir>                Studio 只读数据目录（默认经 paths.mjs 自动解析）
  --manifest-in <file>            上一份已验证对象清单 JSON，用于离线差集对比
  --migration-approvals <file>    首批既有发布迁移签核单 JSON（逐条绑定内容与媒体 SHA-256）
  --cache-dir <dir>               本地转码缓存目录（仅复用内容寻址转码产物）
  --json                          输出脱敏结构化 JSON（仅统计、错误码、公开 ID 与字节差）
  --help, -h                      打印本帮助信息

Security Guardrails:
  禁止使用 --all / --force / --skip-qa / --skip-pet / --allow-unapproved 等任何旁路开关。
`);
}

export function parseSyncCliArgs(argv) {
  if (argv.includes('--apply') && argv.includes('--dry-run')) throw new Error('[CONFLICTING_MODES]');
  const opts = {
    help: false,
    dryRun: true,
    apply: false,
    env: '',
    expectedEpoch: null,
    dataDir: '',
    manifestIn: '',
    migrationApprovals: '',
    cacheDir: '',
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (FORBIDDEN_FLAGS.has(arg)) {
      throw new Error(`[FORBIDDEN_FLAG] 严禁使用旁路参数 ${arg}`);
    }
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
      opts.apply = false;
    } else if (arg === '--apply') {
      opts.apply = true;
      opts.dryRun = false;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--env-file') {
      if (opts.envFilePath || !argv[i + 1]?.trim() || argv[i + 1].startsWith('-')) throw new Error('[INVALID_ARG]');
      opts.envFilePath = path.resolve(argv[++i]);
    } else if (arg === '--env') {
      opts.env = String(argv[++i] || '').trim();
    } else if (arg === '--expected-epoch') {
      const raw = argv[++i];
      if (raw === undefined || !/^\d+$/.test(String(raw))) {
        throw new Error('[INVALID_ARG] --expected-epoch 必须为非负整数');
      }
      opts.expectedEpoch = Number(raw);
    } else if (arg === '--concurrency') {
      if (opts.uploadConcurrency !== undefined || !/^[1-8]$/.test(argv[i + 1])) throw new Error('[INVALID_ARG]');
      opts.uploadConcurrency = Number(argv[++i]);
    } else if (arg === '--data-dir') {
      opts.dataDir = String(argv[++i] || '').trim();
    } else if (arg === '--manifest-in') {
      opts.manifestIn = String(argv[++i] || '').trim();
    } else if (arg === '--migration-approvals') {
      opts.migrationApprovals = String(argv[++i] || '').trim();
    } else if (arg === '--cache-dir') {
      opts.cacheDir = String(argv[++i] || '').trim();
    } else {
      throw new Error('[UNKNOWN_ARG] 不支持的参数');
    }
  }

  if (opts.apply) {
    if (!opts.env) throw new Error('[MISSING_ENV] --apply 模式必须显式提供 --env <envId>');
    if (!Number.isInteger(opts.expectedEpoch) || opts.expectedEpoch < 0) {
      throw new Error('[MISSING_EPOCH] --apply 模式必须显式提供 --expected-epoch <n>');
    }
  }
  opts.uploadConcurrency ??= 2;
  return opts;
}

export function loadOptionalJsonFile(filePath) {
  if (!filePath) return null;
  let fd;
  try {
    const resolved = path.resolve(filePath);
    const real = fs.realpathSync(resolved);
    if (real !== resolved || !/\.json$/i.test(real) || /(?:^|\/)\.env|credential|secret|private[.-]|service[-_]?account|token|password|keyfile/i.test(real)) throw new Error();
    fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024) throw new Error();
    return JSON.parse(fs.readFileSync(fd, 'utf8'));
  } catch { throw new Error('[INVALID_JSON_INPUT]'); }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

function extractPrevObjectKeys(manifestInObj) {
  if (!manifestInObj || typeof manifestInObj !== 'object') return null;
  if (Array.isArray(manifestInObj.objectKeys)) return new Set(manifestInObj.objectKeys);
  if (Array.isArray(manifestInObj.objects)) {
    return new Set(manifestInObj.objects.map((o) => (typeof o === 'string' ? o : o?.key)).filter(Boolean));
  }
  return null;
}



/**
 * 核心发布编排入口（支持离线 dry-run 与注入式 adminTransport 执行受控状态机）。
 */
export async function runSyncCloudbase(options = {}) {
  if (options.apply && options.dryRun) throw new Error('[CONFLICTING_MODES]');
  const uploadConcurrency = options.uploadConcurrency === undefined ? 2 : options.uploadConcurrency;
  if (!Number.isInteger(uploadConcurrency) || uploadConcurrency < 1 || uploadConcurrency > 8) throw new Error('[INVALID_ARG]');
  const mode = options.apply ? 'apply' : 'dry-run';
  const dataDir = resolveWorkbenchDataDir(options.envVars || process.env, {
    dataDir: options.dataDir || undefined,
  });
  const migrationApprovals = options.migrationApprovalsObj
    || loadOptionalJsonFile(options.migrationApprovals, 'migration-approvals');
  const prevManifest = options.prevManifestObj
    || loadOptionalJsonFile(options.manifestIn, 'manifest-in');
  const prevKeys = extractPrevObjectKeys(prevManifest);

  const networkStats = { requests: 0, uploads: 0 };

  // 1. 构建并校验只读快照产物（dry-run 绝不读取任何云凭据、绝不发网络请求、绝不写 Studio/仓库）
  const packResult = buildCloudbaseReleaseBundle({
    dataDir,
    migrationApprovals,
    cacheDir: options.cacheDir || null,
    sceneConfig: options.sceneConfig || null,
    cwebpBin: options.cwebpBin || 'cwebp',
    beforeDriftCheckHook: options.beforeDriftCheckHook || null,
  });

  if (!packResult.ok) {
    const countsByCode = {};
    for (const f of packResult.findings) {
      countsByCode[f.code] = (countsByCode[f.code] || 0) + 1;
    }
    return {
      ok: false,
      mode,
      code: 'GATE_BLOCKED',
      stats: packResult.stats,
      petAudit: packResult.petAudit,
      findingCounts: countsByCode,
      findings: packResult.findings.map(({ code, kind, id, detail }) => ({ code, kind, id, detail })),
      networkRequests: networkStats.requests,
      studioWrites: 0,
    };
  }

  const { bundle } = packResult;
  const offlineDiff = diffBundleAgainstPrevious(bundle, prevKeys);

  if (mode === 'dry-run') {
    return {
      ok: true,
      mode: 'dry-run',
      version: bundle.version,
      manifestKey: bundle.manifestKey,
      firstKey: bundle.firstKey,
      petDigest: bundle.petDigest,
      approvalDigest: bundle.approvalDigest,
      stats: packResult.stats,
      petAudit: packResult.petAudit,
      diff: {
        remoteUnknown: offlineDiff.remoteUnknown,
        uploadCount: offlineDiff.toUpload.length,
        uploadMediaCount: offlineDiff.uploadMediaCount,
        uploadJsonCount: offlineDiff.uploadJsonCount,
        reusedCount: offlineDiff.reusedCount,
        uploadBytes: offlineDiff.uploadBytes,
      },
      objectKeys: bundle.objectList.map((o) => o.key),
      networkRequests: 0,
      studioWrites: 0,
    };
  }

  return publishBundle(packResult, options);
}

// 仅使用显式注入的受控通道。生产入口在快照、毒理、签核与漂移校验全部通过后调用。
export async function publishBundle(packResult, options) {
  if (!packResult.ok || !options.apply || options.dryRun) throw new Error('[INVALID_ARG]');
  const { bundle } = packResult;
  const uploadConcurrency = options.uploadConcurrency ?? 2;
  if (!Number.isInteger(uploadConcurrency) || uploadConcurrency < 1 || uploadConcurrency > 8) throw new Error('[INVALID_ARG]');
  const networkStats = { requests: 0, uploads: 0 };
  const mode = 'apply';
  // 2. --apply 模式：必须命中授权环境并提供受控 adminTransport
  const allowedEnvs = options.allowedEnvs || (process.env.FLORA_ALLOWED_ENVS ? process.env.FLORA_ALLOWED_ENVS.split(',').map((s) => s.trim()).filter(Boolean) : []);
  if (allowedEnvs.length > 0 && !allowedEnvs.includes(options.env)) {
    return {
      ok: false,
      mode: 'apply',
      code: 'ENV_NOT_AUTHORIZED',
      findings: [{ code: 'ENV_NOT_AUTHORIZED', kind: 'env', id: options.env, detail: '目标环境未在授权清单中' }],
      networkRequests: 0,
      studioWrites: 0,
    };
  }

  const client = options.adminTransport;
  if (!client || typeof client.callAdmin !== 'function' || typeof client.uploadStaging !== 'function') {
    throw new Error('[CONFIG_UNVERIFIED] --apply 缺少受控发布通道（adminTransport），拒绝执行远端写入');
  }

  const objectMetaList = bundle.objectList.map(({ key, sha256, bytes, contentType }) => ({
    key,
    sha256,
    bytes,
    contentType,
  }));

  const initialRetries = client.retryCount ?? 0;
  let batchRetries = 0;
  const progress = () => ({
    uploaded: networkStats.uploads, retries: (client.retryCount ?? 0) - initialRetries + batchRetries,
  });
  const failed = (stage, code) => ({
    ok: false, mode, stage, code, message: '发布请求失败', ...progress(),
    networkRequests: networkStats.requests, studioWrites: 0,
  });

  const log = stage => options.onProgress?.({ ...progress(), stage });
  const transport = {
    async callAdmin(op, input, waitForRetry) {
      try {
        networkStats.requests++;
        const { code, data } = await client.callAdmin(op, input, waitForRetry);
        if (!Number.isInteger(code)) throw new Error();
        if (code !== 0) return { code, message: '发布请求失败' };
        const head = op.endsWith('.status') ? data.head : data;
        if (op.endsWith('.plan')) {
          if (data.totalObjects !== total || data.planDigest !== planDigest || typeof data.noOp !== 'boolean') throw new Error();
        }
        if (op.endsWith('.seal') || op.endsWith('.status') || op.endsWith('.plan')) {
          if (!Number.isSafeInteger(head.epoch) || (head.previous != null && !/^[0-9a-f]{64}$/.test(head.previous))) throw new Error();
        }
        if (!op.endsWith('.status') && data.version !== input.version) throw new Error();
        return { code, data };
      } catch { throw new Error('[ADMIN_CALL_FAILED]'); }
    },
    async uploadStaging(...args) {
      try { return await client.uploadStaging(...args); }
      catch { throw new Error('[STAGING_UPLOAD_FAILED]'); }
    },
  };
  const { version, manifestKey, firstKey, petDigest, approvalDigest, members } = bundle;
  const meta = { version, manifestKey, firstKey, petDigest, approvalDigest,
    speciesN: members.species.length, bouquetN: members.bouquets.length, minSchema: bundle.minSchema ?? 1 };
  const total = objectMetaList.length;
  const { planDigest } = freezePlan(meta, objectMetaList, members);
  const common = { env: options.env, version, expectedEpoch: options.expectedEpoch };
  const plan = { ...meta, ...common };
  if (Buffer.byteLength(JSON.stringify({ objects: objectMetaList, members })) > 1_500_000) {
    plan.parts = [];
    for (let i = 0; i < total; i += PLAN_PART_SIZE) {
      const cut = list => list.slice(i, i + PLAN_PART_SIZE);
      const part = { objects: cut(objectMetaList), members: { bouquets: cut(members.bouquets), species: cut(members.species) } };
      log('plan part ' + (plan.parts.length + 1) + '/' + Math.ceil(total / PLAN_PART_SIZE));
      const { code, data } = await transport.callAdmin('catalog.admin.planPart', { ...common, part });
      if (code !== 0) return failed('planPart', code);
      if (data.hash !== sha256Hex(canonicalJson(part))) throw new Error('[ADMIN_CALL_FAILED]');
      plan.parts.push(data.hash);
    }
  } else Object.assign(plan, { objects: objectMetaList, members });
  log('plan');
  const planRes = await transport.callAdmin('catalog.admin.plan', plan);
  if (planRes.code !== 0) return failed('plan', planRes.code);
  if (planRes.data.epoch !== options.expectedEpoch) throw new Error('[ADMIN_CALL_FAILED]');
  const sorted = [...objectMetaList].sort((a,b) => a.key < b.key ? -1 : 1);

  function ranges(start) {
    if (!Number.isSafeInteger(start) || start < 0 || start > total) throw new Error('[ADMIN_CALL_FAILED]');
    const list = [];
    for (let offset = start; offset < total;) {
      const limit = batchLength(sorted, offset);
      list.push({ offset, limit });
      offset += limit;
    }
    return list;
  }
  async function runBatches(action, start, expectedEpoch, consume) {
    const batches = ranges(start);
    for (const [i, { offset, limit }] of batches.entries()) {
      const label = action + ' batch ' + (i + 1) + '/' + batches.length;
      log(label);
      const input = { ...common, planDigest, expectedEpoch, offset, limit };
      // 传输层瞬态失败和云函数明确返回的 50301 共用本批额度，客户端超时不进入重试。
      let retries = 0;
      async function waitForRetry(minMs = 0) {
        if (retries >= BATCH_BACKOFF_MS.length) throw new Error('[ADMIN_CALL_FAILED]');
        const delay = Math.max(minMs, BATCH_BACKOFF_MS[retries]) + Math.floor(Math.random() * 500);
        retries++;
        batchRetries++;
        log(label + ' 重试 ' + retries + '/' + BATCH_BACKOFF_MS.length);
        await (options.sleep ?? sleep)(delay);
      }
      const send = () => transport.callAdmin('catalog.admin.' + action, input, waitForRetry);
      let result = await send();
      while (result.code === 50301 && retries < BATCH_BACKOFF_MS.length) {
        await waitForRetry();
        result = await send();
      }
      const { code, data } = result;
      if (code !== 0) return failed(action, code);
      if (data.totalObjects !== total || data.offset !== offset || data.processed !== limit) throw new Error('[ADMIN_CALL_FAILED]');
      if (action !== 'probe' && (!Number.isSafeInteger(data.nextOffset) || data.nextOffset < offset + limit ||
          data.nextOffset > total || data.done !== (data.nextOffset === total))) throw new Error('[ADMIN_CALL_FAILED]');
      consume?.(data);
    }
  }

  async function cleanup(start, epoch) {
    let failure;
    try {
      failure = await runBatches('cleanup', start, epoch);
    } catch {
      failure = failed('cleanup', 'CLEANUP_PENDING');
    }
    if (failure) return { ...failure, committed: true, version, epoch };
  }

  if (planRes.data.noOp) {
    const failure = await cleanup(planRes.data.cleanupOffset, options.expectedEpoch);
    if (failure) return failure;
    return {
      ok: true,
      mode: 'apply',
      noOp: true,
      ...progress(),
      epoch: planRes.data.epoch,
      version: bundle.version,
      stats: packResult.stats,
      diff: {
        remoteUnknown: false,
        uploadCount: 0,
        uploadMediaCount: 0,
        uploadJsonCount: 0,
        reusedCount: objectMetaList.length,
        uploadBytes: 0,
      },
      networkRequests: networkStats.requests,
      studioWrites: 0,
    };
  }

  const start = planRes.data.promoteOffset;
  const missingList = [];
  const probeError = await runBatches('probe', start, options.expectedEpoch, data => {
    const keys = new Map(sorted.slice(data.offset, data.offset + data.processed).map(o => [o.key, o]));
    if (!Array.isArray(data.missingObjects) || data.existingCount !== data.processed - data.missingObjects.length) {
      throw new Error('[ADMIN_CALL_FAILED]');
    }
    for (const target of data.missingObjects) {
      const obj = keys.get(target.key);
      if (!obj || target.sha256 !== obj.sha256 || target.contentType !== obj.contentType || target.bytes !== obj.bytes) {
        throw new Error('[ADMIN_CALL_FAILED]');
      }
      keys.delete(target.key);
      missingList.push(target);
    }
  });
  if (probeError) return probeError;
  let uploadMediaCount = 0;
  let uploadJsonCount = 0;
  let uploadBytes = 0;
  let completed = 0;
  log('upload 0/' + missingList.length);
  await mapWithConcurrency(missingList, uploadConcurrency, async (target) => {
    const localObj = bundle.objects.get(target.key);
    if (!localObj) {
      throw new Error(`[LOCAL_OBJECT_MISSING] 缺少本地待上传对象`);
    }
    networkStats.requests += 1;
    const receipt = await transport.uploadStaging(target.key, localObj.buffer, {
      sha256: localObj.sha256,
      bytes: localObj.bytes,
      contentType: localObj.contentType,
      ...(target.uploadUrl ? { uploadUrl: target.uploadUrl } : {}),
    });
    // Only the V2 adapter maps the exact STORAGE_KEY_ALREADY_EXISTS response to false.
    if (receipt?.created !== false) networkStats.uploads++;
    completed++;
    options.onProgress?.({ ...progress(), stage: completed % 50 === 0 || completed === missingList.length
      ? 'upload ' + completed + '/' + missingList.length : undefined });
    if (receipt?.created === false) return;
    if (target.key.endsWith('.json')) uploadJsonCount += 1;
    else uploadMediaCount += 1;
    uploadBytes += localObj.bytes;
  });

  const promoteError = await runBatches('promote', start, options.expectedEpoch, data => {
    if (!Number.isSafeInteger(data.promoted) || data.promoted < 0 || !Number.isSafeInteger(data.reused) ||
        data.reused < 0 || data.promoted + data.reused !== data.processed) throw new Error('[ADMIN_CALL_FAILED]');
    options.onProgress?.({ ...progress(), promotedThrough: data.nextOffset, total });
  });
  if (promoteError) return promoteError;

  log('seal');
  let result;
  let recoveredFromStatus = false;
  try {
    const sealed = await transport.callAdmin('catalog.admin.seal', {
      ...common, planDigest, approvalDigest,
    });
    if (sealed.code !== 0) return failed('seal', sealed.code);
    result = sealed.data;
    if (result.epoch !== options.expectedEpoch + 1 || result.verifiedObjects !== total) throw new Error();
  } catch {
    log('status');
    const status = await transport.callAdmin('catalog.admin.status', { env: options.env, version: bundle.version });
    result = status.data?.head;
    if (status.code !== 0 || result?.version !== bundle.version || result.epoch !== options.expectedEpoch + 1) {
      return failed('seal', 'SEAL_RESPONSE_LOST');
    }
    recoveredFromStatus = true;
  }
  const cleanupError = await cleanup(0, result.epoch);
  if (cleanupError) return cleanupError;
  return {
    ok: true, mode, noOp: Boolean(result.noOp), recoveredFromStatus, ...progress(),
    epoch: result.epoch, version: result.version, previous: result.previous, stats: packResult.stats,
    diff: {
      remoteUnknown: false, uploadCount: networkStats.uploads, uploadMediaCount, uploadJsonCount,
      reusedCount: total - networkStats.uploads, uploadBytes,
    },
    networkRequests: networkStats.requests, studioWrites: 0,
  };
}

async function main() {
  const opts = parseSyncCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  // 仅在 --apply 模式下懒加载真实传输层与根 .env；--dry-run 保持 100% 离线零读凭据
  if (opts.apply) {
    const { createCloudbaseAdminTransport } = await import('../lib/cloudbase-transport.mjs');
    opts.adminTransport = createCloudbaseAdminTransport({ env: opts.env, envFilePath: opts.envFilePath });
  }
  let uploaded = 0;
  let retries = 0;
  opts.onProgress = p => {
    uploaded = p.uploaded;
    retries = p.retries;
    if (!opts.json && p.stage) {
      console.error('[' + p.stage + '] 已上传 ' + uploaded + '，重试 ' + p.retries);
    }
  };
  let result;
  try { result = await runSyncCloudbase(opts); }
  catch (error) {
    if (opts.apply) console.error(`已上传 ${uploaded}，重试 ${Math.max(retries, opts.adminTransport.retryCount)}`);
    throw error;
  }
  // Findings may contain arbitrary local parser diagnostics. Only emit counters and codes.
  const { findings, petAudit, ...safe } = result;
  if (opts.json) {
    console.log(JSON.stringify(safe, null, 2));
  } else if (result.ok) {
    console.log(
      `✓ Flora sync-cloudbase [${result.mode}] PASS: version=${result.version.slice(0, 12)} ` +
      `species=${result.stats.publishedSpeciesCount} bouquets=${result.stats.publishedBouquetCount} ` +
      `upload=${result.diff.uploadCount} reused=${result.diff.reusedCount} ` +
      `uploadBytes=${result.diff.uploadBytes} network=${result.networkRequests} retries=${result.retries ?? 0}`,
    );
  } else {
    console.error(`✖ Flora sync-cloudbase [${result.mode}] BLOCKED (${result.code}) 已上传 ${result.uploaded ?? 0}，重试 ${result.retries ?? 0}`);
    if (result.committed) console.error('目录已翻代，暂存清理未完成。使用 --expected-epoch ' + result.epoch + ' 续跑清理。');
    if (result.findingCounts) {
      console.error('  Counts:', JSON.stringify(result.findingCounts));
    }

  }
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    const code = /^\[(CONFLICTING_MODES|INVALID_ARG|INVALID_JSON_INPUT|ADMIN_CALL_FAILED|STAGING_UPLOAD_FAILED|CONFIG_UNVERIFIED|ENV_NOT_AUTHORIZED)\]/.exec(err?.message)?.[1];
    console.error('✖ sync-cloudbase ' + (code || 'SYNC_FAILED'));
    process.exitCode = 2;
  });
}
