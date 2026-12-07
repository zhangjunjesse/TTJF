import Q from '../../test/saas-browser.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {parseEnv} from 'node:util';

export function settings(file) {
  const {AI_API_KEY:apiKey,AI_BASE_URL:baseURL,AI_MODEL:model,AI_CHAT_ENABLED:enabled}=parseEnv(fs.readFileSync(file,'utf8'));
  assert.ok(apiKey && enabled==='1' && model==='deepseek-flash' && URL.canParse(baseURL) &&
    new URL(baseURL).origin==='https://api.deepseek.com');
  return {apiKey,baseURL,model};
}

export async function setup(assistantService,credit=23,awards=[{name:'已有积分',points:credit}],extraRewards=[]) {
  const env=await Q.initialize({assistantService:{
    interpret:async()=>{throw Error('Legacy forms are outside this isolated chat test');},
    ...assistantService
  }});
  const page=await env.newPage({width:390,height:844}); Q.active(page);
  await Q.registerAndVerify(page,'agent-lab-'+Q.RUN+'@example.test');
  const id=await Q.createFamily(page,'隔离验收家庭','小禾');
  const send=async(route,payload)=>{
    const res=await env.api(page,route,'POST',payload);
    assert.equal(res.status,200,route); return res.body;
  };
  let {revision}= (await env.api(page,'/api/state')).body;
  ({revision}=await send('/api/action',{revision,action:{id:'setup',type:'parent.setup',method:'pin',pin:Q.PIN,confirmPin:Q.PIN}}));
  const date=Q.M.addDays(Q.M.calendarParts(new Date(),'Asia/Shanghai').date,1,'Asia/Shanghai');
  for(const action of [
    ...awards.map((award,i)=>({id:'credit'+i,type:'points.add',...award})),
    {id:'football',type:'reward.save',reward:{id:'ball',name:'足球',points:8,category:'daily',enabled:true}},
    ...extraRewards.map(reward=>({id:'seed-'+reward.id,type:'reward.save',reward})),
    {id:'sub',type:'task.save',task:{type:'task',title:'订阅',date,time:'09:00'}}
  ]){
    const {challengeId}=await send('/api/parent/challenge',{action,revision});
    const {grant}=await send('/api/parent/verify',{challengeId,answer:Q.PIN});
    ({revision}=await send('/api/action',{action,revision,grant}));
  }
  await page.reload({waitUntil:'load'});await Q.ready(page,id);
  const ledger=async()=>(await env.database.query('SELECT revision,state FROM saas_families WHERE id=$1',[id])).rows[0];

  await Q.B.homeView(page,'points');await Q.click(page,Q.action('assistant-open'));
  await page.waitForFunction(()=>window.FamilyAssistantPanel?.getState().loaded);
  return {page,env,ledger,send,date};
}
