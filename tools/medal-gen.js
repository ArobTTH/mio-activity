// Renders every medal (earned and locked) to ../medals/*.webp. Needs Chrome and `npm i puppeteer-core`:
//   node tools/medal-gen.js
// After changing the pictures, rename the MEDALS cache in sw.js so phones fetch them again.
const puppeteer = require('puppeteer-core'), fs = require('fs'), path = require('path');
const app = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
const gly = app.slice(app.indexOf('const GS ='), app.indexOf('const hsl ='));           // GS, GLY, GLY_OF
const tone = app.slice(app.indexOf('const TONE = {'), app.indexOf('// pictograms on a 24 grid'));   // TONE, TONE_OF
const fams = [...app.matchAll(/\bF\('(\w+)', '\w+', '(\w+)'/g)].map(m => [m[1], m[2]]);
const outDir = process.argv[2] || path.join(__dirname, '../medals'), only = process.argv[3];
fs.mkdirSync(outDir, { recursive: true });
(async () => {
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const page = await browser.newPage(); page.on('pageerror', e => console.log('PAGE ERROR', e.message));
  await page.goto('about:blank');
  await page.addScriptTag({ content: 'window.MEDAL_S = 640;' + fs.readFileSync(path.join(__dirname, 'medal-render.js'), 'utf8') + ';' + tone + ';' + gly + ';window.T = { TONE, TONE_OF, GLY, GLY_OF, renderMedal };' });
  const jobs = [];
  for (const [id, t] of fams) jobs.push({ key: id, tone: t, shape: 'hex' });
  for (const id of ['speed', 'sprint', 'many', 'run', 'far', 'day', 'long', 'streak']) jobs.push({ key: 'r-' + id, hue: id, shape: 'circle' });
  jobs.push({ key: 'secret', secret: true, shape: 'hex', lockOnly: true });
  let bytes = 0, n = 0;
  for (const j of jobs) { if (only && j.key !== only) continue;
    for (const locked of j.lockOnly ? [true] : [false, true]) {
      const url = await page.evaluate(async (j, locked) => { const { TONE, TONE_OF, GLY, GLY_OF, renderMedal } = window.T;
        const glyph = j.secret ? '<text x="12" y="19.4" text-anchor="middle" font-size="21" font-weight="700" font-family="Arial, Helvetica, sans-serif">?</text>' : GLY[GLY_OF[j.hue || j.key]];
        if (!glyph) throw new Error('no pictogram for ' + j.key);
        const c = await renderMedal({ shape: j.shape, glyph, color: (TONE[j.tone] || TONE[TONE_OF[j.hue]] || TONE.graphite).b, locked });
        return c.toDataURL('image/webp', 0.9); }, j, locked);
      const buf = Buffer.from(url.split(',')[1], 'base64'); fs.writeFileSync(path.join(outDir, j.key + (locked ? '-l' : '') + '.webp'), buf); bytes += buf.length; n++; } }
  console.log(n, 'images,', Math.round(bytes / 1024), 'KB in', outDir);
  await browser.close();
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
