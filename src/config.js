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
  // Supabase Postgres connection string (Project Settings > Database > Connection string)
  databaseUrl: env.DATABASE_URL || '',
  dbPoolMax: parseInt(env.DB_POOL_MAX || '5', 10) || 5,
  isVercel: !!env.VERCEL,
  // Supabase project (Project Settings > API): used for Auth (staff accounts) and Storage (uploaded media)
  supabaseUrl: (env.SUPABASE_URL || '').replace(/\/+$/, ''),
  supabaseServiceKey: env.SUPABASE_SERVICE_ROLE_KEY || '',
  storageBucket: env.SUPABASE_STORAGE_BUCKET || 'media',
  cronSecret: env.CRON_SECRET || '',
  appSecret: env.APP_SECRET || '',
  trustProxy: parseInt(env.TRUST_PROXY || (env.VERCEL ? '1' : '0'), 10) || 0,
  // Vercel functions accept request bodies up to 4.5 MB
  maxImageBytes: (parseFloat(env.MAX_IMAGE_MB) || (env.VERCEL ? 4 : 8)) * 1024 * 1024,
  maxVideoBytes: (parseFloat(env.MAX_VIDEO_MB) || (env.VERCEL ? 4 : 50)) * 1024 * 1024,   // Supabase free plan: 50 MB per file
  sessionHours: 12,
  langs: ['ar', 'fr'],
  defaultLang: 'ar',
};

if (isProd && (config.appSecret.length < 32 || config.appSecret.startsWith('change-me'))) {
  throw new Error('FATAL: APP_SECRET must be set to a random string of at least 32 characters in production.');
}
if (!config.appSecret) config.appSecret = 'dev-only-secret-' + require('crypto').randomBytes(16).toString('hex');

module.exports = config;
