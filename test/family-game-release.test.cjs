'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { execFileSync, spawnSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const TOOL = path.join(ROOT, 'tools', 'verify-family-game-release.cjs');
const gate = require('../tools/verify-family-game-release.cjs');
const PAGE = 'games/taoxi-grove/index.html.gz';
const ENGINE = 'saas/taoxi-grove.cjs';
const MANIFEST = 'games/taoxi-grove/version.json';
const sha = data => crypto.createHash('sha256').update(data).digest('hex');

// Builds a synthetic release tree that never contains the private game. Only the
// host server modules and stand-in artifacts are copied, so the gate can be
// tested on a public checkout without the real Taoxi payload.
function makeRelease(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'ttjf-release-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const entry of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (entry.isFile() && /\.(?:cjs|js)$/.test(entry.name)) fs.copyFileSync(path.join(ROOT, entry.name), path.join(dir, entry.name));
  }
  for (const relative of ['saas', 'tools', 'config']) {
    fs.cpSync(path.join(ROOT, relative), path.join(dir, relative), { recursive: true });
  }
  // A release tree built from the public checkout must never inherit a private
  // engine left in the developer working tree; each test supplies its own.
  fs.rmSync(path.join(dir, ENGINE), { force: true });
  fs.mkdirSync(path.join(dir, 'games/taoxi-grove'), { recursive: true });
  const pageBytes = gzipSync(Buffer.from('<!doctype html><html><body>ttjf-grove-v1 synthetic release probe</body></html>'));
  const engineText = "'use strict';\nmodule.exports = { create() { return {}; }, validate() { return true; }, grantCoins() {} };\n";
  const manifest = {
    commit: '751d265b336ace25726dde5674124adbe3d2a7f8', version: '0.7.0-grove.1',
    pageSha256: options.manifestPageSha || sha(pageBytes), engineSha256: options.manifestEngineSha || sha(Buffer.from(engineText))
  };
  if (options.page === undefined || options.page === true) fs.writeFileSync(path.join(dir, PAGE), pageBytes);
  else if (options.page) fs.writeFileSync(path.join(dir, PAGE), options.page);
  if (options.engine === undefined || options.engine === true) fs.writeFileSync(path.join(dir, ENGINE), engineText);
  else if (options.engine) fs.writeFileSync(path.join(dir, ENGINE), options.engine);
  if (options.manifest === undefined) fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  else if (options.manifest) fs.writeFileSync(path.join(dir, MANIFEST), options.manifest);
  return { dir, manifest, pageBytes, engineText };
}

function checkFor(report, name) {
  const found = report.checks.filter(check => check.name === name);
  assert.equal(found.length, 1, 'one check named ' + name);
  return found[0];
}

test('complete release payload passes and the real server reports the family game switch enabled', async t => {
  const release = makeRelease(t);
  const report = await gate.verifyDirectory(release.dir);
  assert.equal(report.result, 'passed', JSON.stringify(report.checks, null, 2));
  assert.equal(report.manifest.commit, release.manifest.commit);
  assert.equal(checkFor(report, 'family game page').ok, true);
  assert.equal(checkFor(report, 'family game engine').ok, true);
  assert.equal(checkFor(report, 'runtime.js switch').ok, true);
  assert.match(checkFor(report, 'runtime.js switch').detail, /window\.__TTJF_GROVE__=true/);
  assert.equal(checkFor(report, 'health').ok, true);
  assert.equal(checkFor(report, 'game entry route').ok, true);
  assert.match(checkFor(report, 'game entry route').detail, /401 .*AUTH_REQUIRED/);
});

test('the 2026-12-24 regression (both private artifacts missing) fails the gate', async t => {
  const release = makeRelease(t, { page: false, engine: false });
  const report = await gate.verifyDirectory(release.dir);
  assert.equal(report.result, 'failed');
  assert.match(checkFor(report, 'family game page').detail, /缺失/);
  assert.match(checkFor(report, 'family game engine').detail, /缺失/);
  assert.equal(checkFor(report, 'runtime.js switch').ok, false);
  assert.match(checkFor(report, 'runtime.js switch').detail, /跳过运行检查/);
});

test('a single missing artifact, a changed hash or a corrupt page fails', async t => {
  const missingPage = makeRelease(t, { page: false });
  let report = await gate.verifyDirectory(missingPage.dir);
  assert.equal(report.result, 'failed');
  assert.equal(checkFor(report, 'family game page').ok, false);
  assert.equal(checkFor(report, 'family game engine').ok, true);
  assert.equal(checkFor(report, 'runtime.js switch').ok, false);

  const missingEngine = makeRelease(t, { engine: false });
  report = await gate.verifyDirectory(missingEngine.dir);
  assert.equal(report.result, 'failed');
  assert.equal(checkFor(report, 'family game engine').ok, false);

  const changedPage = makeRelease(t, { page: gzipSync(Buffer.from('tampered page')) });
  report = await gate.verifyDirectory(changedPage.dir);
  assert.equal(report.result, 'failed');
  assert.match(checkFor(report, 'family game page').detail, /SHA-256 与版本清单不一致/);

  const changedEngine = makeRelease(t, { engine: "'use strict';\nmodule.exports = { create() { return {}; } };\n" });
  report = await gate.verifyDirectory(changedEngine.dir);
  assert.equal(report.result, 'failed');
  assert.match(checkFor(report, 'family game engine').detail, /SHA-256 与版本清单不一致/);

  const corruptBytes = Buffer.from('not gzip');
  const corruptPage = makeRelease(t, { page: corruptBytes, manifestPageSha: sha(corruptBytes) });
  report = await gate.verifyDirectory(corruptPage.dir);
  assert.equal(report.result, 'failed');
  assert.match(checkFor(report, 'family game page').detail, /不是有效的 gzip/);
});

test('missing or malformed version manifest fails', async t => {
  let release = makeRelease(t, { manifest: false });
  let report = await gate.verifyDirectory(release.dir);
  assert.equal(report.result, 'failed');
  assert.match(checkFor(report, 'manifest').detail, /缺少 games\/taoxi-grove\/version.json/);

  release = makeRelease(t, { manifest: '{not json' });
  report = await gate.verifyDirectory(release.dir);
  assert.equal(report.result, 'failed');
  assert.match(checkFor(report, 'manifest').detail, /不是有效的 JSON/);

  release = makeRelease(t, { manifest: JSON.stringify({ commit: 'abc', version: '1', pageSha256: 'short', engineSha256: 'short' }) });
  report = await gate.verifyDirectory(release.dir);
  assert.equal(report.result, 'failed');
  assert.match(checkFor(report, 'manifest').detail, /pageSha256/);
});

test('release tarball is checked after extraction and fails when an artifact is missing', async t => {
  const good = makeRelease(t);
  const goodTar = path.join(fs.realpathSync(os.tmpdir()), 'ttjf-release-good-' + process.pid + '.tar');
  t.after(() => fs.rmSync(goodTar, { force: true }));
  execFileSync('tar', ['-cf', goodTar, '-C', good.dir, '.']);
  let report = await gate.run({ tar: goodTar });
  assert.equal(report.result, 'passed', JSON.stringify(report.checks, null, 2));
  assert.equal(report.tar, goodTar);

  const incomplete = makeRelease(t, { engine: false });
  const badTar = path.join(fs.realpathSync(os.tmpdir()), 'ttjf-release-bad-' + process.pid + '.tar');
  t.after(() => fs.rmSync(badTar, { force: true }));
  execFileSync('tar', ['-cf', badTar, '-C', incomplete.dir, '.']);
  report = await gate.run({ tar: badTar });
  assert.equal(report.result, 'failed');
  assert.equal(checkFor(report, 'family game engine').ok, false);
  assert.equal(checkFor(report, 'runtime.js switch').ok, false);
});

test('deployed origin probe requires the switch enabled and a non-404 game entry', async t => {
  const state = { grove: true };
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (request.url === '/runtime.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      return response.end('window.__TTJF_SAAS__=true;\nwindow.__TTJF_GROVE__=' + state.grove + ';\n');
    }
    if (request.url === '/api/health') { response.writeHead(200); return response.end('{"ok":true}'); }
    if (request.url === '/games/taoxi-grove/index.html') {
      if (!state.grove) { response.writeHead(404); return response.end('{"code":"NOT_FOUND","error":"未找到资源"}'); }
      response.writeHead(401); return response.end('{"code":"AUTH_REQUIRED","error":"请先登录"}');
    }
    response.writeHead(404); response.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let remote = await gate.verifyRemote(origin);
  assert.equal(remote.ok, true, JSON.stringify(remote.checks, null, 2));
  assert.equal(remote.checks.find(check => check.name === 'remote runtime.js switch').ok, true);
  assert.equal(remote.checks.find(check => check.name === 'remote game entry route').ok, true);
  state.grove = false;
  remote = await gate.verifyRemote(origin);
  assert.equal(remote.ok, false);
  assert.equal(remote.checks.find(check => check.name === 'remote runtime.js switch').ok, false);
  assert.equal(remote.checks.find(check => check.name === 'remote game entry route').ok, false);
});

test('command line exits 0 with a JSON report when passed and 1 when failed', async t => {
  const release = makeRelease(t);
  const reportFile = path.join(release.dir, 'gate-report.json');
  const good = spawnSync(process.execPath, [TOOL, '--target', release.dir, '--json', '--report', reportFile], { encoding: 'utf8', timeout: 90000 });
  assert.equal(good.status, 0, good.stderr || good.stdout);
  const passed = JSON.parse(good.stdout);
  assert.equal(passed.result, 'passed', JSON.stringify(passed.checks, null, 2));
  assert.equal(JSON.parse(fs.readFileSync(reportFile, 'utf8')).result, 'passed');

  const incomplete = makeRelease(t, { page: false, engine: false });
  const failed = spawnSync(process.execPath, [TOOL, '--target', incomplete.dir, '--json'], { encoding: 'utf8', timeout: 90000 });
  assert.equal(failed.status, 1);
  const report = JSON.parse(failed.stdout);
  assert.equal(report.result, 'failed');
  assert.ok(report.errors.some(error => /index\.html\.gz 缺失/.test(error)));
});
