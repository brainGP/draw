#version 300 es
precision highp float;
// Straight-alpha patch pixels (staged at the origin of uPatch), premultiplied here so the
// result is exact and identical on every client (doc §6: the renderer premultiplies on upload).
uniform sampler2D uPatch;
uniform vec4 uDst;
out vec4 outColor;
void main() {
  vec4 c = texelFetch(uPatch, ivec2(gl_FragCoord.xy - uDst.xy), 0);
  outColor = vec4(c.rgb * c.a, c.a);
}
