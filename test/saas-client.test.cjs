'use strict';
// v14 browser-VM regressions; v13 evidence artifacts remain unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const M = require('../model.js');
const ROOT = path.resolve(__dirname, '..');
const source = name => fs.readFileSync(path.join(ROOT, name), 'utf8');
const APP = source('app.js'), CLIENT = source('saas-client.js'), FARM = source('farm-ui.js'), HOME = source('home-points.js');
const HOME_PREFERENCE = 'ttjf-device-home-v1';
const NOW = new Date('2026-11-16T08:00:00Z');
const { createAssistantService } = require('./assistant-fixture.cjs');
const copy = value => JSON.parse(JSON.stringify(value));
const USER = { id: 'user-one', email: 'owner@example.test', verified: true };
const FAMILIES = [{ id: 'family-a', name: '甲家庭', role: 'owner' }, { id: 'family-b', name: '乙家庭', role: 'owner' }];
function snapshot(familyId, revision = 1) {
  // Deliberately use the same object IDs/revision across families. Fixture creation is
  // outside the browser; any browser call to createSeed fails the SaaS test.
  const state = M.createSeed(NOW); state.childName = familyId === 'family-a' ? '甲私有孩子' : '乙私有孩子';
  return { state, revision, familyId, userId: USER.id, parent: { configured: true, method: 'pin' }, serverNow: NOW.toISOString(), familyDay: '2026-11-16' };
}
function harness(options = {}) {
  const documentEvents = {}, windowEvents = {}, xhrs = [], intervals = [], timeouts = [], readers = [], images = [], revoked = [], wake = [], audio = [], channels = [];
  const calls = { reads: [], writes: [], seed: 0, normalize: 0, disposed: 0, paused: 0, canvas: 0, recognitionAbort: 0, scenes: 0 };
  const elements = new Map();
  let document, elapsed = 100;
  const stored = options.stored || {};
  function element(id = '') {
    return { id, innerHTML: '', textContent: '', className: '', style: {}, scrollTop: 0, hidden: false, disabled: false,
      tagName: 'DIV', attributes: {}, parentNode: null, children: [],
      getAttribute(name) { return this.attributes[name] || null; }, setAttribute(name, value) { this.attributes[name] = value; },
      focus() { document.activeElement = this; }, querySelector() { return null; }, querySelectorAll() { return []; },
      appendChild(node) { if (node.parentNode) node.parentNode.removeChild(node); this.children.push(node); node.parentNode = this; }, removeChild(node) { this.children = this.children.filter(n => n !== node); node.parentNode = null; },
      replaceChild(node, old) { this.removeChild(old); this.appendChild(node); }, removeAttribute(name) { delete this.attributes[name]; },
      insertBefore(node) { this.appendChild(node); }, contains() { return false; }, getClientRects() { return []; },
      classList: { add() {}, remove() {} }
    };
  }
  document = {
    hidden: false, body: element('body'), documentElement: { style: { setProperty() {} } }, activeElement: null,
    addEventListener(name, fn) { (documentEvents[name] || (documentEvents[name] = [])).push(fn); },
    getElementById(id) { return elements.get(id) || null; }, querySelector() { return null; }, querySelectorAll() { return []; },
    createElement(tag) { const el = element(); if (tag === 'canvas') { calls.canvas++; el.getContext = () => ({ fillRect() {}, drawImage() {} }); el.toDataURL = () => 'data:image/jpeg;base64,ZmFrZQ=='; } return el; }
  };
  for (const id of ['app', 'toast', 'main', 'saas-title', 'saas-status', 'avatar-status', 'voice-status']) elements.set(id, element(id));
  for (const name of ['complete', 'points', 'redeem']) { const el = element('sound-' + name); el.pause = () => audio.push(name); el.play = () => ({ catch() {} }); elements.set(el.id, el); }
  class XHR {
    constructor() { xhrs.push(this); this.headers = {}; }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(key, value) { this.headers[key] = value; }
    send(body) { this.body = body ? JSON.parse(body) : null; }
    // A deliberately uncooperative abort still allows a queued onload/ontimeout.
    // Epoch checks, not the browser's abort behavior, must suppress every effect.
    abort() { this.aborted = true; }
    respond(status, body) { this.status = status; this.responseText = JSON.stringify(body); this.onload(); }
  }
  class Reader { constructor() { readers.push(this); this.readyState = 0; } readAsArrayBuffer() { this.readyState = 1; } abort() { this.aborted = true; } }
  class Image { constructor() { images.push(this); this.naturalWidth = this.naturalHeight = 256; } }
  class Speech { start() {} abort() { calls.recognitionAbort++; if (this.onend) this.onend(); } }
  const storage = { getItem(key) { calls.reads.push(key); if (options.storageThrows) throw Error('blocked'); if (Object.hasOwn(stored, key)) return stored[key]; if (key === 'ttjf-saas-device-sound-v1' || key === 'ttjf-saas-auth-change-v1' || key === HOME_PREFERENCE) return null; return JSON.stringify(options.cache || snapshot('family-a').state); }, setItem(key, value) { calls.writes.push([key, value]); if (options.storageThrows) throw Error('blocked'); stored[key] = value; if (options.onWrite) options.onWrite(key, value); } };
  class Channel { constructor(name) { this.name = name; channels.push(this); } postMessage(value) { if (options.onBroadcast) options.onBroadcast(value); } }
  const model = Object.assign({}, M, {
    createSeed() { calls.seed++; if (options.legacy) return M.createSeed(NOW); throw Error('SaaS tried to seed'); },
    normalize(value) { calls.normalize++; return M.normalize(value); }
  });
  const window = {
    __TTJF_SAAS__: !options.legacy, FamilyModel: model, performance: { now: () => elapsed }, innerWidth: 390, innerHeight: 844,
    localStorage: storage, location: { protocol: 'http:', hash: options.hash || '', pathname: '/', search: '' },
    history: { replaceState(unused, title, url) { window.location.hash = ''; window.replacedURL = url; } },
    addEventListener(name, fn) { (windowEvents[name] || (windowEvents[name] = [])).push(fn); },
    BroadcastChannel: Channel, SpeechRecognition: Speech, requestAnimationFrame(fn) { fn(); }, matchMedia() { return { matches: false }; },
    FamilyFarmScene: { mount() { calls.scenes++; return { pause() { calls.paused++; }, update() {}, resize() {}, dispose() {}, diagnostics() { return {}; } }; } }
  };
  const context = { window, document, location: window.location, localStorage: storage, XMLHttpRequest: XHR, FileReader: Reader, Image,
    navigator: { wakeLock: { request() { return { then(resolve, reject) { wake.push({ resolve, reject }); } }; } } },
    URL: { createObjectURL() { return 'blob:private-' + images.length; }, revokeObjectURL(url) { revoked.push(url); } },
    Uint8Array, Date, console, Blob: class {}, setTimeout(fn) { timeouts.push(fn); return timeouts.length; }, clearTimeout() {},
    setInterval(fn) { intervals.push(fn); return intervals.length; }, clearInterval() {} };
  vm.createContext(context);
  vm.runInContext(CLIENT, context, { filename: 'saas-client.js' });
  vm.runInContext(FARM, context, { filename: 'farm-ui.js' });
  vm.runInContext(HOME, context, { filename: 'home-points.js' });
  const originalDispose = window.FamilyFarmUI.dispose;
  window.FamilyFarmUI.dispose = function () { calls.disposed++; originalDispose(); };
  // Expose existing functions for invoking asynchronous browser entry points; do
  // not bypass bootstrap or replace any application implementation.
  const marker = "  if (!M) { document.getElementById('app').innerHTML";
  assert.equal(APP.indexOf(marker), APP.lastIndexOf(marker));
  new vm.Script(APP, { filename: 'app.js' });
  const hook = `window.__v13 = { request: request, sync: sync, loadMeta: loadMeta, action: beginAction, open: openForm,
    today: today, clock: clock, niceDate: niceDate, niceTime: niceTime, due: dueTasks, makeAction: makeAction, playStatus: playStatus,
    avatar: loadAvatar, ai: contextualInterpret, wake: displayMode, listen: listen, parent: submitParent,
    get: function () { return { state: state, revision: revision, pending: pending, retry: retryTx, setup: setupTx,
      privateConfig: privateConfig, drafts: drafts, ui: ui, meta: meta, familyDay: familyDay, serverTime: serverTime, serverReceived: serverReceived, reminderSound: reminderSound }; }
  };\n`;
  vm.runInContext(APP.replace(marker, hook + marker), context, { filename: 'app.js' });
  function emit(events, name, event = {}) { for (const fn of events[name] || []) fn(event); }
  function click(action, id, business) { const el = element(); el.tagName = 'BUTTON'; el.attributes[business ? 'data-action' : 'data-saas'] = action; if (id) el.attributes['data-id'] = id; emit(documentEvents, 'click', { target: el, preventDefault() {} }); }
  function submit(kind, values) { const el = element('saas-form'); el.attributes['data-saas-form'] = kind; el.elements = Object.entries(values).map(([name, value]) => ({ name, value })); el.checkValidity = () => true; emit(documentEvents, 'submit', { target: el, preventDefault() {} }); }
  function pending(url, method) { return xhrs.filter(x => x.url === url && (!method || x.method === method)).at(-1); }
  function session(verified = true, list = FAMILIES, userId = USER.id, token = 'csrf-' + userId) { pending('/api/session').respond(200, { authenticated: true, user: { ...USER, id: userId, verified }, families: list, csrfToken: token }); }
  function family(id = 'family-a') { click('select-family', id); const parent = options.parentConfigured === false ? { configured: false, method: null } : { configured: true, method: 'pin' }; const x = pending('/api/state'); x.respond(200, { ...snapshot(id), parent }); const meta = pending('/api/meta'); if (meta && !meta.aborted) meta.respond(200, { familyId: id, userId: USER.id, revision: 1, parent }); }
  function login() { session(); family(); }
  return { window, document, elements, element, stored, channels, advance: ms => { elapsed += ms; }, xhrs, calls, intervals, timeouts, readers, images, revoked, wake, audio, click, submit, pending, session, family, login,
    api: window.__v13, emitDocument: (name, event) => emit(documentEvents, name, event), emitWindow: (name, event) => emit(windowEvents, name, event),
    html: () => elements.get('app').innerHTML, state: () => copy(window.FamilyDemo.getState()), ui: () => copy(window.FamilyDemo.getUI()) };
}

test('v13 auth-first bootstrap never reads origin business caches or creates a seed, even when storage throws', () => {
  for (const storageThrows of [false, true]) {
    const h = harness({ storageThrows });
    assert.equal(h.state(), null);
    assert.deepEqual(h.calls.reads.filter(key => key !== HOME_PREFERENCE), ['ttjf-saas-auth-change-v1']); assert.deepEqual(h.calls.writes, []); assert.equal(h.calls.seed, 0); assert.equal(h.calls.normalize, 0);
    assert.deepEqual(h.xhrs.map(x => x.url), ['/api/session']);
    h.pending('/api/session').respond(200, { authenticated: false });
    assert.match(h.html(), /登录/); assert.doesNotMatch(h.html(), /甲私有孩子/);
    h.intervals.forEach(fn => fn()); h.window.FamilyFarmUI.tick(); h.emitWindow('pageshow', { persisted: false });
    assert.equal(h.xhrs.length, 1); assert.equal(h.calls.scenes, 0);
  }
});

test('first PIN only continues its assistant award with the matching server resume proof', () => {
  for (const proofCase of ['valid', 'missing', 'other-action', 'other-turn', 'other-day', 'other-revision']) {
    const h = harness({ parentConfigured: false }); h.login();
    h.api.open('points', { name: '阅读', points: 5, reason: '' });
    const ref = { generation: 'first-pin-generation', turnId: 'first-pin-turn', actionId: 'first-pin-award', type: 'points.add' };
    h.api.get().ui.form.assistantDraft = { ...ref, sourceRevision: 1, familyDay: '2026-11-16' };
    h.api.action({ type: 'points.add', name: '阅读', points: 5, reason: '' }, '已保存');
    h.api.parent({});
    assert.equal(h.ui().authPhase, 'setup');
    h.api.parent({ elements: { setupPin: { value: '246810' }, setupConfirm: { value: '246810' } } });
    const setting = h.pending('/api/action');
    assert.deepEqual(copy(setting.body.assistantResume), ref);
    const configured = snapshot('family-a', 2); configured.state.appliedActions.push(setting.body.action.id);
    const proof = { ...ref, sourceRevision: 2, familyDay: '2026-11-16' };
    if (proofCase === 'other-action') proof.actionId = 'another-award';
    if (proofCase === 'other-turn') proof.turnId = 'another-turn';
    if (proofCase === 'other-day') proof.familyDay = '2026-11-17';
    if (proofCase === 'other-revision') proof.sourceRevision = 3;
    setting.respond(200, { ...configured, ...(proofCase === 'missing' ? {} : { assistantResume: proof }) });
    assert.deepEqual(h.state().points, configured.state.points, 'setup does not add an award to the seeded fixture');
    const challenge = h.pending('/api/parent/challenge');
    if (proofCase !== 'valid') {
      assert.equal(challenge, undefined, proofCase + ': no authorization with an unverified resume');
      assert.equal(h.ui().auth, false); assert.equal(h.ui().form, 'points');
      assert.equal(h.api.get().ui.form.assistantDraft.sourceRevision, 1);
      continue;
    }
    assert.equal(challenge.body.revision, 2); assert.equal(challenge.body.action.id, ref.actionId);
    assert.deepEqual(copy(challenge.body.assistantDraft), { generation: ref.generation, turnId: ref.turnId });
    challenge.respond(200, { familyId: 'family-a', userId: USER.id, challengeId: 'first-pin-challenge', method: 'pin', expiresAt: new Date(+NOW + 120000).toISOString() });
    const verify = h.pending('/api/parent/verify'); assert.equal(verify.body.answer, '246810');
    verify.respond(200, { familyId: 'family-a', userId: USER.id, grant: 'first-pin-grant' });
    const award = h.pending('/api/action');
    assert.equal(award.body.action.type, 'points.add'); assert.equal(award.body.action.id, ref.actionId);
    assert.equal(award.body.revision, 2); assert.equal(award.body.grant, 'first-pin-grant');
  }
});

test('device bypass retry from a reopened editor retains its assistant action and falls back to PIN after revocation', () => {
  const h = harness(); h.login();
  const scope = { familyId: 'family-a', userId: USER.id };
  h.pending('/api/parent/device', 'GET').respond(200, { ...scope, enabled: true, scopeVersion: 2 });
  h.api.open('points', { name: '重试阅读', points: 7, reason: '' });
  const binding = { generation: 'device-retry-generation', turnId: 'device-retry-turn', actionId: 'device-retry-award',
    type: 'points.add', sourceRevision: 1, familyDay: '2026-11-16' };
  h.api.get().ui.form.assistantDraft = binding;
  const action = { type: 'points.add', name: '重试阅读', points: 7, reason: '' };
  h.api.action({ ...action }, '已保存'); h.api.parent({});
  const lost = h.pending('/api/action'), original = copy(lost.body), before = M.totals(h.state());
  assert.equal(original.grant, undefined);
  lost.respond(0, {});
  assert.equal(h.ui().authPhase, 'retry');
  h.click('parent-cancel', null, true);
  assert.equal(h.ui().form, 'points'); assert.equal(h.ui().auth, false);
  h.pending('/api/state').respond(200, snapshot('family-a'));
  h.api.action({ ...action }, '已保存');
  assert.equal(h.ui().pending, true); assert.equal(h.ui().auth, true);
  const retried = h.pending('/api/action'); assert.deepEqual(copy(retried.body), original);
  retried.respond(403, { ...scope, code: 'PARENT_REQUIRED' });
  assert.equal(h.ui().pending, false); assert.equal(h.ui().authPhase, 'loading');
  assert.deepEqual(M.totals(h.state()), before);
  assert.equal(h.xhrs.filter(x => x.url === '/api/action').length, 2);
  const challenge = h.pending('/api/parent/challenge');
  assert.deepEqual(copy(challenge.body.action), original.action);
  assert.deepEqual(copy(challenge.body.assistantDraft), original.assistantDraft);
  assert.equal(challenge.body.revision, original.revision);
  challenge.respond(200, { ...scope, challengeId: 'device-retry-challenge', method: 'pin', expiresAt: new Date(+NOW + 120000).toISOString() });
  h.api.parent({ elements: { answer: { value: '246810' } } });
  h.pending('/api/parent/verify').respond(200, { ...scope, grant: 'device-retry-grant' });
  const authorized = h.pending('/api/action');
  assert.deepEqual(copy(authorized.body.action), original.action);
  assert.deepEqual(copy(authorized.body.assistantDraft), original.assistantDraft);
  assert.equal(authorized.body.grant, 'device-retry-grant');
  const committed = snapshot('family-a', 2);
  committed.state = M.apply(h.state(), authorized.body.action, NOW, 'Asia/Shanghai');
  authorized.respond(200, committed);
  assert.equal(h.ui().pending, false); assert.equal(h.ui().auth, false);
  assert.equal(h.state().points.filter(row => row.id === 'points-' + binding.actionId).length, 1);
  assert.equal(M.totals(h.state()).earned, before.earned + 7);
});

test('v13 registration waits for email, unverified login cannot load or create a family, fragments require explicit POST', () => {
  const h = harness(); h.pending('/api/session').respond(200, { authenticated: false });
  h.click('register'); h.submit('register', { email: 'new@example.test', password: 'Password-test-13', confirmPassword: 'Password-test-13' });
  h.pending('/api/auth/register').respond(202, { ok: true });
  assert.equal(h.window.FamilySaas.status().view, 'pending'); assert.equal(h.state(), null);
  assert.equal(h.xhrs.filter(x => x.url === '/api/state').length, 0);
  h.click('login'); h.submit('login', { email: 'new@example.test', password: 'Password-test-13' });
  h.pending('/api/auth/login').respond(200, { authenticated: true, user: { ...USER, verified: false }, families: [], csrfToken: 'csrf-unverified' });
  assert.equal(h.window.FamilySaas.status().view, 'unverified'); h.click('create'); assert.equal(h.window.FamilySaas.status().view, 'unverified');
  h.click('resend'); assert.equal(h.pending('/api/auth/resend-verification').headers['X-CSRF-Token'], 'csrf-unverified');
  for (const kind of ['verify', 'reset', 'invite']) {
    const f = harness({ hash: '#' + kind + '=private-token' });
    assert.equal(f.window.location.hash, ''); assert.equal(f.window.replacedURL, '/');
    assert.equal(f.xhrs.length, 1); assert.equal(f.xhrs[0].method, 'GET'); assert.doesNotMatch(f.html(), /private-token/);
    f.pending('/api/session').respond(200, { authenticated: false });
    if (kind === 'verify') { f.click('verify'); assert.equal(f.pending('/api/auth/verify-email').body.token, 'private-token'); }
    else if (kind === 'reset') { f.submit('reset', { password: 'Password-reset-13', confirmPassword: 'Password-reset-13' }); assert.equal(f.pending('/api/auth/reset-password').body.token, 'private-token'); }
    else assert.equal(f.window.FamilySaas.status().view, 'login');
  }
});

test('v13 empty-account create retries use one requestId and never initialize local data', () => {
  const h = harness(); h.session(true, []); assert.equal(h.window.FamilySaas.status().view, 'onboarding');
  h.click('create'); h.submit('create', { name: '新家庭', childName: '小星' });
  const first = h.pending('/api/families'); assert.equal(first.headers['X-CSRF-Token'], 'csrf-user-one');
  first.ontimeout(); h.submit('create', { name: '新家庭', childName: '小星' });
  assert.equal(h.pending('/api/families').body.requestId, first.body.requestId);
  assert.equal(h.state(), null); assert.equal(h.calls.seed, 0); assert.deepEqual(h.calls.reads.filter(key => key !== HOME_PREFERENCE), ['ttjf-saas-auth-change-v1']);
});

test('v13 every business request has scope headers and all late success, conflict, 401 and timeout effects are ignored', () => {
  for (const code of [200, 409, 401, 0]) {
    const h = harness(); h.login(); let effects = 0;
    const urls = ['/api/state', '/api/meta', '/api/parent/challenge', '/api/parent/verify', '/api/action', '/api/assistant'];
    const held = urls.map(url => { h.api.request(url === '/api/state' || url === '/api/meta' ? 'GET' : 'POST', url, url === '/api/state' || url === '/api/meta' ? null : { action: { id: 'same-id', type: 'parent.setup' } }, () => { effects++; }); return h.pending(url); });
    held.forEach(x => { assert.equal(x.headers['X-Family-ID'], 'family-a'); if (x.method === 'POST') assert.equal(x.headers['X-CSRF-Token'], 'csrf-user-one'); });
    h.window.FamilySaas.openSettings(); assert.equal(h.state(), null); h.family('family-b');
    const before = h.html(), scope = copy(h.window.FamilySaas.status());
    held.forEach(x => { assert.equal(x.aborted, true); if (code === 0) x.ontimeout(); else x.respond(code, { ...snapshot('family-a'), code: code === 401 ? 'AUTH_REQUIRED' : 'CONFLICT', grant: 'old-grant' }); });
    assert.equal(effects, 0); assert.equal(h.state().childName, '乙私有孩子'); assert.equal(h.html(), before);
    assert.deepEqual(copy(h.window.FamilySaas.status()), scope); assert.equal(h.ui().pending, false);
    assert.ok(h.calls.reads.every(key => key === 'ttjf-saas-device-sound-v1' || key === 'ttjf-saas-auth-change-v1' || key === HOME_PREFERENCE)); assert.deepEqual(h.calls.writes, []);
  }
});

test('v13 actual action conflict and old state response cannot mutate new family revision, locks or feedback', () => {
  const h = harness(); h.login(); h.api.sync(); const get = h.pending('/api/state');
  const taskId = h.state().tasks[0].id;
  h.api.action({ type: 'task.toggle', taskId, id: 'same-action-id', done: true }, '甲反馈');
  const post = h.pending('/api/action'); assert.equal(h.ui().pending, true);
  h.window.FamilySaas.openSettings(); h.family('family-b'); const before = h.html();
  post.respond(409, { ...snapshot('family-a', 999), error: '旧冲突' }); get.respond(200, snapshot('family-a', 1000));
  assert.equal(h.state().childName, '乙私有孩子'); assert.equal(h.ui().revision, 1); assert.equal(h.ui().pending, false);
  assert.equal(h.api.get().retry, null); assert.equal(h.api.get().ui.auth, null); assert.equal(h.html(), before);
});

test('v13 current auth/membership failures erase state and foreign envelopes never reach app callbacks', () => {
  for (const failure of [[401, 'AUTH_REQUIRED'], [403, 'EMAIL_UNVERIFIED'], [403, 'FAMILY_FORBIDDEN']]) {
    const h = harness(); h.login(); h.api.open('points', { name: '私有草稿', points: 8, reason: '私有原因' });
    h.api.request('GET', '/api/state', null, () => assert.fail('unauthorized callback'));
    h.pending('/api/state').respond(failure[0], { code: failure[1] });
    assert.equal(h.state(), null); assert.equal(h.ui().ready, false); assert.doesNotMatch(h.html(), /甲私有孩子|私有草稿|私有原因/);
    assert.deepEqual(Object.keys(h.api.get().drafts), []); assert.equal(h.api.get().serverTime, 0); assert.equal(h.api.get().familyDay, null);
    assert.ok(h.calls.disposed >= 2); assert.equal(h.window.FamilySaas.status().view, 'checking');
  }
  const h = harness(); h.login(); let changed = false;
  h.api.request('GET', '/api/state', null, () => { changed = true; });
  h.pending('/api/state').respond(200, snapshot('family-b'));
  assert.equal(changed, false); assert.equal(h.state(), null); assert.equal(h.window.FamilySaas.status().view, 'error');
});

test('v13 late assistant/avatar and wake-lock results cannot affect another family, and resources are stopped', () => {
  const h = harness(); h.login();
  h.api.open('points', { aiText: '甲私有指令', name: '', points: 2 }); h.api.ai('points'); const ai = h.pending('/api/assistant');
  h.api.open('profile', { childName: '甲私有昵称', childAvatar: '' });
  h.api.avatar({ type: 'image/jpeg', size: 400, slice() { return {}; } });
  const reader = h.readers[0]; reader.result = new Uint8Array([255, 216, 255, 0]).buffer; reader.onload();
  const image = h.images[0], lateImage = image.onload;
  h.api.listen('speech'); h.api.wake();
  h.window.FamilySaas.openSettings(); h.family('family-b'); h.api.open('points', { aiText: '乙指令', name: '乙手动输入', points: 3 });
  const before = h.html(); ai.respond(200, { familyId: 'family-a', userId: USER.id, kind: 'action', action: { type: 'points.add', payload: { name: '甲AI内容', points: 20 } } });
  lateImage(); let released = 0; h.wake[0].resolve({ released: false, release() { released++; return { catch() {} }; }, addEventListener() {} });
  assert.equal(h.api.get().ui.form.data.name, '乙手动输入'); assert.equal(h.state().childName, '乙私有孩子'); assert.equal(h.html(), before);
  assert.equal(h.calls.canvas, 0); assert.equal(h.revoked.length, 1); assert.equal(reader.aborted, true); assert.equal(released, 1);
  assert.equal(h.calls.recognitionAbort, 1); assert.ok(h.audio.includes('complete')); assert.equal(h.ui().screenAwake, false);
});

test('v13 visibility/pageshow and cross-tab changes hide content before session recheck; farm and inherited interval stay gated', () => {
  const h = harness(); h.login(); h.document.hidden = true; h.emitDocument('visibilitychange');
  assert.equal(h.state(), null); assert.equal(h.window.FamilySaas.status().ready, false); const count = h.xhrs.length;
  h.intervals.forEach(fn => fn()); h.window.FamilyFarmUI.tick(); h.window.FamilyFarmUI.afterRender(); assert.equal(h.xhrs.length, count); assert.equal(h.calls.scenes, 0);
  h.document.hidden = false; h.emitWindow('pageshow', { persisted: true });
  assert.equal(h.pending('/api/session').url, '/api/session'); assert.equal(h.state(), null); assert.doesNotMatch(h.html(), /甲私有孩子/);
  const heldSession = h.pending('/api/session');
  h.emitWindow('storage', { key: 'ttjf-saas-auth-change-v1', newValue: 'random-non-pii-signal' });
  assert.equal(heldSession.aborted, true);
  heldSession.respond(200, { authenticated: true, user: USER, families: FAMILIES, csrfToken: 'stale-csrf' }); assert.equal(h.state(), null);
  h.pending('/api/session').respond(200, { authenticated: false }); assert.equal(h.window.FamilySaas.status().view, 'login');
});

test('v13 logout clears immediately, emits only opaque cross-tab signal and ignores old response', () => {
  const h = harness(); h.login(); h.api.sync(); const held = h.pending('/api/state');
  h.window.FamilySaas.logout(); assert.equal(h.state(), null); assert.equal(h.ui().ready, false);
  const logout = h.pending('/api/auth/logout'); assert.equal(logout.headers['X-CSRF-Token'], 'csrf-user-one');
  held.respond(200, snapshot('family-a')); logout.respond(200, { ok: true });
  assert.equal(h.window.FamilySaas.status().view, 'login'); assert.equal(h.state(), null);
  assert.ok(h.calls.writes.length >= 1);
  h.calls.writes.forEach(([key, value]) => { assert.equal(key, 'ttjf-saas-auth-change-v1'); assert.doesNotMatch(value, /user-one|family-a|@|私有|csrf/); });
});

test('v13 runtime flag is explicit and legacy bootstrap still accepts its local cache without account module', () => {
  const h = harness({ legacy: true }); assert.equal(h.window.FamilySaas, undefined);
  assert.ok(h.calls.reads.includes('little-steps-demo-v1')); assert.ok(h.state().tasks.length); assert.equal(h.calls.normalize, 1);
  assert.equal(h.xhrs.some(x => x.url === '/api/session'), false); assert.equal(h.pending('/api/state').headers['X-Family-ID'], undefined);
  const index = source('index.html'); const files = ['runtime.js', 'saas-client.js', 'model.js', 'farm-ui.js', 'home-points.js', 'app.js'];
  for (let i = 1; i < files.length; i++) assert.ok(index.indexOf('src="' + files[i - 1] + '"') < index.indexOf('src="' + files[i] + '"'));
  const runtime = { window: {} }; vm.runInNewContext(source('runtime.js'), runtime); assert.equal(runtime.window.__TTJF_SAAS__, false);
});

function hide(h) { h.document.hidden = true; h.emitDocument('visibilitychange'); }
function show(h) { h.document.hidden = false; h.emitDocument('visibilitychange'); }
function completeResume(h, revision = 1, mutate) { h.session(); const value = snapshot('family-a', revision); if (mutate) mutate(value.state); h.pending('/api/state').respond(200, value); }
function selectPointCategory(h, formId, value) {
  const input = h.element(), form = h.element(formId), confirm = h.element();
  form.querySelector = selector => selector === '[data-action="points-confirm"]' ? confirm : null;
  input.name = 'categoryId'; input.value = value; input.form = form;
  h.emitDocument('change', { type: 'change', target: input });
  if (formId === 'parent-form') {
    assert.ok(confirm.textContent, '分类变动后可以读到确认按钮名称');
    assert.equal(confirm.disabled, false);
  }
}

test('a later family refresh confirms an award sent before two visibility changes without submitting it again', () => {
  const h = harness(); h.login();
  const scope = { familyId: 'family-a', userId: USER.id };
  h.pending('/api/parent/device', 'GET').respond(200, { ...scope, enabled: true, scopeVersion: 2 });
  const award = { type: 'points.add', name: '独立订正两道题', points: 7, reason: '' };
  const before = snapshot('family-a', 2);
  before.state = M.apply(before.state, { ...award, id: 'similar-earlier-award' }, NOW, 'Asia/Shanghai');
  h.api.sync(); h.pending('/api/state').respond(200, before);
  h.api.open('points', { name: award.name, points: award.points }); h.api.action({ ...award }, '已保存'); h.api.parent({});
  const first = h.pending('/api/action');
  const after = { ...before, revision: 3, state: M.apply(before.state, first.body.action, NOW, 'Asia/Shanghai') };
  for (let i = 0; i < 2; i++) {
    hide(h); show(h); h.session();
    h.pending('/api/state').respond(200, before);
    assert.equal(h.state().points.length, before.state.points.length);
    assert.doesNotMatch(h.elements.get('toast').textContent, /已记好/);
  }
  first.respond(200, after);
  assert.equal(h.state().points.length, before.state.points.length, 'a response from an old view cannot update the current one');
  h.api.sync(); h.pending('/api/state').respond(200, after);
  assert.equal(h.ui().form, null, 'the family refresh closes the completed award draft');
  assert.match(h.elements.get('toast').textContent, /已记好.*独立订正两道题.*\+7/);
  assert.equal(h.xhrs.filter(request => request.url === '/api/action').length, 1);
});

test('templates with the same name and score show their categories before selection in the award form', () => {
  const h = harness(); h.login();
  const current = snapshot('family-a', 2);
  current.state = M.createEmptyFamily({ childName: '小乐' }, NOW);
  current.state.pointItems = [
    ['book', 3, 'study'], ['uncategorized', 3, ''], ['ball', 3, 'exercise'], ['longer', 5, 'study']
  ].map(([id, points, categoryId]) => ({ id, name: '五分钟挑战', points, categoryId, enabled: true, reason: '' }));
  h.api.sync(); h.pending('/api/state').respond(200, current);
  h.click('home-view', 'points', true);
  function card(css, id) {
    const matches = [...h.html().matchAll(/<button ([^>]+)>([\s\S]*?)<\/button>/g)];
    const result = matches.find(([, attrs]) => attrs.includes(css) && attrs.includes('data-id="' + id + '"'));
    assert.ok(result, css + ': ' + id);
    return { spoken: result[1].match(/aria-label="([^"]+)"/)[1], visible: result[2].replace(/<[^>]+>/g, ' ') };
  }
  assert.doesNotMatch(h.html(), /data-action="choose-point"/);
  h.click('add-points', null, true);
  for (const id of ['book', 'uncategorized', 'ball']) {
    const label = { book: '学习', uncategorized: '未分类', ball: '运动' }[id];
    const { spoken, visible } = card('data-action="book-preset"', id);
    assert.ok(spoken.includes(label) && visible.includes(label), 'Both labels distinguish ' + id);
  }
  const separate = card('data-action="book-preset"', 'longer');
  assert.ok(!separate.spoken.includes('学习') && !separate.visible.includes('学习'));
  const legacy = { id: 'old', name: '跳绳五分钟', enabled: true, points: 3, reason: '' };
  current.state.pointItems = [legacy, { ...legacy, id: 'manual-none', categoryId: '' }];
  h.click('form-close', null, true);
  h.api.sync(); h.pending('/api/state').respond(200, { ...current, revision: 3 });
  h.click('add-points', null, true);
  assert.match(card('data-action="book-preset"', 'old').visible, /运动/);
  assert.match(card('data-action="book-preset"', 'manual-none').visible, /未分类/);
  current.state.pointItems = [legacy, { ...legacy, id: 'sport', categoryId: 'exercise' }, { ...legacy, id: 'disabled', enabled: false, categoryId: '' }];
  h.click('form-close', null, true);
  h.api.sync(); h.pending('/api/state').respond(200, { ...current, revision: 4 });
  h.click('add-points', null, true);
  assert.doesNotMatch(card('data-action="book-preset"', 'old').visible, /运动/);
  assert.doesNotMatch(card('data-action="book-preset"', 'sport').visible, /运动/);
});

test('editing template scores preserves missing, uncategorized and archived choices while a new award uses active categories', () => {
  const h = harness(); h.login();
  const current = snapshot('family-a', 2);
  current.state.pointCategories = M.pointCategories(current.state).map(c => ({ ...c, archived: c.id === 'study' }));
  const templates = [
    { id: 'unassigned-template', name: '课间跳绳' },
    { id: 'uncategorized-template', name: '课间跑步', categoryId: '' },
    { id: 'archived-template', name: '课后阅读', categoryId: 'study' }
  ].map(t => ({ ...t, points: 3, reason: '', enabled: true }));
  current.state.pointItems.push(...templates);
  h.api.sync(); h.pending('/api/state').respond(200, current);
  for (const template of templates) {
    h.api.open('pointItem', template);
    const edit = h.api.get().ui.form;
    const saved = h.api.makeAction(edit, { ...template, points: 5, enabled: 'true' });
    assert.equal(saved.item.categoryId, template.categoryId);
    assert.equal(Object.hasOwn(saved.item, 'categoryId'), Object.hasOwn(template, 'categoryId'));
    if (template.categoryId) assert.match(h.html(), /value="study" selected>学习（已归档）/);
    h.api.open('points', { itemId: template.id, name: template.name, points: template.points });
    const award = h.api.get().ui.form;
    const action = h.api.makeAction(award, award.data);
    const next = M.apply(current.state, { ...action, id: 'quick-' + template.id }, NOW, 'Asia/Shanghai');
    const record = next.points.at(-1);
    assert.equal(record.categoryId, template.categoryId === 'study' ? undefined : template.categoryId === '' ? '' : 'exercise');
  }
});

test('a new category can match earlier unidentified awards and templates when the parent leaves matching automatic', () => {
  const h = harness(); h.login();
  h.pending('/api/parent/device', 'GET').respond(200, { familyId: 'family-a', userId: USER.id, enabled: true, scopeVersion: 2 });
  const before = snapshot('family-a');
  h.api.open('points', { name: '观星', points: 3, saveAsTemplate: true });
  const award = h.api.get().ui.form;
  h.api.action(h.api.makeAction(award, award.data));
  assert.equal(h.ui().authPhase, 'confirm');
  selectPointCategory(h, 'parent-form', '');
  selectPointCategory(h, 'parent-form', '@auto');
  h.api.parent({});
  const sent = h.pending('/api/action');
  let stored = M.apply(before.state, sent.body.action, NOW, 'Asia/Shanghai');
  sent.respond(200, { ...before, revision: 2, state: stored });
  const point = stored.points.at(-1);
  assert.ok(!Object.hasOwn(point, 'categoryId'));
  assert.ok(!Object.hasOwn(stored.pointItems.find(item => item.id === point.itemId), 'categoryId'));

  h.api.open('pointItem', { name: '观星', points: 4, enabled: true });
  const template = h.api.get().ui.form;
  const create = h.api.makeAction(template, { ...template.data, enabled: 'true' });
  stored = M.apply(stored, { ...create, id: 'new-star-template' }, NOW, 'Asia/Shanghai');
  assert.ok(!Object.hasOwn(stored.pointItems.at(-1), 'categoryId'));
  stored = M.apply(stored, { type: 'pointCategory.save', id: 'stars', category: { name: '观星' } }, NOW, 'Asia/Shanghai');
  h.api.sync(); h.pending('/api/state').respond(200, { ...before, revision: 4, state: stored });
  h.api.open('points', { name: '观星', points: 3 });
  assert.match(h.html(), /value="category-stars" selected>观星/);
  h.click('add-points', null, true); h.click('choose-point', point.itemId, true);
  assert.match(h.html(), /value="category-stars" selected>观星/);
  assert.ok(!Object.hasOwn(h.state().points.at(-1), 'categoryId'));
});

test('a delayed automatic award receipt preserves a later explicit unclassified draft', () => {
  const h = harness(); h.login();
  h.pending('/api/parent/device', 'GET').respond(200, { familyId: 'family-a', userId: USER.id, enabled: true, scopeVersion: 2 });
  const before = snapshot('family-a');
  h.api.open('points', { name: '观星', points: 3 });
  const editor = h.api.get().ui.form;
  h.api.action(h.api.makeAction(editor, editor.data)); h.api.parent({});
  const original = h.pending('/api/action').body.action;
  assert.ok(!Object.hasOwn(original, 'categoryId'));
  hide(h); show(h); h.session(); h.pending('/api/state').respond(200, before);
  selectPointCategory(h, 'editor-form', '');
  h.api.sync();
  h.pending('/api/state').respond(200, { ...before, revision: 2, state: M.apply(before.state, original, NOW, 'Asia/Shanghai') });
  assert.equal(h.ui().form, 'points');
  const draft = h.api.get().ui.form;
  assert.equal(h.api.makeAction(draft, draft.data).categoryId, '');
  assert.equal(h.xhrs.filter(request => request.url === '/api/action').length, 1);
});

test('a late award receipt keeps the original classification and the newly edited category draft', () => {
  const h = harness(); h.login();
  const before = snapshot('family-a');
  h.pending('/api/parent/device', 'GET').respond(200, { familyId: 'family-a', userId: USER.id, enabled: true, scopeVersion: 2 });
  function review() {
    const f = h.api.get().ui.form;
    h.api.action(h.api.makeAction(f, f.data));
    assert.equal(h.ui().authPhase, 'confirm');
  }
  h.api.open('points', { name: '课后阅读', points: 3, saveAsTemplate: true });
  review(); assert.match(h.html(), /value="study" selected/);
  selectPointCategory(h, 'parent-form', '');
  h.click('parent-cancel', null, true);
  review(); h.api.parent({});
  const sent = h.pending('/api/action').body.action;
  assert.equal(sent.categoryId, '');

  hide(h); show(h); h.session(); h.pending('/api/state').respond(200, before);
  selectPointCategory(h, 'editor-form', 'exercise');
  const after = { ...before, revision: 2, state: M.apply(before.state, sent, NOW, 'Asia/Shanghai') };
  h.api.sync(); h.pending('/api/state').respond(200, after);
  assert.equal(h.state().points.find(row => row.id === 'points-' + sent.id).categoryId, '');
  assert.equal(h.state().pointItems.find(row => row.id === 'item-' + sent.id).categoryId, '');
  assert.equal(h.ui().form, 'points');
  const draft = h.api.get().ui.form;
  assert.equal(h.api.makeAction(draft, draft.data).categoryId, 'exercise');
  assert.equal(h.xhrs.filter(request => request.url === '/api/action').length, 1);
});

test('returning the next day shows the committed award with its original date and time', () => {
  const h = harness(); h.login();
  h.pending('/api/parent/device', 'GET').respond(200, { familyId: 'family-a', userId: USER.id, enabled: true, scopeVersion: 2 });
  h.api.open('points', { name: '课后阅读', points: 3, recordDate: '2026-11-16', recordTime: '15:30' });
  const form = h.api.get().ui.form;
  h.api.action(h.api.makeAction(form, form.data), '已保存'); h.api.parent({});
  const original = h.pending('/api/action').body.action;
  const nextDay = snapshot('family-a', 2);
  nextDay.state = M.apply(nextDay.state, original, NOW, 'Asia/Shanghai');
  nextDay.familyDay = '2026-11-17'; nextDay.serverNow = '2026-11-17T01:00:00Z';
  hide(h); show(h); h.session(); h.pending('/api/state').respond(200, nextDay);
  assert.equal(h.ui().form, null, 'crossing midnight must not turn a completed award into a new draft');
  assert.match(h.elements.get('toast').textContent, /已记好.*课后阅读.*昨天 15:30/);
  assert.equal(h.xhrs.filter(request => request.url === '/api/action').length, 1);
});

test('a late original receipt shows the recorded time even after the parent has corrected it for today', () => {
  const h = harness(); h.login();
  function trustDevice() {
    h.pending('/api/parent/device', 'GET').respond(200, { familyId: 'family-a', userId: USER.id, enabled: true, scopeVersion: 2 });
  }
  function confirmForm() {
    const form = h.api.get().ui.form;
    h.api.action(h.api.makeAction(form, form.data));
    assert.equal(h.ui().authPhase, 'confirm');
    h.api.parent({});
    return h.pending('/api/action').body.action;
  }
  function resumeWith(value) {
    hide(h); show(h); h.session(); h.pending('/api/state').respond(200, value);
  }
  trustDevice();
  h.api.open('points', { name: '订正作业', points: 3, recordDate: '2026-11-16', recordTime: '15:30' });
  const first = confirmForm();
  const nextDay = { ...snapshot('family-a'), familyDay: '2026-11-17', serverNow: '2026-11-16T16:02:00Z' };
  resumeWith(nextDay); trustDevice();
  const preview = h.api.get().ui.form;
  preview.data.recordTime = '00:00'; preview.data.recordTimeEdited = true;
  h.api.action(h.api.makeAction(preview, preview.data));
  assert.equal(h.ui().authPhase, 'confirm');
  resumeWith(nextDay); trustDevice();
  const editor = h.api.get().ui.form;
  editor.data.recordTime = '00:01'; editor.data.recordTimeEdited = true;
  const corrected = confirmForm();
  assert.equal(corrected.id, first.id);
  assert.equal(corrected.at, '2026-11-16T16:01:00.000Z');
  // The first request committed yesterday. The family sees its ledger row only on this second return.
  const committed = M.apply(nextDay.state, first, NOW, 'Asia/Shanghai');
  resumeWith({ ...nextDay, revision: 2, state: committed });
  assert.match(h.elements.get('toast').textContent, /已记好.*订正作业.*昨天 15:30/);
  assert.equal(h.state().points.filter(row => row.id === 'points-' + first.id).length, 1);
  assert.equal(h.xhrs.filter(request => request.url === '/api/action').length, 2);
});

test('a second interrupted award gets its own receipt after the first draft was closed', () => {
  const h = harness(); h.login();
  const before = snapshot('family-a');
  function sendAward(name, points) {
    h.pending('/api/parent/device', 'GET').respond(200, { familyId: 'family-a', userId: USER.id, enabled: true, scopeVersion: 2 });
    h.api.open('points', { name, points });
    const form = h.api.get().ui.form;
    h.api.action(h.api.makeAction(form, form.data)); h.api.parent({});
    return h.pending('/api/action').body.action;
  }
  const first = sendAward('收好书包', 2);
  hide(h); show(h); completeResume(h);
  h.click('form-close', null, true);
  const second = sendAward('复习错题', 6);
  assert.notEqual(second.id, first.id);
  const after = { ...before, revision: 2, state: M.apply(before.state, second, NOW, 'Asia/Shanghai') };
  hide(h); show(h); h.session(); h.pending('/api/state').respond(200, after);
  assert.equal(h.ui().form, null);
  assert.match(h.elements.get('toast').textContent, /已记好.*复习错题.*\+6/);
  assert.equal(h.xhrs.filter(request => request.url === '/api/action').length, 2);
});

test('v14 same-session recovery restores ordinary drafts only after fresh state and preserves conflict confirmation', () => {
  const h = harness(); h.login();
  h.api.open('points', { name: '待核对的草稿', points: 5, reason: '普通原因', pin: '123456', answer: '654321', grant: 'secret-grant', password: 'secret-password' });
  h.api.action({ type: 'points.add', name: '待核对的草稿', points: 5, reason: '普通原因' }, '已保存');
  assert.equal(h.ui().authPhase, 'confirm');
  assert.equal(h.xhrs.some(x => x.url === '/api/parent/challenge'), false);
  h.api.parent({});
  h.pending('/api/parent/device', 'GET').respond(200, { familyId: 'family-a', userId: USER.id, enabled: false });
  const auth = h.api.get().ui.auth, challenge = h.pending('/api/parent/challenge'); assert.ok(auth);
  auth.autoPin = '123456'; auth.tx.grant = 'old-grant';
  const writesBefore = h.xhrs.filter(x => x.method !== 'GET').length;
  hide(h); assert.equal(h.state(), null); assert.equal(h.ui().auth, false); assert.equal(auth.autoPin, null); assert.equal(auth.tx.grant, null);
  assert.doesNotMatch(h.html(), /待核对的草稿|普通原因|123456|secret-password/);
  show(h); h.session(); assert.equal(h.state(), null); assert.equal(h.api.get().ui.form, null);
  const latest = snapshot('family-a', 7); latest.state.childName = '服务器新昵称'; h.pending('/api/state').respond(200, latest);
  const restored = h.api.get().ui.form; assert.equal(restored.data.name, '待核对的草稿'); assert.equal(restored.data.reason, '普通原因'); assert.equal(restored.openedRevision, 1);
  assert.doesNotMatch(JSON.stringify(h.api.get().drafts) + JSON.stringify(restored), /123456|654321|secret-grant|secret-password/);
  assert.equal(h.state().childName, '服务器新昵称'); assert.equal(h.ui().revision, 7); assert.equal(h.ui().auth, false); assert.equal(h.api.get().retry, null);
  challenge.respond(200, { ...snapshot('family-a'), challengeId: 'stale-challenge', method: 'pin' });
  assert.equal(h.xhrs.filter(x => x.method !== 'GET').length, writesBefore);
  h.api.action({ type: 'points.add', name: '待核对的草稿', points: 5, reason: '普通原因' }, '已保存');
  assert.equal(h.ui().auth, false); assert.equal(h.xhrs.filter(x => x.method !== 'GET').length, writesBefore); assert.equal(restored.openedRevision, 7);
});

test('v14 focus alone leaves input DOM intact and a same-scope cross-tab notification restores drafts', () => {
  const h = harness(); h.login(); h.api.open('task', { title: '尚未保存', date: '2026-11-17', type: 'event', remindDays: 7 });
  const form = h.api.get().ui.form, html = h.html(); h.emitWindow('focus'); assert.equal(h.api.get().ui.form, form); assert.equal(h.html(), html);
  h.session(); assert.equal(h.api.get().ui.form, form); assert.equal(h.html(), html);
  h.emitWindow('storage', { key: 'ttjf-saas-auth-change-v1', newValue: 'other-member-was-invited' });
  assert.equal(h.state(), null); completeResume(h, 2); assert.equal(h.api.get().ui.form.data.title, '尚未保存'); assert.equal(h.api.get().ui.form.openedRevision, 1);
  hide(h); show(h); const held = h.pending('/api/session'); hide(h); assert.equal(held.aborted, true); show(h); completeResume(h, 3); assert.equal(h.api.get().ui.form.data.title, '尚未保存');
});

test('v14 a changed session, user, family membership, or role discards the sealed draft', () => {
  for (const change of ['session', 'user', 'membership', 'role', 'logout']) {
    const h = harness(); h.login(); h.api.open('profile', { childName: '仅甲会话草稿', childAvatar: '' }); hide(h); show(h);
    if (change === 'logout') h.pending('/api/session').respond(200, { authenticated: false });
    else h.session(true, change === 'membership' ? [FAMILIES[1]] : change === 'role' ? [{ ...FAMILIES[0], role: 'parent' }, FAMILIES[1]] : FAMILIES, change === 'user' ? 'user-two' : USER.id, change === 'session' ? 'new-session-token' : change === 'user' ? 'csrf-user-two' : 'csrf-user-one');
    assert.equal(h.api.get().ui.form, null); assert.deepEqual(Object.keys(h.api.get().drafts), []);
    if (h.window.FamilySaas.status().view === 'loading-family') {
      const id = h.window.FamilySaas.status().familyId; h.pending('/api/state').respond(200, { ...snapshot(id), userId: h.window.FamilySaas.status().userId });
    }
    assert.equal(h.api.get().ui.form, null); assert.doesNotMatch(h.html(), /仅甲会话草稿/);
  }
});

test('v14 original photo input receives hidden picker results but cannot cross a session boundary', () => {
  for (const changed of [false, true]) {
    const h = harness(); h.login(); h.api.open('profile', { childName: '头像草稿', childAvatar: '' });
    const input = h.element('avatar-file'); input.tagName = 'INPUT'; input.type = 'file'; input.click = () => {}; h.elements.set(input.id, input); const holder = h.element('profile-input'); holder.appendChild(input);
    h.click('avatar-choose', '', true); hide(h); assert.equal(input.parentNode, h.document.body); assert.equal(input.hidden, true);
    input.files = [{ type: 'image/jpeg', size: 400, slice() { return {}; } }]; h.emitDocument('change', { target: input }); assert.equal(h.readers.length, 0);
    show(h); h.session(true, FAMILIES, USER.id, changed ? 'new-session' : 'csrf-user-one');
    const replacement = h.element('avatar-file'); holder.appendChild(replacement); h.document.querySelector = selector => selector === '#editor-form #avatar-file' ? replacement : null;
    h.pending('/api/state').respond(200, snapshot('family-a'));
    if (changed) { assert.equal(input.parentNode, null); h.emitDocument('change', { target: input }); assert.equal(h.readers.length, 0); assert.equal(h.api.get().ui.form, null); }
    else {
      assert.equal(input.parentNode, holder); assert.equal(input.hidden, false); assert.equal(h.readers.length, 1);
      const reader = h.readers[0]; reader.result = new Uint8Array([255, 216, 255, 0]).buffer; reader.onload(); h.images[0].onload();
      assert.match(h.api.get().ui.form.data.childAvatar, /^data:image\/jpeg;base64,/); assert.equal(h.api.get().ui.form.data.childName, '头像草稿');
      assert.equal(h.xhrs.some(x => x.url === '/api/action'), false);
    }
  }
});

test('v14 removed targets return safely while disabled maintenance drafts remain editable', () => {
  for (const kind of ['task', 'pointItem', 'reward']) {
    const h = harness(); h.login(); const list = kind === 'task' ? 'tasks' : kind === 'pointItem' ? 'pointItems' : 'rewards', item = copy(h.state()[list][0]);
    item.name = '维护草稿'; h.api.open(kind, item); hide(h); show(h); completeResume(h, 2, state => { state[list] = state[list].filter(row => row.id !== item.id); });
    assert.notEqual(h.ui().form, kind);
  }
  for (const kind of ['pointItem', 'reward']) {
    const h = harness(); h.login(); const list = kind === 'pointItem' ? 'pointItems' : 'rewards', item = copy(h.state()[list][0]); item.name = '重新启用前的修改'; item.enabled = false;
    h.api.open(kind, item); hide(h); show(h); completeResume(h, 2, state => { state[list].find(row => row.id === item.id).enabled = false; });
    assert.equal(h.ui().form, kind); assert.equal(h.api.get().ui.form.data.name, '重新启用前的修改'); assert.equal(h.api.get().ui.form.openedRevision, 1);
  }
});

test('v14 family lifecycle forms send canonical writes with CSRF and refresh session authority', () => {
  const cases = [
    { kind: 'rename-family', method: 'PATCH', suffix: '', body: { name: '新家庭名' } },
    { kind: 'transfer-owner', method: 'POST', suffix: '/transfer-owner', body: { userId: 'parent-two', currentPassword: 'Current-password-14' } },
    { kind: 'delete-family', method: 'DELETE', suffix: '', body: { name: '甲家庭', currentPassword: 'Current-password-14' } },
    { kind: 'leave-family', method: 'POST', suffix: '/leave', body: {} }
  ];
  for (const item of cases) {
    const h = harness(); h.session(true, item.kind === 'leave-family' ? [{ ...FAMILIES[0], role: 'parent' }, FAMILIES[1]] : FAMILIES); h.family(); h.window.FamilySaas.openSettings(); h.click('family-settings'); h.click(item.kind);
    if (item.kind === 'transfer-owner') h.pending('/api/families/family-a/members').respond(200, { members: [{ userId: 'parent-two', email: 'parent@example.test', role: 'parent', verified: true }] });
    if (item.kind === 'leave-family') h.click('confirm-leave'); else h.submit(item.kind, item.body);
    const request = h.pending('/api/families/family-a' + item.suffix, item.method); assert.ok(request); assert.deepEqual(request.body, item.body); assert.equal(request.headers['X-CSRF-Token'], 'csrf-user-one');
    const previousSession = h.pending('/api/session'); request.respond(200, { ok: true, family: { id: 'family-a', role: 'owner' } }); assert.notEqual(h.pending('/api/session'), previousSession); assert.equal(h.state(), null);
    h.session(true, item.kind === 'transfer-owner' ? [{ ...FAMILIES[0], role: 'parent' }] : []);
    if (item.kind === 'transfer-owner') { h.pending('/api/state').respond(200, snapshot('family-a')); assert.equal(h.window.FamilySaas.isOwner(), false); }
  }
  const h = harness(); h.session(false); h.click('delete-account'); h.submit('delete-account', { email: USER.email, currentPassword: 'Current-password-14' });
  const deletion = h.pending('/api/auth/delete-account'); assert.equal(deletion.headers['X-CSRF-Token'], 'csrf-user-one'); assert.equal(deletion.body.email, USER.email);
  deletion.respond(409, { code: 'ACCOUNT_OWNS_FAMILIES' }); assert.match(h.html(), /仍有家庭未移交或删除/); assert.doesNotMatch(h.html(), /Current-password-14/);
  h.submit('delete-account', { email: USER.email, currentPassword: 'Current-password-14' }); h.pending('/api/auth/delete-account').respond(200, { ok: true }); h.pending('/api/session').respond(200, { authenticated: false });
  assert.equal(h.window.FamilySaas.status().view, 'login'); assert.equal(h.state(), null);
});

test('v14 SaaS calendar, reminders, points timestamps and midnight follow Shanghai calibrated time', () => {
  const before = process.env.TZ;
  try {
    process.env.TZ = 'America/Los_Angeles'; const h = harness(); h.login();
    assert.equal(h.api.today(), '2026-11-16'); assert.equal(h.api.clock(), '16:00'); assert.equal(h.api.niceTime('2026-11-16T08:00:00Z'), '11/16 16:00'); assert.equal(h.api.niceDate('2026-11-17'), '11月17日');
    const state = h.api.get().state; state.tasks = [{ id: 'due', type: 'task', title: '上海到点', date: '2026-11-16', time: '15:59', remindDays: 0, deleted: false, done: false, note: '', createdAt: NOW.toISOString() }, { id: 'later', type: 'task', title: '上海未到点', date: '2026-11-16', time: '16:01', remindDays: 0, deleted: false, done: false, note: '', createdAt: NOW.toISOString() }];
    assert.deepEqual(Array.from(h.api.due(), t => t.id), ['due']);
    const action = h.api.makeAction({ kind: 'points' }, { name: '校准时间', points: '5', reason: '', recordTime: '16:00' }); assert.equal(action.at, '2026-11-16T08:00:00.000Z');
    h.api.open('task', { id: 'due', type: 'event', title: '重要事件', date: '2026-11-16', time: '18:00', remindDays: 7 }); h.click('task-tomorrow', 'due', true);
    assert.equal(h.api.get().ui.form.data.type, 'event'); assert.equal(h.api.get().ui.form.data.remindDays, 7); assert.equal(h.api.get().ui.form.data.date, '2026-11-17');
    h.advance(8 * 3600 * 1000); assert.equal(h.api.today(), '2026-11-17'); assert.equal(h.api.clock(), '00:00'); assert.equal(h.api.playStatus().familyDay, '2026-11-17');
  } finally { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; }
});

test('an open seven-day summary rolls forward at Shanghai midnight with no new ledger revision', () => {
  const h = harness(); h.login();
  const family = snapshot('family-a', 2);
  const oldest = '本周起始日的阅读', time = '2026-11-10T12:00:00Z';
  family.state = M.apply(family.state, { type: 'points.add', id: 'week-start', name: oldest, points: 3 }, time, 'Asia/Shanghai');
  h.api.sync(); h.pending('/api/state').respond(200, family);
  h.click('home-week', '', true);
  const summary = () => h.html().split('data-testid="home-week-summary"')[1] || '';
  assert.match(summary(), /11月10日 — 11月16日/);
  assert.ok(summary().includes(oldest));

  h.advance(8 * 3600 * 1000);
  h.intervals.forEach(tick => tick());
  assert.equal(h.ui().form, 'homeWeek');
  assert.equal(h.api.get().revision, 2);
  assert.match(summary(), /11月11日 — 11月17日/);
  assert.ok(!summary().includes(oldest));
});

test('v14 only the nonprivate device sound boolean persists across refresh and logout stops playback', () => {
  const stored = {}, h = harness({ stored }); h.login(); h.click('sound', '', true); assert.equal(h.api.get().ui.sound, true); assert.equal(stored['ttjf-saas-device-sound-v1'], 'true');
  h.window.FamilySaas.logout(); assert.equal(h.api.get().ui.sound, false); assert.ok(h.audio.includes('complete')); h.pending('/api/auth/logout').respond(200, { ok: true });
  const refreshed = harness({ stored }); refreshed.login(); assert.equal(refreshed.api.get().ui.sound, true);
  assert.ok(refreshed.calls.reads.every(key => key === 'ttjf-saas-device-sound-v1' || key === 'ttjf-saas-auth-change-v1' || key === HOME_PREFERENCE));
  assert.ok(h.calls.writes.every(([key, value]) => key === 'ttjf-saas-device-sound-v1' ? value === 'true' || value === 'false' : key === 'ttjf-saas-auth-change-v1' && !/user|family|@|csrf/.test(value)));
  const blocked = harness({ storageThrows: true }); blocked.login(); blocked.click('sound', '', true); hide(blocked); show(blocked); completeResume(blocked); assert.equal(blocked.api.get().ui.sound, true);
});

const AUTH_SIGNAL = 'ttjf-saas-auth-change-v1';
function storageSignal(h, value) { h.emitWindow('storage', { key: AUTH_SIGNAL, newValue: value }); }
function bothSignals(h, value) { storageSignal(h, value); h.channels[0].onmessage({ data: value }); }
function tryResumeLocked(h) {
  h.emitWindow('focus'); hide(h); show(h); h.emitWindow('pageshow', { persisted: true }); h.window.FamilySaas.recheck();
  storageSignal(h, 'ordinary-account-notification'); h.click('retry-session'); h.click('select-family', 'family-a');
}

test('v14 logout-start keeps other tabs and reloads masked until matching settled, with no duplicate signal effects', () => {
  const stored = {}, observer = harness({ stored }); observer.login(); observer.api.open('profile', { childName: '退出时不能重现的草稿', childAvatar: '' });
  const initiator = harness({ stored, onWrite(key, value) { if (key === AUTH_SIGNAL) storageSignal(observer, value); }, onBroadcast(value) { observer.channels[0].onmessage({ data: value }); } }); initiator.login();
  initiator.window.FamilySaas.logout(); const start = stored[AUTH_SIGNAL], post = initiator.pending('/api/auth/logout');
  assert.match(start, /^logout-start:/); assert.equal(post.headers['X-CSRF-Token'], 'csrf-user-one'); assert.equal(observer.window.FamilySaas.status().view, 'logout-wait');
  assert.equal(observer.window.FamilySaas.status().userId, null); assert.equal(observer.state(), null); assert.doesNotMatch(observer.html(), /甲私有孩子|退出时不能重现的草稿/);
  const requestCount = observer.xhrs.length, epoch = observer.window.FamilySaas.status().epoch; tryResumeLocked(observer); bothSignals(observer, start);
  assert.equal(observer.xhrs.length, requestCount); assert.equal(observer.window.FamilySaas.status().epoch, epoch); assert.equal(observer.state(), null);
  const reloaded = harness({ stored }); assert.equal(reloaded.xhrs.length, 0); assert.equal(reloaded.window.FamilySaas.status().view, 'logout-wait');
  hide(initiator); assert.notEqual(post.aborted, true); post.respond(200, { ok: true });
  assert.equal(observer.xhrs.length, requestCount + 1); observer.pending('/api/session').respond(200, { authenticated: false });
  const settled = stored[AUTH_SIGNAL]; assert.equal(settled, start.replace('logout-start:', 'logout-settled:'));
  bothSignals(observer, start); bothSignals(observer, settled); assert.equal(observer.xhrs.length, requestCount + 1); assert.equal(observer.window.FamilySaas.status().view, 'login'); assert.deepEqual(Object.keys(observer.api.get().drafts), []);
  bothSignals(reloaded, settled); reloaded.pending('/api/session').respond(200, { authenticated: false }); assert.equal(reloaded.window.FamilySaas.status().view, 'login');
});

test('v14 failed or unknown logout remains locked and explicit retries fetch CSRF without restoring a family', () => {
  for (const currentSession of ['active', 'expired', 'invalid']) {
    const stored = {}, h = harness({ stored }); h.login(); h.api.open('profile', { childName: '绝不能恢复', childAvatar: '' }); h.window.FamilySaas.logout(); h.pending('/api/auth/logout').ontimeout();
    assert.match(stored[AUTH_SIGNAL], /^logout-failed:/); const requests = h.xhrs.length; tryResumeLocked(h); assert.equal(h.xhrs.length, requests); assert.equal(h.state(), null); assert.equal(h.window.FamilySaas.status().view, 'logout-error');
    const retry = harness({ stored }); assert.equal(retry.xhrs.length, 0); assert.match(retry.html(), /重试退出/); retry.click('logout'); assert.deepEqual(retry.xhrs.map(x => x.url), ['/api/session']);
    if (currentSession === 'expired') retry.pending('/api/session').respond(200, { authenticated: false });
    else if (currentSession === 'invalid') { retry.pending('/api/session').respond(200, {}); assert.equal(retry.window.FamilySaas.status().view, 'logout-error'); assert.match(stored[AUTH_SIGNAL], /^logout-failed:/); retry.click('logout'); retry.pending('/api/session').respond(200, { authenticated: false }); }
    else { retry.session(); assert.equal(retry.state(), null); assert.equal(retry.window.FamilySaas.status().userId, null); assert.doesNotMatch(retry.html(), /甲家庭|甲私有孩子|绝不能恢复/); assert.equal(retry.pending('/api/auth/logout').headers['X-CSRF-Token'], 'csrf-user-one'); retry.pending('/api/auth/logout').respond(401, { code: 'AUTH_REQUIRED' }); }
    assert.equal(retry.window.FamilySaas.status().view, 'login'); assert.equal(retry.xhrs.some(x => x.url === '/api/state'), false); assert.match(stored[AUTH_SIGNAL], /^logout-settled:/);
  }
});

test('v14 simultaneous logout converges on one live request and stale notifications cannot unlock it', () => {
  const stored = {}, left = harness({ stored }), right = harness({ stored }); left.login(); right.login();
  left.window.FamilySaas.logout(); const first = stored[AUTH_SIGNAL]; right.window.FamilySaas.logout(); const second = stored[AUTH_SIGNAL];
  const winner = first > second ? left : right, loser = winner === left ? right : left, winSignal = first > second ? first : second, loseSignal = first > second ? second : first;
  bothSignals(left, second); bothSignals(right, first);
  assert.notEqual(winner.pending('/api/auth/logout').aborted, true); assert.equal(loser.pending('/api/auth/logout').aborted, true);
  const count = loser.xhrs.length; bothSignals(loser, loseSignal.replace('logout-start:', 'logout-settled:')); bothSignals(winner, loseSignal.replace('logout-start:', 'logout-failed:'));
  assert.equal(loser.xhrs.length, count); assert.equal(winner.window.FamilySaas.status().view, 'logout'); assert.equal(loser.state(), null);
  loser.pending('/api/auth/logout').respond(200, { ok: true }); assert.equal(loser.xhrs.length, count);
  winner.pending('/api/auth/logout').respond(401, { code: 'AUTH_REQUIRED' }); const settled = stored[AUTH_SIGNAL]; assert.equal(settled, winSignal.replace('logout-start:', 'logout-settled:'));
  bothSignals(loser, settled); loser.pending('/api/session').respond(200, { authenticated: false }); bothSignals(loser, loseSignal); bothSignals(winner, loseSignal);
  assert.equal(left.window.FamilySaas.status().view, 'login'); assert.equal(right.window.FamilySaas.status().view, 'login');
});

test('v14 BroadcastChannel logout lock still works when localStorage is blocked', () => {
  const observer = harness({ storageThrows: true }); observer.login(); const initiator = harness({ storageThrows: true, onBroadcast(value) { observer.channels[0].onmessage({ data: value }); } }); initiator.login();
  initiator.window.FamilySaas.logout(); const requests = observer.xhrs.length; tryResumeLocked(observer); assert.equal(observer.xhrs.length, requests); assert.equal(observer.state(), null);
  initiator.pending('/api/auth/logout').respond(200, { ok: true }); observer.pending('/api/session').respond(200, { authenticated: false }); assert.equal(observer.window.FamilySaas.status().view, 'login');
});

function formAssistant(name,fields) {
  return createAssistantService({apiKey:'mock-model',chatEnabled:true,fetch:async (_,options)=>{
    const {instruction}=JSON.parse(JSON.parse(options.body).messages.at(-1).content);
    assert.ok(Object.hasOwn(fields,instruction),instruction);
    const call={type:'function',function:{name,arguments:JSON.stringify(fields[instruction])}};
    return Response.json({choices:[{message:{tool_calls:[call]}}]});
  }});
}

test('adding a reason to the same template keeps the category already selected in the editor',async()=>{
  const h=harness(), service=formAssistant('draft_rule',{
    '观星每次3分，归为运动':{name:'观星',points:3,categoryId:'exercise'},
    '原因：第一次找到北斗星':{reason:'第一次找到北斗星'}
  });
  h.login();
  h.api.open('pointItem',{points:'',enabled:true});
  for (const text of ['观星每次3分，归为运动','原因：第一次找到北斗星']) {
    h.api.get().ui.form.data.aiText=text;
    h.api.ai('pointItemCreate');
    const request=h.pending('/api/assistant');
    const result=await service.interpret(text,h.state(),NOW,{context:request.body.context});
    request.respond(200,{familyId:'family-a',userId:'user-one',result});
  }
  assert.match(h.html(),/value="exercise" selected>运动/);
  const form=h.api.get().ui.form;
  const item=h.api.makeAction(form,form.data).item;
  assert.deepEqual([item.name,item.points,item.categoryId,item.reason],['观星',3,'exercise','第一次找到北斗星']);
});

test('form instructions detach a prior template when the parent describes another behavior',async()=>{
  const h=harness(), service=formAssistant('draft_award',{
    '按阅读模板加分':{itemId:'reading'},
    '观星加2分':{name:'观星',points:2}
  });
  h.login();
  h.api.get().state.pointItems.push({id:'reading',name:'阅读',points:3,enabled:true,categoryId:'study'});
  h.api.open('points',{name:'',points:''});
  for (const text of ['按阅读模板加分','观星加2分']) {
    h.api.get().ui.form.data.aiText=text;
    h.api.ai('points');
    const request=h.pending('/api/assistant');
    const result=await service.interpret(text,h.state(),NOW,{context:'points'});
    request.respond(200,{familyId:'family-a',userId:'user-one',result});
  }
  const form=h.api.get().ui.form, action=h.api.makeAction(form,form.data);
  assert.equal(action.name,'观星'); assert.equal(action.points,2);
  assert.ok(!action.itemId); assert.equal(action.categoryId,undefined);
});

test('a model draft with no category never triggers the manual form’s reading suggestion',async()=>{
  const h=harness(), service=formAssistant('draft_award',{'读书加五分':{name:'阅读',points:5}});
  h.login();
  h.api.open('points',{name:'',points:''});
  h.api.get().ui.form.data.aiText='读书加五分';
  h.api.ai('points');
  const request=h.pending('/api/assistant');
  const result=await service.interpret(request.body.text,h.state(),NOW,{context:'points'});
  request.respond(200,{familyId:'family-a',userId:'user-one',result});
  const form=h.api.get().ui.form, action=h.api.makeAction(form,form.data);
  assert.equal(action.name,'阅读');
  assert.equal(action.points,5);
  assert.equal(action.categoryId,undefined);
});

test('notification click selects the authenticated family and opens its current version of the task', () => {
  const target = snapshot('family-b'), task = target.state.tasks[0];
  task.title = '乙家庭才有的标题';
  const h = harness({ hash: '#reminder=family-b&task=' + task.id });
  assert.equal(h.window.location.hash, '');
  assert.deepEqual(h.xhrs.map(x => x.url), ['/api/session']);
  h.session();
  const load = h.pending('/api/state');
  assert.equal(load.headers['X-Family-ID'], 'family-b');
  load.respond(200, target);
  assert.match(h.html(), /乙家庭才有的标题/);
  assert.equal(h.api.get().ui.form.data.id, task.id);
  h.window.FamilySaas.logout();
  assert.doesNotMatch(h.html(), /乙家庭才有的标题/);
});

test('notification target is discarded after sign-out or when the account lacks family membership', () => {
  const taskId = snapshot('family-b').state.tasks[0].id;
  for (const signedIn of [false, true]) {
    const h = harness({ hash: '#reminder=family-b&task=' + taskId });
    if (signedIn) h.session(true, [FAMILIES[0]]);
    else {
      h.pending('/api/session').respond(200, { authenticated: false });
      assert.equal(h.pending('/api/state'), undefined);
      h.window.FamilySaas.recheck();
      h.session(true, [FAMILIES[0]]);
    }
    const load = h.pending('/api/state');
    assert.equal(load.headers['X-Family-ID'], 'family-a');
    load.respond(200, snapshot('family-a'));
    assert.equal(h.api.get().ui.form, null);
    assert.equal(h.api.get().ui.view, 'points');
  }
});

test('a notification whose task was removed lands on reminders without an editor', () => {
  const h = harness({ hash: '#reminder=family-b&task=missing' });
  h.session();
  h.pending('/api/state').respond(200, snapshot('family-b'));
  assert.equal(h.api.get().ui.view, 'reminders');
  assert.equal(h.api.get().ui.form, null);
});
