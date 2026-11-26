import { db } from '../db.js';
import { randomToken } from '../crypto.js';
export async function createAuthSession(provider: string, userId: string | null, verifier: string) {
  const state = randomToken(24);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  db.prepare('INSERT INTO auth_sessions (user_id,state,provider,pkce_verifier,expires_at) VALUES (?,?,?,?,?)')
    .run(userId, state, provider, verifier, expiresAt);
  return state;
}
/** Atomic single-use consume: a state can never be redeemed twice (replay/CSRF protection). */
export async function consumeAuthSession(state: string, provider: string) {
  return db.prepare(`UPDATE auth_sessions SET status='USED'
    WHERE state=? AND provider=? AND status='PENDING' AND expires_at>?
    RETURNING user_id, pkce_verifier`).get(state, provider, new Date().toISOString()) as
      { user_id: string | null; pkce_verifier: string } | undefined;
}
