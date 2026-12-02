'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startDailyBackups } = require('../saas/backup-schedule.cjs');

const flush = () => new Promise(resolve => setImmediate(resolve));

test('the running service checks on startup, at Shanghai midnight and after a failed attempt', async t => {
  const minute = 60000;
  const beforeMidnight = Date.parse('2026-12-01T15:59:00Z');
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: beforeMidnight });
  const attempts = [], errors = [];
  let fail = false;
  const stop = startDailyBackups({
    databasePath: 'test.sqlite',
    runBackup: async databasePath => {
      assert.equal(databasePath, 'test.sqlite');
      attempts.push(Date.now());
      if (fail) throw new Error('disk full');
    },
    reportError: error => errors.push(error)
  });
  await flush();
  fail = true;
  t.mock.timers.tick(minute);
  await flush();
  assert.deepEqual(errors, ['DAILY_BACKUP_FAILED']);
  fail = false;
  t.mock.timers.tick(15 * minute);
  await flush();
  assert.deepEqual(attempts, [beforeMidnight, beforeMidnight + minute, beforeMidnight + 16 * minute]);
  t.mock.timers.tick((24 * 60 - 15) * minute);
  await flush();
  assert.equal(attempts[3], Date.parse('2026-12-02T16:00:00Z'));
  await stop();
  t.mock.timers.tick(2 * 24 * 60 * minute);
  assert.equal(attempts.length, 4);
});

test('a long backup finishes before shutdown and no second job starts', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let finish;
  let attempts = 0;
  const stop = startDailyBackups({
    runBackup: () => { attempts++; return new Promise(resolve => { finish = resolve; }); },
    reportError: assert.fail
  });
  t.mock.timers.tick(48 * 60 * 60 * 1000);
  let stopped = false;
  const closing = stop().then(() => { stopped = true; });
  await flush();
  assert.equal(stopped, false);
  finish();
  await closing;
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  assert.equal(attempts, 1);
});
