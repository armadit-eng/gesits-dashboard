// ═══════════════════════════════════════════════════════
// Filter Audio Mode Riding & Routing Chime ke Speaker Bluetooth
// Privasi: Untuk aplikasi perpesanan di whitelist, HANYA nada notif
// singkat yang diputar (nama pengirim & isi pesan tidak pernah dibaca).
// ═══════════════════════════════════════════════════════

(function(){
  let _raState = {
    enabled: false,
    autoOnConnect: true,
    muteOthersViaDnd: true,
    dndMode: 'alarms',
    chimeStyle: 'double',
    chimeVolumePct: 80,
    cooldownSec: 4,
    whitelist: [],
    dndGranted: false,
    dndActive: false,
    notifListenerGranted: false,
    btAudioConnected: false,
    btAudioName: '',
    motorConnected: false,
    effectiveActive: false,
  };
  let _raApps = [];
  let _raFilterTab = 'all'; // 'all' | 'selected'
  let _raSearch = '';
  let _raLoadedApps = false;
  let _raLastMotorSync = null;

  function _hasNative(){
    return !!(window.Android && typeof window.Android.getRidingAudioStatus === 'function');
  }

  function _esc(s){
    return String(s == null ? '' : s)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
      .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  }

  function _loadStatus(){
    if(!_hasNative()){
      _renderAll();
      return;
    }
    try{
      const raw = window.Android.getRidingAudioStatus();
      const obj = JSON.parse(raw || '{}');
      if(obj && typeof obj === 'object'){
        _raState = Object.assign({}, _raState, obj);
        if(!Array.isArray(_raState.whitelist)) _raState.whitelist = [];
      }
    }catch(_){}
    _renderAll();
  }

  function _loadApps(force){
    if(!_hasNative()) return;
    if(_raLoadedApps && !force) return;
    try{
      const raw = window.Android.getRidingAudioApps();
      const arr = JSON.parse(raw || '[]');
      _raApps = Array.isArray(arr) ? arr : [];
      _raLoadedApps = true;
    }catch(_){
      _raApps = [];
    }
    _renderAppList();
  }

  function _pushConfig(patch){
    Object.assign(_raState, patch || {});
    if(_hasNative()){
      try{
        window.Android.saveRidingAudioConfig(JSON.stringify({
          enabled: !!_raState.enabled,
          autoOnConnect: !!_raState.autoOnConnect,
          muteOthersViaDnd: !!_raState.muteOthersViaDnd,
          dndMode: _raState.dndMode === 'priority' ? 'priority' : 'alarms',
          chimeStyle: _raState.chimeStyle || 'double',
          chimeVolumePct: Math.max(20, Math.min(100, Math.round(Number(_raState.chimeVolumePct) || 80))),
          cooldownSec: Math.max(1, Math.min(60, Math.round(Number(_raState.cooldownSec) || 4))),
          whitelist: Array.isArray(_raState.whitelist) ? _raState.whitelist : [],
        }));
      }catch(_){}
      _loadStatus();
    } else {
      _renderAll();
    }
  }

  function _renderAll(){
    const nativeWrap = document.getElementById('raNativeOnly');
    const webHint = document.getElementById('raWebOnlyHint');
    const avail = _hasNative();
    if(nativeWrap) nativeWrap.style.display = avail ? '' : 'none';
    if(webHint) webHint.style.display = avail ? 'none' : '';
    if(!avail) return;

    // Status pill Bluetooth audio receiver
    const btPill = document.getElementById('raBtStatusPill');
    const btTxt = document.getElementById('raBtStatusText');
    if(btPill && btTxt){
      btPill.classList.toggle('ok', !!_raState.btAudioConnected);
      if(_raState.btAudioConnected){
        btTxt.textContent = 'Speaker BT: ' + (_raState.btAudioName || 'Terhubung');
      } else {
        btTxt.textContent = 'Speaker BT belum terhubung';
      }
    }

    // Status izin Akses Notifikasi & DND
    const notifRow = document.getElementById('raPermNotifRow');
    const notifBtn = document.getElementById('raPermNotifBtn');
    const notifSub = document.getElementById('raPermNotifSub');
    if(notifRow && notifBtn && notifSub){
      notifRow.classList.toggle('granted', !!_raState.notifListenerGranted);
      notifSub.textContent = _raState.notifListenerGranted
        ? 'Aktif · Siap menyaring aplikasi pilihan'
        : 'Diperlukan agar nada notif whitelist bisa berbunyi';
      notifBtn.textContent = _raState.notifListenerGranted ? 'Aktif' : 'Aktifkan';
      notifBtn.classList.toggle('ok', !!_raState.notifListenerGranted);
    }

    const dndRow = document.getElementById('raPermDndRow');
    const dndBtn = document.getElementById('raPermDndBtn');
    const dndSub = document.getElementById('raPermDndSub');
    if(dndRow && dndBtn && dndSub){
      dndRow.classList.toggle('granted', !!_raState.dndGranted);
      dndSub.textContent = _raState.dndGranted
        ? (_raState.dndActive ? 'Aktif · Notif acak sedang dibungkam' : 'Siap membungkam notif lain saat berkendara')
        : 'Diperlukan untuk membungkam notif acak di speaker';
      dndBtn.textContent = _raState.dndGranted ? 'Aktif' : 'Izinkan';
      dndBtn.classList.toggle('ok', !!_raState.dndGranted);
    }

    // Toggles
    const chkEn = document.getElementById('raEnabledChk');
    const chkAuto = document.getElementById('raAutoConnChk');
    const chkDnd = document.getElementById('raMuteDndChk');
    if(chkEn) chkEn.checked = !!_raState.enabled;
    if(chkAuto) chkAuto.checked = !!_raState.autoOnConnect;
    if(chkDnd) chkDnd.checked = !!_raState.muteOthersViaDnd;

    // Live badge status filter
    const effBadge = document.getElementById('raEffectiveBadge');
    if(effBadge){
      if(!_raState.enabled){
        effBadge.textContent = 'Nonaktif';
        effBadge.className = 'ra-badge';
      } else if(_raState.effectiveActive){
        effBadge.textContent = 'Aktif';
        effBadge.className = 'ra-badge ok';
      } else {
        effBadge.textContent = 'Menunggu motor konek';
        effBadge.className = 'ra-badge warn';
      }
    }

    // DND mode buttons
    document.querySelectorAll('[data-ra-dnd]').forEach(btn=>{
      btn.classList.toggle('active', btn.dataset.raDnd === _raState.dndMode);
    });

    // Chime style buttons
    document.querySelectorAll('[data-ra-chime]').forEach(btn=>{
      btn.classList.toggle('active', btn.dataset.raChime === _raState.chimeStyle);
    });

    // Cooldown buttons
    document.querySelectorAll('[data-ra-cd]').forEach(btn=>{
      btn.classList.toggle('active', Number(btn.dataset.raCd) === Number(_raState.cooldownSec));
    });

    // Chime volume
    const sl = document.getElementById('raChimeVolSlider');
    const vl = document.getElementById('raChimeVolLabel');
    if(sl) sl.value = String(_raState.chimeVolumePct || 80);
    if(vl) vl.textContent = (_raState.chimeVolumePct || 80) + '%';

    // Count whitelist
    const cnt = document.getElementById('raWhitelistCount');
    if(cnt) cnt.textContent = String((_raState.whitelist || []).length);

    _renderAppList();
  }

  function _renderAppList(){
    const box = document.getElementById('raAppList');
    if(!box) return;
    const wlSet = new Set(_raState.whitelist || []);
    const q = (_raSearch || '').trim().toLowerCase();

    const filtered = _raApps.filter(app=>{
      const sel = wlSet.has(app.pkg);
      if(_raFilterTab === 'selected' && !sel) return false;
      if(q && !String(app.label || '').toLowerCase().includes(q) && !String(app.pkg || '').toLowerCase().includes(q)){
        return false;
      }
      return true;
    }).sort((a, b)=>{
      const as = wlSet.has(a.pkg), bs = wlSet.has(b.pkg);
      if(as !== bs) return as ? -1 : 1;
      const ar = a.isMessaging ? 0 : (a.isNav ? 1 : 2);
      const br = b.isMessaging ? 0 : (b.isNav ? 1 : 2);
      if(ar !== br) return ar - br;
      return String(a.label || '').localeCompare(String(b.label || ''));
    });

    if(!filtered.length){
      box.innerHTML = `<div class="ra-app-empty">${
        _raFilterTab === 'selected'
          ? 'Belum ada aplikasi dipilih. Pilih dari tab Semua.'
          : 'Tidak ada aplikasi yang cocok.'
      }</div>`;
      return;
    }

    box.innerHTML = filtered.slice(0, 80).map(app=>{
      const sel = wlSet.has(app.pkg);
      const tag = app.isMessaging ? 'Pesan · Nada saja' : (app.isNav ? 'Navigasi' : '');
      return `<label class="ra-app-row${sel ? ' selected' : ''}">
        <div class="ra-app-meta">
          <b>${_esc(app.label)}</b>
          <span>${tag ? _esc(tag) + ' · ' : ''}${_esc(app.pkg)}</span>
        </div>
        <input type="checkbox" ${sel ? 'checked' : ''} onchange="raToggleApp('${_esc(app.pkg)}', this.checked)">
      </label>`;
    }).join('');
  }

  // Public API dipanggil dari HTML
  window.ridingAudioRefresh = function(forceApps){
    _loadStatus();
    _loadApps(!!forceApps);
  };
  window.raSetEnabled = function(val){
    _pushConfig({ enabled: !!val });
    if(val && _hasNative()){
      if(!_raState.notifListenerGranted){
        showToast('Aktifkan Akses Notifikasi agar nada whitelist bisa berbunyi');
      } else if(_raState.muteOthersViaDnd && !_raState.dndGranted){
        showToast('Izinkan Akses DND agar notif acak tidak bocor ke speaker');
      } else {
        showToast('Filter Audio Mode Riding aktif (hanya nada, tanpa baca pengirim)');
      }
    }
  };
  window.raSetAutoConnect = function(val){
    _pushConfig({ autoOnConnect: !!val });
  };
  window.raSetMuteDnd = function(val){
    _pushConfig({ muteOthersViaDnd: !!val });
  };
  window.raSetDndMode = function(mode){
    _pushConfig({ dndMode: mode === 'priority' ? 'priority' : 'alarms' });
  };
  window.raSetChimeStyle = function(style){
    _pushConfig({ chimeStyle: style });
    if(_hasNative()){
      try{ window.Android.testRidingAudioChime(style, Number(_raState.chimeVolumePct) || 80); }catch(_){}
    }
  };
  window.raSetChimeVol = function(val){
    const pct = Math.max(20, Math.min(100, Math.round(Number(val) || 80)));
    _raState.chimeVolumePct = pct;
    const vl = document.getElementById('raChimeVolLabel');
    if(vl) vl.textContent = pct + '%';
    _pushConfig({ chimeVolumePct: pct });
  };
  window.raSetCooldown = function(sec){
    _pushConfig({ cooldownSec: Number(sec) || 4 });
  };
  window.raTestChime = function(){
    if(_hasNative()){
      try{ window.Android.testRidingAudioChime(_raState.chimeStyle || 'double', Number(_raState.chimeVolumePct) || 80); }catch(_){}
      showToast(_raState.btAudioConnected ? 'Memutar nada tes ke speaker Bluetooth' : 'Memutar nada tes (speaker BT belum tersambung)');
    }
  };
  window.raOpenBtSettings = function(){
    if(_hasNative() && typeof window.Android.openBluetoothSettings === 'function'){
      window.Android.openBluetoothSettings();
    }
  };
  window.raOpenNotifPerm = function(){
    if(_hasNative() && typeof window.Android.openNotifListenerSettings === 'function'){
      window.Android.openNotifListenerSettings();
    }
  };
  window.raOpenDndPerm = function(){
    if(_hasNative() && typeof window.Android.requestDndAccess === 'function'){
      window.Android.requestDndAccess();
    }
  };
  window.raSetFilterTab = function(tab){
    _raFilterTab = tab === 'selected' ? 'selected' : 'all';
    document.querySelectorAll('[data-ra-tab]').forEach(b=>{
      b.classList.toggle('active', b.dataset.raTab === _raFilterTab);
    });
    _renderAppList();
  };
  window.raOnSearchInput = function(val){
    _raSearch = val || '';
    _renderAppList();
  };
  window.raToggleApp = function(pkg, checked){
    if(!pkg) return;
    const next = new Set(_raState.whitelist || []);
    if(checked) next.add(pkg); else next.delete(pkg);
    _pushConfig({ whitelist: Array.from(next) });
  };

  // Saat kembali dari Pengaturan Android (DND / Akses Notif / Bluetooth), otomatis segarkan status
  document.addEventListener('visibilitychange', function(){
    if(document.hidden) return;
    const sheet = document.getElementById('avasSheet');
    if(sheet && sheet.classList.contains('show')){
      _loadStatus();
    }
  });

  // Sinkronisasi ringan status koneksi motor (jaga-jaga jika koneksi lewat jalur lain)
  setInterval(function(){
    if(!_hasNative() || typeof window.Android.setRidingAudioMotorConnected !== 'function') return;
    const conn = (typeof isConnected !== 'undefined') ? !!isConnected : false;
    if(_raLastMotorSync !== conn){
      _raLastMotorSync = conn;
      try{ window.Android.setRidingAudioMotorConnected(conn); }catch(_){}
    }
  }, 3000);
})();
