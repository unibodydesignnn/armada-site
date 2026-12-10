// scene.js — GLSL port of Scene.metal: sky, instanced lit meshes (terrain, town, ships, figures,
// pegs), shadow-map depth, and the ghostly silhouettes / selection glow over ships.

import { COMMON, SHADOW } from './common.js';

const MESH_INPUTS = /* glsl */ `
in vec3 position;
in vec4 aNormal;   // xyz, w = material kind
in vec4 aUV;       // xy, z = flutter, w = emblem
in vec4 aColor;    // rgb, a = roughness / emissive intensity
in vec4 iM0;
in vec4 iM1;
in vec4 iM2;
in vec4 iM3;
in vec4 iTint;     // rgb tint, w = emission / reveal / phase
in vec4 iExtra;    // x = opacity (dithered fade)

/** Cloth flutter (sails, flags, pennants) in mesh space. */
vec3 animatedPosition(float time, float phase) {
  vec3 p = position;
  float amp = aUV.z;
  if (amp > 0.0) {
    float w = sin(time * 2.3 + p.x * 4.0 + p.y * 3.0 + phase * 6.2831) * 0.6
            + sin(time * 3.7 + p.z * 5.0 + phase * 2.0) * 0.4;
    p += aNormal.xyz * w * amp;
  }
  return p;
}
`;

export const MESH_VS = COMMON + MESH_INPUTS + /* glsl */ `
out vec3 vWorldPos;
out vec3 vNormal;
out vec2 vUV;
out vec4 vColor;
out vec4 vTint;
flat out float vMaterial;
out float vEmblem;
out float vFlutter;
out float vFade;
void main() {
  mat4 model = mat4(iM0, iM1, iM2, iM3);
  vec3 p = animatedPosition(f.cameraPos.w, iTint.w);
  vec4 wp = model * vec4(p, 1.0);
  gl_Position = f.viewProj * wp;
  vWorldPos = wp.xyz;
  vNormal = (model * vec4(aNormal.xyz, 0.0)).xyz;
  vUV = aUV.xy;
  vColor = aColor;
  vTint = iTint;
  vMaterial = aNormal.w;
  vEmblem = aUV.w;
  vFlutter = aUV.z;
  vFade = iExtra.x;
}
`;

export const SHADOW_VS = COMMON + MESH_INPUTS + /* glsl */ `
void main() {
  mat4 model = mat4(iM0, iM1, iM2, iM3);
  vec3 p = animatedPosition(f.cameraPos.w, iTint.w);
  gl_Position = f.lightViewProj * (model * vec4(p, 1.0));
}
`;

export const SHADOW_FS = COMMON + /* glsl */ `
layout(location = 0) out vec4 oColor;
void main() { oColor = vec4(0.0); }
`;

export const SKY_FS = COMMON + /* glsl */ `
layout(location = 0) out vec4 oColor;
layout(location = 1) out vec4 oDist;
void main() {
  vec2 ndc = gl_FragCoord.xy * f.screen.zw * 2.0 - 1.0;
  vec4 wp = f.invViewProj * vec4(ndc, 1.0, 1.0);
  vec3 dir = normalize(wp.xyz / wp.w - f.cameraPos.xyz);
  oColor = vec4(skyRadiance(dir, true), 1.0);
  oDist = vec4(1e6);
}
`;

export const OPAQUE_FS = COMMON + SHADOW + /* glsl */ `
uniform sampler2D uNormalFoam;
in vec3 vWorldPos;
in vec3 vNormal;
in vec2 vUV;
in vec4 vColor;
in vec4 vTint;
flat in float vMaterial;
in float vEmblem;
in float vFlutter;
in float vFade;
layout(location = 0) out vec4 oColor;
layout(location = 1) out vec4 oDist;

#define MAT_STANDARD 0
#define MAT_TERRAIN  1
#define MAT_WOOD     2
#define MAT_CLOTH    3
#define MAT_STONE    4
#define MAT_ROOF     5
#define MAT_EMISSIVE 7
#define MAT_METAL    8
#define MAT_FOLIAGE  10
#define MAT_TINTED   12
#define MAT_FOAM     14

/** First-order caustics from the divergence of the wave slope field. */
float causticIntensity(vec2 surfaceXZ, float depth) {
  vec2 uv = oceanUV(surfaceXZ);
  float e = 2.0 / 256.0;
  float lod = 1.0;
  float sxp = textureLod(uNormalFoam, uv + vec2(e, 0), lod).x;
  float sxm = textureLod(uNormalFoam, uv - vec2(e, 0), lod).x;
  float szp = textureLod(uNormalFoam, uv + vec2(0, e), lod).y;
  float szm = textureLod(uNormalFoam, uv - vec2(0, e), lod).y;
  float worldStep = e * f.ocean.y / f.ocean.x;
  float div = ((sxp - sxm) + (szp - szm)) * f.ocean.w / (2.0 * worldStep);
  float I = 1.0 / max(1.0 + 0.25 * depth * div, 0.3);
  return clamp(mix(1.0, pow(I, 1.3), 0.85), 0.3, 3.0);
}

const float bayer[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);

void main() {
  // Ships sailing out of sight dissolve with an ordered dither.
  if (vFade < 0.999) {
    ivec2 q = ivec2(gl_FragCoord.xy) % 4;
    if (vFade <= (bayer[q.y * 4 + q.x] + 0.5) / 16.0) discard;
  }
  int material = int(vMaterial + 0.5);
  vec3 P = vWorldPos;
  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing) N = -N;
  vec3 C = f.cameraPos.xyz;
  vec3 V = normalize(C - P);
  vec3 L = f.sunDir.xyz;
  vec3 sunL = f.sunColor.rgb * f.sunDir.w;
  float time = f.cameraPos.w;

  vec3 albedo = vColor.rgb;
  float roughness = vColor.a;
  float metallic = 0.0;
  vec3 emission = vec3(0.0);
  float translucency = 0.0;
  float wrap = 0.0;
  vec2 uv = vUV;

  if (material == MAT_EMISSIVE) {
    float flicker = 0.85 + 0.15 * sin(time * 9.0 + P.x * 13.0) * sin(time * 5.3 + P.z * 7.0);
    oColor = vec4(applyHaze(vColor.rgb * vColor.a * flicker, P), 1.0);
    oDist = vec4(length(P - C));
    return;
  } else if (material == MAT_TERRAIN) {
    float n = valueNoise(P.xz * 7.0) * 0.5 + valueNoise(P.xz * 23.0) * 0.5;
    albedo *= 0.82 + 0.36 * n;
  } else if (material == MAT_WOOD) {
    float plank = fract(uv.y);
    float seam = smoothstep(0.0, 0.07, plank) * (0.82 + 0.18 * smoothstep(1.0, 0.75, plank));
    float grain = valueNoise(vec2(uv.x * 9.0, floor(uv.y) * 7.3 + uv.y * 0.6)) * 0.6
                + valueNoise(vec2(uv.x * 40.0, uv.y * 3.0)) * 0.4;
    albedo *= (0.72 + 0.38 * grain) * mix(0.55, 1.0, seam);
    albedo *= 0.9 + 0.2 * hash12(vec2(floor(uv.y), floor(uv.x * 1.7)));
  } else if (material == MAT_CLOTH) {
    if (vEmblem > 0.5) albedo = mix(albedo, vec3(0.62, 0.05, 0.04), stGeorge(uv));
    float weave = 0.92 + 0.08 * valueNoise(uv * vec2(60.0, 60.0));
    float seams = 1.0 - 0.08 * smoothstep(0.45, 0.5, abs(fract(uv.x * 6.0) - 0.5));
    albedo *= weave * seams * (0.85 + 0.15 * valueNoise(uv * 5.0));
    if (vFlutter > 0.0) translucency = 0.45;
    wrap = 0.3;
  } else if (material == MAT_STONE) {
    vec2 s = vec2(uv.x * 4.0, uv.y * 7.0);
    float row = floor(s.y);
    s.x += mod(row, 2.0) * 0.5;
    vec2 cell = fract(s);
    float mortar = smoothstep(0.0, 0.06, cell.x) * smoothstep(1.0, 0.94, cell.x)
                 * smoothstep(0.0, 0.1, cell.y) * smoothstep(1.0, 0.9, cell.y);
    float blockTone = 0.8 + 0.35 * hash12(floor(s));
    albedo *= mix(0.55, blockTone, mortar) * (0.9 + 0.2 * valueNoise(uv * 30.0));
    albedo *= mix(0.55, 1.0, smoothstep(-0.2, 0.6, P.y));
  } else if (material == MAT_ROOF) {
    float course = fract(uv.y * 9.0);
    float tex = valueNoise(vec2(uv.x * 30.0, uv.y * 9.0)) * 0.5 + valueNoise(uv * 80.0) * 0.5;
    albedo *= (0.7 + 0.45 * tex) * mix(0.65, 1.0, smoothstep(0.0, 0.25, course));
  } else if (material == MAT_METAL) {
    metallic = 1.0;
  } else if (material == MAT_FOLIAGE) {
    float n = valueNoise(P.xz * 9.0 + P.y * 5.0);
    albedo *= 0.65 + 0.6 * n;
    albedo = mix(albedo, albedo * vec3(1.25, 1.1, 0.6), saturate(N.y) * 0.4);
    wrap = 0.45;
    translucency = 0.15;
  } else if (material == MAT_TINTED) {
    albedo *= vTint.rgb;
    emission = vTint.rgb * vTint.w;
  } else if (material == MAT_FOAM) {
    albedo = vec3(0.9, 0.93, 0.95);
    emission = vec3(0.25, 0.28, 0.3);
    roughness = 0.6;
  }

  // ---- Shadows and under-water light transport ----
  float NdotLraw = dot(N, L);
  float bias = 0.0015 + 0.004 * (1.0 - saturate(NdotLraw));
  float shadow = sampleShadow(P + N * 0.01, bias);
  vec3 lightTint = vec3(shadow);
  vec3 ambient = mix(vec3(0.09, 0.08, 0.07), skyAmbient(), saturate(N.y * 0.5 + 0.5));
  if (P.y < 0.0) {
    float depth = -P.y;
    vec3 Lr = refract(-L, vec3(0, 1, 0), 1.0 / 1.333);
    float path = depth / max(-Lr.y, 0.2);
    vec2 surfaceXZ = P.xz + Lr.xz / min(Lr.y, -0.2) * depth;
    lightTint *= exp(-f.waterAbsorb.rgb * path) * causticIntensity(surfaceXZ, depth);
    ambient = ambient * exp(-f.waterAbsorb.rgb * depth) + waterInscatter(1.0) * 0.4;
    L = -Lr;
  }

  float NdotL = saturate((dot(N, L) + wrap) / (1.0 + wrap));
  float NdotV = saturate(dot(N, V));
  vec3 F0 = mix(vec3(0.04), albedo, metallic);
  vec3 diffuse = albedo * (1.0 - metallic) * (sunL * NdotL * lightTint + ambient);
  diffuse += albedo * sunL * lightTint * translucency * saturate(-dot(N, L)) * 0.6;
  vec3 H = normalize(V + L);
  vec3 F = fresnelSchlick3(F0, saturate(dot(H, V)));
  vec3 specular = F * ggxSpecular(N, V, L, max(roughness, 0.06)) * sunL * lightTint;
  vec3 env = skyRadiance(reflect(-V, N), false) * fresnelSchlick3(F0, NdotV) * (1.0 - roughness) * (1.0 - roughness);
  vec3 color = diffuse + specular + env * 0.8 + emission;

  oColor = vec4(applyHaze(color, P), 1.0);
  oDist = vec4(length(P - C));
}
`;

// ---------------------------------------------------------------------------------------------
// Enemy ship silhouettes and the selection glow
// ---------------------------------------------------------------------------------------------

export const SILHOUETTE_VS = COMMON + MESH_INPUTS + /* glsl */ `
out vec3 vWorldPos;
out vec3 vNormal;
out float vReveal;
out vec4 vTint;
void main() {
  mat4 model = mat4(iM0, iM1, iM2, iM3);
  vec3 p = animatedPosition(f.cameraPos.w, 0.0);
  vec4 wp = model * vec4(p, 1.0);
  gl_Position = f.viewProj * wp;
  vWorldPos = wp.xyz;
  vNormal = (model * vec4(aNormal.xyz, 0.0)).xyz;
  vReveal = iTint.w;
  vTint = iTint;
}
`;

const SIL_IN = /* glsl */ `
in vec3 vWorldPos;
in vec3 vNormal;
in float vReveal;
in vec4 vTint;
layout(location = 0) out vec4 oColor;
`;

/** Additive selection glow over a visible ship. tint.rgb = colour, tint.w = strength. */
export const HIGHLIGHT_FS = COMMON + SIL_IN + /* glsl */ `
void main() {
  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(f.cameraPos.xyz - vWorldPos);
  float rim = pow(1.0 - saturate(abs(dot(N, V))), 2.0);
  oColor = vec4(vTint.rgb * (0.18 + rim * 1.1) * vTint.w, 0.0);
}
`;

export const SILHOUETTE_FS = COMMON + SIL_IN + /* glsl */ `
void main() {
  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(f.cameraPos.xyz - vWorldPos);
  float rim = pow(1.0 - saturate(abs(dot(N, V))), 2.5);
  float shimmer = 0.85 + 0.15 * sin(f.cameraPos.w * 2.0 + vWorldPos.y * 8.0);
  vec3 body = vec3(0.03, 0.04, 0.055);
  vec3 glow = vec3(0.5, 0.68, 0.8) * (rim * 0.9 + 0.05) * shimmer;
  float alpha = saturate(vReveal) * mix(0.55, 0.95, vReveal);
  oColor = vec4((body + glow) * alpha, alpha);
}
`;
