'use strict';
const S = require('./security.cjs');
const MINUTE = 60000;
const DAY = 1440 * MINUTE;

function defaults() {
  return {
    enabled: true, freeMinutes: 15, maxMinutes: 30, sessionMinutes: 15, approval: false, weekday: null, weekend: null,
    time: { enabled: true, points: 5, amount: 5, limit: 3 },
    coins: { enabled: true, points: 2, amount: 10, limit: 5 }
  };
}
function check(ok, message = '请检查游戏设置') {
  if (!ok) S.fail(400, 'VALIDATION_ERROR', message);
}
function exact(value, names) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name)));
}
function integer(n, max, min = 1) {
  check(Number.isSafeInteger(n) && n >= min && n <= max, `请填写 ${min} 至 ${max} 之间的整数`);
}
function validateSettings(value) {
  exact(value, Object.keys(defaults()));
  check(typeof value.enabled === 'boolean' && typeof value.approval === 'boolean');
  integer(value.maxMinutes, 1440);
  integer(value.sessionMinutes, 1440);
  integer(value.freeMinutes, value.maxMinutes, 0);
  for (const key of ['weekday', 'weekend']) {
    const period = value[key];
    if (period === null) continue;
    exact(period, ['start', 'end']);
    const time = t => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
    check(time(period.start) && time(period.end) && period.start < period.end, '结束时间必须晚于开始时间');
  }
  for (const key of ['time', 'coins']) {
    const offer = value[key];
    exact(offer, ['enabled', 'points', 'amount', 'limit']);
    check(typeof offer.enabled === 'boolean');
    integer(offer.points, 100000);
    integer(offer.amount, key === 'time' ? 1440 : 100000);
    integer(offer.limit, 100);
  }
}

// Old rows predate the per-session setting. Fill only missing settings from
// the current defaults so existing families keep their rules and can be saved
// by the normal configure flow.
function normalizeSettings(value) {
  const base = defaults();
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const maxMinutes = Number.isSafeInteger(source.maxMinutes) && source.maxMinutes >= 1 ? source.maxMinutes : base.maxMinutes;
  const sessionMinutes = Number.isSafeInteger(source.sessionMinutes) && source.sessionMinutes >= 1
    ? Math.min(source.sessionMinutes, 1440) : base.sessionMinutes;
  return {
    ...base,
    ...source,
    maxMinutes,
    sessionMinutes,
    time: { ...base.time, ...(source.time || {}) },
    coins: { ...base.coins, ...(source.coins || {}) }
  };
}

// Same Shanghai day as TTJF. The game's own dates advance independently.
function calendar(now) {
  const local = new Date(now + 8 * 3600000);
  return { day: local.toISOString().slice(0, 10), weekend: [0, 6].includes(local.getUTCDay()),
    elapsed: +local % DAY };
}
function periodMs(value) { return (+value.slice(0, 2) * 60 + +value.slice(3)) * MINUTE; }
function sessionRemaining(row) {
  const used = row.active && Number.isSafeInteger(row.active.sessionUsedMs) ? row.active.sessionUsedMs : 0;
  return Math.max(0, row.settings.sessionMinutes * MINUTE - used);
}
function allowance(row, now) {
  const { settings, wallet } = row;
  const date = calendar(now);
  const period = settings[date.weekend ? 'weekend' : 'weekday'];
  const free = Math.max(0, settings.freeMinutes * MINUTE - wallet.freeUsedMs);
  const remainingMs = Math.max(0, Math.min(free + wallet.bankMs, settings.maxMinutes * MINUTE - wallet.usedMs));
  let blockedReason = '';
  if (!settings.enabled) blockedReason = '家长已暂停游戏';
  else if (period && (date.elapsed < periodMs(period.start) || date.elapsed >= periodMs(period.end))) {
    blockedReason = '今天的开放时间为 ' + period.start + '–' + period.end;
  } else if (!remainingMs) blockedReason = wallet.usedMs >= settings.maxMinutes * MINUTE
    ? '已达到今天的游戏上限' : '今天的游戏时间已用完';
  const openMs = blockedReason ? 0 : Math.min(remainingMs, (period ? periodMs(period.end) : DAY) - date.elapsed);
  return { remainingMs, openMs, blockedReason };
}

// A device can consume only the short interval previously authorized by a
// pulse. A crash cannot spend the whole bank or run a timer into the next day.
function settle(row, now) {
  const { active, wallet, settings } = row;
  if (active && active.started) {
    const end = Math.min(now, active.until);
    const used = Number.isSafeInteger(active.sessionUsedMs) ? active.sessionUsedMs : 0;
    const elapsed = Math.max(0, end - active.last);
    const delta = Math.min(elapsed, Math.max(0, settings.sessionMinutes * MINUTE - used));
    const free = Math.min(delta, Math.max(0, settings.freeMinutes * MINUTE - wallet.freeUsedMs));
    wallet.freeUsedMs += free;
    wallet.usedMs += delta;
    wallet.bankMs -= delta - free;
    active.sessionUsedMs = (Number.isSafeInteger(active.sessionUsedMs) ? active.sessionUsedMs : 0) + delta;
    active.last += delta;
    if (delta < elapsed) active.until = active.last;
    if (wallet.bankMs < 0) throw new Error('Game time underflow');
  }
  const day = calendar(now).day;
  if (day !== wallet.day) {
    wallet.day = day;
    wallet.usedMs = wallet.freeUsedMs = 0;
    wallet.counts = { time: 0, coins: 0 };
  }
}
module.exports = { defaults, normalizeSettings, validateSettings, allowance, sessionRemaining, settle, MINUTE, exact, integer, check };
