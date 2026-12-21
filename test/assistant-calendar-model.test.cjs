'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const M=require('../model.js');
const Calendar=require('../assistant-calendar.cjs');
const T=require('../assistant-tools.cjs');
const now=new Date('2026-12-02T10:00:00+08:00');
const date='2026-12-04';
function family() {
  let state={...M.createSeed(now),tasks:[]};
  for (const [id,time] of [['first','09:00'],['second','15:30']]) {
    state=M.apply(state,{id,type:'task.save',task:{title:'郊游',date,time,note:'带水杯',type:'event',remindDays:2}},now,T.ZONE);
  }
  return state;
}
const change=(state,args,options={})=>Calendar.calendarChange(args,state,now,options,T.normalizeAction);
const propose=(state,task,options={})=>Calendar.proposal(task,state,options,T.normalizeAction,now);

test('calendar reads require an explicit valid date and at most 31 inclusive days',()=>{
  const state=family();
  for (const args of [{},{endDate:date},{date:'2026-02-29'},{date,endDate:'2026-12-03'},{date,endDate:'2027-01-04'}]) {
    assert.equal(T.executeTool('read_tasks',args,state,now).kind,'clarify');
  }
  const range=Calendar.calendarRead(state.tasks,{date,endDate:'2027-01-03',limit:1});
  assert.equal(range.calendarDates.length,31);
  assert.equal(range.data.total,2);
  assert.equal(range.data.hasMore,true);
  assert.deepEqual(range.data.rows.map(t=>t.id),['task-first']);
  const prep=Calendar.calendarRead(state.tasks,{date:'2026-12-02',endDate:'2026-12-03'});
  assert.deepEqual(prep.data.preparation.map(t=>t.id),['task-first','task-second']);
  assert.deepEqual(prep.calendarDates,['2026-12-02','2026-12-03']);
});

test('cancelled reminders do not appear in calendar reads, choices or status drafts', () => {
  const state=M.apply(family(),{id:'cancel',type:'task.cancel',taskId:'task-first'},now,T.ZONE);
  assert.deepEqual(Calendar.calendarRead(state.tasks,{date}).data.rows.map(t=>t.id),['task-second']);
  assert.deepEqual(Calendar.matchingTasks(state.tasks,{title:'郊游'}).map(t=>t.id),['task-second']);
  assert.equal(T.executeTool('draft_reminder_status',{operation:'done',taskId:'task-first'},state,now).kind,'clarify');
});

test('only a structured model choice can resolve an ambiguous calendar change',()=>{
  const state=family(),before=structuredClone(state);
  const args={operation:'move',sourceDate:date,title:'郊游',date:'2026-12-07'};
  const result=change(state,args,{text:'取消所有日程，明天早上'});
  assert.equal(result.kind,'clarify');
  const options={messages:[{role:'assistant',result}],text:result.choices[1].reply};
  assert.equal(change(state,args,options).kind,'clarify');
  const selected={...args,sourceTime:'15:30'};
  const proposal=change(state,selected,{...options,text:'第一个'});
  assert.deepEqual(proposal.action.payload.task,{id:'task-second',type:'event',title:'郊游',date:args.date,time:'15:30',note:'带水杯',remindDays:2});
  assert.match(proposal.summary,/2026-12-04 15:30 → 2026-12-07 15:30/);
  for (const sourceTime of ['11:00','25:00']) assert.equal(change(state,{...args,sourceTime},options).kind,'clarify');
  const removed=M.apply(state,{id:'delete',type:'task.delete',taskId:'task-second'},now,T.ZONE);
  assert.equal(change(removed,selected,options).kind,'clarify');
  assert.deepEqual(state,before);
});

test('calendar proposals keep date, time, duplicate and draft checks without interpreting the parent’s words',()=>{
  const state=family();
  for (const task of [{},{date:'2026-02-29'},{date:'2026-12-01'},{date,time:'24:00'},{date,time:'09:00'}]) {
    assert.equal(propose(state,{title:'郊游',...task}).kind,'clarify');
  }
  const draft=propose(state,{title:'带书',date},{text:'每周五提醒我带书'});
  assert.deepEqual(draft.action.payload.task,{type:'task',title:'带书',date,time:''});
  const options={draft,draftStatus:{actions:[{type:'task.save',status:'pending',index:0}]},text:'改到下午五点'};
  assert.equal(change(state,{operation:'move',time:'17:00'},options).kind,'clarify');
  assert.equal(change(state,{operation:'move',time:'17:00',reference:'last'},options).action.payload.task.time,'17:00');
  assert.equal(change(state,{operation:'cancel',reference:'last'},options).kind,'clarify');
  const saved={draftStatus:{actions:[{type:'task.save',status:'committed',savedTaskId:'task-first'}]}};
  assert.deepEqual(change(state,{operation:'cancel',reference:'last'},saved).action,{type:'task.delete',payload:{taskId:'task-first'}});
});

test('calendar chat uses only the structured date and time on the second turn',async()=>{
  const {createAssistantService}=require('./assistant-fixture.cjs');
  const state=family(), inputs=[];
  const service=createAssistantService({apiKey:'test-key',chatEnabled:true,fetch:async (_url,request)=>{
    const input=JSON.parse(JSON.parse(request.body).messages.at(-1).content);
    inputs.push(input);
    const args=inputs.length===2?{operation:'cancel',title:'郊游',sourceDate:date,sourceTime:'15:30'}:{operation:'cancel',title:'郊游'};
    const call={id:'calendar',type:'function',function:{name:'draft_calendar_change',arguments:JSON.stringify(args)}};
    return new Response(JSON.stringify({choices:[{message:{tool_calls:[call]}}]}));
  }});
  const prompt='帮我取消郊游';
  const result=await service.chat(prompt,state,now);
  assert.equal(result.source,'model');
  assert.equal(result.choices.length,2);
  const messages=[{role:'user',text:prompt},{role:'assistant',text:result.question,result}];
  const reply=await service.chat('下午那场',state,now,{messages});
  assert.equal(reply.source,'model');
  assert.equal(inputs.at(-1).instruction,'下午那场');
  assert.deepEqual(reply.action,{type:'task.delete',payload:{taskId:'task-second'}});
  assert.equal(state.tasks[1].deleted,false);
});

test('calendar cards distinguish explicitly supplied fields from the review snapshot',()=>{
  const state=family(),id='task-first',context={form:'task',targetId:id};
  const move=change(state,{operation:'move',title:'郊游',sourceTime:'09:00',time:'11:00'},{context});
  assert.equal(move.action.payload.task.note,'带水杯');
  assert.deepEqual(move.calendarEditFields,['time']);
  const edit=(patch,extra={})=>T.executeTool('draft_reminder',{id,...patch},state,now,{context,...extra});
  assert.deepEqual(edit({note:'带水杯'}).calendarEditFields,['note']);
  assert.deepEqual(edit({note:''}).calendarEditFields,['note']);
  const stale=edit({note:'带水杯'},{draft:move,draftStatus:{stale:true}});
  assert.equal(stale.action.payload.task.time,'09:00');
  assert.deepEqual(stale.calendarEditFields,['note']);
});

test('a time edit on the current form does not send a replacement for unsaved note fields',()=>{
  const state=family(),id='task-first';
  const context={form:'task',targetId:id};
  const edit=T.executeTool('draft_reminder',{id,time:'11:00'},state,now,{context});
  const editor={...state.tasks.find(row=>row.id===id),note:'另外带帽子'};
  const applied={...editor,...edit.action.payload.task};
  assert.equal(applied.note,'另外带帽子');
  assert.equal(applied.time,'11:00');
  assert.match(edit.summary,/郊游.*09:00.*11:00/);
});

test('follow-up edits compose the pending fields of the same task across tool paths',()=>{
  const state=family(),id='task-first',context={form:'task',targetId:id};
  const next=(card,status='pending')=>({context,draft:{kind:'steps',steps:[{kind:'answer'},card]},
    draftStatus:{actions:[{index:1,type:'task.save',status,savedTaskId:id}]}});
  const move=(args,options)=>change(state,{operation:'move',reference:'last',...args},options);
  const first=change(state,{operation:'move',title:'郊游',sourceTime:'09:00',date:'2026-12-05'},{context});
  const second=move({time:'17:00'},next(first));
  assert.deepEqual(second.calendarEditFields,['date','time']);
  assert.deepEqual([second.action.payload.task.date,second.action.payload.task.time],['2026-12-05','17:00']);
  assert.match(second.summary,/2026-12-05 17:00/);
  const third=T.executeTool('draft_reminder',{id,base:'pending',note:'带水杯'},state,now,next(second));
  const last=move({date},next(third));
  assert.deepEqual(last.calendarEditFields,['date','time','note']);
  assert.deepEqual([last.action.payload.task.date,last.action.payload.task.time,last.action.payload.task.note],[date,'17:00','带水杯']);
  const legacy={...first};delete legacy.calendarEditFields;
  assert.deepEqual(move({time:'17:00'},next(legacy)).calendarEditFields,['date','time']);
  const fresh=move({time:'18:00'},next(first,'committed'));
  assert.deepEqual(fresh.calendarEditFields,['time']);
  assert.equal(fresh.action.payload.task.date,date);
  assert.equal(move({time:'18:00'},{...next(first),draftStatus:{...next(first).draftStatus,stale:true}}).kind,'clarify');
  const other=move({time:'18:00'},{...next(first),context:{form:'task',targetId:'task-second'}});
  assert.equal(other.action.payload.task.id,id);
  assert.equal(other.action.payload.task.date,'2026-12-05');
  assert.deepEqual(other.calendarEditFields,['date','time']);
});

test('stale reminder edits compare persisted fields even for a legacy untrimmed draft',()=>{
  const state=family(),id='task-first';
  const context={form:'task',targetId:id};
  const prior={id,title:' 放风筝 ',note:'　带线轴 ',date,time:'08:00'};
  const draft={kind:'action',action:{type:'task.save',payload:{task:prior}}};
  const edit=(patch,stale=true)=>T.executeTool('draft_reminder',{id,...patch},state,now,{context,draft,draftStatus:{stale}});
  for (const patch of [{note:'带线轴'},{title:'放风筝　'},{...prior,time:'11:00',note:'带线轴！'}]) {
    assert.equal(edit(patch).kind,'clarify',JSON.stringify(patch));
  }
  const move=edit({date:'2026-12-05',time:'11:00'}).action.payload.task;
  assert.deepEqual([move.title,move.note,move.date,move.time],['郊游','带水杯','2026-12-05','11:00']);
  const fresh=edit({title:'放风筝',note:'带线轴',time:'11:00'},false).action.payload.task;
  assert.deepEqual([fresh.title,fresh.note,fresh.time],['放风筝','带线轴','11:00']);
});

test('new reminder proposals track supplied fields without altering normalized task payloads',()=>{
  const state=family();
  const implicit=propose(state,{title:'带水杯',date});
  assert.deepEqual(implicit.action.payload.task,{type:'task',title:'带水杯',date,time:''});
  assert.deepEqual(implicit.calendarProposalFields,['title','date']);
  const moved=change(state,{operation:'move',reference:'last',date:'2026-12-06'},{
    draft:implicit,draftStatus:{actions:[{index:0,type:'task.save',status:'pending'}]}
  });
  assert.deepEqual(moved.action.payload.task,{type:'task',title:'带水杯',date:'2026-12-06',time:''});
  assert.deepEqual(moved.calendarProposalFields,['title','date']);
  const explicit=propose(state,{title:'带水杯',date,time:'19:30',type:'event'});
  assert.deepEqual(explicit.calendarProposalFields,['type','title','date','time']);
});

test('app.js preserves hand-filled time and type on a manual new-task editor when applying a new reminder card without time',()=>{
  const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
  const state=family();
  let chatConfig, enter;
  const elements=new Map(), docListeners={};
  const makeEl=(id='')=>({id,innerHTML:'',textContent:'',className:'',style:{},scrollTop:0,hidden:false,disabled:false,attributes:{},children:[],
    getAttribute(k){return this.attributes[k]||null;},setAttribute(k,v){this.attributes[k]=v;},removeAttribute(k){delete this.attributes[k];},
    focus(){},querySelector:()=>null,querySelectorAll:()=>[],classList:{add(){},remove(){},toggle(){}},
    appendChild(n){this.children.push(n);},removeChild(){},contains:()=>false,getClientRects:()=>[]});
  for (const id of ['app','toast','main','sheet-title']) elements.set(id,makeEl(id));
  const overrides={};
  const appEl=elements.get('app');
  let appHtml='';
  Object.defineProperty(appEl,'innerHTML',{get(){return appHtml;},set(v){appHtml=v;for (const k of Object.keys(overrides)) delete overrides[k];}});
  const formEl={...makeEl('editor-form'),get elements(){
    const html=elements.get('app').innerHTML, list=[];
    for (const m of html.matchAll(/<(?:input|textarea)\b[^>]*\bname="([^"]+)"[^>]*>/g)) {
      const name=m[1], val=m[0].match(/\bvalue="([^"]*)"/)?.[1]??'';
      list.push({name,value:Object.hasOwn(overrides,name)?overrides[name]:val,disabled:/\bdisabled\b/.test(m[0]),type:m[0].match(/\btype="([^"]*)"/)?.[1]||'text'});
    }
    return list;
  }};
  const doc={hidden:false,body:makeEl('body'),documentElement:{style:{setProperty(){}},classList:{toggle(){}}},activeElement:null,
    addEventListener(name,fn){(docListeners[name]||(docListeners[name]=[])).push(fn);},
    getElementById:id=>id==='editor-form'?(elements.get('app').innerHTML.includes('id="editor-form"')?formEl:null):elements.get(id)||null,
    querySelector:()=>null,querySelectorAll:()=>[],createElement:()=>makeEl()};
  const win={__TTJF_SAAS__:true,FamilyModel:M,FamilyHomePoints:require('../home-points.js'),innerWidth:390,innerHeight:844,
    performance:{now:()=>0},localStorage:{getItem:()=>null,setItem(){},removeItem(){}},
    location:{protocol:'https:',hash:'',pathname:'/',search:''},history:{replaceState(){}},
    addEventListener(){},requestAnimationFrame(){},matchMedia:()=>({matches:false}),getComputedStyle:()=>({getPropertyValue:()=>''}),
    FamilySaas:{ready:()=>true,owns:()=>true,isOwner:()=>true,capture:()=>({}),current:()=>true,track:()=>()=>{},request(){},start(opts){enter=opts.enter;}},
    FamilyAssistantPanel:{init(cfg){chatConfig=cfg;},isOpen:()=>false,open(){}}};
  const ctx={window:win,document:doc,location:win.location,localStorage:win.localStorage,Date,console,setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){}};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.resolve(__dirname,'..','app.js'),'utf8'),ctx);
  enter({state:structuredClone(state),revision:1,familyDay:'2026-12-02',serverNow:now.toISOString(),parent:{configured:true,method:'pin'}});

  const click=(action,id)=>{const el=makeEl();el.attributes['data-action']=action;if(id)el.attributes['data-id']=id;docListeners.click.forEach(fn=>fn({target:el,preventDefault(){}}));};
  const setTime=value=>{overrides.time=value;const target=Object.assign(makeEl(),{name:'time',value,form:formEl});docListeners.input.forEach(fn=>fn({type:'input',target}));};
  click('nav','reminders');
  click('task-new');
  click('form-task-type','event');
  setTime('19:30');
  const formVal=name=>Object.hasOwn(overrides,name)?overrides[name]:elements.get('app').innerHTML.match(new RegExp(`name="${name}"[^>]*value="([^"]*)"`))?.[1];
  assert.equal(formVal('type'),'event');
  assert.equal(formVal('time'),'19:30');

  const draft={generation:'g',turnId:'t',sourceRevision:1,familyDay:'2026-12-02',actions:[{index:0,type:'task.save',status:'pending',actionId:'task-act-1'}]};
  // Case 1: proposal omitted time/type.
  assert.equal(chatConfig.applyResult(propose(state,{title:'带水杯',date}),{draft,index:0}),true);
  assert.equal(formVal('title'),'带水杯');
  assert.equal(formVal('type'),'event');
  assert.equal(formVal('time'),'19:30');

  // Case 2: fresh manual form where model explicitly sent default type='task' & time=''.
  click('form-close');
  click('task-new');
  click('form-task-type','event');
  setTime('19:30');
  assert.equal(chatConfig.applyResult(propose(state,{title:'带雨衣',date,type:'task',time:''}),{draft,index:0}),true);
  assert.equal(formVal('title'),'带雨衣');
  assert.equal(formVal('type'),'event');
  assert.equal(formVal('time'),'19:30');

  // Case 3: explicit non-empty time updates time.
  assert.equal(chatConfig.applyResult(propose(state,{title:'带雨衣',date,time:'08:00'}),{draft,index:0}),true);
  assert.equal(formVal('time'),'08:00');
});

test('assistant-panel does not revert to background selectedDate after a multi-day calendar query',()=>{
  const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
  const ids={};
  const makeNode=(id='')=>{const listeners={};const n={id,innerHTML:'',textContent:'',value:'',hidden:false,disabled:false,readOnly:false,scrollTop:0,scrollHeight:0,clientHeight:0,
    style:{},attributes:{},listeners,classList:{toggle(){},add(){},remove(){}},
    addEventListener(type,fn){(listeners[type]||(listeners[type]=[])).push(fn);},removeEventListener(){},focus(){},
    setAttribute(k,v){this.attributes[k]=v;},getAttribute(k){return this.attributes[k]||null;},removeAttribute(k){delete this.attributes[k];},
    contains:()=>false,getClientRects:()=>[],querySelector:sel=>sel==='.assistant-examples'?examples:makeNode(),querySelectorAll:()=>[],
    appendChild(){}};if(id)ids[id]=n;return n;};
  const examples=makeNode(), host=makeNode('family-assistant-host');
  for (const id of ['family-assistant-panel','assistant-chat-input','assistant-chat-log','assistant-chat-status','assistant-panel-context',
    'assistant-chat-send','assistant-chat-count','assistant-chat-feedback','assistant-chat-error','assistant-clear-confirm','assistant-chat-form']) makeNode(id);
  const doc={hidden:false,body:makeNode('body'),activeElement:null,addEventListener(){},getElementById:id=>ids[id]||null,createElement:()=>host};
  const win={document:doc,innerWidth:390,innerHeight:844,addEventListener(){},requestAnimationFrame:()=>1,cancelAnimationFrame(){},setTimeout:()=>1,clearTimeout(){}};
  const ctx={window:win,document:doc,Date,console};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.resolve(__dirname,'..','assistant-panel.js'),'utf8'),ctx);

  const requests=[];
  let nextResult=null;
  const messages=[];
  const panel=win.FamilyAssistantPanel;
  panel.init({
    scope:()=>'fam-1',
    context:()=>({view:'reminders',selectedDate:'2026-12-03'}),
    contextLabel:()=>'提醒 · 2026-12-03',
    request(_method,url,body,cb){
      if (url.endsWith('/read')) return cb(200,{generation:'gen-1',messages:[...messages],draft:null,hasMore:false,nextCursor:null});
      requests.push(body);
      messages.push({role:'user',turnId:body.turnId,text:body.text});
      messages.push({role:'assistant',turnId:body.turnId,text:'ok',result:nextResult});
      cb(200,{generation:'gen-1',messages:[...messages],draft:null,hasMore:false,nextCursor:null});
    }
  });
  panel.open();
  const send=(text,result)=>{
    nextResult=result;
    ids['assistant-chat-input'].value=text;
    ids['assistant-chat-input'].listeners.input.forEach(fn=>fn());
    host.listeners.submit.forEach(fn=>fn({target:ids['assistant-chat-form'],preventDefault(){},stopPropagation(){}}));
  };
  send('下周五有什么安排？',{kind:'answer',answer:'2026-12-11',calendarDates:['2026-12-11']});
  assert.equal(requests[0].context.selectedDate,'2026-12-03');
  assert.equal(ids['assistant-panel-context'].textContent,'提醒 · 2026-12-11');
  send('下周有什么安排？',{kind:'answer',answer:'多日安排',calendarDates:['2026-12-07','2026-12-08','2026-12-09']});
  assert.equal(requests[1].context.selectedDate,'2026-12-11');
  assert.doesNotMatch(ids['assistant-panel-context'].textContent,/2026-12-03/);
  send('再查一下',{kind:'answer',answer:'请指定日期'});
  assert.equal(requests[2].context.selectedDate,undefined);
});
