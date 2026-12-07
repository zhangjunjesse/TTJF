'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const T=require('../assistant-tools.cjs');
const {createCalendar}=require('../assistant-agent-calendar.cjs');
const M=require('../model.js');

const now=new Date('2026-12-05T10:00:00+08:00');
const date='2026-12-10', moved='2026-12-11', swim='task-swim', meeting='task-meeting';
function family(){
  let state={...M.createSeed(now),tasks:[]};
  for (const [id,title] of [['swim','游泳课'],['meeting','家长会']]) {
    state=M.apply(state,{id,type:'task.save',task:{title,date,time:'16:00',note:'原备注'}},now,T.ZONE);
  }
  return state;
}
const call=(tool,args,state,opts)=>T.executeTool(tool,args,state,now,opts);
const change=(args,state,opts)=>call('draft_calendar_change',{operation:'move',...args},state,opts);
function pending(state,targetId=meeting) {
  const draft=change({title:'游泳课',date:moved},state,{});
  return {context:{form:'task',targetId},draft,draftStatus:{actions:[{index:0,type:'task.save',status:'pending'}]}};
}
const calendar=(state,options)=>createCalendar({state,now,options});
function assertEdit(card,id,base,fields,values) {
  assert.equal(card.kind,'action',card.question);
  assert.equal(card.action.type,'task.save');
  const task=card.action.payload.task;
  assert.equal(task.id,id);
  for(const [key,value] of Object.entries(values)) assert.equal(task[key],value,key);
  assert.deepEqual(card.calendarEditFields,fields);
  assert.equal(card.calendarEditBase,base);
  assert.ok(!Object.hasOwn(task,'base'));
  assert.match(card.summary,base==='saved'?/已保存/:/上份草稿/);
  assert.doesNotMatch(card.summary,/原备注/);
  if(fields.includes('note')) assert.ok(card.summary.includes(values.note));
}

test('last uses the prior card even with another editor open, including historical calls',()=>{
  const state=family(),options=pending(state);
  for(const args of [{},{base:'pending'}]) {
    const card=change({reference:'last',time:'17:00',...args},state,options);
    assertEdit(card,swim,'pending',['date','time'],{date:moved,time:'17:00'});
  }
  assert.equal(change({reference:'last',time:'17:00'},state,{context:options.context}).kind,'clarify');
  assert.equal(change({reference:'last',title:'家长会',time:'17:00'},state,options).kind,'clarify');
});

for(const route of ['reminder','title','direct','lookup']){
  test(route+' honors saved or pending and asks when both exist without a choice',()=>{
    const state=family(),options=pending(state,swim);
    function prepare(base) {
      const basis=base?{base}:{};
      if (route==='reminder') return call('draft_reminder',{id:swim,note:'带浴巾',...basis},state,options);
      if (route==='title') return change({title:'游泳课',time:'17:00',...basis},state,options);
      const tools=calendar(state,options).tools;
      if(route==='lookup') assert.equal(tools.find_calendar_tasks.execute({title:'游泳课',operation:'move',time:'17:00',...basis}).observation.total,1);
      return tools.draft_calendar_item.execute({taskId:swim,operation:'move',time:'17:00',...basis}).result;
    }
    assert.equal(prepare().kind,'clarify');
    const key=route==='reminder'?'note':'time',value=route==='reminder'?'带浴巾':'17:00';
    for(const base of ['saved','pending']) {
      const card=prepare(base);
      assertEdit(card,swim,base,base==='pending'?['date',key]:[key],{[key]:value});
      assert.equal(({...state.tasks[0],...card.action.payload.task}).date,base==='pending'?moved:date);
    }
  });
}

test('pending from another task, stale history and a receipt cannot supply an edit base',()=>{
  const state=family(),opts=pending(state);
  for(const options of [opts,{...opts,context:{form:'task',targetId:swim},draftStatus:{...opts.draftStatus,stale:true}},
      {...opts,context:{form:'task',targetId:swim},draftStatus:{actions:[{index:0,type:'task.save',status:'committed',savedTaskId:swim}]}}]){
    const id=options.context.targetId;
    for(const base of ['pending','saved']) {
      const card=call('draft_reminder',{id,base,note:'带水'},state,options);
      if(base==='pending') assert.equal(card.kind,'clarify');
      else assertEdit(card,id,'saved',['note'],{note:'带水'});
    }
  }
});

test('calendar skill distinguishes sparse pending edits from the current task, selected editor and receipts',()=>{
  const state=family(), options=pending(state);
  options.draft=call('draft_reminder',{id:swim,title:'游泳练习'},state,{context:{form:'task',targetId:swim}});
  const {context}=calendar(state,options);
  assert.deepEqual([context.pendingCalendarTask.id,context.pendingCalendarTask.title,context.pendingCalendarTask.time],[swim,'游泳练习','16:00']);
  assert.deepEqual([context.savedCalendarTask.title,context.selectedCalendarTask.id],['游泳课',meeting]);
  assert.deepEqual(context.lastCalendarTask,context.pendingCalendarTask);
  assert.equal('note' in context.pendingCalendarTask,false);
  const receipt=calendar(state,{...options,draftStatus:{actions:[{type:'task.save',index:0,status:'committed',savedTaskId:swim}]}}).context;
  assert.equal(receipt.pendingCalendarTask,undefined);
  assert.equal(receipt.lastCalendarTask.title,'游泳课');
});

test('clearing a note is visible in the card before opening the form',()=>{
  const state=family(), options=pending(state,swim);
  const card=call('draft_reminder',{id:swim,base:'saved',note:''},state,options);
  assertEdit(card,swim,'saved',['note'],{note:''});
  assert.match(card.summary,/清空备注/);
});

test('a card distinguishes an explicit saved schedule from an actual reschedule',()=>{
  const state=family(), options=pending(state,swim);
  const card=call('draft_reminder',{id:swim,base:'saved',date,time:'16:00',note:'带毛巾'},state,options);
  assert.deepEqual(card.calendarEditFields,['date','time','note']);
  assert.match(card.summary,/带毛巾/);
  assert.doesNotMatch(card.summary,/调整日期|调整时间/);
});

test('a located task cannot switch the selected edit base during confirmation',()=>{
  const state=family(),options=pending(state);
  const {tools}=calendar(state,options);
  const request={operation:'move',time:'18:00',base:'saved'};
  assert.equal(tools.find_calendar_tasks.execute({title:'游泳课',...request}).observation.total,1);
  for(const base of ['pending',undefined]) {
    const args={taskId:swim,operation:'move',time:'18:00',...(base?{base}:{})};
    assert.equal(tools.draft_calendar_item.execute(args).result.kind,'clarify');
  }
  assertEdit(tools.draft_calendar_item.execute({taskId:swim,...request}).result,swim,'saved',['time'],{date,time:'18:00'});
});

test('a pending edit base cannot turn into deletion of a saved task',()=>{
  const state=family(), fresh=pending(state,swim);
  const committed={...fresh,draftStatus:{actions:[{index:0,type:'task.save',status:'committed',savedTaskId:swim}]}};
  for(const options of [fresh,pending(state,meeting),committed,
      {...fresh,draftStatus:{...fresh.draftStatus,stale:true}},{context:fresh.context}]) {
    const id=options.context.targetId;
    const args={operation:'cancel',base:'pending'};
    const direct=calendar(state,options).tools.draft_calendar_item.execute({taskId:id,...args}).result;
    const legacy=call('draft_calendar_change',{title:state.tasks.find(task=>task.id===id).title,...args},state,options);
    assert.equal(direct.kind,'clarify');
    assert.equal(legacy.kind,'clarify');
  }
  for(const options of [fresh,committed]) {
    assert.deepEqual(call('draft_calendar_change',{reference:'last',operation:'cancel',base:'saved'},state,options).action,
      {type:'task.delete',payload:{taskId:swim}});
  }
});

test('another lookup cannot release an earlier choice of operation or basis',()=>{
  const state=family(), first=pending(state);
  state.tasks[1].title='游泳课';
  state.tasks[1].time='18:00';
  const {result}=calendar(state,first).tools.find_calendar_tasks.execute({title:'游泳课',operation:'move',time:'19:00',base:'saved'});
  assert.equal(result.choices.length,2);
  for(const alternative of [{operation:'cancel'},{operation:'move',time:'19:00',base:'pending'}]) {
    const tools=calendar(state,{...first,messages:[{role:'assistant',result}]}).tools;
    // Narrow the original list without repeating a proposed change.
    const found=tools.find_calendar_tasks.execute({title:'游泳课',sourceTime:'16:00'});
    assert.equal(found.observation.total,1);
    const card=tools.draft_calendar_item.execute({taskId:swim,...alternative}).result;
    assert.equal(card.kind,'clarify');
  }
});

test('explicitly returning to the saved schedule supersedes a different pending schedule in chat',()=>{
  const state=family(), options=pending(state);
  delete options.context;
  const result=calendar(state,options).tools.draft_calendar_item.execute({taskId:swim,operation:'move',base:'saved',date}).result;
  assertEdit(result,swim,'saved',['date'],{date,time:'16:00'});
});

test('a version alone never drafts a new reminder or an empty edit',()=>{
  const state=family(), options=pending(state);
  for(const args of [{base:'saved',id:swim},{base:'pending',id:swim},{base:'pending',title:'跑步',date}]) {
    assert.equal(call('draft_reminder',args,state,options).kind,'clarify');
  }
});

test('stale edits cannot restore an old advance reminder through a change of task type',()=>{
  const state=family(), current=state.tasks[0];
  current.type='event';
  current.remindDays=2;
  const options={context:{form:'task',targetId:swim},draftStatus:{stale:true},
    draft:{kind:'action',action:{type:'task.save',payload:{task:{id:swim,type:'event',remindDays:0}}}}};
  const card=call('draft_reminder',{id:swim,base:'saved',type:'task'},state,options);
  assert.equal(card.kind,'clarify');
  assert.equal(state.tasks[0].remindDays,2);
});
