'use strict';

const { Worker } = require('node:worker_threads');
const { once } = require('node:events');

const DAY = 24 * 60 * 60 * 1000;
const SHANGHAI_OFFSET = 8 * 60 * 60 * 1000;
const RETRY_DELAY = 15 * 60 * 1000;

async function runBackupWorker(databasePath) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'SQLITE_FILE') delete env[key];
  }
  env.SQLITE_FILE = databasePath;
  const worker = new Worker(require.resolve('./daily-backup.cjs'), { env });
  const [code] = await once(worker, 'exit');
  if (code !== 0) throw new Error('Daily backup worker failed');
}

function startDailyBackups({ databasePath, reportError, runBackup = runBackupWorker }) {
  let closed = false;
  let timer;
  let running;

  function schedule(delay, target) {
    if (!closed) timer = setTimeout(() => start(target), delay).unref();
  }

  async function check() {
    const started = Date.now();
    const nextMidnight = started + DAY - ((started + SHANGHAI_OFFSET) % DAY);
    try {
      await runBackup(databasePath);
      schedule(Math.max(0, nextMidnight - Date.now()), nextMidnight);
    } catch {
      reportError('DAILY_BACKUP_FAILED');
      schedule(RETRY_DELAY, Date.now() + RETRY_DELAY);
    }
  }

  function start(target) {
    const now = Date.now();
    if (target !== undefined && now < target) {
      schedule(Math.min(DAY, target - now), target);
      return;
    }
    running = check();
  }
  start();
  return async function stopDailyBackups() {
    closed = true;
    clearTimeout(timer);
    await running;
  };
}

module.exports = { startDailyBackups };
