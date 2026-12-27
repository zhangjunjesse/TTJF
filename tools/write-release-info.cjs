#!/usr/bin/env node
'use strict';
// Run while assembling a release directory (not at service runtime):
//   node tools/write-release-info.cjs --output <release-dir>/release-info.json --commit <release-sha>
// The output is checked into the release package's files.sha256, so one release
// always reports the same version identifier and build time.
const fs = require('node:fs');
const path = require('node:path');
const { RELEASE_FILE, normalizeReleaseInfo } = require('../saas/release-info.cjs');

function parseArgs(argv) {
  const options = { output: RELEASE_FILE, packagePath: path.join(__dirname, '..', 'package.json') };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--help' || flag === '-h') { options.help = true; continue; }
    if (!['--output', '--commit', '--version', '--updated-at', '--package'].includes(flag)) throw new Error('未知参数: ' + flag);
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) throw new Error(flag + ' 缺少值');
    const key = { '--output': 'output', '--commit': 'commit', '--version': 'version', '--updated-at': 'updatedAt', '--package': 'packagePath' }[flag];
    options[key] = value;
  }
  return options;
}

function generateReleaseInfo(options = {}) {
  const updatedAt = options.updatedAt || new Date().toISOString();
  let version = options.version;
  if (!version) {
    if (typeof options.commit !== 'string' || !/^[0-9a-fA-F]{7,40}$/.test(options.commit)) {
      throw new Error('需要 --commit <7-40位十六进制提交号> 或 --version <版本标识>');
    }
    const pkg = JSON.parse(fs.readFileSync(options.packagePath || path.join(__dirname, '..', 'package.json'), 'utf8'));
    if (!pkg || typeof pkg.version !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(pkg.version)) throw new Error('package.json 缺少有效 version');
    version = pkg.version + '+' + options.commit.toLowerCase().slice(0, 12);
  }
  const normalized = normalizeReleaseInfo({ version, updatedAt });
  if (!normalized) throw new Error('版本或更新时间格式无效：版本应为 1–120 位字母、数字或 . _ + -；时间应为带时区的 ISO 8601');
  return normalized;
}

function usage() {
  return [
    '用法: node tools/write-release-info.cjs [选项]',
    '  --output <file>      输出文件，默认 ' + RELEASE_FILE,
    '  --commit <sha>       发布提交号（7–40 位十六进制），默认版本为 <package.version>+<前12位>',
    '  --version <value>    直接指定版本标识（仍须匹配允许的字符）',
    '  --updated-at <iso>   指定发布时间（默认当前 UTC 时间，带时区 ISO 8601）',
    '  --package <file>     读取版本号的 package.json，默认仓库 package.json',
    '  --help               显示本说明'
  ].join('\n');
}

function main(argv) {
  let options;
  try { options = parseArgs(argv); } catch (error) { console.error(error.message); process.exitCode = 2; return; }
  if (options.help) { console.log(usage()); return; }
  let info;
  try { info = generateReleaseInfo(options); } catch (error) { console.error(error.message); process.exitCode = 2; return; }
  const output = path.resolve(options.output);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(info, null, 2) + '\n');
  console.log('Wrote ' + options.output + ' version=' + info.version + ' updatedAt=' + info.updatedAt);
}

module.exports = { parseArgs, generateReleaseInfo, usage };
if (require.main === module) main(process.argv.slice(2));
