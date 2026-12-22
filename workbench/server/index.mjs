import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  ASSETS_MOCK_DIR,
  CATALOG_SPECIES,
  MINIPROGRAM_DIR,
  getCatalogSummary,
  getCatalogSpeciesById,
  resolveMockAsset,
} from './catalog.mjs';
import {
  DEFAULT_DATA_DIR,
  DEFAULT_DIST_DIR,
  DEFAULT_WEB_DIR,
  getPublicStatus,
  loadConfig,
  redactSecrets,
} from './env.mjs';
import { createStore, isValidJobId } from './store.mjs';
import { SPECIES_MEDIA_SPECIMEN, createSpeciesStore, isValidSpeciesId } from './species-store.mjs';
import {
  approveSpecies,
  approveJob,
  createJob,
  createWorkbenchSpecies,
  ensureSeedJobs,
  ensureSpeciesQaReport,
  listPendingSpecies,
  patchJob,
  patchSpecies,
  regenerateAsset,
  regenerateSpecies,
  rejectSpecies,
  rejectJob,
  replaceSpeciesImage,
  replaceJobImage,
  rerunSpeciesQA,
  rerunQA,
  unpublishJob,
  unpublishSpecies,
} from './pipeline.mjs';
import {
  MATERIAL_TYPES,
  curationFields,
  deriveJobCluster,
  isSafeRelativeMediaKey,
  resolveMaterialType,
  resolvePlushiePlacement,
} from '../shared/schema.mjs';

const MAX_BODY_BYTES = 120 * 1024 * 1024;
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tif', '.tiff']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function httpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

/** 解析真实路径（realpath），并确保结果仍严格位于指定根目录之下，防止符号链接逃逸 */
function resolveRealPathWithin(rootDir, targetPath, { allowRoot = false } = {}) {
  let rootReal;
  try {
    rootReal = fs.realpathSync(path.resolve(rootDir));
  } catch {
    return null;
  }
  const resolved = path.resolve(targetPath);
  let real;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    return null;
  }
  if (real === rootReal) return allowRoot ? rootReal : null;
  if (real.startsWith(rootReal + path.sep)) return real;
  return null;
}

function mimeForFile(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
}

function sendJson(req, res, status, payload, config) {
  applyCors(req, res);
  let body;
  try {
    body = redactSecrets(JSON.stringify(payload), config);
  } catch {
    body = JSON.stringify({ ok: false, error: '响应序列化失败' });
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  if (req.method === 'HEAD') res.end();
  else res.end(body);
}

function sendError(req, res, status, message, config, extra = {}) {
  sendJson(req, res, status, { ok: false, error: redactSecrets(message, config), ...extra }, config);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let rejected = false;
    req.on('data', (chunk) => {
      if (rejected) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        rejected = true;
        reject(httpError('请求体过大（超过 120MB 上限）', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!rejected) resolve(Buffer.concat(chunks));
    });
    req.on('error', (error) => {
      if (!rejected) reject(httpError(`读取请求体失败：${error.message}`, 400));
    });
  });
}

function parseJsonBuffer(buffer, { allowEmpty = true } = {}) {
  const text = buffer.toString('utf8').trim();
  if (!text) {
    if (allowEmpty) return {};
    throw httpError('请求体不能为空', 400);
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') throw new Error('不是对象');
    return parsed;
  } catch {
    throw httpError('请求体 JSON 解析失败', 400);
  }
}

function parseMultipart(buffer, boundary) {
  if (!boundary) throw httpError('multipart 缺少 boundary', 400);
  const delimiter = Buffer.from(`--${boundary}`);
  const fields = {};
  const files = [];
  let position = buffer.indexOf(delimiter);
  if (position < 0) throw httpError('multipart 请求体格式不合法', 400);
  while (position >= 0) {
    let start = position + delimiter.length;
    if (buffer[start] === 0x2d && buffer[start + 1] === 0x2d) break;
    if (buffer[start] === 0x0d && buffer[start + 1] === 0x0a) start += 2;
    const next = buffer.indexOf(delimiter, start);
    if (next < 0) break;
    let part = buffer.subarray(start, next);
    if (part.length >= 2 && part[part.length - 2] === 0x0d && part[part.length - 1] === 0x0a) {
      part = part.subarray(0, part.length - 2);
    }
    const headerEnd = part.indexOf(Buffer.from('\r\n\r\n'));
    if (headerEnd < 0) {
      position = next;
      continue;
    }
    const headerText = part.subarray(0, headerEnd).toString('utf8');
    const content = part.subarray(headerEnd + 4);
    const dispositionLine = headerText
      .split('\r\n')
      .find((line) => /^content-disposition:/i.test(line)) || '';
    const nameMatch = dispositionLine.match(/\bname="([^"]*)"/i) || dispositionLine.match(/\bname=([^;]+)/i);
    const name = (nameMatch ? nameMatch[1] : '').trim();
    let filename = null;
    const filenameStarMatch = dispositionLine.match(/\bfilename\*=UTF-8''([^;]+)/i);
    if (filenameStarMatch) {
      try {
        filename = decodeURIComponent(filenameStarMatch[1].trim());
      } catch {
        filename = filenameStarMatch[1].trim();
      }
    } else {
      const filenameMatch =
        dispositionLine.match(/\bfilename="((?:[^"\\]|\\.)*)"/i) ||
        dispositionLine.match(/\bfilename=([^;]+)/i);
      if (filenameMatch) filename = filenameMatch[1].replace(/^"|"$/g, '').replace(/\\"/g, '"');
    }
    const typeLine = headerText.split('\r\n').find((line) => /^content-type:/i.test(line)) || '';
    const mimeType = typeLine ? typeLine.slice(typeLine.indexOf(':') + 1).trim() : 'application/octet-stream';
    if (filename !== null) {
      const safeName = path.basename(String(filename).replace(/\\/g, '/')) || 'upload';
      files.push({ field: name, filename: safeName, mimeType, buffer: Buffer.from(content) });
    } else if (name) {
      fields[name] = content.toString('utf8');
    }
    position = next;
  }
  return { fields, files };
}

function extractMimeFromDataUrl(value) {
  const match = String(value || '').match(/^data:([^;,]+)?;base64,/i);
  return match ? match[1] || '' : '';
}

function decodeBase64Upload(value, fallbackName = 'upload.jpg', fallbackMime = '') {
  if (typeof value !== 'string' || !value.trim()) throw httpError('上传内容为空', 400);
  let raw = value.trim();
  let mimeType = fallbackMime || '';
  const dataUrlMatch = raw.match(/^data:([^;,]+)?;base64,(.*)$/s);
  if (dataUrlMatch) {
    mimeType = dataUrlMatch[1] || mimeType;
    raw = dataUrlMatch[2];
  }
  raw = raw.replace(/\s+/g, '');
  let buffer;
  try {
    buffer = Buffer.from(raw, 'base64');
  } catch {
    throw httpError('Base64 文件解码失败', 400);
  }
  if (!buffer || buffer.length === 0) throw httpError('Base64 文件为空', 400);
  return { buffer, filename: fallbackName, mimeType: mimeType || 'application/octet-stream' };
}

function uploadFromObject(value, fallbackName, fallbackMime) {
  if (typeof value === 'string') {
    const mime = extractMimeFromDataUrl(value) || fallbackMime;
    return decodeBase64Upload(value, fallbackName, mime);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw httpError('上传文件字段格式不合法', 400);
  }
  const filename = String(value.filename || value.name || fallbackName || 'upload.jpg');
  const mimeType = String(value.mimeType || value.type || fallbackMime || 'application/octet-stream');
  const b64 =
    value.dataBase64 ??
    value.base64 ??
    value.base64Data ??
    value.data64 ??
    value.dataUrl ??
    value.dataURL ??
    value.data ??
    value.imageBase64 ??
    value.content ??
    value.contentBase64 ??
    value.buffer;
  if (Buffer.isBuffer(b64)) return { buffer: b64, filename, mimeType };
  if (typeof b64 === 'string') {
    const mime = extractMimeFromDataUrl(b64) || mimeType;
    return decodeBase64Upload(b64, filename, mime);
  }
  throw httpError('上传文件对象缺少 base64 数据', 400);
}

function parseOptionalJsonField(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'object') return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return null;
}

function validateMaterialInput(...sources) {
  for (const source of sources) {
    const value = source?.materialType;
    if (value != null && value !== '' && !MATERIAL_TYPES.includes(value)) {
      throw httpError(`materialType 必须属于 ${MATERIAL_TYPES.join(' / ')}`, 400);
    }
  }
}

function parseMultipartJob(buffer, boundary) {
  const { fields, files } = parseMultipart(buffer, boundary);
  let coverImage = null;
  const referenceImages = [];
  const legacyImages = [];
  for (const file of files) {
    const ext = path.extname(file.filename).toLowerCase();
    const isImg =
      /cover|images?|reference|photo|file|upload/i.test(file.field) ||
      IMAGE_EXTS.has(ext) ||
      /^image\//i.test(file.mimeType || '');
    if (!isImg) continue;
    if (/^(cover|coverImage|cover_image)$/i.test(file.field) && !coverImage) {
      coverImage = file;
    } else if (/^(referenceImages?|references|refImages?)$/i.test(file.field)) {
      referenceImages.push(file);
    } else {
      legacyImages.push(file);
    }
  }
  const sourceMeta = parseOptionalJsonField(fields.sourceMeta);
  const prefilledBouquet = parseOptionalJsonField(fields.bouquet);
  const prefilledIngredients = parseOptionalJsonField(fields.ingredients);
  validateMaterialInput(fields, prefilledBouquet, sourceMeta);
  return {
    sourceNote: fields.sourceNote,
    copyrightNote: fields.copyrightNote,
    nameHint: fields.nameHint ?? fields.referenceName ?? fields.bouquetName,
    userPrompt: fields.userPrompt ?? fields.prompt ?? fields.user_prompt,
    authorCaption: fields.authorCaption ?? fields.author_caption,
    ...curationFields(fields),
    sourceMeta,
    prefilledBouquet: prefilledBouquet && typeof prefilledBouquet === 'object' && !Array.isArray(prefilledBouquet) ? prefilledBouquet : null,
    prefilledIngredients: Array.isArray(prefilledIngredients) ? prefilledIngredients : null,
    options: {
      deferNewSpeciesSpecimens: fields.deferNewSpeciesSpecimens === 'true' || fields.deferNewSpeciesSpecimens === '1',
    },
    coverImage,
    referenceImages,
    images: legacyImages,
  };
}

function parseJsonJobInput(body) {
  validateMaterialInput(body, body.bouquet, body.sourceMeta ?? body.source_meta);
  let coverImage = null;
  const referenceImages = [];
  const legacyImages = [];
  const collect = (target, value, fallbackPrefix) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => collect(target, item, `${fallbackPrefix}-${index + 1}`));
      return;
    }
    target.push(uploadFromObject(value, `${fallbackPrefix}.jpg`, ''));
  };
  if (body.coverImage !== undefined || body.cover !== undefined) {
    coverImage = uploadFromObject(body.coverImage ?? body.cover, 'cover.jpg', '');
  }
  for (const key of ['referenceImage', 'referenceImages', 'references']) {
    if (body[key] !== undefined) collect(referenceImages, body[key], `${key}-1`);
  }
  if (Array.isArray(body.images)) {
    body.images.forEach((item, index) => collect(legacyImages, item, `image-${index + 1}`));
  } else if (body.images !== undefined) {
    collect(legacyImages, body.images, 'image-1');
  }
  for (const key of ['image', 'photos']) {
    if (body[key] !== undefined) collect(legacyImages, body[key], `${key}-1`);
  }
  if (body.imageBase64 !== undefined) {
    legacyImages.push(decodeBase64Upload(body.imageBase64, 'image-1.jpg', ''));
  }
  if (Array.isArray(body.files)) {
    for (const [index, item] of body.files.entries()) {
      collect(legacyImages, item, `file-${index + 1}`);
    }
  }
  return {
    sourceNote: body.sourceNote,
    copyrightNote: body.copyrightNote,
    nameHint: body.nameHint ?? body.referenceName ?? body.bouquetName,
    userPrompt: body.userPrompt ?? body.prompt ?? body.user_prompt,
    authorCaption: body.authorCaption ?? body.author_caption,
    ...curationFields(body),
    sourceMeta: body.sourceMeta ?? body.source_meta ?? null,
    prefilledBouquet: body.bouquet && typeof body.bouquet === 'object' && !Array.isArray(body.bouquet) ? body.bouquet : null,
    prefilledIngredients: Array.isArray(body.ingredients) ? body.ingredients : null,
    options: {
      deferNewSpeciesSpecimens: Boolean(
        body.deferNewSpeciesSpecimens ?? body.options?.deferNewSpeciesSpecimens,
      ),
    },
    coverImage,
    referenceImages,
    images: legacyImages,
  };
}

function parseJobInput(req, buffer) {
  const contentType = String(req.headers['content-type'] || '');
  const lower = contentType.toLowerCase();
  if (lower.startsWith('multipart/form-data')) {
    const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
    const boundary = boundaryMatch ? (boundaryMatch[1] || boundaryMatch[2] || '').trim() : '';
    return parseMultipartJob(buffer, boundary);
  }
  if (lower.startsWith('application/json') || lower === '' || lower.startsWith('text/plain')) {
    return parseJsonJobInput(parseJsonBuffer(buffer));
  }
  throw httpError('不支持的 Content-Type，请使用 multipart/form-data 或 application/json', 415);
}

function parseReplaceInput(req, buffer, body) {
  const contentType = String(req.headers['content-type'] || '');
  const lower = contentType.toLowerCase();
  if (lower.startsWith('multipart/form-data')) {
    const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
    const boundary = boundaryMatch ? (boundaryMatch[1] || boundaryMatch[2] || '').trim() : '';
    const { fields, files } = parseMultipart(buffer, boundary);
    const target = fields.target;
    const speciesId = fields.speciesId || fields.species;
    const file =
      files.find((item) => item.field === target) ||
      files.find((item) => /image|file|upload|replacement|cover|exploded|specimen/i.test(item.field)) ||
      files[0];
    return { target, speciesId, file };
  }
  const json = body || parseJsonBuffer(buffer);
  const target = json.target;
  const speciesId = json.speciesId || json.species;
  const raw =
    json.image ??
    json.file ??
    json.imageBase64 ??
    json.upload ??
    (target ? json[target] : undefined) ??
    json.data;
  if (raw === undefined || raw === null) throw httpError('缺少替换图片（image / imageBase64 / file）', 400);
  const file = uploadFromObject(raw, 'replacement.jpg', '');
  return { target, speciesId, file };
}

function parseSpeciesInput(req, buffer) {
  const contentType = String(req.headers['content-type'] || '');
  const lower = contentType.toLowerCase();
  if (lower.startsWith('multipart/form-data')) {
    const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
    const boundary = boundaryMatch ? (boundaryMatch[1] || boundaryMatch[2] || '').trim() : '';
    const { fields, files } = parseMultipart(buffer, boundary);
    let specimenImage = null;
    const referenceImages = [];
    for (const file of files) {
      const isImg =
        /specimen|image|reference|photo|file|upload/i.test(file.field) ||
        IMAGE_EXTS.has(path.extname(file.filename).toLowerCase()) ||
        /^image\//i.test(file.mimeType || '');
      if (!isImg) continue;
      if (/^(specimen|specimenImage|specimen_image)$/i.test(file.field) && !specimenImage) {
        specimenImage = file;
      } else {
        referenceImages.push(file);
      }
    }
    return {
      specimenImage,
      referenceImages,
      nameHint: fields.nameHint ?? fields.name_hint ?? fields.name,
      latinHint: fields.latin ?? fields.latinHint,
      category: fields.category,
      sourceNote: fields.sourceNote,
      userPrompt: fields.userPrompt ?? fields.prompt ?? fields.user_prompt,
    };
  }
  const body = parseJsonBuffer(buffer);
  let specimenImage = null;
  if (body.specimenImage !== undefined || body.specimen !== undefined) {
    specimenImage = uploadFromObject(body.specimenImage ?? body.specimen, 'specimen.jpg', '');
  }
  const referenceImages = [];
  const collect = (value, fallbackPrefix) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => collect(item, `${fallbackPrefix}-${index + 1}`));
      return;
    }
    referenceImages.push(uploadFromObject(value, `${fallbackPrefix}.jpg`, ''));
  };
  for (const key of ['referenceImages', 'images', 'references', 'photos', 'files']) {
    if (body[key] !== undefined) collect(body[key], `${key}-1`);
  }
  for (const key of ['image', 'referenceImage', 'imageBase64']) {
    if (body[key] !== undefined) collect(body[key], `${key}-1`);
  }
  return {
    specimenImage,
    referenceImages,
    nameHint: body.nameHint ?? body.name_hint ?? body.name,
    latinHint: body.latin ?? body.latinHint,
    category: body.category,
    sourceNote: body.sourceNote,
    userPrompt: body.userPrompt ?? body.prompt ?? body.user_prompt,
  };
}

function parseImageUploadInput(req, buffer) {
  const contentType = String(req.headers['content-type'] || '');
  const lower = contentType.toLowerCase();
  if (lower.startsWith('multipart/form-data')) {
    const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
    const boundary = boundaryMatch ? (boundaryMatch[1] || boundaryMatch[2] || '').trim() : '';
    const { files } = parseMultipart(buffer, boundary);
    const file =
      files.find((item) => /image|file|upload|replacement|specimen/i.test(item.field)) || files[0];
    if (!file) throw httpError('缺少替换图片', 400);
    return file;
  }
  const json = parseJsonBuffer(buffer);
  const raw = json.image ?? json.file ?? json.imageBase64 ?? json.upload ?? json.data;
  if (raw === undefined || raw === null) throw httpError('缺少替换图片（image / imageBase64 / file）', 400);
  return uploadFromObject(raw, 'replacement.jpg', '');
}

function parseRegenerateInput(req, buffer) {
  const contentType = String(req.headers['content-type'] || '');
  if (contentType.toLowerCase().startsWith('multipart/form-data')) {
    const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
    const boundary = boundaryMatch ? (boundaryMatch[1] || boundaryMatch[2] || '').trim() : '';
    const { fields } = parseMultipart(buffer, boundary);
    return {
      target: fields.target,
      speciesId: fields.speciesId || fields.species,
      userPrompt: fields.userPrompt ?? fields.prompt ?? fields.user_prompt,
    };
  }
  return parseJsonBuffer(buffer);
}

function fileUrl(jobId, relativePath) {
  if (!isSafeRelativeMediaKey(relativePath)) return null;
  const encoded = relativePath.split('/').map((segment) => encodeURIComponent(segment)).join('/');
  return `/files/${encodeURIComponent(jobId)}/${encoded}`;
}

function catalogFileUrl(key) {
  if (typeof key !== 'string' || !key.trim() || !isSafeRelativeMediaKey(key.trim())) return null;
  const encoded = key.trim().split('/').map((segment) => encodeURIComponent(segment)).join('/');
  return `/catalog-files/${encoded}`;
}

function jobCuration(job) {
  const { bouquet, sourceMeta } = job;
  return {
    wrappingPalette: bouquet?.wrappingPalette || sourceMeta?.wrappingPalette || null,
    wrappingStyle: bouquet?.wrappingStyle || sourceMeta?.wrappingStyle || null,
    shelfTier: bouquet?.shelfTier || sourceMeta?.shelfTier || null,
    plushiePlacement: resolvePlushiePlacement(job),
    materialType: resolveMaterialType(job),
  };
}

function groupJobs(jobs) {
  return Map.groupBy(jobs, (job) => deriveJobCluster(job).clusterKey);
}

function summarizeClusters(jobs) {
  const clusters = Array.from(groupJobs(jobs).values(), (group) => ({
    ...deriveJobCluster(group[0]),
    size: group.length,
    jobIds: group.map((job) => job.id),
    members: group.map((job) => ({
      id: job.id,
      shortName: job.bouquet?.shortName || '',
      status: job.status,
      ...jobCuration(job),
    })),
  })).sort((a, b) => b.size - a.size);
  return {
    ok: true,
    totalJobs: jobs.length,
    clusterCount: clusters.length,
    multiItemClusters: clusters.filter((cluster) => cluster.size > 1).length,
    clusters,
  };
}

function serializeJob(job, { store, groups = groupJobs(store.listJobs()) }) {
  const clone = JSON.parse(JSON.stringify(job));
  clone.clusterKey = deriveJobCluster(job).clusterKey;
  clone.clusterSize = groups.get(clone.clusterKey)?.length || 1;
  Object.assign(clone, jobCuration(job));
  const isFloraBase = job.origin === 'flora-base';
  const catalogAssets =
    job.catalogAssets && typeof job.catalogAssets === 'object' && !Array.isArray(job.catalogAssets)
      ? job.catalogAssets
      : {};
  const jobFileExists = (rel) => {
    if (!isSafeRelativeMediaKey(rel)) return false;
    let abs;
    try {
      abs = store.resolveJobPath(job.id, rel);
    } catch {
      return false;
    }
    try {
      return fs.existsSync(abs) && fs.statSync(abs).isFile();
    } catch {
      return false;
    }
  };
  const localCoverUrl = fileUrl(job.id, job.media?.cover);
  const coverUrl =
    isFloraBase && !jobFileExists(job.media?.cover)
      ? catalogFileUrl(catalogAssets.cover) ||
        (typeof job.coverUrl === 'string' && job.coverUrl ? job.coverUrl : null) ||
        catalogFileUrl(job.bouquet?.coverImageKey)
      : localCoverUrl;
  const localThumbUrl = fileUrl(job.id, job.media?.coverThumb);
  const coverThumbUrl =
    isFloraBase && !jobFileExists(job.media?.coverThumb) ? coverUrl : localThumbUrl;
  const referenceUrls = (Array.isArray(job.referenceImages) ? job.referenceImages : [])
    .map((rel) => fileUrl(job.id, rel))
    .filter(Boolean);
  const mediaUrls = {
    cover: coverUrl,
    coverThumb: coverThumbUrl,
    references: referenceUrls,
    species: {},
    catalog: {},
  };
  for (const [id, rel] of Object.entries(job.media?.species || {})) {
    mediaUrls.species[id] = fileUrl(job.id, rel);
  }
  for (const [id, rel] of Object.entries(job.media?.catalogSpecies || {})) {
    mediaUrls.catalog[id] = fileUrl(job.id, rel);
  }
  clone.mediaUrls = mediaUrls;
  clone.coverUrl = coverUrl;
  clone.coverThumbUrl = coverThumbUrl;
  clone.referenceUrls = referenceUrls;
  clone.authorCaption = typeof clone.authorCaption === 'string' ? clone.authorCaption : '';
  clone.sourceMeta = clone.sourceMeta && typeof clone.sourceMeta === 'object' ? clone.sourceMeta : null;
  clone.ingredients = (clone.ingredients || [])
    .filter((item) => item && item.role !== 'wrapping')
    .map((item) => {
    let imageUrl = fileUrl(job.id, item.imagePath);
    if (!imageUrl) {
      const species = getCatalogSpeciesById(item.speciesId);
      if (species?.imageKey) imageUrl = catalogFileUrl(species.imageKey);
    }
    return { ...item, imageUrl };
  });
  clone.bouquet = clone.bouquet || {};
  clone.bouquet.clusterKey = clone.clusterKey;
  clone.bouquet.stems = (clone.bouquet.stems || []).map((stem) => ({
    ...stem,
    imageUrl: isSafeRelativeMediaKey(stem.imageKey)
      ? stem.imageKey.startsWith('media/')
        ? fileUrl(job.id, stem.imageKey)
        : catalogFileUrl(stem.imageKey)
      : null,
  }));
  clone.qaSummary = clone.qa?.summary || null;
  clone.qaReport = clone.qa || null;
  clone.canApprove = Boolean(clone.qa?.summary?.canApprove);
  // 双通道兼容：顶层即任务字段，同时提供 job 字段
  return { ...clone, job: clone };
}

function speciesFileUrl(id, relativePath, version = '') {
  if (!isSafeRelativeMediaKey(relativePath)) return null;
  const encoded = relativePath.split('/').map((segment) => encodeURIComponent(segment)).join('/');
  const suffix = version ? `?v=${encodeURIComponent(version)}` : '';
  return `/species-files/${encodeURIComponent(id)}/${encoded}${suffix}`;
}

function serializeSpecies(record, { speciesStore, config }) {
  const clone = JSON.parse(JSON.stringify(record));
  const specimenRel = clone.media?.specimen || SPECIES_MEDIA_SPECIMEN;
  const specimenExists = Boolean(speciesStore.getSpecimenPathIfExists(clone.id));
  const version = encodeURIComponent(clone.updatedAt || '');
  clone.media = { ...(clone.media || {}), specimen: specimenRel };
  clone.specimenUrl = specimenExists ? speciesFileUrl(clone.id, specimenRel, version) : null;
  clone.imageUrl = clone.specimenUrl;
  clone.referenceImages = (Array.isArray(clone.referenceImages) ? clone.referenceImages : []).map((item) => ({
    ...item,
    url: item?.path ? speciesFileUrl(clone.id, item.path, version) : null,
  }));
  clone.referenceUrls = clone.referenceImages.map((item) => item.url).filter(Boolean);
  clone.qaReport = clone.qaReport || null;
  clone.qaSummary = clone.qaReport?.summary || null;
  clone.canApprove = Boolean(clone.qaReport?.summary?.canApprove);
  return { ...clone, species: clone, item: clone };
}

function computeSpeciesCounts(items) {
  const counts = {
    total: items.length,
    published: 0,
    readyForReview: 0,
    approved: 0,
    draft: 0,
    rejected: 0,
    needsAttention: 0,
    floraBase: 0,
    workbench: 0,
    cutFlower: 0,
    foliage: 0,
    petSafe: 0,
  };
  for (const item of items) {
    if (!item) continue;
    if (item.status === 'published' || item.status === 'approved') {
      counts.published += 1;
      counts.approved += 1;
    } else if (item.status === 'ready_for_review') counts.readyForReview += 1;
    else if (item.status === 'rejected') counts.rejected += 1;
    else if (item.status === 'needs_attention') counts.needsAttention += 1;
    else counts.draft += 1;
    if (item.origin === 'flora-base') counts.floraBase += 1;
    else counts.workbench += 1;
    if (item.category === 'foliage') counts.foliage += 1;
    else counts.cutFlower += 1;
    if (item.petSafe === true) counts.petSafe += 1;
  }
  return counts;
}

function summarizeArtifact(artifact) {
  if (!artifact || typeof artifact !== 'object') return null;
  return {
    ok: artifact.ok !== false,
    action: artifact.action || null,
    provider: artifact.provider || 'media-tools',
    model: artifact.model || null,
    mode: artifact.mode || null,
  };
}

function serveStaticFile(req, res, filePath, config, { cacheControl = 'no-cache', rootDir = null } = {}) {
  const resolvedPath = path.resolve(filePath);
  let safePath = resolvedPath;
  if (rootDir) {
    if (!fs.existsSync(resolvedPath)) {
      sendError(req, res, 404, '文件不存在', config);
      return;
    }
    const real = resolveRealPathWithin(rootDir, resolvedPath);
    if (!real) {
      sendError(req, res, 403, '禁止访问根目录之外的文件（符号链接逃逸已拒绝）', config);
      return;
    }
    safePath = real;
  }
  let stat;
  try {
    stat = fs.statSync(safePath);
  } catch {
    sendError(req, res, 404, '文件不存在', config);
    return;
  }
  if (!stat.isFile()) {
    sendError(req, res, 404, '文件不存在', config);
    return;
  }
  applyCors(req, res);
  res.writeHead(200, {
    'Content-Type': mimeForFile(safePath),
    'Content-Length': stat.size,
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(safePath);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function handleFiles(req, res, pathname, { store, config }) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendError(req, res, 405, '仅支持 GET / HEAD', config);
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname.slice('/files/'.length));
  } catch {
    sendError(req, res, 400, '文件路径编码不合法', config);
    return;
  }
  if (!decoded || decoded.includes('\0') || decoded.includes('\\')) {
    sendError(req, res, 400, '文件路径不合法', config);
    return;
  }
  const segments = decoded.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    sendError(req, res, 400, '禁止路径穿越', config);
    return;
  }
  const jobId = segments[0];
  if (!isValidJobId(jobId) || !store.getJob(jobId)) {
    sendError(req, res, 404, '任务不存在', config);
    return;
  }
  const rel = segments.slice(1).join('/');
  if (!isSafeRelativeMediaKey(rel)) {
    sendError(req, res, 400, '文件路径不合法', config);
    return;
  }
  let abs;
  try {
    abs = store.resolveJobPath(jobId, rel);
  } catch {
    sendError(req, res, 400, '禁止路径穿越', config);
    return;
  }
  const jobDir = store.jobDir(jobId);
  if (!abs.startsWith(jobDir + path.sep)) {
    sendError(req, res, 400, '禁止路径穿越', config);
    return;
  }
  serveStaticFile(req, res, abs, config, {
    cacheControl: 'private, max-age=30',
    rootDir: jobDir,
  });
}

function handleSpeciesFiles(req, res, pathname, { speciesStore, config }) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendError(req, res, 405, '仅支持 GET / HEAD', config);
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname.slice('/species-files/'.length));
  } catch {
    sendError(req, res, 400, '文件路径编码不合法', config);
    return;
  }
  if (!decoded || decoded.includes('\0') || decoded.includes('\\')) {
    sendError(req, res, 400, '文件路径不合法', config);
    return;
  }
  const segments = decoded.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    sendError(req, res, 400, '禁止路径穿越', config);
    return;
  }
  const speciesId = segments[0];
  if (!isValidSpeciesId(speciesId) || !speciesStore.getSpecies(speciesId)) {
    sendError(req, res, 404, '花材不存在', config);
    return;
  }
  const rel = segments.slice(1).join('/');
  if (!isSafeRelativeMediaKey(rel)) {
    sendError(req, res, 400, '文件路径不合法', config);
    return;
  }
  let abs;
  try {
    abs = speciesStore.resolveSpeciesPath(speciesId, rel);
  } catch (error) {
    sendError(req, res, 403, error.message || '禁止路径穿越', config);
    return;
  }
  const speciesDir = speciesStore.speciesDir(speciesId);
  if (!fs.existsSync(speciesDir)) {
    sendError(req, res, 404, '文件不存在', config);
    return;
  }
  serveStaticFile(req, res, abs, config, {
    cacheControl: 'private, max-age=30',
    rootDir: speciesDir,
  });
}

const CATALOG_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);

/** 只读托管 miniprogram/assets/mock 下的 Flora 基准图素材，严格拒绝路径穿越与符号链接逃逸 */
function handleCatalogFiles(req, res, pathname, { config }) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendError(req, res, 405, '仅支持 GET / HEAD', config);
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname.slice('/catalog-files/'.length));
  } catch {
    sendError(req, res, 400, '文件路径编码不合法', config);
    return;
  }
  if (!decoded || decoded.includes('\0') || decoded.includes('\\')) {
    sendError(req, res, 400, '文件路径不合法', config);
    return;
  }
  const segments = decoded.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    sendError(req, res, 400, '禁止路径穿越', config);
    return;
  }
  const fileName = segments[segments.length - 1] || '';
  if (!CATALOG_IMAGE_EXTS.has(path.extname(fileName).toLowerCase())) {
    sendError(req, res, 404, '仅支持只读访问基准图片文件', config);
    return;
  }
  const candidate = path.resolve(ASSETS_MOCK_DIR, ...segments);
  const rootWithSep = ASSETS_MOCK_DIR.endsWith(path.sep) ? ASSETS_MOCK_DIR : ASSETS_MOCK_DIR + path.sep;
  if (!candidate.startsWith(rootWithSep)) {
    sendError(req, res, 400, '禁止路径穿越', config);
    return;
  }
  if (!fs.existsSync(candidate)) {
    sendError(req, res, 404, '基准图片不存在', config);
    return;
  }
  let real;
  try {
    real = resolveRealPathWithin(ASSETS_MOCK_DIR, candidate);
  } catch {
    sendError(req, res, 404, '基准图片不存在', config);
    return;
  }
  if (!real) {
    sendError(req, res, 403, '禁止访问 miniprogram/assets/mock 之外的文件（符号链接逃逸已拒绝）', config);
    return;
  }
  let stat;
  try {
    stat = fs.statSync(real);
  } catch {
    sendError(req, res, 404, '基准图片不存在', config);
    return;
  }
  if (!stat.isFile()) {
    sendError(req, res, 404, '基准图片不存在', config);
    return;
  }
  serveStaticFile(req, res, real, config, {
    cacheControl: 'public, max-age=300',
    rootDir: ASSETS_MOCK_DIR,
  });
}

function handleStatic(req, res, pathname, { config }) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendError(req, res, 405, '仅支持 GET / HEAD', config);
    return;
  }
  const webDir = path.resolve(config.webDir || DEFAULT_WEB_DIR);
  const indexFile = path.join(webDir, 'index.html');
  const webAvailable = fs.existsSync(indexFile);
  if (!webAvailable) {
    if (pathname === '/' || pathname === '/index.html') {
      sendJson(
        req,
        res,
        200,
        {
          ok: true,
          name: 'Flora Studio Workbench API',
          webAvailable: false,
          message: 'API 已就绪；workbench/web/ 前端尚未安装。',
          endpoints: [
            'GET /api/status',
            'GET /api/catalog',
            'GET /api/species',
            'POST /api/species',
            'GET /api/species/:id',
            'PATCH /api/species/:id',
            'POST /api/species/:id/regenerate',
            'POST /api/species/:id/replace-image',
            'POST /api/species/:id/qa',
            'POST /api/species/:id/reject',
            'POST /api/species/:id/approve',
            'POST /api/species/:id/unpublish',
            'POST /api/species/:id/open-export',
            'GET /brand/flora-icon.png',
            'GET /api/jobs',
            'GET /api/clusters',
            'POST /api/jobs',
            'GET /api/jobs/:id',
            'PATCH /api/jobs/:id',
            'POST /api/jobs/:id/regenerate',
            'POST /api/jobs/:id/replace-image',
            'POST /api/jobs/:id/qa',
            'POST /api/jobs/:id/reject',
            'POST /api/jobs/:id/approve',
            'POST /api/jobs/:id/unpublish',
            'POST /api/jobs/:id/open-export',
            'GET /files/:jobId/*',
            'GET /species-files/:speciesId/*',
            'GET /catalog-files/*',
          ],
        },
        config,
      );
      return;
    }
    sendError(req, res, 404, '静态前端尚未安装', config);
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendError(req, res, 400, '路径编码不合法', config);
    return;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    sendError(req, res, 400, '路径不合法', config);
    return;
  }
  const segments = decoded.split('/').filter(Boolean);
  if (segments.some((seg) => seg === '.' || seg === '..')) {
    sendError(req, res, 400, '禁止路径穿越', config);
    return;
  }
  const candidate = path.resolve(webDir, ...segments);
  const webRoot = webDir.endsWith(path.sep) ? webDir : webDir + path.sep;
  if (candidate !== webDir && !candidate.startsWith(webRoot)) {
    sendError(req, res, 400, '禁止路径穿越', config);
    return;
  }
  let target = candidate;
  try {
    if (fs.statSync(target).isDirectory()) {
      target = path.join(target, 'index.html');
    }
  } catch {
    // 找不到文件：无扩展名的前端路由回退 index.html
    if (!path.extname(segments[segments.length - 1] || '')) {
      target = indexFile;
    } else {
      sendError(req, res, 404, '静态资源不存在', config);
      return;
    }
  }
  serveStaticFile(req, res, target, config, {
    cacheControl: ['.html', '.css', '.js'].includes(path.extname(target)) ? 'no-cache' : 'public, max-age=300',
    rootDir: webDir,
  });
}

function openInFinder(dir) {
  return new Promise((resolve, reject) => {
    execFile('open', [dir], { timeout: 8000 }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function handleApi(req, res, url, { store, speciesStore, config }) {
  let pathname = url.pathname;
  if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);
  const method = req.method || 'GET';
  if (method === 'OPTIONS') {
    applyCors(req, res);
    res.writeHead(204, { 'Content-Length': '0' });
    res.end();
    return;
  }
  if (pathname === '/api/status' && (method === 'GET' || method === 'HEAD')) {
    const publicStatus = getPublicStatus(config);
    const webDir = path.resolve(config.webDir || DEFAULT_WEB_DIR);
    sendJson(
      req,
      res,
      200,
      {
        ...publicStatus,
        catalog: getCatalogSummary(),
        catalogCount: CATALOG_SPECIES.length,
        speciesCount: speciesStore.listSpecies().length,
        dataDir: store.dataDir,
        distDir: store.distDir,
        webDir,
        webAvailable: fs.existsSync(path.join(webDir, 'index.html')),
        workspace: {
          dataDir: store.dataDir,
          distDir: store.distDir,
          webDir,
        },
      },
      config,
    );
    return;
  }
  if (pathname === '/api/catalog' && (method === 'GET' || method === 'HEAD')) {
    sendJson(req, res, 200, { ok: true, count: CATALOG_SPECIES.length, species: getCatalogSummary() }, config);
    return;
  }
  if (pathname === '/api/pending-species' && (method === 'GET' || method === 'HEAD')) {
    const items = listPendingSpecies({ store, speciesStore });
    sendJson(req, res, 200, { ok: true, count: items.length, items, pendingSpecies: items }, config);
    return;
  }
  if (pathname === '/api/clusters' && (method === 'GET' || method === 'HEAD')) {
    sendJson(req, res, 200, summarizeClusters(store.listJobs()), config);
    return;
  }
  if (pathname === '/api/jobs' && (method === 'GET' || method === 'HEAD')) {
    const all = store.listJobs();
    const groups = groupJobs(all);
    const clusterKey = url.searchParams.get('clusterKey');
    const plushie = url.searchParams.get('plushie');
    const materialType = url.searchParams.get('materialType');
    const status = url.searchParams.get('status');
    const selected = clusterKey ? groups.get(clusterKey) || [] : all;
    const jobs = selected.filter((job) => {
      if (materialType && resolveMaterialType(job) !== materialType) return false;
      if (status && job.status !== status) return false;
      if (!plushie) return true;
      const placement = resolvePlushiePlacement(job);
      if (plushie === 'any') {
        return placement === 'embedded' || placement === 'detached' || (!placement && job.sourceMeta?.hasPlushie === true);
      }
      return placement === plushie;
    }).map((job) => serializeJob(job, { store, groups }));
    sendJson(req, res, 200, { ok: true, total: jobs.length, count: jobs.length, jobs, items: jobs }, config);
    return;
  }
  if (pathname === '/api/jobs' && method === 'POST') {
    const buffer = await readBody(req);
    const input = parseJobInput(req, buffer);
    const job = await createJob({ store, config, input, speciesStore });
    const serialized = serializeJob(job, { store, config });
    sendJson(req, res, 201, { ...serialized, ok: true }, config);
    return;
  }
  const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
  if (jobMatch) {
    const jobId = decodeURIComponent(jobMatch[1]);
    if (!isValidJobId(jobId)) {
      sendError(req, res, 400, '任务 ID 不合法', config);
      return;
    }
    if (method === 'GET' || method === 'HEAD') {
      const job = store.getJob(jobId);
      if (!job) {
        sendError(req, res, 404, '任务不存在', config);
        return;
      }
      sendJson(req, res, 200, { ...serializeJob(job, { store, config }), ok: true }, config);
      return;
    }
    if (method === 'PATCH') {
      const buffer = await readBody(req);
      const patch = parseJsonBuffer(buffer, { allowEmpty: false });
      validateMaterialInput(patch, patch.bouquet, patch.sourceMeta ?? patch.source_meta);
      const job = patchJob({ store, config, jobId, patch });
      sendJson(req, res, 200, { ...serializeJob(job, { store, config }), ok: true }, config);
      return;
    }
    sendError(req, res, 405, '不支持的请求方法', config);
    return;
  }
  const actionMatch = pathname.match(
    /^\/api\/jobs\/([^/]+)\/(regenerate|replace-image|qa|reject|approve|unpublish|open-export)$/,
  );
  if (actionMatch) {
    const jobId = decodeURIComponent(actionMatch[1]);
    const action = actionMatch[2];
    if (!isValidJobId(jobId)) {
      sendError(req, res, 400, '任务 ID 不合法', config);
      return;
    }
    if (method !== 'POST') {
      sendError(req, res, 405, '该操作仅支持 POST', config);
      return;
    }
    const jobExists = store.getJob(jobId);
    if (!jobExists) {
      sendError(req, res, 404, '任务不存在', config);
      return;
    }
    if (action === 'regenerate') {
      const buffer = await readBody(req);
      const body = parseRegenerateInput(req, buffer);
      const { job, artifact } = await regenerateAsset({
        store,
        config,
        jobId,
        target: body.target,
        speciesId: body.speciesId || body.species,
        userPrompt: body.userPrompt ?? body.prompt ?? body.user_prompt,
        speciesStore,
      });
      sendJson(
        req,
        res,
        200,
        { ...serializeJob(job, { store, config }), ok: true, regenerated: summarizeArtifact(artifact) },
        config,
      );
      return;
    }
    if (action === 'replace-image') {
      const buffer = await readBody(req);
      const parsed = parseReplaceInput(req, buffer);
      const { job, artifact } = await replaceJobImage({
        store,
        config,
        jobId,
        target: parsed.target || url.searchParams.get('target') || undefined,
        speciesId: parsed.speciesId || url.searchParams.get('speciesId') || url.searchParams.get('species') || undefined,
        file: parsed.file,
      });
      sendJson(
        req,
        res,
        200,
        { ...serializeJob(job, { store, config }), ok: true, replaced: summarizeArtifact(artifact) },
        config,
      );
      return;
    }
    if (action === 'qa') {
      await readBody(req).catch(() => Buffer.alloc(0));
      const job = rerunQA({ store, config, jobId });
      sendJson(req, res, 200, { ...serializeJob(job, { store, config }), ok: true }, config);
      return;
    }
    if (action === 'reject') {
      const buffer = await readBody(req);
      const body = parseJsonBuffer(buffer);
      const job = rejectJob({
        store,
        config,
        jobId,
        reason: body.reason || body.note || body.message,
        reviewer: body.reviewer || body.rejectedBy || body.approver,
      });
      sendJson(req, res, 200, { ...serializeJob(job, { store, config }), ok: true }, config);
      return;
    }
    if (action === 'approve') {
      const buffer = await readBody(req);
      const body = parseJsonBuffer(buffer);
      try {
        const { job, export: exportResult } = await approveJob({
          store,
          config,
          jobId,
          approver: body.approver || body.approvedBy || body.reviewer,
          note: body.note ?? body.approvalNote ?? body.comment,
          speciesStore,
        });
        sendJson(
          req,
          res,
          200,
          {
            ...serializeJob(job, { store, config }),
            ok: true,
            export: exportResult,
            version: exportResult.version,
          },
          config,
        );
      } catch (error) {
        sendError(req, res, error.statusCode || 400, error.message, config, error.qa ? { qa: error.qa } : {});
      }
      return;
    }
    if (action === 'unpublish') {
      await readBody(req).catch(() => Buffer.alloc(0));
      const job = unpublishJob({ store, config, jobId });
      sendJson(req, res, 200, { ...serializeJob(job, { store, config }), ok: true }, config);
      return;
    }
    if (action === 'open-export') {
      const buffer = await readBody(req).catch(() => Buffer.alloc(0));
      const body = parseJsonBuffer(buffer);
      const job = store.getJob(jobId);
      const exportsList = Array.isArray(job?.exports) ? job.exports : [];
      if (exportsList.length === 0) {
        sendError(req, res, 409, '该任务尚未导出任何版本', config);
        return;
      }
      let record = exportsList[exportsList.length - 1];
      if (body.version !== undefined) {
        const requested = Number(body.version);
        record = exportsList.find((item) => Number(item.version) === requested);
        if (!record) {
          sendError(req, res, 404, `未找到 v${requested} 导出记录`, config);
          return;
        }
      }
      const version = Number(record.version);
      if (!Number.isInteger(version) || version <= 0) {
        sendError(req, res, 409, '导出记录版本号不合法', config);
        return;
      }
      const distRoot = path.resolve(store.distDir);
      const targetDir = path.resolve(distRoot, jobId, `v${version}`);
      if (!targetDir.startsWith(distRoot + path.sep)) {
        sendError(req, res, 400, '导出目录越界', config);
        return;
      }
      if (!fs.existsSync(targetDir)) {
        sendError(req, res, 404, '导出目录不存在，请重新签核导出', config);
        return;
      }
      const targetReal = resolveRealPathWithin(distRoot, targetDir);
      if (!targetReal) {
        sendError(req, res, 403, '导出目录越界（符号链接逃逸已拒绝）', config);
        return;
      }
      if (!fs.statSync(targetReal).isDirectory()) {
        sendError(req, res, 404, '导出目录不存在，请重新签核导出', config);
        return;
      }
      if (process.platform !== 'darwin') {
        sendJson(
          req,
          res,
          200,
          { ok: false, opened: false, error: 'open-export 仅支持 macOS', relative: `${jobId}/v${version}` },
          config,
        );
        return;
      }
      try {
        await openInFinder(targetReal);
        sendJson(
          req,
          res,
          200,
          {
            ok: true,
            opened: true,
            relative: `${jobId}/v${version}`,
            dir: targetReal,
            path: targetReal,
            version,
          },
          config,
        );
      } catch (error) {
        sendError(req, res, 500, `无法打开 Finder：${error.message}`, config);
      }
      return;
    }
  }
  // ── 花材库（花鉴母库）REST API ─────────────────────────────
  if (pathname === '/api/species' && (method === 'GET' || method === 'HEAD')) {
    const records = speciesStore.listSpecies();
    const items = records.map((record) => serializeSpecies(record, { speciesStore, config }));
    const counts = computeSpeciesCounts(items);
    sendJson(req, res, 200, { ok: true, species: items, items, counts }, config);
    return;
  }
  if (pathname === '/api/species' && method === 'POST') {
    const buffer = await readBody(req);
    const input = parseSpeciesInput(req, buffer);
    const { species: record, created, extraction, artifact } = await createWorkbenchSpecies({
      speciesStore,
      config,
      input,
    });
    const serialized = serializeSpecies(record, { speciesStore, config });
    sendJson(
      req,
      res,
      created ? 201 : 200,
      {
        ...serialized,
        ok: true,
        species: serialized,
        item: serialized,
        created,
        extraction: extraction || null,
        generated: summarizeArtifact(artifact),
      },
      config,
    );
    return;
  }
  const speciesMatch = pathname.match(/^\/api\/species\/([^/]+)$/);
  if (speciesMatch) {
    const speciesId = decodeURIComponent(speciesMatch[1]);
    if (!isValidSpeciesId(speciesId)) {
      sendError(req, res, 400, '花材 ID 不合法', config);
      return;
    }
    if (method === 'GET' || method === 'HEAD') {
      try {
        const record = ensureSpeciesQaReport({ speciesStore, config, id: speciesId });
        const serialized = serializeSpecies(record, { speciesStore, config });
        sendJson(
          req,
          res,
          200,
          {
            ...serialized,
            ok: true,
            species: serialized,
            item: serialized,
            qaReport: serialized.qaReport,
          },
          config,
        );
      } catch (error) {
        sendError(req, res, error.statusCode || 400, error.message, config);
      }
      return;
    }
    if (method === 'PATCH') {
      const buffer = await readBody(req);
      const patch = parseJsonBuffer(buffer, { allowEmpty: false });
      try {
        const record = patchSpecies({ speciesStore, config, id: speciesId, patch });
        const serialized = serializeSpecies(record, { speciesStore, config });
        sendJson(req, res, 200, { ...serialized, ok: true, species: serialized, item: serialized }, config);
      } catch (error) {
        sendError(req, res, error.statusCode || 400, error.message, config, error.qa ? { qa: error.qa } : {});
      }
      return;
    }
    sendError(req, res, 405, '不支持的请求方法', config);
    return;
  }
  const speciesActionMatch = pathname.match(
    /^\/api\/species\/([^/]+)\/(regenerate|replace-image|qa|reject|approve|unpublish|open-export)$/,
  );
  if (speciesActionMatch) {
    const speciesId = decodeURIComponent(speciesActionMatch[1]);
    const action = speciesActionMatch[2];
    if (!isValidSpeciesId(speciesId)) {
      sendError(req, res, 400, '花材 ID 不合法', config);
      return;
    }
    if (method !== 'POST') {
      sendError(req, res, 405, '该操作仅支持 POST', config);
      return;
    }
    const existingSpecies = speciesStore.getSpecies(speciesId);
    if (!existingSpecies) {
      sendError(req, res, 404, '花材不存在', config);
      return;
    }
    if (action === 'regenerate') {
      const buffer = await readBody(req).catch(() => Buffer.alloc(0));
      const body = parseRegenerateInput(req, buffer);
      try {
        const { species: record, artifact } = await regenerateSpecies({
          speciesStore,
          config,
          id: speciesId,
          userPrompt: body.userPrompt ?? body.prompt ?? body.user_prompt,
        });
        const serialized = serializeSpecies(record, { speciesStore, config });
        sendJson(
          req,
          res,
          200,
          { ...serialized, ok: true, species: serialized, item: serialized, regenerated: summarizeArtifact(artifact) },
          config,
        );
      } catch (error) {
        sendError(req, res, error.statusCode || 400, error.message, config);
      }
      return;
    }
    if (action === 'replace-image') {
      const buffer = await readBody(req);
      try {
        const file = parseImageUploadInput(req, buffer);
        const { species: record, artifact } = await replaceSpeciesImage({
          speciesStore,
          config,
          id: speciesId,
          file,
        });
        const serialized = serializeSpecies(record, { speciesStore, config });
        sendJson(
          req,
          res,
          200,
          { ...serialized, ok: true, species: serialized, item: serialized, replaced: summarizeArtifact(artifact) },
          config,
        );
      } catch (error) {
        sendError(req, res, error.statusCode || 400, error.message, config);
      }
      return;
    }
    if (action === 'qa') {
      await readBody(req).catch(() => Buffer.alloc(0));
      const record = rerunSpeciesQA({ speciesStore, config, id: speciesId });
      const serialized = serializeSpecies(record, { speciesStore, config });
      sendJson(req, res, 200, { ...serialized, ok: true, species: serialized, item: serialized }, config);
      return;
    }
    if (action === 'reject') {
      const buffer = await readBody(req);
      const body = parseJsonBuffer(buffer);
      try {
        const record = rejectSpecies({
          speciesStore,
          config,
          id: speciesId,
          reason: body.reason || body.note || body.message,
          reviewer: body.reviewer || body.rejectedBy || body.approver,
        });
        const serialized = serializeSpecies(record, { speciesStore, config });
        sendJson(req, res, 200, { ...serialized, ok: true, species: serialized, item: serialized }, config);
      } catch (error) {
        sendError(req, res, error.statusCode || 400, error.message, config);
      }
      return;
    }
    if (action === 'approve') {
      const buffer = await readBody(req).catch(() => Buffer.alloc(0));
      const body = parseJsonBuffer(buffer);
      try {
        const { species: record, export: exportResult } = await approveSpecies({
          speciesStore,
          config,
          id: speciesId,
          approver: body.approver || body.approvedBy || body.reviewer,
          note: body.note ?? body.approvalNote ?? body.comment,
        });
        const serialized = serializeSpecies(record, { speciesStore, config });
        sendJson(
          req,
          res,
          200,
          {
            ...serialized,
            ok: true,
            species: serialized,
            item: serialized,
            export: exportResult,
            version: exportResult.version,
          },
          config,
        );
      } catch (error) {
        sendError(req, res, error.statusCode || 400, error.message, config, error.qa ? { qa: error.qa } : {});
      }
      return;
    }
    if (action === 'unpublish') {
      await readBody(req).catch(() => Buffer.alloc(0));
      try {
        const record = unpublishSpecies({ speciesStore, config, id: speciesId });
        const serialized = serializeSpecies(record, { speciesStore, config });
        sendJson(req, res, 200, { ...serialized, ok: true, species: serialized, item: serialized }, config);
      } catch (error) {
        sendError(req, res, error.statusCode || 400, error.message, config, error.qa ? { qa: error.qa } : {});
      }
      return;
    }
    if (action === 'open-export') {
      const buffer = await readBody(req).catch(() => Buffer.alloc(0));
      const body = parseJsonBuffer(buffer);
      const exportsList = Array.isArray(existingSpecies.exports) ? existingSpecies.exports : [];
      if (exportsList.length === 0) {
        sendError(req, res, 409, '该花材尚未导出任何版本', config);
        return;
      }
      let record = exportsList[exportsList.length - 1];
      if (body.version !== undefined) {
        const requested = Number(body.version);
        record = exportsList.find((item) => Number(item.version) === requested);
        if (!record) {
          sendError(req, res, 404, `未找到 v${requested} 导出记录`, config);
          return;
        }
      }
      const version = Number(record.version);
      if (!Number.isInteger(version) || version <= 0) {
        sendError(req, res, 409, '导出记录版本号不合法', config);
        return;
      }
      const distRoot = path.resolve(store.distDir);
      const targetDir = path.resolve(distRoot, 'species', speciesId, `v${version}`);
      if (!targetDir.startsWith(distRoot + path.sep)) {
        sendError(req, res, 400, '导出目录越界', config);
        return;
      }
      if (!fs.existsSync(targetDir)) {
        sendError(req, res, 404, '导出目录不存在，请重新签核导出', config);
        return;
      }
      const targetReal = resolveRealPathWithin(distRoot, targetDir);
      if (!targetReal) {
        sendError(req, res, 403, '导出目录越界（符号链接逃逸已拒绝）', config);
        return;
      }
      if (!fs.statSync(targetReal).isDirectory()) {
        sendError(req, res, 404, '导出目录不存在，请重新签核导出', config);
        return;
      }
      if (process.platform !== 'darwin') {
        sendJson(
          req,
          res,
          200,
          {
            ok: false,
            opened: false,
            error: 'open-export 仅支持 macOS',
            relative: `species/${speciesId}/v${version}`,
          },
          config,
        );
        return;
      }
      try {
        await openInFinder(targetReal);
        sendJson(
          req,
          res,
          200,
          {
            ok: true,
            opened: true,
            relative: `species/${speciesId}/v${version}`,
            dir: targetReal,
            path: targetReal,
            version,
          },
          config,
        );
      } catch (error) {
        sendError(req, res, 500, `无法打开 Finder：${error.message}`, config);
      }
      return;
    }
  }
  sendError(req, res, 404, 'API 路由不存在', config);
}

function createRequestHandler({ store, speciesStore, config }) {
  return async function requestHandler(req, res) {
    try {
      const host = req.headers.host || '127.0.0.1';
      let url;
      try {
        url = new URL(req.url || '/', `http://${host}`);
      } catch {
        sendError(req, res, 400, 'URL 不合法', config);
        return;
      }
      const pathname = url.pathname;
      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, url, { store, speciesStore, config });
        return;
      }
      if (pathname.startsWith('/files/')) {
        handleFiles(req, res, pathname, { store, config });
        return;
      }
      if (pathname.startsWith('/species-files/')) {
        handleSpeciesFiles(req, res, pathname, { speciesStore, config });
        return;
      }
      if (pathname.startsWith('/catalog-files/')) {
        handleCatalogFiles(req, res, pathname, { config });
        return;
      }
      const brandAssetMap = {
        '/brand/flora-icon.png': 'flora-icon.png',
        '/brand/flora-icon-mono.png': 'flora-icon-mono.png',
        '/brand/flora-wordmark-en.png': 'flora-wordmark-en.png',
        '/brand/flora-wordmark-cn.png': 'flora-wordmark-cn.png',
      };
      if (Object.prototype.hasOwnProperty.call(brandAssetMap, pathname)) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendError(req, res, 405, '仅支持 GET / HEAD', config);
          return;
        }
        const brandDir = path.join(MINIPROGRAM_DIR, 'assets', 'brand');
        const assetPath = path.join(brandDir, brandAssetMap[pathname]);
        if (!fs.existsSync(assetPath)) {
          sendError(req, res, 404, '品牌图标不存在', config);
          return;
        }
        serveStaticFile(req, res, assetPath, config, {
          cacheControl: 'public, max-age=300',
          rootDir: brandDir,
        });
        return;
      }
      handleStatic(req, res, pathname, { config });
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const status = Number(error?.statusCode) || 500;
      const message = redactSecrets(error?.message || '服务器内部错误', config);
      sendError(req, res, status, message, config, error?.qa ? { qa: error.qa } : {});
    }
  };
}

/**
 * 启动本地 Flora Studio HTTP 服务（仅监听 127.0.0.1）
 * 支持 startServer({ port, dataDir, distDir })；port 可传 0 使用随机空闲端口。
 */
export async function startServer(options = {}) {
  const config = options.config
    ? { ...options.config }
    : loadConfig({
        env: options.env,
        envPath: options.envPath,
        dataDir: options.dataDir || DEFAULT_DATA_DIR,
        distDir: options.distDir || DEFAULT_DIST_DIR,
        webDir: options.webDir || DEFAULT_WEB_DIR,
      });
  if (options.dataDir) config.dataDir = path.resolve(options.dataDir);
  if (options.distDir) config.distDir = path.resolve(options.distDir);
  if (options.webDir) config.webDir = path.resolve(options.webDir);
  config.dataDir = path.resolve(config.dataDir || DEFAULT_DATA_DIR);
  config.distDir = path.resolve(config.distDir || DEFAULT_DIST_DIR);
  config.webDir = path.resolve(config.webDir || DEFAULT_WEB_DIR);
  const port = options.port !== undefined ? Number(options.port) : config.studioPort;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('端口号不合法');
  }
  const host = options.host || '127.0.0.1';
  const store = createStore({ dataDir: config.dataDir, distDir: config.distDir, env: options.env });
  store.init();
  const speciesStore = createSpeciesStore({ dataDir: config.dataDir, distDir: config.distDir });
  speciesStore.init();
  if (options.seed !== false) {
    await ensureSeedJobs({ store, config, speciesStore, env: options.env });
  }
  const handler = createRequestHandler({ store, speciesStore, config });
  const server = http.createServer((req, res) => {
    handler(req, res);
  });
  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.removeListener('error', onError);
      resolve();
    });
  });
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const close = () =>
    new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
  return {
    server,
    port: actualPort,
    host,
    url: `http://${host}:${actualPort}`,
    dataDir: store.dataDir,
    distDir: store.distDir,
    config,
    store,
    speciesStore,
    close,
  };
}

export const createStudioServer = startServer;
export const createServer = startServer;
export const createRequestHandlerForTest = createRequestHandler;

export default startServer;
