'use strict';

const M = require('./model.js');
const ZONE = 'Asia/Shanghai';
const clarify = question => ({kind:'clarify',question});
const addDays = (day, amount) => M.addDays(day,amount,ZONE);
function validDate(date) {
  if (typeof date!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  try { return M.dateKey(date,ZONE)===date; }
  catch { return false; }
}
const singleOnly = () => clarify('目前一次可以整理一条单日事项。请告诉我这一条的日期和内容。');
const summary = task => Object.fromEntries(['id','title','date','time','type','done'].map(key => [key,task[key]]));
const details = task => task.date+' '+(task.time || '当天清单')+' · '+task.title+(task.done?'（已完成）':'');
const rowsOf = result => result?.kind==='steps' ? result.steps : [result];

function calendarRead(tasks,args) {
  const {date,endDate:end=date,limit=12}=args;
  if (!validDate(date) || !validDate(end)) return clarify('请指定有效的日历查询日期。');
  if (end < date || Date.parse(end)-Date.parse(date)>30*86400000) return clarify('请选连续 1 至 31 天的日期范围。');
  const scheduled=[], dates=[], preparation=new Map();
  for (let day=date; ; day=addDays(day,1)) {
    dates.push(day);
    const listing=M.reminderDay(tasks,day,ZONE);
    scheduled.push(...listing.scheduled.filter(task=>args.includeDone || !task.done));
    for (const task of listing.preparation) preparation.set(task.id,task);
    if (day===end) break;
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

function priorTaskEntry(options) {
  if (options.draftStatus?.stale) return null;
  const entries=options.draftStatus?.actions;
  return entries?.length===1 && entries[0].type==='task.save'?entries[0]:null;
}
function priorTask(state,options) {
  const entry=priorTaskEntry(options);
  if (!entry) return null;
  if (entry.status==='committed') return state.tasks.find(t=>!t.deleted && t.id===entry.savedTaskId) || null;
  return rowsOf(options.draft)[entry.index]?.action?.payload?.task || null;
}
const editableFields=['id','type','title','date','time','note','remindDays'];
function taskFields(task) {
  return Object.fromEntries(editableFields.filter(key=>task[key]!==undefined).map(key=>[key,task[key]]));
}
function pendingTaskEdit(original,options) {
  const entry=priorTaskEntry(options);
  if (!original || entry?.status!=='pending') return {};
  const card=rowsOf(options.draft)[entry.index];
  const task=card?.action?.payload?.task;
  if (card?.action?.type!=='task.save' || task?.id!==original.id) return {};
  // Cards created before edit fields were recorded only identify changes relative to the saved task.
  const keys=card.calendarEditFields ?? editableFields.filter(key=>task[key]!==original[key]);
  return Object.fromEntries(keys.filter(key=>key!=='id' && Object.hasOwn(task,key)).map(key=>[key,task[key]]));
}
function reminderEdit(args,state,options,normalize,now) {
  const selected=options.context?.form==='task' && options.context.targetId===args.id;
  if (!selected && priorTask(state,options)?.id!==args.id) return clarify('请指定原事项的日期和名称，再准备修改。');
  if (!options.draftStatus?.stale) return proposal(args,state,options,normalize,now);

  const snapshots=rowsOf(options.draft).filter(row=>row?.action?.type==='task.save')
    .map(row=>row.action.payload.task).filter(task=>task.id===args.id);
  if (!snapshots.length) return proposal(args,state,options,normalize,now);

  const fields=Object.keys(args).filter(key=>key!=='id');
  const conflict=()=>clarify('这条日程已更新，请重新打开核对，或只说要改的一个字段或新日期和时间。');
  if (fields.length>1 && !fields.every(key=>key==='date' || key==='time')) return conflict();

  const current=state.tasks.find(task=>!task.deleted && task.id===args.id);
  if (!current) return clarify('目标已不存在，请从当前家庭重新选择。');
  const result=proposal({...taskFields(current),...args},state,options,normalize,now,args);
  if (result.kind!=='action') return result;
  const proposed=result.action.payload.task;
  for (const task of snapshots) {
    // A historical date is comparable even when task.save can no longer move an item to it.
    const {date,...comparable}=task;
    const previous=normalize({type:'task.save',payload:{task:comparable}},state,now);
    if (previous.kind!=='action') return conflict();
    const old={...previous.action.payload.task,date};
    if (editableFields.some(key=>current[key]!==proposed[key] && old[key]===proposed[key])) return conflict();
  }
  return result;
}
function choicesFor(rows,args) {
  const options=rows.slice(0,8).map((task,i)=>{
    const label=(i+1)+' · '+details(task);
    return {label,reply:'选择 '+label};
  });
  return {...clarify('找到 '+rows.length+' 条匹配事项。请选择要'+(args.operation==='cancel'?'取消':'改期')+'的一条。'+(rows.length>8?'其余事项请补充原日期或时间。':'')),
    choices:options,calendarChange:args,choiceIds:rows.slice(0,8).map(t=>t.id),calendarRows:rows.slice(0,8).map(summary)};
}
function deviceNotificationNote(status) {
  return {enabled:'此设备已开启通知，到时按设置提醒。',disabled:'此设备尚未开启通知，可前往「设置」手动开启。',unavailable:'当前无法使用本机系统通知。'}[status] || '可前往「设置」查看本机通知状态。';
}
function proposal(task,state,options,normalize,now,edit=task) {
  const original=task.id && state.tasks.find(t=>t.id===task.id);
  if (original) {
    edit={...pendingTaskEdit(original,options),...edit};
    task={...task,...edit};
  }
  if (!task.id) task={type:'task',time:'',...task};
  const duplicate = !task.id && state.tasks.find(t=>!t.deleted && t.title===task.title && t.date===task.date && t.time===(task.time||''));
  if (duplicate) return clarify(details(duplicate)+' 已在日历中。请核对已有事项。');
  const result=normalize({type:'task.save',payload:{task}},state,now);
  if (result.kind==='action') {
    result.calendarProposal=true;
    if (task.id) result.calendarEditFields=editableFields.filter(key=>key!=='id' && Object.hasOwn(edit,key));
    const actual={...original,...result.action.payload.task};
    const change=original && (original.date!==actual.date || original.time!==actual.time);
    const description=change ? actual.title+' · '+original.date+' '+(original.time || '当天清单')+' → '+actual.date+' '+(actual.time || '当天清单') : details(actual);
    result.summary=description+'。'+(actual.time
      ? deviceNotificationNote(options.context?.notificationStatus)
      : '未设具体时间，仅加入当天清单。')+'请核对后保存。';
  }
  return result;
}
function matchingTasks(tasks,args) {
  return tasks.filter(t=>!t.deleted && (!args.title || t.title.includes(args.title)) &&
    (!args.sourceDate || t.date===args.sourceDate) && (args.sourceTime===undefined || t.time===args.sourceTime));
}
function pendingChoice(messages) {
  const previous=messages?.findLast(message=>message.role==='assistant')?.result;
  return rowsOf(previous).findLast(row=>row?.kind==='clarify' && row.calendarChange && Array.isArray(row.choiceIds));
}
function calendarChoices(tasks,messages) {
  const choice=pendingChoice(messages);
  if (!choice) return;
  const current=matchingTasks(tasks,choice.calendarChange).slice(0,8).map(summary);
  const unchanged=choice.choiceIds.length===current.length && current.every((task,i)=>
    task.id===choice.choiceIds[i] && Object.keys(task).every(key=>task[key]===choice.calendarRows?.[i]?.[key]));
  return {change:choice.calendarChange,rows:unchanged?current:[],stale:!unchanged};
}
function changeError(args,expected) {
  if (args.operation==='cancel' && (args.date!==undefined || args.time!==undefined)) return '请确认是取消事项还是改期。';
  if (!expected) return;
  const hasTarget=expected.date!==undefined || expected.time!==undefined;
  if ((expected.operation && expected.operation!==args.operation) ||
      (hasTarget && (expected.date!==args.date || expected.time!==args.time))) {
    return '核对的操作或目标时间发生变化，请重新确认要怎样处理这条日程。';
  }
}
function calendarChange(args,state,now,options,normalize) {
  const choices=calendarChoices(state.tasks,options.messages);
  const error=changeError(args,choices?.change);
  if (error) return clarify(error);
  if ((args.sourceDate!==undefined && !validDate(args.sourceDate)) || (args.date!==undefined && !validDate(args.date))) {
    return clarify('请核对日历日期。');
  }
  const refer=args.reference==='last' && !args.title && !args.sourceDate && args.sourceTime===undefined;
  let matches=matchingTasks(state.tasks,args);
  const selected=refer && options.context?.form==='task' && matches.find(task=>task.id===options.context.targetId);
  if (args.reference==='last' && options.draftStatus?.stale && !selected) {
    return clarify('上次的日程草稿已过期，请重新核对当前日程的日期和名称。');
  }
  if (refer) {
    const prior=priorTask(state,options);
    matches=selected?[selected]:prior?[prior]:[];
  }
  else if (!args.title && !args.sourceDate && !args.sourceTime) return clarify('想改哪条日程？请说原来的日期或事项名称。');
  if (choices && (choices.stale || matches.some(task=>!choices.rows.some(row=>row.id===task.id)))) {
    return clarify('原日程选项已变化或不包含这条事项，请重新核对。');
  }
  if (!matches.length) return clarify('在当前家庭日历中找不到对应事项，请核对原日期和事项名称。');
  if (matches.length>1) return choicesFor(matches,args);
  const task=matches[0];
  if (args.operation==='cancel') return task.id?normalize({type:'task.delete',payload:{taskId:task.id}},state,now):clarify('这条日程仍是草稿，可以取消草稿。');
  if (!args.date && args.time===undefined) return clarify('请告诉我新的日期或时间。');
  const edit={...(args.date?{date:args.date}:{}),...(args.time!==undefined?{time:args.time}:{})};
  return proposal({...taskFields(task),...edit},state,options,normalize,now,edit);
}

module.exports={calendarRead,calendarChange,calendarChoices,pendingChoice,changeError,proposal,reminderEdit,priorTask,pendingTaskEdit,singleOnly,deviceNotificationNote,matchingTasks,summary,validDate};
