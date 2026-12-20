// ══════════════════════════════════════════════════════════════════════════
// 1. UJI AKSELERASI & DYNO TELEMETRY (0-100 km/j, 100m, 201m & 402m)
// ══════════════════════════════════════════════════════════════════════════
const ACCEL_RUNS_KEY = 'gesits_accel_runs';
const ACCEL_SRC_MODE_KEY = 'gesits_dyno_src_mode';
let _accelSourceMode = (()=>{ try{ return localStorage.getItem(ACCEL_SRC_MODE_KEY) === 'gps' ? 'gps' : 'auto'; }catch(e){ return 'auto'; } })();
let _accelState = 'idle'; // 'idle' | 'armed' | 'running' | 'done'
let _accelStartPerf = 0;
let _accelLastSamplePerf = 0;
let _accelLastSpdMs = 0;
let _accelPrevSpdKmh = 0;
let _accelDistM = 0;
let _accelPeakSpd = 0;
let _accelPeakPower = 0;
let _accelPeakCurrent = 0;
let _accelSamples = []; // {t, v, w}
let _accelSplits = { s30: null, s50: null, s60: null, s80: null, s100: null, d100: null, d100Spd: null, d201: null, d201Spd: null, d402: null, d402Spd: null };
let _accelRafId = null;
let _accelSelectedRunId = null;
let _accelZeroHoldSince = 0;

function _accelSyncSourceModeUi(){
  const aBtn = document.getElementById('accelSrcAutoBtn');
  const gBtn = document.getElementById('accelSrcGpsBtn');
  if(aBtn) aBtn.classList.toggle('active', _accelSourceMode !== 'gps');
  if(gBtn) gBtn.classList.toggle('active', _accelSourceMode === 'gps');
}
function accelSetSourceMode(mode){
  if(_accelState === 'armed' || _accelState === 'running'){
    showToast('⚠️ Hentikan atau Reset timer dulu sebelum mengganti sumber');
    return;
  }
  _accelSourceMode = mode === 'gps' ? 'gps' : 'auto';
  try{ localStorage.setItem(ACCEL_SRC_MODE_KEY, _accelSourceMode); }catch(e){}
  _accelSyncSourceModeUi();
  _accelSyncHeaderTelemetry();
}
function _accelLoadRuns(){
  try{
    const arr = JSON.parse(localStorage.getItem(ACCEL_RUNS_KEY) || '[]');
    return Array.isArray(arr) ? arr : [];
  }catch(e){ return []; }
}
function _accelSaveRuns(arr){
  try{ localStorage.setItem(ACCEL_RUNS_KEY, JSON.stringify((arr || []).slice(0, 30))); }catch(e){}
}
function _accelGetLiveTelemetry(){
  const now = Date.now();
  const forceGps = (_accelSourceMode === 'gps');
  const rawMotorSpd = !!(typeof isConnected!=='undefined' && isConnected && window._spdAt && (now - window._spdAt) < 4000 && typeof motoData!=='undefined' && Number.isFinite(Number(motoData.spd)));
  const hasMotorSpd = !forceGps && rawMotorSpd;
  const gpsAcc = (typeof userAcc!=='undefined' && Number.isFinite(Number(userAcc))) ? Number(userAcc) : 0;
  const gpsPosAge = now - (typeof userPosTs!=='undefined' ? (userPosTs||0) : 0);
  const gpsFresh = (gpsPosAge < 6500 && gpsAcc > 0);
  const gpsLockedReady = (gpsPosAge < 5000 && gpsAcc > 0 && gpsAcc <= 35);
  const gpsSpdAge = now - (typeof userSpeedTs!=='undefined' ? (userSpeedTs||0) : 0);
  const rawGpsSpd = !!(typeof userSpeedKmh!=='undefined' && userSpeedKmh!=null && Number.isFinite(Number(userSpeedKmh)) && gpsSpdAge < 4500);
  const hasGpsSpd = rawGpsSpd || gpsLockedReady;
  const gpsSpdVal = rawGpsSpd ? Math.max(0, Number(userSpeedKmh)) : 0;
  const spd = hasMotorSpd ? Math.max(0, Number(motoData.spd)) : (hasGpsSpd ? gpsSpdVal : 0);
  const vbat = typeof getEffVbat==='function' ? Number(getEffVbat() || 0) : 0;
  const ibatRaw = typeof getEffIbat==='function' ? Number(getEffIbat()) : NaN;
  const ibat = Number.isFinite(ibatRaw) ? Math.abs(ibatRaw) : 0;
  const powerW = (vbat > 10 && Number.isFinite(ibatRaw)) ? Math.round(vbat * ibat) : null;
  const src = hasMotorSpd ? 'BLE MOTOR' : (hasGpsSpd ? (forceGps ? 'GPS PAKSA' : 'GPS LIVE') : 'MENUNGGU KONEKSI / GPS');
  return { spd, vbat, ibat, powerW, src, active: hasMotorSpd || hasGpsSpd, hasMotorSpd, gpsAcc, gpsFresh };
}
function _accelRefreshPintasanSub(){
  const el = document.getElementById('pintasanAccelSub');
  if(!el) return;
  const runs = _accelLoadRuns();
  const best100 = runs.map(r=>r.s100).filter(v=>typeof v==='number'&&v>0).sort((a,b)=>a-b)[0];
  const best60 = runs.map(r=>r.s60).filter(v=>typeof v==='number'&&v>0).sort((a,b)=>a-b)[0];
  const best402 = runs.map(r=>r.d402).filter(v=>typeof v==='number'&&v>0).sort((a,b)=>a-b)[0];
  if(best100){
    el.textContent = `PB 0–100: ${best100.toFixed(2)} dtk · ${runs.length} rekaman`;
  } else if(best402){
    el.textContent = `PB 402m: ${best402.toFixed(2)} dtk · ${runs.length} rekaman`;
  } else if(best60){
    el.textContent = `PB 0–60: ${best60.toFixed(2)} dtk · ${runs.length} rekaman`;
  } else {
    el.textContent = 'Timer 0–100 km/j, 201m & 402m';
  }
}
function openAccelModal(initialTab){
  _markFeatureDiscovered('accel');
  openNpSheet('accelDynoSheet');
  _accelLoadProfileToUi();
  _accelSyncSourceModeUi();
  if(!_accelSelectedRunId){
    const runs = _accelLoadRuns();
    if(runs.length) _accelSelectedRunId = runs[0].id;
  }
  _accelRenderSplitsUi();
  _accelRenderRunsList();
  _accelSyncHeaderTelemetry();
  _accelSyncShareBar();
  _accelStartUiLoop();
  accelSwitchTab(initialTab === 'board' ? 'board' : (_accelActiveTab || 'run'));
}
function closeAccelModal(){
  closeNpSheet('accelDynoSheet');
  if(_accelState !== 'running'){
    _accelStopUiLoop();
  }
  _accelUnsubscribeBoardMqtt();
}
function _accelStartUiLoop(){
  if(_accelRafId) return;
  const step = () => {
    const sheetOpen = document.getElementById('accelDynoSheet')?.classList.contains('show');
    if(!sheetOpen && _accelState !== 'running'){
      _accelRafId = null;
      return;
    }
    const tel = _accelGetLiveTelemetry();
    if(_accelState === 'running'){
      _accelProcessSample(tel.spd, tel.powerW, tel.ibat, performance.now());
    }
    if(sheetOpen) _accelSyncHeaderTelemetry(tel);
    _accelRafId = requestAnimationFrame(step);
  };
  _accelRafId = requestAnimationFrame(step);
}
function _accelStopUiLoop(){
  if(_accelRafId){ cancelAnimationFrame(_accelRafId); _accelRafId = null; }
}
function _accelSyncHeaderTelemetry(tel){
  const t = tel || _accelGetLiveTelemetry();
  const srcEl = document.getElementById('accelSrcLbl');
  const gpsEl = document.getElementById('accelGpsPill');
  const spdEl = document.getElementById('accelLiveSpd');
  const pwrEl = document.getElementById('accelLivePwr');
  const distEl = document.getElementById('accelLiveDist');
  const badgeEl = document.getElementById('accelStateBadge');
  const tmrEl = document.getElementById('accelTimerVal');
  const armBtn = document.getElementById('accelArmBtn');
  const finBtn = document.getElementById('accelFinishBtn');
  if(srcEl) srcEl.textContent = 'SUMBER: ' + t.src;
  if(gpsEl){
    if(t.gpsFresh && t.gpsAcc > 0){
      gpsEl.style.display = 'inline-flex';
      gpsEl.textContent = 'GPS ±' + Math.round(t.gpsAcc) + 'm';
      gpsEl.className = 'accel-gps-pill ' + (t.gpsAcc <= 12 ? 'good' : (t.gpsAcc <= 25 ? 'fair' : 'poor'));
    } else {
      gpsEl.style.display = 'none';
    }
  }
  if(spdEl) spdEl.textContent = Math.round(t.spd);
  if(pwrEl) pwrEl.textContent = t.powerW != null ? `${t.powerW} W (${t.ibat.toFixed(0)} A)` : '— W';
  if(distEl){
    distEl.textContent = (_accelState === 'running' || (_accelState === 'done' && _accelDistM > 0))
      ? '· ' + Math.round(_accelDistM) + ' m'
      : '';
  }

  const mapBadge = {
    idle: { txt:'SIAP', bg:'rgba(148,163,184,.16)', col:'var(--muted)' },
    armed: { txt:'MENUNGGU GAS (ARMED)', bg:'rgba(255,167,38,.18)', col:'var(--warning)' },
    running: { txt:'MEREKAM...', bg:'rgba(var(--green-rgb),.2)', col:'var(--green)' },
    done: { txt:'SELESAI', bg:'rgba(41,182,246,.2)', col:'#29b6f6' }
  }[_accelState];
  if(badgeEl && mapBadge){
    badgeEl.textContent = mapBadge.txt;
    badgeEl.style.background = mapBadge.bg;
    badgeEl.style.color = mapBadge.col;
  }
  if(tmrEl){
    const elapsed = _accelState === 'running'
      ? (performance.now() - _accelStartPerf) / 1000
      : (_accelState === 'done' && _accelSamples.length ? _accelSamples[_accelSamples.length-1].t : 0);
    tmrEl.textContent = elapsed.toFixed(2) + ' dtk';
  }
  if(armBtn){
    if(_accelState === 'armed'){
      armBtn.textContent = 'Batalkan Arm';
    } else if(_accelState === 'running'){
      armBtn.style.display = 'none';
    } else {
      armBtn.style.display = '';
      armBtn.innerHTML = '<span class="ui-ico-inline"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg></span>Siapkan Start (Arm)';
    }
  }
  if(finBtn) finBtn.style.display = (_accelState === 'running') ? '' : 'none';
}
function accelArmToggle(){
  if(_accelState === 'armed'){
    _accelState = 'idle';
    _accelSyncHeaderTelemetry();
    _accelSyncShareBar();
    showToast('Timer dibatalkan');
    return;
  }
  const tel = _accelGetLiveTelemetry();
  if(!tel.active){
    showToast('⚠️ Hubungkan motor BLE atau tunggu sinyal GPS aktif dulu');
    return;
  }
  if(tel.spd > 2.0){
    showToast('⚠️ Hentikan motor (< 2 km/j) sebelum Start Arm');
    return;
  }
  _accelResetData();
  _accelState = 'armed';
  _accelSelectedRunId = null;
  _accelRenderSplitsUi();
  _accelDrawChart(_accelSamples);
  _accelStartUiLoop();
  _accelSyncHeaderTelemetry(tel);
  _accelSyncShareBar();
  if(!tel.hasMotorSpd && tel.gpsAcc > 28){
    showToast('🏁 Timer siap! Catatan: akurasi GPS ±' + Math.round(tel.gpsAcc) + 'm (stabilkan di ruang terbuka)');
  } else {
    showToast('🏁 Timer siap! Tarik gas untuk memulai pengukuran');
  }
}
function _accelResetData(){
  _accelStartPerf = 0;
  _accelLastSamplePerf = 0;
  _accelLastSpdMs = 0;
  _accelPrevSpdKmh = 0;
  _accelDistM = 0;
  _accelPeakSpd = 0;
  _accelPeakPower = 0;
  _accelPeakCurrent = 0;
  _accelSamples = [];
  _accelSplits = { s30: null, s50: null, s60: null, s80: null, s100: null, d100: null, d100Spd: null, d201: null, d201Spd: null, d402: null, d402Spd: null };
  _accelZeroHoldSince = 0;
}
function accelResetCurrent(){
  _accelState = 'idle';
  _accelSelectedRunId = null;
  _accelResetData();
  _accelRenderSplitsUi();
  _accelDrawChart([]);
  _accelSyncHeaderTelemetry();
  _accelSyncShareBar();
}
function _accelOnTelemetryTick(spd, srcType){
  if(_accelState !== 'armed' && _accelState !== 'running') return;
  if(_accelSourceMode === 'gps' && srcType === 'motor') return;
  const tel = _accelGetLiveTelemetry();
  const useSpd = Number.isFinite(Number(spd)) ? Math.max(0, Number(spd)) : tel.spd;
  const nowPerf = performance.now();
  if(_accelState === 'armed'){
    if(useSpd >= 1.8){
      _accelState = 'running';
      _accelSyncShareBar();
      _accelStartPerf = nowPerf;
      _accelLastSamplePerf = nowPerf;
      _accelLastSpdMs = 0;
      _accelPrevSpdKmh = 0;
      _accelDistM = 0;
      _accelSamples = [{ t: 0, v: Number(useSpd.toFixed(1)), w: Math.round(tel.powerW || 0) }];
      _accelProcessSample(useSpd, tel.powerW, tel.ibat, nowPerf);
      _accelSyncHeaderTelemetry(tel);
    }
    return;
  }
  _accelProcessSample(useSpd, tel.powerW, tel.ibat, nowPerf);
}
function _accelCompactSamples(arr, maxPts){
  if(!Array.isArray(arr) || arr.length <= maxPts) return Array.isArray(arr) ? arr.slice() : [];
  const res = [arr[0]];
  const step = (arr.length - 1) / (maxPts - 1);
  for(let i = 1; i < maxPts - 1; i++){
    res.push(arr[Math.round(i * step)]);
  }
  res.push(arr[arr.length - 1]);
  return res;
}
function _accelProcessSample(spdKmh, powerW, ibat, nowPerf){
  if(_accelState !== 'running') return;
  const prevTickSec = Math.max(0, (_accelLastSamplePerf - _accelStartPerf) / 1000);
  const prevTickSpd = _accelPrevSpdKmh;
  const dt = Math.max(0, (nowPerf - _accelLastSamplePerf) / 1000);
  const tSec = Math.max(0, (nowPerf - _accelStartPerf) / 1000);
  const spdMs = spdKmh / 3.6;
  const prevDist = _accelDistM;
  const prevSample = _accelSamples.length ? _accelSamples[_accelSamples.length - 1] : { t: 0, v: 0, w: 0 };

  if(dt > 0 && dt < 2.5){
    _accelDistM += ((_accelLastSpdMs + spdMs) * 0.5) * dt;
  }
  _accelLastSamplePerf = nowPerf;
  _accelLastSpdMs = spdMs;
  _accelPrevSpdKmh = spdKmh;

  if(spdKmh > _accelPeakSpd) _accelPeakSpd = spdKmh;
  if(powerW != null && powerW > _accelPeakPower) _accelPeakPower = powerW;
  if(ibat > _accelPeakCurrent) _accelPeakCurrent = ibat;

  const interpTime = (targetKmh) => {
    if(spdKmh < targetKmh || prevTickSpd >= targetKmh) return tSec;
    const span = spdKmh - prevTickSpd;
    const frac = span > 0.01 ? (targetKmh - prevTickSpd) / span : 1;
    return prevTickSec + frac * (tSec - prevTickSec);
  };
  const interpDist = (targetM) => {
    const spanD = _accelDistM - prevDist;
    const fracD = spanD > 0.01 ? (targetM - prevDist) / spanD : 1;
    return prevTickSec + fracD * (tSec - prevTickSec);
  };
  if(_accelSplits.s30 === null && spdKmh >= 30) _accelSplits.s30 = interpTime(30);
  if(_accelSplits.s50 === null && spdKmh >= 50) _accelSplits.s50 = interpTime(50);
  if(_accelSplits.s60 === null && spdKmh >= 60) _accelSplits.s60 = interpTime(60);
  if(_accelSplits.s80 === null && spdKmh >= 80) _accelSplits.s80 = interpTime(80);
  if(_accelSplits.s100 === null && spdKmh >= 100) _accelSplits.s100 = interpTime(100);
  if(_accelSplits.d100 === null && _accelDistM >= 100){
    _accelSplits.d100 = interpDist(100);
    _accelSplits.d100Spd = Math.round(spdKmh);
  }
  if(_accelSplits.d201 === null && _accelDistM >= 201){
    _accelSplits.d201 = interpDist(201);
    _accelSplits.d201Spd = Math.round(spdKmh);
  }
  if(_accelSplits.d402 === null && _accelDistM >= 402){
    _accelSplits.d402 = interpDist(402);
    _accelSplits.d402Spd = Math.round(spdKmh);
  }

  // Rekam titik kurva maksimal tiap ~120ms agar ringan namun halus
  if(!_accelSamples.length || (tSec - prevSample.t) >= 0.12){
    _accelSamples.push({ t: Number(tSec.toFixed(2)), v: Number(spdKmh.toFixed(1)), w: Math.round(powerW || 0) });
    if(document.getElementById('accelDynoSheet')?.classList.contains('show')){
      _accelRenderSplitsUi();
      _accelDrawChart(_accelSamples);
    }
  }

  // Auto-stop bila motor berhenti lagi setelah melewati 20 km/j atau durasi >= 75 dtk
  if(_accelPeakSpd >= 20 && spdKmh < 2.5){
    if(!_accelZeroHoldSince) _accelZeroHoldSince = nowPerf;
    else if((nowPerf - _accelZeroHoldSince) > 1200) accelStopAndSave(true);
  } else {
    _accelZeroHoldSince = 0;
  }
  if(tSec >= 75){
    accelStopAndSave(true);
  }
}
function accelStopAndSave(auto){
  if(_accelState !== 'running') return;
  _accelState = 'done';
  _accelSyncHeaderTelemetry();
  _accelRenderSplitsUi();
  _accelDrawChart(_accelSamples);
  if(_accelPeakSpd < 12){
    showToast(auto ? 'Run dibatalkan (kecepatan puncak < 12 km/j)' : 'Run dihentikan (belum mencapai 12 km/j)');
    return;
  }
  const telNow = _accelGetLiveTelemetry();
  const isDemoRun = (typeof _demoModeActive !== 'undefined' && !!_demoModeActive);
  const run = {
    id: 'ac_' + Date.now(),
    ts: Date.now(),
    src: telNow.hasMotorSpd ? 'BLE' : 'GPS',
    demo: isDemoRun || undefined,
    s30: _accelSplits.s30 ? Number(_accelSplits.s30.toFixed(2)) : null,
    s50: _accelSplits.s50 ? Number(_accelSplits.s50.toFixed(2)) : null,
    s60: _accelSplits.s60 ? Number(_accelSplits.s60.toFixed(2)) : null,
    s80: _accelSplits.s80 ? Number(_accelSplits.s80.toFixed(2)) : null,
    s100: _accelSplits.s100 ? Number(_accelSplits.s100.toFixed(2)) : null,
    d100: _accelSplits.d100 ? Number(_accelSplits.d100.toFixed(2)) : null,
    d100Spd: _accelSplits.d100Spd || null,
    d201: _accelSplits.d201 ? Number(_accelSplits.d201.toFixed(2)) : null,
    d201Spd: _accelSplits.d201Spd || null,
    d402: _accelSplits.d402 ? Number(_accelSplits.d402.toFixed(2)) : null,
    d402Spd: _accelSplits.d402Spd || null,
    distM: Math.round(_accelDistM || 0),
    topSpd: Number(_accelPeakSpd.toFixed(1)),
    peakW: Math.round(_accelPeakPower || 0),
    peakA: Number((_accelPeakCurrent || 0).toFixed(1)),
    samples: _accelCompactSamples(_accelSamples, 220)
  };
  const runs = _accelLoadRuns();
  runs.unshift(run);
  _accelSaveRuns(runs);
  _accelSelectedRunId = run.id;
  _accelRenderRunsList();
  _accelSyncShareBar();
  _accelRefreshPintasanSub();
  showToast('🏆 Uji akselerasi tersimpan! Top ' + run.topSpd + ' km/j');
}
function _accelRenderSplitsUi(runObj){
  const r = runObj || {
    s30: _accelSplits.s30, s50: _accelSplits.s50, s60: _accelSplits.s60,
    s80: _accelSplits.s80, s100: _accelSplits.s100,
    d100: _accelSplits.d100, d100Spd: _accelSplits.d100Spd,
    d201: _accelSplits.d201, d201Spd: _accelSplits.d201Spd,
    d402: _accelSplits.d402, d402Spd: _accelSplits.d402Spd,
    topSpd: _accelPeakSpd, peakW: _accelPeakPower
  };
  const fmt = (v) => (typeof v === 'number' && v > 0) ? v.toFixed(2) + 's' : '—';
  const fmtDist = (t, sp) => (typeof t === 'number' && t > 0) ? `${t.toFixed(2)}s${sp ? ' ('+sp+')' : ''}` : '—';
  const set = (id, val) => { const el = document.getElementById(id); if(el) el.textContent = val; };
  set('acSplit30', fmt(r.s30));
  set('acSplit50', fmt(r.s50));
  set('acSplit60', fmt(r.s60));
  set('acSplit80', fmt(r.s80));
  set('acSplit100', fmt(r.s100));
  set('acSplit100m', fmtDist(r.d100, r.d100Spd));
  set('acSplit201m', fmtDist(r.d201, r.d201Spd));
  set('acSplit402m', fmtDist(r.d402, r.d402Spd));
  set('acPeakMeta', (r.topSpd > 0 || r.peakW > 0) ? `${r.peakW ? r.peakW+'W' : '—'} · ${Math.round(r.topSpd||0)}` : '—');
}
function _accelDrawChart(samples){
  const cv = document.getElementById('accelDynoCanvas');
  if(!cv) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = cv.clientWidth || 300, h = cv.clientHeight || 140;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const light = document.body.classList.contains('light');
  ctx.clearRect(0, 0, w, h);

  const padL = 30, padR = 10, padT = 12, padB = 18;
  const pw = Math.max(40, w - padL - padR), ph = Math.max(30, h - padT - padB);
  ctx.strokeStyle = light ? 'rgba(15,23,42,0.1)' : 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  for(let i = 0; i <= 4; i++){
    const y = padT + (ph * i / 4);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
  }
  if(!Array.isArray(samples) || samples.length < 2){
    ctx.fillStyle = light ? '#64748b' : '#78909c';
    ctx.font = '600 11px Inter,sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Tekan Siapkan Start lalu tarik gas untuk merekam kurva', w / 2, h / 2 + 4);
    return;
  }
  const maxT = Math.max(1, samples[samples.length - 1].t || 1);
  const rawMaxV = Math.max(100, ...samples.map(s => s.v || 0));
  const maxV = Math.ceil(rawMaxV / 10) * 10;
  const maxW = Math.max(1000, ...samples.map(s => s.w || 0));
  const xOf = (t) => padL + (t / maxT) * pw;
  const yV = (v) => padT + ph - (v / maxV) * ph;
  const yW = (p) => padT + ph - (p / maxW) * ph;

  ctx.fillStyle = light ? '#475569' : '#94a3b8';
  ctx.font = '600 9px Inter,sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(Math.round(maxV), padL - 4, padT + 6);
  ctx.fillText(Math.round(maxV / 2), padL - 4, padT + ph / 2 + 3);
  ctx.fillText('0', padL - 4, padT + ph + 3);
  ctx.textAlign = 'right';
  ctx.fillText(maxT.toFixed(1) + 's', w - padR, h - 4);

  // Power curve (cyan dashed)
  if(samples.some(s => (s.w || 0) > 0)){
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = light ? '#0284c7' : '#00e5ff';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    samples.forEach((s, idx) => {
      const x = xOf(s.t), y = yW(s.w || 0);
      if(idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  }
  // Speed curve (green line)
  const colSpd = light ? '#15803d' : '#00e676';
  ctx.beginPath();
  samples.forEach((s, idx) => {
    const x = xOf(s.t), y = yV(s.v || 0);
    if(idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = colSpd;
  ctx.lineWidth = 2.4;
  ctx.lineJoin = 'round';
  ctx.stroke();
}
function _accelRenderRunsList(){
  const listEl = document.getElementById('accelRunsList');
  const pbEl = document.getElementById('accelPbSummary');
  if(!listEl) return;
  const runs = _accelLoadRuns();
  const pb100 = runs.map(r=>r.s100).filter(v=>typeof v==='number'&&v>0).sort((a,b)=>a-b)[0];
  const pb60 = runs.map(r=>r.s60).filter(v=>typeof v==='number'&&v>0).sort((a,b)=>a-b)[0];
  if(pbEl) pbEl.textContent = pb100 ? `PB 0–100: ${pb100.toFixed(2)} dtk` : (pb60 ? `PB 0–60: ${pb60.toFixed(2)} dtk` : '');
  if(!runs.length){
    listEl.innerHTML = '<div style="font-size:11px;color:var(--muted)">Belum ada riwayat uji akselerasi.</div>';
    if(_accelState === 'idle') _accelDrawChart([]);
    return;
  }
  listEl.innerHTML = runs.map(r => {
    const active = _accelSelectedRunId === r.id;
    const dt = new Date(r.ts).toLocaleDateString('id-ID',{day:'numeric',month:'short'}) + ' ' + new Date(r.ts).toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit'});
    const spdSummary = r.s100
      ? `0–100: <b>${r.s100.toFixed(2)}s</b>`
      : (r.s60 ? `0–60: <b>${r.s60.toFixed(2)}s</b>` : (r.s50 ? `0–50: <b>${r.s50.toFixed(2)}s</b>` : `Top <b>${r.topSpd} km/j</b>`));
    const distSummary = r.d402
      ? `${r.d402.toFixed(2)}s/402m`
      : (r.d201 ? `${r.d201.toFixed(2)}s/201m` : (r.d100 ? `${r.d100.toFixed(2)}s/100m` : `${r.topSpd} km/j`));
    const srcTag = r.src ? ` · <span class="accel-src-pill ${r.src==='BLE'?'ble':'gps'}">${escapeHtml(r.src)}</span>` : '';
    return `<div class="accel-run-row ${active?'active':''}" onclick="accelSelectRun('${r.id}')">
      <div style="min-width:0;flex:1">
        <div style="font-size:11.5px;font-weight:700;color:var(--text)">${spdSummary} · ${distSummary}${srcTag}</div>
        <div style="font-size:10px;color:var(--muted)">${dt} · Top ${r.topSpd} km/j${r.peakW ? ' · Peak '+r.peakW+'W' : ''}</div>
      </div>
      <div style="display:flex;gap:5px;flex-shrink:0">
        <button type="button" class="btn-std-sm" style="min-height:36px;padding:4px 9px" title="Bagikan hasil dyno" onclick="event.stopPropagation();accelShareSelectedPng('${r.id}')">📤</button>
        <button type="button" class="btn-std-sm" style="min-height:36px;color:var(--danger)" onclick="event.stopPropagation();accelDeleteRun('${r.id}')">Hapus</button>
      </div>
    </div>`;
  }).join('');
  _accelSyncShareBar();
}
function accelSelectRun(id){
  const r = _accelLoadRuns().find(x => x.id === id);
  if(!r) return;
  _accelSelectedRunId = id;
  _accelRenderSplitsUi(r);
  _accelDrawChart(r.samples || []);
  const hint = document.getElementById('accelChartHint');
  if(hint) hint.textContent = new Date(r.ts).toLocaleString('id-ID',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
  _accelRenderRunsList();
  _accelSyncShareBar();
}
function accelDeleteRun(id){
  const next = _accelLoadRuns().filter(x => x.id !== id);
  _accelSaveRuns(next);
  if(_accelSelectedRunId === id) _accelSelectedRunId = next.length ? next[0].id : null;
  _accelRenderRunsList();
  _accelSyncShareBar();
  _accelRefreshPintasanSub();
  if(_accelActiveTab === 'board') accelRenderBoard();
}

// ══════════════════════════════════════════════════════════════════════════
// 1B. SHARE HASIL UJI DYNO (KARTU PNG + TEKS) & KLASEMEN (PRIBADI + KOMUNITAS)
// ══════════════════════════════════════════════════════════════════════════
const ACCEL_PROFILE_KEY = 'gesits_dyno_profile_v1';
const ACCEL_BOARD_CACHE_KEY = 'gesits_dyno_board_v1';
const ACCEL_BOARD_TOPIC_PREFIX = 'gesits/v1/dyno/board/';
let _accelActiveTab = 'run'; // 'run' | 'board'
let _accelBoardScope = 'community'; // 'community' | 'personal'
let _accelBoardMetric = 's60'; // 's60' | 's30' | 'd100' | 'topSpd' | 'peakW'
let _accelBoardSubscribed = false;
const _accelBoardMap = (()=>{
  const m = new Map();
  try{
    const arr = JSON.parse(localStorage.getItem(ACCEL_BOARD_CACHE_KEY) || '[]');
    if(Array.isArray(arr)) arr.forEach(it=>{ if(it && it.cid) m.set(it.cid, it); });
  }catch(e){}
  return m;
})();

function _accelSaveBoardCache(){
  try{
    const arr = Array.from(_accelBoardMap.values()).slice(0, 120);
    localStorage.setItem(ACCEL_BOARD_CACHE_KEY, JSON.stringify(arr));
  }catch(e){}
}
function _accelLoadProfile(){
  let p = { name:'', spec:'' };
  try{ p = Object.assign(p, JSON.parse(localStorage.getItem(ACCEL_PROFILE_KEY) || '{}') || {}); }catch(e){}
  if(!p.name){
    try{
      const kc = JSON.parse(localStorage.getItem('gesits_konvoi_cfg') || '{}');
      if(kc && kc.name) p.name = kc.name;
    }catch(e){}
  }
  return p;
}
function _accelLoadProfileToUi(){
  const p = _accelLoadProfile();
  const nEl = document.getElementById('accelBoardNameInput');
  const sEl = document.getElementById('accelBoardSpecInput');
  if(nEl && !nEl.value) nEl.value = p.name || '';
  if(sEl && !sEl.value) sEl.value = p.spec || '';
}
function accelSaveProfile(){
  const nEl = document.getElementById('accelBoardNameInput');
  const sEl = document.getElementById('accelBoardSpecInput');
  const name = (nEl ? nEl.value : '').trim().slice(0, 24);
  const spec = (sEl ? sEl.value : '').trim().slice(0, 28);
  try{ localStorage.setItem(ACCEL_PROFILE_KEY, JSON.stringify({ name, spec })); }catch(e){}
}
function _accelGetActiveRun(runId){
  const runs = _accelLoadRuns();
  if(!runs.length) return null;
  if(runId) return runs.find(r=>r.id===runId) || runs[0];
  if(_accelSelectedRunId) return runs.find(r=>r.id===_accelSelectedRunId) || runs[0];
  return runs[0];
}
function _accelSyncShareBar(){
  const bar = document.getElementById('accelRunShareBar');
  if(!bar) return;
  bar.style.display = (_accelLoadRuns().length > 0 && _accelState !== 'running') ? 'grid' : 'none';
}

function accelSwitchTab(tab){
  _accelActiveTab = tab === 'board' ? 'board' : 'run';
  const rPane = document.getElementById('accelPaneRun');
  const bPane = document.getElementById('accelPaneBoard');
  const rBtn = document.getElementById('accelTabRunBtn');
  const bBtn = document.getElementById('accelTabBoardBtn');
  if(rPane) rPane.style.display = _accelActiveTab === 'run' ? 'block' : 'none';
  if(bPane) bPane.style.display = _accelActiveTab === 'board' ? 'block' : 'none';
  if(rBtn) rBtn.classList.toggle('active', _accelActiveTab === 'run');
  if(bBtn) bBtn.classList.toggle('active', _accelActiveTab === 'board');
  if(_accelActiveTab === 'board'){
    _accelLoadProfileToUi();
    if(_accelBoardScope === 'community') accelRefreshBoardMqtt(false);
    accelRenderBoard();
  } else {
    _accelUnsubscribeBoardMqtt();
  }
}

function _accelEnsureBoardMqtt(){
  if(typeof _ensureSharedMqtt !== 'function') return null;
  const mqtt = _ensureSharedMqtt();
  if(!mqtt.wantActive) mqtt.start();
  if(!_accelBoardSubscribed){
    mqtt.subscribe(ACCEL_BOARD_TOPIC_PREFIX + '+');
    _accelBoardSubscribed = true;
  }
  return mqtt;
}
function _accelUnsubscribeBoardMqtt(){
  if(_accelBoardSubscribed && typeof _sharedMqtt !== 'undefined' && _sharedMqtt){
    try{ _sharedMqtt.unsubscribe(ACCEL_BOARD_TOPIC_PREFIX + '+'); }catch(e){}
  }
  _accelBoardSubscribed = false;
}
function accelRefreshBoardMqtt(notify){
  const mqtt = _accelEnsureBoardMqtt();
  _accelUpdateMqttBadge();
  if(notify) showToast(mqtt && mqtt.connected ? '↻ Menyinkronkan klasemen…' : '⏳ Menghubungkan ke broker klasemen…');
}
function _accelUpdateMqttBadge(){
  const el = document.getElementById('accelBoardMqttBadge');
  if(!el) return;
  if(_accelBoardScope === 'personal'){
    el.textContent = 'LOKAL';
    el.className = 'accel-mqtt-pill on';
    return;
  }
  const conn = (typeof _sharedMqtt !== 'undefined' && _sharedMqtt && _sharedMqtt.connected);
  const want = (typeof _sharedMqtt !== 'undefined' && _sharedMqtt && _sharedMqtt.wantActive);
  if(conn){ el.textContent = 'LIVE ONLINE'; el.className = 'accel-mqtt-pill on'; }
  else if(want){ el.textContent = 'MENGHUBUNGKAN…'; el.className = 'accel-mqtt-pill busy'; }
  else { el.textContent = 'CACHE OFFLINE'; el.className = 'accel-mqtt-pill'; }
}
function _onDynoBoardMqttStatus(){
  _accelUpdateMqttBadge();
}
function _onDynoBoardMqttMsg(topic, payloadStr){
  if(!topic || !topic.startsWith(ACCEL_BOARD_TOPIC_PREFIX)) return;
  const cid = topic.slice(ACCEL_BOARD_TOPIC_PREFIX.length).trim();
  if(!cid) return;
  if(!payloadStr || !payloadStr.trim()){
    _accelBoardMap.delete(cid);
    _accelSaveBoardCache();
    if(_accelActiveTab === 'board') accelRenderBoard();
    return;
  }
  try{
    const d = JSON.parse(payloadStr);
    if(!d || typeof d !== 'object') return;
    const entry = {
      cid,
      name: String(d.name || 'Rider Gesits').slice(0, 24),
      spec: String(d.spec || 'Gesits EV').slice(0, 28),
      src: d.src === 'BLE' ? 'BLE' : 'GPS',
      s30: (typeof d.s30 === 'number' && d.s30 > 0.3 && d.s30 < 30) ? Number(d.s30.toFixed(2)) : null,
      s50: (typeof d.s50 === 'number' && d.s50 > 0.5 && d.s50 < 40) ? Number(d.s50.toFixed(2)) : null,
      s60: (typeof d.s60 === 'number' && d.s60 > 0.8 && d.s60 < 45) ? Number(d.s60.toFixed(2)) : null,
      s80: (typeof d.s80 === 'number' && d.s80 > 1.2 && d.s80 < 60) ? Number(d.s80.toFixed(2)) : null,
      s100: (typeof d.s100 === 'number' && d.s100 > 1.5 && d.s100 < 90) ? Number(d.s100.toFixed(2)) : null,
      d100: (typeof d.d100 === 'number' && d.d100 > 1.5 && d.d100 < 45) ? Number(d.d100.toFixed(2)) : null,
      d201: (typeof d.d201 === 'number' && d.d201 > 2.0 && d.d201 < 60) ? Number(d.d201.toFixed(2)) : null,
      d402: (typeof d.d402 === 'number' && d.d402 > 4.0 && d.d402 < 90) ? Number(d.d402.toFixed(2)) : null,
      topSpd: (typeof d.topSpd === 'number' && d.topSpd >= 12 && d.topSpd <= 180) ? Number(d.topSpd.toFixed(1)) : 0,
      peakW: (typeof d.peakW === 'number' && d.peakW >= 0 && d.peakW <= 30000) ? Math.round(d.peakW) : 0,
      peakA: (typeof d.peakA === 'number' && d.peakA >= 0 && d.peakA <= 500) ? Number(d.peakA.toFixed(1)) : 0,
      ts: Number(d.ts) || Date.now()
    };
    _accelBoardMap.set(cid, entry);
    _accelSaveBoardCache();
    if(_accelActiveTab === 'board') accelRenderBoard();
  }catch(e){}
}

function accelSetBoardScope(scope){
  _accelBoardScope = scope === 'personal' ? 'personal' : 'community';
  document.getElementById('accelScopeCommunityBtn')?.classList.toggle('active', _accelBoardScope === 'community');
  document.getElementById('accelScopePersonalBtn')?.classList.toggle('active', _accelBoardScope === 'personal');
  if(_accelBoardScope === 'community') _accelEnsureBoardMqtt();
  _accelUpdateMqttBadge();
  accelRenderBoard();
}
function accelSetBoardMetric(metric){
  const allowed = ['s60','s100','s30','d100','d201','d402','topSpd','peakW'];
  _accelBoardMetric = allowed.indexOf(metric) !== -1 ? metric : 's60';
  document.querySelectorAll('#accelBoardFilters .accel-filter-pill').forEach(btn=>{
    btn.classList.toggle('active', btn.dataset.metric === _accelBoardMetric);
  });
  accelRenderBoard();
}

function _accelMetricMeta(metric){
  return {
    s60:    { label:'0–60 km/j',  asc:true,  fmt:r=>r.s60?r.s60.toFixed(2)+'s':null, val:r=>r.s60 },
    s100:   { label:'0–100 km/j', asc:true,  fmt:r=>r.s100?r.s100.toFixed(2)+'s':null, val:r=>r.s100 },
    s30:    { label:'0–30 km/j',  asc:true,  fmt:r=>r.s30?r.s30.toFixed(2)+'s':null, val:r=>r.s30 },
    d100:   { label:'0–100 m',    asc:true,  fmt:r=>r.d100?r.d100.toFixed(2)+'s':null, val:r=>r.d100 },
    d201:   { label:'0–201 m',    asc:true,  fmt:r=>r.d201?r.d201.toFixed(2)+'s':null, val:r=>r.d201 },
    d402:   { label:'0–402 m',    asc:true,  fmt:r=>r.d402?r.d402.toFixed(2)+'s':null, val:r=>r.d402 },
    topSpd: { label:'Top Speed',  asc:false, fmt:r=>r.topSpd?r.topSpd.toFixed(1)+' km/j':null, val:r=>r.topSpd },
    peakW:  { label:'Peak Daya',  asc:false, fmt:r=>r.peakW?r.peakW+' W':null, val:r=>r.peakW }
  }[metric] || { label:'0–60 km/j', asc:true, fmt:r=>r.s60?r.s60.toFixed(2)+'s':null, val:r=>r.s60 };
}

function _accelPickBestLocalRun(metric){
  const runs = _accelLoadRuns().filter(r => !r.demo);
  if(!runs.length) return null;
  const meta = _accelMetricMeta(metric);
  const valid = runs.filter(r=>{
    const v = meta.val(r);
    return typeof v === 'number' && v > 0;
  });
  if(!valid.length) return runs[0];
  valid.sort((a,b)=> meta.asc ? (meta.val(a) - meta.val(b)) : (meta.val(b) - meta.val(a)));
  return valid[0];
}

function _accelBuildSubmissionPayload(run){
  const prof = _accelLoadProfile();
  const cid = (typeof _getGesitsClientId === 'function') ? _getGesitsClientId() : ('gs_' + Date.now());
  return {
    cid,
    name: (prof.name || 'Rider Gesits').slice(0, 24),
    spec: (prof.spec || 'Gesits EV').slice(0, 28),
    src: run.src === 'BLE' ? 'BLE' : 'GPS',
    s30: run.s30 || null,
    s50: run.s50 || null,
    s60: run.s60 || null,
    s80: run.s80 || null,
    s100: run.s100 || null,
    d100: run.d100 || null,
    d201: run.d201 || null,
    d402: run.d402 || null,
    topSpd: run.topSpd || 0,
    peakW: run.peakW || 0,
    peakA: run.peakA || 0,
    ts: run.ts || Date.now()
  };
}

function _accelPublishBoardEntry(run){
  if(!run){ showToast('Belum ada rekaman uji dyno untuk dikirim'); return; }
  if(run.demo){ showToast('⚠️ Hasil Mode Demo tidak dapat dikirim ke Klasemen Komunitas'); return; }
  accelSaveProfile();
  const mqtt = _accelEnsureBoardMqtt();
  if(!mqtt){ showToast('Koneksi klasemen tidak tersedia'); return; }
  const payload = _accelBuildSubmissionPayload(run);
  _accelBoardMap.set(payload.cid, payload);
  _accelSaveBoardCache();

  const tryPub = ()=>{
    const ok = mqtt.publish(ACCEL_BOARD_TOPIC_PREFIX + payload.cid, JSON.stringify(payload), true);
    if(ok){
      showToast('🏁 Rekor dyno dikirim ke Klasemen Komunitas!');
      if(_accelActiveTab === 'board') accelRenderBoard();
    }
    return ok;
  };
  if(!tryPub()){
    showToast('⏳ Menghubungkan & mengirim ke Klasemen…');
    let tries = 0;
    const iv = setInterval(()=>{
      tries++;
      if(mqtt.connected){
        clearInterval(iv);
        tryPub();
      } else if(tries >= 14){
        clearInterval(iv);
        showToast('⚠️ Gagal konek ke broker klasemen — cek internet');
      }
    }, 500);
  }
}

function accelSubmitSelectedToBoard(runId){
  const r = _accelGetActiveRun(runId);
  if(!r){ showToast('Belum ada rekaman uji dyno'); return; }
  _accelPublishBoardEntry(r);
  accelSwitchTab('board');
}
function accelSubmitBestToBoard(){
  const best = _accelPickBestLocalRun(_accelBoardMetric);
  _accelPublishBoardEntry(best);
}
function accelWithdrawFromBoard(){
  const cid = (typeof _getGesitsClientId === 'function') ? _getGesitsClientId() : '';
  if(!cid) return;
  _accelBoardMap.delete(cid);
  _accelSaveBoardCache();
  const mqtt = _accelEnsureBoardMqtt();
  if(mqtt && mqtt.connected) mqtt.publish(ACCEL_BOARD_TOPIC_PREFIX + cid, '', true);
  showToast('Skor Anda ditarik dari Klasemen Komunitas');
  accelRenderBoard();
}

function accelRenderBoard(){
  const box = document.getElementById('accelBoardSubmitBox');
  const listEl = document.getElementById('accelBoardList');
  const titleEl = document.getElementById('accelBoardListTitle');
  if(!listEl) return;

  const meta = _accelMetricMeta(_accelBoardMetric);
  const myCid = (typeof _getGesitsClientId === 'function') ? _getGesitsClientId() : '';
  const bestLocal = _accelPickBestLocalRun(_accelBoardMetric);

  if(box){
    if(_accelBoardScope === 'community'){
      const mineOnline = myCid ? _accelBoardMap.get(myCid) : null;
      const bestVal = bestLocal ? meta.fmt(bestLocal) : null;
      const bestDesc = bestLocal
        ? `Rekor terbaik lokal (${meta.label}): <b>${bestVal || (bestLocal.topSpd + ' km/j')}</b> · Top ${bestLocal.topSpd} km/j`
        : 'Belum ada hasil uji dyno di HP ini.';
      box.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <div style="min-width:0;flex:1">
          <div style="font-size:11px;font-weight:700;color:var(--text)">Kirim Rekor ke Klasemen Komunitas</div>
          <div style="font-size:10px;color:var(--muted);margin-top:2px">${bestDesc}</div>
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0">
          ${bestLocal ? `<button type="button" class="modal-btn primary" style="min-height:38px;padding:6px 12px;font-size:11px" onclick="accelSubmitBestToBoard()">🚀 Kirim</button>` : ''}
          ${mineOnline ? `<button type="button" class="btn-std-sm" style="min-height:38px;color:var(--danger)" onclick="accelWithdrawFromBoard()">Tarik</button>` : ''}
        </div>
      </div>`;
    } else {
      const runs = _accelLoadRuns();
      const pb60 = runs.map(r=>r.s60).filter(v=>typeof v==='number'&&v>0).sort((a,b)=>a-b)[0];
      const maxTop = runs.map(r=>r.topSpd||0).sort((a,b)=>b-a)[0];
      box.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
        <div>
          <div style="font-size:11px;font-weight:700;color:var(--text)">Statistik Pribadi (${runs.length} rekaman)</div>
          <div style="font-size:10px;color:var(--muted);margin-top:2px">PB 0–60: <b>${pb60 ? pb60.toFixed(2)+' dtk' : '—'}</b> · Top Speed: <b>${maxTop ? maxTop.toFixed(1)+' km/j' : '—'}</b></div>
        </div>
        ${bestLocal ? `<button type="button" class="btn-std-sm" style="min-height:38px" onclick="accelShareSelectedPng('${bestLocal.id}')">📤 Share PB</button>` : ''}
      </div>`;
    }
  }

  if(titleEl){
    const _icoTrophy = '<span class="ui-ico-inline" style="color:#ffca28"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg></span>';
    const _icoUser = '<span class="ui-ico-inline" style="color:var(--green)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg></span>';
    titleEl.innerHTML = (_accelBoardScope === 'community' ? (_icoTrophy + 'Peringkat Komunitas') : (_icoUser + 'Peringkat Pribadi')) + ' · ' + escapeHtml(meta.label);
  }

  let rows = [];
  if(_accelBoardScope === 'community'){
    rows = Array.from(_accelBoardMap.values());
  } else {
    const prof = _accelLoadProfile();
    rows = _accelLoadRuns().map(r=>({ ...r, name: prof.name || 'Rekaman Lokal', spec: prof.spec || 'Pribadi', isLocal:true }));
  }

  rows = rows.filter(r => {
    const v = meta.val(r);
    return typeof v === 'number' && v > 0;
  });
  rows.sort((a,b)=> meta.asc ? (meta.val(a) - meta.val(b)) : (meta.val(b) - meta.val(a)));

  if(!rows.length){
    listEl.innerHTML = `<div style="font-size:11px;color:var(--muted);padding:10px 2px;text-align:center">${
      _accelBoardScope === 'community'
        ? 'Belum ada data klasemen untuk kategori <b>' + escapeHtml(meta.label) + '</b>. Jadilah yang pertama mengirim rekor!'
        : 'Belum ada rekaman lokal untuk kategori <b>' + escapeHtml(meta.label) + '</b>.'
    }</div>`;
    return;
  }

  listEl.innerHTML = rows.slice(0, 50).map((r, idx)=>{
    const rank = idx + 1;
    const rankCls = rank === 1 ? 'r1' : (rank === 2 ? 'r2' : (rank === 3 ? 'r3' : ''));
    const rankTxt = rank === 1 ? '🥇' : (rank === 2 ? '🥈' : (rank === 3 ? '🥉' : rank));
    const isMe = _accelBoardScope === 'community' && myCid && r.cid === myCid;
    const dt = new Date(r.ts).toLocaleDateString('id-ID',{day:'numeric',month:'short'});
    const subParts = [];
    if(_accelBoardMetric !== 's60' && r.s60) subParts.push('0–60 ' + r.s60.toFixed(2) + 's');
    if(_accelBoardMetric !== 's100' && r.s100) subParts.push('0–100 ' + r.s100.toFixed(2) + 's');
    if(_accelBoardMetric !== 'd201' && r.d201) subParts.push('201m ' + r.d201.toFixed(2) + 's');
    if(_accelBoardMetric !== 'd402' && r.d402) subParts.push('402m ' + r.d402.toFixed(2) + 's');
    if(_accelBoardMetric !== 'd100' && r.d100 && !r.d402) subParts.push('100m ' + r.d100.toFixed(2) + 's');
    if(_accelBoardMetric !== 'topSpd' && r.topSpd) subParts.push('Top ' + r.topSpd + ' km/j');
    if(_accelBoardMetric !== 'peakW' && r.peakW) subParts.push(r.peakW + 'W');
    const src = r.src || 'GPS';
    const scoreTxt = meta.fmt(r) || '—';
    const clickAttr = _accelBoardScope === 'personal' ? ` onclick="accelSelectRun('${escapeHtml(r.id)}');accelSwitchTab('run')"` : '';
    return `<div class="accel-board-row ${isMe?'me':''}"${clickAttr}>
      <div class="accel-rank-badge ${rankCls}">${rankTxt}</div>
      <div style="min-width:0;flex:1">
        <div style="font-size:12px;font-weight:700;color:var(--text);display:flex;align-items:center;gap:5px;flex-wrap:wrap">
          <span>${escapeHtml(r.name || 'Rider Gesits')}</span>
          ${isMe ? '<span class="accel-src-pill ble">ANDA</span>' : ''}
          <span class="accel-src-pill ${src==='BLE'?'ble':'gps'}">${escapeHtml(src)}</span>
        </div>
        <div style="font-size:10px;color:var(--muted);margin-top:1px">${escapeHtml(r.spec || 'Gesits EV')} · ${dt}${subParts.length ? ' · ' + escapeHtml(subParts.slice(0,2).join(' · ')) : ''}</div>
      </div>
      <div class="accel-board-score">${escapeHtml(scoreTxt)}<small>${escapeHtml(meta.label)}</small></div>
    </div>`;
  }).join('');
}

function accelShareSelectedText(runId){
  const r = _accelGetActiveRun(runId);
  if(!r){ showToast('Belum ada hasil uji dyno untuk dibagikan'); return; }
  const prof = _accelLoadProfile();
  const who = prof.name ? `${prof.name}${prof.spec ? ' (' + prof.spec + ')' : ''}` : (prof.spec || 'Rider GESITS');
  const lines = [
    `🏁 HASIL UJI DYNO & AKSELERASI GESITS`,
    `Rider: ${who}`,
    `Sumber: ${r.src || 'GPS'} · ${new Date(r.ts).toLocaleString('id-ID',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}`,
    `• 0–30 km/j  : ${r.s30 ? r.s30.toFixed(2) + ' dtk' : '—'}`,
    `• 0–50 km/j  : ${r.s50 ? r.s50.toFixed(2) + ' dtk' : '—'}`,
    `• 0–60 km/j  : ${r.s60 ? r.s60.toFixed(2) + ' dtk' : '—'}`,
    `• 0–80 km/j  : ${r.s80 ? r.s80.toFixed(2) + ' dtk' : '—'}`,
    `• 0–100 km/j : ${r.s100 ? r.s100.toFixed(2) + ' dtk' : '—'}`,
    `• 0–100 m    : ${r.d100 ? r.d100.toFixed(2) + ' dtk' + (r.d100Spd ? ' (' + r.d100Spd + ' km/j)' : '') : '—'}`,
    `• 0–201 m    : ${r.d201 ? r.d201.toFixed(2) + ' dtk' + (r.d201Spd ? ' (' + r.d201Spd + ' km/j)' : '') : '—'}`,
    `• 0–402 m    : ${r.d402 ? r.d402.toFixed(2) + ' dtk' + (r.d402Spd ? ' (' + r.d402Spd + ' km/j)' : '') : '—'}`,
    `• Top Speed  : ${r.topSpd ? r.topSpd.toFixed(1) + ' km/j' : '—'}`,
    `• Peak Daya  : ${r.peakW ? r.peakW + ' W' : '—'}${r.peakA ? ' (' + r.peakA + ' A)' : ''}`
  ];
  const txt = lines.join('\n');
  try{
    if(window.Android && typeof Android.shareText === 'function'){
      Android.shareText(txt, 'Hasil Uji Dyno GESITS');
      return;
    }
  }catch(e){}
  if(navigator.share){
    navigator.share({ title:'Hasil Uji Dyno GESITS', text:txt }).catch(()=>{});
  } else if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(txt).then(()=>showToast('📋 Hasil uji dyno disalin!')).catch(()=>{});
  } else {
    showToast('Salin teks tidak didukung di browser ini');
  }
}

function _accelRenderDynoShareCanvas(r, callback){
  const W = 900, H = 720;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  const prof = _accelLoadProfile();

  // Deep cosmic observatory background
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#020512');
  bg.addColorStop(0.55, '#061126');
  bg.addColorStop(1, '#02040c');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

  const neb = ctx.createRadialGradient(W*0.78, 120, 20, W*0.78, 120, 360);
  neb.addColorStop(0, 'rgba(56,189,248,0.16)');
  neb.addColorStop(0.5, 'rgba(0,232,144,0.07)');
  neb.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = neb; ctx.fillRect(0, 0, W, H);

  // Subtle stars
  for(let i=0;i<58;i++){
    const sx = ((i*197+43)%860)+20, sy = ((i*131+29)%680)+20;
    ctx.fillStyle = `rgba(226,238,255,${0.18 + (i%5)*0.11})`;
    ctx.beginPath(); ctx.arc(sx, sy, (i%4===0?1.6:0.9), 0, Math.PI*2); ctx.fill();
  }

  // Outer border
  ctx.strokeStyle = 'rgba(125,211,252,0.28)';
  ctx.lineWidth = 2;
  mvRoundRect(ctx, 18, 18, W-36, H-36, 22);
  ctx.stroke();

  // Header
  ctx.fillStyle = '#00e890';
  ctx.font = '800 13px Inter,Arial,sans-serif';
  ctx.fillText('GESITS ELECTRIC · UJI AKSELERASI & DYNO', 44, 56);

  const riderLine = (prof.name || 'Rider Gesits') + (prof.spec ? '  ·  ' + prof.spec : '');
  ctx.fillStyle = '#f8fafc';
  ctx.font = '800 28px Rajdhani,Inter,Arial,sans-serif';
  ctx.fillText(riderLine, 44, 90);

  const dtStr = new Date(r.ts).toLocaleString('id-ID',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})
    + (r.s50 ? '  ·  0–50: ' + r.s50.toFixed(2) + 's' : '');
  ctx.fillStyle = '#94a3b8';
  ctx.font = '600 13px Inter,Arial,sans-serif';
  ctx.fillText(dtStr, 44, 114);

  // Source badge top-right
  const srcTxt = (r.src === 'BLE' ? 'BLE MOTOR' : 'GPS LIVE');
  ctx.fillStyle = r.src === 'BLE' ? 'rgba(0,232,144,0.16)' : 'rgba(245,158,11,0.18)';
  ctx.strokeStyle = r.src === 'BLE' ? 'rgba(0,232,144,0.55)' : 'rgba(245,158,11,0.55)';
  ctx.lineWidth = 1.5;
  mvRoundRect(ctx, W-164, 42, 120, 32, 16);
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = r.src === 'BLE' ? '#00e890' : '#fbbf24';
  ctx.font = '800 12px Inter,Arial,sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(srcTxt, W-104, 62);
  ctx.textAlign = 'left';

  // KPI cards (3 rows x 3 cols)
  const kpis = [
    { lbl:'0–30 KM/J',   val: r.s30 ? r.s30.toFixed(2)+' dtk' : '—', col:'#f8fafc' },
    { lbl:'0–60 KM/J',   val: r.s60 ? r.s60.toFixed(2)+' dtk' : '—', col:'#00e890', hi:true },
    { lbl:'0–100 KM/J',  val: r.s100 ? r.s100.toFixed(2)+' dtk' : '—', col:'#38bdf8', hiCyan:true },
    { lbl:'0–100 METER', val: r.d100 ? r.d100.toFixed(2)+' dtk' : '—', sub: r.d100Spd ? r.d100Spd+' km/j' : '', col:'#f8fafc' },
    { lbl:'0–201 METER', val: r.d201 ? r.d201.toFixed(2)+' dtk' : '—', sub: r.d201Spd ? r.d201Spd+' km/j' : '', col:'#38bdf8' },
    { lbl:'0–402 METER', val: r.d402 ? r.d402.toFixed(2)+' dtk' : '—', sub: r.d402Spd ? r.d402Spd+' km/j' : '', col:'#00e890' },
    { lbl:'0–80 KM/J',   val: r.s80 ? r.s80.toFixed(2)+' dtk' : '—', col:'#f8fafc' },
    { lbl:'TOP SPEED',   val: r.topSpd ? r.topSpd.toFixed(1)+' km/j' : '—', col:'#f8fafc' },
    { lbl:'PEAK DAYA',   val: r.peakW ? r.peakW+' W' : '—', sub: r.peakA ? r.peakA+' A' : '', col:'#38bdf8' }
  ];
  const cw = 260, ch = 74, gap = 16, gapY = 10, sx0 = 44, sy0 = 136;
  kpis.forEach((k, idx)=>{
    const col = idx % 3, row = Math.floor(idx / 3);
    const x = sx0 + col*(cw + gap), y = sy0 + row*(ch + gapY);
    ctx.fillStyle = 'rgba(10,18,38,0.88)';
    ctx.strokeStyle = k.hi ? 'rgba(0,232,144,0.52)' : (k.hiCyan ? 'rgba(56,189,248,0.48)' : 'rgba(147,197,253,0.18)');
    ctx.lineWidth = 1.4;
    mvRoundRect(ctx, x, y, cw, ch, 14);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 11px Inter,Arial,sans-serif';
    ctx.fillText(k.lbl, x+15, y+24);
    if(k.sub){
      ctx.textAlign = 'right';
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '600 11px Inter,Arial,sans-serif';
      ctx.fillText(k.sub, x+cw-15, y+24);
      ctx.textAlign = 'left';
    }
    ctx.fillStyle = k.col;
    ctx.font = '800 30px Rajdhani,Inter,Arial,sans-serif';
    ctx.fillText(k.val, x+15, y+59);
  });

  // Dyno Curve panel
  const px = 44, py = 396, pw = W - 88, ph = 266;
  ctx.fillStyle = 'rgba(7,13,28,0.92)';
  ctx.strokeStyle = 'rgba(147,197,253,0.22)';
  ctx.lineWidth = 1.4;
  mvRoundRect(ctx, px, py, pw, ph, 16);
  ctx.fill(); ctx.stroke();

  ctx.fillStyle = '#e2e8f0';
  ctx.font = '700 13px Inter,Arial,sans-serif';
  ctx.fillText('KURVA DYNO · KECEPATAN (HIJAU) & DAYA (BIRU)', px+18, py+28);

  const samples = Array.isArray(r.samples) ? r.samples : [];
  if(samples.length >= 2){
    const gx = px+52, gy = py+46, gw = pw-74, gh = ph-82;
    ctx.strokeStyle = 'rgba(148,163,184,0.16)';
    ctx.lineWidth = 1;
    for(let i=0;i<=4;i++){
      const yy = gy + (gh*i/4);
      ctx.beginPath(); ctx.moveTo(gx, yy); ctx.lineTo(gx+gw, yy); ctx.stroke();
    }
    const maxT = Math.max(1, samples[samples.length-1].t || 1);
    const maxV = Math.ceil(Math.max(100, ...samples.map(s=>s.v||0)) / 10) * 10;
    const maxW = Math.max(1000, ...samples.map(s=>s.w||0));
    const xOf = t => gx + (t/maxT)*gw;
    const yV = v => gy + gh - (v/maxV)*gh;
    const yW = w => gy + gh - (w/maxW)*gh;

    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 11px Inter,Arial,sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(Math.round(maxV), gx-8, gy+6);
    ctx.fillText(Math.round(maxV/2), gx-8, gy+gh/2+4);
    ctx.fillText('0', gx-8, gy+gh+4);
    ctx.textAlign = 'left';
    ctx.fillText('0s', gx, gy+gh+20);
    ctx.textAlign = 'right';
    ctx.fillText(maxT.toFixed(1)+' dtk', gx+gw, gy+gh+20);
    ctx.textAlign = 'left';

    if(samples.some(s=>(s.w||0)>0)){
      ctx.save();
      ctx.setLineDash([6,4]);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      samples.forEach((s,i)=>{ const xx=xOf(s.t), yy=yW(s.w||0); if(i===0) ctx.moveTo(xx,yy); else ctx.lineTo(xx,yy); });
      ctx.stroke();
      ctx.restore();
    }
    ctx.strokeStyle = '#00e890';
    ctx.lineWidth = 3.2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    samples.forEach((s,i)=>{ const xx=xOf(s.t), yy=yV(s.v||0); if(i===0) ctx.moveTo(xx,yy); else ctx.lineTo(xx,yy); });
    ctx.stroke();
  } else {
    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 13px Inter,Arial,sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Data kurva detail tidak tersedia', px+pw/2, py+ph/2+6);
    ctx.textAlign = 'left';
  }

  ctx.fillStyle = '#4ade80';
  ctx.font = '700 11px Inter,Arial,sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('GESITS DASHBOARD  ·  TELEMETRY DYNO & LEADERBOARD', W/2, H-26);
  ctx.textAlign = 'left';

  cv.toBlob(callback, 'image/png');
}

function accelShareSelectedPng(runId){
  const r = _accelGetActiveRun(runId);
  if(!r){ showToast('Belum ada hasil uji dyno untuk dibagikan'); return; }
  showToast('⏳ Membuat kartu dyno…');
  _accelRenderDynoShareCanvas(r, async (blob)=>{
    if(!blob){ showToast('Gagal membuat gambar dyno'); return; }
    if(typeof Android !== 'undefined' && typeof Android.sharePng === 'function'){
      const rd = new FileReader();
      rd.onloadend = ()=>{
        try{
          const b64 = String(rd.result || '').split(',')[1];
          Android.sharePng(b64, 'gesits-dyno-' + r.id + '.png', 'Hasil Uji Dyno GESITS');
        }catch(e){ showToast('Gagal membagikan: ' + e.message); }
      };
      rd.readAsDataURL(blob);
      return;
    }
    const file = new File([blob], 'gesits-dyno.png', { type:'image/png' });
    if(navigator.share && navigator.canShare && navigator.canShare({ files:[file] })){
      try{ await navigator.share({ files:[file], title:'Hasil Uji Dyno GESITS' }); return; }catch(e){}
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'gesits-dyno-' + r.id + '.png';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(url), 4000);
    showToast('✅ Kartu dyno diunduh');
  });
}

// ══════════════════════════════════════════════════════════════════════════
// 2. PARKIR PINTAR (FOTO, CATATAN LANTAI, TIMER TARIF & KOMPAS GPS)
// ══════════════════════════════════════════════════════════════════════════
const SMART_PARK_KEY = 'gesits_smart_park';
let _spTimerTick = null;
let _spDeviceHeading = null;
let _spOrientBound = false;

function _spLoadMeta(){
  try{ return JSON.parse(localStorage.getItem(SMART_PARK_KEY) || '{}') || {}; }catch(e){ return {}; }
}
function _spSaveMeta(obj){
  try{ localStorage.setItem(SMART_PARK_KEY, JSON.stringify(obj || {})); }catch(e){
    showToast('⚠️ Penyimpanan penuh — coba hapus foto parkir');
  }
}
function _spFormatElapsed(ms){
  const s = Math.max(0, Math.floor(ms / 1000));
  const hh = String(Math.floor(s / 3600)).padStart(2, '0');
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}
function _spCalcCost(ms, tariffPerHr){
  const rate = Math.max(0, Number(tariffPerHr) || 0);
  if(!rate || ms <= 60000) return 0;
  const hrs = Math.max(1, Math.ceil(ms / 3600000));
  return hrs * rate;
}
function _spCompassLabel(deg){
  const dirs = ['Utara','Timur Laut','Timur','Tenggara','Selatan','Barat Daya','Barat','Barat Laut'];
  return dirs[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
}
function _spOnParkedLocationCommitted(data){
  const meta = _spLoadMeta();
  const movedFar = meta.lat != null && meta.lng != null && typeof haversine==='function'
    ? haversine(meta.lat, meta.lng, data.lat, data.lng) > 35 : true;
  if(movedFar){
    meta.lat = data.lat; meta.lng = data.lng;
    meta.note = ''; meta.photo = '';
    meta.timerOn = true;
    meta.startedAt = data.ts || Date.now();
  } else {
    meta.lat = data.lat; meta.lng = data.lng;
    if(!meta.startedAt) meta.startedAt = data.ts || Date.now();
  }
  _spSaveMeta(meta);
  _spRefreshHomeCardExtras();
  _spRefreshModalLive();
}
function openSmartParkModal(){
  _markFeatureDiscovered('smart_park');
  openNpSheet('smartParkSheet');
  _spBindCompassOrientation();
  const meta = _spLoadMeta();
  const parkedRaw = localStorage.getItem(PARKED_KEY);
  const parked = parkedRaw ? JSON.parse(parkedRaw) : null;

  const noteEl = document.getElementById('spNoteInput');
  if(noteEl) noteEl.value = meta.note || '';
  const tarEl = document.getElementById('spTariffInput');
  if(tarEl) tarEl.value = meta.tariff != null ? meta.tariff : 2000;
  const chkEl = document.getElementById('spTimerChk');
  if(chkEl) chkEl.checked = meta.timerOn !== false && !!(parked || meta.startedAt);

  _spRenderPhotoUi(meta.photo || '');
  _spRefreshModalLive();
  clearInterval(_spTimerTick);
  _spTimerTick = setInterval(_spRefreshModalLive, 1000);
}
function closeSmartParkModal(){
  closeNpSheet('smartParkSheet');
  clearInterval(_spTimerTick);
  _spTimerTick = null;
}
function _spBindCompassOrientation(){
  if(_spOrientBound) return;
  _spOrientBound = true;
  window.addEventListener('deviceorientation', (e)=>{
    let hdg = null;
    if(typeof e.webkitCompassHeading === 'number') hdg = e.webkitCompassHeading;
    else if(e.alpha != null && Number.isFinite(e.alpha)) hdg = (360 - e.alpha) % 360;
    if(hdg != null){
      _spDeviceHeading = hdg;
      if(document.getElementById('smartParkSheet')?.classList.contains('show')) _spRefreshModalLive();
    }
  }, { passive:true });
}
function spPinNow(){
  if(userLat == null || userLng == null){
    saveParkedLocation({ auto:false, reason:'manual', notifyToast:true });
    showToast('📍 Mengambil GPS sekarang...');
    return;
  }
  _commitParkedLocation(userLat, userLng, { auto:false, reason:'manual' });
  const meta = _spLoadMeta();
  meta.lat = userLat; meta.lng = userLng;
  meta.startedAt = Date.now();
  meta.timerOn = true;
  _spSaveMeta(meta);
  const chk = document.getElementById('spTimerChk'); if(chk) chk.checked = true;
  _spRefreshModalLive();
  _spRefreshHomeCardExtras();
  showToast('📍 Lokasi parkir & timer diperbarui');
}
function spSaveMetaFromUi(){
  const meta = _spLoadMeta();
  meta.note = (document.getElementById('spNoteInput')?.value || '').trim().slice(0, 80);
  meta.tariff = Math.max(0, parseInt(document.getElementById('spTariffInput')?.value || '0', 10) || 0);
  _spSaveMeta(meta);
  _spRefreshHomeCardExtras();
  _spRefreshModalLive();
}
function spAppendPresetNote(txt){
  const el = document.getElementById('spNoteInput');
  if(!el) return;
  const cur = el.value.trim();
  el.value = cur ? (cur.includes(txt) ? cur : cur + ' · ' + txt) : txt;
  spSaveMetaFromUi();
}
function spToggleTimer(checked){
  const meta = _spLoadMeta();
  meta.timerOn = !!checked;
  if(checked && !meta.startedAt) meta.startedAt = Date.now();
  _spSaveMeta(meta);
  _spRefreshModalLive();
  _spRefreshHomeCardExtras();
}
function spSetTariff(val){
  const el = document.getElementById('spTariffInput');
  if(el) el.value = val;
  spSaveMetaFromUi();
}
function spHandlePhotoSelected(inp){
  const f = inp && inp.files && inp.files[0];
  if(!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 640;
      const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(img.width * scale));
      cv.height = Math.max(1, Math.round(img.height * scale));
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0, cv.width, cv.height);
      const dataUrl = cv.toDataURL('image/jpeg', 0.72);
      const meta = _spLoadMeta();
      meta.photo = dataUrl;
      _spSaveMeta(meta);
      _spRenderPhotoUi(dataUrl);
      _spRefreshHomeCardExtras();
      showToast('📸 Foto lokasi parkir tersimpan');
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(f);
  inp.value = '';
}
function spClearPhoto(){
  const meta = _spLoadMeta();
  meta.photo = '';
  _spSaveMeta(meta);
  _spRenderPhotoUi('');
  _spRefreshHomeCardExtras();
}
function _spRenderPhotoUi(dataUrl){
  const prev = document.getElementById('spPhotoPreview');
  const empty = document.getElementById('spPhotoEmpty');
  const delBtn = document.getElementById('spPhotoDelBtn');
  if(dataUrl){
    if(prev){ prev.src = dataUrl; prev.style.display = 'block'; }
    if(empty) empty.style.display = 'none';
    if(delBtn) delBtn.style.display = '';
  } else {
    if(prev){ prev.removeAttribute('src'); prev.style.display = 'none'; }
    if(empty) empty.style.display = 'block';
    if(delBtn) delBtn.style.display = 'none';
  }
}
function _spRefreshModalLive(){
  const parkedRaw = localStorage.getItem(PARKED_KEY);
  const parked = parkedRaw ? JSON.parse(parkedRaw) : null;
  const meta = _spLoadMeta();
  const distEl = document.getElementById('spDistBig');
  const brgEl = document.getElementById('spBearingSub');
  const addrEl = document.getElementById('spAddrSub');
  const arrowEl = document.getElementById('spCompassArrow');
  const elapEl = document.getElementById('spElapsedVal');
  const costEl = document.getElementById('spCostVal');

  if(!parked){
    if(distEl) distEl.textContent = 'Lokasi belum dipin';
    if(brgEl) brgEl.textContent = 'Ketuk "Pin Lokasi Sekarang" saat memarkir motor';
    if(addrEl) addrEl.textContent = '';
  } else {
    if(userLat != null && userLng != null && typeof haversine==='function'){
      const distM = haversine(userLat, userLng, parked.lat, parked.lng);
      const distStr = distM < 1000 ? `${Math.round(distM)} meter` : `${(distM/1000).toFixed(2)} km`;
      const brg = typeof _offlineBearing==='function' ? _offlineBearing(userLat, userLng, parked.lat, parked.lng) : 0;
      const rel = _spDeviceHeading != null ? (brg - _spDeviceHeading) : (userHeading != null ? (brg - userHeading) : brg);
      if(distEl) distEl.textContent = distStr + ' dari Anda';
      if(brgEl) brgEl.textContent = `Arah ${Math.round(brg)}° (${_spCompassLabel(brg)})${_spDeviceHeading!=null?' · Kompas aktif':''}`;
      if(arrowEl) arrowEl.style.transform = `rotate(${Math.round(rel)}deg)`;
    } else {
      if(distEl) distEl.textContent = `${parked.lat.toFixed(5)}, ${parked.lng.toFixed(5)}`;
      if(brgEl) brgEl.textContent = 'Menunggu sinyal GPS HP untuk jarak & arah';
    }
    const locAddr = document.getElementById('locAddr')?.textContent || '';
    if(addrEl) addrEl.textContent = meta.note ? `🏷️ ${meta.note}` : locAddr;
  }

  const startTs = meta.startedAt || (parked && parked.ts) || null;
  if(meta.timerOn !== false && startTs){
    const ms = Math.max(0, Date.now() - startTs);
    const tariff = meta.tariff != null ? meta.tariff : 2000;
    if(elapEl) elapEl.textContent = _spFormatElapsed(ms);
    if(costEl) costEl.textContent = 'Rp ' + _spCalcCost(ms, tariff).toLocaleString('id-ID');
  } else {
    if(elapEl) elapEl.textContent = 'Nonaktif';
    if(costEl) costEl.textContent = 'Rp 0';
  }
}
function _spRefreshHomeCardExtras(){
  const parkedRaw = localStorage.getItem(PARKED_KEY);
  const parked = parkedRaw ? JSON.parse(parkedRaw) : null;
  const meta = _spLoadMeta();
  const noteBadge = document.getElementById('locParkNoteBadge');
  const timerRow = document.getElementById('locParkTimerRow');
  const thumb = document.getElementById('locParkThumb');
  const distPill = document.getElementById('locSmartDistPill');

  if(noteBadge){
    if(meta.note){ noteBadge.textContent = '🏷️ ' + meta.note; noteBadge.style.display = 'block'; }
    else { noteBadge.style.display = 'none'; }
  }
  if(thumb){
    if(meta.photo){ thumb.src = meta.photo; thumb.style.display = 'block'; }
    else { thumb.style.display = 'none'; }
  }
  if(distPill){
    if(parked && userLat != null && userLng != null && typeof haversine==='function'){
      const d = haversine(userLat, userLng, parked.lat, parked.lng);
      distPill.textContent = d < 1000 ? `${Math.round(d)} m` : `${(d/1000).toFixed(1)} km`;
      distPill.style.display = 'inline-block';
    } else {
      distPill.style.display = 'none';
    }
  }
  if(timerRow){
    const startTs = meta.startedAt || (parked && parked.ts) || null;
    if(parked && meta.timerOn !== false && startTs){
      const ms = Math.max(0, Date.now() - startTs);
      const mins = Math.floor(ms / 60000);
      const dur = mins < 60 ? `${mins} mnt` : `${Math.floor(mins/60)}j ${mins%60}m`;
      const tariff = meta.tariff != null ? meta.tariff : 2000;
      const cost = _spCalcCost(ms, tariff);
      timerRow.textContent = `⏱️ ${dur}${cost > 0 ? ' · Est. Rp ' + cost.toLocaleString('id-ID') : ''}`;
      timerRow.style.display = 'block';
    } else {
      timerRow.style.display = 'none';
    }
  }
}
setInterval(_spRefreshHomeCardExtras, 30000);

// ══════════════════════════════════════════════════════════════════════════
// 3. IMPOR RUTE GPX & KML KE PETA NAVIGASI & TRIP PLANNER
// ══════════════════════════════════════════════════════════════════════════
let _riParsedRoute = null;

function openRouteImportModal(){
  _markFeatureDiscovered('route_import');
  openNpSheet('routeImportSheet');
}
async function handleRouteGpxKmlFile(inp){
  const file = inp && inp.files && inp.files[0];
  if(!file) return;
  try{
    const text = await file.text();
    const parsed = _parseRouteGpxKml(text, file.name);
    if(!parsed || parsed.coords.length < 2){
      throw new Error('Tidak ditemukan jalur koordinat (>= 2 titik) di dalam file');
    }
    _riParsedRoute = parsed;
    document.getElementById('riNameVal').textContent = parsed.name;
    document.getElementById('riDistVal').textContent = parsed.distKm.toFixed(1) + ' km';
    document.getElementById('riPtsVal').textContent = `${parsed.coords.length} titik · ${parsed.waypoints.length} wpt`;
    document.getElementById('riElevVal').textContent = parsed.hasElev ? `⬆️ ${Math.round(parsed.climb)}m · ⬇️ ${Math.round(parsed.descent)}m` : 'Otomatis saat muat';
    document.getElementById('riPreviewBox').style.display = 'block';
    showToast(`✅ Rute "${parsed.name}" terbaca (${parsed.distKm.toFixed(1)} km)`);
  }catch(e){
    showToast('⚠️ Gagal baca rute: ' + (e && e.message ? e.message : 'Format tidak valid'));
  }finally{
    if(inp) inp.value = '';
  }
}
function _parseRouteGpxKml(xmlText, fileName){
  const doc = new DOMParser().parseFromString(String(xmlText || ''), 'text/xml');
  if(!doc || doc.getElementsByTagName('parsererror').length) throw new Error('File XML GPX/KML tidak valid');
  const isKml = /\.kml$/i.test(fileName || '') || doc.getElementsByTagName('kml').length > 0;
  let routeName = (fileName || 'Rute Impor').replace(/\.(gpx|kml)$/i, '');
  const coords = [];
  const eles = [];
  const waypoints = [];

  if(isKml){
    const docName = doc.querySelector('Document > name, Folder > name');
    if(docName && docName.textContent.trim()) routeName = docName.textContent.trim();
    const placemarks = doc.getElementsByTagName('Placemark');
    for(let i = 0; i < placemarks.length; i++){
      const pm = placemarks[i];
      const nm = pm.querySelector('name')?.textContent?.trim() || ('Titik ' + (i + 1));
      const ls = pm.getElementsByTagName('LineString');
      for(let j = 0; j < ls.length; j++){
        const raw = ls[j].getElementsByTagName('coordinates')[0]?.textContent || '';
        raw.trim().split(/\s+/).forEach(tok => {
          const parts = tok.split(',').map(Number);
          if(parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])){
            coords.push([parts[0], parts[1]]);
            eles.push(parts.length >= 3 && Number.isFinite(parts[2]) ? parts[2] : null);
          }
        });
      }
      const pt = pm.getElementsByTagName('Point');
      for(let j = 0; j < pt.length; j++){
        const raw = pt[j].getElementsByTagName('coordinates')[0]?.textContent || '';
        const parts = raw.trim().split(',').map(Number);
        if(parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])){
          waypoints.push({ label: nm, lng: parts[0], lat: parts[1] });
        }
      }
    }
    if(coords.length < 2 && waypoints.length >= 2){
      waypoints.forEach(w => { coords.push([w.lng, w.lat]); eles.push(null); });
    }
  } else {
    const trkName = doc.querySelector('trk > name, rte > name, metadata > name');
    if(trkName && trkName.textContent.trim()) routeName = trkName.textContent.trim();
    let pts = doc.getElementsByTagName('trkpt');
    if(!pts.length) pts = doc.getElementsByTagName('rtept');
    for(let i = 0; i < pts.length; i++){
      const p = pts[i];
      const lat = Number(p.getAttribute('lat')), lon = Number(p.getAttribute('lon'));
      if(Number.isFinite(lat) && Number.isFinite(lon)){
        coords.push([lon, lat]);
        const eNode = p.getElementsByTagName('ele')[0];
        const eVal = eNode ? Number(eNode.textContent) : NaN;
        eles.push(Number.isFinite(eVal) ? eVal : null);
      }
    }
    const wpts = doc.getElementsByTagName('wpt');
    for(let i = 0; i < wpts.length; i++){
      const w = wpts[i];
      const lat = Number(w.getAttribute('lat')), lon = Number(w.getAttribute('lon'));
      if(Number.isFinite(lat) && Number.isFinite(lon)){
        const nm = w.getElementsByTagName('name')[0]?.textContent?.trim() || ('Waypoint ' + (i + 1));
        waypoints.push({ label: nm, lng: lon, lat });
      }
    }
    if(coords.length < 2 && waypoints.length >= 2){
      waypoints.forEach(w => { coords.push([w.lng, w.lat]); eles.push(null); });
    }
  }

  let distM = 0, climb = 0, descent = 0;
  let hasElev = eles.filter(x => x !== null).length >= Math.max(2, coords.length * 0.5);
  for(let i = 1; i < coords.length; i++){
    distM += haversine(coords[i-1][1], coords[i-1][0], coords[i][1], coords[i][0]);
    if(hasElev && eles[i] !== null && eles[i-1] !== null){
      const d = eles[i] - eles[i-1];
      if(d > 0.5) climb += d; else if(d < -0.5) descent += Math.abs(d);
    }
  }
  return { name: routeName, coords, eles, waypoints, distKm: distM / 1000, distM, hasElev, climb, descent };
}
function _riBuildTurnSteps(coords, distM, name){
  if(coords.length < 2) return [];
  const spMs = 38 / 3.6;
  const brg = (a, b) => typeof _offlineBearing==='function' ? _offlineBearing(a[1], a[0], b[1], b[0]) : 0;
  const steps = [];
  let accD = 0, prevB = brg(coords[0], coords[1]);
  let cur = { distance: 0, duration: 0, name: name || 'Jalur Impor', maneuver: { type:'depart', modifier:'straight', location: coords[0] }, instruction: 'Ikuti jalur impor' };
  const stride = Math.max(1, Math.floor(coords.length / 80));
  for(let i = stride; i < coords.length; i += stride){
    const prev = coords[Math.max(0, i - stride)], curr = coords[i];
    const segD = haversine(prev[1], prev[0], curr[1], curr[0]);
    accD += segD;
    const b = brg(prev, curr);
    const delta = ((b - prevB + 540) % 360) - 180;
    if(Math.abs(delta) >= 28 && cur.distance > 40){
      cur.duration = cur.distance / spMs;
      steps.push(cur);
      const t = typeof _offlineTurnText==='function' ? _offlineTurnText(delta) : { modifier: delta > 0 ? 'right' : 'left', text: delta > 0 ? 'Belok kanan' : 'Belok kiri' };
      cur = { distance: segD, duration: 0, name: name || '', maneuver: { type:'turn', modifier: t.modifier, location: prev }, instruction: t.text };
    } else {
      cur.distance += segD;
    }
    prevB = b;
  }
  cur.duration = cur.distance / spMs;
  steps.push(cur);
  steps.push({ distance: 0, duration: 0, name: '', maneuver: { type:'arrive', modifier:'straight', location: coords[coords.length - 1] }, instruction: 'Tiba di akhir jalur' });
  return steps;
}
function riLoadToMapNav(){
  if(!_riParsedRoute) return;
  const p = _riParsedRoute;
  closeNpSheet('routeImportSheet');
  closeTripPlanner();
  switchTab('navigasi', document.querySelectorAll('.tab')[2]);
  setTimeout(()=>{
    if(!mapInstance){ showToast('Peta belum siap'); return; }
    const simpCoords = (typeof simplifyPath==='function' && p.coords.length > 900) ? simplifyPath(p.coords, 900) : p.coords.slice();
    const endPt = simpCoords[simpCoords.length - 1];
    destLng = endPt[0]; destLat = endPt[1]; destLabel = p.name;
    if(destMarker) destMarker.remove();
    const el = document.createElement('div');
    el.innerHTML = `<svg width="32" height="40" viewBox="0 0 32 40" xmlns="http://www.w3.org/2000/svg"><path d="M16 0 C7.16 0 0 7.16 0 16 C0 28 16 40 16 40 C16 40 32 28 32 16 C32 7.16 24.84 0 16 0Z" fill="#ff3d3d"/><circle cx="16" cy="16" r="7" fill="white"/></svg>`;
    el.style.cssText = 'width:32px;height:40px;cursor:pointer';
    destMarker = new mapboxgl.Marker({ element:el, anchor:'bottom' }).setLngLat([destLng, destLat]).addTo(mapInstance);

    const durSec = Math.max(60, Math.round(p.distM / (38 / 3.6)));
    const steps = _riBuildTurnSteps(simpCoords, p.distM, p.name);
    allRoutes = [{ distance: p.distM, duration: durSec, geometry: { type:'LineString', coordinates: simpCoords }, legs: [{ distance: p.distM, duration: durSec, steps }], imported: true }];
    selectedRouteIdx = 0;

    document.getElementById('destName').textContent = p.name;
    document.getElementById('destPanel').style.display = 'flex';
    document.getElementById('routeBar').style.display = 'none';
    document.getElementById('mapPreviewBtn').style.display = 'flex';
    document.getElementById('destPanel').classList.add('compact');
    setDestPanelMinimized(false, false);

    applySelectedRoute(false);
    showToast(`🗺️ Track "${p.name}" dimuat ke peta (${p.distKm.toFixed(1)} km)`);
  }, 320);
}
function riSendToTripPlanner(){
  if(!_riParsedRoute) return;
  const p = _riParsedRoute;
  const pts = [];
  if(p.waypoints && p.waypoints.length >= 2){
    p.waypoints.slice(0, 8).forEach((w, idx) => pts.push({ label: w.label, lng: w.lng, lat: w.lat, isStart: idx === 0 }));
  } else {
    const count = Math.min(6, Math.max(2, Math.ceil(p.distKm / 18) + 1));
    for(let i = 0; i < count; i++){
      const idx = Math.min(p.coords.length - 1, Math.round((i / (count - 1)) * (p.coords.length - 1)));
      const c = p.coords[idx];
      const lbl = i === 0 ? `Start ${p.name}` : (i === count - 1 ? `Finish ${p.name}` : `Titik ${i} (${p.name})`);
      pts.push({ label: lbl, lng: c[0], lat: c[1], isStart: i === 0 });
    }
  }
  tpWaypoints = pts;
  tpLastPlan = null;
  closeNpSheet('routeImportSheet');
  switchTab('navigasi', document.querySelectorAll('.tab')[2]);
  setTimeout(()=>{ openTripPlanner(); showToast(`📍 ${pts.length} titik dari "${p.name}" dimuat ke Trip Planner`); }, 300);
}

_accelRefreshPintasanSub();
_spRefreshHomeCardExtras();

// ══════════════════════════════════════════════════════════════════════════
// 4. PANDUAN FITUR BARU & LOKASI UPDATE (ANTI BINGUNG USER)
// ══════════════════════════════════════════════════════════════════════════
const WHATS_NEW_REV = '20261220_1';
const WHATS_NEW_SEEN_KEY = 'gesits_whatsnew_seen_rev';
const WHATS_NEW_BANNER_DISMISSED_KEY = 'gesits_whatsnew_banner_dismissed';
const DISCOVERED_FEATS_KEY = 'gesits_discovered_features';

const WHATS_NEW_FEATURES = [
  {
    id: 'community_spots',
    tag: 'BARU',
    title: 'Bengkel & Spot Komunitas',
    locPath: 'Tab Navigasi › Menu › Bengkel & Spot Komunitas',
    desc: 'Tambahkan titik bengkel EV, bengkel umum, tambal ban, colokan cas, atau rest area yang langsung tersinkron ke semua rider lewat Firebase (wajib login Google).',
    spotlightSel: '#sideMoreBtn',
    tabIdx: 2,
    tabName: 'navigasi',
    openFn: () => {
      _markFeatureDiscovered('community_spots');
      switchTab('navigasi', document.querySelectorAll('.tab')[2]);
      setTimeout(() => { if(typeof openCommunitySpotsSheet === 'function') openCommunitySpotsSheet(); }, 220);
    }
  },
  {
    id: 'riding_audio_filter',
    tag: 'BARU',
    title: 'Speaker Bluetooth & Filter Notif Aman',
    locPath: 'Pintasan / Menu Navigasi › Atur Suara AVAS › Speaker Bluetooth',
    desc: 'Bungkam notif acak saat berkendara, sementara AVAS, panduan suara navigasi, dan nada singkat aplikasi whitelist tetap terdengar tanpa membacakan nama pengirim atau isi pesan.',
    spotlightSel: '#pintasanAvasRow',
    tabIdx: 0,
    tabName: 'home',
    openFn: () => {
      _markFeatureDiscovered('riding_audio_filter');
      if(typeof openAvasSheet === 'function') openAvasSheet();
      setTimeout(() => {
        const el = document.getElementById('raBtStatusPill') || document.getElementById('raWebOnlyHint');
        if(el){
          el.scrollIntoView({ behavior:'smooth', block:'center' });
          el.classList.remove('feat-spotlight');
          void el.offsetWidth;
          el.classList.add('feat-spotlight');
          setTimeout(() => el.classList.remove('feat-spotlight'), 2400);
        }
      }, 240);
    }
  },
  {
    id: 'motovlog_landscape',
    tag: 'PERBAIKAN',
    title: 'Mode Landscape Motovlog Cam',
    locPath: 'Menu Rekam Video › Pilih Orientasi Landscape',
    desc: 'Pilihan Landscape di dialog Motovlog Cam sekarang otomatis memutar layar perangkat dan menyesuaikan bar tombol bawah agar lebih lega saat merekam.',
    spotlightSel: '.aksi-btn[onclick="mvShowOrientationDialog()"]',
    tabIdx: 0,
    tabName: 'home',
    openFn: () => {
      _markFeatureDiscovered('motovlog_landscape');
      if(typeof mvShowOrientationDialog === 'function') mvShowOrientationDialog();
    }
  },
  {
    id: 'bg_nav_fix',
    tag: 'PERBAIKAN',
    title: 'Navigasi & AT+MAPS Tetap Jalan Saat Layar Mati',
    locPath: 'Tab Navigasi › Mulai Navigasi',
    desc: 'Posisi rider, jarak, dan instruksi belokan di aplikasi maupun yang dikirim ke AT+MAPS kini tetap bergerak dinamis meski layar HP dikunci.',
    spotlightSel: '#navQuickBtns',
    tabIdx: 2,
    tabName: 'navigasi',
    openFn: () => {
      _markFeatureDiscovered('bg_nav_fix');
      switchTab('navigasi', document.querySelectorAll('.tab')[2]);
    }
  },
  {
    id: 'touring_poster',
    tag: 'BARU',
    title: 'Poster Touring Selesai Berkendara',
    locPath: 'Tab Stats › Riwayat Perjalanan › Poster (atau Selesai Trip)',
    desc: 'Ubah riwayat perjalanan menjadi poster touring estetik dengan peta rute, jarak tempuh, durasi, stiker touring, dan tema siap bagikan.',
    spotlightSel: '#screen-stats button[onclick="openTripHistory()"]',
    tabIdx: 4,
    tabName: 'stats',
    openFn: () => {
      _markFeatureDiscovered('touring_poster');
      const hist = (typeof getTripHistory === 'function') ? getTripHistory() : [];
      if(hist.length && typeof openTouringPoster === 'function'){
        openTouringPoster(0);
      } else {
        switchTab('stats', document.querySelectorAll('.tab')[4]);
        if(typeof openTripHistory === 'function') openTripHistory();
      }
    }
  },
  {
    id: 'mid_adaptive',
    tag: 'BARU',
    title: 'Mode Adaptif Otomatis & Alert MID',
    locPath: 'Tab Akun › Pengaturan › Mode Adaptif Otomatis MID',
    desc: 'Layar MID otomatis menyorot info penting saat hujan, baterai kritis + SPKLU terdekat, tanjakan/suhu motor tinggi, atau alert Konvoi — serta sinkron otomatis mode navigasi & free ride.',
    spotlightSel: '.akun-card[onclick="openSettings()"]',
    tabIdx: 3,
    tabName: 'akun',
    openFn: () => {
      _markFeatureDiscovered('mid_adaptive');
      if(typeof openSettings === 'function') openSettings();
      setTimeout(() => {
        const row = document.getElementById('dashTogMidAdaptive')?.closest('.dash-toggle-row');
        if(row){
          row.scrollIntoView({ behavior:'smooth', block:'center' });
          row.classList.remove('feat-spotlight');
          void row.offsetWidth;
          row.classList.add('feat-spotlight');
          setTimeout(() => row.classList.remove('feat-spotlight'), 2400);
        }
      }, 220);
    }
  },
  {
    id: 'trip_planner_pro',
    tag: 'UPDATE',
    title: 'Trip Planner Cockpit & Ganti SPKLU',
    locPath: 'Tab Navigasi › Tombol Trip Planner',
    desc: 'Atur kapasitas baterai & margin cadangan langsung di planner, lihat grafik estimasi SOC per titik, pilih SPKLU alternatif di koridor, serta simpan/muat rute favorit.',
    spotlightSel: '#navQuickBtns button[onclick*="openTripPlanner"]',
    tabIdx: 2,
    tabName: 'navigasi',
    openFn: () => {
      _markFeatureDiscovered('trip_planner_pro');
      switchTab('navigasi', document.querySelectorAll('.tab')[2]);
      setTimeout(() => { if(typeof openTripPlanner === 'function') openTripPlanner(); }, 220);
    }
  },
  {
    id: 'konvoi_pro',
    tag: 'UPDATE',
    title: 'Konvoi Pro: Status Cepat & Fleet Battery',
    locPath: 'Tab Navigasi › Tombol Konvoi / Bar Konvoi',
    desc: 'Kirim status cepat satu ketukan (Mengecas, Tunggu, Hati-hati, Gas), pantau kartu Kesehatan Baterai Fleet, dan fokus otomatis ke leader atau rider SOC terendah.',
    spotlightSel: '#navQaKonvoiBtn',
    tabIdx: 2,
    tabName: 'navigasi',
    openFn: () => {
      _markFeatureDiscovered('konvoi_pro');
      switchTab('navigasi', document.querySelectorAll('.tab')[2]);
      setTimeout(() => { if(typeof openKonvoiSheet === 'function') openKonvoiSheet(); }, 220);
    }
  },
  {
    id: 'replay_pro',
    tag: 'UPDATE',
    title: 'Touring Replay Pro (Momen Puncak & Outro)',
    locPath: 'Tab Stats › Riwayat Perjalanan › Putar Replay',
    desc: 'Lompat ke titik top speed, daya puncak, regen maksimum, atau tikungan tajam lewat strip Momen Puncak, export rasio 1:1, lengkap dengan kartu penutup Touring Outro.',
    spotlightSel: '#screen-stats button[onclick="openTripHistory()"]',
    tabIdx: 4,
    tabName: 'stats',
    openFn: () => {
      _markFeatureDiscovered('replay_pro');
      const hist = (typeof getTripHistory === 'function') ? getTripHistory() : [];
      if(hist.length && typeof openTripReplay === 'function'){
        openTripReplay(0);
      } else {
        switchTab('stats', document.querySelectorAll('.tab')[4]);
        if(typeof openTripHistory === 'function') openTripHistory();
      }
    }
  },
  {
    id: 'sag_bms',
    tag: 'BARU',
    title: 'Analisis Voltage Sag & Benchmark Pack',
    locPath: 'Tab Diagnosis › Analisis Voltage Sag & Benchmark Pack',
    desc: 'Pantau drop tegangan pack saat tarikan gas tinggi (idle vs beban) lengkap dengan grade respons pack, selisih sel mV, dan perbandingan antar baterai.',
    spotlightSel: '#battSagBenchmarkCard',
    tabIdx: 1,
    tabName: 'diagnosis',
    openFn: () => {
      _markFeatureDiscovered('sag_bms');
      switchTab('diagnosis', document.querySelectorAll('.tab')[1]);
      setTimeout(() => {
        const el = document.getElementById('battSagBenchmarkCard');
        if(el){
          el.scrollIntoView({ behavior:'smooth', block:'center' });
          el.classList.remove('feat-spotlight');
          void el.offsetWidth;
          el.classList.add('feat-spotlight');
          setTimeout(() => el.classList.remove('feat-spotlight'), 2400);
        }
      }, 220);
    }
  }
];

function _getDiscoveredFeatures(){
  try{
    const arr = JSON.parse(localStorage.getItem(DISCOVERED_FEATS_KEY) || '[]');
    return new Set(Array.isArray(arr) ? arr : []);
  }catch(e){ return new Set(); }
}
function _markFeatureDiscovered(id){
  if(!id) return;
  const set = _getDiscoveredFeatures();
  if(!set.has(id)){
    set.add(id);
    try{ localStorage.setItem(DISCOVERED_FEATS_KEY, JSON.stringify([...set])); }catch(e){}
  }
  _syncFeatureDiscoveryUi();
}
function _currentWhatsNewStamp(){
  const vc = (typeof APP_VERSION_CODE !== 'undefined') ? APP_VERSION_CODE : '1';
  return `${vc}:${WHATS_NEW_REV}`;
}
function _syncFeatureDiscoveryUi(){
  const disc = _getDiscoveredFeatures();
  const unseenCount = WHATS_NEW_FEATURES.filter(f => !disc.has(f.id)).length;
  document.querySelectorAll('[data-feat-badge]').forEach(el => {
    const id = el.getAttribute('data-feat-badge');
    el.classList.toggle('is-seen', disc.has(id));
  });
  const countPill = document.getElementById('greetNewCountPill');
  if(countPill){
    countPill.textContent = unseenCount;
    countPill.classList.toggle('is-seen', unseenCount === 0);
  }
  const akunBadge = document.getElementById('akunWhatsNewBadge');
  if(akunBadge){
    akunBadge.textContent = unseenCount > 0 ? `${unseenCount} BARU` : '';
    akunBadge.classList.toggle('is-seen', unseenCount === 0);
  }
  const banner = document.getElementById('whatsNewHomeBanner');
  if(banner){
    const verEl = document.getElementById('wnBannerVer');
    if(verEl && typeof APP_VERSION !== 'undefined') verEl.textContent = APP_VERSION;
    const subEl = document.getElementById('wnBannerSub');
    if(subEl){
      subEl.textContent = unseenCount > 0
        ? `${unseenCount} fitur baru & pembaruan siap dicoba — ketuk lihat lokasinya`
        : 'Semua fitur update sudah dibuka · Ketuk untuk lihat panduan';
    }
    const dismissedFor = localStorage.getItem(WHATS_NEW_BANNER_DISMISSED_KEY);
    const shouldShow = unseenCount > 0 && dismissedFor !== _currentWhatsNewStamp();
    banner.classList.toggle('show', shouldShow);
  }
}
function dismissWhatsNewBanner(){
  try{ localStorage.setItem(WHATS_NEW_BANNER_DISMISSED_KEY, _currentWhatsNewStamp()); }catch(e){}
  _syncFeatureDiscoveryUi();
}
function markAllWhatsNewSeen(){
  const set = _getDiscoveredFeatures();
  WHATS_NEW_FEATURES.forEach(f => set.add(f.id));
  try{
    localStorage.setItem(DISCOVERED_FEATS_KEY, JSON.stringify([...set]));
    localStorage.setItem(WHATS_NEW_SEEN_KEY, _currentWhatsNewStamp());
    localStorage.setItem(WHATS_NEW_BANNER_DISMISSED_KEY, _currentWhatsNewStamp());
  }catch(e){}
  _syncFeatureDiscoveryUi();
  closeWhatsNewModal();
  showToast('✓ Semua info fitur baru ditandai sudah dibaca');
}
function openWhatsNewModal(){
  try{ localStorage.setItem(WHATS_NEW_SEEN_KEY, _currentWhatsNewStamp()); }catch(e){}
  const verPill = document.getElementById('wnVersionPill');
  if(verPill && typeof APP_VERSION !== 'undefined') verPill.textContent = 'v' + APP_VERSION;
  _renderWhatsNewList();
  openNpSheet('whatsNewSheet');
}
function closeWhatsNewModal(){
  closeNpSheet('whatsNewSheet');
  _syncFeatureDiscoveryUi();
}
function _renderWhatsNewList(){
  const wrap = document.getElementById('whatsNewList');
  if(!wrap) return;
  const disc = _getDiscoveredFeatures();
  wrap.innerHTML = WHATS_NEW_FEATURES.map(f => {
    const isSeen = disc.has(f.id);
    const isUpd = f.tag !== 'BARU';
    const tagBg = isUpd ? 'rgba(41,182,246,.16)' : 'rgba(var(--green-rgb),.18)';
    const tagCol = isUpd ? '#29b6f6' : 'var(--green)';
    return `<div class="whatsnew-card ${isUpd?'is-update':''}">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
        <div style="font-size:13px;font-weight:800;color:var(--text)">${escapeHtml(f.title)}</div>
        <span style="font-size:9px;font-weight:800;padding:2px 7px;border-radius:999px;background:${tagBg};color:${tagCol};flex-shrink:0">${isSeen ? 'SUDAH DIBUKA' : f.tag}</span>
      </div>
      <div class="whatsnew-loc-pill">📍 Lokasi: ${escapeHtml(f.locPath)}</div>
      <div style="font-size:11px;color:var(--muted);line-height:1.45">${escapeHtml(f.desc)}</div>
      <div style="display:flex;gap:8px;margin-top:2px">
        <button type="button" class="modal-btn primary" style="flex:1.3;min-height:42px;font-size:12px" onclick="wnLaunchFeature('${f.id}','open')">Buka Fitur ›</button>
        <button type="button" class="btn-std-sm" style="flex:0.9;min-height:42px;border-radius:10px;font-size:11.5px;font-weight:700" onclick="wnLaunchFeature('${f.id}','locate')">Tunjukkan Letaknya</button>
      </div>
    </div>`;
  }).join('');
}
function wnLaunchFeature(id, mode){
  const f = WHATS_NEW_FEATURES.find(x => x.id === id);
  if(!f) return;
  _markFeatureDiscovered(id);
  closeWhatsNewModal();
  if(mode === 'locate'){
    const tabs = document.querySelectorAll('.tab');
    if(f.tabName && tabs[f.tabIdx]) switchTab(f.tabName, tabs[f.tabIdx]);
    setTimeout(() => {
      const target = f.spotlightSel ? document.querySelector(f.spotlightSel) : null;
      if(target && typeof target.scrollIntoView === 'function'){
        target.scrollIntoView({ behavior:'smooth', block:'center' });
        target.classList.remove('feat-spotlight');
        void target.offsetWidth;
        target.classList.add('feat-spotlight');
        setTimeout(() => target.classList.remove('feat-spotlight'), 2400);
      }
      showToast('📍 Lokasi: ' + f.locPath);
    }, 220);
    return;
  }
  if(typeof f.openFn === 'function') f.openFn();
}
function _checkShowWhatsNewOnStartup(){
  _syncFeatureDiscoveryUi();
  try{
    const seenStamp = localStorage.getItem(WHATS_NEW_SEEN_KEY);
    if(seenStamp === _currentWhatsNewStamp()) return;
    setTimeout(() => {
      const wizOpen = document.getElementById('setupWizardSheet')?.classList.contains('show');
      const modalOpen = document.querySelector('.modal-overlay.show, .np-sheet-bg.show');
      if(!wizOpen && !modalOpen){
        openWhatsNewModal();
      }
    }, 1400);
  }catch(e){}
}
_checkShowWhatsNewOnStartup();

// ══════════════════════════════════════════════════════════════════════════
// 5. MODE HEAD-UNIT MOTOR (OPSIONAL — PIXEL 3 / DEDICATED DASHBOARD)
// ══════════════════════════════════════════════════════════════════════════
const HEAD_UNIT_PREFS_KEY = 'gesits_head_unit_prefs';
window._huCockpitDismissedThisRide = false;

const _HU_DEFAULT_CFG = {
  enabled: false,
  powerWake: true,
  powerSleep: true,
  keepScreenOn: true,
  autoBoot: true,
  autoCockpit: false,
  launcherEnabled: false,
  isPowerPlugged: false,
  canDrawOverlays: false,
  isDefaultLauncher: false
};

function _huLoadCfg(){
  let lsCfg = null;
  try{
    const raw = localStorage.getItem(HEAD_UNIT_PREFS_KEY);
    if(raw) lsCfg = JSON.parse(raw);
  }catch(e){}

  if(typeof Android !== 'undefined' && typeof Android.getHeadUnitConfig === 'function'){
    try{
      const nativeCfg = JSON.parse(Android.getHeadUnitConfig() || '{}');
      const merged = Object.assign({}, _HU_DEFAULT_CFG, lsCfg || {}, nativeCfg);
      // Jika native belum pernah di-enable namun backup restore punya enabled:true, sinkronkan ke native
      if(lsCfg && typeof lsCfg.enabled === 'boolean' && lsCfg.enabled !== nativeCfg.enabled && localStorage.getItem('gesits_hu_restored') === '1'){
        localStorage.removeItem('gesits_hu_restored');
        return _huPushToNative(Object.assign({}, _HU_DEFAULT_CFG, lsCfg));
      }
      return merged;
    }catch(e){}
  }
  return Object.assign({}, _HU_DEFAULT_CFG, lsCfg || {});
}

function _huPushToNative(cfg){
  const clean = {
    enabled: !!cfg.enabled,
    powerWake: cfg.powerWake !== false,
    powerSleep: cfg.powerSleep !== false,
    keepScreenOn: cfg.keepScreenOn !== false,
    autoBoot: cfg.autoBoot !== false,
    autoCockpit: !!cfg.autoCockpit,
    launcherEnabled: !!cfg.launcherEnabled
  };
  try{ localStorage.setItem(HEAD_UNIT_PREFS_KEY, JSON.stringify(clean)); }catch(e){}
  if(typeof Android !== 'undefined' && typeof Android.setHeadUnitConfig === 'function'){
    try{
      const res = JSON.parse(Android.setHeadUnitConfig(JSON.stringify(clean)) || '{}');
      return Object.assign({}, _HU_DEFAULT_CFG, clean, res);
    }catch(e){}
  }
  return Object.assign({}, _HU_DEFAULT_CFG, clean);
}

function huRefreshStatusUi(cfgOverride){
  const cfg = cfgOverride || _huLoadCfg();
  const on = !!cfg.enabled;
  if(document.body) document.body.classList.toggle('hu-thermal-mode', on);

  // Kartu ringkas di Tab Akun
  const akunCard = document.getElementById('akunHeadUnitCard');
  const akunPill = document.getElementById('akunHeadUnitPill');
  const akunSub  = document.getElementById('akunHeadUnitSub');
  if(akunCard) akunCard.classList.toggle('is-active', on);
  if(akunPill){
    akunPill.textContent = on ? 'AKTIF' : 'NONAKTIF';
    akunPill.className = 'hu-status-pill ' + (on ? 'on' : 'off');
  }
  if(akunSub){
    if(on){
      const parts = [];
      if(cfg.powerWake) parts.push('Auto-konek kontak');
      if(cfg.autoCockpit) parts.push('Kokpit OLED');
      if(cfg.isDefaultLauncher) parts.push('Launcher aktif');
      akunSub.textContent = parts.length ? parts.join(' · ') : 'Mode Head-Unit aktif';
    } else {
      akunSub.textContent = 'Opsional untuk Pixel 3 / HP khusus motor (default nonaktif)';
    }
  }

  // Modal Head-Unit Sheet
  const hdrBadge = document.getElementById('huHeaderBadge');
  if(hdrBadge){
    hdrBadge.textContent = on ? 'AKTIF' : 'NONAKTIF';
    hdrBadge.className = 'hu-status-pill ' + (on ? 'on' : 'off');
  }
  const webNotice = document.getElementById('huWebNotice');
  if(webNotice) webNotice.style.display = (typeof Android === 'undefined') ? 'block' : 'none';

  const setChk = (id, val) => { const el = document.getElementById(id); if(el) el.checked = !!val; };
  setChk('huEnabledChk', on);
  setChk('huPowerWakeChk', cfg.powerWake);
  setChk('huPowerSleepChk', cfg.powerSleep);
  setChk('huKeepScreenChk', cfg.keepScreenOn);
  setChk('huAutoBootChk', cfg.autoBoot);
  setChk('huAutoCockpitChk', cfg.autoCockpit);
  setChk('huLauncherChk', cfg.launcherEnabled);

  const optsWrap = document.getElementById('huOptionsWrap');
  if(optsWrap) optsWrap.classList.toggle('is-disabled', !on);

  const pEl = document.getElementById('huStatPower');
  if(pEl){
    pEl.textContent = (typeof Android === 'undefined') ? 'Web' : (cfg.isPowerPlugged ? 'TERCOLOK' : 'Baterai');
    pEl.style.color = cfg.isPowerPlugged ? 'var(--green)' : 'var(--muted)';
  }
  const oEl = document.getElementById('huStatOverlay');
  if(oEl){
    oEl.textContent = (typeof Android === 'undefined') ? 'N/A' : (cfg.canDrawOverlays ? 'IZIN OK' : 'PERLU IZIN');
    oEl.style.color = cfg.canDrawOverlays ? 'var(--green)' : 'var(--warning)';
  }
  const lEl = document.getElementById('huStatLauncher');
  if(lEl){
    lEl.textContent = (typeof Android === 'undefined') ? 'N/A'
      : (cfg.isDefaultLauncher ? 'DEFAULT' : (cfg.launcherEnabled ? 'SIAP DIPILIH' : 'Nonaktif'));
    lEl.style.color = cfg.isDefaultLauncher ? 'var(--green)' : (cfg.launcherEnabled ? '#29b6f6' : 'var(--muted)');
  }
}

function openHeadUnitModal(){
  _markFeatureDiscovered('head_unit');
  huRefreshStatusUi();
  openNpSheet('headUnitSheet');
}

function closeHeadUnitModal(){
  closeNpSheet('headUnitSheet');
}

function huSaveFromUi(){
  const prev = _huLoadCfg();
  const next = {
    enabled: !!document.getElementById('huEnabledChk')?.checked,
    powerWake: !!document.getElementById('huPowerWakeChk')?.checked,
    powerSleep: !!document.getElementById('huPowerSleepChk')?.checked,
    keepScreenOn: !!document.getElementById('huKeepScreenChk')?.checked,
    autoBoot: !!document.getElementById('huAutoBootChk')?.checked,
    autoCockpit: !!document.getElementById('huAutoCockpitChk')?.checked,
    launcherEnabled: !!document.getElementById('huLauncherChk')?.checked
  };
  const updated = _huPushToNative(next);
  huRefreshStatusUi(updated);

  if(updated.enabled !== prev.enabled){
    showToast(updated.enabled
      ? '🖥️ Mode Head-Unit Motor AKTIF'
      : '📱 Kembali ke mode aplikasi biasa');
  }
  if(updated.enabled && updated.launcherEnabled && !prev.launcherEnabled && !updated.isDefaultLauncher){
    showToast('🏠 Launcher GESITS diaktifkan — ketuk "Pilih Launcher Default" untuk menerapkannya');
  }
}

function huOpenOverlayPerm(){
  if(typeof Android !== 'undefined' && typeof Android.openOverlayPermissionSettings === 'function'){
    Android.openOverlayPermissionSettings();
  } else {
    showToast('Buka Pengaturan HP > Aplikasi > GESITS > Tampilkan di atas aplikasi lain');
  }
}

function huOpenHomeSettings(){
  const cfg = _huLoadCfg();
  if(!cfg.enabled){
    showToast('Aktifkan "Mode Head-Unit" terlebih dahulu');
    return;
  }
  if(!cfg.launcherEnabled){
    const chk = document.getElementById('huLauncherChk');
    if(chk) chk.checked = true;
    huSaveFromUi();
  }
  if(typeof Android !== 'undefined' && typeof Android.openHomeLauncherSettings === 'function'){
    Android.openHomeLauncherSettings();
  } else {
    showToast('Buka Pengaturan HP > Aplikasi default > Aplikasi layar utama');
  }
}

function huTestReconnectNow(){
  if(typeof window.onHeadUnitReconnectRequest === 'function') window.onHeadUnitReconnectRequest();
  if(typeof Android !== 'undefined' && typeof Android.triggerHeadUnitReconnectNow === 'function'){
    Android.triggerHeadUnitReconnectNow();
    showToast('🔄 Mencoba menyambung ke perangkat motor tersimpan…');
  } else {
    showToast('Menjalankan percobaan sambung perangkat tersimpan…');
  }
}

function huCopyAdb(elId){
  const el = document.getElementById(elId);
  const txt = el ? el.textContent.trim() : '';
  if(!txt) return;
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(txt).then(()=> showToast('📋 Perintah ADB disalin')).catch(()=> showToast('Salin manual perintah di kotak'));
  } else {
    showToast('Salin manual perintah di kotak');
  }
}

window.onHeadUnitReconnectRequest = function(){
  try{
    if(typeof IS_NATIVE_ANDROID !== 'undefined' && IS_NATIVE_ANDROID){
      const bmsMac = localStorage.getItem('bms_last_mac');
      if(bmsMac && typeof bmsData !== 'undefined' && !bmsData.connected && typeof Android !== 'undefined' && Android.bmsConnectMac){
        Android.bmsConnectMac(bmsMac);
      }
      const fdMac = localStorage.getItem('fardriver_last_mac');
      if(fdMac && typeof fardriverData !== 'undefined' && !fardriverData.connected && typeof Android !== 'undefined' && Android.fardriverConnectMac){
        Android.fardriverConnectMac(fdMac);
      }
    }
  }catch(e){}
};

let _huAutoSleepTimer = null;
let _huHadPrimaryMotorLink = false;

function _huIsMotorConnectedNow(){
  const bt = (typeof isConnected !== 'undefined' && !!isConnected);
  const fd = (typeof fardriverData !== 'undefined' && fardriverData && !!fardriverData.connected);
  if(bt || fd) return true;
  if(!_huHadPrimaryMotorLink && typeof esp32Data !== 'undefined' && esp32Data && esp32Data.connected){
    return true;
  }
  return false;
}

function _huCancelAutoSleep(){
  if(_huAutoSleepTimer){
    clearTimeout(_huAutoSleepTimer);
    _huAutoSleepTimer = null;
  }
}

function _huPerformAutoCloseAndSleep(reason){
  _huCancelAutoSleep();
  const cfg = _huLoadCfg();
  if(!cfg.enabled) return;
  if(_huIsMotorConnectedNow() && reason !== 'power_off') return;

  window._huCockpitDismissedThisRide = false;

  const overlay = document.getElementById('dashModeOverlay');
  const overlayVisible = (typeof dashModeActive !== 'undefined' && !!dashModeActive)
    || (overlay && getComputedStyle(overlay).display !== 'none');
  if(overlayVisible && typeof exitDashboardMode === 'function'){
    exitDashboardMode({ auto: true });
  }
  if(typeof releaseWakeLock === 'function'){
    try{ releaseWakeLock(); }catch(e){}
  }

  const shouldAllowSleep = cfg.powerSleep && (!cfg.isPowerPlugged || reason === 'power_off');
  if(shouldAllowSleep && typeof Android !== 'undefined'){
    try{
      if(typeof Android.sleepHeadUnitScreen === 'function') Android.sleepHeadUnitScreen();
      else if(typeof Android.allowScreenOff === 'function') Android.allowScreenOff();
    }catch(e){}
  }

  if(overlayVisible){
    showToast(shouldAllowSleep
      ? '🌙 Motor terputus — kokpit ditutup & layar siap tidur'
      : '🔌 Motor terputus — kokpit ditutup');
  } else if(reason === 'power_off'){
    showToast('🔌 Head-Unit: Kontak/USB OFF — layar siap tidur');
  }
  huRefreshStatusUi();
}

window.onHeadUnitPowerChange = function(plugged, trigger){
  const cfg = _huLoadCfg();
  if(!cfg.enabled) return;
  if(plugged){
    _huCancelAutoSleep();
    window._huCockpitDismissedThisRide = false;
    const label = trigger === 'boot' ? 'Boot selesai' : 'Kontak/USB ON';
    showToast(`⚡ Head-Unit: ${label} — menyambung motor…`);
    window.onHeadUnitReconnectRequest();
  } else {
    window._huCockpitDismissedThisRide = false;
    if(!_huIsMotorConnectedNow()){
      _huPerformAutoCloseAndSleep('power_off');
      return;
    }
    showToast('🔌 Head-Unit: Kontak/USB OFF — menunggu motor terputus…');
  }
  huRefreshStatusUi();
};

window.onHeadUnitConnectionEvent = function(connected, source){
  const cfg = _huLoadCfg();
  if(!cfg.enabled) return;
  if(connected){
    _huCancelAutoSleep();
    if(source !== 'esp32') _huHadPrimaryMotorLink = true;
    if(cfg.keepScreenOn && typeof Android !== 'undefined' && Android.wakeScreen){
      try{ Android.wakeScreen(); }catch(e){}
    }
    if(cfg.autoCockpit && !window._huCockpitDismissedThisRide && typeof enterDashboardMode === 'function'){
      setTimeout(()=>{
        if(!_huIsMotorConnectedNow()) return;
        const overlay = document.getElementById('dashModeOverlay');
        const already = overlay && getComputedStyle(overlay).display !== 'none';
        if(!already && !window._huCockpitDismissedThisRide){
          enterDashboardMode();
          showToast('🖥️ Mode Head-Unit: Kokpit OLED aktif');
        }
      }, 650);
    }
  } else {
    window._huCockpitDismissedThisRide = false;
    if(!_huIsMotorConnectedNow()){
      _huCancelAutoSleep();
      // Jeda singkat 2.2 dtk agar drop BT sesaat saat jalan tidak menutup kokpit,
      // lalu tutup kokpit & lepas pengunci layar otomatis bila motor benar-benar mati.
      const delayMs = source === 'manual' ? 200 : 2200;
      _huAutoSleepTimer = setTimeout(()=>{
        _huAutoSleepTimer = null;
        if(!_huIsMotorConnectedNow()){
          _huPerformAutoCloseAndSleep(source === 'manual' ? 'manual_disconnect' : 'disconnect');
        }
      }, delayMs);
    }
  }
  huRefreshStatusUi();
};

setTimeout(()=>{ try{ huRefreshStatusUi(); }catch(e){} }, 500);
if(typeof window.onNativePermissionsUpdated === 'function'){
  const _origPermUpd = window.onNativePermissionsUpdated;
  window.onNativePermissionsUpdated = function(){
    try{ _origPermUpd.apply(this, arguments); }catch(e){}
    try{ huRefreshStatusUi(); }catch(e){}
  };
}

