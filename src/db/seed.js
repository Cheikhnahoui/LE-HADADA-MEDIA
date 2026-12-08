'use strict';
// Production seed: roles, permissions, categories, default settings. Idempotent. Contains NO users and NO demo content.
const db = require('./index');
const { PERMISSIONS, ROLES } = require('../lib/rbac');
const settings = require('../lib/settings');
const { slugify } = require('../lib/util');

const CATEGORIES = [
  { key: 'news', ar: 'الأخبار', hue: 210, slug_ar: 'الأخبار' },
  { key: 'politics', ar: 'السياسة', hue: 15, slug_ar: 'السياسة' },
  { key: 'economy', ar: 'الاقتصاد', hue: 40, slug_ar: 'الاقتصاد' },
  { key: 'citizens', ar: 'قضايا المواطنين', hue: 160, slug_ar: 'قضايا-المواطنين' },
  { key: 'society', ar: 'المجتمع', hue: 130, slug_ar: 'المجتمع' },
  { key: 'sports', ar: 'الرياضة', hue: 100, slug_ar: 'الرياضة' },
  { key: 'culture', ar: 'الثقافة', hue: 285, slug_ar: 'الثقافة' },
  { key: 'opinions', ar: 'مقالات', hue: 25, slug_ar: 'مقالات' },
  { key: 'videos', ar: 'الفيديوهات', hue: 190, slug_ar: 'الفيديوهات' },
];

async function seed() {
  (await db.migrate());
  (await db.transaction(async () => {
    const insPerm = db.prepare('INSERT INTO permissions (key, description) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET description = excluded.description');
    for (const [k, d] of Object.entries(PERMISSIONS)) (await insPerm.run(k, d));
    const insRole = db.prepare('INSERT INTO roles (key, name_ar, name_fr) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET name_ar = excluded.name_ar, name_fr = excluded.name_fr');
    const link = db.prepare('INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r, permissions p WHERE r.key = ? AND p.key = ? ON CONFLICT DO NOTHING');
    for (const [k, r] of Object.entries(ROLES)) {
      (await insRole.run(k, r.ar, ''));
      for (const p of r.perms) (await link.run(k, p));
    }
    if (!(await db.prepare('SELECT 1 FROM categories LIMIT 1').get())) {
      for (const [i, c] of CATEGORIES.entries()) {
        const id = (await db.prepare('INSERT INTO categories (key, hue, sort_order) VALUES (?,?,?)').run(c.key, c.hue, i + 1)).lastInsertRowid;
        const t = db.prepare('INSERT INTO category_translations (category_id, lang, name, slug, description) VALUES (?,?,?,?,?)');
        (await t.run(id, 'ar', c.ar, c.slug_ar, 'آخر الأخبار المحلية'));
      }
    }
  })());
  // articles without a category (a database that once lost its categories): adopt them into "الأخبار"
  if (await db.prepare('SELECT 1 FROM articles WHERE category_id IS NULL LIMIT 1').get()) {
    const gid = (await db.prepare("SELECT id FROM categories WHERE key = 'news'").get())?.id
      || (await db.prepare('SELECT id FROM categories ORDER BY sort_order, id LIMIT 1').get())?.id;
    if (gid) (await db.prepare('UPDATE articles SET category_id = ? WHERE category_id IS NULL').run(gid));
  }
  // make sure every default setting exists in DB so it shows up in the settings screen
  const have = new Set((await db.prepare('SELECT key FROM settings').all()).map((r) => r.key));
  const missing = Object.fromEntries(Object.entries(settings.DEFAULTS).filter(([k]) => !have.has(k)));
  (await settings.set(missing));
}
// Cheap start-up check for serverless cold starts: run the (many-statement) seed only when the
// role / permission definitions changed since the last run.
async function ensureSeeded() {
  await db.migrate();
  const version = require('crypto').createHash('sha1').update(JSON.stringify([PERMISSIONS, ROLES, CATEGORIES, 5])).digest('hex');
  const row = await db.prepare("SELECT value FROM settings WHERE key = '_seed_version'").get();
  if (row && row.value === version) return false;
  await seed();
  await db.prepare("INSERT INTO settings (key, value) VALUES ('_seed_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(version);
  return true;
}
module.exports = { seed, ensureSeeded, CATEGORIES };

if (require.main === module) {
  seed().then(() => {
    console.log('Seed complete: roles, permissions, categories and default settings are in place.');
    console.log('Next: create the first Super Admin with `npm run create-admin`.');
  }).catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => db.close());
}
