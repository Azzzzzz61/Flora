import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fs.realpathSync(fileURLToPath(new URL('..', import.meta.url)));
function overlaps(a, b) {
  const rel = path.relative(a.toLowerCase(), b.toLowerCase());
  return !rel || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}

// Only publish to an absent or empty destination. Never recursively remove a caller's path.
export function withBuildOutput(out, kind, build) {
  const target = out && path.resolve(out);
  const parent = target ? path.dirname(target) : fs.realpathSync(os.tmpdir());
  const real = fs.realpathSync(parent);
  const check = () => {
    if (!target) {
      if (overlaps(root, real)) throw new Error('临时目录与仓库重叠');
      return;
    }
    if (real !== parent || fs.realpathSync(parent) !== real || overlaps(root, target) || overlaps(target, root)) {
      throw new Error('输出目录与仓库重叠或包含链接');
    }
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink() || fs.readdirSync(target).length)) {
      throw new Error('构建目标必须为不存在或全新空目录');
    }
  };
  check();
  const tmp = fs.mkdtempSync(path.join(real, '.flora-' + kind + '-'));
  let moved = false;
  try {
    const result = build(tmp);
    if (target) {
      check();
      fs.renameSync(tmp, target);
      moved = true;
    }
    return result;
  } finally {
    if (!moved) fs.rmSync(tmp, { recursive: true, force: true });
  }
}
