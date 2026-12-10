// water.js — GLSL port of Water.metal.
// Infinite ocean: a camera-following displaced grid (snapped to its cell size so it never swims)
// surrounded by a flat skirt to the horizon. Waves shoal and calm in shallow water, break into
// foam at the shore, and the two battle grids are etched onto the surface. Also the sea labels:
// the title menu's words, floating on the swell.

import { COMMON, SHADOW } from './common.js';

const DISPLACE = /* glsl */ `
uniform sampler2D uDisp;
uniform sampler2D uHeightMap;
vec3 displaceOcean(vec2 xz, float fade, out vec2 uv, out float heightM) {
  uv = oceanUV(xz);
  vec3 d = textureLod(uDisp, uv, 0.0).xyz;
  float depth = -terrainHeight(uHeightMap, xz);
  float a = fade * smoothstep(0.05, 1.4, depth);
  heightM = d.y * a;
  return vec3(xz.x + d.x * f.ocean.z * a, d.y * f.ocean.z * f.ocean.w * a, xz.y + d.z * f.ocean.z * a);
}
`;

const WATER_OUT = /* glsl */ `
out vec3 vWorldPos;
out vec2 vOceanUV;
out float vHeightM;
`;

export const WATER_GRID_VS = COMMON + DISPLACE + WATER_OUT + /* glsl */ `
in vec3 position;   // xy = grid coordinate in [-0.5, 0.5]
void main() {
  vec2 g = position.xy;
  vec2 xz = f.waterGrid.xy + g * f.waterGrid.z;
  float edge = max(abs(g.x), abs(g.y)) * 2.0;
  float fade = 1.0 - smoothstep(0.6, 0.98, edge);
  vec2 ouv; float hm;
  vec3 wp = displaceOcean(xz, fade, ouv, hm);
  vOceanUV = ouv;
  vHeightM = hm;
  vWorldPos = wp;
  gl_Position = f.viewProj * vec4(wp, 1.0);
}
`;

export const WATER_SKIRT_VS = COMMON + WATER_OUT + /* glsl */ `
in vec3 position;
void main() {
  vec2 xz = f.waterGrid.xy + position.xz;
  vWorldPos = vec3(xz.x, 0.0, xz.y);
  vOceanUV = oceanUV(xz);
  vHeightM = 0.0;
  gl_Position = f.viewProj * vec4(vWorldPos, 1.0);
}
`;

export const WATER_FS = COMMON + SHADOW + /* glsl */ `
uniform sampler2D uNormalFoam;
uniform sampler2D uSceneColor;
uniform sampler2D uSceneDist;
uniform sampler2D uHeightMap;
uniform sampler2D uEnemyCells;
uniform sampler2D uPlayerCells;
in vec3 vWorldPos;
in vec2 vOceanUV;
in float vHeightM;
layout(location = 0) out vec4 oColor;

/** Anti-aliased grid lines for a board; returns line coverage and writes the cell coords. */
float boardLines(vec2 xz, vec4 g, out vec2 local) {
  local = (xz - g.xy) / g.z;
  float n = g.w;
  vec2 fw = max(fwidth(local), vec2(1e-4));
  if (any(lessThan(local, vec2(-0.05))) || any(greaterThan(local, vec2(n + 0.05)))) return 0.0;
  vec2 d = abs(fract(local + 0.5) - 0.5);
  vec2 l = 1.0 - smoothstep(fw * 0.6, fw * 1.6, d);
  float inner = max(l.x, l.y);
  vec2 b = min(abs(local), abs(local - n));
  vec2 lb = 1.0 - smoothstep(fw * 1.0, fw * 3.0, b);
  float border = max(lb.x * step(-0.05, local.y) * step(local.y, n + 0.05),
                     lb.y * step(-0.05, local.x) * step(local.x, n + 0.05));
  return max(inner * 0.55, border);
}

void main() {
  vec3 C = f.cameraPos.xyz;
  vec3 P = vWorldPos;
  vec3 toP = P - C;
  float fragDist = length(toP);
  vec3 rd = toP / fragDist;
  vec3 V = -rd;
  float ex = f.ocean.w;
  vec3 L = f.sunDir.xyz;
  vec3 sunL = f.sunColor.rgb * f.sunDir.w;
  float time = f.cameraPos.w;

  float seabed = terrainHeight(uHeightMap, P.xz);
  float waterDepth = P.y - seabed;
  float calm = smoothstep(0.05, 1.2, -seabed);

  // ---- Normal: FFT slopes + finer rotated detail, flattened with distance ----
  vec4 nf = texture(uNormalFoam, vOceanUV);
  vec2 slope = nf.xy * ex;
  vec2 rippleUV = mat2(vec2(0.8, -0.6), vec2(0.6, 0.8)) * vOceanUV * 4.3 + 0.31;
  slope += texture(uNormalFoam, rippleUV).xy * ex * 0.3;
  float nearFade = 1.0 - smoothstep(8.0, 35.0, fragDist);
  vec2 capUV = mat2(vec2(0.5, 0.87), vec2(-0.87, 0.5)) * vOceanUV * 11.3 + vec2(0.53, 0.17) + time * 0.004;
  slope += texture(uNormalFoam, capUV).xy * ex * 0.16 * nearFade;
  slope *= mix(1.0, 0.35, saturate(fragDist / 140.0)) * mix(0.35, 1.0, calm);
  vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));
  float NdotV = saturate(dot(N, V));

  float shadow = sampleShadow(P, 0.003);

  // ---- Refraction + absorption along the real water path ----
  vec2 screenUV = gl_FragCoord.xy * f.screen.zw;
  float d0 = texture(uSceneDist, screenUV).r;
  float approxThick = clamp(d0 - fragDist, 0.0, 6.0);
  vec2 offset = vec2(N.x, N.z) * 0.05 * saturate(approxThick) * (12.0 / max(fragDist, 4.0));
  vec2 ruv = screenUV + offset;
  float dR = texture(uSceneDist, ruv).r;
  if (dR < fragDist) { ruv = screenUV; dR = d0; }
  vec3 background = texture(uSceneColor, ruv).rgb;
  float thickness = clamp(dR - fragDist, 0.0, 60.0);
  vec3 T = exp(-f.waterAbsorb.rgb * thickness);
  vec3 refracted = background * T + waterInscatter(shadow) * (1.0 - T);

  // ---- Reflection: sky + screen-space reflections of ships, town and island ----
  vec3 R = reflect(rd, N);
  R.y = abs(R.y);
  vec3 reflected = skyRadiance(R, false);
  {
    float stepLen = 0.18 + fragDist * 0.004;
    vec3 pos = P;
    for (int i = 0; i < 18; ++i) {
      pos += R * stepLen;
      stepLen *= 1.22;
      vec4 clip = f.viewProj * vec4(pos, 1.0);
      if (clip.w <= 0.0) break;
      vec2 suv = clip.xy / clip.w * 0.5 + 0.5;
      if (any(lessThan(suv, vec2(0.0))) || any(greaterThan(suv, vec2(1.0)))) break;
      float sceneD = texture(uSceneDist, suv).r;
      float rayD = length(pos - C);
      float delta = rayD - sceneD;
      vec3 hitP = C + normalize(pos - C) * sceneD;
      if (sceneD < 1e5 && hitP.y > -0.05 && delta > 0.0 && delta < stepLen * 2.0 + 0.25) {
        vec2 edge = smoothstep(vec2(0.0), vec2(0.08), suv) * smoothstep(vec2(1.0), vec2(0.92), suv);
        float fade = edge.x * edge.y * (1.0 - float(i) / 18.0) * saturate(R.y * 6.0 + 0.3);
        vec3 hitColor = texture(uSceneColor, suv).rgb;
        reflected = mix(reflected, hitColor, fade);
        break;
      }
    }
  }
  float F = fresnelSchlick(0.02, NdotV);
  vec3 color = mix(refracted, reflected, F);

  // ---- Sun glitter ----
  vec3 H = normalize(V + L);
  float glintRough = mix(0.08, 0.22, saturate(fragDist / 80.0));
  color += sunL * ggxSpecular(N, V, L, glintRough) * fresnelSchlick(0.02, saturate(dot(H, V))) * shadow;

  // ---- Crest sub-surface scattering ----
  float crest = saturate(vHeightM * 0.5 + 0.2);
  vec3 Ht = normalize(L + N * 0.45);
  float sss = pow(saturate(dot(V, -Ht)), 4.0) * crest + 0.1 * crest * saturate(dot(N, L));
  color += vec3(0.05, 0.30, 0.27) * sss * sunL * 0.12 * shadow;

  // ---- Foam: lacy breaking crests, shore break, contact foam around hulls / piers / quay ----
  float foamNoise = fbm(P.xz * 3.5 + vec2(time * 0.15, time * 0.07), 3);
  float lace = fbm(P.xz * 11.0 + vec2(time * 0.22, -time * 0.1), 3);
  lace = smoothstep(0.38, 0.72, lace * 0.7 + foamNoise * 0.5);
  float crestFoam = saturate(nf.z * 1.5);
  float foamMask = crestFoam * mix(lace * 0.85, 1.0, crestFoam * crestFoam * 0.4) * calm;
  float shore = 1.0 - smoothstep(0.0, 0.35, waterDepth);
  float surf = smoothstep(0.35, 0.7, foamNoise + 0.25 * sin(time * 1.4 - seabed * 9.0));
  foamMask = saturate(foamMask + shore * surf * 0.9);
  float verticalGap = (d0 - fragDist) * max(abs(rd.y), 0.15);
  float contact = d0 < 1e5 ? 1.0 - smoothstep(0.0, 0.07, verticalGap) : 0.0;
  foamMask = saturate(foamMask + contact * (0.35 + 0.65 * lace));
  vec3 foamColor = vec3(0.85, 0.88, 0.9) * (sunL * (0.2 + 0.3 * saturate(dot(N, L))) * shadow * 0.5 + skyAmbient() * 1.2);
  color = mix(color, foamColor, foamMask);

  // ---- Battle grids etched on the water, with per-cell knowledge / targeting overlays ----
  float distFade = (1.0 - smoothstep(85.0, 140.0, fragDist)) * (1.0 - f.mood.y);
  float pulse = 0.75 + 0.25 * sin(time * 5.0);
  vec2 local;
  float enemyLines = boardLines(P.xz, f.gridEnemy, local);
  if (all(greaterThanEqual(local, vec2(0.0))) && all(lessThan(local, vec2(f.gridEnemy.w)))) {
    vec4 cs = texelFetch(uEnemyCells, ivec2(local), 0);
    vec2 inCell = abs(fract(local) - 0.5);
    float edge = smoothstep(0.36, 0.47, max(inCell.x, inCell.y));
    float xMark = 1.0 - smoothstep(0.02, 0.06, abs(inCell.x - inCell.y));
    color = mix(color, color * 0.55 + vec3(0.02, 0.025, 0.03), cs.r * 0.8);
    color += vec3(0.5, 0.55, 0.6) * cs.r * xMark * 0.12 * distFade;
    color += vec3(1.0, 0.6, 0.15) * cs.g * (0.07 + edge * 0.25) * distFade;
    color += vec3(1.0, 0.78, 0.35) * cs.b * (0.12 + edge * 0.9) * pulse;
  }
  color += vec3(0.55, 0.62, 0.7) * enemyLines * 0.18 * distFade;

  float playerLines = boardLines(P.xz, f.gridPlayer, local);
  if (all(greaterThanEqual(local, vec2(0.0))) && all(lessThan(local, vec2(f.gridPlayer.w)))) {
    vec4 cs = texelFetch(uPlayerCells, ivec2(local), 0);
    vec2 inCell = abs(fract(local) - 0.5);
    float edge = smoothstep(0.36, 0.47, max(inCell.x, inCell.y));
    color += vec3(1.0, 0.15, 0.1) * cs.r * (0.15 + edge * 0.8);
    color += vec3(0.3, 0.85, 1.0) * cs.a * (0.1 + edge * 0.7) * pulse;
  }
  color += vec3(0.9, 0.7, 0.35) * playerLines * 0.14 * distFade;

  color = applyHaze(color, P);
  oColor = vec4(color, 1.0);
}
`;

// ---------------------------------------------------------------------------------------------
// Sea labels: each label is a 64×16 strip of quads laid on the water and displaced by the same
// FFT ocean, so the words ride the waves. The glyph texture carries ink in R and a halo in G.
// ---------------------------------------------------------------------------------------------

const LABEL_PARAMS = /* glsl */ `
uniform vec4 uRect;   // centre x, centre z, half width (x), half depth (z)
uniform vec4 uStyle;  // x appear, y press, z dim, w title (1) / item (0) / surf (2)
uniform vec4 uAxis;   // xy: world xz direction the text reads along
`;

export const SEA_LABEL_VS = COMMON + DISPLACE + LABEL_PARAMS + /* glsl */ `
in vec3 position;  // xy = uv on the label strip
out vec3 vWorldPos;
out vec2 vUV;
out float vBob;
void main() {
  vec2 uv = position.xy;
  vec2 across = uAxis.xy, down = vec2(-uAxis.y, uAxis.x);
  vec2 xz = uRect.xy + across * ((uv.x - 0.5) * 2.0 * uRect.z) + down * ((uv.y - 0.5) * 2.0 * uRect.w);
  vec2 ouv; float heightM;
  vec3 wp = displaceOcean(xz, 1.0, ouv, heightM);
  float appear = uStyle.x;
  wp.y += 0.22 - (1.0 - appear) * 1.1 - uStyle.y * 0.45;
  vWorldPos = wp;
  gl_Position = f.viewProj * vec4(wp, 1.0);
  vUV = uv;
  vBob = heightM;
}
`;

export const SEA_LABEL_FS = COMMON + LABEL_PARAMS + /* glsl */ `
uniform sampler2D uGlyphs;
in vec3 vWorldPos;
in vec2 vUV;
in float vBob;
layout(location = 0) out vec4 oColor;
vec4 glyph(vec2 uv) {
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec4(0.0);
  return texture(uGlyphs, uv);
}
void main() {
  vec2 g = glyph(vUV).rg;
  float ink = g.r;
  float press = uStyle.y;
  float dim = uStyle.z;
  float title = uStyle.w;

  vec2 texSize = vec2(textureSize(uGlyphs, 0));
  vec2 texel = 1.0 / texSize;
  vec2 across = uAxis.xy, down = vec2(-uAxis.y, uAxis.x);
  vec2 sunXZ = normalize(f.sunDir.xz + vec2(1e-4, 0.0));
  vec2 toSun = vec2(dot(sunXZ, across), dot(sunXZ, down));
  vec2 o = toSun * texel * 3.0;
  float emboss = glyph(vUV - o).r - glyph(vUV + o).r;
  vec2 suv = vUV + toSun * texel * 14.0;
  float shadow = (any(lessThan(suv, vec2(0.0))) || any(greaterThan(suv, vec2(1.0)))) ? 0.0 : textureLod(uGlyphs, suv, 2.0).r;

  vec2 t = vUV * texSize / 48.0;
  float grain = valueNoise(vec2(t.x * 0.5, t.y * 6.0)) * 0.6 + valueNoise(vec2(t.x * 1.7, t.y * 15.0)) * 0.4;
  float rings = 0.5 + 0.5 * sin(t.y * 7.0 + valueNoise(t * 0.7) * 7.0);
  vec3 lightWood = mix(vec3(0.66, 0.45, 0.24), vec3(0.52, 0.28, 0.14), title);
  vec3 darkWood = mix(vec3(0.40, 0.24, 0.11), vec3(0.30, 0.13, 0.07), title);
  vec3 albedo = mix(darkWood, lightWood, saturate(grain * 0.75 + rings * 0.35));

  vec3 light = skyAmbient() * 2.2 + f.sunColor.rgb * f.sunDir.w * 0.1;
  vec3 inkCol = albedo * light * (1.0 + clamp(emboss, -1.0, 1.0) * 0.55);
  inkCol *= 1.0 - 0.45 * (1.0 - smoothstep(0.5, 0.95, ink));
  inkCol = mix(inkCol, inkCol * 1.7 + vec3(0.12, 0.07, 0.02), press);
  inkCol = mix(inkCol, mix(inkCol, vec3(dot(inkCol, vec3(0.33))), 0.7) * 0.75, dim);
  ink *= 1.0 - 0.2 * dim;

  vec3 haloCol = vec3(0.004, 0.012, 0.02);
  float haloA = max(shadow * 0.6, smoothstep(0.0, 0.8, g.g) * 0.2) * (1.0 - 0.5 * dim) * (1.0 - ink);

  if (title > 1.5) {
    ink = 0.0;
    haloCol = vec3(0.92, 0.95, 0.96) * (skyAmbient() * 2.6 + f.sunColor.rgb * f.sunDir.w * 0.08);
    haloA = g.g * (0.55 + 0.25 * sin(f.cameraPos.w * 1.3 + vWorldPos.x * 0.7 + vWorldPos.z * 0.4));
  }
  float alpha = (ink + haloA) * saturate(uStyle.x * 1.4);
  if (alpha < 0.003) discard;
  vec3 col = (inkCol * ink + haloCol * haloA) / max(ink + haloA, 1e-4);
  col = applyHaze(col, vWorldPos);
  oColor = vec4(col * alpha, alpha);
}
`;
