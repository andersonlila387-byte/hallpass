// HallPass student offline shell. Keeps the exam pages and their scripts so a refresh still opens during a network break.
// Network first (a new release is picked up whenever the phone is online). Never touches the API: that is another address.
const V = 'hp-student-v1';
const isPage = (u) => /^\/(take|exam)(\/[A-Za-z0-9]+)?\/?$/.test(u.pathname);
const isAsset = (u) => /^\/_astro\//.test(u.pathname) || /\.(woff2?|png|webp|svg|webmanifest)$/.test(u.pathname);
const pageKey = (u) => new Request(u.origin + u.pathname.replace(/\/$/, ''));

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== V) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin !== self.location.origin) return;
  const page = r.mode === 'navigate' && isPage(u);
  if (!page && !(r.mode !== 'navigate' && isAsset(u))) return;
  const key = page ? pageKey(u) : r;
  e.respondWith((async () => {
    const c = await caches.open(V);
    try {
      const res = await fetch(r);
      if (res.ok) c.put(key, res.clone());
      return res;
    } catch {
      return (await c.match(key)) || Response.error();
    }
  })());
});
