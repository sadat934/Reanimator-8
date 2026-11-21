// Bundles the gallery build tool into one Node ESM file (src imports are extensionless, src/llm uses ?raw).
import { defineConfig } from 'vite';
export default defineConfig({
  build: {
    ssr: 'tools/gallery-build/build.ts',
    outDir: 'tools/gallery-build/dist',
    emptyOutDir: true,
    target: 'node20',
    rollupOptions: { output: { entryFileNames: 'gallery-build.mjs', format: 'es' } },
  },
  ssr: { noExternal: true },
});
