'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const M = require('../model.js');
const Home = require('../home-points.js');
const zone = 'Asia/Shanghai';
const now = '2026-11-20T16:05:00.000Z';
const empty = () => M.createEmptyFamily({ childName: '合成核对宝' }, now);
function point(id, at, points, name = '自主阅读', itemId = '') {
  return { id, at, points, name, itemId, reason: '' };
}
function item(id, name, points, reason = '') { return { id, name, points, reason, enabled: true }; }
function redemption(id, at, points = 2) {
  return { id, at, points, rewardId: 'reward-test', name: '彩虹铅笔', category: 'daily', note: '' };
}

test('reminder dynamics show only current early completions in completion-time order', () => {
  const state = empty();
  state.tasks = [
    { id: 'early-old', title: '提前读书', date: '2026-11-25', done: true, deleted: false, completionStatus: 'completed_early', completedAt: '2026-11-20T16:00:00.000Z' },
    { id: 'early-new', title: '提前整理', date: '2026-11-26', done: true, deleted: false, completionStatus: 'completed_early', completedAt: '2026-11-20T17:00:00.000Z' },
    { id: 'ordinary', title: '今天完成', date: '2026-11-20', done: true, deleted: false, completionStatus: 'completed', completedAt: '2026-11-20T18:00:00.000Z' },
    { id: 'cancelled', title: '已取消提前完成', date: '2026-11-27', done: true, deleted: false, cancelled: true, completionStatus: 'completed_early', completedAt: '2026-11-20T19:00:00.000Z' },
    { id: 'deleted', title: '已删除提前完成', date: '2026-11-27', done: true, deleted: true, completionStatus: 'completed_early', completedAt: '2026-11-20T19:00:00.000Z' }
  ];
  const html = Home.reminderDynamics({ state, zone });
  assert.match(html, /提醒动态/);
  assert.match(html, /提前整理/);
  assert.match(html, /提前读书/);
  assert.doesNotMatch(html, /今天完成|已删除提前完成|已取消提前完成/);
  assert.ok(html.indexOf('提前整理') < html.indexOf('提前读书'));
  state.tasks[0].completionStatus = 'pending';
  state.tasks[0].done = false;
  const refreshed = Home.reminderDynamics({ state, zone });
  assert.match(refreshed, /提前整理/);
  assert.doesNotMatch(refreshed, /提前读书/);
});

test('seven-day summary counts Shanghai civil days across midnight and the start boundary', () => {
  const state = empty();
  state.points = [
    point('outside', '2026-11-14T15:59:59.999Z', 1),
    point('first', '2026-11-14T16:00:00.000Z', 2),
    point('yesterday', '2026-11-20T15:59:59.999Z', 3),
    point('today', '2026-11-20T16:00:00.000Z', 5)
  ];
  const summary = Home.analyze({ state, now, zone });
  assert.equal(summary.today, '2026-11-21');
  assert.equal(summary.from, '2026-11-15');
  assert.equal(summary.earned, 10);
  assert.equal(summary.count, 3);
  assert.equal(summary.activeDays, 3);
  assert.equal(summary.todayEarned, 5);
  assert.equal(summary.todayCount, 1);
  assert.deepEqual(summary.days.map(day => day.points), [2, 0, 0, 0, 0, 3, 5]);
  assert.equal(summary.days[6].records[0].id, 'today');
  assert.equal(summary.totals.earned, 11, 'historical balance includes the older record');
});

test('Shanghai day boundaries ignore the device zone and offline mode follows the device', () => {
  const script = `
    const assert = require('node:assert/strict');
    const M = require('./model.js');
    const Home = require('./home-points.js');
    const now = ${JSON.stringify(now)};
    const state = M.createEmptyFamily({childName:'合成日期宝'}, now);
    state.points = [${JSON.stringify(point('midnight', '2026-11-20T16:00:00.000Z', 7))}];
    const shanghai = Home.analyze({state,now,zone:'Asia/Shanghai'});
    assert.equal(shanghai.today,'2026-11-21');
    assert.equal(shanghai.todayEarned,7);
    assert.deepEqual(shanghai.days.map(day=>day.count),[0,0,0,0,0,0,1]);
    const local = Home.analyze({state,now});
    assert.equal(local.today,M.dateKey(now));
    assert.equal(local.todayEarned,7);
    assert.equal(local.days[6].key,M.dateKey(now));
  `;
  for (const timezone of ['Asia/Shanghai', 'America/Los_Angeles', 'UTC', 'Pacific/Apia']) {
    const result = spawnSync(process.execPath, ['-e', script], {
      cwd: path.resolve(__dirname, '..'), env: { ...process.env, TZ: timezone }, encoding: 'utf8', timeout: 15000
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, timezone + ': ' + result.stderr);
  }
});

test('weekly categories compare recorded encouragement with the preceding seven days and retain unclassified awards', () => {
  let state = empty();
  const learning = M.pointCategories(state).find(row => row.name === '学习');
  function award(key, at, points, categoryId) {
    state = M.apply(state, {id:key,type:'points.add',name:'读书',points,at,categoryId}, at, zone);
  }
  award('older', '2026-11-14T12:00:00Z', 2, learning.id);
  award('newer', '2026-11-20T12:00:00Z', 5, learning.id);
  award('unclassified', '2026-11-20T13:00:00Z', 1, '');
  const html = Home.summaryBody({summary:Home.analyze({state,now,zone})});
  assert.match(html, /<span class="insight-tag">增长最多<\/span><strong>学习<\/strong><span>5 分 · 1 次（较上个 7 天 \+3 分）<\/span>/);
  assert.match(html, /11月8日至11月14日/);
  assert.match(html, /<th scope="row"><button [^>]*data-action="home-category" data-id="">未分类<\/button><\/th>/);
  assert.match(html, /data-action="point-categories"/);
  const blank = Home.summaryBody({summary:Home.analyze({state:empty(),now,zone})});
  assert.match(blank, /这两周暂无加分记录/);
  assert.doesNotMatch(blank, /points-category-insight/);
});

test('same-name templates stay separate while repeated custom names count together', () => {
  const state = empty();
  state.pointItems = [item('reading-a', '阅读', 5, '读绘本'), item('reading-b', '阅读', 10, '读章节书')];
  state.points = [
    point('one', '2026-11-20T16:01:00.000Z', 5, '阅读', 'reading-a'),
    point('two', '2026-11-20T16:02:00.000Z', 6, '阅读', 'reading-a'),
    point('three', '2026-11-20T16:03:00.000Z', 10, '阅读', 'reading-b'),
    point('four', '2026-11-20T16:03:20.000Z', 3, '阅读'),
    point('five', '2026-11-20T16:04:00.000Z', 2, '阅读')
  ];
  const summary = Home.analyze({ state, now, zone });
  assert.equal(summary.behaviors.length, 3);
  const a = summary.behaviors.find(group => group.itemId === 'reading-a');
  const b = summary.behaviors.find(group => group.itemId === 'reading-b');
  const custom = summary.behaviors.find(group => !group.itemId);
  assert.deepEqual([a.count, a.points], [2, 11]);
  assert.deepEqual([b.count, b.points], [1, 10]);
  assert.deepEqual([custom.count, custom.points], [2, 5]);
  assert.match(a.description, /5.*读绘本/);
  assert.match(b.description, /10.*读章节书/);
  assert.equal(summary.behaviors.reduce((total, group) => total + group.count, 0), summary.count);
});

test('recent entries combine all ledger types and sort by recorded time without changing state', () => {
  const state = empty();
  state.points = [point('new', '2026-11-20T16:03:00.000Z', 10), point('old', '2026-11-19T08:00:00.000Z', 40)];
  state.redemptions = [redemption('gift', '2026-11-20T16:04:00.000Z')];
  state.petPurchases = [{ id: 'supply', at: '2026-11-20T16:02:00.000Z', itemId: 'snack', name: '小零食', quantity: 1, unitPoints: 2, points: 2 }];
  const before = JSON.stringify(state);
  const summary = Home.analyze({ state, now, zone });
  assert.deepEqual(summary.recent.map(row => row.id), ['gift', 'new', 'supply']);
  assert.deepEqual(summary.recent.map(row => row.positive), [false, true, false]);
  assert.deepEqual(summary.recent.map(row => row.kindLabel), ['礼品兑换', '加分', '道具购买']);
  assert.equal(summary.recent[0].timeLabel, '今天 00:04');
  assert.equal(summary.totals.available, 46);
  assert.equal(JSON.stringify(state), before);
});

test('same-minute awards show the latest successful entry on home and in seven-day detail', () => {
  const at = M.calendarTimestamp('2026-11-21', '00:04', zone);
  let state = empty();
  for (let index = 1; index <= 4; index += 1) {
    state = M.apply(state, {
      id: 'same-minute-' + index, type: 'points.add', name: '第' + index + '次鼓励', points: index, at
    }, new Date(new Date(now).getTime() + index * 1000), zone);
  }
  const before = JSON.stringify(state), summary = Home.analyze({ state, now, zone });
  assert.equal(state.points.length, 4);
  assert.deepEqual(summary.recent.map(row => row.name), ['第4次鼓励', '第3次鼓励', '第2次鼓励']);
  assert.deepEqual(summary.days[6].records.map(row => row.name), ['第4次鼓励', '第3次鼓励', '第2次鼓励', '第1次鼓励']);
  const html = Home.render({ state, summary }), detail = Home.summaryBody({ summary });
  assert.ok(!html.includes('第1次鼓励'), 'the three home entries include the latest award');
  for (const content of [html, detail]) {
    assert.ok(content.indexOf('第4次鼓励') < content.indexOf('第3次鼓励'));
    assert.ok(content.indexOf('第3次鼓励') < content.indexOf('第2次鼓励'));
  }
  assert.deepEqual([summary.earned, summary.count], [10, 4]);
  assert.equal(JSON.stringify(state), before);
});

test('equal-time awards, redemptions and purchases follow their saved domain action order', () => {
  const at = '2026-11-20T16:04:00.000Z';
  let state = M.apply(empty(), {
    id: 'prepare-gift', type: 'reward.save', reward: { id: 'test-gift', name: '彩虹铅笔', points: 2 }
  }, at, zone);
  for (let index = 1; index <= 4; index += 1) {
    state = M.apply(state, { id: 'mixed-award-' + index, type: 'points.add', name: '连续鼓励' + index, points: 10, at }, at, zone);
  }
  state = M.apply(state, { id: 'mixed-gift', type: 'reward.redeem', rewardId: 'test-gift' }, at, zone);
  state = M.apply(state, { id: 'mixed-supply', type: 'pet.buy', itemId: 'snack', quantity: 1, expectedPoints: 3 }, at, zone);
  let summary = Home.analyze({ state, now, zone });
  assert.deepEqual(summary.recent.map(row => row.id), ['purchase-mixed-supply', 'redeem-mixed-gift', 'points-mixed-award-4']);
  assert.deepEqual(summary.recent.map(row => row.kind), ['purchase', 'redemption', 'points']);
  assert.deepEqual(summary.recent.map(row => row.positive), [false, false, true]);
  assert.deepEqual([summary.earned, summary.count, summary.totals.available], [40, 4, 35]);

  state = M.apply(state, { id: 'mixed-final', type: 'points.add', name: '最后鼓励', points: 3, at }, at, zone);
  const before = JSON.stringify(state);
  summary = Home.analyze({ state, now, zone });
  assert.deepEqual(summary.recent.map(row => row.id), ['points-mixed-final', 'purchase-mixed-supply', 'redeem-mixed-gift']);
  assert.equal(summary.days[6].records[0].id, 'points-mixed-final');
  assert.equal(JSON.stringify(state), before);
});

test('actual recorded time takes priority over action order even within one displayed minute', () => {
  let state = empty();
  const records = [
    ['later-time', '2026-11-20T16:04:50.000Z'],
    ['earlier-time', '2026-11-20T16:04:10.000Z'],
    ['earlier-tie', '2026-11-20T16:04:10.000Z']
  ];
  for (const [id, at] of records) {
    state = M.apply(state, { id, type: 'points.add', name: id, points: 2, at }, now, zone);
  }
  const summary = Home.analyze({ state, now, zone });
  const expected = ['points-later-time', 'points-earlier-tie', 'points-earlier-time'];
  assert.deepEqual(summary.recent.map(row => row.id), expected);
  assert.deepEqual(summary.days[6].records.map(row => row.id), expected);
  assert.deepEqual(summary.recent.map(row => row.timeLabel), Array(3).fill('今天 00:04'));
});

test('legacy equal-time records use reverse ledger order and stable category priority', () => {
  const state = empty(), at = '2026-11-20T16:04:00.000Z';
  state.points = [point('zz-old-award', at, 10), point('aa-new-award', at, 10)];
  state.redemptions = [redemption('zz-old-gift', at), redemption('aa-new-gift', at)];
  state.petPurchases = ['zz-old-supply', 'aa-new-supply'].map(id => ({
    id, at, itemId: 'snack', name: '小零食', quantity: 1, unitPoints: 2, points: 2
  }));
  const before = JSON.stringify(state), summary = Home.analyze({ state, now, zone });
  assert.deepEqual(summary.recent.map(row => row.id), ['aa-new-award', 'zz-old-award', 'aa-new-gift']);
  assert.deepEqual(summary.days[6].records.map(row => row.id), ['aa-new-award', 'zz-old-award']);
  assert.equal(JSON.stringify(state), before);
  const funding = [point('historical-funding', '2026-11-01T08:00:00.000Z', 20)];
  const spending = Home.analyze({ state: { ...state, points: funding }, now, zone });
  assert.deepEqual(spending.recent.map(row => row.id), ['aa-new-gift', 'zz-old-gift', 'aa-new-supply']);
  const supplies = Home.analyze({ state: { ...state, points: funding, redemptions: [] }, now, zone });
  assert.deepEqual(supplies.recent.map(row => row.id), ['aa-new-supply', 'zz-old-supply', 'historical-funding']);
});

test('partially recorded action history has a consistent order without inventing legacy chronology', () => {
  const state = empty(), at = '2026-11-20T16:04:00.000Z';
  state.points = [point('points-logged-first', at, 10), point('points-unlogged', at, 10)];
  state.redemptions = [redemption('redeem-logged-last', at), redemption('legacy-gift', at)];
  state.appliedActions = ['logged-first', 'logged-last'];
  const before = JSON.stringify(state), summary = Home.analyze({ state, now, zone });
  assert.deepEqual(summary.recent.map(row => row.id), ['redeem-logged-last', 'points-logged-first', 'points-unlogged']);
  assert.deepEqual(summary.days[6].records.map(row => row.id), ['points-logged-first', 'points-unlogged']);
  assert.equal(JSON.stringify(state), before);
  state.points.push(point('legacy-later-time', '2026-11-20T16:04:01.000Z', 1));
  assert.equal(Home.analyze({ state, now, zone }).recent[0].id, 'legacy-later-time');
});

test('behavior summaries use the latest equal-time saved name and reason after a template is deleted', () => {
  const at = '2026-11-20T16:04:00.000Z';
  let state = M.apply(empty(), { id: 'prepare-reading', type: 'pointItem.save', item: { id: 'reading', name: '阅读', points: 5 } }, at, zone);
  state = M.apply(state, { id: 'reading-first', type: 'points.add', itemId: 'reading', name: '最初名称', reason: '最初原因', at }, at, zone);
  state = M.apply(state, { id: 'reading-last', type: 'points.add', itemId: 'reading', name: '最近名称', reason: '最近原因', at }, at, zone);
  state = M.apply(state, { id: 'remove-reading', type: 'pointItem.delete', itemId: 'reading' }, at, zone);
  for (const candidate of [state, { ...state, appliedActions: [] }]) {
    const before = JSON.stringify(candidate), summary = Home.analyze({ state: candidate, now, zone });
    assert.equal(summary.behaviors.length, 1);
    assert.equal(summary.behaviors[0].name, '最近名称');
    assert.equal(summary.behaviors[0].description, '最近原因');
    assert.deepEqual([summary.behaviors[0].count, summary.behaviors[0].points], [2, 10]);
    assert.match(Home.summaryBody({summary, weekTab: 'behaviors'}), /常用行为 · 含不同记录名称 · 最近原因/);
    assert.equal(JSON.stringify(candidate), before);
  }
});

test('spending today does not count as encouragement or create invented chart data', () => {
  const state = empty();
  state.points = [point('older', '2026-11-01T08:00:00.000Z', 20)];
  state.redemptions = [redemption('today', '2026-11-20T16:02:00.000Z')];
  const summary = Home.analyze({ state, now, zone });
  assert.equal(summary.count, 0);
  assert.equal(summary.todayEarned, 0);
  assert.equal(summary.todayCount, 0);
  assert.deepEqual(summary.days.map(day => [day.points, day.count]), Array.from({ length: 7 }, () => [0, 0]));
  assert.equal(summary.recent[0].kind, 'redemption');
  const html = Home.render({ state, summary });
  assert.match(html, /这 7 天还没有加分记录/);
  assert.doesNotMatch(html, /<polyline/);
  assert.match(html, /今日获得/);
  assert.match(html, /0 次加分/);
});

test('home and detail render saved content as text and preserve action entrances', () => {
  const state = empty(), hostile = '<img src=x onerror=alert(1)>';
  state.pointItems = [item('safe-item', hostile, 5, '<script>alert(2)</script>')];
  state.points = [{ ...point('safe-record', '2026-11-20T16:01:00.000Z', 5, hostile, 'safe-item'), reason: '<script>alert(3)</script>' }];
  const summary = Home.analyze({ state, now, zone });
  const html = Home.render({ state, summary });
  const detail = Home.summaryBody({ summary });
  for (const content of [html, detail]) {
    assert.ok(!content.includes('<img src=x'));
    assert.ok(!content.includes('<script>'));
    assert.match(content, /&lt;img src=x onerror=alert\(1\)&gt;/);
  }
  assert.match(html, /data-home-mode="points"/);
  for (const action of ['records', 'add-points', 'jump-rewards', 'home-category', 'home-week']) {
    assert.match(html, new RegExp('data-action="' + action + '"'));
  }
  assert.doesNotMatch(html, /快捷加分|data-action="(?:choose-point|all-behaviors)"/);
  assert.match(html, /data-testid="earned-points"/);
  assert.match(html, /data-testid="available-points"/);
  assert.match(detail, /data-testid="home-week-summary"/);
  assert.match(detail, /<details class="points-summary-day" data-date="2026-11-21" open>/);
  assert.match(detail, /<time datetime="2026-11-20T16:01:00.000Z">00:01<\/time>/);
  assert.match(detail, /&lt;script&gt;alert\(3\)&lt;\/script&gt;/);
  assert.match(html, /class="points-record-reason"/);
});

test('recent records group entries by family day and retain a full accessible timestamp after midnight', () => {
  const state = empty();
  state.points = [point('early', '2026-11-20T16:02:00.000Z', 1), point('late', '2026-11-20T16:03:00.000Z', 1)];
  const recentSection = () => Home.render({ state, summary: Home.analyze({ state, now, zone }) }).match(/<section class="points-recent[^]*?<\/section>/)[0];
  let html = recentSection();
  assert.equal((html.match(/>今天</g) || []).length, 1);
  assert.match(html, /aria-label="今天 00:02"/);
  state.points[0].at = '2026-11-20T15:59:00.000Z';
  html = recentSection();
  const groups = [...html.matchAll(/<h3[^>]*><time datetime="([^"]+)">([^<]+)<\/time><\/h3>\s*<ul[^>]*>([\s\S]*?)<\/ul>/g)];
  assert.deepEqual(groups.map(group => [group[1], group[2]]), [['2026-11-21', '今天'], ['2026-11-20', '昨天']]);
  assert.match(groups[0][3], /aria-label="今天 00:03">00:03<\/time>/);
  assert.match(groups[1][3], /aria-label="昨天 23:59">23:59<\/time>/);
  assert.equal((html.match(/>昨天</g) || []).length, 1);
});

test('recent entries keep the recorded reason, redemption type and signed amount next to the correct name', () => {
  const state = empty();
  state.points = [
    { ...point('bag', '2026-11-20T10:58:00Z', 3, '整理书包'), reason: '按明天的课表收好课本' },
    point('meal', '2026-11-20T16:03:00Z', 1, '好好吃饭')
  ];
  state.redemptions = [{ ...redemption('pencil', '2026-11-20T13:17:00Z'), note: '蓝色' }];
  const html = Home.render({ state, summary: Home.analyze({ state, now, zone }) });
  const rows = [...html.matchAll(/<li class="points-recent-row">([\s\S]*?)<\/li>/g)].map(match => match[1]);
  assert.equal(rows.length, 3);
  assert.match(rows[0], /好好吃饭[\s\S]*\+1<small>/);
  assert.doesNotMatch(rows[0], /points-record-reason/);
  assert.match(rows[1], /彩虹铅笔[\s\S]*礼品兑换 · 蓝色[\s\S]*−2<small>/);
  assert.match(rows[2], /18:58[\s\S]*整理书包[\s\S]*按明天的课表收好课本[\s\S]*\+3<small>/);
  assert.equal((html.match(/>昨天<\/time>/g) || []).length, 1);
});

test('empty families have seven zero days and clear empty states', () => {
  const state = empty(), summary = Home.analyze({ state, now, zone });
  assert.deepEqual(summary.totals, { earned: 0, spent: 0, available: 0 });
  assert.equal(summary.recent.length, 0);
  assert.equal(summary.behaviors.length, 0);
  assert.equal(summary.days.length, 7);
  const html = Home.render({ state, summary });
  assert.match(html, /暂无积分记录/);
  assert.match(html, /记下一笔加分，就能看到各分类的对比/);
  assert.match(Home.summaryBody({ summary }), /这 7 天暂无加分记录/);
});

test('the category lines and comparisons use saved awards, including archived and historically uncategorized entries', () => {
  const state = empty();
  state.pointCategories.find(row => row.id === 'exercise').name = '亲子运动';
  state.pointCategories.find(row => row.id === 'exercise').archived = true;
  const categorized = (id, name, at, value, categoryId) => ({ ...point(id, at, value, name), categoryId });
  state.points = [
    categorized('previous', '前一周', '2026-11-14T15:59:59.999Z', 10, 'study'),
    categorized('reading', '周日阅读', '2026-11-14T16:00:00.000Z', 2, 'study'),
    categorized('writing', '周日写字', '2026-11-15T02:01:00.000Z', 3, 'study'),
    categorized('late', '周五读书', '2026-11-20T15:59:59.999Z', 4, 'study'),
    categorized('ball', '周六打球', '2026-11-20T16:00:00.000Z', 3, 'exercise'),
    point('legacy', '2026-11-18T08:00:00Z', 1, '旧记录无分类'),
    categorized('earlier', '更早的家务', '2026-11-11T08:00:00Z', 5, 'chores'),
    categorized('future', '下一天', '2026-11-21T16:00:00.000Z', 6, 'study')
  ];
  state.redemptions = [redemption('gift', now)];
  const before = JSON.stringify(state), summary = Home.analyze({ state, now, zone });
  const rows = new Map(summary.categoryReport.rows.map(row => [row.categoryId, row]));
  assert.deepEqual(rows.get('study').dailyPoints, [5, 0, 0, 0, 0, 4, 0]);
  assert.deepEqual(rows.get('exercise').dailyPoints, [0, 0, 0, 0, 0, 0, 3]);
  assert.deepEqual(rows.get('').dailyPoints, [0, 0, 0, 1, 0, 0, 0]);
  assert.equal(rows.get('study').previousPoints, 10);
  assert.equal(rows.get('study').activeDays, 2);
  assert.equal(rows.get('study').avgPoints, 3);
  assert.equal(rows.get('study').pointsDelta, -1);
  assert.equal(rows.get('study').countDelta, 2);
  assert.equal(rows.get('exercise').archived, true);
  assert.equal(rows.get('chores').avgPoints, null);
  assert.equal(summary.activeDays, 4);
  assert.equal(summary.avgPoints, 2.6);
  assert.deepEqual(summary.zeroCategories.map(c => c.name), ['生活习惯']);
  for (const row of rows.values()) assert.equal(row.dailyPoints.reduce((total, n) => total + n, 0), row.points);
  assert.deepEqual(summary.days.map((_, i) => [...rows.values()].reduce((total, row) => total + row.dailyPoints[i], 0)),
    summary.days.map(day => day.points));
  const chart = Home.categoryTrend({ summary });
  assert.match(chart, /class="cat-period-seg"/);
  assert.doesNotMatch(chart, /<polyline/);
  assert.deepEqual([...chart.matchAll(/data-action="home-category" data-id="([^"]*)"/g)].map(match => match[1]), ['study', 'exercise', '']);
  assert.match(chart, /学习，9 分，3 次/);
  assert.match(chart, /亲子运动，3 分，1 次/);
  assert.match(chart, /未分类，1 分，1 次/);
  assert.match(chart, /class="cat-bar-val"><b>9<\/b><small>分<\/small><\/span>[\s\S]*class="cat-bar-count">3次<\/small>/);
  assert.doesNotMatch(chart, />家务<|>生活习惯</);
  const weekSummaryHtml = Home.summaryBody({ state, summary });
  assert.match(weekSummaryHtml, /学习[\s\S]*9 分[\s\S]*3 次/);
  assert.match(weekSummaryHtml, /<th scope="row"><button [^>]*data-action="home-category" data-id="chores">家务<\/button><\/th>/);
  assert.match(weekSummaryHtml, /亲子运动（已归档）/);
  assert.match(weekSummaryHtml, /3 次 · 2 天<small>次均 3 分/);
  assert.match(weekSummaryHtml, /9 分<\/b><small>69%/);
  assert.doesNotMatch(weekSummaryHtml, /生活习惯|% 增长|能力/);
  assert.match(Home.summaryBody({ state, summary, includeZeros: true }), /生活习惯/);
  assert.equal(JSON.stringify(state), before);

  const filtered = Home.summaryBody({ state, summary, categoryId: 'study' });
  assert.match(filtered, /上个 7 天（11.8 — 11.14）记录了 10 分，1 次/);
  assert.match(filtered, /<option value="category:study" selected>/);
  for (const name of ['周日阅读', '周日写字', '周五读书']) assert.ok(filtered.includes(name));
  for (const name of ['周六打球', '旧记录无分类', '下一天']) assert.ok(!filtered.includes(name));
  const unclassified = Home.summaryBody({ state, summary, categoryId: '' });
  assert.match(unclassified, /<option value="category:" selected>未分类/);
  assert.match(unclassified, /旧记录无分类/);
  assert.doesNotMatch(unclassified, /周六打球|周日阅读/);
  const previousOnly = Home.summaryBody({ state, summary, categoryId: 'chores' });
  assert.match(previousOnly, /近 7 天记了 0 次/);
  assert.match(previousOnly, /记录了 5 分，1 次/);
  assert.doesNotMatch(previousOnly, /<polyline|周六打球|周日阅读/);
});

test('category dates follow the Shanghai reporting day, including a single past day', () => {
  const state = empty();
  state.points = [{ ...point('reading', '2026-11-20T15:59:59Z', 3), categoryId: 'study' }];
  const detail = to => Home.summaryBody({ state, now, zone, period: 'custom', from: '2026-11-20', to, categoryId: 'study' });
  const single = detail('2026-11-20');
  assert.doesNotMatch(single, /NaN|Infinity|viewBox="0 0 0 /);
  assert.match(single, /datetime="2026-11-20"[^>]*>11\.20<\/time>/);
  assert.match(single, /每日分类获分。学习。11月20日 3 分/);
  assert.match(detail('2026-11-21'), /datetime="2026-11-21"[^>]*>今天<\/time>/);
});

test('an open category keeps its scope after another device reclassifies the last award', () => {
  const state = empty();
  state.points = [{ ...point('last', now, 3, '收拾书桌'), categoryId: 'chores' }];
  const detail = Home.summaryBody({ state, summary: Home.analyze({ state, now, zone }), categoryId: 'study' });
  assert.match(detail, /<option value="category:study" selected>学习/);
  assert.match(detail, /近 7 天记了 0 次/);
  assert.doesNotMatch(detail, /收拾书桌|<polyline/);
});

test('only previous-week awards give an honest comparison on an empty home chart', () => {
  const state = empty();
  state.points = [{ ...point('prior', '2026-11-12T12:00:00Z', 8), categoryId: 'study' }];
  const chart = Home.categoryTrend({ state, now, zone });
  assert.match(chart, /上个 7 天共记了 8 分/);
  assert.doesNotMatch(chart, /<polyline|data-action="home-category"/);
});

test('both weeks count their own Shanghai calendar days, awards and points across New Year', () => {
  const state = empty(), today = '2027-01-03';
  state.points = [
    point('too-early', '2026-12-20T15:59:59.999Z', 100),
    point('first-previous', '2026-12-20T16:00:00.000Z', 3),
    point('same-previous-day', '2026-12-20T20:00:00.000Z', 4),
    point('last-previous', '2026-12-27T15:59:59.999Z', 2),
    point('first-current', '2026-12-27T16:00:00.000Z', 7),
    point('today', '2027-01-02T16:00:00.000Z', 1),
    point('too-late', '2027-01-03T16:00:00.000Z', 100)
  ];
  state.redemptions = [redemption('prior-gift', '2026-12-25T12:00:00.000Z'), redemption('current-gift', '2027-01-01T12:00:00.000Z')];
  const summary = Home.analyze({state, today, zone}), prior = summary.previous;
  assert.deepEqual([summary.from, summary.to, summary.earned, summary.count, summary.activeDays], ['2026-12-28', '2027-01-03', 8, 2, 2]);
  assert.deepEqual([prior.earned, prior.count, prior.activeDays], [9, 3, 2]);
  assert.deepEqual(prior.records.map(row => row.id), ['last-previous', 'same-previous-day', 'first-previous']);
  const detailOverview = Home.summaryBody({summary});
  assert.match(detailOverview, /上个 7 天 9 分/);
  assert.match(detailOverview, /上个 7 天 3 次/);
  assert.match(detailOverview, /上个 7 天 2 天/);
  const detailBehaviors = Home.summaryBody({summary, weekTab: 'behaviors'});
  assert.match(detailBehaviors, /data-action="home-behavior" data-id="custom:自主阅读"/);
  assert.match(detailBehaviors, /2 天里记了 2 次/);
  assert.doesNotMatch(detailOverview + detailBehaviors, /% 增长|能力/);
});

test('repeated behavior highlights distinct days and opens only awards for that saved identity', () => {
  const state = empty(), name = '阅读 & 复述';
  state.pointItems = [item('reading-a', name, 3), item('reading-b', name, 3)];
  const record = (id, day, itemId, categoryId) => ({...point(id, M.calendarTimestamp(day, '15:10', zone), 3, name, itemId), categoryId});
  state.points = [
    record('a-prior', '2026-11-14', 'reading-a', 'study'),
    record('b-prior', '2026-11-09', 'reading-b', 'habits'),
    record('a-sunday', '2026-11-15', 'reading-a', 'study'),
    record('a-tuesday', '2026-11-17', 'reading-a', 'study'),
    ...[1, 2, 3].map(n => record('b-' + n, '2026-11-21', 'reading-b', 'habits')),
    record('custom', '2026-11-21', '', '')
  ];
  const summary = Home.analyze({state, now, zone});
  assert.equal(summary.behaviors[0].key, 'item:reading-b', 'the weekly ranking still ranks by total awards');
  const detailBehaviors = Home.summaryBody({summary, weekTab: 'behaviors'});
  assert.match(detailBehaviors, /data-action="home-behavior" data-id="item:reading-a"/);
  assert.match(detailBehaviors, /学习 · 默认 \+3 分/);
  assert.match(detailBehaviors, /2 天里记了 2 次/);
  const selected = Home.summaryBody({state, summary, behaviorKey:'item:reading-a'});
  assert.match(selected, /data-week-filter="behavior:item:reading-a"/);
  assert.match(selected, /近 7 天记了 2 次，共 2 天/);
  assert.match(selected, /上个 7 天（11.8 — 11.14）记录了 3 分，1 次/);
  assert.deepEqual([...selected.matchAll(/data-action="record-detail" data-id="points:([^"]+)"/g)].map(match => match[1]), ['a-tuesday','a-sunday','a-prior']);
  const custom = Home.summaryBody({state, summary, behaviorKey:'custom:' + name});
  assert.match(custom, /data-week-filter="behavior:custom:阅读 &amp; 复述"/);
  assert.deepEqual([...custom.matchAll(/data-action="record-detail" data-id="points:([^"]+)"/g)].map(match => match[1]), ['custom']);
  assert.match(custom, /未分类/);
});

test('indistinguishably named templates still have distinct labels, links and saved receipts', () => {
  const state = empty(), identity = '同一名字';
  state.pointItems = [item('second', identity, 5), item('first', identity, 5)];
  state.points = state.pointItems.map(entry => point('row-' + entry.id, now, entry.points, entry.name, entry.id));
  const summary = Home.analyze({state, now, zone});
  assert.equal(new Set(summary.behaviors.map(group => group.description)).size, 2);
  for (const id of ['first', 'second']) {
    const detail = Home.summaryBody({state, summary, behaviorKey:'item:' + id});
    assert.deepEqual([...detail.matchAll(/data-action="record-detail" data-id="points:([^"]+)"/g)].map(match=>match[1]), ['row-' + id]);
  }
  assert.doesNotMatch(Home.categoryTrend({summary}), /data-action="home-behavior"/, 'two namesakes with one award each are never presented as repeated');
});

test('a category with fewer recorded awards remains inspectable even when its current count is zero', () => {
  const state = empty();
  state.points = [
    {...point('prior-a','2026-11-09T04:00:00Z',3,'归还图书'), categoryId:'study'},
    {...point('prior-b','2026-11-12T04:00:00Z',4,'读绘本'), categoryId:'study'},
    {...point('current','2026-11-20T04:00:00Z',2,'公园散步'), categoryId:'exercise'}
  ];
  const summary = Home.analyze({state, now, zone});
  const all = Home.summaryBody({state, summary});
  assert.match(all, /data-action="home-category" data-id="study"[^>]*aria-label="学习，上个 7 天记了 2 次，近 7 天记了 0 次/);
  const selected = Home.summaryBody({state, summary, categoryId:'study'});
  assert.match(selected, /查看上个 7 天的 2 笔加分/);
  assert.match(selected, /11月12日 12:00/);
  assert.doesNotMatch(selected, /公园散步/);
  const behavior = Home.summaryBody({state, summary, behaviorKey:'custom:读绘本'});
  assert.match(behavior, /data-week-filter="behavior:custom:读绘本"/);
  assert.match(behavior, /近 7 天记了 0 次，共 0 天/);
  assert.deepEqual([...behavior.matchAll(/data-action="record-detail" data-id="points:([^"]+)"/g)].map(match=>match[1]), ['prior-b']);
  const expired = Home.summaryBody({state, today:'2026-12-20', zone, behaviorKey:'custom:读绘本'});
  assert.match(expired, /<option value="behavior:custom:读绘本" selected/);
  assert.doesNotMatch(expired, /data-action="record-detail"/);
});

test('home renders inline photo icon badges without photo text and modularizes summary tabs cleanly', () => {
  const state = empty();
  state.points = [{ ...point('with-photos', now, 5, '带照片加分'), categoryId: 'study', photoIds: ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'] }];
  const summary = Home.analyze({ state, now, zone });
  const homeHtml = Home.render({ summary });
  assert.doesNotMatch(homeHtml, /张照片<\/span>/);
  assert.match(homeHtml, /class="cat-kpi-strip"><span>活跃 1\/7 天<\/span><span>次均 5 分<\/span>/);
  assert.doesNotMatch(homeHtml.replace('活跃 1/7 天', ''), /\d+\/7 天/);
  assert.match(homeHtml, /class="points-record-photo-badge"[^>]*aria-label="2 张照片"/);
  const overviewHtml = Home.summaryBody({ state, summary });
  assert.match(overviewHtml, /data-week-tab="overview"/);
  assert.match(overviewHtml, /data-week-panel="overview">/);
  assert.match(overviewHtml, /data-week-panel="behaviors" hidden/);
  assert.match(overviewHtml, /data-week-panel="daily" hidden/);
  const dailyHtml = Home.summaryBody({ state, summary, weekTab: 'daily' });
  assert.match(dailyHtml, /data-week-tab="daily"/);
  assert.match(dailyHtml, /data-week-panel="overview" hidden/);
  assert.match(dailyHtml, /data-week-panel="daily">/);
});

test('home category bar chart hides zero-point categories, rolls >6 categories into 其他, keeps today pinned across periods, and formats large scores', () => {
  let state = empty();
  ['音乐', '编程', '社交', '健康', '阅读'].forEach((name, idx) => {
    state = M.apply(state, { id: 'cat-' + idx, type: 'pointCategory.save', category: { name } }, now, zone);
  });
  const cats = M.pointCategories(state);
  const byName = name => cats.find(c => c.name === name).id;
  // 7 active named categories with non-zero points (>6 triggers top 5 + 其他 2 类) + 未分类 (placed last) + 2 zero-point categories (omitted).
  const awards = [
    ['学习', 12000],
    ['运动', 40],
    ['生活习惯', 30],
    ['音乐', 25],
    ['编程', 20],
    ['社交', 12],
    ['健康', 8]
  ];
  awards.forEach(([catName, pts], i) => {
    state = M.apply(state, {
      id: 'award-7d-' + i, type: 'points.add', name: catName + '练习', points: pts, categoryId: byName(catName), at: '2026-11-20T16:04:00.000Z'
    }, now, zone);
  });
  // Unclassified award today:
  state = M.apply(state, {
    id: 'award-uncat', type: 'points.add', name: '其他加分', points: 5, categoryId: '', at: '2026-11-20T16:04:30.000Z'
  }, now, zone);
  // Historical award 20 days ago under zero-in-7d category '阅读' and 100 days ago outside 30d window:
  state = M.apply(state, {
    id: 'award-20d', type: 'points.add', name: '二十天前阅读', points: 15, categoryId: byName('阅读'), at: '2026-11-01T10:00:00.000Z'
  }, '2026-11-01T10:00:00.000Z', zone);
  state = M.apply(state, {
    id: 'award-100d', type: 'points.add', name: '百天前家务', points: 9, categoryId: byName('家务'), at: '2026-08-10T10:00:00.000Z'
  }, '2026-08-10T10:00:00.000Z', zone);

  // 1. Default 7-day chart
  const sum7 = Home.analyze({ state, now, zone });
  assert.equal(sum7.period, '7');
  assert.equal(sum7.todayEarned, 12140);
  assert.equal(sum7.todayCount, 8);
  assert.deepEqual(sum7.chartBars.map(b => b.name), ['学习', '运动', '生活习惯', '音乐', '编程', '其他 2 类', '未分类']);
  assert.equal(sum7.chartBars[5].points, 20);
  assert.equal(sum7.chartBars[5].count, 2);
  assert.equal(sum7.chartBars[5].pointsShare, 20 / 12140 * 100);
  assert.equal(sum7.chartBars[5].countShare, 25);
  const frequent = Home.analyze({ state: { ...state, points: state.points.concat([
    { ...point('more', now, 1, '锻炼'), categoryId: byName('健康') }
  ]) }, now, zone, metric: 'count' });
  assert.deepEqual(frequent.chartBars.map(b => b.name), ['健康', '学习', '运动', '生活习惯', '音乐', '其他 2 类', '未分类']);
  assert.equal(frequent.chartBars[0].countShare, 2 / 9 * 100);
  assert.equal(frequent.chartBars[0].activeDays, 1);
  assert.equal(frequent.chartBars[5].points, 32);
  assert.deepEqual(frequent.otherCategories.map(c => c.name), ['编程', '社交']);
  assert.deepEqual(sum7.otherCategories.map(c => c.name), ['社交', '健康']);

  const chartHtml = Home.categoryTrend({ state, summary: sum7 });
  assert.match(chartHtml, /1\.2万<\/b><small>分<\/small>/);
  assert.match(chartHtml, /学习，12000 分，1 次/);
  assert.match(chartHtml, /cat-bar-share">&lt;1%/);
  assert.match(Home.categoryTrend({summary: frequent}), /健康，9 分，2 次，次数占比 22%/);
  assert.match(chartHtml, /data-action="home-other-categories"/);
  assert.match(chartHtml, /其他<br>2 类/);
  assert.doesNotMatch(chartHtml, />家务<|>阅读</);

  const otherSheet = Home.otherCategoriesBody({ state, summary: sum7 });
  assert.match(otherSheet, /data-action="home-category" data-id="[^"]+"[^>]*>.*社交.*12<\/b><small> 分 · 1 次/);
  assert.match(otherSheet, /健康/);
  assert.doesNotMatch(otherSheet, /学习|运动/);

  // 2. Switching period to 30 days / month / custom preserves todayEarned/todayCount pinned to today.
  const sum30 = Home.analyze({ state, now, zone, period: '30' });
  assert.equal(sum30.period, '30');
  assert.equal(sum30.earned, 12155);
  assert.equal(sum30.todayEarned, 12140);
  assert.equal(sum30.todayCount, 8);
  assert.deepEqual(sum30.otherCategories.map(c => c.name), ['阅读', '社交', '健康']);

  const sumCustom = Home.analyze({ state, now, zone, period: 'custom', from: '2026-08-01', to: '2026-11-05' });
  assert.equal(sumCustom.period, 'custom');
  assert.equal(sumCustom.earned, 24);
  assert.equal(sumCustom.todayEarned, 12140);
  assert.equal(sumCustom.todayCount, 8);
  assert.deepEqual(sumCustom.chartBars.map(b => b.name), ['阅读', '家务']);
  const customChart = Home.categoryTrend({ state, summary: sumCustom });
  assert.match(customChart, /data-action="home-range-edit"/);
  assert.match(customChart, /8\.1 — 11\.5/);
});
