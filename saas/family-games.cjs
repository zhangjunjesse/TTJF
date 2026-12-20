'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const M = require('../model.js');
const S = require('./security.cjs');
const { defaults, normalizeSettings, validateSettings, allowance, sessionRemaining, settle, MINUTE, exact, integer, check } = require('./game-time.cjs');

// Public checkouts work without the private game. A partial or mismatched
// release must fail before opening the database or charging a family.
function packagedGrove() {
  const dir = path.join(__dirname, '..', 'games', 'taoxi-grove');
  const page = path.join(dir, 'index.html.gz'), engine = path.join(__dirname, 'taoxi-grove.cjs');
  if (!fs.existsSync(page) && !fs.existsSync(engine)) return null;
  const release = JSON.parse(fs.readFileSync(path.join(dir, 'version.json'), 'utf8'));
  for (const [file, digest] of [[page, release.pageSha256], [engine, release.engineSha256]]) {
    if (fs.realpathSync(file) !== file || createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== digest) {
      throw new Error('桃溪家庭版文件与版本清单不一致，请重新打包');
    }
  }
  return () => require('./taoxi-grove.cjs');
}

// These games need an authenticated host and must never appear in the public
// single-file preview catalog. Only the host has access to the family's session.
const games = new Map([['taoxi-grove', {
  title: '桃溪物语', entry: '/games/taoxi-grove/index.html',
  engine: packagedGrove()
}]]);
const roles = new Map([
  ['child', ['exchange', 'cancel', 'start', 'pulse', 'save', 'stop', 'leave']],
  ['parent', ['configure', 'gift', 'approve', 'reject']]
]);
const operations = {
  configure: ['settingsRevision', 'settings'], gift: ['kind', 'amount'],
  exchange: ['kind', 'settingsRevision'], cancel: ['requestId'], approve: ['requestId'], reject: ['requestId']
};
const playOperations = { start: [], pulse: [], stop: [], save: ['saveRevision', 'state'], leave: ['saveRevision', 'state'] };
// Give the host time for a 5 s heartbeat, a pause and a final upload after
// the parent closes a window. No play time is granted during this grace.
const LOAD_MS = 30000, PULSE_MS = 15000, FINAL_SAVE_MS = 10000;
const conflict = (code, message) => S.fail(409, code, message);
function requireRole(role, op) {
  if (!roles.has(role)) S.fail(403, 'ROLE_REQUIRED', '请先选择使用身份');
  if (op !== 'status' && !roles.get(role).includes(op)) {
    if (role === 'child') S.fail(403, 'PARENT_ROLE_REQUIRED', '请切换到家长模式');
    S.fail(403, 'CHILD_ROLE_REQUIRED', '请切换到孩子模式');
  }
}
function authorize(command, role) {
  const { gameId, op } = command;
  check(typeof op === 'string' && (op === 'status' || Object.hasOwn(operations, op) || Object.hasOwn(playOperations, op)));
  requireRole(role, op);
  if (!games.get(gameId)?.engine) S.fail(404, 'GAME_NOT_FOUND', '游戏暂未开放');
  if (op === 'status') exact(command, ['gameId', 'op']);
  else if (Object.hasOwn(operations, op)) {
    exact(command, ['gameId', 'op', 'id', ...operations[op]]);
    check(typeof command.id === 'string' && S.UUID.test(command.id));
    if ('kind' in command) check(['time', 'coins'].includes(command.kind));
    if ('requestId' in command) check(typeof command.requestId === 'string' && S.UUID.test(command.requestId));
  } else {
    const fields = ['gameId', 'op', 'playId', ...playOperations[op]];
    if ((op === 'save' || op === 'leave') && Object.hasOwn(command, 'saveId')) {
      check(typeof command.saveId === 'string' && S.UUID.test(command.saveId));
      fields.push('saveId');
    }
    exact(command, fields);
    check(typeof command.playId === 'string' && S.UUID.test(command.playId));
  }
}

async function controls(client, id, now) {
  const data = (await client.query('SELECT * FROM saas_game_controls WHERE family_id=$1', [id])).rows[0];
  const row = data ? {
    settings: normalizeSettings(JSON.parse(data.settings)), settingsRevision: data.settings_revision,
    wallet: JSON.parse(data.wallet), active: data.active && JSON.parse(data.active)
  } : {
    settings: defaults(), settingsRevision: 1,
    wallet: { bankMs: 0, queuedCoins: {}, pending: [] }, active: null
  };
  settle(row, now);
  return row;
}
async function persist(client, id, row) {
  await client.query(`INSERT INTO saas_game_controls(family_id,settings_revision,settings,wallet,active)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(family_id) DO UPDATE SET settings_revision=excluded.settings_revision,
    settings=excluded.settings,wallet=excluded.wallet,active=excluded.active`,
    [id, row.settingsRevision, row.settings, row.wallet, row.active]);
}
function status(row, family, gameId, now) {
  const { settings, settingsRevision, wallet } = row;
  const { remainingMs, openMs, blockedReason } = allowance(row, now);
  return { gameId, title: games.get(gameId).title, settings, settingsRevision,
    remainingMs: blockedReason ? remainingMs : openMs, blockedReason, bankMs: wallet.bankMs, availablePoints: M.totals(family.state).available,
    sessionRemainingMs: sessionRemaining(row),
    pending: wallet.pending.filter(r => r.gameId === gameId), counts: wallet.counts,
    queuedCoins: wallet.queuedCoins[gameId] || 0, ledgerRevision: family.revision };
}
function checkDelivery(engine, state, coins) {
  if (!coins) return;
  try { engine.grantCoins({ ...state }, coins); }
  catch { conflict('COIN_LIMIT', '金币或存档容量不足，请在游戏里腾出空间后再试'); }
}
async function grant(client, familyId, wallet, gameId, kind, amount) {
  if (kind === 'time') {
    integer(amount, 1440);
    integer(wallet.bankMs + amount * MINUTE, Number.MAX_SAFE_INTEGER);
    wallet.bankMs += amount * MINUTE;
  } else {
    integer(amount, 100000);
    const coins = (wallet.queuedCoins[gameId] || 0) + amount;
    check(coins <= 1e12, '金币数量已达上限');
    const engine = games.get(gameId).engine();
    const save = await readSave(client, familyId, gameId);
    checkDelivery(engine, save ? JSON.parse(save.snapshot) : engine.create(), coins);
    wallet.queuedCoins[gameId] = coins;
  }
}
async function spend(client, family, command, kind, offer, now) {
  const { gameId, id } = command;
  const label = games.get(gameId).title + ' · ' + offer.amount + (kind === 'coins' ? ' 金币' : ' 分钟');
  // Share the normal points history, without creating a gift that could
  // also be redeemed through reward.redeem or replacing a pending wish.
  family.state.redemptions.push({
    id: 'game-' + id, rewardId: 'game-' + gameId + '-' + kind, gameId,
    name: label, category: 'daily', note: '', points: offer.points, at: new Date(now).toISOString()
  });
  M.totals(family.state);
  family.revision++;
  await client.query('UPDATE saas_families SET state=$2,revision=$3,updated_at=$4 WHERE id=$1',
    [family.id, family.state, family.revision, new Date(now)]);
}
async function manage(client, family, row, command, now) {
  const { op, gameId, id, requestId } = command;
  const { wallet, settings } = row;
  if ('settingsRevision' in command && command.settingsRevision !== row.settingsRevision) {
    conflict('GAME_SETTINGS_CHANGED', '规则已更新，请刷新后重新确认');
  }
  if (op === 'configure') {
    check(command.settings && typeof command.settings === 'object' && !Array.isArray(command.settings));
    const nextSettings = Object.hasOwn(command.settings, 'sessionMinutes')
      ? command.settings
      : { ...command.settings, sessionMinutes: defaults().sessionMinutes };
    validateSettings(nextSettings);
    if (S.canonical(settings) !== S.canonical(nextSettings)) {
      row.settings = nextSettings;
      row.settingsRevision++;
      wallet.pending = [];
      // Price changes must not reset daily spending limits. Reducing the
      // playing window can, however, cut the existing authorization short.
      if (row.active) row.active.until = Math.min(row.active.until, now + allowance(row, now).openMs, now + sessionRemaining(row));
    }
    return;
  }
  if (op === 'gift') return grant(client, family.id, wallet, gameId, command.kind, command.amount);
  if (requestId) {
    const index = wallet.pending.findIndex(r => r.id === requestId && r.gameId === gameId);
    if (index === -1) conflict('GAME_REQUEST_CHANGED', '这份申请已经处理或撤回');
    const [request] = wallet.pending.splice(index, 1);
    if (op !== 'approve') return;
    command = { ...command, kind: request.kind };
  }
  const { kind } = command;
  const offer = settings[kind];
  if (!settings.enabled || !offer.enabled) conflict('OFFER_CLOSED', '家长已暂停这项兑换');
  if (wallet.counts[kind] >= offer.limit) conflict('OFFER_LIMIT', '今天的兑换次数已用完');
  if (M.totals(family.state).available < offer.points) conflict('INSUFFICIENT_POINTS', '可用星星不足');
  if (op === 'exchange' && settings.approval) {
    if (wallet.pending.some(r => r.kind === kind && r.gameId === gameId)) conflict('ALREADY_PENDING', '这份申请还在等家长确认');
    wallet.pending.push({ id, gameId, kind, points: offer.points, amount: offer.amount });
    return;
  }
  await grant(client, family.id, wallet, gameId, kind, offer.amount);
  wallet.counts[kind]++;
  await spend(client, family, command, kind, offer, now);
}

async function readSave(client, familyId, gameId) {
  return (await client.query('SELECT revision,snapshot FROM saas_game_saves WHERE family_id=$1 AND game_id=$2',
    [familyId, gameId])).rows[0];
}
async function writeSave(client, familyId, gameId, state, revision) {
  await client.query(`INSERT INTO saas_game_saves(family_id,game_id,revision,snapshot)
    VALUES($1,$2,$3,$4) ON CONFLICT(family_id,game_id) DO UPDATE SET revision=excluded.revision,snapshot=excluded.snapshot`,
    [familyId, gameId, revision, state]);
}
async function play(client, familyId, session, row, command, now) {
  const { op, gameId, playId } = command;
  const engine = games.get(gameId).engine();
  const { openMs, blockedReason } = allowance(row, now);
  let active = row.active;
  const mine = active && active.playId === playId && active.session === session && active.gameId === gameId;
  let state;
  if (op === 'start') {
    if (!openMs) conflict('GAME_CLOSED', blockedReason);
    if (mine && !sessionRemaining(row)) conflict('SESSION_LIMIT', '本次游戏时间已用完，请先退出后再进入');
    if (active && !mine && now < active.until + (active.started ? FINAL_SAVE_MS : 0)) {
      conflict('GAME_BUSY', '家园正在另一处打开或保存，请先退出或稍后再试');
    }
    const save = await readSave(client, familyId, gameId);
    state = save ? JSON.parse(save.snapshot) : engine.create();
    if (!engine.validate(state)) conflict('INVALID_SAVE', '家园存档暂时无法读取，原进度已保留');
    if (!mine || active.until <= now) {
      const coins = row.wallet.queuedCoins[gameId] || 0;
      let saveRevision = save?.revision || 0;
      if (coins) {
        try { engine.grantCoins(state, coins); }
        catch { conflict('COIN_LIMIT', '金币暂时无法入账，奖励已保留'); }
        delete row.wallet.queuedCoins[gameId];
      }
      if (!save || coins) await writeSave(client, familyId, gameId, state, ++saveRevision);
      active = row.active = { session, gameId, playId, started: false,
        sessionUsedMs: mine && Number.isSafeInteger(active?.sessionUsedMs) ? active.sessionUsedMs : 0,
        until: now + LOAD_MS, saveRevision };
    }
  } else {
    if (!mine || now > active.until + FINAL_SAVE_MS) conflict('PLAY_EXPIRED', '本次游戏已结束，请重新进入');
    if (op === 'pulse') {
      if (openMs) {
        if (!sessionRemaining(row)) conflict('SESSION_LIMIT', '本次游戏时间已用完，请先退出后再进入');
        if (now >= active.until) conflict('PLAY_EXPIRED', '游戏已暂停，请重新进入');
        active.started = true;
        active.last = now;
        active.until = now + Math.min(PULSE_MS, openMs, sessionRemaining(row));
      }
    }
    if (op === 'save' || (op === 'leave' && command.state !== null && active.started)) {
      if (!active.started) conflict('PLAY_EXPIRED', '游戏尚未开始');
      const save = await readSave(client, familyId, gameId);
      const current = JSON.parse(save.snapshot);
      const next = command.state;
      if (!Number.isSafeInteger(command.saveRevision) || command.saveRevision < 1) S.fail(400, 'INVALID_SAVE', '存档版本无效');
      if (!next || next.seed !== current.seed || next.day < current.day || !engine.validate(next)) {
        S.fail(400, 'INVALID_SAVE', '这次进度无法保存，原进度已保留');
      }
      const same = JSON.stringify(next) === save.snapshot;
      // The host serializes snapshots. A visibility change can race exactly
      // one outstanding save from this same, still-authorized device.
      const finishingUpload = op === 'leave' && command.saveId && command.saveId === active.saveId;
      if (command.saveRevision !== save.revision && !(command.saveRevision === save.revision - 1 && (same || finishingUpload))) {
        conflict('SAVE_CONFLICT', '家园进度有更新，请重新进入');
      }
      if (!same) {
        checkDelivery(engine, next, row.wallet.queuedCoins[gameId]);
        await writeSave(client, familyId, gameId, next, ++active.saveRevision);
        active.saveId = command.saveId;
      }
    }
    if (op === 'stop' || op === 'leave') row.active = null;
  }
  const leaseMs = Math.max(0, active.until - now);
  const playRemainingMs = Math.min(openMs, sessionRemaining(row));
  return { state, remainingMs: playRemainingMs, sessionRemainingMs: sessionRemaining(row), leaseMs, saveRevision: active.saveRevision,
    blockedReason: blockedReason || (!playRemainingMs && active.started ? '本次游戏时间已用完' : '') };
}
function createFamilyGames({ store, auth, now }) {
  function run(ctx, command) {
    return store.transaction(async client => {
      const who = await auth.identity(client, ctx, { verified: true });
      const family = await store.family(client, who, ctx.familyId);
      const role = who.session.device_role;
      authorize(command, role);
      const at = +new Date(now());
      const row = await controls(client, family.id, at);
      const { op, gameId, id } = command;
      const envelope = { familyId: family.id, userId: who.user.id };
      if (op !== 'status') {
        const isPlay = Object.hasOwn(playOperations, op);
        let digest;
        if (!isPlay) {
          digest = S.digest(S.canonical(command));
          const prior = (await client.query('SELECT digest FROM saas_game_receipts WHERE family_id=$1 AND action_id=$2', [family.id, id])).rows[0];
          if (prior && prior.digest !== digest) S.fail(400, 'ACTION_ID_REUSED', '同一笔操作不能更改内容后重试');
          if (prior) return { body: { ...envelope, ...status(row, family, gameId, at) } };
        }
        const rate = await store.rate('games:' + (isPlay ? 'play:' : 'exchange:') + family.id + ':' + who.user.id,
          isPlay ? 600 : 60, 60000, at, client);
        if (!rate.allowed) S.fail(429, 'RATE_LIMITED', '操作频繁，请稍后再试');
        if (isPlay) {
          const reply = await play(client, family.id, who.session.token_hash, row, command, at);
          await persist(client, family.id, row);
          return { body: { ...envelope, ...reply } };
        }
        await manage(client, family, row, command, at);
        await persist(client, family.id, row);
        await client.query('INSERT INTO saas_game_receipts(family_id,action_id,digest) VALUES($1,$2,$3)', [family.id, id, digest]);
      }
      return { body: { ...envelope, ...status(row, family, gameId, at) } };
    });
  }
  async function authorizeFrame(ctx) {
    return store.transaction(async client => {
      const who = await auth.identity(client, ctx, { verified: true });
      requireRole(who.session.device_role, 'start');
    });
  }
  return { run, authorizeFrame };
}
module.exports = { createFamilyGames, games };
