import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.js';

if (config.sqlitePath !== ':memory:') mkdirSync(dirname(config.sqlitePath), { recursive: true });

export const db = new Database(config.sqlitePath);
db.pragma('foreign_keys = ON');

export function initDb() {
  db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS provider_connections (
  id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider text NOT NULL, provider_account_id text, encrypted_access_token text, encrypted_refresh_token text,
  token_expiry TEXT, connection_status TEXT NOT NULL DEFAULT 'NOT_CONNECTED', last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), UNIQUE (user_id, provider));
CREATE TABLE IF NOT EXISTS auth_sessions (
  id INTEGER PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  state TEXT UNIQUE NOT NULL, provider TEXT NOT NULL, pkce_verifier TEXT, status TEXT NOT NULL DEFAULT 'PENDING',
  expires_at TEXT NOT NULL);`);
  db.exec(`CREATE TABLE IF NOT EXISTS wrapper_api_keys (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    key_hash TEXT NOT NULL UNIQUE,
    key_encrypted TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );`);
  const apiKeyColumns = db.pragma('table_info(wrapper_api_keys)') as { name: string }[];
  if (!apiKeyColumns.some(({ name }) => name === 'key_encrypted')) {
    db.exec('ALTER TABLE wrapper_api_keys ADD COLUMN key_encrypted TEXT');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS provider_request_usage (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    openrouter_successes INTEGER NOT NULL DEFAULT 0 CHECK (openrouter_successes >= 0)
  );`);
  db.exec(`CREATE TABLE IF NOT EXISTS cloudflare_pending_connections (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    encrypted_access_token TEXT NOT NULL,
    encrypted_refresh_token TEXT,
    accounts_json TEXT NOT NULL,
    token_expiry TEXT,
    expires_at TEXT NOT NULL
  );`);
  const pendingColumns = db.pragma('table_info(cloudflare_pending_connections)') as { name: string }[];
  if (!pendingColumns.some(({ name }) => name === 'encrypted_refresh_token')) {
    db.exec('ALTER TABLE cloudflare_pending_connections ADD COLUMN encrypted_refresh_token TEXT');
  }
  db.prepare("DELETE FROM provider_connections WHERE provider='gemini'").run();
}
