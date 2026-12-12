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
flat in vec4 vDab0;
flat in vec4 vDab1;
out vec4 outColor;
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
  if (uDither) {
    ivec2 q = ivec2(gl_FragCoord.xy + uOrigin) & 3;
    a = clamp(a + (BAYER[q.y * 4 + q.x] / 16.0 - 0.46875) / 255.0, 0.0, 1.0);
  }
  vec3 col = uColor;
  if (vDab1.w > 0.0) // colour blend, in (approximately) linear light
    col = pow(mix(pow(uColor, vec3(2.2)), pow(uColor2, vec3(2.2)), vDab1.w), vec3(1.0 / 2.2));
  outColor = vec4(col * a, a);
}
