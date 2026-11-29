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
  for (const file of ['operator-partner-games.html', 'operator-partner-games.js', 'operator-partner-games.css']) {
    fs.copyFileSync(path.join(Q.ROOT, file), path.join(directory, file));
  }
  const target = path.join(directory, sample.entry.slice(1));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>目录测试页</title><p>测试预览内容</p></html>');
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
    await preview.waitForSelector('p', { visible: true });
    assert.equal(await preview.$eval('p', node => node.textContent), '测试预览内容');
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
    assert.equal(published.status, 200); assert.match(await published.text(), /测试预览内容/);
    const persisted = await openOperator(page, env);
    assert.deepEqual(persisted.game, sample); assert.equal(persisted.revision, initial.revision + 1);
    await Q.shot(page, 'operator-sample-published');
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
