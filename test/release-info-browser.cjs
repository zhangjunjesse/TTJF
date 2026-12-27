'use strict';

// Release metadata browser acceptance for the parent 「管理与设置」 page.
// RELEASE_INFO_CASE=release node test/release-info-browser.cjs
// RELEASE_INFO_CASE=missing node test/release-info-browser.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Q = require('./saas-browser.cjs');
const { click, type, sa, action: a } = Q;

const CASE = process.env.RELEASE_INFO_CASE || 'release';
assert.ok(['release', 'missing'].includes(CASE), 'Unknown RELEASE_INFO_CASE');
Q.report.command = 'RELEASE_INFO_CASE=' + CASE + ' node test/release-info-browser.cjs';
Q.report.releaseInfoCase = CASE;
Q.report.testSourceHash = crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
Q.report.boundaries.push('Browser captures use headless Chromium viewports; physical iPhone/iPad Safari remains a separate release check.');

const M1 = { version: '0.15.0+4d0e89591578', updatedAt: '2026-12-17T04:15:30.000Z' };
const M2 = { version: '0.15.0+8f3a2c1d9e40.release-gate.20261225', updatedAt: '2026-12-24T16:05:09.000Z' };
const EXPECTED_M1 = '2026-12-17 12:15（北京时间）';
const EXPECTED_M2 = '2026-12-25 00:05（北京时间）';
const NOW = Date.parse('2026-12-22T03:28:45.000Z');
const SETTINGS_ACTIONS = ['point-categories', 'point-list', 'reward-list', 'saas-account', 'family-settings', 'switch-to-child', 'sound', 'display', 'push-toggle', 'export', 'saas-logout'];
let env, page, familyId;
const releaseProgress = { case: CASE, checks: [] };
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function progress(message) {
  releaseProgress.checks.push({ at: new Date().toISOString(), message });
  fs.mkdirSync(Q.OUT, { recursive: true });
  fs.writeFileSync(path.join(Q.OUT, 'release-progress.json'), JSON.stringify(releaseProgress, null, 2) + '\n');
  console.log(message);
}

async function selectAndReady(target, id) {
  await target.waitForFunction(() => {
    const state = window.FamilySaas && window.FamilySaas.status();
    return state && !['checking', 'loading-family'].includes(state.view);
  }, { timeout: 12000 });
  if ((await Q.status(target)).view === 'families') await click(target, sa('select-family', id));
  if ((await Q.status(target)).view === 'role-select') await Q.selectRole(target, 'parent');
  await Q.ready(target, id);
}
async function reload(target, id) {
  await target.reload({ waitUntil: 'load' });
  await selectAndReady(target, id);
  await Q.home(target);
}
async function openSettings(target) {
  await Q.home(target);
  await click(target, a('preferences'));
  await target.waitForSelector('.sheet[data-form-kind="preferences"] .preferences-panel', { visible: true });
}
async function readRelease(target) {
  await target.waitForSelector('.preferences-release .release-values', { visible: true, timeout: 8000 });
  return target.evaluate(() => {
    const section = document.querySelector('.preferences-release');
    const body = document.querySelector('.sheet-body');
    const sheet = document.querySelector('.sheet');
    const rows = [...section.querySelectorAll('.release-values > div')].map(row => ({
      label: row.querySelector('dt')?.textContent.trim(), value: row.querySelector('dd')?.textContent.trim(), key: row.querySelector('dd')?.dataset.release
    }));
    const values = [...section.querySelectorAll('dd')].map(node => {
      const r = node.getBoundingClientRect();
      return { text: node.textContent.trim(), key: node.dataset.release, clientWidth: node.clientWidth, scrollWidth: node.scrollWidth, height: r.height,
        whiteSpace: getComputedStyle(node).whiteSpace, overflowWrap: getComputedStyle(node).overflowWrap };
    });
    const rowRects = [...section.querySelectorAll('.release-values > div')].map(row => { const r = row.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; });
    const headingId = section.getAttribute('aria-labelledby');
    const heading = headingId && document.getElementById(headingId);
    return {
      title: document.getElementById('sheet-title')?.textContent.trim(),
      sectionCount: document.querySelectorAll('.preferences-release').length,
      insideDetails: !!section.closest('details'),
      headingId, heading: heading ? heading.textContent.trim() : null,
      rows, values, rowRects,
      bodyScrollWidth: body.scrollWidth, bodyClientWidth: body.clientWidth,
      docScrollWidth: document.documentElement.scrollWidth, innerWidth, innerHeight,
      sheetRect: (() => { const r = sheet.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; })(),
      sheetText: sheet.textContent
    };
  });
}
async function assertText(target, expectedVersion, expectedTime) {
  const info = await readRelease(target);
  assert.equal(info.title, '管理与设置');
  assert.equal(info.sectionCount, 1, 'exactly one release section, no duplicate DOM');
  assert.equal(info.insideDetails, false, 'version information is not hidden inside a folded item');
  assert.equal(info.heading, '版本信息');
  assert.equal(info.headingId && await target.$eval('#' + info.headingId, node => node.textContent.trim()), '版本信息');
  assert.deepEqual(info.rows.map(row => row.label), ['版本号', '更新时间']);
  assert.deepEqual(info.rows.map(row => row.key), ['version', 'updatedAt']);
  assert.equal(info.rows[0].value, expectedVersion);
  assert.equal(info.rows[1].value, expectedTime);
  assert.equal(info.sheetText.includes('0.12.0'), false, 'stale hardcoded application-version is never displayed');
  return info;
}
async function assertLayout(target, name, { screenshot = true } = {}) {
  await openSettings(target);
  const info = await readRelease(target);
  await target.$eval('.sheet-body', body => { body.scrollTop = 0; });
  if (screenshot) await Q.shot(target, name + '-settings-top');
  await target.$eval('.preferences-release', node => node.scrollIntoView({ block: 'center' }));
  await target.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const layout = await target.evaluate(actions => {
    const body = document.querySelector('.sheet-body'), sheet = document.querySelector('.sheet');
    const bodyRect = body.getBoundingClientRect(), sheetRect = sheet.getBoundingClientRect();
    const section = document.querySelector('.preferences-release');
    const list = actions.slice();
    if (window.__TTJF_GROVE__ === true) list.splice(3, 0, 'grove-manage');
    const rows = list.map(action => {
      const el = document.querySelector('.sheet .preferences-panel [data-action="' + action + '"]');
      if (!el) return { action, missing: true };
      el.scrollIntoView({ block: 'center' });
      const rect = el.getBoundingClientRect();
      const at = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return { action, width: rect.width, height: rect.height, disabled: el.disabled === true,
        label: el.getAttribute('aria-label') || el.textContent.trim().replace(/\s+/g, ' '),
        visible: rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden',
        covered: !(at && (at === el || el.contains(at))), inViewport: rect.top >= -1 && rect.bottom <= innerHeight + 1 };
    });
    const capabilities = document.getElementById('preferences-capabilities-toggle');
    if (capabilities) {
      capabilities.scrollIntoView({ block: 'center' });
      const r = capabilities.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      rows.push({ action: 'preferences-capabilities-toggle', width: r.width, height: r.height, disabled: false,
        label: capabilities.textContent.trim().replace(/\s+/g, ' '), visible: r.width > 0 && r.height > 0, covered: !(at && (at === capabilities || capabilities.contains(at))), inViewport: r.top >= -1 && r.bottom <= innerHeight + 1 });
    }
    section.scrollIntoView({ block: 'center' });
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
      const sectionRect = section.getBoundingClientRect();
      const dd = [...section.querySelectorAll('dd')].map(node => { const r = node.getBoundingClientRect(); return { key: node.dataset.release, left: r.left, right: r.right, top: r.top, bottom: r.bottom, clientWidth: node.clientWidth, scrollWidth: node.scrollWidth }; });
      const rowRects = [...section.querySelectorAll('.release-values > div')].map(row => { const r = row.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
      resolve({
        innerWidth, innerHeight, docScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: body.scrollWidth, bodyClientWidth: body.clientWidth,
        sheetRect: { left: sheetRect.left, right: sheetRect.right, top: sheetRect.top, bottom: sheetRect.bottom },
        bodyRect: { left: bodyRect.left, right: bodyRect.right, top: bodyRect.top, bottom: bodyRect.bottom },
        sectionRect: { left: sectionRect.left, right: sectionRect.right, top: sectionRect.top, bottom: sectionRect.bottom },
        groveAvailable: window.__TTJF_GROVE__ === true,
        dd, rowRects, rows
      });
    })));
  }, SETTINGS_ACTIONS);
  if (screenshot) await Q.shot(target, name + '-settings-version');
  Q.report.releaseLayouts = Q.report.releaseLayouts || [];
  Q.report.releaseLayouts.push({ name, ...layout, info: { rows: info.rows, values: info.values } });
  assert.ok(layout.docScrollWidth <= layout.innerWidth + 1, `${name}: no horizontal page overflow`);
  assert.ok(layout.bodyScrollWidth <= layout.bodyClientWidth + 1, `${name}: no horizontal sheet overflow`);
  assert.ok(layout.sheetRect.left >= -1 && layout.sheetRect.right <= layout.innerWidth + 1, `${name}: sheet stays inside viewport`);
  for (const row of layout.rows) {
    assert.equal(row.missing, undefined, `${name}: missing existing settings action ${row.action}`);
    assert.equal(row.visible, true, `${name}: ${row.action} is visible`);
    assert.ok(row.width >= 47.9 && row.height >= 47.9, `${name}: ${row.action} touch target ${row.width}x${row.height}`);
    if (!row.disabled) assert.equal(row.covered, false, `${name}: ${row.action} is not covered`);
    assert.equal(row.inViewport, true, `${name}: ${row.action} is reachable after scrolling`);
  }
  assert.ok(layout.sectionRect.top >= layout.sheetRect.top - 1 && layout.sectionRect.bottom <= layout.sheetRect.bottom + 1, `${name}: release section stays inside the sheet`);
  assert.ok(layout.sectionRect.left >= layout.bodyRect.left - 1 && layout.sectionRect.right <= layout.bodyRect.right + 1, `${name}: release section stays inside the sheet body`);
  for (const value of layout.dd) {
    assert.ok(value.scrollWidth <= value.clientWidth + 1, `${name}: ${value.key} text is not truncated`);
    assert.ok(value.left >= layout.bodyRect.left - 1 && value.right <= layout.bodyRect.right + 1, `${name}: ${value.key} stays inside the sheet body`);
  }
  assert.ok(layout.rowRects[0].bottom <= layout.rowRects[1].top + 1, `${name}: version and update time rows do not overlap`);
  return { info, layout };
}
async function apiRelease(target, id) {
  const state = await env.api(target, '/api/state', 'GET', undefined, id);
  assert.equal(state.status, 200, JSON.stringify(state.body));
  const meta = await env.api(target, '/api/meta', 'GET', undefined, id);
  assert.equal(meta.status, 200, JSON.stringify(meta.body));
  assert.deepEqual(state.body.release, meta.body.release);
  return meta.body.release;
}

async function releaseScenario() {
  env = await Q.initialize({ releaseInfo: M1 });
  env.clock(NOW);
  page = await env.newPage({ width: 390, height: 844, controlledClock: true }); Q.active(page); page.setDefaultTimeout(8000);
  const ownerEmail = 'release-owner-' + Q.RUN + '@example.test';
  const memberEmail = 'release-member-' + Q.RUN + '@example.test';
  const otherEmail = 'release-other-' + Q.RUN + '@example.test';

  await Q.check('A1/A4/A5/C1/C7: a normal parent login opens 「管理与设置」 and shows M1 version and fixed Beijing time without clicking a folded section', async () => {
    progress('Creating isolated SaaS/SQLite fixture with M1 release metadata');
    await Q.registerAndVerify(page, ownerEmail);
    familyId = await Q.createFamily(page, '合成版本甲家庭', '合成甲宝');
    assert.deepEqual(await apiRelease(page, familyId), M1);
    await openSettings(page);
    const info = await assertText(page, M1.version, EXPECTED_M1);
    assert.equal(info.values.every(value => value.text !== '0.12.0'), true);
    const staticHtml = await (await fetch(env.origin + '/index.html')).text();
    assert.equal(staticHtml.includes('application-version'), false, 'the stale hardcoded application-version meta is gone');
    assert.equal(staticHtml.includes('0.12.0'), false);
    const pageHtmlHasHardcoded = await page.evaluate(() => document.documentElement.outerHTML.includes('application-version') || document.documentElement.outerHTML.includes('0.12.0'));
    assert.equal(pageHtmlHasHardcoded, false);
    const old = new Date(NOW).getTime();
    assert.notEqual(EXPECTED_M1, new Date(old).toISOString());
    await delay(1200);
    const still = await readRelease(page);
    assert.deepEqual(still.rows.map(row => row.value), [M1.version, EXPECTED_M1], 'time does not follow the page clock');
    await reload(page, familyId);
    await openSettings(page);
    await assertText(page, M1.version, EXPECTED_M1);
    Q.report.releaseInfo = { M1, expectedM1: EXPECTED_M1, serverNow: new Date(NOW).toISOString() };
    progress('A1/A4/A5/C1/C7 passed');
  });

  await Q.check('A2/B4: another family, an invited ordinary parent and a desktop context see the same M1 values', async () => {
    const other = await env.newPage({ width: 768, height: 1024, controlledClock: true });
    await other.goto(env.origin, { waitUntil: 'load' }); await Q.waitView(other, 'login');
    await Q.registerAndVerify(other, otherEmail);
    const otherFamily = await Q.createFamily(other, '合成版本乙家庭', '合成乙宝');
    await Q.ready(other, otherFamily);
    await openSettings(other);
    await assertText(other, M1.version, EXPECTED_M1);
    assert.deepEqual(await apiRelease(other, otherFamily), M1);
    await Q.home(other); await other.close();

    const member = await env.newPage({ width: 360, height: 640, controlledClock: true });
    await member.goto(env.origin, { waitUntil: 'load' }); await Q.waitView(member, 'login');
    await Q.registerAndVerify(member, memberEmail);
    const mailBefore = env.captured.length;
    const invitation = await env.api(page, '/api/families/' + familyId + '/invitations', 'POST', { email: memberEmail });
    assert.equal(invitation.status, 200, JSON.stringify(invitation.body));
    const inviteLink = env.mailLink(memberEmail, 'invite', mailBefore);
    await member.goto(inviteLink, { waitUntil: 'load' }); await Q.waitView(member, 'invite');
    await click(member, sa('accept-invite'));
    await selectAndReady(member, familyId);
    await openSettings(member);
    await assertText(member, M1.version, EXPECTED_M1);
    await assertLayout(member, 'after-phone-360x640');
    await member.close();

    const desktop = await env.newPage({ width: 1280, height: 800, controlledClock: true });
    await desktop.goto(env.origin, { waitUntil: 'load' }); await Q.waitView(desktop, 'login');
    await Q.login(desktop, ownerEmail, Q.PASSWORD, familyId);
    await openSettings(desktop);
    await assertText(desktop, M1.version, EXPECTED_M1);
    await assertLayout(desktop, 'after-desktop-1280x800');
    await desktop.close();
    assert.deepEqual(Q.report.pageErrors, []);
    progress('A2/B4 passed');
  });

  await Q.check('C2/C3/C4: phone and iPad viewports show complete release rows without covering existing settings', async () => {
    for (const [name, width, height] of [['after-phone-390x844', 390, 844], ['after-ipad-768x1024', 768, 1024], ['after-ipad-834x1194', 834, 1194], ['after-ipad-landscape-1024x768', 1024, 768]]) {
      await page.setViewport({ width, height, deviceScaleFactor: 1 });
      await delay(150);
      await assertLayout(page, name);
    }
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await Q.shot(page, 'after-phone-390x844-settings');
    progress('C2/C3/C4 and existing rows passed');
  });

  await Q.check('B1/B3/B6/C5/C8: refresh, child switch and ledger change keep the release rows; existing settings still open and toggles work', async () => {
    await reload(page, familyId);
    await openSettings(page);
    await assertText(page, M1.version, EXPECTED_M1);

    const before = await page.$eval('[data-action="sound"]', node => node.getAttribute('aria-checked'));
    await click(page, '[data-action="sound"]');
    await page.waitForFunction(previous => document.querySelector('[data-action="sound"]').getAttribute('aria-checked') !== previous, {}, before);
    await click(page, '[data-action="sound"]');
    await page.waitForFunction(previous => document.querySelector('[data-action="sound"]').getAttribute('aria-checked') === previous, {}, before);
    const capabilities = await page.$('#preferences-capabilities-toggle');
    assert.ok(capabilities, 'capabilities disclosure exists');
    await click(page, '#preferences-capabilities-toggle');
    assert.equal(await page.$eval('.preferences-capabilities', node => node.open), true);
    await click(page, '#preferences-capabilities-toggle');

    for (const [action, expectedKind] of [['point-categories', 'pointCategories'], ['point-list', 'point-list'], ['reward-list', 'reward-list'], ['family-settings', 'familySettings']]) {
      await click(page, a(action));
      await page.waitForFunction(kind => window.FamilyDemo.getUI().form === kind, { timeout: 8000 }, expectedKind);
      await Q.home(page);
      await openSettings(page);
      await assertText(page, M1.version, EXPECTED_M1);
    }
    const exportMarker = await page.$('[data-action="export"]');
    assert.ok(exportMarker, 'export row exists');
    await click(page, '[data-action="export"]');
    await page.waitForFunction(() => document.getElementById('toast')?.textContent.includes('记录已导出'), { timeout: 5000 });
    await openSettings(page);

    await click(page, a('switch-to-child'));
    await page.waitForFunction(() => window.FamilyDemo.getUI().role === 'child', { timeout: 8000 });
    await Q.home(page);
    await click(page, a('preferences'));
    await page.waitForFunction(() => document.getElementById('sheet-title')?.textContent.trim() === '设置', { timeout: 8000 });
    assert.equal(await page.$('.preferences-release'), null, 'child settings keep the original content without a parent release section');
    const childText = await page.$eval('.sheet', node => node.textContent);
    assert.equal(childText.includes('版本信息'), false);
    await click(page, a('switch-to-parent'));
    await page.waitForSelector('#editor-form [name="password"]', { visible: true });
    await type(page, '#editor-form [name="password"]', Q.PASSWORD);
    await click(page, Q.save);
    await page.waitForFunction(() => { const ui = window.FamilyDemo.getUI(); return ui.role === 'parent' && !ui.auth; }, { timeout: 10000 });
    await Q.home(page);
    await openSettings(page);
    await assertText(page, M1.version, EXPECTED_M1);

    const state = await env.api(page, '/api/state');
    const award = await env.api(page, '/api/action', 'POST', { revision: state.body.revision, action: { id: 'release-ledger-' + Q.RUN, type: 'points.add', name: '合成版本验证加分', points: 1, reason: '' } });
    assert.equal(award.status, 200, JSON.stringify(award.body));
    assert.deepEqual(award.body.release, M1);
    await reload(page, familyId);
    await openSettings(page);
    await assertText(page, M1.version, EXPECTED_M1);

    const sound = await page.$eval('[data-action="sound"]', node => node.getAttribute('aria-checked'));
    assert.equal(typeof sound, 'string');
    assert.deepEqual(Q.report.pageErrors, []);
    progress('B1/B3/B6/C5/C8 passed');
  });

  await Q.check('A3/A6/B5: after deploying M2 and restarting the service, ordinary reload shows the new long version and fixed time on phone and desktop', async () => {
    const desktop = await env.newPage({ width: 1280, height: 800, controlledClock: true });
    await desktop.goto(env.origin, { waitUntil: 'load' }); await Q.waitView(desktop, 'login');
    await Q.login(desktop, ownerEmail, Q.PASSWORD, familyId);
    await openSettings(desktop);
    await assertText(desktop, M1.version, EXPECTED_M1);
    await Q.home(desktop);

    env.setReleaseInfo(M2);
    await env.restart();
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await reload(page, familyId);
    await openSettings(page);
    const info = await assertText(page, M2.version, EXPECTED_M2);
    assert.ok(M2.version.length > 30, 'long version identifier');
    assert.ok(info.values[0].height >= 18);
    const { layout } = await assertLayout(page, 'after-m2-phone-390x844');
    assert.equal(layout.dd.length, 2);
    await reload(page, familyId);
    await openSettings(page);
    await assertText(page, M2.version, EXPECTED_M2);
    await reload(desktop, familyId);
    await openSettings(desktop);
    await assertText(desktop, M2.version, EXPECTED_M2);
    await desktop.close();
    Q.report.releaseInfo.M2 = M2;
    Q.report.releaseInfo.expectedM2 = EXPECTED_M2;
    assert.deepEqual(Q.report.pageErrors, []);
    progress('A3/A6/B5 passed');
  });

  await Q.check('B2: logout and a fresh normal login read back the same M2 release values', async () => {
    await Q.home(page);
    await Q.logout(page);
    await Q.login(page, ownerEmail, Q.PASSWORD, familyId);
    await openSettings(page);
    await assertText(page, M2.version, EXPECTED_M2);
    await assertLayout(page, 'after-m2-relogin-390x844');
    assert.deepEqual(Q.report.pageErrors, []);
    progress('B2 passed');
  });
}

async function missingScenario() {
  env = await Q.initialize({ releaseInfo: null });
  env.clock(NOW);
  page = await env.newPage({ width: 390, height: 844, controlledClock: true }); Q.active(page); page.setDefaultTimeout(8000);
  const email = 'release-missing-' + Q.RUN + '@example.test';
  await Q.check('D1: missing release metadata still opens 「管理与设置」 and shows explicit unavailable values without the stale hardcode', async () => {
    progress('Creating isolated SaaS/SQLite fixture without release metadata');
    await Q.registerAndVerify(page, email);
    familyId = await Q.createFamily(page, '合成无元信息家庭', '合成无信息宝');
    const state = await env.api(page, '/api/state');
    assert.equal(state.status, 200);
    assert.equal(state.body.release, null);
    const meta = await env.api(page, '/api/meta');
    assert.equal(meta.status, 200);
    assert.equal(meta.body.release, null);
    await openSettings(page);
    await page.waitForSelector('.preferences-release .release-values', { visible: true });
    const info = await readRelease(page);
    assert.equal(info.title, '管理与设置');
    assert.equal(info.sectionCount, 1);
    assert.deepEqual(info.rows.map(row => row.label), ['版本号', '更新时间']);
    assert.deepEqual(info.rows.map(row => row.value), ['暂不可用', '暂不可用']);
    assert.equal(info.sheetText.includes('0.12.0'), false);
    const staticHtml = await (await fetch(env.origin + '/index.html')).text();
    assert.equal(staticHtml.includes('application-version'), false);
    assert.equal(staticHtml.includes('0.12.0'), false);
    await Q.shot(page, 'missing-phone-390x844-settings-top');
    await page.$eval('.preferences-release', node => node.scrollIntoView({ block: 'center' }));
    await Q.shot(page, 'missing-phone-390x844-settings-version');
    const before = await page.$eval('[data-action="sound"]', node => node.getAttribute('aria-checked'));
    await click(page, '[data-action="sound"]');
    await page.waitForFunction(previous => document.querySelector('[data-action="sound"]').getAttribute('aria-checked') !== previous, {}, before);
    await click(page, a('point-categories'));
    await page.waitForFunction(() => window.FamilyDemo.getUI().form === 'pointCategories', { timeout: 8000 });
    await Q.home(page);
    await openSettings(page);
    const again = await readRelease(page);
    assert.deepEqual(again.rows.map(row => row.value), ['暂不可用', '暂不可用']);
    assert.deepEqual(Q.report.pageErrors, []);
    Q.report.missingRelease = { apiState: state.body.release, apiMeta: meta.body.release, rows: info.rows };
    progress('D1 passed');
  });
}

Q.execute(async () => {
  await (CASE === 'missing' ? missingScenario : releaseScenario)();
  assert.deepEqual(Q.report.pageErrors, []);
  progress('Selected browser case passed');
});
