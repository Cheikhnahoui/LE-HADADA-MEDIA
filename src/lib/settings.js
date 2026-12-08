'use strict';
const db = require('../db');

const DEFAULTS = {
  site_name_ar: 'منصة الحدادة',
  description_ar: 'منصة الحدادة الإعلامية - LE HADADA MEDIA',
  logo: '/img/logo.png',
  favicon: '/img/logo.png',
  color_primary: '#269d18',
  color_primary_dark: '#1b7010',
  contact_email: '',
  phone: '',
  social_facebook: '', social_x: '', social_youtube: '', social_instagram: '', social_whatsapp: '', social_tiktok: '',
  default_lang: 'ar',
  available_langs: 'ar',
  home_sections: 'hero,latest,popular,trending,categories,interviews,investigations,opinions,videos',
  seo_keywords_ar: '',
  seo_default_image: '/img/logo.png',
  default_cover: '/img/default-cover.jpg',   // visual used by every article that has no image and no video
  ads_enabled: '1',
  comments_enabled: '1',
  comments_mode: 'moderated',   // moderated | open
  comments_max_links: '1',
  comments_banned_words: '',
  breaking_enabled: '1',
  breaking_count: '10',
};
const EDITABLE = Object.keys(DEFAULTS);

// Synchronous reads come from an in-memory snapshot that is refreshed from the database
// at the start of every request (cheap, and works across serverless instances).
let cache = { ...DEFAULTS };
let loadedAt = 0;
async function refresh(force = false) {
  if (!force && Date.now() - loadedAt < 3000) return cache;
  const rows = await db.prepare('SELECT key, value FROM settings').all();
  const next = { ...DEFAULTS };
  for (const r of rows) if (r.key in DEFAULTS) next[r.key] = r.value;
  cache = next; loadedAt = Date.now();
  return cache;
}
const all = () => cache;
const get = (k) => cache[k];
const bool = (k) => cache[k] === '1';
async function set(obj) {
  await db.transaction(async () => {
    for (const [k, v] of Object.entries(obj)) {
      if (!EDITABLE.includes(k)) continue;
      await db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(k, String(v ?? ''));
    }
  })();
  await refresh(true);
}
const langs = () => ['ar']; // the site is Arabic-only

module.exports = { all, get, bool, set, langs, refresh, EDITABLE, DEFAULTS };
