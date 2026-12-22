import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// Dev server proxies /api to the API and adds the demo API key, mirroring what Nginx does in Docker.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '../..', '');
  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: env.API_URL ?? 'http://localhost:3000',
          headers: { 'X-API-Key': env.API_KEY ?? '' },
        },
      },
    },
  };
});
