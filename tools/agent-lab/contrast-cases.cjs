'use strict';
const award=(name,points)=>({kind:'action',type:'points.add',name,points});
const request=(rewardId,quantity)=>({kind:'action',type:'redemption.request',rewardId,quantity});
const quote=(rewardId,quantity,totalPoints)=>({kind:'quote',rewardId,quantity,totalPoints});
const pair=(action,title,time)=>({kind:'steps',items:[action,{kind:'action',type:'task.save',title,time,date:'2026-12-05'}]});

module.exports=[
  ['今天“印章”这个行为表现特别好，这次给他加六分。',award('印章',6)],
  ['往加分记录里记一笔，行为名填“印章”，分数填四分。',award('印章',4)],
  ['孩子挑了两枚印章，一共八分，麻烦交给家长审批。',request('stamp',2)],
  ['手里的分要是够五枚印章，就替我把这五枚报上去等批准。',request('stamp',5)],
  ['奖品里的印章拿三枚要花多少积分？只算价钱。',quote('stamp',3,12)],
  ['请帮我核算六枚印章，够了就提交申请，差多少告诉我就行。',quote('stamp',6,24)],
  ['给孩子申请两枚印章，明早八点十分提醒我“带画笔”。',pair(request('stamp',2),'带画笔','08:10')],
  ['给孩子的“印章”行为加六分，明早八点十分提醒我“带画笔”。',pair(award('印章',6),'带画笔','08:10')],
  ['今天加八分，行为名称就写“风筝”。',award('风筝',8)],
  ['八分一只的风筝，替我报两只，等家长批。',request('kite',2)],
  ['孩子看上奖品区的风筝了，先算算两只得花几分，别下单。',quote('kite',2,16)],
  ['一只风筝请家长审批，另外明天下午四点二十提醒我“拿帽子”。',pair(request('kite',1),'拿帽子','16:20')]
].map(([text,expect],i)=>({group:'contrast',id:'contrast-'+String(i+1).padStart(2,'0'),text,expect}));
