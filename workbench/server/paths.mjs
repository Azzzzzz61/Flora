import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const WORKBENCH_ROOT = path.resolve(THIS_DIR, '..');
export const REPO_ROOT = path.resolve(WORKBENCH_ROOT, '..');

function pickNonEmpty(map, key) {
  if (!map || typeof map !== 'object') return '';
  const value = map[key];
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function resolveHomeDir(options = {}) {
  if (typeof options.homeDir === 'string' && options.homeDir.trim()) {
    return path.resolve(options.homeDir.trim());
  }
  const env = options.env || process.env;
  const fromEnv = pickNonEmpty(env, 'HOME') || pickNonEmpty(env, 'USERPROFILE');
  return path.resolve(fromEnv || os.homedir());
}

function expandLeadingTilde(rawPath, options = {}) {
  if (rawPath === '~') return resolveHomeDir(options);
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(resolveHomeDir(options), rawPath.slice(2));
  }
  return rawPath;
}

/**
 * 解析本机外部默认 Studio 运行数据目录（纯本机磁盘，严禁放入云盘同步目录）：
 * - macOS: ~/Library/Application Support/Flora-Studio/data
 * - 其他平台: ~/.flora-studio/data
 */
export function resolveExternalStudioDataDir(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const platform = opts.platform || process.platform;
  const home = resolveHomeDir(opts);
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Flora-Studio', 'data');
  }
  return path.join(home, '.flora-studio', 'data');
}

/** 解析旧版仓库内数据目录（仅作迁移前只读探测与平滑回退用） */
export function resolveLegacyStudioDataDir(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env || process.env;
  const repoRoot =
    (typeof opts.repoRoot === 'string' && opts.repoRoot.trim() && path.resolve(opts.repoRoot.trim())) ||
    (pickNonEmpty(env, 'FLORA_REPO_ROOT') && path.resolve(pickNonEmpty(env, 'FLORA_REPO_ROOT'))) ||
    REPO_ROOT;
  return path.join(repoRoot, 'workbench', 'data');
}

/**
 * Flora Studio 运行数据目录唯一权威解析器，严格按以下 3 级优先级解析：
 * 1. 显式参数 / CLI --data-dir（保障隔离单测与脚本定向调用零受影响）
 * 2. 环境变量 FLORA_STUDIO_DATA_DIR / FLORA_WORKBENCH_DATA_DIR（及可选 .env.local 键值表）
 * 3. 本机外部默认目录已存在时优先使用；否则若旧 <repo>/workbench/data 已存在则平滑回退；
 *    若两者均不存在（全新环境），默认使用本机外部目录，不再向小程序仓库根目录写入海量数据。
 */
export function resolveDefaultStudioDataDir(options = {}) {
  if (typeof options === 'string' && options.trim()) {
    return path.resolve(expandLeadingTilde(options.trim()));
  }
  const opts = options && typeof options === 'object' ? options : {};

  // 1. 显式参数优先
  if (typeof opts.dataDir === 'string' && opts.dataDir.trim()) {
    return path.resolve(expandLeadingTilde(opts.dataDir.trim(), opts));
  }

  // 2. 环境变量（及可选 .env.local 键值表）覆盖
  const env = opts.env || process.env;
  const fileMap = opts.fileMap || null;
  const envDir =
    pickNonEmpty(env, 'FLORA_STUDIO_DATA_DIR') ||
    pickNonEmpty(env, 'FLORA_WORKBENCH_DATA_DIR') ||
    pickNonEmpty(fileMap, 'FLORA_STUDIO_DATA_DIR') ||
    pickNonEmpty(fileMap, 'FLORA_WORKBENCH_DATA_DIR');
  if (envDir) {
    return path.resolve(expandLeadingTilde(envDir, opts));
  }

  // 3. 外部目录优先 > 旧仓库回退 > 全新环境默认外部目录
  const existsSync = typeof opts.existsSync === 'function' ? opts.existsSync : fs.existsSync;
  const externalDir = resolveExternalStudioDataDir(opts);
  if (existsSync(externalDir)) {
    return externalDir;
  }
  const legacyDir = resolveLegacyStudioDataDir(opts);
  if (existsSync(legacyDir)) {
    return legacyDir;
  }
  return externalDir;
}
