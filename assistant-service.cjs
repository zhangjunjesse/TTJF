'use strict';

const FamilyAssistant = require('./assistant.js');
const { createChat } = require('./assistant-chat.cjs');

function createAssistantService(options = {}) {
  const apiKey = options.apiKey === undefined ? (process.env.AI_API_KEY || '') : options.apiKey;
  const baseUrl = options.baseUrl || process.env.AI_BASE_URL || (options.fetch ? 'https://api.deepseek.com' : '');
  const model = 'deepseek-flash';
  const configuredModel = options.model || process.env.AI_MODEL || model;
  const fetchImpl = options.fetch || global.fetch;
  const timeoutMs = options.timeoutMs === undefined ? 12000 : options.timeoutMs;
  // The same explicit opt-in gates every entry point, including legacy forms.
  const chatEnabled = options.chatEnabled === undefined ? process.env.AI_CHAT_ENABLED === '1' : options.chatEnabled;
  let endpoint;
  if (apiKey && baseUrl) {
    const parsed = new URL(baseUrl.replace(/\/+$/, '') + '/chat/completions');
    if (parsed.username || parsed.password || parsed.hash || parsed.search) { throw new Error('AI_BASE_URL 不能包含身份信息、查询或片段'); }
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) { throw new Error('AI_BASE_URL 需要 HTTPS，本机模型可用 localhost HTTP'); }
    endpoint = parsed.toString();
  }
  if (typeof fetchImpl !== 'function') { throw new Error('AI 服务需要 Node.js 22 的 fetch'); }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) { throw new Error('AI 超时必须为正数'); }
  if (typeof chatEnabled !== 'boolean') { throw new Error('chatEnabled 必须为布尔值'); }

  async function readBounded(response) {
    if (Number(response.headers.get('content-length') || 0) > 262144) { throw new Error('RESPONSE_TOO_LARGE'); }
    if (!response.body) { throw new Error('EMPTY_RESPONSE'); }
    const reader = response.body.getReader();
    const chunks = []; let size = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) { break; }
        size += part.value.byteLength;
        if (size > 262144) { await reader.cancel(); throw new Error('RESPONSE_TOO_LARGE'); }
        chunks.push(Buffer.from(part.value));
      }
      return Buffer.concat(chunks).toString('utf8');
    } finally { reader.releaseLock(); }
  }
  const conversation = createChat({apiKey:endpoint && configuredModel===model?apiKey:'',endpoint,model,fetchImpl,timeoutMs,readBounded,observe:options.observe,enabled:chatEnabled});
  function status() {
    const {mode,label} = conversation.status();
    return {mode,label};
  }
  async function interpret(text, state, suppliedNow, inputOptions = {}) {
    const scope = inputOptions?.context ?? 'general', targetId = inputOptions?.targetId ?? '';
    if (!inputOptions || typeof inputOptions !== 'object' || Array.isArray(inputOptions) ||
        !['general','points','pointItems','pointItemCreate'].includes(scope) || typeof targetId !== 'string' ||
        (targetId && (scope !== 'pointItems' || !state.pointItems.some(row => row.id === targetId)))) {
      return {kind:'clarify',question:'请从当前加分或常用项管理入口重新开始。', ...status()};
    }
    if (typeof text !== 'string' || !text.trim() || text.length > 1200) {
      return {kind:'clarify',question:'一次说一件事就好，请输入 1–1200 字。', ...status()};
    }
    const now = suppliedNow === undefined ? new Date() : new Date(suppliedNow);
    const form = {general:'',points:'points',pointItems:targetId ? 'pointItem' : 'point-list',pointItemCreate:'pointItem'}[scope];
    const response = await conversation.chat(text,state,now,{context:{scope,form,targetId}});
    const {mode,source,label} = response;
    // The legacy editor can present only one draft and supports fewer operations than chat.
    let result = response;
    if (response.kind === 'steps') {
      const drafts = response.steps.filter(step => step.kind === 'action' || step.kind === 'form');
      if (drafts.length !== 1 || response.steps.some(step => step !== drafts[0] && step.scope !== 'conversation')) {
        return {kind:'clarify',question:'请一次填写一项。',mode,source,label};
      }
      result = drafts[0];
    }
    if (result.kind === 'answer' || result.kind === 'clarify') return result;
    if (result.kind === 'form' && scope !== 'pointItemCreate') {
      return {kind:'clarify',question:result.question || '请补全常用行为。',mode,source,label};
    }
    const draft = FamilyAssistant.normalize(result,state,now,{context:scope,targetId});
    if (draft.action?.type === 'points.add' && result.suggestedCategoryName) draft.suggestedCategoryName = result.suggestedCategoryName;
    return {...draft,mode,source,label};
  }
  return { status, interpret, chat:conversation.chat, chatStatus:conversation.status };
}

module.exports = { createAssistantService };
