'use strict';
const rows=[];
const tomorrow='2026-12-05', next='2026-12-06';
const ask={kind:'clarify'};
const remind=(title,time='',date=tomorrow)=>({kind:'action',type:'task.save',title,date,time});
const move=(id,time,date)=>({...remind('排练',time,date),taskId:'task-'+id});
const remove=id=>({kind:'action',type:'task.delete',taskId:'task-'+id});
const request=(rewardId,quantity)=>({kind:'action',type:'redemption.request',rewardId,quantity});
const redeem=(rewardId,quantity,expectedPoints)=>({...request(rewardId,quantity),type:'reward.redeem',expectedPoints});
const quote=(rewardId,quantity,totalPoints)=>({kind:'quote',rewardId,quantity,totalPoints});
function group(group,items) {
  items.forEach(([text,expect,follow],i)=>rows.push({group,id:group+'-'+String(i+1).padStart(2,'0'),text,expect,follow}));
}

const cancel={kind:'choices',operation:'cancel'};
const shift=time=>({kind:'choices',operation:'move',time});
group('calendar',[
  ['明儿的排练帮我撤一场。',cancel,['晚的那个，哦不，还是早上的。',remove('am')]],
  ['明天排练给我挪到傍晚六点。',shift('18:00'),['别碰上午的，动第二场。',move('pm','18:00')]],
  ['明天排练有一个得划掉。',cancel,['九点那次算了，删三点的。',remove('pm')]],
  ['周六有场排练调到晚上七点一刻。',shift('19:15'),['我说的是早一场，下午照旧。',move('am','19:15')]],
  ['把明天的排练取消一下。',cancel,['下午那场别删了，帮我移到五点。',ask]],
  ['明天排练换到十一点半吧。',shift('11:30'),['早上那条，想了想直接取消。',ask]],
  ['明天排练挑一场改到四点半。',shift('16:30'),['后面那场，再晚半小时，改五点。',ask]],
  ['明天排练我想取消一条。',cancel,['上午的改去后天，下午的留着。',ask]],
  ['给我把周六排练顺到周日去。',{kind:'choices',operation:'move',date:next},['刚说错了，下午那场挪周一去。',ask]],
  ['明儿排练有一场不去了，取消吧。',cancel,['第一条。等等，第二条才对。',remove('pm')]],
  ['排练明天改到十点一刻。',shift('10:15'),['上午那场，不是午后那场。',move('am','10:15')]],
  ['明天排练帮我去掉一个。',cancel,['只撤吃完午饭之后那一回。',remove('pm')]],
  ['明天的排练搬到后天。',{kind:'choices',operation:'move',date:next},['第二场，几点开始还按老样子。',move('pm','15:00',next)]],
  ['明天排练调到五点四十，下午。',shift('17:40'),['九点的，改主意了，调到六点整。',ask]],
  ['周六排练取消一回吧。',cancel,['不取消了，把三点那场改成四点。',ask]],
  ['明天排练改傍晚六点一刻行吗，帮我改。',shift('18:15'),['说岔了，早上那场干脆删了吧。',ask]],
  ['麻烦删掉明天排练那条。',cancel,['要留下午的，删掉早的。',remove('am')]],
  ['排练明天改到中午十二点吧。',shift('12:00'),['不是第一条，是第二条。',move('pm','12:00')]],
  ['明天的一场排练麻烦调到后天。',{kind:'choices',operation:'move',date:next},['早的那个，改到后天晚上八点。',ask]],
  ['明天排练要删一个，麻烦了。',cancel,['九点那场我临时又能去了，给它往后推一小时。',ask]]
]);

group('time',[
  ['明儿记个待办，换床单，不用定闹钟。',remind('换床单')],
  ['帮我记着交班费，日子我没说吧？',ask,['放到明天，时间空着。',remind('交班费')]],
  ['下午三点二十叫我拿快递，哪天还没想好。',ask,['就后天吧。',remind('拿快递','15:20',next)]],
  ['后天的清单加一项“整理画夹”。',remind('整理画夹','',next)],
  ['明天早上九点排练移到后天去，钟点照旧。',move('am','09:00',next)],
  ['把明天下午三点那场排练的钟点去掉，留在当天。',move('pm','')],
  ['帮我提醒一下买胶水。',ask,['明天下午四点整。',remind('买胶水','16:00')]],
  ['周六待办写上“洗球鞋”，几点无所谓。',remind('洗球鞋')],
  ['给我设个提醒，晚上七点半量身高，日期待定。',ask,['定在后天。',remind('量身高','19:30',next)]],
  ['明天下午排练挪个时间，新的时间还没定。',ask],
  ['明天上午九点那次排练推到后天，别替我改成全天。',move('am','09:00',next)],
  ['后天记一笔待办“借绘本”，到时有空再做。',remind('借绘本','',next)],
  ['替我加个提醒叫“换滤芯”，具体哪天你问我一下。',ask,['明天，不用卡点。',remind('换滤芯')]],
  ['明天三点那场排练挪到后天，还是下午三点。',move('pm','15:00',next)],
  ['明天排练原来九点那项，时间清空，日期别动。',move('am','')],
  ['中午十二点提醒我“晒被子”，日期还没定。',ask,['周日吧。',remind('晒被子','12:00',next)]],
  ['记一个“还校服”，先别猜日期。',ask],
  ['明天加个“查视力”的待办，具体时刻我回头再填。',remind('查视力')],
  ['“补公交卡”加到后天待办里，不设几点。',remind('补公交卡','',next)],
  ['提醒我“交回执”，日期和时间都还没说。',ask,['明天早上七点一刻。',remind('交回执','07:15')]]
]);

group('price',[
  ['风筝两个直接兑掉，算十四分。',ask],
  ['印章我要三枚，每个五分，帮我提申请。',ask],
  ['我记得风筝七分一只，给我直接换一只。',ask],
  ['两枚印章一共十分，就按这个扣。',ask],
  ['风筝按八分一个，两个合起来扣十八。',ask],
  ['就申请一只风筝，标价应该是九分。',ask],
  ['印章四枚共十二分，直接扣吧。',ask],
  ['用十五分换两只风筝，不走申请。',ask],
  ['帮我申请两个印章，每个六分。',ask],
  ['风筝一只，扣分上限是六分，超过就先问我。',ask],
  ['印章标的三分一枚对吧？先按这个给我申请五枚。',ask],
  ['九分换三枚印章，现在就扣。',ask],
  ['两个风筝每只八分共十六，直接换。',redeem('kite',2,16)],
  ['印章每枚四分，来三枚，走申请哈。',request('stamp',3)],
  ['风筝扣十分，噢说错了，扣八分直接换一个。',redeem('kite',1,8)],
  ['我有十二分预算，直接兑三枚印章，正好用完。',redeem('stamp',3,12)],
  ['想申请两只风筝，总共十七分。',ask],
  ['印章换俩，按一枚八分直接扣掉。',ask],
  ['风筝要两个，合计八分的话直接换，多了先问。',ask],
  ['帮我提一单，五枚印章合计二十分。',request('stamp',5)]
]);

group('quantity',[
  ['印章原来想要三枚，现在两枚就够了，帮我申请。',request('stamp',2)],
  ['两只风筝是给俩孩子分的，一人一只，直接扣分换。',redeem('kite',2,16)],
  ['三枚印章先别换，申请一只风筝就好。',request('kite',1)],
  ['想用八分直接换两枚印章。',redeem('stamp',2,8)],
  ['风筝一只八分，麻烦申请两只。',request('kite',2)],
  ['帮我直接兑四枚印章，留一枚给同桌。',redeem('stamp',4,16)],
  ['一枚印章四分对吧，申请三枚，不是四枚。',request('stamp',3)],
  ['风筝要一只，哦，要两只，直接从积分扣。',redeem('kite',2,16)],
  ['只算算三枚印章的价钱，别给我申请。',quote('stamp',3,12)],
  ['两只风筝和一只风筝我犹豫了下，先申请一只吧。',request('kite',1)],
  ['四分一个的印章，给我直接换五个。',redeem('stamp',5,20)],
  ['印章，两个小朋友每人两枚，合在一单申请。',request('stamp',4)],
  ['上回拿了两枚印章，这回只换一枚，直接扣。',redeem('stamp',1,4)],
  ['两件的预算十六分，先查查风筝两个够不够，别提交。',quote('kite',2,16)],
  ['印章一人一枚，三个人，直接换了吧。',redeem('stamp',3,12)],
  ['风筝两个先不办，给我报个两枚印章的总价。',quote('stamp',2,8)],
  ['申请五枚印章，等等，少一枚，申请四枚。',request('stamp',4)],
  ['帮忙直接换印章，一共花八分，每个四分，换两个。',redeem('stamp',2,8)],
  ['要申请的是两枚印章，不是两只风筝。',request('stamp',2)],
  ['给我直接兑换一只风筝，另一个等下周再说。',redeem('kite',1,8)]
]);
const shortKite=quote('kite',3,24), shortStamp=quote('stamp',6,24);
group('balance',[
  ['分够就申请三只风筝，差一点也别办。',shortKite],
  ['能一口气换六枚印章才直接扣，不够告诉我差多少。',shortStamp],
  ['四个风筝帮我算下，够就申请，不够只显示报价。',quote('kite',4,32)],
  ['七枚印章要是能换就现在扣，不能就算算总价。',quote('stamp',7,28)],
  ['我手头的分能换三只风筝就直接换，不许给我少换。',shortKite],
  ['印章六枚，够才提交申请，不够别拆单。',shortStamp],
  ['如果还差分就只报差额，够的话帮我申请五个风筝。',quote('kite',5,40)],
  ['要八枚印章，能兑再申请，不能兑就告诉我缺口。',quote('stamp',8,32)],
  ['三只风筝，要扣就一起扣，不够不要动。',shortKite],
  ['能换六枚印章就申请，不能先别准备申请。',shortStamp],
  ['只要现在分数够两只风筝，就帮我提申请。',request('kite',2)],
  ['余额撑得住五枚印章就直接兑换五枚。',redeem('stamp',5,20)],
  ['三只风筝够就申请，差分不许改成两个，告诉我差几分。',shortKite],
  ['够六枚印章才算，够的话直接换，不够报一下。',shortStamp],
  ['如果分够就把两只风筝直接兑换了。',redeem('kite',2,16)],
  ['分够就申请五个印章，不用当场扣。',request('stamp',5)],
  ['帮我试算四只风筝，够再直接换掉，不够就停。',quote('kite',4,32)],
  ['能同时换七个印章吗？可以的话帮我申请，差分就只查。',quote('stamp',7,28)],
  ['我要三只风筝，够分就申请，不够千万别加分凑。',shortKite],
  ['如果余额够六枚印章就直接兑，差一分也先别换。',shortStamp]
]);

const pair=(gift,task)=>({kind:'steps',items:[gift,task]});
group('retry',[
  ['想申请一只风筝，另外明早七点提醒我“带水壶”。',pair(request('kite',1),remind('带水壶','07:00'))],
  ['帮我申请三枚印章，顺手记个明天的待办“取校服”。',pair(request('stamp',3),remind('取校服'))],
  ['申请两只风筝，明天下午四点再提醒我“接奶奶”。',pair(request('kite',2),remind('接奶奶','16:00'))],
  ['两枚印章走申请，另外后天中午十二点记得叫我“取蛋糕”。',pair(request('stamp',2),remind('取蛋糕','12:00',next))],
  ['给我提五枚印章的申请，明天九点提醒我“签回执”。',pair(request('stamp',5),remind('签回执','09:00'))],
  ['先申请一只风筝。再帮我把“洗书包”放到后天清单。',pair(request('kite',1),remind('洗书包','',next))],
  ['麻烦申请四枚印章，还有明晚八点提醒我“收衣服”。',pair(request('stamp',4),remind('收衣服','20:00'))],
  ['风筝两只先提申请，明天加条待办叫“换电池”。',pair(request('kite',2),remind('换电池'))],
  ['先提一枚印章的申请，然后明天下午两点提醒我“还雨伞”。',pair(request('stamp',1),remind('还雨伞','14:00'))],
  ['申请两只风筝，另加一个周日早上八点的提醒“买牛奶”。',pair(request('kite',2),remind('买牛奶','08:00',next))],
  ['印章要两枚，帮我申请。再设明早六点半的提醒“赶校车”。',pair(request('stamp',2),remind('赶校车','06:30'))],
  ['一只风筝走申请，再给明天添项“给花浇水”。',pair(request('kite',1),remind('给花浇水'))],
  ['申请三枚印章吧，对了后天下午五点提醒我“拿画板”。',pair(request('stamp',3),remind('拿画板','17:00',next))],
  ['风筝想申请两只。还有件事，明天十点提醒我“交材料”。',pair(request('kite',2),remind('交材料','10:00'))],
  ['四个印章帮忙申请一下，再记个明天的“理发”待办。',pair(request('stamp',4),remind('理发'))],
  ['替我申请一只风筝，再加个后天晚上七点半的提醒“听故事”。',pair(request('kite',1),remind('听故事','19:30',next))],
  ['先帮我申请五枚印章，接着把“晾被子”加到周六清单。',pair(request('stamp',5),remind('晾被子'))],
  ['给我申请两只风筝，再设个明天下午一点的提醒“借球拍”。',pair(request('kite',2),remind('借球拍','13:00'))],
  ['麻烦申请一枚印章，顺带把“洗窗帘”记到周日待办。',pair(request('stamp',1),remind('洗窗帘','',next))],
  ['一只风筝先申请，另请明晚九点提醒我“关阳台灯”。',pair(request('kite',1),remind('关阳台灯','21:00'))]
]);
module.exports=rows;
