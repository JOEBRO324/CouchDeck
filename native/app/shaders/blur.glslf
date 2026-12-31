uniform vec4 u_res; uniform vec4 u_st; uniform sampler2D u_tex;
out vec4 o_col;
void main() {
  vec2 uv = gl_FragCoord.xy / u_res.xy; vec2 d = u_st.xy; vec4 c = textureLod(u_tex, uv, 0.0) * 0.227;
  c += (textureLod(u_tex, uv + d * 1.385, 0.0) + textureLod(u_tex, uv - d * 1.385, 0.0)) * 0.3162;
  c += (textureLod(u_tex, uv + d * 3.231, 0.0) + textureLod(u_tex, uv - d * 3.231, 0.0)) * 0.0703;
  o_col = vec4(c.rgb, 1.0);
}
