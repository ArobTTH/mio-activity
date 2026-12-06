/* Mio 运动: iPhone-first PWA. Every byte of data stays on the device (IndexedDB). */
(() => {
'use strict';
const E = Engine;
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const root = $('#app');
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

// ---------- settings ----------
const KEY_S = 'mio.settings.v1';
const DEFAULTS = { name: 'Mio', weight: '', goalKm: 2, goalMin: 60, goalWalks: 2, tz: '', mapProvider: 'esri', gkey: '', base: 'map', hideA2HS: false, ghRepo: 'ArobTTH/mio-data', ghToken: '', lastSync: 0, placeLookup: true, speedUnit: 'kmh' };
const KEY_SHA = 'mio.sync.shas.v3'; // v3: fixes are stored with the collar's accuracy rating and their source, so every day is fetched once more
const ls = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};
let S = { ...DEFAULTS, ...(ls.get(KEY_S) || {}) };
const saveSettings = () => ls.set(KEY_S, S);

// ---------- storage (IndexedDB, falls back to memory) ----------
const DB = (() => {
  let db = null; const mem = new Map();
  // Safari can leave the first indexedDB.open() hanging after a cold start; poking indexedDB.databases() wakes it up.
  const wake = () => new Promise(res => {
    if (!window.indexedDB || !indexedDB.databases) return res();
    let done = false; const finish = () => { if (!done) { done = true; clearInterval(iv); res(); } };
    const poke = () => indexedDB.databases().then(finish, finish);
    const iv = setInterval(poke, 100); poke(); setTimeout(finish, 1500);
  });
  const tryOpen = ms => new Promise(res => {
    let settled = false; const fin = v => { if (!settled) { settled = true; res(v); } };
    setTimeout(() => fin('timeout'), ms);
    try {
      const r = indexedDB.open('mio-activity', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'id' });
      r.onsuccess = () => { if (settled) { r.result.close(); return; } db = r.result; fin('ok'); };
      r.onerror = () => fin('error');
      r.onblocked = () => fin('blocked');
    } catch { fin('error'); }
  });
  const open = async () => {
    if (!window.indexedDB) return 'none';
    await wake();
    let s = await tryOpen(4000);
    if (s === 'timeout') s = await tryOpen(6000);
    return s;
  };
  const run = (mode, fn) => new Promise((res, rej) => {
    const t = db.transaction('files', mode); const q = fn(t.objectStore('files'));
    t.oncomplete = () => res(q ? q.result : undefined); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
  return {
    open,
    ok: () => !!db,
    all: () => db ? run('readonly', st => st.getAll()) : Promise.resolve([...mem.values()]),
    put: rec => db ? run('readwrite', st => st.put(rec)) : (mem.set(rec.id, rec), Promise.resolve()),
    del: id => db ? run('readwrite', st => st.delete(id)) : (mem.delete(id), Promise.resolve()),
    clear: () => db ? run('readwrite', st => st.clear()) : (mem.clear(), Promise.resolve()),
  };
})();
const pack = pts => pts.map(p => [p.t, +p.lat.toFixed(6), +p.lon.toFixed(6), p.ele == null ? null : Math.round(p.ele * 10) / 10, p.spd, p.acc ?? null, p.src ?? null]);
const unpack = a => a.map(r => ({ t: r[0], lat: r[1], lon: r[2], ele: r[3], spd: r[4], acc: r[5] ?? null, src: r[6] ?? null }));

// ---------- time (tz offsets cached per hour; all "local" math uses UTC getters on shifted dates) ----------
const sysTz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } })();
const tz = () => S.tz || sysTz;
let offCache = new Map(), partsFmt = null;
function rawOffset(t) {
  if (!partsFmt) partsFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz(), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const o = {}; for (const p of partsFmt.formatToParts(t)) o[p.type] = p.value;
  return Date.UTC(+o.year, o.month - 1, +o.day, +o.hour % 24, +o.minute, +o.second) - Math.floor(t / 1000) * 1000;
}
function off(t) { const h = Math.floor(t / 3600e3); let o = offCache.get(h); if (o === undefined) { o = rawOffset(h * 3600e3); offCache.set(h, o); } return o; }
function resetTz() { offCache = new Map(); partsFmt = null; }
const LD = t => new Date(t + off(t));
const dayKey = t => LD(t).toISOString().slice(0, 10);
const hourOf = t => LD(t).getUTCHours();
function dayStart(key) { const [y, m, d] = key.split('-').map(Number); const g = Date.UTC(y, m - 1, d); let t = g - off(g); t = g - off(t); return t; }
const addDays = (key, n) => { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const keyDate = key => { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const todayKey = () => dayKey(Date.now());
const WD = '日一二三四五六';
const mdKey = key => { const d = keyDate(key); return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`; };
const wdKey = key => '周' + WD[keyDate(key).getUTCDay()];
const hm = t => { const d = LD(t); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); };
const hms = t => { const d = LD(t); return hm(t) + ':' + pad(d.getUTCSeconds()); };
const mondayOf = key => addDays(key, -((keyDate(key).getUTCDay() + 6) % 7));

// ---------- number formatting ----------
function durParts(s) {
  s = Math.max(0, Math.round(s));
  if (s < 60) return [[s, '秒']];
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
  if (h) return m ? [[h, '小时'], [m, '分']] : [[h, '小时']];
  return x ? [[m, '分'], [x, '秒']] : [[m, '分']];
}
const durHTML = s => durParts(s).map(([v, u]) => `${v}<span class="u">${u}</span>`).join('');
const durText = s => durParts(s).map(([v, u]) => v + u).join('');
const clock = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? `${h}:${pad(m)}:${pad(x)}` : `${m}:${pad(x)}`; };
const distParts = m => m < 1000 ? [String(Math.round(m)), 'm'] : [(m / 1000).toFixed(m < 10000 ? 2 : 1), 'km'];
const distHTML = m => { const [v, u] = distParts(m); return `${v}<span class="u">${u}</span>`; };
const distText = m => distParts(m).join(' ');
// speeds are m/s inside and shown in km/h or mph (设置 → 速度单位); distances stay metric
const SPK = () => S.speedUnit === 'mph' ? 2.236936 : 3.6;
const spU = () => S.speedUnit === 'mph' ? 'mph' : 'km/h';
const spd = v => (v * SPK()).toFixed(1);
const spdHTML = v => `${spd(v)}<span class="u">${spU()}</span>`;
const spdText = v => `${spd(v)} ${spU()}`;
const pace = v => { if (!(v > 0.05)) return '—'; const s = Math.round(1000 / v); return `${Math.floor(s / 60)}'${pad(s % 60)}"`; };
const ZC = ['var(--z0)', 'var(--z1)', 'var(--z2)', 'var(--z3)', 'var(--z4)'];
const zoneColor = z => z === -2 ? 'var(--veh)' : ZC[Math.max(0, z)] || ZC[0];
const zoneName = z => z === -2 ? '乘车' : z === -1 ? '无记录' : E.ZONES[Math.max(0, z)].name;
const niceMax = v => { const e = Math.pow(10, Math.floor(Math.log10(v || 1))); for (const s of [1, 2, 2.5, 5, 10]) if (s * e >= v) return s * e; return 10 * e; };
const bisect = (arr, t) => { let lo = 0, hi = arr.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (arr[m].t < t) lo = m; else hi = m; } return Math.abs(arr[lo].t - t) <= Math.abs(arr[hi].t - t) ? lo : hi; };
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const isDark = () => { const th = document.documentElement.dataset.theme; return th === 'dark' || (th !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches); };

// ---------- data ----------
const D = { files: [], synced: [], health: new Map(), names: [], places: new Map(), placeNames: new Map(), tags: [], uplaces: [], hidden: [], trash: [], demo: false, A: null, days: new Map(), acts: [], byId: new Map() };
const isWalk = a => a.distance >= 50 && a.vehicleTime < a.duration * 0.5;
const trk = a => a.path || a.samples;   // the rebuilt motion, second by second where there was live tracking

function analyze(points) {
  D.A = E.analyzeAll(points);
  D.A.all = D.A.activities; D.A.blocks0 = D.A.blocks;
  rebuild();
}
// Deleting an activity does not touch the fixes (they would come back with the next sync anyway): a note says
// "the activity at this time is not one", and everything is counted without it. The recycle bin lists the notes.
const hideOf = a => { let best = null, bo = 0; for (const r of D.hidden) { const o = Math.max(0, Math.min(a.end, r.t1) - Math.max(a.start, r.t0)); if (o > bo) { bo = o; best = r; } } return best && bo >= 0.5 * Math.max(1, Math.min(a.end - a.start, best.t1 - best.t0)) ? best : null; };
function rebuild() {
  const all = D.A.all || [];
  all.forEach(a => { a._hide = hideOf(a); });
  D.trash = all.filter(a => a._hide && !a._hide.gone).sort((a, b) => (b._hide.at || 0) - (a._hide.at || 0));
  D.A.activities = all.filter(a => !a._hide);
  // on the day's timeline a deleted activity is no longer movement, just time at home or away
  const gone = all.filter(a => a._hide);
  D.A.blocks = !gone.length ? D.A.blocks0 : (D.A.blocks0 || []).map(b => (b.state === 'move' || b.state === 'pause') && gone.some(a => b.t0 >= a.start && b.t1 <= a.end) ? { ...b, state: b.aw ? 'away' : 'home' } : b);
  D.acts = D.A.activities.slice().sort((a, b) => b.start - a.start);
  D.byId = new Map(D.acts.map(a => [String(a.start), a]));
  computeDays();
  recCache = null; achCache = null;
}
async function trashAct(a) { const rec = { id: 'hide:' + a.start, kind: 'hide', t0: a.start, t1: a.end, at: Date.now() }; await DB.put(rec); D.hidden.push(rec); rebuild(); }
async function restoreAct(a) { const r = a._hide; if (!r) return; await DB.del(r.id); D.hidden = D.hidden.filter(x => x !== r); rebuild(); }
async function purgeAct(a) { const r = a._hide; if (!r) return; r.gone = true; await DB.put(r); rebuild(); }
function emptyDay(key) { return { key, dist: 0, sec: 0, walks: [], acts: [], hourly: new Array(24).fill(0), cover: new Array(24).fill(0), live: new Array(24).fill(0), maxV: 0 }; }
function computeDays() {
  const days = new Map();
  const get = k => { let d = days.get(k); if (!d) days.set(k, d = emptyDay(k)); return d; };
  for (const p of D.A.points) { const L = LD(p.t); get(L.toISOString().slice(0, 10)).cover[L.getUTCHours()]++; }
  for (const a of D.A.activities) {
    const d0 = get(dayKey(a.start));
    d0.acts.push(a); if (isWalk(a)) d0.walks.push(a);
    d0.maxV = Math.max(d0.maxV, a.maxV);
    const s = a.samples;
    for (let i = 1; i < s.length; i++) {
      const q = s[i], p = s[i - 1];
      if (q.zone === -1) continue;
      const L = LD(p.t), d = get(L.toISOString().slice(0, 10)), h = L.getUTCHours(), dt = (q.t - p.t) / 1000;
      d.dist += q.d - p.d;
      if (!q.vehicle && q.zone > 0) { d.sec += dt; d.hourly[h] += dt; }
      if (a.live && q.dense) d.live[h] += dt;
    }
  }
  D.days = days;
}
const hasData = key => { const d = D.days.get(key); return (!!d && d.cover.some(x => x > 0)) || D.health.has(key); };
function tractiveOf(key) {
  const r = D.health.get(key), a = r && r.data && r.data.activity;
  if (!a || a.minutesActive == null) return null;
  const s = r.data.sleep || {};
  const hourly = Array.isArray(a.hourlyDistribution) && a.hourlyDistribution.length === 24 ? a.hourlyDistribution.map(x => +x || 0) : null;
  return { active: +a.minutesActive || 0, goal: +a.minutesGoal || null, hourly, night: s.minutesNightSleep, nap: s.minutesDaySleep, calm: s.minutesCalm, synced: Date.parse(r.data.activityDataSyncedAt) || r.fetched };
}
const actMin = d => { const t = tractiveOf(d.key); return t ? t.active : d.sec / 60; };
const dayOf = key => D.days.get(key) || emptyDay(key);
const fracs = d => [d.dist / 1000 / (+S.goalKm || 2), actMin(d) / (+S.goalMin || 60), d.walks.length / (+S.goalWalks || 2)];

async function loadData() {
  const all = await DB.all();
  const recs = all.filter(r => Array.isArray(r.pts) && r.pts.length);
  D.health = new Map(all.filter(r => r.kind === 'health').map(r => [r.day, r]));
  D.names = all.filter(r => r.kind === 'name' && r.name);
  D.places = new Map(all.filter(r => r.kind === 'place').map(r => [r.cell, r]));
  D.placeNames = new Map(all.filter(r => r.kind === 'placename').map(r => [r.key, { ...(r.name ? { name: r.name } : {}), ...(r.dog != null ? { dog: r.dog } : {}) }]));
  D.tags = all.filter(r => r.kind === 'tag');
  D.hidden = all.filter(r => r.kind === 'hide');
  D.uplaces = all.filter(r => r.kind === 'uplace' && r.name);
  D.files = recs.filter(r => r.kind !== 'sync').map(({ pts, ...m }) => m).sort((a, b) => a.first - b.first);
  D.synced = recs.filter(r => r.kind === 'sync').map(({ pts, ...m }) => m).sort((a, b) => a.first - b.first);
  if (!S.goalMinCustom) {
    const latest = [...D.health.values()].sort((a, b) => (b.fetched || 0) - (a.fetched || 0))[0];
    const g = latest && latest.data && latest.data.activity && +latest.data.activity.minutesGoal;
    if (g > 0 && g !== S.goalMin) { S.goalMin = g; saveSettings(); }
  }
  if (recs.length) { D.demo = false; analyze(recs.flatMap(r => unpack(r.pts))); }
  else { D.demo = true; analyze(demoPoints()); }
  setTimeout(resolvePlaces, 0);
}

// ---------- automatic sync from the private GitHub repo that GitHub Actions fills every hour ----------
const syncReady = () => !!(S.ghRepo && S.ghToken);
async function ghApi(path, opts = {}) {
  const r = await fetch('https://api.github.com' + path, { ...opts, cache: 'no-store', headers: { Authorization: 'Bearer ' + S.ghToken, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opts.headers || {}) } });
  const fail = (status, msg) => { const e = new Error(msg); e.status = status; throw e; };
  if (r.status === 401) fail(401, 'GitHub 令牌无效或已过期，请在设置里换一个');
  if (r.status === 403) fail(403, '令牌权限不够');
  if (r.status === 404) fail(404, '找不到数据仓库，检查仓库名，以及令牌是否选了 mio-data 这个仓库');
  if (r.status === 409) return null; // empty repository
  if (!r.ok && r.status !== 204) throw new Error('GitHub 返回错误 ' + r.status);
  return r.status === 204 ? null : r.json();
}
const b64text = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), c => c.charCodeAt(0)));
let syncing = false;
async function pullSync({ quiet = true } = {}) {
  if (!syncReady() || syncing) return null;
  syncing = true;
  try {
    const tree = await ghApi(`/repos/${S.ghRepo}/git/trees/HEAD?recursive=1`);
    const shas = ls.get(KEY_SHA) || {};
    const todo = ((tree && tree.tree) || []).filter(e => e.type === 'blob' && /^(days|health)\/\d{4}-\d{2}-\d{2}\.json$/.test(e.path) && shas[e.path] !== e.sha);
    let days = 0;
    for (let i = 0; i < todo.length; i += 4) {
      await Promise.all(todo.slice(i, i + 4).map(async e => {
        const blob = await ghApi(`/repos/${S.ghRepo}/git/blobs/${e.sha}`);
        const j = JSON.parse(b64text(blob.content));
        if (e.path.startsWith('days/')) {
          const pts = (j.points || []).filter(p => Array.isArray(p) && p.length >= 3).map(p => [p[0], p[1], p[2], p[3] ?? null, p[4] ?? null, p[5] ?? null, p[7] ?? null]);
          if (pts.length) { await DB.put({ id: 'sync:' + j.day, kind: 'sync', name: 'Tractive ' + j.day, added: Date.now(), count: pts.length, creator: 'Tractive 自动同步', first: pts[0][0], last: pts[pts.length - 1][0], pts }); days++; }
        } else {
          await DB.put({ id: 'health:' + j.day, kind: 'health', day: j.day, fetched: j.fetched, data: j.data });
        }
        shas[e.path] = e.sha;
      }));
    }
    ls.set(KEY_SHA, shas);
    S.lastSync = Date.now(); saveSettings();
    if (todo.length) { await loadData(); render(); }
    if (!quiet) toast(days ? `已同步 ${days} 天的新轨迹` : todo.length ? '已更新活动概览' : '已经是最新的了');
    return days;
  } catch (e) {
    const msg = e.status === 403 ? '令牌不能读取 mio-data，请给令牌加上 Contents: Read-only 权限' : e.message;
    if (!quiet || navigator.onLine) toast('同步失败：' + msg, 8000);
    return null;
  } finally { syncing = false; }
}
// Ask GitHub Actions to fetch from Tractive right now, wait for it, then pull.
// Only one at a time: extra taps while a run is going would start extra runs that fight over the same files.
let fetching = false;
async function syncNow() {
  if (!syncReady()) { location.hash = '#/settings'; toast('先在设置里填好数据仓库和令牌'); return; }
  if (fetching) { toast('正在从 Tractive 拉取，大约需要 1 分钟…', 120000); return; }
  fetching = true;
  try { return await syncRun(); } finally { fetching = false; }
}
async function syncRun() {
  const since = Date.now() - 5000;
  toast('正在请求同步…', 120000);
  try {
    await ghApi(`/repos/${S.ghRepo}/actions/workflows/sync.yml/dispatches`, { method: 'POST', body: JSON.stringify({ ref: 'main', inputs: { days: '2' } }) });
  } catch (e) {
    if (e.status !== 403) { toast('没法触发同步（' + e.message + '），先读取已有数据'); return pullSync({ quiet: false }); }
    const n = await pullSync({ quiet: true });
    if (n !== null) toast('已读取最新数据。想用「同步」按钮马上从 Tractive 拉取，需要把令牌的 Actions 权限改成 Read and write', 8000);
    return n;
  }
  toast('正在从 Tractive 拉取，大约需要 1 分钟…', 120000);
  for (let i = 0; i < 24; i++) {
    await new Promise(r => setTimeout(r, 6000));
    try {
      const runs = await ghApi(`/repos/${S.ghRepo}/actions/workflows/sync.yml/runs?event=workflow_dispatch&per_page=3`);
      const run = ((runs && runs.workflow_runs) || []).find(r => Date.parse(r.created_at) >= since);
      if (run && run.status === 'completed') {
        if (run.conclusion !== 'success') { toast('Tractive 同步没成功，请到 GitHub 的 Actions 页面看日志'); return; }
        return pullSync({ quiet: false });
      }
    } catch { /* keep waiting */ }
  }
  toast('同步还在进行，稍后再打开 App 就能看到');
}

// ---------- names: the user's own names first, otherwise place + what Mio did there ----------
const KINDS = ['撒欢', '跑步', '玩耍', '散步', '徒步'];
const PARKISH = { leisure: ['dog_park', 'park', 'garden', 'nature_reserve', 'recreation_ground', 'common'], boundary: ['national_park', 'protected_area'], landuse: ['recreation_ground'] };
const HOME_NEAR = 400; // m: activities centred this close to home are never looked up
// a custom name sticks to the activity whose time overlaps it most (activities can grow as new points sync)
const overlap = (a, r) => Math.max(0, Math.min(a.end, r.t1) - Math.max(a.start, r.t0));
function customRec(a) {
  let best = null, bo = 0;
  for (const r of D.names) { const o = overlap(a, r); if (o > bo) { bo = o; best = r; } }
  return best && bo >= 0.5 * Math.max(1, Math.min(a.end - a.start, best.t1 - best.t0)) ? best : null;
}
// shape of the track: centre point, how tightly it stays in one area, and fast bursts
function feats(a) {
  if (a._f) return a._f;
  const s = a.samples, n = s.length, kx = Math.cos(s[0].lat * Math.PI / 180) * 111320, ky = 110574;
  const w = s.map((p, i) => i < n - 1 ? Math.min(30, (s[i + 1].t - p.t) / 1000) : 0);
  let W = 0, X = 0, Y = 0;
  s.forEach((p, i) => { W += w[i]; X += w[i] * p.lon; Y += w[i] * p.lat; });
  W = W || 1; X /= W; Y /= W;
  let r2 = 0, mid = 0, md = Infinity;
  s.forEach((p, i) => { const d2 = ((p.lon - X) * kx) ** 2 + ((p.lat - Y) * ky) ** 2; r2 += w[i] * d2; if (d2 < md) { md = d2; mid = i; } });
  const rg = Math.sqrt(r2 / W);
  const bursts = (a.sprints || []).length; // ≥ 4 s faster than 10.8 km/h, see engine
  return (a._f = { mid: s[mid], rg, ratio: a.distance / Math.max(rg, 1), run: (a.zoneTime[3] + a.zoneTime[4]) / (a.movingTime || 1), bursts, perH: bursts / Math.max(a.duration / 3600, 0.05) });
}
const nearHome = a => !!(D.A && D.A.home) && E.hav(feats(a).mid, D.A.home) < HOME_NEAR;
const cellOf = p => p.lat.toFixed(3) + ',' + p.lon.toFixed(3);
function inPoly(geo, lon, lat) {
  let c = false;
  for (const poly of geo.type === 'Polygon' ? [geo.coordinates] : geo.coordinates) for (const ring of poly) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) c = !c;
    }
  }
  return c;
}
const inPlace = (rec, q) => rec.geo ? inPoly(rec.geo, q.lon, q.lat) : rec.bbox && rec.bbox.length === 4 && q.lat >= rec.bbox[0] && q.lat <= rec.bbox[1] && q.lon >= rec.bbox[2] && q.lon <= rec.bbox[3];
// ---------- places and marks ----------
// The place of an outing comes from one of three sources, in this order: a place you named yourself (it then
// covers later outings centred nearby), the map (OpenStreetMap), or nothing. On top of that an outing can be
// marked by hand: "this is a dog park" (a property of the place when there is one, otherwise of the outing)
// and "this was a hike".
const placeKey = rec => rec.oid ? 'area:' + rec.oid : (rec.bbox || []).map(x => (+x).toFixed(5)).join(',') || rec.cell;
const DOG_RE = /\s*(dog\s*park|狗公园)\s*$/i;
const covers = (rec, a) => !!rec.any || a.samples.filter(q => inPlace(rec, q)).length >= a.samples.length * 0.5;
const tagOf = a => { let best = null, bo = 0; for (const r of D.tags) { const o = overlap(a, r); if (o > bo) { bo = o; best = r; } } return best && bo >= 0.5 * Math.max(1, Math.min(a.end - a.start, best.t1 - best.t0)) ? best : null; };
const userPlaceOf = a => { const m = feats(a).mid; let best = null, bd = Infinity; for (const u of D.uplaces) { const d = E.hav(m, u); if (d <= u.r && d < bd) { bd = d; best = u; } } return best; };
function placeOf(a) {
  if (a._p !== undefined) return a._p;
  const tg = tagOf(a), up = userPlaceOf(a), rec = D.places.get(cellOf(feats(a).mid));
  let name = null, dog = false, o = {};
  if (up) { name = up.name; dog = up.dog != null ? !!up.dog : DOG_RE.test(up.name); o = { own: true, user: up }; }
  else if (rec && rec.ok && rec.name && covers(rec, a)) {
    const key = placeKey(rec), mine = D.placeNames.get(key) || {};   // your own name for it, and your word on whether it is a dog park, win
    name = mine.name || rec.name; dog = mine.dog != null ? !!mine.dog : rec.type === 'dog_park'; o = { key, own: !!mine.name, mapName: rec.name, unnamed: !!rec.unnamed };
  } else if (tg && tg.dog) { name = '狗公园'; dog = true; o = { bare: true }; }   // marked by hand, place unknown
  else if (!rec && !tg) return null;   // not looked up yet
  let p = null;
  if (name) { const base = name.replace(DOG_RE, '').trim(); p = { name, dog, ...o, short: dog ? '狗公园' : name.length <= 16 ? name : '公园', label: dog ? (base ? base + ' 狗公园' : '狗公园') : name }; }
  return (a._p = p);
}
function kindOf(a) {
  if ((tagOf(a) || {}).hike) return '徒步';
  if (!a.live) return null;
  const f = feats(a), p = placeOf(a);
  const lively = (f.bursts >= 3 && f.perH >= 6) || f.run >= 0.15;
  if ((p && p.dog) || (a.distance >= 300 && f.ratio >= 25)) return lively ? '撒欢' : '玩耍';
  if (f.run >= 0.35) return '跑步';
  return '散步';
}
const joinName = (where, kind) => where ? where + (/[A-Za-z0-9]$/.test(where) ? ' ' : '') + kind : kind;
const whereOf = a => { const p = placeOf(a); return p ? (p.dog ? p.label : p.short) : nearHome(a) ? '家附近' : ''; };
function autoName(a) {
  const k = kindOf(a), where = whereOf(a);
  if (!k) return where && where !== '家附近' ? '去' + where : '外出';
  return joinName(where, k);
}
const actName = a => { const r = customRec(a); return r ? r.name : autoName(a); };
function refreshNames() {
  root.querySelectorAll('[data-aname]').forEach(el => { const a = D.byId.get(el.dataset.aname); if (a) el.textContent = actName(a); });
  root.querySelectorAll('[data-aplace]').forEach(el => { const a = D.byId.get(el.dataset.aplace); if (a) el.innerHTML = placeLine(a); });
  root.querySelectorAll('[data-marks]').forEach(el => { const a = D.byId.get(el.dataset.marks); if (a) el.innerHTML = marksLine(a); });
  // the counts on the list of walks, and the list itself when it is filtered, depend on the places too
  const bar = root.querySelector('[data-wf="park"]');
  if (bar) { const n = D.acts.filter(x => placeOf(x)?.dog).length; if (walkFilter !== 'all' || String(n) !== bar.querySelector('small').textContent) { const y = scrollY; viewWalks(); scrollTo(0, y); } }
}
const placeLine = a => { const p = placeOf(a), named = p && !p.bare; return `<button type="button" class="placebtn" data-place-edit aria-label="地点">${IC.pin}<span>${esc(named ? p.name : nearHome(a) ? '家附近' : '标记地点')}</span>${IC.edit}</button>${named ? `<small>${p.own ? '你起的名字' : '© OpenStreetMap'}</small>` : ''}`; };
const marksLine = a => `<button type="button" class="mark" data-mark="dog" aria-pressed="${!!placeOf(a)?.dog}">${IC.paw}狗公园</button><button type="button" class="mark" data-mark="hike" aria-pressed="${!!(tagOf(a) || {}).hike}">${IC.flag}徒步</button>`;
const resetPlaces = () => { D.acts.forEach(x => { x._p = undefined; }); achCache = null; };
async function saveTag(a, patch) {
  const cur = tagOf(a), next = { ...(cur || { id: 'tag:' + a.start, kind: 'tag', t0: a.start, t1: a.end }), ...patch, at: Date.now() };
  if (cur) D.tags = D.tags.filter(r => r !== cur);
  if (next.dog || next.hike) { await DB.put(next); D.tags.push(next); } else if (cur) await DB.del(cur.id);
}
// your own name for a place the map knows, and whether you call it a dog park
async function savePlaceMeta(key, patch) {
  const o = { ...(D.placeNames.get(key) || {}), ...patch }; if (!o.name) delete o.name; if (o.dog == null) delete o.dog;
  if (o.name || o.dog != null) { await DB.put({ id: 'placename:' + key, kind: 'placename', key, ...o, at: Date.now() }); D.placeNames.set(key, o); }
  else { await DB.del('placename:' + key); D.placeNames.delete(key); }
}
async function toggleMark(a, which) {
  const p = placeOf(a);
  if (which === 'hike') await saveTag(a, { hike: !(tagOf(a) || {}).hike });
  else if (p && p.user) { p.user.dog = !p.dog; await DB.put(p.user); }      // a place of your own: the mark belongs to the place
  else if (p && p.key) await savePlaceMeta(p.key, { dog: !p.dog });          // a place from the map: likewise
  else await saveTag(a, { dog: !(p && p.dog) });                             // no place: the mark belongs to this outing
  resetPlaces();
}
// Name the place of an outing. For a place from the map the name replaces the map's everywhere; where the map
// knew nothing, the name becomes a place of your own, centred on this outing, that later outings nearby share.
function placeBox(a, done) {
  const p = placeOf(a), map = p && p.key ? p : null, up = p && p.user ? p.user : null, f = feats(a), r = Math.round(Math.max(150, Math.min(600, 2.5 * f.rg)) / 10) * 10;
  const d = document.createElement('dialog');
  d.className = 'namebox';
  d.innerHTML = `<form><h3 tabindex="-1" autofocus>这个地方叫什么</h3>
    <input id="plIn" maxlength="40" autocomplete="off" enterkeyhint="done" value="${esc(map || up ? p.name : '')}" placeholder="比如 Hermann Park" aria-label="地点名称">
    <p class="hint">${map ? `${p.unnamed ? '地图上这个狗公园没有名字，所以先用了所在的城市。' : `地图上的名字是「${esc(p.mapName)}」。`}这里填的名字会用在所有在这个地方的运动上，以后去也一样。`
      : up ? `这是你自己标的地点，中心 ${up.r} 米以内的运动都用这个名字。` : `地图没认出这是哪里。填上名字后，这次运动和以后在这附近（约 ${r} 米以内）的运动都会用它。`}是不是狗公园，在运动页上点「狗公园」来标。</p>
    <div class="bar">${map && p.own ? '<button type="button" class="btn secondary" data-v="auto">用地图上的</button>' : up ? '<button type="button" class="btn secondary" data-v="auto">删除这个地点</button>' : ''}<span style="flex:1"></span><button type="button" class="btn secondary" data-v="cancel">取消</button><button type="submit" class="btn">保存</button></div></form>`;
  document.body.appendChild(d);
  const inp = $('#plIn', d), close = () => { d.close(); d.remove(); };
  const save = async name => {
    if (map) await savePlaceMeta(p.key, { name: name && name !== p.mapName ? name : undefined });
    else if (up) { if (name) { up.name = name; up.at = Date.now(); await DB.put(up); } else { await DB.del(up.id); D.uplaces = D.uplaces.filter(u => u !== up); } }
    else if (name) { const rec = { id: 'uplace:' + Date.now(), kind: 'uplace', name, lat: +f.mid.lat.toFixed(6), lon: +f.mid.lon.toFixed(6), r, at: Date.now() }; if (p && p.dog) rec.dog = true; await DB.put(rec); D.uplaces.push(rec); }
    resetPlaces(); refreshNames(); if (done) done();
  };
  d.addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (!b) return; close(); if (b.dataset.v === 'auto') save('').then(() => toast(map ? '已换回地图上的名字' : '已删除这个地点')); });
  $('form', d).addEventListener('submit', e => { e.preventDefault(); const v = inp.value.trim().slice(0, 40); close(); if (v || map || up) save(v).then(() => toast(v ? '地点名字已保存' : map ? '已换回地图上的名字' : '已删除这个地点')); });
  d.addEventListener('cancel', () => d.remove());
  d.showModal();
}

// Park names come from OpenStreetMap, at most one request a second, and only for outings away from home.
// Answers are kept on the phone, so each place is asked once. First the centre of the outing is looked up
// (Nominatim). A big park is full of smaller things (car parks, a zoo, a playground) and that lookup answers
// with whichever is nearest; so when it has not named a park holding most of the outing, a second service
// (Overpass) is asked which named parks contain nine points spread along the outing.
const placeTried = new Set();
let placeBusy = false;
async function resolvePlaces() {
  if (placeBusy || D.demo || !S.placeLookup || !navigator.onLine) return;
  placeBusy = true;
  try {
    const todo = [];
    for (const a of D.acts) {
      if (todo.length >= 30) break;
      const f = feats(a), cell = cellOf(f.mid), rec = D.places.get(cell);
      // settled: an answer of this version (a miss is asked again after a month, a service that was down after a day), or an older one that fits
      const settled = rec && (rec.v === 3 ? (rec.ok && !rec.retry) || Date.now() - rec.at < (rec.retry ? 1 : 30) * 86400e3 : rec.ok && covers(rec, a));
      if (settled || placeTried.has(cell) || nearHome(a)) continue;
      placeTried.add(cell); todo.push([cell, f.mid, a]);
    }
    for (let i = 0; i < todo.length; i++) {
      if (i) await new Promise(r => setTimeout(r, 1100));
      const rec = await lookupPlace(...todo[i]);
      if (rec === 'stop') break;
      if (!rec) continue;
      D.places.set(rec.cell, rec);
      try { await DB.put(rec); } catch { /* cache only */ }
      resetPlaces();
      refreshNames();
    }
  } finally { placeBusy = false; }
}
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
async function enclosingPark(a) {
  const s = a.samples, P = Array.from({ length: 9 }, (_, i) => s[Math.floor((i + .5) / 9 * (s.length - 1))]);
  const q = '[out:json][timeout:15];' + P.map(p => `is_in(${p.lat.toFixed(5)},${p.lon.toFixed(5)})->.a;area.a[name][leisure~"^(park|dog_park|nature_reserve|garden|recreation_ground|common)$"];out tags;`).join('');
  for (const host of OVERPASS) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 20000);
    try {
      const r = await fetch(host, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctl.signal });
      if (!r.ok) continue;
      const n = new Map();
      for (const e of (await r.json()).elements || []) { const o = n.get(e.id) || { e, c: 0 }; o.c++; n.set(e.id, o); }
      // the park holding most of the points; of two that tie, a dog park (the smaller one, inside the other)
      const best = [...n.values()].sort((x, y) => y.c - x.c || (y.e.tags.leisure === 'dog_park') - (x.e.tags.leisure === 'dog_park'))[0];
      return best && best.c >= 5 ? { oid: best.e.id, name: best.e.tags.name, type: best.e.tags.leisure } : { none: true };
    } catch { /* try the next one */ } finally { clearTimeout(timer); }
  }
  return null;   // nobody answered
}
async function lookupPlace(cell, p, a) {
  const u = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${p.lat.toFixed(5)}&lon=${p.lon.toFixed(5)}&zoom=18&layer=poi&addressdetails=1&polygon_geojson=1&polygon_threshold=0.00005&accept-language=zh-CN,zh,en`;
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 15000);
  let j;
  try {
    const r = await fetch(u, { signal: ctl.signal });
    if (r.status === 429 || r.status === 403) return 'stop';
    if (!r.ok) return null;
    j = await r.json();
  } catch { return null; } finally { clearTimeout(timer); }
  let rec = { id: 'place:' + cell, kind: 'place', cell, at: Date.now(), ok: false, v: 3 };
  // A dog park the map has no name for still counts as one: it is called after its town (or street).
  const ad = (j && j.address) || {}, dog = !!j && j.category === 'leisure' && j.type === 'dog_park';
  const near = ad.city || ad.town || ad.village || ad.suburb || ad.neighbourhood || ad.road || '';
  if (j && (j.name || dog) && PARKISH[j.category] && PARKISH[j.category].includes(j.type)) {
    Object.assign(rec, { ok: true, name: j.name || (near ? near + ' 狗公园' : '狗公园'), unnamed: !j.name, cat: j.category, type: j.type, bbox: (j.boundingbox || []).map(Number) });
    const g = j.geojson;
    if (g && (g.type === 'Polygon' || g.type === 'MultiPolygon') && JSON.stringify(g.coordinates).length < 300000) rec.geo = g;
  }
  if (!(rec.ok && covers(rec, a))) {
    const park = await enclosingPark(a);
    if (park && park.oid) rec = { id: rec.id, kind: 'place', cell, at: Date.now(), ok: true, v: 3, name: park.name, cat: 'leisure', type: park.type, oid: park.oid, any: true };
    else if (!park) rec.retry = true;
  }
  return rec;
}

// rename sheet: free text plus one-tap suggestions
function renameBox(a) {
  const cur = customRec(a), auto = autoName(a), p = placeOf(a), where = whereOf(a), k = kindOf(a);
  const sugg = [auto, ...(k ? KINDS.map(x => joinName(where, x)) : [])];
  if (p && p.label !== p.short) sugg.push(joinName(p.short, k || '散步'));
  D.names.slice().sort((x, y) => (y.at || 0) - (x.at || 0)).forEach(r => sugg.push(r.name));
  const chips = [...new Set(sugg.filter(Boolean))].slice(0, 9);
  const d = document.createElement('dialog');
  d.className = 'namebox';
  d.innerHTML = `<form><h3 tabindex="-1" autofocus>给这次运动起个名字</h3>
    <input id="nmIn" maxlength="30" autocomplete="off" enterkeyhint="done" value="${esc(cur ? cur.name : auto)}" aria-label="运动名称">
    <div class="chips">${chips.map(c => `<button type="button" class="chip" data-chip="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    <p class="hint">${p ? `识别到的地点：${esc(p.name)}。地点的名字可以在运动页点地点那一行改。` : ''}自动名称按地点和 ${esc(S.name)} 的动作来起：一直快跑、冲刺多叫撒欢，在小范围里慢慢转叫玩耍。</p>
    <div class="bar">${cur ? '<button type="button" class="btn secondary" data-v="auto">用自动名称</button>' : ''}<span style="flex:1"></span><button type="button" class="btn secondary" data-v="cancel">取消</button><button type="submit" class="btn">保存</button></div></form>`;
  document.body.appendChild(d);
  const inp = $('#nmIn', d);
  const close = () => { d.close(); d.remove(); };
  const save = async name => {
    for (const r of D.names.filter(r => overlap(a, r) > 0)) { await DB.del(r.id); }
    D.names = D.names.filter(r => overlap(a, r) <= 0);
    if (name && name !== auto) {
      const rec = { id: 'name:' + a.start, kind: 'name', t0: a.start, t1: a.end, name, at: Date.now() };
      await DB.put(rec); D.names.push(rec);
    }
    refreshNames();
  };
  d.addEventListener('click', e => {
    const c = e.target.closest('[data-chip]'); if (c) { inp.value = c.dataset.chip; return; }
    const b = e.target.closest('[data-v]'); if (!b) return;
    close(); if (b.dataset.v === 'auto') save('').then(() => toast('已换回自动名称'));
  });
  $('form', d).addEventListener('submit', e => { e.preventDefault(); const v = inp.value.trim().slice(0, 30); close(); save(v); });
  d.addEventListener('cancel', () => d.remove());
  d.showModal();
}

// ---------- icons ----------
const IC = {
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
  right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>',
  up: '<svg viewBox="0 0 12 12"><path d="M6 1.5 11 9H1z" fill="currentColor"/></svg>',
  down: '<svg viewBox="0 0 12 12"><path d="M6 10.5 1 3h10z" fill="currentColor"/></svg>',
  flat: '<svg viewBox="0 0 12 12"><rect x="1" y="5" width="10" height="2" rx="1" fill="currentColor"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.5h6.4a1.5 1.5 0 0 0 1.5-1.5l.8-12M10 11v6M14 11v6"/></svg>',
  trophy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M7 6H4.5v1.5A3.5 3.5 0 0 0 8 11M17 6h2.5v1.5A3.5 3.5 0 0 1 16 11M12 14v3.5M8.5 20.5h7M9.5 17.5h5"/></svg>',
  bolt: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.5 2 5 13.5h6L10 22l9-12h-6.2z"/></svg>',
  run: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 9h5M1.5 13h4.5M3.5 17h4"/><circle cx="16" cy="5" r="2"/><path d="M9 20l3.5-4 3 2 2.5-6-3.5-2.5-4 1.5-1.5 3M15.5 12.5l3 2.5h3"/></svg>',
  route: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="18" r="2.4"/><circle cx="18" cy="6" r="2.4"/><path d="M8.4 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.6"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M14.5 3.2a8.8 8.8 0 1 0 6.3 13.4A7.3 7.3 0 0 1 14.5 3.2z"/></svg>',
  cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M8.5 15l2.2 2 4.8-4.5" stroke-linejoin="round"/></svg>',
  flag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 21V4"/><path d="M6 4h11l-2.5 4L17 12H6" fill="currentColor"/></svg>',
  paw: '<svg viewBox="0 0 26 26" fill="currentColor" aria-hidden="true"><ellipse cx="7" cy="10.5" rx="2.3" ry="3"/><ellipse cx="11.2" cy="6.6" rx="2.3" ry="3.1"/><ellipse cx="16.2" cy="6.8" rx="2.3" ry="3.1"/><ellipse cx="20" cy="11" rx="2.2" ry="2.9"/><path d="M13.6 12.2c-3.2 0-6.4 4.1-6.4 6.8 0 2.1 1.7 3.2 3.5 3.2 1.3 0 2-.6 3-.6s1.7.6 3 .6c1.8 0 3.5-1.1 3.5-3.2 0-2.7-3.2-6.8-6.6-6.8z"/></svg>',
  flame: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12.5 2.5c.6 3.2-1.4 4.9-3 6.6-1.5 1.6-2.8 3.3-2.8 5.9A5.4 5.4 0 0 0 12 20.5a5.6 5.6 0 0 0 5.6-5.6c0-2.3-1-3.8-2-5.1-.3 1.4-1 2.3-2 2.6.8-2.9.4-6.4-1.1-9.9z"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/></svg>',
};

// ---------- rings ----------
function ringsSVG(fs, size, stroke, gap, cls = '', colors = ['var(--r-dist)', 'var(--r-min)', 'var(--r-walk)']) {
  const c = size / 2; let r = c - stroke / 2, out = '';
  fs.forEach((f, i) => {
    const C = 2 * Math.PI * r, ff = Math.max(0, Math.min(1, f || 0));
    out += `<circle cx="${c}" cy="${c}" r="${r}" fill="none" style="stroke:${colors[i]}" stroke-opacity=".18" stroke-width="${stroke}"/>`;
    if (ff > 0.004) out += `<circle cx="${c}" cy="${c}" r="${r}" fill="none" style="stroke:${colors[i]}" stroke-width="${stroke}" stroke-linecap="round" stroke-dasharray="${(C * ff).toFixed(2)} ${C.toFixed(2)}" transform="rotate(-90 ${c} ${c})"/>`;
    r -= stroke + gap;
  });
  return `<svg class="${cls}" viewBox="0 0 ${size} ${size}" aria-hidden="true">${out}</svg>`;
}

// ---------- router ----------
function route() { const p = location.hash.replace(/^#\/?/, '').split('/'); return { view: p[0] || 'today', arg: p[1] ? decodeURIComponent(p[1]) : null }; }
let cleanup = [];
function render() {
  cleanup.forEach(f => { try { f(); } catch { /* ignore */ } }); cleanup = [];
  hideTip();
  const r = route();
  const tab = r.view === 'walk' || r.view === 'trash' ? 'walks' : r.view;
  document.querySelectorAll('.tabs a').forEach(a => { if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  if (r.view === 'history') return viewHistory(r.arg);
  if (r.view === 'walks') return viewWalks();
  if (r.view === 'walk') return viewWalk(r.arg);
  if (r.view === 'trash') return viewTrash();
  if (r.view === 'records') { viewRecords(); setTimeout(() => { if (route().view === 'records') achCelebrate(true); }, 450); return; }
  if (r.view === 'settings') return viewSettings();
  viewToday(r.arg);
  if (!r.arg) setTimeout(() => { const q = route(); if (q.view !== 'records' && q.view !== 'settings' && q.view !== 'walk' && q.view !== 'walks' && q.view !== 'history' && !q.arg) achCelebrate(false); }, 450);
}
let navCount = 0;
addEventListener('hashchange', () => { navCount++; render(); scrollTo(0, 0); });

function head(eyebrow, title, actions = '') {
  return `<header class="head"><div style="min-width:0"><div class="eyebrow">${esc(eyebrow)}</div><h1>${esc(title)}</h1></div><div class="acts">${actions}</div></header>`;
}
const importBtnHTML = `<button class="icon-btn" type="button" data-do="import" aria-label="导入 GPX">${IC.plus}</button>`;
const syncBtnHTML = `<button class="icon-btn" type="button" data-do="sync" aria-label="立即同步"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 0 0-14.6-4.5M4 4v3h3M4 13a8 8 0 0 0 14.6 4.5M20 20v-3h-3"/></svg></button>`;
const importBtnFn = () => syncReady() ? syncBtnHTML : importBtnHTML;
function banners() {
  let h = '';
  if (D.demo) h += syncReady()
    ? `<div class="banner"><span>这是示例数据。自动同步还没拿到 ${esc(S.name)} 的数据。</span><button class="btn" type="button" data-do="sync">同步</button></div>`
    : `<div class="banner"><span>这是示例数据。设置自动同步，或导入 ${esc(S.name)} 的 GPX 后会自动替换。</span><button class="btn" type="button" data-go="#/settings">设置</button></div>`;
  if (isIOS && !standalone && !S.hideA2HS) h += `<div class="banner"><span>点 Safari 底部的分享按钮，选「添加到主屏幕」，就能像 App 一样全屏打开。</span><button class="btn secondary" type="button" data-do="hideA2HS">知道了</button></div>`;
  return h;
}

// ---------- view: today ----------
function viewToday(arg) {
  const tk = todayKey();
  const key = arg && /^\d{4}-\d{2}-\d{2}$/.test(arg) ? arg : tk;
  const d = dayOf(key), f = fracs(d), tr = tractiveOf(key);
  const title = key === tk ? '今天' : key === addDays(tk, -1) ? '昨天' : mdKey(key);
  const eyebrow = key === tk || key === addDays(tk, -1) ? `${mdKey(key)} ${wdKey(key)}` : wdKey(key);
  const nav = `<button class="icon-btn" type="button" data-go="#/today/${addDays(key, -1)}" aria-label="前一天">${IC.left}</button><button class="icon-btn" type="button" data-go="#/today/${addDays(key, 1)}" aria-label="后一天" ${key >= tk ? 'disabled' : ''}>${IC.right}</button>${importBtnFn()}`;
  // week strip
  const mon = mondayOf(key);
  let week = '<nav class="week" aria-label="本周">';
  for (let i = 0; i < 7; i++) {
    const k = addDays(mon, i), dd = dayOf(k), future = k > tk;
    week += `<button type="button" data-go="#/today/${k}" ${k === key ? 'aria-current="date"' : ''} class="${k === tk ? 'today' : ''}" ${future ? 'disabled' : ''} aria-label="${mdKey(k)}"><b>${WD[(i + 1) % 7]}</b>${hasData(k) ? ringsSVG(fracs(dd), 34, 4, 1) : `<span class="nod" style="width:34px;height:34px"></span>`}</button>`;
  }
  week += '</nav>';
  const g = { km: +S.goalKm || 2, min: +S.goalMin || 60, w: +S.goalWalks || 2 };
  const metric = (i, label, val, goal) => `<div class="metric"><div class="k"><i style="background:${['var(--r-dist)', 'var(--r-min)', 'var(--r-walk)'][i]}"></i>${label} ${Math.round(f[i] * 100)}%</div><div class="v">${val}<small>/ ${goal}</small></div></div>`;
  const ringsCard = `<section class="card" aria-label="今日目标"><div class="summary">${ringsSVG(f, 172, 20, 3, 'rings')}<div class="metrics">
      ${metric(0, '距离', (d.dist / 1000).toFixed(2), g.km + ' km')}
      ${metric(1, '活动', Math.round(actMin(d)), g.min + ' 分钟')}
      ${metric(2, '散步', d.walks.length, g.w + ' 次')}
    </div></div>${tr ? `<p class="hint" style="margin:12px 0 0">活动分钟来自 Tractive 项圈传感器，更新于 ${hm(tr.synced)}</p>` : hasData(key) ? '' : `<p class="hint" style="margin:12px 0 0">这一天还没有数据。</p>`}</section>`;
  // stats
  const [t0, t1] = [dayStart(key), dayStart(addDays(key, 1))];
  const sum = hasData(key) ? E.summarize(D.A, t0, t1) : null;
  const kc = E.kcal(d.dist, +S.weight);
  const coverH = d.cover.filter(x => x > 0).length;
  const stats = `<section class="card"><div class="stats">
      <div><div class="l">活动消耗</div><div class="v">${kc != null ? `≈${Math.round(kc)}<span class="u">千卡</span>` : '—'}</div><div class="s">${kc != null ? `按 ${S.weight} kg 估算` : `<button type="button" data-go="#/settings">填写体重</button>后显示`}</div></div>
      <div><div class="l">最高速度</div><div class="v">${spdHTML(d.maxV)}</div><div class="s">运动记录里的最快时刻</div></div>
      <div><div class="l">外出</div><div class="v">${durHTML(sum ? sum.time.out || 0 : 0)}</div><div class="s">离开常待地点 100 m 以外</div></div>
      <div><div class="l">有定位的时段</div><div class="v">${coverH}<span class="u">/ 24 小时</span></div><div class="s">${coverH < 20 && hasData(key) ? '追踪器省电或没信号时不记录' : '&nbsp;'}</div></div>
    </div></section>`;
  const walks = d.acts.slice().sort((a, b) => a.start - b.start);
  root.innerHTML = banners() + head(eyebrow, title, nav) + week + ringsCard +
    `<section class="card"><h2>活动时间分布</h2><p class="hint">${tr && tr.hourly ? '每小时的活动分钟，来自 Tractive 项圈传感器' : '每小时检测到移动的分钟数，来自 GPS'}；下方色条是定位记录的情况</p><div class="chart" id="hourly"></div><div class="readout" id="hourlyRO">&nbsp;</div>
      <div class="legend"><span><i style="background:var(--r-min)"></i>活动</span><span><i style="background:var(--line-2)"></i>有定位</span><span><i style="background:var(--z2)"></i>LIVE 追踪</span><span><i class="hatch"></i>没有定位</span></div></section>` +
    (tr && (tr.night != null || tr.nap != null) ? `<section class="card"><h2>睡眠与休息</h2><p class="hint">来自 Tractive 项圈传感器</p><div class="stats">
      <div><div class="l">夜间睡眠</div><div class="v">${tr.night != null ? durHTML(tr.night * 60) : '—'}</div></div>
      <div><div class="l">白天小睡</div><div class="v">${tr.nap != null ? durHTML(tr.nap * 60) : '—'}</div></div>
      <div><div class="l">安静休息</div><div class="v">${tr.calm != null ? durHTML(tr.calm * 60) : '—'}</div></div>
      <div><div class="l">Tractive 建议活动</div><div class="v">${tr.goal ? tr.goal + '<span class="u">分钟/天</span>' : '—'}</div></div>
    </div></section>` : '') +
    `<h2 class="sec-title">运动记录<small>${walks.length ? `${walks.length} 次 · ${distText(walks.reduce((s, a) => s + a.distance, 0))}` : ''}</small></h2>` +
    (walks.length ? `<div class="list">${walks.map(walkRow).join('')}</div>` : `<div class="card empty">${hasData(key) ? `<b>这天没有识别到运动。</b>Tractive 平时约 10 分钟才定位一次，看不出走动细节。遛 ${esc(S.name)} 时在 Tractive 里打开 <b>LIVE</b>，这里就能算出距离、速度和分段。` : '这天没有数据。'}</div>`) +
    `<h2 class="sec-title">更多</h2>` + stats;
  drawHourly(d);
}
function walkRow(a) {
  return `<button class="walk" type="button" data-go="#/walk/${a.start}">${thumb(a)}<div style="min-width:0"><div class="n" data-aname="${a.start}">${esc(actName(a))}</div><div class="w">${esc(mdKey(dayKey(a.start)))} ${hm(a.start)}–${hm(a.end)}${a.live ? ' · LIVE' : ''}</div><div class="m">${distHTML(a.distance)}${durHTML(a.movingTime)}</div></div>${IC.chev}</button>`;
}
function thumb(a) {
  const s = a.samples, k = Math.cos(s[0].lat * Math.PI / 180);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  const xy = s.map(p => { const x = p.lon * k, y = -p.lat; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); return [x, y]; });
  const sc = 40 / Math.max(x1 - x0, y1 - y0, 1e-7), ox = 26 - (x1 + x0) / 2 * sc, oy = 26 - (y1 + y0) / 2 * sc;
  const step = Math.max(1, Math.floor(xy.length / 150));
  const d = xy.filter((_, i) => i % step === 0 || i === xy.length - 1).map(([x, y], i) => `${i ? 'L' : 'M'}${(x * sc + ox).toFixed(1)} ${(y * sc + oy).toFixed(1)}`).join('');
  return `<svg class="thumb" viewBox="0 0 52 52" aria-hidden="true"><path d="${d}" fill="none" style="stroke:var(--r-walk)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${(xy[0][0] * sc + ox).toFixed(1)}" cy="${(xy[0][1] * sc + oy).toFixed(1)}" r="3" style="fill:var(--accent)"/></svg>`;
}

function drawHourly(d) {
  const el = $('#hourly'); if (!el) return;
  const W = Math.max(280, el.clientWidth), H = 150, pl = 28, pr = 4, pt = 8, ch = 96, sy = pt + ch + 22;
  const tq = tractiveOf(d.key);
  const mins = tq && tq.hourly ? tq.hourly : d.hourly.map(s => s / 60);
  const vmax = Math.max(10, niceMax(Math.max(...mins)));
  const bw = (W - pl - pr) / 24, w = Math.min(10, bw - 3);
  const Y = v => pt + ch - v / vmax * ch;
  let g = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="每小时运动分钟"><defs><pattern id="hh" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="1.6" height="5" style="fill:var(--gap)"/></pattern></defs><g class="axis">`;
  [0, vmax / 2, vmax].forEach((v, i) => { const y = Y(v); g += `<line x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}" class="${i ? 'gridl' : 'basel'}"/><text x="${pl - 5}" y="${y + 4}" text-anchor="end">${Math.round(v)}</text>`; });
  [0, 6, 12, 18].forEach(h => { g += `<text x="${pl + bw * h + 1}" y="${sy + 22}" text-anchor="start">${pad(h)}:00</text>`; });
  g += `</g>`;
  mins.forEach((m, h) => {
    if (m <= 0) return;
    const x = pl + bw * h + (bw - w) / 2, y = Y(m), hh = Y(0) - y, r = Math.min(3, hh, w / 2);
    g += `<path d="M${x} ${Y(0)}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${Y(0)}Z" style="fill:var(--r-min)"/>`;
  });
  for (let h = 0; h < 24; h++) {
    const x = pl + bw * h + 0.5, ww = bw - 1;
    const fill = d.live[h] > 0 ? 'var(--z2)' : d.cover[h] > 0 ? 'var(--line-2)' : 'url(#hh)';
    g += `<rect x="${x.toFixed(1)}" y="${sy}" width="${ww.toFixed(1)}" height="8" rx="2" style="fill:${fill}"/>`;
  }
  g += `<rect id="hHit" x="${pl}" y="0" width="${W - pl - pr}" height="${H}" fill="transparent"/></svg>`;
  el.innerHTML = g;
  const ro = $('#hourlyRO');
  const at = ev => { const r = el.firstChild.getBoundingClientRect(); const h = Math.max(0, Math.min(23, Math.floor(((ev.clientX - r.left) / r.width * W - pl) / bw))); return h; };
  const show = ev => {
    const h = at(ev), m = mins[h];
    ro.innerHTML = `<b>${pad(h)}:00–${pad((h + 1) % 24)}:00</b>　活动 ${m >= 1 ? Math.round(m) + ' 分钟' : m > 0 ? '不到 1 分钟' : '0'}${d.live[h] > 0 ? ' · 有 LIVE 记录' : d.cover[h] ? '' : ' · 没有定位'}`;
  };
  const hit = $('#hHit', el);
  hit.addEventListener('pointermove', show); hit.addEventListener('pointerdown', show);
  hit.addEventListener('pointerleave', () => { ro.innerHTML = '&nbsp;'; });
}

// ---------- view: history ----------
let histMetric = 'min';
function viewHistory(arg) {
  const tk = todayKey();
  const month = arg && /^\d{4}-\d{2}$/.test(arg) ? arg : tk.slice(0, 7);
  // trends: last 7 days vs the 28 days before
  const win = (from, n) => { let dist = 0, sec = 0, walks = 0, wd = 0, wsec = 0, nd = 0; for (let i = 0; i < n; i++) { const k = addDays(from, -i); if (!hasData(k)) continue; const d = dayOf(k); nd++; dist += d.dist; sec += actMin(d) * 60; walks += d.walks.length; for (const a of d.walks) { wd += a.distance; wsec += a.movingTime; } } return { nd, dist: nd ? dist / nd : 0, sec: nd ? sec / nd : 0, walks: nd ? walks / nd : 0, v: wsec ? wd / wsec : 0 }; };
  const cur = win(tk, 7), prev = win(addDays(tk, -7), 28);
  let trends;
  if (cur.nd >= 3 && prev.nd >= 7) {
    const row = (l, v, unit, a, b, fmt) => {
      const ch = b > 0 ? (a - b) / b : 0, dir = Math.abs(ch) < 0.05 ? 'flat' : ch > 0 ? 'up' : 'down';
      const txt = dir === 'flat' ? '和前 4 周差不多' : `比前 4 周${ch > 0 ? '多' : '少'} ${Math.round(Math.abs(ch) * 100)}%（前 4 周平均 ${fmt(b)}）`;
      return `<div class="trend"><div class="l">${l}</div><div class="v">${v}<small>${unit}</small></div><div class="d">${IC[dir]}${txt}</div></div>`;
    };
    trends = `<section class="card"><h2>趋势</h2><p class="hint">最近 7 天的日均，和之前 4 周相比</p>
      ${row('每天距离', (cur.dist / 1000).toFixed(2), 'km', cur.dist, prev.dist, v => (v / 1000).toFixed(2) + ' km')}
      ${row('每天活动', Math.round(cur.sec / 60), '分钟', cur.sec, prev.sec, v => Math.round(v / 60) + ' 分钟')}
      ${row('每天散步', cur.walks.toFixed(1), '次', cur.walks, prev.walks, v => v.toFixed(1) + ' 次')}
      ${row('散步速度', spd(cur.v), spU(), cur.v, prev.v, spdText)}</section>`;
  } else {
    const n = [...D.days.keys()].filter(hasData).length;
    trends = `<section class="card"><h2>趋势</h2><p class="hint" style="margin-bottom:0">已有 ${n} 天的数据。最近 7 天里至少有 3 天、之前 4 周里至少有 7 天有数据时，这里会显示变化趋势。</p></section>`;
  }
  // calendar
  const [y, m] = month.split('-').map(Number);
  const first = `${month}-01`, nDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (keyDate(first).getUTCDay() + 6) % 7;
  const prevM = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7), nextM = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
  let cal = '<div class="cal">' + '一二三四五六日'.split('').map(c => `<div class="dow">${c}</div>`).join('') + '<div></div>'.repeat(lead);
  for (let i = 1; i <= nDays; i++) {
    const k = `${month}-${pad(i)}`, fut = k > tk;
    cal += `<button type="button" data-go="#/today/${k}" class="${k === tk ? 'today' : ''}" ${fut ? 'disabled' : ''} aria-label="${mdKey(k)}"><span>${i}</span>${hasData(k) ? ringsSVG(fracs(dayOf(k)), 32, 4, 1) : (fut ? '<span style="height:32px"></span>' : '<span class="nod"></span>')}</button>`;
  }
  cal += '</div>';
  const seg = `<div class="seg" role="group" aria-label="指标">${[['dist', '距离'], ['min', '活动'], ['walks', '散步']].map(([k, l]) => `<button type="button" data-metric="${k}" aria-pressed="${histMetric === k}">${l}</button>`).join('')}</div>`;
  root.innerHTML = banners() + head(`${S.name} 的记录`, '历史', importBtnFn()) + trends +
    `<section class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px"><h2>最近 30 天</h2>${seg}</div><div class="chart" id="d30"></div><div class="readout" id="d30RO">&nbsp;</div></section>` +
    `<section class="card"><div class="cal-head"><button class="icon-btn" type="button" data-go="#/history/${prevM}" aria-label="上个月">${IC.left}</button><h2>${y} 年 ${m} 月</h2><button class="icon-btn" type="button" data-go="#/history/${nextM}" aria-label="下个月" ${nextM > tk.slice(0, 7) ? 'disabled' : ''}>${IC.right}</button></div>${cal}</section>`;
  drawDays30();
  root.querySelectorAll('[data-metric]').forEach(b => b.addEventListener('click', () => { histMetric = b.dataset.metric; root.querySelectorAll('[data-metric]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); drawDays30(); }));
}
function drawDays30() {
  const el = $('#d30'); if (!el) return;
  const tk = todayKey();
  const M = { dist: { v: d => d.dist / 1000, goal: +S.goalKm || 2, f: v => v.toFixed(2) + ' km', c: 'var(--r-dist)' }, min: { v: d => actMin(d), goal: +S.goalMin || 60, f: v => Math.round(v) + ' 分钟', c: 'var(--r-min)' }, walks: { v: d => d.walks.length, goal: +S.goalWalks || 2, f: v => v + ' 次', c: 'var(--r-walk)' } }[histMetric];
  const rows = []; for (let i = 29; i >= 0; i--) { const k = addDays(tk, -i); rows.push({ k, has: hasData(k), v: hasData(k) ? M.v(dayOf(k)) : 0 }); }
  const W = Math.max(280, el.clientWidth), H = 160, pl = 30, pr = 30, pt = 10, pb = 22;
  const vmax = niceMax(Math.max(M.goal * 1.15, ...rows.map(r => r.v)));
  const bw = (W - pl - pr) / 30, w = Math.min(10, bw - 2);
  const Y = v => pt + (1 - v / vmax) * (H - pt - pb);
  let g = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="最近 30 天"><g class="axis">`;
  [0, vmax / 2, vmax].forEach((v, i) => { const y = Y(v); g += `<line x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}" class="${i ? 'gridl' : 'basel'}"/><text x="${pl - 5}" y="${y + 4}" text-anchor="end">${+v.toFixed(2)}</text>`; });
  [29, 15, 0].forEach(i => { const r = rows[29 - i]; g += `<text x="${pl + bw * (29 - i) + bw / 2}" y="${H - 5}" text-anchor="middle">${i === 0 ? '今天' : mdKey(r.k).replace('月', '/').replace('日', '')}</text>`; });
  g += `</g>`;
  rows.forEach((r, i) => {
    const x = pl + bw * i + (bw - w) / 2;
    if (!r.has) { g += `<circle cx="${x + w / 2}" cy="${Y(0) - 3}" r="1.5" style="fill:var(--line-2)"/>`; return; }
    if (r.v <= 0) return;
    const y = Y(r.v), hh = Y(0) - y, rr = Math.min(3, hh, w / 2);
    g += `<path d="M${x} ${Y(0)}V${y + rr}Q${x} ${y} ${x + rr} ${y}H${x + w - rr}Q${x + w} ${y} ${x + w} ${y + rr}V${Y(0)}Z" style="fill:${M.c};${r.v >= M.goal ? '' : 'fill-opacity:.55'}"/>`;
  });
  const gy = Y(M.goal);
  g += `<line x1="${pl}" x2="${W - pr}" y1="${gy}" y2="${gy}" style="stroke:var(--ink-2)" stroke-width="1"/><text x="${W - pr + 4}" y="${gy + 4}" class="axis" style="fill:var(--ink-2);font-size:11px">目标</text>`;
  g += `<rect id="dHit" x="${pl}" y="0" width="${W - pl - pr}" height="${H}" fill="transparent"/></svg>`;
  el.innerHTML = g;
  const ro = $('#d30RO');
  const show = ev => { const r = el.firstChild.getBoundingClientRect(); const i = Math.max(0, Math.min(29, Math.floor(((ev.clientX - r.left) / r.width * W - pl) / bw))); const row = rows[i]; ro.innerHTML = `<b>${mdKey(row.k)} ${wdKey(row.k)}</b>　${row.has ? M.f(row.v) + (row.v >= M.goal ? ' · 达标' : '') : '没有数据'}`; };
  const hit = $('#dHit', el); hit.addEventListener('pointermove', show); hit.addEventListener('pointerdown', show); hit.addEventListener('pointerleave', () => { ro.innerHTML = '&nbsp;'; });
  hit.addEventListener('click', ev => { const r = el.firstChild.getBoundingClientRect(); const i = Math.max(0, Math.min(29, Math.floor(((ev.clientX - r.left) / r.width * W - pl) / bw))); if (rows[i].has) location.hash = '#/today/' + rows[i].k; });
}

// ---------- view: all walks ----------
let walkFilter = 'all';   // 'all', 'park' (only the visits to a dog park) or 'hike'
function viewWalks() {
  const parks = D.acts.filter(a => placeOf(a)?.dog), hikes = D.acts.filter(a => (tagOf(a) || {}).hike);
  if ((walkFilter === 'park' && !parks.length) || (walkFilter === 'hike' && !hikes.length)) walkFilter = 'all';
  const acts = walkFilter === 'park' ? parks : walkFilter === 'hike' ? hikes : D.acts;
  let body = '';
  if (!D.acts.length) body = `<div class="card empty"><b>还没有运动记录。</b>遛 ${esc(S.name)} 时在 Tractive 里打开 LIVE，回家后导出 GPX 再导入这里。</div>`;
  else body = `<div class="catbar" role="group" aria-label="筛选">${[['all', '全部', D.acts.length], ['park', '狗公园', parks.length], ...(hikes.length ? [['hike', '徒步', hikes.length]] : [])].map(([k, l, n]) => `<button type="button" data-wf="${k}" aria-pressed="${k === walkFilter}"${k === 'park' && !n ? ' disabled' : ''}>${l}<small>${n}</small></button>`).join('')}</div>` +
    (!parks.length ? `<p class="group-foot" style="margin:2px 2px 0">${S.placeLookup ? '还没有在狗公园的运动。地图没认出来的，可以在运动页上点「狗公园」手动标。' : '要按狗公园筛选，先在设置里打开「自动识别地点」。'}</p>` : '');
  const groups = new Map();
  for (const a of acts) { const k = dayKey(a.start).slice(0, 7); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(a); }
  for (const [k, list] of groups) {
    const [y, m] = k.split('-').map(Number);
    body += `<h2 class="sec-title">${y} 年 ${m} 月<small>${list.length} 次 · ${distText(list.reduce((s, a) => s + a.distance, 0))} · ${durText(list.reduce((s, a) => s + a.movingTime, 0))}</small></h2><div class="list">${list.map(walkRow).join('')}</div>`;
  }
  if (D.trash.length) body += `<button class="trashlink" type="button" data-go="#/trash">${IC.trash}回收站<small>${D.trash.length}</small>${IC.chev}</button>`;
  root.innerHTML = banners() + head(`${S.name} 的记录`, '运动', importBtnFn()) + body;
  root.querySelectorAll('[data-wf]').forEach(b => b.addEventListener('click', () => { walkFilter = b.dataset.wf; viewWalks(); }));
}

// ---------- view: one walk ----------
function viewTrash() {
  const rows = D.trash.map(a => `<div class="trashrow"><button class="walk" type="button" data-go="#/walk/${a.start}">${thumb(a)}<div style="min-width:0"><div class="n">${esc(actName(a))}</div><div class="w">${esc(mdKey(dayKey(a.start)))} ${hm(a.start)}–${hm(a.end)}${a.live ? ' · LIVE' : ''}</div><div class="m">${distHTML(a.distance)}${durHTML(a.movingTime)}</div></div></button>
    <div class="bar"><button class="btn secondary" type="button" data-restore="${a.start}">恢复</button><button class="btn secondary danger" type="button" data-purge="${a.start}">彻底删除</button></div></div>`).join('');
  root.innerHTML = `<button class="back" type="button" data-back="#/walks">${IC.left}运动</button>` + head('删掉的运动', '回收站') +
    (D.trash.length ? `<p class="hint" style="margin:0 2px 12px">这里的运动不算进距离、纪录和成就。恢复后一切照旧；彻底删除后不再出现在这里，也不能恢复。</p><div class="list">${rows}</div>` : '<div class="card empty"><b>回收站是空的。</b>在运动页右上角点垃圾桶，可以删掉记错的运动。</div>');
  const find = k => D.trash.find(a => String(a.start) === k);
  root.querySelectorAll('[data-restore]').forEach(b => b.addEventListener('click', async () => { const a = find(b.dataset.restore); if (!a) return; await restoreAct(a); toast('已恢复'); viewTrash(); }));
  root.querySelectorAll('[data-purge]').forEach(b => b.addEventListener('click', async () => { const a = find(b.dataset.purge); if (!a || !await confirmBox('彻底删除这条运动？之后不能恢复。')) return; await purgeAct(a); toast('已彻底删除'); viewTrash(); }));
}
function viewWalk(id) {
  const a = D.byId.get(String(id)) || D.trash.find(x => String(x.start) === String(id));
  if (!a) { root.innerHTML = `<button class="back" type="button" data-go="#/walks">${IC.left}运动</button><div class="card empty" style="margin-top:14px">找不到这条记录，可能已经删除了。</div>`; return; }
  const dense = a.live && a.denseShare > 0.5;
  const kc = E.kcal(a.distance, +S.weight);
  const pauseTot = a.pauses.reduce((s, p) => s + p.dur, 0), longest = a.pauses.reduce((m, p) => Math.max(m, p.dur), 0);
  const zt = a.zoneTime, mv = zt.slice(1).reduce((s, x) => s + x, 0) || 1, domZ = zt.slice(1).indexOf(Math.max(...zt.slice(1))) + 1;
  let lede;
  if (dense) {
    const fb = feats(a).bursts;
    lede = (fb >= 3 ? `快跑了 ${fb} 次（每次超过 ${Math.round(E.CFG.sprintV * SPK())} ${spU()}），` : '') + `大部分时间在${E.ZONES[domZ].name}（占移动时间 ${Math.round(zt[domZ] / mv * 100)}%）`;
    lede += a.pauses.length ? `，途中停下 ${a.pauses.length} 次，最长一次 ${durText(longest)}。` : '，途中没有明显停顿。';
    if (a.vehicleTime) lede += `另有 ${durText(a.vehicleTime)} 在乘车，已从距离和速度里剔除。`;
  } else lede = '这段只有常规定位，点和点之间隔了好几分钟，距离按直线估算，通常比实际走的少，速度和步态只是粗略估计。';
  if (a.afterCar || a.beforeCar) lede += `${a.afterCar && a.beforeCar ? '前后' : a.afterCar ? '之前' : '之后'}坐车的部分已经去掉，只算 ${S.name} 自己走的。`;
  const key = dayKey(a.start);
  const stat = (l, v, s) => `<div><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s}</div></div>`;
  root.innerHTML = `<button class="back" type="button" data-back="#/today/${key}">${IC.left}返回</button>` +
    `<header class="head"><div style="min-width:0"><div class="eyebrow">${esc(`${mdKey(key)} ${wdKey(key)} · ${hm(a.start)}–${hm(a.end)}`)}</div><h1 data-aname="${a.start}">${esc(actName(a))}</h1></div><div class="acts">${a._hide ? '' : `<button class="icon-btn" type="button" id="renameBtn" aria-label="改名">${IC.edit}</button><button class="icon-btn" type="button" id="trashBtn" aria-label="删除">${IC.trash}</button>`}</div></header>` +
    (a._hide ? `<div class="card trashnote"><span>这条运动在回收站里，不算进距离、纪录和成就。</span><button class="btn" type="button" id="restoreBtn">恢复</button></div>` : '') +
    `<p class="where" data-aplace="${a.start}">${placeLine(a)}</p><div class="marks" data-marks="${a.start}">${marksLine(a)}</div>` +
    `<span class="pill ${dense ? '' : 'warn'}"><i></i>${dense ? `LIVE · 约 ${Math.round(a.denseMedianDt)} 秒一个点` : `常规定位 · 约 ${Math.round(a.medianDt / 60)} 分钟一个点`}</span>
    ${recBadges(a)}<p class="lede">${esc(lede)}</p>
    <section class="card"><div class="stats big">
      ${stat('距离', distHTML(a.distance), a.rawDistance > a.distance * 1.08 ? `原始点直接连线 ${distText(a.rawDistance)}，差值是定位抖动` : '&nbsp;')}
      ${stat('运动时间', durHTML(a.movingTime), `总时长 ${durText(a.duration)}`)}
      ${stat('平均速度', spdHTML(a.avgMoving), `配速 ${pace(a.avgMoving)} /km`)}
      ${stat('最高速度', spdHTML(a.maxV), a.maxAt ? `在 ${hms(a.maxAt)}` : '&nbsp;')}
      ${stat('途中停顿', `${a.pauses.length}<span class="u">次</span>`, a.pauses.length ? `共 ${durText(pauseTot)}` : '停 10 秒以上才算')}
      ${stat('活动消耗', kc != null ? `≈${Math.max(1, Math.round(kc))}<span class="u">千卡</span>` : '—', kc != null ? `按 ${S.weight} kg 估算` : '<button type="button" data-go="#/settings">填写体重</button>后显示')}
      ${stat('海拔变化', a.elev ? `+${Math.round(a.elev.gain)}<span class="u">m</span>` : '—', a.elev ? 'GPS 估算，误差大' : '没有海拔数据')}
    </div></section>
    <section class="card" style="padding:8px"><div class="map" id="wMap"></div></section>
    <section class="card"><h2>速度</h2><p class="hint">每一秒的速度，由项圈的速度读数和 GPS 位置一起还原出来。时间长的运动里，粗线是平均速度，细线是当时最快的一刻。圆点是最高速度。左右滑动可以在地图上看 ${esc(S.name)} 当时的位置</p><div class="chart" id="speed"></div><div class="readout" id="speedRO">&nbsp;</div>
      <div class="legend">${E.ZONES.map((z, i) => `<span><i class="line" style="background:${ZC[i]}"></i>${z.name}</span>`).join('')}${a.vehicleTime ? '<span><i class="line" style="background:var(--veh)"></i>乘车</span>' : ''}</div></section>
    <section class="card"><h2>步态分布</h2><p class="hint">各速度区间累计的时间（${spU()}）</p>${zonesHTML(a)}</section>
    <section class="card"><h2>分段</h2><p class="hint">每 ${a.splitLen >= 1000 ? a.splitLen / 1000 + ' km' : a.splitLen + ' m'} 一段，用时包含停顿</p>${splitsHTML(a)}</section>`;
  if (a._hide) { $('#restoreBtn').addEventListener('click', async () => { await restoreAct(a); toast('已恢复'); viewWalk(id); }); }
  else {
    $('#renameBtn').addEventListener('click', () => renameBox(a));
    $('#trashBtn').addEventListener('click', async () => { if (!await confirmBox('删掉这条运动？会移到回收站，可以再恢复。')) return; await trashAct(a); toast('已移到回收站'); location.hash = '#/walks'; });
  }
  const again = () => { const y = scrollY; viewWalk(id); scrollTo(0, y); };
  root.querySelector('[data-aplace]').addEventListener('click', e => { if (e.target.closest('[data-place-edit]')) placeBox(a, again); });
  root.querySelector('[data-marks]').addEventListener('click', e => { const b = e.target.closest('[data-mark]'); if (b) toggleMark(a, b.dataset.mark).then(again); });
  let mapApi = null;
  createMap($('#wMap'), a).then(m => { mapApi = m; if (m) cleanup.push(() => m.destroy()); });
  drawSpeed(a, q => mapApi && mapApi.hover(q));
}
function zonesHTML(a) {
  const zt = a.zoneTime, tot = zt.reduce((s, x) => s + x, 0) || 1, mx = Math.max(...zt) || 1;
  const rng = i => { const K = SPK(), lo = E.ZONES[i].min * K, hi = E.ZONES[i + 1] ? E.ZONES[i + 1].min * K : null; return i === 0 ? `< ${hi.toFixed(1)}` : hi ? `${lo.toFixed(1)}–${hi.toFixed(1)}` : `> ${lo.toFixed(1)}`; };
  return E.ZONES.map((z, i) => `<div class="zrow"><div class="nm">${z.name}<small>${rng(i)}</small></div><div class="bar"><i style="width:${(zt[i] / mx * 100).toFixed(1)}%;background:${ZC[i]}"></i></div><div class="val"><b>${durText(zt[i])}</b> · ${Math.round(zt[i] / tot * 100)}%</div></div>`).join('') +
    (a.vehicleTime ? `<div class="zrow"><div class="nm">乘车</div><div class="bar"><i style="width:${Math.min(100, a.vehicleTime / mx * 100).toFixed(1)}%;background:var(--veh)"></i></div><div class="val"><b>${durText(a.vehicleTime)}</b></div></div>` : '');
}
function splitsHTML(a) {
  if (!a.splits.length) return '<p class="hint" style="margin:0">距离太短，分不出段。</p>';
  const vs = a.splits.map(s => s.dist / s.dur), vmax = Math.max(...vs);
  return `<table><thead><tr><th>段</th><th>距离</th><th>用时</th><th>配速</th><th class="barc">速度</th></tr></thead><tbody>${a.splits.map((s, i) => `<tr class="${s.partial ? 'partial' : ''}"><td>${s.k}</td><td>${distText(s.dist)}</td><td>${clock(s.dur)}</td><td>${pace(vs[i])}</td><td class="barc"><i style="width:${(vs[i] / vmax * 100).toFixed(1)}%"></i></td></tr>`).join('')}</tbody></table>`;
}
function drawSpeed(a, onHover) {
  const el = $('#speed'); if (!el) return;
  const W = Math.max(280, el.clientWidth), H = 200, pl = 30, pr = 34, pt = 20, pb = 24;
  const s = trk(a), t0 = s[0].t, t1 = s[s.length - 1].t, K = SPK();
  const cp = s.map(q => ({ t: q.t, v: q.vehicle ? 0 : q.v, q, node: true }));
  const top = Math.max(a.maxV, ...cp.map(c => c.v)) * K * 1.06;
  const vmax = [5, 10, 15, 20, 25, 30, 40, 50, 60, 80].find(x => x >= top) || niceMax(top);
  const X = t => pl + (t - t0) / Math.max(1, t1 - t0) * (W - pl - pr);
  const Y = v => pt + (1 - Math.min(v * K, vmax) / vmax) * (H - pt - pb);
  let g = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="速度曲线"><g class="axis">`;
  const ts = vmax <= 6 ? 1 : vmax <= 12 ? 2 : vmax <= 30 ? 5 : 10;
  for (let v = 0; v <= vmax + 1e-6; v += ts) { const y = Y(v / K); g += `<line x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}" class="${v ? 'gridl' : 'basel'}"/><text x="${pl - 5}" y="${y + 4}" text-anchor="end">${v}</text>`; }
  g += `<text x="${pl - 5}" y="9" text-anchor="end" style="font-size:10px">${spU()}</text>`;
  E.ZONES.forEach((z, i) => {
    if (!i) return; const lo = z.min * K, hi = Math.min(vmax, (E.ZONES[i + 1] ? E.ZONES[i + 1].min : 99) * K);
    if (lo >= vmax || Y(lo / K) - Y(hi / K) < 13) return;
    g += `<text x="${W - pr + 4}" y="${(Y(lo / K) + Y(hi / K)) / 2 + 4}" style="font-size:10.5px">${z.name}</text>`;
  });
  const dur = (t1 - t0) / 1000;
  const xs = [60, 120, 300, 600, 900, 1800, 3600, 7200].find(q => dur / q <= Math.max(2, (W - pl) / 80)) || 7200;
  for (let t = Math.ceil(t0 / (xs * 1000)) * xs * 1000; t <= t1; t += xs * 1000) { const x = X(t); if (x < pl + 14 || x > W - pr - 14) continue; g += `<text x="${x}" y="${H - 6}" text-anchor="middle">${hm(t)}</text>`; }
  g += `</g>`;
  // More samples than the screen has room for: one column per 2 px. The line is the average speed in the column
  // (distance over time, so nothing is lost), and the pale band behind it reaches up to the fastest moment in it.
  const zoneOfV = v => { let z = 0; E.ZONES.forEach((zz, i) => { if (i && v >= zz.min) z = i; }); return z; };
  const cols = Math.max(20, Math.floor((W - pl - pr) / 2)), binned = cp.length > cols * 1.5;
  let ln = [];   // {x, v, hi, z, dense} or null where there is no data
  if (!binned) {
    cp.forEach((c, i) => { if (c.q.zone === -1 && c.node) { ln.push(null); if (i + 1 < cp.length) ln.push({ x: X(c.t), v: c.v, hi: c.v, z: 0, dense: c.q.dense, start: true }); return; } ln.push({ x: X(c.t), v: c.v, hi: c.v, z: c.q.vehicle ? -2 : Math.max(0, c.q.zone), dense: c.q.dense }); });
  } else {
    const bins = Array.from({ length: cols }, () => []);
    for (const c of cp) bins[Math.min(cols - 1, Math.floor((c.t - t0) / Math.max(1, t1 - t0) * cols))].push(c);
    // a silence (no fixes for a long time) leaves its columns empty; shorter empty stretches are bridged by the line
    const silent = new Array(cols).fill(false);
    s.forEach((q, i) => { if (i && q.zone === -1) { const b0 = Math.floor((s[i - 1].t - t0) / Math.max(1, t1 - t0) * cols) + 1, b1 = Math.floor((q.t - t0) / Math.max(1, t1 - t0) * cols); for (let b = b0; b < b1; b++) silent[b] = true; } });
    bins.forEach((b, k) => {
      if (!b.length) { if (silent[k]) ln.push(null); return; }
      const veh = b.filter(c => c.q.vehicle).length > b.length / 2, v = b.reduce((x, c) => x + c.v, 0) / b.length;
      ln.push({ x: pl + (k + .5) / cols * (W - pl - pr), v, hi: Math.max(...b.map(c => c.v)), z: veh ? -2 : zoneOfV(v), dense: b.some(c => c.q.dense) });
    });
  }
  const segs = []; { let cur = []; for (const q of ln) { if (!q) { if (cur.length > 1) segs.push(cur); cur = []; } else cur.push(q); } if (cur.length > 1) segs.push(cur); }
  const f1 = x => x.toFixed(1);
  for (const sg of segs) {
    const base = `L${f1(sg[sg.length - 1].x)} ${Y(0)}L${f1(sg[0].x)} ${Y(0)}Z`;
    if (binned) { const hi = `M${sg.map(q => `${f1(q.x)} ${f1(Y(q.hi))}`).join('L')}`; g += `<path d="${hi}${base}" style="fill:var(--r-walk);fill-opacity:.13"/><path d="${hi}" fill="none" style="stroke:var(--r-walk);stroke-opacity:.45" stroke-width="1" stroke-linejoin="round"/>`; }
    g += `<path d="M${sg.map(q => `${f1(q.x)} ${f1(Y(q.v))}`).join('L')}${base}" style="fill:var(--r-walk);fill-opacity:${binned ? .1 : .08}"/>`;
    let run = '', cls = null;
    const flush = () => { if (run && cls) { const [z, sp] = cls.split('|'); g += `<path d="${run}" fill="none" style="stroke:${zoneColor(+z)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"${sp === 's' ? ' stroke-dasharray="3 4"' : ''}/>`; } };
    for (let i = 1; i < sg.length; i++) {
      const q = sg[i], p = sg[i - 1], c = `${q.z}|${q.dense ? 'd' : 's'}`;
      if (c !== cls) { flush(); run = `M${f1(p.x)} ${f1(Y(p.v))}`; cls = c; }
      run += `L${f1(q.x)} ${f1(Y(q.v))}`;
    }
    flush();
  }
  // the dot marks the top speed: the fastest instant of the rebuilt motion
  if (a.maxAt) { const x = X(a.maxAt), y = Y(a.maxV); g += `<circle cx="${x}" cy="${y}" r="4" style="fill:var(--ink);stroke:var(--surface)" stroke-width="2"/><text x="${Math.min(W - pr - 52, x + 7)}" y="${Math.max(pt + 2, y - 7)}" style="fill:var(--ink-2);font-size:11px;paint-order:stroke;stroke:var(--surface);stroke-width:3px;stroke-linejoin:round">最高 ${spd(a.maxV)}</text>`; }
  g += `<line id="sX" y1="${pt}" y2="${H - pb}" style="display:none;stroke:var(--ink-2)" stroke-width="1"/><circle id="sDot" r="4.5" style="display:none;fill:var(--ink);stroke:var(--surface)" stroke-width="2"/>`;
  g += `<rect id="sHit" x="${pl}" y="0" width="${W - pl - pr}" height="${H}" fill="transparent"/></svg>`;
  el.innerHTML = g;
  const svg = el.firstChild, xl = $('#sX', el), dot = $('#sDot', el), ro = $('#speedRO');
  const move = ev => {
    const r = svg.getBoundingClientRect(); const t = t0 + ((ev.clientX - r.left) / r.width * W - pl) / (W - pl - pr) * (t1 - t0);
    const q = s[bisect(s, t)], x = X(q.t), y = Y(q.vehicle ? 0 : q.v), z = q.vehicle ? -2 : q.zone;
    xl.setAttribute('x1', x); xl.setAttribute('x2', x); xl.style.display = ''; dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.style.display = '';
    ro.innerHTML = `<b>${q.vehicle ? '乘车' : spdText(q.v)}</b>　${zoneName(z)} · ${hms(q.t)} · 已走 ${distText(q.d)}`;
    onHover(q);
  };
  const leave = () => { xl.style.display = 'none'; dot.style.display = 'none'; ro.innerHTML = '&nbsp;'; onHover(null); };
  const hit = $('#sHit', el);
  hit.addEventListener('pointermove', move); hit.addEventListener('pointerdown', move); hit.addEventListener('pointerleave', leave); hit.addEventListener('pointercancel', leave);
}

// ---------- maps: free (Esri via Leaflet) or Google ----------
const BASES = {
  map: { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', attr: '底图 © Esri 及数据提供方', maxNative: 18 },
  sat: { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', attr: '影像 © Esri, Maxar, Earthstar Geographics', maxNative: 19 },
};
const baseSwitch = () => `<button type="button" data-base="map" aria-pressed="${S.base !== 'sat'}">地图</button><button type="button" data-base="sat" aria-pressed="${S.base === 'sat'}">卫星</button>`;
async function createMap(el, a) {
  if (!el) return null;
  if (S.mapProvider === 'google' && S.gkey) {
    try { return await googleMap(el, a); }
    catch (e) { toast(`Google 地图没加载成功（${e.message}），先用免费地图`); el.innerHTML = ''; }
  }
  return leafletMap(el, a);
}
function leafletMap(el, a) {
  if (!window.L) { el.innerHTML = '<div class="fallback">地图组件没有加载成功。</div>'; return null; }
  const map = L.map(el, { zoomSnap: 0.5, maxZoom: 20, attributionControl: true });
  map.attributionControl.setPrefix(false);
  let tiles = null, slowT = null;
  const note = text => {
    let n = el.querySelector('.note');
    if (!text) { if (n) n.remove(); el.classList.remove('no-tiles'); return; }
    el.classList.add('no-tiles'); if (!n) { n = document.createElement('div'); n.className = 'note'; el.appendChild(n); } n.textContent = text;
  };
  const setTiles = () => {
    const B = BASES[S.base === 'sat' ? 'sat' : 'map'];
    if (tiles) map.removeLayer(tiles);
    clearTimeout(slowT); note(null);
    el.classList.toggle('base-map', S.base !== 'sat');
    tiles = L.tileLayer(B.url, { maxNativeZoom: B.maxNative, maxZoom: 20, attribution: B.attr, crossOrigin: 'anonymous' }).addTo(map);
    let ok = 0, bad = 0;
    tiles.on('tileload', () => { ok++; clearTimeout(slowT); note(null); });
    tiles.on('tileerror', () => { bad++; if (!ok && bad >= 2) note('底图加载失败，只显示轨迹形状（离线或网络受限）'); });
    slowT = setTimeout(() => { if (!ok) note('底图还没加载出来，先只显示轨迹形状'); }, 10000);
  };
  const Sw = L.Control.extend({ onAdd() {
    const d = L.DomUtil.create('div', 'basesw'); d.innerHTML = baseSwitch();
    L.DomEvent.disableClickPropagation(d);
    d.addEventListener('click', e => { const b = e.target.closest('[data-base]'); if (!b) return; S.base = b.dataset.base; saveSettings(); d.querySelectorAll('[data-base]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); setTiles(); });
    return d;
  } });
  new Sw({ position: 'topright' }).addTo(map);
  setTiles();
  const ll = trk(a).map(s => [s.lat, s.lon]);
  L.polyline(ll, { className: 'trk casing', weight: 8, interactive: false }).addTo(map);
  for (const r of runs(trk(a))) L.polyline(r.pts.map(s => [s.lat, s.lon]), { className: 'trk ' + r.cls, weight: 5, interactive: false }).addTo(map);
  const s0 = a.samples[0], s1 = a.samples[a.samples.length - 1];
  L.circleMarker([s1.lat, s1.lon], { radius: 6, weight: 2, className: 'mk-end' }).bindTooltip(`终点 ${hm(s1.t)}`, { direction: 'top' }).addTo(map);
  L.circleMarker([s0.lat, s0.lon], { radius: 6, weight: 2, className: 'mk-start' }).bindTooltip(`起点 ${hm(s0.t)}`, { direction: 'top' }).addTo(map);
  const hov = L.circleMarker([s0.lat, s0.lon], { radius: 6, weight: 3, className: 'mk-hover', interactive: false, opacity: 0, fillOpacity: 0 }).addTo(map);
  map.fitBounds(L.latLngBounds(ll), { padding: [26, 26], maxZoom: 19 });
  return {
    hover(q) { if (q) { hov.setLatLng([q.lat, q.lon]); hov.setStyle({ opacity: 1, fillOpacity: 1 }); } else hov.setStyle({ opacity: 0, fillOpacity: 0 }); },
    destroy() { clearTimeout(slowT); map.remove(); },
  };
}
// Coloured pieces of the track. Stops take the colour of the walking around them and colour flips
// shorter than a few metres are absorbed, so the line stays smooth instead of breaking into speckles.
function runs(samples) {
  const n = samples.length - 1;
  if (n < 1) return [];
  const z = [], dense = [];
  for (let i = 1; i <= n; i++) { const s = samples[i]; z.push(s.vehicle ? -2 : Math.max(0, s.zone)); dense.push(!!s.dense); }
  let last = 0; for (let k = 0; k < n; k++) { if (z[k] > 0) last = z[k]; else if (z[k] === 0 && last) z[k] = last; }
  let next = 0; for (let k = n - 1; k >= 0; k--) { if (z[k] > 0) next = z[k]; else if (z[k] === 0 && next) z[k] = next; }
  const len = (k0, k1) => { let m = 0; for (let k = k0; k <= k1; k++) m += E.hav(samples[k], samples[k + 1]); return m; };
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 0; k < n;) {
      let j = k; while (j + 1 < n && z[j + 1] === z[k] && dense[j + 1] === dense[k]) j++;
      if (dense[k] && z[k] > 0 && len(k, j) < 12) {
        const fill = k > 0 && z[k - 1] > 0 ? z[k - 1] : j + 1 < n && z[j + 1] > 0 ? z[j + 1] : z[k];
        for (let q = k; q <= j; q++) z[q] = fill;
      }
      k = j + 1;
    }
  }
  const out = []; let cur = null;
  for (let k = 0; k < n; k++) {
    const cls = z[k] === -2 ? 'zv' : `z${z[k]}${dense[k] ? '' : ' zs'}`;
    if (!cur || cur.cls !== cls) { cur = { cls, zone: z[k], dense: dense[k], pts: [samples[k]] }; out.push(cur); }
    cur.pts.push(samples[k + 1]);
  }
  return out;
}
let gmPromise = null;
function loadGoogle(key) {
  if (window.google && window.google.maps && window.google.maps.Map) return Promise.resolve();
  if (gmPromise) return gmPromise;
  gmPromise = new Promise((res, rej) => {
    const t = setTimeout(() => { gmPromise = null; rej(new Error('加载超时')); }, 15000);
    window.__mioGmReady = () => { clearTimeout(t); res(); };
    window.gm_authFailure = () => { toast('Google 地图密钥无效，或者没有开通 Maps JavaScript API。已换回免费地图，可以在设置里检查密钥。'); S.mapProvider = 'esri'; saveSettings(); render(); };
    const sc = document.createElement('script');
    sc.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&language=zh-CN&loading=async&callback=__mioGmReady`;
    sc.async = true;
    sc.onerror = () => { clearTimeout(t); gmPromise = null; rej(new Error('网络连不上 Google')); };
    document.head.appendChild(sc);
  });
  return gmPromise;
}
const GM_NIGHT = [
  { elementType: 'geometry', stylers: [{ color: '#1f1f1d' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#8f8d86' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#1a1a19' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#33332f' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#262624' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#45443f' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#16222f' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#1c2a21' }] },
  { featureType: 'poi', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
];
async function googleMap(el, a) {
  await loadGoogle(S.gkey);
  const g = google.maps;
  const typeId = () => S.base === 'sat' ? 'hybrid' : 'roadmap';
  const map = new g.Map(el, {
    mapTypeId: typeId(), disableDefaultUI: true, zoomControl: true, fullscreenControl: true, gestureHandling: 'cooperative', clickableIcons: false,
    styles: isDark() ? GM_NIGHT : null, backgroundColor: cssVar('--bg'), maxZoom: 21,
  });
  const sw = document.createElement('div'); sw.className = 'basesw'; sw.style.margin = '10px'; sw.innerHTML = baseSwitch();
  sw.addEventListener('click', e => { const b = e.target.closest('[data-base]'); if (!b) return; S.base = b.dataset.base; saveSettings(); sw.querySelectorAll('[data-base]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); map.setMapTypeId(typeId()); });
  map.controls[g.ControlPosition.TOP_LEFT].push(sw);
  const ll = s => ({ lat: s.lat, lng: s.lon });
  const col = { '-2': cssVar('--veh'), 0: cssVar('--z0'), 1: cssVar('--z1'), 2: cssVar('--z2'), 3: cssVar('--z3'), 4: cssVar('--z4') };
  new g.Polyline({ map, path: trk(a).map(ll), strokeColor: '#000000', strokeOpacity: isDark() ? 0.6 : 0.38, strokeWeight: 9, clickable: false, zIndex: 1 });
  for (const r of runs(trk(a))) {
    const c = col[r.zone] || col[1];
    const dashed = r.zone === -2;
    new g.Polyline({
      map, path: r.pts.map(ll), clickable: false, zIndex: 2, strokeColor: c, strokeWeight: 5, strokeOpacity: dashed ? 0 : r.dense ? 1 : 0.5,
      icons: dashed ? [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: c, scale: 3 }, offset: '0', repeat: '12px' }] : undefined,
    });
  }
  const dot = (s, fill, stroke, scale, title, z = 3) => new g.Marker({ map, position: ll(s), title, clickable: !!title, zIndex: z, icon: { path: g.SymbolPath.CIRCLE, scale, fillColor: fill, fillOpacity: 1, strokeColor: stroke, strokeWeight: 2 } });
  const surf = cssVar('--surface'), ink = cssVar('--ink'), acc = cssVar('--accent');
  const s0 = a.samples[0], s1 = a.samples[a.samples.length - 1];
  dot(s1, ink, surf, 6, `终点 ${hm(s1.t)}`); dot(s0, acc, surf, 6, `起点 ${hm(s0.t)}`);
  const hov = dot(s0, ink, surf, 6, '', 9); hov.setVisible(false);
  const b = new g.LatLngBounds(); a.samples.forEach(s => b.extend(ll(s)));
  map.fitBounds(b, 30);
  g.event.addListenerOnce(map, 'idle', () => { if (map.getZoom() > 19) map.setZoom(19); });
  return { hover(q) { if (q) { hov.setPosition(ll(q)); hov.setVisible(true); } else hov.setVisible(false); }, destroy() { g.event.clearInstanceListeners(map); } };
}

// ---------- records: personal bests and fun facts, from every activity on the phone ----------
let recCache = null;
function records() {
  if (recCache && recCache.acts === D.acts) return recCache;
  const live = D.acts.filter(a => a.live), walks = D.acts.filter(isWalk);
  const top = (list, val) => { let best = null, bv = 0; for (const a of list) { const v = val(a); if (v > bv) { bv = v; best = a; } } return best ? { a: best, v: bv } : null; };
  const sprintsOf = a => a.sprints || [];
  let longSprint = null;
  for (const a of live) for (const sp of sprintsOf(a)) if (!longSprint || sp.dist > longSprint.sp.dist) longSprint = { a, sp };
  const runDist = a => sprintsOf(a).reduce((s, x) => s + x.dist, 0);
  const R = {
    acts: D.acts,
    speed: top(live, a => a.maxV),
    fastest3: live.filter(a => a.maxV > 0).sort((x, y) => y.maxV - x.maxV).slice(0, 3),
    sprint: longSprint,
    farthest: top(walks, a => a.distance),
    longest: top(walks, a => a.movingTime),
    running: top(live, runDist),
    mostSprints: top(live, a => sprintsOf(a).length),
  };
  // best day and streaks of days with at least one walk
  let bestDay = null;
  for (const d of D.days.values()) if (d.dist > 0 && (!bestDay || d.dist > bestDay.dist)) bestDay = d;
  R.bestDay = bestDay;
  const wdays = [...D.days.values()].filter(d => d.walks.length).map(d => d.key).sort();
  let streak = 0, run = 0, prev = null;
  for (const k of wdays) { run = prev && addDays(prev, 1) === k ? run + 1 : 1; streak = Math.max(streak, run); prev = k; }
  const tk = todayKey();
  let now = 0; for (let k = wdays.includes(tk) ? tk : addDays(tk, -1); wdays.includes(k); k = addDays(k, -1)) now++;
  R.streak = streak; R.streakNow = now;
  // totals
  const sp = live.flatMap(sprintsOf);
  R.tot = { n: walks.length, dist: walks.reduce((s, a) => s + a.distance, 0), sec: walks.reduce((s, a) => s + a.movingTime, 0), sprints: sp.length, sprintDist: sp.reduce((s, x) => s + x.dist, 0), since: D.acts.length ? D.acts[D.acts.length - 1].start : null };
  // when Mio goes out
  const SLOTS = [[5, '清晨'], [8, '上午'], [11, '中午'], [14, '下午'], [17, '傍晚'], [19, '晚上'], [24, '深夜']];
  const slotOf = t => { const h = hourOf(t); return h < 5 ? '深夜' : SLOTS.find(([e]) => h < e)[1]; };
  const slots = new Map(); walks.forEach(a => slots.set(slotOf(a.start), (slots.get(slotOf(a.start)) || 0) + 1));
  R.slot = [...slots].sort((x, y) => y[1] - x[1])[0] || null;
  const tod = t => { const d = LD(t); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
  R.earliest = top(walks, a => 1440 - tod(a.start)); R.latest = top(walks, a => tod(a.end) < 240 ? 1440 + tod(a.end) : tod(a.end));
  return (recCache = R);
}
// which records this activity holds (shown on its own page)
function recBadges(a) {
  const R = records(), out = [];
  if (R.speed && R.speed.a === a) out.push('最快速度');
  if (R.sprint && R.sprint.a === a) out.push('最长冲刺');
  if (R.farthest && R.farthest.a === a) out.push('最远一次');
  if (R.longest && R.longest.a === a) out.push('最久一次');
  if (R.running && R.running.a === a) out.push('跑得最多');
  if (R.mostSprints && R.mostSprints.a === a) out.push('冲刺最多');
  const un = achOfWalk(a).map(t => t.title);
  return (out.length ? `<span class="pill gold">${IC.trophy}纪录：${out.join(' · ')}</span>` : '') +
    (un.length ? `<span class="pill gold">${IC.flag}解锁成就：${esc(un.slice(0, 4).join(' · '))}${un.length > 4 ? ` 等 ${un.length} 个` : ''}</span>` : '');
}
// small drawings for the records page
function fitter(samples, W, H, pad) {
  const k = Math.cos(samples[0].lat * Math.PI / 180);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of samples) { const x = p.lon * k, y = -p.lat; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const sc = Math.min((W - 2 * pad) / Math.max(x1 - x0, 1e-7), (H - 2 * pad) / Math.max(y1 - y0, 1e-7));
  const ox = W / 2 - (x1 + x0) / 2 * sc, oy = H / 2 - (y1 + y0) / 2 * sc;
  return p => [p.lon * k * sc + ox, -p.lat * sc + oy];
}
const pathOf = (pts, f, maxN = 300) => { const st = Math.max(1, Math.floor(pts.length / maxN)); return pts.filter((_, i) => i % st === 0 || i === pts.length - 1).map((p, i) => { const [x, y] = f(p); return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`; }).join(''); };
const inSpan = (a, t0, t1) => trk(a).filter(q => q.t >= t0 && q.t <= t1);
function vizRoute(a, sprints, W = 300, H = 150) {
  // the whole outing as a line; with sprints, a faint line and the fast stretches drawn on top
  const f = fitter(a.samples, W, H, 8);
  let g = `<path d="${pathOf(a.samples, f)}" fill="none" style="stroke:var(--c)" stroke-opacity="${sprints ? .25 : 1}" stroke-width="${sprints ? 1.8 : 2.6}" stroke-linejoin="round" stroke-linecap="round"/>`;
  if (sprints) for (const sp of sprints) { const s = inSpan(a, sp.t0, sp.t1); if (s.length > 1) g += `<path d="${pathOf(s, f)}" fill="none" style="stroke:var(--c)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`; }
  else { const [x, y] = f(a.samples[0]); g += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5" style="fill:var(--c);stroke:var(--tile)" stroke-width="2"/>`; }
  return `<svg class="route" viewBox="0 0 ${W} ${H}" aria-hidden="true">${g}</svg>`;
}
function vizSprint(a, sp, W = 300, H = 150) {
  const s = inSpan(a, sp.t0, sp.t1); if (s.length < 2) return '';
  const f = fitter(s, W, H, 14), [x0, y0] = f(s[0]), [x1, y1] = f(s[s.length - 1]);
  return `<svg class="route" viewBox="0 0 ${W} ${H}" aria-hidden="true"><path d="${pathOf(s, f)}" fill="none" style="stroke:var(--c)" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${x0.toFixed(1)}" cy="${y0.toFixed(1)}" r="5" style="fill:var(--tile);stroke:var(--c)" stroke-width="2.5"/><circle cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="6" style="fill:var(--c)"/></svg>`;
}
function vizClock(sec) {
  const r = 22, C = 2 * Math.PI * r, f = Math.min(1, sec / 3600), f2 = Math.max(0, Math.min(1, sec / 3600 - 1));
  let ticks = '';
  for (let i = 0; i < 12; i++) { const an = i / 12 * 2 * Math.PI, r1 = i % 3 ? 15.5 : 12.5; ticks += `<line x1="${(30 + Math.sin(an) * 14).toFixed(1)}" y1="${(30 - Math.cos(an) * 14).toFixed(1)}" x2="${(30 + Math.sin(an) * r1).toFixed(1)}" y2="${(30 - Math.cos(an) * r1).toFixed(1)}" style="stroke:var(--muted)" stroke-width="${i % 3 ? 1 : 1.6}" stroke-linecap="round"/>`; }
  return `<svg class="clock" viewBox="0 0 60 60" aria-hidden="true"><circle cx="30" cy="30" r="${r}" fill="none" style="stroke:var(--c)" stroke-opacity=".18" stroke-width="7"/><circle cx="30" cy="30" r="${r}" fill="none" style="stroke:var(--c)" stroke-width="7" stroke-linecap="round" stroke-dasharray="${(C * f).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 30 30)"/>${f2 ? `<circle cx="30" cy="30" r="${r}" fill="none" style="stroke:var(--ink)" stroke-opacity=".5" stroke-width="3" stroke-dasharray="${(C * f2).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 30 30)"/>` : ''}${ticks}</svg>`;
}
const vizDots = n => `<div class="dots" aria-hidden="true">${'<i></i>'.repeat(Math.min(n, 100))}${n > 100 ? `<b>+${n - 100}</b>` : ''}</div>`;
function vizStreak() {
  const tk = todayKey(); let h = '<div class="streak" aria-hidden="true">';
  for (let i = 27; i >= 0; i--) { const k = addDays(tk, -i), on = dayOf(k).walks.length > 0; h += `<i class="${on ? 'on' : ''}${k === tk ? ' today' : ''}"></i>`; }
  return h + '</div><div class="streak-l"><span>四周前</span><span>今天</span></div>';
}
// speedometer: the record on a dial, with a human jog and Usain Bolt's 100 m average for scale
function gauge(v) {
  const K = SPK(), unit = spU(), JOG = 2.78, BOLT = 100 / 9.58;
  const top = Math.max(11.12, v * 1.15), stepU = unit === 'mph' ? 5 : 10;
  const W = 300, H = 160, cx = 150, cy = 148, r = 118;
  const ang = x => Math.PI * (1 - Math.min(x, top) / top);
  const P = (x, rr) => [cx + Math.cos(ang(x)) * rr, cy - Math.sin(ang(x)) * rr];
  const f1 = n => n.toFixed(1);
  const arc = (a, b, rr) => { const [x0, y0] = P(a, rr), [x1, y1] = P(b, rr); return `M${f1(x0)} ${f1(y0)}A${rr} ${rr} 0 0 1 ${f1(x1)} ${f1(y1)}`; };
  let g = `<path d="${arc(0, top, r)}" fill="none" stroke="rgba(255,255,255,.16)" stroke-width="16" stroke-linecap="round"/>`;
  g += `<path d="${arc(0, v, r)}" fill="none" stroke="url(#gGold)" stroke-width="16" stroke-linecap="round"/>`;
  for (let u = 0; u <= top * K + 1e-6; u += stepU) {
    const x = u / K, [a, b] = P(x, r - 14), [c, d] = P(x, r - 21), [tx, ty] = P(x, r - 33);
    g += `<line x1="${f1(a)}" y1="${f1(b)}" x2="${f1(c)}" y2="${f1(d)}" stroke="rgba(255,255,255,.45)" stroke-width="1.5" stroke-linecap="round"/><text x="${f1(tx)}" y="${f1(ty + 4)}" text-anchor="middle" fill="rgba(255,255,255,.6)" font-size="11">${u}</text>`;
  }
  const mark = (x, label) => {
    if (x > top) return '';
    const [a, b] = P(x, r + 11), [c, d] = P(x, r - 9), [tx, ty] = P(x, r + 21);
    const anc = x / top < .4 ? 'end' : x / top > .6 ? 'start' : 'middle';
    return `<line x1="${f1(a)}" y1="${f1(b)}" x2="${f1(c)}" y2="${f1(d)}" stroke="#fff" stroke-width="2" stroke-linecap="round"/><text x="${f1(tx)}" y="${f1(ty + 3)}" text-anchor="${anc}" fill="rgba(255,255,255,.85)" font-size="11">${label}</text>`;
  };
  g += mark(JOG, '人慢跑') + mark(BOLT, '博尔特');
  const [nx, ny] = P(v, r - 42);
  g += `<line x1="${cx}" y1="${cy}" x2="${f1(nx)}" y2="${f1(ny)}" stroke="#fff" stroke-width="3" stroke-linecap="round"/><circle cx="${cx}" cy="${cy}" r="6" fill="#fff"/>`;
  return `<svg class="gauge" viewBox="-30 -26 ${W + 60} ${H + 30}" role="img" aria-label="最快速度 ${spdText(v)}"><defs><linearGradient id="gGold" x1="0" x2="1"><stop offset="0" stop-color="#fff2cf"/><stop offset="1" stop-color="#e2bd70"/></linearGradient></defs>${g}</svg>`;
}
function dial24(walks) {
  // every outing as an arc on a 24-hour clock, midnight at the top
  const S0 = 200, c = S0 / 2, r = 70, TAU = 2 * Math.PI;
  const an = t => { const d = LD(t); return (d.getUTCHours() + d.getUTCMinutes() / 60) / 24 * TAU; };
  const pt = (a, rr) => [c + Math.sin(a) * rr, c - Math.cos(a) * rr];
  const f1 = n => n.toFixed(1);
  let g = `<circle cx="${c}" cy="${c}" r="${r}" fill="none" style="stroke:var(--line)" stroke-width="22"/>`;
  for (const w of walks) {
    const s = an(w.start); let e = an(w.end); if (e < s) e += TAU; if (e - s < 0.05) e = s + 0.05;
    const [x0, y0] = pt(s, r), [x1, y1] = pt(e, r);
    g += `<path d="M${f1(x0)} ${f1(y0)}A${r} ${r} 0 ${e - s > Math.PI ? 1 : 0} 1 ${f1(x1)} ${f1(y1)}" fill="none" style="stroke:var(--k3)" stroke-opacity=".45" stroke-width="22"/>`;
  }
  [[0, '0 点'], [6, '6'], [12, '12'], [18, '18']].forEach(([h, l]) => { const [x, y] = pt(h / 24 * TAU, r + 23); g += `<text x="${f1(x)}" y="${f1(y + 4)}" text-anchor="middle" style="fill:var(--muted)" font-size="11">${l}</text>`; });
  return `<svg class="dial" viewBox="0 0 ${S0} ${S0}" role="img" aria-label="一天里什么时候出门">${g}</svg>`;
}

// ---------- medals ----------
// Colours and pictograms of the medals. tools/medal-gen.js reads this part to render the pictures in medals/.
const TONE = {   // b: the series colour (also used for progress bars); a, d, ink: lighter, darker, darkest of the same hue
  graphite: { a: '#e9d5a1', b: '#c7a45a', d: '#96783a', ink: '#4f3d18' },     // champagne gold
  oxblood: { a: '#e8b5a8', b: '#c4776a', d: '#96524a', ink: '#4f2620' },      // dusty rose
  terracotta: { a: '#e9c3a0', b: '#c68d5c', d: '#96653d', ink: '#50321a' },   // copper
  sage: { a: '#aed3c2', b: '#659c86', d: '#44735f', ink: '#1d3b30' },         // jade
  navy: { a: '#b3c6e4', b: '#6584b6', d: '#44608c', ink: '#1d2c47' },         // steel blue
  ochre: { a: '#c7bde4', b: '#8b7cb8', d: '#63568c', ink: '#2c2547' },        // lavender
};
const TONE_OF = { speed: 'graphite', sprint: 'oxblood', many: 'oxblood', run: 'terracotta', far: 'sage', day: 'sage', long: 'navy', streak: 'ochre' };
// pictograms on a 24 grid, all one weight: solid shapes, or strokes this thick
const GS = 'fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"';
const GLY = {
  bolt: '<path d="M13.6 1.8 4.6 13.4h5.9l-1 8.8 9.9-12.4h-6.3z"/>',
  dash: `<path d="M4.5 5.5 11 12l-6.5 6.5M13 5.5l6.5 6.5-6.5 6.5" ${GS} stroke-width="3.4"/>`,
  paw: '<g transform="translate(-.4 -.9) scale(.954)"><ellipse cx="7" cy="10.5" rx="2.4" ry="3.1"/><ellipse cx="11.2" cy="6.6" rx="2.4" ry="3.2"/><ellipse cx="16.2" cy="6.8" rx="2.4" ry="3.2"/><ellipse cx="20" cy="11" rx="2.3" ry="3"/><path d="M13.6 12.2c-3.2 0-6.4 4.1-6.4 6.8 0 2.1 1.7 3.2 3.5 3.2 1.3 0 2-.6 3-.6s1.7.6 3 .6c1.8 0 3.5-1.1 3.5-3.2 0-2.7-3.2-6.8-6.6-6.8z"/></g>',
  flame: '<path d="M12.6 1.6c.7 3.6-1.5 5.5-3.3 7.4-1.7 1.8-3.1 3.7-3.1 6.5a6 6 0 0 0 5.9 6.1 6.2 6.2 0 0 0 6.2-6.2c0-2.6-1.1-4.2-2.2-5.7-.4 1.6-1.1 2.6-2.3 2.9.9-3.2.5-7.1-1.2-11z"/>',
  moon: '<path d="M14.8 2.4a9.6 9.6 0 1 0 6.9 14.6A8 8 0 0 1 14.8 2.4z"/>',
  sun: `<circle cx="12" cy="12" r="4.6"/><path d="M12 1.8v2.4M12 19.8v2.4M1.8 12h2.4M19.8 12h2.4M4.8 4.8l1.7 1.7M17.5 17.5l1.7 1.7M4.8 19.2l1.7-1.7M17.5 6.5l1.7-1.7" ${GS} stroke-width="2.6"/>`,
  clock: '<path fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-1.3 4.6h2.6v4.8l3.4 2.1-1.35 2.2-4.65-2.85z"/>',
  cal: '<rect x="6.6" y="1.8" width="2.6" height="5" rx="1.3"/><rect x="14.8" y="1.8" width="2.6" height="5" rx="1.3"/><path fill-rule="evenodd" d="M6 4.4h12a3.4 3.4 0 0 1 3.4 3.4v10.4a3.4 3.4 0 0 1-3.4 3.4H6a3.4 3.4 0 0 1-3.4-3.4V7.8A3.4 3.4 0 0 1 6 4.4zm2 11.2 1.6-1.6 1.9 1.9 3.9-3.9 1.6 1.6-5.5 5.5z"/>',
  bars: '<rect x="3.4" y="13" width="4.6" height="8" rx="1.5"/><rect x="9.7" y="8.4" width="4.6" height="12.6" rx="1.5"/><rect x="16" y="3.4" width="4.6" height="17.6" rx="1.5"/>',
  route: `<path d="M8.4 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.6" ${GS} stroke-width="2.9"/><circle cx="5.9" cy="18" r="3"/><circle cx="18.1" cy="6" r="3"/>`,
  mount: '<path d="M1.6 20.2 8.7 7.6a1 1 0 0 1 1.75 0l2.9 5 1.7-2.5a1 1 0 0 1 1.7.05l5.7 9.4a.7.7 0 0 1-.6 1.05H2.2a.7.7 0 0 1-.6-1.4z"/>',
  flag: '<rect x="4.4" y="2.2" width="2.7" height="19.8" rx="1.35"/><path d="M7.1 3.6h11.2a.7.7 0 0 1 .6 1.1L16.5 8.4l2.4 3.7a.7.7 0 0 1-.6 1.1H7.1z"/>',
  trophy: `<path d="M7 2.8h10v5.9a5 5 0 0 1-10 0z"/><path d="M7 5H4.4v1.7A3.6 3.6 0 0 0 8 10.3M17 5h2.6v1.7a3.6 3.6 0 0 1-3.6 3.6" ${GS} stroke-width="2.1"/><path d="M10.8 13h2.4v3.8h-2.4zM8 16.6h8a1.2 1.2 0 0 1 1.2 1.2v3H6.8v-3A1.2 1.2 0 0 1 8 16.6z"/>`,
  pin: '<path fill-rule="evenodd" d="M12 1.8a7.6 7.6 0 0 0-7.6 7.6c0 5.4 6.4 11.8 6.9 12.3a1 1 0 0 0 1.4 0c.5-.5 6.9-6.9 6.9-12.3A7.6 7.6 0 0 0 12 1.8zm0 4.7a2.9 2.9 0 1 1 0 5.8 2.9 2.9 0 0 1 0-5.8z"/>',
  check: '<path fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-5.2 10.2 1.7-1.7 2.5 2.5 5.2-5.2 1.7 1.7-6.9 6.9z"/>',
  rings: `<circle cx="12" cy="12" r="9" ${GS} stroke-width="2.6"/><circle cx="12" cy="12" r="4.6" ${GS} stroke-width="2.6"/><circle cx="12" cy="12" r="1.5"/>`,
  loop: `<path d="M19.6 12.2a7.6 7.6 0 1 1-2.7-5.9" ${GS} stroke-width="2.9"/><path d="M19.4 1.8v6.6h-6.6z"/>`,
  star: '<path d="m12 1.9 3 6.2 6.8.9-5 4.7 1.3 6.8L12 17.2l-6.1 3.3 1.3-6.8-5-4.7 6.8-.9z"/>',
};
const GLY_OF = { speed: 'bolt', sprint: 'dash', many: 'bolt', run: 'paw', far: 'mount', long: 'clock', day: 'sun', streak: 'flame',
  dist: 'route', week: 'bars', month: 'bars', vmax: 'bolt', fast: 'dash', rb: 'trophy', spr: 'bolt', sprlen: 'dash', sprn: 'bolt', sprdist: 'route',
  days: 'cal', walks: 'paw', hours: 'clock', perfect: 'rings', goal: 'flag', fullweek: 'check', early: 'sun', night: 'moon', triple: 'paw', weekend: 'cal',
  park: 'paw', places: 'pin', away: 'mount', zoom: 'loop', combo: 'dash', quick: 'bolt', zen: 'paw', midnight: 'moon', allday: 'sun' };
const hsl = (h, s, l) => `hsl(${h} ${s}% ${l}%)`;
const toneColor = (key, tone) => (TONE[tone] || TONE[TONE_OF[key]] || TONE.graphite).b;
// a polygon with rounded corners, as a path that starts next to its first corner
function rpoly(P, r) {
  let d = ''; const n = P.length;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = P[(i + n - 1) % n], [x1, y1] = P[i], [x2, y2] = P[(i + 1) % n], l1 = Math.hypot(x1 - x0, y1 - y0), l2 = Math.hypot(x2 - x1, y2 - y1);
    d += `${i ? 'L' : 'M'}${(x1 + (x0 - x1) * r / l1).toFixed(2)} ${(y1 + (y0 - y1) * r / l1).toFixed(2)}Q${x1.toFixed(2)} ${y1.toFixed(2)} ${(x1 + (x2 - x1) * r / l2).toFixed(2)} ${(y1 + (y2 - y1) * r / l2).toFixed(2)}`;
  }
  return d + 'Z';
}
const hexPts = (cx, cy, R) => Array.from({ length: 6 }, (_, k) => { const a = (-90 + 60 * k) * Math.PI / 180; return [cx + R * Math.cos(a), cy + R * Math.sin(a)]; });
// The medals are pictures drawn once by tools/medal-gen.js (which reads the colours and pictograms above):
// flat etched emblems in foil, one per tier, in four grades that grow in size and ornament. The number of a
// tier is part of its picture. Here only what changes is added: the progress around a medal not yet earned,
// and the value on a personal record. Being pictures, they look the same in every browser.
const medalGrade = (i, n) => { const r = n <= 1 ? 1 : i / (n - 1); return r < .2 ? 1 : r < .5 ? 2 : r < .85 ? 3 : 4; };
const MEDAL_SCALE = [0, .80, .88, .95, 1];
function medal(o, size) {
  const L = o.locked, key = o.hue || 'speed', round = !!o.record, f = o.fam;
  const ti = f && o.key ? +o.key.split(':')[1] : 0, grade = o.secret ? 2 : f ? medalGrade(ti, f.tiers.length) : 4;
  const src = o.secret ? 'secret' : round ? 'r-' + key : `${f.id}-${ti + 1}${f.id === 'vmax' && S.speedUnit === 'mph' ? 'm' : ''}`;
  let over = '';
  if (L && o.prog != null && !o.secret) {   // progress along the edge of the hexagon
    const sc = MEDAL_SCALE[grade], u = 120 / 512, cy = (256 + sc * (-20 + (1 - sc) * 10)) * u, p = Math.max(2, Math.min(100, o.prog * 100)).toFixed(1);
    over += `<path d="${rpoly(hexPts(60, cy, 236 * sc * u + 2.4), 4)}" fill="none" pathLength="100" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="${p} 100" style="stroke:${toneColor(key, o.tone)}"/>`;
  }
  if (round) {   // a record's value changes, so it is lettered here, in the box the picture leaves empty
    const unit = ({ 'km/h': 'KM/H', mph: 'MPH', km: 'KM', m: 'M', '分钟': 'MIN' })[o.unit] || '', vs = String(o.val);
    const w = vs.length * 13.5 * .56 + (unit ? unit.length * 7.6 * .58 + 2.2 : 0), k = Math.min(1, 46 / w);   // widths as in the widest of the fonts below
    over += `<text x="60.2" y="${(91.6 + 13.5 * k * .36).toFixed(1)}" text-anchor="middle" style="font-family:'DIN Condensed',Bahnschrift,'Arial Narrow','Helvetica Neue',sans-serif;font-stretch:condensed;font-weight:700;fill:#ecdcae" letter-spacing=".3"><tspan font-size="${(13.5 * k).toFixed(1)}">${esc(vs)}</tspan>${unit ? `<tspan font-size="${(7.6 * k).toFixed(1)}" dx="2.2">${unit}</tspan>` : ''}</text>`;
  }
  return `<span class="medal${L ? ' lk' : ''}" style="width:${size}px;height:${size}px" aria-hidden="true"><img src="medals/${src}.webp" alt="" decoding="async">${over ? `<svg viewBox="0 0 120 120">${over}</svg>` : ''}</span>`;
}
// drag a medal in the detail sheet to turn it a little
function spinnable(el) {
  let x0 = null;
  const set = (deg, ease) => { el.style.transition = ease ? 'transform .6s cubic-bezier(.2, 1.3, .4, 1)' : 'none'; el.style.transform = `perspective(600px) rotateY(${deg}deg)`; };
  el.addEventListener('pointerdown', e => { x0 = e.clientX; el.setPointerCapture(e.pointerId); el.style.animation = 'none'; });
  el.addEventListener('pointermove', e => { if (x0 == null) return; set(Math.max(-60, Math.min(60, (e.clientX - x0) * .6)), false); });
  const end = () => { if (x0 == null) return; x0 = null; set(0, true); };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
}
const dateEn = t => { const d = LD(t); return `${d.getUTCFullYear()} · ${pad(d.getUTCMonth() + 1)} · ${pad(d.getUTCDate())}`; };
const awardTile = o => `<button class="award${o.locked ? ' locked' : ''}" type="button" data-award="${o.id}"${o.cat ? ` data-cat="${o.cat}"` : ''}>${medal(o, 116)}<b>${esc(o.title)}</b><small>${o.isNew ? '<em>新</em>' : ''}${o.tileSub}</small>${o.locked && o.prog != null ? `<span class="pbar"><i style="width:${(Math.max(.03, Math.min(1, o.prog)) * 100).toFixed(0)}%"></i></span>` : ''}</button>`;
function awardSheet(o) {
  const d = document.createElement('dialog');
  d.className = 'awardsheet';
  d.innerHTML = `<div class="sh-medal">${medal(o, 176)}</div>
    <h3>${esc(o.title)}</h3><p class="sh-sub">${o.sub}</p>${o.desc ? `<p class="sh-desc">${o.desc}</p>` : ''}
    ${(o.locked || o.next) && o.prog != null && !o.secret ? `<div class="sh-prog"><i style="width:${(Math.min(1, o.prog) * 100).toFixed(1)}%;background:${toneColor(o.hue, o.tone)}"></i></div>${o.fam && o.next ? `<p class="sh-sub">${o.tier ? '下一级' : '目标'}：${esc(o.next[1])} · 还差 ${esc(o.amt)}</p>` : ''}` : ''}
    ${o.viz ? `<div class="sh-viz" style="--c:${toneColor(o.hue, o.tone)};--tile:var(--surface)">${o.viz}</div>` : ''}
    ${o.fam && !o.secret ? `<div class="ladder"><h4>${esc(o.fam.name)}<small>现在 ${esc(o.fam.cur(o.fam.have))}</small></h4>${o.fam.tiers.map((t, i) => { const got = i < o.tier; return `<div class="lrow${got ? '' : ' off'}">${medal(achievements().tierOf(o.fam, i, got), 46)}<span><b>${esc(t[1])}</b><small>${esc(t[2])} ${esc(o.fam.unit)}</small></span><em>${got ? mdKey(dayKey(o.fam.at[i].t)) : i === o.tier ? `还差 ${esc(o.amt)}` : ''}</em></div>`; }).join('')}</div>` : ''}
    <div class="bar">${o.go ? `<button class="btn" type="button" data-go="${o.go}">${o.goLabel || '查看这次运动'}</button>` : ''}<button class="btn secondary" type="button" data-close>好的</button></div>`;
  document.body.appendChild(d);
  d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close],[data-go]')) { d.close(); d.remove(); } });
  d.addEventListener('cancel', () => d.remove());
  d.showModal();
  const sm = d.querySelector('.sh-medal'); sm.tabIndex = -1; sm.focus({ preventScroll: true }); d.scrollTop = 0;
  const m = d.querySelector('.sh-medal .medal'); if (m) spinnable(m);
}

// ---------- achievements: families that level up; every tier remembers the day it was reached ----------
const ACH_CATS = [['dist', '距离'], ['speed', '速度'], ['sprint', '冲刺'], ['habit', '坚持'], ['time', '时光'], ['explore', '探索'], ['fun', '趣味']];
const ACH_LEVELS = [[0, '新手小狗'], [120, '小区新秀'], [300, '草地常客'], [550, '追风少年'], [850, '公园明星'], [1200, '飞毛腿'], [1600, '运动健将'], [2050, '街区传说'], [2550, '追风大师'], [3100, '草地之王'], [3700, '闪电化身'], [4350, '不知疲倦'], [5050, '传奇'], [5800, '汪界传奇'], [6600, '万狗之王']];
const KEY_ACH = 'mio.ach.seen.v1';
const APP_VERSION = 43;   // keep in step with VERSION in sw.js
let achCache = null;
function achievements() {
  const sig = [S.speedUnit, S.goalKm, S.goalMin, S.goalWalks, D.places.size].join('|');
  if (achCache && achCache.acts === D.acts && achCache.sig === sig) return achCache.out;
  const acts = D.acts.slice().sort((x, y) => x.start - y.start), walks = acts.filter(isWalk), live = acts.filter(a => a.live);
  const days = [...D.days.values()].filter(d => d.walks.length).sort((x, y) => x.key < y.key ? -1 : 1);
  const noon = k => dayStart(k) + 43200e3;
  const tod = t => { const d = LD(t); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
  const weekOf = k => addDays(k, -((keyDate(k).getUTCDay() + 6) % 7));   // the Monday of that week
  const spr = a => a.sprints || [];
  const W = f => walks.map(a => ({ t: a.start, v: f(a), a }));              // one event per walk
  const Lv = f => live.map(a => ({ t: a.start, v: f(a), a }));              // ...per walk with live tracking
  const Dy = f => days.map(d => ({ t: noon(d.key), v: f(d), day: d.key })); // ...per day with a walk
  const weeks = new Map(); days.forEach(d => { const w = weekOf(d.key); if (!weeks.has(w)) weeks.set(w, new Set()); weeks.get(w).add(keyDate(d.key).getUTCDay()); });
  const Wk = f => [...weeks].map(([w, set]) => ({ t: noon(addDays(w, 6)), v: f(set), day: addDays(w, 6) }));
  const fam = [];
  // kind 'cum': values add up; 'best': the largest so far counts.  tiers: [need, title, number on the medal, lettering]
  const F = (id, cat, tone, icon, kind, ev, tiers, o) => {
    let have = 0; const at = [];
    for (const e of ev) { have = kind === 'cum' ? have + e.v : Math.max(have, e.v); while (at.length < tiers.length && have >= tiers[at.length][0] - 1e-9) at.push(e); }
    fam.push({ id, cat, tone, icon, kind, tiers, have, at, ...o });
  };
  const km = (n, title, val, en) => [n * 1000, title, val || String(n), en];
  const N = (n, title) => [n, title, String(n)];
  const aKm = x => distText(x), aN = u => x => `${Math.ceil(x)} ${u}`, aT = x => durText(Math.ceil(x / 60) * 60);
  const U = S.speedUnit === 'mph', K = SPK(), su = spU();
  const sp = (kmh, mph, title) => { const x = U ? mph : kmh; return [x / K - 1e-6, title, String(x)]; };

  // --- distance ---
  F('dist', 'dist', 'sage', IC.route, 'cum', W(a => a.distance), [km(5, '5 公里'), km(10, '10 公里'), km(21.0975, '半程马拉松', '21.1', 'HALF'), km(42.195, '全程马拉松', '42.2', 'MARATHON'), km(100, '百公里'), km(200, '两百公里'), km(300, '三百公里'), km(500, '千里之行'), km(1000, '万水千山')],
    { name: '累计距离', unit: 'km', amt: aKm, cur: distText, desc: t => `所有运动加起来走满 ${t[2]} 公里。` });
  F('far', 'dist', 'sage', IC.flag, 'best', W(a => a.distance), [km(1, '一公里'), km(2, '两公里'), km(3, '三公里'), km(4, '四公里'), km(5, '五公里远征'), km(8, '长途跋涉')],
    { name: '单次最远', unit: 'km', amt: aKm, cur: distText, desc: t => `一次运动走满 ${t[2]} 公里。` });
  F('day', 'dist', 'sage', IC.sun, 'best', Dy(d => d.dist), [km(2, '充实的一天'), km(3, '一天三公里'), km(5, '一天五公里'), km(8, '一天八公里'), km(10, '一天十公里')],
    { name: '一天最远', unit: 'km', amt: aKm, cur: distText, desc: t => `一天之内走满 ${t[2]} 公里。` });
  { const tot = new Map(); F('week', 'dist', 'sage', IC.cal, 'best', Dy(d => { const w = weekOf(d.key); tot.set(w, (tot.get(w) || 0) + d.dist); return tot.get(w); }), [km(10, '一周十公里'), km(15, '一周十五公里'), km(20, '一周二十公里'), km(30, '一周三十公里'), km(50, '一周五十公里')],
    { name: '一周距离', unit: 'km', amt: aKm, cur: distText, desc: t => `周一到周日加起来走满 ${t[2]} 公里。` }); }
  { const tot = new Map(); F('month', 'dist', 'sage', IC.cal, 'best', Dy(d => { const m = d.key.slice(0, 7); tot.set(m, (tot.get(m) || 0) + d.dist); return tot.get(m); }), [km(30, '月行三十公里'), km(50, '月行五十公里'), km(100, '月行百公里'), km(150, '月行一百五'), km(200, '月行两百公里')],
    { name: '一个月的距离', unit: 'km', amt: aKm, cur: distText, desc: t => `一个自然月里走满 ${t[2]} 公里。` }); }

  // --- speed ---
  F('vmax', 'speed', 'graphite', IC.bolt, 'best', live.map(a => ({ t: a.maxAt || a.start, v: a.maxV, a })), [sp(15, 10, '小跑腿'), sp(20, 12, '加速度'), sp(25, 15, '一阵风'), sp(30, 18, '闪电'), sp(35, 22, '追风'), sp(40, 25, '风驰电掣'), sp(45, 28, '超越极限')],
    { name: '最高速度', unit: su, amt: x => `${(x * K).toFixed(1)} ${su}`, cur: spdText, desc: t => `跑出 ${t[2]} ${su} 以上的速度。` });
  { const fv = (U ? 18 : 30) / K; F('fast', 'speed', 'graphite', IC.run, 'cum', Lv(a => a.maxV >= fv ? 1 : 0), [N(1, '破风'), N(5, '破风五次'), N(10, '破风十次'), N(25, '破风常客'), N(50, '破风专家'), N(100, '破风大师')],
    { name: `跑过 ${U ? 18 : 30} ${su} 的运动`, unit: '次', amt: aN('次'), cur: v => v + ' 次', desc: t => `有 ${t[2]} 次运动的最高速度超过 ${U ? 18 : 30} ${su}。` }); }
  { let best = 0; F('rb', 'speed', 'graphite', IC.trophy, 'cum', Lv(a => { const v = best > 0 && a.maxV > best ? 1 : 0; best = Math.max(best, a.maxV); return v; }), [N(1, '刷新纪录'), N(3, '再创新高'), N(5, '纪录粉碎机'), N(10, '不断突破')],
    { name: '刷新速度纪录', unit: '次', unitEn: 'RECORDS', amt: aN('次'), cur: v => v + ' 次', desc: t => `把自己的最高速度纪录刷新了 ${t[2]} 次。` }); }

  // --- sprints ---
  F('spr', 'sprint', 'oxblood', IC.bolt, 'cum', Lv(a => spr(a).length), [N(50, '五十次冲刺'), N(100, '百次冲刺'), N(250, '冲刺达人'), N(500, '五百次冲刺'), N(1000, '千次冲刺'), N(2000, '两千次冲刺'), N(5000, '五千次冲刺')],
    { name: '累计冲刺', unit: '次', unitEn: 'SPRINTS', amt: aN('次'), cur: v => v + ' 次', desc: t => `冲刺累计 ${t[2]} 次。` });
  F('sprlen', 'sprint', 'oxblood', IC.run, 'best', Lv(a => Math.max(0, ...spr(a).map(s => s.dist))), [N(50, '五十米冲刺'), N(100, '百米飞狗'), N(150, '一百五十米'), N(200, '两百米冲刺'), N(300, '三百米长冲'), N(400, '一圈操场')],
    { name: '最长的一次冲刺', unit: 'm', amt: x => `${Math.ceil(x)} m`, cur: distText, desc: t => `一口气冲刺 ${t[2]} 米以上。` });
  F('sprn', 'sprint', 'oxblood', IC.bolt, 'best', Lv(a => spr(a).length), [N(10, '十连冲'), N(20, '二十连冲'), N(30, '三十连冲'), N(45, '停不下来'), N(60, '永动机'), N(80, '八十连冲'), N(100, '百连冲')],
    { name: '一次运动里的冲刺', unit: '次', unitEn: 'SPRINTS', amt: aN('次'), cur: v => v + ' 次', desc: t => `一次运动里冲刺 ${t[2]} 次以上。` });
  F('sprdist', 'sprint', 'oxblood', IC.route, 'cum', Lv(a => spr(a).reduce((s, x) => s + x.dist, 0)), [km(1, '冲刺一公里'), km(5, '冲刺五公里'), km(10, '冲刺十公里'), km(25, '冲刺二十五公里'), km(50, '冲刺五十公里'), km(100, '冲刺一百公里')],
    { name: '累计冲刺距离', unit: 'km', amt: aKm, cur: distText, desc: t => `所有冲刺加起来跑满 ${t[2]} 公里。` });

  // --- habit ---
  { let run = 0, prev = null; F('streak', 'habit', 'ochre', IC.flame, 'best', Dy(d => { run = prev && addDays(prev, 1) === d.key ? run + 1 : 1; prev = d.key; return run; }), [N(3, '三天热身'), N(7, '一周不落'), N(14, '两周不落'), N(30, '整月不落'), N(60, '六十天不落'), N(100, '百日不落'), N(365, '全年无休')],
    { name: '连续运动', unit: '天', amt: aN('天'), cur: v => v + ' 天', desc: t => `连续 ${t[2]} 天每天都出门运动。` }); }
  F('days', 'habit', 'ochre', IC.cal, 'cum', Dy(() => 1), [N(10, '十天'), N(30, '三十天'), N(50, '五十天'), N(100, '一百天'), N(200, '两百天'), N(365, '三百六十五天')],
    { name: '运动天数', unit: '天', amt: aN('天'), cur: v => v + ' 天', desc: t => `一共有 ${t[2]} 天出门运动。` });
  F('walks', 'habit', 'ochre', IC.paw, 'cum', W(() => 1), [N(10, '十次出门'), N(25, '二十五次出门'), N(50, '五十次出门'), N(100, '百次出门'), N(250, '两百五十次'), N(500, '五百次出门'), N(1000, '千次出门')],
    { name: '运动次数', unit: '次', unitEn: 'WALKS', amt: aN('次'), cur: v => v + ' 次', desc: t => `一共出门运动 ${t[2]} 次。` });
  F('hours', 'habit', 'ochre', IC.clock, 'cum', W(a => a.movingTime), [[5 * 3600, '五小时', '5'], [10 * 3600, '十小时', '10'], [24 * 3600, '一整天', '24'], [50 * 3600, '五十小时', '50'], [100 * 3600, '一百小时', '100'], [200 * 3600, '两百小时', '200']],
    { name: '累计运动时间', unit: '小时', unitEn: 'HOURS', amt: aT, cur: durText, desc: t => `真正在动的时间加起来满 ${t[2]} 小时。` });
  F('perfect', 'habit', 'ochre', IC.trophy, 'cum', Dy(d => fracs(d).every(x => x >= 1) ? 1 : 0), [N(1, '完美一天'), N(5, '五个完美日'), N(10, '十个完美日'), N(30, '三十个完美日'), N(100, '一百个完美日')],
    { name: '三个圆环全满的日子', unit: '天', amt: aN('天'), cur: v => v + ' 天', desc: t => `有 ${t[2]} 天把距离、活动、散步三个圆环全部合上。` });
  { let run = 0, prev = null; F('goal', 'habit', 'ochre', IC.flag, 'best', Dy(d => { const ok = fracs(d)[0] >= 1; run = ok ? (prev && addDays(prev, 1) === d.key ? run + 1 : 1) : 0; prev = ok ? d.key : null; return run; }), [N(3, '三天达标'), N(7, '七天达标'), N(14, '十四天达标'), N(30, '三十天达标')],
    { name: '连续完成距离目标', unit: '天', amt: aN('天'), cur: v => v + ' 天', desc: t => `连续 ${t[2]} 天完成每天的距离目标。` }); }
  F('fullweek', 'habit', 'ochre', IC.cal, 'cum', Wk(set => set.size === 7 ? 1 : 0), [N(1, '全勤周'), N(4, '全勤一个月'), N(12, '全勤一个季度'), N(26, '全勤半年'), N(52, '全勤一年')],
    { name: '全勤的星期', unit: '周', unitEn: 'WEEKS', amt: aN('周'), cur: v => v + ' 周', desc: t => `有 ${t[2]} 个星期从周一到周日天天出门。` });

  // --- time of day ---
  F('early', 'time', 'graphite', IC.sun, 'cum', W(a => { const s = tod(a.start); return s >= 240 && s < 450 ? 1 : 0; }), [N(1, '早起的狗'), N(5, '晨练常客'), N(20, '晨练达人'), N(50, '日出守望者'), N(100, '一百个清晨')],
    { name: '7:30 之前出门', unit: '次', unitEn: 'MORNINGS', amt: aN('次'), cur: v => v + ' 次', desc: t => `早上 7:30 之前出门运动 ${t[2]} 次。` });
  F('night', 'time', 'navy', IC.moon, 'cum', W(a => { const e = tod(a.end); return e >= 1260 || (e < 240 && a.end - a.start < 6 * 3600e3) ? 1 : 0; }), [N(1, '夜游'), N(5, '夜猫子'), N(20, '月光漫步'), N(50, '守夜者'), N(100, '一百个夜晚')],
    { name: '晚上 9 点以后还在外面', unit: '次', unitEn: 'NIGHTS', amt: aN('次'), cur: v => v + ' 次', desc: t => `晚上 9 点以后还在外面 ${t[2]} 次。` });
  F('long', 'time', 'navy', IC.clock, 'best', W(a => a.movingTime), [[20 * 60, '二十分钟', '20'], [30 * 60, '半小时', '30'], [45 * 60, '三刻钟', '45'], [60 * 60, '一小时', '60'], [90 * 60, '一个半小时', '90'], [120 * 60, '两小时', '120']],
    { name: '一次运动的时间', unit: '分钟', amt: aT, cur: durText, desc: t => `一次运动里真正在动的时间超过 ${t[2]} 分钟。` });
  F('triple', 'time', 'navy', IC.paw, 'cum', Dy(d => d.walks.length >= 3 ? 1 : 0), [N(1, '一天三遛'), N(5, '三遛五天'), N(20, '三遛二十天'), N(50, '三遛五十天')],
    { name: '一天出门三次以上', unit: '天', amt: aN('天'), cur: v => v + ' 天', desc: t => `有 ${t[2]} 天出门运动三次以上。` });
  F('weekend', 'time', 'navy', IC.cal, 'cum', Wk(set => set.has(6) && set.has(0) ? 1 : 0), [N(1, '周末双打'), N(4, '周末不宅'), N(12, '周末战士'), N(26, '半年周末'), N(52, '全年周末')],
    { name: '周六周日都出门的周末', unit: '个', unitEn: 'WEEKENDS', amt: aN('个'), cur: v => v + ' 个', desc: t => `有 ${t[2]} 个周末，周六周日两天都出门。` });

  // --- places ---
  F('park', 'explore', 'terracotta', IC.paw, 'cum', W(a => placeOf(a)?.dog ? 1 : 0), [N(1, '初访狗公园'), N(5, '狗公园常客'), N(10, '狗公园熟客'), N(25, '狗公园红人'), N(50, '狗公园之星'), N(100, '狗公园传奇')],
    { name: '去狗公园', unit: '次', unitEn: 'VISITS', amt: aN('次'), cur: v => v + ' 次', desc: t => `去狗公园玩 ${t[2]} 次（需要打开「自动识别地点」）。` });
  { const seen = new Set(); F('places', 'explore', 'terracotta', IC.pin, 'best', W(a => { const p = placeOf(a); if (p) seen.add(p.name); return seen.size; }), [N(1, '第一个地方'), N(2, '两个地方'), N(3, '三个地方'), N(5, '五个地方'), N(10, '十个地方'), N(20, '二十个地方')],
    { name: '去过的公园和地点', unit: '个', unitEn: 'PLACES', amt: aN('个'), cur: v => v + ' 个', desc: t => `在 ${t[2]} 个不同的公园或地点运动过（需要打开「自动识别地点」）。` }); }
  F('away', 'explore', 'terracotta', IC.flag, 'best', W(a => D.A && D.A.home ? E.hav(feats(a).mid, D.A.home) : 0), [km(1, '走出小区'), km(5, '五公里外'), km(10, '十公里外'), km(25, '跨城'), km(50, '百里之外'), km(100, '远行'), km(500, '千里之外')],
    { name: '离家最远的一次运动', unit: 'km', amt: aKm, cur: distText, desc: t => `在离家 ${t[2]} 公里以外的地方运动。` });

  // --- for fun: hidden until the first one is earned ---
  F('zoom', 'fun', 'oxblood', IC.run, 'cum', W(a => a.live && a.distance >= 1000 && feats(a).ratio >= 40 ? 1 : 0), [N(1, '原地陀螺'), N(5, '陀螺五转'), N(20, '永动陀螺')],
    { name: '在一小块地方跑出一公里', unit: '次', amt: aN('次'), cur: v => v + ' 次', hidden: true, hint: '在一小块地方里跑出很远的路。', desc: t => `在一小块地方里来回跑出一公里以上，${t[2]} 次。` });
  F('combo', 'fun', 'oxblood', IC.bolt, 'cum', W(a => { const s = spr(a); for (let i = 4; i < s.length; i++) if (s[i].t0 - s[i - 4].t0 <= 180e3) return 1; return 0; }), [N(1, '连珠炮'), N(10, '连珠炮十发'), N(50, '停不下来的连珠炮')],
    { name: '三分钟内冲刺五次', unit: '次', amt: aN('次'), cur: v => v + ' 次', hidden: true, hint: '短时间里连着冲刺好几次。', desc: t => `三分钟之内连着冲刺五次，这样的运动有 ${t[2]} 次。` });
  F('quick', 'fun', 'graphite', IC.bolt, 'cum', W(a => spr(a).some(s => s.t0 - a.start <= 60e3) ? 1 : 0), [N(1, '开门就冲'), N(10, '急性子'), N(50, '迫不及待')],
    { name: '出门一分钟内就冲刺', unit: '次', amt: aN('次'), cur: v => v + ' 次', hidden: true, hint: '一出门就按捺不住。', desc: t => `出门不到一分钟就开始冲刺，${t[2]} 次。` });
  F('zen', 'fun', 'sage', IC.paw, 'cum', W(a => a.live && a.movingTime >= 1200 && !spr(a).length ? 1 : 0), [N(1, '佛系散步'), N(10, '淡定'), N(30, '禅师')],
    { name: '二十分钟以上、一次都不冲刺', unit: '次', amt: aN('次'), cur: v => v + ' 次', hidden: true, hint: '慢慢走，一次也不跑。', desc: t => `走了二十分钟以上却一次都没冲刺，${t[2]} 次。` });
  F('midnight', 'fun', 'navy', IC.moon, 'cum', W(a => hourOf(a.start) < 4 || (dayKey(a.start) !== dayKey(a.end) && a.end - a.start < 6 * 3600e3) ? 1 : 0), [N(1, '午夜漫步'), N(5, '午夜常客'), N(20, '不眠之夜')],
    { name: '过了半夜还在外面', unit: '次', amt: aN('次'), cur: v => v + ' 次', hidden: true, hint: '很晚很晚的时候。', desc: t => `过了半夜十二点还在外面，${t[2]} 次。` });
  F('allday', 'fun', 'terracotta', IC.sun, 'cum', Dy(d => new Set(d.walks.map(a => { const h = hourOf(a.start); return h < 11 ? 0 : h < 17 ? 1 : 2; })).size === 3 ? 1 : 0), [N(1, '早中晚'), N(10, '一日三餐'), N(30, '全天候')],
    { name: '上午、下午、晚上都出门的一天', unit: '天', amt: aN('天'), cur: v => v + ' 天', hidden: true, hint: '一天里三个时段都出门。', desc: t => `上午、下午、晚上都出门运动的日子有 ${t[2]} 天。` });

  // --- what the page shows ---
  const recent = Date.now() - 3 * 86400e3;
  // one tier as a medal
  const tierOf = (f, i, earned) => ({ id: `a-${f.id}`, key: `${f.id}:${i}`, fam: f, cat: f.cat, tone: f.tone, hue: f.id, icon: f.icon, title: f.tiers[i][1], val: f.tiers[i][2], unit: f.unit, unitEn: f.tiers[i][3] || f.unitEn, locked: !earned, e: earned ? f.at[i] : null, pts: 10 * (i + 1) });
  let xp = 0, total = 0; const earned = [];
  const list = fam.map(f => {
    const n = f.at.length, T = f.tiers.length, next = n < T ? f.tiers[n] : null, secret = !!f.hidden && !n, e = n ? f.at[n - 1] : null;
    total += T; for (let i = 0; i < n; i++) { const t = tierOf(f, i, true); xp += t.pts; earned.push(t); }
    const base = f.kind === 'cum' && n ? f.tiers[n - 1][0] : 0;
    const prog = next ? Math.max(0, Math.min(1, (f.have - base) / (next[0] - base))) : 1, amt = next ? f.amt(Math.max(0, next[0] - f.have)) : '';
    const o = tierOf(f, Math.max(0, n - 1), n > 0);
    return { ...o, tier: n, tiers: T, prog, secret, next, amt, isNew: !!e && e.t >= recent,
      ...(secret ? { title: '？？？', val: '?', unit: '', unitEn: '', icon: null } : {}),
      tileSub: secret ? '隐藏成就' : !n ? `还差 ${amt}` : next ? `再 ${amt}${/[A-Za-z]$/.test(amt) ? ' ' : ''}升级` : '已满级',
      sub: secret ? '隐藏成就 · 还没发现' : n ? `${mdKey(dayKey(e.t))}获得 · 第 ${n} / ${T} 级` : `还没获得 · 还差 ${amt}`,
      desc: secret ? `提示：${f.hint}` : f.desc(f.tiers[Math.max(0, n - 1)]),
      go: e && e.a ? `#/walk/${e.a.start}` : e && e.day ? `#/today/${e.day}` : null, goLabel: e && e.a ? '查看这次运动' : '查看这一天' };
  });
  earned.sort((x, y) => y.e.t - x.e.t);
  let li = 0; while (li + 1 < ACH_LEVELS.length && xp >= ACH_LEVELS[li + 1][0]) li++;
  const level = { n: li + 1, title: ACH_LEVELS[li][1], from: ACH_LEVELS[li][0], next: ACH_LEVELS[li + 1] || null };
  const nextUp = list.filter(o => o.next && !o.secret && o.prog > 0).sort((x, y) => y.prog - x.prog).slice(0, 6);
  const out = { list, earned, xp, total, level, nextUp, tierOf };
  achCache = { acts: D.acts, sig, out };
  return out;
}
// the achievements this walk unlocked (shown on its own page)
const achOfWalk = a => achievements().earned.filter(t => t.e.a === a);
// a pop-up for what was unlocked since the app was last looked at
function achCelebrate(fromRecords) {
  if (D.demo || !D.acts.length || document.querySelector('dialog[open]')) return;
  const A = achievements(), ids = A.earned.map(t => t.key);
  const seen = ls.get(KEY_ACH);
  if (!Array.isArray(seen)) { ls.set(KEY_ACH, ids); return; }   // first time: nothing to announce
  const had = new Set(seen), fresh = A.earned.filter(t => !had.has(t.key)).sort((x, y) => y.pts - x.pts);
  if (ids.length !== seen.length || fresh.length) ls.set(KEY_ACH, ids);
  if (!fresh.length) return;
  const top = fresh[0], more = fresh.slice(1, 7), d = document.createElement('dialog');
  d.className = 'awardsheet celebrate';
  d.style.setProperty('--c', toneColor(top.hue, top.tone));
  d.innerHTML = `<p class="cel-eye">${fresh.length > 1 ? `解锁了 ${fresh.length} 个新成就` : '新成就'}</p>
    <div class="sh-medal">${medal(top, 176)}</div>
    <h3>${esc(top.title)}</h3><p class="sh-desc">${esc(top.fam.desc(top.fam.tiers[+top.key.split(':')[1]]))}</p>
    ${more.length ? `<div class="cel-more">${more.map(t => `<span>${medal(t, 54)}<small>${esc(t.title)}</small></span>`).join('')}</div>${fresh.length > 7 ? `<p class="sh-sub">还有 ${fresh.length - 7} 个</p>` : ''}` : ''}
    <div class="bar">${fromRecords ? '' : '<button class="btn secondary" type="button" data-go="#/records">看全部成就</button>'}<button class="btn" type="button" data-close>太棒了</button></div>`;
  document.body.appendChild(d);
  d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close],[data-go]')) { d.close(); d.remove(); } });
  d.addEventListener('cancel', () => d.remove());
  d.showModal();
  const sm = d.querySelector('.sh-medal'); sm.tabIndex = -1; sm.focus({ preventScroll: true }); d.scrollTop = 0;
}

let recCat = 'all';
let recRingMode = 'week';
function viewRecords() {
  const R = records();
  const when = a => `${mdKey(dayKey(a.start))} · ${esc(actName(a))}`;
  if (!R.speed && !R.farthest) {
    root.innerHTML = banners() + head(`${S.name} 的个人最佳`, '纪录') + `<div class="card empty"><b>还没有纪录。</b>遛 ${esc(S.name)} 时在 Tractive 里打开 LIVE，这里会记下最快速度、最长冲刺和最远的一次。</div>`;
    return;
  }
  const recent = Date.now() - 3 * 86400e3;
  // personal records as medals
  const recs = [];
  const add = (o, a) => recs.push({ ...o, date: a ? dateEn(a.start) : '', isNew: a && a.start >= recent, tileSub: o.tileSub || (a ? mdKey(dayKey(a.start)) : ''), go: o.go !== undefined ? o.go : a ? `#/walk/${a.start}` : null });
  if (R.speed) {
    const v = R.speed.v, jog = v / 2.78, bolt = v / (100 / 9.58), a = R.speed.a;
    add({ id: 'r-speed', title: '最快速度', hue: 'speed', record: true, icon: IC.bolt, val: spd(v), unit: spU(),
      sub: `${when(a)}${a.maxAt ? ' · ' + hm(a.maxAt) : ''}`,
      desc: jog >= 1.5 ? `是人慢跑速度的 ${jog.toFixed(1)} 倍，${bolt >= 1 ? '比博尔特百米的平均速度还快' : `相当于博尔特百米平均速度的 ${Math.round(bolt * 100)}%`}。` : '',
      viz: `<div class="gaugebox">${gauge(v)}</div>` }, a);
  }
  if (R.sprint) {
    const { a, sp } = R.sprint, [v, u] = distParts(sp.dist);
    add({ id: 'r-sprint', title: '最长冲刺', hue: 'sprint', record: true, icon: IC.run, val: v, unit: u, sub: when(a),
      desc: `一口气跑了 ${durText(sp.dur)}，一直快过 ${Math.round(E.CFG.sprintV * SPK())} ${spU()}，最快 ${spdText(sp.vmax)}。${sp.dist >= 100 ? `差不多 ${(sp.dist / 100).toFixed(1)} 个百米跑道。` : ''}下面是这段冲刺的路线。`, viz: vizSprint(a, sp) }, a);
  }
  if (R.running) {
    const a = R.running.a, [v, u] = distParts(R.running.v);
    add({ id: 'r-run', title: '跑得最多', hue: 'run', record: true, icon: IC.paw, val: v, unit: u, sub: when(a),
      desc: `一次运动里 ${(a.sprints || []).length} 段快跑加起来的距离。图上加粗的就是快跑的路段。`, viz: vizRoute(a, a.sprints) }, a);
  }
  if (R.farthest) {
    const a = R.farthest.a, [v, u] = distParts(R.farthest.v);
    add({ id: 'r-far', title: '最远一次', hue: 'far', record: true, icon: IC.route, val: v, unit: u, sub: when(a),
      desc: `运动时间 ${durText(a.movingTime)}，平均 ${spdText(a.avgMoving)}。`, viz: vizRoute(a, null) }, a);
  }
  if (R.longest) {
    const a = R.longest.a;
    add({ id: 'r-long', title: '最长时间', hue: 'long', record: true, icon: IC.clock, val: String(Math.round(R.longest.v / 60)), unit: '分钟', sub: when(a),
      desc: `真正在动的时间 ${durText(R.longest.v)}，加上停下来闻闻看看，一共在外面 ${durText(a.duration)}。`, viz: vizClock(R.longest.v) }, a);
  }
  if (R.mostSprints) {
    const a = R.mostSprints.a;
    add({ id: 'r-many', title: '冲刺最多', hue: 'many', record: true, icon: IC.bolt, val: String(R.mostSprints.v), unit: '次', unitEn: 'SPRINTS', unitEn: 'SPRINTS', unitEn: 'SPRINTS', unitEn: 'SPRINTS', unitEn: 'SPRINTS', unitEn: 'SPRINTS', unitEn: 'SPRINTS', sub: when(a),
      desc: `一次运动里冲刺了 ${R.mostSprints.v} 次，每个点是一次。`, viz: vizDots(R.mostSprints.v) }, a);
  }
  if (R.bestDay) {
    const d = R.bestDay, [v, u] = distParts(d.dist);
    recs.push({ id: 'r-day', title: '一天最远', hue: 'day', record: true, icon: IC.sun, val: v, unit: u, isNew: dayStart(d.key) >= recent - 86400e3,
      tileSub: mdKey(d.key), date: dateEn(dayStart(d.key) + 43200e3), sub: `${mdKey(d.key)} ${wdKey(d.key)} · ${d.walks.length} 次运动`, desc: '这一天的三个圆环：距离、活动和散步次数。',
      viz: `<div class="sh-rings">${ringsSVG(fracs(d), 120, 14, 3)}</div>`, go: `#/today/${d.key}`, goLabel: '查看这一天' });
  }
  if (R.streak) recs.push({ id: 'r-streak', title: '连续运动', hue: 'streak', record: true, icon: IC.flame, val: String(R.streak), unit: '天', unitEn: 'DAYS', unitEn: 'DAYS', unitEn: 'DAYS', unitEn: 'DAYS', unitEn: 'DAYS', unitEn: 'DAYS', unitEn: 'DAYS',
    tileSub: R.streakNow === R.streak ? '还在继续' : `现在 ${R.streakNow} 天`, sub: R.streakNow === R.streak ? '每天都出门了，还在继续' : R.streakNow ? `现在连续 ${R.streakNow} 天` : '',
    desc: '每天至少出门运动一次。下面是最近四周，填满的是出门的日子。', viz: vizStreak(), go: null });
  // achievements: earned first (newest first), then the ones in progress, hidden ones last
  const A = achievements(), ach = A.list.slice().sort((x, y) => (x.locked - y.locked) || (x.secret - y.secret) || (x.locked ? y.prog - x.prog : y.e.t - x.e.t));
  const awards = new Map([...recs, ...ach].map(o => [o.id, o]));
  const lv = A.level, lvp = lv.next ? (A.xp - lv.from) / (lv.next[0] - lv.from) : 1, CL = 2 * Math.PI * 34;
  const levelCard = `<section class="card lvcard"><div class="lvring"><svg viewBox="0 0 80 80" aria-hidden="true"><circle cx="40" cy="40" r="34" fill="none" style="stroke:var(--line)" stroke-width="7"/><circle cx="40" cy="40" r="34" fill="none" stroke="#c7a45a" stroke-width="7" stroke-linecap="round" stroke-dasharray="${(CL * Math.max(.02, lvp)).toFixed(1)} ${CL.toFixed(1)}" transform="rotate(-90 40 40)"/></svg><div><small>LV</small><b>${lv.n}</b></div></div>
    <div class="lvinfo"><h2>${esc(lv.title)}</h2><p>奖章 <b>${A.earned.length}</b> / ${A.total} · <b>${A.xp}</b> 分</p><p class="lvnext">${lv.next ? `再 ${lv.next[0] - A.xp} 分升到 Lv.${lv.n + 1} ${esc(lv.next[1])}` : '已经是最高等级'}</p></div></section>`;
  const mini = (o, sub) => `<button class="mini" type="button" data-award="${o.id}">${medal(o, 76)}<b>${esc(o.title)}</b><small>${sub}</small></button>`;
  const nextRow = A.nextUp.length ? `<h2 class="sec-title">快到手了<small>往左滑看更多</small></h2><div class="hrow">${A.nextUp.map(o => mini({ ...A.tierOf(o.fam, o.tier, false), prog: o.prog }, `还差 ${esc(o.amt)}`)).join('')}</div>` : '';
  const recentRow = A.earned.length ? `<h2 class="sec-title">最近获得<small>最新的 ${Math.min(12, A.earned.length)} 枚</small></h2><div class="hrow">${A.earned.slice(0, 12).map(t => mini(t, mdKey(dayKey(t.e.t)))).join('')}</div>` : '';
  const catBar = `<div class="catbar" role="group" aria-label="成就分类">${[['all', '全部'], ...ACH_CATS].map(([k, l]) => { const xs = ach.filter(o => k === 'all' || o.cat === k); return `<button type="button" data-cat="${k}" aria-pressed="${k === recCat}">${l}<small>${xs.reduce((n, o) => n + o.tier, 0)}/${xs.reduce((n, o) => n + o.tiers, 0)}</small></button>`; }).join('')}</div>`;

  // rings: the best of the last 7 days (or today) against the three all-time records
  let ringsCard = '';
  const ringsBody = () => {
    const tk = todayKey(), n = recRingMode === 'today' ? 1 : 7;
    const days = []; for (let i = 0; i < n; i++) days.push(dayOf(addDays(tk, -i)));
    const best = (f) => Math.max(0, ...days.map(f));
    const rows = [
      ['var(--k1)', '速度', best(d => d.maxV), R.speed.v, spdText],
      ['var(--k2)', '一天距离', best(d => d.dist), R.bestDay.dist, distText],
      ['var(--k3)', '冲刺', best(d => Math.max(0, ...d.acts.flatMap(a => (a.sprints || []).map(s => s.dist)))), R.sprint ? R.sprint.sp.dist : 0, distText],
    ];
    const fr = rows.map(r => r[3] > 0 ? r[2] / r[3] : 0);
    return `<div class="kr">${ringsSVG(fr, 156, 17, 3, '', ['var(--k1)', 'var(--k2)', 'var(--k3)'])}</div>
      <div class="kleg">${rows.map(([c, l, x, rec, fmt], i) => `<div style="--c:${c}"><div class="kl"><i></i>${l}${fr[i] >= 0.999 ? '<span class="kbadge">纪录</span>' : ''}</div><div class="kv">${x > 0 ? fmt(x) : '—'}</div><div class="ks">纪录 ${fmt(rec)} · ${Math.round(Math.min(fr[i], 9.99) * 100)}%</div></div>`).join('')}</div>`;
  };
  if (R.speed && R.bestDay) {
    ringsCard = `<section class="card kcard"><div class="kh"><h2>离纪录有多远</h2><div class="seg" role="group" aria-label="比较范围">${[['week', '最近 7 天'], ['today', '今天']].map(([k, l]) => `<button type="button" data-rmode="${k}" aria-pressed="${recRingMode === k}">${l}</button>`).join('')}</div></div>
      <div class="kring" id="kring">${ringsBody()}</div>
      <div class="chips"><span>从 ${mdKey(dayKey(R.tot.since))}起</span><span><b>${R.tot.n}</b> 次运动</span><span><b>${distText(R.tot.dist)}</b></span><span><b>${R.tot.sprints}</b> 次冲刺</span></div></section>`;
  }
  // fun facts around the 24-hour dial
  const facts = [];
  const places = new Map();
  D.acts.filter(isWalk).forEach(a => { const p = placeOf(a), w = p ? p.label : nearHome(a) ? '家附近' : null; if (w) places.set(w, (places.get(w) || 0) + 1); });
  const away = [...places].sort((x, y) => y[1] - x[1]).find(([w]) => w !== '家附近');
  if (away && away[1] >= 2) facts.push(['var(--k2)', IC.pin, `最常去 <b>${esc(away[0])}</b>，去了 ${away[1]} 次`]);
  if (R.earliest) facts.push(['#f2a100', IC.sun, `最早 <b>${hm(R.earliest.a.start)}</b> 就出门了（${esc(mdKey(dayKey(R.earliest.a.start)))}）`]);
  if (R.latest && R.latest.a !== R.earliest?.a) facts.push(['#4b52c9', IC.moon, `最晚到 <b>${hm(R.latest.a.end)}</b> 才回家（${esc(mdKey(dayKey(R.latest.a.end)))}）`]);
  const walksAll = D.acts.filter(isWalk);
  const clockCard = walksAll.length ? `<section class="card"><h2>什么时候出门</h2><p class="hint">每一段是一次运动，颜色越深的时段出门越多</p>
      <div class="dialwrap">${dial24(walksAll)}<div class="dialc">${R.slot ? `<small>最常在</small><b>${R.slot[0]}</b><small>${R.slot[1]} / ${R.tot.n} 次</small>` : ''}</div></div>
      ${facts.length ? `<ul class="facts">${facts.map(([c, ic, f]) => `<li style="--c:${c}"><span class="chip">${ic}</span><span>${f}</span></li>`).join('')}</ul>` : ''}</section>` : '';
  root.innerHTML = banners() + head(`${S.name} 的个人最佳`, '纪录') + levelCard + nextRow + recentRow + ringsCard +
    `<h2 class="sec-title">个人纪录<small>点奖章看详情</small></h2><div class="awards">${recs.map(awardTile).join('')}</div>` +
    `<h2 class="sec-title">成就<small>${A.list.length} 个系列 · ${A.total} 枚奖章</small></h2>${catBar}<div class="awards" id="achGrid">${ach.map(awardTile).join('')}</div>` + clockCard +
    `<p class="group-foot" style="margin-top:4px">速度、距离和冲刺都来自还原出来的运动：用项圈的速度读数和 GPS 位置一起，算出每一秒最可能的位置和速度。冲刺：至少 ${E.CFG.sprintMin} 秒都快过 ${Math.round(E.CFG.sprintV * SPK())} ${spU()}。速度纪录只算打开 LIVE 的运动。</p>`;
  root.querySelectorAll('[data-rmode]').forEach(b => b.addEventListener('click', () => { recRingMode = b.dataset.rmode; root.querySelectorAll('[data-rmode]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); $('#kring').innerHTML = ringsBody(); }));
  root.querySelectorAll('[data-award]').forEach(b => b.addEventListener('click', () => { const o = awards.get(b.dataset.award); if (o) awardSheet(o); }));
  const pick = () => { root.querySelectorAll('.catbar [data-cat]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.cat === recCat))); root.querySelectorAll('#achGrid .award').forEach(x => { x.hidden = recCat !== 'all' && x.dataset.cat !== recCat; }); };
  root.querySelectorAll('.catbar [data-cat]').forEach(b => b.addEventListener('click', () => { recCat = b.dataset.cat; pick(); }));
  pick();
}

// ---------- view: settings ----------
function viewSettings() {
  const tzs = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return ['Asia/Shanghai', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Europe/London', 'UTC']; } })();
  const syncRow = D.synced.length ? `<div class="row file"><div><div class="nm">Tractive 自动同步</div><span class="sub">${D.synced.length} 天 · ${esc(mdKey(D.synced[0].name.slice(-10)))} 至 ${esc(mdKey(D.synced[D.synced.length - 1].name.slice(-10)))}</span></div></div>` : '';
  const fileRows = syncRow + D.files.map(f => `<div class="row file"><div><div class="nm">${esc(f.name)}</div><span class="sub">${esc(mdKey(dayKey(f.first)))} ${hm(f.first)} 至 ${esc(mdKey(dayKey(f.last)))} ${hm(f.last)} · ${f.count} 个点</span></div><button type="button" data-del="${esc(f.id)}">删除</button></div>`).join('');
  const steps = isIOS && !standalone ? `<div class="group notes"><p><b>装到主屏幕</b></p><ol class="steps"><li>用 Safari 打开这个页面</li><li>点底部的分享按钮（方框加向上箭头）</li><li>选「添加到主屏幕」</li></ol></div>` : '';
  root.innerHTML = head('', '设置') + steps +
    `<div class="group-title">狗狗</div><div class="group">
      <div class="row"><label for="sName">名字</label><input id="sName" value="${esc(S.name)}" maxlength="20" autocomplete="off"></div>
      <div class="row"><label for="sWeight">体重（kg）<span class="sub">用来估算消耗的热量</span></label><input id="sWeight" type="number" inputmode="decimal" min="0.5" max="120" step="0.1" value="${esc(S.weight)}" placeholder="未填写"></div>
    </div>
    <div class="group-title">每日目标</div><div class="group">
      <div class="row"><label for="sKm"><i style="display:inline-block;width:10px;height:10px;border-radius:50%;background:var(--r-dist);margin-right:8px"></i>距离（km）</label><input id="sKm" type="number" inputmode="decimal" min="0.1" max="50" step="0.1" value="${esc(S.goalKm)}"></div>
      <div class="row"><label for="sMin"><i style="display:inline-block;width:10px;height:10px;border-radius:50%;background:var(--r-min);margin-right:8px"></i>活动（分钟）<span class="sub">默认跟随 Tractive 的建议</span></label><input id="sMin" type="number" inputmode="numeric" min="5" max="600" step="5" value="${esc(S.goalMin)}"></div>
      <div class="row"><label for="sWalks"><i style="display:inline-block;width:10px;height:10px;border-radius:50%;background:var(--r-walk);margin-right:8px"></i>散步（次）</label><input id="sWalks" type="number" inputmode="numeric" min="1" max="10" step="1" value="${esc(S.goalWalks)}"></div>
    </div>
    <div class="group-title">自动同步</div><div class="group">
      <div class="row"><label for="sRepo">数据仓库</label><input id="sRepo" autocomplete="off" spellcheck="false" autocapitalize="off" value="${esc(S.ghRepo)}" placeholder="用户名/mio-data"></div>
      <div class="row"><label for="sTok">GitHub 令牌</label><input id="sTok" type="password" autocomplete="off" spellcheck="false" placeholder="粘贴 github_pat_ 开头的令牌" value="${esc(S.ghToken)}"></div>
      <div class="row"><span>立即同步<span class="sub">${S.lastSync ? '上次检查 ' + esc(mdKey(dayKey(S.lastSync))) + ' ' + hm(S.lastSync) : '还没有同步过'}</span></span><button class="btn secondary" type="button" data-do="sync">同步</button></div>
    </div>
    <p class="group-foot">GitHub 每小时会自动从 Tractive 拉一次数据，App 打开时自动读取。点「同步」会让它马上拉一次，大约 1 分钟。令牌只保存在这台手机上。</p>
    <div class="group-title">地图</div><div class="group">
      <div class="row"><label for="sMap">地图服务</label><select id="sMap"><option value="esri" ${S.mapProvider !== 'google' ? 'selected' : ''}>免费地图（Esri）</option><option value="google" ${S.mapProvider === 'google' ? 'selected' : ''}>Google 地图</option></select></div>
      <div class="row" id="gkeyRow" ${S.mapProvider === 'google' ? '' : 'hidden'}><label for="sGkey">Google API 密钥</label><input id="sGkey" type="password" autocomplete="off" spellcheck="false" placeholder="粘贴 AIza 开头的密钥" value="${esc(S.gkey)}"></div>
    </div>
    <p class="group-foot">Google 地图需要你自己申请 Maps JavaScript API 密钥，只保存在这台手机上。没填密钥时用免费地图。</p>
    <div class="group-title">运动名称</div><div class="group">
      <div class="row"><label for="sPlace">自动识别地点<span class="sub">比如在狗公园、公园里，名字会带上地点</span></label><select id="sPlace" style="width:auto"><option value="1" ${S.placeLookup ? 'selected' : ''}>开</option><option value="0" ${S.placeLookup ? '' : 'selected'}>关</option></select></div>
    </div>
    <p class="group-foot">识别地点时，会把运动中心的大致位置发给 OpenStreetMap 查询地名，每个地方只查一次；家附近 ${HOME_NEAR} m 内的运动不查。如果查到的不是公园（比如大公园里的停车场），会再把这次运动途中的 9 个位置发给 OpenStreetMap 的 Overpass 查询服务，问它在哪个公园里。地图认不出来或认错的，在运动详情页点地点那一行自己填，或者点「狗公园」「徒步」手动标。</p>
    <div class="group-title">数据</div><div class="group">
      <div class="row"><span>导入 GPX</span><button class="btn secondary" type="button" data-do="import">选择文件</button></div>
      ${fileRows || `<div class="row"><span class="sub" style="font-size:14px">${D.demo ? '现在显示的是示例数据，导入后自动替换' : '还没有导入文件'}</span></div>`}
    </div>
    <div class="group">
      <div class="row"><span>备份全部数据<span class="sub">存到「文件」App 或发给自己</span></span><button class="btn secondary" type="button" data-do="backup" ${D.files.length || D.synced.length ? '' : 'disabled'}>备份</button></div>
      <div class="row"><span>从备份恢复</span><button class="btn secondary" type="button" data-do="restore">选择备份</button></div>
      <div class="row"><button class="btn danger" type="button" data-do="clear" ${D.files.length || D.synced.length ? '' : 'disabled'}>清除全部数据</button></div>
    </div>
    <p class="group-foot">${DB.ok() ? '数据只保存在这台设备上，不会上传。' : '这个浏览器不允许保存数据（可能是无痕模式），关掉页面后数据会丢失。'}</p>
    <p class="group-foot">版本 ${APP_VERSION}</p>
    <div class="group-title">显示</div><div class="group">
      <div class="row"><label for="sUnit">速度单位</label><select id="sUnit" style="width:auto"><option value="kmh" ${S.speedUnit !== 'mph' ? 'selected' : ''}>km/h</option><option value="mph" ${S.speedUnit === 'mph' ? 'selected' : ''}>mph</option></select></div>
      <div class="row"><label for="sTz">时区</label><select id="sTz"><option value="">跟随手机（${esc(sysTz)}）</option>${tzs.map(z => `<option value="${esc(z)}" ${S.tz === z ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select></div>
    </div>
    <div class="group-title">说明</div><div class="group notes">
      <p><b>自动同步（推荐）：</b>GitHub 上的私有仓库 mio-data 每小时自动从 Tractive 拉取数据，填好上面的仓库和令牌后，打开 App 就是最新的。</p>
      <p><b>手动导入 GPX：</b>用 Safari 打开 Tractive 网页版，在历史轨迹里选好日期导出 GPX，文件会存到「文件」App 的下载里，再回这里点右上角的 + 导入。可以一次选多个文件，重复导入同一天也没关系。</p>
      <p><b>三个圆环：</b>外圈是距离，中圈是活动分钟，内圈是散步次数。活动分钟优先用 Tractive 项圈传感器的数据（在家玩、院子里跑也算），没有时用 GPS 检测到移动的时间。</p>
      <p><b>采样决定细节：</b>Tractive 平时约 10 分钟定位一次，只有 LIVE 模式下才 2 到 4 秒记录一次。距离、速度、分段主要来自 LIVE 记录，所以遛狗时记得打开 LIVE。</p>
      <p><b>漂移过滤：</b>静止时 GPS 也会在几十米内跳动，这些漂移不计入距离。持续超过 ${Math.round(E.CFG.vehicleV * SPK())} ${spU()} 的路段视为乘车，会从活动里整段去掉，活动只从下车后开始算。</p>
      <p style="margin:0"><b>消耗</b>按 Taylor 等人（1982）的犬类运动能耗公式估算；<b>海拔</b>来自 GPS，误差 10 到 30 m，仅供参考。</p>
    </div>`;
  const num = (id, key, min, max) => $('#' + id).addEventListener('change', e => { const v = parseFloat(e.target.value); if (v >= min && v <= max) { S[key] = v; saveSettings(); } else e.target.value = S[key]; });
  $('#sName').addEventListener('change', e => { S.name = e.target.value.trim() || 'Mio'; saveSettings(); });
  $('#sWeight').addEventListener('change', e => { const v = parseFloat(e.target.value); S.weight = v > 0 && v <= 120 ? v : ''; e.target.value = S.weight; saveSettings(); });
  num('sKm', 'goalKm', 0.1, 50); num('sMin', 'goalMin', 5, 600); num('sWalks', 'goalWalks', 1, 10);
  $('#sMin').addEventListener('change', () => { S.goalMinCustom = true; saveSettings(); });
  $('#sMap').addEventListener('change', e => { S.mapProvider = e.target.value; saveSettings(); $('#gkeyRow').hidden = S.mapProvider !== 'google'; if (S.mapProvider === 'google' && !S.gkey) $('#sGkey').focus(); });
  $('#sGkey').addEventListener('change', e => { S.gkey = e.target.value.trim(); saveSettings(); gmPromise = null; });
  $('#sPlace').addEventListener('change', e => { S.placeLookup = e.target.value === '1'; saveSettings(); resolvePlaces(); });
  $('#sRepo').addEventListener('change', e => { S.ghRepo = e.target.value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, ''); e.target.value = S.ghRepo; saveSettings(); try { localStorage.removeItem(KEY_SHA); } catch { /* ignore */ } });
  $('#sTok').addEventListener('change', e => { S.ghToken = e.target.value.trim(); saveSettings(); if (syncReady()) pullSync({ quiet: false }); });
  $('#sUnit').addEventListener('change', e => { S.speedUnit = e.target.value === 'mph' ? 'mph' : 'kmh'; saveSettings(); });
  $('#sTz').addEventListener('change', e => { S.tz = e.target.value; saveSettings(); resetTz(); computeDays(); });
  root.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', async () => {
    const f = D.files.find(x => x.id === b.dataset.del); if (!f) return;
    if (!await confirmBox(`删除「${f.name}」？这个文件里的轨迹会从记录中移除。`)) return;
    await DB.del(f.id); await loadData(); render(); toast('已删除');
  }));
}

// ---------- in-page confirm (no native dialogs) ----------
function confirmBox(msg) {
  return new Promise(res => {
    const d = document.createElement('dialog');
    d.style.cssText = 'border:0;border-radius:16px;padding:20px;background:var(--surface);color:var(--ink);max-width:320px;width:calc(100vw - 48px)';
    d.innerHTML = `<p style="margin:0 0 16px;font-size:15px">${esc(msg)}</p><div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn secondary" value="no">取消</button><button class="btn" value="yes" style="background:#d03b3b;color:#fff">删除</button></div>`;
    document.body.appendChild(d);
    d.addEventListener('click', e => { const b = e.target.closest('button'); if (b) { d.close(); d.remove(); res(b.value === 'yes'); } });
    d.addEventListener('cancel', () => { d.remove(); res(false); });
    d.showModal();
  });
}

// ---------- import / backup ----------
const fileIn = $('#fileIn'), restoreIn = $('#restoreIn');
fileIn.addEventListener('change', e => { importFiles([...e.target.files]); e.target.value = ''; });
restoreIn.addEventListener('change', e => { if (e.target.files[0]) restore(e.target.files[0]); e.target.value = ''; });
async function importFiles(files) {
  if (!files.length) return;
  toast('正在读取…', 60000);
  let added = 0, pts = 0, lastT = 0; const bad = [];
  for (const f of files) {
    try {
      const text = await f.text();
      if (/^\s*\{/.test(text)) { await restore(f, text); return; }
      const g = E.parseGPX(text);
      if (!g.points.length) { bad.push(f.name); continue; }
      const c = E.clean(g.points);
      await DB.put({ id: `${f.name}@${c[0].t}`, name: f.name, added: Date.now(), count: c.length, creator: g.creator, first: c[0].t, last: c[c.length - 1].t, pts: pack(c) });
      added++; pts += c.length; lastT = Math.max(lastT, c[c.length - 1].t);
    } catch (err) { bad.push(f.name); }
  }
  if (!added) { toast(bad.length ? `没有在 ${bad.join('、')} 里找到带时间的轨迹点，请确认是 GPX 文件` : '没有可导入的文件'); return; }
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch { /* optional */ }
  await loadData();
  const key = dayKey(lastT), target = '#/today/' + key;
  toast(`已导入 ${added} 个文件，${pts} 个定位点${bad.length ? `（${bad.length} 个文件读不出来）` : ''}`);
  if (location.hash === target) render(); else location.hash = target;
}
async function backup() {
  const recs = await DB.all();
  const { gkey, ghToken, ...rest } = S;
  const json = JSON.stringify({ app: 'mio-activity', v: 1, exported: Date.now(), settings: rest, files: recs });
  const name = `${S.name}-运动备份-${todayKey()}.json`;
  const blob = new Blob([json], { type: 'application/json' });
  try {
    const file = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}
async function restore(file, text) {
  try {
    const j = JSON.parse(text || await file.text());
    if (j.app !== 'mio-activity' || !Array.isArray(j.files)) throw new Error('不是这个 App 的备份文件');
    let n = 0;
    for (const r of j.files) {
      if (r && r.id && Array.isArray(r.pts)) { await DB.put(r); n++; }
      else if (r && r.id && (r.kind === 'name' || r.kind === 'health' || r.kind === 'placename' || r.kind === 'tag' || r.kind === 'uplace' || r.kind === 'hide')) await DB.put(r);
    }
    if (j.settings && typeof j.settings === 'object') { const keep = S.gkey, tok = S.ghToken; S = { ...DEFAULTS, ...S, ...j.settings, gkey: keep, ghToken: tok }; saveSettings(); resetTz(); }
    await loadData(); render(); toast(`已恢复 ${n} 个文件`);
  } catch (e) { toast('恢复失败：' + e.message); }
}

// ---------- global clicks ----------
document.addEventListener('click', async e => {
  const go = e.target.closest('[data-go]'); if (go && !go.disabled) { location.hash = go.dataset.go; return; }
  const back = e.target.closest('[data-back]'); if (back) { if (navCount > 0) history.back(); else location.hash = back.dataset.back; return; }
  const b = e.target.closest('[data-do]'); if (!b) return;
  const act = b.dataset.do;
  if (act === 'import') fileIn.click();
  else if (act === 'restore') restoreIn.click();
  else if (act === 'backup') backup();
  else if (act === 'sync') syncNow();
  else if (act === 'hideA2HS') { S.hideA2HS = true; saveSettings(); render(); }
  else if (act === 'clear') { if (await confirmBox('清除这台设备上的全部导入数据？建议先备份。')) { await DB.clear(); try { localStorage.removeItem(KEY_SHA); } catch { /* ignore */ } await loadData(); render(); toast('已清除，现在显示示例数据'); } }
});

// ---------- toast & tip ----------
let toastT;
function toast(msg, ms = 4000) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms); }
function hideTip() { const t = $('#tip'); if (t) t.classList.remove('on'); }

// ---------- resize ----------
let rsT, lastW = innerWidth;
addEventListener('resize', () => { clearTimeout(rsT); rsT = setTimeout(() => { if (Math.abs(innerWidth - lastW) > 8) { lastW = innerWidth; render(); } }, 200); });

// ---------- demo data (marked as an example in the UI) ----------
function demoPoints() {
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += rnd(); return u - 3; };
  const lat0 = 40.7790, lon0 = -73.9555, ky = 111320, kx = ky * Math.cos(lat0 * Math.PI / 180);
  const now = Date.now(), pts = [];
  const add = (t, x, y, e, spd) => { if (t <= now) pts.push({ t, lat: lat0 + y / ky, lon: lon0 + x / kx, ele: e, spd }); };
  const ping = t => add(t, gauss() * 14, gauss() * 14, Math.round(30 + gauss() * 8), +(Math.abs(gauss()) * 0.3).toFixed(1));
  const ang = 29 * Math.PI / 180, ux = [Math.sin(ang), Math.cos(ang)], cx = [Math.cos(ang), -Math.sin(ang)];
  const C = [(-73.9626 - lon0) * kx, (40.7851 - lat0) * ky];
  const ell = th => [C[0] + 410 * Math.cos(th) * ux[0] + 260 * Math.sin(th) * cx[0], C[1] + 410 * Math.cos(th) * ux[1] + 260 * Math.sin(th) * cx[1]];
  const entry = ell(Math.PI / 2), corner = [entry[0] + 160, entry[1] - 260];
  const loop = [[0, 0], [corner[0] * 0.4, corner[1] * 0.3 + 120], corner, entry];
  for (let k = 1; k <= 72; k++) loop.push(ell(Math.PI / 2 - k / 72 * 2 * Math.PI));
  loop.push(corner, [0, 0]);
  const block = [[0, 0], [70, 40], [-60, 270], [-130, 230], [0, 0]], block2 = block.concat(block.slice(1));
  const walk = (tStart, path, base) => {
    const segL = []; let L = 0;
    for (let i = 1; i < path.length; i++) { const l = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]); segL.push(l); L += l; }
    const at = d => { let i = 0; while (i < segL.length - 1 && d > segL[i]) { d -= segL[i]; i++; } const f = Math.min(1, d / segL[i]); return [path[i][0] + (path[i + 1][0] - path[i][0]) * f, path[i][1] + (path[i + 1][1] - path[i][1]) * f]; };
    const trotAt = rnd() * 0.7 + 0.1, sprint = rnd() < 0.4 ? rnd() * 0.8 + 0.1 : -1;
    let d = 0, t = tStart, ele = 32, pause = 0, mult = 1;
    while (d < L) {
      let v = d / L > trotAt && d / L < trotAt + 0.03 ? 2.6 : sprint > 0 && d / L > sprint && d / L < sprint + 0.006 ? 4.6 : base;
      if (pause > 0) { v = 0; pause -= 3; } else if (rnd() < 0.012) pause = 12 + Math.floor(rnd() * 40);
      mult += (0.8 + rnd() * 0.4 - mult) * 0.15; v = Math.max(0, v * mult);
      const dt = rnd() < 0.08 ? 6 : 3; d += v * dt;
      const [x, y] = at(Math.min(d, L));
      ele += gauss() * 1.2; ele += (32 - ele) * 0.1;
      add(t, x + gauss() * 1.1, y + gauss() * 1.1, Math.round(ele), +(v + gauss() * 0.2).toFixed(1));
      t += dt * 1000;
    }
    return t;
  };
  const tk = todayKey();
  for (let k = 20; k >= 0; k--) {
    const key = addDays(tk, -k), d0 = dayStart(key);
    const ws = [];
    if (rnd() > 0.08) {
      ws.push([d0 + (7 + rnd() * 1.2) * 3600e3, rnd() < 0.6 ? loop : block2, 1.25 + rnd() * 0.2]);
      if (rnd() < 0.75) ws.push([d0 + (17.5 + rnd() * 1.5) * 3600e3, rnd() < 0.5 ? block : block2, 1.1 + rnd() * 0.2]);
      if (rnd() < 0.15) ws.push([d0 + (12.5 + rnd()) * 3600e3, block, 1.2]);
    }
    ws.sort((a, b) => a[0] - b[0]);
    let t = d0 + 6 * 3600e3 + rnd() * 600e3;
    for (const w of ws) { while (t < w[0] - 120e3) { ping(t); t += 540e3 + rnd() * 120e3; } t = walk(w[0], w[1], w[2]) + 240e3; }
    while (t < d0 + 23 * 3600e3) { ping(t); t += 540e3 + rnd() * 120e3; }
  }
  return pts;
}

// ---------- boot ----------
(async () => {
  try { localStorage.removeItem('mio.unlock.v1'); } catch { /* leftover from the removed password page */ }
  root.innerHTML = '<div class="loading">正在载入…</div>';
  const st = await DB.open();
  if (st === 'timeout') { root.innerHTML = '<div class="card empty" style="margin-top:40px"><b>数据读取卡住了。</b>这是 iPhone 上偶尔会遇到的系统问题：请从后台彻底划掉这个 App，再重新打开。数据不会丢。</div>'; return; }
  try { await loadData(); } catch (e) { root.innerHTML = `<div class="card empty">数据读取失败：${esc(e.message)}</div>`; return; }
  render();
  pullSync();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - (S.lastSync || 0) > 5 * 60e3) pullSync(); });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    // when a new version takes over while the app is open, load it straight away instead of waiting for the next launch
    if (navigator.serviceWorker.controller) { let done = false; navigator.serviceWorker.addEventListener('controllerchange', () => { if (!done) { done = true; location.reload(); } }); }
    navigator.serviceWorker.register('sw.js').then(r => r.update()).catch(() => {});
  }
})();
})();
