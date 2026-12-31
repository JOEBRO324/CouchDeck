#define vec2 float2
#define vec3 float3
#define vec4 float4
#define mix lerp
#define fract frac
#define V2(x) ((float2)(x))
#define V3(x) ((float3)(x))
#define V4(x) ((float4)(x))
float mod(float x, float y) { return x - y * floor(x / y); }
