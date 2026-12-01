import { Router } from 'express';
import { db } from '../db.js';
import { getCredential, setStatus } from '../orchestrator/index.js';
import { needApiUser } from './auth.js';
import { CfError, MAX_CLOUDFLARE_COMPLETION_TOKENS, MODEL_RE, runModelBody } from '../providers/cloudflare/client.js';
import { DEFAULT_CLOUDFLARE_MODEL } from '../providers/cloudflare/models.js';
import { OrError, orChat, orModels } from '../providers/openrouter/client.js';
import { DEFAULT_PUTER_MODEL, puterChat, PuterError } from '../providers/puter/client.js';
import type { ProviderId } from '../providers/types.js';

export const chatRoutes = Router();
const ENABLED: ProviderId[] = ['openrouter', 'cloudflare', 'puter'];
const OPENROUTER_REQUEST_LIMIT = 50;
const MAX_OPENROUTER_COMPLETION_TOKENS = 4096;
const MAX_PUTER_COMPLETION_TOKENS = 4096;
const DEFAULT_MODEL_CACHE_MS = 5 * 60 * 1000;
type Creds = { token: string; accountId: string | null };
let cachedDefaultOpenRouterModel: { id: string; expiresAt: number } | undefined;

async function defaultOpenRouterModel(token: string): Promise<string | null> {
  if (cachedDefaultOpenRouterModel && cachedDefaultOpenRouterModel.expiresAt > Date.now()) {
    return cachedDefaultOpenRouterModel.id;
  }
  const model = (await orModels(token))[0]?.id;
  if (!model) return null;
  cachedDefaultOpenRouterModel = { id: model, expiresAt: Date.now() + DEFAULT_MODEL_CACHE_MS };
  return model;
}

function completedOpenRouterRequests(userId: string): number {
  const row = db.prepare('SELECT openrouter_successes FROM provider_request_usage WHERE user_id=?')
    .get(userId) as { openrouter_successes: number } | undefined;
  return row?.openrouter_successes ?? 0;
}

function recordOpenRouterSuccess(userId: string): number {
  const row = db.prepare(`INSERT INTO provider_request_usage (user_id,openrouter_successes) VALUES (?,1)
    ON CONFLICT(user_id) DO UPDATE SET openrouter_successes=openrouter_successes+1
    RETURNING openrouter_successes`).get(userId) as { openrouter_successes: number };
  return row.openrouter_successes;
}

const creds = (userId: string, p: ProviderId): Promise<Creds | null> => getCredential(userId, p);

async function requestFromProvider(userId: string, provider: ProviderId, messages: { role: string; content: string }[]): Promise<string | undefined> {
  const c = await creds(userId, provider);
  if (!c) return undefined;
  let content: string;
  if (provider === 'openrouter') {
    try {
      const model = await defaultOpenRouterModel(c.token);
      if (!model) throw new Error('No compatible OpenRouter model is available.');
      content = await orChat(c.token, model, messages, MAX_OPENROUTER_COMPLETION_TOKENS);
    } catch (error) {
      if (error instanceof OrError && (error.status === 400 || error.status === 404)) {
        cachedDefaultOpenRouterModel = undefined;
      }
      throw error;
    }
  } else if (provider === 'cloudflare') {
    if (!c.accountId) throw new Error('Cloudflare account is not selected.');
    if (!MODEL_RE.test(DEFAULT_CLOUDFLARE_MODEL)) throw new Error('Invalid Cloudflare model configuration.');
    content = (await runModelBody(
      c.token,
      c.accountId,
      DEFAULT_CLOUDFLARE_MODEL,
      { messages, max_tokens: MAX_CLOUDFLARE_COMPLETION_TOKENS },
    ))?.response ?? '';
  } else {
    content = await puterChat(c.token, messages, DEFAULT_PUTER_MODEL, MAX_PUTER_COMPLETION_TOKENS);
  }
  if (!content.trim()) throw new Error(`${provider} returned an empty response.`);
  if (provider === 'openrouter') recordOpenRouterSuccess(userId);
  return content;
}

async function markRejectedCredentialExpired(userId: string, provider: ProviderId, error: unknown) {
  const rejected = (provider === 'openrouter' && error instanceof OrError && error.status === 401)
    || (provider === 'cloudflare' && error instanceof CfError && error.status === 401)
    || (provider === 'puter' && error instanceof PuterError && error.status === 401);
  if (!rejected) return;
  try {
    await setStatus(userId, provider, 'EXPIRED');
  } catch (statusError) {
    console.error('Failed to mark rejected provider credential as expired', statusError);
  }
}

chatRoutes.post('/chat/completions', needApiUser, async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'invalid_request' });
  }
  if (['model', 'provider', 'router', 'route', 'routing'].some((key) => Object.hasOwn(body, key))) {
    return res.status(400).json({
      error: 'routing_controls_not_supported',
      message: 'Model and provider routing are managed by the wrapper.',
    });
  }
  const { messages } = body;
  const validMessages = Array.isArray(messages) && messages.length >= 1 && messages.length <= 40
    && messages.every((m: any) => ['system', 'user', 'assistant'].includes(m?.role) && typeof m.content === 'string' && m.content.length > 0 && m.content.length <= 8000);
  if (!validMessages) return res.status(400).json({ error: 'invalid_request' });
  const userId = res.locals.userId;
  const completedRequests = completedOpenRouterRequests(userId);
  const msgs = messages.map((m: any) => ({ role: m.role, content: m.content })); // strip unknown fields
  const providers = completedRequests < OPENROUTER_REQUEST_LIMIT ? ENABLED : ENABLED.slice(1);
  let providerAvailable = false;
  for (const provider of providers) {
    try {
      const content = await requestFromProvider(userId, provider, msgs);
      if (content === undefined) continue;
      return res.json({ content });
    } catch (error) {
      providerAvailable = true;
      console.error(`Automatic inference failed for ${provider}`, error);
      await markRejectedCredentialExpired(userId, provider, error);
    }
  }
  if (!providerAvailable) {
    return res.status(409).json({ error: 'not_connected', message: 'No linked AI provider is available for this request.' });
  }
  return res.status(502).json({
    error: 'inference_failed',
    message: 'The request could not be completed. Please try again later.',
  });
});
