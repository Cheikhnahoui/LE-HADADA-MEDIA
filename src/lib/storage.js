'use strict';
// File storage for uploaded media.
//   Vercel Blob (public store) when BLOB_READ_WRITE_TOKEN or BLOB_STORE_ID is set: production / Vercel.
//   (BLOB_STORE_ID alone: the library authenticates with the deployment's OIDC token.)
//   Local folder (UPLOAD_DIR) otherwise: local development without any account.
// Pages always link to /uploads/<file>; with Blob that address redirects to the store's public URL.
const fs = require('fs');
const path = require('path');
const express = require('express');
const config = require('../config');

const useBlob = !!(config.blobToken || config.blobStoreId);
if (!useBlob) { try { fs.mkdirSync(config.uploadDir, { recursive: true }); } catch { /* read-only file system */ } }

function blobBase() {
  if (config.blobBaseUrl) return config.blobBaseUrl;
  // token format: vercel_blob_rw_<storeId>_<secret>
  const m = /^vercel_blob_rw_([a-z0-9]+)_/i.exec(config.blobToken);
  const id = m ? m[1] : config.blobStoreId;
  return id ? `https://${id.toLowerCase()}.public.blob.vercel-storage.com` : '';
}
const key = (name) => `uploads/${path.basename(name)}`;
const publicUrl = (name) => `${blobBase()}/${key(name)}`;
const auth = () => (config.blobToken ? { token: config.blobToken } : {});

async function put(name, buffer, contentType) {
  if (!useBlob) return fs.promises.writeFile(path.join(config.uploadDir, path.basename(name)), buffer);
  const { put: blobPut } = require('@vercel/blob');
  await blobPut(key(name), buffer, { access: 'public', ...auth(), contentType, addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: 31536000 });
}
async function remove(name) {
  try {
    if (!useBlob) return await fs.promises.unlink(path.join(config.uploadDir, path.basename(name)));
    const { del } = require('@vercel/blob');
    await del(publicUrl(name), auth());
  } catch { /* already gone */ }
}
// express handler for /uploads/*
function serve() {
  if (!useBlob) return express.static(config.uploadDir, { maxAge: '30d', immutable: true, index: false, dotfiles: 'deny', setHeaders: (res) => res.set('X-Content-Type-Options', 'nosniff') });
  const r = express.Router();
  r.get('/:file', (req, res) => {
    const f = path.basename(req.params.file);
    if (!/^[\w.-]+$/.test(f)) return res.status(404).end();
    res.set('Cache-Control', 'public, max-age=31536000, immutable').redirect(302, publicUrl(f));
  });
  return r;
}
// origin the CSP must allow for images / videos
const origin = () => (useBlob && blobBase() ? new URL(blobBase()).origin : '');

module.exports = { put, remove, serve, origin, useBlob };
