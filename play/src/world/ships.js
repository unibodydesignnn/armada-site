// ships.js — port of ShipBuilder.swift.
//
// Procedural 14th-century English cogs, one design per Battleship length (1–4 cells):
//   1 – balinger: small open boat, single sail, oars
//   2 – cog with an aftercastle
//   3 – war cog with fore- and aftercastle and a fighting top
//   4 – great cog: tall castles, fighting top, bowsprit, banners
// Local frame: +x bow, +y up, +z starboard, waterline at y = 0. Authored with 1 unit = 1 cell,
// then uniformly scaled to the grid cell size so ships match the shared world scale.

import { add, sub, scale, cross, normalize, length, scaling, clamp } from '../math.js';
import { MeshBuilder, Surface, Mat } from './meshBuilder.js';

export const CELL_SIZE = 1.4;

const tar = [0.13, 0.085, 0.05];
const oak = [0.36, 0.25, 0.15];
const deckOak = [0.42, 0.31, 0.19];
const darkWood = [0.10, 0.07, 0.045];
const heraldRed = [0.52, 0.07, 0.05];
const heraldGold = [0.78, 0.60, 0.26];
const linen = [0.80, 0.75, 0.62];
const hemp = [0.13, 0.11, 0.085];

export function buildShip(n) {
  const b = new MeshBuilder();
  const S = CELL_SIZE;
  b.push(scaling(S));
  const nf = n;
  const L = nf * 0.94 - 0.12;
  const B = n === 1 ? 0.34 : Math.min(L * 0.33, 0.95);
  const D = B * 0.5;
  const draft = B * 0.32;
  const bulwark = 0.05 + 0.018 * nf;
  const rs = 0.5 + 0.25 * nf;
  const strakes = 6 + nf * 1.5;

  // ---------------------------------------------------------------- hull shape
  const xAt = (t) => (t - 0.5) * L;
  const ends = (t) => Math.abs(2 * t - 1);
  const deckY = (t) => { const e = ends(t); return D * (1 + 0.5 * e * e); };
  const topY = (t) => deckY(t) + bulwark * (1 + 0.35 * ends(t));
  const halfW = (t) => {
    const e = ends(t);
    return Math.max(B * 0.5 * Math.pow(Math.max(1 - Math.pow(e, 2.4), 0), 0.55), 0.01);
  };
  const keelY = (t) => {
    const e6 = Math.pow(ends(t), 6);
    return -draft * (1 - e6) + 0.03 * e6;
  };
  /** Cross-section: s = 0 keel … 1 sheer. Returns (half-breadth, height). */
  const section = (t, s) => {
    const w = halfW(t);
    const k = keelY(t), top = topY(t);
    const sb = Math.min(s / 0.55, 1);
    const z = w * Math.sin((sb * Math.PI) / 2) * (1 + (0.06 * Math.max(s - 0.55, 0)) / 0.45);
    const y = k + (top - k) * Math.pow(s, 1.35);
    return [z, y];
  };
  const sAtY = (t, y) => {
    const k = keelY(t), top = topY(t);
    return Math.pow(clamp((y - k) / (top - k), 0, 1), 1 / 1.35);
  };

  const hullSurf = Surface(tar, { roughness: 0.6, kind: Mat.wood });
  const deckSurf = Surface(deckOak, { roughness: 0.75, kind: Mat.wood });
  const innerSurf = Surface(oak, { roughness: 0.75, kind: Mat.wood });
  const postSurf = Surface(darkWood, { roughness: 0.7, kind: Mat.wood });

  const NS = 44, NV = 12;
  for (const side of [1, -1]) {
    const P = [];
    for (let i = 0; i <= NS; i++) {
      const t = i / NS;
      const row = [];
      for (let j = 0; j <= NV; j++) {
        const zy = section(t, j / NV);
        row.push([xAt(t), zy[1], side * zy[0]]);
      }
      P.push(row);
    }
    const idx = [];
    for (let i = 0; i <= NS; i++) {
      const row = [];
      for (let j = 0; j <= NV; j++) {
        const pt = sub(P[Math.min(i + 1, NS)][j], P[Math.max(i - 1, 0)][j]);
        const ps = sub(P[i][Math.min(j + 1, NV)], P[i][Math.max(j - 1, 0)]);
        let nrm = scale(cross(pt, ps), side);
        if (length(nrm) < 1e-7) nrm = [0, 0, side];
        const uv = [P[i][j][0], (j / NV) * strakes];
        row.push(b.vertex(P[i][j], normalize(nrm), uv, hullSurf));
      }
      idx.push(row);
    }
    for (let i = 0; i < NS; i++) {
      for (let j = 0; j < NV; j++) b.quad(idx[i][j], idx[i + 1][j], idx[i + 1][j + 1], idx[i][j + 1]);
    }

    // Inner bulwark + rail cap.
    const th = 0.018;
    const innerLo = [], innerHi = [], capIn = [], capOut = [];
    for (let i = 0; i <= NS; i++) {
      const t = i / NS;
      const x = xAt(t);
      const yd = deckY(t), yt = topY(t);
      const zd = Math.max(section(t, sAtY(t, yd))[0] - th, 0);
      const zt = Math.max(section(t, 1)[0] - th, 0);
      const zo = section(t, 1)[0];
      const nIn = [0, 0, -side];
      innerLo.push(b.vertex([x, yd, side * zd], nIn, [x, 0], innerSurf));
      innerHi.push(b.vertex([x, yt, side * zt], nIn, [x, 1], innerSurf));
      capIn.push(b.vertex([x, yt, side * zt], [0, 1, 0], [x, 0], postSurf));
      capOut.push(b.vertex([x, yt, side * zo], [0, 1, 0], [x, 0.1], postSurf));
    }
    for (let i = 0; i < NS; i++) {
      b.quad(innerLo[i], innerLo[i + 1], innerHi[i + 1], innerHi[i]);
      b.quad(capIn[i], capIn[i + 1], capOut[i + 1], capOut[i]);
    }

    // Wales (heavy longitudinal timbers) along the hull.
    for (const s of [0.62, 0.86]) {
      const pts = [];
      for (let i = 0; i <= 24; i++) {
        const t = 0.03 + (0.94 * i) / 24;
        const zy = section(t, s);
        pts.push([xAt(t), zy[1], side * (zy[0] + 0.004)]);
      }
      b.polyline(pts, 0.008 * rs, postSurf);
    }
  }

  // Deck
  const deckL = [], deckR = [];
  for (let i = 0; i <= NS; i++) {
    const t = i / NS;
    const x = xAt(t), yd = deckY(t);
    const zd = Math.max(section(t, sAtY(t, yd))[0] - 0.018, 0);
    deckL.push(b.vertex([x, yd, -zd], [0, 1, 0], [x * 0.3, -zd * 14], deckSurf));
    deckR.push(b.vertex([x, yd, zd], [0, 1, 0], [x * 0.3, zd * 14], deckSurf));
  }
  for (let i = 0; i < NS; i++) b.quad(deckL[i], deckL[i + 1], deckR[i + 1], deckR[i]);

  // Stem and stern posts
  const bowX = xAt(1), sternX = xAt(0);
  b.cylinder([bowX - 0.02, keelY(1) - 0.02, 0], [bowX + 0.05 * rs, topY(1) + 0.06 * rs, 0], 0.018 * rs, null, postSurf, 6);
  b.cylinder([sternX + 0.02, keelY(0) - 0.02, 0], [sternX - 0.03 * rs, topY(0) + 0.05 * rs, 0], 0.018 * rs, null, postSurf, 6);
  // Stern rudder
  b.box([sternX - 0.035 * rs, (keelY(0.0) + deckY(0)) * 0.5 - 0.05, 0], [0.06 * rs, deckY(0) - keelY(0.0) + 0.1, 0.012 * rs], postSurf);
  b.box([sternX + 0.05 * rs, topY(0) + 0.01, 0], [0.16 * rs, 0.012 * rs, 0.012 * rs], postSurf); // tiller

  const spots = [];

  // ---------------------------------------------------------------- castles
  function castle(t0, t1, height, widthScale) {
    const x0 = xAt(t0), x1 = xAt(t1);
    let maxW = 0;
    for (let k = 0; k <= 8; k++) maxW = Math.max(maxW, halfW(t0 + ((t1 - t0) * k) / 8));
    const hw = maxW * widthScale;
    const base = Math.min(deckY(t0), deckY(t1)) - 0.01;
    const floorY = Math.max(topY(t0), topY(t1)) + height;
    const parapet = 0.07 + 0.015 * nf;
    const wallTop = floorY + parapet;
    const wt = 0.018;

    const longPanels = Math.max(2, Math.trunc((x1 - x0) / (0.13 * rs)));
    for (const side of [1, -1]) {
      for (let p = 0; p < longPanels; p++) {
        const xa = x0 + ((x1 - x0) * p) / longPanels;
        const xb = x0 + ((x1 - x0) * (p + 1)) / longPanels;
        const col = p % 2 === 0 ? heraldRed : heraldGold;
        b.boxMM([xa, base, side * hw - wt * 0.5], [xb, wallTop, side * hw + wt * 0.5], Surface(col, { roughness: 0.55, kind: Mat.wood }));
      }
      for (let p = 0; p <= longPanels; p++) {
        const x = x0 + ((x1 - x0) * p) / longPanels;
        b.box([x, (base + wallTop) * 0.5, side * (hw + wt * 0.6)], [0.012 * rs, wallTop - base, 0.01], postSurf);
      }
      b.crenellation([x0, wallTop, side * hw], [x1, wallTop, side * hw], [0.035 * rs, 0.045 * rs, wt * 1.4], postSurf);
      const shieldCount = Math.max(2, Math.trunc((x1 - x0) / (0.11 * rs)));
      for (let k = 0; k < shieldCount; k++) {
        const x = x0 + ((x1 - x0) * (k + 0.5)) / shieldCount;
        const cy = floorY + parapet * 0.45;
        const hwS = 0.026 * rs, hh = 0.032 * rs;
        const z = side * (hw + wt + 0.004);
        const shield = Surface([0.86, 0.84, 0.78], { roughness: 0.5, kind: Mat.cloth, emblem: true });
        b.flatQuad([x - hwS, cy - hh, z], [x + hwS, cy - hh, z], [x + hwS, cy + hh, z], [x - hwS, cy + hh, z], [0, 0, side], shield, true);
      }
    }
    for (const endX of [x0, x1]) {
      b.boxMM([endX - wt * 0.5, base, -hw], [endX + wt * 0.5, wallTop, hw], Surface(heraldGold, { roughness: 0.55, kind: Mat.wood }));
      b.crenellation([endX, wallTop, -hw], [endX, wallTop, hw], [0.035 * rs, 0.045 * rs, wt * 1.4], postSurf);
    }
    b.boxMM([x0, floorY - 0.02, -hw], [x1, floorY, hw], deckSurf);
    const beams = Math.max(2, Math.trunc((x1 - x0) / 0.12));
    for (let k = 0; k <= beams; k++) {
      const x = x0 + ((x1 - x0) * k) / beams;
      b.box([x, floorY - 0.035, 0], [0.02 * rs, 0.025 * rs, hw * 2 + 0.05], postSurf);
    }
    return floorY;
  }

  let aftFloor = null, foreFloor = null;
  if (n >= 2) aftFloor = castle(-0.02, n >= 4 ? 0.27 : 0.24, 0.10 + 0.05 * nf, 1.04);
  if (n >= 3) foreFloor = castle(0.80, 1.04, 0.12 + 0.05 * nf, 0.92);

  // ---------------------------------------------------------------- mast, yard, sail
  const mastT = n === 1 ? 0.48 : 0.53;
  const mastX = xAt(mastT);
  const mastBase = [mastX, keelY(mastT) + 0.05, 0];
  const mastHeight = deckY(mastT) + L * 0.72 + 0.25;
  const mastTop = [mastX, mastHeight, 0];
  const mastR = 0.012 + 0.011 * nf;
  b.cylinder(mastBase, mastTop, mastR, mastR * 0.6, Surface(oak, { roughness: 0.6, kind: Mat.wood }), 8);
  b.box(add(mastTop, [0, 0.02, 0]), [mastR * 3, 0.04, mastR * 3], postSurf);

  const sailWidth = Math.max(B * 1.75, 0.5);
  const yardY = mastHeight - 0.1 * L - 0.06;
  const yardHalf = sailWidth * 0.5 + 0.04;
  const yardX = mastX + mastR + 0.012;
  const oakS = Surface(oak, { roughness: 0.6, kind: Mat.wood });
  b.cylinder([yardX, yardY, 0], [yardX, yardY, yardHalf], 0.011 * rs, 0.005 * rs, oakS, 6);
  b.cylinder([yardX, yardY, 0], [yardX, yardY, -yardHalf], 0.011 * rs, 0.005 * rs, oakS, 6);

  const sailTop = yardY - 0.01;
  const sailBottom = deckY(mastT) + (yardY - deckY(mastT)) * (n === 1 ? 0.2 : 0.26);
  const sailHeight = sailTop - sailBottom;
  const bulge = sailWidth * 0.16;
  const sailSurf = Surface(linen, { roughness: 0.85, kind: Mat.cloth, emblem: true });
  b.surface(12, 12, sailSurf, (u, v) => {
    const z = (u - 0.5) * sailWidth * (1 - 0.06 * v);
    const y = sailTop - v * sailHeight;
    const x = yardX + 0.012 + bulge * Math.sin(Math.PI * u) * Math.sin(Math.PI * (0.12 + 0.82 * v));
    return [x, y, z];
  }, { twoSided: true, flutter: (u, v) => 0.006 * nf * Math.sin(Math.PI * u) * v, normalHint: [1, 0, 0] });

  // Fighting top
  if (n >= 3) {
    const tY = mastHeight - 0.12 * nf * 0.5 - 0.05;
    const r = 0.07 + 0.025 * nf;
    b.cylinder([mastX, tY, 0], [mastX, tY + 0.09 * rs * 0.6, 0], r, r * 1.08, Surface(heraldRed, { roughness: 0.55, kind: Mat.wood }), 12, false);
    b.cylinder([mastX, tY - 0.005, 0], [mastX, tY + 0.004, 0], r * 1.02, null, deckSurf, 12);
    if (n === 4) spots.push([mastX + 0.03, tY + 0.004, 0.02, 0]);
  }

  // Bowsprit
  const bowTop = [xAt(0.97), topY(0.97) + (foreFloor != null ? foreFloor - topY(0.97) : 0) * 0.3, 0];
  const bowspritTip = add(bowTop, [0.24 * L * 0.5 + 0.12, 0.10 + 0.04 * nf, 0]);
  if (n >= 2) b.cylinder(sub(bowTop, [0.1, 0.03, 0]), bowspritTip, 0.012 * rs, 0.007 * rs, oakS, 6);

  // ---------------------------------------------------------------- rigging
  const rope = Surface(hemp, { roughness: 0.9 });
  const rr = 0.0035 + 0.001 * nf;
  const head = sub(mastTop, [0, 0.06, 0]);
  for (const side of [1, -1]) {
    for (let k = 0; k < (n === 1 ? 2 : 3); k++) {
      const t = mastT - 0.05 - 0.05 * k;
      const anchor = [xAt(t), topY(t), side * section(t, 1)[0]];
      b.line(head, anchor, rr, rope);
    }
    const tip = [yardX, yardY, side * yardHalf];
    b.line(mastTop, tip, rr * 0.8, rope);
    const braceTo = [xAt(0.04), (aftFloor ?? topY(0.04)) + 0.05, side * halfW(0.12)];
    b.line(tip, braceTo, rr * 0.8, rope);
    const clew = [yardX + 0.01, sailBottom, side * sailWidth * 0.47];
    b.line(clew, [xAt(mastT - 0.14), topY(mastT - 0.14), side * section(mastT - 0.14, 1)[0]], rr * 0.7, rope);
  }
  b.line(head, n >= 2 ? bowspritTip : [bowX + 0.03, topY(1), 0], rr, rope);
  b.line(head, [sternX, (aftFloor ?? topY(0)) + 0.06, 0], rr, rope);

  // ---------------------------------------------------------------- flags
  const pennantLen = 0.25 + 0.15 * nf;
  b.surface(14, 1, Surface(heraldRed, { roughness: 0.8, kind: Mat.cloth }), (u, v) => {
    const w = 0.035 * rs * (1 - u * 0.85);
    return add(mastTop, [-u * pennantLen, 0.03 - (v - 0.5) * w - 0.04 * u * u, 0]);
  }, { twoSided: true, flutter: (u) => 0.03 * u * rs, normalHint: [0, 0, 1] });
  if (n >= 2) {
    const staffBase = [sternX + 0.02, aftFloor ?? topY(0), 0];
    const staffTop = add(staffBase, [-0.03, 0.22 + 0.08 * nf, 0]);
    b.line(staffBase, staffTop, 0.006 * rs, postSurf);
    const fw = 0.16 + 0.05 * nf, fh = fw * 0.62;
    b.surface(8, 4, Surface([0.88, 0.86, 0.8], { roughness: 0.8, kind: Mat.cloth, emblem: true }),
      (u, v) => add(staffTop, [-u * fw, -v * fh, 0.01 * Math.sin(u * 3)]),
      { twoSided: true, flutter: (u) => 0.02 * u * rs, normalHint: [0, 0, 1] });
    b.cylinder(add(staffBase, [-0.05, 0.02, 0]), add(staffBase, [-0.05, 0.07, 0]), 0.015 * rs, null,
      Surface.emissive([1.0, 0.62, 0.28], 3.0), 6);
  }

  // ---------------------------------------------------------------- deck props & crew
  const barrel = Surface([0.30, 0.2, 0.11], { roughness: 0.7, kind: Mat.wood });
  if (n >= 2) {
    for (let k = 0; k < n - 1; k++) {
      const t = mastT - 0.12 - 0.07 * k;
      const z = (k % 2 === 0 ? 1 : -1) * halfW(t) * 0.45;
      const p = [xAt(t), deckY(t), z];
      b.cylinder(p, add(p, [0, 0.07 * rs * 0.7, 0]), 0.03 * rs * 0.7, null, barrel, 8);
    }
  } else {
    const oarS = Surface(oak, { roughness: 0.7, kind: Mat.wood });
    for (const side of [1, -1]) {
      for (let k = 0; k < 3; k++) {
        const t = 0.3 + 0.18 * k;
        const lock = [xAt(t), topY(t), side * section(t, 1)[0]];
        const blade = add(lock, [-0.08, -topY(t) - 0.02, side * 0.32]);
        b.line(add(lock, [0.02, 0.03, -side * 0.08]), blade, 0.006, oarS);
        b.box(blade, [0.05, 0.004, 0.025], oarS);
      }
    }
  }

  const deckSpot = (t, zFrac, yaw) => spots.push([xAt(t), deckY(t), halfW(t) * zFrac, yaw]);
  switch (n) {
    case 1: deckSpot(0.28, 0.0, 0); deckSpot(0.7, 0.2, 0.4); break;
    case 2: deckSpot(0.72, 0.35, 0.2); deckSpot(0.8, -0.3, -0.3); break;
    case 3: deckSpot(0.38, 0.4, 1.2); deckSpot(0.45, -0.4, -1.2); deckSpot(0.68, 0.0, 0); break;
    default:
      deckSpot(0.36, 0.45, 1.4); deckSpot(0.42, -0.45, -1.4); deckSpot(0.66, 0.4, 0.6); deckSpot(0.7, -0.35, -0.6);
  }
  if (aftFloor != null) {
    const t0 = 0.04, t1 = n >= 4 ? 0.24 : 0.2;
    const count = n >= 4 ? 4 : 3;
    for (let k = 0; k < count; k++) {
      const t = t0 + ((t1 - t0) * k) / Math.max(count - 1, 1);
      const z = (k % 2 === 0 ? 0.5 : -0.5) * halfW(0.14);
      spots.push([xAt(t), aftFloor, z, k % 2 === 0 ? 1.5 : -1.5]);
    }
  }
  if (foreFloor != null) {
    const count = n >= 4 ? 3 : 2;
    for (let k = 0; k < count; k++) {
      const t = 0.86 + (0.1 * k) / Math.max(count - 1, 1);
      const z = (k % 2 === 0 ? 0.35 : -0.35) * halfW(0.86);
      spots.push([xAt(t), foreFloor, z, k % 2 === 0 ? 0.5 : -0.5]);
    }
  }

  return {
    size: n,
    mesh: b.build(),
    soldierSpots: spots.map((s) => [s[0] * S, s[1] * S, s[2] * S, s[3]]),
    length: L * S,
    beam: B * S,
    mastTop: scale(mastTop, S),
  };
}
