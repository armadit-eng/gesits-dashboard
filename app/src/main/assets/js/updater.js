// ── SERVICE WORKER + UPDATE BANNER ──
// PENTING: SW ini didesain buat versi WEB (di-hosting di
// server/GitHub) — cek update tiap sw.js berubah di remote. Di app NATIVE
// (WebView file:///android_asset/), ini gak relevan sama sekali (update
// native jalan lewat rebuild APK, bukan hot-swap SW) dan JUSTRU BERISIKO
// nyimpen index.html versi lama di Cache Storage, bikin perubahan kode gak
// muncul walau APK udah di-rebuild+reinstall. Makanya di-skip total kalau
// IS_NATIVE_ANDROID.
let pendingSW = null;

if ('serviceWorker' in navigator && !IS_NATIVE_ANDROID) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
      .then(reg => {
        console.log('SW registered:', reg.scope);

        // Kalau pas register ternyata udah ada SW baru yang nunggu
        if (reg.waiting) showUpdateBanner(reg.waiting);

        // Setiap kali sw.js berubah di GitHub & user buka app lagi,
        // browser ketemu SW baru → event ini nyala
        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          if (!newWorker) return;
          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              showUpdateBanner(newWorker);
            }
          });
        });

        setTimeout(() => { try { reg.update(); } catch (e) {} }, 4000);
        document.addEventListener('visibilitychange', () => {
          if (!document.hidden && navigator.onLine) { try { reg.update(); } catch (e) {} }
        });
      })
      .catch(err => console.warn('SW failed:', err));

    // Setelah skipWaiting() dipanggil, SW baru take over → reload sekali otomatis
    let refreshed = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshed) return;
      refreshed = true;
      window.location.reload();
    });
  });
}

function showUpdateBanner(worker){
  pendingSW = worker;
  const el = document.getElementById('updateBanner');
  if (el) el.classList.add('show');
  if(!_updateToastShownThisSession){
    _updateToastShownThisSession = true;
    showPwaUpdatePrompt(false);
  }
  try{ updatePintasanUpdateSub(); updateNotifBadge(); }catch(e){}
}
function dismissUpdateBanner(){
  const el = document.getElementById('updateBanner');
  if (el) el.classList.remove('show');
  showToast('⏳ Update PWA ditunda. Ketuk Update Aplikasi di Home kapan saja.');
}
async function showPwaUpdatePrompt(force = true){
  try{
    if(!_nativeAppUpdate.latestVersion){
      const release = await fetchLatestGithubRelease(false);
      if(release){
        _nativeAppUpdate.latestVersion = release.tag;
        _nativeAppUpdate.notes = release.notes || '';
      }
    }
  }catch(e){}
  showUpdateDialog(force);
}
function applyUpdate(){
  if (pendingSW) pendingSW.postMessage({ type: 'SKIP_WAITING' });
  const el = document.getElementById('updateBanner');
  if (el) el.classList.remove('show');
}

// ── PWA INSTALL PROMPT ──
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  const btn = document.getElementById('installBtn');
  if (btn) btn.style.display = '';
});
async function installApp() {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  const { outcome } = await deferredInstallPrompt.userChoice;
  if (outcome === 'accepted') {
    document.getElementById('installBtn').style.display = 'none';
  }
  deferredInstallPrompt = null;
}
window.addEventListener('appinstalled', () => {
  const btn = document.getElementById('installBtn');
  if (btn) btn.style.display = 'none';
});

// ── SPLASH SCREEN: bel stasiun 8 nada (4 naik, 4 turun) + auto-hide ──
function playStationBell(){
  // FIX: AudioContext di Android WebView butuh user gesture.
  // Gunakan AudioTrack native via Java bridge agar langsung berbunyi saat splash.
  if(typeof Android !== 'undefined'){
    try{ Android.playChime(); }catch(e){}
    return;
  }
  try{
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if(!Ctx) return;
    const ctx = new Ctx();

    // Satu nada lonceng: sine + harmonik halus (biar berasa metalik, bukan tone polos) + gain envelope decay
    function chime(t, freq, vol, dur){
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(vol, t + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(t); osc.stop(t + dur + 0.05);

      // Harmonik oktaf di atas, lebih pelan — kasih karakter "lonceng" bukan organ
      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = 'sine';
      osc2.frequency.value = freq * 2;
      gain2.gain.setValueAtTime(0, t);
      gain2.gain.linearRampToValueAtTime(vol * 0.18, t + 0.02);
      gain2.gain.exponentialRampToValueAtTime(0.001, t + dur * 0.6);
      osc2.connect(gain2); gain2.connect(ctx.destination);
      osc2.start(t); osc2.stop(t + dur * 0.6 + 0.05);
    }

    const fire = () => {
      const t0 = ctx.currentTime;
      // Tangga nada pentatonik (do-re-mi-sol-la), dibuat 4 naik lalu 4 turun
      const up   = [523.25, 587.33, 659.25, 783.99];
      const down = [783.99, 659.25, 587.33, 523.25];
      const seq  = [...up, ...down];
      const step = 0.26;
      seq.forEach((freq, i) => {
        const vol = i < 4 ? 0.26 : 0.24;
        chime(t0 + i * step, freq, vol, 0.62);
      });
    };

    // Coba resume dulu (wajib di Android WebView & mobile browser)
    if(ctx.state === 'suspended'){
      ctx.resume().then(()=>{
        // Berhasil resume langsung: mainkan
        fire();
      }).catch(()=>{
        // Fallback: tunggu interaksi user pertama
        const resumeOnce = () => { ctx.resume().then(fire); document.removeEventListener('pointerdown', resumeOnce); };
        document.addEventListener('pointerdown', resumeOnce, { once: true });
      });
    } else {
      fire();
    }
  } catch(e) {}
}
playStationBell();

(function(){
  // hideSplash dipanggil saat semua JS sudah dimuat
  // Failsafe sudah ada di atas (5 detik hard timeout)
  if(window._forceSplash){
    const wait = Math.max(0, 2700 - (Date.now() - (window._splashShownAt||Date.now())));
    if(document.readyState === 'complete'){
      setTimeout(window._forceSplash, wait);
    } else {
      window.addEventListener('load', function(){ setTimeout(window._forceSplash, wait); });
    }
  }
})();

function updateSocBar(soc){
  const fill = document.getElementById('socBarFill');
  if(!fill) return;
  const pct = Math.max(0, Math.min(100, soc));
  fill.style.width = pct + '%';
  const color = pct <= 15 ? 'var(--danger)'
              : pct <= 30 ? 'var(--warning)'
              : pct <= 55 ? '#ffdd00'
              : 'var(--green)';
  fill.style.background = color;
  // Pulse animasi kalau kritis
  fill.style.boxShadow = pct <= 15 ? '0 0 6px var(--danger)' : pct <= 30 ? '0 0 4px var(--warning)' : 'none';
}

// ── CHARGING TIME ESTIMATE ──
function updateChargingEstimate(){
  const el  = document.getElementById('chargeEstRow');
  const txt = document.getElementById('chargeEstText');
  const el2  = document.getElementById('battChargeLine');
  const txt2 = document.getElementById('battChargeEst');
  const el3  = document.getElementById('chargeEstRow2');
  const txt3 = document.getElementById('chargeEstText2');
  const chargeOverlay = document.getElementById('heroChargeOverlay');
  // (battChargeLine/battChargeEst optional - nur wenn vorhanden)
  const effV = getEffVbat(), effI = getEffIbat(), effSocNow = getEffSoc();
  const isCharging = isConnected && motoData.spd <= 1 && effI > 0 && effV > 0;
  if(chargeOverlay) chargeOverlay.style.display = isCharging ? 'inline-flex' : 'none';
  if(!isCharging){
    if(el)  el.style.display  = 'none';
    if(el2) el2.style.display = 'none';
    if(el3) el3.style.display = 'none';
    return;
  }
  const powerW   = effV * effI;
  const socNow   = effSocNow || 0;
  const battWh   = getFullCapacityWh();
  const remainWh = (100 - socNow) / 100 * battWh;
  if(powerW < 1){
    if(el)  el.style.display  = 'none';
    if(el2) el2.style.display = 'none';
    if(el3) el3.style.display = 'none';
    return;
  }
  const hoursLeft = remainWh / powerW;
  const totalMin  = Math.round(hoursLeft * 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  const timeStr = h > 0 ? `${h}j ${m}m` : `${m}m`;
  const msg = socNow >= 100 ? `Penuh ✓` : `~${timeStr} lagi penuh · ${Math.round(powerW)}W`;
  if(el && txt){ txt.textContent = msg; el.style.display = 'flex'; }
  if(el2 && txt2){ txt2.textContent = msg; el2.style.display = 'flex'; }
  if(el3 && txt3){ txt3.textContent = msg; el3.style.display = 'flex'; }
}

// ── SMOOTH BEZIER (Catmull-Rom spline) ──
function plotSmoothLine(ctx, pts, tension=0.45){
  if(pts.length < 2) return;
  ctx.moveTo(pts[0].x, pts[0].y);
  for(let i=0; i<pts.length-1; i++){
    const p0 = pts[Math.max(0,i-1)];
    const p1 = pts[i];
    const p2 = pts[i+1];
    const p3 = pts[Math.min(pts.length-1,i+2)];
    const cp1x = p1.x + (p2.x - p0.x) * tension / 3;
    const cp1y = p1.y + (p2.y - p0.y) * tension / 3;
    const cp2x = p2.x - (p3.x - p1.x) * tension / 3;
    const cp2y = p2.y - (p3.y - p1.y) * tension / 3;
    ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
  }
}

// ── EXPORT TRIP HISTORY → CSV ──
function exportTripCsv(){
  const hist = getTripHistory();
  if(!hist.length){ alert('Belum ada data trip untuk diekspor.'); return; }
  const rows = [['Tanggal','Jarak (km)','Avg Speed (km/h)','Max Speed (km/h)','Energi (Wh)',
    'Efisiensi (Wh/km)','Regen (Wh)','Daya Maks (W)','Biaya (Rp)','Riding Score','Durasi (mnt)']];
  hist.forEach(t => {
    const durMinRaw = getTripDurationMin(t);
    const durMin = durMinRaw!=null ? Math.round(durMinRaw) : '';
    const _csvCost = calcTripCost(t.energyWh);
    const biaya  = t.costIDR ? Math.round(t.costIDR) : (_csvCost!=null ? Math.round(_csvCost) : '');
    rows.push([
      new Date(t.date).toLocaleString('id-ID'),
      t.distance.toFixed(2),
      t.avgSpeed.toFixed(1),
      t.maxSpeed.toFixed(1),
      t.energyWh.toFixed(1),
      t.efficiency ? t.efficiency.toFixed(2) : '',
      (t.regenWh&&t.regenWh.toFixed(1)) || '',
      (t.maxPowerW&&t.maxPowerW.toFixed(0)) || '',
      biaya,
      (t.ridingScore!=null?t.ridingScore:''),
      durMin
    ]);
  });
  const csv  = rows.map(r => r.map(v => `"${String(v).replace(/"/g,'\"')}"`) .join(',')).join('\n');
  const fname = `gesits_trips_${new Date().toISOString().slice(0,10)}.csv`;

  if(IS_NATIVE_ANDROID){
    try{ Android.exportFile(fname, csv, 'text/csv'); }
    catch(e){ showToast('Export gagal: '+e.message); }
    return;
  }

  const blob = new Blob([csv], {type:'text/csv'});
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = fname;
  a.click(); URL.revokeObjectURL(url);
}

// ── SMART ALERT BANNER ──
let _saActionCb = null;
// Cek apakah dua timestamp jatuh di HARI KALENDER yg beda (bukan cuma >24 jam)
// — trip yg dimulai jam 23:00 kemarin & sekarang jam 07:00 cuma beda 8 jam,
// tapi tetap "kemarin" secara kalender & lebih relevan buat pengingat ini.
function _isDifferentCalendarDay(ts1, ts2){
  const d1=new Date(ts1), d2=new Date(ts2);
  return d1.getFullYear()!==d2.getFullYear() || d1.getMonth()!==d2.getMonth() || d1.getDate()!==d2.getDate();
}

function updateSmartAlert(){
  const el     = document.getElementById('smartAlertBanner');
  const icon   = document.getElementById('saIcon');
  const msg    = document.getElementById('saMsg');
  const action = document.getElementById('saAction');
  if(!el) return;

  const soc  = (getEffSoc()!=null?getEffSoc():null);
  const temp = (getEffTbat()!=null?getEffTbat():null);
  const spd  = (motoData.spd!=null?motoData.spd:0);
  const isCharging = isConnected && spd <= 1 && (getEffIbat()||0) > 0;

  // Priority order: DTC → SOC kritis → SOC rendah → Suhu tinggi → Charging → Cuaca → clear
  let level='', ico='', text='', act='', cb=null;

  // Ambil active DTC count
  const dtcCount = (typeof activeDtcList !== 'undefined') ? Object.keys(activeDtcList||{}).length : 0;

  const ms = getMaintStatus();
  if(dtcCount > 0){
    level='sa-red'; ico='alert'; text=`${dtcCount} kode error aktif — periksa segera`; act='Lihat'; cb=()=>switchTab('diagnosis',document.querySelectorAll('.tab')[1]);
  } else if(ms && ms.status==='due'){
    level='sa-yellow'; ico='wrench'; text=`Servis terlewat ${Math.round((motoData.odo||0)-ms.lastOdo-ms.interval)} km — segera servis motor`; act='Lihat'; cb=openMaintenanceModal;
  } else if(soc !== null && soc < 15){
    level='sa-red'; ico='battery'; text=`Baterai kritis ${soc}% — segera cari SPKLU`; act='SPKLU'; cb=()=>{switchTab('navigasi',document.querySelectorAll('.tab')[2]);setTimeout(toggleChargingStations,300)};
  } else if(soc !== null && soc < 25 && !isCharging){
    level='sa-yellow'; ico='zap'; text=`Baterai ${soc}% — estimasi ${(document.getElementById('rangeVal')&&document.getElementById('rangeVal').textContent)||'—'} sisa`; act=''; cb=null;
  } else if(temp !== null && temp > 50){
    level='sa-red'; ico='thermometer'; text=`Suhu baterai tinggi: ${temp}°C — kurangi beban`; act=''; cb=null;
  } else if(temp !== null && temp > 42){
    level='sa-yellow'; ico='thermometer'; text=`Suhu baterai ${temp}°C — pantau terus`; act=''; cb=null;
  } else if(
    tripStartOdo !== null && !tripBaselineArmed && tripStartTime &&
    (motoData.spd||0) <= 1 && _isDifferentCalendarDay(tripStartTime, Date.now())
  ){
    // Trip masih nyambung dari hari sebelumnya (lupa reset) — kalau dibiarkan,
    // jarak/energi/Delta SOC hari ini bakal campur sama data kemarin, dan
    // kalau di antaranya sempat charging, itu ikut "ketutup" jadi kayak gak
    // pernah kejadian (persis kasus yg pernah dilaporkan). Cuma muncul pas
    // motor lagi diem (spd<=1) biar gak ganggu pas lagi jalan.
    const distSoFar = Math.max(0, motoData.odo - tripStartOdo);
    level='sa-blue'; ico='calendar';
    text = `Trip masih nyambung dari kemarin (${distSoFar.toFixed(1)} km) — reset dulu biar data hari ini gak campur`;
    act='Reset'; cb=openResetTripModal;
  } else if(isCharging && soc !== null && soc >= 95){
    level='sa-green'; ico='checkCircle'; text=`Baterai hampir penuh (${soc}%) — segera cabut`; act=''; cb=null;
  } else {
    el.style.display='none';
    el.className='smart-alert';
    return;
  }

  el.className = 'smart-alert ' + level;
  if(icon) icon.innerHTML = uiSvg(ico, 16);
  msg.textContent  = text;
  if(act){ action.textContent=act; action.style.display=''; _saActionCb=cb; }
  else    { action.style.display='none'; _saActionCb=null; }
  el.style.display = 'flex';
}
function handleAlertAction(){ if(_saActionCb) _saActionCb(); }

// ════════════════════════════════════════
// ── MAINTENANCE REMINDER ──
// ════════════════════════════════════════
function getMaintSettings(){
  return {
    lastOdo : parseFloat(localStorage.getItem('maint_last_odo')) || 0,
    interval: parseFloat(localStorage.getItem('maint_interval')) || 2000,
    history : JSON.parse(localStorage.getItem('maint_history') || '[]')
  };
}
function getMaintStatus(){
  const { lastOdo, interval } = getMaintSettings();
  const currentOdo = motoData.odo || 0;
  if(!lastOdo) return null;
  const nextOdo   = lastOdo + interval;
  const remaining = Math.max(0, nextOdo - currentOdo);
  const pct       = Math.min(1, (currentOdo - lastOdo) / interval);
  const status    = pct >= 1 ? 'due' : pct >= 0.85 ? 'warn' : 'ok';
  return { nextOdo, remaining: Math.round(remaining), pct, status, lastOdo, interval };
}
function updateMaintenanceCard(){
  const s = getMaintStatus();
  const card = document.getElementById('maintCard');
  if(!card) return;
  if(!s){ card.style.display='none'; return; }
  card.style.display='block';
  const fill  = document.getElementById('maintBarFill');
  const badge = document.getElementById('maintBadge');
  const rem   = document.getElementById('maintRemaining');
  const next  = document.getElementById('maintNextOdo');
  const sub   = document.getElementById('maintMenuSub');
  fill.style.width   = Math.round(s.pct*100)+'%';
  fill.className     = 'maint-bar-fill'+(s.status!=='ok'?' '+s.status:'');
  badge.className    = 'maint-badge'+(s.status!=='ok'?' '+s.status:'');
  badge.textContent  = s.status==='due'?'SEGERA':s.status==='warn'?'DEKAT':'OK';
  rem.textContent    = s.status==='due'?`${Math.round((motoData.odo||0)-s.lastOdo-s.interval)} km lewat`:`${s.remaining} km lagi`;
  next.textContent   = `ODO ${s.nextOdo.toLocaleString('id-ID')} km`;
  if(sub) sub.textContent = s.status==='due'?'Servis sudah terlewat!':`Berikutnya ODO ${s.nextOdo.toLocaleString('id-ID')} km`;
}
function openMaintenanceModal(){
  const { lastOdo, interval, history } = getMaintSettings();
  document.getElementById('maintLastOdoInput').value = lastOdo||'';
  document.getElementById('maintIntervalInput').value = interval||2000;
  document.getElementById('maintNoteInput').value = '';
  renderMaintHistory(history);
  updateMaintModalStatus();
  document.getElementById('maintModal').classList.add('show');
}
function updateMaintModalStatus(){
  const s  = getMaintStatus();
  const el = document.getElementById('maintModalStatus');
  if(!el) return;
  if(!s){ el.textContent='Masukkan ODO servis terakhir untuk mulai tracking.'; return; }
  const odoNow = (motoData.odo||0).toLocaleString('id-ID');
  if(s.status==='due') el.innerHTML=`Servis sudah terlewat ${Math.round((motoData.odo||0)-s.lastOdo-s.interval)} km! ODO sekarang: ${odoNow} km`;
  else if(s.status==='warn') el.innerHTML=`Servis dalam ${s.remaining} km lagi. ODO sekarang: ${odoNow} km`;
  else el.innerHTML=`Servis berikutnya ODO ${s.nextOdo.toLocaleString('id-ID')} km (${s.remaining} km lagi)`;
}
function saveMaintSettings(){
  const odo=parseFloat(document.getElementById('maintLastOdoInput').value);
  const interval=parseFloat(document.getElementById('maintIntervalInput').value)||2000;
  if(!odo||odo<0){ showToast('Masukkan ODO servis terakhir yang valid'); return; }
  localStorage.setItem('maint_last_odo', odo);
  localStorage.setItem('maint_interval', interval);
  showToast('Pengaturan servis disimpan');
  updateMaintenanceCard(); updateMaintModalStatus(); closeModal('maintModal');
}
function logServiceNow(){
  const odo  = parseFloat(document.getElementById('maintLastOdoInput').value)||motoData.odo||0;
  const note = document.getElementById('maintNoteInput').value.trim()||'Servis rutin';
  const hist = JSON.parse(localStorage.getItem('maint_history')||'[]');
  hist.unshift({ odo, date: new Date().toISOString(), note });
  if(hist.length>20) hist.pop();
  localStorage.setItem('maint_history', JSON.stringify(hist));
  localStorage.setItem('maint_last_odo', odo);
  showToast('Servis berhasil dicatat!');
  renderMaintHistory(hist); updateMaintModalStatus(); updateMaintenanceCard();
}
// ════════════════════════════════════════
// ── IDLE DRAIN ALERT ──
// ════════════════════════════════════════
let _idleAlertTimer  = null;
let _idleAlertFired  = false;
let _idleAlertActive = false;

function monitorIdleDrain(){
  const minIdle = parseFloat(localStorage.getItem('idle_alert_min'));
  if(!minIdle || minIdle <= 0) return; // feature disabled
  const isIdle = isConnected
    && (motoData.spd||0) <= 1
    && (getEffIbat()||0) < -0.3
    && (getEffVbat()||0) > 0;

  if(isIdle && !_idleAlertActive){
    _idleAlertActive = true;
    _idleAlertFired  = false;
    _idleAlertTimer  = setTimeout(()=>{
      if(!_idleAlertFired && _idleAlertActive){
        _idleAlertFired = true;
        const pwr = Math.abs(Math.round((motoData.pbat)||(getEffVbat() * getEffIbat())));
        notify('⚡ Konsumsi Idle Terdeteksi',
          `Motor diam ${minIdle} menit tapi mengonsumsi ~${pwr}W. Periksa apakah ada yang menyala.`);
        if(navigator.vibrate) navigator.vibrate([200,100,200,100,200]);
      }
    }, minIdle * 60000);
  } else if(!isIdle){
    _idleAlertActive = false;
    _idleAlertFired  = false;
    clearTimeout(_idleAlertTimer);
    _idleAlertTimer = null;
  }
}

// ════════════════════════════════════════
// ── WEEKLY GOAL ──
// ════════════════════════════════════════
function getWeekStart(){
  const d = new Date();
  const day = d.getDay();
  const diff = (day === 0 ? -6 : 1 - day);
  const monday = new Date(d);
  monday.setDate(d.getDate() + diff);
  monday.setHours(0,0,0,0);
  return monday;
}

function getWeeklyKm(){
  const hist  = getTripHistory();
  const start = getWeekStart();
  return hist
    .filter(t => new Date(t.date) >= start)
    .reduce((s,t) => s + (t.distance||0), 0);
}

function renderWeeklyGoal(){
  const goal    = parseFloat(localStorage.getItem('weekly_goal_km')) || 100;
  const actual  = getWeeklyKm();
  const pct     = Math.min(1, actual / goal);
  const done    = actual >= goal;

  const fillEl  = document.getElementById('goalBarFill');
  const pctEl   = document.getElementById('goalPct');
  const actEl   = document.getElementById('goalActual');
  const tgtEl   = document.getElementById('goalTarget');
  const tagEl   = document.getElementById('goalDoneTag');

  if(fillEl) { fillEl.style.width = Math.round(pct*100)+'%'; fillEl.className = 'goal-bar-fill'+(done?' done':''); }
  if(pctEl)  pctEl.textContent = Math.round(pct*100)+'%';
  if(actEl)  actEl.textContent = actual.toFixed(1);
  if(tgtEl)  tgtEl.textContent = goal;
  if(tagEl)  tagEl.style.display = done ? '' : 'none';
}

function openGoalEdit(){
  const cur = localStorage.getItem('weekly_goal_km') || '100';
  const val = prompt('Target jarak mingguan (km):', cur);
  if(val === null) return;
  const n = parseFloat(val);
  if(!n || n <= 0){ showToast('Target tidak valid'); return; }
  localStorage.setItem('weekly_goal_km', n);
  showToast(`🎯 Target diubah ke ${n} km/minggu`);
  renderWeeklyGoal();
}

// ════════════════════════════════════════
// ── WAKELOCK ──
// CATATAN PENTING soal AT+MAPS & background:
// Snapshot AT+MAPS diambil dari canvas MapLibre yg cuma render kalau
// WebView-nya aktif. Wake Lock API di sini HANYA mencegah layar mati
// otomatis krn idle timeout SELAGI halaman masih visible — ini BUKAN
// background service. Kalau user menekan tombol power / WebView
// benar2 di-suspend OS (mis. app displit ke background sungguhan,
// bukan cuma layar redup), stream tetap akan berhenti krn canvas
// tidak lagi di-render. Solusi penuh utk itu perlu Foreground Service
// asli di sisi Java/Android yg ambil screenshot map di luar WebView —
// di luar cakupan file JS ini. Kode di bawah cuma memperkuat bagian
// yg BISA dikontrol dari JS: retry otomatis kalau wakeLock kepotong
// OS di tengah jalan padahal motor masih jalan.
// ════════════════════════════════════════
let _wakeLock = null;
let _wakeLockShouldBeActive = false; // niat kita: apakah wakeLock SEHARUSNYA nyala saat ini

async function acquireWakeLock(){
  if(nativeScreenMayOff()){ _wakeLockShouldBeActive = false; return; }   // peta native: layar tidak perlu nyala
  _wakeLockShouldBeActive = true;
  if(!('wakeLock' in navigator)) return;
  if(_wakeLock) return;
  try{
    _wakeLock = await navigator.wakeLock.request('screen');
    _wakeLock.addEventListener('release', ()=>{
      _wakeLock=null;
      // Kalau kepotong OS padahal niat kita masih aktif (motor masih jalan
      // & halaman masih visible), coba minta lagi — ini yg sering kejadian
      // di beberapa OEM Android yg agresif soal power saving.
      if(_wakeLockShouldBeActive && document.visibilityState==='visible'){
        setTimeout(()=>{ if(_wakeLockShouldBeActive) acquireWakeLock(); }, 500);
      }
    });
  } catch(e){ /* not critical */ }
}

async function releaseWakeLock(){
  _wakeLockShouldBeActive = false;
  if(!_wakeLock) return;
  try{ await _wakeLock.release(); } catch(e){}
  _wakeLock = null;
}

// Re-acquire after tab becomes visible again
document.addEventListener('visibilitychange', ()=>{
  try{ if(typeof nativeMapSync==='function') nativeMapSync(); }catch(e){}
  if(document.visibilityState==='visible' && isConnected && (motoData.spd||0) > 0){
    acquireWakeLock();
  }
});

// ── Cleanup koneksi BLE saat halaman ditutup/dipindah ──
// Kalau tab/app ditutup paksa (swipe away, ganti app, browser crash) tanpa
// nge-disconnect GATT dulu, banyak modul BLE murahan (termasuk BMS Jikong
// ini) "lupa" kalau sesi sebelumnya udah putus di sisi HP — jadi dia masih
// nganggep dirinya "connected" ke central lama, nolak koneksi baru / berhenti
// advertise, sampai di-power-cycle manual. pagehide lebih reliable dari
// beforeunload buat kasus ini (jalan juga pas app di-suspend/di-swipe di
// Android, gak cuma pas benar2 nutup tab desktop).
window.addEventListener('pagehide', ()=>{
  try{ if(_bmsDevice && _bmsDevice.gatt && _bmsDevice.gatt.connected) _bmsDevice.gatt.disconnect(); }catch(e){}
  try{ if(_motorLeDevice && _motorLeDevice.gatt && _motorLeDevice.gatt.connected) _motorLeDevice.gatt.disconnect(); }catch(e){}
});

function updateWakeLock(){
  if(isConnected && (motoData.spd||0) > 1) acquireWakeLock();
  else releaseWakeLock();
}

// ══════════════════════════════════════════════════════════════════════
// ── MODE DASHBOARD ──
// HP ditanam permanen di dudukan motor (jadi speedometer digital), layar
// dipaksa landscape, layar gak boleh mati sendiri. Diaktifkan MANUAL lewat
// kartu "Mode Dashboard" di Akun > APLIKASI (bukan otomatis pas diputar ke
// landscape — biar gak ke-trigger gak sengaja pas HP cuma dipegang miring).
//
// Desain HUD-nya sengaja PAKAI ULANG abis-abisan fungsi gambar canvas yg
// sama kayak HUD Motovlog Cam (mvRoundRect/mvTxt/mvDrawScrollingText/
// mvDrawMiniRadar/mvDrawSparkline/mvAngDiff, dst) — bedanya di sini TANPA
// video kamera di belakangnya (background gelap polos) & TANPA indikator
// REC, murni buat dibaca live selama riding, bukan buat direkam.
//
// Soal ORIENTASI: screen.orientation.lock() dicoba dulu (jalan kalau
// browser/WebView-nya ngizinin), TAPI kebanyakan APK native dikunci
// portrait di level AndroidManifest — itu di luar jangkauan JS sama
// sekali, jadi lock() doang gak cukup buat build native. Makanya sebagai
// jaring pengaman, kalau abis dicoba viewport-nya TETAP kebaca portrait
// (window.innerWidth < innerHeight), kita "paksa landscape" murni pakai
// CSS transform:rotate(90deg) (class .force-rotate) — trik umum buat
// nampilin konten landscape penuh layar di container yg dikunci portrait.
const DASH_MODE_VARIANTS = ['horizon', 'fokus', 'ringkas', 'lengkap', 'mid_split'];
let dashModeActive  = false;
let dashModeVariant = (function(){
  try{
    const saved = localStorage.getItem('dashModeVariant_v2');
    if(saved && DASH_MODE_VARIANTS.indexOf(saved) !== -1) return saved;
  }catch(e){}
  return 'horizon';
})();
let dashModeCanvas = null, dashModeCtx = null, dashModeAnimId = null, dashModeLastTs = 0, dashModeLastSig = '', dashModeLastIdleTs = 0;

function _dashModeSig(){
  const v = DASH_MODE_VARIANTS.indexOf(dashModeVariant)!==-1 ? dashModeVariant : 'horizon';
  const spd = Math.max(0, Math.round(Number(motoData.spd||0)));
  const soc = (typeof getEffSoc==='function') ? getEffSoc() : null;
  const vb = (typeof getEffVbat==='function') ? getEffVbat() : null;
  const ib = (typeof getEffIbat==='function') ? getEffIbat() : null;
  const tm = (typeof getFreshTmot==='function') ? getFreshTmot() : null;
  const tb = (typeof getEffTbat==='function') ? getEffTbat() : null;
  const thr = (motoData && motoData.throttle!=null) ? Math.round(Number(motoData.throttle)) : '';
  const bt = (typeof isConnected!=='undefined' && isConnected) ? 1 : 0;
  const bms = (typeof bmsData!=='undefined' && bmsData && bmsData.connected) ? 1 : 0;
  const gps = (userLat!=null && userLng!=null) ? `${userLat.toFixed(4)},${userLng.toFixed(4)}` : '0';
  const hdg = Math.round(((userHeading||0)%360+360)%360);
  const trp = (typeof getTripKm==='function') ? getTripKm().toFixed(2) : '0';
  const rk = (typeof lastRangeKm==='number' && lastRangeKm>0) ? lastRangeKm.toFixed(0) : '';
  const nd = (typeof navActive!=='undefined' && navActive) ? 1 : 0;
  const ci = (typeof currentStepIdx!=='undefined') ? currentStepIdx : 0;
  const dm = motoData.driveMode!=null ? motoData.driveMode : '';
  const ps = motoData.parkState||'';
  const nowD = new Date();
  const clk = nowD.getHours()+':'+nowD.getMinutes();
  return `${v}|${spd}|${thr}|${bt}|${bms}|${soc!=null?Math.round(soc):''}|${vb!=null?vb.toFixed(1):''}|${ib!=null?ib.toFixed(0):''}|${tm!=null?Math.round(tm):''}|${tb!=null?Math.round(tb):''}|${gps}|${hdg}|${trp}|${rk}|${nd}|${ci}|${dm}|${ps}|${clk}|${_currentLocationName||''}`;
}

function enterDashboardMode(){
  if(dashModeActive) return;
  // Fitur lain yg juga full-screen/butuh HUD sendiri — hindari numpuk.
  if(typeof mvRecording!=='undefined' && mvRecording){
    showToast('⚠️ Tutup Motovlog Cam dulu sebelum masuk Mode Dashboard');
    return;
  }
  if(typeof _lockActive!=='undefined' && _lockActive){
    showToast('⚠️ Matikan Ride Lock dulu sebelum masuk Mode Dashboard');
    return;
  }
  dashModeActive = true;
  document.body.classList.add('dash-cockpit-open');

  // Horizon gak punya minimap — jangan jalankan WebGL MapLibre kedua di belakang layar
  if(dashModeVariant !== 'horizon') dashInitMiniMap();
  mvStartLocationPolling();
  if(!mvCanvasEl) mvCacheDom(); // pastikan mvNavTextEl/mvNavInstrEl/mvNavArrowEl ke-cache (dipakai fungsi gambar)
  dashModeCanvas = document.getElementById('dashModeCanvas');
  dashModeCtx    = dashModeCanvas.getContext('2d');

  document.getElementById('dashModeOverlay').style.display = 'block';
  updateDashModeToggleLabel();
  dashModeUpdateOrientation();

  try{ acquireWakeLock(); }catch(e){} // wajib nyala terus selama dipajang sbg dashboard

  try{
    if(screen.orientation && screen.orientation.lock){
      screen.orientation.lock('landscape').catch(function(){}).then(dashModeUpdateOrientation);
    }
  }catch(e){}
  window.addEventListener('resize', dashModeUpdateOrientation);
  window.addEventListener('orientationchange', dashModeUpdateOrientation);

  dashModeLastTs = 0;
  dashModeLastIdleTs = 0;
  dashModeLastSig = '';
  dashModeAnimId = requestAnimationFrame(dashModeFrame);
  try{ if(typeof nativeMapSync==='function') nativeMapSync(); }catch(e){}
}

function exitDashboardMode(opts){
  if(!dashModeActive) return;
  const autoExit = !!(opts && opts.auto);
  dashModeActive = false;
  document.body.classList.remove('dash-cockpit-open');
  dashModeLastSig = '';
  if(dashModeAnimId){ cancelAnimationFrame(dashModeAnimId); dashModeAnimId = null; }
  dashDestroyMiniMap();
  // Jangan matiin polling lokasi kalau Motovlog Cam kebetulan lagi kebuka
  // juga (dia butuh timer yg sama) — cek dulu sebelum stop.
  const mvScreenEl = document.getElementById('motovlogScreen');
  const mvScreenOpen = mvScreenEl && getComputedStyle(mvScreenEl).display !== 'none';
  if(!mvScreenOpen) mvStopLocationPolling();
  document.getElementById('dashModeOverlay').style.display = 'none';
  window.removeEventListener('resize', dashModeUpdateOrientation);
  window.removeEventListener('orientationchange', dashModeUpdateOrientation);

  try{ if(screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); }catch(e){}
  // Wake lock dikembaliin ke kondisi normal (nyala cuma kalau motor jalan),
  // atau langsung dilepas saat auto-exit karena motor mati/terputus.
  if(autoExit){
    try{ releaseWakeLock(); }catch(e){}
  } else {
    try{ updateWakeLock(); }catch(e){}
  }
  try{ if(typeof nativeMapSync==='function') nativeMapSync(); }catch(e){}
  if(!autoExit){
    window._huCockpitDismissedThisRide = true;
  }
}

function toggleDashModeVariant(){
  const idx = DASH_MODE_VARIANTS.indexOf(dashModeVariant);
  dashModeVariant = DASH_MODE_VARIANTS[(idx + 1) % DASH_MODE_VARIANTS.length];
  try{ localStorage.setItem('dashModeVariant_v2', dashModeVariant); }catch(e){}
  updateDashModeToggleLabel();
  if(dashModeActive){
    if(dashModeVariant === 'horizon'){
      dashDestroyMiniMap();
    } else {
      dashResizeMiniMapContainer();
      dashInitMiniMap();
      dashMiniMapLastTs = 0;
      if(dashMiniMap && dashMiniMapReady) dashSyncMiniMapRoute(true);
    }
    dashModeLastSig = '';
    dashModeLastIdleTs = 0;
  }
}
function updateDashModeToggleLabel(){
  const b = document.getElementById('dashModeToggleBtn');
  if(!b) return;
  const labels = { horizon:'HORIZON', fokus:'FOKUS', ringkas:'RINGKAS', lengkap:'LENGKAP', mid_split:'MID SPLIT' };
  b.textContent = labels[dashModeVariant] || 'HORIZON';
}

// Cek viewport SETELAH nyoba orientation.lock() — kalau device/WebView-nya
// gak beneran ngizinin rotasi (masih kebaca portrait: innerWidth<innerHeight),
// aktifin trik CSS rotate. Kalau ternyata beneran udah landscape (native
// support jalan / user rotate manual & OS-nya ngizinin), gak usah dipaksa.
function dashModeUpdateOrientation(){
  const overlay = document.getElementById('dashModeOverlay');
  if(!overlay) return;
  const stillPortrait = window.innerWidth < window.innerHeight;
  overlay.classList.toggle('force-rotate', stillPortrait);
}

function dashModeFrame(ts){
  if(!dashModeActive) return;
  const sig = _dashModeSig();
  const changed = sig !== dashModeLastSig;
  const moving = (Number(motoData.spd||0) > 0);
  const idleInterval = dashModeVariant === 'horizon' ? 1000 : (moving ? 160 : 350);
  const minInterval = changed ? 85 : idleInterval;
  if(dashModeLastTs === 0 || (ts - dashModeLastTs >= minInterval && (changed || ts - dashModeLastIdleTs >= idleInterval))){
    dashModeLastTs = ts;
    if(!changed) dashModeLastIdleTs = ts;
    dashModeLastSig = sig;
    try{
      dashModeDrawHUD(dashModeCtx);
    }catch(e){ console.error('dashModeDrawHUD error:', e); }
  }
  dashModeAnimId = requestAnimationFrame(dashModeFrame);
}

// Gambar HUD-nya — struktur & style SENGAJA nyontek abis mvDrawHUD (HUD
// Motovlog Cam) krn itu yg dianggap "keren" desainnya, tapi:
//  - Ganti label "GESITS CAMS" jadi "GESITS DASHBOARD" & hapus indikator REC
//    (di sini gak ada proses rekam sama sekali).
//  - Mode RINGKAS cuma nampilin yg paling penting buat sekilas dibaca sambil
//    jalan (kompas, speed besar, baterai, trip/odo, nama lokasi) — tanpa
//    panel daya/detail/mini-radar/nav supaya gak terlalu ramai buat dipasang
//    permanen. Mode LENGKAP nampilin semuanya persis kayak HUD Motovlog.
// ── MINIMAP TERSEMBUNYI (persis pola mvMiniMap di Motovlog Cam) ──
// Dulu di sini ada instance MapLibre FULL-SCREEN yg terus-terusan ngerender
// & di-pan/rotate tiap frame (dashModeInitMap/dashModeUpdateMap) buat jadi
// LATAR BELAKANG HUD. Ternyata boros (WebGL render penuh layar tiap 260ms
// gerak) padahal cuma buat efek visual doang, gak nambah info yg beneran
// kepake. Sekarang dibalik: peta beneran (live, ngikutin GPS+heading) cuma
// dipakai buat MINIMAP kecil di lingkaran kiri-bawah — instance-nya kecil
// (220x220) & disembunyikan di luar layar (bukan display:none, biar WebGL-
// nya tetap render), lalu canvas-nya di-drawImage ke lingkaran minimap.
// Kalau gagal init (offline/no key), otomatis fallback ke isian polos.
let dashMiniMap = null, dashMiniMapReady = false, dashMiniMapLastTs = 0, _dashMiniMapRouteMidStyle = null;

function dashResizeMiniMapContainer(){
  const el = document.getElementById('dashMiniMapContainer');
  if(!el) return;
  const isMidSplit = dashModeVariant === 'mid_split';
  const targetW = isMidSplit ? '560px' : '220px';
  const targetH = isMidSplit ? '500px' : '220px';
  if(el.style.width !== targetW || el.style.height !== targetH){
    el.style.width = targetW;
    el.style.height = targetH;
    if(dashMiniMap){
      try{ dashMiniMap.resize(); }catch(e){}
    }
  }
}

function dashInitMiniMap(){
  dashResizeMiniMapContainer();
  if(dashMiniMap || typeof mapboxgl === 'undefined') return;
  if(typeof canInitMap !== 'function' || !canInitMap()) return;
  try{
    const stName = currentStyle || 'day';
    dashMiniMap = new mapboxgl.Map({
      container:'dashMiniMapContainer',
      style:getMapStyle(stName),
      center:[userLng!=null?userLng:106.8456, userLat!=null?userLat:-6.2088],
      zoom:15.5,
      bearing:userHeading||0,
      pitch:0,
      interactive:false,
      attributionControl:false,
      preserveDrawingBuffer:true, // wajib biar canvas-nya bisa di-drawImage
      transformRequest:(url)=>({url})
    });
    dashMiniMap.on('load', ()=>{
      dashMiniMapReady=true;
      _dashMiniMapRouteMidStyle = null;
      if(typeof _applyDarkMapContrastAnd3D==='function') _applyDarkMapContrastAnd3D(dashMiniMap, { isNight:(currentStyle||'day')==='night', add3d:false, sky:false });
      dashSyncMiniMapRoute(true);
      dashModeLastSig = '';
    });
    dashMiniMap.on('idle', ()=>{
      if(dashModeActive && dashModeVariant === 'mid_split'){
        dashModeLastSig = '';
      }
    });
    if(typeof _attachVectorFallback==='function'){
      _attachVectorFallback(dashMiniMap, ()=>currentStyle||'day', ()=>{ dashMiniMapReady=true; _dashMiniMapRouteMidStyle=null; dashSyncMiniMapRoute(true); dashModeLastSig=''; });
    } else {
      dashMiniMap.on('error', e=>console.warn('dashMiniMap tile error (fallback ke isian polos):', (e&&e.error)||e));
    }
  }catch(e){
    console.warn('dashInitMiniMap gagal:', e);
    dashMiniMap=null; dashMiniMapReady=false;
  }
}

function dashDestroyMiniMap(){
  // Dimatikan pas keluar Mode Dashboard — jaga kuota tile & baterai/CPU.
  if(dashMiniMap){ try{ dashMiniMap.remove(); }catch(e){} }
  dashMiniMap=null; dashMiniMapReady=false; _dashMiniMapRouteMidStyle=null;
}

function dashSyncMiniMapRoute(forceRestyle){
  // Minimap HUD memakai GEOMETRI RUTE YANG SAMA dengan peta Navigasi utama.
  // Jadi tidak ada rute kedua yang dihitung khusus untuk HUD.
  if(!dashMiniMap || !dashMiniMapReady) return;
  const isMidSplit = dashModeVariant === 'mid_split';
  const hasRoute = !!(typeof routeCoords !== 'undefined' && routeCoords && routeCoords.length >= 2);
  try{
    const emptyFc = {type:'FeatureCollection',features:[]};
    if(!hasRoute){
      if(dashMiniMap.getSource('hud-route')) dashMiniMap.getSource('hud-route').setData(emptyFc);
      if(dashMiniMap.getSource('hud-dest')) dashMiniMap.getSource('hud-dest').setData(emptyFc);
      return;
    }
    const fc={type:'FeatureCollection',features:[{
      type:'Feature',
      properties:{},
      geometry:{type:'LineString',coordinates:routeCoords}
    }]};
    const destCoord = routeCoords[routeCoords.length - 1];
    const destFc = isMidSplit && destCoord && destCoord.length >= 2
      ? {type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Point',coordinates:[destCoord[0],destCoord[1]]}}]}
      : emptyFc;

    if(dashMiniMap.getSource('hud-route')){
      dashMiniMap.getSource('hud-route').setData(fc);
      if(dashMiniMap.getSource('hud-dest')) dashMiniMap.getSource('hud-dest').setData(destFc);
      if(forceRestyle || _dashMiniMapRouteMidStyle !== isMidSplit){
        _dashMiniMapRouteMidStyle = isMidSplit;
        const compactHud = (typeof _isCompactVectorRoadStyle==='function') ? _isCompactVectorRoadStyle(dashMiniMap) : false;
        const casingW = (isMidSplit && typeof _routeWidthExpr==='function') ? _routeWidthExpr(compactHud, 'casing') : (isMidSplit ? 12 : 7);
        const lineW = (isMidSplit && typeof _routeWidthExpr==='function') ? _routeWidthExpr(compactHud, 'route') : (isMidSplit ? 8.5 : 4.5);
        if(dashMiniMap.getLayer('hud-route-casing')){
          dashMiniMap.setPaintProperty('hud-route-casing','line-color', isMidSplit ? '#FFFFFF' : 'rgba(0,0,0,.70)');
          dashMiniMap.setPaintProperty('hud-route-casing','line-width', casingW);
        }
        if(dashMiniMap.getLayer('hud-route-line')){
          dashMiniMap.setPaintProperty('hud-route-line','line-color', isMidSplit ? '#2979FF' : '#00e676');
          dashMiniMap.setPaintProperty('hud-route-line','line-width', lineW);
          dashMiniMap.setPaintProperty('hud-route-line','line-opacity', isMidSplit ? 1 : 0.95);
        }
      }
    }else{
      const beforeId=(typeof _findRouteBeforeLabelId==='function') ? _findRouteBeforeLabelId(dashMiniMap) : undefined;
      _dashMiniMapRouteMidStyle = isMidSplit;
      const compactHud = (typeof _isCompactVectorRoadStyle==='function') ? _isCompactVectorRoadStyle(dashMiniMap) : false;
      const casingW = (isMidSplit && typeof _routeWidthExpr==='function') ? _routeWidthExpr(compactHud, 'casing') : (isMidSplit ? 12 : 7);
      const lineW = (isMidSplit && typeof _routeWidthExpr==='function') ? _routeWidthExpr(compactHud, 'route') : (isMidSplit ? 8.5 : 4.5);
      dashMiniMap.addSource('hud-route',{type:'geojson',data:fc});
      dashMiniMap.addLayer({
        id:'hud-route-casing', type:'line', source:'hud-route',
        layout:{'line-cap':'round','line-join':'round'},
        paint:{'line-color': isMidSplit ? '#FFFFFF' : 'rgba(0,0,0,.70)','line-width': casingW}
      }, beforeId);
      dashMiniMap.addLayer({
        id:'hud-route-line', type:'line', source:'hud-route',
        layout:{'line-cap':'round','line-join':'round'},
        paint:{'line-color': isMidSplit ? '#2979FF' : '#00e676','line-width': lineW,'line-opacity': isMidSplit ? 1 : 0.95}
      }, beforeId);
      dashMiniMap.addSource('hud-dest',{type:'geojson',data:destFc});
      dashMiniMap.addLayer({
        id:'hud-dest-dot', type:'circle', source:'hud-dest',
        paint:{'circle-radius':6.5,'circle-color':'#E53935','circle-stroke-width':2.5,'circle-stroke-color':'#FFFFFF'}
      }, beforeId);
    }
  }catch(e){ console.warn('dashSyncMiniMapRoute:',e); }
}

function dashUpdateMiniMap(heading){
  if(!dashMiniMap){ dashInitMiniMap(); return; }
  if(!dashMiniMapReady || userLat==null || userLng==null) return;
  dashSyncMiniMapRoute();
  const isMidSplit = dashModeVariant === 'mid_split';
  const now=Date.now();
  const throttleMs = isMidSplit ? 250 : 700;
  if(now-dashMiniMapLastTs<throttleMs) return; // throttle — jumpTo tiap frame bikin lag
  dashMiniMapLastTs=now;
  try{
    let zoom = navActive ? 16.7 : 15.5;
    let offY = 0;
    if(isMidSplit){
      if(typeof nativeMapZoom === 'function') zoom = nativeMapZoom();
      const navOn = !!(navActive || (typeof routeCoords!=='undefined' && routeCoords.length>=2 && typeof routeSteps!=='undefined' && routeSteps.length>0));
      const riderLow = (typeof RIDER_POS === 'undefined') ? true : (RIDER_POS === 'low');
      if(navOn && riderLow){
        const el = dashMiniMap.getContainer();
        const ch = (el && el.clientHeight) || 500;
        offY = Math.round(0.24 * ch);
      }
    }
    dashMiniMap.jumpTo({ center:[userLng,userLat], zoom, bearing:heading, offset:[0, offY] }); // heading-up
  }catch(e){}
}

// ── LATAR BELAKANG STATIS ala-peta ──
// Diminta: bukan peta hidup/dinamis (boros & gak efektif buat latar), tapi
// juga jangan polos gelap doang. Solusinya digambar SEKALI ke offscreen
// canvas (bukan tiap frame) sbg tekstur jalan/blok ala peta yg statis —
// gak nempel ke GPS/lokasi asli sama sekali, murni dekorasi & murah di CPU
// (tinggal drawImage tiap frame, gak ada perhitungan ulang path).
let dashStaticBg = null;
function dashBuildStaticBg(w,h){
  const c=document.createElement('canvas'); c.width=w; c.height=h;
  const g=c.getContext('2d');
  const cx=w*0.5, cy=h*0.46;
  // Deep cosmic observatory base
  const bg=g.createLinearGradient(0,0,0,h);
  bg.addColorStop(0,'#020510');
  bg.addColorStop(0.55,'#04091b');
  bg.addColorStop(1,'#02040c');
  g.fillStyle=bg; g.fillRect(0,0,w,h);

  // Subtle zenith nebula glow centered behind dial
  const neb=g.createRadialGradient(cx,cy,30,cx,cy,w*0.42);
  neb.addColorStop(0,'rgba(56,189,248,0.10)');
  neb.addColorStop(0.5,'rgba(99,102,241,0.06)');
  neb.addColorStop(1,'rgba(0,0,0,0)');
  g.fillStyle=neb; g.fillRect(0,0,w,h);

  // Faint astrolabe orbital rings & celestial meridian ticks
  g.save();
  g.strokeStyle='rgba(125,211,252,0.055)';
  g.lineWidth=1.1;
  [180,295,430,590].forEach((rr, idx)=>{
    g.beginPath();
    if(idx%2===1) g.setLineDash([4,8]); else g.setLineDash([]);
    g.arc(cx,cy,rr,0,Math.PI*2);
    g.stroke();
  });
  g.setLineDash([]);
  g.strokeStyle='rgba(129,140,248,0.045)';
  g.beginPath(); g.moveTo(0,cy); g.lineTo(w,cy); g.moveTo(cx,0); g.lineTo(cx,h); g.stroke();
  g.restore();

  // Deterministic quiet starfield (low alpha so HUD cards remain ultra crisp)
  let seed=42;
  const rnd=()=>{ seed=(seed*9301+49297)%233280; return seed/233280; };
  for(let i=0;i<95;i++){
    const sx=rnd()*w, sy=rnd()*h;
    const sr=0.6+rnd()*1.1;
    const sa=0.14+rnd()*0.28;
    g.fillStyle=i%5===0 ? `rgba(125,211,252,${sa})` : `rgba(241,245,249,${sa})`;
    g.beginPath(); g.arc(sx,sy,sr,0,Math.PI*2); g.fill();
  }

  // Strong vignette to isolate side panels and center dial
  const vg=g.createRadialGradient(cx,cy,140,cx,cy,820);
  vg.addColorStop(0,'rgba(0,0,0,0)');
  vg.addColorStop(0.7,'rgba(0,0,0,0.34)');
  vg.addColorStop(1,'rgba(0,0,0,0.76)');
  g.fillStyle=vg; g.fillRect(0,0,w,h);
  return c;
}

let dashHorizonBg = null;
function dashBuildHorizonBg(w,h){
  const c=document.createElement('canvas'); c.width=w; c.height=h;
  const g=c.getContext('2d');
  const cx=w*0.5, cy=h*0.43;

  // Deep-space night observatory sky -> cobalt twilight limb
  const sky=g.createLinearGradient(0,0,0,h*0.76);
  sky.addColorStop(0,'#02040e');
  sky.addColorStop(0.38,'#050c22');
  sky.addColorStop(0.68,'#0b1a40');
  sky.addColorStop(0.88,'#132e66');
  sky.addColorStop(1,'#1e4b8f');
  g.fillStyle=sky; g.fillRect(0,0,w,h);

  // Subtle galactic nebula core & aurora corona behind center dial
  const pulsarGlow=g.createRadialGradient(cx,h*0.56,28,cx,h*0.56,w*0.44);
  pulsarGlow.addColorStop(0,'rgba(56,189,248,0.24)');
  pulsarGlow.addColorStop(0.42,'rgba(99,102,241,0.14)');
  pulsarGlow.addColorStop(0.75,'rgba(30,58,138,0.08)');
  pulsarGlow.addColorStop(1,'rgba(0,0,0,0)');
  g.fillStyle=pulsarGlow; g.fillRect(0,0,w,h);

  // Diagonal faint Milky Way dust ribbon (kept low luminance)
  g.save();
  g.translate(cx, h*0.32);
  g.rotate(-0.24);
  const mw=g.createLinearGradient(0,-140,0,140);
  mw.addColorStop(0,'rgba(0,0,0,0)');
  mw.addColorStop(0.5,'rgba(125,211,252,0.065)');
  mw.addColorStop(1,'rgba(0,0,0,0)');
  g.fillStyle=mw;
  g.fillRect(-w*0.6,-140,w*1.2,280);
  g.restore();

  // Deterministic starfield, dimmed behind left/right telemetry readouts for high contrast
  let seed=137;
  const rnd=()=>{ seed=(seed*9301+49297)%233280; return seed/233280; };
  for(let i=0;i<155;i++){
    const sx=rnd()*w;
    const sy=rnd()*(h*0.66);
    if(sy < 68 && sx > 90 && sx < w-90) continue; // keep top status bar quiet
    const inLeftReadout = Math.hypot(sx-250, sy-345) < 135;
    const inRightReadout = Math.hypot(sx-1286, sy-345) < 135;
    const dimFactor = (inLeftReadout || inRightReadout) ? 0.24 : 1;
    const r=0.55+rnd()*1.15;
    const alpha=(0.18+rnd()*0.46)*dimFactor;
    const tint = i%7===0 ? `rgba(125,211,252,${alpha})` : (i%11===0 ? `rgba(196,181,253,${alpha})` : `rgba(248,250,252,${alpha})`);
    g.fillStyle=tint;
    g.beginPath(); g.arc(sx,sy,r,0,Math.PI*2); g.fill();
    // Occasional subtle 4-point star glint in clear sky zones
    if(i%29===0 && dimFactor===1 && sy > 76 && sy < h*0.54 && Math.abs(sx-cx) > 210){
      g.strokeStyle=`rgba(186,230,253,${alpha*0.7})`;
      g.lineWidth=0.9;
      g.beginPath();
      g.moveTo(sx-4.5,sy); g.lineTo(sx+4.5,sy);
      g.moveTo(sx,sy-4.5); g.lineTo(sx,sy+4.5);
      g.stroke();
    }
  }

  // Subtle astrolabe celestial coordinate rings behind central gauge
  g.save();
  g.strokeStyle='rgba(147,197,253,0.08)';
  g.lineWidth=1;
  g.setLineDash([3,9]);
  g.beginPath(); g.arc(cx,cy,215,0,Math.PI*2); g.stroke();
  g.beginPath(); g.arc(cx,cy,300,Math.PI*1.08,Math.PI*1.92); g.stroke();
  g.setLineDash([]);
  g.restore();

  // Gentle planetary horizon limb curve + atmospheric rim highlight
  g.save();
  g.beginPath();
  g.moveTo(0,h*0.72);
  g.quadraticCurveTo(cx,h*0.615,w,h*0.72);
  g.lineTo(w,h); g.lineTo(0,h); g.closePath();
  const planet=g.createLinearGradient(0,h*0.62,0,h);
  planet.addColorStop(0,'rgba(7,13,30,0.94)');
  planet.addColorStop(0.28,'#040814');
  planet.addColorStop(1,'#02040a');
  g.fillStyle=planet;
  g.fill();

  // Crisp cyan atmospheric horizon rim glow
  g.beginPath();
  g.moveTo(0,h*0.72);
  g.quadraticCurveTo(cx,h*0.615,w,h*0.72);
  const rimGrad=g.createLinearGradient(w*0.1,0,w*0.9,0);
  rimGrad.addColorStop(0,'rgba(56,189,248,0.03)');
  rimGrad.addColorStop(0.35,'rgba(56,189,248,0.22)');
  rimGrad.addColorStop(0.5,'rgba(165,243,252,0.34)');
  rimGrad.addColorStop(0.65,'rgba(56,189,248,0.22)');
  rimGrad.addColorStop(1,'rgba(56,189,248,0.03)');
  g.strokeStyle=rimGrad;
  g.lineWidth=1.8;
  g.stroke();
  g.restore();

  // Subtle orbital latitude lines across lower observatory deck
  g.strokeStyle='rgba(56,189,248,0.085)'; g.lineWidth=1.1;
  for(let i=0;i<5;i++){
    const yy=h*0.715+i*24;
    g.beginPath();
    g.moveTo(w*0.06,yy+8);
    g.quadraticCurveTo(cx,yy-12,w*0.94,yy+8);
    g.stroke();
  }

  // Dark contrast scrims behind left/right telemetry numbers so starlight digits stay 100% legible
  [250, 1286].forEach(rx=>{
    const sc=g.createRadialGradient(rx,350,24,rx,350,140);
    sc.addColorStop(0,'rgba(2,5,16,0.58)');
    sc.addColorStop(1,'rgba(2,5,16,0)');
    g.fillStyle=sc; g.fillRect(rx-150,200,300,300);
  });

  // Edge vignette for crisp telemetry framing
  const vg=g.createRadialGradient(cx,h*0.45,190,cx,h*0.5,850);
  vg.addColorStop(0,'rgba(0,0,0,0)');
  vg.addColorStop(0.72,'rgba(0,0,0,0.28)');
  vg.addColorStop(1,'rgba(0,0,0,0.72)');
  g.fillStyle=vg; g.fillRect(0,0,w,h);
  return c;
}

function dashRoundRect(ctx,x,y,w,h,r){
  r=Math.min(r,w/2,h/2);
  ctx.beginPath();
  ctx.moveTo(x+r,y);
  ctx.arcTo(x+w,y,x+w,y+h,r);
  ctx.arcTo(x+w,y+h,x,y+h,r);
  ctx.arcTo(x,y+h,x,y,r);
  ctx.arcTo(x,y,x+w,y,r);
  ctx.closePath();
}
function dashPanel(ctx,x,y,w,h,accent='rgba(0,230,118,.55)',fill='rgba(2,9,14,.70)',r=18){
  ctx.save();
  dashRoundRect(ctx,x,y,w,h,r);
  ctx.fillStyle=fill; ctx.fill();
  ctx.strokeStyle='rgba(255,255,255,.14)'; ctx.lineWidth=1; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(x+1,y+1); ctx.lineTo(x+Math.min(90,w*.32),y+1);
  ctx.strokeStyle=accent; ctx.lineWidth=2; ctx.stroke();
  ctx.restore();
}
function dashText(ctx,t,x,y,size,color='#fff',weight=700,align='left'){
  ctx.save();
  ctx.font=`${weight} ${size}px Inter,Arial,sans-serif`;
  ctx.fillStyle=color; ctx.textAlign=align; ctx.textBaseline='alphabetic';
  ctx.fillText(String(t),x,y); ctx.restore();
}
function dashMono(ctx,t,x,y,size,color='#fff',weight=800,align='left'){
  ctx.save();
  ctx.font=`${weight} ${size}px Rajdhani,Arial,sans-serif`;
  ctx.fillStyle=color; ctx.textAlign=align; ctx.textBaseline='alphabetic';
  ctx.fillText(String(t),x,y); ctx.restore();
}
function dashLine(ctx,x1,y1,x2,y2,color='rgba(255,255,255,.13)',lw=1){
  ctx.save();ctx.strokeStyle=color;ctx.lineWidth=lw;
  ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();ctx.restore();
}

// Versi "baca-only" dari updateStepDisplay() — dipakai khusus buat gambar
// instruksi belok di Mode Dashboard. Sengaja gak dibikin manggil
// updateStepDisplay() langsung karena itu ada efek samping (advance step,
// voice/TTS, playNavVoiceOnESP32) yg jalannya udah di-drive sama loop nav
// utama; di sini kita cuma butuh BACA state rute yg lagi jalan buat digambar.
function dashModeNavInfo(){
  if(typeof routeSteps==='undefined' || !routeSteps.length || typeof currentStepIdx==='undefined') return null;

  // HUD harus selalu menampilkan maneuver berikutnya yang benar-benar
  // bermakna. Jangan berhenti di step "depart" walaupun titik start-nya
  // sedikit bergeser dari GPS aktual.
  let idx=Math.max(0,currentStepIdx);
  while(idx < routeSteps.length-1 &&
        String(routeSteps[idx]?.maneuver?.type||'').toLowerCase()==='depart') idx++;

  const step = routeSteps[idx];
  if(!step || !step.maneuver) return null;
  const mc = step.maneuver.location || (step.geometry?.coordinates?.[0] || null);
  const dist = (userLat!=null && userLng!=null && mc && mc.length>=2) ? navStepDist(idx) : (step.distance||0);
  const distStr = dist>=1000 ? (dist/1000).toFixed(1)+' km' : Math.max(0,Math.round(dist))+' m';
  const streetName = roadNameForStep(step) || '';
  return {
    distStr,
    instr: maneuverActionID(step),
    streetName,
    type: (step.maneuver.type||'').toLowerCase(),
    modifier: (step.maneuver.modifier||'').toLowerCase(),
    stepIndex: idx
  };
}
// Ikon panah arah belok buat instruksi navigasi di Mode Dashboard.
function dashModeNavArrow(ctx,x,y,nav,C){
  let rot=0;
  if(nav.modifier.includes('uturn')) rot=180;
  else if(nav.modifier.includes('sharp left')) rot=-75;
  else if(nav.modifier.includes('slight left')) rot=-25;
  else if(nav.modifier.includes('left')) rot=-45;
  else if(nav.modifier.includes('sharp right')) rot=75;
  else if(nav.modifier.includes('slight right')) rot=25;
  else if(nav.modifier.includes('right')) rot=45;
  const color = nav.type==='arrive' ? '#ffd740' : C.green;
  ctx.save();ctx.translate(x,y);ctx.rotate(rot*Math.PI/180);
  ctx.strokeStyle=color;ctx.lineWidth=7;ctx.lineCap='round';ctx.lineJoin='round';
  ctx.beginPath();ctx.moveTo(0,17);ctx.lineTo(0,-17);ctx.moveTo(-13,-4);ctx.lineTo(0,-17);ctx.lineTo(13,-4);ctx.stroke();
  ctx.restore();
}

function dashModeDrawEnergyFlow(ctx, x, y, width, powerW, ibat, spd, C){
  // Energy Flow compact: titik bergerak mengikuti arah energi.
  // Konvensi data aplikasi: powerW < 0 = konsumsi baterai; powerW > 0 saat
  // bergerak = regen. Saat diam + power positif dianggap charging.
  const p=Number(powerW);
  const moving=Number(spd||0)>1;
  let dir=0, label='IDLE', sub='Tidak ada aliran';
  if(Number.isFinite(p) && Math.abs(p)>=8){
    if(p<0){ dir=1; label='KONSUMSI'; sub=Math.round(Math.abs(p))+' W'; }
    else if(moving){ dir=-1; label='REGEN'; sub=Math.round(Math.abs(p))+' W'; }
    else { dir=-1; label='CHARGING'; sub=Math.round(Math.abs(p))+' W'; }
  }
  const green=C.green, muted=C.muted, white=C.white;
  const bg='rgba(3,12,17,.62)';
  const h=54, r=14;
  ctx.save();
  ctx.fillStyle=bg; ctx.strokeStyle='rgba(0,230,118,.20)'; ctx.lineWidth=1;
  mvRoundRect(ctx,x,y,width,h,r); ctx.fill(); ctx.stroke();

  // Header kecil.
  ctx.font='900 8px Inter,Arial,sans-serif'; ctx.fillStyle=green; ctx.textAlign='left'; ctx.textBaseline='alphabetic';
  ctx.fillText('ENERGY FLOW',x+14,y+16);
  ctx.font='900 10px Rajdhani,Inter,Arial,sans-serif'; ctx.fillStyle=label==='REGEN'?C.cyan:(label==='KONSUMSI'?green:C.muted);
  ctx.textAlign='right'; ctx.fillText(sub,x+width-14,y+16);

  const cy=y+34;
  const bx1=x+68, bx2=x+width/2, bx3=x+width-68;
  // Jalur utama.
  ctx.strokeStyle='rgba(141,169,189,.35)'; ctx.lineWidth=1.5; ctx.lineCap='round';
  ctx.beginPath(); ctx.moveTo(bx1+18,cy); ctx.lineTo(bx2-18,cy); ctx.moveTo(bx2+18,cy); ctx.lineTo(bx3-18,cy); ctx.stroke();
  // Node.
  [bx1,bx2,bx3].forEach((nx,i)=>{
    ctx.beginPath(); ctx.arc(nx,cy,9,0,Math.PI*2); ctx.fillStyle='rgba(3,12,17,.95)'; ctx.fill();
    ctx.strokeStyle=i===1?C.cyan:green; ctx.lineWidth=1.5; ctx.stroke();
  });
  // Arah panah.
  const arrow=(a,b)=>{ctx.strokeStyle=green;ctx.lineWidth=1.8;ctx.beginPath();ctx.moveTo(a,cy);ctx.lineTo(b,cy);ctx.stroke();ctx.beginPath();ctx.moveTo(b-5,cy-4);ctx.lineTo(b,cy);ctx.lineTo(b-5,cy+4);ctx.stroke();};
  if(dir===1){ arrow(bx1+20,bx2-20); arrow(bx2+20,bx3-20); }
  else if(dir===-1){ arrow(bx3-20,bx2+20); arrow(bx2-20,bx1+20); }
  // Titik energi bergerak. Saat idle titik tetap redup di tengah.
  if(dir!==0){
    const t=(performance.now()%1400)/1400;
    const travel=(seg)=>{
      const a=seg===0?(dir===1?bx1+22:bx2-22):(dir===1?bx2+22:bx3-22);
      const b=seg===0?(dir===1?bx2-22:bx1+22):(dir===1?bx3-22:bx2+22);
      const xx=a+(b-a)*t;
      ctx.beginPath();ctx.arc(xx,cy,3.2,0,Math.PI*2);ctx.fillStyle=green;ctx.fill();
    };
    travel(0); travel(1);
  } else {
    ctx.beginPath();ctx.arc(bx2,cy,2.5,0,Math.PI*2);ctx.fillStyle='rgba(141,169,189,.55)';ctx.fill();
  }
  // Label node.
  ctx.font='800 6px Inter,Arial,sans-serif';ctx.fillStyle=muted;ctx.textAlign='center';
  ctx.fillText('BATTERY',bx1,cy+20);ctx.fillText('CONTROLLER',bx2,cy+20);ctx.fillText('MOTOR',bx3,cy+20);
  ctx.restore();
}

function dashModeDrawHUD(ctx){
  const w=ctx.canvas.width, h=ctx.canvas.height;
  const variant = DASH_MODE_VARIANTS.indexOf(dashModeVariant)!==-1 ? dashModeVariant : 'horizon';
  const isHorizon = variant==='horizon';
  const isFokus = variant==='fokus';
  const isMidSplit = variant==='mid_split';
  const full = variant==='lengkap';

  const socRaw = getEffSoc();
  const soc = socRaw!=null ? Math.max(0,Math.min(100,Number(socRaw))) : null;
  const b1Soc = (typeof getBattery1Soc==='function') ? getBattery1Soc() : null;
  const b2Soc = (typeof getBattery2Soc==='function') ? getBattery2Soc() : null;
  const spd = Math.max(0,Math.round(Number(motoData.spd||0)));
  const rpm = calcMotorRPM(spd);
  const vbat = getEffVbat(), ibat = getEffIbat();
  const pSigned = (typeof getEffPowerSigned==='function') ? getEffPowerSigned() : ((vbat!=null&&ibat!=null)?vbat*ibat:null);
  const powerKw = pSigned!=null ? Math.abs(pSigned)/1000 : ((vbat!=null&&ibat!=null)?Math.abs(vbat*ibat)/1000:null);
  const isRegen = pSigned!=null && pSigned>8 && spd>1;
  const isCharging = pSigned!=null && pSigned>8 && spd<=1;
  const tmot = (typeof getFreshTmot==='function') ? getFreshTmot() : null;
  const tbat = (typeof getEffTbat==='function') ? getEffTbat() : null;
  const soh = (typeof getEffSoh==='function') ? getEffSoh() : (motoData.soh!=null?motoData.soh:null);
  const rangeKm = (typeof lastRangeKm==='number' && lastRangeKm>0) ? lastRangeKm : null;
  const btOk = typeof isConnected!=='undefined' && isConnected;
  const thr = (motoData && motoData.throttle!=null && btOk) ? Math.max(0,Math.min(100,Math.round(Number(motoData.throttle)))) : null;

  const trip = getTripKm();
  const heading = ((userHeading||0)%360+360)%360;
  const gps = userLat!=null && userLng!=null;
  const loc = (_currentLocationName||(gps?'Mencari nama lokasi…':'GPS mencari sinyal…')).toUpperCase();
  const avg = tripSpeedCount>0 ? (tripSpeedSum/tripSpeedCount) : 0;
  const max = Number(tripMaxSpeed||0);
  const regen = (tripRegenWh&&tripEnergyWh) ? tripRegenWh/(tripEnergyWh+tripRegenWh)*100 : 0;
  const eff = (typeof tripEnergyWh!=='undefined'&&trip>0&&tripEnergyWh>0) ? tripEnergyWh/trip : null;
  const temp = _homeWeatherLastTemp!=null ? `${_homeWeatherLastTemp}°C` : '—';
  const alt = userAltitude!=null ? `ALT ${Math.round(userAltitude)} m` : 'ALT —';
  const nowDate = new Date();
  const clockStr = String(nowDate.getHours()).padStart(2,'0')+':'+String(nowDate.getMinutes()).padStart(2,'0');
  const C={cyan:'#00bfff',blue:'#138cff',green:'#00e890',amber:'#ffa726',white:'#f7fafc',muted:'#8da9bd',dim:'#40596b',red:'#ff3548',dark:'rgba(3,10,16,.80)'};

  ctx.clearRect(0,0,w,h);
  ctx.save();
  ctx.globalCompositeOperation='source-over';

  function font(size,weight=700){ return `${weight} ${size}px Inter,Arial,sans-serif`; }
  function mono(size,weight=800){ return `${weight} ${size}px Rajdhani,Inter,Arial,sans-serif`; }
  function text(t,x,y,size,color=C.white,weight=700,align='left'){
    ctx.save();ctx.font=font(size,weight);ctx.fillStyle=color;ctx.textAlign=align;ctx.textBaseline='alphabetic';ctx.fillText(String(t),x,y);ctx.restore();
  }
  function mtext(t,x,y,size,color=C.white,weight=800,align='left'){
    ctx.save();ctx.font=mono(size,weight);ctx.fillStyle=color;ctx.textAlign=align;ctx.textBaseline='alphabetic';ctx.fillText(String(t),x,y);ctx.restore();
  }
  function fitText(str,x,y,maxW,startSize,minSize,color=C.white,weight=800,align='center',useMono=false){
    let sz=startSize;
    ctx.save();
    ctx.font=useMono?mono(sz,weight):font(sz,weight);
    while(ctx.measureText(str).width>maxW && sz>minSize){
      sz--;
      ctx.font=useMono?mono(sz,weight):font(sz,weight);
    }
    ctx.restore();
    if(useMono) mtext(str,x,y,sz,color,weight,align);
    else text(str,x,y,sz,color,weight,align);
  }
  function line(x1,y1,x2,y2,color='rgba(114,161,188,.35)',lw=1){ctx.save();ctx.strokeStyle=color;ctx.lineWidth=lw;ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();ctx.restore();}
  function glowLine(x1,y1,x2,y2,color,lw=2){ctx.save();ctx.strokeStyle=color;ctx.lineWidth=lw;ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();ctx.restore();}
  function panel(x,y,pw,ph,color){
    const c=18;ctx.save();
    ctx.beginPath();ctx.moveTo(x+c,y);ctx.lineTo(x+pw-c,y);ctx.lineTo(x+pw,y+c);ctx.lineTo(x+pw,y+ph-c);ctx.lineTo(x+pw-c,y+ph);ctx.lineTo(x+c,y+ph);ctx.lineTo(x,y+ph-c);ctx.lineTo(x,y+c);ctx.closePath();
    ctx.fillStyle=C.dark;ctx.fill();ctx.strokeStyle='rgba(43,91,120,.70)';ctx.lineWidth=1.2;ctx.stroke();
    ctx.beginPath();ctx.moveTo(x+c,y);ctx.lineTo(x+pw*.46,y);ctx.lineTo(x+pw*.49,y+5);ctx.strokeStyle=color;ctx.lineWidth=2.5;ctx.stroke();
    ctx.beginPath();ctx.moveTo(x,y+c);ctx.lineTo(x+c,y);ctx.moveTo(x+pw-c,y);ctx.lineTo(x+pw,y+c);ctx.strokeStyle=color;ctx.lineWidth=2.1;ctx.stroke();ctx.restore();
  }
  function tempColor(t,warnAt,hotAt){
    if(t==null) return C.muted;
    if(t>=hotAt) return C.red;
    if(t>=warnAt) return C.amber;
    return C.green;
  }

  const dashNav=dashModeNavInfo();
  const dashNavRunning = !!(dashNav && (
    navActive ||
    (typeof routeCoords!=='undefined' && routeCoords.length>=2 &&
     typeof routeSteps!=='undefined' && routeSteps.length>0)
  ));

  if(isMidSplit){
    // ══ MODE MID SPLIT: Desain persis tampilan Split Mode yang dikirim ke MID ══
    const mapW = Math.round(w / 2);
    const SC = Math.min(w / 350, h / 220);
    const navObj = (navActive && typeof navTextShort === 'function')
      ? navTextShort()
      : (dashNavRunning && dashNav && typeof routeSteps !== 'undefined' && routeSteps[dashNav.stepIndex]
          ? { distStr: String(dashNav.distStr || '').replace(' ', ''), action: dashNav.instr, step: routeSteps[dashNav.stepIndex] }
          : null);
    const navOn = !!navObj;
    const riderLow = (typeof RIDER_POS === 'undefined') ? true : (RIDER_POS === 'low');

    dashUpdateMiniMap(heading);

    // Separuh Kiri: Peta Navigasi Live (heading-up + rute biru putih + marker MID)
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, mapW, h); ctx.clip();
    const mapBg = (typeof currentStyle !== 'undefined' && currentStyle === 'day4') ? '#F2EFE9' : '#161A23';
    ctx.fillStyle = mapBg;
    ctx.fillRect(0, 0, mapW, h);

    let mx = mapW / 2;
    let my = (navOn && riderLow) ? h * 0.74 : h * 0.5;
    let mapDrawn = false;
    let projConv = null;

    if(dashMiniMap && dashMiniMapReady && gps){
      try{
        const mc = dashMiniMap.getCanvas();
        const mw = mc.width, mh = mc.height;
        if(mw > 0 && mh > 0){
          const ratio = mapW / h;
          let sw, sh, sx, sy;
          if(mw / mh > ratio){ sh = mh; sw = sh * ratio; sx = (mw - sw) / 2; sy = 0; }
          else { sw = mw; sh = sw / ratio; sx = 0; sy = (mh - sh) / 2; }
          ctx.drawImage(mc, sx, sy, sw, sh, 0, 0, mapW, h);
          mapDrawn = true;
          const cEl = dashMiniMap.getContainer();
          const dprX = mw / ((cEl && cEl.clientWidth) || mw);
          const dprY = mh / ((cEl && cEl.clientHeight) || mh);
          const scaleX = mapW / sw, scaleY = h / sh;
          projConv = (lo, la) => {
            const p = dashMiniMap.project([lo, la]);
            return [(p.x * dprX - sx) * scaleX, (p.y * dprY - sy) * scaleY];
          };
          const mp = projConv(userLng, userLat);
          if(mp[0] >= 0 && mp[0] <= mapW && mp[1] >= 0 && mp[1] <= h){
            mx = mp[0]; my = mp[1];
          }
        }
      }catch(e){}
    }

    if(!mapDrawn){
      // Grid peta fallback saat offline / tile belum siap
      ctx.strokeStyle = 'rgba(69,100,119,0.22)';
      ctx.lineWidth = 1;
      for(let gx = 48; gx < mapW; gx += 64){ ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke(); }
      for(let gy = 48; gy < h; gy += 64){ ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(mapW, gy); ctx.stroke(); }
    }

    // Titik anggota konvoi jika aktif
    let konvoiInfoTxt = '';
    if(typeof _konvoiCfg !== 'undefined' && _konvoiCfg && _konvoiCfg.active && typeof konvoiNativeData === 'function'){
      try{
        const kd = konvoiNativeData();
        konvoiInfoTxt = kd && kd.konvoiInfo ? kd.konvoiInfo : '';
        if(projConv && kd && Array.isArray(kd.konvoi)){
          kd.konvoi.forEach(m => {
            const pt = projConv(m.lo, m.la);
            if(pt[0] < -24 || pt[0] > mapW + 24 || pt[1] < -24 || pt[1] > h + 24) return;
            ctx.save();
            ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(pt[0], pt[1], 11 * SC * 0.45, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#7B1FA2'; ctx.beginPath(); ctx.arc(pt[0], pt[1], 9 * SC * 0.45, 0, Math.PI * 2); ctx.fill();
            ctx.font = `900 ${Math.round(11 * SC * 0.45)}px Arial,sans-serif`;
            ctx.fillStyle = '#FFFFFF'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(String(m.n || '?'), pt[0], pt[1] + 1);
            ctx.restore();
          });
        }
      }catch(e){}
    }

    // Marker rider persis NativeMapStreamer.drawMarker()
    const R = 8.5 * SC;
    if(gps && typeof userAcc === 'number' && userAcc > 0 && (Date.now() - (userPosTs || 0)) < 5000){
      const mpp = 156543.03392 * Math.cos(userLat * Math.PI / 180) / Math.pow(2, (typeof nativeMapZoom === 'function' ? nativeMapZoom() : 16) + 1);
      const accPx = userAcc / Math.max(0.05, mpp);
      if(accPx > 12 * SC){
        const rr = Math.min(accPx, mapW * 0.22);
        ctx.save();
        ctx.fillStyle = 'rgba(41,121,255,0.18)'; ctx.beginPath(); ctx.arc(mx, my, rr, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(41,121,255,0.50)'; ctx.lineWidth = Math.max(1, SC); ctx.stroke();
        ctx.restore();
      }
    }
    if(navOn){
      const ah = R * 1.4, aw = R * 0.9;
      ctx.save();
      ctx.translate(mx, my);
      ctx.fillStyle = 'rgba(41,121,255,0.25)';
      ctx.beginPath(); ctx.arc(0, 0, R * 0.45, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0, -ah);
      ctx.lineTo(aw, ah * 0.5);
      ctx.lineTo(0, ah * 0.2);
      ctx.lineTo(-aw, ah * 0.5);
      ctx.closePath();
      ctx.fillStyle = '#2979FF'; ctx.fill();
      ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = Math.max(1.5, R * 0.15); ctx.lineJoin = 'round'; ctx.stroke();
      ctx.restore();
    } else {
      ctx.save();
      ctx.fillStyle = 'rgba(33,150,243,0.22)'; ctx.beginPath(); ctx.arc(mx, my, R * 1.1, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(mx, my, R * 0.82, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#1E88E5'; ctx.beginPath(); ctx.arc(mx, my, R * 0.55, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    if(konvoiInfoTxt){
      ctx.save();
      ctx.font = `700 ${Math.round(11 * SC * 0.55)}px Arial,sans-serif`;
      const tw = ctx.measureText(konvoiInfoTxt).width + 18;
      ctx.fillStyle = 'rgba(0,0,0,0.80)';
      ctx.fillRect(74, 14, tw, 28);
      ctx.fillStyle = '#FFFFFF'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(konvoiInfoTxt, 83, 28);
      ctx.restore();
    }
    const dashRainOn = navOn && typeof _rainRouteState !== 'undefined' && _rainRouteState && _rainRouteState.detected && _rainRouteState.midText && (typeof getNavSettings !== 'function' || getNavSettings().rainRouteAlert !== false);
    if(dashRainOn){
      const rx = 74, ry = konvoiInfoTxt ? 48 : 14, rh = 28;
      const maxPw = Math.max(100, mapW - rx - 10);
      const rTxt = String(_rainRouteState.midText);
      const heavy = !!_rainRouteState.heavy;
      const padL = 8, iconW = 22, padR = 9;
      let fs = 13, fsMin = 10;
      ctx.save();
      ctx.font = `900 ${fs}px Arial,sans-serif`;
      while(fs > fsMin && (padL + iconW + ctx.measureText(rTxt).width + padR) > maxPw){
        fs -= 1;
        ctx.font = `900 ${fs}px Arial,sans-serif`;
      }
      const pw = Math.min(maxPw, padL + iconW + ctx.measureText(rTxt).width + padR);
      if(typeof roundRectPath === 'function') roundRectPath(ctx, rx, ry, pw, rh, 7);
      else { ctx.beginPath(); if(ctx.roundRect) ctx.roundRect(rx, ry, pw, rh, 7); else ctx.rect(rx, ry, pw, rh); }
      ctx.fillStyle = heavy ? 'rgba(127, 29, 29, 0.92)' : 'rgba(11, 46, 78, 0.90)';
      ctx.fill();
      ctx.strokeStyle = heavy ? '#F87171' : '#38BDF8';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      const ix = rx + padL + 8, iy = ry + 11.5, ir = 5.5;
      ctx.fillStyle = heavy ? '#FECACA' : '#BAE6FD';
      ctx.beginPath();
      ctx.arc(ix - ir * 0.55, iy + ir * 0.18, ir * 0.56, 0, Math.PI * 2);
      ctx.arc(ix + ir * 0.05, iy - ir * 0.18, ir * 0.68, 0, Math.PI * 2);
      ctx.arc(ix + ir * 0.65, iy + ir * 0.20, ir * 0.50, 0, Math.PI * 2);
      ctx.fillRect(ix - ir * 0.65, iy + ir * 0.12, ir * 1.30, ir * 0.56);
      ctx.fill();
      ctx.strokeStyle = heavy ? '#FDE047' : '#38BDF8';
      ctx.lineWidth = 1.6; ctx.lineCap = 'round';
      for(let d = -1; d <= 1; d++){
        const dx = ix + d * 4.0;
        ctx.beginPath(); ctx.moveTo(dx, iy + 5); ctx.lineTo(dx - 1.5, iy + 9.5); ctx.stroke();
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(rTxt, rx + padL + iconW, ry + rh / 2 + 0.5, Math.max(30, pw - padL - iconW - padR));
      ctx.restore();
    }
    ctx.restore();

    // Separuh Kanan: Panel Split MID persis drawSplitPanelCanvas()
    if(typeof drawSplitPanelCanvas === 'function'){
      drawSplitPanelCanvas(ctx, mapW, w, h, SC, navObj);
    }
    ctx.restore();
    return;
  }

  if(isHorizon){
    // ══ MODE HORIZON: Cockpit EV Observatorium Astronomi + Telemetry Kontras Tinggi ══
    if(!dashHorizonBg || dashHorizonBg.width!==w || dashHorizonBg.height!==h){
      dashHorizonBg = dashBuildHorizonBg(w,h);
    }
    ctx.drawImage(dashHorizonBg,0,0);

    // Top chamfered cockpit header frame (sisakan ruang aman Exit kiri-atas & Mode kanan-atas)
    ctx.save();
    ctx.strokeStyle='rgba(147,197,253,0.22)'; ctx.lineWidth=1.5;
    ctx.beginPath();
    ctx.moveTo(76,68); ctx.lineTo(618,68); ctx.lineTo(646,16); ctx.lineTo(890,16); ctx.lineTo(918,68); ctx.lineTo(1382,68);
    ctx.stroke();
    // Subtle center top bevel fill
    ctx.fillStyle='rgba(4,10,24,0.82)';
    ctx.beginPath();
    ctx.moveTo(646,16); ctx.lineTo(890,16); ctx.lineTo(914,62); ctx.lineTo(622,62); ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Top-left status: Clock, ECU/MOTOR pill, GPS dot
    mtext(clockStr, 102, 50, 27, C.white, 800, 'left');
    ctx.save();
    dashRoundRect(ctx, 184, 24, 114, 32, 8);
    ctx.fillStyle='rgba(16,26,38,0.82)'; ctx.fill();
    ctx.strokeStyle=btOk?'rgba(0,232,144,0.48)':'rgba(255,255,255,0.14)'; ctx.lineWidth=1.2; ctx.stroke();
    ctx.fillStyle=btOk?C.green:C.muted; ctx.beginPath(); ctx.arc(200,40,3.5,0,Math.PI*2); ctx.fill();
    ctx.restore();
    text(btOk?'ECU LIVE':'STANDBY', 212, 44, 11, btOk?C.green:C.muted, 800, 'left');

    ctx.save();
    ctx.fillStyle=gps?C.cyan:C.red; ctx.beginPath(); ctx.arc(322,40,4,0,Math.PI*2); ctx.fill();
    ctx.restore();
    text(gps?'GPS FIX':'NO GPS', 334, 44, 11, gps?C.cyan:C.muted, 800, 'left');
    text(`${Math.round(heading)}°`, 406, 44, 12, C.white, 800, 'left');

    // Top-center brand mark
    ctx.save();
    ctx.strokeStyle=C.white; ctx.lineWidth=3.2; ctx.lineCap='round';
    for(let i=0;i<4;i++){
      const bx=676+i*9;
      ctx.beginPath(); ctx.moveTo(bx,46); ctx.lineTo(bx+5,31); ctx.stroke();
    }
    ctx.restore();
    mtext('GESITS', 722, 47, 24, C.white, 900, 'left');

    // Top-right BMS badge + Ambient Temp (beri ruang aman tombol HORIZON di kanan)
    const bmsOk = !!(typeof bmsData!=='undefined' && bmsData && bmsData.connected);
    const hasBattData = soc!=null || vbat!=null;
    ctx.save();
    dashRoundRect(ctx, 1188, 24, 92, 32, 8);
    ctx.fillStyle = bmsOk ? 'rgba(0,232,144,0.16)' : (hasBattData ? 'rgba(0,191,255,0.14)' : 'rgba(20,30,40,0.72)');
    ctx.fill();
    ctx.strokeStyle = bmsOk ? 'rgba(0,232,144,0.65)' : (hasBattData ? 'rgba(0,191,255,0.45)' : 'rgba(255,255,255,0.15)');
    ctx.lineWidth=1.2; ctx.stroke();
    ctx.restore();
    text(bmsOk ? '✓ BMS' : (hasBattData ? '✓ BATT' : 'BMS —'), 1234, 44, 12, bmsOk?C.green:(hasBattData?C.cyan:C.muted), 900, 'center');
    text(temp, 1300, 45, 17, C.white, 800, 'left');

    // Optional compact Turn-by-Turn card top-left under bezel if nav active
    if(dashNavRunning){
      ctx.save();
      dashRoundRect(ctx, 48, 86, 316, 84, 14);
      ctx.fillStyle='rgba(7,15,24,0.84)'; ctx.fill();
      ctx.strokeStyle='rgba(0,232,144,0.45)'; ctx.lineWidth=1.4; ctx.stroke();
      ctx.restore();
      dashModeNavArrow(ctx, 84, 128, dashNav, C);
      mtext(dashNav.distStr, 122, 124, 28, C.white, 900, 'left');
      let instrShort = dashNav.instr.charAt(0).toUpperCase()+dashNav.instr.slice(1);
      fitText(instrShort, 122, 148, 228, 13.5, 10, C.green, 800, 'left', false);
      if(dashNav.streetName) fitText(dashNav.streetName, 122, 163, 228, 10.5, 9, C.muted, 600, 'left', false);
    }

    // Far-left vertical gear indicator column (R / D / P)
    const pStateStr = String(motoData.parkState||'').toUpperCase();
    const activeGear = pStateStr==='PARK' ? 'P' : (String(motoData.driveDir||'').toUpperCase()==='R' ? 'R' : (btOk || spd>0 ? 'D' : 'P'));
    [['R', 446], ['D', 484], ['P', 522]].forEach(([gLbl, gy])=>{
      const isAct = activeGear === gLbl;
      const gCol = isAct ? (gLbl==='P'?C.amber:(gLbl==='R'?C.red:C.white)) : 'rgba(180,200,220,0.34)';
      mtext(gLbl, 70, gy, isAct ? 22 : 17, gCol, isAct ? 900 : 700, 'center');
    });

    // Flanking glowing celestial bracket arcs (Left = Voltage/SOC, Right = Power/Current)
    const cx=768, cy=308, dialR=156;
    const arcR = 398;
    // Left arc: centered at cx - 50, sweeping ~147°..213°
    ctx.save();
    const lGrad = ctx.createLinearGradient(0, 140, 0, 500);
    lGrad.addColorStop(0, 'rgba(56,189,248,0.16)');
    lGrad.addColorStop(0.5, 'rgba(125,211,252,0.92)');
    lGrad.addColorStop(1, 'rgba(129,140,248,0.22)');
    ctx.strokeStyle = lGrad; ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.arc(cx + 80, cy + 8, arcR, Math.PI*0.79, Math.PI*1.21);
    ctx.stroke();
    ctx.restore();

    // Right arc: centered symmetrically
    ctx.save();
    const rGrad = ctx.createLinearGradient(0, 140, 0, 500);
    rGrad.addColorStop(0, 'rgba(56,189,248,0.16)');
    rGrad.addColorStop(0.5, isRegen ? 'rgba(0,232,144,0.94)' : 'rgba(125,211,252,0.92)');
    rGrad.addColorStop(1, 'rgba(129,140,248,0.22)');
    ctx.strokeStyle = rGrad; ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.arc(cx - 80, cy + 8, arcR, -Math.PI*0.21, Math.PI*0.21);
    ctx.stroke();
    ctx.restore();

    // Left telemetry readout inside left arc (Voltage + SOC)
    const vStr = vbat!=null ? vbat.toFixed(1).replace('.',',') : '—';
    mtext(vStr, 250, 316, 46, 'rgba(242,247,252,0.92)', 700, 'center');
    text('V', 250, 342, 13, C.muted, 800, 'center');
    const socBadgeCol = soc==null ? C.muted : (soc<=15 ? C.red : (soc<=25 ? C.amber : C.green));
    mtext(soc!=null ? `SOC ${soc.toFixed(0)}%` : 'SOC —%', 250, 384, 21, socBadgeCol, 900, 'center');
    if(b1Soc!=null && b2Soc!=null){
      text(`B1 ${Math.round(b1Soc)}% · B2 ${Math.round(b2Soc)}%`, 250, 405, 11, C.cyan, 700, 'center');
    }

    // Right telemetry readout inside right arc (Power kW + Current/Regen)
    const pwStr = powerKw!=null ? powerKw.toFixed(1).replace('.',',') : '0,0';
    mtext(pwStr, 1286, 316, 46, isRegen ? C.green : 'rgba(242,247,252,0.92)', 700, 'center');
    text(isRegen ? 'kW REGEN' : (isCharging ? 'kW CAS' : 'kW'), 1286, 342, 13, isRegen ? C.green : C.muted, 800, 'center');
    mtext(ibat!=null ? `${ibat.toFixed(0)} A` : '0 A', 1286, 384, 21, isCharging?C.green:C.cyan, 800, 'center');

    // Mode pill on left of dial + Gear letter on right of dial
    const dmInfo = (typeof DRIVE_MODE_LABELS!=='undefined' && motoData.driveMode!=null) ? DRIVE_MODE_LABELS[motoData.driveMode] : null;
    const modeLabel = dmInfo ? dmInfo.label.toUpperCase() : (btOk ? 'READY' : 'OFFLINE');
    const modeColor = dmInfo ? dmInfo.color : (btOk ? '#00e676' : '#546e7a');
    ctx.save();
    ctx.translate(476, 304);
    ctx.transform(1, 0, -0.22, 1, 0, 0);
    ctx.fillStyle = modeColor;
    dashRoundRect(ctx, -60, -16, 120, 32, 6);
    ctx.fill();
    ctx.restore();
    text(modeLabel, 476, 309, 13, '#ffffff', 900, 'center');

    // Gear letter on right of dial
    mtext(activeGear, 1054, 326, 48, activeGear==='P'?C.amber:C.white, 700, 'center');

    // CENTER SPEEDOMETER DIAL
    // Soft luminous cosmic outer aura
    ctx.save();
    const aura = ctx.createRadialGradient(cx, cy, dialR-28, cx, cy, dialR+34);
    aura.addColorStop(0, 'rgba(0,232,144,0.0)');
    aura.addColorStop(0.55, 'rgba(56,189,248,0.18)');
    aura.addColorStop(0.8, 'rgba(129,140,248,0.16)');
    aura.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = aura;
    ctx.beginPath(); ctx.arc(cx, cy, dialR+34, 0, Math.PI*2); ctx.fill();
    ctx.restore();

    // Inner dark glass + segmented radial ring
    ctx.save();
    const glass = ctx.createRadialGradient(cx, cy-24, 16, cx, cy, dialR-4);
    glass.addColorStop(0, 'rgba(13,26,52,0.72)');
    glass.addColorStop(0.65, 'rgba(7,14,32,0.88)');
    glass.addColorStop(1, 'rgba(3,7,18,0.94)');
    ctx.fillStyle = glass;
    ctx.beginPath(); ctx.arc(cx, cy, dialR-3, 0, Math.PI*2); ctx.fill();

    // Segmented inner speed-halo ticks
    const frac = Math.min(1, Math.max(0, spd / 120));
    const tickCount = 60;
    for(let i=0; i<tickCount; i++){
      const a = -Math.PI*0.5 + (i/tickCount)*Math.PI*2;
      const lit = (i/tickCount) <= Math.max(0.06, frac);
      const tCol = i < 20 ? `rgba(0,232,144,${lit?0.64:0.15})`
                 : (i < 42 ? `rgba(56,189,248,${lit?0.66:0.15})`
                            : `rgba(167,139,250,${lit?0.68:0.15})`);
      ctx.strokeStyle = tCol;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a)*(dialR-36), cy + Math.sin(a)*(dialR-36));
      ctx.lineTo(cx + Math.cos(a)*(dialR-14), cy + Math.sin(a)*(dialR-14));
      ctx.stroke();
    }

    // Crisp luminous outer dial ring
    const ringGrad = ctx.createLinearGradient(cx-dialR, cy-dialR, cx+dialR, cy+dialR);
    ringGrad.addColorStop(0, '#00e890');
    ringGrad.addColorStop(0.38, '#38bdf8');
    ringGrad.addColorStop(0.72, '#818cf8');
    ringGrad.addColorStop(1, '#c084fc');
    ctx.strokeStyle = ringGrad;
    ctx.lineWidth = 4.5;
    ctx.beginPath(); ctx.arc(cx, cy, dialR, 0, Math.PI*2); ctx.stroke();

    // Active progress orb on ring
    const dotAng = Math.PI*0.75 + frac * Math.PI*1.5;
    const dx = cx + Math.cos(dotAng)*dialR;
    const dy = cy + Math.sin(dotAng)*dialR;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(dx, dy, 6.5, 0, Math.PI*2); ctx.fill();
    ctx.restore();

    // Big Speed digits & unit
    mtext(spd, cx, cy+34, 114, C.white, 900, 'center');
    text('KM/H', cx, cy+64, 17, 'rgba(235,244,250,0.88)', 800, 'center');
    text(rpm > 0 ? `${rpm.toLocaleString('en-US')} RPM` : (thr!=null ? `THR ${thr}%` : 'SIAP'), cx, cy+90, 12, C.cyan, 800, 'center');

    // Horizontal "Sisa jarak" bar directly below dial
    const rx = 598, rw = 340, ry = 516;
    text('Sisa jarak', rx, ry-10, 14, 'rgba(220,232,242,0.78)', 700, 'left');
    mtext(rangeKm!=null ? `${rangeKm.toFixed(0)} km` : (soc!=null && getCurrentPredictedRange()!=null ? `${Math.round(Number(getCurrentPredictedRange()))} km` : '— km'), rx+rw, ry-10, 22, C.white, 800, 'right');

    ctx.save();
    dashRoundRect(ctx, rx, ry, rw, 7, 4);
    ctx.fillStyle='rgba(148,197,255,0.16)'; ctx.fill();
    const rFill = soc!=null ? Math.max(0.04, Math.min(1, soc/100)) : 0;
    if(rFill > 0){
      const rg = ctx.createLinearGradient(rx, 0, rx+rw, 0);
      rg.addColorStop(0, '#38bdf8');
      rg.addColorStop(0.55, '#60a5fa');
      rg.addColorStop(1, '#00e890');
      ctx.fillStyle = rg;
      dashRoundRect(ctx, rx, ry, rw*rFill, 7, 4);
      ctx.fill();
    }
    ctx.restore();

    // Subtle location line above bottom bar
    fitText(loc, cx, 558, 520, 13, 10, 'rgba(203,213,225,0.78)', 700, 'center', false);

    // Bottom cockpit divider
    const bLineGrad = ctx.createLinearGradient(80, 0, w-80, 0);
    bLineGrad.addColorStop(0, 'rgba(255,255,255,0.02)');
    bLineGrad.addColorStop(0.25, 'rgba(56,189,248,0.38)');
    bLineGrad.addColorStop(0.5, 'rgba(190,225,255,0.46)');
    bLineGrad.addColorStop(0.75, 'rgba(56,189,248,0.38)');
    bLineGrad.addColorStop(1, 'rgba(255,255,255,0.02)');
    line(80, 580, w-80, 580, bLineGrad, 1.5);

    // Bottom telemetry strip: Temps | Trip Duration + Distance | Savings & SOH
    const tmotValStr = tmot!=null ? `${Math.round(tmot)}°C` : '—°C';
    const tbatValStr = tbat!=null ? `${Math.round(tbat)}°C` : '—°C';
    text('MOT', 74, 613, 11, C.muted, 800, 'left');
    mtext(tmotValStr, 114, 615, 22, tempColor(tmot,70,88), 800, 'left');
    line(176, 596, 176, 622, 'rgba(255,255,255,0.18)', 1.2);
    text('BAT', 192, 613, 11, C.muted, 800, 'left');
    mtext(tbatValStr, 228, 615, 22, tempColor(tbat,48,58), 800, 'left');

    // Center trip duration & distance
    const durMin = (typeof tripMovingMs==='number' && tripMovingMs>0)
      ? Math.round(tripMovingMs/60000)
      : ((typeof tripStartTime==='number' && tripStartTime>0) ? Math.max(0, Math.round((Date.now()-tripStartTime)/60000)) : 0);
    const durStr = durMin >= 60 ? `${Math.floor(durMin/60)}j ${durMin%60}m` : `${durMin}m`;
    const tripStr = `${trip.toFixed(2)} km`;
    const effStr = eff!=null ? ` · ${eff.toFixed(0)} Wh/km` : '';
    mtext(`⏱ ${durStr}   |   ${tripStr}${effStr}`, cx, 615, 22, C.white, 800, 'center');

    // Right: Fuel savings + SOH
    let savStr = 'Hemat Rp 0';
    try{
      if(typeof calcFuelSavings==='function'){
        const fs = calcFuelSavings();
        const sv = Math.round((fs && fs.savings) || 0);
        savStr = sv >= 1e6 ? `Hemat Rp ${(sv/1e6).toFixed(1)} jt` : `Hemat Rp ${sv.toLocaleString('id-ID')}`;
      }
    }catch(e){}
    mtext(savStr, 1462, 615, 22, C.green, 800, 'right');
    if(soh!=null) text(`SOH ${soh}%`, 1462, 634, 11, C.muted, 700, 'right');

    // Bottom cockpit status dock tabs (visual telemetry section indicators)
    const dockItems = [
      { lbl:'DRIVE', act:!dashNavRunning },
      { lbl:'BATTERY', act:false },
      { lbl:'POWER', act:isRegen||isCharging },
      { lbl:'TRIP', act:false },
      { lbl:'NAV', act:dashNavRunning }
    ];
    const dockStartX = 320, dockStep = 224;
    dockItems.forEach((it, idx)=>{
      const dx = dockStartX + idx*dockStep;
      const col = it.act ? '#38bdf8' : 'rgba(180,200,220,0.52)';
      if(it.act){
        glowLine(dx-44, 646, dx+44, 646, '#38bdf8', 2.5);
      }
      text(it.lbl, dx, 669, 11, col, it.act?900:700, 'center');
    });
    if(typeof _dashDrawLiveBadges==='function') _dashDrawLiveBadges(ctx, 'horizon', C, spd);
    ctx.restore();
    return;
  }

  if(!dashStaticBg || dashStaticBg.width!==w || dashStaticBg.height!==h){
    dashStaticBg = dashBuildStaticBg(w,h);
  }
  ctx.drawImage(dashStaticBg,0,0);
  function battery(x,y,scale,color=C.green){
    const pct = soc!=null ? soc : 0;
    ctx.save();ctx.strokeStyle=color;ctx.lineWidth=3*scale;ctx.strokeRect(x,y+7*scale,35*scale,61*scale);ctx.fillStyle=color;ctx.fillRect(x+11*scale,y,13*scale,7*scale);const fh=61*scale*pct/100;ctx.fillRect(x+5*scale,y+7*scale+61*scale-fh,25*scale,fh);ctx.restore();
  }
  function pin(x,y,color=C.green){ctx.save();ctx.strokeStyle=color;ctx.lineWidth=2.6;ctx.beginPath();ctx.arc(x,y,7,0,Math.PI*2);ctx.moveTo(x-7,y+3);ctx.lineTo(x,y+13);ctx.lineTo(x+7,y+3);ctx.stroke();ctx.restore();}
  function gaugeIcon(x,y,color=C.cyan){ctx.save();ctx.strokeStyle=color;ctx.lineWidth=2.5;ctx.beginPath();ctx.arc(x,y,13,Math.PI*1.12,Math.PI*1.88);ctx.stroke();ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+9,y-8);ctx.stroke();ctx.restore();}
  function bolt(x,y){ctx.save();ctx.fillStyle=C.white;ctx.beginPath();ctx.moveTo(x+7,y);ctx.lineTo(x-6,y+14);ctx.lineTo(x+2,y+14);ctx.lineTo(x-2,y+27);ctx.lineTo(x+12,y+10);ctx.lineTo(x+4,y+10);ctx.closePath();ctx.fill();ctx.restore();}
  function leaf(x,y){ctx.save();ctx.fillStyle=C.green;ctx.beginPath();ctx.ellipse(x+8,y+9,7,13,-.7,0,Math.PI*2);ctx.fill();ctx.restore();}
  function drawMiniMapCircle(mcx,mcy,mr){
    dashUpdateMiniMap(heading);
    ctx.save();ctx.beginPath();ctx.arc(mcx,mcy,mr,0,Math.PI*2);ctx.clip();
    if(dashMiniMap && dashMiniMapReady && gps){
      try{
        const mc=dashMiniMap.getCanvas();
        ctx.drawImage(mc,0,0,mc.width,mc.height,mcx-mr,mcy-mr,mr*2,mr*2);
      }catch(e){ ctx.fillStyle='rgba(4,15,23,.68)'; ctx.fillRect(mcx-mr,mcy-mr,mr*2,mr*2); }
    } else {
      ctx.fillStyle='rgba(4,15,23,.68)'; ctx.fillRect(mcx-mr,mcy-mr,mr*2,mr*2);
    }
    const mmVign=ctx.createRadialGradient(mcx,mcy,mr*.38,mcx,mcy,mr);
    mmVign.addColorStop(0,'rgba(4,15,23,0)');mmVign.addColorStop(1,'rgba(4,15,23,.48)');
    ctx.fillStyle=mmVign;ctx.fillRect(mcx-mr,mcy-mr,mr*2,mr*2);
    const sweepA=((Date.now()/1000)%4)/4*Math.PI*2;
    const sweep=ctx.createConicGradient?ctx.createConicGradient(sweepA,mcx,mcy):null;
    if(sweep){sweep.addColorStop(0,'rgba(0,230,118,.26)');sweep.addColorStop(.06,'rgba(0,230,118,0)');sweep.addColorStop(1,'rgba(0,230,118,0)');ctx.fillStyle=sweep;ctx.fillRect(mcx-mr,mcy-mr,mr*2,mr*2);}
    ctx.restore();
    ctx.save();ctx.beginPath();ctx.arc(mcx,mcy,mr,0,Math.PI*2);ctx.strokeStyle=C.green;ctx.lineWidth=3;ctx.stroke();ctx.restore();
    ctx.save();ctx.translate(mcx,mcy);ctx.rotate(-heading*Math.PI/180);
    [['N',0],['E',90],['S',180],['W',270]].forEach(([d,ang])=>{
      const a=(ang-90)*Math.PI/180;
      text(d,Math.cos(a)*(mr-13),Math.sin(a)*(mr-13)+5,13,d==='N'?C.green:'rgba(220,235,245,.75)',900,'center');
    });
    ctx.restore();
    ctx.save();ctx.translate(mcx,mcy);ctx.fillStyle=C.blue;ctx.beginPath();ctx.moveTo(0,-22);ctx.lineTo(12,15);ctx.lineTo(0,7);ctx.lineTo(-12,15);ctx.closePath();ctx.fill();ctx.restore();
  }

  // TOP STATUS BAR (memberi ruang aman untuk tombol Exit kiri-atas & Mode kanan-atas)
  ctx.save();ctx.translate(92,26);ctx.rotate(-.7);ctx.strokeStyle=C.white;ctx.lineWidth=4.5;ctx.beginPath();ctx.moveTo(0,0);ctx.lineTo(26,26);ctx.stroke();ctx.beginPath();ctx.moveTo(9,0);ctx.lineTo(0,9);ctx.moveTo(18,9);ctx.lineTo(9,18);ctx.stroke();ctx.restore();
  text('GPS',134,43,17,C.cyan,900);ctx.fillStyle=gps?C.green:C.red;ctx.beginPath();ctx.arc(186,37,5,0,Math.PI*2);ctx.fill();text(gps?'3D FIX':'NO FIX',134,61,11,gps?C.cyan:C.red,800);
  // BT status pill
  ctx.save();dashRoundRect(ctx,218,22,94,38,12);ctx.fillStyle='rgba(7,19,28,.82)';ctx.fill();ctx.strokeStyle=btOk?'rgba(0,232,144,.45)':'rgba(141,169,189,.25)';ctx.lineWidth=1.2;ctx.stroke();ctx.restore();
  text(btOk?'BT LIVE':'OFFLINE',265,46,12,btOk?C.green:C.muted,900,'center');

  // Heading tape
  line(510,27,1010,27,'rgba(0,191,255,.45)',1.5); glowLine(558,27,982,27,C.cyan,1);
  const dirs=['N','NE','E','SE','S','SW','W','NW','N']; const centerDir=Math.round(heading/45)%8;
  for(let i=-4;i<=4;i++){let x=768+i*58;let d=dirs[(centerDir+i+8)%8];line(x,23,x,33,'rgba(170,210,230,.55)',1);text(d,x,51,11,'rgba(170,210,230,.68)',800,'center');}
  ctx.save();ctx.fillStyle=C.green;ctx.beginPath();ctx.moveTo(768,16);ctx.lineTo(756,36);ctx.lineTo(780,36);ctx.closePath();ctx.fill();ctx.restore();mtext(`${Math.round(heading)}°`,768,81,22,C.white,900,'center');

  // Top-right info (ditempatkan sebelum tombol MODE di kanan atas)
  mtext(clockStr,1105,49,26,C.white,900,'right');
  text('☀',1126,48,22,'#ffd400',700);text(temp,1160,41,17,C.white,800);text(alt,1160,59,10,C.muted,700);
  // Thermal real pills (TMOT / TBAT)
  const tmotStr = tmot!=null ? `MOT ${Math.round(tmot)}°` : 'MOT —';
  const tbatStr = tbat!=null ? `BAT ${Math.round(tbat)}°` : 'BAT —';
  text(tmotStr,1255,39,12,tempColor(tmot,70,88),900);
  text(tbatStr,1255,58,12,tempColor(tbat,48,58),900);

  if(isFokus){
    // ══ MODE FOKUS: Kontras tinggi, angka ekstra besar, navigasi/minimap rapi ══
    const socCol = soc==null ? C.muted : (soc>20 ? C.green : C.red);
    panel(36,98,448,548,socCol);
    battery(68,128,1.15,socCol);
    text('BATTERY / SOC',140,138,15,socCol,900);
    mtext(soc!=null?`${soc.toFixed(0)}%`:'—%',140,204,64,C.white,900);
    if(b1Soc!=null && b2Soc!=null){
      text(`B1 ${Math.round(b1Soc)}% · B2 ${Math.round(b2Soc)}%`,142,229,13,C.cyan,800);
    } else {
      text('STATE OF CHARGE',142,229,12,C.muted,800);
    }
    ctx.save();ctx.fillStyle='rgba(80,119,143,.52)';ctx.fillRect(68,246,384,16);
    if(soc!=null){ctx.fillStyle=socCol;ctx.fillRect(68,246,384*soc/100,16);}
    ctx.restore();

    line(68,282,452,282,'rgba(106,153,178,.40)',1);
    text('ESTIMASI RANGE',68,308,12,C.muted,800);
    mtext(rangeKm!=null?`${rangeKm.toFixed(0)} km`:'—',68,350,38,rangeKm!=null?C.cyan:C.muted,900);
    text('TEGANGAN · ARUS',268,308,12,C.muted,800);
    mtext(`${vbat!=null?vbat.toFixed(1)+'V':'—'} · ${ibat!=null?ibat.toFixed(0)+'A':'—'}`,268,346,23,C.white,800);

    line(68,374,452,374,'rgba(106,153,178,.40)',1);
    text('SUHU MOTOR',68,402,12,C.muted,800);
    mtext(tmot!=null?`${Math.round(tmot)}°C`:'—',68,442,32,tempColor(tmot,70,88),900);
    text('SUHU BATERAI',268,402,12,C.muted,800);
    mtext(tbat!=null?`${Math.round(tbat)}°C`:'—',268,442,32,tempColor(tbat,48,58),900);

    line(68,468,452,468,'rgba(106,153,178,.40)',1);
    text('TRIP SAAT INI',68,496,12,C.cyan,900);
    mtext(`${trip.toFixed(1)} km`,68,540,38,C.white,900);
    text('ODOMETER',268,496,12,C.cyan,900);
    mtext(motoData.odo>0?motoData.odo.toFixed(0)+' km':'—',268,540,34,C.white,900);
    text(`THROTTLE ${thr!=null?thr+'%':'—'}  ·  SOH ${soh!=null?soh+'%':'—'}`,68,596,14,C.muted,800);

    // CENTER SPEEDOMETER HERO
    const cx=768,cy=296,r=182;
    const spdColor = spd>95 ? C.red : (spd>70 ? C.amber : (spd>40 ? C.cyan : C.green));
    ctx.save();ctx.lineCap='butt';
    ctx.beginPath();ctx.arc(cx,cy,r,Math.PI*.80,Math.PI*2.20);ctx.strokeStyle='rgba(20,47,69,.88)';ctx.lineWidth=26;ctx.stroke();
    ctx.beginPath();ctx.arc(cx,cy,r,Math.PI*.80,Math.PI*(.80+1.40*(Math.min(spd,120)/120)));ctx.strokeStyle=spdColor;ctx.lineWidth=14;ctx.stroke();
    for(let i=0;i<=24;i++){const a=Math.PI*.80+(Math.PI*1.40)*(i/24);const major=i%4===0;const r1=r-8,r2=major?r-28:r-19;line(cx+Math.cos(a)*r1,cy+Math.sin(a)*r1,cx+Math.cos(a)*r2,cy+Math.sin(a)*r2,major?'rgba(221,242,252,.85)':'rgba(116,164,191,.42)',major?2.2:1);if(major){const val=i*5;mtext(val,cx+Math.cos(a)*(r-48),cy+Math.sin(a)*(r-48)+5,15,C.white,800,'center');}}
    const glass=ctx.createRadialGradient(cx,cy-20,20,cx,cy,136);glass.addColorStop(0,'rgba(13,43,62,.26)');glass.addColorStop(1,'rgba(2,8,14,.76)');ctx.fillStyle=glass;ctx.beginPath();ctx.arc(cx,cy,135,0,Math.PI*2);ctx.fill();
    mtext(spd,cx,cy+34,108,C.white,900,'center');
    text('km/h',cx,cy+66,22,'#9bb1c2',900,'center');
    mtext(rpm.toLocaleString('en-US')+' RPM',cx,cy+94,17,C.cyan,900,'center');
    ctx.restore();

    // Bidirectional Live Power / Regen Bar below speedometer
    const barW=416, barX=cx-barW/2, barY=506;
    panel(barX,barY-16,barW,76,isRegen?C.green:C.cyan);
    const pwrTitle = isRegen ? 'REGEN AKTIF' : (isCharging ? 'CHARGING' : 'LIVE POWER');
    const pwrCol = (isRegen||isCharging) ? C.green : C.cyan;
    const pwrValStr = powerKw!=null ? `${isRegen?'+':''}${powerKw.toFixed(1)} kW` : '— kW';
    text(pwrTitle,barX+20,barY+8,12,pwrCol,900);
    mtext(pwrValStr,barX+barW-20,barY+11,22,pwrCol,900,'right');
    const trackX=barX+20, trackW=barW-40, midX=trackX+trackW*0.26, trackY=barY+26, trackH=14;
    ctx.save();
    ctx.fillStyle='rgba(80,119,143,.36)'; ctx.fillRect(trackX,trackY,trackW,trackH);
    ctx.fillStyle='rgba(255,255,255,.45)'; ctx.fillRect(midX-1,trackY-2,2,trackH+4);
    if(powerKw!=null && powerKw>0.02){
      if(isRegen||isCharging){
        const rw = Math.min(1, powerKw/3.0)*(midX-trackX);
        ctx.fillStyle=C.green; ctx.fillRect(midX-rw,trackY,rw,trackH);
      } else {
        const dw = Math.min(1, powerKw/6.5)*(trackX+trackW-midX);
        ctx.fillStyle=powerKw>4.5?C.amber:C.blue; ctx.fillRect(midX,trackY,dw,trackH);
      }
    }
    ctx.restore();
    fitText(loc,cx,624,470,22,12,C.white,800,'center',true);

    // RIGHT PANEL: Turn-by-Turn Navigation Hero OR Minimap + Trip Summary
    panel(1052,98,448,548,dashNavRunning?C.green:C.blue);
    if(dashNavRunning){
      text('NAVIGASI AKTIF',1084,132,14,C.green,900);
      dashModeNavArrow(ctx,1124,205,dashNav,C);
      mtext(dashNav.distStr,1176,204,48,C.white,900);
      let instr = dashNav.instr.charAt(0).toUpperCase()+dashNav.instr.slice(1);
      fitText(instr,1084,256,388,24,14,C.green,900,'left',false);
      if(dashNav.streetName) fitText('di '+dashNav.streetName,1084,288,388,16,11,C.muted,700,'left',false);
      line(1084,324,1468,324,'rgba(106,153,178,.40)',1);
      text('RINGKASAN TRIP',1084,358,13,C.cyan,900);
    } else {
      drawMiniMapCircle(1176,226,96);
      text('POSISI & RUTE',1294,148,13,C.cyan,900);
      mtext(userAltitude!=null?`${Math.round(userAltitude)} m`:'—',1294,188,28,C.white,900);
      text(gps?`${Math.abs(userLat).toFixed(4)}° ${userLat>=0?'N':'S'}`:'Menunggu GPS',1294,220,13,gps?C.white:C.muted,700);
      text(gps?`${Math.abs(userLng).toFixed(4)}° ${userLng>=0?'E':'W'}`:'—',1294,244,13,gps?C.white:C.muted,700);
      line(1084,352,1468,352,'rgba(106,153,178,.40)',1);
      text('RINGKASAN TRIP',1084,384,13,C.cyan,900);
    }
    const statTop = dashNavRunning ? 394 : 420;
    text('AVG SPEED',1084,statTop,12,C.muted,800);
    mtext(`${avg.toFixed(0)} km/h`,1084,statTop+36,30,C.white,900);
    text('TOP SPEED',1290,statTop,12,C.muted,800);
    mtext(`${max.toFixed(0)} km/h`,1290,statTop+36,30,C.white,900);
    line(1084,statTop+62,1468,statTop+62,'rgba(106,153,178,.35)',1);
    text('EFISIENSI',1084,statTop+94,12,C.muted,800);
    mtext(eff!=null?`${eff.toFixed(0)} Wh/km`:'—',1084,statTop+130,28,C.green,900);
    text('REGEN',1290,statTop+94,12,C.muted,800);
    mtext(`${regen.toFixed(0)}%`,1290,statTop+130,28,C.cyan,900);
    if(typeof _dashDrawLiveBadges==='function') _dashDrawLiveBadges(ctx, 'fokus', C, spd);
    ctx.restore();
    return;
  }

  // ══ MODE RINGKAS & LENGKAP ══
  // LEFT TOP BATTERY
  const socCol = soc==null ? C.muted : (soc>20 ? C.green : C.red);
  panel(36,94,492,208,socCol);battery(81,126,1.25,socCol);text('BATTERY / SOC',174,136,16,socCol,900);mtext(soc!=null?`${soc.toFixed(0)}%`:'—%',174,199,61,C.white,900);
  if(b1Soc!=null && b2Soc!=null){
    text(`B1 ${Math.round(b1Soc)}% · B2 ${Math.round(b2Soc)}%`,175,224,12,C.cyan,800);
  } else {
    text('STATE OF CHARGE',175,224,12,C.white,800);
  }
  ctx.save();ctx.fillStyle='rgba(80,119,143,.62)';ctx.fillRect(174,241,288,15);
  if(soc!=null){ctx.fillStyle=socCol;ctx.fillRect(174,241,288*soc/100,15);}
  ctx.restore();line(174,274,462,274,'rgba(106,153,178,.45)',1);
  mtext(rangeKm!=null?`${rangeKm.toFixed(0)} km`:'—',174,294,20,rangeKm!=null?C.cyan:C.white,800);
  text('RANGE',264,294,11,C.muted,800);
  text(soh!=null?`SOH ${soh}%`:'',462,294,11,C.muted,800,'right');

  // LEFT MID MINIMAP & LOKASI
  drawMiniMapCircle(137,421,101);
  pin(266,354,C.green);text('LOKASI',300,362,12,C.muted,900);text('▲',267,400,18,C.green,900);
  mtext(userAltitude!=null?`${Math.round(userAltitude)} m`:'—',300,405,27,C.white,900);
  line(257,424,480,424,'rgba(104,156,182,.55)',1);text('✥',267,461,21,C.green,900);
  text(gps?`${Math.abs(userLat).toFixed(4)}° ${userLat>=0?'N':'S'}`:'Menunggu GPS',306,459,14,gps?C.white:C.muted,700);
  text(gps?`${Math.abs(userLng).toFixed(4)}° ${userLng>=0?'E':'W'}`:'—',306,480,14,gps?C.white:C.muted,700);

  // LEFT BOTTOM TRIP / ODO
  panel(36,532,610,108,C.blue);text('📍',62,573,22,C.cyan,900);text('TRIP',110,572,13,C.cyan,900);mtext(`${trip.toFixed(1)} km`,110,610,28,C.white,900);line(275,550,275,620,'rgba(95,147,175,.55)',1);text('♾',307,573,23,C.cyan,900);text('ODO',358,572,13,C.cyan,900);mtext(motoData.odo>0?motoData.odo.toFixed(0):'—',358,610,28,C.white,900);

  // CENTER SPEEDOMETER
  const cx=768,cy=326,r=182;
  const spdCol = spd>95 ? C.red : (spd>70 ? C.amber : C.blue);
  ctx.save();ctx.lineCap='butt';
  ctx.beginPath();ctx.arc(cx,cy,r,Math.PI*.80,Math.PI*2.20);ctx.strokeStyle='rgba(20,47,69,.88)';ctx.lineWidth=24;ctx.stroke();
  ctx.beginPath();ctx.arc(cx,cy,r,Math.PI*.80,Math.PI*(.80+1.40*(Math.min(spd,120)/120)));ctx.strokeStyle=spdCol;ctx.lineWidth=12;ctx.stroke();
  ctx.beginPath();ctx.arc(cx,cy,r+10,Math.PI*.80,Math.PI*2.20);ctx.strokeStyle='rgba(91,131,157,.48)';ctx.lineWidth=2;ctx.stroke();
  for(let i=0;i<=24;i++){const a=Math.PI*.80+(Math.PI*1.40)*(i/24);const major=i%4===0;const r1=r-8,r2=major?r-28:r-20;line(cx+Math.cos(a)*r1,cy+Math.sin(a)*r1,cx+Math.cos(a)*r2,cy+Math.sin(a)*r2,major?'rgba(221,242,252,.80)':'rgba(116,164,191,.45)',major?2:1);if(major){const val=i*5;mtext(val,cx+Math.cos(a)*(r-48),cy+Math.sin(a)*(r-48)+5,15,C.white,800,'center');}}
  const glass=ctx.createRadialGradient(cx,cy-30,20,cx,cy,140);glass.addColorStop(0,'rgba(13,43,62,.24)');glass.addColorStop(1,'rgba(2,8,14,.72)');ctx.fillStyle=glass;ctx.beginPath();ctx.arc(cx,cy,139,0,Math.PI*2);ctx.fill();
  mtext(spd,cx,cy+34,94,C.white,900,'center');text('km/h',cx,cy+65,22,'#9bb1c2',900,'center');
  mtext(rpm.toLocaleString('en-US')+' RPM',cx,cy+90,18,C.cyan,900,'center');

  // Center Status Ring (Throttle / Regen / Ready) — ganti lingkaran merah statis lama dengan indikator hidup
  const ringY = cy+144;
  const ringCol = isRegen ? C.green : (thr!=null && thr>5 ? C.cyan : (btOk ? C.blue : C.muted));
  ctx.beginPath();ctx.arc(cx,ringY,44,0,Math.PI*2);ctx.fillStyle='rgba(4,8,12,.92)';ctx.fill();
  ctx.strokeStyle='rgba(255,255,255,.12)';ctx.lineWidth=6;ctx.stroke();
  if(thr!=null && thr>0){
    ctx.beginPath();ctx.arc(cx,ringY,44,-Math.PI/2,-Math.PI/2+(Math.PI*2)*(thr/100));
    ctx.strokeStyle=ringCol;ctx.lineWidth=6;ctx.stroke();
  } else {
    ctx.beginPath();ctx.arc(cx,ringY,44,0,Math.PI*2);
    ctx.strokeStyle=ringCol;ctx.lineWidth=4;ctx.stroke();
  }
  const ringLabel = isRegen ? 'REGEN' : (thr!=null ? `${thr}%` : (btOk ? 'READY' : 'STBY'));
  const ringSub = isRegen ? 'BRAKE' : (thr!=null ? 'THR' : 'MOTOR');
  mtext(ringLabel,cx,ringY+4,thr!=null&&!isRegen?20:14,ringCol,900,'center');
  text(ringSub,cx,ringY+18,9,C.muted,800,'center');
  line(cx-190,ringY,cx-68,ringY,ringCol,1.5);line(cx+68,ringY,cx+190,ringY,ringCol,1.5);

  if(dashNavRunning){
    dashModeNavArrow(ctx,cx,cy+224,dashNav,C);
    mtext(dashNav.distStr,cx,cy+276,34,C.green,900,'center');
    let instrLine = dashNav.instr.charAt(0).toUpperCase()+dashNav.instr.slice(1);
    if(dashNav.streetName) instrLine += ' ke '+dashNav.streetName;
    fitText(instrLine,cx,cy+302,420,17,11,C.white,700,'center',false);
  } else {
    fitText(loc,cx,cy+224,390,26,13,C.white,900,'center',true);
  }
  ctx.restore();

  // RIGHT POWER
  const rpAccent = (isRegen||isCharging) ? C.green : C.blue;
  panel(1038,94,462,190,rpAccent);bolt(1072,117);
  text(isRegen?'REGEN POWER':(isCharging?'CHARGING':'LIVE POWER'),1110,133,16,isRegen?C.green:C.cyan,900);
  mtext(powerKw!=null?powerKw.toFixed(1):'0.0',1110,190,61,C.white,900);text('kW',1230,188,24,isRegen?C.green:C.cyan,900);
  line(1356,119,1356,260,'rgba(99,151,178,.55)',1);
  text('CURRENT',1381,136,12,C.muted,900);mtext(ibat!=null?ibat.toFixed(0)+' A':'0 A',1381,164,27,C.cyan,900);
  text('VOLTAGE',1381,201,12,C.muted,900);mtext(vbat!=null?vbat.toFixed(0)+' V':'0 V',1381,229,27,C.cyan,900);
  for(let i=0;i<16;i++){ctx.fillStyle=i<Math.min(16,Math.round((powerKw||0)/8*16))?(isRegen?C.green:C.blue):'rgba(83,126,151,.34)';ctx.fillRect(1110+i*18,239,14,12);}

  if(full){
    // RIGHT DETAIL (LENGKAP)
    panel(1038,300,462,222,C.blue);text('⌘',1070,342,25,C.cyan,900);text('DETAIL TRIP',1110,339,16,C.cyan,900);
    line(1268,361,1268,497,'rgba(75,132,162,.65)',1);
    gaugeIcon(1095,391,C.cyan);mtext(`${avg.toFixed(0)} km/h`,1140,398,25,C.white,900);text('AVG',1140,418,12,C.muted,800);
    gaugeIcon(1300,391,C.cyan);mtext(`${max.toFixed(0)} km/h`,1345,398,25,C.white,900);text('MAX',1345,418,12,C.muted,800);
    line(1068,438,1235,438,'rgba(76,130,157,.55)',1);line(1300,438,1468,438,'rgba(76,130,157,.55)',1);
    text('↻',1073,481,31,C.green,900);mtext(`${regen.toFixed(0)}%`,1140,480,25,C.white,900);text('REGEN',1140,500,12,C.muted,800);
    battery(1290,456,.45,C.white);mtext(soh!=null?`${soh}%`:'—',1345,480,25,C.white,900);text('SOH',1345,500,12,C.muted,800);

    // RIGHT EFFICIENCY
    panel(1038,538,462,82,C.green);leaf(1070,552);text('EFFICIENCY',1110,568,15,C.green,900);
    ctx.fillStyle='rgba(82,119,143,.56)';ctx.fillRect(1070,586,336,14);
    const fill=eff!=null?Math.max(0,Math.min(1,1-(eff/100))):0;
    ctx.fillStyle=C.green;ctx.fillRect(1070,586,336*fill,14);
    text(eff!=null?`${eff.toFixed(0)} Wh/km`:'—',1476,599,14,C.white,900,'right');
  } else {
    // MODE RINGKAS: Energy Flow animasi + Suhu & Efisiensi ringkas (tanpa kotak penutup gelap)
    dashModeDrawEnergyFlow(ctx, 1038, 304, 462, pSigned, ibat, spd, C);
    panel(1038,376,462,138,C.green);
    text('THERMAL & EFISIENSI',1068,408,13,C.green,900);
    text('MOTOR',1068,440,11,C.muted,800);mtext(tmot!=null?`${Math.round(tmot)}°C`:'—',1068,476,26,tempColor(tmot,70,88),900);
    text('BATERAI',1212,440,11,C.muted,800);mtext(tbat!=null?`${Math.round(tbat)}°C`:'—',1212,476,26,tempColor(tbat,48,58),900);
    text('EFISIENSI',1356,440,11,C.muted,800);mtext(eff!=null?`${eff.toFixed(0)} Wh/km`:'—',1356,476,22,C.cyan,900);
  }

  // Footer signature
  text('RIDE',1205,659,11,C.muted,900);text('•',1250,659,11,C.blue,900);text('EXPLORE',1270,659,11,C.muted,900);text('•',1362,659,11,C.blue,900);text('REPEAT',1382,659,11,C.muted,900);
  if(typeof _dashDrawLiveBadges==='function') _dashDrawLiveBadges(ctx, variant, C, spd);
  ctx.restore();
}

// PARKED_KEY dipindah lebih awal ke atas file (dipakai updateLocationCardNew()
// yg jalan duluan saat page load, sebelum blok <script> ini sempat dieksekusi).
let _lastAutoPinAt = 0;
function _commitParkedLocation(lat, lng, opts){
  const o = opts || {};
  const data = {
    lat,
    lng,
    ts : Date.now(),
    trip: motoData.trip || 0,
    odo : motoData.odo  || 0,
    auto: !!o.auto,
    reason: o.reason || ''
  };
  localStorage.setItem(PARKED_KEY, JSON.stringify(data));
  updateParkedCard();
  if(typeof updateLocationCardNew === 'function') updateLocationCardNew();
  if(typeof _spOnParkedLocationCommitted === 'function') _spOnParkedLocationCommitted(data);
}

function saveParkedLocation(opts){
  const o = opts || {};
  let savedImmediate = false;
  if(userLat!=null && userLng!=null && (Date.now() - (userPosTs||0)) < 300000){
    _commitParkedLocation(userLat, userLng, o);
    savedImmediate = true;
  }
  if(!navigator.geolocation){
    console.warn('saveParkedLocation: navigator.geolocation gak tersedia di origin ini');
    return savedImmediate;
  }
  navigator.geolocation.getCurrentPosition(pos=>{
    _commitParkedLocation(pos.coords.latitude, pos.coords.longitude, o);
    if(!savedImmediate && o.notifyToast){
      showToast('📍 Lokasi parkir otomatis tersimpan');
    }
  }, err=>{
    console.error('saveParkedLocation gagal (code '+err.code+'): '+err.message+
      ' — 1=PERMISSION_DENIED, 2=POSITION_UNAVAILABLE, 3=TIMEOUT');
    if(err.code === err.TIMEOUT){
      navigator.geolocation.getCurrentPosition(pos=>{
        _commitParkedLocation(pos.coords.latitude, pos.coords.longitude, o);
        if(!savedImmediate && o.notifyToast){
          showToast('📍 Lokasi parkir otomatis tersimpan');
        }
        console.warn('saveParkedLocation: berhasil via retry low-accuracy');
      }, err2=>{
        console.error('saveParkedLocation retry low-accuracy juga gagal (code '+err2.code+'): '+err2.message);
      }, { enableHighAccuracy:false, timeout:8000 });
    }
  }, { enableHighAccuracy:true, timeout:8000 });
  return savedImmediate;
}

function autoPinParkedLocation(reason){
  const now = Date.now();
  if(now - _lastAutoPinAt < 15000) return;
  const connAt = reason === 'esp32_disconnect'
    ? (window._esp32ConnectedAt || 0)
    : (reason === 'fardriver_disconnect' ? (typeof _fdConnectedAt!=='undefined'?_fdConnectedAt:0) : (window._btConnectedAt || 0));
  const sawLiveData = !!(window._motorLastDataAt && connAt && window._motorLastDataAt >= connAt);
  const longSession = connAt > 0 && (now - connAt) > 8000;
  const movedTrip = (typeof getTripKm==='function' && getTripKm() > 0.05);
  if(!longSession && !sawLiveData && !movedTrip) return;

  _lastAutoPinAt = now;
  const savedFast = saveParkedLocation({ auto: true, reason: reason || 'auto', notifyToast: true });
  log('📍 Auto-pin lokasi parkir (' + (reason || 'disconnect') + ')', 'sys');
  if(savedFast){
    showToast('📍 Lokasi parkir otomatis tersimpan');
  }
}

function updateParkedCard(){
  const raw  = localStorage.getItem(PARKED_KEY);
  const card = document.getElementById('parkedCard');
  const sub  = document.getElementById('parkedSub');
  if(!card) return;
  if(!raw){ card.classList.remove('show'); return; }
  const d = JSON.parse(raw);
  const ago = Math.round((Date.now()-d.ts)/60000);
  const agoStr = ago < 60 ? `${ago} mnt lalu` : `${Math.floor(ago/60)}j ${ago%60}m lalu`;
  sub.textContent = `${d.auto?'Otomatis · ':''}${d.lat.toFixed(5)}, ${d.lng.toFixed(5)} · ${agoStr}`;
  card.classList.add('show');
}

function navigateToParked(){
  const raw = localStorage.getItem(PARKED_KEY);
  if(!raw){ showToast('Lokasi parkir belum tersimpan'); return; }
  const { lat, lng } = JSON.parse(raw);
  // Open in Mapbox nav tab
  if(typeof setDestination === 'function'){
    switchTab('navigasi', document.querySelectorAll('.tab')[2]);
    setTimeout(()=> setDestination(lng, lat, 'Motor Saya 🏍️'), 400);
  } else {
    window.open(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`, '_blank');
  }
}

// ════════════════════════════════════════
// ── CHARGE LIMIT ALERT ──
// ════════════════════════════════════════
let _chargeLimitFired = false;

function checkChargeLimit(soc){
  const limit = parseFloat(localStorage.getItem('charge_limit_pct')) || 100;
  if(limit >= 100) return;
  const isCharging = isConnected && (motoData.spd||0) <= 1 && (getEffIbat()||0) > 0;
  if(!isCharging){ _chargeLimitFired = false; return; }
  if(soc >= limit && !_chargeLimitFired){
    _chargeLimitFired = true;
    notify('🔋 Batas Charge Tercapai', `SOC sudah ${soc}% — segera cabut charger untuk menjaga kesehatan baterai.`);
    if(navigator.vibrate) navigator.vibrate([500,200,500]);
    showToast(`🔋 SOC ${soc}% — cabut charger!`);
  }
  if(soc < limit - 5) _chargeLimitFired = false; // reset kalau SOC turun lagi (new charge session)
}

// ════════════════════════════════════════
// ── EFFICIENCY TREND ──
// ════════════════════════════════════════
function renderEfficiencyTrend(){
  const hist = getTripHistory().filter(t => t.efficiency && t.efficiency > 0);
  const badge = document.getElementById('effTrendBadge');
  if(!badge || hist.length < 4) return;

  const recent = hist.slice(0, Math.min(5, Math.floor(hist.length/2)));
  const older  = hist.slice(recent.length, recent.length * 2);
  if(!older.length) return;

  const avgRecent = recent.reduce((s,t)=>s+t.efficiency,0) / recent.length;
  const avgOlder  = older.reduce((s,t)=>s+t.efficiency,0)  / older.length;
  // Lower Wh/km = more efficient
  const delta = ((avgOlder - avgRecent) / avgOlder) * 100; // positive = more efficient recently

  badge.style.display = '';
  if(Math.abs(delta) < 2){ badge.className='eff-trend flat'; badge.textContent='→ stabil'; }
  else if(delta > 0)     { badge.className='eff-trend up';   badge.textContent=`↑ ${delta.toFixed(0)}%`; }
  else                   { badge.className='eff-trend down';  badge.textContent=`↓ ${Math.abs(delta).toFixed(0)}%`; }
}

// ════════════════════════════════════════
// ── RIDE LOCK ──
// ════════════════════════════════════════
let _lockClockTimer  = null;
let _unlockHoldTimer = null;
let _unlockInterval  = null;
let _lockActive      = false;

function activateRideLock(){
  _lockActive = true;
  acquireWakeLock();
  document.getElementById('rideLockOverlay').classList.add('active');
  updateLockClock();
  updateLockData();
  _lockClockTimer = setInterval(()=>{ updateLockClock(); updateLockData(); }, 1000);
  // Reset progress ring
  const prog = document.getElementById('rloProgCircle');
  if(prog) prog.style.strokeDashoffset = '201';
}

function deactivateRideLock(){
  _lockActive = false;
  document.getElementById('rideLockOverlay').classList.remove('active');
  clearInterval(_lockClockTimer);
  clearInterval(_unlockInterval);
  clearTimeout(_unlockHoldTimer);
  _lockClockTimer = null;
}

function updateLockClock(){
  const now  = new Date();
  const hh   = String(now.getHours()).padStart(2,'0');
  const mm   = String(now.getMinutes()).padStart(2,'0');
  const days = ['Minggu','Senin','Selasa','Rabu','Kamis','Jumat','Sabtu'];
  const months = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
  const el = document.getElementById('rloTime');
  const de = document.getElementById('rloDate');
  if(el) el.textContent = `${hh}:${mm}`;
  if(de) de.textContent = `${days[now.getDay()]}, ${now.getDate()} ${months[now.getMonth()]}`;
}

function updateLockData(){
  const sEl = document.getElementById('rloSpd');
  const bEl = document.getElementById('rloBatt');
  const rEl = document.getElementById('rloRange');
  if(sEl) sEl.textContent = (motoData.spd!=null?motoData.spd:0);
  if(bEl) bEl.textContent = (getEffSoc()!=null?getEffSoc():'—');
  if(rEl) rEl.textContent = motoData.range != null ? Math.round(motoData.range) : '—';
  // Speed color
  if(sEl && motoData.spd != null){
    sEl.style.color = motoData.spd > 80 ? 'var(--danger)' : motoData.spd > 60 ? 'var(--warning)' : '#fff';
  }
}

// Hold-to-unlock: 2-second hold with progress ring animation
let _holdProgress = 0;
const HOLD_DURATION = 2000; // ms
const HOLD_STEPS    = 40;   // update tiap 50ms

function startUnlockHold(){
  _holdProgress = 0;
  const prog = document.getElementById('rloProgCircle');
  const step = HOLD_DURATION / HOLD_STEPS;

  _unlockInterval = setInterval(()=>{
    _holdProgress += step;
    const pct = Math.min(1, _holdProgress / HOLD_DURATION);
    if(prog) prog.style.strokeDashoffset = String(201 - 201 * pct);
    if(pct >= 1){
      clearInterval(_unlockInterval);
      deactivateRideLock();
      if(navigator.vibrate) navigator.vibrate(100);
    }
  }, step);
}

function cancelUnlockHold(){
  clearInterval(_unlockInterval);
  _holdProgress = 0;
  const prog = document.getElementById('rloProgCircle');
  // Animate back to empty
  if(prog){
    prog.style.transition = 'stroke-dashoffset .3s ease';
    prog.style.strokeDashoffset = '201';
    setTimeout(()=>{ prog.style.transition = 'stroke-dashoffset .05s linear'; }, 350);
  }
}

function renderMaintHistory(history){
  const el = document.getElementById('maintHistList');
  if(!el) return;
  if(!history.length){ el.innerHTML='<div style="font-size:12px;color:var(--muted);padding:8px 0">Belum ada catatan servis.</div>'; return; }
  el.innerHTML = history.map(h=>{
    const d = new Date(h.date).toLocaleDateString('id-ID',{day:'2-digit',month:'short',year:'numeric'});
    return `<div class="maint-hist-item"><div><div style="font-weight:600">${h.odo.toLocaleString('id-ID')} km</div><div style="font-size:10px;color:var(--muted)">${h.note}</div></div><div style="font-size:11px;color:var(--muted)">${d}</div></div>`;
  }).join('');
}

// ════════════════════════════════════════
// ── FUEL SAVINGS TRACKER ──
// ════════════════════════════════════════
function calcFuelSavings(){
  const hist = getTripHistory();
  const tarif = getElectricityTariffIdr();
  const ice = getIceBenchmark();
  if(!hist.length) return { savings:0, liters:0, co2:0, totalKm:0, tarif, ice };
  const totalKm   = hist.reduce((s,t)=>s+(t.distance||0),0);
  const totalWh   = hist.reduce((s,t)=>s+(t.energyWh||0),0);
  const elecCost  = (totalWh/1000)*tarif;
  const liters    = totalKm / ice.kmPerLiter;
  const petrolCost= liters * ice.pricePerLiter;
  const savings   = Math.max(0, petrolCost - elecCost);
  return { savings, liters, co2: liters * ice.co2PerLiterKg, totalKm, tarif, ice };
}
function renderFuelSavings(){
  const s = calcFuelSavings();
  const fmt = n => n>=1e6?'Rp '+(n/1e6).toFixed(1)+' jt':'Rp '+Math.round(n).toLocaleString('id-ID');
  const rpEl  = document.getElementById('savingsRp');
  const litEl = document.getElementById('savingsLiter');
  const co2El = document.getElementById('savingsCo2');
  const noteEl= document.getElementById('savingsBenchmarkNote');
  if(rpEl)  rpEl.innerHTML  = fmt(s.savings)+' <span>hemat</span>';
  if(litEl) litEl.textContent = s.liters.toFixed(1)+' L';
  if(co2El) co2El.textContent = s.co2.toFixed(1)+' kg';
  if(noteEl && s.ice){
    noteEl.textContent = `vs bensin ${s.ice.kmPerLiter} km/L · Rp ${Math.round(s.ice.pricePerLiter).toLocaleString('id-ID')}/L · PLN Rp ${Math.round(s.tarif).toLocaleString('id-ID')}/kWh`;
  }
}

