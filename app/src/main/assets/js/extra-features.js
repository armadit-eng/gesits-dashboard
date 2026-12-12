// ══════════════════════════════════════════════════════════════════════════
// 1. UJI AKSELERASI & DYNO TELEMETRY (0-30, 0-50, 0-60, 0-80, 0-100m)
// ══════════════════════════════════════════════════════════════════════════
const ACCEL_RUNS_KEY = 'gesits_accel_runs';
let _accelState = 'idle'; // 'idle' | 'armed' | 'running' | 'done'
let _accelStartPerf = 0;
let _accelLastSamplePerf = 0;
let _accelLastSpdMs = 0;
let _accelDistM = 0;
let _accelPeakSpd = 0;
let _accelPeakPower = 0;
let _accelPeakCurrent = 0;
let _accelSamples = []; // {t, v, w}
let _accelSplits = { s30: null, s50: null, s60: null, s80: null, d100: null, d100Spd: null };
let _accelRafId = null;
let _accelSelectedRunId = null;
let _accelZeroHoldSince = 0;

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
  const hasMotorSpd = !!(typeof isConnected!=='undefined' && isConnected && window._spdAt && (now - window._spdAt) < 4000 && typeof motoData!=='undefined' && Number.isFinite(Number(motoData.spd)));
  const hasGpsSpd = !!(typeof userSpeedKmh!=='undefined' && userSpeedKmh!=null && Number.isFinite(Number(userSpeedKmh)) && (now - (typeof userSpeedTs!=='undefined'?userSpeedTs:0)) < 5000);
  const spd = hasMotorSpd ? Math.max(0, Number(motoData.spd)) : (hasGpsSpd ? Math.max(0, Number(userSpeedKmh)) : 0);
  const vbat = typeof getEffVbat==='function' ? Number(getEffVbat() || 0) : 0;
  const ibatRaw = typeof getEffIbat==='function' ? Number(getEffIbat()) : NaN;
  const ibat = Number.isFinite(ibatRaw) ? Math.abs(ibatRaw) : 0;
  const powerW = (vbat > 10 && Number.isFinite(ibatRaw)) ? Math.round(vbat * ibat) : null;
  const src = hasMotorSpd ? 'BLE MOTOR' : (hasGpsSpd ? 'GPS LIVE' : 'MENUNGGU KONEKSI / GPS');
  return { spd, vbat, ibat, powerW, src, active: hasMotorSpd || hasGpsSpd };
}
function _accelRefreshPintasanSub(){
  const el = document.getElementById('pintasanAccelSub');
  if(!el) return;
  const runs = _accelLoadRuns();
  const best60 = runs.map(r=>r.s60).filter(v=>typeof v==='number'&&v>0).sort((a,b)=>a-b)[0];
  if(best60){
    el.textContent = `PB 0–60: ${best60.toFixed(2)} dtk · ${runs.length} rekaman`;
  } else {
    el.textContent = 'Timer 0–60 km/j, 100m & peak daya';
  }
}
function openAccelModal(){
  _markFeatureDiscovered('accel');
  openNpSheet('accelDynoSheet');
  _accelRenderSplitsUi();
  _accelRenderRunsList();
  _accelSyncHeaderTelemetry();
  _accelStartUiLoop();
}
function closeAccelModal(){
  closeNpSheet('accelDynoSheet');
  if(_accelState !== 'running'){
    _accelStopUiLoop();
  }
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
  const spdEl = document.getElementById('accelLiveSpd');
  const pwrEl = document.getElementById('accelLivePwr');
  const badgeEl = document.getElementById('accelStateBadge');
  const tmrEl = document.getElementById('accelTimerVal');
  const armBtn = document.getElementById('accelArmBtn');
  const finBtn = document.getElementById('accelFinishBtn');
  if(srcEl) srcEl.textContent = 'SUMBER: ' + t.src;
  if(spdEl) spdEl.textContent = Math.round(t.spd);
  if(pwrEl) pwrEl.textContent = t.powerW != null ? `${t.powerW} W (${t.ibat.toFixed(0)} A)` : '— W';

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
      armBtn.textContent = '⚡ Siapkan Start (Arm)';
    }
  }
  if(finBtn) finBtn.style.display = (_accelState === 'running') ? '' : 'none';
}
function accelArmToggle(){
  if(_accelState === 'armed'){
    _accelState = 'idle';
    _accelSyncHeaderTelemetry();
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
  showToast('🏁 Timer siap! Tarik gas untuk memulai pengukuran');
}
function _accelResetData(){
  _accelStartPerf = 0;
  _accelLastSamplePerf = 0;
  _accelLastSpdMs = 0;
  _accelDistM = 0;
  _accelPeakSpd = 0;
  _accelPeakPower = 0;
  _accelPeakCurrent = 0;
  _accelSamples = [];
  _accelSplits = { s30: null, s50: null, s60: null, s80: null, d100: null, d100Spd: null };
  _accelZeroHoldSince = 0;
}
function accelResetCurrent(){
  _accelState = 'idle';
  _accelSelectedRunId = null;
  _accelResetData();
  _accelRenderSplitsUi();
  _accelDrawChart([]);
  _accelSyncHeaderTelemetry();
}
function _accelOnTelemetryTick(spd, srcType){
  if(_accelState !== 'armed' && _accelState !== 'running') return;
  const tel = _accelGetLiveTelemetry();
  const useSpd = Number.isFinite(Number(spd)) ? Math.max(0, Number(spd)) : tel.spd;
  const nowPerf = performance.now();
  if(_accelState === 'armed'){
    if(useSpd >= 1.5){
      _accelState = 'running';
      _accelStartPerf = nowPerf;
      _accelLastSamplePerf = nowPerf;
      _accelLastSpdMs = 0;
      _accelDistM = 0;
      _accelSamples = [{ t: 0, v: useSpd, w: tel.powerW || 0 }];
      _accelProcessSample(useSpd, tel.powerW, tel.ibat, nowPerf);
      _accelSyncHeaderTelemetry(tel);
    }
    return;
  }
  _accelProcessSample(useSpd, tel.powerW, tel.ibat, nowPerf);
}
function _accelProcessSample(spdKmh, powerW, ibat, nowPerf){
  if(_accelState !== 'running') return;
  const dt = Math.max(0, (nowPerf - _accelLastSamplePerf) / 1000);
  const tSec = Math.max(0, (nowPerf - _accelStartPerf) / 1000);
  const spdMs = spdKmh / 3.6;
  const prevDist = _accelDistM;
  const prevSample = _accelSamples.length ? _accelSamples[_accelSamples.length - 1] : { t: 0, v: 0, w: 0 };

  if(dt > 0 && dt < 2.0){
    _accelDistM += ((_accelLastSpdMs + spdMs) * 0.5) * dt;
  }
  _accelLastSamplePerf = nowPerf;
  _accelLastSpdMs = spdMs;

  if(spdKmh > _accelPeakSpd) _accelPeakSpd = spdKmh;
  if(powerW != null && powerW > _accelPeakPower) _accelPeakPower = powerW;
  if(ibat > _accelPeakCurrent) _accelPeakCurrent = ibat;

  const interpTime = (targetKmh) => {
    if(spdKmh < targetKmh || prevSample.v >= targetKmh) return tSec;
    const span = spdKmh - prevSample.v;
    const frac = span > 0.01 ? (targetKmh - prevSample.v) / span : 1;
    return prevSample.t + frac * (tSec - prevSample.t);
  };
  if(_accelSplits.s30 === null && spdKmh >= 30) _accelSplits.s30 = interpTime(30);
  if(_accelSplits.s50 === null && spdKmh >= 50) _accelSplits.s50 = interpTime(50);
  if(_accelSplits.s60 === null && spdKmh >= 60) _accelSplits.s60 = interpTime(60);
  if(_accelSplits.s80 === null && spdKmh >= 80) _accelSplits.s80 = interpTime(80);
  if(_accelSplits.d100 === null && _accelDistM >= 100){
    const spanD = _accelDistM - prevDist;
    const fracD = spanD > 0.01 ? (100 - prevDist) / spanD : 1;
    _accelSplits.d100 = prevSample.t + fracD * (tSec - prevSample.t);
    _accelSplits.d100Spd = Math.round(spdKmh);
  }

  // Rekam titik kurva maksimal tiap ~120ms agar ringan namun halus
  if(!_accelSamples.length || (tSec - prevSample.t) >= 0.12){
    _accelSamples.push({ t: Number(tSec.toFixed(2)), v: Number(spdKmh.toFixed(1)), w: Math.round(powerW || 0) });
    if(document.getElementById('accelDynoSheet')?.classList.contains('show')){
      _accelRenderSplitsUi();
      _accelDrawChart(_accelSamples);
    }
  }

  // Auto-stop bila motor berhenti lagi setelah melewati 20 km/j atau durasi > 45 dtk
  if(_accelPeakSpd >= 20 && spdKmh < 2.5){
    if(!_accelZeroHoldSince) _accelZeroHoldSince = nowPerf;
    else if((nowPerf - _accelZeroHoldSince) > 1200) accelStopAndSave(true);
  } else {
    _accelZeroHoldSince = 0;
  }
  if(tSec >= 45){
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
  const run = {
    id: 'ac_' + Date.now(),
    ts: Date.now(),
    s30: _accelSplits.s30 ? Number(_accelSplits.s30.toFixed(2)) : null,
    s50: _accelSplits.s50 ? Number(_accelSplits.s50.toFixed(2)) : null,
    s60: _accelSplits.s60 ? Number(_accelSplits.s60.toFixed(2)) : null,
    s80: _accelSplits.s80 ? Number(_accelSplits.s80.toFixed(2)) : null,
    d100: _accelSplits.d100 ? Number(_accelSplits.d100.toFixed(2)) : null,
    d100Spd: _accelSplits.d100Spd || null,
    topSpd: Number(_accelPeakSpd.toFixed(1)),
    peakW: Math.round(_accelPeakPower || 0),
    peakA: Number((_accelPeakCurrent || 0).toFixed(1)),
    samples: _accelSamples.slice(0, 180)
  };
  const runs = _accelLoadRuns();
  runs.unshift(run);
  _accelSaveRuns(runs);
  _accelSelectedRunId = run.id;
  _accelRenderRunsList();
  _accelRefreshPintasanSub();
  showToast('🏆 Uji akselerasi tersimpan! Top ' + run.topSpd + ' km/j');
}
function _accelRenderSplitsUi(runObj){
  const r = runObj || {
    s30: _accelSplits.s30, s50: _accelSplits.s50, s60: _accelSplits.s60,
    s80: _accelSplits.s80, d100: _accelSplits.d100, d100Spd: _accelSplits.d100Spd,
    topSpd: _accelPeakSpd, peakW: _accelPeakPower
  };
  const fmt = (v) => (typeof v === 'number' && v > 0) ? v.toFixed(2) + ' dtk' : '—';
  const set = (id, val) => { const el = document.getElementById(id); if(el) el.textContent = val; };
  set('acSplit30', fmt(r.s30));
  set('acSplit50', fmt(r.s50));
  set('acSplit60', fmt(r.s60));
  set('acSplit80', fmt(r.s80));
  set('acSplit100m', r.d100 ? `${r.d100.toFixed(2)} dtk${r.d100Spd ? ' ('+r.d100Spd+' km/j)' : ''}` : '—');
  set('acPeakMeta', (r.topSpd > 0 || r.peakW > 0) ? `${r.peakW ? r.peakW+'W' : '—'} · ${Math.round(r.topSpd||0)} km/j` : '—');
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

  const padL = 28, padR = 10, padT = 12, padB = 18;
  const pw = Math.max(40, w - padL - padR), ph = Math.max(30, h - padT - padB);
  ctx.strokeStyle = light ? 'rgba(15,23,42,0.1)' : 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  for(let i = 0; i <= 3; i++){
    const y = padT + (ph * i / 3);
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
  const maxV = Math.max(60, ...samples.map(s => s.v || 0));
  const maxW = Math.max(1000, ...samples.map(s => s.w || 0));
  const xOf = (t) => padL + (t / maxT) * pw;
  const yV = (v) => padT + ph - (v / maxV) * ph;
  const yW = (p) => padT + ph - (p / maxW) * ph;

  ctx.fillStyle = light ? '#475569' : '#94a3b8';
  ctx.font = '600 9px Inter,sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(Math.round(maxV), padL - 4, padT + 6);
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
  // Speed curve (green fill + line)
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
  const pb60 = runs.map(r=>r.s60).filter(v=>typeof v==='number'&&v>0).sort((a,b)=>a-b)[0];
  if(pbEl) pbEl.textContent = pb60 ? `PB 0–60: ${pb60.toFixed(2)} dtk` : '';
  if(!runs.length){
    listEl.innerHTML = '<div style="font-size:11px;color:var(--muted)">Belum ada riwayat uji akselerasi.</div>';
    if(_accelState === 'idle') _accelDrawChart([]);
    return;
  }
  listEl.innerHTML = runs.map(r => {
    const active = _accelSelectedRunId === r.id;
    const dt = new Date(r.ts).toLocaleDateString('id-ID',{day:'numeric',month:'short'}) + ' ' + new Date(r.ts).toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit'});
    const s60Str = r.s60 ? `0–60: <b>${r.s60.toFixed(2)}s</b>` : (r.s50 ? `0–50: <b>${r.s50.toFixed(2)}s</b>` : `Top <b>${r.topSpd} km/j</b>`);
    return `<div class="accel-run-row ${active?'active':''}" onclick="accelSelectRun('${r.id}')">
      <div style="min-width:0;flex:1">
        <div style="font-size:11.5px;font-weight:700;color:var(--text)">${s60Str} · ${r.d100 ? r.d100.toFixed(2)+'s/100m' : r.topSpd+' km/j'}</div>
        <div style="font-size:10px;color:var(--muted)">${dt}${r.peakW ? ' · Peak '+r.peakW+'W' : ''}</div>
      </div>
      <button type="button" class="btn-std-sm" style="min-height:32px;color:var(--danger)" onclick="event.stopPropagation();accelDeleteRun('${r.id}')">Hapus</button>
    </div>`;
  }).join('');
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
}
function accelDeleteRun(id){
  const next = _accelLoadRuns().filter(x => x.id !== id);
  _accelSaveRuns(next);
  if(_accelSelectedRunId === id) _accelSelectedRunId = null;
  _accelRenderRunsList();
  _accelRefreshPintasanSub();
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
const WHATS_NEW_REV = '20261211_2';
const WHATS_NEW_SEEN_KEY = 'gesits_whatsnew_seen_rev';
const WHATS_NEW_BANNER_DISMISSED_KEY = 'gesits_whatsnew_banner_dismissed';
const DISCOVERED_FEATS_KEY = 'gesits_discovered_features';

const WHATS_NEW_FEATURES = [
  {
    id: 'head_unit',
    tag: 'BARU',
    title: 'Mode Head-Unit Motor (Opsional · Pixel 3)',
    locPath: 'Tab Akun › Aplikasi › Mode Head-Unit Motor',
    desc: 'Opsi khusus jika HP dipasang permanen di motor: auto nyala & konek saat charger kontak ON, auto sleep saat OFF, opsi Home Launcher, Kokpit OLED hitam, dan panduan ADB anti-panas Pixel 3.',
    spotlightSel: '#akunHeadUnitCard',
    tabIdx: 3,
    tabName: 'akun',
    openFn: () => openHeadUnitModal()
  },
  {
    id: 'accel',
    tag: 'BARU',
    title: 'Uji Akselerasi & Dyno (0–60 km/j)',
    locPath: 'Home › Pintasan  atau  Tab Akun › Kendaraan',
    desc: 'Ukur waktu 0–30, 0–50, 0–60, 0–80 km/j, 0–100 m, peak daya (Watt), kurva dyno real-time, serta rekor pribadi otomatis.',
    spotlightSel: '#pintasanAccelRow',
    tabIdx: 0,
    tabName: 'home',
    openFn: () => openAccelModal()
  },
  {
    id: 'smart_park',
    tag: 'BARU',
    title: 'Parkir Pintar (Foto, Lantai, Timer & Kompas)',
    locPath: 'Home › Kartu Lokasi Motor  atau  Tab Akun › Kendaraan',
    desc: 'Catat lantai/blok tiang parkir, simpan foto lokasi, pantau durasi & estimasi tarif per jam, serta arah kompas GPS menuju motor.',
    spotlightSel: '#homeSmartParkBtn',
    tabIdx: 0,
    tabName: 'home',
    openFn: () => openSmartParkModal()
  },
  {
    id: 'route_import',
    tag: 'BARU',
    title: 'Impor Rute Touring GPX & KML',
    locPath: 'Tab Navigasi › Menu ☰  atau  Trip Planner  atau  Home › Pintasan',
    desc: 'Muat file .gpx / .kml langsung ke peta lengkap dengan estimasi baterai & elevasi, atau kirim waypoint ke Trip Planner.',
    spotlightSel: '#pintasanRouteImportRow',
    tabIdx: 0,
    tabName: 'home',
    openFn: () => openRouteImportModal()
  },
  {
    id: 'map_pan',
    tag: 'UPDATE',
    title: 'Peta HP Bebas Geser Saat Navigasi',
    locPath: 'Tab Navigasi (Peta Utama)',
    desc: 'Sekarang peta HP tidak lagi menarik balik ke posisi rider saat digeser. Layar MID motor tetap mengunci rute rider secara real-time, dan tombol 🎯 di kanan bawah siap dipakai jika ingin kembali fokus ke motor.',
    spotlightSel: '#btnRecenterMap, .map-side-ctrl',
    tabIdx: 2,
    tabName: 'navigasi',
    openFn: () => { _markFeatureDiscovered('map_pan'); switchTab('navigasi', document.querySelectorAll('.tab')[2]); }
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

