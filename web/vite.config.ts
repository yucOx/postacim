import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      // PGV_API_TARGET ile başka port/tarayıcıya yönlenir (ör. docker API
      // 4000'teyken dev sunucuyu 4010'da çalıştırma senaryosu)
      '/api': process.env.PGV_API_TARGET ?? 'http://localhost:4000',
      '/ws': { target: process.env.PGV_WS_TARGET ?? 'ws://localhost:4000', ws: true },
    },
  },
});
