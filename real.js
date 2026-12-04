// Real-map mode data: a baked run (tools/bake.py → real/<slug>/), an encrypted private run, or a GPX baked in the
// browser (bake.js) all end up here, and this answers "how high / what's here / where is he".
// Heights are real metres (sea level 0); main.js adds its own water offset.

// public maps (everyone); private ones live encrypted in real/private.json.enc and unlock with the secret word
export const REAL_RUNS = [
  { slug: 'arc', name: 'Arc of Attrition 100', sub: 'Cornwall coast path · 174 km · race preview, 22 Jan 2027', plan: true },
];

export const LAND = { NONE: 0, FARM: 1, GRASS: 2, HEATH: 3, WOOD: 4, SAND: 5, ROCK: 6, URBAN: 7, WATER: 8, SEA: 9 };

export async function gunzip(buf) {
  if (buf[0] !== 0x1f || buf[1] !== 0x8b) return buf; // already decoded by the server
  const ds = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(ds).arrayBuffer());
}
export async function gzip(buf) {
  const cs = new Blob([buf]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(cs).arrayBuffer());
}

// ── private runs: AES-GCM with a key derived from the secret word (PBKDF2), file = 12-byte IV + ciphertext
const SALT = new TextEncoder().encode('gorp-loop/private/v1');
export async function deriveKey(word) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(word), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: SALT, iterations: 200000, hash: 'SHA-256' }, base, 256));
}
async function decrypt(raw, buf) {
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12)));
}
const fetchBytes = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status); return new Uint8Array(await r.arrayBuffer()); };
// the private run list, or null if the key is wrong / missing
export async function privateRuns(raw) {
  if (!raw) return null;
  try { return JSON.parse(new TextDecoder().decode(await gunzip(await decrypt(raw, await fetchBytes('real/private.json.enc'))))); } catch { return null; }
}

export async function loadReal(slug, onProgress = () => {}, key = null) {
  onProgress('loading the map…');
  const priv = !REAL_RUNS.some(r => r.slug === slug);
  if (priv && !key) throw new Error('locked');
  const get = async (f) => { let b = await fetchBytes(`real/${slug}/${f}${priv ? '.enc' : ''}`); if (priv) b = await decrypt(key, b); return gunzip(b); };
  const [dB, bin] = await Promise.all([get('data.json.gz'), get('grid.bin.gz')]);
  const data = JSON.parse(new TextDecoder().decode(dB));
  onProgress('shaping the land…');
  const g = data.grid, nC = g.nx * g.nz, S = g.blk + 1, nB = g.nblocks, per = S * S;
  let o = 0;
  const take = (Type, n) => { const a = new Type(bin.buffer.slice(bin.byteOffset + o, bin.byteOffset + o + n * Type.BYTES_PER_ELEMENT)); o += n * Type.BYTES_PER_ELEMENT; return a; };
  const arrays = { cH: take(Int16Array, nC), cL: take(Uint8Array, nC), bIdx: take(Int16Array, nB * 2), fH: take(Int16Array, nB * per), fL: take(Uint8Array, nB * per) };
  const R = realFrom(data, arrays);
  onProgress('lacing up…');
  return R;
}

// build the query object from map data + grids (shared by baked, private and in-browser maps)
export function realFrom(data, { cH, cL, bIdx, fH, fL }) {
  const slug = data.slug, g = data.grid, S = g.blk + 1, nB = g.nblocks, per = S * S;
  const blocks = new Map();
  for (let b = 0; b < nB; b++) blocks.set(bIdx[b * 2] * 65536 + bIdx[b * 2 + 1], b);
  const bs = g.blk * g.fs;

  // ── track: x, z, ele, t every ~10 m
  const tr = data.track, n = tr.length / 4;
  const X = new Float32Array(n), Z = new Float32Array(n), E = new Float32Array(n), T = new Float32Array(n), D = new Float32Array(n);
  for (let i = 0; i < n; i++) { X[i] = tr[i * 4]; Z[i] = tr[i * 4 + 1]; E[i] = tr[i * 4 + 2]; T[i] = tr[i * 4 + 3]; if (i) D[i] = D[i - 1] + Math.hypot(X[i] - X[i - 1], Z[i] - Z[i - 1]); }
  for (let i = 1; i < n; i++) if (T[i] < T[i - 1]) T[i] = T[i - 1];
  // spatial hash of track segments (40 m cells) for carving the trail into the ground
  const SC = 40, seg = new Map();
  for (let i = 0; i < n - 1; i++) {
    const x0 = Math.floor((Math.min(X[i], X[i + 1]) - 8) / SC), x1 = Math.floor((Math.max(X[i], X[i + 1]) + 8) / SC);
    const z0 = Math.floor((Math.min(Z[i], Z[i + 1]) - 8) / SC), z1 = Math.floor((Math.max(Z[i], Z[i + 1]) + 8) / SC);
    for (let a = x0; a <= x1; a++) for (let b = z0; b <= z1; b++) { const k = a * 100003 + b; let l = seg.get(k); if (!l) seg.set(k, l = []); l.push(i); }
  }
  // paths + buildings into 200 m cells so we can pull what's near him
  const PC = 200, pathCells = new Map(), bldCells = new Map();
  const addCell = (m, cx, cz, v) => { const k = cx * 100003 + cz; let l = m.get(k); if (!l) m.set(k, l = []); l.push(v); };
  data.paths.forEach((p, pi) => { const seen = new Set(); for (let q = 1; q < p.length; q += 2) { const k = Math.floor(p[q] / PC) * 100003 + Math.floor(p[q + 1] / PC); if (!seen.has(k)) { seen.add(k); addCell(pathCells, Math.floor(p[q] / PC), Math.floor(p[q + 1] / PC), pi); } } });
  data.buildings.forEach((b, bi) => addCell(bldCells, Math.floor(b[1] / PC), Math.floor(b[2] / PC), bi));
  // road/path segments in 24 m cells, so the ground can be levelled across them (lanes cut into the hillside)
  const PW = [1.6, 4.4, 6.6], RS = 24, rseg = new Map(); let ns = 0;
  for (const p of data.paths) ns += (p.length - 1) / 2 - 1;
  const SA = new Float32Array(Math.max(1, ns) * 5); let si = 0;
  for (const p of data.paths) {
    const w = PW[p[0]] || 2;
    for (let q = 1; q + 3 < p.length; q += 2) {
      const ax = p[q], az = p[q + 1], bx = p[q + 2], bz = p[q + 3], m = w / 2 + 3.5;
      SA[si * 5] = ax; SA[si * 5 + 1] = az; SA[si * 5 + 2] = bx; SA[si * 5 + 3] = bz; SA[si * 5 + 4] = w;
      const x0 = Math.floor((Math.min(ax, bx) - m) / RS), x1 = Math.floor((Math.max(ax, bx) + m) / RS), z0 = Math.floor((Math.min(az, bz) - m) / RS), z1 = Math.floor((Math.max(az, bz) + m) / RS);
      if ((x1 - x0 + 1) * (z1 - z0 + 1) < 400) for (let a = x0; a <= x1; a++) for (let b = z0; b <= z1; b++) { const k = a * 100003 + b; let l = rseg.get(k); if (!l) rseg.set(k, l = []); l.push(si); }
      si++;
    }
  }

  const R = {
    data, slug, X, Z, E, T, D, n, total: D[n - 1], secs: T[n - 1], pathCells, bldCells, PC,
    // real metres at (x, z): 10 m blocks along the route, coarse grid everywhere else
    height(x, z) {
      const bi = Math.floor(x / bs), bj = Math.floor(z / bs), b = blocks.get(bi * 65536 + bj);
      if (b !== undefined) {
        const u = (x - bi * bs) / g.fs, v = (z - bj * bs) / g.fs, i = Math.min(Math.floor(u), g.blk - 1), j = Math.min(Math.floor(v), g.blk - 1), fu = u - i, fv = v - j, o0 = b * per + j * S + i;
        return ((fH[o0] * (1 - fu) + fH[o0 + 1] * fu) * (1 - fv) + (fH[o0 + S] * (1 - fu) + fH[o0 + S + 1] * fu) * fv) / 10;
      }
      return this.coarse(x, z);
    },
    coarse(x, z) {
      const u = clamp((x - g.x0) / g.cs, 0, g.nx - 1.001), v = clamp((z - g.z0) / g.cs, 0, g.nz - 1.001), i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j, k = j * g.nx + i;
      return ((cH[k] * (1 - fu) + cH[k + 1] * fu) * (1 - fv) + (cH[k + g.nx] * (1 - fu) + cH[k + g.nx + 1] * fu) * fv) / 10;
    },
    // land class byte (class | tone << 4) at the nearest sample
    land(x, z) {
      const bi = Math.floor(x / bs), bj = Math.floor(z / bs), b = blocks.get(bi * 65536 + bj);
      if (b !== undefined) { const i = Math.round((x - bi * bs) / g.fs), j = Math.round((z - bj * bs) / g.fs); return fL[b * per + j * S + i]; }
      return this.landCoarse(x, z);
    },
    // water edge from the land classes, smoothed (bilinear over the 4 nearest samples): w 0..1 wet, sea?, and the dry class nearby
    wet(x, z) {
      const bi = Math.floor(x / bs), bj = Math.floor(z / bs), b = blocks.get(bi * 65536 + bj);
      let L, fu, fv;
      if (b !== undefined) { const u = (x - bi * bs) / g.fs, v = (z - bj * bs) / g.fs, i = Math.min(Math.floor(u), g.blk - 1), j = Math.min(Math.floor(v), g.blk - 1), o = b * per + j * S + i; fu = u - i; fv = v - j; L = [fL[o], fL[o + 1], fL[o + S], fL[o + S + 1]]; }
      else { const u = clamp((x - g.x0) / g.cs, 0, g.nx - 1.001), v = clamp((z - g.z0) / g.cs, 0, g.nz - 1.001), i = Math.floor(u), j = Math.floor(v), k = j * g.nx + i; fu = u - i; fv = v - j; L = [cL[k], cL[k + 1], cL[k + g.nx], cL[k + g.nx + 1]]; }
      const c = L.map(l => l & 15), W = c.map(k => k === 8 || k === 9 ? 1 : 0);
      const w = (W[0] * (1 - fu) + W[1] * fu) * (1 - fv) + (W[2] * (1 - fu) + W[3] * fu) * fv;
      let dry = 0; for (let q = 0; q < 4; q++) if (!W[q]) { dry = L[q]; break; }
      return { w, sea: c.includes(9) || (c.includes(8) && this.height(x, z) < 3), dry }; // rivers at sea level are tidal: same as the sea
    },
    landCoarse(x, z) { const i = clamp(Math.round((x - g.x0) / g.cs), 0, g.nx - 1), j = clamp(Math.round((z - g.z0) / g.cs), 0, g.nz - 1); return cL[j * g.nx + i]; },
    grid: g, cH, cL,
    // nearest point on the race track within maxD: { d, e (trail height), i, f }
    nearTrack(x, z, maxD) {
      const l = seg.get(Math.floor(x / SC) * 100003 + Math.floor(z / SC)); if (!l) return null;
      let best = null;
      for (const i of l) {
        const ax = X[i], az = Z[i], dx = X[i + 1] - ax, dz = Z[i + 1] - az, L2 = dx * dx + dz * dz || 1;
        const f = clamp(((x - ax) * dx + (z - az) * dz) / L2, 0, 1), px = ax + dx * f - x, pz = az + dz * f - z, d = Math.hypot(px, pz);
        if (d < maxD && (!best || d < best.d)) best = { d, i, f, e: E[i] + (E[i + 1] - E[i]) * f };
      }
      return best;
    },
    // nearest road/path: how far into its levelling band (f 1 = on it, 0 = outside) and the point on its centre line
    nearPath(x, z) {
      const l = rseg.get(Math.floor(x / RS) * 100003 + Math.floor(z / RS)); if (!l) return null;
      let best = null, bf = 0;
      for (const i of l) {
        const o = i * 5, ax = SA[o], az = SA[o + 1], dx = SA[o + 2] - ax, dz = SA[o + 3] - az, w = SA[o + 4], L2 = dx * dx + dz * dz || 1;
        const t = clamp(((x - ax) * dx + (z - az) * dz) / L2, 0, 1), px = ax + dx * t, pz = az + dz * t, d = Math.hypot(px - x, pz - z);
        const f = d <= w / 2 + 0.4 ? 1 : d >= w / 2 + 3.5 ? 0 : 1 - (d - w / 2 - 0.4) / 3.1;
        if (f > bf) { bf = f; best = { f: f * f * (3 - 2 * f), x: px, z: pz }; if (f >= 1) break; }
      }
      return best;
    },
    // position along the track at distance s
    at(s, out = {}) {
      s = clamp(s, 0, this.total); let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (D[m] <= s) lo = m; else hi = m; }
      const f = D[hi] > D[lo] ? (s - D[lo]) / (D[hi] - D[lo]) : 0;
      out.x = X[lo] + (X[hi] - X[lo]) * f; out.z = Z[lo] + (Z[hi] - Z[lo]) * f; out.e = E[lo] + (E[hi] - E[lo]) * f; out.i = lo;
      const j = Math.min(n - 1, lo + 3), k = Math.max(0, lo - 1); out.yaw = Math.atan2(X[j] - X[k], Z[j] - Z[k]);
      return out;
    },
    // distance along the track at race time t
    sAtT(t) {
      t = clamp(t, 0, this.secs); let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T[m] <= t) lo = m; else hi = m; }
      const f = T[hi] > T[lo] ? (t - T[lo]) / (T[hi] - T[lo]) : 0;
      return D[lo] + (D[hi] - D[lo]) * f;
    },
    tAtS(s) {
      s = clamp(s, 0, this.total); let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (D[m] <= s) lo = m; else hi = m; }
      const f = D[hi] > D[lo] ? (s - D[lo]) / (D[hi] - D[lo]) : 0;
      return T[lo] + (T[hi] - T[lo]) * f;
    },
    // wall-clock Date for race time t
    clockAt(t) { return new Date(this.startMs + t * 1000); },
  };
  // start time: data.start is local time at UTC offset data.utc
  R.startMs = Date.parse(data.start + 'Z') - data.utc * 3600e3;
  R.lat0 = data.lat0; R.lon0 = data.lon0;
  // checkpoints: the bake measures distance on the raw GPX; re-place them on our own track via their predicted arrival time
  for (const c of data.cps) if (c.eta != null) { c.arrive = Math.max(0, c.eta - (c.stop || 0)); if (c.d > 1 && !c.exact) c.d = R.sAtT(c.arrive); }
  // a planned route can be re-timed to any finish time: the pace profile keeps its shape
  R.baseSecs = R.secs; const T0 = T.slice(), cp0 = data.cps.map(c => [c.eta, c.arrive]);
  R.retime = (secs) => {
    const k = secs / R.baseSecs; for (let i = 0; i < n; i++) T[i] = T0[i] * k; R.secs = T[n - 1];
    data.cps.forEach((c, i) => { if (cp0[i][0] != null) { c.eta = cp0[i][0] * k; c.arrive = cp0[i][1] * k; } });
  };
  return R;
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// NOAA sunrise/sunset in UTC hours for the date of `ms`
export function sunTimes(ms, lat, lon) {
  const d = new Date(ms), start = Date.UTC(d.getUTCFullYear(), 0, 1), n = Math.floor((ms - start) / 864e5) + 1;
  const g = 2 * Math.PI / 365 * (n - 1);
  const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const r = Math.PI / 180, ha = Math.acos(Math.cos(90.833 * r) / (Math.cos(lat * r) * Math.cos(decl)) - Math.tan(lat * r) * Math.tan(decl)) / r;
  const noon = 720 - 4 * lon - eqt;
  return [(noon - 4 * ha) / 60, (noon + 4 * ha) / 60];
}

// The engine's sky runs on a 0..1 "dayT" where sunrise is 0.1435, noon 0.5, sunset 0.8565.
// Map real wall-clock time onto it so the light matches the real sun on that day.
export function engineDayT(ms, lat, lon) {
  const [sr, ss] = sunTimes(ms, lat, lon), d = new Date(ms), h = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
  const SR = 0.1435, SS = 0.8565;
  if (h >= sr && h <= ss) return SR + (h - sr) / (ss - sr) * (SS - SR);
  const night = 24 - (ss - sr), since = h > ss ? h - ss : h + 24 - ss;
  return (SS + since / night * (1 + SR - SS)) % 1;
}
