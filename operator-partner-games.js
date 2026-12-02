(function () {
  'use strict';
  var selection = null, busy = false, pendingRequest = null;
  var entry = window.FamilyPartnerGameEntry, trial = null;
  var signalKey = 'ttjf-saas-auth-change-v1', lastSignal = '', logoutId = '', logoutNote = '', settledLogouts = [];
  var returningFromTrial = false;
  var controls = document.getElementById('operator-controls');
  var status = document.getElementById('operator-status');
  var preview = document.getElementById('game-preview');
  var previewButton = document.getElementById('preview-game');
  var saveButton = document.getElementById('save-game');
  var options = document.getElementById('game-options');
  var form = document.getElementById('game-form');
  function message(text, tone) { status.textContent = text; status.setAttribute('data-tone', tone || ''); }
  function setBusy(value) {
    busy = value;
    showDraft();
  }
  function closePreview() {
    returningFromTrial = false;
    if (trial) {
      clearTimeout(trial.timer);
      if (trial.publish) { setBusy(false); message('已取消保存。'); }
      trial = null;
    }
    document.getElementById('preview-frame').textContent = '';
    document.getElementById('preview-title').textContent = '游戏预览';
    preview.hidden = true; previewButton.setAttribute('aria-expanded', 'false');
  }
  function pendingGame() {
    var radio = document.querySelector('input[name="game"]:checked');
    if (!selection || !radio) return null;
    for (var index = 0; index < selection.games.length; index++) {
      if (selection.games[index].id === radio.value) return selection.games[index];
    }
    return null;
  }
  function showDraft() {
    var draft = pendingGame();
    options.disabled = busy || !selection || selection.games.length === 0;
    previewButton.textContent = draft ? '预览「' + draft.title + '」' : '预览所选游戏';
    previewButton.disabled = busy || !draft;
    saveButton.disabled = busy || !draft;
  }
  function request(method, body, done) {
    var xhr = new XMLHttpRequest();
    pendingRequest = xhr;
    xhr.open(method, '/api/operator/partner-games', true); xhr.timeout = 10000;
    xhr.setRequestHeader('Accept', 'application/json');
    if (body) { xhr.setRequestHeader('Content-Type', 'application/json'); xhr.setRequestHeader('X-CSRF-Token', selection.csrfToken); }
    function finish(code, result) {
      if (pendingRequest !== xhr) return;
      pendingRequest = null; done(code, result);
    }
    xhr.onload = function () {
      var result = {}; try { result = JSON.parse(xhr.responseText); } catch (_) {}
      finish(xhr.status, result);
    };
    xhr.onerror = xhr.ontimeout = function () { finish(0, {}); };
    xhr.send(body ? JSON.stringify(body) : null);
  }
  function adopt(result) {
    selection = result;
    controls.hidden = false;
    document.getElementById('operator-account').textContent = '运营账号：' + result.operatorEmail;
    document.getElementById('current-game').textContent = result.game ? result.game.title : '暂无';
    form.hidden = result.games.length === 0;
    var list = document.getElementById('game-list'); list.textContent = '';
    result.games.forEach(function (game) {
      var label = document.createElement('label'); label.className = 'game-option';
      var radio = document.createElement('input'); radio.type = 'radio'; radio.name = 'game'; radio.value = game.id; radio.checked = !!result.game && game.id === result.game.id;
      var title = document.createElement('strong'); title.textContent = game.title;
      label.appendChild(radio); label.appendChild(title); list.appendChild(label);
    });
    showDraft();
  }
  function clearAccount() {
    // A response already received can still deliver its callback after abort.
    var xhr = pendingRequest; pendingRequest = null;
    if (xhr) xhr.abort();
    selection = null; controls.hidden = true; form.hidden = true;
    closePreview();
    document.getElementById('operator-account').textContent = '';
    document.getElementById('current-game').textContent = '';
    document.getElementById('game-list').textContent = '';
    document.getElementById('operator-retry').hidden = true;
    setBusy(false); message(logoutNote || '正在核对运营权限…');
  }
  function failed(code, result) {
    if (code === 401 || code === 403) {
      clearAccount();
      message(code === 401 ? '登录已过期，请返回首页登录运营账号。' : '这个账号没有可用的游戏运营权限。', 'error');
    } else message(result.error || (code === 0 ? '还没有连上服务，请检查网络后重试。' : '暂时无法保存，请重新读取后再试。'), 'error');
    document.getElementById('operator-retry').hidden = false;
  }
  function load(previewError) {
    clearAccount();
    if (logoutId || document.hidden) return;
    setBusy(true);
    message('正在读取当前运营设置…');
    request('GET', null, function (code, result) {
      setBusy(false);
      if (code !== 200) { failed(code, result); return; }
      adopt(result);
      if (previewError) message('游戏暂时打不开，请核对后重新预览。', 'error');
      else message(result.games.length ? '保存后，所选游戏会显示在所有家庭的「伙伴」页。' : '暂无可选择的游戏。');
    });
  }
  function publish(selected) {
    closePreview();
    setBusy(true); message('正在保存…');
    request('POST', { revision: selection.revision, gameId: selected.id }, function (code, result) {
      setBusy(false);
      if (code === 409 && result.code === 'PARTNER_SELECTION_CHANGED') {
        closePreview(); adopt(result); message('运营设置刚被更新，已为你读取最新设置。请核对后再保存。', 'error'); return;
      }
      if (code !== 200) { failed(code, result); return; }
      adopt(result); message(result.game ? '已开放「' + result.game.title + '」。' : '暂无可选择的游戏。', 'success');
    });
  }
  function previewFailed() {
    load(true);
  }
  function openPreview(draft, focus) {
    var frame = document.createElement('iframe');
    trial = { frame: frame, game: draft, ready: false, publish: false, timer: setTimeout(previewFailed, entry.timeoutMs) };
    frame.onerror = function () { if (trial && trial.frame === frame) previewFailed(); };
    frame.title = draft.title + ' · 运营试玩'; frame.setAttribute('sandbox', 'allow-scripts'); frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.src = '/operator/partner-games/preview?gameId=' + encodeURIComponent(draft.id); document.getElementById('preview-frame').appendChild(frame);
    document.getElementById('preview-title').textContent = draft.title + (selection.game && draft.id === selection.game.id ? ' · 预览' : ' · 尚未开放');
    preview.hidden = false; previewButton.setAttribute('aria-expanded', 'true');
    if (focus) {
      preview.scrollIntoView({ block: 'start' });
      document.getElementById('preview-title').focus({ preventScroll: true });
    }
  }
  window.addEventListener('message', function (event) {
    if (!trial || event.source !== trial.frame.contentWindow || event.origin !== 'null') return;
    var value = event.data;
    if (!value || value.channel !== entry.channel) return;
    if (value.type === 'error') { previewFailed(); return; }
    if (value.type !== 'ready' || trial.ready) return;
    clearTimeout(trial.timer); trial.ready = true;
    if (trial.publish) { trial.publish = false; publish(trial.game); }
    else message('游戏已打开，可以试玩。');
  });
  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var draft = pendingGame(); if (busy || !draft) return;
    if (trial && trial.game.id !== draft.id) closePreview();
    if (trial && trial.ready) { publish(draft); return; }
    if (!trial) openPreview(draft, false);
    trial.publish = true; setBusy(true); message('正在确认游戏可以打开…');
  });
  previewButton.addEventListener('click', function () {
    if (busy || !selection) return;
    if (!preview.hidden) { closePreview(); return; }
    var draft = pendingGame(); if (draft) openPreview(draft, true);
  });
  options.addEventListener('change', function () {
    closePreview(); showDraft();
    var draft = pendingGame();
    if (draft) message('已选择「' + draft.title + '」。可以先预览，点保存后才会向孩子开放。');
  });
  function rememberLogout(id) {
    settledLogouts.push(id);
    if (settledLogouts.length > 32) settledLogouts.shift();
  }
  function accountChanged(value) {
    if (typeof value !== 'string' || !value || value === lastSignal) return;
    lastSignal = value;
    var change = /^logout-(start|failed|settled):(.+)$/.exec(value);
    if (change) {
      var kind = change[1], id = change[2];
      if (settledLogouts.indexOf(id) >= 0) return;
      // The family app keeps the same winning ID when two tabs log out together.
      if (kind === 'start' && logoutId) {
        if (id === logoutId) return;
        if (id < logoutId) { rememberLogout(id); return; }
        rememberLogout(logoutId);
      } else if (logoutId && id !== logoutId) return;
      if (kind !== 'settled') {
        logoutId = id;
        logoutNote = kind === 'failed' ? '退出结果待确认，请返回首页重试退出。' : '正在退出登录…';
        clearAccount(); return;
      }
      rememberLogout(id); logoutId = ''; logoutNote = '';
    } else if (logoutId) return;
    load();
  }
  document.getElementById('close-preview').addEventListener('click', function () { closePreview(); previewButton.focus(); });
  document.getElementById('reload-settings').addEventListener('click', function () { load(); });
  document.addEventListener('visibilitychange', function () { if (document.hidden) clearAccount(); else load(); });
  window.addEventListener('pagehide', clearAccount);
  window.addEventListener('pageshow', function (event) { if (event.persisted) load(); });
  window.addEventListener('blur', function () {
    // Entering the sandboxed game blurs this window while its document still has focus.
    returningFromTrial = !!(trial && document.hasFocus() && document.activeElement === trial.frame);
  });
  window.addEventListener('focus', function () {
    if (returningFromTrial) { returningFromTrial = false; return; }
    if (!document.hidden) load();
  });
  window.addEventListener('storage', function (event) { if (event.key === signalKey) accountChanged(event.newValue); });
  var channel;
  try {
    channel = new window.BroadcastChannel(signalKey);
    channel.onmessage = function (event) { accountChanged(event.data); };
  } catch (_) {}
  var storedSignal;
  try { storedSignal = window.localStorage.getItem(signalKey); } catch (_) {}
  if (storedSignal) accountChanged(storedSignal); else load();
}());
