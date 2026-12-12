#version 300 es
precision highp float;
precision highp sampler2DArray;
// Premultiplied tile texel × layer opacity. The LOD is explicit (from the camera scale), so the
// result doesn't depend on derivative precision; tiles whose mips aren't built use level 0.
uniform sampler2DArray uAtlas;
uniform float uLod;
uniform float uOpacity;
in vec2 vUv;
flat in float vSlice;
flat in float vMip;
out vec4 outColor;
void main() {
  outColor = textureLod(uAtlas, vec3(vUv, vSlice), vMip > 0.5 ? uLod : 0.0) * uOpacity;
}
