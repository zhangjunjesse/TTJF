'use strict';

const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const { B, action, click } = Q;

const CASE = process.env.PARTNER_GAME_CASE || 'empty';
const width = Number(process.env.PARTNER_GAME_WIDTH || 390);
const height = Number(process.env.PARTNER_GAME_HEIGHT || (width >= 700 ? 1024 : 844));
const catalog = '/api/partner-game';
const isSelection = response => new URL(response.url()).pathname === catalog;
const openPartner = page => B.homeView(page, 'companion');

async function empty(page, env, familyId) {
  const before = (await env.api(page, '/api/state')).body;
  assert.equal(before.state.farm.initialized, true);
  const marker = env.calls.length;
  await Q.check('A family opens the empty catalog without a game document or an error', async () => {
    const [selection] = await Promise.all([page.waitForResponse(isSelection), openPartner(page)]);
    assert.equal(selection.status(), 200);
    const body = await selection.json();
    assert.equal(body.familyId, familyId); assert.equal(body.game, null);
    await Q.emptyPartnerHome(page);
    await Q.shot(page, 'partner-empty');
  });
  await Q.check('Points, reminders, and the previous family farm stay reachable from the partner page', async () => {
    await click(page, action('nav', 'reminders'));
    await page.waitForFunction(() => FamilyDemo.getUI().view === 'reminders');
    await Q.pointsHome(page);
    await B.reachable(page, action('add-points'));
    assert.equal(Number(await page.$eval('[data-testid="available-points"]', node => node.textContent)), Q.M.totals(before.state).available);
    await openPartner(page); await Q.emptyPartnerHome(page);
    await click(page, action('preferences'));
    assert.equal(await page.$(action('garden-tasks')), null);
    await click(page, action('pet-hub'));
    await page.waitForFunction(() => FamilyDemo.getUI().form === 'petHub');
    assert.match(await page.$eval('.sheet-header', node => node.textContent), /伙伴档案/);
    await click(page, '.legacy-farm-entry ' + action('farm-open'));
    await page.waitForFunction(() => FamilyDemo.getUI().form === 'farm' && FamilyDemo.getUI().farmStatus.initialized);
    await click(page, action('farm-home'));
    await page.waitForFunction(() => !FamilyDemo.getUI().form && FamilyDemo.getUI().homeMode === 'points');
    await B.reachable(page, action('add-points'));
    await openPartner(page); await Q.emptyPartnerHome(page);
    const after = (await env.api(page, '/api/state')).body;
    assert.equal(after.revision, before.revision); assert.deepEqual(after.state, before.state);
    assert.deepEqual(env.calls.slice(marker).filter(call => !['GET', 'HEAD'].includes(call.method)), []);
  });
}

async function scope(page, env, familyId, otherId) {
  await Q.check('A pending catalog response cannot reopen the previous family after switching', async () => {
    await page.evaluate(path => window.__qaTransport.arm({ path, method: 'GET', status: 200 }), catalog);
    await openPartner(page);
    await page.waitForFunction(path => window.__qaTransport.pending().some(row => row.path === path), {}, catalog);
    assert.notEqual(familyId, otherId);
    await Q.switchFamily(page, otherId);
    await Q.pointsHome(page);
    const isCatalogRequest = request => new URL(request.url()).pathname === catalog;
    const holdSelection = request => { if (!isCatalogRequest(request)) return request.continue(); };
    await page.setRequestInterception(true);
    page.on('request', holdSelection);
    try {
      const [pending] = await Promise.all([page.waitForRequest(isCatalogRequest), openPartner(page)]);
      assert.equal(pending.headers()['x-family-id'], otherId);
      await page.evaluate(() => window.__qaTransport.release());
      assert.equal(await page.$eval('[data-partner-game]', node => node.dataset.gameState), 'loading',
        'the previous family’s empty response cannot finish the new family’s pending selection');
      const [selection] = await Promise.all([page.waitForResponse(isSelection), pending.continue()]);
      assert.equal((await selection.json()).familyId, otherId);
    } finally {
      page.off('request', holdSelection); await page.setRequestInterception(false);
    }
    await Q.emptyPartnerHome(page);
    assert.equal((await Q.status(page)).familyId, otherId);
    assert.equal((await Q.snapshot(page)).childName, '乙宝');
    await Q.switchFamily(page, familyId); await Q.home(page); await openPartner(page);
    await Q.emptyPartnerHome(page); assert.equal((await Q.snapshot(page)).childName, '甲宝');
    const selections = env.calls.filter(call => call.method === 'GET' && call.path === catalog);
    assert.ok(selections.some(call => call.familyId === otherId));
    assert.equal(selections.at(-1).familyId, familyId);
  });
}

async function retry(page) {
  await Q.check('A failed catalog read offers keyboard retry and returns to the empty view', async () => {
    let offline = true;
    const intercept = request => offline && new URL(request.url()).pathname === catalog
      ? request.abort('connectionfailed') : request.continue();
    await page.setRequestInterception(true);
    page.on('request', intercept);
    try {
      await openPartner(page);
      await page.waitForSelector('[data-game-state="error"] [data-partner-retry]', { visible: true });
      assert.equal(await page.$('[data-home-mode="companion"] iframe'), null);
      offline = false;
      await page.focus('[data-partner-retry]');
      const [response] = await Promise.all([page.waitForResponse(isSelection), page.keyboard.press('Enter')]);
      assert.equal(response.status(), 200); assert.equal((await response.json()).game, null);
      await Q.emptyPartnerHome(page);
    } finally {
      page.off('request', intercept); await page.setRequestInterception(false);
    }
  });
}

async function firstYard(page, env) {
  await Q.check('A new family can find, open and start its yard from the partner archive', async () => {
    const before = (await env.api(page, '/api/state')).body;
    assert.equal(Boolean(before.state.farm?.initialized), false);
    await click(page, action('preferences'));
    await click(page, action('pet-hub'));
    const yard = '.sheet ' + action('farm-open');
    for (const tab of ['bag', 'supply', 'explore']) {
      await click(page, '.sheet ' + action('pet-tab', tab));
      assert.equal(await Q.visible(page, yard), true, tab + ' must offer the yard');
    }
    await click(page, yard);
    await page.waitForSelector('.sheet ' + action('farm-start'), { visible: true });
    assert.equal((await env.api(page, '/api/state')).body.revision, before.revision);
    await click(page, '.sheet ' + action('farm-start'));
    await page.waitForFunction(() => FamilyDemo.getUI().farmStatus?.initialized);
    const after = (await env.api(page, '/api/state')).body;
    assert.equal(after.revision, before.revision + 1);
    assert.equal(after.state.farm.initialized, true);
    await page.waitForFunction(() => FamilyDemo.getUI().form === 'petHub');
    await click(page, yard);
    await page.waitForFunction(() => FamilyDemo.getUI().form === 'farm' && FamilyDemo.getUI().farmStatus.initialized);
    await click(page, action('farm-home'));
    await B.reachable(page, action('add-points'));
  });
}

async function run() {
  const cases = { empty, scope, retry, 'first-yard': firstYard };
  assert.ok(Object.hasOwn(cases, CASE), 'Unknown PARTNER_GAME_CASE');
  Q.phase('partner-' + CASE);
  const env = await Q.initialize();
  const page = await env.newPage({ width, height });
  Q.active(page); page.setDefaultTimeout(7000);
  const subpages = [];
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith('/games/')) subpages.push(pathname);
  });
  const headers = await Q.signInFixture(page, 'partner-' + CASE + '-' + Q.RUN + '@example.test');
  const familyId = await Q.fixtureFamily(headers, '合成伙伴甲', '甲宝');
  const otherId = CASE === 'scope' ? await Q.fixtureFamily(headers, '合成伙伴乙', '乙宝') : null;
  if (CASE === 'empty') {
    const familyHeaders = { ...headers, 'X-Family-ID': familyId };
    const initial = await env.request('/api/state', { headers: familyHeaders });
    assert.equal(initial.status, 200);
    const setup = await env.request('/api/action', { method: 'POST', headers: familyHeaders,
      body: { revision: initial.body.revision, action: { id: 'existing-family-farm', type: 'farm.start' } } });
    assert.equal(setup.status, 200);
  }
  await page.goto(env.origin, { waitUntil: 'domcontentloaded' });
  if (otherId) {
    await Q.waitView(page, 'families');
    await click(page, Q.sa('select-family', familyId));
  }
  await Q.ready(page, familyId);
  await Q.pointsHome(page);
  await cases[CASE](page, env, familyId, otherId);
  assert.deepEqual(subpages, [], 'the browser never requests a game document');
  assert.deepEqual(env.calls.filter(call => call.path.startsWith('/api/partner/')), []);
  assert.deepEqual(Q.report.pageErrors, []);
}

Q.execute(run);
