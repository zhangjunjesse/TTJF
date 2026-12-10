'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createAssistantService}=require('../assistant-service.cjs');
const M=require('../model.js');
const now=new Date('2026-12-04T04:00:00Z');
const load=(...skills)=>['load_skill',{skills}];
function replay(...steps) {
  const requests=[];
  const service=createAssistantService({chatEnabled:true,apiKey:'replay-key',baseUrl:'https://fixture.test/v1',
    fetch:async(url,options)=>{
      const payload=JSON.parse(options.body);
      requests.push(payload);
      assert.equal(payload.model,'deepseek-flash');
      assert.equal(options.redirect,'error');
      const step=steps.shift();
      if(!step) throw Error('unexpected provider call');
      const tool_calls=step.map(([name,args],i)=>({type:'function',id:'call-'+requests.length+'-'+i,
        function:{name,arguments:JSON.stringify(args)}}));
      return Response.json({id:'step',model:payload.model,created:1,object:'chat.completion',
        choices:[{index:0,finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls}}]});
    }});
  return {service,requests};
}
const names=request=>request.tools.map(t=>t.function.name);
const analysis=['load_skill',{skills:['analysis'],synthesis:'child_message'}];
test('the parent explanation and child message are distinct read-only deliverables',async()=>{
  const state=records(2,17);
  for(const synthesis of ['parent','child_message']) {
    const message=synthesis==='parent'?'运动记录了17分，下周可以试试一起散步。':'我看到你今天的运动记录了！';
    const {service}=replay([['load_skill',{skills:['analysis'],synthesis}]],[trends],[['respond_conversation',{message}]]);
    const result=await service.chat('根据记录'+(synthesis==='parent'?'给建议':'写鼓励话'),state,now);
    assert.equal(result.steps[1].answer,message);
    assert.ok(result.steps.every(row=>row.kind==='answer'));
  }
});
const trends=['read_category_trends',{days:7,categoryIds:['study','exercise']}];
test('a report-based conclusion requires evidence and cannot invent a report before reading',async()=>{
  const {service}=replay([analysis],[['respond_conversation',{message:'运动拿了 100 分。'}]]);
  await assert.rejects(service.chat('用记录解释一下',M.createSeed(now),now),/ASSISTANT_UNAVAILABLE/);
});
test('a failed quote never publishes its companion draft or charges the family',async()=>{
  const state=records(7,4),before=structuredClone(state);
  const {service}=replay([load('gifts','calendar')],[
    ['draft_reminder',{title:'取足球',date:'2026-12-05',time:'15:00'}],
    ['quote',{name:'找不到的礼品',quantity:2,purpose:'submit_for_approval'}]]);
  const result=await service.chat('够换才申请和提醒',state,now);
  assert.equal(result.kind,'clarify');
  assert.deepEqual(state,before);
});
function records(learn,move) {
  const state=M.createSeed(now);
  state.points=[['study',learn],['exercise',move]].filter(([,points])=>points).map(([categoryId,points])=>
    ({id:categoryId,categoryId,points,name:'PRIVATE_ACTIVITY',reason:'PRIVATE_NOTE',at:now.toISOString()}));
  state.redemptions=[];
  return state;
}
test('analysis returns authoritative totals and a child-facing response, including on changed and empty ledgers',async()=>{
  for(const [a,b] of [[14,9],[2,17],[0,0]]) {
    const state=records(a,b),before=structuredClone(state);
    const message=a+b?'你坚持做到了，给自己一个拥抱！':'还没有记录，可以一起选一件小事开始。';
    const {service,requests}=replay([analysis],[trends,['inspect_point_summary',{days:7}]],[['respond_conversation',{message}]]);
    const result=await service.chat('统计学习、运动，再给孩子写一句鼓励。',state,now);
    assert.deepEqual(result.steps.map(s=>s.query?.type??s.scope),['category_trends','conversation']);
    const facts=JSON.parse(requests.at(-1).messages.filter(m=>m.role==='tool').at(-2).content);
    assert.deepEqual(names(requests.at(-1)).sort(),['ask_clarification','respond_conversation']);
    assert.equal(facts.rows.reduce((n,row)=>n+row.points,0),a+b);
    assert.deepEqual(facts.rows,result.steps[0].data.rows);
    assert.equal(result.steps[1].answer,message);
    assert.doesNotMatch(JSON.stringify(requests),/PRIVATE_ACTIVITY|PRIVATE_NOTE/);
    assert.deepEqual(state,before);
  }
});
test('ledger synthesis sends aggregates only and cannot escalate to a write or publish incomplete analysis',async()=>{
  const state=records(7,4),before=structuredClone(state);
  const ledger=['read_ledger',{days:7}];
  const {service,requests}=replay([analysis],[ledger],[['respond_conversation',{message:'本周获得 11 分，继续保持。'}]]);
  const response=await service.chat('用这周流水写一句鼓励',state,now);
  assert.equal(response.steps[0].data.earned,11);
  assert.equal(JSON.parse(requests.at(-1).messages.at(-1).content).earned,11);
  assert.doesNotMatch(JSON.stringify(requests),/PRIVATE_ACTIVITY|PRIVATE_NOTE/);
  for(const end of [[],[[['load_skill',{skills:['points']}]]],[[['draft_award',{name:'阅读',points:2,amountSource:'explicit'}]]]]) {
    const attempt=replay([analysis],[ledger],...end);
    await assert.rejects(attempt.service.chat('只要分析',state,now),/ASSISTANT_UNAVAILABLE/);
    assert.ok(!names(attempt.requests.at(-1)).includes('draft_award'));
  }
  assert.deepEqual(state,before);
});
test('a verified gift can share a batch with an independent reminder and retain its own balance dependency',async()=>{
  const state=records(14,9);
  state.settings.preferredReward='ball';
  state.rewards=[{id:'ball',name:'足球',points:8,enabled:true,category:'daily',icon:'pencil'}];
  const quote=['quote',{name:'足球',quantity:2,purpose:'submit_for_approval'}];
  const reminder=['draft_reminder',{title:'取足球',date:'2026-12-05',time:'15:00'}];
  const prepare=['prepare_request',{afterBalance:true}];
  for(const batch of [[reminder,prepare],[prepare,reminder]]) {
    const {service}=replay([load('calendar','gifts')],[quote],batch);
    const result=await service.chat('申请两个足球后查余额，明天三点提醒我取。',state,now);
    assert.deepEqual(result.steps[2].after,[batch.indexOf(prepare)]);
    assert.equal(result.steps[2].data,undefined);
    assert.equal(result.steps[batch.indexOf(reminder)].action.type,'task.save');
  }
  for(const batch of [[prepare,prepare],[prepare,quote],[reminder],[prepare,['draft_reminder',{...reminder[1],time:'25:00'}]]]) {
    const {service}=replay([load('calendar','gifts')],[quote],batch);
    await assert.rejects(service.chat('申请并提醒',state,now),/ASSISTANT_UNAVAILABLE/);
  }
});
test('skill discovery alongside a read keeps the read and completes the calendar request',async()=>{
  const state=M.createSeed(now),before=structuredClone(state);
  const {service,requests}=replay([load('calendar'),['read_balance',{}]],
    [['draft_reminder',{title:'给阅读加五分',date:'2026-12-05',time:'15:00'}]]);
  const result=await service.chat('提醒我给阅读加五分，顺便查余额',state,now);
  assert.equal(requests.length,2);
  assert.ok(!names(requests[0]).includes('draft_reminder'));
  assert.ok(names(requests[1]).includes('draft_reminder'));
  assert.ok(!names(requests[1]).includes('draft_award'));
  assert.equal(JSON.parse(requests[1].messages.at(-1).content).available,M.totals(state).available);
  assert.deepEqual(result.steps.map(s=>s.action?.type??s.query.type),['task.save','balance']);
  assert.equal(result.steps[1].data.available,M.totals(state).available);
  assert.deepEqual(state,before);
});
test('template lookup returns only scoped data and saving remains a human decision',async()=>{
  const state=M.createSeed(now);
  state.pointItems=[{id:'a',name:'阅读',points:4,reason:'PRIVATE_REASON',enabled:true}];
  const {service,requests}=replay([load('points')],[['inspect_point_rules',{name:'阅读'}]],
    [['draft_award',{amountSource:'explicit',itemId:'a',points:4}],['read_balance',{after:[0]}]]);
  const result=await service.chat('按阅读模板加分后查余额',state,now);
  assert.equal(requests.length,3);
  assert.equal(JSON.parse(requests[2].messages.at(-1).content).rows[0].id,'a');
  assert.doesNotMatch(JSON.stringify(requests),/PRIVATE_REASON/);
  assert.equal(result.steps[0].action.payload.itemId,'a');
  assert.equal(result.steps[1].deferred,true);
  assert.equal(result.steps[1].data,undefined);
});
test('unknown, premature, unscoped, repeated and partial responses leave no fallback draft',async()=>{
  const state=M.createSeed(now),before=structuredClone(state);
  for(const steps of [
    [[['draft_award',{name:'阅读',points:5}]]],
    [[load('calendar')],[['draft_award',{name:'阅读',points:5}]]],
    [[load('gifts')],[['prepare_direct',{}]]],
    [[load('points')],[['inspect_point_rules',{}]],[['inspect_point_rules',{}]]],
    [[load('points')],[['draft_award',{name:'阅读',points:5}],['read_balance',{grant:'invalid'}]]],
    [[load('points')],[['inspect_point_rules',{}]]]
  ]){
    const {service,requests}=replay(...steps);
    await assert.rejects(service.chat('阅读加五分',state,now),/ASSISTANT_UNAVAILABLE/);
    assert.ok(requests.length>=steps.length);
    assert.deepEqual(state,before);
  }
});
test('form boundary excludes prior conversation, drafts and existing entity IDs across steps',async()=>{
  const state=M.createSeed(now);
  const {service,requests}=replay([load('points')],[['draft_rule',{name:'散步',points:3}]]);
  const out=await service.chat('散步三分',state,now,{context:{view:'points',form:'pointItem',targetId:''},
    messages:[{role:'user',text:'PRIVATE_PREVIOUS'}],draft:{kind:'clarify',question:'PRIVATE_DRAFT'}});
  assert.equal(out.action.type,'pointItem.save');
  assert.doesNotMatch(JSON.stringify(requests),/PRIVATE_PREVIOUS|PRIVATE_DRAFT/);
  assert.equal(names(requests[1]).includes('inspect_point_rules'),false);
  assert.equal(requests[1].tools.find(t=>t.function.name==='draft_rule').function.parameters.properties.id,undefined);
});
test('a lookup for a move cannot turn into cancellation or a different time on the next step',async()=>{
  const state=M.createSeed(now);
  state.tasks=[{id:'meeting',title:'家长会',date:'2026-12-05',time:'10:00',type:'task'}];
  const alternate=replay([load('calendar')],[['find_calendar_tasks',{title:'家长会',operation:'move',time:'15:00'}]],
    [['draft_calendar_change',{operation:'cancel',title:'家长会'}]]);
  await assert.rejects(alternate.service.chat('改到三点',state,now),/ASSISTANT_UNAVAILABLE/);
  assert.ok(!names(alternate.requests.at(-1)).includes('draft_calendar_change'));
  for(const change of [{operation:'cancel'},{operation:'move',time:'17:00'}]){
    const {service}=replay([load('calendar')],[['find_calendar_tasks',{title:'家长会',operation:'move',time:'15:00'}]],
      [['draft_calendar_item',{taskId:'meeting',...change}]]);
    assert.equal((await service.chat('改到三点',state,now)).kind,'clarify');
  }
});
const movePlan=['load_skill',{skills:['calendar'],calendarOperation:'move'}];
function calendarFamily() {
  let state={...M.createSeed(now),tasks:[]};
  for(const [id,title] of [['meeting','家长会'],['practice','训练']]) {
    state=M.apply(state,{type:'task.save',id,task:{title,date:'2026-12-05',time:'16:00'}},now,'Asia/Shanghai');
  }
  return state;
}
function calendarMove(state,options,taskId,fields,lookup) {
  const steps=[[movePlan]];
  if (lookup) steps.push([['find_calendar_tasks',{title:lookup,operation:'move',...fields}]]);
  steps.push([['draft_calendar_item',{taskId,operation:'move',...fields}]]);
  return replay(...steps).service.chat('把这条日程改回去',state,now,options);
}
test('a calendar move can restore the saved time to the open editor for review',async()=>{
  const state=calendarFamily(),task=state.tasks[0];
  const before=structuredClone(state);
  const options={context:{form:'task',targetId:task.id}};
  const card=await calendarMove(state,options,task.id,{time:'16:00'});
  assert.equal(card.kind,'action');
  assert.equal(card.action.type,'task.save');
  assert.deepEqual(card.calendarEditFields,['time']);
  assert.deepEqual([card.action.payload.task.id,card.action.payload.task.time],[task.id,'16:00']);
  assert.equal((await calendarMove(state,options,task.id,{})).kind,'clarify');
  assert.equal((await calendarMove(state,options,'foreign',{time:'16:00'})).kind,'clarify');
  assert.deepEqual(state,before);
});
test('a calendar move compares the requested fields to the same pending edit in chat',async()=>{
  const state=calendarFamily(),[task,other]=state.tasks;
  const draft=await calendarMove(state,{},task.id,{date:'2026-12-06'},task.title);
  assert.equal(draft.kind,'action',draft.question);
  const entry={type:'task.save',index:0,status:'pending'};
  const pending={draft,draftStatus:{actions:[entry]}};
  const next=await calendarMove(state,pending,task.id,{base:'pending',time:'17:00'});
  assert.deepEqual(next.calendarEditFields,['date','time']);
  assert.equal(next.action.payload.task.date,'2026-12-06');
  const restore=await calendarMove(state,pending,task.id,{base:'pending',date:task.date});
  assert.deepEqual(restore.calendarEditFields,['date']);
  assert.equal(restore.action.payload.task.date,task.date);
  assert.equal((await calendarMove(state,pending,task.id,{base:'pending',date:'2026-12-06'})).kind,'clarify');
  const otherEditor={...pending,context:{form:'task',targetId:task.id}};
  assert.equal((await calendarMove(state,otherEditor,other.id,{date:task.date},other.title)).kind,'clarify');
  for(const options of [{}, {...pending,draftStatus:{stale:true,actions:[entry]}},
    {...pending,draftStatus:{actions:[{...entry,status:'committed',savedTaskId:task.id}]}}]) {
    assert.equal((await calendarMove(state,options,task.id,{date:task.date},task.title)).kind,'clarify');
  }
});
test('a pending calendar edit can be replaced or withdrawn after loading the calendar skill',async()=>{
  const state=calendarFamily(), task=state.tasks[0];
  const draft=await calendarMove(state,{},task.id,{date:'2026-12-06'},task.title);
  const options={draft,draftStatus:{actions:[{type:'task.save',index:0,status:'pending'}]},context:{form:'task',targetId:task.id}};
  const cancel=['cancel_draft',{}];
  const premature=replay([cancel]);
  await assert.rejects(premature.service.chat('放弃改期，只给已保存日程改备注',state,now,options),/ASSISTANT_UNAVAILABLE/);
  const withdraw=replay([load('calendar')],[cancel]);
  assert.equal((await withdraw.service.chat('撤回上一张日历草稿',state,now,options)).cancelDraft,true);
  const replace=replay([load('calendar')],[['draft_reminder',{id:task.id,base:'saved',note:'带水'}]]);
  const card=await replace.service.chat('放弃改期，只给已保存日程改备注',state,now,options);
  assert.deepEqual(card.calendarEditFields,['note']);
  assert.deepEqual([card.action.payload.task.id,card.action.payload.task.note],[task.id,'带水']);
});
test('an estimate or a value inconsistent with a template never becomes a ledger candidate',async()=>{
  const state=M.createSeed(now);
  for(const args of [{amountSource:'uncertain',name:'阅读',points:2},
    {amountSource:'template',itemId:state.pointItems[0].id,points:999}]) {
    const {service}=replay([load('points')],[['draft_award',args]]);
    const result=await service.chat('按阅读模板加一两分',state,now);
    assert.equal(result.kind,'clarify');
    assert.equal(result.action,undefined);
  }
});
test('award and redemption share the deferred balance behavior even for a single tool call',async()=>{
  const state=M.createSeed(now);
  const {service}=replay([load('points')],[['draft_award',{name:'阅读',amountSource:'explicit',points:120,afterBalance:true}]]);
  const result=await service.chat('阅读加一百二十分后查余额',state,now);
  assert.deepEqual(result.steps[0].action.payload,{name:'阅读',points:120});
  assert.deepEqual(result.steps[1].after,[0]);
  assert.equal(result.steps[1].deferred,true);
  assert.equal(result.steps[1].data,undefined);
});
test('a different configured model cannot send a request',async()=>{
  let calls=0;
  const service=createAssistantService({chatEnabled:true,model:'other',apiKey:'unused',fetch:async()=>{calls++;}});
  await assert.rejects(service.chat('查余额',M.createSeed(now),now),/ASSISTANT_UNAVAILABLE/);
  assert.equal(calls,0);
});

function giftFamily(credit) {
  const state=records(credit,0);
  state.settings.preferredReward='ball';
  state.rewards=[{id:'ball',name:'足球',points:8,enabled:true,category:'daily',icon:'pencil'}];
  return M.apply(state,{id:'swim',type:'task.save',task:{title:'游泳',date:'2026-12-05',time:'09:00'}},now,'Asia/Shanghai');
}

test('equivalent balance dependencies in different orders only produce one snapshot',async()=>{
  const award=name=>['draft_award',{name,points:3,amountSource:'explicit',afterBalance:true}];
  const {service}=replay([load('points')],[award('阅读'),award('运动'),['read_balance',{after:[1,0]}]]);
  const result=await service.chat('阅读和运动各加三分再查余额',records(4,7),now);
  assert.equal(result.steps.filter(s=>s.query?.type==='balance').length,1);
  assert.deepEqual(result.steps[2].after,[1,0]);
});

const football=['quote',{name:'足球',quantity:2,purpose:'submit_for_approval'}];
const pickup=['draft_reminder',{title:'取足球',date:'2026-12-05',time:'15:00'}];
const applyGift=['prepare_request',{}];
const orderPlan=['load_skill',{skills:['gifts','calendar'],giftPurpose:'submit_for_approval',withReminder:true}];
test('a missing gift can be left unspecified without fabricating a price or an item',async()=>{
  const plan=['load_skill',{skills:['gifts'],giftPurpose:'submit_for_approval'}];
  const {service,requests}=replay([plan],[['inspect_gift_name',{name:''}]]);
  const result=await service.chat('给我申请两件，名字我还没说',giftFamily(23),now);
  assert.deepEqual(names(requests[1]),['inspect_gift_name']);
  await assert.rejects(replay([plan],[football],[applyGift]).service.chat('申请两件，名字还没说',giftFamily(23),now),/ASSISTANT_UNAVAILABLE/);
  assert.equal(result.kind,'clarify');
  assert.match(result.question,/礼品.*名称/);
  assert.equal(result.action,undefined);
  assert.equal(requests.length,2);
});
test('an uncertain gift name can be checked without reading a directory or changing the purpose',async()=>{
  const state=giftFamily(10);
  state.rewards.push({...state.rewards[0],id:'hidden',name:'PRIVATE_OTHER'});
  const plan=['load_skill',{skills:['gifts'],giftPurpose:'direct'}];
  const inspect=['inspect_gift_name',{name:'足球'}];
  const quote=['quote',{...football[1],purpose:'direct'}];
  const {service,requests}=replay([plan],[inspect],[quote]);
  const result=await service.chat('够两个足球就换，不够报差额',state,now);
  assert.equal(result.data.rows[0].gap,6);
  const lookup=JSON.parse(requests[1].messages.find(m=>m.role==='user').content);
  assert.equal(lookup.instruction,'够两个足球就换，不够报差额');
  assert.equal(lookup.context,undefined);
  const found=JSON.parse(requests[2].messages.at(-1).content);
  assert.deepEqual(found,{name:'足球',matches:1,currency:'积分',order:{purpose:'direct',calendar:false,next:'quote'}});
  assert.doesNotMatch(JSON.stringify(requests),/PRIVATE_OTHER/);
  await assert.rejects(replay([plan],[inspect],[football]).service.chat('兑换',state,now),/ASSISTANT_UNAVAILABLE/);
});
test('a planned gift cannot change between catalog lookup and quotation',async()=>{
  const state=giftFamily(23);
  state.rewards.push({...state.rewards[0],id:'kite',name:'风筝'});
  const plan={skills:['gifts'],giftPurpose:'direct'};
  const inspect=name=>[['inspect_gift_name',{name}]];
  const quote=name=>[['quote',{name,quantity:1,purpose:'direct'}]];
  for(const steps of [
    [[['load_skill',{...plan,subject:'足球'}]],quote('风筝')],
    [[['load_skill',plan]],inspect('足球'),quote('风筝')],
    [[['load_skill',plan]],inspect('足球'),inspect('风筝'),quote('风筝')]
  ]) {
    const {service}=replay(...steps,[['prepare_direct',{}]]);
    await assert.rejects(service.chat('直接换一个足球',state,now),/ASSISTANT_UNAVAILABLE/);
  }
  const {service}=replay([['load_skill',{...plan,subject:' 足球 '}]],quote('足球'),[['prepare_direct',{}]]);
  assert.equal((await service.chat('直接换一个足球',state,now)).action.payload.rewardId,'ball');
});
test('a gift with a new reminder never needs existing calendar details or instructions to edit them',async()=>{
  const {service,requests}=replay([orderPlan],[['ask_clarification',{question:'要申请几件？'}]]);
  const result=await service.chat('申请足球，顺便提醒我取',giftFamily(23),now,
    {context:{form:'task',targetId:'task-swim'}});
  assert.equal(result.kind,'clarify');
  assert.match(result.question,/提醒.*未创建/);
  const observation=JSON.parse(requests[1].messages.at(-1).content);
  const calendar=observation.find(s=>s.skill==='calendar');
  assert.doesNotMatch(JSON.stringify(calendar),/游泳|task-swim|read_tasks|draft_calendar_change/);
});
test('a calendar companion is accounted for even when an ineligible quote stops the plan',async()=>{
  const plan=['load_skill',{skills:['gifts','calendar'],giftPurpose:'submit_for_approval'}];
  const result=await replay([plan],[football]).service.chat('申请两个足球并提醒',giftFamily(10),now);
  assert.match(result.answer,/还差 6 分.*提醒.*未创建/);
});
test('a calendar companion can be specified at quote or confirmation without letting the gift finish alone',async()=>{
  const plan=['load_skill',{skills:['gifts','calendar'],giftPurpose:'submit_for_approval'}];
  for(const quote of [football,['quote',{...football[1],withReminder:true}]]) {
    const result=await replay([plan],[quote],[applyGift,pickup]).service.chat('申请并提醒',giftFamily(23),now);
    assert.deepEqual(result.steps.map(s=>s.action.type),['redemption.request','task.save']);
    await assert.rejects(replay([plan],[quote],[applyGift]).service.chat('申请并提醒',giftFamily(23),now),/ASSISTANT_UNAVAILABLE/);
  }
});
test('a planned order needs a matching quote and both drafts, even if the quote omits the reminder flag',async()=>{
  const state=giftFamily(23),before=structuredClone(state);
  const {service,requests}=replay([orderPlan],[football],[applyGift,pickup]);
  const result=await service.chat('申请两个足球，明天三点提醒我去拿',state,now);
  assert.deepEqual(result.steps.map(s=>s.action.type),['redemption.request','task.save']);
  assert.deepEqual(names(requests[1]).sort(),['ask_clarification','quote']);
  assert.deepEqual(names(requests[2]).sort(),['ask_clarification','draft_reminder','prepare_request']);
  const short=await replay([orderPlan],[football]).service.chat('够分才办申请和提醒',giftFamily(10),now);
  assert.match(short.answer,/还差 6 分.*提醒.*未创建/);
  for(const steps of [
    [[football],[applyGift]], [[football],[pickup]], [[football],[applyGift,pickup,pickup]],
    [[['quote',{...football[1],purpose:'direct'}]],[['prepare_direct',{}],pickup]],
    [[['read_rewards',{}]]], [[football,['read_tasks',{date:'2026-12-05'}]]],
    [[['draft_redemption_request',{rewardId:'ball',quantity:2}],pickup]]
  ]) {
    const attempt=replay([orderPlan],...steps);
    await assert.rejects(attempt.service.chat('申请两个足球并提醒',state,now),/ASSISTANT_UNAVAILABLE/);
    assert.ok(attempt.requests.length>=2);
  }
  assert.deepEqual(state,before);
});
test('a named gift plan distinguishes a price check, an application and immediate spending',async()=>{
  for(const [purpose,next,type] of [['quote_only',null,null],['submit_for_approval','prepare_request','redemption.request'],
    ['direct','prepare_direct','reward.redeem']]) {
    const plan=['load_skill',{skills:['gifts'],giftPurpose:purpose,subject:'足球'}];
    const quote=['quote',{...football[1],purpose}];
    const {service,requests}=replay([plan],[quote],...(next?[[[next,{}]]]:[]));
    const result=await service.chat('两个足球',giftFamily(23),now);
    if(type) assert.equal(result.action.type,type);
    else assert.equal(result.data.rows[0].totalPoints,16);
    assert.ok(requests.every(r=>!names(r).includes('draft_reminder')));
  }
  for(const skills of [['points'],['gifts'],['calendar']]) {
    const wrong=replay([['load_skill',{...orderPlan[1],skills}]],[football],[applyGift,pickup]);
    await assert.rejects(wrong.service.chat('申请并提醒',giftFamily(23),now),/ASSISTANT_UNAVAILABLE/);
    assert.equal(wrong.requests.length,1);
  }
});
test('the model can fill just the missing field of a live rule without changing its other fields',async()=>{
  const state=records(4,7);
  const draftStatus={actions:[{type:'pointItem.save',index:0,status:'pending'}]};
  const draft={kind:'form',form:'pointItem',fields:{name:'阅读',categoryId:'study'},missing:['points']};
  const fill=['complete_point_rule',{points:1}];
  const {service}=replay([fill]);
  const card=await service.chat('1',state,now,{draft,draftStatus});
  assert.equal(card.action.type,'pointItem.save');
  assert.deepEqual(card.action.payload.item,{...draft.fields,points:1});
  const named=await replay([['complete_point_rule',{name:'阅读'}]]).service.chat('阅读',state,now,
    {draft:{...draft,fields:{points:3},missing:['name']},draftStatus});
  assert.equal(named.action.payload.item.points,3);
  assert.equal(named.action.payload.item.name,'阅读');
  for(const options of [{},{draft,draftStatus:{...draftStatus,stale:true}},
    {draft,draftStatus:{actions:[{...draftStatus.actions[0],status:'committed'}]}}]){
    await assert.rejects(replay([fill]).service.chat('1',state,now,options),/ASSISTANT_UNAVAILABLE/);
  }
  await assert.rejects(replay([['complete_point_rule',{points:1,name:'别的行为'}]]).service.chat('1',state,now,{draft,draftStatus}),/ASSISTANT_UNAVAILABLE/);
});
test('filling a rule and intentionally revising it have different tool access',async()=>{
  const draft={kind:'form',form:'pointItem',fields:{name:'阅读',categoryId:'study',reason:'晚间'},missing:['points']};
  const draftStatus={actions:[{index:0,type:'pointItem.save',status:'pending'}]};
  const state=records(4,7);
  const chat=(calls,text)=>calls.service.chat(text,state,now,{draft,draftStatus});
  const fill=replay([load('points')],[['complete_point_rule',{points:1}]]);
  const result=await chat(fill,'1');
  assert.deepEqual(result.action.payload.item,{...draft.fields,points:1});
  assert.ok(!names(fill.requests[1]).includes('draft_rule'));
  const revise=['load_skill',{skills:['points'],ruleOperation:'revise_pending'}];
  const clarify=replay([revise],[['inspect_point_categories',{}]],[['clarify_rule_field',{field:'categoryId'}]]);
  assert.equal((await chat(clarify,'改个分类')).kind,'clarify');
  assert.equal(clarify.requests[1].tool_choice,'required');
  assert.ok(!names(clarify.requests[2]).includes('respond_conversation'));
  assert.ok(!names(clarify.requests[2]).includes('ask_clarification'));
  await assert.rejects(chat(replay([revise],[['draft_rule',{points:2}],['inspect_point_rules',{}]]),'改成两分'),/ASSISTANT_UNAVAILABLE/);
  const corrected=await chat(replay([revise],[['draft_rule',{name:'画画',points:2}]]),'改成画画，每次两分');
  assert.deepEqual(corrected.action.payload.item,{...draft.fields,name:'画画',points:2});
  await assert.rejects(chat(replay([revise],[['draft_rule',{id:'other',points:1}]]),'改分'),/ASSISTANT_UNAVAILABLE/);
  const separate=['load_skill',{skills:['points'],ruleOperation:'separate_rule'}];
  const other=await chat(replay([separate],[['draft_rule',{name:'跑步',points:3}]]),'另外新建跑步，每次三分');
  assert.deepEqual(other.action.payload.item,{name:'跑步',points:3});
});
test('a single pending rule may follow a read-only card but must match the stored index',async()=>{
  const draft={kind:'steps',steps:[{kind:'answer',answer:'说明'},{kind:'form',form:'pointItem',fields:{name:'阅读'},missing:['points']}]};
  const entry={type:'pointItem.save',index:1,status:'pending'};
  const fill=(actions,stale=false)=>replay([['complete_point_rule',{points:1}]]).service
    .chat('1',records(4,7),now,{draft,draftStatus:{actions,stale}});
  assert.equal((await fill([entry])).action.payload.item.name,'阅读');
  for(const actions of [[{...entry,index:0}],[{...entry,index:2}],[entry,entry],[{...entry,status:'committed'}]]) {
    await assert.rejects(fill(actions),/ASSISTANT_UNAVAILABLE/);
  }
  await assert.rejects(fill([entry],true),/ASSISTANT_UNAVAILABLE/);
});
test('the latest clarification is a question being answered, not an actionable saved draft',async()=>{
  const question='这个行为每次奖励多少分？';
  const draft={kind:'clarify',question};
  const messages=[{role:'user',text:'新建整理书桌的常用行为'},{role:'assistant',text:question,result:draft}];
  const {service,requests}=replay([load('points')],[['draft_rule',{name:'整理书桌',points:7}]]);
  const result=await service.chat('7',records(4,7),now,{messages,draft,draftStatus:{actions:[]}});
  const input=JSON.parse(requests[0].messages.find(m=>m.role==='user').content);
  assert.equal(input.replyTo,question);
  assert.equal(input.instruction,'7');
  assert.equal(input.draft,null);
  assert.equal(input.draftStatus,null);
  assert.equal(result.action.type,'pointItem.save');
  assert.equal(result.action.payload.item.points,7);
});
test('general chat is independent of the page behind it, while selected forms retain their context',async()=>{
  const sent=async context=>{
    const {service,requests}=replay([['read_balance',{}]]);
    await service.chat('帮我提一单',giftFamily(23),now,{context});
    return JSON.parse(requests[0].messages.find(m=>m.role==='user').content).context;
  };
  for(const form of ['', 'assistant']) {
    const context=await sent({form,view:'points'});
    assert.deepEqual(context,await sent({form,view:'rewards'}));
    assert.deepEqual(context.giftCatalog,{currency:'积分',lookup:'load_skill',skill:'gifts'});
    assert.deepEqual(context.rewards,[]);
  }
  const selected=await sent({view:'reminders',form:'task',targetId:'task-swim',selectedDate:'2026-12-05'});
  assert.equal(selected.tasks[0].id,'task-swim');
  assert.equal(selected.selectedDate,'2026-12-05');
  assert.equal(selected.form,'task');
  assert.equal((await sent({view:'points',form:'points'})).form,'points');
});
test('a model-selected subject can be checked across catalogs without disclosing unrelated family data',async()=>{
  const state=giftFamily(23);
  state.rewards.push({...state.rewards[0],id:'hide',name:'PRIVATE_REWARD'});
  const select=['load_skill',{skills:['points'],subject:'足球'}];
  const {service,requests}=replay([select],[load('gifts')],[football],[applyGift]);
  const result=await service.chat('两件足球帮我提申请',state,now);
  assert.equal(result.action.type,'redemption.request');
  const observation=JSON.parse(requests[1].messages.at(-1).content);
  assert.deepEqual(observation[0].context.subject,{name:'足球',reward:true,pointItem:false});
  assert.doesNotMatch(JSON.stringify(requests),/PRIVATE_REWARD/);
  const award=['draft_award',{amountSource:'explicit',name:'足球',points:4}];
  const add=await replay([select],[award]).service.chat('足球训练表现好，足球加四分',state,now);
  assert.equal(add.action.type,'points.add');
  const restricted=replay([select],[award]);
  await assert.rejects(restricted.service.chat('足球',state,now,{context:{scope:'pointItemCreate'}}),/ASSISTANT_UNAVAILABLE/);
  assert.equal(restricted.requests.length,1);
});
test('the model can request both balance snapshots before preparing multiple awards',async()=>{
  const plan=['load_skill',{skills:['points'],balance:'before_and_after'}];
  const award=name=>['draft_award',{name,points:3,amountSource:'explicit'}];
  const {service,requests}=replay([plan],[award('阅读'),award('运动')]);
  const result=await service.chat('给我看看记分前后的余额，阅读运动各加三分',records(4,7),now);
  assert.deepEqual(result.steps.map(s=>s.action?.type??s.query.type),['points.add','points.add','balance','balance']);
  assert.deepEqual(result.steps[2].after,[0,1]);
  assert.equal(result.steps[2].data,undefined);
  assert.equal(result.steps[3].data.available,11);
  assert.match(result.steps[3].answer,/加分前/);
  assert.match(result.steps[2].answer,/全部.*确认/);
  const partial=replay([plan],[award('阅读'),['draft_award',{name:'运动',amountSource:'uncertain'}]]);
  await assert.rejects(partial.service.chat('两项都加完再查',records(4,7),now),/ASSISTANT_UNAVAILABLE/);
  assert.ok(!names(requests[1]).includes('read_balance'));
  await assert.rejects(replay([plan],[['read_balance',{}]]).service.chat('先查再加',records(4,7),now),/ASSISTANT_UNAVAILABLE/);
  await assert.rejects(replay([plan],[['draft_rule',{name:'运动',points:6}]]).service.chat('先查再加',records(4,7),now),/ASSISTANT_UNAVAILABLE/);
  const wrong=replay([['load_skill',{skills:['calendar'],balance:'before_and_after'}]],[pickup]);
  await assert.rejects(wrong.service.chat('提醒我',records(4,7),now),/ASSISTANT_UNAVAILABLE/);
});

test('a calendar change plan only exposes tools that can locate or confirm the requested change',async()=>{
  const plan=['load_skill',{skills:['calendar'],calendarOperation:'cancel'}];
  const find=['find_calendar_tasks',{title:'游泳',operation:'cancel'}];
  const cancel=['draft_calendar_item',{taskId:'task-swim',operation:'cancel'}];
  const {service,requests}=replay([plan],[find],[cancel]);
  const result=await service.chat('取消游泳',giftFamily(23),now);
  assert.equal(result.action.type,'task.delete');
  assert.equal(result.action.payload.taskId,'task-swim');
  assert.ok(!names(requests[1]).includes('read_tasks'));
  for(const call of [pickup,['read_tasks',{date:'2026-12-05'}],
    ['draft_calendar_change',{title:'游泳',operation:'move',time:'12:00'}]]) {
    await assert.rejects(replay([plan],[call]).service.chat('取消游泳',giftFamily(23),now),/ASSISTANT_UNAVAILABLE/);
  }
});

test('a declared reminder must be accounted for even when the model quotes first',async()=>{
  const quote=['quote',{...football[1],withReminder:true}];
  const chat=(credit,...final)=>replay([load('gifts','calendar')],[quote],final).service
    .chat('够分才申请两个足球并提醒我取',giftFamily(credit),now);
  const shortage=await chat(10);
  assert.match(shortage.answer,/还差 6 分.*提醒.*未创建/);
  await assert.rejects(chat(23,applyGift),/ASSISTANT_UNAVAILABLE/);
  const ready=await chat(23,applyGift,pickup);
  assert.deepEqual(ready.steps.map(s=>s.action.type),['redemption.request','task.save']);
  const plain=await replay([load('gifts')],[football]).service.chat('申请两个足球',giftFamily(10),now);
  assert.doesNotMatch(plain.answer,/提醒/);
});

for(const stage of ['quote','prepare','legacy']) {
  test(stage+' cannot bundle a calendar deletion or overwrite with a gift',async()=>{
    const state=giftFamily(23),before=structuredClone(state);
    for(const change of [
      ['draft_calendar_change',{operation:'cancel',title:'游泳',sourceDate:'2026-12-05'}],
      ['draft_reminder',{...pickup[1],id:'task-swim'}]
    ]) {
      const steps=stage==='legacy'?[[['draft_redemption_request',{rewardId:'ball',quantity:2}],change]]:
        stage==='quote'?[[football,change],[applyGift]]:[[football],[applyGift,change]];
      const {service}=replay([load('gifts','calendar')],...steps);
      await assert.rejects(service.chat('申请两个足球，明天三点提醒我去拿',state,now,
        {context:{form:'task',targetId:'task-swim'}}),/ASSISTANT_UNAVAILABLE/);
      assert.deepEqual(state,before);
    }
  });
}

test('a legacy gift and a new reminder are released together only after eligibility checks',async()=>{
  const request=['draft_redemption_request',{rewardId:'ball',quantity:2}];
  const ask=credit=>replay([load('gifts','calendar')],[pickup,request]).service.chat('够换才申请并安排取件',giftFamily(credit),now);
  const shortage=await ask(10);
  assert.equal(shortage.kind,'answer');
  assert.match(shortage.answer,/还差 6 分.*提醒.*未创建/);
  assert.deepEqual((await ask(23)).steps.map(s=>s.action.type),['task.save','redemption.request']);
});

test('a withheld reminder is visible alongside the shortage, price conflict or follow-up question',async()=>{
  for(const [credit,quote,expected] of [[10,football,/还差 6 分/],[23,['quote',{...football[1],unitPoints:5}],/单价/],
    [23,football,/请核对/]]) {
    const state=giftFamily(credit),before=structuredClone(state);
    const {service}=replay([load('gifts','calendar')],[pickup,quote],[['ask_clarification',{question:'请核对取件地点。'}]]);
    const result=await service.chat('够换才申请两个足球并提醒我去拿',state,now);
    assert.ok(['answer','clarify'].includes(result.kind));
    const message=result.answer??result.question;
    assert.match(message,expected);
    assert.match(message,/提醒.*未创建/);
    assert.deepEqual(state,before);
  }
});

test('points+analysis co-selection with synthesis stays analysis-only, preserves privacy, and rejects invalid combinations',async()=>{
  const state=records(7,4), before=structuredClone(state);
  const analysisTools=['ask_clarification','inspect_point_categories','inspect_point_rules','inspect_point_summary',
    'read_balance','read_category_trends','read_ledger','read_week_summary'];
  for (const [skills,synthesis,message] of [
    [['points','analysis'],'parent','学习共 7 分，下周可以继续巩固。'],
    [['analysis','points'],'child_message','这周记录了 11 分，为你点赞！']
  ]) {
    const {service,requests}=replay(
      [['load_skill',{skills,synthesis}]],
      [['read_ledger',{period:'all',categoryId:'',limit:50}]],
      [['respond_conversation',{message}]]
    );
    const result=await service.chat('整理所有未分类记录给我看',state,now);
    assert.deepEqual(result.steps.map(s=>s.query?.type??s.scope),['ledger','conversation']);
    assert.equal(result.steps[1].answer,message);
    const observation=JSON.parse(requests[1].messages.at(-1).content);
    assert.deepEqual(observation.map(item=>item.skill),['analysis']);
    assert.deepEqual(names(requests[1]).sort(),analysisTools);
    assert.doesNotMatch(JSON.stringify(requests),/PRIVATE_ACTIVITY|PRIVATE_NOTE/);
    assert.deepEqual(state,before);
  }
  for (const end of [[['draft_award',{name:'阅读',points:2,amountSource:'explicit'}]],[['load_skill',{skills:['points']}]]]) {
    const attempt=replay([['load_skill',{skills:['points','analysis'],synthesis:'parent'}]],[['read_ledger',{days:7}]],end);
    await assert.rejects(attempt.service.chat('分析并写入',state,now),/ASSISTANT_UNAVAILABLE/);
  }
  for (const bad of [
    [[['load_skill',{skills:['points'],synthesis:'parent'}]]],
    [[['load_skill',{skills:['gifts','analysis'],synthesis:'parent'}]]],
    [[['load_skill',{skills:['calendar','analysis'],synthesis:'parent'}]]],
    [[['load_skill',{skills:['points','analysis'],synthesis:'parent',balance:'before_and_after'}]]],
    [[['load_skill',{skills:['points']}]],[['load_skill',{skills:['analysis'],synthesis:'parent'}]]]
  ]) {
    await assert.rejects(replay(...bad).service.chat('分析记录',state,now),/ASSISTANT_UNAVAILABLE/);
  }
  assert.deepEqual(state,before);
});
