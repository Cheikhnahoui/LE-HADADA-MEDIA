'use strict';
const { esc, fmtDate, num } = require('../../lib/util');
const settings = require('../../lib/settings');
const content = require('../../lib/content');
const comments = require('../../lib/comments');
const { articlePath, categoryPath, tagPath, authorPath, abs } = require('../../lib/urls');
const { videoEmbedUrl } = require('../../lib/sanitize');
const C = require('./components');

// ---------------- HOME ----------------
async function home(ctx, ads) {
  const { lang, t } = ctx;
  const order = settings.get('home_sections').split(',').map((s) => s.trim()).filter(Boolean);
  const on = (k) => order.includes(k);

  const main = (await content.list(lang, { where: "a.featured_slot = 'main'", limit: 1 }));
  const sec = (await content.list(lang, { where: "a.featured_slot = 'secondary'", limit: 2, order: 'a.updated_at DESC' }));
  let used = new Set([...main, ...sec].map((a) => a.id));
  const fill = async (n, exclude) => (await content.list(lang, { where: `a.type = 'news' ${exclude.size ? `AND a.id NOT IN (${[...exclude].join(',')})` : ''}`, limit: n }));
  let heroMain = main[0];
  let heroSec = sec;
  if (!heroMain) { heroMain = (await fill(1, used))[0]; if (heroMain) used.add(heroMain.id); }
  if (heroSec.length < 2) { const extra = (await fill(2 - heroSec.length, used)); extra.forEach((a) => used.add(a.id)); heroSec = heroSec.concat(extra); }

  const latest = (await content.list(lang, { where: `a.type <> 'opinion' ${used.size ? `AND a.id NOT IN (${[...used].join(',')})` : ''}`, limit: 8 }));
  const popular = (await content.mostRead(lang, 5));
  const trending = (await content.trending(lang, 5));

  const renders = {
    hero: () => (heroMain ? `<div class="w"><div class="hero">${C.hero(ctx, heroMain, true)}<div class="side">${heroSec.map((a) => C.heroSmall(ctx, a)).join('')}</div></div></div>` : ''),
    latest: () => {
      const aside = `<aside class="sidebar-stack">${on('popular') && popular.length ? `<div class="box">${C.sectionHead(t('most_read'))}${C.popList(ctx, popular)}</div>` : ''}${on('trending') && trending.length ? `<div class="box">${C.sectionHead(t('trending'))}${C.popList(ctx, trending)}</div>` : ''}${C.adSlot(ctx, ads.sidebar, 'side')}</aside>`;
      return `<div class="w"><div class="cols"><section>${C.sectionHead(t('latest'))}${latest.map((a) => C.row(ctx, a)).join('') || `<p class="empty">${esc(t('no_articles'))}</p>`}</section>${aside}</div></div>`;
    },
    categories: async () => {
      let html = '', i = 0;
      for (const c of ctx.cats.filter((x) => x.show_on_home)) {
        const l = (await content.list(lang, { where: 'a.category_id = @c', params: { c: c.id }, limit: 4 }));
        if (!l.length) continue;
        html += `<div class="w"><section class="sec">${C.sectionHead(c.name, categoryPath(lang, c.slug), t('all_categories'))}<div class="grid">${l.map((a) => C.card(ctx, a)).join('')}</div></section></div>`;
        if (++i % 3 === 0 && ads.between[(i / 3 - 1) % Math.max(ads.between.length, 1)]) html += `<div class="w">${C.adSlot(ctx, ads.between[(i / 3 - 1) % ads.between.length])}</div>`;
      }
      return html;
    },
    interviews: async () => (await typeSection(ctx, 'interview', t('interviews'))),
    investigations: async () => (await typeSection(ctx, 'investigation', t('investigations'))),
    opinions: async () => {
      const l = (await content.list(lang, { where: "a.type = 'opinion'", limit: 6 }));
      return l.length ? `<div class="w"><section class="sec">${C.sectionHead(t('opinions'))}<div class="op">${l.map((a) => `<a href="${articlePath(lang, a)}"><h3>${esc(a.title)}</h3><span class="meta">${fmtDate(a.published_at, lang)}</span></a>`).join('')}</div></section></div>` : '';
    },
    videos: async () => {
      const l = (await content.list(lang, { where: "a.type = 'video'", limit: 3 }));
      return l.length ? `<div class="w"><section class="sec" id="videos">${C.sectionHead(t('videos'))}<div class="vids">${l.map((a) => C.card(ctx, a)).join('')}</div></section></div>` : '';
    },
  };
  const parts = [];
  for (const k of order) if (renders[k]) parts.push(await renders[k]());
  const body = parts.join('');
  return body || `<div class="w"><p class="empty">${esc(t('no_articles'))}</p></div>`;
}
async function typeSection(ctx, type, title) {
  const l = (await content.list(ctx.lang, { where: 'a.type = @ty', params: { ty: type }, limit: 4 }));
  return l.length ? `<div class="w"><section class="sec">${C.sectionHead(title)}<div class="grid">${l.map((a) => C.card(ctx, a)).join('')}</div></section></div>` : '';
}

// ---------------- ARTICLE ----------------
// The cover is shown above the text; when the same picture is also in the text (the editor inserted it there),
// drop that first copy so it does not appear twice.
function withoutCover(html, a) {
  const names = [a.img_file, a.img_medium, a.img_thumb].filter(Boolean);
  if (!html || !names.length) return html;
  const img = String.raw`<img[^>]*src="/uploads/(?:` + names.map((x) => x.replace(/[^\w-]/g, '\\$&')).join('|') + String.raw`)"[^>]*>`;
  const patterns = [
    String.raw`<figure[^>]*>\s*` + img + String.raw`[\s\S]*?</figure>(?:\s*<p><br\s*/?></p>)?`,
    String.raw`<p>\s*` + img + String.raw`\s*</p>`,
    img,
  ];
  for (const p of patterns) {
    const re = new RegExp(p, 'i');
    if (re.test(html)) return html.replace(re, '');
  }
  return html;
}

function injectInlineAd(html, adHtml) {
  if (!adHtml) return html;
  let idx = -1, n = 0;
  const re = /<\/p>/gi; let m;
  while ((m = re.exec(html))) { if (++n === 2) { idx = m.index + 4; break; } }
  return idx < 0 ? html + adHtml : html.slice(0, idx) + adHtml + html.slice(idx);
}
async function article(ctx, a, { tags, related, latest, ads, commentsList, flash, formToken }) {
  const { lang, t } = ctx;
  const url = abs(articlePath(lang, a));
  const u = encodeURIComponent(url), ti = encodeURIComponent(a.title);
  // Visual of the article (automatic): an image cover leads and any video sits inside the text; a video-only article leads with its video.
  const embed = a.video_url ? videoEmbedUrl(a.video_url) : null;
  const uploaded = a.video_file ? { src: `/uploads/${a.video_file}`, poster: a.poster_src ? `/uploads/${a.poster_src}` : '', mime: a.video_mime || 'video/mp4' } : null;
  const videoHtml = uploaded
    ? `<div class="vid vfile"><video controls playsinline preload="metadata" ${uploaded.poster ? `poster="${esc(uploaded.poster)}"` : ''}><source src="${esc(uploaded.src)}" type="${esc(uploaded.mime)}"></video></div>`
    : embed ? `<div class="vid"><iframe src="${esc(embed)}" title="${esc(a.title)}" loading="lazy" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>` : '';
  const imageLeads = a.cover_kind === 'image' || a.cover_kind === 'content' || !videoHtml;
  const cap = (lang === 'ar' ? a.caption_ar : a.caption_fr);
  const auth = null; // the author is not shown to visitors
  const showComments = settings.bool('comments_enabled') && a.comments_enabled;
  return `<div class="w"><article class="art">
<span class="tag"><a href="${categoryPath(lang, a.cat_slug)}">${esc(a.cat_name)}</a></span>${C.typeTag(ctx, a)}
<h1>${esc(a.title)}</h1>
${a.summary ? `<p class="lead">${esc(a.summary)}</p>` : ''}
<div class="meta"><time datetime="${esc(a.published_at)}Z">${fmtDate(a.published_at, lang, true)}</time> · ${content.readingMinutes(a.content)} ${esc(t('min_read'))}</div>
${imageLeads ? `<figure style="margin:0">${C.pic(a, { eager: true, size: 'large', sizes: '(max-width:860px) 100vw, 820px' }).replace(/class="im( hv)?"/, 'class="im" style="aspect-ratio:16/9;border-radius:6px;margin-block:16px"')}${cap ? `<figcaption>${esc(cap)}</figcaption>` : ''}</figure>` : videoHtml}
<div class="body">${imageLeads ? videoHtml : ''}${injectInlineAd(imageLeads ? withoutCover(a.content, a) : a.content, C.adSlot(ctx, ads.inline))}</div>
${tags.length ? `<div class="chips" aria-label="${esc(t('tags'))}">${tags.map((x) => `<a href="${tagPath(lang, x.slug)}">#${esc(x.name)}</a>`).join('')}</div>` : ''}
<div class="sh2"><b>${esc(t('share'))}:</b>
<a class="btn wa" target="_blank" rel="noopener" href="https://wa.me/?text=${ti}%20${u}">${esc(t('whatsapp'))}</a>
<a class="btn fb" target="_blank" rel="noopener" href="https://www.facebook.com/sharer/sharer.php?u=${u}">${esc(t('facebook'))}</a>
<a class="btn gh" target="_blank" rel="noopener" href="https://twitter.com/intent/tweet?url=${u}&text=${ti}">${esc(t('x'))}</a>
<a class="btn gh" target="_blank" rel="noopener" href="https://t.me/share/url?url=${u}&text=${ti}">${esc(t('telegram'))}</a>
<a class="btn gh" href="${esc(url)}" data-copy="${esc(url)}" data-done="${esc(t('copied'))}">${esc(t('copy_link'))}</a></div>
${C.adSlot(ctx, ads.below)}
${showComments ? commentsBlock(ctx, a, commentsList, flash, formToken) : (a.comments_enabled ? '' : `<p class="meta">${esc(t('comments_closed'))}</p>`)}
${related.length ? `<div class="sh"><h2>${esc(t('related'))}</h2></div><div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr))">${related.map((x) => C.card(ctx, x)).join('')}</div>` : ''}
${latest.length ? `<div class="sh" style="margin-top:30px"><h2>${esc(t('latest_articles'))}</h2></div>${latest.map((x) => C.row(ctx, x)).join('')}` : ''}
</article></div>`;
}
function commentsBlock(ctx, a, list, flash, formToken) {
  const { lang, t } = ctx;
  const fl = flash ? `<div class="flash ${flash === 'err' || flash === 'rate' ? 'err' : ''}" role="status">${esc(t(flash === 'pending' ? 'comment_pending' : flash === 'published' ? 'comment_published' : flash === 'rate' ? 'comment_rate' : flash === 'reported' ? 'reported' : 'comment_error'))}</div>` : '';
  return `<section class="cm" id="comments"><div class="sh"><h2>${esc(t('comments'))} (${list.length})</h2></div>${fl}
${list.map((c) => `<div class="item"><b>${esc(c.author_name)}</b> <span class="meta">· ${fmtDate(c.created_at, lang, true)}</span><p style="margin:4px 0">${esc(c.body).replace(/\n/g, '<br>')}</p>
<form method="post" action="/${lang}/comments/${c.id}/report" style="display:inline"><input type="hidden" name="back" value="${esc(articlePath(lang, a))}"><button class="rp">${esc(t('report'))}</button></form></div>`).join('') || `<p class="meta">${esc(t('no_comments'))}</p>`}
<form method="post" action="/${lang}/article/${a.id}/comment"><h3>${esc(t('leave_comment'))}</h3>
<input type="hidden" name="ft" value="${esc(formToken)}">
<div class="hp" aria-hidden="true"><label>Website<input name="website" tabindex="-1" autocomplete="off"></label></div>
<label>${esc(t('your_name'))}<input name="name" required minlength="2" maxlength="60"></label>
<label>${esc(t('your_email'))}<input name="email" type="email" maxlength="120"></label>
<label>${esc(t('your_comment'))}<textarea name="body" rows="4" required minlength="3" maxlength="2000"></textarea></label>
<button class="btn">${esc(t('send_comment'))}</button></form></section>`;
}

// ---------------- LISTING (category / tag / author / search) ----------------
function listing(ctx, { head, items, pagerHtml, filters = '' }) {
  return `<div class="w">${head || ''}${filters}${items.length ? `<div class="grid">${items.map((a) => C.card(ctx, a)).join('')}</div>` : `<p class="empty">${esc(ctx.t('no_results'))}</p>`}${pagerHtml || ''}</div>`;
}
function categoryHead(ctx, cat, featured) {
  return `<div class="cat-hd"><h1>${esc(cat.name)}</h1>${cat.description ? `<p>${esc(cat.description)}</p>` : ''}</div>${featured ? `<div class="hero" style="grid-template-columns:1fr">${C.hero(ctx, featured, true)}</div>` : ''}`;
}
function searchFilters(ctx, f) {
  const { lang, t } = ctx;
  return `<form class="filters" method="get" action="/${lang}/search" role="search">
<label>${esc(t('search'))}<input name="q" value="${esc(f.q)}" maxlength="100"></label>
<label>${esc(t('category'))}<select name="category"><option value="">${esc(t('all_categories'))}</option>${ctx.cats.map((c) => `<option value="${c.id}" ${+f.category === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
<label>${esc(t('from_date'))}<input type="date" name="from" value="${esc(f.from)}"></label>
<label>${esc(t('to_date'))}<input type="date" name="to" value="${esc(f.to)}"></label>
<button class="btn">${esc(t('filter'))}</button></form>`;
}

function authorPage(ctx, au, items, pagerHtml) {
  const { lang, t } = ctx;
  const name = lang === 'ar' ? au.name_ar || au.name_fr : au.name_fr || au.name_ar;
  const bio = lang === 'ar' ? au.bio_ar || au.bio_fr : au.bio_fr || au.bio_ar;
  const head = `<div class="cat-hd" style="display:flex;gap:16px;align-items:center"><div class="avatar" style="width:72px;height:72px;font-size:28px">${au.avatar ? `<img src="/uploads/${esc(au.avatar)}" alt="">` : esc(name.slice(0, 1))}</div><div><h1>${esc(name)}</h1><p>${esc(t('journalist'))}</p>${bio ? `<p>${esc(bio)}</p>` : ''}</div></div><div class="sh"><h2>${esc(t('articles_by'))}</h2></div>`;
  return listing(ctx, { head, items, pagerHtml });
}

function notAvailable(ctx, a, otherLang, otherSlug) {
  const { t } = ctx;
  return `<div class="w"><div class="notice" role="alert" style="max-width:720px;margin:40px auto"><h1 style="margin:0 0 8px;font-size:22px">${esc(t('not_available_title'))}</h1><p>${esc(t('not_available_body'))}</p><a class="btn" href="/${otherLang}/article/${a.id}-${encodeURIComponent(otherSlug)}" hreflang="${otherLang}">${esc(t('read_in'))}</a> <a class="btn gh" href="/${ctx.lang}">${esc(t('back_home'))}</a></div></div>`;
}
const notFound = (ctx) => `<div class="w"><div class="empty"><h1>404</h1><h2>${esc(ctx.t('not_found'))}</h2><p>${esc(ctx.t('not_found_body'))}</p><a class="btn" href="/${ctx.lang}">${esc(ctx.t('back_home'))}</a></div></div>`;
const serverError = (ctx) => `<div class="w"><div class="empty"><h1>500</h1><h2>${esc(ctx.t('error'))}</h2><a class="btn" href="/${ctx.lang}">${esc(ctx.t('back_home'))}</a></div></div>`;

module.exports = { home, article, listing, categoryHead, searchFilters, authorPage, notAvailable, notFound, serverError };
