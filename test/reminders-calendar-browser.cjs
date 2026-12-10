'use strict';

// Verifies that Parent Reminders opens the month calendar by default with inline iPhone-style event pills across viewports.
const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const { action: a, click } = Q;

Q.execute(async () => {
  Q.phase('reminders-calendar');
  Q.report.command = 'node test/reminders-calendar-browser.cjs';
  const env = await Q.initialize();
  env.clock(Date.parse('2026-12-09T10:00:00+08:00'));
  const page = await env.newPage({ width: 390, height: 844, controlledClock: true });
  Q.active(page);
  page.setDefaultTimeout(6500);

  const headers = await Q.signInFixture(page, 'reminders-cal-' + Q.RUN + '@example.test');
  const familyId = await Q.fixtureFamily(headers, '日历测试家庭', '小禾');
  const apiHeaders = { ...headers, 'X-Family-ID': familyId };

  let seq = 0;
  async function saveAction(action) {
    const state = (await env.request('/api/state', { headers: apiHeaders })).body;
    const res = await env.request('/api/action', {
      method: 'POST',
      headers: apiHeaders,
      body: { revision: state.revision, action: { ...action, id: 'cal-' + (++seq) } }
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  }

  await saveAction({ type: 'task.save', task: { type: 'event', title: '期末家长会', date: '2026-12-09', time: '', note: '带成绩单', remindDays: 2 } });
  await saveAction({ type: 'task.save', task: { type: 'task', title: '钢琴课', date: '2026-12-09', time: '16:00', note: '带琴谱', remindDays: 0 } });
  await saveAction({ type: 'task.save', task: { type: 'task', title: '背诵古诗', date: '2026-12-09', time: '19:30', note: '', remindDays: 0 } });
  const doneAdded = await saveAction({ type: 'task.save', task: { type: 'task', title: '整理书包', date: '2026-12-09', time: '08:00', note: '', remindDays: 0 } });
  const doneTask = doneAdded.state.tasks.find(t => t.title === '整理书包');
  await saveAction({ type: 'task.toggle', taskId: doneTask.id });
  await saveAction({ type: 'task.save', task: { type: 'event', title: '儿童体检', date: '2026-12-10', time: '09:00', note: '空腹', remindDays: 0 } });
  await saveAction({ type: 'task.save', task: { type: 'task', title: '游泳训练', date: '2026-12-10', time: '17:00', note: '', remindDays: 0 } });
  await saveAction({ type: 'task.save', task: { type: 'event', title: '班级秋游', date: '2026-12-18', time: '', note: '带水壶', remindDays: 3 } });
  await saveAction({ type: 'task.save', task: { type: 'task', title: '寒假计划', date: '2027-01-08', time: '10:00', note: '', remindDays: 0 } });

  await page.goto(env.origin, { waitUntil: 'load' });
  await Q.ready(page, familyId);
  await Q.B.navigate(page, 'reminders');

  async function measureCalendar(viewportName) {
    const measured = await page.evaluate(() => {
      const days = Array.from(document.querySelectorAll('.reminder-calendar .calendar-day')).map(el => {
        const r = el.getBoundingClientRect();
        return {
          id: el.dataset.id,
          width: r.width,
          height: r.height,
          pills: Array.from(el.querySelectorAll('.calendar-day-pill')).map(p => p.textContent),
          more: el.querySelector('.calendar-day-more')?.textContent || ''
        };
      });
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth,
        minDayWidth: Math.min(...days.map(d => d.width)),
        minDayHeight: Math.min(...days.map(d => d.height)),
        days
      };
    });
    assert.ok(measured.scrollWidth <= measured.innerWidth + 1, viewportName + ': no horizontal overflow (' + measured.scrollWidth + ' <= ' + measured.innerWidth + ')');
    assert.ok(measured.minDayWidth >= 47.9, viewportName + ': calendar cells >= 48px wide (' + measured.minDayWidth + ')');
    assert.ok(measured.minDayHeight >= 47.9, viewportName + ': calendar cells >= 48px tall (' + measured.minDayHeight + ')');
    return measured;
  }

  await Q.check('Reminders tab shows month calendar open by default with inline event pills and overflow count', async () => {
    await page.waitForSelector('.reminder-calendar', { visible: true });
    assert.equal(await page.$eval(a('reminder-calendar-toggle'), el => el.getAttribute('aria-expanded')), 'true');

    const m = await measureCalendar('phone-390');
    const dec9 = m.days.find(d => d.id === '2026-12-09');
    const dec10 = m.days.find(d => d.id === '2026-12-10');
    const dec18 = m.days.find(d => d.id === '2026-12-18');
    assert.deepEqual(dec9.pills, ['期末家长会', '钢琴课']);
    assert.equal(dec9.more, '+2');
    assert.deepEqual(dec10.pills, ['儿童体检', '游泳训练']);
    assert.equal(dec10.more, '');
    assert.deepEqual(dec18.pills, ['班级秋游']);
    assert.ok(await page.$('.calendar-day[data-id="2026-12-10"] .calendar-day-pill.is-event'));
    assert.ok(await page.$('.calendar-day[data-id="2026-12-10"] .calendar-day-pill.is-task'));
    await Q.shot(page, 'reminders-calendar-phone');
  });

  await Q.check('Selecting a day keeps its inline pills legible and updates the agenda list below', async () => {
    await click(page, a('calendar-date', '2026-12-10'));
    assert.equal(await page.$eval(a('calendar-date', '2026-12-10'), el => el.getAttribute('aria-pressed')), 'true');
    assert.equal(await page.$eval('.calendar-agenda-heading time', el => el.dateTime), '2026-12-10');
    const agendaText = await page.$eval('.reminders-agenda-col', el => el.innerText);
    assert.match(agendaText, /儿童体检/);
    assert.match(agendaText, /游泳训练/);
    assert.deepEqual(
      await page.$$eval('.calendar-day[data-id="2026-12-10"] .calendar-day-pill', els => els.map(e => e.textContent)),
      ['儿童体检', '游泳训练']
    );
    await Q.shot(page, 'reminders-calendar-selected');
  });

  await Q.check('Month navigation shows next month event pills and 回今天 returns to today', async () => {
    await click(page, 'button[aria-label="下个月"]');
    await page.waitForSelector('.calendar-day[data-id="2027-01-08"] .calendar-day-pill');
    assert.equal(await page.$eval('.calendar-day[data-id="2027-01-08"] .calendar-day-pill', el => el.textContent), '寒假计划');
    await click(page, '.calendar-today-btn');
    assert.equal(await page.$eval('.calendar-agenda-heading time', el => el.dateTime), '2026-12-09');
  });

  await Q.check('Calendar toggle still collapses and restores the month calendar cleanly', async () => {
    await click(page, a('reminder-calendar-toggle'));
    assert.equal(await page.$('.reminder-calendar'), null);
    assert.equal(await page.$eval(a('reminder-calendar-toggle'), el => el.getAttribute('aria-expanded')), 'false');
    await click(page, a('reminder-calendar-toggle'));
    await page.waitForSelector('.reminder-calendar', { visible: true });
    assert.equal(await page.$eval(a('reminder-calendar-toggle'), el => el.getAttribute('aria-expanded')), 'true');
  });

  await Q.check('Calendar stays readable with >=48px targets and zero horizontal overflow on 320px and 1024px', async () => {
    await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1 });
    await measureCalendar('small-phone-320');
    await Q.shot(page, 'reminders-calendar-320');

    await page.setViewport({ width: 1024, height: 768, deviceScaleFactor: 1 });
    await measureCalendar('desktop-1024');
    await Q.shot(page, 'reminders-calendar-desktop');
  });

  assert.deepEqual(Q.report.pageErrors, []);
});
