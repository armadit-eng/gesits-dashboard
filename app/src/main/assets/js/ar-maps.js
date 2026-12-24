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
  const AR_MAP_FLAT_KEY    = 'gesits_ar_map_flat';
  const AR_ROAD_SCALE_KEY  = 'gesits_ar_road_scale';

  const VIEW_MODES = ['geoar', 'spatial', 'minimap', 'blend', 'hud'];
  const OPACITY_STEPS = [0.40, 0.65, 0.85];
  const ROAD_SCALES = [
    { id: 'normal', label: 'Jalan ×1', zoom: 18.4, mul: 1.35, laneHalfM: 1.5 },
    { id: 'wide',   label: 'Jalan ×2', zoom: 19.6, mul: 1.90, laneHalfM: 2.2 },
    { id: 'extra',  label: 'Jalan ×3', zoom: 20.4, mul: 2.50, laneHalfM: 3.1 }
  ];

  function _readStr(k, def){ try{ const v = localStorage.getItem(k); return v || def; }catch(_){ return def; } }
  function _readNum(k, def){ try{ const n = Number(localStorage.getItem(k)); return Number.isFinite(n) ? n : def; }catch(_){ return def; } }
  function _save(k, v){ try{ localStorage.setItem(k, String(v)); }catch(_){} }

  window.arMapsActive = false;
  const _savedViewMode = _readStr(AR_VIEW_KEY, 'geoar');
  window.arMapViewMode = VIEW_MODES.includes(_savedViewMode) ? _savedViewMode : 'geoar';

  const _rawOp = _readNum(AR_OPACITY_KEY, 0.65);
  let _arOpacity = OPACITY_STEPS.includes(_rawOp) ? _rawOp : (_rawOp <= 0.42 ? 0.40 : (_rawOp >= 0.72 ? 0.85 : 0.65));
  let _arFacing = _readStr(AR_FACING_KEY, 'environment') === 'user' ? 'user' : 'environment';
  let _arCalibYawDeg = _readNum(AR_CALIB_YAW_KEY, 0);
  let _arCalibPitchDeg = _readNum(AR_CALIB_PITCH_KEY, 0);
  let _arMapFlat = _readStr(AR_MAP_FLAT_KEY, '0') === '1';
  const _savedRoadScale = _readStr(AR_ROAD_SCALE_KEY, 'wide');
  let _arRoadScaleId = ROAD_SCALES.some(s => s.id === _savedRoadScale) ? _savedRoadScale : 'wide';
  window._arMapFlatActive = _arMapFlat;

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
  const _arSavedPaints = new Map();
  let _arStyleListenerBound = false;

  function _getArRoadScaleCfg(){
    return ROAD_SCALES.find(s => s.id === _arRoadScaleId) || ROAD_SCALES[1];
  }

  function _clonePaintVal(v){
    try{ return Array.isArray(v) ? JSON.parse(JSON.stringify(v)) : v; }catch(_){ return v; }
  }

  function _scaleLineWidthExpr(expr, mul){
    if(typeof expr === 'number') return Number((expr * mul).toFixed(2));
    if(!Array.isArray(expr) || !expr.length) return expr;
    const op = expr[0];
    if(op === 'interpolate'){
      const out = [expr[0], _clonePaintVal(expr[1]), _clonePaintVal(expr[2])];
      for(let i = 3; i < expr.length; i += 2){
        out.push(_clonePaintVal(expr[i]));
        if(i + 1 < expr.length) out.push(_scaleLineWidthExpr(expr[i + 1], mul));
      }
      return out;
    }
    if(op === 'step'){
      const out = [expr[0], _clonePaintVal(expr[1]), _scaleLineWidthExpr(expr[2], mul)];
      for(let i = 3; i < expr.length; i += 2){
        out.push(_clonePaintVal(expr[i]));
        if(i + 1 < expr.length) out.push(_scaleLineWidthExpr(expr[i + 1], mul));
      }
      return out;
    }
    if(op === 'case'){
      const out = [expr[0]];
      for(let i = 1; i < expr.length; i++){
        if(i === expr.length - 1 || i % 2 === 0) out.push(_scaleLineWidthExpr(expr[i], mul));
        else out.push(_clonePaintVal(expr[i]));
      }
      return out;
    }
    if(op === 'match'){
      const out = [expr[0], _clonePaintVal(expr[1])];
      for(let i = 2; i < expr.length; i++){
        if(i === expr.length - 1 || i % 2 === 1) out.push(_scaleLineWidthExpr(expr[i], mul));
        else out.push(_clonePaintVal(expr[i]));
      }
      return out;
    }
    return expr;
  }

  function _setPaintTracked(id, prop, val, defaultOrig){
    try{
      if(!mapInstance.getLayer(id)) return;
      const key = id + '::' + prop;
      const cur = mapInstance.getPaintProperty(id, prop);
      let rec = _arSavedPaints.get(key);
      if(!rec || JSON.stringify(cur) !== JSON.stringify(rec.lastApplied)){
        const origVal = (cur !== undefined && cur !== null) ? _clonePaintVal(cur) : _clonePaintVal(defaultOrig);
        rec = { id, prop, orig: origVal, lastApplied: null };
        _arSavedPaints.set(key, rec);
      }
      rec.lastApplied = _clonePaintVal(val);
      mapInstance.setPaintProperty(id, prop, val);
    }catch(_){}
  }

  function _restorePaints(keepLineWidth){
    _arSavedPaints.forEach((rec, key) => {
      if(keepLineWidth && rec.prop === 'line-width') return;
      try{
        if(mapInstance.getLayer(rec.id) && rec.orig !== undefined){
          mapInstance.setPaintProperty(rec.id, rec.prop, _clonePaintVal(rec.orig));
        }
      }catch(_){}
      _arSavedPaints.delete(key);
    });
  }

  window._applyArRoadScaleToMap = function(apply){
    if(typeof mapInstance === 'undefined' || !mapInstance) return;
    try{
      if(!_arStyleListenerBound && typeof mapInstance.on === 'function'){
        _arStyleListenerBound = true;
        mapInstance.on('styledata', () => {
          if(window.arMapsActive){
            setTimeout(() => {
              if(window.arMapsActive && typeof window._applyArRoadScaleToMap === 'function'){
                window._applyArRoadScaleToMap(true);
              }
            }, 80);
          }
        });
      }
      const style = (typeof mapInstance.getStyle === 'function') ? mapInstance.getStyle() : null;
      const layers = (style && Array.isArray(style.layers)) ? style.layers : [];
      const shouldScale = !!(apply && window.arMapsActive && window.arMapViewMode !== 'hud' && window.arMapViewMode !== 'spatial' && window.arMapViewMode !== 'geoar');
      const isBlend = !!(apply && window.arMapsActive && window.arMapViewMode === 'blend');
      const mul = _getArRoadScaleCfg().mul;

      if(!shouldScale){
        _restorePaints(false);
        return;
      }
      if(!isBlend){
        _restorePaints(true);
      }

      for(let i = 0; i < layers.length; i++){
        const lyr = layers[i];
        if(!lyr || !lyr.id) continue;
        const id = lyr.id;
        const type = lyr.type;
        const srcLyr = String(lyr['source-layer'] || '');

        if(isBlend){
          if(type === 'background'){
            _setPaintTracked(id, 'background-opacity', 0, 1);
            continue;
          }
          if(type === 'fill'){
            const isWater = (srcLyr === 'water' || /water/i.test(id));
            _setPaintTracked(id, 'fill-opacity', isWater ? 0.14 : 0, 1);
            continue;
          }
          if(type === 'fill-extrusion'){
            _setPaintTracked(id, 'fill-extrusion-opacity', 0, 0.7);
            continue;
          }
          if(type === 'raster'){
            _setPaintTracked(id, 'raster-opacity', 0.30, 1);
            continue;
          }
        }

        if(type !== 'line') continue;
        const isRouteLyr = (id === 'route' || id === 'route-casing' || id === 'route-alt' || id === 'route-hills');
        const isRail = (id === 'rail' || id === 'pm_road_rail');
        const isWaterLine = (srcLyr === 'water' || srcLyr === 'waterway' || /water/i.test(id));
        const isRoadLyr = !isRail && !isWaterLine && (
          srcLyr === 'transportation' ||
          srcLyr === 'roads' ||
          /(^|_)(road|highway|street|bridge|path|motorway|trunk|primary|secondary|tertiary|minor|service)/.test(id)
        );

        if(isBlend && !isRouteLyr && !isRoadLyr){
          if(isWaterLine) _setPaintTracked(id, 'line-opacity', 0.18, 1);
          else if(isRail || /boundar|admin/i.test(id)) _setPaintTracked(id, 'line-opacity', 0.25, 1);
          continue;
        }
        if(!isRouteLyr && !isRoadLyr) continue;

        const curW = mapInstance.getPaintProperty(id, 'line-width');
        if(curW != null){
          const key = id + '::line-width';
          let rec = _arSavedPaints.get(key);
          if(!rec || JSON.stringify(curW) !== JSON.stringify(rec.lastApplied)){
            rec = { id, prop: 'line-width', orig: _clonePaintVal(curW), lastApplied: null };
            _arSavedPaints.set(key, rec);
          }
          const scaled = _scaleLineWidthExpr(rec.orig, mul);
          rec.lastApplied = _clonePaintVal(scaled);
          mapInstance.setPaintProperty(id, 'line-width', scaled);
        }

        if(isBlend){
          if(isRoadLyr){
            const isCasing = /casing/i.test(id);
            _setPaintTracked(id, 'line-opacity', isCasing ? 0.92 : 0.78, 1);
            if(isCasing) _setPaintTracked(id, 'line-color', '#0f172a', '#cbd2da');
          } else if(id === 'route'){
            _setPaintTracked(id, 'line-opacity', 0.94, 1);
          } else if(id === 'route-casing'){
            _setPaintTracked(id, 'line-opacity', 0.88, 0.92);
          } else if(id === 'route-alt'){
            _setPaintTracked(id, 'line-opacity', 0.45, 0.6);
          } else if(id === 'route-hills'){
            _setPaintTracked(id, 'line-opacity', 0.95, 0.95);
          }
        }
      }
    }catch(_){}
  };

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
    const dp = document.getElementById('destPanel');
    const destOpen = !!(dp && dp.style.display === 'flex');
    window._arMapFlatActive = !!_arMapFlat;

    scr.classList.toggle('ar-active', !!window.arMapsActive);
    scr.classList.toggle('ar-view-geoar', window.arMapsActive && window.arMapViewMode === 'geoar');
    scr.classList.toggle('ar-view-spatial', window.arMapsActive && window.arMapViewMode === 'spatial');
    scr.classList.toggle('ar-view-minimap', window.arMapsActive && window.arMapViewMode === 'minimap');
    scr.classList.toggle('ar-view-blend', window.arMapsActive && window.arMapViewMode === 'blend');
    scr.classList.toggle('ar-view-hud', window.arMapsActive && window.arMapViewMode === 'hud');
    scr.classList.toggle('ar-search-open', window.arMapsActive && _arSearchOpen);
    scr.classList.toggle('ar-dest-open', window.arMapsActive && destOpen);
    scr.classList.toggle('ar-map-flat', window.arMapsActive && _arMapFlat);
    scr.style.setProperty('--ar-map-opacity', String(_arOpacity));

    const camStage = document.getElementById('arCamStage');
    const hudOverlay = document.getElementById('arHudOverlay');
    if(camStage) camStage.setAttribute('aria-hidden', window.arMapsActive ? 'false' : 'true');
    if(hudOverlay) hudOverlay.setAttribute('aria-hidden', window.arMapsActive ? 'false' : 'true');
  }

  window._syncArMapsUi = function(){
    _syncArScreenClasses();

    const modeLabels = {
      geoar: 'GeoAR',
      spatial: 'Proyeksi',
      minimap: 'Mini-Map',
      blend: 'Transparan',
      hud: 'HUD Saja'
    };
    const modeLbl = document.getElementById('arViewModeLbl');
    if(modeLbl) modeLbl.textContent = modeLabels[window.arMapViewMode] || 'GeoAR';

    const modeBtn = document.getElementById('arViewModeBtn');
    if(modeBtn) modeBtn.classList.toggle('active', window.arMapViewMode !== 'hud');

    const opBtn = document.getElementById('arOpacityBtn');
    const opLbl = document.getElementById('arOpacityLbl');
    if(opBtn) opBtn.style.display = (window.arMapsActive && window.arMapViewMode === 'blend') ? 'flex' : 'none';
    if(opLbl) opLbl.textContent = Math.round(_arOpacity * 100) + '%';

    const sideTools = document.getElementById('arSideTools');
    if(sideTools) sideTools.style.display = (window.arMapsActive && window.arMapViewMode !== 'hud' && window.arMapViewMode !== 'spatial' && window.arMapViewMode !== 'geoar') ? 'flex' : 'none';

    const tiltBtn = document.getElementById('arMapTiltBtn');
    const tiltLbl = document.getElementById('arMapTiltLbl');
    if(tiltBtn){
      tiltBtn.style.display = (window.arMapsActive && window.arMapViewMode === 'blend') ? 'inline-flex' : 'none';
      tiltBtn.classList.toggle('active', !_arMapFlat);
    }
    if(tiltLbl) tiltLbl.textContent = _arMapFlat ? 'Tegak' : 'Horiz';

    const roadCfg = _getArRoadScaleCfg();
    const roadBtn = document.getElementById('arRoadScaleBtn');
    const roadLbl = document.getElementById('arRoadScaleLbl');
    if(roadBtn) roadBtn.classList.toggle('active', roadCfg.id !== 'normal');
    if(roadLbl) roadLbl.textContent = roadCfg.label;

    const tog = document.getElementById('npTogArMaps');
    if(tog) tog.checked = !!window.arMapsActive;

    const nmRow = document.getElementById('nmArMapsRow');
    const nmSub = document.getElementById('nmArMapsSub');
    if(nmRow) nmRow.classList.toggle('active', !!window.arMapsActive);
    if(nmSub){
      nmSub.textContent = window.arMapsActive
        ? `Aktif · Tampilan ${modeLabels[window.arMapViewMode] || 'Proyeksi'} (ketuk untuk tutup)`
        : 'Kamera live dengan proyeksi jalur AR & peta';
    }

    const qaBtn = document.getElementById('navQaArBtn');
    if(qaBtn) qaBtn.classList.toggle('active', !!window.arMapsActive);
    const sideBtn = document.getElementById('sideArBtn');
    if(sideBtn) sideBtn.classList.toggle('active', !!window.arMapsActive);
    const searchBtn = document.getElementById('arSearchBtn');
    if(searchBtn) searchBtn.classList.toggle('active', !!(window.arMapsActive && _arSearchOpen));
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

    const condPill = document.getElementById('arCondPill');
    let hasAlertBanner = false;
    if(condTxt && condDot && condBadge){
      condDot.className = 'ar-cond-dot';
      if(nearestHaz){
        hasAlertBanner = true;
        const meta = (typeof HAZARD_META !== 'undefined' && HAZARD_META[nearestHaz.hz.type])
          ? HAZARD_META[nearestHaz.hz.type]
          : { icon: '⚠️', label: 'Hati-hati di depan' };
        condDot.classList.add(nearestHaz.distM <= 140 ? 'crit' : 'warn');
        condTxt.textContent = `${meta.icon} ${meta.label} di depan`;
        condBadge.textContent = _fmtDist(nearestHaz.distM);
        condBadge.style.display = 'inline-block';
      } else if(typeof _rainRouteState !== 'undefined' && _rainRouteState && _rainRouteState.detected){
        hasAlertBanner = true;
        condDot.classList.add(_rainRouteState.heavy ? 'crit' : 'warn');
        condTxt.textContent = _rainRouteState.text || '🌧️ Hujan terdeteksi di jalur depan';
        condBadge.textContent = _rainRouteState.distKm > 0 ? (_rainRouteState.distKm < 1 ? Math.round(_rainRouteState.distKm * 1000) + ' m' : _rainRouteState.distKm.toFixed(1) + ' km') : 'HUJAN';
        condBadge.style.display = 'inline-block';
      } else if(ha && ha.h){
        hasAlertBanner = !!ha.h.steep;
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
      if(condPill) condPill.classList.toggle('has-alert', hasAlertBanner);
    }

    // 3. Panduan Navigasi Aktif
    const navIco = document.getElementById('arNavIco');
    const navMain = document.getElementById('arNavMain');
    const navSub = document.getElementById('arNavSub');
    const startBtn = document.getElementById('arNavStartBtn');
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
      if(startBtn) startBtn.style.display = 'none';
      if(stopBtn) stopBtn.style.display = 'inline-flex';
    } else if(typeof routeCoords !== 'undefined' && Array.isArray(routeCoords) && routeCoords.length >= 2){
      if(navIco) navIco.textContent = '▶';
      if(navMain) navMain.textContent = 'Rute siap · Ketuk Mulai untuk navigasi AR';
      if(navSub) navSub.textContent = (typeof destLabel === 'string' && destLabel.trim()) ? destLabel.trim() : 'Rute terpasang di peta';
      if(startBtn) startBtn.style.display = 'inline-flex';
      if(stopBtn) stopBtn.style.display = 'none';
    } else {
      if(navIco) navIco.textContent = '↑';
      if(navMain) navMain.textContent = 'Mode Jelajah AR · Ketuk Cari untuk rute';
      if(navSub) navSub.textContent = window.arMapViewMode === 'blend'
        ? 'Peta transparan menumpuk langsung di atas kamera live'
        : 'Arahkan kamera ke depan jalan';
      if(startBtn) startBtn.style.display = 'none';
      if(stopBtn) stopBtn.style.display = 'none';
    }

    // 4. Smart Pacing Coach (ala Smart Glasses)
    const coachPill = document.getElementById('arCoachPill');
    const coachIco = document.getElementById('arCoachIcon');
    const coachTxt = document.getElementById('arCoachTxt');
    const coachBadge = document.getElementById('arCoachBadge');
    if(coachPill && typeof window._evalSmartPacingCoach === 'function'){
      const c = window._evalSmartPacingCoach();
      coachPill.className = 'ar-glass-pill ar-coach-pill state-' + (c.state || 'idle');
      if(coachIco) coachIco.textContent = c.icon || '🎯';
      if(coachTxt) coachTxt.textContent = c.text || '';
      if(coachBadge) coachBadge.textContent = `${c.profileShort} · ${c.badge}`;
    }

    // 5. Floating Split-Pane Maneuver Card (khusus mode Proyeksi AR)
    _syncSpatialCard(isNavigating, spd, soc);

    // 6. GeoAR Overlay DOM (instruksi atas, jarak tersisa, GPS akurasi, nama tujuan, label tombol)
    _syncGeoArDom(isNavigating, spd, soc);
  }

  let _lastSpArrowKey = '';
  function _spatialArrowSvg(step){
    const t = ((step && step.maneuver && step.maneuver.type) || '').toLowerCase();
    const m = ((step && step.maneuver && step.maneuver.modifier) || '').toLowerCase();
    if(t === 'arrive'){
      return { key:'arrive', svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>' };
    }
    if(m.includes('uturn')){
      return { key:'uturn', svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 19V9a4 4 0 0 1 8 0v10"/><polyline points="13 15 17 19 21 15"/></svg>' };
    }
    if(m.includes('sharp') && m.includes('left')){
      return { key:'sl', svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 19V8.5L7 15.5"/><polyline points="7 9.5 7 15.5 13 15.5"/></svg>' };
    }
    if(m.includes('sharp') && m.includes('right')){
      return { key:'sr', svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 19V8.5L17 15.5"/><polyline points="17 9.5 17 15.5 11 15.5"/></svg>' };
    }
    if(m.includes('slight') && m.includes('left')){
      return { key:'sll', svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 20v-7.5L8 5.5"/><polyline points="8 11.5 8 5.5 14 5.5"/></svg>' };
    }
    if(m.includes('slight') && m.includes('right')){
      return { key:'slr', svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 20v-7.5L16 5.5"/><polyline points="10 5.5 16 5.5 16 11.5"/></svg>' };
    }
    if(m.includes('left')){
      return { key:'left', svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 19v-7a3 3 0 0 0-3-3H6"/><polyline points="10.5 4.5 6 9 10.5 13.5"/></svg>' };
    }
    if(m.includes('right')){
      return { key:'right', svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 19v-7a3 3 0 0 1 3-3h8"/><polyline points="13.5 4.5 18 9 13.5 13.5"/></svg>' };
    }
    return { key:'straight', svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><polyline points="6.5 10.5 12 5 17.5 10.5"/></svg>' };
  }

  function _syncSpatialCard(isNavigating, spd, soc){
    if(window.arMapViewMode !== 'spatial') return;
    const card = document.getElementById('arSpatialCard');
    const arrowEl = document.getElementById('arSpArrow');
    const actEl = document.getElementById('arSpAction');
    const distEl = document.getElementById('arSpDist');
    const remEl = document.getElementById('arSpRem');
    const etaEl = document.getElementById('arSpEta');
    if(!card || !actEl || !distEl || !remEl || !etaEl) return;

    card.classList.toggle('is-nav', isNavigating);
    let offsetX = 0;

    if(isNavigating){
      const idx = Math.max(0, Math.min(routeSteps.length - 1, Number(typeof currentStepIdx !== 'undefined' ? currentStepIdx : 0)));
      const step = routeSteps[idx];
      const dTurn = (typeof navStepDist === 'function') ? navStepDist(idx) : (step?.distance || 0);
      const act = (typeof maneuverActionID === 'function') ? maneuverActionID(step) : 'Lurus';
      const capAct = act.charAt(0).toUpperCase() + act.slice(1);
      actEl.textContent = capAct;
      distEl.textContent = `dalam ${_fmtDist(dTurn)}`;
      const remDist = (typeof calcRemainingDist === 'function') ? calcRemainingDist() : null;
      remEl.textContent = remDist != null ? _fmtDist(remDist) : '— km';
      etaEl.textContent = (typeof lastEtaSec !== 'undefined') ? _fmtEta(lastEtaSec) : '— mnt';
      const ic = _spatialArrowSvg(step);
      if(arrowEl && _lastSpArrowKey !== ic.key){ arrowEl.innerHTML = ic.svg; _lastSpArrowKey = ic.key; }
      if(step && step.maneuver && Array.isArray(step.maneuver.location) && typeof userLat === 'number' && typeof userLng === 'number' && typeof mvBearingDeg === 'function'){
        const brg = mvBearingDeg(userLat, userLng, step.maneuver.location[1], step.maneuver.location[0]);
        const diff = _angDiff(brg, _arSmoothHeadingDeg);
        offsetX = Math.max(-28, Math.min(28, diff * 0.9));
      }
    } else if(typeof routeCoords !== 'undefined' && Array.isArray(routeCoords) && routeCoords.length >= 2){
      actEl.textContent = 'Mulai Rute';
      distEl.textContent = (typeof destLabel === 'string' && destLabel.trim()) ? destLabel.trim() : 'Ketuk untuk mulai';
      const remDist = (typeof calcRemainingDist === 'function') ? calcRemainingDist() : null;
      remEl.textContent = remDist != null ? _fmtDist(remDist) : 'Siap';
      etaEl.textContent = (typeof lastEtaSec !== 'undefined') ? _fmtEta(lastEtaSec) : 'AR';
      const ic = _spatialArrowSvg(null);
      if(arrowEl && _lastSpArrowKey !== ic.key){ arrowEl.innerHTML = ic.svg; _lastSpArrowKey = ic.key; }
    } else {
      const road = (typeof _currentRoadName === 'string' && _currentRoadName.trim()) ? _currentRoadName.trim() : '';
      actEl.textContent = 'Proyeksi AR';
      distEl.textContent = road || 'Ketuk untuk cari tujuan';
      remEl.textContent = `${spd} km/j`;
      etaEl.textContent = (soc != null && Number.isFinite(Number(soc))) ? `${Math.round(Number(soc))}%` : '—%';
      const ic = _spatialArrowSvg(null);
      if(arrowEl && _lastSpArrowKey !== ic.key){ arrowEl.innerHTML = ic.svg; _lastSpArrowKey = ic.key; }
    }
    card.style.transform = `translate3d(calc(-50% + ${offsetX.toFixed(1)}px), 0, 0)`;
  }

  window.arSpatialCardTap = function(){
    const isNavigating = (typeof navActive !== 'undefined' && !!navActive);
    const hasRoute = (typeof routeCoords !== 'undefined' && Array.isArray(routeCoords) && routeCoords.length >= 2);
    if(!isNavigating && hasRoute && typeof startNavigation === 'function'){
      startNavigation();
    } else if(!isNavigating && typeof window.arToggleSearchBar === 'function'){
      window.arToggleSearchBar();
    } else if(typeof showToast === 'function'){
      showToast('Menampilkan rute proyeksi AR aktif');
    }
  };

  function _syncArMiniMapFollow(now, force){
    if(!force && (now - _arLastMapSyncTs < 240)) return;
    _arLastMapSyncTs = now;
    _syncArScreenClasses();
    if(window.arMapViewMode === 'hud') return;
    if(typeof mapInstance === 'undefined' || !mapInstance) return;
    if(typeof userLat !== 'number' || typeof userLng !== 'number') return;
    const isNavigating = (typeof navActive !== 'undefined' && !!navActive);
    const dp = document.getElementById('destPanel');
    const destOpen = !!(dp && dp.style.display === 'flex');
    if(!isNavigating && destOpen) return;
    const isSpatial = (window.arMapViewMode === 'spatial');
    const isGeoAr = (window.arMapViewMode === 'geoar');
    const isBlend = (window.arMapViewMode === 'blend' && !_arSearchOpen && !destOpen);
    const panned = (typeof userPannedMap !== 'undefined' && !!userPannedMap);
    const shouldFollow = force || isSpatial || isGeoAr || isBlend || (!panned && (isNavigating || (typeof userFollow !== 'undefined' && !!userFollow)));
    if(!shouldFollow) return;
    try{
      let followLat = userLat;
      let followLng = userLng;
      window._arDisplayPos = null;
      if(isNavigating && typeof routeCoords !== 'undefined' && Array.isArray(routeCoords) && routeCoords.length >= 2){
        const snap = _snapToRoute(userLat, userLng, routeCoords);
        if(snap && snap.distM <= 14){
          followLat = snap.lat;
          followLng = snap.lng;
          window._arDisplayPos = [followLng, followLat];
          if(typeof userMarker !== 'undefined' && userMarker && typeof userMarker.setLngLat === 'function'){
            userMarker.setLngLat([followLng, followLat]);
          }
        }
      }
      const cfg = _getArRoadScaleCfg();
      const targetZoom = isSpatial
        ? 17.6
        : (isGeoAr ? 17.2 : (window.arMapViewMode === 'minimap' ? Math.max(17.5, cfg.zoom - 1.2) : cfg.zoom));
      const cam = {
        center: [followLng, followLat],
        bearing: _arSmoothHeadingDeg,
        pitch: (isSpatial || isGeoAr) ? 0 : (window.arMapViewMode === 'minimap' ? 54 : 60),
        offset: (isSpatial || isGeoAr) ? [0, 0] : ((typeof getNavCamOffset === 'function') ? getNavCamOffset() : [0, 0]),
        duration: force ? 240 : (isSpatial ? 420 : (isGeoAr ? 260 : 200))
      };
      if(!destOpen) cam.zoom = targetZoom;
      mapInstance.easeTo(cam);
    }catch(_){}
  }

  // Transformasi 3D kamera sebelum proyeksi (untuk near-plane clipping yang aman)
  function _worldToCam3D(eM, nM, uM, camHeadingDeg, camPitchDeg){
    const hr = camHeadingDeg * Math.PI / 180;
    const fwdH = nM * Math.cos(hr) + eM * Math.sin(hr);
    const right = eM * Math.cos(hr) - nM * Math.sin(hr);
    const relUp = uM - 1.38; // tinggi kamera di helm / stang ~1.38m
    const pr = camPitchDeg * Math.PI / 180;
    const zCam = fwdH * Math.cos(pr) - relUp * Math.sin(pr);
    const yCam = relUp * Math.cos(pr) + fwdH * Math.sin(pr);
    return { right, yCam, zCam };
  }

  function _cam3DToScreen(c3, w, h){
    const hFov = 62 * Math.PI / 180;
    const focal = (w * 0.5) / Math.tan(hFov * 0.5);
    return {
      x: w * 0.5 + (c3.right / c3.zCam) * focal,
      y: h * 0.48 - (c3.yCam / c3.zCam) * focal,
      z: c3.zCam,
      scale: Math.max(0.42, Math.min(1.5, 20 / c3.zCam))
    };
  }

  // Proyeksi titik dunia (East, North, Up dalam meter) ke koordinat layar canvas
  function _projectWorld(eM, nM, uM, camHeadingDeg, camPitchDeg, w, h){
    const c3 = _worldToCam3D(eM, nM, uM, camHeadingDeg, camPitchDeg);
    if(c3.zCam <= 1.8) return null;
    return _cam3DToScreen(c3, w, h);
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

  function _findNearestRouteIdx(lat, lng, coords){
    if(!coords || !coords.length || typeof haversine !== 'function') return 0;
    const hint = Math.max(0, Math.min(coords.length - 1, Number(typeof nearestRouteIdx !== 'undefined' ? nearestRouteIdx : 0)));
    const lo = Math.max(0, hint - 15);
    const hi = Math.min(coords.length - 1, hint + 65);
    let bestIdx = hint, bestD = Infinity;
    for(let i = lo; i <= hi; i++){
      const p = coords[i];
      if(!p || p.length < 2) continue;
      const d = haversine(lat, lng, p[1], p[0]);
      if(d < bestD){ bestD = d; bestIdx = i; }
    }
    if(bestD > 55 && coords.length > (hi - lo + 1)){
      for(let i = 0; i < coords.length; i++){
        const p = coords[i];
        if(!p || p.length < 2) continue;
        const d = haversine(lat, lng, p[1], p[0]);
        if(d < bestD){ bestD = d; bestIdx = i; }
      }
    }
    return bestIdx;
  }

  // Proyeksi posisi user ke segmen rute terdekat (anti loncat di ruas jalan lurus panjang)
  function _snapToRoute(lat, lng, coords){
    if(!coords || coords.length < 2) return null;
    const nearIdx = _findNearestRouteIdx(lat, lng, coords);
    const lo = Math.max(0, nearIdx - 2);
    const hi = Math.min(coords.length - 2, nearIdx + 2);
    const cosL = Math.cos(lat * Math.PI / 180);
    let bestD2 = Infinity;
    let best = { segIdx: Math.min(coords.length - 2, nearIdx), t: 0, lat: coords[nearIdx][1], lng: coords[nearIdx][0], distM: 0 };

    for(let i = lo; i <= hi; i++){
      const a = coords[i], b = coords[i + 1];
      if(!a || !b) continue;
      const ax = (a[0] - lng) * 111320 * cosL;
      const ay = (a[1] - lat) * 111132;
      const bx = (b[0] - lng) * 111320 * cosL;
      const by = (b[1] - lat) * 111132;
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      let t = len2 > 0.01 ? (-(ax * dx + ay * dy) / len2) : 0;
      t = Math.max(0, Math.min(1, t));
      const px = ax + dx * t;
      const py = ay + dy * t;
      const d2 = px * px + py * py;
      if(d2 < bestD2){
        bestD2 = d2;
        best = {
          segIdx: i,
          t,
          lat: a[1] + (b[1] - a[1]) * t,
          lng: a[0] + (b[0] - a[0]) * t,
          distM: Math.sqrt(d2)
        };
      }
    }
    return best;
  }

  // Sampling seragam sepanjang rute (setiap stepM meter) dari titik proyeksi terdekat ke depan
  function _sampleRouteAhead(coords, lat, lng, maxDistM, stepM, snapHint){
    if(!coords || coords.length < 2 || typeof haversine !== 'function') return [];
    const snap = snapHint || _snapToRoute(lat, lng, coords);
    if(!snap) return [];
    const out = [];
    let cum = 0;
    let nextTarget = 4.5;
    let prevLat = snap.lat;
    let prevLng = snap.lng;
    if(snap.distM > 5){
      out.push({ lat: prevLat, lng: prevLng, distM: snap.distM });
      nextTarget = stepM;
    }
    for(let i = snap.segIdx + 1; i < coords.length && cum < maxDistM; i++){
      const curLat = coords[i][1], curLng = coords[i][0];
      const segLen = haversine(prevLat, prevLng, curLat, curLng);
      if(segLen > 0.2){
        while(cum + segLen >= nextTarget && nextTarget <= maxDistM){
          const f = (nextTarget - cum) / segLen;
          out.push({
            lat: prevLat + (curLat - prevLat) * f,
            lng: prevLng + (curLng - prevLng) * f,
            distM: nextTarget
          });
          nextTarget += stepM;
        }
        cum += segLen;
        prevLat = curLat;
        prevLng = curLng;
      }
    }
    return out;
  }

  // Klip daftar segmen 3D terhadap bidang depan kamera (z >= zNear) agar proyeksi tidak melompat liar
  function _clipAndProjectPolyline3D(pts3D, w, h, zNear){
    const runs = [];
    let curRun = [];
    function lerp3(a, b, t){
      return {
        right: a.right + (b.right - a.right) * t,
        yCam: a.yCam + (b.yCam - a.yCam) * t,
        zCam: a.zCam + (b.zCam - a.zCam) * t
      };
    }
    for(let i = 0; i < pts3D.length; i++){
      const p = pts3D[i];
      const inP = p.zCam >= zNear;
      if(i === 0){
        if(inP) curRun.push(_cam3DToScreen(p, w, h));
        continue;
      }
      const prev = pts3D[i - 1];
      const inPrev = prev.zCam >= zNear;
      if(inPrev && inP){
        curRun.push(_cam3DToScreen(p, w, h));
      } else if(inPrev && !inP){
        const t = (zNear - prev.zCam) / (p.zCam - prev.zCam);
        curRun.push(_cam3DToScreen(lerp3(prev, p, t), w, h));
        if(curRun.length >= 2) runs.push(curRun);
        curRun = [];
      } else if(!inPrev && inP){
        const t = (zNear - prev.zCam) / (p.zCam - prev.zCam);
        curRun = [_cam3DToScreen(lerp3(prev, p, t), w, h), _cam3DToScreen(p, w, h)];
      }
    }
    if(curRun.length >= 2) runs.push(curRun);
    return runs;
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

  function _drawCompassRibbon(hdg){
    const cCanvas = document.getElementById('arCompassCanvas');
    if(!cCanvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = cCanvas.clientWidth || 260;
    const h = cCanvas.clientHeight || 30;
    const tw = Math.round(w * dpr), th = Math.round(h * dpr);
    if(cCanvas.width !== tw || cCanvas.height !== th){
      cCanvas.width = tw;
      cCanvas.height = th;
    }
    const ctx = cCanvas.getContext('2d');
    if(!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const cx = w * 0.5;
    const ribbonW = Math.max(160, w - 16);
    const left = cx - ribbonW * 0.5;
    const y = 2;
    const pxPerDeg = ribbonW / 90;

    ctx.save();
    ctx.fillStyle = 'rgba(8, 15, 26, 0.58)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(left - 6, y, ribbonW + 12, 21, 10.5);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.rect(left, y, ribbonW, 21);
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
        ctx.fillText(lbl, tx, y + 10.5);
      } else {
        ctx.strokeStyle = 'rgba(148,163,184,0.55)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(tx, y + 6.5);
        ctx.lineTo(tx, y + 14.5);
        ctx.stroke();
      }
    }
    ctx.restore();

    // Penanda tengah kompas
    ctx.save();
    ctx.fillStyle = '#00e676';
    ctx.beginPath();
    ctx.moveTo(cx, y + 22);
    ctx.lineTo(cx - 4, y + 27);
    ctx.lineTo(cx + 4, y + 27);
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

    // 1. Compass Ribbon pada canvas terpisah
    if(window.arMapViewMode === 'geoar'){
      _drawGeoCompassRibbon(_arSmoothHeadingDeg);
    } else if(window.arMapViewMode !== 'spatial'){
      _drawCompassRibbon(_arSmoothHeadingDeg);
    }

    // Pitch efektif untuk proyeksi karpet jalan (minimal 12° menunduk agar jalur selalu terbentang wajar di paruh bawah)
    const groundPitch = Math.max(12, _arSmoothPitchDeg);

    if(window.arMapViewMode === 'geoar'){
      _drawGeoArProjection(ctx, w, h, groundPitch, now);
      return;
    }
    if(window.arMapViewMode === 'spatial'){
      _drawSpatialArProjection(ctx, w, h, groundPitch, now);
      return;
    }

    // 2. Horizon edge ticks halus
    const horizonPt = _projectWorld(
      Math.sin(_arSmoothHeadingDeg * Math.PI / 180) * 120,
      Math.cos(_arSmoothHeadingDeg * Math.PI / 180) * 120,
      1.38,
      _arSmoothHeadingDeg,
      groundPitch,
      w,
      h
    );
    if(horizonPt && horizonPt.y > 110 && horizonPt.y < h - 110){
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

    // 3. Proyeksi Koridor Jalur Rute AR 3D + Near-Plane Clipping + Anti-Lipat Tikungan
    const hasRoute = (typeof routeCoords !== 'undefined' && Array.isArray(routeCoords) && routeCoords.length >= 2);
    if(hasRoute){
      const snap = _snapToRoute(userLat, userLng, routeCoords);
      const originLat = (snap && snap.distM <= 14) ? snap.lat : userLat;
      const originLng = (snap && snap.distM <= 14) ? snap.lng : userLng;
      const cosOrigin = Math.cos(originLat * Math.PI / 180);
      const routePts = _sampleRouteAhead(routeCoords, originLat, originLng, 120, 6, snap);
      if(routePts.length >= 2){
        const laneHalfM = Math.min(1.9, _getArRoadScaleCfg().laneHalfM * 0.62);
        const locs = routePts.map(pt => ({
          n: (pt.lat - originLat) * 111132,
          e: (pt.lng - originLng) * 111320 * cosOrigin
        }));
        const left3D = [];
        const center3D = [];
        const right3D = [];
        for(let i = 0; i < locs.length; i++){
          const prev = locs[Math.max(0, i - 1)];
          const next = locs[Math.min(locs.length - 1, i + 1)];
          const de = next.e - prev.e;
          const dn = next.n - prev.n;
          const len = Math.hypot(de, dn) || 1;
          const re = dn / len;
          const rn = -de / len;
          const cur = locs[i];
          left3D.push(_worldToCam3D(cur.e - re * laneHalfM, cur.n - rn * laneHalfM, 0, _arSmoothHeadingDeg, groundPitch));
          center3D.push(_worldToCam3D(cur.e, cur.n, 0, _arSmoothHeadingDeg, groundPitch));
          right3D.push(_worldToCam3D(cur.e + re * laneHalfM, cur.n + rn * laneHalfM, 0, _arSmoothHeadingDeg, groundPitch));
        }

        const zNear = 3.5;
        function lerpC3(a, b, t){
          return {
            right: a.right + (b.right - a.right) * t,
            yCam: a.yCam + (b.yCam - a.yCam) * t,
            zCam: Math.max(2.4, a.zCam + (b.zCam - a.zCam) * t)
          };
        }
        const laneRuns = [];
        let curL = [], curC = [], curR = [];
        for(let i = 0; i < center3D.length; i++){
          const c = center3D[i];
          const inC = c.zCam >= zNear;
          if(i === 0){
            if(inC){
              curL.push(_cam3DToScreen({ ...left3D[0], zCam: Math.max(2.4, left3D[0].zCam) }, w, h));
              curC.push(_cam3DToScreen(c, w, h));
              curR.push(_cam3DToScreen({ ...right3D[0], zCam: Math.max(2.4, right3D[0].zCam) }, w, h));
            }
            continue;
          }
          const cPrev = center3D[i - 1];
          const inPrev = cPrev.zCam >= zNear;
          if(inPrev && inC){
            curL.push(_cam3DToScreen({ ...left3D[i], zCam: Math.max(2.4, left3D[i].zCam) }, w, h));
            curC.push(_cam3DToScreen(c, w, h));
            curR.push(_cam3DToScreen({ ...right3D[i], zCam: Math.max(2.4, right3D[i].zCam) }, w, h));
          } else if(inPrev && !inC){
            const t = (zNear - cPrev.zCam) / (c.zCam - cPrev.zCam);
            curL.push(_cam3DToScreen(lerpC3(left3D[i - 1], left3D[i], t), w, h));
            curC.push(_cam3DToScreen(lerpC3(cPrev, c, t), w, h));
            curR.push(_cam3DToScreen(lerpC3(right3D[i - 1], right3D[i], t), w, h));
            if(curC.length >= 2) laneRuns.push({ left: curL, center: curC, right: curR });
            curL = []; curC = []; curR = [];
          } else if(!inPrev && inC){
            const t = (zNear - cPrev.zCam) / (c.zCam - cPrev.zCam);
            curL = [
              _cam3DToScreen(lerpC3(left3D[i - 1], left3D[i], t), w, h),
              _cam3DToScreen({ ...left3D[i], zCam: Math.max(2.4, left3D[i].zCam) }, w, h)
            ];
            curC = [
              _cam3DToScreen(lerpC3(cPrev, c, t), w, h),
              _cam3DToScreen(c, w, h)
            ];
            curR = [
              _cam3DToScreen(lerpC3(right3D[i - 1], right3D[i], t), w, h),
              _cam3DToScreen({ ...right3D[i], zCam: Math.max(2.4, right3D[i].zCam) }, w, h)
            ];
          }
        }
        if(curC.length >= 2) laneRuns.push({ left: curL, center: curC, right: curR });

        for(let r = 0; r < laneRuns.length; r++){
          const { left: lRun, center: run, right: rRun } = laneRuns[r];
          if(run.length < 2) continue;

          // 1) Karpet koridor lajur jalan 3D per segmen (mencegah blok hijau terlipat saat belok tajam)
          ctx.save();
          ctx.fillStyle = 'rgba(0, 230, 118, 0.16)';
          for(let i = 0; i < run.length - 1; i++){
            const l0 = lRun[i], r0 = rRun[i], l1 = lRun[i + 1], r1 = rRun[i + 1];
            if(r0.x <= l0.x + 2 || r1.x <= l1.x + 2) continue;
            if(Math.max(Math.abs(l0.x), Math.abs(r0.x), Math.abs(l1.x), Math.abs(r1.x)) > w * 2.2) continue;
            ctx.beginPath();
            ctx.moveTo(l0.x, l0.y);
            ctx.lineTo(l1.x, l1.y);
            ctx.lineTo(r1.x, r1.y);
            ctx.lineTo(r0.x, r0.y);
            ctx.closePath();
            ctx.fill();
          }

          // 2) Rel tepi kiri & kanan lajur jalan
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.strokeStyle = 'rgba(0, 230, 118, 0.78)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          let startedL = false;
          for(let i = 0; i < lRun.length; i++){
            if(Math.abs(lRun[i].x) > w * 2){ startedL = false; continue; }
            if(!startedL){ ctx.moveTo(lRun[i].x, lRun[i].y); startedL = true; }
            else ctx.lineTo(lRun[i].x, lRun[i].y);
          }
          ctx.stroke();

          ctx.beginPath();
          let startedR = false;
          for(let i = 0; i < rRun.length; i++){
            if(Math.abs(rRun[i].x) > w * 2){ startedR = false; continue; }
            if(!startedR){ ctx.moveTo(rRun[i].x, rRun[i].y); startedR = true; }
            else ctx.lineTo(rRun[i].x, rRun[i].y);
          }
          ctx.stroke();

          // 3) Garis tengah rute bercahaya
          ctx.beginPath();
          ctx.moveTo(run[0].x, run[0].y);
          for(let i = 1; i < run.length; i++) ctx.lineTo(run[i].x, run[i].y);
          ctx.strokeStyle = 'rgba(0, 230, 118, 0.34)';
          ctx.lineWidth = 6.5;
          ctx.stroke();
          ctx.strokeStyle = 'rgba(167, 243, 208, 0.92)';
          ctx.lineWidth = 2.4;
          ctx.stroke();
          ctx.restore();

          // 4) Chevron arah berkedip halus di sepanjang pita jalan
          const pulseIdx = Math.floor(((now % 1200) / 1200) * run.length);
          for(let i = 1; i < run.length - 1; i += 2){
            const p = run[i];
            if(p.y < 145 || p.y > h - 85 || p.x < 12 || p.x > w - 12) continue;
            const pNext = run[i + 1];
            const ang = Math.atan2(pNext.y - p.y, pNext.x - p.x);
            const sz = Math.max(5.5, 9.5 * p.scale);
            const active = (i === pulseIdx || i === (pulseIdx + 1) % run.length);

            ctx.save();
            ctx.translate(p.x, p.y);
            ctx.rotate(ang);
            ctx.beginPath();
            ctx.moveTo(-sz * 0.55, -sz * 0.72);
            ctx.lineTo(sz * 0.55, 0);
            ctx.lineTo(-sz * 0.55, sz * 0.72);
            ctx.strokeStyle = active ? '#ffffff' : 'rgba(167, 243, 208, 0.88)';
            ctx.lineWidth = active ? 2.6 : 1.8;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.stroke();
            ctx.restore();
          }
        }
      }
    }

    // 4. Beacon Belokan Berikutnya (ikon manuver konsisten, tidak bertabrakan dengan arah panah)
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

          if(Math.abs(diff) <= 32){
            const loc = _geoToLocalM(mLat, mLng);
            const gnd = _projectWorld(loc.e, loc.n, 0, _arSmoothHeadingDeg, groundPitch, w, h);
            const air = _projectWorld(loc.e, loc.n, 2.8, _arSmoothHeadingDeg, groundPitch, w, h);
            if(gnd && air){
              const cx = Math.max(76, Math.min(w - 76, air.x));
              const cy = Math.max(170, Math.min(h - 140, air.y));
              ctx.save();
              ctx.strokeStyle = 'rgba(0, 230, 118, 0.72)';
              ctx.setLineDash([4, 4]);
              ctx.lineWidth = 1.6;
              ctx.beginPath();
              ctx.moveTo(cx, cy + 18);
              ctx.lineTo(Math.max(40, Math.min(w - 40, gnd.x)), Math.min(h - 90, gnd.y));
              ctx.stroke();
              ctx.restore();
              _drawRoundedPill(ctx, cx, cy, `${ico} ${capAct}`, _fmtDist(dTurn), '#00e676', 'rgba(6, 24, 18, 0.88)');
            }
          } else {
            // Di luar sudut pandang kamera: tampilkan ikon manuver asli + posisi relatif titik belok di sublabel
            const isLeft = diff < 0;
            const ex = isLeft ? 84 : (w - 84);
            const ey = h * 0.48;
            const degAbs = Math.abs(Math.round(diff));
            _drawRoundedPill(
              ctx,
              ex,
              ey,
              `${ico} ${capAct}`,
              `${_fmtDist(dTurn)} · ${degAbs}° ${isLeft ? 'kiri' : 'kanan'}`,
              '#00e676',
              'rgba(6, 24, 18, 0.88)'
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
          const proj = _projectWorld(loc.e, loc.n, 3.6, _arSmoothHeadingDeg, groundPitch, w, h);
          if(!proj || proj.x < 45 || proj.x > w - 45 || proj.y < 145 || proj.y > h - 135) continue;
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
          const proj = _projectWorld(loc.e, loc.n, 1.8, _arSmoothHeadingDeg, groundPitch, w, h);
          if(!proj || proj.x < 45 || proj.x > w - 45 || proj.y < 145 || proj.y > h - 130) continue;
          _drawRoundedPill(ctx, proj.x, proj.y, `${meta.icon} ${meta.label}`, _fmtDist(item.distM), meta.color || '#ffb74d', 'rgba(30, 16, 10, 0.86)');
        }
      }
    }catch(_){}

    // 7. Beacon Teman Konvoi & Titik Kumpul (dalam jangkauan 5 km)
    try{
      if(typeof window.getArKonvoiTargets === 'function' && typeof haversine === 'function'){
        const kt = window.getArKonvoiTargets();
        if(kt && kt.active){
          const members = (kt.members || [])
            .map(m => ({ ...m, distM: haversine(userLat, userLng, m.lat, m.lng) }))
            .filter(m => m.distM <= 5000)
            .sort((a, b) => a.distM - b.distM)
            .slice(0, 6);

          let edgeLeftSlot = 0;
          let edgeRightSlot = 0;
          for(let i = 0; i < members.length; i++){
            const m = members[i];
            const brg = (typeof mvBearingDeg === 'function') ? mvBearingDeg(userLat, userLng, m.lat, m.lng) : _arSmoothHeadingDeg;
            const diff = _angDiff(brg, _arSmoothHeadingDeg);
            const isLowSoc = (m.soc != null && m.soc <= 20);
            const accent = isLowSoc ? '#ff5252' : '#38bdf8';
            const bg = isLowSoc ? 'rgba(42, 12, 16, 0.88)' : 'rgba(6, 22, 36, 0.86)';
            const subInfo = `${_fmtDist(m.distM)}${m.spd != null ? ` · ${m.spd} km/j` : ''}${m.soc != null ? ` · ${m.soc}%` : ''}`;

            if(Math.abs(diff) <= 32){
              const loc = _geoToLocalM(m.lat, m.lng);
              const gnd = _projectWorld(loc.e, loc.n, 0, _arSmoothHeadingDeg, groundPitch, w, h);
              const air = _projectWorld(loc.e, loc.n, 2.6, _arSmoothHeadingDeg, groundPitch, w, h);
              if(air){
                const cx = Math.max(72, Math.min(w - 72, air.x));
                const cy = Math.max(175, Math.min(h - 140, air.y));
                if(gnd){
                  ctx.save();
                  ctx.strokeStyle = isLowSoc ? 'rgba(255, 82, 82, 0.72)' : 'rgba(56, 189, 248, 0.68)';
                  ctx.setLineDash([3, 3]);
                  ctx.lineWidth = 1.5;
                  ctx.beginPath();
                  ctx.moveTo(cx, cy + 18);
                  ctx.lineTo(Math.max(36, Math.min(w - 36, gnd.x)), Math.min(h - 90, gnd.y));
                  ctx.stroke();
                  ctx.restore();
                }
                _drawRoundedPill(ctx, cx, cy, `👥 ${m.name}`, subInfo, accent, bg);
              }
            } else {
              const isLeft = diff < 0;
              const slot = isLeft ? edgeLeftSlot++ : edgeRightSlot++;
              if(slot < 2){
                const ex = isLeft ? 78 : (w - 78);
                const ey = h * 0.33 + slot * 44;
                const arrow = isLeft ? `◀ ${m.name}` : `${m.name} ▶`;
                _drawRoundedPill(ctx, ex, ey, arrow, `${_fmtDist(m.distM)}${m.soc != null ? ` · ${m.soc}%` : ''}`, accent, bg);
              }
            }
          }

          if(kt.kumpul){
            const dk = haversine(userLat, userLng, kt.kumpul.lat, kt.kumpul.lng);
            if(dk <= 10000){
              const brgK = (typeof mvBearingDeg === 'function') ? mvBearingDeg(userLat, userLng, kt.kumpul.lat, kt.kumpul.lng) : _arSmoothHeadingDeg;
              const diffK = _angDiff(brgK, _arSmoothHeadingDeg);
              if(Math.abs(diffK) <= 32){
                const locK = _geoToLocalM(kt.kumpul.lat, kt.kumpul.lng);
                const gndK = _projectWorld(locK.e, locK.n, 0, _arSmoothHeadingDeg, groundPitch, w, h);
                const airK = _projectWorld(locK.e, locK.n, 3.2, _arSmoothHeadingDeg, groundPitch, w, h);
                if(airK){
                  const cx = Math.max(76, Math.min(w - 76, airK.x));
                  const cy = Math.max(165, Math.min(h - 140, airK.y));
                  if(gndK){
                    ctx.save();
                    ctx.strokeStyle = 'rgba(245, 158, 11, 0.78)';
                    ctx.setLineDash([4, 3]);
                    ctx.lineWidth = 1.6;
                    ctx.beginPath();
                    ctx.moveTo(cx, cy + 18);
                    ctx.lineTo(Math.max(36, Math.min(w - 36, gndK.x)), Math.min(h - 90, gndK.y));
                    ctx.stroke();
                    ctx.restore();
                  }
                  _drawRoundedPill(ctx, cx, cy, `📍 ${kt.kumpul.label}`, _fmtDist(dk), '#f59e0b', 'rgba(34, 22, 6, 0.88)');
                }
              } else {
                const isLeft = diffK < 0;
                const ex = isLeft ? 78 : (w - 78);
                const ey = h * 0.42;
                _drawRoundedPill(ctx, ex, ey, isLeft ? '◀ 📍 Kumpul' : '📍 Kumpul ▶', _fmtDist(dk), '#f59e0b', 'rgba(34, 22, 6, 0.88)');
              }
            }
          }
        }
      }
    }catch(_){}
  }

  // ── SPATIAL AR PROJECTION (Wireframe jalan putih + pita rute cyan bercahaya + origin halo) ──
  let _spRoadCache = [];
  let _spRoadCacheTs = 0;

  function _refreshSpatialRoads(now){
    if(now - _spRoadCacheTs < 480) return;
    _spRoadCacheTs = now;
    const out = [];
    try{
      if(typeof mapInstance === 'undefined' || !mapInstance || typeof mapInstance.queryRenderedFeatures !== 'function') return;
      const style = typeof mapInstance.getStyle === 'function' ? mapInstance.getStyle() : null;
      const layers = (style && Array.isArray(style.layers)) ? style.layers : [];
      const roadLayers = [];
      for(let i = 0; i < layers.length; i++){
        const lyr = layers[i];
        if(!lyr || !lyr.id || lyr.type !== 'line') continue;
        const id = lyr.id;
        if(/route|rail|water|boundar|admin|casing/.test(id)) continue;
        const sl = String(lyr['source-layer'] || '');
        if(sl === 'transportation' || sl === 'roads' || /(^|_)(road|highway|street|primary|secondary|tertiary|minor|service|trunk|motorway)/.test(id)){
          roadLayers.push(id);
        }
      }
      if(!roadLayers.length){ _spRoadCache = []; return; }
      const feats = mapInstance.queryRenderedFeatures({ layers: roadLayers }) || [];
      const seen = new Set();
      for(let i = 0; i < feats.length && out.length < 44; i++){
        const g = feats[i] && feats[i].geometry;
        if(!g || !g.coordinates) continue;
        const parts = g.type === 'MultiLineString' ? g.coordinates : (g.type === 'LineString' ? [g.coordinates] : []);
        for(let p = 0; p < parts.length && out.length < 44; p++){
          const coords = parts[p];
          if(!Array.isArray(coords) || coords.length < 2) continue;
          const key = coords[0][0].toFixed(5) + ',' + coords[0][1].toFixed(5) + ':' + coords.length;
          if(seen.has(key)) continue;
          seen.add(key);
          out.push(coords);
        }
      }
      _spRoadCache = out;
    }catch(_){
      _spRoadCache = [];
    }
  }

  function _drawSpatialArrowhead(ctx, tip, prev, sz){
    const ang = Math.atan2(tip.y - prev.y, tip.x - prev.x);
    ctx.save();
    ctx.translate(tip.x, tip.y);
    ctx.rotate(ang);
    ctx.shadowColor = 'rgba(56, 189, 248, 0.95)';
    ctx.shadowBlur = 16;
    ctx.beginPath();
    ctx.moveTo(sz * 1.15, 0);
    ctx.lineTo(-sz * 0.72, -sz * 0.68);
    ctx.lineTo(-sz * 0.36, 0);
    ctx.lineTo(-sz * 0.72, sz * 0.68);
    ctx.closePath();
    ctx.fillStyle = '#e0f2fe';
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();
  }

  function _drawSpatialOriginHalo(ctx, ox, oy){
    // Soft headlight fan cone radiating forward from rider origin
    ctx.save();
    const fanGrad = ctx.createRadialGradient(ox, oy, 8, ox, oy - 75, 195);
    fanGrad.addColorStop(0, 'rgba(186, 230, 253, 0.38)');
    fanGrad.addColorStop(0.45, 'rgba(56, 189, 248, 0.16)');
    fanGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
    ctx.fillStyle = fanGrad;
    ctx.beginPath();
    ctx.moveTo(ox - 16, oy + 6);
    ctx.lineTo(ox - 155, oy - 210);
    ctx.lineTo(ox + 155, oy - 210);
    ctx.lineTo(ox + 16, oy + 6);
    ctx.closePath();
    ctx.fill();

    // Glowing perspective circular halo ring
    ctx.beginPath();
    ctx.ellipse(ox, oy, 40, 17, 0, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(224, 242, 254, 0.85)';
    ctx.lineWidth = 1.8;
    ctx.shadowColor = 'rgba(56, 189, 248, 0.9)';
    ctx.shadowBlur = 14;
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(ox, oy, 26, 11, 0, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.45)';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    // Crisp white navigation triangle at bottom-center
    ctx.shadowColor = 'rgba(56, 189, 248, 1)';
    ctx.shadowBlur = 18;
    ctx.beginPath();
    ctx.moveTo(ox, oy - 30);
    ctx.lineTo(ox - 19, oy + 11);
    ctx.lineTo(ox, oy + 3);
    ctx.lineTo(ox + 19, oy + 11);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = '#bae6fd';
    ctx.stroke();
    ctx.restore();
  }

  function _drawSpatialArProjection(ctx, w, h, groundPitch, now){
    const projPitch = Math.max(17, Math.min(34, groundPitch + 4));
    const hasGps = (typeof userLat === 'number' && typeof userLng === 'number');
    const hasRoute = hasGps && (typeof routeCoords !== 'undefined' && Array.isArray(routeCoords) && routeCoords.length >= 2);
    const ox = w * 0.5;
    const oy = h * 0.785;

    // 1) Wireframe jalan putih di atas aspal (dari data vector peta aktif + garis curb fallback)
    if(hasGps){
      _refreshSpatialRoads(now);
      const cosL = Math.cos(userLat * Math.PI / 180);
      if(_spRoadCache.length){
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for(let i = 0; i < _spRoadCache.length; i++){
          const line = _spRoadCache[i];
          const pts3D = [];
          for(let j = 0; j < line.length; j++){
            const lng = line[j][0], lat = line[j][1];
            const eM = (lng - userLng) * 111320 * cosL;
            const nM = (lat - userLat) * 111132;
            if(Math.abs(eM) > 120 || Math.abs(nM) > 120) continue;
            pts3D.push(_worldToCam3D(eM, nM, 0, _arSmoothHeadingDeg, projPitch));
          }
          if(pts3D.length < 2) continue;
          const runs = _clipAndProjectPolyline3D(pts3D, w, h, 3.0);
          for(let r = 0; r < runs.length; r++){
            const run = runs[r];
            ctx.beginPath();
            ctx.moveTo(run[0].x, run[0].y);
            for(let k = 1; k < run.length; k++) ctx.lineTo(run[k].x, run[k].y);
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
            ctx.lineWidth = 4.2;
            ctx.stroke();
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.68)';
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
        }
        ctx.restore();
      } else {
        // Fallback curb wireframe elegan agar perspektif jalan selalu terasa menempel di aspal
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
        ctx.lineWidth = 1.5;
        const hr = _arSmoothHeadingDeg * Math.PI / 180;
        const fe = Math.sin(hr), fn = Math.cos(hr);
        const re = Math.cos(hr), rn = -Math.sin(hr);
        const offsets = [-6.2, -3.4, 3.4, 6.2];
        for(let i = 0; i < offsets.length; i++){
          const off = offsets[i];
          const p0 = _projectWorld(fe * 5 + re * off, fn * 5 + rn * off, 0, _arSmoothHeadingDeg, projPitch, w, h);
          const p1 = _projectWorld(fe * 48 + re * off, fn * 48 + rn * off, 0, _arSmoothHeadingDeg, projPitch, w, h);
          if(p0 && p1){
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();
          }
        }
        // Cross-street hint near upcoming maneuver horizon
        const cl0 = _projectWorld(fe * 26 - re * 16, fn * 26 - rn * 16, 0, _arSmoothHeadingDeg, projPitch, w, h);
        const cl1 = _projectWorld(fe * 26 + re * 16, fn * 26 + rn * 16, 0, _arSmoothHeadingDeg, projPitch, w, h);
        if(cl0 && cl1){
          ctx.beginPath();
          ctx.moveTo(cl0.x, cl0.y);
          ctx.lineTo(cl1.x, cl1.y);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 2) Pita rute elektrik cyan bercahaya + ujung panah melengkung
    if(hasRoute){
      const snap = _snapToRoute(userLat, userLng, routeCoords);
      const originLat = (snap && snap.distM <= 14) ? snap.lat : userLat;
      const originLng = (snap && snap.distM <= 14) ? snap.lng : userLng;
      const cosOrigin = Math.cos(originLat * Math.PI / 180);
      const routePts = _sampleRouteAhead(routeCoords, originLat, originLng, 88, 4.0, snap);
      if(routePts.length >= 2){
        const laneHalfM = 1.42;
        const locs = routePts.map(pt => ({
          n: (pt.lat - originLat) * 111132,
          e: (pt.lng - originLng) * 111320 * cosOrigin
        }));
        const left3D = [], center3D = [], right3D = [];
        for(let i = 0; i < locs.length; i++){
          const prev = locs[Math.max(0, i - 1)];
          const next = locs[Math.min(locs.length - 1, i + 1)];
          const de = next.e - prev.e;
          const dn = next.n - prev.n;
          const len = Math.hypot(de, dn) || 1;
          const re = dn / len, rn = -de / len;
          const cur = locs[i];
          left3D.push(_worldToCam3D(cur.e - re * laneHalfM, cur.n - rn * laneHalfM, 0, _arSmoothHeadingDeg, projPitch));
          center3D.push(_worldToCam3D(cur.e, cur.n, 0, _arSmoothHeadingDeg, projPitch));
          right3D.push(_worldToCam3D(cur.e + re * laneHalfM, cur.n + rn * laneHalfM, 0, _arSmoothHeadingDeg, projPitch));
        }

        const zNear = 2.8;
        const lerpC3 = (a, b, t) => ({
          right: a.right + (b.right - a.right) * t,
          yCam: a.yCam + (b.yCam - a.yCam) * t,
          zCam: Math.max(2.2, a.zCam + (b.zCam - a.zCam) * t)
        });
        const lRun = [], cRun = [], rRun = [];
        for(let i = 0; i < center3D.length; i++){
          const c = center3D[i];
          if(c.zCam >= zNear){
            lRun.push(_cam3DToScreen({ ...left3D[i], zCam: Math.max(2.2, left3D[i].zCam) }, w, h));
            cRun.push(_cam3DToScreen(c, w, h));
            rRun.push(_cam3DToScreen({ ...right3D[i], zCam: Math.max(2.2, right3D[i].zCam) }, w, h));
          } else if(i > 0 && center3D[i - 1].zCam >= zNear){
            const t = (zNear - center3D[i - 1].zCam) / (c.zCam - center3D[i - 1].zCam);
            lRun.push(_cam3DToScreen(lerpC3(left3D[i - 1], left3D[i], t), w, h));
            cRun.push(_cam3DToScreen(lerpC3(center3D[i - 1], c, t), w, h));
            rRun.push(_cam3DToScreen(lerpC3(right3D[i - 1], right3D[i], t), w, h));
            break;
          }
        }

        if(cRun.length >= 2){
          ctx.save();
          // Outer soft neon cyan glow ribbon
          ctx.shadowColor = 'rgba(14, 165, 233, 0.85)';
          ctx.shadowBlur = 18;
          const grad = ctx.createLinearGradient(0, h * 0.82, 0, Math.min(cRun[cRun.length - 1].y, h * 0.36));
          grad.addColorStop(0, 'rgba(56, 189, 248, 0.72)');
          grad.addColorStop(0.55, 'rgba(14, 165, 233, 0.56)');
          grad.addColorStop(1, 'rgba(125, 211, 252, 0.68)');
          ctx.fillStyle = grad;
          for(let i = 0; i < cRun.length - 1; i++){
            const l0 = lRun[i], r0 = rRun[i], l1 = lRun[i + 1], r1 = rRun[i + 1];
            if(Math.max(Math.abs(l0.x), Math.abs(r0.x), Math.abs(l1.x), Math.abs(r1.x)) > w * 2.2) continue;
            ctx.beginPath();
            ctx.moveTo(l0.x, l0.y);
            ctx.lineTo(l1.x, l1.y);
            ctx.lineTo(r1.x, r1.y);
            ctx.lineTo(r0.x, r0.y);
            ctx.closePath();
            ctx.fill();
          }

          // Crisp bright ice-white outer rims
          ctx.shadowBlur = 8;
          ctx.shadowColor = 'rgba(186, 230, 253, 0.9)';
          ctx.strokeStyle = 'rgba(224, 242, 254, 0.94)';
          ctx.lineWidth = 2.0;
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(lRun[0].x, lRun[0].y);
          for(let i = 1; i < lRun.length; i++) ctx.lineTo(lRun[i].x, lRun[i].y);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(rRun[0].x, rRun[0].y);
          for(let i = 1; i < rRun.length; i++) ctx.lineTo(rRun[i].x, rRun[i].y);
          ctx.stroke();

          // Animated light wave gliding forward along center path
          const wavePos = ((now % 1350) / 1350) * (cRun.length - 1);
          for(let i = 0; i < cRun.length - 1; i++){
            const d = Math.abs(i - wavePos);
            if(d > 2.2) continue;
            const alpha = Math.max(0, 1 - d / 2.2) * 0.92;
            const p = cRun[i], pn = cRun[i + 1];
            const ang = Math.atan2(pn.y - p.y, pn.x - p.x);
            const sz = Math.max(6, 12 * p.scale);
            ctx.save();
            ctx.translate(p.x, p.y);
            ctx.rotate(ang);
            ctx.beginPath();
            ctx.moveTo(-sz * 0.5, -sz * 0.65);
            ctx.lineTo(sz * 0.55, 0);
            ctx.lineTo(-sz * 0.5, sz * 0.65);
            ctx.strokeStyle = `rgba(255, 255, 255, ${alpha.toFixed(2)})`;
            ctx.lineWidth = 2.4;
            ctx.stroke();
            ctx.restore();
          }
          ctx.restore();

          // Glowing arrowhead at the end of visible path
          const tipIdx = cRun.length - 1;
          const prevIdx = Math.max(0, tipIdx - 1);
          _drawSpatialArrowhead(ctx, cRun[tipIdx], cRun[prevIdx], Math.max(11, Math.min(20, 17 * cRun[tipIdx].scale)));
        }
      }
    } else {
      // Free-ride preview ribbon pointing forward from rider halo so AR camera looks alive before picking a route
      const topY = h * 0.48;
      ctx.save();
      const grad = ctx.createLinearGradient(ox, oy, ox, topY);
      grad.addColorStop(0, 'rgba(56, 189, 248, 0.56)');
      grad.addColorStop(0.65, 'rgba(14, 165, 233, 0.34)');
      grad.addColorStop(1, 'rgba(125, 211, 252, 0.14)');
      ctx.fillStyle = grad;
      ctx.shadowColor = 'rgba(14, 165, 233, 0.65)';
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.moveTo(ox - 24, oy - 4);
      ctx.lineTo(ox - 8, topY + 12);
      ctx.lineTo(ox + 8, topY + 12);
      ctx.lineTo(ox + 24, oy - 4);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = 'rgba(224, 242, 254, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(ox - 24, oy - 4);
      ctx.lineTo(ox - 8, topY + 12);
      ctx.moveTo(ox + 24, oy - 4);
      ctx.lineTo(ox + 8, topY + 12);
      ctx.stroke();

      // Animated subtle pulse arrow gliding up the preview lane
      const t = (now % 1600) / 1600;
      const py = oy - 16 - t * (oy - topY - 34);
      const sz = 11 - t * 4;
      ctx.strokeStyle = `rgba(255, 255, 255, ${(1 - t) * 0.85})`;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(ox - sz, py + sz * 0.55);
      ctx.lineTo(ox, py - sz * 0.45);
      ctx.lineTo(ox + sz, py + sz * 0.55);
      ctx.stroke();
      ctx.restore();
    }

    // 3) Rider origin headlight fan + circular halo + white chevron
    _drawSpatialOriginHalo(ctx, ox, oy);
  }

  // ── MODE GeoAR (ala Pokemon GO / Live View: kompas penggaris atas, chevron 3D mint, pin tujuan pink) ──
  function _getActiveDestPoint(){
    try{
      if(typeof routeCoords !== 'undefined' && Array.isArray(routeCoords) && routeCoords.length >= 2){
        const last = routeCoords[routeCoords.length - 1];
        if(last && last.length >= 2 && Number.isFinite(Number(last[0])) && Number.isFinite(Number(last[1]))){
          return {
            lng: Number(last[0]),
            lat: Number(last[1]),
            label: (typeof destLabel === 'string' && destLabel.trim()) ? destLabel.trim() : 'Tujuan'
          };
        }
      }
      if(typeof destLatLng !== 'undefined' && destLatLng && Number.isFinite(Number(destLatLng.lat)) && Number.isFinite(Number(destLatLng.lng))){
        return {
          lng: Number(destLatLng.lng),
          lat: Number(destLatLng.lat),
          label: (typeof destLabel === 'string' && destLabel.trim()) ? destLabel.trim() : 'Tujuan'
        };
      }
    }catch(_){}
    return null;
  }

  function _drawGeoCompassRibbon(hdg){
    const cCanvas = document.getElementById('arCompassCanvas');
    if(!cCanvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = cCanvas.clientWidth || 280;
    const h = cCanvas.clientHeight || 46;
    const tw = Math.round(w * dpr), th = Math.round(h * dpr);
    if(cCanvas.width !== tw || cCanvas.height !== th){
      cCanvas.width = tw;
      cCanvas.height = th;
    }
    const ctx = cCanvas.getContext('2d');
    if(!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const cx = w * 0.5;
    const spanDeg = 100;
    const pxPerDeg = (w - 20) / spanDeg;
    const tickY = 24;

    ctx.save();
    // Fade left & right edges cleanly via alpha calculation
    const startDeg = Math.floor((hdg - 55) / 5) * 5;
    const endDeg = Math.ceil((hdg + 55) / 5) * 5;
    const cardinals = { 0:'U', 45:'TL', 90:'T', 135:'TG', 180:'S', 225:'BD', 270:'B', 315:'BL' };

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for(let d = startDeg; d <= endDeg; d += 5){
      const nd = _normDeg(d);
      const diff = _angDiff(nd, hdg);
      const tx = cx + diff * pxPerDeg;
      if(tx < 8 || tx > w - 8) continue;
      const edgeFade = Math.max(0, Math.min(1, 1 - Math.abs(diff) / 52));
      const lbl = cardinals[nd];
      // Clear center zone slightly for the bright degree readout
      const centerMask = (Math.abs(diff) < 12) ? 0.16 : 1;
      const alpha = edgeFade * centerMask;

      if(lbl){
        ctx.font = '800 11.5px -apple-system,BlinkMacSystemFont,sans-serif';
        ctx.shadowColor = 'rgba(0,0,0,0.85)';
        ctx.shadowBlur = 4;
        ctx.fillStyle = `rgba(255,255,255,${(alpha * 0.96).toFixed(2)})`;
        ctx.fillText(lbl, tx, tickY);
        ctx.shadowBlur = 0;
      } else if(nd % 15 === 0){
        ctx.strokeStyle = `rgba(255,255,255,${(alpha * 0.72).toFixed(2)})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(tx, tickY - 4);
        ctx.lineTo(tx, tickY + 4);
        ctx.stroke();
      } else {
        ctx.strokeStyle = `rgba(255,255,255,${(alpha * 0.44).toFixed(2)})`;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(tx, tickY - 2);
        ctx.lineTo(tx, tickY + 2);
        ctx.stroke();
      }
    }

    // Destination pink dot along compass ruler
    const dest = _getActiveDestPoint();
    if(dest && typeof userLat === 'number' && typeof userLng === 'number' && typeof mvBearingDeg === 'function'){
      const dBrg = mvBearingDeg(userLat, userLng, dest.lat, dest.lng);
      const dDiff = Math.max(-46, Math.min(46, _angDiff(dBrg, hdg)));
      const dx = cx + dDiff * pxPerDeg;
      ctx.beginPath();
      ctx.arc(dx, tickY + 12.5, 4.0, 0, Math.PI * 2);
      ctx.fillStyle = '#ff4d8d';
      ctx.shadowColor = 'rgba(255,77,141,0.9)';
      ctx.shadowBlur = 8;
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    // Center bright mint degree readout + upward chevron indicator
    const degTxt = Math.round(_normDeg(hdg)) + '°';
    ctx.font = '800 13.5px -apple-system,BlinkMacSystemFont,sans-serif';
    ctx.fillStyle = '#4ef0b8';
    ctx.shadowColor = 'rgba(0,0,0,0.88)';
    ctx.shadowBlur = 6;
    ctx.fillText(degTxt, cx, 11);
    ctx.shadowBlur = 0;

    ctx.strokeStyle = '#4ef0b8';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - 6, tickY + 14.5);
    ctx.lineTo(cx, tickY + 9.5);
    ctx.lineTo(cx + 6, tickY + 14.5);
    ctx.stroke();
    ctx.restore();
  }

  function _syncGeoArDom(isNavigating, spd, soc){
    if(window.arMapViewMode !== 'geoar') return;
    const instrEl = document.getElementById('arGeoInstr');
    const remEl = document.getElementById('arGeoRem');
    const metaEl = document.getElementById('arGeoMeta');
    const destEl = document.getElementById('arGeoDest');
    const endLbl = document.getElementById('arGeoEndLbl');
    const primLbl = document.getElementById('arGeoPrimLbl');

    const acc = (typeof userAcc !== 'undefined' && Number.isFinite(Number(userAcc))) ? Math.round(Number(userAcc)) : null;
    const accTxt = acc ? `GPS ±${acc} m` : 'GPS aktif';
    const hasRoute = (typeof routeCoords !== 'undefined' && Array.isArray(routeCoords) && routeCoords.length >= 2);
    const destName = (typeof destLabel === 'string' && destLabel.trim()) ? destLabel.trim() : 'Tujuan';

    if(isNavigating){
      const idx = Math.max(0, Math.min(routeSteps.length - 1, Number(typeof currentStepIdx !== 'undefined' ? currentStepIdx : 0)));
      const step = routeSteps[idx];
      const act = (typeof maneuverActionID === 'function') ? maneuverActionID(step) : 'Lurus terus';
      const capAct = act.charAt(0).toUpperCase() + act.slice(1);
      const stName = (step && step.name && step.name.trim()) ? ` ke ${step.name.trim()}` : '';
      if(instrEl) instrEl.textContent = `${capAct}${stName}`;
      const remDist = (typeof calcRemainingDist === 'function') ? calcRemainingDist() : null;
      if(remEl) remEl.textContent = remDist != null ? `${_fmtDist(remDist)} lagi` : 'Dalam perjalanan';
      const etaTxt = (typeof lastEtaSec !== 'undefined' && Number(lastEtaSec) > 0) ? `±${_fmtEta(lastEtaSec)}` : 'Menghitung';
      if(metaEl) metaEl.textContent = `${etaTxt} · ${accTxt}`;
      if(destEl) destEl.textContent = destName;
      if(endLbl) endLbl.textContent = 'Akhiri';
      if(primLbl) primLbl.textContent = 'Lanjut';
    } else if(hasRoute){
      if(instrEl) instrEl.textContent = `Rute siap ke ${destName}`;
      const remDist = (typeof calcRemainingDist === 'function') ? calcRemainingDist() : null;
      if(remEl) remEl.textContent = remDist != null ? `${_fmtDist(remDist)}` : 'Rute Siap';
      const etaTxt = (typeof lastEtaSec !== 'undefined' && Number(lastEtaSec) > 0) ? `±${_fmtEta(lastEtaSec)}` : 'Ketuk Lanjut';
      if(metaEl) metaEl.textContent = `${etaTxt} · ${accTxt}`;
      if(destEl) destEl.textContent = destName;
      if(endLbl) endLbl.textContent = 'Tutup';
      if(primLbl) primLbl.textContent = 'Mulai';
    } else {
      const road = (typeof _currentRoadName === 'string' && _currentRoadName.trim()) ? _currentRoadName.trim() : '';
      if(instrEl) instrEl.textContent = road ? `Jelajah · ${road}` : 'Arahkan kamera ke depan jalan';
      if(remEl) remEl.textContent = `${spd} km/j`;
      const socTxt = (soc != null && Number.isFinite(Number(soc))) ? `Baterai ${Math.round(Number(soc))}%` : 'Siap AR';
      if(metaEl) metaEl.textContent = `${socTxt} · ${accTxt}`;
      if(destEl) destEl.textContent = 'Ketuk Lanjut untuk cari tujuan';
      if(endLbl) endLbl.textContent = 'Tutup';
      if(primLbl) primLbl.textContent = 'Cari';
    }
  }

  window.arGeoEndAction = function(){
    const isNavigating = (typeof navActive !== 'undefined' && !!navActive);
    if(isNavigating && typeof stopNavigation === 'function'){
      stopNavigation();
      if(typeof showToast === 'function') showToast('Navigasi GeoAR diakhiri');
    } else {
      window.stopArMapsMode();
    }
  };

  window.arGeoPrimaryAction = function(){
    const isNavigating = (typeof navActive !== 'undefined' && !!navActive);
    const hasRoute = (typeof routeCoords !== 'undefined' && Array.isArray(routeCoords) && routeCoords.length >= 2);
    if(!isNavigating && hasRoute && typeof startNavigation === 'function'){
      startNavigation();
      if(typeof showToast === 'function') showToast('Navigasi GeoAR dimulai');
    } else if(!hasRoute && typeof window.arToggleSearchBar === 'function'){
      window.arToggleSearchBar();
    } else if(typeof showToast === 'function'){
      showToast('Ikuti deretan panah hijau menuju tujuan');
    }
  };

  function _drawGeoChevronTile(ctx, cx, cy, halfW, depth, ang, glow){
    ctx.save();
    ctx.translate(cx, cy);
    // Keep perspective squash mild when angled slightly on curves
    ctx.rotate(ang * 0.28);

    const tipY = -depth * 0.68;
    const armY = depth * 0.42;
    const notchY = -depth * 0.08;
    const thick = Math.max(3, depth * 0.34);

    // 1) Soft dark ground drop shadow
    ctx.save();
    ctx.translate(0, Math.max(4, thick * 1.15));
    ctx.beginPath();
    ctx.moveTo(0, tipY);
    ctx.lineTo(halfW, armY);
    ctx.lineTo(halfW * 0.62, armY);
    ctx.lineTo(0, notchY);
    ctx.lineTo(-halfW * 0.62, armY);
    ctx.lineTo(-halfW, armY);
    ctx.closePath();
    ctx.fillStyle = 'rgba(0,0,0,0.42)';
    ctx.fill();
    ctx.restore();

    // 2) Dark glossy 3D beveled side wall (extrusion)
    ctx.beginPath();
    ctx.moveTo(0, tipY + thick * 0.9);
    ctx.lineTo(halfW * 1.04, armY + thick * 0.9);
    ctx.lineTo(halfW * 0.60, armY + thick * 0.9);
    ctx.lineTo(0, notchY + thick * 0.95);
    ctx.lineTo(-halfW * 0.60, armY + thick * 0.9);
    ctx.lineTo(-halfW * 1.04, armY + thick * 0.9);
    ctx.closePath();
    ctx.fillStyle = '#071412';
    ctx.fill();
    ctx.strokeStyle = 'rgba(78,240,184,0.42)';
    ctx.lineWidth = 1.0;
    ctx.stroke();

    // 3) Outer dark bezel rim around top face
    ctx.beginPath();
    ctx.moveTo(0, tipY - 1.5);
    ctx.lineTo(halfW * 1.04, armY + 1.5);
    ctx.lineTo(halfW * 0.60, armY + 1.5);
    ctx.lineTo(0, notchY - 1.0);
    ctx.lineTo(-halfW * 0.60, armY + 1.5);
    ctx.lineTo(-halfW * 1.04, armY + 1.5);
    ctx.closePath();
    ctx.fillStyle = '#0d221c';
    ctx.fill();

    // 4) Glowing mint-green top chevron face
    const grad = ctx.createLinearGradient(0, tipY, 0, armY);
    if(glow > 0.45){
      grad.addColorStop(0, '#c8ffea');
      grad.addColorStop(0.45, '#5ef5c2');
      grad.addColorStop(1, '#1dc990');
    } else {
      grad.addColorStop(0, '#96f7d6');
      grad.addColorStop(0.55, '#3ee8b0');
      grad.addColorStop(1, '#19b380');
    }
    ctx.beginPath();
    ctx.moveTo(0, tipY + 2.2);
    ctx.lineTo(halfW * 0.88, armY - 1.6);
    ctx.lineTo(halfW * 0.63, armY - 1.6);
    ctx.lineTo(0, notchY - 3.6);
    ctx.lineTo(-halfW * 0.63, armY - 1.6);
    ctx.lineTo(-halfW * 0.88, armY - 1.6);
    ctx.closePath();
    ctx.shadowColor = `rgba(78, 240, 184, ${(0.52 + glow * 0.44).toFixed(2)})`;
    ctx.shadowBlur = 10 + glow * 14;
    ctx.fillStyle = grad;
    ctx.fill();

    // 5) Crisp white inner specular crest line
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.moveTo(-halfW * 0.64, armY - 3.5);
    ctx.lineTo(0, tipY + 5.2);
    ctx.lineTo(halfW * 0.64, armY - 3.5);
    ctx.strokeStyle = `rgba(255,255,255,${(0.62 + glow * 0.35).toFixed(2)})`;
    ctx.lineWidth = Math.max(1.2, depth * 0.08);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.restore();
  }

  function _drawGeoTurnArrow(ctx, step, r){
    const t = ((step && step.maneuver && step.maneuver.type) || '').toLowerCase();
    const m = ((step && step.maneuver && step.maneuver.modifier) || '').toLowerCase();
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    if(t === 'arrive'){
      ctx.arc(0, -r * 0.12, r * 0.28, 0, Math.PI * 2);
      ctx.stroke();
    } else if(m.includes('uturn')){
      ctx.moveTo(-r * 0.26, r * 0.34);
      ctx.lineTo(-r * 0.26, -r * 0.12);
      ctx.arc(0, -r * 0.12, r * 0.26, Math.PI, 0, false);
      ctx.lineTo(r * 0.26, r * 0.28);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(r * 0.12, r * 0.12);
      ctx.lineTo(r * 0.26, r * 0.30);
      ctx.lineTo(r * 0.40, r * 0.12);
      ctx.stroke();
    } else if(m.includes('left')){
      ctx.moveTo(r * 0.22, r * 0.34);
      ctx.lineTo(r * 0.22, 0);
      ctx.quadraticCurveTo(r * 0.22, -r * 0.22, 0, -r * 0.22);
      ctx.lineTo(-r * 0.30, -r * 0.22);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-r * 0.12, -r * 0.40);
      ctx.lineTo(-r * 0.34, -r * 0.22);
      ctx.lineTo(-r * 0.12, -r * 0.04);
      ctx.stroke();
    } else if(m.includes('right')){
      ctx.moveTo(-r * 0.22, r * 0.34);
      ctx.lineTo(-r * 0.22, 0);
      ctx.quadraticCurveTo(-r * 0.22, -r * 0.22, 0, -r * 0.22);
      ctx.lineTo(r * 0.30, -r * 0.22);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(r * 0.12, -r * 0.40);
      ctx.lineTo(r * 0.34, -r * 0.22);
      ctx.lineTo(r * 0.12, -r * 0.04);
      ctx.stroke();
    } else {
      ctx.moveTo(0, r * 0.34);
      ctx.lineTo(0, -r * 0.32);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-r * 0.22, -r * 0.10);
      ctx.lineTo(0, -r * 0.34);
      ctx.lineTo(r * 0.22, -r * 0.10);
      ctx.stroke();
    }
    ctx.restore();
  }

  function _drawGeoTurnBeacon(ctx, cx, cy, step, distM){
    const r = 27;
    ctx.save();
    // Outer halo ring
    ctx.beginPath();
    ctx.arc(cx, cy, r + 5, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(78, 240, 184, 0.34)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Dark translucent circular medallion with bright mint rim
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(6, 18, 16, 0.78)';
    ctx.shadowColor = 'rgba(78, 240, 184, 0.72)';
    ctx.shadowBlur = 16;
    ctx.fill();
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = '#5cf5c2';
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Crisp turn arrow inside
    ctx.save();
    ctx.translate(cx, cy);
    _drawGeoTurnArrow(ctx, step, r);
    ctx.restore();

    // Glowing mint distance label underneath
    const dTxt = _fmtDist(distM);
    ctx.font = '800 22px -apple-system,BlinkMacSystemFont,sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
    ctx.shadowBlur = 8;
    ctx.fillStyle = '#5cf5c2';
    ctx.fillText(dTxt, cx, cy + r + 10);
    ctx.restore();
  }

  function _drawGeoDestPin(ctx, cx, cy, label, distM){
    ctx.save();
    // Pink ground glow ellipse
    const gRad = ctx.createRadialGradient(cx, cy + 28, 2, cx, cy + 28, 34);
    gRad.addColorStop(0, 'rgba(255, 77, 141, 0.65)');
    gRad.addColorStop(0.6, 'rgba(255, 77, 141, 0.18)');
    gRad.addColorStop(1, 'rgba(255, 77, 141, 0)');
    ctx.fillStyle = gRad;
    ctx.beginPath();
    ctx.ellipse(cx, cy + 28, 34, 12, 0, 0, Math.PI * 2);
    ctx.fill();

    // Sculpted pink teardrop pin
    ctx.beginPath();
    ctx.moveTo(cx, cy + 26);
    ctx.bezierCurveTo(cx - 18, cy + 6, cx - 20, cy - 16, cx, cy - 16);
    ctx.bezierCurveTo(cx + 20, cy - 16, cx + 18, cy + 6, cx, cy + 26);
    ctx.closePath();
    const pGrad = ctx.createLinearGradient(cx - 12, cy - 14, cx + 12, cy + 22);
    pGrad.addColorStop(0, '#ff85b3');
    pGrad.addColorStop(0.55, '#ff4d8d');
    pGrad.addColorStop(1, '#d91f63');
    ctx.shadowColor = 'rgba(255, 77, 141, 0.85)';
    ctx.shadowBlur = 16;
    ctx.fillStyle = pGrad;
    ctx.fill();
    ctx.shadowBlur = 0;

    // White inner dot
    ctx.beginPath();
    ctx.arc(cx, cy - 1, 5.2, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fill();

    // Floating destination label + distance above pin
    const shortName = String(label || 'Tujuan').slice(0, 22);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.shadowColor = 'rgba(0,0,0,0.95)';
    ctx.shadowBlur = 7;
    ctx.font = '800 13.5px -apple-system,BlinkMacSystemFont,sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(shortName, cx, cy - 34);
    ctx.font = '700 12px -apple-system,BlinkMacSystemFont,sans-serif';
    ctx.fillStyle = 'rgba(241,245,249,0.94)';
    ctx.fillText(_fmtDist(distM), cx, cy - 19);
    ctx.restore();
  }

  function _drawGeoArProjection(ctx, w, h, groundPitch, now){
    const projPitch = Math.max(15, Math.min(30, groundPitch + 2));
    const hasGps = (typeof userLat === 'number' && typeof userLng === 'number');
    const hasRoute = hasGps && (typeof routeCoords !== 'undefined' && Array.isArray(routeCoords) && routeCoords.length >= 2);
    const laneHalfM = 1.15;

    // 1) Deretan chevron 3D hijau-mint + rel cahaya kiri/kanan di sepanjang rute nyata
    const screenTiles = [];
    const lRail = [], rRail = [];
    if(hasRoute){
      const snap = _snapToRoute(userLat, userLng, routeCoords);
      const originLat = (snap && snap.distM <= 16) ? snap.lat : userLat;
      const originLng = (snap && snap.distM <= 16) ? snap.lng : userLng;
      const cosOrigin = Math.cos(originLat * Math.PI / 180);
      const pts = _sampleRouteAhead(routeCoords, originLat, originLng, 68, 5.2, snap);
      for(let i = 0; i < pts.length; i++){
        const cur = pts[i];
        const next = pts[Math.min(pts.length - 1, i + 1)];
        const prev = pts[Math.max(0, i - 1)];
        const cE = (cur.lng - originLng) * 111320 * cosOrigin;
        const cN = (cur.lat - originLat) * 111132;
        const nE = (next.lng - originLng) * 111320 * cosOrigin;
        const nN = (next.lat - originLat) * 111132;
        const pE = (prev.lng - originLng) * 111320 * cosOrigin;
        const pN = (prev.lat - originLat) * 111132;
        const dE = nE - pE, dN = nN - pN;
        const len = Math.hypot(dE, dN) || 1;
        const re = dN / len, rn = -dE / len;
        const c3C = _worldToCam3D(cE, cN, 0, _arSmoothHeadingDeg, projPitch);
        if(c3C.zCam < 3.4) continue;
        const sc = _cam3DToScreen(c3C, w, h);
        const scL = _projectWorld(cE - re * laneHalfM, cN - rn * laneHalfM, 0, _arSmoothHeadingDeg, projPitch, w, h);
        const scR = _projectWorld(cE + re * laneHalfM, cN + rn * laneHalfM, 0, _arSmoothHeadingDeg, projPitch, w, h);
        if(!sc || sc.y < h * 0.28 || sc.y > h * 0.90) continue;
        if(scL && scR && scR.x > scL.x + 8){
          lRail.push(scL);
          rRail.push(scR);
          const halfW = Math.max(14, Math.min(72, (scR.x - scL.x) * 0.44));
          const depth = Math.max(9, Math.min(34, halfW * 0.46));
          screenTiles.push({ x: sc.x, y: sc.y, halfW, depth, z: sc.z });
        }
      }
    }

    // Jika belum ada rute aktif (atau GPS masih di luar rute di kamera), tampilkan barisan chevron panduan awal
    if(screenTiles.length < 2){
      screenTiles.length = 0;
      lRail.length = 0;
      rRail.length = 0;
      const baseX = w * 0.45;
      const count = 6;
      for(let i = 0; i < count; i++){
        const t = i / (count - 1); // 0 = nearest bottom, 1 = far horizon
        const p = Math.pow(t, 1.38);
        const y = h * 0.72 - p * (h * 0.34);
        const halfW = 62 - p * 41;
        const depth = 27 - p * 17;
        const railSpread = halfW * 1.18;
        lRail.push({ x: baseX - railSpread, y: y + 4 });
        rRail.push({ x: baseX + railSpread, y: y + 4 });
        screenTiles.push({ x: baseX, y, halfW, depth, z: 4 + i * 5 });
      }
    }

    // Draw glowing mint-green ground rails behind chevrons
    if(lRail.length >= 2 && rRail.length >= 2){
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.shadowColor = 'rgba(78, 240, 184, 0.92)';
      ctx.shadowBlur = 16;

      // Soft translucent lane carpet under rails
      const cGrad = ctx.createLinearGradient(0, lRail[0].y, 0, lRail[lRail.length - 1].y);
      cGrad.addColorStop(0, 'rgba(78, 240, 184, 0.24)');
      cGrad.addColorStop(1, 'rgba(78, 240, 184, 0.03)');
      ctx.fillStyle = cGrad;
      ctx.beginPath();
      ctx.moveTo(lRail[0].x, lRail[0].y);
      for(let i = 1; i < lRail.length; i++) ctx.lineTo(lRail[i].x, lRail[i].y);
      for(let i = rRail.length - 1; i >= 0; i--) ctx.lineTo(rRail[i].x, rRail[i].y);
      ctx.closePath();
      ctx.fill();

      // Left & right bright beam lines
      const drawRail = (arr) => {
        ctx.beginPath();
        ctx.moveTo(arr[0].x, arr[0].y);
        for(let i = 1; i < arr.length; i++) ctx.lineTo(arr[i].x, arr[i].y);
        ctx.strokeStyle = 'rgba(78, 240, 184, 0.62)';
        ctx.lineWidth = 7.5;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(200, 255, 234, 0.92)';
        ctx.lineWidth = 2.0;
        ctx.stroke();
      };
      drawRail(lRail);
      drawRail(rRail);
      ctx.restore();
    }

    // Draw 3D beveled chevron tiles back-to-front so closer tiles sit cleanly on top
    const wave = ((now % 1500) / 1500) * (screenTiles.length + 1.5);
    for(let i = screenTiles.length - 1; i >= 0; i--){
      const tile = screenTiles[i];
      const next = screenTiles[Math.min(screenTiles.length - 1, i + 1)];
      const prev = screenTiles[Math.max(0, i - 1)];
      const ang = (i === screenTiles.length - 1 && i === 0) ? 0 : Math.atan2(next.x - prev.x, prev.y - next.y);
      const glow = Math.max(0, 1 - Math.abs(i - wave) / 1.7);
      _drawGeoChevronTile(ctx, tile.x, tile.y, tile.halfW, tile.depth, ang, glow);
    }

    // 2) Floating circular turn beacon + distance label
    const isNavigating = (typeof navActive !== 'undefined' && !!navActive && typeof routeSteps !== 'undefined' && Array.isArray(routeSteps) && routeSteps.length > 0);
    if(isNavigating && hasGps){
      const idx = Math.max(0, Math.min(routeSteps.length - 1, Number(typeof currentStepIdx !== 'undefined' ? currentStepIdx : 0)));
      const step = routeSteps[idx];
      if(step && step.maneuver && Array.isArray(step.maneuver.location)){
        const mLng = step.maneuver.location[0], mLat = step.maneuver.location[1];
        const dTurn = (typeof navStepDist === 'function') ? navStepDist(idx) : (typeof haversine === 'function' ? haversine(userLat, userLng, mLat, mLng) : 0);
        if(dTurn <= 600){
          const brg = (typeof mvBearingDeg === 'function') ? mvBearingDeg(userLat, userLng, mLat, mLng) : _arSmoothHeadingDeg;
          const diff = _angDiff(brg, _arSmoothHeadingDeg);
          const bx = Math.max(54, Math.min(w - 54, w * 0.5 + diff * (w / 72)));
          const by = Math.max(h * 0.30, Math.min(h * 0.44, h * 0.37));
          _drawGeoTurnBeacon(ctx, bx, by, step, dTurn);
        }
      }
    }

    // 3) Floating pink destination pin hovering over real landmark bearing
    const dest = _getActiveDestPoint();
    if(dest && hasGps && typeof haversine === 'function' && typeof mvBearingDeg === 'function'){
      const dDest = haversine(userLat, userLng, dest.lat, dest.lng);
      const dBrg = mvBearingDeg(userLat, userLng, dest.lat, dest.lng);
      const diff = _angDiff(dBrg, _arSmoothHeadingDeg);
      if(Math.abs(diff) <= 58 || dDest <= 400){
        const clampedDiff = Math.max(-36, Math.min(36, diff));
        const px = Math.max(66, Math.min(w - 66, w * 0.52 + clampedDiff * (w / 78)));
        const py = h * 0.415;
        _drawGeoDestPin(ctx, px, py, dest.label, dDest);
      }
    }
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
      _stepArRecording(now);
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

  // ══════════════════════════════════════════════════════════════════════════
  // REKAM VIDEO MODE AR (Kamera + Peta + Jalur AR 3D + Compass + Smart HUD + Mic)
  // ══════════════════════════════════════════════════════════════════════════
  const AR_REC_FPS = 30;
  let _arRecActive = false;
  let _arRecStarting = false;
  let _arRecCanvas = null;
  let _arRecCtx = null;
  let _arRecW = 576;
  let _arRecH = 1280;
  let _arRecUseWebCodecs = false;
  let _arRecVideoEncoder = null;
  let _arRecAudioEncoder = null;
  let _arRecMuxer = null;
  let _arRecVideoChunksCache = [];
  let _arRecEncodeCount = 0;
  let _arRecStartPerfMs = 0;
  let _arRecLastEncodeMs = 0;
  let _arRecStartMs = 0;
  let _arRecTimerId = null;
  let _arRecAudioCtx = null;
  let _arRecAudioProc = null;
  let _arRecAudioSrc = null;
  let _arRecAudioTrack = null;
  let _arRecAudioSamples = 0;
  let _arRecAudioFailed = false;
  let _arRecMediaRecorder = null;
  let _arRecChunks = [];
  let _arRecMime = 'video/mp4';
  let _arRecLastBlob = null;
  let _arRecLastFilename = '';
  let _arRecDoneTimer = null;

  function _arWebCodecsOk(){
    return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined' && typeof window.Mp4Muxer !== 'undefined';
  }
  function _arHasNativeMic(){
    return !!(window.Android && typeof window.Android.startNativeMicCapture === 'function');
  }

  function _calcArRecDims(){
    const scr = document.getElementById('screen-navigasi');
    const vw = (scr && scr.clientWidth) || window.innerWidth || 360;
    const vh = (scr && scr.clientHeight) || window.innerHeight || 780;
    let scale = Math.min(1, 1280 / Math.max(vw, vh));
    const estW = vw * scale;
    const estH = vh * scale;
    if(estW * estH > 900000){
      scale *= Math.sqrt(900000 / (estW * estH));
    }
    const w = Math.max(320, Math.round((vw * scale) / 16) * 16);
    const h = Math.max(320, Math.round((vh * scale) / 16) * 16);
    return { w, h };
  }

  function _syncArRecUi(){
    const scr = document.getElementById('screen-navigasi');
    if(scr) scr.classList.toggle('ar-recording', _arRecActive);

    const btn = document.getElementById('arRecBtn');
    const ico = document.getElementById('arRecBtnIco');
    const lbl = document.getElementById('arRecBtnLbl');
    const badge = document.getElementById('arRecBadge');
    if(btn) btn.classList.toggle('recording', _arRecActive);
    if(badge) badge.style.display = _arRecActive ? 'flex' : 'none';
    if(ico){
      ico.innerHTML = _arRecActive
        ? '<rect x="6.5" y="6.5" width="11" height="11" rx="2.4" fill="#ff5252" stroke="none"/>'
        : '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5" fill="#ff5252" stroke="none"/>';
    }
    if(lbl && !_arRecActive){
      lbl.textContent = _arRecStarting ? 'Siap…' : 'Rekam';
    }
    const geoBtn = document.getElementById('arGeoRecBtn');
    const geoIco = document.getElementById('arGeoRecIco');
    if(geoBtn) geoBtn.classList.toggle('recording', _arRecActive);
    if(geoIco){
      geoIco.innerHTML = _arRecActive
        ? '<rect x="6.5" y="6.5" width="11" height="11" rx="2.4" fill="#ff5252" stroke="none"/>'
        : '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5" fill="#ff5252" stroke="none"/>';
    }
  }

  function _updArRecTimer(){
    const secs = Math.max(0, Math.floor((Date.now() - _arRecStartMs) / 1000));
    const mm = String(Math.floor(secs / 60)).padStart(2, '0');
    const ss = String(secs % 60).padStart(2, '0');
    const txt = mm + ':' + ss;
    const badgeTxt = document.getElementById('arRecBadgeTxt');
    if(badgeTxt) badgeTxt.textContent = 'REC ' + txt;
    const lbl = document.getElementById('arRecBtnLbl');
    if(lbl && _arRecActive) lbl.textContent = txt;
  }

  function _drawTextTrunc(ctx, text, x, y, maxW){
    let t = String(text || '');
    if(maxW > 12 && ctx.measureText(t).width > maxW){
      while(t.length > 1 && ctx.measureText(t + '…').width > maxW){
        t = t.slice(0, -1);
      }
      t += '…';
    }
    ctx.fillText(t, x, y);
  }

  function _drawArHudPillsOnRec(ctx, W, H, scrW, scrH){
    const sc = W / Math.max(1, scrW);
    const padX = 10 * sc;
    let curY = 44 * sc; // di bawah arCompassCanvas
    const maxPillW = Math.min(540 * sc, W - padX * 2);

    ctx.save();
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    // 1. Telemetry Pill
    const spd = (document.getElementById('arHudSpd')?.textContent || '0').trim();
    const soc = (document.getElementById('arHudSoc')?.textContent || '—%').trim();
    const pwr = (document.getElementById('arHudPwr')?.textContent || '— W').trim();
    const grd = (document.getElementById('arHudGrade')?.textContent || '0%').trim();
    const hdg = (document.getElementById('arHudHdg')?.textContent || 'U 0°').trim();
    const telTxt = `${spd} km/h  ·  ${soc}  ·  ${pwr}  ·  ${grd}  ·  ${hdg}`;
    ctx.font = `700 ${Math.round(11.5 * sc)}px -apple-system,BlinkMacSystemFont,sans-serif`;
    const telW = Math.min(maxPillW, ctx.measureText(telTxt).width + 32 * sc);
    const telH = 28 * sc;
    ctx.beginPath();
    ctx.roundRect(padX, curY, telW, telH, 10 * sc);
    ctx.fillStyle = 'rgba(10, 16, 24, 0.72)';
    ctx.fill();
    ctx.lineWidth = Math.max(1, sc);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.stroke();

    const liveOn = document.getElementById('arLiveDot')?.classList.contains('live');
    ctx.beginPath();
    ctx.arc(padX + 12 * sc, curY + telH * 0.5, 3.8 * sc, 0, Math.PI * 2);
    ctx.fillStyle = liveOn ? '#00e676' : '#ff5252';
    ctx.fill();
    ctx.fillStyle = '#f8fafc';
    _drawTextTrunc(ctx, telTxt, padX + 21 * sc, curY + telH * 0.5, telW - 28 * sc);
    curY += telH + 5 * sc;

    // 2. Kondisi Jalan / Tanjakan / Cuaca / Bahaya
    const condTxt = (document.getElementById('arCondTxt')?.textContent || '').trim();
    const badgeEl = document.getElementById('arCondBadge');
    const badgeTxt = (badgeEl && badgeEl.style.display !== 'none') ? badgeEl.textContent.trim() : '';
    if(condTxt){
      ctx.font = `600 ${Math.round(11 * sc)}px -apple-system,BlinkMacSystemFont,sans-serif`;
      const bw = badgeTxt ? (ctx.measureText(badgeTxt).width + 18 * sc) : 0;
      const cw = Math.min(maxPillW, ctx.measureText(condTxt).width + 32 * sc + bw);
      const ch = 26 * sc;
      ctx.beginPath();
      ctx.roundRect(padX, curY, cw, ch, 10 * sc);
      ctx.fillStyle = 'rgba(14, 20, 28, 0.74)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 183, 77, 0.34)';
      ctx.stroke();

      const cDot = document.getElementById('arCondDot');
      ctx.beginPath();
      ctx.arc(padX + 12 * sc, curY + ch * 0.5, 3.6 * sc, 0, Math.PI * 2);
      ctx.fillStyle = cDot?.classList.contains('crit') ? '#ff5252' : (cDot?.classList.contains('warn') ? '#ffb74d' : '#38bdf8');
      ctx.fill();

      ctx.fillStyle = '#f8fafc';
      _drawTextTrunc(ctx, condTxt, padX + 21 * sc, curY + ch * 0.5, cw - 30 * sc - bw);
      if(badgeTxt){
        const bx = padX + cw - bw - 4 * sc;
        ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
        ctx.beginPath();
        ctx.roundRect(bx, curY + 4 * sc, bw - 2 * sc, ch - 8 * sc, 7 * sc);
        ctx.fill();
        ctx.fillStyle = '#7dd3fc';
        ctx.font = `800 ${Math.round(9.5 * sc)}px -apple-system,BlinkMacSystemFont,sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(badgeTxt, bx + (bw - 2 * sc) * 0.5, curY + ch * 0.5);
        ctx.textAlign = 'left';
      }
      curY += ch + 5 * sc;
    }

    // 3. Panduan Navigasi Aktif
    const navIco = (document.getElementById('arNavIco')?.textContent || '↑').trim();
    const navMain = (document.getElementById('arNavMain')?.textContent || '').trim();
    const navSub = (document.getElementById('arNavSub')?.textContent || '').trim();
    if(navMain){
      const nw = Math.min(maxPillW, Math.max(250 * sc, maxPillW * 0.92));
      const nh = 44 * sc;
      ctx.beginPath();
      ctx.roundRect(padX, curY, nw, nh, 12 * sc);
      ctx.fillStyle = 'rgba(8, 22, 20, 0.78)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(0, 230, 118, 0.44)';
      ctx.stroke();

      const icoSz = 28 * sc;
      ctx.beginPath();
      ctx.roundRect(padX + 8 * sc, curY + (nh - icoSz) * 0.5, icoSz, icoSz, 8 * sc);
      ctx.fillStyle = 'rgba(0, 230, 118, 0.22)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(0, 230, 118, 0.5)';
      ctx.stroke();

      ctx.fillStyle = '#00e676';
      ctx.font = `900 ${Math.round(15 * sc)}px -apple-system,BlinkMacSystemFont,sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(navIco, padX + 8 * sc + icoSz * 0.5, curY + nh * 0.5);
      ctx.textAlign = 'left';

      const tx = padX + 8 * sc + icoSz + 8 * sc;
      const tw = nw - (tx - padX) - 10 * sc;
      ctx.fillStyle = '#ffffff';
      ctx.font = `800 ${Math.round(12 * sc)}px -apple-system,BlinkMacSystemFont,sans-serif`;
      _drawTextTrunc(ctx, navMain, tx, curY + 15 * sc, tw);
      if(navSub){
        ctx.fillStyle = '#cbd5e1';
        ctx.font = `600 ${Math.round(10 * sc)}px -apple-system,BlinkMacSystemFont,sans-serif`;
        _drawTextTrunc(ctx, navSub, tx, curY + 31 * sc, tw);
      }
      curY += nh + 5 * sc;
    }

    // 4. Smart Pacing Coach Pill
    const coachTxt = (document.getElementById('arCoachTxt')?.textContent || '').trim();
    const coachIco = (document.getElementById('arCoachIcon')?.textContent || '🎯').trim();
    const coachBadge = (document.getElementById('arCoachBadge')?.textContent || '').trim();
    if(coachTxt){
      const label = `${coachIco} ${coachTxt}`;
      ctx.font = `600 ${Math.round(10.5 * sc)}px -apple-system,BlinkMacSystemFont,sans-serif`;
      const bw = coachBadge ? (ctx.measureText(coachBadge).width + 16 * sc) : 0;
      const cw = Math.min(maxPillW, ctx.measureText(label).width + 26 * sc + bw);
      const ch = 24 * sc;
      ctx.beginPath();
      ctx.roundRect(padX, curY, cw, ch, 9 * sc);
      ctx.fillStyle = 'rgba(10, 18, 28, 0.74)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(0, 230, 118, 0.32)';
      ctx.stroke();
      ctx.fillStyle = '#e2e8f0';
      _drawTextTrunc(ctx, label, padX + 9 * sc, curY + ch * 0.5, cw - 18 * sc - bw);
      if(coachBadge){
        const bx = padX + cw - bw - 4 * sc;
        ctx.fillStyle = 'rgba(0, 230, 118, 0.18)';
        ctx.beginPath();
        ctx.roundRect(bx, curY + 3.5 * sc, bw - 2 * sc, ch - 7 * sc, 6 * sc);
        ctx.fill();
        ctx.fillStyle = '#6ee7b7';
        ctx.font = `800 ${Math.round(9 * sc)}px -apple-system,BlinkMacSystemFont,sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(coachBadge, bx + (bw - 2 * sc) * 0.5, curY + ch * 0.5);
        ctx.textAlign = 'left';
      }
    }

    // 5. Tag kecil pojok kanan-atas ("GESITS AR")
    ctx.textAlign = 'right';
    ctx.font = `800 ${Math.round(9.5 * sc)}px -apple-system,BlinkMacSystemFont,sans-serif`;
    ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
    ctx.fillText('GESITS AR', W - 10 * sc, 16 * sc);

    ctx.restore();
  }

  function _drawArRecFrame(now){
    if(!_arRecCanvas || !_arRecCtx) return;
    const ctx = _arRecCtx;
    const W = _arRecW;
    const H = _arRecH;
    const scr = document.getElementById('screen-navigasi');
    const scrRect = scr ? scr.getBoundingClientRect() : null;
    const scrW = (scrRect && scrRect.width > 0) ? scrRect.width : (window.innerWidth || 360);
    const scrH = (scrRect && scrRect.height > 0) ? scrRect.height : (window.innerHeight || 780);
    const scaleX = W / scrW;
    const scaleY = H / scrH;

    // 1. Live Camera Video (cover-fit + mirror kalau kamera depan)
    ctx.fillStyle = '#050a12';
    ctx.fillRect(0, 0, W, H);
    const video = document.getElementById('arCamVideo');
    if(video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0){
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const coverScale = Math.max(W / vw, H / vh);
      const dw = vw * coverScale;
      const dh = vh * coverScale;
      const dx = (W - dw) * 0.5;
      const dy = (H - dh) * 0.5;
      ctx.save();
      if(_arFacing === 'user'){
        ctx.translate(W, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(video, dx, dy, dw, dh);
      ctx.restore();
    }

    // 2. Scrim lembut agar overlay AR tetap kontras
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, 'rgba(3, 8, 15, 0.56)');
    grad.addColorStop(0.28, 'rgba(3, 8, 15, 0.06)');
    grad.addColorStop(0.72, 'rgba(3, 8, 15, 0.06)');
    grad.addColorStop(1, 'rgba(3, 8, 15, 0.58)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // 3. Layer Peta (Blend Transparan — Horizontal Perspective atau Tegak — atau Mini-Map pojok kiri-bawah)
    try{
      if(window.arMapViewMode !== 'hud' && window.arMapViewMode !== 'spatial' && typeof mapInstance !== 'undefined' && mapInstance && typeof mapInstance.getCanvas === 'function'){
        const mapCanvas = mapInstance.getCanvas();
        if(mapCanvas && mapCanvas.width > 0 && mapCanvas.height > 0){
          if(window.arMapViewMode === 'blend'){
            const dp = document.getElementById('destPanel');
            const destOpen = !!(dp && dp.style.display === 'flex');
            const useHoriz = !_arMapFlat && !_arSearchOpen && !destOpen;
            if(!useHoriz){
              ctx.save();
              ctx.globalAlpha = _arOpacity;
              ctx.drawImage(mapCanvas, 0, 0, W, H);
              ctx.restore();
            } else {
              // Render peta horizontal perspektif (perspective(540px) rotateX(42deg)) dalam irisan trapezoid
              const boxW = W * 2.20;
              const boxH = H * 1.18;
              const oy = (-0.12 + 0.86 * 1.18) * H;
              const D = Math.max(H * 0.55, 540 * scaleY);
              const rad = 42 * Math.PI / 180;
              const cosA = Math.cos(rad);
              const sinA = Math.sin(rad);
              const mw = mapCanvas.width;
              const mh = mapCanvas.height;
              const slices = 36;
              const projPt = (t) => {
                const dy = (t - 0.86) * boxH;
                const z = dy * sinA;
                const s = D / Math.max(60, D - z);
                return { y: oy + dy * cosA * s, s };
              };
              ctx.save();
              for(let i = 0; i < slices; i++){
                const t0 = i / slices;
                const t1 = (i + 1) / slices;
                const tm = (t0 + t1) * 0.5;
                let maskA = 1;
                if(tm < 0.20) maskA = (tm / 0.20) * 0.35;
                else if(tm < 0.44) maskA = 0.35 + ((tm - 0.20) / 0.24) * 0.65;
                const p0 = projPt(t0);
                const p1 = projPt(t1);
                const pm = projPt(tm);
                const drawH = Math.max(1, (p1.y - p0.y) + 0.8);
                if(p1.y < 0 || p0.y > H) continue;
                const drawW = boxW * pm.s;
                const drawX = (W - drawW) * 0.5;
                ctx.globalAlpha = _arOpacity * maskA;
                ctx.drawImage(mapCanvas, 0, t0 * mh, mw, (t1 - t0) * mh, drawX, p0.y, drawW, drawH);
              }
              ctx.restore();
            }
          } else if(window.arMapViewMode === 'minimap'){
            const mapEl = document.getElementById('mapContainer');
            const mr = mapEl ? mapEl.getBoundingClientRect() : null;
            let mx, my, mw, mh;
            if(mr && scrRect && mr.width > 10 && mr.height > 10){
              mx = (mr.left - scrRect.left) * scaleX;
              my = (mr.top - scrRect.top) * scaleY;
              mw = mr.width * scaleX;
              mh = mr.height * scaleY;
            } else {
              mw = 166 * scaleX;
              mh = 166 * scaleY;
              mx = 12 * scaleX;
              my = H - mh - 74 * scaleY;
            }
            const rad = 20 * scaleX;
            ctx.save();
            ctx.beginPath();
            ctx.roundRect(mx, my, mw, mh, rad);
            ctx.clip();
            ctx.drawImage(mapCanvas, mx, my, mw, mh);
            ctx.restore();

            ctx.save();
            ctx.beginPath();
            ctx.roundRect(mx, my, mw, mh, rad);
            ctx.lineWidth = Math.max(1.5, 1.5 * scaleX);
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
            ctx.stroke();
            ctx.restore();
          } else if(window.arMapViewMode === 'geoar'){
            const d = 98 * scaleX;
            const mx = 14 * scaleX;
            const my = H - d - 46 * scaleY;
            const cx = mx + d * 0.5, cy = my + d * 0.5, r = d * 0.5;
            ctx.save();
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.clip();
            ctx.drawImage(mapCanvas, mx, my, d, d);
            ctx.restore();
            ctx.save();
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.lineWidth = Math.max(2, 2.5 * scaleX);
            ctx.strokeStyle = '#4ef0b8';
            ctx.stroke();
            ctx.restore();
          }
        }
      }
    }catch(_){}

    // 4. AR 3D Canvas (karpet rute, chevron, beacon belokan, SPKLU, bahaya)
    try{
      const hudCv = document.getElementById('arHudCanvas');
      if(hudCv && hudCv.width > 0 && hudCv.height > 0){
        ctx.drawImage(hudCv, 0, 0, W, H);
      }
    }catch(_){}

    // 5. Compass Ribbon di atas
    try{
      const cmpCv = document.getElementById('arCompassCanvas');
      if(cmpCv && cmpCv.width > 0 && cmpCv.height > 0){
        const cw = Math.min((window.arMapViewMode === 'geoar' ? 286 : 280) * scaleX, W * 0.78);
        const ch = (cmpCv.height / cmpCv.width) * cw;
        ctx.drawImage(cmpCv, (W - cw) * 0.5, (window.arMapViewMode === 'geoar' ? 12 : 8) * scaleY, cw, ch);
      }
    }catch(_){}

    // 6. Smart-Glasses HUD Pills (atau header/footer khusus GeoAR)
    try{
      if(window.arMapViewMode === 'geoar'){
        const instr = (document.getElementById('arGeoInstr')?.textContent || '').trim();
        const rem = (document.getElementById('arGeoRem')?.textContent || '').trim();
        const meta = (document.getElementById('arGeoMeta')?.textContent || '').trim();
        const dest = (document.getElementById('arGeoDest')?.textContent || '').trim();
        ctx.save();
        ctx.textAlign = 'center';
        ctx.shadowColor = 'rgba(0,0,0,0.9)';
        ctx.shadowBlur = 8 * scaleX;
        if(instr){
          ctx.font = `800 ${Math.round(16 * scaleX)}px -apple-system,BlinkMacSystemFont,sans-serif`;
          ctx.fillStyle = '#ffffff';
          ctx.fillText(instr, W * 0.5, 76 * scaleY);
        }
        ctx.textAlign = 'left';
        const fx = 124 * scaleX;
        if(rem){
          ctx.font = `800 ${Math.round(20 * scaleX)}px -apple-system,BlinkMacSystemFont,sans-serif`;
          ctx.fillStyle = '#ffffff';
          ctx.fillText(rem, fx, H - 72 * scaleY);
        }
        if(meta){
          ctx.font = `600 ${Math.round(11.5 * scaleX)}px -apple-system,BlinkMacSystemFont,sans-serif`;
          ctx.fillStyle = 'rgba(241,245,249,0.92)';
          ctx.fillText(meta, fx, H - 52 * scaleY);
        }
        if(dest){
          ctx.font = `700 ${Math.round(12 * scaleX)}px -apple-system,BlinkMacSystemFont,sans-serif`;
          ctx.fillStyle = '#ff6b9d';
          ctx.fillText(dest, fx, H - 34 * scaleY);
        }
        ctx.textAlign = 'center';
        ctx.font = `600 ${Math.round(10 * scaleX)}px -apple-system,BlinkMacSystemFont,sans-serif`;
        ctx.fillStyle = 'rgba(248,250,252,0.82)';
        ctx.fillText('Posisi AR adalah perkiraan. Perhatikan jalan dan sekitar.', W * 0.5, H - 14 * scaleY);
        ctx.restore();
      } else {
        _drawArHudPillsOnRec(ctx, W, H, scrW, scrH);
      }
    }catch(_){}
  }

  function _stepArRecording(now){
    if(!_arRecActive) return;
    _drawArRecFrame(now);
    if(_arRecUseWebCodecs && _arRecVideoEncoder && _arRecVideoEncoder.state === 'configured'){
      const minStepMs = (1000 / AR_REC_FPS) - 2;
      if((now - _arRecLastEncodeMs) >= minStepMs && _arRecVideoEncoder.encodeQueueSize <= 4){
        _arRecLastEncodeMs = now;
        try{
          const tsUs = Math.max(0, Math.round((now - _arRecStartPerfMs) * 1000));
          const frame = new VideoFrame(_arRecCanvas, { timestamp: tsUs, duration: Math.round(1e6 / AR_REC_FPS) });
          const keyFrame = (_arRecEncodeCount % (AR_REC_FPS * 2)) === 0;
          _arRecVideoEncoder.encode(frame, { keyFrame });
          frame.close();
          _arRecEncodeCount++;
        }catch(e){
          console.warn('AR VideoEncoder encode skip:', e);
        }
      }
    }
  }

  function _arArrayBufToBase64(buf){
    let bin = '';
    const bytes = new Uint8Array(buf);
    const step = 8192;
    for(let i = 0; i < bytes.length; i += step){
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(bin);
  }

  function _showArRecDonePill(text){
    const pill = document.getElementById('arRecDonePill');
    const txt = document.getElementById('arRecDoneTxt');
    const gal = document.getElementById('arRecGalleryBtn');
    const shr = document.getElementById('arRecShareBtn');
    if(txt) txt.textContent = text || 'Video AR tersimpan';
    const isNative = !!(window.Android && typeof window.Android.openLastMediaInGallery === 'function');
    if(gal) gal.style.display = isNative ? 'inline-block' : 'none';
    if(shr) shr.style.display = (isNative || !!navigator.share) ? 'inline-block' : 'none';
    if(pill) pill.style.display = 'flex';
    clearTimeout(_arRecDoneTimer);
    _arRecDoneTimer = setTimeout(() => {
      const p = document.getElementById('arRecDonePill');
      if(p) p.style.display = 'none';
    }, 8000);
  }

  window.arDismissRecDonePill = function(){
    clearTimeout(_arRecDoneTimer);
    const p = document.getElementById('arRecDonePill');
    if(p) p.style.display = 'none';
  };

  window.arOpenLastVideo = function(){
    if(window.Android && typeof window.Android.openLastMediaInGallery === 'function'){
      try{ window.Android.openLastMediaInGallery(); }catch(_){}
    }
  };

  window.arShareLastVideo = async function(){
    if(window.Android && typeof window.Android.shareLastSavedMedia === 'function'){
      try{
        if(window.Android.shareLastSavedMedia('Rekaman AR GESITS')) return;
      }catch(_){}
    }
    if(_arRecLastBlob && navigator.share){
      try{
        const f = new File([_arRecLastBlob], _arRecLastFilename || 'GESITS_AR.mp4', { type: _arRecLastBlob.type || 'video/mp4' });
        await navigator.share({ files: [f], title: 'Rekaman AR GESITS' });
      }catch(_){}
    }
  };

  async function _saveArVideoBlob(blob, ext, mime){
    _arRecLastBlob = blob;
    const filename = 'GESITS_AR_' + Date.now() + '.' + ext;
    _arRecLastFilename = filename;

    const hasChunked = window.Android
      && typeof window.Android.startVideoWrite === 'function'
      && typeof window.Android.appendVideoChunk === 'function'
      && typeof window.Android.finalizeVideoWrite === 'function';

    if(hasChunked){
      const CHUNK = 300000;
      try{
        const ok = window.Android.startVideoWrite(filename, mime || 'video/mp4');
        if(ok === false) throw new Error('startVideoWrite gagal');
        let off = 0;
        while(off < blob.size){
          const buf = await blob.slice(off, off + CHUNK).arrayBuffer();
          const appended = window.Android.appendVideoChunk(_arArrayBufToBase64(buf));
          if(appended === false) throw new Error('appendVideoChunk gagal');
          off += CHUNK;
        }
        const uri = window.Android.finalizeVideoWrite();
        if(uri === '') throw new Error('finalizeVideoWrite gagal');
        _showArRecDonePill('🎬 Video AR tersimpan');
        if(_arRecAudioFailed && typeof showToast === 'function'){
          showToast('⚠️ Video AR tersimpan tanpa suara');
        }
        return;
      }catch(e){
        console.error('AR simpan video chunked gagal:', e);
        if(typeof showToast === 'function') showToast('Gagal menyimpan video AR: ' + (e.message || e));
        return;
      }
    }

    if(window.Android && typeof window.Android.saveVideo === 'function'){
      const reader = new FileReader();
      reader.onloadend = () => {
        if(!reader.result) return;
        const b64 = String(reader.result).split(',')[1];
        window.Android.saveVideo(b64, filename, mime || 'video/mp4');
        _showArRecDonePill('🎬 Video AR tersimpan');
      };
      reader.readAsDataURL(blob);
      return;
    }

    // Fallback browser
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    _showArRecDonePill('🎬 Video AR diunduh');
  }

  function _cleanupArAudio(){
    try{
      if(_arHasNativeMic() && typeof window.Android.stopNativeMicCapture === 'function'){
        window.Android.stopNativeMicCapture();
        window.onNativeAudioChunk = null;
      }
    }catch(_){}
    try{ if(_arRecAudioProc){ _arRecAudioProc.disconnect(); _arRecAudioProc.onaudioprocess = null; } }catch(_){}
    try{ if(_arRecAudioSrc) _arRecAudioSrc.disconnect(); }catch(_){}
    try{ if(_arRecAudioCtx) _arRecAudioCtx.close().catch(()=>{}); }catch(_){}
    if(_arRecAudioTrack){
      try{ _arRecAudioTrack.stop(); }catch(_){}
    }
    _arRecAudioProc = null;
    _arRecAudioSrc = null;
    _arRecAudioCtx = null;
    _arRecAudioTrack = null;
  }

  function _teardownArWebCodecs(){
    _cleanupArAudio();
    try{ if(_arRecVideoEncoder && _arRecVideoEncoder.state !== 'closed') _arRecVideoEncoder.close(); }catch(_){}
    try{ if(_arRecAudioEncoder && _arRecAudioEncoder.state !== 'closed') _arRecAudioEncoder.close(); }catch(_){}
    _arRecVideoEncoder = null;
    _arRecAudioEncoder = null;
    _arRecMuxer = null;
    _arRecVideoChunksCache = [];
    _arRecUseWebCodecs = false;
  }

  async function _requestMicReadyIfNative(){
    if(!_arHasNativeMic()) return true;
    if(!window.Android || typeof window.Android.requestMicPermission !== 'function') return true;
    return await new Promise(resolve => {
      let settled = false;
      const timer = setTimeout(() => {
        if(!settled){ settled = true; resolve(false); }
      }, 2500);
      const prev = window.onMicPermissionResult;
      window.onMicPermissionResult = (granted) => {
        try{ if(typeof prev === 'function') prev(granted); }catch(_){}
        if(!settled){
          settled = true;
          clearTimeout(timer);
          resolve(!!granted);
        }
      };
      try{ window.Android.requestMicPermission(); }catch(_){
        clearTimeout(timer);
        resolve(false);
      }
    });
  }

  async function _startArWebCodecs(micAllowed){
    const { Muxer, ArrayBufferTarget } = window.Mp4Muxer;
    const useNativeMic = _arHasNativeMic() && micAllowed;
    let audioRate = 44100;
    let audioCh = 1;
    let hasAudio = false;

    if(typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined'){
      if(useNativeMic){
        hasAudio = true;
      } else if(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function'){
        try{
          const aStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          const at = aStream.getAudioTracks()[0];
          if(at){
            _arRecAudioTrack = at;
            _arRecAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
            _arRecAudioSrc = _arRecAudioCtx.createMediaStreamSource(new MediaStream([at]));
            audioRate = _arRecAudioCtx.sampleRate;
            audioCh = Math.max(1, Math.min(2, _arRecAudioSrc.channelCount || 1));
            hasAudio = true;
          }
        }catch(_){
          hasAudio = false;
        }
      }
    }

    _arRecMuxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: {
        codec: 'avc',
        width: _arRecW,
        height: _arRecH,
        colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false }
      },
      audio: hasAudio ? { codec: 'aac', numberOfChannels: audioCh, sampleRate: audioRate } : undefined,
      fastStart: 'in-memory',
      firstTimestampBehavior: 'offset'
    });

    _arRecVideoChunksCache = [];
    _arRecVideoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        const fixedMeta = meta ? { ...meta } : {};
        if(!fixedMeta.decoderConfig){
          fixedMeta.decoderConfig = { codec: 'avc1.42001f', codedWidth: _arRecW, codedHeight: _arRecH };
        } else if(!fixedMeta.decoderConfig.colorSpace){
          fixedMeta.decoderConfig = { ...fixedMeta.decoderConfig };
        }
        if(!fixedMeta.decoderConfig.colorSpace){
          fixedMeta.decoderConfig.colorSpace = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };
        }
        const dur = (typeof chunk.duration === 'number' && chunk.duration >= 0) ? chunk.duration : Math.round(1e6 / AR_REC_FPS);
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        _arRecVideoChunksCache.push({ data, type: chunk.type, timestamp: chunk.timestamp, duration: dur, meta: fixedMeta });
        _arRecMuxer.addVideoChunkRaw(data, chunk.type, chunk.timestamp, dur, fixedMeta);
      },
      error: e => console.error('AR VideoEncoder error:', e)
    });
    _arRecVideoEncoder.configure({
      codec: 'avc1.42001f',
      width: _arRecW,
      height: _arRecH,
      bitrate: 5_000_000,
      framerate: AR_REC_FPS
    });

    _arRecAudioFailed = false;
    if(hasAudio){
      _arRecAudioEncoder = new AudioEncoder({
        output: (chunk, meta) => _arRecMuxer.addAudioChunk(chunk, meta),
        error: e => {
          console.warn('AR AudioEncoder error:', e);
          _arRecAudioFailed = true;
        }
      });
      _arRecAudioEncoder.configure({
        codec: 'mp4a.40.2',
        numberOfChannels: audioCh,
        sampleRate: audioRate,
        bitrate: 128000
      });
      _arRecAudioSamples = 0;

      if(useNativeMic){
        window.onNativeAudioChunk = (b64Pcm) => {
          if(!_arRecActive || !_arRecUseWebCodecs || !_arRecAudioEncoder || _arRecAudioEncoder.state !== 'configured') return;
          try{
            const bin = atob(b64Pcm);
            const len = bin.length;
            const bytes = new Uint8Array(len);
            for(let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
            const view = new DataView(bytes.buffer);
            const nSamp = len / 2;
            const f32 = new Float32Array(nSamp);
            for(let i = 0; i < nSamp; i++) f32[i] = view.getInt16(i * 2, true) / 32768;
            const frames = nSamp / audioCh;
            const tsUs = Math.round((_arRecAudioSamples / audioRate) * 1e6);
            const ad = new AudioData({ format: 'f32', sampleRate: audioRate, numberOfFrames: frames, numberOfChannels: audioCh, timestamp: tsUs, data: f32 });
            _arRecAudioEncoder.encode(ad);
            ad.close();
            _arRecAudioSamples += frames;
          }catch(_){}
        };
        window.onNativeMicError = () => { _arRecAudioFailed = true; };
        window.Android.startNativeMicCapture();
      } else if(_arRecAudioSrc && _arRecAudioCtx){
        _arRecAudioProc = _arRecAudioCtx.createScriptProcessor(4096, audioCh, audioCh);
        _arRecAudioProc.onaudioprocess = (ev) => {
          if(!_arRecActive || !_arRecAudioEncoder || _arRecAudioEncoder.state !== 'configured') return;
          const inp = ev.inputBuffer;
          const frames = inp.length;
          const nCh = inp.numberOfChannels;
          const inter = new Float32Array(frames * nCh);
          for(let c = 0; c < nCh; c++){
            const chD = inp.getChannelData(c);
            for(let i = 0; i < frames; i++) inter[i * nCh + c] = chD[i];
          }
          const tsUs = Math.round((_arRecAudioSamples / audioRate) * 1e6);
          try{
            const ad = new AudioData({ format: 'f32', sampleRate: audioRate, numberOfFrames: frames, numberOfChannels: nCh, timestamp: tsUs, data: inter });
            _arRecAudioEncoder.encode(ad);
            ad.close();
          }catch(_){}
          _arRecAudioSamples += frames;
        };
        _arRecAudioSrc.connect(_arRecAudioProc);
        const gain0 = _arRecAudioCtx.createGain();
        gain0.gain.value = 0;
        _arRecAudioProc.connect(gain0);
        gain0.connect(_arRecAudioCtx.destination);
      }
    }

    _arRecUseWebCodecs = true;
    _arRecEncodeCount = 0;
    _arRecMime = 'video/mp4';
    _arRecStartPerfMs = performance.now();
    _arRecLastEncodeMs = 0;
  }

  async function _startArLegacyRecorder(){
    if(typeof _arRecCanvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined'){
      throw new Error('Perangkat tidak mendukung perekaman video canvas');
    }
    const stream = _arRecCanvas.captureStream(AR_REC_FPS);
    const tracks = stream.getVideoTracks();
    if(!_arHasNativeMic() && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function'){
      try{
        const aStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const at = aStream.getAudioTracks()[0];
        if(at){ _arRecAudioTrack = at; tracks.push(at); }
      }catch(_){}
    }
    const combined = new MediaStream(tracks);
    const candidates = ['video/mp4;codecs=avc1,mp4a', 'video/mp4;codecs=h264,aac', 'video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm'];
    const chosen = candidates.find(c => { try{ return MediaRecorder.isTypeSupported(c); }catch(_){ return false; } }) || 'video/webm';
    _arRecMime = chosen.split(';')[0];
    _arRecChunks = [];
    _arRecMediaRecorder = new MediaRecorder(combined, { mimeType: chosen });
    _arRecMediaRecorder.ondataavailable = e => { if(e.data && e.data.size > 0) _arRecChunks.push(e.data); };
    _arRecMediaRecorder.onstop = () => {
      const ext = _arRecMime === 'video/mp4' ? 'mp4' : 'webm';
      const blob = new Blob(_arRecChunks, { type: _arRecMime });
      _arRecChunks = [];
      _cleanupArAudio();
      if(blob.size > 0) _saveArVideoBlob(blob, ext, _arRecMime);
    };
    if(_arRecMime === 'video/mp4') _arRecMediaRecorder.start();
    else _arRecMediaRecorder.start(1000);
    _arRecUseWebCodecs = false;
  }

  async function _stopArWebCodecs(){
    _cleanupArAudio();
    try{ if(_arRecVideoEncoder && _arRecVideoEncoder.state !== 'closed') await _arRecVideoEncoder.flush(); }catch(e){ console.warn('AR flush video:', e); }
    try{ if(_arRecAudioEncoder && _arRecAudioEncoder.state !== 'closed') await _arRecAudioEncoder.flush(); }catch(e){ console.warn('AR flush audio:', e); _arRecAudioFailed = true; }

    try{
      if(_arRecMuxer) _arRecMuxer.finalize();
      const buf = _arRecMuxer ? _arRecMuxer.target.buffer : null;
      if(buf && buf.byteLength > 0){
        await _saveArVideoBlob(new Blob([buf], { type: 'video/mp4' }), 'mp4', 'video/mp4');
      } else {
        throw new Error('buffer kosong');
      }
    }catch(e){
      console.warn('AR finalize muxer gagal, coba video-only:', e);
      try{
        const { Muxer, ArrayBufferTarget } = window.Mp4Muxer;
        const fbMuxer = new Muxer({
          target: new ArrayBufferTarget(),
          video: { codec: 'avc', width: _arRecW, height: _arRecH, colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false } },
          fastStart: 'in-memory',
          firstTimestampBehavior: 'offset'
        });
        for(const item of _arRecVideoChunksCache){
          fbMuxer.addVideoChunkRaw(item.data, item.type, item.timestamp, item.duration, item.meta);
        }
        fbMuxer.finalize();
        const fbBuf = fbMuxer.target.buffer;
        if(fbBuf && fbBuf.byteLength > 0){
          _arRecAudioFailed = true;
          await _saveArVideoBlob(new Blob([fbBuf], { type: 'video/mp4' }), 'mp4', 'video/mp4');
        }
      }catch(fbErr){
        console.error('AR fallback video-only gagal:', fbErr);
        if(typeof showToast === 'function') showToast('Gagal menyimpan rekaman AR');
      }
    } finally {
      _teardownArWebCodecs();
    }
  }

  window.startArRecording = async function(){
    if(_arRecActive || _arRecStarting || !window.arMapsActive) return;
    _arRecStarting = true;
    window.arDismissRecDonePill();
    _syncArRecUi();

    try{
      const dims = _calcArRecDims();
      _arRecW = dims.w;
      _arRecH = dims.h;
      if(!_arRecCanvas) _arRecCanvas = document.createElement('canvas');
      _arRecCanvas.width = _arRecW;
      _arRecCanvas.height = _arRecH;
      _arRecCtx = _arRecCanvas.getContext('2d');
      _drawArRecFrame(performance.now());

      const micAllowed = await _requestMicReadyIfNative();
      if(!window.arMapsActive){
        _arRecStarting = false;
        _syncArRecUi();
        return;
      }

      if(_arWebCodecsOk()){
        try{
          await _startArWebCodecs(micAllowed);
        }catch(wcErr){
          console.warn('AR WebCodecs gagal, fallback MediaRecorder:', wcErr);
          _teardownArWebCodecs();
          await _startArLegacyRecorder();
        }
      } else {
        await _startArLegacyRecorder();
      }

      _arRecActive = true;
      _arRecStarting = false;
      _arRecStartMs = Date.now();
      clearInterval(_arRecTimerId);
      _arRecTimerId = setInterval(_updArRecTimer, 500);
      _syncArRecUi();
      _updArRecTimer();
      if(typeof showToast === 'function') showToast('🔴 Merekam Mode AR (kamera + peta + HUD)');
    }catch(err){
      _arRecActive = false;
      _arRecStarting = false;
      _teardownArWebCodecs();
      _syncArRecUi();
      if(typeof showToast === 'function') showToast('Gagal mulai rekam AR: ' + (err.message || err));
    }
  };

  window.stopArRecording = function(){
    if(!_arRecActive) return;
    _arRecActive = false;
    clearInterval(_arRecTimerId);
    _arRecTimerId = null;
    _syncArRecUi();
    if(typeof showToast === 'function') showToast('Menyimpan video AR…');
    if(_arRecUseWebCodecs){
      _stopArWebCodecs();
    } else if(_arRecMediaRecorder && _arRecMediaRecorder.state !== 'inactive'){
      try{ _arRecMediaRecorder.stop(); }catch(_){ _cleanupArAudio(); }
    } else {
      _cleanupArAudio();
    }
  };

  window.toggleArRecording = function(){
    if(_arRecActive) window.stopArRecording();
    else window.startArRecording();
  };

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

      if(typeof _setUserPannedMap === 'function') _setUserPannedMap(false);
      window._syncArMapsUi();
      _syncArRecUi();
      window._applyArRoadScaleToMap(true);
      _resizeMapSoon();
      _attachSensors();
      _startCameraStream();
      _startLoop();
      _syncArHudDom(performance.now());
      _syncArMiniMapFollow(performance.now(), true);
      if(typeof _markFeatureDiscovered === 'function') _markFeatureDiscovered('ar_maps');
      if(typeof window._arTrackSessionStat === 'function') window._arTrackSessionStat();
      if(!silent && typeof showToast === 'function'){
        const modeTxt = window.arMapViewMode === 'geoar'
          ? 'GeoAR'
          : (window.arMapViewMode === 'spatial'
            ? 'Proyeksi AR'
            : (window.arMapViewMode === 'blend' ? 'Peta Transparan' : (window.arMapViewMode === 'hud' ? 'HUD Saja' : 'Mini-Map')));
        showToast(`📷 Mode AR Kamera + Maps aktif (${modeTxt})`);
      }
    } else {
      if(_arRecActive) window.stopArRecording();
      window.arDismissRecDonePill();
      window.arMapsActive = false;
      _arSearchOpen = false;
      _stopLoop();
      _detachSensors();
      _stopCameraStream();
      _showPermCard(false);
      window._applyArRoadScaleToMap(false);
      window._arDisplayPos = null;
      try{
        if(typeof userMarker !== 'undefined' && userMarker && typeof userLat === 'number' && typeof userLng === 'number'){
          userMarker.setLngLat([userLng, userLat]);
        }
      }catch(_){}
      _syncArRecUi();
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
    if(typeof _setUserPannedMap === 'function') _setUserPannedMap(false);
    window._syncArMapsUi();
    window._applyArRoadScaleToMap(true);
    _resizeMapSoon();
    _syncArMiniMapFollow(performance.now(), true);
    if(typeof showToast === 'function'){
      const names = {
        geoar: '🧭 GeoAR (Chevron 3D + Pin Tujuan)',
        spatial: '✨ Proyeksi AR Jalan (Kamera Penuh)',
        minimap: '🗺️ AR + Mini-Map Live',
        blend: '🔮 AR + Peta Transparan di layar kamera',
        hud: '🎯 AR HUD Saja (Kamera Penuh)'
      };
      showToast(names[next] || next);
    }
  };

  window.cycleArMapOpacity = function(){
    const idx = OPACITY_STEPS.findIndex(v => Math.abs(v - _arOpacity) < 0.06);
    _arOpacity = OPACITY_STEPS[(idx + 1) % OPACITY_STEPS.length];
    _save(AR_OPACITY_KEY, _arOpacity);
    if(window.arMapViewMode !== 'blend'){
      window.arMapViewMode = 'blend';
      _save(AR_VIEW_KEY, 'blend');
    }
    window._syncArMapsUi();
    window._applyArRoadScaleToMap(true);
    if(typeof showToast === 'function'){
      showToast(`🔮 Ketebalan peta AR: ${Math.round(_arOpacity * 100)}%`);
    }
  };

  window.toggleArMapHorizontal = function(){
    _arMapFlat = !_arMapFlat;
    window._arMapFlatActive = _arMapFlat;
    _save(AR_MAP_FLAT_KEY, _arMapFlat ? '1' : '0');
    if(window.arMapViewMode !== 'blend'){
      window.arMapViewMode = 'blend';
      _save(AR_VIEW_KEY, 'blend');
    }
    if(typeof _setUserPannedMap === 'function') _setUserPannedMap(false);
    window._syncArMapsUi();
    window._applyArRoadScaleToMap(true);
    _resizeMapSoon();
    _syncArMiniMapFollow(performance.now(), true);
    if(typeof showToast === 'function'){
      showToast(_arMapFlat
        ? '🗺️ Peta Transparan: Tegak penuh layar'
        : '🛣️ Peta Transparan: Horizontal mengikuti bidang jalan');
    }
  };

  window.cycleArRoadScale = function(){
    const idx = ROAD_SCALES.findIndex(s => s.id === _arRoadScaleId);
    const next = ROAD_SCALES[(idx + 1) % ROAD_SCALES.length];
    _arRoadScaleId = next.id;
    _save(AR_ROAD_SCALE_KEY, _arRoadScaleId);
    if(typeof _setUserPannedMap === 'function') _setUserPannedMap(false);
    window._syncArMapsUi();
    window._applyArRoadScaleToMap(true);
    _syncArMiniMapFollow(performance.now(), true);
    if(typeof showToast === 'function'){
      const desc = next.id === 'extra'
        ? 'Jalan ekstra lebar + zoom dekat'
        : (next.id === 'wide' ? 'Jalan diperluas (rekomendasi)' : 'Ukuran jalan standar AR');
      showToast(`🛣️ ${next.label} · ${desc}`);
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
    if(typeof _setUserPannedMap === 'function') _setUserPannedMap(false);
    _syncArMiniMapFollow(performance.now(), true);
    if(typeof showToast === 'function'){
      showToast('🎯 Horizon & arah AR dikalibrasi');
    }
  };

  window.closeArSearchBar = function(){
    if(!_arSearchOpen) return;
    _arSearchOpen = false;
    window._syncArMapsUi();
    try{ if(typeof hideSearchResults === 'function') hideSearchResults(); }catch(_){}
  };

  window.arToggleSearchBar = function(){
    if(!window.arMapsActive) return;
    _arSearchOpen = !_arSearchOpen;
    window._syncArMapsUi();
    if(_arSearchOpen){
      setTimeout(() => {
        const inp = document.getElementById('navSearchInput');
        if(inp) inp.focus();
      }, 60);
    } else {
      try{ if(typeof hideSearchResults === 'function') hideSearchResults(); }catch(_){}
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

  // Pastikan stream kamera & rekaman dilepas bersih saat halaman ditutup
  window.addEventListener('pagehide', () => {
    if(window.arMapsActive) window.setArMapsMode(false, { silent: true });
  });
})();
