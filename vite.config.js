import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: './',
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icons/*.png', 'icons/icon.svg'],
      manifest: {
        name: '나의 플래너',
        short_name: '플래너',
        description: '구글 캘린더와 동기화되는 달력 플래너',
        lang: 'ko',
        start_url: './',
        scope: './',
        display: 'standalone',
        background_color: '#F7F8FA',
        theme_color: '#FFFFFF',
        icons: [
          { src: 'icons/app-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/app-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/app-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,svg}'],
        navigateFallbackDenylist: [/^\/__/],
      },
    }),
  ],
});
