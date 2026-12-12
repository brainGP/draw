#version 300 es
// One instanced quad per resident tile. Corners are clamped to the canvas so tiles at the right
// and bottom edges never show content outside the canvas (doc §8: clipped at render).
layout(location = 0) in vec4 aInst; // tx, ty, atlas slice, mips ready (0/1)
uniform mat3 uView;   // canvas px -> clip space
uniform vec2 uCanvas; // canvas size in px
uniform float uTile;  // tile size in px
out vec2 vUv;
flat out float vSlice;
flat out float vMip;
void main() {
  int v = gl_VertexID;
  int idx = v < 3 ? v : (v == 3 ? 2 : (v == 4 ? 1 : 3));
  vec2 corner = vec2(float(idx & 1), float(idx >> 1));
  vec2 origin = aInst.xy * uTile;
  vec2 p = min(origin + corner * uTile, uCanvas);
  vUv = (p - origin) / uTile;
  vSlice = aInst.z;
  vMip = aInst.w;
  vec3 c = uView * vec3(p, 1.0);
  gl_Position = vec4(c.xy, 0.0, 1.0);
}
