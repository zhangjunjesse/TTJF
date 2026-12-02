'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const https = require('node:https');
const { PassThrough, Writable } = require('node:stream');
const webPush = require('web-push');
const ece = require('node:module').createRequire(require.resolve('web-push'))('http_ece');
const H = require('../saas/testing.cjs');
const { webPushFromEnv } = require('../saas/web-push-transport.cjs');

function keys() {
  const pair = webPush.generateVAPIDKeys();
  return { WEB_PUSH_SUBJECT: 'mailto:operator@example.test', WEB_PUSH_PUBLIC_KEY: pair.publicKey, WEB_PUSH_PRIVATE_KEY: pair.privateKey };
}

test('Web Push requires a complete matching key pair, fails without printing keys, and is optional', () => {
  assert.equal(webPushFromEnv({}), null);
  const config = keys();
  assert.equal(webPushFromEnv(config).publicKey, config.WEB_PUSH_PUBLIC_KEY);
  for (const broken of [{ WEB_PUSH_PRIVATE_KEY: config.WEB_PUSH_PRIVATE_KEY }, { ...config, WEB_PUSH_PUBLIC_KEY: keys().WEB_PUSH_PUBLIC_KEY }]) {
    assert.throws(() => webPushFromEnv(broken), error =>
      error.message.includes('Invalid Web Push configuration') && !error.message.includes(config.WEB_PUSH_PRIVATE_KEY));
  }
});

test('after restart a saved family reminder reaches the HTTPS transport as a signed, encrypted push for the subscribed device', { timeout: 12000 }, async t => {
  const config = keys();
  const device = crypto.createECDH('prime256v1');
  const authSecret = crypto.randomBytes(16);
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/integration-device',
    keys: { auth: authSecret.toString('base64url'), p256dh: device.generateKeys().toString('base64url') } };
  const outgoing = Promise.withResolvers();
  t.mock.method(https, 'request', (options, onResponse) => {
    const chunks = [];
    return new Writable({
      write(bytes, _encoding, next) { chunks.push(bytes); next(); },
      final(next) {
        const response = new PassThrough();
        response.statusCode = 201; response.headers = {};
        onResponse(response); response.resume(); response.end();
        outgoing.resolve({ options, bytes: Buffer.concat(chunks) }); next();
      }
    });
  });
  const fixture = await H.fixture(t, { pushTransport: webPushFromEnv(config) });
  const parent = await H.family(fixture, await H.register(fixture, 'push-flow@example.test'));
  const api = (path, body) => H.request(fixture.server, 'POST', path, body, parent);
  await H.setup(fixture, parent);
  const subscribed = await api('/api/push/subscribe', { subscription });
  assert.equal(subscribed.status, 200, subscribed.body.code);
  const action = { id: 'new-reminder', type: 'task.save', task: { title: '带上水杯', type: 'task', date: '2026-11-16', time: '22:31' } };
  const grant = await H.grant(fixture, parent, action);
  const saved = await api('/api/action', { revision: 2, grant, action });
  assert.equal(saved.status, 200, saved.body.code);
  await fixture.server.closeSaas();
  fixture.clock.value += 61000;
  await fixture.start();
  const { options, bytes } = await outgoing.promise;
  assert.equal(options.hostname, 'fcm.googleapis.com');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['Content-Encoding'], 'aes128gcm');
  const signature = /^vapid t=([^,]+),\s*k=(\S+)$/.exec(options.headers.Authorization);
  assert.ok(signature);
  assert.equal(signature[2], config.WEB_PUSH_PUBLIC_KEY);
  const [header, claims, sig] = signature[1].split('.');
  const jwk = Buffer.from(signature[2], 'base64url');
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256',
    x: jwk.subarray(1, 33).toString('base64url'), y: jwk.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(header + '.' + claims), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).aud, 'https://fcm.googleapis.com');
  const payload = JSON.parse(ece.decrypt(bytes, { version: 'aes128gcm', privateKey: device, authSecret }));
  assert.equal(payload.familyId, parent.familyId);
  assert.equal(payload.taskId, saved.body.state.tasks[0].id);
  assert.equal(payload.title, action.task.title);
});
