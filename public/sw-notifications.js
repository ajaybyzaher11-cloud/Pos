/* eslint-disable no-restricted-globals */
self.addEventListener('push', (event) => {
  if (!event.data) return;
  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { title: 'بازار كليوباترا', message: event.data.text() };
  }

  const title = payload.title || 'بازار كليوباترا';
  const body = payload.message || 'يوجد إشعار جديد في النظام';
  const tag = payload.id || `cb-${Date.now()}`;
  const icon = payload.icon || '/pwa-192x192.png';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      const hasVisibleClient = clientList.some((c) => c.visibilityState === 'visible');
      if (hasVisibleClient) {
        return undefined;
      }
      return self.registration.showNotification(title, {
        body,
        icon,
        badge: '/pwa-192x192.png',
        tag,
        renotify: true,
        silent: false,
        dir: 'rtl',
        lang: 'ar',
        vibrate: [200, 100, 200],
        data: payload,
      });
    })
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
