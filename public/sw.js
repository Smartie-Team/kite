// Keeps the app itself available offline. Messages come from the client's own store, never from here.
const CACHE = "kite-shell-v1";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["./", "./icon-192.png"])).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("kite-shell-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin || !url.href.startsWith(self.registration.scope) || url.pathname.startsWith("/_matrix/")) return;
  if (request.mode === "navigate") {
    // Newest version first, so an update shows on the next load; the cached page covers being offline.
    e.respondWith(fetch(request).then((res) => {
      if (res.ok && !url.search) {
        const copy = res.clone();
        e.waitUntil(caches.open(CACHE).then((c) => c.put("./", copy)));
      }
      return res;
    }).catch(() => caches.match("./")));
    return;
  }
  // The speech engine keeps its name between versions, so the cached copy is only for being offline.
  if (url.pathname.includes("/speech/")) {
    e.respondWith(fetch(request).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        e.waitUntil(caches.open(CACHE).then((c) => c.put(request, copy)));
      }
      return res;
    }).catch(() => caches.match(request)));
    return;
  }
  if (!url.pathname.includes("/assets/")) return;
  // Built assets have a content hash in their name, so a cached copy is always the right one.
  e.respondWith(caches.match(request).then((hit) => hit ?? fetch(request).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      e.waitUntil(caches.open(CACHE).then((c) => c.put(request, copy)).then(trim));
    }
    return res;
  })));
});
/** Drops the oldest assets left behind by earlier versions. */
async function trim() {
  const c = await caches.open(CACHE);
  const keys = (await c.keys()).filter((r) => r.url.includes("/assets/"));
  await Promise.all(keys.slice(0, Math.max(0, keys.length - 150)).map((k) => c.delete(k)));
}
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const data = e.notification.data ?? {};
  if (e.action === "read") {
    e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => list[0]?.postMessage({ type: "read", about: data })));
    return;
  }
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    const open = list[0];
    if (!open) return self.clients.openWindow("./");
    open.postMessage({ type: "open-room", roomId: data.roomId, threadId: data.threadId });
    return open.focus();
  }));
});
