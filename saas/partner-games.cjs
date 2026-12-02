'use strict';
const S = require('./security.cjs');
const entry = require('../partner-game-entry.js');

// Each reviewed entry has an id, title and /games/<id>/index.html entry.
// Its HTML file is packaged at the same relative path under the static root.
const GAMES = Object.freeze([]);
const GAME_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const readyMessage = JSON.stringify({ channel: entry.channel, type: 'ready' });
const readyScript = Buffer.from('\n<script>window.addEventListener("load", function () { window.parent.postMessage(' + readyMessage + ', window.location.origin); });</script>');

function validatedCatalog(games) {
  if (!Array.isArray(games)) throw new Error('partnerGameCatalog must be an array');
  const ids = new Set();
  return Object.freeze(Array.from(games, game => {
    if (!entry.validGame(game) || ids.has(game.id)) throw new Error('partnerGameCatalog requires unique canonical game IDs, titles and entry paths');
    ids.add(game.id);
    const item = { id: game.id, title: game.title, entry: game.entry };
    if (game.readyOnLoad !== undefined) {
      if (typeof game.readyOnLoad !== 'boolean') throw new Error('readyOnLoad must be a boolean');
      item.readyOnLoad = game.readyOnLoad;
    }
    return Object.freeze(item);
  }));
}

function gameHtml(bytes, game) {
  if (!bytes.toString('utf8').trim()) S.fail(404, 'NOT_FOUND', '游戏文件没有内容');
  return game.readyOnLoad ? Buffer.concat([bytes, readyScript]) : bytes;
}

function selectedPartnerGame(value, games = GAMES) {
  if (value === undefined || value === '') return null;
  if (!entry.validId(value)) {
    throw new Error('PARTNER_GAME_ID must be a bundled game ID');
  }
  // A deployment may still have the ID of a game removed from this build.
  return games.find(game => game.id === value) || null;
}

function publicGameAsset(pathname, selected) {
  return entry.validGame(selected) && pathname === selected.entry ? pathname.slice(1) : null;
}

function partnerGameOperatorEmails(value) {
  if (value === undefined || value === '') return Object.freeze([]);
  const entries = typeof value === 'string' ? value.split(',') : value;
  if (!Array.isArray(entries)) throw new Error('PARTNER_GAME_OPERATOR_EMAILS must be a list of email addresses');
  try { return Object.freeze([...new Set(entries.map(S.email))]); }
  catch (_) { throw new Error('PARTNER_GAME_OPERATOR_EMAILS must contain valid email addresses'); }
}

async function createPartnerGames({ store, auth, now, initialGame, operators, games, readGameHtml }) {
  if (initialGame) {
    await store.database.query(`INSERT INTO saas_partner_game_settings(singleton,game_id,revision,updated_by,updated_at)
      VALUES(1,$1,1,NULL,$2) ON CONFLICT(singleton) DO NOTHING`, [initialGame.id, new Date(now())]);
  }

  async function current(client) {
    const row = (await client.query('SELECT game_id,revision,updated_at FROM saas_partner_game_settings WHERE singleton=1')).rows[0];
    if (!row) return { revision: 1, game: null, updatedAt: null };
    const game = games.find(entry => entry.id === row.game_id) || null;
    return { revision: row.revision, game, updatedAt: row.updated_at.toISOString() };
  }
  async function authorize(client, ctx) {
    const who = await auth.identity(client, ctx, { verified: true });
    if (!operators.includes(who.user.email)) S.fail(403, 'OPERATOR_REQUIRED', '这个账号没有游戏运营权限');
    return who;
  }
  function operatorView(who, selection) {
    return { ...selection, userId: who.user.id, operatorEmail: who.user.email, csrfToken: S.csrf(who.rawToken), games };
  }
  async function operatorRead(ctx) {
    return store.transaction(async client => {
      const who = await authorize(client, ctx);
      return { body: operatorView(who, await current(client)) };
    });
  }
  async function operatorSave(ctx, body) {
    return store.transaction(async client => {
      const who = await authorize(client, ctx);
      const draft = games.find(game => game.id === body?.gameId);
      if (!draft || Array.isArray(body) || Object.keys(body).some(key => !['revision', 'gameId'].includes(key)) ||
          !Number.isSafeInteger(body.revision) || body.revision < 1) {
        S.fail(400, 'VALIDATION_ERROR', '请选择已上架的游戏后再保存');
      }
      const selection = await current(client);
      if (selection.revision !== body.revision) {
        return { status: 409, body: { ...operatorView(who, selection), code: 'PARTNER_SELECTION_CHANGED', error: '运营设置刚被更新，请核对后再保存' } };
      }
      readGameHtml(draft, draft.entry);
      if (selection.game?.id !== body.gameId) {
        const revision = selection.revision + 1;
        if (!Number.isSafeInteger(revision)) S.fail(500, 'REVISION_LIMIT', '游戏设置版本号已达到上限');
        await client.query(`INSERT INTO saas_partner_game_settings(singleton,game_id,revision,updated_by,updated_at)
          VALUES(1,$1,$2,$3,$4) ON CONFLICT(singleton) DO UPDATE SET game_id=excluded.game_id,
          revision=excluded.revision,updated_by=excluded.updated_by,updated_at=excluded.updated_at`,
          [body.gameId, revision, who.user.id, new Date(now())]);
      }
      return { body: operatorView(who, await current(client)) };
    });
  }
  return { current, authorize, operatorRead, operatorSave };
}

module.exports = { GAMES, GAME_POLICY, validatedCatalog, gameHtml, selectedPartnerGame, publicGameAsset, partnerGameOperatorEmails, createPartnerGames };
