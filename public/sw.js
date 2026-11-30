// Service worker : affiche les rappels de prière envoyés par le serveur
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data?.text() }; }
  const title = data.title || "🙏 Ton créneau de prière";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || "Ton créneau de prière approche.",
      icon: "img/icon-192.png",
      badge: "img/icon-192.png",
      tag: data.tag,
      renotify: true,
      vibrate: [200, 100, 200],
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) if ("focus" in c) return c.focus();
      return self.clients.openWindow("./");
    })
  );
});
