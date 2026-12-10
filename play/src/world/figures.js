// figures.js — port of FigureBuilder.swift.
// Tabletop-style miniature people (1 unit tall, feet at y = 0, facing +x), marker pegs,
// wreckage, cannonballs and splash columns.

import { SeededRandom, add, sub, scale, translation, rotationY, rotationZ, chain } from '../math.js';
import { MeshBuilder, Surface, Mat } from './meshBuilder.js';

const skin = [0.80, 0.60, 0.47];
const hose = [0.16, 0.13, 0.11];
const leather = [0.22, 0.14, 0.08];
const steel = [0.58, 0.59, 0.62];
const lerp3 = (a, b, t) => add(a, scale(sub(b, a), t));

export function soldier() {
  const b = new MeshBuilder();
  const hoseS = Surface(hose, { roughness: 0.85 });
  const leatherS = Surface(leather, { roughness: 0.6 });
  const gambeson = Surface([0.48, 0.41, 0.30], { roughness: 0.9 });
  const tabard = Surface([0.88, 0.86, 0.80], { roughness: 0.85, kind: Mat.cloth, emblem: true });
  const skinS = Surface(skin, { roughness: 0.6 });
  const steelS = Surface(steel, { roughness: 0.3, kind: Mat.metal });

  for (const z of [-0.07, 0.07]) {
    b.box([0, 0.24, z], [0.12, 0.42, 0.11], hoseS);
    b.box([0.03, 0.03, z], [0.18, 0.06, 0.12], leatherS);
  }
  b.box([0, 0.63, 0], [0.2, 0.38, 0.32], gambeson);
  b.flatQuad([0.101, 0.40, -0.15], [0.101, 0.40, 0.15], [0.101, 0.80, 0.15], [0.101, 0.80, -0.15], [1, 0, 0], tabard, true);
  b.flatQuad([-0.101, 0.40, 0.15], [-0.101, 0.40, -0.15], [-0.101, 0.80, -0.15], [-0.101, 0.80, 0.15], [-1, 0, 0], tabard, true);
  b.box([0, 0.47, 0], [0.215, 0.035, 0.33], leatherS);
  b.cylinder([0, 0.8, 0], [0, 0.86, 0], 0.05, null, skinS, 6);
  b.sphere([0.005, 0.93, 0], 0.085, skinS, { scale: [1, 1.1, 0.95], rings: 6, segments: 8 });
  b.cylinder([0, 0.975, 0], [0, 0.985, 0], 0.16, null, steelS, 12);
  b.cylinder([0, 0.98, 0], [0, 1.07, 0], 0.095, 0.03, steelS, 10);

  const butt = [-0.02, 0.48, 0.12];
  const muzzle = [0.34, 1.12, -0.04];
  const stockEnd = lerp3(butt, muzzle, 0.45);
  b.cylinder(butt, stockEnd, 0.028, 0.02, Surface([0.34, 0.2, 0.1], { roughness: 0.6, kind: Mat.wood }), 6);
  b.cylinder(stockEnd, muzzle, 0.016, 0.014, Surface([0.18, 0.18, 0.19], { roughness: 0.35, kind: Mat.metal }), 6);
  const shoulderR = [0.0, 0.78, 0.17], shoulderL = [0.0, 0.78, -0.17];
  const handR = lerp3(butt, muzzle, 0.32), handL = lerp3(butt, muzzle, 0.6);
  b.cylinder(shoulderR, handR, 0.045, 0.035, gambeson, 6);
  b.cylinder(shoulderL, handL, 0.045, 0.035, gambeson, 6);
  b.sphere(handR, 0.035, skinS, { rings: 4, segments: 6 });
  b.sphere(handL, 0.035, skinS, { rings: 4, segments: 6 });
  b.box([-0.03, 0.44, -0.18], [0.08, 0.1, 0.04], leatherS);
  b.cylinder([-0.05, 0.47, 0.18], [-0.28, 0.18, 0.2], 0.012, null, steelS, 4);
  return b.build();
}

export function villager() {
  const b = new MeshBuilder();
  const tunic = Surface([1, 1, 1], { roughness: 0.9, kind: Mat.tinted });
  const skinS = Surface(skin, { roughness: 0.6 });
  const hoseS = Surface(hose, { roughness: 0.85 });
  const leatherS = Surface(leather, { roughness: 0.6 });
  const hood = Surface([0.32, 0.26, 0.18], { roughness: 0.9 });
  for (const z of [-0.065, 0.065]) {
    b.box([0, 0.2, z], [0.11, 0.36, 0.1], hoseS);
    b.box([0.03, 0.03, z], [0.16, 0.06, 0.11], leatherS);
  }
  b.cylinder([0, 0.3, 0], [0, 0.8, 0], 0.17, 0.13, tunic, 10);
  b.box([0, 0.52, 0], [0.27, 0.03, 0.27], leatherS);
  for (const z of [-0.16, 0.16]) {
    b.cylinder([0, 0.77, z], [0.05, 0.5, z * 1.15], 0.045, 0.04, tunic, 6);
    b.sphere([0.05, 0.48, z * 1.15], 0.035, skinS, { rings: 4, segments: 6 });
  }
  b.sphere([0.005, 0.91, 0], 0.085, skinS, { scale: [1, 1.1, 0.95], rings: 6, segments: 8 });
  b.sphere([-0.01, 0.94, 0], 0.1, hood, { scale: [1.0, 0.85, 1.0], rings: 5, segments: 8 });
  b.cylinder([0, 0.8, 0], [0, 0.86, 0], 0.12, 0.09, hood, 8);
  return b.build();
}

/** Battleship marker peg: tinted cylinder with a rounded cap on a small float. */
export function peg() {
  const b = new MeshBuilder();
  const paint = Surface([1, 1, 1], { roughness: 0.35, kind: Mat.tinted });
  b.cylinder([0, -0.05, 0], [0, 0.02, 0], 0.12, 0.1, Surface([0.3, 0.22, 0.13], { roughness: 0.7, kind: Mat.wood }), 12);
  b.cylinder([0, 0.02, 0], [0, 0.26, 0], 0.045, null, paint, 10);
  b.sphere([0, 0.26, 0], 0.045, paint, { rings: 5, segments: 10 });
  return b.build();
}

/** Wreckage of a struck hull, floating flat on the water (origin at the waterline, ~one cell). */
export function debris() {
  const b = new MeshBuilder();
  const rng = new SeededRandom(1338);
  const woods = [[0.36, 0.24, 0.14], [0.28, 0.18, 0.10], [0.13, 0.10, 0.08]];
  for (let k = 0; k < 9; k++) {
    const a = rng.float(0, 2 * Math.PI), r = rng.float(0.08, 0.55);
    const len = rng.float(0.35, 0.85), w = rng.float(0.09, 0.16);
    const ty = rng.float(-0.03, 0.03);
    const ry = rng.float(0, 2 * Math.PI);
    const rz = rng.float(-0.12, 0.12);
    b.push(chain(translation([Math.cos(a) * r, ty, Math.sin(a) * r]), rotationY(ry), rotationZ(rz)));
    const c = woods[k % woods.length];
    b.box([0, 0, 0], [len, 0.045, w], Surface(scale(c, rng.float(0.85, 1.1)), { roughness: 0.85, kind: Mat.wood }));
    b.pop();
  }
  b.push(rotationY(rng.float(0, 2 * Math.PI)));
  b.cylinder([-0.6, 0.02, 0.1], [0.55, 0.05, -0.05], 0.045, 0.035, Surface([0.30, 0.20, 0.11], { roughness: 0.8, kind: Mat.wood }), 7);
  b.box([0.1, 0.0, 0.22], [0.5, 0.01, 0.3], Surface([0.62, 0.58, 0.5], { roughness: 0.9, kind: Mat.cloth }));
  b.pop();
  b.cylinder([-0.35, 0.05, -0.35], [-0.12, 0.08, -0.25], 0.11, null, Surface([0.33, 0.22, 0.12], { roughness: 0.8, kind: Mat.wood }), 10);
  b.push(chain(translation([0.3, 0.0, 0.3]), rotationY(0.5)));
  for (let i = 0; i < 4; i++) {
    b.box([i * 0.08 - 0.12, 0, 0], [0.035, 0.04, 0.3], Surface([0.25, 0.17, 0.10], { roughness: 0.85, kind: Mat.wood }));
  }
  b.pop();
  return b.build();
}

export function cannonball() {
  const b = new MeshBuilder();
  b.sphere([0, 0, 0], 1, Surface([0.08, 0.08, 0.09], { roughness: 0.4, kind: Mat.metal }), { rings: 6, segments: 8 });
  return b.build();
}

/** Unit splash column (scaled per instance): a crown of foam cones. */
export function splash() {
  const b = new MeshBuilder();
  const foam = Surface([0.9, 0.93, 0.95], { roughness: 0.6, kind: Mat.foam });
  b.cylinder([0, 0, 0], [0, 1, 0], 0.18, 0.02, foam, 10, false);
  for (let k = 0; k < 7; k++) {
    const a = (k / 7) * 2 * Math.PI;
    const base = [Math.cos(a) * 0.2, 0, Math.sin(a) * 0.2];
    b.cylinder(base, add(scale(base, 2.2), [0, 0.55, 0]), 0.06, 0.01, foam, 5, false);
  }
  return b.build();
}
