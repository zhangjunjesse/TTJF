'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../saas/testing.cjs');
const { createSaasServer } = require('../saas-server.cjs');
const retired = ['pear-yard', 'creek'];

test('the empty current game still requires verified family membership and cannot be set by the child', async t => {
  const f = await H.fixture(t, { partnerGameId: 'pear-yard' });
  const owner = await H.family(f, await H.register(f, 'partner-catalog-owner@example.test'));
  const other = await H.family(f, await H.register(f, 'partner-catalog-other@example.test'));
  const selection = await H.request(f.server, 'GET', '/api/partner-game', undefined, owner);
  assert.equal(selection.status, 200);
  assert.deepEqual(selection.body, { familyId: owner.familyId, userId: owner.userId, game: null, selectionRevision: 1 });
  assert.equal(selection.headers['cache-control'], 'no-store');
  assert.deepEqual((await H.request(f.server, 'GET', '/api/partner-game?game=creek', undefined, owner)).body, selection.body);
  assert.equal((await H.request(f.server, 'GET', '/api/partner-game')).status, 401);
  const unverified = await H.register(f, 'unverified-partner@example.test', false);
  const denied = await H.request(f.server, 'GET', '/api/partner-game', undefined, { ...unverified, familyId: owner.familyId });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, 'EMAIL_UNVERIFIED');
  const forbidden = await H.request(f.server, 'GET', '/api/partner-game', undefined, { ...owner, familyId: other.familyId });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.code, 'FAMILY_FORBIDDEN');
  const write = await H.request(f.server, 'POST', '/api/partner-game', { game: 'creek' }, owner);
  assert.equal(write.status, 405);
  assert.equal(write.headers.allow, 'GET');
  assert.deepEqual((await H.request(f.server, 'GET', '/api/partner-game', undefined, owner)).body, selection.body);
});

test('retired selections in SQLite are safe to reopen without rewriting settings or exposing old game files', async t => {
  const email = 'retired-game-operator@example.test';
  const f = await H.fixture(t, { partnerGameOperatorEmails: email });
  const operator = await H.family(f, await H.register(f, email));
  const site = path.join(path.dirname(f.databasePath), 'static');
  for (const folder of ['games/pear-yard', 'games/creek', 'farm/pear-yard', 'farm/creek-demo']) {
    const target = path.join(site, folder);
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'index.html'), 'RETIRED_GAME');
  }
  const oldDate = new Date(f.clock.value);
  for (const oldId of retired) {
    await f.database.query("INSERT INTO saas_partner_game_settings(singleton,game_id,revision,updated_by,updated_at) VALUES(1,$1,7,$2,$3) ON CONFLICT(singleton) DO UPDATE SET game_id=excluded.game_id",
      [oldId, operator.userId, oldDate]);
    const stored = (await f.database.query('SELECT * FROM saas_partner_game_settings')).rows;
    const server = await f.start({ rootDir: site, database: await f.openDatabase(), migrate: false, partnerGameId: oldId });
    const selection = await H.request(server, 'GET', '/api/partner-game', undefined, operator);
    assert.equal(selection.status, 200);
    assert.equal(selection.body.game, null);
    assert.equal(selection.body.selectionRevision, 7);
    const admin = await H.request(server, 'GET', '/api/operator/partner-games', undefined, operator);
    assert.equal(admin.status, 200);
    assert.deepEqual(admin.body, { revision: 7, game: null, updatedAt: oldDate.toISOString(), userId: operator.userId,
      operatorEmail: email, csrfToken: operator.csrfToken, games: [] });
    const save = await H.request(server, 'POST', '/api/operator/partner-games', { revision: 7, gameId: oldId }, operator);
    assert.equal(save.status, 400);
    assert.equal(save.body.code, 'VALIDATION_ERROR');
    const preview = await H.request(server, 'GET', '/operator/partner-games/preview?gameId=' + oldId, undefined, operator);
    assert.equal(preview.status, 400);
    for (const route of ['/games/pear-yard/index.html', '/games/creek/index.html', '/farm/pear-yard/index.html', '/farm/creek-demo/index.html']) {
      for (const method of ['GET', 'HEAD']) assert.equal((await H.request(server, method, route)).status, 404, route);
    }
    assert.deepEqual((await f.database.query('SELECT * FROM saas_partner_game_settings')).rows, stored);
    await server.closeSaas();
  }
});

test('retired game endpoints cannot read or change the family ledger', async t => {
  const f = await H.fixture(t);
  const owner = await H.family(f, await H.register(f, 'retired-game-routes@example.test'));
  const current = await H.request(f.server, 'GET', '/api/state', undefined, owner);
  assert.equal(current.status, 200);
  for (const [method, route, body] of [['GET', '/api/partner/seeds'], ['GET', '/api/partner/garden'],
    ['POST', '/api/partner/garden/action', { revision: 1, action: { id: 'retired-action', type: 'pick', plot: 0 } }]]) {
    const removed = await H.request(f.server, method, route, body, owner);
    assert.equal(removed.status, 404, route);
    assert.equal(removed.body.code, 'NOT_FOUND');
  }
  assert.deepEqual((await H.request(f.server, 'GET', '/api/state', undefined, owner)).body, current.body);
});

test('invalid initial game paths fail before opening a database or mail transport', async () => {
  await assert.rejects(createSaasServer({ publicOrigin: H.ORIGIN, partnerGameId: 'https://example.test/game.html' }), /PARTNER_GAME_ID/);
});

test('a catalog containing an entry the family cannot open is rejected before startup', async () => {
  for (const id of ['two--dashes', 'bad-', 'x'.repeat(81)]) {
    const game = { id, title: '目录测试', entry: '/games/' + id + '/index.html' };
    await assert.rejects(createSaasServer({ publicOrigin: H.ORIGIN, partnerGameCatalog: [game] }), /partnerGameCatalog/, id);
  }
  const game = { id: 'sample', title: '目录测试', entry: '/games/other/index.html' };
  await assert.rejects(createSaasServer({ publicOrigin: H.ORIGIN, partnerGameCatalog: [game] }), /partnerGameCatalog/);
  const valid = { ...game, entry: '/games/sample/index.html' };
  for (const catalog of [[valid, valid], [{ ...valid, title: '' }], [undefined]]) {
    await assert.rejects(createSaasServer({ publicOrigin: H.ORIGIN, partnerGameCatalog: catalog }), /partnerGameCatalog/);
  }
});
