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
const sample = { id: 'fixture-page', readyOnLoad: CASE !== 'async-catalog', title: '目录测试页', entry: '/games/fixture-page/index.html' };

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

async function familyHome(env) {
  const page = await accountPage(env, 'game-family@example.test', true);
  await page.goto(env.origin);
  await Q.ready(page);
  await Q.pointsHome(page);
  return page;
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
    <script>
    function startGame() {
      let score = 0;
      document.getElementById('play').onclick = () => {
        document.getElementById('score').textContent = ++score;
      };
    }
    ${CASE === 'async-catalog' ? `addEventListener('load', () => setTimeout(() => {
      startGame();
      parent.postMessage({ channel: 'ttjf-partner-game-v1', type: 'ready' }, location.origin);
    }, 400));` : 'startGame();'}
    </script></html>`);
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
    await page.waitForFunction(() => document.getElementById('operator-status').textContent.includes('可以试玩'));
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
  await Q.check('A separate family keeps playing the published HTML game past its old 20-second timeout', async () => {
    const family = await familyHome(env);
    const [document] = await Promise.all([
      family.waitForResponse(response => new URL(response.url()).pathname === sample.entry),
      Q.B.homeView(family, 'companion')
    ]);
    assert.equal(document.status(), 200);
    const iframe = await family.waitForSelector('[data-game-state="ready"] iframe');
    const game = await iframe.contentFrame();
    await game.click('#play');
    assert.equal(await game.$eval('#score', node => node.textContent), '1');
    const firstPlay = performance.now(), refreshTimesMs = [];
    while (refreshTimesMs.length < 3) {
      const refreshed = await family.waitForResponse(response => new URL(response.url()).pathname === '/api/partner-game', { timeout: 22000 });
      assert.equal(refreshed.status(), 200);
      assert.deepEqual((await refreshed.json()).game, sample);
      refreshTimesMs.push(Math.floor(performance.now() - firstPlay));
      if (refreshTimesMs.length >= 2 && refreshTimesMs.at(-1) > 20000) break;
    }
    assert.ok(refreshTimesMs.at(-1) > 20000, 'The same game must keep running beyond the former load timeout');
    await game.click('#play');
    const score = await game.$eval('#score', node => node.textContent);
    assert.equal(score, '2');
    Q.report.publishedGame = { gameId: sample.id, refreshTimesMs, score };
    assert.equal(await Q.visible(family, '[data-partner-game] .partner-game-status'), false);
    await Q.shot(family, 'family-playing-published-game');
  });
}

async function startupFailure(env) {
  const page = await accountPage(env, operator);
  await Q.check('A startup error prevents preview and direct publication', async () => {
    const before = await openOperator(page, env);
    for (const button of ['#preview-game', '#save-game']) {
      await Q.click(page, 'input[name="game"]');
      await Q.click(page, button);
      await page.waitForFunction(() => document.getElementById('operator-status').textContent.includes('游戏暂时打不开') ||
        document.getElementById('current-game').textContent !== '暂无' ||
        document.getElementById('operator-status').textContent.includes('可以试玩'));
      assert.equal(await page.$eval('#current-game', node => node.textContent), '暂无');
      assert.match(await page.$eval('#operator-status', node => node.textContent), /游戏暂时打不开/);
      assert.equal(await page.$('#preview-frame iframe'), null);
    }
    assert.deepEqual(env.calls.filter(call => call.path === api && call.method === 'POST'), []);
    const after = await openOperator(page, env);
    assert.equal(after.revision, before.revision);
    assert.equal(after.game, null);
    const family = await familyHome(env);
    await Q.B.homeView(family, 'companion');
    await Q.emptyPartnerHome(family);
    assert.equal((await env.api(family, '/api/partner-game')).body.game, null);
  });
}

async function expiredPreview(env) {
  const page = await accountPage(env, operator);
  await Q.check('An expired operator preview cannot publish an error document', async () => {
    const session = await openOperator(page, env);
    await Q.click(page, 'input[name="game"]');
    const loggedOut = await page.evaluate(async token => (await fetch('/api/auth/logout', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token }, body: '{}'
    })).status, session.csrfToken);
    assert.ok([200, 204].includes(loggedOut));
    const [preview] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === route + '/preview'),
      Q.click(page, '#save-game')
    ]);
    assert.equal(preview.status(), 401);
    await page.waitForFunction(() => !document.getElementById('operator-retry').hidden, { timeout: 27000 });
    assert.equal(await page.evaluate(privateControlsCleared), true);
    assert.match(await page.$eval('#operator-status', node => node.textContent), /登录已过期/);
    assert.equal(await page.$('#preview-frame iframe'), null);
    assert.deepEqual(env.calls.filter(call => call.path === api && call.method === 'POST'), []);
  });
}

async function unavailableGame(env) {
  const operatorPage = await accountPage(env, operator);
  await openOperator(operatorPage, env);
  await Q.click(operatorPage, 'input[name="game"]');
  const [saved] = await Promise.all([
    operatorPage.waitForResponse(response => new URL(response.url()).pathname === api && response.request().method() === 'POST'),
    Q.click(operatorPage, '#save-game')
  ]);
  assert.equal(saved.status(), 200);
  const family = await familyHome(env);
  await Q.check('A failed game document stays unavailable until the family retries successfully', async () => {
    const intercept = request => new URL(request.url()).pathname === sample.entry ? request.abort('connectionfailed') : request.continue();
    await family.setRequestInterception(true);
    family.on('request', intercept);
    try {
      await Q.B.homeView(family, 'companion');
      await family.waitForSelector('[data-game-state="error"] [data-partner-retry]', { visible: true, timeout: 27000 });
      assert.equal(await family.$('[data-partner-game] iframe'), null);
      assert.equal(await Q.visible(family, '[data-partner-enter]'), false);
    } finally {
      family.off('request', intercept); await family.setRequestInterception(false);
    }
    await Q.click(family, '[data-partner-retry]');
    const iframe = await family.waitForSelector('[data-game-state="ready"] iframe');
    const game = await iframe.contentFrame();
    await game.click('#play');
    assert.equal(await game.$eval('#score', node => node.textContent), '1');
  });
}

function privateControlsCleared() {
  return document.getElementById('operator-controls').hidden && document.getElementById('save-game').disabled &&
    document.getElementById('preview-game').disabled && !document.getElementById('operator-account').textContent &&
    !document.getElementById('current-game').textContent && !document.querySelector('input[name="game"], #preview-frame iframe') &&
    !document.body.textContent.includes('目录测试页') && !document.body.textContent.includes('partner-operator@example.test');
}

async function startTrial(page, env) {
  await openOperator(page, env);
  await Q.click(page, 'input[name="game"]');
  await Q.click(page, '#preview-game');
  await page.waitForFunction(() => document.getElementById('operator-status').textContent.includes('可以试玩'));
}

async function sessionLogout(env) {
  const storageUnavailable = CASE === 'session-broadcast';
  const portal = await env.newPage({ storageUnavailable });
  if (!storageUnavailable) await portal.evaluateOnNewDocument(() => { window.BroadcastChannel = undefined; });
  const credentials = await Q.signInFixture(portal, operator);
  await Q.fixtureFamily(credentials, '运营家庭', '合成孩子');
  const sibling = await env.newPage({ context: portal.browserContext(), storageUnavailable });
  await Promise.all([portal.emulateFocusedPage(true), sibling.emulateFocusedPage(true)]);
  await sibling.goto(env.origin); await Q.ready(sibling); await Q.account(sibling);
  Q.active(portal); portal.setDefaultTimeout(6000);
  await startTrial(portal, env);
  if (storageUnavailable) {
    await portal.evaluate(path => window.__qaTransport.arm({ path, method: 'POST', status: 200 }), api);
    await Q.click(portal, '#save-game');
    await portal.waitForFunction(() => window.__qaTransport.pending().length === 1);
  }
  await Q.check('Logout in the family app clears a visible operator preview before the server revokes the session', async () => {
    const isLogout = request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/auth/logout';
    const holdLogout = request => { if (!isLogout(request)) request.continue().catch(() => {}); };
    await sibling.setRequestInterception(true); sibling.on('request', holdLogout);
    let held;
    try {
      [held] = await Promise.all([sibling.waitForRequest(isLogout), Q.click(sibling, Q.sa('logout'))]);
      assert.equal((await env.request('/api/session', { headers: credentials })).body.authenticated, true);
      assert.equal(await portal.evaluate(() => document.visibilityState), 'visible');
      await portal.waitForFunction(privateControlsCleared);
      if (storageUnavailable) {
        await portal.evaluate(() => window.__qaTransport.release());
        assert.equal(await portal.evaluate(privateControlsCleared), true, 'an old publish receipt cannot restore the signed-out operator');
        Q.report.transport.push(await portal.evaluate(() => window.__qaTransport.log.at(-1)));
      } else {
        const reopened = await env.newPage({ context: portal.browserContext() });
        const response = await reopened.goto(env.origin + route);
        assert.equal(response.status(), 200, 'The server session has not yet been revoked');
        await reopened.waitForFunction(() => document.getElementById('operator-status').textContent.includes('退出'));
        assert.equal(await reopened.evaluate(privateControlsCleared), true, 'a new tab honors a stored pending logout');
        await reopened.close();
      }
      const reads = env.calls.filter(call => call.path === api).length;
      await portal.evaluate(() => {
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        document.getElementById('reload-settings').click();
      });
      assert.equal(await portal.evaluate(privateControlsCleared), true);
      await held.continue(); held = null;
      await Q.waitView(sibling, 'login');
      await portal.waitForFunction(() => !document.getElementById('operator-retry').hidden);
      assert.equal(await portal.evaluate(privateControlsCleared), true);
      assert.equal(env.calls.filter(call => call.path === api).length, reads + 1, 'Only the settled logout may recheck the session');
    } finally {
      if (held) await held.continue().catch(() => {});
      sibling.off('request', holdLogout); await sibling.setRequestInterception(false);
    }
    await Q.click(portal, '#reload-settings');
    await portal.waitForFunction(() => document.getElementById('operator-status').textContent.includes('登录已过期'));
    await Q.login(sibling, operator);
    await portal.waitForSelector('#operator-controls', { visible: true });
    assert.match(await portal.$eval('#operator-account', node => node.textContent), /partner-operator@example\.test/);
    assert.equal(await portal.$('#preview-frame iframe'), null);
    assert.equal(await portal.$eval('#game-list', list => list.querySelector(':checked')?.value || null), storageUnavailable ? sample.id : null);
  });
}

async function sessionRecheck(env) {
  const portal = await accountPage(env, operator);
  await startTrial(portal, env);
  await Q.check('Reactivation clears private controls before the network replies and rejects stale successful responses', async () => {
    await portal.evaluate(path => {
      window.__qaTransport.arm({ path, method: 'GET', status: 200 });
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    }, api);
    await portal.waitForFunction(() => window.__qaTransport.pending().length === 1);
    assert.equal(await portal.evaluate(privateControlsCleared), true, 'mask old account data during the held permission check');
    await portal.setOfflineMode(true);
    try {
      await portal.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      await portal.waitForFunction(() => !document.getElementById('operator-retry').hidden);
      await portal.evaluate(() => window.__qaTransport.release());
      Q.report.transport.push(await portal.evaluate(() => window.__qaTransport.log.at(-1)));
      assert.equal(await portal.evaluate(privateControlsCleared), true);
      assert.match(await portal.$eval('#operator-status', node => node.textContent), /网络|连上/);
    } finally {
      await portal.setOfflineMode(false);
    }
    await Q.click(portal, '#reload-settings');
    await portal.waitForSelector('#operator-controls', { visible: true });
    assert.equal(await portal.$('input[name="game"]:checked, #preview-frame iframe'), null);
    const otherTab = await env.newPage({ context: portal.browserContext() });
    await otherTab.bringToFront();
    await portal.waitForFunction(() => document.hidden, { polling: 100 });
    assert.equal(await portal.evaluate(privateControlsCleared), true);
    await portal.bringToFront();
    await portal.waitForSelector('#operator-controls', { visible: true });
    await otherTab.close();
    await portal.evaluate(path => {
      window.__qaTransport.arm({ path, method: 'GET', status: 200 });
      window.dispatchEvent(new Event('focus'));
    }, api);
    await portal.waitForFunction(() => window.__qaTransport.pending().length === 1);
    await portal.setOfflineMode(true);
    try {
      await portal.evaluate(() => window.dispatchEvent(new Event('focus')));
      await portal.waitForFunction(() => !document.getElementById('operator-retry').hidden);
      await portal.evaluate(() => window.__qaTransport.release());
      assert.equal(await portal.evaluate(privateControlsCleared), true);
    } finally {
      await portal.setOfflineMode(false);
    }
  });
}

async function sessionPreviewFocus(env) {
  const portal = await accountPage(env, operator);
  await startTrial(portal, env);
  await Q.check('Play survives focus moves inside the operator tab, and returning from another tab checks permission again', async () => {
    const game = await (await portal.$('#preview-frame iframe')).contentFrame();
    await game.click('#play');
    await Q.click(portal, '#preview-title');
    await game.click('#play');
    assert.equal(await game.$eval('#score', score => score.textContent), '2');
    const sibling = await env.newPage({ context: portal.browserContext() });
    try {
      await sibling.bringToFront();
      await portal.waitForFunction(() => document.hidden, { polling: 100 });
      assert.equal(await portal.evaluate(privateControlsCleared), true, 'leaving the tab clears the focused preview');
      await portal.setOfflineMode(true);
      await portal.bringToFront();
      await portal.waitForFunction(() => !document.getElementById('operator-retry').hidden);
      assert.equal(await portal.evaluate(privateControlsCleared), true);
      assert.match(await portal.$eval('#operator-status', node => node.textContent), /网络|连上/);
    } finally {
      await portal.setOfflineMode(false);
      await sibling.close();
    }
  });
}

async function run() {
  const cases = { empty, catalog, 'async-catalog': catalog, 'sync-failure': startupFailure,
    'load-failure': startupFailure, 'startup-failure': startupFailure, 'expired-preview': expiredPreview, 'unavailable-game': unavailableGame,
    'session-storage': sessionLogout, 'session-broadcast': sessionLogout, 'session-recheck': sessionRecheck,
    'session-preview-focus': sessionPreviewFocus };
  assert.ok(Object.hasOwn(cases, CASE), 'Unknown PARTNER_OPERATOR_CASE');
  Q.phase('partner-operator-' + CASE);
  const options = { partnerGameOperatorEmails: [operator] };
  const tmpRoot = fs.realpathSync(os.tmpdir());
  let staticRoot;
  try {
    if (CASE !== 'empty') {
      staticRoot = fs.mkdtempSync(path.join(tmpRoot, 'ttjf-operator-catalog-'));
      writeSampleRoot(staticRoot);
      const game = { ...sample };
      if (CASE === 'sync-failure' || CASE === 'load-failure') {
        const throwing = "throw new Error('fixture startup failure')";
        const script = CASE === 'load-failure' ? "addEventListener('load', () => { " + throwing + " })" : throwing;
        fs.writeFileSync(path.join(staticRoot, game.entry.slice(1)),
          '<!doctype html><button>Play</button><script>' + script + '</script>');
      } else if (CASE === 'startup-failure') {
        delete game.readyOnLoad;
        fs.writeFileSync(path.join(staticRoot, game.entry.slice(1)), `<!doctype html><canvas></canvas><script>
          addEventListener('load', () => setTimeout(() => parent.postMessage({
            channel: 'ttjf-partner-game-v1', type: 'error'
          }, location.origin), 450));
        </script>`);
      }
      Object.assign(options, { staticRoot, partnerGameCatalog: [game] });
    }
    const env = await Q.initialize(options);
    await cases[CASE](env);
    const expectedErrors = CASE === 'sync-failure' || CASE === 'load-failure' ?
      Array(2).fill('fixture startup failure') : [];
    assert.deepEqual(Q.report.pageErrors.map(error => error.message), expectedErrors);
  } finally {
    if (staticRoot) {
      assert.equal(path.dirname(staticRoot), tmpRoot);
      assert.match(path.basename(staticRoot), /^ttjf-operator-catalog-[A-Za-z0-9]+$/);
      assert.equal(fs.realpathSync(staticRoot), staticRoot);
      fs.rmSync(staticRoot, { recursive: true, force: true });
    }
  }
}

Q.execute(run);
