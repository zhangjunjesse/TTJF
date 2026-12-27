'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const H = require('../saas/testing.cjs');
const ROOT = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
// The runtime uses an explicit, single-line COPY list for top-level assets.
// This deliberately checks that format instead of interpreting arbitrary Dockerfiles.
const htmlAssets = [...new Set([...read('index.html').matchAll(/(?:src|href)="([^"/#?:]+)"/g)].map(match => match[1])), 'voice-pcm-worklet.js', 'push-sw.js'];
const rootCopies = read('Dockerfile.saas').split(/\r?\n/).filter(line => /^COPY\s/.test(line)).flatMap(line => {
  const parts = line.trim().split(/\s+/).slice(1).filter(part => !part.startsWith('--'));
  return parts.pop() === './' ? parts : [];
});

test('Docker runtime COPY serves every top-level HTML asset through the SaaS HTTP handler', async t => {
  const tmpRoot = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(tmpRoot, 'ttjf-package-test-'));
  t.after(() => {
    assert.equal(path.dirname(directory), tmpRoot);
    assert.match(path.basename(directory), /^ttjf-package-test-[A-Za-z0-9]+$/);
    assert.equal(fs.realpathSync(directory), directory);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  for (const file of rootCopies) {
    assert.equal(path.basename(file), file, 'top-level runtime file');
    fs.copyFileSync(path.join(ROOT, file), path.join(directory, file));
  }
  const fixture = await H.fixture(t, { rootDir: directory });
  const home = await H.request(fixture.server, 'GET', '/');
  assert.equal(home.status, 200);
  const missing = [];
  for (const file of htmlAssets) {
    const response = await H.request(fixture.server, 'GET', '/' + file);
    if (response.status !== 200) missing.push({ file, status: response.status });
    else if (file === 'runtime.js') assert.match(response.body, /window\.__TTJF_SAAS__=true;/, 'SaaS serves its own runtime mode');
    else {
      const expected = read(file);
      if (file.endsWith('.css')) {
        assert.ok(response.body.trim() && !response.body.includes('\0'), `${file} must contain nonempty stylesheet text without NUL bytes`);
      }
      assert.deepEqual(response.body, file.endsWith('.webmanifest') ? JSON.parse(expected) : expected, file);
    }
  }
  assert.deepEqual(missing, [], 'HTML dependencies must be present in the container static root');
});

test('the deny-by-default Docker context explicitly includes every top-level HTML asset', () => {
  const rules = read('.dockerignore').split(/\r?\n/).map(line => line.trim());
  assert.ok(rules.includes('**'), 'retain the private-data deny-by-default context');
  const missing = htmlAssets.filter(file => !rules.includes('!' + file));
  assert.deepEqual(missing, [], 'required assets must reach Docker COPY');
});

test('the runtime package includes the server-only assistant tools and editable prompts', async t => {
  const docker = read('Dockerfile.saas'), rules = read('.dockerignore').split(/\r?\n/);
  for (const name of ['assistant-service.cjs', 'assistant-chat.cjs', 'assistant-agent.cjs', 'assistant-agent-calendar.cjs', 'assistant-agent-points.cjs', 'assistant-agent-gifts.cjs', 'assistant-tools.cjs', 'assistant-calendar.cjs']) {
    assert.ok(rootCopies.includes(name) && rules.includes('!' + name), name);
  }
  assert.match(docker, /COPY --chown=node:node config\/assistant .\/config\/assistant/);
  for (const rule of ['!config/', '!config/assistant/', '!config/assistant/*.md', '!config/assistant/tools.json']) assert.ok(rules.includes(rule), rule);
  const fixture = await H.fixture(t);
  for (const file of fs.readdirSync(path.join(ROOT, 'config', 'assistant'))) {
    const response = await H.request(fixture.server, 'GET', '/config/assistant/' + file);
    assert.equal(response.status, 404, file);
  }
});

function dockerignorePatternToRegex(pattern) {
  let source = pattern.replace(/^\/+|\/+$/g, '');
  let regex = '^';
  for (let i = 0; i < source.length; ) {
    if (source.startsWith('**/', i)) {
      regex += '(?:.+/)?';
      i += 3;
    } else if (source.startsWith('/**', i)) {
      regex += '(?:/.*)?';
      i += 3;
    } else if (source.startsWith('**', i)) {
      regex += '.*';
      i += 2;
    } else if (source[i] === '*') {
      regex += '[^/]*';
      i += 1;
    } else if (source[i] === '?') {
      regex += '[^/]';
      i += 1;
    } else {
      regex += source[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }
  return new RegExp(regex + '$');
}

function parseDockerignoreRules(content) {
  return content.split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'))
    .map(line => {
      const negate = line.startsWith('!');
      const pattern = negate ? line.slice(1) : line;
      return { negate, regex: dockerignorePatternToRegex(pattern) };
    });
}

function isPathIgnoredByDockerignore(targetPath, rules) {
  const normalized = targetPath.replace(/^\/+|\/+$/g, '');
  const segments = normalized.split('/');
  for (let depth = 1; depth <= segments.length; depth++) {
    const prefix = segments.slice(0, depth).join('/');
    let ignored = false;
    for (const rule of rules) {
      if (rule.regex.test(prefix)) ignored = !rule.negate;
    }
    if (ignored) return true;
  }
  return false;
}

function collectSqlFiles(relativeDir) {
  const entries = fs.readdirSync(path.join(ROOT, relativeDir), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = relativeDir + '/' + entry.name;
    if (entry.isDirectory()) files.push(...collectSqlFiles(relative));
    else if (entry.isFile() && entry.name.endsWith('.sql')) files.push(relative);
  }
  return files.sort();
}

test('Docker context includes all SQL migrations including legacy-garden and rejects private paths', () => {
  const rules = parseDockerignoreRules(read('.dockerignore'));
  const copySources = read('Dockerfile.saas').split(/\r?\n/)
    .filter(line => /^COPY\s/.test(line))
    .flatMap(line => {
      const parts = line.trim().split(/\s+/).slice(1).filter(part => !part.startsWith('--'));
      parts.pop();
      return parts.map(part => part.replace(/^\.\//, '').replace(/\/+$/, ''));
    });

  const sqlFiles = collectSqlFiles('saas/migrations');
  assert.ok(sqlFiles.length > 0, 'expected SQL migration files');
  assert.ok(sqlFiles.some(file => file.startsWith('saas/migrations/legacy-garden/')), 'expected legacy-garden SQL migration files');

  for (const file of sqlFiles) {
    assert.equal(isPathIgnoredByDockerignore(file, rules), false, `${file} must not be excluded by .dockerignore`);
    const coveredByCopy = copySources.some(src => file === src || file.startsWith(src + '/'));
    assert.equal(coveredByCopy, true, `${file} must be covered by a Dockerfile.saas COPY path`);
  }

  for (const denied of [
    'data/',
    'data/ttjf.sqlite',
    'assets/data/',
    'assets/data/leak.json',
    '.env',
    '.env.saas.local',
    'config/.env.prod',
    'local.db',
    'saas/leak.db',
    'assets/leak.db',
    'ttjf.sqlite',
    'ttjf.sqlite-wal',
    'assets/leak.sqlite3',
    'test/',
    'test/saas-package.test.cjs',
    'saas/testing.cjs'
  ]) {
    assert.equal(isPathIgnoredByDockerignore(denied, rules), true, `${denied} must be excluded by .dockerignore`);
  }
});

test('the family game package ships the pinned frame and its server engine only', () => {
  const rules = parseDockerignoreRules(read('.dockerignore'));
  const docker = read('Dockerfile.saas');
  assert.match(docker, /COPY --chown=node:node games\/taoxi-grove \.\/games\/taoxi-grove/);
  assert.match(docker, /COPY --chown=node:node saas \.\/saas/);
  const payload = ['games/taoxi-grove/index.html.gz', 'saas/taoxi-grove.cjs'];
  const bundled = payload.some(file => fs.existsSync(path.join(ROOT, file)));
  for (const file of [...payload, 'games/taoxi-grove/version.json', 'saas/game-time.cjs', 'saas/family-games.cjs']) {
    assert.equal(isPathIgnoredByDockerignore(file, rules), false, file);
    if (bundled || !payload.includes(file)) assert.ok(fs.statSync(path.join(ROOT, file)).isFile(), file);
  }
  assert.equal(!!require('../saas/family-games.cjs').games.get('taoxi-grove').engine, bundled);
  for (const file of ['games/taoxi-grove/trial.html', 'games/taoxi-grove/save.json', 'games/other/index.html.gz']) {
    assert.equal(isPathIgnoredByDockerignore(file, rules), true, file);
  }
});

test('release metadata module ships in the Docker context while generated release-info.json stays out', () => {
  const rules = parseDockerignoreRules(read('.dockerignore'));
  const docker = read('Dockerfile.saas');
  assert.match(docker, /COPY --chown=node:node saas \.\/saas/);
  assert.equal(isPathIgnoredByDockerignore('saas/release-info.cjs', rules), false);
  assert.equal(isPathIgnoredByDockerignore('release-info.json', rules), true, 'a generated release file must not be baked into the image');
  for (const variable of ['TTJF_RELEASE_VERSION', 'TTJF_RELEASE_UPDATED_AT']) assert.match(read('compose.production.yml'), new RegExp(variable));
  assert.match(read('.gitignore'), /^\/release-info\.json$/m);
});
