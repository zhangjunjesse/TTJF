'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../saas/testing.cjs');
const { GAME_POLICY } = require('../saas/partner-games.cjs');
const ROOT = path.resolve(__dirname, '..');
const OPS = 'game-operator@example.test';
const ENDPOINT = '/api/operator/partner-games';
const PAGE = '/operator/partner-games';
const read = (server, user) => H.request(server, 'GET', ENDPOINT, undefined, user);
const save = (server, user, revision, gameId, options) => H.request(server, 'POST', ENDPOINT, { revision, gameId }, user, options);
const catalog = [
  { id: 'sample-a', title: '甲', entry: '/games/sample-a/index.html' },
  { id: 'sample-b', title: '乙', entry: '/games/sample-b/index.html' }
];

function installTestFiles(f) {
  const rootDir = path.join(path.dirname(f.databasePath), 'static');
  for (const game of catalog) {
    const directory = path.join(rootDir, 'games', game.id);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'index.html'), '<!doctype html><title>' + game.title + '</title>');
    fs.writeFileSync(path.join(directory, 'source.js'), 'private-source');
  }
  return rootDir;
}

test('operator pages, preview and API require an explicitly authorized verified account on every request', async t => {
  const unverifiedEmail = 'unverified-game-operator@example.test';
  const f = await H.fixture(t, { partnerGameOperatorEmails: [OPS, unverifiedEmail] });
  const operator = await H.register(f, OPS);
  const owner = await H.family(f, await H.register(f, 'ordinary-owner@example.test'));
  const member = await H.invite(f, owner, await H.register(f, 'ordinary-member@example.test'));
  const unverified = await H.register(f, unverifiedEmail, false);
  for (const [route, authorizedStatus] of [[PAGE, 200], [PAGE + '/preview?gameId=creek', 400], [ENDPOINT, 200]]) {
    assert.equal((await H.request(f.server, 'GET', route)).status, 401, route);
    for (const user of [owner, member, unverified]) assert.equal((await H.request(f.server, 'GET', route, undefined, user)).status, 403, route);
    assert.equal((await H.request(f.server, 'GET', route, undefined, operator)).status, authorizedStatus, route);
  }
  for (const user of [owner, member, unverified]) {
    const denied = await save(f.server, user, 1, 'creek');
    assert.equal(denied.status, 403);
    assert.equal(denied.body.game, undefined);
  }
  const page = await H.request(f.server, 'GET', PAGE, undefined, operator);
  assert.match(page.body, /伙伴游戏/);
  assert.equal(page.headers['x-frame-options'], 'DENY');
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal((await H.request(f.server, 'GET', '/operator-partner-games.html', undefined, operator)).status, 404);
  await f.database.query('UPDATE saas_users SET verified_at=NULL WHERE id=$1', [operator.userId]);
  assert.equal((await read(f.server, operator)).body.code, 'EMAIL_UNVERIFIED');
  assert.equal((await save(f.server, operator, 1, 'creek')).body.code, 'EMAIL_UNVERIFIED');
  const noOperators = await f.start({ partnerGameOperatorEmails: [] });
  assert.equal((await read(noOperators, owner)).body.code, 'OPERATOR_REQUIRED');
});

test('an empty catalog can be managed without selecting a retired game or accepting stale forms', async t => {
  const f = await H.fixture(t, { partnerGameOperatorEmails: OPS });
  const operator = await H.register(f, OPS);
  const before = await read(f.server, operator);
  assert.equal(before.status, 200);
  assert.deepEqual(before.body, { revision: 1, game: null, updatedAt: null, userId: operator.userId,
    operatorEmail: OPS, csrfToken: operator.csrfToken, games: [] });
  for (const body of [{ revision: 1, gameId: null }, { revision: 1, gameId: 'creek' }, { revision: 1, gameId: 'pear-yard' },
    { revision: 1, gameId: 'https://elsewhere.example/game' }, { revision: 1, gameId: 'pear-yard', seedPolicies: [] }]) {
    const invalid = await H.request(f.server, 'POST', ENDPOINT, body, operator);
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, 'VALIDATION_ERROR');
  }
  assert.deepEqual((await read(f.server, operator)).body, before.body);
});

test('operators can preview, publish and switch registered test entries while family data and save versions stay consistent', async t => {
  const f = await H.fixture(t, { partnerGameOperatorEmails: OPS, partnerGameCatalog: catalog, partnerGameId: '' });
  const rootDir = installTestFiles(f);
  const server = await f.start({ rootDir });
  const operator = await H.register(f, OPS);
  const owner = await H.family(f, await H.register(f, 'preview-family@example.test'));
  const family = (await H.request(server, 'GET', '/api/state', undefined, owner)).body;
  const initial = (await read(server, operator)).body;
  assert.equal(initial.game, null);
  assert.deepEqual(initial.games, catalog);
  const [a, b] = catalog;
  const draft = PAGE + '/preview?gameId=' + b.id;
  const preview = await H.request(server, 'GET', draft, undefined, operator);
  assert.equal(preview.status, 200);
  assert.ok(preview.body.startsWith('<!doctype html><title>乙</title>'));
  assert.match(preview.headers['content-security-policy'], /sandbox allow-scripts$/);
  assert.doesNotMatch(preview.headers['content-security-policy'], /allow-same-origin/);
  assert.equal((await H.request(server, 'GET', draft, undefined, owner)).status, 403);
  for (const query of ['', '?gameId=', '?gameId=missing', '?url=other', '?gameId=sample-a&gameId=sample-b', '?gameId=sample-b&url=other']) {
    assert.equal((await H.request(server, 'GET', PAGE + '/preview' + query, undefined, operator)).status, 400, query);
  }
  assert.deepEqual((await read(server, operator)).body, initial);
  assert.equal((await H.request(server, 'GET', b.entry)).status, 404);
  for (const [options, code] of [[{ noOrigin: true }, 'ORIGIN_DENIED'], [{ origin: 'https://elsewhere.example' }, 'ORIGIN_DENIED'],
    [{ noCsrf: true }, 'CSRF_INVALID']]) {
    const denied = await save(server, operator, 1, b.id, options);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, code);
  }
  for (const body of [{ revision: '1', gameId: b.id }, { revision: 1, gameId: b.id, seedPolicies: [] },
    { revision: 1, gameId: b.id, url: 'https://elsewhere.example/game' }]) {
    assert.equal((await H.request(server, 'POST', ENDPOINT, body, operator)).status, 400);
  }
  const published = await save(server, operator, 1, b.id);
  assert.equal(published.status, 200);
  assert.equal(published.body.revision, 2);
  assert.deepEqual(published.body.game, b);
  const again = await save(server, operator, 2, b.id);
  assert.deepEqual(again.body, published.body);
  const active = await H.request(server, 'GET', b.entry);
  assert.equal(active.status, 200);
  assert.equal(active.body, preview.body);
  assert.equal(active.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(active.headers['content-security-policy'], GAME_POLICY);
  assert.equal(active.headers['x-content-type-options'], 'nosniff');
  assert.equal(active.headers['x-frame-options'], 'SAMEORIGIN');
  assert.equal(active.headers['cache-control'], 'no-store');
  const head = await H.request(server, 'HEAD', b.entry);
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
  assert.equal(head.headers['content-length'], active.headers['content-length']);
  for (const route of [a.entry, '/games/sample-b/', '/games/sample-b/source.js', '/games/unknown/index.html', '/saas/partner-games.cjs']) {
    assert.equal((await H.request(server, 'GET', route)).status, 404, route);
  }
  const post = await H.request(server, 'POST', b.entry, {});
  assert.equal(post.status, 405);
  assert.equal(post.headers.allow, 'GET, HEAD');
  const stale = await save(server, operator, 1, a.id);
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'PARTNER_SELECTION_CHANGED');
  assert.equal(stale.body.revision, 2);
  assert.deepEqual(stale.body.game, b);
  const restarted = await f.start({ database: await f.openDatabase(), rootDir, partnerGameId: a.id });
  assert.deepEqual((await read(restarted, operator)).body, published.body);
  const activeSelection = await H.request(restarted, 'GET', '/api/partner-game', undefined, owner);
  assert.deepEqual(activeSelection.body.game, b);
  assert.equal(activeSelection.body.selectionRevision, 2);
  assert.equal((await save(restarted, operator, 2, a.id)).body.revision, 3);
  assert.equal((await H.request(server, 'GET', a.entry)).status, 200);
  assert.equal((await H.request(server, 'GET', b.entry)).status, 404);
  assert.deepEqual((await H.request(restarted, 'GET', '/api/state', undefined, owner)).body, family);
  assert.equal((await f.database.query('SELECT updated_by FROM saas_partner_game_settings')).rows[0].updated_by, operator.userId);
});

test('concurrent first selections and updates to a retired selection preserve optimistic concurrency', async t => {
  const f = await H.fixture(t, { partnerGameOperatorEmails: OPS, partnerGameCatalog: catalog, partnerGameId: '' });
  const operator = await H.register(f, OPS);
  const rootDir = installTestFiles(f);
  const first = await f.start({ rootDir });
  const second = await f.start({ rootDir });
  const results = await Promise.all([save(first, operator, 1, catalog[0].id), save(second, operator, 1, catalog[1].id)]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const winner = results.find(result => result.status === 200).body;
  for (const result of results) {
    assert.deepEqual(result.body.game, winner.game);
    assert.equal(result.body.revision, 2);
  }
  await f.database.query("UPDATE saas_partner_game_settings SET game_id='creek',revision=7 WHERE singleton=1");
  const retired = (await read(first, operator)).body;
  assert.equal(retired.game, null);
  assert.equal(retired.revision, 7);
  assert.equal((await save(first, operator, 2, catalog[0].id)).status, 409);
  const replaced = await save(first, operator, 7, catalog[0].id);
  assert.equal(replaced.status, 200);
  assert.equal(replaced.body.revision, 8);
  assert.deepEqual(replaced.body.game, catalog[0]);
});

test('a missing game document cannot replace the published selection', async t => {
  const f = await H.fixture(t, { partnerGameOperatorEmails: OPS, partnerGameCatalog: catalog, partnerGameId: '' });
  const rootDir = installTestFiles(f);
  const server = await f.start({ rootDir });
  const operator = await H.register(f, OPS);
  const [current, missing] = catalog;
  const published = await save(server, operator, 1, current.id);
  assert.equal(published.status, 200);
  fs.unlinkSync(path.join(rootDir, missing.entry.slice(1)));
  assert.equal((await H.request(server, 'GET', PAGE + '/preview?gameId=' + missing.id, undefined, operator)).status, 404);
  assert.equal((await save(server, operator, published.body.revision, missing.id)).status, 404);
  fs.writeFileSync(path.join(rootDir, missing.entry.slice(1)), '\n  ');
  assert.equal((await H.request(server, 'GET', PAGE + '/preview?gameId=' + missing.id, undefined, operator)).status, 404);
  assert.equal((await save(server, operator, published.body.revision, missing.id)).status, 404);
  assert.deepEqual((await read(server, operator)).body, published.body);
  assert.equal((await H.request(server, 'GET', current.entry)).status, 200);
});

test('active and preview game files never follow junctions outside the static tree', async t => {
  const f = await H.fixture(t, { partnerGameOperatorEmails: OPS, partnerGameCatalog: catalog, partnerGameId: catalog[0].id });
  const operator = await H.register(f, OPS);
  const privateDir = path.join(path.dirname(f.databasePath), 'unpublished');
  const site = path.join(path.dirname(f.databasePath), 'site');
  fs.mkdirSync(privateDir);
  fs.mkdirSync(path.join(site, 'games'), { recursive: true });
  fs.writeFileSync(path.join(privateDir, 'index.html'), 'UNPUBLISHED');
  fs.symlinkSync(privateDir, path.join(site, 'games', catalog[0].id), process.platform === 'win32' ? 'junction' : 'dir');
  const server = await f.start({ rootDir: site });
  for (const route of [catalog[0].entry, PAGE + '/preview?gameId=' + catalog[0].id]) {
    assert.equal((await H.request(server, 'GET', route, undefined, operator)).status, 404, route);
  }
});

test('runtime packaging includes the guarded operator page and its public dependencies', async t => {
  const docker = fs.readFileSync(path.join(ROOT, 'Dockerfile.saas'), 'utf8');
  const rules = fs.readFileSync(path.join(ROOT, '.dockerignore'), 'utf8').split(/\r?\n/);
  for (const file of ['operator-partner-games.html', 'partner-game-entry.js', 'operator-partner-games.js', 'operator-partner-games.css']) {
    assert.ok(docker.split(/\r?\n/).some(line => line.startsWith('COPY ') && line.split(/\s+/).includes(file)), file);
    assert.ok(rules.includes('!' + file), file);
  }
  const f = await H.fixture(t);
  for (const file of ['partner-game-entry.js', 'operator-partner-games.js', 'operator-partner-games.css']) {
    const response = await H.request(f.server, 'GET', '/' + file);
    assert.equal(response.status, 200);
    assert.equal(response.body, fs.readFileSync(path.join(ROOT, file), 'utf8'));
  }
});
