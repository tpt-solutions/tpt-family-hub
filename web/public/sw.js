// Service worker for tpt-family-hub (TPT Solutions, MIT OR Apache-2.0).
//
// Strategy: cache-first for same-origin GET requests, filled on first use, so
// the app shell (HTML, JS, CSS, icons) works offline after one online visit.
// Navigations that fail while offline fall back to the cached index.html.
// Network requests to other origins are never intercepted.

const CACHE = 'tpt-shell-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('tpt-shell-') && k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(request, { ignoreSearch: request.mode === 'navigate' });
      if (cached) return cached;
      try {
        const response = await fetch(request);
        if (response.ok && response.type === 'basic') {
          cache.put(request, response.clone());
        }
        return response;
      } catch (err) {
        if (request.mode === 'navigate') {
          const shell = await cache.match('index.html');
          if (shell) return shell;
        }
        throw err;
      }
    })(),
  );
});

// Reminders from the hub. The payload carries only a generic title, body and tag (see docs/adr/0023).
self.addEventListener('push', (event) => {
  let data = { title: 'tpt-family-hub', body: 'You have something coming up' };
  try {
    data = { ...data, ...event.data.json() };
  } catch {
    // Keep the generic text when the payload is not JSON.
  }
  event.waitUntil(self.registration.showNotification(data.title, { body: data.body, tag: data.tag }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow('./'));
});
