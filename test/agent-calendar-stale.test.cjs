'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const H=require('../saas/testing.cjs');
const {createAssistantService}=require('./assistant-fixture.cjs');

test('a stale calendar draft cannot overwrite a second parent’s schedule or note',async t=>{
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
  async function ask(text,args,name='draft_calendar_change') {
    call=[name,args];
    const response=await H.request(f.server,'POST','/api/assistant/chat/turn',
      {generation,text,turnId:randomUUID(),context:{form:'assistant',view:'points'}},owner);
    assert.equal(response.status,200,response.body.code);
    assert.equal(response.body.messages.at(-1).result.source,'model');
    return response.body;
  }
  const original={title:'游泳',date:'2026-11-17',time:'09:00',note:'带泳镜'};
  await save(original);
  const first=await ask('游泳改到十点',{operation:'move',title:'游泳',time:'10:00'});
  const {id}=first.draft.result.action.payload.task;
  const move={operation:'move',reference:'last',date:'2026-11-18'};
  const pending=await ask('再改到后天',move);
  assert.equal(pending.draft.result.action.payload.task.time,'10:00');
  await save({...original,id,time:'15:00',note:'带新泳衣'});
  const before=await ledger();
  assert.equal((await read()).draft.stale,true);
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
