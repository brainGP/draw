#version 300 es
precision highp float;
precision highp sampler2DArray;
// Merges one stroke-buffer tile into a layer tile at the brush opacity (Engine §4.6), blended
// "over". The same shader merges live strokes on commit and replayed strokes on tile rebuild,
// which is what keeps live ≡ replay.
uniform sampler2DArray uStroke;
uniform float uSlice;
uniform float uOpacity;
out vec4 outColor;
void main() {
  outColor = texelFetch(uStroke, ivec3(ivec2(gl_FragCoord.xy), int(uSlice)), 0) * uOpacity;
}
