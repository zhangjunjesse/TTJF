'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const M = require('../model.js');
const H = require('../saas/testing.cjs');
const { useGameEngine, privateBundleSkip } = require('./game-fixture.cjs');
const { defaults } = require('../saas/game-time.cjs');
const api = '/api/family-game', gameId = 'taoxi-grove';
const action = (op, fields = {}) => ({ op, id: randomUUID(), ...fields });
const exchange = (kind, settingsRevision = 1) => action('exchange', { kind, settingsRevision });
const configure = (settings, settingsRevision = 1) => action('configure', { settings, settingsRevision });
const gift = (kind, amount) => action('gift', { kind, amount });
const status = { op: 'status' };
const session = () => {
  const playId = randomUUID();
  return (op, fields = {}) => ({ op, playId, ...fields });
};
async function setup(t) {
  const engine = useGameEngine(t);
  const f = await H.fixture(t);
  const parent = await H.family(f, await H.register(f, 'games-test@example.test'));
  const child = { ...await H.login(f, parent.email, H.PASSWORD, f.server, { role: 'child' }), familyId: parent.familyId };
  const call = (user, data, overrides) => H.request(f.server, 'POST', api, { gameId, ...data }, user, overrides);
  const send = async (user, data, expected = 200) => {
    const result = await call(user, data);
    assert.equal(result.status, expected, data.op + ' ' + (result.body.code || '') + ' ' + (result.body.error || ''));
    if (expected === 200) {
      assert.equal(result.body.familyId, user.familyId);
      assert.equal(result.body.userId, user.userId);
    }
    return result.body;
  };
  const ledger = async (user = parent) => (await H.request(f.server, 'GET', '/api/state', undefined, user)).body;
  const ordinary = async input => H.request(f.server, 'POST', '/api/action', { action: input, revision: (await ledger()).revision }, parent);
  assert.equal((await ordinary(H.credit('game-credit', 50))).status, 200);
  return { f, parent, child, call, send, ordinary, ledger, engine };
}

test('family game uses the active child session, current membership and configured server price only', async t => {
  const { f, parent, child, send, call, ledger } = await setup(t);
  const foreign = await H.family(f, await H.register(f, 'other-game@example.test'));
  const stranger = { ...child, familyId: foreign.familyId };
  assert.equal((await call(null, status)).status, 401);
  assert.equal((await call(child, status, { noCsrf: true })).status, 403);
  assert.equal((await call(child, status, { origin: 'https://other.test' })).status, 403);
  for (const cmd of [status, session()('start'), exchange('time')]) {
    const result = await send(stranger, cmd, 403);
    assert.equal(result.code, 'FAMILY_FORBIDDEN');
    assert.equal(result.state, undefined);
  }
  const first = await send(child, status);
  assert.deepEqual((await H.request(f.server, 'GET', api + '?gameId=' + gameId, undefined, child)).body, first);
  assert.equal((await H.request(f.server, 'GET', api + '?gameId=' + gameId, undefined, stranger)).status, 403);
  assert.deepEqual(first.settings, defaults());
  assert.equal(first.remainingMs, 900000);
  assert.equal(first.availablePoints, 50);
  assert.equal(first.bankMs, 0);
  for (const cmd of [gift('time', 10), configure(defaults()), action('approve', { requestId:randomUUID() })]) {
    assert.equal((await send(child, cmd, 403)).code, 'PARENT_ROLE_REQUIRED');
  }
  await send(parent, session()('start'), 403);
  await send(child, { ...status, gameId: '../data' }, 404);
  for (const cmd of [exchange('fert'), { ...exchange('time'), points: 1 }, { ...exchange('coins'), amount: 999 }]) {
    await send(child, cmd, 400);
  }
  await send(parent, gift('time', -1), 400);
  const settings = { ...defaults(), coins: { enabled: true, points: 4, amount: 13, limit: 1 } };
  await send(parent, configure(settings));
  await send(child, exchange('coins'), 409);
  const purchase = exchange('coins', 2);
  const both = await Promise.all([send(child, purchase), send(child, purchase)]);
  for (const result of both) {
    assert.equal(result.queuedCoins, 13);
    assert.equal(result.availablePoints, 46);
  }
  assert.equal((await send(child, { ...purchase, kind:'time' }, 400)).code, 'ACTION_ID_REUSED');
  assert.equal((await send(child, exchange('coins', 2), 409)).code, 'OFFER_LIMIT');
  assert.equal((await send(foreign, status)).queuedCoins, 0);
  const state = (await ledger()).state;
  assert.deepEqual(M.totals(state), { earned: 50, spent: 4, available: 46 });
  assert.equal(state.redemptions.length, 1);
  assert.equal(state.redemptions[0].gameId, gameId);
  const deletion = { type:'redemption.delete', id:'remove-game', redemptionId:state.redemptions[0].id, restorePoints:true };
  assert.equal((await H.request(f.server, 'POST', '/api/action', { revision:3, action:deletion }, parent)).status, 400);
  assert.equal(M.totals((await ledger()).state).spent, 4);
});

test('approval, denial and withdrawal are independent of pending wishes and recheck points at approval', async t => {
  const { parent, child, send, ordinary, ledger } = await setup(t);
  await ordinary({ id:'book', type:'reward.save', reward: { name:'书', points:49, category:'daily', enabled:true, icon:'pencil' } });
  const rewardId = (await ledger()).state.rewards[0].id;
  await ordinary({ id:'book-wish', type:'redemption.request', rewardId });
  const initial = await ledger();
  const rules = { ...defaults(), approval:true };
  await send(parent, configure(rules));
  const time = exchange('time', 2), coins = exchange('coins', 2);
  await send(child, time);
  await send(child, exchange('time', 2), 409);
  const pending = await send(child, coins);
  assert.equal(pending.pending.length, 2);
  assert.equal(pending.bankMs, 0);
  assert.deepEqual(await ledger(), initial);
  await send(child, action('cancel', { requestId:coins.id }));
  await send(parent, action('reject', { requestId:time.id }));
  assert.deepEqual((await send(child, status)).pending, []);
  assert.deepEqual(await ledger(), initial);
  const replacement = exchange('time', 2);
  await send(child, replacement);
  const approve = action('approve', { requestId:replacement.id });
  const success = await send(parent, approve);
  assert.equal(success.bankMs, 300000);
  assert.equal(success.availablePoints, 45);
  assert.equal((await send(parent, approve)).bankMs, 300000);
  await send(parent, action('approve', {requestId:replacement.id}), 409);
  assert.deepEqual((await ledger()).state.requests, initial.state.requests);
  const ask = exchange('coins', 2);
  await send(child, ask);
  assert.equal((await ordinary({id:'use-up',type:'reward.redeem',rewardName:'玩具',expectedPoints:45})).status, 200);
  assert.equal((await send(parent, action('approve', { requestId:ask.id }), 409)).code, 'INSUFFICIENT_POINTS');
  assert.equal((await send(parent, status)).pending.length, 1);
  assert.equal((await send(parent, configure({ ...rules, enabled:false }, 2))).pending.length, 0);
  await send(child, session()('start'), 409);
  await send(child, exchange('time', 3), 409);
});

test('grant and debit roll back together on database failure and retry only once', async t => {
  const { f, child, send, ledger } = await setup(t);
  const command = exchange('time');
  await f.database.exec("CREATE TRIGGER fail_order BEFORE INSERT ON saas_game_receipts BEGIN SELECT RAISE(ABORT, 'rollback'); END");
  const snapshot = await ledger();
  await send(child, command, 503);
  assert.deepEqual(await ledger(), snapshot);
  assert.equal((await send(child, status)).bankMs, 0);
  await f.database.exec('DROP TRIGGER fail_order');
  await send(child, command);
  const retry = await send(child, command);
  assert.equal(retry.bankMs, 300000);
  assert.equal(retry.availablePoints, 45);
  assert.equal(retry.counts.time, 1);
});

test('one playable device, versioned cloud progress, atomic coin delivery and no charge during preload', async t => {
  const { f, parent, child, send, ledger, engine } = await setup(t);
  const other = { ...await H.login(f, parent.email, H.PASSWORD, f.server, {role:'child'}), familyId:parent.familyId };
  const base = engine.create();
  const first = session(), second = session();
  const giftCoins = gift('coins', 22);
  await send(parent, giftCoins);
  await send(parent, giftCoins);
  const before = await send(child, exchange('coins'));
  assert.equal(before.queuedCoins, 32);
  const open = await send(child, first('start'));
  assert.equal(open.state.coins, base.coins + 32);
  assert.equal(open.state.earned, base.earned + 32);
  assert.equal((await send(child, first('start'))).state.coins, open.state.coins);
  assert.equal((await send(parent, status)).queuedCoins, 0);
  f.clock.value += 11000;
  assert.equal((await send(child, first('pulse'))).remainingMs, 900000);
  assert.equal((await send(other, second('start'), 409)).code, 'GAME_BUSY');
  assert.equal((await send(other, first('pulse'), 409)).code, 'PLAY_EXPIRED');
  const update = { ...open.state, name:'桃花溪' };
  const save = first('save', { saveRevision:open.saveRevision, state:update, saveId:randomUUID() });
  f.clock.value += 4100;
  const saved = await send(child, save);
  assert.equal(saved.saveRevision, open.saveRevision + 1);
  assert.equal((await send(child, save)).saveRevision, saved.saveRevision);
  await send(child, { ...save, state:{...update, name:'旧进度'} }, 409);
  await send(child, { ...save, op:'leave', saveId:randomUUID(), state:open.state }, 409);
  await send(child, { ...save, saveRevision:saved.saveRevision, state:{...update, coins:-1} }, 400);
  await send(parent, gift('coins', 5));
  f.clock.value += 2100;
  await send(child, first('stop'));
  const next = await send(other, second('start'));
  assert.equal(next.remainingMs, 893800);
  assert.equal(next.state.name, '桃花溪');
  assert.equal(next.state.coins, base.coins + 37);
  assert.equal((await ledger()).revision, 3);
  await send(child, save, 409);
  await send(other, second('pulse'));
  f.clock.value += 1100;
  await send(other, second('leave', { saveRevision:next.saveRevision, state:{...next.state, name:'再见'} }));
  const third = session();
  const resume = await send(child, third('start'));
  assert.equal(resume.remainingMs, 892700);
  assert.equal(resume.state.name, '再见');
  await send(child, third('pulse'));
  f.clock.value += 90000;
  assert.equal((await send(other, session()('start'))).remainingMs, 877700);
});

test('bank persists across days and server restarts, time cap and weekday window stop play, family deletion cascades', async t => {
  const { f, parent, child, send, ledger } = await setup(t);
  const play = session();
  f.clock.value = Date.parse('2026-11-16T22:34:55+08:00');
  const rules = { ...defaults(), freeMinutes:0, maxMinutes:1, weekday:{start:'22:00',end:'22:35'} };
  await send(parent, configure(rules));
  await send(child, play('start'), 409);
  await send(child, exchange('time', 2));
  await send(parent, gift('time', 5));
  assert.equal((await send(child, play('start'))).remainingMs, 5000);
  await send(child, play('pulse'));
  f.clock.value += 5000;
  assert.equal((await send(child, play('pulse'))).remainingMs, 0);
  await send(child, play('stop'));
  await send(child, session()('start'), 409);
  f.clock.value = Date.parse('2026-11-17T22:00:00+08:00');
  await f.server.closeSaas();
  f.server = await f.start({ database:await f.openDatabase(), migrate:false });
  const view = await send(child, status);
  assert.equal(view.bankMs, 595000);
  assert.equal(view.counts.time, 0);
  assert.equal(view.remainingMs, 60000);
  const next = session();
  await send(child, next('start'));
  for (let i = 0; i < 5; i++) {
    await send(child, next('pulse'));
    f.clock.value += 12000;
  }
  assert.equal((await send(child, status)).bankMs, 535000);
  assert.equal((await send(child, status)).remainingMs, 0);
  await send(child, session()('start'), 409);
  assert.equal(M.totals((await ledger()).state).spent, 5);
  await f.database.query('DELETE FROM saas_families WHERE id=$1', [child.familyId]);
  for (const table of ['saas_game_saves','saas_game_receipts','saas_game_controls']) {
    assert.equal((await f.database.query('SELECT * FROM ' + table)).rowCount, 0);
  }
});

test('daily total and per-session limits are enforced independently', async t => {
  const { f, parent, child, send } = await setup(t);
  await send(parent, configure({ ...defaults(), freeMinutes: 0, maxMinutes: 2, sessionMinutes: 1 }));
  await send(parent, gift('time', 5));
  const first = session();
  const opened = await send(child, first('start'));
  assert.equal(opened.remainingMs, 60000);
  assert.equal(opened.sessionRemainingMs, 60000);
  await send(child, first('pulse'));
  for (let i = 0; i < 5; i++) {
    f.clock.value += 10000;
    const reply = await send(child, first('pulse'));
    assert.equal(reply.sessionRemainingMs, (50 - i * 10) * 1000);
  }
  f.clock.value += 10000;
  assert.equal((await send(child, first('pulse'), 409)).code, 'SESSION_LIMIT');
  await send(child, first('stop'));
  const second = session();
  const next = await send(child, second('start'));
  assert.equal(next.remainingMs, 60000);
  assert.equal(next.sessionRemainingMs, 60000);
  await send(child, second('pulse'));
  for (let i = 0; i < 5; i++) {
    f.clock.value += 10000;
    await send(child, second('pulse'));
  }
  f.clock.value += 10000;
  const dailyExhausted = await send(child, second('pulse'));
  assert.equal(dailyExhausted.remainingMs, 0);
  await send(child, second('stop'));
  assert.equal((await send(child, session()('start'), 409)).code, 'GAME_CLOSED');
});

test('a legacy settings payload receives the default per-session limit', async t => {
  const { parent, send } = await setup(t);
  const legacy = { ...defaults(), freeMinutes: 5, maxMinutes: 5 };
  delete legacy.sessionMinutes;
  const result = await send(parent, configure(legacy));
  assert.equal(result.settings.sessionMinutes, 15);
});

test('the family frame requires a child session and iframe navigation', async t => {
  const { f, parent, child } = await setup(t);
  const entry = '/games/taoxi-grove/index.html';
  const read = (user, headers = {}, file = entry) => H.request(f.server, 'GET', file, undefined, user, { headers });
  assert.equal((await read(null)).status, 401);
  assert.equal((await read(parent)).status, 403);
  assert.equal((await read(child, { 'Sec-Fetch-Dest':'document' })).status, 403);
  for (const file of [entry + '.gz', '/games/taoxi-grove/version.json', '/saas/taoxi-grove.cjs']) {
    assert.equal((await read(child, {}, file)).status, 404);
  }
});

test('the authenticated child iframe loads the pinned private page, engine and response headers', { skip: privateBundleSkip }, async t => {
  const { f, child } = await setup(t);
  const entry = '/games/taoxi-grove/index.html';
  const page = fs.readFileSync(path.join(__dirname, '..', entry + '.gz'));
  const version = require('../games/taoxi-grove/version.json');
  const sha = data => createHash('sha256').update(data).digest('hex');
  assert.match(version.commit, /^[a-f0-9]{40}$/);
  assert.equal(sha(page), version.pageSha256);
  assert.equal(sha(fs.readFileSync(require.resolve('../saas/taoxi-grove.cjs'))), version.engineSha256);
  const headers = { 'Sec-Fetch-Dest':'iframe' };
  const success = await H.request(f.server, 'GET', entry, undefined, child, { headers });
  assert.equal(success.status, 200);
  assert.equal(sha(success.body), sha(gunzipSync(page)));
  assert.ok(success.body.includes('ttjf-grove-v1'));
  assert.match(success.headers['content-security-policy'], /sandbox allow-scripts/);
  assert.doesNotMatch(success.headers['content-security-policy'], /allow-same-origin/);
  assert.match(success.headers['content-security-policy'], /connect-src 'none'/);
  const gzip = await H.request(f.server, 'HEAD', entry, undefined, child, { headers: { ...headers, 'Accept-Encoding':'gzip, deflate, br' } });
  assert.equal(gzip.headers['content-encoding'], 'gzip');
  assert.equal(+gzip.headers['content-length'], page.length);
});

test('the last receipt is still returned when a lost purchase response exhausts the request limit', async t => {
  const { f, child, send, ledger } = await setup(t);
  const request = exchange('time');
  await send(child, request);
  const scope = require('../saas/security.cjs').digest('games:exchange:' + child.familyId + ':' + child.userId);
  await f.database.query('UPDATE saas_rate_limits SET count=60 WHERE scope=$1', [scope]);
  assert.equal((await send(child, exchange('coins'), 429)).code, 'RATE_LIMITED');
  assert.equal((await send(child, request)).bankMs, 300000);
  assert.equal((await ledger()).state.redemptions.length, 1);
});

test('a closing play session keeps its final save slot without spending extra time', async t => {
  const { f, parent, child, send } = await setup(t);
  const one = session(), two = session();
  const initial = await send(child, one('start'));
  await send(child, one('pulse'));
  const saveId = randomUUID();
  await send(child, one('save', { saveRevision:initial.saveRevision, saveId, state:{...initial.state, name:'溪边'} }));
  f.clock.value += 15300;
  assert.equal((await send(child, two('start'), 409)).code, 'GAME_BUSY');
  await send(child, one('leave', { saveRevision:initial.saveRevision, saveId, state:{...initial.state, name:'溪岸'} }));
  const resume = await send(child, two('start'));
  assert.equal(resume.state.name, '溪岸');
  assert.equal(resume.remainingMs, 885000);
  await send(child, two('pulse'));
  f.clock.value += 400;
  await send(parent, configure({...defaults(), enabled:false}));
  f.clock.value += 5400;
  assert.equal((await send(child, two('pulse'))).remainingMs, 0);
  await send(child, two('save', { saveRevision:resume.saveRevision, state:{...resume.state, name:'云溪'} }));
  await send(child, two('stop'));
  assert.equal((await send(parent, configure(defaults(), 2))).remainingMs, 884600);
  assert.equal((await send(child, session()('start'))).state.name, '云溪');
});

test('a full purse rejects an undeliverable exchange without charging or blocking re-entry', async t => {
  const { child, send, ledger } = await setup(t);
  const play = session();
  const { saveRevision, state } = await send(child, play('start'));
  await send(child, play('pulse'));
  await send(child, play('leave', { saveRevision, state:{...state, coins:1e12} }));
  assert.equal((await send(child, exchange('coins'), 409)).code, 'COIN_LIMIT');
  assert.equal((await ledger()).state.redemptions.length, 0);
  assert.equal((await send(child, session()('start'))).state.coins, 1e12);
});
