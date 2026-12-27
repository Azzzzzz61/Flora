#!/usr/bin/env node
/**
 * 芙洛拉 Flora 云函数确定性独立打包与隔离校验脚本（scripts/build-cloudfunctions.mjs）
 *
 * 严格遵循 Phase C G1 与 cloudbase-arch-contract.md §1.2：
 * - 面向微信开发者工具 `cli cloud functions deploy --paths ... --remote-npm-install`
 *   分别输出 3 个完全独立、自包含、最小闭包的云函数目录：
 *     1. <out>/flora-catalog          (公开只读目录；绝不含发布写/用户私表/内存测试代码)
 *     2. <out>/flora-catalog-publish  (受控发布管理；绝不含公开读服务/用户私表/内存测试代码)
 *     3. <out>/flora-user             (私有用户读写；绝不含公开读服务/发布写/内存测试代码)
 * - 确定性重写 `../_shared/` -> `./_shared/` 与 `../../workbench/shared/catalog-algo.mjs` -> `../_vendor/catalog-algo.mjs`；
 * - 内置全量校验：
 *   1. 对每个打包产物 `.mjs` 执行 `node --check` 语法校验；
 *   2. 静态解析全部相对 import/export，断言 0 个 `../` 越界逃逸、全部目标文件存在；
 *   3. 断言 0 个 `.env` 文件、0 个本机 `/Users/` 或会话标识、0 个疑似硬编码密钥；
 *   4. 断言 0 个跨职责代码或引用泄漏。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { withBuildOutput } from './build-output.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_FILE = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(THIS_FILE), '..');
const CF_ROOT = path.join(ROOT, 'cloudfunctions');
const VENDOR_ALGO_SRC = path.join(ROOT, 'workbench', 'shared', 'catalog-algo.mjs');

const FUNCTION_SPECS = Object.freeze([
  {
    name: 'flora-catalog',
    forbiddenPatterns: [
      /\b(?:INSERT|UPDATE|DELETE)\s+(?:INTO\s+|FROM\s+)?[a-z_"`]/i,
      /\b(?:user_profiles|saved_bouquets|user_ops|user_undos|user_avatar_tickets|rate_limits)\b/i,
      /create(?:Postgres|Document|Memory|Pg|Doc)?(?:Publish|User|Mock)|bootstrap(?:User|Publish)|verifyAdminCaller|verifyStaging|promoteToPublic|putPrivateObject|putStaging|avatar\.ticket|approval_digest|pg-publish|doc-publish|storage-write/i,
      /\b(?:INSERT|UPDATE|DELETE)\b(?!\s*\()/,
      /publish-service/i,
      /user-service/i,
      /\bmemory\.mjs\b/i,
      /catalog\.admin\./i,
      /image-sanitize/i,
    ],
  },
  {
    name: 'flora-catalog-publish',
    forbiddenPatterns: [
      /user-service/i,
      /catalog-service/i,
      /\bmemory\.mjs\b/i,
      /image-sanitize/i,
    ],
  },
  {
    name: 'flora-user',
    forbiddenPatterns: [
      /publish-service/i,
      /catalog-service/i,
      /\bmemory\.mjs\b/i,
      /catalog\.admin\./i,
    ],
  },
]);

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /(?:api[_-]?key|secret[_-]?key|appsecret|access[_-]?token|authorization|cookie)["']?\s*[:=]\s*["'][^"'\n]{8,}/i,
  /\b(?:OPENAI|DEEPSEEK|DASHSCOPE|ARK|DOUBAO|QWEN|VISION|IMAGE)_API_KEY\s*[:=]\s*['"`][^'"`\s]{8,}['"`]/i,
  /\b(?:TENCENT_SECRET_KEY|COS_SECRET_KEY|WECHAT_APP_SECRET)\s*[:=]\s*['"`][^'"`\s]{8,}['"`]/i,
];

const LOCAL_PATH_PATTERN = /\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Za-z]:\/+Users\/|orca_session_id:/i;
const IMPORT_SPECIFIER_REGEX = /(?:from\s+|import\s*\(\s*|import\s+)(['"])([^'"]+)\1/g;

function parseArgs(argv) {
  const opts = { check: false, out: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') opts.check = true;
    else if (arg === '--out') opts.out = String(argv[++i] || '').trim();
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/build-cloudfunctions.mjs [--check] [--out <dir>]');
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  return opts;
}

function rewriteRootFileImports(source) {
  return source.replace(
    /(from\s+|import\s*\(\s*|import\s+)(['"])\.\.\/_shared\/([^'"]+)\2/g,
    '$1$2./_shared/$3$2',
  );
}

function rewriteSharedFileImports(source, relSharedPath) {
  const depth = relSharedPath.split('/').length; // e.g. 'validation.mjs' -> 1, 'dal/postgres.mjs' -> 2
  const toVendorPrefix = '../'.repeat(depth) + '_vendor/catalog-algo.mjs';
  return source.replace(
    /(from\s+|import\s*\(\s*|import\s+)(['"])(?:\.\.\/)+workbench\/shared\/catalog-algo\.mjs\2/g,
    `$1$2${toVendorPrefix}$2`,
  );
}

function writeFileEnsureDir(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function listFilesRecursive(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full));
    else out.push(full);
  }
  return out;
}

function buildOneFunction(spec, outBaseDir) {
  const srcFnDir = path.join(CF_ROOT, spec.name);
  const dstFnDir = path.join(outBaseDir, spec.name);
  fs.mkdirSync(dstFnDir, { recursive: true });

  // 1. 拷贝函数自身入口与 package.json（确定性重写 ../_shared/ -> ./_shared/）
  for (const entryName of ['index.mjs', 'handler.mjs', 'package.json']) {
    const src = path.join(srcFnDir, entryName);
    if (!fs.existsSync(src)) {
      throw new Error(`缺少云函数核心文件: ${path.relative(ROOT, src)}`);
    }
    if (fs.realpathSync(src) !== src) throw new Error('禁止入口文件使用链接');
    const raw = fs.readFileSync(src, 'utf8');
    const content = entryName.endsWith('.mjs') ? rewriteRootFileImports(raw) : raw;
    writeFileEnsureDir(path.join(dstFnDir, entryName), content);
  }

  // Walk the actual module graph. Only the approved algorithm may leave _shared.
  const visited = new Set();
  function visit(file) {
    if (visited.has(file)) return;
    visited.add(file);
    const content = fs.readFileSync(file, 'utf8');
    for (const [, , name] of content.matchAll(IMPORT_SPECIFIER_REGEX)) {
      if (!name.startsWith('.')) continue;
      const dest = path.resolve(path.dirname(file), name);
      const rel = path.relative(dstFnDir, dest);
      if (rel === '_vendor/catalog-algo.mjs') {
        if (fs.realpathSync(VENDOR_ALGO_SRC) !== VENDOR_ALGO_SRC) throw new Error('禁止算法文件使用链接');
        writeFileEnsureDir(dest, fs.readFileSync(VENDOR_ALGO_SRC, 'utf8'));
      } else if (rel.startsWith('_shared/')) {
        const source = path.join(CF_ROOT, rel);
        if (fs.realpathSync(source) !== source) throw new Error('非法共享模块链接');
        writeFileEnsureDir(dest, rewriteSharedFileImports(fs.readFileSync(source, 'utf8'), rel.slice(8)));
      } else if (rel !== 'handler.mjs') throw new Error('未授权模块依赖');
      visit(dest);
    }
  }
  visit(path.join(dstFnDir, 'index.mjs'));

  return dstFnDir;
}

function verifyBuiltFunction(spec, fnDir) {
  const realFnDir = fs.realpathSync(fnDir);
  const files = listFilesRecursive(realFnDir);
  const { dependencies } = JSON.parse(fs.readFileSync(path.join(realFnDir, 'package.json'), 'utf8'));
  const errors = [];
  let mjsCount = 0;

  for (const file of files) {
    const base = path.basename(file);
    const rel = path.relative(realFnDir, file).replace(/\\/g, '/');

    if (/^\.env(?:\.|$)/i.test(base)) {
      errors.push(`[${spec.name}] 禁止打包环境文件: ${rel}`);
      continue;
    }

    const content = fs.readFileSync(file, 'utf8');
    if (/createMock|createMemory|(?:pg|doc)-mock/.test(content)) errors.push('测试驱动泄漏 ' + rel);
    const normalized = content.replace(/\\/g, '/');

    if (LOCAL_PATH_PATTERN.test(normalized)) {
      errors.push(`[${spec.name}] 检测到本机绝对路径或会话标识: ${rel}`);
    }

    for (const secretRe of SECRET_PATTERNS) {
      if (secretRe.test(normalized)) {
        errors.push(`[${spec.name}] 检测到疑似硬编码凭据: ${rel}`);
      }
    }

    for (const forbiddenRe of spec.forbiddenPatterns) {
      if (forbiddenRe.test(rel) || forbiddenRe.test(content)) {
        errors.push(`[${spec.name}] 跨职责泄漏 (${forbiddenRe}): ${rel}`);
      }
    }

    if (base.endsWith('.mjs')) {
      mjsCount += 1;
      // 1) node --check 语法校验
      try {
        execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
      } catch (err) {
        errors.push(`[${spec.name}] node --check 失败 (${rel}): ${err.stderr?.toString() || err.message}`);
      }

      for (const [, , name] of content.matchAll(/(?:from\s+|(?:require|import)\s*\(\s*|import\s+)(['"])([^'"]+)\1/g)) {
        if (!name.startsWith('.') && !name.startsWith('node:') && !Object.hasOwn(dependencies, name)) {
          errors.push(`[${spec.name}] 未声明模块依赖 ${rel}`);
        }
      }
      // 2) 解析全部相对 import/export，确保 0 越界且目标文件存在
      IMPORT_SPECIFIER_REGEX.lastIndex = 0;
      let match;
      while ((match = IMPORT_SPECIFIER_REGEX.exec(content)) !== null) {
        const specifier = match[2];
        if (!specifier.startsWith('.')) continue;
        const resolved = path.resolve(path.dirname(file), specifier);
        if (resolved !== realFnDir && !resolved.startsWith(realFnDir + path.sep)) {
          errors.push(`[${spec.name}] 越界相对导入 (${rel} -> ${specifier})`);
          continue;
        }
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          errors.push(`[${spec.name}] 导入目标文件缺失 (${rel} -> ${specifier})`);
        }
      }
    }
  }

  return { name: spec.name, fileCount: files.length, mjsCount, errors };
}

export function buildAllCloudFunctions({ outDir } = {}) {
  return withBuildOutput(outDir, 'functions', targetDir => {
    const reports = [];
    const allErrors = [];
    for (const spec of FUNCTION_SPECS) {
      const fnDir = buildOneFunction(spec, targetDir);
      const report = verifyBuiltFunction(spec, fnDir);
      reports.push({ ...report, dir: fnDir });
      allErrors.push(...report.errors);
    }
    if (allErrors.length > 0) {
      throw new Error(`云函数打包校验失败:\n  - ${allErrors.join('\n  - ')}`);
    }
    const finalDir = outDir ? path.resolve(outDir) : targetDir;
    return { targetDir: finalDir, reports: reports.map(r => ({ ...r, dir: path.join(finalDir, r.name) })) };
  });
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const outDir = opts.check ? '' : opts.out;
  const { targetDir, reports } = buildAllCloudFunctions({ outDir });
  console.log('Flora CloudBase 云函数独立打包与物理隔离校验：');
  for (const r of reports) {
    console.log(`  ✓ ${r.name}: ${r.fileCount} files (${r.mjsCount} .mjs 均过 node --check，0 越界、0 跨职责泄漏、0 密钥/本机路径)`);
  }
  if (!opts.check && outDir) {
    console.log(`输出目录: ${targetDir}`);
  }
  console.log('✓ 3 组云函数独立打包与隔离校验全部通过');
}

if (process.argv[1] && path.resolve(process.argv[1]) === THIS_FILE) {
  try {
    main();
  } catch (err) {
    console.error(`✖ build-cloudfunctions 失败: ${err.message}`);
    process.exit(1);
  }
}
