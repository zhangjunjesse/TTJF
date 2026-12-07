'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../saas/testing.cjs');
const M = require('../model.js');
const S = require('../saas/security.cjs');

const URL = '/api/parent/device';
const state = async (f, user) => (await H.request(f.server, 'GET', '/api/state', undefined, user)).body;
const setting = (f, user, body, server = f.server) => H.request(server, body === undefined ? 'GET' : 'POST', URL, body, user);
async function enable(f, user, credential = H.PIN, server = f.server) {
  const response = await setting(f, user, { enabled: true, scopeVersion: 2, credential }, server);
  assert.equal(response.status, 200, response.body.code);
  assert.deepEqual(response.body, { enabled: true, scopeVersion: 2, familyId: user.familyId, userId: user.userId });
}
async function protectedAction(f, user, action, revision) {
  const grant = await H.grant(f, user, action, revision);
  const result = await H.request(f.server, 'POST', '/api/action', { revision, action, grant }, user);
  assert.equal(result.status, 200, result.body.code);
  return result.body;
}
const count = async (f, suffix = '', values = []) => (await f.database.query('SELECT count(*) AS n FROM saas_parent_devices ' + suffix, values)).rows[0].n;

test('parent device defaults, credentials and API boundary preserve private family state', async t => {
  const f = await H.fixture(t), owner = await H.family(f, await H.register(f, 'device-boundary@example.test'));
  const off = { enabled: false, familyId: owner.familyId, userId: owner.userId };
  assert.deepEqual((await setting(f, owner)).body, off);
  assert.equal((await setting(f, owner, { enabled: true, credential: H.PIN })).body.code, 'PARENT_SETUP_REQUIRED');
  assert.deepEqual((await setting(f, owner, { enabled: false })).body, off);
  await H.setup(f, owner);
  const before = await state(f, owner);
  for (const body of [{}, { enabled: 'true' }, { enabled: 1 }, { enabled: true, credential: 123456 },
    { enabled: true, credential: 'x'.repeat(129) }, { enabled: false, familyId: owner.familyId }]) {
    assert.equal((await setting(f, owner, body)).body.code, 'VALIDATION_ERROR');
  }
  for (const credential of [undefined, H.PASSWORD, '000000']) {
    assert.equal((await setting(f, owner, { enabled: true, ...(credential === undefined ? {} : { credential }) })).body.code, 'VERIFICATION_FAILED');
  }
  await enable(f, owner);
  await enable(f, owner);
  assert.equal(await count(f), 1, 'enable retries do not duplicate the scoped preference');
  assert.deepEqual(await state(f, owner), before, 'preference changes do not change the ledger, version or parent projection');
  const meta = await H.request(f.server, 'GET', '/api/meta', undefined, owner);
  assert.deepEqual(meta.body.parent, { configured: true, method: 'pin' });
  assert.deepEqual((await setting(f, owner)).body, { enabled: true, scopeVersion: 2, familyId: owner.familyId, userId: owner.userId });
  for (const options of [{ noCsrf: true }, { noOrigin: true }, { headers: { Origin: 'https://other.example.test' } }]) {
    const denied = await H.request(f.server, 'POST', URL, { enabled: false }, owner, options);
    assert.equal(denied.status, 403);
    assert.equal((await setting(f, owner)).body.enabled, true);
  }
  const wrongMethod = await H.request(f.server, 'PATCH', URL, { enabled: false }, owner);
  assert.equal(wrongMethod.status, 405); assert.equal(wrongMethod.headers.allow, 'GET, POST');
  assert.equal((await setting(f, { ...owner, familyId: undefined })).body.code, 'FAMILY_REQUIRED');
  const outsider = await H.register(f, 'device-outsider@example.test');
  for (const method of ['GET', 'POST']) {
    const body = method === 'POST' ? { enabled: true, credential: H.PIN } : undefined;
    for (const [actor, status] of [[{ ...outsider, familyId: owner.familyId }, 403], [null, 401]]) {
      const denied = await H.request(f.server, method, URL, body, actor, { headers: { 'X-Family-ID': owner.familyId } });
      assert.equal(denied.status, status); assert.equal(denied.body.enabled, undefined);
      assert.equal(denied.body.parent, undefined); assert.equal(denied.body.state, undefined);
    }
  }
  await f.database.query('UPDATE saas_users SET verified_at=NULL WHERE id=$1', [owner.userId]);
  assert.equal((await setting(f, owner)).body.code, 'EMAIL_UNVERIFIED');
  assert.equal((await setting(f, owner, { enabled: false })).body.code, 'EMAIL_UNVERIFIED');
  await f.database.query('UPDATE saas_users SET verified_at=$2 WHERE id=$1', [owner.userId, new Date(f.clock.value)]);
  const stored = (await f.database.query('SELECT * FROM saas_parent_devices')).rows[0];
  assert.deepEqual(Object.keys(stored).sort(), ['created_at', 'family_id', 'scope_version', 'session_hash', 'user_id']);
  assert.equal(stored.session_hash, S.digest(owner.cookie.split('=')[1]));
  assert.ok(!JSON.stringify(stored).includes(H.PIN));
  assert.ok(!JSON.stringify(stored).includes(H.PASSWORD));
  assert.ok(!JSON.stringify(stored).includes(owner.cookie.split('=')[1]));
  assert.equal((await H.request(f.server, 'GET', '/saas/migrations/004-parent-devices.sql')).status, 404);
});

test('parent device whitelist preserves action validation, receipts, versions and explicit grants', async t => {
  const f = await H.fixture(t), second = await f.start();
  const owner = await H.family(f, await H.register(f, 'device-actions@example.test'));
  await H.setup(f, owner); await enable(f, owner);
  let revision = 2;
  const award = { ...H.credit('device-award', 20), saveAsTemplate: true };
  const first = await H.request(f.server, 'POST', '/api/action', { revision, action: award }, owner);
  assert.equal(first.status, 200); revision = first.body.revision;
  assert.equal(M.totals(first.body.state).earned, 20); assert.equal(first.body.state.pointItems.length, 1);
  const replay = await H.request(second, 'POST', '/api/action', { revision: 2, action: award }, owner);
  assert.equal(replay.status, 200); assert.equal(replay.body.revision, revision);
  assert.equal(replay.body.state.points.length, 1);
  assert.equal((await H.request(second, 'POST', '/api/action', { revision, action: { ...award, points: 50 } }, owner)).body.code, 'ACTION_ID_REUSED');
  const raced = await Promise.all([f.server, second].map((server, i) => H.request(server, 'POST', '/api/action',
    { revision, action: H.credit('device-race-' + i, 5) }, owner)));
  assert.deepEqual(raced.map(item => item.status).sort(), [200, 409]);
  revision++;
  assert.equal((await state(f, owner)).state.points.length, 2);
  const rejected = [
    { id: 'device-parent-change', type: 'parent.configure', method: 'pin', pin: '135790' },
    { id: 'device-profile', type: 'profile.update', childName: '更名' },
    { id: 'device-settings', type: 'settings.update', settings: {} },
    { id: 'device-unknown', type: 'future.action' }
  ];
  for (const action of rejected) {
    assert.equal((await H.request(f.server, 'POST', '/api/action', { revision, action }, owner)).body.code, 'PARENT_REQUIRED', action.type);
  }
  const invalidGrant = await H.request(f.server, 'POST', '/api/action', { revision, action: H.credit('device-forged'), grant: S.token() }, owner);
  assert.equal(invalidGrant.body.code, 'GRANT_INVALID', 'an explicit grant is still validated while bypass is enabled');
  const rewardAction = { id: 'device-reward-save', type: 'reward.save', reward: { name: '小礼物', points: 2, category: 'daily' } };
  const withReward = await protectedAction(f, owner, rewardAction, revision++);
  const rewardId = withReward.state.rewards[0].id;
  const direct = { id: 'device-redeem', type: 'reward.redeem', rewardId, expectedPoints: 2 };
  const redeemed = await H.request(f.server, 'POST', '/api/action', { revision, action: direct }, owner);
  assert.equal(redeemed.status, 200); revision++;
  assert.equal(M.totals(redeemed.body.state).spent, 2);
  const request = await H.request(f.server, 'POST', '/api/action', { revision, action: { id: 'device-request', type: 'redemption.request', rewardId } }, owner);
  assert.equal(request.status, 200); revision++;
  const approve = { id: 'device-approve', type: 'redemption.approve', requestId: request.body.state.requests[0].id, expectedPoints: 2 };
  const approved = await H.request(f.server, 'POST', '/api/action', { revision, action: approve }, owner);
  assert.equal(approved.status, 200); revision++;
  assert.equal(M.totals(approved.body.state).spent, 4);
  const stable = await state(f, owner);
  for (const action of [H.credit('device-negative', -1), { ...direct, id: 'device-wrong-price', expectedPoints: 1 },
    { ...approve, id: 'device-already-approved' }, { ...direct, id: 'device-missing-reward', rewardId: 'missing' }]) {
    assert.equal((await H.request(f.server, 'POST', '/api/action', { revision, action }, owner)).body.code, 'VALIDATION_ERROR');
  }
  assert.deepEqual(await state(f, owner), stable);
  const expensive = await protectedAction(f, owner, { id: 'device-expensive-save', type: 'reward.save', reward: { name: '大礼物', points: 999, category: 'daily' } }, revision++);
  assert.equal((await H.request(f.server, 'POST', '/api/action', { revision,
    action: { id: 'device-insufficient', type: 'reward.redeem', rewardId: expensive.state.rewards[1].id } }, owner)).body.code, 'VALIDATION_ERROR');
  const authorized = H.credit('device-normal-grant');
  const grant = await H.grant(f, owner, authorized, revision);
  assert.equal((await H.request(second, 'POST', '/api/action', { revision, action: authorized, grant }, owner)).status, 200);
  assert.equal((await f.database.query('SELECT count(*) AS n FROM saas_parent_grants WHERE token_hash=$1', [S.digest(grant)])).rows[0].n, 0);
});

test('legacy parent device cannot manage gifts or reminders until explicitly upgraded and verified', async t => {
  const f = await H.fixture(t), owner = await H.family(f, await H.register(f, 'device-upgrade@example.test'));
  await H.setup(f, owner);
  await protectedAction(f, owner, { id: 'make-gift', type: 'reward.save', reward: { id: 'gift', name: '积木', points: 2, category: 'daily' } }, 2);
  await protectedAction(f, owner, { id: 'make-task', type: 'task.save', task: { id: 'task', title: '喝水', date: M.dateKey(new Date(f.clock.value), 'Asia/Shanghai') } }, 3);
  // Reopen the pre-upgrade schema with the original login, ledger and device row intact.
  await f.server.closeSaas();
  await f.database.exec('ALTER TABLE saas_parent_devices DROP COLUMN scope_version; DELETE FROM saas_schema_migrations WHERE version=8;');
  await f.database.query('INSERT INTO saas_parent_devices(session_hash,family_id,user_id,created_at) VALUES($1,$2,$3,$4)',
    [S.digest(owner.cookie.split('=')[1]), owner.familyId, owner.userId, new Date(f.clock.value)]);
  f.server = await f.start();
  const submit = async action => H.request(f.server, 'POST', '/api/action', { revision: (await state(f, owner)).revision, action }, owner);
  const edit = { id: 'edit-gift', type: 'reward.save', reward: { id: 'gift', points: 1 } };
  const remove = { id: 'delete-task', type: 'task.delete', taskId: 'task' };
  const before = await state(f, owner);
  const attempts = [await submit(edit), await submit(remove)];
  assert.deepEqual(attempts.map(r => r.status), [403, 403]);
  assert.deepEqual(attempts.map(r => r.body.code), ['PARENT_REQUIRED', 'PARENT_REQUIRED']);
  assert.deepEqual(await state(f, owner), before);
  assert.equal((await setting(f, owner)).body.scopeVersion, 1);
  assert.equal((await submit(H.credit('old-award', 10))).status, 200);
  assert.equal((await submit({ id: 'old-redeem', type: 'reward.redeem', rewardId: 'gift', expectedPoints: 2 })).status, 200);
  const request = await submit({ id: 'old-request', type: 'redemption.request', rewardId: 'gift' });
  assert.equal((await submit({ id: 'old-approve', type: 'redemption.approve', requestId: request.body.state.requests[0].id, expectedPoints: 2 })).status, 200);
  const ledger = await state(f, owner);
  const composite = [
    { ...H.credit('old-new-category'), newCategoryName: '新分类' },
    { id: 'old-new-gift', type: 'reward.redeem', rewardName: '新礼品', quantity: 1, expectedPoints: 2 }
  ];
  const denied = [];
  for (const action of composite) denied.push((await submit(action)).status);
  assert.deepEqual(denied, [403, 403]);
  assert.deepEqual(await state(f, owner), ledger);
  assert.equal((await setting(f, owner, { enabled: true, credential: H.PIN })).body.scopeVersion, 1);
  assert.equal((await setting(f, owner, { enabled: true, scopeVersion: 2, credential: '000000' })).body.code, 'VERIFICATION_FAILED');
  assert.equal((await setting(f, owner, { enabled: true, scopeVersion: 3, credential: H.PIN })).body.code, 'VALIDATION_ERROR');
  assert.equal((await submit(edit)).body.code, 'PARENT_REQUIRED');
  await enable(f, owner);
  assert.equal((await setting(f, owner)).body.scopeVersion, 2);
  assert.equal((await submit(edit)).status, 200);
  assert.equal((await submit(remove)).status, 200);
  for (const action of composite) assert.equal((await submit(action)).status, 200);
  assert.equal((await setting(f, owner, { enabled: false })).body.enabled, false);
  assert.equal((await submit(H.credit('revoked-award'))).body.code, 'PARENT_REQUIRED');
  assert.equal((await submit({ id: 'revoked-restore', type: 'task.restore', taskId: 'task' })).body.code, 'PARENT_REQUIRED');
});

test('daily gift, template, reminder and supply changes require a grant unless this login enabled the device', async t => {
  const f = await H.fixture(t), owner = await H.family(f, await H.register(f, 'device-management@example.test'));
  const otherLogin = { ...await H.login(f, owner.email), familyId: owner.familyId };
  await H.setup(f, owner); await enable(f, owner);
  let revision = 2;
  const actions = [
    { type: 'reward.save', reward: { id: 'gift', name: '滑冰鞋', category: 'daily', points: 150 } },
    { type: 'reward.save', reward: { id: 'gift', points: 120, enabled: false } },
    { type: 'pointItem.save', item: { id: 'rule', name: '收书包', points: 4 } },
    { type: 'pointItem.delete', itemId: 'rule' },
    { type: 'task.save', task: { id: 'reminder', title: '带好水杯', date: M.dateKey(new Date(f.clock.value), 'Asia/Shanghai') } },
    { type: 'task.delete', taskId: 'reminder' },
    { type: 'task.restore', taskId: 'reminder' },
    H.credit('allowance', 6),
    { type: 'pet.buy', itemId: 'snack', quantity: 2, expectedPoints: 6 }
  ];
  for (const input of actions) {
    const body = { revision, action: { ...input, id: 'daily-' + revision } };
    const denied = await H.request(f.server, 'POST', '/api/action', body, otherLogin);
    assert.equal(denied.body.code, 'PARENT_REQUIRED', input.type + ' on a separate login');
    const accepted = await H.request(f.server, 'POST', '/api/action', body, owner);
    assert.equal(accepted.status, 200, input.type + ': ' + JSON.stringify(accepted.body.code));
    assert.equal(accepted.body.revision, ++revision);
  }
  const family = await state(f, owner);
  assert.deepEqual(family.state.rewards.map(row => [row.name, row.points, row.enabled]), [['滑冰鞋', 120, false]]);
  assert.equal(family.state.pointItems.length, 0);
  assert.deepEqual(family.state.tasks.map(row => [row.title, row.deleted]), [['带好水杯', false]]);
  assert.deepEqual(M.totals(family.state), { earned: 6, spent: 6, available: 0 });
});

test('parent device scope isolates accounts, logins and families and disabling takes effect at submission', async t => {
  const f = await H.fixture(t), second = await f.start();
  const owner = await H.family(f, await H.register(f, 'device-scope@example.test'), '家庭A');
  const otherFamily = await H.family(f, owner, '家庭B');
  await H.setup(f, owner); await H.setup(f, otherFamily);
  const otherLogin = { ...await H.login(f, owner.email), familyId: owner.familyId };
  const parent = await H.invite(f, owner, await H.register(f, 'device-parent@example.test'));
  await enable(f, owner);
  for (const actor of [otherLogin, parent, otherFamily]) {
    assert.equal((await setting(f, actor)).body.enabled, false);
    assert.equal((await H.request(f.server, 'POST', '/api/action', { revision: 2, action: H.credit('device-scope-denied') }, actor)).body.code, 'PARENT_REQUIRED');
  }
  assert.equal((await setting(f, owner, undefined, second)).body.enabled, true, 'a server restart does not erase the current login preference');
  await enable(f, otherFamily); await enable(f, otherLogin); await enable(f, parent);
  const draft = { revision: 2, action: H.credit('device-before-off') };
  assert.equal((await setting(f, owner, { enabled: false }, second)).body.enabled, false);
  assert.equal((await H.request(f.server, 'POST', '/api/action', draft, owner)).body.code, 'PARENT_REQUIRED');
  assert.equal((await H.request(f.server, 'POST', '/api/action', { ...draft, deviceEnabled: true }, owner)).body.code, 'PARENT_REQUIRED');
  assert.equal((await setting(f, owner, { enabled: false })).body.enabled, false, 'disable retry stays disabled');
  for (const actor of [otherLogin, parent, otherFamily]) assert.equal((await setting(f, actor)).body.enabled, true);
  const grant = await H.grant(f, owner, draft.action);
  assert.equal((await H.request(f.server, 'POST', '/api/action', { ...draft, grant }, owner)).status, 200, 'normal verification works immediately after disabling');
});

test('earned-point categories follow the login and family waiver, preserve a legacy award and replay exactly once', async t => {
  const f = await H.fixture(t);
  const owner = await H.family(f, await H.register(f, 'category-scope@example.test'));
  const otherFamily = await H.family(f, owner, '另一个家'), otherLogin = { ...await H.login(f, owner.email), familyId: owner.familyId };
  await H.setup(f, owner);
  await H.setup(f, otherFamily);
  const earned = await protectedAction(f, owner, H.credit('old-award', 8), 2);
  const old = earned.state.points[0];
  delete earned.state.pointCategories;
  await f.database.query('UPDATE saas_families SET state=$2 WHERE id=$1', [owner.familyId, earned.state]);
  const catalog = { id: 'music', type: 'pointCategory.save', category: { name: '音乐' } };
  const correction = { id: 'choose-music', type: 'points.categorize', pointId: old.id, categoryId: 'category-music' };
  const post = (actor, revision, action, server = f.server, extra = {}) =>
    H.request(server, 'POST', '/api/action', { revision, action, ...extra }, actor);
  const snapshot = await state(f, owner);
  assert.deepEqual(snapshot.state, earned.state);
  assert.equal(M.categoryAnalysis(snapshot.state, snapshot.familyDay).rows[0].categoryId, '');
  for (const action of [catalog, correction]) assert.equal((await post(owner, 3, action)).body.code, 'PARENT_REQUIRED');
  await enable(f, owner);
  for (const [actor, revision] of [[otherLogin, 3], [otherFamily, 2]]) {
    for (const action of [catalog, correction]) assert.equal((await post(actor, revision, action)).body.code, 'PARENT_REQUIRED');
  }
  const saved = await post(owner, 3, catalog);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.revision, 4);
  assert.deepEqual(saved.body.state.pointCategories.at(-1), { id: 'category-music', name: '音乐', archived: false });
  assert.deepEqual(saved.body.state.points, [old]);
  assert.equal((await post(owner, 4, correction, f.server, { grant: S.token() })).body.code, 'GRANT_INVALID');
  const second = await f.start({ database: await f.openDatabase() });
  const attempts = await Promise.all([f.server, second].map(server => post(owner, 4, correction, server)));
  for (const response of attempts) {
    assert.equal(response.status, 200);
    assert.equal(response.body.revision, 5);
    assert.deepEqual(response.body.state.points, [{ ...old, categoryId: correction.categoryId }]);
    assert.deepEqual(M.totals(response.body.state), { earned: 8, spent: 0, available: 8 });
  }
  assert.equal((await post(owner, 3, { ...correction, categoryId: '' }, second)).body.code, 'ACTION_ID_REUSED');
  assert.equal((await post(owner, 4, { ...correction, id: 'stale-category', categoryId: '' }, second)).status, 409);
  assert.equal((await H.request(f.server, 'POST', '/api/parent/challenge', {
    revision: 2, action: { ...H.credit('other-award'), categoryId: 'category-music' }
  }, otherFamily)).body.code, 'VALIDATION_ERROR');
  for (const action of [
    { id: 'duplicate', type: 'pointCategory.save', category: { name: '音乐' } },
    { ...correction, id: 'bad-category', categoryId: 'absent' },
    { ...correction, id: 'edit-price', points: 18 }
  ]) assert.equal((await post(owner, 5, action)).body.code, 'VALIDATION_ERROR');
  const persisted = (await H.request(second, 'GET', '/api/state', undefined, owner)).body;
  assert.deepEqual(persisted, attempts[0].body);
  assert.equal((await f.database.query('SELECT count(*) AS n FROM saas_action_receipts WHERE family_id=$1 AND action_id=$2',
    [owner.familyId, correction.id])).rows[0].n, 1);
  assert.equal((await setting(f, owner, { enabled: false }, second)).body.enabled, false);
  const retire = { id: 'retire-music', type: 'pointCategory.save', category: { id: 'category-music', archived: true } };
  const clear = { ...correction, id: 'clear-after-off', categoryId: '' };
  for (const action of [retire, clear]) assert.equal((await post(owner, 5, action)).body.code, 'PARENT_REQUIRED');
  const archived = await protectedAction(f, owner, retire, 5);
  assert.equal(archived.state.pointCategories.at(-1).archived, true);
  assert.deepEqual(archived.state.points, persisted.state.points);
  assert.equal((await state(f, otherFamily)).state.pointCategories.some(row => row.id === 'category-music'), false);
});

test('parent device math mode requires the current account password rather than a math answer or stale PIN', async t => {
  const f = await H.fixture(t), owner = await H.family(f, await H.register(f, 'device-math@example.test'));
  await H.setup(f, owner, 'math');
  const challenge = await H.request(f.server, 'POST', '/api/parent/challenge', { revision: 2, action: H.credit('device-math-challenge') }, owner);
  const numbers = challenge.body.question.match(/\d+/g), answer = String(+numbers[0] + +numbers[1]);
  for (const credential of [answer, H.PIN]) assert.equal((await setting(f, owner, { enabled: true, credential })).body.code, 'VERIFICATION_FAILED');
  await enable(f, owner, H.PASSWORD);
  const applied = await H.request(f.server, 'POST', '/api/action', { revision: 2, action: H.credit('device-math-award') }, owner);
  assert.equal(applied.status, 200); assert.equal(M.totals(applied.body.state).earned, 5);
  const parent = await H.register(f, 'device-math-parent@example.test');
  const ownPassword = 'Different-account-password-17';
  assert.equal((await H.request(f.server, 'POST', '/api/auth/change-password', { currentPassword: H.PASSWORD, password: ownPassword }, parent)).status, 200);
  const member = await H.invite(f, owner, parent);
  assert.equal((await setting(f, member, { enabled: true, credential: H.PASSWORD })).body.code, 'VERIFICATION_FAILED');
  await enable(f, member, ownPassword);
  assert.equal((await setting(f, member, { enabled: false })).body.enabled, false);
});

test('parent device enabling is throttled across current-family sessions while disabling remains available', async t => {
  const f = await H.fixture(t), owner = await H.family(f, await H.register(f, 'device-rates@example.test'));
  await H.setup(f, owner); await enable(f, owner);
  const otherLogin = { ...await H.login(f, owner.email), familyId: owner.familyId };
  for (let i = 0; i < 5; i++) {
    assert.equal((await setting(f, i % 2 ? otherLogin : owner, { enabled: true, credential: '000000' })).body.code, 'VERIFICATION_FAILED');
  }
  const blocked = await setting(f, otherLogin, { enabled: true, credential: H.PIN });
  assert.equal(blocked.status, 429); assert.equal(blocked.body.code, 'RATE_LIMITED'); assert.ok(+blocked.headers['retry-after'] > 0);
  assert.equal((await setting(f, owner, { enabled: false })).body.enabled, false);
  assert.equal((await H.request(f.server, 'POST', '/api/action', { revision: 2, action: H.credit('device-rate-disabled') }, owner)).body.code, 'PARENT_REQUIRED');
  f.clock.value += 300001;
  for (let i = 0; i < 10; i++) await enable(f, owner);
  assert.equal((await setting(f, owner, { enabled: true, credential: H.PIN })).body.code, 'RATE_LIMITED', 'successful enable requests are bounded too');
  assert.equal((await setting(f, owner, { enabled: false })).status, 200);
});

test('parent device changing family PIN revokes every family login and leaves other families independent', async t => {
  const f = await H.fixture(t), owner = await H.family(f, await H.register(f, 'device-pin-change@example.test'));
  const otherFamily = await H.family(f, owner, '其他家庭');
  await H.setup(f, owner); await H.setup(f, otherFamily);
  const parent = await H.invite(f, owner, await H.register(f, 'device-pin-change-parent@example.test'));
  const otherLogin = { ...await H.login(f, owner.email), familyId: owner.familyId };
  for (const actor of [owner, parent, otherLogin, otherFamily]) await enable(f, actor);
  const action = { id: 'device-new-pin', type: 'parent.configure', method: 'pin', pin: '135790', confirmPin: '135790' };
  assert.equal((await H.request(f.server, 'POST', '/api/action', { revision: 2, action }, owner)).body.code, 'PARENT_REQUIRED');
  await protectedAction(f, owner, action, 2);
  for (const actor of [owner, parent, otherLogin]) {
    assert.equal((await setting(f, actor)).body.enabled, false);
    assert.equal((await H.request(f.server, 'POST', '/api/action', { revision: 3, action: H.credit('device-revoked-pin') }, actor)).body.code, 'PARENT_REQUIRED');
  }
  assert.equal((await setting(f, otherFamily)).body.enabled, true);
  assert.equal((await setting(f, owner, { enabled: true, credential: H.PIN })).body.code, 'VERIFICATION_FAILED');
  await enable(f, owner, '135790');
  const switchToMath = { id: 'device-switch-math', type: 'parent.configure', method: 'math' };
  const challenge = await H.request(f.server, 'POST', '/api/parent/challenge', { revision: 3, action: switchToMath }, owner);
  const verified = await H.request(f.server, 'POST', '/api/parent/verify', { challengeId: challenge.body.challengeId, answer: '135790' }, owner);
  assert.equal((await H.request(f.server, 'POST', '/api/action', { revision: 3, action: switchToMath, grant: verified.body.grant }, owner)).status, 200);
  assert.equal((await setting(f, owner)).body.enabled, false, 'changing verification method revokes bypass too');
});

test('parent device changing and resetting account password revokes scoped preferences', async t => {
  const f = await H.fixture(t), owner = await H.family(f, await H.register(f, 'device-password@example.test'));
  const otherFamily = await H.family(f, owner, '密码家庭B');
  await H.setup(f, owner); await H.setup(f, otherFamily);
  const otherLogin = { ...await H.login(f, owner.email), familyId: owner.familyId };
  const parent = await H.invite(f, owner, await H.register(f, 'device-password-parent@example.test'));
  for (const actor of [owner, otherFamily, otherLogin, parent]) await enable(f, actor);
  const newPassword = 'Current-session-password-42';
  assert.equal((await H.request(f.server, 'POST', '/api/auth/change-password', { currentPassword: H.PASSWORD, password: newPassword }, owner)).status, 200);
  assert.equal(await count(f, 'WHERE user_id=$1', [owner.userId]), 0);
  for (const actor of [owner, otherFamily]) assert.equal((await setting(f, actor)).body.enabled, false);
  assert.equal((await setting(f, otherLogin)).status, 401);
  assert.equal((await setting(f, parent)).body.enabled, true);
  await enable(f, owner);
  assert.equal((await H.request(f.server, 'POST', '/api/auth/forgot-password', { email: owner.email })).status, 202);
  const token = H.mailToken(f, owner.email, 'reset');
  assert.equal((await H.request(f.server, 'POST', '/api/auth/reset-password', { token, password: 'Reset-session-password-42' })).status, 200);
  assert.equal(await count(f, 'WHERE user_id=$1', [owner.userId]), 0);
  assert.equal((await setting(f, owner)).status, 401);
  const fresh = { ...await H.login(f, owner.email, 'Reset-session-password-42'), familyId: owner.familyId };
  assert.equal((await setting(f, fresh)).body.enabled, false);
  assert.equal((await H.request(f.server, 'POST', '/api/action', { revision: 2, action: H.credit('device-after-reset') }, fresh)).body.code, 'PARENT_REQUIRED');
});

test('parent device logout and expired sessions cannot keep a trusted login alive', async t => {
  const f = await H.fixture(t, { maintenanceIntervalMs: 0 });
  const owner = await H.family(f, await H.register(f, 'device-session@example.test'));
  const otherFamily = await H.family(f, owner, '会话家庭B');
  await H.setup(f, owner); await H.setup(f, otherFamily);
  const otherLogin = { ...await H.login(f, owner.email), familyId: owner.familyId };
  for (const actor of [owner, otherFamily, otherLogin]) await enable(f, actor);
  assert.equal((await H.request(f.server, 'POST', '/api/auth/logout', {}, owner)).status, 200);
  assert.equal((await setting(f, owner)).status, 401); assert.equal(await count(f), 1);
  assert.equal((await setting(f, otherLogin)).body.enabled, true);
  const fresh = { ...await H.login(f, owner.email), familyId: owner.familyId };
  assert.equal((await setting(f, fresh)).body.enabled, false); await enable(f, fresh);
  f.clock.value += 14 * 86400000 + 1;
  for (const actor of [fresh, otherLogin]) {
    assert.equal((await setting(f, actor)).status, 401);
    assert.equal((await setting(f, actor, { enabled: true, credential: H.PIN })).status, 401);
    assert.equal((await H.request(f.server, 'POST', '/api/action', { revision: 2, action: H.credit('device-expired') }, actor)).status, 401);
  }
  await f.server.ops.cleanupExpired();
  assert.equal(await count(f), 0, 'session maintenance cascades its obsolete preferences');
});

test('parent device membership removal, leaving, account and family deletion revoke preference', async t => {
  const f = await H.fixture(t), owner = await H.family(f, await H.register(f, 'device-members@example.test'));
  await H.setup(f, owner);
  let parent = await H.invite(f, owner, await H.register(f, 'device-member-parent@example.test'));
  const otherLogin = { ...await H.login(f, parent.email), familyId: owner.familyId };
  for (const actor of [owner, parent, otherLogin]) await enable(f, actor);
  const membership = '/api/families/' + owner.familyId + '/members/' + parent.userId;
  assert.equal((await H.request(f.server, 'DELETE', membership, {}, owner)).status, 200);
  assert.equal(await count(f, 'WHERE user_id=$1', [parent.userId]), 0);
  for (const actor of [parent, otherLogin]) {
    assert.equal((await setting(f, actor)).body.code, 'FAMILY_FORBIDDEN');
    assert.equal((await H.request(f.server, 'POST', '/api/action', { revision: 2, action: H.credit('device-removed') }, actor)).body.code, 'FAMILY_FORBIDDEN');
  }
  parent = await H.invite(f, owner, parent);
  assert.equal((await setting(f, parent)).body.enabled, false, 'rejoining never revives previous approval');
  await enable(f, parent);
  assert.equal((await H.request(f.server, 'POST', '/api/families/' + owner.familyId + '/leave', {}, parent)).status, 200);
  assert.equal(await count(f, 'WHERE user_id=$1', [parent.userId]), 0);
  parent = await H.invite(f, owner, parent); await enable(f, parent);
  assert.equal((await H.request(f.server, 'POST', '/api/auth/delete-account', { email: parent.email, currentPassword: H.PASSWORD }, parent)).status, 200);
  assert.equal(await count(f, 'WHERE user_id=$1', [parent.userId]), 0);
  assert.equal((await H.request(f.server, 'DELETE', '/api/families/' + owner.familyId, { name: '测试家庭', currentPassword: H.PASSWORD }, owner)).status, 200);
  assert.equal(await count(f), 0);
});
