#!/usr/bin/env node
/**
 * 芙洛拉 Flora 微信小程序主包 / 分包体积与零本地 .webp 检查脚本（npm run check:size）
 * 微信硬限制：主包 <= 2MB（Flora 交付要求严格小于 1800 KiB），单分包 <= 2MB，总包 <= 20MB，本地 0 .webp
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const MP_DIR = path.join(ROOT, 'miniprogram');
const APP_JSON_PATH = path.join(MP_DIR, 'app.json');

const MAIN_HARD_LIMIT = 1800 * 1024;
const SUB_HARD_LIMIT = 2 * 1024 * 1024;
const TOTAL_HARD_LIMIT = 20 * 1024 * 1024;

function walkStats(dir, webpFiles) {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += walkStats(full, webpFiles);
    } else {
      if (/\.webp$/i.test(entry.name)) {
        webpFiles.push(path.relative(ROOT, full));
      }
      total += fs.statSync(full).size;
    }
  }
  return total;
}

function fmtKB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

const appJson = JSON.parse(fs.readFileSync(APP_JSON_PATH, 'utf8'));
const subRoots = (appJson.subpackages || appJson.subPackages || []).map((s) => s.root.replace(/\/$/, ''));

const webpFiles = [];
const totalBytes = walkStats(MP_DIR, webpFiles);
let subTotalBytes = 0;
const subReport = [];

for (const subRoot of subRoots) {
  const bytes = walkStats(path.join(MP_DIR, subRoot), []);
  subTotalBytes += bytes;
  subReport.push({ root: subRoot, bytes });
}

const mainBytes = totalBytes - subTotalBytes;
const mockAssetsBytes = walkStats(path.join(MP_DIR, 'assets', 'mock'), []);

console.log('Flora 小程序包体统计：');
console.log(`  主包合计: ${fmtKB(mainBytes)}（${mainBytes} 字节） / <1800 KiB（其中本地 Mock 图片占 ${fmtKB(mockAssetsBytes)}，切 CloudBase 后可释放）`);
for (const item of subReport) {
  console.log(`  分包 [${item.root}]: ${fmtKB(item.bytes)} / 2048.0 KB`);
}
console.log(`  总包合计: ${fmtKB(totalBytes)} / 20480.0 KB`);
console.log(`  本地 .webp 数量: ${webpFiles.length}`);

if (webpFiles.length > 0) {
  console.error(`✖ 检测到禁止打包的本地 .webp 文件：${webpFiles.join(', ')}`);
  process.exit(1);
}
if (mainBytes >= MAIN_HARD_LIMIT) {
  console.error(`✖ 主包体积超限（${fmtKB(mainBytes)} ≥ 1800 KiB），请优化本地资产或拆分分包`);
  process.exit(1);
}
for (const item of subReport) {
  if (item.bytes > SUB_HARD_LIMIT) {
    console.error(`✖ 分包 [${item.root}] 体积超限（${fmtKB(item.bytes)} > 2048.0 KB），请压缩静态资源或拆分分包`);
    process.exit(1);
  }
}
if (totalBytes > TOTAL_HARD_LIMIT) {
  console.error(`✖ 总包体积超限（${fmtKB(totalBytes)} > 20480.0 KB）`);
  process.exit(1);
}
console.log('✓ 微信小程序主包、单分包（≤2MB）、总包体积与本地零 .webp 检查通过');
