'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../model.js');
const {queryResult} = require('../assistant-tools.cjs');
const {createAssistantService} = require('./assistant-fixture.cjs');

const now = new Date('2026-11-25T08:00:00Z');

function family() {
  const state = M.createEmptyFamily({childName:'小禾'}, now);
  state.pointItems = [{id:'move', name:'运动', points:7, enabled:true}];
  state.points = [
    ['学习英语', 'study', 3, '2026-11-24'],
    ['练字', 'study', 12, '2026-11-24'],
    ['运动', 'study', 5, '2026-11-24'],
    ['跳绳', 'exercise', 19, '2026-11-24'],
    ['写故事', 'study', 8, '2026-11-16'],
    ['踢足球', 'exercise', 11, '2026-11-22']
  ].map(([name,categoryId,points,day],i) => ({id:'award-'+i, name, categoryId, points, at:day+'T04:00:00Z'}));
  return state;
}

function connected(tool, args) {
  const service=createAssistantService({apiKey:'test-key', chatEnabled:true, fetch:async () => {
    const call = {id:'answer', type:'function', function:{name:tool, arguments:JSON.stringify(args)}};
    return new Response(JSON.stringify({choices:[{message:{tool_calls:[call]}}]}));
  }});
  return {async chat(text,state,clock) {
    const result=await service.chat(text,state,clock);
    assert.equal(result.source,'model',text);
    return result;
  }};
}

function ledger(behavior,period='week',exactBehavior=true,extra={}) {
  return connected('read_ledger',{behavior,period,exactBehavior,...extra});
}
function categories(period,...ids) {
  return connected('read_category_trends',{period,...(ids.length===1?{categoryId:ids[0]}:{categoryIds:ids})});
}

for (const [text, behavior, points, period='week'] of [
  ['本周学习英语加了几分', '学习英语', 3],
  ['本周学习英语一共多少分？', '学习英语', 3],
  ['学习英语本周一共多少分？', '学习英语', 3],
  ['本周学习英语的积分是多少？', '学习英语', 3],
  ['本周学习英语这项行为一共多少分？', '学习英语', 3],
  ['本周学习英语加过多少分？', '学习英语', 3],
  ['本周学习英语加了多少分了？', '学习英语', 3],
  ['本周的学习英语加了多少分？', '学习英语', 3],
  ['本周运动这个行为加了几分？', '运动', 5],
  ['本周运动这个行为有多少积分？', '运动', 5],
  ['本周运动这个行为得分是多少？', '运动', 5],
  ['运动这个行为加了几分？', '运动', 5, 'last7']
]) {
  test('行为积分只统计该行为 · '+text, async () => {
    const state = family(), before = structuredClone(state);
    const result = await ledger(behavior,period).chat(text,state,now);
    assert.equal(result.kind,'answer');
    assert.equal(result.data.earned,points,result.answer);
    assert.equal(result.query.period,period);
    assert.equal(result.query.behavior,behavior);
    assert.equal(result.query.exactBehavior,true);
    assert.deepEqual(state,before);
  });
}

test('询问合适的分值时读取常用行为规则', async () => {
  const state = family(), before = structuredClone(state);
  const result = await connected('read_guidance',{topic:'points',behavior:'运动'}).chat('运动该给多少积分合适',state,now);
  assert.equal(result.query?.type,'guidance',result.answer);
  assert.deepEqual(result.data.rows.map(row => [row.name,row.points]),[['运动',7]]);
  assert.deepEqual(state,before);
});

test('具体行为排除名称相近的其他行为，仍统计旧模板流水', async () => {
  const state = family();
  state.points.push(
    {id:'sports-day',name:'运动会',categoryId:'exercise',points:19,at:now.toISOString()},
    {id:'study',name:'学习',categoryId:'study',points:10,at:now.toISOString()},
    {id:'vocabulary',name:'学习英语单词',categoryId:'study',points:23,at:now.toISOString()},
    {id:'japanese',name:'学习日语',categoryId:'study',points:4,at:now.toISOString()},
    {id:'integrals',name:'学习积分运算',categoryId:'study',points:6,at:now.toISOString()},
    {id:'both',name:'学习和复习',categoryId:'study',points:7,at:now.toISOString()},
    {id:'old-template',itemId:'move',name:'以前的名称',points:2,at:now.toISOString()}
  );
  for (const [text,behavior,points,period] of [
    ['本周学习英语加了几分','学习英语',3],['本周学习英语的积分是多少？','学习英语',3],['本周学习日语加了几分','学习日语',4],
    ['本周学习积分运算的积分是多少？','学习积分运算',6],['本周学习和复习的积分是多少？','学习和复习',7],
    ['运动这个行为加了几分？','运动',7,'last7'],['今天运动这个行为的积分流水','运动',2,'today'],['本周学习法语这个行为有多少积分？','学习法语',0]
  ]) {
    const result = await ledger(behavior,period).chat(text,state,now);
    assert.equal(result.data?.earned,points,result.answer);
    assert.equal(queryResult(result.query,state,now).data.earned,points);
  }
  const related = await connected('read_ledger',{period:'week',behavior:'运动'}).chat('帮我看看这些相关记录',state,now);
  assert.equal(related.data.earned,26);
});

test('本周没有用过的完整模板仍能查询零笔加分', async () => {
  const state = family();
  state.pointItems.push({id:'french',name:'学习法语',points:8,enabled:true});
  const result = await connected('read_week_summary',{behavior:'学习法语',period:'week',exactBehavior:true}).chat('本周学习法语的积分是多少？',state,now);
  assert.equal(result.data?.earned,0,result.answer);
  assert.equal(result.data.count,0);
  assert.equal(result.query.behavior,'学习法语');
});

test('跳绳排除花样跳绳，阅读关键词保留两种阅读的积分', async () => {
  const state = family();
  for (const [name,points] of [['花样跳绳',9],['自主阅读',7],['亲子阅读',4]]) {
    state.points.push({id:'award-'+state.points.length,name,points,at:now.toISOString()});
  }
  for (const [text,behavior,exact,points] of [
    ['本周跳绳这个行为有多少积分？','跳绳',true,19],
    ['本周跳绳一共多少分？','跳绳',true,19],['本周跳绳的积分是多少？','跳绳',true,19],['本周跳绳的积分流水','跳绳',true,19],
    ['本周阅读加了几分？','阅读',false,11],['本周阅读的积分是多少？','阅读',false,11],['本周阅读相关的积分流水','阅读',false,11],
    ['本周跳绳相关的积分流水','跳绳',false,28]
  ]) {
    const result = await ledger(behavior,'week',exact).chat(text,state,now);
    assert.equal(result.data?.earned,points,text);
  }
});

test('模型指定上周时查询上海自然周，指定本周时比较上周同期', async () => {
  const state = family(), before = structuredClone(state);
  for (const text of ['对比上周学习和运动的积分','上周学习和运动的积分对比','请帮我对比一下上周学习和运动的积分']) {
    const result = await categories('lastWeek','study','exercise').chat(text,state,now);
    assert.equal(result.kind,'answer',text);
    assert.deepEqual([result.data.from,result.data.to],['2026-11-16','2026-11-22'],result.answer);
    assert.deepEqual(result.data.rows.map(row => [row.name,row.points]),[['学习',8],['运动',11]]);
  }
  for (const text of ['学习比上周进步了吗','这周学习和上周相比积分怎么样']) {
    const change = await categories('week','study').chat(text,state,now);
    assert.deepEqual([change.data?.from,change.data?.to,change.data?.previousFrom,change.data?.previousTo],
      ['2026-11-23','2026-11-25','2026-11-16','2026-11-18'],text);
  }
  assert.deepEqual(state,before);
});

for (const [text,unknown] of [
  ['最近太空学习类积分怎么样','太空学习'],
  ['最近太空学习类总积分多少','太空学习'],
  ['最近太空学习这个分类的积分怎么样？','太空学习'],
  ['最近太空学习这个分类有多少分？','太空学习'],
  ['太空学习类的积分明细','太空学习'],
  ['太空学习类最近三笔加分记录','太空学习'],
  ['昨天学习和美术这两个分类各得了多少分','美术'],
  ['学习和美术各得了多少分','美术'],
  ['学习类的积分和美术类的积分分别多少','美术'],
  ['昨天美术和学习各得了多少分','美术']
]) {
  test('找不到完整分类名就询问家长 · '+text, async () => {
    const state = family(), before = structuredClone(state);
    const result = await connected('read_category_trends',{categoryName:unknown}).chat(text,state,now);
    assert.equal(result.kind,'clarify',result.answer);
    assert.ok(result.question.includes('「'+unknown+'」'),result.question);
    assert.match(result.question,/没有|没找到|找不到|未找到/);
    assert.deepEqual(state,before);
  });
}

test('家庭创建了近似名称后，以完整分类名查询和对比', async () => {
  const state = family();
  state.pointCategories.push({id:'space',name:'太空学习',archived:false},{id:'arts',name:'科学和美术',archived:false});
  state.points.push({id:'stars', name:'观星', categoryId:'space', points:13, at:now.toISOString()},
    {id:'paint', name:'画星图', categoryId:'arts', points:9, at:now.toISOString()});
  for (const [text,period,ids,expected] of [
    ['本周运动的积分是多少？','week',['exercise'],[['运动',19]]],
    ['对比本周学习的积分','week',['study'],[['学习',20]]],
    ['学习比上周的积分多了吗？','week',['study'],[['学习',20]]],
    ['我家的学习积分怎么样？','last7',['study'],[['学习',20]]],
    ['最近学习这个分类的积分怎么样？','last7',['study'],[['学习',20]]],
    ['最近学习这个分类和运动这个分类的积分分别多少？','last7',['study','exercise'],[['学习',20],['运动',30]]],
    ['最近太空学习类积分怎么样','last7',['space'],[['太空学习',13]]],
    ['最近太空学习这个分类的积分怎么样？','last7',['space'],[['太空学习',13]]],
    ['学习、太空学习和科学和美术分别多少分','last7',['study','space','arts'],[['学习',20],['太空学习',13],['科学和美术',9]]],
    ['本周学习和太空学习两个分类各得了多少分','week',['study','space'],[['学习',20],['太空学习',13]]]
  ]) {
    const result = await categories(period,...ids).chat(text,state,now);
    assert.deepEqual(result.data?.rows.map(row => [row.name,row.points]),expected,text);
  }
});

test('分类总积分、并列比较和跨周比较都按家庭分类统计', async () => {
  const state = family();
  state.points = state.points.filter(row => row.name !== '运动');
  for (const [text,ids,expected] of [
    ['本周学习总积分是多少？',['study'],[15]], ['本周学习的总积分有多少？',['study'],[15]],
    ['本周学习类和运动类谁的积分多？',['study','exercise'],[15,19]], ['这周学习类的积分和上周相比是多还是少？',['study'],[15]]
  ]) {
    const result = await categories('week',...ids).chat(text,state,now);
    assert.deepEqual(result.data?.rows.map(row => row.points),expected,text);
  }
});

test('行为最近一笔保留完整合计并限制显示条数', async () => {
  const state = family();
  state.points.push({...state.points[3],id:'recent',points:3,at:now.toISOString()});
  const result = await ledger('跳绳','week',true,{limit:1}).chat('列出本周跳绳这项行为最近一笔加分记录',state,now);
  assert.equal(result.data.earned,22);
  assert.deepEqual(result.data.rows.map(row => row.points),[3]);
});
