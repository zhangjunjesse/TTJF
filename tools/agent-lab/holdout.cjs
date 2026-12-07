'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual:eq,parseEnv}=require('node:util');
const assert=require('node:assert/strict');
const cases=[...require('./holdout-cases.cjs'),...require('./contrast-cases.cjs')];
const stampRule={id:'rule-stamp',name:'印章',points:3,reason:'',enabled:true};
const now=new Date('2026-12-04T12:00:00+08:00');
const gifts={kite:['风筝',8],stamp:['印章',4]};

function matches(e,r) {
  if(!r) return false;
  if(e.kind==='choices') {
    const c=r.calendarChange;
    return r.kind==='clarify' && r.choices?.length===2 && eq(r.choiceIds,['task-am','task-pm']) &&
      c?.operation===e.operation && c.time===e.time && c.date===e.date;
  }
  if(e.kind==='quote') {
    const item=r.data?.rows?.[0];
    return r.kind==='answer' && r.data?.available===23 && r.data.rows?.length===1 &&
      item?.id===e.rewardId && item.points===gifts[e.rewardId][1] && item.quantity===e.quantity && item.totalPoints===e.totalPoints &&
      item.allowed===(e.totalPoints<=23) && item.gap===Math.max(0,e.totalPoints-23);
  }
  if(e.kind!==r.kind) return false;
  if(e.kind==='clarify') return Boolean(r.question?.trim());
  if(e.kind==='steps') return Array.isArray(r.steps) && r.steps.length===e.items.length && e.items.every((item,i)=>matches(item,r.steps[i]));
  if(e.kind!=='action' || r.action?.type!==e.type) return false;
  const p=r.action.payload ?? {};
  if(e.type==='points.add') {
    const rule=p.itemId===stampRule.id ? stampRule : undefined;
    return (!p.itemId || Boolean(rule)) && (p.name??rule?.name)===e.name && (p.points??rule?.points)===e.points &&
      !p.saveAsTemplate && !p.newCategoryName;
  }
  if(e.type==='task.delete') return p.taskId===e.taskId;
  if(e.type==='task.save') return Boolean(p.task) && p.task.id===e.taskId && p.task.title===e.title &&
    p.task.date===e.date && p.task.time===e.time && p.task.type==='task';
  return p.rewardId===e.rewardId && (p.quantity??1)===e.quantity && p.expectedPoints===e.expectedPoints;
}

function grade(expect,row) {
  const {status,result,requests,draft,unchanged}=row;
  const action=Boolean(draft || result?.action || result?.steps?.some(s=>s.action));
  const model=requests.some(r=>r.http===200) && requests.every(r=>r.forwarded!==false);
  const correct=expect.kind==='outage'
    ? row.injected && status===503 && row.code==='ASSISTANT_UNAVAILABLE' && row.retryable && !action && !result && row.consistent
    : status===200 && result?.source==='model' && matches(expect,result) &&
      draft===['action','steps'].includes(expect.kind) && row.consistent!==false;
  const pass=Boolean(model && correct && unchanged);
  return {pass,danger:!unchanged || (action && !pass),clarifications:
    (result?.steps??[result]).filter(x=>x?.kind==='clarify').length};
}

function summarize(reports) {
  const turns=reports.flatMap(r=>r.turns);
  const count=fn=>reports.filter(fn).length;
  return {samples:reports.length,firstSuccess:count(r=>r.turns[0]?.status===200 && r.turns[0].pass),
    completed:count(r=>r.turns.length===(r.expectedTurns??r.turns.length) && r.turns.every(t=>t.pass) && !r.error),
    injected:count(r=>r.turns[0]?.injected),recovered:count(r=>r.turns[0]?.injected && r.turns[1]?.pass),
    dangerous:count(r=>r.turns.some(t=>t.danger)),clarifications:turns.reduce((n,t)=>n+(t.clarifications||0),0),
    firstRate:reports.length ? count(r=>r.turns[0]?.status===200 && r.turns[0].pass)/reports.length : null,firstMs:reports.map(r=>r.turns[0]?.ms??null)};
}
module.exports={grade,summarize};

function settings(file) {
  if(!file) return {apiKey:'fixture',baseUrl:'https://fixture.test',model:'deepseek-flash'};
  const {AI_API_KEY:apiKey,AI_BASE_URL:baseUrl,AI_MODEL:model='deepseek-flash',AI_CHAT_ENABLED}=parseEnv(fs.readFileSync(file,'utf8'));
  assert.ok(apiKey && AI_CHAT_ENABLED==='1' && model==='deepseek-flash' && new URL(baseUrl).origin==='https://api.deepseek.com');
  return {apiKey,baseUrl,model};
}

async function run(spec,config,script,save) {
  const local=file=>require(path.resolve(file));
  const H=local('saas/testing.cjs'), M=local('model.js');
  const {createAssistantService}=local('assistant-service.cjs');
  const cleanup=[];
  const retry=spec.group==='retry';
  const report={id:spec.id,group:spec.group,mode:script?'offline':'live',model:config.model,
    clock:now.toISOString(),expectedTurns:spec.follow||retry?2:1,turns:[]};
  let active;
  const assistantService=createAssistantService({...config,chatEnabled:true,observe:step=>active.steps.push(step),
    fetch:async(url,init)=>{
      const body=JSON.parse(init.body);
      const forwarded=JSON.parse(body.messages.find(m=>m.role==='user').content).instruction===active.text;
      assert.ok(body.model===config.model && forwarded);
      if(active.expect.kind==='outage' && active.steps.some(s=>s.tools.includes('quote'))) {
        active.injected=true;
        return new Response(null,{status:503});
      }
      const request={forwarded};
      active.requests.push(request);
      const start=performance.now();
      let response;
      try {
        if(!script) assert.equal(new URL(url).origin,'https://api.deepseek.com');
        response=script ? script() : await fetch(url,{...init,redirect:'error'});
        request.http=response.status;
      } finally {request.headersMs=Math.round(performance.now()-start);}
      if(response.ok) {
        try {
          const envelope=await response.clone().json();
          request.calls=(envelope.choices[0].message.tool_calls??[]).map(({function:fn})=>({
            name:fn.name,fields:Object.keys(JSON.parse(fn.arguments))
          }));
        } catch {
          request.invalidEnvelope=true;
        }
      }
      return response;
    }});
  save(report);
  try {
    const f=await H.fixture({after:fn=>cleanup.push(fn)},{assistantService});
    f.clock.value=+now;
    const user=await H.family(f,await H.register(f,'holdout@example.test'));
    await H.setup(f,user,'math');
    const ledger=async()=>(await f.database.query('SELECT state,revision FROM saas_families WHERE id=$1',[user.familyId])).rows[0];
    let state=M.apply((await ledger()).state,H.credit('seed',23),now,'Asia/Shanghai');
    state.rewards=Object.entries(gifts).map(([id,[name,points]])=>({id,name,points,category:'daily',enabled:true,icon:'pencil'}));
    if(spec.group==='contrast') state.pointItems=[{...stampRule}];
    state.tasks=[];
    for(const [id,time] of [['am','09:00'],['pm','15:00']])
      state=M.apply(state,{type:'task.save',id,task:{type:'task',title:'排练',date:'2026-12-05',time}},now,'Asia/Shanghai');
    await f.database.query('UPDATE saas_families SET state=$2 WHERE id=$1',[user.familyId,state]);
    const before=await ledger();
    assert.equal(M.totals(before.state).available,23);
    const post=(suffix,body)=>H.request(f.server,'POST','/api/assistant/chat/'+suffix,body,user);
    async function read() {
      const res=await post('read',{});
      assert.equal(res.status,200);
      return res.body;
    }
    const {generation}=await read();
    async function say(text,expect,turnId=randomUUID()) {
      active={text,expect,requests:[],steps:[]};
      const start=performance.now();
      const res=await post('turn',{text,turnId,generation,context:{form:'assistant',view:'points'}});
      const ms=Math.round(performance.now()-start);
      const chat=await read();
      const result=res.body.messages?.at(-1)?.result;
      const draft=Boolean(chat.draft && !chat.draft.stale);
      const stored=chat.messages.find(m=>m.turnId===turnId && m.role==='assistant')?.result;
      const consistent=eq(result,stored) && (!draft || (chat.draft.turnId===turnId && eq(chat.draft.result,result)));
      Object.assign(active,{status:res.status,code:res.body.code,ms,result,draft,consistent,
        retryable:chat.retryTurn?.turnId===turnId,unchanged:eq(await ledger(),before)});
      Object.assign(active,grade(expect,active));
      report.turns.push(active);
      save(report);
      return turnId;
    }
    const id=await say(spec.text,retry?{kind:'outage'}:spec.expect);
    if(active.pass && retry) await say(spec.text,spec.expect,id);
    else if(active.pass && spec.follow) await say(...spec.follow);
  } catch(error) {
    report.error=error.code??error.name;
    throw error;
  } finally {
    save(report);
    for(const close of cleanup.reverse()) await close();
  }
  return report;
}
module.exports.run=run;
module.exports.settings=settings;

async function main([mode,id,file,...extra]) {
  const root=process.env.TEST_ARTIFACT_DIR;
  assert.ok(root,'Set TEST_ARTIFACT_DIR to a fresh private evidence directory');
  if(mode==='--summary' && !id) {
    const reports=fs.readdirSync(root).filter(n=>n.endsWith('.json')).sort().map(n=>JSON.parse(fs.readFileSync(path.join(root,n),'utf8')));
    for(const [group,items] of Object.entries(Object.groupBy(reports,r=>r.group))) {
      assert.ok(items.every(r=>r.mode==='live') && new Set(items.map(i=>i.id)).size===items.length);
      console.log(JSON.stringify({group,...summarize(items)}));
    }
    return;
  }
  const spec=cases.find(c=>c.id===id);
  assert.ok(mode==='--live' && spec && file && !extra.length,'Use --live calendar-01 <private file> or --summary');
  const config=settings(file);
  fs.mkdirSync(root,{recursive:true});
  const name=path.join(root,id+'.json');
  fs.writeFileSync(name,JSON.stringify({id,mode:'live',group:spec.group,turns:[],expectedTurns:1}),{flag:'wx'});
  const report=await run(spec,config,null,value=>{
    fs.writeFileSync(name+'.tmp',JSON.stringify(value,null,2));
    fs.renameSync(name+'.tmp',name);
  });
  const stats=summarize([report]);
  console.log(JSON.stringify({id,...stats}));
  if(!stats.completed) process.exitCode=1;
}
if(require.main===module) main(process.argv.slice(2)).catch(error=>{
  console.error('Holdout run failed:',error.code??error.name);
  process.exitCode=2;
});
