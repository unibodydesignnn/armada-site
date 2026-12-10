// terrain.js — port of Terrain.swift.
//
// Analytic height field shared by CPU placement and the GPU (as a height texture used by the
// water for shoaling and shore foam). Sea level is y = 0.
//
// Scale: 1 world unit ≈ 5.3 m (a person is ~0.33 units, a storey ~0.6, a grid cell 1.4).
// Layout (z grows towards the player / camera):
//   z ∈ [-21.8, -5]  offshore grid      (open sea, 12×12)
//   z ≈ 0            central island
//   z ∈ [5, 21.8]    harbour grid       (12×12)
//   z > 24.3         port town on the mainland
// Town content is authored in "town-local" z (world z - townZ).

import { Noise, smoothstep, lerp, mix3, normalize, dist2 } from '../math.js';
import { MeshBuilder, Surface, Mat } from './meshBuilder.js';

const saturate01 = (v) => Math.min(Math.max(v, 0), 1);

export const Terrain = {
  minX: -52,
  minZ: -50,
  size: 120,
  /** World z of town-local z = 0. */
  townZ: 20.0,
  seabed: -2.3,
  quayTop: 0.42,
  quayFront: 15.35,
  quayBack: 16.6,
  quayHalfWidth: 10,
  townIslandCenter: [0, 28],
  townIslandRadii: [26, 12.5],
  /** Wooden piers (town-local): x and the z where they end out at sea. */
  piers: [{ x: -9.4, endZ: 1.0 }, { x: 9.4, endZ: 1.0 }, { x: 3.5, endZ: 13.9 }, { x: -3.5, endZ: 13.9 }],
  pierDeck: 0.34,

  /** Outlying islands: centre, radius, height, rockiness. */
  isles: [
    { center: [-22, -9], radius: 2.4, height: 1.9, rocky: 1.0 },
    { center: [20, -12], radius: 4.2, height: 1.5, rocky: 0.25 },
    { center: [-18, 12.5], radius: 1.9, height: 0.7, rocky: 0.1 },
    { center: [27, 4], radius: 1.6, height: 2.4, rocky: 1.2 },
    { center: [-30, -36], radius: 5.5, height: 2.6, rocky: 0.5 },
    { center: [22, -38], radius: 3.2, height: 1.6, rocky: 0.7 },
    { center: [-35, -14], radius: 2.6, height: 1.3, rocky: 0.3 },
    { center: [-41, 9], radius: 3.2, height: 1.8, rocky: 0.5 },
    { center: [-37, 27], radius: 2.0, height: 1.0, rocky: 0.2 },
    { center: [37, -25], radius: 2.8, height: 1.4, rocky: 0.4 },
    { center: [-20, -46], radius: 3.0, height: 1.6, rocky: 0.6 },
    { center: [43, 22], radius: 2.4, height: 1.5, rocky: 0.8 },
    { center: [35, 12], radius: 1.8, height: 1.0, rocky: 0.2 },
    { center: [-44, -30], radius: 3.5, height: 2.0, rocky: 0.5 },
    { center: [2, -46], radius: 2.5, height: 1.2, rocky: 0.3 },
    { center: [-24, -24], radius: 1.6, height: 0.9, rocky: 0.2 },
    { center: [23, -18], radius: 1.4, height: 1.6, rocky: 1.1 },
    { center: [44, -6], radius: 2.2, height: 1.2, rocky: 0.4 },
  ],

  /** Normalised distance to the town island's coast (< 1 inside, ≈ 1 on the shoreline). */
  townIslandDistance(x, zl) {
    const px = (x - Terrain.townIslandCenter[0]) / Terrain.townIslandRadii[0];
    const py = (zl - Terrain.townIslandCenter[1]) / Terrain.townIslandRadii[1];
    const d = Math.hypot(px, py);
    const a = Math.atan2(py, px);
    let wobble = (Noise.fbm(Math.cos(a) * 1.9 + 5, Math.sin(a) * 1.9 + 9, 4) - 0.5) * 0.5;
    wobble += (Noise.value(x * 0.35, zl * 0.35, 4) - 0.5) * 0.08;
    const harbour = (1 - smoothstep(8.5, 12, Math.abs(x))) * smoothstep(0, 0.4, -py);
    return d - wobble * (1 - harbour);
  },

  isleHeight(x, z, isle, base) {
    const d = dist2([x, z], isle.center);
    const seedX = isle.center[0] * 0.37, seedZ = isle.center[1] * 0.53;
    const edge = isle.radius * (1 + (Noise.fbm(x * 0.4 + seedX, z * 0.4 + seedZ, 3) - 0.5) * 0.5);
    const mask = 1 - smoothstep(edge * 0.45, edge, d);
    const crown = 1 - smoothstep(0, edge * 0.85, d);
    let top = 0.25 + isle.height * crown;
    top += isle.rocky * (Noise.fbm(x * 1.4 + seedZ, z * 1.4 + seedX, 4) - 0.45) * 1.6 * crown;
    return lerp(base, top, mask);
  },

  townHeight(x, zLocal) { return Terrain.height(x, zLocal + Terrain.townZ); },
  townGround(x, zLocal) { return Terrain.groundHeight(x, zLocal + Terrain.townZ); },

  height(x, zWorld) {
    const T = Terrain;
    const z = zWorld;
    // Shelf slopes into deep water well before the edge of the height field.
    const r = Math.sqrt(x * x + (z - 4) * (z - 4));
    const borderDist = Math.min(Math.min(x - T.minX, T.minX + T.size - x), Math.min(z - T.minZ, T.minZ + T.size - z));
    let h = T.seabed - smoothstep(24, 44, r) * 6 - (1 - smoothstep(2, 14, borderDist)) * 8
      + (Noise.fbm(x * 0.12, z * 0.12, 3) - 0.5) * 0.6;

    // Central island: a long ridge across the strait, kept clear of both grids (|z| ≥ 5).
    const ir = Math.sqrt((x / 3.4) * (x / 3.4) + (z / 1.0) * (z / 1.0));
    const edge = 3.0 + (Noise.fbm(x * 0.5 + 7, z * 0.5, 3) - 0.5) * 1.2;
    const iMask = 1 - smoothstep(edge - 1.8, edge, ir);
    const crown = 1 - smoothstep(0, edge - 0.5, ir);
    const iTop = 0.3 + 0.95 * crown + (Noise.fbm(x * 1.3, z * 1.3, 4) - 0.5) * 0.5 * crown;
    h = Math.max(h, lerp(h, iTop, iMask));

    for (const isle of T.isles) {
      if (dist2([x, z], isle.center) < isle.radius * 1.6) h = Math.max(h, T.isleHeight(x, z, isle, h));
    }

    // Mainland around the harbour (town-local z)
    const zl = z - T.townZ;
    const coast = T.townIslandDistance(x, zl);
    if (!(coast < 1.25)) return h;
    let landT = 1 - smoothstep(0.9, 1.02, coast);
    const harbourMask = 1 - smoothstep(T.quayHalfWidth - 0.5, T.quayHalfWidth + 1, Math.abs(x));
    landT = Math.max(landT, harbourMask * smoothstep(15.2, 15.8, zl) * (1 - smoothstep(0.8, 1.0, coast)));
    const interior = saturate01(1 - coast);
    const townFlat = 1 - smoothstep(0, 1, saturate01((Math.abs(x) - 15) / 5)) * (1 - smoothstep(30, 34, zl));
    let landH = 0.38 + Math.max(zl - 16.7, 0) * 0.03;
    const hills = smoothstep(0.15, 0.6, interior) * Noise.fbm(x * 0.09 + 3, zl * 0.09, 3) * 3.4;
    landH += hills * lerp(1, 0.2, townFlat * (1 - smoothstep(30, 34, zl)));
    landH += (Noise.fbm(x * 0.6, zl * 0.6, 3) - 0.5) * 0.14 * smoothstep(0, 0.1, interior);
    const bluff = smoothstep(0.55, 0.75, Noise.fbm(x * 0.12 + 11, zl * 0.12, 2)) * (1 - harbourMask);
    landH += bluff * smoothstep(0.0, 0.08, interior) * 0.8;
    h = Math.max(h, lerp(h, landH, landT));
    return h;
  },

  /** Walkable height (world coordinates) including the quay and piers. */
  groundHeight(x, z) {
    const T = Terrain;
    const zl = z - T.townZ;
    if (Math.abs(x) < T.quayHalfWidth && zl >= T.quayFront && zl <= T.quayBack) return T.quayTop;
    for (const pier of T.piers) {
      if (Math.abs(x - pier.x) < 0.45 && zl >= pier.endZ && zl <= T.quayFront) return T.pierDeck;
    }
    return Math.max(T.height(x, z), 0);
  },

  /** Town-local test. */
  isTown(x, z) {
    return Math.abs(x) < 18 && z > 16.2 && z < 33 && Terrain.townIslandDistance(x, z) < 0.92;
  },

  color(x, z, h, slope) {
    const n = Noise.fbm(x * 0.9, z * 0.9, 3);
    if (h < -0.02) {
      const depth = Math.min(-h / 6, 0.45);
      const k = (1 - depth) * (0.85 + 0.3 * n);
      return [0.36 * k, 0.33 * k, 0.26 * k];
    }
    const sk = 0.9 + 0.2 * n;
    const sand = [0.68 * sk, 0.60 * sk, 0.45 * sk];
    let c = mix3([0.17, 0.24, 0.09], [0.29, 0.31, 0.14], n);
    if (Terrain.isTown(x, z - Terrain.townZ)) {
      const zz = z - Terrain.townZ;
      let street = 0;
      for (const sz of [18.95, 21.45, 25.3, 28.95, 31.4]) street = Math.max(street, 1 - Math.abs(zz - sz) / 0.5);
      const square = Math.abs(x) < 2.6 && zz > 18.4 && zz < 22.4 ? 1 : 0;
      const dk = 0.85 + 0.3 * n;
      const dirt = [0.33 * dk, 0.27 * dk, 0.2 * dk];
      const ck = 0.8 + 0.4 * Noise.value(x * 9, zz * 9);
      const cobble = [0.40 * ck, 0.38 * ck, 0.35 * ck];
      c = mix3(c, dirt, 0.55);
      c = mix3(c, cobble, Math.max(street, square));
    }
    const beach = 1 - smoothstep(0.12, 0.3, h);
    c = mix3(c, sand, beach);
    const rk = 0.8 + 0.4 * n;
    const rock = [0.34 * rk, 0.32 * rk, 0.30 * rk];
    return mix3(c, rock, smoothstep(0.35, 0.6, slope));
  },

  /** Terrain mesh and a 640² height texture (Float32, uploaded as half floats). */
  build() {
    const T = Terrain;
    const res = 360;
    const step = T.size / res;
    const heights = new Float32Array((res + 1) * (res + 1));
    for (let j = 0; j <= res; j++) {
      for (let i = 0; i <= res; i++) heights[j * (res + 1) + i] = T.height(T.minX + i * step, T.minZ + j * step);
    }
    const hAt = (i, j) => heights[Math.min(Math.max(j, 0), res) * (res + 1) + Math.min(Math.max(i, 0), res)];
    const b = new MeshBuilder();
    for (let j = 0; j <= res; j++) {
      for (let i = 0; i <= res; i++) {
        const x = T.minX + i * step, z = T.minZ + j * step;
        const h = hAt(i, j);
        const dx = hAt(i + 1, j) - hAt(i - 1, j);
        const dz = hAt(i, j + 1) - hAt(i, j - 1);
        const n = normalize([-dx, 2 * step, -dz]);
        const c = T.color(x, z, h, 1 - n[1]);
        b.vertex([x, h, z], n, [x, z], Surface(c, { roughness: 0.92, kind: Mat.terrain }));
      }
    }
    for (let j = 0; j < res; j++) {
      for (let i = 0; i < res; i++) {
        const a = j * (res + 1) + i;
        b.quad(a, a + 1, a + res + 2, a + res + 1);
      }
    }
    const texRes = 640;
    const texels = new Float32Array(texRes * texRes);
    for (let j = 0; j < texRes; j++) {
      for (let i = 0; i < texRes; i++) {
        const x = T.minX + ((i + 0.5) / texRes) * T.size;
        const z = T.minZ + ((j + 0.5) / texRes) * T.size;
        texels[j * texRes + i] = T.height(x, z);
      }
    }
    return { mesh: b.build(), height: { data: texels, size: texRes } };
  },
};
