#version 300 es
// View-only reference piece. Stored pixels and artboard rasterization are unchanged.
uniform mat3 uView;
uniform mat3 uPlace;
uniform vec4 uRect;
uniform vec2 uSize;
out vec2 vUv;
out vec2 vCanvas;
void main() {
  int v = gl_VertexID;
  int idx = v < 3 ? v : (v == 3 ? 2 : (v == 4 ? 1 : 3));
  vec2 corner = vec2(float(idx & 1), float(idx >> 1));
  vec3 p = uPlace * vec3(uRect.xy + corner * uRect.zw, 1.0);
  vCanvas = p.xy;
  vUv = corner * uSize;
  vec3 c = uView * p;
  gl_Position = vec4(c.xy, 0.0, 1.0);
}
