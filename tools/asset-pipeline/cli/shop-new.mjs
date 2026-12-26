#!/usr/bin/env node
/**
 * Initialize a standard Flora shop workspace skeleton + shop.json, and register
 * it into <assetsRoot>/registry/shops-registry.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolveRegistryPath, resolveShopDir } from '../lib/paths.mjs';
import { atomicWriteJson } from '../lib/jsonl-log.mjs';
import { validateAgainstSchema } from '../lib/schema-validator.mjs';
import { STUDIO_BACKDROP_HEX } from '../lib/img-check.mjs';

const STANDARD_SUBDIRS = [
  'raw',
  'drafts',
  'drafts-selected',
  'drafts-overflow',
  'staging',
  'generated-2k',
  'boards/overview',
  'boards/review',
  'boards/qa',
  'waves',
  'logs',
  'reports',
];

const USAGE = `Usage: node tools/asset-pipeline/cli/shop-new.mjs --slug <slug> --ig-handle <handle> --draft-prefix <prefix> [options]

Options:
  --slug <slug>              Shop directory slug (lowercase kebab-case, e.g. fleurine-bkk)
  --ig-handle <handle>       Instagram handle (e.g. @fleurine.bkk)
  --blogger <name>           Display blogger handle/name (defaults to igHandle without @)
  --draft-prefix <prefix>    Bouquet draftId prefix (e.g. fleurine)
  --brand-erase <csv>        Comma-separated brand terms to erase from photos/ribbons
  --wave-size <n>            Default bouquets per wave (default: 36)
  --waves <n>                Number of initial waveDefs to pre-generate (default: 1)
  --shop-dir <dir>           Override shop output directory
  --registry <file>          Override shops-registry.json path
  --force                    Overwrite existing shop.json
  --help                     Show this help message
`;

export function createShopWorkspace(opts) {
  const {
    slug,
    igHandle,
    blogger = String(igHandle || '').replace(/^@/, ''),
    draftPrefix,
    brandEraseTerms = [],
    waveSize = 36,
    waveCount = 1,
    shopDir = resolveShopDir(slug),
    registryPath = resolveRegistryPath(),
    force = false,
  } = opts;

  const now = new Date().toISOString();
  const normalizedHandle = igHandle.startsWith('@') ? igHandle : `@${igHandle}`;
  const waveDefs = [];
  for (let i = 0; i < waveCount; i++) {
    const w = `W${i + 1}`;
    waveDefs.push({
      wave: w,
      projectName: `Flora-${draftPrefix}-2K-${w}`,
      startIdx: i * waveSize,
      endIdx: (i + 1) * waveSize,
      projectUrl: null,
    });
  }

  const shopConfig = {
    version: 1,
    slug,
    igHandle: normalizedHandle,
    blogger,
    draftPrefix,
    studioBackdropHex: STUDIO_BACKDROP_HEX,
    brandEraseTerms: [...new Set(brandEraseTerms.map((s) => s.trim()).filter(Boolean))],
    maxVariantsPerCluster: 3,
    status: 'init',
    waveDefs,
    createdAt: now,
    updatedAt: now,
  };

  const check = validateAgainstSchema('shop', shopConfig);
  if (!check.ok) {
    throw new Error(`Invalid shop.json: ${check.errors.join('; ')}`);
  }

  const shopJsonPath = path.join(shopDir, 'shop.json');
  if (fs.existsSync(shopJsonPath) && !force) {
    throw new Error(`shop.json already exists at ${shopJsonPath} (pass --force to overwrite)`);
  }

  for (const sub of STANDARD_SUBDIRS) {
    fs.mkdirSync(path.join(shopDir, sub), { recursive: true });
  }
  atomicWriteJson(shopJsonPath, shopConfig);

  let registry = { version: 1, updatedAt: now, shops: [] };
  if (fs.existsSync(registryPath)) {
    registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
    if (!Array.isArray(registry.shops)) registry.shops = [];
  }

  const regEntry = {
    slug,
    igHandle: normalizedHandle,
    blogger,
    draftPrefix,
    status: 'init',
    flowProjects: {},
    speciesBatch: null,
  };
  const existingIdx = registry.shops.findIndex((s) => s.slug === slug);
  if (existingIdx >= 0) {
    registry.shops[existingIdx] = { ...registry.shops[existingIdx], ...regEntry };
  } else {
    registry.shops.push(regEntry);
  }
  registry.shops.sort((a, b) => a.slug.localeCompare(b.slug));
  registry.updatedAt = now;

  const regCheck = validateAgainstSchema('shop-registry', registry);
  if (!regCheck.ok) {
    throw new Error(`Invalid shop-registry: ${regCheck.errors.join('; ')}`);
  }
  atomicWriteJson(registryPath, registry);

  return { shopDir, shopJsonPath, registryPath, shopConfig, registry };
}

function main() {
  const { values } = parseArgs({
    options: {
      slug: { type: 'string' },
      'ig-handle': { type: 'string' },
      blogger: { type: 'string' },
      'draft-prefix': { type: 'string' },
      'brand-erase': { type: 'string' },
      'wave-size': { type: 'string' },
      waves: { type: 'string' },
      'shop-dir': { type: 'string' },
      registry: { type: 'string' },
      force: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (!values.slug || !values['ig-handle'] || !values['draft-prefix']) {
    console.error('Error: --slug, --ig-handle, and --draft-prefix are required.\n' + USAGE);
    process.exit(1);
  }

  const brandEraseTerms = values['brand-erase']
    ? values['brand-erase'].split(',').map((s) => s.trim()).filter(Boolean)
    : [values['ig-handle'].replace(/^@/, '')];

  const res = createShopWorkspace({
    slug: values.slug,
    igHandle: values['ig-handle'],
    blogger: values.blogger,
    draftPrefix: values['draft-prefix'],
    brandEraseTerms,
    waveSize: values['wave-size'] ? Number(values['wave-size']) : 36,
    waveCount: values.waves ? Number(values.waves) : 1,
    shopDir: values['shop-dir'],
    registryPath: values.registry,
    force: Boolean(values.force),
  });

  console.log(JSON.stringify({ ok: true, shopDir: res.shopDir, shopJson: res.shopJsonPath, registry: res.registryPath }, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
