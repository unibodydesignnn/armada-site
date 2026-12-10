// particles.js — port of ParticleSystem.swift.
// CPU-simulated smoke and fire: chimney smoke, signal beacons, burning hit ships, gun smoke and
// impact bursts. Output is sorted back-to-front for premultiplied blending.

import { rand, mix3, lerp, smoothstep } from '../math.js';

const SMOKE = 0, FIRE = 1;
const jitter = (s) => [rand(-s, s), rand(-s, s), rand(-s, s)];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const ONE = [1, 1, 1];

function P(position, velocity, life, size0, size1, opacity, color, kind, seed, spin, buoyancy) {
  return { position, velocity, age: 0, life, size0, size1, opacity, color, kind, seed, spin, buoyancy };
}

export class ParticleSystem {
  constructor() {
    this.particles = [];
    this.accumulators = new Map();
    this.maxParticles = 6000;
    this.wind = [0.22, 0, 0.08];
  }

  emit(p) {
    if (this.particles.length < this.maxParticles) this.particles.push(p);
  }

  /** Continuous emitter keyed by `id`; emits `rate` particles per second. */
  stream(id, rate, dt, make) {
    let acc = (this.accumulators.get(id) ?? rand(0, 1)) + rate * dt;
    while (acc >= 1) {
      this.emit(make());
      acc -= 1;
    }
    this.accumulators.set(id, acc);
  }

  // MARK: Presets

  chimneySmoke(id, p, dt, dread = 0) {
    this.stream(id, 0.5 + 2.0 * dread, dt, () => P(add(p, jitter(0.03)), add([0, 0.18 + 0.15 * dread, 0], jitter(0.03)), rand(4, 6),
      0.07, rand(0.35, 0.5) * (1 + dread), 0.22 + 0.25 * dread, mix3([0.55, 0.53, 0.53], [0.16, 0.15, 0.14], dread),
      SMOKE, rand(0, 1), rand(-0.3, 0.3), 0.02));
  }

  bonfire(id, p, dt, scale = 1) {
    this.stream(id, 16 * scale, dt, () => P(add(p, jitter(0.04 * scale)), add([0, rand(0.4, 0.8), 0], jitter(0.06)), rand(0.35, 0.6),
      rand(0.1, 0.16) * scale, 0.03 * scale, 1, ONE, FIRE, rand(0, 1), rand(-2, 2), 0.6));
    this.stream(id + 50000, 3.5 * scale, dt, () => P(add(add(p, [0, 0.2 * scale, 0]), jitter(0.05)), add([0, 0.35, 0], jitter(0.05)),
      rand(5, 8), 0.12 * scale, rand(0.8, 1.2) * scale, 0.55, [0.14, 0.13, 0.12], SMOKE, rand(0, 1), rand(-0.4, 0.4), 0.05));
  }

  shipFire(id, p, dt, scale = 1, smoke = 1) {
    const s = Math.max(scale, 0.05);
    this.stream(id, 30 * s, dt, () => P(add(p, [rand(-0.25, 0.25) * s, rand(0.05, 0.2), rand(-0.25, 0.25) * s]),
      add([0, rand(0.8, 1.4), 0], jitter(0.12)), rand(0.45, 0.85), rand(0.5, 0.75) * s, 0.1, 2.4, ONE, FIRE, rand(0, 1), rand(-2, 2), 0.8));
    this.stream(id + 150000, 6 * s, dt, () => P(add(add(p, [0, 0.25 * s, 0]), jitter(0.1)), [0, 0.3, 0], rand(0.5, 0.8),
      0.9 * s, 0.6 * s, 0.22, ONE, FIRE, rand(0, 1), rand(-1, 1), 0.2));
    this.stream(id + 50000, 3 * s * smoke, dt, () => P(add(add(p, [0, 0.3 * s, 0]), jitter(0.08)), add([0, rand(0.4, 0.6), 0], jitter(0.05)),
      rand(6, 9), 0.18 * s, rand(1.0, 1.6) * s, 0.55, [0.09, 0.085, 0.08], SMOKE, rand(0, 1), rand(-0.4, 0.4), 0.05));
    this.stream(id + 100000, 0.6 * s, dt, () => P(add(p, jitter(0.12)), add([0, 1.4, 0], jitter(0.5)), rand(0.7, 1.2),
      0.28 * s, 0.04, 1.3, [1.0, 0.7, 0.35], FIRE, rand(0, 1), rand(-2, 2), 0.2));
  }

  houseFire(id, p, dt, heat) {
    const h = Math.max(heat, 0.05);
    this.stream(id, 26 * h, dt, () => P(add(p, [rand(-0.35, 0.35), rand(-0.1, 0.15), rand(-0.3, 0.3)]),
      add([0, rand(0.5, 1.0), 0], jitter(0.12)), rand(0.4, 0.8), rand(0.28, 0.46) * (0.6 + 0.6 * h), 0.06, 1.15, ONE, FIRE,
      rand(0, 1), rand(-2, 2), 0.7));
    this.stream(id + 70000, 4.5 * h, dt, () => P(add(add(p, [0, 0.35, 0]), jitter(0.2)), add([0, rand(0.45, 0.7), 0], jitter(0.06)),
      rand(7, 11), 0.25, rand(1.4, 2.2) * (0.6 + 0.5 * h), 0.6, [0.08, 0.075, 0.07], SMOKE, rand(0, 1), rand(-0.3, 0.3), 0.06));
    this.stream(id + 140000, 0.25 * h, dt, () => P(add(p, jitter(0.2)), add([0, 1.6, 0], jitter(0.6)), rand(0.8, 1.4),
      0.4, 0.05, 1.3, [1.0, 0.7, 0.35], FIRE, rand(0, 1), rand(-2, 2), 0.2));
  }

  gunSmoke(p) {
    for (let i = 0; i < 14; i++) {
      this.emit(P(add(p, jitter(0.08)), add(jitter(0.45), [0, 0.2, 0]), rand(2.0, 3.5), 0.12, rand(0.5, 0.8), 0.5,
        [0.75, 0.74, 0.72], SMOKE, rand(0, 1), rand(-0.5, 0.5), 0.03));
    }
    for (let i = 0; i < 6; i++) {
      this.emit(P(add(p, jitter(0.05)), jitter(0.8), rand(0.1, 0.2), 0.22, 0.1, 1, ONE, FIRE, rand(0, 1), 0, 0));
    }
  }

  impact(p, hit) {
    if (hit) {
      for (let i = 0; i < 24; i++) {
        this.emit(P(add(add(p, [0, 0.4, 0]), jitter(0.12)), add(jitter(1.0), [0, 0.9, 0]), rand(0.3, 0.7), rand(0.18, 0.3), 0.05, 1,
          ONE, FIRE, rand(0, 1), rand(-2, 2), 0.3));
      }
      for (let i = 0; i < 14; i++) {
        this.emit(P(add(add(p, [0, 0.5, 0]), jitter(0.15)), add(jitter(0.5), [0, 0.5, 0]), rand(3, 5), 0.2, rand(0.9, 1.3), 0.6,
          [0.12, 0.11, 0.1], SMOKE, rand(0, 1), rand(-0.5, 0.5), 0.04));
      }
    } else {
      for (let i = 0; i < 10; i++) {
        this.emit(P(add(add(p, [0, 0.3, 0]), jitter(0.2)), add(jitter(0.35), [0, 0.3, 0]), rand(1.2, 2.0), 0.15, rand(0.5, 0.7), 0.28,
          [0.85, 0.9, 0.92], SMOKE, rand(0, 1), rand(-0.5, 0.5), -0.1));
      }
    }
  }

  scoutFlare(p, found) {
    const top = add(p, [0, 4.5, 0]);
    const col = found ? [1.0, 0.75, 0.3] : [0.8, 0.9, 1.0];
    for (let i = 0; i < 30; i++) {
      this.emit(P(add(top, jitter(0.2)), add(jitter(1.6), [0, 0.4, 0]), rand(0.6, 1.2), rand(0.15, 0.3), 0.04, found ? 1.2 : 0.7, col,
        FIRE, rand(0, 1), rand(-2, 2), -0.6));
    }
    for (let i = 0; i < 10; i++) {
      this.emit(P(add(top, jitter(0.3)), jitter(0.3), rand(3, 5), 0.3, rand(1.0, 1.5), 0.25, [0.8, 0.8, 0.82], SMOKE,
        rand(0, 1), rand(-0.4, 0.4), 0.0));
    }
  }

  steam(p) {
    for (let i = 0; i < 26; i++) {
      this.emit(P(add(p, jitter(0.5)), add([0, rand(0.4, 0.9), 0], jitter(0.15)), rand(2.0, 3.5), 0.2, rand(0.8, 1.2), 0.45,
        [0.92, 0.94, 0.96], SMOKE, rand(0, 1), rand(-0.5, 0.5), 0.08));
    }
  }

  // MARK: Simulation

  update(dt) {
    const list = this.particles;
    const w = this.wind;
    let i = 0;
    while (i < list.length) {
      const p = list[i];
      p.age += dt;
      if (p.age >= p.life) {
        list[i] = list[list.length - 1];
        list.pop();
        continue;
      }
      const drift = p.kind === SMOKE ? 0.6 : 0.15;
      const v = p.velocity;
      v[0] += (w[0] * drift - v[0] * 0.35) * dt;
      v[1] += (w[1] * drift - v[1] * 0.35) * dt + p.buoyancy * dt;
      v[2] += (w[2] * drift - v[2] * 0.35) * dt;
      p.position[0] += v[0] * dt;
      p.position[1] += v[1] * dt;
      p.position[2] += v[2] * dt;
      i += 1;
    }
  }

  /** Fills posSize / color / params Float32Arrays (back to front); returns the count. */
  fill(cam, posSize, color, params) {
    const list = this.particles;
    for (const p of list) {
      const dx = p.position[0] - cam[0], dy = p.position[1] - cam[1], dz = p.position[2] - cam[2];
      p._d = dx * dx + dy * dy + dz * dz;
    }
    list.sort((a, b) => b._d - a._d);
    const n = Math.min(list.length, posSize.length / 4);
    for (let i = 0; i < n; i++) {
      const p = list[i];
      const t = p.age / p.life;
      const size = lerp(p.size0, p.size1, p.kind === SMOKE ? Math.sqrt(t) : t);
      const fade = smoothstep(0, 0.12, t) * Math.pow(1 - t, p.kind === SMOKE ? 1.3 : 0.7);
      posSize[i * 4] = p.position[0]; posSize[i * 4 + 1] = p.position[1]; posSize[i * 4 + 2] = p.position[2]; posSize[i * 4 + 3] = size;
      color[i * 4] = p.color[0]; color[i * 4 + 1] = p.color[1]; color[i * 4 + 2] = p.color[2]; color[i * 4 + 3] = p.opacity * fade;
      params[i * 4] = p.kind; params[i * 4 + 1] = p.seed * 6.28 + p.spin * p.age; params[i * 4 + 2] = p.seed; params[i * 4 + 3] = 0;
    }
    return n;
  }
}
