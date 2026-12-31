uniform vec4 u_res; uniform vec4 u_st; uniform vec4 u_a1; uniform vec4 u_a2; uniform vec4 u_a3;
out vec4 o_col;
void main() { o_col = ambient(vec2(gl_FragCoord.x, gl_FragCoord.y), u_res.xy, u_st, u_a1, u_a2, u_a3); }
