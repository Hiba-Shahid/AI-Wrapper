import type { ModelInfo } from '../types.js';
const BASE = 'https://openrouter.ai/api/v1';
export class OrError extends Error { constructor(public status: number, message: string) { super(message); } }
const hdr = (key: string) => ({ Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' });
async function check(res: Response) {
  if (res.ok) return res.json();
  const b = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  throw new OrError(res.status, b.error?.message ?? `OpenRouter returned ${res.status}`);
}
export async function orModels(key: string): Promise<ModelInfo[]> {
  const b = (await check(await fetch(`${BASE}/models`, { headers: hdr(key) }))) as { data: { id: string; name?: string }[] };
  return b.data.filter((m) => m.id.endsWith(':free')).map((m) => ({ id: m.id, name: m.name ?? m.id, provider: 'openrouter' as const }));
}
export async function orChat(key: string, model: string, messages: { role: string; content: string }[], maxTokens: number): Promise<string> {
  const b = (await check(await fetch(`${BASE}/chat/completions`, { method: 'POST', headers: hdr(key), body: JSON.stringify({ model, messages, max_tokens: maxTokens }) }))) as { choices?: { message?: { content?: string } }[] };
  return b.choices?.[0]?.message?.content ?? '';
}
