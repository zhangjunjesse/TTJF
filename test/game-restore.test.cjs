'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../saas/testing.cjs');
const { createDatabase } = require('../saas/sqlite.cjs');
const { defaults } = require('../saas/game-time.cjs');
const { backupDatabase, restoreDatabase } = require('../tools/saas-db.cjs');
const { useGameEngine } = require('./game-fixture.cjs');

test('restoring a family game releases the active device and preserves progress, time, pending orders and receipts', async t => {
  useGameEngine(t);
  const f = await H.fixture(t, { maintenanceIntervalMs: 0 });
  const parent = await H.family(f, await H.register(f, 'grove-restore@example.test'));
  const gameId = 'taoxi-grove';
  let server = f.server;
  async function childLogin() {
    const user = await H.login(f, parent.email, H.PASSWORD, server, { role: 'child' });
    return { ...user, familyId: parent.familyId };
  }
  async function game(user, command, expected = 200) {
    const result = await H.request(server, 'POST', '/api/family-game', { gameId, ...command }, user);
    assert.equal(result.status, expected, command.op + ' ' + (result.body.code || ''));
    return result.body;
  }

  const child = await childLogin();
  const credit = await H.request(server, 'POST', '/api/action', { revision: 1, action: H.credit('grove-restore-points', 20) }, parent);
  assert.equal(credit.status, 200);
  const purchase = { id: randomUUID(), op: 'exchange', kind: 'time', settingsRevision: 1 };
  await game(child, purchase);
  await game(parent, { id: randomUUID(), op: 'configure', settingsRevision: 1, settings: { ...defaults(), freeMinutes: 0, approval: true } });
  const playId = randomUUID();
  const first = await game(child, { op: 'start', playId });
  await game(child, { op: 'pulse', playId });
  f.clock.value += 2000;
  const progress = { ...first.state, name: '桃花溪' };
  const save = await game(child, { op: 'save', playId, saveRevision: first.saveRevision, state: progress });
  const request = { id: randomUUID(), op: 'exchange', kind: 'coins', settingsRevision: 2 };
  await game(child, request);
  await game(parent, { op: 'gift', id: randomUUID(), kind: 'coins', amount: 7 });
  const before = await game(child, { op: 'status' });
  assert.equal(before.pending[0].id, request.id);
  assert.equal(before.queuedCoins, 7);
  assert.equal(before.bankMs, 298000);
  assert.equal(before.counts.time, 1);
  assert.equal(before.availablePoints, 15);

  const controls = db => db.query('SELECT active FROM saas_game_controls WHERE family_id=$1', [parent.familyId]);
  const receipts = db => db.query('SELECT action_id,digest FROM saas_game_receipts WHERE family_id=$1 ORDER BY action_id', [parent.familyId]);
  assert.equal(JSON.parse((await controls(f.database)).rows[0].active).playId, playId);
  const receiptRows = (await receipts(f.database)).rows;
  const directory = path.dirname(f.databasePath), source = path.join(directory, 'game-backup.sqlite'), output = path.join(directory, 'game-restored.sqlite');
  await backupDatabase({ databasePath: f.databasePath, output: source });
  const snapshot = fs.readFileSync(source);
  await f.server.closeSaas();
  await restoreDatabase({ source, output, appStopped: true });
  assert.deepEqual(fs.readFileSync(source), snapshot);

  const restored = await createDatabase({ databasePath: output, mustExist: true });
  try {
    assert.ok((await controls(restored)).rows[0].active === null, 'the restored family has no active game device');
    assert.deepEqual((await receipts(restored)).rows, receiptRows);
    const stored = (await restored.query('SELECT revision,snapshot FROM saas_game_saves WHERE family_id=$1 AND game_id=$2', [parent.familyId, gameId])).rows[0];
    assert.equal(stored.revision, save.saveRevision);
    assert.deepEqual(JSON.parse(stored.snapshot), progress);
    server = await f.start({ database: restored, migrate: false });
    f.clock.value += 3000; // Still within the old active lease.
    await game(child, { op: 'status' }, 401);
    const fresh = await childLogin();
    assert.equal((await game(fresh, { op: 'pulse', playId }, 409)).code, 'PLAY_EXPIRED');
    const replay = await game(fresh, purchase);
    assert.deepEqual({ ...replay, sessionRemainingMs: undefined }, { ...before, sessionRemainingMs: undefined }, 'replay preserves the wallet, pending request, points and settings');
    const begin = { op: 'start', playId: randomUUID() };
    const resumed = await game(fresh, begin);
    assert.equal(resumed.state.name, progress.name);
    assert.equal(resumed.state.coins, progress.coins + 7);
    assert.equal(resumed.remainingMs, before.remainingMs);
    assert.equal((await game(fresh, begin)).state.coins, resumed.state.coins);
    assert.equal((await game(fresh, { op: 'status' })).queuedCoins, 0);
  } finally {
    await server.closeSaas();
    await restored.close();
  }
});
