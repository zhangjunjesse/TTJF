/* The island owns the account and transport. The sandbox only sees the game save. */
(function (root) {
  'use strict';
  const channel = 'ttjf-grove-v1';
  const heartbeatMs = 5000;
  const loadTimeoutMs = 25000;
  const timeEnded = '这段游戏时间结束了';
  let activePlayer = null;

  function timeText(ms) {
    const seconds = Math.ceil(Math.max(0, ms) / 1000);
    return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
  }

  function temporary(error) {
    return !!error && (error.status === 0 || error.status === 408 || error.status === 429 ||
      error.status >= 500 || (error.status == null && !error.code));
  }

  function readTiming(reply) {
    if (!reply || !Number.isFinite(reply.remainingMs) || reply.remainingMs < 0 ||
        !Number.isFinite(reply.leaseMs) || reply.leaseMs < 0) {
      throw Object.assign(new Error('暂时读不到剩余时间，请重新进入。'), { code: 'INVALID_REPLY' });
    }
  }

  function readRevision(reply, minimum = 0) {
    if (!reply || !Number.isSafeInteger(reply.saveRevision) || reply.saveRevision < minimum) {
      throw Object.assign(new Error('暂时无法确认存档版本，请重新进入。'), { code: 'INVALID_REPLY' });
    }
    return reply.saveRevision;
  }

  function open(options) {
    if (activePlayer) return;
    const { send, leave, onClose } = options;
    const dialog = document.createElement('dialog');
    dialog.className = 'grove-player';
    dialog.setAttribute('aria-label', '桃溪物语');
    dialog.innerHTML =
      '<header class="grove-player-bar">' +
        '<button type="button" class="grove-player-back" data-grove-exit>返回小岛</button>' +
        '<span class="grove-player-timer" role="timer" aria-live="off">剩余 <strong data-grove-time>--:--</strong></span>' +
        '<span class="grove-player-save" data-grove-save>正在读档</span>' +
      '</header>' +
      '<div class="grove-player-stage">' +
        '<div class="grove-player-notice" role="status" aria-live="polite"></div>' +
        '<div class="grove-player-cover">' +
          '<div class="grove-player-card"><div role="status" aria-live="polite" aria-atomic="true">' +
            '<h2 data-grove-heading></h2><p data-grove-detail hidden></p></div>' +
            '<button type="button" class="grove-player-action" data-grove-action hidden></button>' +
          '</div>' +
        '</div>' +
      '</div>';
    const find = selector => dialog.querySelector(selector);
    const exitButton = find('[data-grove-exit]');
    const time = find('[data-grove-time]');
    const saveStatus = find('[data-grove-save]');
    const cover = find('.grove-player-cover');
    const heading = find('[data-grove-heading]');
    const detail = find('[data-grove-detail]');
    const actionButton = find('[data-grove-action]');
    const notice = find('.grove-player-notice');
    const controller = { dispose, suspend };
    activePlayer = controller;
    const current = () => activePlayer === controller;
    let phase, frame, playId, startRequest, startSent = false, released = false;
    let initialized = false, ready = false, pulseRequest = null, hadPulse = false;
    let networkDown = root.navigator.onLine === false;
    let playUntil = 0, leaseUntil = 0, warnedThree = false, warnedOne = false;
    let revision = 0, latest = null, hasCloudSave = false, saveWork = null, saveError = null;
    const saves = [];
    let acceptingSaves = true, ending = null, finishNote = '', flushReply = null;
    let loadTimer, pulseTimer, clockTimer, noticeTimer, exitTimer;

    function setPhase(next) {
      phase = next;
      dialog.dataset.groveState = next;
    }

    function panel(title, message, label, action) {
      cover.hidden = !title;
      heading.textContent = title || '';
      detail.textContent = message || '';
      detail.hidden = !message;
      actionButton.textContent = label || '';
      actionButton.hidden = !action;
      actionButton.onclick = action || null;
      if (frame) {
        if (title && document.activeElement === frame) exitButton.focus();
        frame.inert = !!title;
        frame.tabIndex = title ? -1 : 0;
      }
    }

    function post(type, fields) {
      if (current() && frame && frame.contentWindow) {
        // An iframe without allow-same-origin has an opaque target origin.
        frame.contentWindow.postMessage(Object.assign({ channel, type }, fields), '*');
      }
    }

    function updateSave() {
      let text = initialized ? (hasCloudSave ? '已保存' : '自动保存') : '正在读档';
      if (saves.length) text = networkDown || phase === 'paused' ? '等待保存' : '保存中';
      if (saveError) text = '保存待确认';
      if (text !== saveStatus.textContent) saveStatus.textContent = text;
      saveStatus.dataset.pending = String(!!saveError || saves.length > 0);
    }

    function clearTimers() {
      clearTimeout(loadTimer);
      clearTimeout(pulseTimer);
      clearTimeout(clockTimer);
      clearTimeout(noticeTimer);
      clearTimeout(exitTimer);
    }

    function showTime(ms) {
      const value = timeText(ms);
      if (time.textContent !== value) time.textContent = value;
    }

    function remind(text) {
      clearTimeout(noticeTimer);
      notice.textContent = text;
      noticeTimer = setTimeout(() => { notice.textContent = ''; }, 4500);
    }

    function tick() {
      clearTimeout(clockTimer);
      if (!current() || phase !== 'playing') return;
      const now = performance.now();
      const remaining = playUntil - now;
      showTime(remaining);
      if (remaining <= 0) { finish(timeEnded); return; }
      if (leaseUntil <= now) { pauseConnection(); return; }
      if (remaining <= 60000 && !warnedOne) {
        warnedOne = true;
        warnedThree = true;
        remind('还剩不到 1 分钟，可以收好手里的东西了。');
      } else if (remaining <= 180000 && !warnedThree) {
        warnedThree = true;
        remind('还剩不到 3 分钟，可以慢慢收尾了。');
      }
      clockTimer = setTimeout(tick, Math.ceil(Math.min(remaining % 1000 || 1000, leaseUntil - now)));
    }

    function pauseConnection() {
      if (!current() || ending || !ready) return;
      if (phase === 'playing') showTime(playUntil - performance.now());
      clearTimeout(clockTimer);
      clearTimeout(pulseTimer);
      post('pause');
      setPhase('paused');
      notice.textContent = '';
      updateSave();
      panel('游戏已暂停', networkDown ? '连上网络后就能继续。' : '正在重新确认本次游戏时间。', '重新连接', pulse);
      if (!networkDown) pulseTimer = setTimeout(pulse, heartbeatMs);
    }

    async function pulse() {
      if (!current() || ending || !ready || pulseRequest) return;
      if (networkDown) { pauseConnection(); return; }
      clearTimeout(pulseTimer);
      const sentAt = performance.now();
      try {
        pulseRequest = send({ op: 'pulse', playId });
        const reply = await pulseRequest;
        if (!current()) return;
        readTiming(reply);
        hadPulse = true;
        if (ending) return;
        // Anchor both deadlines to the request. A delayed response cannot grant extra play.
        playUntil = sentAt + reply.remainingMs;
        leaseUntil = sentAt + reply.leaseMs;
        if (reply.blockedReason || playUntil <= performance.now()) {
          showTime(0);
          finish(reply.blockedReason || timeEnded);
          return;
        }
        if (leaseUntil <= performance.now() || networkDown) { pauseConnection(); return; }
        if (saveError && temporary(saveError)) saveError = null;
        if (phase !== 'playing') {
          await writeSaves();
          if (!current() || ending || saveError) return;
          if (networkDown || leaseUntil <= performance.now()) { pauseConnection(); return; }
          if (playUntil <= performance.now()) { showTime(0); finish(timeEnded); return; }
          setPhase('playing');
          panel();
          post('resume');
        }
        tick();
        if (phase === 'playing') {
          const now = performance.now();
          // At the end of a window the lease ends with the allowance. No renewal is needed then.
          const next = leaseUntil >= playUntil ? heartbeatMs : Math.min(heartbeatMs, (leaseUntil - now) / 2);
          if (now + next < playUntil) pulseTimer = setTimeout(pulse, Math.max(1, next));
        }
      } catch (error) {
        if (!current() || ending) return;
        if (temporary(error)) pauseConnection();
        else {
          // An expired pulse can still have a brief final-save grace period.
          finish(error.message || '这次游戏已结束', { retry: true, discard: error.code !== 'PLAY_EXPIRED' });
        }
      } finally {
        pulseRequest = null;
      }
    }

    function writeSaves() {
      if (saveWork || !saves.length || saveError || !current()) return saveWork;
      // Only a save acknowledgement advances revision. A concurrent pulse may echo an older one.
      saveWork = (async () => {
        while (current() && saves.length && !(ending && ending.discard)) {
          try {
            const reply = await send({ op: 'save', playId, saveRevision: revision, ...saves[0] });
            if (!current()) return;
            revision = readRevision(reply, revision);
            saves.shift();
            hasCloudSave = true;
            updateSave();
            if (!ending && (reply.blockedReason || reply.remainingMs === 0)) {
              showTime(0);
              finish(reply.blockedReason || timeEnded);
            }
          } catch (error) {
            if (!current()) return;
            saveError = error;
            updateSave();
            if (!ending) {
              if (temporary(error)) pauseConnection();
              else finish(error.message || '这次的进度未能保存', { retry: true, discard: true });
            }
            return;
          }
        }
      })().finally(() => { saveWork = null; });
      return saveWork;
    }

    function flush() {
      return new Promise(resolve => {
        const timeout = setTimeout(() => flushReply(false), 1000);
        flushReply = ok => {
          clearTimeout(timeout);
          flushReply = null;
          resolve(ok);
        };
        post('flush');
      });
    }

    async function start() {
      setPhase('starting');
      clearTimeout(loadTimer);
      startSent = true;
      const sentAt = performance.now();
      let acquired = false;
      try {
        startRequest = send({ op: 'start', playId });
        const reply = await startRequest;
        acquired = true;
        if (!current() || ending) return;
        readTiming(reply);
        revision = readRevision(reply);
        showTime(reply.remainingMs);
        if (reply.blockedReason || !reply.remainingMs) { finish(reply.blockedReason || timeEnded); return; }
        const leaseLeft = sentAt + reply.leaseMs - performance.now();
        if (leaseLeft <= 0) { finish('连接已到期，请重新进入。', { retry: true }); return; }
        initialized = true;
        hasCloudSave = reply.state != null;
        setPhase('loading');
        updateSave();
        loadTimer = setTimeout(() => finish('游戏画面暂时打不开', { retry: true }), Math.min(loadTimeoutMs, leaseLeft));
        post('pause');
        post('init', { state: reply.state });
      } catch (error) {
        if (!current()) return;
        if (!acquired && !temporary(error)) released = true;
        if (!ending) finish(temporary(error) ? '还没连上游戏，请检查网络。' : error.message, { retry: true });
      }
    }

    function receive(event) {
      if (!current() || !frame || event.source !== frame.contentWindow || event.origin !== 'null') return;
      const data = event.data;
      if (!data || data.channel !== channel) return;
      if (data.type === 'boot') {
        if (phase === 'waiting') start();
        return;
      }
      if (data.type === 'ready' && phase === 'loading') {
        clearTimeout(loadTimer);
        ready = true;
        setPhase('connecting');
        post('pause');
        pulse();
      } else if (data.type === 'save' && initialized && acceptingSaves) {
        const valid = data.state && typeof data.state === 'object' && !Array.isArray(data.state);
        if (valid) {
          latest = data.state;
          saves.push({ state: latest, saveId: root.crypto.randomUUID() });
          updateSave();
          if (hadPulse && !networkDown) writeSaves();
        }
        if (data.flushed === true && flushReply) flushReply(!!valid);
        if (!valid && !ending) finish('这次的进度未能保存', { retry: true, discard: true });
      } else if (data.type === 'error' && !ending) {
        finish(typeof data.message === 'string' && data.message.trim() || '游戏画面暂时打不开', { retry: true });
      }
    }

    function leaveNow() {
      if (!current() || !startSent || released || typeof leave !== 'function') return;
      released = true;
      const state = ending && ending.discard ? null : latest;
      const pending = saves.length ? { saveId: saves[0].saveId } : {};
      try { Promise.resolve(leave({ op: 'leave', playId, saveRevision: revision, state, ...pending })).catch(() => {}); }
      catch (_) { /* A detached page can only release its lease on a best-effort basis. */ }
    }

    function forceExit() {
      leaveNow();
      close('已返回小岛，最后一步是否保存还未确认。');
    }

    function restart() {
      if (!current()) return;
      dispose();
      open(options);
    }

    async function finish(title, settings) {
      if (!current() || ending) return;
      ending = Object.assign({ title, close: false, retry: false, discard: false }, settings);
      const needsFlush = ready && !ending.discard && !ending.frameGone;
      acceptingSaves = needsFlush;
      setPhase('finishing');
      clearTimers();
      notice.textContent = '';
      post('pause');
      panel(title || '正在保存进度', title && needsFlush ? '正在保存最后一步…' : '');
      exitTimer = setTimeout(() => {
        if (current() && phase === 'finishing') {
          panel(title || '正在保存进度', '还在等待确认，也可以先返回小岛。', '先返回小岛', forceExit);
        }
      }, 2200);
      const flushed = !needsFlush || await flush();
      if (!current()) return;
      acceptingSaves = false;
      if (saveError && temporary(saveError)) saveError = null;
      await finishSaves(flushed);
    }

    async function finishSaves(flushed) {
      if (!current()) return;
      if (!hadPulse && pulseRequest) {
        try { await pulseRequest; } catch (_) {}
      }
      if (!current()) return;
      if (hadPulse && !ending.discard) await writeSaves();
      if (!current()) return;
      if (!ending.discard && temporary(saveError)) {
        clearTimeout(exitTimer);
        setPhase('unsaved');
        panel('最后一步还没保存', '可以重试保存，也可以返回小岛，下次从上次的存档继续。', '重试保存', () => {
          if (phase !== 'unsaved') return;
          saveError = null;
          setPhase('finishing');
          panel('正在重试保存', '', '先返回小岛', forceExit);
          finishSaves(flushed);
        });
        return;
      }
      const saveUnconfirmed = !flushed || saves.length > 0 || !!saveError;
      if (saveUnconfirmed) finishNote = '最后一步是否保存还未确认。';
      if (saveError && !temporary(saveError)) ending.discard = true;
      // An exit can arrive while the preload is still acquiring the lease.
      try { await startRequest; } catch (_) {}
      if (!current()) return;
      if (startSent && !released) {
        try {
          const reply = await send({ op: 'stop', playId });
          if (!current()) return;
          released = true;
          if (ending.title === timeEnded && reply && reply.blockedReason) ending.title = reply.blockedReason;
        } catch (error) {
          if (!current()) return;
          if (error.code === 'PLAY_EXPIRED') released = true;
          else {
            leaveNow();
            if (!finishNote) finishNote = '已暂停游戏，剩余时间将在下次进入时更新。';
          }
        }
      }
      clearTimeout(exitTimer);
      if (frame) { frame.remove(); frame = null; }
      if (ending.close) { close(finishNote); return; }
      setPhase('finished');
      if (saveUnconfirmed) saveStatus.textContent = '保存待确认';
      else if (!initialized) saveStatus.textContent = '未进入';
      panel(ending.title || '游戏已结束', finishNote, ending.retry ? '重新进入' : '', ending.retry ? restart : null);
    }

    function requestExit() {
      if (!ending) finish('', { close: true });
      else if (phase === 'finished') close(finishNote);
      else if (phase === 'unsaved') forceExit();
      else ending.close = true;
    }

    function suspend() {
      if (!current()) return;
      post('pause');
      leaveNow();
      dispose();
    }

    function dispose() {
      if (!current()) return;
      activePlayer = null;
      clearTimers();
      if (flushReply) flushReply(false);
      root.removeEventListener('message', receive);
      root.removeEventListener('offline', offline);
      root.removeEventListener('online', online);
      if (frame) { frame.remove(); frame = null; }
      latest = null;
      saves.length = 0;
      if (dialog.open) dialog.close();
      dialog.remove();
    }

    function close(message) {
      if (!current()) return;
      dispose();
      if (typeof onClose === 'function') onClose(message || '');
    }

    function offline() { networkDown = true; pauseConnection(); }
    function online() { networkDown = false; if (phase === 'paused') pulse(); }
    root.addEventListener('message', receive);
    root.addEventListener('offline', offline);
    root.addEventListener('online', online);
    exitButton.onclick = requestExit;
    dialog.oncancel = event => { event.preventDefault(); requestExit(); };
    dialog.onclose = () => {
      if (!current()) return;
      post('pause');
      leaveNow();
      close('游戏已暂停，可以从小岛重新进入。');
    };
    dialog.onkeydown = event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); requestExit(); }
    };
    document.body.appendChild(dialog);
    dialog.showModal();
    exitButton.focus();
    if (!root.crypto || typeof root.crypto.randomUUID !== 'function') {
      finish('请在安全连接下打开游戏');
      return;
    }
    playId = root.crypto.randomUUID();
    setPhase('waiting');
    frame = document.createElement('iframe');
    frame.className = 'grove-player-frame';
    frame.title = '桃溪物语游戏画面';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    let loadedDocument = false;
    frame.onload = () => {
      if (loadedDocument) finish('游戏画面已重新载入，请从存档继续。', { retry: true, frameGone: true });
      loadedDocument = true;
    };
    frame.onerror = () => finish('游戏画面暂时打不开', { retry: true });
    panel('正在打开桃溪…');
    frame.src = '/games/taoxi-grove/index.html';
    // The first download precedes the server lease and never consumes play time.
    loadTimer = setTimeout(() => finish('游戏画面暂时打不开', { retry: true }), 90000);
    find('.grove-player-stage').prepend(frame);
  }

  root.GrovePlayer = {
    open,
    active: () => !!activePlayer,
    suspend: () => { if (activePlayer) activePlayer.suspend(); },
    dispose: () => { if (activePlayer) activePlayer.dispose(); }
  };
}(window));
