'use strict';

// Verifies Step 1 tactile motion on the points-award flow using an isolated loopback SaaS server and temp SQLite.
const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const { B, M, PIN, action: a, click, save } = Q;

let env, page, familyId, seq = 0;

async function sql() {
  return (await env.database.query('SELECT revision, state FROM saas_families WHERE id=$1', [familyId])).rows[0];
}

async function saveFixture(action) {
  const state = (await env.api(page, '/api/state')).body;
  const res = await env.api(page, '/api/action', 'POST', { revision: state.revision, action: { ...action, id: 'motion-' + (++seq) } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
}

async function setup() {
  Q.phase('award-motion');
  Q.report.command = 'node test/award-motion-browser.cjs';
  env = await Q.initialize();
  env.clock(Date.parse('2026-12-09T03:00:00Z'));
  page = await env.newPage({ width: 390, height: 844, controlledClock: true });
  Q.active(page);
  page.setDefaultTimeout(6500);
  await Q.registerAndVerify(page, 'award-motion-' + Q.RUN + '@example.test');
  familyId = await Q.createFamily(page, '动效验收家庭', '小禾');
  await saveFixture({ type: 'points.add', name: '早起刷牙', points: 4, categoryId: 'habits' });
  await saveFixture({ type: 'points.add', name: '整理书包', points: 6, categoryId: 'study', saveAsTemplate: true });
  await page.reload({ waitUntil: 'load' });
  await Q.ready(page, familyId);
  await B.homeView(page, 'points');
  await Q.home(page);
}

Q.execute(async () => {
  await setup();
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);

  await Q.check('Award sheet enters with .is-motion-enter and settles flush at top: 0', async () => {
    await page.evaluate(() => {
      window.__qaEnterSeen = false;
      const obs = new MutationObserver(() => {
        if (document.querySelector('#app .sheet[data-form-kind="points"].is-motion-enter')) {
          window.__qaEnterSeen = true;
          obs.disconnect();
        }
      });
      obs.observe(document.getElementById('app'), { childList: true, subtree: true, attributes: true });
    });
    await click(page, a('add-points'));
    await page.waitForSelector('#award-options', { visible: true });
    assert.equal(await page.evaluate(() => window.__qaEnterSeen), true);
    await B.delay(240);
    const settled = await page.$eval('#app .sheet[data-form-kind="points"]', s => ({
      top: Math.round(s.getBoundingClientRect().top),
      hasEnterClass: s.classList.contains('is-motion-enter')
    }));
    assert.equal(settled.top, 0);
    assert.equal(settled.hasEnterClass, false);
  });

  await Q.check('Custom step transition and empty submit trigger micro-step, error reveal and field shake', async () => {
    await page.evaluate(() => {
      window.__qaStepSeen = false;
      const obs = new MutationObserver(() => {
        if (document.querySelector('#app .sheet-body.is-motion-step')) {
          window.__qaStepSeen = true;
          obs.disconnect();
        }
      });
      obs.observe(document.getElementById('app'), { childList: true, subtree: true, attributes: true });
    });
    await click(page, a('points-new'));
    await page.waitForSelector('#editor-form [name="name"]', { visible: true });
    assert.equal(await page.evaluate(() => window.__qaStepSeen), true);

    const before = await sql();
    await click(page, save);
    const feedback = await page.evaluate(() => ({
      errorIn: document.getElementById('form-error')?.classList.contains('is-motion-error-in'),
      fieldShake: !!document.querySelector('#editor-form .field.is-motion-shake')
    }));
    assert.equal(feedback.errorIn, true);
    assert.equal(feedback.fieldShake, true);
    assert.deepEqual(await sql(), before);
  });

  await Q.check('Closing award sheet plays exit ghost without selector/focus leaks and cleans up', async () => {
    await page.evaluate(() => {
      window.__qaExitStats = null;
      const obs = new MutationObserver(() => {
        const layer = document.getElementById('motion-exit-layer');
        const ghost = layer && layer.querySelector('.sheet-overlay.is-motion-leaving');
        if (ghost && !window.__qaExitStats) {
          window.__qaExitStats = {
            liveSheetCount: document.querySelectorAll('#app .sheet').length,
            hasIdInGhost: ghost.querySelectorAll('[id]').length,
            hasActionInGhost: ghost.querySelectorAll('[data-action]').length,
            hasTestIdInGhost: ghost.querySelectorAll('[data-testid]').length,
            hasRoleInGhost: ghost.querySelectorAll('[role]').length,
            hasEdgeInGhost: ghost.querySelectorAll('.sheet-status-edge').length
          };
          obs.disconnect();
        }
      });
      obs.observe(document.body, { childList: true, subtree: true });
    });
    await click(page, '#app .sheet-header ' + a('form-close'));
    await B.delay(60);
    const exitStats = await page.evaluate(() => window.__qaExitStats);
    assert.ok(exitStats, 'Exit ghost layer appeared on close');
    assert.equal(exitStats.liveSheetCount, 0);
    assert.equal(exitStats.hasIdInGhost, 0);
    assert.equal(exitStats.hasActionInGhost, 0);
    assert.equal(exitStats.hasTestIdInGhost, 0);
    assert.equal(exitStats.hasRoleInGhost, 0);
    assert.equal(exitStats.hasEdgeInGhost, 0);
    await B.delay(220);
    const afterCleanup = await page.evaluate(() => ({
      ghostCount: document.querySelectorAll('#motion-exit-layer > *').length,
      focusAction: document.activeElement && document.activeElement.getAttribute('data-action')
    }));
    assert.equal(afterCleanup.ghostCount, 0);
    assert.equal(afterCleanup.focusAction, 'add-points');
  });

  await Q.check('Awarding points rolls numbers cleanly, floats +N badge, animates new recent row, and preserves textContent', async () => {
    await click(page, a('add-points'));
    await page.waitForSelector('#award-options', { visible: true });
    await click(page, a('points-new'));
    await page.waitForSelector('#editor-form [name="name"]', { visible: true });
    await B.fillForm(page, { name: '独立练琴二十分钟', points: 5, reason: '专心完成练习' });

    await page.evaluate(() => {
      window.__qaRollSnapshot = null;
      const obs = new MutationObserver(() => {
        const rollerCount = document.querySelectorAll('.motion-digit-roller').length;
        const deltaBadge = document.querySelector('.motion-points-delta');
        const newRow = document.querySelector('.points-recent-row.is-motion-row-enter');
        if (rollerCount >= 3 && deltaBadge && newRow && !window.__qaRollSnapshot) {
          window.__qaRollSnapshot = {
            rollerCount,
            deltaText: deltaBadge.textContent,
            todayText: document.querySelector('.points-today-score')?.textContent,
            earnedText: document.querySelector('[data-testid="earned-points"]')?.textContent,
            availableText: document.querySelector('[data-testid="available-points"]')?.textContent,
            enteringRowText: newRow.textContent
          };
          obs.disconnect();
        }
      });
      obs.observe(document.getElementById('app'), { childList: true, subtree: true });
    });

    await click(page, save);
    await page.waitForFunction(() => {
      const ui = window.FamilyDemo.getUI();
      return !ui.auth && !ui.form && !ui.pending;
    });

    const immediate = await page.evaluate(() => window.__qaRollSnapshot);
    assert.ok(immediate, 'Rolling digits, delta badge, and new row enter class appeared');
    assert.equal(immediate.rollerCount, 3);
    assert.equal(immediate.deltaText, '+5');
    assert.equal(immediate.todayText, '+15分');
    assert.equal(immediate.earnedText, '15');
    assert.equal(immediate.availableText, '15');
    assert.match(immediate.enteringRowText, /独立练琴二十分钟/);
    await B.delay(210);
    await Q.shot(page, 'award-motion-rolling');

    await B.delay(700);
    await Q.shot(page, 'award-motion-settled');
    const cleaned = await page.evaluate(() => ({
      rollers: document.querySelectorAll('.motion-digit-roller').length,
      deltas: document.querySelectorAll('.motion-points-delta').length,
      hiddenSources: document.querySelectorAll('.motion-roll-source').length,
      enteringRows: document.querySelectorAll('.points-recent-row.is-motion-row-enter').length
    }));
    assert.deepEqual(cleaned, { rollers: 0, deltas: 0, hiddenSources: 0, enteringRows: 0 });
  });

  await Q.check('Mobile scrim keeps 100ms points-scrim-in fade and opaque stationary dialog on frame 0', async () => {
    await page.evaluate(() => {
      window.__qaScrimFrame = null;
      const host = document.getElementById('app');
      const obs = new MutationObserver(() => {
        const sheet = host.querySelector('.sheet.ledger-gift-sheet');
        const backdrop = host.querySelector('.sheet-overlay > .sheet-backdrop');
        if (!sheet || !backdrop || window.__qaScrimFrame) return;
        obs.disconnect();
        const anims = host.getAnimations({ subtree: true }).filter(an => an.effect && an.effect.target && an.effect.target.contains(backdrop));
        const timing = anims[0] ? anims[0].effect.getTiming() : null;
        window.__qaScrimFrame = {
          scrimDuration: timing ? timing.duration : null,
          sheetOpacity: getComputedStyle(sheet).opacity,
          sheetTransform: getComputedStyle(sheet).transform
        };
      });
      obs.observe(host, { childList: true, subtree: true });
    });
    await click(page, a('jump-rewards'));
    await page.waitForSelector('.sheet.ledger-gift-sheet', { visible: true });
    const scrim = await page.evaluate(() => window.__qaScrimFrame);
    assert.ok(scrim, 'Mobile scrim frame captured');
    assert.equal(scrim.scrimDuration, 100);
    assert.equal(scrim.sheetOpacity, '1');
    assert.equal(scrim.sheetTransform, 'none');
    await click(page, '#app .sheet-header ' + a('form-close'));
    await page.waitForSelector('.sheet-overlay', { hidden: true });
  });

  await Q.check('History tabs in records sheet slide pill thumb smoothly and clean up', async () => {
    await click(page, a('records'));
    await page.waitForSelector('.day-tabs.history-tabs', { visible: true });
    await page.evaluate(() => {
      window.__qaPillSeen = false;
      const obs = new MutationObserver(() => {
        if (document.querySelector('.day-tabs.history-tabs .motion-pill-thumb')) {
          window.__qaPillSeen = true;
          obs.disconnect();
        }
      });
      obs.observe(document.getElementById('app'), { childList: true, subtree: true });
    });
    await click(page, '.history-tabs ' + a('history', 'redemptions'));
    assert.equal(await page.evaluate(() => window.__qaPillSeen), true);
    await B.delay(320);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.motion-pill-thumb').length), 0);
    await click(page, '#app .sheet-header ' + a('form-close'));
  });

  await Q.check('Reduced motion suppresses all transient motion elements', async () => {
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.evaluate(() => {
      window.__qaReducedAny = 0;
      const obs = new MutationObserver(() => {
        if (document.querySelector('.motion-digit-roller, .motion-points-delta, #motion-exit-layer .sheet-overlay, .is-motion-enter, .is-motion-row-enter, .is-motion-shake')) {
          window.__qaReducedAny += 1;
        }
      });
      obs.observe(document.body, { childList: true, subtree: true, attributes: true });
      window.__qaReducedObs = obs;
    });
    await click(page, a('add-points'));
    await page.waitForSelector('#award-options', { visible: true });
    await click(page, a('points-new'));
    await page.waitForSelector('#editor-form [name="name"]', { visible: true });
    await click(page, save);
    await B.fillForm(page, { name: '无动效加分', points: 2 });
    await click(page, save);
    await page.waitForFunction(() => {
      const ui = window.FamilyDemo.getUI();
      return !ui.auth && !ui.form && !ui.pending;
    });
    await B.delay(150);
    const count = await page.evaluate(() => {
      window.__qaReducedObs.disconnect();
      return window.__qaReducedAny;
    });
    assert.equal(count, 0);
    assert.equal(await page.$eval('[data-testid="earned-points"]', n => n.textContent), '17');
  });

  assert.deepEqual(Q.report.pageErrors, []);
});
