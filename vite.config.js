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
        background_color: '#F3F4F7',
        theme_color: '#FFFFFF',
        // 안드로이드: 다크 모드일 때 상태 표시줄·아래 버튼 줄·시작 화면 색
        user_preferences: {
          color_scheme_dark: { theme_color: '#171A21', background_color: '#0E1015' },
        },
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
