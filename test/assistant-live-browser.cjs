'use strict';

// node test/assistant-live-browser.cjs [private-env-file]
// A successful run sends one synthetic instruction through the preview model.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { createAssistantService } = require('../assistant-service.cjs');
const Q = require('./saas-browser.cjs');

const instruction = '洗澡很快加5分';
const evidence = { instruction, providerCalls: [] };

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
  const ledger = async () => {
    const { rows } = await env.database.query('SELECT revision, state FROM saas_families WHERE id=$1', [familyId]);
    return { revision: rows[0].revision, awards: rows[0].state.points.length, earned: Q.M.totals(rows[0].state).earned };
  };
  evidence.ledgerBefore = await ledger();
  await Q.B.homeView(page, 'points');
  await Q.click(page, Q.action('assistant-open'));
  await page.waitForFunction(() => window.FamilyAssistantPanel?.getState().loaded);
  await Q.B.fill(page, '#assistant-chat-input', instruction);
  progress('sending-browser-turn');
  await Q.check('the live provider returns a pending five-point bathing award in 生活习惯', async () => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/assistant/chat/turn'),
      Q.click(page, '#assistant-chat-send')
    ]);
    evidence.chatHttpStatus = response.status();
    assert.equal(evidence.chatHttpStatus, 200, 'The SaaS chat turn must succeed');
    assert.ok(evidence.providerCalls.some(call => call.httpStatus >= 200 && call.httpStatus < 300), 'This turn must receive a successful provider response');
    const { draft } = await response.json();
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
