import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveDefaultStudioDataDir,
  resolveExternalStudioDataDir,
} from '../../../workbench/server/paths.mjs';

const THIS_FILE = fileURLToPath(import.meta.url);
const DEFAULT_REPO_ROOT = path.resolve(path.dirname(THIS_FILE), '..', '..', '..');
const DEFAULT_MAC_ORCA_BIN = '/Applications/Orca.app/Contents/Resources/bin/orca';

/**
 * Resolve a path through realpathSync when possible; if the leaf does not yet
 * exist, resolve the deepest existing ancestor via realpathSync and re-join.
 */
export function safeRealpath(targetPath) {
  const abs = path.resolve(String(targetPath || '.'));
  try {
    return fs.realpathSync(abs);
  } catch {
    const tail = [];
    let cur = abs;
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.unshift(path.basename(cur));
      cur = parent;
      try {
        const realAncestor = fs.realpathSync(cur);
        return path.join(realAncestor, ...tail);
      } catch {
        // keep walking upward
      }
    }
  }
}

export function assertWithinRoot(rootDir, targetPath, label = 'path') {
  const realRoot = safeRealpath(rootDir);
  const realTarget = safeRealpath(targetPath);
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
    throw new Error(`${label} escapes root directory: ${targetPath}`);
  }
  return realTarget;
}

export function resolveHomeDir(env = process.env) {
  const raw = env.HOME || env.USERPROFILE || os.homedir();
  return safeRealpath(raw);
}

export function resolveRepoRoot(env = process.env) {
  if (env.FLORA_REPO_ROOT && env.FLORA_REPO_ROOT.trim()) {
    return safeRealpath(env.FLORA_REPO_ROOT.trim());
  }
  return safeRealpath(DEFAULT_REPO_ROOT);
}

export function resolveAssetsRoot(env = process.env) {
  if (env.FLORA_ASSETS_ROOT && env.FLORA_ASSETS_ROOT.trim()) {
    return safeRealpath(env.FLORA_ASSETS_ROOT.trim());
  }
  return safeRealpath(path.join(resolveHomeDir(env), 'Projects', 'Flora-Assets'));
}

export function resolveMediaRoot(env = process.env) {
  if (env.FLORA_MEDIA_ROOT && env.FLORA_MEDIA_ROOT.trim()) {
    return safeRealpath(env.FLORA_MEDIA_ROOT.trim());
  }
  return safeRealpath(path.join(resolveAssetsRoot(env), 'media'));
}

export function resolveDownloadsDir(env = process.env) {
  if (env.FLORA_DOWNLOADS_DIR && env.FLORA_DOWNLOADS_DIR.trim()) {
    return safeRealpath(env.FLORA_DOWNLOADS_DIR.trim());
  }
  return safeRealpath(path.join(resolveHomeDir(env), 'Downloads'));
}

export function resolveOrcaCli(env = process.env) {
  if (env.ORCA_CLI_COMMAND && env.ORCA_CLI_COMMAND.trim()) {
    return env.ORCA_CLI_COMMAND.trim();
  }
  if (fs.existsSync(DEFAULT_MAC_ORCA_BIN)) {
    return safeRealpath(DEFAULT_MAC_ORCA_BIN);
  }
  return 'orca';
}

export function resolveShopDir(slug, env = process.env) {
  if (!slug || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(slug)) {
    throw new Error(`Invalid shop slug: ${slug}`);
  }
  const assetsRoot = resolveAssetsRoot(env);
  return assertWithinRoot(path.join(assetsRoot, 'shops'), path.join(assetsRoot, 'shops', slug), 'shopDir');
}

export function resolveSpeciesBatchDir(batchId, env = process.env) {
  if (!batchId || !/^[a-z0-9][a-z0-9_-]{1,63}$/i.test(batchId)) {
    throw new Error(`Invalid species batch id: ${batchId}`);
  }
  const assetsRoot = resolveAssetsRoot(env);
  const speciesRoot = path.join(assetsRoot, 'species');
  const batchesDir = assertWithinRoot(
    path.join(speciesRoot, 'batches'),
    path.join(speciesRoot, 'batches', batchId),
    'speciesBatchDir',
  );
  if (fs.existsSync(batchesDir)) {
    return batchesDir;
  }
  if (batchId.toLowerCase() !== 'batches') {
    const legacyDir = assertWithinRoot(speciesRoot, path.join(speciesRoot, batchId), 'speciesBatchDir');
    if (fs.existsSync(legacyDir)) {
      return legacyDir;
    }
  }
  return batchesDir;
}

export function resolveRegistryPath(env = process.env) {
  return path.join(resolveAssetsRoot(env), 'registry', 'shops-registry.json');
}

export { resolveDefaultStudioDataDir, resolveExternalStudioDataDir };

export function resolveWorkbenchDataDir(env = process.env, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const repoRoot = opts.repoRoot || resolveRepoRoot(env);
  const homeDir = opts.homeDir || resolveHomeDir(env);
  const resolved = resolveDefaultStudioDataDir({
    dataDir: opts.dataDir,
    env,
    repoRoot,
    homeDir,
    platform: opts.platform,
    existsSync: opts.existsSync,
  });
  return safeRealpath(resolved);
}

export function resolveWorkbenchMediaTools(env = process.env) {
  return path.join(resolveRepoRoot(env), 'workbench', 'server', 'media-tools.py');
}

export function resolvePipelineRoot() {
  return safeRealpath(path.resolve(path.dirname(THIS_FILE), '..'));
}
