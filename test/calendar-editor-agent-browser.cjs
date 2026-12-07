'use strict';

const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const Q = require('./saas-browser.cjs');
const {createAssistantService} = require('../assistant-service.cjs');

const multi = 'Two pending edits reach the editor and SQLite after a single apply';
const restore = 'Restoring the saved time keeps the unsaved note through PIN verification';
const saved = 'Saved note edit leaves an unapplied pending meeting move behind';
const applied = 'Applied move is removed from the editor when only the saved meeting note is changed';
const swimming = 'Swimming draft keeps its target and date with a dirty meeting editor open';
const manualTime = 'Pending note keeps the hand-edited time in the card, editor, PIN and SQLite';
const explicitTime = 'Explicitly requesting the prior time replaces a manual time override';
const skippedTime = 'A changed time from an unapplied intermediate card reaches the editor';
const date = '2027-02-12', nextDay = '2027-02-13';
const original = {date, time:'16:00', note:'带笔'};
const onlyNote = '以当前已保存的家长会为准，只改备注为带浴巾，刚才的改期先不做';
const apply = '[data-assistant-action="apply"]';
const calendar = {skills:['calendar']};
const moveCalendar = {...calendar, calendarOperation:'move'};
const move = (taskId, change) => ({taskId, operation:'move', ...change});
const fields = ({title, date, time, note}) => ({title, date, time, note});

Q.execute(async () => {
  Q.configureSelection([multi, restore, saved, applied, swimming, manualTime, explicitTime, skippedTime].map(label => ({label})));
  const calls = [];
  const assistantService = createAssistantService({apiKey:'fixture', chatEnabled:true, fetch:async (_url, init) => {
    const [name, args] = calls.shift();
    const request = JSON.parse(init.body);
    assert.ok(request.tools.some(tool => tool.function.name === name));
    const tool = {id:randomUUID(), type:'function', function:{name, arguments:JSON.stringify(args)}};
    return Response.json({id:randomUUID(), object:'chat.completion', created:1, model:request.model,
      choices:[{index:0, finish_reason:'tool_calls', message:{role:'assistant', content:null, tool_calls:[tool]}}]});
  }});
  const env = await Q.initialize({assistantService});
  env.clock(Date.parse(date + 'T09:00:00+08:00'));
  Q.phase('calendar-editor');

  async function fixture() {
    const page = await env.newPage({width:390, height:844, controlledClock:true});
    Q.active(page);
    const headers = await Q.signInFixture(page, 'calendar-' + randomUUID() + '@example.test');
    const familyId = await Q.fixtureFamily(headers, '日程编辑测试家庭', '小禾');
    const setup = await env.request('/api/action', {method:'POST', headers:{...headers, 'X-Family-ID':familyId},
      body:{revision:1, action:{id:'setup', type:'parent.setup', method:'pin', pin:Q.PIN, confirmPin:Q.PIN}}});
    assert.equal(setup.status, 200);
    await page.goto(env.origin, {waitUntil:'domcontentloaded'});
    await page.waitForFunction(() => ['business','families'].includes(window.FamilySaas?.status().view));
    if ((await Q.status(page)).view === 'families') await Q.click(page, Q.sa('select-family', familyId));
    await Q.ready(page, familyId);
    await Q.B.navigate(page, 'reminders');

    async function storedTasks() {
      const {rows} = await env.database.query('SELECT state FROM saas_families WHERE id=$1', [familyId]);
      return rows[0].state.tasks;
    }
    async function verify() {
      await Q.B.verify(page, Q.PIN);
      await Q.B.noSheet(page);
      await Q.settled(page);
    }
    for (const title of ['家长会', '游泳课']) {
      await Q.click(page, Q.action('task-new'));
      await Q.B.fillForm(page, {title, ...original});
      await Q.click(page, Q.save);
      await verify();
    }
    const before = await storedTasks();
    const meeting = before.find(row => row.title === '家长会');
    const swim = before.find(row => row.title === '游泳课');
    assert.ok(meeting && swim && meeting.id !== swim.id);
    async function openPanel() {
      await Q.click(page, '.sheet .assistant-sheet-entry');
      await page.waitForFunction(() => window.FamilyAssistantPanel?.getState().loaded);
    }
    async function openTask(task, unsaved = {}) {
      await Q.click(page, Q.action('task-edit', task.id));
      await Q.B.fillForm(page, unsaved);
      await openPanel();
    }
    async function turn(prompt, skill, name, args) {
      calls.push(['load_skill', skill], [name, args]);
      await Q.B.fill(page, '#assistant-chat-input', prompt);
      const [response] = await Promise.all([
        page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/assistant/chat/turn'),
        Q.click(page, '#assistant-chat-send')
      ]);
      assert.equal(response.status(), 200);
      const body = await response.json();
      const card = body.messages.findLast(m => m.role === 'assistant').result;
      await page.waitForFunction(() => !window.FamilyAssistantPanel.getState().busy);
      assert.deepEqual(calls, []);
      assert.equal(card.source, 'model');
      assert.equal(card.action?.type, 'task.save', JSON.stringify(card));
      const last = await page.$$eval('.assistant-message:not(.assistant-message-user)', messages => {
        const node = messages.at(-1);
        return {source:node.querySelector('.assistant-message-source')?.textContent,
          summary:node.querySelector('.assistant-draft-pending p')?.textContent};
      });
      assert.deepEqual(last, {source:'AI', summary:card.summary});
      assert.deepEqual(await storedTasks(), before, 'Assistant reply must not save either task');
      return card;
    }
    async function applyCard() {
      await Q.click(page, apply);
      return fields(await page.$eval('#editor-form', el => Object.fromEntries(new FormData(el))));
    }
    async function confirm(card, target, expectedCard, expectedForm = expectedCard, expectedPreview) {
      const patch = card.action.payload.task;
      const preview = await page.$eval('.assistant-draft-pending', el => el.innerText);
      const editor = await applyCard();
      await Q.click(page, Q.save);
      await page.waitForSelector('#parent-form [name="answer"]');
      const review = await page.$$eval('.authorization-summary dl > div', rows =>
        Object.fromEntries(rows.map(el => [el.querySelector('dt').textContent, el.querySelector('dd').textContent])));
      assert.deepEqual(await storedTasks(), before, 'Changes must wait for PIN approval');
      await verify();
      const after = await storedTasks();
      assert.deepEqual(after.filter(row => row.id !== target.id), before.filter(row => row.id !== target.id),
        'Every other SQLite record must stay unchanged');
      const updated = after.find(row => row.id === target.id);
      assert.deepEqual({id:patch.id, card:fields({...target, ...patch}), editor,
        pin:fields({title:review['提醒'], date:review['日期'], time:review['时间'], note:review['备注']}), sqlite:fields(updated)},
      {id:target.id, card:expectedCard, editor:expectedForm, pin:expectedForm, sqlite:expectedForm});
      if (expectedPreview) assert.ok(preview.includes(expectedPreview), preview);
    }
    return {page, meeting, swim, openPanel, openTask, turn, applyCard, confirm};
  }

  await Q.check(multi, async () => {
    const {meeting, openTask, turn, confirm} = await fixture();
    await openTask(meeting);
    const first = await turn('把家长会改到2月13日', moveCalendar, 'draft_calendar_item', move(meeting.id, {date:nextDay}));
    assert.match(first.summary, /→ 2027-02-13 16:00/);
    const second = await turn('再改到17点', moveCalendar, 'draft_calendar_item', move(meeting.id, {base:'pending', time:'17:00'}));
    assert.match(second.summary, /→ 2027-02-13 17:00/);
    await confirm(second, meeting, {...fields(meeting), date:nextDay, time:'17:00'});
  });
  await Q.check(restore, async () => {
    const {swim, openTask, turn, confirm} = await fixture();
    await openTask(swim, {time:'17:00', note:'带新泳衣'});
    const card = await turn('把时间改回下午四点，备注保留', moveCalendar, 'draft_calendar_item', move(swim.id, {time:'16:00'}));
    assert.match(card.summary, /2027-02-12 16:00/);
    await confirm(card, swim, fields(swim), {...fields(swim), note:'带新泳衣'});
  });
  for (const label of [saved, applied]) {
    await Q.check(label, async () => {
      const {page, meeting, openTask, turn, openPanel, applyCard, confirm} = await fixture();
      await openTask(meeting);
      const first = await turn('把家长会改到2月13日17点', moveCalendar, 'draft_calendar_item',
        move(meeting.id, {date:nextDay, time:'17:00'}));
      assert.equal(first.action.payload.task.id, meeting.id);
      assert.match(first.summary, /→ 2027-02-13 17:00/);
      if (label === applied) {
        assert.deepEqual(await applyCard(), {...fields(meeting), date:nextDay, time:'17:00'});
        await Q.B.fillForm(page, {title:'家长会（家委代表）'});
        await openPanel();
      } else {
        await Q.click(page, 'button[data-assistant-action="close"]');
        await Q.B.closeSheet(page);
        await openTask(meeting);
      }
      const card = await turn(onlyNote, calendar, 'draft_reminder', {id:meeting.id, base:'saved', note:'带浴巾'});
      const expected = {...fields(meeting), note:'带浴巾'};
      await confirm(card, meeting, expected, label === applied ? {...expected, title:'家长会（家委代表）'} : expected);
      assert.deepEqual(card.calendarEditFields, ['note']);
      assert.match(card.summary, /2027-02-12 16:00/);
      assert.doesNotMatch(card.summary, /2027-02-13|17:00/);
    });
  }
  await Q.check(swimming, async () => {
    const {page, meeting, swim, openTask, turn, confirm} = await fixture();
    await openTask(swim);
    const first = await turn('游泳课改到2月13日', moveCalendar, 'draft_calendar_item', move(swim.id, {date:nextDay}));
    assert.equal(first.action.payload.task.id, swim.id);
    assert.match(first.summary, /→ 2027-02-13 16:00/);
    await Q.click(page, 'button[data-assistant-action="close"]');
    await Q.B.closeSheet(page);
    await openTask(meeting, {note:'家长会表单的手写备注'});
    const card = await turn('继续上面那张游泳课草稿，只把时间改成下午五点', calendar, 'draft_calendar_change',
      {reference:'last', base:'pending', operation:'move', time:'17:00'});
    await confirm(card, swim, {...fields(swim), date:nextDay, time:'17:00'});
    assert.match(card.summary, /游泳课.*→ 2027-02-13 17:00/);
  });
  for (const label of [manualTime, explicitTime, skippedTime]) {
    await Q.check(label, async () => {
      const {page, meeting, openTask, turn, openPanel, applyCard, confirm} = await fixture();
      await openTask(meeting);
      const moved = {...fields(meeting), date:nextDay, time:'17:00'};
      await turn('家长会改到2月13日17点', moveCalendar, 'draft_calendar_item',
        move(meeting.id, {date:nextDay, time:'17:00'}));
      assert.deepEqual(await applyCard(), moved);
      await Q.B.fillForm(page, {time:'17:30'});
      await openPanel();
      if (label === skippedTime) {
        await turn('把草稿时间改成18点', moveCalendar, 'draft_calendar_item',
          move(meeting.id, {base:'pending', time:'18:00'}));
      }
      const card = await turn('继续这张草稿，只把备注改成带水', calendar, 'draft_reminder',
        {id:meeting.id, base:'pending', note:'带水'});
      const expected = {...moved, time:label === skippedTime ? '18:00' : '17:00', note:'带水'};
      const withManualTime = {...expected, time:'17:30'};
      if (label === explicitTime) {
        assert.deepEqual(await applyCard(), withManualTime);
        await openPanel();
        const next = await turn('还是改成17点', moveCalendar, 'draft_calendar_item',
          move(meeting.id, {base:'pending', time:'17:00'}));
        await confirm(next, meeting, expected);
      } else if (label === manualTime) {
        await confirm(card, meeting, expected, withManualTime, '17:30');
      } else {
        await confirm(card, meeting, expected);
      }
    });
  }
  assert.deepEqual(Q.report.pageErrors, []);
});
