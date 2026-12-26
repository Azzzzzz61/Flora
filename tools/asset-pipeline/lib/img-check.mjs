import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const STUDIO_BACKDROP_HEX = '#F6F6F8';
export const STUDIO_BACKDROP_RGB = Object.freeze([246, 246, 248]);
export const SPECIMEN_BACKDROP_HEX = '#FFFFFF';
export const SPECIMEN_BACKDROP_RGB = Object.freeze([255, 255, 255]);

const PY_INSPECT_SCRIPT = `
import json, os, sys
from PIL import Image

paths = json.loads(sys.stdin.read())
results = []
for item in paths:
    fp = item["path"]
    mode = item.get("mode", "bouquet-2k")
    if not os.path.exists(fp):
        results.append({"path": fp, "ok": False, "error": "FILE_NOT_FOUND"})
        continue
    try:
        with Image.open(fp) as raw_im:
            im = raw_im.convert("RGB")
            w, h = im.size
            patch = min(64, max(8, w // 32))
            corners = {}
            corner_vals = []
            for cname, (x0, y0) in [
                ("TL", (0, 0)),
                ("TR", (w - patch, 0)),
                ("BL", (0, h - patch)),
                ("BR", (w - patch, h - patch)),
            ]:
                px = list(im.crop((x0, y0, x0 + patch, y0 + patch)).getdata())
                avg = [round(sum(p[i] for p in px) / len(px), 2) for i in range(3)]
                corners[cname] = avg
                corner_vals.append(avg)

            max_rb_delta = round(max(abs(c[0] - c[2]) for c in corner_vals), 2)
            max_chroma = round(max(max(c) - min(c) for c in corner_vals), 2)
            lums = [0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] for c in corner_vals]
            min_corner_lum = round(min(lums), 2)
            avg_corner_rgb = [round(sum(c[i] for c in corner_vals) / 4.0, 2) for i in range(3)]

            # Edge-crop check: sample 4 thin border strips (top, bottom, left, right)
            # and measure fraction of pixels diverging strongly from studio corner backdrop.
            strip = max(4, min(16, w // 64))
            ref = avg_corner_rgb
            thresh = 28.0 if mode == "bouquet-2k" else 20.0
            edge_ratios = {}
            for ename, box in [
                ("top", (0, 0, w, strip)),
                ("bottom", (0, h - strip, w, h)),
                ("left", (0, 0, strip, h)),
                ("right", (w - strip, 0, w, h)),
            ]:
                sub = im.crop(box)
                # Downsample strip to keep computation instantaneous
                sw, sh = sub.size
                step_x = max(1, sw // 128)
                step_y = max(1, sh // 128)
                data = sub.load()
                total = 0
                non_bg = 0
                for yy in range(0, sh, step_y):
                    for xx in range(0, sw, step_x):
                        r, g, b = data[xx, yy]
                        dist = abs(r - ref[0]) + abs(g - ref[1]) + abs(b - ref[2])
                        if dist > thresh * 3:
                            non_bg += 1
                        total += 1
                edge_ratios[ename] = round(non_bg / max(1, total), 4)

            results.append({
                "path": fp,
                "ok": True,
                "width": w,
                "height": h,
                "bytes": os.path.getsize(fp),
                "format": raw_im.format or "",
                "corners": corners,
                "avgCornerRgb": avg_corner_rgb,
                "maxRbDelta": max_rb_delta,
                "maxChroma": max_chroma,
                "minCornerLum": min_corner_lum,
                "edgeNonBgRatio": edge_ratios,
                "maxEdgeNonBgRatio": max(edge_ratios.values()),
            })
    except Exception as exc:
        results.append({"path": fp, "ok": False, "error": str(exc)})

print(json.dumps(results))
`;

export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(65536);
    while (true) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function buildHashIndex(dir, { excludeId = null, ext = '.png' } = {}) {
  const map = new Map();
  if (!dir || !fs.existsSync(dir)) return map;
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    if (ext && !name.toLowerCase().endsWith(ext.toLowerCase())) continue;
    const id = name.replace(/\.[^.]+$/, '');
    if (excludeId && id === excludeId) continue;
    const abs = path.join(dir, name);
    try {
      if (fs.statSync(abs).isFile()) {
        map.set(sha256File(abs), id);
      }
    } catch {
      // ignore transient unreadable files
    }
  }
  return map;
}

/**
 * Pure heuristic evaluation for 0-token visual suspects.
 * Flags warm/cool backdrop cast (|R-B|), dark corners, and edge-crop intrusions.
 */
export function evaluateImageSuspects(metrics, {
  expectedSize = 2048,
  mode = 'bouquet-2k',
  maxRbDelta = mode === 'bouquet-2k' ? 8.0 : 6.0,
  minCornerLum = mode === 'bouquet-2k' ? 225.0 : 246.0,
  maxEdgeNonBgRatio = mode === 'bouquet-2k' ? 0.08 : 0.03,
} = {}) {
  const reasons = [];
  if (!metrics || !metrics.ok) {
    return ['UNREADABLE_IMAGE'];
  }
  if (expectedSize && (metrics.width !== expectedSize || metrics.height !== expectedSize)) {
    reasons.push(`BAD_DIMENSIONS:${metrics.width}x${metrics.height}!=expected_${expectedSize}x${expectedSize}`);
  }
  if (typeof metrics.maxRbDelta === 'number' && metrics.maxRbDelta > maxRbDelta) {
    reasons.push(`STUDIO_CAST_RB_DELTA:${metrics.maxRbDelta}>${maxRbDelta}`);
  }
  if (typeof metrics.minCornerLum === 'number' && metrics.minCornerLum < minCornerLum) {
    reasons.push(`DARK_CORNER_LUM:${metrics.minCornerLum}<${minCornerLum}`);
  }
  if (metrics.edgeNonBgRatio && typeof metrics.edgeNonBgRatio === 'object') {
    for (const [edge, ratio] of Object.entries(metrics.edgeNonBgRatio)) {
      if (ratio > maxEdgeNonBgRatio) {
        reasons.push(`EDGE_CROP_${edge.toUpperCase()}:${ratio}>${maxEdgeNonBgRatio}`);
      }
    }
  }
  return reasons;
}

export function inspectImagesBatch(entries, { pythonBin = 'python3' } = {}) {
  if (!entries || entries.length === 0) return [];
  const payload = entries.map((e) =>
    typeof e === 'string' ? { path: e, mode: 'bouquet-2k' } : { path: e.path, mode: e.mode || 'bouquet-2k' },
  );
  const raw = execFileSync(pythonBin, ['-c', PY_INSPECT_SCRIPT], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(raw.trim());
}

export function inspectImage(filePath, opts = {}) {
  const expectedSize = opts.expectedSize ?? (opts.mode === 'specimen-1k' ? 1024 : opts.mode === 'specimen-960' ? 960 : 2048);
  const mode = opts.mode || (expectedSize === 2048 ? 'bouquet-2k' : 'specimen');
  const [metrics] = inspectImagesBatch([{ path: filePath, mode }], opts);
  const sha256 = metrics?.ok ? sha256File(filePath) : null;
  const suspects = evaluateImageSuspects(metrics, { ...opts, expectedSize, mode });
  return {
    ...metrics,
    sha256,
    suspects,
  };
}

/**
 * Run 0-token precheck across a set of { id, path } outputs:
 * - exact dimensions (2048 / 1024 / 960)
 * - global SHA-256 deduplication
 * - 4-corner cast |R-B| & edge-crop anomaly -> autoSuspects[]
 */
export function batchPrecheck(items, opts = {}) {
  const expectedSize = opts.expectedSize ?? 2048;
  const mode = opts.mode || (expectedSize === 2048 ? 'bouquet-2k' : 'specimen');
  const existingHashes = opts.existingHashes instanceof Map ? new Map(opts.existingHashes) : new Map();

  const metricsList = inspectImagesBatch(
    items.map((it) => ({ path: it.path, mode })),
    opts,
  );

  const sha256 = {};
  const duplicates = [];
  const badDimensions = [];
  const autoSuspects = [];
  const details = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const m = metricsList[i];
    const hash = m?.ok ? sha256File(item.path) : null;
    const reasons = evaluateImageSuspects(m, { ...opts, expectedSize, mode });

    if (m?.ok && (m.width !== expectedSize || m.height !== expectedSize)) {
      badDimensions.push({ id: item.id, width: m.width, height: m.height, expectedSize });
    }
    if (hash) {
      if (existingHashes.has(hash) && existingHashes.get(hash) !== item.id) {
        const dupOf = existingHashes.get(hash);
        duplicates.push({ id: item.id, duplicateOf: dupOf, sha256: hash });
        reasons.push(`DUPLICATE_SHA256:${dupOf}`);
      } else {
        existingHashes.set(hash, item.id);
      }
      sha256[item.id] = hash;
    }

    if (reasons.length > 0) {
      autoSuspects.push({
        id: item.id,
        reasons,
        metrics: m?.ok
          ? {
              width: m.width,
              height: m.height,
              maxRbDelta: m.maxRbDelta,
              minCornerLum: m.minCornerLum,
              maxEdgeNonBgRatio: m.maxEdgeNonBgRatio,
            }
          : { error: m?.error || 'UNKNOWN' },
      });
    }

    details.push({
      id: item.id,
      path: item.path,
      ok: Boolean(m?.ok) && reasons.length === 0,
      sha256: hash,
      metrics: m,
      reasons,
    });
  }

  return {
    total: items.length,
    okCount: details.filter((d) => d.ok).length,
    sha256,
    duplicates,
    badDimensions,
    autoSuspects,
    details,
  };
}
