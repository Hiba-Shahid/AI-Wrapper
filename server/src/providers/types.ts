export type ProviderId = 'openrouter' | 'cloudflare' | 'puter';
export type ConnectionStatus = 'NOT_CONNECTED' | 'AUTHORIZING' | 'CONNECTED' | 'FAILED' | 'SKIPPED' | 'EXPIRED' | 'REVOKED' | 'PENDING_VERIFICATION';
export interface ModelInfo { id: string; name: string; provider: ProviderId }
export interface AccountOption { id: string; name: string }
/** Every method is optional: implement only what the provider's official docs support. */
export interface ProviderAdapter {
  id: ProviderId; label: string;
  /** false until the adapter has the configuration required to use it. */
  verified: boolean;
  initiateAuthorization?(userId: string): Promise<{ redirectUrl: string }>;
  handleCallback?(query: Record<string, string | undefined>): Promise<{ userId: string; credential: string; refreshToken?: string; accountId?: string; accountOptions?: AccountOption[]; expiresAt?: Date }>;
  refreshToken?(refreshToken: string): Promise<{ credential: string; refreshToken?: string; expiresAt?: Date }>;
  revokeAccess?(credential: string): Promise<void>;
  getAvailableModels?(credential: string): Promise<ModelInfo[]>;
  sendInferenceRequest?(credential: string, req: unknown): Promise<unknown>;
}
