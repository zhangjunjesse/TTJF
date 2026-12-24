'use strict';

// This module only reads state and validates proposals. M.apply returns a copy;
// no database, grant, receipt, or persistence API is available to the tools.
const M = require('./model.js');
const Calendar = require('./assistant-calendar.cjs');
const A = require('./assistant.js');
const configured = require('./config/assistant/tools.json');
const ZONE = 'Asia/Shanghai';
const ROUTES = Object.freeze({points:'积分',pointItems:'常用行为',rewards:'礼品',redemptions:'兑换记录',reminders:'提醒',family:'家庭管理',parent:'家长验证',partner:'伙伴',farm:'农场',profile:'孩子资料',settings:'设置'});
const IMPLEMENTED = ['read_balance','read_ledger','read_week_summary','read_category_trends','read_rules','read_rewards','read_requests','read_tasks','read_notification_status','read_family_settings','read_guidance',
  'draft_award','draft_point_category','draft_batch_categorize','draft_rule','draft_reward','draft_redemption_request','draft_redemption_approval','draft_redemption_cancel',
  'draft_direct_redemption','draft_rule_delete','draft_calendar_change','draft_reminder','draft_reminder_status','draft_settings','open_view','ask_clarification','respond_conversation','cancel_draft'];
const contracts = new Map(configured.tools.map(tool => [tool.function.name, tool.function.parameters]));
if (configured.version !== 1 || contracts.size !== IMPLEMENTED.length || IMPLEMENTED.some(name => !contracts.has(name))) {
  throw new Error('助手工具配置与服务端白名单不一致');
}
const plain = value => !!value && Object.getPrototypeOf(value) === Object.prototype;
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const clean = value => typeof value === 'string' ? value.trim() : '';
const copy = (value, keys) => Object.fromEntries(keys.filter(key => own(value, key)).map(key => [key,value[key]]));
const clarify = question => ({kind:'clarify',question});
const answer = (title, text, query, data) => ({kind:'answer',title,answer:text,query,data});
const entity = (list, id) => list.find(row => row.id === id);
function conversationReply(message) {
  if (typeof message!=='string' || !message.trim() || message.length>18000) return clarify('回复文字的格式不符合要求，请重试。');
  return {kind:'answer',scope:'conversation',title:'家长助手',answer:message};
}
function dateRange(now,period,days=7) {
  const window=reportWindow({period,days},now);
  return {from:M.addDays(window.end,1-window.days,ZONE),to:window.end,...(period || days===7?{period:period || 'last7'}:{})};
}
function behaviorMatcher(behavior,state,exact) {
  if (exact) {
    const templates=new Set(state.pointItems.filter(item=>!item.deleted && item.name===behavior).map(item=>item.id));
    return row=>row.name===behavior || templates.has(row.itemId);
  }
  return row=>row.name.includes(behavior) || state.pointItems.some(item=>item.id===row.itemId && item.name.includes(behavior));
}
function pageRows(rows,limit=12) {
  return {rows:rows.slice(0,limit),total:rows.length,hasMore:rows.length>limit,limit};
}
function moreText(page) { return page.hasMore?'\n仅显示前 '+page.rows.length+' 条，共 '+page.total+' 条；更多内容请到对应记录页面查看。':''; }
function reportWindow(args,now) {
  const parts=M.calendarParts(now,ZONE), today=parts.date, weekDays=(parts.weekday+6)%7+1;
  switch (args.period) {
    case 'today': return {end:today,days:1,label:'今天',previous:'昨天'};
    case 'yesterday': return {end:M.addDays(today,-1,ZONE),days:1,label:'昨天',previous:'前天'};
    case 'dayBeforeYesterday': return {end:M.addDays(today,-2,ZONE),days:1,label:'前天',previous:'前一天'};
    case 'week': return {end:today,days:weekDays,offset:7,label:'本周',previous:'上周同期'};
    case 'lastWeek': return {end:M.addDays(today,-weekDays,ZONE),days:7,label:'上周',previous:'前一周'};
    case 'month': return {end:today,days:parts.day,label:'本月',previous:'此前'+parts.day+'天'};
    case 'lastMonth': {
      const end=M.addDays(today,-parts.day,ZONE), days=M.calendarParts(end,ZONE).day;
      return {end,days,label:'上个月',previous:'此前'+days+'天'};
    }
    default: {
      const days=args.period==='last7'?7:args.days || 7;
      return {end:today,days,label:'近'+days+'天',previous:'前'+days+'天'};
    }
  }
}
const categoryRankValue={
  points:row=>row.points,
  count:row=>row.count,
  growth:row=>row.points-row.previousPoints
};
function categoryRankSummary(rows,rankBy) {
  if (!rows.some(row=>row.count || row.previousCount)) return '这两段时间里，账本都没有加分记录。';
  const metric=categoryRankValue[rankBy], most=metric(rows[0]), leaders=rows.filter(row=>metric(row)===most);
  if (!most && rankBy!=='growth') return '本期没有加分记录。';
  const names=leaders.slice(0,4).map(row=>row.name).join('、')+(leaders.length>4?'等 '+leaders.length+' 个分类':'');
  const tied=leaders.length>1?'并列':'', perCategory=leaders.length>1?'，本期各 ':'，本期 ';
  if (rankBy==='points') return tied+'获得积分最多的是'+names+perCategory+most+' 分。';
  if (rankBy==='count') return tied+'加分次数最多的是'+names+perCategory+most+' 笔。';
  if (most>0) return tied+'增分最多的是'+names+'，比上期多 '+most+' 分。';
  return most===0?'没有分类比上期增分，'+names+'的分数持平。':'这些分类都比上期少，'+names+'的降幅最小（'+Math.abs(most)+' 分）。';
}
function categoryTrends(args,state,now,{defer=false}={}) {
  if (args.days && args.period) return clarify('想查哪个日历时段，或最近多少天？请选择一种。');
  const rankBy=args.rankBy || (args.rankGrowth?'growth':'');
  if (args.rankGrowth && rankBy!=='growth') return clarify('想比较本期积分、加分次数，还是比上期多了多少分？');
  const selectors=['categoryId','categoryIds','categoryName'].filter(key=>own(args,key));
  if (selectors.length>1) return clarify('请按分类名称或选定的分类查询。');
  const window=reportWindow(args,now);
  const targetName=own(args,'categoryName') ? clean(args.categoryName) : '';
  if (own(args,'categoryName') && !targetName) return clarify('当前家庭没有「'+args.categoryName+'」这个积分分类。请核对分类名称。');
  const catalog=[...M.pointCategories(state),{id:'',name:'未分类'}];
  const nameMatch=targetName && catalog.find(row=>row.name.toLowerCase()===targetName.toLowerCase());
  if (own(args,'categoryName') && !nameMatch) {
    if (!defer) return clarify('当前家庭没有「'+args.categoryName+'」这个积分分类。请核对分类名称。');
    const limit=args.limit || 12;
    const query={type:'category_trends',...(args.days?{days:args.days}:{period:args.period || 'last7'}),categoryName:targetName,...copy(args,['rankBy','rankGrowth']),limit};
    return answer('分类加分对比','',query,{});
  }
  const report=M.categoryAnalysis(state,window.end,window.days,ZONE,window.offset);
  const {from,to,previousFrom,previousTo}=report;
  const ids=args.categoryIds || (own(args,'categoryId')?[args.categoryId]:nameMatch?[nameMatch.id]:[]);
  const targets=ids.map(id=>catalog.find(row=>row.id===id));
  if ((selectors.length && !targets.length) || targets.some(row=>!row)) return clarify('当前家庭没有这个积分分类。请说出分类名称，或查看全部分类统计。');
  let rows=report.rows;
  if (targets.length) rows=targets.map(target=>report.rows.find(row=>row.categoryId===target.id) ||
    {categoryId:target.id,name:target.name,points:0,count:0,previousPoints:0,previousCount:0});
  if (rankBy) {
    const metric=categoryRankValue[rankBy];
    rows.sort((left,right)=>metric(right)-metric(left));
  }
  const data={from,to,previousFrom,previousTo,...pageRows(rows,args.limit)};
  const selected=ids.length===1?{categoryId:ids[0]}:ids.length?{categoryIds:ids}:{};
  const query={type:'category_trends',...(args.days?{days:args.days}:{period:args.period || 'last7'}),...selected,...copy(args,['rankBy','rankGrowth']),limit:data.limit};
  const heading=window.label+' '+from+' 至 '+to+'\n'+window.previous+' '+previousFrom+' 至 '+previousTo;
  const lines=data.rows.map(row=>{
    const change=row.points-row.previousPoints;
    return row.name+' · '+row.points+' 分（'+row.count+' 笔），上期 '+row.previousPoints+' 分（'+row.previousCount+' 笔），'+
      (change===0?'分数持平':(change>0?'多 ':'少 ')+Math.abs(change)+' 分')+'。';
  });
  if (rankBy && rows.length) lines.unshift(categoryRankSummary(rows,rankBy));
  if (!lines.length) lines.push('这两段时间里，账本都没有加分记录。');
  return answer('分类加分对比',heading+'\n'+lines.join('\n')+moreText(data),query,data);
}
function fitResult(result,state,now,preserved=[]) {
  let output=result;
  for (let attempt=0;attempt<6 && Buffer.byteLength(JSON.stringify(output))>18000;attempt++) {
    let changed=false;
    function reduce(row) {
      if (row.kind==='steps') return {...row,steps:row.steps.map(reduce)};
      if (preserved.includes(row)) return row;
      if (row.kind!=='answer' || !row.query || !Array.isArray(row.data?.rows)) return row;
      const rowCount=Math.max(row.data.rows.length,row.data.preparation?.length || 0);
      if (rowCount<2) return row;
      const next=queryResult({...row.query,limit:Math.floor(rowCount/2)},state,now);
      if (next.kind!=='answer') return row;
      changed=true;
      return {...row,...next};
    }
    output=reduce(output);
    if (!changed) break;
  }
  return output;
}
function route(view) {
  if (!own(ROUTES, view)) return clarify('请从积分、礼品、提醒或家庭页面选择要使用的功能。');
  return {kind:'route',route:view,title:'打开' + ROUTES[view],reason:'请在' + ROUTES[view] + '界面查看和确认。'};
}
function valid(schema, value) {
  if (schema.type === 'object') {
    if (!plain(value)) return false;
    if ((schema.required || []).some(key => !own(value,key))) return false;
    return Object.keys(value).every(key => own(schema.properties,key) && valid(schema.properties[key],value[key]));
  }
  if (schema.type === 'array') {
    return Array.isArray(value) && value.length >= (schema.minItems || 0) &&
      (schema.maxItems === undefined || value.length <= schema.maxItems) &&
      (!schema.uniqueItems || new Set(value).size === value.length) && value.every(item => valid(schema.items,item));
  }
  if (schema.type === 'integer' && (!Number.isSafeInteger(value) || value < schema.minimum || value > schema.maximum)) return false;
  if (schema.type === 'boolean' && typeof value !== 'boolean') return false;
  if (schema.type === 'string' && (typeof value !== 'string' || value.length > schema.maxLength || value.length < (schema.minLength || 0) ||
      (schema.pattern && !new RegExp(schema.pattern).test(value)))) return false;
  return !schema.enum || schema.enum.includes(value);
}
function validateCall(name, args) {
  return IMPLEMENTED.includes(name) && valid(contracts.get(name),args) &&
    !(name==='draft_award' && own(args,'newCategoryName') && own(args,'categoryId'));
}
function toolDefinitions() { return JSON.parse(JSON.stringify(configured.tools)); }
function modelPointCategories(state) {
  return M.pointCategories(state).filter(row=>!row.archived).slice(0,12).map(row=>copy(row,row.note?['id','name','note']:['id','name']));
}
function joinSteps(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length>6) return clarify('一次最多整理六项，请把复杂任务分开说。');
  const cancelling=steps.some(row=>row.cancelDraft===true);
  if (cancelling && steps.some(row=>row.kind==='action' || row.kind==='form')) return clarify('取消草稿和新建候选请分两次办理。');
  const checked=steps.map((row,index)=>{
    if (!row.deferred) return row;
    if (!Array.isArray(row.after) || !row.after.length || !row.after.every(dependency=>Number.isSafeInteger(dependency) && dependency>=0 && dependency<index && steps[dependency].kind==='action')) return clarify('后续查询只能依赖前面的待确认操作。');
    return row;
  });
  if (checked.length === 1) return checked[0];
  return {kind:'steps',title:'逐项核对',summary:'查询按当前记录计算；候选需要逐项确认，尚未记账。',steps:checked,...(cancelling?{cancelDraft:true}:{})};
}
function resolveFollowup(result,state,now,options={}) {
  if (!plain(result) || result.kind!=='steps' || !Array.isArray(result.steps)) return result;
  const committed=new Set(Array.isArray(options.committedIndexes)?options.committedIndexes:[]);
  let changed=false;
  const steps=result.steps.map((row,index)=>{
    if (!plain(row) || row.kind!=='answer' || row.deferred!==true || !Array.isArray(row.after) || !row.after.length || row.after.length>6) return row;
    if (!row.after.every(dependency=>Number.isSafeInteger(dependency) && dependency>=0 && dependency<index && plain(result.steps[dependency]) && result.steps[dependency].kind==='action' && committed.has(dependency))) return row;
    const computed=queryResult(row.query,state,new Date(now));
    changed=true;
    if (computed.kind!=='answer') return {...computed,after:row.after.slice(),deferred:false,mode:'local',source:'local',label:'请重新核对查询'};
    return {...computed,after:row.after.slice(),deferred:false,resolvedAt:new Date(now).toISOString(),mode:'local',source:'local',label:'已按最新记录核对'};
  });
  // Existing answers are saved snapshots, including their displayed list size.
  // Only newly resolved queries may be resized to fit the result limit.
  return changed?fitResult({...result,steps},state,now,result.steps):result;
}
function ledgerRows(state, since, until, categoryId) {
  const rows = [], actionIndexes = new Map((state.appliedActions || []).map((id,index)=>[id,index]));
  function append(list, kind, sign, prefix, sourceOrder) {
    for (const [index,row] of (list || []).entries()) {
      if (categoryId!==undefined && (kind!=='award' || (row.categoryId || '')!==categoryId)) continue;
      const day = M.dateKey(row.at,ZONE);
      if ((since && day < since) || day > until) continue;
      const actionId=row.id.startsWith(prefix)?row.id.slice(prefix.length):'';
      rows.push({value:{id:row.id,kind,name:row.name,points:sign * row.points,at:row.at,day,...(kind==='award'?{itemId:row.itemId}:{})},
        timestamp:new Date(row.at).getTime(),actionIndex:actionIndexes.get(actionId) ?? -1,sourceOrder,index});
    }
  }
  append(state.points,'award',1,'points-',0); append(state.redemptions,'redemption',-1,'redeem-',1); append(state.petPurchases,'partner',-1,'purchase-',2);
  // Match home-points: actual instants first, then saved action order. Legacy
  // ties keep source priority and reverse append order without inventing dates.
  return rows.sort((a,b)=>b.timestamp-a.timestamp || b.actionIndex-a.actionIndex || a.sourceOrder-b.sourceOrder || b.index-a.index).map(row=>row.value);
}
function read(name, args, state, now, readOptions={}) {
  if (name === 'read_category_trends') return categoryTrends(args,state,now,readOptions);
  const today = M.dateKey(now,ZONE), totals = M.totals(state);
  if (name === 'read_balance') return answer('积分余额','现在可用 ' + totals.available + ' 分，累计获得 ' + totals.earned + ' 分，已消费 ' + totals.spent + ' 分。',{type:'balance'},totals);
  if (name === 'read_ledger' || name === 'read_week_summary') {
    if (args.exactBehavior && !args.behavior) return clarify('想精确查询哪个行为？请说出完整的行为名称。');
    let categoryName='';
    if (own(args,'categoryId')) {
      categoryName=args.categoryId===''?'未分类':entity(M.pointCategories(state),args.categoryId)?.name;
      if (!categoryName) return clarify('当前家庭没有这个积分分类。想查看哪个分类的加分明细？');
      if (args.behavior) return clarify('想按分类查看加分明细，还是按具体行为名称查流水？');
    }
    const allHistory=args.period==='all';
    if (allHistory && !categoryName && !(name==='read_ledger' && args.exactBehavior && args.behavior)) return clarify('想查看哪个分类历次的加分明细？请说一个家庭分类。');
    const days=name==='read_week_summary'?7:(args.days || 7);
    const range=allHistory?{period:'all',to:today}:dateRange(now,args.period,days), since=range.from;
    const all=ledgerRows(state,since,range.to,args.categoryId), matches=args.behavior && behaviorMatcher(args.behavior,state,args.exactBehavior), rows=matches?all.filter(row=>row.kind==='award' && matches(row)):all;
    const earned = rows.filter(row => row.points > 0).reduce((sum,row) => sum+row.points,0), spent = -rows.filter(row => row.points < 0).reduce((sum,row) => sum+row.points,0);
    const behaviorScope=copy(args,['behavior','exactBehavior']);
    const behaviorLabel=args.behavior?'，“'+args.behavior+'”'+(args.exactBehavior?'加分':'相关加分'):'';
    if (name === 'read_week_summary') {
      if (args.behavior) return answer((range.period==='week'?'本周':'最近七日')+'行为加分',since+' 至 '+today+behaviorLabel+'共 '+earned+' 分（'+rows.length+' 笔）。这里只统计该行为的真实加分记录。',{type:'week',period:range.period,...behaviorScope},{...range,behavior:args.behavior,earned,count:rows.length});
      const completed = state.tasks.filter(row => M.isActiveTask(row) && row.done && row.date >= since && row.date <= today).length;
      const label=range.period==='week'?'本周':'最近七日', data = {...range,earned,spent,net:earned-spent,completed,available:totals.available};
      return answer(label+'小结',label+' '+since + ' 至 ' + today + '：获得 ' + earned + ' 分，消费 ' + spent + ' 分，净变化 ' + (earned-spent) + ' 分；该范围安排中已完成 ' + completed + ' 条提醒。当前可用 ' + totals.available + ' 分。',{type:'week',period:range.period},data);
    }
    const query={type:'ledger',...(allHistory?{}:{days}),...(args.period?{period:args.period}:{}),...copy(args,['categoryId']),...behaviorScope};
    const dates=allHistory?'截至 '+range.to:since+' 至 '+range.to;
    const summary=categoryName?dates+'，“'+categoryName+'”分类共获得 '+earned+' 分（'+rows.length+' 笔加分）。':
      dates+behaviorLabel+'：共获得 '+earned+' 分，消费 '+spent+' 分（'+rows.length+' 笔记录）。';
    if (args.summaryOnly) return answer('积分合计',summary,{...query,summaryOnly:true},{...range,total:rows.length,earned,spent});
    const data={...range,...pageRows(rows,args.limit || 20),earned,spent};
    const details=data.rows.length?'\n'+data.rows.map(row => row.day+' '+row.name+' '+(row.points>0?'+':'')+row.points+' 分').join('\n')+moreText(data):'\n没有符合条件的积分流水。';
    return answer('积分流水',summary+details,{...query,limit:data.limit},data);
  }
  if (name === 'read_rules') {
    const data=pageRows(state.pointItems.filter(row=>args.includeDisabled || row.enabled).map(row=>copy(row,['id','name','points','enabled'])),args.limit);
    return answer('常用行为规则',data.rows.length ? data.rows.map(row => row.name+'：每次 '+row.points+' 分'+(row.enabled?'':'（已停用）')).join('\n')+moreText(data) : '还没有符合条件的常用行为规则。',{type:'rules',includeDisabled:!!args.includeDisabled,limit:data.limit},data);
  }
  if (name === 'read_rewards') {
    if (args.rewardId && !entity(state.rewards,args.rewardId)) return clarify('没有找到这个礼品，请从当前家庭礼品列表重新选择。');
    const pending = (state.requests || []).find(row => row.status === 'pending');
    const quantity=args.quantity ?? 1;
    if (state.rewards.some(row=>(!args.rewardId || row.id===args.rewardId) && !Number.isSafeInteger(row.points*quantity))) return clarify('兑换总分过大，请核对数量。');
    const rows = state.rewards.filter(row => !args.rewardId || row.id === args.rewardId).map(row => {
      const permission = M.availability(state,row.id,now,ZONE,quantity);
      return {...copy(row,['id','name','points','category','enabled']),allowed:permission.allowed,reason:permission.reason,...(quantity>1?{quantity,totalPoints:row.points*quantity}:{}),gap:Math.max(0,row.points*quantity-totals.available),pending:!!pending && pending.rewardId === row.id};
    }).filter(row => !args.onlyEligible || row.allowed);
    const data={available:totals.available,...pageRows(rows,args.limit)};
    return answer('礼品资格',data.rows.length ? data.rows.map(row => row.name+'：'+(quantity>1?quantity+' 件共 '+row.totalPoints:row.points)+' 分；'+(row.allowed?'积分和日期条件已满足，可以申请，仍需家长确认':row.reason)+(row.pending?'；已有待确认申请':'')).join('\n')+moreText(data) : '现在没有符合积分和日期条件的礼品。',{type:'rewards',...args,limit:data.limit},data);
  }
  if (name === 'read_requests') {
    const status = args.status || 'all', data=pageRows((state.requests || []).filter(row => status === 'all' || row.status === status).map(row => copy(row,['id','rewardId','name','points','status','createdAt','updatedAt'])).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)),args.limit);
    const labels = {pending:'等待家长确认',approved:'已批准',cancelled:'已取消'};
    return answer('兑换申请',data.rows.length ? data.rows.map(row => row.name+'：'+row.points+' 分，'+labels[row.status]).join('\n')+moreText(data) : '没有符合条件的兑换申请。',{type:'requests',status,limit:data.limit},data);
  }
  if (name === 'read_tasks') return Calendar.calendarRead(state.tasks,args,now);
  if (name === 'read_family_settings') {
    const reward=entity(state.rewards,state.settings.preferredReward), data={monthEndDays:state.settings.monthEndDays,preferredReward:state.settings.preferredReward,preferredRewardName:reward ? reward.name : ''};
    return answer('家庭积分设置','月末礼品在每月最后 '+data.monthEndDays+' 天可申请；'+(reward?'当前心愿礼品是“'+reward.name+'”。':'还没有设置心愿礼品。'),{type:'settings'},data);
  }
  if (name === 'read_guidance') {
    if (args.topic==='week') {
      const summary=read('read_week_summary',copy(args,['period']),state,now);
      return answer('已记录的情况',summary.answer,{type:'guidance',topic:'week',period:summary.query.period},summary.data);
    }
    const rows=state.pointItems.filter(row=>row.enabled && (!args.behavior || row.name===args.behavior));
    const data=pageRows(rows.map(row=>copy(row,['id','name','points'])),args.limit || 6), facts=data.rows.length?data.rows.map(row=>row.name+'：已有规则每次 '+row.points+' 分').join('\n'):'当前没有匹配的常用行为规则。';
    return answer('已有常用行为分值',facts+moreText(data),{type:'guidance',topic:'points',...(args.behavior?{behavior:args.behavior}:{}),limit:data.limit},{...data,truncated:data.hasMore});
  }
  return clarify('没有这个查询工具，请使用页面上的对应功能。');
}
function queryResult(query,state,now) {
  if (!plain(query) || typeof query.type !== 'string') return clarify('请选择要查询的积分、流水、规则、礼品或提醒。');
  const mapping = {balance:'read_balance',ledger:'read_ledger',week:'read_week_summary',seven_days:'read_week_summary',category_trends:'read_category_trends',clarification:'ask_clarification',rules:'read_rules',point_items:'read_rules',rewards:'read_rewards',requests:'read_requests',tasks:'read_tasks',settings:'read_family_settings',guidance:'read_guidance'};
  const args = {...query}; delete args.type;
  if (query.type === 'redeemable') return executeTool('read_rewards',{...args,onlyEligible:true},state,now);
  if (query.type === 'reward_gap') return executeTool('read_rewards',args,state,now);
  return mapping[query.type] ? executeTool(mapping[query.type],args,state,now) : clarify('暂时不能查询这项内容，请打开对应界面。');
}
const actionSchemas = {
  'points.add':['draft_award',null], 'points.categorizeBatch':['draft_batch_categorize',null], 'pointItem.save':['draft_rule','item'], 'reward.save':['draft_reward','reward'],
  'pointCategory.save':['draft_point_category','category'],
  'task.save':['draft_reminder','task'], 'redemption.request':['draft_redemption_request',null],
  'redemption.cancel':['draft_redemption_cancel',null], 'pointItem.delete':['draft_rule_delete',null],
  'settings.update':['draft_settings','settings']
};
function actionPayloadValid(type,payload) {
  if (type==='task.save' && own(payload.task ?? {},'base')) return false;
  const shape = actionSchemas[type];
  if (shape) return shape[1] ? valid({type:'object',properties:{[shape[1]]:contracts.get(shape[0])},required:[shape[1]]},payload) : validateCall(shape[0],payload);
  const idSchema = contracts.get('draft_redemption_request').properties.rewardId;
  const {rewardName,quantity,totalPoints:expectedPoints}=contracts.get('draft_direct_redemption').properties;
  if (type==='reward.redeem') {
    return own(payload,'rewardId')!==own(payload,'rewardName') &&
      valid({type:'object',properties:{rewardId:idSchema,rewardName,quantity,expectedPoints},required:['expectedPoints']},payload);
  }
  if (type==='redemption.approve') {
    return valid({type:'object',properties:{requestId:idSchema,expectedPoints},required:['requestId','expectedPoints']},payload);
  }
  if (['task.toggle','task.cancel','task.ack','task.snooze'].includes(type)) return valid({type:'object',properties:{taskId:idSchema,...(type==='task.snooze'?{minutes:{type:'integer',minimum:10,maximum:10}}:{})},required:['taskId',...(type==='task.snooze'?['minutes']:[])]},payload);
  return false;
}
function normalizeAction(action,state,now,options) {
  if (!plain(action) || Object.keys(action).some(key => !['type','payload'].includes(key)) || !plain(action.payload) || !actionPayloadValid(action.type,action.payload)) return clarify('候选操作的字段不符合要求，请重新描述或使用对应表单。');
  const type = action.type, p = JSON.parse(JSON.stringify(action.payload));
  if (type==='pointCategory.save') {
    const named=A.namedPointCategory(state,p.category.name,true);
    return A.pointCategoryCreationDraft(named,state,p.category.note);
  }
  const references = [];
  if (p.itemId) references.push([state.pointItems,p.itemId]);
  if (p.item && p.item.id) references.push([state.pointItems,p.item.id]);
  if (p.rewardId) references.push([state.rewards,p.rewardId]);
  if (p.reward && p.reward.id) references.push([state.rewards,p.reward.id]);
  if (p.taskId || p.task && p.task.id) references.push([state.tasks.filter(M.isActiveTask),p.taskId || p.task.id]);
  if (p.requestId) references.push([state.requests || [],p.requestId]);
  if (p.settings && p.settings.preferredReward) references.push([state.rewards,p.settings.preferredReward]);
  if (references.some(([list,id]) => { const row=entity(list,id); return !row || row.deleted; })) return clarify('目标已不存在，请从当前家庭重新选择。');
  if (type==='redemption.approve') {
    const request=entity(state.requests || [],p.requestId), reward=request && entity(state.rewards,request.rewardId);
    if (!reward || p.expectedPoints !== reward.points*(request.quantity || 1)) return clarify('礼品价格或申请已变化，请按最新记录重新确认。');
  }
  const pointFields=type==='points.add'?p:type==='pointItem.save'?p.item:null;
  const decision=pointFields ? A.fillPointCategory(state,pointFields,options,type==='points.add') : {};
  if (decision.question) return clarify(decision.question);
  const resolved=type==='points.add'
    ? A.resolveAwardCategory(state,pointFields,decision,p.itemId?entity(state.pointItems,p.itemId):null)
    : {category:pointFields && entity(M.pointCategories(state),pointFields.categoryId ?? (p.item && entity(state.pointItems,p.item.id)?.categoryId)),unresolved:false};
  const categoryLabel=pointFields && A.pointCategoryCaption(pointFields,decision,resolved.category,resolved.unresolved);
  if (type==='pointItem.save' && !p.item.id && (!p.item.name || !p.item.points)) {
    const fields = copy(p.item,['name','points','reason','enabled','categoryId']);
    const missing = ['name','points'].filter(key => !fields[key]);
    return {kind:'form',form:'pointItem',title:'新建常用行为',fields,missing,categoryName:categoryLabel,question:missing.includes('name')?'这个常用行为叫什么？':'这个常用行为以后每次加多少分？'};
  }
  const flat = {id:'assistant-check-'+now.getTime(),type,...p};
  while ((state.appliedActions || []).includes(flat.id)) flat.id+='-next';
  try {
    const preview=M.apply(state,flat,now,ZONE);
    if (type==='task.save' && p.task.id) p.task=copy(entity(preview.tasks,p.task.id),Object.keys(p.task));
  }
  catch (error) { return clarify(error.message); }
  const titles = {'points.add':'确认本次加分','points.categorizeBatch':'确认批量整理分类','pointItem.save':'确认常用行为规则','pointItem.delete':'确认删除常用行为','reward.save':'确认礼品设置','redemption.request':'确认兑换申请','redemption.approve':'确认批准兑换','redemption.cancel':'确认取消申请','reward.redeem':'确认直接兑换','task.save':'核对日程草稿','task.cancel':'核对取消日程','task.toggle':'确认提醒状态','task.ack':'确认知道了','task.snooze':'确认十分钟后提醒','settings.update':'确认设置'};
  let summary = '候选尚未保存，请检查后确认。';
  if (type==='points.add') { const item=p.itemId && entity(state.pointItems,p.itemId); summary=(p.name || item.name)+' · +'+(p.points || item.points)+' 分'+(p.reason?' · '+p.reason:''); }
  else if (type==='points.categorizeBatch') {
    const batch=M.previewBatchCategorize(state,p,ZONE);
    const shown=batch.byCategory.slice(0,6).map(row=>row.categoryName+' '+row.count+' 笔').join('、');
    const more=batch.byCategory.length>6?' 等 '+batch.byCategory.length+' 个分类':'';
    summary='共整理 '+batch.totalMatched+' 笔：'+shown+more+'；仅更新分类，不改变分数。';
  }
  else if (p.item) { const row={...(entity(state.pointItems,p.item.id)||{}),...p.item}; summary=row.name+' · 每次 '+row.points+' 分'+(row.enabled===false?' · 停用':''); }
  else if (p.reward) { const row={...(entity(state.rewards,p.reward.id)||{}),...p.reward}; summary=row.name+' · '+row.points+' 分'; }
  else if (p.task) { const row={...(entity(state.tasks,p.task.id)||{}),...p.task}; summary=row.date+' '+(row.time||'全天')+' · '+row.title; }
  else if (type==='reward.redeem') {
    const name=p.rewardId?entity(state.rewards,p.rewardId).name:'新增礼品「'+p.rewardName+'」';
    summary=name+' × '+(p.quantity || 1)+' · 共扣 '+p.expectedPoints+' 分';
  }
  else if (p.rewardId) summary=entity(state.rewards,p.rewardId).name+(p.quantity>1?' × '+p.quantity:'')+' · '+entity(state.rewards,p.rewardId).points*(p.quantity || 1)+' 分，尚未扣分';
  else if (type==='redemption.approve') {
    const request=entity(state.requests,p.requestId);
    summary=request.name+' × '+(request.quantity || 1)+'，申请时共 '+request.points+' 分，本次批准将扣 '+p.expectedPoints+' 分。尚未扣分。';
  }
  else if (p.requestId) summary=entity(state.requests,p.requestId).name+' · 需在确认界面办理';
  else if (p.taskId) { const row=entity(state.tasks,p.taskId); summary=row.date+' '+(row.time || '全天')+' · '+row.title; }
  else if (p.itemId) summary=entity(state.pointItems,p.itemId).name+' · 历史积分保留';
  if (pointFields) summary+=' · '+categoryLabel;
  return {kind:'action',action:{type,payload:p},title:titles[type],summary,...decision};
}
function directRedemption(args,state,now) {
  if (own(args,'rewardId')===own(args,'rewardName')) return clarify('请指定一个礼品的完整名称，或在礼品页选择一项。');
  const name=clean(args.rewardName), quantity=args.quantity ?? 1;
  const matches=args.rewardId?state.rewards.filter(row=>row.id===args.rewardId):state.rewards.filter(row=>row.name.trim()===name);
  if (matches.length>1) return clarify('有多个名为「'+name+'」的礼品，请从礼品页选择要兑换的一项。');
  const reward=matches[0];
  if (!reward && (args.rewardId || !name)) return clarify('没有找到对应的礼品，请说完整名称。');
  if (!reward && !args.totalPoints) return clarify('「'+name+'」还没有设置价格，兑换 '+quantity+' 件一共扣多少分？');
  const total=reward?reward.points*quantity:args.totalPoints;
  if (!Number.isSafeInteger(total)) return clarify('兑换的数量和合计分数过大，请核对。');
  if (reward && args.totalPoints!==undefined && total!==args.totalPoints) {
    return clarify('「'+reward.name+'」每件 '+reward.points+' 分，'+quantity+' 件合计 '+total+' 分。你说的是 '+args.totalPoints+' 分，请核对数量和分数。');
  }
  const payload={...(reward?{rewardId:reward.id}:{rewardName:name}),...(args.quantity!==undefined || !reward?{quantity}:{}),expectedPoints:total};
  return normalizeAction({type:'reward.redeem',payload},state,now);
}
function executeTool(name,args,state,now,options={}) {
  if (!validateCall(name,args)) return clarify('工具名称或字段不符合要求，请重新描述。');
  if (name==='read_notification_status') return {kind:'answer',title:'本机通知',answer:Calendar.deviceNotificationNote(options.context?.notificationStatus)};
  if (name==='respond_conversation') return conversationReply(args.message);
  if (name==='cancel_draft') return {kind:'answer',title:'草稿已取消',answer:'当前待确认草稿已取消，历史记录保留，账本没有变化。',cancelDraft:true};
  if (name.startsWith('read_')) {
    const readArgs={...args}; delete readArgs.after;
    let result;
    try { result=read(name,readArgs,state,now,{defer:Boolean(args.after)}); }
    catch (error) { return clarify(error.message); }
    if (!args.after || result.kind!=='answer') return result;
    return {kind:'answer',title:'确认后再核对',answer:'先确认前面的候选，完成后会按最新记录重新核对。',query:result.query,deferred:true,after:args.after.slice()};
  }
  if (name==='open_view') return route(args.route);
  if (name==='ask_clarification') {
    return args.question.trim()?clarify(args.question):clarify('请补充要处理的事项或明确目标。');
  }
  const editingId=name==='draft_reminder'?args.id:name==='draft_reminder_status'?args.taskId:undefined;
  if(editingId && Calendar.pendingChoice(options.messages)?.choiceIds.includes(editingId)) {
    return clarify('上次的日程还在核对中。请重新确认要对哪条日程做什么。');
  }
  if (name==='draft_calendar_change' || name==='draft_reminder') {
    if (name==='draft_calendar_change') return Calendar.calendarChange(args,state,now,options,normalizeAction);
    if (args.id) return Calendar.reminderEdit(args,state,options,normalizeAction,now);
    if (args.base!==undefined) return clarify('想修改哪一条已有的日程？请提供原事项。');
    return Calendar.proposal(args,state,options,normalizeAction,now);
  }
  const mappings={draft_award:['points.add',args],draft_point_category:['pointCategory.save',{category:args}],draft_batch_categorize:['points.categorizeBatch',args],draft_rule:['pointItem.save',{item:args}],draft_reward:['reward.save',{reward:args}],draft_settings:['settings.update',{settings:args}],draft_redemption_request:['redemption.request',args],draft_redemption_cancel:['redemption.cancel',args],draft_rule_delete:['pointItem.delete',args]};
  if (mappings[name]) { const [type,payload]=mappings[name]; return normalizeAction({type,payload},state,now,options); }
  if (name==='draft_direct_redemption') return directRedemption(args,state,now);
  if (name==='draft_redemption_approval') {
    const request=entity(state.requests || [],args.requestId), reward=request && entity(state.rewards,request.rewardId);
    if (!reward) return clarify('没有找到对应礼品或申请，请重新选择。');
    return normalizeAction({type:'redemption.approve',payload:{...args,expectedPoints:reward.points*(request.quantity || 1)}},state,now);
  }
  const row=entity(state.tasks,args.taskId);
  if (!M.isActiveTask(row)) return clarify('这条提醒已不存在，请重新选择。');
  if ((args.operation==='done' && row.done) || (args.operation==='undo' && !row.done)) return answer('提醒状态',row.title+(row.done?'已经完成。':'已经是未完成状态。'),{type:'tasks',date:row.date,includeDone:true},{rows:[copy(row,['id','title','date','time','done'])]});
  const type={done:'task.toggle',undo:'task.toggle',ack:'task.ack',snooze:'task.snooze'}[args.operation];
  return normalizeAction({type,payload:{taskId:args.taskId,...(type==='task.snooze'?{minutes:10}:{})}},state,now);
}
module.exports={ZONE,ROUTES,plain,copy,clarify,route,read,toolDefinitions,modelPointCategories,valid,validateCall,executeTool,normalizeAction,queryResult,joinSteps,resolveFollowup,fitResult,conversationReply};
