'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../model.js');
const T = require('../assistant-tools.cjs');
const {createCalendar} = require('../assistant-agent-calendar.cjs');
const now = new Date('2026-12-04T08:00:00+08:00');
const date = '2026-12-05';
const cancel = {operation:'cancel',title:'游泳',sourceDate:date};

function family() {
  let state={...M.createSeed(now),tasks:[]};
  for (const [id,time] of [['morning','09:00'],['afternoon','15:00']]) {
    state=M.apply(state,{id,type:'task.save',task:{title:'游泳',date,time,type:'event',note:'带泳帽',remindDays:1}},now,T.ZONE);
  }
  return state;
}
function session(state,options={}) {
  const {tools,context}=createCalendar({state,now,options});
  return {context,find:tools.find_calendar_tasks.execute,draft:tools.draft_calendar_item.execute,enabled:tools.draft_calendar_item.enabled};
}

test('only a structured choice on a later turn can select one of two matching events',()=>{
  const state=family(), before=structuredClone(state);
  const first=session(state,{text:'请选择下午那场'});
  const {result}=first.find(cancel);
  assert.equal(result.kind,'clarify');
  assert.match(result.choices[0].label,/09:00/);
  assert.match(result.choices[1].label,/15:00/);
  const args={taskId:'task-afternoon',operation:'cancel'};
  assert.equal(first.enabled(),false);
  assert.equal(first.draft(args).result.kind,'clarify');
  const next=session(state,{messages:[{role:'assistant',result}],text:'上午那场'});
  assert.deepEqual(next.context.calendarChoices.rows.map(t=>t.id),['task-morning','task-afternoon']);
  assert.equal(next.enabled(),true);
  const card=next.draft(args).result;
  assert.deepEqual(card.action,{type:'task.cancel',payload:{taskId:args.taskId}});
  assert.match(card.summary,/15:00/);
  assert.deepEqual(state,before);
  const saved=M.apply(state,{id:'confirm',type:card.action.type,...card.action.payload},now,T.ZONE);
  assert.deepEqual(saved.tasks,[state.tasks[0],{...state.tasks[1],cancelled:true}]);
});

test('stale choices cannot silently transfer to the remaining or edited task',()=>{
  const state=family();
  const {result}=session(state).find(cancel);
  const legacy=structuredClone(result);
  delete legacy.calendarRows;
  assert.equal(session(state,{messages:[{role:'assistant',result:legacy}]}).enabled(),false);
  for (const change of [{deleted:true},{time:'16:00'},{title:'游泳训练'}]) {
    const changed=structuredClone(state);
    Object.assign(changed.tasks[1],change);
    const next=session(changed,{messages:[{role:'assistant',result}]});
    assert.equal(next.context.calendarChoices.stale,true);
    assert.equal(next.enabled(),false);
    assert.equal(next.draft({taskId:'task-morning',operation:'cancel'}).result.kind,'clarify');
  }
});

test('search limits the next draft to the unique live match and excludes private notes',()=>{
  const state=family(), current=session(state);
  const args={taskId:'task-afternoon',operation:'move',time:'16:30'};
  assert.equal(current.draft(args).result.kind,'clarify');
  const {observation}=current.find({title:'泳',sourceDate:date,sourceTime:'15:00'});
  assert.equal(observation.total,1);
  assert.equal(observation.rows[0].id,args.taskId);
  assert.equal('note' in observation.rows[0],false);
  assert.equal(current.enabled(),true);
  for (const taskId of ['task-morning','foreign']) assert.equal(current.draft({...args,taskId}).result.kind,'clarify');
  const card=current.draft(args).result;
  assert.deepEqual(card.action.payload.task,{id:args.taskId,title:'游泳',date,time:'16:30',type:'event',note:'带泳帽',remindDays:1});
  assert.match(card.summary,/15:00 → 2026-12-05 16:30/);
  assert.equal(current.find({title:'不存在'}).result.kind,'clarify');
  assert.equal(current.enabled(),false);
  assert.equal(current.draft(args).result.kind,'clarify');
});

test('invalid times, impossible dates and conflicting cancel arguments produce no action',()=>{
  const state=family();
  const current=session(state,{context:{form:'task',targetId:'task-morning'}});
  for (const fields of [{time:'25:00'},{date:'2026-02-29'},{date:'2026-12-01'},{},{operation:'cancel',time:''}]) {
    assert.equal(current.draft({taskId:'task-morning',operation:'move',...fields}).result.kind,'clarify');
  }
  for (const args of [{},{title:'   '},{sourceTime:'25:00'},{sourceDate:'2026-02-29'},{...cancel,operation:'move',time:'25:00'}]) {
    assert.equal(current.find(args).result.kind,'clarify');
  }
});

test('the saved task and the last query supply independent, current calendar references',()=>{
  const state=family();
  const query=T.executeTool('read_tasks',{date},state,now);
  const draft=T.executeTool('draft_reminder',{date,title:'家长会',time:'15:00'},state,now);
  const saved=M.apply(state,{id:'meeting',type:'task.save',task:{...draft.action.payload.task,time:'15:30'}},now,T.ZONE);
  const current=session(saved,{messages:[{role:'assistant',result:query}],draft,
    draftStatus:{actions:[{type:'task.save',index:0,status:'committed',savedTaskId:'task-meeting'}]}});
  assert.equal(current.context.lastCalendarQuery.date,date);
  assert.equal(current.context.lastCalendarTask.time,'15:30');
  const card=current.draft({operation:'move',taskId:'task-meeting',time:'16:00'}).result;
  assert.equal(card.action.payload.task.id,'task-meeting');
  assert.match(card.summary,/15:30 → 2026-12-05 16:00/);
});

test('SQLite preserves a calendar selection across service instances without exposing task notes',async t=>{
  const H=require('../saas/testing.cjs');
  const {randomUUID}=require('node:crypto');
  const assistantService={
    status:()=>({mode:'connected',label:'日历测试'}),
    interpret:()=>assert.fail('Unexpected legacy entry'),
    chat:(_text,state,at,options)=>T.executeTool('draft_calendar_change',cancel,state,at,options)
  };
  const f=await H.fixture(t,{assistantService});
  const owner=await H.family(f,await H.register(f,'calendar-agent@example.test'));
  let revision=(await H.setup(f,owner)).body.revision;
  for (const [id,time] of [['morning','09:00'],['afternoon','15:00']]) {
    const action={id,type:'task.save',task:{title:'游泳',date,time,note:'仅家庭可见的备注'}};
    const grant=await H.grant(f,owner,action,revision);
    const saved=await H.request(f.server,'POST','/api/action',{revision,action,grant},owner);
    assert.equal(saved.status,200);
    revision=saved.body.revision;
  }
  const {generation}=(await H.request(f.server,'POST','/api/assistant/chat/read',{},owner)).body;
  const turn=(server,text)=>H.request(server,'POST','/api/assistant/chat/turn',{generation,turnId:randomUUID(),text},owner);
  const first=await turn(f.server,'取消游泳');
  assert.equal(first.status,200);
  const card=first.body.messages.at(-1).result;
  assert.deepEqual(card.calendarRows.map(t=>t.time),['09:00','15:00']);
  assert.ok(card.calendarRows.every(row=>!('note' in row)));
  const second=await f.start({assistantService:{...assistantService,chat:(_text,state,at,options)=>{
    const {tools}=createCalendar({state,now:at,options});
    return tools.draft_calendar_item.execute({taskId:'task-afternoon',operation:'cancel'}).result;
  }}});
  const next=await turn(second,'下午那场');
  assert.equal(next.status,200);
  assert.deepEqual(next.body.draft.result.action,{type:'task.cancel',payload:{taskId:'task-afternoon'}});
  const current=await H.request(second,'GET','/api/state',undefined,owner);
  assert.equal(current.body.state.tasks.filter(M.isActiveTask).length,2);
});
