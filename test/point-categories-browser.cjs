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
  env = await Q.initialize({assistantService:createAssistantService({apiKey:''})});
  const earlier = Date.parse('2026-11-20T03:00:00Z');
  env.clock(scenario === 'history' ? earlier : now);
  page = await env.newPage({width:390, height:844, controlledClock:true});
  Q.active(page);
  const email = 'categories-' + scenario + '-' + Q.RUN + '@example.test';
  await Q.registerAndVerify(page, email);
  family = await Q.createFamily(page, '分类测试家庭', '小禾');
  await fixtureAction({id:'setup-pin', type:'parent.setup', method:'pin', pin:Q.PIN, confirmPin:Q.PIN});
  const trust = await env.api(page, '/api/parent/device', 'POST', {enabled:true, credential:Q.PIN});
  assert.equal(trust.status, 200);
  if (scenario === 'history') {
    await fixtureAction({id:'prior', type:'points.add', name:'听写', points:2, categoryId:'study'});
    await Q.logout(page);
    env.clock(now);
    await Q.login(page, email, Q.PASSWORD, family);
    const enabled = await env.api(page, '/api/parent/device', 'POST', {enabled:true, credential:Q.PIN});
    assert.equal(enabled.status, 200);
    await fixtureAction({id:'legacy', type:'points.add', name:'读了一篇短文', points:5});
  }
  await page.reload({waitUntil:'load'}); await Q.ready(page, family);
  await B.homeView(page, 'points'); await Q.home(page);
}
async function confirm() {
  await page.waitForSelector('#parent-form', {visible:true});
  assert.equal(await page.$('#parent-form [name="answer"]'), null);
  await click(page, Q.parentSubmit);
  await page.waitForFunction(() => { const ui=window.FamilyDemo.getUI(); return !ui.auth && !ui.pending; });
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
    assert.match(report.text, /学习近 7 天获得 5 分，记录了 1 次。比前 7 天多 3 分/);
    assert.equal(report.wide, false);
    await Q.shot(page, 'weekly-category-comparison');
  });
  await Q.check('Category names and archived records survive maintenance', async () => {
    await click(page, action('point-categories'));
    await click(page, action('point-category-new'));
    await B.fillForm(page, {name:'音乐练习'});
    await click(page, Q.save); await confirm();
    const music = M.pointCategories(await stored()).find(row => row.name === '音乐练习');
    assert.ok(music);
    await click(page, action('point-category-edit', 'study'));
    await B.fillForm(page, {name:'自主学习'});
    await page.select('#editor-form [name="archived"]', 'true');
    await click(page, Q.save); await confirm();
    const state = await stored();
    assert.ok(M.pointCategories(state).some(row => row.id==='study' && row.archived && row.name==='自主学习'));
    assert.equal(state.points.at(-1).categoryId, 'study');
    await Q.home(page); await click(page, action('home-week'));
    assert.match(await page.$eval('.points-category-table', node => node.textContent), /自主学习/);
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
async function template() {
  await Q.check('Saving a manual award as a template keeps the parent’s category choice', async () => {
    await click(page, action('add-points')); await click(page, action('points-new'));
    await B.fillForm(page, {name:'读书',points:3});
    await page.waitForFunction(selector => document.querySelector(selector)?.value === 'study', {}, editCategory);
    await page.select(editCategory, '');
    await click(page, '#editor-form [name="saveAsTemplate"]');
    await click(page, Q.save); await confirm();
    const state = await stored(), row = state.points.at(-1);
    assert.equal(row.categoryId, '');
    assert.ok(state.pointItems.some(item => item.id === row.itemId && item.categoryId === ''));
    assert.equal(M.totals(state).earned, 3);
    await Q.home(page); await click(page, action('choose-point', row.itemId));
    await page.waitForSelector(reviewCategory, {visible:true});
    assert.equal(await page.$eval(reviewCategory, node => node.value), '');
    await click(page, action('parent-cancel'));
    assert.deepEqual((await stored()).points, state.points);
  });
}

async function matching() {
  await Q.check('An automatic choice can learn a matching category created after the first award', async () => {
    await click(page, action('add-points')); await click(page, action('points-new'));
    await B.fillForm(page, {name:'观星',points:3});
    await click(page, Q.save); await confirm();
    const before = await stored();
    assert.equal(before.points.length, 1);
    assert.equal(Object.hasOwn(before.points[0], 'categoryId'), false);
    await Q.home(page); await click(page, action('home-week')); await click(page, action('point-categories'));
    await click(page, action('point-category-new')); await B.fillForm(page, {name:'观星'});
    await click(page, Q.save); await confirm();
    const star = M.pointCategories(await stored()).find(row => row.name === '观星');
    await Q.home(page); await click(page, action('add-points')); await click(page, action('points-new'));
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
    await checkChoices('.points-home-behavior');
    await click(page, action('add-points')); await checkChoices('.picker-behavior');
  });
}

Q.execute(async () => {
  assert.ok(['history','assistant','template','matching'].includes(scenario));
  await setup();
  await ({history,assistant,template,matching})[scenario]();
  assert.deepEqual(Q.report.pageErrors, []);
});
