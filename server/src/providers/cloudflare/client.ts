export const CF_API = 'https://api.cloudflare.com/client/v4';
export const MAX_CLOUDFLARE_COMPLETION_TOKENS = 2048;
export class CfError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }
type Env = { success?: boolean; result?: any; errors?: { code: number; message: string }[] };

async function cf(token: string, path: string, init?: RequestInit): Promise<any> {
  const res = await fetch(`${CF_API}${path}`, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } });
  const body = (await res.json().catch(() => ({}))) as Env;
  if (!res.ok || body.success === false) {
    const msg = body.errors?.[0]?.message ?? `Cloudflare returned ${res.status}`;
    throw new CfError(res.status, res.status === 401 ? 'token_invalid' : res.status === 403 ? 'insufficient_permissions' : 'cloudflare_error', msg);
  }
  return body.result;
}
// Model id like @cf/meta/llama-3.1-8b-instruct; strict pattern prevents path injection.
export const MODEL_RE = /^@cf\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
export const runModelBody = (token: string, accountId: string, model: string, body: unknown) =>
  cf(token, `/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`, { method: 'POST', body: JSON.stringify(body) });
export const runModel = (token: string, accountId: string, model: string, prompt: string) =>
  cf(token, `/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`, {
    method: 'POST',
    body: JSON.stringify({ prompt, max_tokens: MAX_CLOUDFLARE_COMPLETION_TOKENS }),
  });
