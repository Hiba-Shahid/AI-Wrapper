import { Router } from 'express';
import { db } from '../db.js';
import { getCredential, setStatus } from '../orchestrator/index.js';
import { needApiUser } from './auth.js';
import { CfError, MAX_CLOUDFLARE_COMPLETION_TOKENS, MODEL_RE, runModelBody } from '../providers/cloudflare/client.js';
import { DEFAULT_CLOUDFLARE_MODEL, getAvailableModels as cfModels } from '../providers/cloudflare/models.js';
import { OrError, orChat, orModels } from '../providers/openrouter/client.js';
import { DEFAULT_PUTER_MODEL, puterChat, PuterError } from '../providers/puter/client.js';
import type { ModelInfo, ProviderId } from '../providers/types.js';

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
  return { provider: 'puter' as const, model: DEFAULT_PUTER_MODEL, content };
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
  return { provider: 'cloudflare' as const, model: DEFAULT_CLOUDFLARE_MODEL, content };
}

chatRoutes.get('/models', needApiUser, async (req, res) => {
  const models: ModelInfo[] = [], errors: string[] = [];
  const defaultModels: Partial<Record<ProviderId, string>> = {
    cloudflare: DEFAULT_CLOUDFLARE_MODEL,
    puter: DEFAULT_PUTER_MODEL,
  };
  await Promise.all(ENABLED.map(async (p) => {
    try {
      const c = await creds(res.locals.userId, p); if (!c) return;
      if (p === 'openrouter') {
        models.push(...await orModels(c.token));
        return;
      }
      if (p === 'puter') {
        models.push({ id: DEFAULT_PUTER_MODEL, name: DEFAULT_PUTER_MODEL, provider: 'puter' });
        return;
      }
      const cloudflareModels = await cfModels(c.token, c.accountId!);
      if (!cloudflareModels.some((model) => model.id === DEFAULT_CLOUDFLARE_MODEL)) {
        cloudflareModels.unshift({ id: DEFAULT_CLOUDFLARE_MODEL, name: DEFAULT_CLOUDFLARE_MODEL, provider: 'cloudflare' });
      }
      models.push(...cloudflareModels);
    } catch (e) { errors.push(`${p}: ${(e as Error).message}`); }
  }));
  const completedRequests = completedOpenRouterRequests(res.locals.userId);
  res.json({
    models, errors, defaultModels,
    routing: {
      provider: completedRequests < OPENROUTER_REQUEST_LIMIT ? 'openrouter' : 'cloudflare',
      completedRequests,
      requestLimit: OPENROUTER_REQUEST_LIMIT,
    },
  });
});

chatRoutes.post('/chat/completions', needApiUser, async (req, res) => {
  const { model, messages } = req.body ?? {};
  const validMessages = Array.isArray(messages) && messages.length >= 1 && messages.length <= 40
    && messages.every((m: any) => ['system', 'user', 'assistant'].includes(m?.role) && typeof m.content === 'string' && m.content.length > 0 && m.content.length <= 8000);
  if (!validMessages) return res.status(400).json({ error: 'invalid_request' });
  if (model !== undefined && (typeof model !== 'string' || !model || model.length > 200)) {
    return res.status(400).json({ error: 'invalid_request' });
  }
  const userId = res.locals.userId;
  const completedRequests = completedOpenRouterRequests(userId);
  const provider: ProviderId = completedRequests < OPENROUTER_REQUEST_LIMIT ? 'openrouter' : 'cloudflare';
  const requestedModel = typeof model === 'string' ? model : undefined;
  if (provider === 'openrouter' && requestedModel && !requestedModel.endsWith(':free')) {
    return res.status(400).json({ error: 'free_models_only', message: 'Only OpenRouter models marked :free are enabled. Choose a free model.' });
  }
  if (!ENABLED.includes(provider)) {
    return res.status(503).json({ error: 'provider_unavailable', message: 'The configured fallback provider is unavailable.' });
  }
  const msgs = messages.map((m: any) => ({ role: m.role, content: m.content })); // strip unknown fields
  let c: Creds | null;
  try { c = await creds(userId, provider); }
  catch (e) {
    return res.status(500).json({ error: 'credential_lookup_failed', message: e instanceof Error ? e.message : 'Credential lookup failed.' });
  }
  if (!c && provider === 'openrouter') {
    let fallbackErrorMessage: string | undefined;
    try {
      const fallback = await cloudflareFallback(userId, msgs);
      if (fallback) return res.json({ ...fallback, completedRequests, nextProvider: 'openrouter' });
    } catch (error) {
      if (error instanceof CfError && error.status === 401) await setStatus(userId, 'cloudflare', 'EXPIRED');
      fallbackErrorMessage = error instanceof Error ? `Cloudflare fallback failed: ${error.message}` : 'Cloudflare fallback failed.';
    }
    try {
      const fallback = await puterFallback(userId, msgs);
      if (fallback) return res.json({ ...fallback, completedRequests, nextProvider: 'openrouter' });
    } catch (error) {
      if (error instanceof PuterError && error.status === 401) await setStatus(userId, 'puter', 'EXPIRED');
      const message = error instanceof Error ? error.message : 'Puter inference failed.';
      fallbackErrorMessage = `${fallbackErrorMessage ? `${fallbackErrorMessage} ` : ''}Puter fallback failed: ${message}`;
    }
    if (fallbackErrorMessage) {
      return res.status(502).json({ error: 'inference_failed', message: fallbackErrorMessage });
    }
  }
  if (!c && provider === 'cloudflare') {
    try {
      const fallback = await puterFallback(userId, msgs);
      if (fallback) {
        return res.json({
          ...fallback, completedRequests,
          nextProvider: 'cloudflare',
        });
      }
    } catch (error) {
      if (error instanceof PuterError && error.status === 401) await setStatus(userId, 'puter', 'EXPIRED');
      const status = error instanceof PuterError && error.status >= 400 && error.status < 600 ? error.status : 502;
      return res.status(status).json({
        error: 'inference_failed',
        message: error instanceof Error ? `Puter fallback failed: ${error.message}` : 'Puter fallback failed.',
      });
    }
  }
  if (!c) return res.status(409).json({ error: 'not_connected', message: `${provider} is not Linked.` });
  let routedModel = provider === 'cloudflare' ? DEFAULT_CLOUDFLARE_MODEL : requestedModel;
  const choseDefaultModel = provider === 'openrouter' && !routedModel;
  if (!routedModel) {
    try { routedModel = await defaultOpenRouterModel(c.token) ?? undefined; }
    catch (e) {
      const status = e instanceof OrError ? e.status : 502;
      return res.status(status).json({ error: 'model_lookup_failed', message: e instanceof Error ? e.message : 'Could not select an OpenRouter model.' });
    }
    if (!routedModel) return res.status(503).json({ error: 'no_openrouter_models', message: 'No free OpenRouter models are currently available.' });
  }
  if (provider === 'cloudflare' && !MODEL_RE.test(routedModel)) {
    return res.status(503).json({ error: 'provider_unavailable', message: 'The configured fallback model is invalid.' });
  }
  try {
    const content = provider === 'openrouter' ? await orChat(c.token, routedModel, msgs, MAX_OPENROUTER_COMPLETION_TOKENS)
      : ((await runModelBody(c.token, c.accountId!, routedModel, { messages: msgs, max_tokens: MAX_CLOUDFLARE_COMPLETION_TOKENS }))?.response ?? '');
    const totalCompletedRequests = provider === 'openrouter'
      ? recordOpenRouterSuccess(userId)
      : completedRequests;
    res.json({
      provider, model: routedModel, content,
      completedRequests: totalCompletedRequests,
      nextProvider: totalCompletedRequests < OPENROUTER_REQUEST_LIMIT ? 'openrouter' : 'cloudflare',
    });
  } catch (e) {
    const status = e instanceof OrError || e instanceof CfError ? e.status : 500;
    if (choseDefaultModel && e instanceof OrError && (status === 400 || status === 404)) {
      cachedDefaultOpenRouterModel = undefined;
    }
    if (status === 401) await setStatus(userId, provider, 'EXPIRED'); // never keep serving a rejected credential
    let fallbackErrorMessage: string | undefined;
    const shouldTryPuter = provider === 'cloudflare'
      || (provider === 'openrouter' && e instanceof OrError && (status === 429 || status >= 500));
    if (provider === 'openrouter' && e instanceof OrError && (status === 429 || status >= 500)) {
      try {
        const fallback = await cloudflareFallback(userId, msgs);
        if (fallback) return res.json({
          ...fallback,
          completedRequests,
          nextProvider: completedRequests < OPENROUTER_REQUEST_LIMIT ? 'openrouter' : 'cloudflare',
        });
      } catch (fallbackError) {
        if (fallbackError instanceof CfError && fallbackError.status === 401) {
          await setStatus(userId, 'cloudflare', 'EXPIRED');
        }
        fallbackErrorMessage = fallbackError instanceof Error
          ? `Cloudflare fallback failed: ${fallbackError.message}`
          : 'Cloudflare inference failed.';
      }
    }
    if (shouldTryPuter) {
      try {
        const fallback = await puterFallback(userId, msgs);
        if (fallback) {
          return res.json({
            ...fallback, completedRequests,
            nextProvider: completedRequests < OPENROUTER_REQUEST_LIMIT ? 'openrouter' : 'cloudflare',
          });
        }
      } catch (fallbackError) {
        if (fallbackError instanceof PuterError && fallbackError.status === 401) {
          await setStatus(userId, 'puter', 'EXPIRED');
        }
        const message = fallbackError instanceof Error ? fallbackError.message : 'Puter inference failed.';
        fallbackErrorMessage = `${fallbackErrorMessage ? `${fallbackErrorMessage} ` : ''}Puter fallback failed: ${message}`;
      }
    }
    const originalMessage = status === 402
      ? 'Insufficient OpenRouter credits for this model.'
      : status === 401
        ? 'Credential rejected; relink this provider.'
        : e instanceof Error
          ? e.message
          : 'Inference failed.';
    const message = fallbackErrorMessage
      ? `${originalMessage} ${fallbackErrorMessage}`
      : originalMessage;
    res.status(status >= 400 && status < 600 ? status : 502).json({ error: 'inference_failed', message });
  }
});
