'use strict';
process.env.TZ='Asia/Shanghai';
const test=require('node:test');
const assert=require('node:assert/strict');
const M=require('../model.js');
const T=require('../assistant-tools.cjs');
const {createAssistantService}=require('./assistant-fixture.cjs');
const now=new Date('2026-11-22T09:00:00+08:00');
const seed=()=>M.createSeed(now);

// Fixtures specify the model response independently of the input. Verify the
// original utterance and history reach the provider before checking the draft.
function tools(calls) {
  const tool_calls=calls.map(([name,args],index)=>({
    id:'gift-'+index,type:'function',function:{name,arguments:JSON.stringify(args)}
  }));
  return {
    async chat(text,state,date,options={}) {
      const inputs=[], before=JSON.stringify(state);
      const service=createAssistantService({apiKey:'test-key',chatEnabled:true,fetch:async (_url,request)=>{
        inputs.push(JSON.parse(JSON.parse(request.body).messages.at(-1).content));
        return Response.json({choices:[{message:{tool_calls}}]});
      }});
      let result;
      try {
        result=await service.chat(text,state,date,options);
      } finally {
        assert.equal(inputs.length,1,text);
        assert.equal(inputs[0].instruction,text);
        assert.equal(JSON.stringify(state),before,text);
      }
      const [input]=inputs;
      assert.deepEqual(input.messages,(options.messages||[]).filter(row=>row.text).map(({role,text})=>({role,text})));
      if (options.draftStatus) assert.deepEqual(input.draftStatus,options.draftStatus);
      if (options.draft?.kind==='action') assert.deepEqual(input.draft.action,options.draft.action);
      if (options.context) assert.equal(input.context.targetId,options.context.targetId);
      assert.equal(result.source,'model',text);
      return result;
    }
  };
}
const read=(rewardId,quantity)=>tools([['read_rewards',{rewardId,quantity}]]);
const requestGift=(rewardId,quantity)=>tools([['draft_redemption_request',{rewardId,quantity}]]);
const redeem=(rewardName,quantity,totalPoints)=>tools([['draft_direct_redemption',{rewardName,quantity,totalPoints}]]);
const newGift=(rewardName,quantity,totalPoints)=>tools([['draft_new_gift_redemption',{rewardName,quantity,totalPoints}]]);
const listGift=(name,points,id)=>tools([['draft_reward',{name,points,id}]]);
const clarify=(question='请确认礼品名称和数量。')=>tools([['ask_clarification',{question}]]);
const replyWith=message=>tools([['respond_conversation',{message}]]);
function types(result) { return (result.kind==='steps'?result.steps:[result]).filter(row=>row.kind==='action').map(row=>row.action.type); }

test('model: reward queries use availability and never propose redemption for only-check requests',async()=>{
  const state=seed(),before=JSON.stringify(state),service=read('reward-burger');
  const result=await service.chat('只查不兑，看看够不够换汉堡',state,now);
  assert.equal(result.kind,'answer'); assert.equal(result.data.rows.length,1); assert.equal(result.data.rows[0].id,'reward-burger');
  assert.equal(result.data.rows[0].allowed,true); assert.deepEqual(types(result),[]);
  const weekday=await service.chat('只查不兑，看看够不够换汉堡',state,new Date('2026-11-23T09:00:00+08:00'));
  assert.equal(weekday.data.rows[0].allowed,false); assert.match(weekday.answer,/周六|周日/);
  const selected=await read('reward-trip').chat('选定礼品还差多少分',state,now,{context:{form:'reward',targetId:'reward-trip'}});
  assert.equal(selected.data.rows[0].gap,92);
  assert.equal(JSON.stringify(state),before);
});
test('redemption commands prepare one exact gift and total from the model fields',async()=>{
  const state=seed(), before=JSON.stringify(state);
  for (const other of [tools([['read_rewards',{}]]),replyWith('积分够了，可以申请。')]) {
    assert.deepEqual(types(await other.chat('兑换书扣1分',state,now)),[]);
  }
  const fresh=await newGift('书',1,1).chat('新增并兑换书扣1分',state,now);
  assert.deepEqual(fresh.action,{type:'reward.redeem',payload:{rewardName:'书',quantity:1,expectedPoints:1}});
  assert.match(fresh.summary,/新增.*书/);
  const catalog=M.apply(state,{id:'family-book',type:'reward.save',reward:{name:'书',points:1}},now);
  for (const text of ['兑换书两本，减2分。','帮我兑换两本书，共扣两分','兑换书２本','兑换书两本每本扣1分','兑换书，两本，每本1分','兑换书两本每本1分共扣2分']) {
    const result=await redeem('书',2,2).chat(text,catalog,now);
    assert.deepEqual(result.action,{type:'reward.redeem',payload:{rewardId:'reward-family-book',quantity:2,expectedPoints:2}},text);
    assert.match(result.summary,/书.*2.*2 分/);
  }
  const longer=await newGift('故事书',1,3).chat('新增并兑换故事书扣3分',catalog,now);
  assert.deepEqual(longer.action,{type:'reward.redeem',payload:{rewardName:'故事书',quantity:1,expectedPoints:3}});
  assert.equal(catalog.rewards.filter(row=>row.name==='书').length,1);
  assert.equal(JSON.stringify(state),before);
});
test('redemption continuation recovers the last command after an eligibility response and respects its card and receipt',async()=>{
  const state=M.apply(seed(),{id:'family-book',type:'reward.save',reward:{name:'书',points:1}},now);
  const prior={role:'user',text:'兑换书两本，减2分。'}, read=T.executeTool('read_rewards',{rewardId:'reward-family-book'},state,now);
  const result=await redeem('书',2,2).chat('申请',state,now,{messages:[prior,{role:'assistant',text:read.answer,result:read}]});
  assert.deepEqual(result.action,{type:'reward.redeem',payload:{rewardId:'reward-family-book',quantity:2,expectedPoints:2}});
  for (const status of ['pending','committed']) {
    const again=await replyWith(status==='pending'?'请核对确认卡。':'已办理兑换。').chat('申请',state,now,{messages:[prior,{role:'assistant',text:result.summary,result,committed:status==='committed'}],draft:result,
      draftStatus:{actions:[{index:0,type:'reward.redeem',status}]}});
    assert.deepEqual(types(again),[]); assert.match(again.answer,status==='pending'?/核对|确认卡/:/已.*兑换|已办理/);
  }
  const question={role:'user',text:'能兑换书吗？'};
  const ordinary=await requestGift('reward-family-book').chat('申请',state,now,{messages:[question,{role:'assistant',text:read.answer,result:read}]});
  assert.deepEqual(ordinary.action,{type:'redemption.request',payload:{rewardId:'reward-family-book'}});
  const unrelated=await clarify().chat('申请',state,now,{messages:[prior,{role:'assistant',result:read}, {role:'user',text:'本周加了几分？'}]});
  assert.deepEqual(types(unrelated),[]);
});
test('redemption drafts clarify conflicting amounts, ambiguous names and missing prices without offering a debit',async()=>{
  const state=M.apply(seed(),{id:'plain-book',type:'reward.save',reward:{name:'书',points:1}},now);
  for (const text of ['兑换书两本，减3分','兑换水彩笔两盒','兑换贴纸三张，扣2分','兑换书0本，扣1分','兑换书0.5本，扣1分','兑换书，减-1分','兑换书和铅笔各一件，扣5分','兑换书2至4本扣4分','兑换书3～5本扣5分','兑换书两本每本1分共扣4分']) {
    const result=await clarify().chat(text,state,now);
    assert.equal(result.kind,'clarify',text); assert.deepEqual(types(result),[]);
  }
  const duplicate=M.apply(state,{id:'other-book',type:'reward.save',reward:{name:'书',points:2}},now);
  assert.match((await redeem('书',1,1).chat('兑换书扣1分',duplicate,now)).question,/同名|多个/);
  for (const text of ['能兑换书吗？','不要兑换书扣1分','别帮我兑换书扣1分','兑换书没有扣1分','兑换书两本，减2分吗？','如果兑换书两本，扣2分够吗？']) {
    const result=await replyWith('没有办理兑换。').chat(text,state,now);
    assert.deepEqual(types(result),[],text);
  }
  assert.deepEqual((await requestGift('reward-plain-book').chat('申请兑换书',state,now)).action,{type:'redemption.request',payload:{rewardId:'reward-plain-book'}});
});

test('invalid model quantities and prices fail without constructing a replacement draft',async()=>{
  const state=M.apply(seed(),{id:'book',type:'reward.save',reward:{name:'书',points:1}},now);
  for (const service of [read('reward-book',-1),requestGift('reward-book',0),redeem('书',0.5,1),redeem('书',1,-1)]) {
    await assert.rejects(service.chat('兑换书两本，减2分。',state,now),/ASSISTANT_UNAVAILABLE/);
  }
});

test('the same sentence follows the model quantity and tool without local correction',async()=>{
  const state=M.apply(seed(),{id:'batch-book',type:'reward.save',reward:{name:'书',points:2}},now);
  const text='我家孩子想用手里的积分换两本书，你帮我算算够不够？';
  const result=await read('reward-batch-book',2).chat(text,state,now);
  assert.equal(result.query.quantity,2);
  assert.deepEqual(result.data.rows.map(row=>row.totalPoints),[4]);
  assert.deepEqual(types(result),[]);
  const single=await read('reward-batch-book',1).chat(text,state,now);
  assert.equal(single.query.quantity,1);
  assert.equal(single.data.rows[0].points,2);
  const request=await requestGift('reward-batch-book',1).chat(text,state,now);
  assert.deepEqual(request.action,{type:'redemption.request',payload:{rewardId:'reward-batch-book',quantity:1}});
  const direct=await redeem('书',1,2).chat(text,state,now);
  assert.deepEqual(direct.action,{type:'reward.redeem',payload:{rewardId:'reward-batch-book',quantity:1,expectedPoints:2}});
});

for (const [name,questions] of [
  ['玩具车',['还要两次打卡才够吗？','买两本书后还够吗？','两次打卡够不够？','能换两本书吗？']],
  ['牛奶',['两箱能换吗？','现在两箱可以换吗？','能换两箱吗？','两箱还是一瓶能换？']]
]) {
  test('gift inquiry requires an attributable count for '+name,async()=>{
    const state=M.apply(seed(),{id:'gift',type:'reward.save',reward:{name,points:7}},now);
    for (const question of questions) {
      const text='我想兑换'+name+'，'+question;
      assert.equal((await clarify().chat(text,state,now)).kind,'clarify',text);
    }
  });
}

const questions=[
  ...['牛奶买两瓶','画册要三本','饼干拿2包','文具换两个','积木共２套'].flatMap(subject=>
    ['送给弟弟后还够吗？','分给弟弟和妹妹，够吗？','4分，还够吗？',' ４ 个积分，够吗？','还差几分？'].map(tail=>[subject+tail,0])),
  ['买两瓶送给弟弟后还够吗？',0],['买两瓶，4分，够吗？',0],['两辆还差多少个积分？',2],
  ['苹果要两个，够吗？',0],['牛奶买两瓶，还够吗？',0],['牛奶，买两瓶，还够吗？',0],
  ['够吗？',1],['两辆还差多少积分？',2],['两辆要花多少积分？',2],
  ['两个送给弟弟的同学买饮料后还够吗？',0],['两瓶4分，还够吗？',0],['牛奶能换×2吗？',0],
  ['两辆还差几分？',2],['两辆够不够积分？',2],['两辆够不够积分吗还差几分？',2],
  ['两辆送给弟弟后还够吗？',2],['两辆一共多少钱？',2],['我有14个积分够换两辆吗？',2],
  ['买两瓶能量饮料后还够吗？',0],['买两个不倒翁后还够吗？',0],['两分钟能换吗？',0],['两个分类够吗？',0],
  ['两个分给弟弟和妹妹，够吗？',2],['两辆要几分？',2],['两辆还够吗？',2],['两辆现在能换吗？',2],
  ['2，够吗？',0],['我有14分够换两辆吗？',2],['两辆够吗我现在可以申请吗？',2],
  ['我有14分，够换两辆吗？',2],['两个积分够吗？',1]
].map(([question,quantity])=>['我想兑换玩具车，'+question,quantity]);
for (const [text,quantity] of [
  ...questions,
  ['买两箱牛奶后，我想兑换玩具车，够吗？',0],
  ['牛奶要两个分给弟弟后我想兑换玩具车，还够吗？',0],
  ['买两瓶牛奶后，我想兑换玩具车，还够吗？',0],
  ['牛奶买两瓶4分后，我想兑换玩具车，积分还够吗？',0],
  ['牛奶买一瓶后，我想兑换两辆玩具车，够吗？',2],
  ['我想兑换玩具车，够吗？',1],
]) {
  test('gift model quote and application: '+text,async()=>{
    const state=M.apply(seed(),{id:'car',type:'reward.save',reward:{name:'玩具车',points:7}},now);
    const quote=quantity?read('reward-car',quantity):clarify();
    const apply=quantity?requestGift('reward-car',quantity):clarify();
    const result=await quote.chat(text,state,now);
    const next=await apply.chat('申请',state,now,{messages:[{role:'user',text},{role:'assistant',result,text:result.answer||result.question}]});
    if (!quantity) {
      assert.equal(result.kind,'clarify');
      assert.equal(next.kind,'clarify');
      return;
    }
    assert.equal(result.kind,'answer');
    assert.equal(result.query.quantity,quantity);
    const [row]=result.data.rows;
    assert.equal(row.totalPoints??row.points,7*quantity);
    assert.deepEqual(next.action,{type:'redemption.request',payload:{rewardId:'reward-car',quantity}});
  });
}

test('an older quote cannot authorize a count that conflicts with the original question',async()=>{
  const state=M.apply(seed(),{id:'car',type:'reward.save',reward:{name:'玩具车',points:7}},now);
  const result=await read('reward-car',2).chat('我想兑换玩具车，两辆要几分？',state,now);
  assert.equal(result.query.quantity,2);
  for (const text of ['我想兑换玩具车，牛奶买两瓶送给弟弟后还够吗？','我想兑换玩具车，一辆够吗？','我想兑换玩具车，够吗？']) {
    const next=await clarify().chat('申请',state,now,{messages:[{role:'user',text},{role:'assistant',result,text:result.answer}]});
    assert.equal(next.kind,'clarify',text);
  }
});

test('gift inquiries distinguish a requested count from points and unrelated quantities',async()=>{
  const state=M.apply(seed(),{id:'car',type:'reward.save',reward:{name:'玩具车',points:7}},now);
  for (const text of ['我想兑换玩具车，我有两个孩子，够吗？','我想兑换玩具车，我再做两次家务就够吗？','我想兑换玩具车，现在能换两乘吗？',
    '玩具车我能换2.5辆吗？','玩具车我能换-2辆吗','玩具车我能换２．５辆吗？','玩具车我能换负两辆吗？']) {
    assert.equal((await clarify().chat(text,state,now)).kind,'clarify',text);
  }
  for (const text of ['我想兑换玩具车，我有14个积分，够换两辆吗？','我想兑换玩具车，能换×2，够吗？','玩具车我能换×2吗？','玩具车能换（两辆）吗？']) {
    assert.equal((await read('reward-car',2).chat(text,state,now)).query.quantity,2,text);
  }
});

test('spoken totals bind to the entire catalog name before checking the debit',async()=>{
  const state=M.apply(seed(),{id:'ball',type:'reward.save',reward:{name:'足球',points:8}},now);
  const expected={type:'reward.redeem',payload:{rewardId:'reward-ball',quantity:2,expectedPoints:16}};
  for (const label of ['总共','一共','共','合计','总计','共计','总价为','总共需要扣除','总共需扣','总共：','一共要','共计花费','一共需花费']) {
    const text='兑换两个足球'+label;
    const wrong=await redeem('足球',2,10).chat(text+'10分',state,now);
    assert.equal(wrong.kind,'clarify',text);
    assert.match(wrong.question,/「足球」.*16 分.*10 分/,text);
    assert.deepEqual((await redeem('足球',2,16).chat(text+'16分',state,now)).action,expected,text);
  }
  for (const text of ['兑换足球两个，一共十个积分','兑换「足球」×2 总共 １０ 分','兑换两个足球每个8分总共10分']) {
    assert.equal((await redeem('足球',2,10).chat(text,state,now)).kind,'clarify',text);
  }
  assert.deepEqual((await newGift('足球总',2,10).chat('新增并兑换两个「足球总」共10分',state,now)).action,
    {type:'reward.redeem',payload:{rewardName:'足球总',quantity:2,expectedPoints:10}});
});

test('incomplete price phrases cannot create a gift extending a catalog name',async()=>{
  let state=M.apply(seed(),{id:'ball',type:'reward.save',reward:{name:'足球',points:8}},now);
  for (const tail of ['这次总共只扣10分','本次合计再扣10分','加一起扣10分','总共只扣10分','总共再扣10分','合起来扣10分','总共得扣10分','总 共10分','总共花掉10分','总共10分吧','单价只扣5分','每个只扣5分']) {
    const text='兑换两个足球'+tail;
    const result=await redeem('足球',2,10).chat(text,state,now);
    assert.equal(result.kind,'clarify',text);
    assert.equal(result.giftPrice,undefined,text);
    assert.deepEqual(types(await clarify().chat('5分',state,now,{messages:recordedGiftTurn(text,result)})),[],text);
  }
  const compound=tools([['draft_direct_redemption',{rewardName:'足球',quantity:2,totalPoints:10}],['read_balance',{}]]);
  const reply=await compound.chat('兑换两个足球总共只扣10分，然后查余额',state,now);
  assert.equal(reply.source,'model');
  assert.deepEqual(types(reply),[]);
  assert.equal(reply.steps[0].kind,'clarify');
  assert.equal(reply.steps[1].query.type,'balance');
  for (const [text,rewardName] of [['兑换两个足球鞋扣10分','足球鞋'],['兑换两个「足球总共只」扣10分','足球总共只']]) {
    assert.equal((await redeem(rewardName,2,10).chat(text,state,now)).kind,'clarify',text);
    assert.deepEqual((await newGift(rewardName,2,10).chat('新增并'+text,state,now)).action.payload,{rewardName,quantity:2,expectedPoints:10},text);
  }
  state=M.apply(state,{id:'literal',type:'reward.save',reward:{name:'足球总共只',points:5}},now);
  assert.deepEqual((await redeem('足球总共只',2,10).chat('兑换两个足球总共只扣10分',state,now)).action.payload,
    {rewardId:'reward-literal',quantity:2,expectedPoints:10});
});

test('a conflicting model quote blocks its dependent balance query',async()=>{
  const state=M.apply(seed(),{id:'ball',type:'reward.save',reward:{name:'足球',points:8}},now);
  for (const totalPoints of [10,16]) {
    const service=tools([['draft_direct_redemption',{rewardName:'足球',quantity:2,totalPoints}],['read_balance',{after:[0]}]]);
    const result=await service.chat('兑换两个足球总共'+totalPoints+'分，然后查余额',state,now);
    assert.equal(result.source,'model');
    if (totalPoints===10) {
      assert.deepEqual(result.steps.map(row=>row.kind),['clarify','clarify']);
      assert.match(result.steps[0].question,/16 分/);
      assert.deepEqual(types(result),[]);
    } else {
      assert.deepEqual(result.steps[0].action.payload,{rewardId:'reward-ball',quantity:2,expectedPoints:16});
    }
  }
});

test('catalog checks use the model quantity across purchase notations',async()=>{
  const state=M.apply(seed(),{id:'car',type:'reward.save',reward:{name:'玩具车',points:7}},now);
  for (const mark of ['×2','＊２','（两辆）','(2辆)',' x 2']) {
    const giftName='玩具车'+mark;
    for (const totalPoints of [10,14]) {
      const service=tools([['draft_direct_redemption',{rewardName:'玩具车',quantity:2,totalPoints}],['read_balance',{after:[0]}]]);
      const result=await service.chat('兑换'+giftName+'，扣'+totalPoints+'分，然后查余额',state,now);
      if (totalPoints===10) {
        assert.deepEqual(result.steps.map(row=>row.kind),['clarify','clarify']);
        assert.deepEqual(types(result),[]);
        assert.match(result.steps[0].question,/14 分/);
      } else {
        assert.deepEqual(result.steps[0].action,{type:'reward.redeem',payload:{rewardId:'reward-car',quantity:2,expectedPoints:14}});
        assert.deepEqual(result.steps[1].after,[0]);
      }
    }
  }
  for (const giftName of ['玩具车×0','玩具车×-2','玩具车×1.5','玩具车×2×2','两辆玩具车×3','玩具车×','玩具车×2到3']) {
    assert.deepEqual(types(await clarify().chat('兑换'+giftName+'扣21分',state,now)),[],giftName);
  }
});

test('compound gift actions and dependent reads keep the model order',async()=>{
  let state=M.apply(seed(),{id:'car',type:'reward.save',reward:{name:'玩具车',points:7}},now);
  state=M.apply(state,{id:'blocks',type:'reward.save',reward:{name:'积木X2',points:8}},now);
  const apply=['draft_redemption_request',{rewardId:'reward-car'}];
  const spend=['draft_direct_redemption',{rewardId:'reward-blocks'}];
  const text='申请兑换玩具车，然后直接兑换积木X2扣8分';
  const ordered=await tools([apply,spend]).chat(text,state,now);
  assert.deepEqual(ordered.steps.map(step=>[step.action.type,step.action.payload.rewardId]),
    [['redemption.request','reward-car'],['reward.redeem','reward-blocks']]);
  const reversed=await tools([spend,apply]).chat(text,state,now);
  assert.deepEqual(reversed.steps.map(step=>step.action),ordered.steps.map(step=>step.action).reverse());
  const direct=['draft_direct_redemption',{rewardId:'reward-car',totalPoints:7}];
  for (const [instruction,name,query] of [
    ['直接兑换玩具车扣7分，然后查余额','read_balance','balance'],
    ['兑换玩具车扣7分，然后查余额','read_balance','balance'],
    ['兑换玩具车扣7分，然后查看积分明细','read_ledger','ledger']
  ]) {
    const result=await tools([direct,[name,{after:[0]}]]).chat(instruction,state,now);
    assert.deepEqual(types(result),['reward.redeem']);
    assert.equal(result.steps[1].query.type,query);
    assert.deepEqual(result.steps[1].after,[0]);
  }
  const clarifyOnly=tools([['ask_clarification',{question:'请问要兑换哪一辆车？'}]]);
  assert.equal((await clarifyOnly.chat('兑换玩具车扣7分，然后查余额',state,now)).question,'请问要兑换哪一辆车？');
});

test('the provider receives the committed gift index before offering a repeat purchase',async()=>{
  const state=M.apply(seed(),{id:'car',type:'reward.save',reward:{name:'玩具车',points:7}},now);
  const text='兑换玩具车扣7分', gift=await redeem('玩具车',1,7).chat(text,state,now);
  const compound={kind:'steps',summary:'加分、兑换玩具车',steps:[{kind:'action',action:{type:'points.add',payload:{name:'阅读',points:1}}},gift]};
  for (const [indexes,expected] of [[[0],'action'],[[1],'answer']]) {
    const messages=recordedGiftTurn('先加分再兑换',compound);
    messages[1].committedIndexes=indexes;
    const draftStatus={actions:compound.steps.map(({action},index)=>({
      index,type:action.type,status:indexes.includes(index)?'committed':'pending'
    }))};
    const model=expected==='action'?redeem('玩具车',1,7):replyWith('礼品已兑换，是否再来一单？');
    const reply=await model.chat(text,state,now,{messages,draft:compound,draftStatus});
    assert.equal(reply.kind,expected);
    if (expected==='answer') {
      assert.match(reply.answer,/礼品已兑换/);
      const next=await redeem('玩具车',1,7).chat('再来一单',state,now,{messages:[...messages,...recordedGiftTurn(text,reply)]});
      assert.deepEqual(next.action,gift.action);
    }
  }
});

test('unlisted numeric gift names keep the explicit count and full name',async()=>{
  const service=newGift('三体',1,3),state=seed();
  for (const text of ['兑换一本三体扣3分','兑换三体一本扣3分','兑换三体扣3分']) {
    assert.deepEqual((await service.chat('新增并'+text,state,now)).action,
      {type:'reward.redeem',payload:{rewardName:'三体',quantity:1,expectedPoints:3}},text);
  }
});

test('receipt matching keeps different gifts, quantities and explicit second purchases available',async()=>{
  let state=M.apply(seed(),{id:'single-book',type:'reward.save',reward:{name:'书',points:2}},now);
  const first='2分兑换书',card=await redeem('书',1,2).chat(first,state,now);
  state=M.apply(state,{id:'one-book',type:card.action.type,...card.action.payload},now);
  const options={messages:recordedGiftTurn(first,card,true)};
  for (const [text,name,total,quantity,operation=redeem] of [['再来一次','书',2,1],['再来一次，兑换书扣2分','书',2,1],['兑换两本书扣4分','书',4,2],['新增并兑换一支笔扣2分','笔',2,1,newGift]]) {
    const result=await operation(name,quantity,total).chat(text,state,now,options);
    assert.equal(result.action?.type,'reward.redeem',text);
    assert.equal(result.action.payload.expectedPoints,total,text);
    assert.equal(result.action.payload.quantity,quantity,text);
  }
  const conflict=await redeem('书',1,3).chat('兑换书扣3分',state,now,options);
  assert.match(conflict.question,/核对/);
  assert.equal((await requestGift('reward-single-book').chat('申请兑换书',state,now,options)).action?.type,'redemption.request');
});

function recordedGiftTurn(text, result, committed = false) {
  return [
    {role:'user',text},
    {role:'assistant',text:result.summary || result.question || result.answer,result,...(committed ? {committed:true} : {})}
  ];
}

function assertGiftPriceQuestion(result, name) {
  assert.deepEqual(types(result), [], JSON.stringify(result));
  assert.ok(result.question?.includes(name), JSON.stringify(result));
  assert.match(result.question, /价格|单价|定价|几分|多少.*分/);
}

function assertGiftSetting(result, name, points) {
  assert.equal(result.kind, 'action', JSON.stringify(result));
  assert.equal(result.action.type, 'reward.save');
  assert.equal(result.action.payload.reward.name, name);
  assert.equal(result.action.payload.reward.points, points);
}

test('gift dialogue: a quoted exchange still offers the exact unlisted ruler set after a catalog miss', async () => {
  const state = M.apply(seed(), {id:'short-ruler',type:'reward.save',reward:{name:'尺子',points:2}}, now);
  const before = JSON.stringify(state);
  const first = '新增并兑换尺子套装扣5分。', retry = '新增尺子套装并用5分兑换。';
  const action = {type:'reward.redeem',payload:{rewardName:'尺子套装',quantity:1,expectedPoints:5}};
  const card = await newGift('尺子套装',1,5).chat(first, state, now);
  assert.deepEqual(card.action, action);
  const oldReply = {kind:'clarify',question:'没有找到尺子套装，请先添加礼品。'};
  const recovered = await newGift('尺子套装',1,5).chat(retry, state, now, {messages:recordedGiftTurn(first, oldReply)});
  assert.deepEqual(recovered.action, action, JSON.stringify(recovered));
  const repeated = await replyWith('请核对确认卡片。').chat(retry, state, now, {messages:recordedGiftTurn(first, card),draft:card});
  assert.deepEqual(types(repeated),[]);
  assert.match(repeated.answer,/核对|确认|卡片/);
  assert.equal(JSON.stringify(state), before);
});

test('gift dialogue: explicitly listing the ruler set uses its own preceding quote without spending points', async () => {
  const state = seed(), before = JSON.stringify(state);
  const priced = '5分兑换尺子套装。';
  const history = recordedGiftTurn(priced, {kind:'clarify',question:'礼品列表里没有尺子套装。'});
  const listing = await listGift('尺子套装',5).chat('增加可兑换礼品，尺子套装。', state, now, {messages:history});
  assertGiftSetting(listing, '尺子套装', 5);
  const saved = M.apply(state, {id:'ruler-listing',type:listing.action.type,...listing.action.payload}, now);
  assert.deepEqual(M.totals(saved), M.totals(state));
  assert.deepEqual(saved.requests, state.requests);
  assert.deepEqual(saved.redemptions, state.redemptions);
  const different = await clarify('书的单价是多少分？').chat('增加兑换礼品书。', state, now, {messages:history});
  assertGiftPriceQuestion(different, '书');
  assert.equal(JSON.stringify(state), before);
});

test('gift dialogue: a catalog exchange offers an application, and 申请兑换 returns its card or receipt', async () => {
  const state = M.apply(seed(), {id:'ruler-set',type:'reward.save',reward:{name:'尺子套装',points:5}}, now);
  const before = JSON.stringify(state);
  const ask = '兑换尺子套装。', apply = '申请兑换';
  const expected = {type:'redemption.request',payload:{rewardId:'reward-ruler-set'}};
  const card = await requestGift('reward-ruler-set').chat(ask, state, now);
  assert.deepEqual(card.action, expected, JSON.stringify(card));
  const eligibility = T.executeTool('read_rewards', {rewardId:'reward-ruler-set'}, state, now);
  const fromOldReply = await requestGift('reward-ruler-set').chat(apply, state, now, {messages:recordedGiftTurn(ask, eligibility)});
  assert.deepEqual(fromOldReply.action, expected);
  const pending = await replyWith('请核对确认卡片。').chat(apply, state, now, {messages:recordedGiftTurn(ask, card),draft:card});
  assert.deepEqual(types(pending), []);
  assert.match(pending.answer, /核对|确认|卡片/);
  const requested = M.apply(state, {id:'ruler-request',type:card.action.type,...card.action.payload}, now);
  const receipt = await replyWith('申请已经提交。').chat(apply, requested, now, {messages:recordedGiftTurn(ask, card, true)});
  assert.deepEqual(types(receipt), []);
  assert.match(receipt.answer, /已.*(申请|提交|办理)|申请.*已/);
  assert.equal(requested.requests.filter(row => row.rewardId === 'reward-ruler-set').length, 1);
  assert.deepEqual(M.totals(requested), M.totals(state));
  assert.equal(JSON.stringify(state), before);
});

test('gift dialogue: asking for the book price and then explicitly adding it only prepares a catalog item', async () => {
  const state = seed(), before = JSON.stringify(state);
  const exchange = '兑换礼品书。', add = '增加兑换礼品书。';
  const price = await redeem('书',1).chat(exchange, state, now);
  assertGiftPriceQuestion(price, '书');
  assert.doesNotMatch(price.question, /[「“"]礼品书[」”"]/);
  const messages = recordedGiftTurn(exchange, price);
  const second = await clarify('书的单价是多少分？').chat(add, state, now, {messages});
  assertGiftPriceQuestion(second, '书');
  const listing = await listGift('书',1).chat('1积分一本', state, now, {messages:[...messages,...recordedGiftTurn(add, second)]});
  assertGiftSetting(listing, '书', 1);
  const saved = M.apply(state, {id:'book-listing',type:listing.action.type,...listing.action.payload}, now);
  assert.deepEqual(M.totals(saved), M.totals(state));
  assert.deepEqual(saved.requests, state.requests);
  assert.deepEqual(saved.redemptions, state.redemptions);
  assert.equal(JSON.stringify(state), before);
});

test('gift dialogue: the eraser price statement is a catalog setting, while asking about it spends nothing', async () => {
  const state = seed(), before = JSON.stringify(state);
  const result = await listGift('橡皮擦',1).chat('1分可以换一个橡皮擦。', state, now);
  assertGiftSetting(result, '橡皮擦', 1);
  const catalog = M.apply(state, {id:'eraser-listing',type:result.action.type,...result.action.payload}, now);
  const inquiry = await read('reward-eraser-listing').chat('1分可以换一个橡皮擦吗？', catalog, now);
  assert.deepEqual(types(inquiry), []);
  assert.equal(inquiry.query?.type, 'rewards');
  assert.deepEqual(inquiry.data.rows.map(row => [row.name,row.points,row.allowed]), [['橡皮擦',1,true]]);
  for (const text of ['5分兑换尺子套装吗？','不要用5分兑换尺子套装。']) {
    assert.deepEqual(types(await replyWith('未兑换礼品。').chat(text, state, now)), [], text);
  }
  assert.equal(JSON.stringify(state), before);
});

test('gift dialogue: applying after a two-book quote keeps the same two-point purchase', async () => {
  const state = M.apply(seed(), {id:'book',type:'reward.save',reward:{name:'书',points:1}}, now);
  const before = JSON.stringify(state);
  const ask = '兑换书两本，减2分。';
  const card = await redeem('书',2,2).chat(ask, state, now);
  assert.deepEqual(card.action, {type:'reward.redeem',payload:{rewardId:'reward-book',quantity:2,expectedPoints:2}});
  const pending = await replyWith('请核对确认卡片。').chat('申请', state, now, {messages:recordedGiftTurn(ask, card),draft:card});
  assert.deepEqual(types(pending), []);
  assert.match(pending.answer, /核对|确认|卡片/);
  const paid = M.apply(state, {id:'two-books',type:card.action.type,...card.action.payload}, now);
  const purchases = paid.redemptions.filter(row => row.rewardId === 'reward-book');
  assert.deepEqual(purchases.map(row => [row.quantity,row.points]), [[2,2]]);
  assert.equal(M.totals(paid).available, M.totals(state).available - 2);
  const receipt = await replyWith('已经兑换两本书。').chat('申请', paid, now, {messages:recordedGiftTurn(ask, card, true)});
  assert.deepEqual(types(receipt), []);
  assert.match(receipt.answer, /已.*(兑换|办理)/);
  assert.equal(JSON.stringify(state), before);
});

test('applying after an incorrect old card checks the actual quantity before directing the family to it',async()=>{
  const state=M.apply(seed(),{id:'book',type:'reward.save',reward:{name:'书',points:1}},now);
  const ask='兑换书两本，减2分。';
  const wrong=await redeem('书',1,1).chat('兑换书扣1分',state,now);
  const expected={type:'reward.redeem',payload:{rewardId:'reward-book',quantity:2,expectedPoints:2}};
  const messages=recordedGiftTurn(ask,wrong);
  for (const draft of [wrong,null]) {
    const result=await redeem('书',2,2).chat('申请',state,now,{messages,draft});
    assert.deepEqual(result.action,expected);
  }
  const committed=await replyWith('已兑换 1 本书。').chat('申请',state,now,{messages:recordedGiftTurn(ask,wrong,true),draft:null});
  assert.deepEqual(types(committed),[]);
  assert.match(committed.answer,/1/);
});

test('gift follow-ups recognize a price question or an eligibility tool result saved by older versions',async()=>{
  const state=seed();
  const ask={kind:'clarify',question:'这个礼品多少积分？'};
  const listing=await listGift('拼图',1).chat('1积分一本',state,now,{messages:recordedGiftTurn('增加兑换礼品拼图',ask)});
  assertGiftSetting(listing,'拼图',1);
  const book=await newGift('书',1,1).chat('新增并兑换，1积分一本',state,now,{messages:recordedGiftTurn('兑换礼品书',ask)});
  assert.deepEqual(book.action,{type:'reward.redeem',payload:{rewardName:'书',quantity:1,expectedPoints:1}});
  const read=T.executeTool('read_rewards',{rewardId:'reward-burger'},state,now);
  const oldReply=T.joinSteps([read,{kind:'answer',answer:'可以核对这项礼品。'}]);
  const request=await requestGift('reward-burger').chat('申请兑换',state,now,{messages:recordedGiftTurn('能兑换汉堡吗？',oldReply)});
  assert.deepEqual(request.action,{type:'redemption.request',payload:{rewardId:'reward-burger'}});
});

test('gift price replies stay with the open question, and listing a price preserves an existing gift',async()=>{
  const state=seed();
  const unknown=await redeem('水彩笔',2).chat('兑换水彩笔两盒',state,now);
  const history=recordedGiftTurn('兑换水彩笔两盒',unknown);
  assert.equal((await redeem('水彩笔',2,6).chat('3分一盒',state,now,{messages:history})).kind,'clarify');
  const priced=await newGift('水彩笔',2,6).chat('同意新增并兑换，3分一盒',state,now,{messages:history});
  assert.deepEqual(priced.action,{type:'reward.redeem',payload:{rewardName:'水彩笔',quantity:2,expectedPoints:6}});
  for (const [text,result] of [['取消草稿',{kind:'answer',cancelDraft:true}],['查余额',T.executeTool('read_balance',{},state,now)]]) {
    const detached=await clarify().chat('3分一盒',state,now,{messages:[...history,...recordedGiftTurn(text,result)]});
    assert.deepEqual(types(detached),[],text);
  }
  for (const query of ['1分可以换什么','1分可以换一个橡皮擦吗？','不要用5分兑换尺子套装。','不要上架礼品书。','先别上架礼品书。','不要添加礼品书。']) {
    assert.deepEqual(types(await replyWith('没有办理兑换或上架。').chat(query,state,now)),[],query);
  }
  const withGift=M.apply(state,{id:'listed',type:'reward.save',reward:{name:'礼品书',points:2}},now);
  const order=await redeem('礼品书',2,4).chat('兑换礼品书两本扣4分',withGift,now);
  assert.deepEqual(order.action,{type:'reward.redeem',payload:{rewardId:'reward-listed',quantity:2,expectedPoints:4}});
  const listed=await listGift('礼品书',3,'reward-listed').chat('添加礼品，礼品书，3分',withGift,now);
  assertGiftSetting(listed,'礼品书',3);
  assert.equal(listed.action.payload.reward.id,'reward-listed');
  for (const text of ['兑换礼品书要多少分','兑换礼品书多少钱？']) {
    const price=await read('reward-listed').chat(text,withGift,now);
    assert.deepEqual(types(price),[]);
    assert.deepEqual(price.data.rows.map(row=>[row.id,row.points]),[['reward-listed',2]]);
  }
  const unknownPrice=await replyWith('没有找到故事书。').chat('兑换故事书要多少分',withGift,now);
  assert.equal(unknownPrice.kind,'answer');
  assert.match(unknownPrice.answer,/没有.*故事书/);
  const quote='兑换礼品书两本一共要多少分';
  const price=await read('reward-listed',2).chat(quote,withGift,now);
  assert.deepEqual(types(price),[]);
  assert.match(price.answer,/2 件共 4 分/);
  assert.equal(price.data.rows[0].totalPoints,4);
  const apply=await redeem('礼品书',2,4).chat('申请',withGift,now,{messages:recordedGiftTurn(quote,price)});
  assert.deepEqual(apply.action,order.action);
});

test('model redemption tools resolve a complete reward name, quantity and quoted total against the catalog',async()=>{
  const state=M.apply(seed(),{id:'paper-book',type:'reward.save',reward:{name:'书',points:1}},now);
  const run=args=>tools([['draft_direct_redemption',args]]).chat('按刚刚说的办法办理',state,now);
  const existing=await run({rewardName:'书',quantity:2,totalPoints:2});
  assert.deepEqual(existing.action,{type:'reward.redeem',payload:{rewardId:'reward-paper-book',quantity:2,expectedPoints:2}});
  assert.equal((await run({rewardName:'拼图',quantity:2,totalPoints:6})).kind,'clarify');
  const fresh=await newGift('拼图',2,6).chat('新增并兑换两件拼图共6分',state,now);
  assert.deepEqual(fresh.action,{type:'reward.redeem',payload:{rewardName:'拼图',quantity:2,expectedPoints:6}});
  assert.equal((await run({rewardId:'reward-paper-book',quantity:2,totalPoints:1})).kind,'clarify');
  assert.equal((await run({rewardName:'拼图',quantity:2})).kind,'clarify');
  assert.equal((await run({rewardName:'拼图',rewardId:'reward-paper-book',quantity:1})).kind,'clarify');
});
