// seaMenu.js — port of SeaMenu.swift and TitleIslands.swift.
//
// The title menu lives in the world: its words float on the open sea, riding the swell, and are
// chosen by touching the water where they lie. Words are rasterised once into small glyph
// textures (ink in R, a soft halo in G, CPU-built mip chain) and drawn by the sea-label shaders
// on a strip of water-displaced quads. The title is an archipelago: each letter of ARMADA is a
// small island raised from a blurred glyph mask, ringed by surf.

import * as THREE from '../../vendor/three.module.js';
import { SeededRandom, Noise, smoothstep, lerp, clamp, mix3, normalize, translation, dot2 } from '../math.js';
import { MeshBuilder, Surface, Mat } from '../world/meshBuilder.js';
import { tree } from '../world/town.js';
import { GridLayout, Board } from '../game/model.js';

// Hoefler Text ships with macOS / iOS; these serif fallbacks keep the old-world look elsewhere.
export const SERIF = "'Hoefler Text', 'Baskerville', 'Palatino Linotype', 'Book Antiqua', Palatino, Georgia, serif";
const HEAVY_SANS = "'Avenir Next', 'Avenir', 'Arial Black', 'Helvetica Neue', Arial, sans-serif";

// ---------------------------------------------------------------------------------------------
// LabelRasterizer
// ---------------------------------------------------------------------------------------------

function round64(v) { return Math.max(64, Math.floor((Math.ceil(v) + 63) / 64) * 64); }

/** RGBA8 texture (ink in R, halo in G) with a box-filtered mip chain. */
export function uploadGlyphs(pixels, w, h) {
  const mipmaps = [{ data: pixels, width: w, height: h }];
  let level = pixels, lw = w, lh = h;
  while (lw > 1 || lh > 1) {
    const nw = Math.max(lw >> 1, 1), nh = Math.max(lh >> 1, 1);
    const next = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        for (let c = 0; c < 2; c++) {
          let sum = 0;
          for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
            const sx = Math.min(x * 2 + dx, lw - 1), sy = Math.min(y * 2 + dy, lh - 1);
            sum += level[(sy * lw + sx) * 4 + c];
          }
          next[(y * nw + x) * 4 + c] = Math.floor(sum / 4);
        }
        next[(y * nw + x) * 4 + 3] = 255;
      }
    }
    mipmaps.push({ data: next, width: nw, height: nh });
    level = next; lw = nw; lh = nh;
  }
  const tex = new THREE.DataTexture(pixels, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.mipmaps = mipmaps;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

function rasterizeLabel(text, style) {
  let px, font;
  if (style === 'title') { px = 150; font = `900 ${px}px ${SERIF}`; }
  else if (style === 'item') { px = 96; font = `900 ${px}px ${SERIF}`; }
  else { px = 72; font = `italic 900 ${px}px ${SERIF}`; }
  const kern = px * (style === 'caption' ? 0.07 : 0.09);
  const strokeWidth = px * (style === 'caption' ? 0.05 : 0.09);   // NSAttributedString stroke −5 / −9 (% of size)
  const probe = document.createElement('canvas').getContext('2d');
  probe.font = font;
  if ('letterSpacing' in probe) probe.letterSpacing = `${kern}px`;
  const metrics = probe.measureText(text);
  const width = metrics.width + ('letterSpacing' in probe ? 0 : kern * text.length);
  const height = px * 1.25;  // UIKit line height for these faces
  const pad = px * 0.35;
  const w = round64(width + pad * 2);
  const h = round64(height + pad * 2);

  const draw = (blur) => {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.font = font;
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${kern}px`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#fff';
    ctx.lineJoin = 'round';
    ctx.lineWidth = strokeWidth;
    const x = (w - width) / 2, y = h / 2 + px * 0.05;
    const paint = () => { ctx.strokeText(text, x, y); ctx.fillText(text, x, y); };
    if (blur > 0) {
      ctx.shadowColor = '#fff';
      ctx.shadowBlur = blur;
      paint();
    }
    paint();
    return ctx.getImageData(0, 0, w, h).data;
  };
  const ink = draw(0);
  const halo = draw(px * 0.22);
  const level = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    level[i * 4] = ink[i * 4];
    level[i * 4 + 1] = halo[i * 4];
    level[i * 4 + 3] = 255;
  }
  return { texture: uploadGlyphs(level, w, h), aspect: w / h };
}

// ---------------------------------------------------------------------------------------------
// TitleIslands
// ---------------------------------------------------------------------------------------------

function blur(src, w, h, r, passes) {
  let a = Float32Array.from(src);
  const tmp = new Float32Array(src.length);
  const norm = 1 / (2 * r + 1);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) {
      let acc = 0;
      for (let x = -r; x <= r; x++) acc += a[y * w + Math.min(Math.max(x, 0), w - 1)];
      for (let x = 0; x < w; x++) {
        tmp[y * w + x] = acc * norm;
        acc += a[y * w + Math.min(x + r + 1, w - 1)] - a[y * w + Math.max(x - r, 0)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let y = -r; y <= r; y++) acc += tmp[Math.min(Math.max(y, 0), h - 1) * w + x];
      for (let y = 0; y < h; y++) {
        a[y * w + x] = acc * norm;
        acc += tmp[Math.min(y + r + 1, h - 1) * w + x] - tmp[Math.max(y - r, 0) * w + x];
      }
    }
  }
  return a;
}

function islandColor(p, y, slope) {
  const wetSand = [0.50, 0.45, 0.33];
  const sand = [0.80, 0.72, 0.52];
  const gk = 0.85 + 0.3 * Noise.fbm(p[0] * 0.7, p[1] * 0.7, 2);
  const grass = [0.30 * gk, 0.42 * gk, 0.16 * gk];
  const rock = [0.42, 0.40, 0.37];
  let c = mix3(wetSand, sand, smoothstep(-0.15, 0.05, y));
  c = mix3(c, grass, smoothstep(0.14, 0.3, y));
  return mix3(c, rock, smoothstep(0.6, 0.85, slope) * smoothstep(0.05, 0.2, y));
}

export function buildTitleIslands(text, halfDepth) {
  const px = 200;
  const font = `900 ${px}px ${HEAVY_SANS}`;
  const probe = document.createElement('canvas').getContext('2d');
  probe.font = font;
  const kern = px * 0.16;
  if ('letterSpacing' in probe) probe.letterSpacing = `${kern}px`;
  const textW = probe.measureText(text).width + ('letterSpacing' in probe ? 0 : kern * text.length);
  const textH = px * 1.366;
  const pad = px * 0.3;
  const w = round64(textW + pad * 2);
  const h = round64(textH * 0.82 + pad * 2);
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  ctx.font = font;
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${kern}px`;
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'alphabetic';
  // Centre the capitals rather than the line box.
  const capH = px * 0.7;
  ctx.fillText(text, (w - textW) / 2, h / 2 + capH / 2);
  const img = ctx.getImageData(0, 0, w, h).data;
  const mask = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = img[i * 4] / 255;
  const near = blur(mask, w, h, Math.trunc(px * 0.05), 2);
  const wide = blur(mask, w, h, Math.trunc(px * 0.10), 3);
  const sample = (f, x, y) => f[Math.min(Math.max(Math.trunc(y), 0), h - 1) * w + Math.min(Math.max(Math.trunc(x), 0), w - 1)];

  const halfW = (halfDepth * w) / h;
  const step = 3;
  const cols = Math.trunc(w / step), rows = Math.trunc(h / step);
  const world = (i, j) => [(i / cols - 0.5) * 2 * halfW, (j / rows - 0.5) * 2 * halfDepth];
  const heights = new Float32Array((cols + 1) * (rows + 1));
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) {
      const tx = i * step, ty = j * step;
      const n = sample(near, tx, ty), sw = sample(wide, tx, ty);
      const p = world(i, j);
      const land = smoothstep(0.28, 0.62, n);
      let y = lerp(-1.4, -0.32, smoothstep(0.02, 0.35, sw));
      y += land * (0.42 + 0.22 * n * n);
      y += (Noise.fbm(p[0] * 0.9 + 31, p[1] * 0.9, 3) - 0.5) * 0.18 * land;
      heights[j * (cols + 1) + i] = y;
    }
  }
  const hAt = (i, j) => heights[Math.min(Math.max(j, 0), rows) * (cols + 1) + Math.min(Math.max(i, 0), cols)];

  const b = new MeshBuilder();
  const idx = new Int32Array((cols + 1) * (rows + 1));
  const cellX = (2 * halfW) / cols, cellZ = (2 * halfDepth) / rows;
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) {
      const y = hAt(i, j);
      const p = world(i, j);
      const dx = (hAt(i + 1, j) - hAt(i - 1, j)) / (2 * cellX);
      const dz = (hAt(i, j + 1) - hAt(i, j - 1)) / (2 * cellZ);
      const n = normalize([-dx, 1, -dz]);
      idx[j * (cols + 1) + i] = b.vertex([p[0], y, p[1]], n, p,
        Surface(islandColor(p, y, 1 - n[1]), { roughness: 0.92, kind: Mat.terrain }));
    }
  }
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      if (Math.max(Math.max(hAt(i, j), hAt(i + 1, j)), Math.max(hAt(i, j + 1), hAt(i + 1, j + 1))) < -1.35) continue;
      const a = idx[j * (cols + 1) + i];
      b.quad(a, a + 1, a + cols + 2, a + cols + 1);
    }
  }
  const rng = new SeededRandom(1340);
  let planted = 0;
  for (let k = 0; k < 900 && planted < 16; k++) {
    const tx = rng.float(0, w - 1), ty = rng.float(0, h - 1);
    if (!(sample(near, tx, ty) > 0.9)) continue;
    const p = [(tx / w - 0.5) * 2 * halfW, (ty / h - 0.5) * 2 * halfDepth];
    const i = Math.trunc(tx) / step | 0, j = Math.trunc(ty) / step | 0;
    tree(b, [p[0], hAt(i, j) - 0.05, p[1]], rng.float(0.3, 0.48), rng);
    planted += 1;
  }
  const pixels = new Uint8Array(w * h * 4);
  for (let k = 0; k < w * h; k++) {
    const surf = smoothstep(0.04, 0.32, wide[k]) * (1 - smoothstep(0.34, 0.56, near[k]));
    pixels[k * 4 + 1] = Math.trunc(Math.min(surf, 1) * 255);
    pixels[k * 4 + 3] = 255;
  }
  return { mesh: b.build(), foam: uploadGlyphs(pixels, w, h), aspect: w / h };
}

// ---------------------------------------------------------------------------------------------
// SeaMenu
// ---------------------------------------------------------------------------------------------

const across = (item) => (item.turned ? [0, -1] : [1, 0]);
const down = (item) => { const a = across(item); return [-a[1], a[0]]; };
const sameAction = (a, b) => a && b && a.type === b.type && a.mode === b.mode && a.role === b.role;

export class SeaMenu {
  static center = [0, -19.5];
  static depthStretch = 1.15;
  static titleText = 'Armada';
  static titleHeight = 5.4;

  constructor() {
    this.cache = new Map();
    this.page = 'main';
    this.targetPage = 'main';
    this.appear = 0;
    this.visibility = 0;
    this.pressed = null;
    this.mode = 'admiral';
    this.state = () => ({ sound: true, music: true, haptics: true, hitAgain: true, rivalReady: false });
    this.perform = () => {};
    this.onPress = () => {};
    this.titleIslands = buildTitleIslands(SeaMenu.titleText.toUpperCase(), (SeaMenu.titleHeight / 2) * SeaMenu.depthStretch);
    this.items = this.layout('main');
    this.titleZ = this.items[0].z;
    this.titleRise = 0;
  }

  item(text, style, height, action, extra = {}) {
    return { text, style, height, z: extra.z ?? 0, action, dim: extra.dim ?? false, x: extra.x ?? SeaMenu.center[0], turned: extra.turned ?? false };
  }

  layout(page) {
    const s = this.state();
    const onOff = (b) => (b ? 'On' : 'Off');
    const I = (...a) => this.item(...a);
    let list;
    if (page === 'side') return this.sideLayout();
    if (page === 'main') {
      list = [
        I(SeaMenu.titleText, 'title', SeaMenu.titleHeight, null),
        I('Anno Domini MCCCXL', 'caption', 1.5, null),
        I('Set Sail', 'item', 3.6, { type: 'pick', mode: 'admiral' }),
        I('against the Admiral', 'caption', 1.5, { type: 'pick', mode: 'admiral' }),
        I('Quick Match', 'item', 3.4, { type: 'pick', mode: 'quick' }, { dim: !s.rivalReady }),
        I('against a stranger', 'caption', 1.5, { type: 'pick', mode: 'quick' }, { dim: !s.rivalReady }),
        I('Challenge', 'item', 3.2, { type: 'pick', mode: 'rival' }, { dim: !s.rivalReady }),
        I('a rival of thy choosing', 'caption', 1.5, { type: 'pick', mode: 'rival' }, { dim: !s.rivalReady }),
        I('Options', 'item', 3.4, { type: 'options' }),
      ];
    } else {
      list = [
        I('Options', 'title', 4.6, null),
        I(`Sound: ${onOff(s.sound)}`, 'item', 3.0, { type: 'toggleSound' }, { dim: !s.sound }),
        I(`Music: ${onOff(s.music)}`, 'item', 3.0, { type: 'toggleMusic' }, { dim: !s.music }),
        I(`Haptics: ${onOff(s.haptics)}`, 'item', 3.0, { type: 'toggleHaptics' }, { dim: !s.haptics }),
        I(`A Hit Earns Another Shot: ${onOff(s.hitAgain)}`, 'item', 1.9, { type: 'toggleHitAgain' }, { dim: !s.hitAgain }),
        I('Back', 'item', 3.2, { type: 'back' }),
      ];
    }
    const gaps = list.map((it) => (it.style === 'caption' ? 0.05 : 0.5));
    let total = 0;
    list.forEach((it, i) => { total += it.height * SeaMenu.depthStretch + (i > 0 ? gaps[i] : 0); });
    let z = SeaMenu.center[1] - total / 2;
    list.forEach((it, i) => {
      if (i > 0) z += gaps[i];
      it.z = z + (it.height * SeaMenu.depthStretch) / 2;
      z += it.height * SeaMenu.depthStretch;
    });
    return list;
  }

  isTitleIslands(item) { return item.style === 'title' && item.text === SeaMenu.titleText; }

  sideLayout() {
    const against = { admiral: 'against the Admiral', quick: 'against a stranger upon the sea', rival: 'against a rival of thy choosing' }[this.mode];
    const N = Board.size;
    const harbourZ = GridLayout.harbour.minZ + (N * GridLayout.harbour.cell) / 2 - 1.4;
    const offshoreZ = GridLayout.offshore.minZ + (N * GridLayout.offshore.cell) / 2 + 1.4;
    const I = (...a) => this.item(...a);
    const m = this.mode;
    const list = [
      I('Choose Thy Side', 'title', 3.8, null, { x: -14.0, turned: true }),
      I(against, 'caption', 1.6, null, { x: -10.9, turned: true }),
      I('Defend', 'item', 5.2, { type: 'start', mode: m, role: 'defender' }, { z: harbourZ, x: 13.3, turned: true }),
      I('thy fleet before the harbour', 'caption', 1.7, { type: 'start', mode: m, role: 'defender' }, { z: harbourZ - 2.2, x: 17.6, turned: true }),
      I('Raid', 'item', 5.2, { type: 'start', mode: m, role: 'attacker' }, { z: offshoreZ, x: 13.3, turned: true }),
      I('thy fleet beyond the isle', 'caption', 1.7, { type: 'start', mode: m, role: 'attacker' }, { z: offshoreZ, x: 9.2, turned: true }),
    ];
    if (m !== 'admiral') list.push(I('Either Side', 'item', 3.0, { type: 'start', mode: m, role: null }, { x: 13.3, turned: true }));
    list.push(I('Back', 'item', 3.0, { type: 'back' }, { x: m === 'admiral' ? 13.3 : 16.6, turned: true }));
    return list;
  }

  get sideView() { return this.targetPage === 'side'; }

  glyphs(item) {
    if (this.isTitleIslands(item)) return { texture: this.titleIslands.foam, aspect: this.titleIslands.aspect };
    const k = `${item.style}|${item.text}`;
    let hit = this.cache.get(k);
    if (!hit) { hit = rasterizeLabel(item.text, item.style); this.cache.set(k, hit); }
    return hit;
  }

  show(page) { this.targetPage = page; }

  /** Touch on the sea at world xz; returns true if a word was struck. */
  tap(w) {
    if (!(this.visibility > 0.9) || this.pressed || this.page !== this.targetPage || !(this.appear > 0.8)) return false;
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (!item.action) continue;
      const { aspect } = this.glyphs(item);
      const halfD = (item.height / 2) * SeaMenu.depthStretch;
      const d = [w[0] - item.x, w[1] - item.z];
      if (Math.abs(dot2(d, across(item))) <= halfD * aspect + 0.4 && Math.abs(dot2(d, down(item))) <= halfD + 0.35) {
        this.pressed = { index: i, t: 0 };
        this.onPress([item.x, 0, item.z]);
        return true;
      }
    }
    if (this.page === 'side' && Math.abs(w[0]) < 18 && Math.abs(w[1]) > 4) {
      const want = w[1] > 0 ? 'defender' : 'attacker';
      const i = this.items.findIndex((it) => it.action && it.action.type === 'start' && it.action.mode === this.mode && it.action.role === want);
      if (i >= 0) {
        this.pressed = { index: i, t: 0 };
        this.onPress([w[0], 0, w[1]]);
        return true;
      }
    }
    return false;
  }

  /** Where to draw the title islands this frame (null while fully sunk). */
  get titleTransform() {
    if (!(this.titleRise > 0.001)) return null;
    const e = this.titleRise * this.titleRise * (3 - 2 * this.titleRise);
    return translation([SeaMenu.center[0], -(1 - e) * 2.6, this.titleZ]);
  }

  update(dt, active) {
    this.visibility = clamp(this.visibility + (active ? dt * 1.2 : -dt * 2.5), 0, 1);
    const showTitle = active && this.page === 'main' && this.targetPage === 'main';
    this.titleRise = clamp(this.titleRise + (showTitle ? dt * 0.55 : -dt * 1.1), 0, 1);
    if (!active) {
      this.appear = Math.max(this.appear - dt * 2, 0);
      this.pressed = null;
      if (this.appear === 0) { this.page = 'main'; this.targetPage = 'main'; this.items = this.layout('main'); }
      return;
    }
    if (this.pressed) {
      this.pressed.t += dt / 0.45;
      if (this.pressed.t >= 1) {
        const action = this.items[this.pressed.index].action;
        this.pressed = null;
        if (action && action.type === 'pick') {
          this.mode = action.mode;
          this.show('side');
        } else if (action) {
          this.perform(action);
        }
      }
    }
    if (this.page !== this.targetPage) {
      this.appear = Math.max(Math.min(this.appear, 1) - dt * 3, 0);
      if (this.appear === 0) {
        this.page = this.targetPage;
        this.items = this.layout(this.page);
      }
    } else {
      this.appear = Math.min(this.appear + dt * 1.4, 1 + this.items.length * 0.12);
      const fresh = this.layout(this.page);
      this.items.forEach((it, i) => { if (i < fresh.length) { it.text = fresh[i].text; it.dim = fresh[i].dim; } });
    }
  }

  /** Labels to draw this frame: { texture, rect[4], style[4], axis[4] }. */
  labels() {
    if (!(this.visibility > 0.001 || this.appear > 0)) return [];
    const staggered = this.page === this.targetPage;
    return this.items.map((item, i) => {
      const { texture, aspect } = this.glyphs(item);
      const a = staggered ? clamp(this.appear - i * 0.12, 0, 1) : clamp(this.appear, 0, 1);
      const eased = a * a * (3 - 2 * a);
      let press = 0;
      if (this.pressed) {
        const partner = sameAction(this.items[this.pressed.index].action, item.action);
        if (partner) press = Math.sin(Math.PI * Math.min(this.pressed.t * 1.3, 1));
      }
      const halfD = (item.height / 2) * SeaMenu.depthStretch;
      const ax = across(item);
      if (this.isTitleIslands(item)) {
        const e = this.titleRise * this.titleRise * (3 - 2 * this.titleRise);
        return { texture, rect: [SeaMenu.center[0], item.z, halfD * aspect, halfD], style: [e, 0, 0, 2], axis: [1, 0, 0, 0] };
      }
      return {
        texture,
        rect: [item.x, item.z, halfD * aspect, halfD],
        style: [eased * this.visibility, press, item.dim ? 1 : 0, item.style === 'title' ? 1 : 0],
        axis: [ax[0], ax[1], 0, 0],
      };
    });
  }
}
