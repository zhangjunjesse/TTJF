'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { games } = require('../saas/family-games.cjs');

const hasEngine = fs.existsSync(path.join(__dirname, '../saas/taoxi-grove.cjs'));
const hasPage = fs.existsSync(path.join(__dirname, '../games/taoxi-grove/index.html.gz'));
if (hasEngine !== hasPage) {
  throw new Error('Incomplete private game bundle: both saas/taoxi-grove.cjs and games/taoxi-grove/index.html.gz are required together.');
}

// Synthetic save data and a bounded purse exercise the host's storage and delivery
// contract. This fixture has no game logic or assets.
const syntheticEngine = {
  create() { return { seed: 'test-seed', day: 1, name: 'Fixture', coins: 0, earned: 0 }; },
  validate(state) {
    return state && typeof state.name === 'string' && Number.isSafeInteger(state.coins) && state.coins >= 0;
  },
  grantCoins(state, amount) {
    if (state.coins + amount > 1e12) throw new RangeError('Synthetic purse capacity exceeded');
    state.coins += amount;
    state.earned += amount;
  }
};

function useGameEngine(t) {
  const game = games.get('taoxi-grove');
  if (hasEngine) {
    t.diagnostic('Testing with the packaged private Taoxi Grove engine.');
    return game.engine();
  }
  t.diagnostic('Public checkout: testing the HTTP/SQLite host with the synthetic game engine.');
  const previous = game.engine;
  game.engine = () => syntheticEngine;
  t.after(() => { game.engine = previous; });
  return syntheticEngine;
}

module.exports = { useGameEngine, privateBundleSkip: hasEngine ? false : 'Public checkout has no private Taoxi Grove page or engine to verify.' };
