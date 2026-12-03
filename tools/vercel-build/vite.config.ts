// Bundles the Vercel function (and every src module it imports) into one Node ESM file.
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    ssr: 'tools/vercel-build/function-entry.ts',
    outDir: '.vercel/output/functions/api/generate.func',
    emptyOutDir: true,
    target: 'node22',
    rollupOptions: { output: { entryFileNames: 'index.js', format: 'es' } },
  },
  ssr: { noExternal: true },
});
