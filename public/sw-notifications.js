/* eslint-disable no-restricted-globals */
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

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
  const icon = payload.icon || '/pwa-192x192.png';

  event.waitUntil(
    self.registration
      .getNotifications({ tag })
      .then((existing) => {
        const alreadyShown = Array.isArray(existing) && existing.length > 0;
        return self.registration.showNotification(title, {
          body,
          icon,
          badge: '/pwa-192x192.png',
          tag,
          renotify: !alreadyShown,
          silent: alreadyShown,
          dir: 'rtl',
          lang: 'ar',
          vibrate: alreadyShown ? undefined : [250, 120, 250],
          data: payload,
        });
      })
      .catch(() =>
        self.registration.showNotification(title, {
          body,
          icon,
          badge: '/pwa-192x192.png',
          tag,
          renotify: true,
          silent: false,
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
  if (notif.kind) params.set('notifKind', String(notif.kind));
  if (notif.peer_id !== undefined && notif.peer_id !== null) {
    params.set('peerId', String(notif.peer_id));
  }
  const targetUrl = params.toString() ? `/?${params.toString()}` : '/';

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
