// Gorp: an endless low-poly gorpcore guy, running, hiking and skiing forever.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { ROUTES } from './routes.js';
import { sfx } from './sound.js?v=9';
import { loadReal, REAL_RUNS, LAND, engineDayT, privateRuns, deriveKey, gunzip, gzip } from './real.js?v=38';

// ───────────────────────────────── helpers
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const rand = (a = 0, b = 1) => a + Math.random() * (b - a);
const pick = (arr) => arr[(Math.random() * arr.length) | 0];
const angDiff = (a, b) => { let d = b - a; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return d; };
const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

// ───────────────────────────────── real-map mode: the world is a real place
// /            → the Arc of Attrition preview (everyone)
// ?real=<slug> → a baked map (Xavier's own runs are encrypted: type the secret word anywhere to unlock them)
// ?real=upload → the GPX you uploaded (kept in this browser only)
// ?s=<id>      → a shared route (stored by the share function), baked in the browser
// ?world=1     → the original endless Gorp world
const QS = new URLSearchParams(location.search);
const b64 = { to: (u8) => btoa(String.fromCharCode(...u8)), from: (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0)) };
let KEY = null; try { const k = localStorage.getItem('gorp.key'); if (k) KEY = b64.from(k); } catch {}
// an unlock link: /#k=<key> (the part after # never reaches the server). Opens Xavier's runs on a phone, no typing.
// Taken out of the address bar straight away; a wrong key is just ignored.
let KEY_LINK = false;
{ const m = location.hash.match(/[#&]k=([A-Za-z0-9_-]{43})/); if (m) { try { KEY = b64.from(m[1].replace(/-/g, '+').replace(/_/g, '/') + '='); KEY_LINK = true; } catch {} history.replaceState(null, '', location.pathname + location.search); } }
let REAL = null, REAL_SRC = null, PRIV = null; // PRIV: Xavier's run list once unlocked
const loadingText = (t) => { const l = document.getElementById('loading'); if (l) l.textContent = t; };
async function bakeFrom(spec, slug) { const bk = await import('./bake.js?v=38'); return bk.bakeSpec(spec, slug, loadingText); }
// the endless world is Xavier's only: ?world=1 needs a key that really opens his run list, else it's the Arc
let WORLD_OK = false;
if (QS.get('world') && !QS.get('real') && !QS.get('s') && KEY) { try { PRIV = await privateRuns(KEY); WORLD_OK = !!PRIV; } catch {} }
const wantSlug = QS.get('real') || (QS.get('s') || WORLD_OK ? null : 'arc');
try {
  if (QS.get('s')) {
    const id = QS.get('s'); if (!/^[A-Za-z0-9]{6,16}$/.test(id)) throw new Error('bad link');
    loadingText('fetching the shared route…');
    const r = await fetch('/api/share?id=' + id); if (!r.ok) throw new Error('that shared route has gone');
    const spec = JSON.parse(new TextDecoder().decode(await gunzip(new Uint8Array(await r.arrayBuffer()))));
    REAL = await bakeFrom(spec, 's-' + id); REAL.data.shareId = id; REAL_SRC = 'shared';
  } else if (wantSlug === 'upload') {
    const up = JSON.parse(localStorage.getItem('gorp.upload') || 'null'); if (!up) throw new Error('no uploaded route in this browser');
    REAL = await bakeFrom(up.spec, 'upload'); REAL.data.shareId = up.shareId || null; REAL_SRC = 'upload';
  } else if (wantSlug) {
    REAL = await loadReal(REAL_RUNS.some(r => r.slug === wantSlug) || KEY ? wantSlug : 'arc', loadingText, KEY); REAL_SRC = REAL_RUNS.some(r => r.slug === REAL.slug) ? 'public' : 'private';
  }
  // a planned route can take your own finish time: ?t=<seconds>
  const tq = parseFloat(QS.get('t')); if (REAL && REAL.data.kind === 'plan' && tq > 600 && tq < 30 * 86400) REAL.retime(tq);
} catch (e) {
  console.error(e); loadingText((e.message || 'couldn\'t load that map') + ' · opening the Arc instead');
  try { REAL = await loadReal('arc', loadingText); REAL_SRC = 'public'; } catch (e2) { console.error(e2); }
}
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const hash2 = (x, z, s = 0) => { let h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(s | 0, 2147483647); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
// critically damped spring (Unity's SmoothDamp)
function damp3(cur, target, vel, st, dt) {
  const omega = 2 / Math.max(st, 1e-4), x = omega * dt, exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  for (const k of ['x', 'y', 'z']) { const ch = cur[k] - target[k], tmp = (vel[k] + omega * ch) * dt; vel[k] = (vel[k] - omega * tmp) * exp; cur[k] = target[k] + (ch + tmp) * exp; }
}
const store = { get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } } };

const SEED = (Math.random() * 1e9) | 0;
function makeNoise(seed) {
  const r = mulberry32(seed); const perm = [...Array(256).keys()];
  for (let i = 255; i > 0; i--) { const j = (r() * (i + 1)) | 0; [perm[i], perm[j]] = [perm[j], perm[i]]; }
  const p = new Uint8Array(512); for (let i = 0; i < 512; i++) p[i] = perm[i & 255];
  const G = [[1, 0], [-1, 0], [0, 1], [0, -1], [.7071, .7071], [-.7071, .7071], [.7071, -.7071], [-.7071, -.7071]];
  const g = (h, x, y) => { const v = G[h & 7]; return v[0] * x + v[1] * y; };
  return (x, y) => {
    const X = Math.floor(x), Y = Math.floor(y), xf = x - X, yf = y - Y, xi = X & 255, yi = Y & 255;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10), v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const aa = p[p[xi] + yi], ab = p[p[xi] + yi + 1], ba = p[p[xi + 1] + yi], bb = p[p[xi + 1] + yi + 1];
    return lerp(lerp(g(aa, xf, yf), g(ba, xf - 1, yf), u), lerp(g(ab, xf, yf - 1), g(bb, xf - 1, yf - 1), u), v) * 1.414;
  };
}
const nT = makeNoise(SEED + 1), nM = makeNoise(SEED + 2), nH = makeNoise(SEED + 3), nR = makeNoise(SEED + 4), nD = makeNoise(SEED + 5), nC = makeNoise(SEED + 6);
function fbm(n, x, y, o) { let s = 0, a = 1, f = 1, norm = 0; for (let i = 0; i < o; i++) { s += a * n(x * f, y * f); norm += a; a *= 0.5; f *= 2.03; } return s / norm; }
function ridged(n, x, y, o) { let s = 0, a = 1, f = 1, norm = 0; for (let i = 0; i < o; i++) { const v = 1 - Math.abs(n(x * f, y * f)); s += a * v * v; norm += a; a *= 0.5; f *= 2.03; } return s / norm; }

// ───────────────────────────────── world: biomes + height + carves
const WATER = -2.2;
const REAL_BIOME = { snow: 0, desert: 0, jungle: 0, forest: 1 };
function biomeAt(x, z) {
  if (REAL) return REAL_BIOME;
  const t = 0.5 + 0.95 * fbm(nT, x / 900, z / 900, 2);
  const m = 0.5 + 0.95 * fbm(nM, x / 650 + 50, z / 650 - 30, 2);
  const snow = sstep(0.38, 0.28, t), hot = sstep(0.60, 0.70, t), dry = sstep(0.54, 0.44, m);
  const desert = hot * dry, jungle = hot * (1 - dry), forest = Math.max(0, 1 - snow - hot);
  return { snow, desert, jungle, forest };
}
function dominant(b) { let k = 'forest', v = -1; for (const n of ['snow', 'desert', 'jungle', 'forest']) if (b[n] > v) { v = b[n]; k = n; } return k; }
function baseHeight(x, z, b) {
  let h = fbm(nH, x / 240, z / 240, 4) * 11 + 1.5;
  h += fbm(nD, x / 46, z / 46, 2) * 2.0 * (1 - b.desert * 0.7);
  if (b.snow > 0.001) { const r = ridged(nR, x / 190, z / 190, 3); h += b.snow * (r * r * 85 + 5); }
  if (b.forest > 0.001) h += b.forest * Math.max(0, ridged(nR, x / 170, z / 170, 3) - 0.5) * 34;
  if (b.desert > 0.001) { const w = fbm(nD, x / 90, z / 90, 2); const d = Math.sin(x / 15 + z / 37 + w * 6) * 0.5 + 0.5; h += b.desert * (d * d * 5 + 3); }
  if (b.jungle > 0.001) h += b.jungle * (fbm(nD, x / 70 + 9, z / 70, 2) * 7 - 1.5);
  return h;
}
// A "carve" terraforms a corridor: Strava replays (trail shaped like the real elevation) and ski pistes.
let route = null, piste = null;
function carveAt(c, x, z) {
  const dx = x - c.x0, dz = z - c.z0, s = dx * c.dx + dz * c.dz;
  if (s < -c.fade || s > c.L + c.fade) return null;
  const lat = dx * c.px + dz * c.pz - c.A * Math.sin(s * c.w), al = Math.abs(lat);
  if (al > c.outer) return null;
  const w = (1 - sstep(c.core ?? c.inner, c.outer, al)) * sstep(-c.fade, 0, s) * sstep(c.L + c.fade, c.L, s);
  return { w, s, lat };
}
function carvePoint(c, s) {
  const lat = c.A * Math.sin(s * c.w);
  const x = c.x0 + c.dx * s + c.px * lat, z = c.z0 + c.dz * s + c.pz * lat;
  const dl = c.A * c.w * Math.cos(s * c.w), tx = c.dx + c.px * dl, tz = c.dz + c.pz * dl, tl = Math.hypot(tx, tz);
  return { x, z, yaw: Math.atan2(tx / tl, tz / tl), nx: tz / tl, nz: -tx / tl };
}
function shoreH(x, z, W, h) {
  const quayCls = (c) => c === LAND.URBAN || c === LAND.NONE || c === LAND.GRASS || c === LAND.FARM || c === LAND.WOOD;
  if (W.w > 0 && W.w < 1 || W.w === 1 && h > -1.6) {
    const quay = quayCls(W.dry & 15) || W.w === 1;
    if (W.sea && quay) h = lerp(Math.max(h, 1.3), Math.min(h, -1.8), sstep(0.4, 0.6, W.w));
    else if (!W.sea && h > 0.4) h -= sstep(0.4, 0.6, W.w) * 0.6; // inland river/lake: a slight dip, painted as water
  } else if (W.w === 0 && h < 1.3 && quayCls(REAL.land(x, z) & 15)) {
    // dry land just inside a river wall: the elevation data sags towards the water here, so hold it up at quay height
    let near = 0; for (const [dx, dz] of [[15, 0], [-15, 0], [0, 15], [0, -15], [10, 10], [-10, -10], [10, -10], [-10, 10]]) { const w2 = REAL.wet(x + dx, z + dz); if (w2.sea && w2.w > 0.5) { near = 1; break; } }
    if (near) h = 1.3;
  }
  return h;
}
function heightAt(x, z) {
  if (REAL) { // real metres (sea level → WATER), a touch of texture on land, and the race trail pressed smooth into the ground
    let h = REAL.height(x, z);
    const rp = REAL.nearPath(x, z); let rf = 0;
    if (rp) { const hc = REAL.height(rp.x, rp.z); if (hc > 0.4) { rf = rp.f; h = lerp(h, hc, rf); } } // level the ground across roads and paths
    // crisp water edges: tidal rivers and harbours get a quay wall (towns, fields, woods only; beaches, rock and heath keep their natural shore)
    const W = REAL.wet(x, z); h = shoreH(x, z, W, h);
    if (h > 0.4) h += fbm(nC, x / 9, z / 9, 2) * 0.3 * (1 - rf) * (1 - Math.min(1, W.w * 2));
    else h = 0.4 - (0.4 - h) * 3.5; // steepen the waterline so land and sea never lie flat on top of each other (no flicker)
    const t = REAL.nearTrack(x, z, 7);
    if (t) h = lerp(h, Math.max(t.e, 0.6), sstep(7, 2.2, t.d));
    return h + WATER;
  }
  let h = baseHeight(x, z, biomeAt(x, z));
  for (const c of [route, piste]) if (c) { const r = carveAt(c, x, z); if (!r || r.w <= 0) continue;
    let t = c.h0 + c.elev(r.s, r.lat);
    if (c.ride) { // replay: the whole valley rides on the race profile; the land beside the trail keeps its own bumps, the trail itself is exact
      const al = Math.abs(r.lat), side = clamp(h - c.natAt(r.s), -4, 14);
      t += side * sstep(c.inner, c.inner + 28, al) + sstep(c.inner, c.inner + 36, al) * 2.5;
    }
    h = lerp(h, Math.max(WATER + 1, t), r.w); }
  return h;
}
const CH = 48, CELLS = 16, CS = CH / CELLS;
const hCache = new Map();
function gridH(i, j) {
  const k = (i + 600000) * 1200000 + (j + 600000);
  let h = hCache.get(k);
  if (h === undefined) { if (hCache.size > 700000) hCache.clear(); h = heightAt(i * CS, j * CS); hCache.set(k, h); }
  return h;
}
// exact height of the rendered triangle surface
function groundAt(x, z) {
  const i = Math.floor(x / CS), j = Math.floor(z / CS), fx = x / CS - i, fz = z / CS - j;
  if (fx + fz <= 1) { const h00 = gridH(i, j), h10 = gridH(i + 1, j), h01 = gridH(i, j + 1); return h00 + (h10 - h00) * fx + (h01 - h00) * fz; }
  const h11 = gridH(i + 1, j + 1), h10 = gridH(i + 1, j), h01 = gridH(i, j + 1);
  return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
}
function gradAt(x, z, e = 1.5) { return [(groundAt(x + e, z) - groundAt(x - e, z)) / (2 * e), (groundAt(x, z + e) - groundAt(x, z - e)) / (2 * e)]; }

// ───────────────────────────────── renderer / scene
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
const COARSE = matchMedia('(pointer: coarse)').matches;
let pixelRatio = Math.min(devicePixelRatio, COARSE ? 1.5 : 2);
renderer.setPixelRatio(pixelRatio);
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xcfe2ee, 90, 320);
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 4000);
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });

const hemi = new THREE.HemisphereLight(0xdfefff, 0x6b5a48, 1.0); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff1dc, 1.9);
sun.castShadow = true; sun.shadow.mapSize.setScalar(COARSE ? 1024 : 2048);
Object.assign(sun.shadow.camera, { left: -34, right: 34, top: 34, bottom: -34, near: 1, far: 260 });
sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.04;
scene.add(sun, sun.target);

// ───────────────────────────────── sky: dome, sun, moon, stars, aurora, shooting stars
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { top: { value: new THREE.Color() }, hor: { value: new THREE.Color() }, bot: { value: new THREE.Color() } },
  vertexShader: `varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `uniform vec3 top; uniform vec3 hor; uniform vec3 bot; varying vec3 vP;
    void main(){ float y = vP.y; vec3 c = y > 0.0 ? mix(hor, top, pow(smoothstep(0.0, 0.75, y), 0.7)) : mix(hor, bot, smoothstep(0.0, -0.25, y));
    gl_FragColor = vec4(c, 1.0);
    #include <colorspace_fragment>
    }`,
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(1800, 32, 16), skyMat); sky.renderOrder = -10; sky.frustumCulled = false; scene.add(sky);

function glowTex(inner, outer) {
  const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64); g.addColorStop(0, inner); g.addColorStop(0.22, inner); g.addColorStop(0.28, outer); g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex('rgba(255,248,225,1)', 'rgba(255,214,150,0.35)'), fog: false, depthWrite: false, transparent: true }));
sunSprite.scale.setScalar(420); scene.add(sunSprite);
const moonSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex('rgba(236,242,255,1)', 'rgba(150,175,255,0.25)'), fog: false, depthWrite: false, transparent: true }));
moonSprite.scale.setScalar(300); scene.add(moonSprite);

const starMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
  uniforms: { time: { value: 0 }, opacity: { value: 0 }, pr: { value: renderer.getPixelRatio() } },
  vertexShader: `attribute float size; attribute float seed; attribute vec3 tint; uniform float time, opacity, pr; varying float vA; varying vec3 vT;
    void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0);
      float tw = 0.6 + 0.4 * sin(time * (1.2 + seed * 3.5) + seed * 60.0);
      gl_PointSize = size * pr * (0.75 + 0.35 * tw); vA = opacity * tw; vT = tint; }`,
  fragmentShader: `varying float vA; varying vec3 vT; void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.0, d); gl_FragColor = vec4(vT, a * a * vA); }`,
});
{
  const pos = [], size = [], seed = [], tint = [];
  const band = V3(0.35, 0.55, 0.76).normalize(), b1 = V3(1, 0, 0).cross(band).normalize(), b2 = band.clone().cross(b1).normalize();
  const tints = [[1, 1, 1], [0.8, 0.88, 1], [1, 0.93, 0.82], [0.85, 0.9, 1]];
  for (let i = 0; i < 3200; i++) {
    let v;
    if (i < 1400) { v = V3(rand(-1, 1), rand(0, 1), rand(-1, 1)).normalize(); }
    else { const a = rand(0, Math.PI * 2), spread = (rand() + rand() + rand() - 1.5) * 0.16; v = b1.clone().multiplyScalar(Math.cos(a)).addScaledVector(b2, Math.sin(a)).addScaledVector(band, spread).normalize(); if (v.y < 0) v.y = -v.y; }
    if (v.y < 0.02) continue;
    pos.push(v.x * 1600, v.y * 1600, v.z * 1600);
    size.push(i < 1400 ? rand(1.2, 3.2) * (Math.random() < 0.06 ? 1.6 : 1) : rand(0.8, 1.9));
    seed.push(Math.random()); tint.push(...pick(tints));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('size', new THREE.Float32BufferAttribute(size, 1));
  g.setAttribute('seed', new THREE.Float32BufferAttribute(seed, 1)); g.setAttribute('tint', new THREE.Float32BufferAttribute(tint, 3));
  var stars = new THREE.Points(g, starMat); stars.renderOrder = -9; stars.frustumCulled = false; scene.add(stars);
}
const auroraMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  uniforms: { time: { value: 0 }, opacity: { value: 0 } },
  vertexShader: `uniform float time; varying vec2 vUv; void main(){ vUv = uv; vec3 p = position; p.z += sin(p.x * 0.004 + time * 0.25) * 140.0 + sin(p.x * 0.013 - time * 0.4) * 40.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(p,1.0); }`,
  fragmentShader: `uniform float time, opacity; varying vec2 vUv;
    void main(){ float band = smoothstep(0.0, 0.2, vUv.y) * smoothstep(1.0, 0.3, vUv.y) * smoothstep(0.0, 0.15, vUv.x) * smoothstep(1.0, 0.85, vUv.x);
      float rays = 0.5 + 0.5 * sin(vUv.x * 120.0 + time * 1.1 + sin(vUv.x * 17.0 + time * 0.7) * 4.0);
      vec3 c = mix(vec3(0.15, 1.0, 0.55), vec3(0.75, 0.3, 1.0), smoothstep(0.35, 1.0, vUv.y));
      gl_FragColor = vec4(c, band * (0.35 + 0.65 * rays) * opacity * (1.0 - vUv.y * 0.6)); }`,
});
const aurora = new THREE.Mesh(new THREE.PlaneGeometry(1900, 380, 120, 1), auroraMat); aurora.renderOrder = -8; aurora.frustumCulled = false; scene.add(aurora);
const shoot = new THREE.Mesh(new THREE.PlaneGeometry(70, 1.4), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, fog: false, depthWrite: false, blending: THREE.AdditiveBlending }));
shoot.renderOrder = -7; shoot.frustumCulled = false; scene.add(shoot); const shootS = { t: 9, next: 6, from: V3(), dir: V3() };

// ───────────────────────────────── weather: GPU particles that wrap around the camera
function weather(n, o) {
  const box = o.box || V3(70, 44, 70);
  const pos = new Float32Array(n * 3), size = new Float32Array(n), seed = new Float32Array(n);
  for (let i = 0; i < n; i++) { pos[i * 3] = rand(0, box.x); pos[i * 3 + 1] = rand(0, box.y); pos[i * 3 + 2] = rand(0, box.z); size[i] = rand(o.size[0], o.size[1]); seed[i] = Math.random(); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('size', new THREE.BufferAttribute(size, 1)); g.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: false, blending: o.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: { time: { value: 0 }, camPos: { value: V3() }, box: { value: box }, wind: { value: V3() }, fall: { value: o.fall }, sway: { value: o.sway }, opacity: { value: 0 }, color: { value: new THREE.Color(o.color) }, scale: { value: 800 }, blink: { value: o.blink ? 1 : 0 }, maxSize: { value: o.maxSize || 18 }, streak: { value: o.streak ? 1 : 0 }, soft: { value: o.soft ? 1 : 0 } },
    vertexShader: `attribute float size; attribute float seed; uniform float time, fall, sway, scale, blink, opacity, maxSize; uniform vec3 camPos, box, wind; varying float vA;
      void main(){
        vec3 p = position;
        p.y -= time * fall * (0.6 + seed * 0.8);
        p += wind * time * (0.7 + seed * 0.6);
        p.x += sin(time * 0.9 + seed * 31.0) * sway; p.z += cos(time * 0.7 + seed * 17.0) * sway; p.y += sin(time * 0.5 + seed * 11.0) * sway * 0.4;
        p = mod(p - camPos + box * 0.5, box) - box * 0.5 + camPos;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = min(size * scale / max(-mv.z, 0.1), maxSize);
        float edge = smoothstep(0.5, 0.32, length((p.xz - camPos.xz) / box.xz)) * smoothstep(0.5, 0.35, abs(p.y - camPos.y) / box.y);
        float tw = blink > 0.5 ? pow(max(0.0, sin(time * (0.8 + seed * 2.0) + seed * 50.0)), 3.0) : 1.0;
        vA = opacity * edge * tw * smoothstep(0.3, 2.0, -mv.z);
      }`,
    fragmentShader: `uniform vec3 color; uniform float streak, soft; varying float vA; void main(){ vec2 pc = gl_PointCoord - 0.5; float d = streak > 0.5 ? max(abs(pc.x) * 7.0, abs(pc.y)) : length(pc); float a = (soft > 0.5 ? smoothstep(0.5, 0.0, d) * 0.55 : smoothstep(0.5, 0.3, d) * 0.55 + smoothstep(0.3, 0.05, d) * 0.45) * vA; if (a < 0.01) discard; gl_FragColor = vec4(color, a);
      #include <colorspace_fragment>
      }`,
  });
  const p = new THREE.Points(g, m); p.frustumCulled = false; scene.add(p); m.points = p; return m;
}
const snowW = weather(4200, { size: [0.06, 0.22], fall: 2.4, sway: 0.7, color: 0xffffff });
const flakeW = weather(160, { size: [0.3, 0.55], fall: 1.1, sway: 1.1, color: 0xf4f8ff, soft: true, maxSize: 40, box: V3(22, 14, 22) }); // big soft flakes drifting past the lens
const dustW = weather(900, { size: [0.05, 0.13], fall: 0.15, sway: 1.2, color: 0xe9c995 });
const flyW = weather(260, { size: [0.12, 0.22], fall: 0, sway: 2.5, color: 0xfff27a, additive: true, blink: true, box: V3(60, 14, 60) });
const rainW = weather(2600, { size: [0.3, 0.5], fall: 24, sway: 0, color: 0xb9d3ee, streak: true, maxSize: 46, box: V3(60, 40, 60) });
const leafW = weather(260, { size: [0.13, 0.22], fall: 0.9, sway: 1.8, color: 0xd9772b, box: V3(46, 22, 46) }); // autumn leaves / spring petals
const pollenW = weather(500, { size: [0.04, 0.09], fall: -0.12, sway: 1.5, color: 0xfffbe0, box: V3(50, 20, 50) });

// CPU particles for ski spray / kicked-up dust
function fxSystem(n, color) {
  const pos = new Float32Array(n * 3).fill(-9999), alpha = new Float32Array(n), size = new Float32Array(n);
  const vel = new Float32Array(n * 3), life = new Float32Array(n), max = new Float32Array(n);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('alpha', new THREE.BufferAttribute(alpha, 1)); g.setAttribute('size', new THREE.BufferAttribute(size, 1));
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { scale: { value: 800 }, color: { value: new THREE.Color(color) } },
    vertexShader: `attribute float alpha; attribute float size; uniform float scale; varying float vA; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); gl_Position = projectionMatrix * mv; gl_PointSize = min(size * scale / max(-mv.z, 0.1), 28.0); vA = alpha; }`,
    fragmentShader: `uniform vec3 color; varying float vA; void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.2, d) * vA; if (a < 0.01) discard; gl_FragColor = vec4(color, a);
      #include <colorspace_fragment>
      }`,
  });
  const pts = new THREE.Points(g, m); pts.frustumCulled = false; scene.add(pts);
  let head = 0;
  return {
    m,
    emit(x, y, z, vx, vy, vz, l, s) { const i = head; head = (head + 1) % n; pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z; vel[i * 3] = vx; vel[i * 3 + 1] = vy; vel[i * 3 + 2] = vz; life[i] = 0; max[i] = l; size[i] = s; alpha[i] = 0.9; },
    update(dt, grav = -7) {
      for (let i = 0; i < n; i++) {
        if (max[i] <= 0) continue; life[i] += dt; const t = life[i] / max[i];
        if (t >= 1) { max[i] = 0; alpha[i] = 0; pos[i * 3 + 1] = -9999; continue; }
        vel[i * 3 + 1] += grav * dt; const k = 1 - dt * 1.8; vel[i * 3] *= k; vel[i * 3 + 2] *= k;
        pos[i * 3] += vel[i * 3] * dt; pos[i * 3 + 1] += vel[i * 3 + 1] * dt; pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
        alpha[i] = 0.85 * (1 - t); size[i] *= 1 + dt * 1.2;
      }
      g.attributes.position.needsUpdate = true; g.attributes.alpha.needsUpdate = true; g.attributes.size.needsUpdate = true;
    },
  };
}
const spray = fxSystem(700, 0xffffff);
const dust = fxSystem(300, 0xd9b98a);
const drift = fxSystem(500, 0xf4f8ff), breath = fxSystem(120, 0xf2f6fa); let breathT = 1; const _bp = V3();

// water
const waterGeo = new THREE.PlaneGeometry(640, 640, 64, 64); waterGeo.rotateX(-Math.PI / 2);
const waterMat = new THREE.MeshPhongMaterial({ color: 0x46aec2, flatShading: true, transparent: true, opacity: 0.86, shininess: 80, specular: 0x88ccdd });
const water = new THREE.Mesh(waterGeo, waterMat); water.receiveShadow = true; scene.add(water);
const waterBase = waterGeo.attributes.position.array.slice();

// ───────────────────────────────── prop kit (low-poly, merged per chunk)
const tmpC = new THREE.Color();
function part(geo, hex, m) {
  const g = geo.index ? geo.toNonIndexed() : geo; g.deleteAttribute('uv'); g.deleteAttribute('normal');
  if (m) g.applyMatrix4(m);
  tmpC.set(hex); const n = g.attributes.position.count, c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { c[i * 3] = tmpC.r; c[i * 3 + 1] = tmpC.g; c[i * 3 + 2] = tmpC.b; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3)); return g;
}
const M = (x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => new THREE.Matrix4().compose(V3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), V3(sx, sy, sz));
const merge = (parts) => { const g = mergeGeometries(parts); g.computeVertexNormals(); return g; };
const T = {};
T.pine = merge([
  part(new THREE.CylinderGeometry(0.22, 0.32, 1.6, 5), '#6b4a32', M(0, 0.8)),
  part(new THREE.ConeGeometry(1.7, 2.3, 6), '#2f6b3a', M(0, 2.2)), part(new THREE.ConeGeometry(1.3, 2.0, 6), '#3a7a43', M(0, 3.3, 0, 0, 0.5)), part(new THREE.ConeGeometry(0.85, 1.7, 6), '#468a4c', M(0, 4.3, 0, 0, 0.2)),
]);
T.snowpine = merge([
  part(new THREE.CylinderGeometry(0.22, 0.32, 1.6, 5), '#5d4330', M(0, 0.8)),
  part(new THREE.ConeGeometry(1.7, 2.3, 6), '#2b5a3d', M(0, 2.2)), part(new THREE.ConeGeometry(1.25, 1.0, 6), '#eef3f7', M(0, 2.95, 0, 0, 0.5)),
  part(new THREE.ConeGeometry(1.3, 2.0, 6), '#2f6141', M(0, 3.4, 0, 0, 0.5)), part(new THREE.ConeGeometry(0.8, 1.5, 6), '#f4f7fa', M(0, 4.4, 0, 0, 0.2)),
]);
T.round = merge([part(new THREE.CylinderGeometry(0.2, 0.3, 2.4, 5), '#74513a', M(0, 1.2)), part(new THREE.IcosahedronGeometry(1.6, 0), '#5f9e3f', M(0, 3.3, 0, 0.3, 0.2)), part(new THREE.IcosahedronGeometry(1.1, 0), '#78b54e', M(0.9, 3.9, 0.4, 0.5))]);
T.birch = merge([part(new THREE.CylinderGeometry(0.15, 0.2, 3.2, 5), '#e8e4da', M(0, 1.6)), part(new THREE.IcosahedronGeometry(1.2, 0), '#a7c957', M(0, 3.6, 0, 0.2)), part(new THREE.IcosahedronGeometry(0.9, 0), '#c3d86c', M(-0.5, 4.3, 0.2, 0.4))]);
{
  const ps = []; let x = 0, y = 0;
  for (let i = 0; i < 6; i++) { ps.push(part(new THREE.CylinderGeometry(0.17 - i * 0.012, 0.2 - i * 0.012, 1.05, 5), i % 2 ? '#8a6b4a' : '#7a5c3e', M(x, y + 0.5, 0, 0, 0, -0.07 - i * 0.02))); x += 0.08 + i * 0.03; y += 1.0; }
  for (let k = 0; k < 7; k++) {
    const a = k / 7 * Math.PI * 2 + 0.3, droop = 0.35 + (k % 3) * 0.12;
    const leaf = new THREE.ConeGeometry(0.42, 2.8, 4); leaf.rotateX(Math.PI / 2); leaf.scale(1, 0.18, 1); leaf.translate(0, 0, 1.4);
    ps.push(part(leaf, k % 2 ? '#4f9f3c' : '#66b84a', new THREE.Matrix4().compose(V3(x, y + 0.1, 0), new THREE.Quaternion().setFromEuler(new THREE.Euler(droop, a, 0, 'YXZ')), V3(1, 1, 1))));
  }
  ps.push(part(new THREE.IcosahedronGeometry(0.3, 0), '#6b4a2b', M(x, y - 0.25, 0)));
  T.palm = merge(ps);
}
T.giant = merge([part(new THREE.CylinderGeometry(0.35, 0.65, 6.5, 6), '#5a4030', M(0, 3.25)), part(new THREE.IcosahedronGeometry(2.5, 0), '#2e7a3a', M(0, 7.2, 0, 0.3)), part(new THREE.IcosahedronGeometry(1.9, 0), '#3b8c41', M(1.6, 6.4, 0.6, 0.6)), part(new THREE.IcosahedronGeometry(1.7, 0), '#277033', M(-1.4, 6.6, -0.8, 0.1))]);
T.fern = merge([0, 1, 2, 3, 4].map(k => part(new THREE.ConeGeometry(0.22, 1.6, 4), k % 2 ? '#3f9a45' : '#58b04f', M(Math.sin(k * 1.26) * 0.45, 0.45, Math.cos(k * 1.26) * 0.45, Math.cos(k * 1.26) * 1.0, 0, -Math.sin(k * 1.26) * 1.0, 1, 1, 0.4))));
T.cactus = merge([
  part(new THREE.CylinderGeometry(0.32, 0.36, 3.2, 6), '#4f8f4a', M(0, 1.6)), part(new THREE.ConeGeometry(0.32, 0.3, 6), '#5a9b52', M(0, 3.35)),
  part(new THREE.CylinderGeometry(0.18, 0.18, 0.7, 6), '#4f8f4a', M(0.45, 1.5, 0, 0, 0, Math.PI / 2)), part(new THREE.CylinderGeometry(0.2, 0.2, 1.2, 6), '#5a9b52', M(0.78, 2.05)),
  part(new THREE.CylinderGeometry(0.17, 0.17, 0.6, 6), '#4f8f4a', M(-0.4, 1.9, 0, 0, 0, Math.PI / 2)), part(new THREE.CylinderGeometry(0.18, 0.18, 0.9, 6), '#5a9b52', M(-0.68, 2.3)),
  part(new THREE.IcosahedronGeometry(0.13, 0), '#e86a92', M(0, 3.5)),
]);
T.barrel = merge([part(new THREE.IcosahedronGeometry(0.5, 0), '#5c9a4e', M(0, 0.35, 0, 0, 0, 0, 1, 0.8, 1)), part(new THREE.IcosahedronGeometry(0.1, 0), '#f2c14e', M(0, 0.78))]);
T.deadbush = merge([0, 1, 2, 3].map(k => part(new THREE.BoxGeometry(0.06, 1.0, 0.06), '#8a6a45', M(Math.sin(k * 1.6) * 0.2, 0.4, Math.cos(k * 1.6) * 0.2, Math.cos(k * 1.6) * 0.5, 0, -Math.sin(k * 1.6) * 0.5))));
T.bush = merge([part(new THREE.IcosahedronGeometry(0.75, 0), '#4f8f3c', M(0, 0.45, 0, 0, 0, 0, 1.2, 0.75, 1)), part(new THREE.IcosahedronGeometry(0.5, 0), '#68a84a', M(0.5, 0.55, 0.2))]);
T.flowers = merge([0, 1, 2, 3, 4, 5].map(k => part(new THREE.IcosahedronGeometry(0.09, 0), pick(['#ffd34e', '#ff8fb1', '#ffffff', '#b28cff']), M(Math.sin(k * 2.1) * 0.5, 0.12, Math.cos(k * 1.7) * 0.5))));
T.rocks = Object.fromEntries(Object.entries({ forest: '#8a8b84', snow: '#6e737c', desert: '#c0704a', jungle: '#6a7465' }).map(([k, c]) => [k, merge([part(new THREE.DodecahedronGeometry(1, 0), c)].concat(k === 'snow' ? [part(new THREE.DodecahedronGeometry(0.88, 0), '#f2f6fa', M(0.04, 0.6, 0, 0.2, 0.4, 0, 1.04, 0.5, 1.04))] : []))]));
T.snowman = merge([
  part(new THREE.IcosahedronGeometry(0.6, 1), '#f4f7fa', M(0, 0.55)), part(new THREE.IcosahedronGeometry(0.43, 1), '#f4f7fa', M(0, 1.35)), part(new THREE.IcosahedronGeometry(0.3, 1), '#f4f7fa', M(0, 1.95)),
  part(new THREE.ConeGeometry(0.06, 0.35, 5), '#f08a24', M(0, 1.95, 0.42, Math.PI / 2)), part(new THREE.CylinderGeometry(0.2, 0.22, 0.28, 8), '#79021D', M(0, 2.3)), part(new THREE.CylinderGeometry(0.33, 0.33, 0.04, 8), '#79021D', M(0, 2.17)),
]);
T.sign = merge([part(new THREE.CylinderGeometry(0.07, 0.08, 2.2, 5), '#7a5c3e', M(0, 1.1)), part(new THREE.BoxGeometry(1.1, 0.28, 0.06), '#79021D', M(0.35, 1.85, 0, 0, 0, 0.08)), part(new THREE.BoxGeometry(0.9, 0.24, 0.06), '#e9e2d0', M(-0.25, 1.45, 0, 0, 0, -0.1))]);
T.tent = merge([part(new THREE.ConeGeometry(1.3, 1.5, 4), '#e8742c', M(0, 0.75, 0, 0, Math.PI / 4, 0, 1, 1, 1.4)), part(new THREE.BoxGeometry(0.5, 0.8, 0.02), '#3a2a1e', M(0, 0.4, 0.95, -0.35))]);

// ───────────────────────────────── terrain chunks (smooth, painted)
const terrainMat = new THREE.MeshLambertMaterial({ vertexColors: true });
// see-through: anything between the camera and him (trees, rocks, clouds) dithers away so he's never hidden
const SEE = { a: { value: new THREE.Vector3() }, b: { value: new THREE.Vector3() } };
function seeThrough(sh, R, soft) {
  sh.uniforms.uSeeA = SEE.a; sh.uniforms.uSeeB = SEE.b; sh.uniforms.uSeeR = { value: R };
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSeeW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvSeeW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 uSeeA; uniform vec3 uSeeB; uniform float uSeeR; varying vec3 vSeeW;').replace('#include <alphamap_fragment>', `#include <alphamap_fragment>
  { vec3 ab = uSeeB - uSeeA; float t = clamp(dot(vSeeW - uSeeA, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0);
    float r = uSeeR * mix(0.35, 1.0, t), d = length(vSeeW - uSeeA - ab * t);
    float f = max(smoothstep(r, r * 0.55, d) * smoothstep(0.995, 0.93, t), smoothstep(3.5, 1.2, length(vSeeW - uSeeA)));
    ${soft ? 'diffuseColor.a *= 1.0 - f * 0.94;' : `vec2 a = floor(gl_FragCoord.xy), h = floor(a * 0.5); float bay = fract(h.x * 0.5 + h.y * h.y * 0.75) * 0.25 + fract(a.x * 0.5 + a.y * a.y * 0.75) + 0.03;
    if (smoothstep(0.2, 0.55, f) > bay) discard;`} }`);
}
const SEASON_U = { value: new THREE.Vector4(0, 0, 0, 0) }; // x autumn, y winter, z spring (summer = all zero); only forest areas change
// cheap surface detail in the shader: grain, grass tufts, sand ripples, rock strata, snow glints (fades out with distance)
terrainMat.onBeforeCompile = (sh) => {
  sh.uniforms.uSeason = SEASON_U;
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aSeas; varying float vSeas; varying vec3 vWPos; varying vec3 vWN;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSeas = aSeas; vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz; vWN = normalize(mat3(modelMatrix) * objectNormal);');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
uniform vec4 uSeason; varying float vSeas;
varying vec3 vWPos; varying vec3 vWN;
float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }`)
    .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec3 c = diffuseColor.rgb; vec2 w = vWPos.xz;
  float near = smoothstep(140.0, 30.0, length(cameraPosition - vWPos));
  float macro = vn(w * 0.035) * 0.6 + vn(w * 0.11) * 0.4;
  float grain = vn(w * 1.3) * 0.5 + vn(w * 4.1) * 0.5;
  float green = smoothstep(0.03, 0.12, c.g - max(c.r, c.b));
  float sand = smoothstep(0.12, 0.3, c.r - c.b) * (1.0 - green);
  float snow = smoothstep(0.8, 0.9, min(c.r, min(c.g, c.b)));
  float steep = smoothstep(0.8, 0.6, vWN.y);
  c *= 1.0 + (macro - 0.5) * 0.12;
  c *= 1.0 + (grain - 0.5) * 0.12 * near;
  // grass: darker tufts + lighter tips
  float tuft = smoothstep(0.55, 0.85, vn(w * 2.6 + vn(w * 0.7) * 2.0));
  c = mix(c, c * vec3(0.78, 0.88, 0.74), green * tuft * 0.55 * near);
  c += green * smoothstep(0.75, 0.95, vn(w * 9.0)) * vec3(0.05, 0.07, 0.02) * near;
  // sand: wind ripples
  float rip = sin(w.x * 1.7 + w.y * 0.7 + vn(w * 0.3) * 6.0);
  c *= 1.0 + sand * rip * 0.06 * near * (1.0 - steep);
  // seasons (forest only): autumn gold + fallen leaves, winter snow cover, spring flowers
  float sg = vSeas * green;
  if (uSeason.x > 0.001) { vec3 au = c * vec3(1.22, 0.96, 0.58); vec2 lc = w * 3.2 + vn(w * 0.8) * 0.6; float lf = step(0.84, h21(floor(lc))) * smoothstep(0.48, 0.3, length(fract(lc) - 0.5)) * near; au = mix(au, mix(vec3(0.55, 0.12, 0.02), vec3(0.62, 0.33, 0.03), h21(floor(lc) + 3.0)), lf * 0.6); c = mix(c, au, sg * uSeason.x); }
  if (uSeason.y > 0.001) { float pt = smoothstep(0.62, 0.8, vn(w * 0.3)) * 0.5; vec3 wi = mix(vec3(0.82, 0.87, 0.95), c * 0.85, pt); c = mix(c, wi, vSeas * (1.0 - sand) * (1.0 - steep * 0.6) * uSeason.y); }
  if (uSeason.z > 0.001) { vec3 sp = c * vec3(0.96, 1.1, 0.9); vec2 fc = w * 5.0; float fl = step(0.9, h21(floor(fc))) * smoothstep(0.42, 0.22, length(fract(fc) - 0.5)) * near; sp = mix(sp, mix(vec3(1.0, 0.6, 0.8), vec3(1.0, 0.85, 0.2), h21(floor(fc) + 7.0)), fl); c = mix(c, sp, sg * uSeason.z); }
  // rock: strata on steep faces
  c *= 1.0 - steep * (0.06 + 0.06 * sin(vWPos.y * 2.3 + vn(w * 0.2) * 4.0)) * (1.0 - snow * 0.6);
  // snow: soft blue in the hollows, wind-carved drifts, cool shaded slopes, rim light and glitter
  c = mix(c, c * vec3(0.88, 0.94, 1.06), snow * (1.0 - macro) * 0.55);
  vec2 wd = vec2(w.x * 0.82 + w.y * 0.57, w.y * 0.82 - w.x * 0.57); // drift direction follows the wind
  float drift = sin(wd.x * 0.55 + vn(wd * vec2(0.08, 0.35)) * 7.0 + vn(w * 0.9) * 1.2);
  c *= 1.0 + snow * drift * 0.045 * (0.4 + 0.6 * near) * (1.0 - steep);
  c = mix(c, c * vec3(0.84, 0.9, 1.04), snow * smoothstep(0.95, 0.7, vWN.y) * 0.6);
  vec3 vdir = normalize(cameraPosition - vWPos);
  c += snow * pow(1.0 - max(dot(normalize(vWN), vdir), 0.0), 3.0) * vec3(0.06, 0.08, 0.11);
  vec2 cell = floor(vWPos.xz * 9.0); float hs = h21(cell);
  float gl = smoothstep(0.986, 1.0, fract(hs * 7.0 + dot(vdir.xz, vec2(5.3 + hs * 4.0, 4.1 - hs * 3.0))));
  gl *= step(0.55, h21(cell + 17.0)) * smoothstep(0.45, 0.2, length(fract(vWPos.xz * 9.0) - 0.5));
  c += snow * gl * 0.9 * near;
  diffuseColor.rgb = c;
}`);
};
const propMat = new THREE.MeshLambertMaterial({ vertexColors: true });
propMat.onBeforeCompile = (sh) => { // seasonal foliage: autumn colours, frosty winter + snow on the pines, spring blossom
  sh.uniforms.uSeason = SEASON_U;
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 aSeas; varying vec2 vSeas; varying float vNy;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvSeas = aSeas; vNy = objectNormal.y;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec4 uSeason; varying vec2 vSeas; varying float vNy;').replace('#include <color_fragment>', `#include <color_fragment>
  { vec3 c = diffuseColor.rgb; float r = vSeas.y;
    float fol = smoothstep(0.02, 0.08, c.g - max(c.r, c.b)) * vSeas.x, con = step(c.r, c.b + 0.03); float dec = fol * (1.0 - con);
    float lum = clamp(dot(c, vec3(0.3, 0.59, 0.11)) / 0.2, 0.6, 1.5);
    vec3 au = r < 0.33 ? vec3(0.72, 0.16, 0.02) : r < 0.62 ? vec3(0.5, 0.05, 0.02) : r < 0.9 ? vec3(0.78, 0.45, 0.04) : c / lum;
    c = mix(c, au * lum, dec * uSeason.x);
    c = mix(c, vec3(0.8, 0.85, 0.92), uSeason.y * (dec * 0.62 + fol * con * smoothstep(0.2, 0.75, vNy) * 0.8));
    vec3 sp = r < 0.22 ? vec3(0.95, 0.45, 0.6) : r < 0.36 ? vec3(0.93, 0.9, 0.92) : c * vec3(0.94, 1.12, 0.84);
    c = mix(c, sp, dec * uSeason.z);
    diffuseColor.rgb = c; }`);
  seeThrough(sh, 3.6, false);
};
const C = (h) => new THREE.Color(h);
const PAL = {
  forest: [C('#8cc65c'), C('#5f9e45')], jungle: [C('#55b85c'), C('#2f8a45')], desert: [C('#f2c98c'), C('#dba465')],
  snow: [C('#f7fafd'), C('#e2eaf4')], tundra: [C('#b7c4a3'), C('#98ab8c')],
  rock: { forest: C('#8a8b84'), jungle: C('#62705e'), desert: C('#c27450'), snow: C('#575d68') },
  beach: C('#e8d7a0'), bed: C('#c9b98a'), path: C('#b08a5e'), pisteA: C('#ffffff'), pisteB: C('#e4eefa'),
};
const ROUTE_HALF = 2.2;
const _t1 = new THREE.Color(), _t2 = new THREE.Color();
const REAL_PAL = {
  [LAND.NONE]: [C('#86b866'), C('#77a75a')], [LAND.GRASS]: [C('#8fc766'), C('#7cb85a')], [LAND.WOOD]: [C('#4b7a37'), C('#3f6c30')],
  [LAND.HEATH]: [C('#8f9a5c'), C('#a39760')], [LAND.SAND]: [C('#ecdba8'), C('#dcc893')], [LAND.ROCK]: [C('#8e8d86'), C('#7a7972')],
  [LAND.URBAN]: [C('#86ad60'), C('#79a057')], [LAND.WATER]: [C('#6d9cbf'), C('#5f8fb0')], [LAND.SEA]: [C('#c9b98a'), C('#bba97a')],
};
const FIELDS = ['#a3c86c', '#8cb85c', '#b9cd7c', '#9fbf62', '#cdbf86', '#84ad55', '#bba477', '#96bd68', '#aacb73', '#c4b27c', '#7fa651', '#b0c86e', '#d1c48f', '#92b860', '#a9b96a', '#88b05a'].map(C);
const _rc = new THREE.Color(), GORSE = C('#d8be3a'), HEATHER = C('#8d6a8f'), CLIFF = C('#7f7d76');
function realColor(x, z, h, ny, out) {
  const W = REAL.wet(x, z), n1 = 0.5 + 0.5 * nC(x / 7 + 40, z / 7);
  if (W.w >= 0.5 && !W.sea) { out.copy(REAL_PAL[LAND.WATER][0]).lerp(REAL_PAL[LAND.WATER][1], n1); return; } // inland water: simple, flat blue
  if (W.w >= 0.5 && h < WATER) { out.copy(PAL.bed); return; }
  let lb = REAL.land(x, z); if ((lb & 15) >= LAND.WATER) lb = W.dry;
  const cls = lb & 15, tone = lb >> 4;
  if (cls === LAND.FARM) out.copy(FIELDS[tone]).lerp(_rc.copy(FIELDS[tone]).multiplyScalar(0.9), n1);
  else { const p = REAL_PAL[cls] || REAL_PAL[LAND.NONE]; out.copy(p[0]).lerp(p[1], n1); }
  if (cls === LAND.URBAN) { const city = REAL.slug === 'southend' || REAL.slug === 'mission', f = nC(x / 13 + 7, z / 13); out.lerp(_rc.set(f > 0.3 ? '#b3afa6' : '#a2a39a'), sstep(city ? -0.5 : 0.05, city ? -0.1 : 0.45, f) * 0.85); } // gardens and lawns with patches of paving (more paving in London)
  if (cls === LAND.HEATH) { const f = nC(x / 3.1, z / 3.1); if (f > 0.55) out.lerp(GORSE, 0.6); else if (f < -0.6) out.lerp(HEATHER, 0.5); }
  if (REAL.data.season === 'winter' && (cls === LAND.FARM || cls === LAND.NONE || cls === LAND.GRASS || cls === LAND.HEATH)) out.lerp(_rc.set('#a79f6e'), 0.12);
  out.lerp(CLIFF, sstep(0.78, 0.55, ny) * 0.9); // granite cliffs
  if (cls !== LAND.URBAN && cls !== LAND.ROCK) out.lerp(h < WATER - 0.2 ? PAL.bed : PAL.beach, sstep(WATER + 1.4, WATER + 0.5, h) * sstep(0.6, 0.8, ny) * 0.9);
}
function vertexColor(x, z, h, ny, out) {
  if (REAL) return realColor(x, z, h, ny, out);
  const b = biomeAt(x, z);
  const tone = 0.5 + 0.6 * fbm(nC, x / 26, z / 26, 2), tone2 = 0.5 + 0.5 * nC(x / 7 + 40, z / 7);
  out.setRGB(0, 0, 0);
  const add = (c, w) => { if (w > 0.002) { out.r += c.r * w; out.g += c.g * w; out.b += c.b * w; } };
  const mix2 = (p, t) => _t1.copy(p[0]).lerp(p[1], clamp(t, 0, 1));
  for (const k of ['forest', 'jungle', 'desert']) {
    if (b[k] < 0.002) continue;
    const rockW = sstep(0.82, 0.66, ny);
    _t2.copy(mix2(PAL[k], tone)).lerp(PAL.rock[k], rockW); add(_t2, b[k]);
  }
  if (b.snow > 0.002) {
    const snowline = 7 + fbm(nD, x / 30, z / 30, 1) * 4;
    const sw = sstep(snowline - 2, snowline + 2, h);
    _t2.copy(mix2(PAL.tundra, tone)).lerp(mix2(PAL.snow, tone2), sw).lerp(PAL.rock.snow, sstep(0.72, 0.52, ny) * 0.9); add(_t2, b.snow);
  }
  if (h > 34) out.lerp(mix2(PAL.snow, tone2), sstep(34, 40, h) * sstep(0.5, 0.65, ny));
  out.lerp(h < WATER - 0.2 ? PAL.bed : PAL.beach, sstep(WATER + 1.3, WATER + 0.5, h) * (b.snow > 0.5 ? 0.3 : 0.9));
  if (route) { const r = carveAt(route, x, z); if (r && r.s > 0 && r.s < route.L) out.lerp(PAL.path, sstep(ROUTE_HALF + 1.2, ROUTE_HALF - 0.4, Math.abs(r.lat)) * 0.92); }
  if (piste) { const r = carveAt(piste, x, z); if (r && r.s > -6 && r.s < piste.L + 8) { _t2.copy(PAL.pisteA).lerp(PAL.pisteB, 0.5 + 0.5 * Math.sin(r.lat * 3.1)); out.lerp(_t2, sstep(piste.inner + 3, piste.inner - 1, Math.abs(r.lat))); } }
}

const chunks = new Map();
const VIEW_R = 5;
const key = (x, z) => x + ',' + z;
const _col = new THREE.Color();
function buildChunk(cx, cz) {
  const x0 = cx * CH, z0 = cz * CH, N = CELLS + 1, I0 = cx * CELLS, J0 = cz * CELLS;
  const pos = new Float32Array(N * N * 3), nor = new Float32Array(N * N * 3), col = new Float32Array(N * N * 3), seas = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const k = (j * N + i) * 3, h = gridH(I0 + i, J0 + j);
    const hx = (gridH(I0 + i + 1, J0 + j) - gridH(I0 + i - 1, J0 + j)) / (2 * CS), hz = (gridH(I0 + i, J0 + j + 1) - gridH(I0 + i, J0 + j - 1)) / (2 * CS);
    const il = 1 / Math.hypot(hx, 1, hz);
    pos[k] = i * CS; pos[k + 1] = h; pos[k + 2] = j * CS;
    nor[k] = -hx * il; nor[k + 1] = il; nor[k + 2] = -hz * il;
    vertexColor(x0 + i * CS, z0 + j * CS, h, il, _col);
    col[k] = _col.r; col[k + 1] = _col.g; col[k + 2] = _col.b;
    seas[j * N + i] = sstep(0.35, 0.8, biomeAt(x0 + i * CS, z0 + j * CS).forest);
  }
  const idx = new Uint16Array(CELLS * CELLS * 6); let p = 0;
  for (let j = 0; j < CELLS; j++) for (let i = 0; i < CELLS; i++) {
    const a = j * N + i, b = (j + 1) * N + i, c = j * N + i + 1, d = (j + 1) * N + i + 1;
    idx[p++] = a; idx[p++] = b; idx[p++] = c; idx[p++] = b; idx[p++] = d; idx[p++] = c;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setAttribute('aSeas', new THREE.BufferAttribute(seas, 1)); g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeBoundingSphere();
  const mesh = new THREE.Mesh(g, terrainMat); mesh.position.set(x0, 0, z0); mesh.receiveShadow = true; scene.add(mesh);

  const rnd = mulberry32(((cx * 73856093) ^ (cz * 19349663) ^ SEED) >>> 0);
  const parts = [], obstacles = [];
  for (let k = 0; k < (REAL ? 46 : 24); k++) {
    const px = x0 + rnd() * CH, pz = z0 + rnd() * CH, roll = rnd(), sc = 0.75 + rnd() * 0.8, ry = rnd() * Math.PI * 2;
    const b = biomeAt(px, pz), dom = REAL ? 'real' : dominant(b);
    if (route) { const r = carveAt(route, px, pz); if (r && r.w > 0.05 && Math.abs(r.lat) < route.inner + 4) continue; }
    if (piste) { const r = carveAt(piste, px, pz); if (r && r.w > 0.02) continue; }
    const h = groundAt(px, pz);
    if (h < WATER + 0.4) continue;
    const slope = Math.abs(groundAt(px + 1, pz) - h) + Math.abs(groundAt(px, pz + 1) - h);
    let tpl = null, r = 0, s = sc;
    if (REAL) {
      if (REAL.nearTrack(px, pz, 3.2)) continue;
      const lb = REAL.land(px, pz), lc = lb & 15;
      if (lc === LAND.WOOD) { if (roll < 0.42) { tpl = T.round; r = 0.6; } else if (roll < 0.6) { tpl = T.birch; r = 0.4; } else if (roll < 0.72) { tpl = T.pine; r = 0.6; } else if (roll < 0.85) { tpl = T.bush; r = 0.6; } }
      else if (lc === LAND.HEATH) { if (roll < 0.3) { tpl = T.bush; r = 0.6; s = sc * 0.8; } else if (roll < 0.4) { tpl = T.flowers; } else if (roll < 0.44) { tpl = T.rocks.forest; s = 0.5 + rnd() * 1.4; r = s; } }
      else if (lc === LAND.ROCK) { if (roll < 0.35) { tpl = T.rocks.forest; s = 0.6 + rnd() * 2; r = s; } }
      else if (lc === LAND.FARM || lc === LAND.NONE || lc === LAND.GRASS) { // Cornish hedges: bushes along field edges, the odd tree
        const edge = (REAL.land(px + 7, pz) !== lb) || (REAL.land(px, pz + 7) !== lb) || (REAL.land(px - 7, pz) !== lb);
        if (edge && roll < 0.75) { tpl = roll < 0.12 ? T.round : T.bush; r = 0.6; s = sc * 1.2; }
        else if (roll < (lc === LAND.FARM ? 0.015 : 0.05)) { tpl = T.round; r = 0.6; } else if (lc !== LAND.FARM && roll < 0.1) { tpl = T.bush; r = 0.6; }
      }
      else if (lc === LAND.URBAN && roll < 0.06) { tpl = T.round; r = 0.6; s = sc * 0.8; }
    }
    else if (dom === 'forest') { if (roll < 0.4) { tpl = T.pine; r = 0.6; } else if (roll < 0.56) { tpl = T.round; r = 0.6; } else if (roll < 0.64) { tpl = T.birch; r = 0.4; } else if (roll < 0.72) { tpl = T.bush; r = 0.6; } else if (roll < 0.8) { tpl = T.flowers; r = 0; s = 1; } else if (roll < 0.87) { tpl = T.rocks.forest; s = 0.5 + rnd() * 1.4; r = s; } else if (roll < 0.875) { tpl = T.sign; r = 0.3; s = 1; } else if (roll < 0.879 && slope < 0.8) { tpl = T.tent; r = 1.4; s = 1; } }
    else if (dom === 'jungle') { if (roll < 0.3) { tpl = T.giant; r = 0.9; } else if (roll < 0.55) { tpl = T.palm; r = 0.5; } else if (roll < 0.85) { tpl = T.fern; r = 0; } else if (roll < 0.93) { tpl = T.bush; r = 0.6; } else { tpl = T.rocks.jungle; s = 0.5 + rnd() * 1.2; r = s; } }
    else if (dom === 'desert') { if (roll < 0.14) { tpl = T.cactus; r = 0.5; } else if (roll < 0.24) { tpl = T.barrel; r = 0.4; } else if (roll < 0.34) { tpl = T.deadbush; r = 0; } else if (roll < 0.44) { tpl = T.rocks.desert; s = 0.6 + rnd() * 2.2; r = s; } else if (roll < 0.47 && b.desert > 0.8) { tpl = T.palm; r = 0.5; } }
    else { if (roll < 0.3 && h < 9 && slope < 2.5) { tpl = T.snowpine; r = 0.6; } else if (roll < 0.42) { tpl = T.rocks.snow; s = 0.6 + rnd() * 2.2; r = s; } else if (roll < 0.43 && slope < 1) { tpl = T.snowman; r = 0.6; s = 1; } }
    if (!tpl) continue;
    const isRock = Object.values(T.rocks).includes(tpl);
    if (!isRock && slope > 3.2) continue;
    const m = isRock ? M(px - x0, h + s * 0.1, pz - z0, rnd() * 3, ry, rnd() * 3, s, s * (0.55 + rnd() * 0.5), s * (0.8 + rnd() * 0.5)) : M(px - x0, h - 0.15, pz - z0, 0, ry, 0, s, s, s);
    const g2 = tpl.clone(); g2.applyMatrix4(m); const nv = g2.attributes.position.count, sa = new Float32Array(nv * 2), fa = sstep(0.35, 0.8, b.forest), tr = rnd(); for (let q = 0; q < nv; q++) { sa[q * 2] = fa; sa[q * 2 + 1] = tr; } g2.setAttribute('aSeas', new THREE.BufferAttribute(sa, 2)); parts.push(g2);
    if (r > 0) obstacles.push({ x: px, z: pz, r: r * s + 0.4, rock: isRock });
  }
  let propMesh = null;
  if (parts.length) { const pg = mergeGeometries(parts); pg.computeVertexNormals(); parts.forEach(q => q.dispose()); propMesh = new THREE.Mesh(pg, propMat); propMesh.position.set(x0, 0, z0); propMesh.castShadow = true; propMesh.receiveShadow = true; scene.add(propMesh); }
  return { cx, cz, mesh, propMesh, obstacles, dirty: false };
}
function disposeChunk(c) { scene.remove(c.mesh); c.mesh.geometry.dispose(); if (c.propMesh) { scene.remove(c.propMesh); c.propMesh.geometry.dispose(); } }
function updateChunks(px, pz, budget) {
  const ccx = Math.floor(px / CH), ccz = Math.floor(pz / CH);
  for (const [k, c] of chunks) if (Math.abs(c.cx - ccx) > VIEW_R + 1 || Math.abs(c.cz - ccz) > VIEW_R + 1) { disposeChunk(c); chunks.delete(k); }
  const need = [];
  for (let dz = -VIEW_R; dz <= VIEW_R; dz++) for (let dx = -VIEW_R; dx <= VIEW_R; dx++) {
    const c = chunks.get(key(ccx + dx, ccz + dz));
    if (!c || c.dirty) need.push([dx * dx + dz * dz, ccx + dx, ccz + dz]);
  }
  need.sort((a, b) => a[0] - b[0]);
  for (let i = 0; i < Math.min(budget, need.length); i++) {
    const [, x, z] = need[i], k = key(x, z), old = chunks.get(k);
    if (old) disposeChunk(old);
    chunks.set(k, buildChunk(x, z));
  }
  return need.length;
}
function disposeObj(o) { scene.remove(o); o.traverse(n => { if (n.geometry && n.geometry !== chairGeo) n.geometry.dispose(); }); }
function reshapeWorld() { hCache.clear(); for (const c of chunks.values()) c.dirty = true; }
function nearbyObstacles(x, z) {
  const out = [], ccx = Math.floor(x / CH), ccz = Math.floor(z / CH);
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) { const c = chunks.get(key(ccx + dx, ccz + dz)); if (c) for (const o of c.obstacles) out.push(o); }
  return out;
}

// ───────────────────────────────── the gorp guy (cartoon toon-shaded rig)
const gradTex = new THREE.DataTexture(new Uint8Array([90, 160, 225, 255]), 4, 1, THREE.RedFormat); gradTex.minFilter = gradTex.magFilter = THREE.NearestFilter; gradTex.needsUpdate = true;
const mats = {};
const tm = (name, hex) => (mats[name] = new THREE.MeshToonMaterial({ color: hex, gradientMap: gradTex }));
['jacket', 'jacket2', 'pants', 'shoe', 'sole', 'bala', 'hat', 'frame', 'glove', 'pack', 'strap', 'mat'].forEach(n => tm(n, '#888'));
mats.strap.color.set('#1d1f22'); mats.mat.color.set('#e8742c');
tm('ski', '#79021D'); tm('white', '#f4f2ec'); tm('pole', '#c8ccd2');
mats.lens = new THREE.MeshPhongMaterial({ color: '#7b3cff', emissive: '#2a0f66', emissiveIntensity: 0.7, shininess: 120, specular: 0xffffff });
mats.lamp = new THREE.MeshBasicMaterial({ color: '#fff6d6' });
const outlineMat = new THREE.MeshBasicMaterial({ color: 0x1c1a20, side: THREE.BackSide });
outlineMat.onBeforeCompile = (s) => { s.vertexShader = s.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = position + normal * 0.016;'); };
function mesh(geo, mat, x = 0, y = 0, z = 0, outline = true) {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true;
  if (outline) { const o = new THREE.Mesh(geo, outlineMat); o.castShadow = false; m.add(o); }
  return m;
}
const grp = (x = 0, y = 0, z = 0) => { const g = new THREE.Group(); g.position.set(x, y, z); return g; };
const cap = (r, l, s = 14) => new THREE.CapsuleGeometry(r, l, 5, s);
const HIP = 0.74;
const G = {};
function buildGorp() {
  const root = grp(); const mover = grp(); root.add(mover);
  const hips = grp(0, HIP, 0); mover.add(hips);
  Object.assign(G, { root, mover, hips });
  const pelvis = mesh(new THREE.SphereGeometry(0.17, 16, 10), mats.pants, 0, 0.0); pelvis.scale.set(1.12, 0.72, 0.92); hips.add(pelvis);
  for (const side of [1, -1]) {
    const S = side > 0 ? 'L' : 'R';
    const thigh = grp(0.1 * side, -0.02, 0); hips.add(thigh);
    thigh.add(mesh(cap(0.1, 0.17), mats.pants, 0, -0.15));
    const knee = grp(0, -0.3, 0); thigh.add(knee);
    knee.add(mesh(new THREE.CylinderGeometry(0.1, 0.135, 0.3, 14), mats.pants, 0, -0.14));
    const foot = grp(0, -0.3, 0); knee.add(foot);
    const shoe = mesh(cap(0.085, 0.17, 12), mats.shoe, 0, -0.02, 0.06); shoe.rotation.x = Math.PI / 2; shoe.scale.set(1.12, 1, 0.82); foot.add(shoe);
    foot.add(mesh(new RoundedBoxGeometry(0.2, 0.055, 0.36, 2, 0.02), mats.sole, 0, -0.085, 0.06));
    const ski = grp(0, -0.12, 0.06); foot.add(ski);
    ski.add(mesh(new RoundedBoxGeometry(0.11, 0.03, 1.6, 2, 0.012), mats.ski, 0, 0, 0.1));
    const tip = mesh(new RoundedBoxGeometry(0.11, 0.03, 0.26, 2, 0.012), mats.ski, 0, 0.05, 0.98); tip.rotation.x = -0.5; ski.add(tip);
    ski.visible = false;
    G['thigh' + S] = thigh; G['knee' + S] = knee; G['foot' + S] = foot; G['ski' + S] = ski;
  }
  const spine = grp(0, 0.05, 0); hips.add(spine); G.spine = spine;
  G.torsoShell = mesh(cap(0.205, 0.2), mats.jacket, 0, 0.28); G.torsoShell.scale.set(1, 1, 0.86); spine.add(G.torsoShell);
  G.torsoPuff = grp(0, 0.28, 0); spine.add(G.torsoPuff);
  const puffCore = mesh(cap(0.22, 0.2), mats.jacket, 0, 0, 0); puffCore.scale.set(1.05, 1, 0.9); G.torsoPuff.add(puffCore);
  for (const y of [-0.15, -0.04, 0.07, 0.18]) { const ring = mesh(new THREE.TorusGeometry(0.215 - Math.abs(y) * 0.15, 0.05, 8, 20), mats.jacket, 0, y, 0, false); ring.rotation.x = Math.PI / 2; ring.scale.set(1.05, 0.9, 1); G.torsoPuff.add(ring); }
  spine.add(mesh(new THREE.BoxGeometry(0.018, 0.38, 0.02), mats.jacket2, 0, 0.3, 0.178, false));
  const pocket = mesh(new RoundedBoxGeometry(0.1, 0.08, 0.03, 2, 0.01), mats.jacket2, 0.09, 0.42, 0.158, false); pocket.rotation.y = 0.25; spine.add(pocket);
  const collar = mesh(new THREE.TorusGeometry(0.13, 0.06, 8, 18), mats.jacket, 0, 0.58, 0); collar.rotation.x = Math.PI / 2; spine.add(collar);
  // race bib
  const bibCanvas = document.createElement('canvas'); bibCanvas.width = 128; bibCanvas.height = 96;
  const bc = bibCanvas.getContext('2d'); bc.fillStyle = '#fff'; bc.fillRect(0, 0, 128, 96); bc.fillStyle = '#79021D'; bc.fillRect(0, 0, 128, 22);
  bc.fillStyle = '#fff'; bc.font = 'bold 16px sans-serif'; bc.textAlign = 'center'; bc.fillText('XLC', 64, 17); bc.fillStyle = '#111'; bc.font = 'bold 50px sans-serif'; bc.fillText('042', 64, 78);
  const bibTex = new THREE.CanvasTexture(bibCanvas); bibTex.colorSpace = THREE.SRGBColorSpace;
  G.bib = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.15), new THREE.MeshToonMaterial({ map: bibTex, gradientMap: gradTex })); G.bib.position.set(0, 0.25, 0.19); G.bib.rotation.x = -0.12; spine.add(G.bib);
  // backpack + roll mat + skis carried on the pack
  G.pack = grp(0, 0.3, -0.22); spine.add(G.pack);
  G.pack.add(mesh(new RoundedBoxGeometry(0.34, 0.42, 0.2, 3, 0.07), mats.pack));
  G.pack.add(mesh(new RoundedBoxGeometry(0.3, 0.12, 0.06, 2, 0.02), mats.strap, 0, -0.06, -0.11, false));
  const roll = mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.4, 12), mats.mat, 0, 0.27, 0); roll.rotation.z = Math.PI / 2; G.pack.add(roll); G.roll = roll;
  G.packSkis = grp(0, 0.1, -0.12); G.pack.add(G.packSkis);
  for (const s of [1, -1]) { const k = mesh(new RoundedBoxGeometry(0.09, 1.5, 0.025, 2, 0.01), mats.ski, 0.13 * s, 0.1, 0); k.rotation.z = -0.12 * s; G.packSkis.add(k); }
  G.packSkis.visible = false;
  for (const s of [1, -1]) { const st = mesh(new THREE.BoxGeometry(0.05, 0.4, 0.03), mats.strap, 0.1 * s, 0.33, 0.175, false); st.rotation.x = -0.12; spine.add(st); }
  // big cartoon head
  const head = grp(0, 0.8, 0.0); spine.add(head); G.head = head;
  const skull = mesh(new THREE.SphereGeometry(0.235, 24, 18), mats.bala); skull.scale.set(1, 1.02, 0.98); head.add(skull);
  const hood = mesh(new THREE.SphereGeometry(0.265, 22, 14, Math.PI / 2 + 0.95, Math.PI * 2 - 1.9, 0, Math.PI * 0.78), mats.jacket, 0, 0.0, -0.01);
  hood.material = mats.jacket; hood.children[0].material = outlineMat; head.add(hood); G.hood = hood;
  const hoodInner = new THREE.Mesh(hood.geometry, mats.jacket2); hoodInner.scale.setScalar(0.985); hoodInner.material = mats.jacket2.clone(); hoodInner.material.side = THREE.BackSide; hood.add(hoodInner);
  // goggles: big glossy wraparound lens + strap + highlight
  G.lens = mesh(new THREE.SphereGeometry(0.248, 24, 8, Math.PI / 2 - 1.05 + Math.PI, 2.1, Math.PI * 0.33, Math.PI * 0.24), mats.lens, 0, 0.01, 0);
  G.lens.rotation.y = Math.PI; head.add(G.lens);
  const strap = mesh(new THREE.TorusGeometry(0.238, 0.022, 6, 28), mats.strap, 0, 0.05, 0, false); strap.rotation.x = Math.PI / 2; head.add(strap);
  G.frame = mesh(new THREE.TorusGeometry(0.247, 0.012, 6, 28, 2.1), mats.frame, 0, 0.115, 0, false); G.frame.rotation.set(Math.PI / 2, 0, Math.PI / 2 - 1.05); head.add(G.frame);
  const shine = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 })); shine.scale.set(2.4, 0.6, 0.4); shine.position.set(-0.08, 0.1, 0.225); shine.rotation.z = 0.25; head.add(shine);
  const gaiter = mesh(new THREE.TorusGeometry(0.15, 0.06, 8, 18), mats.bala, 0, -0.2, 0.01); gaiter.rotation.x = Math.PI / 2; head.add(gaiter);
  // hats
  G.hats = {};
  const bucket = grp(0, 0.13, 0);
  bucket.add(mesh(new THREE.CylinderGeometry(0.205, 0.245, 0.17, 20), mats.hat, 0, 0.06));
  const brimMat = mats.hat.clone(); brimMat.side = THREE.DoubleSide; G.brimMat = brimMat;
  bucket.add(mesh(new THREE.CylinderGeometry(0.25, 0.43, 0.11, 24, 1, true), brimMat, 0, -0.06));
  const cord = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([V3(-0.27, -0.06, 0.04), V3(-0.18, -0.3, 0.12), V3(0, -0.42, 0.16), V3(0.18, -0.3, 0.12), V3(0.27, -0.06, 0.04)]), 20, 0.007, 4), mats.strap); bucket.add(cord);
  const toggle = mesh(new THREE.SphereGeometry(0.02, 6, 4), mats.frame, 0, -0.42, 0.16, false); bucket.add(toggle);
  G.flap = mesh(new THREE.CylinderGeometry(0.25, 0.33, 0.3, 20, 1, true, Math.PI - 1.45, 2.9), brimMat, 0, -0.24, 0); bucket.add(G.flap);
  G.hats.bucket = bucket;
  const capHat = grp(0, 0.04, 0);
  capHat.add(mesh(new THREE.SphereGeometry(0.245, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), mats.hat));
  const brim = mesh(new RoundedBoxGeometry(0.3, 0.03, 0.22, 2, 0.012), mats.hat, 0, 0.03, 0.27); brim.rotation.x = 0.12; capHat.add(brim);
  capHat.add(mesh(new THREE.SphereGeometry(0.03, 8, 6), mats.hat, 0, 0.245, 0, false));
  G.hats.cap = capHat;
  const beanie = grp(0, 0.05, 0);
  const bt = mesh(new THREE.SphereGeometry(0.252, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), mats.hat); bt.scale.set(1, 1.1, 1); beanie.add(bt);
  const cuff = mesh(new THREE.TorusGeometry(0.245, 0.045, 8, 24), mats.hat, 0, -0.03, 0); cuff.rotation.x = Math.PI / 2; beanie.add(cuff);
  G.hats.beanie = beanie;
  const helmet = grp(0, 0.03, 0);
  helmet.add(mesh(new THREE.SphereGeometry(0.27, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.53), mats.hat));
  helmet.add(mesh(new RoundedBoxGeometry(0.05, 0.03, 0.4, 2, 0.01), mats.white, 0, 0.27, -0.02, false));
  G.hats.helmet = helmet;
  for (const h of Object.values(G.hats)) head.add(h);
  // headlamp
  G.lamp = grp(0, 0.15, 0.245); head.add(G.lamp);
  G.lamp.add(mesh(new RoundedBoxGeometry(0.11, 0.065, 0.06, 2, 0.015), mats.white));
  G.lamp.add(mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.02, 10), mats.lamp, 0, 0, 0.032, false)); G.lamp.children[1].rotation.x = Math.PI / 2;
  G.spot = new THREE.SpotLight(0xfff1cc, 0, 30, 0.6, 0.6, 1.1); G.spot.position.set(0, 0, 0.05); G.spot.target.position.set(0, -1.8, 6); G.lamp.add(G.spot, G.spot.target);
  // arms with big mitts
  for (const side of [1, -1]) {
    const S = side > 0 ? 'L' : 'R';
    const sh = grp(0.24 * side, 0.44, 0); spine.add(sh);
    const ua = mesh(cap(0.075, 0.15), mats.jacket, 0, -0.13); sh.add(ua);
    const el = grp(0, -0.27, 0); sh.add(el);
    el.add(mesh(cap(0.07, 0.13), mats.jacket, 0, -0.11));
    const cuffR = mesh(new THREE.TorusGeometry(0.06, 0.022, 6, 12), mats.jacket2, 0, -0.2, 0, false); cuffR.rotation.x = Math.PI / 2; el.add(cuffR);
    const hand = mesh(new THREE.SphereGeometry(0.085, 14, 10), mats.glove, 0, -0.27, 0.01); hand.scale.set(1, 1.1, 0.85); el.add(hand);
    const thumb = mesh(new THREE.SphereGeometry(0.035, 8, 6), mats.glove, 0.06 * side * -1, -0.24, 0.05, false); el.add(thumb);
    const pole = grp(0, -0.27, 0); el.add(pole); pole.add(mesh(new THREE.CylinderGeometry(0.012, 0.012, 1.15, 5), mats.pole, 0, -0.5, 0, false)); pole.add(mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.012, 8), mats.strap, 0, -0.98, 0, false)); pole.rotation.x = 0.45; pole.visible = false;
    G['sh' + S] = sh; G['el' + S] = el; G['pole' + S] = pole; G['ua' + S] = ua;
  }
  G.mug = grp(0, -0.3, 0.07); G.elR.add(G.mug);
  G.mug.add(mesh(new THREE.CylinderGeometry(0.05, 0.045, 0.11, 12), mats.white)); G.mug.add(mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.012, 10), mats.jacket2, 0, 0.05, 0, false));
  G.mug.visible = false;
  scene.add(root);
}
buildGorp();

// outfits
const OUTFITS = [
  { name: 'petzl cap', jacket: '#a8987a', jacket2: '#5b5240', pants: '#c3b088', shoe: '#7a705e', sole: '#e0662f', bala: '#f2f0ea', hat: '#a39374', lens: '#8a4dff', lensE: '#3a12a0', frame: '#efe4cc', glove: '#4a4a42', pack: '#7a7058', hatType: 'cap', lamp: true, puffer: false, flap: false },
  { name: 'arc shell / pleats', jacket: '#34302a', jacket2: '#151412', pants: '#d4cfa6', shoe: '#6a6f74', sole: '#d8954f', bala: '#2a2825', hat: '#474749', lens: '#f2f2f2', lensE: '#444444', frame: '#ffffff', glove: '#1f1f1f', pack: '#45453f', hatType: 'beanie', lamp: false, puffer: false, flap: false },
  { name: 'leopard crocs', jacket: '#a19c78', jacket2: '#6b684f', pants: '#ab9f80', shoe: '#e0b450', sole: '#4b3a24', bala: '#5d5a50', hat: '#8f8b6f', lens: '#ff6fb1', lensE: '#7a1546', frame: '#f5ecda', glove: '#6a6856', pack: '#857e62', hatType: 'bucket', lamp: false, puffer: false, flap: true },
  { name: 'hex buff / storm hood', jacket: '#2e3035', jacket2: '#e0602f', pants: '#393a3e', shoe: '#4a4c50', sole: '#f06a33', bala: '#9b7c58', hat: '#3a3633', lens: '#ff4a3a', lensE: '#7a1000', frame: '#222222', glove: '#222', pack: '#3b3c40', hatType: 'bucket', lamp: false, puffer: false, flap: false },
  { name: 'black puffer expedition', jacket: '#24262a', jacket2: '#0d0d0f', pants: '#2b2c30', shoe: '#36373b', sole: '#aab0b6', bala: '#1f1f22', hat: '#27282c', lens: '#3cf5d0', lensE: '#0c6e7a', frame: '#1a1a1a', glove: '#1a1a1a', pack: '#5d6c35', hatType: 'bucket', lamp: false, puffer: true, flap: false },
  { name: 'desert drifter', jacket: '#e3d3ad', jacket2: '#a88e61', pants: '#cbb386', shoe: '#ece1cb', sole: '#8a6642', bala: '#f4ecdb', hat: '#d8c294', lens: '#ffb02e', lensE: '#7a4a00', frame: '#6b583c', glove: '#c6b086', pack: '#a8865c', hatType: 'bucket', lamp: false, puffer: false, flap: true },
  { name: 'canopy olive', jacket: '#5a6a3e', jacket2: '#2f3a20', pants: '#7a7052', shoe: '#4a473c', sole: '#d6bd62', bala: '#b3af95', hat: '#66714a', lens: '#46d1ff', lensE: '#0a4a6a', frame: '#2b2b2b', glove: '#3a4030', pack: '#454b33', hatType: 'bucket', lamp: false, puffer: false, flap: true },
  { name: 'tangerine piste', jacket: '#f07224', jacket2: '#202020', pants: '#f4f4ef', shoe: '#2c2c2c', sole: '#2c2c2c', bala: '#222222', hat: '#f6f6f2', lens: '#9cff5a', lensE: '#2a6a00', frame: '#1c1c1c', glove: '#1c1c1c', pack: '#2c2c2c', hatType: 'helmet', lamp: false, puffer: true, flap: false },
  { name: 'oxblood alpine', jacket: '#8a0a26', jacket2: '#3a0010', pants: '#333333', shoe: '#3a3a3a', sole: '#dedede', bala: '#f4f2ec', hat: '#ece7da', lens: '#a777ff', lensE: '#3a1a8a', frame: '#f6f6f6', glove: '#2a2a2a', pack: '#454545', hatType: 'beanie', lamp: true, puffer: true, flap: false },
  { name: 'glacier blue', jacket: '#6fa8d6', jacket2: '#1d3c5a', pants: '#2c3440', shoe: '#e8e8e8', sole: '#3a8fd8', bala: '#f2f4f8', hat: '#1d3c5a', lens: '#ffd23a', lensE: '#7a5a00', frame: '#ffffff', glove: '#1d3c5a', pack: '#e0e4ea', hatType: 'beanie', lamp: false, puffer: true, flap: false },
];
const RACE_KIT = { name: 'race kit', jacket: '#8a0a26', jacket2: '#ffffff', pants: '#222224', shoe: '#f6f6f2', sole: '#ff5a1f', bala: '#f2f0ea', hat: '#f8f6f0', lens: '#ff6b2c', lensE: '#7a2a00', frame: '#ffffff', glove: '#222', pack: '#333', hatType: 'cap', lamp: false, puffer: false, flap: false, bib: true, nopack: true };
const SKI_FITS = [7, 9, 8];
const BIOME_FITS = { snow: [4, 7, 8, 9, 0], desert: [5, 2, 3], jungle: [6, 2, 3], forest: [0, 1, 3, 6, 8] };
let fit = null;
function setOutfit(o) {
  fit = o;
  for (const k of ['jacket', 'jacket2', 'pants', 'shoe', 'sole', 'bala', 'hat', 'frame', 'glove', 'pack']) mats[k].color.set(o[k]);
  G.brimMat.color.set(o.hat);
  mats.lens.color.set(o.lens); mats.lens.emissive.set(o.lensE);
  for (const [k, h] of Object.entries(G.hats)) h.visible = k === o.hatType;
  G.flap.visible = !!o.flap; G.hood.visible = o.hatType !== 'helmet';
  G.torsoShell.visible = !o.puffer; G.torsoPuff.visible = !!o.puffer;
  const as = o.puffer ? 1.22 : 1; G.uaL.scale.set(as, 1, as); G.uaR.scale.set(as, 1, as);
  G.bib.visible = !!o.bib; G.pack.visible = !o.nopack;
  ui.fit.textContent = 'fit: ' + o.name;
}
function randomFit(biome) { const pool = BIOME_FITS[biome === 'forest' && SEAS.idx === 3 ? 'snow' : biome] || [0]; let o; do { o = OUTFITS[pick(pool)]; } while (o === fit && pool.length > 1); return o; }
function showSkis(on) { G.skiL.visible = G.skiR.visible = G.poleL.visible = G.poleR.visible = on; }

// paraglider wing (lives on the root so it doesn't tumble with his body)
function buildGlider() {
  const wing = grp(0, 0, 0); const R = 3.3, N = 11, cols = ['#79021D', '#f4f2ec', '#e8742c', '#f4f2ec'];
  const cellMats = cols.map(c => new THREE.MeshToonMaterial({ color: c, gradientMap: gradTex }));
  const pts = [];
  for (let i = 0; i < N; i++) {
    const th = (i / (N - 1) - 0.5) * 2.1, x = R * Math.sin(th), y = 1.5 + R * Math.cos(th), chord = 1.45 - Math.abs(th) * 0.35;
    const cell = mesh(new RoundedBoxGeometry(R * 2.1 / N * 1.04, 0.24 - Math.abs(th) * 0.05, chord, 2, 0.08), cellMats[i % cols.length], x, y, 0.25);
    cell.rotation.z = -th; wing.add(cell);
    for (const zz of [0.2, -0.2]) pts.push(x * 0.97, y - 0.12, 0.25 + zz * chord, x < 0 ? -0.2 : 0.2, 1.25, 0.05);
  }
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  wing.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x2a2a30, transparent: true, opacity: 0.6 })));
  wing.visible = false; G.root.add(wing); G.wing = wing;
}
buildGlider();

// the trail dog: follows him everywhere, sits when he stops, waits at the bottom of ski runs
const DOG_Y = 0.44;
const dog = (() => {
  // salt-and-pepper German Schnauzer: speckled grey coat, silver beard, brows and leg furnishings
  const speck = (base, n, cols) => { const S = 128, c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d'); x.fillStyle = base; x.fillRect(0, 0, S, S); for (let i = 0; i < n; i++) { x.globalAlpha = 0.35 + Math.random() * 0.4; x.fillStyle = cols[i % cols.length]; x.fillRect(Math.random() * S, Math.random() * S, 1, 1 + Math.random() * 2.5); } const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(2, 2); return t; };
  const coat = tm('dogFur', '#ffffff'); coat.map = speck('#74777b', 2600, ['#34363a', '#4a4c50', '#b4b7ba', '#9a9da1']);
  const silver = tm('dogSilver', '#ffffff'); silver.map = speck('#cfccc4', 1200, ['#ebe8e0', '#acaaa3']);
  const dark = tm('dogDark', '#1e1e22'), band = tm('dogBand', '#79021D');
  const root = grp(), body = grp(0, DOG_Y, 0); root.add(body);
  const torso = mesh(cap(0.125, 0.3, 12), coat); torso.rotation.x = Math.PI / 2; torso.scale.set(1.05, 1, 1.15); body.add(torso);
  const chest = mesh(new THREE.SphereGeometry(0.115, 12, 8), silver, 0, -0.05, 0.17); chest.scale.set(0.85, 1.05, 0.7); body.add(chest);
  const neck = mesh(cap(0.075, 0.12, 10), coat, 0, 0.1, 0.22); neck.rotation.x = -0.6; body.add(neck);
  const head = grp(0, 0.21, 0.3); body.add(head);
  const skull = mesh(new THREE.SphereGeometry(0.115, 16, 12), coat); skull.scale.set(0.85, 0.92, 1.05); head.add(skull);
  const muzzle = mesh(cap(0.07, 0.15, 10), coat, 0, -0.02, 0.14); muzzle.rotation.x = Math.PI / 2; muzzle.scale.set(0.95, 1, 0.95); head.add(muzzle);
  const beard = mesh(new THREE.ConeGeometry(0.08, 0.18, 8), silver, 0, -0.105, 0.16); beard.rotation.x = Math.PI + 0.25; beard.scale.set(1, 1, 0.8); head.add(beard);
  head.add(mesh(new THREE.SphereGeometry(0.07, 10, 8), silver, 0, -0.05, 0.19));
  head.add(mesh(new THREE.SphereGeometry(0.032, 8, 6), dark, 0, 0.0, 0.255, false));
  for (const sd of [1, -1]) {
    head.add(mesh(new THREE.SphereGeometry(0.019, 8, 6), dark, 0.045 * sd, 0.035, 0.085, false));
    const brow = mesh(new THREE.BoxGeometry(0.055, 0.024, 0.075), silver, 0.047 * sd, 0.068, 0.1); brow.rotation.set(-0.45, 0, -0.3 * sd); head.add(brow);
    const ear = mesh(new THREE.ConeGeometry(0.045, 0.09, 3), coat, 0.068 * sd, 0.09, 0.02); ear.rotation.set(2.1, 0, -0.35 * sd); ear.scale.set(1, 1, 0.35); head.add(ear);
  }
  const bandana = mesh(new THREE.ConeGeometry(0.1, 0.13, 3), band, 0, 0.02, 0.27); bandana.rotation.x = Math.PI - 0.5; bandana.rotation.y = Math.PI / 6; body.add(bandana);
  const legs = [];
  for (const [x, z] of [[0.075, 0.17], [-0.075, 0.17], [0.075, -0.17], [-0.075, -0.17]]) {
    const l = grp(x, -0.04, z); l.add(mesh(cap(0.038, 0.16, 8), coat, 0, -0.1, 0));
    const furn = mesh(cap(0.044, 0.07, 8), silver, 0, -0.27, 0.005); l.add(furn); body.add(l); legs.push(l);
  }
  const tail = grp(0, 0.08, -0.28); body.add(tail); tail.add(mesh(cap(0.028, 0.035, 6), coat, 0, 0.035, 0)); tail.rotation.x = -0.4;
  root.traverse(o => { if (o.isMesh) o.castShadow = true; }); root.scale.setScalar(1.25);
  scene.add(root);
  return { root, body, head, legs, tail, x: 0, z: 0, y: 0, h: 0, v: 0, ph: 0, hidden: true, sit: 0, hop: 0 };
})();

// ───────────────────────────────── poofs + world decorations
const poofGeo = new THREE.IcosahedronGeometry(0.22, 0);
const poofs = [];
function poof(pos, n = 18, color = 0xffffff) {
  for (let i = 0; i < n; i++) {
    const m = new THREE.Mesh(poofGeo, new THREE.MeshLambertMaterial({ color, transparent: true, opacity: 0.9 }));
    m.position.set(pos.x + rand(-0.4, 0.4), pos.y + rand(0.2, 1.6), pos.z + rand(-0.4, 0.4));
    m.userData = { v: V3(rand(-1.8, 1.8), rand(0.5, 2.5), rand(-1.8, 1.8)), life: 0, max: rand(0.6, 1.1), s: rand(0.6, 1.4) };
    scene.add(m); poofs.push(m);
  }
}
function updatePoofs(dt) {
  for (let i = poofs.length - 1; i >= 0; i--) {
    const m = poofs[i], u = m.userData; u.life += dt; const t = u.life / u.max;
    m.position.addScaledVector(u.v, dt); u.v.multiplyScalar(1 - dt * 2.5); m.scale.setScalar(u.s * (0.6 + t * 1.6)); m.material.opacity = 0.9 * (1 - t);
    if (t >= 1) { scene.remove(m); m.material.dispose(); poofs.splice(i, 1); }
  }
}
const decor = [];
function addDecor(obj) { scene.add(obj); decor.push(obj); while (decor.length > 10) { const d = decor.shift(); scene.remove(d); } }
const lm = (hex, extra = {}) => new THREE.MeshLambertMaterial({ color: hex, ...extra });
const cylM = (rt, rb, h, seg, m, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), m); o.position.set(x, y, z); o.castShadow = true; return o; };
function makeFlag(x, y, z, color = 0x79021D) {
  const g = grp(x, y, z);
  g.add(cylM(0.03, 0.03, 2.2, 5, lm(0xc8ccd2), 0, 1.1));
  const shape = new THREE.Shape(); shape.moveTo(0, 0); shape.lineTo(0.95, -0.28); shape.lineTo(0, -0.56);
  const f = new THREE.Mesh(new THREE.ShapeGeometry(shape), lm(color, { side: THREE.DoubleSide })); f.position.set(0.03, 2.15, 0); f.castShadow = true; g.add(f);
  g.userData.flag = f; return g;
}
function textTex(lines, bg = '#79021D', w = 512, h = 128) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d');
  x.fillStyle = bg; x.fillRect(0, 0, w, h); x.fillStyle = '#fff'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = '800 54px -apple-system, Helvetica, Arial, sans-serif'; x.fillText(lines[0], w / 2, lines[1] ? h * 0.38 : h / 2);
  if (lines[1]) { x.font = '500 26px ui-monospace, Menlo, monospace'; x.globalAlpha = 0.85; x.fillText(lines[1], w / 2, h * 0.76); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function makeArch(x, y, z, yaw, lines, bg) {
  const g = grp(x, y, z); g.rotation.y = yaw;
  for (const s of [1, -1]) g.add(cylM(0.12, 0.14, 4.4, 6, lm(0x1d1f22), 4.2 * s, 2.2));
  const bm = new THREE.MeshBasicMaterial({ map: textTex(lines, bg), toneMapped: false });
  for (const ry of [0, Math.PI]) { const b = new THREE.Mesh(new THREE.PlaneGeometry(8.6, 1.5), bm); b.position.y = 4.0; b.rotation.y = ry; g.add(b); }
  return g;
}
function makePost(x, y, z, yaw, label) {
  const g = grp(x, y, z); g.rotation.y = yaw;
  g.add(cylM(0.06, 0.07, 1.4, 5, lm(0xf4f2ec), 0, 0.7));
  const pm = new THREE.MeshBasicMaterial({ map: textTex([label], '#1b1b1d', 256, 100), toneMapped: false });
  for (const ry of [0, Math.PI]) { const p = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.36), pm); p.position.y = 1.45; p.rotation.y = ry; g.add(p); }
  return g;
}
function makeMarker(x, y, z, color) { // piste edge pole
  const g = grp(x, y, z);
  for (let i = 0; i < 4; i++) g.add(cylM(0.05, 0.05, 0.4, 6, lm(i % 2 ? 0x1d1f22 : color), 0, 0.2 + i * 0.4));
  return g;
}
// campfire for night coffee
function makeFire() {
  const g = grp();
  for (const r of [0, 1.2, 2.4]) { const l = cylM(0.07, 0.08, 0.8, 6, lm(0x6b4a32), 0, 0.08, 0); l.rotation.set(Math.PI / 2, r, 0); g.add(l); }
  for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; const s = new THREE.Mesh(new THREE.DodecahedronGeometry(0.1, 0), lm(0x7d7f78)); s.position.set(Math.sin(a) * 0.45, 0.05, Math.cos(a) * 0.45); g.add(s); }
  const flames = grp(); g.add(flames); g.userData.flames = flames;
  [[0xffb02e, 0.22, 0.6], [0xff6a1f, 0.16, 0.45], [0xfff0a0, 0.1, 0.32]].forEach(([c, r, h]) => { const f = new THREE.Mesh(new THREE.ConeGeometry(r, h, 6), new THREE.MeshBasicMaterial({ color: c })); f.position.y = 0.1 + h / 2; flames.add(f); });
  const light = new THREE.PointLight(0xff8a3a, 0, 14, 1.4); light.position.y = 0.6; g.add(light); g.userData.light = light;
  return g;
}
let fire = null;

// clouds + birds
const cloudMat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, transparent: true, opacity: 0.95 });
cloudMat.onBeforeCompile = (sh) => seeThrough(sh, 22, true);
const clouds = [];
for (let i = 0; i < 16; i++) {
  const parts = []; const n = 4 + (Math.random() * 4 | 0);
  for (let k = 0; k < n; k++) { const g = new THREE.IcosahedronGeometry(rand(5, 10), 0); g.translate(k * rand(5, 8) - n * 3, rand(-1, 3), rand(-4, 4)); g.scale(1, 0.6, 1); parts.push(g); }
  const m = new THREE.Mesh(mergeGeometries(parts), cloudMat); m.userData.h = rand(70, 115); clouds.push(m); scene.add(m);
}
const birds = [];
{
  const wing = new THREE.BufferGeometry(); wing.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.15, 0, 0, -0.15, 0.9, 0, -0.05], 3)); wing.computeVertexNormals();
  const bm = new THREE.MeshBasicMaterial({ color: 0x2b2b33, side: THREE.DoubleSide });
  for (let i = 0; i < 9; i++) {
    const b = grp(); const body = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.6, 4), bm); body.rotation.x = Math.PI / 2; b.add(body);
    const wl = new THREE.Mesh(wing, bm), wr = new THREE.Mesh(wing, bm); wr.scale.x = -1; b.add(wl, wr); b.userData = { wl, wr, off: V3(rand(-6, 6), rand(-2, 2), rand(-6, 6)), ph: rand(0, 6) };
    birds.push(b); scene.add(b);
  }
}
const flock = { a: 0, r: 40, c: V3() };

// footprints + ski tracks
const printGeo = new THREE.PlaneGeometry(0.17, 0.3); printGeo.rotateX(-Math.PI / 2);
const printTex = (() => { // soft boot print: sole + heel, blurred edges, lug marks
  const c = document.createElement('canvas'); c.width = 32; c.height = 64; const x = c.getContext('2d');
  x.fillStyle = '#000'; x.fillRect(0, 0, 32, 64); x.filter = 'blur(2px)'; x.fillStyle = '#fff';
  x.beginPath(); x.ellipse(16, 20, 11, 16, 0, 0, Math.PI * 2); x.fill(); x.beginPath(); x.ellipse(16, 48, 9, 10, 0, 0, Math.PI * 2); x.fill();
  x.filter = 'none'; x.fillStyle = '#9a9a9a'; for (let i = 0; i < 4; i++) x.fillRect(8, 10 + i * 6, 16, 2);
  const t = new THREE.CanvasTexture(c); return t;
})();
const prints = new THREE.InstancedMesh(printGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, alphaMap: printTex, transparent: true, opacity: 0.45, depthWrite: false }), 260);
prints.instanceMatrix.setUsage(THREE.DynamicDrawUsage); prints.count = 260; prints.frustumCulled = false; scene.add(prints);
{ const z = new THREE.Matrix4().makeScale(0, 0, 0); for (let i = 0; i < 260; i++) { prints.setMatrixAt(i, z); prints.setColorAt(i, new THREE.Color(0x000000)); } }
let printHead = 0;
const _pm = new THREE.Matrix4(), _pq = new THREE.Quaternion();
function stampPrint(x, z, yaw, color) {
  _pq.setFromAxisAngle(V3(0, 1, 0), yaw); _pm.compose(V3(x, groundAt(x, z) + 0.03, z), _pq, V3(1, 1, 1));
  prints.setMatrixAt(printHead, _pm); prints.setColorAt(printHead, _t1.set(color)); printHead = (printHead + 1) % 260;
  prints.instanceMatrix.needsUpdate = true; prints.instanceColor.needsUpdate = true;
}
const TRACK_N = 700;
const trackPos = new Float32Array(TRACK_N * 18);
const trackGeo = new THREE.BufferGeometry(); trackGeo.setAttribute('position', new THREE.BufferAttribute(trackPos, 3));
const track = new THREE.Mesh(trackGeo, new THREE.MeshBasicMaterial({ color: 0xa9bed8, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
track.frustumCulled = false; scene.add(track);
const trackS = { head: 0, last: null };
function trackPush(x, z, yaw) {
  const nx = Math.cos(yaw) * 0.32, nz = -Math.sin(yaw) * 0.32, y = groundAt(x, z) + 0.035;
  const cur = [x + nx, y, z + nz, x - nx, y, z - nz];
  if (trackS.last) {
    const [ax, ay, az, bx, by, bz] = trackS.last, [cx2, cy, cz, dx2, dy, dz] = cur, o = trackS.head * 18;
    trackPos.set([ax, ay, az, bx, by, bz, cx2, cy, cz, bx, by, bz, dx2, dy, dz, cx2, cy, cz], o);
    trackS.head = (trackS.head + 1) % TRACK_N; trackGeo.attributes.position.needsUpdate = true;
  }
  trackS.last = cur;
}

// ───────────────────────────────── UI
const $ = (id) => document.getElementById(id);
const ui = { status: $('status'), biome: $('chip-biome'), time: $('chip-time'), fit: $('chip-fit'), dist: $('st-dist'), vert: $('st-vert'), ski: $('st-ski'), air: $('st-air'), route: $('route'), rName: $('r-name'), rMeta: $('r-meta'), rKm: $('r-km'), rTotal: $('r-total'), rTime: $('r-time'), rSpeed: $('r-speed'), rLine: $('r-line'), rFill: $('r-fill'), rDone: $('r-done'), rDot: $('r-dot'), flash: $('flash') };
let statusText = '';
function say(t) { if (t !== statusText) { statusText = t; ui.status.textContent = t; } }
const stats = { dist: 0, vert: 0, ski: 0, air: 0 };

// ───────────────────────────────── time of day
const DAY_LEN = 600;
// seasons turn every two in-world days (the change happens overnight); it starts in the real-world season
const SEASONS = ['spring', 'summer', 'autumn', 'winter'], SEASON_TARGET = { spring: [0, 0, 1], summer: [0, 0, 0], autumn: [1, 0, 0], winter: [0, 1, 0] };
const SEAS = { idx: (() => { const q = new URLSearchParams(location.search).get('season'); if (SEASONS.includes(q)) return SEASONS.indexOf(q); const m = new Date().getMonth(); return m < 2 || m === 11 ? 3 : m < 5 ? 0 : m < 8 ? 1 : 2; })(), day: 0 };
function newDay() {
  SEAS.day++;
  if (SEAS.day % 2 === 0) { SEAS.idx = (SEAS.idx + 1) % 4; const sn = SEASONS[SEAS.idx]; $('chip-season').textContent = sn; setTimeout(() => say({ spring: 'spring! everything\'s blooming', summer: 'summer. long days, warm trails', autumn: 'autumn. the trees went orange overnight', winter: 'woke up to the first snow of winter' }[sn]), 9000); }
} let dayT = 0.3, nightF = 0;
const isNight = () => nightF > 0.5;
$('chip-season').textContent = SEASONS[SEAS.idx]; { const tg = SEASON_TARGET[SEASONS[SEAS.idx]]; SEASON_U.value.set(tg[0], tg[1], tg[2], 0); }
const SKY = {
  day: { top: C('#6eaee2'), hor: C('#f5ddd6'), bot: C('#d6e3ea'), fog: C('#d3e3ec') },
  dusk: { top: C('#4b5aa6'), hor: C('#ff9d7a'), bot: C('#e8a88c'), fog: C('#e3a88f') },
  night: { top: C('#060a22'), hor: C('#24346c'), bot: C('#18224a'), fog: C('#1a244e') },
};
const _snowFog = new THREE.Color('#e4ecf6'), _snowBounce = new THREE.Color('#aebfd6'), _c1 = new THREE.Color(), _sunDir = V3(), _sd = V3(); let auroraYaw = Math.PI;
function updateSky(dt, px, py, pz, snowAmt) {
  if (REAL) dayT = engineDayT(REAL.startMs + RL.t * 1000, REAL.lat0, REAL.lon0);
  else { const nd = dayT + dt * FLOW.timeK / DAY_LEN; if (nd >= 1) newDay(); dayT = nd % 1; }
  { const tg = SEASON_TARGET[SEASONS[SEAS.idx]], k = 1 - Math.exp(-dt * FLOW.timeK * 0.05); SEASON_U.value.x += (tg[0] - SEASON_U.value.x) * k; SEASON_U.value.y += (tg[1] - SEASON_U.value.y) * k; SEASON_U.value.z += (tg[2] - SEASON_U.value.z) * k; }
  const a = dayT * Math.PI * 2 - Math.PI / 2;
  const e = Math.sin(a) + 0.62;
  nightF = sstep(0.12, -0.12, e);
  const duskF = Math.max(0, 1 - Math.abs(e - 0.12) / 0.32) * (1 - nightF);
  const mix = (k) => _c1.copy(SKY.day[k]).lerp(SKY.dusk[k], duskF).lerp(SKY.night[k], nightF);
  skyMat.uniforms.top.value.copy(mix('top')); skyMat.uniforms.hor.value.copy(mix('hor')); skyMat.uniforms.bot.value.copy(mix('bot'));
  scene.fog.color.copy(mix('fog')).lerp(_snowFog, snowAmt * 0.3 * (1 - nightF));
  _sunDir.set(Math.cos(a) * 0.85, Math.max(0.12, Math.sin(a) * 0.5 + 0.5), 0.45).normalize();
  if (nightF > 0.5) _sunDir.set(-Math.cos(a) * 0.6, 0.75, -0.35).normalize();
  sun.position.set(px + _sunDir.x * 120, py + _sunDir.y * 120, pz + _sunDir.z * 120); sun.target.position.set(px, py, pz);
  sun.intensity = lerp(lerp(1.9, 1.2, duskF), 0.85, nightF);
  sun.color.set(0xfff1dc).lerp(_c1.set(0xffb07a), duskF).lerp(_c1.set(0x9fb4ff), nightF);
  hemi.intensity = lerp(0.95, 0.55, nightF); hemi.color.set(0xdfefff).lerp(_c1.set(0x5a6aa8), nightF);
  hemi.groundColor.set(0x6b5a48).lerp(_snowBounce, snowAmt * 0.85); hemi.intensity *= 1 + snowAmt * 0.15 * (1 - nightF); // snow bounces cool light back up
  const cp = camera.position;
  _sd.set(Math.cos(a) * 0.85, Math.sin(a) * 0.8 + 0.2, 0.45).normalize();
  sunSprite.position.set(cp.x + _sd.x * 1500, cp.y + _sd.y * 1500, cp.z + _sd.z * 1500); sunSprite.material.opacity = 1 - nightF;
  sunSprite.material.color.set(0xffffff).lerp(_c1.set(0xffb27a), duskF);
  moonSprite.position.set(cp.x - _sd.x * 1500, cp.y + Math.abs(_sd.y) * 1000 + 350, cp.z - _sd.z * 1500); moonSprite.material.opacity = nightF;
  starMat.uniforms.opacity.value = nightF; starMat.uniforms.time.value += dt;
  auroraMat.uniforms.opacity.value = lerp(auroraMat.uniforms.opacity.value, nightF * (0.25 + snowAmt * 0.9), dt * 0.5); auroraMat.uniforms.time.value += dt;
  // the aurora hangs in whatever part of the sky you've been looking at lately (drifts slowly, never glued to the screen)
  camera.getWorldDirection(_sd); auroraYaw += angDiff(auroraYaw, Math.atan2(_sd.x, _sd.z)) * (1 - Math.exp(-dt / 25));
  aurora.position.set(cp.x + Math.sin(auroraYaw) * 1150, cp.y + 330, cp.z + Math.cos(auroraYaw) * 1150);
  aurora.rotation.set(0.28, auroraYaw + Math.PI, 0, 'YXZ');
  // shooting stars
  shootS.t += dt;
  if (nightF > 0.7 && shootS.t > shootS.next) { shootS.t = 0; shootS.next = rand(6, 16); shootS.from.set(rand(-600, 600), rand(500, 900), rand(-900, -300)); shootS.dir.set(rand(-1, 1), rand(-0.45, -0.2), rand(-0.2, 0.2)).normalize(); }
  const st = shootS.t / 0.9;
  if (st < 1) { shoot.position.copy(shootS.from).addScaledVector(shootS.dir, st * 700).add(cp); shoot.lookAt(camera.position); shoot.rotateZ(Math.atan2(shootS.dir.y, shootS.dir.x)); shoot.material.opacity = Math.sin(st * Math.PI) * nightF; } else shoot.material.opacity = 0;
  G.spot.intensity = nightF * 16; G.lamp.visible = (fit && fit.lamp) || nightF > 0.3;
  const hrs = (dayT * 24 + 24) % 24; if (REAL) ui.time.textContent = realClock(RL.t); else ui.time.textContent = String(Math.floor(hrs)).padStart(2, '0') + ':' + String(Math.floor((hrs % 1) * 60)).padStart(2, '0');
}

// ───────────────────────────────── Strava replays
// He always runs at the real race pace (1 world unit ≈ 1 m). 1× is the real-length trail;
// higher speeds squash the trail (and its hills) so the whole race fits into 1/N of the time.
const SPEEDS = [1, 5, 25, 75, 300, 1000];
let replaySpeed = (() => { const v = store.get('gorp.speed', 10); return SPEEDS.reduce((a, b) => Math.abs(b - v) < Math.abs(a - v) ? b : a); })();
const AUTO_MAX = 150; // auto replays (when he decides to run one himself) are sped up to fit ~4 minutes
const fmtDur = (sec) => sec < 90 ? Math.round(sec) + 's' : sec < 5400 ? Math.round(sec / 60) + ' min' : (sec / 3600).toFixed(1) + ' h';
const routeDecor = [];
const secs = (t) => t.split(':').reduce((a, v) => a * 60 + +v, 0);
const hms = (s) => { s = Math.round(s); return Math.floor(s / 3600) + ':' + String(Math.floor(s / 60) % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
function startRoute(r, x, z, heading, mult = 1, keep = null) {
  const dx = keep ? keep.dx : Math.sin(heading), dz = keep ? keep.dz : Math.cos(heading);
  const minA = Math.min(...r.alt), maxA = Math.max(...r.alt), range = maxA - minA;
  const L = Math.max(150, r.km * 1000 / mult), n = r.alt.length;
  // the trail follows the GPX shape closely: resample (~1 point per 6 m, at least 48, never more than the recording has), one light
  // smoothing pass, then scale so the relief reads on screen (12% of the trail length, 25-180 m). Steepness is capped by the
  // 90th-percentile grade so one spike can't flatten the whole run
  const N = Math.max(48, Math.min(n, Math.round(L / 6)));
  let sm = Array.from({ length: N }, (_, i) => { const lo = Math.floor(i / N * n), hi = Math.max(lo + 1, Math.floor((i + 1) / N * n)); let t = 0; for (let j = lo; j < hi; j++) t += r.alt[j]; return t / (hi - lo); });
  for (let p = 0; p < 2; p++) sm = sm.map((a, i) => (sm[Math.max(0, i - 1)] + a * 3 + sm[Math.min(N - 1, i + 1)]) / 5);
  const ds = L / (N - 1), grades = sm.slice(1).map((a, i) => Math.abs(a - sm[i]) / ds).sort((a, b) => a - b), g90 = Math.max(1e-4, grades[Math.floor(grades.length * 0.9)]), g97 = Math.max(1e-4, grades[Math.floor(grades.length * 0.97)]), rng = Math.max(1, Math.max(...sm) - Math.min(...sm));
  const k = Math.min(clamp(L * 0.12, 25, 180) / rng, 0.9 / g90, 1.1 / g97, 8);
  const prof = [0]; for (let i = 1; i < N; i++) prof.push(prof[i - 1] + clamp((sm[i] - sm[i - 1]) * k, -1.25 * ds, 1.25 * ds)); // clip the odd spike, keep the rest
  route = {
    r, x0: x, z0: z, dx, dz, px: dz, pz: -dx, L, A: keep ? keep.A : rand(14, 30), w: keep ? keep.w : (Math.PI * 2) / rand(260, 420), inner: 4.5, core: 80, outer: 160, fade: 80, ride: true,
    h0: groundAt(x, z), prof, s: 0, speed: L * mult / secs(r.time), mult, k, secs: secs(r.time),
    elev(s) { const f = clamp(s / this.L, 0, 1) * (this.prof.length - 1), i = Math.floor(f), t = f - i; return this.prof[i] + (this.prof[Math.min(i + 1, this.prof.length - 1)] - this.prof[i]) * t; },
    natAt(s) { const f = clamp(s + this.fade, 0, this.L + this.fade * 2) / 6, i = Math.min(Math.floor(f), this.nat.length - 2), t = f - i; return this.nat[i] + (this.nat[i + 1] - this.nat[i]) * t; },
  };
  if (keep) { // speed changed mid-run: re-lay the trail so he stays where he is, at the same fraction of the race
    const s = keep.f * L, p = carvePoint({ ...route, x0: 0, z0: 0 }, s);
    route.s = s; route.x0 = x - p.x; route.z0 = z - p.z; route.h0 = keep.y - route.elev(s);
  }
  const minP = Math.min(...prof); if (route.h0 + minP < WATER + 1) route.h0 = WATER + 1 - minP;
  route.nat = []; for (let q = -route.fade; q <= L + route.fade + 12; q += 6) { const c = carvePoint(route, q); route.nat.push(baseHeight(c.x, c.z, biomeAt(c.x, c.z))); }
  reshapeWorld();
  for (const d of routeDecor) disposeObj(d); routeDecor.length = 0;
  const place = (obj) => { scene.add(obj); routeDecor.push(obj); };
  const p0 = carvePoint(route, 0), p1 = carvePoint(route, L);
  place(makeArch(p0.x, route.h0 + route.elev(0), p0.z, p0.yaw, ['START', r.name.toUpperCase().slice(0, 30)]));
  place(makeArch(p1.x, route.h0 + route.elev(L), p1.z, p1.yaw, ['FINISH', r.km.toFixed(1) + ' KM · ' + r.gain + ' M']));
  const step = r.km > 40 ? 5 : r.km > 15 ? 2 : 1;
  for (let km = step; km < r.km; km += step) { const s = km / r.km * L, p = carvePoint(route, s), side = (km / step) % 2 ? 1 : -1; place(makePost(p.x + p.nx * 3.6 * side, route.h0 + route.elev(s), p.z + p.nz * 3.6 * side, p.yaw, km + ' KM')); }
  ui.rName.textContent = r.name; ui.rMeta.textContent = `${r.date} · ${r.km.toFixed(1)} km · ${r.gain} m up · ${r.time}`; ui.rTotal.textContent = r.km.toFixed(1);
  const pts = r.alt.map((a, i) => [i / (n - 1) * 300, 64 - (a - minA) / Math.max(range, 1) * 56]);
  const d = 'M' + pts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' L');
  ui.rLine.setAttribute('d', d); ui.rFill.setAttribute('d', d + ' L300 70 L0 70 Z'); route.pts = pts;
  ui.route.hidden = false; renderRuns();
}
function routeHud() {
  const f = clamp(route.s / route.L, 0, 1), pts = route.pts, n = pts.length, fi = f * (n - 1), i = Math.floor(fi);
  const a = pts[i], b = pts[Math.min(i + 1, n - 1)], t = fi - i, cur = [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
  ui.rDone.setAttribute('d', 'M' + pts.slice(0, i + 1).map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' L') + ` L${cur[0].toFixed(1)} ${cur[1].toFixed(1)}`);
  ui.rDot.setAttribute('cx', cur[0]); ui.rDot.setAttribute('cy', cur[1]);
  ui.rKm.textContent = (f * route.r.km).toFixed(1); ui.rTime.textContent = hms(f * route.secs); ui.rSpeed.textContent = route.mult + '×';
}

// ───────────────────────────────── ski pistes (terraformed runs with kickers)
const pisteDecor = [];
const RUN_NAMES = ['Gore-Tex Gully', 'Gilet Glade', 'Puffer Plunge', 'Vibram Valley', 'Buff Bowl', 'Merino Mile', 'Fleece Face', 'Crampon Couloir', 'Hydration Highway', 'Zone 2 Zoom'];
const GRADES = [[0.1, 'GREEN', '#2e9e4f'], [0.15, 'BLUE', '#2a6fdb'], [0.21, 'RED', '#d43a2f'], [9, 'BLACK', '#151515']];
const PISTE_KINDS = ['park', 'run', 'cross'];
function buildPiste(x, z, kind = pick(PISTE_KINDS.filter(k => k !== (piste && piste.kind)))) {
  // pick the direction that drops the most over ~450 m
  const h0 = groundAt(x, z); let best = null;
  for (let i = 0; i < 24; i++) {
    const a = i / 24 * Math.PI * 2; let low = 1e9, ok = true;
    for (const d of [140, 300, 460]) { const h = heightAt(x + Math.sin(a) * d, z + Math.cos(a) * d); if (h < WATER + 1.5) ok = false; low = Math.min(low, h); }
    const score = (h0 - low) - (ok ? 0 : 60);
    if (!best || score > best.score) best = { a, score, low };
  }
  const park = kind === 'park', cross = kind === 'cross';
  const L = park ? rand(400, 460) : cross ? rand(480, 560) : rand(460, 560), feats = [];
  if (park) { // a proper jump line: small, medium, large kickers with rails and boxes in between
    const seq = pick([['kick', 'rail', 'kick', 'box', 'kick', 'rail'], ['rail', 'kick', 'box', 'kick', 'rail', 'kick'], ['kick', 'box', 'kick', 'rail', 'kick', 'kick']]);
    let size = 0, s0 = 50;
    for (const t of seq) { if (s0 > L - 50) break; if (t === 'kick') { feats.push({ type: 'kick', s: s0, h: [2.0, 2.9, 3.8][Math.min(size++, 2)] }); s0 += rand(52, 60); } else { feats.push({ type: t, s: s0, len: t === 'box' ? 12 : rand(14, 18) }); s0 += rand(42, 50); } }
  } else if (cross) { // boardercross: banked turns, whoops and a few big tables
    for (let s0 = rand(45, 60), i = 0; s0 < L - 50; i++) { if (i % 2) { const n = 4 + (Math.random() * 3 | 0); feats.push({ type: 'whoops', s: s0, n, len: n * 8 }); s0 += n * 8 + rand(22, 30); } else { feats.push({ type: 'kick', s: s0, h: rand(2.4, 3.6) }); s0 += rand(45, 55); } }
  } else for (let s0 = rand(50, 65); s0 < L - 45;) { // big mountain run: kickers, cliff drops and roller sections
    const r = Math.random();
    if (r < 0.22) { feats.push({ type: 'drop', s: s0, h: rand(3, 4.8) }); s0 += rand(45, 60); }
    else if (r < 0.4) { const n = 3 + (Math.random() * 2 | 0); feats.push({ type: 'whoops', s: s0, n, len: n * 9 }); s0 += n * 9 + rand(20, 28); }
    else { feats.push({ type: 'kick', s: s0, h: rand(2.2, 3.8) }); s0 += rand(44, 60); }
  }
  const ledges = feats.reduce((a, k) => a + (k.type === 'drop' ? k.h : 0), 0);
  const drop = park ? clamp(h0 - Math.max(best.low, WATER + 3), 26, 62) : clamp(h0 - Math.max(best.low, WATER + 3) - ledges, 30, 110);
  const dx = Math.sin(best.a), dz = Math.cos(best.a);
  const grade = GRADES.find(g => drop / L < g[0]);
  piste = {
    kind, name: park ? 'XLC Terrain Park' : cross ? pick(['Shell Layer Cross', 'Base Layer Banks', 'Snack Break Cross']) : pick(RUN_NAMES), grade, laps: 0,
    x0: x, z0: z, dx, dz, px: dz, pz: -dx, L, A: park ? rand(3, 6) : cross ? rand(13, 17) : rand(6, 11), w: (Math.PI * 2) / (cross ? rand(150, 185) : rand(200, 300)), inner: park ? 11 : cross ? 9 : 8, outer: 36, fade: 30, h0, drop, kickers: feats, feats,
    base(s) {
      const t = clamp(s / this.L, 0, 1);
      return -this.drop * (1 - Math.pow(1 - t, park ? 1.15 : 1.35)) + (park ? 0 : (Math.sin(s * 0.13) * 0.8 + Math.sin(s * 0.047 + 1) * 1.2) * sstep(0, 30, s) * sstep(this.L, this.L - 30, s)); // rolling terrain
    },
    elev(s, lat = 0) {
      let e = this.base(s);
      if (cross) e += lat * clamp(16 * this.A * this.w * this.w * Math.sin(s * this.w), -0.42, 0.42) * sstep(10, 40, s) * sstep(this.L, this.L - 30, s); // berms: outside of each turn banked up
      for (const k of this.feats) {
        const d = s - k.s;
        if (k.type === 'whoops') { const sp2 = k.len / k.n; if (d > 0 && d < k.len) e += 0.85 * Math.pow(Math.sin(Math.PI * d / sp2), 2); continue; }
        if (k.type === 'drop') { if (d > 0) e -= k.h * Math.min(1, d / 2.5) + (d > 2.5 && d < 26 ? k.h * 0.35 * Math.sin(Math.PI * (d - 2.5) / 23.5) : 0); continue; }
        if (k.type === 'kick') { if (d > -11 && d <= 0) e += k.h * Math.pow((d + 11) / 11, 1.8); else if (d > 0 && d < 3) e += k.h * (1 - d / 3); if (d > 0 && d < 30) e -= k.h * 0.7 * Math.sin(Math.PI * d / 30); continue; } // ramp, lip, steeper landing
        if (d > -7 && d <= 0) e += 0.9 * Math.pow((d + 7) / 7, 1.5); else if (d > 0 && d < 3) e += 0.9 * (1 - d / 3); // little mound to ride onto rails and boxes
      }
      return e;
    },
  };
  for (const f of feats) if (f.type === 'rail' || f.type === 'box') { // rail top runs a bit flatter than the slope, so it ends up proud of the snow
    const top0 = h0 + piste.elev(f.s) + 0.02, sl = (piste.base(f.s) - piste.base(f.s + f.len)) / f.len * 0.72;
    f.y = (q) => top0 - (q - f.s) * sl; f.slope = sl;
  }
  reshapeWorld();
  for (const d of pisteDecor) disposeObj(d); pisteDecor.length = 0;
  const place = (o) => { scene.add(o); pisteDecor.push(o); };
  for (let q = 12; q < L; q += 22) for (const side of [1, -1]) { const p = carvePoint(piste, q); place(makeMarker(p.x + p.nx * (piste.inner + 0.6) * side, h0 + piste.elev(q) - 0.05, p.z + p.nz * (piste.inner + 0.6) * side, side > 0 ? 0xe8742c : 0x2a6fdb)); }
  let kn = 0;
  for (const k of feats) {
    const p = carvePoint(piste, k.s);
    if (k.type === 'kick' || k.type === 'drop') for (const side of [1, -1]) place(makeFlag(p.x + p.nx * 3.2 * side, h0 + piste.elev(k.s) - 0.1, p.z + p.nz * 3.2 * side, k.type === 'drop' ? 0xffd23a : 0xe8742c));
    if (park && k.type === 'kick') { const q = carvePoint(piste, k.s - 16); place(makePost(q.x + q.nx * 5, h0 + piste.elev(k.s - 16), q.z + q.nz * 5, q.yaw + Math.PI, ['S', 'M', 'L'][Math.min(kn++, 2)] + ' JUMP')); }
    if (k.y) place(makeRail(k));
  }
  const ps = carvePoint(piste, 2);
  place(makeArch(ps.x, h0 + piste.elev(2), ps.z, ps.yaw, [piste.name.toUpperCase(), park ? 'jump line · rails · boxes' : cross ? 'berms · whoops · tables' : `${grade[1]} RUN · ${Math.round(L)} m · ${Math.round(drop * 9)} m drop`], park ? '#79021D' : cross ? '#e8742c' : grade[2]));
  const pe = carvePoint(piste, L); place(makeArch(pe.x, h0 + piste.elev(L), pe.z, pe.yaw, ['XLC LIFTS', 'bottom station'], '#1d3c5a'));
  buildLift();
  return piste;
}
function makeRail(f) {
  const g = new THREE.Group(), pts = [];
  for (let q = f.s; q <= f.s + f.len + 0.01; q += 2) { const p = carvePoint(piste, q); pts.push(V3(p.x, f.y(q), p.z)); }
  const curve = new THREE.CatmullRomCurve3(pts);
  const box = f.type === 'box';
  const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, pts.length * 3, box ? 0.32 : 0.07, box ? 4 : 8), lm(box ? 0xffd23a : 0xc8ccd2));
  if (box) tube.rotation.set(0, 0, 0);
  tube.castShadow = true; g.add(tube);
  for (let i = 0; i < pts.length; i += 2) { const p = pts[i], gy = groundAt(p.x, p.z), h = Math.max(0.1, p.y - gy); g.add(cylM(0.05, 0.05, h, 5, lm(0x2a2a30), p.x, gy + h / 2 - (box ? 0.3 : 0.05), p.z)); }
  return g;
}
// ───────────────────────────────── chairlift beside the run (for laps)
const chairGeo = (() => { const seat = new RoundedBoxGeometry(1.5, 0.12, 0.6, 2, 0.04), back = new RoundedBoxGeometry(1.5, 0.6, 0.1, 2, 0.04); back.translate(0, 0.3, -0.28); const hang = new THREE.CylinderGeometry(0.03, 0.03, 2.2, 5); hang.translate(0, 1.1 + 0.6, -0.2); return mergeGeometries([seat, back, hang].map(g => g.index ? g.toNonIndexed() : g)); })();
const chairMat = lm(0x1d1f22);
let lift = null;
const RIDER_COLS = ['#f07224', '#2a6fdb', '#ffd23a', '#2e9e4f', '#d43a2f', '#6fa8d6', '#f4f2ec', '#8a0a26'];
function makeRider() { // a tiny fellow skier sat on the chair
  const r = new THREE.Group(), jm = new THREE.MeshToonMaterial({ color: pick(RIDER_COLS), gradientMap: gradTex }), hm = new THREE.MeshToonMaterial({ color: pick(RIDER_COLS), gradientMap: gradTex });
  const body = new THREE.Mesh(cap(0.2, 0.3, 8), jm); body.position.set(rand(-0.4, 0.4), 0.45, -0.05); r.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.19, 10, 8), hm); head.position.set(body.position.x, 0.92, -0.02); r.add(head);
  const legs = new THREE.Mesh(cap(0.09, 0.4, 6), lm(0x2c2c30)); legs.rotation.x = Math.PI / 2; legs.position.set(body.position.x, 0.12, 0.3); r.add(legs);
  const skis = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.03, 1.3), lm(pick([0x79021D, 0x1d1f22, 0xe8742c]))); skis.position.set(body.position.x, -0.35, 0.55); skis.rotation.x = 0.3; r.add(skis);
  return r;
}
function buildLift() {
  const side = 1, off = piste.inner + 5 + piste.A, S0 = piste.L + 12, S1 = -10;
  const at = (q) => V3(piste.x0 + piste.dx * q + piste.px * off * side, 0, piste.z0 + piste.dz * q + piste.pz * off * side);
  const n = Math.max(4, Math.round((S0 - S1) / 55)), tops = [];
  for (let i = 0; i <= n; i++) { const p = at(lerp(S0, S1, i / n)); p.y = groundAt(p.x, p.z) + 8; tops.push(p); }
  // keep the cable clear of the snow between towers
  for (let i = 0; i < n; i++) for (let k = 1; k < 8; k++) { const a = tops[i], b = tops[i + 1], f = k / 8, x = lerp(a.x, b.x, f), z = lerp(a.z, b.z, f), y = lerp(a.y, b.y, f), g = groundAt(x, z) + 4.5; if (y < g) { a.y += g - y; b.y += g - y; } }
  const lens = [0]; for (let i = 1; i < tops.length; i++) lens.push(lens[i - 1] + tops[i].distanceTo(tops[i - 1]));
  const total = lens[lens.length - 1], fx = piste.dx, fz = piste.dz;
  const g = new THREE.Group();
  for (const t of tops) { const gy = groundAt(t.x, t.z); g.add(cylM(0.18, 0.25, t.y - gy, 6, lm(0x8a8f98), t.x, (t.y + gy) / 2, t.z)); const bar = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 3.2), lm(0x5a5f68)); bar.position.copy(t); bar.rotation.y = Math.atan2(piste.px, piste.pz); g.add(bar); }
  const lineFor = (sideOff) => { const pts = []; for (const t of tops) pts.push(t.x + piste.px * sideOff, t.y + 0.1, t.z + piste.pz * sideOff); const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); return new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x222228 })); };
  g.add(lineFor(1.4), lineFor(-1.4));
  for (const t of [tops[0], tops[tops.length - 1]]) { const gy = groundAt(t.x, t.z); const hut = new THREE.Mesh(new RoundedBoxGeometry(4.5, 3, 4, 2, 0.2), lm(0x79021D)); hut.position.set(t.x, gy + 1.5, t.z); hut.castShadow = true; g.add(hut); const roof = new THREE.Mesh(new THREE.ConeGeometry(3.6, 1.6, 4), lm(0xf4f2ec)); roof.position.set(t.x, gy + 3.8, t.z); roof.rotation.y = Math.PI / 4; g.add(roof); }
  const chairs = [], N = Math.floor(total * 2 / 16);
  for (let i = 0; i < N; i++) { const c = new THREE.Mesh(chairGeo, chairMat); c.castShadow = true; g.add(c); chairs.push(c); if (Math.random() < 0.45) c.add(makeRider()); }
  lift = { g, tops, lens, total, chairs, phase: 0, yaw: Math.atan2(-fx, -fz) };
  scene.add(g); pisteDecor.push(g);
}
// point on the cable, u from 0 (bottom) to 1 (top); dir +1 = up line, -1 = down line
function liftPoint(u, dir = 1, out = V3()) {
  const L = lift, d = clamp(u, 0, 1) * L.total; let i = 1; while (i < L.lens.length - 1 && L.lens[i] < d) i++;
  const a = L.tops[i - 1], b = L.tops[i], f = (d - L.lens[i - 1]) / Math.max(1e-3, L.lens[i] - L.lens[i - 1]);
  return out.set(lerp(a.x, b.x, f) + piste.px * 1.4 * dir, lerp(a.y, b.y, f) - 2.35, lerp(a.z, b.z, f) + piste.pz * 1.4 * dir);
}
const _lp = V3();
const myChair = new THREE.Mesh(chairGeo, chairMat); myChair.visible = false; myChair.castShadow = true; scene.add(myChair);
function updateLift(dt) {
  if (!lift) return; lift.phase += dt * 9 / lift.total; const n = lift.chairs.length;
  lift.chairs.forEach((c, i) => { let u = (i / n * 2 + lift.phase) % 2; const up = u < 1; if (!up) u = 2 - u; liftPoint(u, up ? 1 : -1, _lp); c.position.copy(_lp); c.rotation.y = lift.yaw + (up ? 0 : Math.PI); });
}

// ───────────────────────────────── the brain (Claude's autopilot)
const P = V3(rand(-400, 400), 0, rand(-400, 400));
let heading = rand(0, Math.PI * 2), speed = 0, airY = 0, turnRate = 0;
const B = { mode: 'wander', t: 0, clock: 0, want: heading, nextPick: 0, nextAct: 22, nextRoute: 150, lastSki: -60, biome: 'forest', biomeSince: 0, nextFit: 80, lastGlide: -40, intent: null, seek: null, act: null, target: null, pendingBiome: null, pendingT: 0, routeDone: -99 };
let anim = 'idle', phase = 0;
const WATCH = { on: false, poke: 0 };
for (let i = 0; i < 60; i++) { const h = groundAt(P.x, P.z), b = biomeAt(P.x, P.z); if (h > WATER + 1 && b.forest > 0.6) break; P.x += rand(-150, 150); P.z += rand(-150, 150); }
P.y = groundAt(P.x, P.z);

function pathClear(x, z, h, dist, allowSteep) {
  const sx = Math.sin(h), sz = Math.cos(h), obs = nearbyObstacles(x, z), y0 = groundAt(x, z);
  for (const d of [1.5, 3.5, dist]) {
    const qx = x + sx * d, qz = z + sz * d, g = groundAt(qx, qz);
    if (g < WATER + 0.25) return false;
    if (!allowSteep && (g - y0) / d > 0.95) return false;
    for (const o of obs) { const ox = o.x - qx, oz = o.z - qz; if (ox * ox + oz * oz < o.r * o.r) return false; }
  }
  return true;
}
const steerMemo = { t: -1, desired: 0, out: 0 };
function steer(desired, allowSteep) {
  if (B.clock - steerMemo.t < 0.12) return desired + (steerMemo.out - steerMemo.desired);
  steerMemo.t = B.clock; steerMemo.desired = desired; steerMemo.out = desired;
  for (const o of [0, 0.35, -0.35, 0.7, -0.7, 1.1, -1.1, 1.6, -1.6, 2.4, -2.4, Math.PI]) if (pathClear(P.x, P.z, desired + o, 6, allowSteep)) { steerMemo.out = desired + o; break; }
  return steerMemo.out;
}
function findPeak() {
  let best = null, bh = -1e9;
  for (let i = 0; i < 260; i++) { const a = Math.random() * Math.PI * 2, r = rand(40, 230), x = P.x + Math.sin(a) * r, z = P.z + Math.cos(a) * r, h = heightAt(x, z) - r * 0.06; if (h > bh) { bh = h; best = { x, z }; } }
  for (let k = 0; k < 40; k++) { let moved = false; for (const [ox, oz] of [[4, 0], [-4, 0], [0, 4], [0, -4]]) if (heightAt(best.x + ox, best.z + oz) > heightAt(best.x, best.z)) { best.x += ox; best.z += oz; moved = true; } if (!moved) break; }
  best.h = groundAt(best.x, best.z); return best;
}
// direction with the lowest ground (most open sky / best downhill)
function openDir(dists = [15, 35, 70], near = null) {
  let best = null; for (let i = 0; i < 16; i++) { const a = i / 16 * Math.PI * 2; let h = 0; for (const d of dists) h += groundAt(P.x + Math.sin(a) * d, P.z + Math.cos(a) * d); if (near !== null) h += Math.abs(angDiff(near, a)) * 6; if (!best || h < best.h) best = { a, h }; }
  return best.a;
}
function biomeDirection(cur) {
  const want = pick(['snow', 'desert', 'jungle', 'forest'].filter(b => b !== cur));
  for (let r = 200; r <= 1400; r += 200) for (let i = 0; i < 24; i++) { const a = i / 24 * Math.PI * 2 + rand(0, 0.2); if (dominant(biomeAt(P.x + Math.sin(a) * r, P.z + Math.cos(a) * r)) === want) return { a, want }; }
  return null;
}

const ACTS = {
  coffee: { dur: 10, say: 'coffee break. the view is mid.', cam: 'front' },
  backflip: { dur: 1.9, say: 'backflip (unnecessary)', cam: 'side' },
  wave: { dur: 3.2, say: 'waving at the camera', cam: 'front' },
  dance: { dur: 6, say: 'dance break', cam: 'orbit' },
  selfie: { dur: 3.4, say: 'selfie for the gram', cam: 'front' },
  trip: { dur: 3.4, say: 'tripped. nobody saw that.', cam: 'side' },
  lookout: { dur: 4.5, say: 'scouting the next line', cam: 'orbit' },
  stargaze: { dur: 12, say: 'lying down, counting stars', cam: 'sky' },
  angel: { dur: 6, say: 'snow angel', cam: 'top' },
  nap: { dur: 8, say: 'power nap in the sun', cam: 'orbit' },
  jumpjacks: { dur: 4, say: 'warm-up jumping jacks', cam: 'front' },
  fetch: { dur: 9, say: 'stick! the dog is losing it', cam: 'wide' },
  yoga: { dur: 7, say: 'tree pose. very centred.', cam: 'orbit' },
  pushups: { dur: 5, say: 'summit push-ups for the content', cam: 'side' },
  postcard: { dur: 9, say: 'stopping to take in the view', cam: 'wide' },
  spot: { dur: 4.5, say: '', cam: 'chase' },
};
function chooseAct() {
  const pool = ['coffee', 'backflip', 'wave', 'dance', 'selfie', 'trip', 'lookout', 'backflip', 'jumpjacks', 'fetch', 'fetch', 'yoga', 'pushups'];
  if (isNight()) pool.push('stargaze', 'stargaze', 'coffee', 'coffee'); else if (B.biome !== 'snow') pool.push('nap');
  if (B.biome === 'snow') pool.push('angel', 'angel');
  return pick(pool);
}
function startAct(name) {
  B.mode = 'act'; B.act = name; B.t = 0; if (ACTS[name].say) say(ACTS[name].say); camShot(ACTS[name].cam);
  if (name === 'spot' && WILD.spotted) heading = Math.atan2(WILD.spotted.x - P.x, WILD.spotted.z - P.z);
  if (name === 'stargaze' || name === 'lookout' || name === 'postcard') { // face the most open bit of sky (downhill), not into the slope
    heading = openDir();
  }
  if (name === 'fetch') { const a = heading + rand(-0.5, 0.5), d = rand(9, 14); FETCH.phase = 0; FETCH.to.set(P.x + Math.sin(a) * d, 0, P.z + Math.cos(a) * d); FETCH.to.y = groundAt(FETCH.to.x, FETCH.to.z); stick.visible = false; }
  if (name === 'coffee') {
    G.mug.visible = true;
    if (nightF > 0.35) { fire = makeFire(); const fx = P.x + Math.sin(heading) * 1.3, fz = P.z + Math.cos(heading) * 1.3; fire.position.set(fx, groundAt(fx, fz), fz); scene.add(fire); say('campfire + coffee. elite.'); }
  }
}
function endAct() {
  G.mug.visible = false; stick.visible = false; FETCH.phase = -1; B.mode = 'wander'; B.nextAct = B.clock + rand(16, 32); airY = 0;
  if (fire) { scene.remove(fire); fire = null; }
}
function resetModes() {
  if (B.mode === 'act') endAct();
  showSkis(false); G.packSkis.visible = false; G.wing.visible = false; myChair.visible = false; S.rail = null; S.crash = 0; airY = 0; extraSpin = 0; B.intent = null;
}
function doSomething() {
  if (REAL) return;
  if (B.mode === 'wander') startAct(chooseAct());
  else if (B.mode === 'act') { endAct(); startAct(chooseAct()); }
  else { poof(P); setOutfit(B.mode === 'ski' ? OUTFITS[pick(SKI_FITS)] : randomFit(B.biome)); }
}
function startReplay(r, auto = false) {
  resetModes();
  B.mode = 'route'; B.t = 0; poof(P, 22, 0xffd2dc); setOutfit(RACE_KIT);
  const sec = secs(r.time), mult = auto ? Math.max(1, Math.ceil(sec / AUTO_MAX / 5) * 5) : replaySpeed; // auto: squashed to fit ~2.5 min
  startRoute(r, P.x, P.z, heading, mult); route.auto = auto;
  say('replaying Xavier\'s ' + r.name + (route.mult === 1 ? ' on the full-length trail' : ` on a trail squashed ${route.mult}× shorter`)); camShot('side');
}
function endReplay() { B.mode = 'wander'; B.t = 0; B.nextRoute = B.clock + rand(300, 420); B.routeDone = B.clock - 10; ui.route.hidden = true; poof(P); setOutfit(randomFit(B.biome)); say('recovery jog'); renderRuns(); }
const DOG_LINES = ['the dog wants to go left', 'dog: 1, squirrels: 0', 'the dog found a stick. huge.', 'dog is setting the pace', 'stopping so the dog can sniff something'];
const WANDER_LINES = {
  forest: ['trail running through the pines', 'cruising singletrack', 'jogging, thinking about gels', 'zone 2, allegedly'],
  jungle: ['bush-whacking the jungle', 'hopping roots', 'humidity: 100%. vibes: also 100%'],
  desert: ['crossing the dunes', 'dune bashing', 'sand in every shoe'],
  snow: ['trudging through fresh snow', 'post-holing like a pro', 'looking for a line to ski'],
};
function wanderLine() { return (Math.random() < 0.2 ? pick(DOG_LINES) : pick(WANDER_LINES[B.biome])) + (isNight() ? ' (headlamp on)' : ''); }

// ski physics state
const S = { rail: null, railS: 0, grind: 0, out: 0, vx: 0, vz: 0, vy: 0, y: 0, air: false, airT: 0, airMax: 0, trick: null, spin: 0, spinRate: 0, flip: 0, flipRate: 0, stuck: 0, escape: null, escapeT: 0, crash: 0, stop: 0, ps: 0, landT: 9 };
let extraSpin = 0;
function predictAir(x, z, vx, vy, vz, y) {
  let t = 0; for (let i = 0; i < 90; i++) { t += 1 / 30; x += vx / 30; z += vz / 30; vy -= 24 / 30; y += vy / 30; if (y <= groundAt(x, z)) return t; } return t;
}
function startSki() {
  buildPiste(P.x, P.z);
  Object.assign(S, { vx: Math.sin(piste ? Math.atan2(piste.dx, piste.dz) : heading) * 3, vz: 0, vy: 0, y: P.y, air: false, airT: 0, trick: null, spin: 0, flip: 0, stuck: 0, escape: null, crash: 0, stop: 0, landT: 9 });
  heading = Math.atan2(piste.dx, piste.dz); S.vx = Math.sin(heading) * 3; S.vz = Math.cos(heading) * 3;
  trackS.last = null;
}
const GRABS = ['mute', 'japan', 'safety', 'tail', 'truck driver', 'critical'];
// trick menu by predicted airtime: [name, spin (half turns), flip (full turns, - = back), grab?]
const TRICK_TIERS = [
  [0.35, [['shifty', 0, 0, 0], ['180', 1, 0, 0], ['quick grab', 0, 0, 1]]],
  [0.5, [['grab', 0, 0, 1], ['360', 2, 0, 1], ['540', 3, 0, 1], ['360', 2, 0, 0]]],
  [0.68, [['720', 4, 0, 1], ['backflip', 0, -1, 0], ['frontflip', 0, 1, 0], ['cork 720', 4, -1, 1], ['misty 540', 3, 1, 1], ['900', 5, 0, 1], ['flatspin 360', 2, -1, 0]]],
  [1.0, [['1080', 6, 0, 1], ['double backflip', 0, -2, 0], ['double cork 1080', 6, -2, 1], ['backflip', 0, -1, 1], ['cork 900', 5, -1, 1], ['720', 4, 0, 1]]],
];
function chooseTrick() {
  S.trick = null; S.spin = 0; S.flip = 0; S.spinRate = 0; S.flipRate = 0; S.grab = null; S.shifty = false;
  let menu = null; for (const [min, list] of TRICK_TIERS) if (S.airMax > min) menu = list;
  if (!menu) return false;
  // the bigger the air, the more likely he goes big (but sometimes a stylish straight air)
  const [name, half, flips, grab] = pick(menu), dir = Math.random() < 0.5 ? 1 : -1;
  const sloppy = Math.random() < 0.1 ? rand(0.5, 1.1) : 0; // sometimes he under-rotates
  S.trick = name; S.shifty = name === 'shifty';
  S.spinRate = S.shifty ? 0.9 * dir : (half * Math.PI - (half ? sloppy : 0)) * dir;
  S.flipRate = flips * Math.PI * 2 - (flips && !half ? Math.sign(flips) * sloppy : 0);
  if (grab) S.grab = pick(GRABS);
  S.trickName = name === 'grab' || name === 'quick grab' ? (S.grab + ' grab') : name + (S.grab ? ' ' + S.grab : '');
  return true;
}
function skiThink(dt) {
  const [gx, gz] = gradAt(P.x, P.z);
  const sp = Math.hypot(S.vx, S.vz);
  const pr = carveAt(piste, P.x, P.z);
  const ps = pr ? pr.s : S.ps; S.ps = Math.max(S.ps, ps);
  // crash: slide, then get up and collect the skis
  if (S.crash > 0) {
    S.crash -= dt; S.vx *= 1 - dt * 2.5; S.vz *= 1 - dt * 2.5; P.x += S.vx * dt; P.z += S.vz * dt; S.y = groundAt(P.x, P.z);
    if (Math.random() < 0.4) spray.emit(P.x, S.y + 0.2, P.z, rand(-1, 1), rand(0.5, 2), rand(-1, 1), 0.8, 0.5);
    if (S.crash <= 0) { poof(P, 14); showSkis(true); say(pick(['found both skis. sending again.', 'shake it off', 'nobody saw that (everyone saw that)'])); S.vx = Math.sin(heading) * 1.5; S.vz = Math.cos(heading) * 1.5; }
    return { forced: true, ground: S.y };
  }
  // hockey stop at the bottom
  if (S.stop > 0) {
    S.stop -= dt; const k = Math.exp(-dt * 4); S.vx *= k; S.vz *= k; P.x += S.vx * dt; P.z += S.vz * dt; S.y = groundAt(P.x, P.z);
    if (sp > 1.5) for (let i = 0; i < 4; i++) spray.emit(P.x + rand(-0.3, 0.3), S.y + 0.1, P.z + rand(-0.3, 0.3), S.vx * 0.3 + rand(-2, 2), rand(1, 3.5), S.vz * 0.3 + rand(-2, 2), 0.9, rand(0.3, 0.7));
    if (S.stop <= 0 && lift && piste.laps < 2 && Math.random() < 0.7) { B.mode = 'toLift'; B.t = 0; say(pick(['one more lap. chairlift time', 'lapping it', 'again. obviously.'])); camShot('chase'); }
    else if (S.stop <= 0) { B.mode = 'wander'; B.lastSki = B.clock; B.t = 0; poof(P); showSkis(false); setOutfit(randomFit(B.biome)); say(pick(['skis off. legs: jelly.', 'again? again.', 'that was the best run of his life'])); B.nextAct = B.clock + 6; camShot('chase'); speed = 2; }
    return { forced: true, ground: S.y };
  }
  // rails and boxes: lock on, slide, pop off the end
  if (!S.air && (S.rail || pr)) {
    const f = S.rail || piste.feats.find(k => k.y && pr.s > k.s - 0.6 && pr.s < k.s + 1.5 && Math.abs(pr.lat) < (k.type === 'box' ? 1.7 : 1.2) && S.y > k.y(pr.s) - 0.8);
    if (f) {
      if (!S.rail) { S.rail = f; S.grind = f.type === 'box' ? pick([0, Math.PI / 2]) : pick([Math.PI / 2, -Math.PI / 2, 0, Math.PI / 2]); S.railS = Math.max(f.s, ps); say(pick(['locking onto the ', 'sliding the ', 'hitting the ']) + (f.type === 'box' ? 'box' : 'rail')); camShot(pick(['side', 'low', 'front']), true); }
      const v = Math.max(6, sp) * (1 - dt * 0.04) + f.slope * 10 * dt;
      S.railS += v * dt; const q = carvePoint(piste, S.railS);
      P.x = q.x; P.z = q.z; heading = q.yaw; turnRate = 0;
      S.vx = Math.sin(q.yaw) * v; S.vz = Math.cos(q.yaw) * v; S.vy = -f.slope * v; S.y = f.y(S.railS) + (f.type === 'box' ? 0.34 : 0.1);
      S.spin += (S.grind - S.spin) * (1 - Math.exp(-dt * 14));
      if (Math.random() < 0.7) spray.emit(P.x, S.y - 0.05, P.z, rand(-1, 1), rand(0.4, 1.6), rand(-1, 1), 0.5, 0.18);
      if (Math.random() < dt * 14) sfx.grind();
      stats.dist += v * dt;
      if (S.railS > f.s + f.len) {
        S.rail = null; S.out = S.spin; S.spin = 0; S.air = true; S.airT = 0; S.vy += 3; S.trick = null; S.spinRate = 0; S.flipRate = 0; S.flip = 0;
        S.airMax = predictAir(P.x, P.z, S.vx, S.vy, S.vz, S.y);
        stats.air++; sfx.chime(); say(pick(['stomped the ', 'clean ', 'buttery ']) + (S.grind === 0 ? '50-50' : S.grind > 0 ? 'boardslide' : 'lipslide') + (f.type === 'box' ? ' on the box' : ''));
      }
      return { forced: true, ground: S.y };
    }
  }
  // steering: follow the piste line a little ahead, with S-turns that scrub speed
  let des;
  const offPiste = !pr || Math.abs(pr.lat) > piste.inner + 2;
  if (offPiste && S.ps < piste.L - 6) {
    const back = carvePoint(piste, clamp(S.ps + 6, 0, piste.L)); des = Math.atan2(back.x - P.x, back.z - P.z);
  } else if (pr && pr.s < piste.L - 4) {
    const look = carvePoint(piste, clamp(ps + 9 + sp * 0.5, 0, piste.L)); const kickNear = piste.feats.some(k => k.s - ps > -3 - (k.len || 0) && k.s - ps < 18);
    const wig = kickNear ? 0 : clamp(sp / 14, 0.2, 1) * (piste.kind === 'cross' ? 1.2 : 4.5), ox = look.nx * Math.sin(B.t * 0.9) * wig, oz = look.nz * Math.sin(B.t * 0.9) * wig;
    des = Math.atan2(look.x + ox - P.x, look.z + oz - P.z);
  } else des = Math.atan2(-gx, -gz) + Math.sin(B.t * 1.1) * 0.6;
  if (S.escape !== null) { des = S.escape; S.escapeT -= dt; if (S.escapeT <= 0) S.escape = null; }
  const prevH = heading;
  if (!S.air) heading += clamp(angDiff(heading, pr || offPiste ? des : steer(des, true)), -2.6 * dt, 2.6 * dt);
  else if (pr) { // a little air control so he lands back on the run
    const tan = carvePoint(piste, clamp(ps + 4, 0, piste.L)), cur = Math.atan2(S.vx, S.vz), want = angDiff(cur, Math.atan2(tan.x - P.x, tan.z - P.z));
    const rot = clamp(want, -0.8 * dt, 0.8 * dt), c = Math.cos(rot), s = Math.sin(rot), vx = S.vx;
    S.vx = vx * c + S.vz * s; S.vz = -vx * s + S.vz * c; heading += rot;
  }
  turnRate = lerp(turnRate, angDiff(prevH, heading) / Math.max(dt, 1e-3), 1 - Math.exp(-dt * 8));
  const fx = Math.sin(heading), fz = Math.cos(heading);
  if (!S.air) {
    S.vx += -gx * 15 * dt; S.vz += -gz * 15 * dt;
    let along = S.vx * fx + S.vz * fz, lat = S.vx * fz - S.vz * fx;
    const keep = Math.exp(-dt * 5.5), scrub = Math.abs(lat * (1 - keep)) / Math.max(dt, 1e-3);
    lat *= keep;
    along *= 1 - dt * (0.06 + 0.007 * Math.abs(along));
    if (along < 0) along *= Math.exp(-dt * 4);
    if (S.escape !== null) along += 6 * dt;
    along = Math.min(along, 16);
    S.vx = fx * along + fz * lat; S.vz = fz * along - fx * lat;
    if (scrub > 1.5 && sp > 3) { const n = Math.min(6, scrub * 0.6) | 0; for (let i = 0; i < n; i++) spray.emit(P.x - fx * 0.4 + rand(-0.2, 0.2), S.y + 0.08, P.z - fz * 0.4 + rand(-0.2, 0.2), -fz * Math.sign(lat) * rand(1, 3) + S.vx * 0.2, rand(0.8, 2.6), fx * Math.sign(lat) * rand(1, 3) + S.vz * 0.2, rand(0.5, 0.9), rand(0.2, 0.5)); }
    if (sp > 8 && Math.random() < sp / 40) spray.emit(P.x - fx, S.y + 0.05, P.z - fz, rand(-0.5, 0.5), rand(0.3, 1), rand(-0.5, 0.5), 0.6, 0.25);
  }
  P.x += S.vx * dt; P.z += S.vz * dt;
  const g = groundAt(P.x, P.z);
  if (!S.air) {
    const vyNew = (g - S.y) / Math.max(dt, 1e-3);
    if (vyNew < S.vy - 24 * dt * 1.8 && sp > 6) {
      // lip! ground falls away faster than gravity: take off
      S.air = true; S.airT = 0; S.y += S.vy * dt;
      S.airMax = predictAir(P.x, P.z, S.vx, S.vy, S.vz, S.y);
      if (chooseTrick()) { say(S.airMax > 0.8 ? 'sending a ' + S.trickName : S.trickName); if (S.airMax > 0.55) camShot(pick(['side', 'low', 'chase', 'front']), true); }
    } else { S.vy = vyNew; S.y = g; }
  } else {
    S.airT += dt; S.vy -= 24 * dt; S.y += S.vy * dt;
    const u = clamp(S.airT / Math.max(0.3, S.airMax * 0.9), 0, 1), e = u * u * (3 - 2 * u);
    S.spin = S.shifty ? S.spinRate * Math.sin(u * Math.PI) : S.spinRate * e; S.flip = S.flipRate * e;
    if (S.y <= g && S.airT > 0.08) {
      S.air = false; S.landT = 0;
      const groundVy = gx * S.vx + gz * S.vz; // how fast the slope itself drops under him
      const spinOff = Math.abs(angDiff(0, S.spin * 2)) / 2, flipOff = Math.abs(angDiff(0, S.flip)), hard = S.vy - groundVy < -13;
      const sw = Math.abs(angDiff(0, S.spin)) > Math.PI / 2; // landed switch (180, 540, 900): ride it out, then revert
      S.vy = groundVy; S.y = g;
      const clean = spinOff < 0.6 && flipOff < 0.6 && !(hard && Math.random() < 0.3);
      if (clean && sw) { S.out = angDiff(0, S.spin); S.revert = 0.6; }
      S.spin = 0; S.flip = 0;
      if (S.airT > 0.3) for (let i = 0; i < 20; i++) spray.emit(P.x + rand(-0.5, 0.5), g + 0.1, P.z + rand(-0.5, 0.5), rand(-3, 3), rand(1, 4), rand(-3, 3), rand(0.5, 1), rand(0.3, 0.7));
      sfx.thud(S.airT > 0.5 ? 1 : 0.5);
      if (!clean) { S.crash = 2.8; showSkis(false); say(pick(['YARD SALE', 'ate it. hard.', 'under-rotated, over-committed'])); camShot('side', true); S.trick = null; }
      else if (S.trick) { stats.air++; sfx.chime(); say(pick(['stomped the ', 'clean ', 'buttery ', 'greased the ']) + S.trickName + (sw ? ', landed switch' : '')); }
      S.trick = null; S.grab = null;
    }
  }
  // ground tricks on the flats between features: butters (spin on the snow) and ollies into shifties / 180s
  if (!S.air && !S.rail && S.crash <= 0 && pr && S.escape === null) {
    S.landT += dt;
    if (S.butter) {
      S.butter.t += dt; const u = clamp(S.butter.t / S.butter.dur, 0, 1); S.spin = S.butter.total * u * u * (3 - 2 * u);
      if (u >= 1) { S.spin = 0; S.butter = null; }
    } else if (S.landT > 1.6 && B.t > 2.5 && sp > 5 && sp < 15 && Math.random() < dt / 2.8) {
      const clear = !piste.feats.some(k => k.s - ps > -6 - (k.len || 0) && k.s - ps < 26);
      if (clear) {
        if (Math.random() < 0.5) { S.butter = { t: 0, dur: rand(0.9, 1.3), total: Math.PI * 2 * (Math.random() < 0.5 ? 1 : -1) }; say(pick(['butter 360', 'nose butter', 'buttering the flats'])); }
        else { S.air = true; S.airT = 0; S.vy = Math.max(S.vy, 0) + rand(4.4, 5.4); S.y += 0.05; S.airMax = predictAir(P.x, P.z, S.vx, S.vy, S.vz, S.y); chooseTrick(); if (S.trick) say('ollie ' + S.trickName); }
      }
    }
  }
  // stuck? skate out toward the lowest nearby ground
  if (!S.air && sp < 1.3 && S.escape === null) { S.stuck += dt; if (S.stuck > 1.0) {
    let best = null; for (let i = 0; i < 16; i++) { const a = i / 16 * Math.PI * 2, h = groundAt(P.x + Math.sin(a) * 14, P.z + Math.cos(a) * 14); if (h > WATER + 0.6 && (!best || h < best.h)) best = { a, h }; }
    if (best) { S.escape = best.a; S.escapeT = 2.2; say('skating out of a dip'); }
  } } else if (sp > 3) S.stuck = Math.max(0, S.stuck - dt);
  // finished?
  const atBottom = pr ? pr.s > piste.L - 6 : false;
  if (atBottom || (sp < 1.5 && S.stuck > 8) || B.t > 90 || g < WATER + 0.5) { S.stop = 1.4; say('hockey stop'); camShot('front', true); }
  stats.dist += sp * dt;
  return { forced: true, ground: S.air ? S.y : g };
}

// ───────────────────────────────── paragliding: launch, thermals, terrain avoidance, flare + land
const GL = { alt: 0, phase: 'run', t: 0, thermal: 0, nextThermal: 6, want: 0, land: 0, inflate: 1, bank: 0 };
function glideThink(dt) {
  GL.t += dt; const floor = Math.max(groundAt(P.x, P.z), WATER - 0.4);
  if (GL.phase === 'run') { // short run down the slope until the wing lifts him
    const v = Math.min(5.5, 2 + GL.t * 3); P.x += Math.sin(heading) * v * dt; P.z += Math.cos(heading) * v * dt; speed = v;
    GL.alt = Math.max(groundAt(P.x, P.z), GL.alt - v * dt * 0.05 + (GL.t > 1.2 ? (GL.t - 1.2) * 1.2 * dt : 0));
    if (GL.t > 1.6) { GL.phase = 'fly'; GL.t = 0; say(pick(['airborne', 'and we are flying', 'off the ground. heart rate: yes.'])); camShot('drone'); }
    return { forced: true, ground: GL.alt };
  }
  if (GL.phase === 'land') {
    GL.land += dt; speed = Math.max(0, 5 * (1 - GL.land / 1.1)); P.x += Math.sin(heading) * speed * dt; P.z += Math.cos(heading) * speed * dt;
    GL.inflate = Math.max(0, 1 - GL.land / 1.6);
    if (GL.land > 2.4) { G.wing.visible = false; poof(P, 16); B.mode = 'wander'; B.t = 0; B.lastGlide = B.clock; B.lastSki = B.clock; B.intent = null; setOutfit(randomFit(B.biome)); say(pick(['wing packed. legs: still shaking.', 'best flight ever. probably.', 'touchdown. dog is very relieved.'])); camShot('chase'); B.nextAct = B.clock + 8; }
    return { forced: true, ground: groundAt(P.x, P.z) };
  }
  // flying
  const clear = GL.alt - floor, late = GL.t > 45;
  if (GL.thermal > 0) { GL.thermal -= dt; GL.want += 0.75 * dt; if (GL.thermal <= 0) say(pick(['topped out the thermal', 'gliding on', 'cruising'])); }
  else if (!late && GL.t > GL.nextThermal && clear < 60) { GL.thermal = rand(6, 9); GL.nextThermal = GL.t + GL.thermal + rand(10, 16); say(pick(['found a thermal, circling up', 'thermalling with the birds', 'free elevator'])); camShot(pick(['wide', 'drone', 'orbit'])); }
  else if (Math.random() < dt / 4) GL.want += rand(-0.6, 0.6);
  // terrain ahead? turn toward open air
  let danger = false; for (const d of [8, 18, 30]) { const g = groundAt(P.x + Math.sin(heading) * d, P.z + Math.cos(heading) * d); if (g + 2.5 > GL.alt - d * 0.12) danger = true; }
  if (danger) { GL.want = openDir([20, 45, 80], heading); GL.thermal = Math.min(GL.thermal, 0); }
  const prevH = heading; heading += clamp(angDiff(heading, GL.want), -0.9 * dt, 0.9 * dt);
  turnRate = lerp(turnRate, angDiff(prevH, heading) / Math.max(dt, 1e-3), 1 - Math.exp(-dt * 3));
  GL.bank = lerp(GL.bank, clamp(-turnRate * 0.5, -0.45, 0.45), 1 - Math.exp(-dt * 3));
  const v = 8.5; speed = v; P.x += Math.sin(heading) * v * dt; P.z += Math.cos(heading) * v * dt; stats.dist += v * dt;
  const vs = GL.thermal > 0 ? 2.6 : late ? -1.25 - Math.min(4, (GL.t - 45) * 0.25) - (clear > 40 ? 1.5 : 0) : -1.25 - (clear < 6 ? 0.6 : 0);
  if (vs > 0) stats.vert += vs * dt;
  GL.alt += vs * dt;
  const nf = Math.max(groundAt(P.x, P.z), WATER - 0.4);
  if (GL.alt < nf + 0.15) { GL.alt = nf; GL.phase = 'land'; GL.land = 0; say(nf <= WATER - 0.3 ? 'splashdown. totally planned.' : pick(['flare... and touchdown', 'stuck the landing', 'landed. kissing the ground.'])); camShot('front', true); }
  if (GL.alt < nf + 0.15) GL.alt = nf;
  return { forced: true, ground: GL.alt };
}

// ───────────────────────────────── the day plan: one thing at a time, each with a reason, in a sensible order
const FLOW = { ch: null, hist: [], campedAt: -1e9, timeK: 1 };
const hourNow = () => ((dayT * 24) % 24 + 24) % 24;
const isEvening = () => { const h = hourNow(); return h >= 18.6 || h < 4.5; };
function lakeNear() { // a decent bit of open water nearby, for paddling
  for (let r = 30; r <= 190; r += 20) for (let i = 0; i < 16; i++) { const a = i / 16 * Math.PI * 2, x = P.x + Math.sin(a) * r, z = P.z + Math.cos(a) * r; if (groundAt(x, z) < WATER - 1.2) { let wet = 0; for (let k = 0; k < 8; k++) { const b = k / 8 * Math.PI * 2; if (groundAt(x + Math.sin(b) * 14, z + Math.cos(b) * 14) < WATER - 0.4) wet++; } if (wet >= 6) return { x, z, a }; } }
  return null;
}
function biomeToward(want) {
  for (let r = 200; r <= 1600; r += 200) for (let i = 0; i < 24; i++) { const a = i / 24 * Math.PI * 2 + rand(0, 0.2); if (dominant(biomeAt(P.x + Math.sin(a) * r, P.z + Math.cos(a) * r)) === want) return { a, want }; }
  return null;
}
const CH_LINES = {
  explore: (b) => pick({ forest: ['easy miles through the pines', 'exploring the forest trails', 'slow jog, no plan'], jungle: ['exploring the jungle', 'rainforest wander'], desert: ['exploring the dunes', 'desert wander, hat on'], snow: ['wandering the snowfields', 'exploring the high country'] }[b]),
  ski: () => pick(['ski session time', 'finding a line to ski', 'time to earn some turns']),
  glide: () => pick(['looking for a hill to fly off', 'paraglider weather. finding a launch']),
  replay: () => 'warming up for a Strava replay',
  paddle: () => pick(['spotted a lake. kayak time', 'paddle break on the lake']),
  camp: () => pick(['finding a spot to camp', 'sun\'s going down. making camp']),
};
const TRAVEL_FOR = { ski: 'snow', explore: null };
function setChapter(type, extra = {}) {
  FLOW.ch = { type, t: 0, ...extra }; FLOW.hist.push(type); if (FLOW.hist.length > 6) FLOW.hist.shift();
  if (type === 'travel') say(extra.then === 'ski' ? 'heading up to the mountains to ski' : `heading off to the ${extra.to}`);
  else say(CH_LINES[type](B.biome));
  if (type === 'explore') { FLOW.ch.dur = rand(45, 75); FLOW.ch.actAt = rand(14, 26); FLOW.ch.acts = 0; }
}
function nextChapter() {
  if (B.mode !== 'wander') return;
  if (isEvening() && B.clock - FLOW.campedAt > DAY_LEN * 0.5) return setChapter('camp');
  const last = FLOW.hist[FLOW.hist.length - 1], recent = FLOW.hist.slice(-3);
  const W = {};
  if (B.biome === 'snow') { W.ski = recent.filter(t => t === 'ski').length >= 2 ? 0.6 : 3; W.glide = 1; W.explore = 1; W.travel = recent.includes('ski') ? 1.4 : 0.3; }
  else { W.explore = 2; W.glide = 0.8; W.replay = !PRIV || recent.includes('replay') || FLOW.hist.includes('replay') && FLOW.hist.lastIndexOf('replay') > FLOW.hist.length - 4 ? 0 : 1.1; W.travel = B.clock - B.biomeSince > 60 ? 2 : 0.4; if (SEASONS[SEAS.idx] !== 'winter' && lakeNear()) W.paddle = 1.6; }
  if (last && last !== 'travel') W[last] = (W[last] || 0) * 0.25; // rarely the same thing twice in a row
  if (hourNow() > 16.3) { W.replay = 0; W.travel = (W.travel || 0) * 0.2; if (B.biome !== 'snow') W.ski = 0; W.explore = (W.explore || 0) * 1.5; } // late afternoon: stay close, camp is coming
  let tot = 0; for (const v of Object.values(W)) tot += v; let r = Math.random() * tot, type = 'explore';
  for (const [k, v] of Object.entries(W)) { r -= v; if (r <= 0) { type = k; break; } }
  if (type === 'travel') {
    const goSki = B.biome !== 'snow' && Math.random() < 0.45;
    const to = goSki ? 'snow' : pick(['snow', 'desert', 'jungle', 'forest'].filter(b => b !== B.biome));
    const seek = biomeToward(to); if (!seek) return setChapter('explore');
    B.seek = seek; return setChapter('travel', { to, then: goSki ? 'ski' : 'explore' });
  }
  setChapter(type);
}
function startClimb(pk, intent) {
  B.mode = 'climb'; B.target = pk; B.t = 0; B.intent = intent; G.packSkis.visible = intent === 'ski';
  say(intent === 'ski' ? `hiking up a ${Math.round(pk.h * 9)} m peak, skis on the pack` : `hiking up a ${Math.round(pk.h * 9)} m peak with a paraglider`); camShot('drone');
}
function flowThink(dt, inWater) {
  const ch = FLOW.ch;
  if (!ch || ch.done) return nextChapter();
  ch.t += dt;
  if (ch.started) { ch.done = true; return; } // came back from the ski run / flight / replay / paddle / camp
  if (inWater || B.t < 1.5) return;
  switch (ch.type) {
    case 'explore':
      if (ch.t > ch.actAt && ch.acts < 2) { ch.acts++; ch.actAt = ch.t + rand(22, 34); startAct(Math.random() < 0.3 ? 'postcard' : chooseAct()); return; }
      if (ch.t > ch.dur) ch.done = true;
      break;
    case 'travel':
      if (B.biome === ch.to && B.clock - B.biomeSince > 3) { B.seek = null; poof(P); setOutfit(randomFit(B.biome)); ch.done = true; say(pick(['made it to the ', 'arrived in the ', 'hello, ']) + B.biome); if (ch.then === 'ski') { FLOW.ch = null; setChapter('ski'); } }
      else if (ch.t > 150) ch.done = true;
      break;
    case 'ski': case 'glide': {
      if (ch.t < 3) break;
      if (ch.type === 'ski' && B.biome !== 'snow') { const seek = biomeToward('snow'); if (seek) { B.seek = seek; setChapter('travel', { to: 'snow', then: 'ski' }); } else ch.done = true; break; }
      if (ch.tried > 3) { ch.done = true; break; }
      if (!ch.nextTry || ch.t > ch.nextTry) { ch.nextTry = ch.t + 6; ch.tried = (ch.tried || 0) + 1; const pk = findPeak(); if (pk.h > P.y + (ch.type === 'ski' ? 12 : 15)) { ch.started = true; startClimb(pk, ch.type); } }
      break;
    }
    case 'replay': ch.started = true; startReplay(pick(ROUTES.filter(q => !route || q !== route.r)), true); break;
    case 'paddle': { const lk = lakeNear(); if (!lk) { ch.done = true; break; } ch.started = true; startPaddle(lk); break; }
    case 'camp': ch.started = true; startCamp(); break;
  }
}

// ───────────────────────────────── wildlife: deer, rabbits, foxes, eagles, parrots, the odd jumping fish
const WILD = { list: [], t: 0, spotted: null, lastSpot: -99 };
const wm = (n, hex) => mats[n] || tm(n, hex);
function makeAnimal(kind) {
  const root = grp(), body = grp(); root.add(body); const legs = []; let head = null, tail = null, wings = null;
  if (kind === 'deer' || kind === 'fox' || kind === 'rabbit') {
    const C = { deer: ['deerFur', '#a0703f', 'deerBelly', '#efe3cc'], fox: ['foxFur', '#e0782a', 'foxBelly', '#f6efe4'], rabbit: ['rabFur', '#9c8a76', 'rabBelly', '#efe7dc'] }[kind];
    const fur = wm(C[0], C[1]), bel = wm(C[2], C[3]), dk = wm('wildDark', '#26201c');
    const S = { deer: [0.2, 0.5, 0.95, 0.5], fox: [0.13, 0.36, 0.48, 0.2], rabbit: [0.12, 0.12, 0.26, 0.1] }[kind]; // body r, len, hip height, leg len
    body.position.y = S[2];
    const tor = mesh(cap(S[0], S[1], 10), fur); tor.rotation.x = Math.PI / 2; body.add(tor);
    head = grp(0, S[0] * (kind === 'deer' ? 2.6 : 1.1), S[1] / 2 + S[0] * (kind === 'deer' ? 0.9 : 1.1)); body.add(head);
    if (kind === 'deer') { const nk = mesh(cap(0.09, 0.4, 8), fur, 0, -0.25, -0.1); nk.rotation.x = 0.5; head.add(nk); }
    const hd = mesh(new THREE.SphereGeometry(S[0] * 0.75, 10, 8), fur); hd.scale.set(0.85, 0.85, 1.3); head.add(hd);
    head.add(mesh(new THREE.SphereGeometry(S[0] * 0.18, 6, 5), dk, 0, -0.02, S[0] * 0.95, false));
    for (const sd of [1, -1]) {
      if (kind === 'rabbit') { const e = mesh(cap(0.024, 0.13, 6), fur, 0.04 * sd, 0.15, -0.03, false); e.rotation.set(-0.3, 0, -0.18 * sd); head.add(e); }
      else { const e = mesh(new THREE.ConeGeometry(S[0] * 0.32, S[0] * 0.7, 4), kind === 'fox' ? fur : fur, S[0] * 0.45 * sd, S[0] * 0.6, -0.02); e.rotation.z = -0.4 * sd; head.add(e); }
      if (kind === 'deer' && Math.random() < 0.5) { for (const a of [0, 0.5]) { const an = mesh(new THREE.CylinderGeometry(0.015, 0.025, 0.32, 4), wm('antler', '#d9c7a3'), 0.07 * sd + a * 0.05 * sd, 0.3 + a * 0.08, -0.02 - a * 0.08, false); an.rotation.z = -0.45 * sd; an.rotation.x = -a; head.add(an); } }
    }
    for (const [x, z] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) { const l = grp(S[0] * 0.55 * x, -S[0] * 0.4, (S[1] / 2) * z * 0.9); l.add(mesh(cap(S[0] * 0.2, S[3], 6), kind === 'fox' ? dk : fur, 0, -S[3] / 2 - 0.02, 0)); body.add(l); legs.push(l); }
    tail = grp(0, S[0] * 0.3, -S[1] / 2 - S[0] * 0.6); body.add(tail);
    if (kind === 'fox') { tail.rotation.x = 0.45; const t = mesh(cap(0.075, 0.26, 8), fur, 0, 0, -0.19); t.rotation.x = Math.PI / 2; tail.add(t); tail.add(mesh(new THREE.SphereGeometry(0.075, 8, 6), bel, 0, 0, -0.4)); }
    else tail.add(mesh(new THREE.SphereGeometry(kind === 'deer' ? 0.07 : 0.06, 8, 6), bel));
    const bl = mesh(new THREE.SphereGeometry(S[0] * 0.8, 8, 6), bel, 0, -S[0] * 0.35, S[1] * 0.15); bl.scale.set(0.9, 0.6, 1.4); body.add(bl);
  } else { // birds: eagle soars, parrots flap
    const eagle = kind === 'eagle', bc = eagle ? wm('eagle', '#4a3424') : wm('parrot' + (Math.random() < 0.5 ? 'R' : 'B'), Math.random() < 0.5 ? '#d8352a' : '#2a6fdb');
    const tor = mesh(cap(eagle ? 0.16 : 0.09, eagle ? 0.45 : 0.25, 8), bc); tor.rotation.x = Math.PI / 2; body.add(tor);
    head = mesh(new THREE.SphereGeometry(eagle ? 0.14 : 0.08, 8, 6), eagle ? wm('eagleHead', '#f2efe6') : bc, 0, 0.04, eagle ? 0.36 : 0.2); body.add(head);
    head.add(mesh(new THREE.ConeGeometry(eagle ? 0.05 : 0.04, 0.12, 5), wm('beak', '#f2b632'), 0, -0.02, eagle ? 0.14 : 0.09, false).rotateX(Math.PI / 2));
    wings = [];
    for (const sd of [1, -1]) { const w = grp(sd * 0.1, 0.05, 0); const wi = mesh(new THREE.BoxGeometry(eagle ? 1.1 : 0.45, 0.03, eagle ? 0.38 : 0.2), bc, sd * (eagle ? 0.55 : 0.22), 0, 0); w.add(wi); body.add(w); wings.push(w); }
    if (!eagle) { const t = mesh(new THREE.BoxGeometry(0.06, 0.02, 0.3), wm('parrotT', '#f2b632'), 0, 0, -0.28); body.add(t); }
  }
  root.traverse(o => { if (o.isMesh) o.castShadow = true; });
  scene.add(root);
  return { kind, root, body, legs, head, tail, wings, x: 0, y: 0, z: 0, h: Math.random() * 6.28, v: 0, state: 'graze', t: 0, next: rand(2, 6), ph: Math.random() * 6, cx: 0, cz: 0, r: 0, alt: 0, spotted: false };
}
const WILD_FOR = { forest: ['deer', 'deer', 'rabbit', 'eagle'], jungle: ['parrot', 'parrot', 'deer'], desert: ['rabbit', 'eagle'], snow: ['fox', 'fox', 'eagle'] };
function spawnAnimal() {
  for (let k = 0; k < 6; k++) {
    const a = heading + rand(-1.8, 1.8), d = rand(35, 65), x = P.x + Math.sin(a) * d, z = P.z + Math.cos(a) * d, g = groundAt(x, z);
    if (g < WATER + 0.5) continue;
    const kind = pick(WILD_FOR[dominant(biomeAt(x, z))]); const n = kind === 'deer' ? (Math.random() < 0.6 ? 3 : 2) : 1;
    for (let i = 0; i < n; i++) {
      const A = makeAnimal(kind); A.x = x + rand(-3, 3); A.z = z + rand(-3, 3); A.y = groundAt(A.x, A.z);
      if (kind === 'eagle' || kind === 'parrot') { A.cx = x; A.cz = z; A.r = kind === 'eagle' ? rand(16, 28) : 0; A.alt = kind === 'eagle' ? rand(20, 32) : rand(7, 12); A.state = 'fly'; A.v = kind === 'eagle' ? rand(6, 8) : 7; A.h = rand(0, 6.28); }
      WILD.list.push(A);
    }
    return;
  }
}
function removeAnimal(i) { const A = WILD.list[i]; scene.remove(A.root); A.root.traverse(o => { if (o.isMesh && o.geometry) o.geometry.dispose(); }); WILD.list.splice(i, 1); }
function updateWild(dt) {
  WILD.t -= dt;
  const busy = B.mode === 'ski' || B.mode === 'lift' || B.mode === 'toLift' || (B.mode === 'route' && route && route.mult >= 10);
  if (WILD.t < 0) { WILD.t = 3; if (!busy && WILD.list.length < 6 && Math.random() < 0.6) spawnAnimal(); }
  for (let i = WILD.list.length - 1; i >= 0; i--) {
    const A = WILD.list[i], dx = A.x - P.x, dz = A.z - P.z, d = Math.hypot(dx, dz);
    if (d > 140) { removeAnimal(i); continue; }
    A.t += dt; A.ph += dt * (2 + A.v * 2);
    if (A.state === 'fly') {
      if (A.kind === 'eagle') { A.h += A.v / A.r * dt; A.x = A.cx + Math.sin(A.h) * A.r; A.z = A.cz + Math.cos(A.h) * A.r; const gy = groundAt(A.cx, A.cz); A.y = lerp(A.y || gy + A.alt, Math.max(gy, WATER) + A.alt + Math.sin(A.t * 0.3) * 2, dt);
        A.root.rotation.set(0, A.h + Math.PI / 2, -0.35); const fl = Math.sin(A.t * 0.4) > 0.85 ? Math.sin(A.ph * 3) * 0.5 : 0.08; A.wings[0].rotation.z = fl; A.wings[1].rotation.z = -fl; }
      else { A.x += Math.sin(A.h) * A.v * dt; A.z += Math.cos(A.h) * A.v * dt; A.h += Math.sin(A.t * 0.7) * 0.4 * dt; A.y = lerp(A.y || groundAt(A.x, A.z) + A.alt, Math.max(groundAt(A.x, A.z), WATER) + A.alt + Math.sin(A.t * 2) * 0.6, dt * 2);
        A.root.rotation.set(0, A.h, 0); const fl = Math.sin(A.ph * 4) * 0.8; A.wings[0].rotation.z = fl; A.wings[1].rotation.z = -fl; }
      A.root.position.set(A.x, A.y, A.z); continue;
    }
    // ground animals: graze, wander a few steps, bolt when he (or the dog) gets close
    const dd = dog.hidden ? 1e9 : Math.hypot(A.x - dog.x, A.z - dog.z), near = Math.min(d, dd);
    const shy = A.kind === 'deer' ? 13 : A.kind === 'fox' ? 10 : 8;
    if (near < shy && A.state !== 'flee') { A.state = 'flee'; A.t = 0; A.h = Math.atan2(A.x - (d < dd ? P.x : dog.x), A.z - (d < dd ? P.z : dog.z)) + rand(-0.4, 0.4); }
    let tv = 0;
    if (A.state === 'flee') { tv = { deer: 9, fox: 7, rabbit: 7 }[A.kind]; if (A.t > 4 && near > shy * 2) { A.state = 'graze'; A.t = 0; A.next = rand(2, 5); } }
    else if (A.state === 'walk') { tv = A.kind === 'fox' ? 1.8 : 1.1; if (A.t > A.next) { A.state = 'graze'; A.t = 0; A.next = rand(3, 8); } }
    else if (A.t > A.next) { A.state = 'walk'; A.t = 0; A.next = rand(1.5, 4); A.h += rand(-1.2, 1.2); }
    A.v = lerp(A.v, tv, 1 - Math.exp(-dt * 4));
    const nx = A.x + Math.sin(A.h) * A.v * dt, nz = A.z + Math.cos(A.h) * A.v * dt;
    if (groundAt(nx, nz) > WATER + 0.3) { A.x = nx; A.z = nz; } else A.h += 2.5 * dt;
    const hop = A.kind === 'rabbit' || (A.kind === 'deer' && A.state === 'flee') ? Math.abs(Math.sin(A.ph * 1.3)) * (A.kind === 'deer' ? 0.5 : 0.25) * clamp(A.v, 0, 1) : 0;
    A.y = groundAt(A.x, A.z) + hop; A.root.position.set(A.x, A.y, A.z); A.root.rotation.y = A.h;
    const run = clamp(A.v / 3, 0, 1), sw = Math.sin(A.ph);
    A.legs.forEach((l, k) => { l.rotation.x = (k % 3 === 0 ? sw : -sw) * 0.9 * run; });
    if (A.head) A.head.rotation.x = A.state === 'graze' ? lerp(A.head.rotation.x, A.kind === 'deer' ? 1.0 : 0.5, dt * 2) : lerp(A.head.rotation.x, 0, dt * 4);
    if (A.tail) A.tail.rotation.y = Math.sin(A.t * 6) * 0.3;
  }
  // the dog notices animals: he stops, points, the dog barks
  if (B.mode === 'wander' && FLOW.ch && (FLOW.ch.type === 'explore' || FLOW.ch.type === 'travel') && B.clock - WILD.lastSpot > 40) {
    const A = WILD.list.find(a => !a.spotted && a.state !== 'flee' && Math.hypot(a.x - P.x, a.z - P.z) < 30 && (a.kind !== 'eagle' || Math.random() < 0.3));
    if (A) { A.spotted = true; WILD.lastSpot = B.clock; WILD.spotted = A; startAct('spot'); say(pick(['the dog spotted a ', 'look! a ', 'shh. there\'s a ']) + (A.kind === 'parrot' ? 'parrot' : A.kind)); sfx.bark(); }
  }
}
// fish jumping on the lake
const fish = mesh(cap(0.08, 0.22, 6), tm('fish', '#c8d4dc')); fish.rotation.order = 'YXZ'; fish.visible = false; scene.add(fish);
const FISH = { t: -1, x: 0, z: 0, h: 0 };
function updateFish(dt) {
  if (FISH.t < 0) { if (B.mode === 'paddle' && PAD.phase === 'paddle' && Math.random() < dt / 5) { const a = heading + rand(-1.2, 1.2), d = rand(4, 9); FISH.x = P.x + Math.sin(a) * d; FISH.z = P.z + Math.cos(a) * d; if (groundAt(FISH.x, FISH.z) < WATER - 0.6) { FISH.t = 0; FISH.h = rand(0, 6.28); fish.visible = true; for (let i = 0; i < 6; i++) spray.emit(FISH.x, WATER, FISH.z, rand(-1, 1), rand(1, 2.4), rand(-1, 1), 0.5, 0.12); } } return; }
  FISH.t += dt; const u = FISH.t / 0.8;
  fish.position.set(FISH.x + Math.sin(FISH.h) * u * 1.2, WATER + Math.sin(u * Math.PI) * 1.1, FISH.z + Math.cos(FISH.h) * u * 1.2); fish.rotation.set(Math.PI / 2 - (u - 0.5) * 2.4, FISH.h, 0);
  if (u >= 1) { fish.visible = false; FISH.t = -1; for (let i = 0; i < 6; i++) spray.emit(fish.position.x, WATER, fish.position.z, rand(-1, 1), rand(1, 2), rand(-1, 1), 0.5, 0.12); if (Math.random() < 0.5) say(pick(['fish!', 'the dog nearly jumped in after that fish'])); }
}

// ───────────────────────────────── evening camp: pitch the tent, fire, dinner, stars, sleep (time-lapse), sunrise coffee, pack up
const CAMP = { stage: null, t: 0, tent: null, pot: null, inside: false, fx: 0, fz: 0 };
function buildTent() {
  const g = grp(), fab = tm('tent', '#79021D'), fly = tm('tentFly', '#e8742c'), dk = tm('tentDoor', '#2a1d22');
  const body = mesh(new THREE.ConeGeometry(1.3, 1.5, 4), fab, 0, 0.75, 0); body.rotation.y = Math.PI / 4; body.scale.set(1, 1, 1.45); g.add(body);
  const stripe = mesh(new THREE.ConeGeometry(0.62, 0.72, 4), fly, 0, 1.14, 0); stripe.rotation.y = Math.PI / 4; stripe.scale.set(1.02, 1, 1.47); g.add(stripe);
  const door = mesh(new THREE.ConeGeometry(0.5, 0.95, 3), dk, 0, 0.47, 0.72, false); door.scale.set(1, 1, 0.12); door.rotation.x = -0.56; g.add(door);
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), new THREE.MeshBasicMaterial({ color: 0xfff1c0 })); lamp.position.set(0.35, 0.95, 0.95); g.add(lamp); g.userData.lamp = lamp;
  return g;
}
function campSpot() { // somewhere flat-ish and dry close by
  let best = null;
  for (let i = 0; i < 24; i++) { const a = i / 24 * Math.PI * 2, r = rand(3, 14), x = P.x + Math.sin(a) * r, z = P.z + Math.cos(a) * r, h = groundAt(x, z); if (h < WATER + 0.8) continue; const [gx, gz] = gradAt(x, z, 2); const sl = Math.hypot(gx, gz) + r * 0.01; if (!best || sl < best.sl) best = { x, z, sl }; }
  return best || { x: P.x, z: P.z };
}
function startCamp() {
  resetModes(); const sp = campSpot(); P.x = sp.x; P.z = sp.z; P.y = groundAt(P.x, P.z);
  B.mode = 'camp'; B.t = 0; FLOW.campedAt = B.clock; CAMP.stage = 'pitch'; CAMP.t = 0; CAMP.inside = false;
  heading = openDir([12, 30, 60]); const fx = Math.sin(heading), fz = Math.cos(heading);
  CAMP.fx = P.x + fx * 1.7; CAMP.fz = P.z + fz * 1.7;
  if (CAMP.tent) disposeObj(CAMP.tent);
  CAMP.tent = buildTent(); const tx = P.x - fz * 2.6 - fx * 0.6, tz = P.z + fx * 2.6 - fz * 0.6;
  CAMP.tent.position.set(tx, groundAt(tx, tz) - 0.05, tz); CAMP.tent.rotation.y = Math.atan2(CAMP.fx - tx, CAMP.fz - tz); CAMP.tent.scale.setScalar(0.01); scene.add(CAMP.tent);
  poof(P, 10); setOutfit(randomFit(B.biome)); say('pitching the tent'); camShot('side');
}
function campStage(name, line, shot) { CAMP.stage = name; CAMP.t = 0; if (line) say(line); if (shot) camShot(shot, true); }
function campThink(dt) {
  CAMP.t += dt; const h = hourNow(), late = h >= 22 || h < 5;
  switch (CAMP.stage) {
    case 'pitch': { const u = clamp(CAMP.t / 5, 0, 1), e = 1 + Math.sin(u * Math.PI * 2.5) * (1 - u) * 0.25; CAMP.tent.scale.set(u * e, u * e, u * e); if (Math.floor(CAMP.t / 0.7) !== Math.floor((CAMP.t - dt) / 0.7) && u < 1) sfx.thud(0.25);
      if (CAMP.t > 6) { heading = Math.atan2(CAMP.fx - P.x, CAMP.fz - P.z); campStage('fire', 'lighting a fire', 'front'); } break; }
    case 'fire': if (CAMP.t > 2 && !fire) { fire = makeFire(); fire.position.set(CAMP.fx, groundAt(CAMP.fx, CAMP.fz), CAMP.fz); scene.add(fire); poof(fire.position, 8, 0xffc070); }
      if (CAMP.t > 4.5) late ? campStage('stars', 'lying back for the stars', 'sky') : campStage('cook', pick(['cooking dinner: dehydrated pad thai', 'dinner: noodles + hot sauce', 'boiling water for ramen']), 'orbit'); break;
    case 'cook': if (!CAMP.pot) { CAMP.pot = mesh(new THREE.CylinderGeometry(0.17, 0.15, 0.2, 10), mats.potM || (mats.potM = tm('pot', '#3a3d42')), CAMP.fx, groundAt(CAMP.fx, CAMP.fz) + 0.55, CAMP.fz); scene.add(CAMP.pot); }
      if (Math.random() < dt * 6) breath.emit(CAMP.fx + rand(-0.08, 0.08), CAMP.pot.position.y + 0.15, CAMP.fz + rand(-0.08, 0.08), rand(-0.1, 0.1), 0.5, rand(-0.1, 0.1), 1.4, 0.12);
      if (CAMP.t > 16) { scene.remove(CAMP.pot); CAMP.pot = null; campStage('chill', pick(['sitting by the fire with the dog', 'fire + dog + nothing to do', 'the dog has claimed the warm spot']), 'front'); } break;
    case 'chill': if (Math.random() < dt / 9) say(pick(['listening to the fire', 'the dog is asleep already', 'thinking about tomorrow\'s route', 'one more log on the fire', 'marshmallow: perfectly golden']));
      if (CAMP.t > 26 || (h >= 21.6 && CAMP.t > 10) || late) { heading = openDir([30, 70, 120]); campStage('stars', 'lying back, counting stars', 'sky'); } break;
    case 'stars': if ((CAMP.t > 16 && (h >= 22.5 || h < 5)) || CAMP.t > 40) { CAMP.inside = true; G.root.visible = false; poof(P, 8); FLOW.timeK = 14; campStage('sleep', 'lights out. zzz', 'wide'); } break;
    case 'sleep': if (fire) { const k = Math.max(0, 1 - CAMP.t / 3); fire.scale.setScalar(Math.max(0.01, k)); if (k <= 0) { scene.remove(fire); fire = null; } }
      CAMP.tent.userData.lamp.visible = CAMP.t < 2.5;
      if (Math.random() < dt / 3) say(pick(['zzz', 'zzz (the dog is snoring)', 'zzzz']));
      if (CAMP.t > 3 && h >= 5.4 && h < 12) { FLOW.timeK = 1; CAMP.inside = false; G.root.visible = true; const fx = Math.sin(heading), fz = Math.cos(heading); P.x = CAMP.tent.position.x + fx * 1.4; P.z = CAMP.tent.position.z + fz * 1.4; heading = openDir([30, 70, 120]); poof(P, 8); campStage('wake', pick(['sunrise. big stretch.', 'morning! stretching it out']), 'front'); } break;
    case 'wake': if (CAMP.t > 4) { G.mug.visible = true; campStage('coffee', 'sunrise coffee', 'orbit'); } break;
    case 'coffee': if (CAMP.t > 9) { G.mug.visible = false; campStage('pack', 'packing up camp', 'side'); } break;
    case 'pack': { const u = clamp(1 - CAMP.t / 2.5, 0, 1); CAMP.tent.scale.setScalar(Math.max(0.01, u)); if (CAMP.t > 3) { poof(CAMP.tent.position, 14); disposeObj(CAMP.tent); CAMP.tent = null; CAMP.stage = null; B.mode = 'wander'; B.t = 0; say('new day. let\'s go.'); camShot('chase'); } break; }
  }
  return { forced: true, ground: groundAt(P.x, P.z) };
}
function campAnim(dt) {
  const t = CAMP.t;
  switch (CAMP.stage) {
    case 'pitch': case 'fire': pose({ hipY: HIP - 0.34, spineX: 0.7, headX: 0.2, thighLx: -1.5, thighRx: -0.6, kneeL: 2.2, kneeR: 1.6, footL: -0.6, footR: 0.4, shLx: -1.2 + Math.max(0, Math.sin(t * 9)) * -0.8, shRx: -0.9, elL: -0.4, elR: -0.6 }); break;
    case 'cook': case 'chill': case 'coffee': animate('coffee', CAMP.stage === 'coffee' ? t : 0.0, 0); if (CAMP.stage !== 'coffee') { JT.shRx = -0.7; JT.elR = -0.5; JT.shLx = -0.7; JT.elL = -0.5; JT.headY = Math.sin(t * 0.4) * 0.25; } break;
    case 'stars': animate('stargaze', t, 0); break;
    case 'wake': animate('yoga', t, 0); JT.thighRz = 0; JT.kneeR = 0; JT.footR = 0; break;
    default: animate('idle', B.clock, 0);
  }
  applyJoints(dt);
}

// ───────────────────────────────── kayaking: walk to the shore, paddle lazy loops, the dog rides up front
const kayak = (() => {
  const g = grp(), hull = tm('kayak', '#f2b632'), dk = tm('kayakDk', '#1e1e22'), pad = tm('paddle', '#2a6fdb');
  const h = mesh(cap(0.32, 2.6, 12), hull, 0, 0.12, 0); h.rotation.x = Math.PI / 2; h.scale.set(1, 1, 0.45); g.add(h);
  const ck = mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.06, 14), dk, 0, 0.27, -0.25, false); ck.scale.set(1, 1, 1.5); g.add(ck);
  const paddle = grp(0, 0.95, 0.35); const shaft = mesh(new THREE.CylinderGeometry(0.022, 0.022, 2.1, 6), mats.pole); shaft.rotation.z = Math.PI / 2; paddle.add(shaft);
  for (const sd of [1, -1]) { const b = mesh(new THREE.BoxGeometry(0.36, 0.03, 0.16), pad, 1.05 * sd, 0, 0); paddle.add(b); }
  g.add(paddle); g.userData.paddle = paddle; g.visible = false; scene.add(g); return g;
})();
const PAD = { t: 0, lake: null, phase: 'walk' };
function startPaddle(lk) { resetModes(); B.mode = 'paddle'; B.t = 0; PAD.lake = lk; PAD.phase = 'walk'; PAD.t = 0; camShot('wide'); }
function paddleThink(dt) {
  PAD.t += dt; const g = groundAt(P.x, P.z);
  if (PAD.phase === 'walk') {
    heading += clamp(angDiff(heading, Math.atan2(PAD.lake.x - P.x, PAD.lake.z - P.z)), -2 * dt, 2 * dt);
    if (PAD.t > 75) { B.mode = 'wander'; B.t = 0; return { targetSpeed: 0, ground: g }; } // couldn't reach it
    if (g < WATER + 0.15) { PAD.phase = 'paddle'; PAD.t = 0; kayak.visible = true; poof(P, 12, 0xbfe3ff); setOutfit(OUTFITS[pick([0, 1, 3, 6])]); say(pick(['kayak out. dog in front.', 'paddling out on the lake', 'calm water. perfect.'])); camShot('side'); PAD.want = heading; }
    return { targetSpeed: 3.2, ground: g };
  }
  if (PAD.phase === 'paddle') {
    if (Math.random() < dt / 4) PAD.want += rand(-0.8, 0.8);
    // stay on deep-ish water: look ahead and turn away from the shore
    for (const o of [0, 0.5, -0.5, 1, -1, 1.6, -1.6, 2.4, -2.4, Math.PI]) { const a = PAD.want + o; if (groundAt(P.x + Math.sin(a) * 9, P.z + Math.cos(a) * 9) < WATER - 0.7 && groundAt(P.x + Math.sin(a) * 4, P.z + Math.cos(a) * 4) < WATER - 0.5) { PAD.want = a; break; } }
    heading += clamp(angDiff(heading, PAD.want), -0.7 * dt, 0.7 * dt);
    const v = 2.0 + Math.sin(PAD.t * 2.4 * 2) * 0.25; P.x += Math.sin(heading) * v * dt; P.z += Math.cos(heading) * v * dt; speed = v; stats.dist += v * dt;
    if (Math.random() < dt * 3) spray.emit(P.x - Math.sin(heading) * 1.4, WATER + 0.05, P.z - Math.cos(heading) * 1.4, rand(-0.3, 0.3), rand(0.2, 0.6), rand(-0.3, 0.3), 0.6, 0.12);
    if (Math.random() < dt / 10) say(pick(['paddle, paddle, glide', 'the dog is the captain now', 'zero waves. full zen.', 'spotted a fish. probably.']));
    if (PAD.t > 42) { PAD.phase = 'ashore'; PAD.t = 0; say('heading back to shore'); }
  } else { // find the closest bank and paddle to it
    if (!PAD.shore || PAD.t < 0.1) { let best = null; for (let r = 6; r <= 120 && !best; r += 6) for (let i = 0; i < 24; i++) { const a = i / 24 * Math.PI * 2; if (groundAt(P.x + Math.sin(a) * r, P.z + Math.cos(a) * r) > WATER + 0.6) { best = a; break; } } PAD.shore = best ?? heading; }
    heading += clamp(angDiff(heading, PAD.shore), -0.9 * dt, 0.9 * dt);
    P.x += Math.sin(heading) * 2.2 * dt; P.z += Math.cos(heading) * 2.2 * dt; speed = 2.2;
    if (g > WATER - 0.3 || PAD.t > 70) { kayak.visible = false; PAD.shore = null; poof(P, 12, 0xbfe3ff); B.mode = 'wander'; B.t = 0; say('back on dry land'); camShot('chase'); setOutfit(randomFit(B.biome)); return { targetSpeed: 0, ground: g }; }
  }
  const y = WATER - 0.05 + Math.sin(B.clock * 1.7) * 0.03;
  kayak.position.set(P.x, y - 0.1, P.z); kayak.rotation.set(Math.sin(B.clock * 1.3) * 0.03, heading, Math.sin(B.clock * 2.4 * 2) * 0.04);
  const pd = kayak.userData.paddle; pd.rotation.set(0, Math.sin(PAD.t * 2.4 * 2) * 0.35, Math.sin(PAD.t * 2.4 * 2) * 0.55);
  if (Math.abs(Math.sin(PAD.t * 2.4 * 2)) > 0.97 && Math.random() < 0.5) { const sd = Math.sign(Math.sin(PAD.t * 2.4 * 2)); spray.emit(P.x + Math.cos(heading) * 1.1 * sd, WATER, P.z - Math.sin(heading) * 1.1 * sd, rand(-0.4, 0.4), rand(0.6, 1.4), rand(-0.4, 0.4), 0.5, 0.1); }
  return { forced: true, ground: y + 0.05 };
}
function paddleAnim(dt) {
  if (PAD.phase === 'walk') { animate(speed > 0.3 ? 'run' : 'idle', B.clock, phase, { speed }); applyJoints(dt); return; }
  const w = Math.sin(PAD.t * 2.4 * 2);
  pose({ hipY: 0.2, spineX: 0.1, spineY: w * 0.35, thighLx: -1.45, thighRx: -1.45, kneeL: 0.25, kneeR: 0.25, footL: 0.9, footR: 0.9, shLx: -1.2 + w * 0.3, shRx: -1.2 - w * 0.3, shLz: 0.3, shRz: -0.3, elL: -0.7, elR: -0.7, headY: -w * 0.15 });
  applyJoints(dt);
}

function think(dt) {
  if (REAL) return realThink(dt);
  B.clock += dt; B.t += dt;
  const b = biomeAt(P.x, P.z), dom = dominant(b);
  if (dom !== B.biome) { if (B.pendingBiome !== dom) { B.pendingBiome = dom; B.pendingT = 0; } B.pendingT += dt; if (B.pendingT > 2.5) { B.biome = dom; B.biomeSince = B.clock; ui.biome.textContent = dom; } }
  else B.pendingBiome = null;
  const ground = groundAt(P.x, P.z), inWater = ground < WATER - 0.55;
  let targetSpeed = 0;
  switch (B.mode) {
    case 'wander': {
      if (B.clock > B.nextPick) { B.want += rand(-0.6, 0.6) * (B.seek ? 0.4 : 1); B.nextPick = B.clock + rand(4, 8); }
      if (B.seek) B.want = lerp(B.want, B.want + angDiff(B.want, B.seek.a), 0.04);
      const prevH = heading;
      heading += clamp(angDiff(heading, steer(B.want, false)), -2.4 * dt, 2.4 * dt);
      turnRate = lerp(turnRate, angDiff(prevH, heading) / Math.max(dt, 1e-3), 1 - Math.exp(-dt * 6));
      targetSpeed = inWater ? 2.2 : 4.6;
      if (Math.random() < dt / 16 && FLOW.ch && FLOW.ch.type === 'explore') say(wanderLine());
      flowThink(dt, inWater);
      break;
    }
    case 'climb': {
      const tx = B.target.x - P.x, tz = B.target.z - P.z, d = Math.hypot(tx, tz);
      heading += clamp(angDiff(heading, steer(Math.atan2(tx, tz), true)), -2 * dt, 2 * dt);
      targetSpeed = 3.4;
      if (d < 3.5 || B.t > 140) { B.mode = 'summit'; B.t = 0; say('summit! obligatory pose'); camShot('wide'); const fx = P.x + Math.sin(heading) * 1.2, fz = P.z + Math.cos(heading) * 1.2; addDecor(makeFlag(fx, groundAt(fx, fz) - 0.1, fz)); }
      break;
    }
    case 'summit': {
      if (B.intent === 'glide') {
        if (B.t > 3.2 && !G.wing.visible) { heading = openDir([30, 70, 120]); G.wing.visible = true; GL.inflate = 0; say('laying out the wing'); camShot('wide'); }
        if (G.wing.visible) GL.inflate = Math.min(1, GL.inflate + dt * 0.7);
        if (B.t > 5.6) { B.mode = 'glide'; B.t = 0; Object.assign(GL, { alt: P.y, phase: 'run', t: 0, thermal: 0, nextThermal: rand(5, 9), want: heading, land: 0 }); say(pick(['running off the edge. on purpose.', 'launching!', 'clear for take-off'])); camShot('side'); }
        break;
      }
      if (B.t > 3.2 && !piste?.fresh) { buildPiste(P.x, P.z, B.forceKind || undefined); B.forceKind = null; piste.fresh = true; say('terraforming a piste. as you do.'); camShot('drone'); }
      if (B.t > 5.2 && !G.skiL.visible) { poof(P, 22); setOutfit(OUTFITS[pick(SKI_FITS)]); G.packSkis.visible = false; showSkis(true); say('clicking into skis'); camShot('chase'); }
      if (B.t > 6.6) {
        B.mode = 'ski'; B.t = 0; stats.ski++; piste.fresh = false; S.ps = 0;
        Object.assign(S, { rail: null, out: 0, vy: 0, y: P.y, air: false, airT: 0, trick: null, grab: null, butter: null, spin: 0, flip: 0, stuck: 0, escape: null, crash: 0, stop: 0, landT: 0 });
        heading = Math.atan2(piste.dx, piste.dz); S.vx = Math.sin(heading) * 3; S.vz = Math.cos(heading) * 3; trackS.last = null;
        say(pick(['dropping in', 'sending it', 'full send, minimal skill']));
      }
      break;
    }
    case 'ski': return skiThink(dt);
    case 'camp': return campThink(dt);
    case 'paddle': return paddleThink(dt);
    case 'glide': return glideThink(dt);
    case 'toLift': {
      liftPoint(0, 1, _lp); const tx = _lp.x - P.x, tz = _lp.z - P.z, d = Math.hypot(tx, tz);
      heading += clamp(angDiff(heading, Math.atan2(tx, tz)), -3 * dt, 3 * dt); targetSpeed = Math.min(3.2, d);
      if (d < 1.5 || B.t > 25) { B.mode = 'lift'; B.t = 0; B.liftU = 0; myChair.visible = true; say(pick(['chairlift. best seat in the house', 'riding the chair up', 'lift lap. snack break.'])); camShot(pick(['side', 'wide', 'front'])); }
      break;
    }
    case 'lift': {
      B.liftU += dt * 9 / lift.total; liftPoint(B.liftU, 1, _lp);
      myChair.position.copy(_lp); myChair.rotation.y = lift.yaw;
      P.x = _lp.x; P.z = _lp.z; heading = lift.yaw;
      if (B.t > 8 && Math.random() < dt / 9) say(pick(['legs dangling. vibes immaculate.', 'checking the line from the chair', 'skis heavy, heart full', 'pointing at the jumps']));
      if (B.liftU >= 1) {
        myChair.visible = false; const p = carvePoint(piste, 3); P.x = p.x; P.z = p.z; heading = p.yaw; piste.laps++; piste.fresh = true;
        B.mode = 'summit'; B.intent = 'ski'; B.t = 5.2; say('hopping off at the top'); camShot('chase');
        return { forced: true, ground: groundAt(P.x, P.z) };
      }
      return { forced: true, ground: _lp.y - 0.62 };
    }
    case 'route': {
      const v = route.speed; // real race pace; the trail is squashed by the replay speed instead
      const p = carvePoint(route, route.s), ahead = carvePoint(route, route.s + 2);
      const grade = (groundAt(ahead.x, ahead.z) - groundAt(p.x, p.z)) / 2;
      speed = lerp(speed, v, 1 - Math.exp(-dt * 3));
      route.s = Math.min(route.L, route.s + speed * dt);
      const q = carvePoint(route, route.s), ny = groundAt(q.x, q.z);
      stats.dist += speed * dt; if (ny > P.y) stats.vert += ny - P.y;
      P.x = q.x; P.z = q.z;
      const prevH = heading; heading += angDiff(heading, q.yaw) * (1 - Math.exp(-dt * 6));
      turnRate = lerp(turnRate, angDiff(prevH, heading) / Math.max(dt, 1e-3), 1 - Math.exp(-dt * 6));
      anim = grade > 0.35 ? 'hike' : 'run';
      routeHud();
      if (B.t > 8 && Math.random() < dt / 14) say(pick(['replaying ' + route.r.name, `${(route.s / route.L * route.r.km).toFixed(1)} km in. feeling it.`, 'race pace (ish)', 'grabbing a gel at the aid station', 'Strava said this hurt. it did.']));
      if (route.s >= route.L) { B.mode = 'finish'; B.t = 0; say('finished ' + route.r.name); camShot('front'); B.routeDone = B.clock; renderRuns(); }
      return { targetSpeed: speed, ground: ny, forced: true };
    }
    case 'finish': if (B.t > 5) endReplay(); break;
    case 'act': {
      targetSpeed = (B.act === 'trip' && B.t < 0.6) ? 4.5 : (B.act === 'trip' && B.t < 1.0) ? 2 : 0;
      if (B.act === 'postcard' && B.t > 4 && !B.flashed) { B.flashed = true; const pl = snapAlbum(); say('postcard from ' + pl); }
      if (B.act === 'selfie' && B.t > 1.6 && !B.flashed) { B.flashed = true; sfx.shutter(); ui.flash.classList.add('on'); setTimeout(() => ui.flash.classList.remove('on'), 60); }
      if (B.act === 'fetch' && FETCH.phase === 4) { if (!FETCH.done) FETCH.done = B.t; if (B.t - FETCH.done > 1.2) { if (!B.fetched && Math.random() < 0.6) { B.fetched = true; FETCH.done = 0; startAct('fetch'); say('one more throw'); break; } B.fetched = false; FETCH.done = 0; endAct(); say(wanderLine()); break; } }
      if (B.t > ACTS[B.act].dur) { B.flashed = false; B.fetched = false; FETCH.done = 0; endAct(); say(wanderLine()); }
      break;
    }
  }
  return { targetSpeed, ground, inWater };
}

// ───────────────────────────────── animation (procedural pose targets)
const J = {}, JT = {};
const JOINTS = ['hipY', 'pivotY', 'moverX', 'moverZ', 'spineX', 'spineY', 'spineZ', 'headX', 'headY', 'headZ', 'thighLx', 'thighRx', 'thighLz', 'thighRz', 'kneeL', 'kneeR', 'footL', 'footR', 'shLx', 'shRx', 'shLz', 'shRz', 'elL', 'elR', 'squash'];
for (const j of JOINTS) J[j] = JT[j] = 0; J.hipY = JT.hipY = HIP;
function pose(o) { for (const j of JOINTS) JT[j] = 0; JT.hipY = HIP; Object.assign(JT, o); }
function animate(name, t, ph, extra = {}) {
  const s = Math.sin(ph), c = Math.cos(ph), lean = clamp(-turnRate * (extra.speed || 4) * 0.025, -0.35, 0.35);
  switch (name) {
    case 'idle': pose({ hipY: HIP + Math.sin(t * 2) * 0.006, shLz: 0.14, shRz: -0.14, elL: -0.2, elR: -0.2, headY: Math.sin(t * 0.5) * 0.4, headZ: Math.sin(t * 0.37) * 0.06, spineX: 0.02, squash: Math.sin(t * 2) * 0.01 }); break;
    case 'run': pose({
      hipY: HIP - 0.04 + Math.abs(c) * 0.07, spineX: 0.22, spineY: s * 0.14, headX: -0.15, headZ: -s * 0.05, moverZ: lean,
      thighLx: -s * 0.95 - 0.1, thighRx: s * 0.95 - 0.1, kneeL: 0.25 + 1.35 * Math.max(0, c), kneeR: 0.25 + 1.35 * Math.max(0, -c),
      footL: -0.2 * s, footR: 0.2 * s, shLx: s * 0.85, shRx: -s * 0.85, shLz: 0.12, shRz: -0.12, elL: -1.5, elR: -1.5, squash: Math.abs(c) * 0.05 - 0.02,
    }); break;
    case 'hike': pose({
      hipY: HIP - 0.04 + Math.abs(c) * 0.03, spineX: 0.45, headX: -0.32, moverZ: lean * 0.5,
      thighLx: -s * 0.55 - 0.35, thighRx: s * 0.55 - 0.35, kneeL: 0.35 + 0.8 * Math.max(0, c), kneeR: 0.35 + 0.8 * Math.max(0, -c),
      footL: 0.3, footR: 0.3, shLx: s * 0.5 - 0.2, shRx: -s * 0.5 - 0.2, shLz: 0.16, shRz: -0.16, elL: -0.6, elR: -0.6,
    }); break;
    case 'glide': pose({ hipY: HIP - 0.05, spineX: -0.15, headX: 0.1, headY: Math.sin(t * 0.6) * 0.5, thighLx: -1.45, thighRx: -1.45, kneeL: 1.35 + Math.sin(t * 2) * 0.1, kneeR: 1.35 - Math.sin(t * 2) * 0.1, footL: 0.2, footR: 0.2, shLx: -2.5, shRx: -2.5, shLz: 0.35, shRz: -0.35, elL: -0.5, elR: -0.5 }); break;
    case 'swim': pose({
      pivotY: 0.7, moverX: 1.35, headX: -0.9, thighLx: Math.sin(t * 12) * 0.3, thighRx: -Math.sin(t * 12) * 0.3, kneeL: 0.2, kneeR: 0.2,
      shLx: -((t * 5) % (Math.PI * 2)), shRx: -((t * 5 + Math.PI) % (Math.PI * 2)), elL: -0.3, elR: -0.3,
    }); break;
    case 'ski': {
      const air = extra.air, crouch = extra.crouch || 0;
      const lz = clamp(-turnRate * (extra.speed || 6) * 0.03, -0.6, 0.6);
      if (extra.grab) { // tucked grab, the reaching hand and lean change per grab
        const tuck = { hipY: HIP - 0.3, spineX: 0.75, headX: -0.4, thighLx: -1.4, thighRx: -1.4, kneeL: 2.0, kneeR: 2.0, footL: -0.6, footR: -0.6, shLx: -0.2, shLz: 0.3, elL: -0.2, shRx: -0.4, shRz: -0.3, elR: -0.3 };
        const v = { mute: { shLx: -1.0, shLz: 1.2, shRz: -0.9, elR: -0.8 }, japan: { shLx: -1.1, shLz: 1.3, moverZ: 0.35, spineY: 0.4, kneeL: 2.3, shRz: -1.3, shRx: 0.3 }, safety: { shRx: -1.0, shRz: -1.2, shLz: 0.9 },
          tail: { shRx: 0.6, shRz: -0.5, elR: -0.2, spineY: -0.5, spineX: 0.55, shLz: 1.0 }, 'truck driver': { shLx: -1.0, shRx: -1.0, shLz: 0.25, shRz: -0.25, elL: -0.1, elR: -0.1 }, critical: { shLx: -0.9, shLz: 1.4, moverZ: -0.4, shRz: -1.4 } }[extra.grab] || {};
        pose({ ...tuck, ...v }); break;
      }
      if (extra.butter) { pose({ hipY: HIP - 0.24, spineX: -0.05, headX: -0.1, thighLx: -0.6, thighRx: -0.9, kneeL: 1.0, kneeR: 1.5, footL: -0.2, footR: -0.7, shLz: 1.1, shRz: -1.1, elL: -0.3, elR: -0.3 }); break; }
      if (air) { pose({ hipY: HIP - 0.2, spineX: 0.35, headX: -0.25, thighLx: -1.0, thighRx: -1.0, kneeL: 1.5, kneeR: 1.5, footL: -0.5, footR: -0.5, shLx: -0.4, shRx: -0.4, shLz: 1.0, shRz: -1.0, elL: -0.4, elR: -0.4 }); break; }
      pose({
        hipY: HIP - 0.17 - crouch * 0.12, spineX: 0.4 + crouch * 0.2, headX: -0.28, moverZ: lz,
        thighLx: -0.75 - crouch * 0.3, thighRx: -0.75 - crouch * 0.3, kneeL: 1.2 + crouch * 0.5, kneeR: 1.2 + crouch * 0.5, footL: -0.45, footR: -0.45, thighLz: 0.05, thighRz: -0.05,
        shLx: -0.55, shRx: -0.55, shLz: 0.28, shRz: -0.28, elL: -0.7, elR: -0.7, squash: -crouch * 0.05,
      }); break;
    }
    case 'skate': { const k = Math.sin(t * 6); pose({ hipY: HIP - 0.12, spineX: 0.5, thighLz: 0.1 + Math.max(0, k) * 0.45, thighRz: -0.1 - Math.max(0, -k) * 0.45, thighLx: -0.5, thighRx: -0.5, kneeL: 0.9, kneeR: 0.9, footL: -0.4, footR: -0.4, shLx: -0.9 + k * 0.6, shRx: -0.9 - k * 0.6, elL: -0.3, elR: -0.3 }); break; }
    case 'crash': { pose({ pivotY: 0.24, moverX: Math.PI / 2, moverZ: Math.sin(t * 3) * 0.3, shLx: -2.6, shRx: -2.2, shLz: 0.6, shRz: -0.8, elL: -0.3, elR: -0.6, thighLx: 0.4, thighRx: -0.3, kneeL: 1.2, kneeR: 0.5, thighLz: 0.4, headX: 0.3 }); break; }
    case 'celebrate': { const j = Math.abs(Math.sin(t * 5)); pose({ shLz: 2.6 + j * 0.2, shRz: -2.6 - j * 0.2, elL: -0.2, elR: -0.2, headX: -0.25, thighLx: -j * 0.3, thighRx: -j * 0.3, kneeL: j * 0.6, kneeR: j * 0.6, squash: j * 0.06 }); airY = j * 0.35; break; }
    case 'coffee': { const sip = Math.max(0, Math.sin(t * 0.9)) ** 3; pose({ hipY: 0.16, spineX: -0.18, thighLx: -1.45, thighRx: -1.45, kneeL: 0.25, kneeR: 0.12, thighLz: 0.12, thighRz: -0.12, footL: 1.2, footR: 1.3, shLx: 0.5, shLz: 0.45, elL: -0.1, shRx: lerp(-0.6, -1.3, sip), elR: lerp(-1.4, -2.35, sip), headX: lerp(0.1, -0.25, sip), headY: Math.sin(t * 0.4) * 0.3 }); break; }
    case 'fetch': { if (t < 0.75) pose({ shRx: lerp(-0.3, -2.9, t / 0.75), shRz: -0.3, elR: -0.8, spineX: -0.15, spineY: 0.3, shLz: 0.3, headX: -0.1 }); else if (t < 1.2) pose({ shRx: 0.6, shRz: -0.2, elR: -0.1, spineX: 0.25, spineY: -0.25, shLz: 0.3 }); else pose({ shLz: 0.14, shRz: -0.14, elL: -0.2, elR: -0.2, headY: Math.sin(t * 0.8) * 0.3, headX: -0.05, spineX: 0.02 }); break; }
    case 'yoga': { const w = Math.sin(t * 1.4) * 0.04; pose({ thighRz: -0.9, thighRx: -0.25, kneeR: 2.2, footR: -0.3, shLz: 2.95 + w, shRz: -2.95 - w, elL: -0.1, elR: -0.1, headX: -0.05, spineZ: w, hipY: HIP }); break; }
    case 'pushups': { const d = (Math.sin(t * 5) * 0.5 + 0.5); pose({ pivotY: 0.25 + d * 0.22, moverX: Math.PI / 2 - 0.12, shLx: -1.5, shRx: -1.5, elL: lerp(-0.1, -1.6, 1 - d), elR: lerp(-0.1, -1.6, 1 - d), shLz: 0.2, shRz: -0.2, headX: -0.5 }); break; }
    case 'wave': pose({ shRz: -2.7 + Math.sin(t * 9) * 0.3, elR: -0.3, shLz: 0.1, elL: -0.2, headZ: 0.15, headX: 0.05, spineZ: Math.sin(t * 9) * 0.04 }); break;
    case 'dance': { const b = Math.sin(t * 8); pose({ hipY: HIP - 0.04 + Math.abs(b) * 0.05, spineZ: Math.sin(t * 4) * 0.2, spineY: Math.sin(t * 4) * 0.3, shLx: -2.6 + Math.max(0, b) * 0.6, shRx: -2.6 + Math.max(0, -b) * 0.6, elL: -0.3, elR: -0.3, kneeL: 0.3 + Math.max(0, b) * 0.4, kneeR: 0.3 + Math.max(0, -b) * 0.4, thighLx: -0.15, thighRx: -0.15, headZ: Math.sin(t * 8) * 0.2, squash: Math.abs(b) * 0.06 }); break; }
    case 'jumpjacks': { const b = Math.abs(Math.sin(t * 5)); pose({ shLz: 0.2 + b * 2.6, shRz: -0.2 - b * 2.6, thighLz: b * 0.35, thighRz: -b * 0.35, kneeL: (1 - b) * 0.3, kneeR: (1 - b) * 0.3, squash: b * 0.05 }); airY = b * 0.25; break; }
    case 'selfie': pose({ shRx: -1.85, shRz: -0.35, elR: -0.25, shLx: -2.4, shLz: 0.5, elL: -2.0, headX: -0.2, headY: -0.3, headZ: 0.2, spineZ: 0.12, hipY: HIP - 0.02 }); break;
    case 'lookout': pose({ shRx: -2.3, shRz: -0.2, elR: -1.7, headY: Math.sin(t * 0.8) * 0.8, headX: -0.1, shLz: 0.1, spineY: Math.sin(t * 0.8) * 0.2 }); break;
    case 'stargaze': pose({ pivotY: 0.24, moverX: -Math.PI / 2, shLx: -2.9, shRx: -2.9, elL: -2.1, elR: -2.1, thighLx: -0.05, thighRx: 0.05, kneeL: 0.6, kneeR: 0.05, thighLz: 0.08 }); break;
    case 'nap': pose({ pivotY: 0.24, moverX: -Math.PI / 2, shLx: -2.9, shRx: -2.9, elL: -2.1, elR: -2.1, kneeL: 0.7, thighLx: -0.5, headY: 0.4 }); break;
    case 'angel': { const w = Math.sin(t * 4) * 0.5 + 0.5; pose({ pivotY: 0.22, moverX: -Math.PI / 2, shLz: 0.4 + w * 2.0, shRz: -0.4 - w * 2.0, thighLz: 0.1 + w * 0.45, thighRz: -0.1 - w * 0.45 }); break; }
  }
}
function applyJoints(dt, snap) {
  const k = snap ? 1 : 1 - Math.exp(-dt * 14);
  for (const j of JOINTS) J[j] += (JT[j] - J[j]) * k;
  G.mover.position.y = J.pivotY; G.mover.rotation.x = J.moverX; G.mover.rotation.z = J.moverZ;
  G.hips.position.y = J.hipY - J.pivotY; G.hips.scale.set(1 - J.squash * 0.5, 1 + J.squash, 1 - J.squash * 0.5);
  G.spine.rotation.set(J.spineX, J.spineY, J.spineZ); G.head.rotation.set(J.headX, J.headY, J.headZ);
  G.thighL.rotation.set(J.thighLx, 0, J.thighLz); G.thighR.rotation.set(J.thighRx, 0, J.thighRz);
  G.kneeL.rotation.x = J.kneeL; G.kneeR.rotation.x = J.kneeR; G.footL.rotation.x = J.footL; G.footR.rotation.x = J.footR;
  G.shL.rotation.set(J.shLx, 0, J.shLz); G.shR.rotation.set(J.shRx, 0, J.shRz); G.elL.rotation.x = J.elL; G.elR.rotation.x = J.elR;
}
function actAnim(t, dt) {
  const a = B.act;
  if (a === 'backflip') {
    if (t < 0.28) { pose({ hipY: HIP - 0.24, kneeL: 1.3, kneeR: 1.3, thighLx: -0.9, thighRx: -0.9, footL: -0.4, footR: -0.4, spineX: 0.35, shLx: 0.8, shRx: 0.8, squash: -0.08 }); airY = 0; applyJoints(dt); return; }
    if (t < 1.08) {
      const f = (t - 0.28) / 0.8; airY = Math.sin(f * Math.PI) * 1.9;
      pose({ pivotY: 0.75, moverX: -Math.PI * 2 * (f * f * (3 - 2 * f)), thighLx: -1.7, thighRx: -1.7, kneeL: 2.0, kneeR: 2.0, shLx: -1.0, shRx: -1.0, elL: -1.4, elR: -1.4, squash: 0.06 });
      applyJoints(0, true); return;
    }
    if (t < 1.35) { J.moverX = 0; JT.moverX = 0; airY = 0; pose({ hipY: HIP - 0.22, kneeL: 1.2, kneeR: 1.2, thighLx: -0.8, thighRx: -0.8, footL: -0.4, footR: -0.4, spineX: 0.3, shLz: 1.2, shRz: -1.2, squash: -0.1 }); applyJoints(dt); return; }
    animate('celebrate', t, 0); applyJoints(dt); return;
  }
  if (a === 'trip') {
    if (t < 0.6) animate('run', t, phase);
    else if (t < 2.3) pose({ pivotY: 0.24, moverX: Math.PI / 2, shLx: -2.9, shRx: -2.9, elL: -0.2, elR: -0.2, thighLx: 0.3, kneeL: 1.0, kneeR: 0.4, headX: 0.2 + Math.sin(t * 6) * 0.1 });
    else pose({ shLx: -0.3 + Math.sin(t * 14) * 0.3, shRx: -0.3, elL: -1.4, elR: -1.0, spineX: 0.25, headX: 0.35 });
  } else if (a === 'spot') { animate('idle', t, 0); JT.shRx = -1.55; JT.shRz = -0.15; JT.elR = 0; JT.headX = -0.05; JT.spineX = -0.05; }
  else if (a === 'postcard') { animate('coffee', 0, 0); JT.shRx = -0.2; JT.elR = -0.3; JT.shRz = -0.5; JT.shLx = 0.4; JT.headY = Math.sin(t * 0.3) * 0.3; JT.headX = -0.1; }
  else animate(a, t, phase);
  applyJoints(dt);
}

// ───────────────────────────────── camera: smooth springs, picker, free cam
const SHOTS = [
  ['chase', 'Chase', 'behind, classic'], ['low', 'Low follow', 'over the heels'], ['side', 'Side', 'tracking dolly'], ['front', 'Front', 'facing him'],
  ['drone', 'Drone', 'high and wide'], ['high', 'High chase', 'top-down-ish'], ['wide', 'Wide', 'tiny guy, big world'], ['orbit', 'Orbit', 'slow circle'], ['top', 'Top down', 'map view'], ['sky', 'Stargazer', 'him and the sky'],
];
const AUTO_W = {
  wander: { chase: 3, side: 2, front: 1.6, drone: 1.6, orbit: 1, low: 0.6, high: 1.2, wide: 0.6 },
  climb: { drone: 2, chase: 1.5, side: 1.5, high: 1.5, wide: 1 }, summit: { wide: 2, orbit: 2 }, ski: { chase: 3, side: 1.2, front: 1, drone: 1, low: 1 },
  lift: { side: 1.5, wide: 1.6, drone: 1.4, front: 1, orbit: 1 }, toLift: { chase: 1, side: 1 },
  glide: { drone: 2, side: 1.6, chase: 1.4, wide: 1.5, front: 0.8, orbit: 1 },
  route: { side: 2, drone: 1.6, chase: 1.5, front: 1.2, high: 1.2 }, real: { side: 2, drone: 2, chase: 1.6, front: 1, high: 1.4, wide: 1.4, orbit: 0.6 }, camp: { front: 1.5, orbit: 2, wide: 1.6, side: 1 }, paddle: { side: 2, wide: 1.6, drone: 1.4, orbit: 1.2, chase: 1 }, finish: { front: 2, orbit: 1 }, act: { front: 2, orbit: 1.5, side: 1 },
};
const cam = { pick: store.get('gorp.cam', 'auto'), shot: 'drone', t: 0, next: 10, off: V3(0, 20, -26), offV: V3(), tgt: V3(), tgtV: V3(), look: V3(), lookV: V3(), head: heading, orbitA: 0, blend: 2, side: 1, manual: null, beacon: false, bd: 1000, autoB: false };
const user = { zoom: 1, dragging: false, moved: 0, lx: 0, ly: 0 };
// beacon mode (real maps): follow from high up with the beacon over him. On by itself at 75× and up (the close-up
// detail can't stream in that fast); scroll / pinch out past the furthest shot, tap the beacon button or press B any time.
const FAST = 75, BEACON_MIN = 350, BEACON_MAX = 3000;
function camShot(name, urgent) { if (cam.pick !== 'auto' || cam.manual) return; if (name !== cam.shot) { cam.shot = name; cam.t = 0; cam.next = WATCH.on ? rand(14, 24) : rand(9, 16); cam.blend = WATCH.on ? (urgent ? 1.4 : 2.8) : urgent ? 0.6 : 1.6; cam.side = Math.random() < 0.5 ? 1 : -1; } }
const CINE = { wide: 1.6, drone: 1.3, orbit: 1.4, side: 1.2, front: 0.9, sky: 1, high: 0.6, chase: 0.35, low: 0.3, top: 0.1 };
function autoPick() { const W0 = AUTO_W[B.mode] || AUTO_W.wander, W = WATCH.on ? Object.fromEntries(Object.entries(W0).map(([k, v]) => [k, v * (CINE[k] ?? 1)])) : W0; let tot = 0; for (const v of Object.values(W)) tot += v; let r = Math.random() * tot; for (const [k, v] of Object.entries(W)) { r -= v; if (r <= 0) return k; } return 'chase'; }
function shotOffset(name, head, out) {
  const fx = Math.sin(head), fz = Math.cos(head), rx = fz, rz = -fx; let fwd = 0, up = 0, side = 0;
  const ski = B.mode === 'ski';
  switch (name) {
    case 'chase': fwd = ski ? -8.5 : -7; up = ski ? 3.2 : 2.3; break;
    case 'low': fwd = -3.4; up = 0.35; side = 0.9; break;
    case 'side': side = 8 * cam.side; fwd = 1; up = 1.6; break;
    case 'front': fwd = 5.5; up = 0.4; side = 1.2; break;
    case 'drone': fwd = -26; up = 19; side = 8; break;
    case 'high': fwd = -12; up = 13; break;
    case 'wide': fwd = -44; up = 18; side = 20; break;
    case 'top': fwd = -0.5; up = 13; break;
    case 'sky': fwd = -6.2; up = 0.5; side = 2.2; break;
    case 'orbit': return out.set(Math.sin(cam.orbitA) * 9, 3, Math.cos(cam.orbitA) * 9);
  }
  const k = B.mode === 'glide' && GL.phase !== 'run' ? 1.9 : 1; // pull back so the whole wing is in frame
  return out.set((fx * fwd + rx * side) * k, up * k + (k > 1 ? 1.5 : 0), (fz * fwd + rz * side) * k);
}
const _want = V3(), _tg = V3(), _lk = V3(), _lastP = V3().copy(P);
function updateCamera(dt) {
  cam.t += dt; cam.orbitA += dt * 0.3; cam.blend = Math.max(0, cam.blend - dt);
  if (cam.pick === 'auto' && !cam.manual && cam.t > cam.next) camShot(autoPick());
  const shot = cam.pick === 'auto' ? cam.shot : cam.pick;
  // follow the travel direction, not the twitchy heading
  const mdx = P.x - _lastP.x, mdz = P.z - _lastP.z; _lastP.copy(P);
  const moving = mdx * mdx + mdz * mdz > 1e-6 * dt;
  const travel = moving ? Math.atan2(mdx, mdz) : heading + extraSpin;
  const headTau = B.mode === 'ski' ? 0.7 : 1.1;
  cam.head += angDiff(cam.head, B.mode === 'act' || !moving ? heading : travel) * (1 - Math.exp(-dt / headTau));
  _tg.set(P.x, P.y + 1.0 + airY * 0.5 + (G.wing.visible ? 1.6 * GL.inflate : 0), P.z);
  damp3(cam.tgt, _tg, cam.tgtV, 0.1, dt);
  const portrait = camera.aspect < 1 ? Math.pow(1 / camera.aspect, 0.75) : 1;
  if (cam.manual) {
    const m = cam.manual; _want.set(Math.sin(m.yaw) * Math.cos(m.pitch), Math.sin(m.pitch), Math.cos(m.yaw) * Math.cos(m.pitch)).multiplyScalar(m.dist);
  } else { shotOffset(shot, cam.head, _want); _want.multiplyScalar(user.zoom * portrait);
    if (REAL && (RL.gs > 8 || cam.beacon)) { // flyover: the faster the race clock, the higher and further back we fly
      const fd = cam.beacon ? cam.bd * portrait : clamp(RL.gs * 5.5, 40, 1500) * user.zoom * portrait, side = Math.sin(B.clock * 0.05) * 0.35;
      _want.set(-Math.sin(cam.head + side) * fd * 0.8, fd * 0.55, -Math.cos(cam.head + side) * fd * 0.8);
    } }
  // keep the hills out of the way
  const minY = groundAt(cam.tgt.x + _want.x, cam.tgt.z + _want.z) + 0.8 - cam.tgt.y; if (_want.y < minY) _want.y = minY;
  for (let i = 1; i < 12; i++) { const f = i / 12;
    const qx = cam.tgt.x + _want.x * (1 - f), qz = cam.tgt.z + _want.z * (1 - f), qy = cam.tgt.y + _want.y * (1 - f), gq = groundAt(qx, qz) + 0.7;
    if (gq > qy) _want.y += (gq - qy) / (1 - f);
  }
  // don't park the camera inside a tree or boulder: lift it over anything too close
  { const wx = cam.tgt.x + _want.x, wz = cam.tgt.z + _want.z, wy = cam.tgt.y + _want.y;
    for (const o of nearbyObstacles(wx, wz)) { const rr = o.rock ? o.r * 1.3 + 0.8 : o.r * 1.4 + 0.6, d = Math.hypot(o.x - wx, o.z - wz); if (d < rr) { const top = groundAt(o.x, o.z) + (o.rock ? o.r * 1.6 + 1 : 6.5), lift = (top - wy) * sstep(rr, rr * 0.5, d); if (lift > 0) _want.y += Math.min(3, lift); } } }
  const st = cam.manual ? 0.12 : cam.blend > 0 ? 0.9 : 0.42;
  damp3(cam.off, _want, cam.offV, st, dt);
  camera.position.copy(cam.tgt).add(cam.off);
  const gy = groundAt(camera.position.x, camera.position.z) + 0.5; if (camera.position.y < gy) camera.position.y = gy;
  // the smoothed camera can lag behind into a hill's shadow: if the ground still cuts the line to him, rise now
  if (!cam.manual) { let need = 0; const cp = camera.position;
    for (let i = 1; i < 14; i++) { const f = i / 14, qx = lerp(cp.x, cam.tgt.x, f), qz = lerp(cp.z, cam.tgt.z, f), qy = lerp(cp.y, cam.tgt.y, f), gq = groundAt(qx, qz) + 0.6; if (gq > qy) need = Math.max(need, (gq - qy) / (1 - f)); }
    if (need > 0) { need = Math.min(need, 8); cp.y += need; cam.off.y += need; } }
  _lk.copy(cam.tgt); if (shot === 'sky' && !cam.manual) _lk.y += 2.6; // him at the bottom of frame, sky above
  damp3(cam.look, _lk, cam.lookV, 0.15, dt);
  camera.lookAt(cam.look);
  const fovWant = shot === 'wide' || shot === 'drone' ? 42 : shot === 'low' ? 62 : shot === 'sky' ? 72 : 50;
  camera.fov = lerp(camera.fov, fovWant, 1 - Math.exp(-dt * 1.5)); camera.updateProjectionMatrix();
}
function enterManual() {
  if (cam.manual) return;
  const o = camera.position.clone().sub(cam.tgt), d = clamp(o.length(), manualMin(), REAL ? BEACON_MAX : 120);
  cam.manual = { yaw: Math.atan2(o.x, o.z), pitch: Math.asin(clamp(o.y / d, -1, 1)), dist: d };
  $('free-pill').hidden = false; renderCams();
}
function leaveManual() { cam.manual = null; $('free-pill').hidden = true; cam.blend = 1.2; renderCams(); }
canvas.addEventListener('pointerdown', (e) => { user.dragging = true; user.moved = 0; user.lx = e.clientX; user.ly = e.clientY; canvas.setPointerCapture(e.pointerId); closePanels(); });
canvas.addEventListener('pointermove', (e) => {
  if (!user.dragging) return;
  const dx = e.clientX - user.lx, dy = e.clientY - user.ly; user.lx = e.clientX; user.ly = e.clientY; user.moved += Math.abs(dx) + Math.abs(dy);
  if (user.moved < 4) return;
  enterManual(); cam.manual.yaw -= dx * 0.006; cam.manual.pitch = clamp(cam.manual.pitch + dy * 0.004, -0.05, 1.45);
});
addEventListener('pointerup', () => { user.dragging = false; });
// zoom: free cam distance, else the shot's zoom; in real maps zooming out past the furthest shot goes to beacon mode
const manualMin = () => REAL && RL.mult >= FAST ? BEACON_MIN : 2.5;
function zoomBy(f) {
  if (cam.manual) { const d = cam.manual.dist * f; cam.manual.dist = clamp(d, manualMin(), REAL ? BEACON_MAX : 120); if (d < manualMin() && f < 1 && REAL) hintSlow(); return; }
  if (REAL && cam.beacon) { const d = cam.bd * f; if (d < BEACON_MIN && f < 1) { if (RL.mult >= FAST) { cam.bd = BEACON_MIN; hintSlow(); } else { setBeacon(false); user.zoom = 3; } return; } cam.bd = Math.min(d, BEACON_MAX); return; }
  const z = user.zoom * f; if (REAL && z > 3 && f > 1) { user.zoom = 3; setBeacon(true, false, BEACON_MIN * 1.6); return; }
  user.zoom = clamp(z, 0.4, 3);
}
let slowT = 0; function hintSlow() { if (performance.now() - slowT > 4000) { slowT = performance.now(); toast(`slow down below ${FAST}× to zoom in close`); } }
function setBeacon(v, auto = false, bd = 1000) {
  v = !!v && !!REAL; cam.autoB = v && auto; if (v === cam.beacon) return; cam.beacon = v; cam.blend = 1.6;
  if (v && cam.manual) leaveManual();
  if (v) cam.bd = auto ? (RL.mult >= 300 ? 1500 : 1000) : bd;
  const b = $('btn-beacon'); if (b) b.setAttribute('aria-pressed', String(v)); renderCams();
}
canvas.addEventListener('wheel', (e) => { zoomBy(1 + e.deltaY * 0.001); e.preventDefault(); }, { passive: false });
let pinch = null;
canvas.addEventListener('touchstart', (e) => { if (e.touches.length === 2) pinch = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY); }, { passive: true });
canvas.addEventListener('touchmove', (e) => { if (e.touches.length === 2 && pinch) { const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY); zoomBy(pinch / d); pinch = d; } }, { passive: true });

// ───────────────────────────────── panels
function closePanels(except) { for (const id of ['runs', 'cams', 'album']) if (id !== except) { $(id).hidden = true; $({ runs: 'btn-runs', cams: 'btn-cam', album: 'btn-album' }[id]).setAttribute('aria-expanded', 'false'); } }
function togglePanel(id, btn) { const el = $(id), open = el.hidden; closePanels(id); el.hidden = !open; $(btn).setAttribute('aria-expanded', String(open)); }
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => closePanels()));
function renderCams() {
  const list = $('cam-list'); list.innerHTML = '';
  const add = (id, label, sub, cls) => { const b = document.createElement('button'); b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(!cam.manual && !cam.beacon && cam.pick === id)); if (cls) b.className = cls; b.innerHTML = `${label}<small>${sub}</small>`; b.onclick = () => { cam.pick = id; store.set('gorp.cam', id); if (cam.manual) leaveManual(); if (cam.beacon && RL.mult < FAST) setBeacon(false); cam.blend = 1.4; if (id === 'auto') cam.next = 0; renderCams(); }; list.appendChild(b); };
  if (REAL) { const b = document.createElement('button'); b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(cam.beacon)); b.className = 'auto'; b.innerHTML = `Beacon<small>follow from high up (B)${RL.mult >= FAST ? ', on at ' + FAST + '× and up' : ''}</small>`; b.onclick = () => setBeacon(!cam.beacon); list.appendChild(b); }
  add('auto', 'Auto director', 'Claude picks the shots', 'auto');
  for (const [id, label, sub] of SHOTS) add(id, label, sub);
  $('cam-label').textContent = cam.beacon ? 'beacon' : cam.manual ? 'free cam' : cam.pick === 'auto' ? 'auto cam' : (SHOTS.find(s => s[0] === cam.pick) || [, 'cam'])[1].toLowerCase();
}
function sparkPath(alt) { const mn = Math.min(...alt), mx = Math.max(...alt), n = alt.length; return 'M' + alt.map((a, i) => `${(i / (n - 1) * 100).toFixed(1)} ${(28 - (a - mn) / Math.max(mx - mn, 1) * 26).toFixed(1)}`).join(' L'); }
function renderRuns() {
  const sp = $('speeds'); sp.innerHTML = '';
  for (const s of SPEEDS) { const b = document.createElement('button'); b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(s === (REAL ? RL.mult : replaySpeed))); b.textContent = s + '×'; b.onclick = () => { if (REAL) { setRealSpeed(s); return; } replaySpeed = s; store.set('gorp.speed', s); if (route && B.mode === 'route' && route.mult !== s) { const o = route; startRoute(o.r, P.x, P.z, heading, s, { dx: o.dx, dz: o.dz, A: o.A, w: o.w, f: o.s / o.L, y: P.y }); route.auto = o.auto; poof(P, 14, 0xffd2dc); say(s === 1 ? 'full-length trail, real time' : `trail squashed ${s}× shorter`); } renderRuns(); }; sp.appendChild(b); }
  const rl = $('real-list'); rl.innerHTML = '';
  const link = (href, on, name, sub, tag, cls = '') => { const a = document.createElement('a'); a.className = 'run real ' + cls + (on ? ' on' : ''); a.href = href; a.innerHTML = `<b>${esc(name)}${tag ? ` <i>${tag}</i>` : ''}</b><small>${esc(sub)}</small>`; rl.appendChild(a); };
  for (const r of REAL_RUNS) link('/?real=' + r.slug, REAL && REAL.slug === r.slug, r.name, r.sub, r.plan ? 'preview' : '');
  const up = (() => { try { return JSON.parse(localStorage.getItem('gorp.upload') || 'null'); } catch { return null; } })();
  if (up && up.spec) link('/?real=upload', REAL_SRC === 'upload', up.spec.name, up.spec.kind === 'plan' ? 'your route · race preview' : 'your run · real pace', 'yours');
  if (REAL_SRC === 'shared') link(location.search, true, REAL.data.name, REAL.data.sub + ' · shared with you', 'shared');
  if (PRIV) { const h = document.createElement('p'); h.className = 'hint'; h.textContent = 'Xavier\'s runs (unlocked in this browser)'; rl.appendChild(h); for (const r of PRIV) link('/?real=' + r.slug, REAL && REAL.slug === r.slug, r.name, r.sub, r.plan ? 'preview' : ''); }
  if (PRIV) link('/?world=1', !REAL, '← the endless world', 'Gorp, the dog, skiing, camping', '', 'back');
  const pt = $('plan-time'); pt.hidden = !(REAL && REAL.data.kind === 'plan'); if (!pt.hidden && document.activeElement !== $('t-in')) $('t-in').value = hm(REAL.secs);
  const si = $('speed-in'); if (document.activeElement !== si) si.value = REAL && !SPEEDS.includes(RL.mult) ? RL.mult : '';
  $('speed-in').closest('label').hidden = !REAL;
  const list = $('run-list'); list.innerHTML = ''; list.hidden = !!REAL || !PRIV; $('fantasy-head').hidden = list.hidden;
  ROUTES.forEach((r) => {
    const b = document.createElement('button'); b.className = 'run' + (route && route.r === r && (B.mode === 'route' || B.mode === 'finish') ? ' on' : '');
    const dur = secs(r.time) / replaySpeed;
    b.innerHTML = `<b>${r.name}</b><small>${r.date} · ${r.km.toFixed(1)} km · ${r.gain} m↑ · ${r.time} · ${replaySpeed === 1 ? 'real time' : '~' + fmtDur(dur) + ' at ' + replaySpeed + '×'}</small><svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><path d="${sparkPath(r.alt)}"/></svg>`;
    b.onclick = () => { startReplay(r); closePanels(); };
    list.appendChild(b);
  });
  if (route) ui.rSpeed.textContent = route.mult + '×';
}
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hm = (sec) => { const m = Math.round(sec / 60); return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0'); };
// "34:30" → h:mm, "5:20:00" → h:mm:ss, "95" → minutes
function parseDur(t) { t = String(t || '').trim(); if (!t) return null; const p = t.split(/[:.h ]+/).filter(Boolean).map(Number); if (p.some(v => !isFinite(v) || v < 0)) return NaN; if (p.length === 1) return p[0] * 60; if (p.length === 2) return p[0] * 3600 + p[1] * 60; return p[0] * 3600 + p[1] * 60 + p[2]; }
$('speed-in').addEventListener('change', (e) => { const v = Math.round(+e.target.value); if (v >= 1 && v <= 5000 && REAL) setRealSpeed(v); });
$('plan-time').addEventListener('submit', (e) => {
  e.preventDefault(); const v = parseDur($('t-in').value);
  if (!(v > 600 && v < 30 * 86400)) { toast('type a finish time like 34:30 (hours:minutes)'); return; }
  const q = new URLSearchParams(location.search); if (!q.get('real') && !q.get('s')) q.set('real', REAL.slug); q.set('t', Math.round(v)); q.set('km', (RL.s / 1000).toFixed(1)); q.set('x', RL.mult); location.search = q.toString();
});
// upload your own GPX: parsed here, turned into a small spec, kept in localStorage, built into a map on the next page load
let GPX = null;
async function pickGPX(text, fname = '') {
  const bk = await import('./bake.js?v=38'); const f = $('up-form'), err = $('up-err'); err.textContent = '';
  try { GPX = bk.parseGPX(text); } catch (e) { f.hidden = false; f.classList.remove('timed'); $('up-what').textContent = ''; err.textContent = e.message; GPX = null; return; }
  if (GPX.km < 0.3) { f.hidden = false; err.textContent = 'that route is too short to map'; GPX = null; return; }
  if (GPX.km > 600) { f.hidden = false; err.textContent = 'that route is over 600 km. try a shorter one'; GPX = null; return; }
  f.hidden = false; f.classList.toggle('timed', GPX.timed);
  $('up-name').value = GPX.name || fname.replace(/\.gpx$/i, '').replace(/[_-]+/g, ' ').trim() || 'My run';
  $('up-what').textContent = `${GPX.km.toFixed(1)} km · ` + (GPX.timed ? `a finished run from ${new Date(GPX.t0).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}: it replays at your real pace` : 'a route without times: it becomes a race preview');
  if (!GPX.timed) { const d = new Date(Date.now() + 7 * 86400e3); d.setHours(8, 0, 0, 0); const z = (n) => String(n).padStart(2, '0'); $('up-start').value = `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T08:00`; $('up-target').value = ''; }
  f.scrollIntoView({ block: 'nearest' });
}
$('up-btn').addEventListener('click', () => $('up-file').click());
$('up-file').addEventListener('change', async (e) => { const file = e.target.files[0]; e.target.value = ''; if (!file) return; if (file.size > 40e6) { toast('that file is too big (40 MB max)'); return; } pickGPX(await file.text(), file.name); });
$('up-form').addEventListener('submit', async (e) => {
  e.preventDefault(); if (!GPX) return; const err = $('up-err'); err.textContent = '';
  const bk = await import('./bake.js?v=38'); let target = null, start = null, utc = 0;
  if (!GPX.timed) {
    target = parseDur($('up-target').value); if (Number.isNaN(target) || (target != null && !(target > 600 && target < 30 * 86400))) { err.textContent = 'finish time looks off. try 5:30 for five and a half hours'; return; }
    const sd = $('up-start').value ? new Date($('up-start').value) : new Date(); utc = -sd.getTimezoneOffset() / 60; start = ($('up-start').value || new Date(sd - sd.getTimezoneOffset() * 6e4).toISOString().slice(0, 16)) + ':00';
  }
  const spec = bk.makeSpec(GPX, { name: $('up-name').value.trim(), trim: GPX.timed && $('up-trim').checked, start, utc, target });
  try { localStorage.setItem('gorp.upload', JSON.stringify({ spec, shareId: null })); } catch { err.textContent = 'your browser storage is full. clear some space and try again'; return; }
  location.href = '/?real=upload';
});
// the secret word: type it anywhere (no box) to unlock Xavier's own runs in this browser; type it again to lock them.
// The word isn't in this code: after an "x", the next 11 letters are collected (shortcuts paused meanwhile) and tried as the
// key that decrypts the private run list. Wrong guesses just do nothing.
if (KEY) privateRuns(KEY).then((l) => { if (l) { PRIV = l; renderRuns(); if (KEY_LINK) { localStorage.setItem('gorp.key', b64.to(KEY)); toast('Xavier\'s runs are unlocked: pick one in maps'); closePanels(); togglePanel('runs', 'btn-runs'); } } else { if (!KEY_LINK) localStorage.removeItem('gorp.key'); KEY = null; } }).catch(() => {});
async function unlock(word) {
  const k = await deriveKey(word);
  if (KEY && b64.to(k) === b64.to(KEY)) { KEY = null; PRIV = null; localStorage.removeItem('gorp.key'); renderRuns(); toast('locked again'); if (REAL_SRC === 'private' || !REAL) location.href = '/'; return true; }
  const l = await privateRuns(k).catch(() => null); if (!l) return false;
  KEY = k; PRIV = l; localStorage.setItem('gorp.key', b64.to(k)); renderRuns(); toast('hi Xavier. your runs are in maps'); closePanels(); togglePanel('runs', 'btn-runs'); return true;
}
const SECRET = { buf: '', at: 0 };
addEventListener('keydown', (e) => {
  if (e.target.closest && e.target.closest('input,textarea') || e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey) return;
  const ch = e.key.toLowerCase(), now = performance.now();
  if (SECRET.buf && now - SECRET.at > 3000) SECRET.buf = '';
  if (!SECRET.buf) { if (ch !== 'x') return; SECRET.buf = 'x'; SECRET.at = now; return; }
  if (!/[a-z0-9]/.test(ch)) { SECRET.buf = ''; return; }
  e.stopImmediatePropagation(); SECRET.buf += ch; SECRET.at = now;
  if (SECRET.buf.length === 12) { const w = SECRET.buf; SECRET.buf = ''; unlock(w); }
}, true);
$('btn-act').addEventListener('click', doSomething);
// sound button cycles: off → world sounds → world sounds + lo-fi radio → off
function toggleSound() {
  const next = !sfx.on ? 1 : !sfx.radio ? 2 : 0;
  sfx.set(next > 0, next === 2); $('btn-snd').setAttribute('aria-pressed', String(next > 0));
  $('snd-label').textContent = ['sound off', 'sound on', 'lo-fi radio'][next]; toast(['sound off', 'world sounds on (tap again for lo-fi radio)', 'lo-fi radio on'][next]);
}
let toastT = 0;
function toast(t) { const el = $('toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, 2200); }

// watch mode: hide all the UI, only slow wide cinematic shots; move the mouse / tap to see the exit button
function setWatch(v) {
  WATCH.on = v; document.body.classList.toggle('watching', v); $('watch-exit').hidden = !v; $('btn-watch').setAttribute('aria-pressed', String(v));
  closePanels(); if (v) { if (cam.manual) leaveManual(); cam.pick = 'auto'; cam.next = 0; renderCams(); toast('watch mode. move the mouse or tap to exit'); }
}
$('btn-watch').addEventListener('click', () => setWatch(true));
$('watch-exit').addEventListener('click', (e) => { e.stopPropagation(); setWatch(false); });
addEventListener('pointermove', () => { if (!WATCH.on) return; document.body.classList.add('poked'); clearTimeout(WATCH.poke); WATCH.poke = setTimeout(() => document.body.classList.remove('poked'), 2500); });
addEventListener('pointerdown', () => { if (!WATCH.on) return; document.body.classList.add('poked'); clearTimeout(WATCH.poke); WATCH.poke = setTimeout(() => document.body.classList.remove('poked'), 2500); });

// trip album: postcards he snaps at nice views, kept in this browser
const album = (() => { try { return JSON.parse(localStorage.getItem('gorp.album') || '[]'); } catch { return []; } })();
const PLACE_A = { forest: ['Pine', 'Fern', 'Mossy', 'Cedar', 'Larch'], jungle: ['Vine', 'Monsoon', 'Canopy', 'Orchid', 'Tapir'], desert: ['Dune', 'Mesa', 'Rust', 'Sunbaked', 'Mirage'], snow: ['Glacier', 'Powder', 'Frost', 'Cornice', 'Whiteout'] };
const PLACE_B = ['Ridge', 'Hollow', 'Lookout', 'Pass', 'Basin', 'Point', 'Saddle', 'Bluff', 'Shelf', 'Knoll'];
function snapAlbum() {
  renderer.render(scene, camera);
  const src = renderer.domElement, W = 480, H = 300, c = document.createElement('canvas'); c.width = W; c.height = H;
  const k = Math.max(W / src.width, H / src.height), sw = W / k, sh = H / k; c.getContext('2d').drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, W, H);
  const place = pick(PLACE_A[B.biome] || PLACE_A.forest) + ' ' + pick(PLACE_B);
  album.unshift({ img: c.toDataURL('image/jpeg', 0.74), cap: `${place} · ${B.biome} · ${ui.time.textContent}`, d: new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) });
  while (album.length > 18) album.pop();
  try { localStorage.setItem('gorp.album', JSON.stringify(album)); } catch { album.pop(); }
  sfx.shutter(); if (!WATCH.on) toast('postcard added to the album: ' + place); renderAlbum(); return place;
}
function renderAlbum() {
  const g = $('album-grid'); g.innerHTML = ''; $('album-hint').textContent = album.length ? `${album.length} postcard${album.length > 1 ? 's' : ''} from his travels. Tap one to open it.` : 'When he stops for a view, he snaps a postcard. They collect here.';
  for (const a of album) { const b = document.createElement('button'); b.innerHTML = `<img src="${a.img}" alt="${a.cap}"><small>${a.d} · ${a.cap}</small>`; b.onclick = () => { $('lightbox-img').src = a.img; $('lightbox-cap').textContent = a.d + ' · ' + a.cap; $('lightbox').hidden = false; }; g.appendChild(b); }
}
$('lightbox').addEventListener('click', () => { $('lightbox').hidden = true; });
$('btn-album').addEventListener('click', () => togglePanel('album', 'btn-album'));
renderAlbum();
$('btn-snd').addEventListener('click', toggleSound);
// photo: render a fresh frame, stamp it like a postcard and download it
function takePhoto() {
  renderer.render(scene, camera);
  const src = renderer.domElement, w = src.width, h = src.height, c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'); x.drawImage(src, 0, 0);
  const u = Math.max(1, w / 1400), pad = 28 * u;
  x.fillStyle = 'rgba(14,17,28,.55)'; const bw = 520 * u, bh = 74 * u; x.beginPath(); x.roundRect(pad, h - pad - bh, bw, bh, 14 * u); x.fill();
  x.fillStyle = '#fff'; x.font = `800 ${24 * u}px -apple-system, Helvetica, Arial, sans-serif`; x.fillText('GORP', pad + 18 * u, h - pad - bh + 32 * u);
  x.fillStyle = 'rgba(244,241,234,.8)'; x.font = `500 ${14 * u}px ui-monospace, Menlo, monospace`;
  x.fillText(`${statusText.slice(0, 48)} · ${B.biome} · ${ui.time.textContent}`, pad + 18 * u, h - pad - bh + 56 * u);
  x.fillStyle = '#79021D'; x.fillRect(pad, h - pad - bh, 5 * u, bh);
  ui.flash.classList.add('on'); setTimeout(() => ui.flash.classList.remove('on'), 60); sfx.shutter();
  c.toBlob((blob) => { if (!blob) return; const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `gorp-${Date.now()}.png`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }, 'image/png');
}
$('btn-photo').addEventListener('click', takePhoto);
$('btn-cam').addEventListener('click', () => togglePanel('cams', 'btn-cam'));
$('btn-runs').addEventListener('click', () => togglePanel('runs', 'btn-runs'));
$('free-reset').addEventListener('click', leaveManual);
// real maps: no way out from the card (the maps panel has the links); the arrow folds it to name, km, clock and profile
function setRouteCompact(v) { ui.route.classList.toggle('compact', v); const b = $('r-more'); b.setAttribute('aria-expanded', String(!v)); b.title = v ? 'Show more' : 'Show less'; b.setAttribute('aria-label', b.title); }
$('r-more').addEventListener('click', () => setRouteCompact(!ui.route.classList.contains('compact')));
$('r-end').addEventListener('click', () => { if (REAL) return; if (B.mode === 'route' || B.mode === 'finish') endReplay(); });
// real maps: tap the elevation chart to jump anywhere in the race
$('r-svg').addEventListener('click', (e) => { if (!REAL) return; const r = e.currentTarget.getBoundingClientRect(), f = clamp((e.clientX - r.left) / r.width, 0, 1); realSeek(REAL.tAtS(f * REAL.total)); toast(`jumped to ${(f * REAL.total / 1000).toFixed(1)} km · ${realClock(RL.t)}`); });
addEventListener('keydown', (e) => {
  if (e.target.closest && e.target.closest('input,textarea')) return;
  if (e.code === 'Space') { e.preventDefault(); doSomething(); }
  if (e.key === 'c' || e.key === 'C') togglePanel('cams', 'btn-cam');
  if (e.key === 'r' || e.key === 'R') togglePanel('runs', 'btn-runs');
  if (e.key === 'm' || e.key === 'M') toggleSound();
  if (e.key === 'p' || e.key === 'P') takePhoto();
  if (e.key === 'a' || e.key === 'A') togglePanel('album', 'btn-album');
  if (e.key === 'w' || e.key === 'W') setWatch(!WATCH.on);
  if ((e.key === 'b' || e.key === 'B') && REAL) setBeacon(!cam.beacon);
  if (e.key === 'Escape') { closePanels(); $('lightbox').hidden = true; if (cam.manual) leaveManual(); if (WATCH.on) setWatch(false); }
});

// fetch: he throws, the dog chases, brings it back
const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.04, 0.7, 5), lm(0x7a5230)); stick.castShadow = true; stick.visible = false; scene.add(stick);
const FETCH = { phase: -1, to: V3(), from: V3(), home: V3() };
function updateFetch() {
  if (!(B.mode === 'act' && B.act === 'fetch')) return null;
  const t = B.t;
  if (FETCH.phase === 0 && t > 0.75) { FETCH.phase = 1; FETCH.from.set(P.x + Math.sin(heading) * 0.4, P.y + 1.9, P.z + Math.cos(heading) * 0.4); stick.visible = true; sfx.whoosh(); }
  if (FETCH.phase === 1) { const f = clamp((t - 0.75) / 1.1, 0, 1); stick.position.lerpVectors(FETCH.from, FETCH.to, f); stick.position.y += Math.sin(f * Math.PI) * 4 + 0.05; stick.rotation.set(f * 12, 0, f * 9); if (f >= 1) { FETCH.phase = 2; stick.rotation.set(Math.PI / 2, heading, 0); } }
  if (FETCH.phase >= 1 && FETCH.phase < 3) { if (Math.hypot(dog.x - FETCH.to.x, dog.z - FETCH.to.z) < 0.6 && FETCH.phase === 2) { FETCH.phase = 3; say('he got it! good boy'); } return FETCH.to; }
  if (FETCH.phase === 3) { // carrying it home
    const hx = dog.x + Math.sin(dog.h) * 0.62, hz = dog.z + Math.cos(dog.h) * 0.62; stick.position.set(hx, dog.y + 0.72, hz); stick.rotation.set(0, dog.h, Math.PI / 2);
    FETCH.home.set(P.x + Math.sin(heading) * 0.9, 0, P.z + Math.cos(heading) * 0.9);
    if (Math.hypot(dog.x - FETCH.home.x, dog.z - FETCH.home.z) < 0.5) { FETCH.phase = 4; stick.visible = false; say(pick(['again! again!', 'best dog on the mountain', 'dropped it at his feet. again?'])); sfx.bark(); }
    return FETCH.home;
  }
  return null;
}

// ───────────────────────────────── the dog's little brain
const DOG_MODES = new Set(['wander', 'climb', 'summit', 'act', 'route', 'finish', 'camp', 'paddle']);
function updateDog(dt) {
  const D = dog, fx = Math.sin(heading), fz = Math.cos(heading);
  const show = (DOG_MODES.has(B.mode) && !(B.mode === 'camp' && CAMP.inside)) || (B.mode === 'glide' && GL.phase === 'land');
  if (!show) { if (!D.hidden && (B.mode === 'ski' || B.mode === 'glide')) { poof(V3(D.x, D.y + 0.3, D.z), 8); } D.hidden = true; D.root.visible = false; return; }
  if (D.hidden) { D.hidden = false; D.root.visible = true; D.x = P.x - fx * 2.5 + fz * 1.2; D.z = P.z - fz * 2.5 - fx * 1.2; D.y = groundAt(D.x, D.z); poof(V3(D.x, D.y + 0.3, D.z), 10, 0xf3e6d0); }
  if (B.mode === 'paddle' && PAD.phase !== 'walk') { // captain of the kayak
    D.x = P.x + fx * 0.95; D.z = P.z + fz * 0.95; D.y = kayak.position.y + 0.12; D.h = heading + Math.sin(B.clock * 0.6) * 0.4; D.sit = 1; D.v = 0;
    D.legs[2].rotation.x = D.legs[3].rotation.x = -1.2; D.legs[0].rotation.x = D.legs[1].rotation.x = 0; D.body.rotation.x = -0.45; D.body.position.y = DOG_Y - 0.1;
    D.tail.rotation.z = Math.sin(B.clock * 11) * 0.4; D.head.rotation.y = Math.sin(B.clock * 0.7) * 0.5;
    D.root.position.set(D.x, D.y, D.z); D.root.rotation.y = D.h; return;
  }
  const fetchTo = updateFetch();
  const still = !fetchTo && (B.mode === 'act' || B.mode === 'summit' || B.mode === 'finish' || speed < 0.4);
  // trail behind and to the side; when he stops, come sit next to him
  const sideOff = B.mode === 'act' && ['pushups', 'nap', 'stargaze', 'angel', 'trip'].includes(B.act) ? 2.4 : 1.5;
  const tx = fetchTo ? fetchTo.x : still ? P.x + fz * sideOff - fx * 0.2 : P.x - fx * 1.1 + fz * 1.7, tz = fetchTo ? fetchTo.z : still ? P.z - fx * sideOff - fz * 0.2 : P.z - fz * 1.1 - fx * 1.7;
  const dx = tx - D.x, dz = tz - D.z, d = Math.hypot(dx, dz);
  if (d > 35) { D.x = tx; D.z = tz; D.v = 0; }
  const vmax = Math.max(9, speed * 1.5), want = d < 0.25 ? 0 : Math.min(vmax, d * 2.4);
  D.v = lerp(D.v, want, 1 - Math.exp(-dt * 5));
  if (d > 0.01) { const k = Math.min(1, D.v * dt / d); D.x += dx * k; D.z += dz * k; }
  const faceTo = D.v > 0.4 ? Math.atan2(dx, dz) : B.mode === 'act' && B.act === 'spot' && WILD.spotted ? Math.atan2(WILD.spotted.x - D.x, WILD.spotted.z - D.z) : Math.atan2(P.x - D.x, P.z - D.z);
  D.h += clamp(angDiff(D.h, faceTo), -6 * dt, 6 * dt);
  const g = groundAt(D.x, D.z), swim = g < WATER - 0.3;
  D.y = swim ? WATER - 0.3 : g;
  D.ph += dt * (4 + D.v * 2.2);
  const run = clamp(D.v / 3, 0, 1), s = Math.sin(D.ph);
  D.sit = lerp(D.sit, still && D.v < 0.3 ? 1 : 0, 1 - Math.exp(-dt * 6));
  const party = (B.mode === 'finish' || (B.mode === 'summit' && B.t < 3.6) || (B.mode === 'act' && ['dance', 'jumpjacks', 'backflip', 'wave'].includes(B.act)));
  D.hop = party ? Math.abs(Math.sin(B.clock * 7)) * 0.25 : lerp(D.hop, 0, dt * 8);
  D.legs[0].rotation.x = s * 0.9 * run; D.legs[1].rotation.x = -s * 0.9 * run; D.legs[2].rotation.x = -s * 0.9 * run + D.sit * -1.2; D.legs[3].rotation.x = s * 0.9 * run + D.sit * -1.2;
  D.body.rotation.x = -D.sit * 0.45 + Math.cos(D.ph) * 0.05 * run; D.body.position.y = DOG_Y - D.sit * 0.1 + Math.abs(Math.cos(D.ph)) * 0.05 * run + D.hop;
  D.tail.rotation.z = Math.sin(B.clock * (party ? 22 : 11)) * (party ? 0.7 : 0.4); D.head.rotation.y = D.sit * Math.sin(B.clock * 0.7) * 0.4; D.head.rotation.x = -D.sit * 0.25;
  D.root.position.set(D.x, D.y, D.z); D.root.rotation.y = D.h;
  if ((B.mode === 'act' && B.act === 'nap') || (B.mode === 'camp' && ['chill', 'stars'].includes(CAMP.stage) && D.v < 0.3)) { D.body.rotation.z = lerp(D.body.rotation.z, 1.3, dt * 2); D.body.position.y = 0.17; } else D.body.rotation.z = lerp(D.body.rotation.z, 0, dt * 4);
}

// ───────────────────────────────── minimap (north up, refreshed twice a second)
const mapC = $('map'), mapX = mapC.getContext('2d'), MAP_N = 48, MAP_R0 = 220;
const mapImg = mapX.createImageData(MAP_N, MAP_N), mapBuf = document.createElement('canvas'); mapBuf.width = mapBuf.height = MAP_N;
const MAP_COL = { snow: [236, 242, 250], desert: [232, 196, 140], jungle: [70, 160, 85], forest: [120, 178, 88] };
let mapT = 0; const FOREST_MAP = [120, 178, 88];
function drawMap(dt) {
  { const sv = SEASON_U.value; FOREST_MAP[0] = lerp(lerp(lerp(120, 196, sv.x), 232, sv.y), 150, sv.z); FOREST_MAP[1] = lerp(lerp(lerp(178, 128, sv.x), 238, sv.y), 190, sv.z); FOREST_MAP[2] = lerp(lerp(lerp(88, 60, sv.x), 246, sv.y), 110, sv.z); }
  mapT -= dt; if (mapT > 0) return; mapT = 0.5;
  const d = mapImg.data, cx = P.x, cz = P.z, MAP_R = REAL ? (RL.gs > 8 ? clamp(RL.gs * 12, 600, 5000) : 600) : MAP_R0;
  for (let j = 0; j < MAP_N; j++) for (let i = 0; i < MAP_N; i++) {
    const x = cx + (i / (MAP_N - 1) * 2 - 1) * MAP_R, z = cz + (j / (MAP_N - 1) * 2 - 1) * MAP_R, k = (j * MAP_N + i) * 4;
    let h, r = 0, g = 0, bl = 0;
    if (REAL) { h = REAL.coarse(x, z) + WATER; const lb = MAP_R > 900 ? REAL.landCoarse(x, z) : REAL.land(x, z), c = (lb & 15) === LAND.FARM ? FIELDS[lb >> 4] : (REAL_PAL[lb & 15] || REAL_PAL[0])[0]; r = Math.pow(c.r, 1 / 2.2) * 255; g = Math.pow(c.g, 1 / 2.2) * 255; bl = Math.pow(c.b, 1 / 2.2) * 255; }
    else { h = heightAt(x, z); const b = biomeAt(x, z);
    for (const n of ['snow', 'desert', 'jungle', 'forest']) { const mc = n === 'forest' ? FOREST_MAP : MAP_COL[n]; r += mc[0] * b[n]; g += mc[1] * b[n]; bl += mc[2] * b[n]; } }
    const shade = clamp(0.75 + (h - P.y) * 0.006, 0.55, 1.15);
    if (h < WATER) { r = 70; g = 140; bl = 200; } else { r *= shade; g *= shade; bl *= shade; }
    d[k] = r; d[k + 1] = g; d[k + 2] = bl; d[k + 3] = 255;
  }
  mapBuf.getContext('2d').putImageData(mapImg, 0, 0);
  const W = mapC.width, sc = W / (2 * MAP_R), toMap = (x, z) => [(x - cx) * sc + W / 2, (z - cz) * sc + W / 2];
  mapX.save(); mapX.clearRect(0, 0, W, W); mapX.beginPath(); mapX.arc(W / 2, W / 2, W / 2, 0, Math.PI * 2); mapX.clip();
  mapX.imageSmoothingEnabled = true; mapX.drawImage(mapBuf, 0, 0, W, W);
  const line = (c, s0, s1, col, w) => { mapX.strokeStyle = col; mapX.lineWidth = w; mapX.beginPath(); for (let q = s0; q <= s1; q += Math.max(4, (s1 - s0) / 60)) { const p = carvePoint(c, q), [mx, my] = toMap(p.x, p.z); q === s0 ? mapX.moveTo(mx, my) : mapX.lineTo(mx, my); } mapX.stroke(); };
  if (REAL) { // the race line: done in burgundy, the rest in white, checkpoints as dots
    const step = Math.max(1, Math.round(MAP_R / 120)), i0 = REAL.n * RL.s / REAL.total | 0;
    for (const [a, b, col] of [[0, i0, 'rgba(216,39,74,.95)'], [i0, REAL.n - 1, 'rgba(255,255,255,.9)']]) { mapX.strokeStyle = col; mapX.lineWidth = 4; mapX.beginPath(); let on = false; for (let i = a; i <= b; i += step) { const [mx, my] = toMap(REAL.X[i], REAL.Z[i]); if (Math.abs(mx - W / 2) > W || Math.abs(my - W / 2) > W) { on = false; continue; } on ? mapX.lineTo(mx, my) : mapX.moveTo(mx, my); on = true; } mapX.stroke(); }
    for (const cp of REAL.data.cps) { const q = REAL.at(cp.d), [mx, my] = toMap(q.x, q.z); mapX.fillStyle = '#79021D'; mapX.strokeStyle = '#fff'; mapX.lineWidth = 2; mapX.beginPath(); mapX.arc(mx, my, 6, 0, Math.PI * 2); mapX.fill(); mapX.stroke(); }
  }
  if (route && (B.mode === 'route' || B.mode === 'finish')) { const a = Math.max(0, route.s - MAP_R * 1.5), b = Math.min(route.L, route.s + MAP_R * 1.5); line(route, a, b, 'rgba(176,138,94,.95)', 5); }
  if (piste) line(piste, 0, piste.L, 'rgba(255,255,255,.95)', 7);
  if (lift) { mapX.strokeStyle = '#1d1f22'; mapX.lineWidth = 2; mapX.setLineDash([4, 3]); mapX.beginPath(); lift.tops.forEach((t, i) => { const [mx, my] = toMap(t.x, t.z); i ? mapX.lineTo(mx, my) : mapX.moveTo(mx, my); }); mapX.stroke(); mapX.setLineDash([]); }
  if (!dog.hidden) { const [mx, my] = toMap(dog.x, dog.z); mapX.fillStyle = '#8a8d91'; mapX.beginPath(); mapX.arc(mx, my, 5, 0, Math.PI * 2); mapX.fill(); }
  // him: an arrow pointing where he's heading
  mapX.translate(W / 2, W / 2); mapX.rotate(-heading); mapX.fillStyle = '#79021D'; mapX.strokeStyle = '#fff'; mapX.lineWidth = 3;
  mapX.beginPath(); mapX.moveTo(0, 16); mapX.lineTo(10, -10); mapX.lineTo(0, -4); mapX.lineTo(-10, -10); mapX.closePath(); mapX.stroke(); mapX.fill();
  mapX.restore();
  mapX.fillStyle = 'rgba(14,17,28,.7)'; mapX.font = '700 20px ui-monospace, Menlo, monospace'; mapX.textAlign = 'center'; mapX.fillText('N', W / 2, 24);
}

// ───────────────────────────────── real-map mode: the place, the race, the HUD
const RL = { s: 0, t: 0, mult: 25, fin: false, finT: 0, gs: 0, near: true, cp: 0, cellT: 0, lastSay: 0, tag: '' };
const _rq = {};
const realCells = { paths: new Map(), blds: new Map(), labels: new Map() };
let realFar = null, realSea = null, realLineDone = null, realLineAhead = null, realBeacon = null;
const realDecor = [], lighthouses = [];
const nearU = { value: new THREE.Vector4(0, 0, 0, 0) };
const wallCols = ['#f3efe6', '#e9e3d5', '#dcd6c9', '#c4bdae', '#f6f2ea', '#d8d2c2'].map(C), brickCols = ['#a35a4a', '#9a6250', '#b07a62', '#c9c2b4', '#e9e3d5'].map(C), roofCols = ['#6a717b', '#7b828b', '#77706a', '#8a7868', '#5f666f'].map(C);
const pathCol = [C('#bf9d6c'), C('#77777b'), C('#626368')], trailCol = C('#d9bd8f');
const realMatOpts = { vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.DoubleSide };
const ribbonMat = new THREE.MeshLambertMaterial(realMatOpts);
const bldMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
bldMat.onBeforeCompile = (sh) => seeThrough(sh, 3.6, false);

function realLocal(t) { const d = new Date(REAL.startMs + t * 1000 + REAL.data.utc * 3600e3); return d; }
function realClock(t, withDay = true) { const d = realLocal(t); return (withDay ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()] + ' ' : '') + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); }

// far terrain: the whole area from the coarse grid, so you can see headlands, bays and towns miles away
function buildRealFar() {
  const g = REAL.grid, B = 96, grp0 = new THREE.Group();
  const col = (cls, tone, h, ny) => { if (h < 0) return PAL.bed; if (cls === LAND.FARM) return FIELDS[tone]; const p = REAL_PAL[cls] || REAL_PAL[LAND.NONE]; return p[0]; };
  for (let j0 = 0; j0 < g.nz - 1; j0 += B) for (let i0 = 0; i0 < g.nx - 1; i0 += B) {
    const nx = Math.min(B, g.nx - 1 - i0) + 1, nz = Math.min(B, g.nz - 1 - j0) + 1;
    const pos = new Float32Array(nx * nz * 3), colA = new Float32Array(nx * nz * 3);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const gi = i0 + i, gj = j0 + j, k = gj * g.nx + gi, h = REAL.cH[k] / 10, o = (j * nx + i) * 3;
      const hx = (REAL.cH[gj * g.nx + Math.min(gi + 1, g.nx - 1)] - REAL.cH[gj * g.nx + Math.max(gi - 1, 0)]) / 10 / (2 * g.cs), hz = (REAL.cH[Math.min(gj + 1, g.nz - 1) * g.nx + gi] - REAL.cH[Math.max(gj - 1, 0) * g.nx + gi]) / 10 / (2 * g.cs);
      const ny = 1 / Math.hypot(hx, 1, hz);
      pos[o] = g.x0 + gi * g.cs; pos[o + 1] = (h < 0 ? Math.min(h, -2) : h) + WATER - 1.2; pos[o + 2] = g.z0 + gj * g.cs;
      const lb = REAL.cL[k]; _rc.copy(col(lb & 15, lb >> 4, h, ny)).lerp(CLIFF, sstep(0.8, 0.6, ny) * 0.8);
      if (REAL.data.season === 'winter' && h > 0) _rc.lerp(_c1.set('#a79f6e'), 0.1);
      colA[o] = _rc.r; colA[o + 1] = _rc.g; colA[o + 2] = _rc.b;
    }
    const idx = []; for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) { const a = j * nx + i, b = a + nx; idx.push(a, b, a + 1, b, b + 1, a + 1); }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(colA, 3)); geo.setIndex(idx); geo.computeVertexNormals(); geo.computeBoundingSphere();
    grp0.add(new THREE.Mesh(geo, farMat));
  }
  scene.add(grp0); return grp0;
}
const midU = { value: new THREE.Vector4(0, 0, 0, 0) };
// holes: drop a layer out of the way where a more detailed layer is fully built (square around him), so layers never fight
function holeShader(sh, holes) {
  let decl = '', body = '';
  holes.forEach((u, i) => { sh.uniforms['uHole' + i] = u; decl += `uniform vec4 uHole${i};\n`; body += `if (uHole${i}.w > 0.5 && max(abs(wp.x - uHole${i}.x), abs(wp.z - uHole${i}.y)) < uHole${i}.z) transformed.y -= 80.0;\n`; });
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + decl).replace('#include <begin_vertex>', '#include <begin_vertex>\n{ vec3 wp = (modelMatrix * vec4(transformed, 1.0)).xyz;\n' + body + '}');
}
const farMat = new THREE.MeshLambertMaterial({ vertexColors: true });
farMat.onBeforeCompile = (sh) => holeShader(sh, [nearU, midU]);
const midMat = new THREE.MeshLambertMaterial({ vertexColors: true });
midMat.onBeforeCompile = (sh) => holeShader(sh, [nearU]);
// middle layer: 20 m terrain in 640 m tiles out to ~1.6 km, streamed around him (sharp coast and hills in the flyovers)
const MID = 640, MID_N = 32, midTiles = new Map();
function buildMidTile(tx, tz) {
  const n = MID_N + 1, st = MID / MID_N, x0 = tx * MID, z0 = tz * MID, pos = new Float32Array(n * n * 3), col = new Float32Array(n * n * 3), hh = new Float32Array((n + 2) * (n + 2));
  const H = (x, z) => { let h = shoreH(x, z, REAL.wet(x, z), REAL.height(x, z)); if (h <= 0.4) h = 0.4 - (0.4 - h) * 3.5; return h + WATER - 0.35; };
  for (let j = -1; j <= n; j++) for (let i = -1; i <= n; i++) hh[(j + 1) * (n + 2) + i + 1] = H(x0 + i * st, z0 + j * st);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = (j * n + i) * 3, h = hh[(j + 1) * (n + 2) + i + 1], x = x0 + i * st, z = z0 + j * st;
    const hx = (hh[(j + 1) * (n + 2) + i + 2] - hh[(j + 1) * (n + 2) + i]) / (2 * st), hz = (hh[(j + 2) * (n + 2) + i + 1] - hh[j * (n + 2) + i + 1]) / (2 * st);
    pos[k] = x; pos[k + 1] = h; pos[k + 2] = z;
    realColor(x, z, h, 1 / Math.hypot(hx, 1, hz), _rc); col[k] = _rc.r; col[k + 1] = _rc.g; col[k + 2] = _rc.b;
  }
  const idx = []; for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) { const a = j * n + i, b = a + n; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.setIndex(idx); geo.computeVertexNormals(); geo.computeBoundingSphere();
  const m = new THREE.Mesh(geo, midMat); scene.add(m); return m;
}
// how far out from him a square grid of tiles is complete: (tiles of size S, has(i, j) built?) → half-size in metres
function builtReach(px, pz, S, R, has) {
  const ci = Math.floor(px / S), cj = Math.floor(pz / S);
  if (!has(ci, cj)) return 0;
  const edge = Math.min(px - ci * S, (ci + 1) * S - px, pz - cj * S, (cj + 1) * S - pz);
  let k = 0;
  for (let r = 1; r <= R; r++) { let ok = true; for (let dz = -r; dz <= r && ok; dz++) for (let dx = -r; dx <= r; dx++) if ((Math.abs(dx) === r || Math.abs(dz) === r) && !has(ci + dx, cj + dz)) { ok = false; break; } if (!ok) break; k = r; }
  return k * S + edge - 2;
}

// ribbons for paths, lanes, roads and the race trail itself, draped on the ground
function ribbon(pts, w, colr, lift, out) {
  // one continuous strip: mitred at bends (no wedge gaps), every vertex draped on the ground (no grass poking through)
  const st = 2, dense = [];
  for (let k = 0; k < pts.length - 1; k++) { const [ax, az] = pts[k], [bx, bz] = pts[k + 1], L = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(L / st)); for (let q = 0; q < n; q++) dense.push([ax + (bx - ax) * q / n, az + (bz - az) * q / n]); }
  dense.push(pts[pts.length - 1]);
  const N = dense.length; if (N < 2) return;
  const cols = Math.max(2, Math.ceil(w / 2.2) + 1), edge = new THREE.Color().copy(colr).multiplyScalar(w > 3 ? 0.82 : 0.9);
  let prev = null, prevWet = true;
  for (let k = 0; k < N; k++) {
    const a = dense[Math.max(0, k - 1)], b = dense[Math.min(N - 1, k + 1)], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = -(b[1] - a[1]) / L, nz = (b[0] - a[0]) / L, [cx, cz] = dense[k], row = [];
    let wet = true;
    for (let c = 0; c < cols; c++) { const t = (c / (cols - 1) - 0.5) * w, x = cx + nx * t, z = cz + nz * t, g = groundAt(x, z); if (g > WATER + 0.1) wet = false; row.push(x, g + lift, z); }
    if (prev && !(wet && prevWet)) for (let c = 0; c < cols - 1; c++) {
      const A = c * 3, Bq = (c + 1) * 3;
      out.p.push(prev[A], prev[A + 1], prev[A + 2], row[A], row[A + 1], row[A + 2], prev[Bq], prev[Bq + 1], prev[Bq + 2], prev[Bq], prev[Bq + 1], prev[Bq + 2], row[A], row[A + 1], row[A + 2], row[Bq], row[Bq + 1], row[Bq + 2]);
      const e0 = c === 0, e1 = c + 1 === cols - 1, cA = e0 ? edge : colr, cB = e1 ? edge : colr;
      out.c.push(cA.r, cA.g, cA.b, cA.r, cA.g, cA.b, cB.r, cB.g, cB.b, cB.r, cB.g, cB.b, cA.r, cA.g, cA.b, cB.r, cB.g, cB.b);
    }
    prev = row; prevWet = wet;
  }
}
function meshFrom(out, mat, shadow) {
  if (!out.p.length) return null;
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(out.p, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(out.c, 3)); geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, mat); m.receiveShadow = true; m.castShadow = !!shadow; scene.add(m); return m;
}
function buildPathCell(cx, cz) {
  const out = { p: [], c: [] }, PC = REAL.PC, list = REAL.pathCells.get(cx * 100003 + cz) || [];
  for (const pi of list) {
    const p = REAL.data.paths[pi], kind = p[0], pts = [];
    for (let q = 1; q < p.length; q += 2) pts.push([p[q], p[q + 1]]);
    // only the segments whose middle is in this cell (paths that cross cells are drawn once)
    let run = [];
    const flush = () => { if (run.length > 1) ribbon(run, [1.6, 4.4, 6.6][kind], pathCol[kind], [0.09, 0.12, 0.14][kind], out); run = []; };
    for (let k = 0; k < pts.length - 1; k++) {
      const mx = (pts[k][0] + pts[k + 1][0]) / 2, mz = (pts[k][1] + pts[k + 1][1]) / 2;
      if (Math.floor(mx / PC) === cx && Math.floor(mz / PC) === cz) { if (!run.length) run.push(pts[k]); run.push(pts[k + 1]); } else flush();
    }
    flush();
  }
  return meshFrom(out, ribbonMat);
}
// houses: textured walls (windows that light up at night, a darker plinth), slate roofs, chimneys on the small ones
function bldTextures() {
  const N = 512, cw = N / 4, wall = document.createElement('canvas'), glow = document.createElement('canvas'); wall.width = wall.height = glow.width = glow.height = N;
  const w = wall.getContext('2d'), g = glow.getContext('2d'), rnd = mulberry32(7);
  w.fillStyle = '#f2f0ea'; w.fillRect(0, 0, N, N); g.fillStyle = '#000'; g.fillRect(0, 0, N, N);
  for (let k = 0; k < 2600; k++) { const v = 225 + rnd() * 30 | 0; w.fillStyle = `rgba(${v},${v},${v - 6},.5)`; w.fillRect(rnd() * N, rnd() * N, 2 + rnd() * 5, 2 + rnd() * 3); }
  for (let fy = 0; fy < 4; fy++) for (let fx = 0; fx < 4; fx++) {
    const x0 = fx * cw, y0 = N - (fy + 1) * cw, ww = cw * 0.42, wh = cw * 0.5, wx = x0 + (cw - ww) / 2, wy = y0 + cw * 0.2;
    w.fillStyle = '#c9c4b8'; w.fillRect(wx - 6, wy + wh, ww + 12, 7); // sill
    w.fillStyle = '#fbfaf6'; w.fillRect(wx - 5, wy - 5, ww + 10, wh + 10); // frame
    const gr = w.createLinearGradient(wx, wy, wx + ww, wy + wh); gr.addColorStop(0, '#5d6f82'); gr.addColorStop(0.55, '#34404d'); gr.addColorStop(1, '#2a333d');
    w.fillStyle = gr; w.fillRect(wx, wy, ww, wh);
    w.fillStyle = '#fbfaf6'; w.fillRect(wx + ww / 2 - 2, wy, 4, wh); w.fillRect(wx, wy + wh / 2 - 2, ww, 4); // glazing bars
    if (rnd() < 0.4) { g.fillStyle = rnd() < 0.5 ? '#ffcf7d' : '#ffe3a8'; g.fillRect(wx, wy, ww, wh); g.fillStyle = '#000'; g.fillRect(wx + ww / 2 - 2, wy, 4, wh); g.fillRect(wx, wy + wh / 2 - 2, ww, 4); }
  }
  w.fillStyle = 'rgba(70,64,58,.35)'; for (let fx = 0; fx < 4; fx++) w.fillRect(fx * cw, N - 10, cw, 10); // plinth shadow at ground level
  const roof = document.createElement('canvas'); roof.width = roof.height = 256; const r = roof.getContext('2d');
  r.fillStyle = '#cfcfcf'; r.fillRect(0, 0, 256, 256);
  for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) { const v = 175 + rnd() * 60 | 0; r.fillStyle = `rgb(${v},${v},${v})`; r.fillRect(col * 32 + (row % 2) * 16 + 1, row * 32 + 1, 30, 28); }
  r.fillStyle = 'rgba(0,0,0,.35)'; for (let row = 0; row < 8; row++) r.fillRect(0, row * 32 + 28, 256, 4);
  const T = (c) => { const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = renderer.capabilities.getMaxAnisotropy(); return t; };
  return { wall: T(wall), glow: T(glow), roof: T(roof) };
}
const BT = bldTextures();
const wallMat = new THREE.MeshLambertMaterial({ map: BT.wall, emissiveMap: BT.glow, emissive: 0xffffff, emissiveIntensity: 0, vertexColors: true, side: THREE.DoubleSide });
const roofMat = new THREE.MeshLambertMaterial({ map: BT.roof, vertexColors: true, side: THREE.DoubleSide });
wallMat.onBeforeCompile = (sh) => seeThrough(sh, 3.6, false); roofMat.onBeforeCompile = (sh) => seeThrough(sh, 3.6, false);
function buildBldCell(cx, cz) {
  const W = { p: [], c: [], u: [] }, Rf = { p: [], c: [], u: [] }, list = REAL.bldCells.get(cx * 100003 + cz) || [], brick = REAL.slug === 'southend' || REAL.slug === 'mission';
  const rnd = mulberry32((cx * 92821) ^ (cz * 68917));
  const quad = (o, ax, ay, az, bx, by, bz, cxx, cy, czz, dx, dy, dz, u0, v0, u1, v1, col) => { // a b c d anticlockwise, uv a=(u0,v0) b=(u1,v0) c=(u1,v1) d=(u0,v1)
    o.p.push(ax, ay, az, bx, by, bz, cxx, cy, czz, ax, ay, az, cxx, cy, czz, dx, dy, dz);
    o.u.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1);
    for (let q = 0; q < 6; q++) o.c.push(col.r, col.g, col.b);
  };
  for (const bi of list) {
    const b = REAL.data.buildings[bi], lv = b[0], pts = [];
    for (let q = 1; q < b.length; q += 2) pts.push([b[q], b[q + 1]]);
    if (pts.length < 3) continue;
    let area = 0, cxm = 0, czm = 0, gmin = Infinity;
    for (let k = 0; k < pts.length; k++) { const [ax, az] = pts[k], [bx, bz] = pts[(k + 1) % pts.length]; area += ax * bz - bx * az; cxm += ax; czm += az; gmin = Math.min(gmin, groundAt(ax, az)); }
    area = Math.abs(area) / 2; cxm /= pts.length; czm /= pts.length;
    const H = lv ? lv * 2.9 + 0.5 : area > 400 ? 8.5 : area > 120 ? 6.2 : 5.4, y0 = gmin - 0.6, y1 = gmin + H;
    const pal = brick ? brickCols : wallCols, wc = pal[(rnd() * pal.length) | 0], rc = roofCols[(rnd() * roofCols.length) | 0];
    const uo = ((rnd() * 4) | 0) / 4, vo = ((rnd() * 4) | 0) / 4, pitched = area < 260 && pts.length <= 10, rh = pitched ? Math.min(3.4, Math.sqrt(area) * 0.34) : 0;
    let per = 0;
    for (let k = 0; k < pts.length; k++) {
      const [ax, az] = pts[k], [bx, bz] = pts[(k + 1) % pts.length], L = Math.hypot(bx - ax, bz - az);
      const u0 = uo + per / 12.8, u1 = uo + (per + L) / 12.8; per += L;
      quad(W, ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y1, az, u0, vo + (y0 - gmin) / 11.6, u1, vo + (y1 - gmin) / 11.6, wc);
      // roof: a hip to the middle (pitched) or flat; slate courses run along the eaves
      const sl = Math.hypot(Math.hypot(cxm - (ax + bx) / 2, czm - (az + bz) / 2), rh);
      Rf.p.push(ax, y1, az, bx, y1, bz, cxm, y1 + rh, czm); if (pitched) Rf.u.push(0, 0, L / 2.4, 0, L / 4.8, sl / 2.4); else Rf.u.push(0.31, 0.555, 0.32, 0.555, 0.31, 0.56); // flat roofs: one plain tone, no slate courses
      for (let q = 0; q < 3; q++) Rf.c.push(pitched ? rc.r : rc.r * 1.25, pitched ? rc.g : rc.g * 1.25, pitched ? rc.b : rc.b * 1.25);
    }
    if (pitched && rnd() < 0.7) { // chimney
      const s2 = 0.35, hx = cxm + (pts[0][0] - cxm) * 0.45, hz = czm + (pts[0][1] - czm) * 0.45, cy0 = y1 + rh * 0.4, cy1 = y1 + rh + 0.9, cc = wc;
      const cn = [[hx - s2, hz - s2], [hx + s2, hz - s2], [hx + s2, hz + s2], [hx - s2, hz + s2]];
      for (let k = 0; k < 4; k++) { const [ax, az] = cn[k], [bx, bz] = cn[(k + 1) % 4]; quad(W, ax, cy0, az, bx, cy0, bz, bx, cy1, bz, ax, cy1, az, 0.01, 0.97, 0.02, 0.99, cc); }
      quad(W, cn[0][0], cy1, cn[0][1], cn[1][0], cy1, cn[1][1], cn[2][0], cy1, cn[2][1], cn[3][0], cy1, cn[3][1], 0.01, 0.97, 0.02, 0.99, C('#3b3632'));
    }
  }
  const grp2 = new THREE.Group();
  for (const [o, mat] of [[W, wallMat], [Rf, roofMat]]) {
    if (!o.p.length) continue;
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(o.p, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(o.c, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(o.u, 2)); geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mat); m.castShadow = m.receiveShadow = true; grp2.add(m);
  }
  scene.add(grp2); return grp2;
}
function labelSprite(text, sub, kind) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 160; const x = c.getContext('2d');
  x.font = '800 54px -apple-system, Helvetica, Arial, sans-serif'; const w = Math.min(500, Math.max(x.measureText(text).width, sub ? 220 : 0) + 56);
  x.fillStyle = kind === 'cp' ? 'rgba(121,2,29,.92)' : 'rgba(14,17,28,.62)'; x.beginPath(); x.roundRect((512 - w) / 2, 14, w, sub ? 128 : 84, 26); x.fill();
  x.fillStyle = '#fff'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, 256, 56, 470);
  if (sub) { x.font = '500 28px ui-monospace, Menlo, monospace'; x.globalAlpha = 0.85; x.fillText(sub, 256, 110, 470); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthWrite: false, transparent: true, fog: false })); s.userData.aspect = 512 / 160; s.renderOrder = 5; return s;
}
function makeLighthouse(x, y, z) {
  const g = grp(x, y, z);
  g.add(cylM(1.6, 2.2, 14, 10, lm(0xf6f4ee), 0, 7)); g.add(cylM(1.7, 1.7, 0.6, 10, lm(0x1d1f22), 0, 14.3));
  g.add(cylM(1.1, 1.1, 1.8, 8, new THREE.MeshBasicMaterial({ color: 0xfff1b8 }), 0, 15.5)); g.add(cylM(1.4, 0.2, 1.2, 8, lm(0x1d1f22), 0, 17));
  const beam = new THREE.Mesh(new THREE.ConeGeometry(9, 160, 16, 1, true), new THREE.MeshBasicMaterial({ color: 0xfff3c4, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false }));
  beam.geometry.translate(0, -80, 0); beam.rotation.z = Math.PI / 2; const piv = new THREE.Group(); piv.position.y = 15.5; piv.add(beam); g.add(piv); g.userData.beam = piv;
  return g;
}

function realInit() {
  const d = REAL.data;
  // starting season look (Cornwall in January is brown bracken and gorse, not snow)
  if (d.season === 'winter') SEASON_TARGET.winter = [0.25, 0.08, 0];
  SEAS.idx = SEASONS.indexOf(d.season); $('chip-season').textContent = d.season; { const tg = SEASON_TARGET[d.season]; SEASON_U.value.set(tg[0], tg[1], tg[2], 0); }
  camera.far = 14000; camera.updateProjectionMatrix();
  sky.scale.setScalar(6); stars.scale.setScalar(6);
  realFar = buildRealFar();
  realSea = new THREE.Mesh(new THREE.PlaneGeometry(30000, 30000, 1, 1).rotateX(-Math.PI / 2), Object.assign(waterMat.clone(), { transparent: false, opacity: 1 })); realSea.position.y = WATER - 0.05; scene.add(realSea); water.visible = false; // one flat sea, no second wavy layer fighting it
  // the whole route as a line you can follow from the air: done = burgundy, to come = white
  const lp = new Float32Array(REAL.n * 3); for (let i = 0; i < REAL.n; i++) { lp[i * 3] = REAL.X[i]; lp[i * 3 + 1] = REAL.E[i] + WATER + 2.5; lp[i * 3 + 2] = REAL.Z[i]; }
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.BufferAttribute(lp, 3));
  realLineDone = new THREE.Line(lg, new THREE.LineBasicMaterial({ color: 0xd8274a, transparent: true, opacity: 0, fog: false, depthWrite: false }));
  realLineAhead = new THREE.Line(lg, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, fog: false, depthWrite: false }));
  // lapped courses: find where he first comes back to the start, then only draw one lap behind and one ahead
  RL.lapN = REAL.n; for (let i = 1; i < REAL.n; i++) if (REAL.D[i] > 3000 && Math.hypot(REAL.X[i] - REAL.X[0], REAL.Z[i] - REAL.Z[0]) < 120 && REAL.D[REAL.n - 1] - REAL.D[i] > 3000) { RL.lapN = Math.round(i * 0.97); break; }
  realLineAhead.onBeforeRender = () => { const a = RL.li || 0; lg.setDrawRange(a, Math.min(REAL.n, a + RL.lapN) - a); }; for (const c of clouds) { c.userData.h = rand(520, 900); c.scale.setScalar(rand(4, 7)); c.position.y = 0; }
  realLineDone.onBeforeRender = () => { const b = (RL.li || 0) + 1, a = Math.max(0, b - RL.lapN); lg.setDrawRange(a, b - a); };
  realLineDone.frustumCulled = realLineAhead.frustumCulled = false; realLineDone.renderOrder = realLineAhead.renderOrder = 4; scene.add(realLineDone, realLineAhead);
  // a beacon over him for the flyover shots
  realBeacon = new THREE.Group();
  const bm = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 600, 8, 1, true), new THREE.MeshBasicMaterial({ color: 0xff3a64, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })); bm.position.y = 300; realBeacon.add(bm);
  const bs = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex('rgba(255,90,120,1)', 'rgba(255,40,80,0)'), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, opacity: 0 })); realBeacon.add(bs); realBeacon.userData = { beam: bm, glow: bs };
  scene.add(realBeacon);
  // aid stations / checkpoints: arch + gazebo + label; start and finish arches; km posts
  const cps = d.cps.length ? d.cps : [{ name: 'Start', d: 0 }, { name: 'Finish', d: REAL.total }];
  for (const cp of cps) {
    const q = REAL.at(cp.d), y = groundAt(q.x, q.z), first = cp.d <= 1, last = cp.d >= REAL.total - 30;
    const sub = first ? (d.kind === 'plan' ? realClock(0) + ' start' : 'start') : last ? (cp.cut ? 'cut-off ' + cp.cut.slice(11) : 'finish') : cp.cut ? 'cut-off ' + realClockFromIso(cp.cut) : 'checkpoint';
    const arch = makeArch(q.x, y, q.z, q.yaw, [first ? 'START' : last ? 'FINISH' : cp.name.toUpperCase(), first || last ? d.name.toUpperCase().slice(0, 28) : sub]);
    scene.add(arch); realDecor.push(arch);
    if (!first) { const tent = new THREE.Mesh(T.tent, propMat); tent.position.set(q.x + Math.cos(q.yaw) * 6, groundAt(q.x + Math.cos(q.yaw) * 6, q.z - Math.sin(q.yaw) * 6), q.z - Math.sin(q.yaw) * 6); tent.scale.setScalar(1.6); scene.add(tent); realDecor.push(tent); }
    const lab = labelSprite(first ? d.name : cp.name, first ? (d.kind === 'plan' ? 'start ' + realClock(0) : 'start') : (cp.arrive != null ? 'ETA ' + realClock(cp.arrive) + (cp.cut ? ' · cut ' + realClockFromIso(cp.cut) : '') : sub), 'cp');
    lab.position.set(q.x, y + 14, q.z); lab.userData.base = y + 14; lab.userData.cp = true; scene.add(lab); realDecor.push(lab); realCells.labels.set('cp' + cp.d, lab);
  }
  const step = REAL.total > 100000 ? 10000 : REAL.total > 30000 ? 5000 : 1000;
  for (let s = step; s < REAL.total - step / 3; s += step) { const q = REAL.at(s), side = 1.8, px = q.x + Math.cos(q.yaw) * side, pz = q.z - Math.sin(q.yaw) * side; const post = makePost(px, groundAt(px, pz), pz, q.yaw, (s / 1000) + ' KM'); scene.add(post); realDecor.push(post); }
  // places: towns, villages, lighthouses, peaks, castles
  for (const [kind, name, x, z] of d.pois) {
    if (kind === 'pub') continue;
    if (kind === 'lighthouse') { const y = groundAt(x, z); const lh = makeLighthouse(x, y, z); scene.add(lh); lighthouses.push(lh); }
    if (!name) continue;
    const lab = labelSprite(name, kind === 'lighthouse' ? 'lighthouse' : kind === 'peak' ? 'summit' : kind === 'castle' ? 'castle' : '', 'place');
    const y = Math.max(groundAt(x, z), WATER) + ({ city: 70, town: 55, village: 38, hamlet: 26, suburb: 40 }[kind] || 30);
    lab.position.set(x, y, z); lab.userData.base = y; lab.userData.kind = kind; scene.add(lab); realDecor.push(lab);
  }
  // where to start: ?km=12.5, else the beginning; speed: ?x=75, else whatever makes the whole thing ~25 minutes
  const km = parseFloat(QS.get('km')); RL.t = isFinite(km) ? REAL.tAtS(km * 1000) : 0; RL.s = REAL.sAtT(RL.t);
  RL.cp = Math.max(0, REAL.data.cps.findIndex(c => c.d > RL.s + 5)); if (RL.cp === 0 && REAL.data.cps.length && REAL.data.cps.every(c => c.d <= RL.s + 5)) RL.cp = REAL.data.cps.length;
  const xq = Math.round(parseFloat(QS.get('x'))); RL.mult = xq >= 1 && xq <= 5000 ? xq : 5;
  replaySpeed = RL.mult;
  const q = REAL.at(RL.s); P.set(q.x, groundAt(q.x, q.z), q.z); heading = q.yaw; _lastP.copy(P);
  B.mode = 'real'; B.t = 0; setOutfit(RACE_KIT); dog.hidden = true; dog.root.visible = false;
  RL.tag = d.upload ? (REAL_SRC === 'shared' ? (d.kind === 'plan' ? 'Shared plan' : 'Shared GPX') : d.kind === 'plan' ? 'Your plan' : 'Your GPX') : d.kind === 'plan' ? 'Race preview' : 'Strava GPS';
  $('r-tag').textContent = RL.tag; ui.rName.textContent = d.name;
  ui.rMeta.textContent = `${d.sub} · ${d.gain} m up · ` + (d.kind !== 'plan' ? `${hms(REAL.secs)} real pace` : Math.abs(REAL.secs - REAL.baseSecs) > 30 ? `your ${hms(REAL.secs)} finish` : d.upload ? `${hms(REAL.secs)} ${d.target ? 'finish' : 'estimated'}` : `Xavier's predicted ${hms(REAL.secs)}`);
  ui.rTotal.textContent = (REAL.total / 1000).toFixed(1);
  const N = 300, mn = Math.min(...REAL.E), mx = Math.max(...REAL.E), pts = [];
  for (let k = 0; k <= N; k++) { const q2 = REAL.at(k / N * REAL.total); pts.push([k / N * 300, 64 - (q2.e - mn) / Math.max(mx - mn, 1) * 56]); }
  const dd = 'M' + pts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' L');
  ui.rLine.setAttribute('d', dd); ui.rFill.setAttribute('d', dd + ' L300 70 L0 70 Z'); RL.pts = pts;
  // checkpoint ticks on the chart
  const svg = $('r-svg'); for (const cp of d.cps) { if (cp.d <= 1) continue; const l = document.createElementNS('http://www.w3.org/2000/svg', 'line'); const xx = cp.d / REAL.total * 300; l.setAttribute('x1', xx); l.setAttribute('x2', xx); l.setAttribute('y1', 0); l.setAttribute('y2', 70); l.setAttribute('class', 'cp-tick'); svg.insertBefore(l, svg.firstChild); }
  ui.route.hidden = false; $('btn-act').hidden = true; document.body.classList.add('real'); $('r-end').hidden = true; $('r-more').hidden = false; setRouteCompact(matchMedia('(max-width: 720px)').matches); $('btn-speed').hidden = false; $('speed-label').textContent = RL.mult + '×'; $('btn-beacon').hidden = false; $('btn-beacon').addEventListener('click', () => setBeacon(!cam.beacon)); if (RL.mult >= FAST) setBeacon(true, true); $('btn-speed').addEventListener('click', () => setRealSpeed(SPEEDS.find(v => v > RL.mult) || SPEEDS[0]));
  ui.biome.textContent = 'real map';
  document.title = d.name + ' · Gorp real map';
  say(d.upload ? (REAL_SRC === 'shared' ? `${d.name}: shared with you. ${d.kind === 'plan' ? 'The route' : 'The real route and pace'}, ${d.gain} m of climbing.` : d.kind === 'plan' ? `${d.name}: your route on the real map. ${d.gain} m of climbing.` : `${d.name}: your real route at your real pace`) : d.kind === 'plan' ? `${d.name}: ${d.cps.length - 1} checkpoints, ${d.gain} m of climbing. Set your own finish time in maps.` : `${d.name}: the real route and pace from Strava`);
}
function realClockFromIso(iso) { return iso.slice(11, 16); }
function setRealSpeed(s) { s = clamp(Math.round(s), 1, 5000); if (!isFinite(s)) return; RL.mult = replaySpeed = s; if (s >= FAST && !cam.beacon) setBeacon(true, true); else if (s < FAST && cam.autoB) setBeacon(false); else if (cam.manual && cam.manual.dist < manualMin()) cam.manual.dist = manualMin(); $('speed-label').textContent = s + '×'; renderRuns(); toast(s === 1 ? 'real time' : s + '× race time' + (s >= 25 ? ': flying over' : '')); }
function realRestart() { RL.t = 0; RL.s = 0; RL.fin = false; RL.finT = 0; B.mode = 'real'; B.t = 0; RL.cp = 0; dog.hidden = true; dog.root.visible = false; say('from the top'); }
function realSeek(t) { RL.t = clamp(t, 0, REAL.secs); RL.s = REAL.sAtT(RL.t); RL.fin = false; B.mode = 'real'; const q = REAL.at(RL.s); P.set(q.x, groundAt(q.x, q.z), q.z); heading = q.yaw; _lastP.copy(P); cam.tgt.set(P.x, P.y + 1, P.z); RL.gs = 0; flock.anc = null; const ci = REAL.data.cps.findIndex(c => c.d > RL.s + 5); RL.cp = ci < 0 ? REAL.data.cps.length : ci; }

const REAL_LINES = {
  night: ['head torch on. the sea is loud in the dark', 'just the beam and the next marker', 'night section: small steps on the rocks', 'stars over the Atlantic. legs: questionable'],
  day: ['coast path doing coast path things', 'granite, gorse and a headwind', 'eat something. seriously', 'that climb was rude', 'one more cove'],
  done: ['real pace from the GPS', 'this is where it started to hurt', 'same route, same splits', 'every hill here is real'],
  // anyone's planned route: nothing coast-specific
  pnight: ['head torch on', 'just the beam and the next turn', 'night section: small steps', 'stars out. legs: questionable'],
  pday: ['eat something. seriously', 'that climb was rude', 'steady. save some for later', 'drink before you\'re thirsty', 'nice bit of trail, this'],
};
function realThink(dt) {
  B.clock += dt; B.t += dt;
  const prevS = RL.s;
  if (B.mode !== 'finish') {
    RL.t = Math.min(REAL.secs, RL.t + dt * RL.mult); RL.s = REAL.sAtT(RL.t);
    if (RL.t >= REAL.secs) { B.mode = 'finish'; B.t = 0; RL.finT = 0; say(`FINISHED ${REAL.data.name}! ${hms(REAL.secs)}`); camShot('front'); }
  } else if (B.t > 30) realRestart();
  RL.gs = lerp(RL.gs, (RL.s - prevS) / Math.max(dt, 1e-3), 1 - Math.exp(-dt * 2.5));
  const q = REAL.at(RL.s, _rq), ny = groundAt(q.x, q.z);
  if (ny > P.y && RL.gs < 30) stats.vert += ny - P.y;
  stats.dist = RL.s;
  P.x = q.x; P.z = q.z;
  const prevH = heading; heading += angDiff(heading, q.yaw) * (1 - Math.exp(-dt * (RL.gs > 15 ? 2 : 6)));
  turnRate = lerp(turnRate, angDiff(prevH, heading) / Math.max(dt, 1e-3), 1 - Math.exp(-dt * 6));
  speed = B.mode === 'finish' ? 0 : Math.min(RL.gs, 6.5);
  // checkpoints: a stop (we're stood still while the clock runs) gets a line
  const cps = REAL.data.cps;
  while (RL.cp < cps.length && cps[RL.cp].d <= RL.s + 5) { const cp = cps[RL.cp]; if (cp.d > 1 && cp.d < REAL.total - 30) { say(cp.assist ? `${cp.name}: aid station. soup, a sit, crew` : `${cp.name}: checkpoint, keep moving`); if (RL.mult <= 75) camShot('front'); } RL.cp++; }
  if (RL.cp > 0 && cps.length && cps[RL.cp - 1].d > RL.s + 50) RL.cp = cps.findIndex(c => c.d > RL.s + 5); if (RL.cp < 0) RL.cp = cps.length;
  if (B.clock - RL.lastSay > 22 && B.mode === 'real' && RL.gs < 40) { RL.lastSay = B.clock; say(pick(REAL.data.kind !== 'plan' ? REAL_LINES.done : REAL.data.upload ? (nightF > 0.5 ? REAL_LINES.pnight : REAL_LINES.pday) : nightF > 0.5 ? REAL_LINES.night : REAL_LINES.day)); }
  realHud();
  return { forced: true, ground: ny, targetSpeed: speed };
}
function realHud() {
  const f = RL.s / REAL.total, pts = RL.pts, n = pts.length, fi = f * (n - 1), i = Math.floor(fi), a = pts[i], b = pts[Math.min(i + 1, n - 1)], t = fi - i, cur = [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
  ui.rDone.setAttribute('d', 'M' + pts.slice(0, i + 1).map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' L') + ` L${cur[0].toFixed(1)} ${cur[1].toFixed(1)}`);
  ui.rDot.setAttribute('cx', cur[0]); ui.rDot.setAttribute('cy', cur[1]);
  ui.rKm.textContent = (RL.s / 1000).toFixed(1); ui.rTime.textContent = hms(RL.t); ui.rSpeed.textContent = RL.mult + '×';
  const cps = REAL.data.cps, nx = cps.find(c => c.d > RL.s + 5);
  let txt = realClock(RL.t);
  if (nx) {
    txt += ` · next ${nx.name} in ${((nx.d - RL.s) / 1000).toFixed(1)} km`;
    if (nx.arrive != null && REAL.data.kind === 'plan') txt += `, ETA ${realClock(nx.arrive, false)}` + (nx.cut ? ` (cut-off ${realClockFromIso(nx.cut)})` : '');
  } else if (B.mode === 'finish' || RL.fin) txt += ' · finished';
  else txt += ` · ${((REAL.total - RL.s) / 1000).toFixed(1)} km to the finish`;
  $('r-next').textContent = txt;
}
function realWorld(dt) {
  const camD = camera.position.distanceTo(P);
  // detailed chunks only when we're close enough to see them (with a margin so it doesn't flip on and off)
  RL.near = RL.near ? camD < 520 && RL.gs < 75 : camD < 400 && RL.gs < 55;
  updateChunks(P.x, P.z, RL.near ? (B.clock < 3 ? 8 : RL.gs > 20 ? 5 : 3) : 0);
  if (!RL.near) for (const [k, c] of chunks) { disposeChunk(c); chunks.delete(k); }
  const nr = RL.near ? builtReach(P.x, P.z, CH, VIEW_R, (i, j) => { const c = chunks.get(key(i, j)); return !!c && !c.dirty; }) : 0;
  nearU.value.set(P.x, P.z, nr, nr > 0 ? 1 : 0);
  // middle layer around him
  { const R = 2, ti = Math.floor(P.x / MID), tj = Math.floor(P.z / MID);
    for (const [k, m] of midTiles) { const [a, b] = k.split(',').map(Number); if (Math.abs(a - ti) > R + 1 || Math.abs(b - tj) > R + 1) { disposeObj(m); midTiles.delete(k); } }
    const want = []; for (let dz = -R; dz <= R; dz++) for (let dx = -R; dx <= R; dx++) if (!midTiles.has((ti + dx) + ',' + (tj + dz))) want.push([dx * dx + dz * dz, ti + dx, tj + dz]);
    want.sort((a, b) => a[0] - b[0]); for (let q = 0; q < Math.min(B.clock < 3 ? 25 : 2, want.length); q++) midTiles.set(want[q][1] + ',' + want[q][2], buildMidTile(want[q][1], want[q][2]));
    const mr = builtReach(P.x, P.z, MID, R, (i, j) => midTiles.has(i + ',' + j)); midU.value.set(P.x, P.z, mr, mr > 0 ? 1 : 0); }
  // paths + buildings around him (rebuilt as he moves; skipped in fast flyovers)
  RL.cellT -= dt;
  if (RL.cellT < 0) {
    RL.cellT = 0.25;
    const PC = REAL.PC, ccx = Math.floor(P.x / PC), ccz = Math.floor(P.z / PC);
    const sync = (map, R, build, budget) => {
      for (const [k, m] of map) { const [x, z] = k.split(',').map(Number); if (Math.abs(x - ccx) > R + 1 || Math.abs(z - ccz) > R + 1 || !RL.near) { if (m) disposeObj(m); map.delete(k); } }
      if (!RL.near) return;
      const want = []; for (let z = -R; z <= R; z++) for (let x = -R; x <= R; x++) if (!map.has((ccx + x) + ',' + (ccz + z))) want.push([x * x + z * z, ccx + x, ccz + z]);
      want.sort((a, b) => a[0] - b[0]); for (let i = 0; i < Math.min(budget, want.length); i++) { const [, x, z] = want[i]; map.set(x + ',' + z, build(x, z)); }
    };
    sync(realCells.paths, 1, buildPathCell, 3); sync(realCells.blds, 2, buildBldCell, 3);
  }
  // route line + beacon fade in as the camera pulls away
  const far = sstep(70, 260, camD), i = Math.max(1, Math.min(REAL.n - 1, Math.round(RL.s / REAL.total * (REAL.n - 1))));
  realLineDone.material.opacity = far * 0.95;
  realLineAhead.material.opacity = far * 0.75; realLineAhead.visible = realLineDone.visible = far > 0.01; RL.li = i;
  realBeacon.position.set(P.x, P.y, P.z); const bf = sstep(120, 500, camD);
  realBeacon.userData.beam.material.opacity = bf * 0.45; realBeacon.userData.glow.material.opacity = bf; realBeacon.userData.glow.position.y = 6 + camD * 0.01; realBeacon.userData.glow.scale.setScalar(10 + camD * 0.035);
  // labels: readable size at any distance, hidden when very far
  for (const o of realDecor) if (o.isSprite) {
    const d = camera.position.distanceTo(o.position), big = o.userData.cp || o.userData.kind === 'city' || o.userData.kind === 'town';
    const sc = clamp(d * 0.055, 6, big ? 260 : 160); o.scale.set(sc * o.userData.aspect / 3.2, sc / 3.2, 1);
    o.material.opacity = (1 - sstep(big ? 9000 : 3500, big ? 11000 : 4500, d)) * sstep(6, 25, d);
    o.visible = o.material.opacity > 0.01;
  }
  for (const lh of lighthouses) lh.userData.beam.rotation.y += dt * 1.1, lh.userData.beam.children[0].material.opacity = nightF * 0.28;
  realSea.position.x = camera.position.x; realSea.position.z = camera.position.z;
  // depth precision: push the near plane out as the camera pulls back (stops far land and sea flickering through each other)
  const nearP = clamp(camD * 0.04, 0.1, 25); if (Math.abs(camera.near - nearP) > nearP * 0.1) { camera.near = nearP; camera.updateProjectionMatrix(); }
  wallMat.emissiveIntensity = sstep(0.25, 0.7, nightF) * 0.85;
  // a realistic sky: the real sun on that date at that place
  ui.time.textContent = realClock(RL.t);
}

// ───────────────────────────────── main loop
B.biome = dominant(biomeAt(P.x, P.z)); ui.biome.textContent = B.biome; setOutfit(randomFit(B.biome));
if (REAL) realInit();
updateChunks(P.x, P.z, 30);
cam.tgt.set(P.x, P.y + 1, P.z); cam.look.copy(cam.tgt);
if (!REAL) say(wanderLine()); renderCams(); renderRuns();
setTimeout(() => $('loading').classList.add('done'), 200);
setTimeout(() => $('loading').remove(), 1400);

const clock = new THREE.Clock();
let lastHud = 0, lastPlant = 0, wClock = 0;
// adaptive resolution: if frames are slow for a few seconds, render fewer pixels (and claw it back when things are smooth)
const perf = { acc: 0, n: 0, t: 0 };
function adapt(dt) {
  if (document.hidden || dt > 0.25) return; perf.acc += dt; perf.n++; perf.t += dt; if (perf.t < 3) return;
  const avg = perf.acc / perf.n; perf.acc = perf.n = perf.t = 0;
  const max = Math.min(devicePixelRatio, COARSE ? 1.5 : 2);
  const next = avg > 1 / 40 ? Math.max(0.75, pixelRatio - 0.25) : avg < 1 / 57 ? Math.min(max, pixelRatio + 0.25) : pixelRatio;
  if (next !== pixelRatio) { pixelRatio = next; renderer.setPixelRatio(pixelRatio); renderer.setSize(innerWidth, innerHeight); }
}
function frame() { requestAnimationFrame(frame); const dt = clock.getDelta(); adapt(dt); tick(Math.min(dt, 1 / 20), true); }
function tick(dt, draw) {
  const r = think(dt);
  const prevY = P.y;
  if (!r.forced) {
    speed = lerp(speed, r.targetSpeed, 1 - Math.exp(-dt * 4));
    P.x += Math.sin(heading) * speed * dt; P.z += Math.cos(heading) * speed * dt; stats.dist += speed * dt;
  }
  const g = groundAt(P.x, P.z);
  const swimming = !r.forced && g < WATER - 0.55;
  P.y = r.forced ? r.ground : swimming ? WATER - 0.55 + Math.sin(B.clock * 3) * 0.05 : g;
  if (P.y > prevY && !swimming && B.mode !== 'ski') stats.vert += P.y - prevY;

  // animation
  extraSpin = 0;
  if (B.mode === 'act') actAnim(B.t, dt);
  else if (B.mode === 'camp') campAnim(dt);
  else if (B.mode === 'paddle') paddleAnim(dt);
  else {
    if (B.mode === 'summit' || B.mode === 'finish') { if (B.mode === 'summit' && B.t > 3.6) animate('idle', B.t, 0); else animate('celebrate', B.t, 0); }
    else if (B.mode === 'ski') {
      const sp = Math.hypot(S.vx, S.vz);
      if (S.crash > 0) animate('crash', B.t, 0);
      else if (S.escape !== null) animate('skate', B.t, 0);
      else { const gu = S.airT / Math.max(0.3, S.airMax); animate('ski', B.t, 0, { air: S.air && S.airT > 0.12, grab: S.air && S.grab && gu > 0.18 && gu < 0.8 ? S.grab : null, butter: !!S.butter, speed: sp, crouch: clamp((sp - 6) / 14, 0, 1) }); }
      S.out *= Math.exp(-dt * 9); extraSpin = S.spin + S.out;
      if (S.air && S.flipRate) { JT.pivotY = 0.7; JT.moverX = S.flip; J.moverX = S.flip; J.pivotY = 0.7; }
      speed = sp;
      if (!S.air && !S.rail && S.crash <= 0 && sp > 1) trackPush(P.x, P.z, heading);
      if (S.air) trackS.last = null;
    }
    else if (B.mode === 'lift') animate('glide', B.clock, 0);
    else if (B.mode === 'toLift') animate('skate', B.clock, 0);
    else if (B.mode === 'glide') {
      if (GL.phase === 'fly') { animate('glide', B.clock, 0); JT.moverZ = GL.bank * 0.6; }
      else animate(speed > 0.5 ? 'run' : 'idle', B.clock, phase, { speed });
    }
    else if (swimming) animate('swim', B.clock, 0);
    else if (speed < 0.3) animate('idle', B.clock, 0);
    else {
      const ah = groundAt(P.x + Math.sin(heading) * 1.5, P.z + Math.cos(heading) * 1.5), grade = (ah - g) / 1.5;
      if (B.mode !== 'route') anim = grade > 0.38 || (B.mode === 'climb' && grade > 0.2) ? 'hike' : 'run';
      animate(anim, B.clock, phase, { speed });
    }
    if (B.mode !== 'summit' && B.mode !== 'finish') airY = lerp(airY, 0, 1 - Math.exp(-dt * 10));
    applyJoints(dt, B.mode === 'ski' && S.air && S.flipRate !== 0);
  }
  const cadence = Math.min(anim === 'hike' ? 5.5 + speed * 0.9 : 7.5 + speed * 0.75, 21);
  phase += dt * cadence;
  // footprints in snow and sand
  const plant = Math.floor(phase / Math.PI);
  if (plant !== lastPlant) {
    lastPlant = plant;
    const bz = biomeAt(P.x, P.z);
    if ((B.mode === 'wander' || B.mode === 'climb' || B.mode === 'route' || (B.mode === 'glide' && GL.phase !== 'fly')) && !swimming && speed > 0.5) sfx.step(dominant(bz));
    if ((B.mode === 'wander' || B.mode === 'climb' || B.mode === 'route') && !swimming && speed > 0.5 && (bz.snow > 0.5 || bz.desert > 0.5 || (bz.forest > 0.6 && SEASON_U.value.y > 0.6))) {
      const side = plant % 2 ? 1 : -1, ox = Math.cos(heading) * 0.12 * side, oz = -Math.sin(heading) * 0.12 * side;
      const snowy = bz.snow > 0.5 || (bz.forest > 0.6 && SEASON_U.value.y > 0.6); stampPrint(P.x + ox, P.z + oz, heading, snowy ? 0x7d93b8 : 0x9a6a3a);
      if (snowy) for (let i = 0; i < 3; i++) spray.emit(P.x + ox, P.y + 0.05, P.z + oz, -Math.sin(heading) * rand(0.3, 1) + rand(-0.4, 0.4), rand(0.8, 1.8), -Math.cos(heading) * rand(0.3, 1) + rand(-0.4, 0.4), rand(0.35, 0.55), rand(0.08, 0.15));
    }
  }

  if (G.wing.visible) { const f = B.mode === 'glide' && GL.phase === 'fly' ? 1 : GL.inflate; G.wing.scale.set(0.3 + 0.7 * f, f, 0.3 + 0.7 * f); G.wing.rotation.set(-(1 - f) * 1.2, 0, B.mode === 'glide' ? GL.bank : 0); }
  G.root.position.set(P.x, P.y + airY, P.z);
  G.root.rotation.y = heading + extraSpin;
  updateDog(dt); if (!REAL || RL.gs < 12) updateWild(dt); updateFish(dt);

  // world
  if (REAL) realWorld(dt); else updateChunks(P.x, P.z, B.clock < 3 || B.mode === 'summit' || B.mode === 'glide' || ((B.mode === 'route' || B.mode === 'ski') && B.t < 2.5) ? 6 : 2);
  water.position.set(Math.round(P.x / 10) * 10, WATER, Math.round(P.z / 10) * 10);
  const wp = waterGeo.attributes.position.array, tt = B.clock;
  for (let i = 0; i < wp.length; i += 3) { const wx = waterBase[i] + water.position.x, wz = waterBase[i + 2] + water.position.z; wp[i + 1] = Math.sin(wx * 0.21 + tt * 1.1) * 0.18 + Math.cos(wz * 0.17 + tt * 0.8) * 0.18; }
  waterGeo.attributes.position.needsUpdate = true;
  if (fire) { const fl = fire.userData.flames; fl.children.forEach((f, i) => { f.scale.set(1 + Math.sin(tt * 13 + i) * 0.12, 1 + Math.sin(tt * 9 + i * 2) * 0.25, 1); }); fire.userData.light.intensity = 4 + Math.sin(tt * 17) * 0.8 + Math.sin(tt * 7) * 0.6; if (Math.random() < 0.3) dust.emit(fire.position.x, fire.position.y + 0.6, fire.position.z, rand(-0.3, 0.3), rand(1.5, 3), rand(-0.3, 0.3), 1.2, 0.08); }

  // weather + sky
  const bz = biomeAt(P.x, P.z);
  wClock += dt;
  const storm = sstep(0.2, 0.9, 0.5 + 0.5 * Math.sin(wClock / 37) * Math.cos(wClock / 23));
  const scale = renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
  for (const w of [snowW, flakeW, leafW, dustW, flyW, pollenW, rainW]) { w.points.visible = w.uniforms.opacity.value > 0.01; w.uniforms.time.value = wClock; w.uniforms.camPos.value.copy(camera.position); w.uniforms.scale.value = scale; }
  spray.m.uniforms.scale.value = scale; dust.m.uniforms.scale.value = scale; drift.m.uniforms.scale.value = scale; breath.m.uniforms.scale.value = scale;
  snowW.uniforms.opacity.value = lerp(snowW.uniforms.opacity.value, Math.max(sstep(0.35, 0.8, bz.snow) * (0.55 + storm * 0.45), bz.forest * SEASON_U.value.y * (0.3 + storm * 0.5)), dt * 0.8);
  snowW.uniforms.wind.value.set(0.6 + storm * 3.5, 0, 0.4 + storm * 1.5); snowW.uniforms.fall.value = 2.0 + storm * 1.2;
  flakeW.uniforms.opacity.value = snowW.uniforms.opacity.value * (0.7 - storm * 0.3); flakeW.uniforms.wind.value.copy(snowW.uniforms.wind.value).multiplyScalar(0.6);
  // spindrift: loose snow blowing along the ground, and his breath in the cold
  if (bz.snow > 0.5) {
    const rate = (4 + storm * 40) * dt * bz.snow, wx = 0.6 + storm * 3.5, wz = 0.4 + storm * 1.5;
    for (let i = 0; i < rate + Math.random() - 0.5; i++) { const a = rand(0, Math.PI * 2), r = rand(2, 16), x = P.x + Math.sin(a) * r, z = P.z + Math.cos(a) * r; drift.emit(x, groundAt(x, z) + rand(0, 0.25), z, wx * rand(1.2, 2.2), rand(0.1, 0.6), wz * rand(1.2, 2.2), rand(1.2, 2.4), rand(0.12, 0.3)); }
  }
  breathT -= dt;
  if (breathT < 0 && (bz.snow > 0.5 || nightF > 0.6 || SEASON_U.value.y > 0.6) && !swimming && B.mode !== 'lift') {
    breathT = anim === 'run' || anim === 'hike' || B.mode === 'ski' ? rand(0.8, 1.2) : rand(2.2, 3.2);
    G.head.getWorldPosition(_bp); const fx = Math.sin(heading + extraSpin), fz = Math.cos(heading + extraSpin);
    for (let i = 0; i < 4; i++) breath.emit(_bp.x + fx * 0.28, _bp.y + 0.12, _bp.z + fz * 0.28, fx * rand(0.4, 0.9) + rand(-0.15, 0.15), rand(0.05, 0.25), fz * rand(0.4, 0.9) + rand(-0.15, 0.15), rand(0.8, 1.3), rand(0.08, 0.14));
    if (!dog.hidden && dog.root.visible) for (let i = 0; i < 2; i++) breath.emit(dog.x + Math.sin(dog.h) * 0.6, dog.y + 0.75, dog.z + Math.cos(dog.h) * 0.6, Math.sin(dog.h) * 0.4, 0.1, Math.cos(dog.h) * 0.4, 0.8, 0.06);
  }
  dustW.uniforms.opacity.value = lerp(dustW.uniforms.opacity.value, sstep(0.4, 0.8, bz.desert) * (0.25 + storm * 0.45), dt * 0.8); dustW.uniforms.wind.value.set(3 + storm * 6, 0, 1.2);
  flyW.uniforms.opacity.value = lerp(flyW.uniforms.opacity.value, nightF * (bz.forest + bz.jungle) * 1.0, dt);
  pollenW.uniforms.opacity.value = lerp(pollenW.uniforms.opacity.value, (1 - nightF) * (bz.forest * (0.5 + SEASON_U.value.z) + bz.jungle * 0.8) * (1 - SEASON_U.value.y), dt);
  { const sv = SEASON_U.value, lf = bz.forest * Math.max(sv.x, sv.z * 0.8); leafW.uniforms.opacity.value = lerp(leafW.uniforms.opacity.value, lf * 0.9, dt); leafW.uniforms.color.value.set(sv.z > sv.x ? 0xf6b9cc : 0xd9772b); leafW.uniforms.wind.value.set(0.8 + storm * 2, 0, 0.5); }
  const rain = sstep(0.55, 0.95, storm) * (bz.jungle + bz.forest * 0.6) * (1 - bz.snow);
  rainW.uniforms.opacity.value = lerp(rainW.uniforms.opacity.value, rain * 0.85, dt * 0.8); rainW.uniforms.wind.value.set(1.5 + storm * 2, 0, 0.6);
  if (rain > 0.3 && B.mode === 'wander' && Math.random() < dt / 30) say(pick(['Gore-Tex earning its keep', 'it is properly raining', 'hood up. vibes intact.']));
  if (REAL) { const cd = camera.position.distanceTo(P); scene.fog.near = lerp(500, 140, rain * 0.7) + cd * 0.6; scene.fog.far = lerp(7000, 1400, rain * 0.7) + cd * 1.5; }
  else { scene.fog.near = lerp(90, 35, Math.max(bz.snow * storm * 0.8, rain * 0.7)); scene.fog.far = lerp(330, 190, Math.max(bz.snow * storm * 0.8, rain * 0.7)); }
  spray.update(dt); dust.update(dt, -2); drift.update(dt, -0.4); breath.update(dt, 0.25);
  updatePoofs(dt); updateLift(dt);
  for (const d of decor) if (d.userData.flag) d.userData.flag.rotation.y = Math.sin(tt * 3 + d.position.x) * 0.25;
  // clouds drift and wrap
  for (const c of clouds) {
    c.position.x += dt * 2.2; c.position.z += dt * 0.8;
    const dx = c.position.x - P.x, dz = c.position.z - P.z;
    if (dx * dx + dz * dz > 520 * 520 || c.position.y === 0) { const a = rand(0, Math.PI * 2), r = c.position.y === 0 ? rand(60, 480) : 480; c.position.set(P.x + Math.cos(a) * r - (c.position.y === 0 ? 0 : 200), P.y * 0.3 + c.userData.h, P.z + Math.sin(a) * r); }
  }
  // birds circle overhead in the day
  flock.a += dt * 0.25;
  if (REAL) { // real maps: the flock lives at a spot on the map and circles there; he runs past it (a new flock waits further along)
    if (!flock.anc || Math.hypot(flock.anc.x - P.x, flock.anc.z - P.z) > 650) {
      const ahead = REAL.at(Math.min(REAL.total, RL.s + 300 + Math.random() * 300)), side = (Math.random() - 0.5) * 160;
      const ax = ahead.x + Math.cos(ahead.yaw) * side, az = ahead.z - Math.sin(ahead.yaw) * side;
      flock.anc = { x: ax, z: az, y: Math.max(groundAt(ax, az), WATER) + 24 + Math.random() * 14 };
    }
    flock.c.set(flock.anc.x + Math.cos(flock.a * 0.3) * 20, flock.anc.y, flock.anc.z + Math.sin(flock.a * 0.3) * 20);
  } else flock.c.set(P.x + Math.cos(flock.a * 0.3) * 20, Math.max(P.y, WATER) + 22, P.z + Math.sin(flock.a * 0.3) * 20);
  birds.forEach((b, i) => {
    const a = flock.a + i * 0.25; b.visible = nightF < 0.5 && !(REAL && RL.gs > 40);
    b.position.set(flock.c.x + Math.cos(a) * flock.r + b.userData.off.x, flock.c.y + b.userData.off.y + Math.sin(tt + i) * 0.6, flock.c.z + Math.sin(a) * flock.r + b.userData.off.z);
    b.rotation.y = -a; const fl = Math.sin(tt * 9 + b.userData.ph) * 0.6; b.userData.wl.rotation.z = fl; b.userData.wr.rotation.z = -fl;
  });
  if (!REAL && B.mode !== 'route' && B.mode !== 'finish' && !ui.route.hidden && B.clock - B.routeDone > 6) ui.route.hidden = true;

  sfx.update(dt, { rain, storm, snow: bz.snow, desert: bz.desert, green: bz.forest + bz.jungle, day: nightF < 0.5, glide: B.mode === 'glide' && GL.phase === 'fly' ? 1 : 0, ski: B.mode === 'ski' ? Math.hypot(S.vx, S.vz) : 0, skiGround: B.mode === 'ski' && !S.air && S.crash <= 0, turn: turnRate, height: Math.max(0, P.y - groundAt(P.x, P.z)), fire: !!fire, mood: nightF > 0.5 ? 'night' : bz.snow > 0.5 ? 'snow' : bz.desert > 0.5 ? 'desert' : 'day', calm: B.mode === 'camp' && ['stars', 'sleep'].includes(CAMP.stage) ? 1 : 0 });
  if (!dog.hidden && Math.random() < dt / 25) sfx.bark();
  updateCamera(dt);
  SEE.a.value.copy(camera.position); SEE.b.value.set(P.x, P.y + 0.9 + airY, P.z);
  updateSky(dt, P.x, P.y, P.z, bz.snow);
  sun.intensity *= 1 - rain * 0.35; hemi.intensity *= 1 - rain * 0.2; // overcast when it pours
  sky.position.copy(camera.position); stars.position.copy(camera.position);

  drawMap(dt);
  if (tt - lastHud > 0.25) { lastHud = tt; ui.dist.textContent = (stats.dist / 1000).toFixed(2); ui.vert.textContent = Math.round(stats.vert); ui.ski.textContent = stats.ski; ui.air.textContent = stats.air; }
  if (draw) renderer.render(scene, camera);
}

// ── real maps: share a link to this map at this spot. Uploaded routes are stored (gzipped, ~50 KB) by the share function.
async function shareSpot() {
  if (!REAL) return;
  const km = (RL.s / 1000).toFixed(1), tq = REAL.data.kind === 'plan' && Math.abs(REAL.secs - REAL.baseSecs) > 30 ? `&t=${Math.round(REAL.secs)}` : '';
  let base;
  if (REAL_SRC === 'upload' || REAL_SRC === 'shared') {
    let id = REAL.data.shareId;
    if (!id) {
      toast('making a share link…');
      try {
        const up = JSON.parse(localStorage.getItem('gorp.upload') || 'null'); if (!up) throw new Error('no route');
        const body = await gzip(new TextEncoder().encode(JSON.stringify(up.spec)));
        const r = await fetch('/api/share', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body });
        if (!r.ok) throw new Error((await r.text()) || r.status);
        id = (await r.json()).id; REAL.data.shareId = id; up.shareId = id; localStorage.setItem('gorp.upload', JSON.stringify(up));
      } catch (e) { console.error(e); toast('couldn\'t make a share link just now. try again in a bit'); return; }
    }
    base = `?s=${id}`;
  } else if (REAL_SRC === 'private') { toast('your own runs stay private. share the Arc or upload a GPX'); return; }
  else base = `?real=${REAL.slug}`;
  const url = `${location.origin}/${base}&km=${km}&x=${RL.mult}${tq}`;
  const title = `${REAL.data.name} · km ${km}`;
  if (navigator.share && matchMedia('(pointer: coarse)').matches) { navigator.share({ title, text: title + ' on Gorp', url }).catch(() => {}); return; }
  navigator.clipboard.writeText(url).then(() => toast('link copied. anyone can open it, no account'), () => prompt('copy this link', url));
}
if (REAL) {
  $('btn-share').hidden = REAL_SRC === 'private'; $('btn-photo').hidden = true; $('btn-album').hidden = true;
  $('btn-share').addEventListener('click', shareSpot);
  addEventListener('keydown', (e) => {
    if (e.target.closest && e.target.closest('input,textarea')) return;
    if (e.key === 's' || e.key === 'S') shareSpot();
    if (e.key === '+' || e.key === '=') setRealSpeed(SPEEDS.find(v => v > RL.mult) || RL.mult);
    if (e.key === '-' || e.key === '_') setRealSpeed([...SPEEDS].reverse().find(v => v < RL.mult) || RL.mult);
  });
}
frame();
// console helpers for poking at him
window.gorp = { nearbyObstacles, SEE, REAL, RL, realCells, flock, pickGPX, unlock, 
  step(seconds) { const n = Math.round(seconds * 30); for (let i = 0; i < n; i++) tick(1 / 30, i === n - 1); return [B.mode, B.act, B.biome, statusText]; },
  goto(want) { for (let r = 100; r < 6000; r += 100) for (let i = 0; i < 36; i++) { const a = i / 36 * Math.PI * 2, x = P.x + Math.sin(a) * r, z = P.z + Math.cos(a) * r; if (biomeAt(x, z)[want] > 0.95 && groundAt(x, z) > WATER + 1) { resetModes(); P.x = x; P.z = z; P.y = groundAt(x, z); B.mode = 'wander'; cam.tgt.set(P.x, P.y + 1, P.z); _lastP.copy(P); return [x, z]; } } return null; },
  ski() { resetModes(); const pk = findPeak(); P.x = pk.x; P.z = pk.z; P.y = groundAt(P.x, P.z); _lastP.copy(P); cam.tgt.set(P.x, P.y + 1, P.z); B.mode = 'summit'; B.t = 3; G.packSkis.visible = true; return pk; },
  park() { const pk = this.ski(); B.forceKind = 'park'; return pk; },
  glide() { resetModes(); const pk = findPeak(); P.x = pk.x; P.z = pk.z; P.y = groundAt(P.x, P.z); _lastP.copy(P); cam.tgt.set(P.x, P.y + 1, P.z); B.mode = 'summit'; B.t = 3; B.intent = 'glide'; return pk; },
  B, P, S, GL, dog, startAct, startReplay, ROUTES, renderer, scene, camera, cam, setOutfit, OUTFITS, skipTo: (t) => { dayT = t; }, camp: () => { resetModes(); startCamp(); }, paddle: () => { const lk = lakeNear(); if (lk) { resetModes(); startPaddle(lk); } return lk; }, FLOW, CAMP, setWatch, WILD, makeAnimal, setChapter, setWeather: (w) => { wClock = w; }, get route() { return route; }, get piste() { return piste; },
};
