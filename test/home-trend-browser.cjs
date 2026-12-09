'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const Q = require('./saas-browser.cjs');
const { M, B, action, click } = Q;
const zone = 'Asia/Shanghai';
const date = '2026-11-30', instant = M.calendarTimestamp(date, '19:00', zone);
const study = [2,4,0,5,0,3,6], exercise = [0,6,0,3,2,0,3], chores = [2,0,3,0,2,0,0];
const evidence = Q.report.trend = { date, zone, screenshots: [], fixtures: [] };

Q.execute(async function () {
  Q.phase('home-category-trend');
  const env = await Q.initialize(); env.clock(Date.parse(instant));
  const page = await env.newPage({width:390, height:844, controlledClock:true});
  page.setDefaultTimeout(5000); Q.active(page);
  await Q.registerAndVerify(page, 'trend-' + Q.RUN + '@example.test');
  const family = await Q.createFamily(page, '趋势核对家庭', '小禾');
  const stored = async () => (await env.database.query('SELECT revision,state FROM saas_families WHERE id=$1', [family])).rows[0];
  const load = async () => {
    await page.reload({waitUntil:'load'}); await Q.ready(page, family); await Q.home(page); await B.homeView(page, 'points');
    if (await page.$('.trend-disclosure:not([open])')) await click(page, '.trend-disclosure-toggle');
    await page.waitForSelector('.points-trend'); await page.evaluate(() => document.fonts.ready);
  };
  const shot = async name => { await Q.shot(page, name); evidence.screenshots.push(path.join(Q.OUT, name + '.png')); };
  const before = await stored();
  let state = before.state;
  const apply = (input, when = instant) => { state = M.apply(state, input, when, zone); };
  const seed = async () => {
    await env.database.query('UPDATE saas_families SET revision=revision+1, state=$1 WHERE id=$2', [state, family]);
    const db = await stored(); assert.deepEqual(db.state, state);
    await load(); assert.deepEqual(await Q.snapshot(page), state);
  };
  await Q.check('Empty family shows an honest chart state and both point actions', async () => {
    await load();
    assert.match(await page.$eval('.trend-empty', node => node.textContent), /这 7 天还没有加分记录/);
    assert.equal(await page.$('.points-trend polyline'), null);
    assert.deepEqual(await page.$$eval('.points-main-actions button', nodes => nodes.map(n => n.dataset.action)), ['add-points','jump-rewards']);
    assert.equal(await page.$('.points-behaviors'), null);
    await shot('empty-390');
  });
  let serial = 0;
  function award(dayKey, clock, name, points, categoryId, itemId = '') {
    const at = M.calendarTimestamp(dayKey, clock, zone);
    apply({ id:'a-' + (++serial), type:'points.add', name, points, categoryId, itemId, at }, at);
  }
  for (const [id, categoryId] of [['reading-main','study'], ['reading-other','habits']]) {
    apply({id:'save-' + id, type:'pointItem.save', item:{id, name:'阅读绘本', categoryId, points:3}});
  }
  award('2026-11-18', '17:40', '阅读绘本', 6, 'study', 'reading-main');
  award('2026-11-18', '17:40', '前期运动', 14, 'exercise');
  for (let i = 0; i < 5; i++) award(i ? '2026-11-22' : '2026-11-18', '17:40', '前期家务', 4, 'chores');
  await Q.check('Only prior awards show their exact points, count and distinct days without inventing a current trend', async () => {
    await seed();
    assert.match(await page.$eval('.trend-empty', n => n.textContent), /上个 7 天共记了 40 分，分布在 2 天，共 7 次/);
    assert.equal(await page.$('.trend-highlight, .trend-plot'), null);
    await shot('previous-only');
  });
  await Q.check('A solitary uncategorized award is traceable without being presented as a recurring behavior', async () => {
    const previousState = state;
    award(date, '09:15', '独立完成一次', 2, '');
    await seed();
    assert.equal(await page.$('.trend-highlight'), null);
    assert.deepEqual(await page.$$eval('.trend-week-stats strong', ns=>ns.map(n=>n.textContent)), ['2 分', '1 次', '1 天']);
    await click(page,action('home-category','')); await page.waitForSelector('.sheet [data-week-filter="category:"]');
    assert.deepEqual(await page.$$eval('.points-week-record-copy strong', ns=>ns.map(n=>n.textContent)), ['独立完成一次']);
    await click(page,Q.action('form-close'));
    state = previousState;
  });
  for (const [categoryId, name, values] of [['study','阅读',study],['exercise','跳绳',exercise],['chores','洗碗',chores]]) {
    for (let i = 0; i < values.length; i++) if (values[i]) {
      const reading = categoryId === 'study';
      award(M.addDays(date, i - 6, zone), '14:20', reading ? '阅读绘本' : name + '第' + (i + 1) + '日',
        values[i], categoryId, reading ? 'reading-main' : '');
    }
  }
  award(date, '15:20', '阅读绘本', 2, 'habits', 'reading-other');
  award(date, '15:25', '自发帮助同学', 1, '');
  apply({ id:'music', type:'pointCategory.save', category:{name:'音乐练习',archived:false} });
  award(date, '16:00', '练习钢琴', 1, 'category-music');
  apply({ id:'pencil', type:'reward.save', reward:{id:'pencil',name:'铅笔',points:2} });
  apply({ id:'redeem', type:'reward.redeem', rewardId:'pencil' });
  await seed();
  const visible = async () => page.$$eval('.trend-legend button', rows => rows.map(row => ({ id:row.dataset.id, text:row.innerText.replace(/\n/g, '|'), label:row.getAttribute('aria-label') })));
  const layouts = evidence.layouts = [];
  async function layout(width,height) {
    await page.setViewport({width,height,deviceScaleFactor:1});
    await page.evaluate(() => document.getElementById('main').scrollTo(0,0));
    const result = await page.evaluate(() => {
      const bounds = n => { const r=n.getBoundingClientRect(); return { x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom }; };
      const card=document.querySelector('.points-trend'), plot=card.querySelector('.trend-plot');
      const entry=[...card.querySelectorAll('.trend-entry')].map(n => ({bounds:bounds(n),children:[...n.children].map(bounds)}));
      return { width:innerWidth,height:innerHeight,card:bounds(card),plot:bounds(plot),entry,
        actions:[...document.querySelectorAll('.points-main-actions button')].map(n => ({action:n.dataset.action, bounds:bounds(n)})),
        stats:[...card.querySelectorAll('.trend-week-stats > div')].map(n => ({
          text:n.innerText, bounds:bounds(n), overflow:n.scrollWidth > n.clientWidth + 1
        })),
        highlight:bounds(card.querySelector('.trend-highlight')),
        dates:[...card.querySelectorAll('.trend-x time')].map(n=>n.dateTime),
        swatches:[...card.querySelectorAll('.trend-key line')].map(n=>getComputedStyle(n).strokeDasharray),
        curves:[...card.querySelectorAll('polyline')].map(n=>n.getAttribute('points')),
        description:plot.getAttribute('aria-label'), overflow:card.scrollWidth > card.clientWidth + 1,
        rootOverflow:document.documentElement.scrollWidth > innerWidth };
    });
    layouts.push(result);
    assert.equal(result.overflow,false); assert.equal(result.rootOverflow,false);
    assert.ok(result.card.x >= 0 && result.card.right <= width);
    for (const {bounds} of result.actions) assert.ok(bounds.height >= 44 && bounds.y >= 0 && bounds.bottom <= height);
    assert.deepEqual(result.actions.map(a=>a.action), ['add-points','jump-rewards']);
    assert.ok(result.highlight.height >= 44 && result.highlight.x >= result.card.x && result.highlight.right <= result.card.right);
    assert.equal(result.stats.length,3);
    assert.ok(result.stats.every(stat => !stat.overflow && stat.bounds.x >= result.card.x && stat.bounds.right <= result.card.right));
    assert.equal(result.dates.length,7); assert.equal(result.dates[6],date);
    assert.equal(new Set(result.swatches).size,3);
    for (const entry of result.entry) {
      assert.ok(entry.bounds.height >= 48);
      assert.ok(entry.children.every((c,i) => i === 0 || c.x > entry.children[i-1].right - 1));
    }
    return result;
  }
  await Q.check('Chart coordinates, category order, totals and period differences match the SQLite ledger', async () => {
    assert.deepEqual((await visible()).map(row => row.id), ['study','exercise','chores']);
    for (const [i, amount, prior, change] of [[0,20,6,'+14'],[1,14,14,'持平'],[2,7,20,'−13']]) {
      const row=(await visible())[i]; assert.match(row.label,new RegExp('近 7 天 ' + amount + ' 分，上个 7 天 ' + prior));
      assert.ok(row.text.includes(change));
    }
    const result=await layout(390,844);
    for (const [i,values] of [study,exercise,chores].entries()) {
      assert.deepEqual(result.curves[i].split(' ').map(pair => Math.round((100 - Number(pair.split(',')[1])) * 6 / 100)), values);
    }
    const sqlStats = (from, to) => env.database.query(`
      SELECT COALESCE(SUM(json_extract(award.value, '$.points')), 0) AS earned, COUNT(*) AS count,
             COUNT(DISTINCT date(json_extract(award.value, '$.at'), '+8 hours')) AS days
      FROM saas_families AS family, json_each(family.state, '$.points') AS award
      WHERE family.id = $1 AND date(json_extract(award.value, '$.at'), '+8 hours') BETWEEN $2 AND $3`, [family, from, to]);
    const current=(await sqlStats('2026-11-24','2026-11-30')).rows[0], previous=(await sqlStats('2026-11-17','2026-11-23')).rows[0];
    const currentUi = await page.$$eval('.trend-week-stats strong', ns => ns.map(n => Number(n.textContent.match(/\d+/)[0])));
    const previousUi = await page.$$eval('.trend-week-stats > div > small', ns => ns.map(n => Number(n.textContent.match(/上个 7 天 (\d+)/)[1])));
    assert.deepEqual(currentUi, [current.earned, current.count, current.days]);
    assert.deepEqual(previousUi, [previous.earned, previous.count, previous.days]);
    assert.deepEqual(current, {earned:45, count:15, days:7});
    assert.deepEqual(previous, {earned:40, count:7, days:2});
    assert.match(await page.$eval('.trend-highlight', n => n.textContent), /阅读绘本.*学习.*5 天里记了 5 次/);
    assert.match(result.description,/11月30日 6 分/);
    assert.match(await page.$eval('.trend-limit',n=>n.textContent), /查看全部 6 类/);
    await shot('family-390'); await (await page.$('.points-trend')).screenshot({path:path.join(Q.OUT,'trend-390.png')});
    evidence.fixtures.push({study,exercise,chores,prior:[6,14,20],current,previous,currentUi,previousUi,totalRows:6,visible:await visible()});
  });
  await Q.check('The same chart and touch targets fit 320px and the explicit ledger view on a tablet', async () => {
    await layout(320,568); await shot('family-320'); await layout(980,760); await shot('tablet-ledger-980'); await layout(390,844);
  });
  await Q.check('A recurring behavior opens its own current and previous receipts, including the original record and focus on return', async () => {
    const currentRecordIds = '.sheet .points-summary-days .points-week-record-open';
    const key = 'behavior:item:reading-main';
    await click(page,'.trend-highlight');
    await page.waitForSelector('.sheet [data-week-filter="' + key + '"]');
    assert.equal(await page.$eval('#home-week-filter', n=>n.value), key);
    assert.match(await page.$eval('.trend-focus', n=>n.textContent), /20 分.*5 次，共 5 天.*6 分，1 次/);
    const saved=(await stored()).state;
    const matching=saved.points.filter(row=>row.itemId==='reading-main').sort((a,b)=>b.at.localeCompare(a.at));
    const ids=await page.$$eval(currentRecordIds, ns=>ns.map(n=>n.dataset.id));
    assert.deepEqual(ids, matching.slice(0,5).map(row=>'points:'+row.id));
    const previousLink='.points-prior-records .points-week-record-open';
    assert.equal(await page.$eval('.points-prior-records', n=>n.open),false);
    await click(page,'.points-prior-records summary');
    assert.match(await page.$eval(previousLink, n=>n.innerText), /11月18日 17:40/);
    await click(page,previousLink); await page.waitForSelector('.sheet[data-form-kind="recordDetail"]');
    assert.match(await page.$eval('.sheet-body', n=>n.textContent), /阅读绘本/);
    await click(page,Q.action('form-close')); await page.waitForSelector('.sheet [data-week-filter="' + key + '"]');
    assert.equal(await page.$eval('.points-prior-records',n=>n.open),true);
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.id),'points:'+matching[5].id);
    await shot('behavior-prior-receipt');
    await page.select('#home-week-filter','category:habits');
    await page.waitForSelector('.sheet [data-week-filter="category:habits"]');
    const other=saved.points.find(row=>row.itemId==='reading-other');
    assert.deepEqual(await page.$$eval(currentRecordIds,ns=>ns.map(n=>n.dataset.id)), ['points:'+other.id]);
    await click(page,Q.action('form-close')); await page.waitForSelector('.sheet',{hidden:true});
    assert.equal(await page.evaluate(()=>document.activeElement.matches('.trend-highlight')),true);
    evidence.behavior = {currentIds:ids, priorId:matching[5].id, excludedNamesake:other.id};
  });
  await Q.check('The legend opens only that category, preserves focus on return and exposes the real saved record', async () => {
    await click(page, action('home-category','study'));
    await page.waitForSelector('.sheet [data-week-filter="category:study"]');
    assert.equal(await page.$eval('#home-week-filter', n=>n.value),'category:study');
    const items=await page.$$eval('.sheet .points-summary-days .points-week-record-open strong', ns=>ns.map(n=>n.textContent));
    assert.equal(items.length,5); assert.ok(items.every(s=>s.startsWith('阅读')));
    await shot('study-detail');
    const entry='.sheet details[open] button[data-action="record-detail"]';
    const entryId=await page.$eval(entry,n=>n.dataset.id); await click(page,entry); await page.waitForSelector('.sheet[data-form-kind="recordDetail"]');
    assert.match(await page.$eval('.sheet-body',n=>n.textContent), /阅读绘本/);
    await click(page,Q.action('form-close')); await page.waitForSelector('.sheet [data-week-filter="category:study"]');
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.id),entryId);
    await page.select('#home-week-filter','category:category-music');
    await page.waitForSelector('.sheet [data-week-filter="category:category-music"]');
    assert.deepEqual(await page.$$eval('.sheet .points-week-record-open strong',ns=>ns.map(n=>n.textContent)),['练习钢琴']);
    await page.select('#home-week-filter','category:');
    await page.waitForSelector('.sheet [data-week-filter="category:"]');
    assert.deepEqual(await page.$$eval('.sheet .points-week-record-open strong',ns=>ns.map(n=>n.textContent)),['自发帮助同学']);
    await page.select('#home-week-filter','');
    await page.waitForSelector('.sheet .points-category-table'); assert.equal(await page.$$eval('.points-category-table tbody tr',ns=>ns.length),6);
    await click(page,Q.action('form-close')); await page.waitForSelector('.sheet',{hidden:true});
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.id),'study');
    await click(page,action('home-all-categories')); await page.waitForSelector('.points-category-table');
    await click(page,Q.action('form-close'));
  });
  await Q.check('The weekly summary opens a behavior or a category with fewer recorded awards and returns to the selected row', async () => {
    await click(page, action('home-week')); await page.waitForSelector('.points-category-table');
    assert.notEqual(await page.evaluate(() => document.activeElement?.id), 'home-week-filter', 'opening weekly summary does not auto-focus the filter select');
    const saved=(await stored()).state;
    await click(page, action('week-tab', 'behaviors'));
    const ranked = '.points-summary-behaviors ' + action('home-behavior','item:reading-main');
    await page.$eval(ranked,n=>n.scrollIntoView({block:'center',behavior:'instant'}));
    const originScroll=await page.$eval('.sheet-body',n=>n.scrollTop);
    assert.ok(originScroll >= 0);
    await click(page,ranked); await page.waitForSelector('[data-week-filter="behavior:item:reading-main"]');
    assert.equal(await page.$eval('.sheet-body',n=>n.scrollTop),0,'a detail opened from a scrolled sheet starts at its heading');
    await click(page,Q.action('form-close')); await page.waitForSelector('.points-summary-behaviors');
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.id),'item:reading-main');
    assert.ok(Math.abs(await page.$eval('.sheet-body',n=>n.scrollTop)-originScroll) < 2);
    await click(page, action('week-tab', 'overview'));
    await click(page,'.points-category-change'); await page.waitForSelector('[data-week-filter="category:chores"]');
    assert.match(await page.$eval('.trend-focus',n=>n.innerText),/上个 7 天.*20 分，5 次/);
    await click(page,'.points-prior-records summary');
    const priorIds=await page.$$eval('.points-prior-records .points-week-record-open',ns=>ns.map(n=>n.dataset.id));
    assert.deepEqual(new Set(priorIds), new Set(saved.points.filter(row=>row.name==='前期家务').map(row=>'points:'+row.id)));
    await click(page,Q.action('form-close')); await page.waitForSelector('.points-category-table');
    assert.equal(await page.evaluate(()=>document.activeElement.matches('.points-category-change')),true);
    await click(page,Q.action('form-close')); await page.waitForSelector('.sheet',{hidden:true});
  });
  await Q.check('Large point values, long and many category names stay readable on a 320px viewport', async () => {
    const longBehavior = '读完 "小河" & 复述 ' + '一起读完一本书再给家人讲一遍'.repeat(6);
    for (let i=0;i<25;i++){
      const id='extra-' + i;
      apply({id,type:'pointCategory.save',category:{name:'分类'+i+'长名称音体美合作与表达练习',archived:false}});
      award(date,'18:00','练习'+i,i===0 ? 9999999999999 : 1,'category-'+id);
    }
    for (let i=0;i<6;i++) award(M.addDays(date,-i,zone), '18:20', longBehavior, 1, 'study');
    await seed();
    const result=await layout(320,568); assert.equal(result.entry.length,3);
    assert.match((await visible())[0].text,/9999999999999/);
    await shot('many-320');
    await click(page,'.trend-highlight');
    await page.waitForFunction(key=>document.querySelector('.points-week-detail')?.dataset.weekFilter===key,{},'behavior:custom:'+longBehavior);
    assert.equal(await page.$eval('.trend-focus h3',n=>n.textContent),longBehavior);
    assert.deepEqual(await page.$$eval('.points-week-record-copy strong',ns=>ns.map(n=>n.textContent)), Array(6).fill(longBehavior));
    assert.equal(await page.$eval('.sheet-body',n=>n.scrollWidth > n.clientWidth+1), false);
    await shot('long-behavior-320');
    await click(page,Q.action('form-close')); await page.waitForSelector('.sheet',{hidden:true});
    await click(page,action('home-all-categories')); await page.waitForSelector('#home-week-filter');
    assert.equal(await page.$$eval('#home-week-filter option',ns=>ns.length),32);
    await page.select('#home-week-filter','category:category-extra-24');
    await page.waitForSelector('.sheet [data-week-filter="category:category-extra-24"]');
    assert.deepEqual(await page.$$eval('.sheet .points-week-record-open strong',ns=>ns.map(n=>n.textContent)),['练习24']);
    assert.deepEqual((await stored()).state,state);
    assert.deepEqual(Q.report.pageErrors,[]);
  });
});
