// ocean.js — GLSL port of Ocean.metal (Tessendorf FFT ocean).
//   1. init      – JONSWAP spectrum + directional spreading → h0(k), conj(h0(-k))   (once)
//   2. time      – dispersion → packed spectra (displacements + derivatives)       (per frame)
//   3. fft       – radix-2 inverse FFT, Stockham passes: 8 along rows, 8 along columns
//   4. combine   – displacement map, slopes, Jacobian and temporally-accumulated foam
// Metal ran these as compute kernels; here each is a fragment pass over a 256² float target.

const HEAD = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
#define PI 3.14159265358979323846
#define OCEAN_N 256
const float kGravity = 9.81;
uniform vec4 uSpectrum; // patch size (m), wind speed (m/s), fetch (m), JONSWAP gamma
uniform vec4 uWind;     // wind dir xy, short-wave damping length (m), amplitude gain
uniform vec4 uSim;      // time (s), choppiness, foam decay per frame, foam Jacobian threshold
uniform vec4 uExtra;    // foam gain, dt
vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
vec2 mulI(vec2 a) { return vec2(-a.y, a.x); }
vec2 waveVector(ivec2 id) {
  vec2 n = vec2(id - ivec2(OCEAN_N / 2));
  return n * (2.0 * PI / uSpectrum.x);
}
`;

export const OCEAN_VS = /* glsl */ `
precision highp float;
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

export const OCEAN_INIT_FS = HEAD + /* glsl */ `
layout(location = 0) out vec4 oH0;
uint pcgHash(uint v) {
  uint state = v * 747796405u + 2891336453u;
  uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
vec2 gaussianPair(uint index) {
  float u1 = max(float(pcgHash(index * 2u + 11u)) / 4294967296.0, 1e-7);
  float u2 = float(pcgHash(index * 2u + 12u)) / 4294967296.0;
  float r = sqrt(-2.0 * log(u1));
  return r * vec2(cos(2.0 * PI * u2), sin(2.0 * PI * u2));
}
float jonswap(float omega) {
  float U = uSpectrum.y;
  float F = uSpectrum.z;
  float gamma = uSpectrum.w;
  float alpha = 0.076 * pow(U * U / (F * kGravity), 0.22);
  float wp = 22.0 * pow(kGravity * kGravity / (U * F), 1.0 / 3.0);
  float sigma = omega <= wp ? 0.07 : 0.09;
  float r = exp(-(omega - wp) * (omega - wp) / (2.0 * sigma * sigma * wp * wp));
  return alpha * kGravity * kGravity / pow(omega, 5.0) * exp(-1.25 * pow(wp / omega, 4.0)) * pow(gamma, r);
}
float directionalSpread(float theta) {
  float c = cos(0.5 * theta);
  float c2 = c * c;
  float lobe = 0.8104 * pow(c2, 8.0);
  return mix(1.0 / (2.0 * PI), lobe, 0.92);
}
vec2 initialAmplitude(vec2 k, uint seed) {
  float kLen = length(k);
  if (kLen < 1e-4) return vec2(0.0);
  float omega = sqrt(kGravity * kLen);
  float dOmegadk = kGravity / (2.0 * omega);
  float theta = atan(k.y, k.x) - atan(uWind.y, uWind.x);
  float S = jonswap(omega) * directionalSpread(theta);
  float dk = 2.0 * PI / uSpectrum.x;
  float amp = sqrt(0.25 * S * dOmegadk / kLen * dk * dk);
  float damp = kLen * uWind.z;
  amp *= exp(-damp * damp);
  amp *= uWind.w;
  return gaussianPair(seed) * amp;
}
void main() {
  ivec2 id = ivec2(gl_FragCoord.xy);
  vec2 k = waveVector(id);
  ivec2 mirrored = (ivec2(OCEAN_N) - id) % OCEAN_N;
  vec2 hk = initialAmplitude(k, uint(id.y * OCEAN_N + id.x));
  vec2 hmk = initialAmplitude(-k, uint(mirrored.y * OCEAN_N + mirrored.x));
  oH0 = vec4(hk, hmk.x, -hmk.y);
}
`;

export const OCEAN_TIME_FS = HEAD + /* glsl */ `
uniform sampler2D uH0;
layout(location = 0) out vec4 oA;
layout(location = 1) out vec4 oB;
void main() {
  ivec2 id = ivec2(gl_FragCoord.xy);
  vec2 k = waveVector(id);
  float kLen = length(k);
  if (kLen < 1e-4) { oA = vec4(0.0); oB = vec4(0.0); return; }
  vec4 h0v = texelFetch(uH0, id, 0);
  float omega = sqrt(kGravity * kLen);
  float phase = omega * uSim.x;
  vec2 e = vec2(cos(phase), sin(phase));
  vec2 h = cmul(h0v.xy, e) + cmul(h0v.zw, vec2(e.x, -e.y));
  vec2 kn = k / kLen;
  vec2 ih = mulI(h);
  vec2 Dx = kn.x * ih;
  vec2 Dz = kn.y * ih;
  vec2 dDydx = k.x * ih;
  vec2 dDydz = k.y * ih;
  vec2 dDxdx = -(k.x * kn.x) * h;
  vec2 dDzdz = -(k.y * kn.y) * h;
  vec2 dDxdz = -(k.x * kn.y) * h;
  oA = vec4(Dx + mulI(h), Dz + mulI(dDxdz));
  oB = vec4(dDydx + mulI(dDydz), dDxdx + mulI(dDzdz));
}
`;

/** One Stockham radix-2 stage of the inverse DFT, applied to two textures (four complex signals). */
export const OCEAN_FFT_FS = HEAD + /* glsl */ `
uniform sampler2D uInA;
uniform sampler2D uInB;
uniform int uHorizontal;
uniform float uSubSize;   // 2, 4, … 256
layout(location = 0) out vec4 oA;
layout(location = 1) out vec4 oB;
void main() {
  ivec2 id = ivec2(gl_FragCoord.xy);
  float index = float(uHorizontal != 0 ? id.x : id.y);
  float half_ = uSubSize * 0.5;
  float evenIndex = floor(index / uSubSize) * half_ + mod(index, half_);
  int e = int(evenIndex);
  int o = e + OCEAN_N / 2;
  ivec2 ep = uHorizontal != 0 ? ivec2(e, id.y) : ivec2(id.x, e);
  ivec2 op = uHorizontal != 0 ? ivec2(o, id.y) : ivec2(id.x, o);
  float angle = 2.0 * PI * index / uSubSize;     // + sign: inverse transform
  vec2 w = vec2(cos(angle), sin(angle));
  vec4 a = texelFetch(uInA, ep, 0), b = texelFetch(uInA, op, 0);
  vec4 c = texelFetch(uInB, ep, 0), d = texelFetch(uInB, op, 0);
  oA = a + vec4(cmul(w, b.xy), cmul(w, b.zw));
  oB = c + vec4(cmul(w, d.xy), cmul(w, d.zw));
}
`;

export const OCEAN_COMBINE_FS = HEAD + /* glsl */ `
uniform sampler2D uSpatialA;
uniform sampler2D uSpatialB;
uniform sampler2D uPrevNormalFoam;
layout(location = 0) out vec4 oDisplacement;
layout(location = 1) out vec4 oNormalFoam;
void main() {
  ivec2 id = ivec2(gl_FragCoord.xy);
  float s = ((id.x + id.y) & 1) != 0 ? -1.0 : 1.0;
  vec4 a = texelFetch(uSpatialA, id, 0) * s;
  vec4 b = texelFetch(uSpatialB, id, 0) * s;
  float lambda = uSim.y;
  float Dx = a.x, Dy = a.y, Dz = a.z, dDxdz = a.w;
  float dDydx = b.x, dDydz = b.y, dDxdx = b.z, dDzdz = b.w;
  oDisplacement = vec4(lambda * Dx, Dy, lambda * Dz, 0.0);
  float jxx = 1.0 + lambda * dDxdx;
  float jzz = 1.0 + lambda * dDzdz;
  float jxz = lambda * dDxdz;
  float J = jxx * jzz - jxz * jxz;
  vec2 slope = vec2(dDydx / max(jxx, 0.2), dDydz / max(jzz, 0.2));
  float prev = texelFetch(uPrevNormalFoam, id, 0).z;
  float fresh = clamp((uSim.w - J) * uExtra.x, 0.0, 1.0);
  float foam = max(prev * uSim.z, fresh);
  oNormalFoam = vec4(slope, foam, J);
}
`;

/** Low-mip copy of the displacement map for CPU buoyancy (64×64 = mip 2). */
export const OCEAN_READBACK_FS = /* glsl */ `
precision highp float;
uniform sampler2D uDisp;
layout(location = 0) out vec4 oColor;
void main() {
  ivec2 id = ivec2(gl_FragCoord.xy);
  oColor = texelFetch(uDisp, id, 2);
}
`;
