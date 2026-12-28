'use strict';

// One bounded group per process, using synthetic users and a fresh SQLite file.
// DEVICE_HOME_CASE=phone|phone-award|phone-award-draft|phone-scrim|phone-landscape|desktop-screen|tablet|preferences|storage|sync
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Q = require('./saas-browser.cjs');
const { B, action: a, click, ui, snapshot } = Q;
const CASE = process.env.DEVICE_HOME_CASE || 'phone';
const CASES = ['phone', 'phone-award', 'phone-award-draft', 'phone-scrim', 'phone-landscape', 'desktop-screen', 'tablet', 'preferences', 'storage', 'sync'];
assert.ok(CASES.includes(CASE), 'Unknown DEVICE_HOME_CASE');
const KEY = 'ttjf-device-home-v1';
const SOURCES = ['test/device-home-browser.cjs', 'test/browser.cjs', 'test/saas-browser.cjs',
  'home-points.js', 'home-points.css', 'app.js', 'saas-client.js', 'farm-world.css', 'styles.css', 'index.html',
  'partner-game.js', 'partner-game.css', 'saas/partner-games.cjs'];
const hashes = () => Object.fromEntries(SOURCES.map(file => [file,
  crypto.createHash('sha256').update(fs.readFileSync(path.join(Q.ROOT, file))).digest('hex')]));
const email = 'device-home-' + CASE + '-' + Q.RUN + '@example.test';
const report = Q.report.deviceHome = { case: CASE, sourceHashes: hashes(), diagnostics: [] };
let env, page, familyId, legacyBrowser, legacyEnv;
const deviceSessions = new WeakMap();

function progress(message) {
  fs.mkdirSync(Q.OUT, { recursive: true });
  fs.writeFileSync(path.join(Q.OUT, 'device-home-progress.json'), JSON.stringify({
    at: new Date().toISOString(), case: CASE, message, checks: Q.report.checks, deviceHome: report
  }, null, 2) + '\n');
}
async function check(label, fn) {
  progress(label); await Q.check(label, fn); progress('Completed: ' + label);
}
const sql = async () => (await env.database.query('SELECT revision,state FROM saas_families WHERE id=$1', [familyId])).rows[0];
const preference = target => target.evaluate(key => localStorage.getItem(key), KEY);
const preferenceWrites = target => target.evaluate(key => window.__qaStorage.events.filter(row => row.op === 'set' && row.key === key), KEY);

async function metrics(target, width, height, screenWidth, screenHeight) {
  // Detaching clears emulated screen dimensions. Keep this target's session
  // until its browser context closes, and verify the browser applied the input.
  let session = deviceSessions.get(target);
  if (!session) { session = await target.createCDPSession(); deviceSessions.set(target, session); }
  await session.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false, screenWidth, screenHeight
  });
  const actual = await target.evaluate(() => ({ width: innerWidth, height: innerHeight, screenWidth: screen.width, screenHeight: screen.height }));
  assert.deepEqual(actual, { width, height, screenWidth, screenHeight }, 'the browser applies the requested viewport and device screen');
  (report.metrics ||= []).push(actual);
}
async function mode(expected, target = page) {
  await target.waitForFunction(value => document.querySelector('#main [data-home-mode]')?.dataset.homeMode === value,
    { timeout: 6000 }, expected);
  if (await target.evaluate(() => window.__TTJF_SAAS__ === true)) {
    // SaaS deliberately renders only the points home: app.js forces
    // `ui.homeMode = 'points'` and hides `homeModeSwitch()`. Keep asserting
    // that product boundary here instead of the legacy two-choice switch.
    assert.equal(expected, 'points', 'SaaS only renders the points home');
    assert.equal(await target.$('.home-mode-switch'), null, 'SaaS hides the companion view switch');
    assert.deepEqual(await target.$$eval('[data-action="home-view"]', nodes => nodes.map(node => node.dataset.id)), [],
      'SaaS exposes no home view toggle');
    return;
  }
  const choices = await target.$$eval('.home-mode-switch [data-action="home-view"]', nodes => nodes.map(node => ({
    id: node.dataset.id, pressed: node.getAttribute('aria-pressed')
  })));
  assert.deepEqual(choices.map(choice => choice.id).sort(), ['companion', 'points']);
  choices.forEach(choice => assert.equal(choice.pressed, String(choice.id === expected), 'the displayed view has the selected toggle'));
}
async function noPetRenderer(target = page) {
  await target.waitForFunction(() => {
    return !window.FamilyFarmUI && !window.FamilyFarmScene && !window.FamilyWorldUI &&
      !document.querySelector('#world-stage, #main .pet-home-stage, #main canvas.family-farm-canvas');
  }, { timeout: 7000 });
  assert.equal(await target.$('#world-stage, #main .pet-home-stage, #main canvas.family-farm-canvas'), null,
    'points home has no hidden pet scene or WebGL canvas');
  assert.equal(await target.$('.partner-game-frame'), null, 'points home releases the game frame');
  const d = await target.evaluate(() => ({ hasFarm: !!window.FamilyFarmUI, hasScene: !!window.FamilyFarmScene, hasWorld: !!window.FamilyWorldUI,
    viewport: { width: innerWidth, height: innerHeight, screenWidth: screen.width, screenHeight: screen.height } }));
  report.diagnostics.push({ mode: 'points', ...d });
}
async function unchanged(before, marker, label, target = page) {
  assert.deepEqual(await sql(), before, label + ': full stored state and revision');
  assert.deepEqual(await snapshot(target), before.state, label + ': browser family state');
  assert.deepEqual(env.calls.slice(marker).filter(call => !['GET', 'HEAD'].includes(call.method)), [],
    label + ': view controls make no API mutations or authorization requests');
}
async function reload(target = page) {
  await target.reload({ waitUntil: 'load' });
  await target.waitForFunction(() => {
    const s = window.FamilySaas?.status(); return s && (s.ready || s.view === 'families');
  });
  if ((await Q.status(target)).view === 'families') await click(target, Q.sa('select-family', familyId));
  await Q.ready(target, familyId); await Q.home(target);
}
async function pointsControls() {
  const saas = await page.evaluate(() => window.__TTJF_SAAS__ === true);
  const actions = saas ? [a('add-points'), a('jump-rewards'), a('records'), a('preferences')]
    : [a('home-view', 'points'), a('home-view', 'companion'), a('add-points'), a('jump-rewards'), a('records'), a('preferences')];
  const measured = [];
  for (const selector of [...actions, a('home-week')]) measured.push({ selector, targets: await B.metrics(page, selector) });
  report.pointsControls = measured; progress('Measured points-home controls');
  for (const selector of actions) {
    const targets = measured.find(entry => entry.selector === selector).targets;
    assert.ok(targets.some(target => target.width >= 47.9 && target.height >= 47.9 && target.inViewport && target.reachable),
      'a 48px points-home action is reachable initially: ' + JSON.stringify({ selector, targets }));
  }
  // The lightweight home may scroll. Its seven-day section remains reachable
  // through a native scroll, while the primary points actions fit initially.
  await page.$eval(a('home-week'), node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const week = await B.reachable(page, a('home-week'));
  assert.ok(week.every(target => target.width >= 47.9 && target.height >= 47.9), '48px seven-day entry: ' + JSON.stringify(week));
  await page.$eval('.app-main', node => { node.scrollTop = 0; });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'points home has no horizontal overflow');
  assert.equal(await page.$eval('[data-testid="earned-points"]', node => Number(node.textContent)), 0);
  assert.equal(await page.$eval('[data-testid="available-points"]', node => Number(node.textContent)), 0);
}
async function setup() {
  Q.phase('device-home-' + CASE); progress('Creating isolated SQLite fixture');
  env = await Q.initialize(); env.clock(Date.parse(CASE === 'sync' ? '2026-11-19T04:30:00Z' : '2026-11-20T04:30:00Z'));
  const tablet = CASE === 'tablet', landscape = CASE === 'phone-landscape';
  const width = tablet ? 768 : landscape ? 1024 : 390, height = tablet ? 1024 : landscape ? 430 : 844;
  page = await env.newPage({ width, height, controlledClock: true, storageUnavailable: CASE === 'storage' }); Q.active(page);
  page.setDefaultTimeout(6000);
  // Plain Puppeteer reports an 800x600 desktop screen even at phone viewports.
  // Keep that real value in its own group; use actual device dimensions elsewhere.
  if (CASE !== 'desktop-screen') await metrics(page, width, height, width, height);
  await Q.registerAndVerify(page, email);
  familyId = await Q.createFamily(page, '合成首页设备-' + CASE, '合成设备宝');
  await Q.home(page); progress('Fixture ready');
}

async function phone() {
  await check('A fresh phone starts with points and has reachable points actions without a pet renderer', async () => {
    await mode('points'); await noPetRenderer(); await pointsControls();
    assert.equal(await preference(page), null); assert.deepEqual(await preferenceWrites(page), []);
    await Q.shot(page, CASE + '-points-default');
  });
  if (CASE === 'phone') await check('An authenticated cold points home does not request the scene bundle', async () => {
    const cold = await env.newPage({ context: page.browserContext(), width: 390, height: 844, controlledClock: true });
    const requests = [];
    cold.on('request', request => { if (new URL(request.url()).pathname.endsWith('/farm-scene.js')) requests.push(request.url()); });
    await metrics(cold, 390, 844, 390, 844);
    await cold.evaluateOnNewDocument(() => {
      const frames = window.coldCanvas = {};
      const observer = new MutationObserver(() => {
        const view = window.FamilySaas?.status().view;
        const panel = document.querySelector('.saas-main');
        if (!panel || !['checking', 'loading-family'].includes(view) || frames[view]) return;
        frames[view] = [document.documentElement, document.body, panel].map(el => getComputedStyle(el).backgroundColor);
        if (frames.checking && frames['loading-family']) observer.disconnect();
      });
      observer.observe(document, { subtree: true, childList: true });
    });
    try {
      await cold.goto(env.origin, { waitUntil: 'load' }); await Q.ready(cold, familyId);
      await mode('points', cold); await noPetRenderer(cold); await B.delay(250);
      assert.deepEqual(requests, [], 'the lightweight points home does not download the 3D scene bundle');
      const frames = await cold.evaluate(() => window.coldCanvas);
      const paper = await cold.$eval('.home-header', el => getComputedStyle(el).backgroundColor);
      report.coldHome = { sceneBundleRequests: requests.length, frames, paper };
      for (const view of ['checking', 'loading-family']) {
        assert.deepEqual(frames[view], [paper, paper, paper], view + ' paints the same canvas as the incoming points home');
      }
    } finally { await cold.close(); }
  });
  await check('Rotation and resize keep the SaaS points home and never expose a companion switch', async () => {
    const before = await sql(), marker = env.calls.length;
    await metrics(page, 844, 390, 844, 390); await mode('points'); await noPetRenderer();
    await metrics(page, 768, 1024, 390, 844); await mode('points'); await noPetRenderer();
    assert.equal(await preference(page), null); assert.deepEqual(await preferenceWrites(page), []);
    await metrics(page, 390, 844, 390, 844); await reload();
    await mode('points'); await noPetRenderer(); assert.equal(await preference(page), null);
    await unchanged(before, marker, 'SaaS view and viewport changes');
  });
  await check('The seven-day summary opens through the points home and does not modify the family', async () => {
    const before = await sql(), marker = env.calls.length;
    await click(page, a('home-week'));
    await page.waitForSelector('.sheet');
    assert.match(await page.$eval('.sheet', node => node.textContent), /近\s*7|最近\s*7|近七|小结/);
    assert.notEqual((await ui(page)).form, null, 'the summary has a readable detail panel');
    await Q.shot(page, CASE + '-seven-day-details'); await Q.home(page); await mode('points');
    await unchanged(before, marker, 'seven-day detail');
  });
}
async function phoneAwardFixture(allCommon = true) {
  let sequence = 0;
  async function fixtureAction(input, protectedAction = true) {
    const before = await env.api(page, '/api/state');
    assert.equal(before.status, 200);
    const action = { ...input, id: 'device-home-' + CASE + '-fixture-' + (++sequence) };
    let grant;
    if (protectedAction) {
      const challenge = await env.api(page, '/api/parent/challenge', 'POST', { revision: before.body.revision, action });
      assert.equal(challenge.status, 200, JSON.stringify(challenge.body));
      const verified = await env.api(page, '/api/parent/verify', 'POST', { challengeId: challenge.body.challengeId, answer: Q.PIN });
      assert.equal(verified.status, 200, JSON.stringify(verified.body)); grant = verified.body.grant;
    }
    const saved = await env.api(page, '/api/action', 'POST', { revision: before.body.revision, action, grant });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
  }
  await fixtureAction({ type: 'parent.setup', method: 'pin', pin: Q.PIN, confirmPin: Q.PIN }, false);
  const items = [
    { id: 'device-home-read', name: '合成阅读', points: 3 },
    { id: 'device-home-tidy', name: '合成整理', points: 2 },
    { id: 'device-home-help', name: '合成帮忙', points: 1 },
    { id: 'device-home-brush', name: '自己刷牙', points: 1 }
  ];
  for (const item of allCommon ? items : items.slice(-1)) {
    await fixtureAction({ type: 'pointItem.save', item: { ...item, reason: '', enabled: true } });
  }
  await reload(); await mode('points');
}
const brush = a('choose-point', 'device-home-brush');
async function openAward() {
  await click(page, a('add-points'));
  await page.waitForSelector('#editor-form #award-options, #editor-form [name="name"]', { visible: true });
  if (!(await page.$('#award-options'))) {
    await click(page, a('award-pick-back'));
    await page.waitForSelector('#award-options', { visible: true });
  }
  assert.equal((await ui(page)).form, 'points'); assert.equal((await ui(page)).auth, false);
}
async function selectBrush() {
  await openAward(); await click(page, brush);
  assert.equal(await page.$('#award-options'), null);
  assert.equal(await page.$eval('#editor-form [name="itemId"]', node => node.value), 'device-home-brush');
  assert.equal(await page.$('#parent-form'), null);
}
async function ledgerAwardReceipt(expected) {
  await page.waitForSelector('.ledger-award-dialog[data-auth-phase="verify"]', { timeout: 4000 });
  const receipt = await page.$eval('.ledger-award-dialog', dialog => {
    const visible = node => {
      if (!node) return false;
      const box = node.getBoundingClientRect(), style = getComputedStyle(node);
      return box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const references = attribute => (dialog.getAttribute(attribute) || '').split(/\s+/).filter(Boolean)
      .map(id => ({ id, text: document.getElementById(id)?.textContent.trim() || '' }));
    const readable = selector => {
      const node = dialog.querySelector(selector);
      return !!node && visible(node) && !node.closest('[aria-hidden="true"], [hidden], [inert]');
    };
    const answer = dialog.querySelector('[name="answer"]');
    const summaryBox = dialog.querySelector('.ledger-award-summary').getBoundingClientRect();
    const body = dialog.querySelector('.sheet-body'), bodyBox = body.getBoundingClientRect(), bodyStyle = getComputedStyle(body);
    const contentLeft = bodyBox.left + parseFloat(bodyStyle.borderLeftWidth) + parseFloat(bodyStyle.paddingLeft);
    const contentRight = bodyBox.right - parseFloat(bodyStyle.borderRightWidth) - parseFloat(bodyStyle.paddingRight);
    return {
      phase: dialog.dataset.authPhase, role: dialog.getAttribute('role'), modal: dialog.getAttribute('aria-modal'),
      text: dialog.textContent, name: dialog.querySelector('.ledger-award-name')?.textContent.trim(),
      child: dialog.querySelector('.ledger-award-child')?.textContent.trim(),
      amount: dialog.querySelector('.ledger-award-amount')?.textContent.trim(),
      meta: dialog.querySelector('.ledger-award-meta')?.textContent.trim(),
      reason: dialog.querySelector('.ledger-award-reason')?.textContent.trim() ?? null,
      readable: ['.ledger-award-child', '.ledger-award-name', '.ledger-award-amount', '.ledger-award-meta'].map(readable),
      label: references('aria-labelledby'), description: references('aria-describedby'),
      focused: dialog.contains(document.activeElement),
      pinLabel: answer ? [...answer.labels].map(label => label.textContent.trim()).join(' ') : null,
      homeVisible: visible(document.querySelector('#main [data-home-mode="points"]')),
      homeHiddenFromReader: document.querySelector('.app-shell')?.getAttribute('aria-hidden'),
      worldStageVisible: visible(document.querySelector('#world-stage')),
      layout: { summary: { left: summaryBox.left, right: summaryBox.right, width: summaryBox.width },
        contentLeft, contentRight, contentWidth: contentRight - contentLeft }
    };
  });
  assert.equal(receipt.phase, 'verify'); assert.equal(receipt.role, 'dialog'); assert.equal(receipt.modal, 'true');
  assert.equal(receipt.name, expected.name);
  assert.equal(receipt.amount.replace(/\s+/g, ''), '+' + expected.points + '分');
  assert.ok(receipt.child.includes('合成设备宝')); assert.ok(receipt.meta.includes(expected.time));
  assert.ok(receipt.label.length && receipt.label.every(row => row.text), 'the receipt has a valid accessible dialog name');
  assert.ok(receipt.description.length && receipt.description.every(row => row.text), 'the receipt has a valid accessible dialog description');
  assert.ok(receipt.readable.every(Boolean), 'the child, behavior, amount and time are readable in the real receipt');
  assert.equal(receipt.focused, true, 'focus stays in the active award dialog');
  assert.equal(receipt.homeVisible, true, 'the points home remains visible behind the PIN dialog');
  assert.equal(receipt.homeHiddenFromReader, 'true', 'the background is excluded from the active dialog reading order');
  assert.equal(receipt.worldStageVisible, false, 'the PIN dialog stays over the ledger');
  if (CASE === 'phone-award') {
    const layout = receipt.layout;
    assert.ok(layout.contentWidth > 0 && layout.summary.width >= layout.contentWidth * .9,
      'the real receipt fills at least 90% of the available phone sheet content: ' + JSON.stringify(layout));
    assert.ok(layout.summary.left >= layout.contentLeft - 1 && layout.summary.right <= layout.contentRight + 1,
      'the full-width receipt stays inside the phone sheet content: ' + JSON.stringify(layout));
  }
  if (expected.reason) assert.ok(receipt.reason?.includes(expected.reason), 'a supplied reason remains on the real receipt');
  else {
    assert.equal(receipt.reason, null, 'a blank optional reason has no empty receipt row');
    assert.doesNotMatch(receipt.text, /未填写/);
  }
  assert.match(receipt.pinLabel, /家长\s*PIN/);
  const cta = await page.$eval(Q.parentSubmit, node => ({ text: node.textContent.trim(), busy: node.getAttribute('aria-busy'), disabled: node.disabled }));
  assert.match(cta.text, /验证/); assert.equal(cta.busy, 'false'); assert.equal(cta.disabled, false);
  return receipt;
}
async function phoneAward() {
  await phoneAwardFixture();
  await check('The phone award PIN dialog paints an opaque, tappable top edge with both zero and 47px safe-area insets', async () => {
    const before = await sql();
    const session = deviceSessions.get(page);
    const topEdge = () => page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.paddingTop = 'env(safe-area-inset-top, 0px)'; document.body.appendChild(probe);
      const safeAreaTop = parseFloat(getComputedStyle(probe).paddingTop); probe.remove();
      const hit = document.elementFromPoint(innerWidth / 2, 4), style = getComputedStyle(hit), box = hit.getBoundingClientRect();
      const overlay = hit.closest('.sheet-overlay'), backdrop = overlay?.querySelector('.sheet-backdrop');
      const context = document.createElement('canvas').getContext('2d');
      const pixel = color => {
        context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
      };
      const theme = document.querySelector('meta[name="theme-color"]').content;
      return { safeAreaTop, width: innerWidth, theme, themePixel: pixel(theme),
        rootColor: getComputedStyle(document.documentElement).backgroundColor, bodyColor: getComputedStyle(document.body).backgroundColor,
        overlay: !!overlay, sameAcrossTop: [4, innerWidth / 2, innerWidth - 4].every(x => document.elementFromPoint(x, 4) === hit),
        action: hit.dataset.action, backdropAction: backdrop?.dataset.action,
        position: style.position, opacity: style.opacity, color: style.backgroundColor, pixel: pixel(style.backgroundColor),
        box: { top: box.top, bottom: box.bottom, left: box.left, right: box.right, height: box.height } };
    });
    report.phoneAwardTopEdge = [];
    try {
      for (const inset of [0, 47]) {
        await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: inset, left: 0, right: 0, bottom: 0 } });
        const home = await topEdge();
        assert.equal(home.safeAreaTop, inset, 'the browser applies the actual CSS safe-area inset');
        assert.equal(home.overlay, false, 'the ordinary points home has no top-edge modal hit target');
        const marker = env.calls.length;
        await selectBrush();
        assert.ok(await page.$('#editor-form .award-photo-editor'), 'the award can receive photos before submitting');
        await unchanged(before, marker, 'selecting a preset before verification');
        await click(page, Q.save); await page.waitForSelector('#parent-form [name="answer"]');
        assert.equal((await ui(page)).authPhase, 'verify');
        const pin = await topEdge();
        report.phoneAwardTopEdge.push({ inset, home, pin }); progress('Measured PIN dialog top edge at ' + inset + 'px safe area');
        assert.equal(pin.overlay, true, 'the actual viewport top hit belongs to the open award overlay: ' + JSON.stringify(pin));
        assert.equal(pin.position, 'fixed', 'the actual viewport top is painted by a fixed element');
        assert.ok(pin.box.height > 10 && pin.box.top <= 0 && pin.box.bottom > 4,
          'the top-edge hit target remains taller than 10px even without a safe area: ' + JSON.stringify(pin));
        assert.ok(pin.box.left <= 0 && pin.box.right >= pin.width && pin.sameAcrossTop,
          'one real top-edge element covers and receives hits across the full viewport width');
        assert.equal(pin.opacity, '1'); assert.equal(pin.pixel[3], 255, 'the sampled top-edge background is fully opaque');
        assert.deepEqual(pin.pixel, pin.themePixel, 'the real top-edge paint agrees with the browser theme color');
        assert.ok(pin.action && pin.action === pin.backdropAction, 'the top edge uses the existing backdrop action');
        await Q.shot(page, 'phone-award-top-edge-' + inset);
        await page.mouse.click(pin.width / 2, 4);
        await page.waitForSelector('#editor-form [name="name"]', { visible: true });
        assert.equal(await page.$eval('#editor-form [name="itemId"]', node => node.value), 'device-home-brush');
        await click(page, '.sheet-header ' + a('form-close'));
        await mode('points');
        const closed = await topEdge(); report.phoneAwardTopEdge.at(-1).closed = closed;
        assert.equal(closed.overlay, false, 'closing removes the top-edge overlay hit target');
        for (const property of ['theme', 'rootColor', 'bodyColor']) assert.equal(closed[property], home[property], 'closing restores the home ' + property);
        assert.equal(await page.$eval(a('add-points'), node => node === document.activeElement), true, 'closing the editor returns focus to its home trigger');
        assert.deepEqual(await sql(), before); assert.deepEqual(await snapshot(page), before.state);
        assert.deepEqual(env.calls.slice(marker).filter(call => call.method === 'POST').map(call => call.path),
          ['/api/parent/challenge'], 'cancelling verification leaves the award uncommitted');
      }
    } finally {
      await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 0, right: 0, bottom: 0 } });
    }
  });
  await check('A phone preset fills the home editor and authorizes one point before returning to the latest record', async () => {
    const before = await sql(), marker = env.calls.length, beforeTotals = Q.M.totals(before.state);
    await openAward();
    const commonItems = await page.$$eval('#award-options [data-action="choose-point"]', nodes => nodes.map(node => ({
      id: node.dataset.id, text: node.textContent.trim()
    })));
    assert.deepEqual(commonItems.map(item => item.id).toSorted(), before.state.pointItems.map(item => item.id).toSorted());
    const target = await B.metrics(page, brush);
    assert.ok(target.some(row => row.width >= 47.9 && row.height >= 47.9 && row.inViewport && row.reachable),
      'the brush-teeth preset is visible and tappable in the four-option editor: ' + JSON.stringify(target));
    assert.match(await page.$eval(a('book-preset', 'device-home-brush'), node => node.textContent), /自己刷牙.*1/);
    assert.match(await page.$eval(brush, node => node.getAttribute('aria-label') || ''), /自己刷牙.*1/);
    await Q.shot(page, 'phone-brush-common-visible');
    await click(page, brush, { scroll: false });
    assert.equal(await page.$('#award-options'), null);
    assert.equal(await page.$eval('#editor-form [name="name"]', node => node.value), '自己刷牙');
    await click(page, '.sheet-header ' + a('form-close'));
    await mode('points');
    assert.equal(await page.$eval(a('add-points'), node => node === document.activeElement), true);
    await unchanged(before, marker, 'closing a preset-filled editor');
    await selectBrush();
    const label = await page.$eval(Q.save, node => node.textContent.trim());
    assert.match(label, /确认加\s*1\s*分/);
    await unchanged(before, marker, 'the editable preset before submission');
    await Q.shot(page, 'phone-brush-editor');
    await click(page, Q.save);
    await page.waitForSelector('#parent-form [name="answer"]');
    assert.equal((await ui(page)).authPhase, 'verify');
    const pin = await ledgerAwardReceipt({ name: '自己刷牙', points: 1, time: '12:30' });
    assert.deepEqual(await sql(), before, 'the parent challenge alone does not award a point');
    assert.equal(env.calls.slice(marker).filter(call => call.path === '/api/parent/challenge').length, 1);
    assert.equal(env.calls.slice(marker).filter(call => call.path === '/api/action').length, 0);
    await Q.shot(page, 'phone-brush-parent-pin');
    await B.fill(page, '#parent-form [name="answer"]', Q.PIN); await click(page, Q.parentSubmit);
    await page.waitForFunction(() => {
      const current = window.FamilyDemo.getUI(); return !current.auth && !current.pending && current.form === null && current.view === 'points';
    });
    await mode('points');
    const notice = await page.$$eval('#toast.visible, #home-feedback[data-feedback="true"]', nodes => nodes.filter(node => {
      const r = node.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(node).visibility !== 'hidden';
    }).map(node => node.textContent).join(' '));
    assert.match(notice, /自己刷牙/); assert.match(notice, /\+\s*1\s*分/);
    const firstRecord = await page.$eval('.points-recent-list li:first-child', node => ({
      name: node.querySelector('strong').textContent, amount: node.querySelector('.points-record-amount').textContent.trim()
    }));
    assert.equal(firstRecord.name, '自己刷牙'); assert.match(firstRecord.amount, /^\+1\s*分$/);
    await page.$eval('.points-recent-list li:first-child', node => node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }));
    const firstRecordTargets = await B.metrics(page, '.points-recent-list li:first-child');
    assert.ok(firstRecordTargets.some(row => row.inViewport && row.reachable),
      'the returned phone home visibly shows the first new record: ' + JSON.stringify(firstRecordTargets));
    assert.equal(await page.$eval('[data-testid="earned-points"]', node => Number(node.textContent)), beforeTotals.earned + 1);
    assert.equal(await page.$eval('[data-testid="available-points"]', node => Number(node.textContent)), beforeTotals.available + 1);
    await Q.shot(page, 'phone-brush-award-success');
    const after = await sql(), afterTotals = Q.M.totals(after.state);
    assert.equal(after.revision, before.revision + 1, 'one authorized award creates exactly one family revision');
    assert.equal(after.state.points.length, before.state.points.length + 1);
    assert.deepEqual(after.state.points.filter(row => row.itemId === 'device-home-brush').map(row => ({ name: row.name, points: row.points, reason: row.reason, at: row.at })),
      [{ name: '自己刷牙', points: 1, reason: '', at: '2026-11-20T04:30:00.000Z' }]);
    assert.deepEqual(afterTotals, { earned: beforeTotals.earned + 1, spent: beforeTotals.spent, available: beforeTotals.available + 1 });
    assert.deepEqual(await snapshot(page), after.state, 'the home and SQLite agree on the actually committed ledger');
    const writes = env.calls.slice(marker).filter(call => call.path === '/api/action');
    assert.equal(writes.length, 1); assert.equal(writes[0].action.type, 'points.add'); assert.equal(writes[0].action.hasGrant, true);
    report.phoneAward = { commonItems, brushTargets: target, label, pin, notice, firstRecord, firstRecordTargets,
      beforeTotals, afterTotals, beforeRevision: before.revision, afterRevision: after.revision, authorizedWrites: writes.length };
    progress('Brush-teeth award committed once and visible on the returned phone home');
  });
}
async function phoneAwardDraft() {
  await phoneAwardFixture(false);
  const before = await sql(), marker = env.calls.length;
  const readDraft = () => page.$eval('#editor-form', form => Object.fromEntries(['name', 'points', 'reason', 'recordTime']
    .map(name => [name, form.elements[name].value])));
  await check('Choosing a phone preset fills the editable draft without requesting authorization', async () => {
    await selectBrush();
    assert.deepEqual(await readDraft(), { name: '自己刷牙', points: '1', reason: '', recordTime: '12:30' });
    await unchanged(before, marker, 'selecting a common behavior');
    await Q.shot(page, 'phone-brush-filled-editor');
  });
  await check('Separate amount, reason and time edits survive closing the form and reselecting the same preset', async () => {
    const drafts = [
      { label: 'amount', values: { points: 7 }, expected: { points: '7', reason: '', recordTime: '12:30' } },
      { label: 'reason', values: { points: 1, reason: '早餐后自己刷牙' }, expected: { points: '1', reason: '早餐后自己刷牙', recordTime: '12:30' } },
      { label: 'time', values: { reason: '', recordTime: '10:05' }, expected: { points: '1', reason: '', recordTime: '10:05' } }
    ];
    report.phoneAwardDrafts = [];
    for (const draft of drafts) {
      await B.fillForm(page, draft.values);
      await click(page, '.sheet-header ' + a('form-close')); await mode('points');
      assert.equal((await ui(page)).form, null);
      await selectBrush();
      assert.equal((await ui(page)).form, 'points'); assert.equal((await ui(page)).auth, false,
        draft.label + ' changes reopen in the editable form');
      assert.equal(await page.$('.points-confirm-dialog'), null);
      const actual = await readDraft(); assert.deepEqual(actual, { name: '自己刷牙', ...draft.expected });
      report.phoneAwardDrafts.push({ field: draft.label, draft: actual });
      progress('Retained independent ' + draft.label + ' draft');
    }
    await unchanged(before, marker, 'reopening each independent common-behavior draft');
    await Q.shot(page, 'phone-brush-time-draft-retained');
  });
  await check('The edited award appears in its PIN dialog and cancellation preserves the draft, template and ledger', async () => {
    await B.fillForm(page, { points: 7, reason: '早餐后自己刷牙' });
    await unchanged(before, marker, 'edited common-behavior draft');
    await click(page, Q.save); await page.waitForSelector('#parent-form [name="answer"]');
    const pin = await ledgerAwardReceipt({ name: '自己刷牙', points: 7, reason: '早餐后自己刷牙', time: '10:05' });
    await Q.shot(page, 'phone-brush-edited-receipt');
    await B.fill(page, '#parent-form [name="answer"]', Q.PIN);
    assert.deepEqual(await sql(), before, 'entering a valid PIN still needs its explicit verify action');
    await click(page, '.sheet-footer ' + a('parent-cancel'));
    assert.equal((await ui(page)).auth, false);
    assert.deepEqual(await readDraft(), { name: '自己刷牙', points: '7', reason: '早餐后自己刷牙', recordTime: '10:05' });
    await click(page, '.sheet-header ' + a('form-close')); await mode('points');
    assert.deepEqual(await sql(), before, 'cancelling a PIN never changes the template or stored ledger');
    assert.deepEqual(await snapshot(page), before.state);
    const requests = env.calls.slice(marker).filter(call => !['GET', 'HEAD'].includes(call.method));
    assert.deepEqual(requests.map(call => call.path), ['/api/parent/challenge'], 'only submitting the editor requests a challenge');
    report.phoneAwardCancellation = { pin, beforeRevision: before.revision, afterRevision: (await sql()).revision, requests };
    await Q.shot(page, 'phone-brush-cancelled-no-record');
  });
}
async function phoneScrim() {
  await phoneAwardFixture(false);
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  const before = await sql(), marker = env.calls.length;
  report.sheetScrim = [];
  async function open(selector, expected = '.sheet-overlay') {
    await page.evaluate(expected => {
      const host = document.getElementById('app');
      // Observe the real render before its first paint, then seek the browser's
      // animation instead of racing a 100ms wall-clock screenshot window.
      const qa = window.__qaSheetScrim = {};
      qa.read = () => {
        const backdrop = host.querySelector('.sheet-backdrop'), dialog = host.querySelector('.sheet');
        const edge = host.querySelector('.sheet-status-edge'), rect = dialog.getBoundingClientRect();
        const opaque = node => {
          for (; node; node = node.parentElement) if (getComputedStyle(node).opacity !== '1') return false;
          return true;
        };
        const pixel = color => {
          const context = document.createElement('canvas').getContext('2d');
          context.fillStyle = color; context.fillRect(0, 0, 1, 1);
          return [...context.getImageData(0, 0, 1, 1).data];
        };
        const edgeStyle = getComputedStyle(edge), edgeRect = edge.getBoundingClientRect();
        const shadowColor = edgeStyle.boxShadow.match(/(?:rgba?|color)\([^)]+\)/);
        const backdropY = Math.min(80, rect.top / 2), x = innerWidth / 2;
        const hit = document.elementFromPoint(x, rect.top + Math.min(50, rect.height / 2));
        return {
          opacity: Number(getComputedStyle(backdrop).opacity), color: getComputedStyle(backdrop).backgroundColor,
          dialog: { visible: rect.width > 0 && rect.height > 0 && getComputedStyle(dialog).visibility === 'visible',
            opaque: opaque(dialog), reachable: !!hit && dialog.contains(hit), top: rect.top, height: rect.height },
          backdropReachable: backdropY > 6 && document.elementFromPoint(x, backdropY) === backdrop,
          edge: { visible: edgeStyle.display !== 'none', opaque: opaque(edge), pixel: pixel(edgeStyle.backgroundColor),
            shadow: edgeStyle.boxShadow, shadowPixel: shadowColor ? pixel(shadowColor[0]) : [0, 0, 0, 0],
            paperPixel: pixel(getComputedStyle(host.querySelector('.home-header')).backgroundColor),
            themePixel: pixel(document.querySelector('meta[name="theme-color"]').content),
            position: edgeStyle.position, height: edgeRect.height,
            reachable: [1, x, innerWidth - 1].every(left => document.elementFromPoint(left, 4) === edge) }
        };
      };
      const observer = new MutationObserver(() => {
        if (!host.querySelector(expected)) return;
        observer.disconnect();
        const backdrop = host.querySelector('.sheet-backdrop'), edge = host.querySelector('.sheet-status-edge');
        // Seek both independently animated elements. The ancestor fallback also
        // lets the same regression run against the old custom-property fade.
        qa.animations = host.getAnimations({ subtree: true }).filter(animation => {
          const target = animation.effect.target;
          return target && (target.contains(backdrop) || target.contains(edge));
        });
        const scrimAnimation = qa.animations.find(animation => animation.effect.target.contains(backdrop));
        for (const animation of qa.animations) { animation.pause(); animation.currentTime = 0; }
        if (scrimAnimation) qa.timing = scrimAnimation.effect.getTiming();
        qa.first = qa.read();
      });
      observer.observe(host, { childList: true, subtree: true });
    }, expected);
    await click(page, selector, { scroll: false, delay: 0 });
    await page.waitForFunction(() => !!window.__qaSheetScrim.first);
    return page.evaluate(() => ({ first: window.__qaSheetScrim.first, timing: window.__qaSheetScrim.timing || null }));
  }
  const sample = time => page.evaluate(value => {
    const qa = window.__qaSheetScrim;
    for (const animation of qa.animations) animation.currentTime = value;
    return qa.read();
  }, time);
  function immediate(measured, mobile = true) {
    assert.ok(measured.dialog.visible && measured.dialog.opaque && measured.dialog.reachable,
      'the dialog is visible, opaque and hittable in the first frame: ' + JSON.stringify(measured));
    assert.equal(measured.backdropReachable, true, 'the transparent scrim already blocks background taps');
    if (mobile) {
      assert.ok(measured.edge.visible && measured.edge.opaque && measured.edge.reachable);
      assert.equal(measured.edge.position, 'fixed'); assert.ok(measured.edge.height > 10);
      assert.equal(measured.edge.pixel[3], 255, 'the Safari sampling edge is immediately fully opaque');
      assert.deepEqual(measured.edge.pixel, measured.edge.themePixel, 'the edge immediately matches theme-color');
    }
  }
  await check('A fully transparent opening scrim immediately accepts a tap to close the gift sheet', async () => {
    const trigger = a('jump-rewards'), opening = await open(trigger, '.ledger-gift-sheet');
    immediate(opening.first); assert.equal(opening.first.opacity, 0);
    await page.mouse.click(195, 80);
    await page.waitForSelector('.sheet-overlay', { hidden: true });
    assert.equal(await page.$eval(trigger, node => node === document.activeElement), true, 'cancel restores the original trigger focus');
  });
  await check('Phone award and gift scrims fade for about 100ms without delaying the dialog or opaque top edge', async () => {
    for (const name of ['award', 'gift']) {
      if (name === 'award') {
        await selectBrush();
        await page.evaluate(() => window.__qaTransport.arm({ path: '/api/parent/challenge', status: 200, method: 'POST' }));
      }
      const opening = name === 'award' ? await open(Q.save, '.ledger-award-dialog') : await open(a('jump-rewards'), '.ledger-gift-sheet');
      const evidence = { name, ...opening, samples: [] }; report.sheetScrim.push(evidence); progress('Captured ' + name + ' first frame');
      assert.ok(opening.timing, name + ': the actual browser has an opening scrim animation');
      assert.ok(opening.timing.duration >= 80 && opening.timing.duration <= 120, 'the entrance lasts about 100ms');
      assert.equal(opening.timing.delay, 0, 'the scrim starts without a delay');
      assert.equal(opening.first.opacity, 0, 'the entrance starts transparent'); immediate(opening.first);
      const duration = opening.timing.duration;
      for (const time of [0, duration / 2, duration]) {
        const measured = await sample(time); evidence.samples.push({ time, ...measured }); immediate(measured);
        assert.deepEqual(measured.dialog, opening.first.dialog, 'only the scrim changes during the entrance');
        assert.equal(measured.color, opening.first.color, 'the final scrim tint stays unchanged');
        if (name === 'award') await Q.shot(page, 'phone-scrim-' + time + 'ms');
      }
      assert.ok(evidence.samples[1].opacity > .05 && evidence.samples[1].opacity < .95, 'the midpoint visibly progresses');
      assert.equal(evidence.samples[2].opacity, 1, 'the scrim reaches its original final tint');
      assert.deepEqual(evidence.samples[0].edge.shadowPixel, opening.first.edge.paperPixel,
        'the visible top strip starts with the opaque page color');
      assert.ok(Math.abs(evidence.samples[1].edge.shadowPixel[3] / 255 - .5) <= 1 / 255,
        'the top strip progresses with the held scrim midpoint');
      assert.equal(evidence.samples[2].edge.shadowPixel[3], 0, 'the top strip reaches its target background');
      if (name === 'award') {
        const held = await sample(duration / 2);
        await page.evaluate(() => {
          const qa = window.__qaSheetScrim;
          qa.rerenderFrames = [];
          qa.rerenderObserver = new MutationObserver(() => {
            if (document.querySelector('#app .ledger-award-dialog')) qa.rerenderFrames.push(qa.read());
          });
          qa.rerenderObserver.observe(document.getElementById('app'), { childList: true, subtree: true });
        });
        await page.waitForFunction(() => window.__qaTransport.pending().length === 1);
        await page.evaluate(() => window.__qaTransport.release());
        await page.waitForSelector('#parent-form [name="answer"]');
        const rerender = await page.evaluate(() => {
          const qa = window.__qaSheetScrim; qa.rerenderObserver.disconnect();
          return { current: qa.read(), frames: qa.rerenderFrames };
        });
        const rerendered = rerender.current; evidence.rerendered = rerendered; evidence.rerenderFrames = rerender.frames;
        assert.equal(rerendered.opacity, held.opacity, 'rerendering does not flash or restart the held midpoint');
        assert.ok(rerender.frames.length > 0, 'the real challenge response displayed the PIN field before paint');
        for (const frame of [...rerender.frames, rerendered]) {
          immediate(frame);
          assert.equal(frame.opacity, held.opacity, 'every rerender keeps the held scrim midpoint before paint');
          assert.equal(frame.edge.shadow, held.edge.shadow, 'every rerender keeps the held top-strip midpoint before paint');
        }
      }
      await Q.home(page);
    }
  });
  await check('The PIN scrim fades after the full-screen custom award editor has settled', async () => {
    await openAward();
    if (await page.$('#award-options')) {
      await click(page, a('points-new'));
      await page.waitForSelector('#editor-form [name="name"]', { visible: true });
    }
    await B.fillForm(page, { name: '合成完整编辑加分', points: 3, reason: '完整编辑后首次核对' });
    await B.delay(220);
    const editor = await page.$eval('.sheet[data-form-kind="points"]', sheet => ({
      top: sheet.getBoundingClientRect().top, height: sheet.getBoundingClientRect().height, viewport: innerHeight,
      edge: getComputedStyle(document.querySelector('.sheet-status-edge')).display
    }));
    assert.equal(editor.top, 0); assert.equal(editor.height, editor.viewport); assert.equal(editor.edge, 'none');
    const opening = await open(Q.save, '.ledger-award-dialog');
    const evidence = { name: 'custom-pin', editor, ...opening, samples: [] }; report.sheetScrim.push(evidence);
    await page.waitForSelector('#parent-form [name="answer"]'); immediate(opening.first);
    assert.ok(opening.timing, 'entering verification after a settled full-screen editor starts a new fade');
    assert.equal(opening.first.opacity, 0, 'a newly visible PIN scrim starts transparent');
    assert.ok(opening.timing.duration >= 80 && opening.timing.duration <= 120);
    for (const time of [0, opening.timing.duration / 2, opening.timing.duration]) {
      const measured = await sample(time); evidence.samples.push({ time, ...measured }); immediate(measured);
      assert.ok(Math.abs(measured.opacity - time / opening.timing.duration) <= .001,
        'the PIN scrim progresses at the sampled animation time: ' + JSON.stringify({ time, measured }));
    }
    await Q.shot(page, 'phone-scrim-custom-pin-complete'); await Q.home(page);
  });
  await check('Opening scrims interpolate at quarter frames without CSS custom-property registration', async () => {
    const registrationsRemoved = await page.evaluate(() => {
      let count = 0;
      for (const sheet of document.styleSheets) {
        for (let index = sheet.cssRules.length - 1; index >= 0; index--) {
          if (sheet.cssRules[index].cssText.startsWith('@property ')) {
            sheet.deleteRule(index); count++;
          }
        }
      }
      return count;
    });
    const opening = await open(a('jump-rewards'), '.ledger-gift-sheet');
    const evidence = { name: 'unregistered', registrationsRemoved, ...opening, samples: [] }; report.sheetScrim.push(evidence);
    assert.ok(opening.timing, 'the legacy-capability simulation still has a scrim entrance'); immediate(opening.first);
    const duration = opening.timing.duration;
    for (const time of [0, duration / 4, duration * .49, duration / 2, duration * .75, duration]) {
      const measured = await sample(time); evidence.samples.push({ time, ...measured }); immediate(measured);
      assert.ok(Math.abs(measured.opacity - time / duration) <= .001,
        'without registration the scrim interpolates rather than jumping at 50%: ' + JSON.stringify({ time, measured }));
    }
    await Q.shot(page, 'phone-scrim-without-registration-complete'); await Q.home(page);
  });
  await check('Reduced motion and desktop preserve an immediate fully painted scrim', async () => {
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true);
    await selectBrush();
    const reduced = await open(Q.save, '.ledger-award-dialog'); report.sheetScrim.push({ name: 'reduced-motion', ...reduced });
    immediate(reduced.first); assert.equal(reduced.timing, null); assert.equal(reduced.first.opacity, 1);
    await Q.home(page);
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
    await metrics(page, 1024, 768, 1024, 768);
    await selectBrush();
    const desktop = await open(Q.save, '.ledger-award-dialog'); report.sheetScrim.push({ name: 'desktop', ...desktop });
    immediate(desktop.first, false); assert.equal(desktop.timing, null); assert.equal(desktop.first.opacity, 1);
    assert.equal(desktop.first.edge.visible, false, 'the mobile sampling edge remains absent on desktop');
    await Q.home(page);
    assert.deepEqual(await sql(), before, 'opening and cancelling these dialogs preserves stored family data');
    assert.deepEqual(await snapshot(page), before.state);
    assert.deepEqual(env.calls.slice(marker).filter(call => !['GET', 'HEAD'].includes(call.method)).map(call => call.path),
      Array(4).fill('/api/parent/challenge'), 'each submitted editor requests a challenge, and cancellations never verify or write an award');
  });
}
async function landscape() {
  await check('A phone first loaded in landscape still starts with points and keeps it when rotated', async () => {
    const before = await sql(), marker = env.calls.length;
    await mode('points'); await noPetRenderer(); await pointsControls();
    await Q.shot(page, 'phone-landscape-points-default');
    await metrics(page, 390, 844, 390, 844); await mode('points');
    await reload(); await mode('points'); await noPetRenderer();
    assert.equal(await preference(page), null); assert.deepEqual(await preferenceWrites(page), []);
    await unchanged(before, marker, 'initial landscape classification');
  });
}
async function tablet() {
  await check('An iPad opens on points and keeps the points home during rotation', async () => {
    const before = await sql(), marker = env.calls.length;
    await mode('points'); await noPetRenderer();
    assert.equal(await preference(page), null);
    await Q.shot(page, 'ipad-points-default');
    await metrics(page, 1024, 768, 1024, 768); await mode('points'); await noPetRenderer();
    await metrics(page, 390, 844, 768, 1024); await mode('points'); await noPetRenderer();
    assert.deepEqual(await preferenceWrites(page), []);
    await metrics(page, 768, 1024, 768, 1024); await reload();
    await mode('points'); await noPetRenderer();
    await unchanged(before, marker, 'iPad points home and rotation');
  });
}
async function preferences() {
  await check('The SaaS preferences expose no local home-view default and keep the points home', async () => {
    const before = await sql(), marker = env.calls.length;
    await mode('points');
    await click(page, a('preferences'));
    assert.equal(await page.$('.home-mode-switch'), null, 'SaaS still hides the view switch inside preferences');
    assert.equal(await page.$(a('home-default')), null, 'SaaS has no local home-view default action');
    assert.equal(await page.$(a('home-auto')), null, 'SaaS has no automatic home-view selection action');
    await click(page, '.sheet-header ' + a('form-close')); await mode('points');
    assert.equal(await preference(page), null); assert.deepEqual(await preferenceWrites(page), []);
    await reload(); await mode('points'); await noPetRenderer();
    await unchanged(before, marker, 'SaaS home view has no local default');
  });
  const other = await env.newPage({ width: 768, height: 1024, controlledClock: true });
  await metrics(other, 768, 1024, 768, 1024);
  await other.goto(env.origin, { waitUntil: 'load' }); await Q.waitView(other, 'login');
  await Q.login(other, email, Q.PASSWORD, familyId); await Q.ready(other, familyId); await Q.home(other);
  await check('The same family on another SaaS device also opens on the points home', async () => {
    const before = await sql(), marker = env.calls.length;
    await mode('points', other); assert.equal(await preference(other), null, 'the other device has no local home preference');
    await reload(other); await mode('points', other); await noPetRenderer(other);
    await reload(); await mode('points'); await noPetRenderer();
    await unchanged(before, marker, 'second SaaS device home view', other);
    await unchanged(before, marker, 'first SaaS device home view');
    const events = await other.evaluate(() => window.__qaStorage.events.filter(row => row.op === 'set'));
    assert.ok(events.every(row => row.key === 'ttjf-saas-auth-change-v1'), 'SaaS stores no home-view preference');
  });
}
async function storage() {
  await check('Blocked browser storage still permits the SaaS points home on every load', async () => {
    const before = await sql(), marker = env.calls.length;
    await mode('points'); await noPetRenderer();
    await reload(); await mode('points'); await noPetRenderer();
    await unchanged(before, marker, 'unavailable preference storage');
  });
}
async function sync() {
  let sequence = 0;
  // The signed-in owner is a SaaS parent, so the server applies parent awards
  // directly. Only the legacy app used a PIN challenge here.
  async function remoteAction(target, input) {
    const before = await env.api(target, '/api/state');
    assert.equal(before.status, 200);
    const action = { ...input, id: 'device-home-sync-' + (++sequence) };
    const saved = await env.api(target, '/api/action', 'POST', { revision: before.body.revision, action });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    return saved.body;
  }
  const week = '[data-testid="home-week-summary"]';
  const readCategories = () => page.$eval('#main .points-trend', root => [...root.querySelectorAll('[data-action="home-category"]')].map(button => {
    const value = button.querySelector('.cat-bar-val b, .other-cat-val b, strong');
    return [button.dataset.id, value ? value.textContent.trim() + ' 分' : ''];
  }));
  const daySummary = index => week + ' .points-summary-day:nth-child(' + index + ') > summary';
  const readSummary = () => page.$eval(week, root => {
    const number = node => Number(node.textContent.match(/\d+/)[0]);
    return {
      stats: [...root.querySelectorAll('.points-summary-stats > div > strong')].map(number),
      days: [...root.querySelectorAll('.points-summary-day')].map(day => ({
        date: day.querySelector('.points-day-summary b').textContent,
        count: number(day.querySelector('.points-day-summary > span:nth-child(2)')),
        points: number(day.querySelector('.points-day-summary > strong')),
        open: day.tagName === 'DETAILS' ? day.open : null,
        records: [...day.querySelectorAll('.points-detail-records > li')].map(row => ({
          name: row.querySelector('strong').textContent, reason: row.querySelector('.points-week-record-reason')?.textContent || '',
          time: row.querySelector('time').textContent, points: number(row.querySelector('b'))
        }))
      })),
      behaviors: [...root.querySelectorAll('.points-summary-behaviors > li')].map(row => ({
        name: row.querySelector('strong').textContent,
        count: number(row.querySelector('b')), points: number(row.querySelector('span:last-child > small'))
      }))
    };
  });
  const readPosition = () => page.evaluate(() => ({
    form: window.FamilyDemo.getUI().form,
    focusedDate: document.activeElement?.matches('.points-summary-day > summary')
      ? document.activeElement.querySelector('b').textContent : null,
    scrollTop: document.querySelector('.sheet-body').scrollTop
  }));
  Q.report.boundaries.push('The sync case submits a real API award from a second isolated browser session, then waits for the normal five-second browser poll; it does not inject a state, a response, or a refresh event.');
  await check('An open seven-day summary follows a remote award through polling and preserves expanded dates, focus and scroll', async () => {
    await remoteAction(page, { type: 'points.add', name: '合成昨天已完成', categoryId: 'study', points: 3, reason: '保留昨天展开的明细' });
    await env.setClock(Date.parse('2026-11-20T04:30:00Z'));
    await remoteAction(page, { type: 'points.add', name: '合成今天已完成', categoryId: 'habits', points: 5, reason: '保留今天关闭的明细' });
    await reload();
    const other = await env.newPage({ width: 390, height: 844, controlledClock: true });
    await other.goto(env.origin, { waitUntil: 'load' }); await Q.waitView(other, 'login');
    await Q.login(other, email, Q.PASSWORD, familyId); await Q.ready(other, familyId);
    assert.notEqual(other.browserContext(), page.browserContext(), 'the remote endpoint has an independent login session');
    const originalCategories = await readCategories();
    assert.deepEqual(originalCategories, [['habits', '5 分'], ['study', '3 分']]);
    await click(page, a('home-week')); await page.waitForSelector(week);
    const baseline = await readSummary();
    assert.deepEqual(baseline.stats, [8, 2, 2, 4]);
    assert.deepEqual(baseline.days.slice(0, 2).map(day => [day.date, day.open]), [['11月20日', true], ['11月19日', false]]);
    await click(page, a('week-cat-sort', 'count'));
    await click(page, a('week-cat-zeros'));
    await click(page, week + ' ' + a('week-tab', 'daily'));
    await click(page, daySummary(1)); await click(page, daySummary(2));
    await page.setViewport({ width: 390, height: 480 });
    await page.$eval('.sheet-body', body => { body.scrollTop = Math.min(96, body.scrollHeight - body.clientHeight); });
    const before = await readSummary(), position = await readPosition(), beforeUI = await ui(page);
    assert.deepEqual(before.days.slice(0, 2).map(day => day.open), [false, true]);
    assert.equal(position.focusedDate, '11月19日', 'a real summary activation keeps keyboard focus on the selected date');
    assert.ok(position.scrollTop > 0, 'the summary has a nonzero scroll position to preserve');
    const responses = [], reads = [];
    const receive = response => {
      if (new URL(response.url()).pathname !== '/api/state' || response.request().method() !== 'GET') return;
      reads.push(response.json().then(body => responses.push({ status: response.status(), revision: body.revision,
        familyId: body.familyId, hasRemoteAward: body.state?.points.some(row => row.name === '合成远端轮询加分') || false })));
    };
    page.on('response', receive);
    try {
      const saved = await remoteAction(other, { type: 'points.add', name: '合成远端轮询加分', categoryId: 'study', points: 7,
        reason: '另一台设备刚完成的鼓励', at: '2026-11-20T04:29:00.000Z' });
      assert.equal(saved.revision, beforeUI.revision + 1);
      await page.waitForFunction(expected => window.FamilyDemo.getUI().revision === expected &&
        window.FamilyDemo.getState().points.some(row => row.name === '合成远端轮询加分'), { timeout: 8000, polling: 50 }, saved.revision);
      await Promise.all(reads);
      const after = await readSummary(), afterPosition = await readPosition(), receivedUI = await ui(page);
      report.sync = { before, position, after, afterPosition, responses, beforeRevision: beforeUI.revision,
        remoteRevision: saved.revision, receivedRevision: receivedUI.revision,
        receivedInLedger: (await snapshot(page)).points.some(row => row.name === '合成远端轮询加分') };
      progress('Remote award received by the open summary');
      await Q.shot(page, 'sync-open-summary-after-poll');
      assert.ok(responses.some(row => row.status === 200 && row.familyId === familyId && row.revision === saved.revision && row.hasRemoteAward),
        'the real browser poll receives the committed award and its exact family revision');
      assert.equal(afterPosition.form, 'homeWeek', 'the same summary stays open without closing or reopening');
      assert.ok(await page.$('[data-action="week-cat-sort"][data-id="count"][aria-checked="true"]'));
      assert.ok(await page.$('[data-action="week-cat-zeros"][aria-checked="true"]'));
      assert.deepEqual(after.stats, [15, 3, 2, 5], 'the open summary displays the new earned points, award count and active days');
      assert.deepEqual(after.days.slice(0, 2).map(day => [day.date, day.count, day.points]),
        [['11月20日', 2, 12], ['11月19日', 1, 3]], 'the open summary updates its actual per-day totals');
      assert.deepEqual(after.days[0].records.find(row => row.name === '合成远端轮询加分'),
        { name: '合成远端轮询加分', reason: '另一台设备刚完成的鼓励', time: '12:29', points: 7 });
      assert.deepEqual(after.behaviors.find(row => row.name === '合成远端轮询加分'),
        { name: '合成远端轮询加分', count: 1, points: 7 }, 'the open behavior ranking includes the new award');
      assert.deepEqual(after.days.map(day => [day.date, day.open]), before.days.map(day => [day.date, day.open]),
        'polling preserves the user-selected expanded and collapsed dates');
      assert.equal(afterPosition.focusedDate, position.focusedDate, 'polling keeps keyboard focus on the selected date');
      assert.ok(Math.abs(afterPosition.scrollTop - position.scrollTop) <= 1, 'polling preserves the summary scroll position');
      await page.setViewport({ width: 390, height: 844 });
      await Q.home(page); await mode('points');
      const updatedCategories = await readCategories();
      assert.deepEqual(updatedCategories, [['study', '10 分'], ['habits', '5 分']]);
      report.sync.categories = { before: originalCategories, after: updatedCategories };
      assert.deepEqual(await sql(), { revision: saved.revision, state: saved.state }, 'reading the open summary does not create any extra family write');
    } finally { page.off('response', receive); }
  });
}
// The SaaS product hides the points/companion switch, but the legacy single-family
// app still ships that behavior. Keep real legacy coverage in this same entry so
// revising the test for SaaS does not silently delete the older view contract.
async function legacyViews() {
  legacyBrowser = await B.launch();
  legacyEnv = await B.createEnvironment(legacyBrowser);
  const target = await legacyEnv.newPage({ width: 390, height: 844 });
  Q.active(target);
  try {
    await target.goto(legacyEnv.url, { waitUntil: 'load' }); await B.connected(target);
    await check('The legacy app keeps the points/companion switch and honors an explicit device default', async () => {
      assert.equal(await target.evaluate(() => window.__TTJF_SAAS__ === true), false, 'this group runs the legacy application');
      await mode('points', target);
      assert.equal(await target.$eval('.home-mode-switch', node => getComputedStyle(node).display !== 'none'), true,
        'the legacy home shows the view switch');
      assert.equal(await preference(target), null);
      const before = legacyEnv.requests.length;
      await Q.shot(target, 'legacy-points-view-switch');
      await B.homeView(target, 'companion'); await mode('companion', target);
      assert.ok(await target.$('[data-home-mode="companion"] .credit-card'), 'the legacy companion home renders its growth dashboard');
      assert.equal(await target.$('[data-home-mode="companion"] [data-partner-game]'), null, 'the legacy companion home is not the SaaS partner game');
      await Q.shot(target, 'legacy-companion-view');
      await B.homeView(target, 'points'); await mode('points', target);
      await B.homeView(target, 'companion'); await mode('companion', target);
      await click(target, a('preferences')); await click(target, a('home-default'));
      await click(target, '.sheet-header ' + a('form-close'));
      assert.equal(await preference(target), 'companion', 'saving the current view writes the explicit local default');
      await target.reload({ waitUntil: 'load' }); await B.connected(target); await mode('companion', target);
      await click(target, a('preferences')); await click(target, a('home-auto'));
      await click(target, '.sheet-header ' + a('form-close'));
      assert.equal(await preference(target), null, 'restoring automatic selection clears the local default');
      await target.reload({ waitUntil: 'load' }); await B.connected(target); await mode('points', target);
      const wide = await legacyEnv.newPage({ width: 1024, height: 768 });
      await wide.goto(legacyEnv.url, { waitUntil: 'load' }); await B.connected(wide);
      await mode('companion', wide);
      assert.equal(await preference(wide), null, 'the wide default is selected automatically, not persisted');
      await wide.close();
      assert.deepEqual(legacyEnv.errors, [], 'no uncaught browser errors in the legacy pass');
      assert.equal(legacyEnv.requests.length, before, 'view switches and local defaults never mutate the family');
      report.legacyViews = { switch: ['points', 'companion'], explicitDefault: 'companion', restoredAuto: true, wideAutomatic: 'companion' };
    });
  } finally {
    if (legacyEnv) { await legacyEnv.close().catch(() => {}); legacyEnv = null; }
    if (legacyBrowser) { await legacyBrowser.close().catch(() => {}); legacyBrowser = null; }
  }
}
async function run() {
  Q.report.boundaries.push('Device home tests use isolated desktop Chromium contexts and explicit viewport/screen metrics; physical iPad/Safari and OS rotation remain unverified.');
  let deadline;
  try {
    await Promise.race([(async () => {
      await setup();
      await ({ phone, 'phone-award': phoneAward, 'phone-award-draft': phoneAwardDraft, 'phone-scrim': phoneScrim, 'desktop-screen': phone, 'phone-landscape': landscape, tablet, preferences, storage, sync })[CASE]();
      if (CASE === 'phone') await legacyViews();
      assert.deepEqual(Q.report.pageErrors, []);
      assert.deepEqual(hashes(), report.sourceHashes, 'sources changed during device-home evidence run');
      progress('Case complete');
    })(), new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('device-home group exceeded 60 seconds')), 60000); })]);
  } finally { clearTimeout(deadline); }
}
Q.execute(run);
