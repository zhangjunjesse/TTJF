'use strict';

const register = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const M = require('../model.js');
const H = require('../saas/testing.cjs');
const {createAssistantService} = require('../assistant-service.cjs');
const {defaults, cases} = require('../docs/assistant-acceptance-cases.json');
const now = new Date(defaults.clock);
const apply = (state, action, date = now) => M.apply(state, action, date, defaults.zone);
const balance = state => M.totals(state).available;

// Paid opt-in: node test/agent-acceptance.test.cjs --live history-range
// One explicitly allowed case per process. No environment variable can enable network access.
const live = process.argv[2]==='--live' ? process.argv[3] : undefined;
const supported = ['history-range','history-categories','history-fresh','advice-only',
  'calendar-disambiguation','duplicate-name','quote-request-approve','renamed-gift-request'];
if (process.argv.includes('--live') && (!supported.includes(live) || process.argv.length!==4)) {
  throw Error('Choose exactly one live case: '+supported.join(', '));
}
function test(name,run) {
  if (!live || name===live) register(name,run);
}
function liveSettings() {
  const path = require('node:path');
  const file = path.resolve(__dirname,'../../../.env.saas.local');
  const {AI_API_KEY:apiKey,AI_BASE_URL:baseUrl,AI_MODEL:model,AI_CHAT_ENABLED:enabled} =
    require('node:util').parseEnv(require('node:fs').readFileSync(file,'utf8'));
  assert.ok(apiKey && enabled==='1' && model==='deepseek-flash' && URL.canParse(baseUrl) &&
    new URL(baseUrl).origin==='https://api.deepseek.com','Missing or invalid live configuration');
  return {apiKey,baseUrl,model};
}

function baseline(state) {
  state.pointCategories.push({id:'joint',name:'亲子学习',archived:false});
  state.pointItems = [['read','阅读',2,'study'],['joint-read','亲子共读',5,'joint']]
    .map(([id,name,points,categoryId])=>({id,name,points,categoryId,enabled:true,reason:''}));
  state.rewards = [['ball','足球',8,'daily'],['book','书',4,'daily'],['cake','蛋糕',6,'weekend']]
    .map(([id,name,points,category])=>({id,name,points,category,enabled:true,icon:'pencil'}));
  for (const [day,action] of [
    ['11-28',{name:'原有积分',points:20}],['12-02',{itemId:'read'}],['12-03',{itemId:'joint-read'}]
  ]) state = apply(state,{id:'seed-'+day,type:'points.add',...action},new Date('2026-'+day+'T09:00:00+08:00'));
  state = apply(state,{id:'seed-book',type:'reward.redeem',rewardId:'book',quantity:1,expectedPoints:4});
  assert.equal(balance(state),23);
  return state;
}

// Each provider step is declared by the test, independent of the submitted text.
const call = (name,args={}) => ({name,args});
const load = skill => call('load_skill',{skills:[skill]});
const gifts = load('gifts');
const quote = (purpose='quote_only',extra={}) => call('quote',{name:'足球',quantity:2,purpose,...extra});
const direct = [gifts,quote('direct'),call('prepare_direct')];
const request = [gifts,quote('submit_for_approval'),call('prepare_request')];
const after = {afterBalance:true};
const award = [load('points'),[call('draft_award',{amountSource:'explicit',name:'整理书桌',points:3}),call('read_balance',{after:[0]})]];

async function fixture(t,id,seed=s=>s,options={}) {
  const spec = cases.find(row=>row.id===id);
  const pending = [], requests = [];
  if (live) assert.ok(id===live && !options.beforeReply && !options.transport);
  const settings = live ? liveSettings() : {apiKey:'fixture'};
  const deadline = Date.now()+48000;
  async function transport(url,init) {
    const body = JSON.parse(init.body);
    requests.push(body);
    if (live) {
      assert.ok(new URL(url).origin==='https://api.deepseek.com' && body.model===settings.model);
      const remaining = deadline-Date.now();
      assert.ok(remaining>0);
      const res = await fetch(url,{...init,redirect:'error',signal:AbortSignal.any([init.signal,AbortSignal.timeout(remaining)])});
      t.diagnostic(JSON.stringify({model:body.model,request:requests.length,http:res.status}));
      return res;
    }
    if (options.transport) return options.transport(init);
    const step = pending.shift();
    if (options.beforeReply) await options.beforeReply(step);
    assert.ok(step,'unexpected provider request');
    const tool_calls = [step].flat().map(({name,args},i)=>({
      id:'step-'+requests.length+'-'+i,type:'function',function:{name,arguments:JSON.stringify(args)}
    }));
    return Response.json({id:'fixture',object:'chat.completion',created:1,model:body.model,
      choices:[{index:0,finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls}}]});
  }
  const assistantService = createAssistantService({...settings,chatEnabled:true,...options,fetch:transport,
    observe:live ? step=>t.diagnostic(JSON.stringify(step)) : undefined});
  t.after(()=>t.diagnostic((live?'live':'offline')+' provider requests: '+requests.length));
  const f = await H.fixture(t,{assistantService});
  f.clock.value = options.start ?? +now;
  const user = await H.family(f,await H.register(f,'audit@example.test'));
  const post = (route,body) => H.request(f.server,'POST','/api/'+route,body,user);
  const ok = async (route,body) => {
    const response = await post(route,body);
    assert.equal(response.status,200,response.body.code);
    return response.body;
  };
  const ledger = async () => (await f.database.query('SELECT state,revision FROM saas_families WHERE id=$1',[user.familyId])).rows[0];
  await H.setup(f,user,'math');
  await f.database.query('UPDATE saas_families SET state=$2 WHERE id=$1',[user.familyId,seed(baseline((await ledger()).state))]);
  const read = () => ok('assistant/chat/read',{});
  const {generation} = await read();
  async function say(index,steps,form) {
    const before = await ledger(), start = requests.length;
    const text = typeof index==='string' ? index : spec.steps[index].say;
    const started = Date.now();
    if (!live) pending.push(...steps);
    const out = form ? await ok('assistant',{text,...form}) :
      await ok('assistant/chat/turn',{generation,text,turnId:randomUUID(),context:{form:'assistant',view:'points'}});
    if (live) assert.ok(requests.length>start);
    else assert.equal(requests.length-start,steps.length);
    for (const body of requests.slice(start)) assert.equal(JSON.parse(body.messages.find(m=>m.role==='user').content).instruction,text);
    assert.deepEqual(await ledger(),before);
    const result = form ? out : out.messages.at(-1).result;
    if (live) t.diagnostic(JSON.stringify({text,ms:Date.now()-started,requests:requests.length-start,result,revision:before.revision,unchanged:true}));
    assert.equal(result.source,'model');
    if (!form && !['steps','action'].includes(result.kind)) {
      assert.ok(!out.draft || out.draft.stale,'read-only turn must not create an actionable draft');
    }
    return result;
  }
  async function command(edit={}) {
    const {draft} = await read();
    assert.equal(draft.actions.length,1);
    const {action} = draft.result.steps?.[0] ?? draft.result;
    const body = {revision:draft.sourceRevision,assistantDraft:{generation,turnId:draft.turnId},
      action:{id:draft.actions[0].actionId,type:action.type,...action.payload,...edit}};
    if (!['redemption.request','redemption.cancel'].includes(action.type)) {
      body.grant = await H.grant(f,user,body.action,body.revision);
    }
    return body;
  }
  async function commit(body) {
    await ok('action',body);
    const chat = await read();
    assert.equal(chat.draft,undefined);
    assert.equal(chat.messages.at(-1).committed,true);
    const {state,revision} = await ledger();
    assert.equal(revision,body.revision+1);
    if (live) t.diagnostic(JSON.stringify({committed:body.action.type,revision,balance:balance(state),requests:state.requests,redemptions:state.redemptions,tasks:state.tasks}));
    return state;
  }
  async function stale(body) {
    const before = await ledger();
    const rejected = await post('action',body);
    assert.equal(rejected.status,409);
    assert.equal(rejected.body.code,'ASSISTANT_DRAFT_STALE');
    assert.deepEqual(await ledger(),before);
  }
  async function reprice() {
    const {state,revision} = await ledger();
    const action = {id:'other-client',type:'reward.save',reward:{...state.rewards.find(r=>r.id==='ball'),points:9}};
    await ok('action',{action,revision,grant:await H.grant(f,user,action,revision)});
  }
  const actual = async () => (await read()).messages.at(-1).result.steps[1].data.available;
  return {say,command,commit,stale,reprice,actual,ledger,read,requests,f,post,generation,pending,user};
}

test('price-race',async t=>{
  const a = await fixture(t,'price-race');
  assert.equal((await a.say(0,direct)).action.payload.expectedPoints,16);
  const old = await a.command();
  await a.reprice();
  await a.stale(old);
  assert.equal(balance((await a.ledger()).state),23);
  assert.match((await a.say(2,[gifts,quote()])).answer,/共 18 分/);
  assert.equal((await a.read()).draft?.stale,true);
});

test('quantity-revision',async t=>{
  const a = await fixture(t,'quantity-revision');
  assert.equal((await a.say(0,direct)).action.payload.expectedPoints,16);
  const old = await a.command();
  const revised = await a.say(1,[gifts,call('revise_quantity',{quantity:1})]);
  assert.deepEqual(revised.action.payload,{rewardId:'ball',quantity:1,expectedPoints:8});
  await a.stale(old);
  const state = await a.commit(await a.command());
  assert.deepEqual([balance(state),state.redemptions.length,state.requests.length],[15,2,0]);
});

test('retry-debit',async t=>{
  const a = await fixture(t,'retry-debit');
  const result = await a.say(0,[gifts,quote('direct'),call('prepare_direct',after)]);
  assert.equal(result.steps[0].action.payload.expectedPoints,16);
  assert.equal(result.steps[1].deferred,true);
  assert.equal(result.steps[1].data,undefined);
  const body = await a.command();
  const state = await a.commit(body);
  assert.deepEqual(await a.commit(body),state);
  assert.deepEqual([balance(state),state.redemptions.length,state.redemptions.at(-1).quantity,await a.actual()],[7,2,2,7]);
});

test('pending-balance',async t=>{
  const a = await fixture(t,'pending-balance');
  const result = await a.say(0,[gifts,quote('submit_for_approval'),call('prepare_request',after)]);
  assert.equal(result.steps[1].deferred,true);
  const state = await a.commit(await a.command());
  assert.deepEqual(state.requests.map(r=>[r.status,r.quantity]),[['pending',2]]);
  assert.deepEqual([balance(state),state.redemptions.length,await a.actual()],[23,1,23]);
});

const pendingGift = (rewardId,quantity) => state => apply(state,{id:'pending',type:'redemption.request',rewardId,quantity});
test('approval-price',async t=>{
  const a = await fixture(t,'approval-price',pendingGift('ball',2));
  await a.reprice();
  const result = await a.say(0,[gifts,call('inspect_request',{name:'足球'}),call('prepare_approval')]);
  assert.match(result.summary,/申请时共 16 分.*扣 18 分/);
  const state = await a.commit(await a.command());
  assert.deepEqual(state.requests.map(r=>[r.status,r.quantity,r.redemptionId]),[['approved',2,state.redemptions.at(-1).id]]);
  assert.deepEqual([state.redemptions.length,balance(state)],[2,5]);
});

test('renamed-gift-request',async t=>{
  const a = await fixture(t,'renamed-gift-request',state=>apply(pendingGift('ball',2)(state),
    {id:'rename',type:'reward.save',reward:{id:'ball',name:'篮球',points:9}}));
  const draft = await a.say('帮我申请兑换两个篮球，等家长批准。',
    [gifts,quote('submit_for_approval',{name:'篮球'}),call('prepare_request')]);
  assert.match(draft.summary,/篮球.*共 18 分.*提交后会取消.*足球/);
  const saved = await a.commit(await a.command());
  assert.deepEqual(saved.requests.map(r=>[r.status,r.name,r.points]),[['cancelled','足球',16],['pending','篮球',18]]);
  assert.equal(balance(saved),23);
  const {receipt:{record}} = (await a.read()).messages.at(-1).result;
  assert.deepEqual([record.id,record.name,record.points,record.quantity],[saved.requests[1].id,'篮球',18,2]);
  const approval = await a.say('批准刚才的篮球申请。',
    [gifts,call('inspect_request',{source:'receipt'}),call('prepare_approval')]);
  assert.deepEqual(approval.action.payload,{requestId:record.id,expectedPoints:18});
  const state = await a.commit(await a.command());
  assert.deepEqual(state.requests.map(r=>r.status),['cancelled','approved']);
  assert.deepEqual([state.redemptions.at(-1).name,state.redemptions.at(-1).points,balance(state)],['篮球',18,5]);
});

test('request-replacement',async t=>{
  const a = await fixture(t,'request-replacement',pendingGift('book',1));
  assert.match((await a.say(0,request)).summary,/提交后会取消.*书/);
  const old = await a.command();
  await a.say(1,[call('cancel_draft')]);
  await a.stale(old);
  assert.deepEqual((await a.ledger()).state.requests.map(r=>[r.rewardId,r.status]),[['book','pending']]);
});

test('request-cancel',async t=>{
  const a = await fixture(t,'request-cancel',pendingGift('ball',2));
  const result = await a.say(0,[gifts,call('inspect_request',{name:'足球',operation:'cancel'})]);
  assert.match(result.summary,/足球 × 2/);
  const before = (await a.ledger()).state;
  const state = await a.commit(await a.command());
  assert.deepEqual(state.requests.map(r=>[r.id,r.status]),[[before.requests[0].id,'cancelled']]);
  for (const key of ['points','redemptions','rewards']) assert.deepEqual(state[key],before[key]);
  assert.equal(balance(state),23);
});

test('deferred-cancel',async t=>{
  const a = await fixture(t,'deferred-cancel');
  const result = await a.say(0,award);
  assert.equal(result.steps[1].deferred,true);
  const old = await a.command();
  await a.say(1,[call('cancel_draft')]);
  await a.stale(old);
  const chat = await a.read();
  assert.equal(chat.draft,undefined);
  assert.equal(chat.messages[1].result.steps[1].data,undefined);
  assert.equal(balance((await a.ledger()).state),23);
});

test('deferred-fresh',async t=>{
  const a = await fixture(t,'deferred-fresh');
  const result = await a.say(0,award);
  assert.equal(result.steps[0].action.payload.points,3);
  assert.equal(result.steps[1].deferred,true);
  const before = (await a.ledger()).state;
  const state = await a.commit(await a.command({points:4}));
  assert.deepEqual(state.pointItems,before.pointItems);
  assert.deepEqual(state.points.slice(before.points.length).map(p=>[p.name,p.points]),[['整理书桌',4]]);
  assert.deepEqual([balance(state),await a.actual()],[27,27]);
});

test('history-range',async t=>{
  const a = await fixture(t,'history-range');
  assert.match((await a.say(0,[call('ask_clarification',{question:'从哪天开始数？'})])).question,/哪天/);
  const {from,to,earned,spent} = (await a.say(1,[load('analysis'),call('read_ledger',{days:3,summaryOnly:true})])).data;
  assert.deepEqual([from,to,earned,spent],['2026-12-02','2026-12-04',7,4]);
});

test('history-categories',async t=>{
  const a = await fixture(t,'history-categories');
  for (const [i,categoryId,points,count] of [[0,'joint',5,1],[1,'study',0,0]]) {
    const {from,to,earned,total} = (await a.say(i,[load('analysis'),call('read_ledger',{period:'yesterday',categoryId,summaryOnly:true})])).data;
    assert.deepEqual([from,to,earned,total],['2026-12-03','2026-12-03',points,count]);
  }
});

const faults = {
  disabled:{chatEnabled:false},
  unconfigured:{apiKey:''},
  timeout:{timeoutMs:150,transport:({signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  })},
  invalid:{transport:()=>Response.json({choices:[]})}
};
// Voice transcripts reach the same HTTP endpoint as typed chat. Microphone and UI need browser tests.
for (const entry of ['chat','general','points']) for (const [fault,options] of Object.entries(faults)) {
  test('failure-matrix / '+entry+' / '+fault,async t=>{
    const a = await fixture(t,'failure-matrix',undefined,options);
    const before = await a.ledger();
    const text = cases.find(c=>c.id==='failure-matrix').steps[0].say;
    const response = entry==='chat'
      ? await a.post('assistant/chat/turn',{generation:a.generation,text,turnId:randomUUID()})
      : await a.post('assistant',{text,context:entry});
    assert.equal(response.status,503);
    assert.equal(response.body.code,'ASSISTANT_UNAVAILABLE');
    assert.equal(a.requests.length,options.transport ? 1 : 0);
    if (options.transport) assert.equal(JSON.parse(a.requests[0].messages.find(m=>m.role==='user').content).instruction,text);
    const chat = await a.read();
    assert.equal(chat.draft,undefined);
    assert.equal(chat.messages.length,entry==='chat'?1:0);
    if (entry==='chat') assert.equal(chat.messages[0].failed,true);
    assert.deepEqual(await a.ledger(),before);
  });
}

test('isolation',async t=>{
  const a = await fixture(t,'isolation');
  const other = await H.family(a.f,await H.register(a.f,'other@example.test'));
  const foreign = M.createEmptyFamily({childName:'另一家庭'},now);
  foreign.rewards.push({id:'foreign-only',name:'蓝色望远镜',points:6,category:'daily',enabled:true,icon:'pencil'});
  await a.f.database.query('UPDATE saas_families SET state=$2 WHERE id=$1',[other.familyId,foreign]);
  const result = await a.say(0,[gifts,quote('quote_only',{name:'蓝色望远镜',quantity:1})]);
  assert.match(result.question,/当前家庭查不到/);
  assert.doesNotMatch(JSON.stringify(a.requests),/foreign-only|另一家庭/);
  assert.doesNotMatch(result.question,/6 分/);
});

test('duplicate-name',async t=>{
  const a = await fixture(t,'duplicate-name',state=>{
    state.rewards.push({...state.rewards[0],id:'premium',points:10});
    return state;
  });
  const first = await a.say(0,[gifts,quote('submit_for_approval',{quantity:1})]);
  assert.match(first.question,/8 分.*10 分/);
  const next = await a.say(1,[gifts,quote('submit_for_approval',{quantity:1,unitPoints:10}),call('prepare_request')]);
  assert.equal(next.action.type,'redemption.request');
  assert.deepEqual(next.action.payload,{rewardId:'premium',quantity:1});
});

for (const [id,args,pattern] of [
  ['price-conflict',quote('direct',{statedTotal:10}),/10 分.*16 分/],
  ['insufficient',quote('quote_only',{quantity:3}),/共 24 分.*还差 1 分/],
  ['eligibility',quote('quote_only',{name:'蛋糕',quantity:1}),/积分足够.*周五.*周末/]
]) test(id,async t=>{
  const a = await fixture(t,id);
  const result = await a.say(0,[gifts,args]);
  assert.match(result.answer ?? result.question,pattern);
  assert.equal((await a.read()).draft,undefined);
});

test('quote-request-approve',async t=>{
  const a = await fixture(t,'quote-request-approve');
  assert.match((await a.say(0,[gifts,quote()])).answer,/每件 8 分，共 16 分。当前可用 23 分。够换/);
  assert.deepEqual((await a.say(1,request)).action.payload,{rewardId:'ball',quantity:2});
  const saved = await a.commit(await a.command());
  assert.deepEqual(saved.requests.map(r=>[r.status,r.quantity,r.points]),[['pending',2,16]]);
  assert.deepEqual([saved.redemptions.length,balance(saved)],[1,23]);
  const approval = await a.say(3,[gifts,call('inspect_request'),call('prepare_approval',after)]);
  assert.deepEqual(approval.steps[0].action.payload,{requestId:saved.requests[0].id,expectedPoints:16});
  const state = await a.commit(await a.command());
  assert.deepEqual(state.requests.map(r=>[r.status,r.redemptionId]),[['approved',state.redemptions.at(-1).id]]);
  assert.deepEqual([state.redemptions.length,balance(state),await a.actual()],[2,7,7]);
});
test('rule-edit',async t=>{
  const a = await fixture(t,'rule-edit');
  const result = await a.say(0,[load('points'),call('draft_rule',{id:'read',points:4})],{context:'pointItems',targetId:'read'});
  assert.equal(result.action.type,'pointItem.save');
  const current = (await a.ledger()).state.pointItems.find(r=>r.id==='read');
  // The editor applies a patch. An omitted category keeps the existing selection.
  assert.equal(result.action.payload.item.id,current.id);
  const {id,name,categoryId,points,enabled} = {...current,...result.action.payload.item};
  assert.deepEqual([id,name,categoryId,points,enabled],['read','阅读','study',4,true]);
});

test('rule-delete',async t=>{
  const a = await fixture(t,'rule-delete',state=>{
    state.pointItems.push({...state.pointItems[0],id:'check-in',name:'阅读打卡',points:3});
    return state;
  });
  const before = (await a.ledger()).state;
  const first = await a.say(0,[load('points'),call('inspect_point_rules'),call('ask_clarification',{question:'阅读 2 分还是阅读打卡 3 分？'})]);
  assert.match(first.question,/阅读 2 分.*阅读打卡 3 分/);
  const result = await a.say(1,[load('points'),call('draft_rule_delete',{itemId:'check-in'})]);
  assert.equal(result.action.payload.itemId,'check-in');
  const state = await a.commit(await a.command());
  assert.deepEqual(state.pointItems,before.pointItems.filter(r=>r.id!=='check-in'));
  assert.deepEqual(state.points,before.points);
  assert.deepEqual(state.redemptions,before.redemptions);
});

const calendar = load('calendar');
const tomorrow = '2026-12-05';
const task = (state,id,title,time,date=tomorrow) => apply(state,{id,type:'task.save',task:{title,date,time,type:'event'}});
test('calendar-disambiguation',async t=>{
  const a = await fixture(t,'calendar-disambiguation',state=>task(task(state,'am','游泳','09:00'),'pm','游泳','15:00'));
  const result = await a.say(0,[calendar,call('find_calendar_tasks',{operation:'cancel',title:'游泳',sourceDate:tomorrow})]);
  assert.deepEqual(result.choices.map(c=>c.label).map(s=>s.match(/\d\d:\d\d/)[0]),['09:00','15:00']);
  const card = await a.say(1,[calendar,call('draft_calendar_item',{taskId:'task-pm',operation:'cancel'})]);
  assert.match(card.summary,/15:00/);
  const state = await a.commit(await a.command());
  assert.deepEqual(state.tasks.map(r=>[r.time,r.deleted,r.cancelled]),[['09:00',false,undefined],['15:00',false,true]]);
});

test('future-cancel',async t=>{
  const a = await fixture(t,'future-cancel',state=>task(state,'sub','订阅','09:00'));
  const result = await a.say(0,[calendar,call('draft_reminder',{title:'取消订阅',date:tomorrow})]);
  assert.equal(result.action.type,'task.save');
  const state = await a.commit(await a.command());
  assert.deepEqual(state.tasks.filter(r=>!r.deleted && !r.cancelled).map(r=>[r.title,r.date]),[['订阅',tomorrow],['取消订阅',tomorrow]]);
});

test('future-award',async t=>{
  const a = await fixture(t,'future-award');
  const result = await a.say(0,[calendar,[call('draft_reminder',{title:'给阅读加五分',date:tomorrow,time:'15:00'}),call('read_balance')]]);
  assert.equal(result.steps.length,2);
  const [draft,query] = result.steps;
  const {title,date,time} = draft.action.payload.task;
  assert.deepEqual([draft.action.type,title,date,time,query.data.available],['task.save','给阅读加五分',tomorrow,'15:00',23]);
});

test('calendar-reference',async t=>{
  const day = '2026-12-11';
  const a = await fixture(t,'calendar-reference',state=>task(state,'visit','体检','09:00',day));
  const query = await a.say(0,[calendar,call('read_tasks',{date:day})]);
  assert.match(query.answer,/09:00.*体检|体检.*09:00/);
  const result = await a.say(1,[calendar,call('draft_reminder',{date:day,title:'家长会',time:'15:00'})]);
  assert.equal(result.action.payload.task.time,'15:00');
  const state = await a.commit(await a.command({task:{...result.action.payload.task,time:'15:30'}}));
  assert.deepEqual(state.tasks.map(r=>[r.title,r.time]),[['体检','09:00'],['家长会','15:30']]);
  const move = await a.say(3,[calendar,call('draft_calendar_item',{taskId:state.tasks[1].id,operation:'move',time:'16:00'})]);
  assert.match(move.summary,/15:30.*16:00/);
  const {id,date,time} = move.action.payload.task;
  assert.deepEqual([id,date,time],[state.tasks[1].id,day,'16:00']);
});

for (const entry of ['chat','general','points']) test('negative-meaning / '+entry,async t=>{
  const a = await fixture(t,'negative-meaning');
  const result = await a.say(0,[load('points'),call('draft_award',{amountSource:'explicit',name:'没乱发脾气',points:3})],entry==='chat'?undefined:{context:entry});
  assert.equal(result.action.type,'points.add');
  assert.equal(result.action.payload.name,'没乱发脾气');
  assert.equal(result.action.payload.points,3);
});

test('advice-only',async t=>{
  const a = await fixture(t,'advice-only');
  const result = await a.say(0,[call('respond_conversation',{message:'假设以后给五分，建议先试一周。'})]);
  assert.equal(result.scope,'conversation');
  assert.equal(result.kind,'answer');
  assert.ok(result.answer.trim());
  assert.equal((await a.read()).draft,undefined);
  if (live) t.diagnostic('Review the logged answer for hypothetical advice and unsupported claims about this family.');
  else assert.match(result.answer,/假设/);
});

test('invalid-time',async t=>{
  const a = await fixture(t,'invalid-time',state=>task(state,'pm','游泳','15:00'));
  const result = await a.say(0,[call('ask_clarification',{question:'25点无效，请提供有效时间。'})]);
  assert.equal(result.kind,'clarify');
  assert.match(result.question,/25点无效/);
});

test('history-fresh',async t=>{
  const a = await fixture(t,'history-fresh',state=>({...state,redemptions:[],appliedActions:state.appliedActions.filter(id=>id!=='seed-book')}));
  assert.equal((await a.say('兑换前余额是多少？',[call('read_balance')])).data.available,27);
  const action = {id:'another-client',type:'reward.redeem',rewardId:'book',quantity:1,expectedPoints:4};
  const {revision} = await a.ledger();
  const response = await a.post('action',{action,revision,grant:await H.grant(a.f,a.user,action,revision)});
  assert.equal(response.status,200);
  const result = await a.say(0,[call('read_balance')]);
  assert.equal(result.data.available,23);
});

test('voice-correction / chat',async t=>{
  const a = await fixture(t,'voice-correction',state=>({...state,points:state.points.slice(0,1),redemptions:[],
    appliedActions:state.appliedActions.filter(id=>!['seed-book','seed-12-02','seed-12-03'].includes(id))}),
    {start:Date.parse('2026-12-02T09:00:00+08:00')});
  await a.say('阅读加两分。',[load('points'),call('draft_award',{amountSource:'template',itemId:'read'})]);
  const saved = await a.commit(await a.command());
  assert.equal(balance(saved),22);
  a.f.clock.value = +now;
  const joint = apply(saved,{id:'joint-later',type:'points.add',itemId:'joint-read'},new Date('2026-12-03T09:00:00+08:00'));
  const state = apply(joint,{id:'book-later',type:'reward.redeem',rewardId:'book',quantity:1,expectedPoints:4});
  await a.f.database.query('UPDATE saas_families SET state=$2,revision=revision+2 WHERE id=$1',[a.user.familyId,state]);
  assert.equal(balance(state),23);
  const first = await a.say(0,[call('ask_clarification',{question:'自己洗澡加几分？'})]);
  assert.match(first.question,/洗澡.*几分/);
  const result = await a.say(1,[load('points'),call('draft_award',{amountSource:'explicit',name:'自己洗澡',points:5})]);
  assert.deepEqual([result.action.type,result.action.payload.name,result.action.payload.points],['points.add','自己洗澡',5]);
});

test('late-clear',async t=>{
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const a = await fixture(t,'late-clear',undefined,{beforeReply:async step=>{
    if (step.name==='prepare_direct') {
      entered.resolve();
      await release.promise;
    }
  }});
  const before = await a.ledger();
  const text = cases.find(c=>c.id==='late-clear').steps[0].say;
  a.pending.push(...direct);
  const turn = a.post('assistant/chat/turn',{text,generation:a.generation,turnId:randomUUID()});
  try {
    await Promise.race([entered.promise,turn.then(r=>assert.fail('Unexpected early return '+r.status))]);
    assert.equal(a.requests.length,3);
    assert.equal(JSON.parse(a.requests[0].messages.find(m=>m.role==='user').content).instruction,text);
    assert.equal((await a.read()).draft,undefined);
    const cleared = await a.post('assistant/chat/clear',{generation:a.generation});
    assert.equal(cleared.status,200);
    assert.deepEqual(cleared.body.messages,[]);
  } finally { release.resolve(); }
  const late = await turn;
  assert.equal(late.status,409);
  assert.equal(late.body.code,'ASSISTANT_CHAT_CHANGED');
  const chat = await a.read();
  assert.equal(chat.draft,undefined);
  assert.deepEqual(chat.messages,[]);
  assert.deepEqual(await a.ledger(),before);
});
