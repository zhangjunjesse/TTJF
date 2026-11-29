'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Q = require('./saas-browser.cjs');

const CASE = process.env.PARTNER_OPERATOR_CASE || 'empty';
const operator = 'partner-operator@example.test';
const route = '/operator/partner-games';
const api = '/api/operator/partner-games';
const sample = { id: 'fixture-page', title: '目录测试页', entry: '/games/fixture-page/index.html' };

async function accountPage(env, email, createFamily = false) {
  const page = await env.newPage({ width: 390, height: 844 });
  const headers = await Q.signInFixture(page, email);
  if (createFamily) await Q.fixtureFamily(headers, '普通家庭', '合成孩子');
  page.setDefaultTimeout(6000);
  Q.active(page);
  return page;
}

async function openOperator(page, env) {
  const [response, document] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === api),
    page.goto(env.origin + route, { waitUntil: 'load' })
  ]);
  assert.equal(document.status(), 200); assert.equal(response.status(), 200);
  await page.waitForSelector('#operator-controls', { visible: true });
  assert.match(await page.$eval('#operator-account', node => node.textContent), /partner-operator@example\.test/);
  return response.json();
}

async function empty(env) {
  const regular = await accountPage(env, 'partner-member@example.test', true);
  await Q.check('The operator page still requires an authorized account', async () => {
    const denied = await regular.goto(env.origin + route, { waitUntil: 'load' });
    assert.equal(denied.status(), 403);
    assert.equal(await regular.$('#game-form'), null);
  });
  const page = await accountPage(env, operator);
  await Q.check('The authorized operator sees an empty catalog and can return to the family app', async () => {
    const before = await openOperator(page, env);
    assert.equal(before.game, null); assert.deepEqual(before.games, []);
    assert.equal(await page.$eval('#current-game', node => node.textContent), '暂无');
    assert.match(await page.$eval('#operator-status', node => node.textContent), /暂无可选择的游戏/);
    assert.equal(await Q.visible(page, '#game-form'), false);
    assert.equal(await page.$('input[name="game"], #seed-options, #preview-frame iframe'), null);
    assert.equal(await page.$eval('#save-game', node => node.disabled), true);
    assert.equal(await page.$eval('#preview-game', node => node.disabled), true);
    assert.deepEqual(env.calls.filter(call => call.path === api && call.method !== 'GET'), []);
    for (const width of [390, 1100]) {
      await page.setViewport({ width, height: 844, deviceScaleFactor: 1 });
      await Q.B.bounded(page, 'operator empty catalog');
      await Q.B.reachable(page, '.back-link');
      await Q.shot(page, 'operator-empty-' + width);
    }
    await Q.click(page, '.back-link');
    await Q.waitView(page, 'onboarding');
  });
}

function writeSampleRoot(directory) {
  for (const file of fs.readdirSync(Q.ROOT)) {
    if (/\.(?:html|css|js|webmanifest)$/.test(file)) fs.copyFileSync(path.join(Q.ROOT, file), path.join(directory, file));
  }
  fs.cpSync(path.join(Q.ROOT, 'assets'), path.join(directory, 'assets'), { recursive: true });
  const target = path.join(directory, sample.entry.slice(1));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>目录测试页</title>
    <button id="play">接一颗星星</button><output id="score">0</output>
    <script>let score = 0; document.getElementById('play').onclick = () => {
      document.getElementById('score').textContent = ++score;
    };</script></html>`);
}

async function catalog(env) {
  const page = await accountPage(env, operator);
  await Q.check('An operator can preview and then publish an entry from a temporary catalog', async () => {
    const initial = await openOperator(page, env);
    assert.deepEqual(initial.games, [sample]); assert.equal(initial.game, null);
    await Q.click(page, 'input[name="game"][value="fixture-page"]');
    await Q.click(page, '#preview-game');
    const iframe = await page.waitForSelector('#preview-frame iframe');
    const preview = await iframe.contentFrame();
    await preview.waitForSelector('#play', { visible: true });
    await preview.click('#play');
    assert.equal(await preview.$eval('#score', node => node.textContent), '1');
    assert.equal(await iframe.evaluate(node => node.getAttribute('sandbox')), 'allow-scripts');
    assert.equal(await preview.evaluate(() => window.origin), 'null');
    assert.equal(await page.$eval('#current-game', node => node.textContent), '暂无');
    assert.equal((await fetch(env.origin + sample.entry)).status, 404);
    assert.deepEqual(env.calls.filter(call => call.path === api && call.method === 'POST'), []);
    await Q.click(page, '#close-preview');
    const [save] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === api && response.request().method() === 'POST'),
      Q.click(page, '#save-game')
    ]);
    assert.deepEqual(JSON.parse(save.request().postData()), { revision: initial.revision, gameId: sample.id });
    assert.equal(save.status(), 200);
    await page.waitForFunction(title => document.getElementById('current-game').textContent === title, {}, sample.title);
    assert.equal(await page.$('#preview-frame iframe'), null);
    const published = await fetch(env.origin + sample.entry);
    assert.equal(published.status, 200); assert.match(await published.text(), /接一颗星星/);
    const persisted = await openOperator(page, env);
    assert.deepEqual(persisted.game, sample); assert.equal(persisted.revision, initial.revision + 1);
    await Q.shot(page, 'operator-sample-published');
  });
  await Q.check('A separate family can play the published HTML game across a catalog refresh', async () => {
    const family = await accountPage(env, 'game-family@example.test', true);
    await family.goto(env.origin);
    await Q.ready(family);
    await Q.pointsHome(family);
    const [document] = await Promise.all([
      family.waitForResponse(response => new URL(response.url()).pathname === sample.entry),
      Q.B.homeView(family, 'companion')
    ]);
    assert.equal(document.status(), 200);
    const iframe = await family.waitForSelector('[data-game-state="ready"] iframe');
    const game = await iframe.contentFrame();
    await game.click('#play');
    assert.equal(await game.$eval('#score', node => node.textContent), '1');
    const refreshed = await family.waitForResponse(response => new URL(response.url()).pathname === '/api/partner-game', { timeout: 22000 });
    assert.deepEqual((await refreshed.json()).game, sample);
    await game.click('#play');
    assert.equal(await game.$eval('#score', node => node.textContent), '2');
    assert.equal(await Q.visible(family, '[data-partner-game] .partner-game-status'), false);
    await Q.shot(family, 'family-playing-published-game');
  });
}

async function run() {
  assert.ok(['empty', 'catalog'].includes(CASE), 'Unknown PARTNER_OPERATOR_CASE');
  Q.phase('partner-operator-' + CASE);
  const options = { partnerGameOperatorEmails: [operator] };
  let staticRoot;
  try {
    if (CASE === 'catalog') {
      staticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ttjf-operator-catalog-'));
      writeSampleRoot(staticRoot);
      Object.assign(options, { staticRoot, partnerGameCatalog: [sample] });
    }
    const env = await Q.initialize(options);
    if (CASE === 'catalog') await catalog(env);
    else await empty(env);
    assert.deepEqual(Q.report.pageErrors, []);
  } finally {
    if (staticRoot) {
      assert.equal(path.dirname(staticRoot), path.resolve(os.tmpdir()));
      assert.match(path.basename(staticRoot), /^ttjf-operator-catalog-[A-Za-z0-9]+$/);
      assert.equal(fs.realpathSync(staticRoot), staticRoot);
      fs.rmSync(staticRoot, { recursive: true, force: true });
    }
  }
}

Q.execute(run);
