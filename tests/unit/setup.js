const { Buffer } = require('buffer');
if (typeof global.Buffer === 'undefined') { global.Buffer = Buffer; }
if (typeof global.TextEncoder === 'undefined') { global.TextEncoder = require('util').TextEncoder; }
if (typeof global.TextDecoder === 'undefined') { global.TextDecoder = require('util').TextDecoder; }
