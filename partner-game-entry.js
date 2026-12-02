(function (root) {
  'use strict';
  function validId(id) {
    return typeof id === 'string' && id.length <= 80 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id);
  }
  function validGame(game) {
    return !!game && validId(game.id) && typeof game.title === 'string' && game.title.trim() !== '' &&
      game.entry === '/games/' + game.id + '/index.html';
  }
  var contract = { validId: validId, validGame: validGame, channel: 'ttjf-partner-game-v1', timeoutMs: 20000 };
  if (typeof module === 'object' && module.exports) module.exports = contract;
  else root.FamilyPartnerGameEntry = contract;
}(typeof window === 'object' ? window : null));
