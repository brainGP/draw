#version 300 es
precision highp float;
// 1:1 copy of a viewport-sized texture (below/above caches, the isolated active layer),
// scaled by uOpacity (premultiplied) so the active layer can be composited at its opacity.
uniform sampler2D uSrc;
uniform float uOpacity;
out vec4 outColor;
void main() {
  outColor = texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0) * uOpacity;
}
