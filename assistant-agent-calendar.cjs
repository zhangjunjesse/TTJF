'use strict';

const M = require('./model.js');
const T = require('./assistant-tools.cjs');
const Calendar = require('./assistant-calendar.cjs');
const contracts = new Map(T.toolDefinitions().map(({function:tool}) => [tool.name, tool.parameters.properties]));
const {title,sourceDate,sourceTime,operation,date,time,base} = contracts.get('draft_calendar_change');
const {taskId} = contracts.get('draft_reminder_status');
const schema = (properties,required=[]) => ({type:'object',properties,required,additionalProperties:false});
const {summary,matchingTasks,validDate} = Calendar;
const clarify = question => ({result:T.clarify(question)});

const findSchema=schema({title,sourceDate,sourceTime,operation,date,time,base});
const draftSchema=schema({taskId,operation,date,time,base},['taskId','operation']);
function validateChange(contract,args,expected) {
  if (!T.valid(contract,args)) return '请核对日期和时间，时刻请使用 00:00 到 23:59。';
  if ([args.sourceDate,args.date].some(day=>day!==undefined && !validDate(day))) return '请核对日历日期。';
  return Calendar.changeError(args,expected);
}

function createCalendar({state,now,options={}}) {
  const context = {};
  const active = id => state.tasks.find(task => M.isActiveTask(task) && task.id===id);
  const selected = options.context?.form==='task' && active(options.context.targetId);
  const prior = Calendar.priorCalendar(state,options);
  if (prior) context.lastCalendarTask=summary(prior.task);
  if (prior?.status==='pending') context.pendingCalendarTask=summary(prior.task);
  if (prior?.saved) context.savedCalendarTask=summary(prior.saved);
  if (selected) context.selectedCalendarTask=summary(selected);
  const previous = options.messages?.findLast(message => message.role==='assistant')?.result;
  const rows = previous?.kind==='steps' ? previous.steps : [previous];
  const query = rows.findLast(row => row?.query?.type==='tasks' && !row.deferred);
  if (query) context.lastCalendarQuery=T.copy(query.query,['date','endDate']);
  const choices = Calendar.calendarChoices(state.tasks,options.messages);
  if (choices) context.calendarChoices=choices;
  let targets = choices?.rows ?? [selected,prior?.task].filter(task => task?.id && active(task.id));
  let checkedChange;

  function find(args) {
    targets=[];
    checkedChange=undefined;
    const error=validateChange(findSchema,args,args.operation ? choices?.change : undefined);
    if (error) return clarify(error);
    if (choices?.stale) return clarify('原日程选项已变化，请重新核对。');
    if ((!args.title && !args.sourceDate && !args.sourceTime) || (args.title && !args.title.trim())) {
      return clarify('请提供原事项的名称、日期或具体时间。');
    }
    const found=matchingTasks(state.tasks,args);
    if (!found.length) return clarify('在当前家庭日历中找不到对应事项，请核对原日期和事项名称。');
    const rows=found.slice(0,8).map(summary);
    if (found.length>1 && args.operation) {
      return {result:T.executeTool('draft_calendar_change',args,state,now,options)};
    }
    if (found.length===1) {
      targets=rows;
      checkedChange=T.copy(args,['operation','date','time','base']);
    }
    return {observation:{rows,total:found.length}};
  }

  function draft(args) {
    const error=validateChange(draftSchema,args,choices?.change) || Calendar.changeError(args,checkedChange);
    if (error) return clarify(error);
    const {taskId,...change}=args;
    const task=active(taskId);
    if (!task || !targets.some(row => row.id===taskId)) return clarify('请重新查找并选择一条当前家庭的日程。');
    if (choices && (choices.stale || !choices.rows.some(row=>row.id===taskId))) return clarify('请重新核对原日程选项。');
    return {result:Calendar.prepareChange(task,change,state,now,options,T.normalizeAction)};
  }

  return {context,awaitingSelection:()=>Boolean(checkedChange?.operation),tools:{
    find_calendar_tasks:{
      exclusive:true,
      description:'按原标题片段、原日期或原时刻查找事项。改期或取消时带上 operation 和已知的新日期、时间，重名会请家长选择。唯一命中后用返回的 id 准备草稿。',
      parameters:findSchema,execute:find
    },
    draft_calendar_item:{
      description:'用已定位的 taskId 准备单条改期或取消草稿。move 选择起始版本 base，仅填写改变的日期或时间。cancel 不填新日期和时间。',
      parameters:draftSchema,enabled:()=>targets.length>0,execute:draft
    }
  }};
}

module.exports={createCalendar};
