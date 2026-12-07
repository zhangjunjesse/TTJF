'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const M = require('../model.js');
const H = require('../saas/testing.cjs');
const {createAssistantService} = require('../assistant-service.cjs');

const now = new Date('2026-12-04T12:00:00+08:00');
const text = '帮我申请兑换两个足球，另外明天下午三点提醒我带水杯。';
const live = process.argv[2] === '--live' && process.argv.length === 3;
if (process.argv.includes('--live') && !live) throw Error('Usage: node test/agent-composite.test.cjs --live');

function liveSettings() {
  const file = require('node:path').resolve(__dirname,'../../../.env.saas.local');
  const {AI_API_KEY:apiKey,AI_BASE_URL:baseUrl,AI_MODEL:model,AI_CHAT_ENABLED:enabled} =
    require('node:util').parseEnv(require('node:fs').readFileSync(file,'utf8'));
  assert.ok(apiKey && enabled==='1' && model==='deepseek-flash' && URL.canParse(baseUrl) &&
    new URL(baseUrl).origin==='https://api.deepseek.com','Missing or invalid live configuration');
  return {apiKey,baseUrl,model};
}

function scripted(scenario) {
  const reminder = ['draft_reminder',{title:'带水杯',date:scenario==='invalidDate' ? '2026-02-30' : '2026-12-05',
    time:scenario==='invalidTime' ? '25:00' : '15:00'}];
  const quote = ['quote',{name:'足球',quantity:2,purpose:'submit_for_approval'}];
  const prepare = ['prepare_request',{}];
  const earlyReminder = scenario==='parallelQuote' || scenario==='failedAfterQuote';
  const replies = Array.isArray(scenario) ? scenario.slice() : [
    [['load_skill',{skills:['gifts','calendar']}]],
    earlyReminder ? [quote,reminder] : [quote],
    earlyReminder ? [prepare] : [prepare,reminder]
  ];
  return async (_url,init) => {
    const {model} = JSON.parse(init.body);
    if (scenario==='failedAfterQuote' && replies.length===1) return new Response(null,{status:503});
    const step=replies.shift();
    const {calls,content}=Array.isArray(step)?{calls:step,content:null}:step;
    const tool_calls = calls.map(([name,args],i)=>({
      id:'call-'+replies.length+'-'+i,type:'function',function:{name,arguments:JSON.stringify(args)}
    }));
    return Response.json({id:'fixture',object:'chat.completion',created:1,model,
      choices:[{index:0,finish_reason:calls.length?'tool_calls':'stop',message:{role:'assistant',content,tool_calls}}]});
  };
}

async function fixture(t,scenario,instruction=text) {
  const requests = [];
  const settings = live ? liveSettings() : {apiKey:'fixture',baseUrl:'https://fixture.test',model:'deepseek-flash'};
  const send = live ? fetch : scripted(scenario);
  const assistantService = createAssistantService({...settings,chatEnabled:true,
    observe:live ? step=>t.diagnostic(JSON.stringify(step)) : undefined,
    fetch:async (url,init)=>{
      const body = JSON.parse(init.body);
      requests.push(body);
      if (live) assert.ok(new URL(url).origin==='https://api.deepseek.com' && body.model===settings.model);
      const response = await send(url,init);
      if (live) {
        const message = (await response.clone().json()).choices?.[0]?.message;
        t.diagnostic(JSON.stringify({model:body.model,request:requests.length,http:response.status,
          calls:message?.tool_calls?.map(c=>c.function.name)}));
      }
      return response;
    }});
  const f = await H.fixture(t,{assistantService});
  f.clock.value = +now;
  const user = await H.family(f,await H.register(f,'composite@example.test'));
  await H.setup(f,user,'math');
  const ledger = async () => (await f.database.query('SELECT state,revision FROM saas_families WHERE id=$1',[user.familyId])).rows[0];
  const state = M.apply((await ledger()).state,H.credit('seed',23),now,'Asia/Shanghai');
  state.rewards = [{id:'ball',name:'足球',points:8,category:'daily',enabled:true,icon:'pencil'}];
  await f.database.query('UPDATE saas_families SET state=$2 WHERE id=$1',[user.familyId,state]);
  const post = (path,body) => H.request(f.server,'POST','/api/'+path,body,user);
  async function ok(path,body) {
    const response = await post(path,body);
    assert.equal(response.status,200,response.body.code);
    return response.body;
  }
  const read = () => ok('assistant/chat/read',{});
  const {generation} = await read();
  const before = await ledger();
  assert.equal(M.totals(before.state).available,23);
  const turn = await post('assistant/chat/turn',{generation,text:instruction,turnId:randomUUID(),context:{form:'assistant',view:'points'}});
  assert.deepEqual(await ledger(),before);
  if (live) {
    assert.ok(requests.length>0);
    t.diagnostic(JSON.stringify({text,unchanged:true,result:turn.body.messages?.at(-1)?.result}));
  } else t.after(()=>assert.equal(requests.length,Array.isArray(scenario)?scenario.length:3));
  for (const body of requests) assert.equal(JSON.parse(body.messages.find(m=>m.role==='user').content).instruction,instruction);
  return {turn,read,ok,post,ledger,before,f,user};
}

async function verifyConfirmations(t,scenario) {
  const {turn,read,ok,post,ledger,before,f,user} = await fixture(t,scenario);
  assert.equal(turn.status,200,turn.body.code);
  const result = turn.body.messages.at(-1).result;
  assert.equal(result.source,'model');
  assert.equal(result.kind,'steps');
  assert.deepEqual(result.steps.map(row=>row.action.type),['redemption.request','task.save']);
  assert.deepEqual(result.steps[0].action.payload,{rewardId:'ball',quantity:2});
  assert.match(result.steps[0].summary,/16/);
  assert.match(result.steps[1].action.payload.task.title,/水杯/);
  for (const index of [0,1]) {
    const {draft} = await read();
    const item = draft.actions.find(row=>row.index===index);
    const action = {id:item.actionId,type:item.type,...draft.result.steps[index].action.payload};
    const body = {revision:draft.sourceRevision,action,assistantDraft:{generation:draft.generation,turnId:draft.turnId}};
    assert.equal(body.revision,before.revision+index);
    if (index===1) {
      const pending = await ledger();
      assert.equal((await post('action',body)).status,403);
      assert.deepEqual(await ledger(),pending);
      body.grant = await H.grant(f,user,action,body.revision);
    }
    const saved = await ok('action',body);
    const after = await ledger();
    assert.deepEqual((await ok('action',body)).state,saved.state);
    assert.deepEqual(await ledger(),after);
    const {state,revision} = after;
    assert.equal(revision,body.revision+1);
    assert.equal(M.totals(state).available,23);
    assert.deepEqual(state.requests.map(r=>[r.rewardId,r.quantity,r.points,r.status]),[['ball',2,16,'pending']]);
    assert.deepEqual(state.redemptions,[]);
    assert.equal(state.tasks.length,index);
    if (live) t.diagnostic(JSON.stringify({revision,action:action.type,balance:M.totals(state).available,
      requests:state.requests,tasks:state.tasks,replayUnchanged:true}));
    const chat = await read();
    if (index===0) assert.deepEqual(chat.messages.at(-1).committedIndexes,[0]);
    else {
      assert.equal(chat.draft,undefined);
      assert.equal(chat.messages.at(-1).committed,true);
      assert.match(state.tasks[0].title,/水杯/);
      assert.equal(state.tasks[0].date,'2026-12-05');
      assert.equal(state.tasks[0].time,'15:00');
    }
  }
}

for (const scenario of live ? ['live'] : ['parallelPrepare','parallelQuote']) {
  test(scenario+' prepares a pending request and a reminder with separate, retry-safe confirmations',
    t=>verifyConfirmations(t,scenario));
}

async function verifyFailure(t,scenario) {
  const {turn,read,ledger,before} = await fixture(t,scenario);
  assert.equal(turn.status,503);
  assert.equal(turn.body.code,'ASSISTANT_UNAVAILABLE');
  assert.equal(turn.body.draft,undefined);
  const chat = await read();
  assert.equal(chat.draft,undefined);
  assert.equal(chat.messages.some(row=>row.result?.action || row.result?.steps?.some(step=>step.action)),false);
  assert.deepEqual(await ledger(),before);
}

if (!live) for (const scenario of ['invalidTime','invalidDate','failedAfterQuote']) {
  test(scenario+' leaves no actionable card from the failed turn',t=>verifyFailure(t,scenario));
}

if (!live) {
  const plan=['load_skill',{skills:['points'],balance:'before_and_after'}];
  const instruction='阅读加三分，告诉我加分前后余额';
  const content='已加分并查询余额，现在有26分。';
  test('a balance plan cannot report success without preparing the award',async t=>{
    const {turn,read,ledger,before}=await fixture(t,[[plan],{content,calls:[]}],instruction);
    assert.equal(turn.status,503);
    const chat=await read();
    assert.equal(chat.retryTurn.text,instruction);
    assert.equal(chat.draft,undefined);
    assert.ok(!JSON.stringify(chat).includes(content));
    assert.deepEqual(await ledger(),before);
  });
  test('a planned award shows pending balances without premature completion prose',async t=>{
    const award=['draft_award',{name:'阅读',points:3,amountSource:'explicit'}];
    const {turn,read}=await fixture(t,[[plan],{content,calls:[award]}],instruction);
    assert.equal(turn.status,200);
    const chat=await read();
    assert.ok(!JSON.stringify(chat).includes(content));
    const rows=chat.draft.result.steps;
    assert.equal(rows[0].action.type,'points.add');
    assert.deepEqual(rows[1].after,[0]);
    assert.equal(rows[1].data,undefined);
    assert.equal(rows[2].data.available,23);
  });
  const savedClaim='已经帮你把常用行为保存成画画，每次两分。';
  const correction=['draft_rule',{name:'画画',points:2}];
  const revise=['load_skill',{skills:['points'],ruleOperation:'revise_pending'}];
  async function editRule(t,response,plan=revise) {
    const scenario=[[['load_skill',{skills:['points']}]],
      [['draft_rule',{name:'阅读',categoryId:'study'}]],...(plan?[[plan]]:[]),response];
    const {turn,post,read,ledger,before}=await fixture(t,scenario,'新建阅读的常用行为');
    assert.equal(turn.status,200);
    const {draft,generation}=await read();
    const turnId=randomUUID();
    const reply=await post('assistant/chat/turn',{generation,text:plan?'改成画画，每次两分':'2',turnId});
    assert.deepEqual(await ledger(),before);
    return {draft,turnId,reply,chat:await read()};
  }
  for(const [label,response] of [
    ['split changes',[['draft_rule',{name:'画画'}],['draft_rule',{points:2}]]],
    ['prose alone',{content:savedClaim,calls:[]}],
    ['a conversation tool',[['respond_conversation',{message:savedClaim}]]],
    ['a free-text question claiming success',[['ask_clarification',{question:savedClaim+'还要继续添加吗？'}]]],
    ['mixed actions',[correction,['draft_award',{name:'画画',points:2,amountSource:'explicit'}]]]
  ]) test('a pending rule revision rejects '+label+' and retains the original draft',async t=>{
    const {draft,turnId,reply,chat}=await editRule(t,response);
    assert.equal(reply.status,503);
    assert.deepEqual(chat.draft,draft);
    assert.equal(chat.retryTurn.turnId,turnId);
    assert.ok(!JSON.stringify(chat).includes(savedClaim));
  });
  test('a pending rule revision can ask about a specific field without claiming a save',async t=>{
    const {draft,reply,chat}=await editRule(t,{calls:[['clarify_rule_field',{field:'categoryId'}]],content:savedClaim});
    assert.equal(reply.status,200);
    assert.deepEqual(chat.draft,draft);
    assert.equal(chat.messages.at(-1).result.kind,'clarify');
    assert.match(chat.messages.at(-1).result.question,/分类/);
    assert.ok(!JSON.stringify(chat).includes(savedClaim));
  });
  test('a pending rule revision shows one confirmation without a premature success message',async t=>{
    const {reply,chat}=await editRule(t,{calls:[correction],content:savedClaim});
    assert.equal(reply.status,200);
    assert.ok(!JSON.stringify(chat).includes(savedClaim));
    assert.deepEqual(chat.draft.result.action.payload.item,{name:'画画',points:2,categoryId:'study'});
    assert.equal(chat.draft.actions.length,1);
    assert.equal(chat.draft.actions[0].status,'pending');
  });
  test('a pending rule completion cannot carry an unverified saved claim',async t=>{
    const {reply,chat}=await editRule(t,{calls:[['complete_point_rule',{points:2}]],content:savedClaim},null);
    assert.equal(reply.status,200);
    assert.ok(!JSON.stringify(chat).includes(savedClaim));
    assert.deepEqual(chat.draft.result.action.payload.item,{name:'阅读',points:2,categoryId:'study'});
  });
  test('a generic rule rewrite cannot replace a pending form when filling one missing value',async t=>{
    const points=['load_skill',{skills:['points']}];
    const scenario=[[points],[['draft_rule',{name:'阅读',categoryId:'study'}]],
      [points],[['draft_rule',{name:'跑步',points:1,categoryId:''}]],
      [['complete_point_rule',{points:1}]]];
    const {turn,read,post,ledger,before}=await fixture(t,scenario,'新建一个阅读的常用行为');
    assert.equal(turn.status,200);
    const {generation,draft}=await read();
    const input={generation,text:'1',turnId:randomUUID()};
    const response=await post('assistant/chat/turn',input);
    assert.equal(response.status,503);
    const failed=await read();
    assert.deepEqual(failed.draft,draft);
    assert.equal(failed.retryTurn.turnId,input.turnId);
    assert.equal((await post('assistant/chat/turn',input)).status,200);
    assert.deepEqual((await read()).draft.result.action.payload.item,{name:'阅读',categoryId:'study',points:1});
    assert.deepEqual(await ledger(),before);
  });
  test('a rule form followed by prose can be completed from its stored action index',async t=>{
    const scenario=[
      [['load_skill',{skills:['points']}]],
      {calls:[['draft_rule',{name:'阅读',categoryId:'study'}]],content:'请补充每次分值。'},
      [['complete_point_rule',{points:1}]]
    ];
    const {turn,read,post,ledger,before}=await fixture(t,scenario,'新建一个阅读的常用行为');
    assert.equal(turn.status,200);
    const {generation,draft}=await read();
    assert.deepEqual(draft.result.steps.map(row=>row.kind),['form','answer']);
    const reply=await post('assistant/chat/turn',{generation,text:'1',turnId:randomUUID()});
    assert.equal(reply.status,200);
    const saved=await read();
    assert.deepEqual(saved.draft.result.action,{type:'pointItem.save',payload:{item:{name:'阅读',points:1,categoryId:'study'}}});
    assert.deepEqual(await ledger(),before);
  });
}

if (!live) for (const order of [[0,1],[1,0]]) {
  test('balance snapshots survive partial confirmation and replay in order '+order,async t=>{
    const award=(name,points)=>['draft_award',{name,points,amountSource:'explicit',afterBalance:true}];
    const scenario=[
      [['load_skill',{skills:['points']}],['read_balance',{}]],
      [award('阅读',4),award('运动',6),['read_balance',{after:[0]}]]
    ];
    const {turn,read,ok,ledger,f,user}=await fixture(t,scenario,'先查余额，阅读加4分后查一下，运动加6分，两笔都记完再查一下。');
    assert.equal(turn.status,200);
    const snapshots=async()=>{
      const steps=(await read()).messages.at(-1).result.steps;
      assert.match(steps.find(s=>s.query?.type==='balance' && !s.after).answer,/办理前/);
      return steps.filter(s=>s.query?.type==='balance').map(s=>[s.after??[],s.data?.available]);
    };
    assert.deepEqual(await snapshots(),[[[0],undefined],[[0,1],undefined],[[],23]]);
    for(const index of order) {
      const {draft}=await read();
      const item=draft.actions.find(row=>row.index===index);
      const action={id:item.actionId,type:item.type,...draft.result.steps[index].action.payload};
      const revision=draft.sourceRevision;
      const body={revision,action,grant:await H.grant(f,user,action,revision),
        assistantDraft:{generation:draft.generation,turnId:draft.turnId}};
      await ok('action',body);
      const saved=await ledger();
      await ok('action',body);
      assert.deepEqual(await ledger(),saved);
      const first=order[0]===0?27:33;
      const complete=index===order[1];
      assert.equal(M.totals(saved.state).available,complete?33:index===0?27:29);
      assert.deepEqual(await snapshots(),[[[0],complete||index===0?first:undefined],[[0,1],complete?33:undefined],[[],23]]);
    }
    assert.equal((await read()).draft,undefined);
  });
}
