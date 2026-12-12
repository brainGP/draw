#version 300 es
// One instanced quad per dab, drawn into a 256² stroke-buffer tile (Engine §4.5). The quad is
// axis-aligned and covers radius + 1 px; the fragment shader evaluates the rotated ellipse.
// Tile texel rows are stored top row first (as patch.vert), so no y flip.
layout(location = 0) in vec4 aDab0; // x, y, radius, roundness (canvas px)
layout(location = 1) in vec4 aDab1; // angle (rad), alpha, hardness, colour mix
uniform vec2 uOrigin; // tile origin in canvas px
uniform float uTile;
flat out vec4 vDab0;
flat out vec4 vDab1;
void main() {
  int v = gl_VertexID;
  int idx = v < 3 ? v : (v == 3 ? 2 : (v == 4 ? 1 : 3));
  vec2 corner = vec2(float(idx & 1), float(idx >> 1)) * 2.0 - 1.0;
  float ext = aDab0.z + 1.0;
  vec2 p = aDab0.xy - uOrigin + corner * ext;
  vDab0 = aDab0;
  vDab1 = aDab1;
  gl_Position = vec4(p / uTile * 2.0 - 1.0, 0.0, 1.0);
}
