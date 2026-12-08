// Service worker: aplikacja działa offline, dane pobierane najpierw z sieci.
const CACHE = 'kakao-v8';
const SHELL = ['./', 'index.html', 'app.js', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'ant.html', 'ant.js', 'okazje.html', 'okazje.js', 'swipe.js', 'pulpit.html', 'pulpit.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // sieć najpierw (świeże dane i nowa wersja aplikacji), pamięć podręczna jako zapas offline
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); const key = u.pathname.endsWith('data.json') ? new Request(u.origin + u.pathname) : e.request; caches.open(CACHE).then(c => c.put(key, copy)); }
    return r;
  }).catch(() => caches.match(u.pathname.endsWith('data.json') ? new Request(u.origin + u.pathname) : e.request).then(r => r || caches.match('index.html'))));
});

// Powiadomienia o zmianie sygnału (wysyłane z GitHub Actions)
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Notowania', {
    body: d.body || 'Nowe dane w aplikacji.', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'kakao-signal', data: { url: d.url || './' }
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const url = new URL(e.notification.data?.url || './', self.registration.scope).href;
    for (const c of list) if ('focus' in c) return ('navigate' in c ? c.navigate(url).catch(() => c) : Promise.resolve(c)).then(w => (w || c).focus());
    return self.clients.openWindow(url);
  }));
});
