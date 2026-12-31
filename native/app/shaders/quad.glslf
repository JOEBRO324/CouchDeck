in vec2 v_l; in vec2 v_uv;
flat in vec2 v_b; flat in vec4 v_c0; flat in vec4 v_c1; flat in vec4 v_grad; flat in vec4 v_rad;
flat in vec4 v_bord; flat in vec4 v_p; flat in vec4 v_q; flat in vec4 v_clip; flat in vec4 v_fade;
uniform vec4 u_res;
uniform sampler2D u_tex;
out vec4 o_col;
void main() {
  vec2 pos = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
  vec2 uv = v_p.z > 3.5 ? vec2(pos.x / u_res.x, pos.y / u_res.y) : v_uv;
  if (v_q.z > 0.0) uv = (floor(uv * v_q.zw) + 0.5) / v_q.zw; // pixel art stays pixels
  vec4 tex = textureLod(u_tex, uv, 0.0);
  o_col = shade(pos, v_l, v_b, v_c0, v_c1, v_grad, v_rad, v_bord, v_p, v_q, v_clip, v_fade, tex);
}
