'use strict';
// Test harness: a throw-away in-memory PostgreSQL (PGlite, served over the Postgres wire protocol so the real
// `postgres` driver is used) and a small local stand-in for the Vercel Blob API.
// Nothing here talks to a real Neon database or Vercel account.
const http = require('http');

async function startDatabase({ maxConnections = 1 } = {}) {
  const { PGlite } = await import('@electric-sql/pglite');
  const { PGLiteSocketServer } = await import('@electric-sql/pglite-socket');
  const pg = await PGlite.create();
  const server = new PGLiteSocketServer({ db: pg, port: 0, host: '127.0.0.1', maxConnections });
  await server.start();
  const port = Number(server.getServerConn().split(':').pop());
  return { url: `postgres://postgres:postgres@127.0.0.1:${port}/postgres`, pg, stop: async () => { await server.stop(); await pg.close(); } };
}

// Minimal Vercel Blob API stand-in (the @vercel/blob SDK is pointed at it with VERCEL_BLOB_API_URL):
// PUT /?pathname=...  (upload), POST /delete {urls}, and GET /public/<pathname> playing the public store URL.
function startFakeBlob() {
  const objects = new Map();   // pathname -> { body, type, cacheMaxAge }
  let base = '';
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const url = new URL(req.url, 'http://x');
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'GET' && url.pathname.startsWith('/public/')) {
      const o = objects.get(decodeURIComponent(url.pathname.slice(8)));
      if (!o) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': o.type }); return res.end(o.body);
    }
    if (req.headers.authorization !== 'Bearer vercel_blob_rw_teststore_secret') return json(403, { error: { code: 'forbidden', message: 'bad token' } });
    if (req.method === 'PUT' && url.pathname === '/') {
      const pathname = url.searchParams.get('pathname');
      objects.set(pathname, { body: Buffer.concat(chunks), type: req.headers['x-content-type'] || req.headers['content-type'], cacheMaxAge: req.headers['x-cache-control-max-age'] });
      const u = `${base}/public/${pathname}`;
      return json(200, { url: u, downloadUrl: u + '?download=1', pathname, contentType: req.headers['x-content-type'], contentDisposition: 'inline' });
    }
    if (req.method === 'POST' && url.pathname === '/delete') {
      const { urls = [] } = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      for (const u of urls) objects.delete(decodeURIComponent(new URL(u).pathname.replace(/^\/public\//, '')));
      return json(200, {});
    }
    json(404, { error: { code: 'not_found', message: url.pathname } });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve({ url: base, objects, stop: () => new Promise((r) => server.close(r)) });
  }));
}

// Start both, point the application at them, then load the app.
async function boot() {
  const database = await startDatabase();
  const blob = await startFakeBlob();
  Object.assign(process.env, {
    DATABASE_URL: database.url + '?sslmode=require&channel_binding=require', DB_POOL_MAX: '1', SITE_URL: 'http://test.local', NODE_ENV: 'test',
    BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_teststore_secret', VERCEL_BLOB_API_URL: blob.url, BLOB_PUBLIC_URL: blob.url + '/public',
  });
  const db = require('../src/db');
  const { createApp, ready } = require('../src/server');
  await ready();
  const server = await new Promise((r) => { const s = createApp().listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = async () => { server.close(); await db.close(); await blob.stop(); await database.stop(); };
  return { db, base, blob, database, stop };
}

// Cookie-keeping HTTP client
class Client {
  constructor(base, password) { this.base = base; this.password = password; this.jar = {}; }
  async req(p, opt = {}) {
    const headers = { cookie: Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(opt.headers || {}) };
    const r = await fetch(this.base + p, { redirect: 'manual', ...opt, headers });
    for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar[kv.slice(0, i)] = kv.slice(i + 1); }
    r.text_ = await r.text();
    return r;
  }
  get(p) { return this.req(p); }
  post(p, body) { return this.req(p, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() }); }
  async login(u, password = this.password) {
    const r = await this.get('/admin/login');
    const lc = r.text_.match(/name="lc" value="([^"]+)"/)[1];
    const res = await this.post('/admin/login', { identifier: u, password, lc });
    this.csrf = (await this.get('/admin')).text_.match(/data-csrf="([^"]+)"/)?.[1];
    return res;
  }
  p(path, body) { return this.post(path, { _csrf: this.csrf, ...body }); }
}

// Create a staff account the same way the CLI does
async function createStaff(db, username, role, password) {
  const auth = require('../src/lib/auth');
  const id = (await db.prepare('INSERT INTO users (username, email, password_hash, name_ar) VALUES (?,?,?,?)').run(username, `${username}@test.local`, auth.hashPassword(password), username)).lastInsertRowid;
  await db.prepare('INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE key = ?').run(id, role);
  return id;
}

module.exports = { boot, Client, createStaff, startDatabase, startFakeBlob };
