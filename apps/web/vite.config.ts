import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // In development, the browser calls /api/... on the Vite server, and Vite
    // forwards it to the API. Same origin for the browser means no CORS setup
    // and cookies just work.
    proxy: { '/api': 'http://localhost:4000' },
  },
});
