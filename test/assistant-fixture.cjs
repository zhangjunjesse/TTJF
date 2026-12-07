'use strict';
// Adapt a pre-recorded final message to the multi-step provider protocol.
// Selection depends only on the scripted tool names, never on the utterance.
const service=require('../assistant-service.cjs');
const {catalog}=require('../assistant-agent.cjs');
function scriptedFetch(fetch,onRequest) {
  const pending=new WeakMap();
  return async (url,init)=>{
    const body=JSON.parse(init.body);
    onRequest?.(body);
    if(pending.has(init.signal)){
      const saved=pending.get(init.signal);
      pending.delete(init.signal);
      return Response.json(saved);
    }
    const response=await fetch(url,init);
    if(!response.ok || Number(response.headers.get('content-length'))>262144) return response;
    let json;
    try {json=await response.clone().json();} catch {return response;}
    const choice=json?.choices?.[0],message=choice?.message;
    if(!message || typeof message!=='object') return response;
    const calls=Array.isArray(message.tool_calls)?message.tool_calls:[];
    for(const [i,call] of calls.entries()) {
      if(call && call.id===undefined) call.id='fixture-'+i;
      if(call?.function?.name==='draft_award' && typeof call.function.arguments==='string') {
        let args;
        try {args=JSON.parse(call.function.arguments);} catch {continue;}
        if(args && typeof args==='object' && !Array.isArray(args)) {
          call.function.arguments=JSON.stringify({amountSource:args.points===undefined?'template':'explicit',...args});
        }
      }
    }
    const envelope={id:'fixture',object:'chat.completion',created:1,model:body.model,...json,
      choices:[{index:0,finish_reason:calls.length?'tool_calls':'stop',...choice,message:{role:'assistant',content:null,...message}}]};
    const skills=Object.keys(catalog).filter(k=>calls.some(c=>catalog[k].includes(c?.function?.name)));
    if(!skills.length || choice.finish_reason==='length') return Response.json(envelope);
    pending.set(init.signal,envelope);
    return Response.json({...envelope,choices:[{index:0,finish_reason:'tool_calls',message:{role:'assistant',content:null,
      tool_calls:[{id:'fixture-skill',type:'function',function:{name:'load_skill',arguments:JSON.stringify({skills})}}]}}]});
  };
}
function createAssistantService(options={}) {
  return service.createAssistantService(options.fetch?{...options,fetch:scriptedFetch(options.fetch,options.onRequest)}:options);
}
module.exports={createAssistantService,scriptedFetch};
