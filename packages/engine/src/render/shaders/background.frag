#version 300 es
precision highp float;
// Canvas background (Engine §4.6): a solid color, or a view-anchored checkerboard for a
// transparent canvas. Not a layer. Must match render/reference.ts.
uniform int uChecker;
uniform vec3 uColor;
uniform vec3 uLight;
uniform vec3 uDark;
uniform float uCell;  // device px
uniform float uViewH; // device px (checker is anchored at the top-left of the view)
out vec4 outColor;
void main() {
  if (uChecker == 0) {
    outColor = vec4(uColor, 1.0);
    return;
  }
  vec2 p = vec2(gl_FragCoord.x, uViewH - gl_FragCoord.y);
  float parity = mod(floor(p.x / uCell) + floor(p.y / uCell), 2.0);
  outColor = vec4(parity > 0.5 ? uDark : uLight, 1.0);
}
