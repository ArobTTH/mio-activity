// Medal renderer: builds a height map of the medal (chamfered metal body, recessed enamel field, embossed
// pictogram, raised plate), then lights it per pixel: polished metal reflects a studio environment, enamel is a
// coloured glossy coat over a sunburst-engraved ground. Runs in a page (canvas 2D); no WebGL needed.
// All measurements below are on a 512 grid; the work is done at S pixels and the result is S / 2.
const S = window.MEDAL_S || 640, K = S / 512, R = n => Math.max(1, Math.round(n * K));
const sm = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lin = c => Math.pow(c / 255, 2.2), srgb = v => Math.round(255 * Math.pow(Math.max(0, Math.min(1, v)), 1 / 2.2));
const hex = h => [1, 3, 5].map(i => lin(parseInt(h.slice(i, i + 2), 16)));

function blur(src, r) {                           // three box blurs ~ gaussian
  let a = src; const b = new Float32Array(S * S);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < S; y++) { let acc = 0; const o = y * S; for (let x = -r; x <= r; x++) acc += a[o + Math.max(0, Math.min(S - 1, x))];
      for (let x = 0; x < S; x++) { b[o + x] = acc / (2 * r + 1); acc += a[o + Math.min(S - 1, x + r + 1)] - a[o + Math.max(0, x - r)]; } }
    const c = new Float32Array(S * S);
    for (let x = 0; x < S; x++) { let acc = 0; for (let y = -r; y <= r; y++) acc += b[Math.max(0, Math.min(S - 1, y)) * S + x];
      for (let y = 0; y < S; y++) { c[y * S + x] = acc / (2 * r + 1); acc += b[Math.min(S - 1, y + r + 1) * S + x] - b[Math.max(0, y - r) * S + x]; } }
    a = c;
  }
  return a;
}
// exact euclidean distance to the nearest pixel where `inside` is false (Felzenszwalb & Huttenlocher)
function edt(inside) {
  const INF = 1e12, f = new Float64Array(S), d = new Float64Array(S), v = new Int32Array(S), z = new Float64Array(S + 1), g = new Float64Array(S * S);
  const one = n => { let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < n; q++) { let s; do { const p = v[k]; s = ((f[q] + q * q) - (f[p] + p * p)) / (2 * q - 2 * p); } while (s <= z[k] && --k >= 0); k++; v[k] = q; z[k] = s; z[k + 1] = INF; }
    k = 0; for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; const p = v[k]; d[q] = (q - p) * (q - p) + f[p]; } };
  for (let x = 0; x < S; x++) { for (let y = 0; y < S; y++) f[y] = inside[y * S + x] ? INF : 0; one(S); for (let y = 0; y < S; y++) g[y * S + x] = d[y]; }
  const out = new Float32Array(S * S);
  for (let y = 0; y < S; y++) { for (let x = 0; x < S; x++) f[x] = g[y * S + x]; one(S); for (let x = 0; x < S; x++) out[y * S + x] = Math.sqrt(d[x]); }
  return out;
}
// signed distance in grid units: positive inside the mask
function sdf(mask) { const ins = new Uint8Array(S * S), outs = new Uint8Array(S * S); for (let i = 0; i < S * S; i++) { ins[i] = mask[i] > .5 ? 1 : 0; outs[i] = 1 - ins[i]; }
  const a = edt(ins), b = edt(outs), o = new Float32Array(S * S); for (let i = 0; i < S * S; i++) o[i] = (ins[i] ? a[i] - .5 : -(b[i] - .5)) / K; return blur(o, R(1)); }

function maskOf(draw) { const c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d'); x.scale(K, K); x.fillStyle = '#fff'; x.strokeStyle = '#fff'; draw(x); const d = x.getImageData(0, 0, S, S).data, m = new Float32Array(S * S); for (let i = 0; i < S * S; i++) m[i] = d[4 * i + 3] / 255; return m; }
function rpoly(P, r) { let d = ''; const n = P.length; for (let i = 0; i < n; i++) { const [x0, y0] = P[(i + n - 1) % n], [x1, y1] = P[i], [x2, y2] = P[(i + 1) % n], l1 = Math.hypot(x1 - x0, y1 - y0), l2 = Math.hypot(x2 - x1, y2 - y1);
  d += `${i ? 'L' : 'M'}${x1 + (x0 - x1) * r / l1} ${y1 + (y0 - y1) * r / l1}Q${x1} ${y1} ${x1 + (x2 - x1) * r / l2} ${y1 + (y2 - y1) * r / l2}`; } return d + 'Z'; }
const ngon = (n, cx, cy, Rr, rot = -90) => Array.from({ length: n }, (_, k) => { const a = (rot + 360 / n * k) * Math.PI / 180; return [cx + Rr * Math.cos(a), cy + Rr * Math.sin(a)]; });
const SHAPES = {   // outer silhouette and the enamel field; cy is the centre of the field, ri its radius
  hex: { cy: 236, outer: x => x.fill(new Path2D(rpoly(ngon(6, 256, 236, 228), 46))), inner: x => x.fill(new Path2D(rpoly(ngon(6, 256, 236, 186), 36))), ri: 176 },
  circle: { cy: 236, outer: x => { x.beginPath(); x.arc(256, 236, 212, 0, 7); x.fill(); }, inner: x => { x.beginPath(); x.arc(256, 236, 176, 0, 7); x.fill(); }, ri: 176 },
};
async function glyphMask(inner, cy, size) {   // inner: svg markup on a 24 grid
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size * K}" height="${size * K}" fill="#fff" color="#fff">${inner}</svg>`;
  const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); await img.decode();
  return maskOf(x => x.drawImage(img, 256 - size / 2, cy - size / 2, size, size));
}
// what polished metal sees: light falling off from ceiling to floor, a soft dark horizon, a key light up left
// with a small hot core, and a kicker from below right
function env(rx, ry, rz) {
  let c = .40 + .42 * sm(-.75, .85, ry);
  c -= .20 * Math.exp(-(((ry + .08) / .13) ** 2));
  const k = rx * -.50 + ry * .66 + rz * .56; c += .50 * Math.pow(Math.max(0, k), 7) + .55 * Math.pow(Math.max(0, k), 60);
  const q = rx * .58 + ry * -.62 + rz * .53; c += .30 * Math.pow(Math.max(0, q), 9);
  return c;
}
const PLATE = { w: 236, h: 78, y: 392 };
async function renderMedal(o) {
  const sh = SHAPES[o.shape || 'hex'], cy = sh.cy, lock = !!o.locked;
  const mO = maskOf(sh.outer), mI = maskOf(sh.inner), mG = await glyphMask(o.glyph, cy - 20, o.gsize || 214);
  const mP = maskOf(x => { x.beginPath(); x.roundRect(256 - PLATE.w / 2, PLATE.y, PLATE.w, PLATE.h, PLATE.h / 2); x.fill(); });
  const dO = sdf(mO), dI = sdf(mI), dG = sdf(mG), dP = sdf(mP);
  const round = (d, w) => d <= 0 ? 0 : d >= w ? 1 : Math.sqrt(1 - (1 - d / w) * (1 - d / w));
  let h = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const i = y * S + x, X = x / K, Y = y / K;
    let v = 24 * round(dO[i], 15) + 3 * sm(15, 40, dO[i]);            // chamfered edge, then a nearly flat top
    v += 4.5 * Math.exp(-(((dI[i] + 7) / 4) ** 2));                    // a fine raised bead around the field
    if (dI[i] > 0) { v -= 13 * sm(0, 9, dI[i]);                        // the field sits lower
      const rr = Math.hypot(X - 256, Y - cy) / sh.ri; v += 9 * Math.max(0, 1 - rr * rr); }   // and domes a little
    v += 13 * round(dG[i], 7) + 2 * sm(7, 22, dG[i]);                  // embossed pictogram
    if (dP[i] > -2) v = Math.max(v, 24 + 14 * round(dP[i] + 2, 12));   // the plate rides on top
    h[i] = v; }
  h = blur(h, R(2));
  const shG = blur(mG, R(7)), shP = blur(mP, R(9)), oG = R(7) * S + R(5), oP = R(10) * S;   // soft shadows of the raised parts
  const col = hex(o.color), tint = lock ? [.80, .79, .77] : [.965, .975, .99];
  const L = [-.42, -.56, .71], Hh = (() => { const v = [L[0], L[1], L[2] + 1], l = Math.hypot(...v); return v.map(q => q / l); })();
  const out = new Float32Array(S * S * 4);
  for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) { const i = y * S + x; if (mO[i] <= 0 && mP[i] <= 0) continue;
    const X = x / K, Y = y / K, gx = (h[i + 1] - h[i - 1]) * .5 * K, gy = (h[i + S] - h[i - S]) * .5 * K, il = 1 / Math.hypot(gx, gy, 1.25), nx = -gx * il, ny = -gy * il, nz = 1.25 * il;
    const rx = 2 * nz * nx, ry = -(2 * nz * ny), rz = 2 * nz * nz - 1;   // reflected view direction; screen y points down
    const isPlate = dP[i] > -1, isGlyph = dG[i] > 0 && !isPlate, isEnamel = dI[i] > 0 && !isGlyph && !isPlate;
    let r, g, b;
    if (isEnamel) {
      const th = Math.atan2(Y - cy, X - 256), rr = Math.hypot(X - 256, Y - cy) / sh.ri;
      const burst = lock ? 1 : 1 + .10 * Math.cos(36 * th) * sm(.12, .5, rr) + .05 * Math.cos(72 * th + 1) * sm(.3, .9, rr);   // engraved rays under the glaze
      const dif = .62 + .38 * Math.max(0, nx * L[0] + ny * L[1] + nz * L[2]);
      const ao = .72 + .28 * sm(0, 26, dI[i]);                                             // darker along the wall
      const shd = 1 - .42 * Math.max(0, shG[Math.max(0, i - oG)] - mG[i]) - .30 * shP[Math.max(0, i - oP)] * (1 - mP[i]);
      const nh = Math.max(0, nx * Hh[0] + ny * Hh[1] + nz * Hh[2]);
      const gloss = (lock ? .12 : .55) * Math.pow(nh, 90) + (lock ? .04 : .16) * Math.pow(nh, 9);
      const fres = (lock ? .03 : .05) + .32 * Math.pow(1 - nz, 3), e = env(rx, ry, rz);
      const win = lock ? 0 : .13 * sm(.15, -.75, (Y - cy) / sh.ri + .35 * (X - 256) / sh.ri) * sm(1, .7, rr);   // a window of light across the top
      const cres = lock ? 0 : .34 * Math.exp(-(((dI[i] - 17) / 6.5) ** 2)) * sm(.62, 1, Math.cos(th + 2.25));     // a crescent inside the upper-left edge
      const base = lock ? [.74, .73, .71] : col, m = dif * ao * shd * burst, add = gloss + fres * e + win + cres;
      r = base[0] * m + add; g = base[1] * m + add; b = base[2] * m + add;
    } else {
      let e = env(rx, ry, rz);
      if (isPlate) e = .68 + .34 * (e - .6) + .018 * Math.sin(Y * 2.1 + Math.sin(X * .05) * 2);    // brushed: softer reflections, fine grain
      if (lock) e = .62 + .5 * (e - .6);
      const ao = isGlyph ? 1 : .86 + .14 * sm(-14, 0, -Math.abs(dI[i] + 2));               // a touch darker where rim meets field
      r = tint[0] * e * ao; g = tint[1] * e * ao; b = tint[2] * e * ao;
      if (isPlate && !lock) { r = r * .55 + .47; g = g * .55 + .47; b = b * .55 + .47; }      // near white, so dark lettering reads
    }
    out[4 * i] = r; out[4 * i + 1] = g; out[4 * i + 2] = b; out[4 * i + 3] = Math.max(mO[i], mP[i]); }
  // drop shadow in the enamel's colour, then scale down 2x
  const both = new Float32Array(S * S); for (let i = 0; i < S * S; i++) both[i] = Math.max(mO[i], mP[i]);
  const dsh = blur(both, R(9)), sc = lock ? [.3, .3, .3] : col.map(c => c * .45), sa = lock ? .16 : .34, drop = R(20);
  const c = document.createElement('canvas'); c.width = c.height = S / 2; const ctx = c.getContext('2d'), im = ctx.createImageData(S / 2, S / 2);
  for (let y = 0; y < S / 2; y++) for (let x = 0; x < S / 2; x++) { let r = 0, g = 0, b = 0, a = 0, s = 0;
    for (let k = 0; k < 4; k++) { const sx = 2 * x + (k & 1), sy = 2 * y + (k >> 1), i = sy * S + sx, al = out[4 * i + 3]; r += out[4 * i] * al; g += out[4 * i + 1] * al; b += out[4 * i + 2] * al; a += al; s += dsh[Math.max(0, sy - drop) * S + sx]; }
    a /= 4; s = (s / 4) * sa * (1 - a); const A = a + s, o4 = 4 * (y * S / 2 + x);
    if (A > 0) { im.data[o4] = srgb((r / 4 + sc[0] * s) / A); im.data[o4 + 1] = srgb((g / 4 + sc[1] * s) / A); im.data[o4 + 2] = srgb((b / 4 + sc[2] * s) / A); im.data[o4 + 3] = Math.round(255 * Math.min(1, A)); } }
  ctx.putImageData(im, 0, 0); return c;
}
