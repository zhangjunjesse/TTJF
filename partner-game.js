/* The host displays the game selected for the family and releases it on exit. */
(function (root) {
  'use strict';
  var CHANNEL = 'ttjf-partner-game-v1', adapter = null, host = null, frame = null, game = null;
  var epoch = 0, scope = null, catalogRequest = null, loadTimer = null, selectionTimer = null;
  var state = 'idle';

  function page() {
    return '<section class="partner-game-page" data-home-mode="companion" aria-label="伙伴游戏">' +
      '<div class="partner-game-heading"><h1 id="partner-game-title" class="sr-only" tabindex="-1">伙伴</h1>' +
      '<button type="button" class="partner-game-enter" data-partner-enter disabled hidden>进入游戏</button></div>' +
      '<div class="partner-game-stage" data-partner-game aria-busy="true">' +
      '<div class="partner-game-status" role="status" aria-live="polite" tabindex="-1"><p data-partner-message>正在打开游戏…</p>' +
      '<button type="button" class="btn outline" data-partner-retry hidden>重新打开</button></div></div>' +
      '<p id="partner-game-keyboard" hidden>可用 Tab 键进入和离开游戏中的按钮。</p></section>';
  }
  function current(generation) {
    return generation === epoch && host && adapter && adapter.active() && adapter.current(scope);
  }
  function setStatus(next, message) {
    state = next;
    if (!host) return;
    host.setAttribute('data-game-state', next);
    host.setAttribute('aria-busy', next === 'loading' ? 'true' : 'false');
    var panel = host.querySelector('.partner-game-status');
    var restoreEntry = next === 'ready' && document.activeElement === panel;
    panel.hidden = next === 'ready';
    host.querySelector('[data-partner-message]').textContent = message || '';
    host.querySelector('[data-partner-retry]').hidden = next !== 'error';
    var enter = document.querySelector('[data-partner-enter]');
    if (enter) {
      enter.hidden = next !== 'ready';
      enter.disabled = next !== 'ready';
      if (restoreEntry) enter.focus();
    }
  }
  function removeFrame() {
    clearTimeout(loadTimer); loadTimer = null;
    clearTimeout(selectionTimer); selectionTimer = null;
    if (!frame) return;
    var previous = frame; frame = null;
    // Removing the browsing context also releases its canvas, timers and inputs.
    previous.onload = previous.onerror = null;
    try {
      if (typeof previous.contentWindow.releasePartnerGame === 'function') previous.contentWindow.releasePartnerGame();
      else previous.contentDocument.querySelectorAll('canvas').forEach(function (canvas) {
        var context = canvas.getContext('webgl2') || canvas.getContext('webgl');
        var extension = context && context.getExtension('WEBGL_lose_context');
        if (extension) extension.loseContext();
      });
    } catch (error) {}
    if (previous.parentNode) previous.parentNode.removeChild(previous);
  }
  function gameHasFocus() {
    return frame && (document.activeElement === frame || document.activeElement === document.querySelector('[data-partner-enter]'));
  }
  function fail(message) {
    var hadFocus = gameHasFocus();
    epoch++;
    if (catalogRequest) catalogRequest.abort(); catalogRequest = null;
    removeFrame(); game = null;
    document.getElementById('partner-game-title').textContent = '伙伴';
    setStatus('error', message || '游戏暂时打不开，请重新试试。');
    if (hadFocus) host.querySelector('[data-partner-retry]').focus();
  }
  function showSelection(value) {
    if (value !== null && !validGame(value)) {
      fail('这次的游戏还没有准备好，请稍后重试。'); return;
    }
    var title = document.getElementById('partner-game-title');
    if (frame && value && game.id === value.id) {
      if (game.title !== value.title) {
        frame.title = value.title;
        title.textContent = value.title;
        game = value;
      }
      scheduleSelection(); return;
    }
    if (value === null && state === 'empty') { scheduleSelection(); return; }
    var moveFocus = gameHasFocus();
    if (frame) { epoch++; removeFrame(); }
    game = value;
    title.textContent = game ? game.title : '伙伴';
    if (game) setStatus('loading', '正在打开游戏…');
    else setStatus('empty', '暂时没有开放的游戏');
    if (moveFocus) host.querySelector('.partner-game-status').focus();
    if (!game) { scheduleSelection(); return; }
    var generation = epoch;
    frame = document.createElement('iframe');
    frame.className = 'partner-game-frame';
    frame.title = game.title;
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    frame.setAttribute('referrerpolicy', 'same-origin');
    frame.setAttribute('aria-describedby', 'partner-game-keyboard');
    frame.onerror = function () { if (current(generation)) fail(); };
    frame.src = game.entry;
    armLoadTimeout(generation);
    host.appendChild(frame);
  }
  function validGame(value) {
    return value && typeof value.id === 'string' && value.id.length <= 80 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.id) &&
      value.entry === '/games/' + value.id + '/index.html' && typeof value.title === 'string';
  }
  function armLoadTimeout(generation) {
    clearTimeout(loadTimer);
    loadTimer = setTimeout(function () { if (current(generation) && state === 'loading') fail('游戏打开得有点慢，请重新试试。'); }, 20000);
  }
  function markReady() {
    clearTimeout(loadTimer); loadTimer = null; setStatus('ready'); scheduleSelection();
  }
  function scheduleSelection() {
    clearTimeout(selectionTimer); selectionTimer = null;
    if (!document.hidden && (state === 'ready' || state === 'empty')) selectionTimer = setTimeout(refreshSelection, 15000);
  }
  function refreshSelection() {
    clearTimeout(selectionTimer); selectionTimer = null;
    if ((state !== 'ready' && state !== 'empty') || document.hidden || catalogRequest || !current(epoch)) return;
    readSelection();
  }
  function readSelection() {
    var generation = epoch, completed = false;
    var result = adapter.request('GET', '/api/partner-game', null, function (status, body) {
      completed = true;
      if (!current(generation)) return;
      catalogRequest = null;
      if (status === 200) showSelection(body ? body.game : undefined);
      else if (state === 'loading') fail(status === 0 ? '还没连上游戏，请检查网络后重试。' : '这次的游戏暂时打不开，请稍后重试。');
      else scheduleSelection();
    });
    catalogRequest = completed ? null : result;
  }
  function start() {
    if (!host || !adapter.active()) return;
    epoch++;
    if (catalogRequest) catalogRequest.abort(); catalogRequest = null;
    removeFrame(); game = null; scope = adapter.capture();
    setStatus('loading', '正在打开游戏…');
    readSelection();
  }
  function receive(event) {
    if (!frame || !game || event.source !== frame.contentWindow || event.origin !== root.location.origin || !current(epoch)) return;
    var value = event.data;
    if (!value || value.channel !== CHANNEL) return;
    if (value.type === 'ready') { markReady(); return; }
    if (value.type === 'error') fail('游戏画面暂时打不开，请重新试试。');
  }
  function dispose() {
    epoch++;
    if (catalogRequest) catalogRequest.abort(); catalogRequest = null;
    removeFrame(); game = null; host = null; scope = null; state = 'idle';
  }
  function afterRender() {
    if (!adapter || !adapter.active()) { dispose(); return; }
    if (document.hidden) return;
    var target = document.querySelector('[data-partner-game]');
    if (!target) { dispose(); return; }
    if (target === host && adapter.current(scope)) return;
    dispose(); host = target; start();
  }
  document.addEventListener('click', function (event) {
    if (!host || !adapter || !adapter.active()) return;
    var target = event.target.closest && event.target.closest('[data-partner-retry], [data-partner-enter]');
    if (!target) return;
    if (target.hasAttribute('data-partner-retry')) {
      start();
      host.querySelector('.partner-game-status').focus();
    }
    else if (frame && state === 'ready') { frame.focus(); frame.contentWindow.focus(); }
  });
  root.addEventListener('message', receive);
  root.addEventListener('focus', refreshSelection);
  document.addEventListener('visibilitychange', function () {
    clearTimeout(selectionTimer); selectionTimer = null;
    if (document.hidden) { clearTimeout(loadTimer); loadTimer = null; return; }
    afterRender();
    if (state === 'loading') armLoadTimeout(epoch);
    else refreshSelection();
  });
  root.addEventListener('pagehide', dispose);
  root.addEventListener('pageshow', afterRender);
  root.FamilyPartnerGame = {
    setup: function (value) { adapter = value; }, page: page,
    beforeRender: function (active) { if (!active) dispose(); },
    afterRender: afterRender, dispose: dispose,
    diagnostics: function () { return { state: state, gameId: game && game.id, active: !!frame, pending: catalogRequest ? 1 : 0 }; }
  };
}(window));
