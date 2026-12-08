'use strict';

const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const { B, M, action, click } = Q;
const scenario = process.env.HOME_AWARD_CASE || 'presets';
const editor = '#editor-form';
const field = name => editor + ' [name="' + name + '"]';
const choice = id => '#award-options ' + action('choose-point', id);
let env, page, family;

async function stored() {
  return (await env.database.query('SELECT state FROM saas_families WHERE id=$1', [family])).rows[0].state;
}

async function saveFixture(command) {
  const state = (await env.api(page, '/api/state')).body;
  const result = await env.api(page, '/api/action', 'POST', {revision:state.revision, action:command});
  assert.equal(result.status, 200, JSON.stringify(result.body));
}

async function trust(enabled) {
  const result = await env.api(page, '/api/parent/device', 'POST', enabled ? {enabled, scopeVersion:2, credential:Q.PIN} : {enabled});
  assert.equal(result.status, 200, JSON.stringify(result.body));
}

async function setup() {
  Q.phase('home-award-' + scenario);
  Q.report.command = 'HOME_AWARD_CASE=' + scenario + ' node test/home-award-browser.cjs';
  env = await Q.initialize();
  env.clock(Date.parse('2026-11-29T05:15:00Z'));
  page = await env.newPage({width:390, height:844, controlledClock:true});
  Q.active(page);
  page.setDefaultTimeout(6500);
  await Q.registerAndVerify(page, 'home-award-' + scenario + '-' + Q.RUN + '@example.test');
  family = await Q.createFamily(page, '加分测试家庭', '小禾');
  if (scenario !== 'setup') {
    await saveFixture({id:'configure-pin', type:'parent.setup', method:'pin', pin:Q.PIN, confirmPin:Q.PIN});
    if (scenario !== 'pin') await trust(true);
  }
  if (scenario === 'presets' || scenario === 'search-return') {
    for (let i = 0; i < 6; i++) {
      await saveFixture({id:'preset-' + i, type:'points.add', name:'练习' + i, points:2, saveAsTemplate:true});
    }
    await saveFixture({id:'old-reading', type:'points.add', name:'自主阅读', points:5, reason:'自己读完一章', saveAsTemplate:true});
  }
  if (scenario === 'presets') {
    await saveFixture({id:'creative', type:'pointCategory.save', category:{name:'创作'}});
    for (const categoryId of ['study', 'exercise']) {
      await saveFixture({id:'same-' + categoryId, type:'points.add', name:'五分钟挑战', points:3, categoryId, saveAsTemplate:true});
    }
  }
  if (scenario === 'two-taps' || scenario === 'two-taps-pin') {
    await saveFixture({id:'seed-quick', type:'points.add', name:'一起阅读', points:3, categoryId:'study', saveAsTemplate:true});
    if (scenario === 'two-taps-pin') await trust(false);
  }
  await page.reload({waitUntil:'load'}); await Q.ready(page, family);
  await B.homeView(page, 'points'); await Q.home(page);
  if (!['pin','setup','two-taps-pin'].includes(scenario)) {
    await page.waitForFunction(() => window.FamilyDemo.getUI().parentDeviceEnabled === true);
  }
}

async function openAward() {
  await click(page, action('add-points'));
  await page.waitForSelector('#award-options, #editor-form [name="name"]', {visible:true});
  assert.equal((await Q.ui(page)).form, 'points');
  assert.equal(await page.$('#parent-form'), null);
}

async function openCustomAward() {
  await openAward();
  if (await page.$('#award-options')) {
    await click(page, action('points-new'));
    await page.waitForSelector(field('name'), {visible:true});
  }
}

async function booked() {
  await page.waitForFunction(() => {
    const ui = window.FamilyDemo.getUI();
    return !ui.auth && !ui.form && !ui.pending;
  });
}

async function enterPin() {
  await page.waitForSelector('#parent-form [name="answer"]', {visible:true});
  await B.fill(page, '#parent-form [name="answer"]', Q.PIN);
  await click(page, Q.parentSubmit);
  await booked();
}

async function empty() {
  const before = await stored();
  await openAward();
  assert.equal(await page.$('#award-options'), null);
  await click(page, action('point-list'));
  assert.equal((await Q.ui(page)).form, 'point-list');
  await click(page, '.sheet-nav-start ' + action('form-close'));
  await click(page, Q.save);
  assert.equal(await page.$eval(field('name'), node => node.getAttribute('aria-invalid')), 'true');
  assert.deepEqual(await stored(), before);
  await B.fillForm(page, {name:'搭好积木桥', points:7, reason:''});
  await click(page, field('saveAsTemplate'));
  await Q.shot(page, 'home-award-empty-custom');
  const marker = env.calls.length;
  await click(page, Q.save, {clickCount:2}); await booked();
  const after = await stored(), row = after.points.at(-1);
  assert.deepEqual([row.name, row.points, row.reason], ['搭好积木桥', 7, '']);
  assert.equal(after.points.length, before.points.length + 1);
  assert.ok(after.pointItems.some(item => item.id === row.itemId && item.name === row.name));
  const paths = env.calls.slice(marker).map(call => call.path);
  assert.equal(paths.filter(path => path === '/api/action').length, 1);
  assert.ok(!paths.includes('/api/parent/challenge'));
}

async function presets() {
  const before = await stored();
  const old = before.pointItems.find(item => item.id === 'item-old-reading');
  assert.equal(Object.hasOwn(old, 'categoryId'), false);
  await openAward();
  assert.equal(await page.$(field('name')), null);
  const visibleChoices = await page.$$eval('#award-options [data-action="book-preset"]', nodes => nodes.map(node => node.dataset.id));
  assert.deepEqual(visibleChoices.toSorted(), before.pointItems.filter(item => item.enabled).map(item => item.id).toSorted());
  for (const [id, category] of [['study','学习'],['exercise','运动']]) {
    const button = action('book-preset', 'item-same-' + id);
    assert.match(await page.$eval(button, node => node.innerText), new RegExp(category));
    assert.match(await page.$eval(button, node => node.getAttribute('aria-label')), new RegExp(category));
  }
  await B.fill(page, '#award-preset-search', '不存在的匹配');
  assert.match(await page.$eval('#award-options', node => node.textContent), /没有找到/);
  await B.fill(page, '#award-preset-search', '读完一章');
  await click(page, choice(old.id));
  assert.equal(await page.$('#award-options'), null);
  assert.equal(await page.$eval(field('points'), node => node.value), '5');
  assert.equal(await page.$eval(field('categoryId'), node => node.value), 'study');
  assert.equal(await page.$eval(field('reason'), node => node.value), old.reason);
  await B.fillForm(page, {points:9, reason:'给妹妹讲了结尾', recordTime:'12:08'});
  await page.select(field('categoryId'), 'category-creative');
  await click(page, action('award-pick-back'));
  await page.waitForSelector('#award-options', {visible:true});
  await click(page, action('points-new'));
  assert.equal((await Q.ui(page)).pointsMode, 'custom');
  await click(page, action('award-pick-back'));
  await page.waitForSelector('#award-options', {visible:true});
  await click(page, choice(old.id));
  assert.equal(await page.$eval(field('points'), node => node.value), '9');
  assert.equal(await page.$eval(field('recordTime'), node => node.value), '12:08');
  assert.equal(await page.$eval(field('categoryId'), node => node.value), 'category-creative');
  assert.deepEqual(await stored(), before);
  await Q.shot(page, 'home-award-selected');
  await click(page, Q.save); await booked();
  const after = await stored(), row = after.points.at(-1);
  assert.equal(after.points.length, before.points.length + 1);
  assert.deepEqual([row.itemId, row.name, row.points, row.reason, row.categoryId], [old.id, old.name, 9, '给妹妹讲了结尾', 'category-creative']);
  assert.deepEqual(after.pointItems, before.pointItems);
}

async function searchReturn() {
  await openAward();
  const options = () => page.$$eval('#award-options .award-option', nodes => nodes.map(node => node.dataset.id).sort());
  const before = await options();
  assert.equal(before.length, 7);
  await B.fill(page, '#award-preset-search', '阅读');
  assert.deepEqual(await options(), ['item-old-reading']);
  await click(page, action('point-list'));
  await click(page, action('point-item-edit', 'item-old-reading'));
  await page.select(field('enabled'), 'false');
  await click(page, Q.save);
  await click(page, Q.parentSubmit);
  await page.waitForSelector(action('point-item-edit', 'item-old-reading'), {visible:true});
  await click(page, '.sheet-nav-start ' + action('form-close'));
  await page.waitForSelector('#award-options', {visible:true});
  assert.equal(await page.$('#award-preset-search'), null);
  assert.deepEqual(await options(), before.filter(id => id !== 'item-old-reading'));
}

async function twoTaps() {
  const before = await stored(), marker = env.calls.length;
  const selector = action('book-preset', 'item-seed-quick');
  await page.evaluate(() => {
    window.awardTaps = [];
    document.addEventListener('click', event => {
      const target = event.target.closest('[data-action]');
      if (target && event.isTrusted) window.awardTaps.push(target.dataset.action);
    }, true);
  });
  await openAward();
  assert.match(await page.$eval(selector, n => n.innerText), /一起阅读[\s\S]*加 3 分/);
  await click(page, selector);
  assert.deepEqual(await page.evaluate(() => window.awardTaps), ['add-points','book-preset']);
  if (scenario === 'two-taps-pin') {
    await page.waitForSelector('#parent-form [name="answer"]', {visible:true});
    assert.deepEqual(await stored(), before);
    await enterPin();
  } else await booked();
  const after = await stored(), saved = after.points.at(-1);
  assert.deepEqual([saved.name, saved.points, saved.categoryId, saved.itemId], ['一起阅读',3,'study','item-seed-quick']);
  assert.equal(after.points.length, before.points.length + 1);
  assert.equal(env.calls.slice(marker).filter(call => call.path === '/api/action').length, 1);
  if (scenario !== 'two-taps-pin') assert.ok(!env.calls.slice(marker).some(call => call.path === '/api/parent/challenge'));
}

async function pin() {
  const before = await stored();
  await openCustomAward();
  await B.fillForm(page, {name:'照顾小猫', points:4, reason:'换了新水'});
  await click(page, Q.save, {clickCount:2});
  await page.waitForSelector('#parent-form [name="answer"]', {visible:true});
  assert.deepEqual(await stored(), before);
  assert.match(await page.$eval('.authorization-summary', node => node.innerText), /照顾小猫/);
  await click(page, '.sheet-footer ' + action('parent-cancel'));
  assert.equal(await page.$eval(field('reason'), node => node.value), '换了新水');
  await B.fillForm(page, {points:6});
  await click(page, Q.save);
  await Q.shot(page, 'home-award-pin');
  await enterPin();
  const after = await stored();
  assert.equal(after.points.length, before.points.length + 1);
  assert.equal(M.totals(after).earned - M.totals(before).earned, 6);
}

async function firstPin() {
  const before = await stored();
  await openCustomAward(); await B.fillForm(page, {name:'浇花', points:2});
  await click(page, Q.save);
  await page.waitForSelector('#parent-form [name="setupPin"]', {visible:true});
  assert.deepEqual(await stored(), before);
  await B.fill(page, '#parent-form [name="setupPin"]', Q.PIN);
  await B.fill(page, '#parent-form [name="setupConfirm"]', Q.PIN);
  await click(page, Q.parentSubmit); await booked();
  const after = await stored();
  assert.equal(after.points.length, before.points.length + 1);
  assert.equal(M.totals(after).earned - M.totals(before).earned, 2);
}

async function retry() {
  const before = await stored();
  await openCustomAward(); await B.fillForm(page, {name:'独立收拾书包', points:4});
  const marker = env.calls.length;
  let dropped = false;
  await page.setRequestInterception(true);
  const intercept = request => {
    if (!dropped && new URL(request.url()).pathname === '/api/action') { dropped = true; return request.abort('failed'); }
    return request.continue();
  };
  page.on('request', intercept);
  try {
    await click(page, Q.save);
    await page.waitForFunction(() => window.FamilyDemo.getUI().authPhase === 'retry');
    assert.deepEqual(await stored(), before);
    await click(page, Q.parentSubmit, {clickCount:2}); await booked();
  } finally {
    page.off('request', intercept); await page.setRequestInterception(false);
  }
  const attempts = env.calls.slice(marker).filter(call => call.path === '/api/action').map(call => call.action.id);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0], attempts[1]);
  const after = await stored();
  assert.equal(after.points.length, before.points.length + 1);
  assert.equal(M.totals(after).earned - M.totals(before).earned, 4);

  await openAward(); await B.fillForm(page, {name:'画完小猫', points:3});
  await trust(false);
  await click(page, Q.save);
  await page.waitForSelector('#parent-form [name="answer"]', {visible:true});
  assert.deepEqual(await stored(), after, 'Revoked trust leaves the ledger untouched until a parent verifies');
  await enterPin();
  assert.equal(M.totals(await stored()).earned - M.totals(after).earned, 3);
}

Q.execute(async () => {
  const cases = {
    'two-taps':['Two physical clicks from the home book one template award', twoTaps],
    'two-taps-pin':['Two physical clicks from the home reach the required PIN with no intermediate confirmation', twoTaps],
    empty:['Trusted custom award and new template share one explicit submit', empty],
    presets:['All enabled presets fill the same editor and keep score, category, time and reason editable', presets],
    'search-return':['Disabling the only search match reveals all six remaining behaviors when search closes', searchReturn],
    pin:['The submitted editor opens PIN verification directly and permits a return to editing', pin],
    setup:['The first award continues through required PIN setup', firstPin],
    retry:['Retry uses one operation ID and revoked trust still requires a PIN', retry]
  };
  assert.ok(Object.hasOwn(cases, scenario), 'Unknown HOME_AWARD_CASE');
  await setup();
  await Q.check(...cases[scenario]);
  assert.deepEqual(Q.report.pageErrors, []);
});
