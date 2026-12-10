'use strict';
const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const {createAssistantService} = require('../assistant-service.cjs');
const {B, M, action, click} = Q;
const scenario = process.env.POINT_CATEGORY_CASE || 'history';
const editCategory = '#editor-form select[name="categoryId"]';
const reviewCategory = '#parent-form select[name="categoryId"]';
const chatApply = '[data-assistant-action="apply"]';
const now = Date.parse('2026-11-29T06:00:00Z');
let env, page, family;
const livePoints = scenario === 'live-chinese' ? 120 : scenario === 'live-guarded' ? 8 : scenario === 'live-amount' ? 5 : 3;
const compoundInstruction = scenario === 'live-guarded' ? '用阅读模板给孩子加8分，这次归为运动，不修改模板，然后查看余额' :
  scenario === 'live-chinese' ? '按阅读模板加一百二十分，这次归为运动，然后查看余额' :
  '按阅读模板加' + (scenario === 'live-amount' ? livePoints : '') + '分，这次归为运动，然后查看余额';

let currentInstruction=compoundInstruction;
function liveService() {
  const settings = require('node:util').parseEnv(require('node:fs').readFileSync(process.argv[2] || '.env.saas.local','utf8'));
  assert.ok(settings.AI_API_KEY && settings.AI_BASE_URL && settings.AI_MODEL && settings.AI_CHAT_ENABLED === '1','Live model configuration is required');
  Q.report.providerStatus = [];
  return createAssistantService({apiKey:settings.AI_API_KEY,baseUrl:settings.AI_BASE_URL,model:settings.AI_MODEL,
    chatEnabled:true,formOnly:false,fetch:async (url,request) => {
      const body = JSON.parse(request.body);
      assert.equal(JSON.parse(body.messages.find(m=>m.role==="user").content).instruction, currentInstruction);
      const response = await fetch(url,request);
      Q.report.providerStatus.push(response.status);
      if (response.ok) {
        const message=(await response.clone().json()).choices[0].message;
        (Q.report.providerTools??=[]).push((message.tool_calls || []).map(call=>({name:call.function.name,arguments:call.function.arguments})));
      }
      return response;
    }});
}

function offlineService() {
  const reading = ['draft_award', {name:'读书',points:3,categoryId:'study'}];
  const template = ['draft_award', {itemId:'item-reading-template',points:3,categoryId:'study'}];
  const stars = ['draft_award', {name:'观星',points:2,categoryId:''}];
  const turns = {
    assistant: [reading, ['read_category_trends', {period:'last7',categoryId:'habits'}]],
    'assistant-replace': [reading, stars, template, stars, template, stars]
  }[scenario];
  if (!turns) return createAssistantService({apiKey:''});
  return require('./assistant-fixture.cjs').createAssistantService({
    apiKey:'test-only', chatEnabled:true, fetch:async () => {
      const [name,args] = turns.shift();
      return Response.json({choices:[{message:{tool_calls:[
        {type:'function',function:{name,arguments:JSON.stringify(args)}}
      ]}}]});
    }
  });
}

async function stored() {
  return (await env.database.query('SELECT state FROM saas_families WHERE id=$1', [family])).rows[0].state;
}
async function fixtureAction(input) {
  const current = await env.api(page, '/api/state');
  const response = await env.api(page, '/api/action', 'POST', {revision:current.body.revision, action:input});
  assert.equal(response.status, 200, JSON.stringify(response.body));
}
async function setup() {
  Q.phase('point-category-' + scenario);
  Q.report.command = 'POINT_CATEGORY_CASE=' + scenario + ' node test/point-categories-browser.cjs';
  env = await Q.initialize({assistantService:scenario.startsWith('live-') ? liveService() : offlineService()});
  const earlier = Date.parse('2026-11-20T03:00:00Z');
  env.clock(scenario === 'history' ? earlier : now);
  page = await env.newPage({width:390, height:844, controlledClock:true});
  Q.active(page);
  const email = 'categories-' + scenario + '-' + Q.RUN + '@example.test';
  await Q.registerAndVerify(page, email);
  family = await Q.createFamily(page, '分类测试家庭', '小禾');
  if (scenario === 'history') {
    await fixtureAction({id:'prior', type:'points.add', name:'听写', points:2, categoryId:'study'});
    await Q.logout(page);
    env.clock(now);
    await Q.login(page, email, Q.PASSWORD, family);
    await fixtureAction({id:'legacy', type:'points.add', name:'读了一篇短文', points:5});
  }
  await page.reload({waitUntil:'load'}); await Q.ready(page, family);
  await B.homeView(page, 'points'); await Q.home(page);
}
async function confirm() {
  await page.waitForFunction(() => {
    const ui = window.FamilyDemo.getUI();
    if (ui.authPhase === 'confirm' && document.querySelector('#parent-form')) return true;
    return !ui.auth && !ui.pending;
  });
  if (await page.$('#parent-form')) {
    assert.equal(await page.$('#parent-form [name="answer"]'), null);
    await click(page, Q.parentSubmit);
    await page.waitForFunction(() => { const ui=window.FamilyDemo.getUI(); return !ui.auth && !ui.pending; });
  }
}
async function assertNoIosZoomInputs(target, label) {
  const layout = await target.evaluate(() => {
    const controls = Array.from(document.querySelectorAll('.sheet input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]), .sheet textarea, .sheet select'))
      .filter(el => el.getClientRects().length > 0)
      .map(el => ({
        tag: el.tagName,
        name: el.name || el.id || '',
        fontSize: parseFloat(getComputedStyle(el).fontSize)
      }));
    return {
      controls,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      htmlTouchAction: getComputedStyle(document.documentElement).touchAction,
      bodyTouchAction: getComputedStyle(document.body).touchAction
    };
  });
  assert.ok(layout.scrollWidth <= layout.innerWidth + 1, label + ': no horizontal overflow (' + layout.scrollWidth + ' <= ' + layout.innerWidth + ')');
  for (const c of layout.controls) {
    assert.ok(c.fontSize >= 16, label + ': ' + c.tag + ' [' + c.name + '] font-size must be >= 16px to prevent iOS Safari zoom (got ' + c.fontSize + 'px)');
  }
  assert.equal(layout.htmlTouchAction, 'manipulation', label + ': html touch-action prevents double-tap zoom');
  assert.equal(layout.bodyTouchAction, 'manipulation', label + ': body touch-action prevents double-tap zoom');
}
async function history() {
  await Q.check('A parent can classify an old award without changing its value and see the comparison after reload', async () => {
    const before = await stored();
    await click(page, action('record-detail', 'points:points-legacy'));
    await click(page, action('edit-award-category', 'points-legacy'));
    assert.equal(await page.$eval(editCategory, select => select.value), '');
    await page.select(editCategory, 'study');
    await click(page, Q.save); await confirm();
    const after = await stored();
    assert.deepEqual(M.totals(after), M.totals(before));
    assert.deepEqual(after.points.map(row => [row.id,row.points,row.name,row.at]), before.points.map(row => [row.id,row.points,row.name,row.at]));
    assert.equal(after.points.find(row => row.id === 'points-legacy').categoryId, 'study');
    await page.reload({waitUntil:'load'}); await Q.ready(page, family); await Q.home(page);
    await click(page, action('home-week'));
    const report = await page.$eval('.points-categories', node => ({text:node.textContent, wide:node.scrollWidth>node.clientWidth+1}));
    assert.match(report.text, /学习5 分 · 1 次（较上个 7 天 \+3 分）/);
    assert.equal(report.wide, false);
    await Q.shot(page, 'weekly-category-comparison');
  });
  await Q.check('Category names can be created, renamed with live checks, and deleted with safe record migration (no archive)', async () => {
    const ledgerBefore = await stored();
    await click(page, action('point-categories'));
    await page.waitForSelector('.sheet[data-form-kind="pointCategories"]', { visible: true });
    assert.equal(await page.$('.sheet-body [name="archived"]'), null);
    await click(page, action('point-category-new'));
    await page.waitForSelector('.sheet[data-form-kind="pointCategory"]', { visible: true });
    await assertNoIosZoomInputs(page, 'pointCategory');
    assert.equal(await page.$('#editor-form [name="archived"]'), null, 'Archived dropdown is removed from UI');
    await B.fillForm(page, { name: '音乐练习', note: '鼓励每天练琴和乐理打卡' });
    assert.equal(await page.$eval('#category-note-len', n => n.textContent), '11 / 200');
    await click(page, Q.save); await confirm();
    await page.waitForSelector('.sheet[data-form-kind="pointCategories"]', { visible: true });
    const music = M.pointCategories(await stored()).find(row => row.name === '音乐练习');
    assert.ok(music);
    assert.equal(music.note, '鼓励每天练琴和乐理打卡');
    assert.equal(await page.$eval('[data-action="point-category-edit"][data-id="' + music.id + '"] .category-row-note', n => n.textContent), '鼓励每天练琴和乐理打卡');
    await Q.shot(page, 'category-list-with-note');

    await click(page, action('point-category-edit', 'study'));
    await page.waitForSelector('.sheet[data-form-kind="pointCategory"]', { visible: true });
    assert.equal(await page.$('#editor-form [name="archived"]'), null);
    assert.equal(await page.$eval('.sheet[data-form-kind="pointCategory"] .sheet-save', n => n.disabled), true);
    // Live duplicate name validation and character counter.
    await B.fillForm(page, { name: '音乐练习' });
    assert.equal(await page.$eval('#category-name-len', n => n.textContent), '4 / 24');
    assert.match(await page.$eval('#category-name-hint', n => n.textContent), /已经有「音乐练习」了/);
    assert.equal(await page.$eval('.sheet[data-form-kind="pointCategory"] .sheet-save', n => n.disabled), true);
    await B.fillForm(page, { name: '自主学习', note: '记录阅读和作业习惯' });
    assert.equal(await page.$eval('#category-note-len', n => n.textContent), '9 / 200');
    assert.equal(await page.$eval('.sheet[data-form-kind="pointCategory"] .sheet-save', n => n.disabled), false);
    await Q.shot(page, 'category-editor-with-note');
    await click(page, Q.save); await confirm();
    await page.waitForSelector('.sheet[data-form-kind="pointCategories"]', { visible: true });
    const renamed = await stored();
    assert.ok(M.pointCategories(renamed).some(row => row.id === 'study' && row.name === '自主学习' && row.note === '记录阅读和作业习惯'));
    assert.equal(renamed.points.at(-1).categoryId, 'study');

    // Close and verify homeWeek comparison table and category detail reflect the renamed category and note.
    await click(page, '.sheet[data-form-kind="pointCategories"] .sheet-back-btn');
    await page.waitForSelector('.sheet[data-form-kind="homeWeek"]', { visible: true });
    await assertNoIosZoomInputs(page, 'homeWeek');
    assert.match(await page.$eval('.points-category-table', node => node.textContent), /自主学习/);
    await page.select('#home-week-filter', 'category:study');
    await page.waitForSelector('.trend-category-note', { visible: true });
    assert.equal(await page.$eval('.trend-category-note', n => n.textContent), '记录阅读和作业习惯');
    await Q.shot(page, 'category-detail-with-note');
    await page.select('#home-week-filter', '');
    await page.waitForSelector('.points-category-table', { visible: true });

    // Open category management again: edit and clear note on '音乐练习', then delete it.
    await click(page, action('point-categories'));
    await page.waitForSelector('.sheet[data-form-kind="pointCategories"]', { visible: true });
    await click(page, action('point-category-edit', music.id));
    await page.waitForSelector('.sheet[data-form-kind="pointCategory"]', { visible: true });
    await B.fillForm(page, { note: '每天练琴二十分钟' });
    assert.equal(await page.$eval('.sheet[data-form-kind="pointCategory"] .sheet-save', n => n.disabled), false);
    await click(page, Q.save); await confirm();
    await page.waitForSelector('.sheet[data-form-kind="pointCategories"]', { visible: true });
    assert.equal(M.pointCategories(await stored()).find(row => row.id === music.id).note, '每天练琴二十分钟');

    await click(page, action('point-category-edit', music.id));
    await page.waitForSelector('.sheet[data-form-kind="pointCategory"]', { visible: true });
    await B.fillForm(page, { note: '' });
    assert.equal(await page.$eval('.sheet[data-form-kind="pointCategory"] .sheet-save', n => n.disabled), false);
    await click(page, Q.save); await confirm();
    await page.waitForSelector('.sheet[data-form-kind="pointCategories"]', { visible: true });
    assert.equal(M.pointCategories(await stored()).find(row => row.id === music.id).note, undefined);

    await click(page, action('point-category-edit', music.id));
    await page.waitForSelector('.sheet[data-form-kind="pointCategory"]', { visible: true });
    await click(page, action('point-category-delete', music.id));
    await page.waitForSelector('.sheet[data-form-kind="deleteCategory"]', { visible: true });
    assert.match(await page.$eval('.delete-record-meta', n => n.textContent), /还没有加分记录或常用行为用到它/);
    await click(page, Q.save); await confirm();
    await page.waitForSelector('.sheet[data-form-kind="pointCategories"]', { visible: true });
    assert.ok(!M.pointCategories(await stored()).some(row => row.id === music.id));

    // Delete used '自主学习' defaulting to 未分类: records stay intact with categoryId=''.
    await click(page, action('point-category-edit', 'study'));
    await click(page, action('point-category-delete', 'study'));
    await page.waitForSelector('.sheet[data-form-kind="deleteCategory"]', { visible: true });
    assert.equal(await page.$eval('input[name="moveTo"]:checked', n => n.value), '');
    assert.equal(await page.$eval('.sheet[data-form-kind="deleteCategory"] .sheet-save', n => n.textContent.trim()), '删除并移到「未分类」');
    await Q.shot(page, 'delete-category-confirm');
    await click(page, Q.save); await confirm();
    await page.waitForSelector('.sheet[data-form-kind="pointCategories"]', { visible: true });
    const afterUncat = await stored();
    assert.ok(!M.pointCategories(afterUncat).some(row => row.id === 'study'));
    assert.deepEqual(M.totals(afterUncat), M.totals(ledgerBefore));
    assert.equal(afterUncat.points.find(p => p.id === 'points-legacy').categoryId, '');

    // Create temp category, assign legacy award to it, delete migrating to 'exercise'.
    await click(page, action('point-category-new'));
    await B.fillForm(page, { name: '临时实验' });
    await click(page, Q.save); await confirm();
    await page.waitForSelector('.sheet[data-form-kind="pointCategories"]', { visible: true });
    const tempCat = M.pointCategories(await stored()).find(row => row.name === '临时实验');
    assert.ok(tempCat);
    await Q.home(page);
    await click(page, action('record-detail', 'points:points-legacy'));
    await click(page, action('edit-award-category', 'points-legacy'));
    await page.select(editCategory, tempCat.id);
    await click(page, Q.save); await confirm();
    await Q.home(page);
    await click(page, action('home-week'));
    await click(page, action('point-categories'));
    await click(page, action('point-category-edit', tempCat.id));
    await click(page, action('point-category-delete', tempCat.id));
    await page.waitForSelector('.sheet[data-form-kind="deleteCategory"]', { visible: true });
    await click(page, 'input[name="moveTo"][value="exercise"]');
    assert.equal(await page.$eval('.sheet[data-form-kind="deleteCategory"] .sheet-save', n => n.textContent.trim()), '删除并移到「运动」');
    await click(page, Q.save); await confirm();
    await page.waitForSelector('.sheet[data-form-kind="pointCategories"]', { visible: true });
    const afterMove = await stored();
    assert.ok(!M.pointCategories(afterMove).some(row => row.id === tempCat.id));
    assert.equal(afterMove.points.find(p => p.id === 'points-legacy').categoryId, 'exercise');
    assert.deepEqual(M.totals(afterMove), M.totals(ledgerBefore));
    assert.deepEqual(afterMove.points.map(r => [r.id, r.points, r.name, r.at]), ledgerBefore.points.map(r => [r.id, r.points, r.name, r.at]));
  });
}
async function assistant() {
  await Q.check('A parent edits an assistant suggestion, the receipt and weekly comparison use the saved category', async () => {
    await click(page, action('assistant-open'));
    await B.fill(page, '#assistant-chat-input', '今天读书加3分');
    await click(page, '#assistant-chat-send');
    await page.waitForSelector(chatApply, {visible:true});
    assert.match(await page.$eval('.assistant-draft-card', node => node.textContent), /学习/);
    await click(page, chatApply);
    await page.waitForSelector(editCategory + ', ' + reviewCategory, {visible:true});
    const select = await Q.visible(page, reviewCategory) ? reviewCategory : editCategory;
    assert.equal(await page.$eval(select, node => node.value), 'study');
    await page.select(select, 'habits');
    if (select === editCategory) await click(page, Q.save);
    assert.equal((await stored()).points.length, 0);
    await confirm();
    await page.waitForFunction(() => document.querySelector('#family-assistant-panel')?.textContent.includes('已办理'));
    const state = await stored();
    assert.deepEqual(state.points.map(row => [row.categoryId,row.points]), [['habits',3]]);
    assert.match(await page.$eval('.assistant-draft-card', node => node.textContent), /生活习惯/);
    await B.fill(page, '#assistant-chat-input', '最近7天生活习惯类积分比前7天怎么样？');
    await click(page, '#assistant-chat-send');
    await page.waitForFunction(() => document.querySelectorAll('.assistant-message:not(.assistant-message-user)').length === 2);
    const reply = await page.$$eval('.assistant-message:not(.assistant-message-user)', nodes => nodes.at(-1).textContent);
    assert.match(reply, /生活习惯/); assert.match(reply, /3\s*分/);
    assert.deepEqual((await stored()).points, state.points);
    await Q.shot(page, 'assistant-category-receipt-and-analysis');
  });
}
async function saveManualAward() {
  const before = (await stored()).points.length;
  await click(page, Q.save);
  await page.waitForFunction(size => window.FamilyDemo.getState().points.length === size + 1, {}, before);
}
async function template() {
  await Q.check('Saving a manual award as a template keeps the parent’s category choice', async () => {
    await click(page, action('add-points'));
    await B.fillForm(page, {name:'读书',points:3});
    await page.waitForFunction(selector => document.querySelector(selector)?.value === 'study', {}, editCategory);
    await page.select(editCategory, '');
    await click(page, '#editor-form [name="saveAsTemplate"]');
    await saveManualAward();
    const state = await stored(), row = state.points.at(-1);
    assert.equal(row.categoryId, '');
    assert.ok(state.pointItems.some(item => item.id === row.itemId && item.categoryId === ''));
    assert.equal(M.totals(state).earned, 3);
    await Q.home(page); await click(page, action('add-points')); await click(page, action('choose-point', row.itemId));
    await page.waitForSelector(editCategory, {visible:true});
    assert.equal(await page.$eval(editCategory, node => node.value), '');
    await click(page, '.sheet-header ' + action('form-close'));
    assert.deepEqual((await stored()).points, state.points);
  });
}

async function assistantReplacement() {
  await fixtureAction({id:'reading-template',type:'points.add',name:'阅读',points:3,saveAsTemplate:true,categoryId:'study'});
  await page.reload({waitUntil:'load'}); await Q.ready(page, family);
  async function applyInstruction(text, expectedDraft) {
    await click(page, '.sheet ' + action('assistant-open'));
    await B.fill(page, '#assistant-chat-input', text);
    await click(page, '#assistant-chat-send');
    await page.waitForFunction(expected => document.querySelector('.assistant-draft-pending')?.textContent.includes(expected), {}, expectedDraft);
    await click(page, chatApply);
    await page.waitForSelector(editCategory, {visible:true});
  }
  for (const [first,manual] of [['读书加3分',false],['按阅读模板加分',false],['按阅读模板加分',true]]) {
    await Q.check(manual ? 'Replacing a draft keeps the category the parent chose' : 'Replacing a reading draft with stargazing removes the reading suggestion', async () => {
      await click(page, action('add-points'));
      const before = (await stored()).points.length;
      await applyInstruction(first, '学习');
      assert.equal(await page.$eval(editCategory, node => node.value), 'study');
      if (manual) await page.select(editCategory, 'exercise');
      await applyInstruction('观星加2分', '观星');
      const editor = await page.$eval(editCategory, node => node.selectedOptions[0].textContent);
      await click(page, Q.save);
      const review = await page.$eval(reviewCategory, node => node.selectedOptions[0].textContent);
      await confirm();
      const rows = (await stored()).points, row = rows.at(-1);
      assert.ok(!row.itemId, 'new behavior must detach the template');
      assert.deepEqual({editor, review, name:row.name, points:row.points, category:row.categoryId, count:rows.length},
        {editor:manual ? '运动' : '未分类', review:manual ? '运动' : '未分类',
         name:'观星', points:2, category:manual ? 'exercise' : '', count:before + 1});
      await click(page, 'button[data-assistant-action="close"]');
    });
  }
}

async function liveCompound() {
  await fixtureAction({id:'fixture-reading',type:'points.add',name:'阅读',points:3,saveAsTemplate:true,categoryId:'study'});
  await page.reload({waitUntil:'load'}); await Q.ready(page,family);
  const before = await stored();
  const template = before.pointItems.find(item => item.name === '阅读');
  await Q.check('The live chat books exercise and then reads the committed balance', async () => {
    await click(page, action('assistant-open'));
    if (scenario === 'live-chinese') {
      for (const text of ['按阅读模板加一百二分，这次归为运动','按阅读模板加一两分，这次归为运动，然后查看余额']) {
        currentInstruction=text;
        const start=Q.report.providerStatus.length;
        await B.fill(page,'#assistant-chat-input',text);
        const [reply] = await Promise.all([
          page.waitForResponse(r => r.request().method()==='POST' && new URL(r.url()).pathname==='/api/assistant/chat/turn'),
          click(page,'#assistant-chat-send')
        ]);
        const body = await reply.json(), result = body.messages.at(-1).result;
        assert.equal(reply.status(),200);
        assert.ok(!body.draft);
        const rows=result.steps || [result];
        assert.ok(rows.every(step=>!step.action && step.kind!=='form'));
        const question=rows.map(step=>step.kind==='clarify'?step.question:
          step.scope==='conversation'?step.answer:'').join('');
        assert.match(question,/分/);
        assert.match(question,/[？?]|请.*(?:确认|核对|明确)/);
        (Q.report.amountQuestions??=[]).push(question);
        assert.equal(result.source,'model');
        assert.ok(Q.report.providerStatus.length>start && Q.report.providerStatus.slice(start).every(code=>code===200));
        assert.deepEqual((await stored()).points,before.points);
      }
      currentInstruction=compoundInstruction;
    }
    const start=Q.report.providerStatus.length;
    await B.fill(page, '#assistant-chat-input',compoundInstruction);
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/assistant/chat/turn'),
      click(page,'#assistant-chat-send')
    ]);
    assert.equal(response.status(),200);
    assert.ok(Q.report.providerStatus.length>start && Q.report.providerStatus.slice(start).every(code=>code===200));
    const {draft} = await response.json();
    assert.equal(draft.result.source,'model');
    const steps = draft.result.steps;
    assert.deepEqual([steps[0].action.payload.itemId,steps[0].action.payload.categoryId],[template.id,'exercise']);
    assert.deepEqual([steps[1].query.type,steps[1].deferred,steps[1].after],['balance',true,[0]]);
    await page.waitForSelector(chatApply,{visible:true});
    assert.match(await page.$eval('.assistant-message-current',node => node.textContent),/运动/);
    assert.deepEqual((await stored()).points,before.points);
    await click(page,chatApply);
    await page.waitForSelector(editCategory + ', ' + reviewCategory,{visible:true});
    if (await Q.visible(page,editCategory)) await click(page,Q.save);
    await confirm();
    await page.waitForFunction(() => document.querySelector('#family-assistant-panel')?.textContent.includes('现在可用'));
    const after = await stored(), row = after.points.at(-1);
    assert.deepEqual(after.pointItems,before.pointItems);
    assert.deepEqual([after.points.length,row.itemId,row.categoryId,row.points],[before.points.length+1,template.id,'exercise',livePoints]);
    const balance = M.totals(after).available;
    assert.ok((await page.$eval('#family-assistant-panel',node=>node.textContent)).includes('现在可用 '+balance+' 分'));
    Q.report.liveCompound = {source:draft.result.source,categoryId:row.categoryId,points:row.points,balance};
    await Q.shot(page,'live-compound-confirmed');
  });
}

async function legacyTemplate() {
  await fixtureAction({id:'legacy-reading', type:'points.add', name:'自主阅读', points:5, saveAsTemplate:true});
  const itemId = 'item-legacy-reading';
  const templateFrom = state => state.pointItems.find(item => item.id === itemId);
  assert.equal(Object.hasOwn(templateFrom(await stored()), 'categoryId'), false);
  await page.reload({waitUntil:'load'}); await Q.ready(page, family);
  for (const manual of [false, true]) {
    await Q.check(manual ? 'A parent can explicitly keep a reading template uncategorized' : 'A legacy reading template displays and retains automatic matching when edited', async () => {
      await Q.home(page); await click(page, action('add-points')); await click(page, action('point-list'));
      const edit = action('point-item-edit', itemId);
      const list = await page.$eval(edit, node => node.innerText);
      await click(page, edit);
      await B.fillForm(page, {points:7});
      if (manual) await page.select(editCategory, '');
      const editor = await page.$eval(editCategory, node => node.selectedOptions[0].textContent);
      const before = await stored(), marker = env.calls.length;
      await click(page, Q.save);
      await page.waitForFunction(() => window.FamilyDemo.getUI().form === 'point-list' && !window.FamilyDemo.getUI().pending);
      assert.ok(editor === (manual ? '未分类' : '按行为自动匹配'));
      const posts = env.calls.slice(marker).filter(call => call.method === 'POST');
      assert.deepEqual(posts.map(call => [call.path, call.action?.type, call.action?.hasGrant]),
        [['/api/action','pointItem.save',false]], 'the parent device saves template edits cleanly without extra prompts');
      const saved = templateFrom(await stored());
      await Q.home(page); await click(page, action('add-points')); await click(page, action('choose-point', itemId));
      const review = await page.$eval(editCategory, node => node.selectedOptions[0].textContent);
      await saveManualAward();
      const row = (await stored()).points.at(-1);
      assert.deepEqual({editor, template:saved.categoryId, review, recorded:row.categoryId, points:row.points, itemId:row.itemId},
        {editor:manual ? '未分类' : '按行为自动匹配', template:manual ? '' : undefined, review:manual ? '未分类' : '学习',
         recorded:manual ? '' : 'study', points:7, itemId});
      if (!manual) assert.match(list, /按行为自动匹配/);
    });
  }
}

async function matching() {
  await Q.check('An automatic choice can learn a matching category created after the first award', async () => {
    await click(page, action('add-points'));
    await B.fillForm(page, {name:'观星',points:3});
    await saveManualAward();
    const before = await stored();
    assert.equal(before.points.length, 1);
    assert.equal(Object.hasOwn(before.points[0], 'categoryId'), false);
    await Q.home(page); await click(page, action('home-week')); await click(page, action('point-categories'));
    await click(page, action('point-category-new')); await B.fillForm(page, {name:'观星'});
    await click(page, Q.save); await confirm();
    const star = M.pointCategories(await stored()).find(row => row.name === '观星');
    await Q.home(page); await click(page, action('add-points'));
    await B.fillForm(page, {name:'观星',points:3});
    await page.waitForFunction((s,id) => document.querySelector(s)?.value === id, {}, editCategory, star.id);
    assert.deepEqual((await stored()).points, before.points);
  });
  await Q.check('A family can tell identical template names apart before choosing one', async () => {
    for (const id of ['study','exercise']) {
      await fixtureAction({id:'duplicate-'+id,type:'points.add',name:'五分钟挑战',points:3,categoryId:id,saveAsTemplate:true});
    }
    await page.reload({waitUntil:'load'}); await Q.ready(page, family); await Q.home(page);
    async function checkChoices(selector) {
      const choices = await page.$$eval(selector, nodes => nodes.filter(node => node.innerText.includes('五分钟挑战'))
        .map(node => ({text:node.innerText,accessible:node.getAttribute('aria-label') || node.innerText})));
      assert.equal(choices.length, 2);
      for (const label of ['学习','运动']) assert.ok(choices.some(row => row.text.includes(label) && row.accessible.includes(label)), label);
    }
    assert.equal(await page.$('.points-home [data-action="choose-point"]'), null);
    await click(page, action('add-points')); await checkChoices('#editor-form [data-action="book-preset"]');
  });
}

async function requestReview() {
  await Q.check('Submitting a point request review preserves a category selected via input event without change', async () => {
    await fixtureAction({ id: 'req-input-only', type: 'points.request', name: '帮忙拿快递', points: 5, reason: '下楼取了两个快递' });
    await page.reload({ waitUntil: 'load' }); await Q.ready(page, family); await B.homeView(page, 'points'); await Q.home(page);
    await click(page, '.points-pending-banner[data-action="home-inbox"]');
    await page.waitForSelector('.sheet[data-form-kind="homeInbox"]', { visible: true });
    await click(page, action('point-request-review', 'preq-req-input-only'));
    await page.waitForSelector('.sheet[data-form-kind="reviewPointRequest"]', { visible: true });
    const optionPreserved = await page.$eval(editCategory, sel => {
      const opt = sel.querySelector('option[value="study"]');
      window.__studyOption = opt;
      sel.value = 'study';
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      return sel.querySelector('option[value="study"]') === window.__studyOption && sel.value === 'study';
    });
    assert.equal(optionPreserved, true);
    await click(page, Q.save);
    await page.waitForFunction(() => {
      const u = window.FamilyDemo.getUI();
      return !u.pending && !u.auth && u.form !== 'reviewPointRequest';
    });
    const after = await stored();
    const req = after.pointRequests.find(r => r.id === 'preq-req-input-only');
    assert.equal(req.status, 'approved');
    const record = after.points.find(p => p.id === req.pointId);
    assert.equal(record.categoryId, 'study');
  });
  await Q.check('Selecting a category via change event updates options in place without tearing down WebKit DOM nodes', async () => {
    await fixtureAction({ id: 'req-change-in-place', type: 'points.request', name: '整理积木', points: 3 });
    await page.reload({ waitUntil: 'load' }); await Q.ready(page, family); await B.homeView(page, 'points'); await Q.home(page);
    await click(page, '.points-pending-banner[data-action="home-inbox"]');
    await page.waitForSelector('.sheet[data-form-kind="homeInbox"]', { visible: true });
    await click(page, action('point-request-review', 'preq-req-change-in-place'));
    await page.waitForSelector('.sheet[data-form-kind="reviewPointRequest"]', { visible: true });
    await page.$eval(editCategory, sel => { window.__habitsOption = sel.querySelector('option[value="habits"]'); });
    await page.select(editCategory, 'habits');
    const stateAfterChange = await page.$eval(editCategory, sel => ({
      sameNode: sel.querySelector('option[value="habits"]') === window.__habitsOption,
      value: sel.value,
      note: document.getElementById('point-category-origin')?.textContent
    }));
    assert.deepEqual(stateAfterChange, { sameNode: true, value: 'habits', note: '手动选择' });
    await click(page, Q.save);
    await page.waitForFunction(() => {
      const u = window.FamilyDemo.getUI();
      return !u.pending && !u.auth && u.form !== 'reviewPointRequest';
    });
    const after = await stored();
    const req = after.pointRequests.find(r => r.id === 'preq-req-change-in-place');
    assert.equal(req.status, 'approved');
    const record = after.points.find(p => p.id === req.pointId);
    assert.equal(record.categoryId, 'habits');
  });
  await Q.check('Opening a point request with a saved category preserves it and supports creating a new category cleanly', async () => {
    await fixtureAction({ id: 'req-saved-cat', type: 'points.request', name: '跳绳打卡', points: 4, categoryId: 'exercise' });
    await page.reload({ waitUntil: 'load' }); await Q.ready(page, family); await B.homeView(page, 'points'); await Q.home(page);
    await click(page, '.points-pending-banner[data-action="home-inbox"]');
    await page.waitForSelector('.sheet[data-form-kind="homeInbox"]', { visible: true });
    await click(page, action('point-request-review', 'preq-req-saved-cat'));
    await page.waitForSelector('.sheet[data-form-kind="reviewPointRequest"]', { visible: true });
    const initialLayout = await page.evaluate(sel => ({
      value: document.querySelector(sel).value,
      pairCount: document.querySelectorAll('.field-pair > .field').length,
      newInsidePair: !!document.querySelector('.field-pair .point-category-new')
    }), editCategory);
    assert.deepEqual(initialLayout, { value: 'exercise', pairCount: 2, newInsidePair: false });
    await page.select(editCategory, '@new');
    await page.waitForSelector('.point-category-new input:not([disabled])', { visible: true });
    await B.fillForm(page, { newCategoryName: '体能训练' });
    await click(page, Q.save);
    await page.waitForFunction(() => {
      const u = window.FamilyDemo.getUI();
      return !u.pending && !u.auth && u.form !== 'reviewPointRequest';
    });
    const after = await stored();
    const created = M.pointCategories(after).find(c => c.name === '体能训练');
    assert.ok(created);
    const req = after.pointRequests.find(r => r.id === 'preq-req-saved-cat');
    assert.equal(req.status, 'approved');
    const record = after.points.find(p => p.id === req.pointId);
    assert.equal(record.categoryId, created.id);
  });
}

Q.execute(async () => {
  const cases = {history, assistant, template, matching, 'request-review':requestReview, 'live-compound':liveCompound, 'live-amount':liveCompound, 'live-guarded':liveCompound, 'live-chinese':liveCompound, 'assistant-replace':assistantReplacement, 'template-edit':legacyTemplate};
  assert.ok(Object.hasOwn(cases, scenario));
  await setup();
  await cases[scenario]();
  assert.deepEqual(Q.report.pageErrors, []);
});
