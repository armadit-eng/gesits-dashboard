// ══════════ PETA OFFLINE ESP32 — pembuat paket GMAP v1 ══════════
// ══════════════════════════════════════════════════════════════════════════
//  GMAP v1 — pembuat paket peta vektor ringkas untuk unit peta ESP32 (jalan, sungai, rel)
//  Murni (tanpa DOM/jaringan) supaya bisa diuji di Node dan disematkan ke dashboard.
//
//  FORMAT (little-endian)
//   Header 32 byte : "GMP1" | u16 versi=1 | u16 flags=0 | i32 originLatE6 | i32 originLonE6 |
//                    u16 cellE6 | u16 cols | u16 rows | u32 tableOff | u32 dataOff | pad ke 32
//   Tabel sel      : cols*rows entri { u32 offset (dari dataOff), u32 panjang } ; indeks = row*cols + col
//   Data sel       : deretan "potongan": u8 kelas | u8 0 | u16 npts | npts x { i16 dx, i16 dy }
//                    dx,dy = satuan 1e-6 derajat dari sudut barat-daya SEL (bisa negatif / > cell di titik
//                    tetangga yang ikut disimpan supaya garis yang melewati batas sel tetap utuh).
//   Kelas          : 0 motorway/trunk | 1 primary | 2 secondary | 3 tertiary | 4 residential/unclassified
//                    | 5 service | 6 sungai/kanal | 7 rel kereta
// ══════════════════════════════════════════════════════════════════════════
const GMAP_CLASS = {motorway:0,trunk:0,motorway_link:0,trunk_link:0,primary:1,primary_link:1,secondary:2,
  secondary_link:2,tertiary:3,tertiary_link:3,unclassified:4,residential:4,living_street:4,service:5};
function gmapClassOf(tags){
  if(!tags) return -1;
  if(tags.highway && GMAP_CLASS[tags.highway]!==undefined) return GMAP_CLASS[tags.highway];
  if(tags.waterway==='river' || tags.waterway==='canal') return 6;
  if(tags.railway==='rail') return 7;
  return -1;
}

// Penyederhanaan Douglas–Peucker (iteratif). pts = [[xm,ym],...] dalam meter. Mengembalikan indeks yang dipertahankan.
function gmapSimplifyIdx(pts, tol){
  const n=pts.length; if(n<=2) return n===2?[0,1]:[0];
  const keep=new Uint8Array(n); keep[0]=keep[n-1]=1;
  const stack=[[0,n-1]];
  while(stack.length){
    const [a,b]=stack.pop();
    let maxD=-1, idx=-1;
    const ax=pts[a][0], ay=pts[a][1], bx=pts[b][0], by=pts[b][1];
    const dx=bx-ax, dy=by-ay, len2=dx*dx+dy*dy;
    for(let i=a+1;i<b;i++){
      let d;
      if(len2===0){ d=Math.hypot(pts[i][0]-ax, pts[i][1]-ay); }
      else{
        let t=((pts[i][0]-ax)*dx+(pts[i][1]-ay)*dy)/len2; t=Math.max(0,Math.min(1,t));
        d=Math.hypot(pts[i][0]-(ax+t*dx), pts[i][1]-(ay+t*dy));
      }
      if(d>maxD){ maxD=d; idx=i; }
    }
    if(maxD>tol && idx>0){ keep[idx]=1; stack.push([a,idx],[idx,b]); }
  }
  const out=[]; for(let i=0;i<n;i++) if(keep[i]) out.push(i); return out;
}

// elements: hasil Overpass "out geom" (way dengan .geometry [{lat,lon}]) ; lat0/lon0 = pusat ; radiusM = radius kotak (m)
// opt: {tolM, cellE6, maxCellBytes, maxClass}  -> {bytes:Uint8Array, stats:{...}}
function gmapCompile(elements, lat0, lon0, radiusM, opt){
  opt=opt||{};
  const tolM=opt.tolM||2.5, cellE6=opt.cellE6||5000, maxCellBytes=opt.maxCellBytes||8000, maxClass=(opt.maxClass===undefined?7:opt.maxClass);
  const MAX_PIECE_PTS=300;
  const mLat=110574, mLon=111320*Math.cos(lat0*Math.PI/180);
  const dLatE6=Math.ceil(radiusM/mLat*1e6), dLonE6=Math.ceil(radiusM/mLon*1e6);
  const originLatE6=Math.round(lat0*1e6)-dLatE6, originLonE6=Math.round(lon0*1e6)-dLonE6;
  const rows=Math.ceil(2*dLatE6/cellE6)+1, cols=Math.ceil(2*dLonE6/cellE6)+1;
  const cells=new Array(rows*cols); for(let i=0;i<cells.length;i++) cells[i]=[];
  const stats={ways:0,pieces:0,points:0,cells:rows*cols,dropped:0,rows,cols};
  const maxSeg=cellE6*0.9;

  function flush(cx,cy,cls,piece){
    if(piece.length<2) return;
    const ox=cx*cellE6, oy=cy*cellE6;
    for(let s=0;s<piece.length-1;s+=MAX_PIECE_PTS-1){
      const part=piece.slice(s, s+MAX_PIECE_PTS);
      if(part.length<2) break;
      cells[cy*cols+cx].push({cls, pts:part.map(p=>[Math.round(p[0]-ox), Math.round(p[1]-oy)])});
      stats.pieces++; stats.points+=part.length;
    }
  }
  function cellOf(p){
    const cx=Math.floor(p[0]/cellE6), cy=Math.floor(p[1]/cellE6);
    if(cx<0||cy<0||cx>=cols||cy>=rows) return -1;
    return cy*cols+cx;
  }

  for(const el of elements){
    if(!el.geometry || el.geometry.length<2) continue;
    const cls=gmapClassOf(el.tags); if(cls<0 || cls>maxClass) continue;
    stats.ways++;
    const geo=el.geometry;
    const rel=geo.map(g=>[g.lon*1e6-originLonE6, g.lat*1e6-originLatE6]);
    const mpts=rel.map(p=>[p[0]/1e6*mLon, p[1]/1e6*mLat]);
    const keepIdx=gmapSimplifyIdx(mpts, tolM);
    if(keepIdx.length<2) continue;
    const sp=keepIdx.map(i=>rel[i]);
    // pecah segmen panjang agar tidak melompati sel
    const sub=[sp[0]];
    for(let i=1;i<sp.length;i++){
      const a=sp[i-1], b=sp[i];
      const n=Math.max(1, Math.ceil(Math.max(Math.abs(b[0]-a[0]), Math.abs(b[1]-a[1]))/maxSeg));
      for(let k=1;k<=n;k++) sub.push([a[0]+(b[0]-a[0])*k/n, a[1]+(b[1]-a[1])*k/n]);
    }
    // bagi per sel
    let curIdx=cellOf(sub[0]), piece=[], 
        cur=(curIdx>=0)?{cx:curIdx%cols, cy:Math.floor(curIdx/cols)}:null;
    if(cur) piece.push(sub[0]);
    for(let i=1;i<sub.length;i++){
      const p=sub[i], ci=cellOf(p);
      if(ci===curIdx){ if(cur) piece.push(p); continue; }
      if(cur){ piece.push(p); flush(cur.cx,cur.cy,cls,piece); }   // sertakan titik tetangga agar garis menyambung
      if(ci>=0){ cur={cx:ci%cols, cy:Math.floor(ci/cols)}; piece=(curIdx>=0)?[sub[i-1],p]:[p]; }
      else { cur=null; piece=[]; }
      curIdx=ci;
    }
    if(cur) flush(cur.cx,cur.cy,cls,piece);
  }

  // batasi ukuran tiap sel (buang kelas paling "kecil" dulu)
  const bytesOf=list=>list.reduce((s,pc)=>s+4+pc.pts.length*4,0);
  for(const list of cells){
    list.sort((a,b)=>a.cls-b.cls);
    while(bytesOf(list)>maxCellBytes && list.length){ list.pop(); stats.dropped++; }
  }

  // serialisasi
  const tableOff=32, dataOff=tableOff+cells.length*8;
  let total=dataOff; for(const list of cells) total+=bytesOf(list);
  const buf=new ArrayBuffer(total), dv=new DataView(buf), u8=new Uint8Array(buf);
  u8[0]=0x47;u8[1]=0x4D;u8[2]=0x50;u8[3]=0x31;            // "GMP1"
  dv.setUint16(4,1,true); dv.setUint16(6,0,true);
  dv.setInt32(8,originLatE6,true); dv.setInt32(12,originLonE6,true);
  dv.setUint16(16,cellE6,true); dv.setUint16(18,cols,true); dv.setUint16(20,rows,true);
  dv.setUint32(22,tableOff,true); dv.setUint32(26,dataOff,true);
  let off=0, pos=dataOff;
  for(let i=0;i<cells.length;i++){
    const list=cells[i], len=bytesOf(list);
    dv.setUint32(tableOff+i*8, off, true); dv.setUint32(tableOff+i*8+4, len, true);
    for(const pc of list){
      dv.setUint8(pos,pc.cls); dv.setUint8(pos+1,0); dv.setUint16(pos+2,pc.pts.length,true); pos+=4;
      for(const p of pc.pts){ dv.setInt16(pos,p[0],true); dv.setInt16(pos+2,p[1],true); pos+=4; }
    }
    off+=len;
  }
  stats.bytes=total; stats.originLatE6=originLatE6; stats.originLonE6=originLonE6;
  return {bytes:u8, stats};
}

// Coba beberapa tingkat detail sampai ukurannya muat di flash ESP32 (maxTotal byte)
function gmapCompileFit(elements, lat0, lon0, radiusM, maxTotal, opt){
  const tries=[7,6,5,4,3];   // makin kecil = makin sedikit jenis jalan
  let last=null;
  for(const mc of tries){
    last=gmapCompile(elements, lat0, lon0, radiusM, Object.assign({}, opt||{}, {maxClass:mc}));
    last.stats.maxClass=mc;
    if(last.bytes.length<=maxTotal) return last;
  }
  return last;
}

// ══════════ PETA OFFLINE ESP32 — antarmuka ══════════
const GMAP_ESP_URL = 'http://192.168.4.1';
const GMAP_MAX_FLASH = 6000000;     // batas ukuran paket untuk SD card (sebelumnya 760000 = sisa LittleFS)
function gmapSetStatus(t){ const e=document.getElementById('gmapStatus'); if(e) e.textContent=t; }

async function gmapFetchOverpass(lat,lng,rM,svc,onProg){
  const hw='motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street'+(svc?'|service':'');
  const ar='(around:'+rM+','+lat.toFixed(6)+','+lng.toFixed(6)+')';
  const q='[out:json][timeout:90];(way["highway"~"^('+hw+')$"]'+ar+';way["waterway"~"^(river|canal)$"]'+ar+';way["railway"="rail"]'+ar+';);out geom qt;';
  let lastErr=null;
  for(const srv of OVERPASS_SERVERS){
    try{
      if(onProg) onProg('Mengunduh data OSM dari '+new URL(srv).host+' ...');
      const txt=await _nativeFetchPostForm(srv,'data='+encodeURIComponent(q),100000);
      const j=_parseOverpassPayload(txt);
      return j.elements||[];
    }catch(e){ lastErr=e; }
  }
  throw lastErr||new Error('semua server Overpass gagal');
}

function gmapIdb(){ return new Promise((res,rej)=>{ const r=indexedDB.open('gesits_gmap',1); r.onupgradeneeded=()=>r.result.createObjectStore('pkg'); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }); }
async function gmapSavePkg(rec){ const db=await gmapIdb(); return new Promise((res,rej)=>{ const tx=db.transaction('pkg','readwrite'); tx.objectStore('pkg').put(rec,'last'); tx.oncomplete=()=>res(); tx.onerror=()=>rej(tx.error); }); }
async function gmapLoadPkg(){ try{ const db=await gmapIdb(); return await new Promise((res,rej)=>{ const rq=db.transaction('pkg','readonly').objectStore('pkg').get('last'); rq.onsuccess=()=>res(rq.result||null); rq.onerror=()=>rej(rq.error); }); }catch(e){ return null; } }

async function gmapBuildUi(){
  const btn=document.getElementById('gmapBuildBtn');
  if(typeof userLat!=='number' || !userLat || !userLng){ gmapSetStatus('Menunggu sinyal GPS dulu...'); return; }
  const km=Number(document.getElementById('gmapRadius').value)||3, svc=document.getElementById('gmapSvc').checked;
  if(btn) btn.disabled=true;
  try{
    const lat=userLat, lng=userLng;
    const els=await gmapFetchOverpass(lat,lng,km*1000,svc,gmapSetStatus);
    gmapSetStatus('Memproses '+els.length+' elemen jalan ...');
    await new Promise(r=>setTimeout(r,40));
    const out=gmapCompileFit(els,lat,lng,km*1000,GMAP_MAX_FLASH,{});
    const st=out.stats;
    const fit=out.bytes.length<=GMAP_MAX_FLASH;
    await gmapSavePkg({bytes:out.bytes, lat, lng, km, at:Date.now(), stats:st});
    gmapSetStatus((fit?'Paket siap: ':'⚠ Paket MASIH TERLALU BESAR (')+(out.bytes.length/1024).toFixed(0)+' KB'+(fit?'':' — kecilkan radius)')+' · '+st.ways+' jalan, '+st.points+' titik'+(st.maxClass<7?' · jenis jalan dikurangi agar muat':'')+' · pusat '+lat.toFixed(4)+', '+lng.toFixed(4));
  }catch(e){
    gmapSetStatus('Gagal membuat paket: '+(e&&e.name==='AbortError'?'waktu habis (server OSM lambat), coba radius lebih kecil':(e&&e.message||e)));
  }finally{ if(btn) btn.disabled=false; }
}

async function gmapSendUi(){
  const rec=await gmapLoadPkg();
  if(!rec){ gmapSetStatus('Belum ada paket. Tekan "Buat paket peta" dulu (saat online).'); return; }
  gmapSetStatus('Mengirim '+Math.round(rec.bytes.length/1024)+' KB ke ESP32 ...');
  const fd=new FormData(); fd.append('f', new Blob([rec.bytes],{type:'application/octet-stream'}), 'map.gmap');
  const ctl=new AbortController(); const tm=setTimeout(()=>ctl.abort(),240000);
  try{
    const r=await fetch(GMAP_ESP_URL+'/upload',{method:'POST',body:fd,signal:ctl.signal});
    clearTimeout(tm);
    const t=await r.text();
    if(r.ok){
      gmapSetStatus('Terkirim ke ESP32: '+t+'. Mengatur posisi & memulai mode kirim ...');
      await gmapPushPos();                                   // posisi awal = posisi HP sekarang
      try{ await fetch(GMAP_ESP_URL+'/run'); }catch(e){}     // ESP32 restart: WiFi mati, BLE menyambung ke MID
      gmapSetStatus('Selesai. ESP32 beralih ke mode kirim (WiFi GESITS-MAP akan hilang). Sambungkan HP kembali ke internet; peta muncul di MID beberapa detik lagi.');
    } else gmapSetStatus('Gagal: '+t);
  }catch(e){
    clearTimeout(tm);
    gmapSetStatus('Gagal mengirim ('+(e&&e.name==='AbortError'?'waktu habis':(e&&e.message||e))+'). Pastikan HP tersambung ke WiFi GESITS-MAP dan data seluler dimatikan.');
  }
}

// Cadangan: simpan paket sebagai berkas TEKS (base64) lewat menu Bagikan; unggah berkas itu lewat browser di http://192.168.4.1
async function gmapSaveFileUi(){
  const rec=await gmapLoadPkg();
  if(!rec){ gmapSetStatus('Belum ada paket. Tekan "Buat paket peta" dulu.'); return; }
  let bin=''; const u=rec.bytes;
  for(let i=0;i<u.length;i+=0x8000) bin+=String.fromCharCode.apply(null,u.subarray(i,i+0x8000));
  const b64=btoa(bin);
  try{
    if(window.Android && typeof Android.exportFile==='function'){ Android.exportFile('peta_esp32.gmap.txt', b64, 'text/plain'); gmapSetStatus('Pilih tujuan simpan (mis. "Simpan ke Files"). Lalu unggah berkas itu di http://192.168.4.1'); return; }
  }catch(e){}
  const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([b64],{type:'text/plain'})); a.download='peta_esp32.gmap.txt'; document.body.appendChild(a); a.click(); a.remove();
  gmapSetStatus('Berkas peta_esp32.gmap.txt diunduh. Unggah lewat http://192.168.4.1');
}

let _gmapPosTimer=null;
async function gmapPushPos(){
  if(typeof userLat!=='number' || !userLat || !userLng) return;
  const hdg=(typeof userHeading==='number' && isFinite(userHeading)) ? Math.round(((userHeading%360)+360)%360) : 0;
  try{
    const ctl=new AbortController(); const tm=setTimeout(()=>ctl.abort(),2500);
    await fetch(GMAP_ESP_URL+'/pos?lat='+userLat.toFixed(6)+'&lon='+userLng.toFixed(6)+'&hdg='+hdg+'&mpp=3',{signal:ctl.signal});
    clearTimeout(tm);
  }catch(e){ /* ESP32 tidak terjangkau: abaikan */ }
}
function gmapAutoPosToggle(on){
  if(_gmapPosTimer){ clearInterval(_gmapPosTimer); _gmapPosTimer=null; }
  if(on){ _gmapPosTimer=setInterval(gmapPushPos,3000); gmapPushPos(); }
}

// ══════════════════════════════════════════════════════════
// RADIUS JANGKAUAN (RANGE CIRCLE) DI PETA
// ══════════════════════════════════════════════════════════
let _lastRangeCircleTs = 0;
function _buildGeoCircleCoords(lng, lat, radiusKm, steps = 64){
  const coords = [];
  const R = 6371.0;
  const lat1 = lat * Math.PI / 180;
  const lon1 = lng * Math.PI / 180;
  const d = radiusKm / R;
  for(let i = 0; i <= steps; i++){
    const brng = (i / steps) * 2 * Math.PI;
    const lat2 = Math.asin(Math.sin(lat1)*Math.cos(d) + Math.cos(lat1)*Math.sin(d)*Math.cos(brng));
    const lon2 = lon1 + Math.atan2(Math.sin(brng)*Math.sin(d)*Math.cos(lat1), Math.cos(d) - Math.sin(lat1)*Math.sin(lat2));
    coords.push([lon2 * 180 / Math.PI, lat2 * 180 / Math.PI]);
  }
  return coords;
}
function _ensureRangeCircleLayers(){
  if(!mapInstance) return null;
  try{
    let src = mapInstance.getSource('gesits-range-circle');
    if(!src){
      mapInstance.addSource('gesits-range-circle', {
        type: 'geojson',
        data: { type:'FeatureCollection', features:[] }
      });
      src = mapInstance.getSource('gesits-range-circle');
    }
    if(!mapInstance.getLayer('gesits-range-fill')){
      mapInstance.addLayer({
        id: 'gesits-range-fill',
        type: 'fill',
        source: 'gesits-range-circle',
        paint: {
          'fill-color': ['get','fillColor'],
          'fill-opacity': ['get','fillOpacity']
        }
      });
    }
    if(!mapInstance.getLayer('gesits-range-line')){
      mapInstance.addLayer({
        id: 'gesits-range-line',
        type: 'line',
        source: 'gesits-range-circle',
        paint: {
          'line-color': ['get','lineColor'],
          'line-width': 1.8,
          'line-dasharray': [3, 2]
        }
      });
    }
    return src;
  }catch(e){ return null; }
}
function updateMapRangeCircle(force = false){
  if(!mapInstance) return;
  const now = Date.now();
  if(!force && now - _lastRangeCircleTs < 3000) return;
  _lastRangeCircleTs = now;
  const src = _ensureRangeCircleLayers();
  if(!src) return;
  const enabled = (typeof getNavSettings==='function') ? !!getNavSettings().rangeCircle : true;
  if(!enabled || userLat == null || userLng == null){
    src.setData({ type:'FeatureCollection', features:[] });
    return;
  }
  const predKm = parseFloat(typeof getCurrentPredictedRange==='function' ? getCurrentPredictedRange() : '');
  if(!Number.isFinite(predKm) || predKm <= 0.2){
    src.setData({ type:'FeatureCollection', features:[] });
    return;
  }
  const r90 = Math.max(0.2, predKm * 0.9);
  const r50 = Math.max(0.1, predKm * 0.5);
  src.setData({
    type: 'FeatureCollection',
    features: [
      {
        type:'Feature',
        properties:{ fillColor:'#ffa726', fillOpacity:0.06, lineColor:'rgba(255,167,38,0.75)' },
        geometry:{ type:'Polygon', coordinates:[_buildGeoCircleCoords(userLng, userLat, r90)] }
      },
      {
        type:'Feature',
        properties:{ fillColor:'#00e676', fillOpacity:0.11, lineColor:'rgba(0,230,118,0.88)' },
        geometry:{ type:'Polygon', coordinates:[_buildGeoCircleCoords(userLng, userLat, r50)] }
      }
    ]
  });
}

// ══════════════════════════════════════════════════════════
// BACKUP & RESTORE DATA (.json)
// ══════════════════════════════════════════════════════════
const _BACKUP_EXCLUDE_KEYS = new Set(['dev_gh_token', 'dev_cf_cfg']);
function _refreshBackupStatsUi(){
  const el = document.getElementById('backupStatsSub');
  if(!el) return;
  try{
    const trips = (typeof getTripHistory==='function' ? getTripHistory().length : 0);
    el.textContent = trips + ' trip · ' + localStorage.length + ' item';
  }catch(e){}
}
setTimeout(_refreshBackupStatsUi, 800);

function exportAppBackup(){
  const keys = {};
  let count = 0;
  for(let i = 0; i < localStorage.length; i++){
    const k = localStorage.key(i);
    if(!k || _BACKUP_EXCLUDE_KEYS.has(k)) continue;
    keys[k] = localStorage.getItem(k);
    count++;
  }
  const payload = {
    app: 'gesits-dashboard',
    version: (typeof APP_VERSION!=='undefined' ? APP_VERSION : '1.0'),
    exportedAt: new Date().toISOString(),
    keys
  };
  const json = JSON.stringify(payload, null, 2);
  const fname = 'gesits-backup-' + new Date().toISOString().slice(0,10) + '.json';
  if(IS_NATIVE_ANDROID && window.Android && typeof Android.exportFile === 'function'){
    Android.exportFile(fname, json, 'application/json');
    showToast('📤 Backup (' + count + ' item) siap disimpan');
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([json], {type:'application/json'}));
  a.download = fname;
  document.body.appendChild(a); a.click();
  setTimeout(()=>{ try{ URL.revokeObjectURL(a.href); a.remove(); }catch(e){} }, 1000);
  showToast('📤 Backup (' + count + ' item) berhasil diunduh');
}
function triggerRestoreBackup(){
  const inp = document.getElementById('appBackupFileInput');
  if(!inp) return;
  inp.value = '';
  inp.click();
}
let _pendingBackupPayload = null;
function _mergeTripHistoryLists(localArr, backupArr){
  const makeKey = (t)=>{
    if(!t || typeof t!=='object') return '';
    const dt = String(t.date || '');
    const dist = Number(t.distance||0).toFixed(2);
    return dt + '|' + dist;
  };
  const seen = new Set();
  const out = [];
  (Array.isArray(localArr)?localArr:[]).forEach(t=>{
    const k = makeKey(t);
    if(k && !seen.has(k)){ seen.add(k); out.push(t); }
  });
  let added = 0;
  (Array.isArray(backupArr)?backupArr:[]).forEach(t=>{
    const k = makeKey(t);
    if(k && !seen.has(k)){ seen.add(k); out.push(t); added++; }
  });
  out.sort((a,b)=> new Date(b&&b.date||0).getTime() - new Date(a&&a.date||0).getTime());
  return { list: out, added };
}
function confirmAppBackupRestore(mode){
  const p = _pendingBackupPayload;
  closeModal('backupImportModal');
  if(!p || !Array.isArray(p.entries)) return;
  if(mode === 'merge'){
    let addedTrips = 0;
    p.entries.forEach(([k, v]) => {
      if(v === null || v === undefined) return;
      if(k === 'trip_history'){
        try{
          const bArr = JSON.parse(String(v));
          const lArr = JSON.parse(localStorage.getItem('trip_history') || '[]');
          const res = _mergeTripHistoryLists(lArr, bArr);
          localStorage.setItem('trip_history', JSON.stringify(res.list));
          addedTrips = res.added;
        }catch(e){}
      } else if(k === 'bm_charge_log'){
        try{
          const bArr = JSON.parse(String(v));
          const lArr = JSON.parse(localStorage.getItem('bm_charge_log') || '[]');
          const seen = new Set(lArr.map(x=>String(x&&x.ts)));
          const merged = lArr.slice();
          bArr.forEach(x=>{ if(x && !seen.has(String(x.ts))){ seen.add(String(x.ts)); merged.push(x); } });
          merged.sort((a,b)=>(b.ts||0)-(a.ts||0));
          localStorage.setItem('bm_charge_log', JSON.stringify(merged));
        }catch(e){}
      } else if(k === 'gesits_accel_runs'){
        try{
          const bArr = JSON.parse(String(v));
          const lArr = JSON.parse(localStorage.getItem('gesits_accel_runs') || '[]');
          const seen = new Set(lArr.map(x=>String(x&&x.id||x&&x.ts)));
          const merged = lArr.slice();
          bArr.forEach(x=>{
            const rk = String(x&&x.id||x&&x.ts);
            if(x && rk && !seen.has(rk)){ seen.add(rk); merged.push(x); }
          });
          merged.sort((a,b)=>(b.ts||0)-(a.ts||0));
          localStorage.setItem('gesits_accel_runs', JSON.stringify(merged.slice(0,30)));
        }catch(e){}
      } else if(localStorage.getItem(k) === null){
        localStorage.setItem(k, String(v));
        if(k === 'gesits_head_unit_prefs') localStorage.setItem('gesits_hu_restored', '1');
      }
    });
    _pendingBackupPayload = null;
    _refreshBackupStatsUi();
    showToast(`✅ Digabungkan (+${addedTrips} trip baru)! Memuat ulang…`);
    setTimeout(()=>{ location.reload(); }, 700);
    return;
  }
  p.entries.forEach(([k, v]) => {
    if(v === null || v === undefined) localStorage.removeItem(k);
    else {
      localStorage.setItem(k, String(v));
      if(k === 'gesits_head_unit_prefs') localStorage.setItem('gesits_hu_restored', '1');
    }
  });
  _pendingBackupPayload = null;
  _refreshBackupStatsUi();
  showToast('✅ Restore berhasil! Memuat ulang aplikasi…');
  setTimeout(()=>{ location.reload(); }, 700);
}
function _onAppBackupFileSelected(input){
  const file = input && input.files && input.files[0];
  if(!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try{
      const obj = JSON.parse(String(reader.result || ''));
      if(!obj || obj.app !== 'gesits-dashboard' || !obj.keys || typeof obj.keys !== 'object'){
        showToast('File backup tidak valid (bukan format Gesits Dashboard)');
        return;
      }
      const entries = Object.entries(obj.keys).filter(([k]) => !_BACKUP_EXCLUDE_KEYS.has(k));
      const dt = obj.exportedAt ? new Date(obj.exportedAt).toLocaleString('id-ID') : 'tidak diketahui';
      const hasTripInBackup = Object.prototype.hasOwnProperty.call(obj.keys, 'trip_history');
      const localTrips = (typeof getTripHistory==='function') ? getTripHistory() : [];
      const modal = document.getElementById('backupImportModal');
      if(modal && hasTripInBackup && localTrips.length > 0){
        let bCount = 0;
        try{ bCount = JSON.parse(String(obj.keys.trip_history||'[]')).length || 0; }catch(e){}
        _pendingBackupPayload = { entries, dt };
        const descEl = document.getElementById('backupImportDesc');
        if(descEl){
          descEl.textContent = `Backup (${dt}) berisi ${entries.length} item dan ${bCount} trip. Data lokal saat ini memiliki ${localTrips.length} trip. Pilih gabungkan agar trip terbaru tidak terhapus, atau timpa semua.`;
        }
        modal.classList.add('show');
        return;
      }
      if(!confirm(`Restore ${entries.length} item data dari backup (${dt})? Data lokal saat ini akan ditimpa.`)) return;
      _pendingBackupPayload = { entries, dt };
      confirmAppBackupRestore('overwrite');
    }catch(e){
      showToast('Gagal membaca file backup: ' + (e.message || e));
    }
  };
  reader.readAsText(file);
}

// ══════════════════════════════════════════════════════════
// DASHBOARD ESP32 CAN RINGKAS (IN-APP) + WI-FI SOCKET BRIDGE
// ══════════════════════════════════════════════════════════
const _esp32WifiPending = {};
let _esp32WifiSeq = 0;
window.__onEsp32WifiDone = function(requestId, ok, status, payload){
  const cb = _esp32WifiPending[requestId];
  if(!cb) return;
  delete _esp32WifiPending[requestId];
  clearTimeout(cb.timer);
  if(ok) cb.resolve(payload || '');
  else cb.reject(new Error(payload || ('HTTP ' + status)));
};

function esp32WifiFetch(path, timeoutMs){
  const tms = timeoutMs || 4500;
  if(IS_NATIVE_ANDROID && window.Android && typeof Android.esp32WifiGet === 'function'){
    const reqId = 'e3w_' + (++_esp32WifiSeq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if(_esp32WifiPending[reqId]){
          delete _esp32WifiPending[reqId];
          reject(new Error('Timeout menghubungi 192.168.4.1'));
        }
      }, tms);
      _esp32WifiPending[reqId] = { resolve, reject, timer };
      try{
        Android.esp32WifiGet(reqId, path);
      }catch(e){
        clearTimeout(timer);
        delete _esp32WifiPending[reqId];
        reject(e);
      }
    });
  }
  const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  const t = setTimeout(() => { try{ ctl && ctl.abort(); }catch(e){} }, tms);
  return fetch('http://192.168.4.1' + path, { cache:'no-store', signal: ctl ? ctl.signal : undefined })
    .then(async (res) => {
      clearTimeout(t);
      if(!res.ok) throw new Error('HTTP ' + res.status);
      return await res.text();
    })
    .catch((err) => { clearTimeout(t); throw err; });
}

let _e3dOpen = false;
let _e3dPaused = false;
let _e3dBusy = false;
let _e3dTimer = null;
let _e3dSeq = 0;
let _e3dTot = 0;
let _e3dPollCount = 0;
let _e3dNeedStatus = true;
let _e3dBindState = 'unknown';
const _e3dRows = {};
const _e3dLog = [];
let _e3dChain = Promise.resolve();

function _e3dEnqueue(fn){
  const p = _e3dChain.then(fn, fn);
  _e3dChain = p.catch(() => {});
  return p;
}

function _e3dSetBanner(html, level){
  const el = document.getElementById('e3dBanner');
  if(!el) return;
  el.innerHTML = html;
  if(level === 'ok'){
    el.style.color = 'var(--green)';
    el.style.background = 'rgba(94,230,160,.10)';
    el.style.borderColor = 'rgba(94,230,160,.35)';
  } else if(level === 'err'){
    el.style.color = 'var(--danger)';
    el.style.background = 'rgba(255,82,82,.10)';
    el.style.borderColor = 'rgba(255,82,82,.35)';
  } else {
    el.style.color = 'var(--warning)';
    el.style.background = 'rgba(255,167,38,.10)';
    el.style.borderColor = 'rgba(255,167,38,.35)';
  }
}

function _e3dApplyStatus(s){
  if(!s) return;
  if(s.fw){
    const fb = document.getElementById('e3dFwBadge');
    if(fb) fb.textContent = 'FW: ' + s.fw;
    _esp32UpdateFwUI(s.fw);
  }
  const elBaud = document.getElementById('e3dBaud');
  const elMode = document.getElementById('e3dMode');
  const elState = document.getElementById('e3dState');
  const elErr = document.getElementById('e3dErr');
  if(elBaud) elBaud.textContent = s.baud ? ((s.baud / 1000) + ' kbps') : '—';
  if(elMode){
    elMode.textContent = s.listen ? 'LISTEN (Pasif)' : 'NORMAL (ACK)';
    elMode.style.color = s.listen ? 'var(--warning)' : 'var(--green)';
  }
  if(elState){
    elState.textContent = s.state || '—';
    elState.style.color = s.state === 'RUNNING' ? 'var(--green)' : 'var(--danger)';
  }
  if(elErr) elErr.textContent = (s.tec ?? '-') + ' / ' + (s.rec ?? '-') + ' / ' + (s.berr ?? '-');

  const sel = document.getElementById('e3dBaudSel');
  if(sel && s.baud && document.activeElement !== sel){
    sel.value = String(s.baud);
  }
  const bL = document.getElementById('e3dBtnListen');
  const bN = document.getElementById('e3dBtnNormal');
  const bM1 = document.getElementById('e3dBtnMidOn');
  const bM0 = document.getElementById('e3dBtnMidOff');
  if(bL){
    bL.style.borderColor = s.listen ? 'var(--warning)' : 'var(--border)';
    bL.style.color = s.listen ? 'var(--warning)' : 'var(--text)';
    bL.style.background = s.listen ? 'rgba(255,167,38,.12)' : 'transparent';
  }
  if(bN){
    bN.style.borderColor = !s.listen ? 'var(--green)' : 'var(--border)';
    bN.style.color = !s.listen ? 'var(--green)' : 'var(--text)';
    bN.style.background = !s.listen ? 'rgba(var(--green-rgb),.12)' : 'transparent';
  }
  if(bM1){
    bM1.style.borderColor = s.opMode === 1 ? 'var(--green)' : 'var(--border)';
    bM1.style.color = s.opMode === 1 ? 'var(--green)' : 'var(--text)';
    bM1.style.background = s.opMode === 1 ? 'rgba(var(--green-rgb),.12)' : 'transparent';
  }
  if(bM0){
    bM0.style.borderColor = s.opMode === 0 ? '#29b6f6' : 'var(--border)';
    bM0.style.color = s.opMode === 0 ? '#29b6f6' : 'var(--text)';
    bM0.style.background = s.opMode === 0 ? 'rgba(41,182,246,.12)' : 'transparent';
  }

  const abEl = document.getElementById('e3dAbText');
  if(abEl){
    if(s.ab && s.ab.run){
      abEl.style.display = 'block';
      abEl.style.color = 'var(--warning)';
      abEl.textContent = '⏳ Auto-Detect berjalan (' + ((s.ab.idx || 0) + 1) + '/7)...';
    } else if(s.ab && s.ab.best){
      abEl.style.display = 'block';
      abEl.style.color = 'var(--green)';
      abEl.textContent = '✓ Hasil Auto-Detect terakhir: ' + (s.ab.best / 1000) + ' kbps';
    } else {
      abEl.style.display = 'none';
    }
  }
}

function _e3dParseHexBytes(hexStr){
  if(!hexStr) return [];
  return String(hexStr).trim().split(/\s+/).filter(Boolean).map(h => parseInt(h, 16) || 0);
}

function _e3dS8(v){ return v > 127 ? v - 256 : v; }
function _e3dS16le(a, b){ const v = a | (b << 8); return v > 32767 ? v - 65536 : v; }

function _e3dDecodeFrame(idHex, flags, dlc, bytes){
  const isRtr = (flags & 2) !== 0;
  if(isRtr) return;
  const id = String(idHex || '').toUpperCase();
  if((id === '10261100' || id === '10261200') && dlc >= 6){
    const bSrc = document.getElementById('e3dBSrc');
    const bSoc = document.getElementById('e3dBSoc');
    const bVI = document.getElementById('e3dBVI');
    const bTC = document.getElementById('e3dBTC');
    if(bSrc) bSrc.textContent = '(0x' + id + ')';
    if(bSoc) bSoc.textContent = bytes[1] + '% / ' + bytes[2] + '%';
    if(bVI) bVI.textContent = bytes[4] + 'V / ' + _e3dS8(bytes[5]) + 'A';
    if(bTC){
      const prevCyc = (bTC.textContent.split('/')[1] || '—').trim();
      bTC.textContent = bytes[3] + '°C / ' + prevCyc;
    }
  } else if(id === '10261202' && dlc >= 7){
    const bTC = document.getElementById('e3dBTC');
    if(bTC){
      const prevTemp = (bTC.textContent.split('/')[0] || '—').trim();
      bTC.textContent = prevTemp + ' / ' + bytes[6] + 'x';
    }
  } else if(id === '10261022' && dlc >= 8){
    const b1 = bytes[1];
    const modeTxt = (b1 & 0xC0) === 0xC0 ? 'Sport' : ((b1 & 0x40) ? 'Urban' : 'Eco');
    const spd = ((bytes[2] | (bytes[3] << 8)) / 12).toFixed(1);
    const mSpd = document.getElementById('e3dMSpd');
    const mTmp = document.getElementById('e3dMTmp');
    const mTrt = document.getElementById('e3dMTrt');
    const mFlg = document.getElementById('e3dMFlg');
    if(mSpd) mSpd.textContent = spd + ' km/h (' + modeTxt + ')';
    if(mTmp) mTmp.textContent = bytes[4] + '°C / ' + bytes[5] + '°C';
    if(mTrt){
      const prevThr = (mTrt.textContent.split('/')[0] || '—').trim();
      mTrt.textContent = prevThr + ' / ' + _e3dS16le(bytes[6], bytes[7]);
    }
    if(mFlg){
      mFlg.textContent = ((b1 & 1) ? 'PARK' : 'DRIVE') + ((b1 & 4) ? ' REM' : '') + ((b1 & 8) ? ' CRZ' : '') + ((b1 & 16) ? ' STD' : '');
    }
  } else if(id === '10261023' && dlc >= 3){
    const mTrt = document.getElementById('e3dMTrt');
    if(mTrt){
      const prevTrq = (mTrt.textContent.split('/')[1] || '—').trim();
      mTrt.textContent = bytes[2] + '% / ' + prevTrq;
    }
  }
}

function _e3dRenderFrames(rx){
  if(!rx) return;
  if(typeof rx.seq === 'number') _e3dSeq = rx.seq;
  const list = Array.isArray(rx.f) ? rx.f : [];
  if(!list.length) return;
  const tb = document.getElementById('e3dTbody');
  if(!tb) return;
  if(Object.keys(_e3dRows).length === 0) tb.innerHTML = '';

  for(const item of list){
    const ms = item[0], id = String(item[1] || '').toUpperCase(), flags = item[2] | 0, dlc = item[3] | 0, hex = String(item[4] || '');
    const isExt = (flags & 1) !== 0, isRtr = (flags & 2) !== 0, isTx = (flags & 4) !== 0;
    const bytes = _e3dParseHexBytes(hex);
    _e3dDecodeFrame(id, flags, dlc, bytes);
    _e3dTot++;

    if(_e3dLog.length > 5000) _e3dLog.shift();
    _e3dLog.push(ms + ',0x' + id + ',' + (isExt?1:0) + ',' + dlc + ',' + (isRtr?1:0) + ',"' + hex + '"');

    let row = _e3dRows[id];
    if(!row){
      const tr = document.createElement('tr');
      tr.style.borderBottom = '1px solid var(--border)';
      tr.innerHTML = '<td style="padding:4px;color:var(--green);font-weight:700"></td><td style="padding:4px;color:var(--muted)"></td><td style="padding:4px"></td><td style="padding:4px;text-align:right"></td>';
      tb.appendChild(tr);
      row = _e3dRows[id] = { n: 0, el: tr };
    }
    row.n++;
    const c = row.el.children;
    c[0].textContent = '0x' + id;
    c[1].textContent = (isTx ? 'TX ' : '') + (isExt ? 'EXT' : 'STD') + '/' + dlc + (isRtr ? ' RTR' : '');
    c[2].textContent = isRtr ? '(RTR)' : (hex || '—');
    c[3].textContent = row.n;
  }

  const totEl = document.getElementById('e3dTot');
  const uniqEl = document.getElementById('e3dUniq');
  if(totEl) totEl.textContent = _e3dTot;
  if(uniqEl) uniqEl.textContent = Object.keys(_e3dRows).length;
}

async function _e3dPollTick(){
  if(!_e3dOpen || _e3dPaused || _e3dBusy) return;
  _e3dBusy = true;
  try{
    await _e3dEnqueue(async () => {
      if(!_e3dOpen) return;
      _e3dPollCount++;
      const wantStatus = _e3dNeedStatus || (_e3dPollCount % 3 === 1);
      if(wantStatus){
        const raw = await esp32WifiFetch('/can/status', 3500);
        const s = JSON.parse(raw || '{}');
        _e3dApplyStatus(s);
        _e3dNeedStatus = false;
      } else {
        const raw = await esp32WifiFetch('/can/rx?since=' + _e3dSeq, 3500);
        const rx = JSON.parse(raw || '{}');
        _e3dRenderFrames(rx);
      }
      const bindNote = _e3dBindState === 'bound' ? ' · Wi-Fi terikat (anti-seluler aktif)' : '';
      _e3dSetBanner('● Terhubung ke <code>192.168.4.1</code>' + bindNote, 'ok');
    });
  }catch(e){
    const msg = (e && e.message) ? e.message : 'Gagal menghubungi 192.168.4.1';
    _e3dSetBanner('⚠️ ' + msg + '<br>Sambungkan Wi-Fi HP ke <b>Gesits CAN</b> (<code>12345678</code>). Jika tetap gagal, matikan <b>Data Seluler</b> sementara.', 'err');
  }finally{
    _e3dBusy = false;
    if(_e3dOpen){
      clearTimeout(_e3dTimer);
      _e3dTimer = setTimeout(_e3dPollTick, 750);
    }
  }
}

function e3dSendAction(path, label){
  _e3dEnqueue(async () => {
    try{
      const raw = await esp32WifiFetch(path, 4000);
      const r = JSON.parse(raw || '{}');
      if(r && r.ok === false){
        showToast(r.err || ('Gagal: ' + label));
        return;
      }
      _e3dNeedStatus = true;
      const stRaw = await esp32WifiFetch('/can/status', 3500);
      _e3dApplyStatus(JSON.parse(stRaw || '{}'));
      _e3dNeedStatus = false;
      if(label) showToast(label);
    }catch(e){
      showToast('Gagal kirim ke ESP32: ' + ((e && e.message) || 'periksa Wi-Fi Gesits CAN'));
    }
  });
}

function e3dSetMode(m){
  if(m === 'normal' && !confirm('Aktifkan mode NORMAL (ESP32 ikut mengirim ACK & bisa TX ke bus CAN)?')) return;
  e3dSendAction('/mode?set=' + m, 'Mode CAN -> ' + m.toUpperCase());
}

function e3dApplyBaud(){
  const sel = document.getElementById('e3dBaudSel');
  const baud = sel ? sel.value : '250000';
  e3dSendAction('/can/cfg?baud=' + encodeURIComponent(baud), 'Bitrate -> ' + (Number(baud)/1000) + ' kbps');
}

function e3dAutoDetect(){
  e3dSendAction('/can/autodetect', 'Auto-Detect bitrate dimulai (±10 detik)...');
}

const _e3dIcoPause = '<span class="ui-ico" style="width:11px;height:11px"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg></span>Pause';
const _e3dIcoPlay = '<span class="ui-ico" style="width:11px;height:11px"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg></span>Lanjut';

function e3dTogglePause(){
  _e3dPaused = !_e3dPaused;
  const btn = document.getElementById('e3dPauseBtn');
  if(btn) btn.innerHTML = _e3dPaused ? _e3dIcoPlay : _e3dIcoPause;
  if(!_e3dPaused && _e3dOpen) _e3dPollTick();
}

function e3dClearFrames(){
  for(const k of Object.keys(_e3dRows)) delete _e3dRows[k];
  _e3dLog.length = 0;
  _e3dTot = 0;
  const totEl = document.getElementById('e3dTot');
  const uniqEl = document.getElementById('e3dUniq');
  const tb = document.getElementById('e3dTbody');
  if(totEl) totEl.textContent = '0';
  if(uniqEl) uniqEl.textContent = '0';
  if(tb) tb.innerHTML = '<tr><td colspan="4" style="text-align:center;color:var(--muted);padding:14px">Menunggu frame CAN...</td></tr>';
  e3dSendAction('/can/clear', 'Buffer CAN dibersihkan');
}

function e3dDownloadCsv(){
  if(!_e3dLog.length){
    showToast('Belum ada frame CAN untuk diekspor');
    return;
  }
  const csv = 'ms,id,ext,dlc,rtr,data\n' + _e3dLog.join('\n');
  if(IS_NATIVE_ANDROID && window.Android && typeof Android.exportFile === 'function'){
    Android.exportFile('gesits_can_log.csv', csv, 'text/csv');
    showToast('Log CAN CSV siap disimpan/dibagikan');
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type:'text/csv;charset=utf-8' }));
  a.download = 'gesits_can_log.csv';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { try{ URL.revokeObjectURL(a.href); a.remove(); }catch(e){} }, 1000);
}

function openEsp32DashModal(){
  const modal = document.getElementById('esp32DashModal');
  if(!modal) return;
  _e3dOpen = true;
  _e3dPaused = false;
  _e3dNeedStatus = true;
  _e3dPollCount = 0;
  const pBtn = document.getElementById('e3dPauseBtn');
  if(pBtn) pBtn.innerHTML = _e3dIcoPause;

  if(IS_NATIVE_ANDROID && window.Android && typeof Android.bindEsp32Wifi === 'function'){
    try{ _e3dBindState = Android.bindEsp32Wifi(true) || 'unknown'; }catch(e){ _e3dBindState = 'error'; }
  } else {
    _e3dBindState = 'browser';
  }

  if(_e3dBindState === 'no_wifi'){
    _e3dSetBanner('Wi-Fi HP belum aktif. Sambungkan Wi-Fi ke <b>Gesits CAN</b> (<code>12345678</code>) terlebih dahulu.', 'err');
  } else {
    _e3dSetBanner('Menghubungkan ke <code>192.168.4.1</code>... Pastikan Wi-Fi terhubung ke <b>Gesits CAN</b> (matikan Data Seluler jika perlu).', 'warn');
  }

  modal.classList.add('show');
  clearTimeout(_e3dTimer);
  _e3dPollTick();
}

function _e3dCleanup(){
  _e3dOpen = false;
  clearTimeout(_e3dTimer);
  _e3dTimer = null;
  if(IS_NATIVE_ANDROID && window.Android && typeof Android.bindEsp32Wifi === 'function'){
    try{ Android.bindEsp32Wifi(false); }catch(e){}
  }
  _e3dBindState = 'unbound';
}

function closeEsp32DashModal(){
  _e3dCleanup();
  closeModal('esp32DashModal');
}

function openEsp32DashboardWeb(){
  const url = 'http://192.168.4.1/';
  if(IS_NATIVE_ANDROID && window.Android && typeof Android.openUrl === 'function'){
    Android.openUrl(url);
  } else {
    window.open(url, '_blank');
  }
  showToast('Buka http://192.168.4.1 — pastikan Wi-Fi "Gesits CAN" aktif & DATA SELULER dimatikan!');
}

function initStandardModals(){
  document.querySelectorAll('.modal-overlay').forEach(overlay => {
    if(!overlay.id || overlay.id === 'apkDownloadModal') return;
    const closeFn = () => {
      if(overlay.id === 'updateDialogModal') deferAppUpdate();
      else if(overlay.id === 'mirrorModal') closeMirrorModal();
      else if(overlay.id === 'esp32DashModal') closeEsp32DashModal();
      else if(overlay.id === 'trendPickerModal') closeTrendPicker();
      else closeModal(overlay.id);
    };
    if(!overlay.dataset.modalBound){
      overlay.dataset.modalBound = '1';
      overlay.addEventListener('click', (e) => {
        if(e.target === overlay) closeFn();
      });
    }
    const box = overlay.querySelector('.modal');
    if(!box || box.classList.contains('settings-modal') || box.classList.contains('apk-dl-dialog') || overlay.id === 'settingsModal') return;
    if(!box.querySelector('.modal-handle, .report-handle')){
      const handle = document.createElement('div');
      handle.className = 'modal-handle';
      handle.setAttribute('aria-hidden', 'true');
      box.insertBefore(handle, box.firstChild);
    }
    if(!box.querySelector('.modal-close-x')){
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'modal-close-x';
      btn.setAttribute('aria-label', 'Tutup');
      btn.textContent = '✕';
      btn.addEventListener('click', closeFn);
      box.insertBefore(btn, box.firstChild);
    }
  });
}
initStandardModals();

/* ═══════════════════════════════════════════════════════════════════════════
   MODUL FITUR TAMBAHAN:
   1. Peringatan Hujan di Jalur Rute (RainViewer + Open-Meteo Fallback)
   3. Suara Mesin Listrik Dinamis (AVAS WebAudio)
   4. Batas Kecepatan Jalan & Rawan Macet/Banjir/Rusak/Polisi Tidur (OSM + Komunitas)
   5. Mode Konvoi Live (Zero-login MQTT 3.1.1 over WSS)
   ═══════════════════════════════════════════════════════════════════════════ */

function _syncExtraHudDockPos(){
  const dock = document.getElementById('navExtraHudDock');
  const spdEl = document.getElementById('spdOverlay');
  if(!dock) return;
  if(document.body.classList.contains('landscape-mode')){
    dock.style.top = '';
    return;
  }
  if(spdEl && spdEl.offsetHeight > 0){
    dock.style.top = (spdEl.offsetTop + spdEl.offsetHeight + 8) + 'px';
  } else {
    dock.style.top = '';
  }
}

function _syncNavCleanHudPositions(){
  const scr = document.getElementById('screen-navigasi');
  const spdEl = document.getElementById('spdOverlay');
  const togEl = document.getElementById('spdOverlayToggle');
  const sndEl = document.getElementById('navSoundFab');
  const rb = document.getElementById('routeBar');
  const isPortraitClean = !!(scr && scr.classList.contains('nav-clean') && !document.body.classList.contains('landscape-mode'));
  if(!isPortraitClean || !rb || rb.style.display === 'none'){
    if(spdEl) spdEl.style.top = '';
    if(togEl) togEl.style.top = '';
    if(sndEl) sndEl.style.top = '';
    _syncExtraHudDockPos();
    return;
  }
  const topPx = (rb.offsetHeight > 0 ? (rb.offsetTop + rb.offsetHeight + 10) : 96) + 'px';
  if(spdEl) spdEl.style.top = topPx;
  if(togEl) togEl.style.top = topPx;
  if(sndEl) sndEl.style.top = topPx;
  _syncExtraHudDockPos();
}

function _syncNavCleanBottomBar(){
  const etaVal = document.getElementById('ncbEta');
  const distVal = document.getElementById('ncbDist');
  const subVal = document.getElementById('ncbSub');
  if(!etaVal || !subVal) return;
  const rbEta = (document.getElementById('rbEta')?.textContent || '— mnt').trim();
  const rbArr = (document.getElementById('rbArrival')?.textContent || 'tiba —:—').trim();
  const rbDistRaw = (document.getElementById('rbDistLeft')?.textContent || '').replace(/\s*tersisa\s*/i, '').trim();
  etaVal.textContent = rbEta || '— mnt';
  if(distVal) distVal.textContent = rbDistRaw ? ('· ' + rbDistRaw) : '';
  const dest = (typeof destLabel === 'string' && destLabel.trim()) ? destLabel.trim() : '';
  subVal.textContent = dest ? `${rbArr} · ${dest}` : `${rbArr} · Ketuk lihat rute`;
  const dot = document.getElementById('navMenuDot');
  if(dot){
    const hasLiveExtra = (typeof _konvoiCfg !== 'undefined' && !!_konvoiCfg.active)
      || (typeof isRainRadarEnabled === 'function' && isRainRadarEnabled());
    dot.classList.toggle('show', hasLiveExtra);
  }
}

function _syncNavSoundFab(){
  const btn = document.getElementById('navSoundFab');
  const svg = document.getElementById('navSoundFabSvg');
  if(!btn || !svg) return;
  const st = (typeof getNavSettings === 'function') ? getNavSettings() : { voiceNav: true };
  const on = st.voiceNav !== false;
  btn.classList.toggle('muted', !on);
  btn.title = on ? 'Suara panduan aktif (ketuk untuk bisukan)' : 'Suara panduan dibisukan (ketuk untuk aktifkan)';
  svg.innerHTML = on
    ? '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>'
    : '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>';
}

function toggleVoiceNavQuick(){
  if(typeof getNavSettings !== 'function' || typeof saveNavSettings !== 'function') return;
  const s = getNavSettings();
  s.voiceNav = (s.voiceNav === false);
  saveNavSettings(s);
  _syncNavSoundFab();
  _syncNavMenuSheetUi();
  if(!s.voiceNav && typeof stopSpeak === 'function') stopSpeak();
  showToast(s.voiceNav ? '🔊 Suara panduan navigasi aktif' : '🔇 Suara panduan navigasi dibisukan');
}

function _syncNavMenuSheetUi(){
  const setTxt = (id, v) => { const el = document.getElementById(id); if(el) el.textContent = v; };
  const setHtml = (id, v) => { const el = document.getElementById(id); if(el) el.innerHTML = v; };
  setTxt('navMenuOdo', document.getElementById('navStatOdo')?.textContent || '—');
  setTxt('navMenuTrip', document.getElementById('navStatTrip')?.textContent || '0.0 km');
  setTxt('navMenuEff', document.getElementById('navStatEff')?.textContent || '—');
  setTxt('navMenuSoh', document.getElementById('navStatSoh')?.textContent || '—');

  const isNight = currentStyle === 'night', isSat = currentStyle === 'satellite', isHyb = currentStyle === 'hybrid';
  setHtml('nmThemeIco', uiSvg(isNight ? 'moon' : (isSat || isHyb ? 'satellite' : 'sun'), 21));
  setTxt('nmThemeSub', isNight ? 'Gelap' : (isSat ? 'Satelit' : (isHyb ? 'Hybrid' : 'Siang')));
  document.getElementById('nmThemeTile')?.classList.toggle('active', currentStyle !== 'day');

  const camP = (typeof get3dCamAnglePreset === 'function') ? get3dCamAnglePreset() : 'rear';
  const camLbl = (typeof get3dCamPoseConfig === 'function') ? get3dCamPoseConfig(camP).label : 'Belakang';
  setTxt('nmAngleSub', camLbl);
  document.getElementById('nmAngleTile')?.classList.toggle('active', camP !== 'rear');

  const hasCargo = (typeof isMotoCargoMode === 'function') && isMotoCargoMode();
  setHtml('nmCargoIco', uiSvg(hasCargo ? 'package' : 'bike', 21));
  setTxt('nmCargoSub', hasCargo ? 'Muatan' : 'Kosong');
  document.getElementById('nmCargoTile')?.classList.toggle('active', hasCargo);

  const radarOn = (typeof isRainRadarEnabled === 'function') && isRainRadarEnabled();
  setTxt('nmRadarSub', radarOn ? 'Aktif' : 'Nonaktif');
  document.getElementById('nmRadarTile')?.classList.toggle('active', radarOn);

  const avasOn = (typeof _avasCfg !== 'undefined') && !!_avasCfg.enabled;
  setHtml('nmAvasIco', uiSvg(avasOn ? 'volumeOn' : 'volumeOff', 21));
  setTxt('nmAvasSub', avasOn ? 'Aktif' : 'Nonaktif');
  document.getElementById('nmAvasTile')?.classList.toggle('active', avasOn);

  const st = (typeof getNavSettings === 'function') ? getNavSettings() : { voiceNav: true };
  const voiceOn = st.voiceNav !== false;
  setHtml('nmVoiceIco', uiSvg(voiceOn ? 'volumeOn' : 'volumeOff', 21));
  setTxt('nmVoiceSub', voiceOn ? 'Aktif' : 'Bisukan');
  document.getElementById('nmVoiceTile')?.classList.toggle('active', voiceOn);

  const kSub = document.getElementById('nmKonvoiSub');
  if(kSub && typeof _konvoiCfg !== 'undefined'){
    const cnt = (_konvoiCfg.active ? 1 : 0) + (_konvoiState?.members ? _konvoiState.members.size : 0);
    kSub.textContent = _konvoiCfg.active ? `Aktif · Kode ${_konvoiCfg.code} (${cnt} rider)` : 'Touring bareng & pantau posisi rider';
  }
  const prevRow = document.getElementById('nmPreviewRouteRow');
  if(prevRow) prevRow.style.display = (typeof routeActive !== 'undefined' && (routeActive || navActive)) ? 'flex' : 'none';
  if(typeof _syncArMapsUi === 'function') _syncArMapsUi();
  _syncNavCleanBottomBar();
}

function openNavMenuSheet(){
  _syncNavMenuSheetUi();
  openNpSheet('navMenuSheet');
}

(function _initNavCleanHudObservers(){
  const bind = ()=>{
    const rb = document.getElementById('routeBar');
    const spd = document.getElementById('spdOverlay');
    if(typeof ResizeObserver === 'function'){
      const ro = new ResizeObserver(()=>{ _syncNavCleanHudPositions(); });
      if(rb) ro.observe(rb);
      if(spd) ro.observe(spd);
    }
    window.addEventListener('resize', _syncNavCleanHudPositions, { passive:true });
    _syncNavSoundFab();
    syncNavFullscreenState();
  };
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once:true });
  else bind();
})();

function _encodeGeoHash4(lat, lng){
  const b32 = '0123456789bcdefghjkmnpqrstuvwxyz';
  let minLat = -90, maxLat = 90, minLng = -180, maxLng = 180;
  let hash = '', bit = 0, ch = 0, even = true;
  while(hash.length < 4){
    if(even){
      const mid = (minLng + maxLng) / 2;
      if(lng >= mid){ ch |= (1 << (4 - bit)); minLng = mid; } else maxLng = mid;
    } else {
      const mid = (minLat + maxLat) / 2;
      if(lat >= mid){ ch |= (1 << (4 - bit)); minLat = mid; } else maxLat = mid;
    }
    even = !even;
    if(++bit === 5){ hash += b32[ch]; bit = 0; ch = 0; }
  }
  return hash;
}

// ── Minimal Pure-JS MQTT 3.1.1 over WebSocket Client (Zero Dependencies) ──
class _GesitsMqttClient {
  constructor(brokers, clientId, onStatus, onMessage){
    this.brokers = brokers;
    this.brokerIdx = 0;
    this.clientId = clientId;
    this.onStatus = onStatus;
    this.onMessage = onMessage;
    this.ws = null;
    this.connected = false;
    this.wantActive = false;
    this.subs = new Set();
    this.pktId = 1;
    this.pingTimer = null;
    this.retryTimer = null;
    this.retries = 0;
    this.rxBuf = new Uint8Array(0);
    this._enc = new TextEncoder();
    this._dec = new TextDecoder();
  }
  _u16(n){ return [(n >> 8) & 255, n & 255]; }
  _str(s){
    const b = this._enc.encode(String(s || ''));
    return [...this._u16(b.length), ...b];
  }
  _remLen(len){
    const out = [];
    do{
      let d = len % 128;
      len = Math.floor(len / 128);
      if(len > 0) d |= 128;
      out.push(d);
    } while(len > 0);
    return out;
  }
  _sendPkt(headByte, bodyArr){
    if(!this.ws || this.ws.readyState !== 1) return false;
    const rl = this._remLen(bodyArr.length);
    const pkt = new Uint8Array(1 + rl.length + bodyArr.length);
    pkt[0] = headByte;
    pkt.set(rl, 1);
    pkt.set(bodyArr, 1 + rl.length);
    try{ this.ws.send(pkt); return true; }catch(e){ return false; }
  }
  start(){
    this.wantActive = true;
    this._connect();
  }
  stop(){
    this.wantActive = false;
    this.connected = false;
    if(this.pingTimer){ clearInterval(this.pingTimer); this.pingTimer = null; }
    if(this.retryTimer){ clearTimeout(this.retryTimer); this.retryTimer = null; }
    if(this.ws){
      try{ if(this.ws.readyState === 1) this.ws.send(new Uint8Array([0xE0, 0x00])); }catch(e){}
      try{ this.ws.close(); }catch(e){}
      this.ws = null;
    }
    this.onStatus('disconnected', '');
  }
  _connect(){
    if(!this.wantActive) return;
    if(this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
    const url = this.brokers[this.brokerIdx % this.brokers.length];
    const brokerLabel = url.includes('emqx') ? 'EMQX' : 'HiveMQ';
    this.onStatus('connecting', brokerLabel);
    this.rxBuf = new Uint8Array(0);
    let ws;
    try{ ws = new WebSocket(url, 'mqtt'); }catch(e){ this._scheduleRetry(); return; }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    const connGuard = setTimeout(()=>{
      if(this.ws === ws && !this.connected){
        try{ ws.close(); }catch(e){}
      }
    }, 7000);
    ws.onopen = ()=>{
      const varHdr = [0x00, 0x04, 0x4D, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x1E];
      const payload = this._str(this.clientId);
      this._sendPkt(0x10, [...varHdr, ...payload]);
    };
    ws.onmessage = (ev)=>{
      if(!(ev.data instanceof ArrayBuffer)) return;
      const chunk = new Uint8Array(ev.data);
      const merged = new Uint8Array(this.rxBuf.length + chunk.length);
      merged.set(this.rxBuf, 0);
      merged.set(chunk, this.rxBuf.length);
      this.rxBuf = merged;
      this._drainRx(brokerLabel);
    };
    ws.onerror = ()=>{};
    ws.onclose = ()=>{
      clearTimeout(connGuard);
      const wasWs = (this.ws === ws);
      if(wasWs) this.ws = null;
      this.connected = false;
      if(this.pingTimer){ clearInterval(this.pingTimer); this.pingTimer = null; }
      if(this.wantActive) this._scheduleRetry();
      else this.onStatus('disconnected', '');
    };
  }
  _scheduleRetry(){
    if(!this.wantActive || this.retryTimer) return;
    this.retries++;
    if(this.retries >= 2){
      this.brokerIdx = (this.brokerIdx + 1) % this.brokers.length;
      this.retries = 0;
    }
    this.onStatus('reconnecting', '');
    const delay = Math.min(12000, 1800 + this.retries * 2000);
    this.retryTimer = setTimeout(()=>{
      this.retryTimer = null;
      this._connect();
    }, delay);
  }
  _drainRx(brokerLabel){
    while(this.rxBuf.length >= 2){
      const b0 = this.rxBuf[0];
      let mult = 1, rem = 0, pos = 1, ok = false;
      while(pos < this.rxBuf.length && pos <= 4){
        const d = this.rxBuf[pos++];
        rem += (d & 127) * mult;
        if((d & 128) === 0){ ok = true; break; }
        mult *= 128;
      }
      if(!ok || this.rxBuf.length < pos + rem) break;
      const pktBody = this.rxBuf.subarray(pos, pos + rem);
      this.rxBuf = this.rxBuf.subarray(pos + rem);
      const type = b0 >> 4;
      if(type === 2 && pktBody.length >= 2){
        if(pktBody[1] === 0){
          this.connected = true;
          this.retries = 0;
          if(this.pingTimer) clearInterval(this.pingTimer);
          this.pingTimer = setInterval(()=>{ this._sendPkt(0xC0, []); }, 20000);
          for(const tp of this.subs) this._sendSubscribe(tp);
          this.onStatus('connected', brokerLabel);
        } else {
          this.onStatus('error', 'CONNACK ' + pktBody[1]);
        }
      } else if(type === 3 && pktBody.length >= 2){
        const qos = (b0 >> 1) & 0x03;
        const tLen = (pktBody[0] << 8) | pktBody[1];
        let pOff = 2 + tLen;
        if(pOff <= pktBody.length){
          const topic = this._dec.decode(pktBody.subarray(2, pOff));
          if(qos > 0) pOff += 2;
          const payloadStr = pOff <= pktBody.length ? this._dec.decode(pktBody.subarray(pOff)) : '';
          this.onMessage(topic, payloadStr);
        }
      }
    }
  }
  _sendSubscribe(topic){
    if(!this.connected) return;
    const id = this.pktId = (this.pktId % 65534) + 1;
    this._sendPkt(0x82, [...this._u16(id), ...this._str(topic), 0x00]);
  }
  subscribe(topic){
    if(!topic) return;
    if(!this.subs.has(topic)){
      this.subs.add(topic);
      if(this.connected) this._sendSubscribe(topic);
    }
  }
  unsubscribe(topic){
    if(!topic || !this.subs.has(topic)) return;
    this.subs.delete(topic);
    if(this.connected){
      const id = this.pktId = (this.pktId % 65534) + 1;
      this._sendPkt(0xA2, [...this._u16(id), ...this._str(topic)]);
    }
  }
  publish(topic, payloadStr, retain=false){
    if(!this.connected || !topic) return false;
    const payload = this._enc.encode(payloadStr);
    const tBytes = this._str(topic);
    const body = new Uint8Array(tBytes.length + payload.length);
    body.set(tBytes, 0);
    body.set(payload, tBytes.length);
    return this._sendPkt(retain ? 0x31 : 0x30, body);
  }
}

const _GESITS_MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt'
];
function _getGesitsClientId(){
  let id = localStorage.getItem('gesits_client_id');
  if(!id){
    id = 'gs_' + Math.random().toString(36).slice(2, 10);
    localStorage.setItem('gesits_client_id', id);
  }
  return id;
}
// ── ENKRIPSI KONVOI (AES-GCM, kunci & topik diturunkan dari kode room) ──
const KONVOI_CODE_LEN = 12;
const _konvoiKeys = new Map();
function _konvoiDerive(code){
  if(!_konvoiKeys.has(code)) _konvoiKeys.set(code, (async()=>{
    const enc = new TextEncoder();
    const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name:'PBKDF2', salt:enc.encode('gesits-konvoi-v2'), iterations:200000, hash:'SHA-256' }, base, 384));
    const key = await crypto.subtle.importKey('raw', bits.slice(0,32), 'AES-GCM', false, ['encrypt','decrypt']);
    return { key, room:[...bits.slice(32)].map(b=>b.toString(16).padStart(2,'0')).join('') };
  })());
  return _konvoiKeys.get(code);
}
async function _konvoiEncrypt(key, text){
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name:'AES-GCM', iv }, key, new TextEncoder().encode(text)));
  return btoa(String.fromCharCode(...iv, ...ct));
}
async function _konvoiDecrypt(key, b64){
  const raw = Uint8Array.from(atob(b64), c=>c.charCodeAt(0));
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name:'AES-GCM', iv:raw.slice(0,12) }, key, raw.slice(12)));
}
// Kode lain tetap memakai topik "gesits/v1/konvoi/KODE/..."; di sini diubah jadi topik acak + isi terenkripsi.
function _konvoiSecureMqtt(client){
  const pre = 'gesits/v1/konvoi/';
  const rooms = new Map();     // id room → kode
  let chain = Promise.resolve();
  const wrap = name => {
    const raw = client[name].bind(client);
    client[name] = (topic, payload, retain)=>{
      if(!topic || !topic.startsWith(pre)) return raw(topic, payload, retain);
      const [code, ...rest] = topic.slice(pre.length).split('/');
      chain = chain.then(async()=>{
        const k = await _konvoiDerive(code);
        rooms.set(k.room, code);
        const t = `gesits/v2/konvoi/${k.room}/${rest.join('/')}`;
        if(name === 'publish') raw(t, await _konvoiEncrypt(k.key, payload), retain); else raw(t);
      }).catch(e=>console.error('[KONVOI ENKRIPSI]', (e && e.message) || String(e)));
      return true;
    };
  };
  ['publish','subscribe','unsubscribe'].forEach(wrap);
  client.openKonvoi = async (topic, payload)=>{
    const [, , , room, ...rest] = topic.split('/');
    const code = rooms.get(room);
    if(!code) return;
    try{
      const text = await _konvoiDecrypt((await _konvoiDerive(code)).key, payload);
      _onKonvoiMqttMsg(`${pre}${code}/${rest.join('/')}`, text);
    }catch(_){ /* bukan dari anggota dengan kode yang sama */ }
  };
  return client;
}

let _sharedMqtt = null;
function _ensureSharedMqtt(){
  if(_sharedMqtt) return _sharedMqtt;
  _sharedMqtt = new _GesitsMqttClient(
    _GESITS_MQTT_BROKERS,
    _getGesitsClientId(),
    (st, info)=>{
      if(typeof _onKonvoiMqttStatus==='function') _onKonvoiMqttStatus(st, info);
      if(typeof _onDynoBoardMqttStatus==='function') _onDynoBoardMqttStatus(st, info);
    },
    (topic, payload)=>{
      if(topic.startsWith('gesits/v2/konvoi/')){
        _sharedMqtt.openKonvoi(topic, payload);
      } else if(topic.startsWith('gesits/v1/hazards/')){
        if(typeof _onHazardMqttMsg==='function') _onHazardMqttMsg(topic, payload);
      } else if(topic.startsWith('gesits/v1/dyno/')){
        if(typeof _onDynoBoardMqttMsg==='function') _onDynoBoardMqttMsg(topic, payload);
      }
    }
  );
  _konvoiSecureMqtt(_sharedMqtt);
  return _sharedMqtt;
}

// ═══════════════════════════════════════════════════════════════════════════
// FITUR 1: PERINGATAN HUJAN DI JALUR RUTE (RainViewer + Open-Meteo Fallback)
// ═══════════════════════════════════════════════════════════════════════════
const _rainRouteState = {
  lastProbeTs: 0,
  lastKey: '',
  inFlight: false,
  detected: false,
  heavy: false,
  distKm: 0,
  text: '',
  midText: '',
  lastVoiceTs: 0,
  lastMidSig: ''
};

function _sampleRouteAheadPoints(minKm, maxKm){
  if(!Array.isArray(routeCoords) || routeCoords.length < 2) return [];
  const startIdx = Math.max(0, Math.min(routeCoords.length - 1, Number(nearestRouteIdx || 0)));
  const targetsKm = [0.2, 0.5, 1.0, 2.5, 6, 10, 15, 20].filter(k => k >= minKm && k <= maxKm);
  const out = [];
  let cumKm = 0, ti = 0;
  for(let i = startIdx + 1; i < routeCoords.length && ti < targetsKm.length; i++){
    const p0 = routeCoords[i - 1], p1 = routeCoords[i];
    const segKm = haversine(p0[1], p0[0], p1[1], p1[0]) / 1000;
    const nextCum = cumKm + segKm;
    while(ti < targetsKm.length && nextCum >= targetsKm[ti]){
      const t = segKm > 0 ? Math.max(0, Math.min(1, (targetsKm[ti] - cumKm) / segKm)) : 1;
      out.push({
        lat: p0[1] + (p1[1] - p0[1]) * t,
        lng: p0[0] + (p1[0] - p0[0]) * t,
        distKm: targetsKm[ti]
      });
      ti++;
    }
    cumKm = nextCum;
  }
  return out;
}

function _formatRainAheadDist(distKm){
  const km = Number(distKm || 0);
  if(km < 1){
    const m = Math.max(100, Math.round((km * 1000) / 50) * 50);
    return { ui: m + ' m', mid: m + 'm', voice: m + ' meter' };
  }
  return { ui: km.toFixed(1) + ' km', mid: km.toFixed(1) + 'km', voice: km.toFixed(1) + ' kilometer' };
}

function _loadImageCors(url, timeoutMs=6000){
  return new Promise(resolve=>{
    const img = new Image();
    let done = false;
    const finish = (v)=>{ if(!done){ done = true; clearTimeout(t); resolve(v); } };
    const t = setTimeout(()=>finish(null), timeoutMs);
    img.crossOrigin = 'anonymous';
    img.onload = ()=>finish(img);
    img.onerror = ()=>finish(null);
    img.src = url;
  });
}

async function _probeRainViaTiles(samples){
  if(typeof fetchRainRadarFrames === 'function' && (!_rainRadarState || !_rainRadarState.frames || !_rainRadarState.frames.length)){
    await fetchRainRadarFrames(false);
  }
  if(typeof _rainRadarState === 'undefined' || !_rainRadarState.frames || !_rainRadarState.frames.length) return null;
  const host = _rainRadarState.host || 'https://tilecache.rainviewer.com';
  const latest = _rainRadarState.frames[_rainRadarState.frames.length - 1];
  const z = 6;
  const n = Math.pow(2, z);
  const tileCache = new Map();
  let corsFailed = false;

  for(const pt of samples){
    const xf = ((pt.lng + 180) / 360) * n;
    const lr = pt.lat * Math.PI / 180;
    const yf = (1 - Math.log(Math.tan(lr) + 1 / Math.cos(lr)) / Math.PI) / 2 * n;
    const tx = Math.floor(xf), ty = Math.floor(yf);
    const px = Math.min(255, Math.max(0, Math.floor((xf - tx) * 256)));
    const py = Math.min(255, Math.max(0, Math.floor((yf - ty) * 256)));
    const tKey = `${z}/${tx}/${ty}`;
    let imgData = tileCache.get(tKey);
    if(imgData === undefined){
      const url = `${host}${latest.path}/256/${z}/${tx}/${ty}/2/1_1.png`;
      const img = await _loadImageCors(url);
      if(!img){ tileCache.set(tKey, null); continue; }
      try{
        const cv = document.createElement('canvas');
        cv.width = 256; cv.height = 256;
        const c2 = cv.getContext('2d', { willReadFrequently: true });
        c2.drawImage(img, 0, 0, 256, 256);
        imgData = c2.getImageData(0, 0, 256, 256).data;
        tileCache.set(tKey, imgData);
      }catch(e){
        corsFailed = true;
        break;
      }
    }
    if(!imgData) continue;
    let maxA = 0, rAt = 0, gAt = 0, bAt = 0;
    for(let dy = -1; dy <= 1; dy++){
      for(let dx = -1; dx <= 1; dx++){
        const xx = Math.min(255, Math.max(0, px + dx));
        const yy = Math.min(255, Math.max(0, py + dy));
        const idx = (yy * 256 + xx) * 4;
        const a = imgData[idx + 3];
        if(a > maxA){ maxA = a; rAt = imgData[idx]; gAt = imgData[idx + 1]; bAt = imgData[idx + 2]; }
      }
    }
    if(maxA >= 38){
      const heavy = (rAt >= 170 && gAt <= 165) || (rAt >= 195 && gAt >= 140 && bAt <= 95) || (maxA >= 195 && (rAt + gAt) > 310);
      return { ok: true, rain: true, heavy, distKm: pt.distKm };
    }
  }
  if(corsFailed) return null;
  return { ok: true, rain: false, heavy: false, distKm: 0 };
}

async function _probeRainViaOpenMeteo(samples){
  if(!samples.length) return { ok: false };
  const cand = [samples[0], samples[Math.floor(samples.length / 2)], samples[samples.length - 1]];
  const pick = [];
  cand.forEach(p=>{ if(p && !pick.includes(p)) pick.push(p); });
  if(!pick.length) return { ok: false };
  const lats = pick.map(p => p.lat.toFixed(4)).join(',');
  const lngs = pick.map(p => p.lng.toFixed(4)).join(',');
  try{
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lngs}&current=rain,showers,precipitation,weather_code&forecast_days=1&timezone=auto`);
    if(!res.ok) return { ok: false };
    const json = await res.json();
    const list = Array.isArray(json) ? json : [json];
    for(let i = 0; i < list.length; i++){
      const cur = list[i] && list[i].current;
      if(!cur) continue;
      const amt = Number(cur.rain || 0) + Number(cur.showers || 0) + Number(cur.precipitation || 0);
      const wc = Number(cur.weather_code || 0);
      const hasRain = amt >= 0.2 || (wc >= 51 && wc <= 99);
      if(hasRain){
        const heavy = amt >= 4.0 || wc === 65 || wc === 82 || wc >= 95;
        return { ok: true, rain: true, heavy, distKm: pick[i].distKm };
      }
    }
    return { ok: true, rain: false, heavy: false, distKm: 0 };
  }catch(e){
    return { ok: false };
  }
}

function _applyRainRouteUi(){
  const el = document.getElementById('rbRain');
  const st = (typeof getNavSettings==='function') ? getNavSettings() : {};
  const active = !!(navActive && st.rainRouteAlert !== false && _rainRouteState.detected);
  if(el){
    if(!active){
      el.style.display = 'none';
      el.classList.remove('heavy');
    } else {
      el.textContent = _rainRouteState.text;
      el.classList.toggle('heavy', !!_rainRouteState.heavy);
      el.style.display = 'inline-flex';
    }
  }
  const midSig = active ? (_rainRouteState.midText + '|' + (_rainRouteState.heavy ? 1 : 0)) : '';
  if(midSig !== _rainRouteState.lastMidSig){
    _rainRouteState.lastMidSig = midSig;
    try{ if(typeof _nativeMapOn !== 'undefined' && _nativeMapOn && typeof nativeMapPush === 'function') nativeMapPush(); }catch(e){}
  }
}

async function _rainRouteTick(force){
  const el = document.getElementById('rbRain');
  const st = (typeof getNavSettings==='function') ? getNavSettings() : {};
  if(!navActive || !routeActive || st.rainRouteAlert === false){
    _rainRouteState.detected = false;
    _rainRouteState.heavy = false;
    _rainRouteState.text = '';
    _rainRouteState.midText = '';
    _applyRainRouteUi();
    if(el) el.style.display = 'none';
    return;
  }
  const now = Date.now();
  const idxBucket = Math.floor((nearestRouteIdx || 0) / 5);
  const key = (routeCoords ? routeCoords.length : 0) + '_' + idxBucket;
  const minInterval = (_rainRouteState.detected && _rainRouteState.distKm < 2.0) ? 20000 : 50000;
  if(!force && (_rainRouteState.inFlight || (now - _rainRouteState.lastProbeTs < minInterval && _rainRouteState.lastKey === key))){
    _applyRainRouteUi();
    return;
  }
  const samples = _sampleRouteAheadPoints(0.15, 20);
  if(!samples.length){
    _rainRouteState.detected = false;
    _rainRouteState.heavy = false;
    _rainRouteState.text = '';
    _rainRouteState.midText = '';
    _applyRainRouteUi();
    return;
  }
  _rainRouteState.inFlight = true;
  _rainRouteState.lastProbeTs = now;
  _rainRouteState.lastKey = key;
  try{
    let res = await _probeRainViaTiles(samples);
    if(!res) res = await _probeRainViaOpenMeteo(samples);
    if(res && res.ok && res.rain){
      _rainRouteState.detected = true;
      _rainRouteState.heavy = !!res.heavy;
      _rainRouteState.distKm = res.distKm;
      const dFmt = _formatRainAheadDist(res.distKm);
      _rainRouteState.text = (res.heavy ? '⛈️ Hujan lebat ' : '🌧️ Hujan ') + dFmt.ui + ' di depan';
      _rainRouteState.midText = (res.heavy ? 'HUJAN LEBAT ' : 'HUJAN ') + dFmt.mid;
      if(now - _rainRouteState.lastVoiceTs > 240000){
        _rainRouteState.lastVoiceTs = now;
        speakText(`Peringatan, terdeteksi hujan ${res.heavy ? 'lebat ' : ''}${dFmt.voice} di depan pada jalur rute.`);
      }
      if(typeof MAP_LAYOUT !== 'undefined' && MAP_LAYOUT !== 'split' && typeof setMapAlert==='function' && (now - _rainRouteState.lastMidTs > 60000)){
        _rainRouteState.lastMidTs = now;
        setMapAlert(`${res.heavy ? '⛈️ Hujan Lebat' : '🌧️ Hujan'} ~${dFmt.ui} di depan`, res.heavy ? '#ef4444' : '#0288d1', 12000);
      }
    } else if(res && res.ok){
      _rainRouteState.detected = false;
      _rainRouteState.heavy = false;
      _rainRouteState.text = '';
      _rainRouteState.midText = '';
    }
  }finally{
    _rainRouteState.inFlight = false;
    _applyRainRouteUi();
  }
}

function onRbRainTap(){
  if(typeof toggleRainRadar === 'function'){
    toggleRainRadar();
    showToast('🌧️ Menampilkan overlay radar awan hujan di peta');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// FITUR 3: SUARA MESIN LISTRIK DINAMIS (AVAS — WebAudio Real-Time)
// ═══════════════════════════════════════════════════════════════════════════
const AVAS_STORAGE_KEY = 'gesits_avas_cfg';
const _avasCfg = (()=>{
  const def = {
    enabled: false,
    preset: 'cyber',
    speedMode: 'auto28',
    volume: 0.65,
    stateSounds: true,
    standbySound: true,
    customNames: {}
  };
  try{
    const raw = JSON.parse(localStorage.getItem(AVAS_STORAGE_KEY) || '{}');
    return { ...def, ...raw, customNames: { ...(raw.customNames || {}) } };
  }
  catch(e){ return def; }
})();

const AVAS_PRESET_LABELS = {
  cyber: 'Cyber EV',
  sport: 'Sport Turbine',
  chime: 'Halus Komplek',
  matic_bensin: 'Skuter Matic 150cc',
  sport_1cyl: 'Sport 1-Silinder 250cc',
  inline4: 'Moge 4-Silinder (Inline-4)',
  vtwin: 'Cruiser V-Twin',
  custom_mp3: 'Custom MP3'
};

const AVAS_CUE_DEFAULT_LABELS = {
  mode: 'Bawaan (Eco / Urban / Sport)',
  cruise: 'Bawaan (Aktif / Nonaktif)',
  park_drive: 'Bawaan (Gigi Drive aktif)',
  sidestand: 'Bawaan (Naik / Turun)',
  standby: 'Bawaan (Stand Naik + Drive + 0)'
};

const _avasEngine = {
  ctx: null,
  osc1: null,
  osc2: null,
  osc3: null,
  osc4: null,
  lfo: null,
  lfoGain: null,
  g1: null,
  g2: null,
  g3: null,
  g4: null,
  shaper: null,
  filter: null,
  synthGain: null,
  customEngineGain: null,
  customEngineSrc: null,
  customStandbyGain: null,
  customStandbySrc: null,
  oneShotSrc: null,
  master: null,
  loopTimer: null,
  testActive: false,
  testStartTs: 0,
  standbyTestUntil: 0,
  lastStandbyPulseAt: 0,
  lastCueAt: {}
};

// ── IndexedDB penyimpanan MP3 custom AVAS (offline & kapasitas besar) ──
const AVAS_IDB_NAME = 'gesits_avas_audio_db';
const AVAS_IDB_STORE = 'clips';
const _avasCustomBuffers = {}; // { [slot]: { name, buffer, arrayBuffer } }
let _avasPendingPickSlot = null;

function _avasOpenIdb(){
  return new Promise((resolve, reject)=>{
    if(!window.indexedDB){ reject(new Error('IndexedDB tidak tersedia')); return; }
    const req = indexedDB.open(AVAS_IDB_NAME, 1);
    req.onupgradeneeded = ()=>{
      const db = req.result;
      if(!db.objectStoreNames.contains(AVAS_IDB_STORE)) db.createObjectStore(AVAS_IDB_STORE, { keyPath: 'key' });
    };
    req.onsuccess = ()=> resolve(req.result);
    req.onerror = ()=> reject(req.error || new Error('Gagal membuka IndexedDB'));
  });
}

async function _avasIdbPutClip(slot, name, mime, arrayBuffer){
  const db = await _avasOpenIdb();
  return new Promise((resolve, reject)=>{
    const tx = db.transaction(AVAS_IDB_STORE, 'readwrite');
    tx.objectStore(AVAS_IDB_STORE).put({ key: slot, name, mime: mime || 'audio/mpeg', buffer: arrayBuffer });
    tx.oncomplete = ()=>{ try{ db.close(); }catch(_){} resolve(); };
    tx.onerror = ()=>{ try{ db.close(); }catch(_){} reject(tx.error); };
  });
}

async function _avasIdbDeleteClip(slot){
  const db = await _avasOpenIdb();
  return new Promise((resolve, reject)=>{
    const tx = db.transaction(AVAS_IDB_STORE, 'readwrite');
    tx.objectStore(AVAS_IDB_STORE).delete(slot);
    tx.oncomplete = ()=>{ try{ db.close(); }catch(_){} resolve(); };
    tx.onerror = ()=>{ try{ db.close(); }catch(_){} reject(tx.error); };
  });
}

async function _avasIdbGetAllClips(){
  const db = await _avasOpenIdb();
  return new Promise((resolve, reject)=>{
    const tx = db.transaction(AVAS_IDB_STORE, 'readonly');
    const req = tx.objectStore(AVAS_IDB_STORE).getAll();
    req.onsuccess = ()=>{ try{ db.close(); }catch(_){} resolve(req.result || []); };
    req.onerror = ()=>{ try{ db.close(); }catch(_){} reject(req.error); };
  });
}

async function _avasHydrateCustomBuffers(){
  try{
    const rows = await _avasIdbGetAllClips();
    const names = {};
    for(const r of rows){
      if(!r || !r.key) continue;
      names[r.key] = r.name || 'custom.mp3';
      _avasCustomBuffers[r.key] = _avasCustomBuffers[r.key] || {};
      _avasCustomBuffers[r.key].name = r.name || 'custom.mp3';
      _avasCustomBuffers[r.key].arrayBuffer = r.buffer;
      if(_avasEngine.ctx && r.buffer && !_avasCustomBuffers[r.key].buffer){
        try{
          _avasCustomBuffers[r.key].buffer = await _avasEngine.ctx.decodeAudioData(r.buffer.slice(0));
        }catch(_){}
      }
    }
    _avasCfg.customNames = names;
    _saveAvasCfg();
    _syncAvasUi();
  }catch(_){}
}

async function _avasGetDecodedBuffer(slot){
  const entry = _avasCustomBuffers[slot];
  if(entry && entry.buffer) return entry.buffer;
  const ctx = _ensureAvasAudio();
  if(!ctx) return null;
  if(entry && entry.arrayBuffer){
    try{
      entry.buffer = await ctx.decodeAudioData(entry.arrayBuffer.slice(0));
      return entry.buffer;
    }catch(_){ return null; }
  }
  try{
    const rows = await _avasIdbGetAllClips();
    for(const r of rows){
      if(r && r.key === slot && r.buffer){
        _avasCustomBuffers[slot] = {
          name: r.name || 'custom.mp3',
          arrayBuffer: r.buffer,
          buffer: await ctx.decodeAudioData(r.buffer.slice(0))
        };
        return _avasCustomBuffers[slot].buffer;
      }
    }
  }catch(_){}
  return null;
}

function _makeAvasSaturationCurve(amount){
  const n = 256, curve = new Float32Array(n);
  if(!amount || amount <= 0){
    for(let i = 0; i < n; i++) curve[i] = (i * 2) / n - 1;
    return curve;
  }
  const k = amount;
  for(let i = 0; i < n; i++){
    const x = (i * 2) / n - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
}

function _saveAvasCfg(){
  localStorage.setItem(AVAS_STORAGE_KEY, JSON.stringify(_avasCfg));
}

function _avasGetSpeedAndThrottle(){
  if(_avasEngine.testActive){
    const elapsed = (Date.now() - _avasEngine.testStartTs) / 1000;
    if(elapsed >= 4.6){
      _avasEngine.testActive = false;
    } else {
      const p = elapsed < 2.5 ? (elapsed / 2.5) : Math.max(0, 1 - (elapsed - 2.5) / 2.1);
      return { spd: p * 55, thr: Math.min(1, p * 0.92), isTest: true };
    }
  }
  const hasMotorSpd = (typeof isConnected !== 'undefined' && isConnected && motoData && motoData.spd != null && Number.isFinite(Number(motoData.spd)));
  const spd = Math.max(0, hasMotorSpd ? Number(motoData.spd) : Number(typeof userSpeedKmh !== 'undefined' ? userSpeedKmh : 0));
  const thr = (typeof isConnected !== 'undefined' && isConnected && motoData && motoData.throttle != null)
    ? Math.max(0, Math.min(1, Number(motoData.throttle) / 100))
    : Math.min(1, spd / 55);
  return { spd, thr, isTest: false };
}

function _avasIsStandbySafetyCondition(spd, thr){
  const liveOrDemo = (typeof isConnected !== 'undefined' && isConnected) || (typeof _demoModeActive !== 'undefined' && _demoModeActive);
  if(!liveOrDemo || typeof motoData === 'undefined' || !motoData) return false;
  return motoData.sidestand === 0 && motoData.parkState === 'DRIVE' && spd < 0.5 && thr < 0.04;
}

function _ensureAvasAudio(){
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if(!AudioCtx) return null;
  if(!_avasEngine.ctx){
    const ctx = new AudioCtx();
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const osc3 = ctx.createOscillator();
    const osc4 = ctx.createOscillator();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const g1 = ctx.createGain();
    const g2 = ctx.createGain();
    const g3 = ctx.createGain();
    const g4 = ctx.createGain();
    const shaper = ctx.createWaveShaper();
    const filter = ctx.createBiquadFilter();
    const synthGain = ctx.createGain();
    const customEngineGain = ctx.createGain();
    const customStandbyGain = ctx.createGain();
    const master = ctx.createGain();

    g1.gain.value = 0.5;
    g2.gain.value = 0.3;
    g3.gain.value = 0.2;
    g4.gain.value = 0;
    lfo.type = 'sine';
    lfo.frequency.value = 12;
    lfoGain.gain.value = 0;
    shaper.curve = _makeAvasSaturationCurve(0);
    shaper.oversample = '2x';
    filter.type = 'lowpass';
    filter.frequency.value = 420;
    synthGain.gain.value = 1;
    customEngineGain.gain.value = 0;
    customStandbyGain.gain.value = 0;
    master.gain.value = 0;

    osc1.connect(g1); g1.connect(filter);
    osc2.connect(g2); g2.connect(filter);
    osc3.connect(g3); g3.connect(filter);
    osc4.connect(g4); g4.connect(filter);
    lfo.connect(lfoGain); lfoGain.connect(filter.frequency);
    filter.connect(shaper);
    shaper.connect(synthGain);
    synthGain.connect(master);
    customEngineGain.connect(master);
    master.connect(ctx.destination);
    customStandbyGain.connect(ctx.destination);

    osc1.start();
    osc2.start();
    osc3.start();
    osc4.start();
    lfo.start();

    Object.assign(_avasEngine, {
      ctx, osc1, osc2, osc3, osc4, lfo, lfoGain, g1, g2, g3, g4,
      shaper, filter, synthGain, customEngineGain, customStandbyGain, master
    });
    _applyAvasPresetWaveforms();
    _avasHydrateCustomBuffers();
  }
  if(_avasEngine.ctx.state === 'suspended'){
    _avasEngine.ctx.resume().catch(()=>{});
  }
  return _avasEngine.ctx;
}

function _applyAvasPresetWaveforms(){
  if(!_avasEngine.osc1) return;
  const p = _avasCfg.preset;
  if(p === 'sport'){
    _avasEngine.osc1.type = 'sawtooth';
    _avasEngine.osc2.type = 'triangle';
    _avasEngine.osc3.type = 'sine';
    _avasEngine.osc4.type = 'sine';
    _avasEngine.filter.type = 'bandpass';
    _avasEngine.filter.Q.value = 1.9;
    _avasEngine.shaper.curve = _makeAvasSaturationCurve(0);
    _avasEngine.lfoGain.gain.value = 0;
  } else if(p === 'chime'){
    _avasEngine.osc1.type = 'sine';
    _avasEngine.osc2.type = 'sine';
    _avasEngine.osc3.type = 'sine';
    _avasEngine.osc4.type = 'sine';
    _avasEngine.filter.type = 'lowpass';
    _avasEngine.filter.Q.value = 0.7;
    _avasEngine.shaper.curve = _makeAvasSaturationCurve(0);
    _avasEngine.lfoGain.gain.value = 0;
  } else if(p === 'matic_bensin'){
    _avasEngine.osc1.type = 'sawtooth';
    _avasEngine.osc2.type = 'triangle';
    _avasEngine.osc3.type = 'sine';
    _avasEngine.osc4.type = 'sawtooth';
    _avasEngine.filter.type = 'lowpass';
    _avasEngine.filter.Q.value = 1.4;
    _avasEngine.shaper.curve = _makeAvasSaturationCurve(1.8);
    _avasEngine.lfo.type = 'sine';
  } else if(p === 'sport_1cyl'){
    _avasEngine.osc1.type = 'sawtooth';
    _avasEngine.osc2.type = 'square';
    _avasEngine.osc3.type = 'sine';
    _avasEngine.osc4.type = 'sawtooth';
    _avasEngine.filter.type = 'lowpass';
    _avasEngine.filter.Q.value = 2.2;
    _avasEngine.shaper.curve = _makeAvasSaturationCurve(3.4);
    _avasEngine.lfo.type = 'triangle';
  } else if(p === 'inline4'){
    _avasEngine.osc1.type = 'sawtooth';
    _avasEngine.osc2.type = 'sawtooth';
    _avasEngine.osc3.type = 'triangle';
    _avasEngine.osc4.type = 'sine';
    _avasEngine.filter.type = 'lowpass';
    _avasEngine.filter.Q.value = 2.6;
    _avasEngine.shaper.curve = _makeAvasSaturationCurve(2.4);
    _avasEngine.lfo.type = 'sine';
  } else if(p === 'vtwin'){
    _avasEngine.osc1.type = 'sawtooth';
    _avasEngine.osc2.type = 'triangle';
    _avasEngine.osc3.type = 'sine';
    _avasEngine.osc4.type = 'square';
    _avasEngine.filter.type = 'lowpass';
    _avasEngine.filter.Q.value = 1.8;
    _avasEngine.shaper.curve = _makeAvasSaturationCurve(4.2);
    _avasEngine.lfo.type = 'sawtooth';
  } else {
    _avasEngine.osc1.type = 'sine';
    _avasEngine.osc2.type = 'triangle';
    _avasEngine.osc3.type = 'sine';
    _avasEngine.osc4.type = 'sine';
    _avasEngine.filter.type = 'lowpass';
    _avasEngine.filter.Q.value = 1.1;
    _avasEngine.shaper.curve = _makeAvasSaturationCurve(0);
    _avasEngine.lfoGain.gain.value = 0;
  }
}

function _avasStopCustomEngineLoop(){
  if(_avasEngine.customEngineSrc){
    try{ _avasEngine.customEngineSrc.stop(); }catch(_){}
    try{ _avasEngine.customEngineSrc.disconnect(); }catch(_){}
    _avasEngine.customEngineSrc = null;
  }
}

function _avasStopCustomStandbyLoop(){
  if(_avasEngine.customStandbySrc){
    try{ _avasEngine.customStandbySrc.stop(); }catch(_){}
    try{ _avasEngine.customStandbySrc.disconnect(); }catch(_){}
    _avasEngine.customStandbySrc = null;
  }
}

function _avasPlaySynthNotes(notes, volScale){
  const ctx = _ensureAvasAudio();
  if(!ctx) return;
  const now = ctx.currentTime;
  const baseVol = Math.max(0.05, Math.min(0.45, _avasCfg.volume * (volScale || 0.32)));
  let t = now;
  for(const n of notes){
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = n.type || 'sine';
    osc.frequency.setValueAtTime(n.freq, t);
    if(n.slideTo){
      osc.frequency.exponentialRampToValueAtTime(Math.max(25, n.slideTo), t + n.dur);
    }
    const peak = baseVol * (n.gain || 1);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + n.dur);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + n.dur + 0.02);
    t += (n.gap != null ? n.gap : n.dur * 0.88);
  }
}

async function _avasPlayAudioCue(slot, detail){
  const nowMs = Date.now();
  if(_avasEngine.lastCueAt[slot] && nowMs - _avasEngine.lastCueAt[slot] < 240) return;
  _avasEngine.lastCueAt[slot] = nowMs;

  const ctx = _ensureAvasAudio();
  if(!ctx) return;

  // Cek apakah ada MP3 custom untuk slot ini
  if(_avasCfg.customNames && _avasCfg.customNames[slot]){
    const buf = await _avasGetDecodedBuffer(slot);
    if(buf){
      if(_avasEngine.oneShotSrc){
        try{ _avasEngine.oneShotSrc.stop(); }catch(_){}
        try{ _avasEngine.oneShotSrc.disconnect(); }catch(_){}
        _avasEngine.oneShotSrc = null;
      }
      const src = ctx.createBufferSource();
      const g = ctx.createGain();
      src.buffer = buf;
      g.gain.value = Math.max(0.08, Math.min(0.85, _avasCfg.volume * 0.72));
      src.connect(g);
      g.connect(ctx.destination);
      _avasEngine.oneShotSrc = src;
      src.onended = ()=>{
        if(_avasEngine.oneShotSrc === src) _avasEngine.oneShotSrc = null;
        try{ src.disconnect(); g.disconnect(); }catch(_){}
      };
      src.start();
      return;
    }
  }

  // Suara sintetis bawaan per state
  if(slot === 'mode'){
    if(detail === 2){
      _avasPlaySynthNotes([
        { freq: 523, dur: 0.09, type: 'triangle' },
        { freq: 659, dur: 0.09, type: 'triangle' },
        { freq: 784, dur: 0.14, type: 'sine' }
      ], 0.30);
    } else if(detail === 1){
      _avasPlaySynthNotes([
        { freq: 440, dur: 0.10, type: 'sine' },
        { freq: 554, dur: 0.14, type: 'sine' }
      ], 0.28);
    } else {
      _avasPlaySynthNotes([
        { freq: 523, dur: 0.10, type: 'sine' },
        { freq: 392, dur: 0.15, type: 'sine' }
      ], 0.26);
    }
  } else if(slot === 'cruise'){
    if(detail === 1){
      _avasPlaySynthNotes([
        { freq: 587, dur: 0.09, type: 'sine' },
        { freq: 880, dur: 0.16, type: 'sine' }
      ], 0.28);
    } else {
      _avasPlaySynthNotes([
        { freq: 784, dur: 0.09, type: 'sine' },
        { freq: 523, dur: 0.14, type: 'sine' }
      ], 0.24);
    }
  } else if(slot === 'park_drive'){
    if(detail === 'PARK'){
      _avasPlaySynthNotes([
        { freq: 440, dur: 0.10, type: 'triangle' },
        { freq: 294, dur: 0.16, type: 'sine' }
      ], 0.24);
    } else {
      _avasPlaySynthNotes([
        { freq: 330, dur: 0.09, type: 'triangle' },
        { freq: 440, dur: 0.09, type: 'triangle' },
        { freq: 659, dur: 0.17, type: 'sine' }
      ], 0.32);
    }
  } else if(slot === 'sidestand'){
    if(detail === 1){
      _avasPlaySynthNotes([
        { freq: 440, dur: 0.11, type: 'triangle' },
        { freq: 349, dur: 0.18, type: 'triangle' }
      ], 0.28);
    } else {
      _avasPlaySynthNotes([
        { freq: 494, dur: 0.08, type: 'sine' },
        { freq: 659, dur: 0.13, type: 'sine' }
      ], 0.28);
    }
  } else if(slot === 'standby'){
    _avasPlaySynthNotes([
      { freq: 220, dur: 0.14, type: 'sine', gain: 0.9 },
      { freq: 277, dur: 0.18, type: 'triangle', gain: 0.75 }
    ], 0.22);
  }
}

function _onAvasVehicleStateChange(kind, nextVal, prevVal){
  _avasRefreshStandbyLoop();
  if(!_avasCfg.stateSounds) return;
  const liveOrDemo = (typeof isConnected !== 'undefined' && isConnected) || (typeof _demoModeActive !== 'undefined' && _demoModeActive);
  if(!liveOrDemo) return;

  if(kind === 'mode'){
    _avasPlayAudioCue('mode', nextVal);
  } else if(kind === 'cruise'){
    _avasPlayAudioCue('cruise', nextVal);
  } else if(kind === 'park'){
    if(prevVal === 'PARK' && nextVal === 'DRIVE') _avasPlayAudioCue('park_drive', 'DRIVE');
    else if(prevVal === 'DRIVE' && nextVal === 'PARK') _avasPlayAudioCue('park_drive', 'PARK');
  } else if(kind === 'sidestand'){
    _avasPlayAudioCue('sidestand', nextVal);
  }
}

function _avasRefreshStandbyLoop(){
  const { spd, thr } = _avasGetSpeedAndThrottle();
  const needStandby = _avasCfg.standbySound && _avasIsStandbySafetyCondition(spd, thr);
  if(needStandby || _avasCfg.enabled || _avasEngine.testActive || Date.now() < _avasEngine.standbyTestUntil){
    if(needStandby) _ensureAvasAudio();
    _startAvasLoop();
  } else {
    _stopAvasLoopIfIdle();
  }
}

function _avasStep(){
  const statEl = document.getElementById('avasLiveStat');
  const { spd, thr, isTest } = _avasGetSpeedAndThrottle();
  const isStandbyTest = !isTest && (Date.now() < _avasEngine.standbyTestUntil);
  const isStandbySafe = !isTest && ((_avasCfg.standbySound && _avasIsStandbySafetyCondition(spd, thr)) || isStandbyTest);

  if(statEl){
    const modeNote = (_avasCfg.speedMode === 'auto28' && !isTest) ? ' (Auto <28 km/j)' : ' (Aktif)';
    let activeTxt;
    if(isTest) activeTxt = 'Tes sapuan suara…';
    else if(isStandbySafe) activeTxt = 'Safety Standby (Stand Naik · Drive · 0 km/j)';
    else if(!_avasCfg.enabled) activeTxt = 'Nonaktif';
    else if(spd < 0.5 && thr < 0.04) activeTxt = 'Siaga';
    else activeTxt = 'Berbunyi' + modeNote;
    statEl.textContent = `Kecepatan: ${Math.round(spd)} km/j · ${activeTxt}`;
  }
  if(!_avasEngine.ctx || !_avasEngine.master) return;
  const ctx = _avasEngine.ctx;
  const now = ctx.currentTime;
  const tc = 0.055;

  // 1. Kelola suara Safety Mesin Standby (Side Stand naik + Drive + Speed 0)
  if(isStandbySafe){
    const hasCustomStandby = !!(_avasCfg.customNames && _avasCfg.customNames.standby);
    if(hasCustomStandby){
      _avasEngine.customStandbyGain.gain.setTargetAtTime(Math.max(0.05, Math.min(0.45, _avasCfg.volume * 0.35)), now, tc);
      if(!_avasEngine.customStandbySrc){
        _avasGetDecodedBuffer('standby').then(buf=>{
          if(!buf || _avasEngine.customStandbySrc || !_avasEngine.ctx) return;
          const { spd: s2, thr: t2, isTest: it2 } = _avasGetSpeedAndThrottle();
          if(it2 || (!(_avasCfg.standbySound && _avasIsStandbySafetyCondition(s2, t2)) && Date.now() >= _avasEngine.standbyTestUntil)) return;
          const src = _avasEngine.ctx.createBufferSource();
          src.buffer = buf;
          src.loop = true;
          src.connect(_avasEngine.customStandbyGain);
          src.start();
          _avasEngine.customStandbySrc = src;
        });
      }
    } else {
      _avasEngine.customStandbyGain.gain.setTargetAtTime(0, now, tc);
      _avasStopCustomStandbyLoop();
      const nowMs = Date.now();
      if(nowMs - _avasEngine.lastStandbyPulseAt >= 2200){
        _avasEngine.lastStandbyPulseAt = nowMs;
        _avasPlaySynthNotes([
          { freq: 220, dur: 0.14, type: 'sine', gain: 0.9 },
          { freq: 277, dur: 0.18, type: 'triangle', gain: 0.75 }
        ], 0.22);
      }
    }
  } else {
    if(_avasEngine.customStandbyGain) _avasEngine.customStandbyGain.gain.setTargetAtTime(0, now, tc);
    _avasStopCustomStandbyLoop();
  }

  // 2. Kelola suara mesin utama (Sintesis atau Custom MP3)
  const active = isTest || (_avasCfg.enabled && (spd >= 0.5 || thr >= 0.04));
  let speedGainFactor = 0;
  if(active){
    const rampIn = (spd < 0.5 && thr >= 0.04) ? 0.35 : Math.min(1, Math.max(0.28, spd / 5));
    if(!isTest && _avasCfg.speedMode === 'auto28'){
      const fadeOut = spd <= 25 ? 1 : Math.max(0, 1 - (spd - 25) / 6);
      speedGainFactor = rampIn * fadeOut;
    } else {
      speedGainFactor = rampIn;
    }
  }

  const masterVal = active ? Math.max(0, Math.min(0.45, _avasCfg.volume * 0.36 * speedGainFactor)) : 0;
  _avasEngine.master.gain.setTargetAtTime(masterVal, now, tc);
  if(masterVal <= 0.001){
    if(_avasEngine.customEngineGain) _avasEngine.customEngineGain.gain.setTargetAtTime(0, now, tc);
    if(!active) _avasStopCustomEngineLoop();
    if(!isStandbySafe && !_avasCfg.enabled && !isTest) _stopAvasLoopIfIdle();
    return;
  }

  const p = _avasCfg.preset;
  if(p === 'custom_mp3'){
    _avasEngine.synthGain.gain.setTargetAtTime(0, now, tc);
    _avasEngine.customEngineGain.gain.setTargetAtTime(1.4, now, tc);
    const rate = Math.max(0.65, Math.min(2.2, 0.75 + (spd / 55) * 0.95 + thr * 0.2));
    if(_avasEngine.customEngineSrc){
      _avasEngine.customEngineSrc.playbackRate.setTargetAtTime(rate, now, 0.06);
    } else if(_avasCfg.customNames && _avasCfg.customNames.engine){
      _avasGetDecodedBuffer('engine').then(buf=>{
        if(!buf || _avasEngine.customEngineSrc || !_avasEngine.ctx || _avasCfg.preset !== 'custom_mp3') return;
        const src = _avasEngine.ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        src.playbackRate.value = rate;
        src.connect(_avasEngine.customEngineGain);
        src.start();
        _avasEngine.customEngineSrc = src;
      });
    }
    return;
  }

  // Built-in synth presets
  _avasEngine.synthGain.gain.setTargetAtTime(1, now, tc);
  _avasEngine.customEngineGain.gain.setTargetAtTime(0, now, tc);
  _avasStopCustomEngineLoop();

  if(p === 'sport'){
    const f1 = 68 + spd * 5.8 + thr * 28;
    _avasEngine.osc1.frequency.setTargetAtTime(f1, now, tc);
    _avasEngine.osc2.frequency.setTargetAtTime(f1 * 2.0, now, tc);
    _avasEngine.osc3.frequency.setTargetAtTime(f1 * 0.5, now, tc);
    _avasEngine.g1.gain.setTargetAtTime(0.45, now, tc);
    _avasEngine.g2.gain.setTargetAtTime(0.32 + thr * 0.15, now, tc);
    _avasEngine.g3.gain.setTargetAtTime(0.25, now, tc);
    _avasEngine.g4.gain.setTargetAtTime(0, now, tc);
    _avasEngine.lfoGain.gain.setTargetAtTime(0, now, tc);
    _avasEngine.filter.frequency.setTargetAtTime(260 + spd * 34 + thr * 180, now, tc);
  } else if(p === 'chime'){
    const f1 = 112 + spd * 3.1 + thr * 8;
    _avasEngine.osc1.frequency.setTargetAtTime(f1, now, tc);
    _avasEngine.osc2.frequency.setTargetAtTime(f1 * 1.5, now, tc);
    _avasEngine.osc3.frequency.setTargetAtTime(f1 * 2.0, now, tc);
    _avasEngine.g1.gain.setTargetAtTime(0.45, now, tc);
    _avasEngine.g2.gain.setTargetAtTime(0.28, now, tc);
    _avasEngine.g3.gain.setTargetAtTime(0.18, now, tc);
    _avasEngine.g4.gain.setTargetAtTime(0, now, tc);
    _avasEngine.lfoGain.gain.setTargetAtTime(0, now, tc);
    _avasEngine.filter.frequency.setTargetAtTime(580 + spd * 14, now, tc);
  } else if(p === 'matic_bensin'){
    const f1 = 36 + spd * 1.65 + thr * 16;
    _avasEngine.osc1.frequency.setTargetAtTime(f1, now, tc);
    _avasEngine.osc2.frequency.setTargetAtTime(f1 * 2.0, now, tc);
    _avasEngine.osc3.frequency.setTargetAtTime(f1 * 0.5, now, tc);
    _avasEngine.osc4.frequency.setTargetAtTime(f1 * 1.5, now, tc);
    _avasEngine.g1.gain.setTargetAtTime(0.42, now, tc);
    _avasEngine.g2.gain.setTargetAtTime(0.26 + thr * 0.12, now, tc);
    _avasEngine.g3.gain.setTargetAtTime(0.32, now, tc);
    _avasEngine.g4.gain.setTargetAtTime(0.16 + thr * 0.1, now, tc);
    _avasEngine.lfo.frequency.setTargetAtTime(9 + spd * 0.25, now, tc);
    _avasEngine.lfoGain.gain.setTargetAtTime(38 + thr * 28, now, tc);
    _avasEngine.filter.frequency.setTargetAtTime(190 + spd * 10 + thr * 140, now, tc);
  } else if(p === 'sport_1cyl'){
    const gearRatio = spd < 18 ? 1.0 : (spd < 35 ? 0.72 : (spd < 55 ? 0.56 : 0.46));
    const rpmNorm = Math.min(1, Math.max(0.12, (spd * gearRatio) / 24 + thr * 0.22));
    const f1 = 34 + rpmNorm * 64;
    _avasEngine.osc1.frequency.setTargetAtTime(f1, now, tc);
    _avasEngine.osc2.frequency.setTargetAtTime(f1 * 2.0, now, tc);
    _avasEngine.osc3.frequency.setTargetAtTime(f1 * 0.5, now, tc);
    _avasEngine.osc4.frequency.setTargetAtTime(f1 * 3.0, now, tc);
    _avasEngine.g1.gain.setTargetAtTime(0.46, now, tc);
    _avasEngine.g2.gain.setTargetAtTime(0.28 + thr * 0.14, now, tc);
    _avasEngine.g3.gain.setTargetAtTime(0.38, now, tc);
    _avasEngine.g4.gain.setTargetAtTime(0.14 + thr * 0.12, now, tc);
    _avasEngine.lfo.frequency.setTargetAtTime(11 + rpmNorm * 22, now, tc);
    _avasEngine.lfoGain.gain.setTargetAtTime(65 + thr * 55, now, tc);
    _avasEngine.filter.frequency.setTargetAtTime(220 + rpmNorm * 540 + thr * 220, now, tc);
  } else if(p === 'inline4'){
    const gearRatio = spd < 16 ? 1.0 : (spd < 30 ? 0.76 : (spd < 48 ? 0.6 : 0.48));
    const rpmNorm = Math.min(1, Math.max(0.15, (spd * gearRatio) / 22 + thr * 0.25));
    const f1 = 74 + rpmNorm * 168;
    _avasEngine.osc1.frequency.setTargetAtTime(f1, now, tc);
    _avasEngine.osc2.frequency.setTargetAtTime(f1 * 1.5, now, tc);
    _avasEngine.osc3.frequency.setTargetAtTime(f1 * 2.0, now, tc);
    _avasEngine.osc4.frequency.setTargetAtTime(f1 * 0.5, now, tc);
    _avasEngine.g1.gain.setTargetAtTime(0.44, now, tc);
    _avasEngine.g2.gain.setTargetAtTime(0.32 + thr * 0.14, now, tc);
    _avasEngine.g3.gain.setTargetAtTime(0.26, now, tc);
    _avasEngine.g4.gain.setTargetAtTime(0.22, now, tc);
    _avasEngine.lfo.frequency.setTargetAtTime(18 + rpmNorm * 30, now, tc);
    _avasEngine.lfoGain.gain.setTargetAtTime(45 + thr * 35, now, tc);
    _avasEngine.filter.frequency.setTargetAtTime(340 + rpmNorm * 1100 + thr * 300, now, tc);
  } else if(p === 'vtwin'){
    const f1 = 27 + spd * 1.15 + thr * 14;
    _avasEngine.osc1.frequency.setTargetAtTime(f1, now, tc);
    _avasEngine.osc2.frequency.setTargetAtTime(f1 * 1.485, now, tc);
    _avasEngine.osc3.frequency.setTargetAtTime(f1 * 0.5, now, tc);
    _avasEngine.osc4.frequency.setTargetAtTime(f1 * 0.75, now, tc);
    _avasEngine.g1.gain.setTargetAtTime(0.48, now, tc);
    _avasEngine.g2.gain.setTargetAtTime(0.3 + thr * 0.12, now, tc);
    _avasEngine.g3.gain.setTargetAtTime(0.42, now, tc);
    _avasEngine.g4.gain.setTargetAtTime(0.22, now, tc);
    _avasEngine.lfo.frequency.setTargetAtTime(7.5 + spd * 0.22, now, tc);
    _avasEngine.lfoGain.gain.setTargetAtTime(72 + thr * 45, now, tc);
    _avasEngine.filter.frequency.setTargetAtTime(155 + spd * 8 + thr * 135, now, tc);
  } else {
    const f1 = 74 + spd * 4.7 + thr * 18;
    _avasEngine.osc1.frequency.setTargetAtTime(f1, now, tc);
    _avasEngine.osc2.frequency.setTargetAtTime(f1 * 2.0, now, tc);
    _avasEngine.osc3.frequency.setTargetAtTime(f1 * 1.498, now, tc);
    _avasEngine.g1.gain.setTargetAtTime(0.5, now, tc);
    _avasEngine.g2.gain.setTargetAtTime(0.26 + thr * 0.12, now, tc);
    _avasEngine.g3.gain.setTargetAtTime(0.22, now, tc);
    _avasEngine.g4.gain.setTargetAtTime(0, now, tc);
    _avasEngine.lfoGain.gain.setTargetAtTime(0, now, tc);
    _avasEngine.filter.frequency.setTargetAtTime(380 + spd * 26 + thr * 120, now, tc);
  }
}

function _startAvasLoop(){
  if(_avasEngine.loopTimer) return;
  _avasEngine.loopTimer = setInterval(_avasStep, 60);
}
function _stopAvasLoopIfIdle(){
  const { spd, thr } = _avasGetSpeedAndThrottle();
  const needStandby = (_avasCfg.standbySound && _avasIsStandbySafetyCondition(spd, thr)) || Date.now() < _avasEngine.standbyTestUntil;
  if(!_avasCfg.enabled && !_avasEngine.testActive && !needStandby && _avasEngine.loopTimer){
    clearInterval(_avasEngine.loopTimer);
    _avasEngine.loopTimer = null;
    if(_avasEngine.ctx && _avasEngine.master){
      _avasEngine.master.gain.setTargetAtTime(0, _avasEngine.ctx.currentTime, 0.04);
    }
    if(_avasEngine.ctx && _avasEngine.customStandbyGain){
      _avasEngine.customStandbyGain.gain.setTargetAtTime(0, _avasEngine.ctx.currentTime, 0.04);
    }
    _avasStopCustomEngineLoop();
    _avasStopCustomStandbyLoop();
  }
}

function _syncAvasUi(){
  const chk = document.getElementById('avasEnabledChk');
  if(chk) chk.checked = !!_avasCfg.enabled;
  const stChk = document.getElementById('avasStateSoundsChk');
  if(stChk) stChk.checked = !!_avasCfg.stateSounds;
  const sbChk = document.getElementById('avasStandbySoundChk');
  if(sbChk) sbChk.checked = !!_avasCfg.standbySound;

  document.querySelectorAll('#avasPresetGrid .avas-preset-btn').forEach(btn=>{
    btn.classList.toggle('active', btn.dataset.preset === _avasCfg.preset);
  });

  const names = _avasCfg.customNames || {};
  const engLbl = document.getElementById('avasEngineCustomName');
  const engDel = document.getElementById('avasEngineDelBtn');
  if(engLbl){
    engLbl.textContent = names.engine ? `Custom: ${names.engine}` : 'Belum ada file · Pilih MP3 untuk suara mesin';
    engLbl.style.color = names.engine ? 'var(--green)' : '';
  }
  if(engDel) engDel.style.display = names.engine ? 'inline-flex' : 'none';

  Object.keys(AVAS_CUE_DEFAULT_LABELS).forEach(slot=>{
    const subEl = document.getElementById('avasCueSub_' + slot);
    const delEl = document.getElementById('avasCueDel_' + slot);
    if(subEl){
      subEl.textContent = names[slot] ? `MP3: ${names[slot]}` : AVAS_CUE_DEFAULT_LABELS[slot];
      subEl.style.color = names[slot] ? 'var(--green)' : '';
    }
    if(delEl) delEl.style.display = names[slot] ? 'inline-flex' : 'none';
  });

  const aBtn = document.getElementById('avasModeAutoBtn');
  const allBtn = document.getElementById('avasModeAllBtn');
  if(aBtn) aBtn.classList.toggle('active', _avasCfg.speedMode === 'auto28');
  if(allBtn) allBtn.classList.toggle('active', _avasCfg.speedMode === 'all');
  const sl = document.getElementById('avasVolSlider');
  const vl = document.getElementById('avasVolLabel');
  if(sl) sl.value = String(Math.round(_avasCfg.volume * 100));
  if(vl) vl.textContent = Math.round(_avasCfg.volume * 100) + '%';

  const qaBtn = document.getElementById('navQaAvasBtn');
  if(qaBtn){
    qaBtn.innerHTML = uiSvg(_avasCfg.enabled ? 'volumeOn' : 'volumeOff', 13) + '<span>AVAS</span>';
    qaBtn.classList.toggle('active', !!_avasCfg.enabled);
  }
  const sBtn = document.getElementById('sideAvasBtn');
  if(sBtn) sBtn.classList.toggle('active', !!_avasCfg.enabled);

  const pSub = document.getElementById('pintasanAvasSub');
  if(pSub){
    const lbl = (_avasCfg.preset === 'custom_mp3' && names.engine)
      ? `MP3 (${names.engine})`
      : (AVAS_PRESET_LABELS[_avasCfg.preset] || 'Cyber EV');
    pSub.textContent = _avasCfg.enabled ? `Aktif · ${lbl}` : 'Nonaktif · Ketuk atur suara';
  }
}

function openAvasSheet(){
  _syncAvasUi();
  _avasHydrateCustomBuffers();
  if(typeof window.ridingAudioRefresh === 'function') window.ridingAudioRefresh(false);
  openNpSheet('avasSheet');
  _avasStep();
}
function setAvasEnabled(val){
  _avasCfg.enabled = !!val;
  _saveAvasCfg();
  if(_avasCfg.enabled){
    if(_avasCfg.preset === 'custom_mp3' && !(_avasCfg.customNames && _avasCfg.customNames.engine)){
      showToast('⚠️ Pilih file MP3 dulu untuk preset Custom MP3');
    } else {
      showToast('🔊 Suara Mesin AVAS aktif');
    }
    _ensureAvasAudio();
    _startAvasLoop();
  } else {
    _avasEngine.testActive = false;
    _avasStep();
    _stopAvasLoopIfIdle();
    showToast('🔇 Suara Mesin AVAS dimatikan');
  }
  _syncAvasUi();
}
function setAvasStateSounds(val){
  _avasCfg.stateSounds = !!val;
  _saveAvasCfg();
  if(_avasCfg.stateSounds) _ensureAvasAudio();
  _syncAvasUi();
}
function setAvasStandbySound(val){
  _avasCfg.standbySound = !!val;
  _saveAvasCfg();
  _avasRefreshStandbyLoop();
  _syncAvasUi();
}
function toggleAvasQuick(){
  setAvasEnabled(!_avasCfg.enabled);
}
function setAvasPreset(preset){
  if(preset === 'custom_mp3' && !(_avasCfg.customNames && _avasCfg.customNames.engine)){
    _avasCfg.preset = preset;
    _saveAvasCfg();
    _syncAvasUi();
    avasPickMp3('engine');
    return;
  }
  _avasCfg.preset = preset;
  _saveAvasCfg();
  _applyAvasPresetWaveforms();
  _syncAvasUi();
  if(_avasCfg.enabled) _avasStep();
}
function setAvasSpeedMode(mode){
  _avasCfg.speedMode = (mode === 'all') ? 'all' : 'auto28';
  _saveAvasCfg();
  _syncAvasUi();
  if(_avasCfg.enabled) _avasStep();
}
function setAvasVolume(pct){
  _avasCfg.volume = Math.max(0.1, Math.min(1, Number(pct || 65) / 100));
  _saveAvasCfg();
  _syncAvasUi();
}
function avasPlayTest(){
  if(_avasCfg.preset === 'custom_mp3' && !(_avasCfg.customNames && _avasCfg.customNames.engine)){
    showToast('⚠️ Upload file MP3 untuk Suara Mesin Custom terlebih dahulu');
    avasPickMp3('engine');
    return;
  }
  _ensureAvasAudio();
  _avasEngine.testActive = true;
  _avasEngine.testStartTs = Date.now();
  _startAvasLoop();
  _avasStep();
  setTimeout(()=>{ if(!_avasCfg.enabled) _stopAvasLoopIfIdle(); }, 4900);
}
function avasPreviewCue(slot){
  _ensureAvasAudio();
  if(slot === 'standby'){
    _avasEngine.standbyTestUntil = Date.now() + 2600;
    _avasEngine.lastStandbyPulseAt = 0;
    _startAvasLoop();
    _avasStep();
    setTimeout(()=>{ _avasStopCustomStandbyLoop(); _stopAvasLoopIfIdle(); }, 2750);
    return;
  }
  const detailMap = { mode: 2, cruise: 1, park_drive: 'DRIVE', sidestand: 0 };
  _avasPlayAudioCue(slot, detailMap[slot]);
}
function avasPickMp3(slot){
  _avasPendingPickSlot = slot;
  const inp = document.getElementById('avasCustomMp3Input');
  if(!inp) return;
  inp.value = '';
  inp.click();
}
async function _onAvasMp3Picked(inp){
  const file = inp && inp.files && inp.files[0];
  const slot = _avasPendingPickSlot;
  _avasPendingPickSlot = null;
  if(!file || !slot) return;
  if(file.size > 15 * 1024 * 1024){
    showToast('⚠️ Ukuran file audio maksimal 15 MB');
    return;
  }
  try{
    const arrBuf = await file.arrayBuffer();
    const ctx = _ensureAvasAudio();
    if(!ctx) throw new Error('AudioContext tidak tersedia');
    const decoded = await ctx.decodeAudioData(arrBuf.slice(0));
    await _avasIdbPutClip(slot, file.name, file.type, arrBuf);
    _avasCustomBuffers[slot] = { name: file.name, arrayBuffer: arrBuf, buffer: decoded };
    _avasCfg.customNames = { ...(_avasCfg.customNames || {}), [slot]: file.name };
    if(slot === 'engine') _avasCfg.preset = 'custom_mp3';
    _saveAvasCfg();
    _syncAvasUi();
    showToast(`✅ Suara custom disimpan: ${file.name}`);
  }catch(e){
    showToast('⚠️ File audio gagal dibaca — pastikan format MP3/WAV/OGG valid');
  }
}
async function avasClearMp3(slot){
  try{ await _avasIdbDeleteClip(slot); }catch(_){}
  delete _avasCustomBuffers[slot];
  if(_avasCfg.customNames){
    delete _avasCfg.customNames[slot];
  }
  if(slot === 'engine'){
    _avasStopCustomEngineLoop();
    if(_avasCfg.preset === 'custom_mp3') _avasCfg.preset = 'cyber';
  }
  if(slot === 'standby') _avasStopCustomStandbyLoop();
  _saveAvasCfg();
  _syncAvasUi();
  showToast('Suara custom dihapus, kembali ke suara bawaan');
}
if(_avasCfg.enabled || _avasCfg.stateSounds || _avasCfg.standbySound){
  const _unlockSavedAvas = ()=>{
    if(_avasCfg.enabled || _avasCfg.stateSounds || _avasCfg.standbySound){
      _ensureAvasAudio();
      if(_avasCfg.enabled) _startAvasLoop();
    }
    document.removeEventListener('touchstart', _unlockSavedAvas);
    document.removeEventListener('click', _unlockSavedAvas);
  };
  document.addEventListener('touchstart', _unlockSavedAvas, { passive:true });
  document.addEventListener('click', _unlockSavedAvas, { passive:true });
}

// ═══════════════════════════════════════════════════════════════════════════
// FITUR 4: BATAS KECEPATAN JALAN (OSM) & PERINGATAN RAWAN JALAN (OSM+KOMUNITAS)
// ═══════════════════════════════════════════════════════════════════════════
const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter'
];
const _roadLimitState = {
  limitKmh: null,
  source: '',
  roadName: '',
  highway: '',
  overspeed: false,
  lastQueryTs: 0,
  lastLat: null,
  lastLng: null,
  inFlight: false,
  lastWarnTs: 0
};

function _parseOsmMaxspeed(tags){
  if(!tags) return null;
  const raw = String(tags.maxspeed || '').trim();
  if(raw){
    const m = raw.match(/(\d+)/);
    if(m){
      let n = parseInt(m[1], 10);
      if(/mph/i.test(raw)) n = Math.round(n * 1.60934);
      if(n >= 10 && n <= 130) return { limit: n, source: 'osm' };
    }
    if(/urban/i.test(raw)) return { limit: 50, source: 'osm' };
    if(/rural/i.test(raw)) return { limit: 80, source: 'osm' };
  }
  const hw = String(tags.highway || '').toLowerCase();
  const map = {
    living_street: 15, residential: 30, unclassified: 30, service: 25,
    tertiary: 40, tertiary_link: 40, secondary: 50, secondary_link: 50,
    primary: 60, primary_link: 60, trunk: 60, trunk_link: 50, motorway: 80
  };
  if(map[hw]) return { limit: map[hw], source: 'kelas' };
  return null;
}

async function _fetchOverpassJson(query){
  for(const ep of OVERPASS_ENDPOINTS){
    try{
      const ac = new AbortController();
      const tm = setTimeout(()=>ac.abort(), 7500);
      const res = await fetch(ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: 'data=' + encodeURIComponent(query),
        signal: ac.signal
      });
      clearTimeout(tm);
      if(res.ok) return _parseOverpassPayload(await res.text());
    }catch(e){}
  }
  return null;
}

async function _querySpeedLimitAt(lat, lng){
  const now = Date.now();
  const moved = (_roadLimitState.lastLat == null) ? 1e9 : haversine(_roadLimitState.lastLat, _roadLimitState.lastLng, lat, lng);
  if(_roadLimitState.inFlight || (moved < 110 && now - _roadLimitState.lastQueryTs < 20000)) return;
  _roadLimitState.inFlight = true;
  _roadLimitState.lastQueryTs = now;
  _roadLimitState.lastLat = lat;
  _roadLimitState.lastLng = lng;
  try{
    const q = `[out:json][timeout:6];way(around:45,${lat.toFixed(5)},${lng.toFixed(5)})["highway"~"motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service"];out tags center 6;`;
    const data = await _fetchOverpassJson(q);
    if(data && Array.isArray(data.elements) && data.elements.length){
      let best = null, bestD = Infinity;
      for(const el of data.elements){
        const parsed = _parseOsmMaxspeed(el.tags);
        if(!parsed) continue;
        const clat = el.center ? el.center.lat : lat;
        const clng = el.center ? el.center.lon : lng;
        const d = haversine(lat, lng, clat, clng);
        if(d < bestD){
          bestD = d;
          best = { limit: parsed.limit, source: parsed.source, name: (el.tags && el.tags.name) || '', hw: (el.tags && el.tags.highway) || '' };
        }
      }
      if(best){
        _roadLimitState.limitKmh = best.limit;
        _roadLimitState.source = best.source;
        _roadLimitState.roadName = best.name;
        _roadLimitState.highway = best.hw;
        _speedLimitEval();
      }
    }
  }finally{
    _roadLimitState.inFlight = false;
  }
}

function _speedLimitEval(){
  const badge = document.getElementById('navSpeedLimitBadge');
  const numEl = document.getElementById('navSpeedLimitNum');
  const st = (typeof getNavSettings==='function') ? getNavSettings() : {};
  if(!badge || !numEl) return;
  if(st.speedLimitAlert === false || !_roadLimitState.limitKmh){
    badge.style.display = 'none';
    _roadLimitState.overspeed = false;
    return;
  }
  const hasMotorSpd = (typeof isConnected!=='undefined' && isConnected && motoData && motoData.spd != null);
  const spd = hasMotorSpd ? Number(motoData.spd || 0) : Number(typeof userSpeedKmh!=='undefined' ? (userSpeedKmh || 0) : 0);
  const limit = _roadLimitState.limitKmh;
  const over = spd >= 12 && spd > (limit + 5);
  _roadLimitState.overspeed = over;

  numEl.textContent = String(limit);
  badge.style.display = 'flex';
  badge.classList.toggle('overspeed', over);
  _syncExtraHudDockPos();

  if(over){
    const now = Date.now();
    if(now - _roadLimitState.lastWarnTs > 45000){
      _roadLimitState.lastWarnTs = now;
      if(typeof setMapAlert==='function'){
        setMapAlert(`⚠️ Batas ${limit} km/j (Anda ${Math.round(spd)} km/j)`, '#e53935', 8000);
      }
      if(navActive){
        speakText(`Perhatian, batas kecepatan jalan ${limit} kilometer per jam.`);
      }
    }
  }
}

function onSpeedLimitBadgeTap(){
  if(!_roadLimitState.limitKmh) return;
  const srcTxt = _roadLimitState.source === 'osm' ? 'Data batas jalan OSM' : `Estimasi kelas jalan (${_roadLimitState.highway || 'umum'})`;
  const roadTxt = _roadLimitState.roadName ? _roadLimitState.roadName + ' · ' : '';
  showToast(`🚦 ${roadTxt}Batas ${_roadLimitState.limitKmh} km/j (${srcTxt})`);
}

// ── Rawan Macet, Banjir, Jalan Rusak, Polisi Tidur (OSM + Komunitas) ──
const HAZARDS_STORE_KEY = 'gesits_road_hazards_v1';
const HAZARD_META = {
  macet:        { icon: '🚦', label: 'Rawan Macet',     color: '#f59e0b', ttlMs: 3 * 3600000 },
  banjir:       { icon: '🌊', label: 'Banjir / Genangan', color: '#0288d1', ttlMs: 6 * 3600000 },
  rusak:        { icon: '🕳️', label: 'Jalan Rusak',     color: '#ef4444', ttlMs: 14 * 86400000 },
  polisi_tidur: { icon: '〰️', label: 'Polisi Tidur',    color: '#a855f7', ttlMs: 30 * 86400000 }
};

let _selectedHazardType = 'banjir';
let _osmHazards = [];
let _communityHazards = (()=>{
  try{
    const arr = JSON.parse(localStorage.getItem(HAZARDS_STORE_KEY) || '[]');
    const now = Date.now();
    return Array.isArray(arr) ? arr.filter(h => h && h.exp > now) : [];
  }catch(e){ return []; }
})();
const _hazardScanState = { lastTs: 0, lastLat: null, lastLng: null, inFlight: false, subHash: '', lastAlertById: new Map() };

function _saveCommunityHazards(){
  const now = Date.now();
  _communityHazards = _communityHazards.filter(h => h && h.exp > now).slice(-80);
  localStorage.setItem(HAZARDS_STORE_KEY, JSON.stringify(_communityHazards));
}

function _allMergedHazards(){
  const now = Date.now();
  const validComm = _communityHazards.filter(h => h && h.exp > now);
  return [...validComm, ..._osmHazards];
}

function _subscribeHazardGeohash(lat, lng){
  const gh = _encodeGeoHash4(lat, lng);
  if(gh === _hazardScanState.subHash) return;
  const mqtt = _ensureSharedMqtt();
  if(_hazardScanState.subHash){
    mqtt.unsubscribe('gesits/v1/hazards/' + _hazardScanState.subHash);
  }
  _hazardScanState.subHash = gh;
  if(!mqtt.wantActive) mqtt.start();
  mqtt.subscribe('gesits/v1/hazards/' + gh);
}

function _onHazardMqttMsg(topic, payloadStr){
  try{
    const d = JSON.parse(payloadStr);
    if(!d || !d.id || d.lat == null || d.lng == null) return;
    if(d.remove){
      _communityHazards = _communityHazards.filter(h => h.id !== d.id);
    } else if(HAZARD_META[d.type]){
      const idx = _communityHazards.findIndex(h => h.id === d.id);
      const item = {
        id: String(d.id), type: d.type, lat: Number(d.lat), lng: Number(d.lng),
        note: String(d.note || '').slice(0, 60), ts: Number(d.ts || Date.now()),
        exp: Number(d.exp || (Date.now() + HAZARD_META[d.type].ttlMs)),
        by: String(d.by || 'Rider'), src: 'komunitas'
      };
      if(idx >= 0) _communityHazards[idx] = item;
      else _communityHazards.push(item);
    }
    _saveCommunityHazards();
    updateHazardsMapLayer(false);
  }catch(e){}
}

async function _hazardsScanTick(force){
  if(userLat == null || userLng == null) return;
  _subscribeHazardGeohash(userLat, userLng);
  const now = Date.now();
  const moved = (_hazardScanState.lastLat == null) ? 1e9 : haversine(_hazardScanState.lastLat, _hazardScanState.lastLng, userLat, userLng);
  if(!force && (_hazardScanState.inFlight || (moved < 900 && now - _hazardScanState.lastTs < 120000))) return;

  _hazardScanState.inFlight = true;
  _hazardScanState.lastTs = now;
  _hazardScanState.lastLat = userLat;
  _hazardScanState.lastLng = userLng;

  try{
    const lat = userLat, lng = userLng;
    const q = `[out:json][timeout:8];(` +
      `node(around:1300,${lat.toFixed(4)},${lng.toFixed(4)})["traffic_calming"~"bump|hump|table|rumble_strip"];` +
      `way(around:1300,${lat.toFixed(4)},${lng.toFixed(4)})["ford"="yes"];` +
      `way(around:1300,${lat.toFixed(4)},${lng.toFixed(4)})["flood_prone"="yes"];` +
      `way(around:1300,${lat.toFixed(4)},${lng.toFixed(4)})["smoothness"~"bad|very_bad|horrible|very_horrible|impassable"];` +
      `);out center 35;`;
    const data = await _fetchOverpassJson(q);
    if(data && Array.isArray(data.elements)){
      const found = [];
      for(const el of data.elements){
        const elLat = el.lat != null ? el.lat : (el.center ? el.center.lat : null);
        const elLng = el.lon != null ? el.lon : (el.center ? el.center.lon : null);
        if(elLat == null || elLng == null) continue;
        const tags = el.tags || {};
        let type = 'rusak', note = tags.name || '';
        if(tags.traffic_calming){ type = 'polisi_tidur'; note = note || 'Polisi tidur OSM'; }
        else if(tags.ford === 'yes' || tags.flood_prone === 'yes'){ type = 'banjir'; note = note || 'Area rawan genangan OSM'; }
        else { type = 'rusak'; note = note || 'Permukaan jalan rusak OSM'; }
        found.push({ id: 'osm_' + el.id, type, lat: elLat, lng: elLng, note, src: 'osm' });
      }
      _osmHazards = found;
      updateHazardsMapLayer(false);
    }
  }finally{
    _hazardScanState.inFlight = false;
  }
}

let _hazardMapClickBound = false;
function updateHazardsMapLayer(recreate){
  if(!mapInstance || !mapInstance.isStyleLoaded()) return;
  const show = !!(typeof getNavLayers==='function' && getNavLayers().hazards !== false);
  const fc = {
    type: 'FeatureCollection',
    features: show ? _allMergedHazards().map(h => {
      const m = HAZARD_META[h.type] || HAZARD_META.rusak;
      return {
        type: 'Feature',
        properties: { id: h.id, type: h.type, icon: m.icon, label: m.icon + ' ' + m.label, color: m.color, note: h.note || '', src: h.src || '' },
        geometry: { type: 'Point', coordinates: [h.lng, h.lat] }
      };
    }) : []
  };
  try{
    const src = mapInstance.getSource('nav-hazards-src');
    if(src && !recreate){
      src.setData(fc);
      return;
    }
    ['nav-hazards-label', 'nav-hazards-circle'].forEach(l => { if(mapInstance.getLayer(l)) mapInstance.removeLayer(l); });
    if(mapInstance.getSource('nav-hazards-src')) mapInstance.removeSource('nav-hazards-src');

    mapInstance.addSource('nav-hazards-src', { type: 'geojson', data: fc });
    mapInstance.addLayer({
      id: 'nav-hazards-circle', type: 'circle', source: 'nav-hazards-src',
      paint: {
        'circle-radius': 9,
        'circle-color': ['get', 'color'],
        'circle-stroke-width': 2.2,
        'circle-stroke-color': '#ffffff',
        'circle-opacity': 0.92
      }
    });
    mapInstance.addLayer({
      id: 'nav-hazards-label', type: 'symbol', source: 'nav-hazards-src', minzoom: 12.5,
      layout: {
        'text-field': ['get', 'label'],
        'text-size': 10.5,
        'text-offset': [0, 1.45],
        'text-anchor': 'top',
        'text-optional': true
      },
      paint: {
        'text-color': '#ffffff',
        'text-halo-color': '#0b1116',
        'text-halo-width': 1.8
      }
    });
    if(!_hazardMapClickBound){
      _hazardMapClickBound = true;
      mapInstance.on('click', 'nav-hazards-circle', (e)=>{
        const f = e.features && e.features[0];
        if(!f) return;
        const p = f.properties || {};
        showToast(`${p.label}${p.note ? ' · ' + p.note : ''}`);
      });
    }
  }catch(e){}
}

function _hazardAlertTick(){
  const chipEl = document.getElementById('rbHazard');
  const st = (typeof getNavSettings==='function') ? getNavSettings() : {};
  if(userLat == null || userLng == null || st.hazardAlert === false){
    if(chipEl) chipEl.style.display = 'none';
    return;
  }
  const hazards = _allMergedHazards();
  let nearest = null, nearestDist = Infinity;

  if(navActive && Array.isArray(routeCoords) && routeCoords.length >= 2){
    const startIdx = Math.max(0, Math.min(routeCoords.length - 1, Number(nearestRouteIdx || 0)));
    const aheadPts = [];
    let acc = 0;
    for(let i = startIdx; i < routeCoords.length && acc <= 500; i += 2){
      if(i > startIdx) acc += haversine(routeCoords[i-1][1], routeCoords[i-1][0], routeCoords[i][1], routeCoords[i][0]);
      aheadPts.push(routeCoords[i]);
    }
    for(const h of hazards){
      const dDirect = haversine(userLat, userLng, h.lat, h.lng);
      if(dDirect > 450) continue;
      const onRoute = aheadPts.some(pt => haversine(pt[1], pt[0], h.lat, h.lng) <= 55);
      if(onRoute && dDirect < nearestDist){ nearestDist = dDirect; nearest = h; }
    }
  } else {
    for(const h of hazards){
      const dDirect = haversine(userLat, userLng, h.lat, h.lng);
      if(dDirect <= 220 && dDirect < nearestDist){ nearestDist = dDirect; nearest = h; }
    }
  }

  if(!nearest){
    if(chipEl) chipEl.style.display = 'none';
    return;
  }
  const meta = HAZARD_META[nearest.type] || HAZARD_META.rusak;
  const distTxt = Math.max(20, Math.round(nearestDist / 10) * 10) + ' m';
  if(chipEl){
    if(navActive){
      chipEl.textContent = `${meta.icon} ${meta.label} ${distTxt}`;
      chipEl.classList.toggle('crit', nearest.type === 'banjir' || nearest.type === 'rusak');
      chipEl.style.display = 'inline-flex';
    } else {
      chipEl.style.display = 'none';
    }
  }
  const now = Date.now();
  const prevAt = _hazardScanState.lastAlertById.get(nearest.id) || 0;
  if(now - prevAt > 600000){
    _hazardScanState.lastAlertById.set(nearest.id, now);
    if(typeof setMapAlert==='function'){
      setMapAlert(`${meta.icon} ${meta.label} ${distTxt} di depan`, meta.color, 9000);
    }
    if(navActive || nearest.type === 'banjir'){
      speakText(`Hati-hati, ${meta.label} sekitar ${distTxt} di depan.`);
    }
  }
}

function selectHazardReportType(t){
  _selectedHazardType = HAZARD_META[t] ? t : 'banjir';
  document.querySelectorAll('.hazard-pick-btn').forEach(btn=>{
    btn.classList.toggle('active', btn.dataset.htype === _selectedHazardType);
  });
}

function renderHazardNearbyList(){
  const wrap = document.getElementById('hazardNearbyList');
  if(!wrap) return;
  if(userLat == null || userLng == null){
    wrap.innerHTML = '<div style="font-size:11.5px;color:var(--muted);padding:8px 0;text-align:center">Menunggu sinyal GPS…</div>';
    return;
  }
  const items = _allMergedHazards()
    .map(h => ({ ...h, d: haversine(userLat, userLng, h.lat, h.lng) }))
    .filter(h => h.d <= 3000)
    .sort((a, b) => a.d - b.d)
    .slice(0, 12);
  if(!items.length){
    wrap.innerHTML = '<div style="font-size:11.5px;color:var(--muted);padding:8px 0;text-align:center">Belum ada laporan rawan jalan di sekitar Anda.</div>';
    return;
  }
  wrap.innerHTML = items.map(h => {
    const m = HAZARD_META[h.type] || HAZARD_META.rusak;
    const dStr = h.d >= 1000 ? (h.d/1000).toFixed(1)+' km' : Math.round(h.d)+' m';
    const actBtn = h.src === 'komunitas'
      ? `<button type="button" class="btn-std" onclick="removeCommunityHazard('${escapeHtml(h.id)}')" style="min-height:36px;padding:4px 10px;font-size:11px">Sudah Aman</button>`
      : `<span style="font-size:10px;color:var(--muted)">OSM</span>`;
    return `<div class="hazard-nearby-item">
      <div><b>${m.icon} ${m.label} · ${dStr}</b><span>${escapeHtml(h.note || (h.src==='osm'?'Peta OpenStreetMap':'Laporan rider'))}</span></div>
      ${actBtn}
    </div>`;
  }).join('');
}

function openHazardReportSheet(){
  selectHazardReportType(_selectedHazardType);
  renderHazardNearbyList();
  openNpSheet('hazardReportSheet');
}
function onRbHazardTap(){ openHazardReportSheet(); }

function submitHazardReport(){
  if(userLat == null || userLng == null){
    showToast('📍 Tunggu sinyal GPS aktif sebelum melapor');
    return;
  }
  const m = HAZARD_META[_selectedHazardType] || HAZARD_META.banjir;
  const note = (document.getElementById('hazardNoteInput')?.value || '').trim();
  const id = 'hz_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
  const item = {
    id, type: _selectedHazardType, lat: userLat, lng: userLng, note,
    ts: Date.now(), exp: Date.now() + m.ttlMs,
    by: _konvoiCfg.name || 'Rider Gesits', src: 'komunitas'
  };
  _communityHazards.push(item);
  _saveCommunityHazards();
  const gh = _encodeGeoHash4(userLat, userLng);
  const mqtt = _ensureSharedMqtt();
  if(!mqtt.wantActive) mqtt.start();
  mqtt.publish('gesits/v1/hazards/' + gh, JSON.stringify(item), false);
  const noteInput = document.getElementById('hazardNoteInput');
  if(noteInput) noteInput.value = '';
  updateHazardsMapLayer(false);
  renderHazardNearbyList();
  _hazardAlertTick();
  showToast(`✅ ${m.icon} ${m.label} dilaporkan ke peta & komunitas`);
}

function removeCommunityHazard(id){
  const target = _communityHazards.find(h => h.id === id);
  _communityHazards = _communityHazards.filter(h => h.id !== id);
  _saveCommunityHazards();
  if(target){
    const gh = _encodeGeoHash4(target.lat, target.lng);
    const mqtt = _ensureSharedMqtt();
    if(mqtt.connected) mqtt.publish('gesits/v1/hazards/' + gh, JSON.stringify({ id, remove: true }), false);
  }
  updateHazardsMapLayer(false);
  renderHazardNearbyList();
  _hazardAlertTick();
  showToast('✓ Titik rawan dihapus');
}

// ═══════════════════════════════════════════════════════════════════════════
// FITUR 5: MODE KONVOI / TOURING BARENG (Real-Time MQTT WSS)
// ═══════════════════════════════════════════════════════════════════════════
const KONVOI_CFG_KEY = 'gesits_konvoi_cfg';
const _konvoiCfg = (()=>{
  const def = { name: 'Rider Gesits', code: '', active: false };
  try{ return { ...def, ...JSON.parse(localStorage.getItem(KONVOI_CFG_KEY) || '{}') }; }
  catch(e){ return def; }
})();

const _konvoiState = {
  subCode: '',
  connStatus: 'disconnected',
  brokerLabel: '',
  members: new Map(), // clientId -> {id,name,lat,lng,spd,soc,hdg,ts}
  markers: new Map(), // clientId -> {marker,el,box,tag,m}
  kumpul: null,       // {lat,lng,label,by,ts}
  pubTimer: null,
  lagAlertTs: new Map(),
  socAlertTs: new Map()
};

function _saveKonvoiCfg(){
  localStorage.setItem(KONVOI_CFG_KEY, JSON.stringify(_konvoiCfg));
}
function saveKonvoiRiderName(val){
  const v = String(val || '').trim();
  if(v){ _konvoiCfg.name = v; _saveKonvoiCfg(); if(_konvoiCfg.active) _konvoiPublishSelf(); }
}
function konvoiGenerateCode(){
  if(_konvoiCfg.active){ showToast('Keluar Konvoi dulu sebelum membuat kode baru'); return; }
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = 'GS';
  for(const r of crypto.getRandomValues(new Uint8Array(KONVOI_CODE_LEN - 2))) c += chars[r % chars.length];
  const inp = document.getElementById('konvoiCodeInput');
  if(inp) inp.value = c;
  _konvoiCfg.code = c;
  _saveKonvoiCfg();
}

let _konvoiMyStatus = { st: '', stTs: 0 };

function _konvoiPublishSelf(leaving=false){
  if(!_konvoiState.subCode || userLat == null || userLng == null) return;
  const mqtt = _ensureSharedMqtt();
  if(!mqtt.connected) return;
  const myId = _getGesitsClientId();
  const hasMotorSpd = (typeof isConnected!=='undefined' && isConnected && motoData && motoData.spd != null);
  const spd = Math.round(hasMotorSpd ? Number(motoData.spd || 0) : Number(typeof userSpeedKmh!=='undefined' ? (userSpeedKmh || 0) : 0));
  const socRaw = (typeof getEffSoc==='function') ? getEffSoc() : null;
  const hasMySt = _konvoiMyStatus.st && (Date.now() - _konvoiMyStatus.stTs <= 600000);
  const payload = {
    id: myId,
    name: _konvoiCfg.name || 'Rider Gesits',
    lat: Number(userLat.toFixed(6)),
    lng: Number(userLng.toFixed(6)),
    spd,
    soc: socRaw != null ? Math.round(Number(socRaw)) : null,
    hdg: Math.round(userHeading || 0),
    st: hasMySt ? _konvoiMyStatus.st : '',
    stTs: hasMySt ? _konvoiMyStatus.stTs : 0,
    ts: Date.now(),
    leaving: !!leaving
  };
  mqtt.publish(`gesits/v1/konvoi/${_konvoiState.subCode}/m/${myId}`, JSON.stringify(payload), false);
}

function _onKonvoiMqttStatus(st, info){
  _konvoiState.connStatus = st;
  _konvoiState.brokerLabel = info || '';
  if(st === 'connected' && _konvoiCfg.active && _konvoiState.subCode){
    _konvoiPublishSelf(false);
  }
  _syncKonvoiUi();
}

function _onKonvoiMqttMsg(topic, payloadStr){
  if(!_konvoiCfg.active || !_konvoiState.subCode) return;
  const prefix = `gesits/v1/konvoi/${_konvoiState.subCode}/`;
  if(!topic.startsWith(prefix)) return;
  try{
    const d = JSON.parse(payloadStr);
    const myId = _getGesitsClientId();
    if(topic.slice(prefix.length).startsWith('m/')){
      if(!d || !d.id || d.id === myId) return;
      if(d.leaving){
        _konvoiState.members.delete(d.id);
      } else if(d.lat != null && d.lng != null){
        _konvoiState.members.set(d.id, { ...d, rxTs: Date.now() });
      }
      _konvoiCheckAlerts();
      updateKonvoiMapLayer(false);
      _syncKonvoiUi();
      if(!_konvoiState._badgeTracked && _konvoiFresh().length > 0 && typeof window._konvoiTrackSessionStat === 'function'){
        _konvoiState._badgeTracked = true;
        window._konvoiTrackSessionStat();
      }
    } else if(topic === prefix + 'ctrl' && d){
      if(d.type === 'kumpul' && d.lat != null && d.lng != null){
        _konvoiState.kumpul = { lat: d.lat, lng: d.lng, label: d.label || 'Titik Kumpul', by: d.by || 'Anggota', ts: d.ts || Date.now() };
        updateKonvoiMapLayer(false);
        _syncKonvoiUi();
        if(d.id !== myId){
          showToast(`📍 ${d.by || 'Ketua'} set Titik Kumpul baru`);
          speakText('Titik kumpul konvoi telah diperbarui.');
          if(typeof setMapAlert==='function') setMapAlert(`📍 Titik Kumpul dari ${d.by || 'Konvoi'}`, '#f59e0b', 10000);
        }
      } else if(d.type === 'voice' && d.id !== myId){
        _pttReceive(d);
      } else if(d.type === 'status' || d.type === 'route'){
        _konvoiOnCtrlExtra(d);
      } else if(d.type === 'ping' && d.id !== myId){
        showToast(`📣 ${d.by || 'Anggota'} memanggil kumpul konvoi!`);
        speakText(`Panggilan kumpul dari ${d.by || 'anggota konvoi'}.`);
        if(typeof setMapAlert==='function') setMapAlert(`📣 Ping Kumpul · ${d.by || 'Konvoi'}`, '#0288d1', 10000);
      }
    }
  }catch(e){}
}

function _konvoiCheckAlerts(){
  if(!_konvoiCfg.active || userLat == null || userLng == null) return;
  const now = Date.now();
  let anyWarn = false;
  for(const m of _konvoiState.members.values()){
    if(now - m.rxTs > 90000) continue;
    const d = haversine(userLat, userLng, m.lat, m.lng);
    if(d > konvoiLimitM()){
      anyWarn = true;
      const lastLag = _konvoiState.lagAlertTs.get(m.id) || 0;
      if(now - lastLag > 180000){
        _konvoiState.lagAlertTs.set(m.id, now);
        const km = (d / 1000).toFixed(1);
        showToast(`👥 ${konvoiPref('role','')==='leader'?'Rombongan terputus':'Konvoi'}: ${m.name} berjarak ${km} km`);
        speakText(`Anggota konvoi ${m.name} berjarak ${km} kilometer.`);
        if(typeof setMapAlert==='function') setMapAlert(`👥 ${m.name} jarak ${km} km`, '#f59e0b', 10000);
      }
    }
    if(m.soc != null && m.soc > 0 && m.soc <= 20){
      anyWarn = true;
      const lastSoc = _konvoiState.socAlertTs.get(m.id) || 0;
      if(now - lastSoc > 300000){
        _konvoiState.socAlertTs.set(m.id, now);
        showToast(`🔋 Baterai ${m.name} tinggal ${m.soc}%`);
        speakText(`Perhatian, baterai ${m.name} tersisa ${m.soc} persen.`);
        if(typeof setMapAlert==='function') setMapAlert(`🔋 ${m.name} SOC ${m.soc}%`, '#ef4444', 10000);
      }
    }
  }
  const pill = document.getElementById('konvoiHudPill');
  if(pill) pill.classList.toggle('warn', anyWarn);
}

function _konvoiStartRoom(code){
  code = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if(code.length < KONVOI_CODE_LEN){ _konvoiCfg.active = false; _saveKonvoiCfg(); showToast('Kode lama/terlalu pendek. Tekan Buat Kode untuk kode 12 karakter'); return; }
  if(!(window.crypto && crypto.subtle)){ showToast('Perangkat ini tidak mendukung enkripsi konvoi'); return; }
  const mqtt = _ensureSharedMqtt();
  if(_konvoiState.subCode && _konvoiState.subCode !== code){
    mqtt.unsubscribe(`gesits/v1/konvoi/${_konvoiState.subCode}/m/+`);
    mqtt.unsubscribe(`gesits/v1/konvoi/${_konvoiState.subCode}/ctrl`);
    _konvoiState.members.clear();
  }
  _konvoiCfg.code = code;
  _konvoiCfg.active = true;
  _konvoiState.subCode = code;
  _saveKonvoiCfg();

  if(!mqtt.wantActive) mqtt.start();
  mqtt.subscribe(`gesits/v1/konvoi/${code}/m/+`);
  mqtt.subscribe(`gesits/v1/konvoi/${code}/ctrl`);
  if(_konvoiState.pubTimer) clearInterval(_konvoiState.pubTimer);
  _konvoiState.pubTimer = setInterval(()=>{ _konvoiPublishSelf(false); _syncKonvoiUi(); }, 4000);
  _konvoiPublishSelf(false);
  _syncKonvoiUi();
  updateKonvoiMapLayer(false);
  showToast(`👥 Bergabung ke Konvoi ${code}`);
}

function _konvoiLeaveRoom(){
  _konvoiPublishSelf(true);
  _konvoiCfg.active = false;
  _konvoiMyStatus = { st: '', stTs: 0 };
  _saveKonvoiCfg();
  if(_konvoiState.pubTimer){ clearInterval(_konvoiState.pubTimer); _konvoiState.pubTimer = null; }
  if(_sharedMqtt && _konvoiState.subCode){
    _sharedMqtt.unsubscribe(`gesits/v1/konvoi/${_konvoiState.subCode}/m/+`);
    _sharedMqtt.unsubscribe(`gesits/v1/konvoi/${_konvoiState.subCode}/ctrl`);
  }
  _konvoiState.subCode = '';
  _konvoiState.members.clear();
  _clearKonvoiMarkers();
  _konvoiState.kumpul = null;
  updateKonvoiMapLayer(false);
  _syncKonvoiUi();
  showToast('Keluar dari Mode Konvoi');
}

function konvoiJoinOrLeave(){
  if(_konvoiCfg.active){ _konvoiLeaveRoom(); return; }
  const nameInp = document.getElementById('konvoiRiderName');
  if(nameInp && nameInp.value.trim()) _konvoiCfg.name = nameInp.value.trim();
  const codeInp = document.getElementById('konvoiCodeInput');
  let code = (codeInp ? codeInp.value : _konvoiCfg.code).trim().toUpperCase();
  if(!code){ konvoiGenerateCode(); code = _konvoiCfg.code; }
  _konvoiStartRoom(code);
}

function _extractKonvoiCode(raw){
  const s = String(raw || '').trim();
  if(!s) return '';
  const urlM = s.match(/[?&]konvoi=([A-Za-z0-9]{4,12})/i);
  if(urlM) return urlM[1].toUpperCase();
  const lblM = s.match(/kode(?:\s+grup)?\s*[:\-]\s*([A-Za-z0-9]{4,12})/i);
  if(lblM) return lblM[1].toUpperCase();
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}
function onKonvoiCodeInput(el){
  if(!el) return;
  const cleaned = _extractKonvoiCode(el.value);
  if(el.value !== cleaned) el.value = cleaned;
}
function _getKonvoiPublicUrl(code){
  const fallbackBase = (typeof PWA_WEB_URL === 'string' && PWA_WEB_URL) ? PWA_WEB_URL.replace(/\/+$/, '') : 'https://gesits.pages.dev';
  try{
    const u = new URL(location.href);
    const h = (u.hostname || '').toLowerCase();
    const isVirtualOrLocal =
      u.protocol !== 'https:' ||
      !h ||
      h === 'appassets.androidplatform.net' ||
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h === '::1' ||
      h.endsWith('.local') ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h);
    if(!isVirtualOrLocal){
      const cleanPath = (u.pathname || '/').replace(/\/index\.html$/i, '/');
      return `${u.origin}${cleanPath}?konvoi=${encodeURIComponent(code)}`;
    }
  }catch(e){}
  return `${fallbackBase}/?konvoi=${encodeURIComponent(code)}`;
}

function konvoiShareInvite(){
  const raw = document.getElementById('konvoiCodeInput')?.value || _konvoiCfg.code || '';
  const code = _extractKonvoiCode(raw);
  if(code.length < 4){ showToast('Buat atau isi kode konvoi terlebih dahulu'); return; }
  const link = _getKonvoiPublicUrl(code);
  const text = `Ayo gabung Konvoi Gesits!\nKode Grup: ${code}\nLink PWA: ${link}\n(Buka link di browser, atau masukkan kode ${code} di Mode Konvoi aplikasi)`;
  try{
    if(window.Android && typeof Android.shareText === 'function'){
      Android.shareText(text, 'Konvoi Gesits ' + code);
      return;
    }
  }catch(e){}
  if(navigator.share){
    navigator.share({ title: 'Konvoi Gesits ' + code, text }).catch(()=>{});
  } else if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(text).then(()=>showToast('📋 Undangan konvoi disalin!'));
  } else {
    showToast(`Kode Konvoi: ${code}`);
  }
}

function konvoiSetKumpulHere(){
  if(!_konvoiCfg.active || userLat == null || userLng == null){
    showToast('Pastikan GPS & Konvoi sudah aktif');
    return;
  }
  const myId = _getGesitsClientId();
  const kumpul = { type: 'kumpul', id: myId, by: _konvoiCfg.name, lat: userLat, lng: userLng, label: 'Titik Kumpul (' + _konvoiCfg.name + ')', ts: Date.now() };
  _ensureSharedMqtt().publish(`gesits/v1/konvoi/${_konvoiState.subCode}/ctrl`, JSON.stringify(kumpul), false);
  _konvoiState.kumpul = kumpul;
  updateKonvoiMapLayer(false);
  _syncKonvoiUi();
  showToast('📍 Titik kumpul dibagikan ke seluruh anggota');
}

// ── Konvoi: status cepat, peran, rute leader, SPKLU bersama, batas jarak, data MID ──
const KONVOI_STATUS = { cas:'mau ngecas', stop:'berhenti dulu', ban:'ban bocor', aman:'aman, lanjut', lewat:'sweeper: semua sudah lewat' };
let _konvoiLeaderRoute = null;
function konvoiPref(k, def){ return localStorage.getItem('konvoi_'+k) || def; }
function konvoiLimitM(){ return Number(konvoiPref('limit','1000')) || 1000; }
function _konvoiFresh(){ return [..._konvoiState.members.values()].filter(m=>Date.now()-m.rxTs <= 90000); }
function _konvoiCtrl(o){
  if(!_konvoiCfg.active){ showToast('Aktifkan konvoi dulu'); return false; }
  const mqtt = _ensureSharedMqtt();
  if(!mqtt.connected){ showToast('Konvoi belum tersambung ke internet'); return false; }
  mqtt.publish(`gesits/v1/konvoi/${_konvoiState.subCode}/ctrl`, JSON.stringify({ ...o, id:_getGesitsClientId(), by:_konvoiCfg.name, ts:Date.now() }), false);
  return true;
}
function konvoiSendStatus(code){
  if(_konvoiCtrl({ type:'status', code })){
    _konvoiMyStatus = { st: code, stTs: Date.now() };
    _konvoiPublishSelf(false);
    _syncKonvoiUi();
    showToast('📣 Terkirim: ' + KONVOI_STATUS[code]);
  }
}
function konvoiShareRoute(){
  if(konvoiPref('role','anggota')!=='leader'){ showToast('Hanya leader yang membagikan tujuan'); return; }
  if(typeof destLat==='undefined' || destLat==null){ showToast('Pilih tujuan di peta dulu'); return; }
  if(_konvoiCtrl({ type:'route', lat:destLat, lng:destLng, label:destLabel||'Tujuan leader' })) showToast('🧭 Tujuan dibagikan');
}
function konvoiFollowRoute(){
  const r = _konvoiLeaderRoute;
  if(!r){ showToast('Belum ada tujuan dari leader'); return; }
  konvoiNavigateTo(r.lat, r.lng, r.label);
}
function _konvoiOnCtrlExtra(d){
  if(!d || d.id === _getGesitsClientId()) return;
  const by = String(d.by || 'Anggota').replace(/[<>&"']/g,'').slice(0,24);
  let msg = null;
  let alertCol = '#0288d1';
  if(d.type==='status' && KONVOI_STATUS[d.code]){
    msg = `${by}: ${KONVOI_STATUS[d.code]}`;
    if(d.code === 'ban') alertCol = '#ef4444';
    else if(d.code === 'stop' || d.code === 'cas') alertCol = '#f59e0b';
    const mem = _konvoiState.members.get(d.id);
    if(mem){
      mem.st = d.code;
      mem.stTs = Date.now();
      updateKonvoiMapLayer(false);
      _syncKonvoiUi();
    }
  }
  if(d.type==='route' && Number.isFinite(d.lat) && Number.isFinite(d.lng)){
    _konvoiLeaderRoute = { lat:d.lat, lng:d.lng, label:String(d.label||'Tujuan leader').replace(/[<>&"']/g,'').slice(0,80) };
    msg = `${by} membagikan tujuan. Buka Konvoi lalu tekan Ikuti.`;
  }
  if(!msg) return;
  showToast('📣 ' + msg); speakText(msg);
  if(typeof setMapAlert==='function') setMapAlert('📣 ' + msg, alertCol, 12000);
}
async function _konvoiPickLowestSpklu(){
  if(!_konvoiCfg.active || userLat==null){ showToast('Pastikan GPS & Konvoi aktif'); return null; }
  const me = { name:'kamu', lat:userLat, lng:userLng, soc:(typeof getEffSoc==='function') ? getEffSoc() : null };
  const known = [me, ..._konvoiFresh()].filter(m=>m.soc!=null && m.soc>0);
  const low = known.sort((a,b)=>a.soc-b.soc)[0] || me;
  const pool = (await _getAvailableSpkluPoolAsync()).filter(c=>c && c.available!==false && c.lat!=null && c.lon!=null);
  let best = null, bd = Infinity;
  for(const c of pool){ const d = haversine(low.lat, low.lng, c.lat, c.lon); if(d < bd){ bd = d; best = c; } }
  return { best, bd, low };
}
async function konvoiFindSpklu(){
  const res = await _konvoiPickLowestSpklu();
  if(!res) return;
  if(!res.best){ showToast('Data SPKLU belum tersedia'); return; }
  const label = res.best.name || 'SPKLU';
  if(confirm(`SPKLU terdekat dari ${res.low.name} (${res.low.soc!=null?Math.round(res.low.soc)+'%':'SOC ?'}): ${label}, ±${(res.bd/1000).toFixed(1)} km garis lurus. Arahkan ke sana?`))
    konvoiNavigateTo(res.best.lat, res.best.lon, label);
}
async function konvoiFindSpkluDirect(){
  showToast('🔍 Mencari SPKLU terdekat rombongan…');
  const res = await _konvoiPickLowestSpklu();
  if(!res) return;
  if(!res.best){ showToast('Data SPKLU belum tersedia'); return; }
  const label = res.best.name || 'SPKLU';
  showToast(`⚡ Arahkan ke ${label} (±${(res.bd/1000).toFixed(1)} km dari ${res.low.name})`);
  konvoiNavigateTo(res.best.lat, res.best.lon, label);
}
function konvoiNativeData(){
  if(!_konvoiCfg.active) return { konvoi:[], konvoiInfo:'', konvoiAlert:'', konvoiCrit:false };
  const list = _konvoiFresh();
  const now = Date.now();
  let far = 0, konvoiAlert = '', konvoiCrit = false;
  const badges = (window.TouringSuite && TouringSuite.KONVOI_STATUS_BADGES) || KONVOI_STATUS;
  for(const m of list){
    const d = (userLat != null) ? haversine(userLat, userLng, m.lat, m.lng) : 0;
    far = Math.max(far, d);
    if(m.soc != null && m.soc > 0 && m.soc <= 20){
      konvoiCrit = true;
      konvoiAlert = `${m.name} baterai ${m.soc}%!`;
    } else if(m.st && (m.st === 'ban' || m.st === 'stop' || m.st === 'cas') && (now - (m.stTs || m.rxTs) <= 300000)){
      if(m.st === 'ban') konvoiCrit = true;
      if(!konvoiAlert) konvoiAlert = `${m.name}: ${badges[m.st] || m.st}`;
    } else if(!konvoiAlert && d > konvoiLimitM()){
      konvoiAlert = `${m.name} jarak ${(d/1000).toFixed(1)} km`;
    }
  }
  return {
    konvoi: list.map(m=>({ la:m.lat, lo:m.lng, n:String(m.name||'?').slice(0,1).toUpperCase() })),
    konvoiInfo: list.length ? `Konvoi ${list.length+1} · terjauh ${far<1000 ? Math.round(far)+' m' : (far/1000).toFixed(1)+' km'}` : '',
    konvoiAlert,
    konvoiCrit
  };
}
window.getArKonvoiTargets = function(){
  if(!_konvoiCfg.active) return { active:false, members:[], kumpul:null };
  const members = _konvoiFresh().map(m=>({
    id: m.id,
    name: String(m.name || 'Rider').slice(0, 14),
    lat: Number(m.lat),
    lng: Number(m.lng),
    spd: m.spd != null ? Math.round(Number(m.spd)) : null,
    soc: m.soc != null ? Math.round(Number(m.soc)) : null,
    hdg: m.hdg != null ? Number(m.hdg) : null
  })).filter(m => Number.isFinite(m.lat) && Number.isFinite(m.lng));
  const k = _konvoiState.kumpul;
  const kumpul = (k && Number.isFinite(Number(k.lat)) && Number.isFinite(Number(k.lng)))
    ? { lat: Number(k.lat), lng: Number(k.lng), label: String(k.label || 'Titik Kumpul').slice(0, 22), by: String(k.by || '').slice(0, 14) }
    : null;
  return { active:true, members, kumpul };
};
setTimeout(()=>{ for(const [id,k,d] of [['konvoiRole','role','anggota'],['konvoiLimit','limit','1000']]){ const e=document.getElementById(id); if(e) e.value=konvoiPref(k,d); } }, 1000);

// ── INTERKOM push-to-talk: ketuk untuk bicara, ketuk lagi untuk kirim (maks 8 detik) ──
let _pttRec = null, _pttBusy = false;
const _pttQueue = [];
let _pttPlaying = false;
let _intercomCode = '';
function _intercomSync(){
  if(!window.Android || typeof Android.startIntercom !== 'function') return;
  const code = _konvoiCfg.active ? (_konvoiState.subCode || '') : '';
  if(code === _intercomCode || (code && document.hidden)) return;
  if(code) Android.startIntercom(code, _konvoiCfg.name || 'Anggota', _getGesitsClientId()); else Android.stopIntercom();
  _intercomCode = code;
}
function _pttPaint(){
  _intercomSync();
  const b = document.getElementById('pttFab');
  if(!b) return;
  const navSc = document.getElementById('screen-navigasi');
  const onNav = !!(navSc && navSc.classList.contains('active'));
  const placeOpen = !!(typeof _placePopup !== 'undefined' && _placePopup);
  const destPanel = document.getElementById('destPanel');
  const destOpen = !!(destPanel && destPanel.style.display !== 'none');
  const modalOpen = !!document.querySelector('.modal-overlay.show, .np-sheet-bg.show, #rideLockOverlay.show');
  const show = !!(_konvoiCfg.active && (_pttRec || (onNav && !placeOpen && !destOpen && !modalOpen)));
  b.style.display = show ? 'inline-flex' : 'none';
  if(!show) return;
  const navClean = !!(navSc && navSc.classList.contains('nav-clean'));
  b.style.bottom = navClean ? 'calc(88px + env(safe-area-inset-bottom,0px))' : '70px';
  b.textContent = _pttRec ? '⏹ Kirim' : '🎙 Bicara';
  b.style.background = _pttRec ? '#e53935' : 'rgba(2,136,209,0.94)';
}
async function pttToggle(){
  if(_pttRec){ try{ if(_pttRec.state !== 'inactive') _pttRec.stop(); }catch(e){} return; }
  if(_pttBusy || !_konvoiCfg.active) return;
  if(!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function'){
    showToast('Browser ini belum mendukung rekaman suara interkom');
    return;
  }
  _pttBusy = true;
  try{
    const stream = await navigator.mediaDevices.getUserMedia({ audio:{ echoCancellation:true, noiseSuppression:true, autoGainControl:true } });
    const candTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/aac'];
    const pickedMime = (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function')
      ? (candTypes.find(t => { try{ return MediaRecorder.isTypeSupported(t); }catch(_){ return false; } }) || '')
      : '';
    let rec;
    try{
      const opts = { audioBitsPerSecond: 16000 };
      if(pickedMime) opts.mimeType = pickedMime;
      rec = new MediaRecorder(stream, opts);
    }catch(_){
      rec = pickedMime ? new MediaRecorder(stream, { mimeType: pickedMime }) : new MediaRecorder(stream);
    }
    const parts = [];
    let approxBytes = 0;
    let autoStopping = false;
    const timer = setTimeout(()=>{ if(rec.state==='recording'){ autoStopping = true; rec.stop(); } }, 7000);
    rec.ondataavailable = e=>{
      if(e.data && e.data.size){
        parts.push(e.data);
        approxBytes += e.data.size;
        if(!autoStopping && approxBytes >= 95000 && rec.state === 'recording'){
          autoStopping = true;
          try{ rec.stop(); }catch(_){}
        }
      }
    };
    rec.onstop = async()=>{
      clearTimeout(timer);
      stream.getTracks().forEach(t=>t.stop());
      _pttRec = null; _pttPaint();
      const outMime = rec.mimeType || pickedMime || (parts[0] && parts[0].type) || 'audio/webm';
      const blob = new Blob(parts, { type: outMime });
      if(!blob.size || blob.size < 250){
        showToast('Rekaman kosong — ketuk Bicara lalu tahan minimal 1 detik');
        return;
      }
      if(blob.size > 120000){
        showToast('Rekaman terlalu panjang untuk interkom — coba lebih singkat');
        return;
      }
      if(_konvoiCtrl({ type:'voice', mime:blob.type || outMime, data:await _blobToBase64(blob) })) showToast('🎙 Suara terkirim');
    };
    try{ rec.start(250); }catch(_){ rec.start(); }
    _pttRec = rec; _pttPaint();
  }catch(e){
    console.error('[INTERKOM]', (e && e.message) || String(e));
    showToast('Mikrofon tidak bisa dipakai. Cek izin mikrofon');
  }finally{ _pttBusy = false; }
}
function _pttPlayNext(){
  if(_pttPlaying || !_pttQueue.length) return;
  const m = _pttQueue.shift();
  _pttPlaying = true;
  showToast('🔊 ' + m.by);
  const a = new Audio(m.url);
  const guard = setTimeout(()=>done(), 12000);
  let finished = false;
  function done(){ if(finished) return; finished = true; clearTimeout(guard); a.pause(); _pttPlaying = false; _pttPlayNext(); }
  a.onended = done; a.onerror = done;
  a.play().catch(e=>{ console.error('[INTERKOM putar]', e.message); done(); });
}
function _pttReceive(d){
  if(_intercomCode) return;   // diputar oleh layanan native
  const mime = String(d.mime || '').trim();
  if(!/^audio\/[\w.+-]+(?:\s*;\s*codecs=["']?[\w.,-]+["']?)?$/i.test(mime) || typeof d.data !== 'string' || d.data.length > 170000) return;
  if(_pttQueue.length >= 5) _pttQueue.shift();
  _pttQueue.push({ by:String(d.by || 'Anggota').replace(/[<>&"']/g,'').slice(0,24), url:`data:${mime};base64,${d.data}` });
  _pttPlayNext();
}
setTimeout(()=>{
  const b = document.createElement('button');
  b.id = 'pttFab'; b.type = 'button'; b.onclick = pttToggle;
  b.style.cssText = 'display:none;position:absolute;left:10px;bottom:70px;z-index:16;align-items:center;justify-content:center;gap:6px;min-width:94px;min-height:44px;padding:0 14px;border:1px solid rgba(255,255,255,0.22);border-radius:999px;color:#fff;font-weight:700;font-size:13px;box-shadow:0 6px 18px rgba(0,0,0,0.35);backdrop-filter:blur(8px)';
  const host = document.getElementById('screen-navigasi') || document.body;
  if(host === document.body) b.style.position = 'fixed';
  host.appendChild(b);
  setInterval(_pttPaint, 500);
}, 1500);

function konvoiSendPing(){
  if(!_konvoiCfg.active) return;
  const ping = { type: 'ping', id: _getGesitsClientId(), by: _konvoiCfg.name, ts: Date.now() };
  _ensureSharedMqtt().publish(`gesits/v1/konvoi/${_konvoiState.subCode}/ctrl`, JSON.stringify(ping), false);
  showToast('📣 Ping kumpul dikirim ke anggota konvoi');
}

function konvoiNavigateTo(lat, lng, label){
  const nLat = Number(lat), nLng = Number(lng);
  if(!Number.isFinite(nLat) || !Number.isFinite(nLng)){
    showToast('Koordinat tujuan belum tersedia');
    return;
  }
  closeNpSheet('konvoiSheet');
  const navTab = document.querySelectorAll('#bottomTabs .tab')[2] || document.querySelectorAll('.tab')[2];
  if(typeof switchTab === 'function') switchTab('navigasi', navTab || null);
  let tries = 0;
  const applyDest = ()=>{
    if(typeof mapInstance !== 'undefined' && mapInstance && typeof setDestination === 'function'){
      setDestination(nLng, nLat, label || 'Tujuan Konvoi');
      if(typeof userLat === 'undefined' || userLat == null){
        const metaEl = document.getElementById('destMeta');
        if(metaEl) metaEl.textContent = 'Titik ditandai · menunggu GPS untuk rute';
      }
      return;
    }
    if(++tries < 20) setTimeout(applyDest, 180);
  };
  setTimeout(applyDest, 220);
}
function konvoiNavigateMember(memberId){
  const m = _konvoiState && _konvoiState.members ? _konvoiState.members.get(memberId) : null;
  if(!m || !Number.isFinite(Number(m.lat)) || !Number.isFinite(Number(m.lng))){
    showToast('Lokasi anggota belum tersedia');
    return;
  }
  konvoiNavigateTo(Number(m.lat), Number(m.lng), 'Konvoi: ' + (m.name || 'Anggota'));
}

function _compassLabelID(deg){
  const dirs = ['U', 'TL', 'T', 'TG', 'S', 'BD', 'B', 'BL'];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}
function _bearingBetween(lat1, lng1, lat2, lng2){
  const r = Math.PI / 180;
  const dL = (lng2 - lng1) * r;
  const y = Math.sin(dL) * Math.cos(lat2 * r);
  const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos(dL);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function _syncKonvoiUi(){
  const now = Date.now();
  for(const [k, m] of _konvoiState.members.entries()){
    if(now - m.rxTs > 600000) _konvoiState.members.delete(k);
  }
  const activeCount = (_konvoiCfg.active ? 1 : 0) + _konvoiState.members.size;
  const pill = document.getElementById('konvoiHudPill');
  const pillTxt = document.getElementById('konvoiHudTxt');
  if(pill && pillTxt){
    if(_konvoiCfg.active){
      pill.style.display = 'inline-flex';
      pillTxt.textContent = `Konvoi ${_konvoiCfg.code} · ${activeCount} rider`;
    } else {
      pill.style.display = 'none';
    }
    _syncExtraHudDockPos();
  }
  const qaBtn = document.getElementById('navQaKonvoiBtn');
  if(qaBtn){
    qaBtn.innerHTML = uiSvg('users', 13) + '<span>' + (_konvoiCfg.active ? escapeHtml(_konvoiCfg.code) : 'Konvoi') + '</span>';
    qaBtn.classList.toggle('active', !!_konvoiCfg.active);
  }
  const pSub = document.getElementById('pintasanKonvoiSub');
  if(pSub){
    pSub.textContent = _konvoiCfg.active ? `Aktif · ${_konvoiCfg.code} (${activeCount} rider)` : 'Touring bareng live';
  }
  const statusEl = document.getElementById('konvoiConnStatus');
  if(statusEl){
    if(!_konvoiCfg.active){
      statusEl.textContent = 'Belum bergabung ke room konvoi';
      statusEl.classList.remove('ok');
    } else if(_konvoiState.connStatus === 'connected'){
      statusEl.textContent = `● Live Terhubung (${_konvoiState.brokerLabel || 'MQTT'}) · Room ${_konvoiState.subCode || _konvoiCfg.code}`;
      statusEl.classList.add('ok');
    } else {
      statusEl.textContent = `◌ Menghubungkan ke server konvoi…`;
      statusEl.classList.remove('ok');
    }
  }
  const joinBtn = document.getElementById('konvoiJoinBtn');
  if(joinBtn){
    joinBtn.textContent = _konvoiCfg.active ? 'Keluar Konvoi' : 'Gabung Konvoi';
    joinBtn.style.background = _konvoiCfg.active ? '#ef4444' : '';
    joinBtn.style.color = _konvoiCfg.active ? '#ffffff' : '';
  }
  const tools = document.getElementById('konvoiActiveTools');
  if(tools) tools.style.display = _konvoiCfg.active ? 'block' : 'none';
  const kumpulBox = document.getElementById('konvoiKumpulBox');
  if(kumpulBox){
    if(_konvoiCfg.active && _konvoiState.kumpul){
      const k = _konvoiState.kumpul;
      const dTxt = (userLat != null) ? (haversine(userLat, userLng, k.lat, k.lng) >= 1000 ? (haversine(userLat, userLng, k.lat, k.lng)/1000).toFixed(1)+' km' : Math.round(haversine(userLat, userLng, k.lat, k.lng))+' m') : '';
      kumpulBox.style.display = 'flex';
      kumpulBox.innerHTML = `<div><b>📍 ${escapeHtml(k.label)}</b><div style="font-size:10.5px;color:var(--muted)">${dTxt ? 'Jarak '+dTxt : ''}</div></div>
        <button type="button" class="konvoi-nav-btn" onclick="konvoiNavigateTo(${Number(k.lat)},${Number(k.lng)},'Titik Kumpul')">Arahkan</button>`;
    } else {
      kumpulBox.style.display = 'none';
    }
  }
  const cntEl = document.getElementById('konvoiMemberCount');
  if(cntEl) cntEl.textContent = String(_konvoiState.members.size);
  const qBtn = document.getElementById('konvoiQuickToggleBtn');
  if(qBtn) qBtn.style.display = _konvoiCfg.active ? 'inline-flex' : 'none';
  try{
    if(window.TouringSuite){
      if(typeof TouringSuite.syncKonvoiQuickBar==='function') TouringSuite.syncKonvoiQuickBar();
      const mySocRaw = (typeof getEffSoc==='function') ? getEffSoc() : null;
      const meObj = { name: _konvoiCfg.name || 'Kamu', lat: userLat, lng: userLng, soc: mySocRaw != null ? Math.round(Number(mySocRaw)) : null };
      if(typeof TouringSuite.konvoiRenderFleetSummary==='function') TouringSuite.konvoiRenderFleetSummary(meObj, _konvoiFresh());
    }
  }catch(e){}
  const listEl = document.getElementById('konvoiMemberList');
  if(listEl){
    if(!_konvoiCfg.active){
      listEl.innerHTML = '<div style="font-size:11.5px;color:var(--muted);padding:10px 0;text-align:center">Buat atau masukkan kode grup untuk melihat posisi &amp; baterai anggota konvoi secara real-time.</div>';
    } else if(!_konvoiState.members.size){
      listEl.innerHTML = `<div style="font-size:11.5px;color:var(--muted);padding:10px 0;text-align:center">Menunggu anggota lain bergabung ke kode <b>${escapeHtml(_konvoiCfg.code)}</b>…</div>`;
    } else {
      const arr = Array.from(_konvoiState.members.values());
      const badges = (window.TouringSuite && TouringSuite.KONVOI_STATUS_BADGES) || KONVOI_STATUS;
      listEl.innerHTML = arr.map(m => {
        const ageSec = Math.max(0, Math.round((now - m.rxTs) / 1000));
        const ageStr = ageSec < 10 ? 'Baru saja' : (ageSec < 60 ? ageSec + ' dtk lalu' : Math.round(ageSec / 60) + ' mnt lalu');
        const dist = (userLat != null) ? haversine(userLat, userLng, m.lat, m.lng) : null;
        const distStr = dist == null ? '—' : (dist >= 1000 ? (dist/1000).toFixed(1) + ' km' : Math.round(dist) + ' m');
        const dir = (userLat != null) ? _compassLabelID(_bearingBetween(userLat, userLng, m.lat, m.lng)) : '';
        const socStr = m.soc != null ? `${m.soc}%` : '—%';
        const isCrit = m.soc != null && m.soc <= 20;
        const isWarn = !isCrit && dist != null && dist > 1000;
        const stFresh = m.st && badges[m.st] && (now - (m.stTs || m.rxTs) <= 600000);
        const stHtml = stFresh ? `<span class="konvoi-st-badge">${escapeHtml(badges[m.st])}</span>` : '';
        return `<div class="konvoi-member-card ${isCrit ? 'crit' : (isWarn ? 'warn' : '')}">
          <div class="konvoi-member-main">
            <div class="konvoi-member-name">${escapeHtml(m.name)}${stHtml}</div>
            <div class="konvoi-member-sub">🔋 ${socStr} · ${m.spd || 0} km/j · ${distStr} ${dir} · ${ageStr}</div>
          </div>
          <button type="button" class="konvoi-nav-btn" data-member-id="${escapeHtml(String(m.id||''))}" onclick="konvoiNavigateMember(this.dataset.memberId)">🧭 Arahkan</button>
        </div>`;
      }).join('');
    }
  }
}

function openKonvoiSheet(){
  const nameInp = document.getElementById('konvoiRiderName');
  const codeInp = document.getElementById('konvoiCodeInput');
  if(nameInp && !nameInp.value) nameInp.value = _konvoiCfg.name || '';
  if(codeInp && !codeInp.value && _konvoiCfg.code) codeInp.value = _konvoiCfg.code;
  _syncKonvoiUi();
  openNpSheet('konvoiSheet');
}

function _clearKonvoiMarkers(){
  if(!_konvoiState.markers) return;
  for(const entry of _konvoiState.markers.values()){
    try{ if(entry && entry.marker) entry.marker.remove(); }catch(e){}
  }
  _konvoiState.markers.clear();
}

function _refreshKonvoi3dMarkersPose(){
  if(!mapInstance || !_konvoiState.markers || !_konvoiState.markers.size) return;
  const mapBr = (typeof mapInstance.getBearing === 'function') ? mapInstance.getBearing() : 0;
  const mapPitch = (typeof mapInstance.getPitch === 'function') ? mapInstance.getPitch() : 0;
  for(const entry of _konvoiState.markers.values()){
    if(!entry || !entry.box || !entry.m) continue;
    if(typeof _renderGesits3dInto === 'function'){
      _renderGesits3dInto(entry.box, false, 62, 62, (Number(entry.m.hdg) || 0) - mapBr, mapPitch);
    }
  }
}

function updateKonvoiMapLayer(recreate){
  if(!mapInstance) return;
  const show = _konvoiCfg.active && (!getNavLayers || getNavLayers().konvoi !== false);
  const now = Date.now();
  const mapBr = (typeof mapInstance.getBearing === 'function') ? mapInstance.getBearing() : 0;
  const mapPitch = (typeof mapInstance.getPitch === 'function') ? mapInstance.getPitch() : 0;

  if(recreate || !show){
    _clearKonvoiMarkers();
  }

  if(show){
    const activeIds = new Set();
    for(const m of _konvoiState.members.values()){
      if(now - m.rxTs > 300000 || m.lat == null || m.lng == null) continue;
      activeIds.add(m.id);
      let entry = _konvoiState.markers.get(m.id);
      if(!entry){
        const el = document.createElement('div');
        el.className = 'konvoi-map-marker';
        el.onclick = (ev)=>{ ev.stopPropagation(); if(typeof openKonvoiSheet === 'function') openKonvoiSheet(); };
        const box = document.createElement('div');
        box.className = 'konvoi-3d-box';
        if(typeof _renderGesits3dInto !== 'function'){
          box.innerHTML = `<svg width="36" height="36" viewBox="0 0 36 36" xmlns="http://www.w3.org/2000/svg"><circle cx="18" cy="18" r="16" fill="rgba(0,229,255,0.18)" stroke="#00e5ff" stroke-width="1.5"/><polygon points="18,6 25,27 18,22 11,27" fill="#00e5ff" stroke="#ffffff" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
        }
        const tag = document.createElement('div');
        tag.className = 'konvoi-map-tag';
        el.appendChild(box);
        el.appendChild(tag);
        const marker = new mapboxgl.Marker({
          element: el,
          anchor: 'center',
          rotationAlignment: 'viewport',
          pitchAlignment: 'viewport'
        }).setLngLat([m.lng, m.lat]).addTo(mapInstance);
        entry = { marker, el, box, tag, m };
        _konvoiState.markers.set(m.id, entry);
      } else {
        entry.m = m;
        entry.marker.setLngLat([m.lng, m.lat]);
      }

      const isCrit = m.soc != null && m.soc <= 20;
      const isWarn = !isCrit && userLat != null && haversine(userLat, userLng, m.lat, m.lng) > 1000;
      const badges = (window.TouringSuite && TouringSuite.KONVOI_STATUS_BADGES) || {};
      const stIcon = (m.st && badges[m.st] && (now - (m.stTs || m.rxTs) <= 600000)) ? (' ' + String(badges[m.st]).split(' ')[0]) : '';
      entry.tag.textContent = `${m.name}${m.soc != null ? ' · ' + m.soc + '%' : ''}${stIcon}`;
      entry.tag.classList.toggle('crit', isCrit);
      entry.tag.classList.toggle('warn', isWarn);

      if(typeof _renderGesits3dInto === 'function'){
        _renderGesits3dInto(entry.box, false, 62, 62, (Number(m.hdg) || 0) - mapBr, mapPitch);
      }
    }
    for(const [id, entry] of _konvoiState.markers.entries()){
      if(!activeIds.has(id)){
        try{ if(entry && entry.marker) entry.marker.remove(); }catch(e){}
        _konvoiState.markers.delete(id);
      }
    }
  }

  if(!mapInstance.isStyleLoaded()) return;
  const kumpulFeatures = (show && _konvoiState.kumpul) ? [{
    type: 'Feature',
    properties: { label: '📍 ' + (_konvoiState.kumpul.label || 'Titik Kumpul') },
    geometry: { type: 'Point', coordinates: [_konvoiState.kumpul.lng, _konvoiState.kumpul.lat] }
  }] : [];

  try{
    const kSrc = mapInstance.getSource('konvoi-kumpul-src');
    if(kSrc && !recreate){
      kSrc.setData({ type: 'FeatureCollection', features: kumpulFeatures });
      return;
    }
    ['konvoi-kumpul-label','konvoi-kumpul-circle','konvoi-members-label','konvoi-members-circle'].forEach(l => {
      if(mapInstance.getLayer(l)) mapInstance.removeLayer(l);
    });
    ['konvoi-kumpul-src','konvoi-members-src'].forEach(s => {
      if(mapInstance.getSource(s)) mapInstance.removeSource(s);
    });

    mapInstance.addSource('konvoi-kumpul-src', { type: 'geojson', data: { type: 'FeatureCollection', features: kumpulFeatures } });
    mapInstance.addLayer({
      id: 'konvoi-kumpul-circle', type: 'circle', source: 'konvoi-kumpul-src',
      paint: { 'circle-radius': 10, 'circle-color': '#ffa726', 'circle-stroke-width': 2.5, 'circle-stroke-color': '#111827' }
    });
    mapInstance.addLayer({
      id: 'konvoi-kumpul-label', type: 'symbol', source: 'konvoi-kumpul-src',
      layout: { 'text-field': ['get', 'label'], 'text-size': 11.5, 'text-offset': [0, -1.5], 'text-anchor': 'bottom' },
      paint: { 'text-color': '#ffe082', 'text-halo-color': '#0b1116', 'text-halo-width': 2 }
    });
  }catch(e){}
}

// ── Unified Geo Tick & Dashboard HUD Overlay Drawer ──
function _gesitsLiveFeaturesOnGeo(){
  if(userLat == null || userLng == null) return;
  _querySpeedLimitAt(userLat, userLng);
  _speedLimitEval();
  _hazardsScanTick(false);
  _hazardAlertTick();
  if(navActive) _rainRouteTick(false);
  if(_konvoiCfg.active) _syncKonvoiUi();
  _syncExtraHudDockPos();
}

function _dashDrawLiveBadges(ctx, variant, C, spd){
  const isHorizon = variant === 'horizon';
  const limit = _roadLimitState.limitKmh;
  if(limit){
    const bx = isHorizon ? 476 : 418;
    const by = isHorizon ? 196 : 42;
    const br = isHorizon ? 30 : 21;
    const over = _roadLimitState.overspeed;
    ctx.save();
    ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fillStyle = over ? '#fee2e2' : '#ffffff'; ctx.fill();
    ctx.lineWidth = isHorizon ? 5.5 : 4;
    ctx.strokeStyle = over ? '#dc2626' : '#e53935'; ctx.stroke();
    ctx.font = `900 ${isHorizon ? 26 : 18}px Rajdhani,Inter,sans-serif`;
    ctx.fillStyle = '#111827'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(limit), bx, by + 1);
    ctx.restore();
  }
  const pills = [];
  if(_avasCfg.enabled) pills.push({ txt: '🔊 AVAS', col: C.green });
  if(_rainRouteState.detected) pills.push({ txt: _rainRouteState.text, col: _rainRouteState.heavy ? C.red : C.cyan });
  if(_konvoiCfg.active){
    const cnt = 1 + _konvoiState.members.size;
    pills.push({ txt: `👥 ${_konvoiCfg.code} (${cnt})`, col: C.amber });
  }
  if(!pills.length) return;
  let px = isHorizon ? 1054 : 562;
  let py = isHorizon ? 190 : 88;
  pills.forEach(p => {
    ctx.save();
    ctx.font = '800 12px Inter,sans-serif';
    const tw = Math.min(230, ctx.measureText(p.txt).width + 22);
    const rx = isHorizon ? px - tw / 2 : px;
    dashRoundRect(ctx, rx, py - 14, tw, 28, 14);
    ctx.fillStyle = 'rgba(8,18,28,0.86)'; ctx.fill();
    ctx.strokeStyle = p.col; ctx.lineWidth = 1.4; ctx.stroke();
    ctx.fillStyle = p.col; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(p.txt, rx + tw / 2, py + 1);
    ctx.restore();
    if(isHorizon) py += 36; else px += tw + 8;
  });
}

(function _initLiveRidingExtras(){
  _syncAvasUi();
  _syncKonvoiUi();
  try{
    const qs = new URLSearchParams(location.search).get('konvoi');
    if(qs){
      const clean = qs.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      if(clean.length >= 4){
        _konvoiCfg.code = clean;
        _saveKonvoiCfg();
        setTimeout(()=>{ _konvoiStartRoom(clean); }, 900);
      }
    } else if(_konvoiCfg.active && _konvoiCfg.code){
      setTimeout(()=>{ _konvoiStartRoom(_konvoiCfg.code); }, 1000);
    }
  }catch(e){}
})();

