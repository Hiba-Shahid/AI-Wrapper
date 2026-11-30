import type { ProviderAdapter, ProviderId } from './types.js';
import { openrouter } from './openrouter/index.js';
import { cloudflare } from './cloudflare/index.js';
import { puter } from './puter/index.js';
export const providers: Record<ProviderId, ProviderAdapter> = { openrouter, cloudflare, puter };
export const providerOrder: ProviderId[] = ['openrouter', 'cloudflare', 'puter'];
