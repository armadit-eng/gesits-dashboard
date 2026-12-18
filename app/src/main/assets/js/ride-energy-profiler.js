// ═══════════════════════════════════════════════════════════════════════
// Gesits Nav — Profil Konsumsi Energi Nyata (Kecepatan × Tanjakan × Beban),
// Saran Kecepatan Hemat ("Pasti Sampai"), & Unduh Peta Koridor Rute Offline
// ═══════════════════════════════════════════════════════════════════════
(function(){
  'use strict';

  const PROFILE_KEY = 'ride_telemetry_profile_v1';
  const BUCKET_CAP_KM = 120; // kapasitas bobot per sel agar perilaku terbaru tetap adaptif

  const SPEED_BANDS = [
    { id: 'slow',  label: '<25 km/j',   min: 0,  max: 25,  mid: 20 },
    { id: 'eco',   label: '25–35 km/j', min: 25, max: 35,  mid: 30 },
    { id: 'mid',   label: '35–45 km/j', min: 35, max: 45,  mid: 40 },
    { id: 'fast',  label: '45–55 km/j', min: 45, max: 55,  mid: 50 },
    { id: 'sport', label: '>55 km/j',   min: 55, max: 200, mid: 62 }
  ];

  const GRADE_BANDS = [
    { id: 'down',  label: 'Turunan',  min: -100, max: -2.5 },
    { id: 'flat',  label: 'Datar',    min: -2.5, max: 2.5 },
    { id: 'climb', label: 'Tanjakan', min: 2.5,  max: 5.5 },
    { id: 'steep', label: 'Curam',    min: 5.5,  max: 100 }
  ];

  function _clamp(v, lo, hi){ return Math.max(lo, Math.min(hi, v)); }
  function _speedBand(v){
    const s = Number(v) || 0;
    for(const b of SPEED_BANDS){ if(s < b.max) return b.id; }
    return 'sport';
  }
  function _gradeBand(gPct){
    const g = Number(gPct) || 0;
    if(g < -2.5) return 'down';
    if(g <= 2.5) return 'flat';
    if(g <= 5.5) return 'climb';
    return 'steep';
  }
  function _bucketKey(loadMode, gradeBand, speedBand){
    return `${loadMode}|${gradeBand}|${speedBand}`;
  }

  function _loadProfile(){
    try{
      const raw = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
      if(raw && typeof raw === 'object' && raw.buckets && typeof raw.buckets === 'object'){
        return {
          version: 1,
          totalKm: Number(raw.totalKm) || 0,
          emptyKm: Number(raw.emptyKm) || 0,
          cargoKm: Number(raw.cargoKm) || 0,
          updatedAt: Number(raw.updatedAt) || 0,
          buckets: raw.buckets
        };
      }
    }catch(e){}
    return { version: 1, totalKm: 0, emptyKm: 0, cargoKm: 0, updatedAt: 0, buckets: {} };
  }

  let _profile = _loadProfile();
  let _lastSaveMs = 0;

  function _saveProfile(force){
    const now = Date.now();
    if(!force && (now - _lastSaveMs) < 7000) return;
    _lastSaveMs = now;
    try{ localStorage.setItem(PROFILE_KEY, JSON.stringify(_profile)); }catch(e){}
  }

  if(typeof window !== 'undefined'){
    window.addEventListener('pagehide', ()=>{ try{ _flushChunk(); _saveProfile(true); }catch(e){} });
  }

  // ── Altitude & DEM slope helper ─────────────────────────────────────
  let _altEma = null;
  let _altEmaTs = 0;

  function _getDemHeightAtCum(data, targetM){
    if(!data || !Array.isArray(data.distAccKm) || !Array.isArray(data.smooth) || data.distAccKm.length < 2) return null;
    const targetKm = Math.max(0, targetM / 1000);
    const d = data.distAccKm, h = data.smooth;
    if(targetKm <= d[0]) return h[0];
    if(targetKm >= d[d.length - 1]) return h[h.length - 1];
    let lo = 0, hi = d.length - 1;
    while(lo < hi - 1){
      const mid = (lo + hi) >> 1;
      if(d[mid] <= targetKm) lo = mid; else hi = mid;
    }
    const span = d[hi] - d[lo];
    const t = span > 0 ? (targetKm - d[lo]) / span : 0;
    return h[lo] + (h[hi] - h[lo]) * t;
  }

  function _liveDemGradePct(){
    try{
      if(typeof navActive === 'undefined' || !navActive) return null;
      if(typeof _hillCur === 'undefined' || !_hillCur || !_hillCur.data || typeof navProgressCum !== 'function') return null;
      if(typeof _navOff !== 'undefined' && _navOff > 90) return null;
      const prog = navProgressCum();
      if(!Number.isFinite(prog)) return null;
      const h0 = _getDemHeightAtCum(_hillCur.data, Math.max(0, prog - 50));
      const h1 = _getDemHeightAtCum(_hillCur.data, prog + 70);
      if(h0 == null || h1 == null) return null;
      const g = ((h1 - h0) / 120) * 100;
      return _clamp(g, -18, 18);
    }catch(e){ return null; }
  }

  // ── Chunk accumulator (~140 m per flush) ────────────────────────────
  let _chunk = null;

  function _resetChunk(loadMode){
    _chunk = {
      km: 0,
      netWh: 0,
      spdKmSum: 0,
      demGradeKmSum: 0,
      demKm: 0,
      altStart: (_altEma != null && (Date.now() - _altEmaTs) < 15000) ? _altEma : null,
      altEnd: null,
      loadMode: loadMode || 'empty',
      lastTs: Date.now()
    };
  }

  function _computeTheoWh(km, gradePct, spdKmh, withCargo){
    if(typeof physSegmentWh !== 'function') return Math.max(0.1, km * 28);
    const prevCda = PHYS.cda;
    try{
      if(withCargo) PHYS.cda = prevCda * 1.12;
      const s = km * 1000;
      const dh = s * (gradePct / 100);
      const v = Math.max(2.5, spdKmh / 3.6);
      return physSegmentWh(s, dh, v);
    }finally{
      PHYS.cda = prevCda;
    }
  }

  function _flushChunk(){
    if(!_chunk) return;
    const c = _chunk;
    _chunk = null;
    if(c.km < 0.12 || c.km > 1.8) return;
    const avgSpd = c.spdKmSum / c.km;
    if(!Number.isFinite(avgSpd) || avgSpd < 6 || avgSpd > 105) return;
    const whKm = c.netWh / c.km;
    if(!Number.isFinite(whKm) || whKm < -55 || whKm > 175) return;

    let gradePct = 0;
    if(c.demKm >= c.km * 0.5){
      gradePct = _clamp(c.demGradeKmSum / c.demKm, -18, 18);
    } else if(c.altStart != null && c.altEnd != null){
      const dAlt = c.altEnd - c.altStart;
      // Deadband 3.2 m agar noise altitude GPS di jalan datar tidak terbaca tanjakan
      gradePct = Math.abs(dAlt) < 3.2 ? 0 : _clamp((dAlt / (c.km * 1000)) * 100, -18, 18);
    }

    const withCargo = c.loadMode === 'cargo';
    const theoWh = _computeTheoWh(c.km, gradePct, avgSpd, withCargo);
    const sb = _speedBand(avgSpd);
    const gb = _gradeBand(gradePct);
    const key = _bucketKey(c.loadMode, gb, sb);
    const massNow = (typeof physTotalMassKg === 'function') ? physTotalMassKg() : 165;

    let b = _profile.buckets[key];
    if(!b || typeof b !== 'object'){
      b = { km: 0, wh: 0, physWh: 0, spdSum: 0, massSum: 0, n: 0, updatedAt: 0 };
      _profile.buckets[key] = b;
    }
    if(b.km > BUCKET_CAP_KM){
      const keep = Math.max(0.25, (BUCKET_CAP_KM - c.km) / b.km);
      b.km *= keep;
      b.wh *= keep;
      b.physWh *= keep;
      b.spdSum *= keep;
      b.massSum *= keep;
      b.n = Math.max(1, Math.round(b.n * keep));
    }

    b.km += c.km;
    b.wh += c.netWh;
    b.physWh += theoWh;
    b.spdSum += avgSpd * c.km;
    b.massSum += massNow * c.km;
    b.n += 1;
    b.updatedAt = Date.now();

    _profile.totalKm = Number((_profile.totalKm + c.km).toFixed(3));
    if(withCargo) _profile.cargoKm = Number((_profile.cargoKm + c.km).toFixed(3));
    else _profile.emptyKm = Number((_profile.emptyKm + c.km).toFixed(3));
    _profile.updatedAt = Date.now();
    _saveProfile(false);
  }

  function recordSampleTick(dKm, dDischargeWh, dRegenWh, spdKmh, hasValidBatt){
    const now = Date.now();
    // Perbarui EMA elevasi GPS bila akurat
    if(typeof userAltitude !== 'undefined' && userAltitude != null && Number.isFinite(userAltitude)){
      const accOk = (typeof userAcc === 'undefined' || !userAcc || userAcc <= 28);
      if(accOk){
        _altEma = (_altEma == null || (now - _altEmaTs) > 30000) ? userAltitude : (_altEma * 0.72 + userAltitude * 0.28);
        _altEmaTs = now;
      }
    }

    if(!hasValidBatt || !(dKm > 0) || !(spdKmh >= 6)) return;
    const dNetWh = (Number(dDischargeWh) || 0) - (Number(dRegenWh) || 0);
    // Abaikan tick tanpa aliran energi maupun kecepatan ekstrem
    if(!Number.isFinite(dNetWh) || spdKmh > 110) return;

    const loadMode = (typeof isMotoCargoMode === 'function' && isMotoCargoMode()) ? 'cargo' : 'empty';
    if(!_chunk || _chunk.loadMode !== loadMode || (now - _chunk.lastTs) > 12000){
      if(_chunk) _flushChunk();
      _resetChunk(loadMode);
    }

    _chunk.km += dKm;
    _chunk.netWh += dNetWh;
    _chunk.spdKmSum += spdKmh * dKm;
    _chunk.lastTs = now;
    if(_altEma != null && (now - _altEmaTs) < 15000){
      if(_chunk.altStart == null) _chunk.altStart = _altEma;
      _chunk.altEnd = _altEma;
    }
    const demG = _liveDemGradePct();
    if(demG != null){
      _chunk.demGradeKmSum += demG * dKm;
      _chunk.demKm += dKm;
    }

    if(_chunk.km >= 0.16){
      _flushChunk();
      _resetChunk(loadMode);
    }
  }

  // ── Multiplier Lookup (kecepatan × tanjakan × beban) ─────────────────
  function _aggBuckets(filterFn){
    let km = 0, wh = 0, physWh = 0;
    for(const [k, b] of Object.entries(_profile.buckets)){
      if(!b || !(b.km > 0)) continue;
      const [loadMode, gradeBand, speedBand] = k.split('|');
      if(filterFn(loadMode, gradeBand, speedBand)){
        km += b.km;
        wh += b.wh;
        physWh += b.physWh;
      }
    }
    return { km, wh, physWh };
  }

  function _bucketRatio(agg){
    if(!agg || agg.km < 0.25 || Math.abs(agg.physWh) < 2) return null;
    // Hanya hitung rasio positif wajar; turunan curam yang physWh near-zero pakai selisih aman
    if(agg.physWh <= 0){
      return null;
    }
    return _clamp(agg.wh / agg.physWh, 0.55, 2.2);
  }

  function getSegmentMultiplier(vKmh, gradePct, withCargo, fallbackCal){
    const fb = Number.isFinite(fallbackCal) && fallbackCal > 0 ? fallbackCal : 1;
    const loadMode = withCargo ? 'cargo' : 'empty';
    const gb = _gradeBand(gradePct);
    const sb = _speedBand(vKmh);

    const exact = _profile.buckets[_bucketKey(loadMode, gb, sb)];
    const exactRatio = _bucketRatio(exact);
    if(exactRatio != null && exact.km >= 0.4){
      const wExact = _clamp(0.35 + (exact.km / 6.0) * 0.65, 0.35, 1.0);
      // Blend ringan dengan aggregate grade/load jika exact masih muda (< 6 km)
      const gradeAgg = _aggBuckets((l, g) => l === loadMode && g === gb);
      const gradeRatio = _bucketRatio(gradeAgg);
      const prior = gradeRatio != null ? gradeRatio : fb;
      return { cal: exactRatio * wExact + prior * (1 - wExact), kmUsed: exact.km, exact: true };
    }

    const gradeAgg = _aggBuckets((l, g) => l === loadMode && g === gb);
    const gradeRatio = _bucketRatio(gradeAgg);
    if(gradeRatio != null && gradeAgg.km >= 0.8){
      const wGrade = _clamp(0.30 + (gradeAgg.km / 10.0) * 0.65, 0.30, 0.95);
      return { cal: gradeRatio * wGrade + fb * (1 - wGrade), kmUsed: gradeAgg.km, exact: false };
    }

    const loadAgg = _aggBuckets((l) => l === loadMode);
    const loadRatio = _bucketRatio(loadAgg);
    if(loadRatio != null && loadAgg.km >= 1.5){
      const wLoad = _clamp(0.25 + (loadAgg.km / 18.0) * 0.65, 0.25, 0.90);
      return { cal: loadRatio * wLoad + fb * (1 - wLoad), kmUsed: loadAgg.km, exact: false };
    }

    return { cal: fb, kmUsed: 0, exact: false };
  }

  function getLearnedStats(){
    const speedStats = SPEED_BANDS.map(sb => {
      const a = _aggBuckets((_l, _g, s) => s === sb.id);
      return { ...sb, km: a.km, whKm: a.km >= 0.2 ? (a.wh / a.km) : null };
    });
    const gradeStats = GRADE_BANDS.map(gb => {
      const a = _aggBuckets((_l, g) => g === gb.id);
      return { ...gb, km: a.km, whKm: a.km >= 0.2 ? (a.wh / a.km) : null };
    });
    const emptyFlat = _aggBuckets((l, g) => l === 'empty' && g === 'flat');
    const cargoFlat = _aggBuckets((l, g) => l === 'cargo' && g === 'flat');
    const emptyAll = _aggBuckets(l => l === 'empty');
    const cargoAll = _aggBuckets(l => l === 'cargo');
    return {
      totalKm: _profile.totalKm,
      emptyKm: _profile.emptyKm,
      cargoKm: _profile.cargoKm,
      updatedAt: _profile.updatedAt,
      speedStats,
      gradeStats,
      emptyWhKm: emptyAll.km >= 0.3 ? (emptyAll.wh / emptyAll.km) : null,
      cargoWhKm: cargoAll.km >= 0.3 ? (cargoAll.wh / cargoAll.km) : null,
      emptyFlatWhKm: emptyFlat.km >= 0.3 ? (emptyFlat.wh / emptyFlat.km) : null,
      cargoFlatWhKm: cargoFlat.km >= 0.3 ? (cargoFlat.wh / cargoFlat.km) : null
    };
  }

  function resetProfile(){
    _chunk = null;
    _profile = { version: 1, totalKm: 0, emptyKm: 0, cargoKm: 0, updatedAt: 0, buckets: {} };
    _saveProfile(true);
    try{ if(typeof renderPredCard === 'function') renderPredCard(); }catch(e){}
    try{ if(typeof refreshEnergyInfo === 'function') refreshEnergyInfo(); }catch(e){}
    try{ if(typeof showToast === 'function') showToast('🗑️ Profil konsumsi nyata direset'); }catch(e){}
  }

  function renderProfileBreakdownHtml(){
    const st = getLearnedStats();
    const curMode = (typeof isMotoCargoMode === 'function' && isMotoCargoMode()) ? 'Muatan' : 'Kosong';
    if(st.totalKm < 0.3){
      return `<div class="rep-learn-box">
        <div class="rep-learn-hdr"><b>🧠 Acuan Konsumsi Nyata Saya</b><span>0.0 km</span></div>
        <div style="font-size:10.5px;color:var(--muted);line-height:1.45">Jalan beberapa ratus meter dengan motor/BMS terhubung agar app otomatis mempelajari konsumsi <b>Wh/km</b> Anda per kecepatan, tanjakan, dan mode beban (${escHtml(curMode)}).</div>
      </div>`;
    }
    const chip = (title, whKm, km, active) => {
      const val = whKm != null ? `${whKm.toFixed(1)} <small>Wh/km</small>` : '—';
      const sub = km >= 0.2 ? `${km.toFixed(1)} km` : 'belum ada';
      return `<div class="rep-learn-cell${active ? ' active' : ''}">
        <div class="rep-lc-lbl">${escHtml(title)}</div>
        <div class="rep-lc-val">${val}</div>
        <div class="rep-lc-sub">${escHtml(sub)}</div>
      </div>`;
    };
    const speedCells = st.speedStats.filter(x => x.km >= 0.2 || x.id === 'eco' || x.id === 'mid' || x.id === 'fast')
      .slice(0, 4)
      .map(x => chip(x.label, x.whKm, x.km, false)).join('');
    const gradeCells = st.gradeStats.filter(x => x.km >= 0.2 || x.id === 'flat' || x.id === 'climb' || x.id === 'down')
      .slice(0, 4)
      .map(x => chip(x.label, x.whKm, x.km, false)).join('');
    const loadCells = [
      chip('Kosong', st.emptyWhKm, st.emptyKm, curMode === 'Kosong'),
      chip('Muatan', st.cargoWhKm, st.cargoKm, curMode === 'Muatan')
    ].join('');

    return `<div class="rep-learn-box">
      <div class="rep-learn-hdr">
        <b>🧠 Acuan Konsumsi Nyata Saya (${st.totalKm.toFixed(1)} km)</b>
        <button type="button" class="eh-more" style="margin:0;padding:3px 8px;min-height:28px;font-size:10px" onclick="RideEnergyProfiler.resetProfile()">Reset Profil</button>
      </div>
      <div class="rep-learn-sub">Dipakai otomatis sebagai acuan di Preview Rute, Navigasi &amp; Trip Planner:</div>
      <div class="rep-learn-sec">Beban (aktif: <b>${escHtml(curMode)}</b>)</div>
      <div class="rep-learn-grid cols-2">${loadCells}</div>
      <div class="rep-learn-sec">Kecepatan</div>
      <div class="rep-learn-grid cols-4">${speedCells}</div>
      <div class="rep-learn-sec">Kemiringan Jalan</div>
      <div class="rep-learn-grid cols-4">${gradeCells}</div>
    </div>`;
  }

  function escHtml(s){
    return String(s == null ? '' : s)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  // ═══════════════════════════════════════════════════════════════════════
  // 2. SOLVER KECEPATAN HEMAT ("PASTI SAMPAI" / RANGE-SAVER PACE)
  // ═══════════════════════════════════════════════════════════════════════
  function solveRangeSaverPace(opts){
    if(!opts || !opts.route) return null;
    const capWh = Number(opts.capWh) || (typeof getFullCapacityWh === 'function' ? getFullCapacityWh() : 1440);
    const availWh = Number(opts.availWh);
    const distKm = Number(opts.distKm) || ((Number(opts.route.distance) || 0) / 1000);
    if(!(capWh > 0) || !Number.isFinite(availWh) || !(distKm > 0.3)) return null;

    const reserveWh = Math.max(0, Number(opts.reserveWh) || (0.12 * capWh));
    const minReachWh = Math.max(30, 0.03 * capWh);
    const baseVkmh = _clamp(Number(opts.baseVkmh) || 38, 18, 70);
    const elev = opts.elev || (typeof _routeElevFor === 'function' ? _routeElevFor(opts.route) : null);

    if(typeof estimateRouteEnergy !== 'function') return null;

    const baseEst = estimateRouteEnergy(opts.route, elev, { vKmhOverride: baseVkmh });
    const baseRemainWh = availWh - baseEst.wh;
    const baseArrSoc = Math.max(0, (baseRemainWh / capWh) * 100);

    // Jika di kecepatan normal pun sudah aman di atas cadangan & >= 20%, tidak perlu pembatasan kecepatan
    if(baseRemainWh >= reserveWh && baseArrSoc >= 20){
      return { needed: false, baseArrSoc: Math.round(baseArrSoc), baseVkmh: Math.round(baseVkmh) };
    }

    const candidates = [52, 48, 45, 42, 38, 35, 32, 30, 28, 25, 22, 20, 18]
      .filter(v => v <= Math.max(20, baseVkmh - 2));
    if(!candidates.length) candidates.push(25, 22, 18);

    let bestSafe = null;
    let bestReach = null;
    let minWh = Infinity, optV = candidates[candidates.length - 1], optEst = null;

    for(const v of candidates){
      const est = estimateRouteEnergy(opts.route, elev, { vKmhOverride: v });
      if(!est || !Number.isFinite(est.wh)) continue;
      const rem = availWh - est.wh;
      const socArr = Math.max(0, (rem / capWh) * 100);
      if(est.wh < minWh){ minWh = est.wh; optV = v; optEst = est; }
      if(!bestSafe && rem >= reserveWh){
        bestSafe = { v, wh: est.wh, rem, socArr: Math.round(socArr) };
      }
      if(!bestReach && rem >= minReachWh){
        bestReach = { v, wh: est.wh, rem, socArr: Math.round(socArr) };
      }
    }

    const pick = bestSafe || bestReach;
    if(pick){
      const extraMin = Math.max(0, Math.round((distKm / pick.v - distKm / baseVkmh) * 60));
      const gainPct = Math.max(0, pick.socArr - Math.round(baseArrSoc));
      const extraTxt = extraMin >= 2 ? ` (+${extraMin} mnt)` : '';
      return {
        needed: true,
        reachable: true,
        safeReachable: !!bestSafe,
        recV: pick.v,
        recArrSoc: pick.socArr,
        recWh: Math.round(pick.wh),
        extraMin,
        gainPct,
        baseVkmh: Math.round(baseVkmh),
        baseArrSoc: Math.round(baseArrSoc),
        label: `Jaga maks ${pick.v} km/j → tiba ~${pick.socArr}% SOC${extraTxt}`,
        midText: `MAKS ${pick.v}KM/J->${pick.socArr}%`,
        ttsText: `Baterai tipis. Pertahankan kecepatan maksimal ${pick.v} kilometer per jam agar tiba dengan sisa sekitar ${pick.socArr} persen.`
      };
    }

    const shortWh = Math.max(10, Math.ceil(minWh - availWh + minReachWh));
    return {
      needed: true,
      reachable: false,
      safeReachable: false,
      recV: optV,
      recArrSoc: 0,
      recWh: Math.round(minWh),
      shortWh,
      baseVkmh: Math.round(baseVkmh),
      baseArrSoc: Math.round(baseArrSoc),
      label: `Tetap kurang ~${shortWh} Wh walau hemat di ${optV} km/j — perlu cas di jalan`,
      midText: `CAS +${shortWh}WH/${optV}KMJ`,
      ttsText: `Energi baterai kurang sekitar ${shortWh} watt hour walau sudah dihemat di ${optV} kilometer per jam. Harap isi daya di jalan.`
    };
  }

  // ═══════════════════════════════════════════════════════════════════════
  // 3. UNDUH PETA OFFLINE KORIDOR RUTE (+ ELEVASI DEM + SINKRON MID)
  // ═══════════════════════════════════════════════════════════════════════
  let _corridorBusy = false;
  let _corridorAbort = false;

  function _sampleCorridorPoints(coordLists, stepM){
    const pts = [];
    for(const coords of coordLists){
      if(!Array.isArray(coords) || coords.length < 2) continue;
      pts.push(coords[0]);
      let acc = 0;
      for(let i = 1; i < coords.length; i++){
        const a = coords[i - 1], b = coords[i];
        if(!a || !b || !Number.isFinite(a[0]) || !Number.isFinite(b[0])) continue;
        const segM = (typeof haversine === 'function')
          ? haversine(a[1], a[0], b[1], b[0])
          : Math.hypot((b[0] - a[0]) * 111000, (b[1] - a[1]) * 111000);
        if(segM > stepM * 1.5){
          const steps = Math.ceil(segM / stepM);
          for(let k = 1; k < steps; k++){
            const t = k / steps;
            pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
          }
          acc = 0;
        } else {
          acc += segM;
          if(acc >= stepM){
            pts.push(b);
            acc = 0;
          }
        }
      }
      pts.push(coords[coords.length - 1]);
    }
    return pts;
  }

  function computeCorridorTiles(coordLists, opts){
    const cfg = opts || {};
    const zooms = Array.isArray(cfg.zooms) ? cfg.zooms : [13, 14, 15, 16];
    const corridorKm = Number(cfg.corridorKm) || 0.7;
    const endRadiusKm = Number(cfg.endRadiusKm) || 1.1;
    const templates = (typeof getOfflineTileUrlTemplates === 'function') ? getOfflineTileUrlTemplates() : [];
    const pts = _sampleCorridorPoints(coordLists, 350);
    if(!pts.length || !templates.length){
      return { urls: [], demUrls: [], tileCount: 0, zoomSet: zooms };
    }

    const endpoints = [];
    for(const coords of coordLists){
      if(Array.isArray(coords) && coords.length >= 2){
        endpoints.push(coords[0], coords[coords.length - 1]);
      }
    }

    const buildForZooms = (zList, z16Km) => {
      const seenZxy = new Set();
      zList.forEach(z => {
        const radKm = (z >= 16) ? z16Km : corridorKm;
        for(const p of pts){
          const lng = p[0], lat = p[1];
          const dLat = radKm / 111;
          const dLng = radKm / (111 * Math.max(0.25, Math.cos(lat * Math.PI / 180)));
          const x1 = lon2tileX(lng - dLng, z), x2 = lon2tileX(lng + dLng, z);
          const y1 = lat2tileY(lat + dLat, z), y2 = lat2tileY(lat - dLat, z);
          for(let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++){
            for(let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++){
              seenZxy.add(`${z}/${x}/${y}`);
            }
          }
        }
        // Radius lebih lebar di titik awal, transit SPKLU, & tujuan
        for(const p of endpoints){
          const lng = p[0], lat = p[1];
          const dLat = endRadiusKm / 111;
          const dLng = endRadiusKm / (111 * Math.max(0.25, Math.cos(lat * Math.PI / 180)));
          const x1 = lon2tileX(lng - dLng, z), x2 = lon2tileX(lng + dLng, z);
          const y1 = lat2tileY(lat + dLat, z), y2 = lat2tileY(lat - dLat, z);
          for(let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++){
            for(let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++){
              seenZxy.add(`${z}/${x}/${y}`);
            }
          }
        }
      });
      return seenZxy;
    };

    let activeZooms = zooms.slice();
    let tileKeys = buildForZooms(activeZooms, corridorKm);
    // Jaga agar rute jarak sangat jauh tidak mengunduh ribuan tile zoom-16 berlebihan
    if(tileKeys.size * templates.length > 2200 && activeZooms.includes(16)){
      tileKeys = buildForZooms(activeZooms, 0.30);
    }
    if(tileKeys.size * templates.length > 3200 && activeZooms.includes(16)){
      activeZooms = activeZooms.filter(z => z !== 16);
      tileKeys = buildForZooms(activeZooms, corridorKm);
    }

    const urls = [];
    for(const key of tileKeys){
      const [z, x, y] = key.split('/');
      for(const t of templates){
        urls.push(t.replace('{z}', z).replace('{x}', x).replace('{y}', y));
      }
    }

    // DEM elevation tiles (zoom 12) sepanjang koridor
    const demSet = new Set();
    if(typeof _demXY === 'function' && typeof _demUrl === 'function'){
      for(const p of pts){
        const [fx, fy] = _demXY(p[0], p[1]);
        const x = Math.floor(fx), y = Math.floor(fy);
        demSet.add(_demUrl(x, y));
      }
    }

    return {
      urls,
      demUrls: Array.from(demSet),
      tileCount: urls.length,
      demCount: demSet.size,
      zooms: activeZooms,
      approxMB: Math.max(0.5, (urls.length * 0.024) + (demSet.size * 0.12))
    };
  }

  function abortRouteCorridorDownload(){
    if(_corridorBusy) _corridorAbort = true;
  }

  async function downloadRouteCorridorOffline(opts){
    if(_corridorBusy){
      if(typeof showToast === 'function') showToast('⏳ Pengunduhan koridor masih berjalan...');
      return;
    }
    if(typeof MAP_PROVIDER !== 'undefined' && MAP_PROVIDER !== 'osm'){
      if(typeof showToast === 'function') showToast('⚠️ Gunakan sumber peta OSM untuk offline');
      return;
    }
    const coordLists = Array.isArray(opts && opts.coordLists) ? opts.coordLists : [];
    const plan = computeCorridorTiles(coordLists, opts);
    if(!plan.urls.length){
      if(typeof showToast === 'function') showToast('⚠️ Rute belum tersedia untuk diunduh');
      return;
    }

    _corridorBusy = true;
    _corridorAbort = false;

    const wrap = opts.progWrapId ? document.getElementById(opts.progWrapId) : null;
    const bar = opts.progBarId ? document.getElementById(opts.progBarId) : null;
    const txt = opts.progTextId ? document.getElementById(opts.progTextId) : null;
    const btn = opts.btnId ? document.getElementById(opts.btnId) : null;
    const prevBtnHtml = btn ? btn.innerHTML : '';

    if(btn){ btn.disabled = true; btn.textContent = 'Mengunduh koridor…'; }
    if(wrap) wrap.style.display = 'block';
    if(bar) bar.style.width = '0%';
    if(txt) txt.textContent = `Menyiapkan ${plan.urls.length} tile + ${plan.demUrls.length} data elevasi…`;

    const totalItems = plan.urls.length + plan.demUrls.length;
    let done = 0, failed = 0, idx = 0;

    const cacheName = (typeof OFFLINE_TILE_CACHE !== 'undefined') ? OFFLINE_TILE_CACHE : 'gesits-map-tiles-v1';
    const tileCache = await caches.open(cacheName);

    async function tileWorker(){
      while(idx < plan.urls.length && !_corridorAbort){
        const u = plan.urls[idx++];
        try{
          await _storeOfflineTile(u, tileCache);
        }catch(e){ failed++; }
        done++;
        if(done % 6 === 0 || done === totalItems){
          const pct = Math.round((done / totalItems) * 100);
          if(bar) bar.style.width = pct + '%';
          if(txt) txt.textContent = `${done} / ${totalItems} (${pct}%)`;
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(6, plan.urls.length) }, tileWorker));

    // Unduh DEM elevasi (supaya profil & estimasi tanjakan akurat tanpa sinyal)
    if(!_corridorAbort && plan.demUrls.length){
      try{
        const demCacheName = (typeof DEM_CACHE !== 'undefined') ? DEM_CACHE : 'gesits-dem-v1';
        const demCache = await caches.open(demCacheName);
        for(const dUrl of plan.demUrls){
          if(_corridorAbort) break;
          try{
            if(!(await demCache.match(dUrl))){
              const res = await fetch(dUrl);
              if(res && res.ok) await demCache.put(dUrl, res);
              else failed++;
            }
          }catch(e){ failed++; }
          done++;
          const pct = Math.round((done / totalItems) * 100);
          if(bar) bar.style.width = pct + '%';
          if(txt) txt.textContent = `${done} / ${totalItems} · DEM elevasi (${pct}%)`;
        }
      }catch(e){}
    }

    // Simpan cache nama lokasi tujuan/waypoint agar pencarian offline ikut ingat
    try{
      if(Array.isArray(opts.namedPoints) && typeof geonameCacheSet === 'function'){
        opts.namedPoints.forEach(pt => {
          if(pt && pt.lat != null && pt.lng != null && pt.label){
            geonameCacheSet(pt.lat, pt.lng, pt.label);
          }
        });
      }
    }catch(e){}

    // Simpan cache elevasi rute aktif bila belum ada
    try{
      if(!_corridorAbort && typeof fetchRouteElevation === 'function'){
        for(const cs of coordLists){
          if(Array.isArray(cs) && cs.length >= 2) await fetchRouteElevation(cs);
        }
      }
    }catch(e){}

    const wasAborted = _corridorAbort;
    _corridorBusy = false;
    _corridorAbort = false;

    if(btn){ btn.disabled = false; btn.innerHTML = prevBtnHtml; }
    if(wrap) wrap.style.display = 'none';

    // Sinkronkan tile baru ke NativeMapStreamer agar MID motor juga tampil di area blank-spot
    try{ if(typeof syncTilesToNative === 'function') syncTilesToNative(); }catch(e){}
    try{ if(typeof refreshOfflineMapStatus === 'function') refreshOfflineMapStatus(); }catch(e){}

    const savedCount = Math.max(0, done - failed);
    if(wasAborted){
      if(typeof showToast === 'function') showToast(`⏹️ Unduhan dibatalkan (${savedCount} tersimpan)`);
    } else if(savedCount === 0){
      if(typeof showToast === 'function') showToast('❌ Gagal mengunduh koridor rute (cek koneksi)');
    } else if(failed > 0){
      if(typeof showToast === 'function') showToast(`⚠️ Koridor offline: ${savedCount} tersimpan, ${failed} gagal`);
    } else {
      if(typeof showToast === 'function') showToast(`✅ Koridor rute (${savedCount} tile + elevasi) siap offline!`);
    }
  }

  function downloadCurrentRouteOffline(){
    const route = (typeof allRoutes !== 'undefined' && typeof selectedRouteIdx !== 'undefined')
      ? allRoutes[selectedRouteIdx] : null;
    const coords = (route && route.geometry && route.geometry.coordinates) || (typeof routeCoords !== 'undefined' ? routeCoords : null);
    if(!Array.isArray(coords) || coords.length < 2){
      if(typeof showToast === 'function') showToast('⚠️ Rute tujuan belum termuat');
      return;
    }
    const namedPoints = [];
    if(typeof destLat !== 'undefined' && destLat != null && typeof destLng !== 'undefined' && destLng != null){
      namedPoints.push({ lat: destLat, lng: destLng, label: (typeof destLabel === 'string' && destLabel) || 'Tujuan' });
    }
    downloadRouteCorridorOffline({
      coordLists: [coords],
      corridorKm: 0.75,
      endRadiusKm: 1.1,
      namedPoints,
      btnId: 'destOfflineBtn',
      progWrapId: 'destOfflineProgWrap',
      progBarId: 'destOfflineProgBar',
      progTextId: 'destOfflineProgText'
    });
  }

  function downloadTripPlanOffline(){
    if(typeof tpLastPlan === 'undefined' || !tpLastPlan || !Array.isArray(tpLastPlan.legs)){
      if(typeof showToast === 'function') showToast('⚠️ Hitung Trip Planner dulu');
      return;
    }
    const coordLists = tpLastPlan.legs.map(l => l.coords).filter(c => Array.isArray(c) && c.length >= 2);
    if(!coordLists.length){
      if(typeof showToast === 'function') showToast('⚠️ Koordinat rute leg belum tersedia');
      return;
    }
    const namedPoints = (Array.isArray(tpLastPlan.points) ? tpLastPlan.points : [])
      .filter(p => p && p.lat != null && p.lng != null && p.label)
      .map(p => ({ lat: p.lat, lng: p.lng, label: p.label }));

    downloadRouteCorridorOffline({
      coordLists,
      corridorKm: 0.70,
      endRadiusKm: 1.0,
      namedPoints,
      btnId: 'tpOfflineBtn',
      progWrapId: 'tpOfflineProgWrap',
      progBarId: 'tpOfflineProgBar',
      progTextId: 'tpOfflineProgText'
    });
  }

  window.RideEnergyProfiler = {
    recordSampleTick,
    flush: () => { _flushChunk(); _saveProfile(true); },
    getSegmentMultiplier,
    getLearnedStats,
    resetProfile,
    renderProfileBreakdownHtml,
    solveRangeSaverPace,
    computeCorridorTiles,
    downloadRouteCorridorOffline,
    downloadCurrentRouteOffline,
    downloadTripPlanOffline,
    abortRouteCorridorDownload
  };
  window.downloadCurrentRouteOffline = downloadCurrentRouteOffline;
  window.downloadTripPlanOffline = downloadTripPlanOffline;
  window.abortRouteCorridorDownload = abortRouteCorridorDownload;
})();
