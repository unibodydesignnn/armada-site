// synth.js — port of Synth.swift. Procedural audio: every sound in the game is synthesised at
// launch (no asset files). Output: mono Float32 samples at 44.1 kHz. The 64-bit LCG noise source
// is reproduced exactly with 32-bit halves.

export const sampleRate = 44100;
const twoPi = 2 * Math.PI;

// ---------------------------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------------------------

const MASK64 = (1n << 64n) - 1n;
const A_HI = 0x5851f42d, A_LO = 0x4c957f2d;     // 6364136223846793005
const C_HI = 0x14057b7e, C_LO = 0xf767814f;     // 1442695040888963407

function mul32(a, b) {
  // Full 64-bit product of two uint32 as [hi, lo].
  const a0 = a & 0xffff, a1 = a >>> 16, b0 = b & 0xffff, b1 = b >>> 16;
  const p00 = a0 * b0, p01 = a0 * b1, p10 = a1 * b0, p11 = a1 * b1;
  const mid = p01 + p10;
  const loFull = p00 + (mid % 65536) * 65536;
  const lo = loFull % 4294967296;
  const hi = (p11 + Math.floor(mid / 65536) + Math.floor(loFull / 4294967296)) % 4294967296;
  return [hi, lo];
}

class Noise {
  constructor(seed) {
    const s = (BigInt.asUintN(64, BigInt(seed)) * 0x9e3779b97f4a7c15n & MASK64) | 1n;
    this.hi = Number(s >> 32n) >>> 0;
    this.lo = Number(s & 0xffffffffn) >>> 0;
  }
  /** White noise in [-1, 1]. */
  next() {
    const [phi, plo] = mul32(this.lo, A_LO);
    let hi = (phi + Math.imul(this.hi, A_LO) + Math.imul(this.lo, A_HI)) >>> 0;
    const lo = plo + C_LO;
    hi = (hi + C_HI + (lo >= 4294967296 ? 1 : 0)) >>> 0;
    this.lo = lo % 4294967296;
    this.hi = hi;
    return (hi | 0) / 2147483647;
  }
  uniform() { return this.next() * 0.5 + 0.5; }
}

class LowPass {
  constructor(cutoff) { this.a = LowPass.coef(cutoff); this.y = 0; }
  static coef(fc) { return 1 - Math.exp((-twoPi * Math.max(fc, 1)) / sampleRate); }
  set(fc) { this.a = LowPass.coef(fc); }
  run(x) { this.y += this.a * (x - this.y); return this.y; }
}

/** RBJ band-pass (constant 0 dB peak). */
class BandPass {
  constructor(fc, q) { this.x1 = this.x2 = this.y1 = this.y2 = 0; this.set(fc, q); }
  set(fc, q) {
    const w = (twoPi * fc) / sampleRate;
    const alpha = Math.sin(w) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = alpha / a0; this.b2 = -alpha / a0;
    this.a1 = (-2 * Math.cos(w)) / a0; this.a2 = (1 - alpha) / a0;
  }
  run(x) {
    const y = this.b0 * x + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

const frames = (seconds) => Math.trunc(seconds * sampleRate);

function normalize(x, peak) {
  let m = 0;
  for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i]));
  if (!(m > 1e-6)) return x;
  const g = peak / m;
  for (let i = 0; i < x.length; i++) x[i] *= g;
  return x;
}

/** Makes a seamless loop: renders `seconds + fade`, then crossfades the tail into the head. */
function loop(seconds, fade, render) {
  const n = frames(seconds), f = frames(fade);
  const raw = render(n + f);
  const out = raw.slice(0, n);
  for (let i = 0; i < f; i++) {
    const t = i / f;
    out[i] = raw[i] * Math.sqrt(t) + raw[n + i] * Math.sqrt(1 - t);
  }
  return out;
}

const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);

/** Karplus–Strong plucked string. */
function pluck(freq, seconds, brightness, seed) {
  const rng = new Noise(seed);
  const period = Math.max(Math.trunc(sampleRate / freq), 2);
  const ring = new Float32Array(period);
  for (let i = 0; i < period; i++) ring[i] = rng.next();
  const lp = new LowPass(2000 + brightness * 6000);
  for (let i = 0; i < period; i++) ring[i] = lp.run(ring[i]);
  const n = frames(seconds);
  const out = new Float32Array(n);
  let idx = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[idx], b = ring[(idx + 1) % period];
    ring[idx] = 0.4985 * (a + b);
    out[i] = a;
    idx = (idx + 1) % period;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Battle
// ---------------------------------------------------------------------------------------------

export function cannon(seed) {
  const r = new Noise(seed);
  const n = frames(2.8);
  const out = new Float32Array(n);
  const blastLP = new LowPass(2400), rumbleLP = new LowPass(160);
  let phase = 0;
  const pitch = 0.9 + 0.2 * r.uniform();
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const f = (30 + 45 * Math.exp(-t * 14)) * pitch;
    phase += (twoPi * f) / sampleRate;
    const thump = Math.sin(phase) * Math.exp(-t * 4.5);
    const nz = r.next();
    blastLP.set(180 + 2600 * Math.exp(-t * 7));
    const blast = blastLP.run(nz) * Math.exp(-t * 3.0) * 1.6;
    const crack = t < 0.025 ? nz * (1 - t / 0.025) * 0.9 : 0;
    const rumble = rumbleLP.run(r.next()) * Math.exp(-t * 1.2) * 2.4;
    out[i] = thump + blast + crack + rumble;
  }
  return normalize(out, 0.95);
}

export function splash(seed) {
  const r = new Noise(seed);
  const n = frames(1.8);
  const out = new Float32Array(n);
  const low = new LowPass(700), high = new LowPass(5200);
  let bubbleT = 0.05, bubbleF = 600, bubblePhase = 0, bubbleAge = 1;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const x = r.next();
    const band = high.run(x - low.run(x));
    const env = Math.min(t / 0.012, 1) * (Math.exp(-t * 3.2) * 0.85 + Math.exp(-t * 14) * 0.6);
    let v = band * env * 1.8;
    if (t > bubbleT) {
      bubbleT = t + 0.02 + 0.12 * r.uniform() + t * 0.1;
      bubbleF = 350 + 900 * r.uniform();
      bubbleAge = 0;
    }
    bubbleAge += 1 / sampleRate;
    bubblePhase += (twoPi * bubbleF * (1 + bubbleAge * 6)) / sampleRate;
    v += Math.sin(bubblePhase) * Math.exp(-bubbleAge * 45) * 0.25 * Math.exp(-t * 1.5);
    out[i] = v;
  }
  return normalize(out, 0.8);
}

export function hitCrack(seed) {
  const r = new Noise(seed);
  const n = frames(2.0);
  const out = new Float32Array(n);
  const modes = [[118, 7], [196, 9], [287, 12], [430, 15], [655, 20]];
  const phases = new Float64Array(modes.length);
  const lp = new LowPass(900), hpLow = new LowPass(1500);
  let debrisT = 0.03, debris = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const x = r.next();
    let v = 0;
    if (t < 0.05) v += (x - hpLow.run(x)) * (1 - t / 0.05) * 1.6;
    for (let k = 0; k < modes.length; k++) {
      phases[k] += (twoPi * modes[k][0]) / sampleRate;
      v += Math.sin(phases[k]) * Math.exp(-t * modes[k][1]) * 0.35;
    }
    v += lp.run(x) * Math.exp(-t * 2.4) * 1.8;
    if (t > debrisT && t < 1.0) {
      debrisT = t + 0.015 + 0.09 * r.uniform();
      debris = 0.3 + 0.5 * r.uniform();
    }
    debris *= 0.993;
    v += x * debris * 0.25;
    out[i] = v;
  }
  return normalize(out, 0.95);
}

export function sink(seed) {
  const r = new Noise(seed);
  const n = frames(5.5);
  const out = new Float32Array(n);
  const roar = new LowPass(140), water = new BandPass(900, 0.7), creakBP = new BandPass(520, 6);
  let saw = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const env = Math.min(t / 0.4, 1) * Math.max(1 - t / 5.5, 0);
    let v = roar.run(r.next()) * 3.2 * env;
    v += water.run(r.next()) * 0.5 * env * (0.6 + 0.4 * Math.sin(t * 3.1));
    const creakF = 62 + 28 * Math.sin(twoPi * 0.45 * t) + 10 * Math.sin(twoPi * 1.7 * t);
    saw += creakF / sampleRate;
    if (saw > 1) saw -= 1;
    const creakEnv = Math.max(Math.sin(twoPi * 0.35 * t + 0.6), 0);
    v += creakBP.run(saw * 2 - 1) * creakEnv * 1.4 * env;
    out[i] = v;
  }
  return normalize(out, 0.85);
}

export function arrows(seed) {
  const r = new Noise(seed);
  const n = frames(1.4);
  const out = new Float32Array(n);
  const bp = new BandPass(700, 1.2);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    bp.set(600 + 2200 * Math.min(t / 0.9, 1), 1.4);
    const env = Math.sin(Math.PI * Math.min(t / 1.2, 1));
    out[i] = bp.run(r.next()) * env * 1.3;
  }
  for (let k = 0; k < 4; k++) {
    const start = frames(0.03 + k * 0.06);
    const twang = pluck(165 + k * 22, 0.35, 0.8, seed + k);
    for (let j = 0; j < twang.length && start + j < n; j++) out[start + j] += twang[j] * 0.5;
  }
  return normalize(out, 0.7);
}

export function ignite(seed) {
  const r = new Noise(seed);
  const n = frames(1.6);
  const out = new Float32Array(n);
  const lp = new LowPass(600), bp = new BandPass(2500, 0.8);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const whoomp = lp.run(r.next()) * Math.min(t / 0.08, 1) * Math.exp(-t * 2.2) * 3;
    const crackle = r.uniform() > 0.997 ? r.next() * 2 : 0;
    out[i] = whoomp + bp.run(r.next()) * 0.3 * Math.exp(-t * 1.5) + crackle * Math.exp(-t);
  }
  return normalize(out, 0.8);
}

export function flare(seed) {
  const r = new Noise(seed);
  const n = frames(1.9);
  const out = new Float32Array(n);
  let phase = 0;
  const lp = new LowPass(1500);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    if (t < 1.0) {
      const f = 700 + 1500 * t + 40 * Math.sin(twoPi * 9 * t);
      phase += (twoPi * f) / sampleRate;
      out[i] = Math.sin(phase) * 0.35 * Math.min(t / 0.05, 1) * (1 - t);
      out[i] += r.next() * 0.08 * (1 - t);
    } else {
      const u = t - 1.0;
      out[i] = lp.run(r.next()) * Math.exp(-u * 9) * 2.0 + (r.uniform() > 0.995 ? r.next() * Math.exp(-u * 2) : 0);
    }
  }
  return normalize(out, 0.7);
}

export function steam(seed) {
  const r = new Noise(seed);
  const n = frames(2.4);
  const out = new Float32Array(n);
  const lp = new LowPass(2500);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const x = r.next();
    out[i] = (x - lp.run(x)) * Math.min(t / 0.06, 1) * Math.exp(-t * 1.1);
  }
  return normalize(out, 0.55);
}

export function creak(seed, seconds = 1.4) {
  const r = new Noise(seed);
  const n = frames(seconds);
  const out = new Float32Array(n);
  const bp = new BandPass(780 + 300 * r.uniform(), 9), swish = new LowPass(500);
  let next = 0;
  let rate = 35 + 25 * r.uniform();
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    let impulse = 0;
    if (t >= next) {
      impulse = 1;
      rate += (r.uniform() - 0.5) * 6;
      next = t + 1 / Math.max(rate, 12);
    }
    const env = Math.sin((Math.PI * t) / seconds);
    out[i] = bp.run(impulse) * 6 * env + swish.run(r.next()) * 0.4 * env;
  }
  return normalize(out, 0.6);
}

export function bell(f0 = 392, seconds = 7) {
  const partials = [[0.5, 0.5, 0.35], [1, 1, 0.5], [1.19, 0.6, 0.7], [1.5, 0.45, 0.9], [2.0, 0.35, 1.1], [2.52, 0.25, 1.6], [3.0, 0.2, 2.0]];
  const n = frames(seconds);
  const out = new Float32Array(n);
  for (const [ratio, amp, decay] of partials) {
    const w = (twoPi * f0 * ratio) / sampleRate;
    for (let i = 0; i < n; i++) {
      const t = i / sampleRate;
      out[i] += Math.sin(w * i) * amp * Math.exp(-t * decay) * Math.min(t / 0.004, 1);
    }
  }
  return normalize(out, 0.6);
}

export function gull(seed) {
  const r = new Noise(seed);
  const calls = 2 + Math.trunc(r.uniform() * 2.99);
  const callLen = 0.24, gap = 0.11;
  const n = frames(calls * (callLen + gap) + 0.2);
  const out = new Float32Array(n);
  for (let c = 0; c < calls; c++) {
    const start = frames(c * (callLen + gap));
    const top = 1900 + 400 * r.uniform();
    let phase = 0;
    for (let j = 0; j < frames(callLen); j++) {
      const t = j / sampleRate;
      const u = t / callLen;
      const f = top - 700 * u + 90 * Math.sin(twoPi * 38 * t);
      phase += (twoPi * f) / sampleRate;
      const env = Math.sin(Math.PI * u) * (0.8 + 0.2 * Math.sin(twoPi * 55 * t));
      out[start + j] += (Math.sin(phase) + 0.45 * Math.sin(2 * phase) + 0.2 * Math.sin(3 * phase)) * env;
    }
  }
  return normalize(out, 0.45);
}

// ---------------------------------------------------------------------------------------------
// Panic
// ---------------------------------------------------------------------------------------------

export function scream(seed) {
  const r = new Noise(seed);
  const len = 0.7 + 0.8 * r.uniform();
  const base = 380 + 420 * r.uniform();
  const n = frames(len + 0.1);
  const out = new Float32Array(n);
  const fa = [800 + 150 * r.uniform(), 1200];
  const fb = [550, 1850 + 300 * r.uniform()];
  const f1 = new BandPass(fa[0], 4), f2 = new BandPass(fa[1], 6), f3 = new BandPass(2700, 8);
  const breath = new BandPass(2200, 1.2);
  let phase = 0;
  const rise = 0.15 + 0.2 * r.uniform();
  for (let i = 0; i < frames(len); i++) {
    const t = i / sampleRate;
    const u = t / len;
    const contour = u < rise ? 0.75 + 0.45 * (u / rise) : 1.2 - 0.45 * Math.pow((u - rise) / (1 - rise), 1.4);
    const f = base * contour * (1 + 0.035 * Math.sin(twoPi * 6.5 * t) + 0.02 * r.next());
    phase += f / sampleRate;
    if (phase >= 1) phase -= 1;
    const glottal = 2 * phase - 1 - 0.6 * Math.sin(twoPi * phase);
    if (i % 64 === 0) {
      f1.set(fa[0] + (fb[0] - fa[0]) * u, 4);
      f2.set(fa[1] + (fb[1] - fa[1]) * u, 6);
    }
    const voiced = f1.run(glottal) * 1.0 + f2.run(glottal) * 0.55 + f3.run(glottal) * 0.25;
    const env = Math.min(u / 0.06, 1) * Math.pow(1 - u, 0.6);
    out[i] = (voiced + breath.run(r.next()) * 0.25) * env;
  }
  return normalize(out, 0.5);
}

export function crowdLoop() {
  return loop(10, 1.5, (n) => {
    const r = new Noise(71);
    const out = new Float32Array(n);
    for (let v = 0; v < 14; v++) {
      const vr = new Noise(300 + v);
      const pitch = 140 + 260 * vr.uniform();
      const syl = 3 + 3 * vr.uniform();
      const formant = new BandPass(600, 3), formant2 = new BandPass(1500, 4);
      let phase = 0;
      const offset = vr.uniform() * 10;
      for (let i = 0; i < n; i++) {
        const t = i / sampleRate;
        const f = pitch * (1 + 0.12 * Math.sin(twoPi * 0.7 * t + offset) + 0.08 * Math.sin(twoPi * syl * t));
        phase += f / sampleRate;
        if (phase >= 1) phase -= 1;
        if (i % 128 === 0) {
          formant.set(500 + 400 * (0.5 + 0.5 * Math.sin(twoPi * syl * 0.5 * t + offset)), 3);
          formant2.set(1300 + 600 * (0.5 + 0.5 * Math.sin(twoPi * syl * 0.37 * t + offset * 2)), 4);
        }
        const src = (2 * phase - 1) * 0.6 + vr.next() * 0.4;
        const gate = Math.max(Math.sin(twoPi * syl * t + offset), 0);
        const swell = 0.5 + 0.5 * Math.sin((twoPi * t) / 5 + offset);
        out[i] += (formant.run(src) + formant2.run(src) * 0.5) * gate * swell * 0.25;
      }
    }
    const lp = new LowPass(300);
    let step = 0;
    for (let i = 0; i < n; i++) {
      if (r.uniform() > 0.9992) step = 0.6 + 0.4 * r.uniform();
      step *= 0.993;
      out[i] += lp.run(r.next() * step) * 1.5;
    }
    for (let k = 0; k < 5; k++) {
      const s = scream(500 + k);
      const at = Math.trunc(((n - s.length) * (k + r.uniform())) / 5);
      for (let j = 0; j < s.length && at + j < n; j++) out[at + j] += s[j] * 0.35;
    }
    const air = new LowPass(2600);
    for (let i = 0; i < n; i++) out[i] = air.run(out[i]);
    return normalize(out, 0.55);
  });
}

// ---------------------------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------------------------

export function tick(freq, seconds = 0.07, seed = 0) {
  const r = new Noise(seed);
  const n = frames(seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    out[i] = (Math.sin(twoPi * freq * t) * 0.8 + r.next() * 0.2) * Math.exp(-t * 70);
  }
  return out;
}

export function knock(freq, seed) {
  const r = new Noise(seed);
  const n = frames(0.25);
  const lp = new LowPass(1800);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    out[i] = Math.sin(twoPi * freq * t) * Math.exp(-t * 28) + lp.run(r.next()) * Math.exp(-t * 60) * 1.5;
  }
  return normalize(out, 0.6);
}

export function invalid() {
  const n = frames(0.3);
  const lp = new LowPass(900);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const gate = t < 0.11 || (t > 0.15 && t < 0.26) ? 1 : 0;
    const sq = Math.sin(twoPi * 140 * t) > 0 ? 1 : -1;
    out[i] = lp.run(sq) * gate * 0.35;
  }
  return out;
}

export function horn(notes, gap = 0.02, seed = 0) {
  const r = new Noise(seed);
  const total = notes.reduce((a, nd) => a + nd[1] + gap, 0) + 0.6;
  const n = frames(total);
  const out = new Float32Array(n);
  let cursor = 0;
  for (const [m, dur] of notes) {
    const f = midi(m);
    let phase = 0;
    const lp = new LowPass(600);
    const len = frames(dur + 0.4);
    for (let j = 0; j < len && cursor + j < n; j++) {
      const t = j / sampleRate;
      const vib = 1 + 0.006 * Math.sin(twoPi * 5.5 * t) * Math.min(t / 0.3, 1);
      phase += (f * vib) / sampleRate;
      phase -= Math.floor(phase);
      const saw = phase * 2 - 1;
      const attack = Math.min(t / 0.06, 1);
      const release = t > dur ? Math.max(1 - (t - dur) / 0.4, 0) : 1;
      lp.set(500 + 2200 * attack * (0.7 + 0.3 * release));
      out[cursor + j] += (lp.run(saw) + r.next() * 0.03) * attack * release;
    }
    cursor += frames(dur + gap);
  }
  return normalize(out, 0.6);
}

export function gust(seed) {
  const r = new Noise(seed);
  const n = frames(2.6);
  const bp = new BandPass(500, 0.9);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    bp.set(350 + 500 * Math.sin((Math.PI * t) / 2.6), 0.9);
    out[i] = bp.run(r.next()) * Math.sin((Math.PI * t) / 2.6);
  }
  return normalize(out, 0.5);
}

// ---------------------------------------------------------------------------------------------
// Ambience loops & music
// ---------------------------------------------------------------------------------------------

export function oceanLoop() {
  return loop(16, 2, (n) => {
    const r = new Noise(11);
    let brown = 0;
    const lp = new LowPass(420), washLP = new LowPass(3000), washHP = new LowPass(900);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / sampleRate;
      brown = brown * 0.995 + r.next() * 0.05;
      const swell = 0.55 + 0.25 * Math.sin((twoPi * t) / 5.7) + 0.2 * Math.sin((twoPi * t) / 8.3 + 1.3);
      const washEnv = Math.pow(Math.max(Math.sin((twoPi * t) / 5.7 - 0.4), 0), 3);
      const x = r.next();
      const wash = washLP.run(x - washHP.run(x)) * washEnv;
      out[i] = lp.run(brown) * 6 * swell + wash * 0.5;
    }
    return normalize(out, 0.7);
  });
}

export function windLoop() {
  return loop(12, 2, (n) => {
    const r = new Noise(23);
    const bp = new BandPass(600, 0.8), lp = new LowPass(250);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / sampleRate;
      const mod = 0.6 + 0.4 * Math.sin((twoPi * t) / 4.3) * Math.sin((twoPi * t) / 2.9 + 0.7);
      bp.set(420 + 380 * mod, 0.8);
      out[i] = bp.run(r.next()) * mod + lp.run(r.next()) * 0.6;
    }
    return normalize(out, 0.6);
  });
}

export function fireLoop() {
  return loop(8, 1, (n) => {
    const r = new Noise(37);
    const roar = new LowPass(260), hiss = new LowPass(4000);
    const out = new Float32Array(n);
    let pop = 0;
    for (let i = 0; i < n; i++) {
      const x = r.next();
      if (r.uniform() > 0.9993) pop = 0.6 + 0.8 * r.uniform();
      pop *= 0.985;
      out[i] = roar.run(x) * 2.2 + (x - hiss.run(x)) * 0.05 + r.next() * pop * 0.7;
    }
    return normalize(out, 0.6);
  });
}

/** An original modal folk air in D dorian for lute, drone and tabor (≈11.5 s loop). */
export function musicLoop() {
  const eighth = 0.24;
  const bars = [
    [[62, 1], [65, 1], [69, 1]], [[67, 1], [65, 1], [64, 1]], [[62, 1], [64, 1], [65, 1]], [[69, 3]],
    [[72, 1], [69, 1], [67, 1]], [[65, 1], [67, 1], [69, 1]], [[67, 1], [64, 1], [60, 1]], [[62, 3]],
    [[69, 1], [72, 1], [74, 1]], [[72, 1], [69, 1], [67, 1]], [[65, 1], [69, 1], [67, 1]], [[64, 3]],
    [[62, 1], [65, 1], [69, 1]], [[67, 1], [65, 1], [64, 1]], [[65, 1], [64, 1], [60, 1]], [[62, 3]],
  ];
  const seconds = bars.length * 3 * eighth;
  return loop(seconds, 1.2, (n) => {
    const out = new Float32Array(n);
    let cursor = 0;
    let seed = 100;
    bars.forEach((bar, b) => {
      const drumAt = frames(cursor);
      for (let j = 0; j < frames(0.3) && drumAt + j < n; j++) {
        const t = j / sampleRate;
        out[drumAt + j] += Math.sin(twoPi * (48 + 40 * Math.exp(-t * 30)) * t) * Math.exp(-t * 12) * (b % 2 === 0 ? 0.5 : 0.3);
      }
      for (const [note, len] of bar) {
        seed += 1;
        const s = pluck(midi(note), len * eighth + 0.6, 0.45, seed);
        const at = frames(cursor);
        for (let j = 0; j < s.length && at + j < n; j++) out[at + j] += s[j] * 0.55;
        cursor += len * eighth;
      }
    });
    let pd = 0, pa = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sampleRate;
      pd += (twoPi * midi(50) * (1 + 0.002 * Math.sin(twoPi * 0.3 * t))) / sampleRate;
      pa += (twoPi * midi(57)) / sampleRate;
      const breath = 0.75 + 0.25 * Math.sin((twoPi * t) / 5.8);
      out[i] += (Math.sin(pd) + 0.3 * Math.sin(2 * pd) + 0.5 * Math.sin(pa)) * 0.07 * breath;
    }
    return normalize(out, 0.6);
  });
}

/** The full sound bank (SoundBank.render in Swift). */
export function renderBank() {
  const one = {};
  const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  one.cannon = range(3, (i) => cannon(10 + i));
  one.splash = range(3, (i) => splash(20 + i));
  one.hit = range(2, (i) => hitCrack(30 + i));
  one.sink = [sink(40)];
  one.arrows = [arrows(50)];
  one.ignite = [ignite(55)];
  one.flare = [flare(60)];
  one.steam = [steam(65)];
  one.creak = range(3, (i) => creak(70 + i, 1.2 + i * 0.4));
  one.bell = [bell()];
  one.gull = range(3, (i) => gull(80 + i));
  one.select = [tick(1500, 0.07, 90)];
  one.aim = [tick(2300, 0.09, 91)];
  one.pick = [knock(520, 92)];
  one.drop = [knock(260, 93)];
  one.invalid = [invalid()];
  one.shuffle = [knock(380, 94)];
  one.chime = [bell(880, 1.6)];
  one.gust = [gust(95)];
  one.hornStart = [horn([[62, 0.35], [69, 0.35], [74, 0.9]], 0.02, 96)];
  one.hornVictory = [horn([[62, 0.22], [66, 0.22], [69, 0.22], [74, 1.4]], 0.02, 97)];
  one.hornDefeat = [horn([[50, 0.6], [48, 0.6], [45, 1.6]], 0.05, 98)];
  one.scream = range(6, (i) => scream(200 + i));
  one.alarm = [bell(466, 3)];
  const loops = { ocean: oceanLoop(), wind: windLoop(), fire: fireLoop(), music: musicLoop(), crowd: crowdLoop() };
  return { oneShots: one, loops };
}
