# Unified AI Wrapper — OpenRouter + Cloudflare

The app uses a local SQLite database. Its schema and database file are created automatically when the server starts.

## Setup
1. Use Node.js 22 or newer.
2. Copy `.env.example` to `server/.env` and fill in the required secrets below.
3. In Google Cloud Console, create a Web OAuth client and set its authorized redirect URI to `http://localhost:3000/api/auth/google/callback`. The app requests `openid email`; when Vertex AI is configured, it also requests the `cloud-platform` scope.
4. In one terminal run `cd server; npm ci; npm run dev`. In another run `cd client; npm ci; npm run dev`. Open http://localhost:3000.

The database defaults to `server/data/unified-ai.sqlite`. Set `SQLITE_PATH` in `server/.env` to override the file location. No PostgreSQL server or database password is needed.
If port 4000 is occupied, set the API's `PORT` to another free port and set `API_TARGET` to that server URL before starting the client.

## Deploy to Render
This repository includes a Render Blueprint (`render.yaml`) for a single web service. It builds the React client and Node API, serves both from the same origin, and stores SQLite at `/var/data/unified-ai.sqlite` on a persistent disk. The Blueprint uses Render's Starter plan because persistent disks are not available on free web services.

1. Push the repository to GitHub and create a new Blueprint in Render from that repository.
2. Set `APP_URL` to the service's public HTTPS URL (for example, `https://unified-ai-wrapper.onrender.com`), and provide `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `CREDENTIAL_ENCRYPTION_KEY` when prompted. Generate the encryption key with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`; keep it stable because it encrypts saved provider credentials.
3. In Google Cloud Console, add `<APP_URL>/api/auth/google/callback` as an authorized redirect URI.
4. If enabling Cloudflare, set `CLOUDFLARE_CLIENT_ID`, `CLOUDFLARE_CLIENT_SECRET`, and `CLOUDFLARE_REDIRECT_URI` in Render. Set the redirect URI to `<APP_URL>/auth/cloudflare/callback` and register that exact URI with Cloudflare. The existing `.env.example` documents the optional Cloudflare scopes.
5. Deploy. Render uses `/health` for health checks. Keep the attached disk and encryption key; losing either can cause data loss or make stored credentials unreadable.

## Environment variables
| Var | Purpose |
|---|---|
| APP_URL | Public origin; builds OAuth callback URLs (must be HTTPS in production; localhost is allowed by OpenRouter) |
| CORS_ORIGINS | Optional comma-separated browser origins allowed to call the API (for example, your Flutter Web dev origin); `APP_URL` is allowed automatically |
| SQLITE_PATH | SQLite database file path (default: `data/unified-ai.sqlite`, relative to the server directory) |
| COOKIE_SECRET | Signs the HttpOnly session cookie |
| CREDENTIAL_ENCRYPTION_KEY | base64 32 bytes; encrypts provider credentials at rest |
| GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET | Google sign-in |

## Design decisions
- See [ARCHITECTURE.md](./ARCHITECTURE.md) for the architecture diagram and request flows.
- "Continue with Google" signs the user in using the `openid` and `email` scopes.
- OpenRouter returns a persistent API key: no refresh, no expiry. It is encrypted (AES-256-GCM) and never sent to the browser.
- Auth state rows are consumed atomically (`PENDING`→`USED`), so a state or code cannot be replayed.
- Pending providers never block the dashboard; only OpenRouter gates "Linked".

## Assumptions to verify
- OpenRouter's docs do not document a `state` parameter, so state is carried as a query string inside `callback_url`. Confirm it is preserved on redirect.
- OpenRouter's docs I found describe no key-revocation endpoint. Unlink deletes the key locally; the user can delete it at openrouter.ai/settings/keys.
- Cancel detection: a callback without `code` is treated as cancelled.

## Cloudflare (Workers AI) — implemented, NOT yet verified end to end
Dev now runs on http://localhost:3000 (Vite proxies `/api` and `/auth` to the API on :4000) so the registered Cloudflare redirect URI works. Update the Google redirect URI to `http://localhost:3000/api/auth/google/callback`.

Local test:
1. Set your Cloudflare OAuth client ID and secret in `server/.env`. The client needs `account-settings.read` (Account Settings Read), `ai.read`, and `ai.write` scopes. Account Settings Read allows the backend to discover the authorized user's accounts.
2. After Google sign-in, the app opens Providers. Users can link OpenRouter and Cloudflare separately from that screen. Only members of the account that owns the private OAuth client can authorize Cloudflare; users must still approve access on Cloudflare. If multiple Cloudflare accounts are available, choose one from the account-selection screen.
3. Run a prompt in the "Run a Workers AI model" panel. Check the Cloudflare dashboard's AI usage to confirm attribution.

## Playground (use case)
After OpenRouter is linked, the app opens the **Providers** tab. In the Playground, requests are routed to OpenRouter for the first 50 successful requests per user, then automatically to Cloudflare Workers AI. The provider cannot be manually changed; the server enforces the route. Users can select an OpenRouter free model before the fallback; Cloudflare uses the configured default model after the switch. Requests go `browser → POST /api/chat/completions → server (decrypts your stored credentials) → provider`. Streaming is not implemented; responses arrive whole.

OpenRouter's batch-only models (IDs ending in `:batch`) are omitted from the interactive model list because they cannot be used with the chat completions endpoint.
Only OpenRouter free variants (IDs ending in `:free`) are shown or accepted by the chat endpoint; paid OpenRouter models are rejected server-side. Cloudflare Workers AI is a separate provider and may have separate charges.

## Wrapper API key
Each Google account receives one active wrapper API key automatically after Google sign-in. The user is then directed to Providers, where the key is available to copy and providers can be linked. The server stores the key encrypted with the user ID and keeps a SHA-256 hash for authentication. OpenRouter and Cloudflare credentials are also stored encrypted with that user ID when linked.

Send requests to `POST /api/chat/completions` with the key as a Bearer token. The key identifies the Google account whose linked provider credentials and 50-request OpenRouter-to-Cloudflare routing are used. Clients only need to send `messages`; the wrapper selects an available free OpenRouter model when `model` is omitted. Supplying an optional `model` lets the caller choose a free OpenRouter model before the Cloudflare switch.

```sh
curl "$APP_URL/api/chat/completions" \
  -H "Authorization: Bearer uai_YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"Hello"}]}'
```

The response contains `provider`, `model`, and `content` fields. The server chooses the provider; clients cannot override the routing policy. The wrapper requests up to 4096 generated tokens per response; provider/model limits may be lower. `GET /api/models` can also be called with the same Bearer token to retrieve available models.
