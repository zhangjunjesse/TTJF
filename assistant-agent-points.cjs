'use strict';

const M = require('./model.js');
const T = require('./assistant-tools.cjs');

const pageSize = 12;
const offset = {type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER};
const ruleFields = ['id','name','points','enabled','categoryId'];
const definitions = T.toolDefinitions();
const ledger = definitions.find(tool=>tool.function.name==='read_ledger').function.parameters;
const rule = definitions.find(tool=>tool.function.name==='draft_rule').function.parameters;
const ruleQuestions={
  name:'这个常用行为叫什么？',
  points:'这个常用行为每次加多少分？',
  categoryId:'这个常用行为要放在哪个分类？',
  reason:'这个常用行为的预设原因怎么写？',
  enabled:'这个常用行为要启用还是停用？',
  target:'你想修改哪一条常用行为？'
};
const ruleFieldQuestion={
  exclusive:true,
  description:'需要澄清时，选择要向家长核对的字段。目标不明确时选 target。',
  parameters:{type:'object',properties:{field:{type:'string',enum:Object.keys(ruleQuestions)}},
    required:['field'],additionalProperties:false},
  execute:({field})=>({result:T.clarify(ruleQuestions[field])})
};

function shortText(value,max=40) {
  const text=typeof value==='string'?value.trim():'';
  if (!text) return '';
  const chars=Array.from(text);
  return chars.length<=max?text:chars.slice(0,max-1).join('')+'…';
}

function page(rows,start=0,limit=pageSize) {
  const end=start+limit;
  return {rows:rows.slice(start,end),total:rows.length,...(end<rows.length?{nextOffset:end}:{})};
}

function createPoints({state,now,options={}}) {
  const {scope,targetId}=options.context || {};
  if (scope==='pointItemCreate') {
    return {context:{pointCategories:T.modelPointCategories(state)},analysisContext:{},tools:{}};
  }

  const activeCategories=()=>M.pointCategories(state).filter(row=>!row.archived);
  function categories() {
    const {rows,nextOffset}=page(activeCategories());
    return {pointCategories:rows.map(row=>T.copy(row,row.note?['id','name','note']:['id','name'])),
      ...(nextOffset?{nextCategoryOffset:nextOffset}:{})};
  }
  function context() {
    const target=targetId && state.pointItems.find(row=>row.id===targetId);
    return {...categories(),pointItems:target?[T.copy(target,ruleFields)]:[]};
  }

  const tools={
    inspect_point_rules:{
      description:'核对常用行为候选、分值和分类。name 仅查完整同名项，不确定全名时省略。包含停用项，有 nextOffset 可继续查。',
      parameters:{type:'object',properties:{name:{type:'string',minLength:1,maxLength:120},offset},additionalProperties:false},
      execute(args) {
        const matches=args.name===undefined?state.pointItems:state.pointItems.filter(row=>row.name===args.name);
        const result=page(matches,args.offset);
        const catalog=new Map(M.pointCategories(state).map(row=>[row.id,row]));
        result.rows=result.rows.map(row=>{
          const category=catalog.get(row.categoryId);
          return {...T.copy(row,ruleFields),...(category?{categoryName:category.name,categoryArchived:category.archived}:{})};
        });
        return {observation:result};
      }
    },
    inspect_point_categories:{
      description:'分页核实启用的积分分类，传 offset 继续。仅查询历史时可用 includeArchived 查看含已归档分类的完整目录。',
      parameters:{type:'object',properties:{offset,includeArchived:{type:'boolean'}},additionalProperties:false},
      execute(args) {
        return {observation:page(args.includeArchived?M.pointCategories(state):activeCategories(),args.offset)};
      }
    },
    inspect_point_summary:{
      skills:['analysis'],
      description:'按真实记录给建议前，核对指定时段的获得、消费和笔数。指定分类或行为时仅统计加分。单纯查账用 read_ledger。',
      parameters:{type:'object',properties:T.copy(ledger.properties,['period','days','behavior','exactBehavior','categoryId']),additionalProperties:false},
      execute(args) {
        const result=T.executeTool('read_ledger',{...args,summaryOnly:true},state,now,options);
        return result.kind==='answer'?{observation:result.data}:{result};
      }
    },
    inspect_uncategorized_points:{
      skills:['points','analysis'],
      description:'查看未分类的历史加分记录分组（按精确行为名称汇总笔数、分数、日期和样本原因）。分组较多传 offset 续查，传 name 可查看最多 10 条具体记录 ID。',
      parameters:{
        type:'object',
        properties:{
          from:{type:'string',maxLength:10,pattern:'^\\d{4}-\\d{2}-\\d{2}$'},
          to:{type:'string',maxLength:10,pattern:'^\\d{4}-\\d{2}-\\d{2}$'},
          name:{type:'string',minLength:1,maxLength:120},
          includeCategorized:{type:'boolean'},
          offset,
          limit:{type:'integer',minimum:1,maximum:25}
        },
        additionalProperties:false
      },
      execute(args) {
        try {
          if (args.from!==undefined) M.dateKey(args.from,T.ZONE);
          if (args.to!==undefined) M.dateKey(args.to,T.ZONE);
        } catch (error) {
          return {result:T.clarify(error.message)};
        }
        if (args.from && args.to && args.from>args.to) return {result:T.clarify('开始日期不能晚于结束日期。')};
        const includeCategorized=args.includeCategorized===true;
        const categories=new Map(M.pointCategories(state).map(row=>[row.id,row]));
        const groupsMap=new Map();
        const matchedSamples=[];
        let totalRecords=0,totalPoints=0;
        for (const [index,row] of (state.points || []).entries()) {
          const categoryId=row.categoryId || '';
          if (!includeCategorized && categoryId!=='') continue;
          const day=M.dateKey(row.at,T.ZONE);
          if ((args.from && day<args.from) || (args.to && day>args.to)) continue;
          if (args.name!==undefined && row.name!==args.name) continue;
          totalRecords+=1;
          totalPoints+=row.points;
          const reason=shortText(row.reason,40);
          let group=groupsMap.get(row.name);
          if (!group) {
            group={name:row.name,count:0,points:0,firstDay:day,lastDay:day,sampleReasons:[],...(includeCategorized?{uncategorizedCount:0}:{})};
            groupsMap.set(row.name,group);
          }
          group.count+=1;
          group.points+=row.points;
          if (day<group.firstDay) group.firstDay=day;
          if (day>group.lastDay) group.lastDay=day;
          if (includeCategorized && categoryId==='') group.uncategorizedCount+=1;
          if (reason && group.sampleReasons.length<2 && !group.sampleReasons.includes(reason)) group.sampleReasons.push(reason);
          if (args.name!==undefined) matchedSamples.push({row,day,timestamp:new Date(row.at).getTime(),index,categoryId,reason});
        }
        const groups=Array.from(groupsMap.values()).sort((a,b)=>
          b.count-a.count || b.lastDay.localeCompare(a.lastDay) || (a.name<b.name?-1:a.name>b.name?1:0)
        ).map(group=>{
          const out={name:group.name,count:group.count,points:group.points,firstDay:group.firstDay,lastDay:group.lastDay};
          if (group.sampleReasons.length) out.sampleReasons=group.sampleReasons;
          if (includeCategorized) out.uncategorizedCount=group.uncategorizedCount;
          return out;
        });
        const paged=page(groups,args.offset,Math.min(args.limit || 25,25));
        const sampleRecords=args.name===undefined?undefined:matchedSamples
          .sort((a,b)=>b.timestamp-a.timestamp || b.index-a.index)
          .slice(0,10)
          .map(item=>({
            id:item.row.id,
            day:item.day,
            points:item.row.points,
            ...(item.reason?{reason:item.reason}:{}),
            ...(includeCategorized?{
              categoryId:item.categoryId,
              categoryName:item.categoryId?(categories.get(item.categoryId)?.name || '未知分类'):'未分类'
            }:{})
          }));
        return {
          observation:{
            totalRecords,
            totalPoints,
            totalGroups:groups.length,
            ...(args.from?{from:args.from}:{}),
            ...(args.to?{to:args.to}:{}),
            includeCategorized,
            rows:paged.rows,
            ...(paged.nextOffset!==undefined?{nextOffset:paged.nextOffset}:{}),
            ...(sampleRecords!==undefined?{sampleRecords}:{})
          }
        };
      }
    }
  };
  const {draft:result,draftStatus}=options;
  const pending=draftStatus?.actions?.length===1 && draftStatus.actions[0];
  const rows=result?.kind==='steps'?result.steps:[result];
  const draft=Number.isInteger(pending?.index)?rows?.[pending.index]:undefined;
  let pendingRule;
  if(draft?.kind==='form' && draft.form==='pointItem' && !draftStatus?.stale &&
    pending.status==='pending' && pending.type==='pointItem.save' &&
    draft.missing?.length===1 && ['name','points'].includes(draft.missing[0])) {
    const field=draft.missing[0];
    const fields=T.copy(draft.fields,['name','points','categoryId','reason','enabled']);
    pendingRule={
      validate:args=>!Object.hasOwn(args,'id') && T.validateCall('draft_rule',{...fields,...args}),
      execute:args=>({result:T.executeTool('draft_rule',{...fields,...args},state,now,options)})
    };
    tools.complete_point_rule={
      ...pendingRule,
      skills:[],exclusive:true,
      description:'直接补全上一轮新建的常用行为。只提供所问的'+(field==='points'?'每次积分值，单位已知':'行为名称')+'，原有字段自动保留。修改已填字段用 load_skill 加载 points 并指定 revise_pending，放弃用 cancel_draft，数值有歧义先追问。',
      parameters:{type:'object',properties:{[field]:rule.properties[field]},required:[field],additionalProperties:false}
    };
  }
  return {context,analysisContext:categories,tools,pendingRule};
}

// The source belongs to model interpretation, never to a ledger payload.
function awardContract(def,state,now,options) {
  const amountSource={type:'string',enum:['uncertain','explicit','template'],
    description:'先判断原话的数字性质。区间、约数、省略数位或听写不清选 uncertain，不填 points，不能挑一个数。只有明确唯一的整数选 explicit。未指定分数并要求按原模板记账才选 template。'};
  const afterBalance={type:'boolean',description:'仅当家长明确要求这笔加分保存后再查余额时传 true。只要求加分时省略。'};
  const parameters={...def.parameters,properties:{amountSource,afterBalance,...def.parameters.properties},required:['amountSource']};
  return {...def,parameters,
    validate:({amountSource,afterBalance,...args})=>T.validateCall(def.name,args),
    execute({amountSource,afterBalance,...args}) {
      if (amountSource==='uncertain' || (amountSource==='explicit' && args.points===undefined)) {
        return {result:T.clarify('这次具体要加多少分？请确认一个准确的分值。')};
      }
      if (amountSource==='template') {
        const rule=state.pointItems.find(row=>row.id===args.itemId && row.enabled);
        if (!rule || (args.points!==undefined && rule.points!==args.points)) {
          return {result:T.clarify('请核对要使用的常用行为和默认分值。')};
        }
      }
      return {result:T.executeTool(def.name,args,state,now,options),afterBalance};
    }
  };
}
module.exports={createPoints,awardContract,ruleFieldQuestion};
