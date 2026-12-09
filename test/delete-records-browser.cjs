'use strict';

const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const { B, action, click, ui, status, snapshot, totals } = Q;

const FIXED_NOW = Date.parse('2026-12-01T09:00:00Z');

Q.execute(async function () {
  Q.phase('delete-records');
  Q.report.command = 'node test/delete-records-browser.cjs';

  const env = await Q.initialize();
  env.clock(FIXED_NOW);
  const page = await env.newPage({ width: 390, height: 844, controlledClock: true });
  Q.active(page);
  page.setDefaultTimeout(8000);

  const email = 'delete-records-' + Q.RUN + '@example.test';
  await Q.registerAndVerify(page, email);
  const familyId = await Q.createFamily(page, '删除记录验收家', '小禾', 'parent');
  await Q.ready(page, familyId);

  let rev = (await env.api(page, '/api/state')).body.revision;
  for (const act of [
    { id: 'pt-small', type: 'points.add', name: '自主阅读', points: 5, reason: '自己读完绘本' },
    { id: 'pt-big', type: 'points.add', name: '坚持打卡', points: 30, reason: '连续一周按时完成' },
    { id: 'pt-child', type: 'points.add', name: '整理玩具', points: 6, reason: '主动收拾积木' },
    { id: 'rw-pencil', type: 'reward.save', reward: { id: 'rw-pencil', name: '彩虹铅笔', points: 10, category: 'daily', enabled: true, icon: 'pencil' } },
    { id: 'rw-book', type: 'reward.save', reward: { id: 'rw-book', name: '绘本', points: 8, category: 'daily', enabled: true, icon: 'pencil' } },
    { id: 'rw-snack', type: 'reward.save', reward: { id: 'rw-snack', name: '果冻', points: 4, category: 'daily', enabled: true, icon: 'pencil' } },
    { id: 'rd-1', type: 'reward.redeem', rewardId: 'rw-pencil', expectedPoints: 10, note: '选了紫色' },
    { id: 'rd-2', type: 'reward.redeem', rewardId: 'rw-book', expectedPoints: 8, note: '睡前故事书' },
    { id: 'rd-3', type: 'reward.redeem', rewardId: 'rw-snack', expectedPoints: 4, note: '午后点心' }
  ]) {
    const res = await env.api(page, '/api/action', 'POST', { revision: rev, action: act });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    rev = res.body.revision;
  }

  await page.reload({ waitUntil: 'load' });
  await Q.ready(page, familyId);
  assert.deepEqual(await totals(page), { earned: 41, spent: 22, available: 19 });

  async function dbState() {
    return (await env.database.query('SELECT revision, state FROM saas_families WHERE id=$1', [familyId])).rows[0];
  }

  async function toastText() {
    await page.waitForFunction(() => {
      const el = document.getElementById('toast');
      return el && el.className.indexOf('visible') >= 0 && el.textContent.trim().length > 0;
    }, { timeout: 6000 });
    return page.$eval('#toast', el => el.textContent.trim());
  }

  await Q.check('Parent deletes an award record with point revocation from 加分详情', async () => {
    await click(page, action('records'));
    await page.waitForSelector('.sheet[data-form-kind="records"]', { visible: true });

    await click(page, '.record-list ' + action('record-detail', 'points:points-pt-small'));
    await page.waitForSelector('.sheet[data-form-kind="recordDetail"]', { visible: true });
    await click(page, '.sheet-footer ' + action('record-delete', 'points:points-pt-small'));
    await page.waitForSelector('.sheet[data-form-kind="deleteRecord"]', { visible: true });

    const choiceState = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.delete-choice-card')];
      const restore = document.querySelector('input[name="restorePoints"][value="true"]');
      const keep = document.querySelector('input[name="restorePoints"][value="false"]');
      return {
        heights: cards.map(c => c.getBoundingClientRect().height),
        restoreChecked: restore.checked,
        restoreDisabled: restore.disabled,
        keepChecked: keep.checked,
        bodyText: document.querySelector('.sheet[data-form-kind="deleteRecord"] .sheet-body').innerText
      };
    });
    assert.ok(choiceState.heights.every(h => h >= 52), 'Choice cards meet 52px touch height');
    assert.equal(choiceState.restoreChecked, true);
    assert.equal(choiceState.restoreDisabled, false);
    assert.equal(choiceState.keepChecked, false);
    assert.match(choiceState.bodyText, /剩余积分：19 分 → 14 分/);
    await Q.shot(page, '01-delete-award-restore');

    await click(page, Q.save);
    await page.waitForFunction(() => window.FamilyDemo.getUI().form === 'records' && !window.FamilyDemo.getUI().pending, { timeout: 8000 });
    assert.match(await toastText(), /已删除加分记录并扣回 5 分/);
    assert.equal(await page.$('.record-list ' + action('record-detail', 'points:points-pt-small')), null);
    assert.deepEqual(await totals(page), { earned: 36, spent: 22, available: 14 });
  });

  await Q.check('Parent deletes an award larger than available balance with restorePoints disabled', async () => {
    await click(page, '.record-list ' + action('record-detail', 'points:points-pt-big'));
    await page.waitForSelector('.sheet[data-form-kind="recordDetail"]', { visible: true });
    await click(page, '.sheet-footer ' + action('record-delete', 'points:points-pt-big'));
    await page.waitForSelector('.sheet[data-form-kind="deleteRecord"]', { visible: true });

    const stateCheck = await page.evaluate(() => {
      const restore = document.querySelector('input[name="restorePoints"][value="true"]');
      const keep = document.querySelector('input[name="restorePoints"][value="false"]');
      return {
        restoreDisabled: restore.disabled,
        restoreChecked: restore.checked,
        keepChecked: keep.checked,
        cardDisabled: restore.closest('.delete-choice-card').classList.contains('is-disabled'),
        bodyText: document.querySelector('.sheet[data-form-kind="deleteRecord"] .sheet-body').innerText
      };
    });
    assert.equal(stateCheck.restoreDisabled, true);
    assert.equal(stateCheck.restoreChecked, false);
    assert.equal(stateCheck.keepChecked, true);
    assert.equal(stateCheck.cardDisabled, true);
    assert.match(stateCheck.bodyText, /当前剩余积分不足 30 分，无法扣回/);
    await Q.shot(page, '02-delete-award-insufficient');

    await click(page, Q.save);
    await page.waitForFunction(() => window.FamilyDemo.getUI().form === 'records' && !window.FamilyDemo.getUI().pending, { timeout: 8000 });
    assert.match(await toastText(), /已删除加分记录（保留原积分）/);
    assert.equal(await page.$('.record-list ' + action('record-detail', 'points:points-pt-big')), null);
    assert.deepEqual(await totals(page), { earned: 36, spent: 22, available: 14 });
    assert.deepEqual((await dbState()).state.balanceAdjustments, { earned: 30, spent: 0 });
  });

  await Q.check('Parent deletes redemption records with refund vs keep spent points from 兑换详情', async () => {
    await click(page, action('history', 'redemptions'));
    await click(page, '.record-list ' + action('record-detail', 'redemption:redeem-rd-1'));
    await page.waitForSelector('.sheet[data-form-kind="recordDetail"]', { visible: true });
    await click(page, '.sheet-footer ' + action('record-delete', 'redemption:redeem-rd-1'));
    await page.waitForSelector('.sheet[data-form-kind="deleteRecord"]', { visible: true });

    assert.equal(await page.$eval('input[name="restorePoints"][value="true"]', el => el.checked), true);
    assert.match(await page.$eval('.sheet[data-form-kind="deleteRecord"] .sheet-body', el => el.innerText), /剩余积分：14 分 → 24 分/);
    await Q.shot(page, '03-delete-redemption-refund');

    await click(page, Q.save);
    await page.waitForFunction(() => window.FamilyDemo.getUI().form === 'records' && !window.FamilyDemo.getUI().pending, { timeout: 8000 });
    assert.match(await toastText(), /已删除兑换记录并退回 10 分/);
    assert.equal(await page.$('.record-list ' + action('record-detail', 'redemption:redeem-rd-1')), null);
    assert.deepEqual(await totals(page), { earned: 36, spent: 12, available: 24 });

    await click(page, '.record-list ' + action('record-detail', 'redemption:redeem-rd-2'));
    await page.waitForSelector('.sheet[data-form-kind="recordDetail"]', { visible: true });
    await click(page, '.sheet-footer ' + action('record-delete', 'redemption:redeem-rd-2'));
    await page.waitForSelector('.sheet[data-form-kind="deleteRecord"]', { visible: true });

    await click(page, '.delete-choice-card:has(input[value="false"])');
    assert.equal(await page.$eval('input[name="restorePoints"][value="false"]', el => el.checked), true);
    await click(page, Q.save);
    await page.waitForFunction(() => window.FamilyDemo.getUI().form === 'records' && !window.FamilyDemo.getUI().pending, { timeout: 8000 });
    assert.match(await toastText(), /已删除兑换记录（不退还积分）/);
    assert.equal(await page.$('.record-list ' + action('record-detail', 'redemption:redeem-rd-2')), null);
    assert.deepEqual(await totals(page), { earned: 36, spent: 12, available: 24 });
    assert.deepEqual((await dbState()).state.balanceAdjustments, { earned: 30, spent: 8 });
  });

  await Q.check('Parent deletes a gift from 编辑礼品 after confirmation', async () => {
    await Q.home(page);
    await click(page, action('jump-rewards'));
    await page.waitForSelector('.sheet[data-form-kind="rewards"]', { visible: true });
    await click(page, action('reward-list'));
    await page.waitForSelector('.sheet[data-form-kind="reward-list"]', { visible: true });
    await click(page, action('reward-edit', 'rw-pencil'));
    await page.waitForSelector('.sheet[data-form-kind="reward"]', { visible: true });

    await click(page, action('reward-delete', 'rw-pencil'));
    await page.waitForFunction(() => window.FamilyDemo.getUI().authPhase === 'confirm', { timeout: 8000 });
    assert.equal(await page.$eval('#sheet-title', el => el.textContent), '确认删除礼品');
    assert.match(await page.$eval('.sheet[data-form-kind="parent:reward"] .sheet-body', el => el.innerText), /彩虹铅笔/);
    await Q.shot(page, '04-delete-reward-confirm');

    await click(page, Q.parentSubmit);
    await page.waitForFunction(() => !window.FamilyDemo.getUI().auth && !window.FamilyDemo.getUI().pending && window.FamilyDemo.getUI().form === 'reward-list', { timeout: 8000 });
    assert.match(await toastText(), /已删除礼品「彩虹铅笔」/);
    assert.equal(await page.$('.manage-list ' + action('reward-edit', 'rw-pencil')), null);
    assert.equal((await dbState()).state.rewards.some(r => r.id === 'rw-pencil'), false);
  });

  await Q.check('Child mode renders zero record-delete controls in 加分详情 and 兑换详情', async () => {
    await Q.home(page);
    await click(page, action('preferences'));
    await click(page, action('switch-to-child'));
    await page.waitForFunction(() => window.FamilyDemo.getUI().role === 'child' && !window.FamilyDemo.getUI().form, { timeout: 8000 });

    await click(page, '[data-testid="child-requests"] ' + action('records'));
    await page.waitForSelector('.sheet[data-form-kind="records"]', { visible: true });
    await click(page, '.record-list ' + action('record-detail', 'points:points-pt-child'));
    await page.waitForSelector('.sheet[data-form-kind="recordDetail"]', { visible: true });
    assert.equal((await page.$$(action('record-delete'))).length, 0, 'Child 加分详情 must have zero delete buttons');
    await Q.shot(page, '05-child-record-detail-readonly');

    await click(page, '.sheet-header ' + action('form-close'));
    await page.waitForFunction(() => window.FamilyDemo.getUI().form === 'records', { timeout: 6000 });
    await click(page, action('history', 'redemptions'));
    await click(page, '.record-list ' + action('record-detail', 'redemption:redeem-rd-3'));
    await page.waitForSelector('.sheet[data-form-kind="recordDetail"]', { visible: true });
    assert.equal((await page.$$(action('record-delete'))).length, 0, 'Child 兑换详情 must have zero delete buttons');

    await page.reload({ waitUntil: 'load' });
    await Q.ready(page, familyId);
    assert.deepEqual(await snapshot(page), (await dbState()).state);
    assert.deepEqual(Q.report.pageErrors, []);
  });
});
