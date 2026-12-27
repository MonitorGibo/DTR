/* ============================================================================
   WorkPulse DTR - Service Worker (sw.js)
   Caches all app shell files for 100% offline availability.
   ============================================================================ */

const CACHE_NAME = "workpulse-dtr-v1";
const APP_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./db.js",
  "./sync.js",
  "./dtr-engine.js",
  "./app.js",
  "./manifest.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  // Bypass non-GET and external cloud API sync requests
  if (req.method !== "GET" || req.url.includes("supabase.co")) {
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req)
        .then((res) => {
          if (res && res.status === 200 && res.type === "basic") {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match("./index.html"));
    })
  );
});