import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
// Proxy keeps cookies and OAuth callbacks same-origin in development.
export default defineConfig(({ mode }) => {
  const apiTarget = loadEnv(mode, '.', '').API_TARGET ?? 'http://localhost:4000';
  return { plugins: [react(), tailwindcss()], server: { port: 3000, proxy: { '/api': apiTarget, '/auth': apiTarget } } };
});
