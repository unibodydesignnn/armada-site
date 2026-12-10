// town.js — port of TownBuilder.swift.
//
// A small 14th-century English harbour town: stone quay and harbour tower with a beacon,
// wooden piers, rows of jettied timber-framed houses (thatch and slate), a parish church with a
// battlemented tower, a market square with stalls and a well, a post windmill, trees,
// plus the island's ruined watchtower. Also authors the walking routes for townsfolk.
// The SeededRandom call order matches the Swift code exactly, so the town is identical.

import { SeededRandom, Noise, add, sub, scale, translation, rotationY, rotationZ, mul, transformPoint, dist2 } from '../math.js';
import { MeshBuilder, Surface, Mat } from './meshBuilder.js';
import { Terrain } from './terrain.js';

const timber = [0.11, 0.075, 0.05];
const stoneGrey = [0.45, 0.43, 0.39];
const plasters = [[0.86, 0.82, 0.70], [0.80, 0.67, 0.44], [0.83, 0.70, 0.62], [0.90, 0.88, 0.82], [0.74, 0.72, 0.60]];
const thatch = Surface([0.50, 0.40, 0.24], { roughness: 0.95, kind: Mat.roof });
const slate = Surface([0.20, 0.21, 0.23], { roughness: 0.6, kind: Mat.roof });
const windowGlow = Surface.emissive([1.0, 0.6, 0.27], 2.2);
const windowDark = Surface([0.05, 0.045, 0.04], { roughness: 0.4 });
const sc = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
const T = Terrain;

let roofCollector = [];

function minHeight(x, z, w, d) {
  let h = 10;
  for (const sx of [-0.5, 0.5]) for (const sz of [-0.5, 0.5]) h = Math.min(h, T.townHeight(x + sx * w, z + sz * d));
  return h;
}
function baseHeight(x, z, w, d) {
  let h = -10;
  for (const sx of [-0.5, 0.5]) for (const sz of [-0.5, 0.5]) h = Math.max(h, T.townHeight(x + sx * w, z + sz * d));
  return h;
}

/** Jettied timber-framed house. Front faces -z (towards the harbour). */
function house(b, p, w, d, yaw, rng, chimneys) {
  b.push(mul(translation(p), rotationY(yaw)));
  const plaster = Surface(plasters[rng.mod(plasters.length)], { roughness: 0.92 });
  const stoneGround = rng.float(0, 1) < 0.35;
  const groundSurf = stoneGround ? Surface(sc(stoneGrey, 1.05), { roughness: 0.85, kind: Mat.stone }) : plaster;
  const beam = Surface(timber, { roughness: 0.7, kind: Mat.wood });
  const h1 = rng.float(0.55, 0.7);
  const twoStorey = rng.float(0, 1) < 0.75;
  const h2 = twoStorey ? rng.float(0.48, 0.58) : 0;
  const jetty = twoStorey ? 0.07 : 0;
  const bt = 0.035;

  b.boxMM([-w / 2, -0.6, -d / 2], [w / 2, 0.02, d / 2], Surface(sc(stoneGrey, 0.9), { roughness: 0.85, kind: Mat.stone }));
  b.boxMM([-w / 2, 0, -d / 2], [w / 2, h1, d / 2], groundSurf);
  if (twoStorey) {
    b.boxMM([-w / 2 - 0.01, h1, -d / 2 - jetty], [w / 2 + 0.01, h1 + h2, d / 2 + jetty], plaster);
    let jx = -w / 2 + 0.06;
    while (jx < w / 2) {
      b.box([jx, h1 - 0.015, -d / 2 - jetty * 0.5], [0.03, 0.03, jetty + 0.02], beam);
      jx += 0.12;
    }
  }
  const top = h1 + h2;
  const fz = -d / 2 - jetty - 0.008;

  if (!stoneGround) {
    for (const cx of [-w / 2 + bt / 2, w / 2 - bt / 2]) b.box([cx, h1 / 2, -d / 2 - 0.008], [bt, h1, 0.02], beam);
    b.box([0, h1 * 0.5, -d / 2 - 0.008], [w, bt * 0.8, 0.02], beam);
  }
  b.box([0, h1, -d / 2 - jetty * 0.5], [w + 0.02, bt * 1.2, jetty + 0.03], beam); // bressumer
  if (twoStorey) {
    const studs = Math.max(2, Math.trunc(w / 0.22));
    for (let k = 0; k <= studs; k++) {
      const sx = -w / 2 + (w * k) / studs;
      b.box([sx, h1 + h2 / 2, fz], [bt * 0.8, h2, 0.02], beam);
    }
    b.box([0, top - bt / 2, fz], [w + 0.02, bt, 0.02], beam);
    b.line([-w / 2 + 0.02, h1 + 0.02, fz - 0.004], [-w / 2 + w * 0.3, top - 0.03, fz - 0.004], 0.012, beam);
    b.line([w / 2 - 0.02, h1 + 0.02, fz - 0.004], [w / 2 - w * 0.3, top - 0.03, fz - 0.004], 0.012, beam);
  }
  for (const sx of [-w / 2 - 0.005, w / 2 + 0.005]) {
    for (const sz of [-d / 2, d / 2]) b.box([sx, h1 / 2, sz], [0.02, h1, bt], beam);
  }

  // Door + windows
  const doorX = rng.float(-w * 0.25, w * 0.25);
  b.box([doorX, 0.2, -d / 2 - 0.012], [0.18, 0.4, 0.02], Surface([0.2, 0.13, 0.08], { roughness: 0.7, kind: Mat.wood }));
  const lit = rng.float(0, 1) < 0.6;
  const gx = doorX > 0 ? -w * 0.28 : w * 0.28;
  b.box([gx, h1 * 0.58, -d / 2 - 0.012], [0.15, 0.14, 0.02], lit ? windowGlow : windowDark);
  if (twoStorey) {
    for (const wx of [-w * 0.25, w * 0.25]) {
      const on = rng.float(0, 1) < 0.5;
      b.box([wx, h1 + h2 * 0.5, fz - 0.006], [0.14, 0.15, 0.02], on ? windowGlow : windowDark);
      b.box([wx - 0.11, h1 + h2 * 0.5, fz - 0.006], [0.06, 0.16, 0.012], Surface([0.18, 0.28, 0.2], { roughness: 0.7, kind: Mat.wood }));
    }
  }
  b.box([0, h1 * 0.6, d / 2 + 0.012], [0.14, 0.14, 0.02], lit ? windowGlow : windowDark);

  // Roof
  const roofH = (d + 2 * jetty) * rng.float(0.62, 0.8);
  const roofSurf = rng.float(0, 1) < 0.55 ? thatch : slate;
  b.gableRoof([0, top, 0], w + 0.02, d + 2 * jetty, roofH,
    roofSurf.kind === Mat.roof && roofSurf.color[0] > 0.4 ? 0.1 : 0.06, roofSurf, plaster);
  roofCollector.push(transformPoint(b.current, [rng.float(-0.25, 0.25) * w, top + roofH * 0.55, 0]));
  // Chimney
  if (rng.float(0, 1) < 0.7) {
    const cx = (rng.float(0, 1) < 0.5 ? -1 : 1) * w * 0.32;
    b.boxMM([cx - 0.08, top, 0.05], [cx + 0.08, top + roofH + 0.18, 0.21], Surface([0.42, 0.3, 0.24], { roughness: 0.85, kind: Mat.stone }));
    if (rng.float(0, 1) < 0.3) chimneys.push(transformPoint(b.current, [cx, top + roofH + 0.2, 0.13]));
  }
  b.pop();
}

export function tree(b, p, s, rng) {
  const bark = Surface([0.18, 0.13, 0.09], { roughness: 0.9, kind: Mat.wood });
  const trunkTop = add(p, [0, 0.7 * s, 0]);
  b.cylinder(sub(p, [0, 0.1, 0]), trunkTop, 0.07 * s, 0.045 * s, bark, 6);
  const base = sc([0.16, 0.24, 0.09], rng.float(0.8, 1.2));
  const leaves = Surface(base, { roughness: 0.85, kind: Mat.foliage });
  for (let k = 0; k < 4; k++) {
    const ox = rng.float(-0.25, 0.25), oy = rng.float(0, 0.3), oz = rng.float(-0.25, 0.25);
    const o = [ox * s, oy * s, oz * s];
    const r = (0.42 - 0.05 * k) * s;
    b.sphere(add(add(trunkTop, o), [0, 0.15 * s, 0]), r, leaves, { scale: [1, 0.85, 1], rings: 5, segments: 7 });
  }
}

function islandProps(b, rng) {
  const stone = Surface([0.42, 0.40, 0.37], { roughness: 0.9, kind: Mat.stone });
  // Ruined watchtower: a ring of wall stones with a broken, uneven top
  const c = [0.6, T.height(0.6, -0.2) - 0.1, -0.2];
  const segs = 14;
  for (let k = 0; k < segs; k++) {
    if (k === 3 || k === 4) continue; // collapsed breach
    const a0 = (k / segs) * 2 * Math.PI;
    const h = 0.7 + 0.5 * Noise.value(k * 1.7, 3.1);
    const mid = [Math.cos(a0) * 0.42, h * 0.5, Math.sin(a0) * 0.42];
    b.push(mul(translation(add(c, mid)), rotationY(-a0)));
    b.box([0, 0, 0], [0.14, h, 0.2], stone);
    b.pop();
  }
  // Fallen blocks + boulders
  for (let i = 0; i < 26; i++) {
    const x = rng.float(-10, 10), z = rng.float(-2.6, 2.6);
    const h = T.height(x, z);
    if (!(h > -0.3)) continue;
    const s = rng.float(0.12, 0.35);
    const col = sc([0.36, 0.35, 0.33], rng.float(0.8, 1.1));
    b.sphere([x, h + s * 0.25, z], s, Surface(col, { roughness: 0.95, kind: Mat.stone }), { scale: [1.2, 0.6, 1.0], rings: 4, segments: 6 });
  }
  for (let i = 0; i < 14; i++) {
    const x = rng.float(-8, 8), z = rng.float(-1.3, 1.3);
    const h = T.height(x, z);
    if (h > 0.5 && dist2([x, z], [c[0], c[2]]) > 0.8) tree(b, [x, h, z], rng.float(0.6, 0.9), rng);
  }
  // Signal brazier on the ruin
  const brazier = add(c, [-0.2, 0.75, 0.2]);
  const iron = Surface([0.1, 0.1, 0.1], { roughness: 0.5, kind: Mat.metal });
  b.cylinder(sub(brazier, [0, 0.75, 0]), brazier, 0.03, null, iron, 5);
  b.cylinder(brazier, add(brazier, [0, 0.08, 0]), 0.06, 0.1, iron, 8);
  b.cylinder(add(brazier, [0, 0.07, 0]), add(brazier, [0, 0.25, 0]), 0.08, 0.01, Surface.emissive([1.0, 0.45, 0.1], 5), 7);
  return add(brazier, [0, 0.12, 0]);
}

/** Props for the outlying islands. Returns the crag beacon position. */
function outlyingIsles(b, rng) {
  const stone = Surface([0.44, 0.42, 0.38], { roughness: 0.88, kind: Mat.stone });
  let beacon = [0, 0, 0];
  T.isles.forEach((isle, i) => {
    const c = isle.center;
    const treeCount = Math.trunc((1.2 - Math.min(isle.rocky, 1.2)) * isle.radius * 3);
    let placed = 0, tries = 0;
    while (placed < treeCount && tries < 200) {
      tries += 1;
      const a = rng.float(0, 2 * Math.PI), r = rng.float(0, isle.radius * 0.75);
      const x = c[0] + Math.cos(a) * r, z = c[1] + Math.sin(a) * r;
      const h = T.height(x, z);
      if (h > 0.5) { tree(b, [x, h, z], rng.float(0.9, 1.5), rng); placed += 1; }
    }
    const boulders = Math.trunc(isle.radius * 4);
    for (let k = 0; k < boulders; k++) {
      const a = rng.float(0, 2 * Math.PI), r = isle.radius * rng.float(0.6, 1.05);
      const x = c[0] + Math.cos(a) * r, z = c[1] + Math.sin(a) * r;
      const h = T.height(x, z);
      if (!(h > -0.6)) continue;
      const s = rng.float(0.15, 0.45) * (0.6 + isle.rocky * 0.5);
      const col = sc([0.34, 0.33, 0.31], rng.float(0.8, 1.15));
      b.sphere([x, Math.max(h, -0.1) + s * 0.2, z], s, Surface(col, { roughness: 0.95, kind: Mat.stone }), { scale: [1.3, 0.7, 1.0], rings: 4, segments: 7 });
    }
    const top = [c[0], T.height(c[0], c[1]), c[1]];
    const iron = Surface([0.1, 0.1, 0.1], { roughness: 0.5, kind: Mat.metal });
    if (i === 0) { // beacon tower on the crags
      b.cylinder(sub(top, [0, 0.4, 0]), add(top, [0, 2.4, 0]), 0.5, 0.42, stone, 14);
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * 2 * Math.PI;
        b.push(mul(translation(add(top, [Math.cos(a) * 0.4, 2.48, Math.sin(a) * 0.4])), rotationY(-a)));
        b.box([0, 0, 0], [0.1, 0.16, 0.16], stone);
        b.pop();
      }
      b.cylinder(add(top, [0, 2.4, 0]), add(top, [0, 2.5, 0]), 0.16, 0.2, iron, 8);
      b.cylinder(add(top, [0, 2.48, 0]), add(top, [0, 2.75, 0]), 0.15, 0.02, Surface.emissive([1.0, 0.48, 0.12], 6), 7);
      beacon = add(top, [0, 2.6, 0]);
    } else if (i === 1) { // small stone chapel with a bellcote
      const p = add(top, [0.4, -0.05, 0.3]);
      b.boxMM(add(p, [-0.7, -0.4, -0.4]), add(p, [0.7, 0.75, 0.4]), stone);
      b.gableRoof(add(p, [0, 0.75, 0]), 1.4, 0.8, 0.55, 0.05, slate, stone);
      b.boxMM(add(p, [0.55, 0.75, -0.12]), add(p, [0.8, 1.55, 0.12]), stone);
      b.box(add(p, [0, 0.2, -0.405]), [0.18, 0.4, 0.02], Surface(timber, { roughness: 0.6, kind: Mat.wood }));
      b.box(add(p, [-0.4, 0.4, -0.405]), [0.1, 0.25, 0.02], Surface.emissive([0.9, 0.55, 0.3], 1.3));
    } else if (i === 2) { // fisher's hut with drying nets
      const p = add(top, [0.2, -0.05, 0]);
      b.boxMM(add(p, [-0.4, -0.3, -0.3]), add(p, [0.4, 0.45, 0.3]), Surface([0.36, 0.27, 0.18], { roughness: 0.85, kind: Mat.wood }));
      b.gableRoof(add(p, [0, 0.45, 0]), 0.8, 0.6, 0.4, 0.08, thatch);
      for (let k = 0; k < 3; k++) {
        const q = add(p, [-1.0 + k * 0.35, 0, 0.6]);
        b.line(sub(q, [0, 0.2, 0]), add(q, [0, 0.45, 0]), 0.015, Surface(timber, { roughness: 0.7, kind: Mat.wood }));
      }
      b.surface(6, 3, Surface([0.3, 0.28, 0.22], { roughness: 0.95, kind: Mat.cloth }),
        (u, v) => add(p, [-1.0 + u * 0.7, 0.42 - v * 0.35 - 0.06 * Math.sin(Math.PI * u), 0.6]),
        { twoSided: true, normalHint: [0, 0, 1] });
    }
  });
  return beacon;
}

export function buildTown() {
  roofCollector = [];
  const b = new MeshBuilder();
  const rng = new SeededRandom(1346); // year of Crécy
  const chimneys = [];
  b.push(translation([0, 0, T.townZ]));
  const stone = Surface(stoneGrey, { roughness: 0.85, kind: Mat.stone });
  const wood = Surface([0.30, 0.21, 0.13], { roughness: 0.75, kind: Mat.wood });

  // ---------------------------------------------------------------- quay & harbour
  const qx = T.quayHalfWidth;
  b.boxMM([-qx, -2.6, T.quayFront], [qx, T.quayTop, T.quayBack], stone);
  b.boxMM([-qx, T.quayTop, T.quayFront - 0.03], [qx, T.quayTop + 0.05, T.quayFront + 0.2],
    Surface([0.52, 0.5, 0.46], { roughness: 0.8, kind: Mat.stone }));
  let x = -qx + 1;
  while (x <= qx - 1) {
    b.cylinder([x, T.quayTop, T.quayFront + 0.12], [x, T.quayTop + 0.12, T.quayFront + 0.12], 0.045, 0.055,
      Surface([0.1, 0.1, 0.1], { roughness: 0.4, kind: Mat.metal }), 8);
    x += 2;
  }
  const moorings = [];
  const postSurf = Surface([0.16, 0.11, 0.07], { roughness: 0.8, kind: Mat.wood });
  const rope = Surface([0.13, 0.11, 0.085], { roughness: 0.9 });
  for (const pier of T.piers) {
    const px = pier.x;
    const deckY = T.pierDeck;
    const hw = Math.abs(px) > 5 ? 0.45 : 0.35;
    let z = pier.endZ;
    while (z < T.quayFront) {
      const z1 = Math.min(z + 0.9, T.quayFront);
      b.boxMM([px - hw, deckY - 0.05, z], [px + hw, deckY, z1 - 0.02],
        Surface(sc([0.33, 0.24, 0.15], rng.float(0.85, 1.1)), { roughness: 0.8, kind: Mat.wood }));
      z = z1;
    }
    z = pier.endZ + 0.05;
    let k = 0;
    while (z < T.quayFront) {
      for (const sx of [-hw + 0.04, hw - 0.04]) {
        b.cylinder([px + sx, -2.4, z], [px + sx, deckY + (k % 3 === 0 ? 0.32 : 0.02), z], 0.05, null, postSurf, 6);
      }
      b.line([px - hw + 0.04, -0.1, z], [px + hw - 0.04, deckY - 0.06, z], 0.02, postSurf);
      if (k % 3 === 0 && z + 1.5 < T.quayFront) {
        for (const sx of [-hw + 0.04, hw - 0.04]) b.line([px + sx, deckY + 0.28, z], [px + sx, deckY + 0.28, z + 1.5], 0.012, rope);
      }
      z += 0.5;
      k += 1;
    }
    const head = [px + hw - 0.04, deckY, pier.endZ + 0.05];
    b.line(head, add(head, [0, 0.6, 0]), 0.025, postSurf);
    b.box(add(head, [0, 0.66, 0]), [0.09, 0.12, 0.09], Surface.emissive([1.0, 0.62, 0.28], 3));
    if (Math.abs(px) < 5) moorings.push([[px + (px > 0 ? 0.8 : -0.8), 0, 14.4 + T.townZ], Math.PI / 2 + 0.05, 1]);
  }
  // Harbour tower with beacon
  const towerC = [-11.6, 0, 16.6];
  b.cylinder(add(towerC, [0, -2.4, 0]), add(towerC, [0, 2.6, 0]), 0.8, 0.72, stone, 20);
  for (let k = 0; k < 10; k++) {
    const a = (k / 10) * 2 * Math.PI;
    const p = add(towerC, [Math.cos(a) * 0.68, 2.68, Math.sin(a) * 0.68]);
    b.push(mul(translation(p), rotationY(-a)));
    b.box([0, 0, 0], [0.12, 0.18, 0.2], stone);
    b.pop();
  }
  b.cylinder(add(towerC, [0, 2.6, 0]), add(towerC, [0, 2.75, 0]), 0.2, 0.26, Surface([0.1, 0.1, 0.1], { roughness: 0.5, kind: Mat.metal }), 8);
  b.cylinder(add(towerC, [0, 2.72, 0]), add(towerC, [0, 3.05, 0]), 0.2, 0.02, Surface.emissive([1.0, 0.48, 0.12], 6), 7);
  for (let k = 0; k < 4; k++) { // arrow slits
    const a = (k / 4) * 2 * Math.PI + 0.4;
    b.push(mul(translation(add(towerC, [Math.cos(a) * 0.76, 1.4, Math.sin(a) * 0.76])), rotationY(-a)));
    b.box([0, 0, 0], [0.04, 0.3, 0.06], windowDark);
    b.pop();
  }

  // Quay clutter: barrels, crates
  for (let i = 0; i < 26; i++) {
    const px = rng.float(-(qx - 1), qx - 1);
    const pz = rng.float(15.75, 16.45);
    if (T.piers.some((p) => Math.abs(px - p.x) < 0.6)) continue;
    const base = [px, T.quayTop, pz];
    if (rng.float(0, 1) < 0.55) {
      b.cylinder(base, add(base, [0, 0.16, 0]), 0.07, null, Surface([0.33, 0.22, 0.12], { roughness: 0.7, kind: Mat.wood }), 8);
    } else {
      b.push(mul(translation(add(base, [0, 0.07, 0])), rotationY(rng.float(0, 1.5))));
      b.box([0, 0, 0], [0.16, 0.14, 0.16], Surface([0.42, 0.32, 0.2], { roughness: 0.8, kind: Mat.wood }));
      b.pop();
    }
  }

  // ---------------------------------------------------------------- houses
  const rows = [17.7, 20.3, 22.75, 27.6, 30.1, 32.6];
  rows.forEach((rowZ, r) => {
    let hx = -19;
    while (hx < 19) {
      const w = rng.float(0.9, 1.5);
      const cx = hx + w * 0.5;
      const inSquare = Math.abs(cx) < 2.7 && (r === 1 || r === 2);
      const inLane = Math.abs(cx) < 1.0 && (r === 0 || r === 3);
      const nearMill = dist2([cx, rowZ], [9.5, 29]) < 2.2;
      const d = rng.float(0.95, 1.2);
      const onLand = minHeight(cx, rowZ, w + 0.4, d + 0.4) > 0.3 && T.townIslandDistance(cx, rowZ) < 0.86;
      if (!inSquare && !inLane && !nearMill && onLand) {
        const h0 = baseHeight(cx, rowZ, w, d);
        const pz = rowZ + rng.float(-0.12, 0.12);
        const yaw = rng.float(-0.03, 0.03);
        house(b, [cx, h0, pz], w, d, yaw, rng, chimneys);
      }
      hx += w + rng.float(0.08, 0.45);
    }
  });

  // Farmsteads scattered over the rest of the island
  let cottages = 0, cottageTries = 0;
  while (cottages < 22 && cottageTries < 600) {
    cottageTries += 1;
    const cx = rng.float(-24, 24), cz = rng.float(18, 39);
    if (T.isTown(cx, cz) || T.townIslandDistance(cx, cz) > 0.82) continue;
    if (dist2([cx, cz], [9.5, 29]) < 2.5) continue;
    const w = rng.float(0.9, 1.3), d = rng.float(0.9, 1.1);
    if (!(minHeight(cx, cz, w + 0.3, d + 0.3) > 0.35)) continue;
    const yaw = rng.float(-0.8, 0.8);
    house(b, [cx, baseHeight(cx, cz, w, d), cz], w, d, yaw, rng, chimneys);
    cottages += 1;
  }

  // ---------------------------------------------------------------- church
  const churchZ = 25.2;
  const cy = baseHeight(0, churchZ, 3.2, 1.6);
  b.boxMM([-1.4, cy - 0.6, churchZ - 0.75], [1.2, cy + 1.25, churchZ + 0.75], stone);
  b.gableRoof([-0.1, cy + 1.25, churchZ], 2.6, 1.5, 0.95, 0.05, slate, stone);
  const tower = [1.65, cy, churchZ];
  b.boxMM(add(tower, [-0.48, -0.6, -0.48]), add(tower, [0.48, 2.9, 0.48]), stone);
  for (const [a, c] of [
    [[-0.48, 2.9, -0.48], [0.48, 2.9, -0.48]], [[0.48, 2.9, -0.48], [0.48, 2.9, 0.48]],
    [[0.48, 2.9, 0.48], [-0.48, 2.9, 0.48]], [[-0.48, 2.9, 0.48], [-0.48, 2.9, -0.48]],
  ]) b.crenellation(add(tower, a), add(tower, c), [0.13, 0.18, 0.1], stone);
  b.line(add(tower, [0, 2.9, 0]), add(tower, [0, 3.6, 0]), 0.02, Surface(timber, { roughness: 0.7, kind: Mat.wood }));
  b.surface(6, 3, Surface([0.88, 0.86, 0.8], { roughness: 0.8, kind: Mat.cloth, emblem: true }),
    (u, v) => add(tower, [-u * 0.45, 3.58 - v * 0.28, 0]),
    { twoSided: true, flutter: (u) => 0.04 * u, normalHint: [0, 0, 1] });
  for (let k = 0; k < 4; k++) {
    const wx = -1.1 + k * 0.6;
    b.box([wx, cy + 0.6, churchZ - 0.76], [0.14, 0.5, 0.03], Surface.emissive([0.9, 0.55, 0.32], 1.4));
  }
  b.box([1.65, cy + 0.25, churchZ - 0.49], [0.28, 0.5, 0.03], Surface(timber, { roughness: 0.6, kind: Mat.wood }));

  // ---------------------------------------------------------------- market square
  const wellP = [0.9, T.townGround(0.9, 20.6), 20.6];
  b.cylinder(sub(wellP, [0, 0.1, 0]), add(wellP, [0, 0.2, 0]), 0.24, null, stone, 14);
  b.cylinder(add(wellP, [0, 0.19, 0]), add(wellP, [0, 0.2, 0]), 0.19, null, Surface([0.02, 0.04, 0.06], { roughness: 0.1 }), 14);
  for (const sx of [-0.2, 0.2]) {
    b.line(add(wellP, [sx, 0.2, 0]), add(wellP, [sx, 0.62, 0]), 0.02, Surface(timber, { roughness: 0.7, kind: Mat.wood }));
  }
  b.gableRoof(add(wellP, [0, 0.62, 0]), 0.44, 0.4, 0.18, 0.04, thatch);
  for (const [sp, col] of [[[-1.5, 0, 19.5], [0.6, 0.12, 0.1]], [[-1.5, 0, 21.3], [0.18, 0.3, 0.55]], [[1.8, 0, 21.7], [0.75, 0.6, 0.2]]]) {
    const g = T.townGround(sp[0], sp[2]);
    const p = [sp[0], g, sp[2]];
    b.box(add(p, [0, 0.2, 0]), [0.7, 0.06, 0.4], wood);
    for (const cx of [-0.33, 0.33]) {
      for (const cz of [-0.18, 0.18]) b.line(add(p, [cx, 0, cz]), add(p, [cx, 0.5, cz]), 0.015, Surface(timber, { roughness: 0.7, kind: Mat.wood }));
    }
    b.surface(6, 2, Surface(col, { roughness: 0.85, kind: Mat.cloth }),
      (u, v) => add(p, [(u - 0.5) * 0.78, 0.52 + 0.06 * Math.sin(Math.PI * u) - v * 0.1, (v - 0.5) * 0.48]),
      { twoSided: true, normalHint: [0, 1, 0] });
    for (let k = 0; k < 3; k++) {
      b.cylinder(add(p, [-0.2 + k * 0.2, 0.23, 0]), add(p, [-0.2 + k * 0.2, 0.28, 0]), 0.06, null,
        Surface(sc([0.55, 0.42, 0.2], 0.7 + 0.15 * k), { roughness: 0.9 }), 8);
    }
  }

  // ---------------------------------------------------------------- windmill (post mill)
  const millP = [9.5, T.townHeight(9.5, 29), 29];
  b.cylinder(sub(millP, [0, 0.2, 0]), add(millP, [0, 0.25, 0]), 0.5, 0.42, stone, 10);
  b.cylinder(millP, add(millP, [0, 1.0, 0]), 0.08, null, Surface(timber, { roughness: 0.7, kind: Mat.wood }), 6);
  const body = add(millP, [0, 1.35, 0]);
  b.box(body, [0.75, 0.85, 0.65], Surface([0.42, 0.33, 0.22], { roughness: 0.85, kind: Mat.wood }));
  b.gableRoof(add(body, [0, 0.42, 0]), 0.75, 0.65, 0.3, 0.04, Surface([0.3, 0.24, 0.16], { roughness: 0.8, kind: Mat.roof }));
  const hub = add(body, [0, 0.2, -0.36]);
  b.cylinder(add(hub, [0, 0, 0.1]), hub, 0.05, null, Surface(timber, { roughness: 0.7, kind: Mat.wood }), 6);

  const sails = new MeshBuilder();
  const sailWood = Surface([0.25, 0.18, 0.11], { roughness: 0.8, kind: Mat.wood });
  const sailCloth = Surface([0.78, 0.74, 0.64], { roughness: 0.9, kind: Mat.cloth });
  for (let k = 0; k < 4; k++) {
    sails.push(rotationZ((k * Math.PI) / 2));
    sails.box([0, 0.75, 0], [0.05, 1.5, 0.04], sailWood);
    sails.flatQuad([0.03, 0.35, -0.03], [0.3, 0.35, -0.03], [0.3, 1.45, -0.03], [0.03, 1.45, -0.03], [0, 0, -1], sailCloth);
    sails.flatQuad([0.03, 0.35, -0.025], [0.3, 0.35, -0.025], [0.3, 1.45, -0.025], [0.03, 1.45, -0.025], [0, 0, 1], sailCloth);
    sails.pop();
  }

  // ---------------------------------------------------------------- trees
  let placed = 0, attempts = 0;
  while (placed < 110 && attempts < 3000) {
    attempts += 1;
    const tx = rng.float(-30, 30);
    const tz = rng.float(14, 42);
    const h = T.townHeight(tx, tz);
    if (h < 0.45) continue;
    if (T.isTown(tx, tz)) continue;
    if (dist2([tx, tz], [millP[0], millP[2]]) < 1.2) continue;
    tree(b, [tx, h, tz], rng.float(0.95, 1.6), rng);
    placed += 1;
  }

  // ---------------------------------------------------------------- island
  b.pop();
  const islandBeacon = islandProps(b, rng);
  const crag = outlyingIsles(b, rng);

  const tz = T.townZ;
  let walkways = [
    [[-9.5, 16.0], [9.5, 16.0]], [[-9.0, 16.3], [4.0, 16.3]], [[-3.0, 15.7], [9.0, 15.7]], [[-8.0, 16.45], [8.5, 16.45]],
    [[-15.0, 18.95], [15.0, 18.95]], [[-9.0, 19.15], [7.0, 19.15]], [[-6.0, 18.8], [13.0, 18.8]],
    [[-15.0, 21.45], [15.0, 21.45]], [[-4.0, 21.6], [12.0, 21.6]], [[-12.0, 21.3], [2.0, 21.3]],
    [[-15.0, 25.3], [-3.0, 25.3]], [[3.5, 25.3], [15.0, 25.3]], [[-14.0, 28.95], [7.0, 28.95]],
    [[-12.0, 31.4], [12.0, 31.4]], [[-5.0, 23.0], [-5.0, 31.0]], [[5.0, 23.0], [5.0, 31.0]],
    [[0.0, 16.3], [0.0, 23.8]], [[-0.4, 17.0], [-0.4, 22.0]], [[0.5, 17.2], [0.5, 21.0]], [[-2.0, 19.5], [2.0, 21.8]],
  ];
  for (const pier of T.piers) {
    walkways.push([[pier.x, pier.endZ + 0.4], [pier.x, 16.2]]);
    walkways.push([[pier.x + 0.15, pier.endZ + 1.5], [pier.x + 0.15, 16.0]]);
  }
  walkways = walkways.map(([a, c]) => [[a[0], a[1] + tz], [c[0], c[1] + tz]]);

  let loiter = [
    [0.4, 20.6, 0.4], [1.3, 20.9, 3.0], [-1.2, 19.9, 0.0], [-1.1, 21.0, 0.2],
    [1.5, 21.2, 3.4], [-1.7, 19.3, -1.0], [-1.2, 21.6, 1.2], [2.1, 21.3, 2.6],
    [-9.6, 16.2, -2.0], [3.2, 15.6, -1.5], [-3.8, 15.6, -1.4], [7.5, 15.6, -1.7],
    [-8.2, 15.55, -1.5], [9.2, 16.1, 3.0], [-5.5, 16.2, 0.3], [5.8, 16.3, 2.9],
    [0.3, 24.6, -1.6], [-0.4, 24.5, -1.4], [9.6, 26.8, 1.0],
  ];
  for (const pier of T.piers) {
    loiter.push([pier.x - 0.2, pier.endZ + 0.25, -1.57]);
    loiter.push([pier.x + 0.22, pier.endZ + 0.5, -1.3]);
    loiter.push([pier.x - 0.25, (pier.endZ + 15) * 0.5, pier.x > 0 ? 0 : 3.14]);
  }
  loiter = loiter.map((s) => [s[0], s[1] + tz, s[2]]);

  const order = new SeededRandom(1415);
  const roofs = roofCollector
    .map((r) => [r, r[2] + order.float(0, 6)]) // harbour front first, with some disorder
    .sort((a, c) => a[1] - c[1])
    .map((e) => e[0]);

  return {
    mesh: b.build(),
    windmillSails: sails.build(),
    windmillHub: add(hub, [0, 0, tz]),
    walkways,
    loiterSpots: loiter,
    moorings,
    chimneys,
    beacons: [add(towerC, [0, 2.85, tz]), islandBeacon, crag],
    roofs,
  };
}
