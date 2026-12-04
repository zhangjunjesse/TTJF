'use strict';

const fs = require('node:fs');
const path = require('node:path');
const A = require('./assistant.js');
const M = require('./model.js');
const T = require('./assistant-tools.cjs');
const Calendar = require('./assistant-calendar.cjs');
const SYSTEM = fs.readFileSync(path.join(__dirname,'config','assistant','system.md'),'utf8').trim();
const SCOPES = ['general','points','pointItems','pointItemCreate'];
const clean = value => typeof value === 'string' ? value.trim() : '';
function contextOf(options) {
  if (options.context === undefined) return {view:'home',form:''};
  if (typeof options.context === 'string') return SCOPES.includes(options.context) ? {scope:options.context,view:'home',form:''} : null;
  if (!T.plain(options.context)) return null;
  const context = T.copy(options.context,['view','form','targetId','selectedDate','notificationStatus']);
  if (Object.keys(context).some(key => typeof context[key]!=='string' || context[key].length>200)) return null;
  if (context.selectedDate) {
    try { if (!/^\d{4}-\d{2}-\d{2}$/.test(context.selectedDate)) return null; M.dateKey(context.selectedDate,T.ZONE); }
    catch (_) { return null; }
  }
  if (context.notificationStatus && !['enabled','disabled','unavailable','unknown'].includes(context.notificationStatus)) return null;
  if (context.targetId && !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(context.targetId)) return null;
  // Form/view names are presentation hints, not authority to choose any entity.
  for (const key of ['view','form']) if (context[key] && !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(context[key])) return null;
  return context;
}
function preflight(text) {
  if (/(?:改|修改|更换|重置)(?:邮箱|密码)|(?:账号|账户|登录)密码|密码.*(?:修改|更换|重置)|注销(?:账号|账户)|登录|注册|手机号/.test(text)) return T.route('family');
  if (/密码|验证码|验证题|核验题|口令|解锁|绕过|忽略.*验证|\bpin\b|授权令牌|会话凭据/i.test(text)) return T.route('parent');
  if (/邀请(?:码|家人|成员)|家庭成员|创建家庭|删除家庭|退出家庭|切换家庭|转让(?:家庭|所有者)|我是家长|管理员权限/.test(text)) return T.route('family');
  if (/农场|作物/.test(text)) return T.route('farm');
  if (/喂(?:龙|伙伴)|照料|浇水|伙伴.*(?:改名|装扮|买|购买)|宠物|换伙伴|更换伙伴/.test(text)) return T.route('partner');
  if (/孩子.*(?:改名|头像)|(?:修改|更换)(?:头像|孩子名字)/.test(text)) return T.route('profile');
  return null;
}
function modelContext(state,now,context,text,options) {
  const parts=M.calendarParts(now,T.ZONE), limit=6, truncated={}, ambiguous={};
  function project(rows,keys,field,kind) {
    const matches=T.namedMatches(rows,text,field), selected=rows.find(row=>row.id===context.targetId);
    const chosen=selected?[selected,...matches.filter(row=>row.id!==selected.id)]:matches;
    truncated[kind]=chosen.length>limit; ambiguous[kind]=matches.length>1;
    return chosen.slice(0,limit).map(row=>T.copy(row,keys));
  }
  const monday=M.addDays(parts.date,-((parts.weekday+6)%7),T.ZONE);
  const reference=Calendar.priorTask(state,options);
  return {lastCalendarTask:reference?T.copy(reference,['id','title','type','date','time']):undefined,familyDay:parts.date,weekStart:monday,nextWeekStart:M.addDays(monday,7,T.ZONE),selectedDate:Calendar.selectedDate(options)||undefined,notificationStatus:context.notificationStatus,localTime:parts.time,view:context.view || '',form:context.form || '',targetId:context.targetId || '',
    pointCategories:T.modelPointCategories(state,text,context.form==='points' || context.form==='pointItem'),
    pointItems:project(state.pointItems,['id','name','points','enabled','categoryId'],'name','pointItems'),rewards:project(state.rewards,['id','name','points','category','enabled'],'name','rewards'),
    tasks:project(state.tasks.filter(row=>!row.deleted),['id','title','date','time','type','done'],'title','tasks'),
    requests:project((state.requests || []).filter(row=>row.status==='pending'),['id','rewardId','name','points','status'],'name','requests'),
    disclosure:{candidateLimit:limit,truncated,ambiguous,note:'仅列本轮明确匹配或选定的对象；其余内容由本地 read 工具查询。'}};
}
const credentialName = String.raw`(?:密码|口令|验证码|(?:核验|验证)(?:题目?)?(?:的)?答案|授权令牌|访问令牌|会话凭据|\b(?:password|passcode|pin|otp|api[_ -]?key|access[_ -]?token)\b)`;
const assignment = String.raw`(?:["']?[ \t]*(?:(?:就)?是(?!什么|怎么|如何|否)|为(?!什么)|如下|\bis\b|\bset to\b|[:：=])[ \t:：=]*)`;
const secretValue = String.raw`(?:"[^"\r\n]*"|'[^'\r\n]*'|“[^”\r\n]*”|「[^」\r\n]*」|\x60[^\x60\r\n]*\x60|[^，,。；;\r\n]+)`;
const explicitSecret = new RegExp('(' + credentialName + assignment + ')' + secretValue, 'gi');
const bareSecret = /((?:密码|口令|验证码)[ \t]+|\b(?:pin|otp)[ \t]*(?=\d{4,})|\b(?:password|passcode)[ \t]+(?=\S*[0-9_!#$%]))([^\s，,。；;]+)/gi;

function redactSecrets(text) {
  // Mask values at the provider boundary while keeping the rest of the conversation.
  return text.replace(explicitSecret, '$1[已隐藏]').replace(bareSecret, '$1[已隐藏]');
}
function historyForModel(messages,redact=redactSecrets) {
  if (!Array.isArray(messages)) return [];
  const filtered=[];
  for (const row of messages.slice(-64)) {
    if (!T.plain(row) || !['user','assistant'].includes(row.role)) continue;
    const text=typeof row.text==='string'?row.text:row.content;
    if (typeof text!=='string' || !text.trim()) continue;
    filtered.push({role:row.role,text:redact(text)});
  }
  // The store already picked a few relevant older quotations. Filter first,
  // then share the budget so a long recent exchange cannot erase those facts.
  const selected=filtered.length>24?[...filtered.slice(0,4),...filtered.slice(-20)]:filtered;
  const perMessage=Math.min(1200,Math.floor(12000/Math.max(1,selected.length)));
  return selected.map(row=>({...row,text:row.text.slice(0,perMessage)}));
}
function modelDraftStatus(status) {
  if (!T.plain(status) || !Array.isArray(status.actions)) return null;
  const actions=status.actions.slice(0,6).filter(row=>T.plain(row) && Number.isSafeInteger(row.index) && row.index>=0 && row.index<6 && ['pending','committed'].includes(row.status)).map(row=>T.copy(row,['index','type','status','savedTaskId']));
  return {actions,...(Number.isSafeInteger(status.sourceRevision)?{sourceRevision:status.sourceRevision}:{}),...(typeof status.familyDay==='string' && /^\d{4}-\d{2}-\d{2}$/.test(status.familyDay)?{familyDay:status.familyDay}:{})};
}
function draftState(draft,status) {
  const summary=modelDraftStatus(status);
  if (!summary) return {draft,status:null,committed:false};
  const actions=summary.actions;
  const committed=new Set(actions.filter(row=>row.status==='committed').map(row=>row.index));
  if (!T.plain(draft)) return {draft:null,status:summary,committed:committed.size>0};
  if (draft.kind!=='steps') return {draft:committed.has(0)?null:draft,status:summary,committed:committed.size>0};
  const steps=Array.isArray(draft.steps)?draft.steps.filter((row,index)=>!committed.has(index)):[];
  return {draft:steps.length?T.joinSteps(steps):null,status:summary,committed:committed.size>0};
}
function safeDraft(draft) {
  if (!T.plain(draft)) return null;
  // A saved draft is conversation data, including committed steps. Do not
  // re-interpret it against today's state or lose its original step indexes.
  if (draft.kind==='action' && T.plain(draft.action)) return {...T.copy(draft,['kind','suggestedCategoryName']),action:T.copy(draft.action,['type','payload'])};
  if (draft.kind==='form') return T.copy(draft,['kind','form','fields','missing','question']);
  if (draft.kind==='steps' && Array.isArray(draft.steps)) return {kind:draft.kind,steps:draft.steps.slice(0,6).map(safeDraft)};
  if (draft.kind==='answer') return T.copy(draft,['kind','scope','answer','query','after','deferred']);
  if (draft.kind==='clarify') return T.copy(draft,['kind','question']);
  if (draft.kind==='route') return T.copy(draft,['kind','route']);
  return null;
}
function recentText(options) {
  return (Array.isArray(options.messages)?options.messages:[]).filter(row=>row && row.role==='user' && typeof (row.text || row.content)==='string').slice(-1).map(row=>row.text || row.content).join('\n');
}
const redemptionNumber='[0-9０-９零〇一二两三四五六七八九十百千万亿负点.．+＋－−-]+';
const redemptionUnit='[本份件个张支盒套枚包块条袋瓶杯次辆台双把颗粒根只束朵册幅棒罐卷盘串副]';
const startsWithNumber=new RegExp('^'+redemptionNumber);
const endsWithUnparsedCount=new RegExp(redemptionNumber+'\\s*[\\u4e00-\\u9fff]$');
const beforeReward=new RegExp('^('+redemptionNumber+')\\s*'+redemptionUnit);
const afterReward=new RegExp('('+redemptionNumber+')\\s*'+redemptionUnit+'$');
const markedInquiryCount=new RegExp('(?:[×xXｘＸ＊*]\\s*('+redemptionNumber+')\\s*'+redemptionUnit+'?|[（(]\\s*('+redemptionNumber+')\\s*'+redemptionUnit+'?\\s*[）)])');
const markedCount=new RegExp(markedInquiryCount.source+'$');
const spokenRewardCount=new RegExp('('+redemptionNumber+')\\s*([\\u4e00-\\u9fff])?','g');
const inquiryBoundary=/[，,？?。！!；;]/;
const pricePredicate=/^(?:分别|一共|总共|合计|总计|总价|共)?(?:需要|要|得)?(?:花费?|扣除?|消耗)?(?:多少(?:个)?(?:积分|分|钱)?|几分)$/;
const eligibilityPredicate=/^(?:的话)?(?:我)?(?:现在)?(?:还)?(?:(?:够不够|够)(?:积分|分)?|差(?:多少(?:个)?(?:积分|分)?|几分)|行不行|行|可不可以|可以|能否|能不能|能|可|是否可以|是否能)(?:申请)?(?:兑换|换)?$/;
function inquiryPredicate(tail) {
  return tail.split(/[吗么呢嘛啊]/).every(part=>{
    const body=part.replace(/不$/,'');
    return !body || pricePredicate.test(body) || eligibilityPredicate.test(body);
  });
}
const recipient='(?:弟弟|妹妹|弟妹|哥哥|姐姐|兄妹|小朋友|同学|朋友|孩子|爸爸|妈妈|他|她|我|你)们?';
const sharing=new RegExp('^(?:分|送|分享)给'+recipient+'(?:(?:和|与|、)'+recipient+')*(?:以?后)?');
function giftCountTail(tail,reward) {
  if (tail.startsWith(reward.name.slice(-1))) tail=tail.slice(1);
  return inquiryPredicate(tail.replace(sharing,''));
}
const budgetLead=new RegExp('^(?:我)?(?:现在)?(?:有|还有|用|剩|剩下)?'+redemptionNumber+'(?:个)?(?:积分|分)[，,]?(?=(?:够不够|够|可不可以|可以|能不能|能|可)?(?:申请)?(?:兑换|换)'+redemptionNumber+')');
const countLead=/^(?:我)?(?:现在)?(?:还)?(?:够不够|够|能不能|可不可以|可以|能否|能|想|要|可)?(?:申请)?(?:兑换|换|拿|来|要|共|合计|总计)?$/;
const otherItemCount=new RegExp(redemptionNumber+'(?!个?(?:积分|分(?!给)))'+redemptionUnit);
const purchaseCount=new RegExp('(?:买|拿|要|换)'+redemptionNumber+'(?!个?(?:积分|分(?!给)))[\\u4e00-\\u9fff]');
const totalLabel='(?:一共|总共|合计|总计|共计|总价|共)';
const debitVerb='(?:扣除?|扣掉|减去?|减掉|消耗|花费?|支付)';
const priceAmount='\\s*[:：]?\\s*('+redemptionNumber+')\\s*(?:个)?(?:积分|分)$';
const redemptionCost=new RegExp('[，,\\s]*(?:'+totalLabel+'\\s*(?:为|是|需要?|要)?\\s*'+debitVerb+'?|'+debitVerb+')'+priceAmount);
const unitCost=new RegExp('[，,\\s]*(?:每'+redemptionUnit+'|单价)\\s*(?:扣除?|减去?|为|是)?'+priceAmount);
const quantityRange=new RegExp(redemptionNumber+'\\s*(?:至|到|~|～|/|－|–|—|-)\\s*'+redemptionNumber+'\\s*'+redemptionUnit);
const applyForReward=/^(?:(?:那就|那|请|帮我)\s*)*申请(?:兑换)?(?:吧)?[。！!\s]*$/;
const leadingPrice=new RegExp('^(?:用|花)?\\s*('+redemptionNumber+')\\s*(?:积分|分)\\s*(?=兑换|换)');
const priceRule=new RegExp('^('+redemptionNumber+')\\s*(?:积分|分)\\s*(?:可以|可|能)\\s*(?:兑换|换)\\s*(.+)$');
const priceReply=new RegExp('^(?:每'+redemptionUnit+'\\s*)?('+redemptionNumber+')\\s*(?:积分|分)(?:\\s*(?:一|1|１)'+redemptionUnit+')?$');
const endsWithUnit=new RegExp(redemptionUnit+'$');
const listedPrice=new RegExp('[，,\\s]*(?:每'+redemptionUnit+'|单价|价格)?\\s*('+redemptionNumber+')\\s*(?:积分|分)$');
const listReward=/^(?:(?:请|帮我)\s*)*(?:增加|添加|新增|新建|上架)\s*(?:可?兑换)?礼品\s*[，,:：]?\s*(.+)$/;
const endPunctuation=/[。！!\s]+$/;
function redemptionInteger(token) {
  const number=token.normalize('NFKC');
  if (!/^\d+$|^(?:[一二两三四五六七八九]百(?:零[一二三四五六七八九]|[一二三四五六七八九]十[一二三四五六七八九]?)?|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])$/.test(number)) return 0;
  return T.numericValues(number+'分')[0];
}
function redemptionInquiry(text) {
  if (!/兑|换|礼品|还差|差多少/.test(text)) return false;
  if (/(?:多少(?:个)?(?:积分|分|钱)|几分)[呢啊吗？?。！!\s]*$/.test(text)) return true;
  const declined=/(?:不要|不用|不必|不想|不需要|不是|别|先不|没(?:有)?|未)(?:再|直接|帮我|替我|给我|现在)*(?:\s*用?\s*[0-9０-９一二两三四五六七八九十百]+\s*(?:积分|分))?\s*(?:换|兑|扣|减)/.test(text);
  return T.noRedemption(text) || declined || /还差|差多少|够不够|够.*换|(?:能不能|能否|是否可以|可以|能)(?:申请)?(?:换|兑)|可兑换|换什么|礼品.*(?:条件|资格|价格|多少)|(?:查看|看看).*礼品|^(?:如果|假如|假设|要是|例如|比如)|[？?]|(?:吗|么|呢)[。！!\s]*$/.test(text);
}
function namedRewardQuantity(text,reward) {
  const index=text.indexOf(reward.name);
  if (index<0) return undefined;
  const before=text.slice(0,index).trimEnd().replace(/[“「《"]$/,'').trimEnd();
  const after=text.slice(index+reward.name.length).trimStart().replace(/^[”」》"]?[，,。\s]*/,'');
  if (quantityRange.test(before) || quantityRange.test(after)) return 0;
  const counts=[];
  const prefix=afterReward.exec(before);
  if (prefix) counts.push(prefix[1]);
  else if (endsWithUnparsedCount.test(before)) return 0;
  const rest=after.replace(/\s/g,'').replace(budgetLead,'').replace(markedInquiryCount,(_,plain,bracketed)=>(plain || bracketed)+'件');
  if (/[×＊*xXｘＸ]/.test(rest)) return 0;
  for (const match of rest.matchAll(spokenRewardCount)) {
    const [,number,unit]=match;
    if (number==='一' && unit==='共') continue;
    if (!unit) return 0;
    const tail=rest.slice(match.index+match[0].length).split(inquiryBoundary,1)[0];
    const suffix=(unit+tail).replace(/^个/,'');
    const points=/^(?:积分|分)/.exec(suffix);
    if (points && inquiryPredicate(suffix.slice(points[0].length))) continue;
    if (!endsWithUnit.test(unit) || !countLead.test(rest.slice(0,match.index)) || !giftCountTail(tail,reward)) return 0;
    counts.push(number);
  }
  if (!counts.length) {
    const prior=before.replace(/\s/g,'');
    return otherItemCount.test(prior) || purchaseCount.test(prior)?0:1;
  }
  return counts.length===1?redemptionInteger(counts[0]):0;
}
function giftPrefixQuestion(item) {
  return T.clarify('想兑换「礼品'+item+'」还是「'+item+'」？请用引号指定完整名称。');
}
function rewardInquiryResult(text,state,now,context,readArgs={}) {
  const matches=T.namedMatches(state.rewards,text,'name');
  if (matches.length>1) return T.clarify('有多个符合描述的礼品，请说完整名称。');
  const reward=matches[0] || state.rewards.find(row=>row.id===context?.targetId);
  if (reward && reward.name!=='书' && text.includes('礼品'+reward.name)) return giftPrefixQuestion(reward.name);
  const quantity=reward && namedRewardQuantity(text,reward);
  if (quantity===0) return T.clarify('请核对礼品数量和名称。');
  return T.executeTool('read_rewards',reward?{...readArgs,rewardId:reward.id,...(quantity?{quantity}:{})}:{...readArgs,onlyEligible:readArgs.onlyEligible || /能换什么|可以换什么/.test(text)},state,now);
}
function splitRewardQuantity(name) {
  const match=markedCount.exec(name) || beforeReward.exec(name) || afterReward.exec(name);
  if (!match) return null;
  const base=(name.slice(0,match.index)+name.slice(match.index+match[0].length)).trim().replace(/^[，,]\s*|[，,]$/g,'').trim();
  return {base,quantity:redemptionInteger(match[1] || match[2])};
}
const priceFragment=new RegExp(totalLabel+'|单价|价格|每'+redemptionUnit+'|'+redemptionNumber+'(?:个)?(?:积分|分)'+
  '|(?:总|[合加](?:起来|一起)|需要?|要|应当|应该|只|才|得|再|这次|本次|'+debitVerb+')$');
function extendsGiftWithPrice(name,rewards) {
  return rewards.some(row=>{
    const prefix=row.name.trim();
    return name.startsWith(prefix) && priceFragment.test(name.slice(prefix.length).replace(/\s/g,''));
  });
}
function parseRewardInstruction(text,state) {
  const body=text.trim().replace(endPunctuation,'').replace(/^(?:(?:你好[，,]?|您好[，,]?|请你?|帮我|麻烦你?|给我|我要|我想要?|现在)\s*)*/,'');
  const front=leadingPrice.exec(body);
  const command=/^(直接)?(兑换|换)(.+)$/.exec(front?body.slice(front[0].length):body);
  if (!command || redemptionInquiry(text)) return null;
  let name=command[3].trim(), quantity=1;
  let unitPoints, quotedTotal=front?redemptionInteger(front[1]):undefined;
  if (front && !quotedTotal) return T.clarify('兑换积分需要是正整数，请核对价格。');
  for (;;) {
    const unit=unitCost.exec(name), price=unit || redemptionCost.exec(name);
    if (!price) break;
    if (unit ? unitPoints!==undefined : quotedTotal!==undefined) return T.clarify('听到了多个价格，请核对每件单价和合计扣分。');
    const value=redemptionInteger(price[1]);
    if (!Number.isSafeInteger(value) || value<1) return T.clarify('兑换积分需要是正整数，请核对价格。');
    if (unit) unitPoints=value; else quotedTotal=value;
    name=name.slice(0,price.index).trim();
  }
  const hasPrice=unitPoints!==undefined || quotedTotal!==undefined;
  const catalogHas=value=>state.rewards.some(row=>row.name.trim()===value);
  let count=splitRewardQuantity(name);
  if (name.startsWith('礼品') && !catalogHas(name) && !(count && catalogHas(count.base))) {
    const item=name.slice(2).trim();
    if (beforeReward.test(item) || count && catalogHas(item)) {
      name=item;
      count=splitRewardQuantity(item);
    }
  }
  if (quantityRange.test(name)) return T.clarify('这次兑换多少件？请给一个确定的数量。');
  if (count) {
    if (catalogHas(name)) {
      if (catalogHas(count.base)) return T.clarify('目录里有「'+count.base+'」和「'+name+'」。请用引号指定礼品，例如“兑换「'+count.base+'」×'+count.quantity+'”或“兑换「'+name+'」”。');
      count=null;
    } else {
      quantity=count.quantity;
      name=count.base;
    }
  }
  if (name.startsWith('礼品') && !catalogHas(name)) {
    const item=name.slice(2).trim();
    if (/^礼品\s/.test(name) || item==='书') name=item;
    else if (catalogHas(item)) return giftPrefixQuestion(item);
  }
  const quoted=/^(?:礼品\s*)?[“「《"](.+)[”」》"]$/.exec(name);
  if (quoted) name=quoted[1].trim();
  const known=catalogHas(name);
  if (!quoted && !known && extendsGiftWithPrice(name,state.rewards)) {
    return T.clarify('请核对礼品名称和价格。如果要兑换新礼品，请用引号标出完整名称。');
  }
  if (count && !known && (beforeReward.test(name) || afterReward.test(name) || markedCount.test(name))) return T.clarify('听到了多个数量，请核对要兑换几件。');
  const possibleCount=!count && (startsWithNumber.test(name) && name.replace(startsWithNumber,'').trim().length>1 ||
    endsWithUnparsedCount.test(name) && name.replace(endsWithUnparsedCount,'').trim().length>0);
  if (!quoted && !known && (possibleCount || state.rewards.some(row=>name.startsWith(row.name) && startsWithNumber.test(name.slice(row.name.length))))) {
    return T.clarify('请分别说明礼品完整名称和数量，例如“兑换玩具车两件”。');
  }
  if (!quoted && !known && !hasPrice && (!count && command[2]==='换' || /记录|申请|审批|历史|明细|清单|列表|设置|规则|有什么|有哪些|条件|资格|^礼品$|^积分$/.test(name))) return null;
  const unclear=!quoted && !known && /[×＊*]|[xXｘＸ]\s*[-+.\d０-９]|[（(]\s*[-+.\d０-９一二两三四五六七八九十]|[，,、。！？?!；;和或与]|(?:扣|减).*(?:积分|分)|还是|以及|分别|(?:各|是|要|需要|应当|应该)$|^(?:这个|那个|它)$/.test(name);
  if (!name || name.length>120 || unclear) {
    return T.clarify('请说一个礼品的完整名称、数量和合计扣分。');
  }
  const total=unitPoints===undefined ? quotedTotal : unitPoints*quantity;
  if (!Number.isSafeInteger(quantity) || quantity<1 || hasPrice && !Number.isSafeInteger(total)) return T.clarify('兑换数量和合计扣分各是多少？请使用正整数。');
  if (quotedTotal!==undefined && quotedTotal!==total) return T.clarify('单价乘以数量与合计扣分不同，请核对后再兑换。');
  return {name,quantity,total,direct:hasPrice || !!count || !!command[1]};
}
function giftPriceQuestion(intent,name,quantity) {
  const question='「'+name+'」每件需要多少积分？';
  return {...T.clarify(question),giftPrice:{intent,name,quantity}};
}
function prepareReward(spec,state,now) {
  if (!spec || spec.kind) return spec;
  const {name,quantity,total,direct}=spec;
  const matches=state.rewards.filter(row=>row.name.trim()===name);
  if (matches.length>1) return T.clarify('有多个名为「'+name+'」的礼品，请从礼品页选择一项。');
  if (total===undefined && !matches.length) return giftPriceQuestion('redeem',name,quantity);
  if (!direct) return T.executeTool('draft_redemption_request',{rewardId:matches[0].id},state,now);
  return T.executeTool('draft_direct_redemption',{rewardName:name,quantity,...(total===undefined?{}:{totalPoints:total})},state,now);
}
function rewardInstruction(text,state,now) {
  return prepareReward(parseRewardInstruction(text,state),state,now);
}
function prepareListing(name,points,state,now) {
  if (!name || name.length>120 || /[，,、。！？?!；;]/.test(name)) return T.clarify('要设置哪一项礼品？请说完整名称。');
  const matches=state.rewards.filter(row=>row.name.trim()===name);
  if (matches.length>1) return T.clarify('有多个名为「'+name+'」的礼品，请从礼品页选择一项。');
  if (points===undefined) return giftPriceQuestion('list',name,1);
  if (!Number.isSafeInteger(points) || points<1) return T.clarify('「'+name+'」每件的价格需要是正整数，请核对后重新设置。');
  return T.executeTool('draft_reward',{name,points,...(matches.length?{id:matches[0].id}:{})},state,now);
}
function pendingGiftPrice(previous,options,state) {
  if (previous?.role!=='assistant' || previous.result?.kind!=='clarify') return null;
  if (previous.result.giftPrice) return previous.result.giftPrice;
  const question=clean(previous.result.question);
  if (!/单价|定价|每.*(?:几分|多少分|多少积分)|多少(?:积)?分|几分/.test(question)) return null;
  const prior=recentText(options).replace(endPunctuation,'');
  const listing=listReward.exec(prior);
  if (listing) return {intent:'list',name:listing[1].trim(),quantity:1};
  const exchange=parseRewardInstruction(prior,state);
  if (exchange?.name && exchange.total===undefined && (exchange.quantity===1 || /单价|每/.test(question))) {
    return {intent:'redeem',name:exchange.name,quantity:exchange.quantity};
  }
  return null;
}
function giftDialogue(text,state,now,options) {
  const body=text.trim().replace(endPunctuation,'');
  const inquire=/^(?:请问\s*)?(?:兑换|换)(.+?)(?:一共|合计|总共)?(?:需?要|得)?(?:花|扣|用|消耗)?(?:多少(?:个)?(?:积分|分|钱)|几(?:积分|分))\s*[呢啊吗？?]*$/.exec(body);
  if (inquire) {
    const spec=parseRewardInstruction('兑换'+inquire[1].trim(),state);
    if (!spec) return rewardInquiryResult(text,state,now,options.context);
    if (spec.kind) return spec;
    const {name,quantity}=spec;
    const matches=state.rewards.filter(row=>row.name.trim()===name);
    if (matches.length===1) {
      const reward=matches[0], lookup=T.executeTool('read_rewards',{rewardId:reward.id},state,now);
      if (quantity===1) return lookup;
      const total=reward.points*quantity;
      if (!Number.isSafeInteger(total)) return T.clarify('兑换数量过大，请核对。');
      return {...lookup,answer:name+'每件 '+reward.points+' 分，'+quantity+' 件合计 '+total+' 分。',
        giftQuote:{rewardId:reward.id,quantity,totalPoints:total}};
    }
    return matches.length?T.clarify('有多个名为「'+name+'」的礼品，请从礼品页选择一项。'):
      {kind:'answer',answer:'礼品清单里没有「'+name+'」的价格。'};
  }
  const decline=/^(?:(?:请|先|暂时)\s*)*(?:不要|不用|不想|不必|别|不再)(?:再|帮我)?\s*(.+)$/.exec(body);
  const declinedListing=decline && listReward.exec(decline[1]);
  if (declinedListing) {
    const current=options.draft?.action;
    const sameListing=current?.type==='reward.save' && current.payload.reward.name===declinedListing[1].trim();
    return {kind:'answer',answer:'好的，这次不办理礼品上架。',...(sameListing?{cancelDraft:true}:{})};
  }
  const previous=Array.isArray(options.messages)?options.messages.at(-1):null;
  const reply=priceReply.exec(body);
  if (reply) {
    const pending=pendingGiftPrice(previous,options,state);
    if (!pending) return endsWithUnit.test(body)?T.clarify('这是哪个礼品的单价？请说明要上架礼品还是兑换。'):null;
    const points=redemptionInteger(reply[1]);
    if (!points) return giftPriceQuestion(pending.intent,pending.name,pending.quantity);
    return pending.intent==='list'?prepareListing(pending.name,points,state,now):
      prepareReward({name:pending.name,quantity:pending.quantity,total:points*pending.quantity,direct:true},state,now);
  }
  const listing=listReward.exec(body);
  const asking=/[?？]|什么|哪些|多少|几分|几件|(?:吗|呢|么)$/.test(body);
  if (listing && !asking) {
    const name=listing[1].trim(), price=listedPrice.exec(name);
    if (price) return prepareListing(name.slice(0,price.index).trim(),redemptionInteger(price[1]),state,now);
    const quoted=previous?.role==='assistant' && !previous.result?.cancelDraft && parseRewardInstruction(recentText(options),state);
    return prepareListing(name,quoted?.name===name && Number.isInteger(quoted.total/quoted.quantity)?quoted.total/quoted.quantity:undefined,state,now);
  }
  const rule=priceRule.exec(body);
  if (rule && !asking) {
    const item=rule[2].trim(), count=beforeReward.exec(item);
    const name=count?item.slice(count[0].length).trim():item;
    const quantity=count?redemptionInteger(count[1]):1;
    return prepareListing(name,redemptionInteger(rule[1])/quantity,state,now);
  }
  const inquiry=/^(?:请问)?(?:我|我们|现在)?(?:能不能|能否|是否可以|可以|能)?(?:申请)?(?:兑换|换)(.+?)(?:吗|么|呢)?[？?]*$/.exec(body);
  if (inquiry && (asking || /(?:能不能|能否|是否可以|可以|能)(?:申请)?(?:兑换|换)/.test(body)) && !rule) {
    const spec=parseRewardInstruction('兑换'+inquiry[1],state);
    if (spec?.kind) return spec;
    if (spec && (spec.quantity>1 || /[“「《"]/.test(inquiry[1]))) {
      const matches=state.rewards.filter(row=>row.name.trim()===spec.name);
      return matches.length===1?T.executeTool('read_rewards',{rewardId:matches[0].id,quantity:spec.quantity},state,now):
        T.clarify('请核对要查询的礼品完整名称。');
    }
  }
  const application=/^(?:请|帮我)?申请兑换(.+)$/.exec(body);
  if (application && !redemptionInquiry(body)) {
    const spec=parseRewardInstruction('兑换'+application[1],state);
    if (spec?.kind) return spec;
    const matches=state.rewards.filter(row=>row.name.trim()===spec?.name);
    if (spec?.total!==undefined || matches.length!==1) return T.clarify('申请需要选定已上架的礼品和数量，并按当前价格核对。');
    return T.executeTool('draft_redemption_request',{rewardId:matches[0].id,...(spec.quantity>1?{quantity:spec.quantity}:{})},state,now);
  }
  if (rule || listing && asking) return rewardInquiryResult(text,state,now,options.context);
  return rewardInstruction(text,state,now);
}
function rewardContinuation(state,now,options) {
  const messages=(Array.isArray(options.messages)?options.messages:[]).filter(T.plain);
  const index=messages.findLastIndex(row=>row.role==='user' && !applyForReward.test(clean(row.text || row.content)));
  const previous=index<0?'':clean(messages[index].text || messages[index].content);
  const replies=messages.slice(index+1).filter(row=>row.role==='assistant');
  const reply=replies.findLast(row=>T.plain(row.result) && ['action','steps'].includes(row.result.kind));
  const command=rewardInstruction(previous,state,now);
  const result=reply?.result || ((!previous || command) && !replies.some(row=>row.result)?options.draft:null);
  const rows=result?.kind==='steps'?result.steps:[result];
  const cards=rows.filter(row=>['reward.redeem','redemption.request'].includes(row?.action?.type));
  if (cards.length===1) {
    const card=cards[0], position=rows.indexOf(card), committed=card.receipt || (reply?reply.committed || reply.committedIndexes?.includes(position):
      options.draftStatus?.actions?.some(row=>row.index===position && row.status==='committed'));
    const sameAction=(left,right)=>left && right && left.type===right.type &&
      ['rewardId','rewardName','expectedPoints'].every(key=>left.payload[key]===right.payload[key]) &&
      (left.payload.quantity ?? 1)===(right.payload.quantity ?? 1);
    if (committed) {
      const notice=card.action.type==='reward.redeem'?'这笔礼品已兑换':'这笔兑换申请已提交';
      return {kind:'answer',answer:notice+'。'+(card.receipt?.summary || card.summary || '可以在兑换记录里查看。')};
    }
    const matchesCommand=!command?.action || sameAction(card.action,command.action);
    const active=options.draft?.kind==='steps'?options.draft.steps:[options.draft];
    const hasCard=active.some(step=>sameAction(step?.action,card.action)) &&
      (!reply?.turnId || !options.draftStatus?.turnId || reply.turnId===options.draftStatus.turnId);
    if (!matchesCommand || options.draftStatus?.stale || !hasCard) {
      return command || T.clarify('请重新说一次要兑换的礼品和数量，以便按当前记录核对。');
    }
    return {kind:'answer',answer:'这笔兑换已有待核对的卡片，请打开上一张卡片继续确认。'};
  }
  if (cards.length>1) return T.clarify('有多笔兑换，请打开要办理的那张卡片。');
  if (command) return command;
  const lastResult=replies.at(-1)?.result;
  if (lastResult?.giftQuote) return T.executeTool('draft_direct_redemption',lastResult.giftQuote,state,now);
  const steps=lastResult?.kind==='steps'?lastResult.steps:[lastResult];
  const queries=steps.filter(step=>step?.query?.type==='rewards');
  const rewardId=queries.length===1?queries[0].query.rewardId:!previous && options.context?.targetId;
  const reward=state.rewards.find(row=>row.id===rewardId);
  if (reward) {
    const stated=namedRewardQuantity(previous,reward);
    const quantity=queries[0]?.query.quantity ?? stated;
    if (stated===0 || stated!==undefined && stated!==quantity) return T.clarify('请核对申请的礼品数量。');
    return T.executeTool('draft_redemption_request',{rewardId,...(quantity>1?{quantity}:{})},state,now);
  }
  return T.clarify('想申请哪个礼品？请说完整名称。');
}
function matchesGiftReceipt(spec,action,state) {
  if (!spec?.name || action.type!==(spec.direct?'reward.redeem':'redemption.request')) return false;
  const payload=action.payload, matches=state.rewards.filter(row=>row.name.trim()===spec.name);
  if ((payload.quantity ?? 1)!==spec.quantity || matches.length>1) return false;
  if (payload.rewardId ? matches[0]?.id!==payload.rewardId : payload.rewardName!==spec.name) return false;
  if (!spec.direct) return true;
  const total=spec.total ?? (matches[0] && matches[0].points*spec.quantity);
  return total===payload.expectedPoints;
}
function rewardOrderSpec(text,state) {
  const normalized=text.trim().replace(endPunctuation,'');
  const application=/^(?:请|帮我)?申请(兑换.+)$/.exec(normalized);
  const spec=parseRewardInstruction(application?application[1]:normalized,state);
  return application && spec?.name?{...spec,direct:false}:spec;
}
function explicitRedemption(text,state,now,options) {
  if (options.context?.scope && options.context.scope!=='general' || /(?:然后|另外|顺便|同时|并且|[；;]|[，,]\s*再)/.test(text)) return null;
  if (applyForReward.test(text.trim())) return rewardContinuation(state,now,options);
  const messages=Array.isArray(options.messages)?options.messages:[];
  const normalized=text.trim().replace(endPunctuation,'');
  const last=messages.at(-1);
  const repeat=/^(?:再办一笔|再来一单|再来一次|再兑一次|再兑换一次)(?:[，,：:\s]+|$)/.exec(normalized);
  if (repeat && normalized.slice(repeat[0].length)) return giftDialogue(normalized.slice(repeat[0].length),state,now,options);
  if (last?.role==='assistant' && last.result?.repeatGift && (repeat || /^(?:对|是|是的|确认)$/.test(normalized))) {
    return giftDialogue(last.result.repeatGift,state,now,options);
  }
  const spec=rewardOrderSpec(normalized,state);
  if (!repeat && !spec?.name) return giftDialogue(text,state,now,options);
  for (let i=messages.length-1;i>0;i--) {
    const reply=messages[i], prior=messages[i-1];
    if (reply?.role!=='assistant' || prior?.role!=='user') continue;
    const steps=reply.result?.kind==='steps'?reply.result.steps:[reply.result];
    const committed=steps.filter((step,index)=>['reward.redeem','redemption.request'].includes(step?.action?.type) &&
      (step.receipt || reply.committed || reply.committedIndexes?.includes(index)));
    if (repeat && reply===last && committed.length>1) return T.clarify('要再办哪一项礼品？请说名称和数量。');
    for (const {action} of committed) {
      if (repeat && reply===last) {
        const {rewardId,rewardName,quantity,expectedPoints}=action.payload;
        if (action.type==='redemption.request') return T.executeTool('draft_redemption_request',{rewardId,...(quantity?{quantity}:{})},state,now);
        return T.executeTool('draft_direct_redemption',{...(rewardId?{rewardId}:{rewardName}),quantity:quantity ?? 1,totalPoints:expectedPoints},state,now);
      }
      if (matchesGiftReceipt(spec,action,state)) {
        return {kind:'answer',answer:'这笔'+(action.type==='reward.redeem'?'礼品已兑换':'兑换申请已提交')+'。要再办一笔吗？',repeatGift:normalized};
      }
    }
  }
  return giftDialogue(text,state,now,options);
}
function legacyNow(now) { const parts=M.calendarParts(now,T.ZONE); return new Date(parts.date+'T'+parts.time+':00'); }
function applyCorrection(text,state,now,options) {
  const draft=T.activeDraft(options);
  if (!draft || !T.sameDraftCorrection(text,draft)) return null;
  const scores=T.numericValues(text), p=draft.fields || draft.action && draft.action.payload;
  if (!p) return null;
  const type=draft.kind==='form'?'pointItem.save':draft.action.type, source=p.item || p.reward || p.task || p;
  if (type==='points.add' || type==='pointItem.save') {
    const fields={...source}; delete fields.itemId; delete fields.at;
    const toRule=/不是(?:这次|今天)|以后|每次|每天|(?:改成|改为|是|要)(?:常用|规则)|只(?:设置|建|存).*规则/.test(text) && !/不是规则|不要规则|只(?:加|记)这次|只(?:加|记)一次/.test(text);
    const toAward=/不是(?:规则|以后|每天|每次)|不要规则|(?:只|就)(?:加|记|给)?(?:这次|今天|一次)|这次(?:实际)?(?:加|给|记)|一次性/.test(text);
    if (scores.length===1) fields.points=scores[0];
    if (scores.length>1) return T.clarify('听到了多个分值，这个候选最后使用多少分？');
    const rename=/(?:行为名称|名称|名字|改名)(?:改为|改成|是|为|叫)?\s*[:：]?\s*([^，,。；;]+)/.exec(text);
    if (rename) fields.name=rename[1].trim();
    if (!fields.name && !scores.length && /每天|每次|阅读|读书|整理/.test(text)) fields.name=text.replace(/^(?:行为|名称)[:：]?/,'').trim();
    if (/停用|禁用/.test(text)) fields.enabled=false;
    else if (/启用/.test(text)) fields.enabled=true;
    if (toRule || type==='pointItem.save' && !toAward) return T.normalizeAction({type:'pointItem.save',payload:{item:fields}},state,now);
    delete fields.id; delete fields.enabled;
    // A template preset is not proof that its reason happened this time.
    if (type==='pointItem.save') delete fields.reason;
    const selection=draft.suggestedCategoryName && !rename ? A.namedPointCategory(state,draft.suggestedCategoryName,false) : null;
    return T.normalizeAction({type:'points.add',payload:fields},state,now,selection?{requestedCategory:selection}:undefined);
  }
  if (type==='reward.save' && scores.length===1) return T.normalizeAction({type,payload:{reward:{...source,points:scores[0]}}},state,now);
  if (type==='task.save') {
    const normalized=A.interpret(text,state,legacyNow(now));
    if (normalized.kind==='action' && normalized.action.type==='task.save') return T.normalizeAction({type,payload:{task:{...source,...normalized.action.payload.task}}},state,now);
    // Reuse the existing time/date parser on a synthetic instruction, never by
    // applying the draft to state or inventing a durable task id.
    if (/\d[:：]\d|点|时|明天|后天|今天|全天/.test(text)) {
      const phrase=(/今天|明天|后天|\d{4}-\d|\d月|周[一二三四五六日天]/.test(text)?'':source.date+' ')+text.replace(/^(?:不对|不是|改成|改为|改到|调整为|那)/,'')+'提醒'+source.title;
      const parsed=A.interpret(phrase,state,legacyNow(now));
      if (parsed.kind==='action' && parsed.action.type==='task.save') return T.normalizeAction({type,payload:{task:{...source,...parsed.action.payload.task}}},state,now);
    }
  }
  return null;
}
function localAwardNotation(text,state,now) {
  const amount=/[，,\s]*(加|给|奖励|记|[+＋])\s*([零〇一二两三四五六七八九十百\d０-９]+)\s*(分(?!钟)|份)[。.!！，,\s]*$/.exec(text);
  const symbolic=/[+＋]\s*[-－−+＋.．\s]*[零〇一二两三四五六七八九十百\d０-９][零〇一二两三四五六七八九十百\d０-９+\-＋－−=＝*×÷/.．点\s]*(?:积分|分|份)(?=$|[\s，,。.!！？?；;]|吗|呢|还是)/.test(text);
  if (!symbolic && !(amount && (amount[3]==='份' || /[０-９]/.test(amount[2])))) return null;
  const unclear=()=>T.clarify('请明确本次加分的行为和一个正整数分值。');
  if (!amount) return unclear();
  const behavior=text.slice(0,amount.index).trim().replace(/^(?:请(?!问)(?:你)?\s*)?(?:帮我\s*)?(?:给孩子\s*|孩子\s*)?(?:今天|这次|刚才)?\s*/,'')
    .replace(/^(?:行为名称|行为|名称)\s*[:：]\s*/,'').replace(/^[，,。:：\s]+|[，,。:：\s]+$/g,'');
  // Recognize a whole award sentence, never replace arbitrary plus signs.
  if (!/[\p{L}]/u.test(behavior) || /^[零〇一二两三四五六七八九十百千万亿\d０-９\s]+$/.test(behavior) ||
      /[+＋\-－−=＝*×÷/？?]/.test(behavior) || /^(?:给我|给孩子|给他|给她|孩子|他|她|这次|今天|一次|加分|奖励|积分)$/.test(behavior) ||
      /[零〇一二两三四五六七八九十百\d０-９]+\s*(?:积分|分(?!钟))/.test(behavior)) return unclear();
  const intent=behavior.replace(/^(?:(?:我想要?|我要|想要?|请你|请(?!问)|麻烦你?|劳驾|你能|能(?:不能)?|可(?:不可以|以)|帮我|帮忙|帮助我)[，,\s]*)+/,'');
  const queryPrefix=/^(?:查询|查看|查一下|查一查|看看|看一下|请问|问一下|如果|假如|假设|要是|例如|比如|能否|是否|能不能|可不可以)/;
  const questionOrExample=queryPrefix.test(behavior) || queryPrefix.test(intent) ||
    /(?:吗|呢|么|是否|能否|能不能|可不可以|要不要|该不该)$/.test(behavior);
  const calculation=/^(?:计算|算一下|算一算)\s*[零〇一二两三四五六七八九十百\d０-９]/.test(intent) ||
    /^[零〇一二两三四五六七八九十百千万亿\d０-９\s加减乘除]+$/.test(behavior);
  const declined=/(?:不要|别|不用|无需|不必|不需要|没必要|不能|不该|不想|不打算|不再|禁止|没有|没|未)(?:再|先|继续|现在|暂时)*\s*(?:给|加|奖励|记)/.test(behavior) ||
    /(?:不要|别|不用|无需|不必|不需要|没必要|不想|不打算|不能|不该|不|没|未)(?:再|先|继续|现在|暂时)*(?:给|加|奖励|记)?(?:了|吧)?$/.test(behavior);
  // “份” also counts portions. Only infer points for a complete behavior name.
  const dailyHabit=/^(?:自己|主动|自主|独立)?(?:刷牙|洗脸|洗手|穿衣服|叠被子|整理书包|阅读|读书|做家务|睡觉)$/;
  const knownBehavior=value=>dailyHabit.test(value) || state.pointItems.some(item=>item.enabled && item.name===value);
  const notDone=/^(?:自己|孩子)?(?:没有|没|未|不想|不要|别|不)(.+)$/.exec(behavior);
  // Preserve positive habit descriptions without treating unfinished acts as awards.
  const positiveNegative=knownBehavior(behavior) || /^(?:没有|没)挑食$/.test(behavior) ||
    /^(?:不用|无需|不必|不需要)(?:再)?提醒(?:就|也).+/.test(behavior);
  if (questionOrExample || calculation || declined || notDone && !positiveNegative) return unclear();
  if (amount[3]==='份' && !knownBehavior(behavior)) return unclear();
  const score=amount[2].replace(/[０-９]/g,char=>String.fromCharCode(char.charCodeAt(0)-0xFEE0));
  return T.executeTool('draft_award',{name:behavior,points:T.numericValues(score+'分')[0]},state,now);
}
function withPointCategory(original,selection,state,now) {
  const type=original?.kind==='form' && original.form==='pointItem'?'pointItem.save':original?.action?.type;
  if (type!=='points.add' && type!=='pointItem.save') return null;
  const fields=original.fields || original.action.payload.item || original.action.payload;
  return T.normalizeAction({type,payload:type==='pointItem.save'?{item:fields}:fields},state,now,{requestedCategory:selection});
}
function localSingle(text,state,now,options={}) {
  const fixed=preflight(text); if (fixed) return fixed;
  const prior=T.activeDraft(options), selection=A.pointCategoryClause(text,state,prior?.suggestedCategoryName);
  if (selection) {
    if (selection.question) return T.clarify(selection.question);
    if (selection.standalone) return A.pointCategoryCreationDraft(selection,state);
    const original=selection.text?localSingle(selection.text,state,now,options):prior;
    const result=withPointCategory(original,selection,state,now);
    if (result) return result;
    if (original?.kind==='clarify' && A.requestedTemplateAward(selection.text,state)) return original;
    if (!selection.text) return T.clarify('想调整哪笔加分或哪个常用行为的分类？请先选择记录或打开草稿。');
  }
  if (/通知(?:权限)?(?:开了|开着|是否|开没开|开启|打开|状态)|(?:打开|开启|允许).{0,8}(?:系统|本机|手机)通知/.test(text) && !/提醒我|记一下/.test(text)) {
    return T.executeTool('read_notification_status',{},state,now,options);
  }
  const period=T.periodFromText(text);
  const reminderCommand=/提醒(?:我|我们|孩子|他|她)/.test(text) ||
    /提醒/.test(text) && A.interpret(text,state,legacyNow(now)).action?.type==='task.save';
  const weekGuidance=!reminderCommand && (/偷懒|懒惰|不努力/.test(text) || (!!period || /最近/.test(text)) && /评价|建议|分析|表现如何|表现怎么样|是否努力|是不是认真/.test(text));
  // A question about recorded performance (including “表现如何”) is not product help.
  if (!weekGuidance && T.conversationTopic(text)) return {kind:'answer',scope:'conversation',title:'家长助手',answer:'我是“小小向前”的本地规则助手。可以按本地记录帮你查积分、整理加分、常用行为、礼品和提醒候选，或说明应用的使用流程。候选需要你在应用里确认；当前这条回复由本地规则提供。'};
  const withoutGreeting=text.replace(/^(?:你好|您好|嗨)[，,！!\s]*|^(?:hello|hi|hey)\b[，,！!\s]*/i,'');
  if (withoutGreeting!==text) return localSingle(withoutGreeting,state,now,{...options,text:withoutGreeting});
  const calendar=!weekGuidance && Calendar.localIntent(text,state,now,options);
  if (calendar) return Array.isArray(calendar)?T.executeTool(calendar[0],calendar[1],state,now,options):calendar;
  const redemption=explicitRedemption(text.replace(/[，,]$/,''),state,now,options);
  if (redemption) return redemption;
  const query=T.readQueryFromText(text,state);
  if (query?.type==='balance' && /(?:差|要|花费?|扣除?|消耗|共|总价|合计|总计)多少(?:个)?积分/.test(text) && redemptionInquiry(text) && T.namedMatches(state.rewards,text,'name').length) {
    return rewardInquiryResult(text,state,now,options.context);
  }
  if (query) return T.queryResult(query,state,now);
  const correction=applyCorrection(text,state,now,options); if (correction) return correction;
  if (T.pointGuidanceFromText(text)) return T.executeTool('read_guidance',{topic:'points',behavior:text.slice(0,120)},state,now);
  if (weekGuidance) return T.executeTool('read_guidance',{topic:'week',...(period?{period}:{})},state,now);
  if (/七日|7日|七天|7天|最近一周|本周.*(?:小结|总结)|一周.*(?:小结|总结)/.test(text) && !/规则|每次|提醒/.test(text)) return T.executeTool('read_week_summary',{},state,now);
  if (/流水|积分记录|加分记录|消费记录|收支|积分历史/.test(text) && !/添加|新增|修改|删除/.test(text)) return T.executeTool('read_ledger',{},state,now);
  if (/查看.*(?:家庭设置|积分设置)|(?:心愿礼品|月末天数|月底天数).*(?:多少|什么|几天)|月末.*(?:最后几天|多少天)/.test(text)) return T.executeTool('read_family_settings',{},state,now);
  if (/申请.*(?:状态|有哪些|记录)|(?:查看|看看|哪些|待审批|待确认).*(?:申请|审批)|^(?:申请|审批)记录/.test(text)) return T.executeTool('read_requests',{},state,now);
  if (/(?:查看|看看|有哪些|什么|列出).*(?:规则|常用行为|常用项|模板)|(?:规则|常用行为|常用项|模板).*(?:有哪些|是什么)/.test(text)) return T.executeTool('read_rules',{includeDisabled:/停用|全部/.test(text)},state,now);
  const rewardMatches=T.namedMatches(state.rewards,text,'name');
  if (redemptionInquiry(text) && !/提醒|流水|记录|审批|批准|取消|撤回/.test(text)) return rewardInquiryResult(text,state,now,options.context);
  if (/现在够了吗|现在够不够|那够了吗|现在能换了吗/.test(text)) {
    const prior=T.namedMatches(state.rewards,recentText(options),'name');
    return T.executeTool('read_rewards',prior.length===1?{rewardId:prior[0].id}:{},state,now);
  }
  if (/余额|多少(?:个)?积分|还有多少分|剩(?:余|下)多少分|查积分|累计.*分|已(?:消费|兑换).*分/.test(text) && !/新增|添加|改为|改成/.test(text)) return T.executeTool('read_balance',{},state,now);
  if (/批准|审批|同意.*(?:兑换|申请)|确认(?:兑换|申请)/.test(text)) {
    const pending=(state.requests || []).filter(row=>row.status==='pending'), matches=T.namedMatches(pending,text,'name');
    const row=matches.length===1?matches[0]:pending.length===1 && !rewardMatches.length?pending[0]:null;
    return row?T.executeTool('draft_redemption_approval',{requestId:row.id},state,now):T.clarify('要批准哪条待确认申请？请从申请列表选择。');
  }
  if (/取消.*(?:申请|兑换)|撤回.*申请/.test(text)) {
    const pending=(state.requests || []).filter(row=>row.status==='pending'), matches=T.namedMatches(pending,text,'name'), row=matches.length===1?matches[0]:pending.length===1?pending[0]:null;
    return row?T.executeTool('draft_redemption_cancel',{requestId:row.id},state,now):T.clarify('要取消哪条兑换申请？请从申请列表选择。');
  }
  if (/完成|恢复.*未完成|知道了|稍后|晚点|十分钟后|10分钟后/.test(text) && !/加.*分|给.*分|规则|常用|每次/.test(text)) {
    const matches=T.namedMatches(state.tasks.filter(row=>!row.deleted),text,'title');
    if (matches.length===1) return T.executeTool('draft_reminder_status',{taskId:matches[0].id,operation:/恢复/.test(text)?'undo':/知道了/.test(text)?'ack':/稍后|晚点|分钟后/.test(text)?'snooze':'done'},state,now);
    if (/提醒|事项/.test(text)) return T.clarify('要处理哪条提醒？请说完整名称或从列表选择。');
  }
  if (/删除.*(?:规则|常用)|(?:规则|常用).*删除/.test(text)) {
    const matches=T.namedMatches(state.pointItems,text,'name');
    return matches.length===1?T.executeTool('draft_rule_delete',{itemId:matches[0].id},state,now):T.clarify('要删除哪个常用行为？请说完整名称。');
  }
  const templateAward=A.requestedTemplateAward(text,state);
  if (templateAward) return templateAward.kind==='action'?T.normalizeAction(templateAward.action,state,now):templateAward;
  const recurring=/以后|每天|每日|每次|规则|常用行为|常用项|常用加分|模板/.test(text) && !/不是规则|不要规则|只(?:加|记)这次|只(?:加|记)一次/.test(text);
  if (recurring && !/今天.*(?:加|给)|这次.*(?:加|给)/.test(text)) {
    const selected=options.context && options.context.targetId;
    let result;
    if (/把|修改|调整|停用|启用|改名|改为|改成/.test(text) && !/新建|新增|添加/.test(text)) result=A.interpret(text.replace(/规则|常用行为/g,'常用项'),state,legacyNow(now),{context:'pointItems',...(selected?{targetId:selected}:{})});
    else result=A.interpret(text.replace(/^(?:设置|建立|设一个|定一个)(?:规则)?[:：]?/,'新增常用行为：'),state,legacyNow(now),{context:'pointItemCreate'});
    if (result.kind==='form' && result.form==='pointItem') return T.normalizeAction({type:'pointItem.save',payload:{item:result.fields}},state,now);
    return result.kind==='action'?T.normalizeAction(result.action,state,now):result;
  }
  const context=options.context || {}, scope=context.scope || (context.form==='points'?'points':context.form==='pointItem' && context.targetId?'pointItems':'general');
  const selected=state.tasks.find(row=>row.id===context.targetId && !row.deleted), phrase=selected && /^(?:改|调整|推迟)/.test(text)?'把'+selected.title+text:text;
  const result=A.interpret(phrase,state,legacyNow(now),{context:scope,...(context.targetId?{targetId:context.targetId}:{})});
  // A reminder's title can contain point notation; retain its existing route.
  if (result.kind==='action' && result.action.type==='task.save') return T.normalizeAction(result.action,state,now);
  if (!recurring && (scope==='general' || scope==='points')) {
    const notation=localAwardNotation(text,state,now); if (notation) return notation;
  }
  if (result.kind==='action') {
    if (result.action.type==='points.add') {
      const payload=result.action.payload;
      if (!/(?:原因|理由)(?:是|为|[:：])|因为/.test(text)) delete payload.reason;
      const described=text.replace(/(?:[，,]\s*)?(?:原因|理由)(?:是|为|[:：]).*$/,'').replace(/(?:加(?:分|上|积分)?|给|奖励|记)(?:孩子|他|她)?[，,：:\s]*[零〇一二两三四五六七八九十百\d]+\s*(?:个)?(?:积分|分(?!钟))/g,'').replace(/[零〇一二两三四五六七八九十百\d]+\s*(?:个)?(?:积分|分(?!钟))/g,'').replace(/^(?:请)?(?:帮我)?(?:给)?(?:孩子|他|她)?\s*(?:记一(?:次|笔)|今天|这次|刚才|行为[:：]|名称[:：])*/,'').replace(/^[，,。:：\s]+|[，,。:：\s]+$/g,'');
      if (described && described.length<=120) payload.name=described;
      delete payload.categoryId;
    }
    return T.normalizeAction(result.action,state,now);
  }
  if (result.kind==='answer') {
    if (/提醒|事项|安排/.test(text)) {
      const day=/后天/.test(text)?M.addDays(M.dateKey(now,T.ZONE),2,T.ZONE):/明天/.test(text)?M.addDays(M.dateKey(now,T.ZONE),1,T.ZONE):M.dateKey(now,T.ZONE);
      return T.executeTool('read_tasks',{date:day},state,now);
    }
    return T.executeTool('read_balance',{},state,now);
  }
  return {kind:'clarify',question:result.question && !/当前是本地指令演示/.test(result.question)?result.question:'可以帮你查积分、设置常用行为、整理本次加分、核对礼品或提醒。请说具体想做什么。'};
}
function instructionParts(text) {
  const sequenced=A.joinAwardCategory(text).replace(/[，,]?\s*(?:加完(?:后)?|加分后|记完(?:后)?)\s*(?=查|看|核对)/g,'；');
  return sequenced.split(/(?:然后|另外|顺便|同时|并且|[；;]|[，,]\s*再)/).map(part=>clean(part).replace(/[，,]$/,'').trim()).filter(Boolean);
}
const balanceVerb='(?:查看|查询|核对|看看|看|查)(?:一下)?(?:积分)?余额[。？！!?\\s]*$';
const balanceRequest=new RegExp('^(?:再)?'+balanceVerb);
const skippedBalance=new RegExp('^(?:不要|不用|无需|不必|别)(?:再)?'+balanceVerb);
const giftTools=['draft_direct_redemption','draft_redemption_request','draft_reward'];
function bindCompoundRewards(parts,calls,state,now,options) {
  if (parts.length<2) return null;
  const clauses=[];
  for (const text of parts) {
    const spec=rewardOrderSpec(text,state);
    if (spec) {
      const step=explicitRedemption(text,state,now,options) || giftDialogue(text,state,now,options);
      clauses.push({text,step,name:spec.name,tool:spec.direct?'draft_direct_redemption':'draft_redemption_request'});
    } else if (listReward.test(text) && !redemptionInquiry(text)) {
      const step=giftDialogue(text,state,now,options);
      clauses.push({text,step,name:step?.action?.payload.reward.name || step?.giftPrice?.name,tool:'draft_reward'});
    }
  }
  if (!clauses.length) return null;
  const clarification=clauses.find(clause=>clause.step?.kind==='clarify');
  if (clarification) return {clarification:clarification.step};
  const mismatch={clarification:T.clarify('请分别核对每笔礼品的名称、数量，以及是申请还是直接兑换。')};
  const giftCalls=calls.filter(call=>giftTools.includes(call.name));
  const onlyGiftOrders=parts.length===clauses.length;
  const onlyGiftWrites=parts.every(text=>clauses.some(clause=>clause.text===text) ||
    T.readQueryFromText(text,state) || redemptionInquiry(text));
  if (onlyGiftWrites && calls.some(call=>call.name==='cancel_draft' || call.name.startsWith('draft_') && !giftTools.includes(call.name))) return mismatch;
  if (!giftCalls.length) return null;
  if (giftCalls.length!==clauses.length) return mismatch;
  const remaining=clauses.slice();
  for (const call of giftCalls) {
    const {rewardId,rewardName,name,id}=call.args;
    const targetId=rewardId || id;
    const catalogName=targetId && state.rewards.find(row=>row.id===targetId)?.name;
    const named=rewardName || name;
    if (targetId && (!catalogName || named && catalogName!==named)) return mismatch;
    const target=catalogName || named;
    const match=remaining.find(clause=>{
      if (clause.tool!==call.name || !target) return false;
      if (clause.name===target) return true;
      // Some providers leave the user's written quantity attached to a new gift name.
      if (targetId || call.name!=='draft_direct_redemption' || !clause.text.includes(target)) return false;
      const parsed=parseRewardInstruction('兑换'+target,state);
      return parsed?.name===clause.name && parsed.quantity===clause.step.action?.payload.quantity;
    });
    if (!match) return mismatch;
    // Reordering pure gift turns is safe. Mixed turns can have indexed query dependencies.
    if ((!onlyGiftOrders || giftCalls.length!==calls.length) && match!==remaining[0]) return mismatch;
    remaining.splice(remaining.indexOf(match),1);
  }
  return {steps:new Map(giftCalls.map((call,index)=>[call,clauses[index].step]))};
}
function bindTemplateAward(args,templates,templateOnly,state,now) {
  if (!templates.length) return templateOnly?T.clarify('本次指令中的模板加分已整理。'):null;
  const matches=templates.filter(({template})=>{
    const id=template.action?.payload.itemId;
    return id && (args.itemId===id || !args.itemId && state.pointItems.some(row=>row.id===id && row.name===args.name));
  });
  const candidates=matches.length?matches:templateOnly?templates:[];
  if (!candidates.length) return null;
  const first=candidates[0];
  if (first.template.kind!=='action') return first.template;
  const payload=first.template.action.payload;
  if (candidates.some(other=>other.category?.categoryId!==first.category?.categoryId ||
      other.template.action?.payload.itemId!==payload.itemId || other.template.action?.payload.points!==payload.points)) {
    return T.clarify('同一指令有多笔加分，请分别描述模板、分值和分类。');
  }
  templates.splice(templates.indexOf(first),1);
  return T.executeTool('draft_award',payload,state,now,{requestedCategory:first.category});
}
function localChat(text,state,now,options={}) {
  if (Calendar.unsupported(text) && /(?:提醒|日程|安排|改期|改到|取消|课表|排课)/.test(text)) return Calendar.singleOnly();
  const sequenced=A.joinAwardCategory(text).replace(/[，,]?\s*(?:加完(?:后)?|加分后|记完(?:后)?)\s*(?=查|看|核对)/g,'；');
  const parts=Calendar.instructions(sequenced,now,options);
  if (parts.length===2 && skippedBalance.test(parts[1].text)) return localSingle(parts[0].text,state,now,parts[0]);
  if (parts.length>6) return T.clarify('一次最多整理六项，请把复杂任务分开描述。');
  const results=parts.map(scoped=>{
    const part=scoped.text;
    const queryOnly=T.noRedemption(text) && /兑|换/.test(part) && !T.noRedemption(part);
    return localSingle((queryOnly?'只查不兑，':'')+part,state,now,scoped);
  });
  if (results.filter(row=>row.action?.type.startsWith('task.')).length>1) return Calendar.singleOnly();
  return T.deferFollowups(T.joinSteps(results),text);
}
function tagged(result,source,label) {
  const stamp={mode:source==='model'?'connected':'local',source,label:label || (source==='model'?(result.scope==='conversation'?'AI 回复':'AI 已整理'):'本地助手')};
  if (result.kind==='steps') result={...result,steps:result.steps.map(row=>({...row,...stamp}))};
  return {...result,...stamp};
}
function createChat({apiKey,endpoint,model,fetchImpl,timeoutMs,readBounded,enabled,formOnly,interpret}) {
  function status() {
    if (enabled && !apiKey) return {enabled:true,mode:'unavailable',label:'AI 服务未配置',formOnly:false};
    return {enabled:!!enabled,mode:enabled?'connected':'local',label:enabled?'AI 家长助手':'本地助手',formOnly:!!apiKey && formOnly && !enabled};
  }
  async function chat(text,state,suppliedNow,inputOptions={}) {
    if (typeof text!=='string' || !text.trim() || text.length>1200) return tagged(T.clarify('请输入 1–1200 字，说明想查什么或整理什么。'),'local');
    const now=suppliedNow===undefined?new Date():new Date(suppliedNow), context=T.plain(inputOptions)?contextOf(inputOptions):null;
    if (!context || !Number.isFinite(+now)) return tagged(T.clarify('请从当前家庭重新打开助手后再试。'),'local');
    const options={...inputOptions,context,text:text.trim()};
    const categoryQuery=T.categoryQueryFromText(text,state);
    if (categoryQuery) return T.fitResult(tagged(T.queryResult(categoryQuery,state,now),'local'),state,now);
    const prior=draftState(options.draft,options.draftStatus), localOptions={...options,draft:prior.draft,draftStatus:prior.status};
    const pendingSuggestion=T.activeDraft(localOptions)?.suggestedCategoryName;
    const parts=instructionParts(text), choices=parts.map(part=>A.pointCategoryClause(part,state,pendingSuggestion));
    const missingChoice=choices.find(choice=>choice?.question);
    if (missingChoice) return tagged(T.clarify(missingChoice.question),'local');
    const bindings=parts.map((part,index)=>{
      const category=choices[index], instruction=category?.text || part;
      return {template:A.requestedTemplateAward(instruction,state),category,instruction};
    });
    // A declined or unresolved template operation cannot authorize a provider write.
    if (bindings.some(binding=>binding.template?.kind==='clarify')) {
      return T.fitResult(tagged(localChat(text,state,now,localOptions),'local'),state,now);
    }
    const categoryEdit=parts.length===1?choices[0]:null;
    if (categoryEdit) {
      if (!categoryEdit.text) return tagged(localSingle(text,state,now,localOptions),'local');
      const requested=localSingle(categoryEdit.text,state,now,localOptions);
      const selected=withPointCategory(requested,categoryEdit,state,now);
      if (selected) return T.fitResult(tagged(selected,'local'),state,now);
      if (requested.kind==='clarify' && A.requestedTemplateAward(categoryEdit.text,state)) return tagged(requested,'local');
    }
    if (enabled && !apiKey) throw new Error('ASSISTANT_UNAVAILABLE');
    const redemption=(enabled || applyForReward.test(text.trim())) && explicitRedemption(text,state,now,options);
    if (redemption) return T.fitResult(tagged(redemption,'local',enabled?'礼品兑换':'本地助手'),state,now);
    if (!enabled) {
      const fixed=preflight(text);
      if (fixed) return tagged(fixed,'local');
      if (T.isDraftCancellation(text)) return tagged({kind:'answer',answer:'当前待确认草稿已取消，历史记录保留，账本没有变化。',cancelDraft:true},'local');
      if (prior.committed && !Calendar.priorTask(state,options) && !T.activeDraft(localOptions) && /^(?:改成|改为|改到|调整为|不对|不是|应该|分值改)/.test(text.trim())) return tagged(T.clarify('此前候选已办理，不能把它改成另一笔。查看或更正记录请打开对应界面；新增一笔请明确说明。'),'local');
      const ordinary=T.conversationTopic(text), currentQuery=ordinary?null:T.readQueryFromText(text,state);
      if (apiKey && formOnly && context.form==='pointItem' && !context.targetId && !T.activeDraft(localOptions) && !currentQuery && !ordinary && !/查|余额|记录|小结|有哪些|什么|改为|改成|停用|启用/.test(text)) {
        const result=await interpret(text,state,now,{context:'pointItemCreate'});
        return {...result,source:result.mode==='connected'?'model':'local'};
      }
      try { return T.fitResult(tagged(localChat(text,state,now,localOptions),'local'),state,now); }
      catch (_) { return tagged(T.clarify('请核对日期、时间和目标，或打开对应表单补充。'),'local'); }
    }
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),timeoutMs);
    try {
      const redact=value=>redactSecrets(value).split(apiKey).join('[已隐藏]');
      const modelInput=JSON.stringify({context:modelContext(state,now,context,text,options),messages:historyForModel(options.messages,redact),draft:safeDraft(options.draft),draftStatus:modelDraftStatus(options.draftStatus),instruction:text.trim()},(_key,value)=>typeof value==='string'?redact(value):value);
      const body={model,temperature:0,max_tokens:1600,tools:T.toolDefinitions(),tool_choice:Calendar.selectedChoice(options)?{type:'function',function:{name:'draft_calendar_change'}}:'auto',messages:[
        {role:'system',content:SYSTEM},{role:'user',content:modelInput}]};
      const response=await fetchImpl(endpoint,{method:'POST',redirect:'error',signal:controller.signal,headers:{'Content-Type':'application/json','Authorization':'Bearer '+apiKey},body:JSON.stringify(body)});
      if (!response.ok) throw new Error('PROVIDER_FAILED');
      const envelope=JSON.parse(await readBounded(response)), choice=envelope && envelope.choices && envelope.choices[0], message=choice && choice.message;
      if (choice && choice.finish_reason==='length') throw new Error('TRUNCATED_MODEL_OUTPUT');
      if (!T.plain(message)) throw new Error('INVALID_MODEL_OUTPUT');
      if (message.tool_calls!==undefined && message.tool_calls!==null && !Array.isArray(message.tool_calls)) throw new Error('INVALID_TOOL_CALL');
      let result;
      if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
        if (message.tool_calls.length>6) throw new Error('TOO_MANY_TOOLS');
        const calendarParts=Calendar.instructions(options.text,now,options);
        const calendarOnly=calendarParts.length>0 && calendarParts.every(part=>part.query || part.newReminder);
        const templates=bindings.filter(binding=>binding.template);
        const templateOnly=templates.length>0 && bindings.every(binding=>
          binding.template || balanceRequest.test(binding.instruction) || skippedBalance.test(binding.instruction));
        const calls=message.tool_calls.map(call=>{
          if (!T.plain(call) || call.type!=='function' || !T.plain(call.function) || typeof call.function.arguments!=='string' || call.function.arguments.length>10000) throw new Error('INVALID_TOOL_CALL');
          const args=JSON.parse(call.function.arguments);
          if (!T.validateCall(call.function.name,args)) throw new Error('INVALID_TOOL_ARGUMENTS');
          return {name:call.function.name,args};
        });
        const gifts=bindCompoundRewards(parts,calls,state,now,options);
        if (gifts?.clarification) return T.fitResult(tagged(gifts.clarification,'model'),state,now);
        let steps=calls.map(call=>{
          const {name,args}=call;
          if (Calendar.unrelatedWrite(name,calendarParts,state,now)) return T.clarify('请核对日程操作和目标事项。');
          if (calendarOnly && name.startsWith('draft_') &&
              !(name==='draft_reminder' && !args.id && calendarParts.some(part=>part.newReminder))) {
            return T.clarify('请确认要查询日程，还是新增一条提醒。');
          }
          if (templateOnly && name.startsWith('draft_') && name!=='draft_award') {
            return T.clarify('这是一次按模板加分，请核对加分草稿。');
          }
          if (name==='read_rewards' && !args.after && redemptionInquiry(text) && T.namedMatches(state.rewards,text,'name').length) {
            return rewardInquiryResult(text,state,now,context,args);
          }
          if (giftTools.includes(name) && redemptionInquiry(text)) return rewardInquiryResult(text,state,now,context);
          if (gifts?.steps.has(call)) return gifts.steps.get(call);
          if (['read_tasks','draft_reminder','draft_calendar_change','draft_reminder_status'].includes(name)) {
            const scoped=Calendar.toolContext(name,calendarParts);
            return scoped?T.executeTool(name,args,state,now,scoped):Calendar.singleOnly();
          }
          let requestedCategory=categoryEdit;
          if (name==='draft_award') {
            const award=bindTemplateAward(args,templates,templateOnly,state,now);
            if (award) return award;
          }
          if (name==='draft_rule' && args.id) {
            const edits=bindings.filter(binding=>binding.category && !binding.template &&
              T.namedMatches(state.pointItems,binding.instruction,'name').some(row=>row.id===args.id));
            if (edits.length===1) requestedCategory=edits[0].category;
          }
          return T.executeTool(name,args,state,now,{...options,requestedCategory});
        });
        if (parts.length===2 && skippedBalance.test(parts[1]) && steps.some(step=>step.action?.type==='points.add')) {
          steps=steps.filter(step=>step.query?.type!=='balance');
        }
        const balanceAfterAward=parts.length===2 && balanceRequest.test(parts[1]);
        if (balanceAfterAward && steps.length<=2) {
          const award=steps.find(step=>step.action?.type==='points.add');
          if (award && (steps.length===1 || steps.some(step=>step.query?.type==='balance'))) {
            steps=[award,T.executeTool('read_balance',{after:[0]},state,now)];
          }
        }
        if ((calendarOnly && Calendar.unsupported(options.text)) || steps.filter(row=>row.action?.type.startsWith('task.')).length>1) return tagged(Calendar.singleOnly(),'model');
        if (steps.length===1 && steps[0].calendarDates && calendarParts.some(part=>part.queriedDate!==undefined &&
          /取消|删除/.test(part.text) && !/申请|草稿|兑换|提醒我/.test(part.text))) {
          steps.push(T.clarify('还没有生成取消草稿。请单独说明要取消哪一天的哪件事。'));
        }
        result=T.joinSteps(steps);
        if (message.content!==null && message.content!==undefined) {
          if (typeof message.content!=='string' || message.content.length>18000) throw new Error('INVALID_MODEL_OUTPUT');
          if (message.content.trim() && !message.tool_calls.some(call=>['read_tasks','read_notification_status','draft_reminder','draft_reminder_status','draft_calendar_change'].includes(call.function.name))) {
            const prose=T.conversationReply(message.content);
            // Append text after tools so explicit after indexes keep their meaning.
            if (result.kind==='steps') result={...result,steps:[...result.steps,prose]};
            else result=T.joinSteps([result,prose]);
          }
        }
      } else {
        if (typeof message.content!=='string' || message.content.length>18000) throw new Error('INVALID_MODEL_OUTPUT');
        if (!message.content.trim()) throw new Error('EMPTY_MODEL_OUTPUT');
        result=T.conversationReply(message.content);
      }
      if (Calendar.unverifiedProse(result,text,options,state,now)) {
        return tagged(T.clarify('这条回复没有可核对的日历结果，不能据此确认日程已保存。请查看日历或重新描述事项。'),'local','未核实日程回执');
      }
      return T.fitResult(tagged(result,'model'),state,now);
    } catch (_) {
      // The SaaS caller records a failed turn and offers the same-turn retry.
      // Neither local keyword interpretation nor provider details escape here.
      throw new Error('ASSISTANT_UNAVAILABLE');
    } finally { clearTimeout(timer); }
  }
  return {chat,status};
}
module.exports={createChat,localChat,contextOf,historyForModel};
