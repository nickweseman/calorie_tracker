import { execSync } from 'node:child_process';
import { defineConfig } from 'vite';

/**
 * Identify the build so the app can say which version it is running -- useful
 * when a phone has been holding a stale service worker and you need to know
 * whether a fix has actually reached it.
 *
 * Inside the Docker image there is no .git directory, so the commit arrives as
 * a build argument instead; git is only consulted for local builds.
 */
function commitSha(): string {
  const fromEnv = process.env.SOURCE_COMMIT ?? process.env.GIT_COMMIT;
  if (fromEnv) return fromEnv.slice(0, 7);
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}
/**
 * When the last commit was made. Only knowable where git is: in the Docker
 * build there is no history, and the app falls back to the build time,
 * which in production is within a minute of the push that triggered it.
 */
function commitTime(): string {
  try {
    return execSync('git log -1 --format=%cI', { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // autoUpdate, not prompt. Under 'prompt' the new worker installs and
      // then waits for every client to close before activating -- which on a
      // phone essentially never happens, so refreshing kept serving the old
      // cache indefinitely. The new worker now claims control as soon as it is
      // ready, and the toast tells you to reload to pick up the new code.
      registerType: 'autoUpdate',
      includeAssets: ['favicon.png', 'apple-touch-icon.png'],
      manifest: {
        name: 'Body Tracker',
        short_name: 'Body Tracker',
        description: 'Calorie and macro tracker',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#0f131a',
        theme_color: '#0f131a',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // Phase 13 WS10: precache the shell only; exclude heavy WASM and
        // Trends/Recharts chunks from precache (runtime-cached on first use).
        globPatterns: ['**/*.{js,css,html,png,woff2}'],
        globIgnores: ['**/Trends-*.js'],
        runtimeCaching: [
          {
            // Only cache content-hashed Vite chunks under /assets/ so deploys never serve stale JS/WASM.
            urlPattern: /\/assets\/[^/]+-[A-Za-z0-9_-]{6,}\.(?:wasm|js)$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'lazy-chunks-v1',
              expiration: { maxEntries: 30, maxAgeSeconds: 30 * 24 * 60 * 60 },
            },
          },
        ],
        navigateFallback: '/index.html',
        // Everything the server, not the SPA, is responsible for. The OAuth
        // consent screen is the one that bites: it is a real navigation to a
        // server-rendered page, so without this the installed worker answers
        // it from cache with the app shell and the sign-in never completes.
        navigateFallbackDenylist: [
          /^\/api\//,
          /^\/cdn-cgi\//,
          /^\/oauth\//,
          /^\/\.well-known\//,
          /^\/mcp/,
          /^\/v1\//,
          /^\/register/,
        ],
        cleanupOutdatedCaches: true,
        // Take over from the previous worker immediately rather than waiting
        // for all tabs to close.
        skipWaiting: true,
        clientsClaim: true,
        // Recharts alone is over the 2MB default.
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
      devOptions: { enabled: false },
    }),
  ],
  server: {
    // In dev the SPA and API are separate origins; proxying keeps the session
    // cookie same-origin, matching how production serves both from one process.
    proxy: {
      '/api': { target: 'http://localhost:3000', changeOrigin: true },
    },
  },
  define: {
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __COMMIT_SHA__: JSON.stringify(commitSha()),
    __COMMIT_TIME__: JSON.stringify(commitTime()),
  },
  build: { outDir: 'dist', sourcemap: false },
});
