'use strict';
process.env.TZ = 'Asia/Shanghai';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../model.js');
const A = require('../assistant.js');
const {createAssistantService} = require('./assistant-fixture.cjs');
const now = new Date('2026-11-15T12:30:00+08:00');
function seed() { return M.createSeed(now); }
test('Mandarin dictation separates replaced interim words from final segments without losing repeated words', () => {
  const recognition = {};
  A.configureSpeech(recognition);
  assert.deepEqual(recognition, {lang:'zh-CN', continuous:true, interimResults:true, maxAlternatives:3});
  const final = words => Object.assign([{transcript:words, confidence:0.94}], {isFinal:true});
  const first = final('好好');
  assert.deepEqual(A.speechTranscript([first, [{transcript:'书'}]]),
    {finalText:'好好', interimText:'书', uncertain:false});
  assert.deepEqual(A.speechTranscript([first, final('收好书包')]),
    {finalText:'好好收好书包', interimText:'', uncertain:false});
});
test('Speech keeps the leading transcript even when another candidate matches a family term', () => {
  function hear(leading, alternative, hints, confidence = 0.92) {
    const segment = Object.assign([{transcript:leading, confidence}, {transcript:alternative, confidence:0.90}], {isFinal:true});
    return A.speechTranscript([segment], hints);
  }
  assert.deepEqual(hear('给晨月加五分', '给晨悦加五分', ['晨悦']),
    {finalText:'给晨月加五分', interimText:'', uncertain:true});
  assert.equal(hear('给晨月加五分', '给晨悦加五分', ['晨月', '晨悦']).finalText, '给晨月加五分');
  assert.deepEqual(hear('给晨月加五分', '给晨悦加十分', ['晨悦']),
    {finalText:'给晨月加五分', interimText:'', uncertain:true});
  assert.equal(hear('查积分', '查积分', [], 0).uncertain, true);
  assert.equal(hear('提醒我去买书', '提醒我去卖书', []).uncertain, true);
  assert.equal(hear('提醒我买书。', '提醒我买书', []).uncertain, true);
});

function connected(message, overrides = {}) {
  const requests = [];
  const service = createAssistantService({
    apiKey:'test-key',chatEnabled:true,baseUrl:'https://example.test/v1',
    fetch:async (url, options) => {
      requests.push({url,options,body:JSON.parse(options.body)});
      return Response.json({choices:[{message}]});
    }, ...overrides
  });
  return {service,requests};
}
function tool(name,args) {
  return {type:'function',function:{name,arguments:JSON.stringify(args)}};
}
async function draft(text,state,context,name,args,targetId = '') {
  const {service,requests} = connected({tool_calls:[tool(name,args)]});
  const before = JSON.stringify(state);
  const result = await service.interpret(text,state,now,{context,targetId});
  assert.equal(requests.length,1);
  assert.equal(result.source,'model');
  assert.equal(result.mode,'connected');
  assert.equal(JSON.stringify(state),before);
  return result;
}

test('every editor sends the original words to the same chat provider and uses its response', async () => {
  const state = seed(), before = JSON.stringify(state);
  const text = '明天七点半提醒带水杯，顺便加五分';
  for (const context of ['general','points','pointItems','pointItemCreate']) {
    const {service,requests} = connected({content:'请确认要先办哪一项。'});
    const result = await service.interpret(text,state,now,{context});
    assert.equal(result.kind,'answer');
    assert.equal(result.source,'model');
    assert.equal(result.answer,'请确认要先办哪一项。');
    assert.equal(requests.length,1);
    const {url,options,body} = requests[0];
    assert.equal(url,'https://example.test/v1/chat/completions');
    assert.equal(options.redirect,'error');
    assert.equal(new Headers(options.headers).get("Authorization"),'Bearer test-key');
    assert.ok(body.tools.length);
    assert.equal(JSON.parse(body.messages.at(-1).content).instruction,text);
  }
  assert.equal(JSON.stringify(state),before);
});

test('disabled or unconfigured AI never sends words or falls back, including with legacy form-only settings', async () => {
  for (const overrides of [{apiKey:''},{chatEnabled:false},{chatEnabled:false,formOnly:true}]) {
    const {service,requests} = connected({content:'unexpected'},overrides);
    assert.equal(service.status().mode,'unavailable');
    for (const context of ['general','points','pointItems','pointItemCreate']) {
      await assert.rejects(service.interpret('阅读加5分',seed(),now,{context}),/ASSISTANT_UNAVAILABLE/);
    }
    assert.deepEqual(requests,[]);
  }
});
test('timeout, malformed, oversized and rejected model replies fail explicitly without provider details', async () => {
  for (const fetch of [
    async () => { throw Error('private test-key'); },
    async () => new Response('private test-key',{status:500}),
    async () => new Response('not json'),
    async () => new Response('x'.repeat(262145)),
    async () => new Response('x',{headers:{'content-length':'262145'}}),
    async (_,opts) => new Promise((_,reject) => opts.signal.addEventListener('abort',()=>reject(Error('timeout'))))
  ]) {
    const {service} = connected(null,{fetch,timeoutMs:30});
    await assert.rejects(service.interpret('阅读加5分',seed(),now),{message:'ASSISTANT_UNAVAILABLE'});
  }
});

test('model chooses reminders, times and rewards while domain validation prevents bad drafts', async () => {
  const state = seed();
  for (const [text,date,time] of [
    ['明天早上七点半提醒带水杯','2026-11-16','07:30'],['明晚七点提醒带水杯','2026-11-16','19:00'],
    ['下周三提醒带水杯','2026-11-18',''],['2026年11月25日下午三点提醒带水杯','2026-11-25','15:00']
  ]) {
    const task = {type:'task',title:'带水杯',date,time,note:'',remindDays:0};
    const result = await draft(text,state,'general','draft_reminder',task);
    assert.deepEqual(result.action,{type:'task.save',payload:{task}});
  }
  for (const patch of [{date:'2026-02-30'},{time:'25:00'}]) {
    const result = A.normalize({kind:'action',action:{type:'task.save',payload:{task:{title:'喝水',date:'2026-11-16',...patch}}}},state,now);
    assert.equal(result.kind,'clarify');
  }
  const reward = {name:'吃汉堡',points:60,category:'weekend',enabled:true,icon:'burger'};
  const result = await draft('添加一个周末吃汉堡的礼品，六十分',state,'general','draft_reward',reward);
  assert.deepEqual(result.action.payload.reward,reward);
});

test('balance and redemption checks use actual totals after pet purchases, without leaking care ledgers', async () => {
  const state = M.apply(seed(),{id:'assistant-pet-buy',type:'pet.buy',itemId:'snack',quantity:10,expectedPoints:30},now);
  const {service,requests} = connected({tool_calls:[tool('read_balance',{})]});
  const result = await service.interpret('我还有多少积分',state,now);
  assert.match(result.answer,/58/);
  assert.doesNotMatch(requests[0].options.body,/petPurchases|petCare|assistant-pet-buy/);
  assert.match(A.query({type:'reward_gap',rewardId:'reward-burger'},state,now).answer,/还差 2 分/);
  assert.match(A.normalize({kind:'answer',answer:'你有999999分'},state,now).answer,/58/);
});

test('model cannot return a grant, configure the parent, or perform a final redemption', () => {
  const state = seed();
  for (const type of ['parent.configure','reward.redeem','redemption.approve','settings.update','pet.buy','pet.care','pet.scene','__proto__']) {
    assert.equal(A.normalize({kind:'action',action:{type,payload:{rewardId:'reward-pencil',grant:'fake'}}}, state, now).kind, 'clarify');
  }
  const safe = A.normalize({kind:'action',grant:'fake',action:{type:'points.add',payload:{name:'整理书包',points:5,reason:'主动收好书包',grant:'fake',parent:true,saveAsTemplate:true}}}, state, now);
  assert.equal(safe.kind, 'action');
  assert.equal(safe.action.payload.grant, undefined);
  assert.equal(safe.action.payload.saveAsTemplate, undefined, 'Saving a template must be the visible form choice, not a hidden AI field');
  assert.equal(safe.grant, undefined);
});
test('award normalization keeps reasons optional while validating names, amounts and reason types', () => {
  const state = seed(), before = JSON.stringify(state);
  for (const reason of [undefined, null, '', '   ', '表现好', '  独立读完一章  ']) {
    const payload = {name: '阅读', points: 5};
    if (reason !== undefined) payload.reason = reason;
    const result = A.normalize({kind: 'action', action: {type: 'points.add', payload}}, state, now);
    assert.equal(result.kind, 'action', JSON.stringify(result));
    assert.equal(result.action.payload.reason, reason == null ? '' : reason.trim());
    assert.match(result.summary, /阅读/);
    assert.doesNotMatch(result.summary, /undefined|null|·\s*$/);
  }
  const preset = A.normalize({kind: 'action', action: {type: 'points.add', payload: {itemId: state.pointItems[0].id}}}, state, now);
  assert.equal(preset.kind, 'action', JSON.stringify(preset));
  assert.equal(preset.action.payload.reason, '');
  for (const patch of [{name: ''}, {name: undefined}, {name: {toString: null}}, {points: undefined}, {points: 0}, {points: -1}, {points: 1.5}, {reason: 123}, {reason: {}}, {reason: {toString: null}}, {reason: 'x'.repeat(2001)}]) {
    const payload = {name: '阅读', points: 5, ...patch};
    assert.equal(A.normalize({kind: 'action', action: {type: 'points.add', payload}}, state, now).kind, 'clarify', JSON.stringify(patch));
  }
  assert.equal(JSON.stringify(state), before, 'validation never commits the award');
});

test('model alone chooses award reason, amount, template and category', async () => {
  const state = seed();
  for (const context of ['general','points']) {
    for (const patch of [{},{reason:'自己读完一章',categoryId:'study'},{categoryId:''}]) {
      const result = await draft('按自主阅读加五分，归到学习',state,context,'draft_award',{name:'阅读',points:8,...patch});
      assert.deepEqual(result.action.payload,{name:'阅读',points:8,reason:'',...patch});
    }
    const preset = state.pointItems[0];
    const result = await draft('照这个记',state,context,'draft_award',{itemId:preset.id});
    assert.equal(result.action.payload.itemId,preset.id);
    assert.equal(result.action.payload.points,preset.points);
  }
  for (const categoryId of ['missing',null,0]) {
    assert.equal(A.normalize({kind:'action',action:{type:'points.add',payload:{name:'阅读',points:5,categoryId}}},state,now).kind,'clarify');
  }
});

test('template management drafts create, change points, rename, disable, re-enable and preserve history', async () => {
  let state = seed();
  const before = JSON.stringify({points:state.points,redemptions:state.redemptions}), totals = M.totals(state);
  async function draftAndSave(sentence, fields, itemCheck, index) {
    const snapshot = JSON.stringify(state);
    const id = state.pointItems.find(row=>['整理书包','自己收拾书包'].includes(row.name))?.id;
    const result = await draft(sentence,state,'pointItems','draft_rule',index===1 ? fields : {id,...fields});
    assert.equal(result.kind, 'action', sentence + ': ' + JSON.stringify(result));
    assert.equal(result.action.type, 'pointItem.save');
    assert.equal(JSON.stringify(state), snapshot, 'draft never writes state');
    itemCheck(result.action.payload.item);
    state = M.apply(state, {id:'template-change-' + index,type:result.action.type,...result.action.payload}, now);
    assert.deepEqual(M.totals(state), totals);
    assert.equal(JSON.stringify({points:state.points,redemptions:state.redemptions}), before);
  }
  await draftAndSave('新增常用项：整理书包，3分，预设原因：今天自己收好了书包', {name:'整理书包',points:3,reason:'今天自己收好了书包'}, item => {
    assert.equal(item.name, '整理书包'); assert.equal(item.points, 3); assert.equal(item.reason, '今天自己收好了书包');
  }, 1);
  await draftAndSave('把整理书包改为9分', {points:9}, item => { assert.equal(item.points, 9); assert.equal(item.reason, '今天自己收好了书包'); }, 2);
  await draftAndSave('停用整理书包', {enabled:false}, item => { assert.equal(item.enabled, false); }, 3);
  await draftAndSave('启用整理书包', {enabled:true}, item => { assert.equal(item.enabled, true); }, 4);
  await draftAndSave('把整理书包改名为自己收拾书包', {name:'自己收拾书包'}, item => { assert.equal(item.name, '自己收拾书包'); assert.equal(item.points, 9); }, 5);
  await draftAndSave('把自己收拾书包的预设原因改为今天整理好了课本和文具', {reason:'今天整理好了课本和文具'}, item => { assert.equal(item.reason, '今天整理好了课本和文具'); }, 6);
});

test('normalization enforces input context, selected target and domain checks even on id collision', () => {
  const state = seed(), id = state.pointItems[0].id;
  assert.equal(A.normalize({kind:'action',action:{type:'points.add',payload:{name:'收拾',points:5,reason:'自己收好书包'}}}, state, now, {context:'pointItems'}).kind, 'clarify');
  assert.equal(A.normalize({kind:'action',action:{type:'pointItem.save',payload:{item:{name:'阅读',points:5}}}}, state, now, {context:'points'}).kind, 'clarify');
  assert.equal(A.normalize({kind:'action',action:{type:'pointItem.save',payload:{item:{id:state.pointItems[1].id,points:8}}}}, state, now, {context:'pointItems',targetId:id}).kind, 'clarify');
  state.appliedActions.push('ai-check-' + now.getTime());
  assert.equal(A.normalize({kind:'action',action:{type:'pointItem.save',payload:{item:{id,points:-1}}}}, state, now, {context:'pointItems'}).kind, 'clarify');
  const valid = A.normalize({kind:'action',action:{type:'pointItem.save',payload:{item:{id,points:8,grant:'fake',childAvatar:'fake'}}}}, state, now, {context:'pointItems'});
  assert.equal(valid.kind, 'action');
  assert.equal(valid.action.payload.item.grant, undefined);
  assert.equal(valid.action.payload.item.childAvatar, undefined);
});
test('new-template normalization checks partial fields and never borrows an existing id or missing value', () => {
  const state = seed(), before = JSON.stringify(state), options = {context:'pointItemCreate'};
  const partial = A.normalize({kind:'form',form:'pointItem',fields:{name:'  每天阅读20分钟  ',reason:' 手动约定的原因 ',grant:'fake'},missing:[],question:'已保存'}, state, now, options);
  assert.equal(partial.kind, 'form');
  assert.deepEqual(partial.fields, {name:'每天阅读20分钟',reason:'手动约定的原因'});
  assert.deepEqual(partial.missing, ['points']);
  assert.doesNotMatch(partial.question, /已保存/);
  const patches = [{id:state.pointItems[0].id}, {id:''}, {name:{}}, {name:'x'.repeat(121)},
    {points:0}, {points:-1}, {points:1.5}, {points:'5'}, {points:Number.MAX_SAFE_INTEGER + 1}, {reason:{}}, {reason:'x'.repeat(2001)}, {enabled:'true'}];
  for (const patch of patches) {
    const result = A.normalize({kind:'form',form:'pointItem',fields:{name:'阅读',...patch}}, state, now, options);
    assert.equal(result.kind, 'clarify', JSON.stringify(patch));
  }
  for (const candidate of [
    {kind:'query',query:{type:'balance'}},
    {kind:'action',action:{type:'points.add',payload:{name:'阅读',points:5}}},
    {kind:'form',form:'reward',fields:{name:'阅读',points:5}}
  ]) { assert.equal(A.normalize(candidate, state, now, options).kind, 'clarify'); }
  assert.equal(A.normalize({kind:'form',form:'pointItem',fields:{name:'阅读'}}, state, now, {...options,targetId:state.pointItems[0].id}).kind, 'clarify');
  const explicit = A.normalize({kind:'form',form:'pointItem',fields:{name:'阅读',points:5,reason:'约定的原因',enabled:false}}, state, now, {context:'pointItemCreate'});
  assert.equal(explicit.kind, 'action');
  assert.deepEqual(explicit.action.payload.item, {name:'阅读',points:5,reason:'约定的原因',enabled:false});
  assert.equal(JSON.stringify(state), before);
});

test('the legacy editor rejects crossing scopes, changing a different rule, or combining independent actions', async () => {
  const state = seed(), [target,other] = state.pointItems;
  for (const [context,name,args,targetId] of [
    ['points','draft_rule',{name:'收拾',points:3}],
    ['pointItems','draft_award',{name:'收拾',points:3}],
    ['pointItemCreate','draft_award',{name:'收拾',points:3}],
    ['pointItemCreate','draft_rule',{id:target.id,points:3}],
    ['pointItems','draft_rule',{id:other.id,points:8},target.id],
    ['general','draft_settings',{monthEndDays:3}]
  ]) {
    if (context==='pointItemCreate') {
      const before=JSON.stringify(state);
      await assert.rejects(draft('填写这项',state,context,name,args,targetId),/ASSISTANT_UNAVAILABLE/);
      assert.equal(JSON.stringify(state),before);
      continue;
    }
    const result = await draft('填写这项',state,context,name,args,targetId);
    assert.equal(result.kind,'clarify',JSON.stringify(result));
  }
  const {service,requests} = connected({tool_calls:[tool('draft_award',{name:'阅读',points:5}),tool('draft_award',{name:'收拾',points:3})]});
  assert.equal((await service.interpret('两项',state,now)).kind,'clarify');
  assert.equal((await service.interpret('修改',state,now,{context:'pointItemCreate',targetId:target.id})).kind,'clarify');
  assert.equal(requests.length,1);
});

test('new-template prompt excludes existing records and a duration never fills in a missing amount', async () => {
  const state = seed();
  state.childAvatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMImBYAAAJwATedyl3YAAAAAElFTkSuQmCC';
  state.pointItems[0].name = 'private-template';
  const {service,requests} = connected({tool_calls:[tool('draft_rule',{name:'每天阅读20分钟'})]});
  const result = await service.interpret('每天阅读20分钟',state,now,{context:'pointItemCreate'});
  assert.deepEqual(result.fields,{name:'每天阅读20分钟'});
  assert.deepEqual(result.missing,['points']);
  const input = JSON.parse(requests[0].body.messages.at(-1).content);
  assert.ok(input.context.pointCategories.length);
  assert.doesNotMatch(JSON.stringify(input),/iVBORw0KGgo|private-template|pointItems|rewards|tasks/);
});
