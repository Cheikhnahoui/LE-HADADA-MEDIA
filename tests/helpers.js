'use strict';
// Test harness: a throw-away in-memory PostgreSQL (PGlite, served over the Postgres wire protocol so the real
// `postgres` driver is used) and a small local stand-in for the Cloudflare R2 (S3) API.
// Nothing here talks to a real Neon database or Cloudflare account.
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

// Minimal Cloudflare R2 (S3 API) stand-in: PUT / DELETE /<bucket>/<key>, and the public URL GET /public/<key>.
// Checks that every write is signed (AWS Signature V4 header) like R2 requires.
function startFakeR2() {
  const objects = new Map();   // "<bucket>/<key>" -> { body, type, cache }
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (req.method === 'GET' && p.startsWith('/public/')) {
      const o = [...objects.entries()].find(([k]) => k.endsWith('/' + p.slice(8)));
      if (!o) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': o[1].type }); return res.end(o[1].body);
    }
    if (!/^AWS4-HMAC-SHA256 Credential=test-key\//.test(req.headers.authorization || '')) { res.writeHead(403); return res.end('<Error><Code>AccessDenied</Code></Error>'); }
    const k = p.slice(1);
    if (req.method === 'PUT') { objects.set(k, { body: Buffer.concat(chunks), type: req.headers['content-type'], cache: req.headers['cache-control'] }); res.writeHead(200); return res.end(); }
    if (req.method === 'DELETE') { objects.delete(k); res.writeHead(204); return res.end(); }
    res.writeHead(405); res.end();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}`, objects, stop: () => new Promise((r) => server.close(r)),
  })));
}

// Start both, point the application at them, then load the app.
async function boot() {
  const database = await startDatabase();
  const r2 = await startFakeR2();
  Object.assign(process.env, {
    DATABASE_URL: database.url + '?sslmode=require&channel_binding=require', DB_POOL_MAX: '1', SITE_URL: 'http://test.local', NODE_ENV: 'test',
    R2_ENDPOINT: r2.url, R2_ACCESS_KEY_ID: 'test-key', R2_SECRET_ACCESS_KEY: 'test-secret', R2_BUCKET: 'lehadada', R2_PUBLIC_URL: r2.url + '/public',
  });
  const db = require('../src/db');
  const { createApp, ready } = require('../src/server');
  await ready();
  const server = await new Promise((r) => { const s = createApp().listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = async () => { server.close(); await db.close(); await r2.stop(); await database.stop(); };
  return { db, base, r2, database, stop };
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

module.exports = { boot, Client, createStaff, startDatabase, startFakeR2 };
