'use strict';
// A release is one reviewed commit from the separate game repository.
// Production never needs Git, developer credentials or a second Node service.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { gzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const cwd = fs.realpathSync(process.argv[2] || path.resolve(root, '../games/taoxi-grove'));
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const clean = () => assert.equal(git('status', '--porcelain'), '', '请先在桃溪仓库确认并提交本次游戏版本');
const sha = data => createHash('sha256').update(data).digest('hex');
clean();
const commit = git('rev-parse', 'HEAD');
const info = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
assert.equal(info.name, 'taoxi-grove');
if (process.env.npm_execpath) {
  execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'build:family'], { cwd, stdio: 'inherit' });
} else execFileSync('npm', ['run', 'build:family'], { cwd, stdio: 'inherit' });
clean();
assert.equal(git('rev-parse', 'HEAD'), commit, '游戏源码版本已变更');
const source = path.join(cwd, 'dist');
const html = fs.readFileSync(path.join(source, 'family.html'));
assert.ok(html.includes('ttjf-grove-v1') && html.includes("connect-src 'none'"), '缺少家庭版通信或网络限制');
const server = fs.readFileSync(path.join(source, 'family-server.cjs'));
const engine = require(path.join(source, 'family-server.cjs'));
const state = engine.create(), before = state.coins;
engine.grantCoins(state, 3);
assert.ok(engine.validate(state) && state.coins === before + 3);
const page = gzipSync(html, { level: 9 });
const dir = path.join(root, 'games', info.name);
const manifest = { commit, version: info.version,
  pageSha256: sha(page), engineSha256: sha(server) };
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'index.html.gz'), page);
fs.writeFileSync(path.join(root, 'saas', 'taoxi-grove.cjs'), server);
fs.writeFileSync(path.join(dir, 'version.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('已打包桃溪物语', commit);
