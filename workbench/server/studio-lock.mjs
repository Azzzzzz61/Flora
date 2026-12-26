import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const STUDIO_LOCK_FILE = '.studio.lock';

export class StudioLockError extends Error {
  constructor(message, { code = 'STUDIO_LOCKED', lockPath = '', holder = null } = {}) {
    super(message);
    this.name = 'StudioLockError';
    this.code = code;
    this.statusCode = 409;
    this.lockPath = lockPath;
    this.holder = holder;
  }
}

/**
 * 解析规范化的数据目录真实路径（确保符号链接或相对路径映射到同一把 .studio.lock）。
 */
export function canonicalDataDir(dataDir) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new Error('acquireStudioLock 需要有效的 dataDir');
  }
  const resolved = path.resolve(dataDir);
  fs.mkdirSync(resolved, { recursive: true });
  return fs.realpathSync(resolved);
}

export function studioLockPath(dataDir) {
  return path.join(canonicalDataDir(dataDir), STUDIO_LOCK_FILE);
}

/** 只读查看当前锁文件元信息（不修改、不清理、不偷锁） */
export function readStudioLock(dataDir) {
  let lockPath;
  try {
    lockPath = path.join(fs.realpathSync(dataDir), STUDIO_LOCK_FILE);
  } catch {
    return null;
  }
  if (!fs.existsSync(lockPath)) return null;
  try {
    const raw = fs.readFileSync(lockPath, 'utf8').trim();
    if (!raw) return { raw: '', lockPath };
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? { ...parsed, lockPath } : { raw, lockPath };
  } catch {
    return { raw: '[unparseable]', lockPath };
  }
}

function writeMetadataInPlace(fd, meta) {
  const payload = Buffer.from(JSON.stringify(meta) + '\n', 'utf8');
  fs.ftruncateSync(fd, 0);
  let written = 0;
  while (written < payload.length) {
    written += fs.writeSync(fd, payload, written, payload.length - written, written);
  }
  try {
    fs.fsyncSync(fd);
  } catch {
    // 某些临时文件系统不支持 fsync，不阻断锁写入
  }
}

/**
 * 获取 canonical dataDir/.studio.lock 独占锁：
 * - 使用内核原子 O_CREAT|O_EXCL ('wx') 创建，绝不替换锁 inode，绝不按 TTL 偷锁；
 * - 写入 pid / host / owner / startedAt / port / token 元信息；
 * - update() 仅原地覆写同一 fd，保持 inode 不变；
 * - release() 校验 (dev, ino) 一致后才 unlink，绝不误删他进程锁。
 */
export function acquireStudioLock(dataDir, options = {}) {
  const dirReal = canonicalDataDir(dataDir);
  const lockPath = path.join(dirReal, STUDIO_LOCK_FILE);
  const token = crypto.randomBytes(16).toString('hex');
  const meta = {
    pid: process.pid,
    host: os.hostname(),
    owner: String(options.owner || 'flora-studio').trim() || 'flora-studio',
    startedAt: new Date().toISOString(),
    port: Number.isInteger(options.port) ? options.port : null,
    token,
  };

  let fd;
  try {
    fd = fs.openSync(lockPath, 'wx', 0o600);
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      const holder = readStudioLock(dirReal);
      // SIGKILL 后仅报告已确认的同机死进程。PID 复用、权限不足或元数据不全均不得偷锁。
      let stale = false;
      if (holder?.host === os.hostname() && Number.isSafeInteger(holder.pid) && holder.pid > 0 &&
          Number.isFinite(Date.parse(holder.startedAt)) && /^[a-f0-9]{32}$/.test(holder.token)) {
        try {
          process.kill(holder.pid, 0);
        } catch (err) {
          stale = err.code === 'ESRCH';
        }
      }
      const holderSummary = holder && holder.pid
        ? `pid=${holder.pid}, owner=${holder.owner || 'unknown'}, port=${holder.port ?? 'binding'}, startedAt=${holder.startedAt || 'unknown'}`
        : '另一进程正在占用（锁文件已存在）';
      throw new StudioLockError(
        `Flora Studio 数据目录已被独占锁定（${lockPath}）：${holderSummary}${stale ? "（进程已退出，请人工核实后清理陈旧锁）" : ""}`,
        { code: stale ? 'STUDIO_LOCK_STALE' : 'STUDIO_LOCKED', lockPath, holder },
      );
    }
    throw error;
  }

  let stat;
  try {
    stat = fs.fstatSync(fd);
    writeMetadataInPlace(fd, meta);
  } catch (error) {
    try {
      const current = fs.lstatSync(lockPath);
      if (current.dev === stat?.dev && current.ino === stat.ino) fs.unlinkSync(lockPath);
    } catch {
      // 路径已不存在
    } finally {
      fs.closeSync(fd);
    }
    throw error;
  }

  const dev = stat.dev;
  const ino = stat.ino;
  let released = false;

  function verifyOwnInode() {
    if (released) return false;
    try {
      const current = fs.lstatSync(lockPath);
      if (!current.isFile() || current.dev !== dev || current.ino !== ino) return false;
      const owner = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      return owner.token === token && owner.pid === meta.pid && owner.startedAt === meta.startedAt &&
        owner.port === meta.port && owner.host === meta.host && owner.owner === meta.owner;
    } catch {
      return false;
    }
  }

  function release() {
    if (released) return false;
    const owned = verifyOwnInode();
    released = true;
    process.removeListener('exit', onProcessExit);
    let unlinked = false;
    try {
      const current = fs.lstatSync(lockPath);
      if (owned && current.dev === dev && current.ino === ino) {
        fs.unlinkSync(lockPath);
        unlinked = true;
      }
    } catch {
      // 锁文件可能已被外部移除，不抛错
    } finally {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    return unlinked;
  }

  function onProcessExit() {
    release();
  }

  process.on('exit', onProcessExit);

  function update(patch = {}) {
    if (released) throw new StudioLockError('锁已释放，无法更新元信息', { code: 'STUDIO_LOCK_RELEASED', lockPath });
    if (!verifyOwnInode()) {
      throw new StudioLockError('锁 inode 已失效，拒绝写入', { code: 'STUDIO_LOCK_LOST', lockPath });
    }
    if (patch.port !== undefined) meta.port = Number.isInteger(patch.port) ? patch.port : null;
    if (typeof patch.owner === 'string' && patch.owner.trim()) meta.owner = patch.owner.trim();
    writeMetadataInPlace(fd, meta);
    return { ...meta };
  }

  function isHeld() {
    return !released && verifyOwnInode();
  }

  return {
    dataDir: dirReal,
    lockPath,
    dev,
    ino,
    token,
    get meta() {
      return { ...meta };
    },
    get released() {
      return released;
    },
    update,
    release,
    isHeld,
  };
}

export function assertStudioLockHeld(lock, dataDir) {
  if (!lock || typeof lock.isHeld !== 'function' || !lock.isHeld()) {
    throw new StudioLockError('未持有有效的 .studio.lock 独占锁，拒绝写入数据目录', {
      code: 'STUDIO_LOCK_REQUIRED',
      lockPath: dataDir ? studioLockPath(dataDir) : '',
    });
  }
  if (dataDir) {
    const dirReal = canonicalDataDir(dataDir);
    if (lock.dataDir !== dirReal) {
      throw new StudioLockError(`锁目录不匹配：持有 ${lock.dataDir}，请求 ${dirReal}`, {
        code: 'STUDIO_LOCK_MISMATCH',
        lockPath: lock.lockPath,
      });
    }
  }
  return true;
}

/**
 * 供 CLI 导入/维护脚本使用的统一锁包装器：同步或异步回调执行完自动释放自有锁。
 */
export function withStudioLock(dataDir, options, fn) {
  let opts = options;
  let callback = fn;
  if (typeof options === 'function') {
    callback = options;
    opts = {};
  }
  const lock = acquireStudioLock(dataDir, opts);
  try {
    const result = callback(lock);
    if (result && typeof result.then === 'function') {
      return result.finally(() => {
        lock.release();
      });
    }
    lock.release();
    return result;
  } catch (error) {
    lock.release();
    throw error;
  }
}

export default {
  STUDIO_LOCK_FILE,
  StudioLockError,
  canonicalDataDir,
  studioLockPath,
  readStudioLock,
  acquireStudioLock,
  assertStudioLockHeld,
  withStudioLock,
};
