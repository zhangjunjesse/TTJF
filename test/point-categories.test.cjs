'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../model.js');

const now = '2026-12-01T12:00:00Z';
const empty = () => M.createEmptyFamily({ childName: '小禾' }, now);
function apply(state, type, fields, at = now) {
  return M.apply(state, { id: 'step-' + (state.appliedActions.length + 1), type, ...fields }, at, 'Asia/Shanghai');
}
const save = (state, category) => apply(state, 'pointCategory.save', { category });
const award = (state, name, categoryId) => apply(state, 'points.add',
  { name, points: 5, ...(categoryId === undefined ? {} : { categoryId }) });

test('booking with a new category creates or reuses it in the same award', () => {
  const original = empty();
  const input = { name: '一起吃早饭', points: 5, newCategoryName: ' 饮食习惯 ', saveAsTemplate: true };
  const saved = apply(original, 'points.add', input);
  const category = saved.pointCategories.find(row => row.name === '饮食习惯');
  assert.ok(category);
  assert.equal(saved.points[0].categoryId, category.id);
  assert.equal(saved.pointItems[0].categoryId, category.id);
  assert.equal(saved.appliedActions.length, original.appliedActions.length + 1);
  const second = apply(saved, 'points.add', { ...input, saveAsTemplate: false });
  assert.equal(second.pointCategories.length, saved.pointCategories.length);
  assert.equal(second.points[1].categoryId, category.id);
  const archived = save(second, { id: category.id, archived: true });
  for (const extra of [{}, {newCategoryName:'未分类'}, {newCategoryName:'亲子阅读', categoryId:'study'}, {newCategoryName:'亲子阅读', points:0}]) {
    assert.throws(() => apply(archived, 'points.add', { ...input, ...extra }));
  }
  assert.equal(archived.points.length, 2);
  assert.ok(!archived.pointCategories.some(row => row.name === '亲子阅读'));
  assert.deepEqual(original, empty());
});

test('old families see independent default categories without assigning old awards or templates', () => {
  const legacy = M.createSeed(now);
  delete legacy.pointCategories;
  const original = structuredClone(legacy);
  const categories = M.pointCategories(legacy);
  assert.deepEqual(categories, M.pointCategories(empty()));
  assert.deepEqual(categories.map(row => row.name), ['学习', '运动', '家务', '生活习惯']);
  categories[0].name = '外部改名';
  assert.equal(M.pointCategories(legacy)[0].name, '学习');
  const normalized = M.normalize(legacy);
  assert.deepEqual(normalized.points, original.points);
  assert.deepEqual(normalized.pointItems, original.pointItems);
  assert.deepEqual(normalized.pointCategories, empty().pointCategories);
  const report = M.categoryAnalysis(legacy, now);
  assert.equal(report.rows.length, 1);
  assert.equal(report.rows[0].categoryId, '');
  assert.equal(report.rows[0].name, '未分类');
  assert.deepEqual(legacy, original);
});

test('award categories survive template changes, category archive/restore, and an explicit historical correction', () => {
  let state = save(empty(), { name: '  音乐  ' });
  const music = state.pointCategories.at(-1).id;
  const photoIds = ['b925481c-3b8a-4d2e-817c-e4ada7393d37'];
  state = apply(state, 'points.add', { name: '练琴', points: 4, reason: '完整弹完', categoryId: music, saveAsTemplate: true, photoIds });
  const initial = structuredClone(state.points[0]), item = state.pointItems[0];
  assert.equal(item.categoryId, music);
  state = apply(state, 'points.add', { itemId: item.id });
  assert.equal(state.points.at(-1).categoryId, music);
  state = apply(state, 'points.add', { itemId: item.id, categoryId: '' });
  assert.equal(state.points.at(-1).categoryId, '');
  state = save(state, { id: music, name: '器乐', archived: true });
  assert.equal(M.categoryAnalysis(state, now).rows[0].name, '器乐');
  state = apply(state, 'pointItem.save', { item: { id: item.id, reason: '第二首', categoryId: music } });
  assert.equal(state.pointItems[0].categoryId, music);
  state = apply(state, 'points.add', { itemId: item.id });
  assert.equal(state.points.at(-1).categoryId || '', '');
  assert.deepEqual(state.points[0], initial);
  assert.throws(() => award(state, '另一首', music), /停用/);
  assert.throws(() => save(state, { name: '器乐' }), /名称已使用/);
  state = save(state, { id: music, archived: false });
  state = apply(state, 'points.add', { itemId: item.id });
  assert.equal(state.points.at(-1).categoryId, music);
  state = apply(state, 'pointItem.save', { item: { id: item.id, categoryId: 'study' } });
  const totals = M.totals(state);
  const correction = { id: 'classify-once', type: 'points.categorize', pointId: initial.id, categoryId: 'study' };
  state = M.apply(state, correction, now);
  assert.deepEqual(state.points[0], { ...initial, categoryId: 'study' });
  assert.equal(state.points[1].categoryId, music);
  assert.deepEqual(M.totals(state), totals);
  assert.equal(M.apply(state, correction, now), state);
  assert.deepEqual(M.normalize(JSON.parse(JSON.stringify(state))), state);
});

test('category validation rejects wrong references, reserved or repeated names and unrelated ledger changes', () => {
  const state = save(award(empty(), '第一笔'), { name: 'Music' });
  for (const category of [{}, { name: '  ' }, { name: '未分类' }, { name: 'x'.repeat(25) }, { name: ' music ' },
    { name: '学习' }, { name: '舞蹈', archived: 1 }, { id: 'other-family', name: '音乐' }, { name: '舞蹈', points: 5 }]) {
    assert.throws(() => save(state, category), /分类|名称/);
  }
  const archived = save(state, { id: 'study', archived: true });
  const before = structuredClone(archived), pointId = state.points[0].id;
  for (const categoryId of ['study', 'not-in-family', false, 0, null, {}]) {
    assert.throws(() => award(archived, '错分类', categoryId), /分类/);
    assert.throws(() => apply(archived, 'pointItem.save', { item: { name: '错模板', points: 5, categoryId } }), /分类/);
    assert.throws(() => apply(archived, 'points.categorize', { pointId, categoryId }), /分类/);
  }
  for (const extra of [{ points: 900 }, { at: now }, { photoIds: [] }, { name: '改写历史' }]) {
    assert.throws(() => apply(archived, 'points.categorize', { pointId, categoryId: 'chores', ...extra }), /客户端字段/);
  }
  assert.throws(() => apply(archived, 'points.categorize', { pointId }), /分类/);
  assert.throws(() => apply(archived, 'points.categorize', { pointId: 'redeem-gift', categoryId: '' }), /加分记录不存在/);
  assert.deepEqual(archived, before);
  for (const change of [s => { s.points[0].categoryId = 'missing'; }, s => { s.pointCategories[1].id = 'study'; },
    s => { s.pointCategories[1].name = '学习'; }, s => { s.pointCategories[0].archived = 'false'; }]) {
    const broken = structuredClone(state);
    change(broken);
    assert.throws(() => M.normalize(broken), /分类/);
  }
});

test('suggestions honor exact templates and family records before vocabulary, including an explicit unclassified choice', () => {
  let state = save(empty(), { name: '艺术' });
  const art = state.pointCategories.at(-1).id;
  const suggest = (name, extra) => M.suggestPointCategory(state, { name, ...extra });
  assert.equal(suggest('自主阅读'), 'study');
  assert.equal(suggest('新动作', { reason: '坚持跳绳' }), 'exercise');
  assert.equal(suggest('扫地'), 'chores');
  assert.equal(suggest('刷牙'), 'habits');
  assert.equal(suggest('艺术'), art);
  assert.equal(suggest('跑步后拖地'), '');
  assert.equal(suggest('一次挑战'), '');
  state = award(state, '练习合奏', art);
  state = apply(state, 'pointItem.save', { item: { name: '练习合奏', points: 3 } });
  assert.equal(suggest('', { itemId: state.pointItems.at(-1).id }), art);
  state = award(state, '自主阅读', art);
  assert.equal(suggest(' 自主阅读 '), art);
  state = award(state, '自主阅读', 'study');
  assert.equal(suggest('自主阅读'), '', 'equal evidence stays ambiguous');
  state = award(state, '自主阅读', art);
  assert.equal(suggest('自主阅读'), art);
  state = apply(state, 'pointItem.save', { item: { name: '自主阅读', points: 3, categoryId: 'habits' } });
  const item = state.pointItems.at(-1).id;
  assert.equal(suggest('自主阅读'), 'habits');
  assert.equal(suggest('另写的标题', { itemId: item }), 'habits');
  state = apply(state, 'pointItem.save', { item: { name: '自主阅读', points: 5, categoryId: 'study' } });
  assert.equal(suggest('自主阅读'), '');
  state = apply(state, 'pointItem.save', { item: { id: item, categoryId: '' } });
  state = apply(state, 'pointItem.save', { item: { id: item, points: 9 } });
  assert.equal(suggest('自主阅读', { itemId: item }), '');
  state = apply(state, 'points.add', { name: '跳绳', points: 3, categoryId: '', saveAsTemplate: true });
  assert.equal(suggest('跳绳'), '');
  const saved = state.pointItems.at(-1);
  assert.equal(saved.categoryId, '');
  state = apply(state, 'pointItem.delete', { itemId: saved.id });
  assert.equal(suggest('跳绳'), '', 'explicit historical unclassified survives removal of its template');
  state = save(state, { id: 'exercise', name: '绘画' });
  assert.equal(suggest('跑步'), '', 'a renamed category can mean something else');
  state = save(state, { id: art, archived: true });
  assert.equal(suggest('艺术'), '');
  assert.equal(suggest('自主阅读', { itemId: 'other-family' }), '');
});

test('meal recommendations use a fitting active family category and respect the meaning of the whole activity', () => {
  let state = empty();
  const suggest = (name, reason) => M.pointCategorySuggestion(state, {name, reason});
  for (const name of ['吃饭很快', '自己按时吃完了午饭', '吃饭不磨蹭', '好好吃早餐']) {
    assert.equal(suggest(name).categoryId, 'habits', name);
  }
  assert.equal(suggest('今天的新进步', '吃饭很快').categoryId, 'habits');
  for (const name of ['吃苦耐劳', '讨论孩子吃饭很快的原因', '做好吃饭前的准备', '买饭盒', '绘画展志愿者']) {
    assert.deepEqual(suggest(name), {}, name);
  }
  assert.equal(suggest('阅读关于吃饭的绘本').categoryId, 'study');
  assert.equal(suggest('吃饭后主动洗碗').categoryId, 'chores');
  state = save(state, {name:'饮食习惯'});
  const specific = state.pointCategories.at(-1).id;
  assert.equal(suggest('吃饭很快').categoryId, specific);
  state = award(state, '吃饭很快', 'chores');
  assert.equal(suggest('吃饭很快').categoryId, 'chores');
  state = apply(state, 'pointItem.save', {item:{name:'吃饭很快', points:3, categoryId:''}});
  assert.equal(suggest('吃饭很快').categoryId, '');
  state = save(state, {id:specific, archived:true});
  assert.equal(suggest('自己吃午饭').categoryId, 'habits');
  state = save(state, {id:'habits', archived:true});
  assert.deepEqual(suggest('自己吃午饭'), {});
  assert.deepEqual(suggest('弹钢琴'), {suggestedCategoryName:'音乐'});
});

test('category comparisons count earned records by two equal Shanghai calendar windows, including previous-only groups', () => {
  let state = empty();
  const add = (when, points, categoryId) => {
    state = apply(state, 'points.add', { name: '测试行为', points, ...(categoryId ? { categoryId } : {}) }, when);
  };
  add('2026-11-17T15:59:59.999Z', 100, 'exercise');
  add('2026-11-17T16:00:00Z', 3, 'exercise');
  add('2026-11-24T15:59:59.999Z', 5, 'study');
  add('2026-11-24T16:00:00Z', 7, 'study');
  add('2026-11-30T16:00:00Z', 11);
  add('2026-12-01T15:59:59.999Z', 2, 'study');
  add('2026-12-01T16:00:00Z', 200, 'chores');
  state = apply(state, 'reward.save', { reward: { name: '礼物', points: 2, category: 'daily' } });
  state = apply(state, 'reward.redeem', { rewardId: state.rewards[0].id });
  state = apply(state, 'pet.buy', { itemId: 'snack', quantity: 1, expectedPoints: 3 });
  state = save(state, { id: 'exercise', name: '户外运动', archived: true });
  assert.deepEqual(M.categoryAnalysis(state, '2026-12-01'), {
    from: '2026-11-25', to: '2026-12-01', previousFrom: '2026-11-18', previousTo: '2026-11-24',
    rows: [
      { categoryId: 'study', name: '学习', points: 9, count: 2, previousPoints: 5, previousCount: 1 },
      { categoryId: 'exercise', name: '户外运动', points: 0, count: 0, previousPoints: 3, previousCount: 1 },
      { categoryId: '', name: '未分类', points: 11, count: 1, previousPoints: 0, previousCount: 0 }
    ]
  });
  const offset = M.categoryAnalysis(state, '2026-12-01', 2, 'Asia/Shanghai', 7);
  assert.equal(offset.from, '2026-11-30');
  assert.equal(offset.previousFrom, '2026-11-23');
  assert.equal(offset.previousTo, '2026-11-24');
  assert.deepEqual(offset.rows[0], { categoryId: 'study', name: '学习', points: 2, count: 1, previousPoints: 5, previousCount: 1 });
  const local = M.categoryAnalysis(state, '2026-12-01', 1, null);
  const localAwards = state.points.filter(row => M.dateKey(row.at) === '2026-12-01');
  assert.equal(local.rows.reduce((sum, row) => sum + row.points, 0), localAwards.reduce((sum, award) => sum + award.points, 0));
  assert.deepEqual(M.categoryAnalysis(empty(), '2024-03-01', 2), {
    from: '2024-02-29', to: '2024-03-01', previousFrom: '2024-02-27', previousTo: '2024-02-28', rows: []
  });
  for (const size of [0, -1, 1.5, '7']) assert.throws(() => M.categoryAnalysis(state, now, size), /天数/);
  assert.throws(() => M.categoryAnalysis(state, now, 4, 'Asia/Shanghai', 2), /对比间隔/);
});

test('categoryAnalysis and home-points safely fall back orphan categoryIds to 未分类, and 200-char action IDs create valid category IDs', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const state = empty();
  state.points.push({ id: 'orphan-point', itemId: '', name: '旧外部记录', points: 6, reason: '', categoryId: 'orphan-category', at: now });
  const report = M.categoryAnalysis(state, now);
  assert.deepEqual(report.rows, [{ categoryId: '', name: '未分类', points: 6, count: 1, previousPoints: 0, previousCount: 0 }]);

  // Exercise home-points.js fallback directly when a record's categoryId is absent from categoryAnalysis rows.
  const sandbox = { window: undefined, self: undefined };
  sandbox.FamilyModel = { ...M, totals: () => ({ earned: 6, spent: 0, available: 6 }) };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '..', 'home-points.js'), 'utf8'), sandbox);
  const summary = sandbox.FamilyHomePoints.analyze({ state, now, zone: 'Asia/Shanghai' });
  assert.equal(summary.recent[0].categoryName, '未分类');
  assert.equal(summary.days[6].points, 6);
  const valid = award(empty(), '有效记录', 'study');
  sandbox.FamilyModel = {
    ...M,
    categoryAnalysis: (...args) => ({ ...M.categoryAnalysis(...args), rows: [] }),
    categoryAnalysisRange: (...args) => ({ ...M.categoryAnalysisRange(...args), rows: [] })
  };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '..', 'home-points.js'), 'utf8'), sandbox);
  const missingBucket = sandbox.FamilyHomePoints.analyze({ state: valid, now, zone: 'Asia/Shanghai' });
  assert.equal(missingBucket.recent[0].categoryName, '未分类');
  assert.equal(missingBucket.days[6].points, 5);

  const longActionId = 'a'.repeat(200);
  let longState = M.apply(empty(), { id: longActionId, type: 'pointCategory.save', category: { name: '长标识分类' } }, now, 'Asia/Shanghai');
  const created = longState.pointCategories.at(-1);
  assert.equal(created.id, 'category-' + longActionId);
  assert.deepEqual(M.normalize(JSON.parse(JSON.stringify(longState))), longState);
  longState = M.apply(longState, { id: 'award-under-long-cat', type: 'points.add', name: '测试', points: 3, categoryId: created.id }, now, 'Asia/Shanghai');
  assert.equal(longState.points.at(-1).categoryId, created.id);
  longState = M.apply(longState, { id: 'archive-long-cat', type: 'pointCategory.save', category: { id: created.id, archived: true } }, now, 'Asia/Shanghai');
  assert.equal(longState.pointCategories.find(row => row.id === created.id).archived, true);
});

test('categoryAnalysisRange aggregates arbitrary closed date ranges across months and years', () => {
  let state = empty();
  state = M.apply(state, { id: 'r-prev', type: 'points.add', name: '上年学习', points: 4, categoryId: 'study', at: '2026-12-20T10:00:00Z' }, '2026-12-20T10:00:00Z', 'Asia/Shanghai');
  state = M.apply(state, { id: 'r-in-1', type: 'points.add', name: '跨年阅读', points: 6, categoryId: 'study', at: '2026-12-28T10:00:00Z' }, '2026-12-28T10:00:00Z', 'Asia/Shanghai');
  state = M.apply(state, { id: 'r-in-2', type: 'points.add', name: '新年散步', points: 3, categoryId: 'exercise', at: '2027-01-03T10:00:00Z' }, '2027-01-03T10:00:00Z', 'Asia/Shanghai');
  state.points.push({ id: 'orphan-r', itemId: '', name: '孤儿记录', points: 2, reason: '', categoryId: 'gone-id', at: '2027-01-02T10:00:00Z' });
  const range = M.categoryAnalysisRange(state, '2026-12-25', '2027-01-03', 'Asia/Shanghai');
  assert.equal(range.from, '2026-12-25');
  assert.equal(range.to, '2027-01-03');
  assert.equal(range.days, 10);
  assert.equal(range.previousFrom, '2026-12-15');
  assert.equal(range.previousTo, '2026-12-24');
  const rows = new Map(range.rows.map(row => [row.categoryId, row]));
  assert.deepEqual(rows.get('study'), { categoryId: 'study', name: '学习', points: 6, count: 1, previousPoints: 4, previousCount: 1 });
  assert.deepEqual(rows.get('exercise'), { categoryId: 'exercise', name: '运动', points: 3, count: 1, previousPoints: 0, previousCount: 0 });
  assert.deepEqual(rows.get(''), { categoryId: '', name: '未分类', points: 2, count: 1, previousPoints: 0, previousCount: 0 });

  const singleDay = M.categoryAnalysisRange(state, '2027-01-03', '2027-01-03', 'Asia/Shanghai');
  assert.equal(singleDay.days, 1);
  assert.equal(singleDay.previousFrom, '2027-01-02');
  assert.equal(singleDay.previousTo, '2027-01-02');
  assert.equal(singleDay.rows.find(r => r.categoryId === 'exercise').points, 3);
  assert.equal(singleDay.rows.find(r => r.categoryId === '').previousPoints, 2);

  for (const [f, t, err] of [['bad', '2026-12-01', /YYYY-MM-DD/], ['2026-12-01', 'bad', /YYYY-MM-DD/], ['2026-12-05', '2026-12-01', /晚于/]]) {
    assert.throws(() => M.categoryAnalysisRange(state, f, t, 'Asia/Shanghai'), err);
  }
});

test('pointCategory.delete removes category cleanly, migrates points/items/requests, preserves totals/photos, and validates inputs', () => {
  let state = empty();
  state = M.apply(state, { id: 'p-study', type: 'points.add', name: '看书', points: 5, categoryId: 'study', at: '2026-12-01T08:00:00Z', photoIds: ['11111111-1111-4111-8111-111111111111'], saveAsTemplate: true }, now, 'Asia/Shanghai');
  state = M.apply(state, { id: 'p-chores', type: 'points.add', name: '收玩具', points: 3, categoryId: 'chores', at: '2026-12-01T09:00:00Z' }, now, 'Asia/Shanghai');
  state = M.apply(state, { id: 'req-study', type: 'points.request', name: '背古诗', points: 4, categoryId: 'study' }, now, 'Asia/Shanghai');
  // Seed a historical pointRequest still carrying categoryId directly.
  state.pointRequests.push({ id: 'preq-hist', name: '练习钢琴', points: 4, reason: '', itemId: '', categoryId: 'study', status: 'pending', createdAt: now, updatedAt: now, photoIds: [], reviewNote: '', pointId: '' });

  // 1. Delete unused category ('exercise').
  const beforeUnusedTotals = M.totals(state);
  const afterUnused = apply(state, 'pointCategory.delete', { categoryId: 'exercise' });
  assert.ok(!M.pointCategories(afterUnused).some(row => row.id === 'exercise'));
  assert.deepEqual(M.totals(afterUnused), beforeUnusedTotals);

  // 2. Delete 'study' defaulting to '' (未分类) — points, balance, timestamp, photos intact; template & request migrated.
  const delAction = { id: 'del-study-uncat', type: 'pointCategory.delete', categoryId: 'study' };
  const afterUncat = M.apply(afterUnused, delAction, now, 'Asia/Shanghai');
  assert.ok(!M.pointCategories(afterUncat).some(row => row.id === 'study'));
  assert.deepEqual(M.totals(afterUncat), beforeUnusedTotals);
  const movedPoint = afterUncat.points.find(p => p.id === 'points-p-study');
  assert.equal(movedPoint.categoryId, '');
  assert.equal(movedPoint.points, 5);
  assert.equal(movedPoint.at, '2026-12-01T08:00:00.000Z');
  assert.deepEqual(movedPoint.photoIds, ['11111111-1111-4111-8111-111111111111']);
  assert.equal(afterUncat.pointItems[0].categoryId, '');
  assert.equal(afterUncat.pointRequests.find(r => r.id === 'preq-hist').categoryId, '');
  assert.equal(afterUncat.points.find(p => p.id === 'points-p-chores').categoryId, 'chores');

  // Idempotent replay with same action.id leaves state identical and does not throw.
  const replayed = M.apply(afterUncat, delAction, now, 'Asia/Shanghai');
  assert.deepEqual(replayed, afterUncat);

  // 3. Delete 'chores' migrating to 'habits'.
  const afterMove = apply(afterUncat, 'pointCategory.delete', { categoryId: 'chores', moveTo: 'habits' });
  assert.ok(!M.pointCategories(afterMove).some(row => row.id === 'chores'));
  assert.equal(afterMove.points.find(p => p.id === 'points-p-chores').categoryId, 'habits');
  assert.deepEqual(M.totals(afterMove), beforeUnusedTotals);

  // 4. Reject invalid delete inputs and archived targets.
  const withArchived = save(afterMove, { id: 'habits', archived: true });
  assert.throws(() => apply(withArchived, 'pointCategory.delete', { categoryId: '' }), /标识无效/);
  assert.throws(() => apply(withArchived, 'pointCategory.delete', { categoryId: 'missing' }), /分类不存在/);
  assert.throws(() => apply(withArchived, 'pointCategory.delete', { categoryId: 'habits', moveTo: 'habits' }), /相同/);
  assert.throws(() => apply(withArchived, 'pointCategory.delete', { categoryId: 'habits', moveTo: 'nope' }), /目标分类/);
  const plusNew = save(withArchived, { name: '审美' });
  const aestheticId = plusNew.pointCategories.find(c => c.name === '审美').id;
  assert.throws(() => apply(plusNew, 'pointCategory.delete', { categoryId: aestheticId, moveTo: 'habits' }), /目标分类/);
});

test('previewBatchCategorize and points.categorizeBatch filter by uncategorized/date/selector, reject overlaps/archived targets, and apply atomically', () => {
  let state = empty();
  state = M.apply(state, { id: 'p-read-1', type: 'points.add', name: '自主阅读', points: 5, reason: '绘本' }, '2026-11-30T15:59:59.999Z', 'Asia/Shanghai');
  state = M.apply(state, { id: 'p-read-2', type: 'points.add', name: '自主阅读', points: 6, reason: '故事书' }, '2026-11-30T16:00:00Z', 'Asia/Shanghai');
  state = M.apply(state, { id: 'p-run-1', type: 'points.add', name: '跳绳', points: 4, photoIds: ['22222222-2222-4222-8222-222222222222'] }, '2026-12-01T09:00:00Z', 'Asia/Shanghai');
  state = M.apply(state, { id: 'p-clean-1', type: 'points.add', name: '扫地', points: 3 }, '2026-12-01T10:00:00Z', 'Asia/Shanghai');
  state = M.apply(state, { id: 'p-done-1', type: 'points.add', name: '自主阅读', points: 8, categoryId: 'habits' }, '2026-12-01T11:00:00Z', 'Asia/Shanghai');
  const before = structuredClone(state), beforeTotals = M.totals(state);

  assert.equal(M.allowsParentDevice({ type: 'points.categorizeBatch' }, 2), true);
  assert.equal(M.allowsParentDevice({ type: 'points.categorizeBatch' }, 1), false);

  // Date filter uses Shanghai calendar days; onlyUncategorized defaults to true so p-done-1 stays untouched.
  const preview = M.previewBatchCategorize(state, {
    from: '2026-12-01',
    to: '2026-12-01',
    assignments: [
      { name: '自主阅读', categoryId: 'study' },
      { pointIds: ['points-p-run-1'], categoryId: 'exercise' },
      { name: '扫地', categoryId: 'study' }
    ]
  }, 'Asia/Shanghai');
  assert.equal(preview.totalMatched, 3);
  assert.deepEqual(preview.changes.map(c => [c.pointId, c.categoryId]), [
    ['points-p-read-2', 'study'],
    ['points-p-run-1', 'exercise'],
    ['points-p-clean-1', 'study']
  ]);
  assert.deepEqual(preview.byAssignment.map(row => [row.index, row.count, row.points]), [
    [0, 1, 6],
    [1, 1, 4],
    [2, 1, 3]
  ]);
  assert.deepEqual(preview.byCategory, [
    { categoryId: 'study', categoryName: '学习', count: 2, points: 9 },
    { categoryId: 'exercise', categoryName: '运动', count: 1, points: 4 }
  ]);
  assert.deepEqual(state, before);

  // Empty match returns 0 in preview, but M.apply rejects.
  const emptyPreview = M.previewBatchCategorize(state, {
    from: '2026-12-05',
    assignments: [{ all: true, categoryId: 'study' }]
  }, 'Asia/Shanghai');
  assert.equal(emptyPreview.totalMatched, 0);
  assert.deepEqual(emptyPreview.changes, []);
  assert.deepEqual(emptyPreview.byCategory, []);
  assert.throws(() => apply(state, 'points.categorizeBatch', {
    from: '2026-12-05',
    assignments: [{ all: true, categoryId: 'study' }]
  }), /没有符合条件/);

  // Apply and verify idempotent replay, preserved totals/photos/existing categories.
  const batchAction = {
    id: 'batch-1',
    type: 'points.categorizeBatch',
    from: '2026-12-01',
    to: '2026-12-01',
    assignments: [
      { name: '自主阅读', categoryId: 'study' },
      { pointIds: ['points-p-run-1'], categoryId: 'exercise' }
    ]
  };
  const updated = M.apply(state, batchAction, now, 'Asia/Shanghai');
  assert.equal(updated.points.find(p => p.id === 'points-p-read-1').categoryId || '', '');
  assert.equal(updated.points.find(p => p.id === 'points-p-read-2').categoryId, 'study');
  assert.equal(updated.points.find(p => p.id === 'points-p-run-1').categoryId, 'exercise');
  assert.deepEqual(updated.points.find(p => p.id === 'points-p-run-1').photoIds, ['22222222-2222-4222-8222-222222222222']);
  assert.equal(updated.points.find(p => p.id === 'points-p-done-1').categoryId, 'habits');
  assert.deepEqual(M.totals(updated), beforeTotals);
  assert.equal(M.apply(updated, batchAction, now, 'Asia/Shanghai'), updated);

  // onlyUncategorized: false skips already-matching records and allows '' to uncategorize.
  const skipPreview = M.previewBatchCategorize(updated, {
    onlyUncategorized: false,
    assignments: [
      { pointIds: ['points-p-read-2', 'points-p-done-1'], categoryId: 'study' },
      { pointIds: ['points-p-run-1'], categoryId: '' }
    ]
  }, 'Asia/Shanghai');
  assert.deepEqual(skipPreview.changes.map(c => [c.pointId, c.categoryId]), [
    ['points-p-done-1', 'study'],
    ['points-p-run-1', '']
  ]);
  assert.equal(skipPreview.totalMatched, 2);
  assert.throws(() => apply(updated, 'points.categorizeBatch', {
    onlyUncategorized: false,
    assignments: [{ pointIds: ['points-p-read-2'], categoryId: 'study' }]
  }), /没有符合条件/);

  // Overlap rejection, archived target rejection, '' under onlyUncategorized=true, and bad dates/selectors.
  assert.throws(() => M.previewBatchCategorize(updated, {
    assignments: [
      { name: '扫地', categoryId: 'chores' },
      { all: true, categoryId: 'habits' }
    ]
  }, 'Asia/Shanghai'), /重复匹配/);
  assert.throws(() => M.previewBatchCategorize(updated, {
    onlyUncategorized: false,
    assignments: [
      { pointIds: ['points-p-read-2'], categoryId: 'study' },
      { pointIds: ['points-p-read-2'], categoryId: 'exercise' }
    ]
  }, 'Asia/Shanghai'), /重复匹配/);

  const archived = save(updated, { id: 'chores', archived: true });
  assert.throws(() => apply(archived, 'points.categorizeBatch', {
    assignments: [{ name: '扫地', categoryId: 'chores' }]
  }), /停用/);
  assert.throws(() => apply(archived, 'points.categorizeBatch', {
    assignments: [{ name: '扫地', categoryId: '' }]
  }), /启用分类/);
  assert.throws(() => apply(archived, 'points.categorizeBatch', {
    assignments: [{ name: '扫地', categoryId: 'missing' }]
  }), /不存在/);
  assert.throws(() => apply(archived, 'points.categorizeBatch', {
    from: '2026-12-03',
    to: '2026-12-01',
    assignments: [{ all: true, categoryId: 'study' }]
  }), /晚于/);
  assert.throws(() => apply(archived, 'points.categorizeBatch', {
    assignments: [{ name: '扫地', all: true, categoryId: 'study' }]
  }), /三选一/);
  assert.throws(() => apply(archived, 'points.categorizeBatch', {
    assignments: [{ all: false, categoryId: 'study' }]
  }), /true/);
  assert.throws(() => apply(archived, 'points.categorizeBatch', {
    assignments: [{ pointIds: ['missing-point'], categoryId: 'study' }]
  }), /加分记录不存在/);
  assert.throws(() => apply(archived, 'points.categorizeBatch', {
    assignments: [{ all: true, categoryId: 'study' }],
    extra: 1
  }), /客户端字段/);
});

test('category note records why a category was created, preserves across renames, clears cleanly, and validates boundaries', () => {
  const baseline = empty();
  let state = save(baseline, { name: '音乐', note: '  鼓励每天练琴和乐理打卡  ' });
  const music = state.pointCategories.at(-1);
  assert.equal(music.note, '鼓励每天练琴和乐理打卡');
  assert.deepEqual(M.pointCategories(state).at(-1), {
    id: music.id,
    name: '音乐',
    archived: false,
    note: '鼓励每天练琴和乐理打卡'
  });

  state = save(state, { id: music.id, name: '器乐' });
  assert.equal(state.pointCategories.at(-1).name, '器乐');
  assert.equal(state.pointCategories.at(-1).note, '鼓励每天练琴和乐理打卡');

  state = save(state, { id: music.id, note: '重点记录钢琴练习与听音' });
  assert.equal(state.pointCategories.at(-1).note, '重点记录钢琴练习与听音');

  state = save(state, { id: music.id, note: '   ' });
  assert.equal(Object.hasOwn(state.pointCategories.at(-1), 'note'), false);

  state = save(state, { name: '审美', note: '   ' });
  assert.equal(Object.hasOwn(state.pointCategories.at(-1), 'note'), false);
  assert.deepEqual(M.normalize(JSON.parse(JSON.stringify(state))), state);

  const untrimmed = structuredClone(state);
  untrimmed.pointCategories.at(-1).note = '  去博物馆与看画展  ';
  assert.equal(M.normalize(untrimmed).pointCategories.at(-1).note, '去博物馆与看画展');

  for (const invalidNote of [123, true, {}, 'x'.repeat(201)]) {
    assert.throws(() => save(state, { name: '探索', note: invalidNote }), /分类备注/);
    const broken = structuredClone(state);
    broken.pointCategories[0].note = invalidNote;
    assert.throws(() => M.normalize(broken), /分类备注/);
  }
});

test('points.categorizeBatch accepts 60 to 100 behavior assignments and rejects 101', () => {
  for (const count of [60, 100]) {
    let state = empty();
    const assignments = [];
    for (let i = 1; i <= count; i++) {
      const name = '行为' + String(i).padStart(3, '0');
      state = M.apply(state, { id: 'p-' + i, type: 'points.add', name, points: 2 }, '2026-12-01T10:00:00Z', 'Asia/Shanghai');
      assignments.push({ name, categoryId: i % 2 === 0 ? 'study' : 'habits' });
    }
    const beforeTotals = M.totals(state);
    const preview = M.previewBatchCategorize(state, { assignments }, 'Asia/Shanghai');
    assert.equal(preview.totalMatched, count);
    const next = apply(state, 'points.categorizeBatch', { assignments });
    assert.equal(next.points.length, count);
    assert.ok(next.points.every(row => row.categoryId === 'study' || row.categoryId === 'habits'));
    assert.deepEqual(M.totals(next), beforeTotals);
  }
  const overLimit = Array.from({ length: 101 }, (_, idx) => ({ name: '超限' + idx, categoryId: 'study' }));
  assert.throws(() => apply(empty(), 'points.categorizeBatch', { assignments: overLimit }), /1 至 100 条/);
});
