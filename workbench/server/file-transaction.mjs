import crypto from 'node:crypto';
import fs from 'node:fs';

// 仅用于独占写队列内的同步提交。备份放在原文件旁，回滚按相反顺序执行。
export function withFileTransaction(commit) {
  const changes = [];
  function record(undo, backup = '') {
    changes.push({ undo, backup });
  }
  function rollback(error, checkpoint = 0) {
    const failures = [];
    while (changes.length > checkpoint) {
      try {
        changes.pop().undo();
      } catch (err) {
        failures.push(err);
      }
    }
    if (failures.length) {
      throw new AggregateError([error, ...failures], '回滚未完成，已保留备份：' + failures[0].message);
    }
  }
  // 仅清理本次新建且仍为空的目录，保留任何历史版本和其他文件。
  function ensureDirectory(dir) {
    if (fs.existsSync(dir)) return;
    fs.mkdirSync(dir, { recursive: true });
    record(() => {
      if (fs.existsSync(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
    });
  }
  function backupName(target) {
    return target + '.backup-' + crypto.randomUUID();
  }
  function install(stage, target, replace = false) {
    if (fs.existsSync(target)) {
      if (!replace) throw new Error('目标已存在：' + target);
      const backup = backupName(target);
      fs.renameSync(target, backup);
      record(() => fs.renameSync(backup, target), backup);
    }
    fs.renameSync(stage, target);
    record(() => fs.rmSync(target, { recursive: true, force: true }));
  }
  // JSON 始终以 rename 原子替换，硬链接保留旧 inode，避免读者看到空窗。
  function snapshot(file) {
    if (!fs.existsSync(file)) {
      record(() => fs.rmSync(file, { force: true }));
      return;
    }
    const backup = backupName(file);
    fs.linkSync(file, backup);
    record(() => {
      if (fs.existsSync(file) && fs.statSync(file).ino === fs.statSync(backup).ino) fs.unlinkSync(backup);
      else fs.renameSync(backup, file);
    }, backup);
  }
  let result;
  try {
    result = commit({ record, ensureDirectory, install, snapshot, rollback, checkpoint: () => changes.length });
  } catch (error) {
    rollback(error);
    throw error;
  }
  for (const { backup } of changes) {
    if (!backup) continue;
    try {
      fs.rmSync(backup, { recursive: true, force: true });
    } catch (error) {
      console.warn('提交成功，旧备份清理失败', error.message);
    }
  }
  return result;
}
