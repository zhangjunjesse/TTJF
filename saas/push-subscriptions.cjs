'use strict';
const crypto = require('node:crypto');
const S = require('./security.cjs');

const PROVIDERS = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com']);
function validPushEndpoint(value) {
  if (typeof value !== 'string' || value.length > 4096 || !value.startsWith('https://')) return false;
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.href !== value || url.username || url.password || url.port || value.includes('#')) return false;
  if (/^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname)) {
    return url.pathname === '/w/' && /^\?token=[A-Za-z0-9_%+/=.-]+$/.test(url.search);
  }
  return (PROVIDERS.has(url.hostname) || /^[a-z0-9-]+\.push\.apple\.com$/.test(url.hostname))
    && !value.includes('?') && /^\/[A-Za-z0-9_/:.=-]+$/.test(url.pathname);
}

function invalidSubscription() {
  S.fail(400, 'PUSH_SUBSCRIPTION_INVALID', '设备订阅无效，请重新开启通知');
}
function endpointFrom(value) {
  if (!validPushEndpoint(value)) invalidSubscription();
  return value;
}
function readKey(value, length) {
  if (typeof value !== 'string' || value.length !== Math.ceil(length * 4 / 3)) invalidSubscription();
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length !== length || bytes.toString('base64url') !== value) invalidSubscription();
  return bytes;
}
function readSubscription(input, sampled) {
  const endpoint = endpointFrom(input?.endpoint);
  const p256dh = input.keys?.p256dh, auth = input.keys?.auth;
  readKey(auth, 16);
  const point = readKey(p256dh, 65);
  if (point[0] !== 4) invalidSubscription();
  try { crypto.ECDH.convertKey(point, 'prime256v1'); } catch { invalidSubscription(); }
  if (input.expirationTime != null && (!Number.isSafeInteger(input.expirationTime) || input.expirationTime <= +sampled)) invalidSubscription();
  return { endpoint, p256dh, auth };
}

function createPushSubscriptions({ store, auth, now, publicKey }) {
  function scoped(ctx, operation) {
    return store.transaction(async client => {
      const who = await auth.identity(client, ctx, { verified: true });
      const family = await store.family(client, who, ctx.familyId);
      const view = { familyId: family.id, userId: who.user.id, enabled: Boolean(publicKey) };
      return { body: { ...view, ...await operation(client, view, who.session.token_hash) } };
    });
  }
  function config(ctx) {
    return scoped(ctx, () => ({ publicKey: publicKey || null }));
  }
  const ownedEndpoint = 'endpoint=$1 AND family_id=$2 AND user_id=$3 AND session_hash=$4';
  function status(ctx, body) {
    return scoped(ctx, async (client, view, session) => {
      const found = await client.query('SELECT 1 FROM saas_push_subscriptions WHERE ' + ownedEndpoint,
        [endpointFrom(body?.endpoint), view.familyId, view.userId, session]);
      return { subscribed: Boolean(found.rowCount) };
    });
  }
  function unsubscribe(ctx, body) {
    return scoped(ctx, async (client, view, session) => {
      await client.query('DELETE FROM saas_push_subscriptions WHERE ' + ownedEndpoint,
        [endpointFrom(body?.endpoint), view.familyId, view.userId, session]);
      return { subscribed: false };
    });
  }
  function subscribe(ctx, body) {
    return scoped(ctx, async (client, view, session) => {
      if (!view.enabled) S.fail(503, 'PUSH_DISABLED', '此服务尚未启用设备推送');
      const sampled = new Date(now());
      const { endpoint, p256dh, auth: secret } = readSubscription(body?.subscription, sampled);
      const existing = (await client.query(`SELECT p.*,
        (s.token_hash IS NULL OR s.revoked_at IS NOT NULL OR s.expires_at <= $2 OR m.user_id IS NULL) AS stale
        FROM saas_push_subscriptions p
        LEFT JOIN saas_sessions s ON s.token_hash=p.session_hash AND s.user_id=p.user_id
        LEFT JOIN saas_memberships m ON m.family_id=p.family_id AND m.user_id=p.user_id
        WHERE p.endpoint=$1`, [endpoint, sampled])).rows[0];
      if (existing) {
        const sameScope = existing.session_hash === session && existing.family_id === view.familyId;
        const sameKeys = S.equal(existing.auth, secret) && S.equal(existing.p256dh, p256dh);
        if (!existing.stale && sameScope && sameKeys) return { subscribed: true };
        // A new session must present the registered device secret and public key unless the old binding is stale.
        if (!existing.stale && !sameScope && !sameKeys) invalidSubscription();
        // A fresh id isolates in-flight provider replies and delivery receipts.
        await client.query('DELETE FROM saas_push_subscriptions WHERE id=$1', [existing.id]);
      }
      const count = await client.query('SELECT COUNT(*) AS n FROM saas_push_subscriptions p JOIN saas_sessions s ON s.token_hash=p.session_hash WHERE p.user_id=$1 AND s.revoked_at IS NULL AND s.expires_at>$2', [view.userId, sampled]);
      if (count.rows[0].n >= 32) S.fail(409, 'PUSH_DEVICE_LIMIT', '已达到此账号的设备推送数量上限');
      await client.query(`INSERT INTO saas_push_subscriptions(id,endpoint,p256dh,auth,session_hash,family_id,user_id,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [crypto.randomUUID(), endpoint, p256dh, secret, session, view.familyId, view.userId, sampled]);
      return { subscribed: true };
    });
  }
  return { config, status, subscribe, unsubscribe };
}
module.exports = { createPushSubscriptions, validPushEndpoint };
