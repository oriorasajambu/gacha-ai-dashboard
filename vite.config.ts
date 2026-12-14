// The site is built from app/ into dist/. The registry is copied in as it is, so the browser reads the
// same policies and cell sets as ingest does, and the drop zone checks dropped files against them.

import react from '@vitejs/plugin-react';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const ROOT = import.meta.dirname;

function registryFiles(): Plugin {
  return {
    name: 'registry-files',
    async generateBundle() {
      const dir = join(ROOT, 'registry');
      for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const full = join(entry.parentPath, entry.name);
        this.emitFile({ type: 'asset', fileName: `registry/${relative(dir, full).split(sep).join('/')}`, source: await readFile(full) });
      }
    },
  };
}

export default defineConfig({
  root: join(ROOT, 'app'),
  // Relative, so the same build works at the Pages project path and at the root of `npm run dash`.
  base: './',
  plugins: [react(), registryFiles()],
  build: { outDir: join(ROOT, 'dist'), emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 2000 },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@duckdb/duckdb-wasm'] },
});
