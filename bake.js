// In-browser map baker: turns anyone's GPX into a real-map world, the same shape as tools/bake.py makes.
// Elevation: AWS Terrain Tiles (terrarium PNGs). Land, water, roads, buildings, places: OpenStreetMap via
// OpenFreeMap vector tiles (OpenMapTiles schema). No keys, no accounts; tiles are cached by the browser.
import { VectorTile } from 'https://cdn.jsdelivr.net/npm/@mapbox/vector-tile@2.0.3/+esm';
import Pbf from 'https://cdn.jsdelivr.net/npm/pbf@4.0.1/+esm';
import { realFrom, LAND, sunTimes } from './real.js?v=34';

const DEM_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const OFM = 'https://tiles.openfreemap.org/planet';
const FS = 10, BLK = 32;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const R_E = 6371008.8, rad = Math.PI / 180;
const hav = (la1, lo1, la2, lo2) => { const a = Math.sin((la2 - la1) * rad / 2) ** 2 + Math.cos(la1 * rad) * Math.cos(la2 * rad) * Math.sin((lo2 - lo1) * rad / 2) ** 2; return 2 * R_E * Math.asin(Math.sqrt(a)); };

// ───────────────────────── GPX in
export function parseGPX(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('that file isn\'t a GPX we can read');
  const pts = [];
  for (const p of doc.querySelectorAll('trkpt, rtept')) {
    const lat = +p.getAttribute('lat'), lon = +p.getAttribute('lon'), tt = p.querySelector('time')?.textContent;
    if (isFinite(lat) && isFinite(lon)) pts.push([lat, lon, tt ? Date.parse(tt) : null]);
  }
  if (pts.length < 2) throw new Error('no track points in that GPX');
  const wpts = [...doc.querySelectorAll('wpt')].map(w => [(w.querySelector('name')?.textContent || w.querySelector('cmt')?.textContent || '').trim().slice(0, 40), +w.getAttribute('lat'), +w.getAttribute('lon')]).filter(w => w[0]).slice(0, 60);
  const name = (doc.querySelector('trk > name')?.textContent || doc.querySelector('metadata > name')?.textContent || doc.querySelector('rte > name')?.textContent || '').trim().slice(0, 80);
  const timed = pts.filter(p => p[2] != null && isFinite(p[2])).length > pts.length * 0.9;
  let km = 0; for (let i = 1; i < pts.length; i++) km += hav(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) / 1000;
  return { name, pts, wpts, timed, km, t0: timed ? pts.find(p => p[2] != null)[2] : null };
}

// a compact, shareable description of a run: resampled every 15 m, ints, deltas
export function makeSpec(gpx, { name, trim, start, utc, target }) {
  let pts = gpx.pts;
  if (gpx.timed) { let last = -Infinity; pts = pts.filter(p => p[2] != null && p[2] >= last && (last = p[2], true)); }
  // resample by distance
  const d = [0]; for (let i = 1; i < pts.length; i++) d.push(d[i - 1] + hav(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]));
  const L = d[d.length - 1], cut = trim ? Math.min(400, L * 0.1) : 0, out = [];
  for (let s = cut, j = 0; s <= L - cut + 1e-6; s += 15) {
    while (j < pts.length - 2 && d[j + 1] < s) j++;
    const f = d[j + 1] > d[j] ? clamp((s - d[j]) / (d[j + 1] - d[j]), 0, 1) : 0, a = pts[j], b = pts[j + 1];
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, gpx.timed ? a[2] + (b[2] - a[2]) * f : null]);
  }
  const la = [], lo = [], t = []; let pa = 0, po = 0, pt = 0;
  for (const [a, o, ti] of out) { const A = Math.round(a * 1e5), O = Math.round(o * 1e5); la.push(A - pa); lo.push(O - po); pa = A; po = O; if (gpx.timed) { const T = Math.round(ti / 1000); t.push(T - pt); pt = T; } }
  if (gpx.timed) t[0] = 0;
  let st = start, uo = utc;
  if (gpx.timed) { const t0 = out[0][2]; uo = -new Date(t0).getTimezoneOffset() / 60; st = new Date(t0 + uo * 3600e3).toISOString().slice(0, 19); }
  return { v: 1, name: (name || gpx.name || 'My run').slice(0, 80), kind: gpx.timed ? 'done' : 'plan', start: st, utc: uo, target: gpx.timed ? null : target, wpts: gpx.wpts.map(w => [w[0], Math.round(w[1] * 1e5) / 1e5, Math.round(w[2] * 1e5) / 1e5]), la, lo, t: gpx.timed ? t : null };
}
export function checkSpec(s) {
  if (!s || s.v !== 1 || !Array.isArray(s.la) || s.la.length < 2 || s.la.length !== s.lo.length || s.la.length > 60000) throw new Error('bad route');
  if (s.t && s.t.length !== s.la.length) throw new Error('bad times');
  return s;
}

// rough finish time for a planned route: ~6:40 /km on the flat-equivalent distance, a touch slower the longer it goes
export function estimateSecs(effortM) { const km = effortM / 1000; return km * 400 * Math.pow(Math.max(km, 5) / 21, 0.07); }

// ───────────────────────── tiles
const tileXY = (lat, lon, z) => { const n = 2 ** z, lr = lat * rad; return [(lon + 180) / 360 * n, (1 - Math.log(Math.tan(lr) + 1 / Math.cos(lr)) / Math.PI) / 2 * n]; };
const tileLL = (x, y, z) => { const n = 2 ** z, lon = x / n * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) / rad; return [lat, lon]; };
async function pool(items, n, fn, onTick) {
  let i = 0, done = 0; const res = new Array(items.length);
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; res[k] = await fn(items[k]); done++; onTick && onTick(done, items.length); } }));
  return res;
}
async function getDEM(z, x, y) {
  for (let a = 0; a < 3; a++) {
    try {
      const r = await fetch(DEM_URL(z, x, y)); if (!r.ok) throw new Error(r.status);
      const bmp = await createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      const c = new OffscreenCanvas(256, 256), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
      const px = g.getImageData(0, 0, 256, 256).data, h = new Float32Array(65536);
      for (let k = 0; k < 65536; k++) h[k] = px[k * 4] * 256 + px[k * 4 + 1] + px[k * 4 + 2] / 256 - 32768;
      return h;
    } catch (e) { if (a === 2) return new Float32Array(65536); await new Promise(r => setTimeout(r, 600 * (a + 1))); }
  }
}
let OFM_TILES = null;
async function getVT(z, x, y) {
  if (!OFM_TILES) OFM_TILES = (await (await fetch(OFM)).json()).tiles[0];
  for (let a = 0; a < 3; a++) {
    try { const r = await fetch(OFM_TILES.replace('{z}', z).replace('{x}', x).replace('{y}', y)); if (r.status === 204 || r.status === 404) return null; if (!r.ok) throw new Error(r.status); return new VectorTile(new Pbf(new Uint8Array(await r.arrayBuffer()))); }
    catch (e) { if (a === 2) return null; await new Promise(r => setTimeout(r, 600 * (a + 1))); }
  }
}

// ───────────────────────── land classes from OpenMapTiles layers (draw order: later wins)
const ORDER = [LAND.FARM, LAND.GRASS, LAND.HEATH, LAND.URBAN, LAND.WOOD, LAND.ROCK, LAND.SAND, LAND.WATER, LAND.SEA];
function landClass(layer, p) {
  const c = p.class, sc = p.subclass;
  if (layer === 'water') return c === 'ocean' ? LAND.SEA : c === 'swimming_pool' ? null : LAND.WATER;
  if (layer === 'park') return LAND.GRASS;
  if (layer === 'landcover') {
    if (sc === 'heath' || sc === 'scrub' || sc === 'fell' || sc === 'grassland' || sc === 'moor') return LAND.HEATH;
    return { farmland: LAND.FARM, wood: LAND.WOOD, grass: LAND.GRASS, wetland: LAND.GRASS, sand: LAND.SAND, rock: LAND.ROCK, ice: LAND.ROCK }[c] ?? null;
  }
  if (layer === 'landuse') return { residential: LAND.URBAN, suburb: LAND.URBAN, neighbourhood: LAND.URBAN, industrial: LAND.URBAN, commercial: LAND.URBAN, retail: LAND.URBAN, railway: LAND.URBAN, garages: LAND.URBAN, cemetery: LAND.GRASS, pitch: LAND.GRASS, playground: LAND.GRASS, stadium: LAND.GRASS, quarry: LAND.ROCK }[c] ?? null;
  return null;
}
// scanline fill (even-odd over all rings of a feature) into a 256² class raster
function fillRings(buf, rings, val) {
  let y0 = 256, y1 = -1; for (const r of rings) for (const p of r) { y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
  y0 = Math.max(0, Math.floor(y0)); y1 = Math.min(255, Math.ceil(y1));
  const xs = [];
  for (let y = y0; y <= y1; y++) {
    const yc = y + 0.5; xs.length = 0;
    for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const a = r[i], b = r[j]; if ((a[1] > yc) !== (b[1] > yc)) xs.push(a[0] + (yc - a[1]) / (b[1] - a[1]) * (b[0] - a[0])); }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) { const xa = Math.max(0, Math.ceil(xs[k] - 0.5)), xb = Math.min(255, Math.floor(xs[k + 1] - 0.5)); for (let x = xa; x <= xb; x++) buf[y * 256 + x] = val; }
  }
}
function rasterise(vt) {
  const buf = new Uint8Array(65536); if (!vt) return buf;
  const jobs = [];
  for (const ln of ['landcover', 'landuse', 'park', 'water']) {
    const L = vt.layers[ln]; if (!L) continue;
    for (let i = 0; i < L.length; i++) {
      const f = L.feature(i); if (f.type !== 3) continue;
      const cls = landClass(ln, f.properties); if (cls == null) continue;
      const k = 256 / f.extent, rings = f.loadGeometry().map(r => r.map(p => [p.x * k, p.y * k]));
      const tone = cls === LAND.FARM || cls === LAND.GRASS || cls === LAND.HEATH ? ((f.id ?? i) * 2654435761 >>> 28) & 15 : 0;
      jobs.push([ORDER.indexOf(cls), rings, cls | tone << 4]);
    }
  }
  jobs.sort((a, b) => a[0] - b[0]);
  for (const [, rings, v] of jobs) fillRings(buf, rings, v);
  return buf;
}

// ───────────────────────── pace for planned routes (same model as tools/bake.py, without Xavier's calibration)
const minetti = (g) => { g = clamp(g, -0.45, 0.45); const c = 155.4 * g ** 5 - 30.4 * g ** 4 - 43.3 * g ** 3 + 46.3 * g ** 2 + 19.5 * g + 3.6; return clamp(c / 3.6, 0.85, 4); };
const smooth = (a, n) => { if (n < 2) return a; const o = new Float64Array(a.length), h = n >> 1; for (let i = 0; i < a.length; i++) { let s = 0, c = 0; for (let k = i - h; k <= i - h + n - 1; k++) { s += a[clamp(k, 0, a.length - 1)]; c++; } o[i] = s / c; } return o; };

// ───────────────────────── the bake
export async function bakeSpec(spec, slug, onProgress = () => {}) {
  checkSpec(spec);
  onProgress('reading the route…');
  // 1. decode + resample every 10 m
  const n0 = spec.la.length, LA = new Float64Array(n0), LO = new Float64Array(n0), TT = spec.t ? new Float64Array(n0) : null;
  let a = 0, o = 0, tt = 0; for (let i = 0; i < n0; i++) { a += spec.la[i]; o += spec.lo[i]; LA[i] = a / 1e5; LO[i] = o / 1e5; if (TT) { tt += spec.t[i]; TT[i] = tt; } }
  const d0 = [0]; for (let i = 1; i < n0; i++) d0.push(d0[i - 1] + hav(LA[i - 1], LO[i - 1], LA[i], LO[i]));
  const total0 = d0[n0 - 1]; if (total0 < 300) throw new Error('that route is too short');
  if (total0 > 400e3) throw new Error('routes up to 400 km for now');
  const lat = [], lon = [], tim = [], D = [];
  for (let s = 0, j = 0; ; s = Math.min(s + 10, total0)) {
    while (j < n0 - 2 && d0[j + 1] < s) j++;
    const f = d0[j + 1] > d0[j] ? clamp((s - d0[j]) / (d0[j + 1] - d0[j]), 0, 1) : 0;
    lat.push(LA[j] + (LA[j + 1] - LA[j]) * f); lon.push(LO[j] + (LO[j + 1] - LO[j]) * f); if (TT) tim.push(TT[j] + (TT[j + 1] - TT[j]) * f); D.push(s);
    if (s >= total0) break;
  }
  const n = lat.length, lat0 = lat[0], lon0 = lon[0], kx = 111320 * Math.cos(lat0 * rad), kz = 110574;
  const fwd = (la, lo) => [(lo - lon0) * kx, -(la - lat0) * kz], inv = (x, z) => [lat0 - z / kz, lon0 + x / kx];
  const X = new Float64Array(n), Z = new Float64Array(n); for (let i = 0; i < n; i++) [X[i], Z[i]] = fwd(lat[i], lon[i]);
  const total = D[n - 1], W = total > 80e3 ? 500 : 650, FAR = clamp(total * 0.12, 2500, 5000);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity; for (let i = 0; i < n; i++) { minX = Math.min(minX, X[i]); maxX = Math.max(maxX, X[i]); minZ = Math.min(minZ, Z[i]); maxZ = Math.max(maxZ, Z[i]); }
  const x0 = minX - FAR, z0 = minZ - FAR; let CS = 80; while (((maxX + FAR - x0) / CS + 1) * ((maxZ + FAR - z0) / CS + 1) > 1.3e6) CS += 20;
  const nx = Math.floor((maxX + FAR - x0) / CS) + 1, nz = Math.floor((maxZ + FAR - z0) / CS) + 1;
  // distance to the track (coarse hash of points every 10 m, 100 m cells)
  const HC = 100, th = new Map(); for (let i = 0; i < n; i++) { const k = Math.floor(X[i] / HC) * 100003 + Math.floor(Z[i] / HC); let l = th.get(k); if (!l) th.set(k, l = []); l.push(i); }
  const trackDist = (x, z, maxD) => { const r = Math.ceil(maxD / HC), cx = Math.floor(x / HC), cz = Math.floor(z / HC); let best = Infinity; for (let a2 = -r; a2 <= r; a2++) for (let b2 = -r; b2 <= r; b2++) { const l = th.get((cx + a2) * 100003 + cz + b2); if (l) for (const i of l) { const d = Math.hypot(X[i] - x, Z[i] - z); if (d < best) best = d; } } return best; };

  // 2. which 320 m blocks get the 10 m detail
  const bs = BLK * FS, bset = new Map();
  for (let i = 0; i < n; i += 5) { const r = Math.ceil(W / bs) + 1, ci = Math.floor(X[i] / bs), cj = Math.floor(Z[i] / bs); for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) { const bi = ci + di, bj = cj + dj, k = bi * 65536 + bj; if (bset.has(k)) continue; const qx = clamp(X[i], bi * bs, bi * bs + bs), qz = clamp(Z[i], bj * bs, bj * bs + bs); if (Math.hypot(qx - X[i], qz - Z[i]) <= W) bset.set(k, [bi, bj]); } }
  const blocks = [...bset.values()], nB = blocks.length;

  // 3. elevation tiles
  const zC = (() => { for (let z = 8; z <= 13; z++) if (156543 * Math.cos(lat0 * rad) / 2 ** z <= CS * 1.2) return z; return 13; })();
  const zF = total > 80e3 ? 13 : 14;
  const want = new Map();
  const addT = (z, la, lo) => { const [tx, ty] = tileXY(la, lo, z), k = `${z}/${Math.floor(tx)}/${Math.floor(ty)}`; if (!want.has(k)) want.set(k, [z, Math.floor(tx), Math.floor(ty)]); };
  for (let j = 0; j <= nz; j += 4) for (let i = 0; i <= nx; i += 4) addT(zC, ...inv(x0 + Math.min(i, nx - 1) * CS, z0 + Math.min(j, nz - 1) * CS));
  for (const [bi, bj] of blocks) for (let v = 0; v <= 2; v++) for (let u = 0; u <= 2; u++) addT(zF, ...inv(bi * bs + u * bs / 2, bj * bs + v * bs / 2));
  const demT = new Map(), dl = [...want.entries()];
  const res = await pool(dl, 12, ([, t]) => getDEM(...t), (d, N) => onProgress(`fetching the terrain ${d}/${N}…`));
  dl.forEach(([k], i) => demT.set(k, res[i]));
  const dem = (la, lo, z) => {
    const [tx, ty] = tileXY(la, lo, z), px = tx * 256 - 0.5, py = ty * 256 - 0.5, X0 = Math.floor(px), Y0 = Math.floor(py), fx = px - X0, fy = py - Y0;
    const v = (XX, YY) => { const t = demT.get(`${z}/${Math.floor(XX / 256)}/${Math.floor(YY / 256)}`); return t ? t[((YY % 256) + 256) % 256 * 256 + ((XX % 256) + 256) % 256] : 0; };
    return (v(X0, Y0) * (1 - fx) + v(X0 + 1, Y0) * fx) * (1 - fy) + (v(X0, Y0 + 1) * (1 - fx) + v(X0 + 1, Y0 + 1) * fx) * fy;
  };

  // 4. vector tiles: z14 along the route, z10 for the wide view
  const vwant = new Map();
  const addV = (z, la, lo) => { const [tx, ty] = tileXY(la, lo, z), k = `${z}/${Math.floor(tx)}/${Math.floor(ty)}`; if (!vwant.has(k)) vwant.set(k, [z, Math.floor(tx), Math.floor(ty)]); };
  for (const [bi, bj] of blocks) for (let v = 0; v <= 2; v++) for (let u = 0; u <= 2; u++) addV(14, ...inv(bi * bs + u * bs / 2, bj * bs + v * bs / 2));
  for (let j = 0; j <= nz; j += 8) for (let i = 0; i <= nx; i += 8) addV(10, ...inv(x0 + Math.min(i, nx - 1) * CS, z0 + Math.min(j, nz - 1) * CS));
  const vl = [...vwant.values()];
  const vts = await pool(vl, 10, (t) => getVT(...t), (d, N) => onProgress(`fetching the map ${d}/${N}…`));
  onProgress('painting the land…');
  const ras = new Map(); vl.forEach((t, i) => ras.set(t.join('/'), rasterise(vts[i])));
  const landAt = (la, lo, zs) => { for (const z of zs) { const [tx, ty] = tileXY(la, lo, z), r = ras.get(`${z}/${Math.floor(tx)}/${Math.floor(ty)}`); if (r) return r[clamp(Math.floor((ty % 1) * 256), 0, 255) * 256 + clamp(Math.floor((tx % 1) * 256), 0, 255)]; } return 0; };

  // 5. grids
  onProgress('shaping the land…');
  const cH = new Int16Array(nx * nz), cL = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const [la, lo] = inv(x0 + i * CS, z0 + j * CS), k = j * nx + i; let h = dem(la, lo, zC), l = landAt(la, lo, [10]);
    if ((l & 15) === LAND.SEA || h < -0.5) { l = LAND.SEA; h = Math.min(h, -1.2); } else if ((l & 15) !== LAND.WATER && h < 0.5) h = 0.5;
    cH[k] = clamp(Math.round(h * 10), -32000, 32000); cL[k] = l;
  }
  const S = BLK + 1, per = S * S, fH = new Int16Array(nB * per), fL = new Uint8Array(nB * per), bIdx = new Int16Array(nB * 2);
  let anySea = false;
  blocks.forEach(([bi, bj], b) => {
    bIdx[b * 2] = bi; bIdx[b * 2 + 1] = bj;
    for (let v = 0; v < S; v++) for (let u = 0; u < S; u++) {
      const [la, lo] = inv(bi * bs + u * FS, bj * bs + v * FS), k = b * per + v * S + u; let h = dem(la, lo, zF), l = landAt(la, lo, [14, 10]);
      if ((l & 15) === LAND.SEA || h < -0.5) { l = LAND.SEA; h = Math.min(h, -1.2); anySea = true; } else if ((l & 15) !== LAND.WATER && h < 0.5) h = 0.5;
      fH[k] = clamp(Math.round(h * 10), -32000, 32000); fL[k] = l;
    }
  });

  // 6. track height + timing
  let TE = smooth(Float64Array.from(lat, (la, i) => dem(la, lon[i], zF)), 9); if (anySea) TE = TE.map(v => Math.max(v, 1));
  const e = new Float64Array(n - 1); for (let i = 0; i < n - 1; i++) { const ds = D[i + 1] - D[i]; e[i] = ds * minetti(ds > 0 ? (TE[i + 1] - TE[i]) / ds : 0); }
  const startMs = Date.parse(spec.start + 'Z') - spec.utc * 3600e3;
  let T = new Float64Array(n), cps = [];
  // waypoints snap to the route in file order: the first pass within 300 m after the previous one (loops and
  // out-and-backs pass the same spot twice), falling back to the nearest pass anywhere
  const near = (x, z, from) => { let bd = Infinity; for (let i = from; i < n; i++) bd = Math.min(bd, (X[i] - x) ** 2 + (Z[i] - z) ** 2); if (bd > 300 ** 2) return -1; const ok = (Math.sqrt(bd) + 60) ** 2; for (let i = from; i < n; i++) if ((X[i] - x) ** 2 + (Z[i] - z) ** 2 <= ok) { let j = i; while (j + 1 < n && (X[j + 1] - x) ** 2 + (Z[j + 1] - z) ** 2 < (X[j] - x) ** 2 + (Z[j] - z) ** 2) j++; return j; } return -1; };
  let prevI = 0; const wp = [];
  for (const w of spec.wpts) { const [x, z] = fwd(w[1], w[2]); let i = near(x, z, prevI); if (i < 0) i = near(x, z, 0); if (i > 0 && i < n - 1) { wp.push([w[0], i]); prevI = Math.max(prevI, i); } }
  wp.sort((p, q) => p[1] - q[1]);
  if (TT) { for (let i = 0; i < n; i++) T[i] = tim[i] - tim[0]; for (let i = 1; i < n; i++) if (T[i] < T[i - 1]) T[i] = T[i - 1]; }
  else {
    let Etot = 0; for (const v of e) Etot += v;
    const secs = spec.target > 600 ? spec.target : estimateSecs(Etot);
    let wgt = e.map((v, i) => v * (1 + 0.3 * D[i + 1] / total));
    for (let it = 0; it < 2; it++) {
      let sum = 0; for (const v of wgt) sum += v; let acc = 0; const nw = new Float64Array(n - 1);
      for (let i = 0; i < n - 1; i++) { const tm = startMs + acc / sum * secs, dd = new Date(tm), [sr, ss] = sunTimes(tm, lat[i], lon[i]), hu = dd.getUTCHours() + dd.getUTCMinutes() / 60; nw[i] = e[i] * (1 + 0.3 * D[i + 1] / total) * (hu < sr - 0.4 || hu > ss + 0.4 ? 1.12 : 1); acc += wgt[i]; }
      wgt = nw;
    }
    let sum = 0; for (const v of wgt) sum += v; let acc = 0; T[0] = 0; for (let i = 0; i < n - 1; i++) { acc += wgt[i]; T[i + 1] = acc / sum * secs; }
  }
  const loc = (t) => { const d = new Date(startMs + t * 1000 + spec.utc * 3600e3); return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()] + ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); };
  if (spec.kind === 'plan' || wp.length) {
    cps = [{ name: 'Start', km: 0, d: 0, cut: null, assist: false, stop: 0, eta: 0, eta_local: loc(0), exact: true }];
    for (const [nm, i] of wp) cps.push({ name: nm, km: +(D[i] / 1000).toFixed(1), d: Math.round(D[i]), cut: null, assist: false, stop: 0, eta: Math.round(T[i]), eta_local: loc(T[i]), exact: true });
    cps.push({ name: 'Finish', km: +(total / 1000).toFixed(1), d: Math.round(total), cut: null, assist: false, stop: 0, eta: Math.round(T[n - 1]), eta_local: loc(T[n - 1]), exact: true });
  }
  let gain = 0; const TE3 = smooth(TE, 3); for (let i = 1; i < n; i++) gain += Math.max(0, TE3[i] - TE3[i - 1]);

  // 7. roads/paths, buildings, places from the z14 tiles near the route
  onProgress('drawing the paths and houses…');
  const KIND = { path: 0, track: 0, minor: 1, service: 1, tertiary: 1, secondary: 2, primary: 2, trunk: 2, motorway: 2 };
  const paths = [], blds = [], pois = [], seenP = new Set();
  const BW = Math.min(W * 0.7, 450);
  const LIM = { peak: 2500, city: 6000, town: 5000, village: 2500, hamlet: 900, suburb: 1200, lighthouse: 4000 };
  vl.forEach(([z, tx, ty], ti) => {
    const vt = vts[ti]; if (!vt) return;
    const toXZ = (p, ext) => fwd(...tileLL(tx + p.x / ext, ty + p.y / ext, z));
    const pl = (ln, cb) => { const L = vt.layers[ln]; if (L) for (let i = 0; i < L.length; i++) cb(L.feature(i)); };
    const addPoi = (kind, name, p, ext) => { if (!name || seenP.has(kind + name)) return; const [x, zz] = toXZ(p, ext); if (trackDist(x, zz, LIM[kind] || 800) <= (LIM[kind] || 800)) { seenP.add(kind + name); pois.push([kind, name, Math.round(x), Math.round(zz)]); } };
    pl('place', f => { const c = f.properties.class; if (LIM[c] && (z === 14 || c === 'city' || c === 'town')) addPoi(c, f.properties['name:latin'] || f.properties.name, f.loadGeometry()[0][0], f.extent); });
    if (z !== 14) return;
    pl('mountain_peak', f => addPoi('peak', f.properties.name, f.loadGeometry()[0][0], f.extent));
    pl('poi', f => { if (f.properties.subclass === 'lighthouse') addPoi('lighthouse', f.properties.name || 'Lighthouse', f.loadGeometry()[0][0], f.extent); });
    pl('transportation', f => {
      const k = KIND[f.properties.class]; if (k == null || f.properties.brunnel === 'tunnel' || f.type !== 2) return;
      for (const line of f.loadGeometry()) {
        let run = [];
        const flush = () => { if (run.length >= 4) paths.push([k, ...run]); run = []; };
        for (const p of line) { if (p.x < -64 || p.y < -64 || p.x > f.extent + 64 || p.y > f.extent + 64) { flush(); continue; } const [x, zz] = toXZ(p, f.extent); if (trackDist(x, zz, W) <= W) run.push(Math.round(x), Math.round(zz)); else flush(); }
        flush();
      }
    });
    // buildings come grouped: one feature per style, every footprint a ring of it (outer rings have positive area)
    pl('building', f => {
      if (f.type !== 3 || f.properties.hide_3d) return;
      const rh = f.properties.render_height, lv = rh && rh > 6.5 ? +(rh / 2.9).toFixed(1) : 0;
      for (const ring of f.loadGeometry()) {
        if (ring.length < 4) continue;
        let ta = 0, cx = 0, cy = 0; for (let k = 0; k < ring.length - 1; k++) ta += ring[k].x * ring[k + 1].y - ring[k + 1].x * ring[k].y;
        if (ta <= 0) continue; // a courtyard
        for (const p of ring) { cx += p.x; cy += p.y; } cx /= ring.length; cy /= ring.length;
        if (cx < 0 || cy < 0 || cx >= f.extent || cy >= f.extent) continue; // each building once: the tile that holds its middle
        const pts = ring.map(p => toXZ(p, f.extent)); if (pts.length > 1 && Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]) < 0.1) pts.pop();
        let ar = 0, mx = 0, mz = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; ar += p[0] * q[1] - q[0] * p[1]; mx += p[0]; mz += p[1]; }
        if (Math.abs(ar) / 2 < 12 || pts.length < 3) continue; mx /= pts.length; mz /= pts.length;
        if (trackDist(mx, mz, BW) > BW) continue;
        blds.push([lv, ...pts.flatMap(p => [+p[0].toFixed(1), +p[1].toFixed(1)])]);
      }
    });
  });

  const month = new Date(startMs).getUTCMonth(), south = lat0 < 0, mm = south ? (month + 6) % 12 : month;
  const season = mm === 11 || mm < 2 ? 'winter' : mm < 5 ? 'spring' : mm < 8 ? 'summer' : 'autumn';
  const dstr = new Date(startMs + spec.utc * 3600e3).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const track = []; for (let i = 0; i < n; i++) track.push(+X[i].toFixed(1), +Z[i].toFixed(1), +TE[i].toFixed(1), +T[i].toFixed(1));
  const data = {
    slug, name: spec.name, target: spec.target || null, sub: `${dstr} · ${(total / 1000).toFixed(1)} km`, kind: spec.kind, race: false, start: spec.start, utc: spec.utc, weather: 'Cloudy', season,
    lat0, lon0, km: +(total / 1000).toFixed(2), gain: Math.round(gain), secs: Math.round(T[n - 1]), track, cps, paths, buildings: blds, pois,
    grid: { x0, z0, cs: CS, nx, nz, fs: FS, blk: BLK, nblocks: nB }, upload: true,
  };
  onProgress('lacing up…');
  return realFrom(data, { cH, cL, bIdx, fH, fL });
}
