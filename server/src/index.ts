import express from 'express';
import cookieParser from 'cookie-parser';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { initDb } from './db.js';
import { chatRoutes } from './routes/chat.js';
import { cloudflareRoutes } from './routes/cloudflare.js';
import { auth, sameOrigin } from './routes/auth.js';
await initDb();
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (!origin || !config.corsOrigins.has(origin)) return next();
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.vary('Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
}, express.json(), cookieParser(config.cookieSecret), sameOrigin);
app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));
app.use('/api/auth', auth);
// Redirect URI registered with Cloudflare is <APP_URL>/auth/cloudflare/callback; forward into the shared provider routes.
app.get('/auth/cloudflare', (_q, r) => r.redirect('/api/auth/cloudflare/start'));
app.get('/auth/cloudflare/callback', (q, r) => r.redirect(`/api/auth/cloudflare/callback${q.url.slice(q.path.length)}`));
app.use('/api/providers/cloudflare', cloudflareRoutes);
app.use('/api', chatRoutes); // GET /api/models, POST /api/chat/completions (streaming not implemented)
if (config.prod) {
  const clientDist = resolve(dirname(fileURLToPath(import.meta.url)), '../../client/dist');
  if (!existsSync(resolve(clientDist, 'index.html'))) {
    throw new Error(`Built client not found at ${clientDist}`);
  }
  app.use(express.static(clientDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/auth' || req.path.startsWith('/auth/')) return next();
    res.sendFile(resolve(clientDist, 'index.html'));
  });
}
app.listen(config.port, () => console.log(`API on :${config.port}`));
