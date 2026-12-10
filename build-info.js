// Identifies the build: package version, commit and build time. Shown in the
// app and written to version.json so an open page can tell a newer one is live.
const { execSync } = require('child_process');

function buildInfo(env = process.env) {
  let commit = (env.GITHUB_SHA || '').slice(0, 7);
  if (!commit) {
    try {
      commit = execSync('git rev-parse --short=7 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch (e) {
      commit = 'unknown';
    }
  }
  return { version: require('./package.json').version, commit, builtAt: new Date().toISOString() };
}

module.exports = { buildInfo };
