// main.js — port of ArmadaApp.swift / ContentView.swift's composition: the game, the renderer on
// a full-window canvas, the HUD overlay and sound.

import { BattleGame } from './game/battle.js';
import { ArmadaRenderer } from './render/renderer.js';
import { SoundDirector } from './audio/sound.js';
import { Hud } from './ui/hud.js';
import { attachInput } from './input.js';

const loading = document.getElementById('loading');
const status = loading.querySelector('p');
const canvas = document.getElementById('sea');

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

async function boot() {
  const game = new BattleGame();
  const sound = new SoundDirector();
  status.textContent = 'Raising the land…';
  await nextFrame();
  let renderer;
  try {
    renderer = new ArmadaRenderer(canvas, game, sound, (s) => { status.textContent = `${s}…`; });
  } catch (err) {
    console.error(err);
    status.innerHTML = `<span class="error">The sea could not be drawn: ${String(err.message || err)}</span>`;
    return;
  }
  const hud = new Hud(document.getElementById('hud'), game, sound);
  sound.onChange = () => hud.update(true);
  const notice = 'Game Center matches are not available in the browser. The Admiral awaiteth thee still.';
  game.onQuickMatch = () => hud.showNotice(notice);
  game.onChallengeRival = () => hud.showNotice(notice);
  attachInput(canvas, renderer, () => sound.start());
  window.addEventListener('keydown', () => sound.start(), { once: true });

  // Drawable size: CSS size × device pixel ratio, capped at 2 like the iOS contentScaleFactor.
  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) renderer.gl.setSize(w, h, false);
    return [w, h];
  };

  let first = true;
  const frame = (now) => {
    const [w, h] = resize();
    renderer.draw(now / 1000, canvas.clientWidth, canvas.clientHeight, w, h);
    hud.update();
    if (first) {
      first = false;
      loading.classList.add('done');
      setTimeout(() => loading.remove(), 900);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  window.armada = { game, renderer, sound };
}

boot();
