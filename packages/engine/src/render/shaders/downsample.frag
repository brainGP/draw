#version 300 es
precision highp float;
precision highp sampler2DArray;
// One mip level of one atlas slice: a 2×2 box average of premultiplied texels (exact, no
// filtering differences between GPUs).
uniform sampler2DArray uSrc;
uniform int uLevel; // source level
uniform int uSlice;
out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) * 2;
  vec4 s = texelFetch(uSrc, ivec3(p, uSlice), uLevel)
         + texelFetch(uSrc, ivec3(p + ivec2(1, 0), uSlice), uLevel)
         + texelFetch(uSrc, ivec3(p + ivec2(0, 1), uSlice), uLevel)
         + texelFetch(uSrc, ivec3(p + ivec2(1, 1), uSlice), uLevel);
  outColor = s * 0.25;
}
