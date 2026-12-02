'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { dateKey } = require('../model.js');
const { resolveDatabasePath } = require('./sqlite.cjs');
const { backupDatabase, validateBackupFile } = require('../tools/saas-db.cjs');

const KEEP = 7;
const samePath = (left, right) => path.relative(left, right) === '';
const processStart = Math.trunc(performance.timeOrigin);
const stagePattern = /^\.stage-([1-9]\d{0,9})-(\d{13})-[0-9a-f]{32}\.sqlite(?:-journal|-wal|-shm)?$/;

function snapshotDirectory(root, source) {
  if (typeof root !== 'string' || !root.trim() || root.includes('\0') ||
      (/^[a-z][a-z\d+.-]*:/i.test(root) && !/^[a-z]:[\\/]/i.test(root))) {
    throw new Error('Choose a private SQLite backup directory.');
  }
  // Resolve a child even when the directory does not exist. This applies the
  // same repository and symlink restrictions as the database before mkdir.
  const probe = '.location-' + crypto.randomUUID();
  const canonicalRoot = path.dirname(resolveDatabasePath(path.join(root, probe)));
  const key = process.platform === 'win32' ? source.toLowerCase() : source;
  const namespace = 'ttjf-' + crypto.createHash('sha256').update(key).digest('hex').slice(0, 24);
  const dir = path.join(canonicalRoot, namespace);
  const checked = resolveDatabasePath(path.join(dir, probe));
  if (!samePath(path.dirname(checked), dir)) throw new Error('Snapshot namespace must be a private directory of its own.');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function requireDirectory(dir) {
  if (!samePath(fs.realpathSync(dir), dir) || !fs.lstatSync(dir).isDirectory()) {
    throw new Error('Snapshot directory changed during backup.');
  }
}

function removeRegular(file, source) {
  requireDirectory(path.dirname(file));
  if (samePath(file, source) || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  if (!samePath(resolveDatabasePath(file), file)) throw new Error('Snapshot location changed.');
  try { fs.unlinkSync(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function obsoleteStage(name) {
  const match = stagePattern.exec(name);
  if (!match) return false;
  if (Number(match[1]) === process.pid) return Number(match[2]) !== processStart;
  try { process.kill(Number(match[1]), 0); }
  catch (error) { return error.code === 'ESRCH'; }
  return false;
}

function completedDay(name) {
  const match = /^(\d{4}-\d{2}-\d{2})\.sqlite$/.exec(name);
  if (!match) return;
  try { return dateKey(match[1], 'Asia/Shanghai'); } catch { return; }
}

function cleanAbandonedStages(dir, source) {
  requireDirectory(dir);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && obsoleteStage(entry.name)) removeRegular(path.join(dir, entry.name), source);
  }
}

function prune(dir, source, today) {
  requireDirectory(dir);
  const days = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(dir, entry.name);
    if (samePath(file, source)) continue;
    const day = completedDay(entry.name);
    if (day && day <= today) days.push(day);
  }
  for (const day of days.sort().reverse().slice(KEEP)) removeRegular(path.join(dir, day + '.sqlite'), source);
}

async function checkExisting(output, source) {
  requireDirectory(path.dirname(output));
  const entry = fs.lstatSync(output, { throwIfNoEntry: false });
  if (!entry) return false;
  const live = fs.statSync(source, { bigint: true });
  const existing = fs.lstatSync(output, { bigint: true });
  if (!entry.isFile() || !samePath(resolveDatabasePath(output), output) ||
      (existing.dev === live.dev && existing.ino === live.ino)) throw new Error('Daily snapshot path is occupied.');
  await validateBackupFile(output, { allowOlder: true });
  return true;
}

async function dailyBackup({ databasePath, backupDir, now = new Date() } = {}) {
  const source = resolveDatabasePath(databasePath, { mustExist: true });
  const today = dateKey(now, 'Asia/Shanghai');
  const dir = snapshotDirectory(backupDir ?? path.join(path.dirname(source), 'backups'), source);
  const output = path.join(dir, today + '.sqlite');
  cleanAbandonedStages(dir, source);
  let status = 'current';
  if (!await checkExisting(output, source)) {
    const stage = path.join(dir, '.stage-' + process.pid + '-' + processStart + '-' + crypto.randomBytes(16).toString('hex') + '.sqlite');
    await backupDatabase({ databasePath: source, output: stage });
    try {
      requireDirectory(dir);
      try { fs.linkSync(stage, output); status = 'created'; }
      catch (error) {
        if (error.code !== 'EEXIST' || !await checkExisting(output, source)) throw error;
      }
    } finally { removeRegular(stage, source); }
  }
  // Make publication durable before expiring any older recovery point.
  if (process.platform !== 'win32') {
    const fd = fs.openSync(dir, 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
  prune(dir, source, today);
  return { status, output };
}

module.exports = { dailyBackup };
if (require.main === module) {
  const databasePath = process.env.SQLITE_FILE || path.resolve(__dirname, '..', 'data', 'ttjf.sqlite');
  dailyBackup({ databasePath, backupDir: process.env.SQLITE_BACKUP_DIR }).then(result => console.log(JSON.stringify(result))).catch(() => {
    console.error('Daily SQLite backup failed. Check the private paths, available disk space and database integrity.');
    process.exitCode = 1;
  });
}
