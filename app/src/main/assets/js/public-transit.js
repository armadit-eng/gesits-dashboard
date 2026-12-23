/* ═══════════════════════════════════════════════════════════════════════
 * Jadwal Transportasi Publik (Park & Ride)
 * - KRL Commuter Line, Transjakarta, MRT, LRT & Kereta Api (KAI)
 * - Sumber komunitas terbuka (tanpa API key) + cache lokal di HP:
 *   • Commute Data Platform (api.commute.shiorilabs.id) — KCI/TJ/MRTJ/LRT
 *   • Comuline (api.comuline.com) — cadangan KRL Jabodetabek & Yogyakarta
 *   • Direktori Stasiun KAI (booking.kai.id/api/stations2)
 * - Tidak pernah membuat jadwal palsu jika layanan sedang tidak bisa diakses.
 * ═══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const COMMUTE_BASE = 'https://api.commute.shiorilabs.id';
  const COMULINE_BASE = 'https://api.comuline.com';
  const KAI_STATIONS_URL = 'https://booking.kai.id/api/stations2';

  const CACHE_STATIONS_KEY = 'transit_stations_v2';
  const CACHE_OPENAPI_KEY = 'transit_commute_paths_v1';
  const CACHE_SCHED_PREFIX = 'transit_sched_v1_';
  const FAV_KEY = 'transit_fav_ids_v1';
  const LAYER_ON_KEY = 'transit_map_layer_on';
  const LAYER_CATS_KEY = 'transit_map_layer_cats_v1';
  const ALL_CATS = ['krl', 'tj', 'rail', 'kai'];
  const STATION_TTL_MS = 24 * 3600 * 1000;
  const SCHED_TTL_MS = 10 * 60 * 1000;
  const FETCH_TIMEOUT_MS = 9000;

  // Koordinat resmi stasiun lintas KRL Yogyakarta–Solo–Palur (Daop 6) agar tampil di peta
  // dan diurutkan otomatis berdasarkan jarak di area Soloraya & Yogyakarta.
  // Jadwal tetap diambil langsung dari layanan komunitas / rujukan resmi (tidak pernah dipalsukan).
  const SOLO_JOGJA_KRL_STATIONS = [
    { code: 'YK',  name: 'Yogyakarta (Tugu)', city: 'Yogyakarta', lat: -7.7892, lng: 110.3635 },
    { code: 'LPN', name: 'Lempuyangan',       city: 'Yogyakarta', lat: -7.7925, lng: 110.3756 },
    { code: 'MGW', name: 'Maguwo',            city: 'Sleman',     lat: -7.7849, lng: 110.4368 },
    { code: 'BBN', name: 'Brambanan',         city: 'Klaten',     lat: -7.7566, lng: 110.5005 },
    { code: 'SWT', name: 'Srowot',            city: 'Klaten',     lat: -7.7413, lng: 110.5491 },
    { code: 'KT',  name: 'Klaten',            city: 'Klaten',     lat: -7.7122, lng: 110.6030 },
    { code: 'CE',  name: 'Ceper',             city: 'Klaten',     lat: -7.6689, lng: 110.6749 },
    { code: 'DL',  name: 'Delanggu',          city: 'Klaten',     lat: -7.6223, lng: 110.7066 },
    { code: 'GW',  name: 'Gawok',             city: 'Sukoharjo',  lat: -7.5892, lng: 110.7445 },
    { code: 'PWS', name: 'Purwosari',         city: 'Surakarta',  lat: -7.5617, lng: 110.7965 },
    { code: 'SLO', name: 'Solo Balapan',      city: 'Surakarta',  lat: -7.5568, lng: 110.8214 },
    { code: 'SK',  name: 'Solo Jebres',       city: 'Surakarta',  lat: -7.5619, lng: 110.8392 },
    { code: 'PL',  name: 'Palur',             city: 'Karanganyar',lat: -7.5680, lng: 110.8754 }
  ];

  const KNOWN_STATION_COORDS = {};
  SOLO_JOGJA_KRL_STATIONS.forEach((s) => {
    KNOWN_STATION_COORDS[s.code] = { lat: s.lat, lng: s.lng, city: s.city };
  });
  KNOWN_STATION_COORDS['PLR'] = KNOWN_STATION_COORDS['PL'];
  KNOWN_STATION_COORDS['KLT'] = KNOWN_STATION_COORDS['KT'];

  let _stations = [];          // daftar gabungan ter-normalisasi
  let _stationsLoadedAt = 0;
  let _loadingStations = false;
  let _activeCat = 'all';      // all | krl | tj | rail | kai
  let _searchQ = '';
  let _selectedStation = null;
  let _commutePaths = null;    // path OpenAPI yg terdeteksi otomatis
  let _styleInjected = false;
  let _activeErrors = {};
  let _showPast = false;
  let _ptMapClickBound = false;
  let _ptRetryBound = false;
  let _ptLastStyleKey = '';

  const CAT_META = {
    krl:  { label: 'KRL',           color: '#ef4444', bg: 'rgba(239,68,68,.14)' },
    tj:   { label: 'Transjakarta',  color: '#0284c7', bg: 'rgba(2,132,199,.14)' },
    rail: { label: 'MRT / LRT',     color: '#10b981', bg: 'rgba(16,185,129,.14)' },
    kai:  { label: 'Kereta Api',    color: '#f59e0b', bg: 'rgba(245,158,11,.15)' }
  };

  function injectStyles() {
    if (_styleInjected || document.getElementById('publicTransitStyle')) return;
    _styleInjected = true;
    const st = document.createElement('style');
    st.id = 'publicTransitStyle';
    st.textContent = `
      .pt-toolbar { display:flex; flex-direction:column; gap:8px; margin-bottom:10px; }
      .pt-search-row { display:flex; gap:6px; align-items:center; }
      .pt-search { flex:1; min-height:44px; border-radius:10px; border:1px solid var(--border); background:var(--card2); color:var(--text); padding:0 12px; font-size:13px; outline:none; }
      .pt-search:focus { border-color:var(--green); }
      .pt-refresh-btn { min-width:44px; min-height:44px; border-radius:10px; border:1px solid var(--border); background:var(--card2); color:var(--text); display:inline-flex; align-items:center; justify-content:center; cursor:pointer; font-size:16px; }
      .pt-cats { display:flex; gap:7px; overflow-x:auto; padding-bottom:2px; scrollbar-width:none; }
      .pt-cats::-webkit-scrollbar { display:none; }
      .pt-chip { flex:0 0 auto; min-height:40px; padding:0 14px; border-radius:999px; border:1px solid var(--border); background:var(--card2); color:var(--muted); font-size:12px; font-weight:700; cursor:pointer; white-space:nowrap; }
      .pt-chip.on { background:var(--green); color:var(--on-primary,#0b1620); border-color:var(--green); }
      .pt-note { font-size:11px; color:var(--muted); line-height:1.4; padding:8px 10px; border-radius:10px; background:var(--card2); border:1px solid var(--border); margin-bottom:10px; }
      .pt-list { display:flex; flex-direction:column; gap:7px; }
      .pt-item { display:flex; align-items:center; gap:10px; padding:10px 10px 10px 12px; border-radius:12px; background:var(--card2); border:1px solid var(--border); cursor:pointer; text-align:left; width:100%; }
      .pt-item:active { transform:scale(.99); }
      .pt-badge { flex:0 0 auto; font-size:10px; font-weight:800; padding:3px 7px; border-radius:6px; letter-spacing:.2px; text-transform:uppercase; }
      .pt-item-body { flex:1; min-width:0; }
      .pt-item-name { font-size:13.5px; font-weight:700; color:var(--text); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .pt-item-sub { font-size:11px; color:var(--muted); margin-top:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .pt-item-dist { flex:0 0 auto; font-size:11px; font-weight:700; color:var(--green); }
      .pt-star { flex:0 0 auto; width:44px; height:44px; border-radius:10px; border:0; background:transparent; color:var(--muted); font-size:19px; display:inline-flex; align-items:center; justify-content:center; cursor:pointer; }
      .pt-star.on { color:#f59e0b; }
      .pt-detail-hdr { display:flex; align-items:center; gap:8px; margin-bottom:10px; }
      .pt-back-btn { min-height:42px; padding:0 14px; border-radius:10px; border:1px solid var(--border); background:var(--card2); color:var(--text); font-size:12.5px; font-weight:700; cursor:pointer; }
      .pt-detail-card { padding:12px; border-radius:12px; background:var(--card2); border:1px solid var(--border); margin-bottom:10px; }
      .pt-detail-title { font-size:16px; font-weight:800; color:var(--text); margin:4px 0 2px; }
      .pt-detail-meta { font-size:11.5px; color:var(--muted); }
      .pt-actions { display:flex; gap:8px; flex-wrap:wrap; margin-top:10px; }
      .pt-act-btn { flex:1 1 auto; min-height:44px; padding:0 14px; border-radius:10px; border:1px solid var(--border); background:var(--card); color:var(--text); font-size:12.5px; font-weight:700; cursor:pointer; }
      .pt-act-btn.primary { background:var(--green); color:var(--on-primary,#0b1620); border-color:var(--green); }
      .pt-sched-src { font-size:10.5px; color:var(--muted); margin:2px 0 8px; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; }
      .pt-sched-row { display:flex; align-items:center; gap:10px; padding:9px 11px; border-radius:10px; background:var(--card2); border:1px solid var(--border); }
      .pt-sched-time { flex:0 0 auto; font-size:15px; font-weight:800; color:var(--text); font-variant-numeric:tabular-nums; min-width:50px; }
      .pt-sched-mid { flex:1; min-width:0; }
      .pt-sched-dest { font-size:12.5px; font-weight:700; color:var(--text); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .pt-sched-line { font-size:10.5px; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-top:1px; }
      .pt-sched-eta { flex:0 0 auto; font-size:11px; font-weight:800; padding:3px 7px; border-radius:6px; background:rgba(var(--green-rgb,0,230,118),.14); color:var(--green); white-space:nowrap; }
      .pt-sched-eta.past { background:rgba(148,163,184,.14); color:var(--muted); }
      .pt-empty { text-align:center; padding:22px 14px; font-size:12.5px; color:var(--muted); line-height:1.5; background:var(--card2); border:1px dashed var(--border); border-radius:12px; }
      .pt-headway-box { padding:10px 12px; border-radius:10px; background:var(--card2); border:1px solid var(--border); font-size:12px; color:var(--text); margin-bottom:8px; }
      .pt-toggle-past { border:0; background:transparent; color:var(--green); font-size:11px; font-weight:700; cursor:pointer; padding:4px 0; }
    `;
    document.head.appendChild(st);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  async function fetchJson(url, timeoutMs) {
    const tMs = timeoutMs || 15000;
    if (typeof _smartFetchJson === 'function') {
      return await _smartFetchJson(url, { timeoutMs: tMs });
    }
    if (typeof window._smartFetchJson === 'function') {
      return await window._smartFetchJson(url, { timeoutMs: tMs });
    }
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = ctrl ? setTimeout(() => ctrl.abort(), tMs) : null;
    try {
      const res = await fetch(url, ctrl ? { signal: ctrl.signal, headers: { Accept: 'application/json' } } : { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } finally {
      if (t) clearTimeout(t);
    }
  }

  function parseCoord(val) {
    if (val === null || val === undefined || val === '') return NaN;
    const n = Number(val);
    return isFinite(n) && n !== 0 ? n : NaN;
  }

  function extractLatLng(obj) {
    if (!obj || typeof obj !== 'object') return { lat: NaN, lng: NaN };
    const loc = obj.location || obj.coords || obj.coordinates || obj.position || null;
    const lat = parseCoord(
      obj.latitude ?? obj.lat ?? obj.Latitude ?? obj.LAT ??
      (loc && (Array.isArray(loc) ? loc[1] : (loc.latitude ?? loc.lat)))
    );
    const lng = parseCoord(
      obj.longitude ?? obj.lng ?? obj.lon ?? obj.Longitude ?? obj.LNG ??
      (loc && (Array.isArray(loc) ? loc[0] : (loc.longitude ?? loc.lng ?? loc.lon)))
    );
    if (isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      return { lat, lng };
    }
    return { lat: NaN, lng: NaN };
  }

  function countValidCoords(list) {
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      if (isFinite(list[i].lat) && isFinite(list[i].lng)) n++;
    }
    return n;
  }

  function getUserCoord() {
    try {
      if (typeof userLat === 'number' && typeof userLng === 'number' && isFinite(userLat) && isFinite(userLng) && (userLat !== 0 || userLng !== 0)) {
        return { lat: userLat, lng: userLng };
      }
      const raw = JSON.parse(localStorage.getItem('prayer_last_coord') || 'null');
      if (raw && isFinite(raw.lat) && isFinite(raw.lng)) return { lat: raw.lat, lng: raw.lng };
    } catch (e) {}
    return null;
  }

  function distKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function fmtDist(km) {
    if (!isFinite(km)) return '';
    return km < 1 ? Math.round(km * 1000) + ' m' : km.toFixed(1) + ' km';
  }

  function fmtTimeAgo(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return hh + ':' + mm;
  }

  function getFavs() {
    try {
      const a = JSON.parse(localStorage.getItem(FAV_KEY) || '[]');
      return new Set(Array.isArray(a) ? a : []);
    } catch (e) { return new Set(); }
  }

  function toggleFav(uid, ev) {
    if (ev) ev.stopPropagation();
    const favs = getFavs();
    if (favs.has(uid)) favs.delete(uid);
    else favs.add(uid);
    try { localStorage.setItem(FAV_KEY, JSON.stringify([...favs])); } catch (e) {}
    if (_selectedStation && _selectedStation.uid === uid) renderDetailView();
    else renderListView();
  }

  function catFromOperator(op) {
    const s = String(op || '').toUpperCase();
    if (s === 'KCI' || s.includes('KRL') || s.includes('COMMUTER')) return 'krl';
    if (s === 'TJ' || s.includes('TRANSJAKARTA')) return 'tj';
    if (s === 'MRTJ' || s === 'LRTJ' || s === 'LRTJBDB' || s.includes('MRT') || s.includes('LRT')) return 'rail';
    return 'rail';
  }

  function operatorLabel(op) {
    const s = String(op || '').toUpperCase();
    const map = {
      KCI: 'KRL Commuter Line',
      TJ: 'Transjakarta',
      MRTJ: 'MRT Jakarta',
      LRTJ: 'LRT Jakarta',
      LRTJBDB: 'LRT Jabodebek',
      KAI: 'Kereta Api (KAI)'
    };
    return map[s] || op || 'Transportasi Publik';
  }

  function normalizeCommuteStations(json) {
    const arr = Array.isArray(json) ? json : (Array.isArray(json && json.data) ? json.data : []);
    return arr.map((s) => {
      const op = String(s.operator || '').toUpperCase();
      const id = String(s.id || s.code || '');
      const code = String(s.code || id.replace(/^[A-Z]+-/, ''));
      const name = String(s.name || s.officialName || id).trim();
      const lines = Array.isArray(s.lines) ? s.lines.map((l) => String(l).replace(/^[A-Z]+:/, '')).filter(Boolean) : [];
      const pos = extractLatLng(s);
      return {
        uid: 'commute:' + (id || op + '-' + code),
        source: 'commute',
        id,
        code,
        operator: op,
        operatorLabel: operatorLabel(op),
        cat: catFromOperator(op),
        name,
        city: String(s.regionCode || ''),
        lines,
        lat: pos.lat,
        lng: pos.lng
      };
    }).filter((x) => x.name && x.id);
  }

  function normalizeComulineStations(json) {
    const arr = Array.isArray(json) ? json : (Array.isArray(json && json.data) ? json.data : []);
    return arr.map((s) => {
      const code = String(s.station_id || s.id || s.code || '').trim().toUpperCase();
      const name = String(s.station_name || s.name || code).trim();
      const known = KNOWN_STATION_COORDS[code];
      const city = s.daop ? ('Daop ' + s.daop) : String(s.region || s.city || (known && known.city) || '');
      const pos = extractLatLng(s);
      const lat = isFinite(pos.lat) ? pos.lat : (known ? known.lat : NaN);
      const lng = isFinite(pos.lng) ? pos.lng : (known ? known.lng : NaN);
      return {
        uid: 'comuline:' + code,
        source: 'comuline',
        id: code,
        code,
        operator: 'KCI',
        operatorLabel: 'KRL Commuter Line',
        cat: 'krl',
        name,
        city,
        lines: known ? ['Jogja–Solo'] : [],
        lat,
        lng
      };
    }).filter((x) => x.name && x.code);
  }

  function normalizeKaiStations(json) {
    const arr = Array.isArray(json) ? json : (Array.isArray(json && json.data) ? json.data : []);
    return arr.map((s) => {
      const code = String(s.code || s.id || '').trim().toUpperCase();
      const name = String(s.name || s.station_name || code).trim();
      const city = String(s.cityname || s.city || '').trim();
      if (!code || !name) return null;
      const known = KNOWN_STATION_COORDS[code];
      return {
        uid: 'kai:' + code,
        source: 'kai',
        id: code,
        code,
        operator: 'KAI',
        operatorLabel: 'Kereta Api (KAI)',
        cat: 'kai',
        name: toTitleCase(name),
        city: toTitleCase(city || (known && known.city) || ''),
        lines: known ? ['Lintas Jogja–Solo'] : [],
        lat: known ? known.lat : NaN,
        lng: known ? known.lng : NaN
      };
    }).filter(Boolean);
  }

  function toTitleCase(str) {
    return String(str || '').toLowerCase().replace(/\b\w/g, (m) => m.toUpperCase());
  }

  function ensureSeedStations() {
    const existing = new Set(_stations.map((s) => (s.cat === 'krl' && s.code ? s.code.toUpperCase() : '')));
    let added = 0;
    SOLO_JOGJA_KRL_STATIONS.forEach((s) => {
      const upper = s.code.toUpperCase();
      if (!existing.has(upper) && !(upper === 'PL' && existing.has('PLR')) && !(upper === 'KT' && existing.has('KLT'))) {
        _stations.push({
          uid: 'krl_daop6:' + upper,
          source: 'comuline',
          id: upper,
          code: upper,
          operator: 'KCI',
          operatorLabel: 'KRL Jogja–Solo',
          cat: 'krl',
          name: s.name,
          city: s.city,
          lines: ['Jogja–Solo'],
          lat: s.lat,
          lng: s.lng
        });
        added++;
      }
    });
    return added;
  }

  function loadStationsCache() {
    let loaded = false;
    try {
      const raw = JSON.parse(localStorage.getItem(CACHE_STATIONS_KEY) || 'null');
      if (raw && Array.isArray(raw.items) && raw.items.length) {
        _stations = raw.items;
        _stationsLoadedAt = raw.ts || 0;
        loaded = true;
      }
    } catch (e) {}
    ensureSeedStations();
    return loaded;
  }

  function saveStationsCache(items) {
    _stationsLoadedAt = Date.now();
    try {
      localStorage.setItem(CACHE_STATIONS_KEY, JSON.stringify({ ts: _stationsLoadedAt, items }));
    } catch (e) {}
  }

  async function discoverCommutePaths() {
    if (_commutePaths) return _commutePaths;
    try {
      const cached = JSON.parse(localStorage.getItem(CACHE_OPENAPI_KEY) || 'null');
      if (cached && cached.ts && Date.now() - cached.ts < STATION_TTL_MS && cached.paths) {
        _commutePaths = cached.paths;
        return _commutePaths;
      }
    } catch (e) {}
    try {
      const spec = await fetchJson(COMMUTE_BASE + '/openapi.json', 7000);
      const allPaths = Object.keys((spec && spec.paths) || {});
      const pick = (re) => allPaths.filter((p) => re.test(p));
      _commutePaths = {
        schedule: pick(/schedule|departure|timetable/i),
        headway: pick(/headway|frequenc/i),
        all: allPaths
      };
      try {
        localStorage.setItem(CACHE_OPENAPI_KEY, JSON.stringify({ ts: Date.now(), paths: _commutePaths }));
      } catch (e) {}
      return _commutePaths;
    } catch (e) {
      return null;
    }
  }

  async function loadAllStations(force, notifyMap) {
    if (_loadingStations) return;
    const cachedCoords = countValidCoords(_stations);
    const cacheFresh = _stations.length > 0 && cachedCoords > 0 && (Date.now() - _stationsLoadedAt < STATION_TTL_MS);
    if (!force && cacheFresh) {
      renderListView();
      if (isTransitLayerEnabled()) {
        updateTransitMapLayer(false);
        if (notifyMap && typeof showToast === 'function') {
          showToast(cachedCoords + ' titik transit ditampilkan di peta');
        }
      }
      return;
    }
    _loadingStations = true;
    _activeErrors = {};
    renderListView();

    const [commuteRes, comulineRes, kaiRes] = await Promise.allSettled([
      fetchJson(COMMUTE_BASE + '/stations', 15000),
      fetchJson(COMULINE_BASE + '/v1/station', 12000),
      fetchJson(KAI_STATIONS_URL, 12000)
    ]);

    const merged = [];
    const seenKrlCodes = new Set();

    if (commuteRes.status === 'fulfilled') {
      const list = normalizeCommuteStations(commuteRes.value);
      console.log('[TRANSIT] commute stations:', list.length, 'dengan koordinat:', countValidCoords(list));
      list.forEach((s) => {
        if (s.cat === 'krl' && s.code) seenKrlCodes.add(s.code.toUpperCase());
        merged.push(s);
      });
    } else {
      _activeErrors.commute = true;
      console.warn('[TRANSIT] Gagal memuat Commute:', commuteRes.reason && commuteRes.reason.message || commuteRes.reason);
    }

    if (comulineRes.status === 'fulfilled') {
      const list = normalizeComulineStations(comulineRes.value);
      console.log('[TRANSIT] comuline stations:', list.length, 'dengan koordinat:', countValidCoords(list));
      list.forEach((s) => {
        // Tambahkan stasiun KRL yg belum ada (mis. Yogyakarta–Solo) atau bila Commute sedang offline
        if (!seenKrlCodes.has(s.code.toUpperCase())) {
          merged.push(s);
        }
      });
    } else {
      _activeErrors.comuline = true;
      console.warn('[TRANSIT] Gagal memuat Comuline:', comulineRes.reason && comulineRes.reason.message || comulineRes.reason);
    }

    if (kaiRes.status === 'fulfilled') {
      const list = normalizeKaiStations(kaiRes.value);
      console.log('[TRANSIT] kai stations:', list.length);
      list.forEach((s) => merged.push(s));
    } else {
      _activeErrors.kai = true;
      console.warn('[TRANSIT] Gagal memuat KAI:', kaiRes.reason && kaiRes.reason.message || kaiRes.reason);
    }

    // Pastikan stasiun lintas KRL Yogyakarta–Solo–Palur selalu tersedia di daftar KRL & peta Soloraya
    // (karena layanan Commute hanya mencakup Jabodetabek).
    SOLO_JOGJA_KRL_STATIONS.forEach((s) => {
      const upper = s.code.toUpperCase();
      if (!seenKrlCodes.has(upper) && !(upper === 'PL' && seenKrlCodes.has('PLR')) && !(upper === 'KT' && seenKrlCodes.has('KLT'))) {
        seenKrlCodes.add(upper);
        merged.push({
          uid: 'krl_daop6:' + upper,
          source: 'comuline',
          id: upper,
          code: upper,
          operator: 'KCI',
          operatorLabel: 'KRL Jogja–Solo',
          cat: 'krl',
          name: s.name,
          city: s.city,
          lines: ['Jogja–Solo'],
          lat: s.lat,
          lng: s.lng
        });
      }
    });

    _loadingStations = false;
    const mergedCoords = countValidCoords(merged);
    if (merged.length && (mergedCoords > 0 || !cachedCoords)) {
      _stations = merged;
      if (mergedCoords > 0) saveStationsCache(merged);
    } else if (!_stations.length) {
      loadStationsCache();
    }
    const finalCoords = countValidCoords(_stations);
    renderListView();
    if (typeof window.updateTransitMapLayer === 'function') {
      try { window.updateTransitMapLayer(true); } catch (e) { console.warn('[TRANSIT] updateTransitMapLayer gagal:', e); }
    }
    if ((notifyMap || isTransitLayerEnabled()) && typeof showToast === 'function') {
      if (finalCoords > 0) {
        showToast(finalCoords + ' titik stasiun & halte ditampilkan');
      } else if (notifyMap) {
        showToast('Koordinat stasiun gagal dimuat — periksa koneksi internet');
      }
    }
  }

  function buildCandidateUrls(pathList, station) {
    const urls = [];
    const op = encodeURIComponent(station.operator || '');
    const id = encodeURIComponent(station.id || '');
    const code = encodeURIComponent(station.code || '');
    const line = station.lines && station.lines.length ? encodeURIComponent(station.lines[0]) : '';

    pathList.forEach((p) => {
      // Hindari path yang butuh parameter line kalau stasiun tak punya line
      if (/\{line/i.test(p) && !line) return;
      let u = p;
      u = u.replace(/\{operator\}/gi, op);
      u = u.replace(/\{station_?id\}/gi, id);
      u = u.replace(/\{id\}/gi, id);
      u = u.replace(/\{code\}/gi, code);
      if (line) u = u.replace(/\{line_?id\}|\{line\}/gi, line);
      if (/\{[^}]+\}/.test(u)) return; // masih ada param tak dikenal
      urls.push(COMMUTE_BASE + u);
    });
    return urls;
  }

  function parseTimeToMin(str) {
    if (!str) return null;
    const m = String(str).match(/(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const hh = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    if (hh < 0 || hh > 29 || mm < 0 || mm > 59) return null;
    return { min: hh * 60 + mm, label: String(hh % 24).padStart(2, '0') + ':' + String(mm).padStart(2, '0') };
  }

  function extractScheduleEntries(raw, defaultLine) {
    const out = [];
    const headways = [];

    function visit(node, hintLine, hintDest) {
      if (!node) return;
      if (Array.isArray(node)) {
        node.forEach((item) => visit(item, hintLine, hintDest));
        return;
      }
      if (typeof node !== 'object') return;

      // Deteksi entri headway/frekuensi
      const hwMin = node.headwayMinutes ?? node.headway_minutes ?? node.headway ?? node.intervalMinutes ?? node.interval_minutes;
      if (hwMin != null && !node.time_est && !node.departureTime && !node.departure_time && !node.departsAt) {
        const hwVal = typeof hwMin === 'number' ? hwMin + ' mnt' : String(hwMin);
        if (hwVal) {
          headways.push({
            line: String(node.lineName || node.line || node.routeName || hintLine || defaultLine || ''),
            period: String(node.period || node.window || node.label || node.direction || ''),
            text: hwVal
          });
        }
      }

      // Deteksi entri jadwal keberangkatan
      const tRaw = node.time_est ?? node.timeEst ?? node.departureTime ?? node.departure_time ??
                   node.departsAt ?? node.departure ?? node.time ?? node.scheduleTime ?? node.schedule_time;
      if (typeof tRaw === 'string' && /\d{1,2}:\d{2}/.test(tRaw)) {
        const t = parseTimeToMin(tRaw);
        if (t) {
          out.push({
            timeMin: t.min,
            timeTxt: t.label,
            dest: String(node.dest || node.destination || node.headsign || node.direction || node.to || hintDest || '').trim(),
            line: String(node.route_name || node.routeName || node.lineName || node.line || node.corridor || hintLine || defaultLine || '').trim(),
            trainId: String(node.train_id || node.trainId || node.ka_name || node.kaName || node.tripId || '').trim()
          });
          return;
        }
      }

      // Bila berupa daftar string waktu ("06:15", "06:22", ...)
      Object.keys(node).forEach((k) => {
        const val = node[k];
        if (Array.isArray(val) && val.length && typeof val[0] === 'string' && /^\d{1,2}:\d{2}/.test(val[0])) {
          val.forEach((tv) => {
            const t = parseTimeToMin(tv);
            if (t) {
              out.push({
                timeMin: t.min,
                timeTxt: t.label,
                dest: String(node.destination || node.headsign || node.direction || hintDest || '').trim(),
                line: String(node.lineName || node.line || node.routeName || hintLine || defaultLine || '').trim(),
                trainId: ''
              });
            }
          });
        } else if (val && typeof val === 'object') {
          const nextLine = String(node.lineName || node.line || node.routeName || node.name || hintLine || defaultLine || '');
          const nextDest = String(node.destination || node.headsign || node.direction || hintDest || '');
          visit(val, nextLine, nextDest);
        }
      });
    }

    visit(raw, defaultLine || '', '');

    // Deduplikasi ringan berdasarkan jam + tujuan + nomor kereta
    const seen = new Set();
    const dedup = [];
    out.forEach((e) => {
      const key = e.timeTxt + '|' + e.dest + '|' + e.trainId + '|' + e.line;
      if (!seen.has(key)) {
        seen.add(key);
        dedup.push(e);
      }
    });
    dedup.sort((a, b) => a.timeMin - b.timeMin);
    return { entries: dedup, headways };
  }

  function loadSchedCache(uid) {
    try {
      const raw = JSON.parse(localStorage.getItem(CACHE_SCHED_PREFIX + uid) || 'null');
      if (raw && raw.ts && (Array.isArray(raw.entries) || Array.isArray(raw.headways))) return raw;
    } catch (e) {}
    return null;
  }

  function saveSchedCache(uid, data) {
    try {
      localStorage.setItem(CACHE_SCHED_PREFIX + uid, JSON.stringify({
        ts: Date.now(),
        sourceLabel: data.sourceLabel,
        entries: (data.entries || []).slice(0, 300),
        headways: (data.headways || []).slice(0, 20)
      }));
    } catch (e) {}
  }

  async function fetchStationSchedule(station, force) {
    const cached = loadSchedCache(station.uid);
    if (!force && cached && Date.now() - cached.ts < SCHED_TTL_MS && ((cached.entries && cached.entries.length) || (cached.headways && cached.headways.length))) {
      return { ...cached, fromCache: true };
    }

    // KAI jarak jauh tidak membuka pencarian jadwal publik (dilindungi keamanan/CAPTCHA)
    if (station.cat === 'kai') {
      return { entries: [], headways: [], sourceLabel: 'Direktori Stasiun KAI', kaiNotice: true };
    }

    let entries = [];
    let headways = [];
    let sourceLabel = '';

    // 1. Coba Commute Data Platform (KCI, TJ, MRTJ, LRTJ, LRTJBDB)
    if (station.source === 'commute') {
      const paths = await discoverCommutePaths();
      const schedPaths = (paths && paths.schedule && paths.schedule.length)
        ? paths.schedule
        : [
            '/stations/{operator}/{id}/schedules',
            '/stations/{operator}/{id}/schedule',
            '/stations/{id}/schedules',
            '/stations/{id}/schedule',
            '/stations/{operator}/{code}/schedules',
            '/stations/{operator}/{code}/schedule'
          ];
      const hwPaths = (paths && paths.headway && paths.headway.length)
        ? paths.headway
        : [
            '/stations/{operator}/{id}/headways',
            '/stations/{id}/headways',
            '/stations/{operator}/{code}/headways'
          ];

      const schedUrls = buildCandidateUrls(schedPaths, station);
      for (let i = 0; i < Math.min(schedUrls.length, 4); i++) {
        try {
          const json = await fetchJson(schedUrls[i], FETCH_TIMEOUT_MS);
          const parsed = extractScheduleEntries(json, station.lines[0] || '');
          if (parsed.entries.length || parsed.headways.length) {
            entries = parsed.entries;
            headways = headways.concat(parsed.headways);
            sourceLabel = 'Data komunitas · Commute';
            break;
          }
        } catch (e) {}
      }

      if (!headways.length && !entries.length) {
        const hwUrls = buildCandidateUrls(hwPaths, station);
        for (let i = 0; i < Math.min(hwUrls.length, 3); i++) {
          try {
            const json = await fetchJson(hwUrls[i], 6500);
            const parsed = extractScheduleEntries(json, station.lines[0] || '');
            if (parsed.headways.length || parsed.entries.length) {
              headways = parsed.headways;
              if (!entries.length) entries = parsed.entries;
              sourceLabel = 'Data komunitas · Commute';
              break;
            }
          } catch (e) {}
        }
      }
    }

    // 2. Untuk KRL (Commuter Line), coba juga / sebagai cadangan: Comuline
    if (!entries.length && station.cat === 'krl' && station.code) {
      const code = encodeURIComponent(station.code.toUpperCase());
      try {
        const json = await fetchJson(COMULINE_BASE + '/v1/schedule/' + code, FETCH_TIMEOUT_MS);
        const parsed = extractScheduleEntries(json, 'KRL Commuter Line');
        if (parsed.entries.length) {
          entries = parsed.entries;
          sourceLabel = 'Data komunitas · Comuline';
        }
      } catch (e) {}
    }

    if (entries.length || headways.length) {
      const result = { ts: Date.now(), entries, headways, sourceLabel, fromCache: false };
      saveSchedCache(station.uid, result);
      return result;
    }

    // 3. Jika gagal online tapi ada cache lama, tampilkan jujur sebagai tersimpan
    if (cached && ((cached.entries && cached.entries.length) || (cached.headways && cached.headways.length))) {
      return { ...cached, fromCache: true, stale: true };
    }

    return { entries: [], headways: [], sourceLabel: '', unavailable: true };
  }

  function officialSearchUrl(station) {
    const q = encodeURIComponent((station.operatorLabel || '') + ' ' + station.name);
    if (station.cat === 'kai') return 'https://booking.kai.id/';
    if (station.cat === 'krl') return 'https://commuterline.id/perjalanan-krl/jadwal-kereta';
    return 'https://www.google.com/maps/search/?api=1&query=' + q;
  }

  function officialBtnLabel(station) {
    if (station.cat === 'kai') return 'Cek di KAI';
    if (station.cat === 'krl') return 'Cek di Commuterline';
    return 'Buka di Maps';
  }

  function routeToStation(uid) {
    const st = _stations.find((x) => x.uid === uid) || _selectedStation;
    if (!st) return;
    if (isFinite(st.lat) && isFinite(st.lng)) {
      if (typeof closeNpSheet === 'function') closeNpSheet('transitSheet');
      const tabs = document.querySelectorAll('.tab');
      if (typeof switchTab === 'function' && tabs && tabs[2]) switchTab('navigasi', tabs[2]);
      setTimeout(() => {
        if (typeof selectDestination === 'function') {
          selectDestination(st.lng, st.lat, st.name + ' (' + CAT_META[st.cat].label + ')');
        } else if (typeof showToast === 'function') {
          showToast('Peta belum siap, coba lagi sebentar');
        }
      }, 280);
    } else {
      // Cari berdasarkan nama bila tidak punya koordinat (mis. KAI)
      if (typeof closeNpSheet === 'function') closeNpSheet('transitSheet');
      const tabs = document.querySelectorAll('.tab');
      if (typeof switchTab === 'function' && tabs && tabs[2]) switchTab('navigasi', tabs[2]);
      setTimeout(() => {
        const inp = document.getElementById('searchInput');
        if (inp) {
          inp.value = 'Stasiun ' + st.name;
          if (typeof doSearch === 'function') doSearch();
        }
      }, 280);
    }
  }

  function openExternalUrl(url) {
    try {
      if (window.Android && typeof Android.openExternal === 'function') {
        Android.openExternal(url);
        return;
      }
    } catch (e) {}
    try { window.open(url, '_blank', 'noopener'); } catch (e) {}
  }

  function ensureListShell(body) {
    if (document.getElementById('ptListWrap') && document.getElementById('ptSearchInput')) {
      return;
    }
    const cats = [
      { id: 'all', label: 'Semua' },
      { id: 'krl', label: 'KRL' },
      { id: 'tj', label: 'Transjakarta' },
      { id: 'rail', label: 'MRT / LRT' },
      { id: 'kai', label: 'Kereta Api' }
    ];
    body.innerHTML =
      `<div class="pt-toolbar">`
      + `<div class="pt-search-row">`
      + `<input id="ptSearchInput" class="pt-search" type="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Cari stasiun, halte, kode, atau kota..." value="${esc(_searchQ)}" oninput="window._ptSearch(this.value)">`
      + `<button type="button" class="pt-refresh-btn" aria-label="Muat ulang" onclick="window._ptRefreshAll()">↻</button>`
      + `</div>`
      + `<div class="pt-cats" id="ptCatsBar">`
      + cats.map((c) => `<button type="button" data-cat="${c.id}" class="pt-chip${_activeCat === c.id ? ' on' : ''}" onclick="window._ptSetCat('${c.id}')">${esc(c.label)}</button>`).join('')
      + `</div>`
      + `</div>`
      + `<div id="ptStatusNote" class="pt-note"></div>`
      + `<div id="ptListWrap"></div>`;
  }

  function renderListView() {
    const body = document.getElementById('transitSheetBody');
    if (!body) return;
    ensureListShell(body);

    const catsBar = document.getElementById('ptCatsBar');
    if (catsBar) {
      catsBar.querySelectorAll('.pt-chip').forEach((btn) => {
        btn.classList.toggle('on', btn.getAttribute('data-cat') === _activeCat);
      });
    }

    const searchInp = document.getElementById('ptSearchInput');
    if (searchInp && document.activeElement !== searchInp && searchInp.value !== _searchQ) {
      searchInp.value = _searchQ;
    }

    const noteEl = document.getElementById('ptStatusNote');
    const wrapEl = document.getElementById('ptListWrap');
    if (!wrapEl) return;

    const favs = getFavs();
    const coord = getUserCoord();
    const q = _searchQ.trim().toLowerCase();

    const filtered = _stations
      .filter((s) => _activeCat === 'all' || s.cat === _activeCat)
      .filter((s) => {
        if (!q) return true;
        return s.name.toLowerCase().includes(q) ||
               s.code.toLowerCase().includes(q) ||
               s.city.toLowerCase().includes(q) ||
               (s.lines || []).some((l) => l.toLowerCase().includes(q));
      })
      .map((s) => ({
        ...s,
        isFav: favs.has(s.uid),
        dist: (coord && isFinite(s.lat) && isFinite(s.lng)) ? distKm(coord.lat, coord.lng, s.lat, s.lng) : Infinity
      }))
      .sort((a, b) => {
        if (a.isFav !== b.isFav) return a.isFav ? -1 : 1;
        if (a.dist !== b.dist) return a.dist - b.dist;
        return a.name.localeCompare(b.name);
      });

    const visible = filtered.slice(0, 60);

    let statusNote = '';
    if (_loadingStations && !_stations.length) {
      statusNote = 'Memuat daftar stasiun & halte dari layanan komunitas...';
    } else if (!_stations.length) {
      statusNote = 'Daftar stasiun belum bisa dimuat. Periksa koneksi internet lalu tekan muat ulang.';
    } else {
      const updated = _stationsLoadedAt ? (' · Diperbarui ' + fmtTimeAgo(_stationsLoadedAt)) : '';
      const partial = (Object.keys(_activeErrors).length > 0) ? ' · Sebagian layanan belum merespons' : '';
      statusNote = 'Mencakup Jabodetabek, KRL Jogja–Solo & KAI nasional' + updated + partial + '. Jadwal dapat berbeda dari operasional resmi.';
    }
    if (noteEl) noteEl.textContent = statusNote;

    let listHtml = '';
    if (_loadingStations && !_stations.length) {
      listHtml = '<div class="pt-empty">Sedang mengambil daftar stasiun &amp; halte terbaru...</div>';
    } else if (!visible.length) {
      listHtml = _stations.length
        ? '<div class="pt-empty">Tidak ada stasiun atau halte yang cocok dengan pencarianmu.</div>'
        : '<div class="pt-empty">Gagal mengambil data dari internet.<br>Pastikan HP terhubung lalu ketuk tombol muat ulang.</div>';
    } else {
      listHtml = '<div class="pt-list">' + visible.map((s) => {
        const m = CAT_META[s.cat] || CAT_META.rail;
        const lineTxt = s.lines && s.lines.length ? (' · Jalur ' + s.lines.slice(0, 3).join(', ')) : '';
        const sub = [s.operatorLabel, s.code ? ('Kode ' + s.code) : '', s.city].filter(Boolean).join(' · ') + lineTxt;
        return `<div class="pt-item" onclick="window._ptSelectStation('${esc(s.uid)}')">`
          + `<span class="pt-badge" style="color:${m.color};background:${m.bg}">${esc(m.label)}</span>`
          + `<div class="pt-item-body"><div class="pt-item-name">${esc(s.name)}</div><div class="pt-item-sub">${esc(sub)}</div></div>`
          + (isFinite(s.dist) ? `<span class="pt-item-dist">${esc(fmtDist(s.dist))}</span>` : '')
          + `<button type="button" class="pt-star${s.isFav ? ' on' : ''}" aria-label="Favorit" onclick="window._ptToggleFav('${esc(s.uid)}', event)">${s.isFav ? '★' : '☆'}</button>`
          + `</div>`;
      }).join('') + '</div>';
      if (filtered.length > visible.length) {
        listHtml += `<div class="pt-note" style="margin-top:8px;margin-bottom:0;text-align:center">Menampilkan ${visible.length} dari ${filtered.length} lokasi. Gunakan kolom pencarian untuk mempersempit.</div>`;
      }
    }
    wrapEl.innerHTML = listHtml;
  }

  async function renderDetailView(forceReload) {
    const body = document.getElementById('transitSheetBody');
    const st = _selectedStation;
    if (!body || !st) return;

    const m = CAT_META[st.cat] || CAT_META.rail;
    const fav = getFavs().has(st.uid);
    const coord = getUserCoord();
    const dTxt = (coord && isFinite(st.lat) && isFinite(st.lng)) ? (' · ' + fmtDist(distKm(coord.lat, coord.lng, st.lat, st.lng))) : '';
    const lineTxt = st.lines && st.lines.length ? ('Jalur: ' + st.lines.join(', ')) : (st.city || '');
    const extUrl = officialSearchUrl(st);

    body.innerHTML =
      `<div class="pt-detail-hdr">`
      + `<button type="button" class="pt-back-btn" onclick="window._ptBack()">‹ Daftar</button>`
      + `<button type="button" class="pt-star${fav ? ' on' : ''}" style="margin-left:auto" aria-label="Favorit" onclick="window._ptToggleFav('${esc(st.uid)}', event)">${fav ? '★' : '☆'}</button>`
      + `<button type="button" class="pt-refresh-btn" aria-label="Muat ulang jadwal" onclick="window._ptReloadDetail()">↻</button>`
      + `</div>`
      + `<div class="pt-detail-card">`
      + `<span class="pt-badge" style="color:${m.color};background:${m.bg}">${esc(m.label)}</span>`
      + `<div class="pt-detail-title">${esc(st.name)}</div>`
      + `<div class="pt-detail-meta">${esc(st.operatorLabel)}${st.code ? ' · Kode ' + esc(st.code) : ''}${esc(dTxt)}${lineTxt ? '<br>' + esc(lineTxt) : ''}</div>`
      + `<div class="pt-actions">`
      + `<button type="button" class="pt-act-btn primary" onclick="window._ptRoute('${esc(st.uid)}')">Rute Motor ke Sini</button>`
      + `<button type="button" class="pt-act-btn" onclick="window._ptOpenExt('${esc(extUrl)}')">${esc(officialBtnLabel(st))}</button>`
      + `</div>`
      + `</div>`
      + `<div id="ptSchedWrap"><div class="pt-empty">Memuat jadwal keberangkatan...</div></div>`;

    const res = await fetchStationSchedule(st, !!forceReload);
    const wrap = document.getElementById('ptSchedWrap');
    if (!wrap || !_selectedStation || _selectedStation.uid !== st.uid) return;

    if (res.kaiNotice) {
      wrap.innerHTML =
        `<div class="pt-empty">Jadwal langsung kereta api jarak jauh/lokal (KAI) tidak tersedia lewat akses publik.<br><br>Ketuk <b>Cek di KAI</b> di atas untuk melihat jadwal dan tiket resmi terbaru, atau <b>Rute Motor ke Sini</b> untuk navigasi menuju stasiun.</div>`;
      return;
    }

    if (res.unavailable || ((!res.entries || !res.entries.length) && (!res.headways || !res.headways.length))) {
      wrap.innerHTML =
        `<div class="pt-empty">Jadwal langsung untuk lokasi ini sedang tidak tersedia dari layanan komunitas.<br><br>Kamu bisa mencoba muat ulang (↻) atau ketuk <b>${esc(officialBtnLabel(st))}</b> di atas.</div>`;
      return;
    }

    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const srcInfo = (res.stale ? 'Data tersimpan lama' : (res.fromCache ? 'Data tersimpan' : (res.sourceLabel || 'Data komunitas')))
      + (res.ts ? ' · ' + fmtTimeAgo(res.ts) : '');

    let html = `<div class="pt-sched-src"><span>${esc(srcInfo)}</span>`;
    if (res.entries && res.entries.length) {
      html += `<button type="button" class="pt-toggle-past" onclick="window._ptTogglePast()">${_showPast ? 'Sembunyikan yg lewat' : 'Tampilkan semua jam'}</button>`;
    }
    html += `</div>`;

    if (res.headways && res.headways.length) {
      html += res.headways.slice(0, 6).map((h) =>
        `<div class="pt-headway-box"><b>${esc(h.line || m.label)}</b>${h.period ? ' · ' + esc(h.period) : ''}: setiap <b>${esc(h.text)}</b></div>`
      ).join('');
    }

    if (res.entries && res.entries.length) {
      const items = _showPast
        ? res.entries
        : res.entries.filter((e) => e.timeMin >= nowMin - 5);
      const list = (items.length ? items : res.entries).slice(0, 40);
      html += `<div class="pt-list">` + list.map((e) => {
        const diff = e.timeMin - nowMin;
        const isPast = diff < -1;
        const etaTxt = diff >= 0 && diff <= 120
          ? (diff === 0 ? 'Sekarang' : diff + ' mnt')
          : (isPast ? 'Lewat' : '');
        return `<div class="pt-sched-row">`
          + `<div class="pt-sched-time">${esc(e.timeTxt)}</div>`
          + `<div class="pt-sched-mid">`
          + `<div class="pt-sched-dest">${esc(e.dest || e.line || 'Keberangkatan')}</div>`
          + `<div class="pt-sched-line">${esc([e.line, e.trainId ? ('KA ' + e.trainId) : ''].filter(Boolean).join(' · ') || st.operatorLabel)}</div>`
          + `</div>`
          + (etaTxt ? `<span class="pt-sched-eta${isPast ? ' past' : ''}">${esc(etaTxt)}</span>` : '')
          + `</div>`;
      }).join('') + `</div>`;
    }

    wrap.innerHTML = html;
  }

  // ── Layer Marker Stasiun / Halte di Peta (tanpa Overpass) ──
  function getTransitLayerCats() {
    try {
      const raw = JSON.parse(localStorage.getItem(LAYER_CATS_KEY) || 'null');
      if (Array.isArray(raw)) {
        return new Set(raw.filter((c) => ALL_CATS.includes(c)));
      }
    } catch (e) {}
    return new Set(ALL_CATS);
  }

  function saveTransitLayerCats(set) {
    try { localStorage.setItem(LAYER_CATS_KEY, JSON.stringify([...set])); } catch (e) {}
  }

  function syncTransitFilterChipsUi() {
    const row = document.getElementById('transitLayerCatsRow');
    if (!row) return;
    const on = isTransitLayerEnabled();
    row.style.display = on ? 'flex' : 'none';
    const activeSet = getTransitLayerCats();
    row.querySelectorAll('[data-tcat]').forEach((btn) => {
      const cat = btn.getAttribute('data-tcat');
      const isOn = activeSet.has(cat);
      btn.style.background = isOn ? (CAT_META[cat]?.color || 'var(--green)') : 'var(--card2)';
      btn.style.color = isOn ? '#ffffff' : 'var(--muted)';
      btn.style.borderColor = isOn ? (CAT_META[cat]?.color || 'var(--green)') : 'var(--border)';
    });
  }

  function toggleTransitLayerCat(cat) {
    if (!ALL_CATS.includes(cat)) return;
    const set = getTransitLayerCats();
    if (set.has(cat)) {
      if (set.size <= 1) {
        if (typeof showToast === 'function') showToast('Minimal satu jenis transit harus dipilih');
        return;
      }
      set.delete(cat);
    } else {
      set.add(cat);
    }
    saveTransitLayerCats(set);
    syncTransitFilterChipsUi();
    updateTransitMapLayer(false);
    const activeCount = _stations.filter((s) => isFinite(s.lat) && isFinite(s.lng) && set.has(s.cat)).length;
    if (typeof showToast === 'function') showToast(activeCount + ' titik ditampilkan di peta');
  }

  function isTransitLayerEnabled() {
    try { return localStorage.getItem(LAYER_ON_KEY) === '1'; } catch (e) { return false; }
  }

  function removeTransitMapLayers() {
    if (typeof mapInstance === 'undefined' || !mapInstance) return;
    try {
      ['transit-stations-label', 'transit-stations-circle', 'transit-stations-halo'].forEach((l) => {
        if (mapInstance.getLayer(l)) mapInstance.removeLayer(l);
      });
      if (mapInstance.getSource('transit-stations-src')) {
        mapInstance.removeSource('transit-stations-src');
      }
    } catch (e) {
      console.warn('[TRANSIT] removeTransitMapLayers gagal:', e);
    }
  }

  function scheduleTransitLayerRetry() {
    if (_ptRetryBound || typeof mapInstance === 'undefined' || !mapInstance) return;
    _ptRetryBound = true;
    const retry = () => {
      _ptRetryBound = false;
      if (isTransitLayerEnabled()) updateTransitMapLayer(true);
    };
    try {
      mapInstance.once('style.load', retry);
    } catch (e) {}
    setTimeout(() => {
      if (_ptRetryBound) retry();
    }, 1000);
  }

  function bringTransitLayersToTop() {
    if (typeof mapInstance === 'undefined' || !mapInstance) return;
    ['transit-stations-halo', 'transit-stations-circle', 'transit-stations-label'].forEach((id) => {
      try {
        if (mapInstance.getLayer(id)) mapInstance.moveLayer(id);
      } catch (e) {}
    });
  }

  function updateTransitMapLayer(recreate) {
    if (typeof mapInstance === 'undefined' || !mapInstance) {
      return;
    }
    if (!isTransitLayerEnabled()) {
      removeTransitMapLayers();
      return;
    }
    // Gunakan getStyle() alih-alih isStyleLoaded() — di PMTiles offline atau sinyal lemah,
    // isStyleLoaded() bisa terus false selama tile/font latar masih memuat sehingga layer tak pernah digambar.
    let liveStyle = null;
    try {
      liveStyle = mapInstance.getStyle && mapInstance.getStyle();
    } catch (e) {}
    if (!liveStyle || !Array.isArray(liveStyle.layers)) {
      scheduleTransitLayerRetry();
      return;
    }
    if (!_stations.length) loadStationsCache();
    else ensureSeedStations();
    const activeCats = getTransitLayerCats();
    const features = _stations
      .filter((s) => isFinite(s.lat) && isFinite(s.lng) && activeCats.has(s.cat))
      .map((s) => {
        const m = CAT_META[s.cat] || CAT_META.rail;
        const shortTag = s.cat === 'tj' ? 'TJ' : (s.cat === 'krl' ? 'KRL' : (s.cat === 'kai' ? 'KAI' : 'MRT/LRT'));
        return {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [s.lng, s.lat] },
          properties: { uid: s.uid, name: s.name, tag: shortTag, cat: s.cat, color: m.color }
        };
      });
    const fc = { type: 'FeatureCollection', features };
    const isLightMap = (typeof currentStyle === 'string' ? currentStyle === 'day' : true);
    const styleKey = isLightMap ? 'light' : 'dark';
    const needRecreate = !!recreate || (_ptLastStyleKey && _ptLastStyleKey !== styleKey);

    try {
      const src = mapInstance.getSource('transit-stations-src');
      if (src && !needRecreate) {
        src.setData(fc);
        if (mapInstance.getLayer('transit-stations-circle')) {
          bringTransitLayersToTop();
          return;
        }
      }
      removeTransitMapLayers();
      _ptLastStyleKey = styleKey;
      mapInstance.addSource('transit-stations-src', { type: 'geojson', data: fc });
      mapInstance.addLayer({
        id: 'transit-stations-halo',
        type: 'circle',
        source: 'transit-stations-src',
        paint: {
          'circle-color': isLightMap ? 'rgba(15, 23, 42, 0.35)' : 'rgba(0, 0, 0, 0.55)',
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 5.2, 11, 7.6, 14, 11.2, 17, 13.5],
          'circle-blur': 0.25
        }
      });
      mapInstance.addLayer({
        id: 'transit-stations-circle',
        type: 'circle',
        source: 'transit-stations-src',
        paint: {
          'circle-color': ['get', 'color'],
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 3.6, 11, 5.6, 14, 8.2, 17, 10.2],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 8, 1.4, 13, 2.3]
        }
      });
      try {
        let labelFont = null;
        const stObj = mapInstance.getStyle && mapInstance.getStyle();
        if (stObj && Array.isArray(stObj.layers)) {
          for (let i = 0; i < stObj.layers.length; i++) {
            const ly = stObj.layers[i];
            if (ly && ly.type === 'symbol' && ly.layout && Array.isArray(ly.layout['text-font']) && ly.layout['text-font'].length) {
              labelFont = ly.layout['text-font'];
              break;
            }
          }
        }
        const labelLayout = {
          'text-field': ['concat', ['get', 'tag'], ' · ', ['get', 'name']],
          'text-size': ['interpolate', ['linear'], ['zoom'], 11.5, 10.5, 15, 12.2],
          'text-offset': [0, 1.15],
          'text-anchor': 'top',
          'text-max-width': 10
        };
        if (labelFont) labelLayout['text-font'] = labelFont;
        mapInstance.addLayer({
          id: 'transit-stations-label',
          type: 'symbol',
          source: 'transit-stations-src',
          minzoom: 11.5,
          layout: labelLayout,
          paint: {
            'text-color': isLightMap ? '#0f172a' : '#f8fafc',
            'text-halo-color': isLightMap ? '#ffffff' : '#0b1620',
            'text-halo-width': 2.2
          }
        });
      } catch (e) {
        console.warn('[TRANSIT] Label layer gagal:', e && e.message || e);
      }

      if (!_ptMapClickBound) {
        _ptMapClickBound = true;
        const onTransitTap = (e) => {
          const f = e.features && e.features[0];
          if (!f || !f.properties || !f.properties.uid) return;
          window.openTransitStation(f.properties.uid);
        };
        mapInstance.on('click', 'transit-stations-circle', onTransitTap);
        mapInstance.on('click', 'transit-stations-label', onTransitTap);
      }
      console.log('[TRANSIT] Layer peta diperbarui:', features.length, 'titik (style:', styleKey + ')');
    } catch (e) {
      console.warn('[TRANSIT] updateTransitMapLayer gagal:', e && e.message || e);
      scheduleTransitLayerRetry();
    }
  }

  function setTransitLayerEnabled(on) {
    try { localStorage.setItem(LAYER_ON_KEY, on ? '1' : '0'); } catch (e) {}
    const chk = document.getElementById('npTogTransitLayer');
    if (chk) chk.checked = !!on;
    syncTransitFilterChipsUi();
    if (on) {
      if (!_stations.length) loadStationsCache();
      else ensureSeedStations();
      const activeCats = getTransitLayerCats();
      const shown = _stations.filter((s) => isFinite(s.lat) && isFinite(s.lng) && activeCats.has(s.cat)).length;
      updateTransitMapLayer(true);
      if (typeof showToast === 'function') {
        showToast(shown + ' titik stasiun & halte ditampilkan (di peta Navigasi)');
      }
      loadAllStations(countValidCoords(_stations) <= SOLO_JOGJA_KRL_STATIONS.length, false);
    } else {
      removeTransitMapLayers();
      if (typeof showToast === 'function') showToast('Layer stasiun transit disembunyikan');
    }
  }

  // ── Global handlers ──
  window.openTransitModal = function () {
    injectStyles();
    _selectedStation = null;
    if (typeof openNpSheet === 'function') openNpSheet('transitSheet');
    if (!_stations.length) loadStationsCache();
    renderListView();
    loadAllStations(false);
  };
  window.openTransitStation = function (uid) {
    injectStyles();
    if (!_stations.length) loadStationsCache();
    const st = _stations.find((x) => x.uid === uid);
    if (!st) { window.openTransitModal(); return; }
    _selectedStation = st;
    _showPast = false;
    if (typeof openNpSheet === 'function') openNpSheet('transitSheet');
    renderDetailView(false);
  };
  window.updateTransitMapLayer = updateTransitMapLayer;
  window.setTransitLayerEnabled = setTransitLayerEnabled;
  window.isTransitLayerEnabled = isTransitLayerEnabled;
  window.toggleTransitLayerCat = toggleTransitLayerCat;
  window.getTransitLayerCats = getTransitLayerCats;
  window._ptSetCat = function (c) { _activeCat = c; renderListView(); };
  window._ptSearch = function (v) { _searchQ = v; renderListView(); };
  window._ptRefreshAll = function () { loadAllStations(true); };
  window._ptSelectStation = function (uid) {
    _selectedStation = _stations.find((x) => x.uid === uid) || null;
    _showPast = false;
    if (_selectedStation) renderDetailView(false);
  };
  window._ptBack = function () { _selectedStation = null; renderListView(); };
  window._ptReloadDetail = function () { if (_selectedStation) renderDetailView(true); };
  window._ptToggleFav = toggleFav;
  window._ptTogglePast = function () { _showPast = !_showPast; if (_selectedStation) renderDetailView(false); };
  window._ptRoute = routeToStation;
  window._ptOpenExt = openExternalUrl;

  function _syncTransitToggleUi() {
    const chk = document.getElementById('npTogTransitLayer');
    if (chk) chk.checked = isTransitLayerEnabled();
    syncTransitFilterChipsUi();
    if (isTransitLayerEnabled()) {
      if (!_stations.length) loadStationsCache();
      updateTransitMapLayer(true);
      if (countValidCoords(_stations) === 0) {
        loadAllStations(false, false);
      }
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(_syncTransitToggleUi, 400));
  } else {
    setTimeout(_syncTransitToggleUi, 400);
  }
})();
