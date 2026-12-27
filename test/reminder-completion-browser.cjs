'use strict';

const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const {action: a, B} = Q;

Q.execute(async () => {
  Q.phase('reminder-completion');
  const env = await Q.initialize();
  const now = Date.parse('2026-12-20T11:20:00+08:00');
  env.clock(now);
  const page = await env.newPage({width: 390, height: 844, controlledClock: true});
  Q.active(page);
  await Q.registerAndVerify(page, 'completion-' + Q.RUN + '@example.test');
  const family = await Q.createFamily(page, '体验家庭', '小禾', 'parent');
  const click = selector => Q.click(page, selector);
  const toggle = '.sheet ' + a('task-toggle');
  const text = selector => page.$eval(selector, el => el.innerText);
  const form = () => page.$eval('#editor-form', el => Object.fromEntries(new FormData(el)));
  const stored = async () => (await env.database.query('SELECT state,revision FROM saas_families WHERE id=$1', [family])).rows[0];
  const ledger = state => [state.points, state.redemptions, state.petPurchases];
  const initial = ledger((await stored()).state);
  async function reload() {
    await Q.settled(page);
    await page.reload({waitUntil: 'load'});
    await Q.ready(page, family);
    const {state} = await stored();
    assert.deepEqual(ledger(state), initial);
    console.log(JSON.stringify({tasks: state.tasks, totals: Q.M.totals(state)}));
    return state.tasks;
  }
  async function open(date, id) {
    await click(a('calendar-date', date));
    await click(a('task-edit', id));
  }
  async function checkDraft() {
    const before = await stored(), draft = await form();
    assert.match(await text(toggle), /保存后/);
    await click(toggle);
    await Q.settled(page);
    assert.deepEqual(await stored(), before, 'A dirty editor must not commit or toggle');
    assert.deepEqual(await form(), draft);
    assert.match(await text('#form-error'), /先保存/);
  }
  const today = '2026-12-20', tomorrow = '2026-12-21';
  let piano, reading;
  await Q.check('Keep unsaved title and date, then complete the saved reminder early', async () => {
    await Q.pointsHome(page);
    await B.navigate(page, 'reminders');
    await click(a('task-new'));
    await B.fillForm(page, {title: '今日练琴', time: '16:30'});
    await click(Q.save);
    await Q.settled(page);
    piano = (await stored()).state.tasks[0].id;
    await open(today, piano);
    assert.equal(await text(toggle), '标记完成');
    await B.fillForm(page, {title: '改期练琴'});
    await checkDraft();
    await Q.shot(page, 'draft-retained');
    await click(Q.save);
    await Q.settled(page);
    await B.navigate(page, 'reminders');
    await click(a('task-reschedule', piano));
    await click(a('task-tomorrow', piano));
    await click(Q.save);
    await Q.settled(page);
    await open(tomorrow, piano);
    assert.equal(await text(toggle), '提前完成');
    await click(toggle);
    const [item] = await reload();
    assert.deepEqual([item.id, item.title, item.date, item.completionStatus, item.completedAt],
      [piano, '改期练琴', tomorrow, 'completed_early', new Date(now).toISOString()]);
    assert.match(await text('.reminder-dynamic-row'), /改期练琴/);
    await Q.shot(page, 'early-home');
  });
  await Q.check('Show each completion time in the agenda and editor, with visible month labels', async () => {
    await env.setClock(now + 180000);
    await B.navigate(page, 'reminders');
    await click(a('day', '1'));
    await click(a('task-new'));
    await B.fillForm(page, {title: '阅读', time: '19:00'});
    await click(Q.save);
    await Q.settled(page);
    reading = (await stored()).state.tasks.find(t => t.title === '阅读').id;
    await open(tomorrow, reading);
    await click(toggle);
    await reload();
    await B.navigate(page, 'reminders');
    const cell = a('calendar-date', tomorrow);
    await click(cell);
    assert.equal((await text(cell)).match(/提前完成/g)?.length, 2);
    await Q.shot(page, 'month');
    for (const [id, title, time] of [[reading, '阅读', '11:23'], [piano, '改期练琴', '11:20']]) {
      await click('.completed-list summary');
      const row = a('task-edit', id);
      await page.$eval(row, el => el.scrollIntoView({block: 'center'}));
      const summary = await text(row);
      assert.ok(summary.includes(title) && summary.includes('原定 12月21日') && summary.includes('提前完成'));
      assert.ok(summary.includes('12月20日 ' + time));
      await Q.shot(page, 'list-' + time.replace(':', ''));
      await click(row);
      assert.equal((await form()).title, title);
      assert.ok((await text('.sheet')).includes('12月20日 ' + time));
      assert.equal(await text(toggle), '撤销提前完成');
      await Q.shot(page, 'editor-' + time.replace(':', ''));
      if (id === reading) await B.closeSheet(page);
    }
  });
  await Q.check('Protect a title-only edit on undo and require a save before moving back to today', async () => {
    await B.fillForm(page, {title: '另一标题'});
    await checkDraft();
    await B.fillForm(page, {title: '改期练琴'});
    await click(toggle);
    const undone = (await reload()).find(t => t.id === piano);
    assert.deepEqual([undone.completionStatus, undone.completedAt], ['pending', '']);
    assert.doesNotMatch(await text('.points-reminder-dynamics'), /练琴/);
    await B.navigate(page, 'reminders');
    await open(tomorrow, piano);
    await click(a('form-day', '0'));
    await checkDraft();
    await B.fillForm(page, {title: '今天练琴', note: '带琴谱'});
    await checkDraft();
    await click(Q.save);
    await Q.settled(page);
    await open(today, piano);
    assert.equal(await text(toggle), '标记完成');
    await click(toggle);
    const item = (await reload()).find(t => t.id === piano);
    assert.deepEqual([item.title, item.note, item.date, item.completionStatus], ['今天练琴', '带琴谱', today, 'completed']);
    assert.doesNotMatch(await text('.points-reminder-dynamics'), /练琴/);
  });
  assert.deepEqual(Q.report.pageErrors, []);
});
