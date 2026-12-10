// post.js — GLSL ports of Particles.metal and Post.metal (bloom, composite + grade, FXAA).

import { COMMON } from './common.js';

// ---------------------------------------------------------------------------------------------
// Particles: camera-facing soft particles — lit smoke (premultiplied) and additive fire.
// ---------------------------------------------------------------------------------------------

export const PARTICLE_VS = COMMON + /* glsl */ `
in vec3 position;     // quad corner in [-1, 1]
in vec4 iPosSize;
in vec4 iColor;
in vec4 iParams;
out vec3 vWorldPos;
out vec2 vUV;
out vec4 vColor;
flat out float vKind;
flat out float vSeed;
out float vViewDist;
void main() {
  vec2 c = position.xy;
  float rot = iParams.y;
  vec2 rc = vec2(c.x * cos(rot) - c.y * sin(rot), c.x * sin(rot) + c.y * cos(rot));
  vec3 wp = iPosSize.xyz + (f.cameraRight.xyz * rc.x + f.cameraUp.xyz * rc.y) * iPosSize.w;
  gl_Position = f.viewProj * vec4(wp, 1.0);
  vWorldPos = wp;
  vUV = c;
  vColor = iColor;
  vKind = iParams.x;
  vSeed = iParams.z;
  vViewDist = length(wp - f.cameraPos.xyz);
}
`;

export const PARTICLE_FS = COMMON + /* glsl */ `
uniform sampler2D uSceneDist;
in vec3 vWorldPos;
in vec2 vUV;
in vec4 vColor;
flat in float vKind;
flat in float vSeed;
in float vViewDist;
layout(location = 0) out vec4 oColor;
void main() {
  float r2 = dot(vUV, vUV);
  if (r2 > 1.0) discard;
  vec2 suv = gl_FragCoord.xy * f.screen.zw;
  float d = texture(uSceneDist, suv).r;
  float soft = saturate((d - vViewDist) * 3.0);
  float time = f.cameraPos.w;

  if (vKind < 0.5) {
    float n = fbm(vUV * 1.6 + vSeed * 17.0 + vec2(0.0, time * 0.05), 4);
    float dens = pow(1.0 - r2, 1.4) * smoothstep(0.22, 0.7, n + 0.3 * (1.0 - r2));
    float a = saturate(dens * vColor.a * soft);
    vec3 sunL = f.sunColor.rgb * f.sunDir.w;
    float sunSide = saturate(dot(normalize(vec3(vUV.x, vUV.y, 0.6)), vec3(0.0, 0.6, 0.8)));
    vec3 lit = vColor.rgb * (skyAmbient() * 2.6 + sunL * (0.18 + 0.3 * sunSide) * (0.6 + 0.6 * n));
    lit = applyHaze(lit, vWorldPos);
    oColor = vec4(lit * a, a);
    return;
  }
  float n = fbm(vUV * 2.4 + vec2(0.0, -time * 3.0) + vSeed * 9.0, 3);
  float r = sqrt(r2);
  float core = pow(saturate(1.0 - r), 1.4) * smoothstep(0.15, 0.65, n + 0.35 * (1.0 - r));
  float softFire = saturate((d - vViewDist) * 12.0);
  vec3 c = mix(vec3(1.0, 0.22, 0.03), vec3(1.0, 0.78, 0.38), core) * core * vColor.a * 7.0 * softFire;
  oColor = vec4(c, 0.0);
}
`;

// ---------------------------------------------------------------------------------------------
// Fullscreen passes
// ---------------------------------------------------------------------------------------------

export const FULLSCREEN_VS = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUV;
void main() {
  vUV = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FS_HEAD = /* glsl */ `
precision highp float;
#define saturate(x) clamp(x, 0.0, 1.0)
uniform sampler2D uSrc;
uniform vec4 uParams;   // xy = source texel size, z = threshold / intensity, w = knee
in vec2 vUV;
layout(location = 0) out vec4 oColor;
float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`;

export const BLOOM_PREFILTER_FS = FS_HEAD + /* glsl */ `
void main() {
  vec2 t = uParams.xy;
  vec3 a = texture(uSrc, vUV + t * vec2(-1, -1)).rgb;
  vec3 b = texture(uSrc, vUV + t * vec2(1, -1)).rgb;
  vec3 c = texture(uSrc, vUV + t * vec2(-1, 1)).rgb;
  vec3 d = texture(uSrc, vUV + t * vec2(1, 1)).rgb;
  float wa = 1.0 / (1.0 + luminance(a)), wb = 1.0 / (1.0 + luminance(b));
  float wc = 1.0 / (1.0 + luminance(c)), wd = 1.0 / (1.0 + luminance(d));
  vec3 col = (a * wa + b * wb + c * wc + d * wd) / (wa + wb + wc + wd);
  col = min(col, vec3(60.0));
  float threshold = uParams.z, knee = uParams.w;
  float br = max(col.r, max(col.g, col.b));
  float rq = clamp(br - threshold + knee, 0.0, 2.0 * knee);
  rq = rq * rq / (4.0 * knee + 1e-4);
  float contrib = max(rq, br - threshold) / max(br, 1e-4);
  oColor = vec4(col * contrib, 1.0);
}
`;

export const BLOOM_DOWN_FS = FS_HEAD + /* glsl */ `
void main() {
  vec2 t = uParams.xy;
  vec2 uv = vUV;
  vec3 A = texture(uSrc, uv + t * vec2(-2, -2)).rgb;
  vec3 B = texture(uSrc, uv + t * vec2(0, -2)).rgb;
  vec3 C = texture(uSrc, uv + t * vec2(2, -2)).rgb;
  vec3 D = texture(uSrc, uv + t * vec2(-1, -1)).rgb;
  vec3 E = texture(uSrc, uv + t * vec2(1, -1)).rgb;
  vec3 F = texture(uSrc, uv + t * vec2(-2, 0)).rgb;
  vec3 G = texture(uSrc, uv).rgb;
  vec3 H = texture(uSrc, uv + t * vec2(2, 0)).rgb;
  vec3 I = texture(uSrc, uv + t * vec2(-1, 1)).rgb;
  vec3 J = texture(uSrc, uv + t * vec2(1, 1)).rgb;
  vec3 K = texture(uSrc, uv + t * vec2(-2, 2)).rgb;
  vec3 L = texture(uSrc, uv + t * vec2(0, 2)).rgb;
  vec3 M = texture(uSrc, uv + t * vec2(2, 2)).rgb;
  vec3 col = (D + E + I + J) * 0.125
           + (A + B + G + F) * 0.03125 + (B + C + H + G) * 0.03125
           + (F + G + L + K) * 0.03125 + (G + H + M + L) * 0.03125;
  oColor = vec4(col, 1.0);
}
`;

export const BLOOM_UP_FS = FS_HEAD + /* glsl */ `
void main() {
  vec2 t = uParams.xy;
  vec2 uv = vUV;
  vec3 col = texture(uSrc, uv).rgb * 4.0;
  col += (texture(uSrc, uv + t * vec2(-1, 0)).rgb + texture(uSrc, uv + t * vec2(1, 0)).rgb
        + texture(uSrc, uv + t * vec2(0, -1)).rgb + texture(uSrc, uv + t * vec2(0, 1)).rgb) * 2.0;
  col += texture(uSrc, uv + t * vec2(-1, -1)).rgb + texture(uSrc, uv + t * vec2(1, -1)).rgb
       + texture(uSrc, uv + t * vec2(-1, 1)).rgb + texture(uSrc, uv + t * vec2(1, 1)).rgb;
  oColor = vec4(col * (1.0 / 16.0) * uParams.z, 1.0);
}
`;

/** Plain copy (scene colour snapshot for refraction). */
export const COPY_FS = FS_HEAD + /* glsl */ `
void main() { oColor = texture(uSrc, vUV); }
`;

export const POST_COMPOSITE_FS = COMMON + /* glsl */ `
uniform sampler2D uHdr;
uniform sampler2D uBloom;
in vec2 vUV;
layout(location = 0) out vec4 oColor;
float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 acesFitted(vec3 x) {
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return saturate((x * (a * x + b)) / (x * (c * x + d) + e));
}
void main() {
  vec3 c = texture(uHdr, vUV).rgb;
  vec3 b = texture(uBloom, vUV).rgb;
  c = mix(c, c + b, 0.9) + b * 0.04;

  float dread = f.mood.x;
  c *= 0.74 * (1.0 - 0.18 * dread);
  c = acesFitted(c);

  float l = luminance(c);
  vec3 shadows = vec3(0.92, 0.98, 1.08);
  vec3 highlights = vec3(1.06, 1.0, 0.92);
  c *= mix(shadows, highlights, smoothstep(0.1, 0.7, l));
  c = mix(vec3(l), c, 1.08);
  c = saturate(c);
  c = c * c * (3.0 - 2.0 * c) * 0.25 + c * 0.75;

  float l2 = luminance(c);
  vec3 soot = vec3(l2) * vec3(1.08, 0.9, 0.8);
  float ember = max(smoothstep(0.25, 0.7, c.r - c.b), smoothstep(0.5, 0.85, l2));
  c = mix(c, mix(soot, c, ember), dread * 0.55);
  c = mix(c, c * c * 1.3, dread * 0.2);
  c = mix(c, c * vec3(1.25, 0.85, 0.55), ember * dread * 0.6);

  vec2 d = vUV - 0.5;
  c *= 1.0 - dot(d, d) * (0.5 + 0.9 * dread);

  oColor = vec4(c, dot(sqrt(c), vec3(0.299, 0.587, 0.114)));
}
`;

export const FXAA_FS = COMMON + /* glsl */ `
uniform sampler2D uTex;
in vec2 vUV;
layout(location = 0) out vec4 oColor;
vec3 toSRGB(vec3 c) {
  c = max(c, 0.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
void main() {
  vec2 rcp = f.screen.zw;
  vec2 uv = vUV;
  vec4 centre = texture(uTex, uv);
  float lumaM = centre.a;
  float lumaNW = texture(uTex, uv + vec2(-1, -1) * rcp).a;
  float lumaNE = texture(uTex, uv + vec2(1, -1) * rcp).a;
  float lumaSW = texture(uTex, uv + vec2(-1, 1) * rcp).a;
  float lumaSE = texture(uTex, uv + vec2(1, 1) * rcp).a;
  float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
  float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
  vec3 result = centre.rgb;
  if (lumaMax - lumaMin > max(0.0312, lumaMax * 0.125)) {
    vec2 dir = vec2(-((lumaNW + lumaNE) - (lumaSW + lumaSE)), (lumaNW + lumaSW) - (lumaNE + lumaSE));
    float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.03125, 1.0 / 128.0);
    float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
    dir = clamp(dir * rcpDirMin, -8.0, 8.0) * rcp;
    vec3 rgbA = 0.5 * (texture(uTex, uv + dir * (1.0 / 3.0 - 0.5)).rgb + texture(uTex, uv + dir * (2.0 / 3.0 - 0.5)).rgb);
    vec3 rgbB = rgbA * 0.5 + 0.25 * (texture(uTex, uv - dir * 0.5).rgb + texture(uTex, uv + dir * 0.5).rgb);
    float lumaB = dot(sqrt(max(rgbB, 0.0)), vec3(0.299, 0.587, 0.114));
    result = (lumaB < lumaMin || lumaB > lumaMax) ? rgbA : rgbB;
  }
  // The iOS drawable is sRGB: encode here, then dither like the original.
  vec3 srgb = toSRGB(result);
  srgb += (hash12(gl_FragCoord.xy + fract(f.cameraPos.w) * 61.0) - 0.5) / 255.0;
  oColor = vec4(srgb, 1.0);
}
`;
