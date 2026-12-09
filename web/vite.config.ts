import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Plugin } from 'vite';

// release builds patch Cargo.toml from the tag first
const version = /^version\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(new URL('../Cargo.toml', import.meta.url), 'utf8'))?.[1] ?? '';

function gzipDist(): Plugin {
  let outDir = '';
  return {
    name: 'warren-gzip-dist',
    apply: 'build',
    configResolved(c) {
      outDir = path.resolve(c.root, c.build.outDir);
    },
    closeBundle() {
      const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
      for (const f of walk(outDir)) {
        if (f.endsWith('.gz') || f.endsWith('.woff2')) continue;
        fs.writeFileSync(`${f}.gz`, zlib.gzipSync(fs.readFileSync(f), { level: 9 }));
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), gzipDist()],
  define: { __WARREN_VERSION__: JSON.stringify(version) },
  server: {
    proxy: {
      '/api': { target: process.env.WARREN_API ?? 'https://127.0.0.1:8443', secure: false, changeOrigin: true },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 800 },
});
