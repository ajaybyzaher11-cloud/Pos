/* eslint-disable no-restricted-globals */
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

async function resolveNotificationIcon(rawIcon) {
  const fallback = '/pwa-192x192.png';
  if (!rawIcon || rawIcon === fallback) {
    return fallback;
  }
  try {
    const cached = await caches.match(rawIcon);
    if (cached && cached.ok) {
      return rawIcon;
    }
  } catch {
    // ignore cache lookup error
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 800);
    const res = await fetch(rawIcon, { signal: controller.signal, cache: 'force-cache' });
    clearTimeout(timer);
    if (res && res.ok) {
      return rawIcon;
    }
  } catch {
    // fallback immediately to precached app icon so background wakeup never stalls
  }
  return fallback;
}

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = { title: 'بازار كليوباترا', message: event.data.text() };
    }
  }

  const title = payload.title || 'بازار كليوباترا';
  const body = payload.message || 'يوجد إشعار جديد في النظام';
  const tag = payload.id || `cb-${Date.now()}`;
  const parsedTime = payload.created_at ? Date.parse(payload.created_at) : NaN;
  const timestamp = Number.isFinite(parsedTime) ? parsedTime : Date.now();

  event.waitUntil(
    Promise.all([
      self.registration.getNotifications({ tag }).catch(() => []),
      resolveNotificationIcon(payload.icon),
    ])
      .then(([existing, icon]) => {
        const alreadyShown =
          Array.isArray(existing) && existing.some((item) => item && item.silent !== true);
        return self.registration.showNotification(title, {
          body,
          icon,
          badge: '/notif-badge.png',
          tag,
          timestamp,
          renotify: !alreadyShown,
          silent: alreadyShown,
          requireInteraction: false,
          dir: 'rtl',
          lang: 'ar',
          vibrate: alreadyShown ? undefined : [250, 120, 250],
          data: payload,
        });
      })
      .catch(() =>
        self.registration.showNotification(title, {
          body,
          icon: '/pwa-192x192.png',
          tag: `cb-fb-${Date.now()}`,
          renotify: true,
          silent: false,
          requireInteraction: false,
          dir: 'rtl',
          lang: 'ar',
          vibrate: [250, 120, 250],
          data: payload,
        })
      )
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
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
