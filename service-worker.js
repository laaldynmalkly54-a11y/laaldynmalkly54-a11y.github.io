const CACHE_NAME = "world-woman-store-v33";
const APP_FILES = ["./", "./index.html", "./my-world.html", "./queen-radar.html", "./queen-assistant.html", "./weekly-challenges.html", "./rewards.html", "./queen-box.html", "./privacy.html", "./manifest.json", "./world-woman-theme.css?v=19", "./world-woman-layout.css?v=1", "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png", "./icon.webp", "./icon.svg"];
self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_FILES)));
  self.skipWaiting();
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))));
  self.clients.claim();
});
self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (_) {
    data = { body: event.data ? event.data.text() : "لديك تنبيه جديد من عالم المرأة" };
  }
  const title = data.title || "رادار الملكة 👑";
  const options = {
    body: data.body || "لديك تحديث جديد في عالم المرأة",
    icon: "./icon-192.png",
    badge: "./icon-192.png",
    tag: data.tag || "queen-radar-push",
    renotify: true,
    data: { url: data.url || "./queen-radar.html" }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "./queen-radar.html", self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) { await client.focus(); if ("navigate" in client) await client.navigate(target); return; }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET" || new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(fetch(event.request).then(response => {
    if (response && response.ok) {
      const copy = response.clone();
      caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
    }
    return response;
  }).catch(() => caches.match(event.request).then(cached => cached || caches.match("./index.html"))));
});
