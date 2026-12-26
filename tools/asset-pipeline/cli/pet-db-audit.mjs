#!/usr/bin/env node
// 二选一：--tracked 或 --snapshot <目录> [--require-complete]。--json 输出可复用的干跑清单。
// 退出码 0 通过，1 红线违例，2 输入或执行错误。全程只读，不加载 Studio 服务器和本机目录配置。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { readMock } from '../lib/read-mock.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const findings = [];
function issue(code, target, field, before, after, speciesId) {
  findings.push({ code, target, field, before: before ?? null, after: after ?? null, speciesId });
}

function read(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const data = JSON.parse(raw);
  // JSON.parse 仅保留最后一个同名键。第二遍对原始键解码后逐层判重，忽略字符串里的括号。
  const objects = [];
  for (const token of raw.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    const s = token[0];
    if (s === '{') objects.push(new Set());
    else if (s === '}') objects.pop();
    else if (s.endsWith(':')) {
      const key = JSON.parse(s.slice(0, -1));
      const keys = objects.at(-1);
      if (keys.has(key)) issue('DUPLICATE_KEY', path.basename(file instanceof URL ? fileURLToPath(file) : file), key, token.index, 'unique');
      keys.add(key);
    }
  }
  return data;
}
function rows(data, key, version, required = true) {
  if (!Array.isArray(data?.[key]) || (required && !data[key].length) ||
      (data.version !== undefined && data.version !== version)) throw new Error(key + ' 缺失、为空或版本不支持');
  if (data.version === undefined) issue('VERSION', key, 'version', null, version);
  return data[key];
}

function readSnapshot(directory, required) {
  const dir = fs.realpathSync(directory);
  if (!fs.statSync(dir).isDirectory()) throw new Error('快照必须是目录');
  const safe = rel => {
    const file = path.join(dir, rel);
    if (fs.realpathSync(file) !== file) throw new Error('快照不允许符号链接 ' + rel);
    return file;
  };
  const jobsDoc = read(safe('jobs.json'));
  const jobs = rows(jobsDoc, 'jobs', 2, required);
  const jobsGeneration = typeof jobsDoc.generation === 'string' && jobsDoc.generation.trim() ? jobsDoc.generation.trim() : null;
  let qaCache = null;
  if (fs.existsSync(path.join(dir, 'qa-cache.json'))) {
    qaCache = read(safe('qa-cache.json'));
    if (!qaCache || typeof qaCache !== 'object' || Array.isArray(qaCache) ||
        !qaCache.entries || typeof qaCache.entries !== 'object' || Array.isArray(qaCache.entries)) {
      throw new Error('qa-cache.json 格式不支持');
    }
  }
  const species = rows(read(safe('species/species.json')), 'species', 1, required);
  const batches = [], exports = [];
  function load(rel, type) {
    const file = safe(rel);
    const data = read(file);
    if (type === 'exports') {
      exports.push({ file: rel, data });
    } else {
      const list = Array.isArray(data) ? data : rows(data, 'species', 1);
      if (!list.length) throw new Error('待入库批次为空 ' + rel);
      batches.push({ file: rel, rows: list });
    }
  }
  function visit(rel, type) {
    for (const entry of fs.readdirSync(safe(rel), { withFileTypes: true })) {
      const child = path.join(rel, entry.name);
      if (entry.isSymbolicLink()) throw new Error('快照不允许符号链接 ' + child);
      if (entry.isDirectory()) visit(child, type);
      else if (entry.isFile() && (type === 'exports' ? /^(?:bouquet|species|new-species|qa-report)\.json$/ : /\.json$/).test(entry.name)) {
        load(child, type);
      }
    }
  }
  for (const rel of ['batches', 'pending', 'species/batches', 'dist-packages', 'exports']) {
    if (fs.existsSync(path.join(dir, rel))) visit(rel, ['dist-packages', 'exports'].includes(rel) ? 'exports' : 'batch');
  }
  for (const rel of ['', 'species']) {
    for (const file of fs.readdirSync(safe(rel))) {
      if (/^(species-.+|pending-species|new-species|batch-.+)\.json$/.test(file)) load(path.join(rel, file), 'batch');
    }
  }
  if (required && (!jobs.length || !species.length)) throw new Error('全量快照不可为空');
  return { jobs, jobsGeneration, qaCache, species, batches, exports };
}

async function main() {
  const { values } = parseArgs({ options: { tracked: { type: 'boolean' }, snapshot: { type: 'string' },
    'require-complete': { type: 'boolean' }, json: { type: 'boolean' } } });
  if (Boolean(values.tracked) === Boolean(values.snapshot) || values.tracked && values['require-complete']) {
    throw new Error('使用 --tracked 或 --snapshot <dir> [--require-complete]，可选 --json');
  }
  const db = read(path.join(root, 'workbench/shared/pet-safety-db.json'));
  if (!Array.isArray(db) || !db.length) throw new Error('养宠库为空或格式错误');
  const { auditDatabase, auditCatalog, auditSnapshot, auditExports } = await import('../lib/pet-audit.mjs');
  auditDatabase(db, issue);
  const summary = { mode: values.tracked ? 'tracked' : 'snapshot', dbVersion: 2, records: db.length,
    hash: createHash('sha256').update(JSON.stringify(db)).digest('hex') };
  if (!findings.length && values.tracked) {
    const { checkAvalanche } = await import('../lib/avalanche.mjs');
    summary.avalanche = checkAvalanche(read(new URL('../fixtures/avalanche.json', import.meta.url)), db);
    const { natural, sprayed, conflicts } = summary.avalanche;
    if (natural !== 123 || sprayed !== 2 || conflicts) issue('AVALANCHE', 'fixtures', 'variants', summary.avalanche, [123, 2, 0]);
    const catalog = rows(read(path.join(root, 'workbench/shared/studio-species-catalog.json')), 'species', 1);
    const mock = readMock(new URL('../../../miniprogram/mock/', import.meta.url));
    auditCatalog(catalog, db, issue, 'studio');
    auditCatalog(mock.species, db, issue, 'mock');
    const species = new Map(mock.species.map(sp => [sp.id, sp]));
    const ids = new Set();
    for (const b of mock.bouquets) {
      const members = b.speciesIds?.map(id => species.get(id));
      const safe = members?.length > 0 && members.every(s => s?.petSafe === true) && (!b.materialType || b.materialType === 'fresh');
      if (!b.id || ids.has(b.id) || !members?.length || members.some(s => !s) ||
        JSON.stringify(b.stems?.slice().sort()) !== JSON.stringify(b.speciesIds?.slice().sort()) || b.petSafe !== safe) {
        issue('MOCK_BOUQUET', b.id, 'speciesIds / stems / petSafe', b.petSafe, safe);
      }
      ids.add(b.id);
    }
    Object.assign(summary, { catalog: catalog.length, mockSpecies: species.size, bouquets: ids.size,
      friendly: mock.bouquets.filter(b => b.petSafe).length });
    if (ids.size !== 24 || summary.friendly !== 9 || species.size !== 63 || catalog.length !== 83) {
      issue('MOCK_COUNTS', 'mock', 'catalog / species / bouquets / friendly', [catalog.length, species.size, ids.size, summary.friendly], [83, 63, 24, 9]);
    }
  } else if (!findings.length && values.snapshot) {
    const snapshot = readSnapshot(values.snapshot, values['require-complete']);
    Object.assign(summary, auditSnapshot(snapshot, db, issue), { exportFiles: snapshot.exports.length });
    auditExports(snapshot.exports, db, issue);
  }
  findings.sort((a, b) => [a.code, a.target, a.field].join('/').localeCompare([b.code, b.target, b.field].join('/'), 'en'));
  const counts = {};
  for (const { code } of findings) counts[code] = (counts[code] || 0) + 1;
  if (values.json) console.log(JSON.stringify({ ...summary, counts, findings }, null, 2));
  else {
    const { repairs, ...stats } = summary;
    console.log('Flora pet-db-audit', JSON.stringify(stats));
    for (const row of repairs || []) console.log('REPAIR', JSON.stringify(row));
    for (const item of findings.filter(i => !['LABEL', 'NOTE'].includes(i.code)).slice(0, 12)) console.log(JSON.stringify(item));
    console.log(findings.length ? '未通过，--json 可查看全部字段差异' : '通过', JSON.stringify(counts));
  }
  process.exitCode = findings.length ? 1 : 0;
}
main().catch(error => {
  console.error('pet-db-audit 输入或执行错误', error.message);
  process.exitCode = 2;
});
