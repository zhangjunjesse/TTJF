'use strict';

const M = require('./model.js');
const A = require('./assistant.js');
const ZONE = 'Asia/Shanghai';
const clarify = question => ({kind:'clarify',question});
const addDays = (day, amount) => M.addDays(day,amount,ZONE);
const dayOf = (now) => M.dateKey(now,ZONE);
const summary = task => Object.fromEntries(['id','title','date','time','type','done'].map(key => [key,task[key]]));
const details = task => task.date+' '+(task.time || '当天清单')+' · '+task.title+(task.done?'（已完成）':'');
const lastReply = options => (Array.isArray(options.messages)?options.messages:[]).filter(message=>message?.role==='assistant').at(-1)?.result;
const rowsOf = result => result?.kind==='steps' ? result.steps : [result];

function calendarRead(tasks,args,now) {
  const date = args.date || dayOf(now), end = args.endDate || date, limit = args.limit || 12;
  dayOf(date); dayOf(end);
  if (end < date || end > addDays(date,30)) return clarify('请选连续 1 至 31 天的日期范围。');
  const scheduled=[], dates=[], preparation=new Map();
  for (let day=date; day<=end; day=addDays(day,1)) {
    dates.push(day);
    const listing=M.reminderDay(tasks,day,ZONE);
    scheduled.push(...listing.scheduled.filter(task=>args.includeDone || !task.done));
    for (const task of listing.preparation) preparation.set(task.id,task);
  }
  const prep=[...preparation.values()].sort((a,b)=>a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
  const rows=scheduled.slice(0,limit).map(summary), prepRows=prep.slice(0,limit).map(summary);
  const range=date===end?date:date+' 至 '+end;
  const lines=[range+' 的日程',...rows.map(details)];
  if (!rows.length) lines.push('没有已安排的事项。');
  if (scheduled.length>limit) lines.push('仅显示前 '+limit+' 条，共 '+scheduled.length+' 条。');
  if (prepRows.length) lines.push('提前准备（列出活动发生日期）',...prepRows.map(details));
  if (prep.length>limit) lines.push('提前准备仅显示前 '+limit+' 条，共 '+prep.length+' 条。');
  return {kind:'answer',title:'家庭日历',answer:lines.join('\n'),calendarDates:dates,
    query:{type:'tasks',date,...(args.endDate?{endDate:end}:{}),includeDone:!!args.includeDone,limit},
    data:{date,endDate:end,rows,total:scheduled.length,hasMore:scheduled.length>limit,limit,preparation:prepRows,preparationTotal:prep.length}};
}

function priorTask(state,options) {
  const entries=options.draftStatus?.actions;
  if (!entries || entries.length!==1 || entries[0].type!=='task.save') return null;
  const entry=entries[0];
  if (entry.status==='committed') return state.tasks.find(t=>!t.deleted && t.id===entry.savedTaskId) || null;
  return rowsOf(options.draft)[entry.index]?.action?.payload?.task || null;
}
function choicesFor(rows,args) {
  const options=rows.slice(0,8).map((task,i)=>{
    const label=(i+1)+' · '+details(task);
    return {label,reply:'选择 '+label};
  });
  return {...clarify('找到 '+rows.length+' 条匹配事项。请选择要'+(args.operation==='cancel'?'取消':'改期')+'的一条。'+(rows.length>8?'其余事项请补充原日期或时间。':'')),
    choices:options,calendarChange:args,choiceIds:rows.slice(0,8).map(t=>t.id)};
}
function selectedChoice(options) {
  for (const row of rowsOf(lastReply(options))) {
    const index=row?.choices?.findIndex(choice=>choice.reply===options.text);
    if (index>=0 && row.choiceIds?.[index]) return {id:row.choiceIds[index],args:row.calendarChange};
  }
  return null;
}
function deviceNotificationNote(status) {
  return {enabled:'此设备已开启通知，到时按设置提醒。',disabled:'此设备尚未开启通知，可前往「设置」手动开启。',unavailable:'当前无法使用本机系统通知。'}[status] || '可前往「设置」查看本机通知状态。';
}
function proposal(task,state,options,normalize,now) {
  if (!task.id) task={type:'task',time:'',...task};
  const duplicate = !task.id && state.tasks.find(t=>!t.deleted && t.title===task.title && t.date===task.date && t.time===(task.time||''));
  if (duplicate) return clarify(details(duplicate)+' 已在日历中。请核对已有事项。');
  const result=normalize({type:'task.save',payload:{task}},state,now);
  if (result.kind==='action') {
    result.calendarProposal=true;
    const original=state.tasks.find(t=>t.id===task.id);
    const actual={...original,...task};
    const change=original && (original.date!==actual.date || original.time!==actual.time);
    const description=change ? actual.title+' · '+original.date+' '+(original.time || '当天清单')+' → '+actual.date+' '+(actual.time || '当天清单') : details(actual);
    result.summary=description+'。'+(actual.time
      ? deviceNotificationNote(options.context?.notificationStatus)
      : '未设具体时间，仅加入当天清单。')+'请核对后保存。';
  }
  return result;
}
function calendarChange(args,state,now,options,normalize) {
  const chosen=selectedChoice(options);
  if (chosen) args=chosen.args;
  const [original,target]=(options.text || '').split(moveVerb);
  if (!chosen) {
    const source=args.title?original.replace(args.title,''):original;
    const issue=inheritedIssue(original,args.sourceDate,options) || writeIssue(original,args.sourceDate,args.sourceTime,now,options,source);
    if (issue) return issue;
    if (target && args.operation==='move') {
      const targetIssue=scheduleIssue(withoutDate(target)) || writeIssue(target,args.date,args.time,now,options,target);
      if (targetIssue) return targetIssue;
    }
  }
  const period=chosen?null:periodIn(withoutDate(original));
  const prior=priorTask(state,options);
  const shortCorrection=/^(?:改到|改成|改为|调整到|推迟到)/.test(options.text || '');
  const refer=!chosen && !args.sourceDate && args.sourceTime===undefined &&
    (shortCorrection || args.reference==='last' && !args.title);
  let matches=state.tasks.filter(task=>!task.deleted);
  if (refer) {
    const selected=options.context?.form==='task' && matches.find(task=>task.id===options.context.targetId);
    matches=selected?[selected]:prior?[prior]:[];
  }
  else if (chosen) matches=matches.filter(t=>t.id===chosen.id);
  else if (!args.title && !args.sourceDate && !args.sourceTime) return clarify('想改哪条日程？请说原来的日期或事项名称。');
  if (!refer) matches=matches.filter(t=>(!args.title || t.title.includes(args.title)) &&
    (!args.sourceDate || t.date===args.sourceDate) && (args.sourceTime===undefined || t.time===args.sourceTime));
  if (period) matches=matches.filter(task=>task.time && task.time>=period[0] && task.time<period[1]);
  if (!matches.length) return clarify('在当前家庭日历中找不到对应事项，请核对原日期和事项名称。');
  if (matches.length>1) return choicesFor(matches,args);
  const task=matches[0];
  if (args.operation==='cancel') return task.id?normalize({type:'task.delete',payload:{taskId:task.id}},state,now):clarify('这条日程仍是草稿，可以取消草稿。');
  if (!args.date && args.time===undefined) return clarify('请告诉我新的日期或时间。');
  const updated={...Object.fromEntries(['id','type','title','date','time','note','remindDays'].filter(k=>task[k]!==undefined).map(k=>[k,task[k]])),
    ...(args.date?{date:args.date}:{}),...(args.time!==undefined?{time:args.time}:{})};
  return proposal(updated,state,options,normalize,now);
}

// Only a stored application receipt can report a calendar write as completed.
function unverifiedProse(result,text,options,state,now) {
  const rows=rowsOf(result);
  const hasFreeText=rows.some(row=>row?.scope==='conversation');
  if (hasFreeText && !rows.some(row=>row?.calendarDates) &&
      instructions(text,now,options).some(part=>part.query)) return true;
  const calendar=options.context?.view==='reminders' || options.context?.form==='task' ||
    /日程|日历|改期|家长会|提醒(?:我|我们|孩子)|有什么安排|有什么事/.test(text) ||
    priorTask(state,options) && /改到|改为|移到|取消/.test(text);
  if (!calendar) return false;
  if (hasFreeText) {
    const intended=localIntent(text,state,now,options);
    if (Array.isArray(intended)) return true;
  }
  const reportsWrite=/(?:已(?:经)?|刚刚|成功|替你|帮(?:你|您)).{0,16}(?:添加|新增|记下|记好|记入|保存|建好|创建|安排好|安排到|改期|改到|改为|调到|调整到|调整为|改好|移到|移至|取消|删除|设好|设置好|开启通知)|(?:添加|保存|改期|取消|删除|设置)(?:完毕|好了|成功)|(?:scheduled|saved|rescheduled|cancelled|canceled|deleted|added)(?:\s+(?:it|your|the|to|on|for|at)|[.!])/i;
  return rows.some(row=>(row?.scope==='conversation' || row?.kind==='clarify') && reportsWrite.test(row.answer || row.question || ''));
}

function selectedDate(options) {
  if (options.context?.selectedDate) return options.context.selectedDate;
  const dates=rowsOf(lastReply(options)).flatMap(r=>r?.calendarDates || []);
  return dates.length===1?dates[0]:'';
}
const dateToken=/\d{4}\s*[-年]\s*\d{1,2}\s*[-月]\s*\d{1,2}(?:\s*[日号])?|下+个?月\s*\d{1,2}[日号]|(?:(?:大?[前后]|[去今明])年\s*(?:的\s*)?)?\d{1,2}月\d{1,2}[日号]?|大前天|前天|昨天|今天|明天|大后天|后天|明早|明晚|今早|今晚|那天|当天|这天|(?:(?:下下|上上|下|上|本|这)(?:一|个)?)?(?:周|星期)[一二三四五六日天]/;
const moveVerb=/改到|改成|改为|调整到|推迟到|移到/;
const periods={
  凌晨:['00:00','06:00'],早上:['05:00','12:00'],上午:['00:00','12:00'],中午:['11:00','14:00'],
  下午:['12:00','18:00'],傍晚:['17:00','20:00'],晚上:['18:00','24:00']
};
const periodPattern=new RegExp(Object.keys(periods).join('|'),'g');
function periodIn(text) {
  return periods[text.match(periodPattern)?.[0]];
}
function weekOffset(word) {
  const prefix=/^(上上|下下|上|下)/.exec(word);
  return prefix ? {上上:-14,上:-7,下:7,下下:14}[prefix[1]] : 0;
}
function withoutDate(text) {
  return text.replace(dateToken,word=>word.endsWith('晚')?'晚上':word.endsWith('早')?'早上':' ');
}
function dateIn(text,now,options) {
  const today=dayOf(now), date=dateToken.exec(text)?.[0].replace(/\s/g,'');
  if (!date) return '';
  if (/那天|当天|这天/.test(date)) return selectedDate(options);
  const year=/^([^\d]+年)\s*(?:的\s*)?(\d.+)$/.exec(date);
  if (year) {
    const offset={大前年:-3,前年:-2,去年:-1,今年:0,明年:1,后年:2,大后年:3}[year[1]];
    const value=Number(today.slice(0,4))+offset;
    return dayOf(A.day(value+'年'+year[2],now));
  }
  if (date.startsWith('下') && date.includes('月')) {
    const months=date.match(/^下+/)[0].length;
    if (months>2) throw new RangeError('请明确月份');
    const first=new Date(today.slice(0,8)+'01T00:00:00Z');
    first.setUTCMonth(first.getUTCMonth()+months);
    return dayOf(first.toISOString().slice(0,8)+date.match(/\d+/)[0].padStart(2,'0'));
  }
  if (/周|星期/.test(date)) {
    const offset=('一二三四五六日'.indexOf(date.at(-1).replace('天','日'))), monday=addDays(today,-((M.calendarParts(now,ZONE).weekday+6)%7));
    const day=addDays(monday,weekOffset(date)+offset);
    return day<today && /^(周|星期)/.test(date)?addDays(day,7):day;
  }
  const offset=['大前天','前天','昨天','今天','明天','后天','大后天'].indexOf(date);
  return offset<0?A.day(date,new Date(today+'T12:00:00')):addDays(today,offset-3);
}
// A date mentioned by the parent must survive tool selection, even for a unique title.
function writeIssue(text,supplied,suppliedTime,now,options,schedule) {
  if (dateToken.test(withoutDate(text))) return singleOnly();
  const [beforeTitle,title]=text.replace(leadTime,'').split(/提醒(?:我们|我|孩子)|帮我记一下|记一下|加一个|加个/,2);
  if (hasUnresolvedRange(beforeTitle)) return askDay();
  const phrase=schedule ?? (title!==undefined?beforeTitle:'');
  if (dateToken.test(phrase)) {
    const when=phrase.replace(/^(?:你好|您好|请|帮我|把|将|取消|删除|再|[，,\s])+/,'')
      .replace(/(?:的|帮我|取消|删除|那条|那个|[，,。！!？?\s])+$/,'');
    if (!completeDay(when)) return askDay();
  }
  if (/(?:大?[前后]|[去今明])年\s*下+个?月/.test(text)) return clarify('请明确要安排的年份和月份。');
  const time=A.clock(withoutDate(text));
  if (time?.startsWith('00:') && suppliedTime!==time) return clarify('请核对具体日期和零点的时间。');
  if (/晚上|明晚|今晚|半夜|午夜/.test(text) && time===null) {
    return clarify('请明确是哪一天的几点，跨过午夜请用次日零点表示。');
  }
  if (time===null) return clarify('请核对日程的日期和时间。');
  return dateIssue(text,supplied,now,options);
}
function dateIssue(text,supplied,now,options) {
  if (!dateToken.test(text)) return;
  let expected;
  try { expected=dateIn(text,now,options); }
  catch { return clarify('请核对日历日期。'); }
  if (!expected || expected!==supplied) return clarify('请明确是哪一天，例如“12月5号”。');
}
function weekIn(text,now) {
  const match=/^(上上|下下|上|下|本|这)(?:一|个)?(?:周|星期)$/.exec(text);
  if (!match) return null;
  const parts=M.calendarParts(now,ZONE), date=addDays(parts.date,-((parts.weekday+6)%7)+weekOffset(match[1]));
  return {date,endDate:addDays(date,6)};
}
const reminderVerb=/提醒(?:我们|我|孩子)/;
function newReminder(text) {
  const index=text.search(reminderVerb);
  if (index<0) return false;
  const prefix=text.slice(0,index);
  return !moveVerb.test(prefix) && !/取消|删除/.test(prefix);
}
function unsupported(text) {
  if (text.split(reminderVerb,3).length>2) return true;
  if (text.split(moveVerb,3).length>2) return true;
  return /批量|自动排课|重复课表|每(?:天|日|周|星期|个月|月)|隔(?:天|周)|循环(?:提醒|安排)|重复(?:提醒|日程|安排)|(?:全部|所有|都)(?:.*?)(?:改到|移到|取消|删除)/.test(text);
}
const singleOnly = () => clarify('目前一次可以整理一条单日事项。请告诉我这一条的日期和内容。');
function scheduleIssue(schedule) {
  const times=schedule.match(/\d{1,2}[:：]\d{2}|[零〇一二两三四五六七八九十\d]+[点时]/g) || [];
  if (dateToken.test(schedule) || times.length>1 || (schedule.match(periodPattern) || []).length>1) return singleOnly();
  if (/^(?:请|帮我|把|将|\s)*(?:大?[前后]|[去今明])年|周末|月底|月初|月末|(?:上|下|这|本)个?月|过几天|[几\d一二两三四五六七八九十]+天[前后]|[零〇一二两三四五六七八九十\d]+[日号]/.test(schedule)) {
    return clarify('请告诉我具体是哪一天，例如“12月5号”。');
  }
}
const sequenceBreak=/(?:然后|另外|顺便|同时|并且|[；;]|[，,]\s*再)/;
const queryPrefix=/^(?:(?:请|帮我|给我|先|麻烦|我想)\s*)*(?:查看|查询|查一查|看一看|看看|查查|查|看|列出|调出)(?:一下)?\s*/;
const queryTopic=/日程|日历|安排|待办|提醒|课程|课表|(?<=有什么|有哪些|有啥)事(?:情)?/;
const questionBeforeTopic=/(?:都)?(?:有(?:哪些|什么|啥|几条|哪几条|多少条|没有)|是什么)$/;
const actionVerb=/取消|删除|帮我记|记一下|加个|加一个|新增|添加|帮我安排|安排(?:一|个)|提醒(?:我|孩子)/;
const dateWords=new RegExp(dateToken.source,'g');
const leadTime=/提前\s*([\d零〇一二两三四五六七八九十]+)\s*天(?:准备|提醒)?/;
const dateJoin=/^(?:到|至|~|～|—|和|跟|及|、|还有|以及)/;
const referenceDay=/那天|这天|当天/;
const askDay=()=>clarify('请明确要处理哪一天的事项。');

function queryPhrase(text) {
  const body=text.replace(/[。？！!?，,\s]+$/,'');
  const subject=body.replace(queryPrefix,'');
  if (actionVerb.test(subject) || moveVerb.test(subject) || leadTime.test(subject)) return;
  const topic=queryTopic.exec(subject);
  if (!topic) return;
  const before=subject.slice(0,topic.index).trim();
  const after=subject.slice(topic.index+topic[0].length);
  const asked=subject!==body || questionBeforeTopic.test(before);
  if (topic[0]==='提醒' && !asked && !before.endsWith('的')) return;
  if (!asked && !dateToken.test(before) && !before.endsWith('的')) return;
  if (!dateToken.test(before) && /[、，,]/.test(before)) return;
  if (dateToken.test(after) || hasUnresolvedRange(after)) return null;
  return before.replace(questionBeforeTopic,'').replace(/的$/,'').trim();
}

// A matched day is only part of a range in phrases like “明后天” or “明天开始两天”.
function hasUnresolvedRange(text) {
  const first=dateToken.exec(text);
  if (first && !dateToken.test(withoutDate(text))) {
    const suffix=text.slice(first.index+first[0].length).trimStart();
    const join=dateJoin.exec(suffix);
    if (join && /^\s*[\d一二两三四五六七八九十日天]/.test(suffix.slice(join[0].length))) return true;
  }
  const rest=text.replace(dateWords,' ');
  return /[今明昨](?:明天|后天|今天)/.test(text) ||
    /周末|月底|月初|月末|[几多\d一二两三四五六七八九十]+(?:个?月|天|日|号|周|星期)|(?:这|本|下|上)个?月/.test(rest);
}

function completeDay(text) {
  const day=dateToken.exec(text);
  if (!day || day.index!==0) return false;
  const rest=text.slice(day[0].length);
  return !dateToken.test(rest) && !A.stripTime(rest).replace(/^全天$/,'');
}

// Only a contiguous range can be represented by read_tasks. Never discard a second day.
function queryRange(text,now,options) {
  if (text===null) return null;
  if (!text) return undefined;
  const tokens=[...text.matchAll(dateWords)];
  const week=weekIn(text,now);
  if (week) return week;
  if (!tokens.length) return null;
  if (tokens.length>2 || tokens[0].index!==0 || !completeDay(text.slice(tokens.at(-1).index))) return null;
  const date=dateIn(tokens[0][0],now,options);
  if (!date) return null;
  if (tokens.length===1) return {date};
  const endDate=dateIn(tokens[1][0],now,options);
  if (!endDate || endDate<=date) return null;
  const join=text.slice(tokens[0].index+tokens[0][0].length,tokens[1].index).trim();
  if (/^(到|至|~|～|—)$/.test(join) || (endDate===addDays(date,1) && /^(和|跟|及|、|还有|以及)$/.test(join))) {
    return {date,endDate};
  }
  return null;
}

// Derive scope from the parent's words before either interpreter chooses tools.
// undefined means no preceding date constraint. null means no unique day to inherit.
function instructions(text,now,options) {
  let queriedDate;
  return text.split(sequenceBreak).map(part=>part.trim()).filter(Boolean).map(part=>{
    const phrase=queryPhrase(part);
    const scoped={...options,text:part,queriedDate,query:phrase!==undefined,newReminder:newReminder(part)};
    if (queriedDate) scoped.context={...options.context,selectedDate:queriedDate};
    if (scoped.query) {
      try { scoped.range=queryRange(phrase,now,scoped); }
      catch { scoped.range=null; }
      const day=scoped.range && !scoped.range.endDate?scoped.range.date:null;
      queriedDate=queriedDate===undefined || queriedDate===day?day:null;
    } else {
      queriedDate=null;
    }
    return scoped;
  });
}
function unrelatedWrite(name,parts,state,now) {
  if (!name.startsWith('draft_') && name!=='cancel_draft') return false;
  if (['draft_calendar_change','draft_reminder','draft_reminder_status'].includes(name)) return false;
  return parts.length>0 && parts.every(part=>part.query || part.newReminder ||
    ((moveVerb.test(part.text) || /取消|删除/.test(part.text)) && localIntent(part.text,state,now,part)));
}
function toolContext(name,parts) {
  if (name==='draft_reminder_status') return parts.find(part=>!part.query);
  if (parts.length===1) return parts[0].query && name!=='read_tasks'?null:parts[0];
  const candidates=parts.filter(part=>name==='read_tasks'?part.query:
    !part.query && (moveVerb.test(part.text) || /取消|删除|提醒|记一下|帮我记|加个|加一个|家长会|安排/.test(part.text)));
  return candidates.length===1?candidates[0]:null;
}
function inheritedIssue(original,supplied,options) {
  if (options.queriedDate===undefined || (dateToken.test(original) && !referenceDay.test(original))) return;
  if (!options.queriedDate || supplied!==options.queriedDate) return askDay();
}
function readIssue(args,now,options) {
  if (!options.query) return dateIssue(options.text,args.date,now,options);
  const range=options.range;
  if (range===null || range && (args.date!==range.date || (args.endDate || args.date)!==(range.endDate || range.date))) return askDay();
}
function localIntent(text,state,now,options) {
  const choice=selectedChoice(options);
  if (choice) return ['draft_calendar_change',choice.args];
  const creating=options.newReminder ?? newReminder(text);
  if (/兑换|礼品|积分|申请|规则|草稿|候选/.test(text) && !creating) return null;
  const calendar=/提醒|日程|安排|有什么事|待办|改期|家长会|上课|课程|课表|自动排课/.test(text) ||
    (options.context?.view==='reminders' || priorTask(state,options) || state.tasks.some(task=>!task.deleted && text.includes(task.title))) && /改到|改为|调整到|移到|推迟到|取消|删除/.test(text);
  if (unsupported(text) && calendar) return singleOnly();
  if (options.query) {
    const range=options.range;
    if (range===null) return askDay();
    return ['read_tasks',{...(range || {date:selectedDate(options)||dayOf(now)}),includeDone:true}];
  }
  const reminder=text.search(reminderVerb);
  const operationText=reminder<0?text:text.slice(0,reminder);
  const move=moveVerb.exec(operationText), cancel=/取消|删除/.exec(operationText);
  if (move || cancel && (calendar || options.context?.view==='reminders' || state.tasks.some(t=>!t.deleted && text.includes(t.title)))) {
    const original=move?text.slice(0,move.index):text.replace(cancel[0],'');
    const target=move?text.slice(move.index+move[0].length):'';
    const prior=priorTask(state,options);
    if (move && !calendar && !prior && !state.tasks.some(t=>!t.deleted && text.includes(t.title))) return null;
    if (move && cancel) return singleOnly();
    const source=withoutDate(original), destination=withoutDate(target);
    const issue=scheduleIssue(source) || scheduleIssue(destination);
    if (issue) return issue;
    const title=A.stripTime(source).replace(/^(?:请|帮我|把|将|的|那条|那个|\s)+|[。！!？?]$/g,'').trim();
    const date=dateIn(target,now,options), sourceTime=A.clock(source);
    const sourceDate=dateIn(original,now,options) || (title && options.queriedDate);
    let time=A.clock(destination);
    if (move && (A.stripTime(destination).replace(/全天|[，,。！!？?\s]/g,'') || (periodIn(destination) && !time))) {
      return clarify('请明确改到哪一天、几点或全天。');
    }
    if (time===null || sourceTime===null) return clarify('请核对日程的日期和时间。');
    if (time && prior && !original && !/午|晚|凌晨|早|[:：]/.test(target) && prior.time>='12:00' && time>='01:00' && time<'12:00') time=String(+time.slice(0,2)+12)+time.slice(2);
    return ['draft_calendar_change',{operation:move?'move':'cancel',...(title?{title}:{}),...(sourceDate?{sourceDate}:{}),...(sourceTime?{sourceTime}:{}),
      ...(!title && !sourceDate && !sourceTime?{reference:'last'}:{}),...(date?{date}:{}),...(time?{time}:{}),...(/全天/.test(target)?{time:''}:{})}];
  }
  // Keep award notation and arithmetic in reminder titles on the existing parser.
  if (!creating) {
    if (/[+＋]/.test(text) && /提醒/.test(text)) return null;
    if (!/(?:提醒|帮我记|记一下|加个|加一个|开家长会)/.test(text) || /完成|知道了|稍后|恢复|积分|加.{0,4}分|设置通知|系统通知/.test(text)) return null;
  }
  const ahead=leadTime.exec(text);
  const schedule=withoutDate(ahead?text.replace(ahead[0],''):text);
  const issue=scheduleIssue(schedule);
  if (issue) return issue;
  if (/提醒.*提醒/.test(schedule)) return singleOnly();
  const date=dateIn(text,now,options) || (!/那天|当天|这天|下个?月|月底|过几天/.test(text) && selectedDate(options)), time=A.clock(schedule);
  if (!date || time===null) return clarify('请告诉我这条事项的具体日期'+(time===null?'和时间':'')+'。');
  const remindDays=ahead?A.num(ahead[1]):0;
  if (ahead && !Number.isInteger(remindDays)) return clarify('请告诉我提前准备的天数。');
  const event=!!ahead || /重要事件/.test(text);
  const description=schedule.replace(/(?:设为|设置为|记(?:成|为))?重要事件/g,'');
  const title=A.stripTime(description).replace(/那天|这天|当天/g,'').replace(/^(?:请|帮我|再|记一下|记下|记个|提醒我们|提醒我|提醒孩子|提醒|加一个|加个|(?:添加|新增|新建|安排)(?:一个|一条)?|[，,\s])+/,'').replace(/[，,。！？!?\s]+$/,'').trim();
  return ['draft_reminder',{date,time,type:event?'event':'task',title,...(event?{remindDays}:{})}];
}
module.exports={instructions,unrelatedWrite,toolContext,writeIssue,readIssue,inheritedIssue,calendarRead,calendarChange,proposal,priorTask,localIntent,selectedChoice,selectedDate,unsupported,singleOnly,unverifiedProse,deviceNotificationNote};
