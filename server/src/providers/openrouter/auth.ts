import { config } from '../../config.js';
import { randomToken, s256 } from '../../crypto.js';
import { createAuthSession, consumeAuthSession } from '../../orchestrator/sessions.js';
const AUTH_URL = 'https://openrouter.ai/auth';
const EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys';

export class CallbackError extends Error { constructor(public code: string, public userId?: string) { super(code); } }

export async function initiateAuthorization(userId: string) {
  const verifier = randomToken(32); // 43 chars, RFC 7636
  const state = await createAuthSession('openrouter', userId, verifier);
  // OpenRouter documents no `state` param, so state rides inside callback_url (verify it is preserved).
  const callback = `${config.appUrl}/api/auth/openrouter/callback?state=${state}`;
  const u = new URL(AUTH_URL);
  u.searchParams.set('callback_url', callback);
  u.searchParams.set('code_challenge', s256(verifier));
  u.searchParams.set('code_challenge_method', 'S256');
  return { redirectUrl: u.toString() };
}

export async function handleCallback(q: Record<string, string | undefined>) {
  if (!q.state) throw new CallbackError('invalid_state');
  const s = await consumeAuthSession(q.state, 'openrouter'); // single use, expiry-checked
  if (!s?.user_id) throw new CallbackError('invalid_state');
  if (!q.code) throw new CallbackError('cancelled', s.user_id);
  const res = await fetch(EXCHANGE_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: q.code, code_verifier: s.pkce_verifier, code_challenge_method: 'S256' }),
  });
  if (!res.ok) throw new CallbackError(`exchange_failed_${res.status}`, s.user_id); // codes are single-use: never retry
  const body = (await res.json()) as { key?: string; user_id?: string };
  if (!body.key) throw new CallbackError('exchange_failed_no_key', s.user_id);
  return { userId: s.user_id, credential: body.key, accountId: body.user_id };
}
