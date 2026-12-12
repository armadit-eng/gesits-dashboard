(function(){
  'use strict';
  const REDUCED_MOTION = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // ── 1. Material Ink Ripple (InkWell) untuk elemen interaktif ──
  const RIPPLE_SEL = [
    '.tab', '.aksi-btn', '.akun-card', '.akun-footer-link', '.pintasan-item',
    '.conn-chip', '.conn-summary-chip', '.diag-tab', '.batt-source-tab',
    '.chg-tab-btn', '.modal-btn', '.dash-primary-btn', '.dest-go-btn',
    '.btn-std', '.btn-std-sm', '.btn-std-pill', '.preset-btn', '.wiz-opt-btn',
    '.music-btn', '.nm-action-row', '.nm-tile', '.nm-nav-tab-btn',
    '.route-alt-chip', '.nav-qa-btn', '.side-ctrl-btn', '.trip-act-btn',
    '.hq-btn', '.action-btn', '.dev-features-toggle', '.nav-ctrl-btn',
    '.nav-mode-btn', '.greet-refresh', '.ev-charge-btn', '.report-replay-cta',
    '.report-gpx-cta'
  ].join(',');

  document.addEventListener('pointerdown', function(e){
    if(REDUCED_MOTION()) return;
    if(e.button !== undefined && e.button !== 0) return;
    const raw = e.target;
    if(!raw || !raw.closest) return;
    const host = raw.closest(RIPPLE_SEL);
    if(!host || host.disabled) return;

    const rect = host.getBoundingClientRect();
    if(!rect.width || !rect.height) return;

    const cs = getComputedStyle(host);
    if(cs.position === 'static') host.style.position = 'relative';
    if(cs.overflow !== 'hidden') host.style.overflow = 'hidden';

    const size = Math.max(rect.width, rect.height) * 2.15;
    const x = (e.clientX ? e.clientX - rect.left : rect.width / 2) - size / 2;
    const y = (e.clientY ? e.clientY - rect.top : rect.height / 2) - size / 2;

    const ink = document.createElement('span');
    ink.className = 'fl-ink';
    if(host.classList.contains('dash-primary-btn') || host.classList.contains('dest-go-btn') ||
       host.classList.contains('primary') || host.classList.contains('report-replay-cta') ||
       host.classList.contains('ev-charge-btn')){
      ink.classList.add('fl-ink-light');
    }
    ink.style.width = ink.style.height = size + 'px';
    ink.style.left = x + 'px';
    ink.style.top = y + 'px';
    host.appendChild(ink);

    const cleanup = () => { if(ink.parentNode) ink.remove(); };
    ink.addEventListener('animationend', cleanup, { once: true });
    setTimeout(cleanup, 580);
  }, { passive: true });

  // ── 2. TopAppBar Scrolled-Under Elevation (ala Flutter SliverAppBar) ──
  function syncTopbarElevation(screenEl){
    const topbar = document.querySelector('.topbar');
    const strip = document.getElementById('connStrip');
    if(!topbar) return;
    const active = screenEl || document.querySelector('.screen.active');
    const scrolled = !!(active && active.scrollTop > 6);
    topbar.classList.toggle('fl-topbar-scrolled', scrolled);
    if(strip) strip.classList.toggle('fl-topbar-scrolled', scrolled);
  }
  window._flSyncTopbarElevation = syncTopbarElevation;

  function bindScrollElevation(){
    ['screen-home', 'screen-diagnosis', 'screen-akun', 'screen-stats'].forEach(function(id){
      const el = document.getElementById(id);
      if(!el || el._flScrollBound) return;
      el._flScrollBound = true;
      el.addEventListener('scroll', function(){
        if(el.classList.contains('active')) syncTopbarElevation(el);
      }, { passive: true });
    });
    syncTopbarElevation();
  }

  // ── 3. Swipe-Down-to-Dismiss pada Bottom Sheet (handle/header) ──
  function bindSheetDrag(){
    let dragSheet = null, dragOverlay = null, startY = 0, dy = 0, tracking = false;
    document.addEventListener('touchstart', function(e){
      if(!e.touches || e.touches.length !== 1) return;
      const t = e.target;
      if(!t || !t.closest) return;
      const overlay = t.closest('.modal-overlay.show, .np-sheet-bg.show, .report-overlay.show');
      if(!overlay || overlay.classList.contains('apk-dl-overlay')) return;
      if(overlay.id === 'apkDownloadModal' || overlay.id === 'apkConflictModal') return;
      const sheet = overlay.querySelector('.modal, .np-sheet, .report-sheet');
      if(!sheet) return;
      const onHandle = !!t.closest('.modal-handle, .report-handle, .np-sheet-hdr');
      const rect = sheet.getBoundingClientRect();
      const nearTop = (e.touches[0].clientY - rect.top) <= 44;
      if(!onHandle && !(nearTop && sheet.scrollTop <= 0)) return;
      if(sheet.scrollTop > 2) return;
      dragOverlay = overlay;
      dragSheet = sheet;
      startY = e.touches[0].clientY;
      dy = 0;
      tracking = true;
      dragSheet.style.transition = 'none';
    }, { passive: true });

    document.addEventListener('touchmove', function(e){
      if(!tracking || !dragSheet || !e.touches || e.touches.length !== 1) return;
      const delta = e.touches[0].clientY - startY;
      if(delta <= 0){ dy = 0; dragSheet.style.transform = ''; return; }
      dy = delta;
      const damped = delta < 120 ? delta : 120 + (delta - 120) * 0.45;
      dragSheet.style.transform = 'translateY(' + damped.toFixed(1) + 'px)';
    }, { passive: true });

    function endDrag(){
      if(!tracking || !dragSheet) return;
      tracking = false;
      const sheet = dragSheet;
      const overlay = dragOverlay;
      dragSheet = null;
      dragOverlay = null;
      sheet.style.transition = 'transform .24s cubic-bezier(0.22, 1, 0.36, 1)';
      if(dy >= 78 && overlay){
        sheet.style.transform = 'translateY(105%)';
        setTimeout(function(){
          sheet.style.transition = '';
          sheet.style.transform = '';
          if(overlay.id === 'setupWizardModal' && typeof closeSetupWizard === 'function'){
            closeSetupWizard(false);
          } else if(overlay.classList.contains('np-sheet-bg') && typeof closeNpSheet === 'function'){
            closeNpSheet(overlay.id);
          } else if(overlay.id === 'tripReportOverlay' && typeof closeTripReport === 'function'){
            closeTripReport();
          } else if(typeof closeModal === 'function' && overlay.classList.contains('modal-overlay')){
            closeModal(overlay.id);
          } else {
            overlay.classList.remove('show');
          }
        }, 180);
      } else {
        sheet.style.transform = '';
        setTimeout(function(){ sheet.style.transition = ''; }, 250);
      }
      dy = 0;
    }
    document.addEventListener('touchend', endDrag, { passive: true });
    document.addEventListener('touchcancel', endDrag, { passive: true });
  }

  if(document.readyState === 'loading'){
    document.addEventListener('DOMContentLoaded', function(){
      bindScrollElevation();
      bindSheetDrag();
    }, { once: true });
  } else {
    bindScrollElevation();
    bindSheetDrag();
  }
})();
