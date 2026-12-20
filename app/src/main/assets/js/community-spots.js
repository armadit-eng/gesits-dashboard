// ═══════════════════════════════════════════════════════════════
// Gesits Nav — Titik Bengkel & Spot EV Komunitas (Firebase Firestore)
// Semua data dibagikan antar pengguna melalui Firestore dan
// dilindungi Google Sign-In + Firestore Security Rules.
// ═══════════════════════════════════════════════════════════════

(function () {
  const CAT_META = {
    bengkel_ev:   { label: 'Bengkel EV',          short: 'EV',         color: '#00e676', icon: '⚡' },
    bengkel_umum: { label: 'Bengkel Umum',        short: 'Bengkel',    color: '#38bdf8', icon: '🔧' },
    tambal_ban:   { label: 'Tambal Ban',          short: 'Ban',        color: '#fb923c', icon: '🛞' },
    cas_umum:     { label: 'Colokan Cas',         short: 'Cas',        color: '#facc15', icon: '🔌' },
    warung:       { label: 'Warung / Makan',      short: 'Warung',     color: '#f472b6', icon: '🍜' },
    minimarket:   { label: 'Alfamart / Indomaret', short: 'Minimarket', color: '#ef4444', icon: '🏪' },
    kafe:         { label: 'Kafe / Kopi',         short: 'Kafe',       color: '#a78bfa', icon: '☕' },
    rest_area:    { label: 'Rest Area',           short: 'Rest',       color: '#2dd4bf', icon: '🛏️' },
    lainnya:      { label: 'Custom',              short: 'Custom',     color: '#94a3b8', icon: '🏷️' },
  };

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
      const m = CAT_META[s.category] || CAT_META.lainnya;
      const isOwner = _csAuth.uid && s.ownerId === _csAuth.uid;
      const safeId = _escapeHtml(s.id);
      return `
        <div class="cs-card" data-spot-id="${safeId}">
          <div class="cs-card-head">
            <div class="cs-card-badge" style="--cs-accent:${m.color}">${m.icon} ${_escapeHtml(_catLabel(s))}</div>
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
    const fc = {
      type: 'FeatureCollection',
      features: _csAuth.signedIn
        ? _csSpots.map((s) => {
            const m = CAT_META[s.category] || CAT_META.lainnya;
            return {
              type: 'Feature',
              properties: {
                id: s.id,
                name: s.name,
                color: m.color,
                label: `${m.icon} ${s.name}`,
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
        return;
      }
      ['community-spots-label', 'community-spots-circle'].forEach((l) => {
        if (mapInstance.getLayer(l)) mapInstance.removeLayer(l);
      });
      if (mapInstance.getSource('community-spots-src')) mapInstance.removeSource('community-spots-src');

      mapInstance.addSource('community-spots-src', { type: 'geojson', data: fc });
      mapInstance.addLayer({
        id: 'community-spots-circle',
        type: 'circle',
        source: 'community-spots-src',
        paint: {
          'circle-radius': 8.5,
          'circle-color': ['get', 'color'],
          'circle-stroke-width': 2.2,
          'circle-stroke-color': '#ffffff',
          'circle-opacity': 0.94,
        },
      });
      mapInstance.addLayer({
        id: 'community-spots-label',
        type: 'symbol',
        source: 'community-spots-src',
        minzoom: 12,
        layout: {
          'text-field': ['get', 'label'],
          'text-size': 10.5,
          'text-offset': [0, 1.35],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: {
          'text-color': '#ffffff',
          'text-halo-color': '#0b1116',
          'text-halo-width': 1.8,
        },
      });

      if (!_csMapClickBound) {
        _csMapClickBound = true;
        mapInstance.on('click', 'community-spots-circle', (e) => {
          const f = e.features && e.features[0];
          if (!f || !f.properties) return;
          openCommunitySpotsSheet();
        });
      }
    } catch (e) {}
  };

  // Sinkron otomatis saat aplikasi dibuka
  setTimeout(_syncFromNative, 900);
})();
