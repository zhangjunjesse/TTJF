'use strict';
const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const { B, action, click, check, shot } = Q;
const { credit } = require('../saas/testing.cjs');
const engine = require('../saas/taoxi-grove.cjs');
const act = op => '[data-grove-act="' + op + '"]';
const field = key => '#grove-settings-form [name="' + key + '"]';
const see = async (page, selector) => page.waitForSelector(selector, { visible: true, timeout: 12000 });
const feedback = (page, text) => page.waitForFunction(expected =>
  document.querySelector('.grove-feedback[role=status]')?.textContent.includes(expected), { timeout:5000 }, text);
async function enter(page) {
  await click(page, action('grove-play'));
  await page.waitForFunction(() => ['playing', 'finished'].includes(document.querySelector('.grove-player')?.dataset.groveState),
    { timeout: 35000 });
  assert.equal(await page.$eval('.grove-player', el => el.dataset.groveState), 'playing',
    await page.$eval('[data-grove-heading]', el => el.innerText));
  const frame = await (await page.$('.grove-player iframe')).contentFrame();
  await frame.waitForFunction(() => !document.body.inert && window.__gameState);
  assert.equal(await frame.evaluate(() => window.origin), 'null');
  return frame;
}
async function exit(page) {
  await click(page, '[data-grove-exit]');
  await page.waitForSelector('.grove-player', { hidden:true, timeout: 7000 });
}
Q.execute(async () => {
  const env = await Q.initialize();
  Q.report.browser = 'Headless Chromium with the real sandboxed family edition';
  env.clock(Date.parse('2026-12-16T18:30:00+08:00'));
  const page = await env.newPage({ width:390, height:844 });
  Q.active(page);
  Q.phase('family-game');
  const headers = await Q.signInFixture(page, 'grove-' + Q.RUN + '@example.test');
  const id = await Q.fixtureFamily(headers, '桃溪家庭', '小禾');
  const fund = await env.request('/api/action', { method:'POST', headers:{ ...headers, 'X-Family-ID':id },
    body:{ revision:1, action:credit('initial-stars', 30) } });
  assert.equal(fund.status, 200);
  const status = async () => (await env.api(page, '/api/family-game', 'POST', {op:'status',gameId:'taoxi-grove'}, id)).body;
  const save = async () => JSON.parse((await env.database.query('SELECT snapshot FROM saas_game_saves WHERE family_id=$1', [id])).rows[0].snapshot);
  const switchToChild = async () => {
    if (!await Q.visible(page, action('switch-to-child'))) await click(page, action('preferences'));
    await click(page, action('switch-to-child'));
    await see(page, action('grove-play'));
  };
  const exchange = async kind => {
    await click(page, act('choose') + '[data-kind="' + kind + '"]');
    await click(page, act('exchange'));
  };
  await page.goto(env.origin, { waitUntil:'load' });
  await Q.ready(page, id);
  await check('Parent configures the weekday window and coin price, then sends time without debiting points', async () => {
    assert.equal(await page.$(action('grove-play')), null);
    await click(page, action('preferences'));
    await click(page, action('grove-manage'));
    await see(page, '#grove-settings-form');
    assert.equal(await page.$eval(field('freeMinutes'), node => node.value), '15');
    assert.equal(await page.$eval(field('sessionMinutes'), node => node.value), '15');
    await B.fill(page, field('sessionMinutes'), 7);
    await page.select(field('weekdayMode'), 'window');
    await B.fill(page, field('weekdayStart'), '18:00');
    await B.fill(page, field('weekdayEnd'), '19:00');
    await shot(page, 'parent-time');
    await B.fill(page, field('coinsAmount'), 23);
    await B.fill(page, field('coinsPoints'), 4);
    await click(page, 'button[data-grove-save]');
    await feedback(page, '已保存');
    await click(page, '[data-grove-tab="family"]');
    await B.fill(page, '#grove-gift-form [name=amount]', 3);
    await click(page, '#grove-gift-form button[type=submit]');
    await feedback(page, '已赠送');
    await shot(page, 'parent-gift');
    const value = await status();
    assert.equal(value.settings.coins.amount, 23);
    assert.equal(value.settings.sessionMinutes, 7);
    assert.equal(value.bankMs, 180000);
    assert.equal(value.availablePoints, 30);
    await click(page, act('close'));
  });
  await check('Child island and wish shop show only coins and time. A direct purchase delivers once', async () => {
    await switchToChild();
    await page.waitForSelector('#toast.visible', { hidden:true, timeout:6000 });
    await shot(page, 'island');
    await click(page, action('child-tab','shop'));
    await click(page, action('grove-shop'));
    await see(page, '.grove-offers');
    assert.equal(await page.$$eval('.grove-offer', items => items.length), 2);
    await shot(page, 'shop');
    await exchange('coins');
    await feedback(page, '兑换成功');
    const value = await status();
    assert.equal(value.availablePoints, 26);
    assert.equal(value.queuedCoins, 23);
    await click(page, act('close'));
    await click(page, action('child-tab','home'));
    await page.waitForFunction(() => window.FamilyDemo.getState().redemptions.length === 1);
    assert.equal((await Q.totals(page)).available, 26);
  });
  await check('Play the real sandbox, advance one game day, exit and restore in tablet layout', async () => {
    const frame = await enter(page);
    const coins = engine.create().coins + 23;
    assert.equal(await frame.evaluate(() => window.__gameState().coins), coins);
    assert.equal((await status()).queuedCoins, 0);
    await B.delay(800);
    await shot(page, 'phone-game');
    env.clock(env.now() + 4100);
    await frame.click('[data-c="sleep"]');
    await frame.waitForSelector('[data-c="night"]', {visible:true});
    await frame.click('[data-c="night"]');
    await frame.waitForFunction(() => window.__gameState().day === 2);
    await exit(page);
    assert.equal((await save()).day, 2);
    assert.equal((await status()).remainingMs, 18 * 60000 - 4100);
    await page.setViewport({ width:1024, height:768, deviceScaleFactor:1 });
    await page.reload({ waitUntil:'load' });
    await Q.ready(page, id);
    await see(page, action('grove-play'));
    await shot(page, 'tablet-island');
    const resumed = await enter(page);
    assert.equal(await resumed.evaluate(() => window.__gameState().day), 2);
    await B.delay(600);
    await shot(page, 'tablet-game');
    env.clock(env.now() + 3200);
    // Deliver a valid late-game snapshot while the save transport is paused.
    // Pagehide must still send it, even above the keepalive quota.
    const large = await save();
    large.log = Array.from({length:1600}, () => ({day:2, msg:'采到一朵小花'}));
    assert.ok(engine.validate(large) && Buffer.byteLength(JSON.stringify(large)) > 65536);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await resumed.evaluate(state => parent.postMessage({channel:'ttjf-grove-v1', type:'save', state}, '*'), large);
    await page.waitForSelector('[data-grove-save][data-pending=true]');
    const leaving = page.waitForResponse(r => r.url().endsWith('/api/family-game') && JSON.parse(r.request().postData()).op === 'leave');
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true})));
    assert.equal((await leaving).status(), 200);
    assert.deepEqual(await save(), large);
    assert.equal(await page.$('.grove-player'), null);
    env.clock(env.now() + 5 * 60000);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true})));
    await Q.ready(page, id);
    assert.equal((await status()).remainingMs, 18 * 60000 - 7300);
    assert.equal((await save()).day, 2);
  });
  async function parent() {
    await click(page, action('preferences'));
    await click(page, action('switch-to-parent'));
    await B.fillForm(page, { password:Q.PASSWORD });
    await click(page, Q.save);
    await page.waitForFunction(() => window.FamilySaas.status().deviceRole === 'parent' && !window.FamilyDemo.getUI().form);
  }
  await check('Approval appears in the parent inbox, stays pending with no debit until confirmed', async () => {
    await parent();
    await click(page, action('preferences'));
    await click(page, action('grove-manage'));
    await see(page, '#grove-settings-form');
    await click(page, field('approval'));
    await click(page, 'button[data-grove-save]');
    await feedback(page, '已保存');
    assert.equal((await status()).settings.approval, true);
    await click(page, act('close'));
    await switchToChild();
    await click(page, action('grove-shop'));
    await exchange('time');
    await feedback(page, '已提交申请');
    assert.equal((await status()).availablePoints, 26);
    await click(page, act('close'));
    await parent();
    await see(page, action('home-inbox'));
    await click(page, action('home-inbox'));
    await click(page, action('grove-review'));
    await see(page, act('approve'));
    await shot(page, 'approval');
    await click(page, act('approve'));
    await feedback(page, '已同意');
    const value = await status();
    assert.equal(value.availablePoints, 21);
    assert.equal(value.bankMs, 8 * 60000);
    assert.deepEqual(value.pending, []);
    await click(page, act('close'));
    await Q.home(page);
  });
  await check('Time window ends on screen, game saves and blocks re-entry', async () => {
    env.clock(Date.parse('2026-12-16T18:59:57+08:00'));
    await switchToChild();
    await enter(page);
    env.clock(env.now() + 3000);
    await see(page, '.grove-player[data-grove-state="finished"]');
    assert.equal(await page.$('.grove-player iframe'), null);
    assert.match(await page.$eval('[data-grove-heading]', el => el.textContent), /开放时间|结束/);
    await exit(page);
    await page.waitForSelector(action('grove-play') + ':disabled', { timeout:5000 });
    assert.equal((await save()).day, 2);
    assert.deepEqual(Q.report.pageErrors, []);
  });
  await check('A failed status read can be retried by keyboard without loading the game', async () => {
    let offline = true;
    const intercept = request => offline && new URL(request.url()).pathname === '/api/family-game'
      ? request.abort('connectionfailed') : request.continue();
    await page.setRequestInterception(true);
    page.on('request', intercept);
    try {
      await page.reload({waitUntil:'load'});
      await Q.ready(page, id);
      await see(page, action('grove-retry'));
      offline = false;
      await page.focus(action('grove-retry'));
      await page.keyboard.press('Enter');
      await see(page, action('grove-play') + ':disabled');
      assert.equal(await page.$('.grove-player iframe'), null);
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  });
  await check('Suspension between a parent gift and its response preserves the receipt on retry', async () => {
    await parent();
    async function prepareGift() {
      if (!await Q.visible(page, action('grove-manage'))) await click(page, action('preferences'));
      await click(page, action('grove-manage'));
      await see(page, '#grove-settings-form');
      await click(page, '[data-grove-tab="family"]');
      await B.fill(page, '#grove-gift-form [name=amount]', 2);
    }
    const submit = '#grove-gift-form button[type=submit]';
    await prepareGift();
    await page.evaluate(() => window.__qaTransport.arm({path:'/api/family-game', status:200, method:'POST'}));
    await click(page, submit);
    await page.waitForFunction(() => window.__qaTransport.pending().length === 1);
    const credited = await status();
    assert.equal(credited.bankMs, 10 * 60000);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true})));
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true})));
    await Q.ready(page, id);
    await page.evaluate(() => window.__qaTransport.release());
    await prepareGift();
    await click(page, submit);
    await feedback(page, '已赠送');
    const retried = await status();
    assert.equal(retried.bankMs, credited.bankMs);
    assert.equal(retried.availablePoints, 21);
    assert.deepEqual(Q.report.pageErrors, []);
  });
});
