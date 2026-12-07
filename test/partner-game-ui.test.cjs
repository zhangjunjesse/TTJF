'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'partner-game.js'), 'utf8');
const { gameHtml } = require('../saas/partner-games.cjs');
const CHANNEL = 'ttjf-partner-game-v1';

function fixture(options = {}) {
  const listeners = {}, calls = [], frames = [], timers = new Map();
  let token = 1, active = true, timerId = 0;
  const nodes = Object.fromEntries(['panel', 'message', 'retry', 'enter', 'title'].map(key => [key, {
    hidden: false, disabled: false, textContent: '', focus() { document.activeElement = this; },
    hasAttribute(name) { return name === 'data-partner-' + key; }
  }]));
  const host = {
    attributes: {}, children: [],
    setAttribute(key, value) { this.attributes[key] = value; },
    querySelector(selector) { return { '.partner-game-status': nodes.panel, '[data-partner-message]': nodes.message, '[data-partner-retry]': nodes.retry }[selector]; },
    appendChild(node) { node.parentNode = this; this.children.push(node); },
    removeChild(node) { this.children.splice(this.children.indexOf(node), 1); node.parentNode = null; }
  };
  const document = {
    activeElement: null,
    addEventListener(name, callback) { listeners['document:' + name] = callback; },
    querySelector(selector) { return { '[data-partner-game]': host, '[data-partner-enter]': nodes.enter }[selector]; },
    getElementById(id) { return id === 'partner-game-title' ? nodes.title : null; },
    createElement(tag) {
      assert.equal(tag, 'iframe');
      const frame = { attributes: {}, messages: [], releases: 0, focused: false,
        setAttribute(key, value) { this.attributes[key] = value; },
        focus() { document.activeElement = this; },
        contentWindow: { postMessage(value, origin) { frame.messages.push({ value: JSON.parse(JSON.stringify(value)), origin }); },
          focus() { frame.focused = true; }, releasePartnerGame() { frame.releases++; } }
      };
      frames.push(frame); return frame;
    }
  };
  let panelHidden = false;
  Object.defineProperty(nodes.panel, 'hidden', { get: () => panelHidden, set(value) {
    panelHidden = value;
    if (value && document.activeElement === nodes.panel) document.activeElement = null;
  } });
  const window = {
    FamilyPartnerGameEntry: require('../partner-game-entry.js'),
    location: { origin: 'https://family.test' },
    addEventListener(name, callback) { listeners[name] = callback; }
  };
  vm.runInNewContext(SOURCE, { window, document,
    setTimeout(callback) { timers.set(++timerId, callback); return timerId; }, clearTimeout(id) { timers.delete(id); }
  });
  const api = window.FamilyPartnerGame;
  api.setup({ active: () => active, capture: () => token, current: value => value === token,
    request(method, url, body, done) {
      const call = { method, url, body, done, aborts: 0, abort() { this.aborts++; } };
      calls.push(call);
      if (options.syncNetworkError) done(0, {});
      return call;
    }
  });
  function message(value, override = {}) {
    listeners.message({ origin: 'null', source: frames.at(-1)?.contentWindow, data: { channel: CHANNEL, ...value }, ...override });
  }
  function launch(id = 'demo-one') {
    api.afterRender();
    calls.at(-1).done(200, { game: { id, title: 'Test game', entry: '/games/' + id + '/index.html' } });
    return frames.at(-1);
  }
  function click(target) { listeners['document:click']({ target: { closest: () => target } }); }
  return { api, calls, frames, timers, host, nodes, document, listeners, message, launch, click,
    changeFamily() { token++; }, active(value) { active = value; } };
}

test('partner page opens only the operator entry, then waits for its first actual frame', () => {
  const f = fixture();
  assert.match(f.api.page(), /aria-label="伙伴游戏"/);
  assert.doesNotMatch(f.api.page(), /积分操作|data-action="farm-open"|选择游戏/);
  const frame = f.launch();
  assert.equal(frame.src, '/games/demo-one/index.html');
  assert.equal(frame.attributes.sandbox, 'allow-scripts');
  assert.equal(frame.attributes.referrerpolicy, 'no-referrer');
  assert.equal(f.api.diagnostics().state, 'loading');
  assert.equal(f.nodes.enter.disabled, true);
  if (frame.onload) frame.onload(); assert.equal(f.api.diagnostics().state, 'loading');
  f.message({ type: 'ready' });
  assert.equal(f.api.diagnostics().state, 'ready');
  assert.equal(f.nodes.panel.hidden, true);
  assert.equal(f.nodes.enter.disabled, false);
  assert.equal(f.nodes.enter.hidden, false);
  assert.equal(f.timers.size, 1, 'only the active-game catalog refresh remains scheduled');
  f.click(f.nodes.enter); assert.equal(frame.focused, true);
});

test('ordinary parent renders preserve the attached frame and do not repeat catalog requests', () => {
  const f = fixture(), frame = f.launch();
  f.message({ type: 'ready' });
  f.api.beforeRender(true); f.api.afterRender();
  assert.equal(f.frames.length, 1);
  assert.equal(f.calls.length, 1);
  assert.equal(f.host.children[0], frame);
  assert.equal(frame.messages.length, 0);
});

test('an empty selection displays a settled status and no game controls or frame', () => {
  const f = fixture();
  f.api.afterRender();
  assert.equal(f.calls[0].url, '/api/partner-game');
  f.calls[0].done(200, { game: null });
  assert.equal(f.host.attributes['data-game-state'], 'empty');
  assert.equal(f.host.attributes['aria-busy'], 'false');
  assert.equal(f.nodes.message.textContent, '暂时没有开放的游戏');
  assert.equal(f.nodes.panel.hidden, false);
  assert.equal(f.nodes.enter.hidden, true);
  assert.equal(f.nodes.retry.hidden, true);
  assert.equal(f.frames.length, 0);
  f.api.beforeRender(true); f.api.afterRender();
  assert.equal(f.calls.length, 1);
  f.api.dispose();
  assert.equal(f.timers.size, 0);
});

test('a missing selection field or failed catalog request gives a retry', () => {
  for (const [status, response] of [[200, {}], [200, null], [503, {}], [0, {}]]) {
    const f = fixture(); f.api.afterRender(); f.calls[0].done(status, response);
    assert.equal(f.host.attributes['data-game-state'], 'error');
    assert.equal(f.nodes.retry.hidden, false);
    assert.equal(f.frames.length, 0);
    f.click(f.nodes.retry); f.calls.at(-1).done(200, { game: null });
    assert.equal(f.host.attributes['data-game-state'], 'empty');
    assert.equal(f.nodes.retry.hidden, true);
  }
});

test('leaving the game releases WebGL, removes the frame and aborts pending work before another scene', () => {
  const f = fixture(), frame = f.launch();
  f.message({ type: 'ready' }); f.listeners.focus();
  const request = f.calls.at(-1);
  f.active(false); f.api.beforeRender(false);
  assert.deepEqual(frame.messages, [{ value: { channel: CHANNEL, type: 'release' }, origin: '*' }]);
  assert.equal(frame.parentNode, null);
  assert.equal(request.aborts, 1);
  assert.equal(f.timers.size, 0);
  request.done(200, { game: null });
  assert.equal(frame.messages.length, 1);
  assert.equal(f.api.diagnostics().active, false);
});

test('family switches ignore old catalog results and old game responses', () => {
  const f = fixture(); f.api.afterRender(); const catalog = f.calls[0];
  f.changeFamily(); catalog.done(200, { game: { id: 'demo-one', title: 'Old', entry: '/games/demo-one/index.html' } });
  assert.equal(f.frames.length, 0);
  f.api.dispose(); const previous = f.launch();
  f.message({ type: 'ready' }); f.listeners.focus(); const old = f.calls.at(-1);
  f.changeFamily(); f.api.dispose(); const current = f.launch();
  old.done(200, { game: null });
  f.message({ type: 'ready' }, { source: previous.contentWindow });
  assert.equal(f.api.diagnostics().state, 'loading');
  assert.deepEqual(previous.messages, [{ value: { channel: CHANNEL, type: 'release' }, origin: '*' }]);
  f.message({ type: 'ready' });
  assert.equal(f.api.diagnostics().state, 'ready');
  assert.equal(current.messages.length, 0);
});

test('loading failures have a keyboard reachable retry and retry mounts only one fresh frame', () => {
  const f = fixture(), previous = f.launch();
  previous.focus(); f.message({ type: 'error', message: 'private details' });
  assert.equal(f.api.diagnostics().state, 'error');
  assert.equal(f.document.activeElement, f.nodes.retry);
  assert.equal(f.nodes.title.textContent, '伙伴');
  assert.doesNotMatch(f.nodes.message.textContent, /private details/);
  assert.deepEqual(previous.messages, [{ value: { channel: CHANNEL, type: 'release' }, origin: '*' }]);
  f.click(f.nodes.retry); assert.equal(f.document.activeElement, f.nodes.panel);
  f.calls.at(-1).done(200, { game: { id: 'demo-one', title: 'First game', entry: '/games/demo-one/index.html' } });
  f.message({ type: 'ready' });
  assert.equal(f.document.activeElement, f.nodes.enter);
  assert.equal(f.host.children.length, 1);
  assert.equal(f.frames.length, 2);
});

test('live operator changes replace the scene, while unchanged selection preserves it and hidden pages stop polling', () => {
  const f = fixture(), initial = f.launch(); f.message({ type: 'ready' });
  [...f.timers.values()][0]();
  assert.equal(f.calls.at(-1).url, '/api/partner-game');
  f.calls.at(-1).done(200, { selectionRevision: 2, game: { id: 'demo-one', title: 'Same game', entry: '/games/demo-one/index.html' } });
  assert.equal(f.frames.length, 1); assert.equal(initial.messages.length, 0);
  assert.equal(initial.title, 'Same game'); assert.equal(f.nodes.title.textContent, 'Same game');
  f.listeners.focus();
  f.calls.at(-1).done(200, { selectionRevision: 3, game: { id: 'demo-two', title: 'Second game', entry: '/games/demo-two/index.html' } });
  assert.deepEqual(initial.messages, [{ value: { channel: CHANNEL, type: 'release' }, origin: '*' }]); assert.equal(f.frames.length, 2);
  assert.equal(f.frames[1].src, '/games/demo-two/index.html');
  if (f.frames[1].onload) f.frames[1].onload();
  assert.equal(f.api.diagnostics().state, 'loading');
  f.message({ type: 'ready' });
  const requests = f.calls.length;
  f.document.hidden = true; f.listeners['document:visibilitychange'](); f.listeners.focus();
  assert.equal(f.timers.size, 0); assert.equal(f.calls.length, requests);
  f.document.hidden = false; f.listeners['document:visibilitychange']();
  assert.equal(f.calls.length, requests + 1);
});

test('an open partner page releases a withdrawn game and picks up the next published game', () => {
  const f = fixture(), initial = f.launch(); f.message({ type: 'ready' });
  initial.focus(); f.listeners.focus(); f.calls.at(-1).done(200, { game: null });
  assert.deepEqual(initial.messages, [{ value: { channel: CHANNEL, type: 'release' }, origin: '*' }]);
  assert.equal(f.host.children.length, 0);
  assert.equal(f.nodes.title.textContent, '伙伴');
  assert.equal(f.document.activeElement, f.nodes.panel);
  f.message({ type: 'ready' }, { source: initial.contentWindow });
  assert.equal(f.api.diagnostics().state, 'empty');
  [...f.timers.values()][0]();
  f.calls.at(-1).done(200, { game: { id: 'next-game', title: 'New', entry: '/games/next-game/index.html' } });
  assert.equal(f.api.diagnostics().state, 'loading');
  assert.equal(f.host.children[0].src, '/games/next-game/index.html');
  f.message({ type: 'ready' });
  assert.equal(f.document.activeElement, f.nodes.enter);
});

test('disposing a sandboxed cross-origin frame notifies via postMessage without touching contentDocument', () => {
  const f = fixture(), frame = f.launch('demo-two');
  Object.defineProperty(frame, 'contentDocument', { get() { throw new Error('Blocked cross-origin access'); } });
  Object.defineProperty(frame.contentWindow, 'releasePartnerGame', { get() { throw new Error('Blocked cross-origin access'); } });
  f.api.dispose();
  assert.deepEqual(frame.messages, [{ value: { channel: CHANNEL, type: 'release' }, origin: '*' }]);
  assert.equal(frame.parentNode, null);
});

test('sandboxed startup observer notifies parent with wildcard origin and releases hooks/canvas on parent release message', () => {
  const html = gameHtml(Buffer.from('<!doctype html><canvas></canvas><script>play();</script>'), {
    id: 'demo-two', title: 'Demo Two', entry: '/games/demo-two/index.html', readyOnLoad: true
  }).toString('utf8');
  const scriptMatch = /^<!doctype html><script>([\s\S]*?)<\/script>/i.exec(html);
  assert.ok(scriptMatch, 'gameHtml injects startup observer script');
  const listeners = {}, sent = [];
  let hookCalls = 0, webgl2Losses = 0, webglLosses = 0;
  const parent = { postMessage(value, origin) { sent.push({ value: JSON.parse(JSON.stringify(value)), origin }); } };
  const canvases = [
    { getContext: type => type === 'webgl2' ? { getExtension: ext => ext === 'WEBGL_lose_context' ? { loseContext() { webgl2Losses++; } } : null } : null },
    { getContext: type => type === 'webgl' ? { getExtension: ext => ext === 'WEBGL_lose_context' ? { loseContext() { webglLosses++; } } : null } : null }
  ];
  const win = {
    parent,
    location: { origin: 'null' },
    releasePartnerGame() { hookCalls++; },
    addEventListener(name, cb) { (listeners[name] ||= []).push(cb); },
    removeEventListener(name, cb) { listeners[name] = (listeners[name] || []).filter(fn => fn !== cb); }
  };
  vm.runInNewContext(scriptMatch[1], {
    window: win,
    document: { querySelectorAll: selector => selector === 'canvas' ? canvases : [] },
    setTimeout(fn) { fn(); return 1; }
  });
  listeners.load[0]();
  assert.deepEqual(sent, [{ value: { channel: CHANNEL, type: 'ready' }, origin: '*' }]);
  listeners.message.forEach(fn => fn({ source: {}, data: { channel: CHANNEL, type: 'release' } }));
  listeners.message.forEach(fn => fn({ source: parent, data: { channel: 'other', type: 'release' } }));
  assert.equal(hookCalls, 0);
  assert.equal(webgl2Losses, 0);
  assert.equal(webglLosses, 0);
  listeners.message.forEach(fn => fn({ source: parent, data: { channel: CHANNEL, type: 'release' } }));
  assert.equal(hookCalls, 1);
  assert.equal(webgl2Losses, 1);
  assert.equal(webglLosses, 1);
});

test('a failed scene ignores a previously started catalog refresh until the user retries', () => {
  const f = fixture(); f.launch(); f.message({ type: 'ready' });
  f.listeners.focus(); const pending = f.calls.at(-1);
  f.message({ type: 'error' });
  assert.equal(pending.aborts, 1);
  assert.doesNotThrow(() => pending.done(200, { game: { id: 'demo-one', title: 'Late', entry: '/games/demo-one/index.html' } }));
  assert.equal(f.api.diagnostics().state, 'error'); assert.equal(f.host.children.length, 0);
});

test('unsafe entries and stalled loads keep a retry instead of arbitrary navigation', () => {
  const f = fixture(); f.api.afterRender();
  f.calls[0].done(200, { game: { id: 'demo-one', title: 'Unsafe', entry: 'https://other.test/game' } });
  assert.equal(f.frames.length, 0);
  assert.equal(f.api.diagnostics().state, 'error');
  f.click(f.nodes.retry);
  f.calls.at(-1).done(200, { game: { id: 'demo-one', title: 'First game', entry: '/games/demo-one/index.html' } });
  [...f.timers.values()][0]();
  assert.equal(f.api.diagnostics().state, 'error');
  assert.equal(f.host.children.length, 0);
});

test('a canonical server-returned game needs no duplicated client catalog and has only lifecycle messages', () => {
  const f = fixture(), frame = f.launch('new-game-2');
  assert.equal(frame.src, '/games/new-game-2/index.html');
  if (frame.onload) frame.onload();
  assert.equal(f.api.diagnostics().state, 'loading');
  f.message({ type: 'ready' }, { origin: 'https://family.test' });
  f.message({ type: 'ready' }, { origin: 'https://other.test' });
  f.message({ type: 'ready' }, { source: {} });
  f.message({ type: 'ready', channel: 'other' });
  assert.equal(f.api.diagnostics().state, 'loading');
  f.message({ type: 'ready' });
  assert.equal(f.api.diagnostics().state, 'ready');
  f.message({ type: 'read', requestId: 'future-read' });
  f.message({ type: 'action', requestId: 'future-action', body: { revision: 1, action: {} } });
  assert.equal(f.calls.length, 1);
  assert.equal(frame.messages.length, 0);
  f.message({ type: 'error' });
  assert.equal(f.api.diagnostics().state, 'error');
  assert.deepEqual(frame.messages, [{ value: { channel: CHANNEL, type: 'release' }, origin: '*' }]);
});

test('noncanonical game identifiers and mismatched paths cannot mount a frame', () => {
  const invalid = ['', '-bad', 'bad-', 'two--dashes', 'Uppercase', 'under_score', 'dot.id', '../demo-one',
    'nested/id', 'encoded%2fid', '汉字', 'x'.repeat(81)];
  for (const id of invalid) {
    const f = fixture(); f.launch(id);
    assert.equal(f.frames.length, 0, id);
    assert.equal(f.api.diagnostics().state, 'error', id);
  }
  for (const entry of ['https://other.test/game', '//other.test/game', '/games/demo-one/other.html',
    '/games/other-game/index.html', '/games/demo-one/index.html?game=other', '/games/demo-one/index.html#other',
    '/games/demo-one/../index.html', '/games/demo-one/%69ndex.html']) {
    const f = fixture(); f.api.afterRender();
    f.calls[0].done(200, { game: { id: 'demo-one', entry, title: 'Unsafe entry' } });
    assert.equal(f.frames.length, 0, entry);
    assert.equal(f.api.diagnostics().state, 'error', entry);
  }
});

test('server titles stay plain text and malformed live selections release the old frame', () => {
  const f = fixture(); f.api.afterRender();
  const title = '<img src=x onerror=alert(1)>';
  f.calls[0].done(200, { game: { id: 'new-game-2', entry: '/games/new-game-2/index.html', title } });
  assert.equal(f.nodes.title.textContent, title);
  const frame = f.frames[0]; f.message({ type: 'ready' }); f.listeners.focus();
  f.calls.at(-1).done(200, { game: { id: 'new-game-2', entry: 'https://other.test/game', title } });
  assert.equal(f.api.diagnostics().state, 'error');
  assert.deepEqual(frame.messages, [{ value: { channel: CHANNEL, type: 'release' }, origin: '*' }]);
  assert.equal(f.host.children.length, 0);
});

test('synchronous network failure settles and pagehide tears down without a late remount', () => {
  const f = fixture({ syncNetworkError: true }); f.api.afterRender();
  assert.equal(f.api.diagnostics().state, 'error');
  assert.equal(f.api.diagnostics().pending, 0);
  f.listeners.pagehide(); assert.equal(f.api.diagnostics().active, false);
  f.active(false); f.listeners.pageshow();
  assert.equal(f.calls.length, 1);
});
