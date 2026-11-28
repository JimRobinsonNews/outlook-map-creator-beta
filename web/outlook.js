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
const SEASONS = [
  { id: 'DJF', label: 'Dec-Jan-Feb 2026-27' },
  { id: 'JFM', label: 'Jan-Feb-Mar 2027' },
  { id: 'FMA', label: 'Feb-Mar-Apr 2027' },
  { id: 'MAM', label: 'Mar-Apr-May 2027' },
];

const state = { variable: 'temp', season: SEASONS[0].id, theme: 'light', source: 'demo', realFields: {} };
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

/* Meteomatics adapter. Fetches a regular lon/lat grid through the authenticated /api proxy and
 * returns a smooth field. The query below is a CONFIG POINT: set the parameter names/model to the
 * seasonal product on your Meteomatics plan (see README). Expected response: Meteomatics grid JSON
 * (data[].coordinates[].dates[].value), where value = signed % (above positive, below negative). */
const MM = {
  grid: { latN: 72, latS: 18, lonW: -170, lonE: -64, res: 1 },
  query: (variable, season) => `/api/2026-12-01T00:00:00Z/${variable === 'temp' ? 't_2m:C' : 'precip_24h:mm'}/` +
         `{latN},{lonW}_{latS},{lonE}:{res},{res}/json`,   // placeholder – replace with seasonal outlook parameter
};
async function loadMeteomaticsField(variable, season) {
  const g = MM.grid;
  const url = MM.query(variable, season).replace('{latN}', g.latN).replace('{latS}', g.latS)
    .replace('{lonW}', g.lonW).replace('{lonE}', g.lonE).replaceAll('{res}', g.res);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Meteomatics ${r.status}`);
  const j = await r.json();
  const pts = j.data[0].coordinates;
  const nx = Math.round((g.lonE - g.lonW) / g.res) + 1, ny = Math.round((g.latN - g.latS) / g.res) + 1;
  const vals = new Float32Array(nx * ny);
  for (const c of pts) {
    const ix = Math.round((c.lon - g.lonW) / g.res), iy = Math.round((g.latN - c.lat) / g.res);
    vals[iy * nx + ix] = c.dates[0].value;
  }
  return gridField(vals, nx, ny, g, 1.5);
}
function gridField(vals, nx, ny, g, blurSigma) {
  const v = blurSigma ? gaussBlur(vals, nx, ny, blurSigma) : vals;
  return (lon, lat) => {
    const fx = (lon - g.lonW) / g.res, fy = (g.latN - lat) / g.res;
    if (fx < 0 || fy < 0 || fx > nx - 1 || fy > ny - 1) return 0;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(x0 + 1, nx - 1), y1 = Math.min(y0 + 1, ny - 1);
    const tx = fx - x0, ty = fy - y0;
    return (v[y0 * nx + x0] * (1 - tx) + v[y0 * nx + x1] * tx) * (1 - ty) + (v[y1 * nx + x0] * (1 - tx) + v[y1 * nx + x1] * tx) * ty;
  };
}
function gaussBlur(a, nx, ny, s) {
  const r = Math.ceil(s * 3), k = []; let sum = 0;
  for (let i = -r; i <= r; i++) { const w = Math.exp(-(i * i) / (2 * s * s)); k.push(w); sum += w; }
  const pass = (src, horiz) => { const out = new Float32Array(src.length);
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { let t = 0;
      for (let i = -r; i <= r; i++) { const xx = horiz ? Math.min(nx - 1, Math.max(0, x + i)) : x, yy = horiz ? y : Math.min(ny - 1, Math.max(0, y + i)); t += src[yy * nx + xx] * k[i + r]; }
      out[y * nx + x] = t / sum; } return out; };
  return pass(pass(a, true), false);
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
  const key = [state.source, v, season.id].join('|');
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
  ctx.fillText(real ? 'Data: Meteomatics' : 'DEMO DATA – synthetic, not a forecast. Connect to Meteomatics for live data.', 40, H - 14);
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
  $('#export').onclick = exportPng;
  logo.onload = () => draw();
  await loadGeometry(); await initAuth(); await refresh();
})();
})();
