'use strict';

const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const {action: a, B} = Q;

Q.execute(async () => {
  Q.phase('reminder-midnight');
  const env = await Q.initialize();
  const before = Date.parse('2026-12-20T23:58:00+08:00');
  env.clock(before);
  const page = await env.newPage({width: 390, height: 844, controlledClock: true});
  Q.active(page);
  await page.emulateTimezone('America/New_York');
  await Q.registerAndVerify(page, 'midnight-' + Q.RUN + '@example.test');
  const family = await Q.createFamily(page, '跨日测试', '小禾', 'parent');
  const stored = async () => (await env.database.query('SELECT revision,state FROM saas_families WHERE id=$1', [family])).rows[0];
  const click = selector => Q.click(page, selector);
  const toggle = '.sheet ' + a('task-toggle');
  const text = selector => page.$eval(selector, el => el.innerText);
  const date = '2026-12-21';
  const shortcut = '.date-shortcuts .active';
  const ledger = state => [state.points, state.redemptions, state.petPurchases];
  const initial = ledger((await stored()).state);
  async function reload() {
    await Q.settled(page);
    await page.reload();
    await Q.ready(page, family);
    const {state, revision} = await stored();
    console.log(JSON.stringify({revision, tasks: state.tasks, totals: Q.M.totals(state)}));
    assert.deepEqual(ledger(state), initial);
    return state.tasks;
  }
  await Q.pointsHome(page);
  assert.equal((await Q.ui(page)).role, 'parent');
  await B.navigate(page, 'reminders');
  for (const title of ['早读', '练琴']) {
    await click(a('task-new'));
    await click(a('form-day', '1'));
    await B.fillForm(page, {title, time: '08:30'});
    await click(Q.save);
    await Q.settled(page);
  }
  const [reading, piano] = (await stored()).state.tasks;
  await click(a('calendar-date', date));
  await click(a('task-edit', piano.id));
  await click(toggle);
  await Q.settled(page);
  const prior = await stored();
  assert.equal(prior.state.tasks[1].completionStatus, 'completed_early');
  await click(a('task-edit', reading.id));
  await Q.check('A held editor follows Shanghai midnight without changing the saved date', async () => {
    assert.equal(await text(shortcut), '明天');
    assert.equal(await text(toggle), '提前完成');
    await Q.shot(page, 'before');
    await env.setClock(before + 180000);
    const response = await page.waitForResponse(r => r.url().endsWith('/api/state') && r.status() === 200);
    assert.equal((await response.json()).familyDay, date);
    await page.waitForFunction(() => window.FamilyDemo.getUI().familyDay === '2026-12-21');
    await Q.shot(page, 'after-sync');
    assert.equal(await text(shortcut), '今天');
    assert.equal(await text(toggle), '标记完成');
    assert.deepEqual(await stored(), prior);
    await click(toggle);
    const [done, early] = await reload();
    assert.deepEqual(done, {...reading, done: true, completionStatus: 'completed', completedAt: new Date(env.now()).toISOString()});
    assert.deepEqual(early, prior.state.tasks[1]);
    assert.equal(await page.$$eval('.reminder-dynamic-row', rows => rows.length), 1);
    assert.match(await text('.reminder-dynamic-row'), /练琴/);
    await Q.shot(page, 'home');
    await B.navigate(page, 'reminders');
    const cell = a('calendar-date', date);
    await click(cell);
    assert.equal((await text(cell)).match(/提前完成/g)?.length, 1);
    await Q.shot(page, 'month');
    await click('.completed-list summary');
    assert.match(await text(a('task-edit', reading.id)), /已完成.*00:01/s);
    assert.match(await text(a('task-edit', piano.id)), /提前完成.*23:58/s);
    await Q.shot(page, 'list');
    await click(a('task-edit', piano.id));
    assert.equal(await text(toggle), '撤销提前完成');
  });
  await Q.check('A second rollover keeps the unsaved note, focus and undo protection', async () => {
    await B.fillForm(page, {note: '带琴谱'});
    await page.focus('[name="note"]');
    const snapshot = await stored();
    await env.setClock(before + 180000 + 86400000);
    await page.waitForFunction(() => !document.querySelector('.date-shortcuts .active'));
    assert.equal(await page.evaluate(() => document.activeElement.name), 'note');
    assert.equal(await text(toggle), '保存后可撤销完成');
    await click(toggle);
    assert.match(await text('#form-error'), /先保存/);
    assert.equal(await page.$eval('[name="note"]', el => el.value), '带琴谱');
    assert.deepEqual(await stored(), snapshot);
    await Q.shot(page, 'draft');
  });
  assert.deepEqual(Q.report.pageErrors, []);
});
