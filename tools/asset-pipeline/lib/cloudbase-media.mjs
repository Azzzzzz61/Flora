import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const TRANSCODE_PY = path.join(THIS_DIR, 'cloudbase-transcode.py');

export const MEDIA_ENCODER_SPEC = Object.freeze({
  specVersion: 'flora-media-v2',
  thumbMaxWidth: 640,
  webpQuality: 80,
  bouquetMainMaxWidth: 1200,
  speciesMainMaxWidth: 960,
  jpegQuality: 85,
});

const SAFE_JOB_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/;
const SAFE_SPECIES_ID_REGEX = /^[a-z0-9][a-z0-9-]{1,63}$/;

export function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function sha256FileBytes(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

/**
 * 逐段 lstat + realpath + 普通文件 + 根目录包含关系校验。
 * 拒绝任何中间目录或目标文件为符号链接、路径穿越或越界逃逸。
 */
export function resolveStrictRegularFile(rootDir, relativeSegments, label = 'media') {
  if (!Array.isArray(relativeSegments) || relativeSegments.length === 0) {
    throw new Error(`[MEDIA_PATH_INVALID] ${label} 缺少相对路径段`);
  }
  const rootAbs = path.resolve(rootDir);
  let rootReal;
  try {
    rootReal = fs.realpathSync(rootAbs);
  } catch {
    throw new Error(`[MEDIA_ROOT_MISSING] ${label} 根目录不存在`);
  }

  let cursor = rootReal;
  for (let i = 0; i < relativeSegments.length; i += 1) {
    const seg = relativeSegments[i];
    if (typeof seg !== 'string' || !seg || seg === '.' || seg === '..' || seg.includes('/') || seg.includes('\\') || seg.includes('\0')) {
      throw new Error(`[MEDIA_PATH_INVALID] ${label} 非法路径段`);
    }
    cursor = path.join(cursor, seg);
    let lst;
    try {
      lst = fs.lstatSync(cursor);
    } catch {
      throw new Error(`[MEDIA_MISSING] ${label} 文件不存在: ${relativeSegments.join('/')}`);
    }
    if (lst.isSymbolicLink()) {
      throw new Error(`[MEDIA_SYMLINK_FORBIDDEN] ${label} 禁止符号链接: ${relativeSegments.join('/')}`);
    }
    const isLast = i === relativeSegments.length - 1;
    if (!isLast && !lst.isDirectory()) {
      throw new Error(`[MEDIA_NOT_DIR] ${label} 中间段非目录: ${relativeSegments.join('/')}`);
    }
    if (isLast && !lst.isFile()) {
      throw new Error(`[MEDIA_NOT_FILE] ${label} 目标非普通文件: ${relativeSegments.join('/')}`);
    }
  }

  const realTarget = fs.realpathSync(cursor);
  if (realTarget !== rootReal && !realTarget.startsWith(rootReal + path.sep)) {
    throw new Error(`[MEDIA_ESCAPE] ${label} 越出根目录`);
  }
  return realTarget;
}

/**
 * 仅允许读取受控原件路径：
 * - 花束：jobs/<jobId>/media/cover/cover.jpg
 * - 单花：species/<speciesId>/images/specimen.jpg
 */
export function resolveAllowedMediaSource(dataDir, kind, id) {
  if (kind === 'bouquet') {
    if (typeof id !== 'string' || !SAFE_JOB_ID_REGEX.test(id)) {
      throw new Error(`[MEDIA_ID_INVALID] 非法花束任务 ID: ${id}`);
    }
    return resolveStrictRegularFile(dataDir, ['jobs', id, 'media', 'cover', 'cover.jpg'], `bouquet:${id}`);
  }
  if (kind === 'species') {
    if (typeof id !== 'string' || !SAFE_SPECIES_ID_REGEX.test(id)) {
      throw new Error(`[MEDIA_ID_INVALID] 非法单花 ID: ${id}`);
    }
    return resolveStrictRegularFile(dataDir, ['species', id, 'images', 'specimen.jpg'], `species:${id}`);
  }
  throw new Error(`[MEDIA_KIND_INVALID] 不支持的媒体类型: ${kind}`);
}

function cacheKeyFor(sourceSha256, kind) {
  return sha256Buffer(
    Buffer.from(
      JSON.stringify({
        sourceSha256,
        kind,
        spec: MEDIA_ENCODER_SPEC,
      }),
      'utf8',
    ),
  );
}

/**
 * 批量转码受控原件，按内容 SHA-256 映射为不可变对象键 `objects/<sha256>.<webp|jpg>`。
 * 支持本地只读/可写缓存目录复用；未传 cacheDir 时仅使用临时目录并在结束后清理，零写入仓库/Studio。
 */
export function transcodeMediaBatch(sources, { cacheDir = null, cwebpBin = 'cwebp' } = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-cb-media-'));
  const workDir = cacheDir ? path.resolve(cacheDir) : tempDir;
  if (cacheDir) fs.mkdirSync(workDir, { recursive: true });

  const resultsById = new Map();
  const objectBytesMap = new Map(); // key -> { key, sha256, bytes, contentType, buffer }
  const toEncode = [];
  const encoderInputsByCacheKey = new Map();

  try {
    for (const src of sources) {
      const sourceSha256 = src.sourceSha256 || sha256FileBytes(src.sourcePath);
      const ck = cacheKeyFor(sourceSha256, src.kind);
      const metaPath = path.join(workDir, `${ck}.meta.json`);
      const thumbPath = path.join(workDir, `${ck}.thumb.webp`);
      const mainPath = path.join(workDir, `${ck}.main.jpg`);

      if (cacheDir && fs.existsSync(metaPath) && fs.existsSync(thumbPath) && fs.existsSync(mainPath)) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
          const thumbBuf = fs.readFileSync(thumbPath);
          const mainBuf = fs.readFileSync(mainPath);
          if (
            meta.sourceSha256 === sourceSha256 &&
            sha256Buffer(thumbBuf) === meta.thumb.sha256 &&
            sha256Buffer(mainBuf) === meta.main.sha256
          ) {
            const thumbKey = `objects/${meta.thumb.sha256}.webp`;
            const mainKey = `objects/${meta.main.sha256}.jpg`;
            objectBytesMap.set(thumbKey, {
              key: thumbKey,
              sha256: meta.thumb.sha256,
              bytes: thumbBuf.length,
              contentType: 'image/webp',
              buffer: thumbBuf,
            });
            objectBytesMap.set(mainKey, {
              key: mainKey,
              sha256: meta.main.sha256,
              bytes: mainBuf.length,
              contentType: 'image/jpeg',
              buffer: mainBuf,
            });
            resultsById.set(src.refId, {
              ...meta,
              thumbKey,
              mainKey,
              fromCache: true,
            });
            continue;
          }
        } catch {
          // 缓存损坏时重新转码
        }
      }

      if (!encoderInputsByCacheKey.has(ck)) {
        const entry = {
          id: ck,
          kind: src.kind,
          sourcePath: src.sourcePath,
          sourceSha256,
          thumbOutPath: thumbPath,
          mainOutPath: mainPath,
          thumbMaxWidth: MEDIA_ENCODER_SPEC.thumbMaxWidth,
          mainMaxWidth:
            src.kind === 'bouquet'
              ? MEDIA_ENCODER_SPEC.bouquetMainMaxWidth
              : MEDIA_ENCODER_SPEC.speciesMainMaxWidth,
          webpQuality: MEDIA_ENCODER_SPEC.webpQuality,
          jpegQuality: MEDIA_ENCODER_SPEC.jpegQuality,
          refIds: [],
        };
        encoderInputsByCacheKey.set(ck, entry);
        toEncode.push(entry);
      }
      encoderInputsByCacheKey.get(ck).refIds.push(src.refId);
    }

    if (toEncode.length > 0) {
      const proc = spawnSync('python3', [TRANSCODE_PY], {
        encoding: 'utf8',
        input: JSON.stringify({
          cwebpBin,
          items: toEncode.map(({ refIds: _r, ...item }) => item),
        }),
        maxBuffer: 64 * 1024 * 1024,
      });
      if (proc.error || proc.status !== 0) {
        const detail = String(proc.stderr || proc.stdout || proc.error?.message || 'transcode error').slice(-400);
        throw new Error(`[MEDIA_TRANSCODE_FAILED] 混合媒体转码执行失败: ${detail}`);
      }
      const parsed = JSON.parse(proc.stdout);
      for (const res of parsed.results || []) {
        const task = encoderInputsByCacheKey.get(res.id);
        if (!res.ok) {
          throw new Error(`[MEDIA_TRANSCODE_ERROR] 媒体转码失败 (${task?.refIds?.join(',')}): ${res.error}`);
        }
        const thumbBuf = fs.readFileSync(res.thumb.path);
        const mainBuf = fs.readFileSync(res.main.path);
        const thumbSha = sha256Buffer(thumbBuf);
        const mainSha = sha256Buffer(mainBuf);
        if (thumbSha !== res.thumb.sha256 || mainSha !== res.main.sha256) {
          throw new Error(`[MEDIA_HASH_MISMATCH] 媒体回读校验失败 (${task?.refIds?.join(',')})`);
        }
        const thumbKey = `objects/${thumbSha}.webp`;
        const mainKey = `objects/${mainSha}.jpg`;
        objectBytesMap.set(thumbKey, {
          key: thumbKey,
          sha256: thumbSha,
          bytes: thumbBuf.length,
          contentType: 'image/webp',
          buffer: thumbBuf,
        });
        objectBytesMap.set(mainKey, {
          key: mainKey,
          sha256: mainSha,
          bytes: mainBuf.length,
          contentType: 'image/jpeg',
          buffer: mainBuf,
        });

        const meta = {
          sourceSha256: res.sourceSha256,
          sourceWidth: res.sourceWidth,
          sourceHeight: res.sourceHeight,
          thumb: { sha256: thumbSha, bytes: thumbBuf.length, width: res.thumb.width, height: res.thumb.height },
          main: { sha256: mainSha, bytes: mainBuf.length, width: res.main.width, height: res.main.height },
        };
        if (cacheDir) {
          fs.writeFileSync(path.join(workDir, `${res.id}.meta.json`), JSON.stringify(meta) + '\n', 'utf8');
        }
        for (const refId of task.refIds) {
          resultsById.set(refId, {
            ...meta,
            thumbKey,
            mainKey,
            fromCache: false,
          });
        }
      }
    }

    return {
      resultsById,
      objects: objectBytesMap,
      encodedCount: toEncode.length,
      cachedCount: resultsById.size - toEncode.reduce((sum, t) => sum + t.refIds.length, 0),
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
