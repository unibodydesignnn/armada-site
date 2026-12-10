// model.js — port of BattleModel.swift (pure rules: boards, fleets, shots, abilities' board
// effects, wind and deduction) plus GridLayout from BattleGame.swift.

import { randBool, randInt, randomElement } from '../math.js';

// ---------------------------------------------------------------------------------------------
// Grid coordinates. Cells are {x, y}; sets and maps use a compact integer key.
// ---------------------------------------------------------------------------------------------
export const C = (x, y) => ({ x, y });
export const key = (c) => (c.x + 50) + (c.y + 50) * 1000;
export const unkey = (k) => ({ x: (k % 1000) - 50, y: Math.floor(k / 1000) - 50 });
export const eq = (a, b) => a.x === b.x && a.y === b.y;
export const orthogonal = (c) => [C(c.x + 1, c.y), C(c.x - 1, c.y), C(c.x, c.y + 1), C(c.x, c.y - 1)];
export const diagonal = (c) => [C(c.x + 1, c.y + 1), C(c.x - 1, c.y + 1), C(c.x + 1, c.y - 1), C(c.x - 1, c.y - 1)];
export const around = (c) => [...orthogonal(c), ...diagonal(c)];
export const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

// ---------------------------------------------------------------------------------------------
// Ship classes & abilities
// ---------------------------------------------------------------------------------------------
export const ShipClass = {
  all: [4, 3, 2, 1],
  name: (len) => ({ 4: 'Great cog', 3: 'War cog', 2: 'Cog', 1: 'Balinger' })[len] ?? 'Balinger',
};

export const Abilities = ['fire', 'broadside', 'fireArrows', 'scout', 'sail', 'douse'];
export const Ability = {
  title: { fire: 'Fire', broadside: 'Broadside', fireArrows: 'Fire Arrows', scout: 'Scout', sail: 'Sail', douse: 'Douse' },
  requiredLength: { broadside: 4, fireArrows: 3, scout: 2, sail: 1, fire: null, douse: null },
  cooldown: { broadside: 3, fireArrows: 4, scout: 3, sail: 2, fire: 0, douse: 0 },
  hint: {
    fire: "Choose a mark upon the foe's waters",
    broadside: 'Mark three waters in a line, then give the order',
    fireArrows: 'Setteth alight any ship at or beside the mark',
    scout: 'Scouts report whether sails lie within the square',
    sail: 'Choose a balinger, then where she shall sail',
    douse: 'Spend this turn quenching our fires',
  },
  isAttack: (a) => a === 'fire' || a === 'broadside' || a === 'fireArrows',
};

// ---------------------------------------------------------------------------------------------
// Ship & board
// ---------------------------------------------------------------------------------------------
export function shipCells(origin, length, horizontal) {
  const out = [];
  for (let i = 0; i < length; i++) out.push(horizontal ? C(origin.x + i, origin.y) : C(origin.x, origin.y + i));
  return out;
}

export function makeShip(id, length, cells, horizontal, bowPositive) {
  return { id, length, cells, horizontal, bowPositive, hits: new Set(), burning: false, sunkTime: null, sailFrom: null, sailProgress: 1 };
}
export const isSunk = (s) => s.hits.size >= s.length;
export const reveal = (s) => s.hits.size / s.length;

export class Board {
  static size = 12;
  static fleetLengths = [4, 4, 3, 3, 3, 2, 2, 2, 2, 1, 1, 1, 1, 1];
  static inBounds(c) { return c.x >= 0 && c.y >= 0 && c.x < Board.size && c.y < Board.size; }

  constructor() {
    this.ships = Board.placeFleet();
    this.shots = new Map(); // key → true (hit) / false (miss)
  }

  get sunkCount() { return this.ships.filter(isSunk).length; }
  get shipsAfloat() { return Board.fleetLengths.length - this.sunkCount; }
  get allSunk() { return this.sunkCount >= Board.fleetLengths.length; }

  afloat(len) {
    return Board.fleetLengths.filter((l) => l === len).length - this.ships.filter((s) => isSunk(s) && s.length === len).length;
  }

  get remainingLengths() {
    const lengths = Board.fleetLengths.slice();
    for (const s of this.ships) {
      if (!isSunk(s)) continue;
      const i = lengths.indexOf(s.length);
      if (i >= 0) lengths.splice(i, 1);
    }
    return lengths;
  }

  shipIndex(c) {
    return this.ships.findIndex((s) => s.cells.some((x) => eq(x, c)));
  }

  randomize() { this.ships = Board.placeFleet(); }

  /** In bounds and not touching any other ship (diagonals too). `considering`: only these ids count. */
  isValid(cells, ignoring, considering = null) {
    if (!cells.every(Board.inBounds)) return false;
    for (const ship of this.ships) {
      if (ship.id === ignoring) continue;
      if (considering && !considering.has(ship.id)) continue;
      for (const a of ship.cells) for (const c of cells) if (chebyshev(a, c) <= 1) return false;
    }
    return true;
  }

  /** Finds free stations for `ids` around the ships in `fixed`, biggest first. */
  placeRemaining(ids, fixed) {
    const backup = this.ships.map((s) => ({ ...s, cells: s.cells.slice() }));
    const placed = new Set(fixed);
    const todo = this.ships.filter((s) => ids.has(s.id)).sort((a, b) => b.length - a.length);
    for (const ship of todo) {
      let done = false;
      for (let t = 0; t < 800; t++) {
        const horizontal = randBool();
        const origin = C(randInt(0, Board.size - (horizontal ? ship.length : 1)), randInt(0, Board.size - (horizontal ? 1 : ship.length)));
        const cells = shipCells(origin, ship.length, horizontal);
        if (this.isValid(cells, ship.id, placed)) {
          this.setCells(ship.id, cells, horizontal);
          placed.add(ship.id);
          done = true;
          break;
        }
      }
      if (!done) { this.ships = backup; return false; }
    }
    return true;
  }

  setCells(id, cells, horizontal) {
    const s = this.ships.find((x) => x.id === id);
    if (!s) return;
    s.cells = cells;
    s.horizontal = horizontal;
  }

  // MARK: Combat

  receiveShot(c) {
    if (!Board.inBounds(c)) return { kind: 'lost' };
    if (this.shots.has(key(c))) return { kind: 'repeated' };
    const i = this.shipIndex(c);
    if (i >= 0) return this.hit(i, c);
    this.shots.set(key(c), false);
    return { kind: 'miss' };
  }

  hit(i, c) {
    this.shots.set(key(c), true);
    const s = this.ships[i];
    s.hits.add(key(c));
    if (isSunk(s)) {
      s.sunkTime = 0;
      s.burning = false;
      return { kind: 'sunk', shipID: s.id };
    }
    return { kind: 'hit', shipID: s.id };
  }

  ignite(c) {
    const ignited = [];
    for (const cell of [c, ...orthogonal(c)]) {
      const i = this.shipIndex(cell);
      if (i >= 0 && !isSunk(this.ships[i]) && !this.ships[i].burning) {
        this.ships[i].burning = true;
        ignited.push(this.ships[i].id);
      }
    }
    return ignited;
  }

  get hasFires() { return this.ships.some((s) => s.burning && !isSunk(s)); }

  burnTick() {
    const results = [];
    this.ships.forEach((s, i) => {
      if (!s.burning || isSunk(s)) return;
      const cell = randomElement(s.cells.filter((c) => !s.hits.has(key(c))));
      if (!cell) return;
      results.push({ cell, outcome: this.hit(i, cell) });
    });
    return results;
  }

  douse() { for (const s of this.ships) s.burning = false; }

  scout(center) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const i = this.shipIndex(C(center.x + dx, center.y + dy));
        if (i >= 0 && !isSunk(this.ships[i])) return true;
      }
    }
    return false;
  }

  sailDestinations(id) {
    const ship = this.ships.find((s) => s.id === id);
    if (!ship || ship.length !== 1 || isSunk(ship)) return [];
    const from = ship.cells[0];
    const result = [];
    for (const dir of [C(1, 0), C(-1, 0), C(0, 1), C(0, -1)]) {
      let c = from;
      for (let k = 0; k < 2; k++) {
        c = C(c.x + dir.x, c.y + dir.y);
        if (!Board.inBounds(c) || this.shots.has(key(c)) || !this.isValid([c], id)) break;
        result.push(c);
      }
    }
    return result;
  }

  sail(id, to, fromWorld) {
    const s = this.ships.find((x) => x.id === id);
    if (!s) return;
    s.cells = [to];
    s.sailFrom = fromWorld;
    s.sailProgress = 0;
  }

  advance(dt) {
    for (const s of this.ships) {
      if (s.sunkTime != null) s.sunkTime += dt;
      if (s.sailFrom) {
        s.sailProgress = Math.min(s.sailProgress + dt / 1.4, 1);
        if (s.sailProgress >= 1) s.sailFrom = null;
      }
    }
  }

  static placeFleet() {
    for (let attempt = 0; attempt < 300; attempt++) {
      const occupied = new Set();
      const fleet = [];
      let failed = false;
      for (let id = 0; id < Board.fleetLengths.length; id++) {
        const len = Board.fleetLengths[id];
        let placed = false;
        for (let t = 0; t < 400; t++) {
          const horizontal = randBool();
          const maxX = horizontal ? Board.size - len : Board.size - 1;
          const maxY = horizontal ? Board.size - 1 : Board.size - len;
          const cells = shipCells(C(randInt(0, maxX), randInt(0, maxY)), len, horizontal);
          const clear = cells.every((c) => !occupied.has(key(c)) && !around(c).some((n) => occupied.has(key(n))));
          if (clear) {
            for (const c of cells) occupied.add(key(c));
            fleet.push(makeShip(id, len, cells, horizontal, randBool()));
            placed = true;
            break;
          }
        }
        if (!placed) { failed = true; break; }
      }
      if (!failed) return fleet;
    }
    throw new Error('Could not place fleet');
  }
}

// ---------------------------------------------------------------------------------------------
// Wind
// ---------------------------------------------------------------------------------------------
export class Wind {
  constructor(dx, dy, strength) { this.dx = dx; this.dy = dy; this.strength = strength; }
  get driftChance() { return [0, 0.12, 0.22, 0.35][Math.max(0, Math.min(this.strength, 3))]; }
  get worldDirection() {
    const l = Math.hypot(this.dx, this.dy) || 1;
    return [this.dx / l, 0, this.dy / l];
  }
  get strengthName() { return ['Calm', 'Light', 'Fresh', 'Strong'][Math.max(0, Math.min(this.strength, 3))]; }
  get compass() {
    const ns = this.dy < 0 ? 'N' : this.dy > 0 ? 'S' : '';
    const ew = this.dx > 0 ? 'E' : this.dx < 0 ? 'W' : '';
    return ns + ew;
  }
  /** Screen-space arrow angle in degrees (0 = up / north). */
  get arrowDegrees() { return (Math.atan2(this.dx, -this.dy) * 180) / Math.PI; }
  static random() {
    const dirs = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
    const d = randomElement(dirs);
    return new Wind(d[0], d[1], randInt(0, 3));
  }
}

// ---------------------------------------------------------------------------------------------
// Deduction (what the attacker can infer)
// ---------------------------------------------------------------------------------------------
export function impossibleCells(board, scoutedEmpty) {
  let known = new Set();
  const sunkCells = board.ships.filter(isSunk).flatMap((s) => s.cells);
  for (const c of sunkCells) for (const n of around(c)) known.add(key(n));
  for (const [k, hit] of board.shots) if (hit) for (const n of diagonal(unkey(k))) known.add(key(n));
  for (const k of scoutedEmpty) known.add(k);
  known = new Set([...known].filter((k) => Board.inBounds(unkey(k)) && !board.shots.has(k)));

  const remaining = new Set(board.remainingLengths);
  if (remaining.size === 0) return known;
  const minLen = Math.min(...remaining);
  if (!(minLen > 1)) return known;
  const sunkSet = new Set(sunkCells.map(key));
  const allowed = (c) => {
    if (!Board.inBounds(c)) return false;
    const k = key(c);
    if (known.has(k) || sunkSet.has(k)) return false;
    if (board.shots.has(k)) return board.shots.get(k);
    return true;
  };
  const coverable = new Set();
  for (const len of remaining) {
    for (let y = 0; y < Board.size; y++) {
      for (let x = 0; x < Board.size; x++) {
        for (const horizontal of [true, false]) {
          const cells = shipCells(C(x, y), len, horizontal);
          if (cells.every(allowed)) for (const c of cells) coverable.add(key(c));
        }
      }
    }
  }
  for (let y = 0; y < Board.size; y++) {
    for (let x = 0; x < Board.size; x++) {
      const k = key(C(x, y));
      if (!board.shots.has(k) && !coverable.has(k)) known.add(k);
    }
  }
  return known;
}

// ---------------------------------------------------------------------------------------------
// GridLayout — where each board sits in the world
// ---------------------------------------------------------------------------------------------
export class GridLayout {
  static cellSize = 1.4;
  static harbour = new GridLayout(-8.4, 5);
  static offshore = new GridLayout(-8.4, -21.8);
  /** Set by BattleGame.role: when we raid, our fleet lies offshore and the foe's before the town. */
  static attacking = false;
  static get player() { return GridLayout.attacking ? GridLayout.offshore : GridLayout.harbour; }
  static get enemy() { return GridLayout.attacking ? GridLayout.harbour : GridLayout.offshore; }

  constructor(minX, minZ) {
    this.minX = minX;
    this.minZ = minZ;
    this.cell = 1.4;
  }

  center(c) { return [this.minX + (c.x + 0.5) * this.cell, this.minZ + (c.y + 0.5) * this.cell]; }

  coord(p) {
    const c = this.rawCoord(p);
    return Board.inBounds(c) ? c : null;
  }

  rawCoord(p) { return C(Math.floor((p[0] - this.minX) / this.cell), Math.floor((p[1] - this.minZ) / this.cell)); }

  /** Centre of a ship in world xz and its heading (radians about +y, 0 = bow towards +x). */
  pose(ship) {
    const a = this.center(ship.cells[0]), b = this.center(ship.cells[ship.cells.length - 1]);
    let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
    if (ship.sailFrom) {
      const t = ship.sailProgress;
      const s = t * t * (3 - 2 * t);
      mid = [ship.sailFrom[0] + (mid[0] - ship.sailFrom[0]) * s, ship.sailFrom[1] + (mid[1] - ship.sailFrom[1]) * s];
    }
    let yaw;
    if (ship.horizontal) yaw = ship.bowPositive ? 0 : Math.PI;
    else yaw = ship.bowPositive ? -Math.PI / 2 : Math.PI / 2;
    return [mid, yaw];
  }
}
