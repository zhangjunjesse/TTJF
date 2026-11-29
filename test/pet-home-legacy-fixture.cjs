'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The former 3D pet home remains a real feature of the legacy HTTP app. Use its
// actual durable JSON authority; do not pretend its gallery exists in SaaS.
async function createLegacyPetFixture(Q, { childName, width, height, portraits, galleryShots }) {
  const { B, M, action, click, ui } = Q;
  const browser = await B.launch();
  let environment;
  try {
    environment = await B.createEnvironment(browser, { state: M.createEmptyFamily({ childName }, B.FIXTURE_TIME) });
    const page = await environment.newPage({ width, height });
    page.setDefaultTimeout(6000);
    if (portraits) await page.evaluateOnNewDocument(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (name, ...args) {
        return /webgl/i.test(name) ? null : getContext.call(this, name, ...args);
      };
    });
    if (galleryShots) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    const stateFile = path.join(environment.directory, 'state.json');
    const read = () => {
      const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      return { revision: saved.revision, state: saved.state };
    };
    async function home() {
      for (let n = 0; n < 10 && (await ui(page)).form; n++) {
        if ((await ui(page)).auth) await click(page, action('parent-cancel'));
        else if (await Q.visible(page, action('farm-home'))) await click(page, action('farm-home'));
        else await B.closeSheet(page);
      }
      if ((await ui(page)).view !== 'points') await B.navigate(page, 'points');
    }
    await environment.load(page);
    assert.equal(await page.evaluate(() => window.__TTJF_SAAS__ === true), false);
    assert.equal(read().state.childName, childName);
    return {
      page, read, home, errors: environment.errors,
      get calls() { return environment.requests.map(request => ({ method: 'POST', ...request })); },
      async reload() { await page.reload({ waitUntil: 'load' }); await B.connected(page); },
      async action(value) {
        const before = await environment.api('/api/state');
        assert.equal(before.status, 200);
        return environment.api('/api/action', { revision: before.body.revision, action: value });
      },
      async close() { try { await environment.close(); } finally { await browser.close(); } }
    };
  } catch (error) {
    try { if (environment) await environment.close(); } finally { await browser.close(); }
    throw error;
  }
}
module.exports = { createLegacyPetFixture };
