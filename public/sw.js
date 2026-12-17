// Paite Daily service worker.
// Fresh copy first. The stored copy answers only when the network is gone, so
// the app still opens with no connection.
//
// An earlier version of this file trusted the stored copy first. That pinned
// the old styles and strings on every device that had visited, and hid every
// later deploy. Do not go back to that order. Raise CACHE when the shell
// changes, so the old store is dropped on activate.

const CACHE = "paite-daily-v243";

// The whole word list for offline dictionary search (public/dict.js); kept across shell versions.
const DICT = "paite-dict";

const SHELL = [
  "/",
  "/index.html",
  "/style.css",
  "/fonts.css",
  "/fonts/youngserif-latin.woff2",
  "/fonts/instrumentserif-italic-latin.woff2",
  "/fonts/instrumentserif-latin.woff2",
  "/fonts/inter-latin.woff2",
  "/contributors.css",
  "/strings.js",
  "/app.js",
  "/askcard.js",
  "/wotd.js",
  "/dict.js",
  "/play.js",
  "/chat.js",
  "/back.js",
  "/footer.js",
  "/mypuan.js",
  "/hear.js",
  "/grammar.js",
  "/track.js",
  "/theme.js",
  "/marks.js",
  "/editor.js",
  "/editor.css",
  "/whatsnew.js",
  "/week.js",
  "/milestone.js",
  "/shawl.js",
  "/christmas.js",
  "/home-fold.js",
  "/home-hello.js",
  "/home-zozam.js",
  "/mail.png",
  "/whatsapp.png",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // One missing file must not stop the install.
    await Promise.all(SHELL.map((url) => cache.add(url).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key !== CACHE && key !== DICT).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;

  // Only reads of our own pages and files. Answers must reach the server, and
  // the review and admin pages need someone signed in, so they are never cached.
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === "/api/dictionary/all") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.status === 200) (await caches.open(DICT)).put("/api/dictionary/all", response.clone()).catch(() => {});
        return response;
      } catch (error) {
        const hit = await (await caches.open(DICT)).match("/api/dictionary/all");
        if (hit) return hit;
        throw error;
      }
    })());
    return;
  }
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/review") || url.pathname.startsWith("/admin")) return;
  // A book's PDF is read in byte ranges (206), which a cache cannot store; it and the page pictures
  // (the browser's own cache keeps those) are not for offline copies.
  if (request.headers.has("range") || /^\/books\/[^/]+\/(file|download|page\/\d+)$/.test(url.pathname)) return;

  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response.status === 200) (await caches.open(CACHE)).put(request, response.clone()).catch(() => {});
      return response;
    } catch (error) {
      // Pages ask for files with a version tag (/style.css?v=146); offline, any stored copy of the file will do.
      const hit = (await caches.match(request)) || (await caches.match(request, { ignoreSearch: true }));
      if (hit) return hit;
      if (request.mode === "navigate") return (await caches.match("/index.html")) || Response.error();
      throw error;
    }
  })());
});
