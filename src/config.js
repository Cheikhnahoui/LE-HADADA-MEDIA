'use strict';
const path = require('path');
require('dotenv').config({ quiet: true });

const root = path.resolve(__dirname, '..');
const env = process.env;
const isProd = env.NODE_ENV === 'production';

const config = {
  root,
  isProd,
  port: parseInt(env.PORT || '3000', 10),
  siteUrl: (env.SITE_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/+$/, ''),
  // PostgreSQL connection string (Neon: Dashboard > Connect > pooled connection)
  databaseUrl: env.DATABASE_URL || '',
  dbPoolMax: parseInt(env.DB_POOL_MAX || '5', 10) || 5,
  isVercel: !!env.VERCEL,
  // Cloudflare R2 (uploaded images / videos). Empty = local folder UPLOAD_DIR (development only).
  r2: {
    endpoint: (env.R2_ENDPOINT || (env.R2_ACCOUNT_ID ? `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : '')).replace(/\/+$/, ''),
    accessKeyId: env.R2_ACCESS_KEY_ID || '',
    secretAccessKey: env.R2_SECRET_ACCESS_KEY || '',
    bucket: env.R2_BUCKET || '',
    publicUrl: (env.R2_PUBLIC_URL || '').replace(/\/+$/, ''),
  },
  uploadDir: env.UPLOAD_DIR ? path.resolve(root, env.UPLOAD_DIR) : (env.VERCEL ? '/tmp/uploads' : path.resolve(root, './data/uploads')),
  cronSecret: env.CRON_SECRET || '',
  appSecret: env.APP_SECRET || '',
  trustProxy: parseInt(env.TRUST_PROXY || (env.VERCEL ? '1' : '0'), 10) || 0,
  // Vercel functions accept request bodies up to 4.5 MB
  maxImageBytes: (parseFloat(env.MAX_IMAGE_MB) || (env.VERCEL ? 4 : 8)) * 1024 * 1024,
  maxVideoBytes: (parseFloat(env.MAX_VIDEO_MB) || (env.VERCEL ? 4 : 60)) * 1024 * 1024,
  sessionHours: 12,
  langs: ['ar', 'fr'],
  defaultLang: 'ar',
};

if (isProd && (config.appSecret.length < 32 || config.appSecret.startsWith('change-me'))) {
  throw new Error('FATAL: APP_SECRET must be set to a random string of at least 32 characters in production.');
}
if (!config.appSecret) config.appSecret = 'dev-only-secret-' + require('crypto').randomBytes(16).toString('hex');

module.exports = config;
