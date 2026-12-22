// Trasportu e Sardigna — service worker minimale.
// Obiettivo: struttura dell'applicazione offline (shell + risorse statiche).
// Gli orari e le previsioni NON vengono mai messi in cache: ogni chiamata a
// Supabase o alle tile della mappa passa sempre dalla rete.
// Registra solo il percorso /sw.js; nessuna notifica in background.

const CACHE = 'trasportu-e-sardigna-v8'
const SHELL = ['/', '/boot.js', '/manifest.webmanifest', '/favicon.png', '/icons/icon-192.png']

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL).catch(() => undefined))
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)

  // Dati e cartografia: sempre dalla rete, mai in cache.
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/ctm-index')) return

  // Navigazione: rete prima, shell in cache come riserva offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone()
          caches.open(CACHE).then((cache) => cache.put('/', copy)).catch(() => undefined)
          return response
        })
        .catch(() => caches.match('/').then((cached) => cached || Response.error()))
    )
    return
  }

  // Risorse statiche dell'app (stesso giorno di deploy): cache prima.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached
      return fetch(request)
        .then((response) => {
          if (response.ok && response.type === 'basic') {
            const copy = response.clone()
            caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined)
          }
          return response
        })
        .catch(() => cached || Response.error())
    })
  )
})
