'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../saas/testing.cjs');
const { createDatabase } = require('../saas/sqlite.cjs');
const { dailyBackup } = require('../saas/daily-backup.cjs');
const { restoreDatabase } = require('../tools/saas-db.cjs');

test('daily backup of a live family restores the owner, ledger and award receipt', async t => {
  const f = await H.fixture(t);
  const owner = await H.family(f, await H.register(f, 'daily-owner@example.test'));
  await H.setup(f, owner);
  const action = H.credit('daily-backup-reading', 19);
  const grant = await H.grant(f, owner, action);
  const awarded = await H.request(f.server, 'POST', '/api/action', { revision: 2, action, grant }, owner);
  assert.equal(awarded.status, 200);
  const before = await H.request(f.server, 'GET', '/api/state', undefined, owner);
  assert.equal(before.status, 200);
  const saved = await dailyBackup({ databasePath: f.databasePath, now: new Date('2026-12-01T15:59:59Z') });
  assert.equal(saved.status, 'created');
  const directory = path.dirname(f.databasePath);
  const relative = path.relative(path.join(directory, 'backups'), saved.output);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));

  await f.server.closeSaas();
  const output = path.join(directory, 'recovered.sqlite');
  await restoreDatabase({ source: saved.output, output, appStopped: true });
  const database = await createDatabase({ databasePath: output, mustExist: true });
  try {
    const server = await f.start({ database });
    try {
      assert.equal((await H.request(server, 'GET', '/api/state', undefined, owner)).status, 401);
      const fresh = { ...await H.login(f, owner.email, H.PASSWORD, server), familyId: owner.familyId };
      const restored = await H.request(server, 'GET', '/api/state', undefined, fresh);
      assert.equal(restored.status, 200);
      assert.equal(restored.body.familyId, owner.familyId);
      assert.deepEqual(restored.body.state, before.body.state);
      const replay = await H.request(server, 'POST', '/api/action', { revision: 3, action }, fresh);
      assert.equal(replay.status, 200);
      assert.equal(replay.body.revision, 3);
    } finally { await server.closeSaas(); }
  } finally { await database.close(); }
});

test('concurrent attempts and restarts share one copy until Shanghai midnight', async t => {
  const f = await H.fixture(t);
  const save = utc => dailyBackup({ databasePath: f.databasePath, now: new Date(utc) });
  const results = await Promise.all(Array.from({ length: 3 }, () => save('2026-12-01T15:59:59Z')));
  assert.deepEqual(results.map(result => result.status).sort(), ['created', 'current', 'current']);
  assert.equal(new Set(results.map(result => result.output)).size, 1);
  const first = results[0].output;
  const bytes = fs.readFileSync(first);
  const next = await save('2026-12-01T16:00:00Z');
  assert.equal(next.status, 'created');
  assert.notEqual(next.output, first);
  const same = await save('2026-12-02T00:00:00Z');
  assert.equal(same.status, 'current');
  assert.equal(same.output, next.output);
  assert.deepEqual(fs.readFileSync(first), bytes);
});

test('retention counts seven successful dates per database and only prunes after success', async t => {
  const f = await H.fixture(t);
  const other = await H.fixture(t);
  const backupDir = path.join(path.dirname(f.databasePath), 'shared-private');
  const save = (day, databasePath = f.databasePath) => dailyBackup({
    databasePath, backupDir, now: new Date(Date.UTC(2026, 10, day, 4))
  });
  const outputs = [];
  for (const day of [1, 3, 5, 8, 13, 18, 25]) {
    const saved = await save(day);
    assert.equal(saved.status, 'created');
    outputs.push(saved.output);
  }
  const sibling = await save(1, other.databasePath);
  assert.equal(sibling.status, 'created');
  assert.notEqual(sibling.output, outputs[0]);
  const siblingBytes = fs.readFileSync(sibling.output);
  const manual = path.join(path.dirname(outputs[0]), 'operator-snapshot.sqlite');
  fs.writeFileSync(manual, 'manual backup', { flag: 'wx' });

  await f.database.query('CREATE TRIGGER unexpected_trigger AFTER DELETE ON saas_sessions BEGIN SELECT 1; END');
  await assert.rejects(save(30));
  assert.ok(outputs.every(file => fs.existsSync(file)));
  await f.database.query('DROP TRIGGER unexpected_trigger');
  const retry = await save(30);
  assert.equal(retry.status, 'created');
  assert.ok(fs.existsSync(retry.output));
  assert.equal(fs.existsSync(outputs[0]), false);
  assert.ok(outputs.slice(1).every(file => fs.existsSync(file)));
  assert.deepEqual(fs.readFileSync(sibling.output), siblingBytes);
  assert.equal(fs.readFileSync(manual, 'utf8'), 'manual backup');
});

test('a damaged date cannot displace any of the seven restorable snapshots', async t => {
  const f = await H.fixture(t);
  const save = async day => (await dailyBackup({
    databasePath: f.databasePath, now: new Date(Date.UTC(2026, 10, day, 4))
  })).output;
  const good = [];
  for (let day = 1; day <= 6; day++) good.push(await save(day));
  const damaged = await save(7);
  fs.truncateSync(damaged, 512);
  const bytes = fs.readFileSync(damaged);
  good.push(await save(8));
  for (const source of good) {
    assert.ok(fs.existsSync(source), path.basename(source));
    const output = path.join(path.dirname(f.databasePath), 'restored-' + path.basename(source));
    await restoreDatabase({ source, output, appStopped: true });
  }
  await save(9);
  assert.equal(fs.existsSync(good[0]), false);
  assert.ok(good.slice(1).every(file => fs.existsSync(file)));
  assert.deepEqual(fs.readFileSync(damaged), bytes);
});

test('retention leaves unverified old files and linked paths alone on restart', async t => {
  const f = await H.fixture(t);
  const save = day => dailyBackup({ databasePath: f.databasePath, now: new Date(Date.UTC(2026, 10, day, 4)) });
  const first = await save(2);
  const dated = day => path.join(path.dirname(first.output), '2026-11-' + day + '.sqlite');
  fs.writeFileSync(dated('01'), 'damaged');
  fs.linkSync(f.databasePath, dated('03'));
  const manual = path.join(path.dirname(f.databasePath), 'manual.sqlite');
  fs.copyFileSync(first.output, manual);
  fs.linkSync(manual, dated('04'));
  fs.mkdirSync(dated('05'));
  for (let day = 6; day <= 11; day++) await save(day);
  assert.equal((await save(11)).status, 'current');
  assert.ok(fs.existsSync(first.output));
  assert.equal(fs.readFileSync(dated('01'), 'utf8'), 'damaged');
  assert.equal(fs.statSync(dated('03')).ino, fs.statSync(f.databasePath).ino);
  assert.equal(fs.statSync(dated('04')).ino, fs.statSync(manual).ino);
  assert.ok(fs.statSync(dated('05')).isDirectory());
});

test('interrupted staging is reclaimed before a retry needs disk space, including after PID reuse', async t => {
  const f = await H.fixture(t);
  const yesterday = await dailyBackup({ databasePath: f.databasePath, now: new Date('2026-12-01T00:00:00Z') });
  const dir = path.dirname(yesterday.output);
  const processStart = Math.trunc(performance.timeOrigin);
  const stage = origin => path.join(dir, '.stage-' + process.pid + '-' + origin + '-' + 'a'.repeat(32) + '.sqlite');
  const abandoned = stage(processStart - 10000), active = stage(processStart);
  for (const file of [abandoned, abandoned + '-journal', active]) fs.writeFileSync(file, 'stage');
  await f.database.query('CREATE TRIGGER unexpected_trigger AFTER DELETE ON saas_sessions BEGIN SELECT 1; END');
  await assert.rejects(dailyBackup({ databasePath: f.databasePath, now: new Date('2026-12-02T00:00:00Z') }));
  assert.equal(fs.existsSync(abandoned), false);
  assert.equal(fs.existsSync(abandoned + '-journal'), false);
  assert.equal(fs.readFileSync(active, 'utf8'), 'stage');
  assert.ok(fs.existsSync(yesterday.output));
});

test('service shutdown closes the HTTP listener and finishes its first snapshot', async t => {
  const f = await H.fixture(t);
  const dir = path.join(path.dirname(f.databasePath), 'shutdown-backups');
  const previousDir = process.env.SQLITE_BACKUP_DIR;
  process.env.SQLITE_BACKUP_DIR = dir;
  try {
    const server = await f.start({ dailyBackups: true });
    const closing = server.closeSaas();
    assert.equal(server.listening, false);
    await closing;
    const files = fs.readdirSync(dir, { recursive: true }).filter(name => name.endsWith('.sqlite'));
    assert.equal(files.length, 1);
    await restoreDatabase({ source: path.join(dir, files[0]), output: path.join(path.dirname(dir), 'shutdown-restored.sqlite'), appStopped: true });
  } finally {
    if (previousDir === undefined) delete process.env.SQLITE_BACKUP_DIR;
    else process.env.SQLITE_BACKUP_DIR = previousDir;
  }
});
