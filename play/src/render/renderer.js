// renderer.js — port of ArmadaRenderer.swift on three.js (WebGL2).
//
// Frame:
//   0. Ocean   – FFT → displacement + slope/foam maps, low-mip CPU readback for buoyancy
//   1. Shadow  – sun shadow map of all opaque geometry
//   2. Scene   – sky + opaque world (terrain, town, visible ships, crews, pegs, effects) → colour + distance
//   3. Copy    – scene colour snapshot for refraction
//   4. Water   – infinite ocean (SSR, foam) + enemy silhouettes + highlights + sea labels + particles
//   5. Bloom   – prefilter + 13-tap down / tent up chain
//   6. Grade   – exposure, ACES, colour grade, vignette → LDR
//   7. FXAA    – edge anti-aliasing (and sRGB encoding) onto the canvas
// three.js is used as the WebGL layer: render targets, MRT, instancing and raw GLSL materials.

import * as THREE from '../../vendor/three.module.js';
import {
  smoothstep, clamp, chain, translation, rotationX, rotationY, rotationZ, scaling, scaling3, mul, invert,
  lookAt, orthographic, transform4, normalize, mix3, SeededRandom, randomElement, dist2, dot2,
} from '../math.js';
import { MESH_VS, OPAQUE_FS, SHADOW_VS, SHADOW_FS, SKY_FS, SILHOUETTE_VS, HIGHLIGHT_FS, SILHOUETTE_FS } from '../shaders/scene.js';
import { WATER_GRID_VS, WATER_SKIRT_VS, WATER_FS, SEA_LABEL_VS, SEA_LABEL_FS } from '../shaders/water.js';
import {
  PARTICLE_VS, PARTICLE_FS, FULLSCREEN_VS, BLOOM_PREFILTER_FS, BLOOM_DOWN_FS, BLOOM_UP_FS, COPY_FS, POST_COMPOSITE_FS, FXAA_FS,
} from '../shaders/post.js';
import { OceanSimulation } from './oceanSim.js';
import { OrbitCamera } from './camera.js';
import { SeaMenu } from './seaMenu.js';
import { Terrain } from '../world/terrain.js';
import { buildTown } from '../world/town.js';
import { buildShip } from '../world/ships.js';
import * as Figures from '../world/figures.js';
import { MeshBuilder, Surface } from '../world/meshBuilder.js';
import { ParticleSystem } from '../world/particles.js';
import { Board, GridLayout, key, unkey, isSunk, reveal, eq } from '../game/model.js';

const SHADOW_MAP_SIZE = 2048;
const WATER_RESOLUTION = 416;
const WATER_SPAN = 190;
const BLOOM_LEVELS = 5;
const INSTANCE_FLOATS = 24;
const MAX_PARTICLES = 6000;

const I4 = [1, 1, 1, 0];
const E4 = [1, 0, 0, 0];

// ---------------------------------------------------------------------------------------------
// GPU helpers
// ---------------------------------------------------------------------------------------------

function meshAttributes(data) {
  return {
    position: new THREE.BufferAttribute(data.position, 3),
    aNormal: new THREE.BufferAttribute(data.normal, 4),
    aUV: new THREE.BufferAttribute(data.uv, 4),
    aColor: new THREE.BufferAttribute(data.color, 4),
    index: new THREE.BufferAttribute(data.index, 1),
  };
}

/** One instanced draw of a mesh (an RHIMesh + its instance buffer). */
class Batch {
  constructor(attrs, material, scene) {
    this.attrs = attrs;
    this.capacity = 0;
    this.geometry = null;
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  ensure(n) {
    if (n <= this.capacity) return;
    const cap = Math.max(n, this.capacity * 2, 4);
    const g = new THREE.InstancedBufferGeometry();
    for (const name of ['position', 'aNormal', 'aUV', 'aColor']) g.setAttribute(name, this.attrs[name]);
    g.setIndex(this.attrs.index);
    const buf = new THREE.InstancedInterleavedBuffer(new Float32Array(cap * INSTANCE_FLOATS), INSTANCE_FLOATS, 1);
    buf.setUsage(THREE.DynamicDrawUsage);
    ['iM0', 'iM1', 'iM2', 'iM3', 'iTint', 'iExtra'].forEach((name, i) => {
      g.setAttribute(name, new THREE.InterleavedBufferAttribute(buf, 4, i * 4));
    });
    if (this.geometry) this.geometry.dispose();
    this.geometry = g;
    this.buffer = buf;
    this.mesh.geometry = g;
    this.capacity = cap;
  }

  set(list) {
    const n = list ? list.length / INSTANCE_FLOATS : 0;
    this.mesh.visible = n > 0;
    if (!n) return;
    this.ensure(n);
    this.buffer.array.set(list);
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, n * INSTANCE_FLOATS);
    this.buffer.needsUpdate = true;
    this.geometry.instanceCount = n;
  }
}

/** Per-frame instance lists, keyed by mesh name. */
class DrawList {
  constructor() { this.map = new Map(); }
  add(name, m, tint = I4, extra = E4) {
    let a = this.map.get(name);
    if (!a) { a = []; this.map.set(name, a); }
    for (let i = 0; i < 16; i++) a.push(m[i]);
    a.push(tint[0], tint[1], tint[2], tint[3], extra[0], extra[1], extra[2], extra[3]);
  }
  get(name) { return this.map.get(name); }
  get isEmpty() { return this.map.size === 0; }
}

const heading = (yaw) => [Math.cos(yaw), -Math.sin(yaw)];
function angleDelta(a, b) {
  let d = (b - a) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

export class ArmadaRenderer {
  constructor(canvas, game, sound, onProgress = () => {}) {
    this.canvas = canvas;
    this.game = game;
    this.sound = sound;
    this.camera = new OrbitCamera();

    const gl = new THREE.WebGLRenderer({
      canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance',
    });
    gl.autoClear = false;
    gl.setPixelRatio(1);
    const hasFloatRT = gl.extensions.has('EXT_color_buffer_float');
    const hasHalfFloatRT = hasFloatRT || gl.extensions.has('EXT_color_buffer_half_float');
    if (!hasHalfFloatRT) {
      throw new Error('This browser cannot render to floating-point targets.');
    }
    this.floatRTType = hasFloatRT ? THREE.FloatType : THREE.HalfFloatType;
    this.gl = gl;
    this.dummyCamera = new THREE.Camera();

    // Look
    this.sunDirection = normalize([-0.42, 0.78, -0.62]);
    this.sunIntensity = 2.6;
    this.sunColor = [1.0, 0.86, 0.68];
    this.waterAbsorption = [1.1, 0.42, 0.26];
    this.waterScatter = [0.008, 0.045, 0.07, 1.0];
    this.oceanMetresPerUnit = 5.3;
    this.verticalExaggeration = 1.0;

    this.time = 0;
    this.lastTimestamp = 0;
    this.lastInvViewProj = invert([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    this.dread = 0;
    this.houseHeat = [];
    const preview = new URLSearchParams(location.search).get('previewDread');
    this.dreadOverride = preview != null ? parseFloat(preview) : null;
    this.poses = new Map();
    this.particles = new ParticleSystem();
    this.dragging = false;
    this.showcaseMode = false;
    this.voyages = new Map();
    this.shownPose = new Map();
    this.aimedPose = new Map();
    this.placementStart = 0;
    this.wasPlacement = false;
    this.homePlacement = false;
    this.debrisBorn = new Map();
    this.npcs = [];
    this.menuSideView = false;
    this.menuView = false;
    this.homeRole = 'defender';

    // Frame uniforms shared by every material (FrameUniforms in Swift).
    this.F = {
      viewProj: new THREE.Matrix4(), invViewProj: new THREE.Matrix4(), lightViewProj: new THREE.Matrix4(),
      cameraPos: new THREE.Vector4(), sunDir: new THREE.Vector4(), sunColor: new THREE.Vector4(), screen: new THREE.Vector4(),
      ocean: new THREE.Vector4(), waterAbsorb: new THREE.Vector4(), waterScatter: new THREE.Vector4(), terrain: new THREE.Vector4(),
      gridPlayer: new THREE.Vector4(), gridEnemy: new THREE.Vector4(), cursor: new THREE.Vector4(), waterGrid: new THREE.Vector4(),
      cameraRight: new THREE.Vector4(), cameraUp: new THREE.Vector4(), mood: new THREE.Vector4(),
    };

    this.ocean = new OceanSimulation(gl);

    // ---- World content ----
    onProgress('Raising the land');
    const terrain = Terrain.build();
    onProgress('Building the town');
    this.town = buildTown();
    onProgress('Laying down the keels');
    this.shipModels = [1, 2, 3, 4].map((n) => buildShip(n));
    this.meshes = new Map();
    const addMesh = (name, data) => this.meshes.set(name, meshAttributes(data));
    addMesh('terrain', terrain.mesh);
    addMesh('town', this.town.mesh);
    addMesh('sails', this.town.windmillSails);
    this.shipModels.forEach((m, i) => addMesh(`cog${i + 1}`, m.mesh));
    addMesh('soldier', Figures.soldier());
    addMesh('villager', Figures.villager());
    addMesh('peg', Figures.peg());
    addMesh('debris', Figures.debris());
    addMesh('ball', Figures.cannonball());
    addMesh('splash', Figures.splash());

    const h = terrain.height;
    const half = new Uint16Array(h.data.length);
    for (let i = 0; i < h.data.length; i++) half[i] = THREE.DataUtils.toHalfFloat(h.data[i]);
    this.heightTexture = new THREE.DataTexture(half, h.size, h.size, THREE.RedFormat, THREE.HalfFloatType);
    this.heightTexture.minFilter = this.heightTexture.magFilter = THREE.LinearFilter;
    this.heightTexture.wrapS = this.heightTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.heightTexture.needsUpdate = true;

    const cellTex = () => {
      const t = new THREE.DataTexture(new Uint8Array(Board.size * Board.size * 4), Board.size, Board.size, THREE.RGBAFormat);
      t.minFilter = t.magFilter = THREE.NearestFilter;
      t.needsUpdate = true;
      return t;
    };
    this.enemyCells = cellTex();
    this.playerCells = cellTex();

    // ---- Render targets ----
    this.shadowRT = new THREE.WebGLRenderTarget(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, { depthBuffer: true, type: THREE.UnsignedByteType });
    this.shadowRT.depthTexture = new THREE.DepthTexture(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, THREE.FloatType);
    this.shadowRT.depthTexture.compareFunction = THREE.LessCompare;
    this.shadowRT.depthTexture.minFilter = this.shadowRT.depthTexture.magFilter = THREE.LinearFilter;
    this.targets = null;

    // ---- Materials ----
    onProgress('Mixing the paints');
    this.buildMaterials();
    this.buildScenes();

    this.spawnTownsfolk();
    const halfGrid = Board.size * GridLayout.player.cell * 0.5;
    this.camera.target = [GridLayout.player.minX + halfGrid, 0, GridLayout.player.minZ + halfGrid];
    this.fleetDistance = this.camera.distance;
    this.fleetPitch = this.camera.pitch;
    this.fleetYaw = this.camera.yaw;
    this.camera.setHome();
    onProgress('Writing upon the water');
    this.setUpSeaMenu();
    this.meshes.set('title', meshAttributes(this.seaMenu.titleIslands.mesh));
    this.opaqueBatch('title');
    game.muzzleProvider = (side) => this.muzzle(side);
  }

  // MARK: Setup

  buildMaterials() {
    const F = this.F;
    const raw = (vs, fs, uniforms = {}, opts = {}) => new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: vs, fragmentShader: fs,
      uniforms: { f: { value: F }, ...uniforms }, ...opts,
    });
    const shadowTex = { value: this.shadowRT.depthTexture };
    const nf = { value: null };
    this.uNormalFoam = nf;
    this.uDisp = { value: null };
    this.uSceneColor = { value: null };
    this.uSceneDist = { value: null };
    const height = { value: this.heightTexture };

    this.mat = {
      sky: raw(FULLSCREEN_VS.replace('gl_Position = vec4(position.xy, 0.0, 1.0);', 'gl_Position = vec4(position.xy, 1.0, 1.0);'),
        SKY_FS, {}, { depthTest: false, depthWrite: false }),
      opaque: raw(MESH_VS, OPAQUE_FS, { uNormalFoam: nf, uShadowMap: shadowTex }, { side: THREE.FrontSide, depthFunc: THREE.LessDepth }),
      shadow: raw(SHADOW_VS, SHADOW_FS, {}, {
        side: THREE.DoubleSide, colorWrite: false, depthFunc: THREE.LessDepth, polygonOffset: true, polygonOffsetFactor: 2.5, polygonOffsetUnits: 1.5,
      }),
      waterGrid: raw(WATER_GRID_VS, WATER_FS, {
        uDisp: this.uDisp, uHeightMap: height, uNormalFoam: nf, uSceneColor: this.uSceneColor, uSceneDist: this.uSceneDist,
        uShadowMap: shadowTex, uEnemyCells: { value: this.enemyCells }, uPlayerCells: { value: this.playerCells },
      }, { side: THREE.FrontSide, depthFunc: THREE.LessDepth }),
      silhouettePrepass: raw(SILHOUETTE_VS, SILHOUETTE_FS, {}, { side: THREE.FrontSide, colorWrite: false, depthFunc: THREE.LessDepth }),
      silhouette: raw(SILHOUETTE_VS, SILHOUETTE_FS, {}, {
        side: THREE.FrontSide, depthWrite: false, depthFunc: THREE.LessEqualDepth,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      }),
      highlight: raw(SILHOUETTE_VS, HIGHLIGHT_FS, {}, {
        side: THREE.FrontSide, depthWrite: false, depthFunc: THREE.LessEqualDepth,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
        blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
        polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      }),
      particles: raw(PARTICLE_VS, PARTICLE_FS, { uSceneDist: this.uSceneDist }, {
        side: THREE.DoubleSide, depthWrite: false, depthFunc: THREE.LessDepth,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      }),
    };
    this.mat.waterSkirt = raw(WATER_SKIRT_VS, WATER_FS, this.mat.waterGrid.uniforms, { side: THREE.FrontSide, depthFunc: THREE.LessDepth });
    this.labelMaterial = () => raw(SEA_LABEL_VS, SEA_LABEL_FS, {
      uDisp: this.uDisp, uHeightMap: height, uGlyphs: { value: null },
      uRect: { value: new THREE.Vector4() }, uStyle: { value: new THREE.Vector4() }, uAxis: { value: new THREE.Vector4(1, 0, 0, 0) },
    }, {
      side: THREE.DoubleSide, depthWrite: false, depthFunc: THREE.LessEqualDepth,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });

    const fs = (frag, uniforms = {}, opts = {}) => new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN_VS, fragmentShader: frag,
      uniforms: { uSrc: { value: null }, uParams: { value: new THREE.Vector4() }, ...uniforms },
      depthTest: false, depthWrite: false, ...opts,
    });
    this.post = {
      copy: fs(COPY_FS),
      prefilter: fs(BLOOM_PREFILTER_FS),
      down: fs(BLOOM_DOWN_FS),
      up: fs(BLOOM_UP_FS, {}, {
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
        blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
      }),
      composite: fs(POST_COMPOSITE_FS, { f: { value: F }, uHdr: { value: null }, uBloom: { value: null } }),
      fxaa: fs(FXAA_FS, { f: { value: F }, uTex: { value: null } }),
    };
  }

  buildScenes() {
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const fsMesh = (material) => {
      const m = new THREE.Mesh(tri, material);
      m.frustumCulled = false;
      return m;
    };
    this.skyScene = new THREE.Scene();
    this.skyScene.add(fsMesh(this.mat.sky));
    this.fsScene = new THREE.Scene();
    this.fsQuad = fsMesh(this.post.copy);
    this.fsScene.add(this.fsQuad);

    this.opaqueScene = new THREE.Scene();
    this.ghostScene = new THREE.Scene();
    this.highlightScene = new THREE.Scene();
    this.batches = { opaque: new Map(), ghost: new Map(), highlight: new Map() };
    for (const name of this.meshes.keys()) this.opaqueBatch(name);

    // Water: camera-following grid + flat skirt to the horizon.
    const r = WATER_RESOLUTION;
    const pos = new Float32Array((r + 1) * (r + 1) * 3);
    for (let j = 0; j <= r; j++) {
      for (let i = 0; i <= r; i++) {
        const v = (j * (r + 1) + i) * 3;
        pos[v] = i / r - 0.5;
        pos[v + 1] = j / r - 0.5;
      }
    }
    const idx = new Uint32Array(r * r * 6);
    let k = 0;
    for (let j = 0; j < r; j++) {
      for (let i = 0; i < r; i++) {
        const a = j * (r + 1) + i, b = a + 1, c = a + r + 1, d = c + 1;
        idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
      }
    }
    const grid = new THREE.BufferGeometry();
    grid.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    grid.setIndex(new THREE.BufferAttribute(idx, 1));
    const skirt = new MeshBuilder();
    const inner = WATER_SPAN * 0.5, outer = 4000;
    const water = Surface([0, 0, 0]);
    const up = [0, 1, 0];
    skirt.flatQuad([-outer, 0, -outer], [outer, 0, -outer], [outer, 0, -inner], [-outer, 0, -inner], up, water);
    skirt.flatQuad([-outer, 0, inner], [outer, 0, inner], [outer, 0, outer], [-outer, 0, outer], up, water);
    skirt.flatQuad([-outer, 0, -inner], [-inner, 0, -inner], [-inner, 0, inner], [-outer, 0, inner], up, water);
    skirt.flatQuad([inner, 0, -inner], [outer, 0, -inner], [outer, 0, inner], [inner, 0, inner], up, water);
    const sk = skirt.build();
    const skirtGeom = new THREE.BufferGeometry();
    skirtGeom.setAttribute('position', new THREE.BufferAttribute(sk.position, 3));
    skirtGeom.setIndex(new THREE.BufferAttribute(sk.index, 1));
    this.waterScene = new THREE.Scene();
    for (const [g, m] of [[grid, this.mat.waterGrid], [skirtGeom, this.mat.waterSkirt]]) {
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false;
      this.waterScene.add(mesh);
    }

    // Sea labels: 64×16 strip of quads.
    const COLS = 64, ROWS = 16;
    const lp = new Float32Array(COLS * ROWS * 6 * 3);
    const corners = [[0, 0], [1, 0], [0, 1], [1, 0], [1, 1], [0, 1]];
    let p = 0;
    for (let q = 0; q < COLS * ROWS; q++) {
      for (const c of corners) {
        lp[p++] = ((q % COLS) + c[0]) / COLS;
        lp[p++] = (Math.floor(q / COLS) + c[1]) / ROWS;
        lp[p++] = 0;
      }
    }
    this.labelGeometry = new THREE.BufferGeometry();
    this.labelGeometry.setAttribute('position', new THREE.BufferAttribute(lp, 3));
    this.labelScene = new THREE.Scene();
    this.labelMeshes = [];

    // Particles
    const pg = new THREE.InstancedBufferGeometry();
    pg.setAttribute('position', new THREE.Float32BufferAttribute(
      [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    this.pPosSize = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PARTICLES * 4), 4);
    this.pColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PARTICLES * 4), 4);
    this.pParams = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PARTICLES * 4), 4);
    for (const a of [this.pPosSize, this.pColor, this.pParams]) a.setUsage(THREE.DynamicDrawUsage);
    pg.setAttribute('iPosSize', this.pPosSize);
    pg.setAttribute('iColor', this.pColor);
    pg.setAttribute('iParams', this.pParams);
    pg.instanceCount = 0;
    this.particleGeometry = pg;
    this.particleMesh = new THREE.Mesh(pg, this.mat.particles);
    this.particleMesh.frustumCulled = false;
    this.particleScene = new THREE.Scene();
    this.particleScene.add(this.particleMesh);
  }

  opaqueBatch(name) {
    if (!this.batches.opaque.has(name)) this.batches.opaque.set(name, new Batch(this.meshes.get(name), this.mat.opaque, this.opaqueScene));
  }

  roleBatch(role, name) {
    const map = this.batches[role];
    let b = map.get(name);
    if (!b) {
      const scene = role === 'ghost' ? this.ghostScene : this.highlightScene;
      b = new Batch(this.meshes.get(name), role === 'ghost' ? this.mat.silhouette : this.mat.highlight, scene);
      map.set(name, b);
    }
    return b;
  }

  /** Dread rises linearly with every hull section of the fleet before the harbour that is holed (0 … 1). */
  updateDread(dt) {
    const game = this.game;
    let target = 0;
    if (this.dreadOverride != null) {
      target = this.dreadOverride;
    } else if (game.phase !== 'menu' && game.phase !== 'placement') {
      const board = game.role === 'attacker' ? game.enemyBoard : game.playerBoard;
      const holed = new Set();
      for (const [k, hit] of board.shots) if (hit) holed.add(k);
      for (const ship of board.ships) {
        if (isSunk(ship)) for (const c of ship.cells) holed.add(key(c));
        else for (const k of ship.hits) holed.add(k);
      }
      const total = Board.fleetLengths.reduce((a, b) => a + b, 0);
      target = Math.min(holed.size / total, 1);
    }
    const rate = target > this.dread ? 0.6 : 0.25;
    this.dread += (target - this.dread) * (1 - Math.exp(-dt * rate * 3));
    if (Math.abs(target - this.dread) < 0.001) this.dread = target;

    const roofs = this.town.roofs;
    if (this.houseHeat.length !== roofs.length) this.houseHeat = new Array(roofs.length).fill(0);
    const burning = Math.floor(this.dread * roofs.length * 0.7);
    for (let i = 0; i < this.houseHeat.length; i++) {
      this.houseHeat[i] = i < burning ? Math.min(this.houseHeat[i] + dt * 0.12, 1) : Math.max(this.houseHeat[i] - dt * 0.2, 0);
    }
  }

  setUpSeaMenu() {
    const game = this.game;
    this.seaMenu = new SeaMenu();
    this.seaMenu.state = () => ({
      sound: this.sound.soundEnabled, music: this.sound.musicEnabled, haptics: this.sound.hapticsEnabled,
      hitAgain: game.preferHitAgain, rivalReady: false,
    });
    this.seaMenu.onPress = (p) => {
      this.particles.impact(p, false);
      this.sound.play('splash', p, 0.5);
      this.sound.play('select');
    };
    this.seaMenu.perform = (action) => {
      const s = this.sound;
      switch (action.type) {
        case 'start':
          if (action.mode === 'admiral') game.restart(action.role ?? 'defender');
          else if (action.mode === 'quick') { game.onQuickMatch?.(action.role); this.seaMenu.show('main'); }
          else { game.onChallengeRival?.(action.role); this.seaMenu.show('main'); }
          break;
        case 'options': this.seaMenu.show('options'); break;
        case 'back': this.seaMenu.show('main'); break;
        case 'toggleSound': s.soundEnabled = !s.soundEnabled; break;
        case 'toggleMusic': s.musicEnabled = !s.musicEnabled; break;
        case 'toggleHaptics': s.hapticsEnabled = !s.hapticsEnabled; break;
        case 'toggleHitAgain': game.preferHitAgain = !game.preferHitAgain; break;
      }
    };
    if (game.phase === 'menu') this.enterMenuView(true);
  }

  // Camera homes
  get fleetHome() {
    const lay = GridLayout.player;
    const half = Board.size * lay.cell * 0.5;
    const raiding = this.game.role === 'attacker';
    const towardFoe = raiding ? 1 : -1;
    return {
      target: [lay.minX + half, 0, lay.minZ + half + towardFoe * 2.5],
      yaw: this.fleetYaw + (raiding ? Math.PI : 0), pitch: this.fleetPitch + 0.16, distance: this.fleetDistance + 1.5,
    };
  }
  get placementHome() {
    const raiding = this.game.role === 'attacker';
    return { target: [0, 0, raiding ? -23 : 24], yaw: this.fleetYaw + (raiding ? Math.PI : 0), pitch: this.fleetPitch + 0.32, distance: this.fleetDistance + 9 };
  }
  static sideHome = { target: [3.0, 0, 0], yaw: Math.PI / 2, pitch: 1.12, distance: 58 };
  static menuHome = { target: [0, 0, -20.5], yaw: 0, pitch: 1.06, distance: 36 };

  enterMenuView(immediate = false) {
    this.menuView = true;
    this.menuSideView = false;
    this.camera.home = ArmadaRenderer.menuHome;
    if (immediate) this.camera.setPose(ArmadaRenderer.menuHome);
    else this.camera.recenter();
  }

  leaveMenuView() {
    this.menuView = false;
    this.homePlacement = this.game.phase === 'placement';
    this.homeRole = this.game.role;
    this.camera.home = this.homePlacement ? this.placementHome : this.fleetHome;
    this.camera.recenter();
  }

  spawnTownsfolk() {
    const rng = new SeededRandom(77);
    const dyes = [
      [0.55, 0.10, 0.08], [0.16, 0.24, 0.48], [0.70, 0.58, 0.22], [0.40, 0.26, 0.15],
      [0.22, 0.36, 0.18], [0.56, 0.54, 0.50], [0.42, 0.16, 0.32], [0.75, 0.70, 0.60],
    ];
    this.town.walkways.forEach((_, i) => {
      for (let k = 0; k < 5; k++) {
        const t = rng.float(0, 1), speed = rng.float(0.22, 0.4);
        const direction = rng.float(0, 1) < 0.5 ? 1 : -1;
        const tint = dyes[rng.mod(dyes.length)];
        this.npcs.push({ walkway: i, spot: [0, 0, 0], t, speed, direction, tint, phase: rng.float(0, 6) });
      }
    });
    for (const s of this.town.loiterSpots) {
      const tint = dyes[rng.mod(dyes.length)];
      this.npcs.push({ walkway: null, spot: s, t: 0, speed: 0, direction: 1, tint, phase: rng.float(0, 6) });
    }
  }

  // MARK: Simulation helpers

  waveHeight(xz) {
    const s = this.oceanMetresPerUnit / this.ocean.settings.patchSize;
    return (this.ocean.displacementAt(xz[0] * s, xz[1] * s)[1] / this.oceanMetresPerUnit) * this.verticalExaggeration;
  }

  shipTransform(ship, mid, yaw, k, dt) {
    const model = this.shipModels[ship.length - 1];
    const fwd = [Math.cos(yaw), -Math.sin(yaw)];
    const right = [Math.sin(yaw), Math.cos(yaw)];
    const half = model.length * 0.4;
    const at = (a, s) => [mid[0] + a[0] * s, mid[1] + a[1] * s];
    const hb = this.waveHeight(at(fwd, half)), hs = this.waveHeight(at(fwd, -half));
    const hp = this.waveHeight(at(right, -model.beam * 0.5)), hst = this.waveHeight(at(right, model.beam * 0.5));
    const target = { heave: (hb + hs + hp + hst) * 0.25, pitch: Math.atan2(hb - hs, half * 2), roll: Math.atan2(hst - hp, model.beam) };
    const pose = this.poses.get(k) ?? { ...target };
    const kk = 1 - Math.exp(-dt * 3.5);
    pose.heave += (target.heave - pose.heave) * kk;
    pose.pitch += (target.pitch - pose.pitch) * kk;
    pose.roll += (target.roll - pose.roll) * kk;
    this.poses.set(k, pose);
    let heave = pose.heave, pitch = pose.pitch, roll = pose.roll;
    if (ship.sunkTime != null) {
      const s = ship.sunkTime;
      const p = smoothstep(0, 8, s);
      heave -= p * 2.0;
      pitch += p * (ship.id % 2 === 0 ? 0.28 : -0.22);
      roll += smoothstep(0, 4, s) * 0.55;
    }
    return chain(translation([mid[0], heave, mid[1]]), rotationY(yaw), rotationZ(pitch), rotationX(-roll));
  }

  /** Where a fleet waits before battle: moored along the jetties, or in line abreast beyond the far grid. */
  homePoses(board, harbour) {
    const out = new Map();
    const ships = board.ships.slice().sort((a, b) => (a.length !== b.length ? b.length - a.length : a.id - b.id));
    if (harbour) {
      const px = Math.abs(Terrain.piers[0].x);
      const headZ = Terrain.piers[0].endZ + Terrain.townZ + 0.3;
      const sides = [[-px, -1], [-px, 1], [px, -1], [px, 1]];
      const cursor = sides.map(() => headZ);
      for (const ship of ships) {
        const model = this.shipModels[ship.length - 1];
        let k = 0;
        for (let i = 1; i < cursor.length; i++) if (cursor[i] < cursor[k]) k = i;
        const x = sides[k][0] + sides[k][1] * (0.45 + model.beam * 0.5 + 0.15);
        out.set(ship.id, { mid: [x, cursor[k] + model.length * 0.5], yaw: Math.PI / 2 });
        cursor[k] += model.length + 0.35;
      }
    } else {
      const bowZ = GridLayout.offshore.minZ - 3;
      const order = [];
      ships.forEach((ship, i) => { if (i % 2 === 0) order.push(ship); else order.unshift(ship); });
      const beams = order.map((s) => this.shipModels[s.length - 1].beam);
      let x = -(beams.reduce((a, b) => a + b, 0) + Math.max(order.length - 1, 0) * 1.4) / 2;
      order.forEach((ship, i) => {
        x += beams[i] * 0.5;
        out.set(ship.id, { mid: [x, bowZ - this.shipModels[ship.length - 1].length * 0.5], yaw: -Math.PI / 2 });
        x += beams[i] * 0.5 + 1.4;
      });
    }
    return out;
  }

  /** Moves a ship's shown pose towards `target`, plotting a smooth course for sudden changes. */
  steer(k, target, dt) {
    const cur = this.shownPose.get(k);
    if (!cur) {
      this.shownPose.set(k, target);
      this.aimedPose.set(k, target);
      return { mid: target.mid, yaw: target.yaw, progress: null };
    }
    const prev = this.aimedPose.get(k) ?? target;
    this.aimedPose.set(k, target);
    if (dist2(prev.mid, target.mid) > 0.6 || Math.abs(angleDelta(prev.yaw, target.yaw)) > 0.3) {
      const lead = Math.min(Math.max(dist2(cur.mid, target.mid) * 0.35, 1.2), 6);
      let lead0 = lead;
      const headZ = Terrain.piers[0].endZ + Terrain.townZ;
      if (cur.mid[1] > headZ - 0.5 && Math.abs(angleDelta(cur.yaw, Math.PI / 2)) < 0.3) lead0 = Math.max(lead, cur.mid[1] - (headZ - 2));
      const h0 = heading(cur.yaw), h1 = heading(target.yaw);
      const p1 = [cur.mid[0] + h0[0] * lead0, cur.mid[1] + h0[1] * lead0];
      const p2 = [target.mid[0] - h1[0] * lead, target.mid[1] - h1[1] * lead];
      const length = dist2(cur.mid, p1) + dist2(p1, p2) + dist2(p2, target.mid);
      this.voyages.set(k, { p0: cur.mid, p1, p2, p3: target.mid, toYaw: target.yaw, t: 0, duration: Math.max(length / 2.6, 1.4) });
    }
    const v = this.voyages.get(k);
    if (!v) {
      this.shownPose.set(k, target);
      return { mid: target.mid, yaw: target.yaw, progress: null };
    }
    v.t = Math.min(v.t + dt / v.duration, 1);
    if (v.t >= 1) {
      this.voyages.delete(k);
      this.shownPose.set(k, target);
      return { mid: target.mid, yaw: target.yaw, progress: null };
    }
    const s = v.t * v.t * (3 - 2 * v.t);
    const u = 1 - s;
    const a = u * u * u, b = 3 * u * u * s, c = 3 * u * s * s, d = s * s * s;
    const pos = [0, 1].map((i) => a * v.p0[i] + b * v.p1[i] + c * v.p2[i] + d * v.p3[i]);
    const tangent = [0, 1].map((i) => 3 * u * u * (v.p1[i] - v.p0[i]) + 6 * u * s * (v.p2[i] - v.p1[i]) + 3 * s * s * (v.p3[i] - v.p2[i]));
    let yaw = Math.hypot(tangent[0], tangent[1]) > 1e-4 ? Math.atan2(-tangent[1], tangent[0]) : v.toYaw;
    yaw += angleDelta(yaw, v.toYaw) * smoothstep(0.8, 1, v.t);
    this.shownPose.set(k, { mid: pos, yaw });
    return { mid: pos, yaw, progress: v.t };
  }

  /** Fire on our own fleet: every holed section burns where it was struck. */
  burn(ship, layout, m, k, dt, visibleFire) {
    if (!visibleFire) return;
    const deck = 0.25 + this.shipModels[ship.length - 1].beam * 0.5;
    const [mid, yaw] = layout.pose(ship);
    const deckPoint = (cell) => {
      const c = layout.center(cell);
      const dx = c[0] - mid[0], dz = c[1] - mid[1];
      const r = rotationY(-yaw);
      const lx = r[0] * dx + r[8] * dz, lz = r[2] * dx + r[10] * dz;
      const w = transform4(m, lx, deck, lz, 1);
      return [w[0], w[1], w[2]];
    };
    if (ship.burning && !isSunk(ship)) {
      for (const cell of ship.cells) {
        if (ship.hits.has(key(cell))) continue;
        this.particles.bonfire(k * 1000 + 500 + cell.x * 10 + cell.y, deckPoint(cell), dt, 0.6);
      }
    }
    for (const hk of ship.hits) {
      const cell = unkey(hk);
      const id = k * 1000 + cell.x * 10 + cell.y;
      if (ship.sunkTime != null) {
        const s = ship.sunkTime;
        if (s < 4) this.particles.shipFire(id, deckPoint(cell), dt, 0.9 * (1 - s / 4));
      } else {
        this.particles.shipFire(id, deckPoint(cell), dt, 0.95);
      }
    }
  }

  muzzle(side) {
    const board = side === 'player' ? this.game.playerBoard : this.game.enemyBoard;
    const layout = side === 'player' ? GridLayout.player : GridLayout.enemy;
    const ship = randomElement(board.ships.filter((s) => !isSunk(s)));
    if (!ship) return [0, 1, 8];
    const [mid] = layout.pose(ship);
    return [mid[0], 0.9, mid[1]];
  }

  // MARK: Input (points in CSS pixels of the canvas)

  ray(px, py, w, h) {
    if (!(w > 0 && h > 0)) return null;
    const x = (px / w) * 2 - 1, y = 1 - (py / h) * 2;
    const n4 = transform4(this.lastInvViewProj, x, y, -1, 1);
    const f4 = transform4(this.lastInvViewProj, x, y, 1, 1);
    const n = [n4[0] / n4[3], n4[1] / n4[3], n4[2] / n4[3]];
    const f = [f4[0] / f4[3], f4[1] / f4[3], f4[2] / f4[3]];
    return { origin: n, dir: normalize([f[0] - n[0], f[1] - n[1], f[2] - n[2]]) };
  }

  worldPoint(px, py, w, h, height = 0) {
    const r = this.ray(px, py, w, h);
    if (!r || !(Math.abs(r.dir[1]) > 1e-5)) return null;
    const t = (height - r.origin[1]) / r.dir[1];
    if (!(t > 0)) return null;
    return [r.origin[0] + r.dir[0] * t, r.origin[2] + r.dir[2] * t];
  }

  static slab(r, lo, hi) {
    let tNear = -Infinity, tFar = Infinity;
    for (let i = 0; i < 3; i++) {
      const inv = 1 / r.dir[i];
      const t0 = (lo[i] - r.origin[i]) * inv, t1 = (hi[i] - r.origin[i]) * inv;
      tNear = Math.max(tNear, Math.min(t0, t1));
      tFar = Math.min(tFar, Math.max(t0, t1));
    }
    return tNear <= tFar && tFar > 0 ? tNear : null;
  }

  /** The player's ship under the finger (hull, castles and rigging volume), as the touched cell. */
  pickPlayerShip(px, py, w, h) {
    const r = this.ray(px, py, w, h);
    if (!r) return null;
    const lay = GridLayout.player;
    let best = null;
    for (const ship of this.game.playerBoard.ships) {
      if (isSunk(ship)) continue;
      if (this.game.phase === 'placement' && !this.game.launched.has(ship.id)) continue;
      const a = lay.center(ship.cells[0]), b = lay.center(ship.cells[ship.cells.length - 1]);
      const half = lay.cell * 0.5;
      const lo = [Math.min(a[0], b[0]) - half, -0.2, Math.min(a[1], b[1]) - half];
      const hi = [Math.max(a[0], b[0]) + half, 0.6 + ship.length * 0.45, Math.max(a[1], b[1]) + half];
      const tNear = ArmadaRenderer.slab(r, lo, hi);
      if (tNear == null) continue;
      if (!best || tNear < best.t) {
        const t = Math.max(tNear, 0);
        const p = [r.origin[0] + r.dir[0] * t, r.origin[2] + r.dir[2] * t];
        let cell = ship.cells[0], bd = Infinity;
        for (const c of ship.cells) { const d = dist2(lay.center(c), p); if (d < bd) { bd = d; cell = c; } }
        best = { t: tNear, cell };
      }
    }
    return best ? best.cell : null;
  }

  /** A ship of ours still waiting at home (pier or line), under the touch. */
  pickHomeShip(px, py, w, h) {
    const r = this.ray(px, py, w, h);
    if (!r) return null;
    const game = this.game;
    let best = null;
    for (const ship of game.playerBoard.ships) {
      if (game.launched.has(ship.id)) continue;
      const pose = this.shownPose.get(ship.id);
      if (!pose) continue;
      const model = this.shipModels[ship.length - 1];
      const f = heading(pose.yaw);
      const hx = Math.abs(f[0]) * model.length * 0.5 + Math.abs(f[1]) * model.beam * 0.5 + 0.25;
      const hz = Math.abs(f[1]) * model.length * 0.5 + Math.abs(f[0]) * model.beam * 0.5 + 0.25;
      const lo = [pose.mid[0] - hx, -0.2, pose.mid[1] - hz];
      const hi = [pose.mid[0] + hx, 1.2 + ship.length * 0.9, pose.mid[1] + hz];
      const tNear = ArmadaRenderer.slab(r, lo, hi);
      if (tNear == null) continue;
      if (!best || tNear < best.t) best = { t: tNear, id: ship.id };
    }
    if (best) return best.id;
    const wp = this.worldPoint(px, py, w, h);
    if (!wp) return null;
    let near = null;
    for (const ship of game.playerBoard.ships) {
      if (game.launched.has(ship.id) || !this.shownPose.has(ship.id)) continue;
      const pose = this.shownPose.get(ship.id);
      const model = this.shipModels[ship.length - 1];
      const half = model.length * 0.5;
      const f = heading(pose.yaw);
      const along = clamp(dot2([wp[0] - pose.mid[0], wp[1] - pose.mid[1]], f), -half, half);
      const d = dist2(wp, [pose.mid[0] + f[0] * along, pose.mid[1] + f[1] * along]) - model.beam * 0.5;
      if (!near || d < near.d) near = { id: ship.id, d };
    }
    return near && near.d < 1.6 ? near.id : null;
  }

  handleTap(px, py, w, h) {
    const wp = this.worldPoint(px, py, w, h);
    if (!wp) return;
    const game = this.game;
    switch (game.phase) {
      case 'menu':
        this.seaMenu.tap(wp);
        break;
      case 'placement': {
        if (this.pickHomeShip(px, py, w, h) != null) {
          game.hintDragFromHome();
        } else {
          const c = this.pickPlayerShip(px, py, w, h) ?? GridLayout.player.coord(wp);
          if (c) game.rotateShip(c);
        }
        break;
      }
      case 'playerTurn': {
        const ec = GridLayout.enemy.coord(wp);
        if (ec) { game.tapEnemyCell(ec); break; }
        const c = (game.selectedAbility === 'sail' && game.sailSelection == null ? this.pickPlayerShip(px, py, w, h) : null)
          ?? GridLayout.player.coord(wp);
        if (c) game.tapPlayerCell(c);
        break;
      }
      default: break;
    }
  }

  /** Pan began: returns true if it picked up a ship (placement) instead of moving the camera. */
  beginDrag(px, py, w, h) {
    const game = this.game;
    if (game.phase !== 'placement') return false;
    const c = this.pickPlayerShip(px, py, w, h);
    if (c) {
      this.dragging = game.beginPlacementDrag(c);
    } else {
      const id = this.pickHomeShip(px, py, w, h);
      if (id == null) return false;
      this.dragging = game.beginPlacementDragShip(id);
    }
    return this.dragging;
  }

  drag(px, py, w, h) {
    if (!this.dragging) return;
    const wp = this.worldPoint(px, py, w, h, 0.5);
    if (!wp) return;
    this.game.dragPlacement(GridLayout.player.rawCoord(wp));
  }

  endDrag() {
    if (!this.dragging) return;
    this.dragging = false;
    this.game.endPlacementDrag();
  }

  // MARK: Frame building

  uploadCellStates() {
    const game = this.game;
    const n = Board.size;
    const e = this.enemyCells.image.data, pl = this.playerCells.image.data;
    e.fill(0); pl.fill(0);
    const idx = (c) => (c.y * n + c.x) * 4;
    if (game.phase !== 'placement') {
      for (const k of game.impossibleCells) e[idx(unkey(k))] = 255;
      for (const k of game.scoutPresentCells) e[idx(unkey(k)) + 1] = 255;
      for (const c of game.aimFootprint) e[idx(c) + 2] = 255;
    }
    const h = game.placementHighlight;
    const ship = h ? game.playerBoard.ships.find((s) => s.id === h.id) : null;
    if (ship) for (const c of ship.cells) if (Board.inBounds(c)) pl[idx(c) + (h.valid ? 3 : 0)] = 255;
    for (const c of game.sailTargets) pl[idx(c) + 3] = 255;
    this.enemyCells.needsUpdate = true;
    this.playerCells.needsUpdate = true;
  }

  buildDraws(dt) {
    const game = this.game;
    const time = this.time;
    const opaque = new DrawList(), ghosts = new DrawList(), highlights = new DrawList();
    opaque.add('terrain', [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    opaque.add('town', [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const tm = this.showcaseMode ? null : this.seaMenu.titleTransform;
    if (tm) opaque.add('title', tm);
    opaque.add('sails', mul(translation(this.town.windmillHub), rotationZ(time * 0.6)));

    const soldierScale = 0.33;
    const crew = (ship, m, list, rev, fade = 1) => {
      this.shipModels[ship.length - 1].soldierSpots.forEach((spot, k) => {
        const sway = Math.sin(time * 0.9 + k * 1.7 + ship.id) * 0.15;
        const local = chain(translation([spot[0], spot[1], spot[2]]), rotationY(spot[3] + sway), scaling(soldierScale));
        list.add('soldier', mul(m, local), [1, 1, 1, rev], [fade, 0, 0, 0]);
      });
    };

    const inPlacement = game.phase === 'placement';
    if (inPlacement && !this.wasPlacement) {
      this.placementStart = time;
      this.voyages.clear();
      this.shownPose.clear();
      this.aimedPose.clear();
    }
    this.wasPlacement = inPlacement;
    const playerAtHarbour = game.role === 'defender';
    const playerHome = this.homePoses(game.playerBoard, playerAtHarbour);
    const enemyHome = this.homePoses(game.enemyBoard, !playerAtHarbour);

    for (const ship of game.playerBoard.ships) {
      const grid = GridLayout.player.pose(ship);
      let target = { mid: grid[0], yaw: grid[1] };
      if (inPlacement && !game.launched.has(ship.id) && playerHome.has(ship.id)) target = playerHome.get(ship.id);
      if (game.draggingID === ship.id && this.aimedPose.has(ship.id)) target = this.aimedPose.get(ship.id);
      const pose = this.steer(ship.id, target, dt);
      const m = this.shipTransform(ship, pose.mid, pose.yaw, ship.id, dt);
      opaque.add(`cog${ship.length}`, m, [1, 1, 1, ship.id * 0.37]);
      if (!isSunk(ship)) crew(ship, m, opaque, 0);
      this.burn(ship, GridLayout.player, m, ship.id, dt, true);
      let mark = m;
      const dragged = game.draggingID === ship.id && !game.ghostPending;
      const enRoute = game.launched.has(ship.id) && dist2(pose.mid, grid[0]) > 0.2;
      if (inPlacement && (dragged || enRoute)) {
        mark = mul(translation([grid[0][0], this.waveHeight(grid[0]), grid[0][1]]), rotationY(grid[1]));
        ghosts.add(`cog${ship.length}`, mark, [1, 1, 1, 0.65]);
      }
      const h = game.placementHighlight;
      if (h && h.id === ship.id) {
        highlights.add(`cog${ship.length}`, mark, h.valid ? [0.3, 1.0, 0.45, 1.6] : [1.0, 0.18, 0.12, 1.8]);
      } else if (game.sailCandidates.includes(ship.id)) {
        const chosen = game.sailSelection === ship.id;
        const pulse = 0.8 + 0.4 * Math.sin(time * 4);
        highlights.add(`cog${ship.length}`, m, [0.35, 0.75, 1.0, chosen ? 2.0 : pulse]);
      }
    }
    game.enemyBoard.ships.forEach((ship, rank) => {
      const k = 100 + ship.id;
      const grid = GridLayout.enemy.pose(ship);
      let target = { mid: grid[0], yaw: grid[1] };
      const jitter = ((ship.id * 7919) % 97) / 97;
      const mustering = inPlacement && time < this.placementStart + 2.0 + rank * 1.5 + jitter * 1.2;
      if (mustering && enemyHome.has(ship.id)) target = enemyHome.get(ship.id);
      const pose = this.steer(k, target, dt);
      const m = this.shipTransform(ship, pose.mid, pose.yaw, k, dt);
      let fade = 0;
      if (game.phase !== 'menu' && !isSunk(ship)) {
        if (mustering) fade = 1;
        else if (pose.progress != null) fade = 1 - smoothstep(0.04, 0.22, pose.progress);
      }
      const tint = [1, 1, 1, ship.id * 0.37];
      if (isSunk(ship)) {
        opaque.add(`cog${ship.length}`, m, tint);
      } else if (this.showcaseMode || (game.phase === 'menu' && this.seaMenu.sideView)) {
        opaque.add(`cog${ship.length}`, m, tint);
        crew(ship, m, opaque, 0);
      } else if (fade > 0.01) {
        opaque.add(`cog${ship.length}`, m, tint, [fade, 0, 0, 0]);
        crew(ship, m, opaque, 0, fade);
      } else if (reveal(ship) > 0) {
        ghosts.add(`cog${ship.length}`, m, [1, 1, 1, reveal(ship)]);
        crew(ship, m, ghosts, reveal(ship));
      }
      this.burn(ship, GridLayout.enemy, m, k, dt, false);
    });
    // Moored balingers at the piers
    this.town.moorings.forEach((mooring, i) => {
      const p = [mooring[0][0], mooring[0][2]];
      const hh = this.waveHeight(p) * 0.4;
      const m = chain(translation([p[0], hh, p[1]]), rotationY(mooring[1]), rotationX(Math.sin(time * 0.8 + i) * 0.03));
      opaque.add(`cog${mooring[2]}`, m, [1, 1, 1, i]);
    });

    // Townsfolk
    const panic = this.dread;
    for (const npc of this.npcs) {
      let pos, yaw, bob = 0;
      const fleeing = npc.phase / 6 < panic * 1.4;
      if (npc.walkway != null) {
        const [a, b] = this.town.walkways[npc.walkway];
        const len = Math.max(dist2(a, b), 0.1);
        const pace = 1 + (fleeing ? 4.5 : 1.5) * panic;
        if (fleeing && Math.random() < dt * 0.9 * panic) npc.direction *= -1;
        npc.t += (dt * npc.speed * pace) / len * npc.direction;
        if (npc.t > 1) { npc.t = 1; npc.direction = -1; }
        if (npc.t < 0) { npc.t = 0; npc.direction = 1; }
        pos = [a[0] + (b[0] - a[0]) * npc.t, a[1] + (b[1] - a[1]) * npc.t];
        const sl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const side = [-(b[1] - a[1]) / sl, (b[0] - a[0]) / sl];
        const wv = Math.sin(time * (2 + 3 * panic) + npc.phase * 3) * 0.35 * panic;
        pos = [pos[0] + side[0] * wv, pos[1] + side[1] * wv];
        const dir = [(b[0] - a[0]) * npc.direction, (b[1] - a[1]) * npc.direction];
        yaw = Math.atan2(-dir[1], dir[0]);
        bob = Math.abs(Math.sin(time * (7 + 9 * panic) + npc.phase)) * (0.008 + 0.03 * panic);
      } else if (fleeing) {
        const r = 0.5 + 0.7 * (npc.phase / 6);
        const w = (1.4 + 1.6 * panic) * (npc.phase % 2 < 1 ? 1 : -1);
        const ang = time * w + npc.phase * 5 + Math.sin(time * 1.7 + npc.phase) * 1.2;
        pos = [npc.spot[0] + Math.cos(ang) * r, npc.spot[1] + Math.sin(ang) * r];
        const vel = [-Math.sin(ang) * w, Math.cos(ang) * w];
        yaw = Math.atan2(-vel[1], vel[0]);
        bob = Math.abs(Math.sin(time * 15 + npc.phase)) * 0.035;
      } else {
        pos = [npc.spot[0], npc.spot[1]];
        yaw = npc.spot[2] + Math.sin(time * (0.3 + 2.5 * panic) + npc.phase) * (0.4 + 1.2 * panic);
      }
      const y = Terrain.groundHeight(pos[0], pos[1]) + bob;
      opaque.add('villager', chain(translation([pos[0], y, pos[1]]), rotationY(yaw), scaling(0.32)), [npc.tint[0], npc.tint[1], npc.tint[2], 0]);
    }

    // Pegs (red = hit, white = miss)
    for (const [board, layout] of [[game.enemyBoard, GridLayout.enemy], [game.playerBoard, GridLayout.player]]) {
      for (const [k, isHit] of board.shots) {
        const cell = unkey(k);
        const c = layout.center(cell);
        const wobble = Math.sin(time * 1.3 + (cell.x * 7 + cell.y * 3)) * 0.05;
        const y = isHit ? 0.8 + this.waveHeight(c) : this.waveHeight(c);
        const m = chain(translation([c[0], y, c[1]]), rotationX(wobble), scaling(isHit ? 1.9 : 1.5));
        opaque.add('peg', m, isHit ? [0.85, 0.07, 0.04, 1.4] : [0.88, 0.88, 0.84, 0.05]);
      }
    }

    // Wreckage where our shots struck the foe, burning hard at first and settling to a smoulder.
    const seen = new Set();
    for (const [k, isHit] of game.enemyBoard.shots) {
      if (!isHit) continue;
      seen.add(k);
      const cell = unkey(k);
      const born = this.debrisBorn.get(k) ?? time;
      this.debrisBorn.set(k, born);
      const age = time - born;
      const c = GridLayout.enemy.center(cell);
      const hh = ((cell.x * 7919 + cell.y * 104729) % 997) / 997;
      const y = this.waveHeight(c);
      const spread = 0.75 + 0.35 * Math.min(age * 0.4, 1);
      const m = chain(translation([c[0], y - 0.02, c[1]]),
        rotationY(hh * 2 * Math.PI + Math.sin(time * 0.25 + hh * 9) * 0.2),
        rotationX(Math.sin(time * 1.1 + hh * 5) * 0.07), rotationZ(Math.sin(time * 0.9 + hh * 3) * 0.07), scaling(spread));
      opaque.add('debris', m);
      const flame = Math.max(1.0 - age / 30, 0.45);
      const off = [Math.cos(hh * 6.28) * 0.2, Math.sin(hh * 6.28) * 0.2];
      this.particles.shipFire(3000000 + cell.x * 100 + cell.y, [c[0] + off[0], y + 0.4, c[1] + off[1]], dt, flame, 0.7);
    }
    if (this.debrisBorn.size !== seen.size) for (const k of [...this.debrisBorn.keys()]) if (!seen.has(k)) this.debrisBorn.delete(k);

    // Cannonballs and splashes
    const flying = game.projectiles.filter((p) => p.isFlying);
    flying.forEach((p, k) => { if (p.kind === 'arrows') this.particles.bonfire(990000 + k, p.position, dt, 0.5); });
    for (const p of flying) opaque.add('ball', mul(translation(p.position), scaling(p.kind === 'arrows' ? 0.05 : 0.09)));
    for (const s of game.splashes) {
      const rise = s.age < 0.25 ? s.age / 0.25 : Math.max(1 - (s.age - 0.25) / 1.3, 0);
      const height = (s.isHit ? 1.2 : 1.9) * rise;
      const width = 1.1 + s.age * 0.8;
      let m = mul(translation(s.position), scaling3(width, Math.max(height, 0.001), width));
      if (s.isHit) m = mul(translation([0, 0.3, 0]), m);
      opaque.add('splash', m);
    }
    return { opaque, ghosts, highlights };
  }

  makeFrameUniforms(width, height) {
    const F = this.F;
    const cam = this.camera;
    const aspect = width / Math.max(height, 1);
    const view = cam.viewMatrix();
    const viewProj = mul(cam.projectionMatrix(aspect), view);
    this.lastInvViewProj = invert(viewProj);

    const center = [0, 0, 8];
    const radius = 54;
    const sd = this.sunDirection;
    const lightView = lookAt([center[0] + sd[0] * 60, center[1] + sd[1] * 60, center[2] + sd[2] * 60], center, [0, 1, 0]);
    const lightProj = orthographic(-radius, radius, -radius, radius, 1, 140);

    const cellSize = WATER_SPAN / WATER_RESOLUTION;
    const p = cam.position;
    const gx = Math.round(p[0] / cellSize) * cellSize, gz = Math.round(p[2] / cellSize) * cellSize;

    F.viewProj.fromArray(viewProj);
    F.invViewProj.fromArray(this.lastInvViewProj);
    F.lightViewProj.fromArray(mul(lightProj, lightView));
    F.cameraPos.set(p[0], p[1], p[2], this.time);
    const dread = this.dread;
    F.sunDir.set(sd[0], sd[1], sd[2], this.sunIntensity * (1 - 0.62 * dread));
    const sc = mix3(this.sunColor, [1.0, 0.42, 0.22], dread);
    F.sunColor.set(sc[0], sc[1], sc[2], 1);
    F.mood.set(dread, this.seaMenu.visibility * (this.seaMenu.sideView ? 0.25 : 1), 0, 0);
    F.screen.set(width, height, 1 / width, 1 / height);
    F.ocean.set(this.oceanMetresPerUnit, this.ocean.settings.patchSize, 1 / this.oceanMetresPerUnit, this.verticalExaggeration);
    F.waterAbsorb.set(this.waterAbsorption[0], this.waterAbsorption[1], this.waterAbsorption[2], 0);
    F.waterScatter.set(...this.waterScatter);
    F.terrain.set(Terrain.minX, Terrain.minZ, Terrain.size, 0);
    const gp = GridLayout.player, ge = GridLayout.enemy;
    if (this.showcaseMode) {
      F.gridPlayer.set(0, 0, 1, 0);
      F.gridEnemy.set(0, 0, 1, 0);
    } else {
      F.gridPlayer.set(gp.minX, gp.minZ, gp.cell, Board.size);
      F.gridEnemy.set(ge.minX, ge.minZ, ge.cell, Board.size);
    }
    F.waterGrid.set(gx, gz, WATER_SPAN, WATER_RESOLUTION);
    F.cameraRight.set(view[0], view[4], view[8], 0);
    F.cameraUp.set(view[1], view[5], view[9], 0);
    return view;
  }

  renderTargets(width, height) {
    const t = this.targets;
    if (t && t.width === width && t.height === height) return t;
    if (t) {
      for (const rt of [t.scene, t.composite, t.ldr, ...t.bloom]) rt.dispose();
      t.depth.dispose();
    }
    const depth = new THREE.DepthTexture(width, height, THREE.FloatType);
    const scene = new THREE.WebGLRenderTarget(width, height, {
      count: 2, type: THREE.HalfFloatType, depthBuffer: true, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    });
    scene.depthTexture = depth;
    const dist = scene.textures[1];
    dist.type = this.floatRTType;
    dist.format = THREE.RedFormat;
    dist.minFilter = dist.magFilter = THREE.NearestFilter;
    const composite = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, depthBuffer: true, minFilter: THREE.LinearFilter });
    composite.depthTexture = depth;
    const ldr = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter });
    const bloom = [];
    for (let level = 1; level <= BLOOM_LEVELS; level++) {
      bloom.push(new THREE.WebGLRenderTarget(Math.max(width >> level, 1), Math.max(height >> level, 1), {
        type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      }));
    }
    this.targets = { width, height, scene, composite, ldr, bloom, depth };
    return this.targets;
  }

  fullscreen(material, target, clear = false) {
    this.fsQuad.material = material;
    this.gl.setRenderTarget(target);
    if (clear) this.gl.clear(true, false, false);
    this.gl.render(this.fsScene, this.dummyCamera);
  }

  syncLabels(labels) {
    while (this.labelMeshes.length < labels.length) {
      const mesh = new THREE.Mesh(this.labelGeometry, this.labelMaterial());
      mesh.frustumCulled = false;
      this.labelScene.add(mesh);
      this.labelMeshes.push(mesh);
    }
    this.labelMeshes.forEach((mesh, i) => {
      const l = labels[i];
      mesh.visible = !!l;
      if (!l) return;
      const u = mesh.material.uniforms;
      u.uGlyphs.value = l.texture;
      u.uRect.value.set(...l.rect);
      u.uStyle.value.set(...l.style);
      u.uAxis.value.set(...l.axis);
    });
  }

  draw(nowSeconds, viewW, viewH, drawW, drawH) {
    const game = this.game;
    const dt = this.lastTimestamp === 0 ? 1 / 60 : Math.min(nowSeconds - this.lastTimestamp, 1 / 15);
    this.lastTimestamp = nowSeconds;
    this.time += dt;
    if (!this.showcaseMode) {
      if (game.phase === 'menu' && !this.menuView) this.enterMenuView();
      if (game.phase !== 'menu' && this.menuView) this.leaveMenuView();
      const wantPlacement = game.phase === 'placement';
      if (!this.menuView && (this.homeRole !== game.role || this.homePlacement !== wantPlacement)) {
        this.homePlacement = wantPlacement;
        this.camera.home = wantPlacement ? this.placementHome : this.fleetHome;
        this.camera.recenter();
      }
      if (this.menuView && this.menuSideView !== this.seaMenu.sideView) {
        this.menuSideView = this.seaMenu.sideView;
        this.camera.home = this.menuSideView ? ArmadaRenderer.sideHome : ArmadaRenderer.menuHome;
        this.camera.recenter();
      }
      this.homeRole = game.role;
      this.seaMenu.update(dt, game.phase === 'menu');
      if (game.consumeRecenterRequest()) this.camera.recenter();
      this.camera.update(dt);
    }
    game.update(dt);
    this.updateDread(dt);
    const sound = this.sound;
    sound.handle(game.drainCues());
    const viewM = this.camera.viewMatrix();
    let fires = 0;
    for (const board of [game.playerBoard, game.enemyBoard]) {
      for (const ship of board.ships) {
        if (!isSunk(ship) || (ship.sunkTime ?? 0) < 3) fires += ship.hits.size + (ship.burning ? ship.length : 0);
      }
    }
    sound.update(dt, this.camera.position, [viewM[0], viewM[4], viewM[8]], game.wind.strength, fires, game.phase !== 'placement', this.dread);

    const width = drawW, height = drawH;
    if (!(width > 0 && height > 0)) return;
    const t = this.renderTargets(width, height);
    this.makeFrameUniforms(width, height);
    const gl = this.gl;

    // 0. Ocean (also refreshes the readback that ship poses use below)
    this.ocean.update(this.time, dt);
    this.uDisp.value = this.ocean.displacement;
    this.uNormalFoam.value = this.ocean.normalFoam;
    this.town.chimneys.forEach((c, i) => this.particles.chimneySmoke(900000 + i, c, dt, this.dread));
    this.houseHeat.forEach((heat, i) => { if (heat > 0) this.particles.houseFire(1000000 + i, this.town.roofs[i], dt, heat); });
    this.town.beacons.forEach((b, i) => this.particles.bonfire(950000 + i, b, dt, 1.1));
    for (const e of game.drainEffects()) {
      switch (e.type) {
        case 'muzzle': this.particles.gunSmoke(e.p); break;
        case 'impact': this.particles.impact(e.p, e.hit); break;
        case 'scoutFlare': this.particles.scoutFlare(e.p, e.found); break;
        case 'steam': this.particles.steam(e.p); break;
      }
    }
    const draws = this.buildDraws(dt);
    const w = game.wind.worldDirection, ws = 0.08 + 0.12 * game.wind.strength;
    this.particles.wind = [w[0] * ws, w[1] * ws, w[2] * ws];
    this.particles.update(dt);
    this.uploadCellStates();
    const pCount = this.particles.fill(this.camera.position, this.pPosSize.array, this.pColor.array, this.pParams.array);
    for (const a of [this.pPosSize, this.pColor, this.pParams]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, pCount * 4);
      a.needsUpdate = true;
    }
    this.particleGeometry.instanceCount = pCount;
    this.particleMesh.visible = pCount > 0;

    for (const [name, batch] of this.batches.opaque) batch.set(draws.opaque.get(name));
    for (const name of draws.ghosts.map.keys()) this.roleBatch('ghost', name);
    for (const name of draws.highlights.map.keys()) this.roleBatch('highlight', name);
    for (const [name, batch] of this.batches.ghost) batch.set(draws.ghosts.get(name));
    for (const [name, batch] of this.batches.highlight) batch.set(draws.highlights.get(name));

    // 1. Shadow map
    gl.setRenderTarget(this.shadowRT);
    gl.setClearColor(0x000000, 1);
    gl.clear(true, true, false);
    this.opaqueScene.overrideMaterial = this.mat.shadow;
    gl.render(this.opaqueScene, this.dummyCamera);
    this.opaqueScene.overrideMaterial = null;

    // 2. Scene: sky then opaque world (colour + distance)
    gl.setRenderTarget(t.scene);
    gl.clear(false, true, false);
    gl.render(this.skyScene, this.dummyCamera);
    gl.render(this.opaqueScene, this.dummyCamera);

    // 3. Snapshot for refraction (the composite target shares the scene's depth)
    this.post.copy.uniforms.uSrc.value = t.scene.textures[0];
    this.fullscreen(this.post.copy, t.composite);
    this.uSceneColor.value = t.scene.textures[0];
    this.uSceneDist.value = t.scene.textures[1];

    // 4. Water + silhouettes + highlights + labels + particles
    gl.setRenderTarget(t.composite);
    gl.render(this.waterScene, this.dummyCamera);
    if (!draws.ghosts.isEmpty) {
      this.ghostScene.overrideMaterial = this.mat.silhouettePrepass;
      gl.render(this.ghostScene, this.dummyCamera);
      this.ghostScene.overrideMaterial = null;
      gl.render(this.ghostScene, this.dummyCamera);
    }
    if (!draws.highlights.isEmpty) gl.render(this.highlightScene, this.dummyCamera);
    const labels = this.showcaseMode ? [] : this.seaMenu.labels();
    this.syncLabels(labels);
    if (labels.length) gl.render(this.labelScene, this.dummyCamera);
    if (pCount > 0) gl.render(this.particleScene, this.dummyCamera);

    // 5. Bloom
    const texel = (rt) => [1 / rt.width, 1 / rt.height];
    const P = this.post;
    P.prefilter.uniforms.uSrc.value = t.composite.texture;
    P.prefilter.uniforms.uParams.value.set(...texel(t.composite), 1.6, 0.8);
    this.fullscreen(P.prefilter, t.bloom[0]);
    for (let i = 1; i < t.bloom.length; i++) {
      P.down.uniforms.uSrc.value = t.bloom[i - 1].texture;
      P.down.uniforms.uParams.value.set(...texel(t.bloom[i - 1]), 0, 0);
      this.fullscreen(P.down, t.bloom[i]);
    }
    for (let i = t.bloom.length - 2; i >= 0; i--) {
      P.up.uniforms.uSrc.value = t.bloom[i + 1].texture;
      P.up.uniforms.uParams.value.set(...texel(t.bloom[i + 1]), 0.85, 0);
      this.fullscreen(P.up, t.bloom[i]);
    }

    // 6. Grade into LDR
    P.composite.uniforms.uHdr.value = t.composite.texture;
    P.composite.uniforms.uBloom.value = t.bloom[0].texture;
    this.fullscreen(P.composite, t.ldr);

    // 7. FXAA onto the canvas
    P.fxaa.uniforms.uTex.value = t.ldr.texture;
    this.fullscreen(P.fxaa, null);
  }
}
