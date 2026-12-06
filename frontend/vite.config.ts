import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const target = process.env.LABEL_API_ORIGIN ?? 'http://127.0.0.1:8080';
const proxy = { '/api/': target, '/v1/': target };

export default defineConfig({
  base: '/app/',
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeManifestIcons: false,
      manifest: {
        id: '/app/',
        name: 'Leftover Labels',
        short_name: 'Labels',
        theme_color: '#170c40',
        background_color: '#f8f3e8',
        display: 'standalone',
        scope: '/app/',
        start_url: '/app/',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
      workbox: {
        navigateFallback: '/app/index.html',
        navigateFallbackAllowlist: [/^\/app\/$/],
        globPatterns: ['**/*.{js,css,html,png,svg}'],
      },
    }),
  ],
  build: { target: 'safari16.4' },
  server: { proxy },
  preview: { proxy },
});
