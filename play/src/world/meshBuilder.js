// meshBuilder.js — port of MeshBuilder.swift. Procedural geometry toolkit used to author ships,
// figures, buildings and props in code. Triangles are oriented automatically from their vertex
// normals, so primitives only need correct normals – never hand-checked winding.
//
// Vertex layout (matches MeshVertex): position xyz, normal xyz + material kind,
// uv xy + flutter + emblem, color rgb + roughness (emissive: intensity).

import {
  identity, mul, transformPoint, transformDir, add, sub, scale, cross, dot, normalize, length, absv,
  translation, rotationY, mulv, divv,
} from '../math.js';

export const Mat = {
  standard: 0, terrain: 1, wood: 2, cloth: 3, stone: 4, roof: 5, emissive: 7, metal: 8,
  foliage: 10, tinted: 12, foam: 14,
};

/** Per-vertex surface description (Surface in Swift). */
export function Surface(color, { roughness = 0.8, kind = Mat.standard, flutter = 0, emblem = false } = {}) {
  return { color, roughness, kind, flutter, emblem };
}
Surface.emissive = (color, intensity) => Surface(color, { roughness: intensity, kind: Mat.emissive });

export const Faces = { posX: 1, negX: 2, posY: 4, negY: 8, posZ: 16, negZ: 32, all: 63, noBottom: 63 & ~8 };

const BOX_SPECS = [
  [Faces.posX, [1, 0, 0], [0, 0, -1], [0, 1, 0]],
  [Faces.negX, [-1, 0, 0], [0, 0, 1], [0, 1, 0]],
  [Faces.posY, [0, 1, 0], [1, 0, 0], [0, 0, -1]],
  [Faces.negY, [0, -1, 0], [1, 0, 0], [0, 0, 1]],
  [Faces.posZ, [0, 0, 1], [1, 0, 0], [0, 1, 0]],
  [Faces.negZ, [0, 0, -1], [-1, 0, 0], [0, 1, 0]],
];

export class MeshBuilder {
  constructor() {
    this.P = [];
    this.N = [];
    this.UV = [];
    this.C = [];
    this.I = [];
    this.stack = [identity()];
  }

  get isEmpty() { return this.I.length === 0; }
  get current() { return this.stack[this.stack.length - 1]; }
  get vertexCount() { return this.P.length / 3; }

  push(m) { this.stack.push(mul(this.current, m)); }
  pop() { this.stack.pop(); }

  // MARK: Low level

  vertex(p, n, uv, s, flutter) {
    const m = this.current;
    const wp = transformPoint(m, p);
    let wn = transformDir(m, n);
    const len = length(wn);
    wn = len > 1e-8 ? [wn[0] / len, wn[1] / len, wn[2] / len] : [0, 1, 0];
    this.P.push(wp[0], wp[1], wp[2]);
    this.N.push(wn[0], wn[1], wn[2], s.kind);
    this.UV.push(uv[0], uv[1], flutter ?? s.flutter, s.emblem ? 1 : 0);
    this.C.push(s.color[0], s.color[1], s.color[2], s.roughness);
    return this.P.length / 3 - 1;
  }

  /** Adds a triangle facing the side its vertex normals point to. */
  tri(a, b, c) {
    const P = this.P, N = this.N;
    const e1x = P[b * 3] - P[a * 3], e1y = P[b * 3 + 1] - P[a * 3 + 1], e1z = P[b * 3 + 2] - P[a * 3 + 2];
    const e2x = P[c * 3] - P[a * 3], e2y = P[c * 3 + 1] - P[a * 3 + 1], e2z = P[c * 3 + 2] - P[a * 3 + 2];
    const gx = e1y * e2z - e1z * e2y, gy = e1z * e2x - e1x * e2z, gz = e1x * e2y - e1y * e2x;
    const nx = N[a * 4] + N[b * 4] + N[c * 4];
    const ny = N[a * 4 + 1] + N[b * 4 + 1] + N[c * 4 + 1];
    const nz = N[a * 4 + 2] + N[b * 4 + 2] + N[c * 4 + 2];
    if (gx * nx + gy * ny + gz * nz >= 0) this.I.push(a, b, c);
    else this.I.push(a, c, b);
  }

  quad(a, b, c, d) {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }

  // MARK: Flat primitives

  /** Planar quad (corners in order around the perimeter) facing `outward`. */
  flatQuad(p0, p1, p2, p3, outward, s, unitUV = false) {
    let n = normalize(cross(sub(p1, p0), sub(p3, p0)));
    if (dot(n, outward) < 0) n = [-n[0], -n[1], -n[2]];
    const u1 = unitUV ? 1 : length(sub(p1, p0));
    const v1 = unitUV ? 1 : length(sub(p3, p0));
    const a = this.vertex(p0, n, [0, 0], s);
    const b = this.vertex(p1, n, [u1, 0], s);
    const c = this.vertex(p2, n, [u1, v1], s);
    const d = this.vertex(p3, n, [0, v1], s);
    this.quad(a, b, c, d);
  }

  flatTri(p0, p1, p2, outward, s) {
    let n = normalize(cross(sub(p1, p0), sub(p2, p0)));
    if (dot(n, outward) < 0) n = [-n[0], -n[1], -n[2]];
    const a = this.vertex(p0, n, [0, 0], s);
    const b = this.vertex(p1, n, [length(sub(p1, p0)), 0], s);
    const c = this.vertex(p2, n, [0, length(sub(p2, p0))], s);
    this.tri(a, b, c);
  }

  /** Axis-aligned (in the current transform) box. UVs are in local units. */
  box(c, size, s, faces = Faces.all) {
    const h = scale(size, 0.5);
    for (const [face, n, u, v] of BOX_SPECS) {
      if (!(faces & face)) continue;
      const hn = dot(absv(n), h), hu = dot(absv(u), h), hv = dot(absv(v), h);
      const fc = add(c, scale(n, hn));
      const a = this.vertex(sub(sub(fc, scale(u, hu)), scale(v, hv)), n, [0, 0], s);
      const b = this.vertex(sub(add(fc, scale(u, hu)), scale(v, hv)), n, [2 * hu, 0], s);
      const d = this.vertex(add(add(fc, scale(u, hu)), scale(v, hv)), n, [2 * hu, 2 * hv], s);
      const e = this.vertex(add(sub(fc, scale(u, hu)), scale(v, hv)), n, [0, 2 * hv], s);
      this.quad(a, b, d, e);
    }
  }

  /** Box spanning two corners. */
  boxMM(lo, hi, s, faces = Faces.all) {
    this.box(scale(add(lo, hi), 0.5), sub(hi, lo), s, faces);
  }

  // MARK: Curved primitives

  static frame(d) {
    const t = Math.abs(d[1]) < 0.95 ? [0, 1, 0] : [1, 0, 0];
    const e1 = normalize(cross(d, t));
    const e2 = cross(d, e1);
    return [e1, e2];
  }

  /** Cylinder / truncated cone between two points. `r1` null = same as r0. */
  cylinder(a, b, r0, r1, s, segments = 8, caps = true) {
    const axis = sub(b, a);
    const len = length(axis);
    if (len <= 1e-6) return;
    const d = scale(axis, 1 / len);
    const rTop = r1 ?? r0;
    const [e1, e2] = MeshBuilder.frame(d);
    const slope = (r0 - rTop) / len;
    const ring0 = [], ring1 = [];
    for (let i = 0; i <= segments; i++) {
      const th = (i / segments) * 2 * Math.PI;
      const dir = add(scale(e1, Math.cos(th)), scale(e2, Math.sin(th)));
      const n = normalize(add(dir, scale(d, slope)));
      const u = (i / segments) * 2 * Math.PI * Math.max(r0, rTop);
      ring0.push(this.vertex(add(a, scale(dir, r0)), n, [u, 0], s));
      ring1.push(this.vertex(add(b, scale(dir, rTop)), n, [u, len], s));
    }
    for (let i = 0; i < segments; i++) this.quad(ring0[i], ring0[i + 1], ring1[i + 1], ring1[i]);
    if (!caps) return;
    for (const [center, r, n] of [[a, r0, scale(d, -1)], [b, rTop, d]]) {
      if (!(r > 1e-5)) continue;
      const c = this.vertex(center, n, [0.5, 0.5], s);
      const ring = [];
      for (let i = 0; i <= segments; i++) {
        const th = (i / segments) * 2 * Math.PI;
        const dir = add(scale(e1, Math.cos(th)), scale(e2, Math.sin(th)));
        ring.push(this.vertex(add(center, scale(dir, r)), n, [0.5 + 0.5 * Math.cos(th), 0.5 + 0.5 * Math.sin(th)], s));
      }
      for (let i = 0; i < segments; i++) this.tri(c, ring[i], ring[i + 1]);
    }
  }

  /** Thin rope / beam between two points. */
  line(a, b, radius, s) {
    this.cylinder(a, b, radius, null, s, 4, false);
  }

  polyline(points, radius, s) {
    if (points.length < 2) return;
    for (let i = 0; i < points.length - 1; i++) this.cylinder(points[i], points[i + 1], radius, null, s, 5, false);
  }

  /** Ellipsoid. */
  sphere(c, r, s, { scale: sc = [1, 1, 1], rings = 8, segments = 10 } = {}) {
    const grid = [];
    for (let i = 0; i <= rings; i++) {
      const phi = (i / rings) * Math.PI;
      const row = [];
      for (let j = 0; j <= segments; j++) {
        const th = (j / segments) * 2 * Math.PI;
        const unit = [Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th)];
        const p = add(c, scale(mulv(unit, sc), r));
        const n = normalize(divv(unit, sc));
        row.push(this.vertex(p, n, [j / segments, i / rings], s));
      }
      grid.push(row);
    }
    for (let i = 0; i < rings; i++) {
      for (let j = 0; j < segments; j++) this.quad(grid[i][j], grid[i][j + 1], grid[i + 1][j + 1], grid[i + 1][j]);
    }
  }

  /**
   * Parametric surface. `position(u, v)` with u, v in [0, 1]. Normals by finite differences.
   * `twoSided` adds a back face (offset slightly) for cloth.
   */
  surface(nu, nv, s, position, { twoSided = false, flutter = null, normalHint = null } = {}) {
    const P = [];
    for (let i = 0; i <= nu; i++) {
      const row = [];
      for (let j = 0; j <= nv; j++) row.push(position(i / nu, j / nv));
      P.push(row);
    }
    const N = [];
    for (let i = 0; i <= nu; i++) {
      const row = [];
      for (let j = 0; j <= nv; j++) {
        const du = sub(P[Math.min(i + 1, nu)][j], P[Math.max(i - 1, 0)][j]);
        const dv = sub(P[i][Math.min(j + 1, nv)], P[i][Math.max(j - 1, 0)]);
        let n = cross(du, dv);
        const l = length(n);
        n = l > 1e-9 ? scale(n, 1 / l) : [0, 1, 0];
        if (normalHint && dot(n, normalHint) < 0) n = scale(n, -1);
        row.push(n);
      }
      N.push(row);
    }
    const sides = twoSided ? [1, -1] : [1];
    for (const side of sides) {
      const idx = [];
      for (let i = 0; i <= nu; i++) {
        const row = [];
        for (let j = 0; j <= nv; j++) {
          const u = i / nu, v = j / nv;
          const n = scale(N[i][j], side);
          const p = add(P[i][j], scale(n, 0.0015));
          row.push(this.vertex(p, n, [u, v], s, flutter ? flutter(u, v) : undefined));
        }
        idx.push(row);
      }
      for (let i = 0; i < nu; i++) {
        for (let j = 0; j < nv; j++) this.quad(idx[i][j], idx[i + 1][j], idx[i + 1][j + 1], idx[i][j + 1]);
      }
    }
  }

  /** Gable roof over an x/z footprint, ridge along x. */
  gableRoof(c, width, depth, height, overhang, s, gableSurface = null) {
    const hw = width * 0.5 + overhang, hd = depth * 0.5 + overhang;
    const ridgeL = [c[0] - hw, c[1] + height, c[2]];
    const ridgeR = [c[0] + hw, c[1] + height, c[2]];
    const fl = [c[0] - hw, c[1] - overhang * 0.6, c[2] + hd];
    const fr = [c[0] + hw, c[1] - overhang * 0.6, c[2] + hd];
    const bl = [c[0] - hw, c[1] - overhang * 0.6, c[2] - hd];
    const br = [c[0] + hw, c[1] - overhang * 0.6, c[2] - hd];
    this.flatQuad(fl, fr, ridgeR, ridgeL, [0, 1, 1], s);
    this.flatQuad(br, bl, ridgeL, ridgeR, [0, 1, -1], s);
    // underside of the eaves
    this.flatQuad(fl, fr, ridgeR, ridgeL, [0, -1, -1], s);
    this.flatQuad(br, bl, ridgeL, ridgeR, [0, -1, 1], s);
    // gable triangles (wall material)
    const g = gableSurface ?? s;
    const gw = width * 0.5, gd = depth * 0.5;
    this.flatTri([c[0] - gw, c[1], c[2] + gd], [c[0] - gw, c[1], c[2] - gd],
      [c[0] - gw, c[1] + height * (gd / hd), c[2]], [-1, 0, 0], g);
    this.flatTri([c[0] + gw, c[1], c[2] - gd], [c[0] + gw, c[1], c[2] + gd],
      [c[0] + gw, c[1] + height * (gd / hd), c[2]], [1, 0, 0], g);
  }

  /** Battlements along a straight top edge from `a` to `b` (both at the wall top). */
  crenellation(a, b, merlon, s) {
    const len = length(sub(b, a));
    if (!(len > merlon[0])) return;
    const dir = scale(sub(b, a), 1 / len);
    const count = Math.max(Math.trunc(len / (merlon[0] * 2)), 1);
    const step = len / count;
    const yaw = Math.atan2(-dir[2], dir[0]);
    for (let i = 0; i < count; i++) {
      const p = add(add(a, scale(dir, step * (i + 0.5))), [0, merlon[1] * 0.5, 0]);
      this.push(mul(translation(p), rotationY(yaw)));
      this.box([0, 0, 0], merlon, s);
      this.pop();
    }
  }

  append(other) {
    const base = this.P.length / 3;
    for (const v of other.P) this.P.push(v);
    for (const v of other.N) this.N.push(v);
    for (const v of other.UV) this.UV.push(v);
    for (const v of other.C) this.C.push(v);
    for (const i of other.I) this.I.push(i + base);
  }

  /** Typed arrays ready for the GPU. */
  build() {
    return {
      position: new Float32Array(this.P),
      normal: new Float32Array(this.N),
      uv: new Float32Array(this.UV),
      color: new Float32Array(this.C),
      index: new Uint32Array(this.I),
    };
  }
}
