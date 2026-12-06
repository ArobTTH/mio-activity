// Etched medals: flat emblems built from fine linework and filled with foil textures (speckled metal with a
// slow shift of colour), in four grades that grow in size and ornament. Drawn with canvas 2D in Chrome.
// Measurements are on a 512 grid; the canvas is S pixels and the result is scaled down to S / 2.
const S = window.MEDAL_S || 720, K = S / 512;
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const mixc = (a, b, t) => { const x = rgb(a), y = rgb(b); return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join(''); };
function rnd(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
// a foil: colour runs through `stops` along a diagonal, bent by soft blotches, with fine grain and a few sparks
const foils = new Map();
function foil(stops, o = {}) {
  const key = stops.join() + JSON.stringify(o); if (foils.has(key)) return foils.get(key);
  const { grain = .17, blotch = .07, spark = .0022, cycles = 1.6, seed = 7 } = o, r = rnd(seed), c = document.createElement('canvas'); c.width = c.height = S;
  const ctx = c.getContext('2d'), im = ctx.createImageData(S, S), cols = stops.map(rgb), G = 56, g = new Float32Array((G + 2) * (G + 2)).map(() => r());
  const med = (x, y) => { const fx = x / S * G, fy = y / S * G, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy, a = g[iy * (G + 2) + ix], b = g[iy * (G + 2) + ix + 1], d = g[(iy + 1) * (G + 2) + ix], e = g[(iy + 1) * (G + 2) + ix + 1], sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty); return a + (b - a) * sx + (d - a) * sy + (a - b - d + e) * sx * sy; };
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const m = med(x, y);
    let t = ((x * .78 + y * .62) / S * cycles + blotch * 1.6 * (m - .5)) % 1; if (t < 0) t += 1;
    const f = t * cols.length, i0 = Math.floor(f) % cols.length, i1 = (i0 + 1) % cols.length, u = f - Math.floor(f), w = u * u * (3 - 2 * u);
    let br = 1 + grain * (r() - .5) * 2 + blotch * (m - .5); if (r() < spark) br += .55;
    const o4 = 4 * (y * S + x); for (let k = 0; k < 3; k++) im.data[o4 + k] = Math.max(0, Math.min(255, (cols[i0][k] + (cols[i1][k] - cols[i0][k]) * w) * br)); im.data[o4 + 3] = 255; }
  ctx.putImageData(im, 0, 0); foils.set(key, c); return c;
}
const FOIL = {
  steel: ['#eef2f6', '#c4cfda', '#f8fafc', '#aebccb', '#dfe6ee'],
  silver: ['#f6f9fc', '#b6c3d0', '#ffffff', '#9aacbd', '#e3ebf2'],
  rose: ['#f0d6c6', '#c99c84', '#f8ebe2', '#b38268', '#e2bba6'],
  gold: ['#f1e3b6', '#c8a85e', '#f8f0d8', '#a98846', '#dcc487'],
};
// one layer: draw shapes in white, then let the foil show through them
function layer(main, draw, fill, alpha = 1) {
  const c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d');
  x.setTransform(main.getTransform()); x.fillStyle = x.strokeStyle = '#fff'; x.lineJoin = 'round'; x.lineCap = 'round'; draw(x);
  x.setTransform(1, 0, 0, 1, 0, 0); x.globalCompositeOperation = 'source-in';
  if (typeof fill === 'string') { x.fillStyle = fill; x.fillRect(0, 0, S, S); } else x.drawImage(fill, 0, 0);
  main.save(); main.setTransform(1, 0, 0, 1, 0, 0); main.globalAlpha = alpha; main.drawImage(c, 0, 0); main.restore();
}
function rpoly(P, r) { let d = ''; const n = P.length; for (let i = 0; i < n; i++) { const [x0, y0] = P[(i + n - 1) % n], [x1, y1] = P[i], [x2, y2] = P[(i + 1) % n], l1 = Math.hypot(x1 - x0, y1 - y0), l2 = Math.hypot(x2 - x1, y2 - y1);
  d += `${i ? 'L' : 'M'}${x1 + (x0 - x1) * r / l1} ${y1 + (y0 - y1) * r / l1}Q${x1} ${y1} ${x1 + (x2 - x1) * r / l2} ${y1 + (y2 - y1) * r / l2}`; } return d + 'Z'; }
const ngon = (n, cx, cy, R, rot = -90) => Array.from({ length: n }, (_, k) => { const a = (rot + 360 / n * k) * Math.PI / 180; return [cx + R * Math.cos(a), cy + R * Math.sin(a)]; });
const CX = 256, CY = 236, hexP = (R, r = 10) => new Path2D(rpoly(ngon(6, CX, CY, R), r));
const starP = (x, y, R) => { const p = new Path2D(); for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, q = i % 2 ? R * .42 : R; p[i ? 'lineTo' : 'moveTo'](x + q * Math.cos(a), y + q * Math.sin(a)); } p.closePath(); return p; };
async function glyphImg(inner) { const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="480" height="480" fill="#fff" color="#fff">${inner}</svg>`; const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); await img.decode(); return img; }
const FONT = px => `700 ${px}px Bahnschrift, "DIN Condensed", "Arial Narrow", sans-serif`;
function fit(x, text, px, maxW, sp) { x.letterSpacing = sp + 'px'; x.fontStretch = 'condensed'; x.font = FONT(px); const w = x.measureText(text).width; if (w > maxW) { px *= maxW / w; x.font = FONT(px); } return px; }

// o: { grade 1-4, tone { a, b, d, ink }, glyph (svg markup), label, number, roman, round }
async function drawMedal(o) {
  const g = o.grade, T = o.tone, c = document.createElement('canvas'); c.width = c.height = S; const m = c.getContext('2d');
  const sc = [0, .80, .88, .95, 1][g]; m.setTransform(K, 0, 0, K, 0, 0); m.translate(256, 256); m.scale(sc, sc); m.translate(-256, -256 + (1 - sc) * 10);
  // materials by grade: plate, frame, emblem, lettering
  // Colours. One deep blue runs through every grade (bands, edges, the two dark plates), so the series colour
  // is the only strong hue on a medal: on a pale steel plate, then on mother-of-pearl, then lit against navy
  // inside rose gold, then iridescent against midnight inside gold.
  const famFoil = foil([T.a, T.b, mixc(T.a, '#ffffff', .5), T.b, mixc(T.b, T.d, .5)], { grain: .2, cycles: 2.1, seed: 11 });
  const famDeep = foil([T.b, mixc(T.b, T.d, .7), mixc(T.b, T.a, .35), T.d], { grain: .18, cycles: 1.8, seed: 23 });
  const famGlow = foil([mixc(T.a, '#ffffff', .35), T.a, mixc(T.a, '#ffffff', .7), mixc(T.a, T.b, .5)], { grain: .2, cycles: 2.2, seed: 27 });
  const holo = foil([mixc(T.a, '#ffffff', .35), mixc(T.b, '#9fd3e6', .4), mixc(T.a, '#ffffff', .78), mixc(T.b, '#e6b9d2', .35), T.a], { grain: .2, cycles: 2.6, seed: 19 });
  const pearl = foil([mixc(T.a, '#ffffff', .72), mixc(T.b, '#ffffff', .86), '#fbfaf8', mixc('#cfe4ee', '#ffffff', .6), mixc(T.a, '#ffffff', .66), mixc('#eedde6', '#ffffff', .6)], { grain: .09, cycles: 2.4, seed: 21 });
  const steel = foil(FOIL.steel, { grain: .1, seed: 5 }), silver = foil(FOIL.silver, { seed: 6 }), rose = foil(FOIL.rose, { seed: 9 }), gold = foil(FOIL.gold, { seed: 10 });
  const blue = foil(['#5b7397', '#3f5578', '#7088ab'], { grain: .14, seed: 8 }), navy = foil(['#1d2740', '#141c30', '#27334f'], { grain: .1, seed: 12 }), midnight = foil(['#191e38', '#0f1326', '#232a48', '#141a30'], { grain: .1, seed: 13 });
  const M = [null,
    { plate: steel, frame: blue, line: blue, emblem: famFoil, band: navy, text: silver, num: silver, roman: blue, edge: '#18233d' },
    { plate: pearl, frame: famDeep, line: famDeep, emblem: famDeep, band: navy, text: silver, num: silver, roman: famDeep, edge: '#18233d' },
    { plate: navy, frame: rose, line: rose, emblem: famGlow, band: midnight, text: rose, num: rose, roman: rose, edge: '#0c1326' },
    { plate: midnight, frame: gold, line: gold, emblem: holo, band: navy, text: gold, num: holo, roman: gold, edge: '#0a0e1c' }][g];
  const outer = o.round ? (() => { const p = new Path2D(); p.arc(CX, CY, 222, 0, 7); return p; })() : hexP(236, 14);
  const ring = (R, w) => x => { x.lineWidth = w; if (o.round) { x.beginPath(); x.arc(CX, CY, R * .94, 0, 7); x.stroke(); } else x.stroke(hexP(R, Math.max(4, 14 * R / 236))); };
  // plate
  layer(m, x => x.fill(outer), M.plate);
  // fine hatching across the field
  if (g >= 2) layer(m, x => { x.save(); x.clip(o.round ? outer : hexP(204, 12)); x.lineWidth = 1.6; for (let y = 40; y < 440; y += 9) { x.beginPath(); x.moveTo(30, y); x.lineTo(482, y); x.stroke(); } x.restore(); }, M.line, g === 2 ? .3 : .16);
  // rays from the centre
  if (g >= 3) layer(m, x => { x.save(); x.clip(o.round ? outer : hexP(204, 12)); x.lineWidth = g === 4 ? 2.6 : 2.2; for (let a = 0; a < 360; a += 6) { const q = a * Math.PI / 180; x.beginPath(); x.moveTo(CX + 96 * Math.cos(q), 196 + 96 * Math.sin(q)); x.lineTo(CX + 300 * Math.cos(q), 196 + 300 * Math.sin(q)); x.stroke(); } x.restore(); }, M.line, g === 4 ? .5 : .4);
  if (g >= 3) layer(m, x => { x.lineWidth = 2; x.beginPath(); x.arc(CX, 196, 96, 0, 7); x.stroke(); if (g === 4) { x.lineWidth = 1.2; x.beginPath(); x.arc(CX, 196, 104, 0, 7); x.stroke(); } }, M.line, .7);
  // the inverted triangle behind the emblem
  if (g >= 3) layer(m, x => { const P = ngon(3, CX, CY - 4, 226, 90); x.lineWidth = 3.4; x.stroke(new Path2D(rpoly(P, 6))); if (g === 4) { x.lineWidth = 1.8; x.stroke(new Path2D(rpoly(ngon(3, CX, CY - 4, 196, 90), 5))); } }, silver, .75);
  // frames
  layer(m, ring(229, g === 4 ? 12 : g === 1 ? 8 : 10), M.frame);
  if (g >= 2) layer(m, ring(210, 2.6), M.line);
  if (g >= 3) layer(m, ring(200, 1.4), M.line, .8);
  // stars between the frames
  if (g === 4 && !o.round) layer(m, x => { const V = ngon(6, CX, CY, 219.5); for (let e = 0; e < 6; e++) { const [x0, y0] = V[e], [x1, y1] = V[(e + 1) % 6]; for (const t of [.2, .35, .5, .65, .8]) x.fill(starP(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, 5.2)); } }, M.plate);
  if (g === 4 && o.round) layer(m, x => { for (let a = 0; a < 360; a += 15) { const q = a * Math.PI / 180; x.fill(starP(CX + 215 * Math.cos(q), CY + 215 * Math.sin(q), 5)); } }, M.plate);
  // emblem: a dark edge to lift it off the linework, the foil, a lit upper-left rim
  const img = await glyphImg(o.glyph), gs = g === 1 ? 196 : 208, gx = CX - gs / 2, gy = 178 - gs / 2;
  layer(m, x => { for (let a = 0; a < 16; a++) { const q = a * Math.PI / 8; x.drawImage(img, gx + 7 * Math.cos(q), gy + 7 * Math.sin(q), gs, gs); } }, M.edge);
  layer(m, x => x.drawImage(img, gx, gy, gs, gs), M.emblem);
  { const t = document.createElement('canvas'); t.width = t.height = S; const x = t.getContext('2d'); x.setTransform(m.getTransform()); x.drawImage(img, gx, gy, gs, gs); x.globalCompositeOperation = 'destination-out'; x.drawImage(img, gx + 3.2, gy + 3.2, gs, gs);
    x.setTransform(1, 0, 0, 1, 0, 0); x.globalCompositeOperation = 'source-in'; x.fillStyle = '#fff'; x.fillRect(0, 0, S, S); m.save(); m.setTransform(1, 0, 0, 1, 0, 0); m.globalAlpha = .5; m.drawImage(t, 0, 0); m.restore(); }
  // tier numeral at the top
  if (o.roman) layer(m, x => { x.textAlign = 'center'; x.textBaseline = 'middle'; fit(x, o.roman, 21, 60, 2); x.fillText(o.roman, CX + 1, o.round ? 44 : 50); }, M.roman, .95);
  // lettering band, edged with foil, and the number in its box
  const bandY = 296, bandH = 50;
  layer(m, x => { x.save(); x.clip(outer); x.fillRect(0, bandY, 512, bandH); x.restore(); }, M.band);
  layer(m, x => { x.save(); x.clip(outer); x.fillRect(0, bandY - 3, 512, 3); x.fillRect(0, bandY + bandH, 512, 3); x.restore(); }, M.frame);
  layer(m, x => { x.textAlign = 'center'; x.textBaseline = 'middle'; fit(x, o.label, 33, o.round ? 330 : 350, 1.6); x.fillText(o.label, CX + 1, bandY + bandH / 2 + 2); }, M.text);
  if (o.number != null || o.box) {
    const t = document.createElement('canvas').getContext('2d'); const px = o.box ? 58 : fit(t, o.number, 58, 150, 1), w = o.box || Math.max(92, t.measureText(o.number).width + 34), bx = CX - w / 2, by = bandY + bandH + 12, bh = 66;
    layer(m, x => { x.beginPath(); x.roundRect(bx - 4, by - 4, w + 8, bh + 8, 12); x.fill(); }, M.edge);
    layer(m, x => { x.beginPath(); x.roundRect(bx, by, w, bh, 9); x.fill(); }, M.frame);
    layer(m, x => { x.beginPath(); x.roundRect(bx + 4, by + 4, w - 8, bh - 8, 6); x.fill(); }, M.band);
    if (o.number != null) layer(m, x => { x.textAlign = 'center'; x.textBaseline = 'middle'; fit(x, o.number, px, 150, 1); x.fillText(o.number, CX + 1, by + bh / 2 + 3); }, M.num);
  }
  const out = document.createElement('canvas'); out.width = out.height = S / 2; const oc = out.getContext('2d'); oc.imageSmoothingQuality = 'high'; oc.drawImage(c, 0, 0, S / 2, S / 2); return out;
}
