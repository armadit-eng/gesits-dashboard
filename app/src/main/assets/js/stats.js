// ═══════════════════════════════════════════
// STATS PAGE — GRAFIK, GAMIFIKASI, BATERAI
// ═══════════════════════════════════════════

// ── MINI CHART ENGINE (canvas, no lib) ──
function drawStatsChart(canvasId, labels, values, color, fillColor){
  const canvas = document.getElementById(canvasId);
  if(!canvas) return;
  const parent = canvas.parentElement;
  const dpr = window.devicePixelRatio || 1;
  const W = parent.offsetWidth, H = parent.offsetHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  canvas.style.width = W+'px'; canvas.style.height = H+'px';
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0,0,W,H);

  const pad = {top:16, right:12, bottom:24, left:36};
  const cW = W - pad.left - pad.right;
  const cH = H - pad.top - pad.bottom;
  const max = Math.max(...values, 1);

  const p = _chartPalette();
  const resolvedCol = _resolveCanvasColor(color, p.green);
  const resolvedFill = _resolveCanvasColor(fillColor, `rgba(${p.greenRgb},0.14)`);

  // Grid
  ctx.strokeStyle = p.grid; ctx.lineWidth = 1;
  [0,.5,1].forEach(t => {
    const y = pad.top + cH*(1-t);
    ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(W-pad.right, y); ctx.stroke();
    ctx.fillStyle=p.label; ctx.font='9px Inter,sans-serif'; ctx.textAlign='right';
    ctx.fillText(Math.round(max*t), pad.left-4, y+3);
  });

  if(values.length < 2){
    ctx.fillStyle=p.label; ctx.font='11px Inter,sans-serif'; ctx.textAlign='center';
    ctx.fillText('Belum cukup data', W/2, H/2); return;
  }

  const pts = values.map((v,i) => ({
    x: pad.left + (i/(values.length-1)) * cW,
    y: pad.top + cH * (1 - v/max)
  }));

  // Fill
  ctx.beginPath(); ctx.moveTo(pts[0].x, pad.top+cH);
  pts.forEach(pt => ctx.lineTo(pt.x, pt.y));
  ctx.lineTo(pts[pts.length-1].x, pad.top+cH);
  ctx.closePath(); ctx.fillStyle = resolvedFill; ctx.fill();

  // Line
  ctx.beginPath(); pts.forEach((pt,i) => i===0 ? ctx.moveTo(pt.x,pt.y) : ctx.lineTo(pt.x,pt.y));
  ctx.strokeStyle = resolvedCol; ctx.lineWidth = 2.5; ctx.lineJoin = 'round'; ctx.stroke();

  // Dots + x labels
  pts.forEach((pt,i) => {
    ctx.beginPath(); ctx.arc(pt.x, pt.y, 3, 0, Math.PI*2);
    ctx.fillStyle = resolvedCol; ctx.fill();
    ctx.fillStyle=p.labelStrong; ctx.font='9px Inter,sans-serif'; ctx.textAlign='center';
    ctx.fillText(labels[i], pt.x, H-4);
  });
}

// ── LEVELS ──
const GM_LEVELS = [
  {name:'Pemula', min:0, max:200},
  {name:'Penjelajah', min:200, max:500},
  {name:'Eco Rider', min:500, max:1000},
  {name:'Maestro', min:1000, max:2000},
  {name:'Legenda ⚡', min:2000, max:Infinity},
];

// ── BADGES ──
const GM_BADGES = [
  {id:'first',  icon:'🌱', name:'Trip Pertama', desc:'Selesaikan 1 trip', check:s=>s.trips>=1},
  {id:'km10',   icon:'🛣️', name:'10 km',        desc:'Total 10 km',       check:s=>s.totalKm>=10},
  {id:'km50',   icon:'🏁', name:'50 km',        desc:'Total 50 km',       check:s=>s.totalKm>=50},
  {id:'km100',  icon:'🗺️', name:'100 km',       desc:'Total 100 km',      check:s=>s.totalKm>=100},
  {id:'eco5',   icon:'🌿', name:'Eco Rider',    desc:'5 trip <40 Wh/km',  check:s=>s.ecoTrips>=5},
  {id:'score80',icon:'⭐', name:'Top Scorer',   desc:'Score rata² ≥80',   check:s=>s.avgScore>=80},
  {id:'regen',  icon:'♻️', name:'Regen Master', desc:'50 Wh total regen', check:s=>s.totalRegen>=50},
  {id:'charge5',icon:'🔌', name:'Charge Rajin', desc:'5× catat pengisian',check:s=>s.charges>=5},
  {id:'km200',  icon:'🚀', name:'200 km',       desc:'Total 200 km',      check:s=>s.totalKm>=200},
];

// ── ALARMS ──
const BM_ALARMS = [
  {id:'soc-low',     label:'SOC Rendah',            sub:'Notif saat SOC < 20%',      default:true},
  {id:'temp-high',   label:'Suhu Baterai Tinggi',   sub:'Notif saat TBAT > 45°C',    default:false},
  {id:'soh-low',     label:'SOH Menurun',           sub:'Notif saat SOH < 75%',      default:true},
  {id:'thermal-tts', label:'Suara Peringatan Suhu', sub:'TTS otomatis saat Inverter/Motor/Baterai panas', default:true},
];

// Saklar utama alarm baterai (default AKTIF). Berguna untuk baterai rakitan tanpa CAN bus:
// MID tidak mengirim data baterai sehingga SOC terbaca 0% dan alarm SOC rendah terus berbunyi.
function bmAlarmsMasterOn(){ try{ return localStorage.getItem('bm_alarms_master')!=='0'; }catch(e){ return true; } }
function bmSetAlarmsMaster(on){
  try{ localStorage.setItem('bm_alarms_master', on?'1':'0'); }catch(e){}
  renderBmAlarms();
  showToast(on?'🔔 Alarm baterai diaktifkan':'🔕 Semua alarm baterai dimatikan');
}
function bmGetAlarms(){ try{return JSON.parse(localStorage.getItem('bm_alarms')||'null');}catch{return null;} }
function bmSaveAlarms(s){ localStorage.setItem('bm_alarms', JSON.stringify(s)); }
function bmToggleAlarm(id){
  let st = bmGetAlarms() || BM_ALARMS.reduce((o,a)=>({...o,[a.id]:a.default}),{});
  st[id] = !st[id];
  bmSaveAlarms(st);
  renderBmAlarms();
}
function renderBmAlarms(){
  const defs = BM_ALARMS.reduce((o,a)=>({...o,[a.id]:a.default}),{});
  const st = {...defs, ...(bmGetAlarms()||{})};
  const master = bmAlarmsMasterOn();
  const masterRow = `
    <div class="bm-alarm-row" style="border-bottom:1px solid var(--border);padding-bottom:10px;margin-bottom:6px">
      <div>
        <div style="font-size:13px;font-weight:700">Aktifkan alarm baterai</div>
        <div style="font-size:11px;color:var(--muted)">Matikan jika baterai rakitan tanpa CAN bus (data SOC tidak terbaca)</div>
      </div>
      <button class="bm-toggle ${master?'on':''}" onclick="bmSetAlarmsMaster(${master?'false':'true'})"></button>
    </div>`;
  document.getElementById('bm-alarm-list').innerHTML = masterRow + `<div style="${master?'':'opacity:.4;pointer-events:none'}">` + BM_ALARMS.map(a=>`
    <div class="bm-alarm-row">
      <div>
        <div style="font-size:13px;font-weight:500">${a.label}</div>
        <div style="font-size:11px;color:var(--muted)">${a.sub}</div>
      </div>
      <button class="bm-toggle ${st[a.id]?'on':''}" onclick="bmToggleAlarm('${a.id}')"></button>
    </div>`).join('') + `</div>`;
}

function openChargeLogModal(){
  const curSoc = getEffSoc()!=null ? Math.round(getEffSoc()) : 100;
  const log = JSON.parse(localStorage.getItem('bm_charge_log')||'[]');
  const fromDef = Math.max(0, Math.min(curSoc, curSoc > 40 ? curSoc - 35 : 20));
  document.getElementById('chgSocFrom').value = fromDef;
  document.getElementById('chgSocTo').value = curSoc;
  updateChargeModalCalc();
  document.getElementById('chargeLogModal').classList.add('show');
}
function updateChargeModalCalc(){
  const f = Math.max(0, Math.min(100, parseFloat(document.getElementById('chgSocFrom').value)||0));
  const t = Math.max(0, Math.min(100, parseFloat(document.getElementById('chgSocTo').value)||0));
  const dSoc = Math.max(0, t - f);
  const capWh = (typeof getFullCapacityWh==='function' ? getFullCapacityWh() : 1440) || 1440;
  const estKwh = (dSoc / 100) * (capWh / 1000);
  document.getElementById('chgKwhInput').value = estKwh.toFixed(2);
  updateChargeModalCost();
}
function updateChargeModalCost(){
  const kwh = Math.max(0, parseFloat(document.getElementById('chgKwhInput').value)||0);
  const tarif = Math.max(0, parseFloat(document.getElementById('chgTarifInput').value)||1699);
  const cost = Math.round(kwh * tarif);
  document.getElementById('chgEstCostPreview').textContent = 'Estimasi biaya: Rp ' + cost.toLocaleString('id-ID');
}
function saveChargeLogFromModal(){
  const socFrom = Math.max(0, Math.min(100, Math.round(parseFloat(document.getElementById('chgSocFrom').value)||0)));
  const soc = Math.max(0, Math.min(100, Math.round(parseFloat(document.getElementById('chgSocTo').value)||100)));
  const kwh = Math.max(0, parseFloat(document.getElementById('chgKwhInput').value)||0);
  const tarif = Math.max(0, parseFloat(document.getElementById('chgTarifInput').value)||1699);
  const costRp = Math.round(kwh * tarif);
  bmLogCharge({ soc, socFrom, kwh: Number(kwh.toFixed(2)), costRp });
  closeModal('chargeLogModal');
}
function bmLogCharge(extra){
  const list = JSON.parse(localStorage.getItem('bm_charge_log')||'[]');
  const soc = extra && extra.soc!=null ? extra.soc : (getEffSoc()!=null ? getEffSoc() : 100);
  const entry = {
    soc,
    socFrom: extra && extra.socFrom!=null ? extra.socFrom : null,
    kwh: extra && extra.kwh!=null ? extra.kwh : null,
    costRp: extra && extra.costRp!=null ? extra.costRp : null,
    ts: Date.now()
  };
  list.unshift(entry);
  if(list.length>30) list.pop();
  localStorage.setItem('bm_charge_log', JSON.stringify(list));
  const gs = JSON.parse(localStorage.getItem('gm_stats')||'{}');
  gs.charges = (gs.charges||0) + 1;
  localStorage.setItem('gm_stats', JSON.stringify(gs));
  renderBmChargeLog();
  showToast('🔌 Pengisian dicatat!');
}
function deleteBmChargeItem(idx){
  const list = JSON.parse(localStorage.getItem('bm_charge_log')||'[]');
  if(idx < 0 || idx >= list.length) return;
  list.splice(idx, 1);
  localStorage.setItem('bm_charge_log', JSON.stringify(list));
  renderBmChargeLog();
}
function renderBmChargeLog(){
  const list = JSON.parse(localStorage.getItem('bm_charge_log')||'[]');
  const el = document.getElementById('bm-charge-log');
  if(!list.length){
    el.innerHTML='<div style="color:var(--muted);font-size:13px;text-align:center;padding:14px">Belum ada log pengisian</div>';
    return;
  }
  const totKwh = list.reduce((s,l)=>s+(Number(l.kwh)||0),0);
  const totCost = list.reduce((s,l)=>s+(Number(l.costRp)||0),0);
  const sumBar = totKwh > 0
    ? `<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--muted);padding-bottom:8px;margin-bottom:6px;border-bottom:1px solid var(--border)">
         <span>Total ${list.length}× cas · <b>${totKwh.toFixed(2)} kWh</b></span>
         <span style="color:var(--green);font-weight:700">Rp ${Math.round(totCost).toLocaleString('id-ID')}</span>
       </div>`
    : '';
  el.innerHTML = sumBar + list.slice(0,8).map((l,idx)=>{
    const rangeTxt = (l.socFrom!=null) ? `${l.socFrom}% → ${l.soc}%` : `hingga ${l.soc}%`;
    const metaTxt = [
      new Date(l.ts).toLocaleDateString('id-ID',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}),
      (l.kwh!=null && l.kwh>0) ? `${Number(l.kwh).toFixed(2)} kWh` : null,
      (l.costRp!=null && l.costRp>0) ? `Rp ${Math.round(l.costRp).toLocaleString('id-ID')}` : null
    ].filter(Boolean).join(' · ');
    return `
      <div class="bm-log-item">
        <div>
          <div style="font-weight:600">Pengisian ${rangeTxt}</div>
          <div style="color:var(--muted);font-size:11px">${metaTxt}</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          <span style="color:var(--green);font-weight:600">🔌</span>
          <button type="button" onclick="deleteBmChargeItem(${idx})" style="background:none;border:none;color:var(--muted);cursor:pointer;font-size:13px;padding:2px 4px" title="Hapus">✕</button>
        </div>
      </div>`;
  }).join('');
}

// ── PENGINGAT SERVIS BERKALA (multi-komponen) ──
function _getServiceRefOdo(){
  if(typeof motoData!=='undefined' && motoData.odo > 0) return motoData.odo;
  const a = parseFloat(localStorage.getItem('app_odo_good') || localStorage.getItem('app_odo') || localStorage.getItem('last_known_odo') || '0');
  return Number.isFinite(a) && a > 0 ? a : 0;
}
function getServiceReminders(){
  try{
    const raw = localStorage.getItem('service_reminders');
    if(raw){
      const parsed = JSON.parse(raw);
      if(Array.isArray(parsed)) return parsed;
    }
  }catch(e){}
  const baseOdo = Math.round(_getServiceRefOdo());
  const defs = [
    { id:'rem_brake', name:'Kampas Rem & Kaliper', intervalKm:3000, lastOdo:baseOdo },
    { id:'rem_oil',   name:'Oli Gardan / Gear',    intervalKm:5000, lastOdo:baseOdo },
    { id:'rem_par',   name:'Cek Soket & Kabel Paralel Baterai', intervalKm:1500, lastOdo:baseOdo },
    { id:'rem_belt',  name:'V-Belt / Bearing Roda', intervalKm:8000, lastOdo:baseOdo },
  ];
  try{ localStorage.setItem('service_reminders', JSON.stringify(defs)); }catch(e){}
  return defs;
}
function saveServiceReminders(list){
  localStorage.setItem('service_reminders', JSON.stringify(list));
}
function markServiceDone(id){
  const list = getServiceReminders();
  const item = list.find(x=>x.id===id);
  if(!item) return;
  const odo = Math.round(_getServiceRefOdo());
  item.lastOdo = odo;
  item.lastDoneTs = Date.now();
  saveServiceReminders(list);
  renderServiceReminders();
  showToast(`✓ Servis "${item.name}" dicatat di ODO ${odo.toLocaleString('id-ID')} km`);
}
function deleteServiceReminder(id){
  const list = getServiceReminders().filter(x=>x.id!==id);
  saveServiceReminders(list);
  renderServiceReminders();
}
function openServiceReminderModal(){
  document.getElementById('svcNameInput').value = '';
  document.getElementById('svcIntervalInput').value = '3000';
  document.getElementById('svcLastOdoInput').value = Math.round(_getServiceRefOdo());
  document.getElementById('serviceReminderModal').classList.add('show');
}
function saveNewServiceReminder(){
  const name = (document.getElementById('svcNameInput').value||'').trim();
  const intervalKm = Math.max(100, Math.round(parseFloat(document.getElementById('svcIntervalInput').value)||3000));
  const lastOdo = Math.max(0, Math.round(parseFloat(document.getElementById('svcLastOdoInput').value)||0));
  if(!name){ showToast('Isi nama servis terlebih dahulu'); return; }
  const list = getServiceReminders();
  list.push({ id:'svc_'+Date.now(), name, intervalKm, lastOdo });
  saveServiceReminders(list);
  closeModal('serviceReminderModal');
  renderServiceReminders();
  showToast('🛠️ Jadwal servis ditambahkan');
}
function _buildBmsHealthServiceBanner(){
  const liveDv = (typeof bmsData!=='undefined' && bmsData && bmsData.deltaCellV!=null && Number.isFinite(Number(bmsData.deltaCellV))) ? Number(bmsData.deltaCellV) : null;
  const savedDv = parseFloat(localStorage.getItem('last_bms_delta_v'));
  const dv = liveDv!=null ? liveDv : (Number.isFinite(savedDv) ? savedDv : null);
  if(dv == null) return '';
  const warn = (typeof DELTA_SEL_WARN!=='undefined') ? DELTA_SEL_WARN : 0.05;
  const crit = (typeof DELTA_SEL_CRIT!=='undefined') ? DELTA_SEL_CRIT : 0.08;
  const isLive = liveDv != null;
  const minV = (isLive && Array.isArray(bmsData.cells) && bmsData.cells.length>1) ? Math.min(...bmsData.cells) : parseFloat(localStorage.getItem('last_bms_cell_min'));
  const maxV = (isLive && Array.isArray(bmsData.cells) && bmsData.cells.length>1) ? Math.max(...bmsData.cells) : parseFloat(localStorage.getItem('last_bms_cell_max'));
  const rangeTxt = (Number.isFinite(minV) && Number.isFinite(maxV)) ? ` · ${minV.toFixed(3)}–${maxV.toFixed(3)}V` : '';
  const col = dv>=crit ? 'var(--danger)' : (dv>=warn ? 'var(--warning)' : 'var(--green)');
  const badge = dv>=crit ? 'TIDAK SEIMBANG' : (dv>=warn ? 'PERLU BALANCE' : 'SEHAT');
  const srcTxt = isLive ? 'BMS Live' : 'Tersimpan';
  return `<div style="padding:8px 10px;margin-bottom:8px;border-radius:10px;border:1px solid ${dv>=warn?col:'var(--border)'};background:rgba(255,255,255,.03);display:flex;justify-content:space-between;align-items:center;gap:8px">
    <div>
      <div style="font-size:11.5px;font-weight:800;color:var(--text)"><span class="ui-ico-inline" style="color:${col}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="1" y="6" width="18" height="12" rx="2"/><line x1="23" y1="13" x2="23" y2="11"/></svg></span>Keseimbangan Sel BMS (ΔV)</div>
      <div style="font-size:10px;color:var(--muted)">${srcTxt}${rangeTxt} · batas ${warn.toFixed(2)}V</div>
    </div>
    <div style="text-align:right">
      <div style="font-size:13px;font-weight:800;color:${col}">${dv.toFixed(3)} V</div>
      <div style="font-size:9.5px;font-weight:700;color:${col}">${badge}</div>
    </div>
  </div>`;
}
function renderServiceReminders(){
  const wrap = document.getElementById('service-reminders-list');
  if(!wrap) return;
  const odo = _getServiceRefOdo();
  const list = getServiceReminders();
  let dueCnt = 0;
  list.forEach(item=>{
    const used = Math.max(0, odo - (Number(item.lastOdo)||0));
    const interval = Math.max(100, Number(item.intervalKm)||3000);
    if(interval - used <= 0) dueCnt++;
  });
  const refEl = document.getElementById('svcOdoRef');
  if(refEl){
    const odoTxt = odo > 0 ? `(ODO ${Math.round(odo).toLocaleString('id-ID')} km)` : '';
    refEl.innerHTML = odoTxt + (dueCnt>0 ? ` <span style="color:var(--danger);font-weight:700">· ${dueCnt} jatuh tempo</span>` : '');
  }
  const bmsBanner = _buildBmsHealthServiceBanner();
  if(!list.length){
    wrap.innerHTML = bmsBanner + '<div style="color:var(--muted);font-size:12px;text-align:center;padding:12px">Belum ada pengingat servis. Tekan + Tambah.</div>';
    return;
  }
  wrap.innerHTML = bmsBanner + list.map(item => {
    const used = Math.max(0, odo - (Number(item.lastOdo)||0));
    const interval = Math.max(100, Number(item.intervalKm)||3000);
    const rem = interval - used;
    const pct = Math.min(100, Math.max(0, (used / interval) * 100));
    const isDue = rem <= 0;
    const isWarn = !isDue && rem <= interval * 0.15;
    const col = isDue ? 'var(--danger)' : isWarn ? 'var(--warning)' : 'var(--green)';
    const statusTxt = isDue
      ? `LEWAT ${Math.abs(Math.round(rem)).toLocaleString('id-ID')} km!`
      : `Sisa ${Math.round(rem).toLocaleString('id-ID')} km`;
    const safeId = String(item.id).replace(/[^a-zA-Z0-9_-]/g,'');
    const safeName = String(item.name||'').replace(/[&<>"]/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
    return `
      <div style="padding:8px 0;border-bottom:1px solid var(--border)">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px">
          <div style="font-size:12.5px;font-weight:700;color:var(--text)">${safeName}</div>
          <div style="display:flex;align-items:center;gap:5px;flex-shrink:0">
            <button type="button" onclick="markServiceDone('${safeId}')" style="background:rgba(var(--green-rgb),.14);border:1px solid rgba(var(--green-rgb),.45);color:var(--green);border-radius:6px;padding:3px 7px;font-size:10.5px;font-weight:700;cursor:pointer;font-family:inherit">✓ Selesai</button>
            <button type="button" onclick="deleteServiceReminder('${safeId}')" style="background:none;border:none;color:var(--muted);cursor:pointer;font-size:12px;padding:2px 4px" title="Hapus">✕</button>
          </div>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:10.5px;color:var(--muted);margin-bottom:4px">
          <span>Tiap ${interval.toLocaleString('id-ID')} km · Terakhir ${Math.round(item.lastOdo||0).toLocaleString('id-ID')} km</span>
          <span style="color:${col};font-weight:700">${statusTxt}</span>
        </div>
        <div style="height:5px;background:var(--border);border-radius:4px;overflow:hidden">
          <div style="height:100%;width:${pct.toFixed(1)}%;background:${col};border-radius:4px;transition:width .4s"></div>
        </div>
      </div>`;
  }).join('');
}

function getGmStats(){
  const hist = getTripHistory();
  const totalKm = hist.reduce((s,t)=>s+(t.distance||0), 0);
  const ecoTrips = hist.filter(t=>t.efficiency>0&&t.efficiency<40).length;
  const avgScore = hist.length ? hist.reduce((s,t)=>s+(t.ridingScore||0),0)/hist.length : 0;
  const gs = JSON.parse(localStorage.getItem('gm_stats')||'{}');
  const totalRegen = hist.reduce((s,t)=>s+(t.regenWh||0), 0);
  return {trips:hist.length, totalKm, ecoTrips, avgScore, totalRegen, charges:gs.charges||0};
}

function gmCalcPoints(){
  const hist = getTripHistory();
  return hist.reduce((s,t)=>s+(t.ridingScore||0), 0) +
         hist.reduce((s,t)=>s+Math.round((t.distance||0)*2), 0);
}

function checkGmBadges(){
  const stats = getGmStats();
  const unlocked = JSON.parse(localStorage.getItem('gm_badges')||'[]');
  const prev = [...unlocked];
  GM_BADGES.forEach(b=>{ if(b.check(stats)&&!unlocked.includes(b.id)) unlocked.push(b.id); });
  localStorage.setItem('gm_badges', JSON.stringify(unlocked));
  const newOnes = unlocked.filter(id=>!prev.includes(id));
  if(newOnes.length){
    const b = GM_BADGES.find(x=>x.id===newOnes[0]);
    if(b) showToast(`🎖 Badge baru: ${b.icon} ${b.name}!`);
  }
  return unlocked;
}

// ══════════════════════════════════════════════════════════
// ── REKOR PRIBADI (PR) ──
// ══════════════════════════════════════════════════════════
function fmtPrDate(iso){
  const d = new Date(iso);
  return d.toLocaleDateString('id-ID',{day:'numeric',month:'short',year:'2-digit'});
}

function renderPersonalRecords(){
  const hist = getTripHistory();
  const grid = document.getElementById('prGrid');
  if(!grid) return;
  if(!hist.length){
    grid.innerHTML = `<div class="stat-card" style="grid-column:1/-1;text-align:center;color:var(--muted);font-size:11px;padding:18px 10px">Belum ada trip tersimpan.<br>Rekor muncul setelah trip pertama selesai.</div>`;
    return;
  }
  const byDist  = hist.reduce((a,b)=>(b.distance||0)>(a.distance||0)?b:a, hist[0]);
  const bySpeed = hist.reduce((a,b)=>(b.maxSpeed||0)>(a.maxSpeed||0)?b:a, hist[0]);
  const effTrips = hist.filter(t=>t.efficiency>0 && (t.distance||0)>0.5);
  const byEff = effTrips.length ? effTrips.reduce((a,b)=>b.efficiency<a.efficiency?b:a, effTrips[0]) : null;
  const byScore = hist.reduce((a,b)=>(b.ridingScore||0)>(a.ridingScore||0)?b:a, hist[0]);

  const cards = [
    {icon:'road', label:'Jarak Terjauh',     val:(byDist.distance||0).toFixed(1)+' km',        date:byDist.date},
    {icon:'bolt', label:'Top Speed',         val:(bySpeed.maxSpeed||0).toFixed(0)+' km/h',      date:bySpeed.date},
    {icon:'battery', label:'Efisiensi Terbaik', val: byEff ? byEff.efficiency.toFixed(1)+' Wh/km' : '—', date: byEff ? byEff.date : null},
    {icon:'trophy', label:'Skor Tertinggi',    val: byScore.ridingScore!=null ? byScore.ridingScore : '—', date:byScore.date},
  ];
  grid.innerHTML = cards.map(c=>`
    <div class="stat-card">
      <div class="stat-label"><span class="stats-ui-icon">${statsSvgIcon(c.icon)}</span>${c.label}</div>
      <div class="stat-value" style="font-size:18px">${c.val}</div>
      <div class="stat-sub">${c.date?fmtPrDate(c.date):'—'}</div>
    </div>`).join('');
}

// ══════════════════════════════════════════════════════════
// ── RINGKASAN PERIODE (MINGGUAN/BULANAN, ALA STRAVA) ──
// ══════════════════════════════════════════════════════════
let _statsPeriodMode = 'week';

// Kunci ISO-week (Senin sbg awal minggu) buat pengelompokan konsisten
function _isoWeekKey(d){
  const dt = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = (dt.getUTCDay()+6)%7; // Senin=0
  dt.setUTCDate(dt.getUTCDate()-day);
  return dt.toISOString().slice(0,10);
}
function _monthKey(d){
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');
}

function switchStatsPeriod(mode){
  _statsPeriodMode = mode;
  document.getElementById('periodTabWeek').style.background  = mode==='week'  ? 'var(--green)':'transparent';
  document.getElementById('periodTabWeek').style.color        = mode==='week'  ? 'var(--on-primary)':'var(--muted)';
  document.getElementById('periodTabMonth').style.background = mode==='month' ? 'var(--green)':'transparent';
  document.getElementById('periodTabMonth').style.color       = mode==='month' ? 'var(--on-primary)':'var(--muted)';
  renderPeriodStats();
}

function renderPeriodStats(){
  const hist = getTripHistory();
  const N = _statsPeriodMode === 'week' ? 8 : 6; // 8 minggu / 6 bulan terakhir
  const now = new Date();
  const buckets = []; // {key, label, km, trips}

  for(let i=N-1;i>=0;i--){
    let d, key, label;
    if(_statsPeriodMode==='week'){
      d = new Date(now); d.setDate(d.getDate()-i*7);
      key = _isoWeekKey(d);
      const wStart = new Date(key);
      label = wStart.toLocaleDateString('id-ID',{day:'numeric',month:'short'});
    } else {
      d = new Date(now.getFullYear(), now.getMonth()-i, 1);
      key = _monthKey(d);
      label = d.toLocaleDateString('id-ID',{month:'short'});
    }
    buckets.push({key, label, km:0, trips:0});
  }
  hist.forEach(t=>{
    const d = new Date(t.date);
    const key = _statsPeriodMode==='week' ? _isoWeekKey(d) : _monthKey(d);
    const b = buckets.find(x=>x.key===key);
    if(b){ b.km += (t.distance||0); b.trips += 1; }
  });

  setTimeout(()=>{
    const p = _chartPalette();
    drawStatsChart('statsPeriodChart', buckets.map(b=>b.label), buckets.map(b=>b.km), 'var(--teal)', `rgba(${p.tealRgb},0.14)`);
  }, 50);

  // Bandingkan periode ini vs periode sebelumnya
  const cur = buckets[buckets.length-1];
  const prev = buckets[buckets.length-2];
  const diff = prev.km>0 ? ((cur.km-prev.km)/prev.km*100) : (cur.km>0?100:0);
  const arrow = diff>0.5 ? '▲' : diff<-0.5 ? '▼' : '▬';
  const diffColor = diff>0.5 ? 'var(--green)' : diff<-0.5 ? 'var(--danger)' : 'var(--muted)';
  const periodWord = _statsPeriodMode==='week' ? 'minggu' : 'bulan';

  document.getElementById('periodCompareBox').innerHTML = `
    <div class="stat-card" style="flex:1;padding:10px 12px">
      <div class="stat-label">${periodWord.charAt(0).toUpperCase()+periodWord.slice(1)} Ini</div>
      <div class="stat-value" style="font-size:17px">${cur.km.toFixed(1)} km</div>
      <div class="stat-sub">${cur.trips} trip</div>
    </div>
    <div class="stat-card" style="flex:1;padding:10px 12px">
      <div class="stat-label">Vs ${periodWord} lalu</div>
      <div class="stat-value" style="font-size:17px;color:${diffColor}">${arrow} ${Math.abs(diff).toFixed(0)}%</div>
      <div class="stat-sub">${prev.km.toFixed(1)} km sebelumnya</div>
    </div>`;
}

function renderCargoEfficiencyCard(){
  const grid = document.getElementById('cargoCompareGrid');
  const note = document.getElementById('cargoCompareNote');
  const badge = document.getElementById('cargoCmpBadge');
  if(!grid || typeof getCargoEfficiencySummary!=='function') return;
  const s = getCargoEfficiencySummary();
  const curCargo = (typeof isMotoCargoMode==='function') && isMotoCargoMode();
  if(badge) badge.textContent = curCargo ? ('Mode aktif: Ada Muatan '+getCargoPayloadKg()+'kg') : 'Mode aktif: Tanpa Muatan';
  const col = (title, g, active) => `<div class="cargo-cmp-col ${active?'active':''}">
    <div style="font-size:10.5px;font-weight:800;margin-bottom:4px;display:flex;justify-content:space-between;gap:4px">
      <span>${title}</span>${active?'<span style="color:var(--green)">●</span>':''}
    </div>
    <div style="font-size:18px;font-weight:800;font-variant-numeric:tabular-nums">${g.whKm!=null ? g.whKm.toFixed(1) : '—'} <span style="font-size:10px;font-weight:600;color:var(--muted)">Wh/km</span></div>
    <div style="font-size:10px;color:var(--muted);margin-top:3px">${g.count} trip · ${g.km.toFixed(1)} km${g.avgMaxTmot!=null?(' · MOT ~'+Math.round(g.avgMaxTmot)+'°C'):''}</div>
  </div>`;
  const _cBike='<span class="ui-ico-inline"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="18.5" cy="17.5" r="3.5"/><path d="M15 6a1 1 0 0 0-1 1v3l-3 4h-2.5"/><path d="M9 17.5h6l-3-6h6"/></svg></span>';
  const _cBox='<span class="ui-ico-inline"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg></span>';
  grid.innerHTML = col(_cBike+'Tanpa Muatan', s.empty, !curCargo) + col(_cBox+'Ada Muatan', s.cargo, curCargo);
  if(note){
    if(s.empty.whKm && s.cargo.whKm){
      const diffPct = ((s.cargo.whKm - s.empty.whKm) / s.empty.whKm) * 100;
      const cap = (typeof getFullCapacityWh==='function') ? getFullCapacityWh() : 1440;
      const rangeDiff = (cap / s.empty.whKm) - (cap / s.cargo.whKm);
      note.textContent = `Membawa muatan memakai ${diffPct>=0?'+':''}${diffPct.toFixed(1)}% energi (${rangeDiff>=0?'−':'+'}${Math.abs(rangeDiff).toFixed(1)} km perkiraan jarak penuh). Ketuk badge muatan di Riwayat untuk menandai trip lama.`;
    } else {
      note.textContent = 'Catat trip dengan mode Tanpa Muatan & Ada Muatan (atau ketuk badge muatan di Riwayat) untuk membandingkan konsumsi aktual dan prediksi jarak.';
    }
  }
}
function renderStatsPage(){
  const hist = getTripHistory();
  const totalKm = hist.reduce((s,t)=>s+(t.distance||0),0);
  const effs = hist.filter(t=>t.efficiency>0);
  const avgEff = effs.length ? effs.reduce((s,t)=>s+t.efficiency,0)/effs.length : 0;
  const totalCo2 = hist.reduce((s,t)=>s+(calcCO2Saving(t.distance,t.energyWh)||0),0);

  document.getElementById('st-km').textContent = totalKm.toFixed(1);
  document.getElementById('st-trips').textContent = hist.length;
  document.getElementById('st-co2').textContent = totalCo2 >= 1000 ? (totalCo2/1000).toFixed(2)+' kg' : totalCo2.toFixed(0);
  document.getElementById('st-eff').textContent = avgEff > 0 ? avgEff.toFixed(1) : '—';

  renderCargoEfficiencyCard();
  renderPersonalRecords();
  renderPeriodStats();

  // Chart data 7 hari
  const days=[], kmByDay=[], effByDay=[];
  for(let i=6;i>=0;i--){
    const d=new Date(); d.setDate(d.getDate()-i);
    days.push(d.toLocaleDateString('id-ID',{weekday:'short'}));
    const dt = hist.filter(t=>new Date(t.date).toDateString()===d.toDateString());
    kmByDay.push(dt.reduce((s,t)=>s+(t.distance||0),0));
    const e=dt.filter(t=>t.efficiency>0);
    effByDay.push(e.length?e.reduce((s,t)=>s+t.efficiency,0)/e.length:0);
  }

  setTimeout(()=>{
    const p = _chartPalette();
    const greenRgba = `rgba(${p.greenRgb},0.14)`;
    const tealRgba  = `rgba(${p.tealRgb},0.14)`;
    drawStatsChart('statsKmChart',  days, kmByDay,  'var(--green)', greenRgba);
    drawStatsChart('statsEffChart', days, effByDay, 'var(--teal)',  tealRgba);
    switchStatsPeriod(_statsPeriodMode);
    initTelemTabColors();
    renderTelemChart();
  }, 200); // [FIX4] 200ms agar Android WebView selesai layout sebelum baca offsetWidth

  // Gamifikasi
  const points = gmCalcPoints();
  const level = GM_LEVELS.find(l=>points>=l.min&&points<l.max) || GM_LEVELS[GM_LEVELS.length-1];
  const nextLevel = GM_LEVELS[GM_LEVELS.indexOf(level)+1];
  const pct = nextLevel ? Math.min(100,(points-level.min)/(level.max-level.min)*100) : 100;
  document.getElementById('gm-score').textContent = points;
  document.getElementById('gm-level').textContent = level.name;
  document.getElementById('gm-level-bar').style.width = pct+'%';
  document.getElementById('gm-next').textContent = nextLevel ? nextLevel.min-points : '—';

  // Progress bars
  const stats = getGmStats();
  const progs = [
    {label:'🚴 Total Jarak', val:parseFloat(stats.totalKm.toFixed(1)), max:100, unit:'km'},
    {label:'🌿 Eco Trip',    val:stats.ecoTrips,                       max:5,   unit:'trip'},
    {label:'♻️ Regen Total', val:Math.round(stats.totalRegen),         max:100, unit:'Wh'},
    {label:'⭐ Avg Score',   val:Math.round(stats.avgScore),           max:100, unit:'/100'},
  ];
  document.getElementById('gm-progress-list').innerHTML = progs.map(p=>`
    <div class="gm-prog-row">
      <div class="gm-prog-label">${p.label}</div>
      <div class="gm-prog-bar"><div class="gm-prog-fill" style="width:${Math.min(100,(p.val/p.max)*100)}%"></div></div>
      <div class="gm-prog-val">${Number.isInteger(p.val)?p.val:p.val.toFixed(1)} ${p.unit}</div>
    </div>`).join('');

  // Badges
  const unlocked = checkGmBadges();
  document.getElementById('gm-badges').innerHTML = GM_BADGES.map(b=>`
    <div class="gm-badge ${unlocked.includes(b.id)?'unlocked':'locked'}">
      <div class="gm-badge-icon">${b.icon}</div>
      <div class="gm-badge-name">${b.name}</div>
      <div class="gm-badge-desc">${b.desc}</div>
    </div>`).join('');

  // Daily challenge
  const challenges=[
    {icon:'⚡',text:'Lakukan 1 trip hari ini',key:'trips',target:1,unit:'trip'},
    {icon:'🌿',text:'Trip efisiensi < 40 Wh/km',key:'ecoTrips',target:1,unit:'eco trip'},
    {icon:'🛣️',text:'Kumpulkan 5 km hari ini',key:'totalKm',target:5,unit:'km'},
  ];
  const ch = challenges[new Date().getDay()%challenges.length];
  const progress = Math.min(1,(stats[ch.key]||0)/ch.target);
  document.getElementById('gm-challenge').innerHTML=`
    <div style="display:flex;gap:10px;align-items:center;margin-bottom:10px">
      <span style="font-size:26px">${ch.icon}</span>
      <div><div style="font-weight:600;font-size:13px">${ch.text}</div><div style="font-size:11px;color:var(--muted)">+50 poin bonus</div></div>
    </div>
    <div style="background:var(--border);border-radius:4px;height:8px;overflow:hidden;margin-bottom:4px">
      <div style="height:100%;border-radius:4px;background:var(--green);width:${progress*100}%;transition:width .5s"></div>
    </div>
    <div style="font-size:11px;color:var(--muted)">${Math.min(stats[ch.key]||0,ch.target)} / ${ch.target} ${ch.unit}</div>`;

  // Baterai SOH
  const soh = getEffSoh();
  if(soh){
    document.getElementById('bm-soh-label').textContent = soh+'%';
    const bar = document.getElementById('bm-soh-bar');
    bar.style.width = soh+'%';
    bar.style.background = soh>80 ? 'var(--green)' : soh>60 ? '#ffa726' : 'var(--accent)';
    // Push to SOH history if new value
    const sohHist = JSON.parse(localStorage.getItem('bm_soh_hist')||'[]');
    const last = sohHist[sohHist.length-1];
    if(!last || last.v !== soh){
      sohHist.push({v:soh, ts:Date.now()});
      if(sohHist.length>24) sohHist.shift();
      localStorage.setItem('bm_soh_hist', JSON.stringify(sohHist));
    }
    setTimeout(()=>drawBmSohChart(sohHist), 60);
  }

  renderBmAlarms();
  renderBmChargeLog();
  if(typeof renderServiceReminders==='function') renderServiceReminders();
  renderHeatmap();
}

function drawBmSohChart(hist){
  if(!hist || hist.length < 2) return;
  const labels = hist.map((_,i)=>i===0?'Awal':i===hist.length-1?'Kini':'');
  const vals = hist.map(h=>h.v);
  drawStatsChart('bmSohChart', labels, vals, '#ffa726', 'rgba(255,167,38,0.12)');
}

// ═══════════════════════════════════════════
// HEATMAP RUTE FAVORIT (tab Stats)
// ═══════════════════════════════════════════
let heatmapInstance = null, heatmapInitialized = false;

function buildHeatmapGeoJSON(){
  const hist = getTripHistory();
  const features = [];
  let tripCount = 0;

  hist.forEach((t, tripIdx)=>{
    if(!Array.isArray(t.path) || t.path.length < 2) return;

    // path tersimpan sebagai [lng, lat, ts].
    // Untuk "Rute Favorit" kita gambar GEOMETRI RUTE yang sebenarnya,
    // bukan kumpulan titik heatmap. Ini jauh lebih terbaca di HP.
    const coords = [];
    t.path.forEach(p=>{
      if(Array.isArray(p) && p.length>=2){
        const lng=Number(p[0]), lat=Number(p[1]);
        if(Number.isFinite(lng) && Number.isFinite(lat) &&
           Math.abs(lng)<=180 && Math.abs(lat)<=90){
          const last=coords[coords.length-1];
          if(!last || last[0]!==lng || last[1]!==lat) coords.push([lng,lat]);
        }
      }
    });

    if(coords.length < 2) return;
    tripCount++;
    features.push({
      type:'Feature',
      geometry:{type:'LineString', coordinates:coords},
      properties:{tripIdx, points:coords.length}
    });
  });

  return {
    geojson:{type:'FeatureCollection',features},
    tripCount,
    pointCount:features.reduce((n,f)=>n+f.geometry.coordinates.length,0)
  };
}

// Peta dasar untuk rute di tab Stats: Terang, Gelap, Satelit, atau Hybrid.
// Default Terang supaya konteks rute (jalan, nama tempat) langsung terbaca; pilihan disimpan.
let _heatmapGeo = null;
function getStatsRouteStyleName(){
  try{ const v=localStorage.getItem('stats_route_style'); if(v==='day'||v==='night'||v==='satellite'||v==='hybrid') return v; }catch(e){}
  return 'day';
}
function getStatsRouteMapStyle(){ return getMapStyle(getStatsRouteStyleName()); }
function _syncHeatmapStyleButtons(){
  const cur=getStatsRouteStyleName();
  document.querySelectorAll('#heatmapStyleBar button').forEach(b=>{
    const on=b.getAttribute('data-hs')===cur;
    b.style.cssText='padding:4px 9px;font-size:10.5px;font-weight:700;border-radius:8px;cursor:pointer;border:1px solid '+(on?'#00e676':'rgba(255,255,255,.25)')+';background:'+(on?'#00e676':'rgba(8,12,18,.78)')+';color:'+(on?'#04210f':'#fff')+';backdrop-filter:blur(4px)';
  });
}
function addHeatmapLayers(geojson){
  if(!heatmapInstance || !geojson) return;
  const light = getStatsRouteStyleName()==='day';
  const beforeId = (typeof _findRouteBeforeLabelId==='function') ? _findRouteBeforeLabelId(heatmapInstance) : undefined;
  try{
    ['trip-routes-line','trip-routes-shadow'].forEach(id=>{ if(heatmapInstance.getLayer(id)) heatmapInstance.removeLayer(id); });
    if(heatmapInstance.getSource('trip-routes')) heatmapInstance.removeSource('trip-routes');
  }catch(e){}
  heatmapInstance.addSource('trip-routes',{ type:'geojson', data:geojson });
  // Garis tepi supaya rute tetap terbaca di atas peta (putih di peta terang, gelap di peta gelap/satelit)
  heatmapInstance.addLayer({
    id:'trip-routes-shadow', type:'line', source:'trip-routes',
    layout:{'line-cap':'round','line-join':'round'},
    paint:{ 'line-color': light ? '#ffffff' : '#06121d', 'line-width':['interpolate',['linear'],['zoom'],10,6,15,10], 'line-opacity': light ? 0.9 : 0.85 }
  }, beforeId);
  // Rute nyata; ruas yang dilewati berkali-kali tampak lebih pekat karena garis bertumpuk.
  heatmapInstance.addLayer({
    id:'trip-routes-line', type:'line', source:'trip-routes',
    layout:{'line-cap':'round','line-join':'round'},
    paint:{ 'line-color': light ? '#00a152' : '#00e676', 'line-width':['interpolate',['linear'],['zoom'],10,3,15,5.5], 'line-opacity':0.88 }
  }, beforeId);
}
function setStatsRouteStyle(name){
  try{ localStorage.setItem('stats_route_style',name); }catch(e){}
  _syncHeatmapStyleButtons();
  if(!heatmapInstance) return;
  try{
    heatmapInstance.setStyle(getMapStyle(name));
    heatmapInstance.once('style.load', ()=>{
      _applyDarkMapContrastAnd3D(heatmapInstance, { isNight: name==='night', add3d:false, sky:false });
      addHeatmapLayers(_heatmapGeo);
    });
  }catch(e){ console.warn('ganti peta rute gagal',e); }
}

function renderHeatmap(){
  const { geojson, tripCount, pointCount } = buildHeatmapGeoJSON();
  _heatmapGeo = geojson;
  _syncHeatmapStyleButtons();
  const countEl = document.getElementById('heatmapTripCount');
  if(countEl) countEl.textContent = tripCount ? `${tripCount} trip` : '';

  const emptyEl = document.getElementById('heatmapEmptyState');
  const mapEl = document.getElementById('heatmapContainer');
  if(pointCount < 2 || !geojson.features.length){
    if(emptyEl) emptyEl.style.display = 'flex';
    if(mapEl) mapEl.style.display = 'none';
    return;
  }
  if(emptyEl) emptyEl.style.display = 'none';
  if(mapEl) mapEl.style.display = 'block';

  if(!canInitMap()){
    if(emptyEl){
      emptyEl.style.display = 'flex';
      emptyEl.innerHTML = '<div class="stats-ui-icon" style="width:26px;height:26px;flex-basis:26px"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6Z"/><path d="M9 3v15M15 6v15"/></svg></div><div>Atur provider peta di Pengaturan dulu untuk lihat rute favorit.</div>';
    }
    if(mapEl) mapEl.style.display = 'none';
    return;
  }

  if(!heatmapInitialized){
    heatmapInitialized = true;
    if(MAP_PROVIDER==='mapbox') mapboxgl.accessToken = MAPBOX_TOKEN || '';

    heatmapInstance = new mapboxgl.Map({
      container:'heatmapContainer',
      style:getStatsRouteMapStyle(),
      center:geojson.features[0].geometry.coordinates[0],
      zoom:12,
      attributionControl:false,
      interactive:true,
      preserveDrawingBuffer:true,
    });

    heatmapInstance.addControl(
      new mapboxgl.NavigationControl({showCompass:false}),
      'top-right'
    );

    if(window.ResizeObserver){
      const ro = new ResizeObserver(()=>{
        if(heatmapInstance) heatmapInstance.resize();
      });
      ro.observe(mapEl);
    }

    heatmapInstance.once('load', ()=>{
      _applyDarkMapContrastAnd3D(heatmapInstance, { isNight: getStatsRouteStyleName()==='night', add3d:false, sky:false });
      addHeatmapLayers(geojson);
      fitHeatmapBounds(geojson);
    });
    _attachVectorFallback(heatmapInstance, ()=>getStatsRouteStyleName(), (stName)=>{
      _applyDarkMapContrastAnd3D(heatmapInstance, { isNight: stName==='night', add3d:false, sky:false });
      addHeatmapLayers(_heatmapGeo);
    });
  } else {
    setTimeout(()=>{
      try{
        heatmapInstance.resize();
        const src=heatmapInstance.getSource('trip-routes');
        if(src) src.setData(geojson); else addHeatmapLayers(geojson);
        fitHeatmapBounds(geojson);
      }catch(e){}
    },50);
  }
}

function fitHeatmapBounds(geojson){
  if(!heatmapInstance || !geojson.features.length) return;
  const bounds = new mapboxgl.LngLatBounds();

  geojson.features.forEach(f=>{
    (f.geometry.coordinates||[]).forEach(c=>bounds.extend(c));
  });

  try{
    heatmapInstance.fitBounds(bounds,{
      padding:{top:28,bottom:28,left:28,right:54},
      maxZoom:15,
      duration:0
    });
  }catch(e){}
}

// ═══════════════════════════════════════════
// GARASI VIRTUAL (livery custom)
// ═══════════════════════════════════════════
const GARASI_KEY = 'garasi_livery';
const GARASI_LIVERIES = [
  { id:'default', name:'Electric Green',  desc:'Livery default GESITS — segar dan sporty',
    color:'#00e676', filter:'none',
    glow:'rgba(0,230,118,.18)', shadow:'rgba(0,230,118,.3)' },
  { id:'cyan',    name:'Aqua Cyan',       desc:'Dingin, modern, cocok buat riding malam hari',
    color:'#00d4ff', filter:'hue-rotate(140deg) saturate(1.5)',
    glow:'rgba(0,212,255,.2)', shadow:'rgba(0,212,255,.32)' },
  { id:'orange',  name:'Sunset Orange',   desc:'Mencolok dan hangat, gampang dikenali di jalan',
    color:'#ff9100', filter:'hue-rotate(245deg) saturate(2.2) brightness(1.05)',
    glow:'rgba(255,145,0,.2)', shadow:'rgba(255,145,0,.32)' },
  { id:'purple',  name:'Royal Purple',    desc:'Elegan dan beda dari yang lain',
    color:'#ce93d8', filter:'hue-rotate(195deg) saturate(1.3) brightness(1.08)',
    glow:'rgba(206,147,216,.2)', shadow:'rgba(206,147,216,.32)' },
  { id:'red',     name:'Racing Red',      desc:'Agresif, klasik, jiwa balap',
    color:'#ff5252', filter:'hue-rotate(330deg) saturate(1.8)',
    glow:'rgba(255,82,82,.2)', shadow:'rgba(255,82,82,.32)' },
  { id:'yellow',  name:'Taxi Yellow',     desc:'Terang & sangat terlihat — bagus buat riding siang',
    color:'#ffd740', filter:'hue-rotate(95deg) saturate(2) brightness(1.1)',
    glow:'rgba(255,215,64,.2)', shadow:'rgba(255,215,64,.32)' },
  { id:'white',   name:'Pearl White',     desc:'Bersih, minimalis, gampang dipadukan',
    color:'#e8eaf0', filter:'saturate(0.15) brightness(1.25)',
    glow:'rgba(232,234,240,.18)', shadow:'rgba(232,234,240,.25)' },
  { id:'pink',    name:'Bubblegum Pink',  desc:'Playful dan beda sendiri di parkiran',
    color:'#f48fb1', filter:'hue-rotate(280deg) saturate(1.6) brightness(1.1)',
    glow:'rgba(244,143,177,.2)', shadow:'rgba(244,143,177,.32)' },
];

function getGarasiLivery(){
  const id = localStorage.getItem(GARASI_KEY) || 'default';
  return GARASI_LIVERIES.find(l=>l.id===id) || GARASI_LIVERIES[0];
}

function applyGarasiLiveryToHome(){
  const l = getGarasiLivery();
  // Coba selector baru (home redesign) dulu, fallback ke selector lama (garasi preview)
  const heroImg = document.querySelector('.home-hero-moto .moto-img') || document.querySelector('.moto-hero .moto-img');
  const hero    = document.querySelector('.home-hero-moto') || document.querySelector('.moto-hero');
  if(heroImg) heroImg.style.filter = `${l.filter==='none'?'':l.filter} drop-shadow(0 8px 16px ${l.shadow})`;
  if(hero) hero.style.setProperty('--garasi-glow', l.glow);
}

function openGarasi(){
  renderGarasiGrid();
  applyGarasiPreview(getGarasiLivery().id);
  document.getElementById('garasiScreen').classList.add('show');
}
function closeGarasi(){
  document.getElementById('garasiScreen').classList.remove('show');
}

function renderGarasiGrid(){
  const current = getGarasiLivery().id;
  const grid = document.getElementById('garasiGrid');
  grid.innerHTML = GARASI_LIVERIES.map(l => `
    <div class="garasi-swatch ${l.id===current?'active':''}" data-id="${l.id}" onclick="applyGarasiPreview('${l.id}')" style="background:${l.color}22">
      <div class="garasi-swatch-dot" style="background:${l.color}"></div>
      <div class="garasi-swatch-label">${l.name}</div>
    </div>`).join('');
}

function applyGarasiPreview(id){
  const l = GARASI_LIVERIES.find(x=>x.id===id) || GARASI_LIVERIES[0];
  localStorage.setItem(GARASI_KEY, l.id);

  const img = document.getElementById('garasiPreviewImg');
  const preview = document.querySelector('.garasi-preview');
  if(img) img.style.filter = `${l.filter==='none'?'':l.filter} drop-shadow(0 14px 28px ${l.shadow})`;
  if(preview) preview.style.setProperty('--garasi-glow', l.glow);
  if(preview) preview.style.setProperty('--garasi-shadow', l.shadow);

  document.getElementById('garasiLiveryName').textContent = l.name;
  document.getElementById('garasiLiveryDesc').textContent = l.desc;

  document.querySelectorAll('.garasi-swatch').forEach(s=>{
    s.classList.toggle('active', s.dataset.id===l.id);
  });

  applyGarasiLiveryToHome();
}

// ═══════════════════════════════════════════
// CUSTOM MAP MARKER
// ═══════════════════════════════════════════
const MARKER_KEY = 'custom_marker_b64';

function _syncAkunMarkerSub(){
  const mi = document.getElementById('markerMenuIcon');
  const ms = document.getElementById('markerMenuSub');
  const saved = localStorage.getItem(MARKER_KEY);
  const cargoTxt = isMotoCargoMode() ? 'Ada Muatan' : 'Tanpa Muatan';
  if(saved){
    if(mi) mi.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>';
    if(ms) ms.textContent=`Foto kustom aktif · 3D: ${cargoTxt}`;
  } else {
    if(mi) mi.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="18.5" cy="17.5" r="3.5"/><path d="M15 6a1 1 0 0 0-1 1v3l-3 4h-2.5"/><path d="M9 17.5h6l-3-6h6"/></svg>';
    if(ms) ms.textContent=(getNavCursorStyle()==='rider3d' ? 'Motor 3D + Pengendara' : 'Panah Klasik') + ' · ' + cargoTxt;
  }
}

function _syncMarkerModalUi(){
  const withCargo = isMotoCargoMode();
  const angCfg = get3dCamPoseConfig(get3dCamAnglePreset());
  const cEmpty = document.getElementById('cargoCardEmpty');
  const cLoaded = document.getElementById('cargoCardLoaded');
  const pEmpty = document.getElementById('cargoPreviewEmpty');
  const pLoaded = document.getElementById('cargoPreviewLoaded');
  const prvYaw = angCfg.id==='rear' ? -56 : angCfg.previewYaw;
  const prvPitch = angCfg.id==='rear' ? 70 : angCfg.previewPitch;
  if(pEmpty && typeof _renderGesits3dInto==='function'){
    _renderGesits3dInto(pEmpty, false, 78, 78, prvYaw, prvPitch);
  }
  if(pLoaded && typeof _renderGesits3dInto==='function'){
    _renderGesits3dInto(pLoaded, true, 78, 78, prvYaw, prvPitch);
  }
  if(cEmpty){
    cEmpty.style.borderColor = !withCargo ? 'var(--green)' : 'var(--border)';
    cEmpty.style.background = !withCargo ? 'rgba(var(--green-rgb),0.10)' : 'var(--card)';
  }
  if(cLoaded){
    cLoaded.style.borderColor = withCargo ? 'var(--green)' : 'var(--border)';
    cLoaded.style.background = withCargo ? 'rgba(var(--green-rgb),0.10)' : 'var(--card)';
  }
  const wRow = document.getElementById('cargoWeightRow');
  const wIn = document.getElementById('cargoKgInput');
  if(wRow) wRow.style.display = withCargo ? 'flex' : 'none';
  if(wIn && typeof getCargoPayloadKg==='function'){
    wIn.value = Math.round((PHYS.load > 0) ? PHYS.load : getCargoPayloadKg());
  }
  const aRear = document.getElementById('camAngleCardRear');
  const aSide34 = document.getElementById('camAngleCardSide34');
  const aSide90 = document.getElementById('camAngleCardSide90');
  [[aRear,'rear'],[aSide34,'side34'],[aSide90,'side90']].forEach(([btn,key])=>{
    if(!btn) return;
    const on = angCfg.id===key;
    btn.style.borderColor = on ? 'var(--info)' : 'var(--border)';
    btn.style.background = on ? 'rgba(41,182,246,0.14)' : 'var(--card)';
  });
  const style = getNavCursorStyle();
  const hasPhoto = !!localStorage.getItem(MARKER_KEY);
  const n3d = document.getElementById('navCursorCard3d');
  const nArr = document.getElementById('navCursorCardArrow');
  if(n3d){
    const on = !hasPhoto && style==='rider3d';
    n3d.style.borderColor = on ? 'var(--info)' : 'var(--border)';
    n3d.style.background = on ? 'rgba(41,182,246,0.12)' : 'var(--card)';
  }
  if(nArr){
    const on = !hasPhoto && style==='arrow';
    nArr.style.borderColor = on ? 'var(--info)' : 'var(--border)';
    nArr.style.background = on ? 'rgba(41,182,246,0.12)' : 'var(--card)';
  }
  const img = document.getElementById('markerPreviewImg');
  const def = document.getElementById('markerDefaultIcon');
  const rst = document.getElementById('markerResetBtn');
  const status = document.getElementById('markerStatusTxt');
  if(hasPhoto){
    if(img){ img.src = localStorage.getItem(MARKER_KEY); img.style.display=''; }
    if(def) def.style.display='none';
    if(rst) rst.style.display='inline-flex';
    if(status) status.textContent='Menggunakan foto kustom ✓';
  } else {
    if(img) img.style.display='none';
    if(def){
      def.style.display='';
      if(style==='rider3d' && typeof _renderGesits3dInto==='function'){
        def.style.background='rgba(0,230,118,0.12)';
        def.style.borderColor='var(--green)';
        _renderGesits3dInto(def, withCargo, 50, 50, angCfg.previewYaw, angCfg.previewPitch);
      } else {
        def.style.background='rgba(41,121,255,0.16)';
        def.style.borderColor='var(--info)';
        def.innerHTML='<span class="ui-ico" style="width:22px;height:22px"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="3 11 22 2 13 21 11 13 3 11"/></svg></span>';
      }
    }
    if(rst) rst.style.display='none';
    if(status) status.textContent = style==='rider3d'
      ? `Motor 3D (${angCfg.label} · ${withCargo ? 'Ada Muatan' : 'Tanpa Muatan'})`
      : 'Penanda Panah Klasik aktif';
  }
  _syncAkunMarkerSub();
}

function set3dCamAnglePreset(preset, showMsg){
  const p = (preset==='side34' || preset==='side90') ? preset : 'rear';
  try{ localStorage.setItem(CAM_3D_ANGLE_KEY, p); }catch(e){}
  const cfg = get3dCamPoseConfig(p);
  if(typeof _replayState!=='undefined'){
    _replayState.anglePreset = p;
    if(typeof _syncReplayCameraHud==='function') _syncReplayCameraHud();
    if(typeof _refreshReplayMarkerVisual==='function') _refreshReplayMarkerVisual();
  }
  if(navActive && mapInstance && typeof userLng==='number' && typeof userLat==='number'){
    if(typeof _setUserPannedMap==='function') _setUserPannedMap(false);
    const cam = getNav3dCamera(userHeading);
    const off = (typeof getNavCamOffset==='function') ? getNavCamOffset() : [0,0];
    mapInstance.easeTo({center:[userLng,userLat], bearing:cam.bearing, pitch:cam.pitch, offset:off, duration:550});
  }
  if(typeof _refreshNav3dMarkerPose==='function') _refreshNav3dMarkerPose();
  if(typeof _syncNavActiveQuickBar==='function') _syncNavActiveQuickBar();
  _syncMarkerModalUi();
  if(showMsg) showToast('📐 Sudut kamera 3D: ' + cfg.label);
}

function setMotoCargoMode(withCargo, showMsg){
  const v = !!withCargo;
  try{ localStorage.setItem(CARGO_MODE_KEY, v ? 'cargo' : 'empty'); }catch(e){}
  if(typeof PHYS!=='undefined'){
    if(v){
      if(!(PHYS.load > 0)) PHYS.load = (typeof getCargoPayloadKg==='function') ? getCargoPayloadKg() : 35;
      else try{ localStorage.setItem('gesits_cargo_kg', String(Math.round(PHYS.load))); }catch(e){}
    } else {
      if(PHYS.load > 0) try{ localStorage.setItem('gesits_cargo_kg', String(Math.round(PHYS.load))); }catch(e){}
      PHYS.load = 0;
    }
    try{ localStorage.setItem('phys_load_kg', String(PHYS.load)); }catch(e){}
    const inLoad = document.getElementById('inMassLoad');
    if(inLoad) inLoad.value = PHYS.load;
  }
  try{
    const ns = getNavSettings();
    if(ns.cargo3d !== v){ ns.cargo3d = v; saveNavSettings(ns); }
  }catch(e){}
  if(typeof updateRangeEstimate==='function') try{ updateRangeEstimate(); }catch(e){}
  if(typeof refreshEnergyInfo==='function') try{ refreshEnergyInfo(); }catch(e){}
  if(typeof updateMapRangeCircle==='function') try{ updateMapRangeCircle(true); }catch(e){}
  if(typeof renderCargoEfficiencyCard==='function') try{ renderCargoEfficiencyCard(); }catch(e){}
  if(typeof _refreshReplayMarkerVisual==='function') _refreshReplayMarkerVisual();
  if(typeof _syncReplayCameraHud==='function') _syncReplayCameraHud();
  if(typeof rebuildUserMarker==='function') rebuildUserMarker();
  if(typeof _syncNavActiveQuickBar==='function') _syncNavActiveQuickBar();
  _syncMarkerModalUi();
  if(document.getElementById('navSettingsSheet') && document.getElementById('navSettingsSheet').classList.contains('show')){
    renderNavSettingsList();
  }
  if(showMsg) showToast(v ? ('📦 Mode Ada Muatan aktif ('+(PHYS.load||getCargoPayloadKg())+' kg)') : '🏍️ Mode Tanpa Muatan aktif');
}

function setNavCursorStyle(style, showMsg){
  const s = (style==='arrow') ? 'arrow' : 'rider3d';
  try{ localStorage.setItem(NAV_CURSOR_STYLE_KEY, s); }catch(e){}
  if(localStorage.getItem(MARKER_KEY)){
    localStorage.removeItem(MARKER_KEY);
  }
  if(typeof rebuildUserMarker==='function') rebuildUserMarker();
  _syncMarkerModalUi();
  if(showMsg) showToast(s==='rider3d' ? '🏍️ Penanda navigasi: Motor 3D + Pengendara' : '▲ Penanda navigasi: Panah Klasik');
}

function openMarkerPicker(){
  _syncMarkerModalUi();
  document.getElementById('markerModal').classList.add('show');
}

function onMarkerFileSelected(input){
  const file = input.files[0];
  if(!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    const raw = e.target.result;
    // Crop jadi lingkaran 120x120 via canvas
    const image = new Image();
    image.onload = () => {
      const SIZE = 120;
      const canvas = document.createElement('canvas');
      canvas.width = SIZE; canvas.height = SIZE;
      const ctx = canvas.getContext('2d');
      // Clip circle
      ctx.beginPath();
      ctx.arc(SIZE/2, SIZE/2, SIZE/2, 0, Math.PI*2);
      ctx.clip();
      // Draw image centered + cropped
      const s = Math.min(image.width, image.height);
      const sx = (image.width  - s) / 2;
      const sy = (image.height - s) / 2;
      ctx.drawImage(image, sx, sy, s, s, 0, 0, SIZE, SIZE);
      // Add border
      ctx.beginPath();
      ctx.arc(SIZE/2, SIZE/2, SIZE/2 - 2, 0, Math.PI*2);
      ctx.strokeStyle = '#00e676';
      ctx.lineWidth = 4;
      ctx.stroke();
      const b64 = canvas.toDataURL('image/jpeg', 0.85);
      localStorage.setItem(MARKER_KEY, b64);
      _syncMarkerModalUi();
      // Rebuild marker if map already initialized
      rebuildUserMarker();
      showToast('📸 Marker kustom tersimpan!');
    };
    image.src = raw;
  };
  reader.readAsDataURL(file);
  input.value = ''; // allow re-select same file
}

function resetMarker(){
  localStorage.removeItem(MARKER_KEY);
  _syncMarkerModalUi();
  rebuildUserMarker();
  showToast('🔄 Foto kustom dihapus, memakai penanda 3D');
}

// Anchor marker: 'bottom' utk popup foto custom (ujung pointer = lokasi persis),
// 'center' utk penanda 3D motor / arrow default
function userMarkerAnchor(mode){
  if(localStorage.getItem(MARKER_KEY)) return 'bottom';
  return 'center';
}

// mode: 'freedrive' (default dot biru) | 'nav' (Motor 3D + Pengendara atau arrow)
function buildUserMarkerEl(mode){
  const saved = localStorage.getItem(MARKER_KEY);
  const el = document.createElement('div');
  el.style.cssText = 'cursor:pointer;position:relative';

  if(saved){
    // ── Foto custom — sama untuk semua mode ──
    const PHOTO=72, TAIL=18;
    el.style.width = PHOTO+'px';
    el.style.height = (PHOTO+TAIL)+'px';
    el.className = 'custom-map-marker';
    el.innerHTML = `
      <div style="position:absolute;top:0;left:0;width:${PHOTO}px;height:${PHOTO}px;
        border-radius:50%;overflow:hidden;background:transparent;
        filter:drop-shadow(0 3px 6px rgba(0,0,0,.55)) drop-shadow(0 0 8px rgba(0,230,118,.45))">
        <img src="${saved}" style="width:100%;height:100%;object-fit:cover;display:block;border-radius:50%">
      </div>
      <svg width="${PHOTO}" height="${TAIL+3}" viewBox="0 0 ${PHOTO} ${TAIL+3}"
        style="position:absolute;top:${PHOTO-3}px;left:0;filter:drop-shadow(0 2px 3px rgba(0,0,0,.45))">
        <polygon points="${PHOTO/2-12},0 ${PHOTO/2+12},0 ${PHOTO/2},${TAIL}" style="fill:#00e676"/>
      </svg>`;

  } else if(mode === 'nav' && getNavCursorStyle() === 'rider3d' && typeof _renderGesits3dInto === 'function'){
    // ── Mode Navigasi: vektor 3D motor GESITS + pengendara multi-sudut ala Google Maps ──
    el.style.width = '86px';
    el.style.height = '86px';
    el.style.pointerEvents = 'none';
    const mapBr = (mapInstance && typeof mapInstance.getBearing==='function') ? mapInstance.getBearing() : 0;
    const mapPitch = (mapInstance && typeof mapInstance.getPitch==='function') ? mapInstance.getPitch() : 62;
    _renderGesits3dInto(el, isMotoCargoMode(), 86, 86, (userHeading||0) - mapBr, mapPitch);

  } else if(mode === 'nav'){
    // ── Mode Navigasi: arrow segitiga biru (klasik) ──
    el.style.width  = '36px';
    el.style.height = '36px';
    el.innerHTML = `<svg width="36" height="36" viewBox="0 0 36 36" xmlns="http://www.w3.org/2000/svg">
      <!-- Lingkaran luar transparan -->
      <circle cx="18" cy="18" r="17" fill="rgba(41,121,255,0.15)" stroke="#2979ff" stroke-width="1.5"/>
      <!-- Arrow segitiga mengarah ke atas (arah gerak) -->
      <polygon points="18,5 26,28 18,22 10,28" fill="#2979ff" stroke="white" stroke-width="1.5" stroke-linejoin="round"/>
    </svg>`;

  } else {
    // ── Mode Free Drive: dot bulat biru (default) ──
    el.style.width  = '22px';
    el.style.height = '22px';
    el.innerHTML = `<svg width="22" height="22" viewBox="0 0 22 22" xmlns="http://www.w3.org/2000/svg">
      <!-- Outline biru luar transparan -->
      <circle cx="11" cy="11" r="10.5" fill="rgba(33,150,243,0.22)" stroke="#1565C0" stroke-width="1.5"/>
      <!-- Outline putih -->
      <circle cx="11" cy="11" r="7.5" fill="white" stroke="white" stroke-width="1"/>
      <!-- Bulatan biru solid -->
      <circle cx="11" cy="11" r="6" fill="#2196F3"/>
    </svg>`;
  }
  return el;
}

function _refreshNav3dMarkerPose(){
  if(!navActive || !mapInstance || !userMarker) return;
  if(localStorage.getItem(MARKER_KEY)) return;
  if(typeof getNavCursorStyle==='function' && getNavCursorStyle()!=='rider3d') return;
  if(typeof _renderGesits3dInto!=='function' || typeof userMarker.getElement!=='function') return;
  const el = userMarker.getElement();
  if(!el) return;
  const mapBr = (typeof mapInstance.getBearing==='function') ? mapInstance.getBearing() : 0;
  const mapPitch = (typeof mapInstance.getPitch==='function') ? mapInstance.getPitch() : 62;
  _renderGesits3dInto(el, isMotoCargoMode(), 86, 86, (userHeading||0) - mapBr, mapPitch);
}

function rebuildUserMarker(mode){
  if(!mapInstance || !userMarker) return;
  const lngLat = userMarker.getLngLat();
  userMarker.remove();
  const m   = mode || (navActive ? 'nav' : 'freedrive');
  const el  = buildUserMarkerEl(m);
  const hasPhoto = !!localStorage.getItem(MARKER_KEY);
  const is3dNav = (m === 'nav' && !hasPhoto && getNavCursorStyle() === 'rider3d');
  const rotAlign = (m === 'nav' && !hasPhoto && !is3dNav) ? 'map' : 'viewport';
  const pitchAlign = is3dNav ? 'viewport' : ((m === 'nav' && !hasPhoto) ? 'map' : 'viewport');
  userMarker = new mapboxgl.Marker({
      element: el,
      anchor: userMarkerAnchor(m),
      rotationAlignment: rotAlign,
      pitchAlignment: pitchAlign
    })
    .setLngLat(lngLat)
    .addTo(mapInstance);
  if(is3dNav){
    _refreshNav3dMarkerPose();
  } else if(m === 'nav' && !hasPhoto && typeof userMarker.setRotation === 'function'){
    userMarker.setRotation(userHeading || 0);
  }
}

setTimeout(()=>{ try{ _syncAkunMarkerSub(); }catch(e){} }, 0);


function checkBmAlarms(soc, tbat, soh){
  if(!bmAlarmsMasterOn()) return;
  const st = bmGetAlarms() || BM_ALARMS.reduce((o,a)=>({...o,[a.id]:a.default}),{});
  if(st['soc-low'] && soc !== null && soc < 20)
    showToast(`🪫 Alarm: SOC rendah ${soc}%`, {alarm:true});
  if(st['temp-high'] && tbat !== null && tbat > 45)
    showToast(`🌡 Alarm: Suhu baterai ${tbat}°C!`, {alarm:true});
  if(st['soh-low'] && soh !== null && soh !== undefined && soh > 0 && soh < 75)
    showToast(`❤️ Alarm: SOH turun ke ${soh}%`, {alarm:true});
}

