// Renderer build (T02): bundles src/desktop/ui/index.html + React app into dist/ui/,
// which the Electron main process loads. Main-process code is compiled by tsc separately.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { previewApiPlugin } from './server/preview-api.mjs';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.join(rootDir, 'src/desktop/ui'),
  base: './',
  // Browser preview only (`vite dev`): the preview link lives at /api/*.
  // `vite build` never calls configureServer, so the packaged app has no HTTP
  // surface. See server/preview-api.mjs for the scope and its off switch.
  plugins: [react(), previewApiPlugin()],
  build: {
    outDir: path.join(rootDir, 'dist/ui'),
    emptyOutDir: true,
    target: 'chrome130',
  },
  server: {
    port: 5173,
    // Fail loudly instead of silently moving to another port: the preview
    // proxy and health check always talk to the assigned port.
    strictPort: true,
    host: true,
    // Freecode preview hostnames are injected at runtime; keep Vite's own host
    // checks when the variable is absent.
    allowedHosts: process.env.FREECODE_PREVIEW_HOST ? [process.env.FREECODE_PREVIEW_HOST] : [],
  },
});
