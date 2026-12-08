'use strict';
// Supabase services used by the server: Auth (staff passwords) and Storage (uploaded media).
// Both are called with the service role key, on the server only. That key must never be sent to a browser.
const { createClient } = require('@supabase/supabase-js');
const config = require('../config');

let admin = null;
function client() {
  if (!config.supabaseUrl || !config.supabaseServiceKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (see README).');
  }
  return (admin ||= createClient(config.supabaseUrl, config.supabaseServiceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }));
}
// a throw-away client for password checks, so no session is ever kept on the shared one
const signInClient = () => createClient(config.supabaseUrl, config.supabaseServiceKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

// ---------------- Auth ----------------
// Returns the Supabase Auth user id when the password is right, null otherwise.
async function verifyPassword(email, password) {
  if (!email || !password) return null;
  client();
  const { data, error } = await signInClient().auth.signInWithPassword({ email, password });
  if (error || !data || !data.user) return null;
  return data.user.id;
}
// Creates a confirmed Auth account (staff are created by an administrator, never by self sign-up).
async function createAuthUser(email, password) {
  const { data, error } = await client().auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw new Error(`Supabase Auth: ${error.message}`);
  return data.user.id;
}
async function setPassword(authUserId, password) {
  const { error } = await client().auth.admin.updateUserById(authUserId, { password });
  if (error) throw new Error(`Supabase Auth: ${error.message}`);
}
async function findAuthUserByEmail(email) {
  const target = String(email).toLowerCase();
  for (let page = 1; page < 50; page++) {
    const { data, error } = await client().auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`Supabase Auth: ${error.message}`);
    const hit = data.users.find((u) => String(u.email || '').toLowerCase() === target);
    if (hit) return hit.id;
    if (data.users.length < 200) return null;
  }
  return null;
}

// ---------------- Storage ----------------
const objectPath = (name) => `uploads/${name}`;
function publicBase() {
  return config.supabaseUrl ? `${config.supabaseUrl}/storage/v1/object/public/${config.storageBucket}` : '';
}
const publicUrl = (name) => `${publicBase()}/${objectPath(name)}`;
const storageOrigin = () => (config.supabaseUrl ? new URL(config.supabaseUrl).origin : '');

async function upload(name, buffer, contentType) {
  const { error } = await client().storage.from(config.storageBucket)
    .upload(objectPath(name), buffer, { contentType, upsert: true, cacheControl: '31536000' });
  if (error) throw new Error(`Supabase Storage: ${error.message}`);
}
async function remove(names) {
  const list = [].concat(names).filter(Boolean).map(objectPath);
  if (!list.length) return;
  const { error } = await client().storage.from(config.storageBucket).remove(list);
  if (error) console.error('[storage] remove failed:', error.message);
}

module.exports = { client, verifyPassword, createAuthUser, setPassword, findAuthUserByEmail, upload, remove, publicUrl, storageOrigin };
