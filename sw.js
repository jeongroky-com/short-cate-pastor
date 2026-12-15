const CACHE_NAME = "wsc-layperson-v15-fix1";
const ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./edge-tts-client.js",
  "./js/tts-engine.js",
  "./data/wsc-data.js",
  "./data/wsc-data.json",
  "./data/pastor-index.js",
  "./data/pastor-index.json",
  "./fonts/NotoSerifKR-Regular.woff",
  "./fonts/NotoSerifKR-Bold.woff",
  "./icons/wsc-32.png",
  "./icons/wsc-180.png",
  "./icons/wsc-192.png",
  "./icons/wsc-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.pathname.startsWith("/api/")) return;

  const isHtmlOrScript =
    event.request.mode === "navigate" ||
    url.pathname.endsWith(".html") ||
    url.pathname.endsWith(".js") ||
    url.pathname.endsWith(".webmanifest");

  if (isHtmlOrScript) {
    event.respondWith(
      fetch(event.request, { cache: "no-store" })
        .then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((res) => {
        const clone = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
        return res;
      }).catch(() => cached);
    })
  );
});
