#version 300 es
// The artboard rectangle (0,0)-(canvas size), transformed by the camera.
uniform mat3 uView;
uniform vec2 uCanvas;
void main() {
  int v = gl_VertexID;
  int idx = v < 3 ? v : (v == 3 ? 2 : (v == 4 ? 1 : 3));
  vec2 p = vec2(float(idx & 1), float(idx >> 1)) * uCanvas;
  vec3 c = uView * vec3(p, 1.0);
  gl_Position = vec4(c.xy, 0.0, 1.0);
}
