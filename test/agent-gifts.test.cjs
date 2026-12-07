'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const M=require('../model.js');
const T=require('../assistant-tools.cjs');
const {createGifts}=require('../assistant-agent-gifts.cjs');
const now=new Date('2026-12-04T12:00:00+08:00');
function family() {
  const state=M.createSeed(now);
  state.points=[{...state.points[0],points:23}];
  state.redemptions=[];
  state.settings.preferredReward='ball';
  state.rewards=[['ball','足球',8,'daily'],['book','书',4,'daily'],['cake','蛋糕',6,'weekend']]
    .map(([id,name,points,category])=>({id,name,points,category,enabled:true,icon:'pencil'}));
  return state;
}
function turn(state,options) {
  const {tools}=createGifts({state,now,options});
  return (name,args={})=>{
    assert.equal(tools[name].enabled(),true,name);
    const before=structuredClone(state);
    const out=tools[name].execute(args);
    assert.deepEqual(state,before);
    return out;
  };
}
function commit(state,card,id) {
  const {type,payload}=(card.steps?.[0]??card).action;
  return M.apply(state,{id,type,...payload},now,T.ZONE);
}
function context(draft,status) {
  const {type}=(draft.steps?.[0]??draft).action;
  return {draft,draftStatus:{actions:[{type,index:0,status}]}};
}
const quote={name:'足球',quantity:2,purpose:'quote_only'};
function proposal(state,purpose='direct',extra={}) {
  const call=turn(state);
  const {observation}=call('quote',{...quote,purpose,...extra});
  const next=purpose==='direct'?'prepare_direct':'prepare_request';
  assert.equal(observation.next,next);
  return call(next).result;
}

test('quotes check quantity, available points, date and family before offering any draft',()=>{
  const state=family();
  const read=args=>turn(state)('quote',{...quote,...args}).result;
  assert.match(read({}).answer,/每件 8 分，共 16 分。当前可用 23 分。够换/);
  assert.match(read({quantity:3,purpose:'submit_for_approval'}).answer,/共 24 分.*还差 1 分/);
  assert.match(read({name:'蛋糕',quantity:1}).answer,/积分足够.*周五.*周末/);
  assert.match(read({purpose:'direct',unitPoints:5}).question,/5 分.*8 分.*16 分/);
  assert.match(read({purpose:'direct',statedTotal:10}).question,/10 分.*16 分/);
  assert.match(read({name:'蓝色望远镜'}).question,/当前家庭查不到/);
  assert.equal(read({quantity:Number.MAX_SAFE_INTEGER}).kind,'clarify');
});

test('choose a specific price among duplicate names, never a default candidate',()=>{
  const state=family();
  state.rewards.push({...state.rewards[0],id:'premium',points:10});
  const {result}=turn(state)('quote',{...quote,quantity:1,purpose:'submit_for_approval'});
  assert.match(result.question,/8 分.*10 分/);
  const card=proposal(state,'submit_for_approval',{quantity:1,unitPoints:10});
  assert.deepEqual(card.action.payload,{rewardId:'premium',quantity:1});
  state.rewards.push({...state.rewards.at(-1),id:'other'});
  assert.equal(turn(state)('quote',{...quote,unitPoints:10}).result.kind,'clarify');
});

test('approval quotes original and current total, direct debit rejects a stale price',()=>{
  const state=family();
  const direct=proposal(state);
  const saved=commit(state,proposal(state,'submit_for_approval'),'request');
  saved.rewards[0].points=9;
  assert.throws(()=>commit(saved,direct,'stale'),/价格已变化/);
  assert.equal(M.totals(saved).available,23);
  assert.match(turn(saved)('quote',quote).result.answer,/共 18 分/);
  const call=turn(saved);
  call('inspect_request',{name:'足球'});
  const card=call('prepare_approval').result;
  assert.match(card.summary,/申请时共 16 分.*扣 18 分/);
  assert.equal(T.normalizeAction(card.action,saved,now).summary,card.summary);
  assert.equal(M.totals(commit(saved,card,'approval')).available,5);
});

test('renamed gifts cannot be approved by agent, legacy tool or restored action, but can be cancelled',()=>{
  const state=family();
  const saved=commit(state,proposal(state,'submit_for_approval'),'request');
  const requestId=saved.requests[0].id;
  saved.rewards[0].name='篮球';
  const call=turn(saved);
  for (const result of [
    call('inspect_request',{name:'足球'}).result,
    createGifts({state:saved,now}).guardLegacy('draft_redemption_approval',{requestId}).result,
    T.normalizeAction({type:'redemption.approve',payload:{requestId,expectedPoints:16}},saved,now)
  ]) {
    assert.equal(result.kind,'clarify');
    assert.match(result.question,/礼品已变化/);
  }
  const cancel=call('inspect_request',{name:'足球',operation:'cancel'}).result;
  assert.equal(commit(saved,cancel,'cancel').requests[0].status,'cancelled');
});

test('replacement warns before confirmation, cancellation targets the actual pending record',()=>{
  const state=family();
  const saved=commit(state,proposal(state,'submit_for_approval',{name:'书',quantity:1}),'book');
  const draft=proposal(saved,'submit_for_approval');
  assert.match(draft.summary,/提交后会取消.*书/);
  assert.equal(saved.requests[0].status,'pending');
  const replaced=commit(saved,draft,'ball');
  assert.deepEqual(replaced.requests.map(row=>row.status),['cancelled','pending']);
  assert.match(proposal(replaced,'submit_for_approval').summary,/沿用原记录/);
  const cancel=turn(replaced)('inspect_request',{name:'足球',operation:'cancel'}).result;
  assert.match(cancel.summary,/足球 × 2/);
  assert.equal(cancel.action.payload.requestId,replaced.requests[1].id);
  const cancelled=commit(replaced,cancel,'cancel');
  assert.equal(cancelled.requests[1].status,'cancelled');
  assert.equal(M.totals(cancelled).available,23);
});

test('new named direct gift requires a confirmed integral unit price',()=>{
  const state=family();
  const args={...quote,purpose:'direct',name:'画笔'};
  assert.equal(turn(state)('quote',args).result.kind,'clarify');
  assert.equal(turn(state)('quote',{...args,statedTotal:5}).result.kind,'clarify');
  assert.equal(turn(state)('quote',{...args,statedTotal:6}).result.kind,'clarify');
  const create=totalPoints=>turn(state)('draft_new_gift_redemption',{rewardName:'画笔',quantity:2,totalPoints}).result;
  assert.equal(create(5).kind,'clarify');
  const fresh=create(6);
  assert.match(fresh.summary,/新增礼品.*画笔/);
  assert.equal(commit(state,fresh,'brush').rewards.at(-1).points,3);
});

test('legacy request and direct cards preserve selected IDs and coexist with other operations',()=>{
  const state=family();
  state.rewards.push({...state.rewards[0],id:'premium',points:10});
  const saved=commit(state,proposal(state,'submit_for_approval',{name:'书',quantity:1}),'book');
  const {guardLegacy,nextTool}=createGifts({state:saved,now});
  assert.equal(guardLegacy('read_balance',{}),undefined);
  const apply=guardLegacy('draft_redemption_request',{rewardId:'premium'}).result;
  assert.deepEqual(apply.action.payload,{rewardId:'premium'});
  assert.match(apply.summary,/10 分.*取消.*书/);
  const direct=args=>guardLegacy('draft_direct_redemption',args).result;
  assert.match(direct({rewardName:'足球',quantity:1}).question,/同名.*8 分.*10 分/);
  assert.match(direct({rewardId:'ball',quantity:2,totalPoints:10}).question,/16 分.*10 分/);
  const spend=direct({rewardId:'ball',quantity:2,totalPoints:16});
  assert.deepEqual(spend.action.payload,{rewardId:'ball',quantity:2,expectedPoints:16});
  const combined=T.joinSteps([apply,spend,T.executeTool('read_balance',{after:[1]},saved,now)]);
  assert.deepEqual(combined.steps.map(row=>row.kind),['action','action','answer']);
  assert.deepEqual(combined.steps[2].after,[1]);
  assert.equal(nextTool(),undefined);
});

test('legacy approval and cancellation check the selected receipt without arming a provider step',()=>{
  const state=family();
  const draft=proposal(state,'submit_for_approval');
  const saved=commit(state,draft,'request');
  const [record]=saved.requests;
  saved.rewards[0].points=9;
  const args={requestId:record.id};
  const options=context({...draft,receipt:{record}},'committed');
  const {guardLegacy,nextTool}=createGifts({state:saved,now,options});
  const card=guardLegacy('draft_redemption_approval',args).result;
  assert.deepEqual(card.action.payload,{...args,expectedPoints:18});
  assert.match(card.summary,/足球 × 2.*16 分.*18 分/);
  assert.match(guardLegacy('draft_redemption_cancel',args).result.summary,/足球 × 2.*16 分/);
  for (const name of ['draft_redemption_approval','draft_redemption_cancel']) {
    assert.equal(guardLegacy(name,{requestId:'unknown'}).result.kind,'clarify');
    const stale=context({...draft,receipt:{record:{...record,quantity:1}}},'committed');
    assert.equal(createGifts({state:saved,now,options:stale}).guardLegacy(name,args).result.kind,'clarify');
  }
  assert.equal(nextTool(),undefined);
  assert.equal(saved.requests[0].status,'pending');
});

for (const [name,points] of [['篮球',8],['足球',9],['篮球',9]]) {
  test('a new request replaces a changed gift snapshot: '+name+' @ '+points,()=>{
    const original=proposal(family(),'submit_for_approval');
    const saved=commit(family(),original,'original');
    const changed=M.apply(saved,{id:'edit',type:'reward.save',reward:{id:'ball',name,points}},now,T.ZONE);
    const old={...original,receipt:{record:saved.requests[0]}};
    if (name!=='足球') {
      assert.equal(turn(changed,context(old,'committed'))('inspect_request',{source:'receipt'}).result.kind,'clarify');
    }
    const draft=proposal(changed,'submit_for_approval',{name});
    const next=commit(changed,draft,'next');
    assert.deepEqual(next.requests.map(r=>[r.name,r.points,r.status]),[['足球',16,'cancelled'],[name,2*points,'pending']]);
    assert.match(draft.summary,/提交后会取消.*足球/);
    assert.doesNotMatch(draft.summary,/沿用原记录/);
    assert.equal(turn(next,context(old,'committed'))('inspect_request',{source:'receipt'}).result.kind,'clarify');
    assert.equal(M.totals(next).available,23);
  });
}
