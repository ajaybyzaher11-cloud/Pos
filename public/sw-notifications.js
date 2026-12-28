/* eslint-disable no-restricted-globals */
const DYNAMIC_BADGE_PATH = '/api/system/dynamic-badge.png';
const DYNAMIC_BADGE_CACHE_NAME = 'cb-dynamic-badge-v1';
const APP_LOGOS_CACHE_NAME = 'cb-app-logos-v1';
const LIVE_HTML_CACHE_NAME = 'cb-html-live-v1';
const recentPushTags = new Map();

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.delete(LIVE_HTML_CACHE_NAME).catch(() => {})
  );
});

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (event.data.type === 'PRECACHE_BRANDING') {
    const urls = [event.data.iconUrl, event.data.badgeUrl].filter(
      (u) => typeof u === 'string' && u.startsWith('/')
    );
    if (urls.length > 0) {
      event.waitUntil(
        caches
          .open(APP_LOGOS_CACHE_NAME)
          .then((cache) =>
            Promise.allSettled(
              urls.map(async (u) => {
                const hit = await cache.match(u);
                if (hit && hit.ok) return;
                const res = await fetch(u, { cache: 'force-cache' });
                if (res && res.ok) {
                  await cache.put(u, res.clone());
                }
              })
            )
          )
          .catch(() => {})
      );
    }
  }
});

self.addEventListener('fetch', (event) => {
  try {
    const reqUrl = new URL(event.request.url);
    if (reqUrl.pathname === DYNAMIC_BADGE_PATH) {
      event.respondWith(
        caches.open(DYNAMIC_BADGE_CACHE_NAME).then(async (cache) => {
          const cached = await cache.match(DYNAMIC_BADGE_PATH);
          if (cached) return cached;
          return fetch('/notif-badge.png');
        })
      );
      return;
    }

    if (
      event.request.method === 'GET' &&
      event.request.mode === 'navigate' &&
      reqUrl.origin === self.location.origin &&
      !reqUrl.pathname.startsWith('/api/') &&
      !reqUrl.pathname.startsWith('/ws') &&
      reqUrl.pathname !== '/manifest.webmanifest' &&
      reqUrl.pathname !== '/app-version.json' &&
      reqUrl.pathname !== '/sw.js' &&
      reqUrl.pathname !== '/sw-notifications.js'
    ) {
      event.respondWith(
        (async () => {
          try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            let fresh;
            try {
              fresh = await fetch(reqUrl.toString(), {
                cache: 'no-store',
                credentials: 'same-origin',
                headers: { Accept: 'text/html,application/xhtml+xml' },
                signal: controller.signal,
              });
            } finally {
              clearTimeout(timer);
            }
            if (fresh && fresh.ok && (fresh.headers.get('content-type') || '').includes('text/html')) {
              const htmlCache = await caches.open(LIVE_HTML_CACHE_NAME);
              await htmlCache.put('/index.html', fresh.clone()).catch(() => {});
              return fresh;
            }
            if (fresh) return fresh;
          } catch {
            // Network unavailable or slow — fall back to cached shell
          }
          try {
            const htmlCache = await caches.open(LIVE_HTML_CACHE_NAME);
            const liveCached = await htmlCache.match('/index.html');
            if (liveCached) return liveCached;
          } catch {
            // ignore
          }
          const precached = (await caches.match('/index.html')) || (await caches.match('/offline.html'));
          if (precached) return precached;
          return fetch(reqUrl.toString());
        })()
      );
    }
  } catch {
    // ignore URL parse error
  }
});

// Cache-only lookup during background push so Android/MIUI never kills the SW waiting on network or OffscreenCanvas.
async function getCachedAssetOrFallback(url, fallback) {
  if (!url || url === fallback) return fallback;
  try {
    const cached = await caches.match(url);
    if (cached && cached.ok) return url;
  } catch {
    // ignore cache lookup errors
  }
  return fallback;
}

async function resolveFastNotificationBadge(rawBadge, hasCustomIcon, hasCustomBadge) {
  if (hasCustomBadge && rawBadge && rawBadge !== '/notif-badge.png') {
    const hit = await getCachedAssetOrFallback(rawBadge, '');
    if (hit) return hit;
  }
  if (hasCustomIcon) {
    try {
      const badgeCache = await caches.open(DYNAMIC_BADGE_CACHE_NAME);
      const cachedDynamic = await badgeCache.match(DYNAMIC_BADGE_PATH);
      if (cachedDynamic && cachedDynamic.ok) {
        return DYNAMIC_BADGE_PATH;
      }
    } catch {
      // ignore
    }
  }
  return '/notif-badge.png';
}

function warmBrandingCacheInBackground(iconUrl, badgeUrl) {
  const urls = [iconUrl, badgeUrl].filter(
    (u) => typeof u === 'string' && u.startsWith('/') && u !== '/pwa-192x192.png' && u !== '/notif-badge.png'
  );
  if (urls.length === 0) return Promise.resolve();
  return caches
    .open(APP_LOGOS_CACHE_NAME)
    .then((cache) =>
      Promise.allSettled(
        urls.map(async (u) => {
          const hit = await cache.match(u);
          if (hit && hit.ok) return;
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 3000);
          try {
            const res = await fetch(u, { signal: controller.signal, cache: 'force-cache' });
            if (res && res.ok) await cache.put(u, res.clone());
          } finally {
            clearTimeout(timer);
          }
        })
      )
    )
    .catch(() => {});
}

function buildCompactNotifItem(n) {
  return {
    id: String(n?.id || `cb-${Date.now()}`),
    kind: n?.kind || 'NOTE',
    title: String(n?.title || 'إشعار جديد'),
    message: String(n?.message || ''),
    peer_id: n?.peer_id ?? null,
    created_at: n?.created_at || new Date().toISOString(),
  };
}

function pruneRecentPushTags(now) {
  for (const [k, ts] of recentPushTags.entries()) {
    if (now - ts > 60000) recentPushTags.delete(k);
  }
}

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      try {
        payload = { title: 'إدارة المبيعات والمخزون', message: event.data.text() };
      } catch {
        payload = {};
      }
    }
  }

  const brandName = String(payload.brandName || '').trim() || 'إدارة المبيعات والمخزون';
  const title = String(payload.title || brandName);
  const body = String(payload.message || 'يوجد إشعار جديد في النظام');
  const notifId = String(payload.id || `cb-${Date.now()}`);
  const eventKey = String(payload.pushEventId || notifId);
  const notifTag = `cb-${eventKey}`;
  const parsedTime = payload.created_at ? Date.parse(payload.created_at) : NaN;
  const timestamp = Number.isFinite(parsedTime) ? parsedTime : Date.now();
  const hasCustomIcon = Boolean(payload.icon && payload.icon !== '/pwa-192x192.png');
  const hasCustomBadge =
    typeof payload.hasCustomBadge === 'boolean'
      ? payload.hasCustomBadge
      : Boolean(payload.badge && payload.badge !== '/notif-badge.png');

  const work = (async () => {
    const now = Date.now();
    pruneRecentPushTags(now);

    const withFastTimeout = (promise, ms, fallback) =>
      Promise.race([
        promise.catch(() => fallback),
        new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
      ]);

    const [icon, badge, openNotifs] = await Promise.all([
      withFastTimeout(getCachedAssetOrFallback(payload.icon, '/pwa-192x192.png'), 1200, '/pwa-192x192.png'),
      withFastTimeout(resolveFastNotificationBadge(payload.badge, hasCustomIcon, hasCustomBadge), 1200, '/notif-badge.png'),
      withFastTimeout(self.registration.getNotifications({ tag: notifTag }), 1200, []),
    ]);

    const duplicateShown =
      recentPushTags.has(notifTag) || (Array.isArray(openNotifs) && openNotifs.length > 0);
    if (duplicateShown) {
      return undefined;
    }
    recentPushTags.set(notifTag, now);

    const item = buildCompactNotifItem({ ...payload, id: notifId, title, message: body });

    await self.registration.showNotification(title, {
      body,
      icon,
      badge: badge || '/notif-badge.png',
      tag: notifTag,
      timestamp,
      renotify: true,
      silent: false,
      requireInteraction: false,
      dir: 'rtl',
      lang: 'ar',
      vibrate: [250, 120, 250],
      data: {
        ...payload,
        id: notifId,
        pushEventId: eventKey,
        items: [item],
        seenIds: [notifId, eventKey],
      },
    });

    // Warm custom icon/badge cache asynchronously AFTER the notification is already displayed.
    void warmBrandingCacheInBackground(payload.icon, hasCustomBadge ? payload.badge : undefined);
    return undefined;
  })().catch(() =>
    self.registration.showNotification(title, {
      body,
      icon: '/pwa-192x192.png',
      badge: '/notif-badge.png',
      tag: notifTag,
      renotify: true,
      silent: false,
      requireInteraction: false,
      dir: 'rtl',
      lang: 'ar',
      vibrate: [250, 120, 250],
      data: {
        ...payload,
        id: notifId,
        pushEventId: eventKey,
      },
    })
  );

  event.waitUntil(work);
});

// Automatically rotate expiring push subscriptions in the background so delivery never stops when the app is closed.
self.addEventListener('pushsubscriptionchange', (event) => {
  const oldSub = event.oldSubscription;
  const oldEndpoint = oldSub && oldSub.endpoint ? String(oldSub.endpoint) : '';
  const appServerKey = oldSub && oldSub.options ? oldSub.options.applicationServerKey : null;
  if (!oldEndpoint || !appServerKey) {
    return;
  }

  event.waitUntil(
    self.registration.pushManager
      .subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey,
      })
      .then(async (newSub) => {
        const json = newSub.toJSON();
        if (!json.endpoint || !json.keys || !json.keys.p256dh || !json.keys.auth) return;
        await fetch('/api/push/rotate', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            oldEndpoint,
            endpoint: json.endpoint,
            keys: {
              p256dh: json.keys.p256dh,
              auth: json.keys.auth,
            },
          }),
        });
      })
      .catch(() => {})
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notif = event.notification.data || {};
  const params = new URLSearchParams();
  params.set('source', 'pwa');
  if (notif.kind) params.set('notifKind', String(notif.kind));
  if (notif.peer_id !== undefined && notif.peer_id !== null) {
    params.set('peerId', String(notif.peer_id));
  }
  const targetUrl = `/?${params.toString()}`;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          client.postMessage({ type: 'NOTIFICATION_CLICK', notification: notif });
          return undefined;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
