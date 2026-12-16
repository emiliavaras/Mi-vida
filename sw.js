/* Mi vida: abre al instante, funciona sin internet y muestra los avisos */
const V = 'mv-v5';
const SHELL = ['./', 'index.html', 'mv.js', 'config.js', 'lib/supabase.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-180.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).catch(() => {})); self.skipWaiting() });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())) });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  const mine = u.origin === location.origin, font = /fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);
  if (e.request.method !== 'GET' || !(mine || font)) return;
  e.respondWith(caches.open(V).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: mine });
    if (font && hit) return hit;
    // la versión nueva si llega rápido; si no hay internet o tarda, lo guardado
    const net = fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok || r.type === 'opaque') c.put(e.request, r.clone()); return r }).catch(() => null);
    if (!hit) return (await net) || (mine ? c.match('index.html') : Response.error());
    const quick = await Promise.race([net, new Promise(r => setTimeout(() => r(null), 2500))]);
    if (!quick) e.waitUntil(net);
    return quick || hit;
  }));
});
self.addEventListener('push', e => {
  let d = {}; try { d = e.data.json() } catch (x) { d = { body: e.data && e.data.text() } }
  e.waitUntil(self.registration.showNotification(d.title || 'Mi vida', { body: d.body || '', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: d.tag, data: { url: d.url || './' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data && e.notification.data.url || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => { for (const w of ws) { if ('focus' in w) { w.navigate && w.navigate(url).catch(() => {}); return w.focus() } } return self.clients.openWindow(url) }));
});
