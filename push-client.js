/* Device permissions belong to the browser. The delivery binding belongs to one account and family. */
(function (root) {
  'use strict';
  if (!root.__TTJF_SAAS__) return;
  var session = root.FamilySaas, current = null;

  function active(ctx) {
    return current === ctx && session.current(ctx.scope) && session.ready();
  }
  function show(ctx, note, action, notificationStatus) {
    if (!active(ctx)) return;
    ctx.status = { note: note, action: action || '', notificationStatus: notificationStatus || 'unavailable' };
    ctx.refresh();
  }
  function api(ctx, method, path, data) {
    return new Promise(function (resolve, reject) {
      if (!active(ctx)) return reject(new Error('scope'));
      session.request(method, '/api/push/' + path, data, function (status, value) {
        if (status >= 200 && status < 300) resolve(value);
        else reject(new Error('request'));
      }, { business: true });
    });
  }
  function deviceLimit() {
    var nav = root.navigator;
    if (root.isSecureContext === false) return '请通过 HTTPS 打开';
    var ios = /iPad|iPhone|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
    if (ios && !nav.standalone && !(root.matchMedia && root.matchMedia('(display-mode: standalone)').matches)) return '请将此网站添加到主屏幕，再从主屏幕打开';
    if (!nav.serviceWorker || !root.PushManager || !root.Notification) return '此浏览器不支持系统通知';
    if (root.Notification.permission === 'denied') return '通知权限已被关闭，请在系统或浏览器设置中允许通知';
    return '';
  }
  function off(ctx) {
    show(ctx, '开启后，本机改为接收这个家庭的提醒。锁屏可能显示事项标题。', '开启', 'disabled');
  }
  function on(ctx) {
    show(ctx, '已为当前家庭开启。锁屏可能显示事项标题，重新登录后需再开启。', '关闭', 'enabled');
  }
  function failed(ctx) {
    var limit = deviceLimit();
    show(ctx, limit || '未能确认通知状态，请重试', limit ? '' : '重试', limit ? 'unavailable' : 'unknown');
  }
  function needsNewKey(subscription, key) {
    var stored = subscription && subscription.options && subscription.options.applicationServerKey;
    return stored && String(new Uint8Array(stored)) !== String(key);
  }
  async function load(ctx) {
    try {
      var limit = deviceLimit();
      if (limit) return show(ctx, limit);
      var config = await api(ctx, 'GET', 'config', null);
      if (!active(ctx)) return;
      if (!config.enabled || !config.publicKey) return show(ctx, '服务端尚未配置系统通知');
      ctx.key = Uint8Array.from(root.atob(config.publicKey.replace(/-/g, '+').replace(/_/g, '/')), function (c) { return c.charCodeAt(0); });
      await root.navigator.serviceWorker.register('/push-sw.js', { scope: '/' });
      if (!active(ctx)) return;
      ctx.registration = await root.navigator.serviceWorker.ready;
      if (!active(ctx)) return;
      ctx.subscription = await ctx.registration.pushManager.getSubscription();
      if (!active(ctx)) return;
      if (ctx.subscription && !needsNewKey(ctx.subscription, ctx.key)) {
        var status = await api(ctx, 'POST', 'status', { endpoint: ctx.subscription.endpoint });
        if (status.subscribed) return on(ctx);
      }
      off(ctx);
    } catch (e) { failed(ctx); }
  }
  async function toggle() {
    var ctx = current;
    if (!ctx || !active(ctx) || !ctx.status.action) return;
    var action = ctx.status.action;
    show(ctx, '正在处理…', '', 'unknown');
    try {
      if (action === '重试') return await load(ctx);
      if (action === '关闭') {
        await api(ctx, 'POST', 'unsubscribe', { endpoint: ctx.subscription.endpoint });
        return off(ctx);
      }
      // Permission must be requested during the click, before any asynchronous initialization.
      var permission = root.Notification.permission;
      if (permission !== 'granted') permission = await root.Notification.requestPermission();
      if (!active(ctx)) return;
      if (permission !== 'granted') return permission === 'denied' ? show(ctx, '请在系统或浏览器设置中允许通知') : off(ctx);
      var manager = ctx.registration.pushManager;
      var sub = await manager.getSubscription();
      if (!active(ctx)) return;
      if (needsNewKey(sub, ctx.key)) {
        await sub.unsubscribe();
        if (!active(ctx)) return;
        sub = null;
      }
      ctx.subscription = sub || await manager.subscribe({ userVisibleOnly: true, applicationServerKey: ctx.key });
      await api(ctx, 'POST', 'subscribe', { subscription: ctx.subscription.toJSON() });
      on(ctx);
    } catch (e) { failed(ctx); }
  }
  root.FamilyPush = {
    reset: function () { current = null; },
    status: function (refresh) {
      if (!current || !active(current)) {
        current = { scope: session.capture(), status: { note: '正在检查通知状态…', action: '', notificationStatus: 'unknown' }, refresh: refresh };
        Promise.resolve(current).then(load);
      }
      return current.status;
    },
    toggle: toggle
  };
}(window));
