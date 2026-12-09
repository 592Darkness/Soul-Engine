/* Soul Engine PWA Service Worker Notification Handlers */

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const soulId = data.soulId || '';
  const targetUrl = data.url || (soulId ? `/?soulId=${encodeURIComponent(soulId)}` : '/');

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsList) => {
      for (const client of clientsList) {
        if ('focus' in client) {
          client.postMessage({ type: 'OPEN_SOUL_THREAD', soulId });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});

self.addEventListener('push', (event) => {
  if (!event.data) return;
  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { title: 'Soul Engine', body: event.data.text() };
  }
  const title = payload.title || 'Soul Engine';
  const body = payload.body || 'New message waiting for you';
  const soulId = payload.soulId || '';

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: payload.icon || '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      tag: soulId ? `soul-msg-${soulId}` : 'soul-engine-msg',
      renotify: true,
      data: {
        soulId,
        url: soulId ? `/?soulId=${encodeURIComponent(soulId)}` : '/',
      },
    })
  );
});
