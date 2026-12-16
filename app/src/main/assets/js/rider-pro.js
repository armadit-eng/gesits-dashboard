// ═════════════════════════════════════════════════════════════════════════════
// GESITS RIDER PRO MODULE
// #2 Smart Pacing Coach (AR + Home)
// #4 Profil Riding Instan & Simulator Tuning (Fardriver / BMS / Drivetrain)
// #5 Tantangan & Badge Jalur (Gamifikasi berbasis riwayat trip, tanjakan, AR, Konvoi)
// ═════════════════════════════════════════════════════════════════════════════
(function(){
  const PROFILE_KEY = 'gesits_riding_profile_v1';
  const SIM_CFG_KEY = 'gesits_tuning_sim_v1';
  const BADGE_STATE_KEY = 'gesits_path_badges_v1';
  const AR_SESS_KEY = 'gesits_ar_sessions_cnt';
  const KONVOI_SESS_KEY = 'gesits_konvoi_sessions_cnt';
  const COACH_VOICE_KEY = 'gesits_coach_voice_on';

  // ── 1. PROFIL RIDING INSTAN & PRESET TARGET ───────────────────────────────
  const RIDING_PROFILES = {
    eco: {
      id: 'eco',
      name: 'Irit Kota',
      short: 'Irit',
      color: '#00e676',
      maxPowerW: 1500,
      targetWhKm: 26,
      cruiseKmh: 38,
      desc: 'Tahan hentakan gas, fokus regen & efisiensi baterai maksimal.',
      sim: { volts: 72, battA: 42, phaseA: 140, gearRatio: 1.00, wheelMm: 1450, massKg: 155, kwh: 2.16 }
    },
    touring: {
      id: 'touring',
      name: 'Touring Nanjak',
      short: 'Touring',
      color: '#38bdf8',
      maxPowerW: 2350,
      targetWhKm: 34,
      cruiseKmh: 50,
      desc: 'Seimbang antara jarak tempuh jauh dan cadangan torsi tanjakan.',
      sim: { volts: 72, battA: 65, phaseA: 210, gearRatio: 1.05, wheelMm: 1450, massKg: 165, kwh: 2.52 }
    },
    sport: {
      id: 'sport',
      name: 'Sport Responsif',
      short: 'Sport',
      color: '#f59e0b',
      maxPowerW: 3600,
      targetWhKm: 46,
      cruiseKmh: 65,
      desc: 'Tarikan agresif & respon cepat, pantau suhu inverter dan motor.',
      sim: { volts: 72, battA: 95, phaseA: 300, gearRatio: 0.95, wheelMm: 1450, massKg: 155, kwh: 2.52 }
    },
    custom: {
      id: 'custom',
      name: 'Custom Tuning',
      short: 'Custom',
      color: '#c084fc',
      maxPowerW: 2800,
      targetWhKm: 38,
      cruiseKmh: 55,
      desc: 'Mengikuti parameter simulator Fardriver & rasio pilihan Anda.',
      sim: null
    }
  };

  const DEFAULT_SIM = {
    volts: 72,
    battA: 65,
    phaseA: 210,
    gearRatio: 1.00,
    wheelMm: 1450,
    massKg: 155,
    kwh: 2.16
  };

  const STOCK_BASELINE = {
    volts: 72,
    battA: 45,
    phaseA: 160,
    gearRatio: 1.00,
    wheelMm: 1450,
    massKg: 155,
    kwh: 1.44
  };

  let _activeProfileId = localStorage.getItem(PROFILE_KEY) || 'touring';
  if(!RIDING_PROFILES[_activeProfileId]) _activeProfileId = 'touring';

  let _simCfg = (() => {
    try{
      const saved = JSON.parse(localStorage.getItem(SIM_CFG_KEY) || 'null');
      return saved ? { ...DEFAULT_SIM, ...saved } : { ...DEFAULT_SIM };
    }catch(_){
      return { ...DEFAULT_SIM };
    }
  })();

  let _coachVoiceOn = localStorage.getItem(COACH_VOICE_KEY) === '1';
  let _coachEmaWhKm = null;
  let _coachSamples = 0;
  let _coachGoodSamples = 0;
  let _coachLastVoiceMs = 0;
  let _coachLastKey = '';

  function _saveSimCfg(){
    try{ localStorage.setItem(SIM_CFG_KEY, JSON.stringify(_simCfg)); }catch(_){}
  }

  function _getActiveProfile(){
    const base = RIDING_PROFILES[_activeProfileId] || RIDING_PROFILES.touring;
    if(_activeProfileId === 'custom'){
      const pMax = Math.round(Math.min(5500, Math.max(1200, _simCfg.volts * _simCfg.battA * 0.72)));
      const estRes = _calcDrivetrainPerf(_simCfg);
      return {
        ...base,
        maxPowerW: pMax,
        targetWhKm: Math.round(estRes.whPerKm),
        cruiseKmh: Math.min(70, Math.max(35, Math.round(estRes.topSpeedKmh * 0.65)))
      };
    }
    return base;
  }

  // ── 2. SMART PACING COACH ENGINE ──────────────────────────────────────────
  function _readLiveMotion(){
    const connMotor = (typeof isConnected !== 'undefined' && !!isConnected);
    const connFd = (typeof fardriverData !== 'undefined' && !!fardriverData.connected);
    const spdMotor = (connMotor || connFd) && typeof motoData !== 'undefined' && Number.isFinite(Number(motoData.spd))
      ? Number(motoData.spd) : null;
    const spdGps = (typeof userSpeedKmh !== 'undefined' && Number.isFinite(Number(userSpeedKmh)))
      ? Number(userSpeedKmh) : null;
    const spd = Math.max(0, spdMotor != null ? spdMotor : (spdGps != null ? spdGps : 0));

    let pwrSignedW = null;
    try{
      const vb = (typeof getEffVbat === 'function') ? Number(getEffVbat()) : NaN;
      const ib = (typeof getEffIbat === 'function') ? Number(getEffIbat()) : NaN;
      if(Number.isFinite(vb) && vb > 12 && Number.isFinite(ib)){
        // Konvensi app: arus charge/regen positif atau negatif tergantung sensor; cek getEffPowerW bila tersedia
        pwrSignedW = vb * ib;
      }
    }catch(_){}

    // Jika motoData.pbat tersedia langsung, pakai itu untuk arah regen/beban
    let pwrAbs = 0;
    let isRegen = false;
    if(pwrSignedW != null && Number.isFinite(pwrSignedW)){
      // Di BMS/MID Gesits saat berkendara, ibat negatif = discharge, positif = regen/charge
      isRegen = (spd >= 8 && pwrSignedW > 60);
      pwrAbs = Math.abs(pwrSignedW);
    }
    const tinv = (typeof motoData !== 'undefined' && Number.isFinite(Number(motoData.tinv))) ? Number(motoData.tinv) : null;
    const tmot = (typeof motoData !== 'undefined' && Number.isFinite(Number(motoData.tmot))) ? Number(motoData.tmot) : null;
    return { spd, pwrAbs, isRegen, tinv, tmot, hasTele: pwrSignedW != null };
  }

  window._evalSmartPacingCoach = function(){
    const prof = _getActiveProfile();
    const m = _readLiveMotion();

    let ha = null;
    try{ if(typeof hillAheadInfo === 'function') ha = hillAheadInfo(); }catch(_){}

    let nextTurnDist = null;
    try{
      if(typeof navActive !== 'undefined' && navActive && typeof navStepDist === 'function' && typeof currentStepIdx !== 'undefined'){
        const d = navStepDist(currentStepIdx);
        if(Number.isFinite(d)) nextTurnDist = d;
      }
    }catch(_){}

    if(m.hasTele && m.spd >= 6 && !m.isRegen){
      const instWhKm = Math.min(140, Math.max(4, m.pwrAbs / Math.max(6, m.spd)));
      _coachEmaWhKm = (_coachEmaWhKm == null) ? instWhKm : (_coachEmaWhKm * 0.85 + instWhKm * 0.15);
      _coachSamples++;
      if(m.pwrAbs <= prof.maxPowerW * 1.08 && instWhKm <= prof.targetWhKm * 1.15){
        _coachGoodSamples++;
      }
    } else if(m.isRegen && m.spd >= 8){
      _coachSamples++;
      _coachGoodSamples++;
    }

    const score = _coachSamples >= 4
      ? Math.max(45, Math.min(100, Math.round((_coachGoodSamples / _coachSamples) * 100)))
      : 100;
    const whKmTxt = (_coachEmaWhKm != null) ? `${Math.round(_coachEmaWhKm)} Wh/km` : `Target ≤${prof.targetWhKm} Wh/km`;

    let state = 'idle';
    let icon = '🎯';
    let text = `Mode ${prof.name} aktif · target ≤${(prof.maxPowerW / 1000).toFixed(1)} kW`;
    let voiceCue = '';
    let key = 'idle';

    if((m.tinv != null && m.tinv >= 72) || (m.tmot != null && m.tmot >= 88)){
      state = 'warn';
      icon = '🌡️';
      const hotLabel = (m.tmot != null && m.tmot >= 88) ? `Motor ${Math.round(m.tmot)}°C` : `Inverter ${Math.round(m.tinv)}°C`;
      text = `Suhu tinggi (${hotLabel}) · kurangi bukaan gas`;
      voiceCue = 'Perhatian suhu drivetrain tinggi, kurangi bukaan gas.';
      key = 'hot';
    } else if(m.isRegen){
      state = 'regen';
      icon = '♻️';
      text = `Regen aktif +${Math.round(m.pwrAbs)}W · energi kembali ke baterai`;
      key = 'regen';
    } else if(nextTurnDist != null && nextTurnDist <= 110 && m.spd >= 24){
      state = 'regen';
      icon = '✋';
      text = `Belok ${Math.round(nextTurnDist)}m lagi · tutup gas agar regen masuk`;
      voiceCue = 'Belok di depan, lepas gas untuk pengereman regeneratif.';
      key = 'turn_coast';
    } else if(ha && ha.h && ha.h.type === 'UP'){
      const pct = Math.round(Math.abs(ha.h.avg));
      const dStr = ha.inside ? `sisa ${Math.round(ha.remM)}m` : `${Math.round(ha.distM)}m lagi`;
      const climbCap = Math.min(3400, Math.round(prof.maxPowerW * 1.15));
      state = 'climb';
      icon = '⛰️';
      if(!ha.inside && ha.distM <= 260){
        text = `Tanjakan ${pct}% (${dStr}) · jaga momentum & tahan ≤${(climbCap / 1000).toFixed(1)} kW`;
        voiceCue = `Siap tanjakan ${pct} persen di depan, jaga momentum.`;
        key = 'climb_prep';
      } else {
        text = `Nanjak ${pct}% (${dStr}) · putar gas stabil ≤${(climbCap / 1000).toFixed(1)} kW`;
        key = 'climb_in';
      }
    } else if(ha && ha.h && ha.h.type === 'DOWN' && (ha.inside || ha.distM <= 200)){
      state = 'regen';
      icon = '🔋';
      text = `Turunan ${Math.round(Math.abs(ha.h.avg))}% · lepas gas penuh untuk panen regen`;
      key = 'down_regen';
    } else if(m.hasTele && m.spd >= 10 && m.pwrAbs > prof.maxPowerW){
      state = 'warn';
      icon = '⚡';
      text = `Gas agresif (${Math.round(m.pwrAbs)}W) · tahan halus di ${prof.cruiseKmh}–${prof.cruiseKmh + 8} km/j`;
      voiceCue = 'Tarik gas terlalu tinggi, tahan lebih halus agar hemat baterai.';
      key = 'over_watt';
    } else if(m.spd >= 12){
      state = 'opt';
      icon = '🌿';
      text = `Pacing optimal ${Math.round(m.spd)} km/j · ${prof.name}`;
      key = 'opt';
    }

    if(_coachVoiceOn && voiceCue && m.spd >= 12 && typeof speakText === 'function'){
      const tNow = Date.now();
      if((key !== _coachLastKey && tNow - _coachLastVoiceMs > 18000) || (tNow - _coachLastVoiceMs > 38000)){
        _coachLastVoiceMs = tNow;
        _coachLastKey = key;
        try{ speakText(voiceCue); }catch(_){}
      }
    }

    return {
      profileId: prof.id,
      profileName: prof.name,
      profileShort: prof.short,
      profileColor: prof.color,
      state,
      icon,
      text,
      whKmTxt,
      score,
      badge: `${whKmTxt} · ${score}`
    };
  };

  function _syncHomeCoachUi(){
    const evalRes = window._evalSmartPacingCoach();
    const card = document.getElementById('homeCoachCard');
    if(card){
      const profTxt = document.getElementById('homeCoachProfName');
      const tipEl = document.getElementById('homeCoachTip');
      const whEl = document.getElementById('homeCoachWh');
      const scEl = document.getElementById('homeCoachScore');
      if(profTxt){
        profTxt.textContent = evalRes.profileName;
        profTxt.style.color = evalRes.profileColor;
      }
      if(tipEl) tipEl.textContent = `${evalRes.icon} ${evalRes.text}`;
      if(whEl) whEl.textContent = evalRes.whKmTxt;
      if(scEl) scEl.textContent = `Skor ${evalRes.score}`;

      document.querySelectorAll('.coach-prof-chip').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.prof === _activeProfileId);
      });
    }
    const vBtn = document.getElementById('coachVoiceToggleBtn');
    if(vBtn){
      vBtn.classList.toggle('active', _coachVoiceOn);
      vBtn.textContent = _coachVoiceOn ? '🔊 Suara On' : '🔇 Suara Off';
    }
    const diagSub = document.getElementById('diagTuningProfSub');
    if(diagSub) diagSub.textContent = `Profil: ${evalRes.profileName}`;
    const pintSub = document.getElementById('pintasanTuningSub');
    if(pintSub) pintSub.textContent = `Aktif: ${evalRes.profileName} · ${_simCfg.volts}V / ${_simCfg.battA}A`;
  }

  window.setRidingProfile = function(id, opts){
    if(!RIDING_PROFILES[id]) return;
    _activeProfileId = id;
    try{ localStorage.setItem(PROFILE_KEY, id); }catch(_){}
    if(RIDING_PROFILES[id].sim){
      _simCfg = { ..._simCfg, ...RIDING_PROFILES[id].sim };
      _saveSimCfg();
    }
    _syncHomeCoachUi();
    _syncTuningModalInputs();
    _renderTuningSimulation();
    if(!(opts && opts.silent) && typeof showToast === 'function'){
      const p = _getActiveProfile();
      showToast(`🎯 Profil Riding: ${p.name} (maks ${(p.maxPowerW / 1000).toFixed(1)} kW)`);
    }
  };

  window.cycleRidingProfile = function(){
    const order = ['eco', 'touring', 'sport'];
    const idx = order.indexOf(_activeProfileId);
    const next = order[(idx + 1) % order.length];
    window.setRidingProfile(next);
  };

  window.toggleCoachVoice = function(){
    _coachVoiceOn = !_coachVoiceOn;
    try{ localStorage.setItem(COACH_VOICE_KEY, _coachVoiceOn ? '1' : '0'); }catch(_){}
    _syncHomeCoachUi();
    if(typeof showToast === 'function'){
      showToast(_coachVoiceOn ? '🔊 Suara Smart Coach diaktifkan' : '🔇 Suara Smart Coach dimatikan');
    }
  };

  // ── 3. SIMULATOR TUNING FARDRIVER & DRIVETRAIN ────────────────────────────
  function _calcDrivetrainPerf(cfg){
    const volts = Math.max(48, Math.min(96, Number(cfg.volts) || 72));
    const battA = Math.max(25, Math.min(150, Number(cfg.battA) || 60));
    const phaseA = Math.max(80, Math.min(420, Number(cfg.phaseA) || 200));
    const gearRatio = Math.max(0.75, Math.min(1.50, Number(cfg.gearRatio) || 1.0));
    const wheelMm = Math.max(1250, Math.min(1700, Number(cfg.wheelMm) || 1450));
    const massKg = Math.max(60, Math.min(200, Number(cfg.massKg) || 155));
    const kwh = Math.max(1.0, Math.min(5.0, Number(cfg.kwh) || 2.16));

    // Wheel speed ceiling (motor KV + gear ratio + wheel circumference)
    // Basis Gesits standar: 72V, ratio 1.0, 1450mm -> ~72 km/h no-load, ~68 km/h drag-limited
    const wheelFactor = wheelMm / 1450;
    const baseNoLoadKmh = 74 * (volts / 72) * (1 / gearRatio) * wheelFactor;
    const elecPeakW = volts * battA * 0.90;
    // Aero + rolling resistance balance at Vmax (simplified quadratic drag)
    const dragLimitedKmh = Math.pow(elecPeakW / 0.0112, 1 / 2.75);
    const topSpeedKmh = Math.min(115, Math.max(42, Math.min(baseNoLoadKmh * 0.96, dragLimitedKmh)));

    // Wheel torque index (Nm) proportional to phaseA * gearRatio / wheelFactor
    const wheelTorqueNm = 42 * (phaseA / 160) * gearRatio * (1 / wheelFactor);
    // Effective thrust at tire (N)
    const wheelRadiusM = (wheelMm / 1000) / (2 * Math.PI);
    const forcePeakN = Math.min(1150, wheelTorqueNm / Math.max(0.18, wheelRadiusM));
    const accelMs2 = Math.max(1.1, (forcePeakN - massKg * 0.14) / massKg);

    // 0-50 km/h & 0-60 km/h (with power-taper above ~36 km/h)
    const v50 = 50 / 3.6;
    const v60 = 60 / 3.6;
    const t050 = Math.max(2.6, Math.min(16, (v50 / accelMs2) * 1.24 + (145 / Math.max(80, phaseA)) * 0.45));
    const t060 = topSpeedKmh >= 60
      ? Math.max(t050 + 0.9, Math.min(24, (v60 / accelMs2) * 1.48 + (3800 / Math.max(1500, elecPeakW)) * 0.65))
      : null;

    // Max continuous grade (%) at 20 km/h
    const gradeMaxPct = Math.max(8, Math.min(38, Math.round((forcePeakN / (massKg * 9.81)) * 100 * 0.62)));

    // Consumption Wh/km at 42 km/h urban-touring mix
    const whPerKm = Math.max(19, Math.min(68,
      21.5 * (massKg / 155) * 0.45 + 14.5 * Math.pow(phaseA / 160, 0.22) * Math.pow(battA / 45, 0.18)
    ));
    const rangeKm = Math.round((kwh * 1000 * 0.90) / whPerKm);

    // Thermal load index (0-100)
    const thermalPct = Math.max(18, Math.min(99, Math.round(
      24 + (phaseA - 120) * 0.16 + (battA - 35) * 0.34 + (gearRatio < 0.95 ? 8 : 0) + ((massKg - 155) * 0.14)
    )));

    // Torque/power curve points [0..topSpeed]
    const curve = [];
    const maxV = Math.max(70, Math.ceil(topSpeedKmh / 10) * 10);
    for(let v = 0; v <= maxV; v += 5){
      let trq = 0;
      if(v <= topSpeedKmh){
        const knee = topSpeedKmh * 0.46;
        if(v <= knee){
          trq = wheelTorqueNm * (1 - 0.06 * (v / Math.max(1, knee)));
        } else {
          const frac = (v - knee) / Math.max(1, topSpeedKmh - knee);
          trq = wheelTorqueNm * 0.94 * Math.max(0.08, 1 - Math.pow(frac, 1.35));
        }
      }
      const pwrKw = Math.min(elecPeakW / 1000, (trq * (v / 3.6) / Math.max(0.18, wheelRadiusM)) / 1000);
      curve.push({ v, trq, pwrKw });
    }

    return { topSpeedKmh, t050, t060, wheelTorqueNm, gradeMaxPct, whPerKm, rangeKm, thermalPct, elecPeakW, curve };
  }

  function _drawTuningCurveCanvas(stockRes, modRes){
    const cv = document.getElementById('tuningCurveCanvas');
    if(!cv) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = cv.clientWidth || 320;
    const h = cv.clientHeight || 168;
    if(cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)){
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    const ctx = cv.getContext('2d');
    if(!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const pad = { l: 34, r: 12, t: 18, b: 24 };
    const gw = Math.max(40, w - pad.l - pad.r);
    const gh = Math.max(40, h - pad.t - pad.b);

    const maxV = Math.max(90, Math.ceil(Math.max(stockRes.topSpeedKmh, modRes.topSpeedKmh) / 10) * 10);
    const maxTrq = Math.max(85, Math.ceil(Math.max(stockRes.wheelTorqueNm, modRes.wheelTorqueNm) * 1.15 / 10) * 10);

    // Grid horizontal
    ctx.strokeStyle = 'rgba(148,163,184,0.14)';
    ctx.lineWidth = 1;
    ctx.font = '600 9px -apple-system,BlinkMacSystemFont,sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for(let i = 0; i <= 3; i++){
      const frac = i / 3;
      const y = pad.t + gh - frac * gh;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
      ctx.fillText(Math.round(frac * maxTrq) + 'Nm', pad.l - 5, y);
    }

    // X labels
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for(let v = 0; v <= maxV; v += 20){
      const x = pad.l + (v / maxV) * gw;
      ctx.fillText(v + '', x, pad.t + gh + 6);
    }

    function plotCurve(points, stroke, dashed, fillCol){
      if(!points.length) return;
      ctx.save();
      if(dashed) ctx.setLineDash([5, 4]);
      ctx.beginPath();
      let started = false;
      for(let i = 0; i < points.length; i++){
        const x = pad.l + Math.min(1, points[i].v / maxV) * gw;
        const y = pad.t + gh - Math.min(1, points[i].trq / maxTrq) * gh;
        if(!started){ ctx.moveTo(x, y); started = true; }
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = stroke;
      ctx.lineWidth = dashed ? 1.8 : 2.6;
      ctx.lineJoin = 'round';
      ctx.stroke();

      if(fillCol){
        ctx.lineTo(pad.l + Math.min(1, points[points.length - 1].v / maxV) * gw, pad.t + gh);
        ctx.lineTo(pad.l, pad.t + gh);
        ctx.closePath();
        ctx.fillStyle = fillCol;
        ctx.fill();
      }
      ctx.restore();
    }

    plotCurve(stockRes.curve, '#64748b', true, null);
    plotCurve(modRes.curve, '#00e676', false, 'rgba(0, 230, 118, 0.12)');

    // Legend top-right
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.font = '700 9.5px -apple-system,BlinkMacSystemFont,sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('--- Standar Pabrik', w - 92, 9);
    ctx.fillStyle = '#00e676';
    ctx.fillText('━ Setting Modif', w - 8, 9);
  }

  function _syncTuningModalInputs(){
    const map = [
      ['simTuneBattA', 'simTuneBattALbl', _simCfg.battA, v => v + ' A'],
      ['simTunePhaseA', 'simTunePhaseALbl', _simCfg.phaseA, v => v + ' A'],
      ['simTuneGear', 'simTuneGearLbl', _simCfg.gearRatio, v => Number(v).toFixed(2) + '×'],
      ['simTuneWheel', 'simTuneWheelLbl', _simCfg.wheelMm, v => v + ' mm'],
      ['simTuneMass', 'simTuneMassLbl', _simCfg.massKg, v => v + ' kg'],
      ['simTuneKwh', 'simTuneKwhLbl', _simCfg.kwh, v => Number(v).toFixed(2) + ' kWh']
    ];
    for(const [inpId, lblId, val, fmt] of map){
      const inp = document.getElementById(inpId);
      const lbl = document.getElementById(lblId);
      if(inp) inp.value = String(val);
      if(lbl) lbl.textContent = fmt(val);
    }
    document.querySelectorAll('.tune-volt-btn').forEach(b => {
      b.classList.toggle('active', Number(b.dataset.volts) === Number(_simCfg.volts));
    });
    document.querySelectorAll('.tune-prof-pill').forEach(b => {
      b.classList.toggle('active', b.dataset.prof === _activeProfileId);
    });
  }

  function _renderTuningSimulation(){
    const stockRes = _calcDrivetrainPerf(STOCK_BASELINE);
    const modRes = _calcDrivetrainPerf(_simCfg);

    const setEl = (id, html) => { const e = document.getElementById(id); if(e) e.innerHTML = html; };
    const topDiff = Math.round(modRes.topSpeedKmh - stockRes.topSpeedKmh);
    const topSign = topDiff >= 0 ? `+${topDiff}` : `${topDiff}`;
    setEl('simOutTopSpd', `${Math.round(modRes.topSpeedKmh)} <small>km/j</small> <span class="sim-delta ${topDiff >= 0 ? 'pos' : 'neg'}">${topSign}</span>`);

    setEl('simOutAccel', `${modRes.t050.toFixed(1)} <small>dtk (0–50)</small>`);
    setEl('simOutTorque', `${Math.round(modRes.wheelTorqueNm)} <small>Nm</small> · ${modRes.gradeMaxPct}% nanjak`);
    setEl('simOutRange', `${modRes.rangeKm} <small>km</small> <span class="sim-sub">(${Math.round(modRes.whPerKm)} Wh/km)</span>`);

    const thermEl = document.getElementById('simOutThermal');
    if(thermEl){
      const label = modRes.thermalPct >= 78 ? 'Panas' : (modRes.thermalPct >= 58 ? 'Hangat' : 'Aman');
      const cls = modRes.thermalPct >= 78 ? 'crit' : (modRes.thermalPct >= 58 ? 'warn' : 'ok');
      thermEl.className = 'sim-therm-badge ' + cls;
      thermEl.textContent = `Beban Termal: ${label} (${modRes.thermalPct}%) · Puncak ${(modRes.elecPeakW / 1000).toFixed(1)} kW`;
    }

    const liveBox = document.getElementById('simLiveCompareBox');
    if(liveBox){
      const fdOn = (typeof fardriverData !== 'undefined' && fardriverData.connected);
      const midOn = (typeof isConnected !== 'undefined' && isConnected);
      if(fdOn || midOn){
        const vb = (typeof getEffVbat === 'function' && getEffVbat() != null) ? Number(getEffVbat()).toFixed(1) + 'V' : '—V';
        const ib = (typeof getEffIbat === 'function' && getEffIbat() != null) ? Math.abs(Number(getEffIbat())).toFixed(1) + 'A' : '—A';
        const ti = (typeof motoData !== 'undefined' && motoData.tinv != null) ? Math.round(motoData.tinv) + '°C' : '—°C';
        const tm = (typeof motoData !== 'undefined' && motoData.tmot != null) ? Math.round(motoData.tmot) + '°C' : '—°C';
        const fdInfo = (typeof FD_CONFIG !== 'undefined') ? ` · Rasio ${FD_CONFIG.gearRatio} / Ban ${FD_CONFIG.wheelCircMm}mm` : '';
        liveBox.textContent = `Live ${fdOn ? 'Fardriver' : 'Motor'}: ${vb} · ${ib} · Inv ${ti} · Mot ${tm}${fdInfo}`;
        liveBox.style.display = 'block';
      } else {
        liveBox.textContent = 'Belum terhubung BLE — simulasi menggunakan model fisika drivetrain.';
        liveBox.style.display = 'block';
      }
    }

    _drawTuningCurveCanvas(stockRes, modRes);
  }

  window.openTuningSimModal = function(){
    _syncTuningModalInputs();
    if(typeof openModal === 'function') openModal('tuningSimModal');
    else {
      const m = document.getElementById('tuningSimModal');
      if(m) m.classList.add('show');
    }
    setTimeout(_renderTuningSimulation, 80);
  };

  window.simSetVolts = function(v){
    _simCfg.volts = Number(v) === 60 ? 60 : 72;
    _activeProfileId = 'custom';
    try{ localStorage.setItem(PROFILE_KEY, 'custom'); }catch(_){}
    _saveSimCfg();
    _syncTuningModalInputs();
    _syncHomeCoachUi();
    _renderTuningSimulation();
  };

  window.onTuningSliderChange = function(){
    const getN = (id, fb) => {
      const el = document.getElementById(id);
      return el ? parseFloat(el.value) : fb;
    };
    _simCfg.battA = getN('simTuneBattA', _simCfg.battA);
    _simCfg.phaseA = getN('simTunePhaseA', _simCfg.phaseA);
    _simCfg.gearRatio = getN('simTuneGear', _simCfg.gearRatio);
    _simCfg.wheelMm = getN('simTuneWheel', _simCfg.wheelMm);
    _simCfg.massKg = getN('simTuneMass', _simCfg.massKg);
    _simCfg.kwh = getN('simTuneKwh', _simCfg.kwh);
    _activeProfileId = 'custom';
    try{ localStorage.setItem(PROFILE_KEY, 'custom'); }catch(_){}
    _saveSimCfg();
    _syncTuningModalInputs();
    _syncHomeCoachUi();
    _renderTuningSimulation();
  };

  window.syncSimFromFardriverConfig = function(){
    if(typeof FD_CONFIG === 'undefined'){
      if(typeof showToast === 'function') showToast('Konfigurasi Fardriver tidak ditemukan');
      return;
    }
    _simCfg.gearRatio = Math.max(0.75, Math.min(1.50, Number(FD_CONFIG.gearRatio) || 1.0));
    _simCfg.wheelMm = Math.max(1250, Math.min(1700, Number(FD_CONFIG.wheelCircMm) || 1450));
    _saveSimCfg();
    _syncTuningModalInputs();
    _renderTuningSimulation();
    if(typeof showToast === 'function') showToast(`✓ Rasio ${_simCfg.gearRatio} & Ban ${_simCfg.wheelMm}mm diambil dari Fardriver`);
  };

  window.applySimRatioToFardriverCalib = function(){
    if(typeof FD_CONFIG === 'undefined') return;
    FD_CONFIG.gearRatio = Number(_simCfg.gearRatio.toFixed(2));
    FD_CONFIG.wheelCircMm = Math.round(_simCfg.wheelMm);
    try{
      localStorage.setItem('fd_gear_ratio', FD_CONFIG.gearRatio);
      localStorage.setItem('fd_wheel_circ_mm', FD_CONFIG.wheelCircMm);
    }catch(_){}
    _renderTuningSimulation();
    if(typeof showToast === 'function'){
      showToast(`✓ Kalibrasi kecepatan Fardriver diset: Rasio ${FD_CONFIG.gearRatio}, Ban ${FD_CONFIG.wheelCircMm}mm`);
    }
  };

  // ── 4. TANTANGAN & BADGE JALUR (GAMIFIKASI REAL-DATA) ─────────────────────
  const PATH_BADGES = [
    {
      id: 'eco_tamer',
      icon: '🌿',
      name: 'Penjinak Watt',
      desc: 'Catat efisiensi ≤25 Wh/km pada trip ≥3 km',
      check: (ctx) => ctx.bestEcoTripWhKm != null && ctx.bestEcoTripWhKm <= 25
    },
    {
      id: 'hill_conqueror',
      icon: '⛰️',
      name: 'Penakluk Tanjakan',
      desc: 'Selesaikan trip bertenaga puncak ≥2.200 W',
      check: (ctx) => ctx.peakPowerTripW >= 2200
    },
    {
      id: 'regen_master',
      icon: '♻️',
      name: 'Master Regen',
      desc: 'Panen total ≥60 Wh energi pengereman regeneratif',
      check: (ctx) => ctx.totalRegenWh >= 60
    },
    {
      id: 'marathon_25',
      icon: '🛣️',
      name: 'Touring Maraton',
      desc: 'Tempuh ≥25 km dalam satu perjalanan',
      check: (ctx) => ctx.maxSingleKm >= 25
    },
    {
      id: 'konvoi_crew',
      icon: '👥',
      name: 'Pasukan Konvoi',
      desc: 'Aktif riding dalam Mode Konvoi bersama teman',
      check: (ctx) => ctx.konvoiSessions >= 1
    },
    {
      id: 'ar_navigator',
      icon: '🔮',
      name: 'Navigator AR',
      desc: 'Jelajah jalan memakai Mode AR Kamera + Maps',
      check: (ctx) => ctx.arSessions >= 1
    },
    {
      id: 'smart_pacer',
      icon: '🎯',
      name: 'Smart Pacer',
      desc: 'Raih Riding Score ≥85 pada minimal 3 trip',
      check: (ctx) => ctx.highScoreTrips >= 3
    },
    {
      id: 'nusantara_150',
      icon: '🌍',
      name: 'Penjelajah 150 KM',
      desc: 'Kumpulkan total jarak ≥150 km di riwayat trip',
      check: (ctx) => ctx.totalKm >= 150
    }
  ];

  function _collectGamificationStats(){
    const hist = (typeof getTripHistory === 'function') ? (getTripHistory() || []) : [];
    let totalKm = 0;
    let totalRegenWh = 0;
    let maxSingleKm = 0;
    let peakPowerTripW = 0;
    let bestEcoTripWhKm = null;
    let highScoreTrips = 0;

    for(let i = 0; i < hist.length; i++){
      const t = hist[i];
      if(!t) continue;
      const d = Number(t.distance) || 0;
      totalKm += d;
      if(d > maxSingleKm) maxSingleKm = d;
      totalRegenWh += Math.max(0, Number(t.regenWh) || 0);
      const pw = Number(t.maxPowerW) || 0;
      if(pw > peakPowerTripW) peakPowerTripW = pw;
      const eff = Number(t.efficiency);
      if(d >= 3 && eff > 0 && (bestEcoTripWhKm == null || eff < bestEcoTripWhKm)){
        bestEcoTripWhKm = eff;
      }
      if((Number(t.score) || 0) >= 85 && d >= 1) highScoreTrips++;
    }

    const arSessions = Number(localStorage.getItem(AR_SESS_KEY) || 0) || 0;
    const konvoiSessions = Number(localStorage.getItem(KONVOI_SESS_KEY) || 0) || 0;
    return {
      tripsCount: hist.length,
      totalKm,
      totalRegenWh,
      maxSingleKm,
      peakPowerTripW,
      bestEcoTripWhKm,
      highScoreTrips,
      arSessions,
      konvoiSessions
    };
  }

  function _readUnlockedBadgesMap(){
    try{ return JSON.parse(localStorage.getItem(BADGE_STATE_KEY) || '{}') || {}; }
    catch(_){ return {}; }
  }

  window._evalAndRenderPathBadges = function(notifyNew){
    const ctx = _collectGamificationStats();
    const unlockedMap = _readUnlockedBadgesMap();
    const newlyUnlocked = [];

    for(const b of PATH_BADGES){
      if(!unlockedMap[b.id] && b.check(ctx)){
        unlockedMap[b.id] = Date.now();
        newlyUnlocked.push(b);
      }
    }
    if(newlyUnlocked.length){
      try{ localStorage.setItem(BADGE_STATE_KEY, JSON.stringify(unlockedMap)); }catch(_){}
      if(notifyNew && typeof showToast === 'function'){
        showToast(`🏆 Badge Terbuka: ${newlyUnlocked[0].icon} ${newlyUnlocked[0].name}!`);
      }
    }

    const grid = document.getElementById('riderPathBadgesGrid');
    const progList = document.getElementById('riderPathMissionsList');
    const summaryEl = document.getElementById('riderPathBadgesSummary');
    const unlockedCount = PATH_BADGES.filter(b => !!unlockedMap[b.id]).length;

    if(summaryEl){
      summaryEl.textContent = `${unlockedCount} / ${PATH_BADGES.length} Badge Terbuka`;
    }

    if(progList){
      const missions = [
        {
          icon: '🌍',
          title: 'Misi Jelajah Jarak',
          cur: Math.min(150, Number(ctx.totalKm.toFixed(1))),
          max: 150,
          unit: 'km'
        },
        {
          icon: '♻️',
          title: 'Misi Panen Regen',
          cur: Math.min(60, Math.round(ctx.totalRegenWh)),
          max: 60,
          unit: 'Wh'
        },
        {
          icon: '🎯',
          title: 'Misi Konsistensi Pacing (Skor ≥85)',
          cur: Math.min(3, ctx.highScoreTrips),
          max: 3,
          unit: 'trip'
        }
      ];
      progList.innerHTML = missions.map(m => {
        const pct = Math.max(0, Math.min(100, (m.cur / m.max) * 100));
        return `<div class="rp-mission-row">
          <div class="rp-mission-top"><span>${m.icon} ${m.title}</span><b>${m.cur} / ${m.max} ${m.unit}</b></div>
          <div class="rp-mission-bar"><div class="rp-mission-fill" style="width:${pct.toFixed(1)}%"></div></div>
        </div>`;
      }).join('');
    }

    if(grid){
      grid.innerHTML = PATH_BADGES.map(b => {
        const isUnlocked = !!unlockedMap[b.id];
        return `<div class="rp-badge-card ${isUnlocked ? 'unlocked' : 'locked'}">
          <div class="rp-badge-ico">${b.icon}</div>
          <div class="rp-badge-name">${b.name}</div>
          <div class="rp-badge-desc">${b.desc}</div>
          <div class="rp-badge-status">${isUnlocked ? '✓ Terbuka' : 'Terkunci'}</div>
        </div>`;
      }).join('');
    }
  };

  window._arTrackSessionStat = function(){
    try{
      const prev = Number(localStorage.getItem(AR_SESS_KEY) || 0) || 0;
      localStorage.setItem(AR_SESS_KEY, String(prev + 1));
      window._evalAndRenderPathBadges(true);
    }catch(_){}
  };

  window._konvoiTrackSessionStat = function(){
    try{
      const prev = Number(localStorage.getItem(KONVOI_SESS_KEY) || 0) || 0;
      localStorage.setItem(KONVOI_SESS_KEY, String(prev + 1));
      window._evalAndRenderPathBadges(true);
    }catch(_){}
  };

  // Hook saveTripToHistory & renderStatsPage cleanly tanpa duplikasi logika
  function _installHooks(){
    if(typeof window.saveTripToHistory === 'function' && !window.saveTripToHistory._rpHooked){
      const origSave = window.saveTripToHistory;
      window.saveTripToHistory = function(trip){
        const r = origSave.apply(this, arguments);
        try{ window._evalAndRenderPathBadges(true); }catch(_){}
        return r;
      };
      window.saveTripToHistory._rpHooked = true;
    }
    if(typeof window.renderStatsPage === 'function' && !window.renderStatsPage._rpHooked){
      const origStats = window.renderStatsPage;
      window.renderStatsPage = function(){
        const r = origStats.apply(this, arguments);
        try{ window._evalAndRenderPathBadges(false); }catch(_){}
        return r;
      };
      window.renderStatsPage._rpHooked = true;
    }
  }

  function _init(){
    _installHooks();
    _syncHomeCoachUi();
    _syncTuningModalInputs();
    try{ window._evalAndRenderPathBadges(false); }catch(_){}
    setInterval(_syncHomeCoachUi, 1200);
  }

  if(document.readyState === 'loading'){
    document.addEventListener('DOMContentLoaded', _init);
  } else {
    setTimeout(_init, 120);
  }
})();
