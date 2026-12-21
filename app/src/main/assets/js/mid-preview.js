// ══════════════════════════════════════════════════════════════════════════
// Live Preview AT+MAPS (350x225 OLED) di Pengaturan
// Mereplikasi render NativeMapStreamer.java untuk mode Penuh, Split, Teks,
// dan HUD (Rambu / Minimal / Touring EV) lengkap dengan tema & skala teks.
// ══════════════════════════════════════════════════════════════════════════
(function(){
  const W = 350, H = 225;

  const THEMES = {
    hijau_cyan:    { accent:'#00E676', dist:'#38BDF8', warn:'#FFD54F', text:'#FFFFFF', meta:'#38BDF8', topMeta:'#FFD54F', roadFill:'#061B12', roadGlow:'rgba(0,230,118,0.20)', lane:'rgba(0,230,118,0.24)', chev:'77,245,176' },
    kuning_malam:  { accent:'#FFD54F', dist:'#FFFFFF', warn:'#FFAB00', text:'#FFE066', meta:'#38BDF8', topMeta:'#FFE066', roadFill:'#171406', roadGlow:'rgba(255,213,79,0.20)', lane:'rgba(255,213,79,0.24)', chev:'255,224,102' },
    amber_touring: { accent:'#FF9100', dist:'#AEEA00', warn:'#FF5252', text:'#FFFFFF', meta:'#FFD180', topMeta:'#FFD180', roadFill:'#1A1006', roadGlow:'rgba(255,145,0,0.22)', lane:'rgba(255,145,0,0.24)', chev:'255,171,64' },
    putih_tajam:   { accent:'#FFFFFF', dist:'#38BDF8', warn:'#FFD54F', text:'#FFFFFF', meta:'#00E676', topMeta:'#E2E8F0', roadFill:'#111827', roadGlow:'rgba(255,255,255,0.18)', lane:'rgba(255,255,255,0.22)', chev:'226,232,240' }
  };

  const SCALES = { normal: 1.0, besar: 1.12, xl: 1.24 };

  const SPOT_COLORS = {
    mushola: '#10B981',
    spklu: '#F59E0B',
    bengkel_ev: '#38BDF8',
    tambal_ban: '#FB923C',
    bengkel: '#94A3B8'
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

  function _drawScooter(ctx, cx, cy, sc){
    ctx.save();
    // Ground oval
    ctx.fillStyle = 'rgba(56,189,248,0.32)';
    ctx.beginPath(); ctx.ellipse(cx, cy + 16*sc, 29*sc, 9*sc, 0, 0, Math.PI*2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.lineWidth = 2.4*sc; ctx.stroke();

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

  function _drawNextTurnPill(ctx, x, y, sc, th, nextLabel, dir){
    ctx.save();
    const w = 78 * sc, h = 24 * sc;
    _rr(ctx, x, y, w, h, 11 * sc);
    ctx.fillStyle = '#0E1D2E'; ctx.fill();
    ctx.strokeStyle = th.accent; ctx.lineWidth = 2.2; ctx.stroke();
    ctx.fillStyle = '#FFFFFF'; ctx.font = '900 9.6px system-ui,sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText('LALU', x + 6.5*sc, y + h/2 + 0.5);
    _drawRightArrow(ctx, x + 44*sc, y + h/2, 7.2*sc, '#FFFFFF', th.accent, 0.8, dir || 'left');
    ctx.fillStyle = th.meta; ctx.font = '900 9.6px system-ui,sans-serif';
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

  function _drawSpotPill(ctx, cx, y, spot){
    const col = SPOT_COLORS[spot.cat] || '#10B981';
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
    ctx.fillStyle = '#0E1D2E'; ctx.fill();
    ctx.strokeStyle = col; ctx.lineWidth = 2.4; ctx.stroke();
    if(isMushola){
      _drawMoonIcon(ctx, x + 11.5, y + 12.5, 5.4, col, '#0E1D2E');
    } else {
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(x + 11.5, y + 12.5, 4.8, 0, Math.PI*2); ctx.fill();
    }
    ctx.fillStyle = '#FFFFFF'; ctx.font = '900 10.2px system-ui,sans-serif';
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

    // Bottom navigation bar
    const by = H - 56;
    ctx.fillStyle = 'rgba(11,22,32,0.92)'; ctx.fillRect(0, by, W, 56);
    ctx.fillStyle = th.accent; ctx.fillRect(0, by, 3, 56);
    _drawRightArrow(ctx, 30, by + 28, 16, th.accent, '#FFFFFF', 1.2, 'right');
    ctx.fillStyle = th.text; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = `900 ${Math.round(16*k)}px system-ui,sans-serif`;
    ctx.fillText(st.distTxt + '  Belok kanan', 58, by + 17);
    ctx.fillStyle = '#B3E5FC'; ctx.font = '700 11.5px system-ui,sans-serif';
    ctx.fillText(_ellipsize(ctx, 'KE ' + st.road, 270), 58, by + 35);
    ctx.fillStyle = th.meta; ctx.font = '800 10px system-ui,sans-serif';
    ctx.fillText('SISA 3.4 km · ETA 7 mnt · TIBA 15:10', 58, by + 48);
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
    ctx.fillStyle = th.text; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = `900 ${Math.min(26, Math.round(23*k))}px system-ui,sans-serif`;
    ctx.fillText(st.distTxt, mapW + 46, 28);
    _drawNextTurnPill(ctx, W - 72, 46, 0.92, th, st.nextTurn.distTxt, st.nextTurn.dir);

    ctx.fillStyle = th.text; ctx.font = '800 13px system-ui,sans-serif';
    ctx.fillText('Belok kanan', L, 68);
    ctx.fillStyle = '#B3E5FC'; ctx.font = '700 11px system-ui,sans-serif';
    ctx.fillText(_ellipsize(ctx, 'KE ' + st.road, TW), L, 86);
    ctx.fillStyle = '#FFFFFF'; ctx.font = '800 11.5px system-ui,sans-serif';
    ctx.fillText('SISA 3.4 km', L, 106);
    ctx.fillStyle = th.accent; ctx.font = '800 11.5px system-ui,sans-serif';
    ctx.fillText('ETA 7 mnt  15:10', L, 122);
    ctx.fillStyle = '#E2E8F0'; ctx.font = '800 10.5px system-ui,sans-serif';
    ctx.fillText('TIBA SOC ' + st.arrSoc + '% · ' + st.spot.tag, L, 138);

    // Elevation profile card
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
    ctx.strokeStyle = th.accent; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(cx1 + 8, cy1 + 22 + pts[0]*(ch - 28), 3.2, 0, Math.PI*2); ctx.fill();
  }

  function _drawTextPreview(ctx, st, th, k){
    ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = th.accent; ctx.fillRect(0, 0, W, 5);

    ctx.fillStyle = th.topMeta; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '900 15px system-ui,sans-serif';
    ctx.fillText(st.topMeta, W/2, 20);

    _drawRightArrow(ctx, W/2, 66, 33, '#FFFFFF', th.accent, 2.0, 'right');

    ctx.fillStyle = th.dist;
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
    ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, W, H);
    const minimal = st.hudStyle === 'minimal';
    const touring = st.hudStyle === 'touring';

    // Thick side arcs (speed left, SOC right)
    ctx.lineCap = 'round'; ctx.lineWidth = 5.6;
    ctx.strokeStyle = '#283E52';
    ctx.beginPath(); ctx.arc(46, 115, 38, Math.PI*0.78, Math.PI*1.22); ctx.stroke();
    ctx.strokeStyle = th.meta;
    ctx.beginPath(); ctx.arc(46, 115, 38, Math.PI*0.92, Math.PI*1.22); ctx.stroke();

    ctx.strokeStyle = '#283E52';
    ctx.beginPath(); ctx.arc(W - 46, 115, 38, -Math.PI*0.22, Math.PI*0.22); ctx.stroke();
    ctx.strokeStyle = th.accent;
    ctx.beginPath(); ctx.arc(W - 46, 115, 38, -Math.PI*0.14, Math.PI*0.22); ctx.stroke();

    // Wider, thicker 3D neon road
    const bL = W/2 - 66, bR = W/2 + 66, bY = H - 28;
    const tCX = W/2 + 22, tL = tCX - 18, tR = tCX + 18, tY = 74;
    const cLX = W/2 - 23, cRX = W/2 + 37, cY = 128;

    ctx.beginPath();
    ctx.moveTo(bL, bY); ctx.quadraticCurveTo(cLX, cY, tL, tY);
    ctx.lineTo(tR, tY); ctx.quadraticCurveTo(cRX, cY, bR, bY);
    ctx.closePath();
    ctx.fillStyle = th.roadFill; ctx.fill();

    if(!minimal){
      ctx.strokeStyle = th.lane; ctx.lineWidth = 2.2;
      [-1, 1].forEach(lane => {
        ctx.beginPath();
        ctx.moveTo(W/2 + lane*28, bY);
        ctx.quadraticCurveTo(W/2 + lane*13 + 7, cY, tCX + lane*7, tY);
        ctx.stroke();
      });
    }

    ctx.strokeStyle = th.accent; ctx.lineWidth = 5.8;
    ctx.beginPath(); ctx.moveTo(bL, bY); ctx.quadraticCurveTo(cLX, cY, tL, tY); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(bR, bY); ctx.quadraticCurveTo(cRX, cY, tR, tY); ctx.stroke();
    ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(bL, bY); ctx.quadraticCurveTo(cLX, cY, tL, tY); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(bR, bY); ctx.quadraticCurveTo(cRX, cY, tR, tY); ctx.stroke();

    // Bold forward chevrons
    for(let i = 0; i < 3; i++){
      const t = 0.28 + i * 0.25;
      const omt = 1 - t;
      const cx = omt*omt*(W/2) + 2*omt*t*(W/2 + 7) + t*t*tCX;
      const cy = omt*omt*bY + 2*omt*t*cY + t*t*tY;
      const cw = 21 - 10*t, ch = 10 - 4.5*t;
      ctx.strokeStyle = i === 0 ? '#FFFFFF' : th.accent;
      ctx.lineWidth = 4.8 - 1.4*t; ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - cw, cy + ch*0.45);
      ctx.lineTo(cx, cy - ch*0.55);
      ctx.lineTo(cx + cw, cy + ch*0.45);
      ctx.stroke();
    }

    _drawScooter(ctx, W/2, 166, 0.96);

    // Header: bold arrow + distance + road + Next Turn pill
    ctx.font = `900 ${Math.min(34, Math.round(29*k))}px system-ui,sans-serif`;
    const dw = ctx.measureText(st.distTxt).width;
    const startX = Math.max(18, (W - 84 - (42 + dw)) / 2);
    _drawRightArrow(ctx, startX + 14, 25, 16.5, '#FFFFFF', th.accent, 1.6, 'right');
    ctx.fillStyle = th.dist; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(st.distTxt, startX + 42, 26);

    ctx.fillStyle = th.text; ctx.textAlign = 'center';
    ctx.font = '900 15.8px system-ui,sans-serif';
    ctx.fillText(_ellipsize(ctx, st.road, W - 40), W/2, 54);

    _drawNextTurnPill(ctx, W - 84, 11, 0.96, th, st.nextTurn.distTxt, st.nextTurn.dir);

    if(touring){
      const chips = [
        { k: 'EFF',     v: st.eff + ' Wh/km', c: th.accent },
        { k: 'MOT/INV', v: st.tmot + '°/' + st.tinv + '°', c: '#FFD54F' },
        { k: 'TIBA SOC',v: st.arrSoc + '%', c: th.meta }
      ];
      chips.forEach((ch, idx) => {
        const y = 72 + idx * 38;
        _rr(ctx, 10, y, 100, 34, 8);
        ctx.fillStyle = '#0E1D2E'; ctx.fill();
        ctx.strokeStyle = ch.c; ctx.lineWidth = 2.3; ctx.stroke();
        ctx.fillStyle = '#FFFFFF'; ctx.font = '900 9.6px system-ui,sans-serif';
        ctx.textAlign = 'left'; ctx.fillText(ch.k, 17, y + 10);
        ctx.fillStyle = ch.c; ctx.font = '900 14.2px system-ui,sans-serif';
        ctx.fillText(ch.v, 17, y + 23.5);
      });
      _rr(ctx, 10, 187, 80, 25, 12);
      ctx.fillStyle = '#1565C0'; ctx.fill();
      ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 2.2; ctx.stroke();
      ctx.fillStyle = '#FFFFFF'; ctx.font = '900 13px system-ui,sans-serif';
      ctx.textAlign = 'center'; ctx.fillText(st.spd + ' km/h', 50, 200);

      // Bold right mini elevation slope graph
      const gx = W - 110, gy = 72, gw = 100, gh = 76;
      _rr(ctx, gx, gy, gw, gh, 9);
      ctx.fillStyle = '#0E1D2E'; ctx.fill();
      ctx.strokeStyle = th.accent; ctx.lineWidth = 2.3; ctx.stroke();
      ctx.fillStyle = '#FFFFFF'; ctx.font = '900 10.5px system-ui,sans-serif';
      ctx.textAlign = 'left'; ctx.fillText('ELEV +4%', gx + 8, gy + 12.5);
      const pts = [0.76,0.68,0.64,0.48,0.34,0.28,0.38,0.52,0.42,0.24];
      ctx.beginPath();
      ctx.moveTo(gx + 8, gy + gh - 9);
      pts.forEach((v, i) => {
        ctx.lineTo(gx + 8 + (gw - 16) * (i / (pts.length - 1)), gy + 24 + v * (gh - 33));
      });
      ctx.lineTo(gx + gw - 8, gy + gh - 9);
      ctx.closePath();
      ctx.fillStyle = th.roadGlow; ctx.fill();
      ctx.beginPath();
      pts.forEach((v, i) => {
        const px = gx + 8 + (gw - 16) * (i / (pts.length - 1));
        const py = gy + 24 + v * (gh - 33);
        if(i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.strokeStyle = th.accent; ctx.lineWidth = 4.6; ctx.stroke();
      ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(gx + 8, gy + 24 + pts[0]*(gh - 33), 4.5, 0, Math.PI*2); ctx.fill();

      _drawSpotPill(ctx, W - 60, 154, st.spot);
    } else if(!minimal){
      ctx.fillStyle = '#1565C0'; ctx.beginPath(); ctx.arc(54, 152, 26, 0, Math.PI*2); ctx.fill();
      ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 2.6; ctx.stroke();
      ctx.fillStyle = '#FFFFFF'; ctx.textAlign = 'center'; ctx.font = '900 22px system-ui,sans-serif';
      ctx.fillText(String(st.spd), 54, 149);
      ctx.fillStyle = '#FFFFFF'; ctx.font = '900 9.5px system-ui,sans-serif';
      ctx.fillText('km/h', 54, 165);

      ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(46, 96, 22, 0, Math.PI*2); ctx.fill();
      ctx.strokeStyle = '#FF2E2E'; ctx.lineWidth = 5.2; ctx.beginPath(); ctx.arc(46, 96, 19.7, 0, Math.PI*2); ctx.stroke();
      ctx.fillStyle = '#0A0A0A'; ctx.font = '900 19px system-ui,sans-serif';
      ctx.fillText(String(st.advSpd), 46, 97);

      _drawSpotPill(ctx, W - 54, 84, st.spot);

      _rr(ctx, W - 96, 134, 84, 25, 10);
      ctx.fillStyle = '#0E1D2E'; ctx.fill();
      ctx.strokeStyle = th.accent; ctx.lineWidth = 2.2; ctx.stroke();
      ctx.fillStyle = th.accent; ctx.font = '900 12px system-ui,sans-serif';
      ctx.fillText('TIBA ' + st.arrSoc + '%', W - 54, 147);
    }

    ctx.fillStyle = '#FFFFFF'; ctx.textAlign = 'center'; ctx.font = '900 14.5px system-ui,sans-serif';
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
      const lbl = { full:'PENUH', split:'SPLIT', text:'TEKS OLED', hud:'HUD ' + (st.hudStyle === 'touring' ? 'TOURING EV' : st.hudStyle.toUpperCase()) }[st.layout] || 'OLED';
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
