/* Structured draft validation and speech transcription. Never writes state. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) { module.exports = factory(require('./model.js')); }
  else { root.FamilyAssistant = factory(root.FamilyModel); }
}(typeof window !== 'undefined' ? window : this, function (M) {
  'use strict';
  function trim(s) { return String(s || '').replace(/^\s+|\s+$/g, ''); }
  function clarify(q) { return {kind:'clarify', question:q}; }
  function answer(a) { return {kind:'answer', answer:a}; }
  function brief(s, n) { return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  function find(list, id) { for (var i = 0; i < list.length; i++) { if (list[i].id === id) { return list[i]; } } return null; }
  function copyFields(source, names) {
    var out = {}, i;
    for (i = 0; i < names.length; i++) { if (Object.prototype.hasOwnProperty.call(source || {}, names[i])) { out[names[i]] = source[names[i]]; } }
    return out;
  }
  var has = function (value, key) { return Object.prototype.hasOwnProperty.call(value, key); };
  function namedPointCategory(state, raw, create) {
    var name = typeof raw === 'string' ? trim(raw) : '';
    if (!name || name.length > 24) return {question:'请提供 1–24 个字的积分分类名称。'};
    var category = M.pointCategories(state).find(function (row) { return row.name.toLowerCase() === name.toLowerCase(); });
    if (category) {
      return category.archived ? {question:'「' + category.name + '」已归档。请在积分分类管理中恢复它，或选择其他分类。'} : {categoryId:category.id};
    }
    if (!create && name === '未分类') { return {categoryId:''}; }
    if (name === '未分类') { return {question:'「未分类」是预留名称，请为新分类取另一个名字。'}; }
    return create ? {newCategoryName:name} : {suggestedCategoryName:name};
  }
  function fillPointCategory(state, fields, options, award) {
    var keys = ['categoryId','newCategoryName','suggestedCategoryName'].filter(function (key) { return has(fields,key); });
    if (keys.length > 1) return {question:'请选择一个已有分类，或提供一个新分类名称。'};
    if (has(fields,'categoryId')) {
      var selected = find(M.pointCategories(state),fields.categoryId);
      if (fields.categoryId !== '' && (!selected || selected.archived)) return {question:'请选择当前家庭启用的积分分类，或选未分类。'};
    } else if (keys.length) {
      if (!award) return {question:'请先在积分分类管理中新建这个分类，再为常用行为选用。'};
      var choice = namedPointCategory(state,fields[keys[0]],keys[0] === 'newCategoryName');
      if (choice.question) return choice;
      delete fields[keys[0]];
      if (choice.suggestedCategoryName) { fields.categoryId = ''; return choice; }
      Object.assign(fields,choice);
    }
    return {};
  }
  function pointCategoryCreationDraft(choice, state, rawNote) {
    if (choice.question) { return clarify(choice.question); }
    if (choice.suggestedCategoryName) { return clarify('家里还没有「' + choice.suggestedCategoryName + '」。要新建这个积分分类吗？'); }
    if (choice.newCategoryName) {
      var note = typeof rawNote === 'string' ? trim(rawNote) : '';
      if (note.length > 200) { return clarify('分类备注最多 200 个字，请精简后再试。'); }
      var categoryPayload = note ? { name: choice.newCategoryName, note: note } : { name: choice.newCategoryName };
      return {kind:'action',action:{type:'pointCategory.save',payload:{category:categoryPayload}},
        title:'新建积分分类',summary:'新建「' + choice.newCategoryName + '」' + (note ? '（备注：' + note + '）' : '') + '，确认后可供家庭加分使用。'};
    }
    var row = find(M.pointCategories(state), choice.categoryId);
    return row ? answer('「' + row.name + '」已在家庭分类中，加分时可以直接选用。') : clarify('请说要创建的积分分类名称。');
  }
  function resolveAwardCategory(state, fields, decision, item) {
    var categoryId = fields.categoryId !== undefined ? fields.categoryId :
      (!fields.newCategoryName && !fields.suggestedCategoryName && !decision.suggestedCategoryName && item ? item.categoryId : undefined);
    var category = categoryId ? find(M.pointCategories(state), categoryId) : null;
    return {categoryId:categoryId, category:category, unresolved:!!(categoryId && (!category || category.archived))};
  }
  function pointCategoryCaption(fields, decision, category, missingOrArchived) {
    if (fields.newCategoryName) { return '新建并归入「' + fields.newCategoryName + '」'; }
    if (decision.suggestedCategoryName) { return '未分类，可新建「' + decision.suggestedCategoryName + '」'; }
    if (missingOrArchived) { return category ? '原分类已归档，请重选分类' : '原分类已更新，请重选分类'; }
    return category ? category.name : '未分类';
  }
  function plain(value) { return !!value && Object.prototype.toString.call(value) === '[object Object]'; }
  function query(q, state, now) {
    var totals = M.totals(state), reward, rows, date, i;
    if (!q || q.type === 'balance') { return answer('现在可用 ' + totals.available + ' 分，累计获得 ' + totals.earned + ' 分。'); }
    if (q.type === 'reward_gap') {
      reward = find(state.rewards, q.rewardId);
      if (!reward || !reward.enabled) { return clarify('没有找到这个可兑换礼品，请从礼品列表选择。'); }
      if (totals.available < reward.points) { return answer('兑换“' + reward.name + '”需要 ' + reward.points + ' 分，还差 ' + (reward.points - totals.available) + ' 分。'); }
      var allowed = M.availability(state, reward.id, now);
      return answer('积分已经够换“' + reward.name + '”了。' + (allowed.allowed ? '可以先提出兑换申请，再请家长确认。' : allowed.reason + '。'));
    }
    if (q.type === 'redeemable') {
      rows = [];
      for (i = 0; i < state.rewards.length; i++) { if (M.availability(state, state.rewards[i].id, now).allowed) { rows.push(state.rewards[i].name + '（' + state.rewards[i].points + '分）'); } }
      return answer(rows.length ? '现在可以申请兑换：' + rows.join('、') + '。' : '现在没有符合积分和日期条件的礼品，可以看看各个礼品的兑换条件。');
    }
    if (q.type === 'tasks') {
      date = q.date || M.dateKey(now); M.dateKey(date); rows = [];
      for (i = 0; i < state.tasks.length; i++) { if (state.tasks[i].date === date && M.isActiveTask(state.tasks[i]) && !state.tasks[i].done) { rows.push((state.tasks[i].time || '当天') + ' ' + state.tasks[i].title); } }
      return answer(rows.length ? date + '：' + rows.join('；') + '。' : date + ' 没有未完成的事项。');
    }
    return clarify('可以帮你查积分、看提醒，或整理一笔加分和一个礼品。');
  }
  function scopeOf(options) {
    var scope = options && options.context || 'general';
    return ['general', 'points', 'pointItems', 'pointItemCreate'].indexOf(scope) >= 0 ? scope : '';
  }
  function normalizePointItemCreate(candidate, state, now, options) {
    if (options && options.targetId) { return clarify('这里只新建常用行为，请从管理列表修改已有行为。'); }
    var item, fields, check, checked, missing = [];
    if (candidate.kind === 'form' && candidate.form === 'pointItem' && plain(candidate.fields)) { item = candidate.fields; }
    else if (candidate.kind === 'action' && plain(candidate.action) && candidate.action.type === 'pointItem.save' && plain(candidate.action.payload) && plain(candidate.action.payload.item)) { item = candidate.action.payload.item; }
    else { return clarify('这里只填写一个新的常用行为，不会直接加分或修改已有行为。'); }
    if (Object.prototype.hasOwnProperty.call(item, 'id')) { return clarify('这里只新建常用行为，请从管理列表修改已有行为。'); }
    fields = copyFields(item, ['name','points','reason','enabled','categoryId']);
    if (typeof fields.name === 'string') { fields.name = trim(fields.name); }
    if (typeof fields.reason === 'string') { fields.reason = trim(fields.reason); }
    if (fields.reason === null) { fields.reason = ''; }
    if (fields.name === undefined || fields.name === null || fields.name === '') { delete fields.name; }
    if (fields.points === undefined || fields.points === null || fields.points === '') { delete fields.points; }
    if (fields.reason === undefined) { delete fields.reason; }
    if (fields.enabled === undefined) { delete fields.enabled; }
    // Check every supplied field with the real domain rules. Temporary required
    // values exist only for validation; missing values never enter the form.
    var decision = fillPointCategory(state, fields, options, false);
    if (decision.question) { return clarify(decision.question); }
    check = copyFields(fields, ['name','points','reason','enabled','categoryId']);
    if (check.name === undefined) { check.name = '待填写行为'; }
    if (check.points === undefined) { check.points = 1; }
    checked = normalize({kind:'action',action:{type:'pointItem.save',payload:{item:check}}}, state, now, {context:'pointItems'});
    if (checked.kind !== 'action') { return checked; }
    if (fields.name === undefined) { missing.push('name'); }
    if (fields.points === undefined) { missing.push('points'); }
    if (missing.length) {
      return {kind:'form',form:'pointItem',fields:fields,missing:missing,
        question:missing.length === 2 ? '请补充行为名称和每次的分值。' : (missing[0] === 'name' ? '这个常用行为叫什么名字？' : '这个常用行为以后每次加多少分？')};
    }
    return {kind:'action',action:{type:'pointItem.save',payload:{item:fields}},title:'新增常用加分项',
      summary:fields.name + ' · 每次 ' + fields.points + ' 分' + (fields.enabled === undefined ? '' : ' · ' + (fields.enabled ? '启用' : '停用，保留历史'))};
  }
  function normalize(candidate, state, now, options) {
    now = now === undefined ? new Date() : new Date(now);
    var scope = scopeOf(options);
    if (!scope) { return clarify('请从当前加分或常用项管理入口重新开始。'); }
    if (!plain(candidate)) { return clarify('没有理解清楚，请换个说法。'); }
    if (candidate.kind === 'clarify') { return clarify(brief(trim(candidate.question) || '还需要哪一项信息？', 160)); }
    if (scope === 'pointItemCreate') { return normalizePointItemCreate(candidate, state, now, options); }
    if (candidate.kind === 'answer' || candidate.kind === 'query') { return query(candidate.query || {type:'balance'}, state, now); }
    if (candidate.kind !== 'action' || !plain(candidate.action) || !plain(candidate.action.payload)) { return clarify('可以说“明天七点半提醒带水杯”，或“主动整理书包，加五分”。'); }
    var type = candidate.action.type, p = candidate.action.payload, payload, flat, row, title, summary;
    if ((scope === 'points' && type !== 'points.add') || (scope === 'pointItems' && type !== 'pointItem.save')) {
      return clarify(scope === 'points' ? '这里帮你填写一次加分。管理常用项请使用常用加分项里的 AI 入口。' : '这里管理常用加分项，不会直接给孩子加分。请描述新增、修改、停用或启用。');
    }
    if (type === 'points.add') {
      payload = copyFields(p, ['itemId','name','points','reason','at','categoryId','newCategoryName']); title = '确认加分';
      row = payload.itemId ? find(state.pointItems, payload.itemId) : null;
      if (row && payload.name === undefined) { payload.name = row.name; }
      if (row && payload.points === undefined) { payload.points = row.points; }
      if (payload.reason === undefined || payload.reason === null) { payload.reason = ''; }
      if (typeof payload.reason === 'string') { payload.reason = trim(payload.reason); }
    } else if (type === 'pointCategory.save' && plain(p.category)) {
      return pointCategoryCreationDraft(namedPointCategory(state,p.category.name,true), state, p.category.note);
    } else if (type === 'pointItem.save' && plain(p.item)) {
      payload = {item:copyFields(p.item, ['id','name','points','reason','enabled','categoryId'])};
      if (options && options.targetId) {
        if (payload.item.id && payload.item.id !== options.targetId) { return clarify('候选目标与当前编辑项不同，请重新选择。'); }
        payload.item.id = options.targetId;
      }
      row = payload.item.id ? find(state.pointItems, payload.item.id) : null;
      if (payload.item.id && !row) { return clarify('没有找到这个常用加分项，请从管理列表重新选择。'); }
      ['name','points','reason','enabled'].forEach(function (key) {
        if (payload.item[key] === undefined && row) { payload.item[key] = row[key]; }
      });
      if (payload.item.reason === undefined) { payload.item.reason = ''; }
      if (payload.item.enabled === undefined) { payload.item.enabled = true; }
      title = row ? '调整常用加分项' : '新增常用加分项';
      summary = (payload.item.name || '请填写名称') + ' · 每次 ' + payload.item.points + ' 分 · ' + (payload.item.enabled ? '启用' : '停用，保留历史');
    } else if (type === 'task.save' && plain(p.task)) {
      payload = {task:copyFields(p.task, ['id','type','title','date','time','note','remindDays'])};
      title = p.task.id ? '修改提醒' : '添加提醒';
      row = p.task.id ? find(state.tasks, p.task.id) : null;
      if (p.task.id && !M.isActiveTask(row)) { return clarify('要修改哪条提醒？请从列表选择。'); }
      summary = (p.task.date || (row && row.date) || '') + ' ' + (p.task.time === undefined ? ((row && row.time) || '') : p.task.time) + ' · ' + (p.task.title || (row && row.title) || '');
    } else if (type === 'reward.save' && plain(p.reward)) {
      payload = {reward:copyFields(p.reward, ['id','name','points','category','icon','enabled'])};
      title = p.reward.id ? '修改礼品' : '添加礼品';
      if (p.reward.id && !find(state.rewards, p.reward.id)) { return clarify('没有找到要修改的礼品，请从列表选择。'); }
      summary = (p.reward.name || '') + ' · ' + p.reward.points + ' 分 · ' + ({daily:'日常可兑',weekend:'周末可兑',outing:'月底可兑'}[p.reward.category || 'daily']);
    } else if (type === 'redemption.request') {
      payload = copyFields(p, ['rewardId','quantity']); row = find(state.rewards, payload.rewardId);
      if (!row) { return clarify('想兑换哪个礼品？请说礼品名称。'); }
      title = '申请兑换'; summary = row.name + (p.quantity > 1 ? ' × ' + p.quantity : '') + ' · ' + row.points * (p.quantity || 1) + ' 分，等待家长确认';
    } else if (type === 'task.toggle' || type === 'task.ack' || type === 'task.snooze') {
      payload = copyFields(p, ['taskId']); row = find(state.tasks, payload.taskId);
      if (!M.isActiveTask(row)) { return clarify('要处理哪条提醒？请从列表选择。'); }
      if (type === 'task.snooze') { payload.minutes = 10; }
      title = type === 'task.toggle' ? (row.done ? '恢复为未完成' : '完成提醒') : (type === 'task.ack' ? '知道了' : '10 分钟后提醒');
      summary = title + ' · ' + row.title;
    } else { return clarify('这项操作请使用页面上的对应按钮；家长验证不能由 AI 代替。'); }
    var decision = {};
    if (type === 'points.add' || type === 'pointItem.save') {
      decision = fillPointCategory(state, payload.item || payload, options, type === 'points.add');
      if (decision.question) { return clarify(decision.question); }
    }
    flat = {id:'ai-check-' + now.getTime(), type:type};
    while (state.appliedActions && state.appliedActions.indexOf(flat.id) >= 0) { flat.id += '-next'; }
    Object.keys(payload).forEach(function (key) { flat[key] = payload[key]; });
    try { M.apply(state, flat, now); }
    catch (error) { return clarify(error.message); }
    if (type === 'points.add') {
      var resolved = resolveAwardCategory(state, payload, decision, row);
      summary = '+' + payload.points + ' 分 · ' + payload.name + (payload.reason ? ' · ' + payload.reason : '') + ' · ' +
        pointCategoryCaption(payload, decision, resolved.category, resolved.unresolved);
    }
    return Object.assign({kind:'action', action:{type:type,payload:payload}, title:title, summary:summary},decision);
  }
  function configureSpeech(recognition) {
    recognition.lang = 'zh-CN';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 3;
  }
  function speechTranscript(results) {
    var finalText = '', interimText = '', uncertain = false;
    for (var i = 0; results && i < results.length; i++) {
      var segment = results[i], best = segment[0];
      if (!best || !best.transcript) { uncertain = true; continue; }
      var words = best.transcript;
      if (!segment.isFinal) { interimText += words; continue; }
      if (!(best.confidence >= 0.75)) uncertain = true;
      for (var j = 1; j < segment.length; j++) {
        var candidate = segment[j], alternative = candidate.transcript;
        if (!alternative || alternative === words) continue;
        if (candidate.confidence > 0 && best.confidence - candidate.confidence > 0.08) continue;
        uncertain = true;
      }
      finalText += words;
    }
    return {finalText:finalText, interimText:interimText, uncertain:uncertain};
  }
  return {normalize:normalize, query:query, fillPointCategory:fillPointCategory, namedPointCategory:namedPointCategory,
    pointCategoryCreationDraft:pointCategoryCreationDraft, resolveAwardCategory:resolveAwardCategory, pointCategoryCaption:pointCategoryCaption,
    configureSpeech:configureSpeech, speechTranscript:speechTranscript};
}));
