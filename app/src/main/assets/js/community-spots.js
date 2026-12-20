// ═══════════════════════════════════════════════════════════════
// Gesits Nav — Titik Bengkel & Spot EV Komunitas (Firebase Firestore)
// Semua data dibagikan antar pengguna melalui Firestore dan
// dilindungi Google Sign-In + Firestore Security Rules.
// ═══════════════════════════════════════════════════════════════

(function () {
  const CAT_META = {
    bengkel_ev:   { label: 'Bengkel EV',           short: 'EV',         color: '#10b981', iconKey: 'bengkel_ev' },
    bengkel_umum: { label: 'Bengkel Umum',         short: 'Bengkel',    color: '#0284c7', iconKey: 'bengkel_umum' },
    tambal_ban:   { label: 'Tambal Ban',           short: 'Tambal Ban', color: '#ea580c', iconKey: 'tambal_ban' },
    cas_umum:     { label: 'Colokan Cas',          short: 'Colokan',    color: '#eab308', iconKey: 'cas_umum' },
    mushola:      { label: 'Mushola / Masjid',     short: 'Mushola',    color: '#059669', iconKey: 'mushola' },
    warung:       { label: 'Warung / Makan',       short: 'Warung',     color: '#db2777', iconKey: 'warung' },
    minimarket:   { label: 'Alfamart / Indomaret', short: 'Minimarket', color: '#dc2626', iconKey: 'minimarket' },
    kafe:         { label: 'Kafe / Kopi',          short: 'Kafe',       color: '#7c3aed', iconKey: 'kafe' },
    rest_area:    { label: 'Rest Area',            short: 'Rest Area',  color: '#0d9488', iconKey: 'rest_area' },
    lainnya:      { label: 'Custom',               short: 'Custom',     color: '#64748b', iconKey: 'lainnya' },
  };

  // Palet & sprite ekstra untuk deteksi pintar kategori Custom (mis. Cuci Steam, Parkir, ATM, Apotek, SPBU)
  const ICON_DEFS = {
    bengkel_ev:   { color: '#10b981', badgeColor: '#34d399' },
    bengkel_umum: { color: '#0284c7', badgeColor: '#38bdf8' },
    tambal_ban:   { color: '#ea580c', badgeColor: '#fb923c' },
    cas_umum:     { color: '#ca8a04', badgeColor: '#facc15' },
    mushola:      { color: '#059669', badgeColor: '#34d399' },
    warung:       { color: '#db2777', badgeColor: '#f472b6' },
    minimarket:   { color: '#dc2626', badgeColor: '#f87171' },
    kafe:         { color: '#7c3aed', badgeColor: '#a78bfa' },
    rest_area:    { color: '#0d9488', badgeColor: '#2dd4bf' },
    wash:         { color: '#0ea5e9', badgeColor: '#38bdf8' },
    parking:      { color: '#4f46e5', badgeColor: '#818cf8' },
    atm:          { color: '#0369a1', badgeColor: '#38bdf8' },
    medical:      { color: '#e11d48', badgeColor: '#fb7185' },
    fuel:         { color: '#f97316', badgeColor: '#fdba74' },
    gear:         { color: '#6366f1', badgeColor: '#a5b4fc' },
    lainnya:      { color: '#64748b', badgeColor: '#cbd5e1' },
  };

  function _resolveIconKey(spot) {
    const cat = spot && spot.category ? String(spot.category) : 'lainnya';
    if (cat !== 'lainnya' && ICON_DEFS[cat]) return cat;
    const text = `${spot && spot.customCategory ? spot.customCategory : ''} ${spot && spot.name ? spot.name : ''}`.toLowerCase();
    if (/mushola|musala|musholla|masjid|surau|langgar/.test(text)) return 'mushola';
    if (/tambal|pompa ban|angin/.test(text)) return 'tambal_ban';
    if (/cuci|steam|wash|doorsmeer/.test(text)) return 'wash';
    if (/parkir|garasi|titip motor/.test(text)) return 'parking';
    if (/\batm\b|bank|\bbri\b|\bbca\b|\bmandiri\b|\bbni\b|\bbsi\b/.test(text)) return 'atm';
    if (/apotek|apotik|klinik|puskesmas|\brs\b|rumah sakit|dokter|igd/.test(text)) return 'medical';
    if (/spbu|bensin|pertamina|shell|pom bensin|vivo/.test(text)) return 'fuel';
    if (/sparepart|onderdil|aksesoris|oli|baut|toko/.test(text)) return 'gear';
    if (/kopi|cafe|kafe|coffee/.test(text)) return 'kafe';
    if (/warung|makan|bakso|mie|nasi|soto|angkringan|pecel/.test(text)) return 'warung';
    if (/alfamart|indomaret|minimarket|mart\b/.test(text)) return 'minimarket';
    if (/rest area|istirahat|gazebo|pendopo/.test(text)) return 'rest_area';
    if (/cas\b|charge|charger|colokan|splu|spklu/.test(text)) return 'cas_umum';
    if (/bengkel.*(ev|listrik|molis|gesits)|servis.*(listrik|molis)/.test(text)) return 'bengkel_ev';
    if (/bengkel|servis|motor/.test(text)) return 'bengkel_umum';
    return 'lainnya';
  }

  function _csIconSvg(iconKey) {
    switch (iconKey) {
      case 'bengkel_ev':
        return '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13 2 4 14h6l-1 8 9-12h-6l1-8z"/></svg>';
      case 'bengkel_umum':
        return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>';
      case 'tambal_ban':
        return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/><path d="M12 3v6M12 15v6M3 12h6M15 12h6"/></svg>';
      case 'cas_umum':
        return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 2v6M15 2v6M7 8h10v4a5 5 0 0 1-10 0V8zM12 17v5"/></svg>';
      case 'mushola':
        return '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2c-.6 1.2-1.8 2.4-2.8 3.1C6.8 6.8 5 9.1 5 12v8h4.5v-4a2.5 2.5 0 0 1 5 0v4H19v-8c0-2.9-1.8-5.2-4.2-6.9C13.8 4.4 12.6 3.2 12 2z"/></svg>';
      case 'warung':
        return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2v7a3 3 0 0 0 6 0V2M9 2v20M18 2v20M18 2c2 1.5 2 6 0 7.5"/></svg>';
      case 'minimarket':
        return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l1.5-5h15L21 9M3 9h18v2a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0V9zM5 13v8h14v-8"/></svg>';
      case 'kafe':
        return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h12v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9zM16 10h2a2.5 2.5 0 0 1 0 5h-2M8 3v3M12 3v3"/></svg>';
      case 'rest_area':
        return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18v-5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5M3 15h18M6 11V8a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3"/></svg>';
      case 'wash':
        return '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.7S5.5 10 5.5 14.5a6.5 6.5 0 0 0 13 0C18.5 10 12 2.7 12 2.7z"/></svg>';
      case 'parking':
        return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9.5 16V8h3.5a2.5 2.5 0 0 1 0 5H9.5"/></svg>';
      case 'atm':
        return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/></svg>';
      case 'medical':
        return '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6V3z"/></svg>';
      case 'fuel':
        return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 21V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v16M2 21h15M15 9h2a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2v-7l-3-3M7 7h5v4H7z"/></svg>';
      case 'gear':
        return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.93 4.93l2.12 2.12M16.95 16.95l2.12 2.12M2 12h3M19 12h3M4.93 19.07l2.12-2.12M16.95 7.05l2.12-2.12"/></svg>';
      default:
        return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.5" fill="currentColor"/></svg>';
    }
  }

  function _drawPinGlyph(ctx, iconKey) {
    ctx.save();
    ctx.translate(40, 34);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#ffffff';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    switch (iconKey) {
      case 'bengkel_ev': {
        ctx.beginPath();
        ctx.moveTo(3, -15);
        ctx.lineTo(-10, 2);
        ctx.lineTo(-1, 2);
        ctx.lineTo(-3, 15);
        ctx.lineTo(10, -2);
        ctx.lineTo(1, -2);
        ctx.closePath();
        ctx.fill();
        break;
      }
      case 'bengkel_umum': {
        ctx.lineWidth = 4.2;
        ctx.beginPath();
        ctx.moveTo(-10, 10);
        ctx.lineTo(3, -3);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(6.5, -6.5, 6.2, 0.25 * Math.PI, 1.8 * Math.PI, false);
        ctx.lineWidth = 3.2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(-10, 10, 2.3, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'tambal_ban': {
        // Ban/roda luar tebal + velg + 4 jari-jari
        ctx.lineWidth = 4.2;
        ctx.beginPath();
        ctx.arc(0, 0, 12.2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.arc(0, 0, 4.2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.lineWidth = 2.5;
        for (let i = 0; i < 4; i++) {
          const a = (i * Math.PI) / 2;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * 4.2, Math.sin(a) * 4.2);
          ctx.lineTo(Math.cos(a) * 11, Math.sin(a) * 11);
          ctx.stroke();
        }
        break;
      }
      case 'cas_umum': {
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(-5, -13);
        ctx.lineTo(-5, -5);
        ctx.moveTo(5, -13);
        ctx.lineTo(5, -5);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-9, -5);
        ctx.lineTo(9, -5);
        ctx.lineTo(9, 1);
        ctx.arc(0, 1, 9, 0, Math.PI, false);
        ctx.closePath();
        ctx.fill();
        ctx.lineWidth = 3.4;
        ctx.beginPath();
        ctx.moveTo(0, 9);
        ctx.lineTo(0, 15);
        ctx.stroke();
        break;
      }
      case 'mushola': {
        // Bulan sabit di atas + kubah masjid + pintu lengkung
        ctx.beginPath();
        ctx.arc(0, -11.5, 4.2, 0.3, Math.PI * 2 - 0.3);
        ctx.fill();
        ctx.fillStyle = ICON_DEFS.mushola.color;
        ctx.beginPath();
        ctx.arc(1.7, -12.3, 3.3, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.moveTo(-12, 13);
        ctx.lineTo(-12, 2);
        ctx.bezierCurveTo(-12, -5.5, -5.5, -8.5, 0, -9.5);
        ctx.bezierCurveTo(5.5, -8.5, 12, -5.5, 12, 2);
        ctx.lineTo(12, 13);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = ICON_DEFS.mushola.color;
        ctx.beginPath();
        ctx.moveTo(-3.8, 13);
        ctx.lineTo(-3.8, 7.5);
        ctx.arc(0, 7.5, 3.8, Math.PI, 0, false);
        ctx.lineTo(3.8, 13);
        ctx.closePath();
        ctx.fill();
        break;
      }
      case 'warung': {
        // Garpu (kiri) & sendok (kanan)
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(-9, -12);
        ctx.lineTo(-9, -4);
        ctx.moveTo(-6, -12);
        ctx.lineTo(-6, -3);
        ctx.moveTo(-3, -12);
        ctx.lineTo(-3, -4);
        ctx.moveTo(-9, -4);
        ctx.quadraticCurveTo(-6, 0, -3, -4);
        ctx.moveTo(-6, -1);
        ctx.lineTo(-6, 13);
        ctx.stroke();

        ctx.beginPath();
        ctx.ellipse(6.5, -7, 4.2, 6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(6.5, -1);
        ctx.lineTo(6.5, 13);
        ctx.stroke();
        break;
      }
      case 'minimarket': {
        // Kanopi toko + badan toko + pintu
        ctx.beginPath();
        ctx.moveTo(-13, -3);
        ctx.lineTo(-9.5, -12);
        ctx.lineTo(9.5, -12);
        ctx.lineTo(13, -3);
        ctx.closePath();
        ctx.fill();
        ctx.fillRect(-10.5, -1, 21, 13);
        ctx.fillStyle = ICON_DEFS.minimarket.color;
        ctx.fillRect(-3.2, 4, 6.4, 8);
        break;
      }
      case 'kafe': {
        // Cangkir kopi + gagang + uap
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(-4, -12);
        ctx.lineTo(-4, -7.5);
        ctx.moveTo(1.5, -12);
        ctx.lineTo(1.5, -7.5);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-10.5, -4);
        ctx.lineTo(6.5, -4);
        ctx.lineTo(6.5, 3);
        ctx.quadraticCurveTo(6.5, 11.5, -2, 11.5);
        ctx.quadraticCurveTo(-10.5, 11.5, -10.5, 3);
        ctx.closePath();
        ctx.fill();
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.arc(6.8, 2, 4.2, -Math.PI / 2, Math.PI / 2, false);
        ctx.stroke();
        break;
      }
      case 'rest_area': {
        // Tempat duduk/istirahat + bantal
        ctx.fillRect(-13, 3, 26, 5.5);
        ctx.fillRect(-13, -4, 3, 16);
        ctx.fillRect(10, 0, 3, 12);
        ctx.beginPath();
        ctx.arc(-6, -1.5, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillRect(-1, -1.5, 12, 3.6);
        break;
      }
      case 'wash': {
        ctx.beginPath();
        ctx.moveTo(0, -14);
        ctx.bezierCurveTo(9, -3, 12, 3, 12, 5.5);
        ctx.arc(0, 5.5, 12, 0, Math.PI, false);
        ctx.bezierCurveTo(-12, 3, -9, -3, 0, -14);
        ctx.closePath();
        ctx.fill();
        break;
      }
      case 'parking': {
        ctx.font = 'bold 28px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('P', 0, 1);
        break;
      }
      case 'atm': {
        ctx.fillRect(-12, -8, 24, 16);
        ctx.fillStyle = ICON_DEFS.atm.color;
        ctx.fillRect(-12, -3.5, 24, 3.6);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(-9, 3.5, 7, 2.5);
        break;
      }
      case 'medical': {
        ctx.fillRect(-4.5, -13, 9, 26);
        ctx.fillRect(-13, -4.5, 26, 9);
        break;
      }
      case 'fuel': {
        ctx.fillRect(-10, -12, 14, 24);
        ctx.fillStyle = ICON_DEFS.fuel.color;
        ctx.fillRect(-7, -8.5, 8, 6.5);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.moveTo(4, -5);
        ctx.lineTo(9.5, -2);
        ctx.lineTo(9.5, 7);
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(-12, 11, 18, 2.8);
        break;
      }
      case 'gear': {
        ctx.lineWidth = 3.2;
        for (let i = 0; i < 8; i++) {
          const a = (i * Math.PI) / 4;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * 6.5, Math.sin(a) * 6.5);
          ctx.lineTo(Math.cos(a) * 12.2, Math.sin(a) * 12.2);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(0, 0, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = ICON_DEFS.gear.color;
        ctx.beginPath();
        ctx.arc(0, 0, 3.6, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      default: {
        // Tag / label custom
        ctx.beginPath();
        ctx.moveTo(-11, -11);
        ctx.lineTo(0, -11);
        ctx.lineTo(12, 1);
        ctx.lineTo(1, 12);
        ctx.lineTo(-11, 0);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = ICON_DEFS.lainnya.color;
        ctx.beginPath();
        ctx.arc(-5.5, -5.5, 2.6, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
    }
    ctx.restore();
  }

  function _createPinImageData(iconKey) {
    const def = ICON_DEFS[iconKey] || ICON_DEFS.lainnya;
    const w = 80;
    const h = 94;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, w, h);

    // Bayangan lembut di bawah ujung pin
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.32)';
    ctx.beginPath();
    ctx.ellipse(40, 87, 13, 4.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Siluet teardrop pin dengan tepi putih tajam
    ctx.save();
    ctx.beginPath();
    ctx.arc(40, 34, 27, Math.PI * 0.82, Math.PI * 0.18, false);
    ctx.quadraticCurveTo(54, 62, 40, 84);
    ctx.quadraticCurveTo(26, 62, 40 + Math.cos(Math.PI * 0.82) * 27, 34 + Math.sin(Math.PI * 0.82) * 27);
    ctx.closePath();
    ctx.fillStyle = def.color;
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    // Ring highlight tipis di dalam pin agar kontras di peta terang/gelap
    ctx.beginPath();
    ctx.arc(40, 34, 22, 0, Math.PI * 2);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.stroke();
    ctx.restore();

    _drawPinGlyph(ctx, iconKey);

    const img = ctx.getImageData(0, 0, w, h);
    return { width: w, height: h, data: new Uint8Array(img.data) };
  }

  function _ensureCategoryIcons() {
    if (typeof mapInstance === 'undefined' || !mapInstance || typeof mapInstance.addImage !== 'function') return;
    Object.keys(ICON_DEFS).forEach((key) => {
      const id = `cs-ico-${key}`;
      try {
        if (typeof mapInstance.hasImage === 'function' && mapInstance.hasImage(id)) return;
        const imgData = _createPinImageData(key);
        if (imgData) mapInstance.addImage(id, imgData, { pixelRatio: 2 });
      } catch (e) {}
    });
  }

  function _catLabel(s) {
    const m = CAT_META[s.category] || CAT_META.lainnya;
    if (s.category === 'lainnya' && s.customCategory && String(s.customCategory).trim()) {
      return String(s.customCategory).trim();
    }
    return m.label;
  }

  let _csAuth = { ready: false, signedIn: false, uid: '', name: '', photoUrl: '' };
  let _csSpots = [];
  let _csFilter = 'all';
  let _csMapClickBound = false;
  let _csEditingId = null;
  let _csFormCoord = null; // { lat, lng, source }
  let _csMapPickActive = false;
  let _csPickMarker = null;
  let _csPendingPickCoord = null;
  let _csPendingTap = null; // { lat, lng, name } if user tapped map before signing in

  function _hasNative() {
    return typeof Android !== 'undefined' && typeof Android.communitySync === 'function';
  }

  function _escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function _fmtDist(m) {
    if (!Number.isFinite(m)) return '—';
    if (m < 1000) return `${Math.round(m)} m`;
    return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
  }

  function _distTo(spot) {
    if (typeof userLat !== 'number' || typeof userLng !== 'number' || typeof haversine !== 'function') {
      return Infinity;
    }
    return haversine(userLat, userLng, spot.lat, spot.lng);
  }

  function _syncFromNative() {
    if (!_hasNative()) return;
    try {
      const a = JSON.parse(Android.getCommunityAuthState() || '{}');
      if (a && typeof a === 'object') _csAuth = a;
    } catch (e) {}
    try {
      const s = JSON.parse(Android.getCommunitySpotsCache() || '[]');
      if (Array.isArray(s)) _csSpots = s;
    } catch (e) {}
    try {
      Android.communitySync();
    } catch (e) {}
  }

  // Callback dari native CommunitySpotsManager
  window.onCommunityAuthChange = function (state) {
    _csAuth = state || { ready: false, signedIn: false, uid: '', name: '' };
    _renderAuthBar();
    _renderSummary();
    _renderList();
    updateCommunitySpotsLayer(false);
    if (_csAuth.signedIn && _csPendingTap) {
      const p = _csPendingTap;
      _csPendingTap = null;
      setTimeout(() => window.openAddCommunitySpotAt(p.lat, p.lng, p.name), 180);
    }
  };

  window.onCommunitySpotsUpdate = function (spots) {
    _csSpots = Array.isArray(spots) ? spots : [];
    _renderSummary();
    _renderList();
    updateCommunitySpotsLayer(false);
  };

  window.onCommunitySpotEvent = function (evt) {
    if (!evt || !evt.message) return;
    if (typeof showToast === 'function') showToast(evt.message);
    if (evt.type === 'spot_created' || evt.type === 'spot_updated') {
      if (typeof closeNpSheet === 'function') closeNpSheet('communitySpotFormSheet');
      _csEditingId = null;
    } else if (evt.type === 'profile_saved') {
      const box = document.getElementById('csNickEditBox');
      if (box) box.style.display = 'none';
    }
  };

  window.openCommunitySpotsSheet = function () {
    _syncFromNative();
    _renderAuthBar();
    _renderSummary();
    _renderList();
    if (typeof openNpSheet === 'function') openNpSheet('communitySpotsSheet');
  };

  window.setCommunitySpotFilter = function (filter) {
    _csFilter = filter || 'all';
    document.querySelectorAll('#csFilterRow .cs-filter-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.filter === _csFilter);
    });
    _renderList();
  };

  window.communitySignInClick = function () {
    if (!_hasNative()) {
      if (typeof showToast === 'function') showToast('Fitur cloud komunitas tersedia di aplikasi Android.');
      return;
    }
    Android.communitySignIn();
  };

  window.communitySignOutClick = function () {
    if (!_hasNative()) return;
    Android.communitySignOut();
  };

  window.openAddCommunitySpotForm = function (spotId) {
    if (!_csAuth.signedIn) {
      if (typeof showToast === 'function') showToast('Silakan masuk dengan Google terlebih dahulu.');
      return;
    }
    const existing = spotId ? _csSpots.find((s) => s.id === spotId) : null;
    _csEditingId = existing ? existing.id : null;

    const titleEl = document.getElementById('csFormTitle');
    const nameEl = document.getElementById('csInputName');
    const catEl = document.getElementById('csInputCategory');
    const customCatEl = document.getElementById('csInputCustomCat');
    const notesEl = document.getElementById('csInputNotes');
    const saveBtn = document.getElementById('csFormSaveBtn');

    if (titleEl) titleEl.textContent = existing ? 'Edit Titik Komunitas' : 'Tambah Titik / Spot';
    if (saveBtn) saveBtn.textContent = existing ? 'Simpan Perubahan' : 'Bagikan ke Semua Rider';

    if (existing) {
      if (nameEl) nameEl.value = existing.name || '';
      if (catEl) catEl.value = existing.category || 'bengkel_ev';
      if (customCatEl) customCatEl.value = existing.customCategory || '';
      if (notesEl) notesEl.value = existing.notes || '';
      _csFormCoord = { lat: existing.lat, lng: existing.lng, source: 'Titik saat ini' };
    } else {
      if (nameEl) nameEl.value = '';
      if (catEl) catEl.value = 'bengkel_ev';
      if (customCatEl) customCatEl.value = '';
      if (notesEl) notesEl.value = '';
      _useGpsCoord();
    }
    window.csOnCategoryChange();
    _renderCoordPreview();
    if (typeof openNpSheet === 'function') openNpSheet('communitySpotFormSheet');
  };

  window.csOnCategoryChange = function () {
    const catEl = document.getElementById('csInputCategory');
    const wrap = document.getElementById('csCustomCatWrap');
    if (wrap && catEl) {
      wrap.style.display = catEl.value === 'lainnya' ? 'flex' : 'none';
    }
  };

  window.csToggleNickEdit = function () {
    const box = document.getElementById('csNickEditBox');
    const inp = document.getElementById('csNickInput');
    if (!box) return;
    const show = box.style.display === 'none' || !box.style.display;
    box.style.display = show ? 'flex' : 'none';
    if (show && inp) {
      inp.value = _csAuth.customName || _csAuth.name || '';
      setTimeout(() => inp.focus(), 60);
    }
  };

  window.csSaveUsername = function () {
    if (!_hasNative() || !_csAuth.signedIn) return;
    const inp = document.getElementById('csNickInput');
    const val = (inp ? inp.value : '').trim();
    if (val.length < 2) {
      if (typeof showToast === 'function') showToast('Username minimal 2 karakter.');
      return;
    }
    if (val.length > 30) {
      if (typeof showToast === 'function') showToast('Username maksimal 30 karakter.');
      return;
    }
    Android.communitySetUsername(val);
  };

  window.openAddCommunitySpotAt = function (lat, lng, suggestedName) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    _syncFromNative();
    if (!_csAuth.ready || !_csAuth.signedIn) {
      _csPendingTap = { lat, lng, name: suggestedName || '' };
      if (typeof showToast === 'function') {
        showToast(_csAuth.ready
          ? 'Masuk Google dulu untuk menambahkan titik bengkel di lokasi ini.'
          : 'Build APK ini belum menyertakan google-services.json.');
      }
      window.openCommunitySpotsSheet();
      return;
    }
    _csEditingId = null;
    const titleEl = document.getElementById('csFormTitle');
    const nameEl = document.getElementById('csInputName');
    const catEl = document.getElementById('csInputCategory');
    const customCatEl = document.getElementById('csInputCustomCat');
    const notesEl = document.getElementById('csInputNotes');
    const saveBtn = document.getElementById('csFormSaveBtn');
    if (titleEl) titleEl.textContent = 'Tambah Titik / Spot';
    if (saveBtn) saveBtn.textContent = 'Bagikan ke Semua Rider';
    const rawCoordPattern = /^-?\d+\.\d+,\s*-?\d+\.\d+$/;
    const cleanName = (suggestedName && !rawCoordPattern.test(String(suggestedName).trim()))
      ? String(suggestedName).trim().slice(0, 80)
      : '';
    if (nameEl) nameEl.value = cleanName;
    if (catEl) catEl.value = 'bengkel_ev';
    if (customCatEl) customCatEl.value = '';
    if (notesEl) notesEl.value = '';
    window.csOnCategoryChange();
    _csFormCoord = { lat, lng, source: 'Titik yang diketuk di peta' };
    _renderCoordPreview();
    if (typeof openNpSheet === 'function') openNpSheet('communitySpotFormSheet');
  };

  window.csIsMapPickActive = function () {
    return _csMapPickActive;
  };

  function _updatePickBannerText() {
    const el = document.getElementById('csPickCoordTxt');
    if (!el) return;
    if (_csPendingPickCoord) {
      el.textContent = `${_csPendingPickCoord.lat.toFixed(5)}, ${_csPendingPickCoord.lng.toFixed(5)}`;
    } else {
      el.textContent = 'Ketuk peta untuk menaruh pin';
    }
  }

  function _placeOrMovePickMarker(lng, lat) {
    if (typeof mapInstance === 'undefined' || !mapInstance || typeof mapboxgl === 'undefined') return;
    _csPendingPickCoord = { lat, lng };
    _updatePickBannerText();
    if (!_csPickMarker) {
      const el = document.createElement('div');
      el.className = 'cs-pick-pin';
      el.innerHTML = `<svg width="34" height="42" viewBox="0 0 32 40" xmlns="http://www.w3.org/2000/svg">
        <path d="M16 0 C7.16 0 0 7.16 0 16 C0 28 16 40 16 40 C16 40 32 28 32 16 C32 7.16 24.84 0 16 0Z" fill="#00e676" stroke="#062214" stroke-width="2"/>
        <circle cx="16" cy="15" r="6" fill="#062214"/>
      </svg>`;
      _csPickMarker = new mapboxgl.Marker({ element: el, anchor: 'bottom', draggable: true })
        .setLngLat([lng, lat])
        .addTo(mapInstance);
      _csPickMarker.on('dragend', () => {
        const p = _csPickMarker.getLngLat();
        _csPendingPickCoord = { lat: p.lat, lng: p.lng };
        _updatePickBannerText();
      });
    } else {
      _csPickMarker.setLngLat([lng, lat]);
    }
  }

  function _cleanupMapPick() {
    _csMapPickActive = false;
    const banner = document.getElementById('csMapPickBanner');
    if (banner) banner.style.display = 'none';
    if (_csPickMarker) {
      try { _csPickMarker.remove(); } catch (e) {}
      _csPickMarker = null;
    }
    _csPendingPickCoord = null;
  }

  window.csStartMapPinPick = function () {
    if (typeof mapInstance === 'undefined' || !mapInstance) {
      if (typeof showToast === 'function') showToast('Peta belum siap.');
      return;
    }
    if (typeof closeNpSheet === 'function') {
      closeNpSheet('communitySpotFormSheet');
      closeNpSheet('communitySpotsSheet');
    }
    if (typeof switchTab === 'function') {
      const tabs = document.querySelectorAll('.tab');
      if (tabs[2]) switchTab('navigasi', tabs[2]);
    }
    if (typeof _setUserPannedMap === 'function') _setUserPannedMap(true);
    _csMapPickActive = true;
    const banner = document.getElementById('csMapPickBanner');
    if (banner) banner.style.display = 'flex';

    let startLat = null;
    let startLng = null;
    if (_csFormCoord && Number.isFinite(_csFormCoord.lat) && Number.isFinite(_csFormCoord.lng)) {
      startLat = _csFormCoord.lat;
      startLng = _csFormCoord.lng;
    } else if (typeof mapInstance.getCenter === 'function') {
      const c = mapInstance.getCenter();
      startLat = c.lat;
      startLng = c.lng;
    }
    if (startLat != null && startLng != null) {
      _placeOrMovePickMarker(startLng, startLat);
      try { mapInstance.easeTo({ center: [startLng, startLat], duration: 350 }); } catch (e) {}
    } else {
      _updatePickBannerText();
    }
    if (typeof showToast === 'function') showToast('Ketuk peta atau geser pin hijau untuk memilih lokasi.');
  };

  window.csHandleMapPick = function (lng, lat) {
    if (!_csMapPickActive) return;
    _placeOrMovePickMarker(lng, lat);
  };

  window.csConfirmMapPinPick = function () {
    if (!_csPendingPickCoord) {
      if (typeof showToast === 'function') showToast('Ketuk peta terlebih dahulu.');
      return;
    }
    _csFormCoord = {
      lat: _csPendingPickCoord.lat,
      lng: _csPendingPickCoord.lng,
      source: 'Pin pilihan di peta',
    };
    _cleanupMapPick();
    _renderCoordPreview();
    if (typeof openNpSheet === 'function') openNpSheet('communitySpotFormSheet');
  };

  window.csCancelMapPinPick = function () {
    _cleanupMapPick();
    _renderCoordPreview();
    if (typeof openNpSheet === 'function') openNpSheet('communitySpotFormSheet');
  };

  function _useGpsCoord() {
    if (typeof userLat === 'number' && typeof userLng === 'number' && isFinite(userLat) && isFinite(userLng)) {
      _csFormCoord = { lat: userLat, lng: userLng, source: 'Lokasi GPS saat ini' };
    } else if (typeof mapInstance !== 'undefined' && mapInstance && typeof mapInstance.getCenter === 'function') {
      const c = mapInstance.getCenter();
      _csFormCoord = { lat: c.lat, lng: c.lng, source: 'Titik tengah peta' };
    } else {
      _csFormCoord = null;
    }
  }

  window.csPickGpsLocation = function () {
    _useGpsCoord();
    _renderCoordPreview();
    if (!_csFormCoord && typeof showToast === 'function') {
      showToast('GPS belum terkunci. Pilih titik langsung di peta.');
    }
  };

  window.csPickMapCenter = function () {
    if (typeof mapInstance !== 'undefined' && mapInstance && typeof mapInstance.getCenter === 'function') {
      const c = mapInstance.getCenter();
      _csFormCoord = { lat: c.lat, lng: c.lng, source: 'Titik tengah peta' };
      _renderCoordPreview();
    } else if (typeof showToast === 'function') {
      showToast('Peta belum siap.');
    }
  };

  function _renderCoordPreview() {
    const el = document.getElementById('csCoordPreview');
    if (!el) return;
    if (_csFormCoord) {
      el.textContent = `${_csFormCoord.source}: ${_csFormCoord.lat.toFixed(5)}, ${_csFormCoord.lng.toFixed(5)}`;
    } else {
      el.textContent = 'Koordinat belum tersedia. Pastikan GPS aktif atau pilih di peta.';
    }
  }

  window.submitCommunitySpotForm = function () {
    if (!_hasNative() || !_csAuth.signedIn) {
      if (typeof showToast === 'function') showToast('Silakan masuk dengan Google terlebih dahulu.');
      return;
    }
    const nameEl = document.getElementById('csInputName');
    const catEl = document.getElementById('csInputCategory');
    const customCatEl = document.getElementById('csInputCustomCat');
    const notesEl = document.getElementById('csInputNotes');

    const name = (nameEl ? nameEl.value : '').trim();
    const category = (catEl ? catEl.value : 'bengkel_ev').trim();
    const customCategory = category === 'lainnya' ? (customCatEl ? customCatEl.value : '').trim() : '';
    const notes = (notesEl ? notesEl.value : '').trim();

    if (name.length < 2) {
      if (typeof showToast === 'function') showToast('Nama titik minimal 2 karakter.');
      return;
    }
    if (name.length > 80) {
      if (typeof showToast === 'function') showToast('Nama titik maksimal 80 karakter.');
      return;
    }
    if (category === 'lainnya' && customCategory.length < 2) {
      if (typeof showToast === 'function') showToast('Isi nama kategori custom (minimal 2 karakter).');
      return;
    }
    if (notes.length > 300) {
      if (typeof showToast === 'function') showToast('Catatan maksimal 300 karakter.');
      return;
    }
    if (!_csFormCoord || !Number.isFinite(_csFormCoord.lat) || !Number.isFinite(_csFormCoord.lng)) {
      if (typeof showToast === 'function') showToast('Pilih lokasi GPS atau titik di peta dulu.');
      return;
    }

    if (_csEditingId) {
      Android.communityUpdateSpot(_csEditingId, name, category, customCategory, _csFormCoord.lat, _csFormCoord.lng, notes);
    } else {
      Android.communityAddSpot(name, category, customCategory, _csFormCoord.lat, _csFormCoord.lng, notes);
    }
  };

  window.csNavigateToSpot = function (spotId) {
    const s = _csSpots.find((x) => x.id === spotId);
    if (!s) return;
    if (typeof closeNpSheet === 'function') closeNpSheet('communitySpotsSheet');
    if (typeof setDestination === 'function') {
      setDestination(s.lng, s.lat, s.name);
    } else if (typeof showToast === 'function') {
      showToast('Navigasi peta belum siap.');
    }
  };

  window.csVoteSpot = function (spotId, type) {
    if (!_hasNative() || !_csAuth.signedIn) {
      if (typeof showToast === 'function') showToast('Masuk Google dulu untuk memberi konfirmasi.');
      return;
    }
    Android.communityVoteSpot(spotId, type);
  };

  window.csCloseSpot = function (spotId) {
    if (!_hasNative() || !_csAuth.signedIn) return;
    if (!window.confirm('Tandai titik ini tutup permanen? Setelah ditutup tidak bisa dibuka lagi.')) return;
    Android.communityCloseSpot(spotId);
  };

  window.csDeleteSpot = function (spotId) {
    if (!_hasNative() || !_csAuth.signedIn) return;
    if (!window.confirm('Hapus titik ini dari peta komunitas?')) return;
    Android.communityDeleteSpot(spotId);
  };

  function _renderAuthBar() {
    const box = document.getElementById('csAuthBar');
    if (!box) return;
    if (!_hasNative()) {
      box.classList.remove('warn');
      box.innerHTML = `<div class="cs-auth-copy"><strong>Mode Preview</strong><span>Login Google &amp; sinkron cloud aktif di aplikasi Android.</span></div>`;
      return;
    }
    if (!_csAuth.ready) {
      box.classList.add('warn');
      const desc = _csAuth.initReason === 'missing_config'
        ? 'APK ini dibuat tanpa file google-services.json. Tambahkan ke repo atau GitHub Secret GOOGLE_SERVICES_JSON lalu build ulang.'
        : 'Inisialisasi layanan Firebase gagal. Periksa koneksi dan konfigurasi build.';
      box.innerHTML = `
        <div class="cs-auth-copy">
          <strong>Konfigurasi cloud belum aktif</strong>
          <span>${_escapeHtml(desc)}</span>
        </div>
      `;
      const addBtn = document.getElementById('csAddSpotBtn');
      if (addBtn) addBtn.disabled = true;
      return;
    }
    box.classList.remove('warn');
    if (_csAuth.signedIn) {
      box.innerHTML = `
        <div class="cs-auth-copy">
          <strong>${_escapeHtml(_csAuth.name || 'Rider')}</strong>
          <span>${_csAuth.customName ? 'Username komunitas · Tersinkron' : 'Nama dari Google · Bisa diganti username custom'}</span>
        </div>
        <div class="cs-auth-btns">
          <button type="button" class="cs-auth-btn ghost" onclick="csToggleNickEdit()">Nama</button>
          <button type="button" class="cs-auth-btn ghost" onclick="communitySignOutClick()">Keluar</button>
        </div>
      `;
    } else {
      box.innerHTML = `
        <div class="cs-auth-copy">
          <strong>Masuk dengan Google</strong>
          <span>Untuk melihat &amp; menambah titik bengkel bersama</span>
        </div>
        <button type="button" class="cs-auth-btn primary" onclick="communitySignInClick()">Masuk Google</button>
      `;
    }
    const addBtn = document.getElementById('csAddSpotBtn');
    if (addBtn) {
      addBtn.disabled = !_csAuth.signedIn;
    }
  }

  function _renderSummary() {
    const pill = document.getElementById('csCountPill');
    if (!pill) return;
    if (_hasNative() && !_csAuth.ready) {
      pill.textContent = 'Belum aktif';
      pill.classList.add('warn');
    } else {
      pill.classList.remove('warn');
      pill.textContent = _csAuth.signedIn ? `${_csSpots.length} titik aktif` : 'Perlu login';
    }
  }

  function _renderList() {
    const listEl = document.getElementById('csSpotsList');
    if (!listEl) return;

    if (!_hasNative()) {
      listEl.innerHTML = `<div class="cs-empty">Buka aplikasi Android untuk melihat titik bengkel komunitas.</div>`;
      return;
    }
    if (!_csAuth.ready) {
      listEl.innerHTML = `<div class="cs-empty">Setelah APK dibuild dengan file <strong>google-services.json</strong>, login Google dan daftar titik bengkel bersama akan aktif otomatis.</div>`;
      return;
    }
    if (!_csAuth.signedIn) {
      listEl.innerHTML = `<div class="cs-empty">Masuk dengan akun Google agar kamu bisa melihat, mengonfirmasi, dan menambahkan titik bengkel untuk semua rider.</div>`;
      return;
    }

    const filtered = _csSpots
      .filter((s) => _csFilter === 'all' || s.category === _csFilter)
      .map((s) => ({ ...s, _dist: _distTo(s) }))
      .sort((a, b) => a._dist - b._dist);

    if (!filtered.length) {
      listEl.innerHTML = `<div class="cs-empty">Belum ada titik di kategori ini. Jadilah yang pertama menambahkannya!</div>`;
      return;
    }

    listEl.innerHTML = filtered.map((s) => {
      const iconKey = _resolveIconKey(s);
      const def = ICON_DEFS[iconKey] || ICON_DEFS.lainnya;
      const isOwner = _csAuth.uid && s.ownerId === _csAuth.uid;
      const safeId = _escapeHtml(s.id);
      return `
        <div class="cs-card" data-spot-id="${safeId}">
          <div class="cs-card-head">
            <div class="cs-card-badge" style="--cs-accent:${def.badgeColor}">${_csIconSvg(iconKey)}<span>${_escapeHtml(_catLabel(s))}</span></div>
            <span class="cs-card-dist">${_fmtDist(s._dist)}</span>
          </div>
          <div class="cs-card-title">${_escapeHtml(s.name)}</div>
          ${s.notes ? `<div class="cs-card-notes">${_escapeHtml(s.notes)}</div>` : ''}
          <div class="cs-card-meta">
            <span>Oleh ${_escapeHtml(s.ownerName || 'Rider')}</span>
            <span>·</span>
            <span>✓ ${Number(s.confirmCount || 0)} masih buka</span>
            ${Number(s.reportClosedCount || 0) > 0 ? `<span>· ⚠ ${Number(s.reportClosedCount)} lapor tutup</span>` : ''}
          </div>
          <div class="cs-card-actions">
            <button type="button" class="cs-act-btn primary" onclick="csNavigateToSpot('${safeId}')">Arahkan</button>
            <button type="button" class="cs-act-btn" onclick="csVoteSpot('${safeId}','confirm')">✓ Buka</button>
            <button type="button" class="cs-act-btn warn" onclick="csVoteSpot('${safeId}','closed')">⚠ Tutup?</button>
          </div>
          ${isOwner ? `
            <div class="cs-owner-actions">
              <button type="button" class="cs-owner-btn" onclick="openAddCommunitySpotForm('${safeId}')">Edit</button>
              <button type="button" class="cs-owner-btn" onclick="csCloseSpot('${safeId}')">Tandai Tutup</button>
              <button type="button" class="cs-owner-btn danger" onclick="csDeleteSpot('${safeId}')">Hapus</button>
            </div>
          ` : ''}
        </div>
      `;
    }).join('');
  }

  window.updateCommunitySpotsLayer = function (recreate) {
    if (typeof mapInstance === 'undefined' || !mapInstance || !mapInstance.isStyleLoaded()) return;
    _ensureCategoryIcons();
    const fc = {
      type: 'FeatureCollection',
      features: _csAuth.signedIn
        ? _csSpots.map((s) => {
            const iconKey = _resolveIconKey(s);
            const def = ICON_DEFS[iconKey] || ICON_DEFS.lainnya;
            return {
              type: 'Feature',
              properties: {
                id: s.id,
                name: s.name,
                color: def.color,
                iconId: `cs-ico-${iconKey}`,
                label: s.name,
              },
              geometry: { type: 'Point', coordinates: [s.lng, s.lat] },
            };
          })
        : [],
    };
    try {
      const src = mapInstance.getSource('community-spots-src');
      if (src && !recreate) {
        src.setData(fc);
        if (!mapInstance.getLayer('community-spots-symbol')) {
          recreate = true;
        } else {
          return;
        }
      }
      ['community-spots-label', 'community-spots-symbol', 'community-spots-circle'].forEach((l) => {
        if (mapInstance.getLayer(l)) mapInstance.removeLayer(l);
      });
      if (mapInstance.getSource('community-spots-src')) mapInstance.removeSource('community-spots-src');

      mapInstance.addSource('community-spots-src', { type: 'geojson', data: fc });
      mapInstance.addLayer({
        id: 'community-spots-symbol',
        type: 'symbol',
        source: 'community-spots-src',
        layout: {
          'icon-image': ['get', 'iconId'],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.72, 14, 0.92, 17, 1.04],
          'icon-anchor': 'bottom',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });
      try {
        mapInstance.addLayer({
          id: 'community-spots-label',
          type: 'symbol',
          source: 'community-spots-src',
          minzoom: 12.5,
          layout: {
            'text-field': ['get', 'label'],
            'text-size': 10.5,
            'text-offset': [0, 0.25],
            'text-anchor': 'top',
            'text-optional': true,
            'text-max-width': 9,
          },
          paint: {
            'text-color': '#ffffff',
            'text-halo-color': '#0b1116',
            'text-halo-width': 1.8,
          },
        });
      } catch (e) {}

      if (!_csMapClickBound) {
        _csMapClickBound = true;
        mapInstance.on('click', 'community-spots-symbol', (e) => {
          const f = e.features && e.features[0];
          if (!f || !f.properties) return;
          openCommunitySpotsSheet();
        });
      }
    } catch (e) {}
  };

  const CAT_SYNONYMS = {
    bengkel_ev:   'bengkel ev servis motor listrik molis gesits',
    bengkel_umum: 'bengkel umum servis motor',
    tambal_ban:   'tambal ban bocor pompa angin',
    cas_umum:     'colokan cas charge charger listrik splu',
    mushola:      'mushola musala musholla masjid surau langgar sholat',
    warung:       'warung makan kuliner nasi soto bakso mie angkringan',
    minimarket:   'minimarket alfamart indomaret mart alfa indo',
    kafe:         'kafe cafe kopi coffee nongkrong',
    rest_area:    'rest area istirahat gazebo tempat teduh',
    lainnya:      '',
  };

  window.getCommunitySpots = function () {
    if (!_csSpots.length && _hasNative()) {
      try {
        const s = JSON.parse(Android.getCommunitySpotsCache() || '[]');
        if (Array.isArray(s) && s.length) _csSpots = s;
      } catch (e) {}
    }
    return _csSpots.slice();
  };

  window.searchCommunitySpots = function (query) {
    const q = String(query || '').trim().toLowerCase();
    if (q.length < 2) return [];
    const spots = window.getCommunitySpots();
    if (!spots.length) return [];

    const stopWords = new Set(['di', 'ke', 'dan', 'dekat', 'jalan', 'jl', 'yg', 'yang']);
    const rawTokens = q.split(/\s+/).filter(Boolean);
    const tokens = rawTokens.filter((t) => t.length >= 2 && !stopWords.has(t));
    const checkTokens = tokens.length ? tokens : rawTokens;

    const scored = [];
    for (const s of spots) {
      if (!s || !Number.isFinite(Number(s.lat)) || !Number.isFinite(Number(s.lng))) continue;
      const catLbl = _catLabel(s);
      const nameHay = String(s.name || '').toLowerCase();
      const catHay = `${catLbl} ${s.customCategory || ''} ${CAT_SYNONYMS[s.category] || ''}`.toLowerCase();
      const notesHay = String(s.notes || '').toLowerCase();
      const ownerHay = String(s.ownerName || '').toLowerCase();
      const fullHay = `${nameHay} ${catHay} ${notesHay} ${ownerHay}`;

      let score = 0;
      let matchedTokens = 0;
      let strongHit = false;
      if (nameHay.includes(q)) { score += 800; strongHit = true; }
      else if (fullHay.includes(q)) { score += 600; strongHit = true; }

      for (const t of checkTokens) {
        let hit = false;
        if (nameHay.includes(t)) { score += 160; hit = true; if (t.length >= 3) strongHit = true; }
        else if (catHay.includes(t)) { score += 110; hit = true; if (t.length >= 3) strongHit = true; }
        else if (notesHay.includes(t) || ownerHay.includes(t)) { score += 70; hit = true; }
        if (hit) matchedTokens++;
      }

      if (!matchedTokens) continue;
      if (checkTokens.length > 1 && matchedTokens === checkTokens.length) {
        score += 220;
      } else if (checkTokens.length > 1 && !strongHit) {
        continue;
      }

      const distM = _distTo(s);
      if (Number.isFinite(distM)) score -= Math.min(40, distM / 5000);
      scored.push({ s, catLbl, distM, score });
    }

    scored.sort((a, b) => b.score - a.score || (a.distM - b.distM));
    return scored.slice(0, 6).map(({ s, catLbl, distM }) => {
      const iconKey = _resolveIconKey(s);
      const def = ICON_DEFS[iconKey] || ICON_DEFS.lainnya;
      const distTxt = Number.isFinite(distM) ? _fmtDist(distM) : '';
      const shortNotes = s.notes ? String(s.notes).trim().slice(0, 48) : '';
      return {
        icon: `<span class="sri-svg-badge" style="background:${def.color}">${_csIconSvg(iconKey)}</span>`,
        isCommunity: true,
        spotId: s.id,
        label: s.name,
        sublabel: [distTxt, catLbl, 'Spot Komunitas', shortNotes].filter(Boolean).join(' · '),
        lng: Number(s.lng),
        lat: Number(s.lat),
      };
    });
  };

  // Sinkron otomatis saat aplikasi dibuka
  setTimeout(_syncFromNative, 900);
})();
