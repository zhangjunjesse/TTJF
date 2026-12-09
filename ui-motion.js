/* Restrained tactile motion helpers for TTJF interactive flows. ES5. */
(function (root) {
  'use strict';

  var SPRING_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
  var EXIT_LAYER_ID = 'motion-exit-layer';
  var PILL_SELECTOR = '.day-tabs, .filter-tabs, .form-type-toggle, .date-shortcuts';
  var STRIP_ATTRS = ['id', 'name', 'role', 'aria-modal', 'tabindex', 'data-action', 'data-testid'];
  var pillCache = null;
  var exitTimer = null;

  function reducedMotion() {
    return !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function isConnected(el) {
    return !!(el && (el.isConnected !== undefined ? el.isConnected : document.body && document.body.contains(el)));
  }

  function isWholeNumber(value) {
    return typeof value === 'number' && isFinite(value) && Math.floor(value) === value;
  }

  function resolveOverlayHost(target, container) {
    if (container && isConnected(container) && root.getComputedStyle(container).position !== 'static') {
      return container;
    }
    return target.offsetParent || document.body;
  }

  function relativeBox(target, host) {
    var tr = target.getBoundingClientRect();
    var hr = host.getBoundingClientRect();
    return {
      left: tr.left - hr.left + (host.scrollLeft || 0) - (host.clientLeft || 0),
      top: tr.top - hr.top + (host.scrollTop || 0) - (host.clientTop || 0),
      right: tr.right - hr.left + (host.scrollLeft || 0) - (host.clientLeft || 0),
      width: tr.width,
      height: tr.height,
      hostWidth: hr.width
    };
  }

  function createSpan(className, text) {
    var el = document.createElement('span');
    el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function rollNumber(el, fromValue, toValue, options) {
    if (reducedMotion() || !isConnected(el)) return;
    var from = Number(fromValue);
    var to = Number(toValue);
    if (!isWholeNumber(from) || !isWholeNumber(to) || from === to) return;

    var fromStr = String(from);
    var toStr = String(to);
    if (fromStr.length > 12 || toStr.length > 12) return;

    options = options || {};
    var target = (options.digitsSelector && el.querySelector(options.digitsSelector)) || el;
    if (!isConnected(target)) return;

    if (typeof target.__motionRollCleanup === 'function') {
      target.__motionRollCleanup();
    }

    var host = resolveOverlayHost(target, options.container);
    if (!host) return;
    var box = relativeBox(target, host);
    if (box.width <= 0 || box.height <= 0) return;

    var cs = root.getComputedStyle(target);
    var roller = createSpan('motion-digit-roller ' + (to > from ? 'is-up' : 'is-down'));
    roller.setAttribute('aria-hidden', 'true');
    roller.style.left = box.left + 'px';
    roller.style.top = box.top + 'px';
    roller.style.minWidth = box.width + 'px';
    roller.style.height = box.height + 'px';
    roller.style.justifyContent = cs.textAlign === 'right' ? 'flex-end' : 'flex-start';
    roller.style.fontSize = cs.fontSize;
    roller.style.fontWeight = cs.fontWeight;
    roller.style.fontFamily = cs.fontFamily;
    roller.style.letterSpacing = cs.letterSpacing;
    roller.style.fontVariantNumeric = cs.fontVariantNumeric;
    roller.style.color = cs.color;

    var len = Math.max(fromStr.length, toStr.length);
    var baseDelay = Number(options.delayMs) || 0;
    var maxDelay = baseDelay;
    var hasChanges = false;
    for (var i = 0; i < len; i++) {
      var fromChar = fromStr[fromStr.length - len + i] || '';
      var toChar = toStr[toStr.length - len + i] || '';
      if (fromChar === toChar) {
        roller.appendChild(createSpan('motion-digit-static', toChar));
        continue;
      }
      hasChanges = true;
      var rtlIndex = len - 1 - i;
      var delay = baseDelay + Math.min(rtlIndex, 5) * 28;
      if (delay > maxDelay) maxDelay = delay;

      var slot = createSpan('motion-digit-slot');
      var sizer = createSpan('motion-digit-sizer', toChar || fromChar);
      sizer.setAttribute('aria-hidden', 'true');
      slot.appendChild(sizer);

      if (fromChar) {
        var oldGlyph = createSpan('motion-digit-old', fromChar);
        oldGlyph.style.animationDelay = delay + 'ms';
        slot.appendChild(oldGlyph);
      }
      if (toChar) {
        var newGlyph = createSpan('motion-digit-new', toChar);
        newGlyph.style.animationDelay = delay + 'ms';
        slot.appendChild(newGlyph);
      }
      roller.appendChild(slot);
    }

    if (!hasChanges) return;

    target.classList.add('motion-roll-source');
    host.appendChild(roller);

    var cleaned = false;
    var timer = null;
    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      if (timer) clearTimeout(timer);
      target.classList.remove('motion-roll-source');
      if (roller.parentNode) roller.parentNode.removeChild(roller);
      if (target.__motionRollCleanup === cleanup) delete target.__motionRollCleanup;
    }

    target.__motionRollCleanup = cleanup;
    timer = setTimeout(cleanup, 380 + maxDelay + 100);
  }

  function floatDelta(anchorEl, delta, container, delayMs) {
    if (reducedMotion() || !isConnected(anchorEl)) return;
    var value = Number(delta);
    if (!isFinite(value) || value <= 0) return;

    var host = resolveOverlayHost(anchorEl, container);
    if (!host) return;
    var box = relativeBox(anchorEl, host);
    var delay = Number(delayMs) || 0;
    var badge = createSpan('motion-points-delta', '+' + Math.round(value));
    badge.setAttribute('aria-hidden', 'true');
    badge.style.left = Math.min(Math.max(8, box.hostWidth - 54), box.right + 8) + 'px';
    badge.style.top = Math.max(2, box.top + Math.max(0, (box.height - 26) / 2)) + 'px';
    if (delay > 0) badge.style.animationDelay = delay + 'ms';

    host.appendChild(badge);
    var done = false;
    function remove() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      badge.removeEventListener('animationend', remove);
      if (badge.parentNode) badge.parentNode.removeChild(badge);
    }
    badge.addEventListener('animationend', remove);
    var timer = setTimeout(remove, 700 + delay);
  }

  function captureRecentRows(rootEl) {
    if (reducedMotion()) return null;
    var scope = rootEl || document;
    var rows = scope.querySelectorAll('.points-recent-row');
    var tops = Object.create(null);
    for (var i = 0; i < rows.length; i++) {
      var btn = rows[i].querySelector('[data-id]');
      var id = btn ? btn.getAttribute('data-id') : '';
      if (id) tops[id] = rows[i].getBoundingClientRect().top;
    }
    return tops;
  }

  function animateRecentRows(rootEl, oldTopById, newRecordDataId, delayMs) {
    if (reducedMotion()) return;
    var scope = rootEl || document;
    var delay = Number(delayMs) || 0;
    var rows = scope.querySelectorAll('.points-recent-row');
    for (var i = 0; i < rows.length; i++) {
      (function (row) {
        var btn = row.querySelector('[data-id]');
        var id = btn ? btn.getAttribute('data-id') : '';
        if (newRecordDataId && id === newRecordDataId) {
          if (delay > 0) row.style.animationDelay = delay + 'ms';
          row.classList.add('is-motion-row-enter');
          var cleaned = false;
          var timer = null;
          var finish = function (ev) {
            if (ev && ev.target !== row) return;
            if (cleaned) return;
            cleaned = true;
            clearTimeout(timer);
            row.removeEventListener('animationend', finish);
            row.classList.remove('is-motion-row-enter');
            row.style.animationDelay = '';
          };
          row.addEventListener('animationend', finish);
          timer = setTimeout(finish, 420 + delay);
          return;
        }
        if (oldTopById && id && Object.prototype.hasOwnProperty.call(oldTopById, id)) {
          var dy = oldTopById[id] - row.getBoundingClientRect().top;
          if (Math.abs(dy) >= 2 && Math.abs(dy) <= 320 && typeof row.animate === 'function') {
            row.animate(
              [{ transform: 'translate3d(0,' + dy + 'px,0)' }, { transform: 'translate3d(0,0,0)' }],
              { duration: 300, delay: delay, fill: delay > 0 ? 'backwards' : 'none', easing: SPRING_EASING }
            );
          }
        }
      }(rows[i]));
    }
  }

  function clearSheetExit() {
    if (exitTimer) {
      clearTimeout(exitTimer);
      exitTimer = null;
    }
    var layer = document.getElementById(EXIT_LAYER_ID);
    if (layer) layer.innerHTML = '';
  }

  function stripGhostAttributes(rootEl) {
    var nodes = [rootEl];
    var descendants = rootEl.querySelectorAll('*');
    for (var i = 0; i < descendants.length; i++) nodes.push(descendants[i]);
    for (var j = 0; j < nodes.length; j++) {
      var node = nodes[j];
      for (var k = 0; k < STRIP_ATTRS.length; k++) {
        node.removeAttribute(STRIP_ATTRS[k]);
      }
    }
  }

  function playSheetExit(oldOverlay) {
    if (reducedMotion() || !oldOverlay || !oldOverlay.cloneNode) return;
    clearSheetExit();

    var layer = document.getElementById(EXIT_LAYER_ID);
    if (!layer) {
      layer = document.createElement('div');
      layer.id = EXIT_LAYER_ID;
      layer.setAttribute('aria-hidden', 'true');
      document.body.appendChild(layer);
    }

    var clone = oldOverlay.cloneNode(true);
    var edge = clone.querySelector('.sheet-status-edge');
    if (edge && edge.parentNode) edge.parentNode.removeChild(edge);
    stripGhostAttributes(clone);

    var oldBody = oldOverlay.querySelector('.sheet-body');
    var newBody = clone.querySelector('.sheet-body');
    var scrollTop = oldBody ? oldBody.scrollTop : 0;

    clone.classList.add('is-motion-leaving');
    var cloneSheet = clone.querySelector('.sheet');
    if (cloneSheet) cloneSheet.classList.add('is-motion-leaving');

    layer.appendChild(clone);
    if (newBody && scrollTop) newBody.scrollTop = scrollTop;

    var done = false;
    function finish(ev) {
      if (ev && cloneSheet && ev.target !== cloneSheet) return;
      if (done) return;
      done = true;
      if (cloneSheet) cloneSheet.removeEventListener('animationend', finish);
      clearSheetExit();
    }
    if (cloneSheet) cloneSheet.addEventListener('animationend', finish);
    exitTimer = setTimeout(finish, 190);
  }

  function markSheetEnter(sheetEl, mode) {
    if (reducedMotion() || !sheetEl) return;
    var target = sheetEl;
    var className = 'is-motion-enter';
    var timeout = 240;
    if (mode === 'step') {
      target = sheetEl.querySelector('.sheet-body') || sheetEl.querySelector('.behavior-picker-body');
      className = 'is-motion-step';
      timeout = 220;
    }
    if (!target) return;

    target.classList.remove(className);
    target.classList.add(className);
    var cleaned = false;
    var timer = null;
    function cleanup(ev) {
      if (ev && ev.target !== target) return;
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timer);
      target.removeEventListener('animationend', cleanup);
      target.classList.remove(className);
    }
    target.addEventListener('animationend', cleanup);
    timer = setTimeout(cleanup, timeout);
  }

  function restartClass(el, className, durationMs) {
    el.classList.remove(className);
    void el.offsetWidth;
    el.classList.add(className);
    var timerKey = '__motionTimer_' + className;
    if (el[timerKey]) clearTimeout(el[timerKey]);
    el[timerKey] = setTimeout(function () {
      el.classList.remove(className);
      delete el[timerKey];
    }, durationMs);
  }

  function animateError(errorEl, sheetEl) {
    if (reducedMotion() || !errorEl) return;
    restartClass(errorEl, 'is-motion-error-in', 240);

    var scope = sheetEl || document;
    var invalid = scope.querySelectorAll('[aria-invalid="true"]');
    var targets = [];
    if (!invalid.length && errorEl.id === 'parent-error') {
      var answer = scope.querySelector('#parent-form [name="answer"]');
      if (answer) invalid = [answer];
    }
    for (var i = 0; i < invalid.length; i++) {
      var field = (invalid[i].closest && invalid[i].closest('.field')) || invalid[i];
      if (targets.indexOf(field) < 0) targets.push(field);
    }
    if (!targets.length) targets.push(errorEl);
    for (var j = 0; j < targets.length; j++) {
      restartClass(targets[j], 'is-motion-shake', 360);
    }
  }

  function pillContainerKey(box, index) {
    return (box.getAttribute('aria-label') || box.className) + '#' + index;
  }

  function activePillKey(btn) {
    return (btn.getAttribute('data-action') || '') + ':' + (btn.getAttribute('data-id') || btn.textContent.trim());
  }

  function capturePills(rootEl) {
    pillCache = null;
    if (reducedMotion()) return;
    var scope = rootEl || document;
    var boxes = scope.querySelectorAll(PILL_SELECTOR);
    if (!boxes.length) return;
    var map = Object.create(null);
    for (var i = 0; i < boxes.length; i++) {
      var active = boxes[i].querySelector('.active');
      if (!active || active.offsetWidth <= 0) continue;
      map[pillContainerKey(boxes[i], i)] = {
        id: activePillKey(active),
        left: active.offsetLeft,
        top: active.offsetTop,
        width: active.offsetWidth,
        height: active.offsetHeight
      };
    }
    pillCache = map;
  }

  function animatePills(rootEl) {
    var prev = pillCache;
    pillCache = null;
    if (reducedMotion() || !prev) return;
    var scope = rootEl || document;
    var boxes = scope.querySelectorAll(PILL_SELECTOR);
    for (var i = 0; i < boxes.length; i++) {
      (function (box, index) {
        var oldRect = prev[pillContainerKey(box, index)];
        var active = box.querySelector('.active');
        if (!oldRect || !active || active.offsetWidth <= 0) return;
        if (activePillKey(active) === oldRect.id) return;

        var dx = oldRect.left - active.offsetLeft;
        var dy = oldRect.top - active.offsetTop;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;

        var existing = box.querySelector('.motion-pill-thumb');
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

        var cs = root.getComputedStyle(active);
        var thumb = document.createElement('span');
        thumb.className = 'motion-pill-thumb';
        thumb.setAttribute('aria-hidden', 'true');
        thumb.style.left = active.offsetLeft + 'px';
        thumb.style.top = active.offsetTop + 'px';
        thumb.style.width = active.offsetWidth + 'px';
        thumb.style.height = active.offsetHeight + 'px';
        thumb.style.borderRadius = cs.borderRadius || '11px';
        thumb.style.background = cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' ? cs.backgroundColor : '#ffffff';
        thumb.style.boxShadow = cs.boxShadow && cs.boxShadow !== 'none' ? cs.boxShadow : '0 1px 4px rgba(30, 36, 46, .08)';
        thumb.style.transformOrigin = 'top left';

        box.classList.add('is-pill-sliding');
        box.insertBefore(thumb, box.firstChild);

        var cleaned = false;
        var timer = null;
        function cleanup() {
          if (cleaned) return;
          cleaned = true;
          clearTimeout(timer);
          box.classList.remove('is-pill-sliding');
          if (thumb.parentNode) thumb.parentNode.removeChild(thumb);
        }

        if (typeof thumb.animate === 'function') {
          var sx = oldRect.width / Math.max(1, active.offsetWidth);
          var sy = oldRect.height / Math.max(1, active.offsetHeight);
          var anim = thumb.animate(
            [
              { transform: 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + sx + ',' + sy + ')' },
              { transform: 'translate3d(0,0,0) scale(1,1)' }
            ],
            { duration: 240, easing: SPRING_EASING }
          );
          anim.onfinish = cleanup;
          anim.oncancel = cleanup;
        }
        timer = setTimeout(cleanup, 280);
      }(boxes[i], i));
    }
  }

  root.FamilyMotion = {
    reducedMotion: reducedMotion,
    rollNumber: rollNumber,
    floatDelta: floatDelta,
    captureRecentRows: captureRecentRows,
    animateRecentRows: animateRecentRows,
    playSheetExit: playSheetExit,
    clearSheetExit: clearSheetExit,
    markSheetEnter: markSheetEnter,
    animateError: animateError,
    capturePills: capturePills,
    animatePills: animatePills
  };
}(typeof window !== 'undefined' ? window : this));
