// oceanSim.js — port of OceanSimulation.swift. Drives the GPU FFT ocean (shaders/ocean.js)
// through three.js render targets. Produces a displacement map and a slope/foam map, both
// mip-mapped, every frame, plus a 64×64 CPU readback for the buoyancy of ships, pegs and wreckage.

import * as THREE from '../../vendor/three.module.js';
import { OCEAN_VS, OCEAN_INIT_FS, OCEAN_TIME_FS, OCEAN_FFT_FS, OCEAN_COMBINE_FS, OCEAN_READBACK_FS } from '../shaders/ocean.js';

const N = 256;
const LOG2N = 8;

export class OceanSimulation {
  static resolution = N;
  static readbackLevel = 2;
  static readbackSize = N >> 2;

  constructor(renderer) {
    this.renderer = renderer;
    this.settings = {
      patchSize: 128,
      windSpeed: 6.5,
      windDirection: (() => { const l = Math.hypot(1, 0.35); return [1 / l, 0.35 / l]; })(),
      fetch: 40000,
      gamma: 3.3,
      shortWaveDamping: 0.08,
      amplitudeGain: 1.5,
      choppiness: 1.25,
      foamHalfLife: 0.9,
      foamThreshold: 0.62,
      foamGain: 2.2,
    };
    this.needsSpectrumInit = true;

    this.hasFloatRT = renderer.extensions.has('EXT_color_buffer_float');
    const rtType = this.hasFloatRT ? THREE.FloatType : THREE.HalfFloatType;
    const float = (count = 1) => {
      const rt = new THREE.WebGLRenderTarget(N, N, {
        count, type: rtType, format: THREE.RGBAFormat, depthBuffer: false,
        minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false,
      });
      return rt;
    };
    this.h0 = float(1);
    this.spectrum = float(2);
    this.ping = float(2);
    this.pong = float(2);
    this.combine = [0, 1].map(() => {
      const rt = new THREE.WebGLRenderTarget(N, N, {
        count: 2, type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false,
        wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
        minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true,
      });
      for (const t of rt.textures) {
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.minFilter = THREE.LinearMipmapLinearFilter;
        t.magFilter = THREE.LinearFilter;
        t.generateMipmaps = true;
        t.anisotropy = 8;
      }
      return rt;
    });
    this.current = 0;
    const rb = OceanSimulation.readbackSize;
    this.readbackRT = new THREE.WebGLRenderTarget(rb, rb, {
      type: rtType, format: THREE.RGBAFormat, depthBuffer: false,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    });
    this.readback = new Float32Array(rb * rb * 4);
    this.readbackHalf = this.hasFloatRT ? null : new Uint16Array(rb * rb * 4);

    this.params = {
      uSpectrum: { value: new THREE.Vector4() },
      uWind: { value: new THREE.Vector4() },
      uSim: { value: new THREE.Vector4() },
      uExtra: { value: new THREE.Vector4() },
    };
    const mat = (fs, extra = {}) => new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: OCEAN_VS, fragmentShader: fs,
      uniforms: { ...this.params, ...extra }, depthTest: false, depthWrite: false,
    });
    this.initMat = mat(OCEAN_INIT_FS);
    this.timeMat = mat(OCEAN_TIME_FS, { uH0: { value: this.h0.texture } });
    this.fftMat = mat(OCEAN_FFT_FS, {
      uInA: { value: null }, uInB: { value: null }, uHorizontal: { value: 1 }, uSubSize: { value: 2 },
    });
    this.combineMat = mat(OCEAN_COMBINE_FS, { uSpatialA: { value: null }, uSpatialB: { value: null }, uPrevNormalFoam: { value: null } });
    this.readbackMat = mat(OCEAN_READBACK_FS, { uDisp: { value: null } });

    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new THREE.Mesh(tri, this.initMat);
    this.quad.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(this.quad);
    this.camera = new THREE.Camera();
  }

  get displacement() { return this.combine[this.current].textures[0]; }
  get normalFoam() { return this.combine[this.current].textures[1]; }

  pass(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.camera);
  }

  update(time, dt) {
    const s = this.settings;
    this.params.uSpectrum.value.set(s.patchSize, s.windSpeed, s.fetch, s.gamma);
    this.params.uWind.value.set(s.windDirection[0], s.windDirection[1], s.shortWaveDamping, s.amplitudeGain);
    const decay = Math.pow(0.5, dt / Math.max(s.foamHalfLife, 1e-3));
    this.params.uSim.value.set(time, s.choppiness, decay, s.foamThreshold);
    this.params.uExtra.value.set(s.foamGain, dt, 0, 0);

    if (this.needsSpectrumInit) {
      this.pass(this.initMat, this.h0);
      this.needsSpectrumInit = false;
    }
    this.pass(this.timeMat, this.spectrum);

    // Rows then columns: 8 Stockham stages each.
    let src = this.spectrum;
    let dst = this.ping;
    const u = this.fftMat.uniforms;
    for (let dir = 1; dir >= 0; dir--) {
      for (let st = 0; st < LOG2N; st++) {
        u.uInA.value = src.textures[0];
        u.uInB.value = src.textures[1];
        u.uHorizontal.value = dir;
        u.uSubSize.value = 2 << st;
        this.pass(this.fftMat, dst);
        src = dst;
        dst = dst === this.ping ? this.pong : this.ping;
      }
    }

    const previous = this.current;
    const next = 1 - this.current;
    const c = this.combineMat.uniforms;
    c.uSpatialA.value = src.textures[0];
    c.uSpatialB.value = src.textures[1];
    c.uPrevNormalFoam.value = this.combine[previous].textures[1];
    this.pass(this.combineMat, this.combine[next]); // three generates the mip chains after this pass
    this.current = next;

    this.readbackMat.uniforms.uDisp.value = this.combine[next].textures[0];
    this.pass(this.readbackMat, this.readbackRT);
    const rb = OceanSimulation.readbackSize;
    if (this.hasFloatRT) {
      this.renderer.readRenderTargetPixels(this.readbackRT, 0, 0, rb, rb, this.readback);
    } else {
      this.renderer.readRenderTargetPixels(this.readbackRT, 0, 0, rb, rb, this.readbackHalf);
      const fromHalf = THREE.DataUtils.fromHalfFloat;
      for (let i = 0; i < this.readbackHalf.length; i++) {
        this.readback[i] = fromHalf(this.readbackHalf[i]);
      }
    }
  }

  /** Bilinearly sampled displacement (ocean metres) at an ocean-space uv (tiles every 1.0). */
  displacementAt(u, v) {
    const n = OceanSimulation.readbackSize;
    const d = this.readback;
    const fx = (u - Math.floor(u)) * n - 0.5;
    const fy = (v - Math.floor(v)) * n - 0.5;
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = fx - x0, ty = fy - y0;
    const at = (x, y, k) => d[((((y % n) + n) % n) * n + (((x % n) + n) % n)) * 4 + k];
    const out = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const a = at(x0, y0, k) + (at(x0 + 1, y0, k) - at(x0, y0, k)) * tx;
      const b = at(x0, y0 + 1, k) + (at(x0 + 1, y0 + 1, k) - at(x0, y0 + 1, k)) * tx;
      out[k] = a + (b - a) * ty;
    }
    return out;
  }
}
