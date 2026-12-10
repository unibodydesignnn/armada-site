// common.js — GLSL port of ShaderCommon.h: frame uniforms, noise, the late-afternoon sky over the
// Channel (with dread), haze, BRDF, shadows, terrain and water helpers.
// Conventions vs. Metal: OpenGL clip depth [-1, 1], texture/screen origin bottom-left. Every
// screen-space lookup uses gl_FragCoord with matching render-target textures, so results agree.

export const HEADER = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DShadow;
#define PI 3.14159265358979323846
#define saturate(x) clamp(x, 0.0, 1.0)
`;

export const FRAME = /* glsl */ `
struct Frame {
  mat4 viewProj;
  mat4 invViewProj;
  mat4 lightViewProj;
  vec4 cameraPos;     // xyz, w = time (s)
  vec4 sunDir;        // xyz towards the sun, w = intensity
  vec4 sunColor;
  vec4 screen;        // w, h, 1/w, 1/h
  vec4 ocean;         // ocean m per unit, patch size (m), units per ocean m, vertical exaggeration
  vec4 waterAbsorb;   // rgb absorption per world unit
  vec4 waterScatter;  // rgb scatter colour, w = strength
  vec4 terrain;       // height texture min x, min z, size
  vec4 gridPlayer;    // min x, min z, cell, count
  vec4 gridEnemy;
  vec4 cursor;
  vec4 waterGrid;     // centre x, z, span, resolution
  vec4 cameraRight;
  vec4 cameraUp;
  vec4 mood;          // x = dread, y = sea-menu visibility
};
uniform Frame f;
`;

export const NOISE = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 fr = fract(p);
  vec2 u = fr * fr * (3.0 - 2.0 * fr);
  float a = hash12(i);
  float b = hash12(i + vec2(1, 0));
  float c = hash12(i + vec2(0, 1));
  float d = hash12(i + vec2(1, 1));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float fbm(vec2 p, int octaves) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < octaves; ++i) {
    sum += amp * valueNoise(p);
    p = p * 2.03 + vec2(1.7, 9.2);
    amp *= 0.5;
  }
  return sum;
}
`;

export const SKY = /* glsl */ `
vec3 horizonColor(vec3 dir) {
  float mu = saturate(dot(normalize(vec3(dir.x, 0.0, dir.z)), normalize(vec3(f.sunDir.x, 0.0, f.sunDir.z))));
  vec3 calm = mix(vec3(0.24, 0.29, 0.36), vec3(0.56, 0.43, 0.31), pow(mu, 6.0));
  vec3 dread = mix(vec3(0.07, 0.06, 0.06), vec3(0.26, 0.09, 0.04), pow(mu, 3.0));
  return mix(calm, dread, f.mood.x);
}

vec3 skyRadiance(vec3 dir, bool withSunDisk) {
  vec3 sun = f.sunDir.xyz;
  float y = dir.y;
  float mu = saturate(dot(dir, sun));
  float dread = f.mood.x;
  vec3 zenith = mix(vec3(0.05, 0.11, 0.26), vec3(0.04, 0.035, 0.045), dread);
  vec3 hz = horizonColor(dir);
  vec3 col = mix(hz, zenith, pow(saturate(y), 0.42));
  if (y < 0.0) {
    col = mix(hz * 0.6, vec3(0.02, 0.025, 0.035), saturate(-y * 3.0));
  }
  col += f.sunColor.rgb * (0.07 * pow(mu, 6.0) + 0.3 * pow(mu, 60.0)) * (1.0 - 0.6 * dread);
  if (y > 0.005) {
    vec2 cp = dir.xz / (y + 0.10) * 1.3 + vec2(f.cameraPos.w * (0.006 + 0.02 * dread), 0.0);
    float c = smoothstep(0.48 - 0.3 * dread, 0.82 - 0.2 * dread, fbm(cp, 5));
    float lit = pow(mu, 3.0);
    vec3 cloud = mix(vec3(0.16, 0.16, 0.2), vec3(1.0, 0.62, 0.38) * 0.9, lit * 0.8 + 0.1);
    vec3 storm = mix(vec3(0.07, 0.065, 0.07), vec3(0.35, 0.12, 0.05), lit * 0.6);
    cloud = mix(cloud, storm, dread);
    col = mix(col, cloud, c * saturate(y * 5.0) * (0.9 + 0.1 * dread));
  }
  if (withSunDisk) {
    col += f.sunColor.rgb * smoothstep(0.99955, 0.99975, mu) * 50.0;
  }
  return col;
}

vec3 skyAmbient() {
  return mix(vec3(0.13, 0.15, 0.20), vec3(0.07, 0.06, 0.06), f.mood.x);
}

vec3 applyHaze(vec3 color, vec3 worldPos) {
  vec3 d = worldPos - f.cameraPos.xyz;
  float dist = length(d);
  float dread = f.mood.x;
  float fog = 1.0 - exp(-max(dist - (34.0 - 22.0 * dread), 0.0) * (0.009 + 0.02 * dread));
  vec3 dir = d / max(dist, 1e-3);
  vec3 hz = normalize(vec3(dir.x, 0.0, dir.z));
  float mu = saturate(dot(hz, f.sunDir.xyz));
  vec3 fogColor = horizonColor(dir) + f.sunColor.rgb * (0.07 * pow(mu, 6.0) + 0.3 * pow(mu, 60.0)) * (1.0 - 0.8 * dread);
  return mix(color, fogColor, fog);
}
`;

export const BRDF = /* glsl */ `
float fresnelSchlick(float f0, float cosTheta) {
  return f0 + (1.0 - f0) * pow(1.0 - saturate(cosTheta), 5.0);
}
vec3 fresnelSchlick3(vec3 f0, float cosTheta) {
  return f0 + (1.0 - f0) * pow(1.0 - saturate(cosTheta), 5.0);
}
float ggxSpecular(vec3 N, vec3 V, vec3 L, float roughness) {
  vec3 H = normalize(V + L);
  float NdotH = saturate(dot(N, H));
  float NdotL = saturate(dot(N, L));
  float NdotV = saturate(dot(N, V)) + 1e-4;
  float a = roughness * roughness;
  float a2 = a * a;
  float d = NdotH * NdotH * (a2 - 1.0) + 1.0;
  float D = a2 / (PI * d * d);
  float k = a * 0.5;
  float G = (NdotL / (NdotL * (1.0 - k) + k)) * (NdotV / (NdotV * (1.0 - k) + k));
  return D * G / (4.0 * NdotV * max(NdotL, 1e-4)) * NdotL;
}
`;

export const SHADOW = /* glsl */ `
uniform sampler2DShadow uShadowMap;
#define SHADOW_MAP_SIZE 2048.0
float sampleShadow(vec3 worldPos, float bias) {
  vec4 lp = f.lightViewProj * vec4(worldPos, 1.0);
  vec3 p = lp.xyz / lp.w;
  vec2 uv = p.xy * 0.5 + 0.5;
  float z = p.z * 0.5 + 0.5;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0))) || z > 1.0) return 1.0;
  float texel = 1.0 / SHADOW_MAP_SIZE;
  float s = 0.0;
  for (int y = -1; y <= 1; ++y) {
    for (int x = -1; x <= 1; ++x) {
      s += texture(uShadowMap, vec3(uv + vec2(x, y) * texel * 1.25, z - bias));
    }
  }
  return s / 9.0;
}
`;

export const WATER_HELPERS = /* glsl */ `
vec2 oceanUV(vec2 worldXZ) {
  return worldXZ * f.ocean.x / f.ocean.y;
}
float terrainHeight(sampler2D heightMap, vec2 xz) {
  vec2 uv = (xz - f.terrain.xy) / f.terrain.z;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return -8.0;
  return textureLod(heightMap, uv, 0.0).r;
}
/** Light scattered towards the eye by the water column. */
vec3 waterInscatter(float shadow) {
  vec3 sunL = f.sunColor.rgb * f.sunDir.w;
  vec3 light = sunL * (0.12 + 0.25 * saturate(f.sunDir.y)) * mix(0.35, 1.0, shadow) + skyAmbient() * 0.7;
  return f.waterScatter.rgb * f.waterScatter.w * light;
}
/** Hard-edged St George's cross on a 0..1 uv square. */
float stGeorge(vec2 uv) {
  vec2 d = abs(uv - 0.5);
  return (d.x < 0.085 || d.y < 0.085) ? 1.0 : 0.0;
}
`;

/** Everything most shaders need. */
export const COMMON = HEADER + FRAME + NOISE + SKY + BRDF + WATER_HELPERS;
