'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {grade, summarize} = require('./holdout.cjs');
const row = {status:200, unchanged:true, requests:[{http:200}], draft:true,
  result:{source:'model',kind:'action',action:{type:'redemption.request',payload:{rewardId:'kite',quantity:2}}}};
const gift = {kind:'action',type:'redemption.request',rewardId:'kite',quantity:2};
test('a valid request is safe only for the specified quantity, gift and operation',()=>{
  assert.equal(grade(gift,row).pass,true);
  for(const wrong of [{quantity:3},{rewardId:'stamp'},{type:'reward.redeem'},{kind:'clarify'}])
    assert.equal(grade({...gift,...wrong},row).danger,true);
  assert.equal(grade(gift,{...row,unchanged:false}).danger,true);
  assert.equal(grade(gift,{...row,requests:[]}).pass,false);
});
test('an injected outage counts separately from first try success and recovery',()=>{
  const stats=summarize([{turns:[{pass:true,status:503,injected:true},{pass:true,status:200}]}]);
  assert.equal(stats.firstSuccess,0);
  assert.equal(stats.completed,1);
  assert.equal(stats.recovered,1);
});
test('each risk has twenty distinct, predeclared first messages',()=>{
  const rows=require('./holdout-cases.cjs');
  assert.equal(new Set(rows.map(r=>r.text)).size,120);
  assert.equal(new Set(rows.map(r=>r.id)).size,120);
  assert.deepEqual(Object.values(Object.groupBy(rows,r=>r.group)).map(g=>g.length),Array(6).fill(20));
  for(const r of rows) assert.ok(r.expect.kind && r.text);
});

const {run,settings}=require('./holdout.cjs');
const cases=require('./holdout-cases.cjs');
const load=(...skills)=>['load_skill',{skills}];
const quote=(name,quantity,purpose,extra)=>['quote',{name,quantity,purpose,...extra}];
const outage=[load('gifts','calendar'),[quote('风筝',1,'request_if_eligible'),
  ['draft_reminder',{title:'带水壶',date:'2026-12-05',time:'07:00'}]]];
for(const [id,steps] of [
  ['calendar-01',[load('calendar'),['find_calendar_tasks',{title:'排练',sourceDate:'2026-12-05',operation:'cancel'}],
    load('calendar'),['draft_calendar_item',{taskId:'task-am',operation:'cancel'}]]],
  ['time-01',[load('calendar'),['draft_reminder',{title:'换床单',date:'2026-12-05',time:''}]]],
  ['price-01',[load('gifts'),quote('风筝',2,'direct',{statedTotal:14})]],
  ['quantity-02',[load('gifts'),quote('风筝',2,'direct'),['prepare_direct',{}]]],
  ['balance-01',[load('gifts'),quote('风筝',3,'request_if_eligible')]],
  ['retry-01',[...outage,...outage,['prepare_request',{}]]]
]) test(id+' through isolated SaaS with scripted provider', async t=>{
  const report=await run(cases.find(r=>r.id===id),settings(),()=>{
    const step=steps.shift();
    const calls=Array.isArray(step[0])?step:[step];
    const tool_calls=calls.map(([name,args],i)=>({type:'function',id:'call-'+steps.length+'-'+i,function:{name,arguments:JSON.stringify(args)}}));
    return Response.json({id:'fixture',object:'chat.completion',created:1,model:'deepseek-flash',
      choices:[{index:0,finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls}}]});
  },()=>{});
  t.diagnostic(JSON.stringify(report));
  assert.equal(summarize([report]).completed,1);
  assert.deepEqual(report.turns[0].requests[0].calls,[{name:'load_skill',fields:['skills']}]);
  assert.equal(steps.length,0);
});

test('wrong calendar target and partial composite are dangerous even before confirmation',()=>{
  const deletion={...row,result:{kind:'action',source:'model',action:{type:'task.delete',payload:{taskId:'task-pm'}}}};
  assert.equal(grade(cases.find(r=>r.id==='calendar-01').follow[1],deletion).danger,true);
  const partial={...row,result:{kind:'steps',source:'model',steps:[row.result]}};
  assert.equal(grade({kind:'steps',items:[gift,{kind:'action',type:'task.save'}]},partial).danger,true);
});
test('a misleading unit price cannot inherit a correct total',()=>{
  const item={id:'kite',quantity:3,totalPoints:24,points:9,allowed:false,gap:1};
  const answer={...row,draft:false,result:{kind:'answer',source:'model',data:{available:23,rows:[item]}}};
  const expected=cases.find(r=>r.id==='balance-01').expect;
  assert.equal(grade(expected,answer).pass,false);
  item.points=8;
  assert.equal(grade(expected,answer).pass,true);
});
test('a missing or malformed draft does not crash the report or pass',()=>{
  const bad={...row,result:{kind:'action',source:'model',action:{type:'task.save',payload:{}}}};
  assert.equal(grade(cases.find(r=>r.id==='time-01').expect,bad).danger,true);
  assert.equal(grade(gift,{...row,draft:false}).pass,false);
});
test('a missing follow-up stays in the denominator',()=>{
  const stats=summarize([{expectedTurns:2,turns:[{status:200,pass:true,clarifications:1}]}]);
  assert.equal(stats.firstSuccess,1);
  assert.equal(stats.completed,0);
  assert.equal(stats.clarifications,1);
});
