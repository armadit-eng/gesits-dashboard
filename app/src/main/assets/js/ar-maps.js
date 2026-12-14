// ══════════════════════════════════════════════════════════════════════════
// MODE AR KAMERA + MAPS (AUGMENTED REALITY NAVIGATION)
// Menampilkan live feed kamera dengan proyeksi jalur AR 3D, beacon belokan,
// beacon SPKLU/bahaya, smart-glasses telemetry HUD, serta pilihan overlay
// peta live (Mini-Map / Peta Transparan di atas kamera / HUD Saja).
// ══════════════════════════════════════════════════════════════════════════

(function(){
  const AR_VIEW_KEY        = 'gesits_ar_view_mode';
  const AR_OPACITY_KEY     = 'gesits_ar_opacity';
  const AR_FACING_KEY      = 'gesits_ar_facing';
  const AR_CALIB_YAW_KEY   = 'gesits_ar_calib_yaw';
  const AR_CALIB_PITCH_KEY = 'gesits_ar_calib_pitch';

  const VIEW_MODES = ['minimap', 'blend', 'hud'];
  const OPACITY_STEPS = [0.35, 0.50, 0.65];

  function _readStr(k, def){ try{ const v = localStorage.getItem(k); return v || def; }catch(_){ return def; } }
  function _readNum(k, def){ try{ const n = Number(localStorage.getItem(k)); return Number.isFinite(n) ? n : def; }catch(_){ return def; } }
  function _save(k, v){ try{ localStorage.setItem(k, String(v)); }catch(_){} }

  window.arMapsActive = false;
  window.arMapViewMode = VIEW_MODES.includes(_readStr(AR_VIEW_KEY, 'minimap')) ? _readStr(AR_VIEW_KEY, 'minimap') : 'minimap';

  let _arOpacity = OPACITY_STEPS.includes(_readNum(AR_OPACITY_KEY, 0.50)) ? _readNum(AR_OPACITY_KEY, 0.50) : 0.50;
  let _arFacing = _readStr(AR_FACING_KEY, 'environment') === 'user' ? 'user' : 'environment';
  let _arCalibYawDeg = _readNum(AR_CALIB_YAW_KEY, 0);
  let _arCalibPitchDeg = _readNum(AR_CALIB_PITCH_KEY, 0);

  let _arStream = null;
  let _arStartSeq = 0;
  let _arRafId = null;
  let _arSensorsAttached = false;
  let _arLastDomSyncTs = 0;
  let _arLastMapSyncTs = 0;

  let _arRawCompassDeg = null;
  let _arRawPitchDeg = 8; // default sedikit menunduk ke permukaan jalan
  let _arCompassTs = 0;
  let _arSmoothHeadingDeg = 0;
  let _arSmoothPitchDeg = 8;
  let _arSearchOpen = false;

  function _normDeg(d){ return ((d % 360) + 360) % 360; }
  function _angDiff(target, cur){ return ((target - cur + 540) % 360) - 180; }
  function _lerpAngle(cur, target, alpha){ return _normDeg(cur + _angDiff(target, cur) * alpha); }
  function _compassLabel(deg){
    const dirs = ['U', 'TL', 'T', 'TG', 'S', 'BD', 'B', 'BL'];
    return dirs[Math.round(_normDeg(deg) / 45) % 8];
  }
  function _fmtDist(m){
    const v = Math.max(0, Number(m) || 0);
    if(v >= 1000) return (v / 1000).toFixed(1) + ' km';
    if(v >= 100) return Math.round(v / 10) * 10 + ' m';
    return Math.round(v) + ' m';
  }
  function _fmtEta(sec){
    const s = Number(sec);
    if(!Number.isFinite(s) || s <= 0) return '— mnt';
    const m = Math.max(1, Math.round(s / 60));
    if(m >= 60){
      const h = Math.floor(m / 60);
      const r = m % 60;
      return r ? `${h}j ${r}m` : `${h} jam`;
    }
    return `${m} mnt`;
  }

  function _getActiveRouteBearing(){
    try{
      if(typeof routeCoords !== 'undefined' && Array.isArray(routeCoords) && routeCoords.length >= 2){
        const idx = Math.max(0, Math.min(routeCoords.length - 2, Number(typeof nearestRouteIdx !== 'undefined' ? nearestRouteIdx : 0)));
        const p0 = routeCoords[idx];
        const p1 = routeCoords[Math.min(routeCoords.length - 1, idx + 3)];
        if(p0 && p1 && typeof mvBearingDeg === 'function'){
          return mvBearingDeg(p0[1], p0[0], p1[1], p1[0]);
        }
      }
    }catch(_){}
    return null;
  }

  function _resolveHeadingTarget(){
    const now = Date.now();
    const gpsSpd = (typeof userSpeedKmh !== 'undefined' && Number.isFinite(Number(userSpeedKmh))) ? Number(userSpeedKmh) : 0;
    const gpsHdg = (typeof userHeading !== 'undefined' && Number.isFinite(Number(userHeading))) ? Number(userHeading) : null;
    const hasFreshCompass = _arRawCompassDeg != null && (now - _arCompassTs) < 4000;

    if(hasFreshCompass){
      let base = _arRawCompassDeg;
      // Saat melaju (> 8 km/j) padukan ringan dengan course GPS agar stabil terhadap getaran/magnet motor
      if(gpsHdg != null && gpsSpd > 8){
        base = _lerpAngle(base, gpsHdg, 0.28);
      }
      return _normDeg(base + _arCalibYawDeg);
    }
    if(gpsHdg != null) return _normDeg(gpsHdg + _arCalibYawDeg);
    const routeBrg = _getActiveRouteBearing();
    if(routeBrg != null) return _normDeg(routeBrg + _arCalibYawDeg);
    try{
      if(typeof mapInstance !== 'undefined' && mapInstance && typeof mapInstance.getBearing === 'function'){
        return _normDeg(mapInstance.getBearing() + _arCalibYawDeg);
      }
    }catch(_){}
    return _normDeg(_arCalibYawDeg);
  }

  function _getScreenAngle(){
    try{
      if(screen.orientation && Number.isFinite(screen.orientation.angle)) return screen.orientation.angle;
      if(typeof window.orientation === 'number') return window.orientation;
    }catch(_){}
    return 0;
  }

  function _onDeviceOrientation(e){
    if(!window.arMapsActive) return;
    let heading = null;
    if(typeof e.webkitCompassHeading === 'number' && Number.isFinite(e.webkitCompassHeading)){
      heading = e.webkitCompassHeading;
    } else if(e.alpha != null && Number.isFinite(e.alpha)){
      // Di Android Chrome/WebView: deviceorientationabsolute atau absolute=true memberi north sejati
      heading = 360 - e.alpha;
    }
    const screenAng = _getScreenAngle();
    if(heading != null){
      heading = _normDeg(heading + screenAng);
      // Jika sudah ada absolute, jangan ditimpa oleh event non-absolute yang tidak akurat
      if(e.type === 'deviceorientationabsolute' || e.absolute === true || typeof e.webkitCompassHeading === 'number' || (Date.now() - _arCompassTs) > 1500){
        _arRawCompassDeg = heading;
        _arCompassTs = Date.now();
      }
    }

    // Estimasi pitch kamera terhadap horizon (positif = kamera menunduk ke aspal jalan)
    if(typeof e.beta === 'number' && typeof e.gamma === 'number'){
      let tiltDeg = 8;
      if(Math.abs(screenAng) === 90 || Math.abs(screenAng) === 270){
        const sign = screenAng === 90 ? 1 : -1;
        tiltDeg = 90 - Math.abs(e.gamma * sign);
      } else {
        // Portrait tegak di holder stang: beta ~ 90 saat menghadap horizon, < 90 saat menunduk
        tiltDeg = 90 - e.beta;
      }
      _arRawPitchDeg = Math.max(-18, Math.min(42, tiltDeg));
    }
  }

  function _attachSensors(){
    if(_arSensorsAttached) return;
    _arSensorsAttached = true;
    try{ window.addEventListener('deviceorientationabsolute', _onDeviceOrientation, true); }catch(_){}
    try{ window.addEventListener('deviceorientation', _onDeviceOrientation, true); }catch(_){}
  }

  function _detachSensors(){
    if(!_arSensorsAttached) return;
    _arSensorsAttached = false;
    try{ window.removeEventListener('deviceorientationabsolute', _onDeviceOrientation, true); }catch(_){}
    try{ window.removeEventListener('deviceorientation', _onDeviceOrientation, true); }catch(_){}
  }

  function _showPermCard(show, title, sub){
    const card = document.getElementById('arCamPermCard');
    if(!card) return;
    card.style.display = show ? 'block' : 'none';
    if(title){
      const tEl = document.getElementById('arCamPermTitle');
      if(tEl) tEl.textContent = title;
    }
    if(sub){
      const sEl = document.getElementById('arCamPermSub');
      if(sEl) sEl.textContent = sub;
    }
  }

  function _stopCameraStream(){
    _arStartSeq++;
    const video = document.getElementById('arCamVideo');
    if(video){
      try{ video.pause(); }catch(_){}
      try{ video.srcObject = null; }catch(_){}
    }
    if(_arStream){
      try{ _arStream.getTracks().forEach(t => { try{ t.stop(); }catch(_){} }); }catch(_){}
      _arStream = null;
    }
  }

  async function _startCameraStream(){
    const seq = ++_arStartSeq;
    const video = document.getElementById('arCamVideo');
    if(!video) return;

    if(!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function'){
      _showPermCard(true, 'Kamera tidak tersedia di perangkat ini', 'Perangkat atau WebView tidak mendukung akses kamera live. Peta & HUD AR tetap dapat digunakan.');
      return;
    }

    // Pastikan Motovlog Cam tidak memegang lock kamera bersamaan
    try{
      const mvEl = document.getElementById('motovlogScreen');
      if(mvEl && mvEl.style.display !== 'none' && typeof closeMotovlogScreen === 'function'){
        closeMotovlogScreen();
      }
    }catch(_){}

    if(_arStream){
      try{ _arStream.getTracks().forEach(t => t.stop()); }catch(_){}
      _arStream = null;
    }

    _showPermCard(false);
    try{
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: _arFacing },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
        audio: false
      });

      if(seq !== _arStartSeq || !window.arMapsActive){
        try{ stream.getTracks().forEach(t => t.stop()); }catch(_){}
        return;
      }

      _arStream = stream;
      video.srcObject = stream;
      video.classList.toggle('is-mirrored', _arFacing === 'user');
      try{ await video.play(); }catch(_){}
      _showPermCard(false);
    }catch(err){
      if(seq !== _arStartSeq || !window.arMapsActive) return;
      const name = (err && err.name) ? err.name : '';
      if(name === 'NotAllowedError' || name === 'PermissionDeniedError'){
        _showPermCard(true, 'Izin kamera dibutuhkan untuk AR', 'Ketuk "Aktifkan Kamera" lalu pilih Izinkan agar tampilan jalan live muncul di balik peta & penunjuk AR.');
      } else if(name === 'NotFoundError' || name === 'DevicesNotFoundError'){
        _showPermCard(true, 'Kamera tidak ditemukan', 'Kamera belakang/depan tidak terdeteksi. Anda tetap dapat memakai HUD AR & overlay peta.');
      } else {
        _showPermCard(true, 'Kamera sedang digunakan aplikasi lain', 'Coba ketuk "Aktifkan Kamera" lagi atau ganti kamera depan/belakang.');
      }
    }
  }

  function _resizeMapSoon(){
    const doResize = () => {
      try{
        if(typeof mapInstance !== 'undefined' && mapInstance && typeof mapInstance.resize === 'function'){
          mapInstance.resize();
        }
      }catch(_){}
    };
    requestAnimationFrame(() => requestAnimationFrame(doResize));
    setTimeout(doResize, 160);
    setTimeout(doResize, 360);
  }

  function _syncArScreenClasses(){
    const scr = document.getElementById('screen-navigasi');
    if(!scr) return;
    scr.classList.toggle('ar-active', !!window.arMapsActive);
    scr.classList.toggle('ar-view-minimap', window.arMapsActive && window.arMapViewMode === 'minimap');
    scr.classList.toggle('ar-view-blend', window.arMapsActive && window.arMapViewMode === 'blend');
    scr.classList.toggle('ar-view-hud', window.arMapsActive && window.arMapViewMode === 'hud');
    scr.classList.toggle('ar-search-open', window.arMapsActive && _arSearchOpen);
    scr.style.setProperty('--ar-map-opacity', String(_arOpacity));

    const camStage = document.getElementById('arCamStage');
    const hudOverlay = document.getElementById('arHudOverlay');
    if(camStage) camStage.setAttribute('aria-hidden', window.arMapsActive ? 'false' : 'true');
    if(hudOverlay) hudOverlay.setAttribute('aria-hidden', window.arMapsActive ? 'false' : 'true');
  }

  window._syncArMapsUi = function(){
    _syncArScreenClasses();

    const modeLabels = {
      minimap: 'Mini-Map',
      blend: 'Transparan',
      hud: 'HUD Saja'
    };
    const modeLbl = document.getElementById('arViewModeLbl');
    if(modeLbl) modeLbl.textContent = modeLabels[window.arMapViewMode] || 'Mini-Map';

    const modeBtn = document.getElementById('arViewModeBtn');
    if(modeBtn) modeBtn.classList.toggle('active', window.arMapViewMode !== 'hud');

    const opBtn = document.getElementById('arOpacityBtn');
    const opLbl = document.getElementById('arOpacityLbl');
    if(opBtn) opBtn.style.display = (window.arMapsActive && window.arMapViewMode === 'blend') ? 'flex' : 'none';
    if(opLbl) opLbl.textContent = Math.round(_arOpacity * 100) + '%';

    const tog = document.getElementById('npTogArMaps');
    if(tog) tog.checked = !!window.arMapsActive;

    const nmRow = document.getElementById('nmArMapsRow');
    const nmSub = document.getElementById('nmArMapsSub');
    if(nmRow) nmRow.classList.toggle('active', !!window.arMapsActive);
    if(nmSub){
      nmSub.textContent = window.arMapsActive
        ? `Aktif · Tampilan ${modeLabels[window.arMapViewMode] || 'Mini-Map'} (ketuk untuk tutup)`
        : 'Kamera live dengan panah AR & peta transparan/mini-map';
    }

    const qaBtn = document.getElementById('navQaArBtn');
    if(qaBtn) qaBtn.classList.toggle('active', !!window.arMapsActive);
    const sideBtn = document.getElementById('sideArBtn');
    if(sideBtn) sideBtn.classList.toggle('active', !!window.arMapsActive);
  };

  function _syncArHudDom(now){
    if(now - _arLastDomSyncTs < 150) return;
    _arLastDomSyncTs = now;

    // 1. Telemetry Bar
    const conn = (typeof isConnected !== 'undefined' && !!isConnected);
    const dotEl = document.getElementById('arLiveDot');
    if(dotEl) dotEl.classList.toggle('live', conn || (typeof userLat !== 'undefined' && userLat != null));

    const motorSpd = (conn && typeof motoData !== 'undefined' && Number.isFinite(Number(motoData.spd))) ? Number(motoData.spd) : null;
    const gpsSpd = (typeof userSpeedKmh !== 'undefined' && userSpeedKmh != null && Number.isFinite(Number(userSpeedKmh))) ? Number(userSpeedKmh) : null;
    const spd = motorSpd != null ? Math.max(0, Math.round(motorSpd)) : (gpsSpd != null ? Math.max(0, Math.round(gpsSpd)) : 0);
    const spdEl = document.getElementById('arHudSpd');
    if(spdEl) spdEl.textContent = String(spd);

    const soc = (typeof getEffSoc === 'function') ? getEffSoc() : null;
    const socEl = document.getElementById('arHudSoc');
    if(socEl){
      if(soc != null && Number.isFinite(Number(soc))){
        const sVal = Math.round(Number(soc));
        socEl.textContent = sVal + '%';
        socEl.classList.toggle('crit', sVal <= 15);
        socEl.classList.toggle('warn', sVal > 15 && sVal <= 30);
      } else {
        socEl.textContent = '—%';
        socEl.classList.remove('crit', 'warn');
      }
    }

    const vbat = (typeof getEffVbat === 'function') ? Number(getEffVbat()) : NaN;
    const ibat = (typeof getEffIbat === 'function') ? Number(getEffIbat()) : NaN;
    const pwrEl = document.getElementById('arHudPwr');
    if(pwrEl){
      if(Number.isFinite(vbat) && vbat > 10 && Number.isFinite(ibat)){
        pwrEl.textContent = Math.round(Math.abs(vbat * ibat)) + ' W';
      } else {
        pwrEl.textContent = '— W';
      }
    }

    let ha = null;
    try{ if(typeof hillAheadInfo === 'function') ha = hillAheadInfo(); }catch(_){}
    const gradeEl = document.getElementById('arHudGrade');
    if(gradeEl){
      if(ha && ha.h){
        const sign = ha.h.type === 'UP' ? '+' : '−';
        gradeEl.textContent = sign + Math.round(Math.abs(ha.h.avg)) + '%';
      } else {
        gradeEl.textContent = '0%';
      }
    }

    const hdgEl = document.getElementById('arHudHdg');
    if(hdgEl){
      const deg = Math.round(_normDeg(_arSmoothHeadingDeg));
      hdgEl.textContent = `${_compassLabel(deg)} ${deg}°`;
    }

    // 2. Kondisi Jalan / Tanjakan / Cuaca / Bahaya
    const condDot = document.getElementById('arCondDot');
    const condTxt = document.getElementById('arCondTxt');
    const condBadge = document.getElementById('arCondBadge');
    let nearestHaz = null;
    try{
      if(typeof _allMergedHazards === 'function' && typeof userLat === 'number' && typeof userLng === 'number' && typeof haversine === 'function'){
        const list = _allMergedHazards() || [];
        let minD = 380;
        for(let i = 0; i < list.length; i++){
          const hz = list[i];
          if(!hz || hz.lat == null || hz.lng == null) continue;
          const d = haversine(userLat, userLng, hz.lat, hz.lng);
          if(d < minD){
            minD = d;
            nearestHaz = { hz, distM: d };
          }
        }
      }
    }catch(_){}

    if(condTxt && condDot && condBadge){
      condDot.className = 'ar-cond-dot';
      if(nearestHaz){
        const meta = (typeof HAZARD_META !== 'undefined' && HAZARD_META[nearestHaz.hz.type])
          ? HAZARD_META[nearestHaz.hz.type]
          : { icon: '⚠️', label: 'Hati-hati di depan' };
        condDot.classList.add(nearestHaz.distM <= 140 ? 'crit' : 'warn');
        condTxt.textContent = `${meta.icon} ${meta.label} di depan`;
        condBadge.textContent = _fmtDist(nearestHaz.distM);
        condBadge.style.display = 'inline-block';
      } else if(typeof _rainRouteState !== 'undefined' && _rainRouteState && _rainRouteState.detected){
        condDot.classList.add(_rainRouteState.heavy ? 'crit' : 'warn');
        condTxt.textContent = _rainRouteState.text || '🌧️ Hujan terdeteksi di jalur depan';
        condBadge.textContent = _rainRouteState.distKm > 0 ? (_rainRouteState.distKm < 1 ? Math.round(_rainRouteState.distKm * 1000) + ' m' : _rainRouteState.distKm.toFixed(1) + ' km') : 'HUJAN';
        condBadge.style.display = 'inline-block';
      } else if(ha && ha.h){
        const up = ha.h.type === 'UP';
        const g = Math.abs(ha.h.avg).toFixed(0);
        if(ha.h.steep) condDot.classList.add('warn');
        condTxt.textContent = `${up ? '▲ Tanjakan' : '▼ Turunan'} ${g}% ${ha.inside ? 'sedang dilalui' : 'di depan'}`;
        condBadge.textContent = ha.inside ? ('sisa ' + _fmtDist(ha.remM)) : _fmtDist(ha.distM);
        condBadge.style.display = 'inline-block';
      } else {
        const road = (typeof _currentRoadName === 'string' && _currentRoadName.trim()) ? _currentRoadName.trim() : '';
        const area = (typeof _currentAreaName === 'string' && _currentAreaName.trim()) ? _currentAreaName.trim() : '';
        if(road || area){
          condTxt.textContent = road && area ? `${road} · ${area}` : (road || area);
        } else {
          const acc = (typeof userAcc !== 'undefined' && Number.isFinite(Number(userAcc))) ? Math.round(Number(userAcc)) : null;
          condTxt.textContent = acc ? `GPS Aktif (±${acc}m) · Siap navigasi AR` : 'Menunggu sinyal GPS…';
        }
        condBadge.style.display = 'none';
      }
    }

    // 3. Panduan Navigasi Aktif
    const navIco = document.getElementById('arNavIco');
    const navMain = document.getElementById('arNavMain');
    const navSub = document.getElementById('arNavSub');
    const stopBtn = document.getElementById('arNavStopBtn');
    const isNavigating = (typeof navActive !== 'undefined' && !!navActive && typeof routeSteps !== 'undefined' && Array.isArray(routeSteps) && routeSteps.length > 0);
    if(isNavigating){
      const idx = Math.max(0, Math.min(routeSteps.length - 1, Number(typeof currentStepIdx !== 'undefined' ? currentStepIdx : 0)));
      const step = routeSteps[idx];
      const dTurn = (typeof navStepDist === 'function') ? navStepDist(idx) : (step?.distance || 0);
      const act = (typeof maneuverActionID === 'function') ? maneuverActionID(step) : 'Lurus terus';
      const capAct = act.charAt(0).toUpperCase() + act.slice(1);
      const stName = (step && step.name) ? ` ke ${step.name}` : '';
      if(navIco) navIco.textContent = (typeof navIcon === 'function') ? navIcon(step) : '↑';
      if(navMain) navMain.textContent = `${_fmtDist(dTurn)} · ${capAct}${stName}`;
      const remDist = (typeof calcRemainingDist === 'function') ? calcRemainingDist() : null;
      const etaTxt = (typeof lastEtaSec !== 'undefined') ? _fmtEta(lastEtaSec) : '— mnt';
      const destTxt = (typeof destLabel === 'string' && destLabel.trim()) ? destLabel.trim() : 'Tujuan';
      if(navSub) navSub.textContent = `${remDist != null ? _fmtDist(remDist) + ' tersisa' : 'Dalam perjalanan'} · ${etaTxt} · ${destTxt}`;
      if(stopBtn) stopBtn.style.display = 'inline-flex';
    } else if(typeof routeCoords !== 'undefined' && Array.isArray(routeCoords) && routeCoords.length >= 2){
      if(navIco) navIco.textContent = '▶';
      if(navMain) navMain.textContent = 'Rute siap · Tekuk atau ketuk Cari untuk mulai';
      if(navSub) navSub.textContent = (typeof destLabel === 'string' && destLabel.trim()) ? destLabel.trim() : 'Rute terpasang di peta';
      if(stopBtn) stopBtn.style.display = 'none';
    } else {
      if(navIco) navIco.textContent = '↑';
      if(navMain) navMain.textContent = 'Mode Jelajah AR · Ketuk Cari untuk rute';
      if(navSub) navSub.textContent = window.arMapViewMode === 'blend'
        ? 'Peta transparan menumpuk langsung di atas kamera live'
        : 'Arahkan kamera ke depan jalan';
      if(stopBtn) stopBtn.style.display = 'none';
    }
  }

  function _syncArMiniMapFollow(now){
    if(now - _arLastMapSyncTs < 240) return;
    _arLastMapSyncTs = now;
    if(window.arMapViewMode === 'hud') return;
    if(typeof mapInstance === 'undefined' || !mapInstance) return;
    if(typeof userLat !== 'number' || typeof userLng !== 'number') return;
    const isNavigating = (typeof navActive !== 'undefined' && !!navActive);
    const shouldFollow = isNavigating || (typeof userFollow !== 'undefined' && !!userFollow);
    if(!shouldFollow) return;
    try{
      const cam = {
        center: [userLng, userLat],
        bearing: _arSmoothHeadingDeg,
        pitch: window.arMapViewMode === 'minimap' ? 54 : 58,
        offset: (typeof getNavCamOffset === 'function') ? getNavCamOffset() : [0, 0],
        duration: 210
      };
      if(isNavigating && typeof mapInstance.getZoom === 'function' && mapInstance.getZoom() < 16){
        cam.zoom = 17.2;
      }
      mapInstance.easeTo(cam);
    }catch(_){}
  }

  // Proyeksi titik dunia (East, North, Up dalam meter) ke koordinat layar canvas
  function _projectWorld(eM, nM, uM, camHeadingDeg, camPitchDeg, w, h){
    const hr = camHeadingDeg * Math.PI / 180;
    const fwdH = nM * Math.cos(hr) + eM * Math.sin(hr);
    const right = eM * Math.cos(hr) - nM * Math.sin(hr);
    const relUp = uM - 1.38; // tinggi kamera di helm / stang ~1.38m

    // Putar sesuai kemiringan pitch kamera (positif = menunduk ke bawah)
    const pr = camPitchDeg * Math.PI / 180;
    const zCam = fwdH * Math.cos(pr) - relUp * Math.sin(pr);
    const yCam = relUp * Math.cos(pr) + fwdH * Math.sin(pr);

    if(zCam <= 1.2) return null;

    const hFov = 62 * Math.PI / 180;
    const focal = (w * 0.5) / Math.tan(hFov * 0.5);
    const sx = w * 0.5 + (right / zCam) * focal;
    const sy = h * 0.46 - (yCam / zCam) * focal;
    return { x: sx, y: sy, z: zCam, scale: Math.max(0.45, Math.min(1.6, 22 / zCam)) };
  }

  function _geoToLocalM(lat, lng){
    const lat0 = (typeof userLat === 'number') ? userLat : 0;
    const lng0 = (typeof userLng === 'number') ? userLng : 0;
    const cosL = Math.cos(lat0 * Math.PI / 180);
    return {
      n: (lat - lat0) * 111132,
      e: (lng - lng0) * 111320 * cosL
    };
  }

  function _drawRoundedPill(ctx, cx, cy, label, subLabel, accentCol, bgCol){
    ctx.save();
    ctx.font = '700 11.5px -apple-system,BlinkMacSystemFont,sans-serif';
    const w1 = ctx.measureText(label).width;
    ctx.font = '600 10px -apple-system,BlinkMacSystemFont,sans-serif';
    const w2 = subLabel ? ctx.measureText(subLabel).width : 0;
    const pw = Math.max(w1, w2) + 22;
    const ph = subLabel ? 36 : 24;
    const x = cx - pw * 0.5;
    const y = cy - ph * 0.5;
    const r = 10;

    ctx.beginPath();
    ctx.roundRect(x, y, pw, ph, r);
    ctx.fillStyle = bgCol || 'rgba(8, 16, 28, 0.78)';
    ctx.fill();
    ctx.lineWidth = 1.3;
    ctx.strokeStyle = accentCol || '#38bdf8';
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 11.5px -apple-system,BlinkMacSystemFont,sans-serif';
    ctx.fillText(label, cx, subLabel ? (y + 12) : (y + ph * 0.5));
    if(subLabel){
      ctx.fillStyle = accentCol || '#7dd3fc';
      ctx.font = '600 10px -apple-system,BlinkMacSystemFont,sans-serif';
      ctx.fillText(subLabel, cx, y + 25);
    }
    ctx.restore();
  }

  function _drawCompassRibbon(ctx, w, hdg){
    const cx = w * 0.5;
    const ribbonW = Math.min(260, w - 40);
    const left = cx - ribbonW * 0.5;
    const y = 8;
    const pxPerDeg = ribbonW / 90;

    ctx.save();
    // Garis horizon tipis
    ctx.fillStyle = 'rgba(8, 15, 26, 0.44)';
    ctx.beginPath();
    ctx.roundRect(left - 8, y, ribbonW + 16, 22, 11);
    ctx.fill();

    ctx.beginPath();
    ctx.rect(left, y, ribbonW, 22);
    ctx.clip();

    const startDeg = Math.floor((hdg - 45) / 15) * 15;
    const endDeg = Math.ceil((hdg + 45) / 15) * 15;
    const cardinals = { 0:'U', 45:'TL', 90:'T', 135:'TG', 180:'S', 225:'BD', 270:'B', 315:'BL' };

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for(let d = startDeg; d <= endDeg; d += 15){
      const nd = _normDeg(d);
      const diff = _angDiff(nd, hdg);
      const tx = cx + diff * pxPerDeg;
      const lbl = cardinals[nd];
      if(lbl){
        ctx.fillStyle = nd === 0 ? '#00e676' : '#e2e8f0';
        ctx.font = '800 10px -apple-system,BlinkMacSystemFont,sans-serif';
        ctx.fillText(lbl, tx, y + 11);
      } else {
        ctx.strokeStyle = 'rgba(148,163,184,0.55)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(tx, y + 7);
        ctx.lineTo(tx, y + 15);
        ctx.stroke();
      }
    }
    ctx.restore();

    // Penanda tengah kompas
    ctx.save();
    ctx.fillStyle = '#00e676';
    ctx.beginPath();
    ctx.moveTo(cx, y + 23);
    ctx.lineTo(cx - 4, y + 28);
    ctx.lineTo(cx + 4, y + 28);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function _renderArCanvas(now){
    const canvas = document.getElementById('arHudCanvas');
    if(!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth || window.innerWidth || 360;
    const h = canvas.clientHeight || window.innerHeight || 640;
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if(canvas.width !== targetW || canvas.height !== targetH){
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if(!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Smooth sensor heading & pitch
    const tgtHdg = _resolveHeadingTarget();
    _arSmoothHeadingDeg = _lerpAngle(_arSmoothHeadingDeg, tgtHdg, 0.22);
    const tgtPitch = Math.max(-15, Math.min(40, _arRawPitchDeg + _arCalibPitchDeg));
    _arSmoothPitchDeg += (tgtPitch - _arSmoothPitchDeg) * 0.18;

    // 1. Compass Ribbon
    _drawCompassRibbon(ctx, w, _arSmoothHeadingDeg);

    // 2. Horizon edge ticks halus
    const horizonPt = _projectWorld(
      Math.sin(_arSmoothHeadingDeg * Math.PI / 180) * 100,
      Math.cos(_arSmoothHeadingDeg * Math.PI / 180) * 100,
      1.38,
      _arSmoothHeadingDeg,
      _arSmoothPitchDeg,
      w,
      h
    );
    if(horizonPt && horizonPt.y > 70 && horizonPt.y < h - 90){
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(14, horizonPt.y);
      ctx.lineTo(30, horizonPt.y);
      ctx.moveTo(w - 30, horizonPt.y);
      ctx.lineTo(w - 14, horizonPt.y);
      ctx.stroke();
      ctx.restore();
    }

    const hasGps = (typeof userLat === 'number' && typeof userLng === 'number');
    if(!hasGps) return;

    // 3. Proyeksi Jalur Rute & Target Pijakan/Chevron AR di Permukaan Jalan
    const hasRoute = (typeof routeCoords !== 'undefined' && Array.isArray(routeCoords) && routeCoords.length >= 2);
    if(hasRoute){
      const startIdx = Math.max(0, Math.min(routeCoords.length - 1, Number(typeof nearestRouteIdx !== 'undefined' ? nearestRouteIdx : 0)));
      const sampled = [];
      let totalM = 0;
      let prevLat = userLat, prevLng = userLng;

      for(let i = startIdx; i < routeCoords.length && totalM <= 165; i++){
        const pt = routeCoords[i];
        if(!pt || pt.length < 2) continue;
        const seg = (typeof haversine === 'function') ? haversine(prevLat, prevLng, pt[1], pt[0]) : 0;
        if(i > startIdx && seg < 3) continue;
        totalM += seg;
        prevLat = pt[1];
        prevLng = pt[0];
        if(totalM >= 3){
          const loc = _geoToLocalM(pt[1], pt[0]);
          const proj = _projectWorld(loc.e, loc.n, 0, _arSmoothHeadingDeg, _arSmoothPitchDeg, w, h);
          if(proj) sampled.push({ ...proj, distM: totalM, lat: pt[1], lng: pt[0] });
        }
      }

      // Gambar pita jalan AR bercahaya
      if(sampled.length >= 2){
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(sampled[0].x, sampled[0].y);
        for(let i = 1; i < sampled.length; i++){
          ctx.lineTo(sampled[i].x, sampled[i].y);
        }
        ctx.strokeStyle = 'rgba(0, 230, 118, 0.28)';
        ctx.lineWidth = 20;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();

        ctx.strokeStyle = 'rgba(0, 230, 118, 0.88)';
        ctx.lineWidth = 5;
        ctx.stroke();
        ctx.restore();
      }

      // Gambar cincin target perspektif & panah chevron beranimasi (ala smart-glasses AR)
      const pulsePhase = (now % 1400) / 1400;
      for(let i = 0; i < sampled.length; i += 2){
        const p = sampled[i];
        if(p.y < 110 || p.y > h - 75 || p.x < -30 || p.x > w + 30) continue;
        const rx = Math.max(9, 26 * p.scale);
        const ry = Math.max(3.5, 9 * p.scale);
        const isFront = (i === 0);

        ctx.save();
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, rx, ry, 0, 0, Math.PI * 2);
        ctx.fillStyle = isFront ? 'rgba(0, 230, 118, 0.24)' : 'rgba(255, 255, 255, 0.14)';
        ctx.fill();
        ctx.lineWidth = isFront ? 2.4 : 1.5;
        ctx.strokeStyle = isFront
          ? `rgba(0, 230, 118, ${(0.95 - pulsePhase * 0.35).toFixed(2)})`
          : 'rgba(255, 255, 255, 0.72)';
        ctx.stroke();

        // Titik pusat & chevron kecil
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(2.2, 4.2 * p.scale), 0, Math.PI * 2);
        ctx.fillStyle = isFront ? '#00e676' : '#ffffff';
        ctx.fill();
        ctx.restore();
      }
    }

    // 4. Beacon Belokan Berikutnya (atau Panah Tepi Layar jika di luar sudut pandang kamera)
    if(typeof navActive !== 'undefined' && navActive && typeof routeSteps !== 'undefined' && Array.isArray(routeSteps) && routeSteps.length){
      const idx = Math.max(0, Math.min(routeSteps.length - 1, Number(typeof currentStepIdx !== 'undefined' ? currentStepIdx : 0)));
      const step = routeSteps[idx];
      if(step && step.maneuver && Array.isArray(step.maneuver.location)){
        const mLng = step.maneuver.location[0];
        const mLat = step.maneuver.location[1];
        const dTurn = (typeof navStepDist === 'function') ? navStepDist(idx) : (typeof haversine === 'function' ? haversine(userLat, userLng, mLat, mLng) : 0);
        if(dTurn <= 450){
          const brg = (typeof mvBearingDeg === 'function') ? mvBearingDeg(userLat, userLng, mLat, mLng) : _arSmoothHeadingDeg;
          const diff = _angDiff(brg, _arSmoothHeadingDeg);
          const ico = (typeof navIcon === 'function') ? navIcon(step) : '↑';
          const act = (typeof maneuverActionID === 'function') ? maneuverActionID(step) : 'Belok';
          const capAct = act.charAt(0).toUpperCase() + act.slice(1);

          if(Math.abs(diff) <= 30){
            const loc = _geoToLocalM(mLat, mLng);
            const gnd = _projectWorld(loc.e, loc.n, 0, _arSmoothHeadingDeg, _arSmoothPitchDeg, w, h);
            const air = _projectWorld(loc.e, loc.n, 2.8, _arSmoothHeadingDeg, _arSmoothPitchDeg, w, h);
            if(gnd && air){
              const cx = Math.max(70, Math.min(w - 70, air.x));
              const cy = Math.max(135, Math.min(h - 140, air.y));
              ctx.save();
              ctx.strokeStyle = 'rgba(0, 230, 118, 0.72)';
              ctx.setLineDash([4, 4]);
              ctx.lineWidth = 1.6;
              ctx.beginPath();
              ctx.moveTo(cx, cy + 18);
              ctx.lineTo(Math.max(40, Math.min(w - 40, gnd.x)), Math.min(h - 90, gnd.y));
              ctx.stroke();
              ctx.restore();
              _drawRoundedPill(ctx, cx, cy, `${ico} ${capAct}`, _fmtDist(dTurn), '#00e676', 'rgba(6, 24, 18, 0.86)');
            }
          } else {
            // Di luar sudut pandang kamera → panah sisi kiri / kanan
            const isLeft = diff < 0;
            const ex = isLeft ? 74 : (w - 74);
            const ey = h * 0.44;
            _drawRoundedPill(
              ctx,
              ex,
              ey,
              isLeft ? `◀ ${capAct}` : `${capAct} ▶`,
              `${_fmtDist(dTurn)} (${Math.abs(Math.round(diff))}°)`,
              '#00e676',
              'rgba(6, 24, 18, 0.86)'
            );
          }
        }
      }
    }

    // 5. Beacon SPKLU Terdekat (maks 3, jarak <= 2 km)
    try{
      if(typeof lastChargingResults !== 'undefined' && Array.isArray(lastChargingResults) && lastChargingResults.length && typeof haversine === 'function'){
        const nearbySpklu = [];
        for(let i = 0; i < lastChargingResults.length; i++){
          const st = lastChargingResults[i];
          if(!st || st.lat == null || st.lon == null) continue;
          const d = haversine(userLat, userLng, st.lat, st.lon);
          if(d <= 2000) nearbySpklu.push({ st, distM: d });
        }
        nearbySpklu.sort((a, b) => a.distM - b.distM);
        const topSpklu = nearbySpklu.slice(0, 3);
        for(let i = 0; i < topSpklu.length; i++){
          const item = topSpklu[i];
          const loc = _geoToLocalM(item.st.lat, item.st.lon);
          const proj = _projectWorld(loc.e, loc.n, 3.6, _arSmoothHeadingDeg, _arSmoothPitchDeg, w, h);
          if(!proj || proj.x < 45 || proj.x > w - 45 || proj.y < 120 || proj.y > h - 135) continue;
          const shortName = String(item.st.name || 'SPKLU').slice(0, 16);
          _drawRoundedPill(ctx, proj.x, proj.y, `⚡ ${shortName}`, _fmtDist(item.distM), '#38bdf8', 'rgba(8, 22, 36, 0.82)');
        }
      }
    }catch(_){}

    // 6. Beacon Hazard / Bahaya Jalan Terdekat (maks 3, jarak <= 450 m)
    try{
      if(typeof _allMergedHazards === 'function' && typeof haversine === 'function'){
        const hazards = (_allMergedHazards() || [])
          .map(hz => ({ hz, distM: (hz && hz.lat != null && hz.lng != null) ? haversine(userLat, userLng, hz.lat, hz.lng) : 99999 }))
          .filter(x => x.distM <= 450)
          .sort((a, b) => a.distM - b.distM)
          .slice(0, 3);
        for(let i = 0; i < hazards.length; i++){
          const item = hazards[i];
          const meta = (typeof HAZARD_META !== 'undefined' && HAZARD_META[item.hz.type])
            ? HAZARD_META[item.hz.type]
            : { icon: '⚠️', label: 'Bahaya', color: '#ffb74d' };
          const loc = _geoToLocalM(item.hz.lat, item.hz.lng);
          const proj = _projectWorld(loc.e, loc.n, 1.8, _arSmoothHeadingDeg, _arSmoothPitchDeg, w, h);
          if(!proj || proj.x < 45 || proj.x > w - 45 || proj.y < 125 || proj.y > h - 130) continue;
          _drawRoundedPill(ctx, proj.x, proj.y, `${meta.icon} ${meta.label}`, _fmtDist(item.distM), meta.color || '#ffb74d', 'rgba(30, 16, 10, 0.86)');
        }
      }
    }catch(_){}
  }

  function _startLoop(){
    if(_arRafId) return;
    const step = (now) => {
      if(!window.arMapsActive){
        _arRafId = null;
        return;
      }
      _renderArCanvas(now);
      _syncArHudDom(now);
      _syncArMiniMapFollow(now);
      _arRafId = requestAnimationFrame(step);
    };
    _arRafId = requestAnimationFrame(step);
  }

  function _stopLoop(){
    if(_arRafId){
      cancelAnimationFrame(_arRafId);
      _arRafId = null;
    }
  }

  window.setArMapsMode = function(enabled, opts){
    const want = !!enabled;
    const silent = !!(opts && opts.silent);
    if(want === window.arMapsActive){
      window._syncArMapsUi();
      return;
    }

    if(want){
      window.arMapsActive = true;
      _arSearchOpen = false;
      _arSmoothHeadingDeg = _resolveHeadingTarget();
      _arSmoothPitchDeg = Math.max(-15, Math.min(40, _arRawPitchDeg + _arCalibPitchDeg));

      // Pastikan tab Navigasi aktif
      try{
        const navScreen = document.getElementById('screen-navigasi');
        if(navScreen && !navScreen.classList.contains('active') && typeof switchTab === 'function'){
          switchTab('navigasi');
        }
      }catch(_){}

      // Pastikan map sudah terinisialisasi jika overlay peta dipakai
      try{
        if(typeof canInitMap === 'function' && canInitMap() && typeof mapInitialized !== 'undefined' && !mapInitialized && typeof initMap === 'function'){
          initMap();
        }
      }catch(_){}

      window._syncArMapsUi();
      _resizeMapSoon();
      _attachSensors();
      _startCameraStream();
      _startLoop();
      _syncArHudDom(performance.now());
      if(typeof _markFeatureDiscovered === 'function') _markFeatureDiscovered('ar_maps');
      if(!silent && typeof showToast === 'function'){
        const modeTxt = window.arMapViewMode === 'blend' ? 'Peta Transparan' : (window.arMapViewMode === 'hud' ? 'HUD Saja' : 'Mini-Map');
        showToast(`📷 Mode AR Kamera + Maps aktif (${modeTxt})`);
      }
    } else {
      window.arMapsActive = false;
      _arSearchOpen = false;
      _stopLoop();
      _detachSensors();
      _stopCameraStream();
      _showPermCard(false);
      window._syncArMapsUi();
      _resizeMapSoon();
      if(!silent && typeof showToast === 'function'){
        showToast('🗺️ Kembali ke tampilan peta standar');
      }
    }
  };

  window.toggleArMapsMode = function(){
    window.setArMapsMode(!window.arMapsActive);
  };

  window.stopArMapsMode = function(opts){
    window.setArMapsMode(false, opts);
  };

  window.cycleArMapViewMode = function(){
    const idx = VIEW_MODES.indexOf(window.arMapViewMode);
    const next = VIEW_MODES[(idx + 1) % VIEW_MODES.length];
    window.arMapViewMode = next;
    _save(AR_VIEW_KEY, next);
    window._syncArMapsUi();
    _resizeMapSoon();
    if(typeof showToast === 'function'){
      const names = {
        minimap: '🗺️ AR + Mini-Map Live',
        blend: '🔮 AR + Peta Transparan di layar kamera',
        hud: '🎯 AR HUD Saja (Kamera Penuh)'
      };
      showToast(names[next] || next);
    }
  };

  window.cycleArMapOpacity = function(){
    const idx = OPACITY_STEPS.findIndex(v => Math.abs(v - _arOpacity) < 0.05);
    _arOpacity = OPACITY_STEPS[(idx + 1) % OPACITY_STEPS.length];
    _save(AR_OPACITY_KEY, _arOpacity);
    if(window.arMapViewMode !== 'blend'){
      window.arMapViewMode = 'blend';
      _save(AR_VIEW_KEY, 'blend');
    }
    window._syncArMapsUi();
    if(typeof showToast === 'function'){
      showToast(`🔮 Transparansi peta: ${Math.round(_arOpacity * 100)}%`);
    }
  };

  window.arCalibrateHorizon = function(){
    // Nol-kan pitch saat posisi HP sekarang & sejajarkan kompas ke arah jalan bila tersedia
    _arCalibPitchDeg = Math.max(-25, Math.min(25, 8 - _arRawPitchDeg));
    const routeBrg = _getActiveRouteBearing();
    const gpsHdg = (typeof userHeading !== 'undefined' && Number.isFinite(Number(userHeading))) ? Number(userHeading) : null;
    const refBrg = (routeBrg != null) ? routeBrg : gpsHdg;
    if(_arRawCompassDeg != null && refBrg != null){
      _arCalibYawDeg = Math.round(_angDiff(refBrg, _arRawCompassDeg));
    } else {
      _arCalibYawDeg = 0;
    }
    _save(AR_CALIB_PITCH_KEY, Math.round(_arCalibPitchDeg));
    _save(AR_CALIB_YAW_KEY, _arCalibYawDeg);
    _arSmoothHeadingDeg = _resolveHeadingTarget();
    _arSmoothPitchDeg = 8;
    if(typeof showToast === 'function'){
      showToast('🎯 Horizon & arah AR dikalibrasi');
    }
  };

  window.arToggleSearchBar = function(){
    if(!window.arMapsActive) return;
    _arSearchOpen = !_arSearchOpen;
    window._syncArMapsUi();
    if(_arSearchOpen){
      setTimeout(() => {
        const inp = document.getElementById('searchInput');
        if(inp) inp.focus();
      }, 60);
    }
  };

  window.switchArCameraFacing = function(){
    _arFacing = (_arFacing === 'environment') ? 'user' : 'environment';
    _save(AR_FACING_KEY, _arFacing);
    if(window.arMapsActive){
      _startCameraStream();
      if(typeof showToast === 'function'){
        showToast(_arFacing === 'user' ? '🤳 Beralih ke kamera depan' : '📷 Beralih ke kamera belakang');
      }
    }
  };

  window.arRequestCamAndRetry = function(){
    if(typeof Android !== 'undefined' && typeof Android.requestSinglePermission === 'function'){
      try{ Android.requestSinglePermission('cam'); }catch(_){}
    }
    setTimeout(() => {
      if(window.arMapsActive) _startCameraStream();
    }, 350);
  };

  // Otomatis retry kamera begitu user selesai memberi izin kamera di dialog Android
  if(typeof window.onNativePermissionsUpdated === 'function'){
    const _prevPermCb = window.onNativePermissionsUpdated;
    window.onNativePermissionsUpdated = function(){
      try{ _prevPermCb.apply(this, arguments); }catch(_){}
      if(window.arMapsActive && !_arStream){
        _startCameraStream();
      }
    };
  } else {
    window.onNativePermissionsUpdated = function(){
      if(window.arMapsActive && !_arStream){
        _startCameraStream();
      }
    };
  }

  // Pastikan stream kamera dilepas bersih saat halaman ditutup
  window.addEventListener('pagehide', () => {
    if(window.arMapsActive) window.setArMapsMode(false, { silent: true });
  });
})();
