import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';

// release builds patch Cargo.toml from the tag first
const version = /^version\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(new URL('../Cargo.toml', import.meta.url), 'utf8'))?.[1] ?? '';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { __WARREN_VERSION__: JSON.stringify(version) },
  server: {
    proxy: {
      '/api': { target: process.env.WARREN_API ?? 'https://127.0.0.1:8443', secure: false, changeOrigin: true },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 800 },
});
