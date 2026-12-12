#version 300 es
// Draws part of a patch into a 256² tile. Tile texel rows are stored top row first, so tile px
// map to clip space without a y flip.
uniform vec4 uDst;   // x, y, w, h in tile px
uniform float uTile;
void main() {
  int v = gl_VertexID;
  int idx = v < 3 ? v : (v == 3 ? 2 : (v == 4 ? 1 : 3));
  vec2 p = uDst.xy + vec2(float(idx & 1), float(idx >> 1)) * uDst.zw;
  gl_Position = vec4(p / uTile * 2.0 - 1.0, 0.0, 1.0);
}
