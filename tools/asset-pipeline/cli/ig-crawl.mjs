#!/usr/bin/env node
/**
 * Polite Instagram crawler wrapper for Flora asset-pipeline.
 * - Strictly requires --page <browserPageId>
 * - Sets 1440x900@2x viewport and always restores default viewport in finally
 * - Trips HTTP 429 circuit breaker after 3 consecutive rate-limit hits,
 *   flushing crawl-checkpoint.json atomically and exiting with code 42.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolveShopDir } from '../lib/paths.mjs';
import { createOrcaClient, sleepSync } from '../lib/orca.mjs';
import { atomicWriteJson } from '../lib/jsonl-log.mjs';

export const CRAWL_VIEWPORT = Object.freeze({ width: 1440, height: 900, scale: 2 });
export const RESET_VIEWPORT = Object.freeze({ width: 1280, height: 800, scale: 1 });
export const MAX_CONSECUTIVE_429 = 3;
export const RATE_LIMIT_EXIT_CODE = 42;

const USAGE = `Usage: node tools/asset-pipeline/cli/ig-crawl.mjs --page <pageId> --shop <slug> [options]

Options:
  --page <pageId>         Required Orca browser page ID
  --shop <slug>           Shop slug (resolves under FLORA_ASSETS_ROOT/shops/<slug>)
  --shop-dir <dir>        Override shop directory directly
  --blogger <handle>      Instagram handle (defaults to shop.json igHandle)
  --mode <index|crawl>    Operation mode (default: index)
  --start <n>             Start 1-based post index for crawl mode (default: 1)
  --end <n>               End 1-based post index for crawl mode
  --include-reels         Include Reels posts alongside static photos/carousels
  --delay-ms <n>          Polite delay between requests in ms (default: 1800)
  --dry-run               Validate inputs & print planned crawl config without browser calls
  --help                  Show this help message
`;

export function createRateLimitTracker({ maxConsecutive = MAX_CONSECUTIVE_429 } = {}) {
  let consecutive429 = 0;
  let total429 = 0;
  return {
    recordStatus(statusCode) {
      if (Number(statusCode) === 429) {
        consecutive429 += 1;
        total429 += 1;
        return { tripped: consecutive429 >= maxConsecutive, consecutive429, total429 };
      }
      consecutive429 = 0;
      return { tripped: false, consecutive429, total429 };
    },
    snapshot() {
      return { consecutive429, total429, maxConsecutive };
    },
  };
}

export function runIgCrawl({
  page,
  shopDir,
  blogger,
  mode = 'index',
  start = 1,
  end = null,
  includeReels = false,
  delayMs = 1800,
  dryRun = false,
  orcaClient = null,
  sleepImpl = sleepSync,
}) {
  if (!page) {
    throw new Error('IG_PAGE_REQUIRED: --page <browserPageId> is mandatory');
  }
  const rawDir = path.join(shopDir, 'raw');
  const checkpointPath = path.join(rawDir, 'crawl-checkpoint.json');
  const handle = String(blogger || '').replace(/^@/, '');
  if (!handle) {
    throw new Error('IG_BLOGGER_REQUIRED: provide --blogger or shop.json igHandle');
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      page,
      shopDir,
      blogger: handle,
      mode,
      start,
      end,
      includeReels,
      viewport: CRAWL_VIEWPORT,
      checkpointPath,
    };
  }

  fs.mkdirSync(rawDir, { recursive: true });
  const client = orcaClient || createOrcaClient();
  const tracker = createRateLimitTracker();
  const checkpoint = fs.existsSync(checkpointPath)
    ? JSON.parse(fs.readFileSync(checkpointPath, 'utf8'))
    : {
        version: 1,
        blogger: handle,
        mode,
        completedPostCodes: [],
        lastIndex: start - 1,
        rateLimitHits: 0,
        status: 'running',
        updatedAt: new Date().toISOString(),
      };

  let viewportConfigured = false;
  try {
    client.setViewport(page, CRAWL_VIEWPORT.width, CRAWL_VIEWPORT.height, CRAWL_VIEWPORT.scale);
    viewportConfigured = true;

    const targetUrl = `https://www.instagram.com/${handle}/`;
    client.goto(page, targetUrl);
    sleepImpl(delayMs);

    const probe = client.evalPage(
      page,
      `(() => {
        const txt = (document.body?.innerText || '').slice(0, 3000);
        const is429 = /Please wait a few minutes|Too Many Requests|\\b429\\b|请稍候几分钟/i.test(txt);
        const links = [...document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')].map(a => a.getAttribute('href'));
        return { href: location.href, is429, linkCount: links.length, links: [...new Set(links)] };
      })()`,
    );

    if (probe?.is429) {
      const rl = tracker.recordStatus(429);
      checkpoint.rateLimitHits = (checkpoint.rateLimitHits || 0) + 1;
      checkpoint.status = rl.tripped ? 'circuit_broken_429' : 'rate_limited';
      checkpoint.updatedAt = new Date().toISOString();
      atomicWriteJson(checkpointPath, checkpoint);
      const err = new Error(`IG_HTTP_429_CIRCUIT_BREAKER (${rl.consecutive429}/${MAX_CONSECUTIVE_429})`);
      err.exitCode = RATE_LIMIT_EXIT_CODE;
      throw err;
    }

    const rawLinks = Array.isArray(probe?.links) ? probe.links : [];
    const filtered = rawLinks.filter((href) => includeReels || !href.includes('/reel/'));
    const gridIndexPath = path.join(rawDir, 'grid-index.json');
    const gridIndex = filtered.map((href, idx) => {
      const m = href.match(/\/(p|reel)\/([^/?#]+)/);
      return {
        postIndex: idx + 1,
        postCode: m ? m[2] : `unknown-${idx + 1}`,
        isReel: m ? m[1] === 'reel' : false,
        url: `https://www.instagram.com${href}`,
      };
    });

    atomicWriteJson(gridIndexPath, {
      version: 1,
      blogger: handle,
      capturedAt: new Date().toISOString(),
      includeReels,
      total: gridIndex.length,
      items: gridIndex,
    });

    checkpoint.status = 'completed';
    checkpoint.totalIndexed = gridIndex.length;
    checkpoint.updatedAt = new Date().toISOString();
    atomicWriteJson(checkpointPath, checkpoint);

    return {
      ok: true,
      mode,
      blogger: handle,
      gridIndexPath,
      checkpointPath,
      totalIndexed: gridIndex.length,
    };
  } finally {
    if (viewportConfigured) {
      try {
        client.setViewport(page, RESET_VIEWPORT.width, RESET_VIEWPORT.height, RESET_VIEWPORT.scale);
      } catch {
        // best-effort viewport reset
      }
    }
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      page: { type: 'string' },
      shop: { type: 'string' },
      'shop-dir': { type: 'string' },
      blogger: { type: 'string' },
      mode: { type: 'string', default: 'index' },
      start: { type: 'string', default: '1' },
      end: { type: 'string' },
      'include-reels': { type: 'boolean', default: false },
      'delay-ms': { type: 'string', default: '1800' },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (!values.page) {
    console.error('Error: --page <browserPageId> is required.\n' + USAGE);
    process.exit(1);
  }
  const shopDir = values['shop-dir'] ? path.resolve(values['shop-dir']) : resolveShopDir(values.shop);
  let blogger = values.blogger;
  if (!blogger) {
    const shopJsonPath = path.join(shopDir, 'shop.json');
    if (fs.existsSync(shopJsonPath)) {
      const cfg = JSON.parse(fs.readFileSync(shopJsonPath, 'utf8'));
      blogger = cfg.blogger || cfg.igHandle;
    }
  }

  try {
    const res = runIgCrawl({
      page: values.page,
      shopDir,
      blogger,
      mode: values.mode,
      start: Number(values.start || 1),
      end: values.end ? Number(values.end) : null,
      includeReels: Boolean(values['include-reels']),
      delayMs: Number(values['delay-ms'] || 1800),
      dryRun: Boolean(values['dry-run']),
    });
    console.log(JSON.stringify(res, null, 2));
  } catch (err) {
    console.error(err.message);
    process.exit(err.exitCode || 1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
