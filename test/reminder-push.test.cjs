'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createECDH, randomBytes, randomUUID } = require('node:crypto');
const H = require('../saas/testing.cjs');
const { createReminderPush } = require('../saas/reminder-push.cjs');

async function fixture(t) {
  const f = await H.fixture(t);
  const owner = await H.family(f, await H.register(f, 'push-owner@example.test'));
  const db = f.database;
  const store = { database: db, transaction: fn => db.transaction(fn) };
  async function addDevice(suffix, user = owner) {
    const id = randomUUID();
    const publicKey = createECDH('prime256v1').generateKeys().toString('base64url');
    await db.query(`INSERT INTO saas_push_subscriptions(id,endpoint,p256dh,auth,session_hash,family_id,user_id,created_at)
      SELECT $1,$2,$6,$7,token_hash,$3,$4,$5 FROM saas_sessions WHERE user_id=$4 AND revoked_at IS NULL LIMIT 1`,
    [id, 'https://fcm.googleapis.com/fcm/send/' + suffix, owner.familyId, user.userId, new Date(f.clock.value), publicKey, randomBytes(16).toString('base64url')]);
    return id;
  }
  async function setTasks(tasks) {
    await db.query(`UPDATE saas_families SET revision=revision+1,state=json_set(state,'$.tasks',json($2)) WHERE id=$1`,
      [owner.familyId, tasks]);
  }
  function service(send) {
    const worker = createReminderPush({ store, now: () => new Date(f.clock.value), send });
    t.after(() => worker.close());
    return worker;
  }
  return { ...f, owner, db, store, addDevice, setTasks, service };
}

// Fixture clock starts at 22:30 Shanghai.
const task = { id: 'reading', title: '开始读书', date: '2026-11-16', time: '22:31' };

test('a protected reschedule delivers once at the new time and a protected cancellation stays silent', async t => {
  const f = await fixture(t);
  await H.setup(f, f.owner);
  await f.addDevice('calendar');
  let revision = 1;
  async function change(action) {
    const response = await H.request(f.server, 'POST', '/api/action', { action, revision }, f.owner);
    assert.equal(response.status, 200, response.body.code);
    revision = response.body.revision;
  }
  const meeting = { title: '家长会', date: '2026-11-20', time: '15:00' };
  await change({ id: 'create-meeting', type: 'task.save', task: meeting });
  await change({ id: 'move-meeting', type: 'task.save', task: { id: 'task-create-meeting', time: '16:00' } });
  await change({ id: 'create-cancelled', type: 'task.save', task: meeting });
  await change({ id: 'create-deleted', type: 'task.save', task: meeting });
  await change({ id: 'delete-meeting', type: 'task.delete', taskId: 'task-create-deleted' });
  await change({ id: 'cancel-meeting', type: 'task.cancel', taskId: 'task-create-cancelled' });
  const sent = [];
  const worker = f.service(async (_, payload) => sent.push(payload));
  f.clock.value = Date.parse('2026-11-20T15:00:00+08:00');
  await worker.tick();
  assert.deepEqual(sent, []);
  f.clock.value += 3600000;
  await worker.tick();
  await worker.tick();
  assert.deepEqual(sent.map(p => [p.taskId, p.dueAt]), [['task-create-meeting', '2026-11-20T08:00:00.000Z']]);
});

test('due Shanghai reminders reach each enrolled device once, including across restarts and concurrent ticks', async t => {
  const f = await fixture(t);
  await f.addDevice('phone');
  await f.addDevice('tablet');
  await f.setTasks([task, ...[
    { time: '' }, { deleted: true }, { done: true }, { ackAt: '2026-11-16T14:28:00Z' },
    { time: '22:29' }, { date: '2026-11-17' }
  ].map((change, index) => ({ ...task, id: 'ignored-' + index, ...change }))]);
  const sent = [];
  const send = async (device, message) => { sent.push({ device, message }); };
  const worker = f.service(send);
  await worker.tick();
  assert.equal(sent.length, 0);
  f.clock.value += 62_000;
  await f.addDevice('too-late');
  await Promise.all([worker.tick(), worker.tick()]);
  await worker.close();
  await f.service(send).tick();
  assert.deepEqual(sent.map(item => item.device.endpoint.split('/').pop()).sort(), ['phone', 'tablet']);
  assert.deepEqual(sent[0].message, { familyId: f.owner.familyId, title: task.title, taskId: task.id,
    dueAt: '2026-11-16T14:31:00.000Z', tag: 'ttjf-reminder:' + f.owner.familyId + ':reading:' + Date.parse('2026-11-16T14:31:00Z') });
  assert.deepEqual(sent[0].message, sent[1].message);
  await f.setTasks([{ ...task, snoozeUntil: '2026-11-16T14:41:00Z' }]);
  const snoozed = f.service(send);
  await snoozed.tick();
  assert.equal(sent.length, 2);
  f.clock.value += 10 * 60_000;
  await snoozed.tick();
  assert.equal(sent.length, 5);
  assert.notEqual(sent.at(-1).message.tag, sent[0].message.tag);
});

test('retry picks up the latest title and drops acknowledged, completed, deleted, or rescheduled occurrences', async t => {
  const f = await fixture(t);
  await f.addDevice('retry');
  const tasks = Array.from({ length: 5 }, (_, i) => ({ ...task, id: 't-' + i }));
  await f.setTasks(tasks);
  const sent = [];
  let failing = true;
  const worker = f.service(async (_, payload) => {
    sent.push(payload);
    if (failing) throw Object.assign(new Error(), { statusCode: 503 });
  });
  f.clock.value += 60_000;
  await worker.tick();
  assert.equal(sent.length, 5);
  failing = false;
  await f.setTasks(tasks.map((row, i) => ({ ...row, ...[
    { title: '新标题' }, { ackAt: new Date(f.clock.value).toISOString() }, { done: true }, { deleted: true }, { time: '22:35' }
  ][i] })));
  await worker.tick();
  assert.equal(sent.length, 5);
  f.clock.value += 60_000;
  await worker.tick();
  assert.deepEqual(sent.slice(5).map(p => p.title), ['新标题']);
  f.clock.value += 3 * 60_000;
  await worker.tick();
  assert.equal(sent.at(-1).taskId, 't-4');
  f.clock.value += 61 * 60_000;
  await worker.tick();
  assert.equal(sent.length, 7);
  assert.equal((await f.db.query('SELECT count(*) AS n FROM saas_push_deliveries')).rows[0].n, 0);
});

test('lost subscriptions are removed and sessions are checked again before each send', async t => {
  const f = await fixture(t);
  const gone = await f.addDevice('gone');
  const member = await H.invite(f, f.owner, await H.register(f, 'member@example.test'));
  await f.addDevice('live', member);
  await f.setTasks([task, { ...task, id: 'again' }]);
  const attempts = [];
  const worker = f.service(async device => {
    const label = device.endpoint.split('/').pop();
    attempts.push(label);
    if (label === 'gone') throw Object.assign(new Error(), { statusCode: 410 });
    await f.db.query('UPDATE saas_sessions SET revoked_at=$1 WHERE user_id=$2', [new Date(f.clock.value), member.userId]);
  });
  f.clock.value += 60_000;
  await worker.tick();
  assert.deepEqual(attempts.sort(), ['gone', 'live']);
  assert.equal((await f.db.query('SELECT 1 FROM saas_push_subscriptions WHERE id=$1', [gone])).rowCount, 0);
  await worker.tick();
  assert.equal(attempts.length, 2);
});


test('provider retries stop after five attempts and expired sessions stay silent', async t => {
  const f = await fixture(t);
  await f.addDevice('transient');
  const member = await H.invite(f, f.owner, await H.register(f, 'expired@example.test'));
  await f.addDevice('expired', member);
  await f.db.query('UPDATE saas_sessions SET expires_at=$1 WHERE user_id=$2', [new Date(f.clock.value), member.userId]);
  await f.setTasks([task]);
  const calls = [];
  const worker = f.service(async device => {
    calls.push(device.endpoint.split('/').pop());
    throw Object.assign(new Error(), { statusCode: 429 });
  });
  for (const elapsed of [1, 1, 2, 4, 8, 16]) {
    f.clock.value += elapsed * 60_000;
    await worker.tick();
  }
  assert.deepEqual(calls, Array(5).fill('transient'));
  // A previously unseen, already stale occurrence after a service interruption.
  await f.setTasks([{ ...task, id: 'missed' }]);
  f.clock.value += 60 * 60_000;
  await worker.tick();
  assert.equal(calls.length, 5);
});

test('a slow push cannot age other devices out of the catch-up window', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 12; i++) await f.addDevice('device-' + i);
  await f.setTasks([task]);
  f.clock.value += 60 * 60_000;
  const sent = [];
  const worker = f.service(async device => {
    sent.push(device.endpoint);
    if (sent.length === 1) {
      // Let ready devices drain before simulating a timeout past the cutoff.
      await new Promise(resolve => setImmediate(resolve));
      f.clock.value += 61_000;
      throw new Error('timeout');
    }
  });
  await Promise.all([worker.tick(), worker.tick()]);
  assert.equal(new Set(sent).size, 12);
  assert.equal(sent.length, 12);
  await worker.tick();
  assert.equal(sent.length, 12);
});

test('a ninth device keeps its place in the recovery window when all senders time out', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 9; i++) await f.addDevice('device-' + i);
  await f.setTasks([task]);
  f.clock.value += 61 * 60_000 - 1000;
  const sent = [];
  const release = Promise.withResolvers();
  const worker = f.service(async device => {
    sent.push(device.endpoint);
    if (sent.length <= 8) {
      if (sent.length === 8) {
        f.clock.value += 5000;
        release.resolve();
      }
      await release.promise;
      throw new Error('timeout');
    }
  });
  await worker.tick();
  assert.equal(new Set(sent).size, 9);
  assert.equal((await f.db.query('SELECT 1 FROM saas_push_deliveries WHERE retry_at IS NULL')).rowCount, 1);
  await worker.tick();
  assert.equal(sent.length, 9);
});

test('a queued ninth device survives an unrelated family edit at the catch-up cutoff', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 9; i++) await f.addDevice('device-' + i);
  await f.setTasks([task]);
  f.clock.value += 61 * 60_000 - 1000;
  const sent = [];
  const busy = Promise.withResolvers(), release = Promise.withResolvers();
  const worker = f.service(async device => {
    sent.push(device.endpoint);
    if (sent.length === 8) busy.resolve();
    await release.promise;
  });
  const tick = worker.tick();
  try {
    await busy.promise;
    await f.db.query("UPDATE saas_families SET revision=revision+1,state=json_set(state,'$.childName','新名字') WHERE id=$1",
      [f.owner.familyId]);
    f.clock.value += 5000;
  } finally {
    release.resolve();
    await tick;
  }
  assert.equal(new Set(sent).size, 9);
  await worker.tick();
  assert.equal(sent.length, 9);
});

test('waiting reminders use the current title and skip moved or cancelled occurrences', async t => {
  const f = await fixture(t);
  await f.addDevice('phone');
  const tasks = ['first', 'renamed', 'moved', 'cancelled'].map(id => ({ ...task, id }));
  await f.setTasks(tasks);
  f.clock.value += 60_000;
  const sent = [];
  const worker = f.service(async (_, payload) => {
    sent.push([payload.taskId, payload.title]);
    if (payload.taskId === 'first') {
      await f.setTasks([tasks[0], { ...tasks[1], title: '新标题' }, { ...tasks[2], time: '22:35' }, { ...tasks[3], deleted: true }]);
    }
  });
  await worker.tick();
  assert.deepEqual(sent, [['first', task.title], ['renamed', '新标题']]);
  await worker.tick();
  assert.equal(sent.length, 2);
  f.clock.value += 4 * 60_000;
  await worker.tick();
  assert.deepEqual(sent.slice(2), [['moved', task.title]]);
});

test('push concurrency is bounded and queued devices are reauthorized before sending', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 12; i++) await f.addDevice('device-' + i);
  await f.setTasks([task]);
  f.clock.value += 60_000;
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const sent = [];
  const worker = f.service(async device => {
    sent.push(device.endpoint);
    started.resolve();
    await release.promise;
  });
  const tick = worker.tick();
  try {
    await started.promise;
    await new Promise(resolve => setImmediate(resolve));
    await f.db.query('UPDATE saas_sessions SET revoked_at=$1', [new Date(f.clock.value)]);
  } finally {
    release.resolve();
    await tick;
  }
  assert.equal(sent.length, 8);
});

test('a receipt error does not let tick or shutdown finish while another send is pending', async t => {
  const f = await fixture(t);
  await f.addDevice('delivered');
  await f.addDevice('pending');
  await f.setTasks([task]);
  f.clock.value += 60_000;
  await f.db.exec(`CREATE TEMP TRIGGER reject_receipt BEFORE UPDATE ON saas_push_deliveries
    WHEN NEW.retry_at IS NULL BEGIN SELECT RAISE(ABORT, 'receipt failed'); END;`);
  const release = Promise.withResolvers();
  const worker = f.service(async device => {
    if (device.endpoint.endsWith('/pending')) {
      await release.promise;
      throw new Error('timeout');
    }
  });
  let finished = false;
  const tick = worker.tick().finally(() => { finished = true; });
  const failed = assert.rejects(tick, /receipt failed/);
  await new Promise(resolve => setImmediate(resolve));
  const early = finished;
  const closing = worker.close();
  release.resolve();
  await failed;
  assert.equal(early, false);
  await assert.rejects(closing, /receipt failed/);
  const retries = await f.db.query('SELECT 1 FROM saas_push_deliveries WHERE retry_at=$1', [f.clock.value + 60_000]);
  assert.equal(retries.rowCount, 1);
});

async function localProvider(t, handle) {
  const http = require('node:http');
  const server = http.createServer((req, res) => { req.resume(); handle(req, res); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  t.mock.method(require('node:https'), 'request', (options, callback) =>
    http.request({ ...options, hostname: '127.0.0.1', port: server.address().port }, callback));
  const { publicKey, privateKey } = require('web-push').generateVAPIDKeys();
  return require('../saas/web-push-transport.cjs').webPushFromEnv({
    WEB_PUSH_PUBLIC_KEY: publicKey, WEB_PUSH_PRIVATE_KEY: privateKey, WEB_PUSH_SUBJECT: 'mailto:operator@example.test'
  }).send;
}

test('a truncated push response retries just that device and the next device receives its reminder', { timeout: 4500 }, async t => {
  const f = await fixture(t);
  await f.addDevice('phone');
  await f.addDevice('tablet');
  await f.setTasks([task]);
  f.clock.value += 60_000;
  const paths = [];
  const send = await localProvider(t, (req, res) => {
    paths.push(req.url);
    if (paths.length === 1) {
      res.writeHead(201, { 'Content-Length': 20 });
      res.write('x', () => res.destroy());
    } else {
      res.writeHead(paths.length === 2 ? 201 : 410);
      res.end();
    }
  });
  const worker = createReminderPush({ store: f.store, now: () => new Date(f.clock.value), send });
  await worker.tick();
  assert.deepEqual([...paths].sort(), ['/fcm/send/phone', '/fcm/send/tablet']);
  const receipts = (await f.db.query('SELECT attempts,retry_at FROM saas_push_deliveries ORDER BY retry_at')).rows;
  assert.deepEqual(receipts, [{ attempts: 1, retry_at: null }, { attempts: 1, retry_at: f.clock.value + 60_000 }]);
  await worker.tick();
  assert.equal(paths.length, 2);
  f.clock.value += 60_000;
  await worker.tick();
  assert.deepEqual(paths.slice(2), [paths[0]]);
  assert.deepEqual((await f.db.query('SELECT endpoint FROM saas_push_subscriptions')).rows,
    [{ endpoint: 'https://fcm.googleapis.com' + paths[1] }]);
  await worker.close();
});

test('a provider that continuously streams a response cannot hold shutdown past the send deadline', { timeout: 12_000 }, async t => {
  const f = await fixture(t);
  await f.addDevice('stream');
  await f.setTasks([task]);
  f.clock.value += 60_000;
  const started = Promise.withResolvers(), disconnected = Promise.withResolvers();
  const send = await localProvider(t, (_req, res) => {
    res.writeHead(201);
    res.write('x');
    started.resolve();
    const interval = setInterval(() => res.write('x'), 100);
    res.once('close', () => { clearInterval(interval); disconnected.resolve(); });
  });
  const worker = createReminderPush({ store: f.store, now: () => new Date(f.clock.value), send });
  const tick = worker.tick();
  await started.promise;
  await Promise.all([worker.close(), tick, disconnected.promise]);
  assert.deepEqual((await f.db.query('SELECT attempts,retry_at FROM saas_push_deliveries')).rows,
    [{ attempts: 1, retry_at: f.clock.value + 60_000 }]);
});
