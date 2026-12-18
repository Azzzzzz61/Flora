import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getCatalogSpeciesById } from '../catalog.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const MEDIA_TOOLS = path.resolve(THIS_DIR, '..', 'media-tools.py');

function scrubText(text, config) {
  let value = String(text ?? '');
  const key = config?.imageApiKey;
  if (typeof key === 'string' && key.length > 0) {
    value = value.split(key).join('[REDACTED]');
  }
  value = value.replace(/key=[^&\s"']+/gi, 'key=[REDACTED]');
  return value;
}

export function runMediaTool(args, options = {}) {
  const proc = spawnSync('python3', [MEDIA_TOOLS, ...args], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    input: options.input,
  });
  let payload = null;
  if (proc.stdout) {
    try {
      payload = JSON.parse(proc.stdout.trim());
    } catch {
      payload = null;
    }
  }
  if (proc.status !== 0 || !payload || payload.ok === false) {
    const message =
      payload?.error ||
      (proc.stderr || '').trim().split('\n').slice(-3).join(' ') ||
      `media-tools ${args[0]} 执行失败`;
    throw new Error(scrubText(message, options.config));
  }
  return payload;
}

function ensureDir(filePath) {
  const dir = path.dirname(path.resolve(filePath));
  fs.mkdirSync(dir, { recursive: true });
}

function firstExisting(paths) {
  for (const item of paths || []) {
    if (item && fs.existsSync(item)) return item;
  }
  return null;
}

function mimeForPath(filePath) {
  const ext = path.extname(filePath || '').toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

function extFromMime(mime) {
  if (/png/i.test(mime || '')) return '.png';
  if (/webp/i.test(mime || '')) return '.webp';
  if (/gif/i.test(mime || '')) return '.gif';
  return '.jpg';
}

function detectImageExt(buffer) {
  if (!buffer || buffer.length < 12) return '.jpg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return '.png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return '.jpg';
  if (buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP') return '.webp';
  if (buffer.slice(0, 3).toString('ascii') === 'GIF') return '.gif';
  return '.jpg';
}

function decodeBase64MaybeDataUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let raw = value.trim();
  let mime = '';
  const dataUrlMatch = raw.match(/^data:([^;,]+)?;base64,(.*)$/s);
  if (dataUrlMatch) {
    mime = dataUrlMatch[1] || '';
    raw = dataUrlMatch[2];
  }
  raw = raw.replace(/\s+/g, '');
  try {
    return { buffer: Buffer.from(raw, 'base64'), mime };
  } catch {
    return null;
  }
}

async function fetchImageBytesFromUrl(url, config) {
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  } catch (error) {
    throw new Error(`下载生成图片失败：${scrubText(error?.message || error, config)}`);
  }
  if (!response.ok) throw new Error(`下载生成图片返回 HTTP ${response.status}`);
  const arrayBuffer = await response.arrayBuffer();
  return {
    buffer: Buffer.from(arrayBuffer),
    mime: response.headers.get('content-type') || '',
  };
}

async function extractGeneratedImage(json, config) {
  if (!json || typeof json !== 'object') return null;
  const tryValue = async (value) => {
    if (!value) return null;
    if (typeof value === 'string') {
      if (/^https?:\/\//i.test(value)) return fetchImageBytesFromUrl(value, config);
      return decodeBase64MaybeDataUrl(value);
    }
    if (typeof value === 'object') {
      if (typeof value.b64_json === 'string') return decodeBase64MaybeDataUrl(value.b64_json);
      if (typeof value.imageBase64 === 'string') return decodeBase64MaybeDataUrl(value.imageBase64);
      if (typeof value.base64 === 'string') return decodeBase64MaybeDataUrl(value.base64);
      if (typeof value.image === 'string') return tryValue(value.image);
      if (typeof value.url === 'string') return fetchImageBytesFromUrl(value.url, config);
      if (value.inlineData?.data) return decodeBase64MaybeDataUrl(value.inlineData.data);
      if (value.inline_data?.data) return decodeBase64MaybeDataUrl(value.inline_data.data);
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = await tryValue(item);
        if (found?.buffer?.length) return found;
      }
    }
    return null;
  };
  const candidates = [
    json.data,
    json.images,
    json.output,
    json.imageBase64,
    json.b64_json,
    json.image,
    json.base64,
    json.candidates?.[0]?.content?.parts,
  ];
  for (const candidate of candidates) {
    const found = await tryValue(candidate);
    if (found?.buffer?.length) return found;
  }
  return null;
}

function buildActionPrompt(action, context = {}) {
  const userPrompt = typeof context.userPrompt === 'string' ? context.userPrompt.trim() : '';
  const labels = (context.items || [])
    .map((item) => {
      const role = item?.role || item?.label || '花材';
      const name = item?.name || item?.label || '';
      return name ? `${role}: ${name}` : role;
    })
    .filter(Boolean)
    .join('；');
  if (action === 'generateCover') {
    return [
      'Flora Studio high-end floral editorial product photograph.',
      'Use the supplied reference image for the exact flower species, arrangement silhouette, wrapping and color palette.',
      'Square 1:1 composition, full bouquet uncropped and centered with generous natural breathing room.',
      'Neutral light gray-white seamless studio background #F6F6F8, soft diffused natural window light, true-to-life petals, crisp but gentle focus.',
      'No people, no hands, no text, no logo, no watermark, no props that distract from the flowers.',
      userPrompt
        ? `User custom instruction (highest priority, follow strictly while keeping all Flora studio requirements): ${userPrompt}`
        : '',
      context.prompt || '',
    ]
      .filter(Boolean)
      .join(' ');
  }
  if (action === 'generateSpecimen') {
    const sp = context.species || {};
    return [
      `Flora botanical specimen photograph of a single ${sp.name || context.speciesId || 'flower'} (${sp.latin || ''}).`,
      'Pure white #FFFFFF seamless background, 1:1 square, the entire bloom and stem centered with clean breathing margin.',
      'Soft even diffused studio light, natural tiny shadow, accurate species shape and color, no text, no label, no watermark, no vase.',
      userPrompt
        ? `User custom instruction (highest priority, follow strictly while keeping the pure white 960×960 specimen requirement): ${userPrompt}`
        : '',
      context.prompt || '',
    ]
      .filter(Boolean)
      .join(' ');
  }
  return [
    'Flora Studio exploded flat-lay bouquet ingredient board.',
    `Clean 4:3 landscape composition, pure white #FFFFFF seamless background, each ingredient separated with even spacing in a minimal borderless gallery: ${labels || context.prompt || 'all flowers and wrapping'}.`,
    'Top-down editorial product photography, true species and colors, no text, no labels, no watermark, no hands, no frame.',
    userPrompt
      ? `User custom instruction (highest priority, follow strictly while keeping the 4:3 pure white exploded layout): ${userPrompt}`
      : '',
    context.prompt || '',
  ]
    .filter(Boolean)
    .join(' ');
}

async function requestOpenAIImage({ config, prompt, referencePaths }) {
  const key = config.imageApiKey;
  if (!key) throw new Error('IMAGE_API_KEY 未配置');
  const base = (config.imageApiBase || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = config.imageModel || 'gpt-image-1';
  let editsUrl;
  let generationsUrl;
  if (base.endsWith('/images/edits')) {
    editsUrl = base;
    generationsUrl = base.replace(/\/images\/edits$/, '/images/generations');
  } else if (base.endsWith('/images/generations')) {
    generationsUrl = base;
    editsUrl = base.replace(/\/images\/generations$/, '/images/edits');
  } else {
    editsUrl = `${base}/images/edits`;
    generationsUrl = `${base}/images/generations`;
  }
  const headers = { Authorization: `Bearer ${key}` };
  let lastError = '';

  if (referencePaths.length > 0) {
    try {
      const form = new FormData();
      form.append('model', model);
      form.append('prompt', prompt);
      form.append('size', '1024x1024');
      form.append('n', '1');
      const ref = referencePaths[0];
      const buffer = fs.readFileSync(ref);
      form.append('image', new Blob([buffer], { type: mimeForPath(ref) }), path.basename(ref));
      const response = await fetch(editsUrl, {
        method: 'POST',
        headers,
        body: form,
        signal: AbortSignal.timeout(120000),
      });
      if (response.ok) {
        const json = await response.json();
        const found = await extractGeneratedImage(json, config);
        if (found) return found;
        lastError = 'OpenAI image edits 响应中没有图片数据';
      } else {
        const text = await response.text().catch(() => '');
        lastError = `OpenAI image edits HTTP ${response.status}: ${scrubText(text.slice(0, 240), config)}`;
        if (![400, 404, 405, 415, 422, 501].includes(response.status)) {
          throw new Error(lastError);
        }
      }
    } catch (error) {
      if (![400, 404, 405, 415, 422, 501].some((code) => String(error?.message || '').includes(String(code)))) {
        if (!String(error?.message || '').includes('OpenAI image edits')) throw error;
      }
      lastError = scrubText(error?.message || error, config);
    }
  }

  try {
    const response = await fetch(generationsUrl, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt,
        n: 1,
        size: '1024x1024',
      }),
      signal: AbortSignal.timeout(120000),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`OpenAI image generations HTTP ${response.status}: ${scrubText(text.slice(0, 240), config)}`);
    }
    const json = await response.json();
    const found = await extractGeneratedImage(json, config);
    if (!found) throw new Error('OpenAI image 响应中没有图片数据');
    return found;
  } catch (error) {
    const message = scrubText(error?.message || error, config);
    throw new Error(lastError ? `${message}；此前 edits 失败：${lastError}` : message);
  }
}

async function requestGeminiImage({ config, prompt, referencePaths }) {
  const key = config.imageApiKey;
  if (!key) throw new Error('IMAGE_API_KEY 未配置');
  const model = config.imageModel || 'gemini-2.0-flash-preview-image-generation';
  const base = (config.imageApiBase || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  let endpoint;
  if (base.includes(':generateContent')) endpoint = base;
  else if (/\/models\/[^/]+$/.test(base)) endpoint = `${base}:generateContent`;
  else endpoint = `${base}/models/${model}:generateContent`;
  const url = `${endpoint}${endpoint.includes('?') ? '&' : '?'}key=${encodeURIComponent(key)}`;
  const parts = [];
  for (const ref of referencePaths.slice(0, 2)) {
    const buffer = fs.readFileSync(ref);
    parts.push({
      inline_data: {
        mime_type: mimeForPath(ref),
        data: buffer.toString('base64'),
      },
    });
  }
  parts.push({ text: prompt });
  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      responseModalities: ['IMAGE'],
      candidateCount: 1,
    },
  };
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120000),
    });
  } catch (error) {
    throw new Error(`Gemini image 请求失败：${scrubText(error?.message || error, config)}`);
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Gemini image HTTP ${response.status}: ${scrubText(text.slice(0, 240), config)}`);
  }
  const json = await response.json();
  const found = await extractGeneratedImage(json, config);
  if (!found) throw new Error('Gemini image 响应中没有图片数据');
  return found;
}

async function requestCustomHttpImage({ config, prompt, referencePaths, action }) {
  const endpoint = config.imageApiBase;
  if (!endpoint) throw new Error('custom-http 模式需要配置 IMAGE_API_BASE');
  const key = config.imageApiKey;
  const refs = referencePaths.slice(0, 3).map((ref) => {
    const buffer = fs.readFileSync(ref);
    const mime = mimeForPath(ref);
    return {
      name: path.basename(ref),
      mimeType: mime,
      dataBase64: buffer.toString('base64'),
      dataUrl: `data:${mime};base64,${buffer.toString('base64')}`,
    };
  });
  const body = {
    model: config.imageModel || 'flora-custom-image',
    prompt,
    action,
    size: action === 'generateAiExploded' ? '1200x900' : '1024x1024',
    referenceImages: refs,
    referenceImage: refs[0]?.dataUrl || null,
    referenceImageBase64: refs[0]?.dataBase64 || null,
    referenceMimeType: refs[0]?.mimeType || null,
  };
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120000),
    });
  } catch (error) {
    throw new Error(`custom-http 生图请求失败：${scrubText(error?.message || error, config)}`);
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`custom-http 生图 HTTP ${response.status}: ${scrubText(text.slice(0, 240), config)}`);
  }
  const contentType = response.headers.get('content-type') || '';
  if (contentType.startsWith('image/')) {
    const arrayBuffer = await response.arrayBuffer();
    return { buffer: Buffer.from(arrayBuffer), mime: contentType };
  }
  const json = await response.json();
  const found = await extractGeneratedImage(json, config);
  if (!found) throw new Error('custom-http 响应中没有可识别的图片字段');
  return found;
}

async function requestLiveImage({ config, prompt, referencePaths, action }) {
  if (config.imageProvider === 'openai-image') {
    return requestOpenAIImage({ config, prompt, referencePaths });
  }
  if (config.imageProvider === 'gemini-image') {
    return requestGeminiImage({ config, prompt, referencePaths });
  }
  if (config.imageProvider === 'custom-http') {
    return requestCustomHttpImage({ config, prompt, referencePaths, action });
  }
  throw new Error(`不支持的 IMAGE_PROVIDER：${config.imageProvider}`);
}

function tempDir(prefix = 'flora-image-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function normalizeGeneratedToCover({ config, generated, outMainPath, outThumbPath }) {
  const dir = tempDir();
  try {
    const rawPath = path.join(dir, `generated${detectImageExt(generated.buffer)}`);
    fs.writeFileSync(rawPath, generated.buffer);
    return runMediaTool(
      ['normalize-cover', '--input', rawPath, '--out-main', outMainPath, '--out-thumb', outThumbPath],
      { config },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function normalizeGeneratedToSpecimen({ config, generated, outPath }) {
  const dir = tempDir();
  try {
    const rawPath = path.join(dir, `generated${detectImageExt(generated.buffer)}`);
    fs.writeFileSync(rawPath, generated.buffer);
    return runMediaTool(['normalize-specimen', '--input', rawPath, '--out', outPath], { config });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function normalizeGeneratedToExploded({ config, generated, outPath }) {
  const dir = tempDir();
  try {
    const rawPath = path.join(dir, `generated${detectImageExt(generated.buffer)}`);
    fs.writeFileSync(rawPath, generated.buffer);
    return runMediaTool(['normalize-exploded', '--input', rawPath, '--out', outPath], { config });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function providerMeta({ config, live, action, liveProvider }) {
  if (live) {
    return {
      provider: liveProvider || config.imageProvider,
      model: config.imageModel || '',
      mode: 'live',
      usedGenerativeModel: true,
    };
  }
  return {
    provider: 'demo',
    model: 'flora-pillow-demo',
    mode: 'demo',
    usedGenerativeModel: false,
  };
}

function canUseLive(config, forceDemo) {
  return !forceDemo && config.imageProvider !== 'demo' && Boolean(config.imageApiKey);
}

/**
 * 生成标准化影棚主图（1200x1200）与缩略图（600x600）
 */
export async function generateCover(options = {}) {
  const config = options.config || {};
  const outMainPath = options.outMainPath || options.outMain || options.mainPath || options.path || options.outPath;
  const outThumbPath =
    options.outThumbPath ||
    options.outThumb ||
    options.thumbPath ||
    (outMainPath ? outMainPath.replace(/\.jpg$/i, '-600.jpg') : null);
  if (!outMainPath || !outThumbPath) throw new Error('generateCover 需要 outMainPath 与 outThumbPath');
  ensureDir(outMainPath);
  ensureDir(outThumbPath);
  const referencePaths = (options.referencePaths || [options.referencePath]).filter(
    (p) => p && fs.existsSync(p),
  );
  const referencePath = firstExisting([options.referencePath, ...(options.referencePaths || [])]);
  const live = canUseLive(config, options.forceDemo);
  let normalized;
  let meta;
  if (live) {
    const prompt = buildActionPrompt('generateCover', options);
    const generated = await requestLiveImage({
      config,
      prompt,
      referencePaths,
      action: 'generateCover',
    });
    normalized = normalizeGeneratedToCover({ config, generated, outMainPath, outThumbPath });
    meta = providerMeta({ config, live: true, action: 'generateCover', liveProvider: config.imageProvider });
  } else {
    if (!referencePath) throw new Error('generateCover 缺少可读取的参考图');
    normalized = runMediaTool(
      ['normalize-cover', '--input', referencePath, '--out-main', outMainPath, '--out-thumb', outThumbPath],
      { config },
    );
    meta = providerMeta({ config, live: false, action: 'generateCover' });
  }
  const main = normalized.outMain || normalized.outputs?.main;
  const thumb = normalized.outThumb || normalized.outputs?.thumb;
  return {
    ok: true,
    action: 'generateCover',
    ...meta,
    outMainPath,
    outThumbPath,
    mainPath: outMainPath,
    thumbPath: outThumbPath,
    path: outMainPath,
    main,
    thumb,
    normalized,
  };
}

/**
 * 生成 960x960 纯白底单花标本图（Demo 新花材使用 Pillow 植物标本渲染）
 */
export async function generateSpecimen(options = {}) {
  const config = options.config || {};
  const outPath = options.outPath || options.path || options.out;
  if (!outPath) throw new Error('generateSpecimen 需要 outPath');
  ensureDir(outPath);
  const speciesId = options.speciesId || options.species?.id || '';
  const species = options.species || (speciesId ? getCatalogSpeciesById(speciesId) : null) || {
    id: speciesId || 'species',
    name: options.name || speciesId || '花材',
    latin: options.latin || '',
    orb: options.palette || options.orb || ['#E7B8A8', '#F6E6E0', '#7FA883'],
  };
  const catalogSpecies = speciesId ? getCatalogSpeciesById(speciesId) : null;
  const referencePath = firstExisting([
    options.referencePath,
    ...(options.referencePaths || []),
    catalogSpecies?.imageExists ? catalogSpecies.imagePath : null,
  ]);
  const live = canUseLive(config, options.forceDemo);
  let meta;
  let normalized;
  if (live) {
    const prompt = buildActionPrompt('generateSpecimen', { ...options, species, speciesId });
    const generated = await requestLiveImage({
      config,
      prompt,
      referencePaths: referencePath ? [referencePath] : [],
      action: 'generateSpecimen',
    });
    normalized = normalizeGeneratedToSpecimen({ config, generated, outPath });
    meta = providerMeta({ config, live: true, action: 'generateSpecimen', liveProvider: config.imageProvider });
  } else if (catalogSpecies && !options.isNewSpecies && referencePath) {
    normalized = runMediaTool(['normalize-specimen', '--input', referencePath, '--out', outPath], { config });
    meta = providerMeta({ config, live: false, action: 'generateSpecimen' });
  } else {
    const dir = tempDir('flora-specimen-');
    try {
      const specFile = path.join(dir, 'spec.json');
      const palette = Array.isArray(species.orb)
        ? species.orb
        : options.palette || options.orb || ['#E7B8A8', '#F6E6E0', '#7FA883'];
      fs.writeFileSync(
        specFile,
        JSON.stringify(
          {
            id: species.id || speciesId || 'specimen',
            name: species.name || options.name || speciesId || '花材',
            latin: species.latin || options.latin || '',
            palette,
            orb: palette,
            style: options.style || '',
          },
          null,
          2,
        ),
      );
      normalized = runMediaTool(['render-specimen', '--spec-json', specFile, '--out', outPath], { config });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    meta = providerMeta({ config, live: false, action: 'generateSpecimen' });
  }
  const output = normalized.output || normalized;
  return {
    ok: true,
    action: 'generateSpecimen',
    ...meta,
    speciesId: speciesId || species.id,
    path: outPath,
    specimenPath: outPath,
    output,
    width: 960,
    height: 960,
    bytes: output.bytes,
    sha256: output.sha256,
    normalized,
  };
}

function writeSpecFile(specItems) {
  const dir = tempDir('flora-exploded-');
  const file = path.join(dir, 'spec.json');
  const items = Array.isArray(specItems) ? specItems : specItems?.items || [];
  fs.writeFileSync(file, JSON.stringify({ items }, null, 2));
  return { dir, file };
}

/**
 * 生成 1200x900 4:3 拆解图：
 * - live 模式调用图像模型并标准化；
 * - demo 模式使用 Pillow 确定性 4 列画廊拼版（explodedMode='ai' 记录）。
 */
export async function generateAiExploded(options = {}) {
  const config = options.config || {};
  const outPath = options.outPath || options.path || options.out;
  if (!outPath) throw new Error('generateAiExploded 需要 outPath');
  ensureDir(outPath);
  const specItems = options.specItems || options.items || options.slots || [];
  const referencePaths = (options.referencePaths || [options.referencePath]).filter(
    (p) => p && fs.existsSync(p),
  );
  const live = canUseLive(config, options.forceDemo);
  let meta;
  let normalized;
  if (live) {
    const prompt = buildActionPrompt('generateAiExploded', { ...options, items: specItems });
    const generated = await requestLiveImage({
      config,
      prompt,
      referencePaths,
      action: 'generateAiExploded',
    });
    normalized = normalizeGeneratedToExploded({ config, generated, outPath });
    meta = providerMeta({ config, live: true, action: 'generateAiExploded', liveProvider: config.imageProvider });
  } else {
    let specFile = options.specJsonPath;
    let cleanupDir = null;
    if (!specFile) {
      const created = writeSpecFile(specItems);
      specFile = created.file;
      cleanupDir = created.dir;
    }
    try {
      const layout = '4col';
      normalized = runMediaTool(
        [
          'compose-exploded',
          '--spec-json',
          specFile,
          '--out',
          outPath,
          '--layout',
          layout,
          '--variant',
          'ai',
        ],
        { config },
      );
    } finally {
      if (cleanupDir) fs.rmSync(cleanupDir, { recursive: true, force: true });
    }
    meta = providerMeta({ config, live: false, action: 'generateAiExploded' });
  }
  const output = normalized.output || normalized;
  return {
    ok: true,
    action: 'generateAiExploded',
    ...meta,
    explodedMode: 'ai',
    path: outPath,
    output,
    width: 1200,
    height: 900,
    bytes: output.bytes,
    sha256: output.sha256,
    normalized,
  };
}

export function createImageProvider(config = {}) {
  return {
    generateCover: (options = {}) => generateCover({ ...options, config }),
    generateSpecimen: (options = {}) => generateSpecimen({ ...options, config }),
    generateAiExploded: (options = {}) => generateAiExploded({ ...options, config }),
  };
}

export const imageProvider = { generateCover, generateSpecimen, generateAiExploded, runMediaTool };
export const generateExploded = generateAiExploded;
