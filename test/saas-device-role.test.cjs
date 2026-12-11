'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../model.js');
const H = require('../saas/testing.cjs');
const { dataUrl } = require('../saas/award-photos.cjs');

const JPEG = fs.readFileSync(path.join(__dirname, '..', 'assets', 'capybara.jpg'));
const PHOTO = dataUrl(JPEG);

test('fresh login keeps deviceRole null until selected and gates business/assistant/photo routes', async t => {
  const f = await H.fixture(t);
  const onboard = await H.register(f, 'role-null@example.test', true, { role: null });
  assert.equal(onboard.session.deviceRole, null);

  // Onboarding family creation still works before role selection.
  const owner = await H.family(f, onboard);

  const sess = await H.request(f.server, 'GET', '/api/session', undefined, owner);
  assert.equal(sess.status, 200);
  assert.equal(sess.body.deviceRole, null);

  const stateRes = await H.request(f.server, 'GET', '/api/state', undefined, owner);
  assert.equal(stateRes.status, 200);
  assert.equal(stateRes.body.deviceRole, null);

  // Business writes, assistant and photos fail 403 ROLE_REQUIRED until role is picked.
  assert.equal((await H.request(f.server, 'POST', '/api/action', {
    revision: 1, action: H.credit('blocked-null-1')
  }, owner)).body.code, 'ROLE_REQUIRED');
  assert.equal((await H.request(f.server, 'POST', '/api/action', {
    revision: 1, action: { id: 'blocked-null-2', type: 'points.request', name: '阅读', points: 3 }
  }, owner)).body.code, 'ROLE_REQUIRED');
  assert.equal((await H.request(f.server, 'POST', '/api/assistant', { text: '查积分' }, owner)).body.code, 'ROLE_REQUIRED');
  assert.equal((await H.request(f.server, 'POST', '/api/assistant/chat/read', {}, owner)).body.code, 'ROLE_REQUIRED');
  assert.equal((await H.request(f.server, 'POST', '/api/award-photos', { dataUrl: PHOTO }, owner)).body.code, 'ROLE_REQUIRED');
  assert.equal((await H.request(f.server, 'POST', '/api/award-photos/discard', { photoIds: [crypto.randomUUID()] }, owner)).body.code, 'ROLE_REQUIRED');
  assert.equal((await H.request(f.server, 'POST', '/api/award-photos/read', { photoId: crypto.randomUUID() }, owner)).body.code, 'ROLE_REQUIRED');

  // Invalid role payloads rejected with 400.
  assert.equal((await H.request(f.server, 'POST', '/api/auth/role', { role: 'admin' }, owner)).status, 400);
  assert.equal((await H.request(f.server, 'POST', '/api/auth/role', { role: 'parent', extra: true }, owner)).status, 400);

  // Selecting child persists in sqlite saas_sessions.device_role.
  const pickChild = await H.request(f.server, 'POST', '/api/auth/role', { role: 'child' }, owner);
  assert.equal(pickChild.status, 200);
  assert.equal(pickChild.body.deviceRole, 'child');
  const dbRows = (await f.database.query('SELECT device_role FROM saas_sessions WHERE user_id=$1', [owner.userId])).rows;
  assert.deepEqual(dbRows, [{ device_role: 'child' }]);

  const sessAfter = await H.request(f.server, 'GET', '/api/session', undefined, owner);
  assert.equal(sessAfter.body.deviceRole, 'child');
});

test('role switching: parent->child is passwordless, child->parent enforces password and rate limit', async t => {
  const f = await H.fixture(t);
  const parent = await H.family(f, await H.register(f, 'switch@example.test'));

  // Parent acts with zero PIN -> switches to child -> blocked on parent actions.
  const toChild = await H.request(f.server, 'POST', '/api/auth/role', { role: 'child' }, parent);
  assert.equal(toChild.status, 200);
  assert.equal(toChild.body.deviceRole, 'child');

  // Returning child -> parent requires valid account password.
  for (const bad of [{ role: 'parent' }, { role: 'parent', password: '' }, { role: 'parent', password: 'wrong-password' }]) {
    const denied = await H.request(f.server, 'POST', '/api/auth/role', bad, parent);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'PASSWORD_INVALID');
    const sess = await H.request(f.server, 'GET', '/api/session', undefined, parent);
    assert.equal(sess.body.deviceRole, 'child');
  }

  // Valid password restores parent role.
  const backParent = await H.request(f.server, 'POST', '/api/auth/role', { role: 'parent', password: H.PASSWORD }, parent);
  assert.equal(backParent.status, 200);
  assert.equal(backParent.body.deviceRole, 'parent');

  // Exhaust 10/15m parent switch rate limit (already used 4 child->parent attempts above -> 6 remaining).
  await H.request(f.server, 'POST', '/api/auth/role', { role: 'child' }, parent);
  for (let i = 0; i < 6; i++) {
    const attempt = await H.request(f.server, 'POST', '/api/auth/role', { role: 'parent', password: 'bad-' + i }, parent);
    assert.equal(attempt.status, 403);
  }
  const locked = await H.request(f.server, 'POST', '/api/auth/role', { role: 'parent', password: H.PASSWORD }, parent);
  assert.equal(locked.status, 429);
  assert.equal(locked.body.code, 'RATE_LIMITED');
  assert.ok(locked.headers['retry-after']);
});

test('child role isolation blocks parent actions, assistant endpoints, family management and account mutations', async t => {
  const f = await H.fixture(t);
  const owner = await H.family(f, await H.register(f, 'iso-owner@example.test'));
  const other = await H.register(f, 'iso-other@example.test');
  await H.request(f.server, 'POST', '/api/auth/role', { role: 'child' }, owner);

  const parentActions = [
    H.credit('c-block-1'),
    { id: 'c-block-2', type: 'points.approve', requestId: 'preq-1' },
    { id: 'c-block-3', type: 'points.reject', requestId: 'preq-1' },
    { id: 'c-block-4', type: 'points.categorize', pointId: 'p1', categoryId: '' },
    { id: 'c-block-4b', type: 'points.categorizeBatch', assignments: [{ categoryId: 'study', all: true }] },
    { id: 'c-block-5', type: 'pointItem.save', item: { name: '阅读', points: 5, enabled: true } },
    { id: 'c-block-6', type: 'pointCategory.save', category: { name: '阅读', archived: false } },
    { id: 'c-block-6b', type: 'pointCategory.delete', categoryId: 'study', moveTo: '' },
    { id: 'c-block-7', type: 'reward.save', reward: { name: '冰淇淋', points: 5, category: 'daily', enabled: true, icon: 'burger' } },
    { id: 'c-block-8', type: 'redemption.approve', requestId: 'req-1', expectedPoints: 5 },
    { id: 'c-block-9', type: 'task.save', task: { type: 'task', title: '练琴', date: '2026-11-17', time: '' } },
    { id: 'c-block-10', type: 'profile.update', childName: '改名', childAvatar: '' },
    { id: 'c-block-11', type: 'settings.update', childName: '改名', settings: { monthEndDays: 5 } },
    { id: 'c-block-12', type: 'points.delete', pointId: 'p1', restorePoints: true },
    { id: 'c-block-13', type: 'redemption.delete', redemptionId: 'r1', restorePoints: true },
    { id: 'c-block-14', type: 'reward.delete', rewardId: 'gift-1' }
  ];
  for (const action of parentActions) {
    const res = await H.request(f.server, 'POST', '/api/action', { revision: 1, action }, owner);
    assert.equal(res.status, 403, action.type);
    assert.equal(res.body.code, 'PARENT_ROLE_REQUIRED', action.type);
  }

  for (const [method, url, body] of [
    ['POST', '/api/assistant', { text: '加5分' }],
    ['POST', '/api/assistant/chat/read', {}],
    ['POST', '/api/assistant/chat/turn', { generation: 'g1', turnId: crypto.randomUUID(), text: '你好' }],
    ['POST', '/api/assistant/chat/clear', { generation: 'g1' }],
    ['POST', '/api/families', { name: '子创建', childName: '子', requestId: 'req-child' }],
    ['PATCH', '/api/families/' + owner.familyId, { name: '改家名' }],
    ['GET', '/api/families/' + owner.familyId + '/members', undefined],
    ['GET', '/api/families/' + owner.familyId + '/invitations', undefined],
    ['POST', '/api/families/' + owner.familyId + '/invitations', { email: other.email }],
    ['POST', '/api/families/' + owner.familyId + '/leave', {}],
    ['DELETE', '/api/families/' + owner.familyId, { name: '测试家庭', currentPassword: H.PASSWORD }],
    ['POST', '/api/invitations/accept', { token: 'x'.repeat(43) }],
    ['POST', '/api/auth/change-password', { currentPassword: H.PASSWORD, password: 'New-Password-13' }],
    ['POST', '/api/auth/delete-account', { email: owner.email, currentPassword: H.PASSWORD }]
  ]) {
    const res = await H.request(f.server, method, url, body, owner);
    assert.equal(res.status, 403, method + ' ' + url);
    assert.equal(res.body.code, 'PARENT_ROLE_REQUIRED', method + ' ' + url);
  }
});

test('child point request with photo, parent zero-PIN approve/reject, and removed PIN endpoints', async t => {
  const f = await H.fixture(t);
  const parent = await H.family(f, await H.register(f, 'workflow-parent@example.test'));
  // Seed one reward and one task as parent with zero PIN.
  const seeded = await H.request(f.server, 'POST', '/api/action', {
    revision: 1,
    action: { id: 'seed-reward', type: 'reward.save', reward: { name: '绘本', points: 4, category: 'daily', enabled: true, icon: 'pencil' } }
  }, parent);
  assert.equal(seeded.status, 200);
  const seededTask = await H.request(f.server, 'POST', '/api/action', {
    revision: 2,
    action: { id: 'seed-task', type: 'task.save', task: { type: 'task', title: '睡前阅读', date: '2026-11-17', time: '20:00' } }
  }, parent);
  assert.equal(seededTask.status, 200);

  // PIN endpoints return 404 and parent.setup/configure return 400.
  for (const [method, url, body] of [
    ['GET', '/api/parent/device', undefined],
    ['POST', '/api/parent/device', { enabled: true }],
    ['POST', '/api/parent/challenge', { revision: 3, action: H.credit('x') }],
    ['POST', '/api/parent/verify', { challengeId: 'c1', answer: '1' }]
  ]) {
    assert.equal((await H.request(f.server, method, url, body, parent)).status, 404, url);
  }
  assert.equal((await H.request(f.server, 'POST', '/api/action', {
    revision: 3, action: { id: 'no-setup', type: 'parent.setup', method: 'pin', pin: H.PIN, confirmPin: H.PIN }
  }, parent)).status, 400);

  // Open another session on the same account in child role.
  const child = { ...(await H.login(f, parent.email, H.PASSWORD, f.server, { role: 'child' })), familyId: parent.familyId };
  const roleNull = { ...(await H.login(f, parent.email, H.PASSWORD, f.server, { role: null })), familyId: parent.familyId };

  // Child uploads photo and submits points.request (revision 3 -> 4).
  const uploadRes = await H.request(f.server, 'POST', '/api/award-photos', { dataUrl: PHOTO }, child);
  assert.equal(uploadRes.status, 200);
  const photoId = uploadRes.body.photoId;

  const reqActionId = 'child-req-1';
  const reqRes = await H.request(f.server, 'POST', '/api/action', {
    revision: 3,
    action: { id: reqActionId, type: 'points.request', name: '整理书包', points: 6, reason: '自己主动完成的', photoIds: [photoId] }
  }, child);
  assert.equal(reqRes.status, 200);
  assert.equal(M.totals(reqRes.body.state).earned, 0);
  assert.equal(reqRes.body.state.pointRequests.length, 1);
  const requestId = reqRes.body.state.pointRequests[0].id;
  assert.equal(requestId, 'preq-' + reqActionId);

  // Both child and parent can read the pending request photo; null role cannot.
  assert.equal((await H.request(f.server, 'POST', '/api/award-photos/read', { photoId }, roleNull)).body.code, 'ROLE_REQUIRED');
  assert.equal((await H.request(f.server, 'POST', '/api/award-photos/read', { photoId }, child)).body.dataUrl, PHOTO);
  assert.equal((await H.request(f.server, 'POST', '/api/award-photos/read', { photoId }, parent)).body.dataUrl, PHOTO);

  // Parent edits points (6 -> 8), creates a new category '自理', adds reviewNote and approves directly (revision 4 -> 5).
  const approveActionId = 'parent-approve-1';
  const approveRes = await H.request(f.server, 'POST', '/api/action', {
    revision: 4,
    action: {
      id: approveActionId,
      type: 'points.approve',
      requestId,
      name: '自主整理书包',
      points: 8,
      reason: '自己主动完成的',
      newCategoryName: '自理',
      reviewNote: '整理得很整齐！'
    }
  }, parent);
  assert.equal(approveRes.status, 200, approveRes.body.error);
  assert.equal(M.totals(approveRes.body.state).earned, 8);
  const approvedPoint = approveRes.body.state.points.find(p => p.id === 'points-' + approveActionId);
  assert.ok(approvedPoint);
  assert.deepEqual(approvedPoint.photoIds, [photoId]);
  assert.equal(approveRes.body.state.pointRequests[0].status, 'approved');
  assert.equal(approveRes.body.state.pointRequests[0].reviewNote, '整理得很整齐！');
  assert.equal(approveRes.body.state.pointRequests[0].pointId, approvedPoint.id);
  // Photo remains readable via points-' + approveActionId.
  assert.equal((await H.request(f.server, 'POST', '/api/award-photos/read', { photoId }, child)).body.dataUrl, PHOTO);

  // Child role blocks reminder mutations (toggle, ack, snooze), submits second point request and cancels one, then parent rejects a third.
  for (const blockedTaskAction of [
    { id: 'child-toggle', type: 'task.toggle', taskId: 'task-seed-task' },
    { id: 'child-ack', type: 'task.ack', taskId: 'task-seed-task' },
    { id: 'child-snooze', type: 'task.snooze', taskId: 'task-seed-task', minutes: 10 }
  ]) {
    const blockedRes = await H.request(f.server, 'POST', '/api/action', {
      revision: 5, action: blockedTaskAction
    }, child);
    assert.equal(blockedRes.status, 403, blockedTaskAction.type);
    assert.equal(blockedRes.body.code, 'PARENT_ROLE_REQUIRED', blockedTaskAction.type);
  }

  const req2 = await H.request(f.server, 'POST', '/api/action', {
    revision: 5, action: { id: 'child-req-2', type: 'points.request', name: '洗碗', points: 3 }
  }, child);
  assert.equal(req2.status, 200);
  const cancelRes = await H.request(f.server, 'POST', '/api/action', {
    revision: 6, action: { id: 'child-cancel-2', type: 'points.requestCancel', requestId: 'preq-child-req-2' }
  }, child);
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.body.state.pointRequests.find(r => r.id === 'preq-child-req-2').status, 'cancelled');

  const req3 = await H.request(f.server, 'POST', '/api/action', {
    revision: 7, action: { id: 'child-req-3', type: 'points.request', name: '扫地', points: 4 }
  }, child);
  assert.equal(req3.status, 200);
  const rejectRes = await H.request(f.server, 'POST', '/api/action', {
    revision: 8, action: { id: 'parent-reject-3', type: 'points.reject', requestId: 'preq-child-req-3', reviewNote: '阳台还没扫哦' }
  }, parent);
  assert.equal(rejectRes.status, 200);
  const rejectedRow = rejectRes.body.state.pointRequests.find(r => r.id === 'preq-child-req-3');
  assert.equal(rejectedRow.status, 'rejected');
  assert.equal(rejectedRow.reviewNote, '阳台还没扫哦');
  assert.equal(M.totals(rejectRes.body.state).earned, 8);
});

test('parent deletes award/redemption records and rewards with SQLite persistence, idempotency, child isolation, and photo denial', async t => {
  const f = await H.fixture(t);
  const parent = await H.family(f, await H.register(f, 'delete-api-parent@example.test'));
  const child = { ...(await H.login(f, parent.email, H.PASSWORD, f.server, { role: 'child' })), familyId: parent.familyId };

  const photoId = (await H.request(f.server, 'POST', '/api/award-photos', { dataUrl: PHOTO }, parent)).body.photoId;
  let rev = 1;
  async function commit(actor, action) {
    const res = await H.request(f.server, 'POST', '/api/action', { revision: rev, action }, actor);
    if (res.status === 200) rev = res.body.revision;
    return res;
  }

  assert.equal((await commit(parent, { id: 'pt-photo', type: 'points.add', name: '拍照练字', points: 10, photoIds: [photoId] })).status, 200);
  assert.equal((await commit(parent, { id: 'pt-big', type: 'points.add', name: '坚持一周', points: 25 })).status, 200);
  assert.equal((await commit(parent, { id: 'rw-a', type: 'reward.save', reward: { id: 'rw-a', name: '积木', points: 8, category: 'daily', enabled: true, icon: 'pencil' } })).status, 200);
  assert.equal((await commit(parent, { id: 'rw-b', type: 'reward.save', reward: { id: 'rw-b', name: '贴纸', points: 5, category: 'daily', enabled: true, icon: 'pencil' } })).status, 200);
  assert.equal((await commit(parent, { id: 'set-wish', type: 'settings.update', settings: { monthEndDays: 3, preferredReward: 'rw-a' } })).status, 200);
  assert.equal((await commit(parent, { id: 'rd-a', type: 'reward.redeem', rewardId: 'rw-a', expectedPoints: 8 })).status, 200);
  assert.equal((await commit(parent, { id: 'rd-b', type: 'reward.redeem', rewardId: 'rw-b', expectedPoints: 5 })).status, 200);
  assert.equal((await H.request(f.server, 'POST', '/api/award-photos/read', { photoId }, parent)).status, 200);

  for (const act of [
    { id: 'child-del-pt', type: 'points.delete', pointId: 'points-pt-photo', restorePoints: true },
    { id: 'child-del-rd', type: 'redemption.delete', redemptionId: 'redeem-rd-a', restorePoints: true },
    { id: 'child-del-rw', type: 'reward.delete', rewardId: 'rw-a' }
  ]) {
    const denied = await commit(child, act);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'PARENT_ROLE_REQUIRED');
  }

  const overdraw = await commit(parent, { id: 'del-pt-over', type: 'points.delete', pointId: 'points-pt-big', restorePoints: true });
  assert.equal(overdraw.status, 400);
  assert.equal(overdraw.body.code, 'VALIDATION_ERROR');

  const delPhotoCmd = { id: 'del-pt-photo', type: 'points.delete', pointId: 'points-pt-photo', restorePoints: true };
  const afterPhotoDel = await commit(parent, delPhotoCmd);
  assert.equal(afterPhotoDel.status, 200);
  assert.deepEqual(M.totals(afterPhotoDel.body.state), { earned: 25, spent: 13, available: 12 });
  const photoReplay = await H.request(f.server, 'POST', '/api/action', { revision: 1, action: delPhotoCmd }, parent);
  assert.equal(photoReplay.status, 200);
  assert.deepEqual(photoReplay.body, afterPhotoDel.body);
  assert.equal((await H.request(f.server, 'POST', '/api/award-photos/read', { photoId }, parent)).status, 404);

  const afterKeepPt = await commit(parent, { id: 'del-pt-keep', type: 'points.delete', pointId: 'points-pt-big', restorePoints: false });
  assert.equal(afterKeepPt.status, 200);
  assert.deepEqual(afterKeepPt.body.state.points, []);
  assert.deepEqual(afterKeepPt.body.state.balanceAdjustments, { earned: 25, spent: 0 });
  assert.deepEqual(M.totals(afterKeepPt.body.state), { earned: 25, spent: 13, available: 12 });

  const afterRefund = await commit(parent, { id: 'del-rd-refund', type: 'redemption.delete', redemptionId: 'redeem-rd-a', restorePoints: true });
  assert.equal(afterRefund.status, 200);
  assert.deepEqual(M.totals(afterRefund.body.state), { earned: 25, spent: 5, available: 20 });

  const afterKeepRd = await commit(parent, { id: 'del-rd-keep', type: 'redemption.delete', redemptionId: 'redeem-rd-b', restorePoints: false });
  assert.equal(afterKeepRd.status, 200);
  assert.deepEqual(afterKeepRd.body.state.redemptions, []);
  assert.deepEqual(afterKeepRd.body.state.balanceAdjustments, { earned: 25, spent: 5 });
  assert.deepEqual(M.totals(afterKeepRd.body.state), { earned: 25, spent: 5, available: 20 });

  const pendingReq = await commit(child, { id: 'child-req-rw-a', type: 'redemption.request', rewardId: 'rw-a' });
  assert.equal(pendingReq.status, 200);
  assert.equal((await commit(parent, { id: 'del-rw-blocked', type: 'reward.delete', rewardId: 'rw-a' })).status, 400);
  assert.equal((await commit(child, { id: 'child-cancel-rw-a', type: 'redemption.cancel', requestId: 'request-child-req-rw-a' })).status, 200);

  const delRewardCmd = { id: 'del-rw-a', type: 'reward.delete', rewardId: 'rw-a' };
  const afterRewardDel = await commit(parent, delRewardCmd);
  assert.equal(afterRewardDel.status, 200);
  assert.equal(afterRewardDel.body.state.settings.preferredReward, '');
  assert.equal(afterRewardDel.body.state.rewards.some(r => r.id === 'rw-a'), false);
  const rewardReplay = await H.request(f.server, 'POST', '/api/action', { revision: 5, action: delRewardCmd }, parent);
  assert.equal(rewardReplay.status, 200);
  assert.deepEqual(rewardReplay.body, afterRewardDel.body);

  const reloaded = await H.request(f.server, 'GET', '/api/state', undefined, parent);
  assert.equal(reloaded.status, 200);
  assert.equal(reloaded.body.revision, rev);
  assert.deepEqual(reloaded.body.state, afterRewardDel.body.state);

  // Parent authorizes points.categorizeBatch cleanly (and child cannot).
  assert.equal((await commit(parent, { id: 'pt-batch-1', type: 'points.add', name: '背诗', points: 4 })).status, 200);
  assert.equal((await commit(parent, { id: 'pt-batch-2', type: 'points.add', name: '跳绳', points: 5 })).status, 200);
  const childBatchDenied = await commit(child, {
    id: 'child-batch-deny',
    type: 'points.categorizeBatch',
    assignments: [{ all: true, categoryId: 'study' }]
  });
  assert.equal(childBatchDenied.status, 403);
  assert.equal(childBatchDenied.body.code, 'PARENT_ROLE_REQUIRED');

  const batchCmd = {
    id: 'parent-batch-1',
    type: 'points.categorizeBatch',
    assignments: [
      { name: '背诗', categoryId: 'study' },
      { name: '跳绳', categoryId: 'exercise' }
    ]
  };
  const batchRes = await commit(parent, batchCmd);
  assert.equal(batchRes.status, 200);
  assert.equal(batchRes.body.state.points.find(p => p.id === 'points-pt-batch-1').categoryId, 'study');
  assert.equal(batchRes.body.state.points.find(p => p.id === 'points-pt-batch-2').categoryId, 'exercise');
  const batchReplay = await H.request(f.server, 'POST', '/api/action', { revision: 1, action: batchCmd }, parent);
  assert.equal(batchReplay.status, 200);
  assert.deepEqual(batchReplay.body, batchRes.body);

  // Parent can update historical point awards via points.update; child is denied (403) and overdraw fails (400).
  const childUpdateDenied = await commit(child, {
    id: 'child-upd-deny',
    type: 'points.update',
    pointId: 'points-pt-batch-2',
    name: '篡改',
    points: 99
  });
  assert.equal(childUpdateDenied.status, 403);
  assert.equal(childUpdateDenied.body.code, 'PARENT_ROLE_REQUIRED');

  const pastAt = new Date(Date.parse(batchRes.body.serverNow) - 24 * 60 * 60 * 1000).toISOString();
  const updCmd = {
    id: 'parent-upd-1',
    type: 'points.update',
    pointId: 'points-pt-batch-2',
    name: '跳绳一分钟',
    points: 8,
    reason: '修正名称与分值',
    categoryId: 'habits',
    at: pastAt
  };
  const afterUpdate = await commit(parent, updCmd);
  assert.equal(afterUpdate.status, 200);
  const editedPoint = afterUpdate.body.state.points.find(p => p.id === 'points-pt-batch-2');
  assert.deepEqual(
    { name: editedPoint.name, points: editedPoint.points, reason: editedPoint.reason, categoryId: editedPoint.categoryId, at: editedPoint.at },
    { name: '跳绳一分钟', points: 8, reason: '修正名称与分值', categoryId: 'habits', at: pastAt }
  );
  const updReplay = await H.request(f.server, 'POST', '/api/action', { revision: 1, action: updCmd }, parent);
  assert.equal(updReplay.status, 200);
  assert.deepEqual(updReplay.body, afterUpdate.body);

  const afterUpdReload = await H.request(f.server, 'GET', '/api/state', undefined, parent);
  assert.equal(afterUpdReload.status, 200);
  assert.deepEqual(afterUpdReload.body.state.points.find(p => p.id === 'points-pt-batch-2'), editedPoint);
});
