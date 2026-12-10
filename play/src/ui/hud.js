// hud.js — port of ContentView.swift: the battle HUD styled as a 14th-century chart table.
// The DOM is rebuilt only when what it shows changes (a cheap signature check every frame).

import { Board, Ability, Abilities, ShipClass, isSunk } from '../game/model.js';
import { Old, roman, parchmentImage, deckledPolygon, waxSVG, heaterPath, shipMarkSVG, anchorSVG, compassSVG, icon } from './oldWorld.js';

const ABILITY_ICON = { fire: 'scope', broadside: 'broadside', fireArrows: 'fireArrows', scout: 'scout', sail: 'sail', douse: 'douse' };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function parchment(inner, seed, cls = '') {
  return `<div class="parchment-wrap ${cls}"><div class="parchment" data-seed="${seed}">${inner}</div></div>`;
}

function waxButton(title, iconName, size, action) {
  const inner = `<circle cx="${size / 2}" cy="${size / 2}" r="${size / 2 - size * 0.14}" fill="none" stroke="rgba(0,0,0,0.25)" stroke-width="2"/>`;
  return `<button class="wax-button press" data-action="${action}">
    <span class="seal" style="width:${size}px;height:${size}px">${waxSVG(size, 11, 0.06, undefined, inner)}
      <span class="seal-icon" style="font-size:${size * 0.3}px">${icon(iconName, size * 0.34)}</span></span>
    <span class="seal-title">${esc(title)}</span></button>`;
}

export class Hud {
  constructor(root, game, sound) {
    this.root = root;
    this.game = game;
    this.sound = sound;
    this.notice = null;
    this.signature = '';
    document.documentElement.style.setProperty('--parchment-img', `url(${parchmentImage()})`);
    root.innerHTML = `
      <div class="column">
        <div id="top"></div>
        <div class="spacer"></div>
        <div id="bottom"></div>
        <div id="notice"></div>
      </div>
      <div id="stamps"></div>`;
    this.top = root.querySelector('#top');
    this.bottom = root.querySelector('#bottom');
    this.noticeEl = root.querySelector('#notice');
    this.stamps = root.querySelector('#stamps');
    root.addEventListener('click', (e) => {
      const el = e.target.closest('[data-action]');
      if (!el || el.disabled) return;
      this.act(el.dataset.action, el.dataset.arg);
    });
  }

  act(action, arg) {
    const game = this.game, s = this.sound;
    switch (action) {
      case 'scatter': game.randomizeFleet(); break;
      case 'setSail': game.startBattle(); break;
      case 'hitAgain': game.hitAgain = !game.hitAgain; game.revision += 1; break;
      case 'ability': game.select(arg); break;
      case 'newBattle': game.restart(game.role); break;
      case 'harbour': game.showMenu(); break;
      case 'sound': s.soundEnabled = !s.soundEnabled; break;
      case 'music': s.musicEnabled = !s.musicEnabled; break;
      case 'haptics': s.hapticsEnabled = !s.hapticsEnabled; break;
      case 'recenter': game.requestRecenter(); break;
      case 'notice': this.notice = null; break;
    }
    this.update(true);
  }

  showNotice(text) { this.notice = text; this.update(true); }

  update(force = false) {
    const g = this.game, s = this.sound;
    const sig = [g.phase, g.message, g.revision, g.wind.dx, g.wind.dy, g.wind.strength, g.playerAfloat, g.enemyAfloat,
      g.selectedAbility, g.broadsideHorizontal, JSON.stringify(g.playerCooldowns), g.hitAgain, g.role, g.playerBoard.hasFires,
      s.soundEnabled, s.musicEnabled, s.hapticsEnabled, this.notice].join('|');
    if (!force && sig === this.signature) return;
    this.signature = sig;
    this.render();
  }

  render() {
    const g = this.game;
    const menu = g.phase === 'menu';
    if (menu) {
      this.top.innerHTML = '';
      this.bottom.innerHTML = `<div class="menu-hint">Touch a word upon the water</div>`;
    } else {
      this.top.innerHTML = this.messageScroll() + (g.phase !== 'placement' ? this.ledger() : '');
      if (g.phase === 'placement') this.bottom.innerHTML = this.musterSheet();
      else if (g.phase === 'victory' || g.phase === 'defeat') this.bottom.innerHTML = this.proclamation();
      else this.bottom.innerHTML = this.abilityPlank();
    }
    this.noticeEl.innerHTML = this.notice
      ? parchment(`<button class="notice press" data-action="notice"><span class="warn">${icon('warn', 16)}</span>
          <span>${esc(this.notice)}</span><span class="faded">${icon('xmark', 12)}</span></button>`, 71)
      : '';
    this.stamps.innerHTML = this.settingsStamps(menu);
    this.stamps.style.top = `${g.phase === 'placement' || menu ? 70 : 190}px`;
    requestAnimationFrame(() => this.deckle());
  }

  /** Clip every parchment to torn edges once laid out. */
  deckle() {
    for (const el of this.root.querySelectorAll('.parchment')) {
      const r = el.getBoundingClientRect();
      el.style.clipPath = deckledPolygon(r.width, r.height, Number(el.dataset.seed) || 7);
    }
    // Like SwiftUI's minimumScaleFactor(0.6): shrink labels that overflow their medallion.
    for (const el of this.root.querySelectorAll('.medal-title')) {
      el.style.transform = '';
      const w = el.scrollWidth;
      if (w > 56) el.style.transform = `scale(${Math.max(56 / w, 0.6)})`;
    }
  }

  messageScroll() {
    return `<div class="scroll"><span class="roll"></span>${parchment(`<div class="message">${esc(this.game.message)}</div>`, 3, 'grow')}<span class="roll"></span></div>`;
  }

  ledger() {
    const g = this.game;
    const shield = (count, player) => {
      const w = 34, h = 40;
      const body = player
        ? `<path d="${heaterPath(w, h)}" fill="rgb(237,230,209)"/>
           <clipPath id="hs${player}"><path d="${heaterPath(w, h)}"/></clipPath>
           <g clip-path="url(#hs${player})" fill="${Old.oxblood}"><rect x="${w / 2 - 3.5}" y="0" width="7" height="${h}"/><rect x="0" y="${h / 2 - 9.5}" width="${w}" height="7"/></g>`
        : `<path d="${heaterPath(w, h)}" fill="rgb(41,51,77)"/>`;
      return `<span class="shield"><svg width="${w}" height="${h}" viewBox="-1 -1 ${w + 2} ${h + 2}">${body}
        <path d="${heaterPath(w, h)}" fill="none" stroke="${Old.gold}" stroke-width="1.8"/></svg>
        <span class="${player ? 'shield-count' : 'shield-q'}">${player ? roman(count) : '?'}</span></span>`;
    };
    const drift = g.wind.strength > 0 ? `1 in ${Math.round(1 / g.wind.driftChance)} shots drift` : 'Shots fly true';
    const windLabel = g.wind.strength === 0 ? 'Becalmed' : `${g.wind.strengthName} · ${g.wind.compass}`;
    let roster = '';
    for (const len of ShipClass.all) {
      const total = Board.fleetLengths.filter((l) => l === len).length;
      const afloat = g.enemyBoard.afloat(len);
      let marks = '';
      for (let i = 0; i < total; i++) {
        const sunk = i >= afloat;
        marks += shipMarkSVG(len, 8 + len * 3, 13, sunk ? Old.inkFaded : Old.ink, sunk);
      }
      roster += `<span class="marks" title="${ShipClass.name(len)}: ${afloat} of ${total} afloat">${marks}</span>`;
    }
    return parchment(`
      <div class="ledger-row">
        <div class="side">${shield(g.playerAfloat, true)}<div><div class="caps">Thine</div><div class="it">${roman(g.playerAfloat)} afloat</div></div></div>
        <div class="side">${compassSVG(g.wind, 38, g.role === 'attacker' ? 180 : 0)}<div><div class="caps">${windLabel}</div><div class="it">${drift}</div></div></div>
        <div class="side right"><div><div class="caps">Foe</div><div class="it">${roman(g.enemyAfloat)} afloat</div></div>${shield(g.enemyAfloat, false)}</div>
      </div>
      <div class="rule"></div>
      <div class="roster">${roster}</div>`, 11, 'ledger');
  }

  musterSheet() {
    const g = this.game;
    return parchment(`
      <div class="muster-title"><span class="initial">M</span><span>uster the Fleet</span></div>
      <div class="it center">Drag a ship onto the grid · she sails to her station · tap to turn</div>
      <button class="checkbox press" data-action="hitAgain"><span class="box">${g.hitAgain ? `<span class="tick">${icon('check', 18)}</span>` : ''}</span>
        <span class="it big">A hit earneth another shot</span></button>
      <div class="seals">${waxButton('Scatter', 'dice', 62, 'scatter')}${waxButton('Set Sail', 'flag', 62, 'setSail')}</div>`, 21, 'sheet');
  }

  abilityPlank() {
    const g = this.game;
    const myTurn = g.phase === 'playerTurn';
    let toggle = '';
    if (myTurn && g.selectedAbility === 'broadside') {
      toggle = parchment(`<button class="toggle press" data-action="ability" data-arg="broadside">${icon(g.broadsideHorizontal ? 'athwart' : 'foreAft', 16)}
        <span class="it">${g.broadsideHorizontal ? 'Lay athwart' : 'Lay fore &amp; aft'}</span></button>`, 31, 'toggle-wrap');
    }
    let medals = '';
    for (const a of Abilities) {
      if (a === 'douse' && !g.playerBoard.hasFires) continue;
      const available = g.isAvailable(a, 'player');
      const selected = g.selectedAbility === a && a !== 'douse';
      const lost = g.classLost(a);
      const cd = g.cooldown(a);
      medals += `<button class="medallion press" data-action="ability" data-arg="${a}" ${!myTurn || !available ? 'disabled' : ''} title="${esc(Ability.hint[a])}">
        <span class="medal">
          ${selected ? `<span class="medal-wax">${waxSVG(54, 9, 0.08, [Old.waxLight, Old.oxblood])}</span>` : ''}
          <span class="coin ${available ? '' : 'dull'}">${icon(ABILITY_ICON[a], 17)}</span>
          ${lost ? `<span class="lost">${icon('xmark', 30)}</span>` : ''}
          ${cd > 0 && !lost ? `<span class="cooldown parchment-chip">${roman(cd)}</span>` : ''}
        </span>
        <span class="medal-title ${selected ? 'sel' : ''} ${available ? '' : 'faded'}">${Ability.title[a]}</span></button>`;
    }
    return `<div class="plank-area">${toggle}<div class="plank ${myTurn ? '' : 'waiting'}"><span class="band"><i></i><i></i></span>
      <div class="medals">${medals}</div><span class="band"><i></i><i></i></span></div></div>`;
  }

  proclamation() {
    const g = this.game;
    const won = g.phase === 'victory';
    const text = g.role === 'attacker'
      ? (won ? 'Their fleet lieth upon the seabed and the harbour burneth. The raid is won!'
        : 'Our raiders are sunk. The town standeth, and its bells ring in triumph.')
      : (won ? "The foe's fleet lieth upon the seabed. God save the King!"
        : 'Our fleet is lost. Let the bells of the town toll for the drowned.');
    return parchment(`
      <div class="procl ${won ? 'won' : ''}">${won ? 'Victory' : 'Defeat'}</div>
      <div class="it center">${text}</div>
      <div class="seals">${waxButton('New Battle', 'flags', 60, 'newBattle')}${waxButton('Harbour', 'house', 60, 'harbour')}</div>`, 41, 'sheet');
  }

  settingsStamps(compact) {
    const s = this.sound;
    const stamp = (on, name, action, label) => `<button class="stamp press" data-action="${action}" aria-label="${label}" aria-pressed="${on}">
      <span class="stamp-disc ${on ? '' : 'off'}">${icon(name, 13)}${on ? '' : '<span class="strike"></span>'}</span></button>`;
    const anchor = `<button class="anchor press" data-action="recenter" aria-label="Return to the fleet">
      ${waxSVG(40, 11, 0.06, [Old.waxLight, Old.oxblood])}<span class="anchor-icon">${anchorSVG(20, 22, 'rgb(82,8,5)')}</span></button>`;
    return (compact ? '' : stamp(s.soundEnabled, 'speaker', 'sound', 'Sound') + stamp(s.musicEnabled, 'music', 'music', 'Music')
      + stamp(s.hapticsEnabled, 'hand', 'haptics', 'Haptics')) + anchor;
  }
}
