/* Seasonal outlook map – smooth, contour-style rendering of signed probabilities.
 *
 * Data model: a "field" is a function (lon, lat) -> signed percent.
 *   +N  = N% chance of ABOVE normal,  -N = N% chance of BELOW normal,  |N| < 33 = equal chances.
 * Rendering never builds polygons: the field is sampled per pixel, bilinearly upsampled and
 * quantised into the NOAA-style 33-40 / 40-50 / ... / 90-100 bands, so band edges are smooth curves.
 */
(() => {
const W = 2000, H = 1546, LOW = 2;            // canvas size, field resolution divisor
const BIN_LABELS = ['33-40%', '40-50%', '50-60%', '60-70%', '70-80%', '80-90%', '90-100%'];
const PALETTES = {
  temp: {
    above: ['#E8B167', '#E38B4B', '#DA5A32', '#C93A18', '#B02A06', '#801F05', '#5A1500'],
    below: ['#C0CDE9', '#A5C2E3', '#7DB4E0', '#3CA0E0', '#0066B2', '#2A216F', '#1B1A52'],
  },
  precip: {
    above: ['#B2D8AF', '#95CE86', '#46B037', '#05A02D', '#007A22', '#265E0B', '#164800'],
    below: ['#F0D590', '#D8A850', '#B86B35', '#9A5030', '#8B4040', '#7D4000', '#4E2E2D'],
  },
};
const THEMES = {
  light: { bg: '#ffffff', land: '#ffffff', border: '#5a5f66', ink: '#0b0d10', muted: '#4b5563', halo: '#ffffff', swatchEdge: '#8a9099' },
  dark:  { bg: '#0d1117', land: '#1a212b', border: '#6f7b8c', ink: '#eef1f5', muted: '#a3adbb', halo: '#0d1117', swatchEdge: '#5b6676' },
};
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const SEASONS = (() => {            // next four 3-month windows, starting next month
  const now = new Date(), out = [];
  for (let i = 1; i <= 4; i++) {
    const y = now.getUTCFullYear(), m0 = now.getUTCMonth() + i, start = new Date(Date.UTC(y, m0, 1)), end = new Date(Date.UTC(y, m0 + 3, 0, 12));
    const ms = [0, 1, 2].map(k => MON[(start.getUTCMonth() + k) % 12]), y2 = end.getUTCFullYear();
    out.push({ id: ms.join('').toUpperCase() + start.getUTCFullYear(), label: `${ms.join('-')} ${start.getUTCFullYear() === y2 ? y2 : start.getUTCFullYear() + '-' + String(y2).slice(2)}`,
      start: new Date(start.getTime() + 12 * 3600e3), end });
  }
  return out;
})();
const seasonWindow = id => SEASONS.find(s => s.id === id);

const state = { variable: 'temp', season: SEASONS[0].id, theme: 'light', source: 'demo', realFields: {}, rev: 0 };
const $ = s => document.querySelector(s);
const canvas = $('#map'); canvas.width = W; canvas.height = H;
const ctx = canvas.getContext('2d', { willReadFrequently: true });

/* ---------- geometry ---------- */
let projection, landFeature, statesMesh, lonlat, landMask, stateData;
async function loadGeometry() {
  const us = await (await fetch('vendor/states-10m.json')).json();
  landFeature = topojson.feature(us, us.objects.nation);
  statesMesh = topojson.mesh(us, us.objects.states, (a, b) => a !== b);
  projection = d3.geoAlbersUsa().fitExtent([[30, 215], [W - 30, H - 190]], landFeature);
  const lw = W / LOW, lh = H / LOW;
  lonlat = new Float32Array(lw * lh * 2);
  for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) {
    const p = projection.invert([(x + 0.5) * LOW, (y + 0.5) * LOW]);
    const i = (y * lw + x) * 2;
    lonlat[i] = p ? p[0] : NaN; lonlat[i + 1] = p ? p[1] : NaN;
  }
  const c = document.createElement('canvas'); c.width = lw; c.height = lh;
  const g = c.getContext('2d'); g.scale(1 / LOW, 1 / LOW);
  g.beginPath(); d3.geoPath(projection, g)(landFeature); g.fill();
  const px = g.getImageData(0, 0, lw, lh).data;
  landMask = new Uint8Array(lw * lh);
  for (let i = 0; i < landMask.length; i++) landMask[i] = px[i * 4 + 3] > 127 ? 1 : 0;
}

/* ---------- data sources ---------- */
const blob = (lon, lat, a, lo, la, sx, sy) => a * Math.exp(-(((lon - lo) / sx) ** 2 + ((lat - la) / sy) ** 2));
const DEMO = {                                // synthetic – shaped like a typical outlook, NOT a forecast
  temp: (lon, lat) =>
    blob(lon, lat, 70, -121.5, 47.5, 6, 3.5) + blob(lon, lat, 56, -88, 45.5, 9, 4.5) +
    blob(lon, lat, 56, -71, 44.5, 6, 3.5) + blob(lon, lat, 44, -96, 39, 16, 7) +
    blob(lon, lat, 42, -76, 38.5, 7, 3.5) + blob(lon, lat, 58, -148, 64, 14, 4) +
    blob(lon, lat, 50, -137, 57.5, 5, 3) + blob(lon, lat, 40, -157, 20.5, 4, 2) -
    blob(lon, lat, 25, -108, 35, 10, 5) - blob(lon, lat, 12, -90, 31, 6, 3),
  precip: (lon, lat) =>
    blob(lon, lat, 78, -83, 29.5, 6, 4) + blob(lon, lat, 56, -78, 35, 5, 4) +
    blob(lon, lat, 62, -118, 33.2, 5, 2.8) + blob(lon, lat, 48, -99, 33.5, 11, 5) +
    blob(lon, lat, 52, -91, 30, 7, 2.6) + blob(lon, lat, 40, -72, 42, 4, 3) + blob(lon, lat, 38, -105, 37, 12, 5) -
    blob(lon, lat, 62, -114, 48.2, 5, 2.8) - blob(lon, lat, 40, -87, 46.2, 4.5, 1.8) -
    blob(lon, lat, 62, -156, 62, 9, 4) - blob(lon, lat, 20, -87, 41, 3, 2),
};
function demoField(variable) { return DEMO[variable]; }

/* Meteomatics adapter (experimental): "anomaly from mix".
 * The account exposes no seasonal ensemble, so the outlook is derived from the `mix` model:
 *   forecast = mean of t_2m / precip_24h sampled every 3 days over the season (12 UTC)
 *   climate  = the same samples for CLIMO_YEARS past seasons (mean and standard deviation per point)
 *   anomaly z = (forecast - mean) / sd  ->  tercile probabilities under a normal assumption,
 *   with the forecast shift damped by SKILL (we don't claim more skill than we have).
 * Output is the same signed-percent field the demo uses, interpolated smoothly between grid points. */
const MM = { stepLat: 2, stepLon: 2.5, batch: 60, climoYears: [1991,1993,1995,1997,1999,2001,2003,2005,2007,2009,2011,2013,2015,2017,2019,2021,2023,2025], baseMaxYear: 2020,
  skipDays: 21, mixWeight: 0.5, skill: 0.4, zMax: 2.5, equalBelow: 38, radiusKm: 400 };
const PARAM = { temp: 't_2m:C', precip: 'precip_24h:mm' };
let gridPts = null;
function gridPoints() {
  if (gridPts) return gridPts;
  gridPts = [];
  const lw = W / LOW;
  for (let lat = 19; lat <= 71; lat += MM.stepLat) for (let lon = -168; lon <= -66; lon += MM.stepLon) {
    const p = projection([lon, lat]); if (!p) continue;
    const x = Math.round(p[0] / LOW), y = Math.round(p[1] / LOW);
    if (x >= 0 && x < lw && y >= 0 && y < H / LOW && landMask[y * lw + x]) gridPts.push({ lat, lon });
  }
  return gridPts;
}
const iso = d => d.toISOString().replace('.000Z', 'Z');
async function mcpCall(name, args, tries = 4) {
  for (let attempt = 1; ; attempt++) {
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 60000);
    try {
      const r = await fetch('/mcp', { method: 'POST', signal: ac.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      if (r.status === 401) throw Object.assign(new Error('Not connected to Meteomatics'), { fatal: true });
      const j = await r.json(), text = j.result && j.result.content && j.result.content[0] && j.result.content[0].text;
      if (!text) throw new Error('MCP error: ' + JSON.stringify(j.error || j).slice(0, 160));
      let d; try { d = JSON.parse(text); } catch { throw Object.assign(new Error(text.slice(0, 160)), { fatal: true }); }
      if (d.status === 'ERROR' || !d.data) throw Object.assign(new Error(d.message || 'Meteomatics error'), { fatal: true });
      return d.data[0].coordinates.map(c => c.dates.map(x => x.value));
    } catch (e) {
      if (e.fatal || attempt >= tries) throw e;           // timeouts / transient errors: retry
    } finally { clearTimeout(timer); }
  }
}
// mean over the season's samples for every grid point (batched, a few in parallel)
async function seasonMeans(pts, param, start, end, step) {
  const out = new Array(pts.length), jobs = [];
  for (let i = 0; i < pts.length; i += MM.batch) jobs.push(i);
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < jobs.length) {
      const i = jobs[next++], slice = pts.slice(i, i + MM.batch);
      const rows = await mcpCall('get_weather_for_locations', { locations: slice.map((p, k) => ({ name: 'p' + (i + k), lat: p.lat, lon: p.lon })),
        parameters: param, model: 'mix', starttime: iso(start), endtime: iso(end), interval: step });
      rows.forEach((v, k) => { out[i + k] = v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN; });
    }
  }));
  return out;
}
const phi = z => { const t = 1 / (1 + 0.2316419 * Math.abs(z)), d = 0.3989423 * Math.exp(-z * z / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; };

const rawCache = {};   // variable|season|skipDays -> { pts, fc, ym }  (so the mix-weight slider needs no refetch)
async function loadMeteomaticsField(variable, season) {
  const rk = [variable, season, MM.skipDays].join('|');
  if (!rawCache[rk]) rawCache[rk] = await fetchRaw(variable, season);
  return computeField(rawCache[rk], variable, season);
}
async function fetchRaw(variable, season) {
  const pts = gridPoints(), param = PARAM[variable], se = seasonWindow(season), step = variable === 'temp' ? 'P3D' : 'P2D';
  const t0 = new Date(se.start.getTime() + MM.skipDays * 864e5);          // skip the weather-driven first weeks
  const sync = (a, y) => new Date(Date.UTC(a.getUTCFullYear() + y, a.getUTCMonth(), a.getUTCDate(), 12));
  setStatus('Meteomatics: forecast season…');
  const fc = await seasonMeans(pts, param, t0, se.end, step);
  // per-year seasonal means for the same dates in past years (slow part, cached in the browser)
  const ckey = ['clim3', variable, se.start.getUTCMonth(), pts.length, MM.skipDays, MM.climoYears.join('-')].join('|');
  let ym = null;
  try { ym = JSON.parse(localStorage.getItem(ckey) || 'null'); } catch { /* no cache */ }
  if (!ym) {
    ym = []; let k = 0, failed = 0;
    for (const y of MM.climoYears) {
      setStatus(`Meteomatics: climatology ${++k}/${MM.climoYears.length} (first run only)…`);
      const shift = y - se.start.getUTCFullYear();
      try { ym.push(await seasonMeans(pts, param, sync(t0, shift), sync(se.end, shift), step)); }
      catch (e) { if (e.fatal) throw e; failed++; ym.push(pts.map(() => NaN)); console.warn('climatology year skipped', y, e); }
    }
    if (!failed) try { localStorage.setItem(ckey, JSON.stringify(ym)); } catch { /* quota */ }
  }
  return { pts, fc, ym };
}
function computeField({ pts, fc, ym }, variable, season) {
  const yrs = MM.climoYears, ty = seasonWindow(season).start.getUTCFullYear();
  const vals = pts.map((p, i) => {
    const series = yrs.map((y, j) => [y, ym[j][i]]).filter(a => Number.isFinite(a[1]));
    const base = series.filter(a => a[0] <= MM.baseMaxYear), n = base.length;
    if (n < 5 || !Number.isFinite(fc[i])) return 0;
    const mu = base.reduce((a, b) => a + b[1], 0) / n, sd = Math.sqrt(base.reduce((a, b) => a + (b[1] - mu) ** 2, 0) / n);
    // linear trend over all years -> expected value for the target year (what NOAA calls the trend component)
    const mx = series.reduce((a, b) => a + b[0], 0) / series.length, my = series.reduce((a, b) => a + b[1], 0) / series.length;
    const sxx = series.reduce((a, b) => a + (b[0] - mx) ** 2, 0), slope = sxx ? series.reduce((a, b) => a + (b[0] - mx) * (b[1] - my), 0) / sxx : 0;
    const trendPred = my + slope * (ty - mx), expect = trendPred + MM.mixWeight * (fc[i] - trendPred);
    let z = (expect - mu) / Math.max(sd, variable === 'temp' ? 0.4 : 0.15);
    z = Math.max(-MM.zMax, Math.min(MM.zMax, z));
    const above = (1 - phi(0.43 - MM.skill * z)) * 100, below = phi(-0.43 - MM.skill * z) * 100, top = Math.max(above, below);
    return top < MM.equalBelow ? 0 : (above >= below ? top : -top);
  });
  return scatterField(pts, vals);
}
// Gaussian-kernel interpolation of scattered points: a smooth surface, no polygons.
function scatterField(pts, vals) {
  const h = MM.radiusKm, cosd = Math.PI / 180;
  return (lon, lat) => {
    let sw = 0, sv = 0; const k = 111 * Math.cos(lat * cosd);
    for (let i = 0; i < pts.length; i++) {
      const dy = (lat - pts[i].lat) * 111; if (dy > 3 * h || dy < -3 * h) continue;
      const dx = (lon - pts[i].lon) * k, d2 = dx * dx + dy * dy, w = Math.exp(-d2 / (2 * h * h));
      sw += w; sv += w * vals[i];
    }
    return sw < 1e-4 ? 0 : sv / sw;
  };
}

/* ---------- field -> raster (smooth bands) ---------- */
let lowField = null, lowKey = '';
function binOf(v) { const a = Math.abs(v); return a < 33 ? -1 : a < 40 ? 0 : Math.min(6, Math.floor(a / 10) - 3); }
function hex(h) { return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]; }

function sampleLow(field) {
  const lw = W / LOW, lh = H / LOW, out = new Float32Array(lw * lh);
  for (let i = 0; i < out.length; i++) {
    const lon = lonlat[i * 2];
    out[i] = (landMask[i] && !Number.isNaN(lon)) ? field(lon, lonlat[i * 2 + 1]) : 0;
  }
  return out;
}
function paintField(target, low, variable, theme) {
  const lw = W / LOW, lh = H / LOW, img = target.createImageData(W, H), d = img.data;
  const pal = { a: PALETTES[variable].above.map(hex), b: PALETTES[variable].below.map(hex) };
  const base = hex(THEMES[theme].land);
  for (let Y = 0; Y < H; Y++) {
    const fy = Math.min(lh - 1.001, Math.max(0, (Y + 0.5) / LOW - 0.5)), y0 = fy | 0, ty = fy - y0;
    for (let X = 0; X < W; X++) {
      const fx = Math.min(lw - 1.001, Math.max(0, (X + 0.5) / LOW - 0.5)), x0 = fx | 0, tx = fx - x0, i = y0 * lw + x0;
      const v = (low[i] * (1 - tx) + low[i + 1] * tx) * (1 - ty) + (low[i + lw] * (1 - tx) + low[i + lw + 1] * tx) * ty;
      const b = binOf(v), c = b < 0 ? base : (v > 0 ? pal.a[b] : pal.b[b]), o = (Y * W + X) * 4;
      d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = 255;
    }
  }
  target.putImageData(img, 0, 0);
}

/* ---------- region labels (Above / Below / Equal Chances) ---------- */
function regionLabels(low) {
  const lw = W / LOW, lh = H / LOW, cat = new Int8Array(lw * lh), seen = new Uint8Array(lw * lh), res = [];
  for (let i = 0; i < cat.length; i++) cat[i] = !landMask[i] ? -9 : Math.abs(low[i]) < 33 ? 0 : low[i] > 0 ? 1 : -1;
  const total = landMask.reduce((s, v) => s + v, 0);
  for (let s = 0; s < cat.length; s++) {
    if (seen[s] || cat[s] === -9) continue;
    const q = [s], members = []; seen[s] = 1;
    for (let h = 0; h < q.length; h++) { const i = q[h]; members.push(i); const x = i % lw;
      for (const j of [i - 1, i + 1, i - lw, i + lw]) if (j >= 0 && j < cat.length && !seen[j] && cat[j] === cat[s] && !(Math.abs(j % lw - x) > 1)) { seen[j] = 1; q.push(j); } }
    if (members.length < total * 0.035) continue;
    let sx = 0, sy = 0; for (const i of members) { sx += i % lw; sy += (i / lw) | 0; }
    const cx = sx / members.length, cy = sy / members.length; let best = members[0], bd = 1e18;
    for (const i of members) { const dd = (i % lw - cx) ** 2 + ((i / lw | 0) - cy) ** 2; if (dd < bd) { bd = dd; best = i; } }
    res.push({ kind: cat[s], x: (best % lw) * LOW, y: ((best / lw) | 0) * LOW });
  }
  return res;
}

/* ---------- drawing ---------- */
const logo = new Image(); logo.src = 'assets/meteomatics-logo.png';
function rr(g, x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); }
function haloText(g, t, x, y, T, align = 'center') { g.textAlign = align; g.lineWidth = 7; g.strokeStyle = T.halo; g.lineJoin = 'round'; g.strokeText(t, x, y); g.fillStyle = T.ink; g.fillText(t, x, y); }

function draw() {
  if (!projection) return;
  const T = THEMES[state.theme], v = state.variable, season = SEASONS.find(s => s.id === state.season);
  const real = state.source === 'meteomatics' && state.realFields[v + season.id];
  const field = real || demoField(v);
  const key = [state.source, v, season.id, state.rev].join('|');
  if (key !== lowKey) { lowField = sampleLow(field); lowKey = key; }

  ctx.fillStyle = T.bg; ctx.fillRect(0, 0, W, H);

  // smooth bands, clipped to land
  const off = document.createElement('canvas'); off.width = W; off.height = H;
  paintField(off.getContext('2d'), lowField, v, state.theme);
  ctx.save(); ctx.beginPath(); d3.geoPath(projection, ctx)(landFeature); ctx.clip(); ctx.drawImage(off, 0, 0); ctx.restore();
  ctx.lineJoin = 'round'; ctx.strokeStyle = T.border;
  ctx.lineWidth = 1.6; ctx.beginPath(); d3.geoPath(projection, ctx)(statesMesh); ctx.stroke();
  ctx.lineWidth = 2.4; ctx.beginPath(); d3.geoPath(projection, ctx)(landFeature); ctx.stroke();

  // region labels
  ctx.font = '700 38px "Helvetica Neue", Arial, sans-serif'; ctx.textBaseline = 'middle';
  for (const L of regionLabels(lowField)) {
    if (L.kind === 0) { haloText(ctx, 'Equal', L.x, L.y - 22, T); haloText(ctx, 'Chances', L.x, L.y + 22, T); }
    else haloText(ctx, L.kind > 0 ? 'Above' : 'Below', L.x, L.y, T);
  }

  // title block
  ctx.textBaseline = 'alphabetic'; ctx.fillStyle = T.ink; ctx.textAlign = 'center';
  ctx.font = '400 92px "Helvetica Neue", Arial, sans-serif';
  ctx.fillText(`Seasonal ${v === 'temp' ? 'Temperature' : 'Precipitation'} Outlook`, W / 2, 105);
  ctx.font = '700 44px "Helvetica Neue", Arial, sans-serif'; ctx.textAlign = 'right'; ctx.fillText('Valid:', W / 2 - 4, 158);
  ctx.textAlign = 'left'; ctx.font = '400 44px "Helvetica Neue", Arial, sans-serif'; ctx.fillText(season.label, W / 2 + 30, 158);
  const issued = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  ctx.textAlign = 'right'; ctx.font = '700 44px "Helvetica Neue", Arial, sans-serif'; ctx.fillText('Issued:', W / 2 - 4, 206);
  ctx.textAlign = 'left'; ctx.font = '400 44px "Helvetica Neue", Arial, sans-serif'; ctx.fillText(issued, W / 2 + 30, 206);

  // logo on a light plate (positive logo, light background — works in both themes)
  if (logo.complete && logo.naturalWidth) {
    const lh = 84, lw = logo.naturalWidth / logo.naturalHeight * lh;
    ctx.fillStyle = '#ffffff'; rr(ctx, 40, 30, lw + 36, lh + 28, 14); ctx.fill();
    ctx.drawImage(logo, 58, 44, lw, lh);
  }

  drawLegend(ctx, T, v);

  ctx.textAlign = 'left'; ctx.font = '400 26px "Helvetica Neue", Arial, sans-serif'; ctx.fillStyle = T.muted;
  ctx.fillText(real ? 'Experimental: trend + Meteomatics "mix" vs 1991-2020 climate, not a probabilistic seasonal forecast' : 'DEMO DATA – synthetic, not a forecast. Connect to Meteomatics for live data.', 40, H - 14);
}

function drawLegend(g, T, v) {          // horizontal strip along the bottom
  const pal = PALETTES[v], top = H - 175, sw = 104, sh = 30, font = f => `${f} "Helvetica Neue", Arial, sans-serif`;
  g.fillStyle = T.ink; g.textAlign = 'center'; g.font = font('700 32px');
  g.fillText('Probability (Percent Chance)', W / 2, top);
  const groups = [{ n: 'Above Normal', c: pal.above, x: 70 }, { n: 'Equal Chances', c: null, x: W / 2 - 52 }, { n: 'Below Normal', c: pal.below, x: W - 70 - sw * 7 }];
  for (const grp of groups) {
    const w = grp.c ? sw * 7 : sw;
    g.fillStyle = T.ink; g.textAlign = 'center'; g.font = font('700 26px'); g.fillText(grp.n, grp.x + w / 2, top + 44);
    g.font = font('400 23px');
    if (!grp.c) { g.fillStyle = T.land; g.strokeStyle = T.swatchEdge; g.lineWidth = 2; g.fillRect(grp.x, top + 60, sw, sh); g.strokeRect(grp.x, top + 60, sw, sh); continue; }
    grp.c.forEach((hexc, i) => {
      const x = grp.x + i * sw;
      g.fillStyle = hexc; g.fillRect(x, top + 60, sw, sh); g.strokeStyle = T.swatchEdge; g.lineWidth = 1; g.strokeRect(x, top + 60, sw, sh);
      g.fillStyle = T.ink; g.fillText(BIN_LABELS[i], x + sw / 2, top + 60 + sh + 26);
    });
  }
}

/* ---------- UI ---------- */
function setStatus(t) { $('#status').textContent = t || ''; }
async function ensureReal() {
  const v = state.variable, s = state.season, k = v + s;
  if (state.source !== 'meteomatics' || state.realFields[k]) return;
  setStatus('Loading Meteomatics data…');
  try { state.realFields[k] = await loadMeteomaticsField(v, s); setStatus(''); }
  catch (e) { console.error(e); state.source = 'demo'; setStatus('Meteomatics query failed – showing demo data'); }
}
async function refresh() { await ensureReal(); draw(); }

function exportPng() {
  canvas.toBlob(b => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(b);
    a.download = `outlook-${state.variable}-${state.season}-${state.theme}.png`; a.click(); URL.revokeObjectURL(a.href);
  }, 'image/png');
}

async function initAuth() {
  let st = null;
  try { st = await (await fetch('/auth/status')).json(); } catch { /* static hosting */ }
  const btn = $('#connect');
  if (!st) { btn.hidden = true; setStatus('Demo mode (no server)'); return; }
  if (st.connected) { state.source = 'meteomatics'; btn.textContent = 'Connected ✓ – Disconnect'; }
  btn.onclick = async () => {
    if (st.connected) { await fetch('/auth/logout'); location.reload(); return; }
    const r = await fetch('/auth/login', { redirect: 'manual' });
    if (r.status === 501) { setStatus('OAuth not configured on the server (see README)'); return; }
    location.href = '/auth/login';
  };
}

(async () => {
  $('#season').innerHTML = SEASONS.map(s => `<option value="${s.id}">${s.label}</option>`).join('');
  $('#season').onchange = e => { state.season = e.target.value; refresh(); };
  document.querySelectorAll('#varGroup button').forEach(b => b.onclick = () => {
    state.variable = b.dataset.var; document.querySelectorAll('#varGroup button').forEach(x => x.classList.toggle('on', x === b)); refresh(); });
  document.querySelectorAll('#themeGroup button').forEach(b => b.onclick = () => {
    state.theme = b.dataset.theme; document.documentElement.dataset.theme = state.theme;
    document.querySelectorAll('#themeGroup button').forEach(x => x.classList.toggle('on', x === b)); draw(); });
  const retune = () => { state.realFields = {}; state.rev++; refresh(); };
  $('#mixW').oninput = e => { MM.mixWeight = e.target.value / 100; $('#mixWv').textContent = MM.mixWeight.toFixed(2); retune(); };
  $('#skipW').onchange = e => { MM.skipDays = e.target.value * 7; retune(); };
  $('#skipW').oninput = e => { $('#skipWv').textContent = e.target.value + ' wk'; };
  $('#export').onclick = exportPng;
  logo.onload = () => draw();
  await loadGeometry(); await initAuth(); await refresh();
})();
})();
