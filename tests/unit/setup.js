// Build-time settings (deploy.yml sets them for production builds) must not decide
// the mode under test: every spec starts as a plain local checkout and opts into
// cloud mode explicitly through mocks or its own env values.
for (const key of Object.keys(process.env)) {
  if (key.startsWith('VUE_APP_')) delete process.env[key];
}
const { Buffer } = require('buffer');
if (typeof global.Buffer === 'undefined') { global.Buffer = Buffer; }
if (typeof global.TextEncoder === 'undefined') { global.TextEncoder = require('util').TextEncoder; }
if (typeof global.TextDecoder === 'undefined') { global.TextDecoder = require('util').TextDecoder; }
