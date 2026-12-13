'use strict';

// iPad-sized typing regression for the child point request and the five parent
// forms that gained page-memory drafts. The layout viewport stays at the real
// iPad size; only visualViewport changes, as it does with Safari's software
// keyboard. BROWSER_PATH / TEST_ARTIFACT_DIR are honoured by the shared harness.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Q = require('./saas-browser.cjs');
const { B, action: a, click } = Q;

const PORTRAIT = { width: 768, height: 1024 };
const LANDSCAPE = { width: 1024, height: 768 };
const field = name => '#editor-form [name="' + name + '"]';
const SUBMIT = '.sheet-save[type="submit"][form="editor-form"]';
const DRAFT_KEY = 'little-steps-drafts-v03';
// 1x1 PNG used only for the isolated photo-return check.
const PHOTO_FIXTURE = path.join(os.tmpdir(), 'ttjf-ipad-typing-photo-' + process.pid + '.png');
fs.writeFileSync(PHOTO_FIXTURE, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=', 'base64'));
let env, page, cdp, familyId, originalLayout;

Q.report.keyboard = {
  case: 'ipad-typing',
  viewports: [PORTRAIT, LANDSCAPE],
  boundary: 'Chromium DOM and real pointer/text/CDP IME input with mocked visualViewport geometry on iPad portrait and landscape viewports; no physical iPad, Safari, OS keyboard or real Chinese IME validation.'
};

const CASE = process.env.IPAD_TYPING_CASE ? new RegExp(process.env.IPAD_TYPING_CASE) : null;
async function check(label, fn) {
  if (CASE && !CASE.test(label)) return;
  await Q.check(label, fn);
}

function progress(message, measurement) {
  Q.report.keyboard.measurements = Q.report.keyboard.measurements || [];
  if (measurement) Q.report.keyboard.measurements.push({ message, ...measurement });
}

async function installViewport() {
  await page.evaluateOnNewDocument(() => {
    const viewport = window.visualViewport;
    if (!viewport) throw new Error('The iPad typing regression needs visualViewport');
    const nativeHeight = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(viewport), 'height').get.bind(viewport);
    const nativeWidth = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(viewport), 'width').get.bind(viewport);
    const current = { height: null, offsetTop: 0, scale: 1 };
    const events = []; let windowResizes = 0;
    Object.defineProperties(viewport, {
      height: { configurable: true, get: () => current.height === null ? nativeHeight() : current.height },
      width: { configurable: true, get: () => nativeWidth() / current.scale },
      scale: { configurable: true, get: () => current.scale },
      offsetTop: { configurable: true, get: () => current.offsetTop },
      pageTop: { configurable: true, get: () => scrollY + current.offsetTop }
    });
    window.addEventListener('resize', () => { windowResizes++; });
    window.__qaKeyboardViewport = {
      get windowResizes() { return windowResizes; }, events,
      apply(next, event) {
        Object.assign(current, next);
        // These masks make real mouse hit tests fail outside the visible area.
        // They never resize the document or cover any part of the tested area.
        for (const position of ['top', 'bottom']) {
          let mask = document.querySelector('[data-qa-keyboard-mask="' + position + '"]');
          if (!mask) {
            mask = document.createElement('div'); mask.dataset.qaKeyboardMask = position;
            mask.setAttribute('aria-hidden', 'true'); document.body.appendChild(mask);
          }
          const top = position === 'top' ? 0 : viewport.offsetTop + viewport.height;
          const height = position === 'top' ? viewport.offsetTop : Math.max(0, innerHeight - top);
          mask.style.cssText = 'position:fixed;left:0;right:0;z-index:2147483647;background:#252830;top:' + top + 'px;height:' + height + 'px;';
        }
        events.push({ type: event, height: viewport.height, offsetTop: viewport.offsetTop, scale: viewport.scale });
        viewport.dispatchEvent(new Event(event));
      }
    };
  });
}

async function measure(selector) {
  return page.$eval(selector, node => {
    const viewport = visualViewport, sheet = node.closest('.sheet'), body = node.closest('.sheet-body');
    const rect = element => element && element.getBoundingClientRect().toJSON();
    const r = node.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return {
      selector: node.name || node.getAttribute('aria-label') || node.type, rect: rect(node), panel: rect(sheet), body: rect(body),
      scrollTop: body && body.scrollTop, scrollHeight: body && body.scrollHeight,
      focused: node === document.activeElement,
      hit: !!hit && (hit === node || node.contains(hit)),
      font: getComputedStyle(node).fontSize,
      viewport: { top: viewport.offsetTop, bottom: viewport.offsetTop + viewport.height, height: viewport.height, width: viewport.width, scale: viewport.scale },
      layout: { width: innerWidth, height: innerHeight, clientHeight: document.documentElement.clientHeight, scrollY, windowResizes: window.__qaKeyboardViewport.windowResizes },
      appHeight: getComputedStyle(document.documentElement).getPropertyValue('--app-height').trim(),
      formHeight: getComputedStyle(document.documentElement).getPropertyValue('--form-height').trim()
    };
  });
}

function within(rect, top, bottom, label) {
  assert.ok(rect.width > 0 && rect.height > 0 && rect.left >= -1 && rect.right <= originalLayout.width + 1 &&
    rect.top >= top - 1 && rect.bottom <= bottom + 1, label + ': ' + JSON.stringify(rect) + ' visible=' + top + '..' + bottom);
}

async function visible(selector, label, focused = false) {
  const result = await measure(selector); progress(label, result);
  assert.deepEqual(result.layout, originalLayout, label + ': keyboard must not change the layout viewport or dispatch window.resize');
  within(result.panel, result.viewport.top, result.viewport.bottom, label + ': complete dialog');
  within(result.rect, Math.max(result.viewport.top, result.body ? result.body.top : result.panel.top),
    Math.min(result.viewport.bottom, result.body ? result.body.bottom : result.panel.bottom), label + ': control');
  assert.equal(result.hit, true, label + ': control is hit-testable');
  if (focused) assert.equal(result.focused, true, label + ': keyboard focus survives');
  return result;
}

async function noHorizontalOverflow(label) {
  const result = await page.evaluate(() => {
    const body = document.querySelector('.sheet-body');
    return {
      width: innerWidth, documentWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth,
      sheet: body && { width: body.clientWidth, scrollWidth: body.scrollWidth, height: body.clientHeight, scrollHeight: body.scrollHeight }
    };
  });
  progress(label, result);
  assert.ok(result.documentWidth <= result.width + 1, label + ': document has no horizontal overflow');
  assert.ok(result.bodyWidth <= result.width + 1, label + ': body has no horizontal overflow');
  if (result.sheet) assert.ok(result.sheet.scrollWidth <= result.sheet.width + 1, label + ': form has no horizontal overflow');
}

async function settle() {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await B.delay(120);
}

async function keyboard(next, event, name) {
  await page.evaluate(({ next, event }) => window.__qaKeyboardViewport.apply(next, event), { next, event });
  await settle();
  await Q.shot(page, name);
}

async function resetKeyboard(name) {
  await page.evaluate(() => window.__qaKeyboardViewport.apply({ height: innerHeight, offsetTop: 0, scale: 1 }, 'resize'));
  await settle();
  if (name) await Q.shot(page, name);
}

async function layoutNow() {
  originalLayout = await page.evaluate(() => ({
    width: innerWidth, height: innerHeight,
    clientHeight: document.documentElement.clientHeight, scrollY,
    windowResizes: window.__qaKeyboardViewport.windowResizes
  }));
  return originalLayout;
}

async function reloadHome() {
  await page.reload({ waitUntil: 'load' });
  await Q.ready(page, familyId);
  await Q.home(page);
  await settle();
  await layoutNow();
}

async function openFormKind(kind) {
  await page.waitForSelector('.sheet[data-form-kind="' + kind + '"]', { visible: true });
  await settle();
}

async function closeSheet() {
  const sheet = await page.$('.sheet');
  if (!sheet) return;
  const kind = await page.$eval('.sheet', node => node.dataset.formKind);
  const back = await page.$('.sheet .sheet-nav-start button');
  if (back) await click(page, '.sheet .sheet-nav-start button');
  else await click(page, '.sheet .sheet-close-btn');
  await settle();
  await page.waitForFunction(previous => {
    const next = document.querySelector('.sheet');
    return !next || next.dataset.formKind !== previous;
  }, { timeout: 8000 }, kind);
}

async function fill(selector, value) {
  await click(page, selector);
  await page.$eval(selector, node => { node.focus(); if (node.select) node.select(); });
  await page.keyboard.press('Backspace');
  if (value) await page.keyboard.type(String(value));
  await settle();
}

async function switchToChild() {
  await Q.home(page);
  await click(page, a('preferences')); await click(page, a('switch-to-child'));
  await page.waitForFunction(() => window.FamilyDemo.getUI().role === 'child' && !window.FamilyDemo.getUI().form, { timeout: 10000 });
}

async function switchToParent() {
  const changed = await env.api(page, '/api/auth/role', 'POST', { role: 'parent', password: Q.PASSWORD });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  await reloadHome();
  assert.equal((await Q.ui(page)).role, 'parent', 'The session is back in Parent mode');
}

async function installFaultInjector() {
  await page.evaluate(() => {
    if (window.__qaFaultInstalled) return;
    window.__qaFaultInstalled = true;
    const send = XMLHttpRequest.prototype.send;
    window.__qaFaultSend = send;
    XMLHttpRequest.prototype.send = function () {
      const fault = window.__qaFault;
      if (fault && this.__qaPath === '/api/action' && this.__qaMethod === 'POST') {
        window.__qaFault = null;
        const xhr = this;
        setTimeout(() => {
          if (fault.mode === 'abort') { if (xhr.onerror) xhr.onerror(new Event('error')); return; }
          Object.defineProperty(xhr, 'status', { configurable: true, get: () => 409 });
          Object.defineProperty(xhr, 'responseText', { configurable: true, get: () => JSON.stringify(fault.body) });
          if (xhr.onload) xhr.onload(new Event('load'));
        }, 25);
        return;
      }
      return window.__qaFaultSend.apply(this, arguments);
    };
  });
}

async function armFault(mode, body) {
  await installFaultInjector();
  await page.evaluate(fault => { window.__qaFault = fault; }, { mode, body: body || null });
}

async function formErrorText() {
  return page.evaluate(() => {
    const el = document.getElementById('form-error');
    return el && !el.hidden ? el.textContent : '';
  });
}

async function waitFormError(fragment) {
  await page.waitForFunction(text => {
    const el = document.getElementById('form-error');
    return !!el && !el.hidden && el.textContent.includes(text);
  }, { timeout: 10000 }, fragment);
}

function actionPosts(marker, type) {
  return env.calls.slice(marker).filter(call => call.method === 'POST' && call.path === '/api/action' && (!type || (call.action && call.action.type === type)));
}

async function openChildTab(id) {
  await click(page, '.child-bottom-nav ' + a('child-tab', id));
  await page.waitForFunction(expected => window.FamilyDemo.getUI().childTab === expected, { timeout: 8000 }, id);
  await settle();
}

async function seedFamily() {
  const actions = [
    { id: 'ipad-preset-read', type: 'pointItem.save', item: { id: 'ipad-preset-read', name: '独立阅读', points: 3, categoryId: 'study', enabled: true } },
    { id: 'ipad-preset-clean', type: 'pointItem.save', item: { id: 'ipad-preset-clean', name: '整理房间', points: 5, categoryId: 'habits', enabled: true } },
    { id: 'ipad-gift-lego', type: 'reward.save', reward: { id: 'ipad-gift-lego', name: '乐高积木', points: 8, category: 'daily', enabled: true, icon: 'pencil' } },
    { id: 'ipad-seed-points', type: 'points.add', name: '合成初始积分', points: 20, categoryId: 'chores', reason: '隔离测试数据' }
  ];
  let revision = (await env.api(page, '/api/state')).body.revision;
  for (const action of actions) {
    const response = await env.api(page, '/api/action', 'POST', { revision, action });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    revision = response.body.revision;
  }
  await page.reload({ waitUntil: 'load' });
  await Q.ready(page, familyId);
  await Q.home(page);
}

Q.execute(async () => {
  Q.phase('ipad-typing');
  env = await Q.initialize();
  page = await env.newPage(PORTRAIT); Q.active(page);
  page.setDefaultTimeout(8000);
  await installViewport();
  await Q.registerAndVerify(page, 'ipad-typing-' + Q.RUN + '@example.test');
  familyId = await Q.createFamily(page, '合成iPad打字测试家', '小星', null);
  await Q.waitView(page, 'role-select');
  await Q.selectRole(page, 'parent');
  await Q.ready(page, familyId);
  await seedFamily();
  await layoutNow();
  await switchToChild();

  await check('A1: child gift request stays tap-only and writes one request', async () => {
    await openChildTab('shop');
    await page.waitForSelector('.island-shop-page', { visible: true });
    const redeem = await page.$('.island-shop-page [data-action="redeem"]');
    assert.ok(redeem, 'Child shop exposes a redeem action');
    await click(page, '.island-shop-page [data-action="redeem"]');
    await openFormKind('request');
    const textFields = await page.$$eval('#editor-form input:not([type="hidden"]),#editor-form textarea', nodes => nodes.map(node => node.name));
    assert.deepEqual(textFields, [], 'Gift request must not ask the child to type a gift name');
    assert.match(await page.$eval('.sheet-body', node => node.innerText), /乐高积木/, 'Gift request reuses the existing gift name');
    await click(page, SUBMIT); await settle();
    await page.waitForFunction(() => !document.querySelector('.sheet'), { timeout: 8000 });
    const pending = (await Q.snapshot(page)).requests.filter(row => row.status === 'pending');
    assert.equal(pending.length, 1, 'One gift request is created');
    assert.equal(pending[0].name, '乐高积木');
  });

  await check('A2/B1: preset pointRequest opens without a field focus or keyboard and restores its draft', async () => {
    await openChildTab('earn');
    const eventsBefore = await page.evaluate(() => window.__qaKeyboardViewport.events.length);
    await click(page, '.island-earn-page ' + a('child-earn-preset', 'ipad-preset-read'));
    await openFormKind('pointRequest');
    const focus = await page.evaluate(() => {
      const name = document.querySelector('#editor-form [name="name"]');
      const active = document.activeElement;
      return {
        nameFocused: active === name,
        activeTag: active && active.tagName,
        activeIsField: !!(active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)),
        events: window.__qaKeyboardViewport.events.length,
        layout: { width: innerWidth, height: innerHeight, clientHeight: document.documentElement.clientHeight, scrollY, windowResizes: window.__qaKeyboardViewport.windowResizes },
        name: name && name.value,
        points: document.querySelector('#editor-form [name="points"]').value,
        reason: document.querySelector('#editor-form [name="reason"]').value,
        saveDisabled: document.querySelector('.sheet-save').disabled
      };
    });
    assert.equal(focus.nameFocused, false, 'Preset open must not focus the name input');
    assert.equal(focus.activeIsField, false, 'Preset open must not focus any editable field');
    assert.equal(focus.activeTag, 'BUTTON', 'Preset open lands on a neutral button');
    assert.equal(focus.events, eventsBefore, 'Preset open must not trigger keyboard viewport geometry');
    assert.deepEqual(focus.layout, originalLayout, 'Preset open must not resize the layout viewport');
    assert.equal(focus.name, '独立阅读', 'Preset name is prefilled');
    assert.equal(focus.points, '3', 'Preset points are prefilled');
    assert.equal(focus.reason, '', 'The seeded preset has no reason');
    assert.equal(focus.saveDisabled, false, 'Preset request can be submitted immediately');
    await Q.shot(page, 'ipad-preset-open');

    // The child can still choose to edit; focusing name is the explicit action.
    await click(page, field('name'));
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#editor-form [name="name"]')), true,
      'Tapping name explicitly focuses it');
    await keyboard({ height: 500, offsetTop: 84 }, 'resize', 'ipad-preset-name-keyboard');
    await visible(field('name'), 'Preset name stays visible above the keyboard', true);
    await visible(SUBMIT, 'Preset submit stays visible above the keyboard');
    await keyboard({ height: PORTRAIT.height, offsetTop: 0 }, 'resize', 'ipad-preset-keyboard-dismissed');

    // Draft restore on the preset path must not focus name or raise the keyboard.
    await fill(field('reason'), '先读一章');
    await closeSheet();
    const reopenEvents = await page.evaluate(() => window.__qaKeyboardViewport.events.length);
    await click(page, '.island-earn-page ' + a('child-earn-preset', 'ipad-preset-read'));
    await openFormKind('pointRequest');
    const reopened = await page.evaluate(() => ({
      nameFocused: document.activeElement === document.querySelector('#editor-form [name="name"]'),
      activeIsField: /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || ''),
      reason: document.querySelector('#editor-form [name="reason"]').value,
      events: window.__qaKeyboardViewport.events.length
    }));
    assert.equal(reopened.nameFocused, false, 'A restored preset draft does not focus name');
    assert.equal(reopened.activeIsField, false, 'A restored preset draft focuses no editable field');
    assert.equal(reopened.reason, '先读一章', 'The preset draft reason is restored');
    assert.equal(reopened.events, reopenEvents, 'Restoring the draft does not trigger keyboard geometry');

    // A4: an empty reason is accepted for the point request.
    await fill(field('reason'), '');
    await click(page, SUBMIT); await settle();
    await page.waitForFunction(() => !document.querySelector('.sheet'), { timeout: 8000 });
    const pending = (await Q.snapshot(page)).pointRequests.filter(row => row.status === 'pending' && row.name === '独立阅读');
    assert.equal(pending.length, 1, 'The preset request is written once');
    assert.equal(pending[0].reason, '', 'An empty reason is accepted');

    await click(page, '.island-earn-page ' + a('child-point-request'));
    await openFormKind('pointRequest');
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#editor-form [name="name"]')), true,
      'Custom point request still enters at the required name field');
    await closeSheet();
  });

  // Clear page-memory drafts before the geometry checks.
  await reloadHome();

  await check('B2/B6: iPad portrait and landscape keep fields, footer and caret visible above the keyboard', async () => {
    await openChildTab('earn');
    await click(page, '.island-earn-page ' + a('child-point-request'));
    await openFormKind('pointRequest');
    await fill(field('name'), '整理书桌');
    await fill(field('reason'), '今天把书桌收干净');
    await page.$eval(field('name'), node => { window.__qaIpadField = { node, start: node.selectionStart, end: node.selectionEnd }; });

    await click(page, field('name')); await settle();
    await keyboard({ height: 500, offsetTop: 84 }, 'resize', 'ipad-portrait-keyboard');
    const portraitName = await visible(field('name'), 'Portrait name visible above keyboard', true);
    await visible(SUBMIT, 'Portrait submit visible above keyboard');
    assert.equal(portraitName.appHeight, '500px', 'App height follows visualViewport');
    assert.equal(portraitName.font, '16px', 'pointRequest name uses at least 16px');
    assert.equal((await measure(field('reason'))).font, '16px', 'pointRequest reason uses at least 16px');
    assert.ok((await measure(SUBMIT)).rect.height >= 48, 'Submit target is at least 48px tall');
    await noHorizontalOverflow('Portrait keyboard');
    // Focusing the lower field scrolls it into the visible keyboard area.
    await page.$eval(field('reason'), node => node.focus({ preventScroll: false })); await settle();
    await visible(field('reason'), 'Portrait reason visible after it is focused', true);
    await visible(SUBMIT, 'Portrait submit stays visible with the reason focused');
    await resetKeyboard('ipad-portrait-keyboard-dismissed');
    await visible(field('name'), 'Portrait form recovers after keyboard dismissal');

    // Rotating with an unsent draft keeps the values and the form.
    await page.setViewport(LANDSCAPE); await settle(); await resetKeyboard(); await layoutNow();
    assert.equal(originalLayout.width, 1024); assert.equal(originalLayout.height, 768);
    assert.equal(await page.$eval(field('name'), node => node.value), '整理书桌', 'Rotation keeps the name draft');
    assert.equal(await page.$eval(field('reason'), node => node.value), '今天把书桌收干净', 'Rotation keeps the reason draft');

    await click(page, field('name')); await settle();
    await keyboard({ height: 390, offsetTop: 60 }, 'resize', 'ipad-landscape-keyboard');
    const landscapeName = await visible(field('name'), 'Landscape name visible above keyboard', true);
    await visible(SUBMIT, 'Landscape submit visible above keyboard');
    assert.equal(landscapeName.appHeight, '390px', 'Landscape app height follows visualViewport');
    assert.equal(await page.evaluate(() => {
      const previous = window.__qaIpadField;
      return previous.node === document.querySelector('#editor-form [name="name"]') && previous.start === previous.node.selectionStart;
    }), true, 'Landscape keyboard keeps the same node and caret');
    await noHorizontalOverflow('Landscape keyboard');

    // Hardware-keyboard-like Tab moves focus without losing either draft value.
    await page.keyboard.press('Tab'); await settle();
    const tabbed = await page.evaluate(() => ({ name: document.querySelector('#editor-form [name="name"]').value, reason: document.querySelector('#editor-form [name="reason"]').value, active: document.activeElement && document.activeElement.name }));
    assert.notEqual(tabbed.active, 'name', 'Tab moves focus to another control');
    assert.equal(tabbed.name, '整理书桌'); assert.equal(tabbed.reason, '今天把书桌收干净');
    await resetKeyboard('ipad-landscape-keyboard-dismissed');
    await visible(field('name'), 'Landscape form recovers after keyboard dismissal');
    await closeSheet();
    await page.setViewport(PORTRAIT); await settle(); await resetKeyboard(); await layoutNow();
  });

  await reloadHome();

  await check('B3/A3: IME composition never submits and validation keeps the typed content', async () => {
    const marker = env.calls.length;
    await openChildTab('earn');
    await click(page, '.island-earn-page ' + a('child-point-request'));
    await openFormKind('pointRequest');
    cdp = await page.createCDPSession();
    const name = await page.$(field('name'));
    await name.click();
    await page.evaluate(() => {
      window.__qaSubmitProbe = { submits: 0, compositionStarts: 0, compositionEnds: 0 };
      window.__qaSubmitHandler = event => {
        if (event.target.id !== 'editor-form') return;
        window.__qaSubmitProbe.submits += 1;
        event.preventDefault(); event.stopImmediatePropagation();
      };
      window.__qaCompositionStart = event => { if (event.target.name === 'name') window.__qaSubmitProbe.compositionStarts += 1; };
      window.__qaCompositionEnd = event => { if (event.target.name === 'name') window.__qaSubmitProbe.compositionEnds += 1; };
      document.addEventListener('submit', window.__qaSubmitHandler, true);
      document.addEventListener('compositionstart', window.__qaCompositionStart, true);
      document.addEventListener('compositionend', window.__qaCompositionEnd, true);
    });
    await page.evaluate(() => { window.__qaImeNode = document.querySelector('#editor-form [name="name"]'); });
    await cdp.send('Input.imeSetComposition', { text: 'zhengli', selectionStart: 7, selectionEnd: 7 });
    await cdp.send('Input.imeSetComposition', { text: 'zhenglishuzhuo', selectionStart: 13, selectionEnd: 13 });
    let state = await page.evaluate(() => ({
      active: document.activeElement === document.querySelector('#editor-form [name="name"]'),
      connected: document.querySelector('#editor-form [name="name"]') !== null,
      sameNode: window.__qaImeNode === document.querySelector('#editor-form [name="name"]')
    }));
    assert.equal(state.active, true, 'Composition keeps focus on the same input');
    assert.equal(state.connected, true, 'Composition keeps the input node connected');
    assert.equal(state.sameNode, true, 'Composition does not replace the input node');
    await page.keyboard.press('Enter'); await settle();
    let probe = await page.evaluate(() => window.__qaSubmitProbe);
    assert.equal(probe.compositionStarts > 0, true, 'The IME composition events are exercised');
    assert.equal(probe.submits, 0, 'IME confirm/Enter during composition must not submit the form');

    await cdp.send('Input.insertText', { text: '整理书桌' });
    // Safari emits compositionend just before the confirm keydown; an Enter right
    // after the commit must still be treated as the IME confirm, not a submit.
    await page.keyboard.press('Enter');
    await settle();
    const committed = await page.$eval(field('name'), node => ({ value: node.value, connected: node.isConnected, sameNode: window.__qaImeNode === node }));
    assert.equal(committed.connected, true, 'Committing composition does not replace the input node');
    assert.equal(committed.sameNode, true, 'The committed field is the original node');
    assert.match(committed.value, /整理书桌/, 'Committed Chinese text is kept');
    probe = await page.evaluate(() => window.__qaSubmitProbe);
    assert.equal(probe.submits, 0, 'An Enter immediately after compositionend does not submit the form');

    // Multi-line reason field: composition Enter must not submit or replace the node.
    await click(page, field('reason')); await settle();
    await page.evaluate(() => { window.__qaImeReason = document.querySelector('#editor-form [name="reason"]'); });
    await cdp.send('Input.imeSetComposition', { text: 'jintian', selectionStart: 7, selectionEnd: 7 });
    await page.keyboard.press('Enter'); await settle();
    probe = await page.evaluate(() => window.__qaSubmitProbe);
    assert.equal(probe.submits, 0, 'Composition Enter in the reason field must not submit');
    await cdp.send('Input.insertText', { text: '今天整理' });
    await settle();
    assert.equal(await page.$eval(field('reason'), node => node.value), '今天整理', 'Committed reason text is kept');
    assert.equal(await page.evaluate(() => window.__qaImeReason === document.querySelector('#editor-form [name="reason"]')), true,
      'The reason field node is kept');

    // Baseline single-line Enter behaviour still reaches the submit path after the guard window.
    await click(page, field('name')); await settle();
    await B.delay(350);
    await page.keyboard.press('Enter'); await settle();
    probe = await page.evaluate(() => window.__qaSubmitProbe);
    assert.equal(probe.submits, 1, 'After composition, plain Enter still reaches the baseline single-line submit path');
    assert.deepEqual(env.calls.slice(marker).filter(call => call.path === '/api/action'), [], 'The submit probe prevented any real write');
    await page.evaluate(() => {
      document.removeEventListener('submit', window.__qaSubmitHandler, true);
      document.removeEventListener('compositionstart', window.__qaCompositionStart, true);
      document.removeEventListener('compositionend', window.__qaCompositionEnd, true);
    });

    // A3: invalid name/points keep the reason and focus the field to correct.
    await fill(field('name'), '');
    await click(page, SUBMIT); await settle();
    assert.equal(await page.$('.sheet[data-form-kind="pointRequest"]') !== null, true, 'Invalid name keeps the form open');
    assert.equal(await page.evaluate(() => document.querySelector('#form-error').hidden), false, 'Invalid name shows the form error');
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#editor-form [name="name"]')), true,
      'Invalid name focuses the name field');
    assert.equal(await page.$eval(field('reason'), node => node.value), '今天整理', 'Invalid name keeps the reason');
    await fill(field('name'), '整理书桌');
    await page.$eval(field('points'), node => { node.value = '0'; node.dispatchEvent(new Event('input', { bubbles: true })); });
    await click(page, SUBMIT); await settle();
    assert.equal(await page.$('.sheet[data-form-kind="pointRequest"]') !== null, true, 'Invalid points keep the form open');
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#editor-form [name="points"]')), true,
      'Invalid points focus the points field');
    assert.equal(await page.$eval(field('name'), node => node.value), '整理书桌', 'Invalid points keep the name');
    await page.$eval(field('points'), node => { node.value = '4'; node.dispatchEvent(new Event('input', { bubbles: true })); });
    await click(page, SUBMIT); await settle();
    await page.waitForFunction(() => !document.querySelector('.sheet'), { timeout: 8000 });
    const pending = (await Q.snapshot(page)).pointRequests.filter(row => row.status === 'pending' && row.name === '整理书桌');
    assert.equal(pending.length, 1, 'The custom request is written once');
    assert.equal(pending[0].points, 4);
  });

  await check('A5/A6: child role keeps three tabs and is denied task/pet actions', async () => {
    await Q.home(page);
    const tabs = await page.$$eval('.child-bottom-nav [data-action="child-tab"]', nodes => nodes.map(node => node.dataset.id));
    assert.deepEqual(tabs, ['home', 'earn', 'shop']);
    assert.equal(await page.$(a('nav', 'reminders')), null, 'Child mode has no reminders tab');
    assert.equal(await page.$('[data-home-mode="companion"]'), null, 'Child mode has no partner home');
    const revision = (await env.api(page, '/api/state')).body.revision;
    for (const type of ['task.toggle', 'pet.care', 'pet.scene']) {
      const response = await env.api(page, '/api/action', 'POST', { revision, action: { id: 'ipad-child-blocked-' + type, type } });
      assert.equal(response.status, 403, type + ' must stay forbidden for the child session');
    }
    // A third pending request exercises per-object draft isolation and the refresh boundary.
    const before = (await env.api(page, '/api/state')).body;
    const created = await env.api(page, '/api/action', 'POST', {
      revision: before.revision,
      action: { id: 'ipad-p3-' + Date.now(), type: 'points.request', name: '读绘本', points: 2, reason: '每天睡前读' }
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
  });

  await check('B4: five parent forms keep page-memory drafts, isolate objects and clear on save', async () => {
    await switchToParent();
    const snapshot = await Q.snapshot(page);
    const p1 = snapshot.pointRequests.find(row => row.status === 'pending' && row.name === '独立阅读');
    const p2 = snapshot.pointRequests.find(row => row.status === 'pending' && row.name === '整理书桌');
    const p3 = snapshot.pointRequests.find(row => row.status === 'pending' && row.name === '读绘本');
    const r1 = snapshot.requests.find(row => row.status === 'pending' && row.name === '乐高积木');
    assert.ok(p1 && p2 && p3 && r1, 'The pending review fixtures exist');

    await click(page, '[data-action="home-inbox"]');
    await openFormKind('homeInbox');

    // reviewPointRequest: restore note, points and category; isolate per request.
    await click(page, '[data-action="point-request-review"][data-id="' + p1.id + '"]');
    await openFormKind('reviewPointRequest');
    await fill(field('reviewNote'), '记得表扬小星');
    await fill(field('points'), '4');
    await page.select(field('categoryId'), 'study'); await settle();
    await closeSheet();
    await click(page, '[data-action="point-request-review"][data-id="' + p1.id + '"]');
    await openFormKind('reviewPointRequest');
    assert.equal(await page.$eval(field('reviewNote'), node => node.value), '记得表扬小星', 'Review note draft is restored');
    assert.equal(await page.$eval(field('points'), node => node.value), '4', 'Reviewed points draft is restored');
    assert.equal(await page.$eval(field('categoryId'), node => node.value), 'study', 'Reviewed category draft is restored');
    await closeSheet();
    await click(page, '[data-action="point-request-review"][data-id="' + p2.id + '"]');
    await openFormKind('reviewPointRequest');
    assert.equal(await page.$eval(field('reviewNote'), node => node.value), '', 'Another request does not inherit the review draft');
    assert.equal(await page.$eval(field('points'), node => node.value), String(p2.points), 'Another request keeps its own points');
    await closeSheet();

    // A4: approve the first request with an empty review note.
    await click(page, '[data-action="point-request-review"][data-id="' + p1.id + '"]');
    await openFormKind('reviewPointRequest');
    await fill(field('reviewNote'), '');
    await click(page, SUBMIT); await settle();
    await page.waitForFunction(id => {
      const state = window.FamilyDemo.getState();
      return state.pointRequests.some(row => row.id === id && row.status === 'approved');
    }, { timeout: 10000 }, p1.id);
    assert.equal(await page.$('.sheet[data-form-kind="homeInbox"]') !== null, true, 'Approval returns to the inbox');

    // approve: restore a gift approval note, then approve with an empty note.
    await click(page, '[data-action="redemption-approve"][data-id="' + r1.id + '"]');
    await openFormKind('approve');
    await fill(field('note'), '已经买好，周末给');
    await closeSheet();
    await click(page, '[data-action="redemption-approve"][data-id="' + r1.id + '"]');
    await openFormKind('approve');
    assert.equal(await page.$eval(field('note'), node => node.value), '已经买好，周末给', 'Gift approval note draft is restored');
    await fill(field('note'), '');
    await click(page, SUBMIT); await settle();
    await page.waitForFunction(id => {
      const state = window.FamilyDemo.getState();
      return state.requests.some(row => row.id === id && row.status === 'approved');
    }, { timeout: 10000 }, r1.id);
    await closeSheet();

    // pointCategory: new/edit drafts, object isolation and clear after save.
    await Q.home(page);
    await click(page, a('preferences'));
    await openFormKind('preferences');
    await click(page, a('point-categories'));
    await openFormKind('pointCategories');
    await click(page, a('point-category-new'));
    await openFormKind('pointCategory');
    await fill(field('name'), 'iPad 新分类');
    await fill(field('note'), '键盘中的分类备注');
    await closeSheet();
    await click(page, a('point-category-new'));
    await openFormKind('pointCategory');
    assert.equal(await page.$eval(field('name'), node => node.value), 'iPad 新分类', 'New category name draft is restored');
    assert.equal(await page.$eval(field('note'), node => node.value), '键盘中的分类备注', 'New category note draft is restored');
    await click(page, SUBMIT); await settle();
    await page.waitForFunction(() => {
      const sheet = document.querySelector('.sheet');
      return sheet && sheet.dataset.formKind === 'pointCategories';
    }, { timeout: 10000 });
    await click(page, a('point-category-new'));
    await openFormKind('pointCategory');
    assert.equal(await page.$eval(field('name'), node => node.value), '', 'Successful save clears the new-category draft');
    assert.equal(await page.$eval(field('note'), node => node.value), '', 'Successful save clears the category note draft');
    await closeSheet();

    await click(page, '[data-action="point-category-edit"][data-id="study"]');
    await openFormKind('pointCategory');
    await fill(field('note'), '学习分类草稿');
    await closeSheet();
    await click(page, '[data-action="point-category-edit"][data-id="habits"]');
    await openFormKind('pointCategory');
    assert.notEqual(await page.$eval(field('note'), node => node.value), '学习分类草稿', 'Category drafts are isolated per object');
    await closeSheet();
    await click(page, '[data-action="point-category-edit"][data-id="study"]');
    await openFormKind('pointCategory');
    assert.equal(await page.$eval(field('note'), node => node.value), '学习分类草稿', 'The study category draft is restored on return');
    await closeSheet();
    await closeSheet();

    // profile: restore a draft, then prove a saved form clears it.
    await Q.home(page);
    await click(page, a('profile-edit'));
    await openFormKind('profile');
    await fill(field('childName'), '小星草稿');
    await closeSheet();
    await click(page, a('profile-edit'));
    await openFormKind('profile');
    assert.equal(await page.$eval(field('childName'), node => node.value), '小星草稿', 'Profile draft is restored');
    await fill(field('childName'), '小星');
    await click(page, SUBMIT); await settle();
    await page.waitForFunction(() => !document.querySelector('.sheet'), { timeout: 10000 });
    await click(page, a('profile-edit'));
    await openFormKind('profile');
    assert.equal(await page.$eval(field('childName'), node => node.value), '小星', 'Saving the profile clears the old draft');
    await closeSheet();

    // familySettings: restore a draft, save, then prove an external change is shown instead of the old draft.
    const originalMonthEnd = (await Q.snapshot(page)).settings.monthEndDays;
    await click(page, a('preferences'));
    await openFormKind('preferences');
    await click(page, a('family-settings'));
    await openFormKind('familySettings');
    await fill(field('monthEndDays'), '9');
    const font = await page.$eval(field('monthEndDays'), node => getComputedStyle(node).fontSize);
    assert.ok(parseFloat(font) >= 16, 'Family settings input stays at least 16px');
    await closeSheet();
    await click(page, a('family-settings'));
    await openFormKind('familySettings');
    assert.equal(await page.$eval(field('monthEndDays'), node => node.value), '9', 'Family settings draft is restored');
    await fill(field('monthEndDays'), String(originalMonthEnd));
    await click(page, SUBMIT); await settle();
    await page.waitForFunction(() => document.querySelector('.sheet') && document.querySelector('.sheet').dataset.formKind === 'preferences', { timeout: 10000 });
    await closeSheet();

    let state = (await env.api(page, '/api/state')).body;
    const updated = await env.api(page, '/api/action', 'POST', {
      revision: state.revision,
      action: { id: 'ipad-settings-' + Date.now(), type: 'settings.update', childName: state.state.childName, settings: { monthEndDays: 11, preferredReward: state.state.settings.preferredReward } }
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    await reloadHome();
    await click(page, a('preferences'));
    await openFormKind('preferences');
    await click(page, a('family-settings'));
    await openFormKind('familySettings');
    assert.equal(await page.$eval(field('monthEndDays'), node => node.value), '11', 'A saved family-settings draft does not hide the current value');
    await closeSheet();
    await closeSheet();

    // SaaS keeps drafts in page memory only: a reload loses them.
    await click(page, '[data-action="home-inbox"]');
    await openFormKind('homeInbox');
    await click(page, '[data-action="point-request-review"][data-id="' + p2.id + '"]');
    await openFormKind('reviewPointRequest');
    await fill(field('reviewNote'), '刷新前草稿');
    await closeSheet();
    const storedDraft = await page.evaluate(key => localStorage.getItem(key) || '', DRAFT_KEY);
    assert.equal(storedDraft.includes('刷新前草稿'), false, 'SaaS session drafts are never written to localStorage');
    assert.equal(storedDraft.includes('记得表扬小星'), false, 'Approved review drafts are never written to localStorage');
    await reloadHome();
    await click(page, '[data-action="home-inbox"]');
    await openFormKind('homeInbox');
    await click(page, '[data-action="point-request-review"][data-id="' + p2.id + '"]');
    await openFormKind('reviewPointRequest');
    assert.equal(await page.$eval(field('reviewNote'), node => node.value), '', 'A full reload loses the page-memory draft (known boundary)');
    assert.equal((await Q.snapshot(page)).pointRequests.find(row => row.id === p2.id).status, 'pending', 'The pending request is unchanged');
    assert.equal((await Q.snapshot(page)).pointRequests.find(row => row.id === p3.id).status, 'pending', 'The third request is unchanged');
    await closeSheet();
    await closeSheet();

    // Passwords are never kept as drafts.
    await switchToChild();
    await click(page, a('preferences'));
    await openFormKind('preferences');
    await click(page, a('switch-to-parent'));
    await openFormKind('switchParent');
    await page.$eval(field('password'), node => { node.value = 'WrongPassword123!'; });
    await closeSheet();
    await click(page, a('switch-to-parent'));
    await openFormKind('switchParent');
    assert.equal(await page.$eval(field('password'), node => node.value), '', 'Password input is not kept as a draft');
    await closeSheet();
  });

  await check('B1b: photo chooser and viewer returns keep focus neutral, draft and photo, and submit once', async () => {
    await Q.home(page);
    await openChildTab('earn');
    const requestsBefore = (await Q.snapshot(page)).pointRequests.length;
    const callsBefore = env.calls.length;
    await click(page, '.island-earn-page ' + a('child-earn-preset', 'ipad-preset-clean'));
    await openFormKind('pointRequest');
    await fill(field('name'), '整理房间');
    await fill(field('reason'), '照片返回后草稿仍在');
    const geometryBefore = await page.evaluate(() => ({
      events: window.__qaKeyboardViewport.events.length,
      appHeight: getComputedStyle(document.documentElement).getPropertyValue('--app-height').trim()
    }));

    // Cancel the system picker: nothing changes and no keyboard geometry fires.
    const chooser = page.waitForFileChooser();
    await click(page, '[data-action="award-photo-album"]');
    await (await chooser).cancel();
    await settle();
    const afterCancel = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        editable: /^(INPUT|TEXTAREA|SELECT)$/.test((active && active.tagName) || ''),
        name: document.querySelector('#editor-form [name="name"]').value,
        reason: document.querySelector('#editor-form [name="reason"]').value,
        events: window.__qaKeyboardViewport.events.length
      };
    });
    assert.equal(afterCancel.editable, false, 'Cancelling the photo chooser leaves focus off editable fields');
    assert.equal(afterCancel.name, '整理房间', 'Cancelling the photo chooser keeps the name');
    assert.equal(afterCancel.reason, '照片返回后草稿仍在', 'Cancelling the photo chooser keeps the reason');
    assert.equal(afterCancel.events, geometryBefore.events, 'Cancelling the photo chooser does not trigger keyboard geometry');

    // Selecting a photo then opening/closing its viewer keeps draft and photo.
    const album = await page.$('.award-photo-editor [data-award-photo-input="album"]');
    assert.ok(album, 'The point request exposes the album picker');
    await album.uploadFile(PHOTO_FIXTURE);
    await page.waitForFunction(() => document.querySelector('.award-photo-card.is-ready'), { timeout: 15000 });
    await settle();
    assert.equal(await page.$eval(field('name'), node => node.value), '整理房间', 'The name survives the photo upload');
    assert.equal(await page.$eval(field('reason'), node => node.value), '照片返回后草稿仍在', 'The reason survives the photo upload');
    await click(page, '[data-action="award-photo-preview"]');
    await page.waitForSelector('dialog[data-award-photo-viewer][open]', { visible: true });
    assert.equal(await page.evaluate(() => document.querySelector('dialog[data-award-photo-viewer]').contains(document.activeElement)), true,
      'The photo viewer takes focus');
    await click(page, '[data-photo-close]');
    await page.waitForFunction(() => !document.querySelector('dialog[data-award-photo-viewer]'), { timeout: 8000 });
    await settle();
    const afterViewer = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        editable: /^(INPUT|TEXTAREA|SELECT)$/.test((active && active.tagName) || ''),
        action: active && active.getAttribute && active.getAttribute('data-action'),
        name: document.querySelector('#editor-form [name="name"]').value,
        reason: document.querySelector('#editor-form [name="reason"]').value,
        photos: document.querySelectorAll('.award-photo-card.is-ready').length,
        events: window.__qaKeyboardViewport.events.length,
        appHeight: getComputedStyle(document.documentElement).getPropertyValue('--app-height').trim()
      };
    });
    assert.equal(afterViewer.editable, false, 'Closing the photo viewer leaves focus off editable fields');
    assert.ok(['award-photo-preview', 'award-photo-album', 'award-photo-camera', 'form-close'].includes(afterViewer.action),
      'Closing the photo viewer returns focus to a neutral action: ' + afterViewer.action);
    assert.equal(afterViewer.name, '整理房间', 'The name survives opening and closing the viewer');
    assert.equal(afterViewer.reason, '照片返回后草稿仍在', 'The reason survives opening and closing the viewer');
    assert.equal(afterViewer.photos, 1, 'The selected photo stays in the draft');
    assert.equal(afterViewer.events, geometryBefore.events, 'The photo viewer does not trigger keyboard geometry');
    assert.equal(afterViewer.appHeight, geometryBefore.appHeight, 'The app height is unchanged after the photo return');
    assert.deepEqual(actionPosts(callsBefore), [], 'Photo picker and viewer returns do not write business data');

    await click(page, SUBMIT); await settle();
    await page.waitForFunction(() => !document.querySelector('.sheet'), { timeout: 10000 });
    const requests = (await Q.snapshot(page)).pointRequests.filter(row => row.name === '整理房间' && row.status === 'pending');
    assert.equal(requests.length, 1, 'The point request is written once after returning from photos');
    assert.equal(requests[0].photoIds.length, 1, 'The submitted request keeps the selected photo');
    assert.equal((await Q.snapshot(page)).pointRequests.length, requestsBefore + 1, 'Only one new request exists');
  });

  await check('B2b: reviewPointRequest keeps fields, footer and draft visible in iPad portrait and landscape', async () => {
    await switchToParent();
    const pending = (await Q.snapshot(page)).pointRequests.find(row => row.status === 'pending' && row.name === '读绘本');
    assert.ok(pending, 'A pending point request exists for the parent review geometry');
    await Q.home(page);
    await click(page, '[data-action="home-inbox"]');
    await openFormKind('homeInbox');
    await click(page, '[data-action="point-request-review"][data-id="' + pending.id + '"]');
    await openFormKind('reviewPointRequest');
    await page.setViewport(PORTRAIT); await settle(); await resetKeyboard(); await layoutNow();
    await fill(field('name'), '读绘本');
    await fill(field('reason'), '孩子填写的原因 '.repeat(8));
    await fill(field('reviewNote'), '家长针对这条申请的较长回复 '.repeat(6));
    await click(page, field('name')); await settle();
    await keyboard({ height: 500, offsetTop: 84 }, 'resize', 'ipad-review-portrait-keyboard');
    const portrait = await visible(field('name'), 'Review name visible above keyboard', true);
    await visible(SUBMIT, 'Review submit visible above keyboard');
    assert.equal(portrait.appHeight, '500px', 'Review app height follows visualViewport');
    await noHorizontalOverflow('Review portrait keyboard');
    await page.$eval(field('reviewNote'), node => node.focus({ preventScroll: false })); await settle();
    await visible(field('reviewNote'), 'Review note visible after it is focused', true);
    await visible(SUBMIT, 'Review submit stays visible with the note focused');
    await resetKeyboard('ipad-review-portrait-keyboard-dismissed');
    await visible(field('name'), 'Review form recovers after keyboard dismissal');

    await page.setViewport(LANDSCAPE); await settle(); await resetKeyboard(); await layoutNow();
    assert.equal(await page.$eval(field('reason'), node => node.value.length > 20), true, 'Rotating keeps the review reason draft');
    assert.equal(await page.$eval(field('reviewNote'), node => node.value.length > 20), true, 'Rotating keeps the review note draft');
    await click(page, field('name')); await settle();
    await keyboard({ height: 390, offsetTop: 60 }, 'resize', 'ipad-review-landscape-keyboard');
    const landscape = await visible(field('name'), 'Review name visible above the landscape keyboard', true);
    await visible(SUBMIT, 'Review submit visible above the landscape keyboard');
    await page.$eval(field('reviewNote'), node => node.focus({ preventScroll: false })); await settle();
    await visible(field('reviewNote'), 'Review note visible after it is focused in landscape', true);
    await visible(SUBMIT, 'Review submit stays visible with the note focused in landscape');
    assert.equal(landscape.appHeight, '390px', 'Landscape review app height follows visualViewport');
    await noHorizontalOverflow('Review landscape keyboard');
    await resetKeyboard('ipad-review-landscape-keyboard-dismissed');
    await visible(field('name'), 'Review form recovers after the landscape keyboard');
    await closeSheet();
    await click(page, '[data-action="point-request-review"][data-id="' + pending.id + '"]');
    await openFormKind('reviewPointRequest');
    assert.ok((await page.$eval(field('reviewNote'), node => node.value)).startsWith('家长针对'), 'The review note draft is restored after return');
    await closeSheet(); await closeSheet();
    await page.setViewport(PORTRAIT); await settle(); await resetKeyboard(); await layoutNow();
    assert.equal((await Q.snapshot(page)).pointRequests.find(row => row.id === pending.id).status, 'pending', 'Closing the review form writes nothing');
  });

  await check('B3b: composition keeps caret, later typing, middle deletion and never submits', async () => {
    if ((await Q.ui(page)).role !== 'child') await switchToChild();
    await reloadHome();
    await openChildTab('earn');
    await click(page, '.island-earn-page ' + a('child-point-request'));
    await openFormKind('pointRequest');
    cdp = await page.createCDPSession();
    const marker = env.calls.length;
    await page.evaluate(() => {
      window.__qaSubmitProbe = { submits: 0 };
      window.__qaSubmitHandler = event => {
        if (event.target.id !== 'editor-form') return;
        window.__qaSubmitProbe.submits += 1;
        event.preventDefault(); event.stopImmediatePropagation();
      };
      document.addEventListener('submit', window.__qaSubmitHandler, true);
    });
    await page.$eval(field('name'), node => {
      node.value = '前后';
      node.dispatchEvent(new Event('input', { bubbles: true }));
      node.focus();
      node.setSelectionRange(1, 1);
    });
    await page.evaluate(() => { window.__qaImeNode = document.querySelector('#editor-form [name="name"]'); });
    await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
    await cdp.send('Input.insertText', { text: '中' });
    // Safari emits compositionend immediately before the IME confirm keydown.
    await page.keyboard.press('Enter');
    await settle();
    const probe = await page.evaluate(() => window.__qaSubmitProbe);
    assert.equal(probe.submits, 0, 'An Enter immediately after compositionend does not submit');
    const committed = await page.$eval(field('name'), node => ({
      value: node.value, start: node.selectionStart, end: node.selectionEnd,
      sameNode: window.__qaImeNode === node, composing: false
    }));
    assert.equal(committed.value, '前中后', 'The composed character is inserted at the caret');
    assert.equal(committed.start, 2, 'The caret ends after the inserted character');
    assert.equal(committed.end, 2, 'The selection collapses after the composition');
    assert.equal(committed.sameNode, true, 'Composition keeps the original input node');
    await page.keyboard.type('X'); await settle();
    const afterType = await page.$eval(field('name'), node => ({ value: node.value, start: node.selectionStart }));
    assert.equal(afterType.value, '前中X后', 'The following character is inserted at the caret, not at the field end');
    assert.equal(afterType.start, 3, 'Typing advances the caret');
    await page.$eval(field('name'), node => node.setSelectionRange(2, 2));
    await page.keyboard.press('Backspace'); await settle();
    const afterDelete = await page.$eval(field('name'), node => ({ value: node.value, start: node.selectionStart }));
    assert.equal(afterDelete.value, '前X后', 'Backspace deletes only the character before the caret');
    assert.equal(afterDelete.start, 1, 'The caret follows the deleted character');
    await page.evaluate(() => document.removeEventListener('submit', window.__qaSubmitHandler, true));
    await page.$eval(field('points'), node => { node.value = '4'; node.dispatchEvent(new Event('input', { bubbles: true })); });
    await click(page, SUBMIT); await settle();
    await page.waitForFunction(() => !document.querySelector('.sheet'), { timeout: 10000 });
    const pending = (await Q.snapshot(page)).pointRequests.filter(row => row.name === '前X后' && row.status === 'pending');
    assert.equal(pending.length, 1, 'The explicit submit writes one request after composition');
    assert.equal(actionPosts(marker, 'points.request').length, 1, 'Only one submit request reached the server');
  });

  // A pending redemption request is needed for the approve form failure cases.
  if ((await Q.ui(page)).role !== 'child') await switchToChild();
  const beforeGift = (await env.api(page, '/api/state')).body;
  const giftRequest = await env.api(page, '/api/action', 'POST', {
    revision: beforeGift.revision,
    action: { id: 'ipad-b4b-gift-' + Date.now(), type: 'redemption.request', rewardId: 'ipad-gift-lego' }
  });
  assert.equal(giftRequest.status, 200, JSON.stringify(giftRequest.body));
  await switchToParent();

  await check('B4b reviewPointRequest: validation, network failure and 409 keep the draft and write once', async () => {
    await Q.home(page);
    const target = (await Q.snapshot(page)).pointRequests.find(row => row.name === '读绘本' && row.status === 'pending');
    assert.ok(target, 'The pending review target exists');
    await click(page, '[data-action="home-inbox"]');
    await openFormKind('homeInbox');
    await click(page, '[data-action="point-request-review"][data-id="' + target.id + '"]');
    await openFormKind('reviewPointRequest');
    await fill(field('reviewNote'), '冲突后保留的审核备注');
    await fill(field('reason'), '孩子原因保留');
    let marker = env.calls.length;
    await fill(field('points'), '0');
    await click(page, SUBMIT); await settle();
    assert.match(await formErrorText(), /实际加分/, 'An invalid reviewed score shows the validation error');
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#editor-form [name="points"]')), true,
      'Invalid reviewed score focuses the points field');
    assert.equal(await page.$eval(field('reviewNote'), node => node.value), '冲突后保留的审核备注', 'Validation keeps the review note');
    assert.deepEqual(actionPosts(marker), [], 'Client validation does not write');
    await fill(field('points'), '6');

    marker = env.calls.length;
    await armFault('abort');
    await click(page, SUBMIT); await waitFormError('连接中断');
    assert.equal(await page.$eval(field('reviewNote'), node => node.value), '冲突后保留的审核备注', 'Network failure keeps the review note');
    assert.equal((await Q.snapshot(page)).pointRequests.find(row => row.id === target.id).status, 'pending', 'Network failure keeps the request pending');
    assert.deepEqual(actionPosts(marker), [], 'The aborted save never reaches the server');

    await armFault('conflict', (await env.api(page, '/api/state')).body);
    await click(page, SUBMIT); await waitFormError('记录已更新');
    assert.equal(await page.$eval(field('reviewNote'), node => node.value), '冲突后保留的审核备注', 'A 409 keeps the review note');
    assert.equal((await Q.snapshot(page)).pointRequests.find(row => row.id === target.id).status, 'pending', 'A 409 keeps the request pending');
    assert.deepEqual(actionPosts(marker), [], 'The injected conflict never reaches the server');

    await click(page, SUBMIT);
    await page.waitForFunction(id => window.FamilyDemo.getState().pointRequests.some(row => row.id === id && row.status === 'approved'), { timeout: 10000 }, target.id);
    assert.equal(actionPosts(marker, 'points.approve').length, 1, 'The retry writes one approval');
    const after = await Q.snapshot(page);
    assert.equal(after.points.filter(row => row.name === '读绘本').length, 1, 'The approval is recorded once');
    await closeSheet();
  });

  await check('B4b approve: network failure and 409 keep the note and approve once', async () => {
    await Q.home(page);
    const before = await Q.snapshot(page);
    const target = before.requests.find(row => row.status === 'pending' && row.name === '乐高积木');
    assert.ok(target, 'The pending redemption request exists for the approval form');
    await click(page, '[data-action="home-inbox"]');
    await openFormKind('homeInbox');
    await click(page, '[data-action="redemption-approve"][data-id="' + target.id + '"]');
    await openFormKind('approve');
    await fill(field('note'), '冲突后保留的兑换备注');
    const marker = env.calls.length;
    await armFault('abort');
    await click(page, SUBMIT); await waitFormError('连接中断');
    assert.equal(await page.$eval(field('note'), node => node.value), '冲突后保留的兑换备注', 'Network failure keeps the approval note');
    assert.equal((await Q.snapshot(page)).requests.find(row => row.id === target.id).status, 'pending', 'Network failure keeps the request pending');
    assert.deepEqual(actionPosts(marker), [], 'The aborted approval never reaches the server');

    await armFault('conflict', (await env.api(page, '/api/state')).body);
    await click(page, SUBMIT); await waitFormError('记录已更新');
    assert.equal(await page.$eval(field('note'), node => node.value), '冲突后保留的兑换备注', 'A 409 keeps the approval note');
    assert.equal((await Q.snapshot(page)).requests.find(row => row.id === target.id).status, 'pending', 'A 409 keeps the request pending');
    assert.deepEqual(actionPosts(marker), [], 'The injected approval conflict never reaches the server');

    await click(page, SUBMIT);
    await page.waitForFunction(id => window.FamilyDemo.getState().requests.some(row => row.id === id && row.status === 'approved'), { timeout: 10000 }, target.id);
    assert.equal(actionPosts(marker, 'redemption.approve').length, 1, 'The retry writes one redemption approval');
    const after = await Q.snapshot(page);
    assert.equal(after.requests.find(row => row.id === target.id).status, 'approved', 'The request is approved');
    assert.equal(after.redemptions.length, before.redemptions.length + 1, 'The approval produces exactly one redemption record');
    await closeSheet();
  });

  await check('B4b pointCategory: validation, network failure and 409 keep the draft and save once', async () => {
    await Q.home(page);
    await click(page, a('preferences'));
    await openFormKind('preferences');
    await click(page, a('point-categories'));
    await openFormKind('pointCategories');
    await click(page, a('point-category-new'));
    await openFormKind('pointCategory');
    await fill(field('name'), '学习');
    assert.equal(await page.$eval('.sheet-save', node => node.disabled), true, 'A duplicate category name disables saving');
    assert.match(await page.$eval('#category-name-hint', node => node.textContent), /已经有/, 'A duplicate category name shows the validation hint');
    await fill(field('name'), 'B4b 冲突分类');
    await fill(field('note'), 'B4b 冲突备注');
    const marker = env.calls.length;
    await armFault('abort');
    await click(page, SUBMIT); await waitFormError('连接中断');
    assert.equal(await page.$eval(field('name'), node => node.value), 'B4b 冲突分类', 'Network failure keeps the category name');
    assert.equal(await page.$eval(field('note'), node => node.value), 'B4b 冲突备注', 'Network failure keeps the category note');
    assert.deepEqual(actionPosts(marker), [], 'The aborted category save never reaches the server');

    await armFault('conflict', (await env.api(page, '/api/state')).body);
    await click(page, SUBMIT); await waitFormError('记录已更新');
    assert.equal(await page.$eval(field('name'), node => node.value), 'B4b 冲突分类', 'A 409 keeps the category name');
    assert.equal(await page.$eval(field('note'), node => node.value), 'B4b 冲突备注', 'A 409 keeps the category note');
    assert.deepEqual(actionPosts(marker), [], 'The injected category conflict never reaches the server');

    await click(page, SUBMIT);
    await page.waitForFunction(() => {
      const sheet = document.querySelector('.sheet');
      return sheet && sheet.dataset.formKind === 'pointCategories';
    }, { timeout: 10000 });
    assert.equal(actionPosts(marker, 'pointCategory.save').length, 1, 'The retry saves one category');
    assert.equal((await Q.snapshot(page)).pointCategories.filter(row => row.name === 'B4b 冲突分类').length, 1, 'The category exists once');
    await click(page, a('point-category-new'));
    await openFormKind('pointCategory');
    assert.equal(await page.$eval(field('name'), node => node.value), '', 'Saving clears the category name draft');
    assert.equal(await page.$eval(field('note'), node => node.value), '', 'Saving clears the category note draft');
    await closeSheet(); await closeSheet(); await closeSheet();
  });

  await check('B4b profile: validation, network failure and 409 keep the draft and save once', async () => {
    await Q.home(page);
    await click(page, a('profile-edit'));
    await openFormKind('profile');
    const marker = env.calls.length;
    await fill(field('childName'), '');
    await click(page, SUBMIT); await settle();
    assert.match(await formErrorText(), /孩子昵称/, 'An empty child name shows the validation error');
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#editor-form [name="childName"]')), true,
      'Invalid child name focuses the name field');
    assert.deepEqual(actionPosts(marker), [], 'Invalid profile data does not write');
    await fill(field('childName'), '小星');
    await armFault('abort');
    await click(page, SUBMIT); await waitFormError('连接中断');
    assert.equal(await page.$eval(field('childName'), node => node.value), '小星', 'Network failure keeps the profile draft');
    assert.deepEqual(actionPosts(marker), [], 'The aborted profile save never reaches the server');

    await armFault('conflict', (await env.api(page, '/api/state')).body);
    await click(page, SUBMIT); await waitFormError('记录已更新');
    assert.equal(await page.$eval(field('childName'), node => node.value), '小星', 'A 409 keeps the profile draft');
    assert.deepEqual(actionPosts(marker), [], 'The injected profile conflict never reaches the server');

    await click(page, SUBMIT);
    await page.waitForFunction(() => !document.querySelector('.sheet'), { timeout: 10000 });
    assert.equal(actionPosts(marker, 'profile.update').length, 1, 'The retry saves one profile update');
    assert.equal((await Q.snapshot(page)).childName, '小星', 'The saved child name is current');
    await click(page, a('profile-edit'));
    await openFormKind('profile');
    assert.equal(await page.$eval(field('childName'), node => node.value), '小星', 'Saving clears the old profile draft');
    await closeSheet();
  });

  await check('B4b familySettings: validation, network failure and 409 keep the draft and save once', async () => {
    await Q.home(page);
    const original = (await Q.snapshot(page)).settings.monthEndDays;
    await click(page, a('preferences'));
    await openFormKind('preferences');
    await click(page, a('family-settings'));
    await openFormKind('familySettings');
    const marker = env.calls.length;
    await fill(field('monthEndDays'), '32');
    await click(page, SUBMIT); await settle();
    assert.match(await formErrorText(), /月底兑换天数/, 'An out-of-range month-end day shows the validation error');
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#editor-form [name="monthEndDays"]')), true,
      'Invalid month-end days focuses the field');
    assert.deepEqual(actionPosts(marker), [], 'Invalid family settings do not write');
    await fill(field('monthEndDays'), String(original));
    await armFault('abort');
    await click(page, SUBMIT); await waitFormError('连接中断');
    assert.equal(await page.$eval(field('monthEndDays'), node => node.value), String(original), 'Network failure keeps the settings draft');
    assert.deepEqual(actionPosts(marker), [], 'The aborted settings save never reaches the server');

    await armFault('conflict', (await env.api(page, '/api/state')).body);
    await click(page, SUBMIT); await waitFormError('记录已更新');
    assert.equal(await page.$eval(field('monthEndDays'), node => node.value), String(original), 'A 409 keeps the settings draft');
    assert.deepEqual(actionPosts(marker), [], 'The injected settings conflict never reaches the server');

    await click(page, SUBMIT);
    await page.waitForFunction(() => {
      const sheet = document.querySelector('.sheet');
      return sheet && sheet.dataset.formKind === 'preferences';
    }, { timeout: 10000 });
    assert.equal(actionPosts(marker, 'settings.update').length, 1, 'The retry saves one settings update');
    assert.equal((await Q.snapshot(page)).settings.monthEndDays, original, 'The saved month-end day is current');
    await click(page, a('family-settings'));
    await openFormKind('familySettings');
    assert.equal(await page.$eval(field('monthEndDays'), node => node.value), String(original), 'Saving clears the old settings draft');
    await closeSheet(); await closeSheet();
  });

  if ((await Q.ui(page)).role !== 'child') await switchToChild();
  await check('B5: reduced motion does not block input or submit, and iPad targets stay legible', async () => {
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await Q.home(page);
    await openChildTab('earn');
    await click(page, '.island-earn-page ' + a('child-point-request'));
    await openFormKind('pointRequest');
    const name = await measure(field('name'));
    assert.ok(parseFloat(name.font) >= 16, 'Name input is at least 16px');
    assert.ok(name.rect.height >= 48, 'Name input is at least 48px high');
    await fill(field('name'), '整理书包');
    await click(page, SUBMIT); await settle();
    await page.waitForFunction(() => !document.querySelector('.sheet'), { timeout: 10000 });
    const requests = (await Q.snapshot(page)).pointRequests.filter(row => row.name === '整理书包' && row.status === 'pending');
    assert.equal(requests.length, 1, 'Reduced motion still allows the request to be submitted');
    await page.emulateMediaFeatures([]);
  });

  await check('Evidence remains clean: no page errors and no business storage', async () => {
    assert.deepEqual(Q.report.pageErrors, []);
    const storedDraft = await page.evaluate(key => localStorage.getItem(key) || '', DRAFT_KEY);
    assert.equal(storedDraft.includes('整理书包'), false, 'No typed draft is written to localStorage in SaaS mode');
    assert.equal(storedDraft.includes('SYNTHETIC_LEGACY_MUST_NOT_RENDER'), true, 'The harness-owned synthetic store is left untouched');
    Q.report.keyboard.events = await page.evaluate(() => window.__qaKeyboardViewport.events);
  });
});
