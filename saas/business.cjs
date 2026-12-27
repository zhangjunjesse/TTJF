'use strict';
const crypto = require('node:crypto');
const M = require('../model.js');
const S = require('./security.cjs');
const { createAssistantChats } = require('./assistant-chat.cjs');
const { createAwardPhotos } = require('./award-photos.cjs');
// Role-scoped actions: Parent sessions act directly without PIN; Child sessions
// are strictly restricted to point and redemption requests.
const CHILD_ACTIONS = new Set([
  'points.request', 'points.requestCancel',
  'redemption.request', 'redemption.cancel'
]);

function createBusiness({ store, auth, now, assistant, release = null }) {
  const at = () => new Date(now());
  const publicParent = family => ({ configured: family.parent.configured, method: family.parent.method });
  // Only the safe version identifier and build time are exposed; any other
  // field in a release metadata file never leaves the release reader.
  const publicRelease = release && release.version && release.updatedAt ? { version: release.version, updatedAt: release.updatedAt } : null;
  function roleOf(who) {
    const role = who && who.session && who.session.device_role;
    return role === 'parent' || role === 'child' ? role : null;
  }
  function requireRole(who, allowChild = false) {
    const role = roleOf(who);
    if (!role) S.fail(403, 'ROLE_REQUIRED', '请先选择家长或孩子身份');
    if (!allowChild && role !== 'parent') S.fail(403, 'PARENT_ROLE_REQUIRED', '此操作仅家长可用，请先切换到家长身份');
    return role;
  }
  function snapshot(family, who) {
    const sampled = at();
    return { revision: family.revision, state: family.state, parent: publicParent(family), deviceRole: roleOf(who), serverNow: sampled.toISOString(), familyDay: M.dateKey(sampled, 'Asia/Shanghai'), release: publicRelease ? { ...publicRelease } : null };
  }
  function result(body, status = 200) { return { status, body }; }
  function error(status, code, message, extra) { return result({ error: message, code, ...extra }, status); }
  function actionResult(family, body, resumed, who) {
    const output = snapshot(family, who);
    if (resumed) output.assistantResume = { ...body.assistantResume, turnId: body.assistantResume.turnId.toLowerCase(),
      sourceRevision: resumed.sourceRevision, familyDay: resumed.familyDay };
    return result(output);
  }
  function conflict(family, _action, who) {
    return result(snapshot(family, who), 409);
  }
  async function run(ctx, fn) {
    return store.transaction(async client => {
      const who = await auth.identity(client, ctx, { verified: true });
      const family = await store.family(client, who, ctx.familyId);
      let response;
      try { response = await fn(client, who, family); }
      catch (e) {
        // Expected validation failures commit attempt counters. Database/model
        // corruption remains an exception and rolls back the whole transaction.
        if (!(e instanceof S.HttpError)) { throw e; }
        response = error(e.status, e.code, e.message);
        if (e.retryAfter) { response.body.retryAfter = e.retryAfter; response.headers = { 'Retry-After': String(e.retryAfter) }; }
      }
      response.body = { ...response.body, familyId: family.id, userId: who.user.id };
      return response;
    });
  }
  async function rate(client, who, family, kind, maximum) {
    for (const [key, max] of [[kind + ':family:' + family.id, maximum * 3], [kind + ':family:' + family.id + ':user:' + who.user.id, maximum]]) {
      const checked = await store.rate(key, max, 60000, at(), client);
      if (!checked.allowed) { rateError(checked.until); }
    }
  }
  function rateError(until) {
    const e = new S.HttpError(429, 'RATE_LIMITED', '尝试次数较多，请稍后再试');
    e.retryAfter = Math.max(1, Math.ceil((+until - +at()) / 1000)); throw e;
  }
  function applyModel(family, action) {
    try { return M.apply(family.state, action, at(), 'Asia/Shanghai'); }
    catch (e) { S.fail(400, 'VALIDATION_ERROR', e.message); }
  }
  async function state(ctx) { return run(ctx, async (_c, who, family) => result(snapshot(family, who))); }
  async function meta(ctx) {
    return run(ctx, async (_c, who, family) => {
      const status = assistant.status();
      if (!status || !['local', 'connected', 'unavailable'].includes(status.mode) || typeof status.label !== 'string') { return error(503, 'ASSISTANT_UNAVAILABLE', '助手暂不可用'); }
      const sampled = at();
      return result({ revision: family.revision, parent: publicParent(family), deviceRole: roleOf(who), assistant: { mode: status.mode, label: status.label, ...(status.formOnly === true ? {formOnly:true} : {}) }, now: sampled.toISOString(), familyDay: M.dateKey(sampled, 'Asia/Shanghai'), release: publicRelease ? { ...publicRelease } : null });
    });
  }
  async function action(ctx, body) {
    return run(ctx, async (client, who, family) => {
      await rate(client, who, family, 'action', 60);
      const role = requireRole(who, true);
      S.command(body);
      if (role === 'child' && !CHILD_ACTIONS.has(body.action.type)) {
        return error(403, 'PARENT_ROLE_REQUIRED', '此操作仅家长可用，请先切换到家长身份');
      }
      // Membership/session authorization above precedes every receipt read.
      const prior = (await client.query('SELECT receipt,revision FROM saas_action_receipts WHERE family_id=$1 AND action_id=$2', [family.id, body.action.id])).rows[0];
      const binding = await chats.authorize(client, who, family, body, { replay: !!prior });
      if (binding && binding.error) { return binding.error; }
      if (prior || family.state.appliedActions.includes(body.action.id)) {
        if (!prior || !await S.matchesReceipt(prior.receipt, body.action)) {
          return error(400, 'ACTION_ID_REUSED', '此操作标识已使用，不能更改内容后重试');
        }
      }
      if (prior) return actionResult(family, body, null, who);
      if (['parent.setup', 'parent.configure'].includes(body.action.type)) {
        return error(400, 'VALIDATION_ERROR', '家长身份无需设置 PIN');
      }
      if (body.revision !== family.revision) { return conflict(family, body.action, who); }
      const nextState = applyModel(family, body.action);
      if (!Number.isSafeInteger(family.revision + 1)) { return error(500, 'REVISION_LIMIT', '版本号已达到上限'); }
      const photoIds = body.action.type === 'points.add'
        ? nextState.points.at(-1).photoIds || []
        : body.action.type === 'points.request'
          ? nextState.pointRequests.at(-1).photoIds || []
          : [];
      await photos.assertAttachable(client, who, family, photoIds);
      const revision = family.revision + 1, receipt = await S.makeReceipt(body.action);
      await client.query('UPDATE saas_families SET state=$2,revision=$3,updated_at=$4 WHERE id=$1', [family.id, nextState, revision, at()]);
      await client.query('INSERT INTO saas_action_receipts(family_id,action_id,receipt,revision,created_at) VALUES($1,$2,$3,$4,$5)', [family.id, body.action.id, receipt, revision, at()]);
      await photos.commit(client, who, family, body.action, photoIds);
      const updatedFamily = { ...family, state: nextState, revision };
      await chats.committed(client, who, updatedFamily, binding, revision);
      return actionResult(updatedFamily, body, null, who);
    });
  }
  async function interpret(ctx, body) {
    let inputState, leaseId;
    const initial = await run(ctx, async (client, who, family) => {
      requireRole(who, false);
      await rate(client, who, family, 'assistant', 12);
      if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 1200) { return error(400, 'VALIDATION_ERROR', '请输入不超过1200字的指令'); }
      const context = body.context === undefined ? 'general' : body.context, targetId = body.targetId === undefined ? '' : body.targetId;
      if (!['general', 'points', 'pointItems', 'pointItemCreate'].includes(context) || typeof targetId !== 'string' || (targetId && !S.ID.test(targetId)) ||
          (context === 'pointItemCreate' && targetId !== '')) { return error(400, 'VALIDATION_ERROR', '助手情境或目标标识无效'); }
      await client.query('DELETE FROM saas_assistant_leases WHERE family_id=$1 AND expires_at<=$2', [family.id, at()]);
      const active = (await client.query('SELECT expires_at FROM saas_assistant_leases WHERE family_id=$1 ORDER BY expires_at', [family.id])).rows;
      if (active.length >= 2) { rateError(active[0].expires_at); }
      leaseId = crypto.randomUUID();
      await client.query('INSERT INTO saas_assistant_leases(id,family_id,user_id,session_hash,expires_at) VALUES($1,$2,$3,$4,$5)',
        [leaseId, family.id, who.user.id, who.session.token_hash, new Date(+at() + 30000)]);
      inputState = JSON.parse(JSON.stringify(family.state));
      delete inputState.childAvatar;
      return result({});
    });
    if (initial.status !== 200) { return initial; }
    let output, timer;
    try {
      const deadline = new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error('assistant deadline')), 15000); });
      const interpreted = assistant.interpret(body.text.trim(), inputState, at(), { context: body.context || 'general', targetId: body.targetId || '' });
      output = result(await Promise.race([interpreted, deadline]));
    } catch (_) { output = error(503, 'ASSISTANT_UNAVAILABLE', '暂时无法理解这句话，请重试或手动填写'); }
    finally {
      clearTimeout(timer);
      await store.database.query('DELETE FROM saas_assistant_leases WHERE id=$1', [leaseId]);
    }
    // Never return delayed family-derived AI data to a revoked session/member or child session.
    return run(ctx, async (_c, who) => { requireRole(who, false); return output; });
  }
  const chats = createAssistantChats({ store, run, assistant, at, rate });
  const photos = createAwardPhotos({ run, at, rate });
  return { state, meta, action, interpret, photoUpload: photos.upload, photoDiscard: photos.discard, photoRead: photos.read,
    chatRead: chats.read, chatTurn: chats.turn, chatClear: chats.clear };
}
module.exports = { createBusiness };
