'use strict';
// File storage for uploaded media.
//   Cloudflare R2 (S3-compatible API) when R2_* variables are set: production / Vercel.
//   Local folder (UPLOAD_DIR) otherwise: local development without any account.
// Pages always link to /uploads/<file>; with R2 that address redirects to the bucket's public URL.
const fs = require('fs');
const path = require('path');
const express = require('express');
const { AwsClient } = require('aws4fetch');
const config = require('../config');

const r2 = config.r2;
const useR2 = !!(r2.accessKeyId && r2.secretAccessKey && r2.bucket && r2.endpoint);
if (!useR2) { try { fs.mkdirSync(config.uploadDir, { recursive: true }); } catch { /* read-only file system */ } }
if (useR2 && !r2.publicUrl) console.warn('[storage] R2_PUBLIC_URL is not set: uploaded files cannot be shown to visitors.');

let client = null;
const aws = () => (client ||= new AwsClient({ accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey, service: 's3', region: 'auto' }));
const key = (name) => `uploads/${path.basename(name)}`;
const objectUrl = (name) => `${r2.endpoint}/${r2.bucket}/${key(name)}`;
const publicUrl = (name) => `${r2.publicUrl}/${key(name)}`;

async function put(name, buffer, contentType) {
  if (!useR2) return fs.promises.writeFile(path.join(config.uploadDir, path.basename(name)), buffer);
  const res = await aws().fetch(objectUrl(name), {
    method: 'PUT', body: buffer,
    headers: { 'content-type': contentType, 'cache-control': 'public, max-age=31536000, immutable' },
  });
  if (!res.ok) throw new Error(`R2 upload failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
}
async function remove(name) {
  try {
    if (!useR2) return await fs.promises.unlink(path.join(config.uploadDir, path.basename(name)));
    const res = await aws().fetch(objectUrl(name), { method: 'DELETE' });
    if (!res.ok && res.status !== 404) console.error(`[storage] R2 delete failed (${res.status})`);
  } catch { /* already gone */ }
}
// express handler for /uploads/*
function serve() {
  if (!useR2) return express.static(config.uploadDir, { maxAge: '30d', immutable: true, index: false, dotfiles: 'deny', setHeaders: (res) => res.set('X-Content-Type-Options', 'nosniff') });
  const r = express.Router();
  r.get('/:file', (req, res) => {
    const f = path.basename(req.params.file);
    if (!/^[\w.-]+$/.test(f)) return res.status(404).end();
    res.set('Cache-Control', 'public, max-age=31536000, immutable').redirect(302, publicUrl(f));
  });
  return r;
}
// origin the CSP must allow for images / videos
const origin = () => (useR2 && r2.publicUrl ? new URL(r2.publicUrl).origin : '');

module.exports = { put, remove, serve, origin, useR2 };
