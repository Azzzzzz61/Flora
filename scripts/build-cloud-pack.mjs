#!/usr/bin/env node
/**
 * 芙洛拉 Flora CloudBase 生产裁剪构包与校验脚本（scripts/build-cloud-pack.mjs）
 *
 * 严格遵循 cloudbase-arch-contract.md §5.2：
 * - 不修改仓库源码（保留离线 Mock 开发态）；
 * - 输出至独立临时目录或显式 --out 目录：
 *   1. 完整移出 `miniprogram/assets/mock/` 与 `miniprogram/mock/`；
 *   2. 替换 `miniprogram/services/mock-data.ts` 为零依赖空桩（消除所有静态 Mock 导入）；
 *   3. 切换 `config/features.ts` 为 `USE_MOCK_DATA: false` 并注入环境/域名配置；
 *   4. 校验 0 个 `.webp`、0 残余 `mock/` 导入、TypeScript 严格类型通过、
 *      主包 < 1800 KiB、单分包 <= 2 MB、总包 <= 20 MB。
 */
import fs from 'node:fs';
import { withBuildOutput } from './build-output.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import ts from 'typescript';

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
    else if (arg === '--out') opts.out = String(argv[++i] || '').trim();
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

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.DS_Store') continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        totalBytes += fs.statSync(full).size;
        if (/\.webp$/i.test(entry.name)) webpFiles.push(rel);
        if (/\.(ts|js|wxs)$/.test(entry.name)) {
          if (entry.name.endsWith('.ts')) tsFiles.push(full);
          const text = fs.readFileSync(full, 'utf8');
          if (/\b(?:from|require\s*\()\s*['"][^'"]*\/mock(?:\/|['"])/.test(text)) {
            mockImportViolations.push(rel);
          }
        }
      }
    }
  }
  walk(rootDir);
  return { totalBytes, webpFiles, mockImportViolations, tsFiles };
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

function typecheckBuiltCloudPack(builtMpDir, tsFiles) {
  const baseTsConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.json'), 'utf8'));
  const parsed = ts.convertCompilerOptionsFromJson(baseTsConfig.compilerOptions, ROOT);
  const options = {
    ...parsed.options,
    noEmit: true,
    typeRoots: [path.join(ROOT, 'node_modules', '@types'), path.join(ROOT, 'node_modules')],
  };
  const program = ts.createProgram(tsFiles, options);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length > 0) {
    const formatted = diagnostics.slice(0, 10).map((d) => {
      const loc = d.file ? `${path.relative(builtMpDir, d.file.fileName)}:${d.file.getLineAndCharacterOfPosition(d.start || 0).line + 1}` : 'global';
      return `${loc} - ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`;
    });
    throw new Error(`Cloud 裁剪包 TypeScript 检查失败:\n  ${formatted.join('\n  ')}`);
  }
}

function fmtKB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

const ALLOWED_TS_COMPILER_OPTION_KEYS = [
  'strict',
  'target',
  'module',
  'lib',
  'moduleResolution',
  'esModuleInterop',
  'skipLibCheck',
  'forceConsistentCasingInFileNames',
  'noImplicitAny',
  'noImplicitThis',
  'noImplicitReturns',
  'noUnusedLocals',
  'noUnusedParameters',
  'noFallthroughCasesInSwitch',
  'strictNullChecks',
  'strictFunctionTypes',
  'strictPropertyInitialization',
  'alwaysStrict',
  'resolveJsonModule',
];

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
    miniprogramRoot: 'miniprogram/',
    setting: {
      useCompilerPlugins: ['typescript'],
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
      uploadWithSourceMap: rawSetting.uploadWithSourceMap !== false,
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
        { type: 'file', value: 'tsconfig.json' },
      ],
      include: [],
    },
  };
  if (!/^wx[a-f0-9]{16}$/.test(clean.appid) || !/^\d+\.\d+\.\d+$/.test(clean.libVersion)) throw new Error('项目配置不合法');
  const outConfigPath = path.join(targetBase, 'project.config.json');
  fs.writeFileSync(outConfigPath, `${JSON.stringify(clean, null, 2)}\n`, 'utf8');
  return outConfigPath;
}

function writeCleanTsConfig(targetBase) {
  const srcTsConfigPath = path.join(ROOT, 'tsconfig.json');
  const raw = JSON.parse(fs.readFileSync(srcTsConfigPath, 'utf8'));
  const srcOptions = raw.compilerOptions || {};
  const compilerOptions = {};
  for (const key of ALLOWED_TS_COMPILER_OPTION_KEYS) {
    if (Object.hasOwn(srcOptions, key)) {
      compilerOptions[key] = srcOptions[key];
    }
  }
  const clean = {
    compilerOptions,
    include: ['miniprogram/**/*.ts'],
    exclude: ['node_modules'],
  };
  const outTsConfigPath = path.join(targetBase, 'tsconfig.json');
  fs.writeFileSync(outTsConfigPath, `${JSON.stringify(clean, null, 2)}\n`, 'utf8');
  return outTsConfigPath;
}

function verifyCloudBuildConfigs(targetBase, builtMp, tsFiles) {
  const projectConfig = JSON.parse(fs.readFileSync(path.join(targetBase, 'project.config.json'), 'utf8'));
  const setting = projectConfig.setting || {};
  if (
    'cloudfunctionRoot' in projectConfig ||
    projectConfig.miniprogramRoot !== 'miniprogram/' ||
    projectConfig.compileType !== 'miniprogram' ||
    !projectConfig.appid ||
    setting.urlCheck !== true ||
    setting.es6 !== true ||
    setting.enhance !== true ||
    !Array.isArray(setting.useCompilerPlugins) ||
    !setting.useCompilerPlugins.includes('typescript') ||
    !setting.babelSetting ||
    !Array.isArray(setting.babelSetting.ignore)
  ) {
    throw new Error('Cloud 裁剪包 project.config.json 编译配置校验失败');
  }

  const tsConfigPath = path.join(targetBase, 'tsconfig.json');
  if (!fs.existsSync(tsConfigPath)) {
    throw new Error('Cloud 裁剪包缺少根目录 tsconfig.json');
  }
  const tsConfig = JSON.parse(fs.readFileSync(tsConfigPath, 'utf8'));
  const co = tsConfig.compilerOptions || {};
  if (
    co.module !== 'CommonJS' ||
    co.target !== 'ES2020' ||
    co.noEmit === true ||
    Object.hasOwn(co, 'types') ||
    Object.hasOwn(co, 'typeRoots') ||
    !Array.isArray(tsConfig.include) ||
    tsConfig.include.length !== 1 ||
    tsConfig.include[0] !== 'miniprogram/**/*.ts' ||
    JSON.stringify(tsConfig).includes('docs/design-system')
  ) {
    throw new Error('Cloud 裁剪包 tsconfig.json 白名单校验失败');
  }

  const parsed = ts.parseJsonConfigFileContent(tsConfig, ts.sys, targetBase);
  if (parsed.errors.length > 0) {
    const msgs = parsed.errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    throw new Error(`Cloud 裁剪包 tsconfig.json 解析失败: ${msgs.join('; ')}`);
  }
  const matchedSet = new Set(parsed.fileNames.map((f) => path.resolve(f)));
  const expectedSet = new Set(tsFiles.map((f) => path.resolve(f)));
  if (matchedSet.size !== expectedSet.size || [...expectedSet].some((f) => !matchedSet.has(f))) {
    throw new Error(`Cloud 裁剪包 tsconfig.json 匹配文件数异常（匹配 ${matchedSet.size}，预期 ${expectedSet.size}）`);
  }

  const appJson = JSON.parse(fs.readFileSync(path.join(builtMp, 'app.json'), 'utf8'));
  if (!fs.existsSync(path.join(builtMp, 'app.ts'))) {
    throw new Error('Cloud 裁剪包缺少 miniprogram/app.ts 入口');
  }
  const pageEntries = [
    ...(appJson.pages || []),
    ...(appJson.subpackages || appJson.subPackages || []).flatMap((sub) =>
      (sub.pages || []).map((p) => path.posix.join(sub.root.replace(/\/$/, ''), p)),
    ),
  ];
  for (const page of pageEntries) {
    const tsEntry = path.join(builtMp, `${page}.ts`);
    const jsEntry = path.join(builtMp, `${page}.js`);
    if (!fs.existsSync(tsEntry) && !fs.existsSync(jsEntry)) {
      throw new Error(`Cloud 裁剪包页面缺少脚本入口: ${page}`);
    }
  }
}


function scanOutput(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    if (item.isSymbolicLink() || item.name.startsWith('.')) throw new Error('非法输出路径');
    if (item.isDirectory()) { scanOutput(full); continue; }
    const content = fs.readFileSync(full, 'latin1');
    if (/(?:TENCENT_(?:SESSION_TOKEN|SECRET_(?:ID|KEY))|FLORA_PUBLISH_ADMIN_SECRET|PGPASSWORD)\s*[:=]|-----BEGIN [^\n]*PRIVATE KEY-----|AKID[A-Za-z0-9]{16,}|\bsk-[A-Za-z0-9_-]{20,}|(?:secret[_-]?(?:id|key)|appsecret|api[_-]?key|access[_-]?token|password|authorization)["']?\s*[:=]\s*["'`][^"'`\n]{6,}|postgres(?:ql)?:\/\/[^\s]+@|flora-prod-verify|flora-(?:public|private)-bucket|flora-cloud\.tcb\.qcloud\.la/i.test(content)) {
      throw new Error('输出包含凭据或占位符');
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
    const builtMp = path.join(targetBase, 'miniprogram');
    copyFilteredMiniprogram(SRC_MP, builtMp);
    fs.writeFileSync(path.join(builtMp, 'services', 'mock-data.ts'), PROD_MOCK_STUB, 'utf8');
    const userService = path.join(builtMp, 'services', 'user.ts');
    // Remove locally fabricated session tokens from the production-only copy.
    fs.writeFileSync(userService, fs.readFileSync(userService, 'utf8').replace(/^ +accessToken: `local-(?:profile|phone)-\${Date\.now\(\)\}`,\n/gm, ''));
    patchFeaturesForCloud(path.join(builtMp, 'config', 'features.ts'), opts);
    writeCleanProjectConfig(targetBase);
    writeCleanTsConfig(targetBase);

    scanOutput(targetBase);
    // 校验 1：mock/ 与 assets/mock/ 已彻底移出
    if (fs.existsSync(path.join(builtMp, 'mock')) || fs.existsSync(path.join(builtMp, 'assets', 'mock'))) {
      throw new Error('Cloud 裁剪包仍残留 mock/ 或 assets/mock/ 目录');
    }

    // 校验 2：扫描体积、0 .webp、0 残余静态 mock 导入
    const scan = scanBuiltDir(builtMp);
    if (scan.webpFiles.length > 0) {
      throw new Error(`Cloud 裁剪包存在本地 .webp: ${scan.webpFiles.join(', ')}`);
    }
    if (scan.mockImportViolations.length > 0) {
      throw new Error(`Cloud 裁剪包仍存在静态 mock 导入: ${scan.mockImportViolations.join(', ')}`);
    }

    // 校验 2.5：校验独立输出根目录 project.config.json、tsconfig.json 与页面脚本入口完整性
    verifyCloudBuildConfigs(targetBase, builtMp, scan.tsFiles);

    // 校验 3：对裁剪后的 Cloud 包执行完整 TypeScript 严格类型校验
    typecheckBuiltCloudPack(builtMp, scan.tsFiles);

    // 校验 4：同口径包体门禁
    const appJson = JSON.parse(fs.readFileSync(path.join(builtMp, 'app.json'), 'utf8'));
    const subRoots = (appJson.subpackages || appJson.subPackages || []).map((s) => s.root.replace(/\/$/, ''));
    let subTotalBytes = 0;
    const subReport = [];
    for (const subRoot of subRoots) {
      const bytes = dirSize(path.join(builtMp, subRoot));
      subTotalBytes += bytes;
      subReport.push({ root: subRoot, bytes });
    }
    const mainBytes = scan.totalBytes - subTotalBytes;
    const mockMainBytes = dirSize(SRC_MP) - subRoots.reduce((sum, r) => sum + dirSize(path.join(SRC_MP, r)), 0);

    console.log('Flora CloudBase 生产裁剪包检查：');
    console.log(`  主包合计: ${fmtKB(mainBytes)}（${mainBytes} 字节） / <1800 KiB（相比 Mock 主包 ${fmtKB(mockMainBytes)} 释放 ${fmtKB(mockMainBytes - mainBytes)}）`);
    for (const item of subReport) {
      console.log(`  分包 [${item.root}]: ${fmtKB(item.bytes)} / 2048.0 KB`);
    }
    console.log(`  总包合计: ${fmtKB(scan.totalBytes)} / 20480.0 KB`);
    console.log(`  本地 .webp: ${scan.webpFiles.length} | 残余 Mock 导入: ${scan.mockImportViolations.length} | TS 文件校验: ${scan.tsFiles.length} 个零错误`);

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

main();
