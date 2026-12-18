// ═══════════════════════════════════════════════════════════════════════
// Gesits Nav — Deteksi & Animasi Hujan untuk Trip Replay & Video Replay
// Sumber: (1) Rekaman cuaca/radar saat trip berlangsung,
//         (2) Riwayat hujan per jam Open-Meteo (forecast / ERA5 archive)
//             untuk trip lama atau trip tanpa log cuaca lokal.
// ═══════════════════════════════════════════════════════════════════════
(function(){
  'use strict';

  const LIVE_LOG_KEY = 'trip_rain_log_v1';
  const CACHE_KEY = 'replay_rain_cache_v1';
  const CACHE_MAX = 40;
  const LIVE_PROBE_INTERVAL_MS = 180000; // cek Open-Meteo ringan maks tiap 3 menit saat bergerak
  const LIVE_SEG_MAX = 140;

  let _liveSegs = _loadJson(LIVE_LOG_KEY, []);
  if(!Array.isArray(_liveSegs)) _liveSegs = [];
  let _liveHadCheck = false;
  let _liveLastProbeTs = 0;
  let _liveProbeInFlight = false;
  let _liveProbedCode = null;
  let _liveProbedMm = 0;
  let _liveProbedTs = 0;

  let _memCache = new Map();
  let _inflight = new Map();

  // Live interactive replay overlay state
  let _liveRafId = null;
  let _liveOverlayState = null;

  // Deterministic particle seeds (reusable across live + MP4 export)
  const FAR_COUNT = 68;
  const MID_COUNT = 54;
  const NEAR_COUNT = 26;
  const SPLASH_COUNT = 18;

  function _hash(n){
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
    return x - Math.floor(x);
  }
  function _buildSeeds(count, salt){
    const out = [];
    for(let i = 0; i < count; i++){
      out.push({
        x: _hash(i * 3.1 + salt),
        y: _hash(i * 7.3 + salt + 19.7),
        len: 0.72 + _hash(i * 5.7 + salt + 41.2) * 0.56,
        spd: 0.80 + _hash(i * 11.3 + salt + 73.1) * 0.48,
        alpha: 0.65 + _hash(i * 13.7 + salt + 97.5) * 0.35,
        phase: _hash(i * 17.9 + salt + 123.4)
      });
    }
    return out;
  }
  const FAR_DROPS = _buildSeeds(FAR_COUNT, 1.3);
  const MID_DROPS = _buildSeeds(MID_COUNT, 29.7);
  const NEAR_DROPS = _buildSeeds(NEAR_COUNT, 61.1);
  const SPLASHES = _buildSeeds(SPLASH_COUNT, 97.9);

  function _loadJson(key, fallback){
    try{
      const raw = JSON.parse(localStorage.getItem(key) || 'null');
      return raw == null ? fallback : raw;
    }catch(e){ return fallback; }
  }
  function _saveJson(key, val){
    try{ localStorage.setItem(key, JSON.stringify(val)); }catch(e){}
  }

  function _clamp(v, lo, hi){ return Math.max(lo, Math.min(hi, v)); }

  // Klasifikasi level hujan: 0 = cerah, 1 = gerimis/hujan ringan, 2 = hujan lebat, 3 = badai petir
  function _classifyWmoAndMm(wc, mm){
    const code = Number(wc) || 0;
    const precip = Math.max(0, Number(mm) || 0);
    if(code >= 95 && code <= 99) return { level: 3, thunder: true };
    if(precip >= 4.0 || code === 65 || code === 67 || code === 75 || code === 82) return { level: 2, thunder: false };
    if(precip >= 0.25 || (code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return { level: 1, thunder: false };
    return { level: 0, thunder: false };
  }

  function _labelForLevel(level, thunder, mm){
    if(thunder || level >= 3) return 'Badai Petir';
    if(level >= 2) return 'Hujan Lebat';
    if(mm != null && mm > 0 && mm < 1.2) return 'Gerimis';
    return 'Hujan';
  }

  // ── 1. LIVE RECORDING DURING RIDES ──────────────────────────────────
  function resetLiveLog(){
    _liveSegs = [];
    _liveHadCheck = false;
    _liveProbedCode = null;
    _liveProbedMm = 0;
    _liveProbedTs = 0;
    try{ localStorage.removeItem(LIVE_LOG_KEY); }catch(e){}
  }

  function _detectCurrentLiveRain(){
    const now = Date.now();
    // 1. Rain-on-route probe (esp32-gmap.js) — jarak <= 0.7 km berarti sedang di area hujan
    try{
      if(typeof _rainRouteState !== 'undefined' && _rainRouteState && _rainRouteState.detected){
        const dKm = Number(_rainRouteState.distKm);
        if(Number.isFinite(dKm) && dKm <= 0.75){
          _liveHadCheck = true;
          return { level: _rainRouteState.heavy ? 2 : 1, mm: _rainRouteState.heavy ? 5.0 : 1.5, thunder: false };
        }
        if(now - Number(_rainRouteState.lastProbeTs || 0) < 120000){
          _liveHadCheck = true;
        }
      }
    }catch(e){}

    // 2. RainViewer live sky status (app-core.js)
    try{
      if(typeof _rainRadarState !== 'undefined' && _rainRadarState && _rainRadarState.skyStatus === 'rain'){
        _liveHadCheck = true;
        return { level: 1, mm: 1.5, thunder: false };
      }
    }catch(e){}

    // 3. Dedicated live Open-Meteo probe (segar <= 10 mnt)
    if(_liveProbedTs > 0 && (now - _liveProbedTs) < 600000){
      _liveHadCheck = true;
      const cls = _classifyWmoAndMm(_liveProbedCode, _liveProbedMm);
      if(cls.level > 0) return { level: cls.level, mm: _liveProbedMm, thunder: cls.thunder };
    }

    // 4. Home weather code (segar <= 25 mnt)
    try{
      if(typeof _homeWeatherLastCode !== 'undefined' && _homeWeatherLastCode != null && typeof _homeWeatherLastTs !== 'undefined' && (now - _homeWeatherLastTs) < 1500000){
        _liveHadCheck = true;
        const cls = _classifyWmoAndMm(_homeWeatherLastCode, 0);
        if(cls.level > 0) return { level: cls.level, mm: cls.level >= 2 ? 4.5 : 1.0, thunder: cls.thunder };
      }
    }catch(e){}

    return { level: 0, mm: 0, thunder: false };
  }

  async function _probeLiveOpenMeteo(lat, lng){
    if(_liveProbeInFlight) return;
    _liveProbeInFlight = true;
    _liveLastProbeTs = Date.now();
    try{
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const tid = ctrl ? setTimeout(()=>ctrl.abort(), 5000) : null;
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${Number(lat).toFixed(4)}&longitude=${Number(lng).toFixed(4)}&current=rain,showers,precipitation,weather_code&forecast_days=1&timezone=UTC`;
      const res = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
      if(tid) clearTimeout(tid);
      if(!res.ok) return;
      const json = await res.json();
      const cur = json && json.current;
      if(!cur) return;
      const mm = Math.max(Number(cur.precipitation || 0), Number(cur.rain || 0) + Number(cur.showers || 0));
      _liveProbedCode = Number(cur.weather_code || 0);
      _liveProbedMm = Number.isFinite(mm) ? mm : 0;
      _liveProbedTs = Date.now();
      _liveHadCheck = true;
    }catch(e){
    }finally{
      _liveProbeInFlight = false;
    }
  }

  function recordLiveTick(tsSec, spdKmh, lat, lng){
    const now = Date.now();
    if(Number.isFinite(lat) && Number.isFinite(lng) && Number(spdKmh) >= 6){
      if(!_liveProbeInFlight && (now - _liveLastProbeTs) >= LIVE_PROBE_INTERVAL_MS){
        _probeLiveOpenMeteo(lat, lng);
      }
    }
    const ts = Math.round(Number(tsSec) || (now / 1000));
    const cur = _detectCurrentLiveRain();
    if(cur.level <= 0) return;

    const last = _liveSegs[_liveSegs.length - 1];
    // Gabung ke segmen hujan sebelumnya jika gap <= 180 detik & level sama
    if(last && (ts - last[1]) <= 180 && last[2] === cur.level){
      last[1] = Math.max(last[1], ts);
      if(cur.mm > (last[3] || 0)) last[3] = Math.round(cur.mm * 10) / 10;
    } else {
      // Pad +/-15 detik di sekitar tick deteksi agar segmen tunggal tidak berdurasi 0
      _liveSegs.push([ts - 15, ts + 20, cur.level, Math.round((cur.mm || 0) * 10) / 10]);
      if(_liveSegs.length > LIVE_SEG_MAX) _liveSegs.shift();
    }
    if(_liveSegs.length && (_liveSegs.length % 2 === 1 || (now % 10000) < 2500)){
      _saveJson(LIVE_LOG_KEY, _liveSegs);
    }
  }

  function getLiveRainExport(){
    if(_liveSegs.length > 0){
      return {
        rainSegs: _liveSegs.map(s => s.slice()),
        rainSource: 'live',
        rainCheckedAt: Date.now()
      };
    }
    if(_liveHadCheck){
      return {
        rainSegs: [],
        rainSource: 'live',
        rainCheckedAt: Date.now()
      };
    }
    return {};
  }

  // ── 2. HISTORICAL & POST-TRIP WEATHER RESOLUTION ────────────────────
  function _tripKey(trip, path, rows){
    if(trip && trip.id) return String(trip.id);
    const d = trip && trip.date ? String(trip.date).slice(0, 19) : '';
    const dist = Number((trip && trip.distance) || 0).toFixed(2);
    const p0 = (Array.isArray(path) && path.length) ? `${Number(path[0][0]).toFixed(2)},${Number(path[0][1]).toFixed(2)}` : '';
    const t0 = (Array.isArray(rows) && rows.length) ? Math.round(Number(rows[0][0] || 0)) : 0;
    return `trip_${d}_${dist}_${p0}_${t0}`;
  }

  function _readCache(key){
    if(_memCache.has(key)) return _memCache.get(key);
    const store = _loadJson(CACHE_KEY, {});
    if(store && store[key]){
      _memCache.set(key, store[key]);
      return store[key];
    }
    return null;
  }

  function _writeCache(key, data){
    _memCache.set(key, data);
    const store = _loadJson(CACHE_KEY, {});
    const safe = (store && typeof store === 'object') ? store : {};
    safe[key] = data;
    const keys = Object.keys(safe);
    if(keys.length > CACHE_MAX){
      keys.sort((a, b) => Number((safe[a] && safe[a].cachedAt) || 0) - Number((safe[b] && safe[b].cachedAt) || 0));
      while(keys.length > CACHE_MAX){
        const k = keys.shift();
        delete safe[k];
      }
    }
    _saveJson(CACHE_KEY, safe);
  }

  function _distKmApprox(lng1, lat1, lng2, lat2){
    const dLat = (lat2 - lat1) * 111.32;
    const dLng = (lng2 - lng1) * 111.32 * Math.cos(((lat1 + lat2) * 0.5) * Math.PI / 180);
    return Math.sqrt(dLat * dLat + dLng * dLng);
  }

  function _sampleRoutePoints(path){
    if(!Array.isArray(path) || !path.length) return [];
    const maxPts = 4;
    const idxs = [];
    if(path.length <= 1) idxs.push(0);
    else {
      for(let i = 0; i < maxPts; i++){
        const idx = Math.round((i / (maxPts - 1)) * (path.length - 1));
        if(!idxs.includes(idx)) idxs.push(idx);
      }
    }
    const pts = [];
    idxs.forEach(idx => {
      const p = path[idx];
      if(!p || !Number.isFinite(Number(p[0])) || !Number.isFinite(Number(p[1]))) return;
      const lng = Number(p[0]), lat = Number(p[1]);
      if(pts.length && _distKmApprox(pts[pts.length - 1].lng, pts[pts.length - 1].lat, lng, lat) < 2.2) return;
      pts.push({ lng, lat, ts: Number(p[2]) || 0 });
    });
    if(!pts.length && path[0] && Number.isFinite(Number(path[0][0])) && Number.isFinite(Number(path[0][1]))){
      pts.push({ lng: Number(path[0][0]), lat: Number(path[0][1]), ts: Number(path[0][2]) || 0 });
    }
    return pts;
  }

  function _utcDateStr(sec){
    const d = new Date(sec * 1000);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }

  function _summarizeSegs(segs, tStart, tEnd, source){
    const clean = [];
    const sorted = (Array.isArray(segs) ? segs : [])
      .filter(s => Array.isArray(s) && s.length >= 3 && Number.isFinite(Number(s[0])) && Number.isFinite(Number(s[1])) && Number(s[2]) > 0)
      .map(s => [Number(s[0]), Number(s[1]), Number(s[2]), Number(s[3] || 0)])
      .sort((a, b) => a[0] - b[0]);

    for(const s of sorted){
      const prev = clean[clean.length - 1];
      if(prev && s[0] <= prev[1] + 90 && s[2] === prev[2]){
        prev[1] = Math.max(prev[1], s[1]);
        prev[3] = Math.max(prev[3], s[3]);
      } else {
        clean.push(s.slice());
      }
    }

    const span = Math.max(1, (tEnd - tStart) || 1);
    let wetSec = 0, maxLevel = 0, maxMm = 0, hasThunder = false;
    for(const s of clean){
      const a = Math.max(tStart, s[0]);
      const b = Math.min(tEnd, s[1]);
      if(b > a) wetSec += (b - a);
      else if(s[1] >= tStart && s[0] <= tEnd) wetSec += Math.min(span, 30);
      if(s[2] > maxLevel) maxLevel = s[2];
      if(s[3] > maxMm) maxMm = s[3];
      if(s[2] >= 3) hasThunder = true;
    }
    const hasRain = clean.length > 0 && maxLevel > 0;
    const rainPct = hasRain ? _clamp(Math.round((wetSec / span) * 100), 1, 100) : 0;
    return {
      status: 'ready',
      hasRain,
      rainPct,
      maxLevel,
      maxMm: Math.round(maxMm * 10) / 10,
      hasThunder,
      source: source || 'open-meteo',
      segs: clean,
      spanSec: span,
      label: hasRain ? _labelForLevel(maxLevel, hasThunder, maxMm) : 'Cerah',
      cachedAt: Date.now()
    };
  }

  function _mergeSegLists(a, b){
    return (Array.isArray(a) ? a : []).concat(Array.isArray(b) ? b : []);
  }

  async function _fetchOpenMeteoHourly(url){
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const tid = ctrl ? setTimeout(()=>ctrl.abort(), 6500) : null;
    try{
      const res = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
      if(tid) clearTimeout(tid);
      if(!res.ok) return null;
      const json = await res.json();
      return Array.isArray(json) ? json : [json];
    }catch(e){
      if(tid) clearTimeout(tid);
      return null;
    }
  }

  async function _queryTripWeatherFromOpenMeteo(path, tStart, tEnd){
    const pts = _sampleRoutePoints(path);
    if(!pts.length || !Number.isFinite(tStart) || !Number.isFinite(tEnd) || tStart <= 0) return null;

    const startDate = _utcDateStr(tStart - 43200);
    const endDate = _utcDateStr(tEnd + 43200);
    const lats = pts.map(p => p.lat.toFixed(4)).join(',');
    const lngs = pts.map(p => p.lng.toFixed(4)).join(',');
    const query = `latitude=${lats}&longitude=${lngs}&start_date=${startDate}&end_date=${endDate}&hourly=precipitation,rain,showers,weather_code&timezone=UTC`;

    const ageDays = (Date.now() / 1000 - tStart) / 86400;
    const urls = ageDays < 4.5
      ? [`https://api.open-meteo.com/v1/forecast?${query}`, `https://archive-api.open-meteo.com/v1/archive?${query}`]
      : (ageDays <= 90
        ? [`https://archive-api.open-meteo.com/v1/archive?${query}`, `https://api.open-meteo.com/v1/forecast?${query}`]
        : [`https://archive-api.open-meteo.com/v1/archive?${query}`]);

    let list = null;
    for(const u of urls){
      const got = await _fetchOpenMeteoHourly(u);
      if(got && got.length && got[0] && got[0].hourly && Array.isArray(got[0].hourly.time) && got[0].hourly.time.length){
        const hasAnyVal = (got[0].hourly.precipitation || []).some(v => v != null) || (got[0].hourly.weather_code || []).some(v => v != null);
        if(hasAnyVal){ list = got; break; }
      }
    }
    if(!list) return null;

    // Siapkan array per-titik { lat, lng, times[], mm[], wc[] }
    const stations = [];
    for(let i = 0; i < pts.length; i++){
      const item = list[i];
      if(!item || !item.hourly || !Array.isArray(item.hourly.time)) continue;
      const h = item.hourly;
      const times = h.time.map(s => Date.parse(s.endsWith('Z') ? s : (s + ':00Z')) / 1000);
      stations.push({
        lat: pts[i].lat,
        lng: pts[i].lng,
        times,
        rain: h.rain || [],
        showers: h.showers || [],
        precip: h.precipitation || [],
        wc: h.weather_code || []
      });
    }
    if(!stations.length) return null;

    // Evaluasi cuaca pada tiap slot waktu sepanjang perjalanan
    const stepSec = Math.max(60, Math.min(300, Math.round((tEnd - tStart) / 36)));
    const segs = [];

    const stationAt = (ts) => {
      if(stations.length === 1) return stations[0];
      // Cari titik path terdekat terhadap waktu ts
      let target = path[0];
      if(path.length >= 2){
        let bestDf = Infinity;
        for(let j = 0; j < path.length; j++){
          const df = Math.abs(Number(path[j][2] || 0) - ts);
          if(df < bestDf){ bestDf = df; target = path[j]; }
        }
      }
      const pLng = Number(target[0]), pLat = Number(target[1]);
      let bestS = stations[0], bestD = Infinity;
      for(const st of stations){
        const d = _distKmApprox(pLng, pLat, st.lng, st.lat);
        if(d < bestD){ bestD = d; bestS = st; }
      }
      return bestS;
    };

    const sampleAt = (ts) => {
      const st = stationAt(ts);
      let bi = 0, bd = Infinity;
      for(let i = 0; i < st.times.length; i++){
        const df = Math.abs(st.times[i] - ts);
        if(df < bd){ bd = df; bi = i; }
      }
      if(bd > 5400) return { level: 0, mm: 0, thunder: false };
      const mm = Math.max(Number(st.precip[bi] || 0), Number(st.rain[bi] || 0) + Number(st.showers[bi] || 0));
      const wc = Number(st.wc[bi] || 0);
      const cls = _classifyWmoAndMm(wc, mm);
      return { level: cls.level, mm: Number.isFinite(mm) ? mm : 0, thunder: cls.thunder };
    };

    for(let ts = tStart; ts <= tEnd; ts += stepSec){
      const s = sampleAt(ts);
      if(s.level <= 0) continue;
      const a = ts;
      const b = Math.min(tEnd, ts + stepSec);
      const prev = segs[segs.length - 1];
      if(prev && a <= prev[1] + 5 && prev[2] === s.level){
        prev[1] = b;
        prev[3] = Math.max(prev[3], s.mm);
      } else {
        segs.push([a, b, s.level, Math.round(s.mm * 10) / 10]);
      }
    }
    return segs;
  }

  function getCachedTripRain(trip, path, rows){
    const tStart = _resolveStartSec(path, rows);
    const tEnd = _resolveEndSec(path, rows, tStart);
    if(trip && trip.isLive){
      const liveSegs = _liveSegs.length ? _liveSegs : (Array.isArray(trip.rainSegs) ? trip.rainSegs : []);
      if(liveSegs.length) return _summarizeSegs(liveSegs, tStart, tEnd, 'live');
    }
    const key = _tripKey(trip, path, rows);
    const cached = _readCache(key);
    if(cached) return cached;
    if(trip && Array.isArray(trip.rainSegs) && trip.rainSegs.length > 0){
      return _summarizeSegs(trip.rainSegs, tStart, tEnd, trip.rainSource || 'live');
    }
    return null;
  }

  function _resolveStartSec(path, rows){
    const r0 = (Array.isArray(rows) && rows.length) ? Number(rows[0][0]) : NaN;
    const p0 = (Array.isArray(path) && path.length) ? Number(path[0][2]) : NaN;
    if(Number.isFinite(p0) && p0 > 0 && (!Number.isFinite(r0) || p0 < r0)) return p0;
    if(Number.isFinite(r0) && r0 > 0) return r0;
    return Math.round(Date.now() / 1000);
  }
  function _resolveEndSec(path, rows, fallbackStart){
    const r1 = (Array.isArray(rows) && rows.length) ? Number(rows[rows.length - 1][0]) : NaN;
    const p1 = (Array.isArray(path) && path.length) ? Number(path[path.length - 1][2]) : NaN;
    if(Number.isFinite(p1) && p1 > 0 && (!Number.isFinite(r1) || p1 > r1)) return p1;
    if(Number.isFinite(r1) && r1 > 0) return r1;
    return fallbackStart + 60;
  }

  async function ensureTripRainData(trip, path, rows){
    const tStart = _resolveStartSec(path, rows);
    const tEnd = _resolveEndSec(path, rows, tStart);
    const key = _tripKey(trip, path, rows);

    // Live trip: gabungkan log live dengan cek ulang Open-Meteo jika belum ada segmen
    if(trip && trip.isLive && _liveSegs.length){
      return _summarizeSegs(_liveSegs, tStart, tEnd, 'live');
    }

    const cached = _readCache(key);
    if(cached && cached.status === 'ready'){
      return cached;
    }

    // Jika trip baru punya log live lengkap dari perjalanan & tidak terdeteksi kosong meragukan
    if(trip && trip.rainSource === 'live' && Array.isArray(trip.rainSegs) && trip.rainSegs.length > 0){
      const sum = _summarizeSegs(trip.rainSegs, tStart, tEnd, 'live');
      _writeCache(key, sum);
      return sum;
    }

    if(_inflight.has(key)) return _inflight.get(key);

    const p = (async ()=>{
      const liveSegs = (trip && Array.isArray(trip.rainSegs)) ? trip.rainSegs : [];
      const apiSegs = (Array.isArray(path) && path.length >= 1)
        ? await _queryTripWeatherFromOpenMeteo(path, tStart, tEnd)
        : null;

      if(apiSegs == null){
        // Offline / API gagal — fallback ke rekaman live jika ada
        if(liveSegs.length || (trip && trip.rainSource === 'live')){
          return _summarizeSegs(liveSegs, tStart, tEnd, 'live');
        }
        return {
          status: 'unavailable',
          hasRain: false,
          rainPct: 0,
          maxLevel: 0,
          maxMm: 0,
          hasThunder: false,
          source: 'offline',
          segs: [],
          spanSec: Math.max(1, tEnd - tStart),
          label: 'Tidak terhubung',
          cachedAt: Date.now()
        };
      }

      const merged = _mergeSegLists(liveSegs, apiSegs);
      const src = liveSegs.length ? 'live+open-meteo' : 'open-meteo';
      const summary = _summarizeSegs(merged, tStart, tEnd, src);
      _writeCache(key, summary);
      return summary;
    })();

    _inflight.set(key, p);
    try{
      return await p;
    }finally{
      _inflight.delete(key);
    }
  }

  // ── 3. RAIN STATE AT CURRENT REPLAY TIMESTAMP ───────────────────────
  function getRainAtTs(rainData, tsSec){
    if(!rainData || !rainData.hasRain || !Array.isArray(rainData.segs) || !rainData.segs.length){
      return { active: false, intensity: 0, level: 0, thunder: false, label: '' };
    }
    const ts = Number(tsSec);
    if(!Number.isFinite(ts)) return { active: false, intensity: 0, level: 0, thunder: false, label: '' };

    const fadeSec = _clamp((Number(rainData.spanSec) || 600) * 0.025, 4, 45);
    let bestInt = 0, bestLevel = 0, bestMm = 0, thunder = false;

    for(const s of rainData.segs){
      const a = Number(s[0]), b = Number(s[1]), lvl = Number(s[2] || 1), mm = Number(s[3] || 0);
      if(ts < a - fadeSec || ts > b + fadeSec) continue;
      let env = 1;
      if(ts < a) env = (ts - (a - fadeSec)) / fadeSec;
      else if(ts > b) env = ((b + fadeSec) - ts) / fadeSec;
      env = _clamp(env, 0, 1);
      // Smoothstep easing
      env = env * env * (3 - 2 * env);
      if(env > bestInt || (env === bestInt && lvl > bestLevel)){
        bestInt = env;
        bestLevel = lvl;
        bestMm = mm;
        if(lvl >= 3) thunder = true;
      }
    }

    if(bestInt < 0.03){
      return { active: false, intensity: 0, level: 0, thunder: false, label: '' };
    }
    return {
      active: true,
      intensity: bestInt,
      level: bestLevel,
      thunder,
      mm: bestMm,
      label: _labelForLevel(bestLevel, thunder, bestMm)
    };
  }

  // ── 4. CINEMATIC RAIN CANVAS RENDERER ───────────────────────────────
  function _drawRainStreakLayer(ctx, W, mapH, drops, count, lenBase, lineW, baseAlpha, speedMult, slantPx, animSec){
    ctx.strokeStyle = '#cfeaff';
    ctx.lineWidth = lineW;
    ctx.lineCap = 'round';

    const spanH = mapH + 80;
    const spanW = W + 160;
    for(let i = 0; i < count; i++){
      const d = drops[i];
      const vy = speedMult * d.spd;
      const vx = slantPx * d.spd * 0.48;
      const tY = (d.y * spanH + animSec * vy) % spanH;
      const tX = (((d.x * spanW + animSec * vx) % spanW) + spanW) % spanW;
      const x1 = tX - 80;
      const y1 = tY - 40;
      const len = lenBase * d.len;
      const x2 = x1 + slantPx * (len / 42);
      const y2 = y1 + len;
      ctx.globalAlpha = baseAlpha * d.alpha;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
  }

  function _drawRainBadge(ctx, W, opts, alpha){
    const label = opts.label || 'Hujan';
    const isHeavy = opts.level >= 2;
    const isThunder = !!opts.thunder || opts.level >= 3;
    const txt = (isThunder ? '⛈️ ' : '🌧️ ') + label.toUpperCase();
    const compact = !!opts.compact;
    const fontSize = compact ? 10.5 : 12.5;
    const padX = compact ? 10 : 14;
    const bh = compact ? 24 : 30;
    const by = opts.badgeTop != null ? opts.badgeTop : (compact ? 40 : 88);

    ctx.save();
    ctx.globalAlpha = _clamp(alpha * 1.15, 0, 1);
    ctx.font = `800 ${fontSize}px Inter,Arial,sans-serif`;
    const tw = ctx.measureText(txt).width;
    const bw = Math.round(tw + padX * 2);
    const bx = compact ? (W - bw - 8) : Math.round((W - bw) * 0.5);

    if(typeof _roundRectPath === 'function') _roundRectPath(ctx, bx, by, bw, bh, bh / 2);
    else { ctx.beginPath(); ctx.rect(bx, by, bw, bh); }
    ctx.fillStyle = isThunder ? 'rgba(30,22,56,0.84)' : (isHeavy ? 'rgba(10,25,47,0.84)' : 'rgba(9,20,38,0.78)');
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = isThunder ? 'rgba(196,181,253,0.78)' : (isHeavy ? 'rgba(56,189,248,0.85)' : 'rgba(125,211,252,0.68)');
    ctx.stroke();

    ctx.fillStyle = isThunder ? '#ede9fe' : '#e0f2fe';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, bx + bw / 2, by + bh / 2 + 0.5);
    ctx.restore();
  }

  function drawRainOverlay(ctx, W, mapH, opts){
    if(!ctx || !opts) return;
    const intensity = _clamp(Number(opts.intensity || 0), 0, 1);
    if(intensity <= 0.02) return;

    const level = Number(opts.level || 1);
    const heavyFactor = level >= 3 ? 1.0 : (level >= 2 ? 0.85 : 0.48);
    const eff = intensity * (0.55 + 0.45 * heavyFactor);
    const spd = Math.max(0, Number(opts.speedKmh || 0));
    const animSec = Number(opts.animSec || 0);
    const compact = !!opts.compact;

    // Arah miring hujan mengikuti laju motor (angin relatif)
    const slantPx = -(8 + Math.min(20, spd * 0.28) + (level >= 2 ? 6 : 0));
    const speedBase = (compact ? 260 : 420) * (level >= 2 ? 1.32 : 1.0) + spd * 2.2;

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, mapH);
    ctx.clip();

    // 1. Nuansa mendung dingin agar garis hujan menonjol jelas di peta siang maupun malam
    const tintAlpha = intensity * (level >= 3 ? 0.34 : (level >= 2 ? 0.27 : 0.16));
    const atm = ctx.createLinearGradient(0, 0, 0, mapH);
    atm.addColorStop(0, `rgba(12, 24, 46, ${(tintAlpha * 1.25).toFixed(3)})`);
    atm.addColorStop(0.55, `rgba(18, 34, 58, ${(tintAlpha * 0.85).toFixed(3)})`);
    atm.addColorStop(1, `rgba(8, 18, 34, ${(tintAlpha * 1.1).toFixed(3)})`);
    ctx.fillStyle = atm;
    ctx.fillRect(0, 0, W, mapH);

    // 2. Kilatan petir halus & deterministik khusus badai (WMO 95-99)
    if(opts.thunder || level >= 3){
      const cycle = (animSec * 0.32) % 1;
      let flash = 0;
      if(cycle > 0.18 && cycle < 0.23) flash = Math.sin(((cycle - 0.18) / 0.05) * Math.PI) * 0.24;
      else if(cycle > 0.25 && cycle < 0.285) flash = Math.sin(((cycle - 0.25) / 0.035) * Math.PI) * 0.16;
      else if(cycle > 0.72 && cycle < 0.76) flash = Math.sin(((cycle - 0.72) / 0.04) * Math.PI) * 0.19;
      if(flash > 0.005){
        ctx.fillStyle = `rgba(218, 236, 255, ${(flash * intensity).toFixed(3)})`;
        ctx.fillRect(0, 0, W, mapH);
      }
    }

    // 3. Tetesan hujan 3 lapisan kedalaman
    const scaleCount = (base) => Math.max(12, Math.round(base * (level >= 3 ? 1.0 : (level >= 2 ? 0.92 : 0.62)) * (compact ? 0.72 : 1.0)));
    _drawRainStreakLayer(ctx, W, mapH, FAR_DROPS,  scaleCount(FAR_COUNT),  compact ? 14 : 22, compact ? 0.9 : 1.1, 0.24 * eff, speedBase * 0.62, slantPx * 0.65, animSec);
    _drawRainStreakLayer(ctx, W, mapH, MID_DROPS,  scaleCount(MID_COUNT),  compact ? 22 : 34, compact ? 1.2 : 1.6, 0.38 * eff, speedBase * 0.92, slantPx * 0.95, animSec);
    _drawRainStreakLayer(ctx, W, mapH, NEAR_DROPS, scaleCount(NEAR_COUNT), compact ? 30 : 48, compact ? 1.6 : 2.1, 0.46 * eff, speedBase * 1.24, slantPx * 1.22, animSec);

    // 4. Riak percikan air halus di permukaan peta
    const splashN = Math.round((compact ? 10 : SPLASH_COUNT) * (level >= 2 ? 1.0 : 0.6));
    ctx.strokeStyle = '#bae6fd';
    ctx.lineWidth = compact ? 0.9 : 1.2;
    for(let i = 0; i < splashN; i++){
      const s = SPLASHES[i];
      const p = (animSec * (1.15 + s.spd * 0.6) + s.phase) % 1;
      const sx = s.x * W;
      const sy = mapH * (0.28 + s.y * 0.66);
      const rx = (compact ? 4 : 7) + p * (compact ? 9 : 15);
      const ry = rx * 0.42;
      ctx.globalAlpha = (1 - p) * 0.34 * eff * s.alpha;
      ctx.beginPath();
      ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();

    // 5. Badge status hujan (di luar clip? tetap aman di dalam mapH)
    if(!opts.hideBadge){
      _drawRainBadge(ctx, W, opts, intensity);
    }
  }

  // ── 5. LIVE INTERACTIVE REPLAY OVERLAY CANVAS ───────────────────────
  function _stopLiveOverlayLoop(){
    if(_liveRafId){
      cancelAnimationFrame(_liveRafId);
      _liveRafId = null;
    }
  }

  function _clearLiveCanvas(){
    const cv = document.getElementById('replayRainCanvas');
    if(!cv) return;
    const ctx = cv.getContext('2d');
    if(ctx) ctx.clearRect(0, 0, cv.width, cv.height);
  }

  function _tickLiveOverlay(nowMs){
    _liveRafId = null;
    const ov = document.getElementById('tripReplayOverlay');
    if(!ov || !ov.classList.contains('show') || !_liveOverlayState){
      _clearLiveCanvas();
      return;
    }
    const cv = document.getElementById('replayRainCanvas');
    if(!cv){ return; }
    const st = _liveOverlayState;
    const curTs = Number.isFinite(st.curTs) ? st.curTs : 0;
    const rain = getRainAtTs(st.rainData, curTs);
    if(!rain.active){
      _clearLiveCanvas();
      return;
    }
    const w = Math.max(1, cv.clientWidth || 320);
    const h = Math.max(1, cv.clientHeight || 240);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const tw = Math.round(w * dpr), th = Math.round(h * dpr);
    if(cv.width !== tw || cv.height !== th){
      cv.width = tw; cv.height = th;
    }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const rows = st.rows || [];
    const r = rows[st.idx || 0] || [];
    const spd = Number(r[1] || 0);

    drawRainOverlay(ctx, w, h, {
      intensity: rain.intensity,
      level: rain.level,
      thunder: rain.thunder,
      label: rain.label,
      speedKmh: spd,
      animSec: (nowMs || performance.now()) / 1000,
      compact: true,
      badgeTop: 38
    });

    _liveRafId = requestAnimationFrame(_tickLiveOverlay);
  }

  function syncLiveOverlay(replayState){
    _liveOverlayState = replayState || null;
    if(!replayState || !replayState.rainData || !replayState.rainData.hasRain){
      _stopLiveOverlayLoop();
      _clearLiveCanvas();
      return;
    }
    const rain = getRainAtTs(replayState.rainData, replayState.curTs);
    if(!rain.active){
      _stopLiveOverlayLoop();
      _clearLiveCanvas();
      return;
    }
    if(!_liveRafId){
      _liveRafId = requestAnimationFrame(_tickLiveOverlay);
    }
  }

  function stopLiveOverlay(){
    _stopLiveOverlayLoop();
    _liveOverlayState = null;
    _clearLiveCanvas();
  }

  window.ReplayRain = {
    resetLiveLog,
    recordLiveTick,
    getLiveRainExport,
    getCachedTripRain,
    ensureTripRainData,
    getRainAtTs,
    drawRainOverlay,
    syncLiveOverlay,
    stopLiveOverlay
  };
})();
