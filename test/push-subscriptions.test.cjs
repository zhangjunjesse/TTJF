'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const H = require('../saas/testing.cjs');
const { validPushEndpoint } = require('../saas/push-subscriptions.cjs');

const endpoint = 'https://fcm.googleapis.com/fcm/send/opaque-device';
function keys() {
  const ecdh = crypto.createECDH('prime256v1');
  return { p256dh: ecdh.generateKeys().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
}
const publicKey = keys().p256dh;

test('accepts only canonical HTTPS provider channels, including the Edge WNS token', () => {
  for (const value of [endpoint, 'https://updates.push.services.mozilla.com/wpush/v2/token',
    'https://web.push.apple.com/QWE', 'https://wns2-a.notify.windows.com/w/?token=abc%2Fdef']) {
    assert.equal(validPushEndpoint(value), true);
  }
  for (const value of [null, 'https://localhost/test', endpoint.replace('https:', 'http:'),
    endpoint.replace('.com/', '.com:444/'), endpoint.replace('fcm.', 'x@fcm.'), endpoint + '?secret=1',
    endpoint + '#token', endpoint.replace('.com', '.com.example.com'), endpoint + 'a'.repeat(4096),
    'https://foo.notify.windows.com/w/?token=x&destination=other']) assert.equal(validPushEndpoint(value), false);
});

test('device opt-in, retry, confirmed rebind and opt-out obey current family and login', async t => {
  const f = await H.fixture(t, { pushTransport: { publicKey, send: async () => {} } });
  const owner = await H.family(f, await H.register(f, 'push-owner@example.test'));
  const other = await H.family(f, await H.register(f, 'push-other@example.test'));
  const request = (action, body, user = owner, options) => H.request(f.server, action === 'config' ? 'GET' : 'POST',
    '/api/push/' + action, body, user, options);
  const scope = { familyId: owner.familyId, userId: owner.userId, enabled: true };
  const otherScope = { familyId: other.familyId, userId: other.userId, enabled: true };
  const subscription = { endpoint, expirationTime: null, keys: keys() };
  assert.deepEqual((await request('config')).body, { ...scope, publicKey });
  assert.equal((await request('config', undefined, { ...owner, familyId: other.familyId })).status, 403);
  assert.equal((await request('subscribe', { subscription }, owner, { noCsrf: true })).status, 403);
  const device = async () => (await f.database.query('SELECT id,created_at FROM saas_push_subscriptions')).rows[0];
  assert.deepEqual((await request('subscribe', { subscription })).body, { ...scope, subscribed: true });
  const original = await device();
  f.clock.value += 1000;
  assert.deepEqual((await request('subscribe', { subscription })).body, { ...scope, subscribed: true });
  assert.deepEqual(await device(), original);
  assert.deepEqual((await request('status', { endpoint }, other)).body, { ...otherScope, subscribed: false });
  await request('unsubscribe', { endpoint }, other);
  assert.deepEqual((await request('status', { endpoint })).body, { ...scope, subscribed: true });
  const changed = { ...subscription, keys: keys() };
  assert.equal((await request('subscribe', { subscription: changed }, other)).status, 400);
  assert.deepEqual(await device(), original);
  assert.deepEqual((await request('subscribe', { subscription }, other)).body, { ...otherScope, subscribed: true });
  const rebound = await device();
  assert.notEqual(rebound.id, original.id);
  assert.ok(+rebound.created_at > +original.created_at);
  assert.deepEqual((await request('status', { endpoint })).body, { ...scope, subscribed: false });
  await f.database.query('INSERT INTO saas_push_deliveries(subscription_id,task_id,due_at,attempts) VALUES($1,$2,$3,1)',
    [rebound.id, 'task', f.clock.value]);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual((await request('unsubscribe', { endpoint }, other)).body, { ...otherScope, subscribed: false });
  }
  assert.equal(await device(), undefined);
  assert.equal((await f.database.query('SELECT 1 FROM saas_push_deliveries')).rowCount, 0);
  for (const invalid of [{ ...subscription, keys: { ...subscription.keys, auth: 'short' } },
    { ...subscription, keys: { ...subscription.keys, p256dh: Buffer.alloc(65, 4).toString('base64url') } },
    { ...subscription, expirationTime: f.clock.value - 1 }]) {
    assert.equal((await request('subscribe', { subscription: invalid })).status, 400);
  }
  await H.request(f.server, 'POST', '/api/auth/logout', {}, owner);
  assert.equal((await request('status', { endpoint })).status, 401);
});

test('unconfigured push reports unavailable and accepts no enrollment', async t => {
  const f = await H.fixture(t, { pushTransport: null });
  const owner = await H.family(f, await H.register(f, 'push-disabled@example.test'));
  assert.deepEqual((await H.request(f.server, 'GET', '/api/push/config', undefined, owner)).body,
    { familyId: owner.familyId, userId: owner.userId, enabled: false, publicKey: null });
  const result = await H.request(f.server, 'POST', '/api/push/subscribe', { subscription: { endpoint, keys: keys() } }, owner);
  assert.equal(result.status, 503);
  assert.equal((await f.database.query('SELECT 1 FROM saas_push_subscriptions')).rowCount, 0);
});

test('removing a family member or deleting a login removes just its device subscriptions', async t => {
  const f = await H.fixture(t, { pushTransport: { publicKey, send: async () => {} } });
  const owner = await H.family(f, await H.register(f, 'push-scope@example.test'));
  const member = await H.invite(f, owner, await H.register(f, 'push-member@example.test'));
  const memberEndpoint = endpoint + '-member';
  async function subscribe(user, address) {
    const response = await H.request(f.server, 'POST', '/api/push/subscribe',
      { subscription: { endpoint: address, keys: keys() } }, user);
    assert.equal(response.status, 200);
  }
  await subscribe(owner, endpoint);
  await subscribe(member, memberEndpoint);
  const device = (await f.database.query('SELECT id FROM saas_push_subscriptions WHERE endpoint=$1', [memberEndpoint])).rows[0];
  await f.database.query('INSERT INTO saas_push_deliveries(subscription_id,task_id,due_at,attempts) VALUES($1,$2,$3,1)',
    [device.id, 'private-task', f.clock.value]);
  await f.database.query('DELETE FROM saas_memberships WHERE family_id=$1 AND user_id=$2', [member.familyId, member.userId]);
  assert.equal((await H.request(f.server, 'POST', '/api/push/status', { endpoint: memberEndpoint }, member)).status, 403);
  assert.deepEqual((await f.database.query('SELECT endpoint FROM saas_push_subscriptions')).rows, [{ endpoint }]);
  assert.equal((await f.database.query('SELECT 1 FROM saas_push_deliveries')).rowCount, 0);
  await f.database.query('DELETE FROM saas_sessions WHERE user_id=$1', [owner.userId]);
  assert.equal((await f.database.query('SELECT 1 FROM saas_push_subscriptions')).rowCount, 0);
});

test('logged-out or expired old session allows a new session with rotated keys to replace the same endpoint', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const f = await H.fixture(t, { pushTransport: { publicKey, send: async () => {} } });
  const owner = await H.family(f, await H.register(f, 'push-stale-owner@example.test'));
  const other = await H.family(f, await H.register(f, 'push-stale-other@example.test'));
  const subscribe = (user, sub) => H.request(f.server, 'POST', '/api/push/subscribe', { subscription: sub }, user);
  const firstKeys = keys(), secondKeys = keys(), thirdKeys = keys();
  assert.equal((await subscribe(owner, { endpoint, keys: firstKeys })).status, 200);
  // Active owner blocks another session with different keys.
  assert.equal((await subscribe(other, { endpoint, keys: secondKeys })).status, 400);
  // After owner logs out, old session is revoked so other can replace the stale endpoint with new keys.
  assert.equal((await H.request(f.server, 'POST', '/api/auth/logout', {}, owner)).status, 200);
  assert.deepEqual((await subscribe(other, { endpoint, keys: secondKeys })).body, {
    familyId: other.familyId, userId: other.userId, enabled: true, subscribed: true
  });
  // After other's session expires, a fresh session can replace the expired endpoint with rotated keys.
  const freshOwner = await H.login(f, 'push-stale-owner@example.test');
  freshOwner.familyId = owner.familyId;
  await f.database.query('UPDATE saas_sessions SET expires_at=$2 WHERE user_id=$1', [other.userId, new Date(f.clock.value - 1000)]);
  assert.deepEqual((await subscribe(freshOwner, { endpoint, keys: thirdKeys })).body, {
    familyId: freshOwner.familyId, userId: freshOwner.userId, enabled: true, subscribed: true
  });
  const rows = (await f.database.query('SELECT user_id,family_id,auth FROM saas_push_subscriptions WHERE endpoint=$1', [endpoint])).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].user_id, freshOwner.userId);
  assert.equal(rows[0].auth, thirdKeys.auth);

  // Verify push-sw.js truncates oversized notification tag to 200 chars.
  const listeners = {};
  let shown;
  const self = {
    addEventListener(type, fn) { listeners[type] = fn; },
    registration: { showNotification(title, options) { shown = { title, options }; return Promise.resolve(); } },
    clients: { openWindow() { return Promise.resolve(); } }
  };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '..', 'push-sw.js'), 'utf8'), { self });
  let pending;
  listeners.push({ data: { json: () => ({ familyId: 'fam-1', taskId: 'task-1', title: '带水杯', tag: 't'.repeat(300) }) }, waitUntil(p) { pending = p; } });
  await pending;
  assert.equal(shown.options.tag.length, 200);
});
