'use strict';

// Short, isolated gift checks. Uses no real family or production service.
// Each GIFT_ROUND_CASE runs one isolated gift scenario.
// GIFT_ROUND_SNAPSHOT=1 explicitly reuses a frozen frontend during parallel UI work.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const stage = process.env.GIFT_ROUND_STAGE || 'final';
const selected = process.env.GIFT_ROUND_CASE || 'catalog';
const useSnapshot = process.env.GIFT_ROUND_SNAPSHOT === '1';
const reducedMotion = process.env.GIFT_ROUND_REDUCED_MOTION === '1';
assert.ok(['baseline', 'final'].includes(stage));
assert.ok(['catalog', 'cancel', 'flow', 'celebration', 'direct', 'direct-trusted', 'direct-pending', 'direct-race', 'direct-price', 'direct-renamed', 'direct-repriced', 'direct-double', 'direct-detail'].includes(selected));
const STATIC_ROOT = path.join(ROOT, 'data', 'ui-home-visual', 'gift-round', 'final', 'static-root');
const staticManifest = path.join(STATIC_ROOT, 'snapshot.json');
if (useSnapshot && !fs.existsSync(staticManifest)) {
  // Freeze public frontend files once, while the root agent continues unrelated
  // home layout edits. All three final cases serve the exact same snapshot.
  fs.mkdirSync(STATIC_ROOT, { recursive: true });
  const publicFiles = fs.readdirSync(ROOT, { withFileTypes: true }).filter(entry => entry.isFile() && /\.(?:html|css|js|webmanifest)$/.test(entry.name)).map(entry => entry.name);
  const sourceHashes = Object.fromEntries(publicFiles.map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, file))).digest('hex')]));
  for (const file of publicFiles) fs.copyFileSync(path.join(ROOT, file), path.join(STATIC_ROOT, file));
  fs.cpSync(path.join(ROOT, 'assets'), path.join(STATIC_ROOT, 'assets'), { recursive: true });
  for (const file of publicFiles) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(STATIC_ROOT, file))).digest('hex'), sourceHashes[file], 'Snapshot source changed while copying: ' + file);
  fs.writeFileSync(staticManifest, JSON.stringify({ createdAt: new Date().toISOString(), sourceRoot: ROOT, publicFiles, sourceHashes }, null, 2) + '\n');
  console.log('Frozen public static frontend: ' + STATIC_ROOT);
}
const SOURCE_ROOT = useSnapshot ? STATIC_ROOT : ROOT;
const outputRoot = process.env.TEST_ARTIFACT_DIR ? path.resolve(process.env.TEST_ARTIFACT_DIR) : path.join(ROOT, 'data', 'ui-home-visual', 'gift-round');
const OUT = path.join(outputRoot, stage, selected + (reducedMotion ? '-reduced' : ''));
fs.mkdirSync(OUT, { recursive: true });
// Keep earlier evidence when a visual correction causes this short group to rerun.
const previousFile = path.join(OUT, 'results.json');
if (fs.existsSync(previousFile)) {
  const previous = JSON.parse(fs.readFileSync(previousFile, 'utf8'));
  const archive = path.join(OUT, 'attempts', previous.startedAt.replace(/[^0-9]/g, ''));
  fs.mkdirSync(archive, { recursive: true });
  const previousFiles = ['results.json', 'seed-state.json', 'run.log', ...previous.screenshots.map(item => path.basename(item.file))];
  for (const name of new Set(previousFiles)) if (fs.existsSync(path.join(OUT, name))) fs.copyFileSync(path.join(OUT, name), path.join(archive, name));
}
process.env.TEST_ARTIFACT_DIR = path.join(OUT, 'fixture');
const Q = require('./saas-browser.cjs');
const { B, M, PIN, click, action: a } = Q;
const SAVE = '.sheet button.sheet-save[type="submit"][form="editor-form"]';
const NOW = Date.parse('2026-11-23T12:30:00Z');
const files = ['app.js', 'home-points.js', 'home-points.css', 'styles.css', 'farm-world.css', 'index.html', 'saas-client.js'];
const hashes = (directory = SOURCE_ROOT) => Object.fromEntries(files.map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(path.join(directory, file))).digest('hex')]));
const report = { stage, case: selected, reducedMotion, command: 'GIFT_ROUND_STAGE=' + stage + ' GIFT_ROUND_CASE=' + selected + (reducedMotion ? ' GIFT_ROUND_REDUCED_MOTION=1' : '') + (useSnapshot ? ' GIFT_ROUND_SNAPSHOT=1' : '') + ' node test/gift-round-browser.cjs',
  status: 'running', startedAt: new Date().toISOString(), viewport: { width: 390, height: 700 },
  isolation: 'Synthetic family in a fresh temporary SQLite file and ephemeral loopback SaaS; no real records or external mail.',
  boundary: '390x700 Chromium CSS content viewport; native phone/iPad/Safari and safe areas are not verified.',
  sourceRoot: SOURCE_ROOT, sourceHashes: hashes(), liveSourceHashes: hashes(ROOT), screenshots: [], checks: [], steps: [] };
Q.report.command = report.command;
Q.report.nodeCommand = 'node test/gift-round-browser.cjs';
Q.report.boundaries.push(report.isolation, report.boundary);
function persist() { fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(report, null, 2) + '\n'); }
function progress(message) {
  const line = new Date().toISOString() + ' ' + message;
  report.steps.push(line); fs.appendFileSync(path.join(OUT, 'run.log'), line + '\n'); persist(); console.log(line);
}
let env, page, familyId, sequence = 0;
async function shot(name) {
  await page.evaluate(async () => { if (document.fonts) await document.fonts.ready; });
  const file = path.join(OUT, name + '.png');
  await page.screenshot({ path: file, fullPage: false });
  report.screenshots.push({ name, file }); persist();
}
async function sql() { return (await env.database.query('SELECT revision,state FROM saas_families WHERE id=$1', [familyId])).rows[0]; }
async function reloadHome() {
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => { const s = window.FamilySaas?.status(); return s && (s.ready || s.view === 'families'); });
  if ((await Q.status(page)).view === 'families') await click(page, Q.sa('select-family', familyId));
  await Q.ready(page, familyId); await Q.home(page); await B.homeView(page, 'points');
}
async function fixtureAction(input, protectedAction = true) {
  const current = await env.api(page, '/api/state'); assert.equal(current.status, 200);
  const action = { ...input, id: 'gift-round-' + (++sequence) };
  let grant;
  if (protectedAction) {
    const challenge = await env.api(page, '/api/parent/challenge', 'POST', { revision: current.body.revision, action });
    assert.equal(challenge.status, 200, JSON.stringify(challenge.body));
    const verified = await env.api(page, '/api/parent/verify', 'POST', { challengeId: challenge.body.challengeId, answer: PIN });
    assert.equal(verified.status, 200, JSON.stringify(verified.body)); grant = verified.body.grant;
  }
  const result = await env.api(page, '/api/action', 'POST', { revision: current.body.revision, action, grant });
  assert.equal(result.status, 200, JSON.stringify(result.body));
}
async function setup() {
  Q.phase('gift-round-' + stage + '-' + selected); progress('Creating isolated SaaS/SQLite fixture');
  env = await Q.initialize(useSnapshot ? { staticRoot: STATIC_ROOT } : undefined); env.clock(NOW);
  page = await env.newPage({ width: 390, height: 700, controlledClock: true }); Q.active(page); page.setDefaultTimeout(7000);
  if (reducedMotion) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  report.browserVersion = await page.browser().version();
  const session = await page.createCDPSession();
  await session.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 700, deviceScaleFactor: 1, mobile: false, screenWidth: 390, screenHeight: 700 });
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await Q.registerAndVerify(page, 'gift-round-' + Q.RUN + '@example.test');
  familyId = await Q.createFamily(page, '合成视觉核对家庭', '小宝');
  if (selected === 'catalog' && stage === 'final') await Q.check('A new family can open the first gift editor from the empty catalog', async () => {
    const before = await sql();
    await click(page, a('jump-rewards'));
    assert.match(await page.$eval('.sheet-body', node => node.innerText), /还没有礼品/);
    assert.equal(await page.$('.sheet-body ' + a('redeem')), null);
    await shot('00-empty-catalog');
    await click(page, '.sheet-body ' + a('reward-new'));
    await page.waitForSelector('#editor-form [name="name"]', { visible: true });
    await Q.home(page);
    assert.deepEqual(await sql(), before);
  });
  await fixtureAction({ type: 'parent.setup', method: 'pin', pin: PIN, confirmPin: PIN }, false);
  progress('Synthetic account, family and parent PIN ready');
  const pencil = { id: 'gift-round-pencil', name: '彩色铅笔', points: 8, category: 'daily', enabled: true, icon: 'pencil' };
  if (selected === 'catalog' && stage === 'final') await Q.check('Disabled gifts stay out of the picker and can be managed', async () => {
    await fixtureAction({ type: 'reward.save', reward: { ...pencil, enabled: false } });
    await reloadHome(); await click(page, a('jump-rewards'));
    assert.match(await page.$eval('.sheet-body', node => node.innerText), /还没有启用的礼品/);
    assert.equal(await page.$(a('redeem', pencil.id)), null);
    await click(page, '.sheet-body ' + a('reward-list'));
    assert.match(await page.$eval(a('reward-edit', pencil.id), node => node.innerText), /已停用/);
    await Q.home(page);
  });
  const habits = [['阅读十分钟', '安静读完了一本故事书'], ['整理书包', '主动把学习用品放整齐'], ['按时起床', '闹钟响后自己起床'], ['主动分享', '把喜欢的玩具分享给朋友']];
  const visualHistory = !selected.startsWith('direct');
  if (visualHistory) {
    for (let i = 0; i < habits.length; i++) await fixtureAction({ type: 'pointItem.save', item: { id: 'visual-habit-' + i, name: habits[i][0], reason: habits[i][1], points: 2, enabled: true } });
    for (let days = 5; days >= 1; days--) {
      env.clock(NOW - days * 86400000);
      await fixtureAction({ type: 'points.add', name: habits[days % habits.length][0], points: 1, reason: '完成一个小进步' });
    }
    env.clock(NOW);
    for (let i = 0; i < habits.length; i++) await fixtureAction({ type: 'points.add', itemId: 'visual-habit-' + i, reason: habits[i][1], at: new Date(NOW - (3 - i) * 3600000).toISOString() });
  } else {
    await fixtureAction({ type: 'points.add', name: '阅读十分钟', points: 13 });
  }
  await fixtureAction({ type: 'reward.save', reward: pencil });
  await fixtureAction({ type: 'reward.save', reward: { id: 'gift-round-book', name: '故事绘本', points: 20, category: 'daily', enabled: true, icon: 'pencil' } });
  progress('Synthetic points and two gift prices saved');
  await reloadHome();
  assert.deepEqual(M.totals(await Q.snapshot(page)), { earned: 13, spent: 0, available: 13 });
  report.seed = { childName: '小宝', totals: { earned: 13, spent: 0, available: 13 }, historyCount: visualHistory ? 9 : 1, habits: visualHistory ? habits.map(row => row[0]) : [], rewards: [{ id: 'gift-round-pencil', name: '彩色铅笔', points: 8 }, { id: 'gift-round-book', name: '故事绘本', points: 20 }] };
  if (stage === 'final' && visualHistory) {
    const baseline = path.join(ROOT, 'data', 'ui-home-visual', 'gift-round', 'baseline', 'catalog', 'results.json');
    if (fs.existsSync(baseline)) {
      const original = JSON.parse(fs.readFileSync(baseline, 'utf8'));
      assert.equal(original.status, 'passed', 'The comparison baseline passed');
      assert.deepEqual(report.seed, original.seed, 'Final capture uses identical synthetic names, history, prices and balances');
      report.baseline = baseline;
    }
  }
  fs.writeFileSync(path.join(OUT, 'seed-state.json'), JSON.stringify(await Q.snapshot(page), null, 2) + '\n');
  progress('Fixture ready: 13 earned / 13 available; affordable 8 and unaffordable 20');
}
async function openCatalog() { await Q.home(page); await click(page, a('jump-rewards')); await page.waitForSelector('.reward-card', { visible: true }); await B.delay(100); }
async function checkPageEdge(name, expectedForm) {
  if (stage !== 'final') return null;
  const edge = await page.evaluate(name => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    const rgba = value => {
      if (!value || !CSS.supports('color', value)) throw new Error('Invalid page-edge color: ' + value);
      context.clearRect(0, 0, 1, 1); context.fillStyle = value; context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    };
    const header = document.querySelector('.app-shell > .home-header');
    const sheet = document.querySelector('.sheet'), backdrop = document.querySelector('.sheet-overlay > .sheet-backdrop');
    const rect = sheet && sheet.getBoundingClientRect();
    return { name, viewport: { width: innerWidth, height: innerHeight },
      theme: rgba(document.querySelector('meta[name="theme-color"]')?.content),
      html: rgba(getComputedStyle(document.documentElement).backgroundColor), body: rgba(getComputedStyle(document.body).backgroundColor),
      header: rgba(getComputedStyle(header).backgroundColor), headerBottom: header.getBoundingClientRect().bottom,
      backdrop: backdrop ? rgba(getComputedStyle(backdrop).backgroundColor) : null,
      form: sheet ? sheet.getAttribute('data-form-kind') : null,
      sheet: rect ? { top: rect.top, bottom: rect.bottom, height: rect.height } : null };
  }, name);
  (report.pageEdges || (report.pageEdges = [])).push(edge); persist();
  assert.deepEqual(edge.viewport, { width: 390, height: 700 }, name + ': uses the phone viewport');
  assert.equal(edge.form, expectedForm, name + ': expected sheet remains open');
  assert.equal(edge.header[3], 255, name + ': home header is opaque');
  if (expectedForm) {
    assert.ok(edge.backdrop && edge.backdrop[3] > 0 && edge.backdrop[3] < 255, name + ': backdrop dims the home');
    assert.ok(edge.sheet.height < edge.viewport.height * .8 && edge.sheet.top > edge.headerBottom, name + ': sheet keeps the upper home visible');
    assert.ok(Math.abs(edge.sheet.bottom - edge.viewport.height) <= 1, name + ': sheet stays flush with the bottom');
  } else {
    assert.equal(edge.sheet, null, name + ': final sheet is closed');
    assert.equal(edge.backdrop, null, name + ': no backdrop remains on home');
  }
  const alpha = edge.backdrop ? edge.backdrop[3] / 255 : 0;
  const expected = edge.header.slice(0, 3).map((channel, i) => Math.round(channel * (1 - alpha) + (edge.backdrop ? edge.backdrop[i] * alpha : 0)));
  for (const source of ['theme', 'html', 'body']) {
    assert.equal(edge[source][3], 255, name + ': ' + source + ' edge color is opaque');
    assert.deepEqual(edge[source], edge.theme, name + ': ' + source + ' matches the normalized theme color');
    assert.ok(expected.every((channel, i) => Math.abs(edge[source][i] - channel) <= 2), name + ': ' + source + ' matches header plus backdrop: ' + JSON.stringify({ actual: edge[source], expected }));
  }
  return edge;
}
async function catalog() {
  await Q.check('Gift catalog and cancellable details accurately show balance and cost without writes', async () => {
    const before = await sql(), marker = env.calls.length;
    const homeEdge = await checkPageEdge('home', null);
    await shot('01-home'); await openCatalog(); await checkPageEdge('catalog', 'rewards');
    report.catalog = await page.$eval('.sheet', node => ({ text: node.innerText, width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height }));
    assert.match(report.catalog.text, /13/); assert.match(report.catalog.text, /彩色铅笔/); assert.match(report.catalog.text, /故事绘本/);
    for (const [id, points] of [['gift-round-pencil', 8], ['gift-round-book', 20]]) {
      assert.match(await page.$eval(a('redeem', id), node => (node.closest('.gift-choice-row') || node).innerText), new RegExp(String(points)));
    }
    if (stage === 'final') {
      assert.match(await page.$eval(a('gift-redeem-now', 'gift-round-pencil'), node => node.innerText), /兑 · 8 分/);
      assert.equal(await page.$(a('gift-redeem-now', 'gift-round-book')), null);
    }
    await shot('02-catalog');
    await click(page, a('redeem', 'gift-round-book'));
    report.unaffordable = await page.$eval('.sheet', node => node.innerText);
    assert.equal(await page.$eval(SAVE, node => node.disabled), true);
    assert.match(report.unaffordable, /20/); assert.match(report.unaffordable, /13/);
    if (stage === 'final') {
      assert.match(report.unaffordable, /还差\s*7\s*分/);
      assert.equal(await page.$eval(a('gift-redeem-now'), node => node.disabled), true);
    }
    await checkPageEdge('unaffordable-detail', 'request');
    await shot('03-unaffordable');
    await click(page, '.sheet-header ' + a('form-close'));
    await checkPageEdge('back-from-unaffordable', 'rewards');
    if ((await Q.ui(page)).form !== 'rewards') await openCatalog();
    await click(page, a('redeem', 'gift-round-pencil'));
    report.affordable = await page.$eval('.sheet', node => node.innerText);
    assert.equal(await page.$eval(SAVE, node => node.disabled), false);
    assert.match(report.affordable, /8/); assert.match(report.affordable, /13/); assert.match(report.affordable, /5/);
    await checkPageEdge('affordable-detail', 'request');
    await shot('04-affordable');
    await click(page, '.sheet-header ' + a('form-close'));
    await checkPageEdge('back-from-affordable', 'rewards');
    if (stage === 'final') {
      await click(page, a('reward-filter', 'weekend'));
      assert.match(await page.$eval('.sheet-body', node => node.innerText), /这个类别还没有礼品/);
      await click(page, '.gift-empty ' + a('reward-filter', 'all'));
      await page.waitForSelector(a('redeem', 'gift-round-pencil'), { visible: true });
      await click(page, a('reward-filter', 'weekend'));
      await click(page, '.sheet-header ' + a('form-close'));
      const restoredEdge = await checkPageEdge('home-restored', null);
      for (const source of ['theme', 'html', 'body']) assert.deepEqual(restoredEdge[source], homeEdge[source], source + ' returns to its original home color');
      await openCatalog();
      assert.ok(await Q.visible(page, a('redeem', 'gift-round-pencil')), 'Opening the catalog from home again shows all enabled gifts');
      report.checks.push('Phone theme-color, html and body stay opaque and match the header/backdrop composite through catalog, both details and return; bottom sheets preserve the upper home; closing restores the original home colors');
    }
    assert.deepEqual(await sql(), before, 'Catalog and cancelled detail leave SQLite unchanged');
    assert.deepEqual(env.calls.slice(marker).filter(call => !['GET', 'HEAD'].includes(call.method)), [], 'Catalog and cancellation make no mutations');
    report.checks.push('Home -> catalog shows 13 available, cost 8 and cost 20; insufficient gift cannot submit; affordable gift previews 5 remaining; both cancel with no API mutations or SQLite changes');
    progress('Catalog baseline/checkpoint screenshots saved');
  });
  if (stage === 'final') await Q.check('Full-screen assistant restores the light phone edge and returns to the dimmed catalog', async () => {
    await openCatalog();
    await click(page, '.sheet-header ' + a('assistant-open'));
    await page.waitForFunction(() => FamilyAssistantPanel.getState().loaded && FamilyAssistantPanel.isOpen());
    assert.deepEqual(await page.evaluate(() => ({
      theme: document.querySelector('meta[name="theme-color"]').content,
      root: getComputedStyle(document.documentElement).backgroundColor
    })), { theme: '#fdfdfb', root: 'rgb(253, 253, 251)' });
    await click(page, 'button[data-assistant-action="close"]');
    await checkPageEdge('back-from-assistant', 'rewards');
  });
}
async function cancel() {
  await Q.check('One click cancels the freshly submitted request in the same catalog and permits a deliberate new request', async () => {
    await openCatalog();
    const before = await sql(), marker = env.calls.length;
    await click(page, a('redeem', 'gift-round-pencil')); await click(page, SAVE); await Q.settled(page);
    assert.equal((await Q.ui(page)).form, 'rewards', 'A submitted request returns directly to its catalog');
    const pending = (await sql()).state.requests.find(row => row.status === 'pending'); assert.ok(pending);
    assert.deepEqual(M.totals((await sql()).state), M.totals(before.state), 'Request does not debit points');
    await shot('05-request-pending');
    await click(page, a('redemption-cancel', pending.id)); await Q.settled(page);
    const cancelled = await sql();
    assert.equal(cancelled.state.requests.find(row => row.id === pending.id).status, 'cancelled', 'The first cancel click persists immediately');
    assert.equal(cancelled.state.redemptions.length, 0);
    assert.deepEqual(M.totals(cancelled.state), M.totals(before.state));
    assert.equal((await Q.ui(page)).auth, false, 'Cancellation needs no parent verification');
    assert.equal(await page.$(a('redemption-cancel', pending.id)), null, 'Cancelled pending strip disappears in the same catalog');
    await shot('06-request-cancelled');
    await click(page, a('redeem', 'gift-round-pencil')); await click(page, SAVE); await Q.settled(page);
    const retried = await sql();
    assert.equal(retried.state.requests.filter(row => row.status === 'pending').length, 1);
    assert.notEqual(retried.state.requests.find(row => row.status === 'pending').id, pending.id);
    assert.equal(retried.state.redemptions.length, 0);
    assert.deepEqual(M.totals(retried.state), M.totals(before.state));
    await shot('07-request-retried');
    const actions = env.calls.slice(marker).filter(call => call.path === '/api/action' && call.action);
    assert.equal(actions.filter(call => call.action.type === 'redemption.request').length, 2, 'Two deliberate submissions make two requests');
    assert.equal(actions.filter(call => call.action.type === 'redemption.cancel').length, 1, 'One click makes one cancellation');
    assert.equal(env.calls.slice(marker).filter(call => call.path === '/api/parent/challenge').length, 0);
    report.operations = actions.map(call => call.action);
    report.checks.push('Submit request, remain in the same catalog, cancel with one click and no parent challenge, then request again; no redemptions and balance stays 13');
    progress('Same-catalog one-click cancellation and deliberate resubmission passed');
  });
}
async function observeGiftFeedback() {
  await page.evaluate(() => {
    const notice = document.getElementById('toast');
    const feedback = window.__giftFeedback = { appearances: 0, animations: [] };
    new MutationObserver(mutations => {
      for (const change of mutations) for (const node of change.addedNodes) {
        if (node.nodeType === 1 && node.matches('.gift-receipt-mark')) feedback.appearances++;
      }
    }).observe(notice, { childList: true });
    notice.addEventListener('animationstart', event => feedback.animations.push(event.animationName));
  });
}
const pencilId = 'gift-round-pencil';
const quickPencil = a('gift-redeem-now', pencilId);
const pinAnswer = '#parent-form [name="answer"]';
async function trustDevice() {
  const result = await env.api(page, '/api/parent/device', 'POST', { enabled: true, credential: PIN });
  assert.equal(result.status, 200); assert.equal(result.body.enabled, true);
}
async function observeClicks() {
  await page.evaluate(() => {
    window.giftClicks = [];
    document.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (button) window.giftClicks.push({ action: button.dataset.action || button.type, label: button.innerText.trim(), trusted: event.isTrusted, pointer: event.pointerType, x: event.clientX, y: event.clientY });
    }, true);
  });
}
async function direct() {
  const trusted = selected === 'direct-trusted', matching = selected === 'direct-pending';
  if (trusted) await trustDevice();
  if (matching) await fixtureAction({ type: 'redemption.request', rewardId: pencilId }, false);
  if (selected === 'direct') {
    await fixtureAction({ type: 'reward.save', reward: { id: 'gift-stickers', name: '贴纸', points: 2, category: 'daily', enabled: true } });
    await fixtureAction({ type: 'redemption.request', rewardId: 'gift-stickers' }, false);
  }
  await reloadHome(); await observeGiftFeedback(); await observeClicks();
  const before = await sql(), marker = env.calls.length, payloads = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/action' || request.method() !== 'POST') return;
    const { action } = JSON.parse(request.postData());
    payloads.push({ type: action.type, id: action.id, expectedPoints: action.expectedPoints, requestId: action.requestId, rewardId: action.rewardId });
  });
  await Q.check('Two actual clicks from the points home commit on a trusted device or open PIN for that gift', async () => {
    assert.ok(await Q.visible(page, '[data-home-mode="points"] ' + a('jump-rewards')));
    await click(page, a('jump-rewards'));
    assert.equal(await page.$eval(quickPencil, node => node.innerText), '兑 · 8 分');
    await shot('01-catalog'); await click(page, quickPencil);
    report.mouseEvents = await page.evaluate(() => window.giftClicks.slice());
    assert.deepEqual(report.mouseEvents.map(event => event.action), ['jump-rewards', 'gift-redeem-now']);
    assert.ok(report.mouseEvents.every(event => event.trusted && event.pointer === 'mouse'));
    if (!trusted) {
      await page.waitForSelector(pinAnswer, { visible: true });
      assert.equal((await Q.ui(page)).authPhase, 'verify');
      assert.match(await page.$eval('#parent-form', node => node.innerText), /彩色铅笔/);
      if (!matching) {
        await click(page, a('parent-cancel'));
        assert.equal((await Q.ui(page)).form, 'rewards'); assert.deepEqual(await sql(), before);
        assert.equal(await page.evaluate(() => window.__giftFeedback.appearances), 0);
        await click(page, quickPencil); await page.waitForSelector(pinAnswer, { visible: true });
        await B.fill(page, pinAnswer, '111111'); await click(page, Q.parentSubmit);
        await page.waitForSelector('#parent-error:not([hidden])', { visible: true });
      }
      assert.deepEqual(await sql(), before);
      assert.equal(await page.evaluate(() => window.__giftFeedback.appearances), 0);
      await shot('02-direct-authorization'); await B.fill(page, pinAnswer, PIN); await click(page, Q.parentSubmit);
    }
    await page.waitForSelector('#toast.gift-receipt', { visible: true });
    const after = await sql(), record = after.state.redemptions[0];
    assert.equal(after.revision, before.revision + 1);
    assert.deepEqual(M.totals(after.state), { earned: 13, spent: 8, available: 5 });
    assert.equal(after.state.redemptions.length, 1); assert.equal(record.rewardId, pencilId); assert.equal(record.points, 8);
    if (matching) {
      assert.equal(after.state.requests.length, 1); assert.equal(after.state.requests[0].status, 'approved');
      assert.equal(after.state.requests[0].redemptionId, record.id);
    } else assert.deepEqual(after.state.requests, before.state.requests);
    const writes = env.calls.slice(marker).filter(call => call.path === '/api/action');
    assert.deepEqual(writes.map(call => call.action.type), [matching ? 'redemption.approve' : 'reward.redeem']);
    assert.equal(writes[0].action.hasGrant, !trusted);
    assert.equal(env.calls.slice(marker).some(call => call.path === '/api/parent/challenge'), !trusted);
    assert.deepEqual(payloads.map(action => [action.type, action.expectedPoints, action.requestId || action.rewardId]), [[writes[0].action.type, 8, matching ? before.state.requests[0].id : pencilId]]);
    const receipts = (await env.database.query('SELECT action_id,revision FROM saas_action_receipts WHERE family_id=$1 AND action_id=$2', [familyId, payloads[0].id])).rows;
    assert.equal(receipts.length, 1); assert.equal(receipts[0].revision, after.revision);
    assert.equal(record.id, 'redeem-' + receipts[0].action_id);
    report.sqlite = { beforeRevision: before.revision, afterRevision: after.revision, beforeTotals: M.totals(before.state), totals: M.totals(after.state), redemptions: after.state.redemptions, requests: after.state.requests, actionReceipts: receipts };
    report.actions = payloads; report.receiptText = await page.$eval('#toast', node => node.innerText);
    assert.match(report.receiptText, /彩色铅笔/); assert.match(report.receiptText, /扣\s*8\s*分，剩\s*5\s*分/);
    assert.equal(await page.evaluate(() => window.__giftFeedback.appearances), 1);
    if (trusted) assert.equal(await page.evaluate(() => window.giftClicks.length), 2);
    assert.equal((await Q.ui(page)).form, 'rewards');
    await shot('03-direct-receipt'); await reloadHome();
    assert.equal(await page.$('#toast.gift-receipt'), null); assert.deepEqual(await sql(), after);
    assert.equal(await page.$eval('[data-testid="available-points"]', node => Number(node.textContent)), 5);
    report.finalTotals = M.totals(after.state);
    progress('Priced catalog button committed once; checked actual mouse clicks, family ledger, action receipt and reload');
  });
}
async function directRace() {
  await Q.check('An approval settled by another parent cannot become a second direct debit', async () => {
    await fixtureAction({ type: 'points.add', name: '额外积分', points: 8 });
    await fixtureAction({ type: 'redemption.request', rewardId: 'gift-round-pencil' }, false);
    await reloadHome(); await openCatalog(); await observeGiftFeedback();
    await click(page, quickPencil);
    const answer = '#parent-form [name="answer"]';
    await page.waitForSelector(answer, { visible: true });
    const requestId = (await sql()).state.requests.find(row => row.status === 'pending').id;
    await fixtureAction({ type: 'redemption.approve', requestId, expectedPoints: 8 });
    const committed = await sql();
    assert.equal(M.totals(committed.state).available, 13, 'A second purchase would still be affordable');
    await B.fill(page, answer, PIN); await click(page, Q.parentSubmit);
    await page.waitForFunction(() => !FamilyDemo.getUI().auth);
    assert.equal((await Q.ui(page)).form, 'rewards');
    assert.match(await page.$eval('#form-error', node => node.innerText), /记录已更新/);
    assert.equal(await page.evaluate(() => window.__giftFeedback.appearances), 0);
    assert.deepEqual(await sql(), committed); assert.equal(committed.state.redemptions.length, 1);
  });
}
async function changedRequest(name) {
  await fixtureAction({ type: 'redemption.request', rewardId: pencilId }, false);
  await fixtureAction({ type: 'reward.save', reward: { id: pencilId, name, points: 11 } });
  await reloadHome(); await openCatalog();
  return sql();
}
async function directRenamed() {
  await Q.check('A renamed gift cannot inherit the old approval and can be requested again', async () => {
    const before = await changedRequest('篮球');
    const requestId = before.state.requests[0].id;
    const strip = await page.$eval('.request-strip', node => node.innerText);
    assert.match(strip, /彩色铅笔\s*8 分/);
    assert.doesNotMatch(strip, /篮球/);
    assert.equal(await page.$(a('redemption-approve', requestId)), null);
    assert.equal(await page.$eval(quickPencil, node => node.dataset.requestId), '');
    const challenge = await env.api(page, '/api/parent/challenge', 'POST', { revision: before.revision,
      action: { id: 'stale-gift', type: 'redemption.approve', requestId, expectedPoints: 11 } });
    assert.equal(challenge.status, 400);
    assert.deepEqual(await sql(), before);
    await click(page, a('redemption-cancel', requestId)); await Q.settled(page);
    await click(page, a('redeem', pencilId)); await click(page, SAVE); await Q.settled(page);
    const after = await sql();
    assert.deepEqual(after.state.requests.map(row => [row.name, row.points, row.status]),
      [['彩色铅笔', 8, 'cancelled'], ['篮球', 11, 'pending']]);
    assert.deepEqual(M.totals(after.state), M.totals(before.state));
  });
}
async function directRepriced() {
  await Q.check('A price change shows both totals before approving the original gift', async () => {
    const before = await changedRequest('彩色铅笔');
    const requestId = before.state.requests[0].id;
    for (const selector of ['.request-strip', '.sheet-body']) {
      if (selector === '.sheet-body') await click(page, a('redemption-approve', requestId));
      const text = await page.$eval(selector, node => node.innerText);
      assert.match(text, /申请时.*8 分.*本次.*11 分/);
    }
    await click(page, SAVE);
    await B.fill(page, pinAnswer, PIN); await click(page, Q.parentSubmit);
    await page.waitForSelector('#toast.gift-receipt', { visible: true });
    const {state} = await sql();
    assert.equal(state.requests[0].points, 8);
    assert.equal(state.requests[0].redemptionId, state.redemptions[0].id);
    assert.equal(state.redemptions[0].name, '彩色铅笔');
    assert.equal(M.totals(state).spent, 11);
  });
}
async function directPrice() {
  await Q.check('The price shown in the row is the only price authorized by its click', async () => {
    await trustDevice(); await reloadHome(); await openCatalog(); await observeGiftFeedback();
    assert.equal(await page.$eval(quickPencil, node => node.innerText), '兑 · 8 分');
    const gift = (await sql()).state.rewards.find(item => item.id === pencilId);
    await fixtureAction({ type: 'reward.save', reward: { ...gift, points: 11 } });
    const repriced = await sql();
    await click(page, quickPencil);
    await page.waitForFunction(selector => document.querySelector(selector)?.innerText === '兑 · 11 分', {}, quickPencil);
    assert.deepEqual(await sql(), repriced); assert.equal(await page.evaluate(() => window.__giftFeedback.appearances), 0);
    await click(page, quickPencil); await page.waitForSelector('#toast.gift-receipt', { visible: true });
    assert.deepEqual(M.totals((await sql()).state), { earned: 13, spent: 11, available: 2 });
    assert.match(await page.$eval('#toast', node => node.innerText), /扣 11 分，剩 2 分/);
  });
}
async function directDouble() {
  await Q.check('A rapid second mouse tap cannot double-spend; a later deliberate second gift is available in the same row', async () => {
    await trustDevice(); await fixtureAction({ type: 'points.add', name: '两份礼品', points: 8 });
    await reloadHome(); await openCatalog(); await observeGiftFeedback();
    const before = await sql(), marker = env.calls.length;
    const point = await page.$eval(quickPencil, node => {
      node.scrollIntoView({ block: 'nearest' }); const rect = node.getBoundingClientRect(); return [rect.x + rect.width / 2, rect.y + rect.height / 2];
    });
    await page.mouse.click(...point);
    await page.mouse.click(...point, { count: 1, clickCount: 2 });
    await page.waitForSelector('#toast.gift-receipt', { visible: true });
    const first = await sql();
    assert.deepEqual(M.totals(first.state), { earned: 21, spent: 8, available: 13 });
    assert.equal(first.state.redemptions.length, 1); assert.equal(first.revision, before.revision + 1);
    await page.waitForFunction(selector => document.querySelector(selector)?.innerText === '再兑 · 8 分', {}, quickPencil);
    assert.equal(await page.evaluate(() => window.__giftFeedback.appearances), 1);
    await click(page, quickPencil);
    await page.waitForFunction(() => window.__giftFeedback.appearances === 2);
    const second = await sql(); assert.deepEqual(M.totals(second.state), { earned: 21, spent: 16, available: 5 });
    assert.equal(second.state.redemptions.length, 2); assert.equal(second.revision, before.revision + 2);
    assert.equal(new Set(second.state.redemptions.map(row => row.id)).size, 2);
    const writes = env.calls.slice(marker).filter(call => call.path === '/api/action');
    assert.equal(writes.length, 2); assert.ok(writes.every(row => row.action.type === 'reward.redeem'));
    await page.waitForFunction(selector => !document.querySelector(selector), {}, quickPencil);
    assert.match(await page.$eval(a('redeem', pencilId), node => node.innerText), /还差\s*3\s*分/);
    await reloadHome(); assert.deepEqual(await sql(), second);
    report.purchases = [first, second].map(result => ({ revision: result.revision, totals: M.totals(result.state), receipts: result.state.redemptions.map(row => row.id) }));
  });
}
async function directDetail() {
  await Q.check('The gift title opens a read-only detail; the child can apply and the parent can fulfill that request in one explicit click', async () => {
    await trustDevice(); await reloadHome(); await openCatalog(); await observeGiftFeedback();
    const before = await sql(), marker = env.calls.length;
    await click(page, a('redeem', pencilId));
    assert.equal(await page.$eval(SAVE, node => node.innerText), '提交申请，稍后由家长确认');
    assert.deepEqual(await sql(), before); assert.equal(await page.evaluate(() => window.__giftFeedback.appearances), 0);
    await click(page, SAVE); await Q.settled(page);
    const applied = await sql();
    assert.deepEqual(M.totals(applied.state), M.totals(before.state));
    assert.equal(applied.state.requests[0].status, 'pending'); assert.equal(applied.state.redemptions.length, 0);
    await click(page, a('redeem', pencilId)); assert.equal(await page.$eval(SAVE, node => node.disabled), true);
    await click(page, quickPencil); await page.waitForSelector('#toast.gift-receipt', { visible: true });
    const approved = await sql();
    assert.equal(approved.state.requests[0].redemptionId, approved.state.redemptions[0].id);
    assert.deepEqual(M.totals(approved.state), { earned: 13, spent: 8, available: 5 });
    assert.equal(env.calls.slice(marker).some(row => row.path === '/api/parent/challenge'), false);
  });
}
async function flow() {
  const dropResponse = selected === 'flow';
  await Q.check(dropResponse ? 'One gift request and parent-approved debit survive a lost success response' : 'One approved gift produces an accessible receipt and a single celebration', async () => {
    await openCatalog();
    if (stage === 'final') await observeGiftFeedback();
    const before = await sql(), marker = env.calls.length;
    await click(page, a('redeem', 'gift-round-pencil')); await click(page, SAVE); await Q.settled(page);
    const requested = await sql();
    assert.equal(requested.state.requests.filter(row => row.status === 'pending').length, 1);
    assert.deepEqual(M.totals(requested.state), M.totals(before.state), 'Request does not debit points');
    await openCatalog(); await shot('05-request-pending');
    const requestId = requested.state.requests.find(row => row.status === 'pending').id;
    await click(page, a('redemption-approve', requestId)); await shot('06-parent-review');
    await click(page, SAVE); await page.waitForSelector('#parent-form [name="answer"]', { visible: true });
    if (stage === 'final') {
      await B.fill(page, '#parent-form [name="answer"]', '111111');
      await click(page, Q.parentSubmit);
      await page.waitForSelector('#parent-error:not([hidden])', { visible: true });
      assert.deepEqual(M.totals((await sql()).state), M.totals(before.state));
      assert.equal(await page.evaluate(() => window.__giftFeedback.appearances), 0, 'Request and unsuccessful verification show no celebration');
    }
    await B.fill(page, '#parent-form [name="answer"]', PIN);
    await shot('07-parent-pin');
    if (dropResponse) await page.evaluate(() => {
      const nativeSend = XMLHttpRequest.prototype.send; let armed = true;
      XMLHttpRequest.prototype.send = function () {
        if (armed && this.__qaPath === '/api/action') {
          armed = false; const xhr = this, onload = xhr.onload;
          xhr.onload = function (event) {
            if (xhr.status === 200) { window.__giftLostResponse = true; xhr.ontimeout(); }
            else onload.call(xhr, event);
          };
        }
        return nativeSend.apply(this, arguments);
      };
    });
    await B.click(page, Q.parentSubmit, { clickCount: 2 });
    await page.waitForFunction(() => { const s = window.FamilyDemo.getUI(); return !s.auth && !s.pending; });
    await Q.settled(page);
    if (dropResponse) assert.equal(await page.evaluate(() => window.__giftLostResponse), true, 'Success response is genuinely discarded after server commit');
    const after = await sql();
    assert.deepEqual(M.totals(after.state), { earned: 13, spent: 8, available: 5 });
    assert.equal(after.state.redemptions.filter(row => row.rewardId === 'gift-round-pencil').length, 1);
    assert.equal(after.state.requests.find(row => row.id === requestId).status, 'approved');
    assert.deepEqual(await Q.snapshot(page), after.state, 'The family sees the committed ledger');
    const actions = env.calls.slice(marker).filter(call => call.path === '/api/action' && call.action);
    report.operations = actions.map(call => call.action);
    assert.equal(actions.filter(call => call.action.type === 'redemption.request').length, 1);
    assert.equal(actions.filter(call => call.action.type === 'redemption.approve').length, 1);
    report.receiptText = await page.$eval('#toast', node => node.innerText);
    assert.match(report.receiptText, /彩色铅笔/);
    assert.match(report.receiptText, /扣\s*8\s*分/);
    assert.match(report.receiptText, /剩\s*5\s*分/);
    if (stage === 'final') {
      if (!reducedMotion) await page.waitForFunction(() => window.__giftFeedback.animations.length > 0);
      const receipt = await page.$eval('#toast', node => ({ role: node.getAttribute('role'), pointer: getComputedStyle(node).pointerEvents,
        finiteMotion: Array.from(node.querySelectorAll('svg')).every(mark => getComputedStyle(mark).animationIterationCount === '1' && parseFloat(getComputedStyle(mark).animationDuration) <= 1),
        animations: Array.from(node.querySelectorAll('svg')).map(mark => getComputedStyle(mark).animationName) }));
      assert.equal(receipt.role, 'status'); assert.equal(receipt.pointer, 'none'); assert.ok(receipt.finiteMotion);
      assert.equal(receipt.animations.some(name => name !== 'none'), !reducedMotion);
      report.receipt = receipt;
    }
    await shot('08-final-receipt');
    if (stage === 'final') {
      const first = await page.evaluate(() => window.__giftFeedback);
      assert.equal(first.appearances, 1);
      const approval = actions.find(call => call.action.type === 'redemption.approve').action;
      const replay = await env.api(page, '/api/action', 'POST', { revision: requested.revision,
        action: { type: approval.type, id: approval.id, requestId, expectedPoints: 8, note: '' } });
      assert.equal(replay.status, 200); assert.deepEqual(await sql(), after, 'An exact replay keeps the ledger unchanged');
      await click(page, a('rewards-history'));
      assert.equal((await Q.ui(page)).form, 'records', 'History opens while the gift is still on screen');
      await Q.home(page); await openCatalog();
      assert.deepEqual(await page.evaluate(() => window.__giftFeedback), first, 'Redraws, navigation and replay keep the same celebration');
    }
    await page.waitForFunction(() => !document.getElementById('toast')?.textContent.trim(), { timeout: 6000 });
    await openCatalog(); await click(page, a('rewards-history'));
    const recordText = await page.$eval('.record-list', node => node.innerText);
    assert.match(recordText, /彩色铅笔/); assert.match(recordText, /8/);
    report.finalReceiptText = recordText; await shot('09-final-history');
    await Q.home(page); await B.homeView(page, 'points');
    assert.equal(await page.$eval('[data-testid="earned-points"]', node => Number(node.textContent)), 13);
    assert.equal(await page.$eval('[data-testid="available-points"]', node => Number(node.textContent)), 5);
    await shot('10-home-after-debit');
    report.finalTotals = M.totals(after.state); report.finalState = after.state;
    report.checks.push('Request keeps balance 13; parent double-submit approves and debits exactly 8 once; one receipt in history; home keeps 13 earned / 5 available');
    if (dropResponse) report.checks.push('A discarded success response reconciles against the committed gift');
    progress(dropResponse ? 'Recovered approval and one receipt confirmed' : 'Approved gift, one debit and one receipt confirmed');
  });
}
persist();
Q.execute(async () => {
  await setup(); await ({ catalog, cancel, flow, celebration: flow, direct, 'direct-trusted': direct, 'direct-pending': direct, 'direct-race': directRace, 'direct-price': directPrice, 'direct-renamed': directRenamed, 'direct-repriced': directRepriced, 'direct-double': directDouble, 'direct-detail': directDetail })[selected]();
  assert.deepEqual(Q.report.pageErrors, []); report.checks.push('No uncaught browser errors');
  report.finalSourceHashes = hashes(); report.sourceStable = JSON.stringify(report.sourceHashes) === JSON.stringify(report.finalSourceHashes);
  report.finalLiveSourceHashes = hashes(ROOT);
  report.liveSourceChanges = files.filter(file => report.liveSourceHashes[file] !== report.finalLiveSourceHashes[file]);
  assert.ok(report.sourceStable, 'Measured source files changed during the check');
}).then(() => {
  report.status = Q.report.result; report.finishedAt = new Date().toISOString(); report.errors = Q.report.failed;
  report.fixtureReport = path.join(Q.OUT, 'report.json'); persist(); progress('Finished: ' + report.status);
}).catch(error => { report.status = 'failed'; report.error = error.stack; persist(); fs.appendFileSync(path.join(OUT, 'run.log'), error.stack + '\n'); console.error(error); process.exitCode = 1; });
