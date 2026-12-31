layout(location=0) in vec4 a_rect;
layout(location=1) in vec4 a_uv;
layout(location=2) in vec4 a_c0;
layout(location=3) in vec4 a_c1;
layout(location=4) in vec4 a_grad;
layout(location=5) in vec4 a_rad;
layout(location=6) in vec4 a_bord;
layout(location=7) in vec4 a_p;
layout(location=8) in vec4 a_q;
layout(location=9) in vec4 a_clip;
layout(location=10) in vec4 a_fade;
layout(location=11) in vec4 a_turn;
uniform vec4 u_res;
out vec2 v_l; out vec2 v_uv;
flat out vec2 v_b; flat out vec4 v_c0; flat out vec4 v_c1; flat out vec4 v_grad; flat out vec4 v_rad;
flat out vec4 v_bord; flat out vec4 v_p; flat out vec4 v_q; flat out vec4 v_clip; flat out vec4 v_fade;
void main() {
  vec2 k = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vec2 half_ = a_rect.zw * 0.5;
  vec2 l = (k * 2.0 - 1.0) * (half_ + a_turn.z);
  v_l = l;
  v_uv = a_uv.xy + (a_uv.zw - a_uv.xy) * (l / max(a_rect.zw, vec2(0.001)) + 0.5);
  v_b = max(half_, vec2(0.001)); v_c0 = a_c0; v_c1 = a_c1; v_grad = a_grad; v_rad = a_rad; v_bord = a_bord; v_p = a_p; v_q = a_q; v_clip = a_clip; v_fade = a_fade;
  vec2 pos = a_rect.xy + half_ + vec2(l.x * a_turn.x - l.y * a_turn.y, l.x * a_turn.y + l.y * a_turn.x);
  gl_Position = vec4(pos.x / u_res.x * 2.0 - 1.0, 1.0 - pos.y / u_res.y * 2.0, 0.0, 1.0);
}
