import type { ProviderAdapter } from '../types.js';
import { initiateAuthorization, handleCallback, refreshCloudflareToken, REVOKE_URL, cfConfig } from './auth.js';
export const cloudflare: ProviderAdapter = {
  id: 'cloudflare', label: 'Cloudflare Workers AI',
  get verified() { return !!process.env.CLOUDFLARE_CLIENT_ID && !!process.env.CLOUDFLARE_CLIENT_SECRET; },
  initiateAuthorization, handleCallback,
  refreshToken: refreshCloudflareToken,
  // Revocation endpoint is documented; request format (RFC 7009 + basic auth) is assumed, failures are ignored by the caller.
  async revokeAccess(token) {
    const c = cfConfig();
    await fetch(REVOKE_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${Buffer.from(`${c.id}:${c.secret}`).toString('base64')}` }, body: new URLSearchParams({ token }) });
  },
};
