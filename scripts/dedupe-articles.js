'use strict';
// Removes the extra copies of an article that the redirect loop created (same titles, author and category, created
// within 2 hours of the first one, never viewed and without comments). The OLDEST copy of each group is always kept.
//   npm run dedupe-articles            -> only shows what would be removed (nothing is deleted)
//   npm run dedupe-articles -- --apply -> really deletes the extra copies
const db = require('../src/db');

const APPLY = process.argv.includes('--apply');
const WINDOW_MIN = 120;
const CHILD_TABLES = ['article_translations', 'article_revisions', 'article_tags', 'article_views', 'comments'];
const ts = (s) => new Date(String(s).replace(' ', 'T') + 'Z').getTime();

(async () => {
  const rows = await db.prepare(`SELECT a.id, a.author_id, a.category_id, a.status, a.created_at, a.view_count,
      COALESCE((SELECT title FROM article_translations WHERE article_id = a.id AND lang = 'ar'), '') AS ar,
      COALESCE((SELECT title FROM article_translations WHERE article_id = a.id AND lang = 'fr'), '') AS fr,
      (SELECT COUNT(*) FROM comments WHERE article_id = a.id) AS comments
    FROM articles a ORDER BY a.id`).all();

  const groups = new Map();
  for (const r of rows) {
    if (!r.ar && !r.fr) continue;
    const key = [r.ar.trim().toLowerCase(), r.fr.trim().toLowerCase(), r.author_id, r.category_id].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }

  let toDelete = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const keep = list[0];
    const extra = list.slice(1).filter((r) => (ts(r.created_at) - ts(keep.created_at)) / 60000 <= WINDOW_MIN && r.view_count === 0 && r.comments === 0);
    if (!extra.length) continue;
    console.log(`\n"${keep.ar || keep.fr}"  -> keep #${keep.id}, ${APPLY ? 'removing' : 'would remove'} ${extra.length} copy(ies): ${extra.map((r) => '#' + r.id).join(', ')}`);
    toDelete = toDelete.concat(extra);
  }

  if (!toDelete.length) { console.log('No duplicate articles found.'); return; }
  if (!APPLY) { console.log(`\n${toDelete.length} duplicate article(s) found. Nothing was deleted. Run again with --apply to remove them.`); return; }
  for (const r of toDelete) {
    await db.transaction(async () => {
      for (const t of CHILD_TABLES) await db.prepare(`DELETE FROM ${t} WHERE article_id = ?`).run(r.id);
      await db.prepare('DELETE FROM articles WHERE id = ?').run(r.id);
    })();
  }
  console.log(`\nDone: ${toDelete.length} duplicate article(s) removed.`);
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => db.close());
