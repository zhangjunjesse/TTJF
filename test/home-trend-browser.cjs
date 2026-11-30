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
  function award(dayKey, clock, name, points, categoryId) {
    const at = M.calendarTimestamp(dayKey, clock, zone);
    apply({ id:'a-' + (++serial), type:'points.add', name, points, categoryId, at }, at);
  }
  for (const [id, points] of [['study',6], ['exercise',14], ['chores',20]]) award('2026-11-18', '17:40', '前期记录', points, id);
  for (const [categoryId, name, values] of [['study','阅读',study],['exercise','跳绳',exercise],['chores','洗碗',chores]]) {
    for (let i = 0; i < values.length; i++) if (values[i]) award(M.addDays(date, i - 6, zone), '14:20', name + '第' + (i + 1) + '日', values[i], categoryId);
  }
  award(date, '15:20', '自己整理书包', 2, 'habits');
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
        dates:[...card.querySelectorAll('.trend-x time')].map(n=>n.dateTime),
        swatches:[...card.querySelectorAll('.trend-key line')].map(n=>getComputedStyle(n).strokeDasharray),
        curves:[...card.querySelectorAll('polyline')].map(n=>n.getAttribute('points')),
        description:plot.getAttribute('aria-label'), overflow:card.scrollWidth > card.clientWidth + 1,
        rootOverflow:document.documentElement.scrollWidth > innerWidth };
    });
    layouts.push(result);
    assert.equal(result.overflow,false); assert.equal(result.rootOverflow,false);
    assert.ok(result.card.x >= 0 && result.card.right <= width);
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
      const row=(await visible())[i]; assert.match(row.label,new RegExp('近 7 天 ' + amount + ' 分，前 7 天 ' + prior));
      assert.ok(row.text.includes(change));
    }
    const result=await layout(390,844);
    for (const [i,values] of [study,exercise,chores].entries()) {
      assert.deepEqual(result.curves[i].split(' ').map(pair => Math.round((100 - Number(pair.split(',')[1])) * 6 / 100)), values);
    }
    assert.equal(await page.$eval('.trend-observation', n => n.textContent), '近 7 天记录了 5 次「学习」，前 7 天记录了 1 次。');
    assert.match(result.description,/11月30日 6 分/);
    assert.match(await page.$eval('.trend-limit',n=>n.textContent), /查看全部 6 类/);
    await shot('family-390'); await (await page.$('.points-trend')).screenshot({path:path.join(Q.OUT,'trend-390.png')});
    evidence.fixtures.push({study,exercise,chores,prior:[6,14,20],totalRows:6,visible:await visible()});
  });
  await Q.check('The same chart and touch targets fit 320px and the explicit ledger view on a tablet', async () => {
    await layout(320,568); await shot('family-320'); await layout(980,760); await shot('tablet-ledger-980'); await layout(390,844);
  });
  await Q.check('The legend opens only that category, preserves focus on return and exposes the real saved record', async () => {
    await click(page, action('home-category','study'));
    await page.waitForSelector('.sheet [data-week-filter="category:study"]');
    assert.equal(await page.$eval('#home-week-filter', n=>n.value),'category:study');
    const items=await page.$$eval('.sheet .points-week-record-open strong', ns=>ns.map(n=>n.textContent));
    assert.equal(items.length,5); assert.ok(items.every(s=>s.startsWith('阅读')));
    await shot('study-detail');
    const entry='.sheet details[open] button[data-action="record-detail"]';
    const entryId=await page.$eval(entry,n=>n.dataset.id); await click(page,entry); await page.waitForSelector('.sheet[data-form-kind="recordDetail"]');
    assert.match(await page.$eval('.sheet-body',n=>n.textContent), /阅读第7日/);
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
  await Q.check('Large point values, long and many category names stay readable on a 320px viewport', async () => {
    for (let i=0;i<25;i++){
      const id='extra-' + i;
      apply({id,type:'pointCategory.save',category:{name:'分类'+i+'长名称音体美合作与表达练习',archived:false}});
      award(date,'18:00','练习'+i,i===0 ? 9999999999999 : 1,'category-'+id);
    }
    await seed();
    const result=await layout(320,568); assert.equal(result.entry.length,3);
    assert.match((await visible())[0].text,/9999999999999/);
    await shot('many-320');
    await click(page,action('home-all-categories')); await page.waitForSelector('#home-week-filter');
    assert.equal(await page.$$eval('#home-week-filter option',ns=>ns.length),32);
    await page.select('#home-week-filter','category:category-extra-24');
    await page.waitForSelector('.sheet [data-week-filter="category:category-extra-24"]');
    assert.deepEqual(await page.$$eval('.sheet .points-week-record-open strong',ns=>ns.map(n=>n.textContent)),['练习24']);
    assert.deepEqual((await stored()).state,state);
    assert.deepEqual(Q.report.pageErrors,[]);
  });
});
