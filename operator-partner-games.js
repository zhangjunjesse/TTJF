(function () {
  'use strict';
  var selection = null, credential = '', busy = false, epoch = 0;
  var entry = window.FamilyPartnerGameEntry, trial = null;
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
    if (trial) {
      clearTimeout(trial.timer);
      if (trial.publish) { setBusy(false); message('已取消保存。'); }
      trial = null;
    }
    document.getElementById('preview-frame').textContent = '';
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
    var generation = epoch, xhr = new XMLHttpRequest();
    xhr.open(method, '/api/operator/partner-games', true); xhr.timeout = 10000;
    xhr.setRequestHeader('Accept', 'application/json');
    if (body) { xhr.setRequestHeader('Content-Type', 'application/json'); xhr.setRequestHeader('X-CSRF-Token', credential); }
    function finish(code, result) { if (generation === epoch) done(code, result); }
    xhr.onload = function () {
      var result = {}; try { result = JSON.parse(xhr.responseText); } catch (_) {}
      finish(xhr.status, result);
    };
    xhr.onerror = xhr.ontimeout = function () { finish(0, {}); };
    xhr.send(body ? JSON.stringify(body) : null);
  }
  function adopt(result) {
    selection = result; credential = result.csrfToken;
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
  function failed(code, result) {
    if (code === 401 || code === 403) {
      selection = null; credential = ''; controls.hidden = true; closePreview(); showDraft();
      document.getElementById('operator-account').textContent = '';
      message(code === 401 ? '登录已过期，请返回首页登录运营账号。' : '这个账号没有可用的游戏运营权限。', 'error');
    } else message(result.error || (code === 0 ? '还没有连上服务，请检查网络后重试。' : '暂时无法保存，请重新读取后再试。'), 'error');
    document.getElementById('operator-retry').hidden = false;
  }
  function load() {
    epoch++; closePreview(); setBusy(true); document.getElementById('operator-retry').hidden = true;
    message('正在读取当前运营设置…');
    request('GET', null, function (code, result) {
      setBusy(false);
      if (code !== 200) { failed(code, result); return; }
      adopt(result); message(result.games.length ? '保存后，所选游戏会显示在所有家庭的「伙伴」页。' : '暂无可选择的游戏。');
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
    closePreview(); setBusy(true);
    request('GET', null, function (code, result) {
      setBusy(false);
      if (code !== 200) { failed(code, result); return; }
      message('游戏暂时打不开，请核对后重新预览。', 'error');
    });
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
  document.getElementById('close-preview').addEventListener('click', function () { closePreview(); previewButton.focus(); });
  document.getElementById('reload-settings').addEventListener('click', load);
  document.addEventListener('visibilitychange', function () { if (document.hidden) closePreview(); else load(); });
  window.addEventListener('pagehide', function () { epoch++; closePreview(); });
  window.addEventListener('pageshow', function (event) { if (event.persisted) load(); });
  load();
}());
