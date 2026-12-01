# Unified AI Wrapper — OpenRouter, Cloudflare + Puter.js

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

## Deploy to Koyeb
The root `Dockerfile` builds the client and API and runs them as one production web service. The app listens on port `8000` and serves the client and API from the same origin.

1. Push the repository to GitHub and create a Web Service on Koyeb from that repository. Select the `Dockerfile` builder at the repository root.
2. Select a region that supports Koyeb Volumes (currently Washington, D.C. or Frankfurt), use a standard instance (Free and Eco instances cannot use volumes), and keep the service scaled to one instance.
3. Create and attach a Koyeb Volume mounted at `/var/data`. Set `SQLITE_PATH` to `/var/data/unified-ai.sqlite`; do not store the database on the container's local filesystem. Koyeb Volumes are currently in public preview, have no redundancy, and require separate backups. See [Koyeb's volume limitations](https://www.koyeb.com/docs/reference/volumes).
4. Configure the exposed web port as `8000` and set the HTTP health check path to `/health`. Set these environment variables:
   - `NODE_ENV=production`
   - `PORT=8000`
   - `APP_URL` to the HTTPS URL Koyeb assigns to the service
   - `SQLITE_PATH=/var/data/unified-ai.sqlite`
   - `COOKIE_SECRET` to a new random secret
   - `CREDENTIAL_ENCRYPTION_KEY` to a base64-encoded random 32-byte key
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`
5. Add `<APP_URL>/api/auth/google/callback` as an authorized redirect URI for the Google OAuth client. If enabling Cloudflare, also set `CLOUDFLARE_CLIENT_ID`, `CLOUDFLARE_CLIENT_SECRET`, and `CLOUDFLARE_REDIRECT_URI=<APP_URL>/auth/cloudflare/callback`, and register that Cloudflare redirect URI.
6. Deploy the service. Keep the volume and `CREDENTIAL_ENCRYPTION_KEY` stable; losing either can cause data loss or make saved provider credentials unreadable.

Generate the two application secrets locally and enter them directly in Koyeb; do not commit them:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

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
- Puter is linked with the user's Puter sign-in token, verified by the server, and encrypted at rest. Puter is only used as a final inference fallback; its usage is attributed to the linked Puter account.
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
2. After Google sign-in, the app opens Providers. Users can link OpenRouter, Cloudflare, and Puter separately from that screen. Linking Puter prompts the user to sign in to their Puter account. Only members of the account that owns the private OAuth client can authorize Cloudflare; users must still approve access on Cloudflare. If multiple Cloudflare accounts are available, choose one from the account-selection screen.
3. Provider links and encrypted credentials persist in SQLite across server restarts. Cloudflare access tokens are refreshed when the OAuth server issues a refresh token. Existing Cloudflare links may need one relink after upgrading to save that token; Puter links made from the Providers screen are stored server-side.
4. Send a prompt from the Playground. The wrapper chooses the provider and model on the server; there is no provider-specific model panel. Check the Cloudflare dashboard's AI usage to confirm attribution.

## Playground (use case)
After at least one provider is linked, the Playground is available. The server chooses the provider, route, and model: it uses OpenRouter for the first 50 successful requests per user, then Cloudflare Workers AI. A provider succeeds only when it returns non-empty assistant content. If OpenRouter fails or returns empty content, the wrapper tries Cloudflare and then Puter; after the OpenRouter limit, Cloudflare is tried first and Puter is next. Missing providers are skipped, and if all linked providers fail the wrapper returns an error. Puter uses `gpt-5.4-nano` by default. Users cannot select or change the provider, route, or model. Requests go `client → POST /api/chat/completions → server (decrypts linked credentials and applies routing) → provider`. Streaming is not implemented; responses arrive whole.

The wrapper selects from free OpenRouter models and excludes batch-only models because they cannot be used with the chat completions endpoint. Model discovery and selection happen server-side. Requests that include `model`, `provider`, or routing controls are rejected. Cloudflare Workers AI may have separate charges. Puter fallback requests use the linked Puter account and are subject to that account's usage limits and terms.

## Wrapper API key
Each Google account receives one active wrapper API key automatically after Google sign-in. The user is then directed to Providers, where the key is available to copy and providers can be linked. The server stores the key encrypted with the user ID and keeps a SHA-256 hash for authentication. OpenRouter, Cloudflare, and Puter credentials are also stored encrypted with that user ID when linked.

Send requests to `POST /api/chat/completions` with the key as a Bearer token. The key identifies the Google account whose linked provider credentials and routing policy are used. Clients send only `messages`; the wrapper selects the provider, route, and model server-side. Requests containing `model`, `provider`, `router`, `route`, or `routing` fields are rejected. If Puter is used as a fallback, the wrapper uses Puter's configured default model.

```sh
curl "$APP_URL/api/chat/completions" \
  -H "Authorization: Bearer uai_YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"Hello"}]}'
```

The response contains only a `content` field; provider and model details are not exposed. The wrapper requests up to 4096 generated tokens per response; provider/model limits may be lower.
