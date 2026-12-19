(function (root) {
  'use strict';
  const saas = root.FamilySaas, ui = root.FamilyGamesUI, player = root.GrovePlayer;
  if (!root.__TTJF_GROVE__ || !saas || !ui || !player) return;
  const gameId = 'taoxi-grove';
  let data = null, host, generation = 0, latest = 0, loading = false, refreshDue = 0, unavailable = false;
  const uncertain = new Map();
  const active = () => player.active() || ui.active();
  function reset(resuming) {
    generation++;
    latest++;
    loading = false;
    unavailable = false;
    refreshDue = 0;
    data = null;
    if (!resuming) uncertain.clear();
    ui.close();
    player.dispose();
  }
  function call(command) {
    const scope = saas.capture(), version = generation;
    const valid = () => version === generation && saas.current(scope) && saas.ready();
    const payload = { ...command, gameId };
    const read = command.op === 'status';
    const write = !command.playId && !read;
    const key = write && JSON.stringify([scope.userId, scope.familyId, payload]);
    if (write) {
      if (!root.crypto?.randomUUID) throw new Error('请在安全连接下打开游戏');
      payload.id = uncertain.get(key) || root.crypto.randomUUID();
      // A tab may be suspended before the response, even after a debit.
      uncertain.set(key, payload.id);
    }
    return new Promise((resolve, reject) => {
      function send(retry) {
        if (!valid()) return reject(new Error('家庭已切换'));
        const url = '/api/family-game' + (read ? '?gameId=' + gameId : '');
        saas.request(read ? 'GET' : 'POST', url, read ? null : payload, (code, result) => {
          if (!valid()) return reject(new Error('家庭已切换'));
          const unknown = code === 0 || code >= 500;
          if (write && !unknown && code !== 429 && uncertain.get(key) === payload.id) uncertain.delete(key);
          if (unknown && !retry) return send(true);
          if (code === 200) return resolve(result);
          const error = new Error(result.error || (write ? '结果待确认，请重试同一笔操作' : '未连接到游戏，请重试'));
          error.status = code;
          error.code = result.code;
          reject(error);
        }, { business: true });
      }
      send(false);
    });
  }
  async function update(command) {
    const seq = ++latest;
    const result = await call(command);
    if (seq !== latest) return result;
    const changed = JSON.stringify(result) !== JSON.stringify(data);
    data = result;
    unavailable = false;
    refreshDue = performance.now() + 10000;
    if (changed) host.changed(result.ledgerRevision);
    return result;
  }
  function refresh(force) {
    if (!saas.ready() || loading || active() || (!force && performance.now() < refreshDue)) return;
    const version = generation;
    loading = true;
    update({ op: 'status' }).catch(() => {
      if (version === generation && !data) {
        unavailable = true;
        host.changed();
      }
    }).finally(() => { if (version === generation) loading = false; });
  }
  function open(action) {
    if (!saas.ready() || active()) return;
    if (!['grove-play', 'grove-shop', 'grove-manage', 'grove-review'].includes(action)) return;
    const child = saas.deviceRole() === 'child';
    if (child !== (action === 'grove-play' || action === 'grove-shop')) return;
    const version = generation;
    if (action === 'grove-play') {
      player.open({
        send: call,
        leave: command => saas.leaveGame({ ...command, gameId }),
        onClose(message) {
          if (version !== generation || !saas.ready()) return;
          refresh(true);
          if (message) host.notify(message);
        }
      });
      return;
    }
    const source = document.querySelector('[data-action="' + action + '"]');
    update({ op: 'status' }).then(result => {
      if (version === generation && saas.ready() && !active() && (source && (source.isConnected || document.querySelector('[data-action="' + action + '"]')))) {
        ui.open(child ? 'shop' : 'parent', result, update, action === 'grove-review' ? 'family' : 'rules');
      }
    }).catch(error => { if (version === generation) host.notify(error.message); });
  }
  root.FamilyGameClient = {
    setup(adapter) { host = adapter; },
    reset, refresh, active, open, suspend: () => player.suspend(),
    pending: () => data && saas.deviceRole() === 'parent' ? data.pending : [],
    card: shop => unavailable ? '<button type="button" data-action="grove-retry" class="btn outline">重新加载桃溪物语</button>' : ui.card(data, shop)
  };
})(window);
