// ═══════════════════════════════════════════════════════
// Gesits Touring Suite — BMS Sag Benchmark, Replay Pro,
// Multi-Stop Charging Cockpit, Konvoi Pro & MID Adaptive
// ═══════════════════════════════════════════════════════
(function(){
  'use strict';

  const SAG_STATE_KEY = 'trip_sag_state_v1';
  const TP_CFG_KEY = 'tp_touring_cfg_v1';
  const TP_PLANS_KEY = 'tp_saved_plans_v1';
  const MID_ADAPT_KEY = 'mid_adaptive_mode';

  function escHtml(s){
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // ─────────────────────────────────────────────────────
  // 1. ANALISIS VOLTAGE SAG & BMS BENCHMARK
  // ─────────────────────────────────────────────────────
  function _loadSagState(){
    try{
      const raw = JSON.parse(localStorage.getItem(SAG_STATE_KEY) || 'null');
      if(raw && typeof raw === 'object'){
        return {
          restV: Number.isFinite(raw.restV) ? raw.restV : null,
          restTs: Number.isFinite(raw.restTs) ? raw.restTs : 0,
          maxSagV: Number.isFinite(raw.maxSagV) ? raw.maxSagV : 0,
          maxSagPct: Number.isFinite(raw.maxSagPct) ? raw.maxSagPct : 0,
          sagPeakA: Number.isFinite(raw.sagPeakA) ? raw.sagPeakA : 0,
          sagMinV: Number.isFinite(raw.sagMinV) ? raw.sagMinV : null,
          mohmSamples: Array.isArray(raw.mohmSamples) ? raw.mohmSamples.slice(-40) : [],
          maxCellDeltaMv: Number.isFinite(raw.maxCellDeltaMv) ? raw.maxCellDeltaMv : null
        };
      }
    }catch(e){}
    return {
      restV: null, restTs: 0, maxSagV: 0, maxSagPct: 0,
      sagPeakA: 0, sagMinV: null, mohmSamples: [], maxCellDeltaMv: null
    };
  }

  let _sagState = _loadSagState();
  let _lastSagSaveMs = 0;

  function _saveSagState(force){
    const now = Date.now();
    if(!force && now - _lastSagSaveMs < 3000) return;
    _lastSagSaveMs = now;
    try{ localStorage.setItem(SAG_STATE_KEY, JSON.stringify(_sagState)); }catch(e){}
  }

  function resetCurrentTripSag(){
    _sagState = {
      restV: null, restTs: 0, maxSagV: 0, maxSagPct: 0,
      sagPeakA: 0, sagMinV: null, mohmSamples: [], maxCellDeltaMv: null
    };
    _saveSagState(true);
    try{ renderBattHealthBenchmark(); }catch(e){}
  }

  function recordBatteryHealthSample(vbat, ibat, spdKmh, deltaCellV){
    const now = Date.now();
    const v = Number(vbat);
    const iRaw = Number(ibat);
    const iAbs = Number.isFinite(iRaw) ? Math.abs(iRaw) : NaN;
    const spd = Number.isFinite(Number(spdKmh)) ? Number(spdKmh) : 0;

    if(Number.isFinite(Number(deltaCellV)) && Number(deltaCellV) > 0 && Number(deltaCellV) < 2.0){
      const mv = Math.round(Number(deltaCellV) * 1000);
      if(_sagState.maxCellDeltaMv == null || mv > _sagState.maxCellDeltaMv){
        _sagState.maxCellDeltaMv = mv;
      }
    }

    if(!Number.isFinite(v) || v < 20 || v > 150) return;

    // Tegangan istirahat: beban kecil (< 3.2 A) atau berhenti total
    if((Number.isFinite(iAbs) && iAbs <= 3.2) || (spd < 1.5 && (!Number.isFinite(iAbs) || iAbs < 4.5))){
      _sagState.restV = _sagState.restV == null ? v : (_sagState.restV * 0.65 + v * 0.35);
      _sagState.restTs = now;
      _saveSagState(false);
      return;
    }

    // Catat Voltage Sag saat tarikan beban aktif (>= 10 A, usia referensi rest <= 45 detik)
    if(Number.isFinite(iAbs) && iAbs >= 10 && _sagState.restV != null && (now - _sagState.restTs) <= 45000){
      const drop = _sagState.restV - v;
      if(drop > 0.25 && drop < 25){
        const pct = (drop / _sagState.restV) * 100;
        if(drop > _sagState.maxSagV){
          _sagState.maxSagV = +drop.toFixed(2);
          _sagState.maxSagPct = +pct.toFixed(1);
          _sagState.sagPeakA = +iAbs.toFixed(1);
          _sagState.sagMinV = +v.toFixed(2);
        }
        if(iAbs >= 12){
          const mohm = (drop / iAbs) * 1000;
          if(mohm >= 8 && mohm <= 450){
            _sagState.mohmSamples.push(+mohm.toFixed(1));
            if(_sagState.mohmSamples.length > 40) _sagState.mohmSamples.shift();
          }
        }
        _saveSagState(false);
      }
    }
  }

  function _median(arr){
    if(!arr || !arr.length) return null;
    const s = arr.slice().sort((a,b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function getCurrentTripSagSummary(){
    const estMohm = _median(_sagState.mohmSamples);
    return {
      sagMaxV: _sagState.maxSagV > 0 ? +_sagState.maxSagV.toFixed(2) : null,
      sagPct: _sagState.maxSagPct > 0 ? +_sagState.maxSagPct.toFixed(1) : null,
      sagPeakA: _sagState.sagPeakA > 0 ? +_sagState.sagPeakA.toFixed(1) : null,
      estMohm: estMohm != null ? Math.round(estMohm) : null,
      maxCellDeltaMv: _sagState.maxCellDeltaMv != null ? Math.round(_sagState.maxCellDeltaMv) : null
    };
  }

  function computeTripSagFromTelem(t){
    if(!t) return { sagMaxV: null, sagPct: null, estMohm: null, sagPeakA: null, maxCellDeltaMv: null };
    if(t.sagMaxV != null && Number(t.sagMaxV) > 0){
      return {
        sagMaxV: Number(t.sagMaxV),
        sagPct: t.sagPct != null ? Number(t.sagPct) : null,
        estMohm: t.estMohm != null ? Number(t.estMohm) : null,
        sagPeakA: t.sagPeakA != null ? Number(t.sagPeakA) : null,
        maxCellDeltaMv: t.maxCellDeltaMv != null ? Number(t.maxCellDeltaMv) : null
      };
    }
    const rows = Array.isArray(t.telem) ? t.telem : [];
    if(rows.length < 3){
      return { sagMaxV: null, sagPct: null, estMohm: null, sagPeakA: null, maxCellDeltaMv: t.maxCellDeltaMv || null };
    }
    let restV = null, restTs = 0, maxDrop = 0, maxPct = 0, peakA = 0;
    const mohmArr = [];
    for(const r of rows){
      const ts = Number(r[0] || 0);
      const spd = Number(r[1] || 0);
      const v = Number(r[8]);
      const ia = Math.abs(Number(r[9]));
      if(!Number.isFinite(v) || v < 20 || v > 150) continue;
      if((Number.isFinite(ia) && ia <= 3.5) || spd < 1.5){
        restV = restV == null ? v : (restV * 0.6 + v * 0.4);
        restTs = ts;
      } else if(restV != null && Number.isFinite(ia) && ia >= 10 && Math.abs(ts - restTs) <= 60){
        const drop = restV - v;
        if(drop > 0.25 && drop < 25){
          if(drop > maxDrop){
            maxDrop = drop;
            maxPct = (drop / restV) * 100;
            peakA = ia;
          }
          if(ia >= 12){
            const m = (drop / ia) * 1000;
            if(m >= 8 && m <= 450) mohmArr.push(m);
          }
        }
      }
    }
    const estMohm = _median(mohmArr);
    return {
      sagMaxV: maxDrop > 0 ? +maxDrop.toFixed(2) : null,
      sagPct: maxPct > 0 ? +maxPct.toFixed(1) : null,
      estMohm: estMohm != null ? Math.round(estMohm) : null,
      sagPeakA: peakA > 0 ? +peakA.toFixed(1) : null,
      maxCellDeltaMv: t.maxCellDeltaMv || null
    };
  }

  function renderBattHealthBenchmark(){
    const card = document.getElementById('battSagBenchmarkCard');
    if(!card) return;

    const cur = getCurrentTripSagSummary();
    const hist = (typeof getTripHistory === 'function') ? getTripHistory() : [];
    const points = [];
    for(let i = hist.length - 1; i >= 0; i--){
      const tr = hist[i];
      if(!tr) continue;
      const sg = computeTripSagFromTelem(tr);
      const eff = Number(tr.efficiency);
      if(sg.sagMaxV != null || (Number.isFinite(eff) && eff > 5 && eff < 150)){
        points.push({
          label: tr.date ? new Date(tr.date).toLocaleDateString('id-ID', { day:'numeric', month:'short' }) : ('#'+(hist.length-i)),
          sagV: sg.sagMaxV,
          sagPct: sg.sagPct,
          mohm: sg.estMohm,
          eff: (Number.isFinite(eff) && eff > 5 && eff < 150) ? eff : null,
          dist: Number(tr.distance || 0),
          deltaMv: sg.maxCellDeltaMv
        });
      }
    }
    if(cur.sagMaxV != null){
      points.push({ label:'Live', sagV: cur.sagMaxV, sagPct: cur.sagPct, mohm: cur.estMohm, eff: null, dist: 0, deltaMv: cur.maxCellDeltaMv });
    }

    const recentSags = points.map(p => p.sagV).filter(v => v != null);
    const recentMohms = points.map(p => p.mohm).filter(v => v != null);
    const effs = points.map(p => p.eff).filter(v => v != null);

    const latestSag = cur.sagMaxV != null ? cur.sagMaxV : (recentSags.length ? recentSags[recentSags.length - 1] : null);
    const latestPct = cur.sagPct != null ? cur.sagPct : (points.length ? points[points.length - 1].sagPct : null);
    const latestMohm = cur.estMohm != null ? cur.estMohm : (recentMohms.length ? recentMohms[recentMohms.length - 1] : null);
    const liveDeltaMv = (typeof bmsData !== 'undefined' && bmsData && bmsData.connected && bmsData.deltaCellV != null)
      ? Math.round(Number(bmsData.deltaCellV) * 1000)
      : cur.maxCellDeltaMv;

    // Benchmark 5 trip terakhir vs rata-rata historis
    const recent5Eff = effs.slice(-5);
    const avg5Eff = recent5Eff.length ? recent5Eff.reduce((a,b) => a + b, 0) / recent5Eff.length : null;
    const baseEff = effs.length >= 6 ? effs.slice(0, -5).reduce((a,b) => a + b, 0) / (effs.length - 5)
      : (effs.length ? effs.reduce((a,b) => a + b, 0) / effs.length : null);
    const effDiffPct = (avg5Eff != null && baseEff != null && baseEff > 0) ? ((avg5Eff - baseEff) / baseEff) * 100 : null;

    // Rating Kesehatan Pack
    let statusLbl = 'Menunggu Beban', statusCls = 'ok', advice = 'Jalankan motor untuk mengukur drop voltase (sag) & impedansi pack otomatis.';
    if(liveDeltaMv != null && liveDeltaMv >= 80){
      statusLbl = 'Cek Balancing Sel'; statusCls = 'danger';
      advice = `Delta sel mencapai ${liveDeltaMv} mV. Lakukan pengisian penuh & balancing BMS agar sel merata.`;
    } else if((latestPct != null && latestPct >= 11) || (latestMohm != null && latestMohm >= 150)){
      statusLbl = 'Sag Tinggi'; statusCls = 'warn';
      advice = `Drop beban ${latestSag ? latestSag.toFixed(1)+'V' : ''} (${latestPct ? latestPct.toFixed(1)+'%' : ''}). Cek kekencangan skun/konektor baterai atau kondisi sel.`;
    } else if(latestSag != null || liveDeltaMv != null){
      statusLbl = 'Pack Prima'; statusCls = 'ok';
      advice = latestMohm != null
        ? `Impedansi pack ~${latestMohm} mΩ tergolong sehat dengan drop tegangan terkendali.`
        : 'Tegangan pack stabil saat akselerasi.';
    }

    const badgeEl = document.getElementById('battSagStatusPill');
    if(badgeEl){
      badgeEl.textContent = statusLbl;
      badgeEl.className = 'batt-status-pill ' + statusCls;
    }
    const set = (id, v) => { const e = document.getElementById(id); if(e) e.textContent = v; };
    set('battSagPeakVal', latestSag != null ? `${latestSag.toFixed(2)} V` : '— V');
    set('battSagPeakSub', latestPct != null ? `Drop ${latestPct.toFixed(1)}%${cur.sagPeakA ? ' @ ' + cur.sagPeakA + 'A' : ''}` : 'Saat akselerasi ≥10A');
    set('battSagMohmVal', latestMohm != null ? `${latestMohm} mΩ` : '— mΩ');
    set('battSagDeltaVal', liveDeltaMv != null ? `${liveDeltaMv} mV` : '— mV');
    if(avg5Eff != null){
      const dTxt = (effDiffPct != null && Math.abs(effDiffPct) >= 1)
        ? ` (${effDiffPct > 0 ? '+' : ''}${effDiffPct.toFixed(0)}% vs awal)`
        : '';
      set('battEffBenchVal', `${avg5Eff.toFixed(1)} Wh/km`);
      set('battEffBenchSub', `${recent5Eff.length} trip terakhir${dTxt}`);
    } else {
      set('battEffBenchVal', '— Wh/km');
      set('battEffBenchSub', 'Belum cukup riwayat trip');
    }
    set('battSagAdviceTxt', advice);

    // Draw trend canvas
    const cv = document.getElementById('battSagTrendCanvas');
    if(!cv) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(260, cv.clientWidth || 300), h = 112;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const chartPts = points.slice(-10);
    if(chartPts.length < 2){
      ctx.fillStyle = '#94a3b8';
      ctx.font = '600 11px Inter,sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Butuh minimal 2 trip untuk grafik tren Voltage Sag & Efisiensi', w / 2, h / 2);
      return;
    }

    const padL = 12, padR = 12, padT = 18, padB = 22;
    const pw = w - padL - padR, ph = h - padT - padB;
    const xAt = i => padL + (i / (chartPts.length - 1)) * pw;

    // Grid
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    [0, 0.5, 1].forEach(f => {
      const y = padT + ph * f;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    });

    // Plot Sag (amber/red) & Eff (cyan/green)
    const drawSeries = (vals, col, minFloor, maxFloor) => {
      const valid = vals.filter(v => v != null && Number.isFinite(v));
      if(valid.length < 2) return;
      const mn = Math.min(minFloor, ...valid);
      const mx = Math.max(maxFloor, ...valid, mn + 1);
      ctx.beginPath();
      let started = false;
      vals.forEach((v, idx) => {
        if(v == null || !Number.isFinite(v)) return;
        const x = xAt(idx);
        const y = padT + ph - ((v - mn) / (mx - mn)) * ph;
        if(!started){ ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = col; ctx.lineWidth = 2.2; ctx.lineJoin = 'round'; ctx.stroke();
      vals.forEach((v, idx) => {
        if(v == null || !Number.isFinite(v)) return;
        const x = xAt(idx), y = padT + ph - ((v - mn) / (mx - mn)) * ph;
        ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
      });
    };

    drawSeries(chartPts.map(p => p.sagV), '#ffa726', 0, 5);
    drawSeries(chartPts.map(p => p.eff), '#00e676', 15, 45);

    ctx.font = '600 9.5px Inter,sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'left';
    ctx.fillText(chartPts[0].label, padL, h - 6);
    ctx.textAlign = 'right';
    ctx.fillText(chartPts[chartPts.length - 1].label, w - padR, h - 6);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffa726'; ctx.fillText('● Sag (V)', padL, 11);
    ctx.fillStyle = '#00e676'; ctx.fillText('● Wh/km', padL + 64, 11);
  }

  // ─────────────────────────────────────────────────────
  // 2. TOURING REPLAY PRO (MOMEN PUNCAK & KARTU OUTRO)
  // ─────────────────────────────────────────────────────
  function computeReplayVideoPeaks(rows){
    if(!Array.isArray(rows) || rows.length < 3) return [];
    let topSpd = { idx:-1, val:0 }, topPwr = { idx:-1, val:0 }, topRegen = { idx:-1, val:0 }, topAlt = { idx:-1, val:-1e9 };
    for(let i = 0; i < rows.length; i++){
      const r = rows[i];
      const spd = Number(r[1] || 0);
      const rg = Number(r[3] || 0);
      const pw = typeof _replayPowerW === 'function' ? Number(_replayPowerW(r) || 0) : Number(r[2] || 0);
      const alt = Number(r[10]);
      if(spd > topSpd.val) topSpd = { idx:i, val:spd };
      if(pw > topPwr.val && rg <= 0) topPwr = { idx:i, val:pw };
      if(rg > topRegen.val) topRegen = { idx:i, val:rg };
      if(Number.isFinite(alt) && alt > topAlt.val) topAlt = { idx:i, val:alt };
    }
    const peaks = [];
    if(topSpd.idx >= 0 && topSpd.val >= 20) peaks.push({ idx:topSpd.idx, label:`⚡ TOP SPEED ${Math.round(topSpd.val)} km/h`, col:'#38bdf8' });
    if(topPwr.idx >= 0 && topPwr.val >= 500) peaks.push({ idx:topPwr.idx, label:`🔥 DAYA PUNCAK ${Math.round(topPwr.val)} W`, col:'#ffca28' });
    if(topRegen.idx >= 0 && topRegen.val >= 120) peaks.push({ idx:topRegen.idx, label:`♻️ REGEN MAKS ${Math.round(topRegen.val)} W`, col:'#00e676' });
    if(topAlt.idx >= 0 && topAlt.val >= 100) peaks.push({ idx:topAlt.idx, label:`⛰️ PUNCAK ${Math.round(topAlt.val)} mdpl`, col:'#c084fc' });
    return peaks;
  }

  function drawReplayPeakCallout(ctx, W, mapH, rows, curIdx, peaks){
    if(!peaks || !peaks.length || !rows || !rows.length) return;
    const win = Math.max(3, Math.round(rows.length * 0.045));
    const hit = peaks.find(p => Math.abs(p.idx - curIdx) <= win);
    if(!hit) return;
    const pw = Math.min(W - 60, 260), ph = 34;
    const px = (W - pw) / 2, py = mapH - 52;
    ctx.save();
    if(typeof _roundRectPath === 'function') _roundRectPath(ctx, px, py, pw, ph, 17);
    else ctx.rect(px, py, pw, ph);
    ctx.fillStyle = 'rgba(7, 14, 24, 0.88)'; ctx.fill();
    ctx.strokeStyle = hit.col; ctx.lineWidth = 1.8; ctx.stroke();
    ctx.font = '800 13px Inter,Arial,sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(hit.label, W / 2, py + ph / 2);
    ctx.restore();
  }

  function drawReplayOutroRecap(ctx, W, H, meta, trip, alpha){
    if(alpha <= 0.02) return;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.fillStyle = 'rgba(5, 10, 18, 0.72)';
    ctx.fillRect(0, 0, W, H);

    const cardW = W - 64;
    const cardH = Math.min(H - 120, 420);
    const cx = (W - cardW) / 2;
    const cy = (H - cardH) / 2 - 12;

    if(typeof _roundRectPath === 'function') _roundRectPath(ctx, cx, cy, cardW, cardH, 24);
    else ctx.rect(cx, cy, cardW, cardH);
    const bgGrad = ctx.createLinearGradient(cx, cy, cx, cy + cardH);
    bgGrad.addColorStop(0, 'rgba(13, 25, 42, 0.96)');
    bgGrad.addColorStop(1, 'rgba(7, 14, 24, 0.98)');
    ctx.fillStyle = bgGrad; ctx.fill();
    ctx.strokeStyle = 'rgba(0, 230, 118, 0.55)'; ctx.lineWidth = 2; ctx.stroke();

    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.font = '800 14px Inter,Arial,sans-serif';
    ctx.fillStyle = '#00e676';
    ctx.fillText('RINGKASAN PERJALANAN', W / 2, cy + 24);

    ctx.font = '800 24px Inter,Arial,sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(String(meta.customTitle || 'GESITS TOURING').slice(0, 28), W / 2, cy + 48);

    ctx.font = '600 13px Inter,Arial,sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(meta.dateLabel || '', W / 2, cy + 82);

    const t = trip || {};
    const dist = Number(t.distance || 0);
    const durMin = (typeof getTripDurationMin === 'function') ? getTripDurationMin(t) : null;
    const durTxt = durMin != null ? `${Math.floor(durMin / 60) > 0 ? Math.floor(durMin / 60) + 'j ' : ''}${Math.round(durMin % 60)}m` : (meta.durLabel || '—');
    const items = [
      { lbl:'JARAK', val: dist > 0 ? dist.toFixed(1) + ' km' : '—', col:'#00e676' },
      { lbl:'DURASI', val: durTxt, col:'#38bdf8' },
      { lbl:'TOP SPEED', val: Number(t.maxSpeed) > 0 ? Math.round(t.maxSpeed) + ' km/h' : '—', col:'#ffca28' },
      { lbl:'EFISIENSI', val: Number(t.efficiency) > 0 ? Number(t.efficiency).toFixed(1) + ' Wh/km' : '—', col:'#a7f3d0' },
      { lbl:'DAYA MAKS', val: Number(t.maxPowerW) > 0 ? Math.round(t.maxPowerW) + ' W' : '—', col:'#fb923c' },
      { lbl:'RIDING SCORE', val: t.ridingScore != null ? `${t.ridingScore}/100` : '—', col:'#f472b6' }
    ];

    const colW = (cardW - 56) / 2;
    const cellH = 74;
    items.forEach((it, idx) => {
      const col = idx % 2, row = Math.floor(idx / 2);
      const bx = cx + 22 + col * (colW + 12);
      const by = cy + 120 + row * (cellH + 10);
      if(typeof _roundRectPath === 'function') _roundRectPath(ctx, bx, by, colW, cellH, 14);
      else ctx.rect(bx, by, colW, cellH);
      ctx.fillStyle = 'rgba(255,255,255,0.04)'; ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.08)'; ctx.lineWidth = 1; ctx.stroke();

      ctx.textAlign = 'left';
      ctx.font = '700 11px Inter,Arial,sans-serif'; ctx.fillStyle = '#94a3b8';
      ctx.fillText(it.lbl, bx + 14, by + 13);
      ctx.font = '800 22px Inter,Arial,sans-serif'; ctx.fillStyle = it.col;
      ctx.fillText(it.val, bx + 14, by + 35);
    });

    if(meta && meta.rainSummary && meta.rainSummary.hasRain){
      const rs = meta.rainSummary;
      const rIco = rs.hasThunder ? '⛈️' : '🌧️';
      const rTxt = `${rIco} Melewati ${rs.label || 'Hujan'} (~${Math.max(1, rs.rainPct || 1)}% rute)`;
      ctx.textAlign = 'center';
      ctx.font = '700 12px Inter,Arial,sans-serif';
      ctx.fillStyle = '#bae6fd';
      ctx.fillText(rTxt, W / 2, cy + cardH - 54);
    }

    ctx.textAlign = 'center';
    ctx.font = '700 12px Inter,Arial,sans-serif';
    ctx.fillStyle = '#7fd8ff';
    ctx.fillText('⚡ GESITS DASHBOARD', W / 2, cy + cardH - 30);
    ctx.restore();
  }

  // ─────────────────────────────────────────────────────
  // 3. TOURING PLANNER MULTI-STOP CHARGING COCKPIT
  // ─────────────────────────────────────────────────────
  function tpGetConfig(){
    try{
      const c = JSON.parse(localStorage.getItem(TP_CFG_KEY) || 'null');
      if(c && typeof c === 'object'){
        return {
          reserveSoc: Math.max(10, Math.min(40, Number(c.reserveSoc) || 20)),
          targetSoc: Math.max(70, Math.min(100, Number(c.targetSoc) || 85)),
          chargerKw: Math.max(0.3, Math.min(3.5, Number(c.chargerKw) || 0.85))
        };
      }
    }catch(e){}
    return { reserveSoc: 20, targetSoc: 85, chargerKw: 0.85 };
  }

  function tpSetConfig(patch){
    const cur = Object.assign(tpGetConfig(), patch || {});
    try{ localStorage.setItem(TP_CFG_KEY, JSON.stringify(cur)); }catch(e){}
    _syncTpConfigUi();
  }

  function _syncTpConfigUi(){
    const cfg = tpGetConfig();
    const r = document.getElementById('tpCfgReserve'); if(r) r.value = String(cfg.reserveSoc);
    const t = document.getElementById('tpCfgTarget'); if(t) t.value = String(cfg.targetSoc);
    const k = document.getElementById('tpCfgChargerKw'); if(k) k.value = String(cfg.chargerKw);
    const lbl = document.getElementById('tpAutoReserveLbl');
    if(lbl) lbl.textContent = `Otomatis sisipkan titik cas Molis di jalur (cadangan ≥ ${cfg.reserveSoc}% · cas ke ${cfg.targetSoc}%)`;
  }

  function tpDrawEnergyChart(legs, cfg){
    const cv = document.getElementById('tpEnergyChart');
    if(!cv || !Array.isArray(legs) || !legs.length) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(250, cv.clientWidth || 290), h = 114;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Bangun titik perjalanan kumulatif: { km, soc, isStop, label }
    const nodes = [];
    let cumKm = 0;
    nodes.push({ km: 0, soc: legs[0].socBefore != null ? legs[0].socBefore : 100, isStop: false, label: 'Start' });
    legs.forEach((l, idx) => {
      cumKm += Number(l.distKm || 0);
      nodes.push({ km: cumKm, soc: Math.max(0, Number(l.socAfter || 0)), isStop: !!l.autoChargeStop, label: l.autoChargeStop ? '⚡' : '' });
      if(l.autoChargeStop){
        nodes.push({ km: cumKm, soc: Number(l.chargeToSoc || cfg.targetSoc || 85), isStop: true, charged: true, label: l.to });
      } else if(idx === legs.length - 1){
        nodes[nodes.length - 1].label = 'Finish';
      }
    });

    const totalKm = Math.max(1, cumKm);
    const padL = 28, padR = 12, padT = 16, padB = 22;
    const pw = w - padL - padR, ph = h - padT - padB;
    const xAt = km => padL + (km / totalKm) * pw;
    const yAt = soc => padT + ph - (Math.max(0, Math.min(100, soc)) / 100) * ph;

    // Reserve dashed line
    const resY = yAt(cfg.reserveSoc || 20);
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = 'rgba(255, 167, 38, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padL, resY); ctx.lineTo(w - padR, resY); ctx.stroke();
    ctx.restore();

    ctx.font = '600 9px Inter,sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    ctx.fillText('100%', padL - 4, padT + 4);
    ctx.fillStyle = '#ffa726';
    ctx.fillText((cfg.reserveSoc || 20) + '%', padL - 4, resY + 3);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('0%', padL - 4, padT + ph + 2);

    // Area + line
    ctx.beginPath();
    ctx.moveTo(xAt(nodes[0].km), padT + ph);
    nodes.forEach(n => ctx.lineTo(xAt(n.km), yAt(n.soc)));
    ctx.lineTo(xAt(nodes[nodes.length - 1].km), padT + ph);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, padT, 0, padT + ph);
    grad.addColorStop(0, 'rgba(0, 230, 118, 0.28)');
    grad.addColorStop(1, 'rgba(0, 230, 118, 0.02)');
    ctx.fillStyle = grad; ctx.fill();

    ctx.beginPath();
    nodes.forEach((n, i) => {
      const x = xAt(n.km), y = yAt(n.soc);
      if(i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#00e676'; ctx.lineWidth = 2.4; ctx.lineJoin = 'round'; ctx.stroke();

    nodes.forEach(n => {
      const x = xAt(n.km), y = yAt(n.soc);
      ctx.beginPath(); ctx.arc(x, y, n.charged ? 4.2 : 3.2, 0, Math.PI * 2);
      ctx.fillStyle = n.charged ? '#38bdf8' : (n.soc < (cfg.reserveSoc || 20) ? '#ff5252' : '#00e676');
      ctx.fill();
      ctx.strokeStyle = '#07121e'; ctx.lineWidth = 1.2; ctx.stroke();
    });

    ctx.fillStyle = '#cbd5e1';
    ctx.textAlign = 'left'; ctx.fillText('0 km', padL, h - 6);
    ctx.textAlign = 'right'; ctx.fillText(`${totalKm.toFixed(0)} km (${nodes[nodes.length-1].soc}%)`, w - padR, h - 6);
  }

  function tpLoadSavedPlans(){
    try{ return JSON.parse(localStorage.getItem(TP_PLANS_KEY) || '[]'); }catch(e){ return []; }
  }

  function tpSaveCurrentPlan(){
    const pts = (typeof tpWaypoints !== 'undefined' && Array.isArray(tpWaypoints))
      ? tpWaypoints.filter(w => w && w.lng != null && w.lat != null && !w.autoInserted)
      : [];
    if(pts.length < 2){
      if(typeof showToast === 'function') showToast('Pilih minimal 2 titik untuk disimpan');
      return;
    }
    const startLbl = pts[0].label || 'Start';
    const endLbl = pts[pts.length - 1].label || 'Tujuan';
    const title = `${startLbl.split(',')[0].slice(0,16)} → ${endLbl.split(',')[0].slice(0,18)}`;
    const list = tpLoadSavedPlans();
    list.unshift({
      id: 'tp_' + Date.now(),
      title,
      savedAt: Date.now(),
      cfg: tpGetConfig(),
      points: pts.map(w => ({ label: w.label, lng: w.lng, lat: w.lat, isSpklu: !!w.isSpklu, isStart: !!w.isStart }))
    });
    while(list.length > 8) list.pop();
    try{ localStorage.setItem(TP_PLANS_KEY, JSON.stringify(list)); }catch(e){}
    tpRenderSavedPlans();
    if(typeof showToast === 'function') showToast('💾 Rencana touring tersimpan');
  }

  function tpUseSavedPlan(id){
    const plan = tpLoadSavedPlans().find(p => p.id === id);
    if(!plan || !Array.isArray(plan.points)) return;
    if(plan.cfg) tpSetConfig(plan.cfg);
    if(typeof tpWaypoints !== 'undefined'){
      tpWaypoints.length = 0;
      plan.points.forEach((p, idx) => tpWaypoints.push(Object.assign({}, p, { isStart: idx === 0 })));
      if(typeof renderTripPlanner === 'function') renderTripPlanner();
      if(typeof calculateTripPlan === 'function') calculateTripPlan();
    }
  }

  function tpDeleteSavedPlan(id){
    const next = tpLoadSavedPlans().filter(p => p.id !== id);
    try{ localStorage.setItem(TP_PLANS_KEY, JSON.stringify(next)); }catch(e){}
    tpRenderSavedPlans();
  }

  function tpRenderSavedPlans(){
    const el = document.getElementById('tpSavedPlansRow');
    if(!el) return;
    const list = tpLoadSavedPlans();
    if(!list.length){
      el.innerHTML = '';
      el.style.display = 'none';
      return;
    }
    el.style.display = 'flex';
    const _icoMap = '<span class="ui-ico-inline" style="color:var(--green)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"/><line x1="8" y1="2" x2="8" y2="18"/><line x1="16" y1="6" x2="16" y2="22"/></svg></span>';
    el.innerHTML = list.map(p => `
      <div class="tp-saved-chip">
        <button type="button" class="tp-saved-open" onclick="tpUseSavedPlan('${escHtml(p.id)}')">${_icoMap}${escHtml(p.title)}</button>
        <button type="button" class="tp-saved-del" onclick="tpDeleteSavedPlan('${escHtml(p.id)}')" aria-label="Hapus rencana">✕</button>
      </div>
    `).join('');
  }

  // ─────────────────────────────────────────────────────
  // 4. KONVOI INTERAKTIF PRO (FLEET BATTERY + QUICK BAR)
  // ─────────────────────────────────────────────────────
  const KONVOI_STATUS_BADGES = {
    cas: '🔌 Mau ngecas',
    stop: '✋ Berhenti',
    ban: '🛞 Darurat/Ban',
    aman: '✅ Aman',
    lewat: '🏁 Sweeper OK'
  };

  function konvoiRenderFleetSummary(me, freshMembers){
    const box = document.getElementById('konvoiFleetSummary');
    if(!box) return;
    const all = [me, ...freshMembers].filter(Boolean);
    const withSoc = all.filter(m => m.soc != null && Number.isFinite(Number(m.soc)));
    if(!withSoc.length || !freshMembers.length){
      box.style.display = 'none';
      box.innerHTML = '';
      return;
    }
    const low = withSoc.slice().sort((a,b) => Number(a.soc) - Number(b.soc))[0];
    const avgSoc = Math.round(withSoc.reduce((s,m) => s + Number(m.soc), 0) / withSoc.length);
    const maxDist = freshMembers.reduce((mx, m) => {
      if(me && me.lat != null && m.lat != null && typeof haversine === 'function'){
        return Math.max(mx, haversine(me.lat, me.lng, m.lat, m.lng));
      }
      return mx;
    }, 0);
    const lowSoc = Math.round(Number(low.soc));
    const isCrit = lowSoc <= 20;
    box.style.display = 'block';
    box.className = 'konvoi-fleet-card' + (isCrit ? ' crit' : '');
    const _icoBatt = '<span class="ui-ico-inline" style="color:var(--green)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="1" y="6" width="18" height="12" rx="2"/><line x1="23" y1="13" x2="23" y2="11"/></svg></span>';
    const _icoBolt = '<span class="ui-ico-inline"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg></span>';
    box.innerHTML = `
      <div class="konvoi-fleet-top">
        <span>${_icoBatt}Baterai Rombongan · Rata² <b>${avgSoc}%</b></span>
        <span>${maxDist > 0 ? 'Rentang ' + (maxDist >= 1000 ? (maxDist/1000).toFixed(1)+' km' : Math.round(maxDist)+' m') : (all.length + ' rider')}</span>
      </div>
      <div class="konvoi-fleet-bar"><div style="width:${Math.max(4, Math.min(100, lowSoc))}%;background:${lowSoc <= 20 ? '#ff5252' : (lowSoc <= 40 ? '#ffa726' : '#00e676')}"></div></div>
      <div class="konvoi-fleet-bot">
        <span>Terendah: <b>${escHtml(low.name || 'Rider')} (${lowSoc}%)</b></span>
        ${lowSoc <= 40 ? `<button type="button" class="konvoi-spklu-quick" onclick="konvoiFindSpkluDirect()">${_icoBolt}SPKLU Terdekat</button>` : ''}
      </div>`;
  }

  let _quickBarOpen = false;
  function toggleKonvoiQuickBar(){
    _quickBarOpen = !_quickBarOpen;
    syncKonvoiQuickBar();
  }

  function syncKonvoiQuickBar(){
    const bar = document.getElementById('konvoiQuickBar');
    if(!bar) return;
    const active = typeof _konvoiCfg !== 'undefined' && _konvoiCfg && _konvoiCfg.active;
    if(!active){
      _quickBarOpen = false;
      bar.style.display = 'none';
      return;
    }
    bar.style.display = _quickBarOpen ? 'flex' : 'none';
  }

  // ─────────────────────────────────────────────────────
  // 5. MODE ADAPTIF OTOMATIS MID
  // ─────────────────────────────────────────────────────
  function isMidAdaptiveEnabled(){
    try{ return localStorage.getItem(MID_ADAPT_KEY) !== '0'; }catch(e){ return true; }
  }

  function setMidAdaptiveEnabled(on){
    try{ localStorage.setItem(MID_ADAPT_KEY, on ? '1' : '0'); }catch(e){}
    if(typeof nativeMapPush === 'function') nativeMapPush();
    if(typeof showToast === 'function'){
      showToast(on ? '✨ Mode Adaptif MID aktif' : 'Mode Adaptif MID dimatikan');
    }
  }

  function _initTouringSuiteUi(){
    const chk = document.getElementById('dashTogMidAdaptive');
    if(chk) chk.checked = isMidAdaptiveEnabled();
    _syncTpConfigUi();
    tpRenderSavedPlans();
    renderBattHealthBenchmark();
  }

  if(document.readyState === 'loading'){
    document.addEventListener('DOMContentLoaded', () => setTimeout(_initTouringSuiteUi, 350));
  } else {
    setTimeout(_initTouringSuiteUi, 350);
  }

  // Exports
  window.TouringSuite = {
    recordBatteryHealthSample,
    resetCurrentTripSag,
    getCurrentTripSagSummary,
    computeTripSagFromTelem,
    renderBattHealthBenchmark,
    computeReplayVideoPeaks,
    drawReplayPeakCallout,
    drawReplayOutroRecap,
    tpGetConfig,
    tpSetConfig,
    tpDrawEnergyChart,
    tpSaveCurrentPlan,
    tpUseSavedPlan,
    tpDeleteSavedPlan,
    tpRenderSavedPlans,
    KONVOI_STATUS_BADGES,
    konvoiRenderFleetSummary,
    toggleKonvoiQuickBar,
    syncKonvoiQuickBar,
    isMidAdaptiveEnabled,
    setMidAdaptiveEnabled
  };
  window.renderBattHealthBenchmark = renderBattHealthBenchmark;
  window.tpSetConfig = tpSetConfig;
  window.tpSaveCurrentPlan = tpSaveCurrentPlan;
  window.tpUseSavedPlan = tpUseSavedPlan;
  window.tpDeleteSavedPlan = tpDeleteSavedPlan;
  window.toggleKonvoiQuickBar = toggleKonvoiQuickBar;
  window.setMidAdaptiveEnabled = setMidAdaptiveEnabled;
})();
