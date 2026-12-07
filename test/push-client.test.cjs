'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));

function device(options = {}) {
  let family = 'first', binding = options.binding, subscribed = !!options.binding, prompts = 0;
  const requests = [];
  const subscription = { endpoint: 'https://push.example.test/device', toJSON() { return { endpoint: this.endpoint }; } };
  if (options.previousKey) {
    subscription.options = { applicationServerKey: options.previousKey.buffer };
    subscription.unsubscribe = async () => { subscribed = false; };
  }
  const manager = {
    getSubscription: async () => subscribed ? subscription : null,
    subscribe: async config => { assert.equal(config.userVisibleOnly, true); subscribed = true; return subscription; }
  };
  const notification = { permission: 'default', requestPermission() { prompts++; return options.permission || Promise.resolve('granted'); } };
  const window = {
    atob, __TTJF_SAAS__: true, PushManager: {}, Notification: notification,
    navigator: { serviceWorker: { register: async () => {}, ready: Promise.resolve({ pushManager: manager }) } },
    FamilySaas: {
      ready: () => true, capture: () => family, current: scope => scope === family,
      request(method, url, body, done, flags) {
        assert.equal(flags.business, true);
        requests.push({ family, method, url, body });
        if (url.endsWith('/config')) return done(200, { enabled: !options.disabled, publicKey: 'AQ' });
        if (url.endsWith('/subscribe')) binding = family;
        if (url.endsWith('/unsubscribe') && binding === family) binding = null;
        done(200, { subscribed: binding === family });
      }
    }
  };
  Object.assign(window.navigator, options.navigator);
  if (options.denied) notification.permission = 'denied';
  vm.runInNewContext(source('push-client.js'), { window, Uint8Array });
  return {
    status: () => window.FamilyPush.status(() => {}),
    toggle: window.FamilyPush.toggle,
    changeFamily() { family = 'second'; window.FamilyPush.reset(); },
    requests, get prompts() { return prompts; }, get binding() { return binding; }
  };
}

test('permission is requested on the enabling click, and enrollment and removal use the active family', async () => {
  const d = device();
  d.status(); await settle();
  assert.equal(d.prompts, 0);
  assert.equal(d.status().action, '开启');
  const enabled = d.toggle();
  assert.equal(d.prompts, 1);
  await enabled;
  assert.equal(d.binding, 'first');
  assert.equal(d.status().action, '关闭');
  d.changeFamily(); d.status(); await settle();
  assert.equal(d.status().action, '开启');
  assert.equal(d.binding, 'first');
  await d.toggle();
  assert.equal(d.binding, 'second');
  await d.toggle();
  assert.equal(d.binding, null);
  assert.equal(d.status().action, '开启');
});

test('rotating the application key offers re-enrollment instead of showing an unusable binding as enabled', async () => {
  const d = device({ binding: 'first', previousKey: new Uint8Array([42]) });
  d.status(); await settle();
  assert.equal(d.status().action, '开启');
  await d.toggle();
  assert.equal(d.status().action, '关闭');
  assert.ok(d.requests.some(r => r.url === '/api/push/subscribe'));
});

test('changing family while a permission prompt is open cannot bind the device', async () => {
  let respond;
  const permission = new Promise(resolve => { respond = resolve; });
  const d = device({ permission });
  d.status(); await settle();
  const pending = d.toggle();
  d.changeFamily(); respond('granted'); await pending;
  assert.equal(d.requests.some(r => r.url.endsWith('/subscribe')), false);
});

test('blocked, unsupported, iOS browser and missing configuration explain how to proceed', async () => {
  for (const [options, message] of [
    [{ denied: true }, /设置中允许/],
    [{ navigator: { serviceWorker: null } }, /不支持/],
    [{ navigator: { userAgent: 'iPhone' } }, /主屏幕/],
    [{ disabled: true }, /尚未配置/]
  ]) {
    const d = device(options);
    d.status(); await settle();
    assert.match(d.status().note, message);
    assert.equal(d.status().action, '');
    assert.equal(d.prompts, 0);
  }
});

test('worker shows the reminder with no page and opens a fixed local route on click', async () => {
  const listeners = {}, shown = [], urls = [];
  const self = {
    registration: { showNotification: async (title, options) => shown.push({ title, options }) },
    clients: { openWindow: async url => urls.push(url) },
    addEventListener(type, handler) { listeners[type] = handler; }
  };
  vm.runInNewContext(source('push-sw.js'), { self });
  assert.equal(listeners.fetch, undefined);
  const payload = { familyId: 'family-b', taskId: 'task:01', title: '带水杯', tag: 'tag:1', url: 'https://example.test/' };
  let work;
  const waitUntil = promise => { work = promise; };
  listeners.push({ data: { json: () => payload }, waitUntil }); await work;
  assert.equal(shown[0].options.body, '带水杯');
  assert.equal(shown[0].options.tag, 'tag:1');
  for (const data of [shown[0].options.data, { familyId: 'family/&task=a', taskId: 't' }]) {
    listeners.notificationclick({ notification: { data, close() {} }, waitUntil }); await work;
  }
  assert.deepEqual(urls, ['/#reminder=family-b&task=task:01', '/']);
});
