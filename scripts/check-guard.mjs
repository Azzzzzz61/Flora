#!/usr/bin/env node
/**
 * 芙洛拉 Flora 工程卫生与安全红线守卫脚本（npm run check:guard）
 * 检查项：
 * 1. 页面/组件不得直接 import miniprogram/mock/*（必须经由 services/*）
 * 2. 客户端代码不得硬编码大模型 API Key 或敏感密钥
 * 3. 个人主体默认合规检查提示
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const MINIPROGRAM_DIR = path.join(ROOT, 'miniprogram');

const SECRET_PATTERNS = [
  { name: 'OpenAI / DeepSeek 风格密钥 (sk-...)', regex: /['"`]sk-[A-Za-z0-9_-]{20,}['"`]/ },
  { name: '疑似大模型 Key 变量赋值', regex: /\b(?:OPENAI|DEEPSEEK|DASHSCOPE|ARK|DOUBAO|QWEN)_API_KEY\s*[:=]\s*['"`][^'"`\s]{8,}['"`]/i },
  { name: '疑似腾讯云 SecretKey / 微信 AppSecret', regex: /\b(?:TENCENT_SECRET_KEY|COS_SECRET_KEY|WECHAT_APP_SECRET)\s*[:=]\s*['"`][^'"`\s]{8,}['"`]/i },
];

const errors = [];

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(fullPath);
    } else if (/\.(ts|js|wxs|json|wxml|wxss)$/.test(entry.name)) {
      inspectFile(fullPath);
    }
  }
}

function inspectFile(filePath) {
  const rel = path.relative(ROOT, filePath).replace(/\\/g, '/');
  const content = fs.readFileSync(filePath, 'utf8');

  // 1. 禁止页面、组件和 custom-tab-bar 直接引用 mock/
  const isUiLayer =
    rel.startsWith('miniprogram/pages/') ||
    rel.startsWith('miniprogram/pkg-') ||
    rel.startsWith('miniprogram/components/') ||
    rel.startsWith('miniprogram/custom-tab-bar/');

  if (isUiLayer && /\bfrom\s+['"][^'"]*\/mock(?:\/|['"])|\brequire\(['"][^'"]*\/mock(?:\/|['"])/.test(content)) {
    errors.push(`[分层违规] ${rel} 直接引用了 mock/，UI 层只能调用 services/*`);
  }

  // 2. 禁止在客户端存放 API Key / 密钥
  for (const rule of SECRET_PATTERNS) {
    if (rule.regex.test(content)) {
      errors.push(`[安全红线] ${rel} 检测到 ${rule.name}，严禁将密钥打包进小程序前端`);
    }
  }
}

if (!fs.existsSync(MINIPROGRAM_DIR)) {
  console.error('未找到 miniprogram/ 目录');
  process.exit(1);
}

walk(MINIPROGRAM_DIR);

if (errors.length > 0) {
  console.error('✖ Flora 工程守卫检查未通过：');
  for (const err of errors) {
    console.error('  -', err);
  }
  process.exit(1);
}

console.log('✓ Flora 工程守卫检查通过（分层规范 + 零前端 API Key）');
