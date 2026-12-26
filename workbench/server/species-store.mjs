import crypto from 'node:crypto';
import { runSpeciesAutoQa } from './auto-qa.mjs';
import { validateQaForExport } from './exporter.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isSafeRelativeMediaKey, SPECIES_ID_REGEX } from '../shared/schema.mjs';
import { ASSETS_MOCK_DIR, CATALOG_SPECIES, getCatalogSpeciesById } from './catalog.mjs';
import { assertStudioLockHeld, withStudioLock } from './studio-lock.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const MEDIA_TOOLS = path.resolve(THIS_DIR, 'media-tools.py');

export const SPECIES_STORE_VERSION = 1;
export const SPECIES_MEDIA_SPECIMEN = 'images/specimen.jpg';
export const SPECIES_STATUSES = Object.freeze([
  'published',
  'ready_for_review',
  'draft',
  'needs_attention',
  'rejected',
]);

const SPECIES_CONTENT_FIELDS = [
  'id',
  'category',
  'name',
  'latin',
  'imageKey',
  'orb',
  'vibe',
  'season',
  'peakMonths',
  'vaseLife',
  'careDifficulty',
  'scent',
  'petSafe',
  'petLabel',
  'tags',
  'buyingTips',
  'rescueTips',
  'vaseStyling',
  'meaning',
  'meaningShort',
  'story',
  'zodiac',
  'birthMonth',
  'giftFor',
  'careSteps',
  'alternatives',
  'relatedBouquetIds',
  'longLasting',
  'shortMeta',
  'subGroup',
  'syncScope',
];

/** 仅提取 FlowerSpecies 标准字段，避免把任务内路径或临时字段写入花材库 */
export function pickSpeciesFields(source = {}, fallback = {}) {
  const merged = { ...(fallback || {}), ...(source || {}) };
  const result = {};
  for (const key of SPECIES_CONTENT_FIELDS) {
    if (key === 'zodiac' || key === 'birthMonth') {
      if (typeof merged[key] === 'string' && merged[key].trim()) {
        result[key] = merged[key].trim();
      } else if (merged[key] !== undefined && merged[key] !== null && merged[key] !== '') {
        result[key] = merged[key];
      }
    } else if (merged[key] !== undefined) {
      result[key] = merged[key];
    }
  }
  if (Array.isArray(result.orb)) result.orb = result.orb.map((c) => String(c).toUpperCase());
  if (Array.isArray(result.peakMonths)) result.peakMonths = result.peakMonths.map(Number);
  return result;
}

export function isValidSpeciesId(id) {
  return typeof id === 'string' && SPECIES_ID_REGEX.test(id);
}

export function isWorkbenchSpeciesId(id) {
  return isValidSpeciesId(id);
}

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function atomicWriteJson(filePath, payload) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2) + '\n', { flag: 'wx', flush: true });
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    throw error;
  }
}

function realpathOrNull(targetPath) {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return null;
  }
}

function normalizeRecord(raw, now) {
  const content = pickSpeciesFields(raw || {});
  const media = raw && typeof raw.media === 'object' && raw.media ? raw.media : {};
  const specimenRel =
    typeof media.specimen === 'string' && isSafeRelativeMediaKey(media.specimen)
      ? media.specimen
      : SPECIES_MEDIA_SPECIMEN;
  const rawStatus = raw?.status === 'approved' ? 'published' : raw?.status;
  const record = {
    ...content,
    origin: raw?.origin === 'flora-base' ? 'flora-base' : 'workbench',
    status: SPECIES_STATUSES.includes(rawStatus) ? rawStatus : 'draft',
    userPrompt: typeof raw?.userPrompt === 'string' ? raw.userPrompt : '',
    media: { specimen: specimenRel },
    referenceImages: Array.isArray(raw?.referenceImages)
      ? raw.referenceImages
          .filter((item) => item && typeof item === 'object')
          .map((item) => ({
            name: typeof item.name === 'string' ? item.name : '',
            path: typeof item.path === 'string' && isSafeRelativeMediaKey(item.path) ? item.path : '',
            mimeType: typeof item.mimeType === 'string' ? item.mimeType : '',
            bytes: Number.isFinite(Number(item.bytes)) ? Number(item.bytes) : null,
            sha256: typeof item.sha256 === 'string' ? item.sha256 : '',
          }))
          .filter((item) => item.path)
      : [],
    sourceImageKey: typeof raw?.sourceImageKey === 'string' ? raw.sourceImageKey : '',
    provenance:
      raw?.provenance && typeof raw.provenance === 'object' ? cloneJson(raw.provenance) : {},
    qaReport: raw?.qaReport && typeof raw.qaReport === 'object' ? cloneJson(raw.qaReport) : null,
    rejections: Array.isArray(raw?.rejections) ? cloneJson(raw.rejections) : [],
    approvals: Array.isArray(raw?.approvals) ? cloneJson(raw.approvals) : [],
    exports: Array.isArray(raw?.exports) ? cloneJson(raw.exports) : [],
    history: Array.isArray(raw?.history) ? cloneJson(raw.history) : [],
    createdAt: typeof raw?.createdAt === 'string' ? raw.createdAt : now,
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : now,
  };
  if (typeof raw?.lastRejection === 'object' && raw.lastRejection) {
    record.lastRejection = cloneJson(raw.lastRejection);
  }
  if (typeof raw?.publishedAt === 'string') record.publishedAt = raw.publishedAt;
  if (typeof raw?.approvedBy === 'string') record.approvedBy = raw.approvedBy;
  if (typeof raw?.approvedAt === 'string') record.approvedAt = raw.approvedAt;
  if (typeof raw?.approvalNote === 'string') record.approvalNote = raw.approvalNote;
  if (raw?.latestExport && typeof raw.latestExport === 'object') {
    record.latestExport = cloneJson(raw.latestExport);
  }
  return record;
}

function buildFloraBaseRecord(catalogItem, now, existing = null) {
  const content = pickSpeciesFields(catalogItem);
  const base = normalizeRecord(
    {
      ...content,
      origin: 'flora-base',
      status: 'published',
      sourceImageKey: typeof catalogItem.imageKey === 'string' ? catalogItem.imageKey : '',
      media: { specimen: SPECIES_MEDIA_SPECIMEN },
      createdAt: now,
      updatedAt: now,
    },
    now,
  );
  if (!existing) return base;
  const merged = normalizeRecord(
    {
      ...base,
      ...existing,
      // 保留用户在花材库内的人工编辑，但仍强制使用花材库自有图片目录，并同步最新分组与小程序同步标记
      origin: 'flora-base',
      subGroup: existing.subGroup || base.subGroup,
      syncScope: base.syncScope || existing.syncScope || 'miniprogram',
      media: { specimen: existing.media?.specimen || SPECIES_MEDIA_SPECIMEN },
      createdAt: existing.createdAt || base.createdAt,
      updatedAt: existing.updatedAt || base.updatedAt,
    },
    now,
  );
  return merged;
}

function copyCatalogSpecimen(catalogItem, destPath, allowRefresh = false) {
  if (!catalogItem) return false;
  const isFile = (value) => {
    if (typeof value !== 'string' || !value) return false;
    try {
      return fs.existsSync(value) && fs.statSync(value).isFile();
    } catch {
      return false;
    }
  };
  const master =
    catalogItem.masterImageExists && isFile(catalogItem.masterImagePath)
      ? catalogItem.masterImagePath
      : '';
  if (fs.existsSync(destPath)) {
    if (!allowRefresh || !master) return false;
    try {
      const dstStat = fs.statSync(destPath);
      const srcStat = fs.statSync(master);
      if (srcStat.mtimeMs <= dstStat.mtimeMs && srcStat.size === dstStat.size) return false;
    } catch {
      return false;
    }
  }
  // 优先直接采用 960×960 高清母版（已符合标本图规格，保留原始画质）
  if (master) {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    try {
      fs.copyFileSync(master, destPath);
      return true;
    } catch {
      // 母版复制失败时回退标准标本图规范化流程
    }
  }
  const fallbackCandidates = [
    catalogItem.imagePath,
    catalogItem.mockImagePath,
    catalogItem.imageKey ? path.join(ASSETS_MOCK_DIR, ...catalogItem.imageKey.split('/')) : '',
  ];
  const source = fallbackCandidates.find((candidate) => isFile(candidate) && candidate !== master) || '';
  if (!source) return false;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const proc = spawnSync(
    'python3',
    [MEDIA_TOOLS, 'normalize-specimen', '--input', source, '--out', destPath],
    { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
  );
  if (proc.status !== 0 || !fs.existsSync(destPath)) {
    try {
      fs.copyFileSync(source, destPath);
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * 花材库（花鉴母库）本地持久化。
 * - 数据仅写入 <dataDir>/species/，绝不触碰 miniprogram/ 源文件；
 * - 首次启动自动从 catalog.mjs 预加载 Flora 24 种基准花材/叶材；
 * - 已有 species.json 时自动增量补齐新增基准花材，绝不覆盖用户已修改记录；
 * - 提供已审核（approved）单花白底图路径供花束爆炸图拼版优先解析。
 */
export function createSpeciesStore(options = {}) {
  if (!options.dataDir) throw new Error('createSpeciesStore 需要 dataDir');
  const dataDir = path.resolve(options.dataDir);
  const distDir = path.resolve(options.distDir || path.join(dataDir, '..', 'dist-packages'));
  const externalLock = options.lock || null;
  const speciesRoot = path.join(dataDir, 'species');
  const speciesFile = path.join(speciesRoot, 'species.json');
  let species = [];
  let initialized = false;

  function runWithLock(owner, fn) {
    if (externalLock) {
      assertStudioLockHeld(externalLock, dataDir);
      return fn();
    }
    return withStudioLock(dataDir, { owner }, fn);
  }

  function persist(next = species) {
    runWithLock('species-store-persist', () => {
      atomicWriteJson(speciesFile, {
        version: SPECIES_STORE_VERSION,
        updatedAt: new Date().toISOString(),
        species: next,
      });
    });
  }

  function ensureInit() {
    if (!initialized) init();
  }

  function init() {
    if (initialized) return store;
    runWithLock('species-store-init', () => {
      if (initialized) return;
      fs.mkdirSync(speciesRoot, { recursive: true });
      let existingList = [];
      let changed = !fs.existsSync(speciesFile);
      if (fs.existsSync(speciesFile)) {
        const raw = fs.readFileSync(speciesFile, 'utf8').trim();
        if (raw) {
          let parsed;
          try {
            parsed = JSON.parse(raw);
          } catch (error) {
            throw new Error(`species.json 解析失败：${error.message}`);
          }
          if (Array.isArray(parsed)) existingList = parsed;
          else if (parsed && Array.isArray(parsed.species)) existingList = parsed.species;
          else if (parsed && typeof parsed === 'object' && Object.keys(parsed).length === 0) existingList = [];
          else throw new Error('species.json 结构不合法');
        }
      }
      const existingMap = new Map();
      for (const item of existingList) {
        if (!item || typeof item !== 'object' || !isValidSpeciesId(item.id)) continue;
        existingMap.set(item.id, item);
      }
      const now = new Date().toISOString();
      const baseRecords = [];
      const catalogIds = new Set();
      for (const catalogItem of CATALOG_SPECIES) {
        catalogIds.add(catalogItem.id);
        const existing = existingMap.get(catalogItem.id) || null;
        const record = buildFloraBaseRecord(catalogItem, now, existing);
        const destRel = record.media?.specimen || SPECIES_MEDIA_SPECIMEN;
        const destAbs = path.resolve(speciesRoot, record.id, ...destRel.split('/'));
        const allowRefresh =
          !existing ||
          (record.origin === 'flora-base' &&
            (!Array.isArray(existing.exportHistory) || existing.exportHistory.length === 0) &&
            !existing.replacedAt &&
            !existing.regeneratedAt);
        try {
          if (copyCatalogSpecimen(catalogItem, destAbs, allowRefresh)) changed = true;
        } catch {
          // 图片预加载失败不阻断启动，由单花预审给出缺失提示
        }
        if (!existing) changed = true;
        else if (JSON.stringify(record) !== JSON.stringify(existing)) changed = true;
        baseRecords.push(record);
      }
      const extraRecords = [];
      for (const [id, raw] of existingMap.entries()) {
        if (catalogIds.has(id)) continue;
        const normalized = normalizeRecord(raw, now);
        if (
          !normalized.createdAt ||
          !normalized.updatedAt ||
          JSON.stringify(normalized) !== JSON.stringify(raw)
        ) {
          changed = true;
        }
        extraRecords.push(normalized);
      }
      // 若已有记录缺少 Flora 新增字段，也标记一次持久化
      const nextList = [...baseRecords, ...extraRecords];
      if (!changed && JSON.stringify(nextList.map((item) => item.id)) !== JSON.stringify(existingList.map((item) => item?.id))) {
        changed = true;
      }
      species = nextList;
      if (changed) {
        atomicWriteJson(speciesFile, {
          version: SPECIES_STORE_VERSION,
          updatedAt: new Date().toISOString(),
          species,
        });
      }
      initialized = true;
    });
    return store;
  }

  function listSpecies() {
    ensureInit();
    return species;
  }

  function getSpecies(id) {
    ensureInit();
    if (!isValidSpeciesId(id)) return null;
    return species.find((item) => item && item.id === id) || null;
  }

  function hasSpecies(id) {
    return Boolean(getSpecies(id));
  }

  function saveSpeciesBatch(records, tx) {
    ensureInit();
    const now = new Date().toISOString();
    const next = new Map(species.map((item) => [item.id, item]));
    const saved = records.map((record) => {
      if (!record || !isValidSpeciesId(record.id)) throw new Error('非法花材 ID');
      const normalized = normalizeRecord(
        { ...record, updatedAt: record.updatedAt || now, createdAt: record.createdAt || now }, now,
      );
      next.set(record.id, normalized);
      return normalized;
    });
    const previous = species;
    const updated = [...next.values()];
    tx?.snapshot(speciesFile);
    persist(updated);
    tx?.record(() => { species = previous; });
    species = updated;
    return saved;
  }

  function saveSpecies(record) {
    return saveSpeciesBatch([record])[0];
  }

  function updateSpecies(id, updater) {
    ensureInit();
    const current = getSpecies(id);
    if (!current) return null;
    const next = typeof updater === 'function' ? updater(cloneJson(current)) : { ...current, ...updater };
    if (!next || typeof next !== 'object') return null;
    next.id = id;
    next.updatedAt = new Date().toISOString();
    return saveSpecies(next);
  }

  function speciesDir(id) {
    if (!isValidSpeciesId(id)) throw new Error(`非法花材 ID：${id}`);
    return path.join(speciesRoot, id);
  }

  function ensureSpeciesDir(id) {
    const dir = speciesDir(id);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  function resolveSpeciesPath(id, relativePath) {
    if (!isValidSpeciesId(id)) throw new Error(`非法花材 ID：${id}`);
    if (!isSafeRelativeMediaKey(relativePath)) {
      throw new Error(`不安全的相对路径：${relativePath}`);
    }
    const base = speciesDir(id);
    const baseReal = realpathOrNull(base);
    if (!baseReal || path.dirname(baseReal) !== realpathOrNull(speciesRoot) || path.basename(baseReal) !== id) {
      throw new Error('花材目录无法解析或越界');
    }
    const resolved = path.resolve(baseReal, ...relativePath.split('/'));
    if (!resolved.startsWith(baseReal + path.sep)) {
      throw new Error('路径越出花材目录');
    }
    if (fs.existsSync(resolved)) {
      const real = realpathOrNull(resolved);
      if (!real || !(real === baseReal || real.startsWith(baseReal + path.sep))) {
        throw new Error('路径越出花材目录（符号链接逃逸已拒绝）');
      }
      return real;
    }
    return resolved;
  }

  function findApprovedSpecimenPath(id, config = {}) {
    ensureInit();
    if (!isValidSpeciesId(id)) return null;
    const record = getSpecies(id);
    if (!record || (record.status !== 'published' && record.status !== 'approved')) return null;
    const rel = record.media?.specimen || SPECIES_MEDIA_SPECIMEN;
    try {
      const abs = resolveSpeciesPath(id, rel);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
      const baseReal = realpathOrNull(speciesDir(id));
      const real = realpathOrNull(abs);
      if (!baseReal || !real || !(real === baseReal || real.startsWith(baseReal + path.sep))) return null;
      const qa = runSpeciesAutoQa(record, { speciesDir: baseReal, config });
      if (!validateQaForExport(qa, { species: true }).ok) return null;
      return real;
    } catch {
      return null;
    }
  }

  function getSpecimenPathIfExists(id) {
    ensureInit();
    if (!isValidSpeciesId(id)) return null;
    const record = getSpecies(id);
    if (!record) return null;
    const rel = record.media?.specimen || SPECIES_MEDIA_SPECIMEN;
    try {
      const abs = resolveSpeciesPath(id, rel);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
      const baseReal = realpathOrNull(speciesDir(id));
      const real = realpathOrNull(abs);
      if (!baseReal || !real || !(real === baseReal || real.startsWith(baseReal + path.sep))) return null;
      return real;
    } catch {
      return null;
    }
  }

  function isFloraBaseId(id) {
    return Boolean(getCatalogSpeciesById(id));
  }

  /** 将已发布花材撤回为待终审（保留历史导出记录、图片与审批记录） */
  function unpublishSpecies(id) {
    ensureInit();
    if (!isValidSpeciesId(id)) return null;
    const record = getSpecies(id);
    if (!record) return null;
    if (record.status === 'published' || record.status === 'approved') {
      const now = new Date().toISOString();
      record.status = 'ready_for_review';
      record.updatedAt = now;
      if (!Array.isArray(record.history)) record.history = [];
      record.history.push({ at: now, action: 'unpublish', detail: 'status=ready_for_review' });
      if (record.history.length > 40) record.history = record.history.slice(-40);
      persist();
    }
    return record;
  }

  const store = {
    dataDir,
    distDir,
    speciesRoot,
    speciesFile,
    init,
    persist,
    listSpecies,
    getSpecies,
    hasSpecies,
    saveSpecies,
    saveSpeciesBatch,
    updateSpecies,
    speciesDir,
    ensureSpeciesDir,
    resolveSpeciesPath,
    findApprovedSpecimenPath,
    getSpecimenPathIfExists,
    isFloraBaseId,
    unpublishSpecies,
  };
  return store;
}

export default createSpeciesStore;
