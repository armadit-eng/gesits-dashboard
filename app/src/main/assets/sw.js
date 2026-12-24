// ═══════════════════════════════════════════════════════
// Gesits Nav — Service Worker
// Caching: app shell (biar PWA-nya bisa dibuka offline) +
// tile peta (biar rute yang pernah dilewati tetap muncul
// walau sinyal lemah/hilang). Data dinamis (rute, geocode,
// cuaca) SENGAJA tidak di-cache — selalu 'v5'fresh.
// ═══════════════════════════════════════════════════════

// Naikkan VERSION ini setiap kali deploy perubahan baru ke GitHub.
// Browser bakal deteksi sw.js berubah → toast "Update tersedia" muncul di app.
const VERSION     = 'v1.0.1.178';
const SHELL_CACHE = `gesits-shell-${VERSION}`;
const TILE_CACHE  = 'gesits-tiles-v2.7.0';
const STATIC_CDN_CACHE = 'gesits-cdn-v1';
const TILE_CACHE_MAX = 600; // batas jumlah tile tersimpan, biar storage HP nggak penuh

const SHELL_FILES = [
  './',
  './index.html',
  './css/main.css',
  './css/overrides.css',
  './js/app-core.js',
  './js/stats.js',
  './js/updater.js',
  './js/esp32-gmap.js',
  './js/ar-maps.js',
  './js/extra-features.js',
  './js/rider-pro.js',
  './js/touring-poster.js',
  './js/ride-energy-profiler.js',
  './js/replay-rain.js',
  './js/riding-audio.js',
  './js/community-spots.js',
  './js/prayer-alert.js',
  './js/mid-preview.js',
  './js/touring-suite.js',
  './js/public-transit.js',
  './js/motion.js',
  './charging_molis_indonesia.json',
  './firmware/gesits_can_minimal.ino',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './qris-donasi.png',
];

const STATIC_CDN_HOSTS = [
  'unpkg.com',
  'cdn.jsdelivr.net',
];

// Host tile peta — di-cache cache-first (Mapbox + basemap raster statis).
// OpenFreeMap (tiles.openfreemap.org) /planet tidak di-cache di SW, tetapi /fonts & /sprites
// di-cache agar label peta PMTiles tetap muncul saat offline.
const TILE_HOSTS = [
  'api.mapbox.com',
  'tile.openstreetmap.org',
  'a.tile.openstreetmap.org',
  'b.tile.openstreetmap.org',
  'c.tile.openstreetmap.org',
  'a.tile.openstreetmap.fr',
  'b.tile.openstreetmap.fr',
  'server.arcgisonline.com',
];

// Host data dinamis — JANGAN disentuh sama sekali, selalu langsung ke network
const NO_CACHE_HOSTS = [
  'nominatim.openstreetmap.org',
  'router.project-osrm.org',
  'api.open-meteo.com',
  'api.openchargemap.io',
  'api.rainviewer.com',
  'tilecache.rainviewer.com',
  'api.commute.shiorilabs.id',
  'api.comuline.com',
  'booking.kai.id',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_FILES))
      .catch(() => {}) // jangan sampai gagal install gara-gara satu file precache gagal
  );
  // SENGAJA tidak skipWaiting() di sini — SW baru ditahan di state "waiting"
  // sampai user klik "Update" di toast (lihat index.html: applyUpdate()).
});

// Dipanggil dari index.html saat user klik tombol "Update" di toast
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(
        names.filter((n) => n !== SHELL_CACHE && n !== TILE_CACHE && n !== STATIC_CDN_CACHE && n !== 'gesits-map-tiles-v1')
             .map((n) => caches.delete(n))
      )
    )
  );
  self.clients.claim();
});

function hostMatches(hostname, list){
  return list.some((h) => hostname === h || hostname.endsWith('.' + h));
}

async function trimCache(cacheName, maxItems){
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  const excess = keys.length - maxItems;
  if (excess > 0) {
    for (let i = 0; i < excess; i++) await cache.delete(keys[i]);
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return; // jangan campur tangan request non-GET

  let url;
  try { url = new URL(req.url); } catch (e) { return; }

  if (url.pathname === '/pmtiles-file') return;

  // Data dinamis (rute/geocode/cuaca/elevasi/version.json) → selalu network langsung
  if (hostMatches(url.hostname, NO_CACHE_HOSTS) || url.pathname.endsWith('/version.json')) return;

  // Library peta CDN (MapLibre GL JS/CSS) & font/sprite peta statis → cache-first
  if (hostMatches(url.hostname, STATIC_CDN_HOSTS) ||
      (url.hostname === 'tiles.openfreemap.org' && (url.pathname.startsWith('/fonts/') || url.pathname.startsWith('/sprites/')))) {
    event.respondWith(
      caches.open(STATIC_CDN_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        try {
          const res = await fetch(req);
          if (res && (res.ok || res.type === 'opaque')) {
            cache.put(req, res.clone());
          }
          return res;
        } catch (e) {
          return cached || Response.error();
        }
      })
    );
    return;
  }

  // Tile peta → cache-first, simpan hasil baru ke tile cache (dengan batas ukuran)
  if (hostMatches(url.hostname, TILE_HOSTS)) {
    event.respondWith(
      caches.open(TILE_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        try {
          const res = await fetch(req);
          if (res && res.ok) {
            cache.put(req, res.clone());
            trimCache(TILE_CACHE, TILE_CACHE_MAX);
          }
          return res;
        } catch (e) {
          return cached || Response.error();
        }
      })
    );
    return;
  }

  // App shell sendiri → cache-first, update cache di background tiap kali online
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const fetchPromise = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              caches.open(SHELL_CACHE).then((c) => c.put(req, res.clone()));
            }
            return res;
          })
          .catch(() => cached);
        return cached || fetchPromise;
      })
    );
  }
});
