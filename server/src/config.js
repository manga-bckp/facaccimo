'use strict';

function list(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function loadConfig(env = process.env) {
  const prefix = (env.IMAGE_PREFIX || 'manga/').replace(/^\/+/, '');
  return {
    port: int(env.PORT, 8080),
    bucket: env.IMAGE_BUCKET || '',
    imagePrefix: prefix.endsWith('/') ? prefix : prefix + '/',
    // The current key plus, during rotation, the previous one.
    imageKeys: [env.IMAGE_ACCESS_KEY, env.IMAGE_ACCESS_KEY_PREVIOUS]
      .map((k) => (k || '').trim())
      .filter((k) => k.length >= 16),
    adminEmails: list(env.ADMIN_EMAILS).map((e) => e.toLowerCase()),
    adminUids: list(env.ADMIN_UIDS),
    appOrigins: list(env.APP_ORIGINS),
    gatewayOrigins: list(env.GATEWAY_ORIGINS || 'https://cubari.moe'),
    maxUploadBytes: int(env.MAX_UPLOAD_BYTES, 50 * 1024 * 1024),
    imageCacheSeconds: int(env.IMAGE_CACHE_SECONDS, 3600),
    authFailuresPerMinute: int(env.AUTH_FAILURES_PER_MINUTE, 30),
  };
}

module.exports = { loadConfig };
