'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { defaults, validateSettings, allowance, sessionRemaining, settle, MINUTE } = require('../saas/game-time.cjs');

test('time windows use Shanghai weekdays, exclusive end and no device or game calendar', () => {
  const row = { settings: defaults(), wallet: { bankMs: 0 } };
  row.settings.weekday = { start: '18:00', end: '20:00' };
  row.settings.weekend = { start: '09:00', end: '11:00' };
  validateSettings(row.settings);
  function view(stamp) {
    const now = Date.parse(stamp + '+08:00');
    settle(row, now);
    return allowance(row, now);
  }
  assert.equal(view('2026-12-18T17:59:59').openMs, 0);
  assert.equal(view('2026-12-18T18:00:00').openMs, 15 * MINUTE);
  assert.equal(view('2026-12-18T19:59:57').openMs, 3000);
  assert.equal(view('2026-12-18T20:00:00').openMs, 0);
  assert.equal(view('2026-12-19T09:00:00').openMs, 15 * MINUTE);
  assert.equal(view('2026-12-19T18:00:00').openMs, 0);
  assert.equal(row.settings.sessionMinutes, 15);
  for (const patch of [{maxMinutes:14},{sessionMinutes:0},{sessionMinutes:1441},{freeMinutes:-1},{approval:'false'},{unknown:true},
    {weekday:{start:'09:00',end:'09:00'}},{weekend:{start:'08:00',end:'24:99'}},
    {coins:{...row.settings.coins, points:0}}, {time:{...row.settings.time, limit:1.5}}]) {
    assert.throws(() => validateSettings({ ...row.settings, ...patch }), {code:'VALIDATION_ERROR'});
  }
});

test('per-session allowance follows active play and never exceeds the configured session cap', () => {
  const row = { settings: { ...defaults(), sessionMinutes: 1 }, wallet: { bankMs: 0, freeUsedMs: 0, usedMs: 0 }, active: { started: true, sessionUsedMs: 30 * 1000, last: 30 * 1000, until: 90 * 1000 } };
  assert.equal(sessionRemaining(row), 30 * 1000);
  settle(row, 45 * 1000);
  assert.equal(row.active.sessionUsedMs, 45 * 1000);
  assert.equal(sessionRemaining(row), 15 * 1000);
  settle(row, 75 * 1000);
  assert.equal(row.active.sessionUsedMs, 60 * 1000);
  assert.equal(sessionRemaining(row), 0);
});

test('a lost pulse spends free time first, then only the leased bank time, once, even across midnight', () => {
  const now = Date.parse('2026-12-18T23:59:48+08:00');
  const row = { settings: defaults(), wallet: { bankMs: 20 * MINUTE } };
  settle(row, now);
  assert.equal(allowance(row, now).remainingMs, 30 * MINUTE);
  row.wallet.freeUsedMs = row.wallet.usedMs = 15 * MINUTE - 4000;
  row.active = { started: true, last: now, until: now + allowance(row, now).openMs };
  settle(row, now + 5000);
  assert.equal(row.wallet.bankMs, 20 * MINUTE - 1000);
  settle(row, now + 5000);
  assert.equal(row.wallet.freeUsedMs, 15 * MINUTE);
  row.wallet.counts.coins = 5;
  settle(row, now + MINUTE);
  assert.equal(row.wallet.bankMs, 20 * MINUTE - 8000);
  assert.equal(row.wallet.usedMs, 0);
  assert.equal(row.wallet.counts.coins, 0);
  assert.equal(allowance(row, now + MINUTE).remainingMs, 30 * MINUTE);
});
