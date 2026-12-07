'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { createECDH, randomBytes, randomUUID } = require('node:crypto');
const output = path.resolve(__dirname, '../.runtime/calendar-assistant/live');
process.env.TEST_ARTIFACT_DIR ||= output;
const Q = require('./saas-browser.cjs');
const { createAssistantService } = require('../assistant-service.cjs');
const { createReminderPush } = require('../saas/reminder-push.cjs');

const asOf = '2026-12-04T10:00:00+08:00';
const friday = '2026-12-11';
const prompts = ['下周五有什么事？', '那天下午三点再加个家长会。', '改到四点吧。'];
const evidence = { asOf, friday, turns: [], providerCalls: [], saves: [] };
function record(stage) {
  evidence.stage = stage;
  fs.mkdirSync(Q.OUT, { recursive: true });
  fs.writeFileSync(path.join(Q.OUT, 'calendar-acceptance.json'), JSON.stringify(evidence, null, 2));
}
function liveAssistant() {
  const settings = process.env.AI_API_KEY ? process.env : parseEnv(fs.readFileSync(path.resolve(__dirname, process.env.ASSISTANT_ENV_FILE || '../.env.saas.local'), 'utf8'));
  assert.ok(settings.AI_BASE_URL && settings.AI_API_KEY && settings.AI_MODEL && settings.AI_CHAT_ENABLED === '1', 'Missing private chat configuration');
  return createAssistantService({
    apiKey: settings.AI_API_KEY, baseUrl: settings.AI_BASE_URL, model: settings.AI_MODEL,
    chatEnabled: true, formOnly: settings.AI_FORM_ONLY === '1',
    fetch: async (url, request) => {
      assert.equal(new URL(url).origin, new URL(settings.AI_BASE_URL).origin);
      const { model } = JSON.parse(request.body);
      assert.equal(model, 'deepseek-flash');
      const call = { turn: evidence.turns.length + 1, model };
      evidence.providerCalls.push(call);
      record('contacting-model');
      let response;
      try {
        response = await fetch(url, request);
      } catch (error) {
        call.networkError = error.cause?.code || error.name;
        record('model-request-failed');
        throw error;
      }
      call.httpStatus = response.status;
      if (response.ok) {
        const envelope = await response.clone().json();
        call.tools = (envelope.choices?.[0]?.message?.tool_calls || []).map(tool => tool.function?.name);
      }
      record('received-model-response');
      return response;
    }
  });
}

async function trackPush(env, familyId, meetingId) {
  const db = env.database;
  const publicKey = createECDH('prime256v1').generateKeys().toString('base64url');
  await db.query(`INSERT INTO saas_push_subscriptions(id,endpoint,p256dh,auth,session_hash,family_id,user_id,created_at)
    SELECT $1,$2,$3,$4,s.token_hash,m.family_id,s.user_id,$5 FROM saas_sessions s
    JOIN saas_memberships m ON m.user_id=s.user_id WHERE m.family_id=$6 AND s.revoked_at IS NULL LIMIT 1`,
  [randomUUID(), 'https://fcm.googleapis.com/fcm/send/calendar-test', publicKey, randomBytes(16).toString('base64url'), new Date(asOf), familyId]);
  let now = new Date(asOf);
  const deliveries = [];
  const worker = createReminderPush({ store: { database: db, transaction: fn => db.transaction(fn) },
    now: () => now, send: async (_, payload) => deliveries.push({ id: payload.taskId, dueAt: payload.dueAt }) });
  await worker.tick();
  assert.deepEqual(deliveries, []);
  return {
    close: worker.close,
    async verify() {
      for (const time of ['15:00', '15:30', '16:00', '16:00']) {
        now = new Date(friday + 'T' + time + ':00+08:00');
        await worker.tick();
        (evidence.push ||= []).push({ time, deliveries: deliveries.slice() });
        record('checked-push-' + time);
        assert.deepEqual(deliveries, time < '16:00' ? [] : [{ id: meetingId, dueAt: now.toISOString() }]);
      }
    }
  };
}

Q.execute(async () => {
  Q.report.boundaries = ['Real model, local Edge mobile viewport, isolated SQLite. Push delivery is captured in process.'];
  Q.phase('calendar');
  record('starting-isolated-family');
  const env = await Q.initialize({ assistantService: liveAssistant() });
  env.clock(Date.parse(asOf));
  const page = await env.newPage({ width: 390, height: 844, controlledClock: true });
  Q.active(page);
  const email = 'calendar-live-' + Q.RUN + '@example.test';
  const headers = await Q.signInFixture(page, email);
  const id = await Q.fixtureFamily(headers, '提醒验收家庭', '小禾');
  const apiHeaders = { ...headers, 'X-Family-ID': id };
  const setup = await env.request('/api/action', { headers: apiHeaders, method: 'POST',
    body: { revision: 1, action: { id: randomUUID(), type: 'parent.setup', method: 'pin', pin: Q.PIN, confirmPin: Q.PIN } } });
  assert.equal(setup.status, 200);
  async function post(route, body) {
    const reply = await env.request(route, { headers: apiHeaders, method: 'POST', body });
    assert.equal(reply.status, 200, route);
    return reply.body;
  }
  let revision = setup.body.revision;
  for (const task of [
    { type: 'task', title: '归还图书', date: friday, time: '', remindDays: 0 },
    { type: 'event', title: '合唱演出', date: '2026-12-13', time: '', remindDays: 3 }
  ]) {
    const action = { id: randomUUID(), type: 'task.save', task };
    const challenge = await post('/api/parent/challenge', { revision, action });
    const { grant } = await post('/api/parent/verify', { challengeId: challenge.challengeId, answer: Q.PIN });
    revision = (await post('/api/action', { revision, action, grant })).revision;
  }
  await page.goto(env.origin, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => ['business', 'families'].includes(window.FamilySaas?.status().view));
  if ((await Q.status(page)).view === 'families') await Q.click(page, Q.sa('select-family', id));
  await Q.ready(page, id);
  await Q.click(page, Q.action('nav', 'reminders'));
  await page.waitForSelector('.reminders-screen', { visible: true });
  const entry = '.reminders-screen [data-action="assistant-open"]';
  async function open() {
    if (!(await Q.visible(page, '#assistant-chat-input'))) {
      await page.waitForSelector(entry, { visible: true, timeout: 4000 });
      await Q.click(page, entry);
    }
    await page.waitForFunction(() => window.FamilyAssistantPanel?.getState().loaded);
  }
  async function meetings() {
    const { rows } = await env.database.query('SELECT state FROM saas_families WHERE id=$1', [id]);
    return rows[0].state.tasks.filter(x => !x.deleted && x.title.includes('家长会')).map(({ id, title, date, time }) => ({ id, title, date, time }));
  }
  async function turn(index) {
    await open();
    const marker = evidence.providerCalls.length;
    await Q.B.fill(page, '#assistant-chat-input', prompts[index]);
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/assistant/chat/turn', { timeout: 25000 }),
      Q.click(page, '#assistant-chat-send')
    ]);
    const body = await response.json();
    assert.equal(response.status(), 200);
    const result = body.messages.filter(m => m.role === 'assistant').at(-1).result;
    await page.waitForFunction(() => !window.FamilyAssistantPanel.getState().busy);
    const last = await page.$$eval('.assistant-message:not(.assistant-message-user)', messages => {
      const el = messages.at(-1);
      return { visible: el.innerText, sourceLabel: el.querySelector('.assistant-message-source')?.textContent };
    });
    evidence.turns.push({ prompt: prompts[index], source: result.source, mode: result.mode, kind: result.kind, ...last, beforeSave: await meetings() });
    record('turn-' + (index + 1));
    const calls = evidence.providerCalls.slice(marker);
    assert.ok(calls.length >= 2 && calls.every(call => call.httpStatus === 200), 'Each turn loads the skill and contacts the real provider again');
    assert.ok(calls[0].tools.includes('load_skill'));
    const expected = [['read_tasks'],['draft_reminder'],['draft_calendar_change','draft_calendar_item']][index];
    assert.ok(calls.at(-1).tools.some(tool => expected.includes(tool)), 'A calendar tool returns the final card');
    assert.equal(result.source, 'model');
    assert.equal(result.mode, 'connected');
    assert.equal(last.sourceLabel, 'AI');
    await Q.shot(page, 'turn-' + (index + 1));
    return body;
  }
  async function save(proposedTime, expectedTime = proposedTime) {
    await Q.click(page, '[data-assistant-action="apply"]');
    const form = await page.$eval('#editor-form', node => Object.fromEntries(new FormData(node)));
    assert.equal(form.date, friday); assert.equal(form.time, proposedTime); assert.match(form.title, /家长会/);
    if (expectedTime !== proposedTime) await Q.B.fillForm(page, { time: expectedTime });
    const before = await meetings();
    await Q.click(page, Q.save);
    await page.waitForSelector('#parent-form [name="answer"]', { visible: true, timeout: 5000 });
    assert.deepEqual(await meetings(), before);
    await Q.B.fill(page, '#parent-form [name="answer"]', Q.PIN);
    const [reply] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/action', { timeout: 8000 }),
      Q.click(page, Q.parentSubmit)
    ]);
    assert.equal(reply.status(), 200);
    await Q.settled(page);
    const rows = await meetings();
    assert.equal(rows.length, 1); assert.equal(rows[0].date, friday); assert.equal(rows[0].time, expectedTime);
    evidence.saves.push(rows[0]);
    record('saved-' + expectedTime);
    return rows[0];
  }
  await Q.check('Query, create and reschedule through the family reminder calendar', async () => {
    const query = await turn(0);
    assert.equal(query.draft?.actions?.length || 0, 0);
    const queryText = evidence.turns[0].visible;
    assert.match(queryText, /归还图书/);
    assert.match(queryText, /提前准备[\s\S]*合唱演出/);
    assert.deepEqual(await meetings(), []);
    await page.waitForSelector('[data-assistant-action="calendar-date"][data-date="' + friday + '"]', { visible: true });
    await turn(1);
    assert.deepEqual(await meetings(), []);
    const created = await save('15:00', '15:30');
    const notifications = await trackPush(env, id, created.id);
    try {
      await turn(2);
      assert.match(evidence.turns[2].visible, /15:30[\s\S]*→[\s\S]*16:00/);
      assert.deepEqual(await meetings(), [created]);
      const updated = await save('16:00');
      assert.equal(updated.id, created.id);
      await page.waitForSelector('.calendar-agenda-heading time[datetime="' + friday + '"]', { visible: true, timeout: 5000 });
      const agenda = await page.$eval('.reminder-list', node => [...node.querySelectorAll('[data-task-id]')].map(row => row.innerText));
      assert.equal(agenda.filter(row => row.includes('家长会')).length, 1);
      assert.ok(agenda.some(row => row.includes('家长会') && row.includes('16:00')));
      assert.ok(agenda.some(row => row.includes('归还图书')));
      assert.match(await page.$eval('[data-region="advance-events"]', node => node.innerText), /合唱演出/);
      await Q.shot(page, 'calendar-after-update');
      await notifications.verify();
    } finally { await notifications.close(); }
    assert.deepEqual(Q.report.pageErrors, []);
    record('passed');
  });
});
