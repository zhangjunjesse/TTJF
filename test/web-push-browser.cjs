'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Q = require('./saas-browser.cjs');

async function run() {
  Q.phase('web-push');
  const pushed = Promise.withResolvers();
  const env = await Q.initialize({ pushTransport: {
    publicKey: require('web-push').generateVAPIDKeys().publicKey,
    send: async (_subscription, payload) => pushed.resolve(payload)
  } });
  const page = await env.newPage();
  Q.active(page);
  const context = page.browserContext();
  await context.overridePermissions(env.origin, ['notifications']);
  const device = crypto.createECDH('prime256v1');
  const fakeSubscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/ttjf-browser-test',
    keys: { p256dh: device.generateKeys().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
  await page.evaluateOnNewDocument(value => {
    let subscription;
    PushManager.prototype.getSubscription = async () => subscription || null;
    PushManager.prototype.subscribe = async () => (subscription = { endpoint: value.endpoint, toJSON: () => value });
  }, fakeSubscription);
  const headers = await Q.signInFixture(page, 'web-push-' + Q.RUN + '@example.test');
  const familyId = await Q.fixtureFamily(headers, '提醒家庭', '提醒测试');
  await page.goto(env.origin); await Q.ready(page, familyId);
  await Q.check('Phone settings opt in, opt out, and bind the device again over the scoped API', async () => {
    await Q.click(page, Q.action('preferences'));
    const toggle = Q.action('push-toggle');
    for (const name of ['subscribe', 'unsubscribe', 'subscribe']) {
      await page.waitForFunction(selector => !document.querySelector(selector)?.disabled, {}, toggle);
      const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/push/' + name, { timeout: 6500 });
      await Q.click(page, toggle);
      assert.equal((await response).status(), 200);
    }
    await Q.shot(page, 'system-notifications-enabled');
  });
  const authHeaders = { ...headers, 'X-Family-ID': familyId };
  async function write(route, body) {
    const result = await env.request(route, { method: 'POST', headers: authHeaders, body });
    assert.equal(result.status, 200, result.body.code); return result.body;
  }
  const due = env.now() + 120000, title = '带水杯去上课';
  const setup = await write('/api/action', { revision: 1, action: { id: 'setup', type: 'parent.setup', method: 'pin', pin: Q.PIN, confirmPin: Q.PIN } });
  const revision = setup.revision;
  const action = { id: 'water-reminder', type: 'task.save', task: { type: 'task', title,
    date: Q.M.dateKey(new Date(due), 'Asia/Shanghai'), time: Q.M.calendarParts(new Date(due), 'Asia/Shanghai').time } };
  const challenge = await write('/api/parent/challenge', { revision, action });
  const { grant } = await write('/api/parent/verify', { challengeId: challenge.challengeId, answer: Q.PIN });
  const saved = await write('/api/action', { revision, action, grant });
  const taskId = saved.state.tasks[0].id;
  await Q.check('With the application tab closed, its service worker displays the due reminder in Chromium', async () => {
    const observer = await context.newPage();
    await observer.goto(env.origin + '/assets/favicon.svg');
    const cdp = await observer.createCDPSession();
    const registration = Promise.withResolvers();
    cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      const found = registrations.find(r => r.scopeURL === env.origin + '/' && !r.isDeleted);
      if (found) registration.resolve(found.registrationId);
    });
    await cdp.send('ServiceWorker.enable');
    const registrationId = await bounded(registration.promise);
    await page.close();
    await env.setClock(due + 1000); await env.restart();
    const payload = await bounded(pushed.promise);
    assert.equal(payload.taskId, taskId);
    await cdp.send('ServiceWorker.deliverPushMessage', { origin: env.origin, registrationId, data: JSON.stringify(payload) });
    await observer.waitForFunction(async title => {
      const worker = await navigator.serviceWorker.ready;
      return (await worker.getNotifications()).some(n => n.body === title);
    }, { timeout: 8000 }, title);
    const target = await observer.evaluate(async () => {
      const [notification] = await (await navigator.serviceWorker.ready).getNotifications();
      const target = notification.data; notification.close(); return target;
    });
    assert.deepEqual(target, { familyId, taskId });
    await observer.goto(env.origin + '/#reminder=' + target.familyId + '&task=' + target.taskId);
    await observer.waitForFunction(title => document.querySelector('.sheet [name="title"]')?.value === title, { timeout: 6500 }, title);
    await Q.shot(observer, 'opened-reminder');
  });
  assert.deepEqual(Q.report.pageErrors, []);
}

function bounded(promise) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Expected Web Push event was not observed')), 8000);
  })]).finally(() => clearTimeout(timer));
}

Q.report.boundaries.push('Chromium PushManager enrollment and the external push provider are simulated. The HTTP subscription, SQLite scheduler and service worker notification are real. The notification destination is opened directly. Mobile lock screens require separate device acceptance.');
Q.execute(run);
