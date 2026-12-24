'use strict';

const { calendarTimestamp, isActiveTask } = require('../model.js');

const MINUTE = 60_000;
const CATCH_UP = 60 * MINUTE;
const MAX_ATTEMPTS = 5;
const MAX_CONCURRENT_DEVICES = 8;
const AUTHORIZED = `FROM saas_push_subscriptions p
  JOIN saas_sessions s ON s.token_hash=p.session_hash AND s.user_id=p.user_id
  JOIN saas_memberships m ON m.family_id=p.family_id AND m.user_id=p.user_id
  JOIN saas_users u ON u.id=p.user_id AND u.verified_at IS NOT NULL
  JOIN saas_families f ON f.id=p.family_id
  WHERE s.revoked_at IS NULL AND s.expires_at > $1`;

function currentTasks(json) {
  const occurrences = new Map();
  for (const task of JSON.parse(json || '[]')) {
    if (!isActiveTask(task) || task.done || !task.time || task.ackAt) continue;
    const due = Date.parse(task.snoozeUntil || calendarTimestamp(task.date, task.time, 'Asia/Shanghai'));
    occurrences.set(task.id, { id: task.id, title: task.title, due });
  }
  return occurrences;
}

function createReminderPush({ store, now = () => new Date(), send, reportError = () => {}, intervalMs = 30_000 }) {
  const db = store.database;
  const schedules = new Map();
  let running, timer, closed = false;

  async function tasksFor(client, family) {
    const cached = schedules.get(family.family_id);
    if (cached?.revision === family.revision) return cached.tasks;
    const { rows } = await client.query(`SELECT json_extract(state,'$.tasks') AS tasks
      FROM saas_families WHERE id=$1`, [family.family_id]);
    const tasks = currentTasks(rows[0].tasks);
    schedules.set(family.family_id, { revision: family.revision, tasks });
    return tasks;
  }

  async function claim(device, task) {
    return store.transaction(async client => {
      const at = new Date(now());
      // The scan fixes the catch-up window. Queue time cannot disqualify a
      // selected occurrence, but authorization and retry timing must stay live.
      if (closed || task.due > +at) return;
      const { rows } = await client.query(`SELECT p.endpoint,p.p256dh,p.auth,p.family_id,f.revision ${AUTHORIZED}
        AND p.id=$2 AND f.id=$3 AND p.created_at <= $4`,
      [at, device.id, device.family_id, new Date(task.due)]);
      if (!rows.length) return;
      const latest = await tasksFor(client, rows[0]);
      const current = latest.get(task.id);
      if (!current || current.due !== task.due) return;
      // Reserve a retry before network I/O so a stopped process can recover.
      const attempt = await client.query(`INSERT INTO saas_push_deliveries
        (subscription_id,task_id,due_at,attempts,retry_at) VALUES($1,$2,$3,1,$4)
        ON CONFLICT(subscription_id,task_id,due_at) DO UPDATE SET
          attempts=attempts+1,retry_at=excluded.retry_at
        WHERE retry_at <= $5 AND attempts < $6 RETURNING attempts`,
      [device.id, task.id, task.due, +at + 2 * MINUTE, +at, MAX_ATTEMPTS]);
      if (attempt.rowCount) return { ...rows[0], title: current.title, attempt: attempt.rows[0].attempts };
    });
  }

  async function deliver(device, task) {
    const claimed = await claim(device, task);
    if (!claimed || closed) return;
    const key = [device.id, task.id, task.due];
    let retryAt = null;
    try {
      await send({ endpoint: claimed.endpoint, keys: { p256dh: claimed.p256dh, auth: claimed.auth } }, {
        familyId: device.family_id, taskId: task.id, title: claimed.title,
        dueAt: new Date(task.due).toISOString(), tag: 'ttjf-reminder:' + device.family_id + ':' + task.id + ':' + task.due
      });
    } catch (error) {
      const status = error?.statusCode;
      if (status === 404 || status === 410) {
        await db.query('DELETE FROM saas_push_subscriptions WHERE id=$1', [device.id]);
        return;
      }
      if (claimed.attempt < MAX_ATTEMPTS && (!status || status === 408 || status === 429 || status >= 500)) {
        retryAt = +new Date(now()) + MINUTE * 2 ** (claimed.attempt - 1);
      }
      // Transport errors can contain private endpoints, keys and response bodies.
      reportError(new Error('Reminder push delivery failed' + (Number.isInteger(status) ? ' (HTTP ' + status + ')' : '')));
    }
    await db.query(`UPDATE saas_push_deliveries SET retry_at=$4
      WHERE subscription_id=$1 AND task_id=$2 AND due_at=$3 AND attempts=$5`, [...key, retryAt, claimed.attempt]);
  }

  async function run() {
    const at = new Date(now());
    await db.query('DELETE FROM saas_push_deliveries WHERE due_at < $1', [+at - CATCH_UP]);
    const devices = await store.transaction(async client => {
      const { rows } = await client.query(`SELECT p.id,p.family_id,p.created_at,f.revision ${AUTHORIZED}`, [at]);
      const active = new Set(rows.map(device => device.family_id));
      for (const familyId of schedules.keys()) if (!active.has(familyId)) schedules.delete(familyId);
      for (const device of rows) device.tasks = await tasksFor(client, device);
      return rows;
    });
    const queue = devices.values();
    async function consume() {
      while (!closed) {
        const next = queue.next();
        if (next.done) return;
        const device = next.value;
        for (const task of device.tasks.values()) {
          if (closed) return;
          if (task.due <= +at && task.due >= +at - CATCH_UP && task.due >= +device.created_at) {
            await deliver(device, task);
          }
        }
      }
    }
    // Keep tick and close waiting for in-flight sends even if a database operation fails.
    const count = Math.min(MAX_CONCURRENT_DEVICES, devices.length);
    const results = await Promise.allSettled(Array.from({ length: count }, consume));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }

  function tick() {
    if (closed) return Promise.resolve();
    if (!running) running = run().finally(() => { running = null; });
    return running;
  }
  function start() {
    if (closed || timer) return;
    const poll = () => { tick().catch(reportError); };
    timer = setInterval(poll, intervalMs);
    timer.unref?.();
    poll();
  }
  async function close() {
    closed = true;
    clearInterval(timer);
    try { await running; } finally { schedules.clear(); }
  }
  return { tick, start, close };
}

module.exports = { createReminderPush };
