import { CF_API, CfError } from './client.js';
import type { ModelInfo } from '../types.js';
export const DEFAULT_CLOUDFLARE_MODEL = process.env.CLOUDFLARE_DEFAULT_MODEL ?? '@cf/meta/llama-3.1-8b-instruct';
// UNVERIFIED endpoint path (listed as "Model Search" in Cloudflare's API reference); confirm with a real token.
export async function getAvailableModels(token: string, accountId: string): Promise<ModelInfo[]> {
  const res = await fetch(`${CF_API}/accounts/${encodeURIComponent(accountId)}/ai/models/search?task=Text%20Generation&per_page=50`, { headers: { Authorization: `Bearer ${token}` } });
  const b = (await res.json().catch(() => ({}))) as { success?: boolean; result?: { name: string }[]; errors?: { message: string }[] };
  if (!res.ok || !b.success) throw new CfError(res.status, res.status === 403 ? 'insufficient_permissions' : 'cloudflare_error', b.errors?.[0]?.message ?? `Cloudflare returned ${res.status}`);
  return (b.result ?? []).map((m) => ({ id: m.name, name: m.name, provider: 'cloudflare' as const }));
}
