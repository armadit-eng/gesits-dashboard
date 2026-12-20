/* ═══════════════════════════════════════════════════════════════════════
 * Pengingat Waktu Sholat (Offline — Standar Kemenag RI)
 * - Dihitung langsung dari koordinat GPS + zona waktu HP (tanpa kuota/API)
 * - Parameter Kemenag RI: Subuh -20°, Isya -18°, Ashar Syafi'i (1), +2 mnt ihtiyat
 * - Terintegrasi ke Toast, Banner dalam app (tombol Cari Mushola), TTS, & AT+MAPS
 * ═══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const CFG_KEY = 'prayer_alert_cfg';
  const FIRED_KEY = 'prayer_alert_fired';
  const LAST_COORD_KEY = 'prayer_last_coord';
  const DEFAULT_COORD = { lat: -6.2088, lng: 106.8456, label: 'Default (Jakarta)' };

  const PRAYERS = [
    { key: 'subuh', label: 'Subuh' },
    { key: 'dzuhur', label: 'Dzuhur' },
    { key: 'ashar', label: 'Ashar' },
    { key: 'maghrib', label: 'Maghrib' },
    { key: 'isya', label: 'Isya' }
  ];

  const DEFAULT_CFG = {
    enabled: true,
    preMin: 10,     // 0 | 5 | 10 | 15
    voice: true,
    midAlert: true
  };

  let _timer = null;
  let _uiTimer = null;
  let _bannerHideTimer = null;
  let _cachedDay = '';
  let _cachedCoordKey = '';
  let _cachedSchedule = null;

  // ── Helper Trigonometri (derajat) ──
  const D2R = Math.PI / 180;
  const R2D = 180 / Math.PI;
  function dsin(d) { return Math.sin(d * D2R); }
  function dcos(d) { return Math.cos(d * D2R); }
  function dtan(d) { return Math.tan(d * D2R); }
  function darcsin(x) { return R2D * Math.asin(Math.max(-1, Math.min(1, x))); }
  function darccos(x) { return R2D * Math.acos(Math.max(-1, Math.min(1, x))); }
  function darccot(x) { return R2D * Math.atan(1 / x); }
  function darctan2(y, x) { return R2D * Math.atan2(y, x); }
  function fixAngle(a) { return a - 360 * Math.floor(a / 360); }
  function fixHour(h) { return h - 24 * Math.floor(h / 24); }

  function julianDate(year, month, day) {
    if (month <= 2) { year -= 1; month += 12; }
    const A = Math.floor(year / 100);
    const B = 2 - A + Math.floor(A / 4);
    return Math.floor(365.25 * (year + 4716)) + Math.floor(30.6001 * (month + 1)) + day + B - 1524.5;
  }

  function sunPosition(jd) {
    const D = jd - 2451545.0;
    const g = fixAngle(357.529 + 0.98560028 * D);
    const q = fixAngle(280.459 + 0.98564736 * D);
    const L = fixAngle(q + 1.915 * dsin(g) + 0.020 * dsin(2 * g));
    const e = 23.439 - 0.00000036 * D;
    const RA = darctan2(dcos(e) * dsin(L), dcos(L)) / 15;
    const eqt = q / 15 - fixHour(RA);
    const decl = darcsin(dsin(e) * dsin(L));
    return { decl, eqt };
  }

  function midDay(jd, t) {
    const eqt = sunPosition(jd + t).eqt;
    return fixHour(12 - eqt);
  }

  function sunAngleTime(jd, lat, angle, t, ccw) {
    const decl = sunPosition(jd + t).decl;
    const noon = midDay(jd, t);
    const cosH = (-dsin(angle) - dsin(decl) * dsin(lat)) / (dcos(decl) * dcos(lat));
    if (cosH < -1 || cosH > 1) return NaN;
    const h = darccos(cosH) / 15;
    return noon + (ccw ? -h : h);
  }

  function asrTime(jd, lat, factor, t) {
    const decl = sunPosition(jd + t).decl;
    const angle = -darccot(factor + dtan(Math.abs(lat - decl)));
    return sunAngleTime(jd, lat, angle, t, false);
  }

  /** Hitung 5 waktu sholat (menit sejak 00:00 waktu lokal) — standar Kemenag RI */
  function computePrayerTimes(dateObj, lat, lng, tzHours) {
    const jd = julianDate(dateObj.getFullYear(), dateObj.getMonth() + 1, dateObj.getDate()) - lng / (15 * 24);
    const shift = tzHours - lng / 15;
    const ihtiyat = 2; // +2 menit pengaman standar Kemenag RI

    let fajr = sunAngleTime(jd, lat, 20, 5 / 24, true);
    let dhuhr = midDay(jd, 12 / 24);
    let asr = asrTime(jd, lat, 1, 13 / 24); // Syafi'i (panjang bayangan = 1x benda)
    let maghrib = sunAngleTime(jd, lat, 0.8333, 18 / 24, false);
    let isha = sunAngleTime(jd, lat, 18, 18 / 24, false);

    // Iterasi kedua untuk presisi sub-menit
    if (Number.isFinite(fajr)) fajr = sunAngleTime(jd, lat, 20, fajr / 24, true);
    if (Number.isFinite(dhuhr)) dhuhr = midDay(jd, dhuhr / 24);
    if (Number.isFinite(asr)) asr = asrTime(jd, lat, 1, asr / 24);
    if (Number.isFinite(maghrib)) maghrib = sunAngleTime(jd, lat, 0.8333, maghrib / 24, false);
    if (Number.isFinite(isha)) isha = sunAngleTime(jd, lat, 18, isha / 24, false);

    const toMin = (h) => {
      if (!Number.isFinite(h)) return null;
      const total = Math.round((fixHour(h + shift)) * 60) + ihtiyat;
      return ((total % 1440) + 1440) % 1440;
    };

    return {
      subuh: toMin(fajr),
      dzuhur: toMin(dhuhr),
      ashar: toMin(asr),
      maghrib: toMin(maghrib),
      isya: toMin(isha)
    };
  }

  function fmtMin(m) {
    if (m == null || !Number.isFinite(m)) return '--:--';
    const hh = String(Math.floor(m / 60) % 24).padStart(2, '0');
    const mm = String(Math.floor(m % 60)).padStart(2, '0');
    return hh + ':' + mm;
  }

  function dateKey(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  // ── Pengaturan & Persistensi ──
  function getCfg() {
    try {
      const raw = JSON.parse(localStorage.getItem(CFG_KEY) || '{}');
      return {
        enabled: raw.enabled !== false,
        preMin: [0, 5, 10, 15].includes(Number(raw.preMin)) ? Number(raw.preMin) : 10,
        voice: raw.voice !== false,
        midAlert: raw.midAlert !== false
      };
    } catch (e) {
      return { ...DEFAULT_CFG };
    }
  }

  function saveCfg(patch) {
    const next = { ...getCfg(), ...patch };
    try { localStorage.setItem(CFG_KEY, JSON.stringify(next)); } catch (e) {}
    syncUI();
    return next;
  }

  function getActiveCoord() {
    try {
      if (typeof userLat === 'number' && typeof userLng === 'number' && Number.isFinite(userLat) && Number.isFinite(userLng)) {
        const c = { lat: userLat, lng: userLng, label: 'GPS Aktif' };
        try { localStorage.setItem(LAST_COORD_KEY, JSON.stringify({ lat: userLat, lng: userLng })); } catch (e) {}
        return c;
      }
      const saved = JSON.parse(localStorage.getItem(LAST_COORD_KEY) || 'null');
      if (saved && Number.isFinite(saved.lat) && Number.isFinite(saved.lng)) {
        return { lat: saved.lat, lng: saved.lng, label: 'GPS Terakhir' };
      }
    } catch (e) {}
    return DEFAULT_COORD;
  }

  function getTodaySchedule(now) {
    const d = now || new Date();
    const dk = dateKey(d);
    const coord = getActiveCoord();
    const ck = coord.lat.toFixed(2) + ',' + coord.lng.toFixed(2);
    const tzHours = -d.getTimezoneOffset() / 60;
    if (_cachedSchedule && _cachedDay === dk && _cachedCoordKey === ck) {
      return { times: _cachedSchedule, coord, tzHours, dateKey: dk };
    }
    _cachedDay = dk;
    _cachedCoordKey = ck;
    _cachedSchedule = computePrayerTimes(d, coord.lat, coord.lng, tzHours);
    return { times: _cachedSchedule, coord, tzHours, dateKey: dk };
  }

  function getFiredSet(dk) {
    try {
      const obj = JSON.parse(localStorage.getItem(FIRED_KEY) || '{}');
      if (obj && obj.date === dk && Array.isArray(obj.keys)) return new Set(obj.keys);
    } catch (e) {}
    return new Set();
  }

  function markFired(dk, key) {
    const s = getFiredSet(dk);
    s.add(key);
    try { localStorage.setItem(FIRED_KEY, JSON.stringify({ date: dk, keys: Array.from(s) })); } catch (e) {}
  }

  function getNextPrayer(times, nowMin) {
    for (const p of PRAYERS) {
      const t = times[p.key];
      if (t != null && t > nowMin) {
        return { key: p.key, label: p.label, timeMin: t, diffMin: t - nowMin, tomorrow: false };
      }
    }
    const subuh = times.subuh != null ? times.subuh : 270;
    return { key: 'subuh', label: 'Subuh', timeMin: subuh, diffMin: (1440 - nowMin) + subuh, tomorrow: true };
  }

  function fmtCountdown(diffMin) {
    if (diffMin <= 0) return 'sekarang';
    if (diffMin < 60) return diffMin + ' mnt lagi';
    const j = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    return j + ' jam' + (m > 0 ? ' ' + m + ' mnt' : '');
  }

  // ── Trigger Alert (Banner, Toast, TTS, AT+MAPS) ──
  function hideBanner() {
    const el = document.getElementById('prayerAlertBanner');
    if (el) el.classList.remove('show');
    if (_bannerHideTimer) { clearTimeout(_bannerHideTimer); _bannerHideTimer = null; }
  }

  function showBanner(title, subtitle, isExact) {
    const el = document.getElementById('prayerAlertBanner');
    if (!el) return;
    const tEl = document.getElementById('prayerBannerTitle');
    const sEl = document.getElementById('prayerBannerSub');
    if (tEl) tEl.textContent = title;
    if (sEl) sEl.textContent = subtitle;
    el.classList.toggle('is-exact', !!isExact);
    el.classList.add('show');
    if (_bannerHideTimer) clearTimeout(_bannerHideTimer);
    _bannerHideTimer = setTimeout(hideBanner, isExact ? 30000 : 20000);
  }

  function triggerPrayerAlert(prayerLabel, timeStr, isExact, preMin, isTest) {
    const cfg = getCfg();
    const title = isExact
      ? ('Waktu Sholat ' + prayerLabel)
      : (preMin + ' Menit Menuju ' + prayerLabel);
    const sub = isExact
      ? ('Pukul ' + timeStr + (isTest ? ' · Simulasi' : ' · Saatnya istirahat sejenak'))
      : ('Masuk pukul ' + timeStr + (isTest ? ' · Simulasi' : ' · Siap cari Mushola terdekat'));

    showBanner(title, sub, isExact);

    try {
      if (typeof showToast === 'function') showToast((isExact ? '🕌 ' : '⏰ ') + title + ' (' + timeStr + ')');
    } catch (e) {}

    if (cfg.midAlert && typeof setMapAlert === 'function') {
      const midTxt = isExact
        ? ('SHOLAT ' + prayerLabel.toUpperCase() + ' ' + timeStr)
        : (prayerLabel.toUpperCase() + ' ' + preMin + 'M (' + timeStr + ')');
      setMapAlert(midTxt, isExact ? '#00E676' : '#FFD54F', isExact ? 25000 : 18000);
    }

    if (cfg.voice && typeof speakText === 'function') {
      const speech = isExact
        ? ('Waktu sholat ' + prayerLabel + ' telah masuk, pukul ' + timeStr + '.')
        : (preMin + ' menit lagi menuju waktu sholat ' + prayerLabel + ', pukul ' + timeStr + '.');
      try { speakText(speech); } catch (e) {}
    }

    if (!isTest && typeof triggerBrowserNotif === 'function') {
      try { triggerBrowserNotif('🕌 ' + title, sub); } catch (e) {}
    }
  }

  function checkPrayerTick() {
    const cfg = getCfg();
    if (!cfg.enabled) return;
    const now = new Date();
    const sched = getTodaySchedule(now);
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const fired = getFiredSet(sched.dateKey);

    for (const p of PRAYERS) {
      const t = sched.times[p.key];
      if (t == null) continue;
      const diff = t - nowMin; // menit tersisa

      // Tepat masuk waktu (jendela 0..1 menit)
      if (diff === 0 || diff === -1) {
        const fKey = p.key + '_exact';
        if (!fired.has(fKey)) {
          markFired(sched.dateKey, fKey);
          triggerPrayerAlert(p.label, fmtMin(t), true, 0, false);
          return;
        }
      }

      // Pengingat sebelum masuk waktu
      if (cfg.preMin > 0 && diff === cfg.preMin) {
        const fKey = p.key + '_pre_' + cfg.preMin;
        if (!fired.has(fKey)) {
          markFired(sched.dateKey, fKey);
          triggerPrayerAlert(p.label, fmtMin(t), false, cfg.preMin, false);
          return;
        }
      }
    }
  }

  // ── Aksi Cepat: Cari Mushola Terdekat ──
  function findNearestMushola() {
    hideBanner();
    try {
      if (typeof closeAllModals === 'function') closeAllModals();
      if (typeof switchTab === 'function') switchTab('navigasi');
    } catch (e) {}

    // 1. Cek titik komunitas kategori 'mushola' (termasuk yang mengandung kata mushola/masjid)
    try {
      if (typeof window.getCommunitySpots === 'function') {
        const spots = window.getCommunitySpots() || [];
        const mosques = spots.filter((s) => {
          const cat = String(s.category || '').toLowerCase();
          const nm = String(s.name || '').toLowerCase();
          return cat === 'mushola' || /mushol+a|musal+a|masjid|surau/.test(nm);
        });
        if (mosques.length) {
          const c = getActiveCoord();
          let best = mosques[0];
          let bestD = Infinity;
          mosques.forEach((m) => {
            const d = (typeof haversine === 'function')
              ? haversine(c.lat, c.lng, Number(m.lat), Number(m.lng))
              : Math.hypot((m.lat - c.lat) * 111000, (m.lng - c.lng) * 111000);
            if (d < bestD) { bestD = d; best = m; }
          });
          if (best && Number.isFinite(Number(best.lat)) && Number.isFinite(Number(best.lng))) {
            if (typeof focusMapOnCoord === 'function') focusMapOnCoord(Number(best.lat), Number(best.lng), 17);
            else if (typeof mapInstance !== 'undefined' && mapInstance && mapInstance.flyTo) {
              mapInstance.flyTo({ center: [Number(best.lng), Number(best.lat)], zoom: 17 });
            }
            const distTxt = bestD < 1000 ? Math.round(bestD) + ' m' : (bestD / 1000).toFixed(1) + ' km';
            if (typeof showToast === 'function') showToast('🕌 Mushola terdekat: ' + best.name + ' (' + distTxt + ')');
            // Isi kolom pencarian supaya rider langsung bisa ketuk Arahkan
            const inp = document.getElementById('searchInput');
            if (inp) {
              inp.value = best.name;
              if (typeof doSearch === 'function') setTimeout(() => doSearch(), 220);
            }
            return;
          }
        }
      }
    } catch (e) {}

    // 2. Fallback: cari "mushola" di pencarian peta
    const inp = document.getElementById('searchInput');
    if (inp) {
      inp.value = 'mushola';
      if (typeof doSearch === 'function') setTimeout(() => doSearch(), 180);
    } else if (typeof showToast === 'function') {
      showToast('Ketik "mushola" di kolom pencarian peta');
    }
  }

  // ── Sinkronisasi UI Pengaturan & Jadwal ──
  function syncUI() {
    const cfg = getCfg();
    const togEn = document.getElementById('dashTogPrayer');
    if (togEn) togEn.checked = cfg.enabled;
    const togVoice = document.getElementById('dashTogPrayerVoice');
    if (togVoice) togVoice.checked = cfg.voice;
    const togMid = document.getElementById('dashTogPrayerMid');
    if (togMid) togMid.checked = cfg.midAlert;

    const body = document.getElementById('prayerSettingsBody');
    if (body) body.style.display = cfg.enabled ? 'block' : 'none';

    document.querySelectorAll('#prayerPreSeg button').forEach((b) => {
      b.classList.toggle('on', Number(b.dataset.v) === cfg.preMin);
    });

    renderSchedule();
  }

  function renderSchedule() {
    const grid = document.getElementById('prayerTimesGrid');
    const nextEl = document.getElementById('prayerNextTxt');
    const locEl = document.getElementById('prayerLocTxt');
    if (!grid && !nextEl) return;

    const now = new Date();
    const sched = getTodaySchedule(now);
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const next = getNextPrayer(sched.times, nowMin);

    if (nextEl) {
      nextEl.textContent = next.label + ' ' + fmtMin(next.timeMin) + ' · ' + fmtCountdown(next.diffMin);
    }
    if (locEl) {
      const tzLbl = sched.tzHours === 7 ? 'WIB' : (sched.tzHours === 8 ? 'WITA' : (sched.tzHours === 9 ? 'WIT' : 'UTC+' + sched.tzHours));
      locEl.textContent = sched.coord.label + ' · ' + tzLbl + ' (Kemenag RI)';
    }
    if (grid) {
      grid.innerHTML = PRAYERS.map((p) => {
        const isNext = (next.key === p.key && !next.tomorrow) || (next.tomorrow && p.key === 'subuh');
        return `<div class="prayer-cell${isNext ? ' is-next' : ''}">`
          + `<span class="prayer-cell-name">${p.label}</span>`
          + `<b class="prayer-cell-time">${fmtMin(sched.times[p.key])}</b>`
          + `</div>`;
      }).join('');
    }
  }

  // ── Export Global API ──
  window.setPrayerEnabled = function (on) { saveCfg({ enabled: !!on }); };
  window.setPrayerPreMin = function (m) {
    const v = [0, 5, 10, 15].includes(Number(m)) ? Number(m) : 10;
    saveCfg({ preMin: v });
    if (typeof showToast === 'function') {
      showToast(v === 0 ? 'Pengingat sebelum waktu: Mati' : ('Pengingat sholat: ' + v + ' mnt sebelumnya'));
    }
  };
  window.setPrayerVoice = function (on) { saveCfg({ voice: !!on }); };
  window.setPrayerMidAlert = function (on) { saveCfg({ midAlert: !!on }); };
  window.prayerHideBanner = hideBanner;
  window.prayerFindMushola = findNearestMushola;
  window.prayerRefreshSchedule = renderSchedule;
  window.prayerTestAlert = function () {
    const now = new Date();
    const sched = getTodaySchedule(now);
    const next = getNextPrayer(sched.times, now.getHours() * 60 + now.getMinutes());
    triggerPrayerAlert(next.label, fmtMin(next.timeMin), true, 0, true);
  };
  window.getTodayPrayerSchedule = function () {
    const now = new Date();
    const sched = getTodaySchedule(now);
    return {
      times: { ...sched.times },
      formatted: Object.fromEntries(PRAYERS.map((p) => [p.key, fmtMin(sched.times[p.key])])),
      next: getNextPrayer(sched.times, now.getHours() * 60 + now.getMinutes()),
      coord: sched.coord,
      tzHours: sched.tzHours
    };
  };

  function init() {
    syncUI();
    checkPrayerTick();
    if (_timer) {
      if (typeof bgClearInterval === 'function') bgClearInterval(_timer);
      else clearInterval(_timer);
    }
    _timer = (typeof bgSafeInterval === 'function')
      ? bgSafeInterval(checkPrayerTick, 20000)
      : setInterval(checkPrayerTick, 20000);
    if (_uiTimer) clearInterval(_uiTimer);
    _uiTimer = setInterval(renderSchedule, 30000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, 600));
  } else {
    setTimeout(init, 600);
  }
})();
