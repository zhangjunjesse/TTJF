'use strict';
// Release metadata for the parent settings page. The release process writes
// release-info.json into each release directory (or injects both environment
// variables); the server reads it once at startup so every request for one
// deployment reports the same immutable version and build time.
const fs = require('node:fs');
const path = require('node:path');

const RELEASE_FILE = 'release-info.json';
const VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,119}$/;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const VERSION_ENV = 'TTJF_RELEASE_VERSION';
const UPDATED_AT_ENV = 'TTJF_RELEASE_UPDATED_AT';

function normalizeReleaseInfo(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const version = typeof input.version === 'string' ? input.version.trim() : '';
  const updatedAt = typeof input.updatedAt === 'string' ? input.updatedAt.trim() : '';
  if (!VERSION_PATTERN.test(version) || !TIMESTAMP_PATTERN.test(updatedAt)) return null;
  const parsed = new Date(updatedAt);
  if (!Number.isFinite(parsed.getTime())) return null;
  return { version, updatedAt: parsed.toISOString() };
}

function readReleaseInfoFile(file) {
  try {
    return normalizeReleaseInfo(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (_) {
    return null;
  }
}

function resolveReleaseInfo({ explicit, env = process.env, rootDir, releaseInfoPath } = {}) {
  if (explicit !== undefined) return normalizeReleaseInfo(explicit);
  if (releaseInfoPath) return readReleaseInfoFile(releaseInfoPath);
  const environment = env || {};
  const hasVersion = typeof environment[VERSION_ENV] === 'string' && environment[VERSION_ENV].trim() !== '';
  const hasUpdatedAt = typeof environment[UPDATED_AT_ENV] === 'string' && environment[UPDATED_AT_ENV].trim() !== '';
  if (hasVersion || hasUpdatedAt) {
    return normalizeReleaseInfo({ version: environment[VERSION_ENV], updatedAt: environment[UPDATED_AT_ENV] });
  }
  return rootDir ? readReleaseInfoFile(path.join(rootDir, RELEASE_FILE)) : null;
}

module.exports = { RELEASE_FILE, VERSION_ENV, UPDATED_AT_ENV, VERSION_PATTERN, TIMESTAMP_PATTERN, normalizeReleaseInfo, readReleaseInfoFile, resolveReleaseInfo };
