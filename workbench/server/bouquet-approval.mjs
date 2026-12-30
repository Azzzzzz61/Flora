import { createHash } from 'node:crypto';
import { PET_DB_DIGEST } from '../shared/pet-revision.mjs';
import { deriveJobCluster, EDITORIAL_FIELDS, MATERIAL_TYPES } from '../shared/schema.mjs';

const NON_APPROVAL_DISPLAY_FIELDS = [...EDITORIAL_FIELDS, 'sizeTierOverride'];

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const keys = Object.keys(value).sort();
  const pairs = [];
  for (const key of keys) {
    if (value[key] === undefined) continue;
    pairs.push(`${JSON.stringify(key)}:${canonicalJson(value[key])}`);
  }
  return `{${pairs.join(',')}}`;
}

function digest(value) {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

/**
 * 显式材质枚举校验：所有来源必须合法且一致，未知值绝不静默默认 fresh。
 */
export function explicitMaterialType(job) {
  const rawValues = [
    job?.materialType,
    job?.bouquet?.materialType,
    job?.sourceMeta?.materialType,
    job?.provenance?.sourceMeta?.materialType,
  ].filter((v) => v !== undefined && v !== null && v !== '');

  if (rawValues.length === 0) {
    return { ok: true, value: 'fresh', explicit: false };
  }
  for (const val of rawValues) {
    if (!MATERIAL_TYPES.includes(val)) {
      return { ok: false, value: String(val), reason: `未知材质枚举: ${val}` };
    }
  }
  const unique = new Set(rawValues);
  if (unique.size > 1) {
    return { ok: false, value: [...unique].join('|'), reason: `材质声明冲突: ${[...unique].join(' vs ')}` };
  }
  return { ok: true, value: rawValues[0], explicit: true };
}

// 既有签核按标准相对路径取图，哈希只记录偏离标准的路径，防止换图指针复用旧签核。
function mediaOverrides(media = {}) {
  const overrides = { ...media };
  if (overrides.cover === 'media/cover/cover.jpg') delete overrides.cover;
  if (overrides.coverThumb === 'media/cover/cover-600.jpg') delete overrides.coverThumb;
  for (const [key, dir] of [['species', 'species'], ['catalogSpecies', 'catalog']]) {
    const paths = overrides[key];
    if (paths && Object.entries(paths).every(([id, rel]) => rel === `media/${dir}/${id}.jpg`)) {
      delete overrides[key];
    }
  }
  return Object.keys(overrides).length ? overrides : undefined;
}

/** 保持首发签核的规范 JSON。原件字节由 coverSha256 单独验真，bindingDigest 联合绑定内容、封面和毒理。 */
export function computeBouquetApprovalFingerprint(job, coverSha256) {
  const bouquet = { ...job.bouquet };
  for (const key of NON_APPROVAL_DISPLAY_FIELDS) delete bouquet[key];
  // 旧口径不含内部文案和可重建的标准值。其他新增花束字段默认参与签核。
  delete bouquet.aiReason;
  if (bouquet.coverImageKey === 'media/cover/cover.jpg') delete bouquet.coverImageKey;
  if (bouquet.clusterKey === deriveJobCluster(job).clusterKey) delete bouquet.clusterKey;
  bouquet.dailyLight = bouquet.dailyLight === true;
  for (const key of ['materialType', 'wrappingPalette', 'wrappingStyle', 'shelfTier', 'plushiePlacement']) {
    bouquet[key] ??= null;
  }
  const contentSha256 = digest({
    id: job.id || '',
    bouquetId: bouquet.id || job.id || '',
    materialType: explicitMaterialType(job).value,
    bouquet,
    ingredients: job.ingredients || [],
    newSpecies: job.newSpecies || [],
    media: mediaOverrides(job.media),
  });
  return {
    contentSha256,
    coverSha256,
    bindingDigest: digest({ contentSha256, coverSha256, petDbDigest: PET_DB_DIGEST }),
  };
}
