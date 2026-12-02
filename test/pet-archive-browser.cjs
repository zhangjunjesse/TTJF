'use strict';

// Real SaaS coverage for old records that are still reachable from Settings.
// PET_ARCHIVE_CASE=scope|portraits; PET_HOME_CASE=scope delegates here as well.
// The removed 3D home gallery is tested in the real legacy app, never invented
// as a hidden SaaS test mode.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Q = require('./saas-browser.cjs');
const { B, M, action: a, click, ui } = Q;
const CASE = process.env.PET_ARCHIVE_CASE || 'scope';
assert.ok(['scope', 'portraits'].includes(CASE));
const WIDTH = Number(process.env.PET_HOME_WIDTH || 390), HEIGHT = Number(process.env.PET_HOME_HEIGHT || (WIDTH >= 700 ? 1024 : 844));
const SOURCES = ['test/pet-archive-browser.cjs', 'app.js', 'farm-ui.js', 'world-ui.js', 'farm-world.css', 'model.js', 'saas-client.js',
  'partner-game.js'];
const hashes = () => Object.fromEntries(SOURCES.map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(path.join(Q.ROOT, file))).digest('hex')]));
const report = Q.report.petArchive = { case: CASE, sourceHashes: hashes(), observations: [] };
let env, page, familyId, sequence = 0;
const email = 'pet-archive-' + CASE + '-' + Q.RUN + '@example.test';
function progress(message) {
  fs.mkdirSync(Q.OUT, { recursive: true });
  fs.writeFileSync(path.join(Q.OUT, 'pet-archive-progress.json'), JSON.stringify({ at: new Date().toISOString(), message, report, checks: Q.report.checks }, null, 2) + '\n');
}
async function check(label, fn) { progress(label); await Q.check(label, fn); progress('Completed: ' + label); }
const stored = async (id = familyId) => (await env.database.query('SELECT revision,state FROM saas_families WHERE id=$1', [id])).rows[0];
async function fixture(action, protect = false) {
  const before = (await env.api(page, '/api/state')).body;
  const command = { revision: before.revision, action: { ...action, id: 'archive-fixture-' + (++sequence) } };
  if (protect) {
    const challenge = await env.api(page, '/api/parent/challenge', 'POST', command);
    assert.equal(challenge.status, 200, JSON.stringify(challenge.body));
    const verified = await env.api(page, '/api/parent/verify', 'POST', { challengeId: challenge.body.challengeId, answer: Q.PIN });
    assert.equal(verified.status, 200, JSON.stringify(verified.body)); command.grant = verified.body.grant;
  }
  const saved = await env.api(page, '/api/action', 'POST', command);
  assert.equal(saved.status, 200, JSON.stringify(saved.body)); return saved.body;
}
async function refresh() {
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => { const status = FamilySaas.status(); return status.ready || status.view === 'families'; });
  if ((await Q.status(page)).view === 'families') await click(page, Q.sa('select-family', familyId));
  await Q.ready(page, familyId); await Q.home(page);
}
async function archive() {
  await Q.home(page); await B.homeView(page, 'points');
  await click(page, a('preferences')); await click(page, a('pet-hub'));
  await page.waitForFunction(() => FamilyDemo.getUI().form === 'petHub');
  assert.match(await page.$eval('.sheet-header', node => node.textContent), /伙伴档案/);
  assert.equal(await page.$('.partner-game-frame'), null, 'the archive opens without a game frame');
  for (const selector of [a('pet-growth'), a('pet-config')]) {
    const targets = await B.reachable(page, selector);
    assert.ok(targets.every(target => target.width >= 47.9 && target.height >= 47.9), '48px archived record action: ' + selector);
  }
}
async function identity(name, kind, stock) {
  assert.match(await page.$eval('[data-item-id="snack"] p', node => node.textContent), new RegExp('库存 ' + stock + ' 件'));
  await click(page, a('pet-config'));
  assert.equal(await page.$eval('[name="petName"]', node => node.value), name);
  assert.equal(await page.$eval(a('pet-kind', kind), node => node.getAttribute('aria-pressed')), 'true');
  await B.closeSheet(page);
  await page.waitForFunction(() => FamilyDemo.getUI().form === 'petHub');
}
async function noUnintendedWrites(marker) {
  const writes = env.calls.slice(marker).filter(call => call.path === '/api/action' ||
    (call.path.startsWith('/api/parent/') && !(call.path === '/api/parent/device' && call.method === 'GET')));
  assert.deepEqual(writes, [], 'archive reads, navigation and cancelled settings never submit business actions or authorizations');
}
async function setup() {
  Q.phase('pet-archive-' + CASE); progress('Creating real isolated SaaS fixture');
  env = await Q.initialize(); page = await env.newPage({ width: WIDTH, height: HEIGHT }); Q.active(page); page.setDefaultTimeout(6000);
  if (CASE === 'portraits') await page.evaluateOnNewDocument(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (name, ...args) { return /webgl/i.test(name) ? null : getContext.call(this, name, ...args); };
  });
  const headers = await Q.signInFixture(page, email);
  familyId = await Q.fixtureFamily(headers, '合成档案甲', '合成档案甲宝');
  await page.goto(env.origin, { waitUntil: 'domcontentloaded' });
  await Q.ready(page, familyId); await Q.pointsHome(page);
}
async function portraits() {
  await check('The accessible SaaS archive shows all five growth portraits and both pet choices without WebGL or state writes', async () => {
    const before = await stored(), marker = env.calls.length;
    await archive();
    const care = a('farm-pet-play', 'feed');
    await click(page, care);
    const reaction = await ui(page);
    assert.equal(reaction.form, 'petHub'); assert.equal(reaction.petReaction, 'feed');
    assert.match(await page.$eval('#toast', node => node.textContent), /真好吃/);
    assert.equal(await page.$('[data-partner-game]'), null);
    assert.deepEqual(await stored(), before); await noUnintendedWrites(marker);
    await page.waitForFunction(() => FamilyDemo.getUI().petReaction === 'idle');
    await click(page, a('pet-growth'));
    const pictures = await page.$$eval('.journey-pet img', async images => {
      await Promise.all(images.map(image => image.decode()));
      return images.map(image => image.currentSrc.split('/').pop());
    });
    assert.deepEqual(pictures, M.growthStages('plant').map(stage => 'bud-' + stage.stage + '.webp'));
    await B.closeSheet(page); await click(page, a('pet-config'));
    await page.waitForFunction(() => {
      const image = document.querySelector('[data-action="pet-kind"][data-id="plant"] img');
      return image && image.naturalWidth > 0 && image.currentSrc.endsWith('/bud-1.webp');
    });
    assert.ok(await page.$('[data-action="pet-kind"][data-id="capybara"] svg'));
    await B.closeSheet(page); await Q.home(page);
    assert.deepEqual(await stored(), before); await noUnintendedWrites(marker);
    await Q.shot(page, 'archive-static-growth-settings'); report.observations.push({ portraits: pictures });
  });
}
async function scope() {
  await fixture({ type: 'parent.setup', method: 'pin', pin: Q.PIN, confirmPin: Q.PIN });
  await fixture({ type: 'points.add', name: '合成档案记录', points: 40, reason: '' }, true);
  await fixture({ type: 'pet.buy', itemId: 'snack', quantity: 2, expectedPoints: 6 }, true);
  await fixture({ type: 'pet.configure', kind: 'plant', name: '档案甲芽' });
  await fixture({ type: 'farm.start' }); await fixture({ type: 'farm.harvest' });
  await refresh();
  const first = await stored(), firstId = familyId;
  await check('An existing owner can read archived pet stock and the original farm, then return without spending points', async () => {
    const marker = env.calls.length;
    await archive(); await identity('档案甲芽', 'plant', 2);
    const link = '.legacy-farm-entry ' + a('farm-open');
    await B.reachable(page, link); await click(page, link);
    await page.waitForFunction(() => FamilyDemo.getUI().form === 'farm' && FamilyDemo.getUI().farmStatus.initialized);
    assert.equal((await ui(page)).farmStatus.inventory.carrot, 3);
    await click(page, a('farm-tab', 'collection'));
    const crop = await page.$eval('.farm-basket .farm-crop-count', node => ({ text: node.textContent, count: Number(node.querySelector('strong').textContent) }));
    assert.match(crop.text, /萝卜/); assert.equal(crop.count, 3, 'the real old farm inventory is visible through its collection tab');
    await B.closeSheet(page);
    await page.waitForFunction(() => ['petHub', 'preferences'].includes(FamilyDemo.getUI().form));
    await Q.home(page);
    assert.deepEqual(await stored(), first); await noUnintendedWrites(marker);
    await Q.shot(page, 'old-farm-archive-return');
  });
  await check('Family switches expose only that family’s displayed pet, stock and archived navigation', async () => {
    familyId = await Q.createFamily(page, '合成档案乙', '合成档案乙宝');
    await fixture({ type: 'pet.configure', kind: 'capybara', name: '档案乙团' }); await refresh();
    const second = await stored(), marker = env.calls.length;
    await archive(); await identity('档案乙团', 'capybara', 0);
    const yard = '.legacy-farm-entry ' + a('farm-open');
    await B.reachable(page, yard);
    assert.equal((await ui(page)).farmStatus.initialized, false);
    await click(page, yard);
    await page.waitForSelector('.sheet ' + a('farm-start'), { visible: true });
    await B.closeSheet(page);
    assert.equal((await ui(page)).farmRender.previewStage, null);
    await Q.home(page); await B.reachable(page, '.bottom-nav [data-action="nav"]');
    const secondId = familyId;
    familyId = firstId; await Q.switchFamily(page, firstId); await archive(); await identity('档案甲芽', 'plant', 2);
    assert.ok(await page.$('.legacy-farm-entry')); assert.equal((await ui(page)).farmRender.previewStage, null);
    assert.deepEqual(await stored(firstId), first); assert.deepEqual(await stored(secondId), second);
    await Q.logout(page); await Q.assertCleared(page, ['合成档案甲宝', '合成档案乙宝', '档案甲芽', '档案乙团']);
    await Q.login(page, email, Q.PASSWORD, firstId); await Q.ready(page, firstId); await archive(); await identity('档案甲芽', 'plant', 2);
    assert.equal((await ui(page)).farmRender.previewStage, null);
    assert.deepEqual(await stored(firstId), first); assert.deepEqual(await stored(secondId), second); await noUnintendedWrites(marker);
    report.observations.push({ firstId, secondId, firstPet: first.state.pet, secondPet: second.state.pet, stock: [2, 0] });
    await Q.shot(page, 'archive-scope-restored-current-family');
  });
}
async function run() {
  Q.report.boundaries.push('Archived pet records use real SaaS, verified synthetic accounts and temporary SQLite. The 3D home gallery has separate coverage in the legacy app.');
  await setup(); await ({ scope, portraits })[CASE](); assert.deepEqual(Q.report.pageErrors, []);
  assert.deepEqual(hashes(), report.sourceHashes, 'sources changed during archived-record evidence'); progress('Case complete');
}
Q.execute(run);
