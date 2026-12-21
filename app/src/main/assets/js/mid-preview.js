// ══════════════════════════════════════════════════════════════════════════
// Live Preview AT+MAPS (350x225 OLED) di Pengaturan
// Mereplikasi render NativeMapStreamer.java untuk mode Penuh, Split, Teks,
// dan HUD (Rambu / Minimal / Touring EV) lengkap dengan tema & skala teks.
// ══════════════════════════════════════════════════════════════════════════
(function(){
  const W = 350, H = 225;

  const THEMES = {
    hijau_cyan:    { accent:'#00E676', dist:'#FFFFFF', warn:'#FFD54F', text:'#FFFFFF', meta:'#38BDF8', topMeta:'#FFD54F', roadFill:'#061B12', lAccent:'#059669', lMeta:'#0369A1', lWarn:'#B45309', lRoad:'#D1FAE5' },
    kuning_malam:  { accent:'#FFD54F', dist:'#FFFFFF', warn:'#FFAB00', text:'#FFE066', meta:'#38BDF8', topMeta:'#FFE066', roadFill:'#171406', lAccent:'#B45309', lMeta:'#0369A1', lWarn:'#DC2626', lRoad:'#FEF3C7' },
    amber_touring: { accent:'#FF9100', dist:'#FFFFFF', warn:'#FF5252', text:'#FFFFFF', meta:'#FFD180', topMeta:'#FFD180', roadFill:'#1A1006', lAccent:'#EA580C', lMeta:'#0369A1', lWarn:'#DC2626', lRoad:'#FFEDD5' },
    putih_tajam:   { accent:'#FFFFFF', dist:'#FFFFFF', warn:'#FFD54F', text:'#FFFFFF', meta:'#00E676', topMeta:'#E2E8F0', roadFill:'#111827', lAccent:'#0F172A', lMeta:'#047857', lWarn:'#B45309', lRoad:'#CBD5E1' }
  };

  const SCALES = { normal: 1.0, besar: 1.12, xl: 1.24 };

  const SPOT_COLORS = {
    mushola: '#10B981',
    spklu: '#F59E0B',
    bengkel_ev: '#38BDF8',
    tambal_ban: '#FB923C',
    bengkel: '#94A3B8'
  };
  const SPOT_COLORS_LIGHT = {
    mushola: '#047857',
    spklu: '#B45309',
    bengkel_ev: '#0369A1',
    tambal_ban: '#C2410C',
    bengkel: '#334155'
  };
  let _riderCache = null;
  let _riderCacheCargo = null;

  function _getTheme(id){ return THEMES[id] || THEMES.hijau_cyan; }
  function _getScale(id){ return SCALES[id] || 1.0; }

  function _getRiderCanvas(){
    const cargo = (typeof window !== 'undefined' && typeof RIDER_CARGO !== 'undefined') ? !!RIDER_CARGO : false;
    if(_riderCache && _riderCacheCargo === cargo) return _riderCache;
    if(typeof _drawGesits3dMarker !== 'function') return null;
    try{
      const off = document.createElement('canvas');
      off.width = 128; off.height = 128;
      _drawGesits3dMarker(off, 0, 56, cargo);
      _riderCache = off;
      _riderCacheCargo = cargo;
      return off;
    }catch(e){ return null; }
  }

  function _rr(ctx, x, y, w, h, r){
    const rr = Math.min(r, w/2, h/2);
    ctx.beginPath();
    ctx.moveTo(x+rr, y);
    ctx.arcTo(x+w, y, x+w, y+h, rr);
    ctx.arcTo(x+w, y+h, x, y+h, rr);
    ctx.arcTo(x, y+h, x, y, rr);
    ctx.arcTo(x, y, x+w, y, rr);
    ctx.closePath();
  }

  function _ellipsize(ctx, txt, maxW){
    const s = String(txt || '');
    if(ctx.measureText(s).width <= maxW) return s;
    let out = s;
    while(out.length > 2 && ctx.measureText(out + '…').width > maxW){
      out = out.slice(0, -1);
    }
    return out + '…';
  }

  function _wrapLines(ctx, text, maxW, maxLines){
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    if(!words.length) return [];
    const lines = [];
    let cur = words[0];
    for(let i = 1; i < words.length; i++){
      const cand = cur + ' ' + words[i];
      if(ctx.measureText(cand).width <= maxW){
        cur = cand;
      } else {
        lines.push(cur);
        cur = words[i];
        if(lines.length === maxLines - 1){
          const rest = [cur].concat(words.slice(i + 1)).join(' ');
          lines.push(_ellipsize(ctx, rest, maxW));
          return lines;
        }
      }
    }
    lines.push(_ellipsize(ctx, cur, maxW));
    return lines.slice(0, maxLines);
  }

  function _drawRightArrow(ctx, cx, cy, r, fill, stroke, sw, dir){
    ctx.save();
    ctx.translate(cx, cy);
    if(dir === 'left') ctx.scale(-1, 1);
    const s = r / 22;
    ctx.beginPath();
    if(dir === 'straight'){
      ctx.moveTo(0, -19*s);
      ctx.lineTo(13*s, -3*s);
      ctx.lineTo(5*s, -3*s);
      ctx.lineTo(5*s, 18*s);
      ctx.lineTo(-5*s, 18*s);
      ctx.lineTo(-5*s, -3*s);
      ctx.lineTo(-13*s, -3*s);
    } else {
      ctx.moveTo(-10*s, 19*s);
      ctx.lineTo(-10*s, -1*s);
      ctx.quadraticCurveTo(-10*s, -10*s, -1*s, -10*s);
      ctx.lineTo(6*s, -10*s);
      ctx.lineTo(6*s, -18*s);
      ctx.lineTo(20*s, -6*s);
      ctx.lineTo(6*s, 6*s);
      ctx.lineTo(6*s, -2*s);
      ctx.lineTo(-1*s, -2*s);
      ctx.quadraticCurveTo(-3*s, -2*s, -3*s, 1*s);
      ctx.lineTo(-3*s, 19*s);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if(sw > 0 && stroke){
      ctx.strokeStyle = stroke;
      ctx.lineWidth = sw;
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
    ctx.restore();
  }

  function _drawScooter(ctx, cx, cy, sc, light){
    ctx.save();
    // Ground oval
    ctx.fillStyle = light ? 'rgba(2,132,199,0.20)' : 'rgba(56,189,248,0.32)';
    ctx.beginPath(); ctx.ellipse(cx, cy + 16*sc, 29*sc, 9*sc, 0, 0, Math.PI*2); ctx.fill();
    ctx.strokeStyle = light ? 'rgba(3,105,161,0.85)' : 'rgba(255,255,255,0.92)'; ctx.lineWidth = 2.4*sc; ctx.stroke();

    const rc = _getRiderCanvas();
    if(rc){
      const sz = 86 * sc;
      ctx.drawImage(rc, cx - sz*0.5, cy - sz*0.72, sz, sz);
      ctx.restore();
      return;
    }
    // Vector fallback (white GESITS + grey rider)
    ctx.fillStyle = '#1F2937'; _rr(ctx, cx-5.5*sc, cy+2*sc, 11*sc, 15*sc, 4*sc); ctx.fill();
    ctx.fillStyle = '#F1F5F9'; _rr(ctx, cx-12*sc, cy-11*sc, 24*sc, 19*sc, 6*sc); ctx.fill();
    ctx.fillStyle = '#EF4444'; _rr(ctx, cx-8.5*sc, cy-5*sc, 17*sc, 4.5*sc, 2*sc); ctx.fill();
    ctx.fillStyle = '#1E293B'; _rr(ctx, cx-9*sc, cy-15*sc, 18*sc, 10*sc, 4*sc); ctx.fill();
    ctx.strokeStyle = '#334155'; ctx.lineWidth = 2.6*sc; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(cx-16*sc, cy-22*sc); ctx.lineTo(cx+16*sc, cy-22*sc); ctx.stroke();
    ctx.fillStyle = '#64748B'; _rr(ctx, cx-10*sc, cy-27*sc, 20*sc, 17*sc, 6*sc); ctx.fill();
    ctx.fillStyle = '#CBD5E1'; ctx.beginPath(); ctx.arc(cx, cy-33*sc, 8.5*sc, 0, Math.PI*2); ctx.fill();
    ctx.restore();
  }

  function _drawNextTurnPill(ctx, x, y, sc, th, nextLabel, dir, light){
    ctx.save();
    const w = 78 * sc, h = 24 * sc;
    const acc = light ? th.lAccent : th.accent;
    _rr(ctx, x, y, w, h, 11 * sc);
    ctx.fillStyle = light ? '#FFFFFF' : '#0E1D2E'; ctx.fill();
    ctx.strokeStyle = acc; ctx.lineWidth = 2.2; ctx.stroke();
    ctx.fillStyle = light ? '#0F172A' : '#FFFFFF'; ctx.font = '900 9.6px system-ui,sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText('LALU', x + 6.5*sc, y + h/2 + 0.5);
    _drawRightArrow(ctx, x + 44*sc, y + h/2, 7.2*sc, light ? '#0F172A' : '#FFFFFF', acc, 0.8, dir || 'left');
    ctx.fillStyle = light ? th.lMeta : th.meta; ctx.font = '900 9.6px system-ui,sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(nextLabel || '90m', x + w - 6*sc, y + h/2 + 0.5);
    ctx.restore();
  }

  function _drawMoonIcon(ctx, cx, cy, r, col, bg){
    ctx.save();
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = bg;
    ctx.beginPath(); ctx.arc(cx + r*0.38, cy - r*0.24, r*0.84, 0, Math.PI*2); ctx.fill();
    ctx.restore();
  }

  function _drawSpotPill(ctx, cx, y, spot, light){
    const col = (light ? SPOT_COLORS_LIGHT[spot.cat] : SPOT_COLORS[spot.cat]) || (light ? '#047857' : '#10B981');
    const bgCol = light ? '#FFFFFF' : '#0E1D2E';
    const isMushola = spot.cat === 'mushola';
    const tag = spot.tag || 'MUSHOLA';
    const dtxt = spot.distTxt || '350m';
    ctx.save();
    ctx.font = '900 10.2px system-ui,sans-serif';
    const tw = ctx.measureText(tag).width;
    ctx.font = '900 13px system-ui,sans-serif';
    const dw = ctx.measureText(dtxt).width;
    const w = Math.min(100, Math.max(76, Math.max(tw, dw) + 24));
    const h = 40;
    const x = cx - w/2;
    _rr(ctx, x, y, w, h, 9);
    ctx.fillStyle = bgCol; ctx.fill();
    ctx.strokeStyle = col; ctx.lineWidth = 2.4; ctx.stroke();
    if(isMushola){
      _drawMoonIcon(ctx, x + 11.5, y + 12.5, 5.4, col, bgCol);
    } else {
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(x + 11.5, y + 12.5, 4.8, 0, Math.PI*2); ctx.fill();
    }
    ctx.fillStyle = light ? '#0F172A' : '#FFFFFF'; ctx.font = '900 10.2px system-ui,sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(_ellipsize(ctx, tag, w - 22), x + 20, y + 12.5);
    ctx.fillStyle = col; ctx.font = '900 13px system-ui,sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(dtxt, cx, y + 29);
    ctx.restore();
  }

  function _getPreviewState(){
    const isNav = !!(typeof navActive !== 'undefined' && navActive);
    const liveSpd = (typeof motoData !== 'undefined' && Number.isFinite(Number(motoData.spd)) && Number(motoData.spd) > 0)
      ? Math.round(Number(motoData.spd))
      : ((typeof userSpeedKmh !== 'undefined' && Number.isFinite(Number(userSpeedKmh)) && userSpeedKmh > 0) ? Math.round(userSpeedKmh) : null);
    const liveSoc = (typeof motoData !== 'undefined' && Number.isFinite(Number(motoData.soc)) && Number(motoData.soc) > 0)
      ? Math.round(Number(motoData.soc)) : null;
    const realSpot = (typeof _computeNearestSpotForMid === 'function') ? _computeNearestSpotForMid() : null;
    let prayerNote = null;
    try{
      if(typeof window.getTodayPrayerSchedule === 'function'){
        const ps = window.getTodayPrayerSchedule();
        if(ps && ps.next && ps.next.diffMin <= 25){
          prayerNote = `${ps.next.name.toUpperCase()} ${ps.next.diffMin}m`;
        }
      }
    }catch(e){}

    return {
      isLive: isNav,
      layout: (typeof MAP_LAYOUT !== 'undefined' && MAP_LAYOUT) ? MAP_LAYOUT : 'full',
      hudStyle: (typeof MID_HUD_STYLE !== 'undefined' && MID_HUD_STYLE) ? MID_HUD_STYLE : 'rambu',
      themeId: (typeof MID_THEME !== 'undefined' && MID_THEME) ? MID_THEME : 'hijau_cyan',
      scaleId: (typeof MID_TEXT_SCALE !== 'undefined' && MID_TEXT_SCALE) ? MID_TEXT_SCALE : 'normal',
      navOverlay: (typeof MID_NAV_OVERLAY === 'undefined') ? true : !!MID_NAV_OVERLAY,
      riderLow: (typeof RIDER_POS === 'undefined') ? true : (RIDER_POS !== 'center'),
      distTxt: isNav ? ((document.getElementById('navDist')?.textContent || '').trim() || '150 m') : '150 m',
      instr: isNav ? ((document.getElementById('navInstr')?.textContent || '').trim() || 'Belok kanan ke Jl. Slamet Riyadi') : 'Belok kanan ke Jl. Slamet Riyadi',
      road: isNav ? ((document.getElementById('navRoad')?.textContent || '').trim() || 'Jl. Slamet Riyadi') : 'Jl. Slamet Riyadi',
      topMeta: isNav ? '2.8 km · 15:03' : '3.4 km · 15:03',
      etaFoot: isNav ? '6 mnt · Tiba 15:09' : '7 mnt · Tiba 15:10',
      spd: liveSpd != null ? liveSpd : 47,
      advSpd: 50,
      soc: liveSoc != null ? liveSoc : 78,
      arrSoc: liveSoc != null ? Math.max(5, liveSoc - 8) : 68,
      eff: 26,
      tmot: 48,
      tinv: 41,
      prayerNote: prayerNote,
      spot: realSpot || { cat: 'mushola', tag: 'MUSHOLA', distTxt: '350m', lbl: 'MUSHOLA 350m' },
      isRealSpot: !!realSpot,
      nextTurn: { dir: 'left', distTxt: '90m' }
    };
  }

  function _drawFullPreview(ctx, st, th, k){
    // Background stylized dark road map
    ctx.fillStyle = '#0F172A'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#142033';
    for(let x = 20; x < W; x += 68){ ctx.fillRect(x, 0, 26, H); }
    ctx.strokeStyle = '#1E293B'; ctx.lineWidth = 10;
    ctx.beginPath(); ctx.moveTo(0, 96); ctx.lineTo(W, 96); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, 168); ctx.lineTo(W, 168); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(118, 0); ctx.lineTo(118, H); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(260, 0); ctx.lineTo(260, H); ctx.stroke();

    // Route polyline
    const ry = st.riderLow ? 136 : 112;
    ctx.strokeStyle = '#0284C7'; ctx.lineWidth = 10; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(175, H); ctx.lineTo(175, 96); ctx.lineTo(310, 96); ctx.stroke();
    ctx.strokeStyle = th.accent; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.moveTo(175, H); ctx.lineTo(175, 96); ctx.lineTo(310, 96); ctx.stroke();

    // 3D rider
    _drawScooter(ctx, 175, ry, 0.72);

    // Bottom navigation bar (hanya jika navOverlay aktif)
    if(st.navOverlay){
      const by = H - 56;
      ctx.fillStyle = 'rgba(11,22,32,0.92)'; ctx.fillRect(0, by, W, 56);
      ctx.fillStyle = th.accent; ctx.fillRect(0, by, 3, 56);
      _drawRightArrow(ctx, 30, by + 28, 16, th.accent, '#FFFFFF', 1.2, 'right');
      ctx.fillStyle = '#FFFFFF'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.font = `900 ${Math.round(16*k)}px system-ui,sans-serif`;
      ctx.fillText(st.distTxt + '  Belok kanan', 58, by + 17);
      ctx.fillStyle = '#B3E5FC'; ctx.font = '700 11.5px system-ui,sans-serif';
      ctx.fillText(_ellipsize(ctx, 'KE ' + st.road, 270), 58, by + 35);
      ctx.fillStyle = th.meta; ctx.font = '800 10px system-ui,sans-serif';
      ctx.fillText('SISA 3.4 km · ETA 7 mnt · TIBA 15:10', 58, by + 48);
    }
  }

  function _drawSplitPreview(ctx, st, th, k){
    const mapW = 196;
    // Left map area
    ctx.fillStyle = '#0F172A'; ctx.fillRect(0, 0, mapW, H);
    ctx.strokeStyle = '#1E293B'; ctx.lineWidth = 8;
    ctx.beginPath(); ctx.moveTo(0, 88); ctx.lineTo(mapW, 88); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(98, 0); ctx.lineTo(98, H); ctx.stroke();
    ctx.strokeStyle = '#0284C7'; ctx.lineWidth = 9; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(98, H); ctx.lineTo(98, 88); ctx.lineTo(mapW - 8, 88); ctx.stroke();
    ctx.strokeStyle = th.accent; ctx.lineWidth = 4.5;
    ctx.beginPath(); ctx.moveTo(98, H); ctx.lineTo(98, 88); ctx.lineTo(mapW - 8, 88); ctx.stroke();
    _drawScooter(ctx, 98, st.riderLow ? 156 : 112, 0.68);

    // Right info panel
    const pw = W - mapW, L = mapW + 8, TW = pw - 14;
    ctx.fillStyle = '#0B1620'; ctx.fillRect(mapW, 0, pw, H);
    ctx.fillStyle = th.accent; ctx.fillRect(mapW, 0, 2.5, H);

    _drawRightArrow(ctx, mapW + 24, 28, 16, th.accent, '#FFFFFF', 1.2, 'right');
    ctx.fillStyle = '#FFFFFF'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = `900 ${Math.min(26, Math.round(23*k))}px system-ui,sans-serif`;
    ctx.fillText(st.distTxt, mapW + 46, 28);
    if(st.navOverlay){
      _drawNextTurnPill(ctx, W - 72, 46, 0.92, th, st.nextTurn.distTxt, st.nextTurn.dir);
    }

    ctx.fillStyle = '#FFFFFF'; ctx.font = '800 13px system-ui,sans-serif';
    ctx.fillText('Belok kanan', L, 68);
    ctx.fillStyle = '#B3E5FC'; ctx.font = '700 11px system-ui,sans-serif';
    ctx.fillText(_ellipsize(ctx, 'KE ' + st.road, TW), L, 86);
    ctx.fillStyle = '#FFFFFF'; ctx.font = '800 11.5px system-ui,sans-serif';
    ctx.fillText('SISA 3.4 km', L, 106);
    ctx.fillStyle = th.accent; ctx.font = '800 11.5px system-ui,sans-serif';
    ctx.fillText('ETA 7 mnt  15:10', L, 122);
    ctx.fillStyle = '#E2E8F0'; ctx.font = '800 10.5px system-ui,sans-serif';
    ctx.fillText('TIBA SOC ' + st.arrSoc + '% · ' + st.spot.tag, L, 138);

    if(st.navOverlay){
      // Elevation profile card (garis tipis tanpa isian)
      const cx1 = mapW + 6, cy1 = 150, cw = pw - 12, ch = H - 156;
      _rr(ctx, cx1, cy1, cw, ch, 8);
      ctx.fillStyle = '#122230'; ctx.fill();
      ctx.strokeStyle = '#244156'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = '#94A3B8'; ctx.font = '800 9px system-ui,sans-serif';
      ctx.fillText('PROFIL RUTE · +4%', cx1 + 8, cy1 + 12);
      const pts = [0.68,0.62,0.58,0.44,0.36,0.32,0.42,0.50,0.40,0.28];
      ctx.beginPath();
      pts.forEach((v, i) => {
        const x = cx1 + 8 + (cw - 16) * (i / (pts.length - 1));
        const y = cy1 + 22 + v * (ch - 28);
        if(i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = th.accent; ctx.lineWidth = 2.1; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.stroke();
      ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(cx1 + 8, cy1 + 22 + pts[0]*(ch - 28), 3.0, 0, Math.PI*2); ctx.fill();
    }
  }

  function _drawTextPreview(ctx, st, th, k){
    ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = th.accent; ctx.fillRect(0, 0, W, 5);

    ctx.fillStyle = th.topMeta; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '900 15px system-ui,sans-serif';
    ctx.fillText(st.topMeta, W/2, 20);

    _drawRightArrow(ctx, W/2, 66, 33, '#FFFFFF', th.accent, 2.0, 'right');

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `900 ${Math.min(40, Math.round(34*k))}px system-ui,sans-serif`;
    ctx.fillText(st.distTxt, W/2, 114);

    // Left: Red advisory ring + overlapping blue speed circle
    const sx = 47, sy = 74, sr = 23;
    ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(sx, sy, sr, 0, Math.PI*2); ctx.fill();
    ctx.strokeStyle = '#FF2E2E'; ctx.lineWidth = 5.4; ctx.beginPath(); ctx.arc(sx, sy, sr - 2.4, 0, Math.PI*2); ctx.stroke();
    ctx.fillStyle = '#0A0A0A'; ctx.font = '900 19px system-ui,sans-serif';
    ctx.fillText(String(st.advSpd), sx, sy + 1);

    const bx = 77, by = 52, br = 16.5;
    ctx.fillStyle = '#1565C0'; ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI*2); ctx.fill();
    ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 2.4; ctx.stroke();
    ctx.fillStyle = '#FFFFFF'; ctx.font = '900 13.5px system-ui,sans-serif';
    ctx.fillText(String(st.spd), bx, by + 0.5);

    _drawNextTurnPill(ctx, 12, 104, 0.96, th, st.nextTurn.distTxt, st.nextTurn.dir);

    _drawSpotPill(ctx, W - 52, 50, st.spot);
    if(st.prayerNote){
      _rr(ctx, W - 102, 95, 96, 22, 11);
      ctx.fillStyle = '#0E1D2E'; ctx.fill();
      ctx.strokeStyle = '#10B981'; ctx.lineWidth = 2.0; ctx.stroke();
      ctx.fillStyle = '#6EE7B7'; ctx.font = '900 9.6px system-ui,sans-serif';
      ctx.fillText(_ellipsize(ctx, st.prayerNote, 84), W - 54, 106.5);
    }

    ctx.fillStyle = th.text;
    ctx.font = `900 ${Math.min(22, Math.round(18.5*k))}px system-ui,sans-serif`;
    const lines = _wrapLines(ctx, st.instr, W - 26, 2);
    if(lines.length === 1){
      ctx.fillText(lines[0], W/2, 158);
    } else {
      ctx.fillText(lines[0], W/2, 148);
      ctx.fillText(lines[1], W/2, 171);
    }

    ctx.fillStyle = '#334E68'; ctx.fillRect(20, 189, W - 40, 2);
    ctx.fillStyle = th.meta; ctx.font = '900 15.5px system-ui,sans-serif';
    ctx.fillText(st.etaFoot, W/2, 207);
  }

  function _drawHudPreview(ctx, st, th, k){
    // Mode Terang (siang hari) — latar putih bersih, teks hitam tajam, kontras maksimal di TFT MID
    ctx.fillStyle = '#F1F5F9'; ctx.fillRect(0, 0, W, H);
    const minimal = st.hudStyle === 'minimal';
    const touring = st.hudStyle === 'touring';
    const acc = th.lAccent, meta = th.lMeta, warn = th.lWarn, ink = '#0F172A';
    ctx.fillStyle = acc; ctx.fillRect(0, 0, W, 4.5);

    if(!touring){
      ctx.lineCap = 'round'; ctx.lineWidth = 5.4;
      ctx.strokeStyle = '#CBD5E1';
      ctx.beginPath(); ctx.arc(46, 115, 38, Math.PI*0.78, Math.PI*1.22); ctx.stroke();
      ctx.strokeStyle = meta;
      ctx.beginPath(); ctx.arc(46, 115, 38, Math.PI*0.92, Math.PI*1.22); ctx.stroke();

      ctx.strokeStyle = '#CBD5E1';
      ctx.beginPath(); ctx.arc(W - 46, 115, 38, -Math.PI*0.22, Math.PI*0.22); ctx.stroke();
      ctx.strokeStyle = acc;
      ctx.beginPath(); ctx.arc(W - 46, 115, 38, -Math.PI*0.14, Math.PI*0.22); ctx.stroke();
    }

    const bL = W/2 - (touring ? 56 : 66), bR = W/2 + (touring ? 56 : 66), bY = H - 28;
    const tCX = W/2 + (touring ? 16 : 22), tL = tCX - 16, tR = tCX + 16, tY = 74;
    const cLX = W/2 - (touring ? 22 : 23), cRX = W/2 + (touring ? 30 : 37), cY = 128;

    ctx.beginPath();
    ctx.moveTo(bL, bY); ctx.quadraticCurveTo(cLX, cY, tL, tY);
    ctx.lineTo(tR, tY); ctx.quadraticCurveTo(cRX, cY, bR, bY);
    ctx.closePath();
    ctx.fillStyle = th.lRoad; ctx.fill();

    if(!minimal && !touring){
      ctx.strokeStyle = 'rgba(15,23,42,0.16)'; ctx.lineWidth = 2.0;
      [-1, 1].forEach(lane => {
        ctx.beginPath();
        ctx.moveTo(W/2 + lane*28, bY);
        ctx.quadraticCurveTo(W/2 + lane*13 + 7, cY, tCX + lane*7, tY);
        ctx.stroke();
      });
    }

    ctx.strokeStyle = acc; ctx.lineWidth = touring ? 4.8 : 5.4;
    ctx.beginPath(); ctx.moveTo(bL, bY); ctx.quadraticCurveTo(cLX, cY, tL, tY); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(bR, bY); ctx.quadraticCurveTo(cRX, cY, tR, tY); ctx.stroke();

    for(let i = 0; i < 3; i++){
      const t = 0.28 + i * 0.25;
      const omt = 1 - t;
      const cx = omt*omt*(W/2) + 2*omt*t*(W/2 + 7) + t*t*tCX;
      const cy = omt*omt*bY + 2*omt*t*cY + t*t*tY;
      const cw = 21 - 10*t, ch = 10 - 4.5*t;
      ctx.strokeStyle = i === 0 ? ink : acc;
      ctx.lineWidth = 4.4 - 1.2*t; ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - cw, cy + ch*0.45);
      ctx.lineTo(cx, cy - ch*0.55);
      ctx.lineTo(cx + cw, cy + ch*0.45);
      ctx.stroke();
    }

    _drawScooter(ctx, W/2, 166, 0.96, true);

    ctx.font = `900 ${Math.min(34, Math.round(29*k))}px system-ui,sans-serif`;
    const dw = ctx.measureText(st.distTxt).width;
    const startX = Math.max(18, (W - 84 - (42 + dw)) / 2);
    _drawRightArrow(ctx, startX + 14, 26, 16.5, ink, acc, 1.2, 'right');
    ctx.fillStyle = ink; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(st.distTxt, startX + 42, 27);

    ctx.fillStyle = '#334155'; ctx.textAlign = 'center';
    ctx.font = '900 15.6px system-ui,sans-serif';
    ctx.fillText(_ellipsize(ctx, st.road, W - 40), W/2, 55);

    _drawNextTurnPill(ctx, W - 84, 12, 0.96, th, st.nextTurn.distTxt, st.nextTurn.dir, true);

    if(touring){
      _rr(ctx, 8, 72, 100, 112, 7);
      ctx.fillStyle = '#FFFFFF'; ctx.fill();
      ctx.strokeStyle = '#CBD5E1'; ctx.lineWidth = 1.4; ctx.stroke();
      ctx.fillStyle = acc; ctx.fillRect(8, 79, 4, 98);

      const chips = [
        { k: 'EFF',     v: st.eff + ' Wh/km', c: acc },
        { k: 'MOT/INV', v: st.tmot + '°/' + st.tinv + '°', c: warn },
        { k: 'TIBA SOC',v: st.arrSoc + '%', c: meta }
      ];
      chips.forEach((ch, idx) => {
        const y = 74 + idx * 36.5;
        if(idx > 0){
          ctx.fillStyle = '#E2E8F0';
          ctx.fillRect(17, y - 1, 84, 1.5);
        }
        ctx.fillStyle = '#475569'; ctx.font = '900 9.4px system-ui,sans-serif';
        ctx.textAlign = 'left'; ctx.fillText(ch.k, 18, y + 9.5);
        ctx.fillStyle = ch.c; ctx.font = '900 14.2px system-ui,sans-serif';
        ctx.fillText(ch.v, 18, y + 23.5);
      });

      _rr(ctx, 8, 189, 84, 23, 11);
      ctx.fillStyle = '#1D4ED8'; ctx.fill();
      ctx.fillStyle = '#FFFFFF'; ctx.font = '900 13px system-ui,sans-serif';
      ctx.textAlign = 'center'; ctx.fillText(st.spd + ' km/h', 50, 201);

      const gx = W - 108, gy = 72, gw = 100, gh = 124;
      _rr(ctx, gx, gy, gw, gh, 7);
      ctx.fillStyle = '#FFFFFF'; ctx.fill();
      ctx.strokeStyle = '#CBD5E1'; ctx.lineWidth = 1.4; ctx.stroke();
      ctx.fillStyle = acc; ctx.fillRect(W - 12, 79, 4, 110);

      ctx.fillStyle = ink; ctx.font = '900 10.2px system-ui,sans-serif';
      ctx.textAlign = 'left'; ctx.fillText('ELEV +4%', gx + 8, gy + 12.5);
      const pts = [0.76,0.68,0.64,0.48,0.34,0.28,0.38,0.52,0.42,0.24];
      ctx.beginPath();
      pts.forEach((v, i) => {
        const px = gx + 8 + (gw - 18) * (i / (pts.length - 1));
        const py = 97 + v * 48;
        if(i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.strokeStyle = acc; ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.stroke();
      ctx.fillStyle = ink; ctx.beginPath(); ctx.arc(gx + 8, 97 + pts[0]*48, 3.0, 0, Math.PI*2); ctx.fill();

      ctx.fillStyle = '#E2E8F0'; ctx.fillRect(gx + 8, 153, gw - 18, 1.5);
      ctx.fillStyle = ink; ctx.font = '900 9.8px system-ui,sans-serif';
      ctx.textAlign = 'left'; ctx.fillText(st.spot.tag, gx + 8, 165);
      ctx.fillStyle = SPOT_COLORS_LIGHT[st.spot.cat] || '#047857'; ctx.font = '900 13px system-ui,sans-serif';
      ctx.fillText(st.spot.distTxt || '350m', gx + 8, 181.5);
    } else if(!minimal){
      ctx.fillStyle = '#1D4ED8'; ctx.beginPath(); ctx.arc(54, 152, 26, 0, Math.PI*2); ctx.fill();
      ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 2.6; ctx.stroke();
      ctx.fillStyle = '#FFFFFF'; ctx.textAlign = 'center'; ctx.font = '900 22px system-ui,sans-serif';
      ctx.fillText(String(st.spd), 54, 149);
      ctx.fillStyle = '#FFFFFF'; ctx.font = '900 9.5px system-ui,sans-serif';
      ctx.fillText('km/h', 54, 165);

      ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(46, 96, 22, 0, Math.PI*2); ctx.fill();
      ctx.strokeStyle = '#DC2626'; ctx.lineWidth = 5.2; ctx.beginPath(); ctx.arc(46, 96, 19.7, 0, Math.PI*2); ctx.stroke();
      ctx.fillStyle = ink; ctx.font = '900 19px system-ui,sans-serif';
      ctx.fillText(String(st.advSpd), 46, 97);

      _drawSpotPill(ctx, W - 54, 84, st.spot, true);

      _rr(ctx, W - 96, 134, 84, 25, 10);
      ctx.fillStyle = '#FFFFFF'; ctx.fill();
      ctx.strokeStyle = acc; ctx.lineWidth = 2.2; ctx.stroke();
      ctx.fillStyle = acc; ctx.font = '900 12px system-ui,sans-serif';
      ctx.fillText('TIBA ' + st.arrSoc + '%', W - 54, 147);
    }

    ctx.fillStyle = ink; ctx.textAlign = 'center'; ctx.font = '900 14.5px system-ui,sans-serif';
    ctx.fillText('7 mnt · 3.4 km · 15:10', W/2, H - 12);
  }

  function renderMidLivePreview(){
    const cv = document.getElementById('midLivePreviewCanvas');
    if(!cv) return;
    const ctx = cv.getContext('2d');
    if(!ctx) return;

    const st = _getPreviewState();
    const th = _getTheme(st.themeId);
    const k = _getScale(st.scaleId);

    ctx.clearRect(0, 0, W, H);
    if(st.layout === 'full') _drawFullPreview(ctx, st, th, k);
    else if(st.layout === 'split') _drawSplitPreview(ctx, st, th, k);
    else if(st.layout === 'text') _drawTextPreview(ctx, st, th, k);
    else _drawHudPreview(ctx, st, th, k);

    const badge = document.getElementById('midLivePreviewBadge');
    if(badge){
      const lbl = { full:(st.navOverlay ? 'PENUH' : 'PETA MURNI'), split:(st.navOverlay ? 'SPLIT' : 'SPLIT RINGKAS'), text:'TEKS', hud:'HUD TERANG · ' + (st.hudStyle === 'touring' ? 'TOURING EV' : st.hudStyle.toUpperCase()) }[st.layout] || 'MID';
      badge.textContent = `350×225 · ${lbl}`;
    }
    const hint = document.getElementById('midLivePreviewHint');
    if(hint){
      const spotSrc = st.isRealSpot ? `Spot terdekat aktif: ${st.spot.lbl}.` : 'Contoh simulasi — otomatis memakai GPS, rute & spot komunitas asli saat berkendara.';
      hint.textContent = st.isLive ? `Menampilkan rute aktif · ${spotSrc}` : spotSrc;
    }
  }

  window.renderMidLivePreview = renderMidLivePreview;
  if(document.readyState === 'loading'){
    document.addEventListener('DOMContentLoaded', () => setTimeout(renderMidLivePreview, 80));
  } else {
    setTimeout(renderMidLivePreview, 80);
  }
})();
