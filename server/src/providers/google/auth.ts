import { config } from '../../config.js';
import { randomToken, s256 } from '../../crypto.js';
import { createAuthSession } from '../../orchestrator/sessions.js';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

export async function initiateGoogleAuthorization(userId: string | null) {
  const verifier = randomToken(32);
  const state = await createAuthSession('google', userId, verifier);
  const u = new URL(GOOGLE_AUTH_URL);
  const params: Record<string, string> = {
    client_id: config.googleId,
    redirect_uri: `${config.appUrl}/api/auth/google/callback`,
    response_type: 'code',
    scope: 'openid email',
    state,
    code_challenge: s256(verifier),
    code_challenge_method: 'S256',
  };
  Object.entries(params).forEach(([key, value]) => u.searchParams.set(key, value));
  return { redirectUrl: u.toString() };
}
