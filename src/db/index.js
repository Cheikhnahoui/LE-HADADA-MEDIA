'use strict';
// Async PostgreSQL access (Neon, or any PostgreSQL). The API mirrors better-sqlite3: db.prepare(sql).get/all/run, every call returns a
// promise, and db.transaction(fn) routes all statements made inside fn to one transaction (AsyncLocalStorage).
//
// Queries are written with `?` (positional) or `@name` / `:name` (named) placeholders; they are converted to $1, $2...
// Timestamps are `timestamp(0)` columns holding UTC and are returned as plain strings ('YYYY-MM-DD HH:MM:SS'),
// bigint / numeric results (COUNT, SUM) are returned as JS numbers.
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('node:async_hooks');
const postgres = require('postgres');
const config = require('../config');

if (!config.databaseUrl) {
  throw new Error('DATABASE_URL is not set. Use the connection string of your Neon database (see README).');
}

const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(config.databaseUrl);
// Connection strings copied from Neon end with ?sslmode=require&channel_binding=require. The driver would send unknown
// query parameters to the server as settings (and fail), so they are removed here; TLS is configured below.
const dbUrl = config.databaseUrl.replace(/\?.*$/, '');
const sql = postgres(dbUrl, {
  max: config.isVercel ? 1 : config.dbPoolMax,
  prepare: false,                 // required by connection poolers (Neon pooled connection, PgBouncer)
  idle_timeout: 20,
  connect_timeout: 15,
  ssl: local || /sslmode=disable/.test(config.databaseUrl) ? false : 'require',
  onnotice: () => {},
  types: {
    // timestamp / date: keep the text value ('YYYY-MM-DD HH:MM:SS') the application works with
    stamp: { to: 1114, from: [1082, 1114, 1184], serialize: (x) => String(x), parse: (x) => x },
    // bigint / numeric (COUNT, SUM...) as numbers
    int8: { to: 20, from: [20, 1700], serialize: (x) => String(x), parse: (x) => Number(x) },
  },
});
const als = new AsyncLocalStorage();

// Convert placeholders to $n and normalise values (undefined -> null, booleans -> 0/1)
const val = (v) => (v === undefined ? null : typeof v === 'boolean' ? +v : v);
function compile(text, args) {
  if (args.length === 1 && args[0] && typeof args[0] === 'object' && !Array.isArray(args[0])) {
    const named = args[0], order = [], index = {};
    const out = text.replace(/(?<![:\w])[@:]([A-Za-z_]\w*)/g, (m, name) => {
      if (!(name in named)) return m;
      if (!(name in index)) { order.push(val(named[name])); index[name] = order.length; }
      return '$' + index[name];
    });
    return { text: out, params: order };
  }
  const flat = args.flat().map(val);
  let i = 0;
  return { text: text.replace(/\?/g, () => '$' + ++i), params: flat };
}
const conn = () => als.getStore() || sql;
const exec = (text, args) => { const q = compile(text, args); return conn().unsafe(q.text, q.params); };

function prepare(text) {
  const isInsert = /^\s*insert\b/i.test(text) && !/\breturning\b/i.test(text);
  return {
    async get(...a) { const r = await exec(text, a); return r[0] ? { ...r[0] } : undefined; },
    async all(...a) { return (await exec(text, a)).map((r) => ({ ...r })); },
    async run(...a) {
      const r = await exec(isInsert ? text + ' RETURNING *' : text, a);
      return { changes: r.count, lastInsertRowid: isInsert && r[0] && r[0].id != null ? Number(r[0].id) : 0 };
    },
  };
}

function transaction(fn) {
  return async (...args) => {
    if (als.getStore()) return fn(...args); // already inside a transaction
    return sql.begin((tx) => als.run(tx, () => fn(...args)));
  };
}
// run a multi-statement SQL script (simple protocol)
const execScript = (script) => conn().unsafe(script).simple();

// Migrations: every .sql file in ./migrations, in name order, once. An advisory lock keeps two cold starts from racing.
async function migrate(log = () => {}) {
  const dir = path.join(__dirname, 'migrations');
  const files = fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort();
  return sql.begin(async (tx) => {
    await tx.unsafe('SELECT pg_advisory_xact_lock(727274)');
    await tx.unsafe(`CREATE TABLE IF NOT EXISTS _migrations (name text PRIMARY KEY, applied_at timestamp(0) NOT NULL DEFAULT (now() AT TIME ZONE 'utc'))`);
    const done = new Set((await tx.unsafe('SELECT name FROM _migrations')).map((r) => r.name));
    let n = 0;
    for (const f of files) {
      if (done.has(f)) continue;
      await tx.unsafe(fs.readFileSync(path.join(dir, f), 'utf8')).simple();
      await tx.unsafe('INSERT INTO _migrations (name) VALUES ($1)', [f]);
      log(`applied ${f}`);
      n++;
    }
    return n;
  });
}

const close = () => sql.end({ timeout: 5 });

module.exports = { prepare, transaction, exec: execScript, migrate, close, sql };
