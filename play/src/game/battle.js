// battle.js — port of BattleGame.swift (turn flow: placement, ability selection and targeting,
// wind drift, projectiles, fire damage, scouting, the "hit again" rule) and the EnemyAdmiral AI.
// Game Center matches are not available in the browser; the Admiral is the opponent.

import { rand, randBool, randomElement, shuffled } from '../math.js';
import {
  Board, Wind, GridLayout, Ability, ShipClass, C, key, unkey, eq, orthogonal, diagonal, around, chebyshev,
  shipCells, isSunk, impossibleCells,
} from './model.js';

const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v === 'true'; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, String(v)); } catch { /* private mode */ } },
};

class Projectile {
  constructor(from, to, target, attacker, kind, t, duration) {
    Object.assign(this, { from, to, target, attacker, kind, t, duration, announced: false });
  }
  get isFlying() { return this.t >= 0; }
  get position() {
    const u = Math.min(Math.max(this.t, 0) / this.duration, 1);
    const arc = 4 * u * (1 - u) * (3.0 + dist3(this.from, this.to) * 0.12);
    return [this.from[0] + (this.to[0] - this.from[0]) * u, this.from[1] + (this.to[1] - this.from[1]) * u + arc,
      this.from[2] + (this.to[2] - this.from[2]) * u];
  }
}

export class BattleGame {
  constructor() {
    this.phase = 'menu';
    this.message = 'Armada';
    this.opponent = 'computer';
    this.opponentName = 'the Admiral';
    this.playerAfloat = Board.fleetLengths.length;
    this.enemyAfloat = Board.fleetLengths.length;
    this.wind = Wind.random();
    this.round = 0;
    this.hitAgain = true;
    this._preferHitAgain = store.get('armada.hitAgain', true);
    this.onChallengeRival = null;
    this.onQuickMatch = null;
    this._role = 'defender';
    this.launched = new Set();
    this.ghostPending = false;
    this.selectedAbility = 'fire';
    this.broadsideHorizontal = true;
    this.aim = null;
    this.sailSelection = null;
    this.playerCooldowns = {};
    this.placementHighlight = null;
    this.revision = 0;

    this.playerBoard = new Board();
    this.enemyBoard = new Board();
    this.projectiles = [];
    this.splashes = [];
    this.impossibleCells = new Set();
    this.scoutPresentCells = new Set();
    this.scoutReports = [];
    this.enemyCooldowns = {};
    this.admiral = new EnemyAdmiral();
    this.effectEvents = [];
    this.cues = [];
    this.recenterRequested = false;
    this.pending = null;
    this.enemyDelay = 0;
    this.dragID = null;
    this.dragGrabIndex = 0;
    this.dragLastValid = null;
    this.invalidFlash = 0;
    this.muzzleProvider = null;
  }

  get preferHitAgain() { return this._preferHitAgain; }
  set preferHitAgain(v) { this._preferHitAgain = v; store.set('armada.hitAgain', v); }

  get role() { return this._role; }
  setRole(r) { this._role = r; GridLayout.attacking = r === 'attacker'; }

  get draggingID() { return this.dragID; }

  hintDragFromHome() { this.message = 'Drag her onto the grid to give her a station'; }

  beginPlacementDragShip(id) {
    const ship = this.playerBoard.ships.find((s) => s.id === id);
    if (this.phase !== 'placement' || !ship) return false;
    this.dragID = id;
    this.dragGrabIndex = 0;
    if (this.launched.has(id)) {
      this.dragLastValid = { cells: ship.cells, horizontal: ship.horizontal };
      this.placementHighlight = { id, valid: true };
    } else {
      this.dragLastValid = null;
      this.ghostPending = true;
      this.placementHighlight = null;
    }
    this.cues.push({ type: 'pick' });
    return true;
  }

  requestRecenter() {
    this.recenterRequested = true;
    this.cues.push({ type: 'select' });
  }
  consumeRecenterRequest() {
    const r = this.recenterRequested;
    this.recenterRequested = false;
    return r;
  }
  drainCues() { const c = this.cues; this.cues = []; return c; }
  drainEffects() { const e = this.effectEvents; this.effectEvents = []; return e; }

  showMenu() {
    this.projectiles = [];
    this.pending = null;
    this.phase = 'menu';
    this.message = 'Armada';
    this.revision += 1;
  }

  /** New battle against the computer admiral. */
  restart(newRole = null) {
    if (newRole) this.setRole(newRole);
    this.launched = new Set();
    this.opponent = 'computer';
    this.opponentName = 'the Admiral';
    this.hitAgain = this.preferHitAgain;
    this.playerBoard = new Board();
    this.enemyBoard = new Board();
    this.projectiles = [];
    this.splashes = [];
    this.scoutReports = [];
    this.impossibleCells = new Set();
    this.scoutPresentCells = new Set();
    this.playerCooldowns = {};
    this.enemyCooldowns = {};
    this.admiral = new EnemyAdmiral();
    this.pending = null;
    this.wind = Wind.random();
    this.round = 0;
    this.selectedAbility = 'fire';
    this.aim = null;
    this.sailSelection = null;
    this.placementHighlight = null;
    this.phase = 'placement';
    this.message = this.role === 'attacker' ? 'Muster thy raiders beyond the isle' : 'Muster thy fleet before the harbour';
    this.playerAfloat = Board.fleetLengths.length;
    this.enemyAfloat = Board.fleetLengths.length;
    this.revision += 1;
  }

  // MARK: - Placement

  randomizeFleet() {
    if (this.phase !== 'placement') return;
    this.playerBoard.randomize();
    this.launched = new Set(this.playerBoard.ships.map((s) => s.id));
    this.placementHighlight = null;
    this.cues.push({ type: 'shuffle' });
    this.revision += 1;
  }

  placedShipIndex(c) {
    return this.playerBoard.ships.findIndex((s) => this.launched.has(s.id) && s.cells.some((x) => eq(x, c)));
  }

  beginPlacementDrag(c) {
    if (this.phase !== 'placement') return false;
    const i = this.placedShipIndex(c);
    if (i < 0) return false;
    const ship = this.playerBoard.ships[i];
    this.dragID = ship.id;
    this.dragGrabIndex = Math.max(ship.cells.findIndex((x) => eq(x, c)), 0);
    this.dragLastValid = { cells: ship.cells, horizontal: ship.horizontal };
    this.placementHighlight = { id: ship.id, valid: true };
    this.cues.push({ type: 'pick' });
    return true;
  }

  dragPlacement(c) {
    const id = this.dragID;
    const ship = id == null ? null : this.playerBoard.ships.find((s) => s.id === id);
    if (!ship) return;
    const N = Board.size;
    if (this.ghostPending) {
      this.ghostPending = false;
      const origin = C(Math.min(Math.max(c.x, 0), N - (ship.horizontal ? ship.length : 1)),
        Math.min(Math.max(c.y, 0), N - (ship.horizontal ? 1 : ship.length)));
      const cells = shipCells(origin, ship.length, ship.horizontal);
      this.playerBoard.setCells(id, cells, ship.horizontal);
      const valid = this.playerBoard.isValid(cells, id, this.launched);
      if (valid) this.dragLastValid = { cells, horizontal: ship.horizontal };
      this.placementHighlight = { id, valid };
      this.cues.push({ type: 'dragStep' });
      this.revision += 1;
      return;
    }
    const origin = ship.horizontal ? C(c.x - this.dragGrabIndex, c.y) : C(c.x, c.y - this.dragGrabIndex);
    origin.x = Math.min(Math.max(origin.x, 0), N - (ship.horizontal ? ship.length : 1));
    origin.y = Math.min(Math.max(origin.y, 0), N - (ship.horizontal ? 1 : ship.length));
    const cells = shipCells(origin, ship.length, ship.horizontal);
    if (cells.every((x, i) => eq(x, ship.cells[i]))) return;
    this.playerBoard.setCells(id, cells, ship.horizontal);
    const valid = this.playerBoard.isValid(cells, id, this.launched);
    if (valid) this.dragLastValid = { cells, horizontal: ship.horizontal };
    this.placementHighlight = { id, valid };
    this.cues.push({ type: 'dragStep' });
    this.revision += 1;
  }

  endPlacementDrag() {
    const id = this.dragID;
    if (id == null) return;
    const finish = () => { this.dragID = null; this.ghostPending = false; this.placementHighlight = null; this.revision += 1; };
    if (this.ghostPending) { finish(); return; }
    const ship = this.playerBoard.ships.find((s) => s.id === id);
    if (ship && !this.playerBoard.isValid(ship.cells, id, this.launched)) {
      const last = this.dragLastValid;
      if (!last) { this.cues.push({ type: 'invalid' }); finish(); return; }
      this.playerBoard.setCells(id, last.cells, last.horizontal);
      this.cues.push({ type: 'invalid' });
    } else {
      this.cues.push({ type: 'drop' });
    }
    this.launched.add(id);
    finish();
  }

  rotateShip(c) {
    if (this.phase !== 'placement') return;
    const i = this.placedShipIndex(c);
    if (i < 0) return;
    const ship = this.playerBoard.ships[i];
    if (ship.length <= 1) return;
    const pivot = Math.max(ship.cells.findIndex((x) => eq(x, c)), 0);
    const horizontal = !ship.horizontal;
    const offsets = [pivot, ...[...Array(ship.length).keys()].filter((k) => k !== pivot)];
    for (const k of offsets) {
      const origin = horizontal ? C(c.x - k, c.y) : C(c.x, c.y - k);
      const cells = shipCells(origin, ship.length, horizontal);
      if (this.playerBoard.isValid(cells, ship.id, this.launched)) {
        this.playerBoard.setCells(ship.id, cells, horizontal);
        this.placementHighlight = null;
        this.message = 'Muster thy fleet';
        this.cues.push({ type: 'rotate' });
        this.revision += 1;
        return;
      }
    }
    this.placementHighlight = { id: ship.id, valid: false };
    this.invalidFlash = 1.2;
    this.cues.push({ type: 'invalid' });
    this.message = 'There is no sea-room to turn her there';
  }

  startBattle() {
    if (this.phase !== 'placement') return;
    this.placementHighlight = null;
    const waiting = new Set(this.playerBoard.ships.map((s) => s.id).filter((id) => !this.launched.has(id)));
    if (waiting.size && !this.playerBoard.placeRemaining(waiting, this.launched)) this.playerBoard.randomize();
    this.launched = new Set(this.playerBoard.ships.map((s) => s.id));
    this.round = 0;
    this.message = 'To arms! Man the castles!';
    this.cues.push({ type: 'battleStart' });
    this.startTurn('player', false);
  }

  // MARK: - Player input

  isAvailable(ability, side) {
    const board = side === 'player' ? this.playerBoard : this.enemyBoard;
    const cooldowns = side === 'player' ? this.playerCooldowns : this.enemyCooldowns;
    if (ability === 'douse') return board.hasFires;
    const len = Ability.requiredLength[ability];
    if (len && board.afloat(len) === 0) return false;
    return (cooldowns[ability] ?? 0) === 0;
  }

  classLost(ability) {
    const len = Ability.requiredLength[ability];
    return len ? this.playerBoard.afloat(len) === 0 : false;
  }

  cooldown(ability) { return this.playerCooldowns[ability] ?? 0; }

  select(ability) {
    if (this.phase !== 'playerTurn' || !this.isAvailable(ability, 'player')) return;
    if (ability === 'douse') { this.perform({ type: 'douse' }, 'player'); return; }
    if (ability === 'broadside' && this.selectedAbility === 'broadside') this.broadsideHorizontal = !this.broadsideHorizontal;
    this.selectedAbility = ability;
    this.sailSelection = null;
    this.cues.push({ type: 'select' });
    this.message = Ability.hint[ability];
    this.revision += 1;
  }

  footprint(ability, c, horizontal) {
    switch (ability) {
      case 'broadside':
        return horizontal ? [C(c.x - 1, c.y), c, C(c.x + 1, c.y)] : [C(c.x, c.y - 1), c, C(c.x, c.y + 1)];
      case 'scout': {
        const out = [];
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) out.push(C(c.x + dx, c.y + dy));
        return out;
      }
      case 'fireArrows': return [c, ...orthogonal(c)];
      default: return [c];
    }
  }

  get aimFootprint() {
    if (!this.aim || this.phase !== 'playerTurn') return [];
    return this.footprint(this.selectedAbility, this.aim, this.broadsideHorizontal).filter(Board.inBounds);
  }

  get sailTargets() {
    if (this.phase !== 'playerTurn' || this.selectedAbility !== 'sail' || this.sailSelection == null) return [];
    return this.playerBoard.sailDestinations(this.sailSelection);
  }

  get sailCandidates() {
    if (this.phase !== 'playerTurn' || this.selectedAbility !== 'sail') return [];
    return this.playerBoard.ships
      .filter((s) => s.length === 1 && !isSunk(s) && this.playerBoard.sailDestinations(s.id).length)
      .map((s) => s.id);
  }

  tapEnemyCell(c) {
    if (this.phase !== 'playerTurn') return;
    switch (this.selectedAbility) {
      case 'fire':
        if (this.enemyBoard.shots.has(key(c))) {
          this.message = 'We have already fired upon that mark';
          this.cues.push({ type: 'invalid' });
          return;
        }
        this.perform({ type: 'fire', c }, 'player');
        break;
      case 'broadside': case 'fireArrows': case 'scout':
        if (this.aim && eq(this.aim, c)) {
          if (this.selectedAbility === 'broadside') this.perform({ type: 'broadside', c, horizontal: this.broadsideHorizontal }, 'player');
          else if (this.selectedAbility === 'fireArrows') this.perform({ type: 'fireArrows', c }, 'player');
          else this.perform({ type: 'scout', c }, 'player');
        } else {
          this.aim = c;
          this.cues.push({ type: 'aim' });
          this.message = 'Touch the same mark again to give the order';
          this.revision += 1;
        }
        break;
      default: break;
    }
  }

  tapPlayerCell(c) {
    if (this.phase !== 'playerTurn' || this.selectedAbility !== 'sail') return;
    const i = this.playerBoard.shipIndex(c);
    if (i >= 0 && this.playerBoard.ships[i].length === 1 && !isSunk(this.playerBoard.ships[i])) {
      const id = this.playerBoard.ships[i].id;
      this.sailSelection = id;
      this.cues.push({ type: 'select' });
      this.message = this.playerBoard.sailDestinations(id).length === 0 ? 'That balinger is hemmed in' : 'Touch a lit mark to sail her there';
      this.revision += 1;
    } else if (this.sailSelection != null && this.playerBoard.sailDestinations(this.sailSelection).some((x) => eq(x, c))) {
      this.perform({ type: 'sail', shipID: this.sailSelection, to: c }, 'player');
    }
  }

  // MARK: - Turn flow

  boardAttackedBy(side) { return side === 'player' ? this.enemyBoard : this.playerBoard; }
  ownBoard(side) { return side === 'player' ? this.playerBoard : this.enemyBoard; }
  layoutAttackedBy(side) { return side === 'player' ? GridLayout.enemy : GridLayout.player; }
  ownLayout(side) { return side === 'player' ? GridLayout.player : GridLayout.enemy; }

  startTurn(side, bonus) {
    this.aim = null;
    this.sailSelection = null;
    if (side === 'player' && !bonus) {
      this.round += 1;
      if (this.round > 1 && this.round % 3 === 1) {
        this.wind = Wind.random();
        this.cues.push({ type: 'windChange' });
      }
    }
    if (!bonus) {
      const own = this.ownBoard(side);
      const burns = own.burnTick();
      for (const b of burns) {
        const p = this.ownLayout(side).center(b.cell);
        const pos = [p[0], 0, p[1]];
        this.effectEvents.push({ type: 'impact', p: pos, hit: true });
        this.cues.push({ type: 'burn', p: pos, owner: side });
        if (b.outcome.kind === 'sunk') this.cues.push({ type: 'sunk', p: pos, by: side === 'player' ? 'enemy' : 'player' });
      }
      if (burns.length) {
        const sunk = burns.some((b) => b.outcome.kind === 'sunk');
        const n = burns.length;
        this.message = side === 'player'
          ? (sunk ? 'Fire hath claimed one of our ships!' : `Our burning ships lose ${n} section${n === 1 ? '' : 's'} to the flames`)
          : (sunk ? 'A foe ship burneth to the waterline!' : `The foe's fires spread — ${n} section${n === 1 ? '' : 's'} ablaze`);
        this.updateCounts();
        if (this.checkGameOver()) { this.revision += 1; return; }
      }
    }
    this.recomputeKnowledge();
    if (side === 'player') {
      if (!bonus) this.cues.push({ type: 'yourTurn' });
      this.phase = 'playerTurn';
      if (!this.isAvailable(this.selectedAbility, 'player') || this.selectedAbility === 'douse') this.selectedAbility = 'fire';
    } else {
      this.phase = 'enemyThinking';
      this.enemyDelay = 1.1;
    }
    this.revision += 1;
  }

  applyWind(cells) {
    if (!(this.wind.strength > 0) || !(Math.random() < this.wind.driftChance)) return [cells, false];
    return [cells.map((c) => C(c.x + this.wind.dx, c.y + this.wind.dy)), true];
  }

  perform(action, side) {
    const target = this.boardAttackedBy(side);
    const lay = this.layoutAttackedBy(side);
    const muzzle = side === 'player'
      ? (this.muzzleProvider?.('player') ?? [0, 1, 12])
      : [rand(-10, 10), 1.6, rand(-27, -16)];
    this.aim = null;
    this.phase = 'resolving';

    const launch = (cells, kind, stagger) => {
      cells.forEach((c, k) => {
        const p2 = lay.center(c);
        const to = [p2[0], 0, p2[1]];
        const duration = 1.3 + dist3(muzzle, to) * 0.025;
        this.projectiles.push(new Projectile(muzzle, to, c, side, kind, -k * stagger, duration));
      });
      this.effectEvents.push({ type: 'muzzle', p: muzzle });
      return cells.length;
    };

    switch (action.type) {
      case 'fire': {
        const [cells, drift] = this.applyWind([action.c]);
        const n = launch(cells, 'ball', 0);
        this.pending = { attacker: side, ability: 'fire', remaining: n, anyHit: false, delay: 0 };
        this.message = drift ? 'The wind taketh the shot…' : side === 'player' ? 'Fire!' : 'Shot incoming!';
        break;
      }
      case 'broadside': {
        const [cells, drift] = this.applyWind(this.footprint('broadside', action.c, action.horizontal));
        const n = launch(cells, 'ball', 0.18);
        this.pending = { attacker: side, ability: 'broadside', remaining: n, anyHit: false, delay: 0 };
        this.message = drift ? 'Broadside! The wind draggeth it off line…' : side === 'player' ? 'Broadside!' : 'The foe looseth a broadside!';
        break;
      }
      case 'fireArrows': {
        const [cells, drift] = this.applyWind([action.c]);
        const n = launch(cells, 'arrows', 0);
        this.pending = { attacker: side, ability: 'fireArrows', remaining: n, anyHit: false, delay: 0 };
        this.message = drift ? 'Fire arrows loosed — the wind catcheth them' : side === 'player' ? 'Loose the fire arrows!' : 'The foe looseth fire arrows!';
        break;
      }
      case 'scout': {
        const c = action.c;
        const p = lay.center(c);
        this.cues.push({ type: 'scout', p: [p[0], 0, p[1]], by: side });
        const found = target.scout(c);
        this.effectEvents.push({ type: 'scoutFlare', p: [p[0], 0, p[1]], found });
        if (side === 'player') {
          this.scoutReports.push({ center: c, found, round: this.round });
          this.message = found ? 'Our scouts espy sails in those waters!' : 'Our scouts report naught but empty sea';
        } else {
          this.admiral.recordScout(c, found, target);
          this.message = 'Foe scouts spy upon our waters';
        }
        this.pending = { attacker: side, ability: 'scout', remaining: 0, anyHit: false, delay: 1.2 };
        break;
      }
      case 'sail': {
        const own = this.ownBoard(side);
        const ship = own.ships.find((s) => s.id === action.shipID);
        if (ship) {
          const from = this.ownLayout(side).center(ship.cells[0]);
          own.sail(action.shipID, action.to, from);
          this.cues.push({ type: 'sail', p: [from[0], 0.3, from[1]], by: side });
        }
        this.message = side === 'player' ? 'The balinger slippeth away' : 'Foe sails shift in the haze';
        this.pending = { attacker: side, ability: 'sail', remaining: 0, anyHit: false, delay: 1.5 };
        break;
      }
      case 'douse': {
        const own = this.ownBoard(side);
        for (const ship of own.ships) {
          if (!ship.burning || isSunk(ship)) continue;
          const [mid] = this.ownLayout(side).pose(ship);
          this.effectEvents.push({ type: 'steam', p: [mid[0], 0.6, mid[1]] });
          this.cues.push({ type: 'douse', p: [mid[0], 0.6, mid[1]], by: side });
        }
        own.douse();
        this.message = side === 'player' ? 'Buckets to the rail — the fires are out!' : 'The foe douseth their fires';
        this.pending = { attacker: side, ability: 'douse', remaining: 0, anyHit: false, delay: 1.0 };
        break;
      }
    }
    // Cooldowns: tick the actor's, then start the used ability's.
    const cds = { ...(side === 'player' ? this.playerCooldowns : this.enemyCooldowns) };
    for (const k of Object.keys(cds)) if (cds[k] > 0) cds[k] -= 1;
    const used = action.type;
    if (Ability.cooldown[used] > 0) cds[used] = Ability.cooldown[used];
    if (side === 'player') this.playerCooldowns = cds; else this.enemyCooldowns = cds;
    this.revision += 1;
  }

  update(dt) {
    if (this.invalidFlash > 0) {
      this.invalidFlash -= dt;
      if (this.invalidFlash <= 0 && this.dragID == null && this.phase === 'placement') {
        this.placementHighlight = null;
        this.message = 'Muster thy fleet';
      }
    }
    this.playerBoard.advance(dt);
    this.enemyBoard.advance(dt);
    for (const s of this.splashes) s.age += dt;
    this.splashes = this.splashes.filter((s) => s.age <= 1.6);

    const landed = [];
    for (const p of this.projectiles) {
      p.t += dt;
      if (!p.announced && p.t >= 0) {
        p.announced = true;
        this.cues.push({ type: p.kind === 'arrows' ? 'arrows' : 'cannon', p: p.from, by: p.attacker });
      }
      if (p.t >= p.duration) landed.push(p);
    }
    this.projectiles = this.projectiles.filter((p) => p.t < p.duration);
    for (const p of landed) this.land(p);

    if (this.pending) {
      this.pending.delay -= dt;
      if (this.pending.remaining <= 0 && this.pending.delay <= 0) {
        const action = this.pending;
        this.pending = null;
        this.finish(action);
      }
    }

    if (this.phase === 'enemyThinking') {
      this.enemyDelay -= dt;
      if (this.enemyDelay <= 0) {
        const action = this.admiral.decide(this.enemyBoard, this.playerBoard, (a) => this.isAvailable(a, 'enemy'));
        this.perform(action, 'enemy');
      }
    }
  }

  land(p) {
    const target = this.boardAttackedBy(p.attacker);
    const outcome = target.receiveShot(p.target);
    const isHit = outcome.kind === 'hit' || outcome.kind === 'sunk';
    let ignitedAny = false;
    if (p.kind === 'arrows' && Board.inBounds(p.target)) ignitedAny = target.ignite(p.target).length > 0;
    this.splashes.push({ position: p.to, isHit, age: 0 });
    this.effectEvents.push({ type: 'impact', p: p.to, hit: isHit });
    if (outcome.kind === 'sunk') this.cues.push({ type: 'sunk', p: p.to, by: p.attacker });
    else if (outcome.kind === 'hit') this.cues.push({ type: 'hit', p: p.to, by: p.attacker });
    else this.cues.push({ type: 'splash', p: p.to, by: p.attacker });
    if (ignitedAny) this.cues.push({ type: 'ignite', p: p.to, by: p.attacker });

    const me = p.attacker === 'player';
    switch (outcome.kind) {
      case 'lost':
        this.message = me ? 'Blown clean off the chart by the wind' : "The wind spoileth the foe's aim";
        break;
      case 'miss': case 'repeated':
        if (p.kind === 'arrows') {
          this.message = ignitedAny
            ? (me ? 'The arrows have set something alight!' : 'Fire aboard our ships!')
            : (me ? 'The arrows hiss into empty sea' : "The foe's fire arrows fall short");
        } else if (!this.message.startsWith('Hit') && !this.message.startsWith('Sunk') && !this.message.startsWith("We're")) {
          this.message = me ? 'A miss — naught but sea.' : 'The foe misseth';
        }
        break;
      case 'hit':
        this.message = me
          ? (ignitedAny ? 'A hit — and she burneth!' : 'A hit! A shape looms from the haze')
          : (ignitedAny ? 'We are struck and burning!' : 'We are struck!');
        break;
      case 'sunk': {
        const name = ShipClass.name(target.ships[outcome.shipID].length).toLowerCase();
        this.message = me ? `Sunk! The foe's ${name} goeth down` : `Our ${name} is lost!`;
        break;
      }
    }
    if (this.pending && this.pending.attacker === p.attacker) {
      this.pending.remaining -= 1;
      this.pending.anyHit = this.pending.anyHit || isHit;
      this.pending.delay = Math.max(this.pending.delay, 0.4);
    }
    this.updateCounts();
    this.recomputeKnowledge();
    this.revision += 1;
  }

  finish(action) {
    if (this.checkGameOver()) { this.revision += 1; return; }
    const bonus = this.hitAgain && action.anyHit && Ability.isAttack(action.ability);
    const next = bonus ? action.attacker : action.attacker === 'player' ? 'enemy' : 'player';
    if (bonus) {
      this.message = action.attacker === 'player' ? 'A hit! Fire again' : 'The foe presseth the attack!';
    } else if (next === 'player' && (this.message === 'A miss — naught but sea.' || this.message === 'The foe misseth')) {
      this.message = this.message === 'A miss — naught but sea.' ? 'A miss — naught but sea.' : 'The foe misseth. Thy turn';
    }
    this.startTurn(next, bonus);
  }

  updateCounts() {
    this.playerAfloat = this.playerBoard.shipsAfloat;
    this.enemyAfloat = this.enemyBoard.shipsAfloat;
  }

  checkGameOver() {
    if (this.enemyBoard.allSunk) {
      this.phase = 'victory';
      this.cues.push({ type: 'victory' });
      this.message = "Victory! The foe's fleet is destroyed";
      return true;
    }
    if (this.playerBoard.allSunk) {
      this.phase = 'defeat';
      this.cues.push({ type: 'defeat' });
      this.message = 'Defeat. Our fleet lieth on the seabed';
      return true;
    }
    return false;
  }

  recomputeKnowledge() {
    this.scoutReports = this.scoutReports.filter((r) => !(this.round - r.round > 4));
    const empty = new Set(), present = new Set();
    for (const r of this.scoutReports) {
      for (const c of this.footprint('scout', r.center, true)) {
        if (!Board.inBounds(c) || this.enemyBoard.shots.has(key(c))) continue;
        (r.found ? present : empty).add(key(c));
      }
    }
    this.impossibleCells = impossibleCells(this.enemyBoard, empty);
    this.scoutPresentCells = new Set([...present].filter((k) => !this.impossibleCells.has(k)));
  }
}

// ---------------------------------------------------------------------------------------------
// Enemy admiral: hunt/target AI that also uses every ability.
// ---------------------------------------------------------------------------------------------
class EnemyAdmiral {
  constructor() { this.hints = []; }

  recordScout(center, found, board) {
    if (!found) return;
    const cells = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const c = C(center.x + dx, center.y + dy);
        if (Board.inBounds(c) && !board.shots.has(key(c))) cells.push(c);
      }
    }
    this.hints = [...shuffled(cells), ...this.hints];
  }

  excluded(board) {
    const ex = new Set();
    for (const ship of board.ships) if (isSunk(ship)) for (const c of ship.cells) for (const n of around(c)) ex.add(key(n));
    for (const [k, hit] of board.shots) if (hit) for (const n of diagonal(unkey(k))) ex.add(key(n));
    return ex;
  }

  open(c, board, ex) { return Board.inBounds(c) && !board.shots.has(key(c)) && !ex.has(key(c)); }

  decide(own, target, available) {
    // 1. Fires aboard: douse if it would save something.
    if (available('douse')) {
      const atRisk = own.ships.some((s) => s.burning && !isSunk(s) && s.length - s.hits.size >= 2);
      if (atRisk || Math.random() < 0.5) return { type: 'douse' };
    }
    // 2. A threatened balinger slips away.
    if (available('sail')) {
      for (const ship of own.ships) {
        if (ship.length !== 1 || isSunk(ship)) continue;
        const threatened = [...own.shots.keys()].some((k) => chebyshev(unkey(k), ship.cells[0]) <= 1);
        const d = randomElement(own.sailDestinations(ship.id));
        if (threatened && d && Math.random() < 0.7) return { type: 'sail', shipID: ship.id, to: d };
      }
    }
    const ex = this.excluded(target);
    // 3. Target mode: finish wounded ships.
    const wounded = [...target.shots].filter(([, h]) => h).map(([k]) => unkey(k)).filter((c) => {
      const i = target.shipIndex(c);
      return i >= 0 && !isSunk(target.ships[i]);
    });
    const has = (list, c) => list.some((x) => eq(x, c));
    if (wounded.length) {
      let candidates = [];
      let lineHorizontal = null;
      for (const h of wounded) {
        for (const n of orthogonal(h)) if (this.open(n, target, ex)) candidates.push(n);
        if (has(wounded, C(h.x + 1, h.y)) || has(wounded, C(h.x - 1, h.y))) lineHorizontal = true;
        if (has(wounded, C(h.x, h.y + 1)) || has(wounded, C(h.x, h.y - 1))) lineHorizontal = false;
      }
      if (lineHorizontal != null) {
        const lh = lineHorizontal;
        const inLine = candidates.filter((c) => wounded.some((w) => (lh ? w.y === c.y : w.x === c.x)));
        if (inLine.length) candidates = inLine;
      }
      const c = randomElement(candidates);
      if (c) {
        if (available('broadside') && Math.random() < 0.6) return { type: 'broadside', c, horizontal: lineHorizontal ?? randBool() };
        if (available('fireArrows') && Math.random() < 0.5) return { type: 'fireArrows', c };
        return { type: 'fire', c };
      }
    }
    // 4. Follow scouting hints.
    while (this.hints.length) {
      const h = this.hints.shift();
      if (this.open(h, target, ex)) return { type: 'fire', c: h };
    }
    // 5. Hunt: scout dense unknown water, sweep with a broadside, or take a parity shot.
    const unknown = [];
    for (let y = 0; y < Board.size; y++) {
      for (let x = 0; x < Board.size; x++) {
        const c = C(x, y);
        if (this.open(c, target, ex)) unknown.push(c);
      }
    }
    if (available('scout') && Math.random() < 0.55) {
      let best = null;
      for (const c of shuffled(unknown).slice(0, 30)) {
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (this.open(C(c.x + dx, c.y + dy), target, ex)) n += 1;
        if (!best || n > best[1]) best = [c, n];
      }
      if (best && best[1] >= 6) return { type: 'scout', c: best[0] };
    }
    const parity = unknown.filter((c) => (c.x + c.y) % 2 === 0);
    const pick = randomElement(parity.length ? parity : unknown) ?? C(0, 0);
    if (available('broadside') && Math.random() < 0.35) return { type: 'broadside', c: pick, horizontal: randBool() };
    return { type: 'fire', c: pick };
  }
}
