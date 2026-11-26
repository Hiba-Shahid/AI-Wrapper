import { db } from '../db.js';
import { encrypt, hashApiKey, randomToken } from '../crypto.js';
import { providers, providerOrder } from '../providers/index.js';
import type { AccountOption, ConnectionStatus, ProviderId } from '../providers/types.js';
export function ensureWrapperApiKey(userId: string) {
  const existing = db.prepare('SELECT key_encrypted FROM wrapper_api_keys WHERE user_id=?')
    .get(userId) as { key_encrypted: string | null } | undefined;
  if (existing?.key_encrypted) return;
  const apiKey = `uai_${randomToken(32)}`;
  db.prepare(`INSERT INTO wrapper_api_keys (user_id,key_hash,key_encrypted) VALUES (?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET key_hash=excluded.key_hash,
      key_encrypted=excluded.key_encrypted, created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
    .run(userId, hashApiKey(apiKey), encrypt(apiKey));
}
export async function setStatus(userId: string, p: ProviderId, status: ConnectionStatus, extra: { err?: string; account?: string; enc?: string | null; refreshEnc?: string | null; exp?: Date | null } = {}) {
  db.prepare(`INSERT INTO provider_connections (user_id,provider,connection_status,last_error,provider_account_id,encrypted_access_token,encrypted_refresh_token,token_expiry)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT (user_id,provider) DO UPDATE SET
    connection_status=excluded.connection_status, last_error=excluded.last_error,
    provider_account_id=COALESCE(excluded.provider_account_id,provider_connections.provider_account_id),
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
    encrypted_access_token=CASE WHEN excluded.connection_status='CONNECTED' THEN excluded.encrypted_access_token
      WHEN excluded.connection_status IN ('NOT_CONNECTED','REVOKED','SKIPPED') THEN NULL ELSE provider_connections.encrypted_access_token END,
    encrypted_refresh_token=CASE WHEN excluded.connection_status='CONNECTED' THEN COALESCE(excluded.encrypted_refresh_token,provider_connections.encrypted_refresh_token)
      WHEN excluded.connection_status IN ('NOT_CONNECTED','REVOKED','SKIPPED') THEN NULL ELSE provider_connections.encrypted_refresh_token END,
    token_expiry=CASE WHEN excluded.connection_status='CONNECTED' THEN excluded.token_expiry ELSE provider_connections.token_expiry END`)
    .run(userId, p, status, extra.err ?? null, extra.account ?? null, extra.enc ?? null, extra.refreshEnc ?? null, extra.exp?.toISOString() ?? null);
  if (status === 'CONNECTED') ensureWrapperApiKey(userId);
}
export async function getStatuses(userId: string) {
  db.prepare('DELETE FROM cloudflare_pending_connections WHERE expires_at <= ?').run(new Date().toISOString());
  const rows = db.prepare(`SELECT provider, connection_status, provider_account_id, last_error
    FROM provider_connections WHERE user_id=?`).all(userId) as
      { provider: ProviderId; connection_status: ConnectionStatus; provider_account_id: string | null; last_error: string | null }[];
  const pending = db.prepare(`SELECT accounts_json FROM cloudflare_pending_connections
    WHERE user_id=? AND expires_at>?`).get(userId, new Date().toISOString()) as { accounts_json: string } | undefined;
  const accountOptions = pending ? JSON.parse(pending.accounts_json) as AccountOption[] : undefined;
  return providerOrder.map((id) => {
    const a = providers[id], r = rows.find((x) => x.provider === id);
    // Unverified providers are always reported as pending and never block anything.
    const selectionExpired = id === 'cloudflare' && r?.last_error === 'choose_account' && !accountOptions;
    const status: ConnectionStatus = !a.verified ? 'PENDING_VERIFICATION'
      : selectionExpired ? 'FAILED' : (r?.connection_status ?? 'NOT_CONNECTED');
    const error = selectionExpired ? 'account_selection_expired' : r?.last_error ?? null;
    return { id, label: a.label, status, account: r?.provider_account_id ?? null, error,
      ...(id === 'cloudflare' && accountOptions ? { accountOptions } : {}) };
  });
}
