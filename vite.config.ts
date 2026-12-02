import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';

const rootDir = import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname);

export default defineConfig(({ command }) => {
  return {
    base: command === 'build' ? process.env.VITE_BASE_PATH || './' : '/',
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets, .nojekyll, and 404.html SPA fallback into dist/ for GitHub Pages
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, 'dist');
          if (!fs.existsSync(distDir)) {
            return;
          }
          const noJekyllFile = path.resolve(distDir, '.nojekyll');
          fs.writeFileSync(noJekyllFile, '');

          const indexFile = path.resolve(distDir, 'index.html');
          const notFoundFile = path.resolve(distDir, '404.html');
          if (fs.existsSync(indexFile)) {
            fs.copyFileSync(indexFile, notFoundFile);
          }
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
