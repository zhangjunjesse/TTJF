'use strict';
const assert = require('node:assert/strict');
const Q = require('./saas-browser.cjs');
const {createAssistantService} = require('./assistant-fixture.cjs');

Q.execute(async () => {
  let response;
  const assistantService = createAssistantService({apiKey:'fixture',chatEnabled:true,fetch:async()=>{
    const {name,args}=response;
    const tool={type:'function',function:{name,arguments:JSON.stringify(args)}};
    return Response.json({choices:[{message:{tool_calls:[tool]}}]});
  }});
  const env = await Q.initialize({assistantService});
  env.clock(Date.parse('2026-12-02T10:00:00+08:00'));
  const page = await env.newPage({ width: 390, height: 844, controlledClock: true });
  Q.active(page); Q.phase('calendar');
  const headers = await Q.signInFixture(page, 'calendar-' + Q.RUN + '@example.test');
  const familyId = await Q.fixtureFamily(headers, '提醒测试家庭', '小禾');
  const apiHeaders = { ...headers, 'X-Family-ID': familyId };
  await page.goto(env.origin, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => ['business', 'families'].includes(window.FamilySaas?.status().view));
  if ((await Q.status(page)).view === 'families') await Q.click(page, Q.sa('select-family', familyId));
  await Q.ready(page, familyId);
  assert.equal((await Q.status(page)).deviceRole, 'parent');
  await Q.B.navigate(page, 'reminders');
  const click = (action, id) => Q.click(page, Q.action(action, id));
  const selected = () => page.$eval('.calendar-agenda-heading time', el => el.dateTime);
  async function persisted() {
    const result = await env.request('/api/state', { headers: apiHeaders });
    assert.equal(result.status, 200);
    return result.body.state.tasks.filter(t => !t.deleted);
  }
  async function save() {
    await Q.click(page, Q.save);
    await Q.B.noSheet(page);
    await Q.settled(page);
  }
  let taskId;
  await Q.check('Select a date next year and create an ordinary reminder on that day', async () => {
    assert.equal(await selected(), '2026-12-02');
    await page.waitForSelector('.reminder-calendar', { visible: true });
    assert.equal(await page.$eval('[data-action="reminder-calendar-toggle"]', el => el.getAttribute('aria-expanded')), 'true');
    await Q.click(page, 'button[aria-label="下个月"]');
    await click('calendar-date', '2027-01-08');
    await click('task-new');
    assert.equal(await page.$eval('[name="date"]', e => e.value), '2027-01-08');
    await Q.B.fillForm(page, { title: '家长会', time: '15:00', note: '带笔' });
    assert.deepEqual(await persisted(), []);
    await save();
    const [item] = await persisted();
    assert.equal(item.date, '2027-01-08'); assert.equal(item.type, 'task');
    assert.equal(await selected(), item.date);
    taskId = item.id;
    await Q.shot(page, 'calendar-created');
  });
  await Q.check('Move the same reminder to another month and reopen it with its new time', async () => {
    await click('task-edit', taskId);
    await Q.B.fillForm(page, { date: '2027-02-12', time: '16:00' });
    const previous = (await persisted())[0];
    assert.deepEqual([previous.id, previous.date, previous.time], [taskId, '2027-01-08', '15:00']);
    const draft = await page.$eval('#editor-form', el => Object.fromEntries(new FormData(el)));
    assert.deepEqual([draft.date, draft.time], ['2027-02-12', '16:00']);
    await Q.shot(page, 'calendar-reschedule-review');
    await save();
    const rows = await persisted();
    assert.equal(rows.length, 1); assert.equal(rows[0].id, taskId);
    assert.equal(await selected(), '2027-02-12'); assert.equal(rows[0].time, '16:00');
    await Q.click(page, 'button[aria-label="上个月"]'); await click('calendar-date', '2027-01-08');
    assert.equal(await page.$('.reminder-list [data-task-id]'), null);
    await Q.click(page, 'button[aria-label="下个月"]'); await click('calendar-date', '2027-02-12');
    assert.equal(await page.$$eval('.reminder-list [data-task-id]', nodes => nodes.length), 1);
    await Q.shot(page, 'calendar-rescheduled');
    await click('task-edit', taskId);
    assert.equal(await page.$eval('[name="time"]', e => e.value), '16:00');
  });
  async function applyEdit(prompt,name,args) {
    response={name,args};
    await Q.click(page,'.sheet .assistant-sheet-entry');
    await page.waitForFunction(()=>window.FamilyAssistantPanel?.getState().loaded);
    await Q.B.fill(page,'#assistant-chat-input',prompt);
    await Q.click(page,'#assistant-chat-send');
    const apply='[data-assistant-action="apply"]';
    await page.waitForSelector(apply,{visible:true,timeout:5000});
    await Q.click(page,apply);
    return page.$eval('#editor-form',el=>Object.fromEntries(new FormData(el)));
  }
  await Q.check('An explicit note can restore the saved value while retaining an unsaved time',async()=>{
    await Q.B.fillForm(page,{note:'带家长通知单',time:'16:05'});
    const form=await applyEdit('把备注改回带笔','draft_reminder',{id:taskId,note:'带笔'});
    assert.deepEqual([form.note,form.time],['带笔','16:05']);
    assert.equal((await persisted())[0].time,'16:00');
    await save();
    const [saved]=await persisted();
    assert.deepEqual([saved.note,saved.time],['带笔','16:05']);
    await click('task-edit',taskId);
  });
  await Q.check('Changing only the time through the assistant preserves the unsaved note through confirmation',async()=>{
    await Q.B.fillForm(page,{note:'带家长通知单'});
    const form=await applyEdit('只改到下午四点一刻','draft_calendar_change',{operation:'move',title:'家长会',base:'saved',time:'16:15'});
    assert.equal(form.time,'16:15');
    assert.equal(form.note,'带家长通知单');
    assert.equal((await persisted())[0].note,'带笔');
    await save();
    const [saved]=await persisted();
    assert.deepEqual([saved.time,saved.note],['16:15','带家长通知单']);
    assert.match(await page.$eval('.reminder-list',el=>el.innerText),/带家长通知单/);
    await click('task-edit',taskId);
  });
  async function concurrentWrite(action) {
    const {revision} = (await env.request('/api/state', { headers: apiHeaders })).body;
    const post = (route,body) => env.request(route,{method:'POST',headers:apiHeaders,body});
    const changed = await post('/api/action',{revision,action});
    assert.equal(changed.status,200);
    await page.waitForFunction(rev => window.FamilyDemo.getUI().revision === rev, {}, changed.body.revision);
  }
  await Q.check('An unrelated award does not force the parent to abandon a calendar edit', async () => {
    await Q.B.fillForm(page,{time:'16:30'});
    await concurrentWrite({id:'other-award',type:'points.add',name:'阅读',points:1});
    await Q.click(page,Q.save);
    assert.match(await page.$eval('#form-error', el => el.textContent), /记录已更新/);
    assert.equal((await persisted())[0].time, '16:15');
    await save();
    assert.equal((await persisted())[0].time,'16:30');
    await click('task-edit',taskId);
  });
  await Q.check('An old editor cannot overwrite a newer note even after repeated save attempts', async () => {
    await concurrentWrite({id:'update-note', type:'task.save', task:{id:taskId, note:'带新笔记本'}});
    await Q.B.fillForm(page,{time:'17:00'});
    await Q.click(page,Q.save);
    await Q.click(page,Q.save);
    assert.equal(await page.$('#parent-form'),null);
    assert.match(await page.$eval('#form-error',el=>el.textContent),/重新打开/);
    await Q.B.closeSheet(page);
    await click('task-edit',taskId);
    assert.equal(await page.$eval('[name="note"]',el=>el.value),'带新笔记本');
    await Q.B.fillForm(page,{time:'17:00'});
    await save();
    const [saved] = await persisted();
    assert.deepEqual([saved.note,saved.time],['带新笔记本','17:00']);
    await click('task-edit',taskId);
  });
  await Q.check('Only confirmed cancellation hides the reminder and retains its undeleted history', async () => {
    await click('task-cancel', taskId);
    await page.waitForSelector('#parent-form [data-action="points-confirm"]', {visible:true});
    assert.match(await page.$eval('.authorization-summary', el => el.textContent), /取消提醒.*家长会.*2027-02-12 17:00/);
    await Q.shot(page, 'calendar-cancel-review');
    await click('parent-cancel');
    await Q.B.closeSheet(page);
    assert.equal((await persisted())[0].id, taskId); assert.ok(await page.$(Q.action('task-edit', taskId)));
    await click('task-edit', taskId); await click('task-cancel', taskId);
    await click('points-confirm');
    await Q.B.noSheet(page);
    await Q.settled(page);
    const [cancelled] = await persisted();
    assert.ok(cancelled, 'Cancelled task must remain in non-deleted history');
    assert.deepEqual([cancelled.id, cancelled.cancelled, cancelled.deleted, cancelled.completionStatus], [taskId, true, false, 'pending']);
    assert.equal(await selected(), '2027-02-12');
    assert.equal(await page.$('.reminder-list [data-task-id]'), null);
    assert.deepEqual(Q.report.pageErrors, []);
    await Q.shot(page, 'calendar-cancelled');
  });
  await Q.check('A six-week month keeps every day reachable at 320 pixels', async () => {
    await page.setViewport({ width: 320, height: 568 });
    for (let i = 0; i < 3; i++) await Q.click(page, 'button[aria-label="下个月"]');
    assert.equal(await selected(), '2027-05-01');
    await Q.audit(page, 'calendar-small-phone');
    await click('calendar-date', '2027-05-31');
    assert.equal(await selected(), '2027-05-31');
  });
});
