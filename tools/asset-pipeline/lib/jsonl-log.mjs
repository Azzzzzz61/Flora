import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sleepSync } from './orca.mjs';

export function withFsRetry(fn, retries = 4, delayMs = 800) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      return fn();
    } catch (err) {
      lastErr = err;
      if (i < retries - 1) sleepSync(delayMs);
    }
  }
  throw lastErr;
}

export function atomicWriteJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  const serialized = JSON.stringify(obj, null, 2) + '\n';
  withFsRetry(() => {
    fs.writeFileSync(tmp, serialized, 'utf8');
    // Verify valid JSON before atomic swap
    JSON.parse(fs.readFileSync(tmp, 'utf8'));
    fs.renameSync(tmp, filePath);
  });
}

export function appendJsonlEvent(logPath, event) {
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const record = {
    ts: event.ts || new Date().toISOString(),
    ...event,
  };
  const line = JSON.stringify(record) + '\n';
  withFsRetry(() => fs.appendFileSync(logPath, line, 'utf8'));
  return record;
}

export function readJsonlEvents(logPath) {
  if (!fs.existsSync(logPath)) return [];
  const raw = withFsRetry(() => fs.readFileSync(logPath, 'utf8'));
  const events = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    events.push(JSON.parse(trimmed));
  }
  return events;
}

/**
 * Recompute progress.json deterministically from a structured JSONL event log
 * (logs/run-2k.jsonl or logs/run-1k.jsonl).
 */
export function recomputeProgressFromLog(logPath, meta = {}) {
  const events = readJsonlEvents(logPath);
  const items = {};
  const waves = {};
  const quotaStats = {
    totalSubmitted: 0,
    initialSubmitted: 0,
    retrySubmitted: 0,
    retakeSubmitted: 0,
    quotaBlocked: 0,
    total2k: 0,
    non1kDetected: 0,
    byWave: {},
  };

  const ensureWaveStats = (waveKey) => {
    if (!waveKey) return null;
    if (!quotaStats.byWave[waveKey]) {
      quotaStats.byWave[waveKey] = {
        totalSubmitted: 0,
        initialSubmitted: 0,
        retrySubmitted: 0,
        retakeSubmitted: 0,
        quotaBlocked: 0,
      };
    }
    return quotaStats.byWave[waveKey];
  };

  for (const ev of events) {
    const type = ev.event || ev.type;
    const wave = ev.wave || null;
    const id = ev.id || null;

    if (type === 'wave_project' && wave) {
      waves[wave] = {
        ...(waves[wave] || {}),
        name: ev.projectName || waves[wave]?.name || wave,
        projectUrl: ev.projectUrl || waves[wave]?.projectUrl || null,
        updatedAt: ev.ts,
      };
      continue;
    }

    if (type === 'submit') {
      quotaStats.totalSubmitted += 1;
      const ws = ensureWaveStats(wave);
      if (ws) ws.totalSubmitted += 1;
      const kind = ev.submitKind || 'initial';
      if (kind === 'retake') {
        quotaStats.retakeSubmitted += 1;
        if (ws) ws.retakeSubmitted += 1;
      } else if (kind === 'retry') {
        quotaStats.retrySubmitted += 1;
        if (ws) ws.retrySubmitted += 1;
      } else {
        quotaStats.initialSubmitted += 1;
        if (ws) ws.initialSubmitted += 1;
      }
      if (ev.resolution === '2K') quotaStats.total2k += 1;
      if (id) {
        items[id] = {
          ...(items[id] || { id }),
          wave: wave || items[id]?.wave || null,
          submitCount: (items[id]?.submitCount || 0) + 1,
          updatedAt: ev.ts,
        };
      }
      continue;
    }

    if (type === 'quota_blocked') {
      quotaStats.quotaBlocked += 1;
      const ws = ensureWaveStats(wave);
      if (ws) ws.quotaBlocked += 1;
      if (id) {
        items[id] = {
          ...(items[id] || { id }),
          wave: wave || items[id]?.wave || null,
          status: 'quota_exceeded',
          error: ev.error || 'FLOW_QUOTA_EXCEEDED',
          updatedAt: ev.ts,
        };
      }
      continue;
    }

    if (type === 'non_1k_detected') {
      quotaStats.non1kDetected += 1;
    }

    if (type === 'item_done' && id) {
      const prev = items[id] || { id };
      items[id] = {
        ...prev,
        id,
        wave: wave || prev.wave || null,
        status: 'done',
        failCount: 0,
        width: ev.width ?? prev.width,
        height: ev.height ?? prev.height,
        bytes: ev.bytes ?? prev.bytes,
        sha256: ev.sha256 ?? prev.sha256,
        corners: ev.corners ?? prev.corners,
        suspects: ev.suspects || [],
        retakeCount: (prev.retakeCount || 0) + (ev.isRetake ? 1 : 0),
        updatedAt: ev.ts,
      };
      continue;
    }

    if (type === 'item_failed' && id) {
      const prev = items[id] || { id };
      items[id] = {
        ...prev,
        id,
        wave: wave || prev.wave || null,
        status: 'failed',
        failCount: (prev.failCount || 0) + 1,
        error: ev.error || 'UNKNOWN_ERROR',
        updatedAt: ev.ts,
      };
    }
  }

  const values = Object.values(items);
  return {
    version: 2,
    derivedFrom: path.basename(logPath),
    eventCount: events.length,
    ...meta,
    updatedAt: events.at(-1)?.ts || new Date().toISOString(),
    quotaStats,
    waves,
    summary: {
      totalTracked: values.length,
      done: values.filter((x) => x.status === 'done').length,
      failed: values.filter((x) => x.status === 'failed').length,
      quotaStopped: values.filter((x) => x.status === 'quota_exceeded').length,
      suspects: values.filter((x) => Array.isArray(x.suspects) && x.suspects.length > 0).length,
      retaken: values.filter((x) => (x.retakeCount || 0) > 0).length,
    },
    items,
  };
}

export function writeDerivedProgress(logPath, progressPath, meta = {}) {
  const progress = recomputeProgressFromLog(logPath, meta);
  atomicWriteJson(progressPath, progress);
  return progress;
}
