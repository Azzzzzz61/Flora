#!/usr/bin/env node
/**
 * 芙洛拉 Flora CloudBase 生产裁剪构包与校验脚本（scripts/build-cloud-pack.mjs）
 *
 * 严格遵循 cloudbase-arch-contract.md §5.2：
 * - 不修改仓库源码（保留离线 Mock + TS 开发态）；
 * - 以扁平根目录结构输出至独立临时目录或显式 --out 目录（不再嵌套 `miniprogram/` 子目录，
 *   规避微信开发者工具 RC 2.02 内建 wcc 编译器在独立包下丢失 `miniprogramRoot` 前缀的兼容问题）：
 *   1. 完整移出 `assets/mock/` 与 `mock/`；
 *   2. 替换 `services/mock-data.ts` 为零依赖空桩（消除所有静态 Mock 导入）；
 *   3. 切换 `config/features.ts` 为 `USE_MOCK_DATA: false` 并注入环境/域名配置；
 *   4. 使用仓库内 TypeScript + miniprogram-api-typings 执行严格类型检查并预编译为
 *      CommonJS / ES2020 纯 `.js`（无 sourcemap、无 `.d.ts`），移除全部 `.ts` 源码，
 *      产出零 `node_modules` 依赖的自包含纯 JS 扁平小程序包（`useCompilerPlugins: false`，无 `miniprogramRoot`）；
 *   5. 校验 0 `.webp`、0 `.ts`、0 `.map`、0 残余 `mock/` 导入、0 密钥/本机路径泄漏、
 *      所有页面与组件 `.js`/`.wxml`/`.wxss`/`.json` 在扁平根目录真实存在、
 *      全部 `.js` 通过 `node --check` 且相对 `require(...)` 目标完备、
 *      输出目录权限 0755、主包 < 1800 KiB、单分包 <= 2 MB、总包 <= 20 MB。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { checkMiniUi } from './check-mini-ui.cjs';
import { withBuildOutput } from './build-output.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import ts from 'typescript';
import { transformSync } from 'esbuild';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC_MP = path.join(ROOT, 'miniprogram');
const MAIN_HARD_LIMIT = 1800 * 1024;
const SUB_HARD_LIMIT = 2 * 1024 * 1024;
const TOTAL_HARD_LIMIT = 20 * 1024 * 1024;

function parseArgs(argv) {
  const opts = {
    check: false,
    out: '',
    env: '', manifestOrigin: '', mediaOrigin: '', buckets: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') opts.check = true;
    else if (arg === '--out' || arg === '--out-dir') opts.out = String(argv[++i] || '').trim();
    else if (arg === '--env') opts.env = String(argv[++i] || '').trim();
    else if (arg === '--manifest-origin') opts.manifestOrigin = String(argv[++i] || '').trim();
    else if (arg === '--media-origin') opts.mediaOrigin = String(argv[++i] || '').trim();
    else if (arg === '--buckets') {
      opts.buckets = String(argv[++i] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/build-cloud-pack.mjs [--check] [--out <dir>] [--env <envId>] [--manifest-origin <httpsUrl>] [--media-origin <httpsUrl>] [--buckets <b1,b2>]');
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  return opts;
}

function copyFilteredMiniprogram(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || /(?:credential|secret|private\.config|service[-_]?account|\.env(?:\.|$)|\.pem$|\.key$|\.p12$)/i.test(entry.name)) continue;
    if (entry.isSymbolicLink()) throw new Error('禁止打包符号链接');
    const srcPath = path.join(srcDir, entry.name);
    const rel = path.relative(SRC_MP, srcPath).replace(/\\/g, '/');
    // 生产裁剪：移出 mock/ 与 assets/mock/
    if (rel === 'mock' || rel === 'assets/mock') continue;
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyFilteredMiniprogram(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

const PROD_MOCK_STUB = `import type { BouquetFormDirectoryItem, BouquetItem } from '../types/bouquet';
import type { RecipientKey, VibeKey } from '../types/scene-picker';
import type { FlowerSpecies, HuajianCollection } from '../types/species';
import type { UserProfile } from '../types/user';

export interface MockCatalogProvider {
  readonly bouquets: readonly BouquetItem[];
  readonly species: readonly FlowerSpecies[];
  readonly formDirectory: readonly BouquetFormDirectoryItem[];
  readonly huajianCollections: readonly HuajianCollection[];
  readonly recipientAffinity: Readonly<Record<RecipientKey, readonly string[]>>;
  readonly vibeAffinity: Readonly<Record<Exclude<VibeKey, 'mild'>, readonly string[]>>;
  readonly defaultPickerOrder: readonly string[];
  createEmptyLocalProfile(): UserProfile;
}

const EMPTY_RECORD = {} as Record<string, readonly string[]>;

export const MOCK_DATA: MockCatalogProvider = {
  bouquets: [],
  species: [],
  formDirectory: [],
  huajianCollections: [],
  recipientAffinity: EMPTY_RECORD as Readonly<Record<RecipientKey, readonly string[]>>,
  vibeAffinity: EMPTY_RECORD as Readonly<Record<Exclude<VibeKey, 'mild'>, readonly string[]>>,
  defaultPickerOrder: [],
  createEmptyLocalProfile(): UserProfile {
    throw new Error('CloudBase 生产包已移除本地 Mock 数据层');
  },
};
`;

function patchFeaturesForCloud(featuresPath, opts) {
  let content = fs.readFileSync(featuresPath, 'utf8');
  content = content.replace(/USE_MOCK_DATA:\s*true,/, 'USE_MOCK_DATA: false,');
  content = content.replace(/CLOUDBASE_ENV_ID:\s*'[^']*',/, `CLOUDBASE_ENV_ID: ${JSON.stringify(opts.env)},`);
  content = content.replace(/CLOUDBASE_MANIFEST_ORIGIN:\s*'[^']*',/, `CLOUDBASE_MANIFEST_ORIGIN: ${JSON.stringify(opts.manifestOrigin)},`);
  content = content.replace(/CLOUDBASE_MEDIA_ORIGIN:\s*'[^']*',/, `CLOUDBASE_MEDIA_ORIGIN: ${JSON.stringify(opts.mediaOrigin)},`);
  content = content.replace(/CLOUDBASE_ALLOWED_BUCKETS:\s*\[[^\]]*\],/, `CLOUDBASE_ALLOWED_BUCKETS: ${JSON.stringify(opts.buckets)},`);
  fs.writeFileSync(featuresPath, content, 'utf8');
}

function scanBuiltDir(rootDir) {
  let totalBytes = 0;
  const webpFiles = [];
  const mockImportViolations = [];
  const tsFiles = [];
  const jsFiles = [];
  const wxmlFiles = [];
  const mapFiles = [];
  const jsonFiles = [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.DS_Store') continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        // 扁平根目录下 project.config.json 为工具工程配置，不计入小程序代码包体积
        if (rel === 'project.config.json') continue;
        totalBytes += fs.statSync(full).size;
        if (/\.webp$/i.test(entry.name)) webpFiles.push(rel);
        if (/\.map$/i.test(entry.name)) mapFiles.push(rel);
        if (entry.name.endsWith('.wxml')) wxmlFiles.push(rel);
        if (entry.name.endsWith('.json')) jsonFiles.push(full);
        if (/\.(ts|js|wxs)$/.test(entry.name)) {
          if (entry.name.endsWith('.ts')) tsFiles.push(full);
          if (entry.name.endsWith('.js')) jsFiles.push(full);
          const text = fs.readFileSync(full, 'utf8');
          if (/\b(?:from|require\s*\()\s*['"][^'"]*\/mock(?:\/|['"])/.test(text)) {
            mockImportViolations.push(rel);
          }
        }
      }
    }
  }
  walk(rootDir);
  return { totalBytes, webpFiles, mockImportViolations, tsFiles, jsFiles, wxmlFiles, mapFiles, jsonFiles };
}

function dirSize(dir) {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
  }
  return total;
}

function formatDiagnostics(builtMpDir, diagnostics) {
  return diagnostics.slice(0, 10).map((d) => {
    const loc = d.file
      ? `${path.relative(builtMpDir, d.file.fileName)}:${d.file.getLineAndCharacterOfPosition(d.start || 0).line + 1}`
      : 'global';
    return `${loc} - ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`;
  });
}

// 只替换本次生产副本中 FEATURES 的字面量关闭项。按 TS 符号判定，
// 不改同名局部变量、参数、传给配置校验器的自定义对象或字符串。
function foldCloudFlags(program, root) {
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(path.join(root, 'config/features.ts'));
  const symbol = checker.getExportsOfModule(checker.getSymbolAtLocation(source)).find(s => s.name === 'FEATURES');
  const config = symbol?.valueDeclaration?.initializer;
  const flags = new Set(['USE_MOCK_DATA', 'ENABLE_GUANGHUA', 'ENABLE_UGC_POSTING', 'ENABLE_PHONE_AUTH']);
  if (!config || !ts.isObjectLiteralExpression(config) || config.properties.some(p =>
    !ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name))) throw new Error('生产开关必须直接声明');
  for (const flag of flags) {
    if (config.properties.find(p => p.name.text === flag)?.initializer.kind !== ts.SyntaxKind.FalseKeyword) {
      throw new Error('生产开关未明确关闭 ' + flag);
    }
  }

  const touched = new Set();
  const before = context => file => {
    function visit(node) {
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && flags.has(node.name.text)) {
        const ref = checker.getSymbolAtLocation(node.expression);
        if (ref && (ref === symbol || (ref.flags & ts.SymbolFlags.Alias && checker.getAliasedSymbol(ref) === symbol))) {
          touched.add(file.fileName);
          return context.factory.createFalse();
        }
      }
      return ts.visitEachChild(node, visit, context);
    }
    return ts.visitNode(file, visit);
  };
  // 基线与产物采用相同语法优化，不把格式变化算入开关折叠收益。
  const optimize = code => transformSync(code, {
    target: 'es2020', charset: 'utf8', minifySyntax: true, treeShaking: true,
  }).code;
  const savings = new Map();
  const result = program.emit(undefined, (file, code, _bom, _error, sources) => {
    if (!touched.has(sources[0].fileName)) return;
    const output = optimize(code);
    const baseline = optimize(fs.readFileSync(file, 'utf8'));
    savings.set(path.relative(root, file), Buffer.byteLength(baseline) - Buffer.byteLength(output));
    fs.writeFileSync(file, output);
  }, undefined, false, { before: [before] });
  if (result.emitSkipped || result.diagnostics.length || !touched.size || savings.size !== touched.size) {
    throw new Error('生产开关折叠失败');
  }
  return savings;
}

function compileAndPruneCloudPack(builtMpDir, tsFiles) {
  const baseTsConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.json'), 'utf8'));
  const parsed = ts.convertCompilerOptionsFromJson(baseTsConfig.compilerOptions, ROOT);
  if (parsed.errors.length > 0) {
    throw new Error(`根 tsconfig.json 解析失败:\n  ${formatDiagnostics(builtMpDir, parsed.errors).join('\n  ')}`);
  }
  const options = {
    ...parsed.options,
    noEmit: false,
    noEmitOnError: true,
    sourceMap: false,
    inlineSourceMap: false,
    inlineSources: false,
    declaration: false,
    declarationMap: false,
    removeComments: true,
    rootDir: builtMpDir,
    outDir: builtMpDir,
    typeRoots: [path.join(ROOT, 'node_modules', '@types'), path.join(ROOT, 'node_modules')],
  };
  const program = ts.createProgram(tsFiles, options);
  const preEmitDiagnostics = ts.getPreEmitDiagnostics(program);
  if (preEmitDiagnostics.length > 0) {
    throw new Error(`Cloud 裁剪包 TypeScript 检查失败:\n  ${formatDiagnostics(builtMpDir, preEmitDiagnostics).join('\n  ')}`);
  }
  const emitResult = program.emit();
  if (emitResult.emitSkipped || emitResult.diagnostics.length > 0) {
    throw new Error(`Cloud 裁剪包 TypeScript 编译失败:\n  ${formatDiagnostics(builtMpDir, emitResult.diagnostics).join('\n  ')}`);
  }
  const savings = foldCloudFlags(program, builtMpDir);
  for (const tsFile of tsFiles) fs.unlinkSync(tsFile);
  return savings;
}

function fmtKB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function writeCleanProjectConfig(targetBase) {
  const srcConfigPath = path.join(ROOT, 'project.config.json');
  const raw = JSON.parse(fs.readFileSync(srcConfigPath, 'utf8'));
  const rawSetting = raw.setting || {};
  const rawBabel = rawSetting.babelSetting || {};
  const clean = {
    appid: raw.appid,
    projectname: 'flora-miniprogram',
    compileType: 'miniprogram',
    libVersion: raw.libVersion,
    setting: {
      useCompilerPlugins: false,
      es6: true,
      enhance: true,
      postcss: true,
      minified: true,
      minifyWXSS: true,
      minifyWXML: true,
      urlCheck: true,
      coverView: rawSetting.coverView !== false,
      newFeature: rawSetting.newFeature !== false,
      uglifyFileName: Boolean(rawSetting.uglifyFileName),
      uploadWithSourceMap: false,
      packNpmManually: false,
      packNpmRelationList: [],
      ignoreUploadUnusedFiles: rawSetting.ignoreUploadUnusedFiles !== false,
      babelSetting: {
        ignore: Array.isArray(rawBabel.ignore) ? rawBabel.ignore.filter((v) => typeof v === 'string') : [],
        disablePlugins: Array.isArray(rawBabel.disablePlugins) ? rawBabel.disablePlugins.filter((v) => typeof v === 'string') : [],
        outputPath: '',
      },
      compileWorklet: Boolean(rawSetting.compileWorklet),
      localPlugins: false,
      disableUseStrict: Boolean(rawSetting.disableUseStrict),
      condition: false,
    },
    packOptions: {
      ignore: [
        { type: 'file', value: '.DS_Store' },
      ],
      include: [],
    },
  };
  if (!/^wx[a-f0-9]{16}$/.test(clean.appid) || !/^\d+\.\d+\.\d+$/.test(clean.libVersion)) throw new Error('项目配置不合法');
  const outConfigPath = path.join(targetBase, 'project.config.json');
  fs.writeFileSync(outConfigPath, `${JSON.stringify(clean, null, 2)}\n`, 'utf8');
  return outConfigPath;
}

function isFileInside(rootDir, candidatePath) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  if (resolvedCandidate !== resolvedRoot && !resolvedCandidate.startsWith(resolvedRoot + path.sep)) {
    return false;
  }
  return fs.existsSync(resolvedCandidate) && fs.statSync(resolvedCandidate).isFile();
}

function assertQuadruplet(builtMp, relBase, kindLabel) {
  const basePath = path.join(builtMp, relBase);
  for (const ext of ['.js', '.wxml', '.wxss', '.json']) {
    if (!isFileInside(builtMp, `${basePath}${ext}`)) {
      throw new Error(`Cloud 裁剪包${kindLabel}缺少文件: ${relBase}${ext}`);
    }
  }
}

function resolveRequireTarget(builtMp, fromJsFile, specifier) {
  const base = path.resolve(path.dirname(fromJsFile), specifier);
  const candidates = [base, `${base}.js`, `${base}.json`, path.join(base, 'index.js')];
  return candidates.find((c) => isFileInside(builtMp, c)) || null;
}

function collectRelativeRequires(jsFile) {
  const text = fs.readFileSync(jsFile, 'utf8');
  const sf = ts.createSourceFile(jsFile, text, ts.ScriptTarget.ES2020, false, ts.ScriptKind.JS);
  const sync = [];
  const asyncSpecs = [];
  function visit(node) {
    if (ts.isCallExpression(node) && node.arguments.length >= 1 && ts.isStringLiteralLike(node.arguments[0])) {
      const spec = node.arguments[0].text;
      if (spec.startsWith('.')) {
        if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
          sync.push(spec);
        } else if (
          ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === 'require' &&
          node.expression.name.text === 'async'
        ) {
          asyncSpecs.push(spec);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return { sync, async: asyncSpecs };
}

export function verifyCompiledCloudPack(targetBase, scan) {
  if (fs.existsSync(path.join(targetBase, 'miniprogram'))) {
    throw new Error('Cloud 裁剪包必须为扁平根目录结构，禁止嵌套 miniprogram/ 子目录');
  }
  if (fs.existsSync(path.join(targetBase, 'tsconfig.json'))) {
    throw new Error('Cloud 裁剪包禁止残留 tsconfig.json');
  }
  if ((fs.statSync(targetBase).mode & 0o777) !== 0o755) {
    throw new Error(`Cloud 裁剪包输出目录权限必须为 0755，当前为 ${(fs.statSync(targetBase).mode & 0o777).toString(8)}`);
  }

  const projectConfig = JSON.parse(fs.readFileSync(path.join(targetBase, 'project.config.json'), 'utf8'));
  const setting = projectConfig.setting || {};
  const topKeys = Object.keys(projectConfig).sort();
  if (
    'cloudfunctionRoot' in projectConfig ||
    'miniprogramRoot' in projectConfig ||
    'srcMiniprogramRoot' in projectConfig ||
    topKeys.join(',') !== 'appid,compileType,libVersion,packOptions,projectname,setting' ||
    projectConfig.compileType !== 'miniprogram' ||
    !projectConfig.appid ||
    setting.urlCheck !== true ||
    setting.useCompilerPlugins !== false ||
    setting.es6 !== true ||
    setting.enhance !== true ||
    setting.uploadWithSourceMap !== false ||
    !Array.isArray(projectConfig.packOptions?.ignore) ||
    !Array.isArray(projectConfig.packOptions?.include)
  ) {
    throw new Error('Cloud 裁剪包 project.config.json 扁平编译配置校验失败');
  }

  if (scan.tsFiles.length > 0) {
    throw new Error(`Cloud 裁剪包仍残留 .ts 源码: ${scan.tsFiles.map((f) => path.relative(targetBase, f)).join(', ')}`);
  }
  if (scan.mapFiles.length > 0) {
    throw new Error(`Cloud 裁剪包仍残留 .map 文件: ${scan.mapFiles.join(', ')}`);
  }
  if (scan.jsFiles.length === 0) {
    throw new Error('Cloud 裁剪包未生成任何 .js 文件');
  }

  // 断言 A：扁平根目录 app 入口、自定义底栏、app.json 全部页面及全部组件对应的 .js/.wxml/.wxss/.json 真实存在
  for (const rootFile of ['app.js', 'app.json', 'app.wxss', 'sitemap.json']) {
    if (!isFileInside(targetBase, path.join(targetBase, rootFile))) {
      throw new Error(`Cloud 裁剪包根目录缺少核心文件: ${rootFile}`);
    }
  }
  const appJson = JSON.parse(fs.readFileSync(path.join(targetBase, 'app.json'), 'utf8'));
  if (appJson.tabBar || appJson.pages[0] !== 'pages/tiaohua/index' ||
      fs.existsSync(path.join(targetBase, 'custom-tab-bar'))) {
    throw new Error('云端包必须使用单宿主与唯一悬浮底栏');
  }
  for (const component of ['floating-dock', 'tab-huajian', 'tab-tiaohua', 'tab-wode', 'flora-splash', 'overlay-host']) {
    assertQuadruplet(targetBase, 'components/' + component + '/index', '常驻宿主组件');
  }
  assertQuadruplet(targetBase, 'pkg-wode/components/settings-sheet/index', '我的分包设置弹层');
  if (fs.existsSync(path.join(targetBase, 'components/settings-sheet'))) {
    throw new Error('settings-sheet 必须仅存在于分包 pkg-wode');
  }
  if (fs.existsSync(path.join(targetBase, 'utils/profile-action.js')) ||
      !isFileInside(targetBase, path.join(targetBase, 'pkg-wode/utils/profile-action.js'))) {
    throw new Error('profile-action.js 必须只存在于分包 pkg-wode');
  }
  for (const module of ['services/scene-picker.js', 'services/rec-engine.js', 'utils/recipe-canvas.js']) {
    if (fs.existsSync(path.join(targetBase, module)) || !isFileInside(targetBase, path.join(targetBase, 'pkg-tiaohua', module))) {
      throw new Error('挑花专用模块必须只存在于分包 ' + module);
    }
  }
  const subRoots = (appJson.subpackages || appJson.subPackages || []).map(pkg => pkg.root.replace(/\/$/, ''));
  const inSub = file => subRoots.includes(path.relative(targetBase, file).split(path.sep)[0]);
  function checkDependency(from, to) {
    if (!inSub(from) && inSub(to)) {
      throw new Error('主包禁止倒引分包 ' + path.relative(targetBase, from) + ' -> ' + path.relative(targetBase, to));
    }
  }
  const pageEntries = [
    ...(appJson.pages || []),
    ...(appJson.subpackages || appJson.subPackages || []).flatMap((sub) =>
      (sub.pages || []).map((p) => path.posix.join(sub.root.replace(/\/$/, ''), p)),
    ),
  ];
  for (const page of pageEntries) {
    assertQuadruplet(targetBase, page, '页面');
  }
  const BUILTIN_PLACEHOLDERS = new Set(['view', 'text', 'block', 'cover-view', 'scroll-view']);
  function hasValidAsyncPlaceholder(jsonFile, compName, placeholders, using) {
    if (!placeholders || typeof placeholders !== 'object') return false;
    const holder = placeholders[compName];
    if (typeof holder !== 'string' || !holder.trim() || holder === compName) return false;
    if (BUILTIN_PLACEHOLDERS.has(holder)) return true;
    const holderPath = using[holder];
    if (typeof holderPath !== 'string') return false;
    const holderBase = holderPath.startsWith('/')
      ? path.join(targetBase, holderPath.slice(1))
      : path.resolve(path.dirname(jsonFile), holderPath);
    const holderTarget = isFileInside(targetBase, `${holderBase}.js`) ? holderBase : path.join(holderBase, 'index');
    return !inSub(holderTarget) && isFileInside(targetBase, `${holderTarget}.js`);
  }
  for (const jsonFile of scan.jsonFiles) {
    const parsed = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    if (parsed.component === true) {
      const relBase = path.relative(targetBase, jsonFile).replace(/\\/g, '/').replace(/\.json$/, '');
      assertQuadruplet(targetBase, relBase, '组件');
    }
    const using = parsed.usingComponents;
    if (using && typeof using === 'object') {
      const placeholders = parsed.componentPlaceholder && typeof parsed.componentPlaceholder === 'object'
        ? parsed.componentPlaceholder
        : null;
      for (const [compName, compPath] of Object.entries(using)) {
        if (typeof compPath !== 'string' || /^(?:plugin|ext|weui-miniprogram):\/\//.test(compPath)) continue;
        const base = compPath.startsWith('/')
          ? path.join(targetBase, compPath.slice(1))
          : path.resolve(path.dirname(jsonFile), compPath);
        const targetBasePath = isFileInside(targetBase, `${base}.js`) ? base : path.join(base, 'index');
        if (!hasValidAsyncPlaceholder(jsonFile, compName, placeholders, using)) {
          checkDependency(jsonFile, targetBasePath);
        }
        const relBase = path.relative(targetBase, targetBasePath).replace(/\\/g, '/');
        if (relBase.startsWith('..')) {
          throw new Error(`Cloud 裁剪包组件引用越界 (${path.relative(targetBase, jsonFile)} -> ${compName}: ${compPath})`);
        }
        assertQuadruplet(targetBase, relBase, `组件引用(${compName})`);
      }
    }
  }

  // 断言 B：全部 .js 通过 node --check 语法校验，且所有相对 require(...) 目标真实存在于输出目录中
  for (const jsFile of scan.jsFiles) {
    const rel = path.relative(targetBase, jsFile).replace(/\\/g, '/');
    try {
      execFileSync(process.execPath, ['--check', jsFile], { stdio: 'pipe' });
    } catch (err) {
      throw new Error(`Cloud 裁剪包 JS 语法校验失败 (${rel}): ${err.stderr?.toString() || err.message}`);
    }
    const reqs = collectRelativeRequires(jsFile);
    for (const spec of reqs.sync) {
      const dependency = resolveRequireTarget(targetBase, jsFile, spec);
      if (dependency) checkDependency(jsFile, dependency);
      else {
        throw new Error(`Cloud 裁剪包相对 require 目标缺失 (${rel} -> ${spec})`);
      }
    }
    for (const spec of reqs.async) {
      const dependency = resolveRequireTarget(targetBase, jsFile, spec);
      if (!dependency) {
        throw new Error(`Cloud 裁剪包相对 require.async 目标缺失 (${rel} -> ${spec})`);
      }
    }
  }
}

function scanOutput(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    if (item.isSymbolicLink() || item.name.startsWith('.')) throw new Error('非法输出路径');
    if (item.isDirectory()) { scanOutput(full); continue; }
    const content = fs.readFileSync(full, 'latin1');
    if (/(?:TENCENT_(?:SESSION_TOKEN|SECRET_(?:ID|KEY))|FLORA_PUBLISH_ADMIN_SECRET|PGPASSWORD)\s*[:=]|-----BEGIN [^\n]*PRIVATE KEY-----|AKID[A-Za-z0-9]{16,}|\bsk-[A-Za-z0-9_-]{20,}|(?:secret[_-]?(?:id|key)|appsecret|api[_-]?key|access[_-]?token|password|authorization)["']?\s*[:=]\s*["'`][^"'`\n]{6,}|postgres(?:ql)?:\/\/[^\s]+@|flora-prod-verify|flora-(?:public|private)-bucket|flora-cloud\.tcb\.qcloud\.la|\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Za-z]:\/+Users\/|orca_session_id:/i.test(content)) {
      throw new Error('输出包含凭据、本机路径或占位符');
    }
  }
}

function main() {
  const args = process.argv.slice(2);
  const opts = parseArgs(args);
  if (!opts.out) {
    if (args.includes('--out')) throw new Error('缺少输出目录');
    Object.assign(opts, { env: 'flora-offline-check', manifestOrigin: 'https://catalog.invalid',
      mediaOrigin: 'https://media.invalid', buckets: ['offline-only'] });
  } else {
    if (!['--env','--manifest-origin','--media-origin','--buckets'].every(k => args.includes(k)) ||
        !/^[a-z0-9][a-z0-9-]{2,63}$/.test(opts.env) || !opts.buckets.length ||
        opts.buckets.some(b => !/^[a-z0-9][a-z0-9-]{2,63}$/.test(b)) ||
        [opts.env, opts.manifestOrigin, opts.mediaOrigin, ...opts.buckets].some(value =>
          /(?:example|placeholder|verify|localhost|\.invalid|offline|dummy|changeme|(?:^|[./_-])test\b|^https:\/\/\d+\.)/i.test(value)) ||
        [opts.mediaOrigin,opts.manifestOrigin].some(u => !/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[a-z0-9_-]+)*\/?$/i.test(u))) {
      throw new Error('必须提供完整的生产环境、域名和桶配置');
    }
  }
  withBuildOutput(opts.out, 'mini', targetBase => {
    // 扁平根目录输出：将裁剪后的小程序文件直接铺到输出根目录（不再套 miniprogram/ 子目录）
    copyFilteredMiniprogram(SRC_MP, targetBase);
    fs.writeFileSync(path.join(targetBase, 'services', 'mock-data.ts'), PROD_MOCK_STUB, 'utf8');
    const userService = path.join(targetBase, 'services', 'user.ts');
    // Remove locally fabricated session tokens from the production-only copy.
    fs.writeFileSync(userService, fs.readFileSync(userService, 'utf8').replace(/^ +accessToken: `local-(?:profile|phone)-\${Date\.now\(\)\}`,\n/gm, ''));
    patchFeaturesForCloud(path.join(targetBase, 'config', 'features.ts'), opts);
    writeCleanProjectConfig(targetBase);
    fs.chmodSync(targetBase, 0o755);

    // 校验 1：mock/ 与 assets/mock/ 已彻底移出
    if (fs.existsSync(path.join(targetBase, 'mock')) || fs.existsSync(path.join(targetBase, 'assets', 'mock'))) {
      throw new Error('Cloud 裁剪包仍残留 mock/ 或 assets/mock/ 目录');
    }

    // 预编译：严格 TypeScript 校验并输出纯 CommonJS/ES2020 .js，随后清除全部 .ts 源码
    const preScan = scanBuiltDir(targetBase);
    if (preScan.tsFiles.length === 0) {
      throw new Error('Cloud 裁剪包未找到待编译的 .ts 源码');
    }
    const savings = compileAndPruneCloudPack(targetBase, preScan.tsFiles);

    // 校验 2：全量扫描最终产物（0 密钥/本机路径、0 .webp、0 .ts、0 .map、0 残余静态 mock 导入）
    scanOutput(targetBase);
    const scan = scanBuiltDir(targetBase);
    if (scan.webpFiles.length > 0) {
      throw new Error(`Cloud 裁剪包存在本地 .webp: ${scan.webpFiles.join(', ')}`);
    }
    if (scan.mockImportViolations.length > 0) {
      throw new Error(`Cloud 裁剪包仍存在静态 mock 导入: ${scan.mockImportViolations.join(', ')}`);
    }

    // 校验 3：扁平结构、页面/组件四件套完整性、node --check 语法校验与相对 require 目标闭环
    verifyCompiledCloudPack(targetBase, scan);
    checkMiniUi(targetBase, 'js');
    // 无 --out 的离线验收直接运行上述 JS 产物，覆盖优化后的运行时行为。
    if (!opts.out) {
      execFileSync(process.execPath, [path.join(ROOT, 'scripts/check-flows-cloud.mjs'), '--pack', targetBase],
        { stdio: 'inherit' });
    }

    // 校验 4：同口径包体门禁（按最终扁平纯 JS 产物实测，排除 project.config.json）
    const appJson = JSON.parse(fs.readFileSync(path.join(targetBase, 'app.json'), 'utf8'));
    const subRoots = (appJson.subpackages || appJson.subPackages || []).map((s) => s.root.replace(/\/$/, ''));
    let subTotalBytes = 0;
    const subReport = [];
    for (const subRoot of subRoots) {
      const bytes = dirSize(path.join(targetBase, subRoot));
      subTotalBytes += bytes;
      subReport.push({ root: subRoot, bytes });
    }
    const mainBytes = scan.totalBytes - subTotalBytes;
    const mockMainBytes = dirSize(SRC_MP) - subRoots.reduce((sum, r) => sum + dirSize(path.join(SRC_MP, r)), 0);

    let mainSaved = 0;
    let totalSaved = 0;
    for (const [file, bytes] of savings) {
      if (!subRoots.includes(file.split(path.sep)[0])) mainSaved += bytes;
      totalSaved += bytes;
    }
    console.log('Flora CloudBase 生产裁剪包检查（扁平根目录纯 JS）：');
    console.log('  同口径开关折叠净减：主包 ' + mainSaved + ' 字节，总包 ' + totalSaved + ' 字节');
    console.log(`  主包合计: ${fmtKB(mainBytes)}（${mainBytes} 字节） / <1800 KiB（相比 Mock 主包 ${fmtKB(mockMainBytes)} 释放 ${fmtKB(mockMainBytes - mainBytes)}）`);
    for (const item of subReport) {
      console.log(`  分包 [${item.root}]: ${fmtKB(item.bytes)}（${item.bytes} 字节） / 2048.0 KB`);
    }
    console.log(`  总包合计: ${fmtKB(scan.totalBytes)}（${scan.totalBytes} 字节） / 20480.0 KB`);
    console.log(`  预编译 JS: ${scan.jsFiles.length} 个（均过 node --check 与 require 闭环） | WXML: ${scan.wxmlFiles.length} 个 | 残留 .ts: ${scan.tsFiles.length} | .map: ${scan.mapFiles.length} | .webp: ${scan.webpFiles.length} | 残余 Mock 导入: ${scan.mockImportViolations.length}`);

    if (mainBytes >= MAIN_HARD_LIMIT) {
      throw new Error(`Cloud 主包超限（${fmtKB(mainBytes)} >= 1800 KiB）`);
    }
    for (const item of subReport) {
      if (item.bytes > SUB_HARD_LIMIT) {
        throw new Error(`Cloud 分包 [${item.root}] 超限（${fmtKB(item.bytes)} > 2048.0 KB）`);
      }
    }
    if (scan.totalBytes > TOTAL_HARD_LIMIT) {
      throw new Error(`Cloud 总包超限（${fmtKB(scan.totalBytes)} > 20480.0 KB）`);
    }
    console.log('✓ CloudBase 生产裁剪包构建与校验全部通过');
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
