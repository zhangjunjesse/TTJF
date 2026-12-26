#!/usr/bin/env node
'use strict';
// Release gate for the private Taoxi Grove family game payload.
// The public repository only carries games/taoxi-grove/version.json; the two
// private artifacts (page + engine) must be installed next to it at release
// time. When both are missing the server silently degrades to
// __TTJF_GROVE__=false, which hid the production entry on 2026-12-24. This gate
// fails the release unless the payload matches the manifest and the real
// server actually reports the switch as enabled.
//
// Usage:
//   node tools/verify-family-game-release.cjs [--target <dir> | --tar <file>]
//        [--url <origin>] [--report <file.json>] [--json]
//        [--modules <node_modules-dir>]
// With no target, checks the current checkout. --tar checks the extracted
// release package. --url additionally probes a deployed origin (runtime.js,
// /api/health and the game page route).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawnSync, execFileSync } = require('node:child_process');
const { gunzipSync } = require('node:zlib');

const ROOT = path.resolve(__dirname, '..');
const PAGE = 'games/taoxi-grove/index.html.gz';
const ENGINE = 'saas/taoxi-grove.cjs';
const MANIFEST = 'games/taoxi-grove/version.json';
const HEX64 = /^[0-9a-f]{64}$/;

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function readManifest(dir) {
  const file = path.join(dir, MANIFEST);
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (_) { throw new Error('缺少 ' + MANIFEST); }
  let manifest;
  try { manifest = JSON.parse(raw); }
  catch (_) { throw new Error(MANIFEST + ' 不是有效的 JSON'); }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error(MANIFEST + ' 必须是对象');
  if (typeof manifest.commit !== 'string' || !manifest.commit) throw new Error(MANIFEST + ' 缺少 commit');
  if (typeof manifest.version !== 'string' || !manifest.version) throw new Error(MANIFEST + ' 缺少 version');
  for (const field of ['pageSha256', 'engineSha256']) {
    if (typeof manifest[field] !== 'string' || !HEX64.test(manifest[field])) throw new Error(MANIFEST + ' 缺少有效的 ' + field);
  }
  return manifest;
}

function checkFile(dir, relative, expected, label) {
  const file = path.join(dir, relative);
  if (!fs.existsSync(file)) return { name: label, ok: false, detail: relative + ' 缺失' };
  let real;
  try { real = fs.realpathSync(file); }
  catch (error) { return { name: label, ok: false, detail: relative + ' 无法解析: ' + error.message }; }
  if (real !== file) return { name: label, ok: false, detail: relative + ' 必须是发布目录内的真实文件（不能是符号链接）' };
  if (!fs.statSync(file).isFile()) return { name: label, ok: false, detail: relative + ' 不是普通文件' };
  const actual = sha256(file);
  if (actual !== expected) {
    return { name: label, ok: false, detail: relative + ' SHA-256 与版本清单不一致（期望 ' + expected + '，实际 ' + actual + '）' };
  }
  return { name: label, ok: true, detail: relative + ' SHA-256=' + actual };
}

// Pure file/manifest checks. Returns the manifest when readable so callers can
// pass it to the runtime probe and evidence report.
function verifyFiles(dir) {
  const base = fs.realpathSync(path.resolve(dir));
  const checks = [];
  let manifest = null;
  try {
    manifest = readManifest(base);
    checks.push({ name: 'manifest', ok: true, detail: MANIFEST + ' commit=' + manifest.commit + ' version=' + manifest.version });
  } catch (error) {
    checks.push({ name: 'manifest', ok: false, detail: error.message });
  }
  if (manifest) {
    const page = checkFile(base, PAGE, manifest.pageSha256, 'family game page');
    if (page.ok) {
      try {
        const html = gunzipSync(fs.readFileSync(path.join(base, PAGE)));
        if (html.length === 0) { page.ok = false; page.detail = PAGE + ' 解压后为空'; }
      } catch (error) {
        page.ok = false; page.detail = PAGE + ' 不是有效的 gzip: ' + error.message;
      }
    }
    checks.push(page);
    checks.push(checkFile(base, ENGINE, manifest.engineSha256, 'family game engine'));
  } else {
    for (const relative of [PAGE, ENGINE]) {
      if (!fs.existsSync(path.join(base, relative))) checks.push({ name: relative === PAGE ? 'family game page' : 'family game engine', ok: false, detail: relative + ' 缺失' });
    }
  }
  return { checks, manifest, ok: checks.every(check => check.ok) };
}

function probeSource() {
  return `'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dir = process.argv[2];
(async () => {
  const { createDatabase } = require(path.join(dir, 'saas/sqlite.cjs'));
  const { createSaasServer } = require(path.join(dir, 'saas-server.cjs'));
  const tmpRoot = fs.realpathSync(os.tmpdir());
  const temp = fs.mkdtempSync(path.join(tmpRoot, 'ttjf-release-probe-'));
  let database, server;
  try {
    database = await createDatabase({ databasePath: path.join(temp, 'probe.sqlite') });
    server = await createSaasServer({
      database, publicOrigin: 'http://127.0.0.1:4980', environment: 'test', asrConfig: null,
      rootDir: dir, now: () => new Date(), mailer: { sendMail: async () => {} }, onError() {},
      assistantService: { status: () => ({ mode: 'local', label: 'release probe' }), interpret: async () => ({ kind: 'clarify', question: '' }) },
      pushTransport: null,
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const port = server.address().port;
    const get = pathname => new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port, path: pathname, agent: false, headers: { 'Sec-Fetch-Dest': 'iframe', 'Cache-Control': 'no-store' } }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.setTimeout(15000, () => req.destroy(new Error('release probe request timed out')));
    });
    const runtime = await get('/runtime.js');
    const health = await get('/api/health');
    const game = await get('/games/taoxi-grove/index.html');
    const match = /window\\.__TTJF_GROVE__=(true|false);/.exec(runtime.body);
    process.stdout.write('\\n' + JSON.stringify({
      runtimeStatus: runtime.status, runtime: runtime.body, grove: match ? match[1] === 'true' : null,
      healthStatus: health.status, health: health.body,
      gameEntryStatus: game.status, gameEntryBody: game.body.slice(0, 300),
    }) + '\\n');
  } finally {
    try { if (server) await server.closeSaas(); } catch (_) {}
    try { if (database) await database.close(); } catch (_) {}
    try { fs.rmSync(temp, { recursive: true, force: true }); } catch (_) {}
  }
})().catch(error => { process.stdout.write('\\n' + JSON.stringify({ error: error.message }) + '\\n'); });
`;
}

function checkRuntime(dir, options = {}) {
  const modules = options.modules || path.join(ROOT, 'node_modules');
  const probeFile = path.join(fs.realpathSync(os.tmpdir()), 'ttjf-release-probe-' + process.pid + '-' + Date.now() + '.cjs');
  fs.writeFileSync(probeFile, probeSource());
  try {
    const env = { ...process.env };
    env.NODE_PATH = [modules, env.NODE_PATH].filter(Boolean).join(path.delimiter);
    const result = spawnSync(process.execPath, [probeFile, dir], { encoding: 'utf8', env, timeout: 60000, windowsHide: true });
    if (result.error) return { checks: [{ name: 'runtime probe', ok: false, detail: result.error.message }], ok: false };
    let payload = null;
    for (const line of (result.stdout || '').trim().split(/\r?\n/).reverse()) {
      if (line.startsWith('{') && line.endsWith('}')) { try { payload = JSON.parse(line); break; } catch (_) {} }
    }
    if (!payload) {
      const message = (result.stderr || result.stdout || '').trim().slice(0, 400);
      return { checks: [{ name: 'runtime probe', ok: false, detail: '隔离启动服务失败' + (message ? ': ' + message : '') }], ok: false };
    }
    if (payload.error) return { checks: [{ name: 'runtime probe', ok: false, detail: '服务启动失败: ' + payload.error }], ok: false };
    const checks = [];
    const groveOk = payload.runtimeStatus === 200 && payload.grove === true;
    checks.push({ name: 'runtime.js switch', ok: groveOk, detail: '/runtime.js 输出 window.__TTJF_GROVE__=' + payload.grove + ' (' + payload.runtimeStatus + ')' });
    const healthOk = payload.healthStatus === 200 && /"ok"\s*:\s*true/.test(payload.health || '');
    checks.push({ name: 'health', ok: healthOk, detail: '/api/health ' + payload.healthStatus + ' ' + (payload.health || '').slice(0, 120) });
    const entryOk = payload.gameEntryStatus !== 404 && payload.gameEntryStatus > 0 && payload.gameEntryStatus < 500;
    checks.push({ name: 'game entry route', ok: entryOk,
      detail: '/games/taoxi-grove/index.html ' + payload.gameEntryStatus + ' ' + String(payload.gameEntryBody || '').replace(/\s+/g, ' ').slice(0, 120) });
    return { checks, ok: checks.every(check => check.ok), raw: payload };
  } finally {
    try { fs.rmSync(probeFile, { force: true }); } catch (_) {}
  }
}

function requestOrigin(origin, pathname) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, origin);
    const client = url.protocol === 'https:' ? https : http;
    const req = client.get(url, { agent: false, timeout: 15000, headers: { 'Cache-Control': 'no-store' } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
  });
}

async function verifyRemote(origin) {
  const checks = [];
  let base;
  try { base = new URL(origin).origin; }
  catch (_) { return { checks: [{ name: 'remote origin', ok: false, detail: '无效的 --url: ' + origin }], ok: false }; }
  try {
    const runtime = await requestOrigin(base, '/runtime.js');
    const match = /window\.__TTJF_GROVE__=(true|false);/.exec(runtime.body || '');
    checks.push({ name: 'remote runtime.js switch', ok: runtime.status === 200 && match && match[1] === 'true',
      detail: base + '/runtime.js ' + runtime.status + ' window.__TTJF_GROVE__=' + (match ? match[1] : 'missing') });
    const health = await requestOrigin(base, '/api/health');
    checks.push({ name: 'remote health', ok: health.status === 200 && /"ok"\s*:\s*true/.test(health.body || ''),
      detail: base + '/api/health ' + health.status + ' ' + (health.body || '').slice(0, 120) });
    const game = await requestOrigin(base, '/games/taoxi-grove/index.html');
    checks.push({ name: 'remote game entry route', ok: game.status !== 404 && game.status > 0 && game.status < 500,
      detail: base + '/games/taoxi-grove/index.html ' + game.status + ' ' + (game.body || '').replace(/\s+/g, ' ').slice(0, 120) });
  } catch (error) {
    checks.push({ name: 'remote probe', ok: false, detail: error.message });
  }
  return { checks, ok: checks.every(check => check.ok) };
}

function extractTar(tarPath) {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'ttjf-release-tar-'));
  try {
    execFileSync('tar', ['-xf', tarPath, '-C', temp], { stdio: 'pipe', timeout: 120000 });
  } catch (error) {
    fs.rmSync(temp, { recursive: true, force: true });
    throw new Error('无法解压发布包 ' + tarPath + ': ' + String(error.stderr || error.message).slice(0, 300));
  }
  return temp;
}

async function verifyDirectory(dir, options = {}) {
  const target = fs.realpathSync(path.resolve(dir));
  const files = verifyFiles(target);
  const checks = [...files.checks];
  const errors = checks.filter(check => !check.ok).map(check => check.detail);
  let runtime = null;
  if (files.ok) {
    runtime = checkRuntime(target, options);
    checks.push(...runtime.checks);
    errors.push(...runtime.checks.filter(check => !check.ok).map(check => check.detail));
  } else {
    checks.push({ name: 'runtime.js switch', ok: false, detail: '跳过运行检查：发布产物或版本清单不完整' });
  }
  return { result: checks.every(check => check.ok) && errors.length === 0 ? 'passed' : 'failed', target, manifest: files.manifest, checks, errors };
}

async function run(options = {}) {
  const report = { result: 'failed', checkedAt: new Date().toISOString(), checks: [], errors: [] };
  let targetDir = options.target || ROOT;
  let tempDir = null;
  try {
    if (options.tar) {
      tempDir = extractTar(options.tar);
      targetDir = tempDir;
      report.tar = options.tar;
    }
    const local = await verifyDirectory(targetDir, options);
    report.target = options.tar ? undefined : path.resolve(targetDir);
    report.manifest = local.manifest;
    report.checks.push(...local.checks);
    report.errors.push(...local.errors);
    if (options.url) {
      const remote = await verifyRemote(options.url);
      report.remote = options.url;
      report.checks.push(...remote.checks);
      report.errors.push(...remote.checks.filter(check => !check.ok).map(check => check.detail));
    }
    report.result = report.checks.length > 0 && report.checks.every(check => check.ok) ? 'passed' : 'failed';
  } catch (error) {
    report.errors.push(error.message);
    report.checks.push({ name: 'release package', ok: false, detail: error.message });
  } finally {
    if (tempDir) { try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {} }
  }
  return report;
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--json') options.json = true;
    else if (['--target', '--tar', '--url', '--report', '--modules'].includes(arg)) {
      const next = argv[++index];
      if (next === undefined || next.startsWith('--')) throw new Error(arg + ' 缺少参数');
      options[arg.slice(2)] = next;
    } else throw new Error('未知参数: ' + arg);
  }
  if (options.target && options.tar) throw new Error('--target 与 --tar 只能二选一');
  return options;
}

function printReport(report) {
  for (const check of report.checks) console.log((check.ok ? '[ok] ' : '[FAIL] ') + check.name + ': ' + check.detail);
  if (report.manifest) console.log('manifest: commit=' + report.manifest.commit + ' version=' + report.manifest.version);
  console.log('RESULT: ' + report.result);
}

async function main() {
  let options;
  try { options = parseArgs(process.argv.slice(2)); }
  catch (error) {
    console.error(error.message);
    process.exitCode = 2;
    return;
  }
  const report = await run(options);
  if (options.report) {
    const file = path.resolve(options.report);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n');
  }
  if (options.json) console.log(JSON.stringify(report, null, 2));
  else printReport(report);
  process.exitCode = report.result === 'passed' ? 0 : 1;
}

module.exports = { verifyFiles, verifyDirectory, verifyRemote, verifyTarball: options => run({ ...options, tar: options.tar || options.target }), run, parseArgs };

if (require.main === module) main();
