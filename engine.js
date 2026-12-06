/* ENGINE START — pure analysis code, no DOM. Tested in node. */
const Engine = (() => {
  const RE = 6371008.8, DEG = Math.PI / 180;
  const CFG = {
    denseDt: 30,          // s: a step this short counts as continuous (LIVE) tracking
    minSessionDur: 60,    // s
    minSessionPts: 8,
    mergeGap: 180,        // s: activity pieces closer than this are merged
    gapDt: 45 * 60,       // s: longer silence = no data
    homeR: 100,           // m: radius around the main resting place
    restV: 0.3,           // m/s: below this the dog is standing still
    vehicleV: 9, vehicleSustain: 30, vehicleHard: 20, sparseVehicleV: 6,
    vehicleTail: 1.0,     // m/s: a drive keeps going (speeding up / slowing down) while faster than this
    roadStop: 180,        // s: a stop between two drives shorter than this is traffic, not an outing
    // reconstruction of the motion (see reconstruct); fitted on held-out fixes
    rc: { h: 1, iters: 10, minFixes: 4, maxDt: 12, firstUnc: 10,   // runs: fixes at most maxDt s apart; a run's first fix is a poor one
          q: 0.5, qMin: 0.005, qGain: 0.05, qStill: 1e-5, stillD: 3,        // how lively: m^2/s^3, and per (m/s)^2 of speed
          sp: 0.2, kUnc: 0.5, nuP: 4, badUnc: 10,                         // position noise (m), share of the collar's own rating
          ss: 0.15, ssRel: 0.05, nuS: 3, zupt: 0.1, sz: 0.05,             // speed reading noise (m/s), readings that mean standing still
          cap: 1, capK: 1.15, capS: 1, aMax: 5 },                         // speed inside a stretch vs what was measured around it
    roadMove: 120,        // s: a stop between two drives with less walking than this (red light, drive-thru) is not an outing
    roadShort: 600, roadDist: 100,   // ...nor is one shorter than roadShort s on which the dog covered less than roadDist m
    sparseJitter: 35,     // m: sparse steps shorter than this are GPS drift
    anchor: 2,            // m: dense-track hysteresis against jitter
    pauseMin: 10,         // s
    sprintV: 3.0,         // m/s (10.8 km/h): a sprint is running at least this fast...
    sprintMin: 4,         // s: ...for at least this long
    sprintKeep: 2.0,      // m/s: up to two slower seconds inside a sprint are bridged if still this fast
  };
  const ZONES = [
    { id: 'rest',   name: '休息', min: 0 },
    { id: 'walk',   name: '慢走', min: 0.3 },
    { id: 'brisk',  name: '快走', min: 1.0 },
    { id: 'trot',   name: '小跑', min: 2.0 },
    { id: 'sprint', name: '冲刺', min: 3.5 },
  ];
  const zoneOf = v => { let z = 0; for (let i = 1; i < ZONES.length; i++) if (v >= ZONES[i].min) z = i; return z; };

  // ---------- parsing ----------
  const reCache = {};
  const tagRe = k => reCache[k] || (reCache[k] = new RegExp('<(?:[\\w-]+:)?' + k + '\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?' + k + '>'));
  const attrRe = k => reCache['@' + k] || (reCache['@' + k] = new RegExp('\\b' + k + '\\s*=\\s*["\']([^"\']+)["\']'));
  const tag = (s, k) => { const m = tagRe(k).exec(s); return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim() : null; };
  const attr = (s, k) => { const m = attrRe(k).exec(s); return m ? parseFloat(m[1]) : NaN; };

  function parseGPX(text) {
    const points = [];
    const re = /<(?:[\w-]+:)?(trkpt|rtept)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w-]+:)?\1>)/g;
    let m;
    while ((m = re.exec(text))) {
      const a = m[2], body = m[3] || '';
      const lat = attr(a, 'lat'), lon = attr(a, 'lon');
      if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
      const time = tag(body, 'time');
      const t = time ? Date.parse(time) : NaN;
      if (!isFinite(t)) continue;
      const e = parseFloat(tag(body, 'ele'));
      let spd = null;
      const c = tag(body, 'cmt') || tag(body, 'desc');
      if (c) { const mm = /speed\s*[:=]\s*(-?[\d.]+)/i.exec(c); if (mm) spd = +mm[1]; }
      if (spd == null) { const s2 = parseFloat(tag(body, 'speed')); if (isFinite(s2)) spd = s2; }
      points.push({ t, lat, lon, ele: isFinite(e) ? e : null, spd });
    }
    const head = text.slice(0, 4000);
    return { name: tag(head, 'name'), creator: (/creator\s*=\s*"([^"]*)"/.exec(head) || [])[1] || null, points };
  }

  // sort, de-duplicate timestamps, drop single-point GPS spikes
  function clean(points) {
    const p = points.slice().sort((a, b) => a.t - b.t);
    const out = [];
    for (const q of p) if (!out.length || q.t !== out[out.length - 1].t) out.push(q);
    if (out.length < 3) return out;
    const keep = [out[0]];
    for (let i = 1; i < out.length - 1; i++) {
      const a = keep[keep.length - 1], b = out[i], c = out[i + 1];
      const t1 = (b.t - a.t) / 1000, t2 = (c.t - b.t) / 1000;
      const v1 = hav(a, b) / t1, v2 = hav(b, c) / t2;
      if (v1 > 40 && v2 > 40 && hav(a, c) < hav(a, b) * 0.3) continue; // out-and-back spike
      keep.push(b);
    }
    keep.push(out[out.length - 1]);
    return keep;
  }

  function hav(a, b) {
    const p1 = a.lat * DEG, p2 = b.lat * DEG, dp = p2 - p1, dl = (b.lon - a.lon) * DEG;
    const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * RE * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function projector(lat0, lon0) {
    const kx = DEG * RE * Math.cos(lat0 * DEG), ky = DEG * RE;
    return {
      fwd: p => ({ x: (p.lon - lon0) * kx, y: (p.lat - lat0) * ky }),
      inv: (x, y) => ({ lat: lat0 + y / ky, lon: lon0 + x / kx }),
    };
  }
  const median = a => { if (!a.length) return NaN; const s = a.slice().sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

  // ---------- the motion itself: most probable path and velocity given the fixes and the speed readings ----------
  // Model. Per axis the state is position and velocity. Velocity drifts at random (white-noise acceleration); how
  // strongly depends on how lively the dog is on that stretch (it scales with speed squared; a dog that reads zero
  // at both ends and has not moved is still). Measured at each fix: the position (heavy-tailed noise: GPS jumps,
  // wider where the collar itself rates the fix poorly) and the speed, i.e. the length of the velocity vector
  // (heavy-tailed: a swinging collar). A reading of zero pins the velocity to zero. Inside a stretch the speed may
  // rise above both readings only as far as the distance covered requires (softly: capS).
  // Solution. Maximum a posteriori by an iterated, re-weighted Kalman smoother (iterated extended RTS smoother
  // with Student-t weights). A reading only gives the length of the velocity, so each pass points it along the
  // previous pass's velocity; where that converges is a stationary point of the true objective, and it lets both
  // axes share one 2 x 2 covariance. The speed reported at each node is the posterior mean of the vector's length
  // (mean of a Rice distribution), not the length of the mean, which would read low wherever direction is unsure.
  // The parameters in CFG.rc were fitted on held-out fixes (hide one in five, predict it from the rest).
  // fixes: [{ t (s), x, y (m), spd (m/s or null), unc (m) }]  ->  { t, x, y, v, fix } per node (fix: index or -1)
  function riceMean(m, s) {
    if (s < 1e-9) return m;
    const x = m * m / (4 * s * s);
    let e0, e1;   // exp(-x) I0(x), exp(-x) I1(x): Abramowitz & Stegun 9.8.1-9.8.4
    if (x < 3.75) { const u = (x / 3.75) ** 2, ex = Math.exp(-x);
      e0 = ex * (1 + u * (3.5156229 + u * (3.0899424 + u * (1.2067492 + u * (0.2659732 + u * (0.0360768 + u * 0.0045813))))));
      e1 = ex * x * (0.5 + u * (0.87890594 + u * (0.51498869 + u * (0.15084934 + u * (0.02658733 + u * (0.00301532 + u * 0.00032411))))));
    } else { const u = 3.75 / x, r = 1 / Math.sqrt(x);
      e0 = r * (0.39894228 + u * (0.01328592 + u * (0.00225319 + u * (-0.00157565 + u * (0.00916281 + u * (-0.02057706 + u * (0.02635537 + u * (-0.01647633 + u * 0.00392377))))))));
      e1 = r * (0.39894228 + u * (-0.03988024 + u * (-0.00362018 + u * (0.00163801 + u * (-0.01031555 + u * (0.02282967 + u * (-0.02895312 + u * (0.01787654 + u * -0.00420059))))))));
    }
    return s * Math.sqrt(Math.PI / 2) * ((1 + 2 * x) * e0 + 2 * x * e1);
  }
  function reconstruct(fixes, C) {
    const n = fixes.length;
    // nodes: every fix, plus equal sub-steps of at most h seconds in between
    const T = [], fixAt = [];
    for (let i = 0; i < n; i++) {
      if (i) { const dt = fixes[i].t - fixes[i - 1].t, m = Math.max(1, Math.round(dt / C.h)); for (let k = 1; k < m; k++) { T.push(fixes[i - 1].t + dt * k / m); fixAt.push(-1); } }
      T.push(fixes[i].t); fixAt.push(i);
    }
    const M = T.length;
    // per stretch: how lively (q), and the fastest the dog can have been if nothing is assumed beyond what was
    // measured: the larger reading, or what covering the distance takes. A distance no dog could cover from
    // those two readings with aMax of acceleration, or one between poorly rated fixes, is a position jump.
    // (a fix without a reading borrows the nearest one for these checks; never as a measurement)
    const near = fixes.map(f => f.spd);
    for (let i = 1; i < n; i++) if (near[i] == null) near[i] = near[i - 1];
    for (let i = n - 2; i >= 0; i--) if (near[i] == null) near[i] = near[i + 1];
    const qOf = new Float64Array(M).fill(C.q), capOf = new Float64Array(M).fill(Infinity);
    { let j = 0; for (let i = 1; i < n; i++) {
      const a = fixes[i - 1], b = fixes[i], dt = b.t - a.t, d = Math.hypot(b.x - a.x, b.y - a.y), ra = near[i - 1], rb = near[i], both = ra != null && rb != null;
      let c = d / dt;
      if (both) { const vp = (ra + rb + C.aMax * dt) / 2; if (d > (2 * vp * vp - ra * ra - rb * rb) / (2 * C.aMax)) c = 0; }
      if (both && (a.unc >= C.badUnc || b.unc >= C.badUnc)) c = 0;
      const sl = Math.max(ra ?? c, rb ?? c, c), still = both && ra <= C.zupt && rb <= C.zupt && d < C.stillD;
      const q = still ? C.qStill : C.qMin + C.qGain * sl * sl, cap = both && C.cap ? Math.max(ra, rb, C.capK * c) : Infinity;
      while (fixAt[j] !== i) { if (j) { qOf[j] = q; if (fixAt[j] < 0) capOf[j] = cap; } j++; }
      qOf[j] = q;
    } }
    const sdS = f => f.spd <= C.zupt ? C.sz : C.ss + C.ssRel * f.spd, sdP = f => Math.hypot(C.sp, C.kUnc * (f.unc || 0));
    const wp = new Float64Array(n).fill(1), ws = new Float64Array(n).fill(1);
    // direction of travel at each node, to start from: along the fixes around it
    const ux = new Float64Array(M), uy = new Float64Array(M), capOn = new Uint8Array(M);
    for (let j = 0; j < M; j++) { const i = fixAt[j]; if (i < 0) continue; const a = fixes[Math.max(0, i - 1)], b = fixes[Math.min(n - 1, i + 1)], dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy); if (d > 1e-6) { ux[j] = dx / d; uy[j] = dy / d; } }
    const mx = new Float64Array(M), vx = new Float64Array(M), my = new Float64Array(M), vy = new Float64Array(M), Pv = new Float64Array(M);
    const fp = new Float64Array(M * 3), pp = new Float64Array(M * 3);   // filtered / predicted covariance [pos, pos-vel, vel]
    const fmx = new Float64Array(M * 2), pmx = new Float64Array(M * 2), fmy = new Float64Array(M * 2), pmy = new Float64Array(M * 2);
    for (let it = 0; it < C.iters; it++) {
      // forward: Kalman filter
      let P0 = 1e6, P1 = 0, P2 = 25, ax = fixes[0].x, bx = 0, ay = fixes[0].y, by = 0;   // nothing known about where the run starts
      const velocity = (tx, ty, R) => {   // a measurement of the velocity vector, same for both axes
        const S = P2 + R, k0 = P1 / S, k1 = P2 / S, ex = tx - bx, ey = ty - by;
        ax += k0 * ex; bx += k1 * ex; ay += k0 * ey; by += k1 * ey;
        const n0 = P0 - k0 * P1, n1 = P1 - k0 * P2, n2 = P2 - k1 * P2; P0 = n0; P1 = n1; P2 = n2;
      };
      for (let j = 0; j < M; j++) {
        if (j) {
          const dt = T[j] - T[j - 1], q = qOf[j];
          ax += dt * bx; ay += dt * by;
          const n0 = P0 + 2 * dt * P1 + dt * dt * P2 + q * dt * dt * dt / 3, n1 = P1 + dt * P2 + q * dt * dt / 2, n2 = P2 + q * dt;
          P0 = n0; P1 = n1; P2 = n2;
        }
        pp[3 * j] = P0; pp[3 * j + 1] = P1; pp[3 * j + 2] = P2; pmx[2 * j] = ax; pmx[2 * j + 1] = bx; pmy[2 * j] = ay; pmy[2 * j + 1] = by;
        const i = fixAt[j];
        if (i >= 0) {
          const f = fixes[i], sp = sdP(f), S = P0 + sp * sp / wp[i], k0 = P0 / S, k1 = P1 / S, ex = f.x - ax, ey = f.y - ay;
          ax += k0 * ex; bx += k1 * ex; ay += k0 * ey; by += k1 * ey;
          const n0 = P0 - k0 * P0, n1 = P1 - k0 * P1, n2 = P2 - k1 * P1; P0 = n0; P1 = n1; P2 = n2;
          if (f.spd != null) { const still = f.spd <= C.zupt, s = sdS(f); if (still) velocity(0, 0, s * s / ws[i]); else if (ux[j] || uy[j]) velocity(f.spd * ux[j], f.spd * uy[j], s * s / ws[i]); }
        } else if (capOn[j]) velocity(capOf[j] * ux[j], capOf[j] * uy[j], C.capS * C.capS);
        fp[3 * j] = P0; fp[3 * j + 1] = P1; fp[3 * j + 2] = P2; fmx[2 * j] = ax; fmx[2 * j + 1] = bx; fmy[2 * j] = ay; fmy[2 * j + 1] = by;
      }
      // backward: Rauch-Tung-Striebel smoother
      let S0 = fp[3 * M - 3], S1 = fp[3 * M - 2], S2 = fp[3 * M - 1];
      mx[M - 1] = fmx[2 * M - 2]; vx[M - 1] = fmx[2 * M - 1]; my[M - 1] = fmy[2 * M - 2]; vy[M - 1] = fmy[2 * M - 1]; Pv[M - 1] = S2;
      for (let j = M - 2; j >= 0; j--) {
        const dt = T[j + 1] - T[j], F0 = fp[3 * j], F1 = fp[3 * j + 1], F2 = fp[3 * j + 2];
        const q0 = pp[3 * j + 3], q1 = pp[3 * j + 4], q2 = pp[3 * j + 5], det = q0 * q2 - q1 * q1;
        const a0 = F0 + dt * F1, a1 = F1, a2 = F1 + dt * F2, a3 = F2;
        const g00 = (a0 * q2 - a1 * q1) / det, g01 = (a1 * q0 - a0 * q1) / det, g10 = (a2 * q2 - a3 * q1) / det, g11 = (a3 * q0 - a2 * q1) / det;
        const dxp = mx[j + 1] - pmx[2 * j + 2], dxv = vx[j + 1] - pmx[2 * j + 3], dyp = my[j + 1] - pmy[2 * j + 2], dyv = vy[j + 1] - pmy[2 * j + 3];
        mx[j] = fmx[2 * j] + g00 * dxp + g01 * dxv; vx[j] = fmx[2 * j + 1] + g10 * dxp + g11 * dxv;
        my[j] = fmy[2 * j] + g00 * dyp + g01 * dyv; vy[j] = fmy[2 * j + 1] + g10 * dyp + g11 * dyv;
        const d0 = S0 - q0, d1 = S1 - q1, d2 = S2 - q2;
        const n0 = F0 + g00 * g00 * d0 + 2 * g00 * g01 * d1 + g01 * g01 * d2;
        const n1 = F1 + g00 * g10 * d0 + (g00 * g11 + g01 * g10) * d1 + g01 * g11 * d2;
        const n2 = F2 + g10 * g10 * d0 + 2 * g10 * g11 * d1 + g11 * g11 * d2;
        S0 = n0; S1 = n1; S2 = n2; Pv[j] = S2;
      }
      if (it === C.iters - 1) break;
      // re-linearise (directions) and re-weight (how far each measurement is believed)
      for (let j = 0; j < M; j++) {
        const i = fixAt[j], sv = Math.hypot(vx[j], vy[j]);
        if (sv > 0.05) { ux[j] = vx[j] / sv; uy[j] = vy[j] / sv; }
        if (i < 0) { capOn[j] = sv > capOf[j] && sv > 0.05 ? 1 : 0; continue; }
        const f = fixes[i], sp = sdP(f);
        wp[i] = (C.nuP + 2) / (C.nuP + ((f.x - mx[j]) ** 2 + (f.y - my[j]) ** 2) / (sp * sp));
        if (f.spd != null) { const s = sdS(f); ws[i] = (C.nuS + 1) / (C.nuS + (sv - (f.spd <= C.zupt ? 0 : f.spd)) ** 2 / (s * s)); }
      }
    }
    const v = new Float64Array(M);
    for (let j = 0; j < M; j++) v[j] = riceMean(Math.hypot(vx[j], vy[j]), Math.sqrt(Math.max(0, Pv[j])));
    return { t: T, x: mx, y: my, v, fix: fixAt };
  }

  // ---------- one continuous track (an activity) ----------
  function analyzeTrack(pts) {
    const n = pts.length;
    const P = projector(pts[0].lat, pts[0].lon);
    const raw = pts.map(P.fwd);
    const t = pts.map(p => p.t / 1000);
    const dts = []; for (let i = 1; i < n; i++) dts.push(t[i] - t[i - 1]);
    const denseDts = dts.filter(d => d <= CFG.denseDt);

    // time-based gaussian smoothing, only across dense neighbours
    const sm = raw.map((p, i) => {
      const local = [i > 0 ? t[i] - t[i - 1] : Infinity, i < n - 1 ? t[i + 1] - t[i] : Infinity].filter(d => d <= CFG.denseDt);
      if (!local.length) return { x: p.x, y: p.y };
      const sig = Math.min(6, Math.max(2, Math.min(...local)));
      let W = 0, X = 0, Y = 0;
      for (let dir = -1; dir <= 1; dir += 2) {
        for (let j = dir < 0 ? i : i + 1; j >= 0 && j < n; j += dir) {
          const dt = t[j] - t[i];
          if (Math.abs(dt) > 3 * sig) break;
          if (j !== i && Math.abs(t[j] - t[j - dir]) > CFG.denseDt) break; // don't smooth across a sparse gap
          const w = Math.exp(-dt * dt / (2 * sig * sig));
          W += w; X += w * raw[j].x; Y += w * raw[j].y;
        }
      }
      return { x: X / W, y: Y / W };
    });
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

    // per-point speed (dense: central difference on the smoothed track)
    const v = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      const okL = i > 0 && t[i] - t[i - 1] <= CFG.denseDt, okR = i < n - 1 && t[i + 1] - t[i] <= CFG.denseDt;
      const a = okL ? i - 1 : i, b = okR ? i + 1 : i;
      v[i] = b > a ? dist(sm[a], sm[b]) / (t[b] - t[a]) : NaN;
    }

    // steps
    const steps = [];
    for (let i = 1; i < n; i++) {
      const dt = t[i] - t[i - 1];
      const dense = dt <= CFG.denseDt;
      const d = dist(sm[i - 1], sm[i]);
      let sv;
      if (dense) sv = ((isFinite(v[i - 1]) ? v[i - 1] : 0) + (isFinite(v[i]) ? v[i] : 0)) / 2;
      else sv = (d < CFG.sparseJitter ? 0 : d) / dt;
      steps.push({ i, dt, dense, d, v: sv, gap: dt > CFG.gapDt, vehicle: false });
    }
    // vehicle detection
    for (let k = 0; k < steps.length; k++) {
      const s = steps[k];
      if (s.v > CFG.vehicleHard || (!s.dense && !s.gap && s.v > CFG.sparseVehicleV)) s.vehicle = true;
    }
    for (let k = 0; k < steps.length;) {
      if (steps[k].dense && steps[k].v > CFG.vehicleV) {
        let j = k, dur = 0;
        while (j < steps.length && steps[j].dense && steps[j].v > CFG.vehicleV * 0.6) { dur += steps[j].dt; j++; }
        if (dur >= CFG.vehicleSustain) for (let q = k; q < j; q++) steps[q].vehicle = true;
        k = Math.max(j, k + 1);
      } else k++;
    }
    // a coarse ping where the collar itself reported car speed: the legs on either side were driven
    pts.forEach((p, i) => {
      if (!(p.spd > CFG.vehicleV)) return;
      for (const s of [steps[i - 1], steps[i]]) if (s && !s.dense && !s.gap) s.vehicle = true;
    });
    // a real drive lasts at least vehicleSustain (a lone fast step is a GPS glitch: excluded, but no drive)
    for (let k = 0; k < steps.length;) {
      if (!steps[k].vehicle) { k++; continue; }
      let j = k, dur = 0; while (j < steps.length && steps[j].vehicle) { dur += steps[j].dt; j++; }
      if (dur >= CFG.vehicleSustain) for (let q = k; q < j; q++) steps[q].drive = true;
      k = j;
    }
    // include the speeding-up and slowing-down around each drive
    const tail = s => s && s.dense && !s.gap && !s.drive && s.v > CFG.vehicleTail;
    for (let k = 1; k < steps.length; k++) if (steps[k - 1].drive && tail(steps[k])) steps[k].vehicle = steps[k].drive = true;
    for (let k = steps.length - 2; k >= 0; k--) if (steps[k + 1].drive && tail(steps[k])) steps[k].vehicle = steps[k].drive = true;

    // ---- rebuild the motion on every run of closely spaced fixes outside the car (see reconstruct) ----
    // Each such step then carries its seconds: [{ t, x, y, v at the end of the second, dt, vv: mean speed in it }].
    const rdOf = p => p.spd != null && isFinite(p.spd) && p.spd >= 0 ? p.spd : null;
    const fromCollar = p => !p.src || p.src === 'GPS';   // fixes borrowed from the phone say where the phone was
    const nodeOf = new Array(n).fill(null);
    for (const s of steps) { s.rc = null; s.vf = s.v; }
    for (let k = 0; k < steps.length;) {
      const close = s => s.dense && !s.vehicle && s.dt <= CFG.rc.maxDt;
      if (!close(steps[k])) { k++; continue; }
      let e = k; while (e < steps.length && close(steps[e])) e++;   // steps k..e-1 join fixes k..e
      const fx = []; let rdN = 0;
      for (let i = k; i <= e; i++) { const p = pts[i], g = fromCollar(p), r = g ? rdOf(p) : null; if (r != null) rdN++; fx.push({ t: t[i], x: raw[i].x, y: raw[i].y, spd: r, unc: g ? (p.acc || 0) : Math.max(p.acc || 0, 30) }); }
      fx[0].unc = Math.max(fx[0].unc, CFG.rc.firstUnc);
      if (fx.length >= CFG.rc.minFixes && rdN >= fx.length * 0.5) {
        const o = reconstruct(fx, CFG.rc);
        let j = 0;
        for (let i = k; i <= e; i++) {
          const j0 = j; while (o.fix[j] !== i - k) j++;
          nodeOf[i] = { x: o.x[j], y: o.y[j], v: o.v[j] };
          if (i > k) { const sub = []; for (let m = j0 + 1; m <= j; m++) sub.push({ t: o.t[m], x: o.x[m], y: o.y[m], v: o.v[m], dt: o.t[m] - o.t[m - 1], vv: (o.v[m] + o.v[m - 1]) / 2 }); steps[i - 1].rc = sub; }
        }
      }
      k = e;
    }
    const rebuilt = steps.some(s => s.rc);
    // ground covered counts while the dog is moving, not while the estimate hovers around zero at rest
    const lenOf = s => s.rc.reduce((a, u) => a + (u.vv >= CFG.restV ? u.vv * u.dt : 0), 0);

    // distance with anchor hysteresis
    const cum = new Array(n).fill(0);
    let total = 0, vehDist = 0, anchor = sm[0];
    for (const s of steps) {
      const p = sm[s.i];
      if (s.gap) { anchor = p; }
      else if (s.vehicle) { vehDist += s.d; anchor = p; }
      else if (s.rc) { total += lenOf(s); anchor = p; }
      else if (s.dense) { const dd = dist(anchor, p); if (dd >= CFG.anchor) { total += dd; anchor = p; } }
      else { if (s.d >= CFG.sparseJitter) total += s.d; anchor = p; }
      cum[s.i] = total;
    }

    // zones, moving time, pauses
    const zoneTime = ZONES.map(() => 0);
    let moving = 0, vehTime = 0, gapTime = 0;
    for (const s of steps) {
      if (s.gap) { gapTime += s.dt; s.zone = -1; continue; }
      if (s.vehicle) { vehTime += s.dt; s.zone = -2; continue; }
      if (s.rc) {   // second by second
        let len = 0;
        for (const u of s.rc) { const z = zoneOf(u.vv); zoneTime[z] += u.dt; if (z > 0) moving += u.dt; len += u.vv * u.dt; }
        s.vf = len / s.dt; s.zone = zoneOf(s.vf); continue;
      }
      s.zone = zoneOf(s.v);
      zoneTime[s.zone] += s.dt;
      if (s.zone > 0) moving += s.dt;
    }
    const pauses = [];
    const firstMove = steps.findIndex(s => s.zone > 0);
    let lastMove = -1; for (let k = steps.length - 1; k >= 0; k--) if (steps[k].zone > 0) { lastMove = k; break; }
    for (let k = firstMove; k >= 0 && k <= lastMove;) {
      if (steps[k].zone === 0 && steps[k].dense) {
        let j = k, dur = 0;
        while (j <= lastMove && steps[j].zone === 0 && steps[j].dense) { dur += steps[j].dt; j++; }
        if (dur >= CFG.pauseMin) {
          let X = 0, Y = 0, c = 0;
          for (let q = steps[k].i - 1; q <= steps[j - 1].i; q++) { X += sm[q].x; Y += sm[q].y; c++; }
          const ll = P.inv(X / c, Y / c);
          pauses.push({ t0: t[steps[k].i - 1] * 1000, t1: t[steps[j - 1].i] * 1000, dur, lat: ll.lat, lon: ll.lon });
        }
        k = j;
      } else k++;
    }

    // max speed (dog only)
    let maxV = 0, maxAt = null;
    const vehPoint = new Array(n).fill(false);
    for (const s of steps) if (s.vehicle) { vehPoint[s.i] = vehPoint[s.i - 1] = true; }
    for (let i = 0; i < n; i++) if (!vehPoint[i] && isFinite(v[i]) && v[i] > maxV) { maxV = v[i]; maxAt = pts[i].t; }
    if (!denseDts.length) for (const s of steps) if (!s.vehicle && !s.gap && s.v > maxV) { maxV = s.v; maxAt = pts[s.i].t; }
    // where the motion was rebuilt, top speed is simply its fastest instant
    if (rebuilt) {
      maxV = 0; maxAt = null;
      nodeOf.forEach((q, i) => { if (q && q.v > maxV) { maxV = q.v; maxAt = pts[i].t; } });
      for (const s of steps) if (s.rc) for (const u of s.rc) if (u.v > maxV) { maxV = u.v; maxAt = Math.round(u.t * 1000); }
    }

    // sprints: stretches of the rebuilt motion at sprintV or faster for at least sprintMin; up to two slower
    // seconds in between are bridged if the dog was still at least trotting
    const sprints = [];
    if (rebuilt) {
      let cur = null, lagT = 0, lagD = 0;
      const close = () => { if (cur && cur.dur >= CFG.sprintMin) sprints.push(cur); cur = null; lagT = lagD = 0; };
      for (const s of steps) {
        if (!s.rc) { close(); continue; }
        for (const u of s.rc) {
          if (u.vv >= CFG.sprintV) {
            if (!cur) cur = { t0: Math.round((u.t - u.dt) * 1000), t1: 0, dur: 0, dist: 0, vmax: 0 };
            cur.dur += lagT + u.dt; cur.dist += lagD + u.vv * u.dt; lagT = lagD = 0; cur.t1 = Math.round(u.t * 1000); cur.vmax = Math.max(cur.vmax, u.v);
          } else if (cur && u.vv >= CFG.sprintKeep && lagT + u.dt <= 2.01) { lagT += u.dt; lagD += u.vv * u.dt; }
          else close();
        }
      }
      close();
    } else if (denseDts.length) {   // no readings: the smoothed speed has to do
      let cur = null;
      const close = () => { if (cur && cur.dur >= CFG.sprintMin) sprints.push(cur); cur = null; };
      for (const s of steps) {
        const i = s.i;
        if (!s.dense || vehPoint[i] || vehPoint[i - 1] || s.v < CFG.sprintV) { close(); continue; }
        if (!cur) cur = { t0: pts[i - 1].t, t1: pts[i].t, dur: 0, dist: 0, vmax: 0 };
        cur.t1 = pts[i].t; cur.dur += s.dt; cur.dist += s.v * s.dt; cur.vmax = Math.max(cur.vmax, s.v);
      }
      close();
    }

    // elevation (GPS altitude is noisy: median filter + 5 m hysteresis)
    let elev = null;
    const eleN = pts.filter(p => p.ele != null).length;
    const eleS = new Array(n).fill(null);
    if (eleN >= n * 0.5 && n >= 5) {
      for (let i = 0; i < n; i++) {
        const w = [];
        for (let j = Math.max(0, i - 4); j <= Math.min(n - 1, i + 4); j++) if (pts[j].ele != null && Math.abs(t[j] - t[i]) <= 60) w.push(pts[j].ele);
        eleS[i] = w.length ? median(w) : null;
      }
      let gain = 0, loss = 0, ref = null, mn = Infinity, mx = -Infinity;
      for (const e of eleS) {
        if (e == null) continue;
        mn = Math.min(mn, e); mx = Math.max(mx, e);
        if (ref == null) ref = e;
        else if (e - ref >= 5) { gain += e - ref; ref = e; }
        else if (ref - e >= 5) { loss += ref - e; ref = e; }
      }
      elev = { gain, loss, min: mn, max: mx };
    }

    // splits
    const L = total < 1000 ? 100 : total < 4000 ? 500 : 1000;
    const splits = [];
    const timeAtDist = target => {
      for (let i = 1; i < n; i++) if (cum[i] >= target) {
        const d0 = cum[i - 1], d1 = cum[i];
        const f = d1 > d0 ? (target - d0) / (d1 - d0) : 1;
        return t[i - 1] + f * (t[i] - t[i - 1]);
      }
      return null;
    };
    let prevT = t[0];
    const firstMoveT = firstMove >= 0 ? t[steps[firstMove].i - 1] : t[0];
    prevT = firstMoveT;
    for (let k = 1; k * L <= total + 1e-6; k++) {
      const tt = timeAtDist(k * L);
      if (tt == null) break;
      splits.push({ k, dist: L, dur: tt - prevT, partial: false }); prevT = tt;
    }
    const rem = total - splits.length * L;
    const lastMoveT = lastMove >= 0 ? t[steps[lastMove].i] : t[n - 1];
    if (rem >= L * 0.2 && lastMoveT > prevT) splits.push({ k: splits.length + 1, dist: rem, dur: lastMoveT - prevT, partial: true });

    // samples for charts & map
    const samples = pts.map((p, i) => {
      const nd = nodeOf[i], ll = nd ? P.inv(nd.x, nd.y) : P.inv(sm[i].x, sm[i].y);
      const st = i > 0 ? steps[i - 1] : steps[0];
      return {
        t: p.t, lat: ll.lat, lon: ll.lon, rawLat: p.lat, rawLon: p.lon,
        v: nd ? nd.v : isFinite(v[i]) && st && st.dense ? v[i] : (st ? st.v : 0),
        zone: st ? st.zone : 0, dense: st ? st.dense : false,
        vehicle: vehPoint[i], d: cum[i], ele: eleS[i], spd: p.spd,
      };
    });
    // the same, with the rebuilt seconds between the fixes: what the chart and the map draw
    let path = samples;
    if (rebuilt) {
      path = [];
      samples.forEach((q, i) => {
        const s = i ? steps[i - 1] : null;
        if (!s || !s.rc) { path.push(q); return; }
        let d = cum[i - 1];
        s.rc.forEach((u, m) => {
          if (u.vv >= CFG.restV) d += u.vv * u.dt;
          if (m === s.rc.length - 1) { path.push({ ...q, zone: zoneOf(u.vv) }); return; }
          const ll = P.inv(u.x, u.y);
          path.push({ t: Math.round(u.t * 1000), lat: ll.lat, lon: ll.lon, v: u.v, zone: zoneOf(u.vv), dense: true, vehicle: false, d, ele: null, spd: null });
        });
      });
    }
    const denseShare = steps.length ? steps.filter(s => s.dense).reduce((a, s) => a + s.dt, 0) / Math.max(1, t[n - 1] - t[0]) : 0;

    return {
      start: pts[0].t, end: pts[n - 1].t, duration: t[n - 1] - t[0], n,
      medianDt: median(dts), denseMedianDt: median(denseDts), denseShare,
      distance: total, movingTime: moving, avgMoving: moving > 0 ? total / moving : 0,
      maxV, maxAt, sprints, zoneTime, vehicleTime: vehTime, vehicleDist: vehDist, gapTime,
      pauses, splits, splitLen: L, elev, samples, path, rebuilt, vsteps: steps.map(s => !!s.drive),
      rawDistance: pts.reduce((a, p, i) => i ? a + hav(pts[i - 1], p) : 0, 0),
    };
  }

  // ---------- main resting place ----------
  function findHome(points) {
    if (!points.length) return null;
    const P = projector(points[0].lat, points[0].lon);
    const xy = points.map(P.fwd);
    const w = points.map((p, i) => i < points.length - 1 ? Math.min((points[i + 1].t - p.t) / 1000, 1800) : 60);
    const cell = 50, grid = new Map();
    xy.forEach((q, i) => { const k = Math.floor(q.x / cell) + ',' + Math.floor(q.y / cell); grid.set(k, (grid.get(k) || 0) + w[i]); });
    let best = null, bw = -1;
    for (const [k] of grid) {
      const [gx, gy] = k.split(',').map(Number); let s = 0;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) s += grid.get((gx + dx) + ',' + (gy + dy)) || 0;
      if (s > bw) { bw = s; best = { x: (gx + 0.5) * cell, y: (gy + 0.5) * cell }; }
    }
    for (let it = 0; it < 4; it++) {
      let X = 0, Y = 0, W = 0;
      xy.forEach((q, i) => { if (Math.hypot(q.x - best.x, q.y - best.y) <= CFG.homeR) { X += q.x * w[i]; Y += q.y * w[i]; W += w[i]; } });
      if (W) best = { x: X / W, y: Y / W };
    }
    const ll = P.inv(best.x, best.y);
    let W = 0, inW = 0;
    xy.forEach((q, i) => { W += w[i]; if (Math.hypot(q.x - best.x, q.y - best.y) <= CFG.homeR) inW += w[i]; });
    return { lat: ll.lat, lon: ll.lon, r: CFG.homeR, share: W ? inW / W : 0 };
  }

  // ---------- whole data set ----------
  function analyzeAll(points) {
    const pts = clean(points);
    const n = pts.length;
    if (n < 2) return { points: pts, home: null, blocks: [], activities: [] };
    const home = findHome(pts);
    const away = pts.map(p => hav(p, home) > CFG.homeR);
    const dt = i => (pts[i + 1].t - pts[i].t) / 1000;

    // dense sessions (index ranges)
    const ranges = [];
    for (let i = 0; i < n - 1;) {
      if (dt(i) <= CFG.denseDt) {
        let j = i; while (j < n - 1 && dt(j) <= CFG.denseDt) j++;
        if ((pts[j].t - pts[i].t) / 1000 >= CFG.minSessionDur && j - i + 1 >= CFG.minSessionPts) ranges.push({ a: i, b: j, live: true });
        i = j;
      } else i++;
    }
    const inLive = new Array(n).fill(false);
    ranges.forEach(r => { for (let k = r.a; k <= r.b; k++) inLive[k] = true; });

    // sparse excursions away from the resting place
    for (let i = 0; i < n;) {
      if (away[i] && !inLive[i]) {
        let j = i; while (j + 1 < n && away[j + 1]) j++;
        const far = Math.max(...pts.slice(i, j + 1).map(p => hav(p, home)));
        if (j > i || far > CFG.homeR * 2.5) ranges.push({ a: Math.max(0, i - 1), b: Math.min(n - 1, j + 1), live: false });
        i = j + 1;
      } else i++;
    }
    ranges.sort((x, y) => x.a - y.a);
    const merged = [];
    for (const r of ranges) {
      const last = merged[merged.length - 1];
      if (last && (r.a <= last.b || (pts[r.a].t - pts[last.b].t) / 1000 <= CFG.mergeGap)) { last.b = Math.max(last.b, r.b); last.live = last.live || r.live; }
      else merged.push({ ...r });
    }
    // Driving never belongs to an activity: cut each range wherever it was driven, and drop the
    // coarse pings right next to the car (they are often taken while still parking).
    const activities = [];
    const vehAt = new Array(n).fill(false); // step i → i+1 was driven
    const hasDense = (a, b) => { for (let k = a; k < b; k++) if (dt(k) <= CFG.denseDt) return true; return false; };
    // qBefore / qAfter: the piece borders a long silence while away from home. Nobody saw how the dog got there
    // or left, but it was not on foot, so for telling a real outing from a stop on the way it counts like a drive.
    const addRange = (a, b, live, carBefore, carAfter, depth, qBefore = false, qAfter = false) => {
      // A long silence (tracker off or out of reach) ends an activity: whatever comes after it is another one.
      for (let k = a; k < b; k++) if (dt(k) > CFG.gapDt) { addRange(a, k, live, carBefore, false, depth, qBefore, away[k]); addRange(k + 1, b, live, false, carAfter, depth, away[k + 1], qAfter); return; }
      const edges = (carBefore || qBefore) && (carAfter || qAfter);
      if (carBefore || carAfter) {
        const dense = hasDense(a, b);
        if (carBefore) { if (dense) while (a < b && dt(a) > CFG.denseDt) a++; else a++; }
        if (carAfter) { if (dense) while (b > a && dt(b - 1) > CFG.denseDt) b--; else b--; }
        if (b <= a) return;
      }
      if (b <= a) return;
      if (edges && (pts[b].t - pts[a].t) / 1000 < CFG.roadStop) return;
      const tr = analyzeTrack(pts.slice(a, b + 1));
      const cuts = []; tr.vsteps.forEach((v, k) => { if (v) cuts.push(a + k); });
      if (cuts.length && depth < 3) {
        let s = a, before = carBefore;
        for (const c of cuts) { vehAt[c] = true; addRange(s, c, live, before, true, depth + 1, s === a && qBefore, false); s = c + 1; before = true; }
        addRange(s, b, live, before, carAfter, depth + 1, s === a && qBefore, qAfter);
        return;
      }
      if (tr.distance < 30 && tr.movingTime < 60) return;
      if (edges && (tr.movingTime < CFG.roadMove || (tr.duration < CFG.roadShort && tr.distance < CFG.roadDist))) return;
      tr.live = live && hasDense(a, b); tr.idx = [a, b]; tr.afterCar = carBefore; tr.beforeCar = carAfter;
      activities.push(tr);
    };
    for (const r of merged) addRange(r.a, r.b, r.live, false, false, 0);
    activities.sort((x, y) => x.start - y.start);

    // timeline blocks
    const actAt = new Array(n).fill(null);
    activities.forEach(a => { a.samples.forEach((s, k) => { actAt[a.idx[0] + k] = { a, k }; }); });
    const blocks = [];
    for (let i = 0; i < n - 1; i++) {
      const d = dt(i);
      let state;
      if (d > CFG.gapDt) state = 'gap';
      else if (actAt[i] && actAt[i + 1] && actAt[i].a === actAt[i + 1].a && actAt[i + 1].a.live && d <= CFG.denseDt) {
        const z = actAt[i + 1].a.samples[actAt[i + 1].k].zone;
        state = z === -2 ? 'vehicle' : z > 0 ? 'move' : 'pause';
      } else if (actAt[i] && actAt[i + 1] && actAt[i].a === actAt[i + 1].a && !actAt[i].a.live) {
        const z = actAt[i + 1].a.samples[actAt[i + 1].k].zone;
        state = z === -2 ? 'vehicle' : 'away';
      } else if (vehAt[i]) state = 'vehicle';
      else state = away[i] || away[i + 1] ? 'away' : 'home';
      const t0 = pts[i].t, t1 = pts[i + 1].t, aw = state !== 'gap' && (away[i] || away[i + 1]);
      const last = blocks[blocks.length - 1];
      if (last && last.state === state && last.aw === aw && last.t1 === t0) last.t1 = t1; else blocks.push({ state, t0, t1, aw });
    }
    return { points: pts, home, blocks, activities, away };
  }

  // summary of a time window [t0, t1)
  function summarize(all, t0, t1) {
    const clip = b => Math.max(0, Math.min(b.t1, t1) - Math.max(b.t0, t0)) / 1000;
    const time = {};
    for (const b of all.blocks) {
      const c = clip(b);
      time[b.state] = (time[b.state] || 0) + c;
      if (b.aw || b.state === 'away' || b.state === 'vehicle') time.out = (time.out || 0) + c;
    }
    const acts = all.activities.filter(a => a.start >= t0 && a.start < t1);
    const pts = all.points.filter(p => p.t >= t0 && p.t < t1);
    return {
      t0, t1, time, activities: acts, points: pts,
      distance: acts.reduce((s, a) => s + a.distance, 0),
      movingTime: acts.reduce((s, a) => s + a.movingTime, 0),
      maxV: acts.reduce((s, a) => Math.max(s, a.maxV), 0),
      rawDistance: pts.reduce((s, p, i) => i ? s + hav(pts[i - 1], p) : 0, 0),
    };
  }

  // net cost of locomotion for dogs (Taylor, Heglund & Maloiy 1982): 10.7·M^-0.316 J/(kg·m)
  const kcal = (meters, kg) => kg > 0 ? 10.7 * Math.pow(kg, 0.684) * meters / 4184 : null;

  return { CFG, ZONES, parseGPX, clean, analyzeTrack, analyzeAll, summarize, findHome, hav, kcal, reconstruct };
})();
/* ENGINE END */
if (typeof module !== 'undefined') module.exports = Engine;
