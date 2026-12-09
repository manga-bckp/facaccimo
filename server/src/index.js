'use strict';

const http = require('http');
const { Storage } = require('@google-cloud/storage');
const { initializeApp, applicationDefault } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { loadConfig } = require('./config');
const { createApp } = require('./app');

const config = loadConfig();
if (!config.bucket) {
  console.error('IMAGE_BUCKET is required');
  process.exit(1);
}
if (!config.adminEmails.length && !config.adminUids.length) {
  console.error('ADMIN_EMAILS or ADMIN_UIDS is required');
  process.exit(1);
}
if (!config.imageKeys.length) {
  console.warn('IMAGE_ACCESS_KEY is not set; the image gateway will answer 503');
}

initializeApp({ credential: applicationDefault(), projectId: process.env.FIREBASE_PROJECT_ID });
const auth = getAuth();

const handler = createApp({
  config,
  bucket: new Storage().bucket(config.bucket),
  verifyIdToken: (token) => auth.verifyIdToken(token),
});

const server = http.createServer(handler);
server.requestTimeout = 120000;
server.listen(config.port, () => console.log(`listening on ${config.port}`));

process.on('SIGTERM', () => server.close(() => process.exit(0)));
