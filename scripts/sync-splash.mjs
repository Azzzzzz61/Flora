#!/usr/bin/env node
/**
 * 芙洛拉 Flora 四季开屏主花透明 PNG8 资产校验与同步脚本
 *
 * 说明：
 *   微信小程序本地代码包硬编码后缀白名单不包含 .webp（真机预览与发版会被静默丢弃），
 *   因此开屏 4 朵主花统一由 Flora-Assets/media/splash-seasons/cutout-1024/ 无损透明源图
 *   生成 384×384 8-bit 索引透明 PNG（pngquant --quality=70-95 --speed 1 --strip），
 *   写入 miniprogram/assets/brand/splash/*.png。
 *
 * 用法：
 *   node scripts/sync-splash.mjs --check [--source <cutout-1024-dir>]
 *   node scripts/sync-splash.mjs --sync  [--source <cutout-1024-dir>]
 *
 * 源目录定位优先级（严禁硬编码本机用户名路径）：
 *   1. --source <dir>
 *   2. 环境变量 FLORA_SPLASH_SOURCE
 *   3. 环境变量 FLORA_MEDIA_ROOT + /splash-seasons/cutout-1024（与 tools/asset-pipeline/lib/paths.mjs 统一）
 *   4. 环境变量 FLORA_MEDIA_DIR + /splash-seasons/cutout-1024（兼容历史变量）
 *   5. 相对仓库上级兄弟目录 ../Flora-Assets/media/splash-seasons/cutout-1024
 *   6. os.homedir() + /Projects/Flora-Assets/media/splash-seasons/cutout-1024
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');
const TARGET_DIR = path.join(REPO_ROOT, 'miniprogram', 'assets', 'brand', 'splash');

const TARGET_SIZE = 384;
const MAX_TOTAL_BYTES = 204800; // 200 KiB
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const SPLASH_FILES = [
  'spring-peony.png',
  'summer-hydrangea.png',
  'autumn-austin-rose.png',
  'winter-anemone.png',
];

function parseArgs(argv) {
  let checkOnly = false;
  let sourceArg = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') {
      checkOnly = true;
    } else if (arg === '--sync') {
      checkOnly = false;
    } else if (arg === '--source') {
      sourceArg = argv[i + 1] || '';
      i += 1;
    } else if (arg.startsWith('--source=')) {
      sourceArg = arg.slice('--source='.length);
    } else if (arg === '-h' || arg === '--help') {
      console.log('用法: node scripts/sync-splash.mjs [--check|--sync] [--source <Flora-Assets/media/splash-seasons/cutout-1024>]');
      process.exit(0);
    } else {
      console.error(`未知参数: ${arg}`);
      process.exit(2);
    }
  }
  return { checkOnly, sourceArg };
}

function resolveSourceDir(sourceArg) {
  const candidates = [
    sourceArg ? path.resolve(sourceArg) : '',
    process.env.FLORA_SPLASH_SOURCE ? path.resolve(process.env.FLORA_SPLASH_SOURCE) : '',
    process.env.FLORA_MEDIA_ROOT
      ? path.resolve(process.env.FLORA_MEDIA_ROOT, 'splash-seasons', 'cutout-1024')
      : '',
    process.env.FLORA_MEDIA_DIR
      ? path.resolve(process.env.FLORA_MEDIA_DIR, 'splash-seasons', 'cutout-1024')
      : '',
    path.resolve(REPO_ROOT, '..', 'Flora-Assets', 'media', 'splash-seasons', 'cutout-1024'),
    path.join(os.homedir(), 'Projects', 'Flora-Assets', 'media', 'splash-seasons', 'cutout-1024'),
  ].filter(Boolean);

  for (const dir of candidates) {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      return dir;
    }
  }
  return '';
}

function inspectPng(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 29 || !buf.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error(`非合法 PNG 文件：${filePath}`);
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth = buf[24];
  const colorType = buf[25];
  const hasTrns = buf.includes(Buffer.from('tRNS', 'ascii'));
  return {
    bytes: buf.length,
    width,
    height,
    bitDepth,
    colorType,
    hasTrns,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

function renderIndexedPng(srcPath, outPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-splash-'));
  const resizedPath = path.join(tmpDir, 'resized.png');
  try {
    const py = spawnSync(
      'python3',
      [
        '-c',
        'import sys; from PIL import Image; im = Image.open(sys.argv[1]).convert("RGBA"); im = im.resize((int(sys.argv[3]), int(sys.argv[3])), Image.Resampling.LANCZOS) if im.size != (int(sys.argv[3]), int(sys.argv[3])) else im; im.save(sys.argv[2], format="PNG")',
        srcPath,
        resizedPath,
        String(TARGET_SIZE),
      ],
      { encoding: 'utf8' },
    );
    if (py.status !== 0) {
      throw new Error(`Pillow 缩放失败：${(py.stderr || py.stdout || '').trim()}`);
    }
    const pq = spawnSync(
      'pngquant',
      ['--quality=70-95', '--speed', '1', '--strip', '--force', '--output', outPath, resizedPath],
      { encoding: 'utf8' },
    );
    if (pq.status !== 0) {
      throw new Error(`pngquant 量化失败：${(pq.stderr || pq.stdout || '').trim()}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function main() {
  const { checkOnly, sourceArg } = parseArgs(process.argv.slice(2));
  const sourceDir = resolveSourceDir(sourceArg);
  if (!sourceDir) {
    console.error('✖ 未找到四季开屏源目录，请通过 --source 或环境变量 FLORA_SPLASH_SOURCE / FLORA_MEDIA_ROOT / FLORA_MEDIA_DIR 指定 cutout-1024 目录');
    process.exit(1);
  }
  if (!checkOnly) {
    fs.mkdirSync(TARGET_DIR, { recursive: true });
  }

  let errorCount = 0;
  let syncedCount = 0;
  let totalTargetBytes = 0;

  console.log(`Flora 四季开屏 PNG8 资产${checkOnly ? '校验 (--check)' : '同步 (--sync)'}：`);
  console.log(`  源目录: ${sourceDir}`);
  console.log(`  目标目录: ${TARGET_DIR}`);

  // 禁止目标目录残留任何 .webp 文件
  if (fs.existsSync(TARGET_DIR)) {
    const strayWebp = fs.readdirSync(TARGET_DIR).filter((name) => /\.webp$/i.test(name));
    if (strayWebp.length > 0) {
      console.error(`  ✖ 目标目录存在禁止的 .webp 残留：${strayWebp.join(', ')}`);
      errorCount += strayWebp.length;
    }
  }

  const tmpVerifyDir = checkOnly ? fs.mkdtempSync(path.join(os.tmpdir(), 'flora-splash-check-')) : '';
  try {
    for (const name of SPLASH_FILES) {
      const srcPath = path.join(sourceDir, name);
      const dstPath = path.join(TARGET_DIR, name);
      if (!fs.existsSync(srcPath)) {
        console.error(`  ✖ [缺失源文件] ${name}`);
        errorCount += 1;
        continue;
      }
      const srcInfo = inspectPng(srcPath);

      if (checkOnly) {
        if (!fs.existsSync(dstPath)) {
          console.error(`  ✖ [缺失目标文件] ${name}`);
          errorCount += 1;
          continue;
        }
        const dstInfo = inspectPng(dstPath);
        totalTargetBytes += dstInfo.bytes;
        if (dstInfo.width !== TARGET_SIZE || dstInfo.height !== TARGET_SIZE || dstInfo.colorType !== 3 || !dstInfo.hasTrns) {
          console.error(
            `  ✖ [格式不合规] ${name} (${dstInfo.width}x${dstInfo.height}, colorType=${dstInfo.colorType}, tRNS=${dstInfo.hasTrns})`,
          );
          errorCount += 1;
          continue;
        }
        // 与源目录同规格重生成做确定性 SHA-256 一致性比对（若源本身已是 384 PNG8 则直接比对源文件）
        let expectedSha256 = srcInfo.sha256;
        if (srcInfo.width !== TARGET_SIZE || srcInfo.colorType !== 3) {
          const expectedOut = path.join(tmpVerifyDir, name);
          renderIndexedPng(srcPath, expectedOut);
          expectedSha256 = inspectPng(expectedOut).sha256;
        }
        if (dstInfo.sha256 !== expectedSha256) {
          console.error(`  ✖ [SHA-256 不一致] ${name}`);
          console.error(`      expected: ${expectedSha256}`);
          console.error(`      actual:   ${dstInfo.sha256}`);
          errorCount += 1;
          continue;
        }
        console.log(
          `  ✓ ${name} (${dstInfo.width}×${dstInfo.height} PNG8+tRNS, ${dstInfo.bytes} B, sha256=${dstInfo.sha256.slice(0, 12)}…)`,
        );
      } else {
        const tmpOut = path.join(TARGET_DIR, `.${name}.tmp`);
        renderIndexedPng(srcPath, tmpOut);
        const nextInfo = inspectPng(tmpOut);
        const curSha = fs.existsSync(dstPath) ? inspectPng(dstPath).sha256 : '';
        if (curSha === nextInfo.sha256) {
          fs.unlinkSync(tmpOut);
          console.log(`  ✓ 已最新 ${name} (${nextInfo.bytes} B, sha256=${nextInfo.sha256.slice(0, 12)}…)`);
        } else {
          fs.renameSync(tmpOut, dstPath);
          syncedCount += 1;
          console.log(`  ↻ 已同步 ${name} (${nextInfo.bytes} B, sha256=${nextInfo.sha256.slice(0, 12)}…)`);
        }
        totalTargetBytes += nextInfo.bytes;
      }
    }
  } finally {
    if (tmpVerifyDir) fs.rmSync(tmpVerifyDir, { recursive: true, force: true });
  }

  if (totalTargetBytes > MAX_TOTAL_BYTES) {
    console.error(`  ✖ 4 张开屏 PNG8 合计 ${totalTargetBytes} B 超过预算上限 ${MAX_TOTAL_BYTES} B (200 KiB)`);
    errorCount += 1;
  }

  if (errorCount > 0) {
    console.error(`✖ 四季开屏 PNG8 资产校验失败（${errorCount} 项异常）`);
    process.exit(1);
  }
  console.log(
    checkOnly
      ? `✓ 4/4 四季开屏 384×384 透明 PNG8 校验通过（合计 ${totalTargetBytes} B / ${(totalTargetBytes / 1024).toFixed(1)} KiB，SHA-256 100% 一致）`
      : `✓ 四季开屏 PNG8 同步完成（更新 ${syncedCount} 项，合计 ${totalTargetBytes} B / ${(totalTargetBytes / 1024).toFixed(1)} KiB）`,
  );
}

main();
