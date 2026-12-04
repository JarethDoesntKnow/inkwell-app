import { generateManifests } from '../../scripts/generate-module-manifests.mjs';

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { prefetchWorkspace } from './prefetch-workspace.js';
import { retryImports } from './retry-imports.js';
import { VitePWA } from 'vite-plugin-pwa';

const API = process.env.INKWELL_API || 'http://localhost:8787';

generateManifests();

export default defineConfig({
  plugins: [
    react(),
    retryImports(),
    prefetchWorkspace(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: null,
      includeAssets: ['icon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'],
      manifest: {
        name: 'Inkwell',
        short_name: 'Inkwell',
        description: 'Self-hosted collaborative screenwriting',
        theme_color: '#1e1e1e',
        background_color: '#1e1e1e',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
      },
      workbox: {
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/collab/],
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,ttf}'],
        runtimeCaching: [
          { urlPattern: /\/fonts\//, handler: 'CacheFirst', options: { cacheName: 'fonts', expiration: { maxEntries: 20 } } },
          { urlPattern: /\/dict\//, handler: 'CacheFirst', options: { cacheName: 'dictionaries', expiration: { maxEntries: 20 } } },
        ],
      },
      devOptions: { enabled: false },
    }),
  ],
  server: {
    port: Number(process.env.WEB_PORT || 5173),
    strictPort: true,
    proxy: {
      '/api': { target: API, changeOrigin: false },
      '/fonts': { target: API },
      '/dict': { target: API },
      '/collab': { target: API.replace(/^http/, 'ws'), ws: true },
    },
  },
  build: { manifest: true, target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 2500 },
  worker: { format: 'es' },
});
