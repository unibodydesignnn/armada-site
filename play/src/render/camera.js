// camera.js — port of OrbitCamera.swift: orbit camera with pan, pinch-zoom, idle drift and a
// glide back to its home view.

import { clamp, lookAt, perspective } from '../math.js';

export class OrbitCamera {
  constructor() {
    this.target = [0, 0, 13.4];
    this.yaw = 0.18;
    this.pitch = 0.62;
    this.distance = 40;
    this.minDistance = 8;
    this.maxDistance = 110;
    this.autoOrbit = false;
    this.idleTime = 0;
    this.home = null;   // { target, yaw, pitch, distance }
    this.glide = null;  // 0…1 progress while returning home
  }

  get position() {
    const cp = Math.cos(this.pitch);
    return [
      this.target[0] + this.distance * cp * Math.sin(this.yaw),
      this.target[1] + this.distance * Math.sin(this.pitch),
      this.target[2] + this.distance * cp * Math.cos(this.yaw),
    ];
  }

  orbit(dx, dy) {
    this.yaw -= dx * 0.008;
    this.pitch = clamp(this.pitch + dy * 0.006, 0.12, 1.4);
    this.idleTime = 0;
    this.glide = null;
  }

  /** Slides the focus point across the sea so the ground follows the finger. */
  pan(dx, dy, viewW, viewH) {
    if (!(viewH > 0)) return;
    const aspect = viewW / viewH;
    const worldPerPoint = (2 * this.distance * Math.tan(this.fovY(aspect) * 0.5)) / viewH;
    const right = [Math.cos(this.yaw), 0, -Math.sin(this.yaw)];
    const away = [-Math.sin(this.yaw), 0, -Math.cos(this.yaw)];
    const foreshorten = 1 / Math.max(Math.sin(this.pitch), 0.35);
    for (let i = 0; i < 3; i++) {
      this.target[i] -= right[i] * dx * worldPerPoint;
      this.target[i] += away[i] * dy * worldPerPoint * foreshorten;
    }
    this.target[0] = clamp(this.target[0], -32, 32);
    this.target[2] = clamp(this.target[2], -38, 46);
    this.idleTime = 0;
    this.glide = null;
  }

  zoom(scale) {
    if (!(scale > 0)) return;
    this.distance = clamp(this.distance / scale, this.minDistance, this.maxDistance);
    this.idleTime = 0;
    this.glide = null;
  }

  setHome() { this.home = { target: this.target.slice(), yaw: this.yaw, pitch: this.pitch, distance: this.distance }; }

  /** Glides back to the home view; any touch interrupts it. */
  recenter() {
    if (!this.home) return;
    this.glide = 0;
  }

  setPose(h) {
    this.target = h.target.slice();
    this.yaw = h.yaw;
    this.pitch = h.pitch;
    this.distance = h.distance;
  }

  advanceGlide(dt) {
    if (this.glide == null || !this.home) return;
    const h = this.home;
    const g = Math.min(this.glide + dt / 0.9, 1);
    const k = 1 - Math.exp(-dt * 6);
    for (let i = 0; i < 3; i++) this.target[i] += (h.target[i] - this.target[i]) * k;
    let dyaw = (h.yaw - this.yaw) % (2 * Math.PI);
    if (dyaw > Math.PI) dyaw -= 2 * Math.PI;
    if (dyaw < -Math.PI) dyaw += 2 * Math.PI;
    this.yaw += dyaw * k;
    this.pitch += (h.pitch - this.pitch) * k;
    this.distance += (h.distance - this.distance) * k;
    if (g >= 1) {
      this.setPose(h);
      this.glide = null;
    } else {
      this.glide = g;
    }
  }

  update(dt) {
    this.advanceGlide(dt);
    this.idleTime += dt;
    if (this.autoOrbit && this.idleTime > 4) {
      const ease = clamp((this.idleTime - 4) / 3, 0, 1);
      this.yaw += dt * 0.07 * ease;
    }
  }

  /** Keeps the battle framed in portrait by widening the vertical FOV. */
  fovY(aspect) {
    const base = (40 * Math.PI) / 180;
    if (!(aspect < 1)) return base;
    const horizontalHalf = (24 * Math.PI) / 180;
    return Math.min(2 * Math.atan(Math.tan(horizontalHalf) / aspect), (75 * Math.PI) / 180);
  }

  viewMatrix() { return lookAt(this.position, this.target, [0, 1, 0]); }

  projectionMatrix(aspect) { return perspective(this.fovY(aspect), aspect, 0.1, 6000); }
}
