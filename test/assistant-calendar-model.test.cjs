'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const M=require('../model.js');
const Calendar=require('../assistant-calendar.cjs');
const T=require('../assistant-tools.cjs');
const now=new Date('2026-12-02T10:00:00+08:00');
const date='2026-12-04';
function family() {
  let state={...M.createSeed(now),tasks:[]};
  for (const [id,time] of [['first','09:00'],['second','15:30']]) {
    state=M.apply(state,{id,type:'task.save',task:{title:'郊游',date,time,note:'带水杯',type:'event',remindDays:2}},now,T.ZONE);
  }
  return state;
}
const change=(state,args,options={})=>Calendar.calendarChange(args,state,now,options,T.normalizeAction);
const propose=(state,task,options={})=>Calendar.proposal(task,state,options,T.normalizeAction,now);

test('calendar reads require an explicit valid date and at most 31 inclusive days',()=>{
  const state=family();
  for (const args of [{},{endDate:date},{date:'2026-02-29'},{date,endDate:'2026-12-03'},{date,endDate:'2027-01-04'}]) {
    assert.equal(T.executeTool('read_tasks',args,state,now).kind,'clarify');
  }
  const range=Calendar.calendarRead(state.tasks,{date,endDate:'2027-01-03',limit:1});
  assert.equal(range.calendarDates.length,31);
  assert.equal(range.data.total,2);
  assert.equal(range.data.hasMore,true);
  assert.deepEqual(range.data.rows.map(t=>t.id),['task-first']);
  const prep=Calendar.calendarRead(state.tasks,{date:'2026-12-02',endDate:'2026-12-03'});
  assert.deepEqual(prep.data.preparation.map(t=>t.id),['task-first','task-second']);
  assert.deepEqual(prep.calendarDates,['2026-12-02','2026-12-03']);
});

test('only a structured model choice can resolve an ambiguous calendar change',()=>{
  const state=family(),before=structuredClone(state);
  const args={operation:'move',sourceDate:date,title:'郊游',date:'2026-12-07'};
  const result=change(state,args,{text:'取消所有日程，明天早上'});
  assert.equal(result.kind,'clarify');
  const options={messages:[{role:'assistant',result}],text:result.choices[1].reply};
  assert.equal(change(state,args,options).kind,'clarify');
  const selected={...args,sourceTime:'15:30'};
  const proposal=change(state,selected,{...options,text:'第一个'});
  assert.deepEqual(proposal.action.payload.task,{id:'task-second',type:'event',title:'郊游',date:args.date,time:'15:30',note:'带水杯',remindDays:2});
  assert.match(proposal.summary,/2026-12-04 15:30 → 2026-12-07 15:30/);
  for (const sourceTime of ['11:00','25:00']) assert.equal(change(state,{...args,sourceTime},options).kind,'clarify');
  const removed=M.apply(state,{id:'delete',type:'task.delete',taskId:'task-second'},now,T.ZONE);
  assert.equal(change(removed,selected,options).kind,'clarify');
  assert.deepEqual(state,before);
});

test('calendar proposals keep date, time, duplicate and draft checks without interpreting the parent’s words',()=>{
  const state=family();
  for (const task of [{},{date:'2026-02-29'},{date:'2026-12-01'},{date,time:'24:00'},{date,time:'09:00'}]) {
    assert.equal(propose(state,{title:'郊游',...task}).kind,'clarify');
  }
  const draft=propose(state,{title:'带书',date},{text:'每周五提醒我带书'});
  assert.deepEqual(draft.action.payload.task,{type:'task',title:'带书',date,time:''});
  const options={draft,draftStatus:{actions:[{type:'task.save',status:'pending',index:0}]},text:'改到下午五点'};
  assert.equal(change(state,{operation:'move',time:'17:00'},options).kind,'clarify');
  assert.equal(change(state,{operation:'move',time:'17:00',reference:'last'},options).action.payload.task.time,'17:00');
  assert.equal(change(state,{operation:'cancel',reference:'last'},options).kind,'clarify');
  const saved={draftStatus:{actions:[{type:'task.save',status:'committed',savedTaskId:'task-first'}]}};
  assert.deepEqual(change(state,{operation:'cancel',reference:'last'},saved).action,{type:'task.delete',payload:{taskId:'task-first'}});
});

test('calendar chat uses only the structured date and time on the second turn',async()=>{
  const {createAssistantService}=require('./assistant-fixture.cjs');
  const state=family(), inputs=[];
  const service=createAssistantService({apiKey:'test-key',chatEnabled:true,fetch:async (_url,request)=>{
    const input=JSON.parse(JSON.parse(request.body).messages.at(-1).content);
    inputs.push(input);
    const args=inputs.length===2?{operation:'cancel',title:'郊游',sourceDate:date,sourceTime:'15:30'}:{operation:'cancel',title:'郊游'};
    const call={id:'calendar',type:'function',function:{name:'draft_calendar_change',arguments:JSON.stringify(args)}};
    return new Response(JSON.stringify({choices:[{message:{tool_calls:[call]}}]}));
  }});
  const prompt='帮我取消郊游';
  const result=await service.chat(prompt,state,now);
  assert.equal(result.source,'model');
  assert.equal(result.choices.length,2);
  const messages=[{role:'user',text:prompt},{role:'assistant',text:result.question,result}];
  const reply=await service.chat('下午那场',state,now,{messages});
  assert.equal(reply.source,'model');
  assert.equal(inputs.at(-1).instruction,'下午那场');
  assert.deepEqual(reply.action,{type:'task.delete',payload:{taskId:'task-second'}});
  assert.equal(state.tasks[1].deleted,false);
});

test('calendar cards distinguish explicitly supplied fields from the review snapshot',()=>{
  const state=family(),id='task-first',context={form:'task',targetId:id};
  const move=change(state,{operation:'move',title:'郊游',sourceTime:'09:00',time:'11:00'},{context});
  assert.equal(move.action.payload.task.note,'带水杯');
  assert.deepEqual(move.calendarEditFields,['time']);
  const edit=(patch,extra={})=>T.executeTool('draft_reminder',{id,...patch},state,now,{context,...extra});
  assert.deepEqual(edit({note:'带水杯'}).calendarEditFields,['note']);
  assert.deepEqual(edit({note:''}).calendarEditFields,['note']);
  const stale=edit({note:'带水杯'},{draft:move,draftStatus:{stale:true}});
  assert.equal(stale.action.payload.task.time,'09:00');
  assert.deepEqual(stale.calendarEditFields,['note']);
});

test('a time edit on the current form does not send a replacement for unsaved note fields',()=>{
  const state=family(),id='task-first';
  const context={form:'task',targetId:id};
  const edit=T.executeTool('draft_reminder',{id,time:'11:00'},state,now,{context});
  const editor={...state.tasks.find(row=>row.id===id),note:'另外带帽子'};
  const applied={...editor,...edit.action.payload.task};
  assert.equal(applied.note,'另外带帽子');
  assert.equal(applied.time,'11:00');
  assert.match(edit.summary,/郊游.*09:00.*11:00/);
});

test('follow-up edits compose the pending fields of the same task across tool paths',()=>{
  const state=family(),id='task-first',context={form:'task',targetId:id};
  const next=(card,status='pending')=>({context,draft:{kind:'steps',steps:[{kind:'answer'},card]},
    draftStatus:{actions:[{index:1,type:'task.save',status,savedTaskId:id}]}});
  const move=(args,options)=>change(state,{operation:'move',reference:'last',...args},options);
  const first=change(state,{operation:'move',title:'郊游',sourceTime:'09:00',date:'2026-12-05'},{context});
  const second=move({time:'17:00'},next(first));
  assert.deepEqual(second.calendarEditFields,['date','time']);
  assert.deepEqual([second.action.payload.task.date,second.action.payload.task.time],['2026-12-05','17:00']);
  assert.match(second.summary,/2026-12-05 17:00/);
  const third=T.executeTool('draft_reminder',{id,base:'pending',note:'带水杯'},state,now,next(second));
  const last=move({date},next(third));
  assert.deepEqual(last.calendarEditFields,['date','time','note']);
  assert.deepEqual([last.action.payload.task.date,last.action.payload.task.time,last.action.payload.task.note],[date,'17:00','带水杯']);
  const legacy={...first};delete legacy.calendarEditFields;
  assert.deepEqual(move({time:'17:00'},next(legacy)).calendarEditFields,['date','time']);
  const fresh=move({time:'18:00'},next(first,'committed'));
  assert.deepEqual(fresh.calendarEditFields,['time']);
  assert.equal(fresh.action.payload.task.date,date);
  assert.equal(move({time:'18:00'},{...next(first),draftStatus:{...next(first).draftStatus,stale:true}}).kind,'clarify');
  const other=move({time:'18:00'},{...next(first),context:{form:'task',targetId:'task-second'}});
  assert.equal(other.action.payload.task.id,id);
  assert.equal(other.action.payload.task.date,'2026-12-05');
  assert.deepEqual(other.calendarEditFields,['date','time']);
});

test('stale reminder edits compare persisted fields even for a legacy untrimmed draft',()=>{
  const state=family(),id='task-first';
  const context={form:'task',targetId:id};
  const prior={id,title:' 放风筝 ',note:'　带线轴 ',date,time:'08:00'};
  const draft={kind:'action',action:{type:'task.save',payload:{task:prior}}};
  const edit=(patch,stale=true)=>T.executeTool('draft_reminder',{id,...patch},state,now,{context,draft,draftStatus:{stale}});
  for (const patch of [{note:'带线轴'},{title:'放风筝　'},{...prior,time:'11:00',note:'带线轴！'}]) {
    assert.equal(edit(patch).kind,'clarify',JSON.stringify(patch));
  }
  const move=edit({date:'2026-12-05',time:'11:00'}).action.payload.task;
  assert.deepEqual([move.title,move.note,move.date,move.time],['郊游','带水杯','2026-12-05','11:00']);
  const fresh=edit({title:'放风筝',note:'带线轴',time:'11:00'},false).action.payload.task;
  assert.deepEqual([fresh.title,fresh.note,fresh.time],['放风筝','带线轴','11:00']);
});
