#!/usr/bin/env node
/**
 * 芙洛拉 Flora 微信小程序主包 / 分包体积检查脚本（npm run check:size）
 * 微信硬限制：主包 <= 2MB（本脚本设告警红线 1.85MB，硬红线 2.0MB），总包 <= 20MB
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const MP_DIR = path.join(ROOT, 'miniprogram');
const APP_JSON_PATH = path.join(MP_DIR, 'app.json');

const MAIN_HARD_LIMIT = 2 * 1024 * 1024;
const MAIN_WARN_LIMIT = 1.85 * 1024 * 1024;
const SUB_HARD_LIMIT = 2 * 1024 * 1024;
const TOTAL_HARD_LIMIT = 20 * 1024 * 1024;

function dirSize(dir) {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += dirSize(full);
    } else {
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

const totalBytes = dirSize(MP_DIR);
let subTotalBytes = 0;
const subReport = [];

for (const subRoot of subRoots) {
  const bytes = dirSize(path.join(MP_DIR, subRoot));
  subTotalBytes += bytes;
  subReport.push({ root: subRoot, bytes });
}

const mainBytes = totalBytes - subTotalBytes;
const mockAssetsBytes = dirSize(path.join(MP_DIR, 'assets', 'mock'));

console.log('Flora 小程序包体统计：');
console.log(`  主包合计: ${fmtKB(mainBytes)} / 2048.0 KB（其中本地 Mock 图片占 ${fmtKB(mockAssetsBytes)}，切 COS 后可释放）`);
for (const item of subReport) {
  console.log(`  分包 [${item.root}]: ${fmtKB(item.bytes)} / 2048.0 KB`);
}
console.log(`  总包合计: ${fmtKB(totalBytes)} / 20480.0 KB`);

if (mainBytes > MAIN_HARD_LIMIT) {
  console.error(`✖ 主包体积超限（${fmtKB(mainBytes)} > 2048.0 KB），请将静态图片迁至 COS 或拆分分包`);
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
if (mainBytes > MAIN_WARN_LIMIT) {
  console.warn(`⚠ 主包体积接近 2MB 上限（${fmtKB(mainBytes)}），建议尽快迁移 mock 图片至 COS`);
}

console.log('✓ 微信小程序主包、单分包（≤2MB）与总包体积检查通过');
