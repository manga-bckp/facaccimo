'use strict';

const http = require('http');
const { Storage } = require('@google-cloud/storage');
const { SecretManagerServiceClient } = require('@google-cloud/secret-manager');
const { initializeApp, applicationDefault } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { loadConfig } = require('./config');
const { createApp } = require('./app');
const { SecretStore } = require('./secrets');
const { createGitHub } = require('./github');
const { createDiscord } = require('./discord');
const { createSettings } = require('./settings');
const { firestoreAliasStore, aliasResolver } = require('./aliases');

const config = loadConfig();
const missing = [];
if (!config.bucket) missing.push('IMAGE_BUCKET');
if (!config.projectId) missing.push('GOOGLE_CLOUD_PROJECT');
if (!config.adminEmails.length && !config.adminUids.length) missing.push('ADMIN_UIDS');
if (!config.appOrigins.length) missing.push('APP_ORIGINS');
if (missing.length) {
  console.error('Missing required configuration: ' + missing.join(', '));
  process.exit(1);
}
if (!config.imageKeys.length) console.warn('IMAGE_ACCESS_KEY is not set; the image gateway will answer 503');

initializeApp({ credential: applicationDefault(), projectId: config.projectId });
const auth = getAuth();
const secrets = new SecretManagerServiceClient();

const services = {
  github: createGitHub({ store: new SecretStore(secrets, config.projectId, config.githubSecret) }),
  discord: createDiscord({ store: new SecretStore(secrets, config.projectId, config.discordSecret) }),
};
let aliases = null;
if (config.firestore) {
  const { getFirestore } = require('firebase-admin/firestore');
  const db = getFirestore();
  services.settings = createSettings({ db });
  aliases = aliasResolver(firestoreAliasStore(db));
}

const handler = createApp({
  config,
  bucket: new Storage().bucket(config.bucket),
  verifyIdToken: (token) => auth.verifyIdToken(token),
  services,
  aliases,
});

const server = http.createServer(handler);
server.requestTimeout = 300000;
server.headersTimeout = 30000;
server.listen(config.port, () => console.log(`listening on ${config.port}`));

process.on('SIGTERM', () => server.close(() => process.exit(0)));
