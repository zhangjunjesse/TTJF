'use strict';

const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const { createAssistantService } = require('../assistant-service.cjs');
const { B, M, action, click } = Q;

const SEED_TIME = Date.parse('2026-11-30T05:20:00Z');
const BEHAVIORS = [
  { name: '自主阅读', count: 6, points: 5, categoryId: 'study' },
  { name: '跳绳', count: 5, points: 4, categoryId: 'exercise' },
  { name: '整理书包', count: 4, points: 3, categoryId: 'habits' },
  { name: '主动洗碗', count: 3, points: 3, categoryId: 'chores' }
];

let env, page, familyId, failNext = false;

function scriptedProvider() {
  const scriptedTurns = [
    [
      [['load_skill', { skills: ['points'] }]],
      [['inspect_uncategorized_points', {}]],
      [['draft_batch_categorize', {
        assignments: BEHAVIORS.map(b => ({ name: b.name, categoryId: b.categoryId }))
      }]]
    ],
    [
      [['load_skill', { skills: ['points'] }]],
      [['inspect_uncategorized_points', {}]],
      [['draft_batch_categorize', {
        assignments: [{ name: '主动洗碗', categoryId: 'chores' }]
      }]]
    ]
  ];
  let currentSteps = null;
  return createAssistantService({
    apiKey: 'test-only',
    chatEnabled: true,
    fetch: async (_url, opts) => {
      if (failNext) {
        return new Response(JSON.stringify({ error: { message: 'provider outage' } }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      const payload = JSON.parse(opts.body);
      const user = payload.messages.find(m => m.role === 'user');
      if (user && !currentSteps) currentSteps = scriptedTurns.shift();
      const step = currentSteps && currentSteps.shift();
      assert.ok(step, 'Unexpected provider turn or step');
      if (!currentSteps.length) currentSteps = null;
      return Response.json({
        id: 'batch-e2e-' + Date.now(),
        model: payload.model,
        created: 1,
        object: 'chat.completion',
        choices: [{
          index: 0,
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: null,
            tool_calls: step.map(([name, args], i) => ({
              id: 'call-' + i + '-' + Date.now(),
              type: 'function',
              function: { name, arguments: JSON.stringify(args) }
            }))
          }
        }]
      });
    }
  });
}

async function stored() {
  return (await env.database.query('SELECT revision, state FROM saas_families WHERE id=$1', [familyId])).rows[0];
}

async function openAssistant() {
  await click(page, action('assistant-open'));
  await page.waitForFunction(() => window.FamilyAssistantPanel && window.FamilyAssistantPanel.getState().loaded);
}

async function sendAssistant(text) {
  await B.fill(page, '#assistant-chat-input', text);
  await click(page, '#assistant-chat-send');
}

async function waitPendingCard() {
  await page.waitForSelector('.assistant-draft-pending', { visible: true, timeout: 10000 });
}

Q.execute(async () => {
  Q.phase('assistant-batch-categorize');
  Q.report.command = 'node test/assistant-batch-categorize-browser.cjs';
  env = await Q.initialize({ assistantService: scriptedProvider() });
  env.clock(SEED_TIME);
  page = await env.newPage({ width: 390, height: 844, controlledClock: true });
  Q.active(page);
  page.setDefaultTimeout(8000);

  await Q.registerAndVerify(page, 'batch-cat-' + Q.RUN + '@example.test');
  familyId = await Q.createFamily(page, '批量归类测试家庭', '小禾');

  let rev = (await env.api(page, '/api/state')).body.revision;
  let seq = 0;
  for (const group of BEHAVIORS) {
    for (let i = 0; i < group.count; i++) {
      seq += 1;
      const res = await env.api(page, '/api/action', 'POST', {
        revision: rev,
        action: {
          id: 'seed-uncat-' + seq,
          type: 'points.add',
          name: group.name,
          points: group.points,
          reason: group.name + '记录第' + (i + 1) + '次'
        }
      });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      rev = res.body.revision;
    }
  }
  await page.reload({ waitUntil: 'load' });
  await Q.ready(page, familyId);
  await B.homeView(page, 'points');
  await Q.home(page);

  await Q.check('Assistant drafts batch categorization for 18 uncategorized awards with zero SQLite writes before confirm', async () => {
    const before = await stored();
    assert.equal(before.state.points.length, 18);
    assert.equal(before.state.points.filter(p => !p.categoryId).length, 18);

    await openAssistant();
    await sendAssistant('帮我把最近还没分类的加分按行为归好类');
    await waitPendingCard();

    const cardText = await page.$eval('.assistant-draft-pending', el => el.textContent);
    assert.match(cardText, /确认批量整理分类/);
    assert.match(cardText, /共整理 18 笔/);
    assert.equal(await page.$eval('.assistant-draft-pending [data-assistant-action="confirm"]', el => el.textContent), '确认归类 18 笔');
    assert.equal(await page.$eval('.assistant-draft-pending [data-assistant-action="apply"]', el => el.textContent), '查看与调整');

    const stillBefore = await stored();
    assert.equal(stillBefore.revision, before.revision);
    assert.equal(stillBefore.state.points.filter(p => !p.categoryId).length, 18);
    await Q.shot(page, 'batch-card-390');
  });

  await Q.check('Review sheet skips one behavior group (18 -> 15), commits to SQLite, updates chart and receipt, and survives reload', async () => {
    await click(page, '.assistant-draft-pending [data-assistant-action="apply"]');
    await page.waitForSelector('.sheet[data-form-kind="batchCategorize"]', { visible: true });

    const initialSheet = await page.evaluate(() => ({
      summary: document.querySelector('#batch-cat-summary')?.textContent || '',
      safe: document.querySelector('.category-delete-safe')?.textContent || '',
      rows: document.querySelectorAll('.batch-cat-row').length,
      saveText: document.querySelector('.sheet-save')?.textContent || '',
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      minSelectHeight: Math.min(...Array.from(document.querySelectorAll('.batch-cat-select')).map(el => el.getBoundingClientRect().height)),
      minSelectFontSize: Math.min(...Array.from(document.querySelectorAll('.batch-cat-select')).map(el => parseFloat(getComputedStyle(el).fontSize)))
    }));
    assert.match(initialSheet.summary, /待归类 18 笔 · 共 71 分/);
    assert.match(initialSheet.safe, /只更新记录所属分类，不改变已得分数和兑换积分/);
    assert.equal(initialSheet.rows, 4);
    assert.equal(initialSheet.saveText, '确认归类 18 笔');
    assert.equal(initialSheet.overflow, false);
    assert.ok(initialSheet.minSelectHeight >= 48, 'Expected >=48px select touch target: ' + initialSheet.minSelectHeight);
    assert.ok(initialSheet.minSelectFontSize >= 16, 'Expected >=16px select font-size to prevent iOS zoom: ' + initialSheet.minSelectFontSize);

    // Check 320px responsiveness with no horizontal overflow and >= 48px touch target.
    await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1 });
    await B.delay(80);
    const narrow = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      sheetOverflow: (document.querySelector('.sheet')?.scrollWidth || 0) > (document.querySelector('.sheet')?.clientWidth || 0) + 1,
      minSelectHeight: Math.min(...Array.from(document.querySelectorAll('.batch-cat-select')).map(el => el.getBoundingClientRect().height))
    }));
    assert.equal(narrow.overflow, false);
    assert.equal(narrow.sheetOverflow, false);
    assert.ok(narrow.minSelectHeight >= 48);

    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await B.delay(80);

    // Skip all 4 to confirm disabled state when 0 records remain, then un-skip the first 3.
    for (let i = 0; i < 4; i++) await page.select('select[name="assign-' + i + '"]', '__skip__');
    const allSkipped = await page.evaluate(() => ({
      saveText: document.querySelector('.sheet-save')?.textContent || '',
      disabled: !!document.querySelector('.sheet-save')?.disabled,
      summary: document.querySelector('#batch-cat-summary')?.textContent || ''
    }));
    assert.equal(allSkipped.saveText, '确认归类 0 笔');
    assert.equal(allSkipped.disabled, true);
    assert.match(allSkipped.summary, /当前没有待归类的记录/);

    await page.select('select[name="assign-0"]', 'study');
    await page.select('select[name="assign-1"]', 'exercise');
    await page.select('select[name="assign-2"]', 'habits');

    const skippedOne = await page.evaluate(() => ({
      saveText: document.querySelector('.sheet-save')?.textContent || '',
      disabled: !!document.querySelector('.sheet-save')?.disabled,
      summary: document.querySelector('#batch-cat-summary')?.textContent || '',
      skippedClass: document.querySelector('.batch-cat-row[data-assign-index="3"]')?.classList.contains('is-skipped')
    }));
    assert.equal(skippedOne.saveText, '确认归类 15 笔');
    assert.equal(skippedOne.disabled, false);
    assert.match(skippedOne.summary, /待归类 15 笔 · 共 62 分/);
    assert.equal(skippedOne.skippedClass, true);
    await Q.shot(page, 'batch-review-390');

    await click(page, '.sheet-save');
    await page.waitForFunction(() => !window.FamilyDemo.getUI().form && !window.FamilyDemo.getUI().pending);

    const afterFirst = await stored();
    assert.deepEqual(M.totals(afterFirst.state), { earned: 71, spent: 0, available: 71 });
    assert.equal(afterFirst.state.points.filter(p => p.categoryId === 'study').length, 6);
    assert.equal(afterFirst.state.points.filter(p => p.categoryId === 'exercise').length, 5);
    assert.equal(afterFirst.state.points.filter(p => p.categoryId === 'habits').length, 4);
    assert.equal(afterFirst.state.points.filter(p => !p.categoryId).length, 3);

    await page.waitForSelector('.assistant-draft-card', { visible: true });
    await page.waitForFunction(() => {
      const cards = document.querySelectorAll('.assistant-draft-card');
      const last = cards[cards.length - 1];
      return last && last.textContent.includes('已办理') && last.textContent.includes('已批量整理分类');
    });
    const receiptText = await page.$$eval('.assistant-draft-card', cards => cards[cards.length - 1]?.textContent || '');
    assert.match(receiptText, /已办理/);
    assert.match(receiptText, /已批量整理分类/);
    assert.match(receiptText, /已整理 15 笔：学习 6 笔、运动 5 笔、生活习惯 4 笔/);
    await click(page, 'button[data-assistant-action="close"]');
    await page.waitForFunction(() => window.FamilyAssistantPanel && !window.FamilyAssistantPanel.getState().open);

    await page.waitForSelector('.cat-bar-chart', { visible: true });
    const barsBeforeReload = await page.$$eval('.cat-bar-chart .cat-bar-col', cols => cols.map(c => c.textContent));
    assert.ok(barsBeforeReload.some(t => /学习/.test(t) && /30/.test(t) && /6次/.test(t)));
    assert.ok(barsBeforeReload.some(t => /运动/.test(t) && /20/.test(t) && /5次/.test(t)));
    assert.ok(barsBeforeReload.some(t => /生活习惯/.test(t) && /12/.test(t) && /4次/.test(t)));
    assert.ok(barsBeforeReload.some(t => /未分类/.test(t) && /9/.test(t) && /3次/.test(t)));
    await Q.shot(page, 'batch-home-after-390');

    await page.reload({ waitUntil: 'load' });
    await Q.ready(page, familyId);
    await B.homeView(page, 'points');
    const barsAfterReload = await page.$$eval('.cat-bar-chart .cat-bar-col', cols => cols.map(c => c.textContent));
    assert.deepEqual(barsAfterReload, barsBeforeReload);

    await openAssistant();
    const persistedReceipt = await page.$$eval('.assistant-draft-card', cards => cards[cards.length - 1]?.textContent || '');
    assert.match(persistedReceipt, /已整理 15 笔：学习 6 笔、运动 5 笔、生活习惯 4 笔/);
    await click(page, 'button[data-assistant-action="close"]');
    await page.waitForFunction(() => window.FamilyAssistantPanel && !window.FamilyAssistantPanel.getState().open);
  });

  await Q.check('Second batch request categorizes remaining records via one-tap card confirm', async () => {
    await openAssistant();
    await sendAssistant('把剩下的未分类记录也归好类');
    await waitPendingCard();

    assert.equal(await page.$eval('.assistant-draft-pending [data-assistant-action="confirm"]', el => el.textContent), '确认归类 3 笔');
    await click(page, '.assistant-draft-pending [data-assistant-action="confirm"]');
    await page.waitForFunction(() => !window.FamilyDemo.getUI().form && !window.FamilyDemo.getUI().pending);
    await page.waitForFunction(() => {
      const cards = document.querySelectorAll('.assistant-draft-card');
      const last = cards[cards.length - 1];
      return last && last.textContent.includes('已办理') && last.textContent.includes('已整理 3 笔');
    });
    await click(page, 'button[data-assistant-action="close"]');
    await page.waitForFunction(() => window.FamilyAssistantPanel && !window.FamilyAssistantPanel.getState().open);
    await page.waitForFunction(() => document.querySelectorAll('.cat-bar-chart .cat-bar-col.is-uncat').length === 0);

    const afterSecond = await stored();
    assert.equal(afterSecond.state.points.filter(p => !p.categoryId).length, 0);
    assert.equal(afterSecond.state.points.filter(p => p.categoryId === 'chores').length, 3);
    assert.deepEqual(M.totals(afterSecond.state), { earned: 71, spent: 0, available: 71 });
    const barsFinal = await page.$$eval('.cat-bar-chart .cat-bar-col', cols => cols.map(c => c.textContent));
    assert.ok(barsFinal.some(t => /家务/.test(t) && /9/.test(t) && /3次/.test(t)));
  });

  await Q.check('Assistant provider error shows clear feedback with 0 SQLite writes', async () => {
    const beforeErr = await stored();
    failNext = true;
    await openAssistant();
    await sendAssistant('再帮我整理一下');
    await page.waitForSelector('#assistant-chat-feedback:not([hidden])', { visible: true });
    const errText = await page.$eval('#assistant-chat-error', el => el.textContent);
    assert.match(errText, /助手暂时没有回应/);
    const afterErr = await stored();
    assert.equal(afterErr.revision, beforeErr.revision);
    assert.deepEqual(afterErr.state, beforeErr.state);
    await click(page, 'button[data-assistant-action="close"]');
  });

  await Q.check('No uncaught browser page errors occurred', async () => {
    assert.deepEqual(Q.report.pageErrors, []);
  });
});
