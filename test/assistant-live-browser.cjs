'use strict';

// node test/assistant-live-browser.cjs [private-env-file]
// A successful run sends one synthetic instruction through the preview model.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { createAssistantService } = require('../assistant-service.cjs');
const Q = require('./saas-browser.cjs');

const scenario = process.env.ASSISTANT_LIVE_CASE || 'award';
const instructions = {
  'car-price': '兑换玩具车×2，扣10分，然后查余额',
  'car-balance': '我想兑换玩具车，能换两辆吗？',
  'book-balance': '我家孩子想用手里的积分换两本书，你帮我算算够不够？',
  award: '洗澡很快加5分',
  voice: '洗澡很快加5分',
  legacy: '洗澡很快加5分',
  form: '以后独立阅读20分钟，每次奖励5分',
  'batch-categorize': '帮我把还没有分类的加分记录批量归一下类'
};
assert.ok(Object.hasOwn(instructions, scenario), 'Unknown live assistant scenario');
const car = scenario.startsWith('car-');
const giftCase = car || scenario === 'book-balance';
const gift = car ? { id:'car', name:'玩具车', points:7 } : { id:'book', name:'书', points:2 };
const instruction = instructions[scenario];
const evidence = { scenario, instruction, providerCalls: [], steps: [] };

function progress(stage) {
  evidence.stage = stage;
  fs.mkdirSync(Q.OUT, { recursive: true });
  fs.writeFileSync(path.join(Q.OUT, 'live-progress.json'), JSON.stringify(evidence, null, 2) + '\n');
}

function modelSettings(args) {
  if (args.length > 1) throw new Error('Usage: node test/assistant-live-browser.cjs [private-env-file]');
  const file = args[0] || '.env.saas.local';
  let settings = process.env;
  if (args.length || fs.existsSync(file)) settings = parseEnv(fs.readFileSync(file, 'utf8'));
  // Take the entire credential/endpoint pair from one source. Reading a file
  // this way leaves its mail, database, account, and model secrets out of process.env.
  const apiKey = (settings.AI_API_KEY || '').trim(), baseUrl = (settings.AI_BASE_URL || '').trim(), model = (settings.AI_MODEL || '').trim();
  if (apiKey && !baseUrl) throw new Error('Set AI_BASE_URL alongside AI_API_KEY in the same configuration');
  if (apiKey && !model) throw new Error('Set AI_MODEL alongside AI_API_KEY in the same configuration');
  return { apiKey, baseUrl, model,
    chatEnabled: settings.AI_CHAT_ENABLED === '1', formOnly: settings.AI_FORM_ONLY === '1' };
}

function browserEnvironment(apiKey) {
  const system = new Set(['SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'PATH', 'PATHEXT', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR',
    'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'HOME', 'LANG', 'TZ',
    'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'LD_LIBRARY_PATH']);
  return Object.fromEntries(Object.entries(process.env).filter(([key, value]) => system.has(key.toUpperCase()) && !value.includes(apiKey)));
}

function publicLabel(value, apiKey) {
  return /^[a-zA-Z0-9._/:[\]-]{1,160}$/.test(value) && !value.includes(apiKey) ? value : '[redacted]';
}

async function observedFetch(apiKey, endpoint, request) {
  const body = JSON.parse(request.body);
  const users = body.messages.filter(message => message.role === 'user');
  assert.equal(users.length, 1);
  const input = JSON.parse(users[0].content);
  assert.equal(input.instruction, instruction, 'The live fixture sends only its synthetic instruction');
  assert.equal(body.model, 'deepseek-flash');
  const call = { host: publicLabel(new URL(endpoint).hostname, apiKey), requestedModel: publicLabel(body.model, apiKey), httpStatus: null };
  evidence.providerCalls.push(call);
  const started = Date.now();
  progress('contacting-model');
  try {
    const response = await fetch(endpoint, request);
    call.httpStatus = response.status;
    return response;
  } finally {
    call.elapsedToHeadersMs = Date.now() - started;
    progress('model-request-finished');
  }
}

async function seedGiftBalance(env, page, familyId) {
  async function send(route, payload) {
    const response = await env.api(page, route, 'POST', payload);
    assert.equal(response.status, 200, route);
    return response.body;
  }
  let { revision } = (await env.api(page, '/api/state')).body;
  ({ revision } = await send('/api/action', { revision, action: { id: 'live-setup', type: 'parent.setup', method: 'pin', pin: Q.PIN, confirmPin: Q.PIN } }));
  for (const action of [{ id: 'live-credit', type: 'points.add', name: '已有积分', points: gift.points },
    { id: 'live-gift', type: 'reward.save', reward: { ...gift, category: 'daily', enabled: true } }]) {
    const { challengeId } = await send('/api/parent/challenge', { action, revision });
    const { grant } = await send('/api/parent/verify', { challengeId, answer: Q.PIN });
    ({ revision } = await send('/api/action', { action, revision, grant }));
  }
  await page.reload({ waitUntil: 'load' });
  await Q.ready(page, familyId);
}

Q.execute(async () => {
  Q.phase('live-assistant');
  Q.report.command = Q.report.nodeCommand = 'node test/assistant-live-browser.cjs';
  Q.report.boundaries = ['The local SaaS uses a new synthetic family, a temporary SQLite database, and an in-memory mailbox.',
    'The assistant uses its normal AI_* settings and sends the synthetic chat turn to the configured provider over the network.'];
  Q.report.liveAssistant = evidence;
  progress('checking-chat-configuration');
  const settings = modelSettings(process.argv.slice(2));
  const assistant = createAssistantService({ ...settings, observe: step => evidence.steps.push(step),
    fetch: (url, request) => observedFetch(settings.apiKey, url, request) });
  evidence.chatMode = assistant.chatStatus().mode;
  assert.equal(evidence.chatMode, 'connected', 'Start the acceptance check with AI_CHAT_ENABLED=1 and the preview model credentials');
  progress('creating-synthetic-family');
  const env = await Q.initialize({ assistantService: assistant, browserEnv: browserEnvironment(settings.apiKey) });
  const page = await env.newPage({ width: 390, height: 844, controlledClock: scenario === 'voice' });
  Q.active(page);
  if (scenario === 'voice') {
    Q.report.boundaries.push('Browser speech recognition is simulated. The transcript goes to the live model.');
    await page.evaluateOnNewDocument(() => {
      window.SpeechRecognition = class {
        start() { window.__qaRecognizer = this; this.onstart?.(); this.onaudiostart?.(); }
        stop() { this.onend?.(); }
        abort() { this.onend?.(); }
      };
    });
  } else if (scenario === 'legacy') {
    Q.report.boundaries.push('Omit the optional chat panel script to expose the original instruction form.');
    await page.setRequestInterception(true);
    page.on('request', request => new URL(request.url()).pathname === '/assistant-panel.js'
      ? request.respond({ status: 200, contentType: 'application/javascript', body: '' }) : request.continue());
  }
  await Q.registerAndVerify(page, 'live-assistant-' + Q.RUN + '@example.test');
  const familyId = await Q.createFamily(page, '助手验收家庭', '小禾');
  if (giftCase) await seedGiftBalance(env, page, familyId);
  if (scenario === 'batch-categorize') {
    let { revision } = (await env.api(page, '/api/state')).body;
    for (const [idx, row] of [['自主阅读', 5], ['跳绳', 4], ['洗碗', 3]].entries()) {
      const res = await env.api(page, '/api/action', 'POST', {
        revision,
        action: { id: 'live-batch-' + idx, type: 'points.add', name: row[0], points: row[1] }
      });
      assert.equal(res.status, 200, 'seed uncategorized award');
      revision = res.body.revision;
    }
    await page.reload({ waitUntil: 'load' });
    await Q.ready(page, familyId);
  }
  const ledger = async () => {
    const { rows } = await env.database.query('SELECT revision, state FROM saas_families WHERE id=$1', [familyId]);
    const { state, revision } = rows[0], { earned, available } = Q.M.totals(state);
    return { revision, earned, available, awards: state.points.length,
      rules: state.pointItems.length, rewards: state.rewards.length, requests: state.requests.length, redemptions: state.redemptions.length };
  };
  evidence.ledgerBefore = await ledger();
  await Q.B.homeView(page, 'points');
  const marker = env.calls.length;
  async function verifyNoWrite() {
    evidence.ledgerAfter = await ledger();
    assert.deepEqual(evidence.ledgerAfter, evidence.ledgerBefore);
    evidence.writeAttempts = env.calls.slice(marker).filter(call =>
      ['/api/action', '/api/parent/challenge', '/api/parent/verify'].includes(call.path)).length;
    assert.equal(evidence.writeAttempts, 0);
  }
  if (scenario === 'legacy') {
    await Q.check('the original instruction form opens an unsaved award via the live model', async () => {
      await Q.click(page, Q.action('voice'));
      await Q.B.fill(page, '[name="speech"]', instruction);
      progress('sending-legacy-instruction');
      const [response] = await Promise.all([
        page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/assistant'),
        Q.click(page, 'button[form="editor-form"]')
      ]);
      evidence.legacyHttpStatus = response.status();
      assert.equal(response.status(), 200);
      assert.ok(evidence.providerCalls.some(call => call.httpStatus === 200));
      const result = await response.json();
      evidence.source = result.source;
      assert.equal(result.source, 'model');
      assert.equal(result.mode, 'connected');
      assert.equal(result.action?.type, 'points.add');
      const {name, points, categoryId} = result.action.payload;
      evidence.award = {name, points, categoryId};
      assert.deepEqual(evidence.award, {name:'洗澡很快', points:5, categoryId:'habits'});
      await page.waitForFunction(() => window.FamilyDemo.getUI().form === 'points');
      evidence.form = await page.$eval('#editor-form', el => ({name:el.elements.name.value, points:el.elements.points.value}));
      assert.deepEqual(evidence.form, {name, points:String(points)});
      await verifyNoWrite();
      assert.deepEqual(Q.report.pageErrors, []);
      await Q.shot(page, 'live-ai-legacy-award');
      progress('verified');
    });
    return;
  }
  if (scenario === 'form') {
    for (const action of ['add-points','point-list','point-item-new']) await Q.click(page,Q.action(action));
    assert.equal((await Q.ui(page)).form,'pointItem');
  }
  await Q.click(page, Q.action('assistant-open'));
  await page.waitForFunction(() => window.FamilyAssistantPanel?.getState().loaded);
  if (scenario === 'voice') {
    const hold = await page.waitForSelector('[data-assistant-action="hold-voice"]', {visible:true});
    await page.waitForFunction(node => !node.disabled, {}, hold);
    await hold.hover();
    await page.mouse.down();
    await page.waitForSelector('.assistant-recording:not([hidden])');
    await page.evaluate(words => {
      window.__qaNow += 1500;
      const result = Object.assign([{transcript:words, confidence:0.97}], {isFinal:true});
      window.__qaRecognizer.onresult({results:[result]});
    }, instruction);
    assert.equal(evidence.providerCalls.length, 0);
    assert.ok(!env.calls.slice(marker).some(call => call.path === '/api/assistant/chat/turn'));
  } else await Q.B.fill(page, '#assistant-chat-input', instruction);
  progress('sending-browser-turn');
  const label = scenario === 'form' ? 'the live provider fills an unsaved rule with the reading duration and score' :
    scenario === 'batch-categorize' ? 'the live provider inspects uncategorized awards and drafts batch categorization without writes' :
    scenario === 'car-price' ? 'the chat asks to correct the quoted total before a debit or balance follow-up' :
    giftCase ? 'the live provider checks the two requested gifts and reports the shortfall' : 'the live provider returns a pending five-point bathing award in 生活习惯';
  await Q.check(label, async () => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/assistant/chat/turn'),
      scenario === 'voice' ? page.mouse.up() : Q.click(page, '#assistant-chat-send')
    ]);
    evidence.chatHttpStatus = response.status();
    assert.equal(evidence.chatHttpStatus, 200, 'The SaaS chat turn must succeed');
    assert.ok(evidence.providerCalls.some(call => call.httpStatus >= 200 && call.httpStatus < 300), 'This turn must receive a successful provider response');
    const { draft, messages } = await response.json();
    if (giftCase) {
      assert.equal(draft, undefined);
      const result = messages.at(-1).result;
      evidence.source = result.source;
      assert.equal(result.source, 'model');
      assert.equal(result.mode, 'connected');
      const steps = result.kind === 'steps' ? result.steps : [result];
      let expectedText;
      if (scenario === 'car-price') {
        assert.equal(steps.length, 1);
        assert.equal(steps[0].kind, 'clarify');
        evidence.clarification = steps[0].question;
        expectedText = ['14分','10分'];
      } else {
        const eligibility = steps.find(step => step.query?.type === 'rewards');
        const item = eligibility?.data?.rows.find(row => row.id === gift.id);
        assert.ok(item, 'The live query must return the requested gift from this family');
        evidence.eligibility = { quantity: item.quantity, total: item.totalPoints, missing: item.gap };
        assert.deepEqual(evidence.eligibility, { quantity: 2, total: 2 * gift.points, missing: gift.points });
        expectedText = [2 * gift.points + '分', '差' + gift.points + '分'];
      }
      await page.waitForFunction(expected => {
        const reply = Array.from(document.querySelectorAll('.assistant-message:not(.assistant-message-user)')).at(-1);
        const text = reply?.innerText.replace(/\s/g, '') || '';
        return expected.every(part => text.includes(part));
      }, {}, expectedText);
      evidence.visibleSource = await page.$$eval('.assistant-message:not(.assistant-message-user)', replies =>
        replies.at(-1).querySelector('.assistant-message-source')?.innerText);
      assert.equal(evidence.visibleSource, 'AI');
      evidence.ledgerAfter = await ledger();
      assert.deepEqual(evidence.ledgerAfter, evidence.ledgerBefore);
      assert.deepEqual(Q.report.pageErrors, []);
      await Q.shot(page, 'live-ai-' + scenario);
      progress('verified');
      return;
    }
    assert.ok(draft, 'The provider must prepare a draft');
    assert.equal(draft.turnId, JSON.parse(response.request().postData()).turnId);
    evidence.source = draft.result.source;
    assert.equal(evidence.source, 'model');
    assert.equal(draft.result.mode, 'connected');
    assert.equal(draft.actions.length, 1);
    const [pending] = draft.actions;
    assert.equal(pending.status, 'pending');
    const candidate = draft.result.kind === 'steps' ? draft.result.steps[pending.index] : draft.result;
    const calls = evidence.steps.flatMap(step => step.tools);
    assert.ok(calls.includes('load_skill'));
    if (scenario === 'form') {
      assert.ok(calls.includes('draft_rule'));
      assert.equal(candidate.action?.type,'pointItem.save');
      assert.equal(candidate.action.payload.item.id,undefined);
      assert.equal(await page.$eval('.assistant-message-current .assistant-message-source', node => node.textContent),'AI');
      await Q.click(page,'[data-assistant-action="apply"]');
      evidence.form = await page.$eval('#editor-form',el=>({name:el.elements.name.value,points:el.elements.points.value}));
      assert.match(evidence.form.name,/独立阅读/);
      assert.match(evidence.form.name,/(20|二十)\s*分钟/);
      assert.equal(evidence.form.points,'5');
      evidence.ledgerAfter = await ledger();
      assert.deepEqual(evidence.ledgerAfter,evidence.ledgerBefore);
      assert.deepEqual(Q.report.pageErrors,[]);
      await Q.shot(page,'live-ai-unsaved-rule');
      progress('verified');
      return;
    }
    if (scenario === 'batch-categorize') {
      assert.ok(calls.includes('inspect_uncategorized_points'));
      assert.ok(calls.includes('draft_batch_categorize'));
      assert.equal(candidate.action?.type, 'points.categorizeBatch');
      assert.ok(Array.isArray(candidate.action.payload.assignments) && candidate.action.payload.assignments.length >= 1);
      const card = '.assistant-message-current .assistant-draft-pending';
      await page.waitForSelector(card, { visible: true });
      evidence.visibleSource = await page.$eval('.assistant-message-current .assistant-message-source', node => node.textContent);
      assert.equal(evidence.visibleSource, 'AI');
      await verifyNoWrite();
      assert.deepEqual(Q.report.pageErrors, []);
      await Q.shot(page, 'live-ai-batch-categorize');
      progress('verified');
      return;
    }
    assert.ok(calls.includes('draft_award'));
    assert.equal(candidate.action?.type, 'points.add');
    const { name, points, categoryId } = candidate.action.payload;
    evidence.award = { name, points, categoryId };
    assert.deepEqual(evidence.award, { name: '洗澡很快', points: 5, categoryId: 'habits' });
    const card = '.assistant-message-current .assistant-draft-pending';
    await page.waitForSelector(card, { visible: true });
    evidence.visibleSource = await page.$eval('.assistant-message-current .assistant-message-source', node => node.textContent);
    assert.equal(evidence.visibleSource, 'AI');
    const caption = await page.$eval(card + ' p', node => node.textContent);
    assert.match(caption, /洗澡很快/);
    assert.match(caption, /\+5\s*分/);
    assert.match(caption, /生活习惯/);
    await verifyNoWrite();
    assert.deepEqual(Q.report.pageErrors, []);
    await Q.shot(page, 'live-ai-bathing-award');
    progress('verified');
  });
});
