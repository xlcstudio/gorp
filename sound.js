// Tiny synthesized soundscape: no audio files, all WebAudio. Off until the visitor turns it on.
let ctx = null, master, noiseBuf, wind, windF, swoosh, swooshF, on = false;
const rand = (a, b) => a + Math.random() * (b - a);

function noiseSrc() { const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true; return s; }
function init() {
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  master = ctx.createGain(); master.gain.value = 0; master.connect(ctx.destination);
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0); let b = 0; for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; b = (b + 0.02 * w) / 1.02; d[i] = w * 0.5 + b * 3; }
  // wind bed
  const n1 = noiseSrc(); windF = ctx.createBiquadFilter(); windF.type = 'lowpass'; windF.frequency.value = 400; windF.Q.value = 0.7;
  wind = ctx.createGain(); wind.gain.value = 0; n1.connect(windF).connect(wind).connect(master); n1.start();
  // ski swoosh
  const n2 = noiseSrc(); swooshF = ctx.createBiquadFilter(); swooshF.type = 'bandpass'; swooshF.frequency.value = 1200; swooshF.Q.value = 0.9;
  swoosh = ctx.createGain(); swoosh.gain.value = 0; n2.connect(swooshF).connect(swoosh).connect(master); n2.start();
}
function burst({ type = 'lowpass', f = 800, q = 1, dur = 0.08, vol = 0.1, at = 0 }) {
  if (!on) return; const t = ctx.currentTime + at, s = noiseSrc(), fl = ctx.createBiquadFilter(), g = ctx.createGain();
  fl.type = type; fl.frequency.value = f; fl.Q.value = q; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(fl).connect(g).connect(master); s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.05);
}
function tone({ f0, f1, dur, vol = 0.05, type = 'sine', at = 0, lp = 0 }) {
  if (!on) return; const t = ctx.currentTime + at, o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + Math.min(0.02, dur / 4)); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  let node = o; if (lp) { const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = lp; o.connect(fl); node = fl; }
  node.connect(g).connect(master); o.start(t); o.stop(t + dur + 0.05);
}
let birdT = 3, crickT = 1, crackT = 0;

// ── lo-fi radio: a generative chill beat (Rhodes-ish keys, soft drums, bass, vinyl crackle). The mood follows the world.
const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);
const PROGS = { // [root, chord tones] per bar, MIDI notes
  day: [[48, [64, 67, 71, 74]], [45, [60, 64, 67, 71]], [50, [65, 69, 72, 76]], [43, [62, 65, 69, 71]]],      // Cmaj9 Am9 Dm9 G13-ish
  night: [[45, [60, 64, 67, 71]], [41, [57, 60, 64, 67]], [50, [60, 65, 69, 72]], [52, [62, 67, 71, 74]]],    // Am9 Fmaj7 Dm7 Em7
  snow: [[41, [64, 67, 69, 72]], [48, [64, 67, 71, 74]], [45, [64, 67, 71, 72]], [43, [62, 66, 69, 71]]],     // Fmaj9#11 Cmaj9 Am(add9) Gmaj7
  desert: [[50, [65, 69, 72, 74]], [48, [64, 67, 70, 74]], [46, [62, 65, 69, 72]], [45, [60, 64, 67, 72]]],
};
let radioOn = false, mbus, mlp, step = 0, nextT = 0, timer = null, mood = 'day', calm = 0, prog = PROGS.day;
function keys(notes, t, dur, vol) {
  for (const n of notes) for (const det of [-4, 4]) {
    const o = ctx.createOscillator(), g = ctx.createGain(); o.type = det < 0 ? 'sine' : 'triangle'; o.frequency.value = midi(n); o.detune.value = det + rand(-3, 3);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol * (det < 0 ? 1 : 0.35), t + 0.02 + Math.random() * 0.03); g.gain.exponentialRampToValueAtTime(vol * 0.35, t + 0.5); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(mbus); o.start(t); o.stop(t + dur + 0.05);
  }
}
function mtone(f0, f1, t, dur, vol, type = 'sine') { const o = ctx.createOscillator(), g = ctx.createGain(); o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); o.connect(g).connect(mbus); o.start(t); o.stop(t + dur + 0.05); }
function mnoise(f, q, t, dur, vol, type = 'bandpass') { const s = noiseSrc(), fl = ctx.createBiquadFilter(), g = ctx.createGain(); fl.type = type; fl.frequency.value = f; fl.Q.value = q; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); s.connect(fl).connect(g).connect(mbus); s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.05); }
const BEAT = 60 / 74 / 4; // 16th notes at 74 bpm
function schedule() {
  while (nextT < ctx.currentTime + 0.25) {
    const t = nextT, s16 = step % 16, bar = Math.floor(step / 16) % 4, swing = s16 % 2 ? BEAT * 0.18 : 0, tt = t + swing;
    if (s16 === 0 && bar === 0) prog = PROGS[mood] || PROGS.day;
    const [root, chord] = prog[bar];
    const drums = calm < 0.5;
    if (s16 === 0) keys(chord, tt, BEAT * 14, 0.022);
    if (s16 === 10 && Math.random() < 0.7) keys(chord.slice(1, 3).map(n => n + (Math.random() < 0.3 ? 12 : 0)), tt, BEAT * 5, 0.014);
    if (Math.random() < 0.18 && s16 % 2 === 0 && s16 > 2) { const n = chord[(Math.random() * 4) | 0] + 12; keys([n], tt, BEAT * 3, 0.012); } // little melody fills
    if (s16 === 0 || s16 === 7 || (s16 === 10 && Math.random() < 0.5)) mtone(midi(root), midi(root) * 0.995, tt, BEAT * (s16 === 0 ? 6 : 3), 0.09, 'sine');
    if (drums) {
      if (s16 === 0 || s16 === 10 || (s16 === 7 && Math.random() < 0.35)) { mtone(115, 42, tt, 0.28, 0.32); }
      if (s16 === 4 || s16 === 12) { mnoise(1800, 0.7, tt, 0.16, 0.07); mnoise(220, 1, tt, 0.08, 0.05, 'lowpass'); }
      if (s16 % 2 === 0 && Math.random() < 0.85) mnoise(7000, 1.5, tt, 0.03, s16 % 4 ? 0.012 : 0.02, 'highpass');
    }
    if (Math.random() < 0.5) mnoise(rand(2500, 5000), 2, tt + rand(0, BEAT), 0.012, rand(0.004, 0.014), 'highpass'); // vinyl crackle
    nextT += BEAT; step++;
  }
}
function setRadio(v) {
  if (!ctx) init();
  radioOn = v;
  if (v && !mbus) { mbus = ctx.createGain(); mbus.gain.value = 0; mlp = ctx.createBiquadFilter(); mlp.type = 'lowpass'; mlp.frequency.value = 2400; mlp.Q.value = 0.5; mbus.connect(mlp).connect(master); }
  if (v) { nextT = ctx.currentTime + 0.1; step = 0; mbus.gain.setTargetAtTime(0.85, ctx.currentTime, 1.2); if (!timer) timer = setInterval(schedule, 90); }
  else if (mbus) { mbus.gain.setTargetAtTime(0, ctx.currentTime, 0.4); setTimeout(() => { if (!radioOn && timer) { clearInterval(timer); timer = null; } }, 1500); }
}
export const sfx = {
  get on() { return on; },
  get radio() { return radioOn; },
  set(v, radio = false) { // sound on/off, plus the lo-fi radio on top
    if (!ctx) init();
    on = v; if (on && ctx.state === 'suspended') ctx.resume();
    master.gain.setTargetAtTime(on ? 0.9 : 0, ctx.currentTime, 0.25);
    setRadio(on && radio);
  },
  toggle() { this.set(!on); return on; },
  // called every frame with what's going on in the world
  update(dt, w) {
    if (!on) return; const t = ctx.currentTime;
    if (radioOn) { mood = w.mood || 'day'; calm = w.calm || 0; mlp.frequency.setTargetAtTime(calm > 0.5 ? 900 : mood === 'night' ? 1600 : 2400, t, 2); }
    const windAmt = 0.025 + (w.rain || 0) * 0.1 + w.storm * w.snow * 0.12 + w.desert * w.storm * 0.06 + w.glide * 0.09 + Math.min(w.ski, 16) * 0.004 + w.height * 0.0006;
    wind.gain.setTargetAtTime(Math.min(0.22, windAmt), t, 0.4); windF.frequency.setTargetAtTime(300 + (w.rain || 0) * 1800 + w.storm * 500 + w.glide * 300 + w.ski * 25, t, 0.5);
    swoosh.gain.setTargetAtTime(w.skiGround ? Math.min(0.12, w.ski * 0.008) : 0, t, 0.08); swooshF.frequency.setTargetAtTime(700 + w.ski * 60 + Math.abs(w.turn) * 400, t, 0.1);
    birdT -= dt; if (birdT < 0) { birdT = rand(2, 7); if (w.day && w.green > 0.4 && w.glide < 0.5) this.bird(); }
    crickT -= dt; if (crickT < 0) { crickT = rand(0.5, 1.2); if (!w.day && w.green > 0.4) for (let i = 0; i < 3; i++) tone({ f0: 4300, f1: 4200, dur: 0.035, vol: 0.012, at: i * 0.06 }); }
    if (w.fire) { crackT -= dt; if (crackT < 0) { crackT = rand(0.05, 0.3); burst({ type: 'highpass', f: 2500, dur: 0.02, vol: rand(0.02, 0.06) }); } }
  },
  step(surface) { const s = { snow: ['bandpass', 1800, 0.06], desert: ['bandpass', 2600, 0.035], forest: ['lowpass', 500, 0.08], jungle: ['lowpass', 650, 0.07] }[surface] || ['lowpass', 500, 0.07]; burst({ type: s[0], f: s[1] * rand(0.85, 1.15), q: 1.2, dur: surface === 'snow' ? 0.11 : 0.06, vol: s[2] }); },
  thud(big = 1) { burst({ f: 220, dur: 0.25, vol: 0.18 * big }); tone({ f0: 120, f1: 50, dur: 0.2, vol: 0.12 * big }); },
  grind() { burst({ type: 'bandpass', f: rand(3200, 4200), q: 6, dur: 0.07, vol: 0.05 }); },
  whoosh() { burst({ type: 'bandpass', f: 900, q: 0.6, dur: 0.5, vol: 0.06 }); },
  bark() { for (const at of [0, 0.22]) { tone({ f0: 640, f1: 380, dur: 0.11, vol: 0.06, type: 'sawtooth', at, lp: 1400 }); burst({ type: 'bandpass', f: 900, dur: 0.06, vol: 0.03, at }); } },
  bird() { const base = rand(2600, 3800), n = (Math.random() * 3 + 2) | 0; for (let i = 0; i < n; i++) tone({ f0: base * rand(0.9, 1.1), f1: base * rand(1.2, 1.5), dur: 0.07, vol: 0.018, at: i * 0.11 }); },
  shutter() { burst({ type: 'highpass', f: 3000, dur: 0.03, vol: 0.12 }); burst({ type: 'highpass', f: 2500, dur: 0.04, vol: 0.1, at: 0.07 }); },
  chime() { [660, 880, 1320].forEach((f, i) => tone({ f0: f, f1: f, dur: 0.5, vol: 0.035, type: 'triangle', at: i * 0.09 })); },
};
