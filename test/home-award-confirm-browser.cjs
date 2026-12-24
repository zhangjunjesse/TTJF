'use strict';

// One bounded group per process with a real SaaS server, temporary SQLite and
// a synthetic parent account. The current SaaS model authorizes a parent role
// directly; this test never uses production data or production services.
const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const { B, M, action: a, click, ui, snapshot } = Q;

Q.phase('home-award-confirm');
Q.report.command = 'node test/home-award-confirm-browser.cjs';
let env, page, familyId;

const ITEM_ID = 'item-seed-reading';
const CONFIRM = '.points-confirm-dialog';
const CONFIRM_BUTTON = CONFIRM + ' ' + a('points-confirm');

const recent = (marker, route) => env.calls.slice(marker).filter(call => call.path === route);
const actionPosts = marker => recent(marker, '/api/action');
async function sql() {
  return (await env.database.query('SELECT revision,state FROM saas_families WHERE id=$1', [familyId])).rows[0];
}
async function fixtureAction(id, type, payload = {}) {
  const current = await env.api(page, '/api/state');
  assert.equal(current.status, 200, JSON.stringify(current.body));
  const result = await env.api(page, '/api/action', 'POST', {
    revision: current.body.revision, action: { id, type, ...payload }
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
}
async function openPicker() {
  await click(page, a('add-points'));
  await page.waitForSelector('#award-options', { visible: true });
  assert.equal((await ui(page)).form, 'points');
  assert.equal((await ui(page)).auth, false);
  assert.equal(await page.$('#editor-form [name="name"]'), null, 'the picker is not the editable award form');
}
async function openConfirm() {
  const selector = '#award-options ' + a('book-preset', ITEM_ID);
  await page.waitForSelector(selector, { visible: true });
  await click(page, selector);
  await page.waitForSelector(CONFIRM + '.ledger-award-dialog[data-auth-phase="confirm"]', { visible: true });
  await page.waitForFunction(() => window.FamilyDemo.getUI().authPhase === 'confirm');
}
async function booked() {
  await page.waitForFunction(() => {
    const current = window.FamilyDemo.getUI();
    return current.ready && !current.auth && !current.form && !current.pending && current.view === 'points';
  }, { timeout: 10000 });
}
async function persistAndReload() {
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => {
    const status = window.FamilySaas && window.FamilySaas.status();
    return status && (status.ready || status.view === 'families');
  }, { timeout: 12000 });
  if ((await Q.status(page)).view === 'families') await click(page, Q.sa('select-family', familyId));
  await Q.ready(page, familyId);
  await Q.home(page);
}

Q.execute(async () => {
  await Q.check('A home preset click opens the existing confirmation page with no editable form and no ledger write', async () => {
    env = await Q.initialize();
    env.clock(Date.parse('2026-12-23T04:30:00Z'));
    page = await env.newPage({ width: 390, height: 844, controlledClock: true });
    Q.active(page); page.setDefaultTimeout(8000);
    await Q.registerAndVerify(page, 'home-award-confirm-' + Q.RUN + '@example.test');
    familyId = await Q.createFamily(page, '加分确认家庭', '小禾');
    await fixtureAction('seed-reading', 'pointItem.save', { item: { id: ITEM_ID, name: '一起阅读', points: 3, reason: '亲子共读', categoryId: 'study', enabled: true } });
    await fixtureAction('seed-brush', 'pointItem.save', { item: { name: '自己刷牙', points: 1, reason: '', enabled: true } });
    await persistAndReload();
    await openPicker();
    assert.ok(await page.$('#award-options ' + a('book-preset', ITEM_ID)));
    assert.ok(await page.$('#award-options ' + a('book-preset', 'item-seed-brush')));
    const before = await sql(), marker = env.calls.length;
    await openConfirm();
    assert.equal(await page.$('#editor-form'), null, 'no editable award form opens after the item click');
    assert.equal(await page.$('#editor-form [name="name"]'), null);
    assert.equal(await page.$eval('#sheet-title', node => node.textContent), '核对加分');
    const editable = await page.$$eval(CONFIRM + ' :is(input:not([type="hidden"]),select,textarea)', nodes => nodes.length);
    assert.equal(editable, 0, 'the confirmation page is not an edit form');
    const text = await page.$eval(CONFIRM, node => node.innerText);
    assert.match(text, /小禾/);
    assert.match(text, /一起阅读/);
    assert.match(text, /\+\s*3\s*分/);
    assert.match(text, /亲子共读/);
    assert.match(text, /学习/);
    assert.match(text, /记录时间/);
    assert.match(await page.$eval(CONFIRM_BUTTON, node => node.textContent), /确认加\s*3\s*分/);
    assert.equal(await page.$eval(CONFIRM_BUTTON, node => node.disabled), false);
    assert.equal(await page.$eval(CONFIRM_BUTTON, node => node.dataset.action), 'points-confirm');
    assert.deepEqual(await sql(), before, 'opening the confirmation leaves SQLite untouched');
    assert.equal(actionPosts(marker).length, 0, 'no ledger request is sent before confirmation');
    assert.equal(recent(marker, '/api/parent/challenge').length, 0);
    assert.equal((await snapshot(page)).points.length, 0);
    await Q.shot(page, 'home-award-confirmation');
  });

  await Q.check('Returning from confirmation keeps the picker and does not record anything', async () => {
    const marker = env.calls.length;
    await click(page, CONFIRM + ' ' + a('parent-cancel'));
    await page.waitForSelector('#award-options', { visible: true });
    assert.equal((await ui(page)).auth, false);
    assert.equal((await ui(page)).form, 'points');
    assert.equal(await page.$(CONFIRM), null);
    assert.equal(await page.$('#editor-form [name="name"]'), null);
    assert.ok(await page.$('#award-options ' + a('book-preset', ITEM_ID)), 'the item remains available after returning');
    assert.equal(actionPosts(marker).length, 0);
    assert.equal((await snapshot(page)).points.length, 0);
  });

  await Q.check('Double-clicking confirm adds the award exactly once', async () => {
    const before = await sql(), marker = env.calls.length;
    const beforeTotals = M.totals(before.state);
    await openConfirm();
    assert.equal(actionPosts(marker).length, 0);
    assert.equal((await page.$$(CONFIRM)).length, 1);
    await B.click(page, a('points-confirm'), { clickCount: 2 });
    await booked();
    const after = await sql(), posting = actionPosts(marker);
    assert.equal(posting.length, 1, 'double-click submits one action only');
    assert.equal(posting[0].action.type, 'points.add');
    assert.equal(after.revision, before.revision + 1);
    assert.equal(after.state.points.length, before.state.points.length + 1);
    const saved = after.state.points.at(-1);
    assert.deepEqual([saved.name, saved.points, saved.reason, saved.itemId, saved.categoryId], ['一起阅读', 3, '亲子共读', ITEM_ID, 'study']);
    assert.equal(saved.id, 'points-' + posting[0].action.id);
    assert.deepEqual(M.totals(after.state), { earned: beforeTotals.earned + 3, spent: beforeTotals.spent, available: beforeTotals.available + 3 });
    assert.equal(after.state.points.reduce((sum, row) => sum + row.points, 0), M.totals(after.state).earned);
    assert.equal(await page.$(CONFIRM), null);
    assert.equal((await snapshot(page)).points.length, 1);
    assert.equal(await page.$eval('[data-testid="earned-points"]', node => node.textContent), '3');
    assert.equal(await page.$eval('[data-testid="available-points"]', node => node.textContent), '3');
    assert.match(await page.$eval('.points-recent-list li', node => node.textContent), /一起阅读[\s\S]*\+3/);
    await Q.shot(page, 'home-award-after');
  });

  await Q.check('After refresh the ledger, details and balances remain consistent', async () => {
    const stored = await sql();
    await persistAndReload();
    assert.equal(await page.$eval('[data-testid="earned-points"]', node => node.textContent), '3');
    assert.equal(await page.$eval('[data-testid="available-points"]', node => node.textContent), '3');
    assert.equal(await page.$eval('#sheet-title', node => node.textContent).catch(() => ''), '');
    assert.match(await page.$eval('.points-recent-list li', node => node.textContent), /一起阅读[\s\S]*\+3/);
    assert.match(await page.$eval('.points-recent-list li', node => node.textContent), /亲子共读/);
    assert.deepEqual(await snapshot(page), stored.state);
    await click(page, a('records'));
    await click(page, a('history', 'points'));
    await page.waitForSelector('.record-list');
    const detail = await page.$eval('.record-list', node => node.textContent);
    assert.match(detail, /一起阅读/);
    assert.match(detail, /\+3/);
    const rows = await page.$$eval('.record-list [data-action="record-detail"]', nodes => nodes.length);
    assert.equal(rows, 1);
    await click(page, '.record-list ' + a('record-detail'));
    await page.waitForSelector('.points-record-detail');
    const recordDetail = await page.$eval('.points-record-detail', node => node.innerText);
    assert.match(recordDetail, /一起阅读/);
    assert.match(recordDetail, /3\s*分/);
    assert.match(recordDetail, /亲子共读/);
    assert.ok(await page.$('.sheet-footer ' + a('record-edit')), 'the historical record edit entry is preserved');
    await Q.shot(page, 'home-award-record-detail');
  });

  await Q.check('The original record edit entry and the picker edit action still open editors', async () => {
    await click(page, a('record-edit', (await sql()).state.points[0].id));
    await page.waitForSelector('#sheet-title');
    assert.equal(await page.$eval('#sheet-title', node => node.textContent), '编辑加分记录');
    assert.ok(await page.$('#editor-form [name="name"]'));
    assert.ok(await page.$('#editor-form [name="points"]'));
    assert.ok(await page.$('#editor-form [name="reason"]'));
    await click(page, '.sheet-header ' + a('form-close'));
    await page.waitForSelector('.sheet-header ' + a('form-close'));
    await click(page, '.sheet-header ' + a('form-close'));
    await Q.home(page);
    await openPicker();
    await click(page, '#award-options ' + a('choose-point', ITEM_ID));
    await page.waitForSelector('#editor-form [name="name"]', { visible: true });
    assert.equal(await page.$eval('#sheet-title', node => node.textContent), '修改本次加分');
    assert.equal(await page.$eval('#editor-form [name="name"]', node => node.value), '一起阅读');
    const marker = env.calls.length;
    await click(page, a('award-pick-back'));
    await page.waitForSelector('#award-options', { visible: true });
    await click(page, '.sheet-header ' + a('form-close'));
    await page.waitForSelector('#award-options', { hidden: true });
    assert.equal((await sql()).state.points.length, 1, 'opening editors does not record an award');
    assert.equal(actionPosts(marker).length, 0);
  });

  assert.deepEqual(Q.report.pageErrors, []);
  Q.report.boundaries.push('One synthetic family at 390×844 in headless Chrome; native iPad/Safari, real external services and production data are not verified by this run.');
});
