'use strict';

const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const {createAssistantService} = require('./assistant-fixture.cjs');

const multi = 'Two pending edits reach the editor and SQLite after a single apply';
const restore = 'Restoring the saved time keeps the unsaved note through PIN verification';
const date = '2027-02-12';
const original = {date, time:'16:00', note:'带笔'};

Q.execute(async () => {
  Q.configureSelection([{label:multi}, {label:restore}]);
  const calls = [];
  const assistantService = createAssistantService({apiKey:'fixture', chatEnabled:true, fetch:async (_url, init) => {
    const [name, args] = calls.shift();
    assert.ok(JSON.parse(init.body).tools.some(tool => tool.function.name === name));
    const tool = {type:'function', function:{name, arguments:JSON.stringify(args)}};
    return Response.json({choices:[{message:{tool_calls:[tool]}}]});
  }});
  const env = await Q.initialize({assistantService});
  env.clock(Date.parse(date + 'T09:00:00+08:00'));
  const page = await env.newPage({width:390, height:844, controlledClock:true});
  Q.active(page);
  Q.phase('calendar-editor');
  const headers = await Q.signInFixture(page, 'calendar-editor-' + Q.RUN + '@example.test');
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
    return rows[0].state.tasks.filter(row => !row.deleted);
  }
  async function verify() {
    await Q.B.verify(page, Q.PIN);
    await Q.B.noSheet(page);
    await Q.settled(page);
  }
  async function editExisting(title, unsaved = {}) {
    await Q.click(page, Q.action('task-new'));
    await Q.B.fillForm(page, {title, ...original});
    await Q.click(page, Q.save);
    await verify();
    const task = (await storedTasks()).find(row => row.title === title);
    assert.ok(task);
    await Q.click(page, Q.action('task-edit', task.id));
    await Q.B.fillForm(page, unsaved);
    await Q.click(page, '.sheet .assistant-sheet-entry');
    await page.waitForFunction(() => window.FamilyAssistantPanel?.getState().loaded);
    return task.id;
  }
  async function move(taskId, prompt, change) {
    calls.push(['load_skill', {skills:['calendar'], calendarOperation:'move'}],
      ['draft_calendar_item', {taskId, operation:'move', ...change}]);
    const before = await page.evaluate(() => window.FamilyAssistantPanel.getState().messageCount);
    await Q.B.fill(page, '#assistant-chat-input', prompt);
    await Q.click(page, '#assistant-chat-send');
    await page.waitForFunction(count => {
      const panel = window.FamilyAssistantPanel.getState();
      return panel.messageCount >= count + 2 && !panel.busy;
    }, {timeout:6000}, before);
    assert.deepEqual(calls, []);
    const reply = await page.$eval('.assistant-message:not(.assistant-message-user):last-of-type', node => ({
      text:node.innerText, source:node.querySelector('.assistant-message-source')?.textContent,
      card:node.querySelector('.assistant-draft-pending p')?.textContent
    }));
    assert.equal(reply.source, 'AI', reply.text);
    assert.ok(reply.card, reply.text);
    return reply.card;
  }
  function fields({date, time, note}) { return {date, time, note}; }
  async function applyAndSave(id, expected) {
    await Q.click(page, '[data-assistant-action="apply"]');
    const editor = fields(await page.$eval('#editor-form', el => Object.fromEntries(new FormData(el))));
    await Q.click(page, Q.save);
    await page.waitForSelector('#parent-form [name="answer"]');
    const saved = async () => fields((await storedTasks()).find(task => task.id === id));
    assert.deepEqual(await saved(), original, 'Changes must wait for PIN approval');
    await verify();
    assert.deepEqual({editor, sqlite:await saved()}, {editor:expected, sqlite:expected});
  }

  await Q.check(multi, async () => {
    const id = await editExisting('家长会');
    const first = await move(id, '把家长会改到2月13日', {date:'2027-02-13'});
    assert.match(first, /→ 2027-02-13 16:00/);
    const second = await move(id, '再改到17点', {time:'17:00'});
    assert.match(second, /→ 2027-02-13 17:00/);
    await applyAndSave(id, {...original, date:'2027-02-13', time:'17:00'});
  });
  await Q.check(restore, async () => {
    const id = await editExisting('游泳课', {time:'17:00', note:'带新泳衣'});
    const card = await move(id, '把时间改回下午四点，备注保留', {time:'16:00'});
    assert.match(card.split('→').at(-1), /2027-02-12 16:00/);
    await applyAndSave(id, {...original, note:'带新泳衣'});
  });
  assert.deepEqual(Q.report.pageErrors, []);
});
