// Home Buyer AI service worker: makes the app installable and loads offline.
const CACHE = "hba-v7";
const ASSETS = ["/", "/index.html", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/maskable-512.png", "/icons/mark-256.png", "/img/red1-logo.png", "/reports.js", "/areas"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  // Only handle the app's own files; leave the API and other sites (Google Sheets) alone.
  if (req.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  // Network first for pages so updates show up; fall back to cache offline.
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone();
        const key = url.pathname === "/" ? "/index.html" : url.pathname;
        if (res.ok) caches.open(CACHE).then((c) => c.put(key, copy));
        return res;
      }).catch(() => caches.match(url.pathname === "/" ? "/index.html" : url.pathname).then((hit) => hit || caches.match("/index.html")))
    );
    return;
  }
  if (url.pathname === "/reports.js") {
    e.respondWith(fetch(req).then((res) => { const copy = res.clone(); if (res.ok) caches.open(CACHE).then((c) => c.put(req, copy)); return res; }).catch(() => caches.match(req)));
    return;
  }
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
});
