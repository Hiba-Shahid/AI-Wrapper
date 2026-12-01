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

async function puterFallback(userId: string, messages: { role: string; content: string }[]) {
  const c = await creds(userId, 'puter');
  if (!c) return null;
  const content = await puterChat(c.token, messages, DEFAULT_PUTER_MODEL, MAX_PUTER_COMPLETION_TOKENS);
  if (!content.trim()) throw new Error('Puter returned an empty response.');
  return { content };
}

async function cloudflareFallback(userId: string, messages: { role: string; content: string }[]) {
  const c = await creds(userId, 'cloudflare');
  if (!c?.accountId) return null;
  const content = (await runModelBody(
    c.token,
    c.accountId,
    DEFAULT_CLOUDFLARE_MODEL,
    { messages, max_tokens: MAX_CLOUDFLARE_COMPLETION_TOKENS },
  ))?.response ?? '';
  if (!content.trim()) throw new Error('Cloudflare returned an empty response.');
  return { content };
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
  const provider: ProviderId = completedRequests < OPENROUTER_REQUEST_LIMIT ? 'openrouter' : 'cloudflare';
  if (!ENABLED.includes(provider)) {
    return res.status(503).json({ error: 'provider_unavailable', message: 'The request could not be completed. Please try again later.' });
  }
  const msgs = messages.map((m: any) => ({ role: m.role, content: m.content })); // strip unknown fields
  let c: Creds | null;
  try { c = await creds(userId, provider); }
  catch (e) {
    console.error('Credential lookup failed', e);
    return res.status(500).json({ error: 'credential_lookup_failed', message: 'The request could not be prepared. Please try again later.' });
  }
  if (!c && provider === 'openrouter') {
    let fallbackFailed = false;
    try {
      const fallback = await cloudflareFallback(userId, msgs);
      if (fallback) return res.json(fallback);
    } catch (error) {
      fallbackFailed = true;
      console.error('Automatic inference fallback failed', error);
      if (error instanceof CfError && error.status === 401) await setStatus(userId, 'cloudflare', 'EXPIRED');
    }
    try {
      const fallback = await puterFallback(userId, msgs);
      if (fallback) return res.json(fallback);
    } catch (error) {
      fallbackFailed = true;
      console.error('Automatic inference fallback failed', error);
      if (error instanceof PuterError && error.status === 401) await setStatus(userId, 'puter', 'EXPIRED');
    }
    if (fallbackFailed) {
      return res.status(502).json({
        error: 'inference_failed',
        message: 'The request could not be completed. Please try again later.',
      });
    }
  }
  if (!c && provider === 'cloudflare') {
    try {
      const fallback = await puterFallback(userId, msgs);
      if (fallback) return res.json(fallback);
    } catch (error) {
      console.error('Automatic inference fallback failed', error);
      if (error instanceof PuterError && error.status === 401) await setStatus(userId, 'puter', 'EXPIRED');
      const status = error instanceof PuterError && error.status >= 400 && error.status < 600 ? error.status : 502;
      return res.status(status).json({
        error: 'inference_failed',
        message: 'The request could not be completed. Please try again later.',
      });
    }
  }
  if (!c) return res.status(409).json({ error: 'not_connected', message: 'No linked AI provider is available for this request.' });
  let routedModel = provider === 'cloudflare' ? DEFAULT_CLOUDFLARE_MODEL : undefined;
  const choseDefaultModel = provider === 'openrouter';
  if (!routedModel) {
    try { routedModel = await defaultOpenRouterModel(c.token) ?? undefined; }
    catch (e) {
      console.error('Automatic model selection failed', e);
      const status = e instanceof OrError ? e.status : 502;
      return res.status(status).json({ error: 'model_lookup_failed', message: 'Could not prepare the request. Please try again later.' });
    }
    if (!routedModel) return res.status(503).json({ error: 'no_models_available', message: 'No AI model is currently available. Please try again later.' });
  }
  if (provider === 'cloudflare' && !MODEL_RE.test(routedModel)) {
    return res.status(503).json({ error: 'provider_unavailable', message: 'The request could not be completed. Please try again later.' });
  }
  try {
    const content = provider === 'openrouter' ? await orChat(c.token, routedModel, msgs, MAX_OPENROUTER_COMPLETION_TOKENS)
      : ((await runModelBody(c.token, c.accountId!, routedModel, { messages: msgs, max_tokens: MAX_CLOUDFLARE_COMPLETION_TOKENS }))?.response ?? '');
    if (provider === 'openrouter') recordOpenRouterSuccess(userId);
    res.json({ content });
  } catch (e) {
    console.error('Inference request failed', e);
    const status = e instanceof OrError || e instanceof CfError ? e.status : 500;
    if (choseDefaultModel && e instanceof OrError && (status === 400 || status === 404)) {
      cachedDefaultOpenRouterModel = undefined;
    }
    if (status === 401) await setStatus(userId, provider, 'EXPIRED'); // never keep serving a rejected credential
    const shouldTryPuter = provider === 'cloudflare'
      || (provider === 'openrouter' && e instanceof OrError && (status === 429 || status >= 500));
    if (provider === 'openrouter' && e instanceof OrError && (status === 429 || status >= 500)) {
      try {
        const fallback = await cloudflareFallback(userId, msgs);
        if (fallback) return res.json(fallback);
      } catch (fallbackError) {
        console.error('Automatic inference fallback failed', fallbackError);
        if (fallbackError instanceof CfError && fallbackError.status === 401) {
          await setStatus(userId, 'cloudflare', 'EXPIRED');
        }
      }
    }
    if (shouldTryPuter) {
      try {
        const fallback = await puterFallback(userId, msgs);
        if (fallback) return res.json(fallback);
      } catch (fallbackError) {
        console.error('Automatic inference fallback failed', fallbackError);
        if (fallbackError instanceof PuterError && fallbackError.status === 401) {
          await setStatus(userId, 'puter', 'EXPIRED');
        }
      }
    }
    res.status(status >= 400 && status < 600 ? status : 502).json({
      error: 'inference_failed',
      message: 'The request could not be completed. Please try again later.',
    });
  }
});
