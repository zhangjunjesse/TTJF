'use strict';

// Self-test for reminder actions: complete / cancel / reschedule, cancelled undo,
// explicit soft delete with confirmation and cleanup scope, zero-write abandon,
// ledger isolation, refresh/relogin read-back and multi-viewport geometry.
const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const {action: a, save, parentSubmit} = Q;
const B = Q.B;

Q.execute(async () => {
  Q.phase('reminder-actions');
  Q.report.command = 'node test/reminder-actions-browser.cjs';
  const env = await Q.initialize();
  const now = Date.parse('2026-12-20T11:20:00+08:00');
  env.clock(now);
  const page = await env.newPage({width: 390, height: 844, controlledClock: true});
  Q.active(page);
  page.setDefaultTimeout(8000);
  const click = (selector, options) => Q.click(page, selector, options);

  const ownerEmail = 'reminder-actions-' + Q.RUN + '@example.test';
  const headers = await Q.signInFixture(page, ownerEmail);
  const familyId = await Q.fixtureFamily(headers, '提醒操作测试家庭', '小禾');
  const apiHeaders = {...headers, 'X-Family-ID': familyId};
  const stored = async () => (await env.database.query('SELECT state,revision FROM saas_families WHERE id=$1', [familyId])).rows[0];
  const actionCalls = () => env.calls.filter(row => row.path === '/api/action').length;
  const ledger = state => JSON.stringify({points: state.points, redemptions: state.redemptions, petPurchases: state.petPurchases, totals: Q.M.totals(state)});
  const hist = task => { const copy = {...task}; delete copy.cancelled; return copy; };

  let seq = 0;
  async function commit(action) {
    const current = (await env.api(page, '/api/state', 'GET', undefined, familyId)).body;
    const res = await env.api(page, '/api/action', 'POST',
      {revision: current.revision, action: {...action, id: 'ra-' + (++seq)}}, familyId);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  }
  function taskOf(state, title) { return state.tasks.find(row => row.title === title); }

  // Seed real reminder rows through the public action API before opening the UI.
  await commit({type: 'task.save', task: {type: 'task', title: '今日阅读', date: '2026-12-20', time: '19:00', note: '读一页就好', remindDays: 0}});
  await commit({type: 'task.save', task: {type: 'task', title: '明日练琴', date: '2026-12-21', time: '16:30', note: '带琴谱', remindDays: 0}});
  await commit({type: 'task.save', task: {type: 'task', title: '提前完成的事', date: '2026-12-21', time: '20:00', note: '先完成', remindDays: 0}});
  await commit({type: 'task.save', task: {type: 'event', title: '下周家长会', date: '2026-12-24', time: '09:00', note: '带通知单', remindDays: 2}});
  await commit({type: 'task.save', task: {type: 'task', title: '取消后删除', date: '2026-12-20', time: '20:00', note: '', remindDays: 0}});
  let seed = (await stored()).state;
  await commit({type: 'task.toggle', taskId: taskOf(seed, '提前完成的事').id});
  seed = (await stored()).state;
  const ids = {today: taskOf(seed, '今日阅读').id, future: taskOf(seed, '明日练琴').id, early: taskOf(seed, '提前完成的事').id,
    event: taskOf(seed, '下周家长会').id, cancelDel: taskOf(seed, '取消后删除').id};
  const initialLedger = ledger(seed);

  async function openReminders() {
    if (!page.url() || page.url() === 'about:blank') await page.goto(env.origin, {waitUntil: 'load'});
    else await page.reload({waitUntil: 'load'});
    await page.waitForFunction(() => window.FamilySaas && ['business', 'families'].includes(window.FamilySaas.status().view));
    if ((await Q.status(page)).view === 'families') await click(Q.sa('select-family', familyId));
    await Q.ready(page, familyId);
    await B.navigate(page, 'reminders');
    await page.waitForSelector('.reminders-screen', {visible: true});
  }
  async function showDate(date) {
    if (date === 'today') { await click(a('day', '0')); await B.delay(150); return; }
    if (date === 'tomorrow') { await click(a('day', '1')); await B.delay(150); return; }
    if (!await page.$('.reminder-calendar')) { await click(a('reminder-calendar-toggle')); await page.waitForSelector('.reminder-calendar', {visible: true}); }
    await click(a('calendar-date', date));
    await B.delay(150);
  }
  async function revealRow(id) {
    const visible = await page.evaluate(id => {
      const el = document.querySelector('.reminder-list .task-row[data-task-id="' + id + '"]');
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }, id);
    if (visible) return;
    if (await page.$('.completed-list:not([open])')) { await click('.completed-list summary'); await B.delay(120); }
  }
  async function rowAction(date, id, actionName) {
    await showDate(date);
    await revealRow(id);
    await click(a(actionName, id));
  }
  async function waitAuth(phase) {
    await page.waitForSelector('#parent-form', {visible: true});
    await page.waitForFunction(expected => window.FamilyDemo.getUI().authPhase === expected, {}, phase || 'confirm');
  }
  async function closeAuth() {
    await click('.sheet-footer ' + a('parent-cancel'));
    await page.waitForFunction(() => !window.FamilyDemo.getUI().auth);
    await Q.settled(page);
  }
  async function waitDone(rev) {
    await page.waitForFunction(value => window.FamilyDemo.getUI().revision === value && !window.FamilyDemo.getUI().pending, {}, rev);
    await Q.settled(page);
  }

  await openReminders();

  await Q.check('Reminder rows expose complete/cancel/reschedule plus an independent danger delete', async () => {
    await showDate('today');
    const row = '.reminder-list .task-row[data-task-id="' + ids.today + '"]';
    for (const [actionName, expected] of [['task-toggle', '完成：今日阅读'], ['task-cancel', '取消：今日阅读'], ['task-reschedule', '改期：今日阅读'], ['task-delete', '删除：今日阅读']]) {
      const button = await page.$(row + ' ' + a(actionName));
      assert.ok(button, actionName + ' is reachable from the list row without opening details');
      assert.equal(await page.$eval(row + ' ' + a(actionName), node => node.getAttribute('aria-label')), expected);
      const box = await page.$eval(row + ' ' + a(actionName), node => { const r = node.getBoundingClientRect(); return {height: r.height, width: r.width}; });
      assert.ok(box.height >= 47.9 && box.width >= 47.9, actionName + ' touch target is at least 48px');
    }
    assert.equal(await page.$(row + ' ' + a('task-copy')), null, 'copy is not part of row actions');
    assert.equal(await page.$('.cancelled-tasks'), null, 'no empty cancelled section is rendered');
    const labels = await page.$$eval(row + ' button[data-action]', nodes => nodes.map(node => node.dataset.action));
    assert.deepEqual(labels, ['task-edit', 'task-toggle', 'task-cancel', 'task-reschedule', 'task-delete']);
    await Q.shot(page, 'after-reminder-list-390');
    await click(a('task-edit', ids.today));
    await page.waitForSelector('.sheet[data-form-kind="task"]', {visible: true});
    const actions = await page.$$eval('.task-edit-actions button', nodes => nodes.map(node => node.dataset.action));
    assert.deepEqual(actions, ['task-toggle', 'task-cancel', 'task-reschedule', 'task-delete']);
    const secondary = await page.$$eval('.task-secondary-actions button', nodes => nodes.map(node => node.dataset.action));
    assert.deepEqual(secondary, ['task-copy'], 'copy remains a secondary tool, not a regular operation');
    const status = await page.$eval('.sheet .task-status', node => node.textContent);
    assert.match(status, /状态：待完成/);
    await Q.shot(page, 'after-reminder-detail-390');
    await B.closeSheet(page);
    await page.waitForFunction(() => !window.FamilyDemo.getUI().form);
  });

  await Q.check('Completing and undoing from the list keeps history re-evaluation and never touches the ledger', async () => {
    const before = (await stored()).state;
    const original = before.tasks.find(task => task.id === ids.future);
    await rowAction('tomorrow', ids.future, 'task-toggle');
    await waitDone((await env.api(page, '/api/state', 'GET', undefined, familyId)).body.revision);
    let state = (await stored()).state;
    let item = state.tasks.find(task => task.id === ids.future);
    assert.deepEqual([item.done, item.completionStatus, item.completedAt], [true, 'completed_early', new Date(now).toISOString()]);
    assert.deepEqual([item.title, item.date, item.time, item.note, item.remindDays], [original.title, original.date, original.time, original.note, original.remindDays]);
    assert.equal(ledger(state), initialLedger);
    assert.equal(await page.$eval('.completed-list .task-row[data-task-id="' + ids.future + '"] ' + a('task-toggle'), node => node.getAttribute('aria-label')), '撤销提前完成：明日练琴');
    await rowAction('tomorrow', ids.future, 'task-toggle');
    await page.waitForFunction(id => window.FamilyDemo.getState().tasks.find(task => task.id === id).done === false, {timeout: 8000}, ids.future);
    await Q.settled(page);
    state = (await stored()).state;
    item = state.tasks.find(task => task.id === ids.future);
    assert.deepEqual([item.done, item.completionStatus, item.completedAt], [false, 'pending', '']);
    assert.equal(ledger(state), initialLedger);
    // Restore the early-completed state for the cancelled-dynamic check below.
    await rowAction('tomorrow', ids.future, 'task-toggle');
    await page.waitForFunction(id => window.FamilyDemo.getState().tasks.find(task => task.id === id).done === true, {timeout: 8000}, ids.future);
    await Q.settled(page);
  });

  await Q.check('Reschedule form prefills, preserves untouched fields, clears pending state and rejects a past date', async () => {
    const stateBefore = await stored();
    const taskBefore = stateBefore.state.tasks.find(task => task.id === ids.today);
    await rowAction('today', ids.today, 'task-reschedule');
    await page.waitForSelector('.sheet[data-form-kind="taskReschedule"]', {visible: true});
    assert.equal(await page.$eval('#editor-form [name="date"]', node => node.value), '2026-12-20');
    assert.equal(await page.$eval('#editor-form [name="time"]', node => node.value), '19:00');
    await Q.shot(page, 'after-reminder-reschedule-390');
    await B.fillForm(page, {date: '2026-12-22', time: '18:30'});
    await click(save);
    await page.waitForFunction(() => !window.FamilyDemo.getUI().form && !window.FamilyDemo.getUI().pending, {timeout: 8000});
    await Q.settled(page);
    const stateAfter = (await stored()).state;
    const taskAfter = stateAfter.tasks.find(task => task.id === ids.today);
    assert.deepEqual([taskAfter.date, taskAfter.time], ['2026-12-22', '18:30']);
    assert.deepEqual([taskAfter.title, taskAfter.note, taskAfter.type, taskAfter.remindDays, taskAfter.done, taskAfter.completionStatus, taskAfter.completedAt],
      [taskBefore.title, taskBefore.note, taskBefore.type, taskBefore.remindDays, taskBefore.done, taskBefore.completionStatus, taskBefore.completedAt]);
    assert.equal(ledger(stateAfter), initialLedger);
    // A past date is rejected before any write and the task keeps its saved date.
    const beforeReject = await stored();
    await rowAction('today', ids.cancelDel, 'task-reschedule');
    await page.waitForSelector('.sheet[data-form-kind="taskReschedule"]', {visible: true});
    await B.fillForm(page, {date: '2026-12-19'});
    const callsBefore = actionCalls();
    await click(save);
    await page.waitForSelector('#form-error:not([hidden])', {visible: true});
    assert.match(await page.$eval('#form-error', node => node.textContent), /日期|今天/);
    assert.deepEqual(await stored(), beforeReject, 'past date is not written');
    assert.equal(actionCalls(), callsBefore);
    await B.closeSheet(page);
    await page.waitForFunction(() => !window.FamilyDemo.getUI().form);
    // Abandoning the reschedule form writes nothing.
    const beforeAbandon = await stored();
    await rowAction('today', ids.cancelDel, 'task-reschedule');
    await page.waitForSelector('.sheet[data-form-kind="taskReschedule"]', {visible: true});
    await B.fillForm(page, {date: '2026-12-23', time: '08:15'});
    await B.closeSheet(page);
    await page.waitForFunction(() => !window.FamilyDemo.getUI().form);
    assert.deepEqual(await stored(), beforeAbandon);
  });

  await Q.check('Cancelling asks first, abandons with zero writes, then keeps the undeleted history and shows it under 已取消', async () => {
    const beforeState = await stored();
    const beforeTask = beforeState.state.tasks.find(task => task.id === ids.cancelDel);
    await rowAction('today', ids.cancelDel, 'task-cancel');
    await waitAuth('confirm');
    assert.equal(await page.$eval('#sheet-title', node => node.textContent), '确认取消提醒');
    assert.equal(await page.$eval('#parent-form button[type="submit"]', node => node.textContent), '确认取消提醒');
    assert.match(await page.$eval('#parent-dialog-prompt', node => node.textContent), /取消「取消后删除」.*标记为已取消.*记录与历史完整保留.*已取消.*撤销恢复/);
    assert.match(await page.$eval('.authorization-summary', node => node.textContent), /取消提醒.*取消后删除.*2026-12-20 20:00.*保留，不删除/);
    await Q.shot(page, 'after-cancel-confirm-390');
    const calls = actionCalls();
    await closeAuth();
    assert.deepEqual(await stored(), beforeState, 'abandoning cancel confirmation writes nothing');
    assert.equal(actionCalls(), calls);
    await page.waitForSelector('.reminder-list .task-row[data-task-id="' + ids.cancelDel + '"]', {visible: true});
    // Confirm the real cancellation.
    await rowAction('today', ids.cancelDel, 'task-cancel');
    await waitAuth('confirm');
    await click(parentSubmit);
    await page.waitForFunction(() => !window.FamilyDemo.getUI().auth && !window.FamilyDemo.getUI().pending, {timeout: 8000});
    await Q.settled(page);
    const afterState = (await stored()).state;
    const cancelled = afterState.tasks.find(task => task.id === ids.cancelDel);
    assert.equal(afterState.tasks.length, beforeState.state.tasks.length, 'cancel never removes the record');
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.deleted, false);
    assert.deepEqual(hist(cancelled), hist(beforeTask), 'cancel preserves every historical field');
    assert.equal(ledger(afterState), initialLedger);
    assert.equal(await page.$('.reminder-list .task-row[data-task-id="' + ids.cancelDel + '"]'), null, 'cancelled item leaves active list');
    const cancelledRow = '.cancelled-tasks .task-row[data-task-id="' + ids.cancelDel + '"]';
    await page.waitForSelector(cancelledRow, {visible: true});
    const rowText = await page.$eval(cancelledRow, node => node.textContent);
    assert.match(rowText, /取消后删除/);
    assert.match(rowText, /原定 12月20日 20:00/);
    assert.match(rowText, /已取消/);
    assert.ok(await page.$(cancelledRow + ' ' + a('task-restore')));
    assert.ok(await page.$(cancelledRow + ' ' + a('task-delete')));
    await Q.shot(page, 'after-cancelled-group-390');
    // Read-only detail from the cancelled row.
    await click(a('task-detail', ids.cancelDel));
    await page.waitForSelector('.sheet[data-form-kind="taskDetail"]', {visible: true});
    assert.match(await page.$eval('.sheet', node => node.textContent), /已取消/);
    assert.ok(await page.$(a('task-restore', ids.cancelDel)));
    assert.ok(await page.$(a('task-delete', ids.cancelDel)));
    assert.equal(await page.$('#editor-form [name="title"]'), null, 'cancelled detail is read-only');
    await Q.shot(page, 'after-cancelled-detail-390');
    await B.closeSheet(page);
    await page.waitForFunction(() => !window.FamilyDemo.getUI().form);
  });

  await Q.check('Cancelled group survives refresh and a fresh login, and restore returns the exact record', async () => {
    // Refresh.
    await page.reload({waitUntil: 'load'});
    await Q.ready(page, familyId);
    await B.navigate(page, 'reminders');
    await page.waitForSelector('.cancelled-tasks .task-row[data-task-id="' + ids.cancelDel + '"]', {visible: true});
    assert.equal(await page.$('.reminder-list .task-row[data-task-id="' + ids.cancelDel + '"]'), null);
    // Logout and sign in again.
    await Q.logout(page);
    await Q.login(page, ownerEmail, Q.PASSWORD, familyId, 'parent');
    await B.navigate(page, 'reminders');
    await page.waitForSelector('.cancelled-tasks .task-row[data-task-id="' + ids.cancelDel + '"]', {visible: true});
    const beforeRestore = (await stored()).state;
    const pre = hist(beforeRestore.tasks.find(task => task.id === ids.cancelDel));
    await click(a('task-restore', ids.cancelDel));
    await page.waitForFunction(id => { const task = window.FamilyDemo.getState().tasks.find(row => row.id === id); return task && !task.cancelled && !task.deleted; }, {timeout: 8000}, ids.cancelDel);
    await Q.settled(page);
    const afterRestore = (await stored()).state;
    const restored = afterRestore.tasks.find(task => task.id === ids.cancelDel);
    assert.equal(restored.cancelled, undefined);
    assert.equal(restored.deleted, false);
    assert.deepEqual(restored, pre);
    assert.equal(afterRestore.tasks.length, beforeRestore.tasks.length);
    assert.equal(ledger(afterRestore), initialLedger);
    assert.equal(await page.$('.cancelled-tasks'), null, 'cancelled section disappears when empty');
    assert.ok(await page.$('.reminder-list .task-row[data-task-id="' + ids.cancelDel + '"]'), 'restored item returns to the active list');
  });

  await Q.check('Completed early reminder hides its home 提醒动态 while cancelled and restores it with completion facts intact', async () => {
    await openReminders();
    await Q.pointsHome(page);
    await page.waitForSelector('.reminder-dynamic-row', {visible: true});
    assert.match(await page.$eval('.points-reminder-dynamics', node => node.textContent), /提前完成的事/);
    await B.navigate(page, 'reminders');
    await rowAction('tomorrow', ids.early, 'task-cancel');
    await waitAuth('confirm');
    await click(parentSubmit);
    await page.waitForFunction(() => !window.FamilyDemo.getUI().auth && !window.FamilyDemo.getUI().pending, {timeout: 8000});
    await Q.settled(page);
    let state = (await stored()).state;
    let item = state.tasks.find(task => task.id === ids.early);
    assert.deepEqual([item.cancelled, item.deleted, item.done, item.completionStatus, item.completedAt], [true, false, true, 'completed_early', new Date(now).toISOString()]);
    await Q.pointsHome(page);
    assert.doesNotMatch(await page.$eval('.points-reminder-dynamics', node => node.textContent), /提前完成的事/, 'cancelled early task leaves home dynamics');
    await B.navigate(page, 'reminders');
    await click(a('task-restore', ids.early));
    await page.waitForFunction(id => window.FamilyDemo.getState().tasks.find(task => task.id === id).cancelled === undefined, {timeout: 8000}, ids.early);
    await Q.settled(page);
    state = (await stored()).state;
    item = state.tasks.find(task => task.id === ids.early);
    assert.deepEqual([item.cancelled, item.deleted, item.done, item.completionStatus, item.completedAt], [undefined, false, true, 'completed_early', new Date(now).toISOString()]);
    assert.equal(ledger(state), initialLedger);
    await Q.pointsHome(page);
    await page.waitForSelector('.reminder-dynamic-row', {visible: true});
    assert.match(await page.$eval('.points-reminder-dynamics', node => node.textContent), /提前完成的事/);
  });

  await Q.check('Delete opens a distinct confirmation with cleanup scope, abandons with zero writes, then soft deletes and clears every visible entrance', async () => {
    await openReminders();
    await showDate('2026-12-24');
    const row = '.reminder-list .task-row[data-task-id="' + ids.event + '"]';
    await page.waitForSelector(row, {visible: true});
    const beforeState = await stored();
    const beforeTask = beforeState.state.tasks.find(task => task.id === ids.event);
    const calls = actionCalls();
    await click(a('task-delete', ids.event));
    await waitAuth('confirm');
    assert.equal(await page.$eval('#sheet-title', node => node.textContent), '确认删除提醒');
    assert.equal(await page.$eval('#parent-form button[type="submit"]', node => node.textContent), '确认删除');
    const prompt = await page.$eval('#parent-dialog-prompt', node => node.textContent);
    assert.match(prompt, /删除「下周家长会」后，该提醒将从提醒列表、日历、提前提醒与系统通知中移除/);
    assert.match(prompt, /历史记录仍保留，不会物理删除/);
    assert.match(prompt, /积分账本不受影响/);
    assert.match(prompt, /取消只改状态并可在「已取消」中恢复，删除后不可撤销/);
    const summary = await page.$eval('.authorization-summary', node => node.textContent);
    assert.match(summary, /删除提醒.*下周家长会.*2026-12-24 09:00.*清理范围.*提醒列表、日历、提前提醒与通知.*历史记录.*保留，不物理删除.*积分账本.*不受影响/);
    assert.doesNotMatch(summary, /取消提醒/);
    await Q.shot(page, 'after-delete-confirm-390');
    // Abandon via the return button, via Escape and via the backdrop: all are zero-write.
    await closeAuth();
    assert.deepEqual(await stored(), beforeState, 'returning from delete confirmation writes nothing');
    assert.equal(actionCalls(), calls);
    assert.ok(await page.$(row), 'task stays in place after abandoning');
    await click(a('task-delete', ids.event));
    await waitAuth('confirm');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !window.FamilyDemo.getUI().auth);
    assert.deepEqual(await stored(), beforeState, 'Escape from delete confirmation writes nothing');
    await click(a('task-delete', ids.event));
    await waitAuth('confirm');
    await page.$eval('.sheet-backdrop', node => node.click());
    await page.waitForFunction(() => !window.FamilyDemo.getUI().auth);
    assert.deepEqual(await stored(), beforeState, 'backdrop tap on delete confirmation writes nothing');
    assert.equal(actionCalls(), calls);
    // Confirm the soft delete.
    await click(a('task-delete', ids.event));
    await waitAuth('confirm');
    await click(parentSubmit);
    await page.waitForFunction(() => !window.FamilyDemo.getUI().auth && !window.FamilyDemo.getUI().pending, {timeout: 8000});
    await Q.settled(page);
    const afterState = (await stored()).state;
    const removed = afterState.tasks.find(task => task.id === ids.event);
    assert.equal(afterState.tasks.length, beforeState.state.tasks.length, 'soft delete keeps the record');
    assert.equal(removed.deleted, true);
    assert.equal(removed.cancelled, undefined, 'delete never adds cancelled=true');
    assert.equal(removed.ackAt, '');
    assert.equal(removed.snoozeUntil, '');
    for (const key of ['id', 'type', 'title', 'date', 'time', 'note', 'remindDays', 'done', 'completionStatus', 'completedAt', 'createdAt']) {
      assert.deepEqual(removed[key], beforeTask[key], 'history preserved: ' + key);
    }
    assert.equal(ledger(afterState), initialLedger);
    assert.equal(await page.$('.reminder-list .task-row[data-task-id="' + ids.event + '"]'), null);
    assert.equal(await page.$('.cancelled-tasks .task-row[data-task-id="' + ids.event + '"]'), null);
    const cell = await page.$eval(a('calendar-date', '2026-12-24'), node => node.textContent);
    assert.doesNotMatch(cell, /家长会/);
    // Refresh and relogin read-back: deleted stays gone and the record stays in the database.
    await page.reload({waitUntil: 'load'});
    await Q.ready(page, familyId);
    await B.navigate(page, 'reminders');
    if (!await page.$('.reminder-calendar')) await click(a('reminder-calendar-toggle'));
    assert.doesNotMatch(await page.$eval(a('calendar-date', '2026-12-24'), node => node.textContent), /家长会/);
    await Q.logout(page);
    await Q.login(page, ownerEmail, Q.PASSWORD, familyId, 'parent');
    await B.navigate(page, 'reminders');
    assert.doesNotMatch(await page.$eval(a('calendar-date', '2026-12-24'), node => node.textContent), /家长会/);
    const persisted = (await stored()).state.tasks.find(task => task.id === ids.event);
    assert.equal(persisted.deleted, true);
  });

  await Q.check('Deleting from the edit form and from the 已取消 group works, dirty edits are protected, and direct API misuse is rejected', async () => {
    await openReminders();
    // Dirty edit protection on the detail form (tToday was rescheduled to 2026-12-22).
    await showDate('2026-12-22');
    await click(a('task-edit', ids.today));
    await page.waitForSelector('.sheet[data-form-kind="task"]', {visible: true});
    await B.fillForm(page, {title: '今日阅读（改）'});
    const dirty = await stored();
    await click(a('task-delete', ids.today));
    await page.waitForSelector('#form-error:not([hidden])', {visible: true});
    assert.match(await page.$eval('#form-error', node => node.textContent), /先保存/);
    assert.equal(await page.$('#parent-form'), null, 'dirty edit does not open delete confirmation');
    assert.deepEqual(await stored(), dirty);
    await click(a('task-cancel', ids.today));
    assert.match(await page.$eval('#form-error', node => node.textContent), /先保存/);
    assert.deepEqual(await stored(), dirty);
    assert.equal(await page.$eval('#editor-form [name="title"]', node => node.value), '今日阅读（改）', 'draft title is retained');
    await click(save);
    await page.waitForFunction(() => !window.FamilyDemo.getUI().form && !window.FamilyDemo.getUI().pending, {timeout: 8000});
    await Q.settled(page);
    let state = (await stored()).state;
    assert.equal(state.tasks.find(task => task.id === ids.today).title, '今日阅读（改）');
    // Delete from the edit form (requires scrolling the action area into view).
    await showDate('2026-12-22');
    await click(a('task-edit', ids.today));
    await page.waitForSelector('.sheet[data-form-kind="task"]', {visible: true});
    await click(a('task-delete', ids.today));
    await waitAuth('confirm');
    assert.equal(await page.$eval('#sheet-title', node => node.textContent), '确认删除提醒');
    await click(parentSubmit);
    await page.waitForFunction(() => !window.FamilyDemo.getUI().auth && !window.FamilyDemo.getUI().pending, {timeout: 8000});
    await Q.settled(page);
    state = (await stored()).state;
    assert.equal(state.tasks.find(task => task.id === ids.today).deleted, true);
    assert.equal(state.tasks.find(task => task.id === ids.today).title, '今日阅读（改）');
    assert.equal(ledger(state), initialLedger);
    // Cancel another reminder, then delete it from the cancelled group.
    await rowAction('today', ids.cancelDel, 'task-cancel');
    await waitAuth('confirm');
    await click(parentSubmit);
    await page.waitForFunction(() => !window.FamilyDemo.getUI().auth && !window.FamilyDemo.getUI().pending, {timeout: 8000});
    await Q.settled(page);
    await page.waitForSelector('.cancelled-tasks .task-row[data-task-id="' + ids.cancelDel + '"]', {visible: true});
    await click(a('task-delete', ids.cancelDel));
    await waitAuth('confirm');
    const beforeConfirm = await stored();
    await closeAuth();
    assert.deepEqual(await stored(), beforeConfirm, 'cancelled-group delete abandon is zero-write');
    await click(a('task-delete', ids.cancelDel));
    await waitAuth('confirm');
    await click(parentSubmit);
    await page.waitForFunction(() => !window.FamilyDemo.getUI().auth && !window.FamilyDemo.getUI().pending, {timeout: 8000});
    await Q.settled(page);
    state = (await stored()).state;
    const gone = state.tasks.find(task => task.id === ids.cancelDel);
    assert.equal(gone.deleted, true);
    assert.equal(gone.cancelled, undefined);
    assert.equal(state.tasks.length, 5);
    assert.equal(ledger(state), initialLedger);
    assert.equal(await page.$('.reminder-list .task-row[data-task-id="' + ids.cancelDel + '"]'), null);
    assert.equal(await page.$('.cancelled-tasks .task-row[data-task-id="' + ids.cancelDel + '"]'), null);
    // Direct API checks: unknown / deleted targets are rejected and the cancelled undo cannot resurrect a deleted item.
    const apiGet = route => env.api(page, route, 'GET', undefined, familyId);
    const apiPost = body => env.api(page, '/api/action', 'POST', body, familyId);
    const live = (await apiGet('/api/state')).body;
    const post = action => apiPost({revision: live.revision, action: {...action, id: 'reject-' + action.type + '-' + (++seq)}});
    assert.equal((await post({type: 'task.delete', taskId: ids.cancelDel})).status, 200, 'repeated delete on deleted task is idempotent');
    const afterRepeat = (await stored()).state;
    assert.equal(afterRepeat.tasks.find(task => task.id === ids.cancelDel).deleted, true);
    const beforeReject = await stored();
    const rev = beforeReject.revision;
    for (const [type, taskId] of [['task.restore', 'missing-task'], ['task.cancel', ids.cancelDel], ['task.delete', 'missing-task'], ['task.toggle', ids.cancelDel]]) {
      const res = await apiPost({revision: rev, action: {id: 'bad-' + type + '-' + (++seq), type, taskId}});
      assert.ok([400, 403, 404].includes(res.status), type + ' invalid target rejected: ' + res.status);
    }
    assert.deepEqual(await stored(), beforeReject, 'rejected API writes leave state and revision untouched');
    // Old revision conflict.
    const stale = await apiPost({revision: rev - 1, action: {id: 'stale-conflict-' + (++seq), type: 'task.cancel', taskId: ids.cancelDel}});
    assert.equal(stale.status, 409);
    assert.equal(stale.body.revision, rev);
    assert.deepEqual((await stored()).state, beforeReject.state);
  });

  await Q.check('Confirmation prompts render HTML-special reminder titles as literal text', async () => {
    const specialTitle = '复查 <b>数学</b> & "英语" \'语文\'';
    await commit({type: 'task.save', task: {type: 'task', title: specialTitle, date: '2026-12-20', time: '22:00', note: '特殊字符标题', remindDays: 0}});
    let state = (await stored()).state;
    const specialId = state.tasks.find(task => task.title === specialTitle).id;
    await openReminders();
    await showDate('today');
    await page.waitForSelector('.reminder-list .task-row[data-task-id="' + specialId + '"]', {visible: true});
    const assertLiteralPrompt = async (expectedTitle, expectedPrompt, opener) => {
      await opener();
      await waitAuth('confirm');
      const info = await page.evaluate(() => {
        const prompt = document.getElementById('parent-dialog-prompt');
        return { title: document.getElementById('sheet-title').textContent, promptText: prompt.textContent,
          promptChildren: prompt.children.length, injectedMarkup: !!prompt.querySelector('b') };
      });
      assert.equal(info.title, expectedTitle);
      assert.equal(info.promptText, expectedPrompt);
      assert.equal(info.promptChildren, 0, 'special title text must not inject elements into the confirmation prompt');
      assert.equal(info.injectedMarkup, false, 'title markup must render literally, not as a <b> element');
    };
    const cancelPrompt = '取消「' + specialTitle + '」只会把它标记为已取消，记录与历史完整保留；之后可在提醒页「已取消」中撤销恢复。取消不影响积分账本。';
    const deletePrompt = '删除「' + specialTitle + '」后，该提醒将从提醒列表、日历、提前提醒与系统通知中移除；历史记录仍保留，不会物理删除；积分账本不受影响。取消只改状态并可在「已取消」中恢复，删除后不可撤销。';
    const before = await stored();
    await assertLiteralPrompt('确认取消提醒', cancelPrompt, () => click(a('task-cancel', specialId)));
    await closeAuth();
    assert.deepEqual(await stored(), before, 'abandoning the special-title cancel confirmation writes nothing');
    await assertLiteralPrompt('确认删除提醒', deletePrompt, () => click(a('task-delete', specialId)));
    await closeAuth();
    assert.deepEqual(await stored(), before, 'abandoning the special-title delete confirmation writes nothing');
    // Cancel for real and restore through the cancelled group; the stored title stays verbatim.
    await click(a('task-cancel', specialId));
    await waitAuth('confirm');
    await click(parentSubmit);
    await page.waitForFunction(() => !window.FamilyDemo.getUI().auth && !window.FamilyDemo.getUI().pending, {timeout: 8000});
    await Q.settled(page);
    await page.waitForSelector('.cancelled-tasks .task-row[data-task-id="' + specialId + '"]', {visible: true});
    assert.equal((await stored()).state.tasks.find(task => task.id === specialId).title, specialTitle);
    await click(a('task-restore', specialId));
    await page.waitForFunction(id => { const task = window.FamilyDemo.getState().tasks.find(row => row.id === id); return task && !task.cancelled && !task.deleted; }, {timeout: 8000}, specialId);
    await Q.settled(page);
    state = (await stored()).state;
    assert.equal(state.tasks.find(task => task.id === specialId).title, specialTitle);
    assert.equal(ledger(state), initialLedger);
  });

  await Q.check('A confirmation opened while a recent action toast is still visible clears the toast and does not obscure its title', async () => {
    await openReminders();
    await showDate('tomorrow');
    // Cancel one task and confirm; the success toast remains visible for several seconds.
    await rowAction('tomorrow', ids.future, 'task-cancel');
    await waitAuth('confirm');
    await click(parentSubmit);
    await page.waitForFunction(() => !window.FamilyDemo.getUI().auth && !window.FamilyDemo.getUI().pending, {timeout: 8000});
    await Q.settled(page);
    const toastVisibleBefore = await page.evaluate(() => {
      const toast = document.getElementById('toast');
      return !!toast && getComputedStyle(toast).display !== 'none' && toast.className.indexOf('visible') >= 0;
    });
    assert.equal(toastVisibleBefore, true, 'the cancel success toast is visible before opening the next confirmation');
    const afterCancel = await stored();
    // Immediately open the delete confirmation for a different active task on the same day.
    await revealRow(ids.early);
    await click(a('task-delete', ids.early));
    await waitAuth('confirm');
    const geometry = await page.evaluate(() => {
      const title = document.getElementById('sheet-title'), toast = document.getElementById('toast');
      const tr = title.getBoundingClientRect();
      const toastVisible = !!toast && getComputedStyle(toast).display !== 'none' && toast.className.indexOf('visible') >= 0;
      const rr = toastVisible ? toast.getBoundingClientRect() : null;
      const obscured = !!rr && !(rr.right <= tr.left || rr.left >= tr.right || rr.bottom <= tr.top || rr.top >= tr.bottom);
      return { title: title.textContent, toastVisible, obscured };
    });
    assert.equal(geometry.title, '确认删除提醒');
    assert.equal(geometry.toastVisible, false, 'stale action toast is cleared before the confirmation layer opens');
    assert.equal(geometry.obscured, false, 'confirmation title must not be covered by a toast');
    await closeAuth();
    assert.deepEqual(await stored(), afterCancel, 'abandoning the delete confirmation still writes nothing');
    assert.equal(ledger((await stored()).state), initialLedger);
  });

  await Q.check('All operation buttons, cancelled group and confirmation layer fit 320 / 768 / 1280 viewports without overlap or obscuring', async () => {
    // Create one cancelled reminder and one long active reminder so both groups are measurable at every viewport.
    await commit({type: 'task.save', task: {type: 'task', title: '一个很长很长的提醒标题用来检查窄屏换行不会挤掉操作按钮', date: '2026-12-20', time: '21:00', note: '很长的备注内容也要正常换行显示，不能遮挡操作区', remindDays: 0}});
    await commit({type: 'task.save', task: {type: 'task', title: '窄屏长标题操作检查提醒', date: '2026-12-20', time: '09:30', note: '很长的备注内容也要正常换行显示，不能遮挡操作区，也不能产生横向滚动', remindDays: 0}});
    let state = (await stored()).state;
    const longId = taskOf(state, '一个很长很长的提醒标题用来检查窄屏换行不会挤掉操作按钮').id;
    const longActiveId = taskOf(state, '窄屏长标题操作检查提醒').id;
    await commit({type: 'task.cancel', taskId: longId});
    const viewportResults = [];
    for (const [name, width, height] of [['phone-320', 320, 568], ['ipad-768', 768, 1024], ['desktop-1280', 1280, 800]]) {
      await page.setViewport({width, height});
      await openReminders();
      await showDate('today');
      const measured = await page.evaluate(() => {
        const row = document.querySelector('.reminder-list .task-row');
        const buttons = Array.from(row.querySelectorAll('.task-row-actions button')).map(node => {
          const r = node.getBoundingClientRect();
          return {action: node.dataset.action, label: node.getAttribute('aria-label'), height: r.height, width: r.width, right: r.right, left: r.left};
        });
        return {scrollWidth: document.documentElement.scrollWidth, innerWidth, buttons};
      });
      assert.ok(measured.scrollWidth <= measured.innerWidth + 1, name + ': no horizontal overflow ' + measured.scrollWidth + ' vs ' + measured.innerWidth);
      for (const button of measured.buttons) {
        assert.ok(button.height >= 47.9 && button.width >= 47.9, name + ': ' + button.action + ' >= 48px (' + button.width + 'x' + button.height + ')');
        assert.ok(button.left >= -1 && button.right <= measured.innerWidth + 1, name + ': ' + button.action + ' stays inside viewport');
      }
      const cancelledRow = '.cancelled-tasks .task-row[data-task-id="' + longId + '"]';
      await page.waitForSelector(cancelledRow, {visible: true});
      const cancelledButtons = await page.$$eval(cancelledRow + ' .task-row-actions button', nodes => nodes.map(node => {
        const r = node.getBoundingClientRect();
        return {action: node.dataset.action, height: r.height, width: r.width, right: r.right, left: r.left};
      }));
      for (const button of cancelledButtons) {
        assert.ok(button.height >= 47.9 && button.width >= 47.9, name + ': cancelled ' + button.action + ' >= 48px');
        assert.ok(button.left >= -1 && button.right <= width + 1, name + ': cancelled ' + button.action + ' stays inside viewport');
      }
      // Open the edit form of the long-titled active row and measure the operation group.
      await click(a('task-edit', longActiveId));
      await page.waitForSelector('.sheet[data-form-kind="task"]', {visible: true});
      const sheetMeasure = await page.evaluate(() => {
        const sheet = document.querySelector('.sheet');
        const buttons = Array.from(sheet.querySelectorAll('.task-edit-actions button')).map(node => {
          const r = node.getBoundingClientRect();
          return {action: node.dataset.action, height: r.height, width: r.width, left: r.left, right: r.right};
        });
        const sr = sheet.getBoundingClientRect();
        return {buttons, sheetLeft: sr.left, sheetRight: sr.right, innerWidth, scrollWidth: document.documentElement.scrollWidth};
      });
      for (const button of sheetMeasure.buttons) {
        assert.ok(button.height >= 47.9 && button.left >= sheetMeasure.sheetLeft - 1 && button.right <= sheetMeasure.sheetRight + 1, name + ': edit action ' + button.action + ' inside sheet');
      }
      assert.ok(sheetMeasure.scrollWidth <= sheetMeasure.innerWidth + 1, name + ': detail sheet no horizontal overflow');
      await Q.shot(page, 'after-detail-' + name);
      // Delete confirmation geometry.
      await click(a('task-delete', longActiveId));
      await waitAuth('confirm');
      await page.waitForSelector('#parent-form .danger-primary', {visible: true});
      const confirmMeasure = await page.evaluate(() => {
        const button = document.querySelector('#parent-form .danger-primary').getBoundingClientRect();
        const back = document.querySelector('#parent-form [data-action="parent-cancel"]').getBoundingClientRect();
        const prompt = document.querySelector('#parent-dialog-prompt').getBoundingClientRect();
        return {innerWidth, innerHeight, scrollWidth: document.documentElement.scrollWidth,
          button: {left: button.left, right: button.right, top: button.top, bottom: button.bottom, height: button.height},
          back: {left: back.left, right: back.right, top: back.top, bottom: back.bottom, height: back.height},
          promptVisible: prompt.width > 0 && prompt.height > 0};
      });
      assert.ok(confirmMeasure.promptVisible, name + ': cleanup scope text is visible');
      assert.ok(confirmMeasure.button.height >= 47.9 && confirmMeasure.back.height >= 47.9, name + ': confirmation buttons >= 48px');
      for (const button of [confirmMeasure.button, confirmMeasure.back]) {
        assert.ok(button.left >= -1 && button.right <= width + 1 && button.top >= -1 && button.bottom <= height + 1, name + ': confirmation button fully visible');
      }
      assert.ok(confirmMeasure.scrollWidth <= confirmMeasure.innerWidth + 1, name + ': confirmation no horizontal overflow');
      if (name === 'phone-320') await Q.shot(page, 'after-delete-confirm-phone-320');
      await closeAuth();
      await B.closeSheet(page);
      await page.waitForFunction(() => !window.FamilyDemo.getUI().form);
      await page.evaluate(() => window.scrollTo(0, 0));
      await Q.shot(page, 'after-list-' + name);
      if (name === 'phone-320') {
        await page.$eval('.cancelled-tasks', el => el.scrollIntoView({block: 'center'}));
        await Q.shot(page, 'after-cancelled-group-phone-320');
      }
      viewportResults.push({name, width, height, buttons: sheetMeasure.buttons.length});
    }
    console.log('viewport results ' + JSON.stringify(viewportResults));
    // Restore viewport and check no page errors were raised by the whole run.
    assert.deepEqual(Q.report.pageErrors, []);
    const finalState = (await stored()).state;
    assert.equal(ledger(finalState), initialLedger, 'ledger never changed across every reminder action');
  });
});
