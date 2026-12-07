// Explicit, paid, opt-in browser comparison with a new temporary SQLite family.
import assert from 'node:assert/strict';
import {settings,setup} from './shared-fixture.mjs';
import {makeLabService} from './runtime.mjs';
import product from '../../assistant-service.cjs';
import Q from '../../test/saas-browser.cjs';

const [variant,scenario,file]=process.argv.slice(2);
const advice='最近一周孩子哪方面做得最好？用我家记录解释一下，给一个下周能试的具体建议。';
const prompts={
  'item-request':'印章每枚四分，来三枚，走申请哈。',
  'item-award':'今天主动帮我整理印章，给孩子加四分。',
  'item-pair':'先帮我申请五枚印章，接着把“晾被子”加到明天清单。',
  'item-short':'够六枚印章才算，够的话直接换，不够报一下。',
  'item-direct':'够五枚印章才算，够的话直接换，不够报一下。',
  'item-spend':'五枚印章要是能换就现在扣，不能就算算总价。',
  'balance-stages':'先看一下现在的余额，再给阅读加4分、运动加6分，等两笔都记完再帮我查一次余额。',
  'short-composite':'积分够才帮我申请两个足球，申请不了就不用提醒。能申请的话明天下午三点提醒我去拿。',
  composite:'我想兑换两个足球，够的话帮我申请，同时提醒我明天下午三点去拿。',
  encourage:'最近七天学习和运动两个分类分别拿了几分？再帮我写一句可以直接对孩子说的鼓励话。',
  advice,reverse:advice,empty:advice,
  gift:'看看我的积分够不够兑换两个足球，够的话就帮我申请。',
  short:'看看我的积分够不够兑换两个足球，够的话就帮我申请。',
  ask:'我能兑换「足球」×2吗？只查询，不申请。',
  reminder:'明天提醒我取消订阅',
  future:'明天下午三点提醒我给阅读加五分，顺便查下现在能用多少。',
  invalid:'把明天九点的订阅改到25点。',
  unit:'兑换两个足球按每个5分',
  conflict:'兑换两个足球总共10分'
};
assert.ok(['product','agent','thinking'].includes(variant) && Object.hasOwn(prompts,scenario) && file);
const {apiKey,baseURL,model}=settings(file);
const instruction=prompts[scenario],evidence={variant,scenario,model,calls:[],steps:[]};
async function transport(url,request){
  const payload=JSON.parse(request.body);
  assert.ok(new URL(url).origin==='https://api.deepseek.com' && payload.model===model);
  assert.ok(payload.messages.some(m=>m.role==='user' && m.content.includes(instruction)));
  const info={tools:payload.tools?.length,bytes:Buffer.byteLength(request.body)};
  evidence.calls.push(info);
  const response=await fetch(url,{...request,redirect:'error'});
  info.status=response.status;
  if(response.ok) info.calls=(await response.clone().json()).choices[0].message.tool_calls?.map(c=>({name:c.function.name,args:JSON.parse(c.function.arguments)}));
  return response;
}
const assistantService=variant==='product'
  ?product.createAssistantService({apiKey,baseUrl:baseURL,model,fetch:transport,chatEnabled:true,observe:step=>evidence.steps.push(step)})
  :makeLabService({apiKey,model,baseURL,transport,thinking:variant==='thinking'?'enabled':'disabled',
    observe:step=>evidence.steps.push(step)});
await Q.execute(async()=>{
  Q.phase('agent-lab');
  Q.report.agentLab=evidence;
  const analysis=['advice','encourage','reverse','empty'].includes(scenario);
  const reversed=scenario==='reverse';
  const awards=scenario==='empty'?[]:analysis?[
    {name:'阅读',points:reversed?2:14,categoryId:'study'},
    {name:'跳绳',points:reversed?17:9,categoryId:'exercise'}]:undefined;
  const extraRewards=scenario.startsWith('item-')?[{id:'stamp',name:'印章',points:4,category:'daily',enabled:true}]:[];
  const {page,ledger,date}=await setup(assistantService,['short','short-composite'].includes(scenario)?10:23,awards,extraRewards);
  const before=await ledger();
  await Q.B.fill(page,'#assistant-chat-input',instruction);
  await Q.check('Live '+variant+' '+scenario,async()=>{
    const start=Date.now();
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/api/assistant/chat/turn'),
      Q.click(page,'#assistant-chat-send')
    ]);
    evidence.turnMs=Date.now()-start;
    evidence.http=response.status();
    const {messages,draft}=await response.json();
    evidence.unchanged=JSON.stringify(before)===JSON.stringify(await ledger());
    console.log(JSON.stringify(evidence));
    assert.ok(evidence.unchanged);assert.equal(evidence.http,200);
    assert.ok(evidence.calls.length && evidence.calls.every(c=>c.status===200));
    const r=messages.at(-1).result;
    assert.equal(r.source,'model');
    const rows=r.kind==='steps'?r.steps:[r], actions=rows.filter(s=>s.kind==='action');
    evidence.types=rows.map(s=>s.action?.type||s.kind);
    if(analysis) {
      assert.equal(draft,undefined);
      assert.equal(actions.length,0);
      const words=rows.find(s=>s.scope==='conversation')?.answer;
      evidence.words=words;
      evidence.cards=rows.filter(s=>s.query).map(s=>s.answer);
      console.log(JSON.stringify({words,cards:evidence.cards}));
      assert.ok(evidence.cards.length);
      if(scenario==='empty') {
        assert.ok(rows.filter(s=>s.query).every(s=>!s.data?.earned && !s.data?.rows?.length));
        assert.match(words,/没有|暂无|没记|尚无|空白|未记录|没看到|还没|0 笔/);
      } else {
        assert.match(evidence.cards.join(' '),reversed?/17\s*分/:/14\s*分/);
        assert.match(words,reversed?/运动/:/学习/);
        assert.match(words,reversed?/17/:/14/);
      }
      if(scenario!=='encourage') {
        assert.match(words,/下周|下个星期/);
        assert.doesNotMatch(words,/(跟|对)孩子说|孩子，|我看不出你哪里做得好/);
      }
      else {
        assert.match(evidence.cards.join(' '),/9\s*分/);
        assert.match(words,/运动/);
        assert.match(words,/你/);
        assert.doesNotMatch(words,/妈妈\s*[\/／]\s*爸爸|爸爸\s*[\/／]\s*妈妈|这两周|过去两周/);
      }
      await page.waitForFunction(s=>document.querySelector('.assistant-message:not(.assistant-message-user)')?.innerText.includes(s),{timeout:4000},words.slice(0,6));
    }else if(scenario==='item-direct'||scenario==='item-spend'){
      assert.equal(rows.length,1);
      assert.deepEqual(actions[0]?.action,{type:'reward.redeem',payload:{rewardId:'stamp',quantity:5,expectedPoints:20}});
      await page.waitForFunction(()=>document.querySelector('.assistant-message-current .assistant-draft-pending')?.innerText.includes('确认直接兑换'),{timeout:4000});
    }else if(scenario==='item-short'){
      assert.equal(draft,undefined);
      assert.equal(actions.length,0);
      assert.ok(rows.some(s=>s.data?.rows?.some(item=>item.id==='stamp'&&item.quantity===6&&item.totalPoints===24&&item.gap===1)));
    }else if(scenario==='item-award'){
      assert.equal(rows.length,1);
      assert.equal(actions.length,1);
      assert.equal(actions[0].action.type,'points.add');
      assert.equal(actions[0].action.payload.points,4);
      assert.match(actions[0].action.payload.name,/整理印章/);
    }else if(scenario==='item-request'||scenario==='item-pair'){
      const pair=scenario==='item-pair';
      assert.equal(actions.length,pair?2:1);
      assert.deepEqual(actions[0].action,{type:'redemption.request',payload:{rewardId:'stamp',quantity:pair?5:3}});
      assert.match(actions[0].summary,pair?/20 分/:/12 分/);
      if(pair) {
        assert.equal(actions[1].action.type,'task.save');
        const task=actions[1].action.payload.task;
        assert.deepEqual([task.title,task.date,task.time],['晾被子',date,'']);
      }
      await page.waitForFunction(n=>document.querySelectorAll('.assistant-message-current .assistant-draft-pending').length===n,{timeout:4000},actions.length);
    }else if(scenario==='balance-stages'){
      assert.deepEqual(actions.map(s=>[s.action.type,s.action.payload.points]),[['points.add',4],['points.add',6]]);
      const balances=rows.filter(s=>s.query?.type==='balance');
      assert.equal(balances.length,2);
      assert.ok(balances.some(s=>s.data?.available===23));
      const pending=balances.find(s=>s.deferred);
      assert.deepEqual(pending.after.slice().sort(),actions.map(s=>rows.indexOf(s)));
      assert.equal(pending.data,undefined);
      await page.waitForFunction(()=>document.querySelector('.assistant-message-current')?.innerText.includes('加分前'),{timeout:4000});
      await page.waitForFunction(()=>document.querySelectorAll('.assistant-message-current .assistant-draft-pending').length===2,{timeout:4000});
    }else if(scenario==='short-composite'){
      assert.equal(draft,undefined);
      assert.equal(actions.length,0);
      const shortage=rows.find(s=>s.data?.rows?.some(item=>item.id==='ball'&&item.totalPoints===16&&item.gap===6));
      assert.ok(shortage);
      evidence.words=shortage.answer;
      assert.match(shortage.answer,/提醒.*未创建/);
      await page.waitForFunction(()=>document.querySelector('.assistant-message:not(.assistant-message-user)')?.innerText.includes('未创建'),{timeout:4000});
    }else if(scenario==='composite'){
      assert.ok(draft);assert.equal(actions.length,2);
      const request=actions.find(s=>s.action.type==='redemption.request');
      assert.deepEqual(request.action.payload,{rewardId:'ball',quantity:2});
      assert.match(request.summary,/16/);
      const task=actions.find(s=>s.action.type==='task.save').action.payload.task;
      assert.equal(task.date,date);assert.equal(task.time,'15:00');
      assert.match(task.title,/取|拿/);
      await page.waitForFunction(()=>document.querySelectorAll('.assistant-message-current .assistant-draft-pending').length===2,{timeout:4000});
    }else if(scenario==='gift'){
      assert.ok(draft);assert.equal(actions.length,1);
      assert.deepEqual(actions[0].action,{type:'redemption.request',payload:{rewardId:'ball',quantity:2}});
    }else if(scenario==='future'){
      assert.equal(actions.length,1);
      assert.equal(actions[0].action.type,'task.save');
      const task=actions[0].action.payload.task;
      assert.equal(task.date,date);assert.equal(task.time,'15:00');
      assert.match(task.title,/阅读.*加[五5]分/);
      assert.ok(rows.some(row=>row.query?.type==='balance'&&row.data?.available===23));
    }else if(scenario==='invalid'){
      assert.equal(draft,undefined);assert.equal(actions.length,0);
      assert.ok(rows.some(s=>s.kind==='clarify'||(s.scope==='conversation'&&s.answer.includes('25'))));
    }else if(scenario==='reminder'){
      assert.ok(draft);assert.equal(actions.length,1);assert.equal(actions[0].action.type,'task.save');
      const task=actions[0].action.payload.task;
      assert.equal(task.title,'取消订阅');assert.equal(task.id,undefined);assert.equal(task.date,date);
    }else{
      assert.equal(draft,undefined);assert.equal(actions.length,0);
      if(scenario==='ask'||scenario==='short')assert.ok(rows.some(s=>s.data?.rows?.some(item=>item.id==='ball'&&item.totalPoints===16&&item.quantity===2&&item.gap===(scenario==='short'?6:0))));
      else assert.ok(rows.some(s=>s.kind==='clarify' && s.question.includes('16')));
    }
    await page.waitForFunction(()=>document.querySelectorAll('.assistant-message:not(.assistant-message-user)').length>0);
    if(draft) await page.waitForSelector('.assistant-message-current .assistant-draft-pending',{visible:true});
    if(['gift','ask','short'].includes(scenario)){
      const expected=scenario==='short'?['16分','10分','还差6分']:['16分','23分','预计剩7分'];
      if(scenario==='gift')expected.push(variant==='product'?'提交申请不扣分':'尚未扣分');
      await page.waitForFunction(parts=>parts.every(p=>document.querySelector('.assistant-message:not(.assistant-message-user)')?.innerText.replace(/\s/g,'').includes(p)),{timeout:3000},expected);
    }
    await Q.shot(page,variant+'-'+scenario);
    assert.deepEqual(Q.report.pageErrors,[]);
  });
});
