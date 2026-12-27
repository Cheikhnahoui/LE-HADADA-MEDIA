'use strict';
// File storage for uploaded media.
//   On Vercel: the database (media_files), served by this app with long CDN caching, so a file is read from the
//   database about once per region and deployment.
//   Local folder (UPLOAD_DIR) otherwise: local development without any account.
// Vercel Blob is only an old source: files uploaded there before are copied to the database the first time they are
// asked for. While Blob is suspended the site's default cover is shown in place of a missing image.
const fs = require('fs');
const path = require('path');
const express = require('express');
const config = require('../config');
const db = require('../db');

const hasBlob = !!(config.blobToken || config.blobStoreId);
const useDb = config.isVercel || hasBlob;
const MIME = { webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm' };
const DEFAULT_COVER = path.join(config.root, 'public/img/default-cover.jpg');
const BLOB_TIMEOUT_MS = 8000;
if (!useDb) { try { fs.mkdirSync(config.uploadDir, { recursive: true }); } catch { /* read-only file system */ } }

function blobBase() {
  if (config.blobBaseUrl) return config.blobBaseUrl;
  // token format: vercel_blob_rw_<storeId>_<secret>
  const m = /^vercel_blob_rw_([a-z0-9]+)_/i.exec(config.blobToken);
  const id = m ? m[1] : config.blobStoreId;
  return id ? `https://${id.toLowerCase()}.public.blob.vercel-storage.com` : '';
}
const auth = () => (config.blobToken ? { token: config.blobToken } : {});

const saveToDb = (name, buffer, mime) => db.prepare('INSERT INTO media_files (name, mime, data) VALUES (?,?,?) ON CONFLICT(name) DO UPDATE SET mime = excluded.mime, data = excluded.data').run(name, mime, buffer);

async function put(name, buffer, contentType) {
  if (useDb) await saveToDb(name, buffer, contentType);
  else await fs.promises.writeFile(path.join(config.uploadDir, path.basename(name)), buffer);
}
async function remove(name) {
  if (!useDb) { await fs.promises.unlink(path.join(config.uploadDir, path.basename(name))).catch(() => { /* already gone */ }); return; }
  await db.prepare('DELETE FROM media_files WHERE name = ?').run(name);
  if (hasBlob) {
    try { const { del } = require('@vercel/blob'); await del(`${blobBase()}/uploads/${name}`, auth()); } catch { /* already gone, or Blob is suspended */ }
  }
}

// Copy one old file from Vercel Blob to the database. null when Blob does not give it.
async function importFromBlob(name) {
  if (!blobBase()) return null;
  try {
    const r = await fetch(`${blobBase()}/uploads/${name}`, { signal: AbortSignal.timeout(BLOB_TIMEOUT_MS) });
    if (!r.ok) return null;
    const file = { mime: MIME[name.split('.').pop()], data: Buffer.from(await r.arrayBuffer()) };
    await saveToDb(name, file.data, file.mime);
    return file;
  } catch (e) { console.error('[media] import from Blob failed:', name, e.message); return null; }
}

function sendFile(req, res, file) {
  res.set({ 'Content-Type': file.mime, 'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes' });
  const ranges = req.range(file.data.length); // Safari plays a video only when byte ranges work
  if (ranges === -1) return res.status(416).set('Content-Range', `bytes */${file.data.length}`).end();
  if (Array.isArray(ranges) && ranges.type === 'bytes' && ranges.length === 1) {
    const { start, end } = ranges[0];
    return res.status(206).set('Content-Range', `bytes ${start}-${end}/${file.data.length}`).end(file.data.subarray(start, end + 1));
  }
  res.set('Content-Length', String(file.data.length)).end(file.data);
}

// express handler for /media-files/* and /uploads/*
function serve(ready) {
  if (!useDb) return express.static(config.uploadDir, { maxAge: '30d', immutable: true, index: false, dotfiles: 'deny', setHeaders: (res) => res.set('X-Content-Type-Options', 'nosniff') });
  const r = express.Router();
  r.get('/:file', async (req, res) => {
    const name = req.params.file;
    if (!/^[\w-]+\.(webp|gif|mp4|webm)$/.test(name)) return res.status(404).end();
    await ready();
    const row = await db.prepare('SELECT mime, data FROM media_files WHERE name = ?').get(name);
    if (row) return sendFile(req, res, { mime: row.mime, data: Buffer.from(row.data) });
    // only names the site knows are looked up in Blob, so invented addresses cannot use up its quota
    const known = await db.prepare('SELECT 1 AS ok FROM media WHERE file = @n OR thumb = @n OR medium = @n').get({ n: name });
    if (!known) return res.status(404).end();
    const old = await importFromBlob(name);
    if (old) return sendFile(req, res, old);
    res.set('Cache-Control', 'public, max-age=300, s-maxage=3600');
    if (!MIME[name.split('.').pop()].startsWith('image/')) return res.status(404).end();
    res.sendFile(DEFAULT_COVER, { cacheControl: false });
  });
  return r;
}

// Browsers that visited before still remember a permanent redirect from /uploads/x to Vercel Blob. Pages therefore
// point to /media-files/x; the database keeps /uploads/x, which also still works.
const publicUrls = (html) => html.replace(/\/uploads\/(?=[\w-]+\.(?:webp|gif|mp4|webm)\b)/g, '/media-files/');

module.exports = { put, remove, serve, publicUrls };
