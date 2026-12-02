'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { GAMES, selectedPartnerGame, publicGameAsset, partnerGameOperatorEmails } = require('../saas/partner-games.cjs');

test('the bundled catalog is empty and retired initial selections resolve to no game', () => {
  assert.deepEqual(GAMES, []);
  assert.ok(Object.isFrozen(GAMES));
  for (const value of [undefined, '', 'pear-yard', 'creek']) assert.equal(selectedPartnerGame(value), null);
  for (const value of ['two--dashes', 'bad-', '../game', 'https://example.test/game.html', '/games/example/index.html', null, false, 1]) {
    assert.throws(() => selectedPartnerGame(value), /PARTNER_GAME_ID/);
  }
});

test('operator account configuration is explicit, normalized and empty by default', () => {
  for (const value of [undefined, '', []]) assert.deepEqual(partnerGameOperatorEmails(value), []);
  assert.deepEqual(partnerGameOperatorEmails(' Ops@Example.test ,other@example.test,ops@example.test'), ['ops@example.test', 'other@example.test']);
  assert.deepEqual(partnerGameOperatorEmails(['Ops@Example.test']), ['ops@example.test']);
  for (const value of ['*', 'ops@example.test,', 'invalid', 3, null, [false]]) {
    assert.throws(() => partnerGameOperatorEmails(value), /PARTNER_GAME_OPERATOR_EMAILS/);
  }
});

test('only the exact entry of a selected catalog game can resolve to a public file', () => {
  const game = { id: 'sample', title: '测试游戏', entry: '/games/sample/index.html' };
  assert.equal(selectedPartnerGame('sample', [game]), game);
  assert.equal(publicGameAsset(game.entry, game), 'games/sample/index.html');
  assert.equal(publicGameAsset(game.entry, null), null);
  for (const entry of ['/index.html', '/games/other/index.html', '/data/index.html']) {
    assert.equal(publicGameAsset(entry, { ...game, entry }), null);
  }
  for (const route of ['/games/sample/', '/games/sample/index.HTML', '/games/sample/source.js', '/games/other/index.html']) {
    assert.equal(publicGameAsset(route, game), null, route);
  }
});
