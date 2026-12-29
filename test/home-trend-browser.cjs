'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const Q = require('./saas-browser.cjs');
const { M, B, action, click } = Q;
const zone = 'Asia/Shanghai';
const date = '2026-11-30', instant = M.calendarTimestamp(date, '19:00', zone);
const study = [2, 4, 0, 5, 0, 3, 6], exercise = [0, 6, 0, 3, 2, 0, 3], chores = [2, 0, 3, 0, 2, 0, 0];
const evidence = Q.report.trend = { date, zone, screenshots: [], fixtures: [] };

Q.execute(async function () {
  Q.phase('home-category-trend');
  const env = await Q.initialize(); env.clock(Date.parse(instant));
  const page = await env.newPage({ width: 390, height: 844, controlledClock: true });
  page.setDefaultTimeout(6000); Q.active(page);
  const email = 'trend-' + Q.RUN + '@example.test';
  await Q.registerAndVerify(page, email);
  const family = await Q.createFamily(page, '趋势核对家庭', '小禾');
  const stored = async () => (await env.database.query('SELECT revision,state FROM saas_families WHERE id=$1', [family])).rows[0];
  const load = async () => {
    await page.reload({ waitUntil: 'load' }); await Q.ready(page, family); await Q.home(page); await B.homeView(page, 'points');
    await page.waitForSelector('.points-trend'); await page.evaluate(() => document.fonts.ready);
  };
  const shot = async name => { await Q.shot(page, name); evidence.screenshots.push(path.join(Q.OUT, name + '.png')); };
  const before = await stored();
  let state = before.state;
  const apply = (input, when = instant) => { state = M.apply(state, input, when, zone); };
  const seed = async () => {
    await env.database.query('UPDATE saas_families SET revision=revision+1, state=$1 WHERE id=$2', [state, family]);
    const db = await stored(); assert.deepEqual(db.state, state);
    await load(); assert.deepEqual(await Q.snapshot(page), state);
  };

  await Q.check('Empty family shows an honest chart state and period switcher with both point actions', async () => {
    await load();
    assert.match(await page.$eval('.cat-bar-empty', node => node.textContent), /这 7 天还没有加分记录/);
    assert.equal(await page.$('.points-trend polyline'), null);
    assert.equal(await page.$('.cat-bar-col'), null);
    assert.deepEqual(await page.$$eval('.cat-period-btn', nodes => nodes.map(n => [n.dataset.id, n.getAttribute('aria-checked')])), [
      ['7', 'true'], ['30', 'false'], ['month', 'false'], ['custom', 'false']
    ]);
    assert.deepEqual(await page.$$eval('.points-main-actions button', nodes => nodes.map(n => n.dataset.action)), ['add-points', 'jump-rewards']);
    await shot('empty-390');
  });

  let serial = 0;
  function award(dayKey, clock, name, points, categoryId, itemId = '') {
    const at = M.calendarTimestamp(dayKey, clock, zone);
    apply({ id: 'a-' + (++serial), type: 'points.add', name, points, categoryId, itemId, at }, at);
  }
  for (const [id, categoryId] of [['reading-main', 'study'], ['reading-other', 'habits']]) {
    apply({ id: 'save-' + id, type: 'pointItem.save', item: { id, name: '阅读绘本', categoryId, points: 3 } });
  }
  award('2026-11-18', '17:40', '阅读绘本', 6, 'study', 'reading-main');
  award('2026-11-18', '17:40', '前期运动', 14, 'exercise');
  for (let i = 0; i < 5; i++) award(i ? '2026-11-22' : '2026-11-18', '17:40', '前期家务', 4, 'chores');

  await Q.check('Only prior awards show their exact points, count and distinct days without inventing current bars', async () => {
    await seed();
    assert.match(await page.$eval('.cat-bar-empty', n => n.textContent), /上个 7 天共记了 40 分，分布在 2 天，共 7 次/);
    assert.equal(await page.$('.cat-bar-col, polyline'), null);
    await shot('previous-only');
  });

  await Q.check('A solitary uncategorized award shows only its own bar and omits zero-point categories', async () => {
    const previousState = state;
    award(date, '09:15', '独立完成一次', 2, '');
    await seed();
    const bars = await page.$$eval('.cat-bar-col', cols => cols.map(c => ({
      id: c.dataset.id,
      name: c.querySelector('.cat-bar-name')?.textContent,
      val: c.querySelector('.cat-bar-val')?.textContent,
      count: c.querySelector('.cat-bar-count')?.textContent
    })));
    assert.deepEqual(bars, [{ id: '', name: '未分类', val: '2分', count: '1次' }]);
    await click(page, action('home-category', ''));
    await page.waitForSelector('.sheet [data-week-filter="category:"]');
    assert.deepEqual(await page.$$eval('.points-week-record-copy strong', ns => ns.map(n => n.textContent)), ['独立完成一次']);
    await click(page, Q.action('form-close'));
    await page.waitForSelector('.sheet', { hidden: true });
    state = previousState;
  });

  for (const [categoryId, name, values] of [['study', '阅读', study], ['exercise', '跳绳', exercise], ['chores', '洗碗', chores]]) {
    for (let i = 0; i < values.length; i++) if (values[i]) {
      const reading = categoryId === 'study';
      award(M.addDays(date, i - 6, zone), '14:20', reading ? '阅读绘本' : name + '第' + (i + 1) + '日',
        values[i], categoryId, reading ? 'reading-main' : '');
    }
  }
  award(date, '15:20', '阅读绘本', 2, 'habits', 'reading-other');
  award(date, '15:25', '自发帮助同学', 1, '');
  apply({ id: 'music', type: 'pointCategory.save', category: { name: '音乐练习', archived: false } });
  award(date, '16:00', '练习钢琴', 1, 'category-music');
  apply({ id: 'pencil', type: 'reward.save', reward: { id: 'pencil', name: '铅笔', points: 2 } });
  apply({ id: 'redeem', type: 'reward.redeem', rewardId: 'pencil' });
  await seed();

  const visibleBars = async () => page.$$eval('.cat-bar-col', cols => cols.map(col => ({
    action: col.dataset.action,
    id: col.dataset.id,
    name: col.querySelector('.cat-bar-name')?.textContent.trim(),
    val: col.querySelector('.cat-bar-val')?.textContent.trim(),
    count: col.querySelector('.cat-bar-count')?.textContent.trim(),
    label: col.getAttribute('aria-label'),
    fillHeight: col.querySelector('.cat-bar-fill')?.getBoundingClientRect().height || 0
  })));

  const layouts = evidence.layouts = [];
  async function layout(width, height) {
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.evaluate(() => document.getElementById('main').scrollTo(0, 0));
    const result = await page.evaluate(() => {
      const bounds = n => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; };
      const card = document.querySelector('.points-trend'), seg = card.querySelector('.cat-period-seg');
      const cols = [...card.querySelectorAll('.cat-bar-col')].map(n => ({
        action: n.dataset.action,
        id: n.dataset.id,
        bounds: bounds(n),
        val: bounds(n.querySelector('.cat-bar-val')),
        name: bounds(n.querySelector('.cat-bar-name')),
        count: bounds(n.querySelector('.cat-bar-count')),
        valText: n.querySelector('.cat-bar-val')?.textContent || '',
        countText: n.querySelector('.cat-bar-count')?.textContent || '',
        nameOverflow: n.querySelector('.cat-bar-name').scrollWidth > n.querySelector('.cat-bar-name').clientWidth + 1
      }));
      return {
        width: innerWidth, height: innerHeight,
        card: bounds(card), seg: bounds(seg), cols,
        actions: [...document.querySelectorAll('.points-main-actions button')].map(n => ({ action: n.dataset.action, bounds: bounds(n) })),
        periods: [...card.querySelectorAll('.cat-period-btn')].map(n => ({ id: n.dataset.id, bounds: bounds(n), overflow: n.scrollWidth > n.clientWidth + 1 })),
        totalText: card.querySelector('.cat-total')?.textContent || '',
        rangeText: card.querySelector('.cat-range-slot')?.textContent || '',
        overflow: card.scrollWidth > card.clientWidth + 1,
        rootOverflow: document.documentElement.scrollWidth > innerWidth
      };
    });
    layouts.push(result);
    assert.equal(result.overflow, false);
    assert.equal(result.rootOverflow, false);
    assert.ok(result.card.x >= 0 && result.card.right <= width);
    assert.equal(result.periods.length, 4);
    assert.ok(result.periods.every(p => !p.overflow && p.bounds.height >= 35), 'Period buttons keep the original >=35px trend assertion');
    assert.ok(result.periods.every(p => p.bounds.height >= 48), 'Period buttons meet the 48px touch target after the v3 fix');
    for (const { bounds } of result.actions) assert.ok(bounds.height >= 44 && bounds.y >= 0 && bounds.bottom <= height);
    for (let i = 0; i < result.cols.length; i++) {
      const col = result.cols[i];
      assert.ok(col.bounds.height >= 48 && col.bounds.width >= 48, 'Bar touch target >= 48px on both axes');
      assert.ok(col.valText.endsWith('分'), 'Bar score carries explicit 分 unit');
      assert.ok(col.countText.endsWith('次'), 'Bar count carries explicit 次 unit');
      assert.equal(col.nameOverflow, false, 'Bar name fits horizontally without clipping');
      assert.ok(col.bounds.x >= result.card.x && col.bounds.right <= result.card.right);
      for (const { bounds } of result.cols.slice(0, i)) {
        assert.ok(col.bounds.x >= bounds.right - 1 || col.bounds.y >= bounds.bottom - 1, 'Bar hit areas never overlap, including wrapped rows');
      }
    }
    return result;
  }

  await Q.check('Vertical category bars, units, period summary and SQLite ledger match accurately', async () => {
    const bars = await visibleBars();
    assert.deepEqual(bars.map(b => [b.id, b.val, b.count]), [
      ['study', '20分', '5次'],
      ['exercise', '14分', '4次'],
      ['chores', '7分', '3次'],
      ['habits', '2分', '1次'],
      ['category-music', '1分', '1次'],
      ['', '1分', '1次']
    ]);
    assert.ok(bars[0].fillHeight > bars[1].fillHeight && bars[1].fillHeight > bars[2].fillHeight && bars[2].fillHeight > bars[3].fillHeight);
    assert.equal(await page.$('.points-trend polyline'), null);
    const result = await layout(390, 844);
    assert.equal(result.totalText, '+45分 · 15 次');

    const sqlStats = (from, to) => env.database.query(`
      SELECT COALESCE(SUM(json_extract(award.value, '$.points')), 0) AS earned, COUNT(*) AS count,
             COUNT(DISTINCT date(json_extract(award.value, '$.at'), '+8 hours')) AS days
      FROM saas_families AS family, json_each(family.state, '$.points') AS award
      WHERE family.id = $1 AND date(json_extract(award.value, '$.at'), '+8 hours') BETWEEN $2 AND $3`, [family, from, to]);
    const current = (await sqlStats('2026-11-24', '2026-11-30')).rows[0], previous = (await sqlStats('2026-11-17', '2026-11-23')).rows[0];
    assert.deepEqual(current, { earned: 45, count: 15, days: 7 });
    assert.deepEqual(previous, { earned: 40, count: 7, days: 2 });

    await shot('family-390');
    await (await page.$('.points-trend')).screenshot({ path: path.join(Q.OUT, 'trend-390.png') });
    evidence.fixtures.push({ study, exercise, chores, prior: [6, 14, 20], current, previous, bars });
  });

  await Q.check('Switching periods (30d, month, custom + validation) updates chart while keeping today wallet pinned', async () => {
    const todayBefore = await page.$eval('.points-today', n => n.innerText.replace(/\s+/g, ' '));
    assert.match(todayBefore, /13.*分/);

    await click(page, action('home-period', '30'));
    await page.waitForFunction(() => document.querySelector('.cat-period-btn[data-id="30"]')?.getAttribute('aria-checked') === 'true');
    assert.equal(await page.$eval('.cat-total', n => n.textContent), '+85分 · 22 次');
    assert.equal(await page.$eval('.points-today', n => n.innerText.replace(/\s+/g, ' ')), todayBefore, 'Today wallet stays pinned on 30d');

    await click(page, action('home-period', 'month'));
    await page.waitForFunction(() => document.querySelector('.cat-period-btn[data-id="month"]')?.getAttribute('aria-checked') === 'true');
    assert.equal(await page.$eval('.cat-total', n => n.textContent), '+85分 · 22 次');
    assert.equal(await page.$eval('.points-today', n => n.innerText.replace(/\s+/g, ' ')), todayBefore, 'Today wallet stays pinned on month');

    await click(page, action('home-period', 'custom'));
    await page.waitForSelector('.sheet[data-form-kind="homeRange"]', { visible: true });
    await click(page, action('home-range-quick', 'd90'));
    assert.equal(await page.$eval('#home-range-from', n => n.value), '2026-09-02');
    assert.equal(await page.$eval('#home-range-to', n => n.value), '2026-11-30');
    // Test invalid range from > to blocks submission cleanly.
    await page.$eval('#home-range-from', el => { el.value = '2026-12-01'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.match(await page.$eval('#home-range-hint', n => n.textContent), /结束日期不能早于开始日期/);
    assert.equal(await page.$eval('.sheet[data-form-kind="homeRange"] .sheet-save', n => n.disabled), true);
    // Enter valid range covering only prior week (2026-11-18 .. 2026-11-23).
    await page.$eval('#home-range-from', el => { el.value = '2026-11-18'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.$eval('#home-range-to', el => { el.value = '2026-11-23'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal(await page.$eval('.sheet[data-form-kind="homeRange"] .sheet-save', n => n.disabled), false);
    await click(page, '.sheet[data-form-kind="homeRange"] .sheet-save');
    await page.waitForSelector('.sheet[data-form-kind="homeRange"]', { hidden: true });
    assert.equal(await page.$eval('.cat-period-btn[data-id="custom"]', n => n.getAttribute('aria-checked')), 'true');
    assert.equal(await page.$eval('.cat-total', n => n.textContent), '+40分 · 7 次');
    assert.match(await page.$eval('.cat-range-btn', n => n.textContent), /11\.18 — 11\.23/);
    assert.equal(await page.$eval('.points-today', n => n.innerText.replace(/\s+/g, ' ')), todayBefore, 'Today wallet stays pinned on custom range');
    await shot('custom-range-390');

    // Return to 7-day period for remaining checks.
    await click(page, action('home-period', '7'));
    await page.waitForFunction(() => document.querySelector('.cat-period-btn[data-id="7"]')?.getAttribute('aria-checked') === 'true');
    assert.equal(await page.$eval('.cat-total', n => n.textContent), '+45分 · 15 次');
  });

  await Q.check('Category drill-down keeps dated chart ticks legible and aligned with the daily ledger', async () => {
    evidence.axes = [];
    for (const [first, last] of [[17, 29], [24, 24], [24, 30], [17, 30]]) {
      await click(page, action('home-period', 'custom'));
      await page.waitForSelector('#home-range-from');
      for (const [edge, day] of [['from', first], ['to', last]]) {
        await page.$eval('#home-range-' + edge, (input, value) => {
          input.value = value;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }, '2026-11-' + day);
      }
      await click(page, '.sheet-save');
      await page.waitForSelector('.sheet', { hidden: true });
      await click(page, action('home-week'));
      await click(page, '.week-category-link[data-id="study"]');
      await page.waitForSelector('.trend-plot');
      const days = last - first + 1;
      assert.equal(await page.$$eval('.points-summary-days .points-day-summary', ns => ns.length), days);
      for (const [width, height] of [[320, 568], [390, 844], [768, 1024], [1280, 800]]) {
        await page.setViewport({ width, height });
        const axis = await page.$eval('.points-trend-chart', chart => {
          const plot = chart.querySelector('.trend-plot').getBoundingClientRect();
          const ticks = [...chart.querySelectorAll('time')].filter(el => el.getClientRects().length).map(el => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const { left, right } = range.getBoundingClientRect();
            return { date: el.dateTime, text: el.textContent, left, right };
          });
          const dot = chart.querySelector('circle').getBoundingClientRect();
          return { ticks, start: plot.left, span: plot.width, dotX: dot.left + dot.width / 2 };
        });
        evidence.axes.push({ first, last, width, ...axis });
        const { ticks, start, span, dotX } = axis;
        assert.equal(ticks[0].date, '2026-11-' + first);
        assert.equal(ticks.at(-1).date, '2026-11-' + last);
        if (days === 1) assert.ok(Math.abs(dotX - start - span / 2) < 1, 'single award is centered');
        for (const [i, tick] of ticks.entries()) {
          const day = Number(tick.date.slice(-2));
          if (i) assert.ok(tick.left > ticks[i - 1].right, `overlap at ${width}px on ${tick.date}`);
          assert.equal(tick.text, tick.date === date ? '今天' : '11.' + day);
          const position = days === 1 ? 0.5 : (day - first) / (days - 1);
          assert.ok(Math.abs((tick.left + tick.right) / 2 - start - span * position) < 1, tick.date);
        }
        if (width === 390 || width === 320) await shot(`study-${days}d-${width}`);
      }
      await click(page, action('form-close'));
      await page.waitForSelector('.points-category-table');
      await click(page, action('form-close'));
      await page.waitForSelector('.sheet', { hidden: true });
      await page.setViewport({ width: 390, height: 844 });
    }
    await click(page, action('home-period', '7'));
  });

  await Q.check('The same chart and touch targets fit 320px and tablet viewports cleanly', async () => {
    await layout(320, 568); await shot('family-320');
    await layout(390, 665); await layout(768, 1024); await layout(1280, 800);
    await layout(980, 760); await shot('tablet-ledger-980');
    await layout(390, 844);
  });

  await Q.check('Tapping a category bar opens its detail sheet and preserves focus on return', async () => {
    await click(page, action('home-category', 'study'));
    await page.waitForSelector('.sheet [data-week-filter="category:study"]');
    assert.equal(await page.$eval('#home-week-filter', n => n.value), 'category:study');
    const items = await page.$$eval('.sheet .points-summary-days .points-week-record-open strong', ns => ns.map(n => n.textContent));
    assert.equal(items.length, 5); assert.ok(items.every(s => s.startsWith('阅读')));
    await shot('study-detail');
    const entry = '.sheet details[open] button[data-action="record-detail"]';
    const entryId = await page.$eval(entry, n => n.dataset.id);
    await click(page, entry);
    await page.waitForSelector('.sheet[data-form-kind="recordDetail"]');
    assert.match(await page.$eval('.sheet-body', n => n.textContent), /阅读绘本/);
    await click(page, Q.action('form-close'));
    await page.waitForSelector('.sheet [data-week-filter="category:study"]');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.id), entryId);
    await page.select('#home-week-filter', 'category:category-music');
    await page.waitForSelector('.sheet [data-week-filter="category:category-music"]');
    assert.deepEqual(await page.$$eval('.sheet .points-week-record-open strong', ns => ns.map(n => n.textContent)), ['练习钢琴']);
    await page.select('#home-week-filter', 'category:');
    await page.waitForSelector('.sheet [data-week-filter="category:"]');
    assert.deepEqual(await page.$$eval('.sheet .points-week-record-open strong', ns => ns.map(n => n.textContent)), ['自发帮助同学']);
    await page.select('#home-week-filter', '');
    await page.waitForSelector('.sheet .points-category-table');
    assert.equal(await page.$$eval('.points-category-table tbody tr', ns => ns.length), 6);
    await click(page, Q.action('form-close'));
    await page.waitForSelector('.sheet', { hidden: true });
    assert.equal(await page.evaluate(() => document.activeElement.dataset.id), 'study');
  });

  await Q.check('The weekly summary opens behaviors and prior-only categories and returns cleanly', async () => {
    await click(page, action('home-week'));
    await page.waitForSelector('.points-category-table');
    assert.notEqual(await page.evaluate(() => document.activeElement?.id), 'home-week-filter', 'opening weekly summary does not auto-focus the filter select');
    const saved = (await stored()).state;
    await click(page, action('week-tab', 'behaviors'));
    const ranked = '.points-summary-behaviors ' + action('home-behavior', 'item:reading-main');
    await page.$eval(ranked, n => n.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const originScroll = await page.$eval('.sheet-body', n => n.scrollTop);
    assert.ok(originScroll >= 0);
    await click(page, ranked);
    await page.waitForSelector('[data-week-filter="behavior:item:reading-main"]');
    assert.equal(await page.$eval('.sheet-body', n => n.scrollTop), 0, 'a detail opened from a scrolled sheet starts at its heading');
    assert.match(await page.$eval('.trend-focus', n => n.textContent), /20 分.*5 次，共 5 天.*6 分，1 次/);
    await click(page, '.points-prior-records summary');
    const previousLink = '.points-prior-records .points-week-record-open';
    assert.match(await page.$eval(previousLink, n => n.innerText), /11月18日 17:40/);
    const other = saved.points.find(row => row.itemId === 'reading-other');
    await page.select('#home-week-filter', 'category:habits');
    await page.waitForSelector('.sheet [data-week-filter="category:habits"]');
    assert.deepEqual(await page.$$eval('.sheet .points-summary-days .points-week-record-open', ns => ns.map(n => n.dataset.id)), ['points:' + other.id]);
    await click(page, Q.action('form-close'));
    await page.waitForSelector('.points-summary-behaviors');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.id), 'item:reading-main');
    assert.ok(Math.abs(await page.$eval('.sheet-body', n => n.scrollTop) - originScroll) < 2);

    await click(page, action('week-tab', 'overview'));
    await page.waitForSelector('.points-category-table');
    await click(page, '.points-category-change');
    await page.waitForSelector('[data-week-filter="category:chores"]');
    await click(page, '.points-prior-records summary');
    const priorIds = await page.$$eval('.points-prior-records .points-week-record-open', ns => ns.map(n => n.dataset.id));
    assert.deepEqual(new Set(priorIds), new Set(saved.points.filter(row => row.name === '前期家务').map(row => 'points:' + row.id)));
    await click(page, Q.action('form-close'));
    await page.waitForSelector('.points-category-table');
    assert.equal(await page.evaluate(() => document.activeElement.matches('.points-category-change')), true);
    await click(page, Q.action('form-close'));
    await page.waitForSelector('.sheet', { hidden: true });
  });

  await Q.check('Metric, comparison, zero and drill-down controls are read-only and survive navigation', async () => {
    const saved = await stored(), marker = env.calls.length;
    const wallet = () => page.$eval('.points-today', n => n.innerText);
    const today = await wallet();
    assert.match(await page.$eval('.cat-kpi-strip', n => n.innerText), /活跃 7\/7 天[\s\S]*次均 3 分[\s\S]*较上期 \+5 分/);
    await click(page, action('home-cat-metric', 'count'));
    assert.equal(await wallet(), today);
    assert.equal((await visibleBars())[0].val, '5次');
    assert.equal(await page.$eval('.cat-bar-share', n => n.innerText), '33%');
    assert.match(await page.$eval('.cat-delta-pill', n => n.innerText), /较上期 \+8 次/);
    await shot('count-390');
    await click(page, action('home-cat-metric', 'points'));
    await click(page, action('home-week'));
    assert.equal(await page.$eval('#sheet-title', n => n.textContent), '近七日分类报表');
    assert.deepEqual(await page.$$eval('.points-summary-stats strong', ns => ns.map(n => n.textContent)), ['45 分', '15 次', '7 天', '3 分/次']);
    await shot('report-390');
    await click(page, action('week-cat-sort', 'pointsDelta'));
    const ids = () => page.$$eval('.week-category-link', ns => ns.map(n => n.dataset.id));
    assert.deepEqual(await ids(), ['study', 'habits', 'category-music', '', 'exercise', 'chores']);
    await click(page, action('week-cat-sort', 'count'));
    await click(page, action('week-cat-zeros'));
    const link = '.week-category-link[data-id="chores"]';
    await click(page, link);
    await page.waitForSelector('[data-week-filter="category:chores"]');
    await click(page, action('form-close'));
    assert.equal(await page.evaluate(sel => document.activeElement.matches(sel), link), true);
    assert.equal(await page.$eval('[data-action="week-cat-zeros"]', el => el.getAttribute('aria-checked')), 'true');
    assert.ok(await page.$('[data-action="week-cat-sort"][data-id="count"][aria-checked="true"]'));
    await click(page, action('form-close'));
    assert.deepEqual(env.calls.slice(marker).filter(call => !['GET', 'HEAD'].includes(call.method)), []);
    assert.deepEqual(await stored(), saved);
  });

  await Q.check('Many categories roll into 其他 N 类 sheet and huge numbers stay readable at 320px', async () => {
    const longBehavior = '读完 "小河" & 复述 ' + '一起读完一本书再给家人讲一遍'.repeat(6);
    for (let i = 0; i < 25; i++) {
      const id = 'extra-' + i;
      apply({ id, type: 'pointCategory.save', category: { name: '分类' + i + '长名称音体美合作与表达练习', archived: false } });
      award(date, '18:00', '练习' + i, i === 0 ? 9999999999999 : 1, 'category-' + id);
    }
    for (let i = 0; i < 6; i++) award(M.addDays(date, -i, zone), '18:20', longBehavior, 1, 'study');
    await seed();
    const result = await layout(320, 568);
    assert.equal(result.cols.length, 7, 'Top 5 named + 其他 N 类 + 未分类 = 7 bars max');
    assert.match(result.cols[0].valText, /10万亿分/);
    assert.equal(result.cols[5].action, 'home-other-categories');
    assert.match(result.cols[5].nameText || (await visibleBars())[5].name, /其他/);
    assert.equal(result.cols[6].id, '');
    await shot('many-320');
    await click(page, action('home-week'));
    for (const [width, height] of [[320,568],[390,665],[390,844],[768,1024],[980,760],[1280,800]]) {
      await page.setViewport({width, height});
      assert.deepEqual(await page.$$eval('.sheet-body, .points-week-detail, .points-category-table, .week-category-link, .points-summary-stats', nodes =>
        nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className)), []);
      assert.ok(await page.$eval('#home-week-filter', el => parseFloat(getComputedStyle(el).fontSize) >= 16));
      await shot('report-large-' + width + '-' + height);
    }
    await page.setViewport({width:320, height:568});
    await click(page, action('form-close'));

    await click(page, action('home-other-categories'));
    await page.waitForSelector('.sheet[data-form-kind="homeOtherCategories"]', { visible: true });
    assert.equal(await page.$eval('.sheet[data-form-kind="homeOtherCategories"] .sheet-body', n => n.scrollWidth > n.clientWidth + 1), false);
    const otherRows = await page.$$eval('.other-cat-row', ns => ns.map(n => n.dataset.id));
    assert.ok(otherRows.includes('category-extra-24'));
    await shot('other-categories-320');

    await click(page, '.other-cat-row[data-id="category-extra-24"]');
    await page.waitForSelector('.sheet [data-week-filter="category:category-extra-24"]');
    assert.deepEqual(await page.$$eval('.sheet .points-week-record-open strong', ns => ns.map(n => n.textContent)), ['练习24']);
    await click(page, Q.action('form-close'));
    await page.waitForSelector('.sheet[data-form-kind="homeOtherCategories"]', { visible: true });
    await click(page, '.sheet[data-form-kind="homeOtherCategories"] .sheet-close-btn');
    await page.waitForSelector('.sheet', { hidden: true });
    assert.deepEqual((await stored()).state, state);
    assert.deepEqual(Q.report.pageErrors, []);
  });

  await Q.check('A frequent category outranks a large award by count and archived awards remain visible after sign-in', async () => {
    apply({id:'empty-cat', type:'pointCategory.save', category:{name:'绘画'}});
    apply({id:'old-empty', type:'pointCategory.save', category:{name:'旧项目', archived:true}});
    apply({id:'old-music', type:'pointCategory.save', category:{id:'category-music', archived:true}});
    await seed();
    await click(page, action('home-cat-metric','count'));
    assert.equal((await visibleBars())[0].id, 'study');
    assert.equal((await visibleBars())[6].id, '');
    await click(page, action('home-week'));
    const table = () => page.$eval('.points-category-table', n => n.textContent);
    assert.doesNotMatch(await table(), /绘画|旧项目/);
    assert.match(await table(), /音乐练习（已归档）/);
    await click(page, action('week-cat-zeros'));
    assert.match(await table(), /绘画0 分0%0 次 · 0 天次均 —/);
    assert.doesNotMatch(await table(), /旧项目/);
    await click(page, action('week-cat-zeros'));
    const expected = await table();
    await click(page, action('form-close'));
    await Q.logout(page); await Q.login(page, email, Q.PASSWORD, family);
    await page.waitForSelector('.points-trend');
    assert.equal((await visibleBars())[0].id, 'category-extra-0');
    await click(page, action('home-week'));
    assert.equal(await table(), expected);
    assert.deepEqual((await stored()).state, state);
    assert.deepEqual(Q.report.pageErrors, []);
  });
});
