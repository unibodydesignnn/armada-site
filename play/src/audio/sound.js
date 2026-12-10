// sound.js — port of SoundDirector.swift and Haptics.swift on Web Audio.
//   • a pool of one-shot voices with distance attenuation and stereo panning from the camera
//   • a reverb send for open-water space
//   • ambience loops (sea, wind, fires, crowd) whose levels follow the game state
//   • scheduled ambience (gulls, church bell, creaking hulls, screams and the alarm bell)
// Translates game cues into sound + haptics (navigator.vibrate where the device supports it).

import { sampleRate } from './synth.js';
import { rand, randomElement, clamp } from '../math.js';
import { GridLayout } from '../game/model.js';
import { Terrain } from '../world/terrain.js';

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v === 'true'; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, String(v)); } catch { /* private mode */ } },
};

const HAPTIC = {
  selection: [6], snap: [12], error: [20, 40, 20], success: [15, 60, 25],
  recoil: [30], miss: [10], hitDealt: [40], hitTaken: [80, 40, 30], sinkDealt: [60, 30, 120], sinkTaken: [200, 60, 80, 80, 60],
};

export class SoundDirector {
  constructor() {
    this._sound = store.get('armada.sound', true);
    this._music = store.get('armada.music', true);
    this._haptics = store.get('armada.haptics', true);
    this.ctx = null;
    this.ready = false;
    this.buffers = {};
    this.loopGains = {};
    this.loopLevels = {};
    this.listener = [0, 20, 40];
    this.listenerRight = [1, 0, 0];
    this.gullTimer = 4;
    this.screamTimer = 0;
    this.alarmTimer = 0;
    this.bellTimer = 25;
    this.creakTimer = 3;
    this.onChange = () => {};
  }

  get soundEnabled() { return this._sound; }
  set soundEnabled(v) { this._sound = v; store.set('armada.sound', v); this.applyMasterVolumes(); this.onChange(); }
  get musicEnabled() { return this._music; }
  set musicEnabled(v) { this._music = v; store.set('armada.music', v); this.applyMasterVolumes(); this.onChange(); }
  get hapticsEnabled() { return this._haptics; }
  set hapticsEnabled(v) { this._haptics = v; store.set('armada.haptics', v); this.onChange(); }

  /** Browsers only allow audio after a user gesture: call from the first pointer event. */
  start() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    this.sfx = ctx.createGain();
    // Reverb (largeHall, 18% wet): a synthetic decaying impulse.
    const conv = ctx.createConvolver();
    const len = Math.trunc(ctx.sampleRate * 2.8);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3) * Math.exp(-i / (ctx.sampleRate * 0.7));
    }
    conv.buffer = ir;
    const dry = ctx.createGain(), wet = ctx.createGain();
    dry.gain.value = 0.82;
    wet.gain.value = 0.18 * 2.2;
    this.sfx.connect(dry).connect(ctx.destination);
    this.sfx.connect(conv).connect(wet).connect(ctx.destination);
    const worker = new Worker(new URL('./synthWorker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => { this.install(e.data); worker.terminate(); };
  }

  makeBuffer(samples) {
    const buf = this.ctx.createBuffer(1, samples.length, sampleRate);
    buf.copyToChannel(samples, 0);
    return buf;
  }

  install(bank) {
    for (const [id, list] of Object.entries(bank.oneShots)) this.buffers[id] = list.map((s) => this.makeBuffer(s));
    for (const [id, samples] of Object.entries(bank.loops)) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.makeBuffer(samples);
      src.loop = true;
      const g = this.ctx.createGain();
      g.gain.value = 0;
      src.connect(g).connect(this.ctx.destination);
      src.start();
      this.loopGains[id] = g;
    }
    this.ready = true;
    this.applyMasterVolumes();
  }

  applyMasterVolumes() {
    if (!this.ctx) return;
    this.sfx.gain.value = this._sound ? 1 : 0;
    for (const [id, g] of Object.entries(this.loopGains)) {
      const enabled = id === 'music' ? this._music : this._sound;
      g.gain.value = enabled ? this.loopLevels[id] ?? 0 : 0;
    }
  }

  haptic(kind) {
    if (!this._haptics || !navigator.vibrate) return;
    try { navigator.vibrate(HAPTIC[kind] ?? [10]); } catch { /* unsupported */ }
  }

  /** Plays a one-shot. With a world position it is attenuated and panned relative to the camera. */
  play(id, position = null, volume = 1) {
    if (!this.ready || !this._sound) return;
    const list = this.buffers[id];
    const buf = list && randomElement(list);
    if (!buf) return;
    const ctx = this.ctx;
    let gain = volume, pan = 0;
    if (position) {
      const d = [position[0] - this.listener[0], position[1] - this.listener[1], position[2] - this.listener[2]];
      const dist = Math.hypot(d[0], d[1], d[2]);
      gain *= Math.min(Math.max(26 / (dist + 8), 0.12), 1.2);
      pan = dist > 1e-3 ? clamp((d[0] * this.listenerRight[0] + d[1] * this.listenerRight[1] + d[2] * this.listenerRight[2]) / dist, -1, 1) * 0.8 : 0;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = gain;
    const p = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    if (p) { p.pan.value = pan; src.connect(g).connect(p).connect(this.sfx); } else src.connect(g).connect(this.sfx);
    src.start();
  }

  setLoop(id, target, dt) {
    const current = this.loopLevels[id] ?? 0;
    const k = 1 - Math.exp(-dt * 1.5);
    this.loopLevels[id] = current + (target - current) * k;
    const g = this.loopGains[id];
    if (g) g.gain.value = (id === 'music' ? this._music : this._sound) ? this.loopLevels[id] : 0;
  }

  update(dt, position, right, windStrength, fires, inBattle, dread = 0) {
    this.listener = position;
    this.listenerRight = right;
    if (!this.ready) return;
    const height = Math.max(position[1], 1);
    const closeness = clamp(30 / height, 0.4, 1.3);
    this.setLoop('ocean', 0.32 * closeness, dt);
    this.setLoop('wind', 0.05 + 0.07 * windStrength, dt);
    this.setLoop('fire', Math.min(fires * 0.05, 0.45), dt);
    this.setLoop('music', (inBattle ? 0.16 : 0.24) * (1 - 0.6 * dread), dt);
    const town = [0, 1, 22];
    const td = Math.hypot(position[0] - town[0], position[1] - town[1], position[2] - town[2]);
    const townGain = Math.min(Math.max(26 / (td + 8), 0.3), 1.0);
    this.setLoop('crowd', 0.42 * dread * townGain, dt);

    const belfry = [1.6, 3, 25.2 + Terrain.townZ];
    if (dread > 0.04) {
      this.screamTimer -= dt;
      if (this.screamTimer <= 0) {
        this.screamTimer = rand(0.6, 1.6) * (2.6 - 2.3 * dread) * 2;
        this.play('scream', [rand(-16, 16), 1, rand(14, 32)], 0.25 + 0.45 * dread);
      }
      this.alarmTimer -= dt;
      if (this.alarmTimer <= 0) {
        this.alarmTimer = 4.5 - 3.2 * dread;
        this.play('alarm', belfry, 0.35 + 0.4 * dread);
      }
    } else {
      this.alarmTimer = 0;
    }
    this.gullTimer -= dt;
    if (this.gullTimer <= 0) {
      this.gullTimer = rand(5, 14);
      const spots = [[-6, 3, 30], [8, 4, 32], [0, 3, 0], [20, 3, -12], [-22, 3, -9]];
      const s = randomElement(spots);
      this.play('gull', [s[0] + rand(-4, 4), s[1], s[2] + rand(-4, 4)], 0.7);
    }
    this.bellTimer -= dt;
    if (this.bellTimer <= 0 && dread <= 0.04) {
      this.bellTimer = rand(55, 95);
      this.play('bell', belfry, 0.8);
    }
    this.creakTimer -= dt;
    if (this.creakTimer <= 0) {
      this.creakTimer = rand(3, 8);
      const g = GridLayout.player;
      this.play('creak', [g.minX + rand(0, 16.8), 0.5, g.minZ + rand(0, 16.8)], 0.5);
    }
  }

  /** Game cues → sound + haptics. */
  handle(cues) {
    for (const cue of cues) {
      const p = cue.p, by = cue.by;
      switch (cue.type) {
        case 'cannon': this.play('cannon', p, by === 'player' ? 1 : 0.8); if (by === 'player') this.haptic('recoil'); break;
        case 'arrows': this.play('arrows', p); break;
        case 'splash': this.play('splash', p); if (by === 'player') this.haptic('miss'); break;
        case 'hit': this.play('hit', p); this.play('cannon', p, 0.45); this.haptic(by === 'player' ? 'hitDealt' : 'hitTaken'); break;
        case 'sunk': this.play('hit', p); this.play('sink', p); this.haptic(by === 'player' ? 'sinkDealt' : 'sinkTaken'); break;
        case 'ignite': this.play('ignite', p); break;
        case 'burn': this.play('ignite', p, 0.7); this.play('hit', p, 0.5); if (cue.owner === 'player') this.haptic('hitTaken'); break;
        case 'scout': this.play('flare', [p[0], p[1] + 4, p[2]]); break;
        case 'sail': this.play('creak', p); this.play('splash', p, 0.35); break;
        case 'douse': this.play('steam', p); break;
        case 'pick': this.play('pick'); this.haptic('selection'); break;
        case 'dragStep': this.play('select', null, 0.4); this.haptic('selection'); break;
        case 'drop': this.play('drop'); this.haptic('snap'); break;
        case 'invalid': this.play('invalid'); this.haptic('error'); break;
        case 'rotate': this.play('creak', null, 0.6); this.haptic('snap'); break;
        case 'shuffle': this.play('shuffle'); this.haptic('snap'); break;
        case 'select': this.play('select', null, 0.6); this.haptic('selection'); break;
        case 'aim': this.play('aim', null, 0.5); this.haptic('selection'); break;
        case 'battleStart': this.play('hornStart'); this.haptic('success'); break;
        case 'yourTurn': this.play('chime', null, 0.35); break;
        case 'windChange': this.play('gust', null, 0.8); break;
        case 'victory': this.play('hornVictory'); this.haptic('success'); break;
        case 'defeat': this.play('hornDefeat'); this.haptic('sinkTaken'); break;
      }
    }
  }
}
