import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const req = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Missing env var ${k}`); return v; };
const serverDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sqlitePath = process.env.SQLITE_PATH ?? 'data/unified-ai.sqlite';
const appUrl = req('APP_URL').replace(/\/$/, '');
const parseOrigin = (value: string): string => {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error(`Invalid CORS origin: ${value}`);
  }
  return url.origin;
};
const appOrigin = parseOrigin(appUrl);
const corsOrigins = new Set([
  appOrigin,
  ...(process.env.CORS_ORIGINS ?? '').split(',').map((origin) => origin.trim()).filter(Boolean).map(parseOrigin),
]);
if (process.env.NODE_ENV !== 'production') {
  corsOrigins.add('http://127.0.0.1:3000');
  corsOrigins.add('http://localhost:3000');
}
export const config = {
  prod: process.env.NODE_ENV === 'production',
  port: Number(process.env.PORT ?? 4000),
  appUrl,
  appOrigin,
  corsOrigins,
  sqlitePath: sqlitePath === ':memory:' ? sqlitePath : resolve(serverDir, sqlitePath),
  cookieSecret: req('COOKIE_SECRET'),
  encKey: Buffer.from(req('CREDENTIAL_ENCRYPTION_KEY'), 'base64'),
  googleId: req('GOOGLE_CLIENT_ID'),
  googleSecret: req('GOOGLE_CLIENT_SECRET'),
};
if (config.encKey.length !== 32) throw new Error('CREDENTIAL_ENCRYPTION_KEY must decode to 32 bytes');
