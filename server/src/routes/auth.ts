import { Router, type Request, type Response, type NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { db } from '../db.js';
import { decrypt, encrypt, hashApiKey } from '../crypto.js';
import { createAuthSession, consumeAuthSession } from '../orchestrator/sessions.js';
import { ensureWrapperApiKey, getStatuses, setStatus } from '../orchestrator/index.js';
import { providers } from '../providers/index.js';
import { initiateGoogleAuthorization } from '../providers/google/auth.js';
import { CallbackError } from '../providers/openrouter/auth.js';
import { PuterError, verifyPuterToken } from '../providers/puter/client.js';
import type { ProviderId } from '../providers/types.js';

export const auth = Router();
const cookieOpts = { httpOnly: true, sameSite: 'lax' as const, secure: config.prod, signed: true, maxAge: 7 * 864e5 };
export const uid = (req: Request): string | undefined => req.signedCookies?.uid;
const userExists = (userId: string | undefined): userId is string =>
  !!userId && !!db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId);
export const needUser = (req: Request, res: Response, next: NextFunction) => {
  const userId = uid(req);
  if (userExists(userId)) return next();
  if (userId) res.clearCookie('uid');
  return res.status(401).json({ error: 'unauthenticated' });
};
export const needApiUser = (req: Request, res: Response, next: NextFunction) => {
  const authorization = req.get('authorization');
  if (authorization !== undefined) {
    const token = /^Bearer (uai_[A-Za-z0-9_-]+)$/.exec(authorization)?.[1];
    const keyRow = token
      ? db.prepare('SELECT user_id FROM wrapper_api_keys WHERE key_hash=?').get(hashApiKey(token)) as { user_id: string } | undefined
      : undefined;
    if (userExists(keyRow?.user_id)) {
      res.locals.userId = keyRow.user_id;
      return next();
    }
    return res.status(401).json({ error: 'invalid_api_key' });
  }
  const userId = uid(req);
  if (userExists(userId)) {
    res.locals.userId = userId;
    return next();
  }
  if (userId) res.clearCookie('uid');
  return res.status(401).json({ error: 'unauthenticated' });
};
const needUserRedirect = (req: Request, res: Response, next: NextFunction) => {
  const userId = uid(req);
  if (userExists(userId)) return next();
  if (userId) res.clearCookie('uid');
  return res.redirect(`${config.appUrl}/?error=signin_required`);
};
// Keep cookie-authenticated state changes same-origin; allow the API-key chat endpoint from configured web origins.
export const sameOrigin = (req: Request, res: Response, next: NextFunction) => {
  const origin = req.get('Origin');
  if (req.method !== 'POST' || !origin || origin === config.appOrigin || (!config.prod && config.corsOrigins.has(origin))) return next();
  const isAllowedApiRequest = req.path === '/api/chat/completions'
    && config.corsOrigins.has(origin)
    && /^Bearer uai_[A-Za-z0-9_-]+$/.test(req.get('Authorization') ?? '');
  return isAllowedApiRequest ? next() : res.status(403).json({ error: 'bad_origin' });
};
const adapter = (id: string) => (id in providers ? providers[id as ProviderId] : undefined);

auth.post('/start', async (req, res) => {
  const userId = uid(req);
  if (!userExists(userId)) {
    if (userId) res.clearCookie('uid');
    return res.json({ redirectUrl: '/api/auth/google/start' });
  }
  return res.json({ redirectUrl: '/?tab=providers' });
});
auth.post('/skip/:provider', needUser, async (req, res) => {
  const userId = uid(req)!;
  const a = adapter(req.params.provider);
  const cloudflare = (await getStatuses(userId)).find((p) => p.id === 'cloudflare');
  if (a?.id !== 'cloudflare' || !a.verified || !cloudflare?.accountOptions?.length) {
    return res.status(409).json({ error: 'provider_not_skippable' });
  }
  db.prepare('DELETE FROM cloudflare_pending_connections WHERE user_id=?').run(userId);
  const existing = db.prepare('SELECT encrypted_access_token FROM provider_connections WHERE user_id=? AND provider=?')
    .get(userId, a.id) as { encrypted_access_token: string | null } | undefined;
  if (!existing?.encrypted_access_token) await setStatus(userId, a.id, 'SKIPPED');
  res.json({ redirectUrl: '/?tab=providers' });
});

// --- Google sign-in. ---
auth.get('/google/start', async (_req, res) => res.redirect((await initiateGoogleAuthorization(null)).redirectUrl));
auth.get('/google/callback', async (req, res) => {
  try {
    const { code, state } = req.query as Record<string, string | undefined>;
    if (!state) throw new Error('state');
    const s = await consumeAuthSession(state, 'google');
    if (!s) throw new Error('state');
    if (!code) {
      return res.redirect(`${config.appUrl}/?error=cancelled`);
    }
    const t = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({
      code, client_id: config.googleId, client_secret: config.googleSecret,
      redirect_uri: `${config.appUrl}/api/auth/google/callback`, grant_type: 'authorization_code', code_verifier: s.pkce_verifier }) });
    if (!t.ok) throw new Error('exchange');
    const token = await t.json() as { id_token?: string };
    // id_token arrives directly from Google's token endpoint over TLS, so decoding the payload is permitted by OIDC Core 3.1.3.7.
    if (!token.id_token) throw new Error('identity_token');
    const claims = JSON.parse(Buffer.from(token.id_token.split('.')[1], 'base64url').toString());
    if (!claims.email || claims.email_verified !== true) throw new Error('email');
    const user = s.user_id
      ? db.prepare('SELECT id,email FROM users WHERE id=?').get(s.user_id) as { id: string; email: string } | undefined
      : db.prepare(`INSERT INTO users (id,email) VALUES (?,?) ON CONFLICT (email)
          DO UPDATE SET email=excluded.email RETURNING id,email`).get(randomUUID(), claims.email) as { id: string; email: string };
    if (!user || user.email.toLowerCase() !== claims.email.toLowerCase()) throw new Error('identity_mismatch');
    ensureWrapperApiKey(user.id);
    if (providers.cloudflare.verified) {
      db.prepare(`DELETE FROM provider_connections
        WHERE user_id=? AND provider='cloudflare' AND connection_status='SKIPPED'`).run(user.id);
    }
    res.cookie('uid', user.id, cookieOpts).redirect(`${config.appUrl}/?tab=providers`);
  } catch {
    res.redirect(`${config.appUrl}/?error=failed`);
  }
});

auth.get('/status', needUser, async (req, res) => res.json(await getStatuses(uid(req)!)));
auth.get('/api-key', needUser, (req, res) => {
  const row = db.prepare('SELECT created_at,key_encrypted FROM wrapper_api_keys WHERE user_id=?')
    .get(uid(req)!) as { created_at: string; key_encrypted: string | null } | undefined;
  res.json({ createdAt: row?.created_at ?? null, apiKey: row?.key_encrypted ? decrypt(row.key_encrypted) : null });
});
auth.post('/puter/connect', needUser, async (req, res) => {
  const token = req.body?.token;
  if (typeof token !== 'string' || !token || token.length > 10_000) {
    return res.status(400).json({ error: 'invalid_puter_token' });
  }
  try {
    const username = await verifyPuterToken(token);
    await setStatus(uid(req)!, 'puter', 'CONNECTED', { account: username, enc: encrypt(token) });
    res.json({ ok: true });
  } catch (error) {
    const status = error instanceof PuterError && error.status >= 400 && error.status < 600 ? error.status : 502;
    const message = error instanceof Error ? error.message : 'Could not verify Puter authorization.';
    res.status(status).json({ error: 'puter_link_failed', message });
  }
});
auth.post('/retry/:provider', needUser, async (req, res) => {
  const a = adapter(req.params.provider);
  if (!a?.verified) return res.status(409).json({ error: 'provider_unavailable' });
  res.json({ redirectUrl: `/api/auth/${a.id}/start` });
});
auth.post('/cloudflare/select-account', needUser, async (req, res) => {
  const userId = uid(req)!;
  const accountId = req.body?.accountId;
  if (typeof accountId !== 'string' || !/^[a-f\d]{32}$/i.test(accountId)) {
    return res.status(400).json({ error: 'invalid_account_selection' });
  }
  const pending = db.prepare(`SELECT encrypted_access_token, encrypted_refresh_token, accounts_json, token_expiry FROM cloudflare_pending_connections
    WHERE user_id=? AND expires_at>?`).get(userId, new Date().toISOString()) as
      { encrypted_access_token: string; encrypted_refresh_token: string | null; accounts_json: string; token_expiry: string | null } | undefined;
  if (!pending) return res.status(409).json({ error: 'account_selection_expired' });
  const accounts = JSON.parse(pending.accounts_json) as { id: string; name: string }[];
  if (!accounts.some((account) => account.id === accountId)) {
    return res.status(400).json({ error: 'invalid_account_selection' });
  }
  await setStatus(userId, 'cloudflare', 'CONNECTED', {
    account: accountId, enc: pending.encrypted_access_token,
    refreshEnc: pending.encrypted_refresh_token,
    exp: pending.token_expiry ? new Date(pending.token_expiry) : undefined,
  });
  db.prepare('DELETE FROM cloudflare_pending_connections WHERE user_id=?').run(userId);
  res.json({ redirectUrl: '/?tab=providers' });
});
auth.post('/disconnect/:provider', needUser, async (req, res) => {
  const a = adapter(req.params.provider);
  if (!a) return res.status(404).end();
  if (a.id === 'cloudflare') db.prepare('DELETE FROM cloudflare_pending_connections WHERE user_id=?').run(uid(req)!);
  await setStatus(uid(req)!, a.id, 'NOT_CONNECTED'); // clears the stored credential
  res.json({ ok: true });
});
auth.post('/logout', (_req, res) => res.clearCookie('uid').json({ ok: true }));

// --- Generic provider start/callback via the adapter registry (declared after fixed routes) ---
auth.get('/:provider/start', needUserRedirect, async (req, res) => {
  const a = adapter(req.params.provider);
  if (!a?.verified || !a.initiateAuthorization) return res.redirect(`${config.appUrl}/?error=unavailable`);
  const userId = uid(req)!;
  if (a.id === 'cloudflare') db.prepare('DELETE FROM cloudflare_pending_connections WHERE user_id=?').run(userId);
  const existing = db.prepare('SELECT encrypted_access_token FROM provider_connections WHERE user_id=? AND provider=?')
    .get(userId, a.id) as { encrypted_access_token: string | null } | undefined;
  if (!existing?.encrypted_access_token) await setStatus(userId, a.id, 'AUTHORIZING');
  res.redirect((await a.initiateAuthorization(userId)).redirectUrl);
});
auth.get('/:provider/callback', async (req, res) => {
  const a = adapter(req.params.provider);
  if (!a?.verified || !a.handleCallback) return res.redirect(`${config.appUrl}/?error=unavailable`);
  try {
    const r = await a.handleCallback(req.query as Record<string, string>);
    if (r.userId !== uid(req)) throw new CallbackError('session_mismatch', r.userId);
    if (r.accountOptions) {
      db.prepare(`INSERT INTO cloudflare_pending_connections (user_id,encrypted_access_token,encrypted_refresh_token,accounts_json,token_expiry,expires_at)
        VALUES (?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET
        encrypted_access_token=excluded.encrypted_access_token,
        encrypted_refresh_token=excluded.encrypted_refresh_token,
        accounts_json=excluded.accounts_json,
        token_expiry=excluded.token_expiry,
        expires_at=excluded.expires_at`)
        .run(r.userId, encrypt(r.credential), r.refreshToken ? encrypt(r.refreshToken) : null,
          JSON.stringify(r.accountOptions), r.expiresAt?.toISOString() ?? null,
          new Date(Date.now() + 10 * 60 * 1000).toISOString());
      const existing = db.prepare('SELECT encrypted_access_token FROM provider_connections WHERE user_id=? AND provider=?')
        .get(r.userId, a.id) as { encrypted_access_token: string | null } | undefined;
      if (!existing?.encrypted_access_token) await setStatus(r.userId, a.id, 'AUTHORIZING', { err: 'choose_account' });
      return res.redirect(a.id === 'cloudflare' ? `${config.appUrl}/?connecting=cloudflare` : `${config.appUrl}/?tab=providers`);
    }
    if (a.id === 'cloudflare') db.prepare('DELETE FROM cloudflare_pending_connections WHERE user_id=?').run(r.userId);
    await setStatus(r.userId, a.id, 'CONNECTED', {
      account: r.accountId, enc: encrypt(r.credential),
      refreshEnc: r.refreshToken ? encrypt(r.refreshToken) : undefined, exp: r.expiresAt,
    });
    res.redirect(`${config.appUrl}/?tab=providers`);
  } catch (e) {
    const code = e instanceof CallbackError ? e.code : 'failed';
    const userId = e instanceof CallbackError ? e.userId : undefined;
    if (userId) {
      const existing = db.prepare('SELECT encrypted_access_token FROM provider_connections WHERE user_id=? AND provider=?')
        .get(userId, a.id) as { encrypted_access_token: string | null } | undefined;
      if (!existing?.encrypted_access_token) {
        await setStatus(userId, a.id, a.id === 'cloudflare' ? 'SKIPPED' : code === 'cancelled' ? 'NOT_CONNECTED' : 'FAILED', { err: code });
      }
    } else if (a.id === 'cloudflare' && uid(req)) {
      const current = db.prepare('SELECT connection_status, encrypted_access_token FROM provider_connections WHERE user_id=? AND provider=?')
        .get(uid(req), a.id) as { connection_status: string; encrypted_access_token: string | null } | undefined;
      if (current?.connection_status === 'AUTHORIZING' && !current.encrypted_access_token) {
        await setStatus(uid(req)!, a.id, 'SKIPPED', { err: code });
      }
    }
    const error = code === 'cancelled' ? 'cancelled'
      : a.id === 'cloudflare' && (code === 'authorization_failed' || code.startsWith('oauth_')) ? code
        : 'failed';
    res.redirect(`${config.appUrl}/?tab=providers&error=${error}`);
  }
});
