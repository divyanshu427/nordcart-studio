import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // The browser calls /admin/... on THIS server (same origin, so no CORS);
    // Vite forwards it to the API. Override with API_PROXY_TARGET if needed.
    proxy: {
      '/admin': process.env.API_PROXY_TARGET ?? 'http://localhost:4001',
      '/auth': process.env.API_PROXY_TARGET ?? 'http://localhost:4001',
    },
  },
});
