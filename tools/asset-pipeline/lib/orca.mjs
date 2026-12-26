import { execFileSync } from 'node:child_process';
import { resolveOrcaCli } from './paths.mjs';

const TRANSIENT_PATTERNS = [
  'input method',
  'keyboard focus',
  'browser_user_composing',
  'browser_focus_guard_unavailable',
  'runtime_unavailable',
  'EAGAIN',
  'ETIMEDOUT',
];

export function sleepSync(ms) {
  if (!ms || ms <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function isTransientOrcaError(message) {
  const text = String(message || '');
  return TRANSIENT_PATTERNS.some((pattern) => text.includes(pattern));
}

export function createOrcaClient({
  command = resolveOrcaCli(),
  timeoutMs = 30000,
  maxRetries = 4,
  retryDelayMs = 2000,
  maxBuffer = 20 * 1024 * 1024,
  logger = null,
  execImpl = null,
  sleepImpl = sleepSync,
} = {}) {
  const runner = execImpl || ((cmd, args, opts) => execFileSync(cmd, args, opts));

  function run(args, overrides = {}) {
    const tries = overrides.maxRetries ?? maxRetries;
    const timeout = overrides.timeoutMs ?? timeoutMs;
    const delay = overrides.retryDelayMs ?? retryDelayMs;

    for (let attempt = 0; attempt <= tries; attempt++) {
      try {
        const raw = runner(command, args, {
          encoding: 'utf8',
          timeout,
          maxBuffer,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const text = String(raw || '').trim();
        if (!text) return { ok: true, result: null };
        try {
          return JSON.parse(text);
        } catch {
          return { ok: true, result: text };
        }
      } catch (err) {
        const detail = String(err?.stdout || err?.stderr || err?.message || err).trim().slice(0, 500);
        if (isTransientOrcaError(detail) && attempt < tries) {
          if (logger) logger(`[ORCA_TRANSIENT_RETRY] ${args[0]} attempt ${attempt + 1}/${tries}: ${detail}`);
          sleepImpl(delay);
          continue;
        }
        const wrapped = new Error(`orca ${args[0]} failed: ${detail}`);
        wrapped.cause = err;
        wrapped.transient = isTransientOrcaError(detail);
        throw wrapped;
      }
    }
  }

  function evalPage(page, expression, overrides = {}) {
    if (!page) throw new Error('ORCA_PAGE_REQUIRED');
    const res = run(['eval', '--page', page, '--expression', expression, '--json'], overrides);
    if (res && res.ok === false) {
      throw new Error(`orca eval failed: ${JSON.stringify(res.error || res)}`);
    }
    const val = res?.result?.result !== undefined ? res.result.result : res?.result;
    if (typeof val === 'string') {
      try {
        return JSON.parse(val);
      } catch {
        return val;
      }
    }
    return val;
  }

  function goto(page, url, overrides = {}) {
    return run(['goto', '--page', page, '--url', url, '--json'], overrides);
  }

  function click(page, selector, overrides = {}) {
    return run(['click', '--page', page, '--selector', selector, '--json'], overrides);
  }

  function fill(page, selector, value, overrides = {}) {
    return run(['fill', '--page', page, '--selector', selector, '--value', value, '--json'], overrides);
  }

  function insertText(page, text, overrides = {}) {
    try {
      return run(['inserttext', '--page', page, '--input', text, '--json'], overrides);
    } catch {
      return run(['inserttext', '--page', page, '--text', text, '--json'], overrides);
    }
  }

  function keypress(page, key, overrides = {}) {
    return run(['keypress', '--page', page, '--key', key, '--json'], overrides);
  }

  function typeText(page, text, overrides = {}) {
    return run(['type', '--page', page, '--input', text, '--json'], overrides);
  }

  function upload(page, selector, files, overrides = {}) {
    const joined = Array.isArray(files) ? files.join(',') : String(files);
    return run(['upload', '--page', page, '--selector', selector, '--files', joined, '--json'], overrides);
  }

  function mouseMove(page, x, y, overrides = {}) {
    return run(['mouse', 'move', '--page', page, '--x', String(x), '--y', String(y), '--json'], overrides);
  }

  function setViewport(page, width, height, scale = 2, overrides = {}) {
    return run(
      ['viewport', '--page', page, '--width', String(width), '--height', String(height), '--scale', String(scale), '--json'],
      overrides,
    );
  }

  return {
    command,
    run,
    evalPage,
    goto,
    click,
    fill,
    insertText,
    keypress,
    typeText,
    upload,
    mouseMove,
    setViewport,
  };
}
