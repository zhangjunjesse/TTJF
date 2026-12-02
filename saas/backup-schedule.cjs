'use strict';

const { Worker } = require('node:worker_threads');
const { once } = require('node:events');

const DAY = 24 * 60 * 60 * 1000;
const SHANGHAI_OFFSET = 8 * 60 * 60 * 1000;
const RETRY_DELAY = 15 * 60 * 1000;

async function runBackupWorker(databasePath) {
  const worker = new Worker(require.resolve('./daily-backup.cjs'), {
    env: { ...process.env, SQLITE_FILE: databasePath }
  });
  const [code] = await once(worker, 'exit');
  if (code !== 0) throw new Error('Daily backup worker failed');
}

function startDailyBackups({ databasePath, reportError, runBackup = runBackupWorker }) {
  let closed = false;
  let timer;
  let running;

  async function check() {
    const started = Date.now();
    const nextMidnight = started + DAY - ((started + SHANGHAI_OFFSET) % DAY);
    let delay;
    try {
      await runBackup(databasePath);
      delay = Math.max(0, nextMidnight - Date.now());
    } catch {
      reportError('DAILY_BACKUP_FAILED');
      delay = RETRY_DELAY;
    }
    if (!closed) timer = setTimeout(start, delay).unref();
  }

  function start() { running = check(); }
  start();
  return async function stopDailyBackups() {
    closed = true;
    clearTimeout(timer);
    await running;
  };
}

module.exports = { startDailyBackups };
