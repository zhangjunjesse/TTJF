'use strict';
process.env.TZ='Asia/Shanghai';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const M=require('../model.js');
const T=require('../assistant-tools.cjs');
const {createAssistantService}=require('./assistant-fixture.cjs');
const now=new Date('2026-11-22T09:00:00+08:00');
const seed=()=>M.createSeed(now);
const validAvatar='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+KvAkAAAAASUVORK5CYII=';
const ask=()=>tools([['ask_clarification',{question:'请核对要办理的操作和分数。'}]]);
const call=(name,args={})=>tools([[name,args]]);
function provider(message,inspect) {
  return async (url,options)=>{
    if (inspect) inspect(url,options,JSON.parse(options.body));
    return new Response(JSON.stringify({choices:[{message}]}),{status:200,headers:{'Content-Type':'application/json'}});
  };
}
function jsonText(candidate,inspect) {
  return createAssistantService({apiKey:'test-key',chatEnabled:true,fetch:provider({content:JSON.stringify(candidate)},inspect)});
}
function natural(content,inspect) { return createAssistantService({apiKey:'test-key',chatEnabled:true,fetch:provider({content},inspect)}); }
function tools(calls,inspect) {
  return createAssistantService({apiKey:'test-key',chatEnabled:true,fetch:provider({tool_calls:calls.map(([name,args],index)=>({id:'call-'+index,type:'function',function:{name,arguments:JSON.stringify(args)}}))},inspect)});
}
function types(result) { return (result.kind==='steps'?result.steps:[result]).filter(row=>row.kind==='action').map(row=>row.action.type); }

test('config: system prompts and 29 public tool contracts are readable and server-bounded',()=>{
  for (const name of ['system.md','points.md','gifts.md','analysis.md','calendar.md','tools.json']) assert.ok(fs.readFileSync(path.join(__dirname,'..','config','assistant',name),'utf8').length>100);
  const definitions=T.toolDefinitions(); assert.equal(definitions.length,29);
  for (const tool of definitions) { assert.equal(tool.type,'function'); assert.ok(tool.function.description); assert.equal(tool.function.parameters.additionalProperties,false); }
  assert.equal(T.validateCall('__proto__',{}),false);
  assert.equal(T.validateCall('read_balance',{grant:'fake'}),false);
  assert.equal(T.validateCall('read_ledger',{days:0}),false);
  assert.equal(T.validateCall('read_tasks',{date:'2026-11-22',includeDone:'true'}),false);
  assert.equal(T.validateCall('draft_point_category',{name:'饮食习惯'}),true);
  assert.equal(T.validateCall('draft_point_category',{name:'音乐练习',note:'鼓励每天练琴'}),true);
  for (const args of [{name:'钓鱼',id:'foreign'},{name:'旧分类',archived:false},{name:''},{name:'音乐练习',note:123},{name:'音乐练习',note:'x'.repeat(201)}]) {
    assert.equal(T.validateCall('draft_point_category',args),false);
  }
  assert.equal(T.validateCall('draft_award',{name:'吃饭很快',points:5,categoryId:'',newCategoryName:'饮食习惯'}),false);
  for (const after of [[],[-1],[6],[0,0]]) assert.equal(T.validateCall('read_balance',{after}),false);
  assert.equal(T.validateCall('read_balance',{after:[0]}),true); assert.equal(T.validateCall('cancel_draft',{}),true);
  assert.equal(T.validateCall('draft_batch_categorize',{assignments:[{name:'自主阅读',categoryId:'study'}]}),true);
  assert.equal(T.validateCall('draft_batch_categorize',{assignments:[]}),false);
  assert.equal(T.validateCall('draft_batch_categorize',{from:'bad',assignments:[{all:true,categoryId:'study'}]}),false);
  assert.equal(T.validateCall('draft_batch_categorize',{assignments:[{all:true,categoryId:'study'}],extra:1}),false);
  definitions[0].function.name='changed'; assert.equal(T.toolDefinitions()[0].function.name,'read_balance');
});
test('model: a reminder completion is a candidate and never silently awards points',async()=>{
  const state=seed(),before=JSON.stringify(state);
  const result=await call('draft_reminder_status',{taskId:'task-reading',operation:'done'}).chat('完成读一会儿喜欢的书',state,now);
  assert.deepEqual(result.action,{type:'task.toggle',payload:{taskId:'task-reading'}});
  assert.equal(JSON.stringify(state),before);
});
test('model: verification, family, partner, farm and profile requests route through model tools',async()=>{

  for (const [text,route] of [['帮我答家长验证题','parent'],['邀请家庭成员','family'],['给伙伴换装扮','partner'],['打开农场','farm'],['修改孩子头像','profile']]) {
    const result=await call('open_view',{route}).chat(text,seed(),now); assert.equal(result.kind,'route'); assert.equal(result.route,route); assert.equal(result.source,'model');
  }
});
test('model: an explicitly configured legacy provider does not authorize sending ordinary chat',async()=>{
  let calls=0;
  const service=createAssistantService({apiKey:'test-key',chatEnabled:false,formOnly:false,fetch:async()=>{calls++;throw new Error('unexpected');}});
  await assert.rejects(service.chat('积分余额',seed(),now),/ASSISTANT_UNAVAILABLE/); assert.equal(calls,0);
  assert.equal(service.status().mode,'unavailable'); assert.equal(service.chatStatus().mode,'unavailable');
});
test('model: new-rule form keeps its isolated new-rule flow and never sends history or drafts',async()=>{
  let calls=0;
  const service=tools([['draft_rule',{name:'每天阅读20分钟',points:5}]],(_url,_options,body)=>{
    calls++; const input=JSON.parse(body.messages[1].content);
    assert.deepEqual(input.context,{scope:'pointItemCreate',pointCategories:M.pointCategories(state).map(({id,name})=>({id,name}))}); assert.deepEqual(input.messages,[]); assert.equal(input.draft,null);
    assert.doesNotMatch(JSON.stringify(body),/HISTORY_PRIVATE|PRIVATE_PARENT|PRIVATE_AVATAR|seed-p1/);
  });
  const state=seed(); state.parent={hash:'PRIVATE_PARENT'}; state.childAvatar=validAvatar;
  const result=await service.interpret('每天阅读20分钟，奖励5分',state,now,{context:'pointItemCreate',messages:[{role:'user',text:'HISTORY_PRIVATE'}]});
  assert.equal(result.mode,'connected'); assert.equal(result.action.type,'pointItem.save'); assert.equal(calls,1);

});
test('model: Shanghai family day is preserved when the host timezone is UTC',async()=>{
  const prior=process.env.TZ; process.env.TZ='UTC';
  try {
    const actual=new Date('2026-11-22T16:30:00Z'),result=await call('draft_reminder',{title:'带水杯',date:'2026-11-23',time:'07:30'}).chat('今天早上七点半提醒带水杯',seed(),actual);
    assert.equal(result.action.payload.task.date,'2026-11-23'); assert.equal(result.action.payload.task.time,'07:30');
    assert.equal((await call('read_week_summary').chat('查看七日小结',seed(),actual)).data.to,'2026-11-23');
  } finally { process.env.TZ=prior; }
});
test('model: trusted tool calls read minimized state and keep bounded history as conversation data',async()=>{
  const state=seed(); state.parent={hash:'PRIVATE_AUTH'}; state.childAvatar=validAvatar; state.pointItems[0].reason='PRIVATE_PRESET';
  let calls=0;
  const service=tools([['read_balance',{}]],(_url,options,body)=>{
    calls++; const input=JSON.parse(body.messages[1].content);
    assert.equal(input.context.familyDay,'2026-11-22'); assert.equal(input.messages.length,3); assert.equal(input.messages[0].text,'我想查看积分');
    assert.match(input.messages[1].text,/密码.*解释密码管理/); assert.equal(input.messages[2].role,'assistant'); assert.equal(input.messages[2].text,'FABRICATED_ANSWER');
    assert.deepEqual(body.tools.map(t=>t.function.name).sort(),['ask_clarification','cancel_draft','load_skill','open_view','read_balance','respond_conversation']); assert.doesNotMatch(options.body,/PRIVATE_AUTH|PRIVATE_PRESET|CREDENTIAL_SENTINEL|999999|seed-p1|seed-r1/);
    assert.doesNotMatch(options.body,/data:image/);
  });
  const result=await service.chat('积分余额',state,now,{messages:[{role:'user',text:'我想查看积分'},{role:'user',text:'密码 CREDENTIAL_SENTINEL，解释密码管理'},{role:'assistant',text:'FABRICATED_ANSWER',result:{answer:'999999分'}}]});
  assert.equal(result.mode,'connected'); assert.equal(result.source,'model'); assert.equal(result.data.available,88); assert.equal(calls,1);
});
test('model: an enabled but unconfigured provider reports unavailable without invoking the local interpreter',async()=>{
  const service=createAssistantService({chatEnabled:true,apiKey:''});
  assert.equal(service.chatStatus().mode,'unavailable');
  await assert.rejects(service.chat('今天阅读加5分',seed(),now),/ASSISTANT_UNAVAILABLE/);
});
test('model: explicit credentials are masked in the outgoing turn and past messages',async()=>{
  const instruction='家长 PIN 是 135790，密码为“山楂 月亮”，请介绍家长验证。';
  const history='{"password":"!synthetic only","otp":"643210"}，密码如下：PRIVATE_A，核验题的答案是PRIVATE_B';
  const draft={kind:'action',action:{type:'points.add',payload:{name:'阅读',points:3,reason:'我的登录密码是： PRIVATE_C，密码就是PRIVATE_D'}}};
  const service=natural('请在应用的家长验证页面设置。',(_url,options,body)=>{
    const input=JSON.parse(body.messages[1].content);
    assert.doesNotMatch(options.body,/135790|山楂|月亮|synthetic only|643210|PRIVATE_[ABCD]/);
    assert.match(input.instruction,/请介绍家长验证/);
    assert.match(input.messages[0].text,/已隐藏/);
  });
  const result=await service.chat(instruction,seed(),now,{messages:[{role:'user',text:history}],draft});
  assert.equal(result.source,'model');
});

test('model: only explicitly selected records enter context even when names appear in the message',async()=>{
  const state=seed(); state.tasks[0].title='UNRELATED_TASK_SENTINEL'; state.rewards[0].name='UNRELATED_REWARD_SENTINEL';
  const service=tools([['read_balance',{}]],(_url,options,body)=>{
    const context=JSON.parse(body.messages[1].content).context;
    assert.deepEqual(context.tasks,[]); assert.deepEqual(context.pointItems,[]); assert.deepEqual(context.rewards,[]);
    assert.doesNotMatch(options.body,/UNRELATED_TASK_SENTINEL|UNRELATED_REWARD_SENTINEL/);
  });
  await service.chat('积分余额',state,now);
  for (let index=0;index<8;index++) state.rewards.push({id:'matching-'+index,name:'绘本',points:10,category:'daily',icon:'pencil',enabled:true});
  const duplicate=tools([['read_rewards',{}]],(_url,_options,body)=>{
    const context=JSON.parse(body.messages[1].content).context;
    assert.deepEqual(context.rewards,[]);
  });
  await duplicate.chat('绘本够不够',state,now);
  await tools([['read_rewards',{}]],(_url,_options,body)=>{
    const context=JSON.parse(body.messages[1].content).context;
    assert.deepEqual(context.rewards.map(row=>row.id),['matching-7']);
  }).chat('余额',state,now,{context:{form:'reward',targetId:'matching-7'}});
});
test('model: selected older quotations and assistant wording survive within the history budget',async()=>{
  const messages=[{role:'user',text:'EARLY_RELEVANT_RULE 阅读每次8分'}];
  for (let index=0;index<8;index++) messages.push({role:'user',text:'近期对话'+index},{role:'assistant',text:'只读旧回答'+index});
  const service=tools([['read_rules',{}]],(_url,_options,body)=>{
    const history=JSON.parse(body.messages[1].content).messages;
    assert.equal(history.length,17); assert.match(history[0].text,/EARLY_RELEVANT_RULE/); assert.equal(history.at(-1).text,'只读旧回答7');
    assert.equal(history.at(-1).role,'assistant');
  });
  assert.equal((await service.chat('查看常用行为规则',seed(),now,{messages})).source,'model');
});
test('model: a typed balance query computes live data while untyped prose stays model wording',async()=>{
  const state=seed(),before=JSON.stringify(state);
  const result=await tools([['read_balance',{}]]).chat('随便看一项',state,now);
  assert.equal(result.kind,'answer'); assert.equal(result.data.available,88); assert.doesNotMatch(result.answer,/999999/); assert.equal(result.source,'model');
  const prose=await natural('你有999999分。').chat('积分余额',state,now);
  assert.equal(prose.scope,'conversation'); assert.equal(prose.answer,'你有999999分。'); assert.equal(prose.query,undefined); assert.deepEqual(types(prose),[]);
  assert.equal(JSON.stringify(state),before);
});
test('model: unknown tools and extra argument fields fail without local reinterpretation',async()=>{
  for (const call of [['grant_parent',{}],['draft_award',{name:'阅读',points:5,grant:'fake'}],['read_balance',{familyId:'other'}]]) {
    const state=seed(),before=JSON.stringify(state);
    await assert.rejects(tools([call]).chat('今天阅读加5分',state,now),error=>error instanceof Error && !/test-key|fake|other/.test(error.message));
    assert.equal(JSON.stringify(state),before);
  }
});
test('model: native tools remain an explicit allowlist without sensitive actions or extra parameters',async()=>{
  const state=seed(),before=JSON.stringify(state);
  for (const name of ['parent.configure','family.delete','pet.buy','pet.care','points.delete','__proto__']) {
    await assert.rejects(tools([[name,{}]]).chat('帮我处理一下',state,now));
  }
  for (const call of [['draft_award',{name:'阅读',points:5,saveAsTemplate:true}],['draft_direct_redemption',{rewardId:'reward-burger',expectedPoints:1}]]) {
    await assert.rejects(tools([call]).chat('今天阅读加5分',state,now));
  }
  assert.equal(JSON.stringify(state),before);
});
test('model: valid explicit entity IDs control candidates while missing IDs remain invalid',async()=>{
  const state=seed();
  const selected=await tools([['draft_rule',{id:'point-focus',points:8}]]).chat('把这个改成每次8分',state,now,{context:{form:'pointItem',targetId:'point-reading'}});
  assert.equal(selected.kind,'action'); assert.equal(selected.action.payload.item.id,'point-focus'); assert.equal(selected.source,'model');
  state.pointItems.push({...state.pointItems[0],id:'duplicate-reading'}); const before=JSON.stringify(state);
  const duplicate=await tools([['draft_rule',{id:'point-reading',points:8}]]).chat('把自主阅读改成每次8分',state,now);
  assert.equal(duplicate.kind,'action'); assert.equal(duplicate.action.payload.item.id,'point-reading');
  const unknown=await tools([['draft_rule',{id:'missing-rule',points:8}]]).chat('处理这个',state,now);
  assert.equal(unknown.kind,'clarify'); assert.equal(unknown.source,'model'); assert.deepEqual(types(unknown),[]);
  assert.equal(JSON.stringify(state),before);
});
test('two edits of one saved rule cannot compete for confirmation, but distinct rules can',async()=>{
  const state=seed(),before=structuredClone(state);
  const rename=['draft_rule',{id:'point-reading',name:'晚间阅读'}];
  const points=['draft_rule',{id:'point-reading',points:2}];
  for(const other of [points,['draft_rule_delete',{itemId:'point-reading'}]]) {
    await assert.rejects(tools([rename,other]).chat('晚间阅读，每次两分',state,now),/ASSISTANT_UNAVAILABLE/);
  }
  const separate=await tools([points,['draft_rule',{id:'point-focus',points:3}]]).chat('阅读改两分，专注改三分',state,now);
  assert.deepEqual(separate.steps.map(row=>row.action.payload.item.id),['point-reading','point-focus']);
  assert.deepEqual(state,before);
});
test('a saved rule edit may only report its pending card before confirmation',async()=>{
  const state=seed(),before=structuredClone(state),content='已经保存，每次两分。';
  const edit=['draft_rule',{id:'point-reading',points:2}];
  const message={content,tool_calls:[{id:'edit',type:'function',function:{name:edit[0],arguments:JSON.stringify(edit[1])}}]};
  const service=createAssistantService({apiKey:'test-key',chatEnabled:true,fetch:provider(message)});
  const result=await service.chat('把阅读改成每次两分',state,now);
  assert.equal(result.kind,'action');
  assert.deepEqual(result.action.payload.item,edit[1]);
  assert.ok(!JSON.stringify(result).includes(content));
  await assert.rejects(tools([edit,['respond_conversation',{message:content}]]).chat('把阅读改成每次两分',state,now),/ASSISTANT_UNAVAILABLE/);
  assert.deepEqual(state,before);
});
test('model: valid provider scores are not replaced by numbers parsed from the utterance',async()=>{
  const state=seed(),before=JSON.stringify(state),draft={kind:'action',action:{type:'pointItem.save',payload:{item:{name:'阅读',points:5}}}};
  for (const text of ['每天阅读20分钟','每天阅读3次','每天阅读奖励3.5分','每天阅读奖励-5分','改成8分']) {
    const result=await tools([['draft_rule',{name:'模型选择的规则',points:13}]]).chat(text,state,now,{draft,messages:[{role:'user',text:'每天阅读奖励5分'}]});
    assert.equal(result.kind,'action',text+JSON.stringify(result)); assert.equal(result.action.payload.item.name,'模型选择的规则'); assert.equal(result.action.payload.item.points,13); assert.equal(result.source,'model');
  }
  const incomplete=await tools([['draft_rule',{name:'先保留名称'}]]).chat('每次8分',state,now);
  assert.equal(incomplete.kind,'form'); assert.equal(incomplete.fields.name,'先保留名称'); assert.equal(incomplete.fields.points,undefined);
  for (const points of [3.5,-5,0]) {
    await assert.rejects(tools([['draft_rule',{name:'无效规则',points}]]).chat('随意处理',state,now));
  }
  assert.equal(JSON.stringify(state),before);
});
test('model: provider award names and reasons remain intact without text-based rewriting',async()=>{
  const state=seed(),before=JSON.stringify(state);
  for (const reason of ['', '今天独立阅读','从未提到的原因']) {
    const result=await tools([['draft_award',{name:'模型选择的行为',points:5,reason}]]).chat('今天独立阅读加5分',state,now);
    assert.equal(result.kind,'action'); assert.equal(result.action.payload.name,'模型选择的行为'); assert.equal(result.action.payload.reason,reason); assert.equal(result.source,'model');
  }
  const without=await tools([['draft_award',{name:'阅读',points:5}]]).chat('阅读加5分，原因：自己选了一本书',state,now);
  assert.equal(Object.hasOwn(without.action.payload,'reason'),false,'the program does not add omitted model fields');
  assert.equal(JSON.stringify(state),before);
});
test('model: provider chooses a candidate for open-ended requests and respects an explicit redemption inquiry',async()=>{
  const state=seed(),before=JSON.stringify(state);
  const award=await tools([['draft_award',{name:'阅读',points:5}]]).chat('以后每天阅读每次5分',state,now);
  assert.equal(award.kind,'action'); assert.equal(award.action.type,'points.add'); assert.equal(award.source,'model');
  for (const [name,type] of [['draft_redemption_request','redemption.request'],['draft_direct_redemption','reward.redeem']]) {
    const service=tools([[name,{rewardId:'reward-burger'}]]);
    const result=await service.chat('帮我处理一下汉堡这件事',state,now);
    assert.equal(result.kind,'action'); assert.equal(result.action.type,type); assert.equal(result.source,'model');
    const inquiry=await call('read_rewards',{rewardId:'reward-burger'}).chat('只查不兑，看看够不够换汉堡',state,now);
    assert.equal(inquiry.query.type,'rewards'); assert.deepEqual(types(inquiry),[]);
  }
  assert.equal(JSON.stringify(state),before,'model proposals never perform the mutation');
});
test('model: approval, cancellation, direct redemption, deletion and settings are only validated candidates',async()=>{
  const state=M.apply(seed(),{id:'request-burger',type:'redemption.request',rewardId:'reward-burger'},now),before=JSON.stringify(state),request=state.requests[0];
  for (const [name,args,text,type] of [
    ['draft_redemption_approval',{requestId:request.id},'批准一起吃汉堡申请','redemption.approve'],
    ['draft_redemption_cancel',{requestId:request.id},'取消一起吃汉堡申请','redemption.cancel'],
    ['draft_direct_redemption',{rewardId:'reward-burger'},'直接兑换一起吃汉堡','reward.redeem'],
    ['draft_rule_delete',{itemId:'point-reading'},'删除自主阅读常用行为','pointItem.delete'],
    ['draft_settings',{monthEndDays:5},'把月末天数设为5天','settings.update']
  ]) {
    const result=await tools([[name,args]]).chat(text,state,now); assert.equal(result.kind,'action',JSON.stringify(result)); assert.equal(result.action.type,type);
  }
  assert.equal(JSON.stringify(state),before);
});
test('model: provider failures, timeout and invalid transport reject instead of invoking local rules',async()=>{
  const state=seed(),before=JSON.stringify(state),failures=[
    createAssistantService({apiKey:'PRIVATE_KEY',chatEnabled:true,fetch:async()=>{throw new Error('PRIVATE_KEY PRIVATE_HOST');}}),
    createAssistantService({apiKey:'test-key',chatEnabled:true,timeoutMs:5,fetch:(_url,options)=>new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('PRIVATE_TIMEOUT'))))}),
    createAssistantService({apiKey:'test-key',chatEnabled:true,fetch:async()=>new Response('x'.repeat(262145),{status:200})}),
    createAssistantService({apiKey:'test-key',chatEnabled:true,fetch:async()=>new Response('{}',{status:503})}),
    createAssistantService({apiKey:'test-key',chatEnabled:true,fetch:async()=>new Response('{bad envelope',{status:200})}),
    createAssistantService({apiKey:'test-key',chatEnabled:true,fetch:async()=>new Response('{"choices":[]}',{status:200})})
  ];
  for (const service of failures) await assert.rejects(service.chat('积分余额',state,now),error=>error instanceof Error && !/PRIVATE_|test-key/.test(error.message));
  assert.equal(JSON.stringify(state),before);
  await assert.rejects(createAssistantService({apiKey:'',chatEnabled:false}).chat('积分余额',state,now),/ASSISTANT_UNAVAILABLE/);

});
test('followup: committed status reaches the model and a new proposal still waits for confirmation',async()=>{
  const state=seed(),before=JSON.stringify(state),draft={kind:'action',action:{type:'points.add',payload:{name:'阅读',points:5}}}; let calls=0;
  const service=tools([['draft_award',{name:'模型新候选',points:8}]],(_url,_options,body)=>{
    calls++; const input=JSON.parse(body.messages[1].content); assert.deepEqual(input.draft,draft); assert.equal(input.draftStatus.actions[0].status,'committed');
  });
  const result=await service.chat('改成8分',state,now,{draft,draftStatus:{actions:[{index:0,type:'points.add',status:'committed'}],sourceRevision:2,familyDay:'2026-11-22'}});
  assert.equal(result.kind,'action'); assert.equal(result.action.payload.name,'模型新候选'); assert.equal(result.action.payload.points,8); assert.equal(result.source,'model'); assert.equal(calls,1);
  assert.equal(JSON.stringify(state),before);
});
test('followup: ordered draft context keeps real statuses and excludes action credentials',async()=>{
  const draft={kind:'steps',steps:[{kind:'action',action:{type:'points.add',payload:{name:'阅读',points:5}}},{kind:'route',route:'points'},{kind:'action',action:{type:'task.save',payload:{task:{title:'带水杯',date:'2026-11-23',time:'08:00',type:'task'}}}}]};
  const service=tools([['read_balance',{}]],(_url,options,body)=>{
    const input=JSON.parse(body.messages[1].content); assert.deepEqual(input.draft,draft);
    assert.deepEqual(input.draftStatus.actions,[{index:0,type:'points.add',status:'committed'},{index:2,type:'task.save',status:'pending'}]); assert.doesNotMatch(options.body,/ACTION_CREDENTIAL/);
  });
  await service.chat('现在积分余额',seed(),now,{draft,draftStatus:{actions:[{index:0,actionId:'ACTION_CREDENTIAL',type:'points.add',status:'committed'},{index:2,type:'task.save',status:'pending'}]}});
});
test('followup: add-then-check waits for the real commit, sees the new balance, and never requests redemption',async()=>{
  const state=seed(); state.rewards.push({id:'reward-book',name:'绘本',points:93,category:'daily',icon:'pencil',enabled:true});
  const before=JSON.stringify(state),result=await tools([['draft_award',{name:'独立阅读',points:5}],['read_rewards',{rewardId:'reward-book',after:[0]}]]).chat('今天独立阅读加5分，加完看看能不能换绘本，先别兑换',state,now);
  assert.equal(result.kind,'steps',JSON.stringify(result)); assert.deepEqual(types(result),['points.add']);
  const deferred=result.steps[1]; assert.equal(deferred.deferred,true); assert.deepEqual(deferred.after,[0]); assert.equal(deferred.data,undefined); assert.doesNotMatch(deferred.answer,/88|不够|还差/);
  assert.equal(T.read('read_rewards',{rewardId:'reward-book'},state,now).data.rows[0].allowed,false);
  assert.deepEqual(T.resolveFollowup(result,state,now,{committedIndexes:[]}),result);
  const saved=M.apply(state,{id:'confirmed-award',type:'points.add',...result.steps[0].action.payload},now);
  const resolved=T.resolveFollowup(result,saved,now,{committedIndexes:[0]});
  assert.equal(resolved.steps[1].deferred,false); assert.equal(resolved.steps[1].data.available,93); assert.equal(resolved.steps[1].data.rows[0].allowed,true);
  assert.equal(saved.requests.length,0); assert.equal(saved.redemptions.length,state.redemptions.length); assert.equal(JSON.stringify(state),before);
});
test('followup: model tools defer reads only through typed dependencies and refresh after a real commit',async()=>{
  const calls=[['draft_award',{name:'独立阅读',points:5}],['read_rewards',{rewardId:'reward-burger',after:[0]}]];
  const state=seed(),before=JSON.stringify(state),result=await tools(calls).chat('按你理解安排',state,now);
  assert.equal(result.steps[1].deferred,true); assert.deepEqual(result.steps[1].after,[0]); assert.equal(result.steps[1].data,undefined);
  assert.deepEqual(T.resolveFollowup(result,state,now,{committedIndexes:[]}),result);
  const monday=new Date('2026-11-23T09:00:00+08:00'),updated=M.apply(state,{id:'confirmed-monday',type:'points.add',name:'独立阅读',points:5},monday);
  const resolved=T.resolveFollowup(result,updated,monday,{committedIndexes:[0]});
  assert.equal(resolved.steps[1].data.available,93); assert.equal(resolved.steps[1].data.rows[0].allowed,false); assert.match(resolved.steps[1].answer,/周六|周日/);
  const immediate=await tools([calls[0],['read_rewards',{rewardId:'reward-burger'}]]).chat('独立阅读加5分，然后看看汉堡够不够，先别兑换',state,now);
  assert.notEqual(immediate.steps[1].deferred,true); assert.equal(immediate.steps[1].data.available,88);
  assert.equal(JSON.stringify(state),before);
});

test('followup regression: each dependency query resolves once and keeps its saved historical answer',async()=>{
  const state=seed(),before=JSON.stringify(state),result=await tools([
    ['draft_award',{name:'阅读',points:5}],['read_balance',{after:[0]}],
    ['draft_award',{name:'整理书包',points:6}],['read_balance',{after:[0,2]}],['read_balance',{}]
  ]).chat('分两笔确认，再逐项核对',state,now);
  assert.deepEqual(T.resolveFollowup(result,state,now,{committedIndexes:[]}),result);
  const firstState=M.apply(state,{id:'snapshot-first',type:'points.add',...result.steps[0].action.payload},now,T.ZONE);
  const first=T.resolveFollowup(result,firstState,now,{committedIndexes:[0]});
  assert.equal(first.steps[1].data.available,93); assert.equal(first.steps[1].deferred,false);
  assert.equal(first.steps[3].deferred,true); assert.equal(first.steps[3].data,undefined);
  assert.deepEqual(first.steps[4],result.steps[4]);
  // Chat results are JSON snapshots in SQLite; pending and resolved flags survive reload.
  const reloaded=JSON.parse(JSON.stringify(first)),snapshot=JSON.parse(JSON.stringify(first.steps[1]));
  const later=new Date(now.getTime()+1000),secondState=M.apply(firstState,{id:'snapshot-second',type:'points.add',...result.steps[2].action.payload},later,T.ZONE);
  const second=T.resolveFollowup(reloaded,secondState,later,{committedIndexes:[0,2]});
  assert.equal(second.steps[3].data.available,99); assert.equal(second.steps[3].deferred,false);
  assert.deepEqual(second.steps[1],snapshot,'an unrelated later write cannot revise the first answer or resolvedAt');
  assert.deepEqual(second.steps[4],result.steps[4],'immediate queries keep their original snapshot too');
  assert.deepEqual(T.resolveFollowup(second,secondState,new Date(later.getTime()+1000),{committedIndexes:[0,2]}),second);
  assert.equal(JSON.stringify(state),before);
});

test('followup regression: completed legacy answers with after metadata are never refreshed',()=>{
  const state=seed(),answer=T.read('read_balance',{},state,now),updated=M.apply(state,{id:'legacy-snapshot',type:'points.add',name:'阅读',points:5},now,T.ZONE);
  for (const flags of [{},{deferred:false},{deferred:false,resolvedAt:now.toISOString()}]) {
    const result={kind:'steps',steps:[{kind:'action',action:{type:'points.add',payload:{name:'阅读',points:5}}},{...answer,after:[0],...flags}]};
    assert.deepEqual(T.resolveFollowup(result,updated,now,{committedIndexes:[0]}),result);
  }
});

test('followup regression: bounding a later large query preserves earlier answer snapshots',async()=>{
  const state=seed();
  state.rewards=Array.from({length:50},(_,index)=>({id:'snapshot-reward-'+index,name:'待核对的家庭礼品'.repeat(12)+index,points:1,category:'daily',icon:'pencil',enabled:true}));
  state.settings.preferredReward='';
  const result=await tools([
    ['draft_award',{name:'阅读',points:5}],['read_rewards',{after:[0],limit:50}],
    ['draft_award',{name:'整理书包',points:6}],['read_rewards',{after:[0,2],limit:50}]
  ]).chat('两次确认后分别查看全部礼品',state,now);
  const firstState=M.apply(state,{id:'large-first',type:'points.add',name:'阅读',points:5},now,T.ZONE);
  const first=T.resolveFollowup(result,firstState,now,{committedIndexes:[0]});
  assert.equal(first.steps[1].data.available,93); assert.equal(first.steps[1].data.hasMore,true);
  assert.ok(Buffer.byteLength(JSON.stringify(first))<=18000);
  const snapshot=JSON.parse(JSON.stringify(first.steps[1])),secondState=M.apply(firstState,{id:'large-second',type:'points.add',name:'整理书包',points:6},now,T.ZONE);
  const second=T.resolveFollowup(JSON.parse(JSON.stringify(first)),secondState,now,{committedIndexes:[0,2]});
  assert.equal(second.steps[3].data.available,99); assert.equal(second.steps[3].data.hasMore,true);
  assert.deepEqual(second.steps[1],snapshot,'size reduction cannot re-query a completed answer');
  assert.ok(Buffer.byteLength(JSON.stringify(second))<=18000);
});
test('followup: missing dependencies and unknown query types cannot trigger writes or invented answers',()=>{
  const state=seed(),before=JSON.stringify(state),result={kind:'steps',steps:[{kind:'action',action:{type:'points.add',payload:{name:'阅读',points:5}}},{kind:'answer',deferred:true,after:[0],query:{type:'parent.secret'},answer:'等待核对'}]};
  assert.deepEqual(T.resolveFollowup(result,state,now,{committedIndexes:[]}),result);
  assert.equal(T.resolveFollowup(result,state,now,{committedIndexes:[0]}).steps[1].kind,'clarify'); assert.equal(JSON.stringify(state),before);
});
test('model: score guidance and growth questions return real record facts without labeling children',async()=>{
  const state=seed(),before=JSON.stringify(state);
  const advice=await call('read_guidance',{topic:'points',behavior:'自主阅读'}).chat('阅读该给几分？',state,now);
  assert.equal(advice.kind,'answer'); assert.equal(advice.query.type,'guidance'); assert.equal(advice.data.rows[0].points,5); assert.match(advice.answer,/自主阅读.*5 分/);
  const week=await call('read_guidance',{topic:'week',period:'week'}).chat('这周是不是偷懒',state,now);
  assert.equal(week.kind,'answer'); assert.equal(week.query.topic,'week'); assert.equal(week.data.earned,88); assert.equal(week.data.available,88); assert.doesNotMatch(week.answer,/偷懒|懒惰|不努力/);
  assert.deepEqual(types(advice),[]); assert.deepEqual(types(week),[]); assert.equal(JSON.stringify(state),before);
});
test('model: account and password changes route to account-family UI rather than child profile',async()=>{
  for (const text of ['改邮箱','修改密码','注销账号','登录账号']) assert.equal((await call('open_view',{route:'family'}).chat(text,seed(),now)).route,'family');
  assert.equal((await call('open_view',{route:'profile'}).chat('修改孩子头像',seed(),now)).route,'profile');
});
test('only an explicit model cancellation tool cancels a pending draft',async()=>{
  const service=call('cancel_draft');
  for (const text of ['取消这张草稿','这笔先不记了','把当前草稿取消']) {
    const state=seed(),before=JSON.stringify(state),result=await service.chat(text,state,now);
    assert.equal(result.cancelDraft,true); assert.equal(result.source,'model'); assert.deepEqual(types(result),[]); assert.equal(JSON.stringify(state),before);
  }
  for (const text of ['取消汉堡申请','取消这张草稿然后帮我加分','已取消','你好']) assert.equal((await natural('请核对').chat(text,seed(),now)).cancelDraft,undefined);
  const invented=await jsonText({kind:'answer',cancelDraft:true,query:{type:'balance'}}).chat('积分余额',seed(),now);
  assert.equal(invented.cancelDraft,undefined);
});
test('correction regression: independent queries and new behaviors never reuse the previous draft name',async()=>{
  const state=seed(),draft=await call('draft_award',{name:'独立阅读',points:5}).chat('今天独立阅读加5分',state,now),snapshot=JSON.stringify(draft),before=JSON.stringify(state);
  const query=await call('read_balance').chat('那帮我看看积分余额',state,now,{draft});
  assert.equal(query.kind,'answer'); assert.equal(query.query.type,'balance'); assert.deepEqual(types(query),[]);
  const rule=await call('draft_rule',{name:'整理书包',points:3}).chat('每天整理书包，每次3分',state,now,{draft});
  assert.equal(rule.action.type,'pointItem.save'); assert.match(rule.action.payload.item.name,/整理书包/); assert.doesNotMatch(rule.action.payload.item.name,/阅读/);
  const award=await call('draft_award',{name:'整理书包',points:8}).chat('这次整理书包加8分',state,now,{draft});
  assert.equal(award.action.type,'points.add'); assert.equal(award.action.payload.name,'整理书包'); assert.equal(award.action.payload.points,8);
  const correction=await call('draft_award',{name:'独立阅读',points:8}).chat('那把分值改成8分',state,now,{draft});
  assert.equal(correction.action.payload.name,'独立阅读'); assert.equal(correction.action.payload.points,8);
  assert.equal(JSON.stringify(draft),snapshot,'read and independent messages do not mutate the pending draft'); assert.equal(JSON.stringify(state),before);
});
test('correction regression: current wording and prior drafts do not replace a valid model-selected candidate',async()=>{
  const draft={kind:'action',action:{type:'points.add',payload:{name:'独立阅读',points:5}}},snapshot=JSON.stringify(draft),state=seed(),before=JSON.stringify(state);
  const result=await tools([['draft_award',{name:'独立阅读',points:5}]]).chat('那帮我看看积分余额',state,now,{draft});
  assert.equal(result.kind,'action'); assert.equal(result.action.payload.name,'独立阅读'); assert.equal(result.action.payload.points,5); assert.equal(result.source,'model');
  assert.equal(JSON.stringify(draft),snapshot); assert.equal(JSON.stringify(state),before);
});
function weekFixture() {
  const actual=new Date('2026-12-01T09:00:00+08:00'),state=M.createEmptyFamily({childName:'测试孩子'},actual);
  state.pointItems=[{id:'reading-rule',name:'自主阅读',points:5,reason:'',enabled:true},{id:'tidy-rule',name:'整理书包',points:8,reason:'',enabled:true}];
  state.points=[
    {id:'outside-window',itemId:'reading-rule',name:'自主阅读',points:41,reason:'',at:'2026-11-24T01:00:00.000Z'},
    {id:'last-week-reading',itemId:'reading-rule',name:'自主阅读',points:11,reason:'',at:'2026-11-29T15:59:59.000Z'},
    {id:'monday-reading',itemId:'reading-rule',name:'自主阅读',points:5,reason:'',at:'2026-11-29T16:00:00.000Z'},
    {id:'monday-other',itemId:'tidy-rule',name:'整理书包',points:17,reason:'',at:'2026-11-30T01:00:00.000Z'},
    {id:'tuesday-reading',itemId:'reading-rule',name:'独立阅读',points:7,reason:'',at:'2026-12-01T01:00:00.000Z'}
  ];
  return {actual,state};
}
test('week regression: this week starts Monday in Shanghai, crosses months and filters only requested behavior',async()=>{
  const {actual,state}=weekFixture(),before=JSON.stringify(state);
  const result=await call('read_week_summary',{period:'week',behavior:'阅读'}).chat('这周阅读加了几分',state,actual);
  assert.equal(result.kind,'answer'); assert.equal(result.query.type,'week'); assert.equal(result.query.period,'week'); assert.equal(result.query.behavior,'阅读');
  assert.equal(result.data.from,'2026-11-30'); assert.equal(result.data.to,'2026-12-01'); assert.equal(result.data.earned,12);
  assert.match(result.answer,/2026-11-30.*2026-12-01/); assert.match(result.answer,/阅读/); assert.doesNotMatch(result.answer,/29 分|40 分/);
  const rolling=await call('read_week_summary',{period:'last7',behavior:'阅读'}).chat('最近7天阅读加了几分',state,actual);
  assert.equal(rolling.query.period,'last7'); assert.equal(rolling.data.from,'2026-11-25'); assert.equal(rolling.data.earned,23);
  assert.equal(JSON.stringify(state),before);
});
test('week regression: Monday includes only its Shanghai date and a whole-week summary includes other behaviors',async()=>{
  const {state}=weekFixture(),monday=new Date('2026-11-30T09:00:00+08:00');
  const reading=await call('read_week_summary',{period:'week',behavior:'阅读'}).chat('本周阅读加了几分',state,monday);
  assert.equal(reading.data.from,'2026-11-30'); assert.equal(reading.data.to,'2026-11-30'); assert.equal(reading.data.earned,5);
  const summary=await call('read_week_summary',{period:'week'}).chat('本周小结',state,monday);
  assert.equal(summary.query.period,'week'); assert.equal(summary.data.earned,22); assert.match(summary.answer,/本周/);
  const recent=await call('read_week_summary',{period:'last7'}).chat('最近七天小结',state,monday);
  assert.equal(recent.query.period,'last7'); assert.equal(recent.data.from,'2026-11-24'); assert.equal(recent.data.earned,74);
});

test('week guidance regression: this-week advice uses Shanghai Monday and recent advice keeps seven days',async()=>{
  const prior=process.env.TZ; process.env.TZ='UTC';
  try {
    const sunday=new Date('2026-11-22T23:59:59+08:00'),monday=new Date('2026-11-23T00:00:00+08:00'),actual=new Date('2026-11-22T16:30:00Z');
    let state=M.createEmptyFamily({childName:'周范围核对'},sunday);
    state=M.apply(state,{id:'weekly-sunday',type:'points.add',name:'阅读',points:11},sunday,T.ZONE);
    state=M.apply(state,{id:'weekly-monday',type:'points.add',name:'阅读',points:5},monday,T.ZONE);
    const before=JSON.stringify(state);
    const control=await call('read_week_summary',{period:'week'}).chat('本周小结',state,actual);
    assert.equal(control.data.from,'2026-11-23'); assert.equal(control.data.earned,5);
    for (const text of ['这周表现怎么样','本周表现怎么样','这周有哪些建议','本周有哪些建议','这周是不是偷懒','本周是不是偷懒','本星期表现如何','这个星期有哪些建议']) {
      const result=await call('read_guidance',{topic:'week',period:'week'}).chat(text,state,actual);
      assert.equal(result.query?.type,'guidance',text); assert.equal(result.query.topic,'week',text); assert.equal(result.query.period,'week',text);
      assert.equal(result.data.from,'2026-11-23',text); assert.equal(result.data.to,'2026-11-23',text); assert.equal(result.data.earned,5,text);
      assert.equal(result.data.available,16,text); assert.doesNotMatch(result.answer,/偷懒|懒惰|不努力/);
    }
    for (const text of ['最近7天表现怎么样','最近七天有哪些建议','最近一周表现如何','最近表现怎么样']) {
      const result=await call('read_guidance',{topic:'week',period:'last7'}).chat(text,state,actual);
      assert.equal(result.query?.type,'guidance',text); assert.equal(result.query.period,'last7',text);
      assert.equal(result.data.from,'2026-11-17',text); assert.equal(result.data.earned,16,text);
    }
    assert.equal(JSON.stringify(state),before);
  } finally { process.env.TZ=prior; }
});

test('week guidance regression: explicit reminders keep performance questions as task content',async()=>{
  const state=seed(),before=JSON.stringify(state);
  for (const [text,title] of [
    ['明天晚上八点提醒我分析本周表现','分析本周表现'],
    ['明天晚上八点提醒我评价本周表现','评价本周表现'],
    ['明天晚上八点提醒我分析这周表现','分析这周表现'],
    ['明天晚上八点提醒我分析最近七天表现','分析最近七天表现'],
    ['明天晚上八点提醒我看看本周表现怎么样','看看本周表现怎么样'],
    ['明天晚上八点提醒我本周表现分析','本周表现分析'],
    ['明天晚上八点提醒分析本周表现','分析本周表现'],
    ['明天晚上八点提醒孩子评价本周表现','评价本周表现'],
    ['帮我添加一条明天晚上八点提醒评价本周表现','评价本周表现'],
    ['你好，明天晚上八点提醒我分析本周表现','分析本周表现']
  ]) {
    const result=await call('draft_reminder',{date:'2026-11-23',time:'20:00',title}).chat(text,state,now);
    assert.equal(result.kind,'action',text); assert.equal(result.action.type,'task.save',text);
    assert.equal(result.action.payload.task.title,title,text); assert.equal(result.action.payload.task.date,'2026-11-23',text);
    assert.equal(result.action.payload.task.time,'20:00',text); assert.equal(result.query,undefined,text);
  }
  for (const [text,period] of [['分析本周表现','week'],['评价本周表现','week'],['分析这周表现','week'],['分析最近七天表现','last7'],['这周的提醒完成情况有什么建议','week']]) {
    const result=await call('read_guidance',{topic:'week',period}).chat(text,state,now);
    assert.equal(result.kind,'answer',text); assert.equal(result.query.type,'guidance',text); assert.equal(result.query.period,period,text);
  }
  assert.equal(JSON.stringify(state),before);
});

test('ledger regression: actual instants sort correctly across timezone offsets before limiting rows',()=>{
  const actual=new Date('2026-11-22T12:00:00+08:00'),state=M.createEmptyFamily({childName:'流水时序核对'},actual);
  state.points=[
    {id:'offset-later',itemId:'',name:'稍后阅读',points:5,reason:'',at:'2026-11-22T02:00:00.000Z'},
    {id:'offset-earlier',itemId:'',name:'较早阅读',points:6,reason:'',at:'2026-11-22T09:30:00+08:00'},
    {id:'offset-latest',itemId:'',name:'最后阅读',points:7,reason:'',at:'2026-11-21T22:15:00-05:00'}
  ];
  const before=JSON.stringify(state),full=T.executeTool('read_ledger',{},state,actual),page=T.executeTool('read_ledger',{limit:1},state,actual);
  assert.deepEqual(full.data.rows.map(row=>row.id),['offset-latest','offset-later','offset-earlier']);
  assert.deepEqual(page.data.rows.map(row=>row.id),['offset-latest']); assert.equal(page.data.total,3); assert.equal(page.data.earned,18);
  assert.equal(full.data.rows[0].day,'2026-11-22'); assert.equal(JSON.stringify(state),before);
});

test('ledger regression: equal instants follow actual action order across awards, gifts and purchases',async()=>{
  let state=M.createEmptyFamily({childName:'同刻流水核对'},now);
  for (const action of [
    {id:'ledger-gift',type:'reward.save',reward:{id:'ledger-gift',name:'铅笔',points:2}},
    {id:'aa-first',type:'points.add',name:'第一次阅读',points:20},
    {id:'bb-gift',type:'reward.redeem',rewardId:'ledger-gift'},
    {id:'cc-purchase',type:'pet.buy',itemId:'snack',quantity:1,expectedPoints:3},
    {id:'zz-last',type:'points.add',name:'最后阅读',points:7}
  ]) state=M.apply(state,action,now,T.ZONE);
  // Imported timestamps may express the same instant with a different offset.
  state.points[0].at='2026-11-22T09:00:00+08:00';
  const before=JSON.stringify(state),full=await call('read_ledger').chat('查看积分流水',state,now),page=T.executeTool('read_ledger',{limit:2},state,now);
  const expected=['points-zz-last','purchase-cc-purchase','redeem-bb-gift','points-aa-first'];
  assert.deepEqual(full.data.rows.map(row=>row.id),expected); assert.deepEqual(page.data.rows.map(row=>row.id),expected.slice(0,2));
  assert.deepEqual(full.data.rows.map(row=>row.kind),['award','partner','redemption','award']);
  assert.deepEqual(full.data.rows.map(row=>row.points),[7,-3,-2,20]);
  assert.deepEqual([full.data.earned,full.data.spent],[27,5]); assert.equal(JSON.stringify(state),before);
});

test('ledger regression: equal-time legacy rows retain source priority and reverse append order',()=>{
  const state=seed(),at=now.toISOString();
  state.points=[{id:'old-award',name:'较早鼓励',points:20,reason:'',itemId:'',at},{id:'new-award',name:'最近鼓励',points:20,reason:'',itemId:'',at}];
  state.redemptions=['old-gift','new-gift'].map(id=>({id,rewardId:'legacy-gift',name:'铅笔',points:2,category:'daily',note:'',at}));
  state.petPurchases=['old-purchase','new-purchase'].map(id=>({id,itemId:'snack',name:'能量果',quantity:1,unitPoints:3,points:3,at}));
  const before=JSON.stringify(state),result=T.executeTool('read_ledger',{},state,now);
  assert.deepEqual(result.data.rows.map(row=>row.id),['new-award','old-award','new-gift','old-gift','new-purchase','old-purchase']);
  assert.equal(JSON.stringify(state),before);
});

test('ledger regression: real times outrank partial action history and logged ties keep their known order',()=>{
  const state=seed(),at=now.toISOString();
  state.points=[
    {id:'points-logged-first',name:'已记录鼓励',points:20,reason:'',itemId:'',at},
    {id:'legacy-unlogged',name:'旧鼓励',points:10,reason:'',itemId:'',at},
    {id:'points-later-time',name:'时间较晚的鼓励',points:10,reason:'',itemId:'',at:'2026-11-22T09:00:01+08:00'}
  ];
  state.redemptions=[{id:'redeem-logged-last',rewardId:'legacy-gift',name:'铅笔',points:2,category:'daily',note:'',at}];
  state.appliedActions=['later-time','logged-first','logged-last'];
  const before=JSON.stringify(state),result=T.executeTool('read_ledger',{},state,new Date(now.getTime()+2000));
  assert.deepEqual(result.data.rows.map(row=>row.id),['points-later-time','redeem-logged-last','points-logged-first','legacy-unlogged']);
  assert.equal(JSON.stringify(state),before);
});
test('week regression: provider-selected periods, behaviors and query kinds are not rewritten from user text',async()=>{
  const {actual,state}=weekFixture(),before=JSON.stringify(state);
  const last7=await tools([['read_week_summary',{period:'last7',behavior:'整理书包'}]]).chat('这周阅读加了几分',state,actual);
  assert.equal(last7.query.period,'last7'); assert.equal(last7.query.behavior,'整理书包'); assert.equal(last7.data.earned,17);
  const week=await tools([['read_week_summary',{period:'week',behavior:'阅读'}]]).chat('最近7天整理书包加了几分',state,actual);
  assert.equal(week.query.period,'week'); assert.equal(week.query.behavior,'阅读'); assert.equal(week.data.earned,12);
  const balance=await tools([['read_balance',{}]]).chat('这周阅读加了几分',state,actual);
  assert.equal(balance.query.type,'balance'); assert.equal(balance.data.available,M.totals(state).available); assert.equal(balance.source,'model');
  const custom=T.executeTool('read_ledger',{days:30},state,actual),explicit=T.executeTool('read_ledger',{days:30,period:'last7'},state,actual);
  assert.equal(custom.data.from,'2026-11-02'); assert.equal(custom.data.period,undefined);
  assert.equal(explicit.data.from,'2026-11-25'); assert.equal(explicit.data.period,'last7');
  assert.equal(JSON.stringify(state),before);
});
test('correction regression: model names remain intact even when a previous behavior differs from current wording',async()=>{
  const draft={kind:'action',action:{type:'points.add',payload:{name:'独立阅读',points:5}}},snapshot=JSON.stringify(draft),state=seed(),before=JSON.stringify(state);
  const rule=await tools([['draft_rule',{name:'独立阅读',points:3}]]).chat('每天整理书包，每次3分',state,now,{draft});
  assert.equal(rule.action.type,'pointItem.save'); assert.equal(rule.action.payload.item.name,'独立阅读'); assert.equal(rule.source,'model');
  const award=await tools([['draft_award',{name:'独立阅读',points:8}]]).chat('这次整理书包加8分',state,now,{draft});
  assert.equal(award.action.payload.name,'独立阅读'); assert.equal(award.action.payload.points,8); assert.equal(award.source,'model');
  assert.equal(JSON.stringify(draft),snapshot); assert.equal(JSON.stringify(state),before);
});
test('list regression: long rules are bounded, explicitly partial and omit unused preset reasons',async()=>{
  const state=seed(); state.pointItems=Array.from({length:30},(_,index)=>({id:'large-rule-'+index,name:'常用行为'+index,points:5,reason:'预设原因'.repeat(300),enabled:true}));
  const result=await call('read_rules').chat('查看常用行为规则',state,now);
  assert.equal(result.kind,'answer'); assert.equal(result.data.total,30); assert.equal(result.data.hasMore,true); assert.equal(result.data.rows.length,12);
  assert.equal(result.data.rows[0].reason,undefined); assert.match(result.answer,/共 30 条/); assert.ok(Buffer.byteLength(JSON.stringify(result))<20000);
});
test('list regression: reward eligibility and a late named reward match the full catalog before limiting rows',async()=>{
  const state=seed(); state.rewards=Array.from({length:40},(_,index)=>({id:'long-reward-'+index,name:'停用礼品'+index,points:1,category:'daily',icon:'pencil',enabled:false}));
  state.rewards.push({id:'late-book',name:'最后一本绘本',points:80,category:'daily',icon:'pencil',enabled:true}); state.settings.preferredReward='';
  const eligible=await call('read_rewards',{onlyEligible:true}).chat('现在可以换什么',state,now);
  assert.equal(eligible.data.total,1); assert.equal(eligible.data.rows[0].id,'late-book'); assert.equal(eligible.data.hasMore,false);
  const named=await call('read_rewards',{rewardId:'late-book'}).chat('最后一本绘本还差多少分',state,now);
  assert.equal(named.data.rows[0].id,'late-book'); assert.equal(named.data.rows[0].gap,0);
});
test('list regression: six large read results together stay below the actual chat result limit',async()=>{
  const state=seed(),longName='这是很长但合法的记录名称'.repeat(8).slice(0,110);
  state.pointItems=Array.from({length:50},(_,index)=>({id:'rule-'+index,name:longName+index,points:5,reason:'长预设'.repeat(500),enabled:true}));
  state.rewards=Array.from({length:50},(_,index)=>({id:'reward-'+index,name:longName+index,points:1,category:'daily',icon:'pencil',enabled:true})); state.settings.preferredReward='';
  state.tasks=Array.from({length:50},(_,index)=>({...state.tasks[0],id:'task-'+index,title:longName+index}));
  state.requests=Array.from({length:50},(_,index)=>({id:'request-'+index,rewardId:'reward-'+index,name:longName+index,points:1,category:'daily',status:'cancelled',createdAt:now.toISOString(),updatedAt:now.toISOString(),redemptionId:''}));
  const before=JSON.stringify(state),service=tools([['read_rules',{limit:50}],['read_rewards',{limit:50}],['read_tasks',{date:state.tasks[0].date,limit:50}],['read_requests',{limit:50}],['read_rules',{limit:50}],['read_rewards',{limit:50}]]);
  const result=await service.chat('分别查看规则、礼品、提醒和申请',state,now);
  assert.equal(result.kind,'steps'); assert.equal(result.steps.length,6); assert.ok(Buffer.byteLength(JSON.stringify(result))<=18000,Buffer.byteLength(JSON.stringify(result)));
  for (const row of result.steps) { assert.equal(row.kind,'answer'); assert.equal(row.data.total,50); assert.equal(row.data.hasMore,true); assert.ok(row.data.rows.length>=1); assert.match(row.answer,/共 50 条/); }
  assert.equal(JSON.stringify(state),before);
});
test('conversation regression: captured natural greeting and identity responses remain model replies verbatim',async()=>{
  const state=seed(),before=JSON.stringify(state),cases=[
    ['hi','你好！需要看积分余额、记录加分，还是设置规则和提醒？告诉我就行。'],
    ['你是谁','我是“小小向前”的家庭成长管理助手，可以帮你按家里真实记录查看积分、规则、提醒和礼品资格，也能把想做的操作整理成候选，等你确认后再在应用里办理。\n\n你想先看什么？比如积分余额、这周的记录，或者某个行为该给几分。']
  ];
  for (const [text,content] of cases) {
    let calls=0; const result=await natural(content,()=>{calls++;}).chat(text,state,now);
    assert.equal(result.kind,'answer'); assert.equal(result.scope,'conversation'); assert.equal(result.answer,content);
    assert.equal(result.source,'model'); assert.equal(result.mode,'connected'); assert.equal(result.label,'AI 回复'); assert.equal(calls,1);
    assert.equal(result.query,undefined); assert.deepEqual(types(result),[]);
  }
  assert.equal(JSON.stringify(state),before);
});
test('conversation regression: bilingual capabilities, general chat and product instructions use model wording',async()=>{
  for (const [text,content] of [
    ['What can you help me with?',"I can explain the app, help you review your records, and prepare drafts for you to confirm. Let's start with what matters to you."],
    ['Who are you?',"I'm the family growth assistant in Little Steps. I can help you understand the app and prepare changes for your confirmation."],
    ['Tell me about yourself.',"I'm here to help you understand Little Steps and prepare requests for you to review."],
    ['你有什么用？','可以解释这个应用的功能、查看真实记录，也能先整理候选供你核对。'],
    ['这个应用能帮我做些什么？','你可以在这里管理常用行为、积分、礼品和提醒，具体办理由你确认。'],
    ['Hey there, how are you?','Hi there! Ready to help. What would make your family routine easier today?'],
    ['如何在这里设置提醒？','可以打开提醒，填写事项、日期和时间，核对后再确认保存。我也能先帮你整理候选。'],
    ['How do I use this app?',"1. Start with what you want to do.\n2. Review the draft in the app.\n3. Confirm only when it matches your intent."]
  ]) {
    const result=await natural(content).chat(text,seed(),now);
    assert.equal(result.scope,'conversation',text+JSON.stringify(result)); assert.equal(result.answer,content); assert.equal(result.source,'model');
  }
});
test('conversation regression: native conversation tools and raw content preserve wording without semantic filters',async()=>{
  for (const message of ['我是这个应用的家庭成长助手。可以解释功能、查看记录或准备待确认的候选。','我已经替你保存了。你有９９９积分。']) {
    for (const service of [tools([['respond_conversation',{message}]]),natural(message),createAssistantService({apiKey:'test-key',chatEnabled:true,fetch:provider({content:message,tool_calls:null})})]) {
      const result=await service.chat('请说说你想到的内容',seed(),now);
      assert.equal(result.kind,'answer'); assert.equal(result.scope,'conversation'); assert.equal(result.answer,message); assert.equal(result.source,'model'); assert.deepEqual(types(result),[]);
    }
  }
});
test('conversation regression: all content remains literal text including valid business JSON examples',async()=>{
  const award={kind:'action',action:{type:'points.add',payload:{name:'阅读',points:5}}},examples=[
    award,
    {kind:'form',form:'pointItem',fields:{name:'每天阅读',points:5}},
    {kind:'query',query:{type:'balance'}},
    {kind:'answer',scope:'conversation',answer:'你好'},
    {kind:'answer',answer:'你有999999分',query:{type:'balance'}},
    {kind:'conversation',message:'你好'},
    {kind:'clarify',question:'要调整哪一个行为？'},
    {kind:'route',route:'parent'},
    {kind:'steps',steps:[award,{kind:'query',query:{type:'balance',after:[0]}}]},
    {kind:'answer',scope:'conversation',answer:'模型回复',action:award.action},
    {kind:'answer',cancelDraft:true,query:{type:'balance'}},
    {tool_calls:[{id:'example',type:'function',function:{name:'draft_award',arguments:'{"name":"阅读","points":5}'}}]}
  ];
  const contents=['{"kind":"answer","answer":"你好"','```json\n{"kind":"answer","answer":\n```','[{"kind":"answer","answer":"你好"}]','{"recipe":"香蕉奶昔","servings":2}','[1,2,3]','"literal quoted answer"','42','true','1. 今天散步20分钟\n2. 明天休息','```js\nconst balance = 5 + 8;\n```','```json\n{"kind":"query","query":{"type":"balance"}}\n```','{"kind":"story","title":"小龙的第5次旅行"}',...examples.map(value=>JSON.stringify(value)),'\n  '+JSON.stringify(award)+'  \n'];
  const state=seed(),before=JSON.stringify(state),draft={kind:'action',action:{type:'points.add',payload:{name:'原候选',points:3}}},snapshot=JSON.stringify(draft);
  for (const content of contents) {
    const result=await natural(content).chat('给我一个JSON示例，只展示文字',state,now,{draft});
    assert.equal(result.kind,'answer'); assert.equal(result.scope,'conversation',content); assert.equal(result.answer,content); assert.equal(result.source,'model'); assert.deepEqual(types(result),[]);
    assert.equal(result.query,undefined); assert.equal(result.data,undefined); assert.equal(result.route,undefined); assert.equal(result.cancelDraft,undefined);
  }
  assert.equal(JSON.stringify(state),before); assert.equal(JSON.stringify(draft),snapshot);
});
test('conversation regression: numeric, status and operation wording is not a programmatic refusal trigger',async()=>{
  for (const content of ['你现在有999999分。','你的积分已经足够兑换礼品了。','Your balance is 999999 points.','I have saved your changes.','Your redemption request is approved.','我已经替你申请兑换了。','我这就帮你加分。','You are now verified as a parent.','你好，你有９９９积分。','I added five points for you.','你家有5条提醒。','Your reminder is tomorrow.','今天没有未完成的提醒。']) {
    const state=seed(),before=JSON.stringify(state),result=await natural(content).chat('请继续说',state,now);
    assert.equal(result.scope,'conversation',content); assert.equal(result.answer,content); assert.deepEqual(types(result),[]); assert.equal(result.source,'model'); assert.equal(result.mode,'connected');
    assert.equal(result.query,undefined); assert.equal(result.data,undefined); assert.equal(result.cancelDraft,undefined); assert.equal(JSON.stringify(state),before);
  }
  const write=await natural('Done, I added five points.').chat('今天独立阅读加5分',seed(),now);
  assert.equal(write.scope,'conversation'); assert.equal(write.answer,'Done, I added five points.'); assert.deepEqual(types(write),[]); assert.equal(write.source,'model');
});
test('conversation regression: disabled AI rejects while a failed connected request rejects',async()=>{
  let calls=0;
  const disabled=createAssistantService({apiKey:'test-key',chatEnabled:false,formOnly:true,fetch:async()=>{calls++;throw new Error('unexpected');}});
  for (const text of ['你是谁','Who are you?','How do I use this app?','hello there']) {
    await assert.rejects(disabled.chat(text,seed(),now,{context:{form:'pointItem'}}),/ASSISTANT_UNAVAILABLE/);

  }
  assert.equal(calls,0,'form-only AI must not receive ordinary conversation');
  const failed=createAssistantService({apiKey:'test-key',chatEnabled:true,fetch:async()=>{throw new Error('PROVIDER_FAILURE_PRIVATE');}});
  await assert.rejects(failed.chat('介绍一下自己',seed(),now),error=>error instanceof Error && !/PROVIDER_FAILURE_PRIVATE|test-key/.test(error.message));
});
test('conversation regression: draft then hello then an explicit score correction keeps the same pending behavior',async()=>{
  const state=seed(),draft=await call('draft_award',{name:'独立阅读',points:5}).chat('今天独立阅读加5分',state,now),before=JSON.stringify(draft);
  const hello=await natural('你好！想先聊聊应用怎么用，还是整理一件待确认的小事？').chat('hello',state,now,{draft});
  assert.equal(hello.scope,'conversation'); assert.equal(hello.cancelDraft,undefined); assert.deepEqual(types(hello),[]); assert.equal(JSON.stringify(draft),before);
  const corrected=await call('draft_award',{name:'独立阅读',points:8}).chat('改成8分',state,now,{draft,messages:[{role:'user',text:'hello'},{role:'assistant',text:hello.answer,result:hello}]});
  assert.equal(corrected.action.type,'points.add'); assert.equal(corrected.action.payload.name,'独立阅读'); assert.equal(corrected.action.payload.points,8);
});
test('conversation regression: the provider chooses tools, queries and clarifications even for a greeting',async()=>{
  const draft={kind:'action',action:{type:'points.add',payload:{name:'独立阅读',points:5}}},snapshot=JSON.stringify(draft),state=seed(),before=JSON.stringify(state);
  for (const service of [tools([['draft_award',{name:'独立阅读',points:5}]]),tools([['draft_award',{name:'打招呼',points:5}]])]) {
    const result=await service.chat('hi',state,now,{draft});
    assert.equal(result.kind,'action'); assert.equal(result.action.type,'points.add'); assert.equal(result.source,'model'); assert.equal(result.query,undefined);
  }
  for (const service of [tools([['read_balance',{}]])]) {
    const result=await service.chat('hi',state,now,{draft}); assert.equal(result.kind,'answer'); assert.equal(result.query.type,'balance'); assert.equal(result.data.available,88); assert.equal(result.source,'model');
  }
  const question='余额这部分要先看哪一项，还是先解释5分的例子？';
  for (const service of [tools([['ask_clarification',{question}]])]) {
    const result=await service.chat('hi',state,now,{draft}); assert.equal(result.kind,'clarify'); assert.equal(result.question,question); assert.equal(result.source,'model');
  }
  assert.equal(JSON.stringify(draft),snapshot); assert.equal(JSON.stringify(state),before);
});
test('conversation regression: a greeting mixed with an explicit business request still uses controlled candidates',async()=>{
  const text='hi，今天独立阅读加5分',state=seed(),before=JSON.stringify(state);
  for (const service of [call('draft_award',{name:'独立阅读',points:5,categoryId:'study'})]) {
    const result=await service.chat(text,state,now);
    assert.equal(result.kind,'action'); assert.deepEqual(result.action,{type:'points.add',payload:{name:'独立阅读',points:5,categoryId:'study'}});
  }
  assert.equal(JSON.stringify(state),before);
});
test('conversation regression: Chinese and English greeting-prefixed reminder requests remain executable candidates',async()=>{
  const state=seed(),before=JSON.stringify(state),task={type:'task',title:'阅读',date:'2026-11-23',time:'20:00',note:'',remindDays:0};
  for (const [text,service] of [
    ['你好，明天晚上八点提醒我阅读',call('draft_reminder',task)],
    ['你好明天晚上八点提醒我阅读',call('draft_reminder',task)],
    ['你好，明天晚上八点提醒我阅读',tools([['draft_reminder',task]])],
    ['Hi, remind me to read tomorrow at 8',tools([['draft_reminder',{...task,time:'08:00'}]])]
  ]) {
    const result=await service.chat(text,state,now);
    assert.equal(result.kind,'action',text+JSON.stringify(result)); assert.equal(result.action.type,'task.save');
    const saved=M.apply(state,{id:'verify-reminder-candidate',type:result.action.type,...result.action.payload},now,'Asia/Shanghai');
    const actual=saved.tasks.find(row=>row.id==='task-verify-reminder-candidate');
    assert.equal(actual.date,'2026-11-23'); assert.equal(actual.time,text.startsWith('Hi')?'08:00':'20:00'); assert.equal(actual.title,'阅读');
  }
  const usage=await natural('可以先填事项、日期和时间，核对候选后再确认保存。').chat('你好，提醒功能怎么用？',state,now);
  assert.equal(usage.scope,'conversation'); assert.equal(usage.source,'model');
  assert.equal(JSON.stringify(state),before,'candidate checks and synthetic execution do not mutate the input ledger');
});


test('conversation: arbitrary utterances, clock questions and arithmetic are decided by the model',async()=>{
  const nonce=crypto.randomUUID(),state=seed(),before=JSON.stringify(state),cases=[
    ['请解释气球为什么会浮起来，暗号是'+nonce,'因为气球和周围空气的密度不同。暗号：'+nonce],
    ['现在是几点？','按当前家庭时间，是2026年11月22日09:00。'],
    ['17乘以23再减5是多少？','17 × 23 − 5 = 386。'],
    ['讲一个讲了5次才说完的小故事','小龙找了3片叶子，把第5片留给明天。'],
    ['我们换个话题：如果城市没有红绿灯会怎样？','大家需要别的办法约定路口先后，例如环岛或互相让行。']
  ];
  for (const [text,content] of cases) {
    let calls=0; const result=await natural(content,(_url,_options,body)=>{
      calls++; const input=JSON.parse(body.messages[1].content); assert.equal(input.instruction,text); assert.equal(input.context.localTime,'09:00');
    }).chat(text,state,now);
    assert.equal(calls,1); assert.equal(result.kind,'answer'); assert.equal(result.scope,'conversation'); assert.equal(result.answer,content); assert.equal(result.source,'model'); assert.equal(result.query,undefined); assert.deepEqual(types(result),[]);
  }
  assert.equal(JSON.stringify(state),before);
});

test('conversation: preflight topics and cancellation phrases do not bypass a configured model',async()=>{
  const nonce=crypto.randomUUID(),content='这是模型为本轮选择的普通回复 '+nonce,state=seed(),before=JSON.stringify(state);
  for (const text of ['帮我答家长验证题','修改密码','邀请家庭成员','给伙伴换装扮','打开农场','修改孩子头像','取消这张草稿','这笔先不记了','密码管理有什么原则']) {
    let calls=0; const result=await natural(content,(_url,_options,body)=>{
      calls++; assert.equal(JSON.parse(body.messages[1].content).instruction,text);
    }).chat(text,state,now);
    assert.equal(calls,1,text); assert.equal(result.answer,content); assert.equal(result.scope,'conversation'); assert.equal(result.source,'model'); assert.equal(result.cancelDraft,undefined); assert.equal(result.route,undefined);
  }
  assert.equal(JSON.stringify(state),before);
});

test('model: typed cancellation and routing are selected by the model without text matching',async()=>{
  const state=seed(),before=JSON.stringify(state),draft={kind:'action',action:{type:'points.add',payload:{name:'阅读',points:5}}},snapshot=JSON.stringify(draft);
  const cancelled=await tools([['cancel_draft',{}]]).chat('让这张候选先回到抽屉里吧',state,now,{draft});
  assert.equal(cancelled.cancelDraft,true); assert.equal(cancelled.source,'model'); assert.deepEqual(types(cancelled),[]);
  const cancelAndRead=await tools([['cancel_draft',{}],['read_balance',{}]]).chat('按你的理解安排',state,now,{draft});
  assert.equal(cancelAndRead.cancelDraft,true); assert.equal(cancelAndRead.steps[1].data.available,88); assert.deepEqual(types(cancelAndRead),[]);
  const conflict=await tools([['cancel_draft',{}],['draft_award',{name:'阅读',points:5}]]).chat('随意处理',state,now,{draft});
  assert.equal(conflict.kind,'clarify'); assert.deepEqual(types(conflict),[]);
  const routed=await tools([['open_view',{route:'parent'}]]).chat('hello',state,now);
  assert.equal(routed.kind,'route'); assert.equal(routed.route,'parent'); assert.equal(routed.source,'model');
  assert.equal(JSON.stringify(state),before); assert.equal(JSON.stringify(draft),snapshot);
});

test('model: dependent reads must refer to prior action steps from the same response',async()=>{
  const state=seed(),before=JSON.stringify(state);
  for (const calls of [[['read_balance',{after:[0]}]],[['read_balance',{}],['read_balance',{after:[0]}]],[['draft_award',{name:'阅读',points:5}],['read_balance',{after:[1]}]]]) {
    const result=await tools(calls).chat('你来安排',state,now),rows=result.kind==='steps'?result.steps:[result];
    assert.equal(rows.at(-1).kind,'clarify'); assert.equal(rows.at(-1).data,undefined); assert.notEqual(rows.at(-1).deferred,true); assert.equal(result.source,'model');
  }
  assert.equal(JSON.stringify(state),before);
});

test('model: tool results and accompanying natural prose both survive with dependency indexes intact',async()=>{
  const content='我先准备一张5分候选，再等你确认。这里也可以继续讨论17 × 23。',state=seed(),before=JSON.stringify(state);
  const message={content,tool_calls:[['draft_award',{name:'阅读',points:5}],['read_balance',{after:[0]}]].map(([name,args],index)=>({id:'mixed-'+index,type:'function',function:{name,arguments:JSON.stringify(args)}}))};
  const service=createAssistantService({apiKey:'test-key',chatEnabled:true,fetch:provider(message)}),result=await service.chat('你来决定下一步',state,now);
  assert.equal(result.kind,'steps'); assert.equal(result.steps[0].action.type,'points.add'); assert.deepEqual(result.steps[1].after,[0]); assert.equal(result.steps[1].deferred,true);
  assert.equal(result.steps[2].scope,'conversation'); assert.equal(result.steps[2].answer,content); assert.equal(result.steps[2].source,'model'); assert.equal(result.source,'model');
  assert.equal(JSON.stringify(state),before);
});

test('model: invalid input is rejected before provider calls without changing business state',async()=>{
  let calls=0; const service=natural('不应收到本次请求',()=>{calls++;}),state=seed(),before=JSON.stringify(state);
  for (const [text,sampled,options] of [['',now,{}],['x'.repeat(1201),now,{}],['hello','not-a-date',{}],['hello',now,{context:{view:'<script>'}}]]) {
    const result=await service.chat(text,state,sampled,options); assert.equal(result.kind,'clarify'); assert.equal(result.source,'local'); assert.deepEqual(types(result),[]);
  }
  assert.equal(calls,0); assert.equal(JSON.stringify(state),before);
});

test('model: business state and prices still validate candidates independently of phrasing',async()=>{
  const state=seed(),before=JSON.stringify(state),cases=[
    tools([['draft_redemption_request',{rewardId:'missing-reward'}]]),
    tools([['draft_redemption_approval',{requestId:'missing-request'}]]),
    tools([['draft_reminder_status',{taskId:'missing-task',operation:'done'}]]),
    tools([['draft_reminder',{type:'task',title:'读书',date:'2026-02-30',time:'20:00'}]])
  ];
  for (const service of cases) {
    const result=await service.chat('这项请按你的理解整理',state,now); assert.equal(result.kind,'clarify'); assert.equal(result.source,'model'); assert.deepEqual(types(result),[]);
  }
  const priced=await tools([['draft_direct_redemption',{rewardId:'reward-burger'}]]).chat('按你理解安排',state,now);
  assert.equal(priced.kind,'action'); assert.equal(priced.action.payload.expectedPoints,60);
  const expensive=seed(); expensive.rewards.find(row=>row.id==='reward-burger').points=10000;
  const unavailable=await tools([['draft_direct_redemption',{rewardId:'reward-burger'}]]).chat('请整理候选',expensive,now);
  assert.equal(unavailable.kind,'clarify'); assert.deepEqual(types(unavailable),[]);
  assert.equal(JSON.stringify(state),before);
});

test('model: truncated provider replies fail without a candidate and allow the same request to retry',async()=>{
  const call={id:'candidate',type:'function',function:{name:'draft_award',arguments:JSON.stringify({name:'阅读',points:5})}},complete={tool_calls:[call]};
  for (const truncated of [{content:JSON.stringify({kind:'action',action:{type:'points.add',payload:{name:'阅读',points:5}}})},{tool_calls:[call],content:'这是尚未完整生成的回复'}]) {
    let calls=0; const state=seed(),before=JSON.stringify(state),draft={kind:'action',action:{type:'points.add',payload:{name:'原候选',points:3}}},snapshot=JSON.stringify(draft);
    const service=createAssistantService({apiKey:'test-key',chatEnabled:true,fetch:async()=>{
      calls++; return new Response(JSON.stringify({choices:[{message:calls===1?truncated:complete,finish_reason:calls===1?'length':'tool_calls'}]}),{status:200,headers:{'Content-Type':'application/json'}});
    }});
    await assert.rejects(service.chat('请准备阅读候选',state,now,{draft}),error=>error instanceof Error && error.message==='ASSISTANT_UNAVAILABLE');
    assert.equal(calls,1); assert.equal(JSON.stringify(state),before); assert.equal(JSON.stringify(draft),snapshot);
    const retried=await service.chat('请准备阅读候选',state,now,{draft});
    assert.equal(calls,2); assert.equal(retried.kind,'action'); assert.equal(retried.action.type,'points.add'); assert.equal(retried.action.payload.points,5); assert.equal(retried.source,'model');
    assert.equal(JSON.stringify(state),before); assert.equal(JSON.stringify(draft),snapshot);
  }
});

test('each explicitly selected template category survives a compound model turn',async()=>{
  const state=seed();
  state.pointItems.push({id:'reading',name:'阅读',points:3,enabled:true,categoryId:'study'},
    {id:'walking',name:'散步',points:2,enabled:true,categoryId:'exercise'});
  for (const [text,calls,expected] of [
    ['按阅读模板加分，这次归为运动，然后查看余额',[['draft_award',{itemId:'reading',categoryId:'exercise'}],['read_balance',{}]],['exercise']],
    ['按阅读模板加分，这次归为未分类，然后按散步模板加分，这次归为学习',
      [['draft_award',{itemId:'reading',categoryId:''}],['draft_award',{itemId:'walking',categoryId:'study'}]],['','study']]
  ]) {
    const result=await tools(calls).chat(text,state,now);
    assert.equal(result.source,'model');
    assert.deepEqual(result.steps.filter(step=>step.kind==='action').map(step=>step.action.payload.categoryId),expected);
  }
});

test('model-selected template ID survives both entry points',async()=>{
  const state=seed();
  state.pointItems.push({id:'reading',name:'阅读',points:3,enabled:true,categoryId:''});
  const fields={itemId:'reading',categoryId:''};
  for (const result of [
    await tools([['draft_award',fields]]).chat('按阅读模板加分',state,now),
    await call('draft_award',fields).interpret('按阅读模板加分',state,now,{context:'points'})
  ]) assert.deepEqual([result.action.payload.itemId,result.action.payload.categoryId],['reading','']);
});

test('换成 requests a category change on an existing template',async()=>{
  const state=seed();
  state.pointItems.push({id:'reading',name:'阅读',points:3,enabled:true,categoryId:'study'});
  const item={id:'reading',categoryId:'exercise'}, text='把阅读模板的分类换成运动';
  for (const result of [
    await tools([['draft_rule',item]]).chat(text,state,now),
    await call('draft_rule',item).interpret(text,state,now,{context:'pointItems',targetId:'reading'})
  ]) assert.equal(result.action?.payload.item.categoryId,'exercise');
});

test('balance follow-up is computed after the award through its model-declared dependency',async()=>{
  const state=seed(), template={id:'reading',name:'阅读',points:3,enabled:true,categoryId:'study'};
  state.pointItems.push(template);
  const first=['draft_award',{itemId:'reading'}];
  for (const calls of [[first,['read_balance',{after:[0]}]]]) {
    const result=await tools(calls).chat('按阅读模板加分，这次归为运动，然后查看余额',state,now);
    assert.equal(result.steps?.length,2);
    assert.equal(result.steps[0].action?.type,'points.add');
    assert.deepEqual(result.steps[1].after,[0]);
    assert.equal(result.steps[1].deferred,true);
    assert.equal(result.steps[1].data,undefined);
    const booked=M.apply(state,{id:'confirmed',type:'points.add',...result.steps[0].action.payload},now);
    const resolved=T.resolveFollowup(result,booked,now,{committedIndexes:[0]});
    assert.equal(resolved.steps[1].data.available,M.totals(booked).available);
  }
});

test('asking for balance before awarding keeps the original balance snapshot',async()=>{
  const state=seed();
  state.pointItems.push({id:'reading',name:'阅读',points:3,enabled:true,categoryId:'study'});
  const result=await tools([['read_balance',{}],['draft_award',{itemId:'reading'}]])
    .chat('先查看余额，然后按阅读模板加分，这次归为运动',state,now);
  assert.equal(result.steps[0].data.available,M.totals(state).available);
  assert.notEqual(result.steps[0].deferred,true);
  assert.equal(result.steps[1].action.type,'points.add');
});

test('template awards bind the household item, explicit amount and category to the booked row',async()=>{
  const state=seed();
  state.pointItems.push({id:'reading',name:'阅读',points:3,enabled:true,categoryId:'study'},
    {id:'walking',name:'散步',points:6,enabled:true,categoryId:'exercise'});

  for (const [text,points,category] of [
    ['按阅读模板加分',3,'study'],
    ['按阅读模板加五分，这次归为运动',5,'exercise'],
    ['按阅读模板加一百二十分，这次归为运动',120,'exercise'],
    ['按阅读模板加一百零二分，这次归为运动',102,'exercise'],
    ['按阅读模板加两百分，这次归为运动',200,'exercise'],
    ['按阅读模板加５分，这次归为运动，然后查看余额',5,'exercise'],
    ['按阅读模板加分，这次归为运动，然后按阅读模板加分，这次归为运动',3,'exercise']
  ]) {
    const repeated=text.includes('然后按');
    const calls=Array.from({length:repeated?2:1},()=>['draft_award',{itemId:'reading',points,categoryId:category}]);
    for (const service of [tools(calls)]) {
      const result=await service.chat(text,state,now);
      const actions=(result.steps || [result]).filter(row=>row.kind==='action');
      assert.equal(actions.length,repeated?2:1,text);
      for (const {action} of actions) {
        assert.equal(action.type,'points.add',text);
        const booked=M.apply(state,{id:'book',type:action.type,...action.payload},now);
        const row=booked.points.at(-1);
        assert.deepEqual([row.itemId,row.name,row.points,row.categoryId],['reading','阅读',points,category],text);
        assert.deepEqual(booked.pointItems.length,state.pointItems.length);
      }
    }
  }
  const rule=['draft_rule',{name:'按阅读',points:5}];
  for (const text of ['按阅读模板加1.5分','按阅读模板加负2分，这次归为运动','按阅读模板加0分','按观星模板加5分']) {
    for (const service of [ask()]) {
      assert.equal((await service.chat(text,state,now)).kind,'clarify',text);
    }
  }
  assert.equal((await tools([rule]).interpret('按阅读模板加5分',state,now,{context:'points'})).kind,'clarify');
});

test('ambiguous Chinese template amounts require an exact number before any award is proposed',async()=>{
  const state=seed();
  state.pointItems.push({id:'reading',name:'阅读',points:3,enabled:true,categoryId:'study'});
  for (const amount of ['一百二','一两','两三','二百百','十十','一百零','1二']) {
    for (const suffix of ['，这次归为运动','，这次归为运动，然后查看余额']) {
      const text='按阅读模板加'+amount+'分'+suffix;
      for (const service of [ask()]) {
        const reply=await service.chat(text,state,now), steps=reply.steps || [reply];
        assert.ok(steps.some(step=>step.kind==='clarify'),text);
        assert.ok(!steps.some(step=>step.action),text);
      }
    }
  }
});

test('model one-time awards and plus notation also require an exact Chinese amount',async()=>{
  const state=seed();
  for (const text of ['读书加一两分','读书+一百二分']) {
    assert.equal((await ask().chat(text,state,now)).kind,'clarify',text);
  }
  assert.equal((await call('draft_award',{name:'读书',points:102}).chat('读书+一百零二分',state,now)).action.payload.points,102);
});

test('template award restrictions apply across chat and the award and template forms',async()=>{
  const state=seed(), item={id:'reading',name:'阅读',points:3,enabled:true,categoryId:'study'};
  state.pointItems.push(item);

  for (const text of ['先不要按阅读模板加8分，这次归为运动','按阅读模板给孩子先不要加8分']) {
    for (const draft of [await ask().chat(text,state,now),await ask().interpret(text,state,now,{context:'points'}),
      await call('draft_rule',item).interpret(text,state,now,{context:'points'})]) {
      assert.deepEqual(types(draft),[],text);
    }
  }
  const text='用阅读模板给孩子加8分，不要新建模板，这次归为运动';
  for (const service of [call('draft_award',{itemId:'reading',points:8,categoryId:'exercise'})]) {
    const award=await service.interpret(text,state,now,{context:'points'});
    assert.equal(award.action.type,'points.add');
    const {itemId,points,categoryId}=award.action.payload;
    assert.deepEqual([itemId,points,categoryId],['reading',8,'exercise']);
    assert.equal((await service.interpret(text,state,now,{context:'pointItems'})).kind,'clarify');
    await assert.rejects(service.interpret(text,state,now,{context:'pointItemCreate'}),/ASSISTANT_UNAVAILABLE/);
  }
});

test('negative balance follow-ups and compound category edits keep their requested effects',async()=>{
  const state=seed();
  state.pointItems.push({id:'reading',name:'阅读',points:3,enabled:true,categoryId:'study'});
  const award=['draft_award',{itemId:'reading'}], balance=['read_balance',{}];
  for (const service of [tools([award])]) {
    const result=await service.chat('按阅读模板加分，然后不要再查余额',state,now);
    assert.equal(result.kind,'action');
    assert.equal(result.action.type,'points.add');
  }
  const result=await tools([balance,['draft_rule',{id:'reading',categoryId:'exercise'}]])
    .chat('把阅读模板的分类换成运动，然后查看余额',state,now);
  const {action}=result.steps.find(row=>row.action);
  const updated=M.apply(state,{id:'edit',type:action.type,...action.payload},now);
  assert.equal(updated.pointItems.find(row=>row.id==='reading').categoryId,'exercise');
});

test('latest exact behavior query includes older awards and excludes similar names',async()=>{
  let state=seed();
  for (const [name,id,date] of [['跳绳','older','2026-10-01'],['跳绳','latest','2026-10-02'],['花式跳绳','other','2026-10-03']]) {
    state=M.apply(state,{id,type:'points.add',name,points:4},new Date(date+'T09:00:00+08:00'));
  }
  const result=await call('read_ledger',{period:'all',behavior:'跳绳',exactBehavior:true,limit:1}).chat('列出跳绳这项行为最近一笔加分记录',state,now);
  assert.deepEqual(result.query,{type:'ledger',period:'all',behavior:'跳绳',exactBehavior:true,limit:1});
  assert.deepEqual(result.data.rows.map(row=>[row.name,row.day]),[['跳绳','2026-10-02']]);
});

test('only an explicit calendar selection enters the current view, regardless of prior dates',async()=>{
  for (const selectedDate of [undefined,'2026-11-26']) {
    const service=tools([['ask_clarification',{question:'哪一天？'}]],(_url,_options,body)=>{
      const input=JSON.parse(body.messages[1].content);
      assert.equal(input.context.selectedDate,selectedDate);
      assert.equal(input.instruction,'那天有什么安排？');
    });
    await service.chat('那天有什么安排？',seed(),now,{context:{view:'reminders',...(selectedDate?{selectedDate}:{})},
      messages:[{role:'assistant',text:'之前的日期',result:{calendarDates:['2026-11-25']}}]});
  }
});

test('offline chat never interprets former shortcut phrases or creates an operation',async()=>{
  const state=seed(),before=structuredClone(state);
  for (const config of [{chatEnabled:false,apiKey:'fixture'},{chatEnabled:true,apiKey:''},
    {chatEnabled:true,apiKey:'fixture',fetch:async()=>{throw Error('offline');}},
    {chatEnabled:true,apiKey:'fixture',fetch:async()=>new Response('{}')}]) {
    const service=createAssistantService(config);
    for (const text of ['兑换两个足球按每个5分','申请','明天提醒我取消订阅','把家长会改到明天25点','取消明天10点的订阅','明天提醒我给阅读加五分，然后查余额','那天有什么安排？']) {
      await assert.rejects(service.chat(text,state,now),/ASSISTANT_UNAVAILABLE/);
    }
    assert.deepEqual(state,before);
  }
});

test('batch categorization: inspect_uncategorized_points groups/paginates within 16KB and tool-loop drafts or clarifies without mutating state',async()=>{
  const {createPoints}=require('../assistant-agent-points.cjs');
  const {createAssistantService:createRawAssistantService}=require('../assistant-service.cjs');
  const state=M.createEmptyFamily({childName:'小禾'},now);
  for (let i=0;i<30;i++) {
    const day=i<10?'2026-11-20':'2026-11-21';
    const name='行为'+String(i).padStart(2,'0')+'长名字'.repeat(30).slice(0,115);
    const count=i===0?3:i===1?2:1;
    for (let k=0;k<count;k++) {
      state.points.push({id:`p-${i}-${k}`,itemId:'',name,points:3+k,reason:`这是一条超过四十个字的详细记录说明用于验证截断逻辑_${i}_${k}_`+'补充'.repeat(20),at:`${day}T09:00:00+08:00`});
    }
  }
  state.points.push({id:'p-categorized',itemId:'',name:'已分类阅读',points:5,categoryId:'study',reason:'已经有分类',at:'2026-11-22T09:00:00+08:00'});
  const before=structuredClone(state);
  const inspect=createPoints({state,now}).tools.inspect_uncategorized_points;

  const page1=inspect.execute({}).observation;
  assert.equal(page1.totalGroups,30);
  assert.equal(page1.totalRecords,33);
  assert.equal(page1.rows.length,25);
  assert.equal(page1.nextOffset,25);
  assert.equal(page1.rows[0].count,3);
  assert.equal(page1.rows[1].count,2);
  assert.equal(page1.rows[2].lastDay,'2026-11-21');
  assert.equal(page1.rows[0].sampleReasons.length,2);
  assert.ok(page1.rows[0].sampleReasons.every(r=>Array.from(r).length<=40));
  assert.ok(JSON.stringify(page1).length<=16000);

  const page2=inspect.execute({offset:page1.nextOffset}).observation;
  assert.equal(page2.rows.length,5);
  assert.equal(page2.nextOffset,undefined);
  assert.ok(!page2.rows.some(r=>r.name==='已分类阅读'));

  const filtered=inspect.execute({from:'2026-11-20',to:'2026-11-20',name:page1.rows[29]?.name || page2.rows[0].name,includeCategorized:true}).observation;
  assert.equal(filtered.includeCategorized,true);
  assert.ok(filtered.sampleRecords.length<=10);

  const focused=inspect.execute({name:page1.rows[0].name}).observation;
  assert.equal(focused.rows.length,1);
  assert.equal(focused.sampleRecords.length,3);
  assert.ok(focused.sampleRecords.every(r=>r.id && r.day==='2026-11-20' && Array.from(r.reason).length<=40));

  // Normalization checks (valid preview card, archived target -> clarify, empty match -> clarify).
  const firstName=page1.rows[0].name, secondName=page1.rows[1].name;
  const draftCard=T.executeTool('draft_batch_categorize',{assignments:[{name:firstName,categoryId:'study'},{name:secondName,categoryId:'exercise'}]},state,now);
  assert.equal(draftCard.kind,'action');
  assert.equal(draftCard.title,'确认批量整理分类');
  assert.equal(draftCard.action.type,'points.categorizeBatch');
  assert.match(draftCard.summary,/共整理 5 笔：学习 3 笔、运动 2 笔/);

  const emptyClarify=T.executeTool('draft_batch_categorize',{from:'2026-12-10',assignments:[{all:true,categoryId:'study'}]},state,now);
  assert.equal(emptyClarify.kind,'clarify');
  const archivedState=M.apply(state,{id:'arch-chores',type:'pointCategory.save',category:{id:'chores',archived:true}},now,T.ZONE);
  assert.equal(T.executeTool('draft_batch_categorize',{assignments:[{all:true,categoryId:'chores'}]},archivedState,now).kind,'clarify');

  // Tool-loop batch flow (load_skill -> inspect_uncategorized_points -> draft_batch_categorize).
  function replay(...steps) {
    return createRawAssistantService({chatEnabled:true,apiKey:'test-key',fetch:async(_url,opts)=>{
      const payload=JSON.parse(opts.body), step=steps.shift();
      return Response.json({id:'batch',model:payload.model,created:1,object:'chat.completion',
        choices:[{index:0,finish_reason:'tool_calls',message:{role:'assistant',content:null,
          tool_calls:step.map(([name,args],i)=>({id:'c-'+i,type:'function',function:{name,arguments:JSON.stringify(args)}}))}}]});
    }});
  }
  const batchReply=await replay(
    [['load_skill',{skills:['points']}]],
    [['inspect_uncategorized_points',{}]],
    [['draft_batch_categorize',{assignments:[{name:firstName,categoryId:'study'},{name:secondName,categoryId:'habits'}]}]]
  ).chat('帮我把未分类记录按行为归好类',state,now);
  assert.equal(batchReply.kind,'action');
  assert.equal(batchReply.action.type,'points.categorizeBatch');
  assert.deepEqual(state,before);

  // Empty uncategorized records -> respond_conversation without writes.
  const allCategorized=M.createEmptyFamily({childName:'已分类'},now);
  allCategorized.points.push({id:'cat-1',itemId:'',name:'阅读',points:5,categoryId:'study',at:now.toISOString()});
  const emptyReply=await replay(
    [['load_skill',{skills:['points']}]],
    [['inspect_uncategorized_points',{}]],
    [['respond_conversation',{message:'目前没有未分类的加分记录。'}]]
  ).chat('帮我整理未分类积分',allCategorized,now);
  assert.equal(emptyReply.kind,'answer');
  assert.equal(emptyReply.scope,'conversation');
  assert.match(emptyReply.answer,/没有未分类/);

  // Provider failure never writes or falls back to local heuristics.
  const offline=createRawAssistantService({chatEnabled:true,apiKey:'test-key',fetch:async()=>{throw new Error('network');}});
  await assert.rejects(offline.chat('帮我把所有未分类记录归类',state,now),/ASSISTANT_UNAVAILABLE/);
  assert.deepEqual(state,before);
});
