'use strict';

const {runAgent}=require('./assistant-agent.cjs');
const M = require('./model.js');
const T = require('./assistant-tools.cjs');
const Calendar = require('./assistant-calendar.cjs');
const SCOPES = ['general','points','pointItems','pointItemCreate'];
function contextOf(options) {
  if (options.context === undefined) return {view:'home',form:''};
  if (typeof options.context === 'string') return SCOPES.includes(options.context) ? {scope:options.context,view:'home',form:''} : null;
  if (!T.plain(options.context)) return null;
  const context = T.copy(options.context,['scope','view','form','targetId','selectedDate','notificationStatus']);
  if (Object.keys(context).some(key => typeof context[key]!=='string' || context[key].length>200)) return null;
  if (context.scope && !SCOPES.includes(context.scope)) return null;
  if (context.selectedDate) {
    try { if (!/^\d{4}-\d{2}-\d{2}$/.test(context.selectedDate)) return null; M.dateKey(context.selectedDate,T.ZONE); }
    catch (_) { return null; }
  }
  if (context.notificationStatus && !['enabled','disabled','unavailable','unknown'].includes(context.notificationStatus)) return null;
  if (context.targetId && !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(context.targetId)) return null;
  // Form/view names are presentation hints, not authority to choose any entity.
  for (const key of ['view','form']) if (context[key] && !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(context[key])) return null;
  if (context.form==='pointItem' && !context.scope) context.scope=context.targetId?'pointItems':'pointItemCreate';
  return context;
}
function modelContext(state,now,context,options) {
  const parts=M.calendarParts(now,T.ZONE);
  function project(rows,keys) {
    const selected=context.targetId && rows.find(row=>row.id===context.targetId);
    return selected?[T.copy(selected,keys)]:[];
  }
  if (context.scope==='pointItemCreate') return {scope:context.scope,pointCategories:T.modelPointCategories(state)};
  const monday=M.addDays(parts.date,-((parts.weekday+6)%7),T.ZONE);
  const reference=Calendar.priorTask(state,options);
  const view=context.form && context.form!=='assistant'?context.view:'';
  return {scope:context.scope,lastCalendarTask:reference?T.copy(reference,['id','title','type','date','time']):undefined,familyDay:parts.date,weekStart:monday,nextWeekStart:M.addDays(monday,7,T.ZONE),selectedDate:context.selectedDate||undefined,notificationStatus:context.notificationStatus,localTime:parts.time,view,form:context.form || '',targetId:context.targetId || '',
    pointCategories:context.form==='points' || context.form==='pointItem' || context.scope==='points' || context.scope==='pointItems' ? T.modelPointCategories(state) : [],
    giftCatalog:!context.scope || context.scope==='general'?{currency:'积分',lookup:'load_skill',skill:'gifts'}:undefined,
    pointItems:project(state.pointItems,['id','name','points','enabled','categoryId']),rewards:project(state.rewards,['id','name','points','category','enabled']),
    tasks:project(state.tasks.filter(row=>!row.deleted),['id','title','date','time','type','done']),
    requests:project((state.requests || []).filter(row=>row.status==='pending'),['id','rewardId','name','points','status'])};
}
const credentialName = String.raw`(?:密码|口令|验证码|(?:核验|验证)(?:题目?)?(?:的)?答案|授权令牌|访问令牌|会话凭据|\b(?:password|passcode|pin|otp|api[_ -]?key|access[_ -]?token)\b)`;
const assignment = String.raw`(?:["']?[ \t]*(?:(?:就)?是(?!什么|怎么|如何|否)|为(?!什么)|如下|\bis\b|\bset to\b|[:：=])[ \t:：=]*)`;
const secretValue = String.raw`(?:"[^"\r\n]*"|'[^'\r\n]*'|“[^”\r\n]*”|「[^」\r\n]*」|\x60[^\x60\r\n]*\x60|[^，,。；;\r\n]+)`;
const explicitSecret = new RegExp('(' + credentialName + assignment + ')' + secretValue, 'gi');
const bareSecret = /((?:密码|口令|验证码)[ \t]+|\b(?:pin|otp)[ \t]*(?=\d{4,})|\b(?:password|passcode)[ \t]+(?=\S*[0-9_!#$%]))([^\s，,。；;]+)/gi;

function redactSecrets(text) {
  // Mask values at the provider boundary while keeping the rest of the conversation.
  return text.replace(explicitSecret, '$1[已隐藏]').replace(bareSecret, '$1[已隐藏]');
}
function historyForModel(messages,redact=redactSecrets) {
  if (!Array.isArray(messages)) return [];
  const filtered=[];
  for (const row of messages.slice(-64)) {
    if (!T.plain(row) || !['user','assistant'].includes(row.role)) continue;
    const text=typeof row.text==='string'?row.text:row.content;
    if (typeof text!=='string' || !text.trim()) continue;
    filtered.push({role:row.role,text:redact(text)});
  }
  const selected=filtered.slice(-24);
  const perMessage=Math.min(1200,Math.floor(12000/Math.max(1,selected.length)));
  return selected.map(row=>({...row,text:row.text.slice(0,perMessage)}));
}
function modelDraftStatus(status) {
  if (!T.plain(status) || !Array.isArray(status.actions)) return null;
  const actions=status.actions.slice(0,6).filter(row=>T.plain(row) && Number.isSafeInteger(row.index) && row.index>=0 && row.index<6 && ['pending','committed'].includes(row.status)).map(row=>T.copy(row,['index','type','status','savedTaskId']));
  return {actions,...(status.stale===true?{stale:true}:{}),...(Number.isSafeInteger(status.sourceRevision)?{sourceRevision:status.sourceRevision}:{}),...(typeof status.familyDay==='string' && /^\d{4}-\d{2}-\d{2}$/.test(status.familyDay)?{familyDay:status.familyDay}:{})};
}
function safeDraft(draft) {
  if (!T.plain(draft)) return null;
  // A saved draft is conversation data, including committed steps. Do not
  // re-interpret it against today's state or lose its original step indexes.
  if (draft.kind==='action' && T.plain(draft.action)) return {...T.copy(draft,['kind','suggestedCategoryName']),action:T.copy(draft.action,['type','payload'])};
  if (draft.kind==='form') return T.copy(draft,['kind','form','fields','missing','question']);
  if (draft.kind==='steps' && Array.isArray(draft.steps)) return {kind:draft.kind,steps:draft.steps.slice(0,6).map(safeDraft)};
  if (draft.kind==='answer') return T.copy(draft,['kind','scope','answer','query','after','deferred']);
  if (draft.kind==='clarify') return T.copy(draft,['kind','question']);
  if (draft.kind==='route') return T.copy(draft,['kind','route']);
  return null;
}
function tagged(result) {
  const stamp={mode:'connected',source:'model',label:result.scope==='conversation'?'AI 回复':'AI 已整理'};
  if (result.kind==='steps') result={...result,steps:result.steps.map(row=>({...row,...stamp}))};
  return {...result,...stamp};
}
function createChat({apiKey,endpoint,model,fetchImpl,timeoutMs,readBounded,observe,enabled}) {
  function status() {
    if (!enabled || !apiKey) return {enabled:false,mode:'unavailable',label:enabled?'AI 服务未配置':'AI 服务未启用'};
    return {enabled:true,mode:'connected',label:'AI 家长助手'};
  }
  async function chat(text,state,suppliedNow,inputOptions={}) {
    if (typeof text!=='string' || !text.trim() || text.length>1200) return {...T.clarify('请输入 1–1200 字，说明想查什么或整理什么。'),source:'local',label:'输入校验'};
    const now=suppliedNow===undefined?new Date():new Date(suppliedNow), context=T.plain(inputOptions)?contextOf(inputOptions):null;
    if (!context || !Number.isFinite(+now)) return {...T.clarify('请从当前家庭重新打开助手后再试。'),source:'local',label:'输入校验'};
    if (!enabled || !apiKey) throw new Error('ASSISTANT_UNAVAILABLE');
    const options=context.scope==='pointItemCreate'?{context}:{...inputOptions,context};
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),timeoutMs);
    try {
      const redact=value=>redactSecrets(value).split(apiKey).join('[已隐藏]');
      const messages=historyForModel(options.messages,redact);
      const previous=Array.isArray(options.messages)?options.messages.at(-1):null;
      const replyTo=previous?.role==='assistant' && previous.result?.kind==='clarify' && messages.at(-1)?.role==='assistant'
        ?messages.at(-1).text:undefined;
      const questionOnly=options.draft?.kind==='clarify' && messages.length>0;
      const modelInput=JSON.stringify({context:modelContext(state,now,context,options),messages,
        draft:questionOnly?null:safeDraft(options.draft),draftStatus:questionOnly?null:modelDraftStatus(options.draftStatus),
        replyTo,instruction:text.trim()},(_key,value)=>typeof value==='string'?redact(value):value);
      const signal=controller.signal;
      const result=await Promise.race([
        runAgent({apiKey,endpoint,model,fetchImpl,readBounded,redact,signal,modelInput,state,now,options,observe}),
        new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
      ]);
      return T.fitResult(tagged(result),state,now);
    } catch (_) {
      // The SaaS caller records a failed turn and offers the same-turn retry.
      // Neither local keyword interpretation nor provider details escape here.
      throw new Error('ASSISTANT_UNAVAILABLE');
    } finally { clearTimeout(timer); }
  }
  return {chat,status};
}
module.exports={createChat,contextOf,historyForModel};
