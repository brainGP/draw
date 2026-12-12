#version 300 es
precision highp float;
// Exact 1:1 copy of a viewport-sized cache texture (below/above caches).
uniform sampler2D uSrc;
out vec4 outColor;
void main() {
  outColor = texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0);
}
