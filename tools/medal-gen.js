// Draws every medal to ../medals/*.webp: one picture per tier of every series (the number is part of the
// artwork), the eight personal records (with an empty number box the app fills in), and the hidden one.
// Needs Chrome and `npm i puppeteer-core`; the lettering uses Bahnschrift, which ships with Windows.
//   node tools/medal-gen.js
// After changing the pictures, rename the MEDALS cache in sw.js so phones fetch them again.
const puppeteer = require(process.env.PPTR || 'puppeteer-core'), fs = require('fs'), path = require('path');
const APP = process.env.APP_DIR || path.join(__dirname, '..');
const app = fs.readFileSync(path.join(APP, 'app.js'), 'utf8');
const gly = app.slice(app.indexOf('const GS ='), app.indexOf('const hsl ='));
const tone = app.slice(app.indexOf('const TONE = {'), app.indexOf('// pictograms on a 24 grid'));
const gradeSrc = app.slice(app.indexOf('const medalGrade ='), app.indexOf('\n', app.indexOf('const medalGrade =')));
// the series and their tiers, read out of the app by running that part of it with everything else stubbed
function series(unit) {
  const src = app.slice(app.indexOf('  const km = (n, title, val, en)'), app.indexOf('  // --- what the page shows ---'));
  const fams = [], none = () => [], P = new Proxy({}, { get: () => '' });
  const F = (id, cat, tone, icon, kind, ev, tiers, o) => fams.push({ id, tone, unit: o.unit, tiers: tiers.map(t => t[2]) });
  new Function('F', 'S', 'SPK', 'spU', 'IC', 'W', 'Lv', 'Dy', 'Wk', 'live', 'distText', 'durText', 'spdText', src)(
    F, { speedUnit: unit }, () => unit === 'mph' ? 2.236936 : 3.6, () => unit === 'mph' ? 'mph' : 'km/h', P, none, none, none, none, [], String, String, String);
  return fams;
}
const LABEL = { dist: 'TOTAL DISTANCE', far: 'LONGEST OUTING', day: 'DAILY DISTANCE', week: 'WEEKLY DISTANCE', month: 'MONTHLY DISTANCE', vmax: 'TOP SPEED', fast: 'FAST RUNS', rb: 'RECORD BREAKER',
  spr: 'TOTAL SPRINTS', sprlen: 'LONGEST SPRINT', sprn: 'SPRINTS IN A RUN', sprdist: 'SPRINT DISTANCE', streak: 'DAY STREAK', days: 'ACTIVE DAYS', walks: 'TOTAL OUTINGS', hours: 'HOURS IN MOTION',
  perfect: 'PERFECT DAYS', goal: 'GOAL STREAK', fullweek: 'FULL WEEKS', early: 'EARLY STARTS', night: 'NIGHT WALKS', long: 'LONGEST SESSION', triple: 'TRIPLE DAYS', weekend: 'FULL WEEKENDS',
  park: 'DOG PARK VISITS', places: 'PLACES VISITED', away: 'FAR FROM HOME', zoom: 'ZOOMIES', combo: 'RAPID FIRE', quick: 'FAST START', zen: 'ZEN WALKS', midnight: 'MIDNIGHT WALKS', allday: 'ALL-DAY DOG' };
const RECORD = { speed: 'TOP SPEED', sprint: 'LONGEST SPRINT', run: 'MOST RUNNING', far: 'LONGEST OUTING', long: 'LONGEST SESSION', many: 'MOST SPRINTS', day: 'BEST DAY', streak: 'BEST STREAK' };
const UNIT = { km: ' KM', m: ' M', 'km/h': ' KM/H', mph: ' MPH', '小时': ' H', '分钟': ' MIN' };
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
const outDir = process.argv[2] || path.join(APP, 'medals');
(async () => {
  const jobs = [], grade = new Function(gradeSrc + '; return medalGrade;')();
  for (const unit of ['kmh', 'mph']) for (const f of series(unit)) { if (unit === 'mph' && f.id !== 'vmax') continue; if (!LABEL[f.id]) throw new Error('no lettering for ' + f.id);
    f.tiers.forEach((v, i) => jobs.push({ key: `${f.id}-${i + 1}${unit === 'mph' ? 'm' : ''}`, g: f.id, tone: f.tone, grade: grade(i, f.tiers.length), label: LABEL[f.id], number: v + (UNIT[f.unit] || ''), roman: ROMAN[i] })); }
  for (const [id, label] of Object.entries(RECORD)) jobs.push({ key: 'r-' + id, g: id, hue: id, grade: 4, label, number: null, box: 232, roman: null, round: true });
  jobs.push({ key: 'secret', secret: true, tone: 'navy', grade: 2, label: 'CLASSIFIED', number: '???', roman: null });
  fs.rmSync(outDir, { recursive: true, force: true }); fs.mkdirSync(outDir, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const page = await browser.newPage(); page.on('pageerror', e => console.log('PAGE ERROR', e.message));
  await page.goto('about:blank');
  await page.addScriptTag({ content: 'window.MEDAL_S = 720;' + fs.readFileSync(path.join(__dirname, 'medal-draw.js'), 'utf8') + ';' + tone + ';' + gly + ';window.T = { TONE, TONE_OF, GLY, GLY_OF, drawMedal };' });
  if (!await page.evaluate(() => document.fonts.check('700 20px Bahnschrift'))) console.log('warning: Bahnschrift is missing, the lettering will fall back to another font');
  let bytes = 0;
  for (const j of jobs) {
    const url = await page.evaluate(async j => { const { TONE, TONE_OF, GLY, GLY_OF, drawMedal } = window.T;
      const glyph = j.secret ? '<text x="12" y="19.4" text-anchor="middle" font-size="21" font-weight="700" font-family="Arial, Helvetica, sans-serif">?</text>' : GLY[GLY_OF[j.g]];
      if (!glyph) throw new Error('no pictogram for ' + j.key);
      return (await drawMedal({ ...j, tone: TONE[j.tone] || TONE[TONE_OF[j.hue]] || TONE.graphite, glyph })).toDataURL('image/webp', 0.86); }, j);
    const buf = Buffer.from(url.split(',')[1], 'base64'); fs.writeFileSync(path.join(outDir, j.key + '.webp'), buf); bytes += buf.length; }
  console.log(jobs.length, 'images,', Math.round(bytes / 1024), 'KB in', outDir);
  await browser.close();
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
