// Técnica CAV: guarda la pantalla y los logos para que la página abra sin señal en el circuito.
// Solo atiende /tecnica-cav.html y sus archivos; los datos (servidor de Google) nunca se guardan aquí.
var CACHE = "tecnica-cav-v2026.12.25-D";
var ARCHIVOS = ["/tecnica-cav.html", "/tecnica-cav.webmanifest", "/gp3-logo.png", "/cav-logo.png", "/app-admin-180.png", "/app-admin-192.png"];
self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(ARCHIVOS); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k.indexOf("tecnica-cav-") === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (e) {
  var u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== self.location.origin || ARCHIVOS.indexOf(u.pathname) < 0) return;
  if (u.pathname === "/tecnica-cav.html") {
    // Primero la red (para tener la última versión), pero con señal débil no se espera más de
    // 4 segundos: se muestra la copia guardada y la nueva queda para la próxima vez.
    var red = fetch(e.request).then(function (r) {
      if (r && r.ok) { var copia = r.clone(); caches.open(CACHE).then(function (c) { c.put("/tecnica-cav.html", copia); }); }
      return r;
    });
    var espera = new Promise(function (ok) { setTimeout(function () { caches.match("/tecnica-cav.html").then(function (r) { if (r) ok(r); }); }, 4000); });
    e.respondWith(Promise.race([red.catch(function () { return caches.match("/tecnica-cav.html").then(function (r) { return r || Promise.reject(new Error("sin copia")); }); }), espera]));
    e.waitUntil(red.catch(function () {}));
    return;
  }
  e.respondWith(caches.match(u.pathname).then(function (r) { return r || fetch(e.request); }));
});
