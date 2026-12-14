#version 300 es
precision highp float;
// Round-tip dab (Engine §4.5): alpha = flow × (1 − smoothstep(e0, r, d)), d measured in the
// dab's rotated, roundness-scaled frame; e0 = min(hardness·r, r − 1) keeps ≥ 1 px of
// anti-aliasing at hardness 1. Output is premultiplied colour (uColor is sRGB-encoded).
// RGBA8 stroke buffers add a 4×4 Bayer dither of ±0.5/255 (by canvas pixel) against banding.
uniform vec3 uColor;
uniform vec3 uColor2; // blend brushes: the colour at mix 1 (= uColor otherwise)
uniform vec2 uOrigin;
uniform bool uDither;
uniform vec2 uGrain; // paper grain: cell size (canvas px), depth (0 = none); brush/grain.ts
flat in vec4 vDab0;
flat in vec4 vDab1;
out vec4 outColor;
float ghash(ivec2 c) {
  uint h = uint(c.x) * 0x8da6b343u ^ uint(c.y) * 0xd8163841u;
  h ^= h >> 13u;
  h *= 0x5bd1e995u;
  h ^= h >> 15u;
  return float(h & 0xffffu) / 65535.0;
}
float gnoise(vec2 q) {
  vec2 i = floor(q);
  vec2 f = q - i;
  vec2 u = f * f * (3.0 - 2.0 * f);
  ivec2 c = ivec2(i);
  float top = mix(ghash(c), ghash(c + ivec2(1, 0)), u.x);
  float bottom = mix(ghash(c + ivec2(0, 1)), ghash(c + ivec2(1, 1)), u.x);
  return mix(top, bottom, u.y);
}
float paperGrain(vec2 p) {
  vec2 q = p / uGrain.x;
  float n = 0.6 * gnoise(q) + 0.4 * gnoise(q * 2.31 + vec2(37.0, 11.0));
  return smoothstep(0.18, 0.82, n);
}
const float BAYER[16] = float[16](0., 8., 2., 10., 12., 4., 14., 6., 3., 11., 1., 9., 15., 7., 13., 5.);
void main() {
  vec2 d = gl_FragCoord.xy + uOrigin - vDab0.xy;
  float c = cos(vDab1.x);
  float s = sin(vDab1.x);
  vec2 l = vec2(c * d.x + s * d.y, (-s * d.x + c * d.y) / vDab0.w);
  float r = vDab0.z;
  float e0 = min(vDab1.z * r, r - 1.0);
  float a = vDab1.y * (1.0 - smoothstep(e0, r, length(l)));
  if (a <= 0.0) discard;
  // Thin lines keep most of their body: a 1–4 px dab gets 35–100 % of the grain.
  if (uGrain.y > 0.0)
    a *= 1.0 - uGrain.y * clamp((r - 1.0) / 3.0, 0.35, 1.0) * (1.0 - paperGrain(gl_FragCoord.xy + uOrigin));
  if (uDither) {
    ivec2 q = ivec2(gl_FragCoord.xy + uOrigin) & 3;
    a = clamp(a + (BAYER[q.y * 4 + q.x] / 16.0 - 0.46875) / 255.0, 0.0, 1.0);
  }
  vec3 col = uColor;
  if (vDab1.w > 0.0) // colour blend, in (approximately) linear light
    col = pow(mix(pow(uColor, vec3(2.2)), pow(uColor2, vec3(2.2)), vDab1.w), vec3(1.0 / 2.2));
  outColor = vec4(col * a, a);
}
