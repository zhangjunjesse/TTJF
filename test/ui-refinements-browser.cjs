'use strict';

// Each named case uses a fresh synthetic account and temporary SQLite database.
// Run a single case with UI_REFINEMENT_CASE under the bounded test runner.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Q = require('./saas-browser.cjs');
const { createAssistantService } = require('../assistant-service.cjs');
const { route } = require('../assistant-tools.cjs');
const { B, M, PIN, action: a, click, ui, snapshot, save, parentSubmit } = Q;
const CASE = process.env.UI_REFINEMENT_CASE || 'award';
assert.ok(['award', 'picker', 'template', 'templateDelete', 'history', 'voice', 'retry', 'balance', 'aiForm', 'aiFormPartial'].includes(CASE), 'Unknown UI_REFINEMENT_CASE');
// A configured provider is called only when this specific case explicitly opts in.
const FORM_LIVE = CASE === 'aiForm' && process.env.UI_FORM_LIVE === '1';
const FORM_INPUT = '以后自己读书满二十分钟，奖励五分';
const CHILD = '合成核对宝';
const EMAIL = 'ui-' + CASE.toLowerCase() + '-' + Q.RUN + '@example.test';
const defaultCategoryChoices = M.pointCategories({}).map(({ id, name }) => ({ id, name }));
const modelChecks = [], assistantResults = [], formRequests = [];
let env, page, familyId, sequence = 0;

function progress(message) {
  fs.mkdirSync(Q.OUT, { recursive: true });
  fs.writeFileSync(path.join(Q.OUT, 'flow-progress.json'), JSON.stringify({
    case: CASE, message, at: new Date().toISOString(), checks: Q.report.checks
  }, null, 2));
}
const recent = (marker, route) => env.calls.slice(marker).filter(call => call.path === route);
async function sql() {
  return (await env.database.query('SELECT revision,state FROM saas_families WHERE id=$1', [familyId])).rows[0];
}
async function fixtureAction(input, protectedAction = true) {
  const response = await env.api(page, '/api/state');
  assert.equal(response.status, 200);
  const action = { ...input, id: 'ui-refinement-' + CASE + '-' + (++sequence) };
  let grant;
  if (protectedAction) {
    const challenge = await env.api(page, '/api/parent/challenge', 'POST', { revision: response.body.revision, action });
    assert.equal(challenge.status, 200, JSON.stringify(challenge.body));
    const verified = await env.api(page, '/api/parent/verify', 'POST', { challengeId: challenge.body.challengeId, answer: PIN });
    assert.equal(verified.status, 200, JSON.stringify(verified.body)); grant = verified.body.grant;
  }
  const result = await env.api(page, '/api/action', 'POST', { revision: response.body.revision, action, grant });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
}
function formAssistant() {
  const provider = async (url, options) => {
    const body = JSON.parse(options.body), messages = body.messages;
    assert.ok(Object.keys(body).every(key => ['model', 'temperature', 'max_tokens', 'response_format', 'messages', 'thinking','tools','tool_choice'].includes(key)),
      'Provider request metadata contains no family data');
    if (body.thinking !== undefined) assert.ok(Object.keys(body.thinking).join(',') === 'type' && body.thinking.type === 'disabled');
    assert.deepEqual(messages.slice(0,2).map(message => message.role), ['system', 'user'], 'The provider gets a static system prompt and one synthetic instruction');
    const prompt = JSON.parse(messages[1].content);
    assert.ok(Object.keys(prompt).sort().join(',') === 'context,draft,draftStatus,instruction,messages', 'No account or state wrapper reaches the model');
    assert.deepEqual([prompt.messages,prompt.draft,prompt.draftStatus],[[],null,null]);
    assert.deepEqual(prompt.context, { scope: 'pointItemCreate', pointCategories: defaultCategoryChoices },
      'The new-template provider receives only the form type and the enabled category IDs and names');
    assert.equal(prompt.instruction, CASE === 'aiFormPartial' ? '以后自己读书满二十分钟' : FORM_INPUT);
    for (const marker of [CHILD, familyId, PIN, Q.PASSWORD, EMAIL,
      'ui-common', '合成常用行为', '主动整理桌面', '合成手动预设原因', 'SYNTHETIC_LEGACY_MUST_NOT_RENDER', 'synthetic-ui-form-key']) {
      assert.ok(!options.body.includes(marker), 'Account, ledger, preset, manual-field and credential markers stay out of the provider body');
    }
    if(messages.length===2) modelChecks.push({ inputMode: prompt.context.scope, instruction: prompt.instruction, categoryCount: prompt.context.pointCategories.length });
    if (FORM_LIVE) return global.fetch(url, options);
    const args={name:'自己读书满20分钟',...(CASE==='aiFormPartial'?{}:{points:5,reason:'',enabled:true})};
    return Response.json({choices:[{message:{tool_calls:[{type:'function',function:{name:'draft_rule',arguments:JSON.stringify(args)}}]}}]});
  };
  const service = FORM_LIVE ? createAssistantService({fetch:provider}) :
    require('./assistant-fixture.cjs').createAssistantService({chatEnabled:true,apiKey:'synthetic-ui-form-key',
      baseUrl:'https://ui-form.example.test/v1',fetch:provider});
  assert.equal(service.status().mode, 'connected', 'UI_FORM_LIVE=1 requires a configured model; local fallback is not live verification');
  return { status: service.status, interpret: service.interpret, chat: async (...args) => {
    const result = await service.chat(...args); assistantResults.push(result); return result;
  } };
}
async function setup() {
  Q.phase('ui-refinement-' + CASE);
  env = await Q.initialize({ assistantService: CASE === 'award' ? createAssistantService({chatEnabled:false,apiKey:''}) : CASE === 'aiForm' || CASE === 'aiFormPartial' ? formAssistant() : {
    status: () => ({ mode: 'local', label: '合成指令测试' }),
    interpret: async () => ({kind:'clarify',question:'请说明操作'}),
    chat: async text => {
      if (CASE === 'history') return route({ '打开兑换记录':'redemptions', '打开积分':'points' }[text]);
      return { mode: 'local', kind: 'action', action: { type: 'points.add',
        payload: { name: '合成语音行为', points: 11, reason: '完整读完故事并主动分享' } } };
    }
  } });
  env.clock(Date.parse('2026-11-17T04:30:00Z'));
  page = await env.newPage({ controlledClock: true, width: CASE === 'picker' ? 390 : 905, height: CASE === 'picker' ? 844 : 768 }); Q.active(page);
  if (CASE === 'aiForm' || CASE === 'aiFormPartial') page.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/assistant/chat/turn') return;
    const body = JSON.parse(request.postData());
    formRequests.push({ keys: Object.keys(body).sort(), text: body.text, context: body.context });
  });
  page.setDefaultTimeout(7000);
  await page.evaluateOnNewDocument(() => { window.SpeechRecognition = undefined; window.webkitSpeechRecognition = undefined; });
  progress('Creating isolated SaaS fixture');
  const headers = await Q.signInFixture(page, EMAIL);
  familyId = await Q.fixtureFamily(headers, '合成界面核对-' + CASE, CHILD);
  await page.goto(env.origin, { waitUntil: 'domcontentloaded' }); await Q.ready(page, familyId);
  await fixtureAction({ type: 'parent.setup', method: 'pin', pin: PIN, confirmPin: PIN }, false);
  await fixtureAction({ type: 'pointItem.save', item: { id: 'ui-common', name: '合成常用行为', points: 5, reason: '主动整理桌面', enabled: true } });
  if (CASE === 'picker') {
    for (let index = 1; index <= 31; index++) {
      // Fixture creation spans normal verification windows; production limits stay enabled.
      if (index % 15 === 0) env.clock(env.now() + 61000);
      await fixtureAction({ type: 'pointItem.save', item: { id: 'ui-picker-' + index, name: '练习' + String(index).padStart(2, '0') + '：自己收好学习用品', points: 5, reason: '', enabled: true } });
    }
  }
  if (CASE === 'templateDelete') {
    await fixtureAction({ type: 'pointItem.save', item: { id: 'ui-retained', name: '合成保留常用行为', points: 8, reason: '', enabled: true } });
    await fixtureAction({ type: 'points.add', itemId: 'ui-common', reason: '合成删除前的历史原因' });
  }
  if (CASE === 'balance') await fixtureAction({ type: 'reward.save', reward: { id: 'ui-gift', name: '合成兑换礼品', points: 20, category: 'daily', enabled: true, icon: 'pencil' } });
  if (CASE === 'history') {
    await fixtureAction({ type: 'points.add', name: '合成兑换前积累', points: 50, reason: '隔离测试积分' });
    await fixtureAction({ type: 'reward.save', reward: { id: 'ui-gift', name: '合成兑换礼品', points: 12, category: 'daily', enabled: true, icon: 'pencil' } });
    await fixtureAction({ type: 'redemption.request', rewardId: 'ui-gift' }, false);
    const state = (await env.api(page, '/api/state')).body.state;
    await fixtureAction({ type: 'redemption.approve', requestId: state.requests[0].id, expectedPoints: 12, note: '合成已完成兑换' });
  }
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => {
    const state = window.FamilySaas && window.FamilySaas.status();
    return state && (state.ready || state.view === 'families');
  });
  if ((await Q.status(page)).view === 'families') await click(page, Q.sa('select-family', familyId));
  await Q.ready(page, familyId); await Q.pointsHome(page);
  progress('Fixture ready');
}
async function openHomeAward() {
  await click(page, a('add-points'));
  await page.waitForSelector('#editor-form #award-options, #editor-form [name="name"]', { visible: true });
  assert.equal((await ui(page)).form, 'points');
  assert.equal(await page.$('#parent-form'), null);
}
async function openCustom(values = {}) {
  await openHomeAward();
  if (await page.$('#award-options')) {
    await click(page, a('points-new'));
    await page.waitForSelector('#editor-form [name="name"]', { visible: true });
  }
  await B.fillForm(page, { name: '合成核对行为', points: 5, reason: '主动收好书包', recordTime: '11:45', ...values });
}
async function submitHomeAward(marker, before, options = {}) {
  assert.deepEqual(recent(marker, '/api/parent/challenge'), []);
  assert.deepEqual(recent(marker, '/api/action'), []);
  assert.deepEqual(await sql(), before, 'editing the award leaves the ledger untouched');
  await click(page, save, options);
  await page.waitForSelector('#parent-form [name="answer"]', { visible: true });
  assert.equal((await ui(page)).authPhase, 'verify');
  assert.equal(await page.$eval('#parent-form [name="answer"]', node => node === document.activeElement), true);
  assert.equal(await page.$eval('#parent-error', node => node.hidden), true);
  assert.equal(recent(marker, '/api/parent/challenge').length, 1);
  assert.deepEqual(recent(marker, '/api/action'), []);
  assert.deepEqual(await sql(), before, 'requesting verification alone does not book the award');
  return page.$eval('.authorization-summary', node => node.innerText);
}
async function review(marker, before) {
  await click(page, save);
  return assertReview(marker, before);
}
async function assertReview(marker, before) {
  assert.equal((await ui(page)).authPhase, 'confirm');
  assert.ok(await page.$('.points-confirm-dialog[role="dialog"][aria-modal="true"]'));
  assert.equal(await page.$('#parent-form [name="answer"]'), null);
  assert.deepEqual(recent(marker, '/api/parent/challenge'), []);
  assert.deepEqual(recent(marker, '/api/action'), []);
  assert.deepEqual(await sql(), before, 'review leaves SQLite untouched');
  const text = await page.$eval('.points-confirm-dialog', node => node.textContent);
  assert.match(text, new RegExp(CHILD)); assert.match(text, /记录时间/);
  assert.equal(await page.evaluate(() => document.querySelector('.points-confirm-dialog').contains(document.activeElement)), true);
  return text;
}
async function confirm(options = {}) {
  if (options.keyboard) {
    const buttonsAndFields = await page.$$eval('.points-confirm-dialog :is(button,input,textarea,select)', nodes => nodes.length);
    const focused = () => page.evaluate(() => ({
      inside: document.querySelector('.points-confirm-dialog')?.contains(document.activeElement),
      action: document.activeElement.dataset.action
    }));
    let current = await focused();
    for (let tab = 0; tab <= buttonsAndFields && current.action !== 'points-confirm'; tab++) {
      assert.equal(current.inside, true, 'keyboard focus stays in the open review');
      await page.keyboard.press('Tab'); current = await focused();
    }
    assert.equal(current.action, 'points-confirm', 'the review can be submitted with the keyboard');
    await page.keyboard.press('Tab');
    assert.equal((await focused()).inside, true, 'Tab from the final button wraps within the dialog');
    await page.keyboard.down('Shift'); await page.keyboard.press('Tab'); await page.keyboard.up('Shift');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'points-confirm');
    await page.keyboard.press('Enter');
  } else await B.click(page, a('points-confirm'), { clickCount: options.double ? 2 : 1 });
  await page.waitForSelector('#parent-form [name="answer"]');
  assert.equal((await ui(page)).authPhase, 'verify');
  assert.ok(await page.$('.parent-dialog[aria-describedby="parent-dialog-prompt"]'));
  assert.match(await page.$eval('.parent-dialog-prompt', node => node.textContent), /请家长输入 PIN/);
  assert.equal(await page.evaluate(() => document.activeElement.name), 'answer');
  assert.equal(await page.$eval('#parent-error', node => node.hidden), true, 'review activation does not submit an empty PIN');
}
async function finish(pin = PIN, double = false, keyboard = false) {
  await B.fill(page, '#parent-form [name="answer"]', pin);
  if (keyboard) await page.keyboard.press('Enter');
  else await B.click(page, parentSubmit, { clickCount: double ? 2 : 1 });
  if (pin === PIN) await page.waitForFunction(() => {
    const state = window.FamilyDemo.getUI(); return !state.auth && !state.pending;
  });
}
async function award() {
  await Q.check('A custom points-home award shows the child, amount and time at verification and returns to the editable draft', async () => {
    const before = await sql(), marker = env.calls.length;
    await openCustom();
    assert.match(await page.$eval(save, node => node.textContent), /确认加\s*5\s*分/);
    const text = await submitHomeAward(marker, before, { clickCount: 2 });
    for (const value of [CHILD, '合成核对行为', '11:45', '主动收好书包']) assert.ok(text.includes(value));
    assert.match(text, /\+5\s*分/);
    await click(page, '.sheet-footer ' + a('parent-cancel'));
    assert.equal((await ui(page)).form, 'points'); assert.equal((await ui(page)).auth, false);
    for (const [name, value] of Object.entries({ name: '合成核对行为', points: '5', recordTime: '11:45', reason: '主动收好书包' })) {
      assert.equal(await page.$eval('#editor-form [name="' + name + '"]', node => node.value), value);
    }
    assert.deepEqual(recent(marker, '/api/parent/verify'), []); assert.deepEqual(await sql(), before);
    await Q.shot(page, 'award-draft-restored'); progress('Returned to the editable award after cancelling verification');
  });
  await Q.check('An edited home award requires a valid PIN and presents one wallet celebration after a double submit', async () => {
    const before = await sql(), marker = env.calls.length;
    await Q.pointsHome(page); await openCustom({points:7});
    await page.evaluate(() => {
      window.__uiReceiptCount = 0;
      const observe = () => {
        const toast = document.querySelector('#toast');
        if (!toast || window.__uiToastObserver) return;
        window.__uiToastObserver = new MutationObserver(() => {
          if (toast.classList.contains('points-receipt') && !toast.hidden) window.__uiReceiptCount++;
        });
        window.__uiToastObserver.observe(toast, { attributes: true, attributeFilter: ['class', 'hidden'] });
      };
      observe();
    });
    await submitHomeAward(marker, before, { clickCount: 2 });
    assert.deepEqual(await sql(), before);
    await finish('000000');
    await page.waitForFunction(() => { const error = document.querySelector('#parent-error'); return error && !error.hidden; });
    assert.deepEqual(await sql(), before); assert.equal(recent(marker, '/api/action').length, 0);
    assert.equal(await page.evaluate(() => window.__uiReceiptCount), 0, 'wrong PIN triggers no success presentation');
    await click(page, '.sheet-footer ' + a('parent-cancel'));
    await submitHomeAward(env.calls.length, before); await Q.shot(page, 'parent-pin'); await finish(PIN, true);
    await page.waitForSelector('#toast.points-receipt', { visible: true });
    assert.equal(await page.evaluate(() => window.__uiReceiptCount >= 1), true);
    assert.match(await page.$eval('#toast.points-receipt', node => node.textContent), /合成核对行为.*\+7 分/);
    assert.equal(await page.$eval('[data-testid="available-points"]', node => node.textContent), '7');
    await Q.shot(page, 'award-success-receipt');
    const after = await sql();
    assert.equal(M.totals(after.state).earned, M.totals(before.state).earned + 7);
    assert.equal(after.state.points.filter(row => row.name === '合成核对行为' && row.points === 7).length, 1);
    const writes = recent(marker, '/api/action').filter(call => call.action && call.action.type === 'points.add');
    assert.equal(writes.length, 1); assert.equal(writes[0].action.hasGrant, true);
    assert.equal(recent(marker, '/api/parent/challenge').length, 2);
    assert.deepEqual(await snapshot(page), after.state); progress('PIN, cancellation and single committed write verified');
  });
  await Q.check('An edited common behavior shows its own name and reason before PIN verification', async () => {
    await Q.home(page); const before = await sql(), marker = env.calls.length;
    await click(page, a('add-points')); await click(page, a('choose-point', 'ui-common'));
    const text = await submitHomeAward(marker, before); assert.match(text, /合成常用行为/); assert.match(text, /主动整理桌面/);
    assert.deepEqual(await sql(), before);
    await click(page, '.sheet-footer ' + a('parent-cancel')); assert.deepEqual(await sql(), before);
  });
}
async function picker() {
  await Q.check('The points-home editor searches all enabled presets and restores the full list when the search clears', async () => {
    const before = await sql(), marker = env.calls.length;
    await openHomeAward();
    const options = '#award-options ' + a('choose-point');
    const ids = () => page.$$eval(options, nodes => nodes.map(node => node.dataset.id));
    const height = () => page.$eval('#award-options', node => node.getBoundingClientRect().height);
    const all = await ids();
    const denseHeight = await height();
    assert.deepEqual(all.toSorted(), before.state.pointItems.filter(item => item.enabled).map(item => item.id).toSorted());
    await Q.type(page, '#award-preset-search', '练习08');
    assert.deepEqual(await ids(), ['ui-picker-8']);
    assert.ok(await height() < denseHeight, 'one matching preset takes less space in the editor');
    await click(page, '#award-options ' + a('choose-point', 'ui-picker-8'));
    assert.equal(await page.$eval('#editor-form [name="name"]', node => node.value), '练习08：自己收好学习用品');
    assert.equal(await page.$('#award-options'), null);
    await click(page, a('award-pick-back'));
    await page.waitForSelector('#award-options', { visible: true });
    await B.fill(page, '#award-preset-search', '');
    assert.deepEqual(await ids(), all);
    assert.equal(await height(), denseHeight, 'clearing the search restores the original list height');
    await click(page, '#award-options ' + a('choose-point', all.at(-1)));
    assert.equal(await page.$eval('#editor-form [name="itemId"]', node => node.value), all.at(-1));
    assert.deepEqual(await sql(), before); assert.deepEqual(recent(marker, '/api/parent/challenge'), []);
    await Q.home(page);
  });
  await Q.check('The legacy companion phone picker restores its page capacity after a one-result search and keeps every behavior reachable', async () => {
    const seeded = await sql();
    const legacy = await B.createEnvironment(page.browser(), { state:seeded.state });
    try {
      const page = await legacy.newPage({width:390, height:844});
      await legacy.load(page);
      const before = (await legacy.api('/api/state')).body;
      await B.homeView(page, 'companion'); await click(page, a('add-points')); await click(page, a('picker-search'));
      const custom = '.behavior-picker-body ' + a('points-new');
      const customTarget = await B.metrics(page, custom);
      assert.ok(customTarget.length === 1 && customTarget[0].width >= 48 && customTarget[0].height >= 48 && customTarget[0].inViewport && customTarget[0].reachable,
        'The labeled custom award remains a 48px target without scrolling');
      const initial = (await ui(page)).picker;
      assert.equal(initial.total, 32); assert.ok(initial.pages > 1 && initial.pageSize > 2);
      const gridHeight = () => page.$eval('.picker-grid', node => node.getBoundingClientRect().height);
      const denseHeight = await gridHeight();
      await Q.shot(page, 'picker-dense');
      await Q.type(page, '#behavior-search', '练习08');
      await page.waitForFunction(() => window.FamilyDemo.getUI().picker.total === 1);
      assert.equal((await ui(page)).picker.items[0].id, 'ui-picker-8');
      const singleHeight = await gridHeight();
      assert.ok(singleHeight < denseHeight, 'A one-result grid fits its actual content');
      await Q.shot(page, 'picker-one-result');
      await click(page, '.picker-search ' + a('picker-clear'));
      const restored = (await ui(page)).picker;
      assert.equal(restored.total, 32); assert.equal(restored.pageSize, initial.pageSize);
      assert.equal(restored.pages, initial.pages); assert.equal(restored.page, 0);
      const restoredHeight = await gridHeight();
      assert.ok(Math.abs(restoredHeight - denseHeight) < 1, 'Clearing search restores the dense grid height');
      await Q.shot(page, 'picker-cleared');
      const seen = [];
      for (let pageIndex = 0; pageIndex < restored.pages; pageIndex++) {
        const current = (await ui(page)).picker;
        assert.equal(current.page, pageIndex);
        seen.push(...current.items.map(item => item.id));
        if (pageIndex + 1 < restored.pages) await click(page, a('picker-next'), { scroll: false });
      }
      assert.equal(seen.length, 32); assert.equal(new Set(seen).size, 32);
      assert.deepEqual(seen.slice().sort(), before.state.pointItems.map(item => item.id).sort());
      assert.deepEqual((await legacy.api('/api/state')).body.state, before.state);
      assert.equal(legacy.requests.some(row => row.path === '/api/action'), false);
      Q.report.pickerCapacity = { initial, restored, denseHeight, singleHeight, restoredHeight, seen };
      progress('Dense search, clearing and all-page reachability verified without writes');
    } finally { await legacy.close(); }
  });
}
async function template() {
  await Q.check('Creating a named common behavior uses explicit template copy and changes no earned points', async () => {
    const before = await sql();
    await openHomeAward(); await click(page, a('point-list'));
    assert.match(await page.$eval('.template-create', node => node.textContent), /新建/);
    assert.equal(await page.$eval('.template-create', node => node.getAttribute('aria-label')), '新建常用行为');
    assert.equal(await page.$eval('#sheet-title', node => node.textContent), '常用行为');
    await click(page, a('point-item-new'));
    assert.match(await page.$eval('.sheet', node => node.textContent), /本次不增加积分/);
    await B.fillForm(page, { name: '合成新建常用行为', points: 9, reason: '默认预设原因' });
    const marker = env.calls.length; await click(page, save);
    await page.waitForSelector('#parent-form [name="answer"]');
    assert.equal(await page.$(a('points-confirm')), null, 'template maintenance is separate from an actual award');
    assert.deepEqual(await sql(), before); await finish();
    const after = await sql(); assert.deepEqual(M.totals(after.state), M.totals(before.state));
    assert.equal(after.state.pointItems.filter(item => item.name === '合成新建常用行为').length, 1);
    assert.deepEqual(recent(marker, '/api/action').map(call => call.action.type), ['pointItem.save']);
    await Q.home(page); assert.equal(await page.$eval(a('add-points'), node => node.textContent.trim()), '加分');
    await Q.shot(page, 'template-distinct-from-award');
  });
}
async function deleteTemplateDialog(before, marker) {
  assert.equal(await page.$eval(a('point-item-delete'), node => node.type), 'button');
  await click(page, a('point-item-delete'));
  await page.waitForSelector('#parent-form [name="answer"]');
  assert.equal((await ui(page)).authPhase, 'verify');
  assert.equal(await page.$eval('#sheet-title', node => node.textContent), '确认删除常用行为');
  assert.ok(await page.$('.parent-dialog[role="dialog"][aria-modal="true"][aria-describedby="parent-dialog-prompt"]'));
  assert.match(await page.$eval('.parent-dialog-prompt', node => node.textContent), /过去的加分记录和积分都会保留/);
  const summary = await page.$eval('.authorization-summary', node => node.textContent);
  assert.match(summary, /合成常用行为/); assert.doesNotMatch(summary, /合成未保存的行为改名/);
  assert.equal(await page.$eval(parentSubmit, node => node.textContent.trim()), '验证并删除');
  assert.equal(await page.$(a('points-confirm')), null, 'Deleting a template never opens an award review');
  assert.equal(await page.evaluate(() => document.activeElement.name), 'answer');
  assert.deepEqual(recent(marker, '/api/action'), []);
  assert.deepEqual(await sql(), before, 'Opening deletion confirmation leaves SQLite unchanged');
}
async function templateDelete() {
  await Q.check('Deleting a saved common behavior names the persisted item; cancellation restores an invalid edited draft without writes', async () => {
    const before = await sql();
    assert.deepEqual(M.totals(before.state), { earned: 5, spent: 0, available: 5 });
    assert.equal(before.state.points[0].itemId, 'ui-common', 'The fixture has a real historical award linked to the template');
    await openHomeAward(); assert.ok(await Q.visible(page, a('choose-point', 'ui-common')));
    await click(page, a('point-list'));
    await click(page, a('point-item-new'));
    assert.equal(await page.$(a('point-item-delete')), null, 'An unsaved template has nothing to delete');
    await click(page, '.sheet-header ' + a('form-close'));
    await click(page, a('point-item-edit', 'ui-common'));
    assert.equal(await page.$eval(a('point-item-delete'), node => node.textContent.trim()), '删除常用行为');
    await B.fillForm(page, { name: '合成未保存的行为改名', points: 0, reason: '合成未保存的原因' });
    assert.equal(await page.$eval('#editor-form', node => node.checkValidity()), false);
    const marker = env.calls.length; await deleteTemplateDialog(before, marker);
    await Q.shot(page, 'template-delete-confirmation');
    await click(page, '.sheet-footer ' + a('parent-cancel'));
    assert.equal((await ui(page)).form, 'pointItem'); assert.equal((await ui(page)).auth, false);
    for (const [name, value] of Object.entries({ name: '合成未保存的行为改名', points: '0', reason: '合成未保存的原因' })) {
      assert.equal(await page.$eval('#editor-form [name="' + name + '"]', node => node.value), value);
    }
    assert.deepEqual(await sql(), before); assert.deepEqual(recent(marker, '/api/action'), []);
    assert.deepEqual(await snapshot(page), before.state);
    await click(page, '.sheet-header ' + a('form-close'));
    assert.equal((await ui(page)).form, 'point-list');
    await click(page, a('point-item-edit', 'ui-common'));
    assert.equal((await ui(page)).form, 'pointItem'); assert.deepEqual(await sql(), before);
    progress('Template deletion cancelled with its draft and ledger intact, then the editor was closed and reopened');
  });
  await Q.check('After cancelling and reopening, a wrong PIN cannot delete; valid confirmation returns to management and preserves historical points', async () => {
    const before = await sql(), marker = env.calls.length;
    await deleteTemplateDialog(before, marker); await finish('000000');
    await page.waitForFunction(() => { const error = document.querySelector('#parent-error'); return error && !error.hidden; });
    assert.deepEqual(await sql(), before); assert.deepEqual(recent(marker, '/api/action'), []);
    await click(page, '.sheet-footer ' + a('parent-cancel'));
    await deleteTemplateDialog(before, marker); await finish(PIN, true);
    const after = await sql();
    assert.equal(after.revision, before.revision + 1);
    assert.deepEqual(after.state.pointItems, before.state.pointItems.filter(item => item.id !== 'ui-common'));
    assert.deepEqual(after.state.points, before.state.points); assert.deepEqual(after.state.redemptions, before.state.redemptions);
    assert.deepEqual(M.totals(after.state), M.totals(before.state)); assert.deepEqual(M.growth(after.state), M.growth(before.state));
    const writes = recent(marker, '/api/action');
    assert.deepEqual(writes.map(call => call.action.type), ['pointItem.delete']); assert.equal(writes[0].action.hasGrant, true);
    assert.equal((await ui(page)).form, 'point-list', 'Successful deletion from a reopened editor returns to the current management list');
    assert.equal(await page.$(a('point-item-edit', 'ui-common')), null); assert.ok(await Q.visible(page, a('point-item-edit', 'ui-retained')));
    await Q.home(page); await openHomeAward();
    assert.equal(await page.$(a('choose-point', 'ui-common')), null); assert.ok(await Q.visible(page, a('choose-point', 'ui-retained')));
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => { const s = window.FamilySaas.status(); return s.ready || s.view === 'families'; });
    if ((await Q.status(page)).view === 'families') await click(page, Q.sa('select-family', familyId));
    await Q.ready(page, familyId); await Q.pointsHome(page); assert.deepEqual(await snapshot(page), after.state);
    assert.equal(await page.$eval('[data-testid="earned-points"]', node => Number(node.textContent)), 5);
    assert.equal(await page.$eval('[data-testid="available-points"]', node => Number(node.textContent)), 5);
    await openHomeAward(); assert.equal(await page.$(a('choose-point', 'ui-common')), null);
    assert.ok(await Q.visible(page, a('choose-point', 'ui-retained')));
    await click(page, a('point-list'));
    assert.equal(await page.$(a('point-item-edit', 'ui-common')), null); assert.ok(await Q.visible(page, a('point-item-edit', 'ui-retained')));
    await Q.home(page); await click(page, a('records')); await click(page, a('history', 'points'));
    const records = await page.$eval('.record-list', node => node.textContent);
    assert.match(records, /合成常用行为/); assert.match(records, /合成删除前的历史原因/); assert.doesNotMatch(records, /合成未保存的行为改名/);
    assert.deepEqual(await sql(), after); await Q.shot(page, 'template-delete-history-preserved');
    progress('One protected deletion persisted; retained template, historical award, growth and both balances verified after reload');
  });
}
async function openAIForm(text) {
  await openHomeAward(); await click(page, a('point-list')); await click(page, a('point-item-new'));
  assert.equal((await ui(page)).form, 'pointItem');
  assert.match(await page.$eval('.sheet', node => node.textContent), /本次不增加积分/);
  if (CASE === 'aiFormPartial') {
    assert.equal(await page.$eval('#editor-form [name="points"]', node => node.value), '5');
    await B.fillForm(page, { reason: '合成手动预设原因' });
  }
  await click(page, a('assistant-open'));
  await B.fill(page, '#assistant-chat-input', text); await click(page, '#assistant-chat-send');
  await page.waitForSelector('[data-assistant-action="apply"]', {visible:true,timeout:18000});
  assert.match(await page.$eval('#assistant-chat-log', node => node.textContent), new RegExp(text));
  await click(page, '[data-assistant-action="apply"]');
  assert.equal(assistantResults.length, 1);
  assert.equal(assistantResults[0].mode, 'connected', 'The request traverses the configured model adapter');
  assert.deepEqual(modelChecks, [{ inputMode: 'pointItemCreate', instruction: text, categoryCount: defaultCategoryChoices.length }]);
  assert.deepEqual(formRequests, [{ keys: ['context', 'generation', 'text', 'turnId'], text, context: {view:'points',form:'pointItem',targetId:''} }]);
}
async function assertUnsavedForm(before, marker) {
  assert.equal((await ui(page)).form, 'pointItem'); assert.equal((await ui(page)).auth, false);
  assert.deepEqual(recent(marker, '/api/parent/challenge'), []); assert.deepEqual(recent(marker, '/api/action'), []);
  assert.deepEqual(await sql(), before, 'Model generation leaves the family revision, templates and points unchanged');
  assert.deepEqual(await snapshot(page), before.state);
  return page.$eval('#editor-form', form => ({
    name: form.elements.name.value, points: form.elements.points.value, reason: form.elements.reason.value
  }));
}
async function aiForm() {
  await Q.check('A new common behavior uses model form generation and keeps twenty minutes and five points in an unsaved draft', async () => {
    const before = await sql(), marker = env.calls.length;
    await openAIForm(FORM_INPUT);
    assert.equal(assistantResults[0].kind, 'action'); assert.equal(assistantResults[0].action.type, 'pointItem.save');
    const draft = await assertUnsavedForm(before, marker);
    assert.match(draft.name, /(?:20|二十)\s*分钟/); assert.match(draft.name, /读书|阅读/); assert.equal(draft.points, '5');
    assert.match(await page.$eval('#assistant-form-status', node => node.textContent), /草稿|填写/);
    Q.report.aiForm = { provider: FORM_LIVE ? 'live' : 'mock', instruction: FORM_INPUT, draft,
      modelChecks, unsaved: true, earnedPoints: M.totals(before.state).earned, committedActions: 0 };
    await Q.shot(page, 'ai-form-unsaved'); progress('Model-generated template draft verified without saving or awarding points');
    await Q.home(page); assert.deepEqual(await sql(), before);
  });
}
async function aiFormPartial() {
  await Q.check('An incomplete model form fills the known behavior, asks for its score, and preserves a manual reason without saving', async () => {
    const before = await sql(), marker = env.calls.length;
    await openAIForm('以后自己读书满二十分钟');
    const result = assistantResults[0]; assert.equal(result.kind, 'form'); assert.equal(result.form, 'pointItem');
    assert.ok(result.missing.includes('points')); assert.equal(Object.hasOwn(result.fields, 'points'), false, 'Twenty minutes is not an award amount');
    const draft = await assertUnsavedForm(before, marker);
    assert.match(draft.name, /(?:20|二十)\s*分钟/); assert.equal(draft.points, '', 'An unspecified score clears the initial default five');
    assert.equal(draft.reason, '合成手动预设原因');
    assert.match(await page.$eval('#assistant-form-status', node => node.textContent), /多少分|分值|积分/);
    Q.report.aiForm = { provider: 'mock', draft, missing: result.missing, modelChecks, unsaved: true, committedActions: 0 };
    await Q.shot(page, 'ai-form-partial'); progress('Partial form and missing-score prompt verified');
  });
}
async function history() {
  await Q.check('Rewards opens existing redemption history directly, and back restores the gift list and selected filter without writes', async () => {
    const before = await sql(), marker = env.calls.length;
    await click(page, a('jump-rewards')); await click(page, a('reward-filter', 'daily'));
    const gifts = await page.$$eval('.reward-card', nodes => nodes.map(node => node.dataset.id));
    await click(page, a('rewards-history'));
    assert.equal((await ui(page)).form, 'records');
    assert.equal(await page.$eval('.history-tabs .active', node => node.dataset.id), 'redemptions');
    assert.match(await page.$eval('.record-list', node => node.textContent), /合成兑换礼品/);
    assert.match(await page.$eval('.record-list', node => node.textContent), /合成已完成兑换/);
    await Q.shot(page, 'rewards-existing-redemption-record');
    await click(page, '.sheet-header ' + a('form-close'));
    assert.equal((await ui(page)).form, 'rewards');
    assert.equal(await page.$eval('.filter-tabs .active', node => node.dataset.id), 'daily');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'rewards-history');
    assert.deepEqual(await page.$$eval('.reward-card', nodes => nodes.map(node => node.dataset.id)), gifts);
    assert.deepEqual(await sql(), before); assert.deepEqual(recent(marker, '/api/parent/challenge'), []); assert.deepEqual(recent(marker, '/api/action'), []);
  });
  await Q.check('Assistant history cards open the requested ledger tab and show completed records without a write', async () => {
    const before = await sql(), marker = env.calls.length;
    for (const [prompt, tab, record] of [
      ['打开兑换记录', 'redemptions', '合成已完成兑换'],
      ['打开积分', 'points', '合成兑换前积累']
    ]) {
      await Q.home(page); await click(page, a('assistant-open'));
      await B.fill(page, '#assistant-chat-input', prompt); await click(page, '#assistant-chat-send');
      await page.waitForFunction(title => document.querySelector('.assistant-message:last-child .assistant-route strong')?.textContent === title, {}, prompt);
      await click(page, '.assistant-message:last-child [data-assistant-action="route"]');
      assert.equal((await ui(page)).form, 'records');
      assert.equal(await page.$eval('.history-tabs .active', node => node.dataset.id), tab);
      assert.ok((await page.$eval('.record-list', node => node.textContent)).includes(record));
    }
    assert.deepEqual(await sql(), before); assert.deepEqual(recent(marker, '/api/action'), []);
  });
}
async function voice() {
  await Q.check('An HTTP assistant award proposal remains a draft and passes the same explicit review before PIN and persistence', async () => {
    const before = await sql(), marker = env.calls.length;
    await click(page, a('assistant-open')); await B.fill(page, '#assistant-chat-input','今天读完故事，加十一分'); await click(page, '#assistant-chat-send');
    await page.waitForSelector('[data-assistant-action="apply"]', {visible:true});
    await click(page, '[data-assistant-action="apply"]');
    await page.waitForFunction(() => window.FamilyDemo.getUI().form === 'points');
    assert.equal(await page.$eval('[name="name"]', node => node.value), '合成语音行为');
    assert.deepEqual(await sql(), before); assert.deepEqual(recent(marker, '/api/parent/challenge'), []); assert.deepEqual(recent(marker, '/api/action'), []);
    const text = await review(marker, before); assert.match(text, /\+11\s*分/); assert.match(text, /完整读完故事并主动分享/);
    await Q.shot(page, 'voice-award-review'); await confirm({ keyboard: true }); await finish(PIN, false, true);
    const after = await sql(); assert.equal(M.totals(after.state).earned, M.totals(before.state).earned + 11);
    assert.equal(recent(marker, '/api/action').filter(call => call.action && call.action.type === 'points.add').length, 1);
  });
}
async function retry() {
  await Q.check('Losing a committed award response reconciles the original points-home submission once after PIN', async () => {
    const before = await sql(), marker = env.calls.length;
    await openCustom({ name: '合成丢失回执', points: 3 }); await submitHomeAward(marker, before);
    await page.evaluate(() => {
      const nativeSend = XMLHttpRequest.prototype.send;
      let armed = true;
      XMLHttpRequest.prototype.send = function () {
        if (armed && this.__qaPath === '/api/action') {
          armed = false;
          const xhr = this, onload = xhr.onload;
          xhr.onload = function (event) {
            if (xhr.status === 200) { window.__lostAwardResponse = true; xhr.ontimeout(); }
            else onload.call(xhr, event);
          };
        }
        return nativeSend.apply(this, arguments);
      };
    });
    await finish();
    assert.equal(await page.evaluate(() => window.__lostAwardResponse), true);
    const after = await sql(); assert.equal(M.totals(after.state).earned, M.totals(before.state).earned + 3);
    assert.equal(after.state.points.filter(row => row.name === '合成丢失回执').length, 1);
    assert.equal(recent(marker, '/api/action').filter(call => call.action && call.action.type === 'points.add').length, 1);
    assert.deepEqual(await snapshot(page), after.state);
    const next = env.calls.length;
    await openCustom({ name: '合成下一笔', points: 2 }); await submitHomeAward(next, after);
    assert.match(await page.$eval('.authorization-summary', node => node.textContent), /合成下一笔/);
  });
}
async function balance() {
  async function wallet(earned, available) {
    await Q.pointsHome(page);
    assert.equal(await page.$eval('[data-testid="earned-points"]', node => Number(node.textContent)), earned);
    assert.equal(await page.$eval('[data-testid="available-points"]', node => Number(node.textContent)), available);
    assert.match(await page.$eval('.points-wallet ' + a('records'), node => node.getAttribute('aria-label')), new RegExp('历史总积分' + earned + '，可兑换积分' + available));
    assert.equal(await page.$eval(a('add-points'), node => node.textContent.trim()), '加分');
  }
  await Q.check('An optional blank reason saves once with a template, survives reload, and has an honest empty-history label', async () => {
    await wallet(0, 0);
    const before = await sql(), marker = env.calls.length;
    await openCustom({ name: '合成喂猫', points: 20, reason: '' });
    await click(page, '#editor-form [name="saveAsTemplate"]');
    assert.equal(await page.$eval('#editor-form [name="saveAsTemplate"]', node => node.checked), true);
    assert.equal(await page.$eval('#editor-form [name="reason"]', node => node.required), false);
    assert.match(await page.$eval('#editor-form [name="reason"]', node => node.closest('label').textContent), /选填/);
    const text = await submitHomeAward(marker, before);
    assert.ok(await page.$('.ledger-award-dialog'), 'the PIN dialog shows the points-home receipt');
    assert.equal(await page.$('.ledger-award-reason'), null, 'a blank optional reason is omitted from the new receipt');
    assert.doesNotMatch(text, /未填写/);
    await finish();
    const after = await sql(), saved = after.state.points.find(row => row.name === '合成喂猫');
    assert.equal(saved.reason, '');
    assert.equal(after.state.pointItems.find(row => row.id === saved.itemId).reason, '');
    assert.deepEqual(M.totals(after.state), { earned: 20, spent: 0, available: 20 });
    assert.equal(recent(marker, '/api/action').filter(call => call.action && call.action.type === 'points.add').length, 1);
    await Q.home(page);
    assert.equal(await page.$eval('[data-home-mode="points"] [data-testid="available-points"]', n => n.textContent), '20');
    const newest = await page.$eval('.points-recent-list li', n => n.textContent);
    assert.match(newest, /合成喂猫/);
    assert.match(newest, /\+20/);
    await click(page, a('home-week'));
    assert.match(await page.$eval('.points-detail-records', n => n.textContent), /合成喂猫/);
    await Q.home(page);
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => { const s = window.FamilySaas.status(); return s.ready || s.view === 'families'; });
    if ((await Q.status(page)).view === 'families') await click(page, Q.sa('select-family', familyId));
    await Q.ready(page, familyId); await wallet(20, 20);
    assert.deepEqual(await snapshot(page), after.state);
    await click(page, a('records')); await click(page, a('history', 'points'));
    const row = await page.$eval('.record-list', node => node.textContent);
    assert.match(row, /合成喂猫/); assert.match(row, /未填写原因/); assert.doesNotMatch(row, /礼品/);
    await Q.shot(page, 'empty-reason-ledger');
  });
  await Q.check('Redeeming the full balance lowers only redeemable points and preserves the historical award', async () => {
    await wallet(20, 20);
    await click(page, a('jump-rewards')); await click(page, a('redeem', 'ui-gift')); await click(page, save); await Q.settled(page);
    await Q.home(page); await click(page, a('jump-rewards'));
    const request = (await snapshot(page)).requests.find(row => row.status === 'pending');
    await click(page, a('redemption-approve', request.id)); await click(page, save);
    await page.waitForSelector('#parent-form [name="answer"]'); await finish();
    await wallet(20, 0);
    assert.deepEqual(M.totals((await sql()).state), { earned: 20, spent: 20, available: 0 });
    assert.match(await page.$eval('.points-recent-list', node => node.textContent), /合成喂猫/);
    await Q.shot(page, 'historical-total-after-full-redemption');
    await click(page, a('add-points')); await click(page, a('choose-point', 'ui-common')); await B.fillForm(page, { reason: '' });
    await submitHomeAward(env.calls.length, await sql()); await finish();
    await wallet(25, 5);
    assert.equal((await sql()).state.points.at(-1).reason, '', 'a preset reason is optional on each award');
  });
}
async function run() {
  if (FORM_LIVE) Q.report.boundaries = Q.report.boundaries.filter(line => !line.includes('paid service'));
  Q.report.boundaries.push('UI refinement case ' + CASE + ': real SaaS HTTP and temporary SQLite; synthetic email verification and ' +
    (FORM_LIVE ? 'explicitly opted-in configured model generation' : 'mock assistant generation') + ', no external mail, microphone or live family data.');
  await setup();
  await ({ award, picker, template, templateDelete, history, voice, retry, balance, aiForm, aiFormPartial })[CASE]();
  assert.deepEqual(Q.report.pageErrors, []); progress('Case complete');
}
Q.execute(run);
