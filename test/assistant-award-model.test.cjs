'use strict';
process.env.TZ='Asia/Shanghai';
const test=require('node:test');
const assert=require('node:assert/strict');
const M=require('../model.js');
const {createAssistantService}=require('./assistant-fixture.cjs');
const now=new Date('2026-11-22T09:00:00+08:00');
const seed=()=>M.createSeed(now);

// Each response is fixed before the service receives the utterance.
function modelTool(name,args={},inspect) {
  const message={tool_calls:[{id:'call-0',type:'function',function:{name,arguments:JSON.stringify(args)}}]};
  async function run(entry,text,state,at,options) {
    const requests=[],steps=[];
    const service=createAssistantService({apiKey:'test-key',chatEnabled:true,onRequest:body=>steps.push(body),fetch:async (_url,init)=>{
      requests.push(JSON.parse(init.body));
      return Response.json({choices:[{message}]});
    }});
    const result=await service[entry](text,state,at,options);
    assert.equal(requests.length,1,text);
    const input=JSON.parse(requests[0].messages[1].content);
    assert.equal(input.instruction,text);
    assert.ok(steps.at(-1).tools.some(tool=>tool.function.name===name));
    if (options?.draft?.action) assert.deepEqual(input.draft.action,options.draft.action);
    if (options?.draft?.fields) assert.deepEqual(input.draft.fields,options.draft.fields);
    if (options?.draftStatus) assert.deepEqual(input.draftStatus,options.draftStatus);
    if (options?.messages) assert.deepEqual(input.messages,options.messages);
    if (options?.context?.targetId) assert.equal(input.context.targetId,options.context.targetId);
    if (inspect) inspect(input);
    assert.equal(result.source,'model',text);
    assert.equal(result.mode,'connected',text);
    return result;
  }
  return {chat:run.bind(null,'chat'),interpret:run.bind(null,'interpret')};
}
const awardTool=args=>modelTool('draft_award',args);
const ruleTool=args=>modelTool('draft_rule',args);
const trends=args=>modelTool('read_category_trends',args);
const ledgerTool=args=>modelTool('read_ledger',args);
const ask=question=>modelTool('ask_clarification',{question});
const types=result=>(result.kind==='steps'?result.steps:[result]).filter(row=>row.kind==='action').map(row=>row.action.type);

test('model: recurring rule and a single actual award stay distinct without writing state',async()=>{
  const state=seed(),before=JSON.stringify(state);
  const rule=await ruleTool({name:'自己读书满二十分钟',points:5,categoryId:'study'}).chat('以后自己读书满二十分钟，奖励五分',state,now);
  const award=await awardTool({name:'独立阅读',points:5,categoryId:'study'}).chat('今天独立阅读加5分',state,now);
  assert.equal(rule.action.type,'pointItem.save'); assert.equal(rule.action.payload.item.points,5);
  assert.deepEqual(award.action,{type:'points.add',payload:{name:'独立阅读',points:5,categoryId:'study'}});
  assert.equal(award.source,'model'); assert.equal(award.mode,'connected');
  assert.equal(JSON.stringify(state),before);
});

test('award and template drafts accept active household categories, a deliberate clear and model suggestions',async()=>{
  const state=seed();
  state.pointCategories=[...M.pointCategories(state),{id:'stage',name:'舞台表达',archived:false},{id:'old',name:'旧活动',archived:true}];
  state.pointItems.push({id:'story',name:'讲故事',points:4,enabled:true,categoryId:'stage'});
  const before=JSON.stringify(state);
  const award=await awardTool({name:'读书',points:3,categoryId:'study'}).chat('今天读书加3分',state,now);
  assert.equal(award.action.payload.categoryId,'study'); assert.match(award.summary,/学习/);
  const named=await awardTool({name:'讲故事',points:3,categoryId:'stage'}).chat('讲故事加3分',state,now);
  assert.equal(named.action.payload.categoryId,'stage');
  const rule=await ruleTool({name:'读书',points:4,categoryId:'stage'}).chat('以后读书每次加4分，归入舞台表达',state,now);
  assert.equal(rule.action.type,'pointItem.save'); assert.equal(rule.action.payload.item.categoryId,'stage');
  assert.doesNotMatch(rule.action.payload.item.name,/舞台表达/);
  for (const instruction of ['分类改成未分类','这次不分类']) {
    const updated=await awardTool({name:'读书',points:3,categoryId:''}).chat(instruction,state,now,{draft:award});
    assert.equal(updated.action?.payload.categoryId,'',instruction); assert.match(updated.summary,/未分类/);
  }
  const changed=await awardTool({name:'读书',points:3,categoryId:'exercise'}).chat('今天读书加3分，归入运动',state,now);
  assert.deepEqual(changed.action.payload,{name:'读书',points:3,categoryId:'exercise'});
  const action=await modelTool('draft_award',{name:'朗诵',points:4,categoryId:'stage'}).chat('朗诵加4分',state,now);
  assert.equal(action.action.payload.categoryId,'stage'); assert.match(action.summary,/舞台表达/);
  const unclassified=await modelTool('draft_award',{itemId:'story',categoryId:''}).chat('按讲故事加分，归为未分类',state,now);
  assert.equal(unclassified.action.payload.categoryId,''); assert.match(unclassified.summary,/未分类/);
  const form=await modelTool('draft_rule',{name:'朗诵',categoryId:'stage'}).chat('建个朗诵常用行为',state,now);
  assert.equal(form.kind,'form'); assert.equal(form.fields.categoryId,'stage'); assert.equal(form.categoryName,'舞台表达');
  const edit=await modelTool('draft_rule',{id:'story',points:8}).chat('把讲故事的规则改成8分',state,now);
  assert.equal(Object.hasOwn(edit.action.payload.item,'categoryId'),false); assert.match(edit.summary,/舞台表达/);
  for (const categoryId of ['old','other-family']) {
    for (const [tool,args] of [['draft_award',{name:'阅读',points:3,categoryId}],['draft_rule',{name:'阅读',categoryId}]]) {
      const rejected=await modelTool(tool,args).chat('请整理这个候选',state,now);
      assert.equal(rejected.kind,'clarify'); assert.match(rejected.question,/当前家庭启用/);
    }
  }
  assert.equal(JSON.stringify(state),before);
});

test('only structured model fields determine the draft, including when the wording conflicts',async()=>{
  const state=seed();
  const service=modelTool('draft_award',{name:'跳绳',points:4,categoryId:'exercise'});
  const conflict=await service.chat('今天阅读加3分，分类是学习',state,now);
  assert.deepEqual(conflict.action.payload,{name:'跳绳',points:4,categoryId:'exercise'});
  for (const [label,id] of [['学习','study'],['未分类','']]) {
    const draft=await awardTool({name:'阅读',points:3,categoryId:id}).chat('今天阅读加3分，分类是'+label,state,now);
    assert.deepEqual(draft.action,{type:'points.add',payload:{name:'阅读',points:3,categoryId:id}});
  }
  const rule=await ruleTool({name:'阅读',points:5,categoryId:'study'}).chat('以后阅读每次加5分，归入学习',state,now);
  assert.equal(rule.action.type,'pointItem.save');
  assert.equal(rule.action.payload.item.points,5);
  assert.equal(rule.action.payload.item.categoryId,'study');
  const unknown=await ask('想使用哪个已有分类？').chat('今天阅读加3分，归入还未创建的分类',state,now);
  assert.equal(unknown.kind,'clarify');
});

test('category context is bounded by the form and never reordered by the message',async()=>{
  const state=seed();
  state.pointCategories=Array.from({length:20},(_,i)=>({id:'category-'+i,name:'活动第'+i+'项',archived:i===0}));
  const result=await modelTool('draft_award',{name:'合作',points:3,categoryId:'category-19'},({context})=>{
    const categories=context.pointCategories;
    assert.deepEqual(categories.map(row=>row.id),state.pointCategories.slice(1,13).map(row=>row.id));
    assert.ok(categories.every(row=>row.id!=='category-0' && Object.keys(row).sort().join(',')==='id,name'));
  }).chat('合作加3分，参考活动第19项',state,now,{context:{form:'points'}});
  assert.equal(result.source,'model');
  await modelTool('read_balance',{},({context})=>{
    assert.deepEqual(context.pointCategories,[]);
  }).chat('余额还有多少',state,now);
});

test('meal awards keep the model category across chat and forms even with conflicting household history',async()=>{
  const state=seed();
  const award={name:'吃饭很快',points:5};
  const withCategory=categoryId=>modelTool('draft_award',{...award,categoryId});
  for (const id of ['habits','','study']) {
    for (const reply of [await withCategory(id).chat('吃饭很快加5分',state,now),
      await withCategory(id).interpret('吃饭很快加5分',state,now,{context:'points'})]) {
      assert.equal(reply.action.payload.categoryId,id);
      assert.ok(reply.summary.includes(({habits:'生活习惯','':'未分类',study:'学习'})[id]));
    }
  }
  state.pointCategories.push({id:'table',name:'餐桌礼仪',archived:false});
  state.points.push({id:'previous-meal',name:award.name,points:4,categoryId:'table',at:now.toISOString()});
  assert.equal((await withCategory('study').chat('吃饭很快加5分',state,now)).action.payload.categoryId,'study');
  state.pointItems.push({id:'quick-lunch',...award,enabled:true,categoryId:''});
  assert.equal((await withCategory('habits').chat('吃饭很快加5分',state,now)).action.payload.categoryId,'habits');
  assert.equal((await withCategory('exercise').chat('吃饭很快加5分，分类选运动',state,now)).action.payload.categoryId,'exercise');
});

test('an unavailable requested category stays optional until the parent chooses to create and use it',async()=>{
  const state=seed(), before=structuredClone(state);
  const meal={name:'吃饭很快',points:5};
  const create=awardTool({...meal,newCategoryName:'饮食习惯'});
  const draft=await ask('要创建饮食习惯分类吗？').chat('给吃饭很快加5分，归到饮食习惯',state,now);
  assert.equal(draft.kind,'clarify');
  assert.equal(draft.action,undefined);
  assert.match(draft.question,/饮食习惯/);
  for (const wording of ['新建饮食习惯','新建这个分类']) {
    const accepted=await create.chat(wording,state,now,{draft});
    assert.deepEqual(accepted.action,{type:'points.add',payload:{name:'吃饭很快',points:5,newCategoryName:'饮食习惯'}});
    assert.match(accepted.summary,/新建并归入「饮食习惯」/);
  }
  for (const wording of ['给吃饭很快加5分，新建饮食习惯','新建『饮食习惯』分类，给吃饭很快加5分','吃饭很快加5分，并新建饮食习惯分类','吃饭很快加5分，再新建饮食习惯']) {
    const combined=await create.chat(wording,state,now);
    assert.deepEqual(combined.action,{type:'points.add',payload:{name:'吃饭很快',points:5,newCategoryName:'饮食习惯'}},wording);
  }
  assert.deepEqual(state,before);
});

test('an unclassified award does not create a new category, and a new activity starts its own draft',async()=>{
  const state=seed(), candidate={name:'绘制星图',points:3,categoryId:''};
  const suggested=await modelTool('draft_award',candidate).chat('绘制星图加3分',state,now);
  assert.equal(suggested.source,'model'); assert.equal(suggested.action.payload.newCategoryName,undefined);
  assert.deepEqual(suggested.action.payload,{name:'绘制星图',points:3,categoryId:''});
  const current=M.apply(state,{id:'optional-category',...suggested.action.payload,type:'points.add'},now);
  assert.equal(current.pointCategories.some(row=>row.name==='天文'),false);
  assert.equal(current.points.at(-1).categoryId,'');
  const next=await awardTool({name:'跳绳',points:2,categoryId:'exercise'}).chat('跳绳加2分',current,now,{draft:suggested});
  assert.deepEqual(next.action.payload,{name:'跳绳',points:2,categoryId:'exercise'}); assert.equal(next.suggestedCategoryName,undefined);
  const premature=await ask('要创建太空活动分类吗？').chat('观星加5分',state,now);
  assert.equal(premature.kind,'clarify');
  assert.equal((await ask('已记账，想单独新建分类吗？').chat('新建这个分类',state,now,{draft:suggested,
    draftStatus:{actions:[{index:0,type:'points.add',status:'committed'}]}})).kind,'clarify');
});

test('asking about a category or declining its creation keeps the award free of a creation request',async()=>{
  const state=seed();
  const meal={name:'吃饭很快',points:5};
  for (const wording of ['吃饭很快加5分，新建饮食习惯吗','吃饭很快加5分，可以创建饮食习惯分类吗？']) {
    const proposed=await ask('需要新建饮食习惯分类吗？').chat(wording,state,now);
    assert.equal(proposed.kind,'clarify');
    assert.equal(proposed.action,undefined);
    const confirmed=await awardTool({...meal,newCategoryName:'饮食习惯'}).chat('好，就新建这个分类',state,now,{draft:proposed});
    assert.deepEqual(confirmed.action?.payload,{name:'吃饭很快',points:5,newCategoryName:'饮食习惯'});
    const declined=await awardTool({...meal,categoryId:''}).chat('不用新建这个分类了',state,now,{draft:proposed});
    assert.deepEqual(declined.action?.payload,{name:'吃饭很快',points:5,categoryId:''});
    assert.equal(declined.suggestedCategoryName,undefined);
  }
  const ordinary=await awardTool({...meal,categoryId:'habits'}).chat('吃饭很快加5分，不用新建分类',state,now);
  assert.deepEqual(ordinary.action?.payload,{name:'吃饭很快',points:5,categoryId:'habits'});
  const standalone=await ask('确认要创建饮食习惯分类吗？').chat('可以创建饮食习惯分类吗？',state,now);
  assert.equal(standalone.kind,'clarify');
  assert.match(standalone.question,/饮食习惯/);
});

test('a standalone category can be created, selected next time, reused by name and never silently restored',async()=>{
  let state=seed();
  const category=modelTool('draft_point_category',{name:'饮食习惯'});
  const draft=await category.chat('创建积分分类『饮食习惯』',state,now);
  assert.deepEqual(draft.action,{type:'pointCategory.save',payload:{category:{name:'饮食习惯'}}});
  assert.equal(state.pointCategories.some(row=>row.name==='饮食习惯'),false);
  state=M.apply(state,{id:'meal-category',type:draft.action.type,...draft.action.payload},now);
  const id=state.pointCategories.at(-1).id;
  assert.equal((await category.chat('创建饮食习惯分类',state,now)).kind,'answer');
  for (const wording of ['自己吃午饭加5分','自己吃午饭加5分，归到饮食习惯','自己吃午饭加5分，新建饮食习惯分类']) {
    const reused=await awardTool({name:'自己吃午饭',points:5,newCategoryName:'饮食习惯'}).chat(wording,state,now);
    assert.deepEqual(reused.action.payload,{name:'自己吃午饭',points:5,categoryId:id},wording);
  }
  state=M.apply(state,{id:'archive-meals',type:'pointCategory.save',category:{id,archived:true}},now);
  for (const [wording,response] of [
    ['创建饮食习惯分类',category],
    ['自己吃午饭加5分，归到饮食习惯',awardTool({name:'自己吃午饭',points:5,newCategoryName:'饮食习惯'})],
    ['自己吃午饭加5分，新建饮食习惯分类',awardTool({name:'自己吃午饭',points:5,newCategoryName:'饮食习惯'})]
  ]) {
    const archived=await response.chat(wording,state,now);
    assert.equal(archived.kind,'clarify'); assert.match(archived.question,/已归档/);
  }
  assert.ok(state.pointCategories.find(row=>row.id===id).archived);
  const notedCategory=modelTool('draft_point_category',{name:'音乐练习',note:'  记录每天练琴和乐理打卡  '});
  const notedDraft=await notedCategory.chat('创建音乐练习分类，备注记录每天练琴和乐理打卡',state,now);
  assert.deepEqual(notedDraft.action,{type:'pointCategory.save',payload:{category:{name:'音乐练习',note:'记录每天练琴和乐理打卡'}}});
  assert.match(notedDraft.summary,/记录每天练琴和乐理打卡/);
  const savedNoted=M.apply(state,{id:'music-noted',type:notedDraft.action.type,...notedDraft.action.payload},now);
  assert.equal(savedNoted.pointCategories.at(-1).note,'记录每天练琴和乐理打卡');
});

test('excluding a category asks for a choice before preparing any award',async()=>{
  const state=seed(), text='读书加3分，不要归入学习';
  const question=ask('要使用哪个积分分类？');
  for (const reply of [
    await question.chat(text,state,now),
    await question.interpret(text,state,now,{context:'points'}),
  ]) {
    assert.equal(reply.kind,'clarify');
    assert.match(reply.question,/分类/);
    assert.equal(reply.action,undefined);
  }
  const intentional=await awardTool({name:'读书',points:3,categoryId:''}).chat('读书加3分，这次不分类',state,now);
  assert.equal(intentional.action.payload.name,'读书');
  assert.equal(intentional.action.payload.categoryId,'');
  for (const wording of ['不要归入学习，归入运动','不要归入学习类，要归入运动类','归入运动，不要归入学习']) {
    const alternate=await awardTool({name:'读书',points:3,categoryId:'exercise'}).chat('读书加3分，'+wording,state,now);
    assert.deepEqual(alternate.action?.payload,{name:'读书',points:3,categoryId:'exercise'},wording);
  }
  for (const wording of ['归入运动，不要归入运动类','归入学习类，归入运动']) {
    assert.equal((await question.chat('读书加3分，'+wording,state,now)).kind,'clarify',wording);
  }
});

test('omitted category inherits the saved template, a model override only changes the award',async()=>{
  const state=seed(), reading={id:'read-template',name:'阅读',points:3,enabled:true,categoryId:''};
  state.pointItems.push(reading);
  for (const preset of ['', 'chores']) {
    reading.categoryId=preset;
    const suggestion={itemId:reading.id};
    for (const result of [
      await modelTool('draft_award',suggestion).chat('按阅读模板加分',state,now),
      await awardTool(suggestion).interpret('按阅读模板加分',state,now,{context:'points'})
    ]) {
      assert.equal(result.action.type,'points.add');
      const booked=M.apply(state,{id:'confirm',type:'points.add',...result.action.payload},now);
      assert.equal(booked.points.at(-1).categoryId,preset);
    }
  }
  for (const [label,id] of [['未分类',''],['运动','exercise']]) {
    const reply=await ruleTool({name:'阅读',points:3,categoryId:id}).interpret('以后阅读每次3分，归为'+label,state,now,{context:'pointItemCreate'});
    assert.equal(reply.action.payload.item.categoryId,id);
  }
  const changed=await modelTool('draft_award',{itemId:reading.id,categoryId:'exercise'})
    .chat('按阅读模板加分，这次归为运动',state,now);
  assert.equal(changed.action.payload.categoryId,'exercise');
  assert.equal(reading.categoryId,'chores');
});

test('category comparisons show actual Shanghai periods, award totals and counts, including old and empty categories',async()=>{
  const state=seed(), sampled=new Date('2026-11-25T15:59:59Z');
  state.pointCategories=[...M.pointCategories(state),{id:'stage',name:'舞台表达',archived:true}];
  state.points=[
    {name:'读书',categoryId:'study',points:2,at:'2026-11-16T08:00:00Z'},
    {name:'边界前一天',categoryId:'study',points:31,at:'2026-11-22T15:59:59Z'},
    {name:'写作',categoryId:'study',points:6,at:'2026-11-22T16:00:00Z'},
    {name:'朗读',categoryId:'study',points:3,at:'2026-11-25T15:59:59Z'},
    {name:'明天',categoryId:'study',points:70,at:'2026-11-25T16:00:00Z'},
    {name:'上台',categoryId:'stage',points:5,at:'2026-11-17T08:00:00Z'},
    {name:'旧阅读记录',points:11,at:'2026-11-24T08:00:00Z'}
  ].map((row,index)=>({id:'score-'+index,...row}));
  state.redemptions=[{id:'gift',rewardId:'reward',name:'学习用具',points:21,category:'daily',at:'2026-11-24T08:00:00Z'}];
  const before=JSON.stringify(state);
  const result=await trends({categoryName:'学习',period:'week'}).chat('学习这周比上周进步了吗',state,sampled);
  assert.deepEqual(result.data.rows,[{categoryId:'study',name:'学习',points:9,count:2,previousPoints:2,previousCount:1}]);
  for (const part of ['2026-11-23','2026-11-25','2026-11-16','2026-11-18','9 分（2 笔）','2 分（1 笔）','多 7 分']) assert.ok(result.answer.includes(part),part);
  const rolling=await trends({categoryId:'study'}).chat('最近学习类积分',state,sampled);
  assert.equal(rolling.data.from,'2026-11-19'); assert.equal(rolling.data.rows[0].points,40);
  const all=await trends({}).chat('分类统计',state,sampled);
  assert.deepEqual(all.data.rows.map(row=>[row.categoryId,row.points,row.previousPoints]),[['study',40,2],['stage',0,5],['',11,0]]);
  const archived=await trends({categoryName:'舞台表达',period:'week'}).chat('舞台表达这周比上周进步了吗',state,sampled);
  assert.equal(archived.data.rows.length,1); assert.match(archived.answer,/舞台表达 · 0 分（0 笔）.*5 分（1 笔）/);
  const none=await trends({categoryId:'exercise'}).chat('最近运动类积分',state,sampled);
  assert.match(none.answer,/运动 · 0 分（0 笔）.*0 分（0 笔）/);
  assert.equal((await trends({categoryName:'别家的'}).chat('最近别家的类积分',state,sampled)).kind,'clarify');
  assert.equal(JSON.stringify(state),before);
});

test('model category queries remain read-only, including ranked growth and ties',async()=>{
  const sampled=new Date('2026-11-25T13:00:00Z'), state=seed();
  state.points=[
    {id:'last',name:'练习题',categoryId:'study',points:3,at:'2026-11-16T06:00:00Z'},
    {id:'sunday',name:'晚读',categoryId:'study',points:5,at:'2026-11-22T15:59:59Z'},
    {id:'study',name:'阅读',categoryId:'study',points:14,at:'2026-11-23T08:00:00Z'},
    {id:'exercise',name:'骑车',categoryId:'exercise',points:19,at:'2026-11-24T08:00:00Z'}
  ];
  const before=JSON.stringify(state);
  for (const [text,args] of [
    ['近7天学习积分增长了吗',{categoryId:'study',days:7}],
    ['学习最近有进步吗',{categoryId:'study'}],['最近学习类积分',{categoryId:'study'}],
    ['分类统计',{}],['生活习惯类积分比前7天怎么样',{categoryId:'habits',days:7}]
  ]) {
    const result=await trends(args).chat(text,state,sampled);
    assert.equal(result.query.type,'category_trends',text); assert.deepEqual(types(result),[]); assert.equal(result.source,'model');
    assert.doesNotMatch(result.answer,/判断学习|具体表现|成绩提高/);
  }
  const last=await trends({categoryId:'study',period:'lastWeek'}).chat('上周学习得了多少分',state,sampled);
  assert.equal(last.data.from,'2026-11-16'); assert.equal(last.data.to,'2026-11-22');
  assert.equal(last.data.rows[0].points,8); assert.equal(last.data.rows[0].count,2);
  for (const text of ['学习和运动哪个涨得快','最近哪个分类的积分增长最多']) {
    const ranked=await trends({rankBy:'growth'}).chat(text,state,sampled);
    assert.deepEqual(ranked.data.rows.map(row=>row.categoryId),['exercise','study']);
    assert.match(ranked.answer,/增分最多的是运动，比上期多 19 分/);
    assert.match(ranked.answer,/学习 · 19 分（2 笔），上期 3 分（1 笔），多 16 分/);
  }
  assert.equal(JSON.stringify(state),before);
  state.points.at(-1).points=16;
  const tied=await trends({categoryIds:['study','exercise'],rankBy:'growth'}).chat('学习和运动哪个涨得快',state,sampled);
  assert.match(tied.answer,/并列增分最多的是学习、运动，比上期多 16 分/);
  const rank=await modelTool('read_category_trends',{categoryIds:['exercise','study'],rankGrowth:true}).chat('帮我核对这两项',state,sampled);
  assert.equal(rank.source,'model'); assert.match(rank.answer,/并列/);
});

test('explicit scores, draft category changes and template labels retain their original intent',async()=>{
  const state=seed();
  for (const input of ['学习加分3分','给孩子记一次学习加分，3分','今天学习加3积分']) {
    const result=await awardTool({name:'学习',points:3,categoryId:'study'}).chat(input,state,now);
    assert.deepEqual(result.action,{type:'points.add',payload:{name:'学习',points:3,categoryId:'study'}},input);
  }
  const rule=await ruleTool({name:'游泳',points:5,categoryId:'exercise'}).chat('新建常用行为，游泳，运动类，每次5分',state,now);
  assert.deepEqual(rule.action,{type:'pointItem.save',payload:{item:{name:'游泳',points:5,categoryId:'exercise'}}});
  const award=await awardTool({name:'读书',points:3,categoryId:'study'}).chat('读书加3分',state,now);
  const clear=await awardTool({name:'读书',points:3,categoryId:''}).chat('把这笔加分归到未分类',state,now,{draft:award});
  assert.deepEqual(clear.action.payload,{name:'读书',points:3,categoryId:''});
  const missing=await ask('你要修改哪笔加分？').chat('把这笔加分归到未分类',state,now);
  assert.equal(missing.kind,'clarify'); assert.match(missing.question,/哪笔加分/);
});
test('category reports keep the whole household label and a separately mentioned shorter label',async()=>{
  const state=seed();
  state.pointCategories.push({id:'together',name:'亲子学习',archived:false});
  state.points=[
    {id:'plain',name:'练字',categoryId:'study',points:2,at:now.toISOString()},
    {id:'both',name:'共读',categoryId:'together',points:13,at:now.toISOString()}
  ];
  for (const [text,args,expected] of [
    ['最近亲子学习类有多少积分？',{categoryId:'together'},[['亲子学习',13]]],
    ['最近学习和亲子学习分别多少分？',{categoryIds:['study','together']},[['学习',2],['亲子学习',13]]],
    ['亲子学习和学习这周分别多少分？',{categoryIds:['together','study'],period:'week'},[['亲子学习',13],['学习',2]]]
  ]) {
    const result=await trends(args).chat(text,state,now);
    assert.deepEqual(result.data?.rows.map(row=>[row.name,row.points]),expected,text);
  }
});

test('category reports respect the requested Shanghai day, calendar month and rolling length',async()=>{
  const sampled=new Date('2026-03-01T15:59:59Z'), state=seed();
  state.points=[
    ['2026-01-31T15:59:59Z',29],['2026-01-31T16:00:00Z',4],['2026-02-27T04:00:00Z',1],
    ['2026-02-28T15:59:59Z',7],['2026-02-28T16:00:00Z',5],['2026-03-01T16:00:00Z',101]
  ].map(([at,points],index)=>({id:'period-'+index,name:'练字',categoryId:'study',at,points}));
  for (const [phrase,period,from,to,points] of [
    ['今天',{period:'today'},'2026-03-01','2026-03-01',5],['昨天',{period:'yesterday'},'2026-02-28','2026-02-28',7],
    ['前天',{period:'dayBeforeYesterday'},'2026-02-27','2026-02-27',1],['本月',{period:'month'},'2026-03-01','2026-03-01',5],
    ['上个月',{period:'lastMonth'},'2026-02-01','2026-02-28',12],['近三十天',{days:30},'2026-01-31','2026-03-01',46],
    ['近30天',{days:30},'2026-01-31','2026-03-01',46],['上一周',{period:'lastWeek'},'2026-02-16','2026-02-22',0]
  ]) {
    const text=phrase+'学习类得了多少分？', result=await trends({categoryId:'study',...period}).chat(text,state,sampled);
    assert.deepEqual([result.data?.from,result.data?.to,result.data?.rows[0].points],[from,to,points],text);
    assert.match(result.answer,new RegExp(from+' 至 '+to),text);
  }
  for (const phrase of ['去年','2026年2月10日至2月18日','15号','上周三','上周末','昨天晚上','从上个月到今天','截至昨天','全部时间','近400天']) {
    const result=await ask('请确认要查询的时间。').chat(phrase+'学习类得了多少分？',state,sampled);
    assert.equal(result.kind,'clarify',phrase);
    assert.match(result.question,/时间|日期|时段|天数/,phrase);
  }
});

test('category rankings distinguish earned points, award count and change, including ties and empty periods',async()=>{
  const sampled=new Date('2026-03-01T12:00:00Z'), state=seed();
  state.points=[
    ['exercise',90,'2026-02-16'],['exercise',91,'2026-02-25'],
    ['study',7,'2026-02-15'],['study',2,'2026-02-25'],['study',2,'2026-02-26'],['study',1,'2026-02-27'],
    ['chores',13,'2026-02-28']
  ].map(([categoryId,points,date],index)=>({id:'rank-'+index,name:'行为'+index,categoryId,points,at:date+'T04:00:00Z'}));
  for (const [text,rankBy,id,heading] of [
    ['最近哪个分类获得的积分最多？','points','exercise',/积分最多的是运动.*91 分/],
    ['最近哪个分类的加分次数最多？','count','study',/次数最多的是学习.*3 笔/],
    ['最近哪个分类的积分增长最多？','growth','chores',/增分最多的是家务.*多 13 分/]
  ]) {
    const result=await trends({rankBy}).chat(text,state,sampled);
    assert.equal(result.data?.rows[0].categoryId,id,text);
    assert.match(result.answer,heading,text);
  }
  state.points.push({id:'tie',name:'整理',categoryId:'chores',points:78,at:'2026-02-26T04:00:00Z'});
  const tied=await trends({categoryIds:['study','exercise','chores'],rankBy:'points',period:'week'}).chat('本周学习、运动和家务哪个分类积分最多？',state,sampled);
  assert.match(tied.answer,/并列.*运动、家务.*91 分/);
  for (const rankBy of ['points','count','growth']) {
    const result=await modelTool('read_category_trends',{period:'today',categoryId:'study',rankBy}).chat('查一下这一项',state,sampled);
    assert.equal(result.kind,'answer',rankBy);
    assert.match(result.answer,/没有加分记录/,rankBy);
    assert.doesNotMatch(result.answer,/最多的是/,rankBy);
  }
});

test('category reports leave award commands and behavior ledger requests on their own paths',async()=>{
  let state=M.createEmptyFamily({childName:'小禾'},now);
  state=M.apply(state,{id:'by-name',type:'points.add',name:'运动',categoryId:'study',points:5},now,'Asia/Shanghai');
  state=M.apply(state,{id:'by-category',type:'points.add',name:'跳绳',categoryId:'exercise',points:19},now,'Asia/Shanghai');
  for (const text of ['查看最近7天运动的积分流水','查看最近7天运动的加分明细']) {
    const ledger=await ledgerTool({behavior:'运动',days:7}).chat(text,state,now);
    assert.equal(ledger.query?.type,'ledger',text);
    assert.deepEqual(ledger.data?.rows.map(row=>[row.name,row.points]),[['运动',5]],text);
  }
  const details=await ledgerTool({categoryId:'exercise',days:7}).chat('列出最近七天运动类的加分明细',state,now);
  assert.equal(details.query?.type,'ledger');
  assert.deepEqual(details.data?.rows.map(row=>[row.name,row.points]),[['跳绳',19]]);
  assert.match(details.answer,/运动.*19 分/);
  for (const text of ['今天帮我记一笔学习加分，分值是3','今天给学习加些积分','今天按运动加分']) {
    const award=await modelTool('draft_award',{name:'练字',points:3}).chat(text,state,now);
    assert.equal(award.action?.type,'points.add',text);
    assert.equal(award.action.payload.points,3);
  }
});

test('single-category ledger lists only matching awards by Shanghai date, including old uncategorized awards and archived names',async()=>{
  const sampled=new Date('2026-03-01T16:00:00Z');
  let state=M.createEmptyFamily({childName:'小禾'},sampled);
  const act=(action,at=sampled)=>{state=M.apply(state,action,at,'Asia/Shanghai');};
  act({id:'c',type:'pointCategory.save',category:{name:'亲子学习'}});
  const together=state.pointCategories.at(-1).id;
  act({id:'old',type:'points.add',name:'寒假共读',categoryId:together,points:4},'2026-01-06T04:00:00Z');
  act({id:'s1',type:'points.add',name:'亲子学习',categoryId:'study',points:5},'2026-03-01T15:59:58Z');
  act({id:'s2',type:'points.add',name:'共读',categoryId:together,points:19},'2026-03-01T15:59:59Z');
  act({id:'s3',type:'points.add',name:'新的一天',categoryId:together,points:31});
  act({id:'legacy',type:'points.add',name:'旧记录',points:7},'2026-03-01T15:59:57Z');
  act({id:'clear',type:'points.add',name:'特意留空',categoryId:'',points:2},'2026-03-01T15:59:56Z');
  assert.equal(Object.hasOwn(state.points.find(row=>row.name==='旧记录'),'categoryId'),false);
  act({id:'gift',type:'reward.save',reward:{name:'亲子学习',points:2,category:'daily'}},'2026-03-01T15:59:57Z');
  act({id:'spend',type:'reward.redeem',rewardId:state.rewards.at(-1).id},'2026-03-01T15:59:58Z');
  act({id:'archive',type:'pointCategory.save',category:{id:together,archived:true}});
  const before=JSON.stringify(state);
  const yesterday=await ledgerTool({categoryId:together,period:'yesterday'}).chat('昨天亲子学习类的积分流水',state,sampled);
  assert.equal(yesterday.query?.categoryId,together);
  assert.deepEqual([yesterday.data.from,yesterday.data.to,yesterday.data.earned,yesterday.data.total],['2026-03-01','2026-03-01',19,1]);
  assert.deepEqual(yesterday.data.rows.map(row=>[row.name,row.kind,row.points]),[['共读','award',19]]);
  const uncategorized=await ledgerTool({categoryId:'',period:'yesterday'}).chat('昨天未分类有哪些加分记录？',state,sampled);
  assert.deepEqual(uncategorized.data?.rows.map(row=>[row.name,row.points]),[['旧记录',7],['特意留空',2]]);
  assert.ok(uncategorized.data.spent===0);
  const latest=await ledgerTool({categoryId:'',period:'yesterday',limit:1}).chat('列出昨天未分类的最新一笔记录',state,sampled);
  assert.deepEqual([latest.data.rows[0].name,latest.data.rows.length,latest.data.total,latest.data.earned],['旧记录',1,2,9]);
  const history=await ledgerTool({categoryId:together,period:'all',limit:5}).chat('最新五笔亲子学习类加分记录',state,sampled);
  assert.deepEqual(history.data?.rows.map(row=>row.name),['新的一天','共读','寒假共读']);
  const model=await modelTool('read_ledger',{categoryId:together,period:'yesterday'}).chat('查一下明细',state,sampled);
  assert.deepEqual(model.data.rows,yesterday.data.rows);
  const missing=await modelTool('read_ledger',{categoryId:'not-in-this-family'}).chat('查一下明细',state,sampled);
  assert.equal(missing.kind,'clarify');
  assert.equal(JSON.stringify(state),before);
});

test('model: a homophone in an award keeps the behavior and score without awarding ordinary portions',async()=>{
  const state=seed();
  state.pointItems.push({id:'water-plants',name:'照看薄荷',points:5,enabled:true});
  state.pointItems.push({id:'disabled-plants',name:'照看罗勒',points:5,enabled:false});
  const before=JSON.stringify(state);
  for (const [input,name,points,categoryId] of [
    ['自己刷牙加一份','自己刷牙',1,'habits'],
    ['自己刷牙加一分','自己刷牙',1,'habits'],
    ['自己睡觉加一份','自己睡觉',1],
    ['自己睡觉，加 １ 份！','自己睡觉',1],
    ['照看薄荷，加 2 份。','照看薄荷',2],
    ['照看薄荷，加２份！','照看薄荷',2]
  ]) {
    const result=await awardTool({name,points,categoryId}).chat(input,state,now);
    assert.deepEqual(result.action,{type:'points.add',payload:{name,points,...(categoryId?{categoryId}:{})}},input);
  }
  for (const input of ['早餐再加一份','给我一份早餐','刷牙杯加一份','不要给自己刷牙加一份',
    '照看罗勒加一份','自己睡觉加一份早餐','自己睡觉加一份吗？','自己睡觉不加一份',
    '自己睡觉加一份，刷牙加二份','早餐+1份']) {
    assert.ok(!types(await ask('请确认是否要加分。').chat(input,state,now)).includes('points.add'),input);
  }
  assert.equal(JSON.stringify(state),before);
});

test('model: a single positive award sign preserves the behavior as an uncommitted draft',async()=>{
  const state=seed(),before=JSON.stringify(state);
  for (const [input,name,points,categoryId] of [
    ['自己睡觉+1分','自己睡觉',1],
    ['自己睡觉 ＋ １ 分。','自己睡觉',1],
    ['自己睡觉，+ 1 分！','自己睡觉',1],
    ['行为：自己睡觉，＋１分。','自己睡觉',1],
    ['自己刷牙+一分','自己刷牙',1,'habits'],
    ['整理书包 + ２ 分!','整理书包',2,'habits'],
    ['自己睡觉加１分。','自己睡觉',1],
    ['主动帮助别人+1分','主动帮助别人',1],
    ['主动请教问题+1分','主动请教问题',1],
    ['没有挑食+1分','没有挑食',1],
    ['不用提醒就自己刷牙+1分','不用提醒就自己刷牙',1,'habits'],
    ['独立阅读20分钟+1分','独立阅读20分钟',1,'study']
  ]) {
    const result=await awardTool({name,points,categoryId}).chat(input,state,now);
    assert.equal(result.kind,'action',input+': '+JSON.stringify(result));
    assert.deepEqual(result.action,{type:'points.add',payload:{name,points,...(categoryId?{categoryId}:{})}},input);
    assert.equal(result.source,'model');
    assert.equal(result.mode,'connected');
  }
  assert.equal(JSON.stringify(state),before,'the assistant only prepares an editable draft');
});

test('model: positive award notation does not turn questions, negations or calculations into awards',async()=>{
  const state=seed(),before=JSON.stringify(state);
  for (const input of [
    '+1分','35+100等于多少','35+100分','自己睡觉+1+2分','自己睡觉+-1分','自己睡觉＋－１分',
    '自己睡觉+1.5分','自己睡觉＋１．５分','自己睡觉+1分，刷牙+2分','自己睡觉+1分还是+2分',
    '自己睡觉+1分钟','自己睡觉加一份钟','自己睡觉+1分吗？','自己睡觉+1分？',
    '不要给自己睡觉+1分','自己睡觉别+1分','别给自己睡觉＋１分','自己睡觉-1分',
    '自己睡觉+1分，1+2等于几','没有自己睡觉+1分','不想给自己睡觉+1分',
    '自己睡觉无需+1分','查询自己睡觉+1分','查看自己睡觉+1分','如果自己睡觉+1分',
    '三十五+一百分','查一下自己睡觉+1分','自己睡觉不需要+1分','自己睡觉不用+1分',
    '不用给自己睡觉+1分','不需要给自己睡觉+1分','请问自己睡觉+1分',
    '自己睡觉没必要+1分','没必要给自己睡觉+1分'
  ]) {
    assert.ok(!types(await ask('请说明希望如何处理。').chat(input,state,now)).includes('points.add'),input);
  }
  assert.equal(JSON.stringify(state),before);
});

test('model: plus signs in reminder text keep the existing reminder route',async()=>{
  const state=seed(),before=JSON.stringify(state);
  const result=await modelTool('draft_reminder',{title:'做1+1练习题',date:'2026-11-23',time:'07:00',type:'task',note:'',remindDays:0}).chat('明天七点提醒做1+1练习题',state,now);
  assert.equal(result.kind,'action',JSON.stringify(result));
  assert.deepEqual(result.action,{type:'task.save',payload:{task:{type:'task',title:'做1+1练习题',date:'2026-11-23',time:'07:00',note:'',remindDays:0}}});
  assert.equal(JSON.stringify(state),before);
});

test('model: reminder titles containing award notation keep the existing reminder route',async()=>{
  const state=seed(),before=JSON.stringify(state);
  for (const title of ['自己睡觉+1分','自己睡觉＋１分']) {
    const result=await modelTool('draft_reminder',{title,date:'2026-11-23',time:'07:00',type:'task',note:'',remindDays:0}).chat('明天七点提醒'+title,state,now);
    assert.equal(result.kind,'action',JSON.stringify(result));
    assert.deepEqual(result.action,{type:'task.save',payload:{task:{type:'task',title,date:'2026-11-23',time:'07:00',note:'',remindDays:0}}});
  }
  assert.equal(JSON.stringify(state),before);
});

test('model: conversational queries and calculations with award notation never become awards',async()=>{
  const state=seed(),before=JSON.stringify(state);
  for (const input of [
    '我想查询自己睡觉+1分','我想查一下自己睡觉+1分','能帮我查一下自己睡觉+1分',
    '请你帮我查一下自己睡觉+1分',
    '算一下35+100分','计算35+100分','请帮我算一算３５＋１００分'
  ]) {
    assert.equal((await ask('请确认查询或计算的内容。').chat(input,state,now)).kind,'clarify',input);
  }
  assert.equal(JSON.stringify(state),before);
});

test('model: negated operations and unfinished behaviors with award notation require clarification',async()=>{
  const state=seed(),before=JSON.stringify(state);
  for (const input of [
    '自己睡觉不要再+1分','不要再给自己睡觉+1分','请不要再给自己睡觉+1分',
    '先不要给自己睡觉+1分','自己睡觉不再+1分','没有按时睡觉+1分','没有独立完成作业+1分'
  ]) {
    assert.equal((await ask('还需要我帮忙做什么吗？').chat(input,state,now)).kind,'clarify',input);
  }
  assert.equal(JSON.stringify(state),before);
});

test('model: enabled positive-habit templates keep their negated names in award notation',async()=>{
  const state=seed();
  state.pointItems.push({id:'no-temper',name:'没发脾气',points:5,enabled:true});
  const before=JSON.stringify(state);
  const result=await awardTool({name:'没发脾气',points:2}).chat('没发脾气+2分',state,now);
  assert.equal(result.kind,'action',JSON.stringify(result));
  assert.deepEqual(result.action,{type:'points.add',payload:{name:'没发脾气',points:2}});
  assert.equal(JSON.stringify(state),before);
});
test('model: unspecified reasons never overwrite a manually completed award form',async()=>{
  for (const [text,name] of [['今天独立阅读加5分','独立阅读'],['行为：阅读，加5分','阅读'],['自主阅读，加5分','自主阅读']]) {
    const result=await awardTool({name,points:5}).chat(text,seed(),now,{context:{form:'points',view:'points'}});
    assert.equal(result.kind,'action',JSON.stringify(result));
    assert.equal(Object.hasOwn(result.action.payload,'reason'),false);
    const manuallyFilled={name:'手填行为',points:3,reason:'自己选了一本书'};
    assert.equal({...manuallyFilled,...result.action.payload}.reason,'自己选了一本书');
  }
  const explicit=await awardTool({name:'阅读',points:5,reason:'自己选了一本书'}).chat('行为：阅读，原因：自己选了一本书，加5分',seed(),now);
  assert.equal(explicit.action.payload.reason,'自己选了一本书');
});
test('model: incomplete rules retain known fields and accept a later score',async()=>{
  const state=seed(),draft=await ruleTool({name:'每天阅读20分钟',categoryId:'study'}).chat('每天阅读20分钟',state,now);
  assert.equal(draft.kind,'form'); assert.deepEqual(draft.fields,{name:'每天阅读20分钟',categoryId:'study'});
  const next=await ruleTool({name:'每天阅读20分钟',points:5,categoryId:'study'}).chat('5分',state,now,{draft,messages:[{role:'user',text:'每天阅读20分钟'}]});
  assert.equal(next.action.type,'pointItem.save'); assert.equal(next.action.payload.item.points,5);
  assert.equal(next.action.payload.item.name,'每天阅读20分钟');
});
test('model: the latest correction switches between rule and award without borrowing a preset reason',async()=>{
  const state=seed();
  const rule=await ruleTool({name:'独立阅读',points:5}).chat('每天独立阅读，每次5分',state,now);
  const once=await awardTool({name:'独立阅读',points:8}).chat('不是规则，只给这次，改成8分',state,now,{draft:rule});
  assert.equal(once.action.type,'points.add'); assert.equal(once.action.payload.points,8); assert.equal(once.action.payload.reason,undefined);
  const recurring=await ruleTool({name:'独立阅读',points:6}).chat('不是这次，是以后每次，改成6分',state,now,{draft:once});
  assert.equal(recurring.action.type,'pointItem.save'); assert.equal(recurring.action.payload.item.points,6);
});
test('model: rule edits require a unique current entity and keep untouched fields',async()=>{
  const state=seed(),before=JSON.stringify(state);
  const result=await ruleTool({id:'point-reading',points:8}).chat('把自主阅读改成每次8分',state,now);
  assert.equal(result.action.payload.item.id,'point-reading'); assert.equal(result.action.payload.item.points,8);
  const saved=M.apply(state,{id:'edit-rule',type:result.action.type,...result.action.payload},now);
  assert.equal(saved.pointItems.find(item=>item.id==='point-reading').reason,state.pointItems[0].reason);
  assert.equal(saved.pointItems.find(item=>item.id==='point-reading').points,8);
  state.pointItems.push({...state.pointItems[0],id:'duplicate-reading'});
  assert.equal((await modelTool('ask_clarification',{question:'你要修改哪个自主阅读？'},({context})=>assert.deepEqual(context.pointItems,[])).chat('把自主阅读改成每次8分',state,now)).kind,'clarify');
  state.pointItems.pop(); assert.equal(JSON.stringify(state),before);
});
test('model: selected rule and reminder edits work with short corrections',async()=>{
  const state=seed();
  const rule=await ruleTool({id:'point-reading',points:8}).chat('分值改为8分',state,now,{context:{form:'pointItem',targetId:'point-reading'}});
  assert.equal(rule.action.payload.item.id,'point-reading'); assert.equal(rule.action.payload.item.points,8);
  const reminder=await modelTool('draft_reminder',{id:'task-bag',date:'2026-11-23',time:'08:00'}).chat('改到明天八点',state,now,{context:{form:'task',view:'reminders',targetId:'task-bag'}});
  assert.equal(reminder.action.payload.task.id,'task-bag'); assert.equal(reminder.action.payload.task.date,'2026-11-23');
  assert.equal(reminder.action.payload.task.time,'08:00');
});
test('model: balance, ledger, week, rules, requests and settings are deterministic live queries',async()=>{
  const state=M.apply(seed(),{id:'pet-spend',type:'pet.buy',itemId:'snack',quantity:1,expectedPoints:3},now),before=JSON.stringify(state);
  const balance=await modelTool('read_balance').chat('积分余额',state,now);
  const ledger=await ledgerTool({}).chat('查看积分流水',state,now);
  const week=await modelTool('read_week_summary',{period:'last7'}).chat('查看七日小结',state,now);
  assert.equal(balance.data.available,85); assert.equal(ledger.data.rows.find(row=>row.kind==='partner').points,-3); assert.equal(week.data.available,85);
  assert.equal((await modelTool('read_rules').chat('有哪些常用行为规则',state,now)).query.type,'rules');
  assert.equal((await modelTool('read_requests').chat('看看兑换申请记录',state,now)).data.rows.length,0);
  assert.equal((await modelTool('read_family_settings').chat('查看家庭积分设置',state,now)).data.monthEndDays,3);
  assert.equal(JSON.stringify(state),before);
});

test('points.add with itemId and omitted categoryId reflects active or archived template category across tools and assistant.js',async()=>{
  const A=require('../assistant.js');
  const T=require('../assistant-tools.cjs');
  const state=seed();
  state.pointCategories=[...M.pointCategories(state),{id:'stage',name:'舞台表达',archived:false},{id:'old',name:'旧活动',archived:true}];
  state.pointItems.push(
    {id:'story-active',name:'讲故事',points:4,enabled:true,categoryId:'stage'},
    {id:'story-archived',name:'旧台词',points:3,enabled:true,categoryId:'old'}
  );
  const before=JSON.stringify(state);
  const activeDraft=await awardTool({itemId:'story-active'}).chat('按讲故事加分',state,now);
  assert.match(activeDraft.summary,/舞台表达/);
  assert.doesNotMatch(activeDraft.summary,/未分类/);
  const activeLegacy=A.normalize({kind:'action',action:{type:'points.add',payload:{itemId:'story-active'}}},state,now);
  assert.match(activeLegacy.summary,/舞台表达/);
  assert.doesNotMatch(activeLegacy.summary,/未分类/);
  assert.equal(M.apply(state,{id:'confirm-active',type:'points.add',...activeDraft.action.payload},now,T.ZONE).points.at(-1).categoryId,'stage');

  const archivedDraft=await awardTool({itemId:'story-archived'}).chat('按旧台词加分',state,now);
  assert.match(archivedDraft.summary,/原分类已归档，请重选分类/);
  assert.doesNotMatch(archivedDraft.summary,/未分类/);
  const archivedLegacy=A.normalize({kind:'action',action:{type:'points.add',payload:{itemId:'story-archived'}}},state,now);
  assert.match(archivedLegacy.summary,/原分类已归档，请重选分类/);
  assert.doesNotMatch(archivedLegacy.summary,/未分类/);

  const overrideClear=await awardTool({itemId:'story-archived',categoryId:''}).chat('按旧台词加分，这次未分类',state,now);
  assert.match(overrideClear.summary,/未分类/);
  assert.doesNotMatch(overrideClear.summary,/已归档/);
  assert.equal(JSON.stringify(state),before);
});

test('read_category_trends matches categoryName case-insensitively and defers newly created category names with after',async()=>{
  const T=require('../assistant-tools.cjs');
  let state=M.apply(seed(),{id:'cat-music',type:'pointCategory.save',category:{name:'Music'}},now,T.ZONE);
  const musicId=state.pointCategories.at(-1).id;
  state=M.apply(state,{id:'award-music',type:'points.add',name:'练琴',points:6,categoryId:musicId},now,T.ZONE);
  const matched=await trends({categoryName:'music',period:'week'}).chat('Music这周多少分',state,now);
  assert.equal(matched.kind,'answer');
  assert.equal(matched.data.rows[0].categoryId,musicId);
  assert.equal(matched.data.rows[0].points,6);

  const empty=seed();
  const award=T.executeTool('draft_award',{name:'弹钢琴',points:5,newCategoryName:'Piano'},empty,now);
  const deferred=T.executeTool('read_category_trends',{categoryName:'piano',period:'week',after:[0]},empty,now);
  assert.equal(deferred.kind,'answer');
  assert.equal(deferred.deferred,true);
  assert.deepEqual(deferred.after,[0]);
  const plan=T.joinSteps([award,deferred]);
  assert.equal(plan.steps[1].deferred,true);
  const booked=M.apply(empty,{id:'create-piano',type:'points.add',...award.action.payload},now,T.ZONE);
  const resolved=T.resolveFollowup(plan,booked,now,{committedIndexes:[0]});
  assert.equal(resolved.steps[1].deferred,false);
  assert.equal(resolved.steps[1].kind,'answer');
  assert.equal(resolved.steps[1].data.rows[0].name,'Piano');
  assert.equal(resolved.steps[1].data.rows[0].points,5);

  // Invalid combinations still reject immediately even when after is present.
  assert.equal(T.executeTool('read_category_trends',{categoryName:'Piano',days:7,period:'week',after:[0]},empty,now).kind,'clarify');
  assert.equal(T.executeTool('read_category_trends',{categoryName:'   ',after:[0]},empty,now).kind,'clarify');
  assert.equal(T.executeTool('read_category_trends',{categoryName:'Piano',categoryId:'study',after:[0]},empty,now).kind,'clarify');
});

test('app.js card controls, draft presentation and confirm apply stay consistent for itemId with omitted categoryId',()=>{
  const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
  const T=require('../assistant-tools.cjs');
  const Home=require('../home-points.js');
  let chatConfig, enter, state=seed();
  state.pointCategories=[...M.pointCategories(state),{id:'stage',name:'舞台表达',archived:false},{id:'old',name:'旧活动',archived:true}];
  state.pointItems.push(
    {id:'story-active',name:'讲故事',points:4,enabled:true,categoryId:'stage'},
    {id:'story-archived',name:'旧台词',points:3,enabled:true,categoryId:'old'}
  );
  const elements=new Map();
  const makeEl=(id='')=>({id,innerHTML:'',textContent:'',className:'',style:{},scrollTop:0,hidden:false,disabled:false,attributes:{},children:[],
    getAttribute(k){return this.attributes[k]||null;},setAttribute(k,v){this.attributes[k]=v;},removeAttribute(k){delete this.attributes[k];},
    focus(){},querySelector:()=>null,querySelectorAll:()=>[],classList:{add(){},remove(){},toggle(){}},
    appendChild(n){this.children.push(n);},removeChild(){},contains:()=>false,getClientRects:()=>[]});
  for (const id of ['app','toast','main','sheet-title','parent-error','form-error']) elements.set(id,makeEl(id));
  const docListeners={}, doc={hidden:false,body:makeEl('body'),documentElement:{style:{setProperty(){}},classList:{toggle(){}}},activeElement:null,
    addEventListener(name,fn){(docListeners[name]||(docListeners[name]=[])).push(fn);},getElementById:id=>elements.get(id)||null,querySelector:()=>null,querySelectorAll:()=>[],createElement:()=>makeEl()};
  const submittedActions=[];
  const win={__TTJF_SAAS__:true,FamilyModel:M,FamilyHomePoints:Home,innerWidth:390,innerHeight:844,
    performance:{now:()=>0},localStorage:{getItem:()=>null,setItem(){},removeItem(){}},
    location:{protocol:'https:',hash:'',pathname:'/',search:''},history:{replaceState(){}},
    addEventListener(){},requestAnimationFrame(){},matchMedia:()=>({matches:false}),getComputedStyle:()=>({getPropertyValue:()=>''}),
    FamilySaas:{ready:()=>true,owns:()=>true,isOwner:()=>true,deviceRole:()=>'parent',capture:()=>({}),current:()=>true,track:()=>()=>{},
      request(method,url,body,cb){
        if (url==='/api/action') submittedActions.push(body);
      },
      start(opts){enter=opts.enter;}},
    FamilyAssistantPanel:{init(cfg){chatConfig=cfg;},isOpen:()=>false,open(){}}};
  const ctx={window:win,document:doc,location:win.location,localStorage:win.localStorage,Date,console,setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){}};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.resolve(__dirname,'..','app.js'),'utf8'),ctx);
  enter({state:structuredClone(state),revision:1,familyDay:'2026-11-22',serverNow:now.toISOString(),deviceRole:'parent',parent:{configured:false,method:null}});

  const copy=value=>JSON.parse(JSON.stringify(value));
  const activeCard=T.executeTool('draft_award',{itemId:'story-active'},state,now);
  assert.deepEqual(copy(chatConfig.cardControls(activeCard)),{category:true,confirm:'记入「舞台表达」并加 4 分'});
  const uncatCard=T.executeTool('draft_award',{itemId:'story-active',categoryId:''},state,now);
  assert.deepEqual(copy(chatConfig.cardControls(uncatCard)),{category:true,confirm:'按未分类加 4 分'});

  const archivedCard=T.executeTool('draft_award',{itemId:'story-archived'},state,now);
  assert.deepEqual(copy(chatConfig.cardControls(archivedCard)),{category:true});
  // Existing summary with archived notice is not duplicated; stale summary before archive gets annotated.
  assert.equal(chatConfig.presentDraft(archivedCard).summary,archivedCard.summary);
  const preArchiveCard={kind:'action',title:'确认本次加分',summary:'旧台词 · +3 分 · 旧活动',action:{type:'points.add',payload:{itemId:'story-archived'}}};
  const presented=chatConfig.presentDraft(preArchiveCard);
  assert.match(presented.summary,/原分类已归档/);
  assert.deepEqual(copy(chatConfig.cardControls(presented)),{category:true});

  // Opening archived-category card via category mode keeps categorySource='unresolved' without blank newCategoryName.
  const draft={generation:'g',turnId:'t',sourceRevision:1,familyDay:'2026-11-22',actions:[{index:0,type:'points.add',status:'pending',actionId:'act-1'}]};
  assert.equal(chatConfig.applyResult(archivedCard,{draft,index:0,mode:'category'}),true);
  const ui=win.FamilyDemo.getUI();
  assert.equal(ui.form,'points');
  assert.equal(ui.authPhase,'confirm');
  assert.match(elements.get('app').innerHTML,/value="@choose" selected/);
  assert.match(elements.get('app').innerHTML,/name="newCategoryName"[^>]*disabled/);
  // Close parent confirm dialog and form, then verify whitespace suggestedCategoryName stays unclassified without opening @new.
  for (const act of ['parent-cancel','form-close']) {
    const btn=makeEl();btn.attributes['data-action']=act;
    docListeners.click.forEach(fn=>fn({target:btn,preventDefault(){}}));
  }
  const blankSuggestion={kind:'action',suggestedCategoryName:'   ',action:{type:'points.add',payload:{name:'读书',points:3,categoryId:''}}};
  assert.deepEqual(copy(chatConfig.cardControls(blankSuggestion)),{category:true,confirm:'按未分类加 3 分'});
  assert.equal(chatConfig.applyResult(blankSuggestion,{draft,index:0,mode:'confirm'}),true);
  assert.equal(submittedActions.length,1);
  assert.equal(submittedActions[0].action.categoryId,'');
  assert.equal(submittedActions[0].action.newCategoryName,undefined);
  assert.equal(elements.get('form-error').textContent,'');
});
