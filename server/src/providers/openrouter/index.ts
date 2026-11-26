import type { ProviderAdapter } from '../types.js';
import { initiateAuthorization, handleCallback } from './auth.js';
export const openrouter: ProviderAdapter = { id: 'openrouter', label: 'OpenRouter', verified: true, initiateAuthorization, handleCallback };
// No refreshToken: the credential is a persistent API key. No revokeAccess: no revocation endpoint is documented.
