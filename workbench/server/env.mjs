import fs from 'node:fs';
import path from 'node:path';
import {
  REPO_ROOT,
  WORKBENCH_ROOT,
  resolveDefaultStudioDataDir,
  resolveExternalStudioDataDir,
  resolveLegacyStudioDataDir,
} from './paths.mjs';

export {
  REPO_ROOT,
  WORKBENCH_ROOT,
  resolveDefaultStudioDataDir,
  resolveExternalStudioDataDir,
  resolveLegacyStudioDataDir,
};
export const DEFAULT_ENV_PATH = path.join(WORKBENCH_ROOT, '.env.local');
export const DEFAULT_DATA_DIR = resolveDefaultStudioDataDir();
export const DEFAULT_DIST_DIR = path.join(WORKBENCH_ROOT, 'dist-packages');
export const DEFAULT_WEB_DIR = path.join(WORKBENCH_ROOT, 'web');

const VISION_PROVIDERS = new Set(['demo', 'openai-compat']);
const IMAGE_PROVIDERS = new Set(['demo', 'openai-image', 'gemini-image', 'custom-http']);

/** 仅解析 .env 文本为键值表，不修改 process.env，也不打印任何值 */
export function parseEnvText(text) {
  const result = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eq = cleaned.indexOf('=');
    if (eq <= 0) continue;
    const key = cleaned.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = cleaned.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    } else if (value.includes(' #')) {
      value = value.slice(0, value.indexOf(' #')).trim();
    }
    result[key] = value;
  }
  return result;
}

/** 读取 workbench/.env.local（不存在时返回空对象，不报错） */
export function readEnvFile(envPath = DEFAULT_ENV_PATH) {
  try {
    if (!envPath || !fs.existsSync(envPath)) return {};
    return parseEnvText(fs.readFileSync(envPath, 'utf8'));
  } catch {
    return {};
  }
}

export const loadEnv = readEnvFile;
export const loadEnvFile = readEnvFile;

function pick(env, file, key, fallback = '') {
  const fromProcess = env && env[key] !== undefined && env[key] !== '' ? env[key] : undefined;
  const fromFile = file && file[key] !== undefined && file[key] !== '' ? file[key] : undefined;
  const value = fromProcess ?? fromFile ?? fallback;
  return typeof value === 'string' ? value.trim() : value;
}

function parsePort(value, fallback = 4321) {
  const port = Number(value);
  if (Number.isInteger(port) && port >= 0 && port <= 65535) return port;
  return fallback;
}

/**
 * 读取可插拔配置。密钥仅存在于返回对象内部字段，
 * 不得写入日志、API 响应或导出文件；对外展示统一使用 getPublicStatus()。
 */
export function loadConfig(options = {}) {
  const env = options.env || process.env;
  const envPath = options.envPath || DEFAULT_ENV_PATH;
  const file = options.fileMap || (options.loadFile === false ? {} : readEnvFile(envPath));

  const requestedVisionProvider = (pick(env, file, 'VISION_PROVIDER', 'demo') || 'demo').toLowerCase();
  const requestedImageProvider = (pick(env, file, 'IMAGE_PROVIDER', 'demo') || 'demo').toLowerCase();
  const visionProvider = VISION_PROVIDERS.has(requestedVisionProvider) ? requestedVisionProvider : 'demo';
  const imageProvider = IMAGE_PROVIDERS.has(requestedImageProvider) ? requestedImageProvider : 'demo';

  const visionApiBase = pick(env, file, 'VISION_API_BASE', '');
  const visionApiKey = pick(env, file, 'VISION_API_KEY', '');
  const imageApiBase = pick(env, file, 'IMAGE_API_BASE', '');
  const imageApiKey = pick(env, file, 'IMAGE_API_KEY', '');

  const visionModel =
    pick(env, file, 'VISION_MODEL', '') ||
    (visionProvider === 'demo' ? 'flora-vision-demo' : 'gpt-4o-mini');
  const imageModel =
    pick(env, file, 'IMAGE_MODEL', '') ||
    (imageProvider === 'demo'
      ? 'flora-image-demo'
      : imageProvider === 'gemini-image'
        ? 'gemini-2.0-flash-preview-image-generation'
        : 'gpt-image-1');

  const hasVisionKey = Boolean(visionApiKey);
  const hasImageKey = Boolean(imageApiKey);
  const visionLive = visionProvider !== 'demo' && hasVisionKey;
  const imageLive = imageProvider !== 'demo' && hasImageKey;

  return {
    visionProvider,
    visionModel,
    visionApiBase,
    visionApiKey,
    imageProvider,
    imageModel,
    imageApiBase,
    imageApiKey,
    hasVisionKey,
    hasImageKey,
    mode: visionLive || imageLive ? 'live' : 'demo',
    visionLive,
    imageLive,
    studioPort: parsePort(pick(env, file, 'STUDIO_PORT', '4321'), 4321),
    envPath,
    dataDir: resolveDefaultStudioDataDir({
      dataDir: options.dataDir,
      env,
      fileMap: file,
      repoRoot: options.repoRoot,
      homeDir: options.homeDir,
      platform: options.platform,
    }),
    distDir: options.distDir || DEFAULT_DIST_DIR,
    webDir: options.webDir || DEFAULT_WEB_DIR,
  };
}

export const getConfig = loadConfig;

/** 只返回允许暴露的模型配置状态，绝不含 API Key / Base URL 原文 */
export function getPublicStatus(config) {
  return {
    visionProvider: config.visionProvider,
    visionModel: config.visionModel,
    imageProvider: config.imageProvider,
    imageModel: config.imageModel,
    hasVisionKey: Boolean(config.hasVisionKey),
    hasImageKey: Boolean(config.hasImageKey),
    mode: config.mode === 'live' ? 'live' : 'demo',
  };
}

const CLOUD_SECRETS = [
  'CLOUDBASE_APIKEY', 'CLOUDBASE_API_KEY', 'FLORA_PUBLISH_ADMIN_SECRET',
  'TENCENT_SECRET_ID', 'TENCENT_SECRET_KEY', 'TENCENT_SESSION_TOKEN',
  'TENCENTCLOUD_SECRETID', 'TENCENTCLOUD_SECRETKEY', 'TENCENTCLOUD_SESSIONTOKEN',
  'COS_SECRET_ID', 'COS_SECRET_KEY', 'COS_SESSION_TOKEN', 'FLORA_PUBLISH_DATABASE_URL',
  'FLORA_PUBLISH_PGPASSWORD', 'DATABASE_URL', 'PGPASSWORD',
];

export function redactSecrets(text, config) {
  let value = String(text ?? '');
  const secrets = [config?.visionApiKey, config?.imageApiKey,
    ...CLOUD_SECRETS.flatMap(key => [config?.[key], process.env[key]])];
  // 先替换长凭据，避免共享前缀导致后半段泄漏。兼容 JSON 转义后的字符串。
  const tokens = secrets.filter(s => typeof s === 'string' && s)
    .flatMap(s => [s, JSON.stringify(s).slice(1, -1)]).sort((a, b) => b.length - a.length);
  for (const secret of new Set(tokens)) value = value.replaceAll(secret, '[REDACTED]');
  return value;
}

export const sanitizeSecret = redactSecrets;
export const getStatus = getPublicStatus;
