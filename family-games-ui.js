(function (root) {
  'use strict';

  const kinds = ['time', 'coins'];
  const productNames = { time: '游戏时间', coins: '游戏金币' };
  const units = { time: '分钟', coins: '枚金币' };
  const icons = {
    time: '<circle cx="12" cy="12" r="8.4"/><path d="M12 7v5l3.5 2"/>',
    coins: '<ellipse cx="9" cy="8" rx="5.5" ry="3"/><path d="M3.5 8v3c0 1.7 2.5 3 5.5 3m-5.5-3v3c0 1.7 2.5 3 5.5 3"/><ellipse cx="16" cy="14" rx="4.5" ry="2.6"/><path d="M11.5 14v3c0 1.4 2 2.6 4.5 2.6s4.5-1.2 4.5-2.6v-3"/>',
    star: '<path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9Z"/>',
    leaf: '<path d="M5 19C4 11 8 5 20 4c0 11-5 15-12 13m-4 4 10-11"/>',
    enter: '<path d="m9 5 7 7-7 7"/>',
    refresh: '<path d="M20.5 10a8.5 8.5 0 1 0-1.9 7M20.5 4v6H15"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>'
  };
  let current = null;

  function icon(name) {
    return '<svg class="grove-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + icons[name] + '</svg>';
  }

  function escape(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  // A single, self-contained orchard illustration for the island and shop.
  const peach = '<path fill="#58a079" d="M0-3q1-6 6-5-1 4-6 5"/><path fill="#ed866a" d="M0-3c-7-4-8 5-1 8 6-2 8-9 1-8Z"/><path d="M0-2q2 1 1 4" fill="none" stroke="#ce6d56" stroke-width=".8"/>';
  const orchard = '<svg class="grove-art" viewBox="0 0 194 124" aria-hidden="true" focusable="false">' +
    '<path fill="#fae9c9" d="M9 95C1 72 16 45 40 38c16-5 25-27 49-29 29-3 44 15 60 22 22 10 44 23 43 47-1 24-24 35-54 39-36 4-113 6-129-22Z"/>' +
    '<circle cx="149" cy="32" r="12" fill="#ffd591"/><path fill="#fff4da" d="M129 32q3-7 10-5 5-8 13-2 7-2 11 4Z"/>' +
    '<path fill="#bdd1aa" d="M7 82q24-30 48-23c28 8 36-12 59-15 26-3 34 16 56 13l19 12v19Z"/>' +
    '<path fill="#92b697" d="M4 85c27-17 42-19 68-15 30 5 42-18 68-12 16 4 30 14 47 13l2 19Z"/>' +
    '<path fill="#c7d696" d="M3 88q30-16 75-8c37 6 51-11 82-5 15 3 25 8 32 14-9 18-31 27-65 30-44 4-100 1-124-17Z"/>' +
    '<path fill="#9fc6b0" d="M134 78c-30 8-20 15-46 21-26 7-28 14-29 21l22 1c-4-9 3-12 22-17 29-8 11-15 38-24Z"/>' +
    '<path d="m111 94-8 3m-22 9-6 3" fill="none" stroke="#eaf2cf" stroke-width="1.6" stroke-linecap="round"/>' +
    '<path fill="#f7dbaa" d="m125 62 18-16 19 17-1 21-35-1Z"/><path fill="#f4e4b9" d="m122 65-8 5v13l12-1V64Z"/>' +
    '<path fill="#a15d49" d="m119 64 23-23 26 21-3 4-22-17-21 18Z"/><path fill="#c17a5b" d="m114 67 11-10 6 2-12 11-8 3Z"/>' +
    '<path d="M136 83V72a4 4 0 0 1 8 0v11Z" fill="#976b4f"/><path fill="#ae8c66" d="M150 68h7v7h-7Z"/><path stroke="#f7ddb3" d="M153.5 68v7m-3.5-3.5h7"/>' +
    '<path d="m110 85 23 3m15 1 25 3m-62-12v8m8-7v8m7-7v8m25-5v8m8-7v8m9-7v8" fill="none" stroke="#ae8d5f" stroke-width="2.3" stroke-linecap="round"/>' +
    '<ellipse cx="53" cy="97" rx="31" ry="5" fill="#a4bd83"/><path fill="#926c4d" d="m49 96 3-24-9-13 4-3 8 9 6-22 5 1-6 29 6 21c-3 3-13 5-17 2Z"/>' +
    '<path d="m56 76 17-17m-20 7-13-6m16 16-1 14" fill="none" stroke="#795d43" stroke-width="2.4" stroke-linecap="round"/>' +
    '<path fill="#6c9e76" d="M21 62c-6-9 1-18 10-21-3-11 8-18 19-17 8-12 20-9 26 0 14-3 24 6 23 18 12 7 6 20-2 25-10 6-21 3-29 1-14 9-24 4-30 0-10 3-16 0-17-6Z"/>' +
    '<path fill="#83b484" d="M20 54c-1-7 4-13 13-16-3-11 8-17 18-16 9-11 21-7 24 1 12-3 24 4 23 16 6 4 8 9 5 15-8-3-15-3-22 0-13 6-17 5-26 2-14 6-22 2-25-1-5 2-7 2-10-1Z"/>' +
    '<path fill="#9bc493" d="M33 36c0-7 8-13 19-13 9-11 20-5 23 1 7-2 13 0 16 4-9-1-14 1-18 4-8-4-14-5-20 1-8-2-14 3-20 3Z"/>' +
    '<g stroke="#c1d6a4" stroke-width="1.4" stroke-linecap="round"><path d="m31 49 4-2m25-14 4-1m20 13 4-1m-28 14 3-1"/></g>' +
    [[37,48],[55,38],[71,49],[88,56],[47,61]].map(([x,y]) => '<g transform="translate(' + x + ' ' + y + ')">' + peach + '</g>').join('') +
    '<g fill="#e6a38b"><circle cx="19" cy="98" r="2"/><circle cx="25" cy="101" r="1.6"/><circle cx="147" cy="103" r="2"/><circle cx="154" cy="105" r="1.5"/></g>' +
    '<path d="m28 92 2 3 4-5m121 8 2 3 3-4m14-3 1 2 3-3" fill="none" stroke="#78a077" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function duration(ms) {
    const seconds = Math.max(0, Math.floor((ms || 0) / 1000));
    if (!seconds) return ms > 0 ? '不足 1 秒' : '0 分钟';
    const minutes = Math.floor(seconds / 60);
    if (!minutes) return seconds + ' 秒';
    return minutes + ' 分钟' + (seconds % 60 ? ' ' + seconds % 60 + ' 秒' : '');
  }

  function card(status, shop) {
    if (!status) return '';
    const title = escape(status.title);
    if (shop) {
      return '<button type="button" class="grove-shop-entry" data-action="grove-shop"><span class="grove-entry-art">' + orchard +
        '</span><span class="grove-entry-copy"><strong>' + title + '兑换</strong><small>游戏时间 · 金币</small></span>' + icon('enter') + '</button>';
    }
    const reason = status.blockedReason || (!status.settings.enabled ? '家长已关闭游戏' : status.remainingMs <= 0 ? '今天的游戏时间用完了' : '');
    return '<section class="grove-island-card" aria-label="' + title + '"><div class="grove-card-main"><div><h2>' + title + '</h2>' +
      '<p class="grove-remaining">' + icon('time') + '<span>今日剩余 <strong>' + duration(status.remainingMs) + '</strong></span></p></div>' +
      orchard + '</div>' + (reason ? '<p class="grove-reason">' + escape(reason) + '</p>' : '') +
      '<div class="grove-card-actions"><button type="button" class="grove-primary" data-action="grove-play"' + (reason ? ' disabled' : '') +
      '>进入小院' + icon('enter') + '</button><button type="button" class="grove-secondary" data-action="grove-shop">兑换时间和金币</button></div></section>';
  }

  function actionButton(action, label, options = {}) {
    const data = options.kind ? ' data-kind="' + options.kind + '"' : options.id ? ' data-request-id="' + escape(options.id) + '"' : '';
    return '<button type="button" class="' + (options.style || 'grove-secondary') + '" data-grove-act="' + action + '"' + data +
      (options.aria ? ' aria-label="' + escape(options.aria) + '"' : '') +
      (options.disabled ? ' disabled' : '') + '>' + label + '</button>';
  }

  function numberField(name, label, value, min, max, unit) {
    return '<label class="grove-field"><span>' + label + '</span><span class="grove-input-unit"><input type="number" inputmode="numeric" required step="1" name="' + name +
      '" min="' + min + '" max="' + max + '" value="' + escape(value) + '">' + (unit ? '<span>' + unit + '</span>' : '') + '</span></label>';
  }

  function toggle(name, label, value) {
    return '<label class="grove-toggle"><span>' + label + '</span><input type="checkbox" role="switch" name="' + name + '"' +
      (value ? ' checked' : '') + '><span class="grove-switch" aria-hidden="true"></span></label>';
  }

  function periodFields(key, label, period) {
    const start = period ? period.start : key === 'weekday' ? '18:00' : '09:00';
    const end = period ? period.end : '20:00';
    return '<div class="grove-period"><label class="grove-period-mode"><span>' + label + '</span><select name="' + key +
      'Mode"><option value="all">全天</option><option value="window"' + (period ? ' selected' : '') + '>指定时段</option></select></label>' +
      '<fieldset class="grove-time-range" data-period="' + key + '"' + (period ? '' : ' hidden disabled') + '>' +
      '<label class="grove-field"><span>开始时间</span><input type="time" name="' + key + 'Start" aria-label="' + label + '开始时间" required value="' + escape(start) + '"></label>' +
      '<label class="grove-field"><span>结束时间</span><input type="time" name="' + key + 'End" aria-label="' + label + '结束时间" required value="' + escape(end) + '"></label></fieldset></div>';
  }

  function productFields(kind, product) {
    return '<fieldset class="grove-product-fields"><legend>' + productNames[kind] + '</legend>' + toggle(kind + 'Enabled', '开放' + productNames[kind] + '兑换', product.enabled) +
      '<div class="grove-fields-three">' + numberField(kind + 'Points', '每份价格', product.points, 1, 100000, '积分') +
      numberField(kind + 'Amount', '每份数量', product.amount, 1, kind === 'time' ? 1440 : 100000, kind === 'time' ? '分钟' : '枚') +
      numberField(kind + 'Limit', '每日限兑', product.limit, 1, 100, '次') + '</div></fieldset>';
  }

  function settingsForm(settings) {
    const sessionMinutes = Number.isSafeInteger(settings.sessionMinutes) ? settings.sessionMinutes : 15;
    return '<form id="grove-settings-form" autocomplete="off"><fieldset class="grove-block"><legend>游玩时间</legend>' +
      toggle('enabled', '允许孩子进入游戏', settings.enabled) + '<div class="grove-fields-three">' +
      numberField('freeMinutes', '每日免费时长', settings.freeMinutes, 0, 1440, '分钟') + numberField('maxMinutes', '每日总上限', settings.maxMinutes, 1, 1440, '分钟') +
      numberField('sessionMinutes', '单次游戏上限', sessionMinutes, 1, 1440, '分钟') +
      '</div><p class="grove-note">每天先用免费时间，再用时间银行。每天总上限和每次上限都会生效。</p></fieldset>' +
      '<fieldset class="grove-block"><legend>允许游玩的时段</legend>' + periodFields('weekday', '工作日', settings.weekday) +
      periodFields('weekend', '周末', settings.weekend) + '<p class="grove-note">按北京时间计算。</p></fieldset>' +
      '<fieldset class="grove-block"><legend>积分兑换</legend>' + toggle('approval', '每笔兑换由家长审批', settings.approval) +
      '<p class="grove-note">开启时由家长同意后扣分。关闭时由孩子确认后扣分。</p>' +
      kinds.map(k => productFields(k, settings[k])).join('') + '</fieldset></form>';
  }

  function readSettings(form) {
    const field = name => form.elements.namedItem(name);
    const settings = { enabled: field('enabled').checked, freeMinutes: field('freeMinutes').valueAsNumber,
      maxMinutes: field('maxMinutes').valueAsNumber, sessionMinutes: field('sessionMinutes').valueAsNumber, approval: field('approval').checked };
    for (const key of ['weekday', 'weekend']) {
      settings[key] = field(key + 'Mode').value === 'all' ? null : { start: field(key + 'Start').value, end: field(key + 'End').value };
    }
    for (const key of kinds) {
      settings[key] = { enabled: field(key + 'Enabled').checked, points: field(key + 'Points').valueAsNumber,
        amount: field(key + 'Amount').valueAsNumber, limit: field(key + 'Limit').valueAsNumber };
    }
    return settings;
  }

  function giftForm() {
    return '<form id="grove-gift-form" autocomplete="off"><fieldset class="grove-block"><legend>家长赠送</legend>' +
      '<div class="grove-fields-two"><label class="grove-field"><span>赠送内容</span><select name="kind"><option value="time">游戏时间</option><option value="coins">游戏金币</option></select></label>' +
      numberField('amount', '赠送数量', '', 1, 1440, '分钟') + '</div><p class="grove-note" data-grove-gift-note>赠送的时间存入时间银行，积分余额保持不变。</p>' +
      '<button type="submit" class="grove-primary">确认赠送</button></fieldset></form>';
  }

  function pendingSection(status, parent) {
    const pending = status.pending || [];
    if (!parent && !pending.length) return '';
    const rows = pending.map(request => {
      const label = productNames[request.kind], unit = units[request.kind];
      const details = request.amount + ' ' + unit + '的兑换申请';
      const buttons = parent ? actionButton('approve', '同意', { id: request.id, style: 'grove-primary', aria: '同意' + details + '，扣除 ' + request.points + ' 分' }) +
        actionButton('reject', '拒绝', { id: request.id, aria: '拒绝' + details }) : actionButton('cancel', '撤销申请', { id: request.id, aria: '撤销' + details });
      return '<li class="grove-pending-row"><div><strong>' + label + ' · ' + escape(request.amount) + ' ' + unit + '</strong><small>' +
        escape(request.points) + (parent ? ' 分 · 待审核' : ' 颗星 · 等待家长同意') + '</small></div><div class="grove-row-actions">' + buttons + '</div></li>';
    }).join('');
    return '<section class="grove-block"><h3>' + (parent ? '待审申请' : '我的待审申请') + '</h3>' +
      (rows ? '<ul class="grove-pending-list">' + rows + '</ul>' : '<p class="grove-note">当前没有待审申请。</p>') + '</section>';
  }

  function wallet(status, parent) {
    const queued = status.queuedCoins > 0 ? '<p class="grove-note">下次进入游戏时，' + escape(status.queuedCoins) + ' 枚金币会自动到账。</p>' : '';
    return '<div class="grove-wallet"><dl><div><dt>' + icon('star') + (parent ? '可兑换积分' : '可用星星') + '</dt><dd>' + escape(status.availablePoints) + ' <small>' +
      (parent ? '分' : '颗') + '</small></dd></div>' +
      '<div><dt>' + icon('time') + '时间银行</dt><dd>' + duration(status.bankMs) + '</dd></div></dl>' + queued + '</div>';
  }

  function unavailable(status, kind) {
    const product = status.settings[kind];
    if (!status.settings.enabled) return '家长已关闭游戏';
    if ((status.pending || []).some(request => request.kind === kind)) return '等待家长同意';
    if (!product.enabled) return '已暂停兑换';
    if (status.counts[kind] >= product.limit) return '今天的兑换次数已用完';
    if (status.availablePoints < product.points) return '还差 ' + (product.points - status.availablePoints) + ' 颗星';
    return '';
  }

  function offerCard(status, kind) {
    const product = status.settings[kind], reason = unavailable(status, kind);
    const label = reason || (status.settings.approval ? '申请兑换' : '去兑换');
    return '<article class="grove-offer grove-offer-' + kind + '"><div class="grove-offer-heading"><span class="grove-token">' + icon(kind) +
      '</span><h3>' + productNames[kind] + '</h3></div><p class="grove-amount"><b>' + escape(product.amount) + '</b> ' + units[kind] + '</p>' +
      '<p class="grove-price">' + icon('star') + escape(product.points) + ' 颗星</p><small>今天已兑 ' + escape(status.counts[kind]) + ' / ' + escape(product.limit) + ' 次</small>' +
      actionButton('choose', label, { kind, style: 'grove-primary', disabled: !!reason,
        aria: productNames[kind] + '，' + product.amount + ' ' + units[kind] + '，' + product.points + ' 颗星，' + label }) + '</article>';
  }

  function confirmation(session) {
    const s = session.status, kind = session.offer.kind, product = s.settings[kind], approval = s.settings.approval;
    return '<section class="grove-confirm"><span class="grove-token">' + icon(kind) + '</span><h3 tabindex="-1" data-grove-confirm-title>' +
      (approval ? '申请兑换' : '确认兑换') + productNames[kind] + '</h3><dl class="grove-bill"><div><dt>获得</dt><dd>' + escape(product.amount) + ' ' + units[kind] +
      '</dd></div><div><dt>' + (approval ? '家长同意时扣除' : '确认后扣除') + '</dt><dd>' + escape(product.points) + ' 颗星</dd></div><div><dt>' +
      (approval ? '当前可用星星' : '兑换后剩余') + '</dt><dd>' + escape(approval ? s.availablePoints : s.availablePoints - product.points) + ' 颗星</dd></div></dl>' +
      '<p class="grove-note">' + (kind === 'time' ? '游戏时间存入时间银行，可跨天使用。' : '下次进入小院时，金币会自动到账。') +
      '</p><div class="grove-confirm-actions">' + actionButton('back', '返回') + actionButton('exchange', approval ? '提交申请' : '确认兑换', { style: 'grove-primary' }) + '</div></section>';
  }

  function renderShop(session) {
    const s = session.status;
    session.dialog.querySelector('[data-grove-shop]').innerHTML = session.offer ? confirmation(session) :
      wallet(s) + '<div class="grove-offers">' + kinds.map(k => offerCard(s, k)).join('') + '</div>' +
      '<p class="grove-note grove-shop-note">兑换时间可跨天使用。金币在下次进入小院时自动到账。</p>' + pendingSection(s, false);
  }

  function installSettings(session) {
    const slot = session.dialog.querySelector('[data-grove-rules]');
    slot.innerHTML = settingsForm(session.status.settings);
    session.revision = session.status.settingsRevision;
    session.base = JSON.stringify(readSettings(slot.firstElementChild));
    session.dirty = false;
  }

  function updateFooter(session) {
    const d = session.dialog, stale = session.revision !== session.status.settingsRevision;
    const count = session.status.pending.length, notice = d.querySelector('[data-grove-save-note]');
    d.querySelector('[data-grove-act="reload"]').hidden = !stale;
    notice.textContent = stale ? '其他设备已更新规则。载入最新设置会放弃本页改动。' : session.dirty ?
      (count ? '保存将撤销当前 ' + count + ' 笔待审申请。' : '保存规则改动会撤销尚未处理的申请。') : '';
    d.querySelector('[data-grove-save]').disabled = session.busy || !session.dirty || stale;
  }

  function renderParent(session, saved) {
    const d = session.dialog;
    if (saved || session.revision === undefined || (!session.dirty && session.revision !== session.status.settingsRevision)) installSettings(session);
    const count = session.status.pending.length;
    d.querySelector('[data-grove-count]').textContent = count ? ' (' + count + ')' : '';
    d.querySelector('[data-grove-family-status]').innerHTML = wallet(session.status, true) + pendingSection(session.status, true);
    updateFooter(session);
  }

  function showTab(session, tab) {
    for (const button of session.dialog.querySelectorAll('[data-grove-tab]')) button.setAttribute('aria-pressed', String(button.dataset.groveTab === tab));
    session.dialog.querySelector('[data-grove-rules]').hidden = tab !== 'rules';
    session.dialog.querySelector('[data-grove-family]').hidden = tab !== 'family';
    session.dialog.querySelector('footer').hidden = tab !== 'rules';
    session.dialog.querySelector('.grove-scroll').scrollTop = 0;
  }

  function notify(session, message, error = false) {
    const alert = session.dialog.querySelector('[role="alert"]'), status = session.dialog.querySelector('[role="status"]');
    alert.textContent = error ? message : '';
    status.textContent = error ? '' : message;
    if (message && error) alert.focus({ preventScroll: true });
  }

  function successMessage(command, status, needsApproval) {
    switch (command.op) {
      case 'configure': return '已保存家庭游戏规则。';
      case 'exchange':
        if (needsApproval) return status.pending.some(row => row.kind === command.kind) ? '已提交申请，等待家长同意。' : '申请已处理，余额和待审申请已刷新。';
        return command.kind === 'time' ? '兑换成功，游戏时间已存入时间银行。' : '兑换成功，下次进入小院时金币会自动到账。';
      case 'gift': return '已赠送 ' + command.amount + ' ' + units[command.kind] + '。';
      case 'approve': return '已同意申请并完成兑换。';
      case 'reject': return '已拒绝申请。';
      case 'cancel': return '已撤销申请。';
      default: return '状态已刷新。';
    }
  }

  async function send(session, command, source) {
    if (current !== session || session.busy) return;
    session.busy = true;
    const needsApproval = command.op === 'exchange' && session.status.settings.approval;
    notify(session, '');
    const selector = command.op === 'status' ? 'button' : 'button, input, select';
    const locked = Array.from(session.dialog.querySelectorAll(selector)).filter(el => !el.matches(':disabled, [data-grove-act="close"]'));
    if (source) source.setAttribute('aria-busy', 'true');
    locked.forEach(el => { el.disabled = true; });
    let status, failure;
    try { status = await session.submit(command); }
    catch (error) { failure = error; }
    if (current !== session) return;
    locked.forEach(el => { el.disabled = false; });
    if (source) source.removeAttribute('aria-busy');
    session.busy = false;
    if (failure || !status) {
      if (session.mode === 'parent') updateFooter(session);
      notify(session, (failure && failure.message) || '这次未能完成，请重试。', true);
      return;
    }
    session.status = status;
    let message = successMessage(command, status, needsApproval);
    if (session.mode === 'parent') {
      if (command.op === 'gift') session.dialog.querySelector('#grove-gift-form').elements.amount.value = '';
      renderParent(session, command.op === 'configure');
    } else {
      if (command.op === 'exchange') session.offer = null;
      if (session.offer && (session.offer.revision !== status.settingsRevision || unavailable(status, session.offer.kind))) {
        session.offer = null;
        message = '兑换条件已更新，请重新选择。';
      }
      renderShop(session);
    }
    notify(session, message);
    if (command.op === 'status' && session.dialog.contains(document.activeElement) && document.activeElement.matches('input, select')) return;
    const focus = source && source.isConnected && !source.disabled ? source : session.dialog.querySelector('[role="status"]');
    focus.focus({ preventScroll: true });
  }

  function checkRules(form, settings) {
    let field, message;
    if (settings.maxMinutes < settings.freeMinutes) {
      field = form.elements.maxMinutes; message = '每日总上限须大于或等于免费时长。';
    } else {
      for (const key of ['weekday', 'weekend']) {
        if (settings[key] && settings[key].end <= settings[key].start) {
          field = form.elements.namedItem(key + 'End'); message = '结束时间须晚于同一天的开始时间。'; break;
        }
      }
    }
    if (!field) return true;
    field.setCustomValidity(message);
    field.focus(); field.reportValidity();
    return false;
  }

  function change(session, event) {
    const field = event.target, form = field.form;
    if (!form) return;
    if (form.id === 'grove-gift-form' && field.name === 'kind') {
      const amount = form.elements.amount;
      amount.max = field.value === 'time' ? 1440 : 100000;
      amount.nextElementSibling.textContent = field.value === 'time' ? '分钟' : '枚';
      form.querySelector('[data-grove-gift-note]').textContent = field.value === 'time' ? '赠送的时间存入时间银行，积分余额保持不变。' : '赠送的金币在下次进入小院时到账，积分余额保持不变。';
    }
    if (form.id !== 'grove-settings-form') return;
    for (const input of form.querySelectorAll('input:invalid')) input.setCustomValidity('');
    for (const key of ['weekday', 'weekend']) {
      const range = form.querySelector('[data-period="' + key + '"]');
      range.disabled = range.hidden = form.elements.namedItem(key + 'Mode').value === 'all';
    }
    session.dirty = JSON.stringify(readSettings(form)) !== session.base;
    updateFooter(session);
  }

  function returnToShop(session) {
    const kind = session.offer.kind;
    session.offer = null;
    renderShop(session);
    (session.dialog.querySelector('[data-grove-act="choose"][data-kind="' + kind + '"]:enabled') || session.dialog.querySelector('[data-grove-act="close"]')).focus();
  }

  function click(session, event) {
    if (current !== session) return;
    const source = event.target.closest('button');
    if (!source || !session.dialog.contains(source)) return;
    if (source.dataset.groveAct === 'close') { dismiss(true); return; }
    if (session.busy) return;
    if (source.dataset.groveTab) { notify(session, ''); showTab(session, source.dataset.groveTab); return; }
    const op = source.dataset.groveAct;
    if (!op) return;
    notify(session, '');
    switch (op) {
      case 'refresh': send(session, { op: 'status' }, source); break;
      case 'reload':
        installSettings(session); updateFooter(session); notify(session, '已载入最新设置。');
        session.dialog.querySelector('[data-grove-rules] input').focus(); break;
      case 'choose':
        if (unavailable(session.status, source.dataset.kind)) return;
        session.offer = { kind: source.dataset.kind, revision: session.status.settingsRevision };
        renderShop(session); session.dialog.querySelector('[data-grove-confirm-title]').focus(); break;
      case 'back': returnToShop(session); break;
      case 'exchange':
        if (session.offer) send(session, { op, kind: session.offer.kind, settingsRevision: session.offer.revision }, source);
        break;
      case 'approve': case 'reject': case 'cancel':
        send(session, { op, requestId: source.dataset.requestId }, source); break;
    }
  }

  function submitForm(session, event) {
    event.preventDefault(); event.stopPropagation();
    const form = event.target;
    if (session.busy || !form.reportValidity()) return;
    const source = event.submitter || session.dialog.querySelector('button[form="' + form.id + '"], #' + form.id + ' button[type="submit"]');
    if (form.id === 'grove-settings-form' && session.dirty && session.revision === session.status.settingsRevision) {
      const settings = readSettings(form);
      if (checkRules(form, settings)) send(session, { op: 'configure', settingsRevision: session.revision, settings }, source);
    } else if (form.id === 'grove-gift-form') {
      send(session, { op: 'gift', kind: form.elements.kind.value, amount: form.elements.amount.valueAsNumber }, source);
    }
  }

  function dismiss(restore) {
    const session = current;
    if (!session) return;
    current = null;
    if (session.dialog.open) session.dialog.close();
    session.dialog.remove();
    if (!restore) return;
    let trigger = session.trigger;
    if (trigger && !trigger.isConnected && session.triggerAction) {
      trigger = Array.from(document.querySelectorAll('[data-action]')).find(el => el.dataset.action === session.triggerAction && el.dataset.id === session.triggerId);
    }
    if (trigger && trigger.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true });
  }

  function open(mode, status, submit, tab) {
    dismiss(false);
    const parent = mode === 'parent', d = document.createElement('dialog');
    d.className = 'grove-dialog ' + (parent ? 'grove-parent' : 'grove-shop');
    d.setAttribute('aria-labelledby', 'grove-dialog-title grove-dialog-subtitle');
    d.setAttribute('data-grove-dialog', mode);
    d.innerHTML = '<header class="grove-dialog-header"><span class="grove-brand">' + icon('leaf') + '</span><div class="grove-title"><h2 id="grove-dialog-title">' +
      escape(status.title) + '</h2><p id="grove-dialog-subtitle">' + (parent ? '家庭游戏管理' : '游戏兑换') + '</p></div>' +
      '<button type="button" class="grove-icon-button grove-refresh" data-grove-act="refresh" aria-label="刷新游戏状态">' + icon('refresh') + '<span>刷新</span></button>' +
      '<button type="button" class="grove-icon-button" data-grove-act="close" autofocus aria-label="关闭">' + icon('close') + '</button></header>' +
      (parent ? '<nav class="grove-tabs" aria-label="游戏管理"><button type="button" data-grove-tab="rules">游戏设置</button>' +
        '<button type="button" data-grove-tab="family">申请与赠送<span data-grove-count></span></button></nav>' : '') +
      '<p class="grove-feedback" role="status" aria-atomic="true" tabindex="-1"></p><p class="grove-feedback grove-error" role="alert" tabindex="-1"></p>' +
      '<div class="grove-scroll">' + (parent ? '<div data-grove-rules></div><div data-grove-family hidden><div data-grove-family-status></div>' + giftForm() + '</div>' :
        '<div data-grove-shop></div>') + '</div>' +
      (parent ? '<footer class="grove-footer"><p data-grove-save-note></p>' + actionButton('reload', '放弃改动并载入最新设置') +
        '<button type="submit" class="grove-primary" data-grove-save form="grove-settings-form" disabled>保存规则</button></footer>' : '');
    const trigger = document.activeElement && document.activeElement !== document.body ? document.activeElement :
      document.querySelector('[data-action="' + (parent ? tab === 'family' ? 'grove-review' : 'grove-manage' : 'grove-shop') + '"]');
    const session = { mode, status, submit, dialog: d, trigger, triggerAction: trigger && trigger.dataset.action, triggerId: trigger && trigger.dataset.id,
      offer: null, busy: false };
    current = session;
    if (parent) { renderParent(session, false); showTab(session, tab === 'family' ? 'family' : 'rules'); } else renderShop(session);
    d.addEventListener('click', event => click(session, event));
    d.addEventListener('input', event => { event.stopPropagation(); change(session, event); });
    d.addEventListener('change', event => { event.stopPropagation(); change(session, event); });
    d.addEventListener('submit', event => submitForm(session, event));
    d.addEventListener('keydown', event => event.stopPropagation());
    d.addEventListener('cancel', event => {
      event.preventDefault();
      if (session.offer && !session.busy) returnToShop(session); else dismiss(true);
    });
    d.addEventListener('close', () => { if (current === session) dismiss(true); });
    document.body.appendChild(d);
    d.showModal();
  }

  root.FamilyGamesUI = { card, open, close: () => dismiss(false), active: () => !!current };
})(window);
