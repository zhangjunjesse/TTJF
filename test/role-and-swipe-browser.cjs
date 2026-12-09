'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Q = require('./saas-browser.cjs');
const { B, action, click, type, ui, status, snapshot, totals } = Q;

const SCREENSHOT_DIR = process.env.PHASE2_SCREENSHOT_DIR
  ? path.resolve(process.env.PHASE2_SCREENSHOT_DIR)
  : path.join(Q.OUT, 'phase2-audit');
const FIXED_NOW = Date.parse('2026-11-30T11:30:00Z');

async function saveShot(page, name, list) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const file = path.join(SCREENSHOT_DIR, name + '.png');
  await page.evaluate(async () => {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
  });
  await B.delay(140);
  await page.screenshot({ path: file, fullPage: false });
  list.push(file);
  return file;
}

async function touchSwipe(cdp, { startX, startY, endX, endY, steps = 12, stepMs = 16 }) {
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: startX, y: startY, radiusX: 4, radiusY: 4, force: 1, id: 1 }]
  });
  for (let i = 1; i <= steps; i++) {
    await B.delay(stepMs);
    const t = i / steps;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{
        x: Math.round(startX + (endX - startX) * t),
        y: Math.round(startY + (endY - startY) * t),
        radiusX: 4,
        radiusY: 4,
        force: 1,
        id: 1
      }]
    });
  }
  await B.delay(stepMs);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

Q.execute(async function () {
  Q.phase('role-and-swipe');
  Q.report.command = 'node test/role-and-swipe-browser.cjs';
  const shots = [];
  Q.report.roleAndSwipe = { screenshotDir: SCREENSHOT_DIR, screenshots: shots };

  const env = await Q.initialize();
  env.clock(FIXED_NOW);
  const page = await env.newPage({ width: 390, height: 844, controlledClock: true });
  Q.active(page);
  page.setDefaultTimeout(8000);

  const email = 'role-swipe-' + Q.RUN + '@example.test';
  await Q.registerAndVerify(page, email);
  const familyId = await Q.createFamily(page, '双角色手势测试家', '小禾', null);
  await Q.waitView(page, 'role-select');

  const cdp = await page.createCDPSession();
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
    screenWidth: 390,
    screenHeight: 844
  });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

  // Synthesize 3 valid JPEG homework/activity photos in browser canvas.
  const photoFiles = await page.evaluate(() => {
    function makeJpeg(title, accent) {
      const c = document.createElement('canvas');
      c.width = 720;
      c.height = 960;
      const g = c.getContext('2d');
      g.fillStyle = '#fffdf7';
      g.fillRect(0, 0, c.width, c.height);
      g.fillStyle = accent;
      g.fillRect(48, 48, 624, 140);
      g.fillStyle = '#ffffff';
      g.font = 'bold 42px sans-serif';
      g.fillText(title, 80, 130);
      g.strokeStyle = accent;
      g.lineWidth = 4;
      g.strokeRect(48, 220, 624, 680);
      g.fillStyle = '#2b3a36';
      g.font = '32px sans-serif';
      g.fillText('Synthetic QA fixture photo', 84, 300);
      return c.toDataURL('image/jpeg', 0.88);
    }
    return {
      one: makeJpeg('PHOTO PROOF 1', '#245e8a'),
      two: makeJpeg('PHOTO PROOF 2', '#2f6b4b'),
      childReq: makeJpeg('ROOM CLEANED', '#a55d34')
    };
  });
  const childPhotoPath = path.join(Q.OUT, 'child-request-photo.jpg');
  fs.mkdirSync(Q.OUT, { recursive: true });
  fs.writeFileSync(childPhotoPath, Buffer.from(photoFiles.childReq.split(',')[1], 'base64'));

  await Q.check('Role picker enforces >=48px targets and opens after family creation', async () => {
    const metrics = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('.saas-view-role-select button[data-saas="select-role"]')];
      return {
        innerWidth,
        innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        roles: btns.map(b => {
          const r = b.getBoundingClientRect();
          return { id: b.dataset.id, width: r.width, height: r.height };
        })
      };
    });
    assert.equal(metrics.innerWidth, 390);
    assert.equal(metrics.innerHeight, 844);
    assert.ok(metrics.scrollWidth <= 391);
    assert.deepEqual(metrics.roles.map(r => r.id), ['parent', 'child']);
    for (const r of metrics.roles) {
      assert.ok(r.width >= 48 && r.height >= 48, 'Role card meets 48px target: ' + JSON.stringify(r));
    }
    await saveShot(page, '01-role-picker', shots);
  });

  // Select parent first to seed preset, reward, task and 2-photo initial record.
  await Q.selectRole(page, 'parent');
  await Q.ready(page, familyId);

  await Q.check('Parent seeds fixtures without PIN and switches to Child mode in one tap', async () => {
    const up1 = await env.api(page, '/api/award-photos', 'POST', { dataUrl: photoFiles.one });
    const up2 = await env.api(page, '/api/award-photos', 'POST', { dataUrl: photoFiles.two });
    assert.equal(up1.status, 200);
    assert.equal(up2.status, 200);

    let rev = (await env.api(page, '/api/state')).body.revision;
    for (const act of [
      { id: 'seed-preset-1', type: 'pointItem.save', item: { id: 'preset-read', name: '独立阅读', points: 3, categoryId: 'study', enabled: true } },
      { id: 'seed-preset-2', type: 'pointItem.save', item: { id: 'preset-clean', name: '整理房间', points: 5, categoryId: 'habits', enabled: true } },
      { id: 'seed-reward-1', type: 'reward.save', reward: { id: 'gift-lego', name: '乐高积木', points: 20, category: 'daily', enabled: true, icon: 'pencil' } },
      { id: 'seed-task-1', type: 'task.save', task: { id: 'task-brush', type: 'task', title: '睡前刷牙', date: '2026-11-30', time: '20:30' } },
      { id: 'seed-award-photos', type: 'points.add', name: '帮妈妈摆碗筷', points: 2, categoryId: 'chores', reason: '主动帮忙两顿饭', photoIds: [up1.body.photoId, up2.body.photoId] }
    ]) {
      const res = await env.api(page, '/api/action', 'POST', { revision: rev, action: act });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      rev = res.body.revision;
    }

    await page.reload({ waitUntil: 'load' });
    await Q.ready(page, familyId);
    assert.equal((await ui(page)).role, 'parent');

    // Switch parent -> child in 1 click without password.
    await click(page, action('preferences'));
    await click(page, action('switch-to-child'));
    await page.waitForFunction(() => window.FamilyDemo.getUI().role === 'child' && !window.FamilyDemo.getUI().form, { timeout: 10000 });
  });

  await Q.check('Child mode isolates UI surfaces, hides reminders entirely and renders 3-tab Starlight Island navigation', async () => {
    assert.equal((await ui(page)).role, 'child');
    assert.equal(await page.evaluate(() => document.body.classList.contains('role-child')), true);
    assert.equal(await page.$(action('assistant-open')), null, 'AI assistant entry is hidden in child mode');
    assert.equal(await page.$('.home-mode-switch button'), null, 'Companion tab is hidden in child mode');
    assert.equal(await page.$('.home-header ' + action('profile-edit')), null, 'Child profile header is read-only');
    assert.equal(await page.$(action('nav', 'reminders')), null, 'Reminders tab is absent in child mode');

    const childTabs = await page.$$eval('.child-bottom-nav [data-action="child-tab"]', nodes => nodes.map(n => {
      const r = n.getBoundingClientRect();
      return { id: n.dataset.id, width: r.width, height: r.height };
    }));
    assert.deepEqual(childTabs.map(t => t.id), ['home', 'earn', 'shop']);
    for (const tab of childTabs) {
      assert.ok(tab.width >= 48 && tab.height >= 48, 'Child tab meets 48px target: ' + JSON.stringify(tab));
    }
    assert.ok(await Q.visible(page, '.child-goal-card'), 'Wishlist goal card renders on Child Home');
    await saveShot(page, '01-child-island-home', shots);

    // Server enforces no reminder actions from child session.
    const st = await env.api(page, '/api/state');
    const blockedTask = await env.api(page, '/api/action', 'POST', {
      revision: st.body.revision,
      action: { id: 'child-blocked-toggle', type: 'task.toggle', taskId: 'task-brush' }
    });
    assert.equal(blockedTask.status, 403);
    assert.equal(blockedTask.body.code, 'PARENT_ROLE_REQUIRED');

    // Tab 2: 赚星星
    await click(page, action('child-tab', 'earn'));
    await page.waitForSelector('.island-earn-page', { visible: true });
    assert.ok(await page.$eval('.island-earn-page', el => el.innerText.includes('独立阅读')));
    await saveShot(page, '02-child-island-earn', shots);

    // Clicking preset items from 赚星星 isolates per-item drafts without overwriting fields.
    await click(page, '.island-earn-page [data-action="child-earn-preset"][data-id="preset-read"]');
    await page.waitForSelector('.sheet[data-form-kind="pointRequest"]', { visible: true });
    assert.equal(await page.$eval('#editor-form [name="name"]', el => el.value), '独立阅读');
    await click(page, '.sheet-header ' + action('form-close'));
    await B.noSheet(page);

    await click(page, '.island-earn-page [data-action="child-earn-preset"][data-id="preset-clean"]');
    await page.waitForSelector('.sheet[data-form-kind="pointRequest"]', { visible: true });
    assert.equal(await page.$eval('#editor-form [name="name"]', el => el.value), '整理房间');
    assert.equal(await page.$eval('#editor-form [name="points"]', el => el.value), '5');
    await click(page, '.sheet-header ' + action('form-close'));
    await B.noSheet(page);

    // Return path 1: bottom nav 小岛 tab from 赚星星.
    await click(page, '.child-bottom-nav ' + action('child-tab', 'home'));
    await page.waitForSelector('.island-hero', { visible: true });
    assert.equal((await ui(page)).childTab, 'home');

    // Return path 2: top ← 回小岛 button from 赚星星.
    await click(page, action('child-tab', 'earn'));
    await page.waitForSelector('.island-earn-page', { visible: true });
    await click(page, '.island-earn-page .island-back-btn');
    await page.waitForSelector('.island-hero', { visible: true });
    assert.equal((await ui(page)).childTab, 'home');

    // Return path 3: left-edge swipe back from 赚星星.
    await click(page, action('child-tab', 'earn'));
    await page.waitForSelector('.island-earn-page', { visible: true });
    await touchSwipe(cdp, { startX: 10, startY: 420, endX: 260, endY: 424 });
    await page.waitForFunction(() => window.FamilyDemo.getUI().childTab === 'home' && !!document.querySelector('.island-hero'), { timeout: 6000 });
    await B.delay(150);

    // Tab 3: 心愿铺 (request-only without parent management buttons)
    await click(page, action('child-tab', 'shop'));
    await page.waitForSelector('.island-shop-page', { visible: true });
    assert.ok(await page.$eval('.island-shop-page', el => el.innerText.includes('乐高积木')));
    const shopHit = await page.evaluate(() => {
      const btn = document.querySelector('.island-shop-page [data-action="redeem"]');
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const hitActionEl = hit ? hit.closest('[data-action]') : null;
      return {
        expectedId: btn.dataset.id,
        hitAction: hitActionEl ? hitActionEl.dataset.action : null,
        hitId: hitActionEl ? hitActionEl.dataset.id : null
      };
    });
    assert.deepEqual(shopHit, { expectedId: 'gift-lego', hitAction: 'redeem', hitId: 'gift-lego' }, 'Gift card hit-test must target redeem rather than records overlay');
    for (const forbidden of ['reward-new', 'reward-list', 'reward-edit', 'gift-redeem-now']) {
      assert.equal(await page.$(action(forbidden)), null, 'Child shop must hide ' + forbidden);
    }
    await saveShot(page, '03-child-island-shop', shots);

    await click(page, '.island-shop-page .island-back-btn');
    await page.waitForSelector('.island-hero', { visible: true });
    assert.equal((await ui(page)).childTab, 'home');
  });

  await Q.check('Child submits a point request with stepper + photo attachment and views it in My Requests', async () => {
    const before = await totals(page);
    await click(page, action('child-point-request'));
    await page.waitForSelector('.sheet[data-form-kind="pointRequest"]', { visible: true });
    await click(page, action('point-request-step', '1'));
    assert.equal(await page.$eval('#editor-form [name="points"]', el => el.value), '6', 'Child points stepper increments score');
    await B.fillForm(page, { name: '主动整理房间', points: 5, reason: '整理得很干净' });

    const [chooser] = await Promise.all([
      page.waitForFileChooser(),
      click(page, '.award-photo-editor ' + action('award-photo-album'))
    ]);
    await chooser.accept([childPhotoPath]);
    await page.waitForFunction(() => {
      const imgs = [...document.querySelectorAll('.award-photo-editor .award-photo-preview img')];
      return imgs.length === 1 && imgs[0].complete && imgs[0].naturalWidth > 0;
    }, { timeout: 10000 });
    await page.waitForFunction(() => {
      const saveBtn = document.querySelector('.sheet-save[type="submit"][form="editor-form"]');
      return saveBtn && !saveBtn.disabled;
    }, { timeout: 8000 });
    await saveShot(page, '04-child-island-request-form', shots);

    await click(page, Q.save);
    await B.noSheet(page);
    await Q.settled(page);
    assert.deepEqual(await totals(page), before, 'Submitting child request does not change balance before approval');

    const reqText = await page.$eval('[data-testid="child-requests"]', el => el.innerText);
    assert.ok(reqText.includes('主动整理房间') && reqText.includes('等家长审批'));

    await click(page, '[data-testid="child-requests"] ' + action('point-request-detail'));
    await page.waitForSelector('.sheet[data-form-kind="pointRequestDetail"]', { visible: true });
    await page.waitForFunction(() => {
      const img = document.querySelector('.point-request-detail .award-photo-detail-thumb img');
      return img && !img.hidden && img.complete && img.naturalWidth > 0;
    }, { timeout: 8000 });
    await click(page, '.sheet-header ' + action('form-close'));
    await B.noSheet(page);
  });

  await Q.check('Child settings isolates controls and requires valid account password to switch to Parent', async () => {
    await click(page, action('preferences'));
    await page.waitForSelector('.sheet[data-form-kind="preferences"]', { visible: true });
    for (const forbidden of ['parent-config', 'point-categories', 'point-list', 'saas-account', 'switch-to-child']) {
      assert.equal(await page.$('.sheet ' + action(forbidden)), null, 'Child settings hides ' + forbidden);
    }
    await click(page, action('switch-to-parent'));
    await page.waitForSelector('.sheet[data-form-kind="switchParent"] input[name="password"]', { visible: true });
    await saveShot(page, '04-child-switch-parent-modal', shots);

    await B.fillForm(page, { password: 'WrongPassword123!' });
    await click(page, Q.save);
    await page.waitForFunction(() => {
      const e = document.querySelector('#form-error');
      return e && !e.hidden && e.textContent.trim().length > 0;
    }, { timeout: 8000 });
    assert.equal((await status(page)).deviceRole, 'child', 'Wrong password keeps child role');

    await B.fillForm(page, { password: Q.PASSWORD });
    await click(page, Q.save);
    await page.waitForFunction(() => window.FamilyDemo.getUI().role === 'parent' && !window.FamilyDemo.getUI().form, { timeout: 10000 });
  });

  await Q.check('Parent sees pending banner, inspects photo, adjusts score and approves with zero PIN', async () => {
    assert.equal((await ui(page)).role, 'parent');
    assert.ok(await Q.visible(page, action('assistant-open')), 'AI assistant launcher returns in parent mode');
    assert.equal(await page.$('.home-mode-switch button'), null, 'Companion tab remains hidden in parent mode');
    await page.waitForSelector('.points-pending-banner[data-action="home-inbox"]', { visible: true });
    await saveShot(page, '05-parent-home-pending', shots);

    await click(page, '.points-pending-banner[data-action="home-inbox"]');
    await page.waitForSelector('.sheet[data-form-kind="homeInbox"]', { visible: true });
    await click(page, action('point-request-review'));
    await page.waitForSelector('.sheet[data-form-kind="reviewPointRequest"]', { visible: true });
    await page.waitForFunction(() => {
      const img = document.querySelector('.point-request-detail .award-photo-detail-thumb img');
      return img && !img.hidden && img.complete && img.naturalWidth > 0;
    }, { timeout: 8000 });
    await saveShot(page, '06-parent-review-request', shots);

    await B.fillForm(page, { points: 6, reviewNote: '非常棒' });
    const marker = env.calls.length;
    await click(page, Q.save);
    assert.equal(await page.$('#parent-form'), null, 'Zero-PIN parent approval never opens PIN modal');
    await B.noSheet(page);
    await Q.settled(page);
    assert.equal(env.calls.slice(marker).some(c => c.path === '/api/parent/challenge'), false);

    assert.deepEqual(await totals(page), { earned: 8, spent: 0, available: 8 });
    assert.equal(await page.$('.points-pending-banner'), null);
    await saveShot(page, '07-parent-home-approved', shots);

    // Parent Home & Reminders keep identical top header chrome (no header date mismatch).
    const homeHeader = await page.evaluate(() => {
      const h = document.querySelector('.app-header.home-header');
      return { height: h.getBoundingClientRect().height, hasDate: !!h.querySelector('.header-date-center, .date-label') };
    });
    assert.equal(homeHeader.hasDate, false);
    await B.navigate(page, 'reminders');
    const remHeader = await page.evaluate(() => {
      const h = document.querySelector('.app-header.home-header');
      return { height: h.getBoundingClientRect().height, hasDate: !!h.querySelector('.header-date-center, .date-label') };
    });
    assert.equal(remHeader.hasDate, false, 'Reminders header removes top date to stay consistent with Home');
    assert.ok(Math.abs(remHeader.height - homeHeader.height) <= 1, 'Header height matches across Home and Reminders');
    await B.navigate(page, 'points');
  });

  await Q.check('iPhone left-edge swipe dismisses Photo Viewer, stacked sheets, and AI Assistant while ignoring mid-screen/vertical swipes', async () => {
    await click(page, action('records'));
    await page.waitForSelector('.sheet[data-form-kind="records"]', { visible: true });
    const seedRecord = (await snapshot(page)).points.find(r => r.name === '帮妈妈摆碗筷');
    assert.ok(seedRecord && seedRecord.photoIds.length === 2);

    await click(page, '.record-list ' + action('record-detail', 'points:' + seedRecord.id));
    await page.waitForSelector('.sheet[data-form-kind="recordDetail"]', { visible: true });
    await page.waitForFunction(() => {
      const imgs = [...document.querySelectorAll('.record-detail-box .award-photo-detail-thumb img, .award-photo-details .award-photo-detail-thumb img')];
      return imgs.length === 2 && imgs.every(i => !i.hidden && i.complete && i.naturalWidth > 0);
    }, { timeout: 8000 });

    await click(page, action('award-photo-history'));
    await page.waitForSelector('dialog.award-photo-viewer[open]', { visible: true });

    // Negative guard: mid-screen horizontal swipe does NOT close photo viewer.
    await touchSwipe(cdp, { startX: 210, startY: 420, endX: 350, endY: 422 });
    await B.delay(320);
    assert.ok(await page.$('dialog.award-photo-viewer[open]'), 'Mid-screen swipe leaves photo viewer open');

    // Positive: left-edge swipe closes photo viewer cleanly.
    await touchSwipe(cdp, { startX: 10, startY: 420, endX: 260, endY: 424 });
    await page.waitForSelector('dialog.award-photo-viewer[open]', { hidden: true, timeout: 6000 });

    // Negative guard: vertical scroll swipe near left edge keeps sheet open.
    await touchSwipe(cdp, { startX: 14, startY: 480, endX: 22, endY: 200 });
    await B.delay(320);
    assert.equal((await ui(page)).form, 'recordDetail', 'Vertical swipe preserves sheet');

    // Positive: left-edge swipe pops nested recordDetail back to records, then records back to Home.
    await touchSwipe(cdp, { startX: 10, startY: 420, endX: 260, endY: 424 });
    await page.waitForFunction(() => window.FamilyDemo.getUI().form === 'records', { timeout: 6000 });
    await B.delay(220);

    await touchSwipe(cdp, { startX: 10, startY: 420, endX: 260, endY: 424 });
    await page.waitForFunction(() => !window.FamilyDemo.getUI().form, { timeout: 6000 });
    await B.delay(220);

    // Positive: left-edge swipe closes AI Assistant drawer.
    await click(page, action('assistant-open'));
    await page.waitForFunction(() => window.FamilyAssistantPanel && window.FamilyAssistantPanel.getState().open === true, { timeout: 8000 });
    await B.delay(220);
    await touchSwipe(cdp, { startX: 10, startY: 420, endX: 260, endY: 424 });
    await page.waitForFunction(() => window.FamilyAssistantPanel && window.FamilyAssistantPanel.getState().open === false, { timeout: 6000 });
  });

  await Q.check('Parent switches back to Child in one click and sees approved outcome with review note', async () => {
    await click(page, action('preferences'));
    await click(page, action('switch-to-child'));
    await page.waitForFunction(() => window.FamilyDemo.getUI().role === 'child' && !window.FamilyDemo.getUI().form, { timeout: 10000 });

    const reqText = await page.$eval('[data-testid="child-requests"]', el => el.innerText);
    assert.ok(reqText.includes('主动整理房间'));
    assert.ok(reqText.includes('已通过'));
    assert.ok(reqText.includes('家长回复：非常棒'));
    assert.ok(/6\s*分/.test(reqText));
    await saveShot(page, '05-child-island-after-approve', shots);
  });

  await Q.check('Child Starlight Island adapts cleanly to iPad landscape and portrait viewports', async () => {
    try {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1024,
        height: 768,
        deviceScaleFactor: 2,
        mobile: false,
        screenWidth: 1024,
        screenHeight: 768
      });
      await page.waitForFunction(() => window.innerWidth === 1024 && window.innerHeight === 768, { timeout: 6000 });
      await B.delay(100);

      const landHome = await page.evaluate(() => {
        const primary = document.querySelector('.island-primary-col').getBoundingClientRect();
        const feed = document.querySelector('.island-feed-col').getBoundingClientRect();
        const hero = document.querySelector('.island-hero').getBoundingClientRect();
        const tabs = [...document.querySelectorAll('.child-bottom-nav [data-action="child-tab"]')].map(el => {
          const r = el.getBoundingClientRect();
          return { left: r.left, right: r.right, width: r.width, height: r.height };
        });
        return {
          scrollWidth: document.documentElement.scrollWidth,
          primary: { right: primary.right, width: primary.width },
          feed: { left: feed.left, width: feed.width },
          heroWidth: hero.width,
          tabs
        };
      });
      assert.ok(landHome.scrollWidth <= 1024, 'Landscape home has no horizontal overflow: ' + landHome.scrollWidth);
      assert.ok(landHome.feed.left > landHome.primary.right, 'Landscape home places feed beside primary column');
      assert.ok(landHome.heroWidth >= 430, 'Landscape hero fills primary column: ' + landHome.heroWidth);
      assert.equal(landHome.tabs.length, 3);
      for (const tab of landHome.tabs) {
        assert.ok(tab.width >= 120 && tab.width <= 190 && tab.height >= 48, 'Centered iPad tab width: ' + JSON.stringify(tab));
      }
      assert.ok(landHome.tabs[0].left > 180 && landHome.tabs[2].right < 1024 - 180, 'Bottom nav tabs stay centered');

      await click(page, action('child-tab', 'earn'));
      await page.waitForSelector('.island-earn-page', { visible: true });
      await B.delay(80);
      const landEarn = await page.evaluate(() => {
        const banner = document.querySelector('.island-earn-page .island-page-banner').getBoundingClientRect();
        const tiles = [...document.querySelectorAll('.island-earn-page .island-tile')].map(el => {
          const r = el.getBoundingClientRect();
          return { top: r.top, left: r.left, width: r.width };
        });
        return { scrollWidth: document.documentElement.scrollWidth, bannerWidth: banner.width, tiles };
      });
      assert.ok(landEarn.scrollWidth <= 1024, 'Landscape earn has no horizontal overflow');
      assert.ok(landEarn.bannerWidth >= 900, 'Landscape earn banner spans full container: ' + landEarn.bannerWidth);
      if (landEarn.tiles.length >= 3) {
        assert.ok(Math.abs(landEarn.tiles[0].top - landEarn.tiles[1].top) <= 2 && Math.abs(landEarn.tiles[1].top - landEarn.tiles[2].top) <= 2, 'Landscape earn places 3 tiles in first row');
        assert.ok(landEarn.tiles[0].left < landEarn.tiles[1].left && landEarn.tiles[1].left < landEarn.tiles[2].left, 'Landscape earn tiles progress left to right');
      }

      await click(page, action('child-tab', 'shop'));
      await page.waitForSelector('.island-shop-page', { visible: true });
      await B.delay(80);
      const landShop = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        bannerWidth: document.querySelector('.island-shop-page .island-page-banner').getBoundingClientRect().width
      }));
      assert.ok(landShop.scrollWidth <= 1024, 'Landscape shop has no horizontal overflow');
      assert.ok(landShop.bannerWidth >= 900, 'Landscape shop banner spans full container: ' + landShop.bannerWidth);

      await click(page, action('child-tab', 'home'));
      await page.waitForSelector('.island-hero', { visible: true });

      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 820,
        height: 1180,
        deviceScaleFactor: 2,
        mobile: false,
        screenWidth: 820,
        screenHeight: 1180
      });
      await page.waitForFunction(() => window.innerWidth === 820 && window.innerHeight === 1180, { timeout: 6000 });
      await B.delay(100);

      const portHome = await page.evaluate(() => {
        const primary = document.querySelector('.island-primary-col').getBoundingClientRect();
        const feed = document.querySelector('.island-feed-col').getBoundingClientRect();
        const hero = document.querySelector('.island-hero').getBoundingClientRect();
        const tabs = [...document.querySelectorAll('.child-bottom-nav [data-action="child-tab"]')].map(el => {
          const r = el.getBoundingClientRect();
          return { width: r.width, height: r.height };
        });
        return {
          scrollWidth: document.documentElement.scrollWidth,
          primaryBottom: primary.bottom,
          feedTop: feed.top,
          heroWidth: hero.width,
          tabs
        };
      });
      assert.ok(portHome.scrollWidth <= 820, 'Portrait home has no horizontal overflow: ' + portHome.scrollWidth);
      assert.ok(portHome.feedTop > portHome.primaryBottom - 1, 'Portrait home stacks feed below primary column');
      assert.ok(portHome.heroWidth >= 640, 'Portrait hero fills tablet column: ' + portHome.heroWidth);
      for (const tab of portHome.tabs) {
        assert.ok(tab.width >= 120 && tab.width <= 190 && tab.height >= 48, 'Portrait iPad tab width: ' + JSON.stringify(tab));
      }

      // Simulate iPad Home-Screen suspend on 赚星星 (stale --app-height: 1180px) and reopen in landscape (1024x768).
      await click(page, '.child-bottom-nav ' + action('child-tab', 'earn'));
      await page.waitForSelector('.island-earn-page', { visible: true });
      await page.evaluate(() => {
        document.documentElement.style.setProperty('--app-height', '1180px');
      });
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1024,
        height: 768,
        deviceScaleFactor: 2,
        mobile: false,
        screenWidth: 1024,
        screenHeight: 768
      });
      await page.evaluate(() => {
        window.dispatchEvent(new Event('pageshow'));
        window.dispatchEvent(new Event('orientationchange'));
        window.dispatchEvent(new Event('focus'));
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForFunction(() => {
        const shell = document.querySelector('.app-shell');
        const appHeight = getComputedStyle(document.documentElement).getPropertyValue('--app-height').trim();
        return window.innerWidth === 1024 && window.innerHeight === 768 && shell && Math.round(shell.getBoundingClientRect().height) === 768 && appHeight === '768px';
      }, { timeout: 6000 });
      await B.delay(100);

      const resumed = await page.evaluate(() => {
        const shell = document.querySelector('.app-shell').getBoundingClientRect();
        const nav = document.querySelector('.child-bottom-nav').getBoundingClientRect();
        const hits = [...document.querySelectorAll('.child-bottom-nav [data-action="child-tab"]')].map(el => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          const hitBtn = hit ? hit.closest('[data-action="child-tab"]') : null;
          return {
            id: el.dataset.id,
            hitId: hitBtn ? hitBtn.dataset.id : null,
            top: r.top,
            bottom: r.bottom
          };
        });
        return { shellHeight: Math.round(shell.height), navTop: nav.top, navBottom: nav.bottom, hits };
      });
      assert.equal((await ui(page)).childTab, 'earn', 'Resume keeps childTab on 赚星星 until tapped back');
      assert.equal(resumed.shellHeight, 768, 'App shell adapts to resumed viewport height');
      assert.ok(resumed.navTop >= 0 && resumed.navBottom <= 768, 'Bottom nav stays inside resumed viewport: ' + JSON.stringify(resumed));
      assert.deepEqual(resumed.hits.map(h => h.hitId), ['home', 'earn', 'shop'], 'All 3 bottom nav tabs respond cleanly to hit-testing after resume');

      await click(page, '.child-bottom-nav ' + action('child-tab', 'home'));
      await page.waitForSelector('.island-hero', { visible: true });
      await page.waitForFunction(() => {
        const primary = document.querySelector('.island-primary-col');
        const feed = document.querySelector('.island-feed-col');
        return primary && feed && feed.getBoundingClientRect().left > primary.getBoundingClientRect().right;
      }, { timeout: 6000 });
    } finally {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
        screenWidth: 390,
        screenHeight: 844
      });
    }
  });

  await Q.check('All Child & Parent vertical scrollers (including 历史记录 and #main) scroll reliably by touch and wheel on iPhone and iPad', async () => {
    try {
      // Seed additional point records via Parent so 历史记录 overflows vertically across all viewports.
      await click(page, action('preferences'));
      await click(page, action('switch-to-parent'));
      await page.waitForSelector('.sheet[data-form-kind="switchParent"]', { visible: true });
      await B.fillForm(page, { password: Q.PASSWORD });
      await click(page, Q.save);
      await page.waitForFunction(() => window.FamilyDemo.getUI().role === 'parent' && !window.FamilyDemo.getUI().form, { timeout: 10000 });

      let rev = (await env.api(page, '/api/state')).body.revision;
      env.clock(FIXED_NOW + 120000);
      for (let i = 1; i <= 14; i++) {
        if (i === 8) env.clock(FIXED_NOW + 240000);
        const res = await env.api(page, '/api/action', 'POST', {
          revision: rev,
          action: {
            id: 'scroll-seed-' + i,
            type: 'points.add',
            name: '滚动测试加分 #' + i,
            points: 2,
            categoryId: 'habits',
            reason: '长列表滚动验证记录第 ' + i + ' 条'
          }
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        rev = res.body.revision;
      }

      env.clock(FIXED_NOW + 360000);
      await click(page, action('preferences'));
      await click(page, action('switch-to-child'));
      await page.waitForFunction(() => window.FamilyDemo.getUI().role === 'child' && !window.FamilyDemo.getUI().form, { timeout: 10000 });

      rev = (await env.api(page, '/api/state')).body.revision;
      for (let i = 1; i <= 5; i++) {
        const res = await env.api(page, '/api/action', 'POST', {
          revision: rev,
          action: {
            id: 'child-scroll-req-' + i,
            type: 'points.request',
            name: '孩子申请滚动测试 #' + i,
            points: 3,
            reason: '完成任务记录第 ' + i + ' 项'
          }
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        rev = res.body.revision;
      }
      await page.reload({ waitUntil: 'load' });
      await Q.ready(page, familyId);

      for (const vp of [
        { name: 'iPhone', width: 390, height: 844, mobile: true },
        { name: 'iPad-Portrait', width: 820, height: 1180, mobile: false },
        { name: 'iPad-Landscape', width: 1024, height: 768, mobile: false }
      ]) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: 2,
          mobile: vp.mobile,
          screenWidth: vp.width,
          screenHeight: vp.height
        });
        await page.waitForFunction((w, h) => window.innerWidth === w && window.innerHeight === h, {}, vp.width, vp.height);
        await B.delay(120);

        await click(page, '.child-bottom-nav ' + action('child-tab', 'home'));
        await page.waitForSelector('.island-hero', { visible: true });

        // Scroll Child #main down first (when overflowing) so we verify #main scrolls AND restores scrollTop after closing a sheet.
        const mainScroll = await page.evaluate(() => {
          const m = document.getElementById('main');
          const overflow = m.scrollHeight - m.clientHeight;
          m.scrollTop = 120;
          return { overflow, scrollTop: Math.round(m.scrollTop) };
        });
        if (mainScroll.overflow > 20) {
          assert.ok(mainScroll.scrollTop > 0, vp.name + ' Child #main scrolls vertically: ' + JSON.stringify(mainScroll));
        }
        const mainScrolled = mainScroll.scrollTop;

        await click(page, (vp.name === 'iPad-Landscape' ? '.points-recent ' : '.island-requests-card ') + action('records'));
        await page.waitForSelector('.sheet[data-form-kind="records"]', { visible: true });
        await B.delay(100);

        if (vp.name === 'iPad-Landscape') {
          await page.evaluate(() => {
            document.documentElement.style.setProperty('--form-height', '1180px');
            document.documentElement.style.setProperty('--app-height', '1180px');
          });
          await B.delay(60);
        }

        const metrics = await page.evaluate(() => {
          const sheet = document.querySelector('.sheet[data-form-kind="records"]');
          const body = sheet ? sheet.querySelector('.sheet-body') : null;
          const sr = sheet.getBoundingClientRect();
          const br = body.getBoundingClientRect();
          body.scrollTop = 160;
          const progScroll = Math.round(body.scrollTop);
          body.scrollTop = 0;
          return {
            vh: window.innerHeight,
            sheetTop: Math.round(sr.top),
            sheetBottom: Math.round(sr.bottom),
            clientHeight: body.clientHeight,
            scrollHeight: body.scrollHeight,
            progScroll,
            touchX: Math.round(br.left + br.width / 2),
            touchStartY: Math.round(br.top + br.height * 0.72),
            touchEndY: Math.round(br.top + br.height * 0.22)
          };
        });
        assert.ok(metrics.sheetTop >= 0 && metrics.sheetBottom <= metrics.vh + 1, vp.name + ' 历史记录 sheet stays inside viewport: ' + JSON.stringify(metrics));
        assert.ok(metrics.scrollHeight > metrics.clientHeight + 100, vp.name + ' 历史记录 overflows vertically: ' + JSON.stringify(metrics));
        assert.ok(metrics.progScroll > 100, vp.name + ' 历史记录 scrolls programmatically');

        await touchSwipe(cdp, { startX: metrics.touchX, startY: metrics.touchStartY, endX: metrics.touchX, endY: metrics.touchEndY });
        await B.delay(150);
        const afterTouch = await page.$eval('.sheet[data-form-kind="records"] .sheet-body', el => {
          const v = Math.round(el.scrollTop);
          el.scrollTop = 0;
          return v;
        });
        assert.ok(afterTouch > 40, vp.name + ' 历史记录 responds to vertical touch scroll: ' + afterTouch);

        await page.mouse.move(metrics.touchX, Math.round((metrics.touchStartY + metrics.touchEndY) / 2));
        await page.mouse.wheel({ deltaY: 220 });
        await B.delay(120);
        const afterWheel = await page.$eval('.sheet[data-form-kind="records"] .sheet-body', el => Math.round(el.scrollTop));
        assert.ok(afterWheel > 20, vp.name + ' 历史记录 responds to wheel scroll: ' + afterWheel);

        if (vp.mobile) {
          // Verify edge-swipe listener still attaches on demand and dismisses after touch scrolling inside the sheet.
          await touchSwipe(cdp, { startX: 10, startY: 420, endX: 260, endY: 424 });
          await B.noSheet(page);
        } else {
          await click(page, '.sheet-header ' + action('form-close'));
          await B.noSheet(page);
        }

        const mainRestored = await page.$eval('#main', el => Math.round(el.scrollTop));
        assert.ok(mainRestored >= mainScrolled - 2, vp.name + ' closing 历史记录 restores #main scroll position: ' + mainRestored + ' vs ' + mainScrolled);
      }

      // 兑换记录 in 心愿铺 opens 历史记录 directly on 礼品兑换 tab.
      await click(page, '.child-bottom-nav ' + action('child-tab', 'shop'));
      await page.waitForSelector('.island-shop-page', { visible: true });
      await click(page, '.island-shop-page ' + action('rewards-history'));
      await page.waitForSelector('.sheet[data-form-kind="records"]', { visible: true });
      const activeHistoryTab = await page.$eval('.sheet[data-form-kind="records"] .history-tabs .day-tab.active', el => ({
        id: el.dataset.id,
        pressed: el.getAttribute('aria-pressed')
      }));
      assert.deepEqual(activeHistoryTab, { id: 'redemptions', pressed: 'true' }, '兑换记录 opens directly on 礼品兑换 tab');
      await click(page, '.sheet-header ' + action('form-close'));
      await B.noSheet(page);
      await click(page, '.island-shop-page .island-back-btn');
      await page.waitForSelector('.island-hero', { visible: true });
    } finally {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
        screenWidth: 390,
        screenHeight: 844
      });
    }
  });

  await Q.check('No uncaught page errors occurred during role switch or edge swipe gestures', async () => {
    assert.deepEqual(Q.report.pageErrors, []);
  });
});
