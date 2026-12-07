'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const T=require('../assistant-tools.cjs');
const M=require('../model.js');
const {createAssistantService}=require('../assistant-service.cjs');
const now=new Date('2026-12-04T04:00:00Z');
function family() {
  return M.apply(M.createSeed(now),{type:'reward.save',id:'ball',reward:{name:'足球',points:8}},now);
}
function replay(...calls) {
  const steps=[['load_skill',{skills:['gifts']}],...calls];
  return createAssistantService({chatEnabled:true,apiKey:'fixture',fetch:async(_url,request)=>{
    const {model}=JSON.parse(request.body);
    const [name,args]=steps.shift();
    return Response.json({model,id:'step',object:'chat.completion',created:1,choices:[{
      index:0,finish_reason:'tool_calls',message:{role:'assistant',content:null,
        tool_calls:[{type:'function',id:'call-'+steps.length,function:{name,arguments:JSON.stringify(args)}}]}}]});
  }});
}
for (const [path,calls] of [
  ['quote',[['quote',{name:'足球按',purpose:'direct',quantity:2,statedTotal:10}],['prepare_direct',{}]]],
  ['legacy',[['draft_direct_redemption',{rewardName:'足球按',quantity:2,totalPoints:10}]]]
]) test(path+' never turns a misheard catalog name plus total into a new gift and debit',async()=>{
  const state=family(),before=structuredClone(state);
  const card=await replay(...calls).chat('兑换两个足球按总价10分算',state,now);
  assert.equal(card.source,'model');
  assert.equal(card.kind,'clarify');
  assert.match(card.question,/足球按.*新增/);
  assert.equal(card.action,undefined);
  assert.deepEqual(state,before);
});

test('explicit new gift redemption is distinct from existing gift redemption and requires review',async()=>{
  const state=family(),before=structuredClone(state);
  const create=rewardName=>replay(['draft_new_gift_redemption',{rewardName,quantity:2,totalPoints:10,afterBalance:true}]);
  const card=await create('画笔').chat('请新增画笔并兑换两支，共扣10分，再查余额',state,now);
  assert.deepEqual(card.steps[0].action,{type:'reward.redeem',payload:{rewardName:'画笔',quantity:2,expectedPoints:10}});
  assert.match(card.steps[0].summary,/新增.*画笔/);
  assert.deepEqual(card.steps[1].after,[0]);
  assert.equal((await create('足球').chat('新增足球并兑换两个扣10分',state,now)).kind,'clarify');
  const existing=await replay(['quote',{name:'足球',quantity:2,statedTotal:16,purpose:'direct'}],
    ['prepare_direct',{afterBalance:true}]).chat('兑换两个足球共16分，再查余额',state,now);
  assert.deepEqual(existing.steps[0].action.payload,{rewardId:'reward-ball',quantity:2,expectedPoints:16});
  assert.deepEqual(existing.steps[1].after,[0]);
  assert.deepEqual(state,before);
});

function commit(state,card,id) {
  const {type,payload}=(card.steps?.[0]??card).action;
  return M.apply(state,{id,type,...payload},now,T.ZONE);
}
function context(draft,status) {
  const {type}=(draft.steps?.[0]??draft).action;
  return {draft,draftStatus:{actions:[{type,index:0,status}]}};
}
const balance=(card,state)=>T.resolveFollowup(card,state,now,{committedIndexes:[0]}).steps[1].data.available;
function fundedFamily() {
  const state=family();
  state.points=[{...state.points[0],points:23}];
  state.redemptions=[];
  return M.apply(state,{type:'reward.save',id:'book',reward:{name:'书',points:4}},now);
}
function proposal(state,purpose,name='足球',quantity=2) {
  const next=purpose==='direct'?'prepare_direct':'prepare_request';
  return replay(['quote',{name,quantity,purpose}],[next,{afterBalance:true}])
    .chat((purpose==='direct'?'直接兑换':'申请兑换')+quantity+'个'+name+'，办完查余额',state,now);
}

test('pending balance and receipt-based approval resolve against separate confirmed states',async()=>{
  const state=fundedFamily();
  const card=await proposal(state,'submit_for_approval');
  assert.equal(card.steps[1].deferred,true);
  assert.deepEqual(card.steps[1].after,[0]);
  const saved=commit(state,card,'first');
  assert.equal(balance(card,saved),23);
  const [record]=saved.requests;
  assert.equal(record.status,'pending');
  const committed={...card.steps[0],receipt:{record}};
  const approve=state=>replay(['inspect_request',{}],['prepare_approval',{afterBalance:true}])
    .chat('批准刚才的申请再查余额',state,now,context(committed,'committed'));
  const approval=await approve(saved);
  assert.deepEqual(approval.steps[0].action.payload,{requestId:record.id,expectedPoints:16});
  const approved=commit(saved,approval,'approve');
  assert.equal(balance(approval,approved),7);
  assert.equal(approved.requests[0].redemptionId,approved.redemptions[0].id);
  assert.equal(approved.requests[0].status,'approved');
  const replaced=commit(saved,await proposal(saved,'submit_for_approval','书',1),'other');
  assert.equal((await approve(replaced)).kind,'clarify');
});

test('revision preserves mode and deferred balance, repeated confirmation cannot debit twice',async()=>{
  const state=fundedFamily();
  for (const purpose of ['direct','submit_for_approval']) {
    const card=await proposal(state,purpose);
    const options=context(card,'pending');
    const revise=quantity=>replay(['revise_quantity',{quantity}]).chat('改成'+quantity+'个',state,now,options);
    const revised=await revise(1);
    assert.equal(revised.steps[0].action.type,card.steps[0].action.type);
    assert.equal(revised.steps[0].action.payload.quantity,1);
    const saved=commit(state,revised,'revised');
    assert.equal(balance(revised,saved),purpose==='direct'?15:23);
    assert.match((await revise(3)).question,/还差 1 分.*未更改/);
    options.draftStatus.stale=true;
    await assert.rejects(revise(1),/ASSISTANT_UNAVAILABLE/);
  }
  const card=await proposal(state,'direct');
  const saved=commit(commit(state,card,'retry'),card,'retry');
  assert.equal(saved.redemptions.length,1);
  assert.equal(balance(card,saved),7);
});
