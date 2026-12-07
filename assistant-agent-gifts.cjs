'use strict';

const T = require('./assistant-tools.cjs');
const M = require('./model.js');

const positive = {type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER};
const giftName = {type:'string',minLength:1,maxLength:120};
const purpose={type:'string',enum:['quote_only','submit_for_approval','direct'],
  description:'按家长希望核价通过后发生的事选择。只看报价选 quote_only，直接消费积分选 direct，提交申请等待审批选 submit_for_approval。所有方式都会检查资格，积分不足都不办理。'};
const orderFields={giftPurpose:{...purpose,description:purpose.description+' 仅用于新报价、新申请或直接兑换。批准或取消已提交的申请时省略 giftPurpose，加载 gifts 后用 inspect_request。此计划同时选 calendar 表示还要新增提醒。'},withReminder:{type:'boolean',
  description:'申请或兑换还要新增一条提醒时传 true，同时加载 gifts 和 calendar。'}};
const afterBalance = {type:'boolean',description:'仅家长要求办理完成后再查实际余额时传 true。'};
const result = card => ({result:card});
const clarify = text => result(T.clarify(text));
const legacy = new Set(['draft_redemption_request','draft_direct_redemption','draft_redemption_approval','draft_redemption_cancel']);

function chooseGift(matches) {
  const choices=matches.slice(0,8).map(row=>row.name+'（每件 '+row.points+' 分）').join('、');
  return clarify((matches.length>1?'有多个同名礼品，':'')+'请核对要选的礼品和单价：'+choices+'。若仍无法区分，请在礼品页选择。');
}

function currentAction(options,status) {
  const {draft,draftStatus}=options;
  if (draftStatus?.actions?.length!==1) return;
  const [entry]=draftStatus.actions;
  const card=draft?.kind==='steps'?draft.steps[entry.index]:draft;
  if (entry.status===status && card?.kind==='action' && card.action.type===entry.type) return card;
}

function priceCard(state,now,rewardId,quantity) {
  const card=T.executeTool('read_rewards',{rewardId,quantity},state,now);
  if (card.kind!=='answer') return {card};
  const {rows:[row],available}=card.data;
  const total=row.points*quantity;
  const day='日一二三四五六'[M.calendarParts(now,T.ZONE).weekday];
  const eligibility=row.allowed?'够换，兑换后预计剩 '+(available-total)+' 分。':
    (row.gap?'':'积分足够。')+'今天是周'+day+'，'+row.reason+'。';
  card.answer=row.name+' × '+quantity+'，每件 '+row.points+' 分，共 '+total+' 分。当前可用 '+available+' 分。'+eligibility;
  return {card,row,total};
}

function createGifts({state,now,options={}}) {
  const pending=(state.requests||[]).filter(row=>row.status==='pending');
  const draft=currentAction(options,'pending');
  const committed=currentAction(options,'committed');
  const submitted=committed?.action.type==='redemption.request'?committed:undefined;
  const editable=Boolean(draft && ['redemption.request','reward.redeem'].includes(draft.action.type) &&
    draft.action.payload.rewardId && !options.draftStatus.stale &&
    (!options.draft.steps || options.draft.steps.every(step=>step===draft ||
      (step.deferred && step.query?.type==='balance'))));
  const run=(name,args)=>T.executeTool(name,args,state,now,options);
  let next,prepare;
  function checked(tool,observation,build) {
    next=tool;
    prepare=build;
    return {observation:{...observation,next:tool}};
  }
  function finish(card,afterBalance) {
    return {result:card,afterBalance};
  }
  function missingGift(name,total) {
    const price=total===undefined?'若要新增，请说明合计扣多少分。':'';
    return clarify('当前家庭查不到「'+name+'」。请核对已有礼品的全名，或明确选择新增「'+name+'」并兑换。'+price);
  }
  function createAndRedeem({rewardName,quantity,totalPoints,afterBalance}) {
    const name=rewardName.trim();
    if (state.rewards.some(row=>row.name.trim()===name))
      return clarify('已有「'+name+'」，请核对是否要按现价兑换已有礼品。');
    return finish(run('draft_direct_redemption',{rewardName:name,quantity,totalPoints}),afterBalance);
  }
  function requestDraft(args,card) {
    const {rewardId,quantity=1}=args;
    const request=run('draft_redemption_request',args);
    if (request.kind!=='action') return request;
    const reward=state.rewards.find(row=>row.id===rewardId);
    const replaced=pending.filter(row=>!M.matchesRedemptionRequest(row,reward,quantity));
    const warning=replaced.length?'提交后会取消原有的'+replaced.map(row=>'「'+row.name+'」 × '+(row.quantity??1)).join('、')+'申请。':'';
    const reused=replaced.length<pending.length?'已有相同的待审批申请，提交后沿用原记录。':'';
    request.summary=card.answer+warning+reused+'提交申请不扣分，批准后才扣分。';
    return request;
  }
  function quote({name,quantity,statedTotal,purpose,unitPoints}) {
    name=name.trim();
    if (!name) return clarify('请提供礼品全名。');
    const matches=state.rewards.filter(row=>row.name.trim()===name);
    if (!matches.length) {
      if (purpose==='direct') return missingGift(name,statedTotal);
      return clarify('当前家庭查不到「'+name+'」这件礼品，请核对名称。');
    }
    const candidates=matches.filter(row=>unitPoints===undefined || row.points===unitPoints);
    if (matches.length===1 && !candidates.length) {
      const {card}=priceCard(state,now,matches[0].id,quantity);
      return clarify('你说的单价是 '+unitPoints+' 分。'+(card.answer||card.question)+'请核对单价。');
    }
    if (candidates.length!==1) return chooseGift(matches);
    const rewardId=candidates[0].id;
    const {card,row,total}=priceCard(state,now,rewardId,quantity);
    if (!row) return result(card);
    if (statedTotal!==undefined && statedTotal!==total)
      return clarify('你说的合计是 '+statedTotal+' 分。'+card.answer+'请核对数量和总价。');
    if (purpose==='quote_only' || !row.allowed) return result(card);
    const info={purpose,name,quantity,total,available:card.data.available,allowed:row.allowed};
    return purpose==='direct'?
      checked('prepare_direct',info,()=>run('draft_direct_redemption',{rewardId,quantity,totalPoints:total})):
      checked('prepare_request',info,()=>requestDraft({rewardId,quantity},card));
  }
  function revise({quantity,afterBalance,statedTotal}) {
    const {rewardId}=draft.action.payload;
    const {card,row,total}=priceCard(state,now,rewardId,quantity);
    if (!row?.allowed) return clarify((card.answer||card.question)+' 原草稿未更改。');
    if (statedTotal!==undefined && statedTotal!==total)
      return clarify('你说的合计是 '+statedTotal+' 分。'+card.answer+'原草稿未更改。');
    const revised=draft.action.type==='redemption.request'?requestDraft({rewardId,quantity},card):
      run('draft_direct_redemption',{rewardId,quantity,totalPoints:total});
    return finish(revised,afterBalance??options.draft.steps?.some(step=>step.deferred));
  }
  function inspect({name,operation='approve',source},explicitId) {
    const receipt=submitted?.receipt?.record;
    let request;
    if (source==='receipt' || (!source && submitted)) {
      request=pending.find(row=>row.id===receipt?.id);
      if (!request || (explicitId && request.id!==explicitId) || request.rewardId!==submitted.action.payload.rewardId ||
        (request.quantity??1)!==(receipt.quantity??1) || request.points!==receipt.points ||
        request.name!==receipt.name || (name && name.trim()!==request.name))
        return clarify('找不到本次对话中对应的待审批申请，请到兑换记录核对。');
    } else {
      const matches=pending.filter(row=>(!explicitId || row.id===explicitId) && (name===undefined || row.name===name.trim()));
      if (matches.length!==1) return clarify('请到兑换记录核对要办理的待审批申请。');
      request=matches[0];
    }
    const {id:requestId,quantity=1,points:original}=request;
    const label=request.name+' × '+quantity;
    if (operation==='cancel') {
      const card=run('draft_redemption_cancel',{requestId});
      if (card.kind==='action') card.summary='取消「'+label+'」的待审批申请，共 '+original+' 分。尚未扣分，取消不影响余额。';
      return result(card);
    }
    const reward=state.rewards.find(row=>row.id===request.rewardId);
    if (!reward || reward.name!==request.name) return clarify('礼品已变化，请重新核对申请。');
    const total=reward.points*quantity;
    if (!Number.isSafeInteger(total)) return clarify('请核对礼品数量和分值。');
    function approval() {
      const card=run('draft_redemption_approval',{requestId});
      if (card.kind==='action') card.summary=label+'，申请时共 '+original+' 分，本次批准将扣 '+total+' 分。尚未扣分。';
      return card;
    }
    return explicitId?result(approval()):checked('prepare_approval',{name:request.name,quantity,original,total,status:request.status},approval);
  }
  // Legacy calls can share a batch with independent operations. Never arm the
  // multi-turn preparation step or change the shape of optional quantities.
  function guardLegacy(name,args) {
    if (!legacy.has(name)) return;
    if (!T.validateCall(name,args)) return result(run(name,args));
    if (name==='draft_redemption_cancel' || name==='draft_redemption_approval') {
      const operation=name==='draft_redemption_cancel'?'cancel':'approve';
      return inspect({operation},args.requestId);
    }
    if (name==='draft_redemption_request') {
      const {card,row}=priceCard(state,now,args.rewardId,args.quantity??1);
      return result(row?.allowed?requestDraft(args,card):card);
    }
    if (args.rewardName && !args.rewardId) {
      const matches=state.rewards.filter(row=>row.name.trim()===args.rewardName.trim());
      if (!matches.length && args.rewardName.trim()) return missingGift(args.rewardName.trim(),args.totalPoints);
      if (matches.length>1) return chooseGift(matches);
    }
    return result(run(name,args));
  }
  function tool(description,properties,required,execute,enabled=()=>!next) {
    return {description,parameters:{type:'object',properties,required,additionalProperties:false},exclusive:true,enabled,execute};
  }
  function confirmation(name,description) {
    return tool(description,{afterBalance},[],args=>finish(prepare(),args.afterBalance),()=>next===name);
  }
  const statedTotal={...positive,description:'用户明确说出的合计扣分，必须如实传入。'};
  const tools={
    inspect_gift_name:tool('先提取原话中的物品名称，由家庭目录核实它的身份。此步不判断物品的用途，也不需要知道家长想换什么。',{
      name:{type:'string',maxLength:120,description:'原话里出现的具体事物名词，去掉数量、量词和价格。原话中完全没有提及物品时填写空字符串。'}
    },['name'],({name})=>{
      name=name.trim();
      if(!name) return clarify('想兑换哪件礼品？请告诉我礼品的完整名称。');
      const matches=state.rewards.filter(row=>row.name.trim()===name).length;
      return {observation:{name,matches,currency:'积分'}};
    }),
    draft_new_gift_redemption:tool('仅家长明确选择新建礼品并当场兑换时准备确认卡。普通兑换、只报价格或目录未命中都不代表同意新建。',{
      rewardName:giftName,quantity:positive,totalPoints:statedTotal,afterBalance
    },['rewardName','quantity','totalPoints'],createAndRedeem),
    quote:tool('按礼品全名和数量查本家报价、差额及兑换资格。申请和直接兑换也先报价。',{
      name:giftName,quantity:positive,statedTotal,
      withReminder:{type:'boolean',description:'家长同时要求新增提醒时传 true，包括够分才提醒。核价通过后与确认卡一起准备提醒。'},
      unitPoints:{...positive,description:'仅用户指定了单价或已明确选中某一单价的同名礼品时填写。'},
      purpose
    },['name','quantity','purpose'],quote),
    revise_quantity:{...tool('修改当前兑换草稿的数量，保留礼品和办理方式并重新报价。',{
      quantity:positive,statedTotal,afterBalance
    },['quantity'],revise,()=>editable && !next),skills:[]},
    inspect_request:tool('办理已提交的待审批申请。批准先核对新旧价格，取消则直接生成取消确认卡。',{
      name:giftName,operation:{type:'string',enum:['approve','cancel']},
      source:{type:'string',enum:['receipt','pending'],description:'刚提交的申请用 receipt，家庭已有待审批申请用 pending。'}
    },[],inspect),
    prepare_direct:confirmation('prepare_direct','按本轮报价准备直接兑换，等待核对授权。'),
    prepare_request:confirmation('prepare_request','按本轮报价准备申请，提交申请不会扣分。'),
    prepare_approval:confirmation('prepare_approval','按现价准备批准刚核对的申请，等待家长授权。')
  };
  return {tools,orderFields,guardLegacy,nextTool:()=>next,context:{editable,submittedRequest:Boolean(submitted)}};
}

module.exports={createGifts,isLegacyRedemption:name=>legacy.has(name)};
