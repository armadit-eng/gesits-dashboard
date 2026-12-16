// ═════════════════════════════════════════════════════════════════════════════
// GESITS TOURING POSTER GENERATOR ("Selesai Touring -> Poster Perjalanan")
// Mendukung Mode: Asli, Tema Touring (Beach / Mountain / Night / Eco / Sunset),
// dan Transparan (true-alpha PNG overlay), plus Peta Rute (Standar/Satelit/Gelap/Rute),
// Stiker, Foto Latar, Judul Kustom, Simpan PNG & Bagikan.
// ═════════════════════════════════════════════════════════════════════════════
(function(){
  const POSTER_W = 840;
  const POSTER_H = 1080;

  const THEMES = {
    beach: {
      id: 'beach',
      name: 'Beach Ride',
      sub: 'Pesisir & Langit Cerah',
      skyTop: '#bae6fd',
      skyMid: '#e0f2fe',
      groundTop: '#38bdf8',
      groundBot: '#fef3c7',
      roadCol: '#334155',
      ink: '#0f172a',
      muted: '#475569',
      titleCol: '#0f172a',
      titleAccent: '#f97316',
      cardBg: 'rgba(255,255,255,0.92)',
      cardStroke: 'rgba(15,23,42,0.12)',
      badgeBg: '#ffffff',
      badgeTxt: '#0f172a',
      statColors: ['#0284c7', '#10b981', '#0f766e', '#ea580c'],
      routeCol: '#ef4444'
    },
    mountain: {
      id: 'mountain',
      name: 'Mountain Ride',
      sub: 'Pegunungan & Kabut Pagi',
      skyTop: '#cbd5e1',
      skyMid: '#e2e8f0',
      groundTop: '#166534',
      groundBot: '#064e3b',
      roadCol: '#1e293b',
      ink: '#0f172a',
      muted: '#475569',
      titleCol: '#0f172a',
      titleAccent: '#059669',
      cardBg: 'rgba(255,255,255,0.92)',
      cardStroke: 'rgba(15,23,42,0.12)',
      badgeBg: '#ecfdf5',
      badgeTxt: '#065f46',
      statColors: ['#059669', '#0284c7', '#4f46e5', '#d97706'],
      routeCol: '#10b981'
    },
    night: {
      id: 'night',
      name: 'Night Neon',
      sub: 'Cockpit Gelap & Glow EV',
      skyTop: '#030712',
      skyMid: '#0f172a',
      groundTop: '#0b1120',
      groundBot: '#020617',
      roadCol: '#1e293b',
      ink: '#f8fafc',
      muted: '#94a3b8',
      titleCol: '#f8fafc',
      titleAccent: '#00e676',
      cardBg: 'rgba(15,23,42,0.88)',
      cardStroke: 'rgba(56,189,248,0.28)',
      badgeBg: 'rgba(0,230,118,0.16)',
      badgeTxt: '#6ee7b7',
      statColors: ['#00e676', '#38bdf8', '#a855f7', '#f59e0b'],
      routeCol: '#00e676'
    },
    eco: {
      id: 'eco',
      name: 'Eco Forest',
      sub: 'Hijau Segar Nol Emisi',
      skyTop: '#dcfce7',
      skyMid: '#f0fdf4',
      groundTop: '#22c55e',
      groundBot: '#15803d',
      roadCol: '#1e293b',
      ink: '#052e16',
      muted: '#3f6212',
      titleCol: '#052e16',
      titleAccent: '#16a34a',
      cardBg: 'rgba(255,255,255,0.93)',
      cardStroke: 'rgba(21,128,61,0.18)',
      badgeBg: '#dcfce7',
      badgeTxt: '#166534',
      statColors: ['#16a34a', '#0d9488', '#0284c7', '#ca8a04'],
      routeCol: '#16a34a'
    },
    sunset: {
      id: 'sunset',
      name: 'Sunset Cruise',
      sub: 'Senja Emas Touring',
      skyTop: '#fde68a',
      skyMid: '#fdba74',
      groundTop: '#ea580c',
      groundBot: '#7c2d12',
      roadCol: '#292524',
      ink: '#1c1917',
      muted: '#57534e',
      titleCol: '#431407',
      titleAccent: '#ea580c',
      cardBg: 'rgba(255,251,235,0.92)',
      cardStroke: 'rgba(194,65,12,0.18)',
      badgeBg: '#ffedd5',
      badgeTxt: '#9a3412',
      statColors: ['#ea580c', '#d97706', '#0284c7', '#16a34a'],
      routeCol: '#f97316'
    }
  };

  const STICKERS = [
    { id: 'ev', icon: '⚡', label: '100% Listrik' },
    { id: 'climb', icon: '🏔️', label: 'Penakluk Tanjakan' },
    { id: 'regen', icon: '♻️', label: 'Regen Aktif' },
    { id: 'konvoi', icon: '👥', label: 'Konvoi Bareng' },
    { id: 'ar', icon: '🔮', label: 'Mode AR' },
    { id: 'finisher', icon: '🏁', label: 'Touring Finisher' }
  ];

  const _state = {
    trip: null,
    styleMode: 'tema', // 'asli' | 'tema' | 'transparan'
    themeId: 'beach',
    mapStyle: 'standard', // 'standard' | 'satellite' | 'dark' | 'none'
    activeTab: 'tema', // 'tema' | 'peta' | 'stiker' | 'judul'
    title: 'TOURING RIDE',
    subtitle: 'LAPORAN TOURING',
    dest: '',
    ridersCount: 1,
    stickers: new Set(['ev', 'finisher']),
    bgPhotoImg: null,
    tileCache: new Map(),
    renderSeq: 0
  };

  function _normalizeTripInput(src){
    if(src === 'sum' && typeof _tripSum !== 'undefined' && _tripSum){
      const s = _tripSum;
      let path = (typeof tripPath !== 'undefined' && Array.isArray(tripPath) && tripPath.length >= 2) ? tripPath : [];
      if(path.length < 2 && typeof getTripHistory === 'function'){
        const hist = getTripHistory() || [];
        if(hist[0] && Array.isArray(hist[0].path) && hist[0].path.length >= 2){
          const dt = Math.abs(new Date(hist[0].date || 0).getTime() - (s.ts || Date.now()));
          if(dt < 300000) path = hist[0].path;
        }
      }
      return {
        date: new Date(s.ts || Date.now()).toISOString(),
        distance: Number(s.km) || 0,
        durationSec: (Number(s.min) || 0) * 60,
        efficiency: s.whKm != null ? Number(s.whKm) : null,
        energyWh: Number(s.wh) || 0,
        regenWh: Number(s.regen) || 0,
        maxSpeed: (typeof tripMaxSpeed === 'number') ? tripMaxSpeed : (Number(s.avg) || 0),
        avgSpeed: Number(s.avg) || 0,
        upM: Number(s.up) || 0,
        dnM: Number(s.dn) || 0,
        dest: s.dest || (typeof destLabel === 'string' ? destLabel : ''),
        path
      };
    }
    if(src === 'current' || src == null){
      const dist = (typeof getTripKm === 'function') ? getTripKm() : 0;
      const avgSpd = (typeof tripSpeedCount !== 'undefined' && tripSpeedCount > 0) ? (tripSpeedSum / tripSpeedCount) : 0;
      const durSec = (typeof tripMovingMs !== 'undefined' && tripMovingMs > 0) ? Math.round(tripMovingMs / 1000) : 0;
      return {
        date: new Date().toISOString(),
        distance: dist,
        durationSec: durSec,
        efficiency: (dist > 0.1 && typeof tripEnergyWh !== 'undefined' && tripEnergyWh > 0) ? (tripEnergyWh / dist) : null,
        energyWh: (typeof tripEnergyWh === 'number') ? tripEnergyWh : 0,
        regenWh: (typeof tripRegenWh === 'number') ? tripRegenWh : 0,
        maxSpeed: (typeof tripMaxSpeed === 'number') ? tripMaxSpeed : 0,
        avgSpeed: avgSpd,
        upM: 0,
        dnM: 0,
        dest: (typeof destLabel === 'string' ? destLabel : ''),
        path: (typeof tripPath !== 'undefined' && Array.isArray(tripPath)) ? tripPath : []
      };
    }
    const hist = (typeof getTripHistory === 'function') ? (getTripHistory() || []) : [];
    const t = (typeof src === 'number') ? hist[src] : src;
    if(!t) return null;
    const durMin = (typeof getTripDurationMin === 'function') ? getTripDurationMin(t) : ((t.durationSec || 0) / 60);
    return {
      date: t.date || new Date().toISOString(),
      distance: Number(t.distance) || 0,
      durationSec: durMin != null ? Math.round(durMin * 60) : 0,
      efficiency: t.efficiency != null ? Number(t.efficiency) : null,
      energyWh: Number(t.energyWh) || 0,
      regenWh: Number(t.regenWh) || 0,
      maxSpeed: Number(t.maxSpeed) || 0,
      avgSpeed: Number(t.avgSpeed) || 0,
      upM: Number(t.upM) || 0,
      dnM: Number(t.dnM) || 0,
      dest: t.dest || t.destLabel || '',
      path: Array.isArray(t.path) ? t.path : []
    };
  }

  function _guessDefaultTitle(t){
    const hr = new Date(t.date || Date.now()).getHours();
    const d = Number(t.distance) || 0;
    if(hr >= 5 && hr <= 9) return 'SUNMORI RIDE';
    if(hr >= 18 || hr < 5) return 'NIGHT RIDE';
    if(d >= 25) return 'TOURING JAUH';
    if((t.upM || 0) >= 120) return 'MOUNTAIN RIDE';
    return 'GESITS RIDE';
  }

  function _cleanPath(raw){
    if(!Array.isArray(raw)) return [];
    return raw
      .map(p => [Number(p[0]), Number(p[1])])
      .filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90);
  }

  // Slippy map tile helpers (OSM / Carto Dark / Esri Satellite)
  function _lonToTileX(lon, z){ return ((lon + 180) / 360) * Math.pow(2, z); }
  function _latToTileY(lat, z){
    const r = Math.max(-85, Math.min(85, lat)) * Math.PI / 180;
    return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * Math.pow(2, z);
  }

  function _tileUrl(style, z, x, y){
    const n = Math.pow(2, z);
    const wx = ((x % n) + n) % n;
    if(y < 0 || y >= n) return null;
    if(style === 'satellite'){
      return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${wx}`;
    }
    if(style === 'dark'){
      return `https://a.basemaps.cartocdn.com/dark_all/${z}/${wx}/${y}.png`;
    }
    return `https://tile.openstreetmap.org/${z}/${wx}/${y}.png`;
  }

  function _loadTileImg(url){
    if(!url) return Promise.resolve(null);
    if(_state.tileCache.has(url)) return _state.tileCache.get(url);
    const p = new Promise(resolve => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const timer = setTimeout(() => resolve(null), 4500);
      img.onload = () => { clearTimeout(timer); resolve(img); };
      img.onerror = () => { clearTimeout(timer); resolve(null); };
      img.src = url;
    });
    _state.tileCache.set(url, p);
    return p;
  }

  async function _drawRouteMapCard(ctx, x, y, w, h, path, mapStyle, theme, transparentMode){
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 24);
    ctx.clip();

    const isNone = mapStyle === 'none';
    if(!isNone){
      ctx.fillStyle = mapStyle === 'dark' ? '#0f172a' : (mapStyle === 'satellite' ? '#1e293b' : '#e2e8f0');
      ctx.fillRect(x, y, w, h);
    } else if(!transparentMode){
      ctx.fillStyle = theme.id === 'night' ? 'rgba(15,23,42,0.72)' : 'rgba(255,255,255,0.55)';
      ctx.fillRect(x, y, w, h);
    }

    if(path.length >= 2){
      let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
      for(const [lo, la] of path){
        if(lo < minLon) minLon = lo;
        if(lo > maxLon) maxLon = lo;
        if(la < minLat) minLat = la;
        if(la > maxLat) maxLat = la;
      }
      const padLon = Math.max((maxLon - minLon) * 0.18, 0.003);
      const padLat = Math.max((maxLat - minLat) * 0.18, 0.003);
      const bMinLon = minLon - padLon, bMaxLon = maxLon + padLon;
      const bMinLat = minLat - padLat, bMaxLat = maxLat + padLat;

      // Pilih zoom optimal agar kotak w x h terisi pas
      let chosenZ = 13;
      for(let z = 16; z >= 5; z--){
        const pxW = (_lonToTileX(bMaxLon, z) - _lonToTileX(bMinLon, z)) * 256;
        const pxH = (_latToTileY(bMinLat, z) - _latToTileY(bMaxLat, z)) * 256;
        if(pxW <= w * 0.92 && pxH <= h * 0.92){
          chosenZ = z;
          break;
        }
      }

      const cxLon = (bMinLon + bMaxLon) * 0.5;
      const cxLat = (bMinLat + bMaxLat) * 0.5;
      const centerTX = _lonToTileX(cxLon, chosenZ);
      const centerTY = _latToTileY(cxLat, chosenZ);

      const projectPt = (lon, lat) => {
        const tx = _lonToTileX(lon, chosenZ);
        const ty = _latToTileY(lat, chosenZ);
        return [
          x + w * 0.5 + (tx - centerTX) * 256,
          y + h * 0.5 + (ty - centerTY) * 256
        ];
      };

      // Gambar tiles nyata jika mapStyle !== 'none'
      let tilesLoaded = false;
      if(!isNone){
        const txMin = Math.floor(centerTX - (w * 0.5) / 256);
        const txMax = Math.floor(centerTX + (w * 0.5) / 256);
        const tyMin = Math.floor(centerTY - (h * 0.5) / 256);
        const tyMax = Math.floor(centerTY + (h * 0.5) / 256);
        const jobs = [];
        for(let tx = txMin; tx <= txMax; tx++){
          for(let ty = tyMin; ty <= tyMax; ty++){
            const url = _tileUrl(mapStyle, chosenZ, tx, ty);
            if(url){
              jobs.push(_loadTileImg(url).then(img => ({ img, tx, ty })));
            }
          }
        }
        const results = await Promise.all(jobs);
        for(const r of results){
          if(r.img){
            const dx = x + w * 0.5 + (r.tx - centerTX) * 256;
            const dy = y + h * 0.5 + (r.ty - centerTY) * 256;
            try{
              ctx.drawImage(r.img, dx, dy, 256.5, 256.5);
              tilesLoaded = true;
            }catch(_){}
          }
        }
      }

      // Fallback grid halus jika offline atau style 'none'
      if(!tilesLoaded && !isNone){
        ctx.strokeStyle = mapStyle === 'dark' ? 'rgba(148,163,184,0.14)' : 'rgba(15,23,42,0.08)';
        ctx.lineWidth = 1;
        for(let gx = x; gx < x + w; gx += 42){
          ctx.beginPath(); ctx.moveTo(gx, y); ctx.lineTo(gx, y + h); ctx.stroke();
        }
        for(let gy = y; gy < y + h; gy += 42){
          ctx.beginPath(); ctx.moveTo(x, gy); ctx.lineTo(x + w, gy); ctx.stroke();
        }
      }

      // Gambar polyline rute
      const pts = path.map(([lo, la]) => projectPt(lo, la));
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // Outline putih/gelap kontras
      ctx.beginPath();
      pts.forEach((p, idx) => idx === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1]));
      ctx.strokeStyle = mapStyle === 'dark' || transparentMode ? 'rgba(2,6,23,0.75)' : 'rgba(255,255,255,0.92)';
      ctx.lineWidth = 11;
      ctx.stroke();

      // Garis rute utama
      ctx.beginPath();
      pts.forEach((p, idx) => idx === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1]));
      ctx.strokeStyle = theme.routeCol || '#ef4444';
      ctx.lineWidth = 6;
      ctx.stroke();
      ctx.restore();

      // Pin Start (hijau) & Pin Finish (merah bendera)
      const [sx, sy] = pts[0];
      const [ex, ey] = pts[pts.length - 1];
      _drawMapPin(ctx, sx, sy, '#10b981', 'S');
      _drawMapPin(ctx, ex, ey, '#ef4444', '🏁');
    } else {
      ctx.fillStyle = transparentMode ? '#f8fafc' : theme.muted;
      ctx.font = '700 20px -apple-system,BlinkMacSystemFont,sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Rute GPS tidak tersedia pada trip ini', x + w * 0.5, y + h * 0.5);
    }

    ctx.restore();

    // Frame border peta
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 24);
    ctx.lineWidth = 4;
    ctx.strokeStyle = transparentMode ? 'rgba(255,255,255,0.65)' : '#ffffff';
    ctx.stroke();
    ctx.restore();
  }

  function _drawMapPin(ctx, x, y, color, text){
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y - 14, 15, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x - 7, y - 4);
    ctx.lineTo(x + 7, y - 4);
    ctx.lineTo(x, y + 6);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = '800 13px -apple-system,BlinkMacSystemFont,sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y - 13);
    ctx.restore();
  }

  function _drawThemeIllustration(ctx, W, H, theme){
    // Gradasi langit
    const sky = ctx.createLinearGradient(0, 0, 0, H * 0.56);
    sky.addColorStop(0, theme.skyTop);
    sky.addColorStop(1, theme.skyMid);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Matahari / Bulan
    if(theme.id === 'beach' || theme.id === 'sunset' || theme.id === 'eco'){
      ctx.save();
      const sunX = W * 0.77, sunY = 178;
      const gSun = ctx.createRadialGradient(sunX, sunY, 12, sunX, sunY, 92);
      gSun.addColorStop(0, theme.id === 'sunset' ? '#fef08a' : '#fde047');
      gSun.addColorStop(1, 'rgba(253,224,71,0)');
      ctx.fillStyle = gSun;
      ctx.beginPath(); ctx.arc(sunX, sunY, 92, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = theme.id === 'sunset' ? '#fb923c' : '#facc15';
      ctx.beginPath(); ctx.arc(sunX, sunY, 44, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    } else if(theme.id === 'night'){
      ctx.save();
      for(let i = 0; i < 28; i++){
        const sx = ((i * 137) % (W - 40)) + 20;
        const sy = ((i * 73) % 340) + 20;
        ctx.fillStyle = 'rgba(226,232,240,0.55)';
        ctx.beginPath(); ctx.arc(sx, sy, (i % 3) + 1, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }

    // Siluet gunung / bukit untuk mountain / eco / sunset
    if(theme.id === 'mountain' || theme.id === 'eco' || theme.id === 'sunset'){
      ctx.save();
      ctx.fillStyle = theme.id === 'mountain' ? 'rgba(51,65,85,0.22)' : (theme.id === 'eco' ? 'rgba(22,163,74,0.18)' : 'rgba(154,52,18,0.22)');
      ctx.beginPath();
      ctx.moveTo(0, H * 0.62);
      ctx.lineTo(180, H * 0.44);
      ctx.lineTo(360, H * 0.56);
      ctx.lineTo(590, H * 0.40);
      ctx.lineTo(W, H * 0.54);
      ctx.lineTo(W, H);
      ctx.lineTo(0, H);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Laut / daratan bawah
    const gnd = ctx.createLinearGradient(0, H * 0.54, 0, H);
    gnd.addColorStop(0, theme.groundTop);
    gnd.addColorStop(1, theme.groundBot);
    ctx.fillStyle = gnd;
    ctx.fillRect(0, H * 0.54, W, H * 0.46);

    // Aksen ombak pantai atau daun palem
    if(theme.id === 'beach'){
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 4;
      for(let r = 0; r < 3; r++){
        const wy = H * 0.60 + r * 36;
        ctx.beginPath();
        for(let px = 0; px <= W; px += 20){
          const py = wy + Math.sin(px * 0.03 + r) * 6;
          if(px === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
      // Siluet pohon kelapa di pinggir kanan & kiri
      _drawPalm(ctx, 48, H * 0.84, 1);
      _drawPalm(ctx, W - 46, H * 0.42, -1);
      ctx.restore();
    }

    // Jalan aspal bawah ala Touring Go
    ctx.save();
    ctx.fillStyle = theme.roadCol;
    ctx.fillRect(0, H - 64, W, 64);
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 4;
    ctx.setLineDash([22, 18]);
    ctx.beginPath();
    ctx.moveTo(0, H - 32);
    ctx.lineTo(W, H - 32);
    ctx.stroke();
    ctx.restore();
  }

  function _drawPalm(ctx, x, y, dir){
    ctx.save();
    ctx.strokeStyle = '#78350f';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + dir * 22, y - 70, x + dir * 32, y - 135);
    ctx.stroke();

    const topX = x + dir * 32;
    const topY = y - 135;
    ctx.fillStyle = '#15803d';
    for(let a = 0; a < 5; a++){
      const ang = -Math.PI * 0.85 + a * 0.48;
      ctx.save();
      ctx.translate(topX, topY);
      ctx.rotate(ang);
      ctx.beginPath();
      ctx.ellipse(28, 0, 32, 9, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  async function _renderPosterCanvas(){
    const cv = document.getElementById('touringPosterCanvas');
    if(!cv || !_state.trip) return;
    const seq = ++_state.renderSeq;
    const W = POSTER_W, H = POSTER_H;
    if(cv.width !== W || cv.height !== H){
      cv.width = W;
      cv.height = H;
    }
    const ctx = cv.getContext('2d');
    if(!ctx) return;

    const t = _state.trip;
    const theme = THEMES[_state.themeId] || THEMES.beach;
    const isTrans = _state.styleMode === 'transparan';
    const isAsli = _state.styleMode === 'asli';

    ctx.clearRect(0, 0, W, H);

    // 1. Background
    if(isTrans){
      // Transparan sejati (checkerboard hanya pada CSS container, canvas tetap alpha 0)
    } else if(_state.bgPhotoImg){
      const img = _state.bgPhotoImg;
      const sc = Math.max(W / img.width, H / img.height);
      const dw = img.width * sc, dh = img.height * sc;
      ctx.drawImage(img, (W - dw) * 0.5, (H - dh) * 0.5, dw, dh);
      ctx.fillStyle = 'rgba(7, 12, 22, 0.36)';
      ctx.fillRect(0, 0, W, H);
    } else if(isAsli){
      const bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, '#070c14');
      bg.addColorStop(1, '#0f172a');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);
    } else {
      _drawThemeIllustration(ctx, W, H, theme);
    }

    const useLightText = isTrans || isAsli || !!_state.bgPhotoImg || theme.id === 'night';
    const textMain = useLightText ? '#f8fafc' : theme.ink;
    const textAccent = isTrans ? '#00e676' : (isAsli ? '#00e676' : theme.titleAccent);

    // 2. Top Brand & Ringkasan Pill
    ctx.save();
    // Brand pill kiri
    ctx.beginPath();
    ctx.roundRect(42, 42, 226, 46, 23);
    ctx.fillStyle = isTrans ? 'rgba(10,16,28,0.72)' : (useLightText ? 'rgba(255,255,255,0.12)' : theme.badgeBg);
    ctx.fill();
    ctx.fillStyle = isTrans ? '#00e676' : textAccent;
    ctx.font = '900 20px Rajdhani, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('⚡ GESITS TOURING', 62, 65);

    // Pill kanan: RINGKASAN TOURING
    ctx.beginPath();
    ctx.roundRect(W - 266, 42, 224, 46, 23);
    ctx.fillStyle = isTrans ? 'rgba(10,16,28,0.72)' : (useLightText ? 'rgba(255,255,255,0.14)' : '#ffffff');
    ctx.fill();
    ctx.strokeStyle = isTrans ? 'rgba(0,230,118,0.5)' : theme.cardStroke;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = isTrans ? '#ffffff' : textMain;
    ctx.font = '800 15px -apple-system,BlinkMacSystemFont,sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('RINGKASAN TOURING', W - 154, 65);
    ctx.restore();

    // 3. Judul Besar Poster (contoh: BEACH RIDE)
    ctx.save();
    const rawTitle = String(_state.title || 'GESITS RIDE').trim().toUpperCase();
    const words = rawTitle.split(/\s+/);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    if(isTrans || _state.bgPhotoImg){
      ctx.shadowColor = 'rgba(0,0,0,0.65)';
      ctx.shadowBlur = 14;
    }
    if(words.length >= 2){
      const first = words.slice(0, -1).join(' ');
      const last = words[words.length - 1];
      ctx.font = '900 66px Rajdhani, Impact, -apple-system, sans-serif';
      ctx.fillStyle = textMain;
      ctx.fillText(first, 44, 166);
      const wFirst = ctx.measureText(first + ' ').width;
      ctx.fillStyle = textAccent;
      ctx.fillText(last, 44 + wFirst, 166);
    } else {
      ctx.font = '900 66px Rajdhani, Impact, -apple-system, sans-serif';
      ctx.fillStyle = textMain;
      ctx.fillText(rawTitle, 44, 166);
    }
    ctx.font = '800 17px -apple-system,BlinkMacSystemFont,sans-serif';
    ctx.fillStyle = isTrans ? '#cbd5e1' : (useLightText ? '#94a3b8' : theme.muted);
    const dStr = new Date(t.date || Date.now()).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
    ctx.fillText(`${String(_state.subtitle || 'LAPORAN TOURING').toUpperCase()}  ·  ${dStr}`, 46, 198);
    ctx.restore();

    // 4. Kotak Peta Rute Real
    const path = _cleanPath(t.path);
    await _drawRouteMapCard(ctx, 42, 224, W - 84, 384, path, _state.mapStyle, theme, isTrans);
    if(seq !== _state.renderSeq) return; // dibatalkan render terbaru

    // 5. Chip Tujuan
    const destTxt = String(_state.dest || '').trim() || 'Jelajah Rute Listrik';
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(42, 632, W - 84, 90, 20);
    ctx.fillStyle = isTrans ? 'rgba(9,16,28,0.76)' : (useLightText ? 'rgba(255,255,255,0.08)' : theme.cardBg);
    ctx.fill();
    ctx.strokeStyle = isTrans ? 'rgba(56,189,248,0.45)' : theme.cardStroke;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = isTrans ? '#7dd3fc' : textAccent;
    ctx.font = '800 13px -apple-system,BlinkMacSystemFont,sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('📍 TUJUAN / RUTE', 64, 658);

    ctx.fillStyle = isTrans ? '#ffffff' : textMain;
    ctx.font = '800 28px -apple-system,BlinkMacSystemFont,sans-serif';
    let dLabel = destTxt;
    while(dLabel.length > 4 && ctx.measureText(dLabel).width > W - 150) dLabel = dLabel.slice(0, -1);
    if(dLabel !== destTxt) dLabel += '…';
    ctx.fillText(dLabel, 64, 694);
    ctx.restore();

    // 6. 4 Kotak Statistik Utama (ala Touring Go)
    const distTxt = `${(Number(t.distance) || 0).toFixed(1)} km`;
    const totMin = Math.max(0, Math.round((Number(t.durationSec) || 0) / 60));
    const jam = Math.floor(totMin / 60), mnt = totMin % 60;
    const waktuTxt = jam > 0 ? `${jam}j ${mnt}m` : `${mnt} mnt`;
    const effTxt = (t.efficiency != null && t.efficiency > 0) ? `${Math.round(t.efficiency)} Wh/km` : `${Math.round(t.avgSpeed || 0)} km/j`;
    const k4Lbl = _state.ridersCount > 1 ? 'KONVOI' : (t.regenWh > 0 ? 'REGEN' : 'TOP SPEED');
    const k4Val = _state.ridersCount > 1
      ? `${_state.ridersCount} Rider`
      : (t.regenWh > 0 ? `${Math.round(t.regenWh)} Wh` : `${Math.round(t.maxSpeed || 0)} km/j`);

    const cards = [
      { lbl: 'JARAK TEMPUH', val: distTxt, col: theme.statColors[0] },
      { lbl: 'WAKTU', val: waktuTxt, col: theme.statColors[3] },
      { lbl: (t.efficiency != null && t.efficiency > 0) ? 'EFISIENSI' : 'RATA-RATA', val: effTxt, col: theme.statColors[1] },
      { lbl: k4Lbl, val: k4Val, col: theme.statColors[2] }
    ];

    const cw = (W - 84 - 36) / 4;
    const cy = 744;
    const ch = 122;
    for(let i = 0; i < cards.length; i++){
      const c = cards[i];
      const cx = 42 + i * (cw + 12);
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(cx, cy, cw, ch, 18);
      ctx.fillStyle = isTrans ? 'rgba(9,16,28,0.82)' : c.col;
      ctx.fill();
      if(isTrans){
        ctx.strokeStyle = c.col;
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.font = '800 12px -apple-system,BlinkMacSystemFont,sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(c.lbl, cx + 16, cy + 32);

      ctx.fillStyle = '#ffffff';
      ctx.font = '900 30px Rajdhani, -apple-system, sans-serif';
      ctx.fillText(c.val, cx + 16, cy + 78);
      ctx.restore();
    }

    // 7. Stiker Pilihan (jika aktif)
    const activeStickers = STICKERS.filter(s => _state.stickers.has(s.id));
    if(activeStickers.length){
      ctx.save();
      let sx = 42;
      const sy = 890;
      for(let i = 0; i < activeStickers.length && sx < W - 140; i++){
        const st = activeStickers[i];
        const label = `${st.icon} ${st.label}`;
        ctx.font = '700 15px -apple-system,BlinkMacSystemFont,sans-serif';
        const sw = ctx.measureText(label).width + 28;
        if(sx + sw > W - 42) break;
        ctx.beginPath();
        ctx.roundRect(sx, sy, sw, 38, 19);
        ctx.fillStyle = isTrans ? 'rgba(10,16,28,0.78)' : (useLightText ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.9)');
        ctx.fill();
        ctx.fillStyle = isTrans ? '#ffffff' : textMain;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, sx + sw * 0.5, sy + 19);
        sx += sw + 10;
      }
      ctx.restore();
    }

    // 8. Footer Pill
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(W * 0.5 - 210, H - 118, 420, 40, 20);
    ctx.fillStyle = isTrans ? 'rgba(9,16,28,0.78)' : 'rgba(255,255,255,0.92)';
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    if(isTrans) ctx.fillStyle = '#e2e8f0';
    ctx.font = '800 15px -apple-system,BlinkMacSystemFont,sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('⚡ Dibuat dengan GESITS EV Dashboard', W * 0.5, H - 98);
    ctx.restore();
  }

  function _syncUi(){
    document.querySelectorAll('.tp-mode-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.mode === _state.styleMode);
    });
    document.querySelectorAll('.tp-tab-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.tab === _state.activeTab);
    });
    document.querySelectorAll('.tp-tab-pane').forEach(p => {
      p.style.display = (p.dataset.pane === _state.activeTab) ? 'block' : 'none';
    });
    document.querySelectorAll('.tp-theme-chip').forEach(c => {
      c.classList.toggle('active', c.dataset.theme === _state.themeId);
    });
    document.querySelectorAll('.tp-map-chip').forEach(c => {
      c.classList.toggle('active', c.dataset.map === _state.mapStyle);
    });
    document.querySelectorAll('.tp-sticker-chip').forEach(c => {
      c.classList.toggle('active', _state.stickers.has(c.dataset.sticker));
    });

    const stage = document.getElementById('tpCanvasStage');
    if(stage) stage.classList.toggle('checkerboard', _state.styleMode === 'transparan');

    const titleInp = document.getElementById('tpTitleInput');
    const subInp = document.getElementById('tpSubInput');
    const destInp = document.getElementById('tpDestInput');
    const ridersInp = document.getElementById('tpRidersInput');
    if(titleInp && titleInp.value !== _state.title) titleInp.value = _state.title;
    if(subInp && subInp.value !== _state.subtitle) subInp.value = _state.subtitle;
    if(destInp && destInp.value !== _state.dest) destInp.value = _state.dest;
    if(ridersInp && Number(ridersInp.value) !== _state.ridersCount) ridersInp.value = String(_state.ridersCount);
  }

  window.openTouringPoster = function(sourceIdx){
    const trip = _normalizeTripInput(sourceIdx);
    if(!trip){
      if(typeof showToast === 'function') showToast('Data perjalanan belum tersedia untuk dibuat poster');
      return;
    }
    _state.trip = trip;
    _state.title = _guessDefaultTitle(trip);
    _state.dest = trip.dest || (typeof _currentAreaName === 'string' && _currentAreaName ? _currentAreaName : 'Rute Touring');
    try{
      if(typeof window.getArKonvoiTargets === 'function'){
        const kt = window.getArKonvoiTargets();
        _state.ridersCount = (kt && kt.active) ? (1 + (kt.members ? kt.members.length : 0)) : 1;
        if(_state.ridersCount > 1) _state.stickers.add('konvoi');
      }
    }catch(_){}
    if(trip.regenWh >= 10) _state.stickers.add('regen');
    if(typeof window.arMapsActive !== 'undefined' && window.arMapsActive) _state.stickers.add('ar');

    _syncUi();
    if(typeof openModal === 'function') openModal('touringPosterModal');
    else {
      const m = document.getElementById('touringPosterModal');
      if(m) m.classList.add('show');
    }
    _renderPosterCanvas();
  };

  window.tpSetMode = function(mode){
    _state.styleMode = mode;
    _syncUi();
    _renderPosterCanvas();
  };
  window.tpSetTab = function(tab){
    _state.activeTab = tab;
    _syncUi();
  };
  window.tpSetTheme = function(themeId){
    _state.themeId = themeId;
    if(_state.styleMode !== 'tema') _state.styleMode = 'tema';
    _syncUi();
    _renderPosterCanvas();
  };
  window.tpSetMapStyle = function(ms){
    _state.mapStyle = ms;
    _syncUi();
    _renderPosterCanvas();
  };
  window.tpToggleSticker = function(id){
    if(_state.stickers.has(id)) _state.stickers.delete(id);
    else _state.stickers.add(id);
    _syncUi();
    _renderPosterCanvas();
  };
  window.tpUpdateTextFields = function(){
    const t = document.getElementById('tpTitleInput');
    const s = document.getElementById('tpSubInput');
    const d = document.getElementById('tpDestInput');
    const r = document.getElementById('tpRidersInput');
    if(t) _state.title = t.value;
    if(s) _state.subtitle = s.value;
    if(d) _state.dest = d.value;
    if(r) _state.ridersCount = Math.max(1, Math.min(99, parseInt(r.value, 10) || 1));
    _renderPosterCanvas();
  };
  window.tpPickBgPhoto = function(input){
    const file = input && input.files && input.files[0];
    if(!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        _state.bgPhotoImg = img;
        _state.styleMode = 'tema';
        _syncUi();
        _renderPosterCanvas();
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  };
  window.tpClearBgPhoto = function(){
    _state.bgPhotoImg = null;
    const inp = document.getElementById('tpPhotoInput');
    if(inp) inp.value = '';
    _renderPosterCanvas();
  };

  window.tpExportPoster = async function(action){
    const cv = document.getElementById('touringPosterCanvas');
    if(!cv) return;
    await _renderPosterCanvas();
    cv.toBlob(async (blob) => {
      if(!blob){
        if(typeof showToast === 'function') showToast('Gagal membuat poster');
        return;
      }
      const filename = 'GESITS_Poster_' + Date.now() + '.png';
      if(typeof IS_NATIVE_ANDROID !== 'undefined' && IS_NATIVE_ANDROID){
        const reader = new FileReader();
        reader.onloadend = () => {
          const b64 = String(reader.result || '').split(',')[1];
          try{
            if(action === 'share' && typeof Android !== 'undefined' && Android.sharePng){
              Android.sharePng(b64, filename, 'Poster Touring GESITS');
            } else if(typeof Android !== 'undefined' && Android.savePng){
              Android.savePng(b64, filename);
              if(typeof showToast === 'function') showToast('✅ Poster perjalanan tersimpan ke Galeri');
            }
          }catch(e){
            if(typeof showToast === 'function') showToast('Gagal memproses poster: ' + e.message);
          }
        };
        reader.readAsDataURL(blob);
        return;
      }

      const file = new File([blob], filename, { type: 'image/png' });
      if(action === 'share' && navigator.share && navigator.canShare && navigator.canShare({ files: [file] })){
        try{ await navigator.share({ files: [file], title: 'Poster Touring GESITS' }); return; }catch(_){}
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      if(typeof showToast === 'function') showToast('✅ Poster perjalanan diunduh');
    }, 'image/png');
  };
})();
