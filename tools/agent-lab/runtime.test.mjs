import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeLabService} from './runtime.mjs';
import M from '../../model.js';
import T from '../../assistant-tools.cjs';
import H from '../../saas/testing.cjs';

const now=new Date('2026-12-04T08:00:00+08:00');
const gift=['load_skill',{skill:'gifts'}], query=['quote',{purpose:'request_if_eligible',name:'足球',quantity:2}];
const apply=['prepare_request',{}], ask=['clarify',{question:'请核对'}];
function fixture(script) {
  const calls=[], trace=[];
  const state=M.createSeed(now);
  state.rewards.push({...state.rewards[0],id:'ball',name:'足球',points:8});
  state.requests=[];
  const transport=async(url,req)=>{
    const request=JSON.parse(req.body);
    calls.push(request);
    const next=script[calls.length-1];
    if(!next)throw Error('unexpected request');
    const actions=typeof next==='string'?[]:Array.isArray(next[0])?next:[next];
    const message={role:'assistant',content:actions.length?null:next,reasoning_content:'synthetic-protocol-marker'};
    if(actions.length)message.tool_calls=actions.map(([name,args],i)=>({id:'call-'+calls.length+'-'+i,
      type:'function',function:{name,arguments:JSON.stringify(args)}}));
    return Response.json({id:'test',object:'chat.completion',created:1,model:'deepseek-flash',
      choices:[{index:0,message,finish_reason:actions.length?'tool_calls':'stop'}]});
  };
  const service=makeLabService({apiKey:'fixture',model:'deepseek-flash',transport,observe:event=>trace.push(event)});
  const run=async(options={},text='合成输入')=>{
    const before=structuredClone(state);
    try{return await service.chat(text,state,now,options);}finally{assert.deepEqual(state,before);}
  };
  return {state,calls,run,trace,service};
}
test('one ordinary answer loads no business tools',async()=>{
  const f=fixture(['你好']);assert.equal((await f.run()).answer,'你好');
  assert.deepEqual(f.calls[0].tools.map(t=>t.function.name).sort(),['clarify','load_skill']);
});

const inspect=['inspect_request',{}],approve=['prepare_approval',{afterBalance:true}];
function submitted(f){
  Object.assign(f.state,M.apply(f.state,{id:'apply',type:'redemption.request',rewardId:'ball',quantity:2},now,'Asia/Shanghai'));
  const record={...f.state.requests.at(-1)};
  return {draft:{kind:'action',action:{type:'redemption.request',payload:{rewardId:'ball',quantity:2}},
    receipt:{record,actionId:'apply'}},draftStatus:{actions:[{type:'redemption.request',index:0,status:'committed'}]}};
}
test('approval preserves quantity and computes the follow-up using only the committed ledger',async()=>{
  const f=fixture([gift,inspect,approve]);
  const options=submitted(f);
  const result=await f.run(options);
  assert.equal(result.kind,'steps');
  const [card,balance]=result.steps;
  assert.deepEqual(card.action,{type:'redemption.approve',payload:{requestId:options.draft.receipt.record.id,expectedPoints:16}});
  assert.equal(balance.deferred,true);
  assert.equal(balance.data,undefined);
  assert.equal(T.resolveFollowup(result,f.state,now,{committedIndexes:[]}).steps[1].deferred,true);
  const saved=M.apply(f.state,{id:'approval',type:card.action.type,...card.action.payload},now,'Asia/Shanghai');
  assert.equal(M.totals(saved).available,72);
  const updated=T.resolveFollowup(result,saved,now,{committedIndexes:[0]});
  assert.equal(updated.steps[1].data.available,72);
  assert.equal(updated.steps[1].deferred,false);
  assert.throws(()=>M.apply(saved,{id:'again',type:card.action.type,...card.action.payload},now,'Asia/Shanghai'));
});
test('repricing is visible on the approval card and stale approval cannot debit',async()=>{
  const f=fixture([gift,inspect,approve]);const options=submitted(f);
  const ball=f.state.rewards.find(r=>r.id==='ball');ball.points=9;
  const result=await f.run(options);
  const card=result.steps[0];assert.match(card.summary,/16 分.*18 分/);
  assert.equal(card.action.payload.expectedPoints,18);ball.points=10;
  assert.throws(()=>M.apply(f.state,{id:'approval',type:card.action.type,...card.action.payload},now,'Asia/Shanghai'));
});
test('the request in a receipt cannot be silently replaced by the only pending request',async()=>{
  const f=fixture([gift,inspect]);const options=submitted(f);
  options.draft.receipt.record.id='different';
  assert.equal((await f.run(options)).kind,'clarify');
  assert.equal(f.calls.length,2);
});
test('no receipt means no implicit approval even with one pending request',async()=>{
  const f=fixture([gift,inspect]);submitted(f);
  assert.equal((await f.run()).kind,'clarify');
});
test('direct exchange uses the latest explicit quantity and exposes no application tool',async()=>{
  const f=fixture([gift,['quote',{purpose:'direct',quantity:1,name:'足球'}],['prepare_direct',{}]]);
  const r=await f.run({messages:[{role:'user',text:'直接兑换两个足球。'},{role:'assistant',text:'足球 × 2'}]},'改成一个');
  assert.equal(r.action.type,'reward.redeem');
  assert.deepEqual(r.action.payload,{rewardId:'ball',quantity:1,expectedPoints:8});
  assert.ok(!f.calls[2].tools.some(t=>t.function.name==='prepare_request'));
  assert.equal(JSON.parse(f.calls[0].messages.at(-1).content).messages.length,2);
});
test('the model sees redacted dialogue and no raw records, credentials or internal receipt IDs',async()=>{
  const f=fixture(['请再核对']);const options=submitted(f);
  options.messages=[{role:'user',text:'我的密码是ABC987XYZ',privateData:'PRIVATE'},
    {role:'assistant',text:'已提交足球申请',result:{raw:'SECRET_RECORD'}}];
  await f.run(options,'验证码是112233');
  const prompt=f.calls[0].messages.at(-1).content;
  assert.doesNotMatch(prompt,/ABC987XYZ|112233|PRIVATE|SECRET_RECORD|request-apply/);
  assert.match(prompt,/已提交足球申请/);
});
test('only an active draft exposes cancellation, a submitted application cannot be cancelled as a draft',async()=>{
  const cancel=['cancel_draft',{}];
  const f=fixture([cancel]),options=submitted(f);
  await assert.rejects(f.run(options),/ASSISTANT_UNAVAILABLE/);
  const g=fixture([cancel]);
  const pending={draft:{kind:'action',action:{type:'redemption.request',payload:{rewardId:'ball',quantity:1}}},
    draftStatus:{actions:[{type:'redemption.request',index:0,status:'pending'}]}};
  assert.equal((await g.run(pending)).cancelDraft,true);
});
test('SDK returns real tool facts by call ID and freezes quantity at the confirmation boundary',async()=>{
  const f=fixture([gift,query,apply]);
  const result=await f.run();
  assert.equal(result.action.type,'redemption.request');
  assert.equal(result.action.payload.quantity,2);
  assert.equal(result.action.payload.rewardId,'ball');
  assert.match(result.summary,/当前可用 88 分。够换，批准后预计剩 72 分。尚未扣分/);
  assert.equal(f.calls.length,3);
  const msg=f.calls[2].messages.at(-1);
  assert.equal(msg.role,'tool');assert.equal(msg.tool_call_id,'call-2-0');
  assert.equal(JSON.parse(msg.content).total,16);
  assert.equal(JSON.parse(msg.content).purpose,'request_if_eligible');
  assert.deepEqual(f.calls[2].tools.map(t=>t.function.name).sort(),['clarify','prepare_request']);
  assert.equal(f.calls[1].messages.find(m=>m.role==='assistant').reasoning_content,'synthetic-protocol-marker');
});
test('the same conditional request stops on insufficient funds without asking for another decision',async()=>{
  const f=fixture([gift,query]); f.state.rewards.at(-1).points=50;
  const r=await f.run();
  assert.equal(r.kind,'answer');assert.match(r.answer,/还差 12 分/);
  assert.equal(f.calls.length,2);
});
test('an existing pending request cannot be silently replaced',async()=>{
  const f=fixture([gift,query,apply]);
  Object.assign(f.state,M.apply(f.state,{id:'pending',type:'redemption.request',rewardId:'ball',quantity:1},now,'Asia/Shanghai'));
  const r=await f.run();
  assert.equal(r.kind,'clarify');assert.match(r.question,/待审批/);
});
test('read-only quotation uses the ledger and ends without a draft',async()=>{
  const f=fixture([gift,['quote',{...query[1],purpose:'quote_only'}]]); const r=await f.run();
  assert.equal(f.calls.length,2); assert.equal(r.data.rows[0].totalPoints,16);assert.equal(r.action,undefined);
});
test('calendar can only prepare a new reminder, never delete a matching existing task',async()=>{
  const f=fixture([['load_skill',{skill:'calendar'}],['new_reminder',{title:'取消订阅',date:'2026-12-05'}]]);
  f.state.tasks=[{...f.state.tasks[0],id:'old',title:'订阅',date:'2026-12-05',time:'09:00',type:'task',done:false}];
  const r=await f.run();
  assert.equal(r.action.type,'task.save'); assert.equal(r.action.payload.task.title,'取消订阅');
  assert.equal(r.action.payload.task.id,undefined);
});
for(const [label,script] of [
  ['unloaded skill',[query]],['malformed quantity',[gift,['quote',{...query[1],quantity:0}]]],
  ['unknown tool',[['direct_write',{}]]],['repeated request',[gift,gift]],
  ['mixed terminal calls',[gift,query,[apply,ask]]],['quantity override',[gift,query,['prepare_request',{quantity:1}]]],
  ['provider unavailable',[]],['incomplete response',[gift,'已经办好了']]
]) test(label+' fails without a draft',async()=>{
  const f=fixture(script);await assert.rejects(f.run(),/ASSISTANT_UNAVAILABLE/);
});
test('conflicting price and duplicate names require clarification',async()=>{
  const f=fixture([gift,['quote',{...query[1],statedTotal:10}]]);
  assert.equal((await f.run()).kind,'clarify');
  const g=fixture([gift,query]);g.state.rewards.push({...g.state.rewards.at(-1),id:'other'});
  assert.equal((await g.run()).kind,'clarify');
});

async function household(t,script) {
  const {service,calls}=fixture(script);
  const f=await H.fixture(t,{assistantService:{...service,interpret:async()=>assert.fail('unexpected editor call')}});
  const user=await H.family(f,await H.register(f,'assistant-lab@example.test'));
  let {revision}=(await H.setup(f,user)).body;
  const post=(route,body)=>H.request(f.server,'POST','/api/'+route,body,user);
  const ok=async(route,body={})=>{
    const res=await post(route,body);
    assert.equal(res.status,200,res.body.code);return res.body;
  };
  const state=async()=>(await H.request(f.server,'GET','/api/state',undefined,user)).body.state;
  const commit=async body=>{
    const saved=await ok('action',body);revision=saved.revision;return saved.state;
  };
  const seed=async action=>commit({revision,action,grant:await H.grant(f,user,action,revision)});
  await seed(H.credit('fund',23));
  await seed({id:'football',type:'reward.save',reward:{id:'ball',name:'足球',points:8}});
  const read=()=>ok('assistant/chat/read');
  const {generation}=await read();
  const say=text=>ok('assistant/chat/turn',{text,turnId:crypto.randomUUID(),generation});
  const command=draft=>{
    const row=draft.result.steps?.[0]??draft.result;
    return {revision:draft.sourceRevision,assistantDraft:{generation,turnId:draft.turnId},
      action:{id:draft.actions[0].actionId,type:row.action.type,...row.action.payload}};
  };
  const authorize=async body=>{
    const {challengeId}=await ok('parent/challenge',body);
    const {grant}=await ok('parent/verify',{challengeId,answer:H.PIN});
    return {...body,grant};
  };
  return {read,say,command,authorize,post,state,commit,calls,seed};
}
test('SQLite: quote → submit → approve → replay yields one actual debit and a persisted balance',async t=>{
  const f=await household(t,[gift,['quote',{...query[1],purpose:'quote_only'}],gift,query,apply,gift,inspect,approve]);
  const initial=await f.state();
  const quoted=await f.say('两个足球够不够？');
  assert.equal(quoted.draft,undefined);
  assert.equal(quoted.messages.at(-1).result.data.rows[0].totalPoints,16);
  const request=await f.say('帮我申请');
  assert.deepEqual(await f.state(),initial);
  const pending=await f.commit(f.command(request.draft));
  assert.equal(M.totals(pending).available,23);
  assert.deepEqual(pending.requests.map(r=>[r.quantity,r.points,r.status]),[[2,16,'pending']]);
  const approval=await f.say('批准刚才那笔，扣完看看还剩多少。');
  assert.equal(approval.draft.result.steps[1].deferred,true);
  assert.deepEqual(await f.state(),pending);
  const body=f.command(approval.draft);
  assert.equal(body.action.requestId,pending.requests[0].id);
  assert.equal((await f.post('action',body)).status,403);
  const authorized=await f.authorize(body);
  await f.commit(authorized);
  await f.commit(authorized);
  const saved=await f.state();
  assert.deepEqual(saved.redemptions.map(r=>[r.quantity,r.points]),[[2,16]]);
  assert.equal(M.totals(saved).available,7);
  const answer=(await f.read()).messages.at(-1).result.steps[1];
  assert.equal(answer.deferred,false);assert.equal(answer.data.available,7);
});
test('SQLite: replacement and cancellation each invalidate the old confirmation card',async t=>{
  const f=await household(t,[gift,query,apply,['revise_quantity',{quantity:1}],['cancel_draft',{}]]);
  const initial=await f.state();
  const first=f.command((await f.say('申请两个足球')).draft);
  const next=f.command((await f.say('只要一个')).draft);
  assert.equal(next.action.quantity,1);
  assert.equal((await f.post('action',first)).body.code,'ASSISTANT_DRAFT_STALE');
  assert.equal((await f.say('取消草稿')).draft,undefined);
  assert.equal((await f.post('action',next)).body.code,'ASSISTANT_DRAFT_STALE');
  assert.deepEqual(await f.state(),initial);
});
test('SQLite: direct edits keep the target and deferred query while invalidating the first draft',async t=>{
  const f=await household(t,[gift,['quote',{...query[1],purpose:'direct'}],['prepare_direct',{afterBalance:true}],
    ['revise_quantity',{quantity:1}]]);
  const first=f.command((await f.say('直接换两件，之后告诉我余额')).draft);
  const revised=(await f.say('只要一件')).draft;
  assert.equal(revised.result.steps[1].deferred,true);
  const corrected=f.command(revised);
  assert.equal(corrected.action.type,'reward.redeem');
  assert.equal(corrected.action.rewardId,'ball');
  assert.equal(corrected.action.expectedPoints,8);
  assert.equal((await f.post('parent/challenge',first)).status,409);
  const state=await f.commit(await f.authorize(corrected));
  assert.deepEqual(state.redemptions.map(r=>[r.quantity,r.points]),[[1,8]]);
  assert.equal((await f.read()).messages.at(-1).result.steps[1].data.available,15);
});
test('revisions are unavailable without a current draft and cannot switch targets',async()=>{
  const revise=['revise_quantity',{quantity:1}];
  await assert.rejects(fixture([revise]).run(),/ASSISTANT_UNAVAILABLE/);
  const options={draft:{kind:'action',action:{type:'redemption.request',payload:{rewardId:'ball',quantity:2}}},
    draftStatus:{actions:[{type:'redemption.request',index:0,status:'pending'}]}};
  await assert.rejects(fixture([['revise_quantity',{quantity:1,rewardId:'reward-trip'}]]).run(options),/ASSISTANT_UNAVAILABLE/);
  options.draftStatus.stale=true;
  await assert.rejects(fixture([revise]).run(options),/ASSISTANT_UNAVAILABLE/);
});
test('SQLite: another price revision invalidates a previously authorized direct exchange',async t=>{
  const f=await household(t,[gift,['quote',{...query[1],purpose:'direct'}],['prepare_direct',{}]]);
  const approved=await f.authorize(f.command((await f.say('直接兑换两个足球')).draft));
  await f.seed({id:'reprice',type:'reward.save',reward:{id:'ball',name:'足球',points:9}});
  const state=await f.state();
  assert.equal((await f.post('action',approved)).status,409);
  assert.equal(M.totals(state).available,23);
  assert.deepEqual(await f.state(),state);
});
