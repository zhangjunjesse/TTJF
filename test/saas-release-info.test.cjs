'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const H = require('../saas/testing.cjs');
const R = require('../saas/release-info.cjs');
const TOOL = path.resolve(__dirname, '..', 'tools', 'write-release-info.cjs');

const M1 = { version: '0.15.0+4d0e89591578', updatedAt: '2026-12-22T03:28:45.000Z' };
const M2 = { version: '0.15.0+8f3a2c1d9e40', updatedAt: '2026-12-24T16:05:09.000Z' };

function temporaryDirectory(t, prefix) {
  const tmpRoot = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(tmpRoot, prefix));
  t.after(() => {
    assert.equal(path.dirname(directory), tmpRoot);
    assert.equal(fs.realpathSync(directory), directory);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

test('release metadata accepts only a bounded version identifier and a timezone-qualified timestamp', () => {
  assert.deepEqual(R.normalizeReleaseInfo(M1), M1);
  assert.deepEqual(R.normalizeReleaseInfo({ version: ' 0.15.0+ABCDEF123456 ', updatedAt: '2026-12-22T11:28:45+08:00', secret: 'must not leak' }),
    { version: '0.15.0+ABCDEF123456', updatedAt: '2026-12-22T03:28:45.000Z' });
  for (const invalid of [null, undefined, [], 'M1', {}, { version: '', updatedAt: M1.updatedAt }, { version: 'bad value', updatedAt: M1.updatedAt },
    { version: 'has/slash', updatedAt: M1.updatedAt }, { version: 'x'.repeat(121), updatedAt: M1.updatedAt },
    { version: M1.version, updatedAt: '2026-12-22 11:28' }, { version: M1.version, updatedAt: '2026-12-22' },
    { version: M1.version, updatedAt: 'not-a-date' }, { version: M1.version, updatedAt: '' }]) {
    assert.equal(R.normalizeReleaseInfo(invalid), null, JSON.stringify(invalid));
  }
});

test('release metadata resolves from explicit options, environment values, then rootDir/release-info.json without crashing on damage', t => {
  const dir = temporaryDirectory(t, 'ttjf-release-info-');
  assert.equal(R.resolveReleaseInfo({ env: {}, rootDir: dir }), null, 'missing file is unavailable');
  fs.writeFileSync(path.join(dir, R.RELEASE_FILE), JSON.stringify({ ...M1, secret: 'ignored' }));
  assert.deepEqual(R.resolveReleaseInfo({ env: {}, rootDir: dir }), M1, 'release-info.json is read from rootDir and only safe fields survive');
  assert.deepEqual(R.resolveReleaseInfo({ env: {}, rootDir: dir, explicit: M2 }), M2, 'explicit metadata wins');
  assert.equal(R.resolveReleaseInfo({ env: {}, rootDir: dir, explicit: null }), null, 'explicit null forces unavailable');
  assert.deepEqual(R.resolveReleaseInfo({ env: { TTJF_RELEASE_VERSION: M2.version, TTJF_RELEASE_UPDATED_AT: M2.updatedAt }, rootDir: dir }), M2, 'complete env pair wins over the file');
  assert.equal(R.resolveReleaseInfo({ env: { TTJF_RELEASE_VERSION: M2.version }, rootDir: dir }), null, 'partial env pair is unavailable instead of falling back to a stale file');
  assert.equal(R.resolveReleaseInfo({ env: { TTJF_RELEASE_VERSION: M2.version, TTJF_RELEASE_UPDATED_AT: 'not-a-time' }, rootDir: dir }), null);
  for (const damaged of ['', '{', '[]', 'null', JSON.stringify({ version: M1.version }), JSON.stringify({ updatedAt: M1.updatedAt }), JSON.stringify({ ...M1, version: 'x'.repeat(200) })]) {
    fs.writeFileSync(path.join(dir, R.RELEASE_FILE), damaged);
    assert.equal(R.resolveReleaseInfo({ env: {}, rootDir: dir }), null, 'damaged metadata: ' + damaged.slice(0, 30));
  }
});

test('write-release-info.cjs builds the default version from package.json plus the release commit and writes release-info.json', t => {
  const dir = temporaryDirectory(t, 'ttjf-release-tool-');
  const output = path.join(dir, 'stage', 'release-info.json');
  const pkg = path.join(dir, 'package.json');
  fs.writeFileSync(pkg, JSON.stringify({ version: '0.15.0' }));
  const result = spawnSync(process.execPath, [TOOL, '--output', output, '--package', pkg, '--commit', '4D0E89591578F0934E4CE20D0DA5FE67C204C3D6', '--updated-at', '2026-12-22T03:28:45Z'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const written = JSON.parse(fs.readFileSync(output, 'utf8'));
  assert.deepEqual(written, { version: '0.15.0+4d0e89591578', updatedAt: '2026-12-22T03:28:45.000Z' });
  assert.match(result.stdout, /version=0\.15\.0\+4d0e89591578/);
  assert.equal(spawnSync(process.execPath, [TOOL, '--output', output, '--commit', 'not-a-sha'], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [TOOL, '--output', output, '--version', 'bad value'], { encoding: 'utf8' }).status, 2);
});

test('SaaS state and meta expose the same safe release metadata to every authenticated parent and report M2 after a release switch', async t => {
  const f = await H.fixture(t, { releaseInfo: { ...M1, internalPath: '/opt/ttjf/releases/secret' } });
  const anonymousMeta = await H.request(f.server, 'GET', '/api/meta');
  assert.equal(anonymousMeta.status, 401);
  assert.equal(JSON.stringify(anonymousMeta.body).includes(M1.version), false);
  const owner = await H.family(f, await H.register(f, 'release-owner@example.test'), '发布元信息甲家庭', '合成甲宝');
  const member = await H.register(f, 'release-member@example.test', true, { role: null });
  const joined = await H.invite(f, owner, member);
  const other = await H.family(f, await H.register(f, 'release-other@example.test'), '发布元信息乙家庭', '合成乙宝');
  for (const user of [owner, joined, other]) {
    const meta = await H.request(f.server, 'GET', '/api/meta', undefined, user);
    assert.equal(meta.status, 200);
    assert.deepEqual(meta.body.release, M1);
    assert.deepEqual(Object.keys(meta.body.release).sort(), ['updatedAt', 'version']);
    const state = await H.request(f.server, 'GET', '/api/state', undefined, user);
    assert.equal(state.status, 200);
    assert.deepEqual(state.body.release, M1);
    assert.equal(JSON.stringify(meta.body).includes('secret'), false);
    assert.equal(JSON.stringify(state.body).includes('secret'), false);
  }
  const changed = await H.request(f.server, 'GET', '/api/state', undefined, owner);
  assert.equal(changed.body.familyDay, '2026-11-16');
  const M2Fixture = await f.start({ releaseInfo: M2 });
  const next = await H.request(M2Fixture, 'GET', '/api/meta', undefined, owner);
  assert.equal(next.status, 200);
  assert.deepEqual(next.body.release, M2);
});

test('release-info.json in the deployed root directory is served and missing or damaged files degrade to null without failing login', async t => {
  const root = temporaryDirectory(t, 'ttjf-release-root-');
  fs.writeFileSync(path.join(root, R.RELEASE_FILE), JSON.stringify(M1));
  const f = await H.fixture(t, { rootDir: root });
  const owner = await H.family(f, await H.register(f, 'release-file-owner@example.test'));
  const meta = await H.request(f.server, 'GET', '/api/meta', undefined, owner);
  assert.equal(meta.status, 200);
  assert.deepEqual(meta.body.release, M1);
  const missing = await H.fixture(t, { rootDir: root, releaseInfo: null });
  const member = await H.family(missing, await H.register(missing, 'release-missing-owner@example.test'));
  const missingMeta = await H.request(missing.server, 'GET', '/api/meta', undefined, member);
  assert.equal(missingMeta.status, 200);
  assert.equal(missingMeta.body.release, null);
  const missingState = await H.request(missing.server, 'GET', '/api/state', undefined, member);
  assert.equal(missingState.status, 200);
  assert.equal(missingState.body.release, null);
  assert.equal(typeof missingState.body.state.tasks, 'object');
});
