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

const editableFields=['type','title','date','time','note','remindDays'];
const activeTask=(state,id)=>state.tasks.find(task=>M.isActiveTask(task) && task.id===id);

function priorCalendar(state,options) {
  const entries=options.draftStatus?.actions;
  if (options.draftStatus?.stale || entries?.length!==1 || entries[0].type!=='task.save') return;
  const entry=entries[0];
  if (entry.status==='committed') {
    const saved=activeTask(state,entry.savedTaskId);
    if (saved) return {status:'committed',task:saved};
    return;
  }
  const card=rowsOf(options.draft)[entry.index];
  if (entry.status!=='pending' || card?.action?.type!=='task.save') return;
  const task=card.action.payload.task;
  if (!task.id) return {status:'pending',task,fields:card.calendarProposalFields};
  const saved=activeTask(state,task.id);
  if (!saved) return;
  // Older cards have no field list. Only values they actually included can be inherited.
  const keys=card.calendarEditFields ?? editableFields.filter(key=>task[key]!==saved[key]);
  const edit=Object.fromEntries(editableFields.filter(key=>keys.includes(key) && Object.hasOwn(task,key)).map(key=>[key,task[key]]));
  return {status:'pending',task:{...saved,...edit},saved,edit};
}
const priorTask=(state,options)=>priorCalendar(state,options)?.task;

function staleEditConflict(current,edit,proposed,snapshots,normalize,state,now) {
  const keys=Object.keys(edit);
  if (keys.length>1 && !keys.every(key=>key==='date' || key==='time')) return true;
  return snapshots.some(task=>{
    // Normalize historical text the same way as a save, even when its original date is past.
    const {date,...comparable}=task;
    const old=normalize({type:'task.save',payload:{task:comparable}},state,now);
    if (old.kind!=='action') return true;
    const values={...old.action.payload.task,date};
    return editableFields.some(key=>proposed[key]!==current[key] && proposed[key]===values[key]);
  });
}

function existingProposal(original,patch,base,state,options,normalize,now,move=false) {
  const prior=priorCalendar(state,options);
  const pending=prior?.status==='pending' && prior.saved?.id===original.id ? prior : null;
  if (!base && pending) return clarify('要接着上份草稿改，还是从已保存的日程重新改？');
  if (base==='pending' && !pending) return clarify('这条日程没有可接续的未提交草稿。要从已保存的日程重新改吗？');
  const edit=base==='pending'?{...pending.edit,...patch}:patch;
  const selected=options.context?.form==='task' && options.context.targetId===original.id;
  const start=base==='pending'?pending.task:original;
  const discardsEdit=base==='saved' && pending && Object.keys(pending.edit).some(key=>pending.edit[key]!==original[key]);
  if (move && !selected && !discardsEdit && Object.keys(patch).every(key=>patch[key]===start[key])) {
    return clarify('请提供要改到的新日期或时间。');
  }
  const stale=options.draftStatus?.stale ? rowsOf(options.draft)
    .filter(row=>row?.action?.type==='task.save' && row.action.payload.task.id===original.id)
    .map(row=>row.action.payload.task) : [];
  const task={id:original.id};
  if (move || stale.length) {
    for (const key of editableFields) if (original[key]!==undefined) task[key]=original[key];
  }
  Object.assign(task,edit);
  const result=proposal(task,state,options,normalize,now,{original,base:base??'saved',edit,patch});
  if (!stale.length || result.kind!=='action') return result;
  return staleEditConflict(original,patch,result.action.payload.task,stale,normalize,state,now)
    ?clarify('这条日程已更新，请重新打开核对，或只说要改的一个字段或新日期和时间。'):result;
}
function reminderEdit({id,base,...patch},state,options,normalize,now) {
  const selected=options.context?.form==='task' && options.context.targetId===id;
  if (!selected && priorTask(state,options)?.id!==id) return clarify('请指定原事项的日期和名称，再准备修改。');
  const original=activeTask(state,id);
  if (!original) return clarify('目标已不存在，请从当前家庭重新选择。');
  if (!Object.keys(patch).length) return clarify('想修改这条日程的哪一项？');
  return existingProposal(original,patch,base,state,options,normalize,now);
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
function editDescription(base,fields,actual,original) {
  const captions={date:actual.date===original.date?'沿用原日期':'调整日期',
    time:actual.time===original.time?'沿用原时间':actual.time?'调整时间':'清除具体时刻',title:'标题设为「'+actual.title+'」',
    note:actual.note?'备注设为「'+actual.note+'」':'清空备注',type:actual.type==='event'?'设为重要事件':'设为待办',
    remindDays:'提前 '+actual.remindDays+' 天提醒'};
  return (base==='pending'?'接着上份草稿修改':'以已保存的日程为准')+'，'+fields.map(key=>captions[key]).join('、')+'。';
}
function proposal(task,state,options,normalize,now,change,explicitFields) {
  const supplied = !task.id && !change ? (explicitFields || editableFields.filter(key=>Object.hasOwn(task,key))) : null;
  if (!task.id) task={type:'task',time:'',...task};
  const duplicate = !task.id && state.tasks.find(t=>M.isActiveTask(t) && t.title===task.title && t.date===task.date && t.time===(task.time||''));
  if (duplicate) return clarify(details(duplicate)+' 已在日历中。请核对已有事项。');
  const result=normalize({type:'task.save',payload:{task}},state,now);
  if (result.kind==='action') {
    result.calendarProposal=true;
    const original=change?.original, actual={...original,...result.action.payload.task};
    let editSummary='';
    if (change) {
      result.calendarEditBase=change.base;
      result.calendarEditFields=editableFields.filter(key=>Object.hasOwn(change.edit,key));
      result.calendarTurnFields=editableFields.filter(key=>Object.hasOwn(change.patch,key));
      editSummary=editDescription(change.base,result.calendarEditFields,actual,original);
    } else if (supplied) {
      result.calendarProposalFields=supplied;
    }
    const moved=original && (original.date!==actual.date || original.time!==actual.time);
    const description=moved ? actual.title+' · '+original.date+' '+(original.time || '当天清单')+' → '+actual.date+' '+(actual.time || '当天清单') : details(actual);
    result.summary=description+'。'+editSummary+(actual.time
      ? deviceNotificationNote(options.context?.notificationStatus)
      : '未设具体时间，仅加入当天清单。')+'请核对后保存。';
  }
  return result;
}
function matchingTasks(tasks,args) {
  return tasks.filter(t=>M.isActiveTask(t) && (!args.title || t.title.includes(args.title)) &&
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
  if ((expected.operation && expected.operation!==args.operation) || (expected.base && expected.base!==args.base) ||
      (hasTarget && (expected.date!==args.date || expected.time!==args.time))) {
    return '操作、目标时间或选用的日程版本发生变化，请重新核对。';
  }
}
function prepareChange(task,args,state,now,options,normalize,priorFields) {
  if (args.operation==='cancel') {
    if (!task.id || args.base==='pending') return clarify('想撤回未提交的草稿，还是删除已保存的日程？请核对后再操作。');
    return normalize({type:'task.delete',payload:{taskId:task.id}},state,now);
  }
  if (!args.date && args.time===undefined) return clarify('请告诉我新的日期或时间。');
  const patch={...(args.date?{date:args.date}:{}),...(args.time!==undefined?{time:args.time}:{})};
  if (!task.id) {
    if (args.base==='saved') return clarify('这条日程还没有保存，要接着上份草稿改吗？');
    const fields=editableFields.filter(key=>(priorFields?priorFields.includes(key):Object.hasOwn(task,key)) || Object.hasOwn(patch,key));
    return proposal({...task,...patch},state,options,normalize,now,null,fields);
  }
  return existingProposal(task,patch,args.base,state,options,normalize,now,true);
}
function calendarChange(args,state,now,options,normalize) {
  const choices=calendarChoices(state.tasks,options.messages);
  const error=changeError(args,choices?.change);
  if (error) return clarify(error);
  if ((args.sourceDate!==undefined && !validDate(args.sourceDate)) || (args.date!==undefined && !validDate(args.date))) {
    return clarify('请核对日历日期。');
  }
  let matches, priorFields;
  if (args.reference==='last') {
    const prior=priorCalendar(state,options);
    if (!prior) return clarify('上次的日程无法继续使用，请重新核对当前日程的日期和名称。');
    const task=prior.saved ?? prior.task;
    if (!matchingTasks([task],args).length) return clarify('指定的原事项与上次的日程不一致，请核对要修改哪一条。');
    matches=[task];
    priorFields=prior.fields;
    if (args.base===undefined && prior.status==='pending') args={...args,base:'pending'};
  } else {
    if (!args.title && !args.sourceDate && !args.sourceTime) return clarify('想改哪条日程？请说原来的日期或事项名称。');
    matches=matchingTasks(state.tasks,args);
  }
  if (choices && (choices.stale || matches.some(task=>!choices.rows.some(row=>row.id===task.id)))) {
    return clarify('原日程选项已变化或不包含这条事项，请重新核对。');
  }
  if (!matches.length) return clarify('在当前家庭日历中找不到对应事项，请核对原日期和事项名称。');
  if (matches.length>1) return choicesFor(matches,args);
  return prepareChange(matches[0],args,state,now,options,normalize,priorFields);
}

module.exports={calendarRead,calendarChange,prepareChange,calendarChoices,pendingChoice,changeError,proposal,reminderEdit,priorTask,priorCalendar,singleOnly,deviceNotificationNote,matchingTasks,summary,validDate};
