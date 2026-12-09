// v2: the engine bundle now stores repeated Set-Cookie headers.
importScripts("/controller/controller.sw.js");

self.addEventListener("fetch", (event) => {
  if ($scramjetController.shouldRoute(event)) {
    event.respondWith($scramjetController.route(event));
  }
});

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("message", (event) => {
  // "keepalive" from the shell resets the service worker idle timer.
  if (event.data === "keepalive") return;
});
