'use strict';
// node test/assistant-voice-failure-browser.cjs disabled|missing|timeout|invalid
const assert = require('node:assert/strict');
const { createAssistantService } = require('../assistant-service.cjs');
const Q = require('./saas-browser.cjs');

const scenario = process.argv[2];
assert.ok(['disabled', 'missing', 'timeout', 'invalid'].includes(scenario));
const instruction = require('../docs/assistant-acceptance-cases.json').cases.find(c=>c.id==='failure-matrix').steps[0].say;
const evidence = { scenario, instruction, requests: [], aborted: false };
const assistantService = createAssistantService({
  apiKey: scenario === 'missing' ? '' : 'test-only',
  baseUrl: 'https://test.invalid', model: 'deepseek-flash',
  chatEnabled: scenario !== 'disabled', timeoutMs: scenario === 'timeout' ? 150 : 3000,
  fetch: async (_url, { body, signal }) => {
    const user = JSON.parse(body).messages.find(message => message.role === 'user');
    evidence.requests.push(JSON.parse(user.content).instruction);
    if (scenario === 'timeout') {
      return new Promise((_, reject) => signal.addEventListener('abort', () => {
        evidence.aborted = true;
        reject(signal.reason);
      }, {once:true}));
    }
    return Response.json({choices:[]});
  }
});

Q.execute(async () => {
  Q.phase('voice-' + scenario);
  Q.report.command = Q.report.nodeCommand = 'node test/assistant-voice-failure-browser.cjs ' + scenario;
  Q.report.boundaries = ['Simulated browser speech recognition and provider failures, isolated SaaS family with temporary SQLite.'];
  Q.report.voiceFailure = evidence;
  const env = await Q.initialize({assistantService});
  const page = await env.newPage({width:390, height:844, controlledClock:true});
  Q.active(page);
  page.setDefaultTimeout(8000);
  await page.evaluateOnNewDocument(() => {
    window.SpeechRecognition = class {
      start() { window.__qaRecognizer = this; this.onstart?.(); this.onaudiostart?.(); }
      stop() { this.onend?.(); }
      abort() { this.onend?.(); }
    };
  });
  await Q.registerAndVerify(page, 'voice-' + scenario + '-' + Q.RUN + '@example.test');
  const family = await Q.createFamily(page, '语音故障验收家庭', '小禾');
  const ledger = async () => (await env.database.query('SELECT revision,state FROM saas_families WHERE id=$1', [family])).rows[0];
  const before = await ledger(), marker = env.calls.length;
  await Q.B.homeView(page, 'points');
  await Q.check('Voice ' + scenario + ' leaves a retryable transcript without a draft or business write', async () => {
    await Q.click(page, Q.action('assistant-open'));
    await page.waitForFunction(() => window.FamilyAssistantPanel.getState().loaded);
    const hold = await page.waitForSelector('[data-assistant-action="hold-voice"]:enabled', {visible:true});
    await hold.hover();
    await page.mouse.down();
    await page.waitForSelector('.assistant-recording:not([hidden])');
    await page.evaluate(words => {
      window.__qaNow += 1500;
      const result = Object.assign([{transcript:words, confidence:0.97}], {isFinal:true});
      window.__qaRecognizer.onresult({results:[result]});
    }, instruction);
    assert.ok(!env.calls.slice(marker).some(call => call.path === '/api/assistant/chat/turn'));
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/assistant/chat/turn'),
      page.mouse.up()
    ]);
    const turn = JSON.parse(response.request().postData());
    assert.equal(turn.text, instruction);
    evidence.status = response.status();
    assert.equal(evidence.status, 503);
    const body = await response.json();
    assert.equal(body.code, 'ASSISTANT_UNAVAILABLE');
    assert.equal(body.draft, undefined);
    assert.deepEqual(evidence.requests, ['timeout','invalid'].includes(scenario) ? [instruction] : []);
    assert.equal(evidence.aborted, scenario === 'timeout');
    await page.waitForSelector('#assistant-chat-error', {visible:true});
    evidence.feedback = await page.$eval('#assistant-chat-error', node => node.innerText);
    assert.match(evidence.feedback, /重试/);
    const retry = await page.waitForSelector('[data-assistant-action="retry"]:enabled', {visible:true});
    assert.equal(await retry.evaluate(node => node.innerText), '重试这条消息');
    assert.equal(await page.$('.assistant-draft-card'), null);
    assert.equal(await page.evaluate(() => window.FamilyAssistantPanel.getState().draft), null);
    const history = await env.api(page, '/api/assistant/chat/read', 'POST', {});
    assert.equal(history.status, 200);
    assert.equal(history.body.draft, undefined);
    assert.equal(history.body.retryTurn.turnId, turn.turnId);
    assert.deepEqual(history.body.messages.map(m => [m.role,m.text,m.failed]), [['user',instruction,true]]);
    evidence.writeAttempts = env.calls.slice(marker).filter(call =>
      ['/api/action','/api/parent/challenge','/api/parent/verify'].includes(call.path)).length;
    assert.equal(evidence.writeAttempts, 0);
    const after = await ledger();
    assert.deepEqual(after, before);
    evidence.revisions = [before.revision, after.revision];
    assert.deepEqual(Q.report.pageErrors, []);
    await Q.shot(page, 'voice-' + scenario + '-retry');
  });
});
