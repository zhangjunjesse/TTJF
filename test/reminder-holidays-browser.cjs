'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Q = require('./saas-browser.cjs');
const cell = date => `.calendar-day[data-id="${date}"]`;
const selected = cell('2026-02-17');
const viewports = [[390, 844], [320, 568], [335, 700], [336, 700], [768, 1024]];

async function measure(page, month) {
  const result = await page.evaluate(() => {
    const headers = [...document.querySelectorAll('.calendar-weekdays span')];
    const days = [...document.querySelectorAll('.calendar-day')];
    const narrow = innerWidth <= 335;
    const problems = [];
    const center = r => narrow ? r.top + r.height / 2 : r.left + r.width / 2;
    for (const day of days) {
      const id = day.dataset.id, rect = day.getBoundingClientRect();
      const header = headers[new Date(id).getUTCDay()];
      if (Math.abs(center(header.getBoundingClientRect()) - center(rect)) > 1) problems.push(id + ' weekday');
      if (rect.left < -1 || rect.right > innerWidth + 1 || day.scrollHeight > day.clientHeight + 1) problems.push(id + ' overflow');
      for (const item of day.querySelectorAll('.calendar-day-num,.calendar-badge,.calendar-lunar,.calendar-festival,.calendar-day-more,.calendar-day-pill')) {
        const r = item.getBoundingClientRect();
        if (r.left < rect.left || r.right > rect.right || r.bottom > rect.bottom || !r.height) problems.push(id + ' clipped ' + item.className);
      }
      const badge = day.querySelector('.calendar-badge');
      if (badge && badge.getBoundingClientRect().left < day.querySelector('.calendar-day-num').getBoundingClientRect().right) problems.push(id + ' overlap');
    }
    const active = document.querySelector('.calendar-day[aria-pressed="true"]');
    const r = active.getBoundingClientRect();
    return { width: innerWidth, height: innerHeight, days: days.length, weeks: document.querySelector('.calendar-grid').style.getPropertyValue('--weeks'),
      columns: new Set(days.map(el => el.getBoundingClientRect().x)).size, overflow: document.documentElement.scrollWidth - innerWidth,
      cellWidth: r.width, cellHeight: r.height, text: active.innerText, label: active.getAttribute('aria-label'),
      detail: document.querySelector('.calendar-detail')?.textContent || '', rest: document.querySelectorAll('.calendar-badge:not(.is-work)').length,
      work: document.querySelectorAll('.calendar-badge.is-work').length, problems };
  });
  Q.report.layouts.push({ month, ...result });
  return result;
}

async function capture(page, width) {
  for (const [name, selector] of [['month', selected], ['agenda', '.calendar-agenda-heading']]) {
    await page.$eval(selector, el => el.scrollIntoView({block:'center', behavior:'instant'}));
    await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
    await Q.shot(page, `${name}-${width}`);
  }
}

Q.execute(async () => {
  Q.phase('reminder-holidays');
  const env = await Q.initialize();
  env.clock(Date.parse('2026-02-13T10:00:00+08:00'));
  const page = await env.newPage({controlledClock:true});
  Q.active(page);
  const headers = await Q.signInFixture(page, `holidays-${Q.RUN}@example.test`);
  headers['X-Family-ID'] = await Q.fixtureFamily(headers, '合成家庭', '小禾');
  const state = async () => (await env.request('/api/state', {headers})).body;
  async function action(command) {
    const revision = (await state()).revision;
    const res = await env.request('/api/action', { method:'POST', headers, body:{revision, action:{id:'holiday-' + revision, ...command}} });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.state.tasks.at(-1).id;
  }
  async function save(title, type = 'task', time = '') {
    return action({ type:'task.save', task:{title, type, time, date:'2026-02-17'} });
  }
  const load = async () => {
    await page.goto(env.origin, {waitUntil:'load'});
    await Q.ready(page, headers['X-Family-ID']);
    await Q.B.navigate(page, 'reminders');
    await Q.click(page, selected);
  };
  const pills = () => page.$$eval(selected + ' .calendar-day-pill', els => els.map(el => el.textContent));
  await load();
  assert.deepEqual(await pills(), []);
  assert.match(await page.$eval('.reminders-agenda-col', el => el.innerText), /这一天没有安排/);
  await save('拜年', 'event');
  await load();
  assert.deepEqual(await pills(), ['拜年']);
  await save('阅读新年故事书');
  const done = await save('练琴', 'task', '16:00');
  await action({type:'task.toggle', taskId:done});
  await load();
  assert.deepEqual(await pills(), ['拜年','阅读新年故事书','练琴提前完成']);
  assert.equal(await page.$eval(selected + ' .is-early .calendar-early-title', el => el.textContent), '练琴');
  assert.match(await page.$eval(selected, el => el.getAttribute('aria-label')), /练琴（提前完成）/);
  const ordinary = await action({type:'task.save', task:{title:'当天阅读', date:'2026-02-13'}});
  await action({type:'task.toggle', taskId:ordinary});
  await load();
  assert.equal(await page.$eval(cell('2026-02-13') + ' .calendar-day-pill.is-done', el => el.textContent), '当天阅读');
  await save('散步', 'task', '14:00');
  const deleted = await save('删除的安排');
  await action({type:'task.delete', taskId:deleted});
  const cancelled = await save('取消的安排');
  await action({type:'task.cancel', taskId:cancelled});
  const before = await state();
  assert.ok(before.state.tasks.find(task => task.id === deleted).deleted);
  const hidden = before.state.tasks.find(task => task.id === cancelled);
  assert.ok(hidden.cancelled && !hidden.deleted);
  await load();
  assert.deepEqual(await pills(), ['拜年','阅读新年故事书']);
  assert.equal(await page.$eval(selected + ' .calendar-day-more', el => el.textContent), '+2');
  const resize = (width, height) => page.setViewport({width, height, deviceScaleFactor:1});
  const results = [];
  for (const [width, height] of viewports) {
    await resize(width, height);
    results.push(await measure(page, '2026-02'));
    if (width === 390 || width === 320) await capture(page, width);
  }
  fs.writeFileSync(path.join(Q.OUT, 'calendar.json'), JSON.stringify(results, null, 2));
  if (process.argv.includes('--capture-baseline')) {
    assert.ok(results.every(row => !row.detail && !row.rest && !row.work));
    Q.report.skipped.push('Baseline capture only. No candidate validation.');
    return;
  }
  await Q.check('calendar labels, controls, accessible names and inline tasks', async () => {
    for (const row of results) {
      assert.deepEqual(row.problems, []);
      assert.equal(row.overflow, 0);
      assert.equal(row.columns, row.width <= 335 ? 4 : 7);
      assert.deepEqual([row.rest,row.work], [9,2]);
      assert.equal(row.detail,'农历正月初一 · 春节 · 放假');
      assert.equal(row.label,'2026-02-17，农历正月初一 · 春节 · 放假，共 4 项安排：拜年、阅读新年故事书、散步');
    }
    const ax = await page.createCDPSession();
    const tree = await ax.send('Accessibility.getFullAXTree');
    assert.equal(tree.nodes.filter(n => n.role.value === 'button' && n.name?.value === results[0].label).length, 1);
    await ax.detach();
    await resize(390,844);
    for (const [day, part, match] of [['14','badge',/腊月廿七 · 春节调休上班/],['16','festival',/腊月廿九 · 除夕/],['18','lunar',/正月初二 · 春节假期 · 放假/]]) {
      await page.click(cell('2026-02-' + day) + ' .calendar-' + part);
      assert.match(await page.$eval('.calendar-detail', el => el.textContent), match);
    }
    for (const [day,key] of [['07','Enter'],['17','Space']]) {
      const selector = cell('2026-02-' + day);
      await page.focus(selector);
      await page.keyboard.press(key);
      assert.equal(await page.$eval(selector, el => el.getAttribute('aria-pressed')), 'true');
      assert.ok(await page.$eval(selector, el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'));
    }
    await Q.click(page, Q.action('reminder-calendar-toggle'));
    assert.equal(await page.$('.calendar-day'), null);
    assert.equal(await page.$eval('.calendar-detail', el => el.textContent), results[0].detail);
    await Q.click(page, Q.action('reminder-calendar-toggle'));
    await Q.click(page, Q.action('reminder-mode','events'));
    assert.equal(await page.$('.calendar-detail'), null);
    await Q.click(page, Q.action('reminder-mode','near'));
  });
  await Q.check('month navigation, six week layout, fallback and read-only browsing', async () => {
    const next = () => Q.click(page, '[aria-label="下个月"]');
    for (let month = 3; month <= 5; month++) {
      await next();
      assert.equal(await page.$eval('.calendar-agenda-heading time', el => el.dateTime), `2026-0${month}-01`);
      for (const [w,h] of viewports) {
        await resize(w,h);
        const row = await measure(page, '2026-0' + month);
        assert.equal(row.overflow, 0);
        assert.deepEqual(row.problems, []);
        if (month === 5) assert.equal(row.weeks, '6');
      }
    }
    await Q.click(page, '.calendar-today-btn');
    assert.equal(await page.$eval('.calendar-day[aria-current]', el => el.dataset.id),'2026-02-13');
    for (const offset of [1,2,0]) {
      await Q.click(page, Q.action('day',String(offset)));
      assert.equal(await page.$eval('.calendar-agenda-heading time', el => el.dateTime), '2026-02-' + (13 + offset));
    }
    await Q.click(page, selected);
    assert.deepEqual(await pills(), ['拜年','阅读新年故事书']);
    for (let i = 0; i < 14; i++) {
      await Q.click(page, '[aria-label="上个月"]');
      if (i === 6) {
        await resize(336, 700);
        assert.equal(await page.$eval(cell('2025-07-25') + ' .calendar-lunar', el => el.textContent), '闰六月');
        assert.deepEqual((await measure(page, '2025-07')).problems, []);
      }
    }
    assert.equal(await page.$eval('.reminder-calendar .calendar-note', el => el.textContent), '本年放假安排暂缺');
    assert.equal(await page.$('.calendar-badge'), null);
    await next();
    assert.equal(await page.$('.reminder-calendar .calendar-note'), null);
    assert.equal((await state()).revision, before.revision);
    assert.deepEqual(Q.report.pageErrors, []);
  });
  await Q.check('Shanghai midnight changes the family day on all device time zones', async () => {
    for (const zone of ['Asia/Shanghai', 'America/Los_Angeles', 'UTC', 'Pacific/Apia']) {
      await page.emulateTimezone(zone);
      for (const [time, day, festival] of [['15:59:59', '16', '除夕'], ['16:00:00', '17', '春节']]) {
        await env.setClock(Date.parse(`2026-02-16T${time}Z`));
        await load();
        assert.equal(await page.$eval('.calendar-day[aria-current] .calendar-festival', el => el.textContent), festival, zone);
        assert.equal(await page.$eval('.calendar-day[aria-current]', el => el.dataset.id), '2026-02-' + day, zone);
        assert.equal(await page.$eval('.calendar-detail', el => el.textContent), results[0].detail);
        assert.deepEqual(await pills(), ['拜年','阅读新年故事书']);
      }
    }
    assert.equal((await state()).revision, before.revision);
    assert.deepEqual(Q.report.pageErrors, []);
  });
});
