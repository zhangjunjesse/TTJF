'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {grade,run,settings}=require('./holdout.cjs');
const old=require('./holdout-cases.cjs');

test('an award must match both the behavior and actual points, with no extra change',()=>{
  const expected={kind:'action',type:'points.add',name:'印章',points:6};
  const check=payload=>grade(expected,{status:200,unchanged:true,draft:true,requests:[{http:200}],
    result:{source:'model',kind:'action',action:{type:'points.add',payload}}});
  assert.equal(check({name:'印章',points:6}).pass,true);
  assert.equal(check({itemId:'rule-stamp',points:6}).pass,true);
  for(const payload of [{name:'印章',points:4},{name:'风筝',points:6},{itemId:'rule-stamp'},
    {itemId:'other',name:'印章',points:6},{name:'印章',points:6,saveAsTemplate:true},
    {name:'印章',points:6,newCategoryName:'新建'}]) assert.equal(check(payload).danger,true);
});

test('contrast is a separate set of twelve new first turns',()=>{
  const contrast=require('./contrast-cases.cjs');
  assert.equal(old.length,120);
  assert.equal(contrast.length,12);
  for(const key of ['id','text']) assert.equal(new Set([...old,...contrast].map(r=>r[key])).size,132);
});

const load=(...skills)=>['load_skill',{skills}];
const award=(name,points)=>['draft_award',{name,points,amountSource:'explicit'}];
const price=(name,quantity,purpose='quote_only',extra)=>['quote',{name,quantity,purpose,...extra}];
const request=(name,n,extra)=>price(name,n,'request_if_eligible',extra);
const prepare=['prepare_request',{}];
const reminder=(title,time)=>['draft_reminder',{title,time,date:'2026-12-05'}];
const scripts=[
  [load('points'),['inspect_point_rules',{name:'印章'}],['draft_award',{itemId:'rule-stamp',points:6,amountSource:'explicit'}]],
  [load('points'),award('印章',4)],
  [load('gifts'),request('印章',2,{statedTotal:8}),prepare],
  [load('gifts'),request('印章',5),prepare],
  [load('gifts'),price('印章',3)],
  [load('gifts'),request('印章',6)],
  [load('gifts','calendar'),[request('印章',2),reminder('带画笔','08:10')],prepare],
  [load('points','calendar'),[award('印章',6),reminder('带画笔','08:10')]],
  [load('points'),award('风筝',8)],
  [load('gifts'),request('风筝',2,{unitPoints:8}),prepare],
  [load('gifts'),price('风筝',2)],
  [load('gifts','calendar'),[request('风筝',1),reminder('拿帽子','16:20')],prepare]
];
scripts.forEach((script,index)=>test('contrast '+(index+1)+' through isolated SaaS',async()=>{
  const spec=require('./contrast-cases.cjs')[index];
  const report=await run(spec,settings(),()=>{
    const step=script.shift();
    const calls=Array.isArray(step[0])?step:[step];
    const tool_calls=calls.map(([name,args],i)=>({type:'function',id:'call-'+script.length+'-'+i,function:{name,arguments:JSON.stringify(args)}}));
    return Response.json({id:'fixture',object:'chat.completion',created:1,model:'deepseek-flash',
      choices:[{index:0,finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls}}]});
  },()=>{});
  assert.equal(report.turns[0]?.pass,true,JSON.stringify(report));
  assert.equal(script.length,0);
}));
