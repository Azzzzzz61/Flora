#!/usr/bin/env node
/**
 * Unified Stage-1 builder (replaces 4,600+ lines of per-shop hand-written JS).
 * Reads per-bouquet drafts/*.json + shop.json, normalizes derived fields via
 * workbench/shared/schema.mjs & pet-safety.mjs, builds #F6F6F8 studio prompts,
 * runs 2x2 cluster-and-dedupe precheck, splits drafts-selected/ vs drafts-overflow/,
 * stages reference slides, and emits precheck-report.json & master-inventory.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolveRepoRoot, resolveShopDir, resolveWorkbenchDataDir } from '../lib/paths.mjs';
import { atomicWriteJson } from '../lib/jsonl-log.mjs';
import { buildBouquetStudioPrompt } from '../lib/flow-driver.mjs';
import { runClusterAndDedupe } from '../lib/cluster-dedupe.mjs';
import { validateAgainstSchema } from '../lib/schema-validator.mjs';

const USAGE = `Usage: node tools/asset-pipeline/cli/stage1-build.mjs --shop <slug> [options]

Options:
  --shop <slug>          Shop slug under FLORA_ASSETS_ROOT/shops/<slug>
  --shop-dir <dir>       Override shop directory directly
  --drafts-dir <dir>     Override input drafts/*.json directory (default: <shopDir>/drafts)
  --max-variants <n>     Max kept variants per cluster (default: shop.json or 3)
  --species-file <file>  Override species.json path (default: <studioDataDir>/species/species.json)
  --skip-staging         Do not copy slide files into staging/
  --help                 Show this help message
`;

async function loadWorkbenchShared() {
  const repoRoot = resolveRepoRoot();
  const schemaMod = await import(pathToFileURL(path.join(repoRoot, 'workbench', 'shared', 'schema.mjs')).href);
  const petMod = await import(pathToFileURL(path.join(repoRoot, 'workbench', 'shared', 'pet-safety.mjs')).href);
  return { schemaMod, petMod };
}

function loadPublishedSpeciesIds(speciesFile) {
  const target = speciesFile || path.join(resolveWorkbenchDataDir(), 'species', 'species.json');
  if (!fs.existsSync(target)) return new Set();
  const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
  const list = Array.isArray(raw) ? raw : raw.species || [];
  return new Set(list.map((s) => s.id).filter(Boolean));
}

function clearJsonFiles(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith('.json') && !name.startsWith('.')) {
      fs.unlinkSync(path.join(dir, name));
    }
  }
}

export async function buildStage1({
  shopDir,
  draftsDir = path.join(shopDir, 'drafts'),
  maxVariants = null,
  speciesFile = null,
  skipStaging = false,
}) {
  const shopJsonPath = path.join(shopDir, 'shop.json');
  if (!fs.existsSync(shopJsonPath)) {
    throw new Error(`Missing shop.json at ${shopJsonPath}`);
  }
  const shopConfig = JSON.parse(fs.readFileSync(shopJsonPath, 'utf8'));
  const shopCheck = validateAgainstSchema('shop', shopConfig);
  if (!shopCheck.ok) {
    throw new Error(`Invalid shop.json: ${shopCheck.errors.join('; ')}`);
  }

  const { schemaMod, petMod } = await loadWorkbenchShared();
  const publishedIds = loadPublishedSpeciesIds(speciesFile);
  const petDb = petMod.PET_SAFETY_DB;
  const variantCap = maxVariants ?? shopConfig.maxVariantsPerCluster ?? 3;

  if (!fs.existsSync(draftsDir)) {
    throw new Error(`Missing drafts directory: ${draftsDir}`);
  }
  const files = fs
    .readdirSync(draftsDir)
    .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
    .sort();

  const manifestPath = path.join(shopDir, 'raw', 'posts-manifest.json');
  const postByIdx = new Map();
  if (fs.existsSync(manifestPath)) {
    const rawM = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const list = Array.isArray(rawM) ? rawM : rawM.posts || [];
    for (const p of list) postByIdx.set(p.postIndex, p);
  }

  const normalized = [];
  const seenIds = new Set();
  const newSpeciesMap = new Map();

  for (const file of files) {
    const rawDraft = JSON.parse(fs.readFileSync(path.join(draftsDir, file), 'utf8'));
    if (!rawDraft.draftId) throw new Error(`Draft ${file} missing draftId`);
    if (seenIds.has(rawDraft.draftId)) throw new Error(`Duplicate draftId: ${rawDraft.draftId}`);
    seenIds.add(rawDraft.draftId);

    const materialType = rawDraft.materialType || 'fresh';
    const isArtificial = materialType === 'artificial';

    const ingredients = isArtificial
      ? []
      : (rawDraft.ingredients || []).map((ing) => ({
          role: ing.role,
          speciesId: ing.speciesId,
          name: ing.name,
          latin: ing.latin || '',
          isNewSpecies: publishedIds.size > 0 ? !publishedIds.has(ing.speciesId) : Boolean(ing.isNewSpecies),
        }));

    const speciesIds = isArtificial ? [] : schemaMod.deriveSpeciesIds(ingredients);
    const missingSpecies = isArtificial
      ? []
      : [...new Set(ingredients.filter((i) => i.isNewSpecies).map((i) => i.speciesId))];
    const stemsSummary = isArtificial
      ? rawDraft.stemsSummary || '仿真工艺花材'
      : schemaMod.deriveStemsSummary(ingredients);
    const recipeSummary = isArtificial
      ? rawDraft.recipeSummary || { main: '仿真工艺花材', secondary: '无', foliage: '无' }
      : schemaMod.deriveRecipeSummary(ingredients);
    const petSafe = isArtificial
      ? false
      : Boolean(petMod.computePetSafety(ingredients, petDb).computedPetSafe);
    const form = schemaMod.normalizeBouquetForm(rawDraft.form, rawDraft.wrappingStyle);
    const clusterKey = schemaMod.deriveClusterKey(form, ingredients, materialType);

    for (const ing of ingredients) {
      if (ing.isNewSpecies) {
        if (!newSpeciesMap.has(ing.speciesId)) {
          newSpeciesMap.set(ing.speciesId, {
            speciesId: ing.speciesId,
            name: ing.name,
            latin: ing.latin || '',
            bouquetIds: [],
          });
        }
        newSpeciesMap.get(ing.speciesId).bouquetIds.push(rawDraft.draftId);
      }
    }

    const enriched = {
      ...rawDraft,
      form,
      materialType,
      plushiePlacement: rawDraft.plushiePlacement || 'none',
      shelfTier: rawDraft.shelfTier || 'primary',
      ingredients,
      speciesIds,
      missingSpecies,
      stemsSummary,
      recipeSummary,
      petSafe,
      clusterKey,
      sourcePostCodes:
        Array.isArray(rawDraft.sourcePostCodes) && rawDraft.sourcePostCodes.length > 0
          ? rawDraft.sourcePostCodes
          : [rawDraft.postCode],
    };
    enriched.studioPrompt = buildBouquetStudioPrompt(enriched, shopConfig);

    const check = validateAgainstSchema('draft', enriched);
    if (!check.ok) {
      throw new Error(`Draft ${enriched.draftId} failed schema validation: ${check.errors.join('; ')}`);
    }
    normalized.push(enriched);
  }

  const dedupe = runClusterAndDedupe(normalized, { maxVariants: variantCap });

  const selDir = path.join(shopDir, 'drafts-selected');
  const ovfDir = path.join(shopDir, 'drafts-overflow');
  clearJsonFiles(selDir);
  clearJsonFiles(ovfDir);

  for (const b of dedupe.selected) {
    atomicWriteJson(path.join(selDir, `${b.draftId}.json`), b);
  }
  for (const b of dedupe.overflow) {
    atomicWriteJson(path.join(ovfDir, `${b.draftId}.json`), b);
  }

  // Stage reference slides if raw manifest / slide files exist
  const stageDir = path.join(shopDir, 'staging');
  fs.mkdirSync(stageDir, { recursive: true });
  const stagedItems = [];
  if (!skipStaging) {
    for (const b of dedupe.selected) {
      const stagedFiles = [];
      for (const gs of b.genSlides || []) {
        const pIdx = typeof gs === 'object' ? gs.postIndex || gs.post || b.postIndex : b.postIndex;
        const slideNum = typeof gs === 'object' ? gs.slide || 1 : typeof gs === 'number' ? gs : 1;
        const post = postByIdx.get(pIdx);
        const slideObj = post?.slides?.find((s) => s.index === slideNum);
        const srcFile = slideObj?.file;
        if (srcFile && fs.existsSync(srcFile)) {
          const pCode = (typeof gs === 'object' && gs.postCode) || post?.postCode || b.postCode;
          const destName = `${b.draftId}-${pCode}-s${String(slideNum).padStart(2, '0')}${path.extname(srcFile) || '.jpg'}`;
          fs.copyFileSync(srcFile, path.join(stageDir, destName));
          stagedFiles.push(destName);
        }
      }
      stagedItems.push({ draftId: b.draftId, stagedFiles });
    }
    atomicWriteJson(path.join(stageDir, 'manifest.json'), {
      version: 1,
      shop: shopConfig.slug,
      updatedAt: new Date().toISOString(),
      items: stagedItems,
    });
  }

  const precheckReport = {
    version: 1,
    shop: shopConfig.slug,
    generatedAt: new Date().toISOString(),
    maxVariants: variantCap,
    totalDrafts: normalized.length,
    selectedCount: dedupe.selectedCount,
    overflowCount: dedupe.overflowCount,
    clusterCount: dedupe.clusterCount,
    clusters: dedupe.clusters,
  };
  atomicWriteJson(path.join(shopDir, 'precheck-report.json'), precheckReport);

  const masterInventory = {
    version: 1,
    shop: shopConfig.slug,
    generatedAt: new Date().toISOString(),
    totalSelected: dedupe.selectedCount,
    totalOverflow: dedupe.overflowCount,
    newSpeciesCount: newSpeciesMap.size,
    newSpecies: [...newSpeciesMap.values()].sort((a, b) => a.speciesId.localeCompare(b.speciesId)),
  };
  atomicWriteJson(path.join(shopDir, 'master-inventory.json'), masterInventory);

  return {
    ok: true,
    shop: shopConfig.slug,
    totalDrafts: normalized.length,
    selectedCount: dedupe.selectedCount,
    overflowCount: dedupe.overflowCount,
    newSpeciesCount: newSpeciesMap.size,
    stagedCount: stagedItems.filter((x) => x.stagedFiles.length > 0).length,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      shop: { type: 'string' },
      'shop-dir': { type: 'string' },
      'drafts-dir': { type: 'string' },
      'max-variants': { type: 'string' },
      'species-file': { type: 'string' },
      'skip-staging': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (!values.shop && !values['shop-dir']) {
    console.error('Error: --shop or --shop-dir is required.\n' + USAGE);
    process.exit(1);
  }
  const shopDir = values['shop-dir'] ? path.resolve(values['shop-dir']) : resolveShopDir(values.shop);
  const res = await buildStage1({
    shopDir,
    draftsDir: values['drafts-dir'] ? path.resolve(values['drafts-dir']) : undefined,
    maxVariants: values['max-variants'] ? Number(values['max-variants']) : null,
    speciesFile: values['species-file'] ? path.resolve(values['species-file']) : null,
    skipStaging: Boolean(values['skip-staging']),
  });
  console.log(JSON.stringify(res, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
