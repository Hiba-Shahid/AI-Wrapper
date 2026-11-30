import { config } from '../../config.js';
import { createAuthSession, consumeAuthSession } from '../../orchestrator/sessions.js';
import type { AccountOption } from '../types.js';
import { CallbackError } from '../openrouter/auth.js';
import { CfError } from './client.js';

// Verified against developers.cloudflare.com/fundamentals/oauth/integrate-with-cloudflare
const AUTH_URL = 'https://dash.cloudflare.com/oauth2/auth';
const TOKEN_URL = 'https://dash.cloudflare.com/oauth2/token';
export const REVOKE_URL = 'https://dash.cloudflare.com/oauth2/revoke';
const API_URL = 'https://api.cloudflare.com/client/v4';
const OAUTH_ERRORS = new Set([
  'invalid_request', 'unauthorized_client', 'access_denied', 'unsupported_response_type',
  'invalid_scope', 'server_error', 'temporarily_unavailable',
]);

/** Client config is env-only so a public client can replace the private one without code changes. */
export function cfConfig() {
  const id = process.env.CLOUDFLARE_CLIENT_ID, secret = process.env.CLOUDFLARE_CLIENT_SECRET;
  if (!id || !secret) throw new Error('CLOUDFLARE_CLIENT_ID / CLOUDFLARE_CLIENT_SECRET not set');
  return { id, secret,
    redirectUri: process.env.CLOUDFLARE_REDIRECT_URI ?? `${config.appUrl}/auth/cloudflare/callback`,
    scope: process.env.CLOUDFLARE_OAUTH_SCOPES ?? 'account-settings.read ai.read ai.write' };
}

async function getAccountOptions(accessToken: string, userId: string): Promise<AccountOption[]> {
  const accounts: AccountOption[] = [];
  let page = 1;
  try {
    let hasMore = true;
    while (hasMore) {
      if (page > 100) throw new Error('Cloudflare account pagination limit exceeded');
      const response = await fetch(`${API_URL}/accounts?page=${page}&per_page=50`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!response.ok) throw new Error('Cloudflare account lookup failed');
      const body = await response.json() as {
        success?: boolean;
        result?: { id?: string; name?: string }[];
        result_info?: { total_pages?: number };
      };
      if (!body.success || !Array.isArray(body.result)) throw new Error('Invalid Cloudflare account response');
      accounts.push(...body.result.filter((account): account is { id: string; name: string } =>
        typeof account.id === 'string' && /^[a-f\d]{32}$/i.test(account.id) && typeof account.name === 'string')
        .map(({ id, name }) => ({ id, name })));
      const totalPages = body.result_info?.total_pages;
      if (totalPages !== undefined) {
        if (!Number.isSafeInteger(totalPages) || totalPages < 1) throw new Error('Invalid Cloudflare pagination response');
        hasMore = page < totalPages;
      } else {
        hasMore = body.result.length === 50;
      }
      page += 1;
    }
  } catch {
    throw new CallbackError('account_discovery_failed', userId);
  }
  if (accounts.length === 0) throw new CallbackError('no_accounts', userId);
  return accounts;
}

export async function initiateAuthorization(userId: string) {
  const c = cfConfig();
  const state = await createAuthSession('cloudflare', userId, ''); // confidential client: PKCE optional, not used
  const u = new URL(AUTH_URL);
  Object.entries({ client_id: c.id, redirect_uri: c.redirectUri, response_type: 'code', scope: c.scope, state }).forEach(([k, v]) => u.searchParams.set(k, v));
  return { redirectUrl: u.toString() };
}

export async function handleCallback(q: Record<string, string | undefined>) {
  if (!q.state) throw new CallbackError('invalid_state');
  const s = await consumeAuthSession(q.state, 'cloudflare');
  if (!s?.user_id) throw new CallbackError('invalid_state');
  if (q.error === 'access_denied') throw new CallbackError('cancelled', s.user_id);
  if (q.error) throw new CallbackError(OAUTH_ERRORS.has(q.error) ? `oauth_${q.error}` : 'authorization_failed', s.user_id);
  if (!q.code) throw new CallbackError('missing_code', s.user_id);
  const c = cfConfig();
  let res: Response;
  try {
    res = await fetch(TOKEN_URL, { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${Buffer.from(`${encodeURIComponent(c.id)}:${encodeURIComponent(c.secret)}`).toString('base64')}` }, // client_secret_basic
      body: new URLSearchParams({ grant_type: 'authorization_code', code: q.code, redirect_uri: c.redirectUri }) });
  } catch {
    throw new CallbackError('token_exchange_failed', s.user_id);
  }
  if (!res.ok) throw new CallbackError(`token_exchange_${res.status}`, s.user_id);
  // Response shape is standard OAuth 2.0; refresh_token/expires_in are used only if actually returned.
  let t: { access_token?: string; refresh_token?: string; expires_in?: number };
  try {
    t = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
  } catch {
    throw new CallbackError('token_exchange_invalid_response', s.user_id);
  }
  if (!t.access_token) throw new CallbackError('token_exchange_no_token', s.user_id);
  const accounts = await getAccountOptions(t.access_token, s.user_id);
  return {
    userId: s.user_id,
    credential: t.access_token,
    ...(t.refresh_token ? { refreshToken: t.refresh_token } : {}),
    ...(accounts.length === 1 ? { accountId: accounts[0].id } : { accountOptions: accounts }),
    expiresAt: t.expires_in ? new Date(Date.now() + t.expires_in * 1000) : undefined,
  };
}

export async function refreshCloudflareToken(refreshToken: string) {
  const c = cfConfig();
  let response: Response;
  try {
    response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${Buffer.from(`${encodeURIComponent(c.id)}:${encodeURIComponent(c.secret)}`).toString('base64')}`,
      },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    });
  } catch {
    throw new CfError(502, 'token_refresh_failed', 'Could not reach Cloudflare to refresh the access token.');
  }
  if (!response.ok) {
    throw new CfError(response.status, 'token_refresh_failed', `Cloudflare token refresh returned ${response.status}.`);
  }
  let token: { access_token?: string; refresh_token?: string; expires_in?: number };
  try {
    token = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
  } catch {
    throw new CfError(502, 'token_refresh_failed', 'Cloudflare returned an invalid token refresh response.');
  }
  if (!token.access_token) throw new CfError(502, 'token_refresh_failed', 'Cloudflare did not return a refreshed access token.');
  return {
    credential: token.access_token,
    ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
    expiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1000) : undefined,
  };
}
