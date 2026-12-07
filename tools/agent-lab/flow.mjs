import product from '../../assistant-service.cjs';
// Offline by default only when explicitly passed "mock". "product" and "agent" require a private settings file.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Q from '../../test/saas-browser.cjs';
import {makeLabService} from './runtime.mjs';
import {settings,setup} from './shared-fixture.mjs';

const [variant,scenario,file]=process.argv.slice(2);
assert.ok(['agent','mock','product'].includes(variant) && ['approve','edit','direct'].includes(scenario) ||
  variant==='product' && ['rule-followup','rule-revision'].includes(scenario));
const live=variant!=='mock';
const config=live?settings(file):{model:'deepseek-flash',apiKey:'mock-only'};
const evidence={variant,scenario,model:config.model,turns:[],checkpoints:[]};
const deadline=Date.now()+52000;
const remaining=()=>Math.max(1,deadline-Date.now());
fs.mkdirSync(Q.OUT,{recursive:true});
function persist(){
  fs.writeFileSync(path.join(Q.OUT,'flow.json'),JSON.stringify(evidence,null,2)+'\n');
}
const gift=['load_skill',{skill:'gifts'}];
const quote=(quantity,purpose='request_if_eligible')=>['quote',{purpose,name:'足球',quantity}];
const request=['prepare_request',{}];
const direct=['prepare_direct',{}];
const script=scenario==='direct'?[gift,quote(2,'direct'),direct,gift,quote(1,'direct'),direct]:
  [gift,quote(2,'quote_only'),gift,quote(2),request,...(scenario==='edit'?
  [gift,quote(1),request,['cancel_draft',{}]]:[gift,['inspect_request',{}],['prepare_approval',{afterBalance:true}]])];
let current;
async function transport(url,options){
  const body=JSON.parse(options.body);
  assert.ok(new URL(url).origin==='https://api.deepseek.com' && body.model===config.model);
  assert.ok(body.messages.some(m=>m.role==='user' && JSON.parse(m.content).instruction===current.instruction));
  if(scenario==='rule-followup') current.history=JSON.parse(body.messages.find(m=>m.role==='user').content).messages;
  const call={bytes:Buffer.byteLength(options.body)};
  current.calls.push(call);persist();
  let response;
  if(live){
    response=await fetch(url,{...options,redirect:'error',signal:AbortSignal.any([options.signal,AbortSignal.timeout(remaining())].filter(Boolean))});
  }else{
    const [name,args]=script.shift();
    const message={role:'assistant',content:null,tool_calls:[{id:'step-'+script.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]};
    response=Response.json({id:'test',object:'chat.completion',created:1,model:config.model,choices:[{index:0,message,finish_reason:'tool_calls'}]});
  }
  call.status=response.status;persist();
  return response;
}
const observe=step=>{current.steps.push(step);persist();};
const service=variant==='product'?
  product.createAssistantService({...config,baseUrl:config.baseURL,fetch:transport,chatEnabled:true,observe}):
  makeLabService({...config,transport,observe});
await Q.execute(async()=>{
  Q.phase('agent-lab-'+scenario);
  Q.report.agentLab=evidence;persist();
  const {page,ledger,send}=await setup(service);
  page.setDefaultTimeout(4500);
  const initial=await ledger();
  const read=()=>send('/api/assistant/chat/read',{});
  const apply='[data-assistant-action="apply"]';
  const checkPoint=async name=>{
    const {revision,state}=await ledger();
    evidence.checkpoints.push({name,revision,...Q.M.totals(state),requests:state.requests.length,redemptions:state.redemptions.length});
    persist();await Q.shot(page,name);
  };
  async function turn(instruction){
    const before=await ledger(),start=Date.now();
    current={instruction,calls:[],steps:[]};evidence.turns.push(current);persist();
    await Q.B.fill(page,'#assistant-chat-input',instruction);
    const [res]=await Promise.all([
      page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/api/assistant/chat/turn',{timeout:Math.min(15000,remaining())}),
      Q.click(page,'#assistant-chat-send')
    ]);
    current.http=res.status();current.ms=Date.now()-start;persist();
    assert.equal(res.status(),200);
    const {messages,draft}=await res.json(),result=messages.at(-1).result;
    current.source=result.source;current.kind=result.kind;current.draft=Boolean(draft);persist();
    assert.ok(current.calls.length && current.calls.every(c=>c.status===200));
    assert.equal(result.source,'model');
    assert.equal(messages.at(-2).text,instruction);
    await page.waitForFunction(()=>!window.FamilyAssistantPanel.getState().busy);
    assert.deepEqual(await ledger(),before);
    if(draft)await page.waitForSelector(apply,{visible:true});
    return result;
  }
  async function requestDraft(quantity){
    const result=await turn(quantity===2?'帮我申请':'改成一个');
    assert.equal(current.draft,true);
    assert.deepEqual(result.action,{type:'redemption.request',payload:{rewardId:'ball',quantity}});
    await checkPoint('request-'+quantity);
  }
  async function review(before){
    await Q.click(page,apply);
    await page.waitForSelector(Q.save,{visible:true});
    const text=await page.$eval('.sheet-body',el=>el.innerText);
    assert.match(text,/足球\s*×\s*2/);assert.match(text,/16/);
    assert.deepEqual(await ledger(),before);
    await Q.click(page,Q.save);
  }
  async function committed(){
    await page.waitForSelector('#assistant-chat-input',{visible:true});
    await page.waitForFunction(()=>!window.FamilyAssistantPanel.getState().busy && !document.querySelector('[data-assistant-action="apply"]'));
    const chat=await read(),message=chat.messages.at(-1);
    assert.equal(chat.draft,undefined);assert.equal(message.committed,true);
    return message.result;
  }
  if(scenario==='rule-revision'){
    await Q.check('Revise one pending rule and save only after parental confirmation',async()=>{
      await turn('新建一个阅读的常用行为，分类选学习');
      const pending=(await read()).draft;
      assert.equal(pending.actions.length,1);
      const first=pending.result.steps?.[pending.actions[0].index]??pending.result;
      assert.equal(first.fields.name,'阅读');
      assert.equal(first.fields.categoryId,'study');
      assert.deepEqual(first.missing,['points']);
      const answer=await turn('改成画画，每次两分，分类不变');
      assert.equal(answer.action?.type,'pointItem.save');
      const {name,points,categoryId}=answer.action.payload.item;
      assert.deepEqual([name,points,categoryId],['画画',2,'study']);
      assert.equal((await page.$$(apply)).length,1);
      await checkPoint('revision');
      await Q.click(page,apply);
      await page.waitForSelector(Q.save,{visible:true});
      assert.deepEqual(await ledger(),initial);
      await Q.click(page,Q.save);
      await Q.B.verify(page,Q.PIN);
      await committed();
      const saved=await ledger();
      assert.equal(saved.revision,initial.revision+1);
      const added=saved.state.pointItems.filter(item=>!initial.state.pointItems.some(old=>old.id===item.id));
      assert.deepEqual(added.map(item=>[item.name,item.points,item.categoryId]),[['画画',2,'study']]);
      assert.deepEqual(saved.state.points,initial.state.points);
      await checkPoint('saved');
    });
    await Q.check('Edit the saved rule in place without an early receipt or a second template',async()=>{
      const before=await ledger();
      const original=before.state.pointItems.find(item=>item.name==='画画');
      const answer=await turn('把刚才保存的画画这条常用行为改名为水彩画，每次三分');
      assert.equal(answer.action?.type,'pointItem.save');
      const {id,name,points}=answer.action.payload.item;
      assert.deepEqual([id,name,points],[original.id,'水彩画',3]);
      assert.equal((await page.$$(apply)).length,1);
      await checkPoint('update');
      await Q.click(page,apply);
      await page.waitForSelector(Q.save,{visible:true});
      assert.deepEqual(await ledger(),before);
      await Q.click(page,Q.save);
      await Q.B.verify(page,Q.PIN);
      await committed();
      const after=await ledger();
      assert.equal(after.revision,before.revision+1);
      assert.equal(after.state.pointItems.length,before.state.pointItems.length);
      const updated=after.state.pointItems.find(item=>item.id===original.id);
      assert.deepEqual([updated.name,updated.points,updated.categoryId],['水彩画',3,'study']);
      assert.deepEqual(after.state.points,before.state.points);
      await checkPoint('updated');
    });
    assert.deepEqual(Q.report.pageErrors,[]);
    return;
  }
  if(scenario==='rule-followup'){
    await Q.check('A bare number answers the question about points per occurrence',async()=>{
      const question=await turn('新建一个阅读的常用行为');
      assert.match(question.question??question.answer??'',/分/);
      const previous=(await read()).messages.at(-1);
      assert.ok(previous.text.includes(question.question??question.answer));
      await checkPoint('question');
      const answer=await turn('1');
      await checkPoint('answer');
      assert.deepEqual(current.history.at(-1),{role:'assistant',text:previous.text});
      assert.equal(answer.action?.type,'pointItem.save');
      const {item}=answer.action.payload;
      assert.deepEqual([item.name,item.points,item.id],['阅读',1,undefined]);
      assert.equal((await page.$$(apply)).length,1);
      assert.deepEqual(await ledger(),initial);
    });
    assert.deepEqual(Q.report.pageErrors,[]);
    return;
  }
  if(scenario==='direct'){
    await Q.check('Correct a direct exchange without changing it into an application',async()=>{
      const first=await turn('直接换两个足球。');
      assert.deepEqual(first.action,{type:'reward.redeem',payload:{rewardId:'ball',quantity:2,expectedPoints:16}});
      const old=(await read()).draft;
      await checkPoint('two');
      const revised=await turn('哎，还是只要一个。');
      assert.deepEqual(revised.action,{type:'reward.redeem',payload:{rewardId:'ball',quantity:1,expectedPoints:8}});
      assert.notEqual((await read()).draft.turnId,old.turnId);
      assert.equal((await page.$$(apply)).length,1);
      assert.deepEqual(await ledger(),initial);
      await checkPoint('one');
    });
    await Q.check('Only the corrected exchange reaches the ledger',async()=>{
      await Q.click(page,apply);
      const pin='#parent-form [name="answer"]';
      await page.waitForSelector(pin,{visible:true});
      assert.deepEqual(await ledger(),initial);
      await checkPoint('before-pin');
      await Q.B.fill(page,pin,Q.PIN);await Q.click(page,Q.parentSubmit);
      const result=await committed(),{state,revision}=await ledger();
      assert.equal(revision,initial.revision+1);
      assert.deepEqual(state.requests,[]);
      assert.deepEqual(state.redemptions.map(r=>[r.rewardId,r.quantity,r.points]),[['ball',1,8]]);
      assert.equal(result.receipt.record.id,state.redemptions[0].id);
      assert.equal(Q.M.totals(state).available,15);
      await checkPoint('redeemed');
    });
    if(!live)assert.equal(script.length,0);
    assert.deepEqual(Q.report.pageErrors,[]);
    return;
  }
  await Q.check('Quote two footballs without writing the ledger',async()=>{
    const result=await turn('两个足球够不够？');
    assert.equal(current.draft,false);
    assert.ok(result.data?.rows.some(r=>r.id==='ball' && r.quantity===2 && r.totalPoints===16 && r.gap===0 && r.allowed));
    assert.equal(result.data.available,23);
    await checkPoint('quote');
  });
  await Q.check('Carry the quote into an uncommitted request',()=>requestDraft(2));
  if(scenario==='edit'){
    await Q.check('Replace the quantity, then cancel the draft',async()=>{
      await requestDraft(1);
      const result=await turn('取消草稿');
      assert.equal(result.cancelDraft,true);
      assert.equal((await read()).draft,undefined);
      assert.equal(await page.$(apply),null);
      assert.deepEqual(await ledger(),initial);
      await checkPoint('cancelled');
    });
  }else{
    let pending,requestId;
    await Q.check('Submit the request, verify its receipt and unchanged balance',async()=>{
      await review(initial);
      const result=await committed();
      pending=await ledger();
      assert.equal(pending.revision,initial.revision+1);
      assert.deepEqual(pending.state.requests.map(r=>[r.rewardId,r.name,r.quantity,r.points,r.status]),[['ball','足球',2,16,'pending']]);
      requestId=pending.state.requests[0].id;
      assert.equal(pending.state.redemptions.length,0);
      assert.equal(Q.M.totals(pending.state).available,23);
      const {record,revision}=result.receipt;
      assert.deepEqual([record.id,record.quantity,record.points,revision],[requestId,2,16,pending.revision]);
      evidence.requestReceipt=result.receipt;
      await checkPoint('submitted');
    });
    await Q.check('Prepare approval with a deferred balance query',async()=>{
      const result=await turn('批准刚才那笔，扣完看看还剩多少。');
      assert.equal(result.kind,'steps');assert.equal(result.steps.length,2);
      const [card,balance]=result.steps;
      assert.deepEqual(card.action,{type:'redemption.approve',payload:{requestId,expectedPoints:16}});
      assert.equal(balance.deferred,true);assert.deepEqual(balance.after,[0]);
      assert.equal(balance.query.type,'balance');assert.equal(balance.data,undefined);
      current.deferred=balance.query.type;
      await checkPoint('approval-draft');
    });
    await Q.check('Authorize once and reconcile the receipt and final balance',async()=>{
      await review(pending);
      const pin='#parent-form [name="answer"]';
      await page.waitForSelector(pin,{visible:true});
      assert.deepEqual(await ledger(),pending);
      await checkPoint('before-pin');
      await Q.B.fill(page,pin,Q.PIN);await Q.click(page,Q.parentSubmit);
      const [card,balance]=(await committed()).steps;
      const {revision,state}=await ledger();
      assert.equal(revision,pending.revision+1);
      assert.deepEqual(state.redemptions.map(r=>[r.rewardId,r.name,r.quantity,r.points]),[['ball','足球',2,16]]);
      const id=state.redemptions[0].id;
      assert.deepEqual(state.requests.map(r=>[r.id,r.status,r.redemptionId]),[[requestId,'approved',id]]);
      assert.equal(card.receipt.record.id,id);assert.equal(card.receipt.revision,revision);
      assert.equal(balance.deferred,false);assert.equal(balance.data.available,7);
      assert.deepEqual(balance.data,Q.M.totals(state));
      await page.waitForFunction(()=>/现在可用\s*7\s*分/.test(document.querySelector('#family-assistant-panel').innerText));
      evidence.approvalReceipt=card.receipt;evidence.resolvedBalance=balance.data;
      await checkPoint('approved');
    });
  }
  if(!live)assert.equal(script.length,0);
  assert.deepEqual(Q.report.pageErrors,[]);
});
