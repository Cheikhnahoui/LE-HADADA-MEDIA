'use strict';
// End-to-end tests: the whole application against a temporary PostgreSQL database and a local Supabase stand-in.
const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { boot, Client, createStaff } = require('./helpers');

const PW = 'Passw0rd-test1';
let t, db, base;
const client = () => new Client(base, PW);
const loggedIn = async (u = 'boss') => { const c = client(); await c.login(u); return c; };
const firstCategory = () => db.prepare("SELECT c.id, ct.slug FROM categories c JOIN category_translations ct ON ct.category_id = c.id AND ct.lang = 'ar' ORDER BY c.sort_order LIMIT 1").get();
const articleId = async (title) => (await db.prepare('SELECT article_id FROM article_translations WHERE title = ?').get(title))?.article_id;

test.before(async () => {
  t = await boot(); db = t.db; base = t.base;
  await createStaff(db, 'boss', 'super_admin', PW);
  await createStaff(db, 'writer', 'journalist', PW);
  await createStaff(db, 'chief', 'editor', PW);
});
test.after(async () => { await t.stop(); });

// ---------------- branding ----------------
test('branding: LE HADADA name, logo and colours are the defaults', async () => {
  const html = (await client().get('/ar')).text_;
  assert.match(html, /منصة الحدادة/);
  assert.ok(!/حياة المواطن|Hayat/i.test(html), 'no trace of the original platform');
  assert.match(html, /--red:#269d18/);
  assert.equal((await client().get('/img/logo.png')).status, 200);
});

// ---------------- Supabase Auth ----------------
test('auth: login goes through Supabase Auth; wrong passwords lock the account after 5 tries', async () => {
  const ok = await client().login('boss');
  assert.equal(ok.headers.get('location'), '/admin');
  const byEmail = await client().login('boss@test.local');
  assert.equal(byEmail.headers.get('location'), '/admin', 'login by e-mail works too');
  assert.equal((await client().login('nobody')).status, 401);
  for (let i = 0; i < 5; i++) await client().login('writer', 'wrong-password-1');
  assert.equal((await client().login('writer')).status, 423, 'locked even with the right password');
  await db.prepare('UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE username = ?').run('writer');
  assert.equal((await client().login('writer')).headers.get('location'), '/admin');
});

test('auth: changing the password updates Supabase Auth', async () => {
  await createStaff(db, 'temp', 'journalist', PW);
  const c = await loggedIn('temp');
  const r = await c.p('/admin/profile/password', { current: PW, password: 'NewPassw0rd-22' });
  assert.equal(r.headers.get('location'), '/admin/profile?m=pw_changed');
  assert.equal((await client().login('temp')).status, 401, 'old password refused');
  assert.equal((await client().login('temp', 'NewPassw0rd-22')).headers.get('location'), '/admin');
});

test('auth: admin pages need a session; CSRF is enforced on cross-site posts', async () => {
  const anon = client();
  assert.match((await anon.get('/admin/articles')).headers.get('location'), /^\/admin\/login/);
  const c = await loggedIn();
  const r = await c.req('/admin/settings', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example' }, body: 'site_name_ar=x' });
  assert.equal(r.status, 403);
});

// ---------------- articles + categories (ported from the original suite) ----------------
let catSlug, catId;
test('publishing with a category works, in Arabic only', async () => {
  const boss = await loggedIn();
  const cat = await firstCategory();
  assert.ok(cat, 'default categories are seeded');
  catId = cat.id; catSlug = cat.slug;
  const r = await boss.p('/admin/articles', { title_ar: 'خبر بتصنيف', content_ar: '<p>نص</p>', enabled_ar: '1', type: 'news', category_id: String(catId), intent: 'publish' });
  assert.equal(r.headers.get('location'), '/admin/articles?m=published');
  const a = await db.prepare("SELECT a.id, a.category_id, a.published_at, t.slug FROM articles a JOIN article_translations t ON t.article_id = a.id WHERE t.title = 'خبر بتصنيف'").get();
  assert.equal(a.category_id, catId);
  assert.match(a.published_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, 'timestamps come back as UTC strings');
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM article_translations WHERE article_id = ? AND lang <> 'ar'").get(a.id)).n, 0, 'no French translation is created');
  const page = await client().get(`/ar/article/${a.id}-${encodeURIComponent(a.slug)}`);
  assert.equal(page.status, 200);
  assert.ok(page.text_.includes(`/ar/category/${encodeURIComponent(catSlug)}`), 'article links to its category');
  assert.ok(!/hreflang="fr"|Français|lang="fr"/.test(page.text_), 'no French on the page');
  assert.match((await client().get('/ar')).text_, /خبر بتصنيف/);
  assert.equal((await db.prepare('SELECT view_count FROM articles WHERE id = ?').get(a.id)).view_count, 1, 'the visit is counted');
});

test('an article without a valid category is rejected', async () => {
  const boss = await loggedIn();
  const r = await boss.p('/admin/articles', { title_ar: 'بلا تصنيف', content_ar: '<p>نص</p>', enabled_ar: '1', type: 'news', category_id: '999999', intent: 'publish' });
  assert.notEqual(r.headers.get('location'), '/admin/articles?m=published');
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM article_translations WHERE title = 'بلا تصنيف'").get()).n, 0);
});

test('category pages and menu work; /fr redirects to /ar; search, tag, RSS and sitemap', async () => {
  const c = client();
  for (const p of ['/fr', '/fr/search']) { const r = await c.get(p); assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/ar'); }
  const home = (await c.get('/ar')).text_;
  assert.ok(home.includes('id="mainnav"') && home.includes(`/ar/category/${encodeURIComponent(catSlug)}`), 'category menu');
  const page = await c.get(`/ar/category/${encodeURIComponent(catSlug)}`);
  assert.equal(page.status, 200);
  assert.match(page.text_, /خبر بتصنيف/);
  assert.equal((await c.get('/ar/category/does-not-exist')).status, 404);
  assert.match((await c.get('/ar/search?q=' + encodeURIComponent('بتصنيف'))).text_, /خبر بتصنيف/);
  assert.match((await c.get('/ar/search?q=x&from=2000-01-01&to=2100-01-01')).text_, /<html/);
  assert.match((await c.get('/ar/feed.xml')).text_, /خبر بتصنيف/);
  const sm = (await c.get('/sitemap.xml')).text_;
  assert.ok(!sm.includes('/fr') && sm.includes('/category/'));
  assert.match((await c.get('/robots.txt')).text_, /Sitemap/i);
});

test('admin: Arabic-only screens, category field and category manager', async () => {
  const boss = await loggedIn();
  for (const p of ['/admin', '/admin/articles', '/admin/articles/new', '/admin/categories', '/admin/categories/new', '/admin/media', '/admin/ads', '/admin/ads/new', '/admin/analytics', '/admin/analytics?days=7', '/admin/settings', '/admin/profile', '/admin/comments', '/admin/notifications', '/admin/articles?status=published&q=x']) {
    const r = await boss.get(p); assert.ok(r.status < 400, `${p} -> ${r.status}\n${r.text_.slice(0, 500)}`);
    assert.ok(!/Français/.test(r.text_), `${p} still shows French`);
  }
  const form = (await boss.get('/admin/articles/new')).text_;
  assert.ok(form.includes('name="category_id"') && !form.includes('name="title_fr"'));
  const nf = (await boss.get('/admin/categories/new')).text_;
  assert.ok(nf.includes('name="name_ar"') && !nf.includes('name="name_fr"'));
  const r = await boss.p('/admin/categories', { name_ar: 'تصنيف تجريبي', slug_ar: 'tajribi', hue: '10', sort_order: '50', is_active: '1', show_on_home: '1' });
  assert.equal(r.headers.get('location'), '/admin/categories?m=saved');
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM category_translations WHERE slug = 'tajribi' AND lang = 'ar'").get()).n, 1);
});

test('ticker: newest articles first, written twice for an endless loop', async () => {
  const boss = await loggedIn();
  const cat = await firstCategory();
  const titles = ['شريط أول', 'شريط ثان', 'شريط ثالث'];
  for (const [i, title] of titles.entries()) {
    await boss.p('/admin/articles', { title_ar: title, content_ar: '<p>نص</p>', enabled_ar: '1', type: 'news', category_id: String(cat.id), intent: 'publish' });
    await db.prepare("UPDATE articles SET published_at = datetime('now', ?) WHERE id = ?").run(`-${3 - i} seconds`, await articleId(title));
  }
  const json = JSON.parse((await client().get('/ar/ticker.json')).text_);
  const got = json.map((x) => x.title);
  assert.ok(titles.every((x) => got.includes(x)), 'all three appear');
  assert.ok(got.indexOf('شريط ثالث') < got.indexOf('شريط ثان') && got.indexOf('شريط ثان') < got.indexOf('شريط أول'), 'newest first');
  const html = (await client().get('/ar')).text_;
  assert.equal((html.match(/class="seg"/g) || []).length, 2, 'headlines written twice');
  assert.match((await client().get('/css/arabic.css')).text_, /@keyframes tkl/);
});

// ---------------- editorial workflow ----------------
test('workflow: journalist submits, editor rejects, then approves; notifications and revisions are kept', async () => {
  const writer = await loggedIn('writer');
  const cat = await firstCategory();
  const r = await writer.p('/admin/articles', { title_ar: 'مقال صحفي', content_ar: '<p>محتوى</p>', enabled_ar: '1', type: 'news', category_id: String(cat.id), intent: 'submit', tags_ar: 'وسم أول، وسم ثان' });
  assert.equal(r.headers.get('location'), '/admin/articles?m=submitted');
  const id = await articleId('مقال صحفي');
  assert.equal((await db.prepare('SELECT status FROM articles WHERE id = ?').get(id)).status, 'pending');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM article_tags WHERE article_id = ?').get(id)).n, 2, 'tags saved');
  const chief = await loggedIn('chief');
  assert.ok((await db.prepare("SELECT COUNT(*) n FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.username = 'chief' AND n.type = 'article_submitted'").get()).n >= 1);
  await chief.p(`/admin/articles/${id}/reject`, { note: 'أعد الصياغة' });
  assert.equal((await db.prepare('SELECT status, review_note FROM articles WHERE id = ?').get(id)).status, 'rejected');
  await writer.p(`/admin/articles/${id}/submit`, {});
  await chief.p(`/admin/articles/${id}/approve`, {});
  assert.equal((await db.prepare('SELECT status FROM articles WHERE id = ?').get(id)).status, 'published');
  assert.ok((await db.prepare('SELECT COUNT(*) n FROM article_revisions WHERE article_id = ?').get(id)).n >= 4);
  const tag = await db.prepare("SELECT slug FROM tag_translations WHERE name = 'وسم أول'").get();
  assert.match((await client().get('/ar/tag/' + encodeURIComponent(tag.slug))).text_, /مقال صحفي/);
  assert.equal((await chief.get(`/admin/articles/${id}/revisions`)).status, 200);
  // a journalist cannot publish or edit someone else's article
  assert.equal((await writer.p(`/admin/articles/${id}/unpublish`, {})).status >= 300, true);
  assert.equal((await db.prepare('SELECT status FROM articles WHERE id = ?').get(id)).status, 'published');
});

test('workflow: scheduling publishes the article when it is due; archive / restore / delete', async () => {
  const boss = await loggedIn();
  const cat = await firstCategory();
  await boss.p('/admin/articles', { title_ar: 'مقال مجدول', content_ar: '<p>نص</p>', enabled_ar: '1', type: 'news', category_id: String(cat.id), intent: 'save' });
  const id = await articleId('مقال مجدول');
  const future = new Date(Date.now() + 3600e3).toISOString().slice(0, 16);
  await boss.p(`/admin/articles/${id}/schedule`, { publish_at: future });
  assert.equal((await db.prepare('SELECT status FROM articles WHERE id = ?').get(id)).status, 'scheduled');
  await db.prepare("UPDATE articles SET publish_at = datetime('now', '-1 minute') WHERE id = ?").run(id);
  assert.equal(await require('../src/lib/articles').publishDue(), 1);
  assert.equal((await db.prepare('SELECT status FROM articles WHERE id = ?').get(id)).status, 'published');
  await boss.p(`/admin/articles/${id}/feature`, { slot: 'main' });
  assert.equal((await db.prepare('SELECT featured_slot FROM articles WHERE id = ?').get(id)).featured_slot, 'main');
  await boss.p(`/admin/articles/${id}/archive`, {});
  assert.equal((await db.prepare('SELECT status FROM articles WHERE id = ?').get(id)).status, 'archived');
  await boss.p(`/admin/articles/${id}/restore`, {});
  assert.equal((await db.prepare('SELECT status FROM articles WHERE id = ?').get(id)).status, 'published');
  await boss.p(`/admin/articles/${id}/delete`, {});
  assert.equal(await db.prepare('SELECT id FROM articles WHERE id = ?').get(id), undefined);
});

test('cron endpoint needs its secret', async () => {
  assert.equal((await client().get('/api/cron')).status, 401);
});

// ---------------- Supabase Storage ----------------
test('media: uploads are optimised and stored in Supabase Storage; /uploads redirects there; delete removes them', async () => {
  const boss = await loggedIn();
  const png = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#269d18' } }).png().toBuffer();
  const fd = new FormData();
  fd.append('files', new Blob([png], { type: 'image/png' }), 'photo.png');
  fd.append('folder', 'news');
  const r = await boss.req(`/admin/media/upload?json=1&_csrf=${encodeURIComponent(boss.csrf)}`, { method: 'POST', body: fd });
  const out = JSON.parse(r.text_);
  assert.equal(out.ok, 1, r.text_);
  const m = out.items[0];
  assert.match(m.file, /\.webp$/);
  for (const f of [m.file, m.medium, m.thumb]) assert.ok(t.supa.objects.has(`media/uploads/${f}`), `${f} stored in the bucket`);
  const redirect = await client().get('/uploads/' + m.file);
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), `${t.supa.url}/storage/v1/object/public/media/uploads/${m.file}`);
  assert.equal((await fetch(redirect.headers.get('location'))).headers.get('content-type'), 'image/webp');
  // the uploaded image becomes the article cover automatically
  const cat = await firstCategory();
  await boss.p('/admin/articles', { title_ar: 'مقال بصورة', content_ar: '<p>نص</p>', enabled_ar: '1', type: 'news', category_id: String(cat.id), attach_image_id: String(m.id), intent: 'publish' });
  const a = await db.prepare('SELECT image_id, cover_kind FROM articles WHERE id = ?').get(await articleId('مقال بصورة'));
  assert.deepEqual([a.image_id, a.cover_kind], [m.id, 'image']);
  // rejects files that are not images / videos
  const bad = new FormData(); bad.append('files', new Blob(['<svg></svg>'], { type: 'image/svg+xml' }), 'x.svg');
  const rb = JSON.parse((await boss.req(`/admin/media/upload?json=1&_csrf=${encodeURIComponent(boss.csrf)}`, { method: 'POST', body: bad })).text_);
  assert.equal(rb.ok, 0);
  // delete an unused file
  const fd2 = new FormData(); fd2.append('files', new Blob([png], { type: 'image/png' }), 'b.png');
  const m2 = JSON.parse((await boss.req(`/admin/media/upload?json=1&_csrf=${encodeURIComponent(boss.csrf)}`, { method: 'POST', body: fd2 })).text_).items[0];
  await boss.p(`/admin/media/${m2.id}/delete`, {});
  assert.equal(await db.prepare('SELECT id FROM media WHERE id = ?').get(m2.id), undefined);
  assert.ok(!t.supa.objects.has(`media/uploads/${m2.file}`), 'file removed from the bucket');
});

// ---------------- comments ----------------
test('comments: moderated by default, spam filtered, reports send a comment back to moderation', async () => {
  const id = await articleId('خبر بتصنيف');
  await db.prepare('UPDATE articles SET comments_enabled = 1 WHERE id = ?').run(id); // the editor ticks "allow comments" (on by default in the form)
  const slug = (await db.prepare("SELECT slug FROM article_translations WHERE article_id = ? AND lang = 'ar'").get(id)).slug;
  const visitor = client();
  const page = await visitor.get(`/ar/article/${id}-${encodeURIComponent(slug)}`);
  const form = Object.fromEntries([...page.text_.matchAll(/<input[^>]+name="([^"]+)"[^>]*value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  await new Promise((r) => setTimeout(r, 3100)); // the form refuses posts made faster than a human could
  const r = await visitor.post(`/ar/article/${id}/comment`, { ...form, name: 'زائر', email: '', body: 'تعليق مفيد', website: '' });
  assert.ok(r.status < 400, `comment post -> ${r.status}`);
  assert.match(r.headers.get('location') || '', /c=pending/, `comment post -> ${r.headers.get('location')}`);
  const c = await db.prepare('SELECT id, status FROM comments WHERE article_id = ?').get(id);
  assert.equal(c.status, 'pending');
  const boss = await loggedIn();
  await boss.p(`/admin/comments/${c.id}/approve`, {});
  assert.equal((await db.prepare('SELECT status FROM comments WHERE id = ?').get(c.id)).status, 'approved');
  assert.match((await client().get(`/ar/article/${id}-${encodeURIComponent(slug)}`)).text_, /تعليق مفيد/);
  for (let i = 0; i < 3; i++) await client().post(`/ar/comments/${c.id}/report`, {});
  assert.equal((await db.prepare('SELECT status FROM comments WHERE id = ?').get(c.id)).status, 'pending');
});

// ---------------- ads ----------------
test('ads: a campaign is shown, its impressions and clicks are counted', async () => {
  const boss = await loggedIn();
  const png = await sharp({ create: { width: 970, height: 120, channels: 3, background: '#e02020' } }).png().toBuffer();
  const fd = new FormData(); fd.append('files', new Blob([png], { type: 'image/png' }), 'ad.png');
  const m = JSON.parse((await boss.req(`/admin/media/upload?json=1&_csrf=${encodeURIComponent(boss.csrf)}`, { method: 'POST', body: fd })).text_).items[0];
  const r = await boss.p('/admin/ads', { title: 'حملة', placement: 'home_top', image_id: String(m.id), destination_url: 'https://example.com/', is_active: '1', start_at: '', end_at: '' });
  assert.ok(r.status < 400, r.text_.slice(0, 300));
  const ad = await db.prepare("SELECT id FROM advertisements WHERE title = 'حملة'").get();
  assert.ok(ad, 'ad created');
  assert.match((await client().get('/ar')).text_, new RegExp(`/ad/${ad.id}/click`));
  const click = await client().get(`/ad/${ad.id}/click`);
  assert.equal(click.headers.get('location'), 'https://example.com/');
  const s = await db.prepare('SELECT SUM(impressions) i, SUM(clicks) c FROM advertisement_statistics WHERE ad_id = ?').get(ad.id);
  assert.ok(s.i >= 1 && s.c === 1, JSON.stringify(s));
  assert.equal((await boss.get(`/admin/ads/${ad.id}`)).status, 200);
  await boss.p(`/admin/ads/${ad.id}`, { title: 'حملة', placement: 'home_top', image_id: String(m.id), destination_url: 'https://example.com/', is_active: '1', start_at: '', end_at: '2030-01-01T00:00' });
  assert.equal((await db.prepare('SELECT end_at FROM advertisements WHERE id = ?').get(ad.id)).end_at, '2030-01-01 00:00:00');
});

// ---------------- settings ----------------
test('settings: name, colours and contact details are edited from the dashboard', async () => {
  const boss = await loggedIn();
  const r = await boss.p('/admin/settings', { site_name_ar: 'منصة الحدادة', color_primary: '#123456', color_primary_dark: '#0a0a0a', contact_email: 'contact@example.com', home_sections: 'hero,latest', breaking_count: '10' });
  assert.ok(r.status < 400);
  const html = (await client().get('/ar')).text_;
  assert.match(html, /--red:#123456/);
  await boss.p('/admin/settings', { color_primary: '#269d18', color_primary_dark: '#1b7010' });
});

// ---------------- Row Level Security ----------------
test('RLS: through the public API role only published content is readable, private tables return nothing', async () => {
  await t.database.pg.exec(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon_test') THEN CREATE ROLE anon_test; END IF; END $$;
    GRANT USAGE ON SCHEMA public TO anon_test; GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon_test;`);
  const q = async (sql) => {
    await t.database.pg.exec('SET ROLE anon_test');
    try { return (await t.database.pg.query(sql)).rows; } finally { await t.database.pg.exec('RESET ROLE'); }
  };
  assert.equal((await q('SELECT * FROM users')).length, 0, 'users hidden');
  assert.equal((await q('SELECT * FROM sessions')).length, 0, 'sessions hidden');
  assert.equal((await q('SELECT * FROM comments')).length, 0, 'comments (e-mails, IP hashes) hidden');
  assert.equal((await q('SELECT * FROM settings')).length, 0, 'settings hidden');
  const cat = await firstCategory();
  await db.prepare("INSERT INTO articles (category_id, status) VALUES (?, 'draft')").run(cat.id);
  const visible = await q('SELECT status FROM articles');
  assert.ok(visible.length > 0 && visible.every((r) => r.status === 'published'), 'only published articles');
});
