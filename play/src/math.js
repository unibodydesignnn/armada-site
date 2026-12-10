// math.js — vectors, column-major 4×4 matrices (same layout as simd / GLSL), CPU noise and the
// seeded PRNG. Ports MathUtil.swift and OrbitCamera.swift's matrix helpers. The PRNG reproduces
// Swift's SplitMix64 + Float.random(in:using:) exactly, so procedural placement (town, trees,
// boulders) matches the iOS build.

export const PI = Math.PI;

export function smoothstep(e0, e1, x) {
  let t = (x - e0) / (e1 - e0);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
}
export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const saturate = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// ---------------------------------------------------------------------------------------------
// 3-vectors as plain arrays
// ---------------------------------------------------------------------------------------------
export const v3 = (x = 0, y = 0, z = 0) => [x, y, z];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const mulv = (a, b) => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
export const divv = (a, b) => [a[0] / b[0], a[1] / b[1], a[2] / b[2]];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a) => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
export const neg = (a) => [-a[0], -a[1], -a[2]];
export const absv = (a) => [Math.abs(a[0]), Math.abs(a[1]), Math.abs(a[2])];
export function normalize(a) {
  const l = length(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
}
export const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const distance3 = (a, b) => length(sub(a, b));

// 2-vectors
export const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const len2 = (a) => Math.hypot(a[0], a[1]);
export const dot2 = (a, b) => a[0] * b[0] + a[1] * b[1];

// ---------------------------------------------------------------------------------------------
// Column-major 4×4 matrices (arrays of 16)
// ---------------------------------------------------------------------------------------------
export function identity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}
export function mul(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return o;
}
/** Multiplies any number of matrices left to right (like simd `a * b * c`). */
export function chain(...ms) {
  let m = ms[0];
  for (let i = 1; i < ms.length; i++) m = mul(m, ms[i]);
  return m;
}
export function translation(t) {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, t[0], t[1], t[2], 1];
}
export function scaling(s) {
  return [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
}
export function scaling3(x, y, z) {
  return [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
}
export function rotationX(a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
}
export function rotationY(a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
}
export function rotationZ(a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}
export function transformPoint(m, p) {
  const x = p[0], y = p[1], z = p[2];
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}
export function transformDir(m, p) {
  const x = p[0], y = p[1], z = p[2];
  return [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];
}
export function transform4(m, x, y, z, w) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12] * w,
    m[1] * x + m[5] * y + m[9] * z + m[13] * w,
    m[2] * x + m[6] * y + m[10] * z + m[14] * w,
    m[3] * x + m[7] * y + m[11] * z + m[15] * w,
  ];
}
export function invert(m) {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return identity();
  det = 1 / det;
  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * det, (a02 * b10 - a01 * b11 - a03 * b09) * det,
    (a31 * b05 - a32 * b04 + a33 * b03) * det, (a22 * b04 - a21 * b05 - a23 * b03) * det,
    (a12 * b08 - a10 * b11 - a13 * b07) * det, (a00 * b11 - a02 * b08 + a03 * b07) * det,
    (a32 * b02 - a30 * b05 - a33 * b01) * det, (a20 * b05 - a22 * b02 + a23 * b01) * det,
    (a10 * b10 - a11 * b08 + a13 * b06) * det, (a01 * b08 - a00 * b10 - a03 * b06) * det,
    (a30 * b04 - a31 * b02 + a33 * b00) * det, (a21 * b02 - a20 * b04 - a23 * b00) * det,
    (a11 * b07 - a10 * b09 - a12 * b06) * det, (a00 * b09 - a01 * b07 + a02 * b06) * det,
    (a31 * b01 - a30 * b03 - a32 * b00) * det, (a20 * b03 - a21 * b01 + a22 * b00) * det,
  ];
}
export function lookAt(eye, target, up) {
  const f = normalize(sub(target, eye));
  const s = normalize(cross(f, up));
  const u = cross(s, f);
  return [s[0], u[0], -f[0], 0, s[1], u[1], -f[1], 0, s[2], u[2], -f[2], 0, -dot(s, eye), -dot(u, eye), dot(f, eye), 1];
}
/** Right-handed perspective with OpenGL's [-1, 1] clip depth. */
export function perspective(fovY, aspect, near, far) {
  const y = 1 / Math.tan(fovY * 0.5);
  const x = y / aspect;
  return [x, 0, 0, 0, 0, y, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0];
}
/** Right-handed orthographic with OpenGL's [-1, 1] clip depth. */
export function orthographic(l, r, b, t, n, f) {
  return [2 / (r - l), 0, 0, 0, 0, 2 / (t - b), 0, 0, 0, 0, -2 / (f - n), 0,
    -(r + l) / (r - l), -(t + b) / (t - b), -(f + n) / (f - n), 1];
}

// ---------------------------------------------------------------------------------------------
// CPU value noise (Noise in MathUtil.swift, bit-exact 32-bit hashing)
// ---------------------------------------------------------------------------------------------
function nhash(x, y, seed) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2246822519 | 0)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h & 0x00ffffff) / 0x00ffffff;
}
export const Noise = {
  hash: (x, y, seed = 0) => nhash(x | 0, y | 0, seed >>> 0),
  value(x, y, seed = 0) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const fx = x - xi, fy = y - yi;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const ix = xi | 0, iy = yi | 0;
    const s = seed >>> 0;
    const a = nhash(ix, iy, s), b = nhash(ix + 1, iy, s);
    const c = nhash(ix, iy + 1, s), d = nhash(ix + 1, iy + 1, s);
    return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
  },
  fbm(x, y, octaves = 4, seed = 0) {
    let sum = 0, amp = 0.5, px = x, py = y;
    for (let i = 0; i < octaves; i++) {
      sum += amp * Noise.value(px, py, (seed + i) >>> 0);
      px = px * 2.03 + 1.7;
      py = py * 2.03 + 9.2;
      amp *= 0.5;
    }
    return sum;
  },
};

// ---------------------------------------------------------------------------------------------
// SeededRandom: SplitMix64, with Swift's Float.random(in:using:) and UInt64 % n
// ---------------------------------------------------------------------------------------------
const MASK64 = (1n << 64n) - 1n;
const TWO24 = 16777216;
const UB = TWO24 + 1;               // Float.random(in: ClosedRange) draws from 0…2^24 inclusive
const REJECT = (4294967296 - UB) % UB;

function mulBy2p24p1(r) {
  // r × (2^24 + 1) as (high, low) 32-bit halves, exact in doubles.
  const partial = (r & 255) * TWO24 + r;
  return [(r >>> 8) + Math.floor(partial / 4294967296), partial % 4294967296];
}

export class SeededRandom {
  constructor(seed) {
    this.state = BigInt.asUintN(64, BigInt(seed));
  }
  next() {
    this.state = (this.state + 0x9e3779b97f4a7c15n) & MASK64;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
    return z ^ (z >> 31n);
  }
  nextU32() {
    return Number(this.next() & 0xffffffffn);
  }
  /** `rng.next() % UInt64(n)` */
  mod(n) {
    return Number(this.next() % BigInt(n));
  }
  /** Swift `Float.random(in: lo...hi, using: &rng)` */
  float(lo, hi) {
    let [high, low] = mulBy2p24p1(this.nextU32());
    if (low < UB) {
      while (low < REJECT) [high, low] = mulBy2p24p1(this.nextU32());
    }
    if (high === TWO24) return hi;
    return (hi - lo) * (high / TWO24) + lo;
  }
}

/** System randomness helpers (Float.random(in:), Bool.random(), Int.random(in:)). */
export const rand = (lo, hi) => lo + Math.random() * (hi - lo);
export const randInt = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));
export const randBool = () => Math.random() < 0.5;
export const randomElement = (arr) => (arr.length ? arr[Math.floor(Math.random() * arr.length)] : undefined);
export function shuffled(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
