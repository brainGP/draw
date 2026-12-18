#version 300 es
precision highp float;
uniform sampler2D uPatch;
uniform vec2 uSize;
uniform vec2 uCanvas;
uniform float uOpacity;
in vec2 vUv;
in vec2 vCanvas;
out vec4 outColor;
void main() {
  if (vCanvas.x >= 0.0 && vCanvas.y >= 0.0 && vCanvas.x < uCanvas.x && vCanvas.y < uCanvas.y) discard;
  vec2 uv = clamp(vUv, vec2(0.5), uSize - vec2(0.5)) / 256.0;
  vec4 c = textureLod(uPatch, uv, 0.0);
  outColor = vec4(c.rgb * c.a, c.a) * uOpacity;
}
