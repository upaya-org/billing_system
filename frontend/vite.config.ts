/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// The API sends no CORS headers (security 2.3: the browser talks to one origin).
// In development Vite proxies /v1, /health and /bff to the API so the app is same-origin,
// exactly as it will be behind the load balancer in production.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_');
  const target = env.VITE_API_PROXY_TARGET || 'http://localhost:3010';
  // changeOrigin: a remote target (nginx vhost) routes on Host; localhost targets don't care.
  const proxy = { target, changeOrigin: true, secure: false };
  return {
    plugins: [react()],
    server: {
      port: 5173,
      strictPort: true,
      proxy: { '/v1': proxy, '/health': proxy, '/bff': proxy, '/auth': proxy },
    },
    preview: { port: 4173, proxy: { '/v1': proxy, '/health': proxy, '/bff': proxy, '/auth': proxy } },
    build: {
      target: 'es2022',
      sourcemap: true,
      rollupOptions: {
        output: {
          // Long-lived vendor chunk; feature pages are split per route with React.lazy.
          manualChunks: (id) => (id.includes('node_modules') ? 'vendor' : undefined),
        },
      },
    },
    test: { environment: 'node', include: ['src/**/*.test.{ts,tsx}'] },
  };
});
