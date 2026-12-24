'use strict';

// Verifies that Parent Reminders opens the month calendar by default with inline iPhone-style event pills across viewports.
const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const { action: a, click } = Q;

Q.execute(async () => {
  Q.phase('reminders-calendar');
  Q.report.command = 'node test/reminders-calendar-browser.cjs';
  const assertInsetOnlyShadow = (shadow, label) => {
    if (!shadow || shadow === 'none') return;
    for (const layer of shadow.split(/,(?![^(]*\))/)) {
      assert.ok(/\binset\b/.test(layer), label + ' must not draw outer box-shadow outside padding-box (' + shadow + ')');
    }
  };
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
  const categories = doneAdded.state.pointCategories || [];
  const studyCategoryId = categories[0] ? categories[0].id : '';
  const habitCategoryId = categories[1] ? categories[1].id : studyCategoryId;
  await saveAction({ type: 'points.add', name: '每日自主阅读', points: 5, reason: '专心完成', categoryId: studyCategoryId });
  await saveAction({ type: 'points.add', name: '按时整理书包', points: 3, reason: '自己检查', categoryId: habitCategoryId });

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
      const pills = Array.from(document.querySelectorAll('.reminder-calendar .calendar-day-pill')).map(el => {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return {
          text: el.textContent,
          whiteSpace: cs.whiteSpace,
          overflowWrap: cs.overflowWrap,
          lineClamp: cs.webkitLineClamp || cs.lineClamp,
          width: r.width,
          height: r.height
        };
      });
      const headerButtons = Array.from(document.querySelectorAll('.app-header .header-tools button')).map(el => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return {
          action: el.dataset.action,
          text: el.innerText.trim(),
          width: r.width,
          height: r.height,
          isManage: el.classList.contains('header-manage-btn'),
          backgroundClip: cs.backgroundClip,
          boxShadow: cs.boxShadow
        };
      });
      const reminderButtons = Array.from(document.querySelectorAll('.reminders-screen .nav-add, .reminders-screen .day-tab, .reminders-screen .reminder-toolbar .text-button, .calendar-today-btn, .calendar-month-button')).map(el => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return {
          action: el.dataset.action,
          width: r.width,
          height: r.height,
          visualHeight: r.height - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth),
          radius: parseFloat(cs.borderTopLeftRadius),
          backgroundClip: cs.backgroundClip,
          boxShadow: cs.boxShadow
        };
      });
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth,
        minDayWidth: Math.min(...days.map(d => d.width)),
        minDayHeight: Math.min(...days.map(d => d.height)),
        pills,
        headerButtons,
        reminderButtons,
        days
      };
    });
    assert.ok(measured.scrollWidth <= measured.innerWidth + 1, viewportName + ': no horizontal overflow (' + measured.scrollWidth + ' <= ' + measured.innerWidth + ')');
    assert.ok(measured.minDayWidth >= 47.9, viewportName + ': calendar cells >= 48px wide (' + measured.minDayWidth + ')');
    assert.ok(measured.minDayHeight >= 47.9, viewportName + ': calendar cells >= 48px tall (' + measured.minDayHeight + ')');
    assert.ok(measured.pills.length > 0, viewportName + ': calendar has inline event pills');
    for (const pill of measured.pills) {
      assert.equal(pill.whiteSpace, 'normal', viewportName + ': pill wraps text (' + pill.text + ')');
      assert.equal(pill.lineClamp, '2', viewportName + ': pill clamps at 2 lines (' + pill.text + ')');
      assert.ok(pill.height >= 14, viewportName + ': pill has readable height (' + pill.text + ')');
    }
    for (const btn of measured.headerButtons) {
      assert.ok(btn.width >= 47.9 && btn.height >= 47.9, viewportName + ': header button >= 48px (' + btn.action + ')');
      if (btn.isManage) {
        assert.equal(btn.backgroundClip, 'padding-box', viewportName + ': header manage button clips background to padding-box');
        assertInsetOnlyShadow(btn.boxShadow, viewportName + ': header manage button');
      }
    }
    for (const btn of measured.reminderButtons) {
      assert.ok(btn.width >= 47.9 && btn.height >= 47.9, viewportName + ': reminder button >= 48px (' + btn.action + ')');
      assert.ok(btn.visualHeight >= 34.5 && btn.visualHeight <= 37.5, viewportName + ': reminder button visualHeight ~36px (' + btn.action + ' = ' + btn.visualHeight + ')');
      assert.ok(btn.radius >= 18, viewportName + ': reminder button pill/circle radius >= 18px (' + btn.action + ')');
      assert.equal(btn.backgroundClip, 'padding-box', viewportName + ': reminder button clips background to padding-box (' + btn.action + ')');
      assertInsetOnlyShadow(btn.boxShadow, viewportName + ': reminder button (' + btn.action + ')');
    }
    const manageBtn = measured.headerButtons.find(b => b.action === 'preferences');
    assert.equal(manageBtn?.text, '管理', viewportName + ': header preferences button shows 管理');
    return measured;
  }

  await Q.check('Reminders tab shows month calendar open by default with inline event pills and overflow count', async () => {
    await page.waitForSelector('.reminder-calendar', { visible: true });
    assert.equal(await page.$eval(a('reminder-calendar-toggle'), el => el.getAttribute('aria-expanded')), 'true');

    const weekLayout = await page.evaluate(() => {
      const headers = Array.from(document.querySelectorAll('.calendar-weekdays span')).map(el => ({
        text: el.textContent,
        weekend: el.classList.contains('is-weekend'),
        left: Math.round(el.getBoundingClientRect().left)
      }));
      const cell = id => {
        const el = document.querySelector('.calendar-day[data-id="' + id + '"]');
        return {
          weekend: el.classList.contains('is-weekend'),
          left: Math.round(el.getBoundingClientRect().left)
        };
      };
      return {
        firstWeekday: document.querySelector('.calendar-grid').style.getPropertyValue('--first-weekday').trim(),
        headers,
        tueDec1: cell('2026-12-01'),
        satDec5: cell('2026-12-05'),
        sunDec6: cell('2026-12-06'),
        monDec7: cell('2026-12-07')
      };
    });
    assert.deepEqual(weekLayout.headers.map(h => h.text), ['日', '一', '二', '三', '四', '五', '六']);
    assert.deepEqual(weekLayout.headers.map(h => h.weekend), [true, false, false, false, false, false, true]);
    assert.equal(weekLayout.firstWeekday, '3');
    assert.ok(Math.abs(weekLayout.tueDec1.left - weekLayout.headers[2].left) <= 2, 'Dec 1 (Tuesday) aligns under 二 column');
    assert.ok(Math.abs(weekLayout.sunDec6.left - weekLayout.headers[0].left) <= 2, 'Dec 6 (Sunday) aligns under first 日 column');
    assert.ok(Math.abs(weekLayout.satDec5.left - weekLayout.headers[6].left) <= 2, 'Dec 5 (Saturday) aligns under last 六 column');
    assert.equal(weekLayout.sunDec6.weekend, true);
    assert.equal(weekLayout.satDec5.weekend, true);
    assert.equal(weekLayout.monDec7.weekend, false);

    const m = await measureCalendar('phone-390');
    const dec9 = m.days.find(d => d.id === '2026-12-09');
    const dec10 = m.days.find(d => d.id === '2026-12-10');
    const dec18 = m.days.find(d => d.id === '2026-12-18');
    assert.deepEqual(dec9.pills, ['期末家长会', '钢琴课']);
    assert.equal(dec9.more, '+2');
    assert.deepEqual(dec10.pills, ['儿童体检', '游泳训练']);
    assert.equal(dec10.more, '');
    assert.deepEqual(dec18.pills, ['班级秋游']);
    assert.ok(m.pills.find(p => p.text === '期末家长会').height >= 20, 'phone-390: multi-char event title wraps across 2 lines');
    assert.ok(await page.$('.calendar-day[data-id="2026-12-10"] .calendar-day-pill.is-event'));
    assert.ok(await page.$('.calendar-day[data-id="2026-12-10"] .calendar-day-pill.is-task'));
    await Q.shot(page, 'reminders-calendar-phone');
    await page.hover('.reminders-screen .nav-add');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.reminders-screen .nav-add')).backgroundColor === 'rgb(34, 67, 108)');
    const hoveredNavAdd = await page.$eval('.reminders-screen .nav-add', el => {
      const cs = getComputedStyle(el);
      return { backgroundColor: cs.backgroundColor, backgroundClip: cs.backgroundClip, boxShadow: cs.boxShadow };
    });
    assert.equal(hoveredNavAdd.backgroundColor, 'rgb(34, 67, 108)', 'phone-390: hovered nav-add applies hover fill');
    assert.equal(hoveredNavAdd.backgroundClip, 'padding-box', 'phone-390: hovered nav-add keeps padding-box clip');
    assertInsetOnlyShadow(hoveredNavAdd.boxShadow, 'phone-390: hovered nav-add');
    await page.mouse.move(0, 0);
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
    const futureTaskId = await page.$eval('.task-row[data-task-type="event"]', row => row.dataset.taskId);
    await click(page, '[data-action="task-edit"][data-id="' + futureTaskId + '"]');
    await page.waitForSelector('.sheet[data-form-kind="task"]', { visible: true });
    assert.equal(await page.$eval('.sheet[data-form-kind="task"] [data-action="task-toggle"]', el => el.textContent.trim()), '提前完成');
    await click(page, '.sheet[data-form-kind="task"] [data-action="task-toggle"]');
    await page.waitForFunction(id => {
      const task = window.FamilyDemo.getState().tasks.find(item => item.id === id);
      return task && task.done && task.completionStatus === 'completed_early';
    }, { timeout: 12000 }, futureTaskId);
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

  await Q.check('Parent header 管理 button surfaces 积分分类, 常用行为 and 礼品管理 cleanly', async () => {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await click(page, a('preferences'));
    await page.waitForSelector('.sheet[data-form-kind="preferences"]', { visible: true });
    assert.equal(await page.$eval('.sheet[data-form-kind="preferences"] .sheet-heading h2', el => el.textContent.trim()), '管理与设置');
    assert.equal(await page.$eval('.sheet[data-form-kind="preferences"] #preferences-manage-heading', el => el.textContent.trim()), '规则与内容管理');
    for (const action of ['point-categories', 'point-list', 'reward-list']) {
      await page.waitForSelector('.sheet[data-form-kind="preferences"] ' + a(action), { visible: true });
    }
    await Q.shot(page, 'parent-manage-menu');

    await click(page, '.sheet[data-form-kind="preferences"] ' + a('point-categories'));
    await page.waitForSelector('.sheet[data-form-kind="pointCategories"]', { visible: true });
    await click(page, '.sheet[data-form-kind="pointCategories"] .sheet-back-btn');
    await page.waitForSelector('.sheet[data-form-kind="preferences"]', { visible: true });

    await click(page, '.sheet[data-form-kind="preferences"] ' + a('point-list'));
    await page.waitForSelector('.sheet[data-form-kind="point-list"]', { visible: true });
    const pointListHeader = await page.evaluate(() => Array.from(document.querySelectorAll('.sheet[data-form-kind="point-list"] .sheet-header button')).map(el => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const orb = el.querySelector('.assistant-orb-mini');
      return {
        action: el.dataset.action,
        text: el.innerText.trim(),
        width: r.width,
        height: r.height,
        visualHeight: orb ? orb.getBoundingClientRect().height : r.height - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth),
        radius: parseFloat(cs.borderTopLeftRadius)
      };
    }));
    for (const btn of pointListHeader) {
      assert.ok(btn.width >= 47.9 && btn.height >= 47.9, 'point-list header >= 48px (' + btn.action + ')');
      assert.ok(btn.visualHeight >= 34.5 && btn.visualHeight <= 37.5, 'point-list header visualHeight ~36px (' + btn.action + ' = ' + btn.visualHeight + ')');
      assert.ok(btn.radius >= 18, 'point-list header radius >= 18px (' + btn.action + ')');
    }
    await Q.shot(page, 'point-list-header');
    await click(page, '.sheet[data-form-kind="point-list"] .sheet-back-btn');
    await page.waitForSelector('.sheet[data-form-kind="preferences"]', { visible: true });

    await click(page, '.sheet[data-form-kind="preferences"] ' + a('reward-list'));
    await page.waitForSelector('.sheet[data-form-kind="reward-list"]', { visible: true });
    const rewardListHeader = await page.evaluate(() => Array.from(document.querySelectorAll('.sheet[data-form-kind="reward-list"] .sheet-header button')).map(el => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const orb = el.querySelector('.assistant-orb-mini');
      return {
        action: el.dataset.action,
        text: el.innerText.trim(),
        width: r.width,
        height: r.height,
        visualHeight: orb ? orb.getBoundingClientRect().height : r.height - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth),
        radius: parseFloat(cs.borderTopLeftRadius)
      };
    }));
    assert.ok(rewardListHeader.some(b => b.action === 'reward-new' && b.text === '新建'), 'reward-list uses consistent + 新建 pill');
    for (const btn of rewardListHeader) {
      assert.ok(btn.width >= 47.9 && btn.height >= 47.9, 'reward-list header >= 48px (' + btn.action + ')');
      assert.ok(btn.visualHeight >= 34.5 && btn.visualHeight <= 37.5, 'reward-list header visualHeight ~36px (' + btn.action + ' = ' + btn.visualHeight + ')');
      assert.ok(btn.radius >= 18, 'reward-list header radius >= 18px (' + btn.action + ')');
    }
    await Q.shot(page, 'reward-list-header');
    await click(page, '.sheet[data-form-kind="reward-list"] .sheet-back-btn');
    await page.waitForSelector('.sheet[data-form-kind="preferences"]', { visible: true });

    await click(page, '.sheet[data-form-kind="preferences"] [data-action="form-close"]');
    await page.waitForFunction(() => !document.querySelector('.sheet[data-form-kind="preferences"]'));
  });

  await Q.check('Parent home and week summary expose unmistakable pill affordances including 管理分类', async () => {
    await Q.B.navigate(page, 'points');
    await page.waitForSelector('.points-home', { visible: true });

    const homeButtons = await page.evaluate(() => {
      const inspect = selector => {
        const el = document.querySelector(selector);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return {
          text: el.innerText.trim(),
          width: r.width,
          height: r.height,
          visualHeight: r.height - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth),
          radius: parseFloat(cs.borderTopLeftRadius),
          hasChevron: !!el.querySelector('.icon'),
          bg: cs.backgroundColor,
          backgroundClip: cs.backgroundClip,
          shadow: cs.boxShadow
        };
      };
      const segEl = document.querySelector('.points-trend .cat-period-seg');
      const segBtns = [...document.querySelectorAll('.points-trend .cat-period-btn')];
      const segStyle = segEl ? getComputedStyle(segEl) : null;
      return {
        manage: inspect('.app-header .header-manage-btn'),
        week: inspect('.points-trend [data-action="home-week"]'),
        recent: inspect('.points-recent .points-section-link'),
        periodSeg: segEl ? {
          count: segBtns.length,
          bg: segStyle.backgroundColor,
          activeText: segBtns.find(b => b.getAttribute('aria-checked') === 'true')?.innerText.trim() || ''
        } : null
      };
    });

    for (const [label, btn] of Object.entries({ manage: homeButtons.manage, week: homeButtons.week, recent: homeButtons.recent })) {
      assert.ok(btn, label + ' button exists on home');
      assert.ok(btn.width >= 47.9 && btn.height >= 47.9, label + ' button >= 48px');
      assert.ok(btn.visualHeight >= 34.5 && btn.visualHeight <= 37.5, label + ' visualHeight ~36px (' + btn.visualHeight + ')');
      assert.ok(btn.radius >= 18, label + ' pill radius >= 18px');
      assert.notEqual(btn.bg, 'rgba(0, 0, 0, 0)', label + ' renders visible pill fill');
      assert.notEqual(btn.shadow, 'none', label + ' renders visible pill hairline');
      assert.equal(btn.backgroundClip, 'padding-box', label + ' clips background to padding-box');
      assertInsetOnlyShadow(btn.shadow, label + ' button');
    }
    assert.ok(homeButtons.periodSeg, 'period segmented control exists on home');
    assert.equal(homeButtons.periodSeg.count, 4);
    assert.notEqual(homeButtons.periodSeg.bg, 'rgba(0, 0, 0, 0)');
    assert.equal(homeButtons.periodSeg.activeText, '近7天');
    await Q.shot(page, 'parent-home-buttons');

    await click(page, '.points-trend [data-action="home-week"]');
    await page.waitForSelector('.sheet[data-form-kind="homeWeek"] .points-categories', { visible: true });
    const manageCat = await page.$eval('.sheet[data-form-kind="homeWeek"] .points-categories [data-action="point-categories"]', el => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        text: el.innerText.trim(),
        width: r.width,
        height: r.height,
        visualHeight: r.height - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth),
        radius: parseFloat(cs.borderTopLeftRadius),
        hasChevron: !!el.querySelector('.icon'),
        bg: cs.backgroundColor,
        shadow: cs.boxShadow
      };
    });
    assert.equal(manageCat.text, '管理分类');
    assert.equal(manageCat.hasChevron, true, '管理分类 shows directional chevron icon');
    assert.ok(manageCat.width >= 47.9 && manageCat.height >= 47.9, '管理分类 target >= 48px');
    assert.ok(manageCat.visualHeight >= 34.5 && manageCat.visualHeight <= 37.5, '管理分类 visualHeight ~36px');
    assert.ok(manageCat.radius >= 18, '管理分类 pill radius >= 18px');
    assert.notEqual(manageCat.bg, 'rgba(0, 0, 0, 0)', '管理分类 renders visible pill fill');
    assert.notEqual(manageCat.shadow, 'none', '管理分类 renders visible pill hairline');
    await Q.shot(page, 'week-summary-manage-category');

    await click(page, '.sheet[data-form-kind="homeWeek"] .points-categories [data-action="point-categories"]');
    await page.waitForSelector('.sheet[data-form-kind="pointCategories"]', { visible: true });
    await click(page, '.sheet[data-form-kind="pointCategories"] .sheet-back-btn');
    await page.waitForSelector('.sheet[data-form-kind="homeWeek"]', { visible: true });
    await click(page, '.sheet[data-form-kind="homeWeek"] [data-action="form-close"]');
    await page.waitForFunction(() => !document.querySelector('.sheet[data-form-kind="homeWeek"]'));
  });

  await Q.check('Rewards sheet header and wallet buttons share exact 36px pill/circle geometry', async () => {
    await Q.B.navigate(page, 'points');
    await click(page, a('jump-rewards'));
    await page.waitForSelector('.sheet[data-form-kind="rewards"]', { visible: true });
    const rewardsMetrics = await page.evaluate(() => {
      const measure = el => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const orb = el.querySelector('.assistant-orb-mini');
        return {
          action: el.dataset.action,
          text: el.innerText.trim(),
          width: r.width,
          height: r.height,
          visualHeight: orb ? orb.getBoundingClientRect().height : r.height - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth),
          radius: parseFloat(cs.borderTopLeftRadius),
          bg: cs.backgroundColor,
          bgImage: cs.backgroundImage,
          shadow: cs.boxShadow
        };
      };
      return {
        headerButtons: Array.from(document.querySelectorAll('.sheet[data-form-kind="rewards"] .sheet-header button')).map(measure),
        giftHistory: measure(document.querySelector('.sheet[data-form-kind="rewards"] .gift-history'))
      };
    });
    for (const btn of [...rewardsMetrics.headerButtons, rewardsMetrics.giftHistory]) {
      assert.ok(btn.width >= 47.9 && btn.height >= 47.9, 'rewards button >= 48px (' + btn.action + ')');
      assert.ok(btn.visualHeight >= 34.5 && btn.visualHeight <= 37.5, 'rewards button visualHeight ~36px (' + btn.action + ' = ' + btn.visualHeight + ')');
      assert.ok(btn.radius >= 18, 'rewards button radius >= 18px (' + btn.action + ')');
    }
    const manageRewards = rewardsMetrics.headerButtons.find(b => b.action === 'reward-list');
    assert.equal(manageRewards?.text, '管理礼品');
    assert.notEqual(manageRewards?.bg, 'rgba(0, 0, 0, 0)');
    assert.notEqual(manageRewards?.shadow, 'none');
    const addRewardBtn = rewardsMetrics.headerButtons.find(b => b.action === 'reward-new');
    assert.equal(addRewardBtn?.bgImage, 'none', 'reward-new uses soft-blue flat circle without dark gradient');
    assert.equal(rewardsMetrics.giftHistory.text, '记录');
    await Q.shot(page, 'rewards-sheet-buttons');
    await page.hover('.sheet[data-form-kind="rewards"] .assistant-sheet-entry');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.sheet[data-form-kind="rewards"] .assistant-sheet-entry')).backgroundColor === 'rgb(237, 242, 248)');
    const hoveredEntry = await page.$eval('.sheet[data-form-kind="rewards"] .assistant-sheet-entry', el => {
      const cs = getComputedStyle(el);
      return { backgroundColor: cs.backgroundColor, backgroundClip: cs.backgroundClip };
    });
    assert.equal(hoveredEntry.backgroundColor, 'rgb(237, 242, 248)', 'rewards: hovered assistant-sheet-entry applies hover fill');
    assert.equal(hoveredEntry.backgroundClip, 'padding-box', 'rewards: hovered assistant-sheet-entry keeps padding-box clip');
    await page.mouse.move(0, 0);

    await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1 });
    const narrowHeaderOverflow = await page.evaluate(() => {
      const sheet = document.querySelector('.sheet[data-form-kind="rewards"]');
      const h = sheet.querySelector('.sheet-header');
      return {
        docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        headerOverflow: h.scrollWidth > h.clientWidth + 1
      };
    });
    assert.equal(narrowHeaderOverflow.docOverflow, false, 'rewards 320px: no document horizontal overflow');
    assert.equal(narrowHeaderOverflow.headerOverflow, false, 'rewards 320px: no sheet header overflow');
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });

    await click(page, '.sheet[data-form-kind="rewards"] [data-action="form-close"]');
  });

  assert.deepEqual(Q.report.pageErrors, []);
});
