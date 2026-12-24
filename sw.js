"use strict";
// Keeps only this site's own files (pages, scripts, icons), never store data or sign-ins, which come from another address.
const CACHE = "store-files";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

async function keep(request, response) {
  if (!response.ok || response.redirected) return;
  const cache = await caches.open(CACHE), path = new URL(request.url).pathname;
  for (const old of await cache.keys()) if (new URL(old.url).pathname === path) await cache.delete(old);  // one version of each file
  await cache.put(request, response);
}

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  e.respondWith((async () => {
    const versioned = url.searchParams.has("v");  // the ?v= number goes up with every change, so these never go stale
    const saved = await (await caches.open(CACHE)).match(e.request, { ignoreSearch: !versioned });
    if (versioned && saved) return saved;
    try {
      const fresh = await fetch(e.request.mode === "navigate" ? url.href : e.request, { cache: "no-cache" });
      e.waitUntil(keep(e.request, fresh.clone()));
      return fresh;
    } catch (error) { if (saved) return saved; throw error; }
  })());
});
