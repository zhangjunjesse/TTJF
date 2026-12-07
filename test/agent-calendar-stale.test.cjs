'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const H=require('../saas/testing.cjs');
const {createAssistantService}=require('./assistant-fixture.cjs');

async function concurrentCalendar(t,draftDate='2026-11-18') {
  let call;
  const assistantService=createAssistantService({chatEnabled:true,apiKey:'fixture',fetch:async()=>{
    const [name,args]=call;
    return Response.json({choices:[{message:{tool_calls:[{id:'change',type:'function',function:{name,arguments:JSON.stringify(args)}}]}}]});
  }});
  const f=await H.fixture(t,{assistantService});
  const owner=await H.family(f,await H.register(f,'owner-calendar@example.test'));
  await H.setup(f,owner,'math');
  const parent=await H.invite(f,owner,await H.register(f,'parent-calendar@example.test'));
  const ledger=async()=>(await H.request(f.server,'GET','/api/state',undefined,owner)).body;
  async function save(task) {
    const action={id:randomUUID(),type:'task.save',task};
    const {revision}=await ledger();
    const grant=await H.grant(f,parent,action,revision);
    const result=await H.request(f.server,'POST','/api/action',{action,revision,grant},parent);
    assert.equal(result.status,200,result.body.code);
  }
  const read=async()=>(await H.request(f.server,'POST','/api/assistant/chat/read',{},owner)).body;
  const {generation}=await read();
  async function ask(text,args,name='draft_calendar_change',context={form:'assistant',view:'points'}) {
    call=[name,args];
    const response=await H.request(f.server,'POST','/api/assistant/chat/turn',
      {generation,text,turnId:randomUUID(),context},owner);
    assert.equal(response.status,200,response.body.code);
    assert.equal(response.body.messages.at(-1).result.source,'model');
    return response.body;
  }
  const original={title:'游泳',date:'2026-11-17',time:'09:00',note:'带泳镜'};
  await save(original);
  const first=await ask('游泳改到十点',{operation:'move',title:'游泳',time:'10:00'});
  const {id}=first.draft.result.action.payload.task;
  const move={operation:'move',reference:'last',date:draftDate};
  const pending=await ask('再改到'+draftDate,move);
  assert.equal(pending.draft.result.action.payload.task.time,'10:00');
  await save({...original,id,time:'15:00',note:'带新泳衣'});
  const before=await ledger();
  assert.equal((await read()).draft.stale,true);
  return {f,owner,original,id,move,pending,ask,ledger,before};
}

test('a stale calendar draft cannot overwrite a second parent’s schedule or note',async t=>{
  const {original,id,move,pending,ask,ledger,before}=await concurrentCalendar(t);
  for(const [text,args,name] of [
    ['再改到周四',{...move,date:'2026-11-19'}],
    ['刚才的游泳改到周四',{...move,title:'游泳',date:'2026-11-19'}],
    ['取消刚才那条',{operation:'cancel',reference:'last'}],
    ['改到上午十一点',{...original,id,time:'11:00'},'draft_reminder']
  ]) {
    const reply=await ask(text,args,name);
    assert.equal(reply.messages.at(-1).result.kind,'clarify',text);
    assert.equal(reply.draft.turnId,pending.draft.turnId);
    assert.equal(reply.draft.stale,true);
    assert.deepEqual(await ledger(),before);
  }
  const fresh=await ask('明天游泳改到周四',{operation:'move',title:'游泳',sourceDate:original.date,date:'2026-11-19'});
  const task=fresh.draft.result.action.payload.task;
  assert.deepEqual([task.id,task.time,task.note],[id,'15:00','带新泳衣']);
  assert.deepEqual(await ledger(),before);
});

test('an open task form cannot promote stale fields into a newly confirmed reminder',async t=>{
  const {f,owner,id,pending,ask,ledger,before}=await concurrentCalendar(t);
  const context={view:'reminders',form:'task',targetId:id};
  for (const patch of [
    {date:'2026-11-18'},
    {time:'11:00',note:'带泳镜'},
    {time:'11:00',note:'带泳镜 '},
    {time:'11:00',note:'带泳镜。'},
    {note:'　带泳镜\t'}
  ]) {
    const conflict=await ask('把这条游泳改到上午十一点',{id,...patch},'draft_reminder',context);
    assert.equal(conflict.messages.at(-1).result.kind,'clarify',JSON.stringify(patch));
    assert.equal(conflict.draft.turnId,pending.draft.turnId);
    assert.equal(conflict.draft.stale,true);
    assert.deepEqual(await ledger(),before);
  }
  const {draft}=await ask('只改时间到十一点',{id,time:'11:00'},'draft_reminder',context);
  assert.deepEqual(await ledger(),before);
  const task=draft.result.action.payload.task;
  const action={id:draft.actions[0].actionId,type:'task.save',task};
  const body={action,revision:draft.sourceRevision,assistantDraft:{generation:draft.generation,turnId:draft.turnId}};
  const challenge=await H.request(f.server,'POST','/api/parent/challenge',body,owner);
  assert.equal(challenge.status,200,challenge.body.code);
  const [a,b]=challenge.body.question.match(/\d+/g);
  const checked=await H.request(f.server,'POST','/api/parent/verify',
    {challengeId:challenge.body.challengeId,answer:String(+a + +b)},owner);
  assert.equal(checked.status,200,checked.body.code);
  const saved=await H.request(f.server,'POST','/api/action',{...body,grant:checked.body.grant},owner);
  assert.equal(saved.status,200,saved.body.code);
  const actual=(await ledger()).state.tasks.find(row=>row.id===id);
  assert.deepEqual([actual.note,actual.date,actual.time],['带新泳衣','2026-11-17','11:00']);
});

test('after Shanghai midnight a past draft still blocks old values but allows a new note on today’s task',async t=>{
  const {f,id,pending,ask,ledger}=await concurrentCalendar(t,'2026-11-16');
  assert.equal(pending.draft.result.action.payload.task.date,'2026-11-16');
  f.clock.value=Date.parse('2026-11-16T16:01:00Z');
  const before=await ledger();
  const context={view:'reminders',form:'task',targetId:id};
  for (const patch of [{note:'　带泳镜 '},{time:'10:00'},{date:'2026-11-16'}]) {
    const reply=await ask('改一下游泳安排',{id,...patch},'draft_reminder',context);
    assert.equal(reply.messages.at(-1).result.kind,'clarify');
    assert.equal(reply.draft.turnId,pending.draft.turnId);
    assert.equal(reply.draft.stale,true);
    assert.deepEqual(await ledger(),before);
  }
  const reply=await ask('今天游泳备注换成带浴巾',{id,note:'带浴巾'},'draft_reminder',context);
  assert.equal(reply.messages.at(-1).result.kind,'action');
  const task=reply.draft.result.action.payload.task;
  assert.deepEqual([task.id,task.note,task.date,task.time],[id,'带浴巾','2026-11-17','15:00']);
  assert.deepEqual(await ledger(),before);
});

test('a fresh edit from the selected task can supply a new note after another parent’s change',async t=>{
  const {id,ask,ledger,before}=await concurrentCalendar(t);
  const context={view:'reminders',form:'task',targetId:id};
  const {draft}=await ask('备注换成带浴巾',{id,note:'带浴巾'},'draft_reminder',context);
  assert.deepEqual(await ledger(),before);
  const task=draft.result.action.payload.task;
  assert.deepEqual([task.id,task.note,task.time],[id,'带浴巾','15:00']);
});
