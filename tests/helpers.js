'use strict';
// Test harness: a throw-away in-memory PostgreSQL (PGlite, served over the Postgres wire protocol so the real
// `postgres` driver is used) and a small local stand-in for the Supabase Auth + Storage HTTP APIs.
// Nothing here talks to a real Supabase project.
const http = require('http');
const crypto = require('crypto');

async function startDatabase({ maxConnections = 1 } = {}) {
  const { PGlite } = await import('@electric-sql/pglite');
  const { PGLiteSocketServer } = await import('@electric-sql/pglite-socket');
  const pg = await PGlite.create();
  const server = new PGLiteSocketServer({ db: pg, port: 0, host: '127.0.0.1', maxConnections });
  await server.start();
  const port = Number(server.getServerConn().split(':').pop());
  return { url: `postgres://postgres:postgres@127.0.0.1:${port}/postgres`, pg, stop: async () => { await server.stop(); await pg.close(); } };
}

// Minimal Supabase stand-in: /auth/v1 (password grant + admin users) and /storage/v1 (objects)
function startFakeSupabase() {
  const users = new Map();     // email -> { id, email, password }
  const objects = new Map();   // "bucket/path" -> { body, type }
  const userJson = (u) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() });
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const json = () => { try { return JSON.parse(raw.toString('utf8') || '{}'); } catch { return {}; } };
    const send = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (p === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
      const { email, password } = json();
      const u = users.get(String(email).toLowerCase());
      if (!u || u.password !== password) return send(400, { code: 'invalid_credentials', error: 'invalid_grant', error_description: 'Invalid login credentials', msg: 'Invalid login credentials' });
      return send(200, { access_token: 'at', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'rt', user: userJson(u) });
    }
    if (p === '/auth/v1/admin/users' && req.method === 'POST') {
      const { email, password } = json();
      const k = String(email).toLowerCase();
      if (users.has(k)) return send(422, { code: 'email_exists', msg: 'A user with this email address has already been registered' });
      const u = { id: crypto.randomUUID(), email: k, password };
      users.set(k, u);
      return send(200, userJson(u));
    }
    if (p === '/auth/v1/admin/users' && req.method === 'GET') {
      return send(200, { users: [...users.values()].map(userJson), aud: 'authenticated' }, { 'x-total-count': String(users.size) });
    }
    const m = /^\/auth\/v1\/admin\/users\/([\w-]+)$/.exec(p);
    if (m && req.method === 'PUT') {
      const u = [...users.values()].find((x) => x.id === m[1]);
      if (!u) return send(404, { code: 'user_not_found', msg: 'User not found' });
      const b = json(); if (b.password) u.password = b.password;
      return send(200, userJson(u));
    }
    const pub = /^\/storage\/v1\/object\/public\/(.+)$/.exec(p);
    if (pub && req.method === 'GET') {
      const o = objects.get(decodeURIComponent(pub[1]));
      if (!o) return send(404, { error: 'not_found' });
      res.writeHead(200, { 'content-type': o.type }); return res.end(o.body);
    }
    const obj = /^\/storage\/v1\/object\/(.+)$/.exec(p);
    if (obj && (req.method === 'POST' || req.method === 'PUT')) {
      objects.set(decodeURIComponent(obj[1]), { body: raw, type: req.headers['content-type'] || 'application/octet-stream' });
      return send(200, { Key: decodeURIComponent(obj[1]), Id: crypto.randomUUID() });
    }
    if (obj && req.method === 'DELETE') {
      const { prefixes = [] } = json();
      for (const k of prefixes) objects.delete(`${obj[1]}/${k}`);
      return send(200, prefixes.map((name) => ({ name })));
    }
    send(404, { error: 'not_found', path: p });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}`, users, objects, stop: () => new Promise((r) => server.close(r)),
  })));
}

// Start both, point the application at them, then load the app.
async function boot() {
  const database = await startDatabase();
  const supa = await startFakeSupabase();
  Object.assign(process.env, {
    DATABASE_URL: database.url, DB_POOL_MAX: '1', SUPABASE_URL: supa.url, SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
    SITE_URL: 'http://test.local', NODE_ENV: 'test',
  });
  const db = require('../src/db');
  const { createApp, ready } = require('../src/server');
  await ready();
  const server = await new Promise((r) => { const s = createApp().listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = async () => { server.close(); await db.close(); await supa.stop(); await database.stop(); };
  return { db, base, supa, database, stop };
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

// Create a staff account the same way the CLI does (Supabase Auth account + users row + role)
async function createStaff(db, username, role, password) {
  const auth = require('../src/lib/auth');
  const email = `${username}@test.local`;
  const authId = await auth.createAuthAccount(email, password);
  const id = (await db.prepare('INSERT INTO users (auth_user_id, username, email, name_ar) VALUES (?,?,?,?)').run(authId, username, email, username)).lastInsertRowid;
  await db.prepare('INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE key = ?').run(id, role);
  return id;
}

module.exports = { boot, Client, createStaff, startDatabase, startFakeSupabase };
