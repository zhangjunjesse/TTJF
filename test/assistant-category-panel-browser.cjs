'use strict';
const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const {createAssistantService} = require('./assistant-fixture.cjs');
const {B, M, click, action} = Q;
const scenario = process.argv[2] || 'existing';
const chat = name => '[data-assistant-action="' + name + '"]';
const current = '.assistant-draft-pending';
const review = '#parent-form select[name="categoryId"]';
let env, page, family;

async function stored() {
  return (await env.database.query('SELECT state FROM saas_families WHERE id=$1', [family])).rows[0].state;
}
async function openChat() {
  await click(page, action('assistant-open'));
  await page.waitForFunction(() => FamilyAssistantPanel.getState().loaded);
}
async function reload() {
  await page.reload({waitUntil:'load'}); await Q.ready(page, family);
}
async function send(instruction) {
  await B.fill(page, '#assistant-chat-input', instruction);
  await click(page, '#assistant-chat-send');
  await page.waitForSelector(current, {visible:true});
}
async function direct(label) {
  const selector = current + ' ' + chat('confirm');
  assert.equal(await page.$eval(selector, el => el.textContent), label);
  await click(page, selector);
}
async function receipt(expected) {
  await page.waitForFunction(text => {
    const last = document.querySelectorAll('.assistant-draft-card');
    return last[last.length - 1]?.textContent.includes('已办理') && last[last.length - 1].textContent.includes(text);
  }, {}, expected);
}
function writesSince(marker, path = '/api/action') {
  return env.calls.slice(marker).filter(call => call.path === path).length;
}
async function setup() {
  const meal = {name:'吃饭很快',points:5,categoryId:'habits'};
  const [name,args] = ({
    standalone:['draft_point_category',{name:'音乐练习'}],
    custom:['draft_award',{name:'读书',points:3,categoryId:'study'}],
    unmatched:['draft_award',{name:'观星',points:5,categoryId:''}]
  })[scenario] || ['draft_award',meal];
  const assistant = createAssistantService({apiKey:'test-only',chatEnabled:true,fetch:async () =>
    Response.json({choices:[{message:{tool_calls:[{id:'category',type:'function',function:{name,arguments:JSON.stringify(args)}}]}}]})});
  // Replay saved cards that the current model contract no longer creates.
  const old = [
    {name:'吃饭很快',points:5}, {name:'吃饭很快',points:5,categoryId:''}, {name:'弹钢琴',points:5}
  ];
  if (scenario === 'legacy') assistant.chat = async () => {
    const payload=old.shift();
    return {kind:'action',title:'确认本次加分',summary:payload.name+' · +5 分 · 未分类',action:{type:'points.add',payload}};
  };
  if (scenario === 'new-pin') assistant.chat = async () => ({kind:'action',title:'确认本次加分',
    summary:'吃饭很快 · +5 分 · 建议新建「饮食记录」',suggestedCategoryName:'饮食记录',
    action:{type:'points.add',payload:{name:'吃饭很快',points:5,categoryId:''}}});
  if (scenario === 'archived') assistant.chat = async () => ({kind:'action', title:'确认本次加分', summary:'吃饭很快 · +5 分 · 生活习惯',
    action:{type:'points.add',payload:{name:'吃饭很快',points:5,categoryId:'habits'}}});
  Q.phase('assistant-category-' + scenario);
  Q.report.command = 'node test/assistant-category-panel-browser.cjs ' + scenario;
  env = await Q.initialize({assistantService:assistant});
  env.clock(Date.parse('2026-11-30T05:20:00Z'));
  page = await env.newPage({width:390,height:844,controlledClock:true});
  Q.active(page); page.setDefaultTimeout(6500);
  await Q.registerAndVerify(page, 'assistant-cat-' + Q.RUN + '@example.test');
  family = await Q.createFamily(page, '分类测试家庭', '小苗');
  const initial = await env.api(page, '/api/state');
  const setup = await env.api(page, '/api/action', 'POST', {revision:initial.body.revision,
    action:{id:'category-test-pin',type:'parent.setup',method:'pin',pin:Q.PIN,confirmPin:Q.PIN}});
  assert.equal(setup.status, 200);
  if (scenario !== 'new-pin') {
    const enabled = await env.api(page, '/api/parent/device', 'POST', {enabled:true,scopeVersion:2,credential:Q.PIN});
    assert.equal(enabled.status, 200);
  }
  if (scenario === 'archived') {
    const hidden = await env.api(page, '/api/action', 'POST', {revision:setup.body.revision,
      action:{id:'archive-old-category',type:'pointCategory.save',category:{id:'habits',archived:true}}});
    assert.equal(hidden.status, 200);
  }
  await reload(); await B.homeView(page, 'points'); await openChat();
}
async function existing() {
  const before = await stored(), marker = env.calls.length;
  await send('吃饭很快加5分');
  const card = await page.$eval(current, el => el.textContent);
  assert.match(card, /生活习惯/); assert.doesNotMatch(card, /未分类/);
  assert.deepEqual(await stored(), before);
  await Q.shot(page, 'suggested-meal-category');
  await direct('记入「生活习惯」并加 5 分'); await receipt('生活习惯');
  const state = await stored();
  assert.deepEqual(state.points.map(p => [p.name,p.points,p.categoryId]), [['吃饭很快',5,'habits']]);
  assert.deepEqual(M.pointCategories(state), M.pointCategories(before));
  assert.equal(writesSince(marker), 1); assert.equal(writesSince(marker, '/api/parent/challenge'), 0);
}
async function override() {
  const marker = env.calls.length;
  await send('吃饭很快加5分'); await click(page, current + ' ' + chat('category'));
  await page.waitForSelector(review, {visible:true});
  assert.equal(await page.$eval(review, el => el.value), 'habits');
  await page.select(review, 'exercise');
  assert.equal(await page.$eval(action('points-confirm'), el => el.textContent), '记入「运动」并加 5 分');
  assert.equal((await stored()).points.length, 0);
  await click(page, action('points-confirm')); await receipt('运动');
  assert.deepEqual((await stored()).points.map(p => p.categoryId), ['exercise']);
  assert.equal(writesSince(marker), 1);
}
async function newPin() {
  const before = await stored(), marker = env.calls.length;
  await send('吃饭很快加5分，归到饮食记录');
  await click(page, current + ' ' + chat('category')); await page.waitForSelector(review, {visible:true});
  assert.equal(await page.$eval(review, el => el.value), '@choose');
  assert.equal(await page.$eval(action('points-confirm'), el => el.disabled), true);
  await click(page, action('use-suggested-category'));
  const name = '#parent-form [name="newCategoryName"]';
  assert.equal(await page.$eval(name, el => el.value), '饮食记录');
  await B.fill(page, name, '餐桌礼仪');
  assert.equal(await page.$eval(action('points-confirm'), el => el.textContent), '新建「餐桌礼仪」并加 5 分');
  assert.deepEqual(await stored(), before);
  await click(page, action('parent-cancel')); await click(page, '.sheet-header ' + action('form-close'));
  await reload(); await openChat();
  await page.waitForSelector(current, {visible:true});
  assert.doesNotMatch(await page.$eval(current, el => el.textContent), /餐桌礼仪/);
  assert.deepEqual(await stored(), before); assert.equal(writesSince(marker), 0);
  await direct('新建「饮食记录」并加 5 分');
  await page.waitForSelector('#parent-form [name="answer"]', {visible:true});
  assert.match(await page.$eval('.authorization-summary', el => el.textContent), /饮食记录/);
  assert.deepEqual(await stored(), before);
  assert.equal(writesSince(marker), 0); assert.equal(writesSince(marker, '/api/parent/challenge'), 1);
  await Q.shot(page, 'new-category-at-parent-authorization');
  await B.fill(page, '#parent-form [name="answer"]', Q.PIN); await click(page, Q.parentSubmit);
  await receipt('饮食记录');
  const state = await stored(), added = M.pointCategories(state).find(row => row.name === '饮食记录');
  assert.ok(added); assert.deepEqual(state.points.map(p => [p.categoryId,p.points]), [[added.id,5]]);
  assert.equal(M.pointCategories(state).length, M.pointCategories(before).length + 1);
  assert.equal(writesSince(marker), 1);
}
async function custom() {
  const before = await stored(), marker = env.calls.length;
  await send('读书加3分'); await click(page, current + ' ' + chat('category'));
  await page.waitForSelector(review); await page.select(review, '@new');
  assert.equal(await page.$eval(action('points-confirm'), el => el.disabled), true);
  await B.fill(page, '#parent-form [name="newCategoryName"]', '亲子共读');
  assert.equal(await page.$eval(action('points-confirm'), el => el.textContent), '新建「亲子共读」并加 3 分');
  assert.deepEqual(await stored(), before);
  await Q.shot(page, 'custom-category-before-booking');
  await click(page, action('points-confirm')); await receipt('亲子共读');
  const state = await stored(), added = M.pointCategories(state).find(row => row.name === '亲子共读');
  assert.ok(added); assert.deepEqual(state.points.map(p => [p.categoryId,p.points]), [[added.id,3]]);
  assert.equal(writesSince(marker), 1);
}
async function standalone() {
  const before = await stored(), marker = env.calls.length;
  await send('新建积分分类音乐练习');
  assert.deepEqual(await stored(), before);
  await direct('确认新建「音乐练习」'); await receipt('音乐练习');
  const state = await stored();
  assert.deepEqual(state.points, before.points);
  assert.equal(M.pointCategories(state).filter(row => row.name === '音乐练习').length, 1);
  assert.equal(writesSince(marker), 1);
}
async function unmatched() {
  const marker = env.calls.length;
  await send('观星加5分');
  assert.ok(await page.$(current + ' ' + chat('category')));
  assert.equal((await stored()).points.length, 0);
  await direct('按未分类加 5 分'); await receipt('未分类');
  assert.deepEqual((await stored()).points.map(row => [row.name,row.categoryId]), [['观星','']]);
  assert.equal(writesSince(marker), 1);
}
async function archived() {
  await send('吃饭很快加5分');
  assert.match(await page.$eval(current, el => el.textContent), /已归档/);
  assert.equal(await page.$(current + ' ' + chat('confirm')), null);
  await click(page, current + ' ' + chat('category'));
  await page.waitForSelector(review);
  assert.equal(await page.$eval(review, el => el.value), '@choose');
  assert.equal(await page.$(review + ' option[value="habits"]'), null);
  assert.equal(await page.$eval(action('points-confirm'), el => el.disabled), true);
  assert.equal((await stored()).points.length, 0);
  await page.select(review, 'study'); await click(page, action('points-confirm')); await receipt('学习');
  assert.deepEqual((await stored()).points.map(row => row.categoryId), ['study']);
}
async function legacy() {
  await send('吃饭很快加5分'); await reload(); await openChat();
  await page.waitForSelector(current, {visible:true});
  assert.match(await page.$eval(current, el => el.textContent), /未分类/);
  assert.doesNotMatch(await page.$eval(current, el => el.textContent), /生活习惯/);
  assert.equal((await stored()).points.length, 0);
  await direct('按未分类加 5 分'); await receipt('未分类');
  await send('吃饭很快加5分，保持未分类'); await reload(); await openChat();
  await page.waitForSelector(current, {visible:true});
  assert.doesNotMatch(await page.$eval(current, el => el.textContent), /生活习惯/);
  await direct('按未分类加 5 分'); await receipt('未分类');
  await reload(); await openChat();
  const cards = await page.$$eval('.assistant-draft-card', nodes => nodes.map(node => node.textContent));
  assert.match(cards[0], /未分类/); assert.match(cards[1], /未分类/);
  assert.deepEqual((await stored()).points.map(p => p.categoryId ?? ''), ['','']);
  await send('弹钢琴加5分'); await reload(); await openChat();
  await page.waitForSelector(current, {visible:true});
  assert.match(await page.$eval(current, el => el.textContent), /未分类/);
  assert.doesNotMatch(await page.$eval(current, el => el.textContent), /建议新建「音乐」/);
  assert.equal((await stored()).points.length, 2);
  assert.ok(!M.pointCategories(await stored()).some(row => row.name === '音乐'));
}
Q.execute(async () => {
  const cases = {existing, override, custom, 'new-pin':newPin, standalone, unmatched, archived, legacy};
  assert.ok(Object.hasOwn(cases, scenario));
  await setup();
  await Q.check(scenario + ' assistant category flow matches the SQLite ledger and receipt', cases[scenario]);
  assert.deepEqual(Q.report.pageErrors, []);
});
