/* iPhone-style left-edge swipe back for sheets, drawers, photo viewer and sub-pages. ES5. */
(function (root) {
  'use strict';

  var EDGE_WIDTH = 34;
  var LOCK_DX = 10;
  var ABORT_DY = 10;
  var DISMISS_RATIO = 0.28;
  var DISMISS_MAX_PX = 104;
  var FLICK_MIN_DX = 40;
  var FLICK_VELOCITY = 0.45;
  var options = {};
  var gesture = null;
  var animating = false;
  var initialized = false;
  var moveBound = false;

  function reducedMotion() {
    return !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function hasHorizontalScrollOffset(el) {
    var node = el;
    while (node && node !== document.body && node !== document.documentElement) {
      if (node.tagName === 'INPUT' && node.type === 'range') return true;
      if (node.scrollWidth > node.clientWidth + 2 && node.scrollLeft > 0) return true;
      node = node.parentElement;
    }
    return false;
  }

  function defaultSaasTarget() {
    var saas = root.FamilySaas;
    if (!saas || !saas.canGoBack || !saas.canGoBack()) return null;
    var card = document.querySelector('.saas-main .saas-card');
    if (!card) return null;
    return {
      target: card,
      backdrop: null,
      width: card.getBoundingClientRect().width || root.innerWidth || 390,
      onCommit: function () { saas.goBack(); }
    };
  }

  function pickDescriptor() {
    var resolved = typeof options.resolveTarget === 'function' ? options.resolveTarget() : null;
    return resolved || defaultSaasTarget();
  }

  function clearStyles(state) {
    if (!state) return;
    document.documentElement.classList.remove('edge-swiping');
    if (state.target) {
      state.target.classList.remove('edge-swipe-active');
      state.target.style.transform = '';
      state.target.style.transition = '';
      state.target.style.willChange = '';
      if (state.target.dataset && state.target.dataset.edgeSwiping) {
        delete state.target.dataset.edgeSwiping;
      }
    }
    if (state.backdrop) {
      state.backdrop.style.opacity = '';
      state.backdrop.style.transition = '';
    }
  }

  function attachMove() {
    if (moveBound) return;
    moveBound = true;
    document.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
  }

  function detachMove() {
    if (!moveBound) return;
    moveBound = false;
    document.removeEventListener('touchmove', onTouchMove, { passive: false, capture: true });
  }

  function onTouchStart(event) {
    if (animating || gesture) return;
    if (!event.touches || event.touches.length !== 1) return;
    if (root.visualViewport && root.visualViewport.scale > 1.02) return;
    var touch = event.touches[0];
    if (touch.clientX < 0 || touch.clientX > EDGE_WIDTH) return;
    if (hasHorizontalScrollOffset(event.target)) return;
    var descriptor = pickDescriptor();
    if (!descriptor || !descriptor.target || typeof descriptor.onCommit !== 'function') return;
    gesture = {
      id: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      lastX: touch.clientX,
      prevX: touch.clientX,
      lastTime: Date.now(),
      prevTime: Date.now(),
      locked: false,
      aborted: false,
      target: descriptor.target,
      backdrop: descriptor.backdrop || null,
      width: descriptor.width || descriptor.target.getBoundingClientRect().width || root.innerWidth || 390,
      onCommit: descriptor.onCommit
    };
    attachMove();
  }

  function findTouch(touches, id) {
    for (var i = 0; i < touches.length; i++) {
      if (touches[i].identifier === id) return touches[i];
    }
    return null;
  }

  function onTouchMove(event) {
    if (!gesture || gesture.aborted) return;
    var touch = findTouch(event.touches, gesture.id);
    if (!touch) return;
    var dx = touch.clientX - gesture.startX;
    var dy = touch.clientY - gesture.startY;
    if (!gesture.locked) {
      if (dx < -6 || (Math.abs(dy) > ABORT_DY && Math.abs(dy) >= Math.max(0, dx) * 0.85)) {
        gesture.aborted = true;
        detachMove();
        return;
      }
      if (dx >= LOCK_DX && dx > Math.abs(dy) * 1.4) {
        gesture.locked = true;
        document.documentElement.classList.add('edge-swiping');
        gesture.target.classList.add('edge-swipe-active');
        gesture.target.style.willChange = 'transform';
        if (gesture.target.dataset) gesture.target.dataset.edgeSwiping = '1';
      } else {
        return;
      }
    }
    if (event.cancelable) event.preventDefault();
    var now = Date.now();
    if (now - gesture.lastTime >= 16) {
      gesture.prevX = gesture.lastX;
      gesture.prevTime = gesture.lastTime;
      gesture.lastX = touch.clientX;
      gesture.lastTime = now;
    } else {
      gesture.lastX = touch.clientX;
    }
    var clamped = Math.max(0, dx);
    gesture.target.style.transition = 'none';
    gesture.target.style.transform = 'translate3d(' + clamped + 'px, 0, 0)';
    if (gesture.backdrop) {
      var ratio = Math.max(0, 1 - clamped / Math.max(1, gesture.width));
      gesture.backdrop.style.transition = 'none';
      gesture.backdrop.style.opacity = String(ratio);
    }
  }

  function finishGesture(event, cancelled) {
    detachMove();
    var state = gesture;
    gesture = null;
    if (!state || state.aborted || !state.locked) {
      clearStyles(state);
      return;
    }
    var endTouch = !cancelled && event && event.changedTouches ? findTouch(event.changedTouches, state.id) : null;
    var finalX = endTouch ? endTouch.clientX : state.lastX;
    var dx = Math.max(0, finalX - state.startX);
    var dt = Math.max(1, Date.now() - state.prevTime);
    var velocity = (finalX - state.prevX) / dt;
    var threshold = Math.min(DISMISS_MAX_PX, state.width * DISMISS_RATIO);
    var commit = !cancelled && (dx >= threshold || (dx >= FLICK_MIN_DX && velocity >= FLICK_VELOCITY));

    if (reducedMotion()) {
      clearStyles(state);
      if (commit) state.onCommit();
      return;
    }

    animating = true;
    var doneCalled = false;
    function onEnd(ev) {
      if (ev.target !== state.target || ev.propertyName !== 'transform') return;
      done();
    }
    function done() {
      if (doneCalled) return;
      doneCalled = true;
      clearTimeout(fallbackTimer);
      state.target.removeEventListener('transitionend', onEnd);
      animating = false;
      clearStyles(state);
      if (commit) state.onCommit();
    }
    var fallbackTimer = setTimeout(done, commit ? 230 : 250);
    state.target.addEventListener('transitionend', onEnd);
    state.target.style.transition = commit
      ? 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)'
      : 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)';
    state.target.style.transform = commit ? 'translate3d(100%, 0, 0)' : 'translate3d(0, 0, 0)';
    if (state.backdrop) {
      state.backdrop.style.transition = 'opacity 180ms ease-out';
      state.backdrop.style.opacity = commit ? '0' : '1';
    }
  }

  function bindOnce() {
    if (initialized) return;
    initialized = true;
    document.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
    document.addEventListener('touchend', function (event) { finishGesture(event, false); }, { passive: true, capture: true });
    document.addEventListener('touchcancel', function (event) { finishGesture(event, true); }, { passive: true, capture: true });
  }

  function init(config) {
    options = config || {};
    bindOnce();
  }

  bindOnce();
  root.FamilyEdgeSwipe = {
    init: init,
    isActive: function () { return !!(gesture && gesture.locked) || animating; }
  };
}(typeof window !== 'undefined' ? window : this));
