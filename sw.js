// Ubah versi cache setiap kali file aplikasi diperbarui.
const CACHE = "aether-ai-v1";
const SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.webmanifest",
  "./assets/icon.svg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  // Permintaan API (POST) tidak pernah di-cache.
  if (request.method !== "GET" || !request.url.startsWith("http")) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request));
  } else {
    event.respondWith(staleWhileRevalidate(event, request));
  }
});

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put("./index.html", response.clone());
    return response;
  } catch {
    return (await cache.match("./index.html")) || offlinePage();
  }
}

function staleWhileRevalidate(event, request) {
  return caches.open(CACHE).then(async (cache) => {
    const cached = await cache.match(request);
    const network = fetch(request).then((res) => {
      if (res.ok || res.type === "opaque") cache.put(request, res.clone());
      return res;
    });
    event.waitUntil(network.catch(() => {}));
    return cached || network.catch(() => new Response("", { status: 503 }));
  });
}

function offlinePage() {
  const html = `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>AETHER AI - Offline</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#000;color:#fff;font-family:system-ui,sans-serif;text-align:center;padding:24px">
<div><h1 style="color:#2f8cff">AETHER AI offline</h1>
<p>Tidak ada koneksi dan halaman ini belum tersimpan di cache.<br>Hubungkan internet lalu muat ulang.</p></div></body></html>`;
  return new Response(html, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } });
}
