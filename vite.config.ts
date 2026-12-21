import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

function resolveAppBuildId(command: 'build' | 'serve'): string {
  if (command !== 'build') {
    return 'dev';
  }
  const sha = process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || '';
  if (sha) {
    return `${sha.slice(0, 10)}-${Date.now().toString(36)}`;
  }
  return `b-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`;
}

export default defineConfig(({command}) => {
  const buildId = resolveAppBuildId(command);
  const builtAt = new Date().toISOString();
  let appVersion = '1.0.0';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as {
      version?: string;
    };
    if (pkg.version && pkg.version !== '0.0.0') {
      appVersion = pkg.version;
    }
  } catch {
    // ignore
  }

  return {
    define: {
      __APP_BUILD_ID__: JSON.stringify(buildId),
      __APP_VERSION__: JSON.stringify(appVersion),
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'prompt',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'notif-badge.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'offline.html',
        ],
        manifest: false,
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          globIgnores: ['sw-notifications.js'],
          navigateFallback: 'index.html',
          navigateFallbackDenylist: [
            /^\/api\//,
            /^\/ws/,
            /^\/manifest\.webmanifest/,
            /^\/app-version\.json/,
          ],
          cleanupOutdatedCaches: true,
          skipWaiting: true,
          clientsClaim: true,
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          runtimeCaching: [
            {
              urlPattern: /\/app-version\.json|\/api\/app-version/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'google-fonts-stylesheets',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-webfonts',
                cacheableResponse: { statuses: [0, 200] },
                expiration: {
                  maxEntries: 30,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
              },
            },
            {
              urlPattern: /^\/api\/system\/logo\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'cb-app-logos-v1',
                cacheableResponse: { statuses: [0, 200] },
                expiration: {
                  maxEntries: 30,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
              },
            },
            {
              urlPattern: /\/api\/(system\/settings|system\/app-icon\.png|manifest\.webmanifest)|\/manifest\.webmanifest/i,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'app-branding-live-v3',
                networkTimeoutSeconds: 4,
                cacheableResponse: { statuses: [0, 200] },
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 7,
                },
              },
            },
            {
              urlPattern: /^\/api\/files\/.*/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'app-files-cache',
                cacheableResponse: { statuses: [0, 200] },
                expiration: {
                  maxEntries: 30,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
        },
      }),
      // Prepends push/notification listeners synchronously at byte 0 of dist/sw.js
      // so Chromium/Android always registers 'push', 'notificationclick', and
      // 'pushsubscriptionchange' on cold wake instead of inside Workbox's async AMD define().
      {
        name: 'inline-sw-notifications-top-level',
        apply: 'build',
        closeBundle: {
          order: 'post',
          handler(error?: Error): void {
            if (error) {
              return;
            }
            const swPath = path.resolve(__dirname, 'dist', 'sw.js');
            const notifPath = path.resolve(__dirname, 'public', 'sw-notifications.js');
            if (!fs.existsSync(swPath) || !fs.existsSync(notifPath)) {
              return;
            }
            const swCode = fs.readFileSync(swPath, 'utf8');
            const notifCode = fs.readFileSync(notifPath, 'utf8');
            const rev = crypto.createHash('sha256').update(notifCode).digest('hex').slice(0, 12);
            const marker = '/* push-sw-rev:';
            if (swCode.startsWith(marker)) {
              return;
            }
            const combined = `/* push-sw-rev:${rev} */\n(function(){\n${notifCode}\n})();\n${swCode}`;
            fs.writeFileSync(swPath, combined, 'utf8');
          },
        },
      },
      // Writes dist/app-version.json so installed PWAs detect updates reliably after every deploy.
      {
        name: 'emit-app-version-json',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          if (fs.existsSync(distDir)) {
            fs.writeFileSync(
              path.join(distDir, 'app-version.json'),
              JSON.stringify({ buildId, version: appVersion, builtAt }, null, 2),
              'utf8'
            );
          }
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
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
