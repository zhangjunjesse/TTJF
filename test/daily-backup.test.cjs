'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const H = require('../saas/testing.cjs');
const { createDatabase } = require('../saas/sqlite.cjs');
const { dailyBackup } = require('../saas/daily-backup.cjs');
const { startDailyBackups } = require('../saas/backup-schedule.cjs');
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

test('daily backup completes alongside active write transactions without locking HTTP requests and restores consistently', async t => {
  const f = await H.fixture(t);
  const owner = await H.family(f, await H.register(f, 'concurrent-owner@example.test'));
  await H.setup(f, owner);
  assert.equal((await H.request(f.server, 'POST', '/api/parent/device', { enabled: true, credential: H.PIN }, owner)).status, 200);
  const initialAction = H.credit('concurrent-initial', 10);
  const initialRes = await H.request(f.server, 'POST', '/api/action', { revision: 2, action: initialAction }, owner);
  assert.equal(initialRes.status, 200);

  // 1) A write transaction holding BEGIN IMMEDIATE must not block read-only dailyBackup.
  let releaseTx;
  let enteredTx;
  const txEntered = new Promise(resolve => { enteredTx = resolve; });
  const txGate = new Promise(resolve => { releaseTx = resolve; });
  const heldTx = f.database.transaction(async client => {
    await client.query('SELECT count(*) FROM saas_families');
    enteredTx();
    await txGate;
  });
  await txEntered;
  const txDayBackup = await dailyBackup({ databasePath: f.databasePath, now: new Date('2026-12-03T10:00:00Z') });
  releaseTx();
  await heldTx;
  assert.equal(txDayBackup.status, 'created');

  // 2) Concurrent HTTP writes and background Worker backup both succeed without 503 or lock timeouts.
  const errors = [];
  const previousLower = process.env.sqlite_file;
  const previousDir = process.env.SQLITE_BACKUP_DIR;
  process.env.sqlite_file = path.join(path.dirname(f.databasePath), 'wrong-case-ignored.sqlite');
  process.env.SQLITE_BACKUP_DIR = '   ';
  let revision = initialRes.body.revision;
  let backupDone = false;
  const stopWorker = startDailyBackups({
    databasePath: f.databasePath,
    reportError: code => errors.push(code)
  });
  try {
    const writes = (async () => {
      for (let i = 1; i <= 15 || !backupDone; i++) {
        if (i > 40) break;
        const res = await H.request(f.server, 'POST', '/api/action', {
          revision,
          action: H.credit('concurrent-step-' + i, 5)
        }, owner);
        assert.equal(res.status, 200, 'HTTP write must not return 503 during live backup');
        revision = res.body.revision;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    })();
    const directBackup = dailyBackup({ databasePath: f.databasePath, now: new Date('2026-12-04T10:00:00Z') })
      .finally(() => { backupDone = true; });
    const [saved] = await Promise.all([directBackup, writes]);
    assert.equal(saved.status, 'created');
    assert.deepEqual(fs.readdirSync(path.dirname(saved.output)).filter(name => name.startsWith('.stage-')), []);

    await f.server.closeSaas();
    const recoveredPath = path.join(path.dirname(f.databasePath), 'concurrent-recovered.sqlite');
    await restoreDatabase({ source: saved.output, output: recoveredPath, appStopped: true });
    const recoveredDb = await createDatabase({ databasePath: recoveredPath, mustExist: true });
    try {
      const server = await f.start({ database: recoveredDb });
      try {
        const fresh = { ...await H.login(f, owner.email, H.PASSWORD, server), familyId: owner.familyId };
        const state = await H.request(server, 'GET', '/api/state', undefined, fresh);
        assert.equal(state.status, 200);
        assert.ok(state.body.revision >= initialRes.body.revision);
        assert.ok(state.body.revision <= revision);
        assert.equal(state.body.state.points[0].reason, '主动分享故事');
        assert.equal(state.body.state.points.length, state.body.revision - 2);
      } finally { await server.closeSaas(); }
    } finally { await recoveredDb.close(); }
  } finally {
    await stopWorker();
    if (previousLower === undefined) delete process.env.sqlite_file;
    else process.env.sqlite_file = previousLower;
    if (previousDir === undefined) delete process.env.SQLITE_BACKUP_DIR;
    else process.env.SQLITE_BACKUP_DIR = previousDir;
  }
  assert.deepEqual(errors, []);
});

test('backupDir rejects blank and unsafe paths while blank SQLITE_BACKUP_DIR env falls back to default', async t => {
  const f = await H.fixture(t);
  for (const invalidDir of ['   ', '', 'file:unsafe-backup', 'assets/backups', '../outside-backups', 'bad\0dir']) {
    await assert.rejects(
      dailyBackup({ databasePath: f.databasePath, backupDir: invalidDir }),
      /backup directory|private|absolute|assets/i
    );
  }

  for (const blankEnv of ['', '   ']) {
    const result = spawnSync(process.execPath, [path.resolve(__dirname, '..', 'saas', 'daily-backup.cjs')], {
      env: { ...process.env, SQLITE_FILE: f.databasePath, SQLITE_BACKUP_DIR: blankEnv },
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.status, blankEnv === '' ? 'created' : 'current');
    const expectedRoot = path.join(path.dirname(f.databasePath), 'backups');
    const rel = path.relative(expectedRoot, parsed.output);
    assert.ok(rel && !rel.startsWith('..') && !path.isAbsolute(rel), 'blank SQLITE_BACKUP_DIR should fall back to default backups dir');
  }
});
