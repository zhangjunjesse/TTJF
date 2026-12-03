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
  award: '洗澡很快加5分'
};
assert.ok(Object.hasOwn(instructions, scenario), 'Unknown live assistant scenario');
const car = scenario.startsWith('car-');
const giftCase = scenario !== 'award';
const gift = car ? { id:'car', name:'玩具车', points:7 } : { id:'book', name:'书', points:2 };
const instruction = instructions[scenario];
const evidence = { scenario, instruction, providerCalls: [] };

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
  const input = JSON.parse(body.messages.at(-1).content);
  assert.equal(input.instruction, instruction, 'The live fixture sends only its synthetic instruction');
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
  const assistant = createAssistantService({ ...settings, fetch: (url, request) => observedFetch(settings.apiKey, url, request) });
  evidence.chatMode = assistant.chatStatus().mode;
  assert.equal(evidence.chatMode, 'connected', 'Start the acceptance check with AI_CHAT_ENABLED=1 and the preview model credentials');
  progress('creating-synthetic-family');
  const env = await Q.initialize({ assistantService: assistant, browserEnv: browserEnvironment(settings.apiKey) });
  const page = await env.newPage({ width: 390, height: 844 });
  Q.active(page);
  await Q.registerAndVerify(page, 'live-assistant-' + Q.RUN + '@example.test');
  const familyId = await Q.createFamily(page, '助手验收家庭', '小禾');
  if (giftCase) await seedGiftBalance(env, page, familyId);
  const ledger = async () => {
    const { rows } = await env.database.query('SELECT revision, state FROM saas_families WHERE id=$1', [familyId]);
    const { state, revision } = rows[0], { earned, available } = Q.M.totals(state);
    return { revision, earned, available, awards: state.points.length,
      rewards: state.rewards.length, requests: state.requests.length, redemptions: state.redemptions.length };
  };
  evidence.ledgerBefore = await ledger();
  await Q.B.homeView(page, 'points');
  await Q.click(page, Q.action('assistant-open'));
  await page.waitForFunction(() => window.FamilyAssistantPanel?.getState().loaded);
  await Q.B.fill(page, '#assistant-chat-input', instruction);
  progress('sending-browser-turn');
  const label = scenario === 'car-price' ? 'the chat asks to correct the quoted total before a debit or balance follow-up' :
    giftCase ? 'the live provider checks the two requested gifts and reports the shortfall' : 'the live provider returns a pending five-point bathing award in 生活习惯';
  await Q.check(label, async () => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/assistant/chat/turn'),
      Q.click(page, '#assistant-chat-send')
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
    evidence.ledgerAfter = await ledger();
    assert.deepEqual(evidence.ledgerAfter, evidence.ledgerBefore);
    assert.deepEqual(Q.report.pageErrors, []);
    await Q.shot(page, 'live-ai-bathing-award');
    progress('verified');
  });
});
