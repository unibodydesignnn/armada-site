// oldWorld.js — port of OldWorldTheme.swift: a 14th-century English look for the interface, all
// drawn in code: parchment (procedural texture, deckled edges), rolled scrolls, wax seals, brass
// medallions, iron-bound oak planks, heraldic shields, a compass rose and ink ship marks.

import { SeededRandom } from '../math.js';

export const Old = {
  parchment: 'rgb(232,214,173)',
  parchmentDark: 'rgb(194,166,115)',
  ink: 'rgb(56,33,18)',
  inkFaded: 'rgba(56,33,18,0.45)',
  oxblood: 'rgb(128,18,13)',
  waxLight: 'rgb(184,33,23)',
  gold: 'rgb(204,158,69)',
  goldDark: 'rgb(122,87,31)',
  oak: 'rgb(84,54,28)',
  oakDark: 'rgb(46,28,15)',
  iron: 'rgb(43,43,46)',
};

export function roman(n) {
  if (!(n > 0)) return '—';
  const table = [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let v = n, s = '';
  for (const [value, sym] of table) while (v >= value) { s += sym; v -= value; }
  return s;
}

/** Procedural parchment: mottled fibres, foxing spots, darkened edges (as a data URL). */
export function parchmentImage() {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 512;
  const c = cv.getContext('2d');
  c.fillStyle = 'rgb(232,214,173)';
  c.fillRect(0, 0, 512, 512);
  const rng = new SeededRandom(1381);
  for (let i = 0; i < 420; i++) {
    const r = rng.float(8, 70);
    const x = rng.float(0, 512), y = rng.float(0, 512);
    const dark = rng.float(0, 1) < 0.5;
    const alpha = rng.float(0.015, 0.06);
    c.fillStyle = dark ? `rgba(140,102,51,${alpha})` : `rgba(255,247,219,${alpha})`;
    c.beginPath();
    c.ellipse(x, y, r, r * 0.7, 0, 0, Math.PI * 2);
    c.fill();
  }
  for (let i = 0; i < 260; i++) {
    const x = rng.float(0, 512), y = rng.float(0, 512);
    const len = rng.float(6, 30), ang = rng.float(-0.4, 0.4);
    c.strokeStyle = `rgba(115,82,41,${rng.float(0.04, 0.12)})`;
    c.lineWidth = 0.6;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    c.stroke();
  }
  for (let i = 0; i < 14; i++) {
    const r = rng.float(1.5, 5);
    const x = rng.float(0, 512), y = rng.float(0, 512);
    c.fillStyle = 'rgba(128,77,31,0.18)';
    c.beginPath();
    c.ellipse(x + r / 2, y + r / 2, r / 2, r / 2, 0, 0, Math.PI * 2);
    c.fill();
  }
  return cv.toDataURL('image/png');
}

/** Torn, irregular rectangle edges as a CSS clip-path polygon for an element of size w×h. */
export function deckledPolygon(w, h, seed = 7, roughness = 2.5) {
  const rng = new SeededRandom(seed);
  const j = () => rng.float(-1, 1) * roughness;
  const pts = [];
  const step = 9;
  pts.push([j(), j()]);
  let x = 0;
  while (x < w) { x = Math.min(x + step, w); pts.push([x, j()]); }
  let y = 0;
  while (y < h) { y = Math.min(y + step, h); pts.push([w + j(), y]); }
  x = w;
  while (x > 0) { x = Math.max(x - step, 0); pts.push([x, h + j()]); }
  y = h;
  while (y > 0) { y = Math.max(y - step, 0); pts.push([j(), y]); }
  return `polygon(${pts.map(([a, b]) => `${a.toFixed(1)}px ${b.toFixed(1)}px`).join(',')})`;
}

/** Wax blob: a circle with a lumpy rim (SVG path in a 0…size box). */
export function waxPath(size, lumps = 11, amount = 0.06) {
  const c = size / 2, r = size / 2;
  const n = 72;
  let d = '';
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 2 * Math.PI;
    const rr = r * (1 - amount + amount * (0.6 * Math.sin(a * lumps) + 0.4 * Math.sin(a * (Math.floor(lumps / 2) + 3) + 1.3)));
    d += `${i === 0 ? 'M' : 'L'}${(c + Math.cos(a) * rr).toFixed(2)},${(c + Math.sin(a) * rr).toFixed(2)}`;
  }
  return d + 'Z';
}

let gradId = 0;
export function waxSVG(size, lumps = 11, amount = 0.06, colours = [Old.waxLight, Old.oxblood, 'rgb(77,8,5)'], extra = '') {
  const id = `wx${gradId++}`;
  const stops = colours.map((c, i) => `<stop offset="${(i / (colours.length - 1)).toFixed(2)}" stop-color="${c}"/>`).join('');
  return `<svg class="wax" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <defs><radialGradient id="${id}" cx="0.4" cy="0.35" r="0.65">${stops}</radialGradient></defs>
    <path d="${waxPath(size, lumps, amount)}" fill="url(#${id})"/>${extra}</svg>`;
}

/** Heater shield outline (SVG path in w×h). */
export function heaterPath(w, h) {
  return `M0,0 L${w},0 L${w},${h * 0.42} Q${w},${h * 0.85} ${w / 2},${h} Q0,${h * 0.85} 0,${h * 0.42} Z`;
}

/** Ink pictogram of a cog: hull, mast and square sail. */
export function shipMarkSVG(length, w, h, colour, struck) {
  const hullTop = h * 0.62;
  let d = `M0,${hullTop} L${w},${hullTop} Q${w - w * 0.02},${h} ${w - w * 0.18},${h} L${w * 0.18},${h} Q${w * 0.02},${h} 0,${hullTop} Z`;
  const rect = (x, y, rw, rh) => `M${x},${y} h${rw} v${rh} h${-rw} Z`;
  if (length >= 2) d += rect(w * 0.02, hullTop - h * 0.14, w * 0.2, h * 0.14);
  if (length >= 3) d += rect(w - w * 0.2, hullTop - h * 0.14, w * 0.18, h * 0.14);
  d += rect(w / 2 - 0.6, 0, 1.2, hullTop);
  d += rect(w / 2 - w * 0.2, h * 0.08, w * 0.4, h * 0.38);
  const strike = struck ? `<line x1="0" y1="${h * 0.75}" x2="${w}" y2="${h * 0.3}" stroke="${Old.oxblood}" stroke-width="1.4"/>` : '';
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="overflow:visible"><path d="${d}" fill="${colour}"/>${strike}</svg>`;
}

/** A ship's anchor: ring, stock, shank and curved arms with flukes. */
export function anchorSVG(w, h, colour) {
  const cx = w / 2, lw = w * 0.11;
  const flukes = [-1, 1].map((s) => {
    const tx = cx + s * (w * 0.42), ty = h * 0.56;
    return `M${tx},${ty} L${tx - s * w * 0.04},${ty + h * 0.2} L${tx - s * w * 0.18},${ty + h * 0.1} Z`;
  }).join('');
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="overflow:visible">
    <g fill="${colour}">
      <circle cx="${cx}" cy="${w * 0.13}" r="${w * 0.13}" fill="none" stroke="${colour}" stroke-width="${lw * 0.8}"/>
      <rect x="${cx - w * 0.3}" y="${h * 0.27}" width="${w * 0.6}" height="${lw}"/>
      <rect x="${cx - lw / 2}" y="${h * 0.22}" width="${lw}" height="${h * 0.7}"/>
      <path d="${flukes}"/>
    </g>
    <path d="M${w * 0.08},${h * 0.6} Q${cx},${h + h * 0.28} ${w - w * 0.08},${h * 0.6}" fill="none" stroke="${colour}" stroke-width="${lw}" stroke-linecap="round"/>
  </svg>`;
}

/** Compass rose with a needle pointing where the wind blows. */
export function compassSVG(wind, size = 38, rotate = 0) {
  const c = size / 2, r = size / 2;
  let rays = '';
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    const len = k % 2 === 0 ? r * 0.92 : r * 0.55;
    const p = (ang, l) => `${(c + Math.sin(ang) * l).toFixed(2)},${(c - Math.cos(ang) * l).toFixed(2)}`;
    rays += `<path d="M${c},${c} L${p(a - 0.18, len * 0.3)} L${p(a, len)} L${p(a + 0.18, len * 0.3)} Z" fill="${k % 2 === 0 ? 'rgba(56,33,18,0.75)' : Old.inkFaded}"/>`;
  }
  const arrow = wind.strength > 0
    ? `<g transform="rotate(${wind.arrowDegrees} ${c} ${c})"><path d="M${c},${c - 9} L${c + 5},${c - 2} L${c + 2},${c - 2} L${c + 2},${c + 8} L${c - 2},${c + 8} L${c - 2},${c - 2} L${c - 5},${c - 2} Z" fill="${Old.oxblood}"/></g>`
    : '';
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="transform:rotate(${rotate}deg)">
    <circle cx="${c}" cy="${c}" r="${r - 1}" fill="none" stroke="rgba(56,33,18,0.7)" stroke-width="1"/>${rays}${arrow}
    <text x="${c}" y="${c - 13}" text-anchor="middle" font-size="8" font-weight="900" fill="${Old.ink}" font-family="'Hoefler Text', Baskerville, Georgia, serif">N</text></svg>`;
}

// ---------------------------------------------------------------------------------------------
// Icons (stand-ins for the SF Symbols used by the iOS HUD)
// ---------------------------------------------------------------------------------------------
const P = (d, extra = '') => `<path d="${d}" ${extra}/>`;
export const ICONS = {
  scope: `<circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="12" cy="12" r="1.8"/>${P('M12 1v6M12 17v6M1 12h6M17 12h6', 'stroke="currentColor" stroke-width="2.2"')}`,
  broadside: `<rect x="2" y="6" width="6" height="12" rx="1"/><rect x="9" y="6" width="6" height="12" rx="1"/><rect x="16" y="6" width="6" height="12" rx="1"/>`,
  fireArrows: P('M12 2c1 4 6 6 6 12a6 6 0 0 1-12 0c0-3 2-5 3-7 0 3 1 4 2 5 1-3 0-7 1-10z'),
  scout: `<circle cx="6.5" cy="15" r="4.5"/><circle cx="17.5" cy="15" r="4.5"/><rect x="4" y="5" width="5" height="8" rx="1.5"/><rect x="15" y="5" width="5" height="8" rx="1.5"/><rect x="9" y="11" width="6" height="3"/>`,
  sail: P('M12 2v15M12 3c4 3 6 7 6 12h-6zM11 6c-2 3-4 6-5 9h5zM3 18h18l-3 4H6z'),
  douse: P('M12 2c3 5 7 9 7 13a7 7 0 0 1-14 0c0-4 4-8 7-13z'),
  dice: `<rect x="3" y="3" width="18" height="18" rx="4"/><g fill="var(--wax-ink)"><circle cx="8" cy="8" r="1.7"/><circle cx="16" cy="8" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="8" cy="16" r="1.7"/><circle cx="16" cy="16" r="1.7"/></g>`,
  flag: P('M5 2h2v20H5zM8 3c3-1 5 1 8 0s4-1 5 0v10c-1-1-2-1-5 0s-5-1-8 0z'),
  flags: P('M4 3h2v18H4zM7 4c2-1 4 1 6 0v7c-2 1-4-1-6 0zM18 3h2v18h-2zM17 4c-2-1-4 1-6 0v7c2 1 4-1 6 0z'),
  house: P('M12 3l10 9h-3v9h-5v-6h-4v6H5v-9H2z'),
  speaker: P('M3 9h4l5-4v14l-5-4H3zM15 8c2 2 2 6 0 8M18 5c4 4 4 10 0 14', 'stroke="currentColor" stroke-width="1.8" fill="currentColor" stroke-linecap="round"'),
  music: P('M9 18a3 3 0 1 1-2-2.8V4l12-2v12a3 3 0 1 1-2-2.8V5.5L9 7z'),
  hand: P('M9 11V4a1.5 1.5 0 0 1 3 0v6h1V6a1.5 1.5 0 0 1 3 0v5h1V8a1.5 1.5 0 0 1 3 0v7c0 4-3 7-7 7h-1c-3 0-5-2-6-4l-3-5a1.5 1.5 0 0 1 2.5-1.5L9 15z'),
  athwart: P('M2 12l5-5v3h10V7l5 5-5 5v-3H7v3z'),
  foreAft: P('M12 2l5 5h-3v10h3l-5 5-5-5h3V7H7z'),
  warn: P('M12 2l11 19H1zM11 9h2v6h-2zM11 17h2v2h-2z'),
  xmark: P('M5 5l14 14M19 5L5 19', 'stroke="currentColor" stroke-width="3" fill="none" stroke-linecap="round"'),
  check: P('M3 13l6 6L21 5', 'stroke="currentColor" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round"'),
};
export const icon = (name, size = 18) => `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor">${ICONS[name] ?? ''}</svg>`;
