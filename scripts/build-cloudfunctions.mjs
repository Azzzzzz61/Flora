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
 * - 在每个产物根目录生成极简 CommonJS 桥接入口 `index.js`（动态 `import('./index.mjs')` 并导出 `exports.main`），
 *   并将产物目录 `package.json` 改写为 `"main": "index.js"` 且移除 `"type": "module"`（绝不改动仓内源码 `cloudfunctions/<fn>/package.json`）；
 * - 内置全量校验：
 *   1. 对每个打包产物 `.mjs` 与 `index.js` 执行 `node --check` 语法校验；
 *   2. 在独立子进程中以 CommonJS `require('./index.js')` 真实加载并空配置调用 `await fn.main({}, {})`，验证返回标准安全错误信封；
 *   3. 静态解析全部相对 import/export，断言 0 个 `../` 越界逃逸、全部目标文件存在；
 *   4. 断言 0 个 `.env` 文件、0 个本机 `/Users/` 或会话标识、0 个疑似硬编码密钥；
 *   5. 断言 0 个跨职责代码或引用泄漏。
 */
import { createRequire, isBuiltin } from 'node:module';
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
      /feedback/i,
      /\b(?:INSERT|UPDATE|DELETE)\s+(?:INTO\s+|FROM\s+)?[a-z_"`]/i,
      /\b(?:user_profiles|saved_bouquets|user_ops|user_undos|user_avatar_tickets|rate_limits)\b/i,
      /create(?:Postgres|Document|Memory|Pg|Doc)?(?:Publish|User|Mock)|bootstrap(?:User|Publish)|verifyAdminCaller|verifyStaging|deleteStaging|promoteToPublic|putPrivateObject|putStaging|avatar\.ticket|approval_digest|pg-publish|doc-publish|storage-write/i,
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
      /feedback-record|user\.feedback\.submit/i,
      /user-service/i,
      /catalog-service/i,
      /\bmemory\.mjs\b/i,
      /image-sanitize/i,
    ],
  },
  {
    name: 'flora-user',
    forbiddenPatterns: [
      /feedback-admin|feedback\.admin\./i,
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
const ALLOWED_EMPTY_CONFIG_CODES = new Set([50301, 40101, 40301]);
const CJS_BRIDGE_INDEX_JS = [
  "'use strict';",
  '',
  "const modulePromise = import('./index.mjs');",
  '',
  'exports.main = async function main(event, context) {',
  '  const mod = await modulePromise;',
  '  return mod.main(event, context);',
  '};',
  '',
].join('\n');
const CJS_RUNTIME_PROBE = [
  "const fn = require('./index.js');",
  "if (typeof fn.main !== 'function') {",
  "  throw new Error('CJS exports.main is not a function');",
  '}',
  'Promise.resolve(fn.main({}, {})).then((res) => {',
  '  process.stdout.write(JSON.stringify(res));',
  '}).catch((err) => {',
  '  console.error(err && err.stack ? err.stack : String(err));',
  '  process.exit(1);',
  '});',
].join('\n');

function parseArgs(argv) {
  const opts = { check: false, out: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') opts.check = true;
    else if (arg === '--bundle-v2') opts.bundleV2 = true;
    else if (arg === '--out' || arg === '--out-dir') {
      if (opts.out || !argv[i + 1]?.trim() || argv[i + 1].startsWith('-')) throw new Error('请指定唯一输出目录');
      opts.out = argv[++i].trim();
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/build-cloudfunctions.mjs [--bundle-v2] [--check] [--out-dir <dir> | --out <dir>]');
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

function buildOutputPackageJson(raw) {
  const pkg = JSON.parse(raw);
  delete pkg.type;
  pkg.main = 'index.js';
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

// 独立包只允许目录入口与两个零运行时依赖的纯算法，拒绝符号链接、额外模块和外部依赖。
function buildCatalogVendor() {
  const inputs = [
    VENDOR_ALGO_SRC,
    path.join(ROOT, 'miniprogram/services/shelf-core.ts'),
    path.join(ROOT, 'miniprogram/pkg-tiaohua/services/scene-core.ts'),
  ];
  if (inputs.some(file => fs.realpathSync(file) !== file)) throw new Error('禁止算法文件使用链接');
  const { buildSync } = createRequire(import.meta.url)('esbuild');
  const { metafile, outputFiles } = buildSync({
    absWorkingDir: ROOT, entryPoints: [VENDOR_ALGO_SRC], bundle: true, write: false,
    platform: 'node', target: 'node24', format: 'esm', charset: 'utf8', metafile: true,
  });
  const files = Object.keys(metafile.inputs).map(file => path.resolve(ROOT, file));
  if (files.length !== inputs.length || files.some(file => !inputs.includes(file)) ||
      Object.values(metafile.outputs).some(out => out.imports.length)) {
    throw new Error('目录算法包含未授权依赖');
  }
  return outputFiles[0].text;
}

function buildOneFunction(spec, outBaseDir) {
  const srcFnDir = path.join(CF_ROOT, spec.name);
  const dstFnDir = path.join(outBaseDir, spec.name);
  fs.mkdirSync(dstFnDir, { recursive: true });

  // 1. 拷贝函数自身入口与 package.json（确定性重写 ../_shared/ -> ./_shared/，产物 package.json 切为 CJS 入口 index.js）
  for (const entryName of ['index.mjs', 'handler.mjs', 'package.json']) {
    const src = path.join(srcFnDir, entryName);
    if (!fs.existsSync(src)) {
      throw new Error(`缺少云函数核心文件: ${path.relative(ROOT, src)}`);
    }
    if (fs.realpathSync(src) !== src) throw new Error('禁止入口文件使用链接');
    const raw = fs.readFileSync(src, 'utf8');
    const content = entryName === 'package.json'
      ? buildOutputPackageJson(raw)
      : rewriteRootFileImports(raw);
    writeFileEnsureDir(path.join(dstFnDir, entryName), content);
  }

  // 2. 在产物根目录写入极简 CommonJS 桥接入口 index.js（兼容微信开发者工具 CLI 与 CloudBase 默认入口）
  writeFileEnsureDir(path.join(dstFnDir, 'index.js'), CJS_BRIDGE_INDEX_JS);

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
        if (!visited.has(dest)) writeFileEnsureDir(dest, buildCatalogVendor());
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

function verifyCjsEntryRuntime(spec, realFnDir) {
  let stdout;
  try {
    stdout = execFileSync(process.execPath, ['-e', CJS_RUNTIME_PROBE], {
      cwd: realFnDir,
      env: { PATH: process.env.PATH || '' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    });
  } catch (err) {
    const detail = (err.stderr?.toString() || err.stdout?.toString() || err.message || '').trim();
    return { ok: false, error: `[${spec.name}] CJS require('./index.js') 实测失败: ${detail}` };
  }

  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { ok: false, error: `[${spec.name}] CJS index.js 返回非 JSON 响应: ${stdout.slice(0, 200)}` };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: `[${spec.name}] CJS index.js 返回非法信封类型` };
  }
  if (parsed.ok === true || !ALLOWED_EMPTY_CONFIG_CODES.has(parsed.code)) {
    return { ok: false, error: `[${spec.name}] CJS index.js 空配置错误码异常: ${JSON.stringify(parsed)}` };
  }
  if (parsed.data !== null || typeof parsed.requestId !== 'string' || !parsed.requestId.startsWith('req_') || typeof parsed.message !== 'string' || !parsed.message) {
    return { ok: false, error: `[${spec.name}] CJS index.js 返回信封结构不符合安全契约: ${JSON.stringify(parsed)}` };
  }
  if (JSON.stringify(parsed).includes('CONFIG_UNVERIFIED')) {
    return { ok: false, error: `[${spec.name}] CJS index.js 响应泄漏内部诊断标识` };
  }
  return { ok: true, code: parsed.code };
}

function verifyBuiltFunction(spec, fnDir) {
  const realFnDir = fs.realpathSync(fnDir);
  const files = listFilesRecursive(realFnDir);
  const pkg = JSON.parse(fs.readFileSync(path.join(realFnDir, 'package.json'), 'utf8'));
  const dependencies = pkg.dependencies || {};
  const errors = [];
  let mjsCount = 0;

  if (pkg.main !== 'index.js') {
    errors.push(`[${spec.name}] 产物 package.json main 必须为 index.js，当前为 ${String(pkg.main)}`);
  }
  if (Object.hasOwn(pkg, 'type')) {
    errors.push(`[${spec.name}] 产物 package.json 不得保留 type 字段，当前为 ${String(pkg.type)}`);
  }
  const entryJsPath = path.join(realFnDir, 'index.js');
  if (!fs.existsSync(entryJsPath) || !fs.statSync(entryJsPath).isFile()) {
    errors.push(`[${spec.name}] 缺少 CJS 桥接入口文件 index.js`);
  }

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

    if (base.endsWith('.mjs') || base.endsWith('.js')) {
      if (base.endsWith('.mjs')) mjsCount += 1;
      // 1) node --check 语法校验（覆盖全部 .mjs 与 CJS index.js）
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

  // 3) 独立子进程真实 CommonJS require('./index.js') + 空配置调用实测
  const cjsProbe = verifyCjsEntryRuntime(spec, realFnDir);
  if (!cjsProbe.ok) {
    errors.push(cjsProbe.error);
  }

  return { name: spec.name, fileCount: files.length, mjsCount, cjsSmokeCode: cjsProbe.code ?? null, errors };
}

// The full Flora source closure passes verifyBuiltFunction before SDK code is added.
// The SDK has its own HTTP verbs and JS delete statements. Check SQL and Flora
// capabilities separately on the final bytes and check the actual graph as well.
export function assertV2Bundle(name, code, zipBytes) {
  if (!Number.isSafeInteger(zipBytes) || zipBytes < 1 || zipBytes >= 1_400_000) {
    throw new Error(`[${name}] ZIP 必须小于 1400000 字节`);
  }
  if (LOCAL_PATH_PATTERN.test(code) || /(?:cos-nodejs-sdk-v5|wx-server-sdk)/.test(code)) {
    throw new Error(`[${name}] V2 包包含非法路径或旧版依赖`);
  }
  // SDK 的 IANA MIME 表包含 mbms-user-service-description+xml。最终字节匹配完整模块名，
  // Flora 自身的源码与 esbuild 输入图仍执行上面的严格跨职责检查。
  if ((name === 'flora-user' && /feedback-admin|feedback\.admin\.|publish-service\.mjs/i.test(code)) ||
      (name === 'flora-catalog-publish' && /user\.feedback\.submit|user-service\.mjs|memory\.mjs/i.test(code))) {
    throw new Error('反馈读写职责泄漏');
  }
  if (name === 'flora-catalog' && (
    /user_feedback|feedback\.admin\.|user\.feedback\.submit/i.test(code) ||
    /\b(?:INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+[\w."`]+\s+SET)\b/i.test(code) ||
    /\b(?:user_profiles|saved_bouquets|user_ops|user_undos|user_avatar_tickets|rate_limits)\b/i.test(code) ||
    /catalog\.admin\.|verifyAdminCaller|promoteToPublic|verifyStaging|deleteStaging|putStaging|putPrivateObject|copyObjectIfAbsent|putObjectIfAbsent|avatar\.ticket|approval_digest/i.test(code)
  )) throw new Error('只读目录包跨职责泄漏');
}

function bundleFunction(spec, dir) {
  const { buildSync } = createRequire(import.meta.url)('esbuild');
  // No legacy DB/COS drivers or optional node-fetch charset converter on Node 24.
  const unsupported = path.join(dir, 'unsupported.cjs');
  fs.writeFileSync(unsupported, "throw new Error('Unsupported V2 driver');");
  const { outputFiles, metafile } = buildSync({
    absWorkingDir: dir, entryPoints: ['index.mjs'], write: false, metafile: true, bundle: true,
    platform: 'node', target: 'node24', format: 'cjs', minify: true, charset: 'utf8',
    nodePaths: [path.join(ROOT, 'node_modules')],
    alias: { pg: unsupported, 'cos-nodejs-sdk-v5': unsupported, encoding: unsupported },
  });
  const inputs = Object.keys(metafile.inputs);
  if (!inputs.some(file => file.includes('node_modules/@cloudbase/node-sdk/')) ||
      Object.values(metafile.outputs).some(out => out.imports.some(dep => !isBuiltin(dep.path)))) {
    throw new Error('V2 包缺少内置 SDK 或有未打包依赖');
  }
  for (const file of inputs) {
    if (file.includes('node_modules/')) continue;
    if (file.startsWith('../') || spec.forbiddenPatterns.some(re => re.test(file)) ||
        (spec.name === 'flora-catalog' && /(?:publish|user|admin-auth|storage-v2-write|rate-limiter|identity)/i.test(file))) {
      throw new Error(`[${spec.name}] V2 模块越界`);
    }
  }
  const code = outputFiles[0].text;
  // dir belongs exclusively to withBuildOutput's fresh temporary directory.
  fs.rmSync(dir, { recursive: true });
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'index.js'), code);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: spec.name, private: true, main: 'index.js' }));
  execFileSync(process.execPath, ['--check', 'index.js'], { cwd: dir, stdio: 'pipe' });
  const smoke = verifyCjsEntryRuntime(spec, dir);
  if (!smoke.ok || smoke.code !== 50301) throw new Error(smoke.error || 'V2 空配置未返回 50301');
  const zip = path.join(path.dirname(dir), spec.name + '.zip');
  const files = ['index.js', 'package.json'];
  for (const file of files) fs.utimesSync(path.join(dir, file), 946684800, 946684800);
  execFileSync('zip', ['-X', '-9', '-q', zip, ...files], {
    cwd: dir, env: { PATH: process.env.PATH, TZ: 'UTC' }, stdio: 'pipe',
  });
  const zipBytes = fs.statSync(zip).size;
  assertV2Bundle(spec.name, code, zipBytes);
  return { fileCount: files.length, mjsCount: 0, cjsSmokeCode: smoke.code, zipBytes };
}

export function buildAllCloudFunctions({ outDir, bundleV2 = false } = {}) {
  return withBuildOutput(outDir, 'functions', targetDir => {
    const reports = [];
    const allErrors = [];
    for (const spec of FUNCTION_SPECS) {
      const fnDir = buildOneFunction(spec, targetDir);
      const report = verifyBuiltFunction(spec, fnDir);
      if (bundleV2 && !report.errors.length) Object.assign(report, bundleFunction(spec, fnDir));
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
  const { targetDir, reports } = buildAllCloudFunctions({ outDir, bundleV2: opts.bundleV2 });
  console.log('Flora CloudBase 云函数独立打包与物理隔离校验：');
  for (const r of reports) {
    console.log(`  ✓ ${r.name}: ${r.zipBytes ? 'ZIP ' + r.zipBytes + ' bytes, ' : ''}${r.fileCount} files (${r.mjsCount} .mjs + CJS index.js 均过 node --check，CJS require 实测 code=${r.cjsSmokeCode}，0 越界、0 跨职责泄漏、0 密钥/本机路径)`);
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
