import { defineConfig } from 'vite';

// 0X_DENS TruthLab — static, exportable build.
// `base: './'` keeps the exported bundle relocatable (any sub-path or offline file server).
export default defineConfig({
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    assetsInlineLimit: 4096,
    chunkSizeWarningLimit: 1800,
    sourcemap: false,
  },
});
