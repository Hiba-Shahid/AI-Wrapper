import { Router, type Request } from 'express';
import { db } from '../db.js';
import { decrypt } from '../crypto.js';
import { setStatus, getStatuses } from '../orchestrator/index.js';
import { providers } from '../providers/index.js';
import { CfError, MODEL_RE, runModel } from '../providers/cloudflare/client.js';
import { DEFAULT_CLOUDFLARE_MODEL, getAvailableModels } from '../providers/cloudflare/models.js';
import { needUser, uid } from './auth.js';

export const cloudflareRoutes = Router();
cloudflareRoutes.use(needUser);

/** Ownership: always scoped by the session's user id; credentials never leave the server. */
async function creds(req: Request) {
  const row = db.prepare(`SELECT encrypted_access_token t, provider_account_id a, token_expiry e
    FROM provider_connections WHERE user_id=? AND provider='cloudflare' AND connection_status='CONNECTED'`).get(uid(req)) as
      { t: string | null; a: string | null; e: string | null } | undefined;
  if (!row?.t || !row.a) return null;
  if (row.e && new Date(row.e) < new Date()) { await setStatus(uid(req)!, 'cloudflare', 'EXPIRED'); return null; }
  return { token: decrypt(row.t), accountId: row.a as string };
}
function fail(req: Request, res: any, e: unknown) {
  if (e instanceof CfError) {
    if (e.code === 'token_invalid') void setStatus(uid(req)!, 'cloudflare', 'EXPIRED'); // never keep serving a rejected credential
    return res.status(e.status === 401 || e.status === 403 ? e.status : 502).json({ error: e.code, message: e.message });
  }
  return res.status(500).json({ error: 'internal_error' });
}

cloudflareRoutes.get('/status', async (req, res) => res.json((await getStatuses(uid(req)!)).find((p) => p.id === 'cloudflare')));
cloudflareRoutes.post('/disconnect', async (req, res) => {
  const c = await creds(req);
  if (c) await providers.cloudflare.revokeAccess?.(c.token).catch(() => undefined);
  db.prepare('DELETE FROM cloudflare_pending_connections WHERE user_id=?').run(uid(req)!);
  await setStatus(uid(req)!, 'cloudflare', 'NOT_CONNECTED');
  res.json({ ok: true });
});
cloudflareRoutes.get('/models', async (req, res) => {
  const c = await creds(req); if (!c) return res.status(409).json({ error: 'not_connected' });
  try { res.json(await getAvailableModels(c.token, c.accountId)); } catch (e) { fail(req, res, e); }
});
cloudflareRoutes.post('/inference', async (req, res) => {
  const { prompt, model = DEFAULT_CLOUDFLARE_MODEL } = req.body ?? {};
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 8000) return res.status(400).json({ error: 'invalid_prompt' });
  if (typeof model !== 'string' || !MODEL_RE.test(model)) return res.status(400).json({ error: 'invalid_model' });
  const c = await creds(req); if (!c) return res.status(409).json({ error: 'not_connected' });
  try { res.json({ model, result: await runModel(c.token, c.accountId, model, prompt) }); } catch (e) { fail(req, res, e); }
});
