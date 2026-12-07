'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const M=require('../model.js');
const T=require('../assistant-tools.cjs');
const {createPoints}=require('../assistant-agent-points.cjs');
const now=new Date('2026-12-04T10:00:00+08:00');

function family() {
  const state=M.createEmptyFamily({childName:'私有姓名'},now);
  state.pointItems=[
    {id:'a',name:'阅读',points:2,categoryId:'study',reason:'私有预设原因',enabled:true},
    {id:'b',name:'阅读',points:3,categoryId:'habits',reason:'',enabled:false},
    {id:'c',name:'阅读打卡',points:5,categoryId:'study',reason:'',enabled:true}
  ];
  return M.apply(state,{id:'first',type:'points.add',itemId:'a',reason:'私有历史原因'},now,T.ZONE);
}

test('新建表单只给启用分类，即使指定目标也不能查规则或账本',()=>{
  const state=family();
  state.pointCategories.push({id:'old',name:'旧分类',archived:true});
  const result=createPoints({state,now,options:{context:{scope:'pointItemCreate',targetId:'a'}}});
  assert.deepEqual(result.context,{pointCategories:T.modelPointCategories(state)});
  assert.deepEqual(result.tools,{});
  assert.deepEqual(result.analysisContext,{});
  assert.doesNotMatch(JSON.stringify(result),/私有|阅读|旧分类/);
});

test('只有选中的模板随积分技能加载，核对同名候选时保留分值、分类和停用状态',()=>{
  const state=family(),before=structuredClone(state);
  const points=createPoints({state,now,options:{context:{scope:'pointItems',targetId:'a'}}});
  const selected={id:'a',name:'阅读',points:2,categoryId:'study',enabled:true};
  assert.deepEqual(points.context().pointItems,[selected]);
  assert.deepEqual(createPoints({state,now}).context().pointItems,[]);
  assert.deepEqual(Object.keys(points.analysisContext()),['pointCategories']);
  const rules=points.tools.inspect_point_rules;
  assert.deepEqual(rules.execute({name:'阅读'}).observation.rows,[
    {...selected,categoryName:'学习',categoryArchived:false},
    {id:'b',name:'阅读',points:3,categoryId:'habits',enabled:false,categoryName:'生活习惯',categoryArchived:false}
  ]);
  const all=rules.execute({}).observation;
  assert.deepEqual(all.rows.map(row=>row.id),['a','b','c']);
  assert.doesNotMatch(JSON.stringify(all),/私有/);
  assert.deepEqual(state,before);
});

test('启用分类和常用行为可续查，归档分类仅在明确查询时列出',()=>{
  const state=family();
  state.pointCategories.push({id:'old',name:'旧分类',archived:true});
  for(let i=0;i<15;i++) {
    state.pointCategories.push({id:'cat'+i,name:'分类'+i,archived:false});
    state.pointItems.push({...state.pointItems[0],id:'item'+i});
  }
  const {context,tools}=createPoints({state,now});
  const {pointCategories,nextCategoryOffset}=context();
  const categories=tools.inspect_point_categories;
  const rest=categories.execute({offset:nextCategoryOffset}).observation;
  assert.deepEqual([...pointCategories,...rest.rows].map(row=>row.id),state.pointCategories.filter(row=>!row.archived).map(row=>row.id));
  assert.ok(categories.execute({includeArchived:true}).observation.rows.some(row=>row.id==='old' && row.archived));
  const rules=tools.inspect_point_rules;
  const first=rules.execute({name:'阅读'}).observation;
  const next=rules.execute({name:'阅读',offset:first.nextOffset}).observation;
  assert.deepEqual([...first.rows,...next.rows].map(row=>row.id),state.pointItems.filter(row=>row.name==='阅读').map(row=>row.id));
  assert.equal(next.nextOffset,undefined);
});

test('建议仅取时段合计，未知分类不能被当作零分',()=>{
  const state=family();
  const inspect=createPoints({state,now}).tools.inspect_point_summary;
  const result=inspect.execute({days:3}).observation;
  assert.deepEqual(JSON.parse(JSON.stringify(result)),{from:'2026-12-02',to:'2026-12-04',total:1,earned:2,spent:0});
  const spent=M.apply(state,{type:'reward.redeem',id:'book',rewardName:'书',quantity:1,expectedPoints:1},now,T.ZONE);
  assert.deepEqual(createPoints({state:spent,now}).tools.inspect_point_summary.execute({days:3}).observation,
    {from:'2026-12-02',to:'2026-12-04',total:2,earned:2,spent:1});
  assert.equal(inspect.execute({categoryId:'missing'}).result.kind,'clarify');
});

test('核对草稿不更改积分，确认后使用实际入账分值计算余额',()=>{
  const state=family();
  const draft=T.executeTool('draft_award',{name:'整理书桌',points:3},state,now);
  const balance=T.executeTool('read_balance',{after:[0]},state,now);
  const plan=T.joinSteps([draft,balance]);
  assert.equal(plan.steps[1].deferred,true);
  assert.equal(plan.steps[1].data,undefined);
  assert.equal(M.totals(state).available,2);
  const saved=M.apply(state,{id:'confirmed',type:draft.action.type,...draft.action.payload,points:4},now,T.ZONE);
  assert.equal(T.resolveFollowup(plan,saved,now,{committedIndexes:[]}).steps[1].deferred,true);
  assert.equal(T.resolveFollowup(plan,saved,now,{committedIndexes:[0]}).steps[1].data.available,6);
});
