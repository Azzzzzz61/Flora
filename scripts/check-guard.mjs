#!/usr/bin/env node
/**
 * 芙洛拉 Flora 工程卫生与安全红线守卫脚本（npm run check:guard）
 * 检查项：
 * 1. 页面/组件不得直接 import miniprogram/mock/*（必须经由 services/*）
 * 2. 客户端代码不得硬编码大模型 API Key 或敏感密钥
 * 3. 手机号授权关闭时，禁止在模板和脚本中保留手机号授权接口
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = process.cwd();
const MINIPROGRAM_DIR = path.join(ROOT, 'miniprogram');
const WORKBENCH_DIR = path.join(ROOT, 'workbench');
const WORKBENCH_SKIP_DIRS = new Set(['node_modules', 'data', 'dist-packages']);
const WORKBENCH_SKIP_FILES = new Set(['.env.local', '.env.example']);
const WORKBENCH_SOURCE_EXT = /\.(mjs|cjs|js|ts|html|css|json|py)$/;

const SECRET_PATTERNS = [
  { name: 'OpenAI / DeepSeek 风格密钥 (sk-...)', regex: /['"`]sk-[A-Za-z0-9_-]{20,}['"`]/ },
  { name: '疑似大模型 Key 变量赋值', regex: /\b(?:OPENAI|DEEPSEEK|DASHSCOPE|ARK|DOUBAO|QWEN)_API_KEY\s*[:=]\s*['"`][^'"`\s]{8,}['"`]/i },
  { name: '疑似 VISION_API_KEY / IMAGE_API_KEY 变量赋值', regex: /\b(?:VISION_API_KEY|IMAGE_API_KEY)\s*[:=]\s*['"`][^'"`\s]{8,}['"`]/i },
  { name: '疑似腾讯云 SecretKey / 微信 AppSecret', regex: /\b(?:TENCENT_SECRET_KEY|COS_SECRET_KEY|WECHAT_APP_SECRET)\s*[:=]\s*['"`][^'"`\s]{8,}['"`]/i },
];

const errors = [];

// 仅在 FEATURES 明确开启时放行，忽略注释、接口类型和其他同名字段。
function isPhoneAuthEnabled() {
  const file = path.join(MINIPROGRAM_DIR, 'config/features.ts');
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (name.getText(source) !== 'FEATURES' || !initializer || !ts.isObjectLiteralExpression(initializer)) continue;
      const flag = initializer.properties.find(p => p.name?.getText(source) === 'ENABLE_PHONE_AUTH');
      return !!flag && ts.isPropertyAssignment(flag) && flag.initializer.kind === ts.SyntaxKind.TrueKeyword;
    }
  }
  return false;
}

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

  if (/\b(?:from|import|require)\s*(?:\(\s*)?['"`][^'"`]*asset-pipeline\b/.test(content)) {
    errors.push('[分层违规] ' + rel + ' 禁止依赖资产流水线');
  }
  if (isUiLayer && /\bfrom\s+['"][^'"]*\/mock(?:\/|['"])|\brequire\(['"][^'"]*\/mock(?:\/|['"])/.test(content)) {
    errors.push(`[分层违规] ${rel} 直接引用了 mock/，UI 层只能调用 services/*`);
  }

  // 2. 禁止在客户端存放 API Key / 密钥
  for (const rule of SECRET_PATTERNS) {
    if (rule.regex.test(content)) {
      errors.push(`[安全红线] ${rel} 检测到 ${rule.name}，严禁将密钥打包进小程序前端`);
    }
  }

  if (!phoneAuthEnabled && /\.(wxml|ts|js|wxs)$/.test(rel) && /getPhoneNumber/i.test(content)) {
    errors.push(`[个人主体] ${rel} 含 getPhoneNumber，ENABLE_PHONE_AUTH 关闭时请移除手机号授权入口及事件绑定`);
  }
}

// workbench/ 源码密钥硬编码扫描：仅跳过依赖、运行数据、导出包与环境示例文件（测试源码同样纳入扫描）。
function walkWorkbench(dir) {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (WORKBENCH_SKIP_DIRS.has(entry.name)) continue;
      walkWorkbench(fullPath);
    } else if (WORKBENCH_SKIP_FILES.has(entry.name)) {
      continue;
    } else if (WORKBENCH_SOURCE_EXT.test(entry.name)) {
      inspectWorkbenchFile(fullPath);
    }
  }
}

function inspectWorkbenchFile(filePath) {
  const rel = path.relative(ROOT, filePath).replace(/\\/g, '/');
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rule of SECRET_PATTERNS) {
    if (rule.regex.test(content)) {
      errors.push(`[安全红线] ${rel} 检测到 ${rule.name}，严禁在源码中硬编码密钥`);
    }
  }
}

// 资产链工具独立扫描。data/、模板、脚本或隐藏文件都不得借目录名豁免。
function walkPipeline(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    const rel = path.relative(ROOT, file);
    if (entry.isSymbolicLink() || /^\.env(?:\.|$)/.test(entry.name)) {
      errors.push('[流水线] 禁止符号链接或环境文件 ' + rel);
    } else if (entry.isDirectory()) {
      walkPipeline(file);
    } else if (entry.isFile()) {
      inspectWorkbenchFile(file);
      const content = fs.readFileSync(file, 'utf8').replace(/\\/g, '/');
      if (/\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Za-z]:\/+Users\/|orca_session_id:/i.test(content)) {
        errors.push('[流水线] ' + rel + ' 含本机绝对路径或会话标识');
      }
      if (/\bsk-[A-Za-z0-9_-]{16,}|(?:api[_-]?key|secret[_-]?key|appsecret|access[_-]?token|authorization|cookie)["']?\s*[:=]\s*["'][^"'\n]{8,}/i.test(content)) {
        errors.push('[流水线] ' + rel + ' 疑似硬编码凭证');
      }
      // 允许只读 AST 解析 Mock 数据，禁止执行、导入或打包客户端代码。
      if (/\b(?:import|from|require(?:\.resolve)?)\s*(?:\(\s*)?['"\x60][^'"\x60]*\bminiprogram\b|\b(?:import|from)\s+miniprogram\b/i.test(content)) {
        errors.push('[分层违规] ' + rel + ' 不可依赖 miniprogram 代码');
      }
    }
  }
}

if (!fs.existsSync(MINIPROGRAM_DIR)) {
  console.error('未找到 miniprogram/ 目录');
  process.exit(1);
}

const phoneAuthEnabled = isPhoneAuthEnabled();
walk(MINIPROGRAM_DIR);
walkWorkbench(WORKBENCH_DIR);
walkPipeline(path.join(ROOT, 'tools', 'asset-pipeline'));

// 云函数源码与结构隔离扫描：零密钥、零本机路径、公开包零写 handler、禁止导入 miniprogram
function walkCloudfunctions(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const file = path.join(dir, entry.name);
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    if (entry.isSymbolicLink() || /^\.env(?:\.|$)/.test(entry.name)) {
      errors.push('[云函数] 禁止符号链接或环境文件 ' + rel);
    } else if (entry.isDirectory()) {
      walkCloudfunctions(file);
    } else if (entry.isFile() && /\.(mjs|cjs|js|ts|json|sql)$/.test(entry.name)) {
      inspectWorkbenchFile(file);
      const content = fs.readFileSync(file, 'utf8').replace(/\\/g, '/');
      if (/\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Za-z]:\/+Users\/|orca_session_id:/i.test(content)) {
        errors.push('[云函数] ' + rel + ' 含本机绝对路径或会话标识');
      }
      if (/\bsk-[A-Za-z0-9_-]{16,}|(?:api[_-]?key|secret[_-]?key|appsecret|access[_-]?token|authorization|cookie)["']?\s*[:=]\s*["'][^"'\n]{8,}/i.test(content)) {
        errors.push('[云函数] ' + rel + ' 疑似硬编码凭证');
      }
      if (/\b(?:import|from|require(?:\.resolve)?)\s*(?:\(\s*)?['"\x60][^'"\x60]*\bminiprogram\b/i.test(content)) {
        errors.push('[分层违规] ' + rel + ' 不可依赖 miniprogram 代码');
      }
      if (rel.startsWith('cloudfunctions/flora-catalog/') && /publish-service|user-service|catalog\.admin\./.test(content)) {
        errors.push('[安全隔离] ' + rel + ' 公开只读云函数禁止引入发布写服务或用户私表服务');
      }
    }
  }
}

walkCloudfunctions(path.join(ROOT, 'cloudfunctions'));

if (errors.length > 0) {
  console.error('✖ Flora 工程守卫检查未通过：');
  for (const err of errors) {
    console.error('  -', err);
  }
  process.exit(1);
}

console.log('✓ Flora 工程守卫检查通过（分层规范 + 零前端 API Key + 手机号授权开关检查 + workbench、资产链与云函数源码扫描）');
