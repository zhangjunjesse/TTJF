'use strict';

// This module only reads state and validates proposals. M.apply returns a copy;
// no database, grant, receipt, or persistence API is available to the tools.
const M = require('./model.js');
const Calendar = require('./assistant-calendar.cjs');
const A = require('./assistant.js');
const configured = require('./config/assistant/tools.json');
const ZONE = 'Asia/Shanghai';
const ROUTES = Object.freeze({points:'积分',pointItems:'常用行为',rewards:'礼品',redemptions:'兑换记录',reminders:'提醒',family:'家庭管理',parent:'家长验证',partner:'伙伴',farm:'农场',profile:'孩子资料',settings:'设置'});
const IMPLEMENTED = ['read_balance','read_ledger','read_week_summary','read_category_trends','read_rules','read_rewards','read_requests','read_tasks','read_notification_status','read_family_settings','read_guidance',
  'draft_award','draft_point_category','draft_rule','draft_reward','draft_redemption_request','draft_redemption_approval','draft_redemption_cancel',
  'draft_direct_redemption','draft_rule_delete','draft_calendar_change','draft_reminder','draft_reminder_status','draft_settings','open_view','ask_clarification','respond_conversation','cancel_draft'];
const contracts = new Map(configured.tools.map(tool => [tool.function.name, tool.function.parameters]));
if (configured.version !== 1 || contracts.size !== IMPLEMENTED.length || IMPLEMENTED.some(name => !contracts.has(name))) {
  throw new Error('助手工具配置与服务端白名单不一致');
}
const plain = value => !!value && Object.getPrototypeOf(value) === Object.prototype;
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const clean = value => typeof value === 'string' ? value.trim() : '';
const copy = (value, keys) => Object.fromEntries(keys.filter(key => own(value, key)).map(key => [key,value[key]]));
const clarify = question => ({kind:'clarify',question});
const answer = (title, text, query, data) => ({kind:'answer',title,answer:text,query,data});
const entity = (list, id) => list.find(row => row.id === id);
// Local fallback parser only; connected model execution does not classify text.
function conversationTopic(text) {
  const value=clean(text);
  if (!value) return '';
  const help=/如何|怎样|怎么.{0,20}(?:用|操作|开始|设置|添加|记录|查看|查|兑换|管理)|用法|使用方法|第一次(?:用|打开)|从哪(?:里)?开始|操作顺序|\bhow (?:do|can|should) I\b|\bhow (?:does|to|can I use)\b|\bwhere (?:do|should) I start\b/i.test(value);
  const businessCommand=/(?:加|给|奖励|记)\s*[零〇一二两三四五六七八九十百\d]+\s*(?:分(?!钟)|积分)|(?:请|帮我|直接).*(?:保存|兑换|批准|取消|修改)|提醒(?:我|我们|孩子|他|她)|\bremind (?:me|us|him|her)\b|\b(?:add|award|give|redeem|approve|cancel|save|update)\b.{0,40}\b(?:points?|credits?|reward|request|rule|reminder)\b/i.test(value);
  if (!help && (businessCommand || readQueryFromText(value) || /\b(?:my|our|current|available|remaining)\s+(?:\w+\s+){0,2}(?:balance|points?|credits?|requests?|reminders?)\b/i.test(value))) return '';
  if (help) return 'product_help';
  if (/你(?:是|叫|算是).{0,12}(?:谁|什么|名字|身份|角色|助手)|你的(?:名字|身份|角色)|(?:介绍|说说).{0,12}(?:自己|身份|你自己)|\b(?:who|what) are you\b|\b(?:introduce|describe) yourself\b|\btell me about yourself\b|\bwhat(?:'s| is| are) your (?:name|role|purpose|job)\b/i.test(value)) return 'identity';
  if (/(?:你|助手|应用|app|这里).{0,16}(?:能|可以|会|有|支持).{0,16}(?:什么|哪些|啥|用|帮助|功能)|能帮.{0,10}什么|有哪些功能|支持哪些功能|\b(?:what (?:can|do) you|what you can) (?:do|help)\b|\bwhat are your (?:features|capabilities)\b/i.test(value)) return 'capabilities';
  const greeting=/^(?:你好|您好|嗨|早安|早上好|下午好|晚上好|晚安|谢谢|辛苦了|hello\b|hi\b|hey\b|good (?:morning|afternoon|evening)\b|thank(?:s| you)\b)/i.exec(value);
  if (greeting) {
    const rest=value.slice(greeting[0].length).replace(/^[，,.。！!？?\s]+|[，,.。！!？?\s]+$/g,'');
    return !rest || /^(?:there|everyone|everybody|all|friend|friends|again)$/i.test(rest)?'greeting':conversationTopic(rest);
  }
  if (/聊(?:聊|一聊|天)|最近怎么样|你好吗|\bhow are you\b|\b(?:let's|can we) (?:chat|talk)\b/i.test(value)) return 'small_talk';
  return '';
}
function conversationReply(message) {
  if (typeof message!=='string' || !message.trim() || message.length>18000) return clarify('回复文字的格式不符合要求，请重试。');
  return {kind:'answer',scope:'conversation',title:'家长助手',answer:message};
}
// Local fallback parser only; connected cancellation uses cancel_draft.
function isDraftCancellation(text) {
  if (typeof text!=='string') return false;
  const value=text.trim();
  return /^(?:请|帮我)?(?:取消|撤销|放弃)(?:这张|这个|当前|这份|这次的)?(?:草稿|候选)(?:吧|就好|了)?[。！!]*$/.test(value) ||
    /^(?:这笔|这次|这个|它)(?:先)?(?:不记了|别记了|不要记了|不保存了|先不保存)(?:吧)?[。！!]*$/.test(value) ||
    /^(?:把)?(?:这张|这个|当前)(?:草稿|候选)(?:取消|撤销|放弃)(?:吧|了)?[。！!]*$/.test(value);
}
function periodFromText(text) {
  if (/最近\s*(?:7|七)\s*(?:天|日)|过去\s*(?:7|七)\s*(?:天|日)|近七日|近7日|七日|7日|七天|7天|最近一周|近一周/.test(text)) return 'last7';
  return /本周|这周|本星期|这个星期/.test(text)?'week':'';
}
const behaviorQualifier=/这一?[个项]行为/;
const behaviorMetric=/积分|加分|得分|几分|多少分|小结|总结|汇总|统计|流水|明细|记录/;
const behaviorPredicate=/(?:的)?(?:总积分|积分|加分|得分|小结|总结|汇总|统计|流水|明细|记录)|一共|总共|累计|合计|有?(?:多少|几分)|(?:加|拿|得)[了过]|获得|奖励/;
const queryPrefix=/^(?:[\s“「]|请问?|帮我|麻烦|我想(?:知道|了解|看|查)|(?:我家|我们家)的?|看看|(?:查看|查询|查|看|列出|对比|比较)(?:一下|下)?|相比|(?:最新|最近|前)\s*[零〇一二两三四五六七八九十百\d]+\s*笔|最近|近期|的)+/;
function pointGuidanceFromText(text) {
  return /该(?:给|加|奖)|(?:给|加)几分|(?:给|加).*多少(?:个)?(?:积分|分).*(?:合适|好)|分值.*(?:建议|合适)/.test(text);
}
function behaviorPhrase(text) {
  return replaceCategoryPeriods(text,()=>'').replace(/七日|7日|七天|7天/g,'').trim()
    .replace(/^那[，,\s]*/,'').replace(queryPrefix,'').replace(/^(?:统计|给)[，,\s]*/,'').replace(/[？?。！!\s]+$/,'');
}
function namedBehavior(text,state) {
  const names=new Set();
  for (const rows of [state.pointItems,state.points]) {
    for (const row of rows) if (!row.deleted && row.name && text.includes(row.name)) names.add(row.name);
  }
  for (const name of [...names].sort((a,b)=>b.length-a.length)) {
    const syntax=behaviorPhrase(text.replace(name,'\0')), tail=syntax.slice(1);
    if (!syntax.startsWith('\0') || !behaviorMetric.test(tail)) continue;
    const qualifier=behaviorQualifier.exec(tail);
    if (qualifier ? qualifier.index===0 : tail.search(behaviorPredicate)===0) return name;
  }
  return '';
}
function behaviorFromText(text,state) {
  if (!behaviorMetric.test(text)) return null;
  const saved=state && namedBehavior(text,state);
  const phrase=behaviorPhrase(text), qualifier=behaviorQualifier.exec(phrase);
  let name=saved;
  if (!name) {
    const boundary=qualifier?qualifier.index:phrase.search(behaviorPredicate);
    if (boundary<=0) return null;
    if (qualifier && !behaviorMetric.test(phrase.slice(boundary+qualifier[0].length))) return null;
    name=phrase.slice(0,boundary).trim();
    if (!qualifier) name=name.replace(/(?:相关|有关)$/,'').trim();
  }
  if (!name || name.length>120 || name===state?.childName || /^(?:我|他|她|孩子|宝宝|全部|总共|所有行为|积分|一共|总积分)$/.test(name)) return null;
  return {behavior:name,...(saved || qualifier?{exactBehavior:true}:{})};
}
function categoryMentions(text,state) {
  const catalog=[...M.pointCategories(state),{id:'',name:'未分类'}];
  const choices=catalog.filter(row=>text.includes(row.name)).sort((a,b)=>b.name.length-a.name.length);
  const matches=new Set();
  let remaining='';
  for (let at=0; at<text.length;) {
    const match=choices.find(row=>text.startsWith(row.name,at));
    if (match) {
      matches.add(match);
      remaining+='\0'.repeat(match.name.length);
      at+=match.name.length;
    } else {
      remaining+=text[at++];
    }
  }
  return {matches:[...matches],remaining};
}
const categoryPeriods=[
  ['dayBeforeYesterday',/前天|前日/g],['yesterday',/昨天|昨日/g],['today',/今天|今日/g],
  ['lastWeek',/上(?:一?个|一)?(?:星期|礼拜|周)/g],['week',/(?:本|这(?:一?个|一)?)(?:星期|礼拜|周)(?:至今|以来)?/g],
  ['lastMonth',/上(?:一?个|一)?月/g],['month',/(?:本|这(?:一?个|一)?)月(?:至今|以来)?/g]
];
function replaceCategoryPeriods(text,replace) {
  let rest=text.replace(/(?:最近的?|过去的?|近|比前)\s*([零〇一二两三四五六七八九十百\d０-９]+)\s*(天|日|周|个?星期|个?礼拜)/g,
    (match,amount,unit)=>replace(match,numeralValue(amount.normalize('NFKC'))*(/天|日/.test(unit)?1:7)));
  for (const [period,pattern] of categoryPeriods) {
    rest=rest.replace(pattern,match=>replace(match,period));
  }
  return rest;
}
function categoryPeriodFromText(text) {
  const periods=new Set();
  const rest=replaceCategoryPeriods(text.normalize('NFKC'),(_match,period)=>{periods.add(period);return '@';});
  const unsupported=/[年月日天周季旬]|星期|礼拜|学期|假期|小时|凌晨|早[上晨]|上午|下午|中午|傍晚|晚上|夜[间里]|[昨今明]晚|以来|以前|之前|之后|截至|截止|至今|历史累计|(?:所有|全部)时间|从@|[一二三四五六七八九十\d]号|\d[-/.]\d|[上大]@|@\s*(?!一共)(?:[一二三四五六七\d初末底]|到|至)/.test(rest);
  if (unsupported) return null;
  if (!periods.size) return {period:'last7'};
  if (periods.size>1) {
    if (periods.size===2 && /比/.test(text)) {
      for (const [current,previous] of [['week','lastWeek'],['today','yesterday'],['yesterday','dayBeforeYesterday']]) {
        if (periods.has(current) && periods.has(previous)) return {period:current};
      }
    }
    return null;
  }
  const [value]=periods;
  if (typeof value==='number') return value>=1 && value<=365?{days:value}:null;
  if (value==='lastWeek' && /(?<!对)比\s*上(?:一?个|一)?(?:星期|礼拜|周)/.test(text)) return {period:'week'};
  return {period:value};
}
function requestedCategoryNames(text,remaining) {
  // Preserve offsets into the parent's wording, including dates and conjunctions inside household labels.
  const syntax=replaceCategoryPeriods(remaining,match=>' '.repeat(match.length));
  const separators=[...syntax.matchAll(/以及|和|与|跟|、/g)];
  const predicate=/谁的?|(?:是)?多还是少|相比|分别|各(?:自)?(?=得|获|拿|加|有|多|几)|哪(?:个|些|种|一?类|几笔)|有(?:哪些|多少|几|没)|(?:最新|最近|前)\s*[零〇一二两三四五六七八九十百\d]+\s*笔|获得|加了|得了|拿了|总共|一共|合计|总积分|积分|加分|得分|笔数|次数|统计|趋势|增长|进步|表现|明细|流水|记录|逐笔|怎么样/;
  const categorySuffix=/(?:(?:[这那]?[两几零〇一二三四五六七八九十百\d]+|[这那])(?:个|项|种)?)?(?:分类|类别|类)(?:的)?$/;
  const labels=[];
  let explicit=false;
  let start=0;
  for (const end of [...separators,{index:syntax.length,0:''}]) {
    const part=syntax.slice(start,end.index), lead=part.match(queryPrefix)?.[0].length || 0;
    const subject=part.slice(lead).split(predicate,1)[0].trimEnd();
    const qualified=categorySuffix.test(subject);
    if (qualified) explicit=true;
    if (separators.length || qualified) {
      const label=subject.replace(categorySuffix,'').replace(/[\s”」的]+$/,'');
      if (label && !/^(?:按|各个?|所有|全部|每个|哪个)$/.test(label)) labels.push(text.slice(start+lead,start+lead+label.length));
    }
    start=end.index+end[0].length;
  }
  return {labels,explicit};
}
function ledgerDetailQuery(text,period,filter) {
  const count=/(?:最新|最近|前)\s*([零〇一二两三四五六七八九十百\d]+)\s*笔/.exec(text.normalize('NFKC'));
  const limit=count && numeralValue(count[1]);
  if (count && (limit<1 || limit>50)) return {type:'clarification',question:'一次可以显示 1 到 50 笔加分明细。想看几笔？'};
  const range=count && period.period==='last7' && !periodFromText(text)?{period:'all'}:period;
  return {type:'ledger',...range,...filter,...(count?{limit}:{})};
}
function categoryRanking(text) {
  if (!/最多|最高|最快|最大|最明显|最频繁|哪(?:个|种|一?类).*?(?:多|高|快)/.test(text)) return '';
  if (/增长|增分|增加|增幅|涨|进步|提升|上升/.test(text)) return 'growth';
  return /次数|笔数|记录|频繁|几笔|几次|鼓励(?!分)/.test(text)?'count':'points';
}
function categoryQueryFromText(text,state) {
  if (!state) return null;
  const {matches,remaining}=categoryMentions(text,state);
  if (/提醒|礼品|兑换|能换|够换|模板|规则|常用行为|设置|新建|新增|添加|修改|删除|归入|归到|归为|分到|改为|改成|然后|另外|顺便|同时|并且|[；;]|[，,]\s*再|举例|假如|假设|什么是|如何使用|怎么用/.test(remaining)) return null;
  const asking=/多少|几(?:分|笔|次)|哪(?:个|些|种|一?类)|有没|是否|查询|查看|看看|查一下|列出|明细|流水|逐笔|统计|趋势|对比|最多|[吗呢？?]/.test(remaining);
  const giving=/(?:加(?:分|上|积分)?|给|奖励|记)(?:他|她|孩子)?[\s，,:：]*[零〇一二两三四五六七八九十百\d０-９]+\s*(?:个)?(?:积分|分(?!钟)|份)|[+＋]\s*[零〇一二两三四五六七八九十百\d０-９]+\s*分/.test(remaining);
  if (giving || !asking && (numericValues(remaining.normalize('NFKC')).length || /记(?:一笔|一次|一下)|补记|登记|(?:按|给|替|帮我|请).*(?:加|记|奖).*分|(?:加分|记分)[。！!\s]*$/.test(remaining))) return null;
  if (pointGuidanceFromText(remaining)) return matches.length?{type:'guidance',topic:'points',behavior:text.slice(0,120)}:null;
  const categoryQuery=/按分类|各(?:个|项)?分类|哪(?:个|些|种)分类|哪一?类.*(?:积分|加分|涨分|增长)|(?:分类|类别)(?:的)?(?:积分|统计|小结|趋势|对比|分析)|按(?:积分)?类别/.test(remaining);
  const {labels:requested,explicit}=requestedCategoryNames(text,remaining);
  const byCategory=explicit || /分类|类别|类的?(?:积分|加分)?(?:明细|记录|流水)/.test(remaining) || matches.some(row=>!row.id || row.name.endsWith('类') || text.includes(row.name+'类'));
  const records=byCategory && /记录/.test(remaining) || /(?:加分|积分)记录/.test(remaining);
  const details=/流水|明细|逐(?:笔|条)|哪几笔|具体哪|(?:最新|最近|前)\s*[零〇一二两三四五六七八九十百\d]+\s*笔/.test(remaining) ||
    records && !/统计|总共|多少|几笔|最多|增长|变化|对比|趋势/.test(remaining);
  const trend=/进步|退步|增长|涨|变化|增加|减少|对比|表现|趋势|比(?:上周|前|过去|以前)|上升|下降/.test(remaining);
  const qualifiedBehavior=behaviorQualifier.test(remaining);
  const scope=qualifiedBehavior || matches.length && !byCategory?behaviorFromText(text,state):null;
  const singleBehavior=scope && (!requested.length || scope.exactBehavior && !/以及|和|与|跟|、/.test(text.replace(scope.behavior,'')));
  if (qualifiedBehavior || singleBehavior && (scope.exactBehavior || !trend) && !matches.some(row=>row.name===scope.behavior)) {
    if (!scope) return null;
    const range=categoryPeriodFromText(scope.exactBehavior?text.replace(scope.behavior,'\0'):remaining);
    if (!range) return {type:'clarification',question:'想查这个行为在哪几天的加分？请说一个支持的时段，或最近多少天。'};
    const filter={...range,...scope};
    if (details) return ledgerDetailQuery(text,range,scope);
    return ['week','last7'].includes(range.period)?{type:'week',...filter}:{type:'ledger',...filter,summaryOnly:true};
  }
  if (details && !byCategory) return null;
  const read=/积分|加分|多少分|几分|几笔|多少笔|统计|小结|得分|鼓励/.test(remaining);
  const named=/([^，,。？?\s]+?)类(?:别)?(?:的)?(?:积分|加分|统计|趋势)/.exec(text);
  const asksForRecords=asking || /最近|近期|近[零〇一二两三四五六七八九十百\d]+[日天]|过去|以前|周|星期|礼拜|[年月日天季]|记录|我们家|我家|了没|怎么样/.test(remaining);
  if (!details && !categoryQuery && !((matches.length || requested.length && byCategory) && asksForRecords && (trend || read)) && !named) return null;
  const period=categoryPeriodFromText(remaining);
  if (!period) return {type:'clarification',question:'这个时间范围暂时无法按分类统计。想看今天、昨天、前天、本周、上周、本月、上个月，还是最近 1 到 365 天？'};
  const missing=requested.find(name=>!matches.some(row=>row.name===name));
  if (missing) return {type:'clarification',question:'当前家庭没有名为“'+missing+'”的积分分类。想查看哪个分类？'};
  if (details) {
    if (matches.length!==1) return {type:'clarification',question:'想查看哪个分类的加分明细？请说一个家庭分类名称，也可以说“未分类”。'};
    return ledgerDetailQuery(remaining,period,{categoryId:matches[0].id});
  }
  if (matches.length>12) return {type:'clarification',question:'一次可以比较 12 个分类。想先看哪些分类？'};
  const query={type:'category_trends',...period}, rankBy=categoryRanking(remaining);
  if (rankBy) query.rankBy=rankBy;
  if (matches.length===1) query.categoryId=matches[0].id;
  else if (matches.length>1) query.categoryIds=matches.map(row=>row.id);
  else if (named && !categoryQuery) query.categoryName=named[1].replace(/^(?:(?:查看|查询|看看|最近|本周|这周|的|近七天|近7天))+/, '');
  return query;
}
function readQueryFromText(text,state) {
  if (/(?:然后|另外|顺便|同时|并且|[；;]|[，,]\s*再)/.test(text)) return null;
  if (/(?:加|给|奖励|记)\s*[零〇一二两三四五六七八九十百\d]+\s*(?:分(?!钟)|积分)/.test(text)) return null;
  const categoryQuery=categoryQueryFromText(text,state);
  if (categoryQuery) return categoryQuery;
  if (pointGuidanceFromText(text)) return null;
  const period=periodFromText(text) || (behaviorQualifier.test(text)?'last7':'');
  const scope=period?behaviorFromText(text,state):null;
  if (/流水|(?:积分|加分|消费)(?:记录|明细)|收支|积分历史/.test(text) && !/添加|新增|修改|删除/.test(text)) return {type:'ledger',...(period?{period}:{}),...scope};
  const summary=/小结|总结|汇总|统计|几分|多少(?:个)?积分|多少分|得分/.test(text) || scope && /多少/.test(text);
  if (period && summary && !/规则|每次|提醒|该给/.test(text)) return {type:'week',period,...scope};
  if (/余额|多少(?:个)?积分|还有多少分|剩(?:余|下)多少分|查积分|累计.*分|已(?:消费|兑换).*分/.test(text) && !/新增|添加|改为|改成/.test(text)) return {type:'balance'};
  return null;
}
function sameDraftCorrection(text,draft) {
  if (!plain(draft)) return false;
  const value=clean(text).replace(/^(?:(?:那么|那|请帮我|帮我|请)[，,\s]*)+/,'');
  if (/^(?:把)?(?:(?:这(?:个|张|笔)|当前|刚才的|上一个)(?:草稿|候选|行为|规则)?的?)?(?:分值|积分|行为名称|名称|名字|预设原因|原因|理由|日期|时间)(?:改成|改为|改到|调整为|设为|设置为|是|为|[:：])/.test(value)) return true;
  if (/^(?:把)?(?:这张草稿|这个候选|这笔|当前草稿|刚才那笔).*(?:改成|改为|改到|调整为|设为|启用|停用)/.test(value)) return true;
  const type=draft.kind==='form'?'pointItem.save':draft.action && draft.action.type;
  if (type==='task.save') return /^(?:改成|改为|改到|调整为|设为)(?:今天|明天|后天|\d{4}[-年]|\d{1,2}月|早上|上午|下午|晚上|全天|[零〇一二两三四五六七八九十\d]+[:：点时])/.test(value);
  const rest=value.replace(/[零〇一二两三四五六七八九十百\d]+/g,'').replace(/不对|不是|不要|应该|规则|常用|行为|加分|积分|分值|改成|改为|调整为|设置为|设为|以后|每天|每日|每次|今天|这次|一次性|一次|只|就|实际|奖励|给|加|记|是|为|分|启用|停用|[，,。:：；;！!？?\s]/g,'');
  return !rest && (numericValues(value).length>0 || /不是规则|不是(?:今天|这次|以后|每天|每次)|以后每次|只(?:给|加|记)(?:这次|一次)/.test(value));
}
function dateRange(now,period,days=7) {
  const window=reportWindow({period,days},now);
  return {from:M.addDays(window.end,1-window.days,ZONE),to:window.end,...(period || days===7?{period:period || 'last7'}:{})};
}
function behaviorMatcher(behavior,state,exact) {
  if (exact) {
    const templates=new Set(state.pointItems.filter(item=>!item.deleted && item.name===behavior).map(item=>item.id));
    return row=>row.name===behavior || templates.has(row.itemId);
  }
  const canonical=value=>value.replace(/读书/g,'阅读');
  const selected=new Set(namedMatches(state.pointItems,behavior,'name').map(item=>item.id)), phrase=canonical(behavior);
  return row=>selected.has(row.itemId) || canonical(row.name).includes(phrase) || phrase.includes(canonical(row.name));
}
function pageRows(rows,limit=12) {
  return {rows:rows.slice(0,limit),total:rows.length,hasMore:rows.length>limit,limit};
}
function moreText(page) { return page.hasMore?'\n仅显示前 '+page.rows.length+' 条，共 '+page.total+' 条；更多内容请到对应记录页面查看。':''; }
function reportWindow(args,now) {
  const parts=M.calendarParts(now,ZONE), today=parts.date, weekDays=(parts.weekday+6)%7+1;
  switch (args.period) {
    case 'today': return {end:today,days:1,label:'今天',previous:'昨天'};
    case 'yesterday': return {end:M.addDays(today,-1,ZONE),days:1,label:'昨天',previous:'前天'};
    case 'dayBeforeYesterday': return {end:M.addDays(today,-2,ZONE),days:1,label:'前天',previous:'前一天'};
    case 'week': return {end:today,days:weekDays,offset:7,label:'本周',previous:'上周同期'};
    case 'lastWeek': return {end:M.addDays(today,-weekDays,ZONE),days:7,label:'上周',previous:'前一周'};
    case 'month': return {end:today,days:parts.day,label:'本月',previous:'此前'+parts.day+'天'};
    case 'lastMonth': {
      const end=M.addDays(today,-parts.day,ZONE), days=M.calendarParts(end,ZONE).day;
      return {end,days,label:'上个月',previous:'此前'+days+'天'};
    }
    default: {
      const days=args.period==='last7'?7:args.days || 7;
      return {end:today,days,label:'近'+days+'天',previous:'前'+days+'天'};
    }
  }
}
const categoryRankValue={
  points:row=>row.points,
  count:row=>row.count,
  growth:row=>row.points-row.previousPoints
};
function categoryRankSummary(rows,rankBy) {
  if (!rows.some(row=>row.count || row.previousCount)) return '这两段时间里，账本都没有加分记录。';
  const metric=categoryRankValue[rankBy], most=metric(rows[0]), leaders=rows.filter(row=>metric(row)===most);
  if (!most && rankBy!=='growth') return '本期没有加分记录。';
  const names=leaders.slice(0,4).map(row=>row.name).join('、')+(leaders.length>4?'等 '+leaders.length+' 个分类':'');
  const tied=leaders.length>1?'并列':'', perCategory=leaders.length>1?'，本期各 ':'，本期 ';
  if (rankBy==='points') return tied+'获得积分最多的是'+names+perCategory+most+' 分。';
  if (rankBy==='count') return tied+'加分次数最多的是'+names+perCategory+most+' 笔。';
  if (most>0) return tied+'增分最多的是'+names+'，比上期多 '+most+' 分。';
  return most===0?'没有分类比上期增分，'+names+'的分数持平。':'这些分类都比上期少，'+names+'的降幅最小（'+Math.abs(most)+' 分）。';
}
function categoryTrends(args,state,now) {
  if (args.days && args.period) return clarify('想查哪个日历时段，或最近多少天？请选择一种。');
  const rankBy=args.rankBy || (args.rankGrowth?'growth':'');
  if (args.rankGrowth && rankBy!=='growth') return clarify('想比较本期积分、加分次数，还是比上期多了多少分？');
  const window=reportWindow(args,now);
  const report=M.categoryAnalysis(state,window.end,window.days,ZONE,window.offset);
  const {from,to,previousFrom,previousTo}=report;
  const catalog=[...M.pointCategories(state),{id:'',name:'未分类'}];
  const nameMatch=own(args,'categoryName') && catalog.find(row=>row.name===args.categoryName);
  const selectors=['categoryId','categoryIds','categoryName'].filter(key=>own(args,key));
  if (selectors.length>1) return clarify('请按分类名称或选定的分类查询。');
  const ids=args.categoryIds || (own(args,'categoryId')?[args.categoryId]:nameMatch?[nameMatch.id]:[]);
  const targets=ids.map(id=>catalog.find(row=>row.id===id));
  if ((selectors.length && !targets.length) || targets.some(row=>!row)) return clarify('当前家庭没有这个积分分类。请说出分类名称，或查看全部分类统计。');
  let rows=report.rows;
  if (targets.length) rows=targets.map(target=>report.rows.find(row=>row.categoryId===target.id) ||
    {categoryId:target.id,name:target.name,points:0,count:0,previousPoints:0,previousCount:0});
  if (rankBy) {
    const metric=categoryRankValue[rankBy];
    rows.sort((left,right)=>metric(right)-metric(left));
  }
  const data={from,to,previousFrom,previousTo,...pageRows(rows,args.limit)};
  const selected=ids.length===1?{categoryId:ids[0]}:ids.length?{categoryIds:ids}:{};
  const query={type:'category_trends',...(args.days?{days:args.days}:{period:args.period || 'last7'}),...selected,...copy(args,['rankBy','rankGrowth']),limit:data.limit};
  const heading=window.label+' '+from+' 至 '+to+'\n'+window.previous+' '+previousFrom+' 至 '+previousTo;
  const lines=data.rows.map(row=>{
    const change=row.points-row.previousPoints;
    return row.name+' · '+row.points+' 分（'+row.count+' 笔），上期 '+row.previousPoints+' 分（'+row.previousCount+' 笔），'+
      (change===0?'分数持平':(change>0?'多 ':'少 ')+Math.abs(change)+' 分')+'。';
  });
  if (rankBy && rows.length) lines.unshift(categoryRankSummary(rows,rankBy));
  if (!lines.length) lines.push('这两段时间里，账本都没有加分记录。');
  return answer('分类加分对比',heading+'\n'+lines.join('\n')+moreText(data),query,data);
}
function fitResult(result,state,now,preserved=[]) {
  let output=result;
  for (let attempt=0;attempt<6 && Buffer.byteLength(JSON.stringify(output))>18000;attempt++) {
    let changed=false;
    function reduce(row) {
      if (row.kind==='steps') return {...row,steps:row.steps.map(reduce)};
      if (preserved.includes(row)) return row;
      if (row.kind!=='answer' || !row.query || !Array.isArray(row.data?.rows)) return row;
      const rowCount=Math.max(row.data.rows.length,row.data.preparation?.length || 0);
      if (rowCount<2) return row;
      const next=queryResult({...row.query,limit:Math.floor(rowCount/2)},state,now);
      if (next.kind!=='answer') return row;
      changed=true;
      return {...row,...next};
    }
    output=reduce(output);
    if (!changed) break;
  }
  return output;
}
function route(view) {
  if (!own(ROUTES, view)) return clarify('请从积分、礼品、提醒或家庭页面选择要使用的功能。');
  return {kind:'route',route:view,title:'打开' + ROUTES[view],reason:'请在' + ROUTES[view] + '界面查看和确认。'};
}
function valid(schema, value) {
  if (schema.type === 'object') {
    if (!plain(value)) return false;
    if ((schema.required || []).some(key => !own(value,key))) return false;
    return Object.keys(value).every(key => own(schema.properties,key) && valid(schema.properties[key],value[key]));
  }
  if (schema.type === 'array') {
    return Array.isArray(value) && value.length >= (schema.minItems || 0) &&
      (schema.maxItems === undefined || value.length <= schema.maxItems) &&
      (!schema.uniqueItems || new Set(value).size === value.length) && value.every(item => valid(schema.items,item));
  }
  if (schema.type === 'integer' && (!Number.isSafeInteger(value) || value < schema.minimum || value > schema.maximum)) return false;
  if (schema.type === 'boolean' && typeof value !== 'boolean') return false;
  if (schema.type === 'string' && (typeof value !== 'string' || value.length > schema.maxLength || value.length < (schema.minLength || 0) ||
      (schema.pattern && !new RegExp(schema.pattern).test(value)))) return false;
  return !schema.enum || schema.enum.includes(value);
}
function validateCall(name, args) {
  return IMPLEMENTED.includes(name) && valid(contracts.get(name),args) &&
    !(name==='draft_award' && own(args,'newCategoryName') && own(args,'categoryId'));
}
function toolDefinitions() { return JSON.parse(JSON.stringify(configured.tools)); }
function modelPointCategories(state,text,pointForm) {
  const active=M.pointCategories(state).filter(row=>!row.archived), mentioned=active.filter(row=>text.includes(row.name));
  const needsChoices=pointForm || /[零〇一二两三四五六七八九十百\d０-９]\s*(?:个?积分|分(?!钟)|份)|常用行为|加分|\b(?:award|earn|points? for)\b/i.test(text);
  const choices=needsChoices?[...mentioned,...active.filter(row=>!text.includes(row.name))]:mentioned;
  return choices.slice(0,12).map(row=>copy(row,['id','name']));
}
function joinSteps(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length>6) return clarify('一次最多整理六项，请把复杂任务分开说。');
  const cancelling=steps.some(row=>row.cancelDraft===true);
  if (cancelling && steps.some(row=>row.kind==='action' || row.kind==='form')) return clarify('取消草稿和新建候选请分两次办理。');
  const checked=steps.map((row,index)=>{
    if (!row.deferred) return row;
    if (!Array.isArray(row.after) || !row.after.length || !row.after.every(dependency=>Number.isSafeInteger(dependency) && dependency>=0 && dependency<index && steps[dependency].kind==='action')) return clarify('后续查询只能依赖前面的待确认操作。');
    return row;
  });
  if (checked.length === 1) return checked[0];
  return {kind:'steps',title:'逐项核对',summary:'查询按当前记录计算；候选需要逐项确认，尚未记账。',steps:checked,...(cancelling?{cancelDraft:true}:{})};
}
// Only the explicit local fallback parser uses text to infer sequencing.
function deferFollowups(result,text) {
  if (result.kind!=='steps' || !/加完|加分后|记完|之后|然后|再(?:查|看|核对)/.test(text)) return result;
  const before=[];
  return {...result,steps:result.steps.map((row,index)=>{
    if (row.kind==='action') before.push(index);
    if (row.kind!=='answer' || !row.query || !before.length) return row;
    return {kind:'answer',title:'确认后再核对',answer:'先确认前面的候选，完成后会按最新记录重新核对。',query:row.query,deferred:true,after:before.slice(),...(row.mode?{mode:row.mode}:{}),...(row.source?{source:row.source}:{}),...(row.label?{label:row.label}:{})};
  })};
}
function resolveFollowup(result,state,now,options={}) {
  if (!plain(result) || result.kind!=='steps' || !Array.isArray(result.steps)) return result;
  const committed=new Set(Array.isArray(options.committedIndexes)?options.committedIndexes:[]);
  let changed=false;
  const steps=result.steps.map((row,index)=>{
    if (!plain(row) || row.kind!=='answer' || row.deferred!==true || !Array.isArray(row.after) || !row.after.length || row.after.length>6) return row;
    if (!row.after.every(dependency=>Number.isSafeInteger(dependency) && dependency>=0 && dependency<index && plain(result.steps[dependency]) && result.steps[dependency].kind==='action' && committed.has(dependency))) return row;
    const computed=queryResult(row.query,state,new Date(now));
    changed=true;
    if (computed.kind!=='answer') return {...computed,after:row.after.slice(),deferred:false,mode:'local',source:'local',label:'请重新核对查询'};
    return {...computed,after:row.after.slice(),deferred:false,resolvedAt:new Date(now).toISOString(),mode:'local',source:'local',label:'已按最新记录核对'};
  });
  // Existing answers are saved snapshots, including their displayed list size.
  // Only newly resolved queries may be resized to fit the result limit.
  return changed?fitResult({...result,steps},state,now,result.steps):result;
}
function ledgerRows(state, since, until, categoryId) {
  const rows = [], actionIndexes = new Map((state.appliedActions || []).map((id,index)=>[id,index]));
  function append(list, kind, sign, prefix, sourceOrder) {
    for (const [index,row] of (list || []).entries()) {
      if (categoryId!==undefined && (kind!=='award' || (row.categoryId || '')!==categoryId)) continue;
      const day = M.dateKey(row.at,ZONE);
      if ((since && day < since) || day > until) continue;
      const actionId=row.id.startsWith(prefix)?row.id.slice(prefix.length):'';
      rows.push({value:{id:row.id,kind,name:row.name,points:sign * row.points,at:row.at,day,...(kind==='award'?{itemId:row.itemId}:{})},
        timestamp:new Date(row.at).getTime(),actionIndex:actionIndexes.get(actionId) ?? -1,sourceOrder,index});
    }
  }
  append(state.points,'award',1,'points-',0); append(state.redemptions,'redemption',-1,'redeem-',1); append(state.petPurchases,'partner',-1,'purchase-',2);
  // Match home-points: actual instants first, then saved action order. Legacy
  // ties keep source priority and reverse append order without inventing dates.
  return rows.sort((a,b)=>b.timestamp-a.timestamp || b.actionIndex-a.actionIndex || a.sourceOrder-b.sourceOrder || b.index-a.index).map(row=>row.value);
}
function read(name, args, state, now) {
  if (name === 'read_category_trends') return categoryTrends(args,state,now);
  const today = M.dateKey(now,ZONE), totals = M.totals(state);
  if (name === 'read_balance') return answer('积分余额','现在可用 ' + totals.available + ' 分，累计获得 ' + totals.earned + ' 分，已消费 ' + totals.spent + ' 分。',{type:'balance'},totals);
  if (name === 'read_ledger' || name === 'read_week_summary') {
    if (args.exactBehavior && !args.behavior) return clarify('想精确查询哪个行为？请说出完整的行为名称。');
    let categoryName='';
    if (own(args,'categoryId')) {
      categoryName=args.categoryId===''?'未分类':entity(M.pointCategories(state),args.categoryId)?.name;
      if (!categoryName) return clarify('当前家庭没有这个积分分类。想查看哪个分类的加分明细？');
      if (args.behavior) return clarify('想按分类查看加分明细，还是按具体行为名称查流水？');
    }
    const allHistory=args.period==='all';
    if (allHistory && !categoryName && !(name==='read_ledger' && args.exactBehavior && args.behavior)) return clarify('想查看哪个分类历次的加分明细？请说一个家庭分类。');
    const days=name==='read_week_summary'?7:(args.days || 7);
    const range=allHistory?{period:'all',to:today}:dateRange(now,args.period,days), since=range.from;
    const all=ledgerRows(state,since,range.to,args.categoryId), matches=args.behavior && behaviorMatcher(args.behavior,state,args.exactBehavior), rows=matches?all.filter(row=>row.kind==='award' && matches(row)):all;
    const earned = rows.filter(row => row.points > 0).reduce((sum,row) => sum+row.points,0), spent = -rows.filter(row => row.points < 0).reduce((sum,row) => sum+row.points,0);
    const behaviorScope=copy(args,['behavior','exactBehavior']);
    const behaviorLabel=args.behavior?'，“'+args.behavior+'”'+(args.exactBehavior?'加分':'相关加分'):'';
    if (name === 'read_week_summary') {
      if (args.behavior) return answer((range.period==='week'?'本周':'最近七日')+'行为加分',since+' 至 '+today+behaviorLabel+'共 '+earned+' 分（'+rows.length+' 笔）。这里只统计该行为的真实加分记录。',{type:'week',period:range.period,...behaviorScope},{...range,behavior:args.behavior,earned,count:rows.length});
      const completed = state.tasks.filter(row => !row.deleted && row.done && row.date >= since && row.date <= today).length;
      const label=range.period==='week'?'本周':'最近七日', data = {...range,earned,spent,net:earned-spent,completed,available:totals.available};
      return answer(label+'小结',label+' '+since + ' 至 ' + today + '：获得 ' + earned + ' 分，消费 ' + spent + ' 分，净变化 ' + (earned-spent) + ' 分；该范围安排中已完成 ' + completed + ' 条提醒。当前可用 ' + totals.available + ' 分。',{type:'week',period:range.period},data);
    }
    const query={type:'ledger',...(allHistory?{}:{days}),...(args.period?{period:args.period}:{}),...copy(args,['categoryId']),...behaviorScope};
    const dates=allHistory?'截至 '+range.to:since+' 至 '+range.to;
    const summary=categoryName?dates+'，“'+categoryName+'”分类共获得 '+earned+' 分（'+rows.length+' 笔加分）。':
      dates+behaviorLabel+'：共获得 '+earned+' 分，消费 '+spent+' 分（'+rows.length+' 笔记录）。';
    if (args.summaryOnly) return answer('积分合计',summary,{...query,summaryOnly:true},{...range,total:rows.length,earned,spent});
    const data={...range,...pageRows(rows,args.limit || 20),earned,spent};
    const details=data.rows.length?'\n'+data.rows.map(row => row.day+' '+row.name+' '+(row.points>0?'+':'')+row.points+' 分').join('\n')+moreText(data):'\n没有符合条件的积分流水。';
    return answer('积分流水',summary+details,{...query,limit:data.limit},data);
  }
  if (name === 'read_rules') {
    const data=pageRows(state.pointItems.filter(row=>args.includeDisabled || row.enabled).map(row=>copy(row,['id','name','points','enabled'])),args.limit);
    return answer('常用行为规则',data.rows.length ? data.rows.map(row => row.name+'：每次 '+row.points+' 分'+(row.enabled?'':'（已停用）')).join('\n')+moreText(data) : '还没有符合条件的常用行为规则。',{type:'rules',includeDisabled:!!args.includeDisabled,limit:data.limit},data);
  }
  if (name === 'read_rewards') {
    if (args.rewardId && !entity(state.rewards,args.rewardId)) return clarify('没有找到这个礼品，请从当前家庭礼品列表重新选择。');
    const pending = (state.requests || []).find(row => row.status === 'pending');
    const quantity=args.quantity ?? 1;
    if (state.rewards.some(row=>(!args.rewardId || row.id===args.rewardId) && !Number.isSafeInteger(row.points*quantity))) return clarify('兑换总分过大，请核对数量。');
    const rows = state.rewards.filter(row => !args.rewardId || row.id === args.rewardId).map(row => {
      const permission = M.availability(state,row.id,now,ZONE,quantity);
      return {...copy(row,['id','name','points','category','enabled']),allowed:permission.allowed,reason:permission.reason,...(quantity>1?{quantity,totalPoints:row.points*quantity}:{}),gap:Math.max(0,row.points*quantity-totals.available),pending:!!pending && pending.rewardId === row.id};
    }).filter(row => !args.onlyEligible || row.allowed);
    const data={available:totals.available,...pageRows(rows,args.limit)};
    return answer('礼品资格',data.rows.length ? data.rows.map(row => row.name+'：'+(quantity>1?quantity+' 件共 '+row.totalPoints:row.points)+' 分；'+(row.allowed?'积分和日期条件已满足，可以申请，仍需家长确认':row.reason)+(row.pending?'；已有待确认申请':'')).join('\n')+moreText(data) : '现在没有符合积分和日期条件的礼品。',{type:'rewards',...args,limit:data.limit},data);
  }
  if (name === 'read_requests') {
    const status = args.status || 'all', data=pageRows((state.requests || []).filter(row => status === 'all' || row.status === status).map(row => copy(row,['id','rewardId','name','points','status','createdAt','updatedAt'])).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)),args.limit);
    const labels = {pending:'等待家长确认',approved:'已批准',cancelled:'已取消'};
    return answer('兑换申请',data.rows.length ? data.rows.map(row => row.name+'：'+row.points+' 分，'+labels[row.status]).join('\n')+moreText(data) : '没有符合条件的兑换申请。',{type:'requests',status,limit:data.limit},data);
  }
  if (name === 'read_tasks') return Calendar.calendarRead(state.tasks,args,now);
  if (name === 'read_family_settings') {
    const reward=entity(state.rewards,state.settings.preferredReward), data={monthEndDays:state.settings.monthEndDays,preferredReward:state.settings.preferredReward,preferredRewardName:reward ? reward.name : ''};
    return answer('家庭积分设置','月末礼品在每月最后 '+data.monthEndDays+' 天可申请；'+(reward?'当前心愿礼品是“'+reward.name+'”。':'还没有设置心愿礼品。'),{type:'settings'},data);
  }
  if (name === 'read_guidance') {
    if (args.topic==='week') {
      const summary=read('read_week_summary',copy(args,['period']),state,now);
      return answer('已记录的情况',summary.answer,{type:'guidance',topic:'week',period:summary.query.period},summary.data);
    }
    const rows=args.behavior?namedMatches(state.pointItems.filter(row=>row.enabled),args.behavior,'name'):state.pointItems.filter(row=>row.enabled);
    const data=pageRows(rows.map(row=>copy(row,['id','name','points'])),args.limit || 6), facts=data.rows.length?data.rows.map(row=>row.name+'：已有规则每次 '+row.points+' 分').join('\n'):'当前没有匹配的常用行为规则。';
    return answer('已有常用行为分值',facts+moreText(data),{type:'guidance',topic:'points',...(args.behavior?{behavior:args.behavior}:{}),limit:data.limit},{...data,truncated:data.hasMore});
  }
  return clarify('没有这个查询工具，请使用页面上的对应功能。');
}
function queryResult(query,state,now) {
  if (!plain(query) || typeof query.type !== 'string') return clarify('请选择要查询的积分、流水、规则、礼品或提醒。');
  const mapping = {balance:'read_balance',ledger:'read_ledger',week:'read_week_summary',seven_days:'read_week_summary',category_trends:'read_category_trends',clarification:'ask_clarification',rules:'read_rules',point_items:'read_rules',rewards:'read_rewards',requests:'read_requests',tasks:'read_tasks',settings:'read_family_settings',guidance:'read_guidance'};
  const args = {...query}; delete args.type;
  if (query.type === 'redeemable') return executeTool('read_rewards',{...args,onlyEligible:true},state,now);
  if (query.type === 'reward_gap') return executeTool('read_rewards',args,state,now);
  return mapping[query.type] ? executeTool(mapping[query.type],args,state,now) : clarify('暂时不能查询这项内容，请打开对应界面。');
}
function numeralValue(token) {
  if (/^\d+$/.test(token)) return Number(token);
  const digits = {'零':0,'〇':0,'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};
  let total=0,current=0;
  for (const char of token) { if (own(digits,char)) current=digits[char]; else if (char==='十') { total+=(current||1)*10; current=0; } else if (char==='百') { total+=(current||1)*100; current=0; } }
  return total+current;
}
function numericValues(text) {
  return [...text.matchAll(/(?:积分|分值)\s*(?:为|是|[:：])?\s*([零〇一二两三四五六七八九十百\d]+)|([零〇一二两三四五六七八九十百\d]+)\s*(?:个)?(?:积分|分(?!钟))/g)].filter(match => {
    const token=match[1] || match[2], at=match.index+match[0].indexOf(token), before=text.slice(0,at), after=text.slice(at+token.length);
    return !/[.．点]\s*$|(?:[-－]|负)\s*$/.test(before) && !/^\s*[.．点]/.test(after);
  }).map(match=>A.exactAwardPoints(match[1] || match[2]));
}
function activeDraft(options) {
  const result = options.draft;
  if (!plain(result)) return null;
  if (result.kind === 'action' || result.kind === 'form') return result;
  const rows = result.kind === 'steps' && Array.isArray(result.steps) ? result.steps.filter(row => row.kind === 'action' || row.kind === 'form') : [];
  return rows.length === 1 ? rows[0] : null;
}
function namedMatches(list,text,field) {
  const available = list.filter(row => !row.deleted);
  const exact = available.filter(row => typeof row[field] === 'string' && text.includes(row[field]));
  if (exact.length) return exact;
  return available.filter(row => {
    const reduced = row[field].replace(/^(一起|主动|自己|自主|小小|彩虹|小熊|一次|一份|一个)/,'').replace(/(一次|一份|一个)$/,'').replace(/^(?:吃|看|买|去)/,'');
    if (reduced.length>=2 && text.includes(reduced)) return true;
    return /阅读/.test(row[field]) && /读书/.test(text) || /读书/.test(row[field]) && /阅读/.test(text);
  });
}
function noRedemption(text) { return /只查|只看|不兑|别兑|不要兑|先不兑|不申请|别申请|不要申请|不扣|别扣/.test(text); }
const actionSchemas = {
  'points.add':['draft_award',null], 'pointItem.save':['draft_rule','item'], 'reward.save':['draft_reward','reward'],
  'pointCategory.save':['draft_point_category','category'],
  'task.save':['draft_reminder','task'], 'redemption.request':['draft_redemption_request',null],
  'redemption.cancel':['draft_redemption_cancel',null], 'pointItem.delete':['draft_rule_delete',null],
  'settings.update':['draft_settings','settings']
};
function actionPayloadValid(type,payload) {
  const shape = actionSchemas[type];
  if (shape) return shape[1] ? valid({type:'object',properties:{[shape[1]]:contracts.get(shape[0])},required:[shape[1]]},payload) : validateCall(shape[0],payload);
  const idSchema = contracts.get('draft_redemption_request').properties.rewardId;
  const {rewardName,quantity,totalPoints:expectedPoints}=contracts.get('draft_direct_redemption').properties;
  if (type==='reward.redeem') {
    return own(payload,'rewardId')!==own(payload,'rewardName') &&
      valid({type:'object',properties:{rewardId:idSchema,rewardName,quantity,expectedPoints},required:['expectedPoints']},payload);
  }
  if (type==='redemption.approve') {
    return valid({type:'object',properties:{requestId:idSchema,expectedPoints},required:['requestId','expectedPoints']},payload);
  }
  if (['task.toggle','task.delete','task.ack','task.snooze'].includes(type)) return valid({type:'object',properties:{taskId:idSchema,...(type==='task.snooze'?{minutes:{type:'integer',minimum:10,maximum:10}}:{})},required:['taskId',...(type==='task.snooze'?['minutes']:[])]},payload);
  return false;
}
function normalizeAction(action,state,now,options) {
  if (!plain(action) || Object.keys(action).some(key => !['type','payload'].includes(key)) || !plain(action.payload) || !actionPayloadValid(action.type,action.payload)) return clarify('候选操作的字段不符合要求，请重新描述或使用对应表单。');
  const type = action.type, p = JSON.parse(JSON.stringify(action.payload));
  if (type==='pointCategory.save') {
    const named=A.namedPointCategory(state,p.category.name,true);
    if (named.newCategoryName && options && own(options,'requestedCategory') && !options.requestedCategory?.standalone) {
      return clarify('要为家庭新建「'+named.newCategoryName+'」分类吗？');
    }
    return A.pointCategoryCreationDraft(options?.requestedCategory?.standalone ? options.requestedCategory : named,state);
  }
  const references = [];
  if (p.itemId) references.push([state.pointItems,p.itemId]);
  if (p.item && p.item.id) references.push([state.pointItems,p.item.id]);
  if (p.rewardId) references.push([state.rewards,p.rewardId]);
  if (p.reward && p.reward.id) references.push([state.rewards,p.reward.id]);
  if (p.taskId || p.task && p.task.id) references.push([state.tasks,p.taskId || p.task.id]);
  if (p.requestId) references.push([state.requests || [],p.requestId]);
  if (p.settings && p.settings.preferredReward) references.push([state.rewards,p.settings.preferredReward]);
  if (references.some(([list,id]) => { const row=entity(list,id); return !row || row.deleted; })) return clarify('目标已不存在，请从当前家庭重新选择。');
  if (type==='redemption.approve') {
    const request=entity(state.requests || [],p.requestId), reward=request && entity(state.rewards,request.rewardId);
    if (!reward || p.expectedPoints !== reward.points*(request.quantity || 1)) return clarify('礼品价格或申请已变化，请按最新记录重新确认。');
  }
  const pointFields=type==='points.add'?p:type==='pointItem.save'?p.item:null;
  const decision=pointFields ? A.fillPointCategory(state,pointFields,options,type==='points.add') : {};
  if (decision.question) return clarify(decision.question);
  const category=pointFields && entity(M.pointCategories(state),pointFields.categoryId ?? (p.item && entity(state.pointItems,p.item.id)?.categoryId));
  const categoryLabel=pointFields && A.pointCategoryCaption(pointFields,decision,category);
  if (type==='pointItem.save' && !p.item.id && (!p.item.name || !p.item.points)) {
    const fields = copy(p.item,['name','points','reason','enabled','categoryId']);
    const missing = ['name','points'].filter(key => !fields[key]);
    return {kind:'form',form:'pointItem',title:'新建常用行为',fields,missing,categoryName:categoryLabel,question:missing.includes('name')?'这个常用行为叫什么？':'这个常用行为以后每次加多少分？'};
  }
  const flat = {id:'assistant-check-'+now.getTime(),type,...p};
  while ((state.appliedActions || []).includes(flat.id)) flat.id+='-next';
  try { M.apply(state,flat,now,ZONE); }
  catch (error) { return clarify(error.message); }
  const titles = {'points.add':'确认本次加分','pointItem.save':'确认常用行为规则','pointItem.delete':'确认删除常用行为','reward.save':'确认礼品设置','redemption.request':'确认兑换申请','redemption.approve':'确认批准兑换','redemption.cancel':'确认取消申请','reward.redeem':'确认直接兑换','task.save':'核对日程草稿','task.delete':'核对取消日程','task.toggle':'确认提醒状态','task.ack':'确认知道了','task.snooze':'确认十分钟后提醒','settings.update':'确认设置'};
  let summary = '候选尚未保存，请检查后确认。';
  if (type==='points.add') { const item=p.itemId && entity(state.pointItems,p.itemId); summary=(p.name || item.name)+' · +'+(p.points || item.points)+' 分'+(p.reason?' · '+p.reason:''); }
  else if (p.item) { const row={...(entity(state.pointItems,p.item.id)||{}),...p.item}; summary=row.name+' · 每次 '+row.points+' 分'+(row.enabled===false?' · 停用':''); }
  else if (p.reward) { const row={...(entity(state.rewards,p.reward.id)||{}),...p.reward}; summary=row.name+' · '+row.points+' 分'; }
  else if (p.task) { const row={...(entity(state.tasks,p.task.id)||{}),...p.task}; summary=row.date+' '+(row.time||'全天')+' · '+row.title; }
  else if (type==='reward.redeem') {
    const name=p.rewardId?entity(state.rewards,p.rewardId).name:'新增礼品「'+p.rewardName+'」';
    summary=name+' × '+(p.quantity || 1)+' · 共扣 '+p.expectedPoints+' 分';
  }
  else if (p.rewardId) summary=entity(state.rewards,p.rewardId).name+(p.quantity>1?' × '+p.quantity:'')+' · '+entity(state.rewards,p.rewardId).points*(p.quantity || 1)+' 分，尚未扣分';
  else if (p.requestId) summary=entity(state.requests,p.requestId).name+' · 需在确认界面办理';
  else if (p.taskId) { const row=entity(state.tasks,p.taskId); summary=row.date+' '+(row.time || '全天')+' · '+row.title; }
  else if (p.itemId) summary=entity(state.pointItems,p.itemId).name+' · 历史积分保留';
  if (pointFields) summary+=' · '+categoryLabel;
  return {kind:'action',action:{type,payload:p},title:titles[type],summary,...decision};
}
function directRedemption(args,state,now) {
  if (own(args,'rewardId')===own(args,'rewardName')) return clarify('请指定一个礼品的完整名称，或在礼品页选择一项。');
  const name=clean(args.rewardName), quantity=args.quantity ?? 1;
  const matches=args.rewardId?state.rewards.filter(row=>row.id===args.rewardId):state.rewards.filter(row=>row.name.trim()===name);
  if (matches.length>1) return clarify('有多个名为「'+name+'」的礼品，请从礼品页选择要兑换的一项。');
  const reward=matches[0];
  if (!reward && (args.rewardId || !name)) return clarify('没有找到对应的礼品，请说完整名称。');
  if (!reward && !args.totalPoints) return clarify('「'+name+'」还没有设置价格，兑换 '+quantity+' 件一共扣多少分？');
  const total=reward?reward.points*quantity:args.totalPoints;
  if (!Number.isSafeInteger(total)) return clarify('兑换的数量和合计分数过大，请核对。');
  if (reward && args.totalPoints!==undefined && total!==args.totalPoints) {
    return clarify('「'+reward.name+'」每件 '+reward.points+' 分，'+quantity+' 件合计 '+total+' 分。你说的是 '+args.totalPoints+' 分，请核对数量和分数。');
  }
  const payload={...(reward?{rewardId:reward.id}:{rewardName:name}),...(args.quantity!==undefined || !reward?{quantity}:{}),expectedPoints:total};
  return normalizeAction({type:'reward.redeem',payload},state,now);
}
function executeTool(name,args,state,now,options={}) {
  if (!validateCall(name,args)) return clarify('工具名称或字段不符合要求，请重新描述。');
  if (name==='read_notification_status') return {kind:'answer',title:'本机通知',answer:Calendar.deviceNotificationNote(options.context?.notificationStatus)};
  if (name==='respond_conversation') return conversationReply(args.message);
  if (name==='cancel_draft') return {kind:'answer',title:'草稿已取消',answer:'当前待确认草稿已取消，历史记录保留，账本没有变化。',cancelDraft:true};
  if (name.startsWith('read_')) {
    if (name==='read_tasks' && options.text) {
      const issue=Calendar.readIssue(args,now,options);
      if (issue) return issue;
    }
    const readArgs={...args}; delete readArgs.after;
    let result;
    try { result=read(name,readArgs,state,now); }
    catch (error) { return clarify(error.message); }
    if (!args.after || result.kind!=='answer') return result;
    return {kind:'answer',title:'确认后再核对',answer:'先确认前面的候选，完成后会按最新记录重新核对。',query:result.query,deferred:true,after:args.after.slice()};
  }
  if (name==='open_view') return route(args.route);
  if (name==='ask_clarification') {
    return args.question.trim()?clarify(args.question):clarify('请补充要处理的事项或明确目标。');
  }
  if (name==='draft_calendar_change' || name==='draft_reminder') {
    if (Calendar.unsupported(options.text || '')) return Calendar.singleOnly();
    if (name==='draft_calendar_change') return Calendar.calendarChange(args,state,now,options,normalizeAction);
    const correction=/^(?:改到|改成|改为|调整到|推迟到)/.test(options.text || '');
    if (correction || Calendar.selectedChoice(options)) {
      return Calendar.calendarChange({operation:'move',reference:'last',...copy(args,['date','time'])},state,now,options,normalizeAction);
    }
    if (args.id) {
      const prior=Calendar.priorTask(state,options);
      if (prior?.id!==args.id && options.context?.targetId!==args.id) return clarify('请指定原事项的日期和名称，再准备修改。');
    }
    return Calendar.inheritedIssue(options.text || '',args.date,options) ||
      Calendar.writeIssue(options.text || '',args.date,args.time,now,options) ||
      Calendar.proposal(args,state,options,normalizeAction,now);
  }
  const mappings={draft_award:['points.add',args],draft_point_category:['pointCategory.save',{category:args}],draft_rule:['pointItem.save',{item:args}],draft_reward:['reward.save',{reward:args}],draft_settings:['settings.update',{settings:args}],draft_redemption_request:['redemption.request',args],draft_redemption_cancel:['redemption.cancel',args],draft_rule_delete:['pointItem.delete',args]};
  if (mappings[name]) { const [type,payload]=mappings[name]; return normalizeAction({type,payload},state,now,options); }
  if (name==='draft_direct_redemption') return directRedemption(args,state,now);
  if (name==='draft_redemption_approval') {
    const request=entity(state.requests || [],args.requestId), reward=request && entity(state.rewards,request.rewardId);
    if (!reward) return clarify('没有找到对应礼品或申请，请重新选择。');
    return normalizeAction({type:'redemption.approve',payload:{...args,expectedPoints:reward.points*(request.quantity || 1)}},state,now);
  }
  const row=entity(state.tasks,args.taskId);
  if (!row || row.deleted) return clarify('这条提醒已不存在，请重新选择。');
  if ((args.operation==='done' && row.done) || (args.operation==='undo' && !row.done)) return answer('提醒状态',row.title+(row.done?'已经完成。':'已经是未完成状态。'),{type:'tasks',date:row.date,includeDone:true},{rows:[copy(row,['id','title','date','time','done'])]});
  const type={done:'task.toggle',undo:'task.toggle',ack:'task.ack',snooze:'task.snooze'}[args.operation];
  return normalizeAction({type,payload:{taskId:args.taskId,...(type==='task.snooze'?{minutes:10}:{})}},state,now);
}
module.exports={ZONE,ROUTES,plain,copy,clarify,route,read,toolDefinitions,modelPointCategories,validateCall,executeTool,normalizeAction,queryResult,joinSteps,deferFollowups,resolveFollowup,fitResult,isDraftCancellation,conversationTopic,conversationReply,periodFromText,pointGuidanceFromText,categoryQueryFromText,readQueryFromText,sameDraftCorrection,activeDraft,namedMatches,numericValues,noRedemption};
