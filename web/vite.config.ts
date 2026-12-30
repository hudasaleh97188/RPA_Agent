import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': 'http://localhost:8787' } },
  build: { rollupOptions: { input: { index: resolve(__dirname, 'index.html'), playground: resolve(__dirname, 'playground.html') } } },
});
