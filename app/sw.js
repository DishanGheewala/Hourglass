// Hourglass service worker: shows reminder alerts even when the app is closed.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil((async () => {
    await self.registration.showNotification(d.title || 'Hourglass', {
      body: d.body || 'Time to log your day.',
      icon: 'icon-192.png',
      badge: 'icon-192.png',
      tag: d.tag || 'hourglass',
      renotify: true, // a new alert with the same tag still pops up (instead of replacing the old one silently)
      data: { url: d.url || '/app/' }
    });
    // tell any open Hourglass page that the alert reached this device (used by "Send me a test alert")
    for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) c.postMessage({ hgPush: d.tag || '' });
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/app/', self.location.origin).href;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) if (c.url.startsWith(self.location.origin + '/app')) {
      await c.focus();
      if (new URL(url).searchParams.get('week') === '1') c.postMessage({ hgOpen: 'week' }); // already open: switch it to the weekly summary
      return;
    }
    await self.clients.openWindow(url);
  })());
});
