// showcase.js — renders a single static-camera 3D scene of Armada's ocean, medieval war cogs,
// and harbour town behind the marketing overlay. No gameplay, no HUD, no camera controls.

import { BattleGame } from './play/src/game/battle.js';
import { ArmadaRenderer } from './play/src/render/renderer.js';

const canvas = document.getElementById('sea');

// Silent no-op sound stub so no AudioContext or synth worker is spawned on the landing page.
const silentSound = {
  soundEnabled: false,
  musicEnabled: false,
  hapticsEnabled: false,
  play() {},
  handle() {},
  update() {},
  start() {},
};

// Single cinematic waterline camera angle looking across the great cogs toward the harbour town.
const SHOWCASE_POSE = {
  target: [-1.0, 1.1, 14.0],
  yaw: 3.55,
  pitch: 0.13,
  distance: 18.5,
};

async function boot() {
  if (!canvas) return;
  const game = new BattleGame();
  game.restart('defender');
  game.randomizeFleet();
  game.startBattle();

  let renderer;
  try {
    renderer = new ArmadaRenderer(canvas, game, silentSound);
  } catch (err) {
    console.warn('WebGL2 showcase unavailable, falling back to static backdrop:', err);
    return;
  }

  renderer.showcaseMode = true;
  renderer.camera.autoOrbit = false;
  renderer.camera.home = SHOWCASE_POSE;
  renderer.camera.setPose(SHOWCASE_POSE);

  // Snap ships straight to their battle stations so the fleet is immediately framed on load.
  for (const ship of game.playerBoard.ships) {
    game.launched.add(ship.id);
  }
  renderer.poses.clear();

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      renderer.gl.setSize(w, h, false);
    }
    return [w, h];
  };

  let revealed = false;
  const frame = (now) => {
    const [w, h] = resize();
    renderer.camera.setPose(SHOWCASE_POSE);
    renderer.draw(now / 1000, canvas.clientWidth, canvas.clientHeight, w, h);
    if (!revealed) {
      revealed = true;
      canvas.classList.add('ready');
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot();
