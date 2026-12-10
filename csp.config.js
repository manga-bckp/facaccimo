// Content-Security-Policy for public/index.html, built from the same env values
// the app is built with. Cloud origins are only allowed when cloud mode is configured.

const LOCAL_PROXY = 'http://localhost:3000';
const IMAGE_SOURCES = ['https://raw.githubusercontent.com', 'https://*.mangadex.org', 'https://i.imgur.com', 'https://i.redd.it', 'https://preview.redd.it', 'https://lh3.googleusercontent.com', 'https://cubari.moe', 'https://images.mangabaka.dev', 'https://cdn.mangabaka.dev'];
const LOCAL_CONNECT = ['https://api.github.com', 'https://raw.githubusercontent.com', 'https://*.mangadex.org', 'https://discord.com'];
// Signed read URLs and resumable upload sessions (path-style URLs).
const STORAGE = 'https://storage.googleapis.com';

function httpsOrigin(value, name) {
  let url;
  try {
    url = new URL(value.includes('://') ? value : `https://${value}`);
  } catch (e) {
    throw new Error(`${name} is not a valid URL`);
  }
  if (url.protocol !== 'https:' || url.username || url.password || !/^[a-z0-9.-]+$/i.test(url.hostname)) {
    throw new Error(`${name} must be an https origin`);
  }
  return url.origin;
}

function buildCsp(env = process.env) {
  const cloud = !!(env.VUE_APP_FIREBASE_API_KEY && env.VUE_APP_FIREBASE_PROJECT_ID && env.VUE_APP_BACKEND_URL);
  const script = ["'self'", "'unsafe-eval'"];
  const img = ["'self'", 'data:', 'blob:', LOCAL_PROXY, ...IMAGE_SOURCES];
  const connect = ["'self'", LOCAL_PROXY, ...LOCAL_CONNECT];
  const frame = [];
  if (cloud) {
    const backend = httpsOrigin(env.VUE_APP_BACKEND_URL, 'VUE_APP_BACKEND_URL');
    const authDomain = httpsOrigin(env.VUE_APP_FIREBASE_AUTH_DOMAIN || `${env.VUE_APP_FIREBASE_PROJECT_ID}.firebaseapp.com`, 'VUE_APP_FIREBASE_AUTH_DOMAIN');
    // signInWithPopup loads gapi, which hosts the auth iframe on the auth domain.
    script.push('https://apis.google.com');
    frame.push(authDomain);
    connect.push(backend, STORAGE, 'https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com');
    img.push(backend, STORAGE);
  }
  return [
    "default-src 'self'",
    `script-src ${script.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${img.join(' ')}`,
    `connect-src ${connect.join(' ')}`,
    `frame-src ${frame.length ? frame.join(' ') : "'none'"}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ') + ';';
}

module.exports = { buildCsp };
