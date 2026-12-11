#version 300 es
precision highp float;
// Premultiplied solid color.
uniform vec4 uColor;
out vec4 outColor;
void main() {
  outColor = uColor;
}
