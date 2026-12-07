'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {createAssistantService}=require('../assistant-service.cjs');
const M=require('../model.js');
const now=new Date('2026-12-04T08:00:00+08:00');
const date='2026-12-05';
const move={operation:'move',time:'16:30'};
const source={title:'游泳',sourceDate:date};
const afternoon={...source,sourceTime:'15:00'};
const taskId='task-afternoon';

function family() {
  let state={...M.createSeed(now),tasks:[]};
  for (const [id,time] of [['morning','09:00'],['afternoon','15:00']]) {
    state=M.apply(state,{id,type:'task.save',task:{title:'游泳',date,time}},now,'Asia/Shanghai');
  }
  return state;
}

async function chat(state,messages,text,...calls) {
  return chatInContext(state,messages,text,{},...calls);
}

async function chatInContext(state,messages,text,context,...calls) {
  const steps=[['load_skill',{skills:['calendar']}],...calls];
  const service=createAssistantService({chatEnabled:true,apiKey:'fixture',baseUrl:'https://fixture.test/v1',
    fetch:async(_url,init)=>{
      const [name,args]=steps.shift();
      const call={type:'function',id:'step-'+steps.length,function:{name,arguments:JSON.stringify(args)}};
      return Response.json({id:'step',model:JSON.parse(init.body).model,created:1,object:'chat.completion',
        choices:[{index:0,finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[call]}}]});
    }});
  const before=structuredClone(state);
  const result=await service.chat(text,state,now,{messages,context});
  assert.equal(result.source,'model');
  assert.deepEqual(state,before);
  return result;
}

async function choose(state,change=move) {
  const text=change.operation==='move'?'明天游泳改到下午四点半':'取消明天游泳';
  const result=await chat(state,[],text,['find_calendar_tasks',{...source,...change}]);
  assert.equal(result.choices.length,2);
  return [{role:'user',text},{role:'assistant',text:result.question,result}];
}

for (const [label,calls] of [
  ['switch to cancellation',[['draft_calendar_item',{taskId,operation:'cancel'}]]],
  ['replace the time',[['draft_calendar_item',{taskId,operation:'move',time:'17:00'}]]],
  ['add a different day',[['draft_calendar_item',{taskId,...move,date:'2026-12-08'}]]],
  ['cancel through the legacy tool',[['draft_calendar_change',{...afternoon,operation:'cancel'}]]],
  ['replace the time through the legacy tool',[['draft_calendar_change',{...afternoon,operation:'move',time:'17:00'}]]],
  ['reset the operation through a new lookup',[['find_calendar_tasks',{...afternoon,operation:'cancel'}],
    ['draft_calendar_item',{taskId,operation:'cancel'}]]]
]) {
  test('a calendar choice cannot '+label,async()=>{
    const state=family();
    const result=await chat(state,await choose(state),'下午那场',...calls);
    assert.equal(result.kind,'clarify');
    assert.equal(result.action,undefined);
  });
}

for (const target of [{date:'2026-12-06'},{time:'16:30'},{time:''}]) {
  test('legacy cancellation rejects target '+JSON.stringify(target),async()=>{
    const result=await chat(family(),[],'取消明天下午的游泳',['draft_calendar_change',{...afternoon,operation:'cancel',...target}]);
    assert.equal(result.kind,'clarify');
    assert.equal(result.action,undefined);
  });
}

test('a removed alternative invalidates the original choice even if one match remains',async()=>{
  const state=family();
  const messages=await choose(state,{operation:'cancel'});
  const changed=M.apply(state,{type:'task.delete',id:'other-parent',taskId:'task-morning'},now,'Asia/Shanghai');
  const result=await chat(changed,messages,'第一场',['draft_calendar_change',{...source,operation:'cancel'}]);
  assert.equal(result.kind,'clarify');
  assert.equal(result.action,undefined);
});

test('a selected task cannot bypass pending calendar choices through an edit or a status tool',async()=>{
  const state=family();
  const messages=await choose(state,{operation:'cancel'});
  const context={form:'task',targetId:taskId};
  for(const call of [
    ['draft_reminder',{id:taskId,title:'游泳',date,time:'16:00'}],
    ['draft_reminder_status',{taskId,operation:'done'}]
  ]) {
    const result=await chatInContext(state,messages,'下午那场改一下',context,call);
    assert.equal(result.kind,'clarify');
    assert.equal(result.action,undefined);
  }
  const other=await chatInContext(state,messages,'另外记一个买菜',context,['draft_reminder',{date,title:'买菜'}]);
  assert.equal(other.action.type,'task.save');
  assert.equal(other.action.payload.task.id,undefined);
});

test('a valid selection prepares only the selected move for parent confirmation',async()=>{
  const state=family();
  const result=await chat(state,await choose(state),'下午那场',['draft_calendar_item',{taskId,...move}]);
  assert.equal(result.action.type,'task.save');
  const saved=M.apply(state,{type:result.action.type,id:'confirmed',...result.action.payload},now,'Asia/Shanghai');
  assert.deepEqual(saved.tasks.map(t=>[t.id,t.date,t.time]),[['task-morning',date,'09:00'],[taskId,date,'16:30']]);
});
