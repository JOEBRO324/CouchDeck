//! The same drawing without a window, on Mesa's software GL: pictures and tests on Linux.
use super::*;
use glow::HasContext;
use khronos_egl as egl;
use std::collections::HashMap;

type Egl = egl::DynamicInstance<egl::EGL1_4>;

struct Target {
    fbo: glow::Framebuffer,
    tex: glow::Texture,
    w: i32,
    h: i32,
}
pub struct Gl {
    gl: glow::Context,
    _egl: Egl,
    quad: glow::Program,
    amb: glow::Program,
    blur: glow::Program,
    vao: glow::VertexArray,
    empty: glow::VertexArray,
    vbo: glow::Buffer,
    tex: HashMap<u32, (glow::Texture, u32, u32)>,
    next: u32,
    main: Option<Target>,
    small: Option<[Target; 2]>,
    ambient: Option<(Target, Ambient)>,
}

const PRE: &str = include_str!("../../shaders/prelude.glsl");

unsafe fn program(gl: &glow::Context, v: &str, f: &str) -> glow::Program {
    let p = gl.create_program().unwrap();
    for (kind, src) in [(glow::VERTEX_SHADER, v), (glow::FRAGMENT_SHADER, f)] {
        let s = gl.create_shader(kind).unwrap();
        gl.shader_source(s, &format!("{PRE}\n{src}"));
        gl.compile_shader(s);
        assert!(gl.get_shader_compile_status(s), "{}", gl.get_shader_info_log(s));
        gl.attach_shader(p, s);
    }
    gl.link_program(p);
    assert!(gl.get_program_link_status(p), "{}", gl.get_program_info_log(p));
    p
}

impl Gl {
    pub fn new() -> Gl {
        unsafe {
            let e: Egl = egl::DynamicInstance::<egl::EGL1_4>::load_required_from_filename("libEGL.so.1").expect("libEGL");
            // Mesa's "surfaceless" platform: no display needed
            type GetPlatform = unsafe extern "system" fn(u32, *mut std::ffi::c_void, *const i32) -> *mut std::ffi::c_void;
            let f: GetPlatform = std::mem::transmute(e.get_proc_address("eglGetPlatformDisplayEXT").expect("eglGetPlatformDisplayEXT"));
            let d = egl::Display::from_ptr(f(0x31DD, std::ptr::null_mut(), std::ptr::null()));
            e.initialize(d).expect("egl");
            e.bind_api(egl::OPENGL_API).unwrap();
            let c = e.choose_first_config(d, &[egl::RENDERABLE_TYPE, egl::OPENGL_BIT, egl::SURFACE_TYPE, egl::PBUFFER_BIT, egl::NONE]).unwrap().expect("config");
            let ctx = e.create_context(d, c, None, &[egl::CONTEXT_MAJOR_VERSION, 3, egl::CONTEXT_MINOR_VERSION, 3, egl::NONE]).unwrap();
            e.make_current(d, None, None, Some(ctx)).unwrap();
            let gl = glow::Context::from_loader_function(|s| e.get_proc_address(s).map_or(std::ptr::null(), |p| p as *const _));
            let func = include_str!("../../shaders/quad_fn.txt");
            let quad = program(&gl, include_str!("../../shaders/quad.glslv"), &format!("{func}\n{}", include_str!("../../shaders/quad.glslf")));
            let full = include_str!("../../shaders/full.glslv");
            let amb = program(&gl, full, &format!("{}\n{}", include_str!("../../shaders/ambient_fn.txt"), include_str!("../../shaders/ambient.glslf")));
            let blur = program(&gl, full, include_str!("../../shaders/blur.glslf"));
            let vao = gl.create_vertex_array().unwrap();
            let empty = gl.create_vertex_array().unwrap();
            let vbo = gl.create_buffer().unwrap();
            gl.pixel_store_i32(glow::UNPACK_ALIGNMENT, 1);
            gl.pixel_store_i32(glow::PACK_ALIGNMENT, 1);
            let mut g = Gl { gl, _egl: e, quad, amb, blur, vao, empty, vbo, tex: HashMap::new(), next: FIRST_TEX, main: None, small: None, ambient: None };
            let white = g.texture(1, 1, Some(&[255; 4]), false);
            g.tex.insert(0, (white, 1, 1));
            g
        }
    }
    unsafe fn texture(&self, w: u32, h: u32, data: Option<&[u8]>, one: bool) -> glow::Texture {
        let gl = &self.gl;
        let t = gl.create_texture().unwrap();
        gl.bind_texture(glow::TEXTURE_2D, Some(t));
        for (k, v) in [(glow::TEXTURE_MIN_FILTER, glow::LINEAR), (glow::TEXTURE_MAG_FILTER, glow::LINEAR), (glow::TEXTURE_WRAP_S, glow::CLAMP_TO_EDGE), (glow::TEXTURE_WRAP_T, glow::CLAMP_TO_EDGE)] {
            gl.tex_parameter_i32(glow::TEXTURE_2D, k, v as i32);
        }
        let (inner, outer) = if one { (glow::R8, glow::RED) } else { (glow::RGBA8, glow::RGBA) };
        gl.tex_image_2d(glow::TEXTURE_2D, 0, inner as i32, w as i32, h as i32, 0, outer, glow::UNSIGNED_BYTE, glow::PixelUnpackData::Slice(data));
        t
    }
    unsafe fn target(&self, w: i32, h: i32) -> Target {
        let gl = &self.gl;
        let tex = self.texture(w as u32, h as u32, None, false);
        let fbo = gl.create_framebuffer().unwrap();
        gl.bind_framebuffer(glow::FRAMEBUFFER, Some(fbo));
        gl.framebuffer_texture_2d(glow::FRAMEBUFFER, glow::COLOR_ATTACHMENT0, glow::TEXTURE_2D, Some(tex), 0);
        Target { fbo, tex, w, h }
    }
    unsafe fn free(&self, t: Target) {
        self.gl.delete_framebuffer(t.fbo);
        self.gl.delete_texture(t.tex);
    }
    unsafe fn full(&self, p: glow::Program, to: &Target, sets: &[(&str, [f32; 4])], tex: Option<glow::Texture>) {
        let gl = &self.gl;
        gl.bind_framebuffer(glow::FRAMEBUFFER, Some(to.fbo));
        gl.viewport(0, 0, to.w, to.h);
        gl.disable(glow::BLEND);
        gl.use_program(Some(p));
        gl.bind_vertex_array(Some(self.empty));
        gl.uniform_4_f32(gl.get_uniform_location(p, "u_res").as_ref(), to.w as f32, to.h as f32, 0.0, 0.0);
        for (n, v) in sets {
            gl.uniform_4_f32(gl.get_uniform_location(p, n).as_ref(), v[0], v[1], v[2], v[3]);
        }
        if tex.is_some() {
            gl.bind_texture(glow::TEXTURE_2D, tex);
        }
        gl.draw_arrays(glow::TRIANGLES, 0, 3);
    }
    /// The last frame's pixels, top row first.
    pub fn read(&self) -> Bitmap {
        let t = self.main.as_ref().unwrap();
        let mut data = vec![0u8; (t.w * t.h * 4) as usize];
        unsafe {
            self.gl.bind_framebuffer(glow::FRAMEBUFFER, Some(t.fbo));
            self.gl.read_pixels(0, 0, t.w, t.h, glow::RGBA, glow::UNSIGNED_BYTE, glow::PixelPackData::Slice(Some(&mut data)));
        }
        let row = t.w as usize * 4;
        let mut out = Vec::with_capacity(data.len());
        for y in (0..t.h as usize).rev() {
            out.extend_from_slice(&data[y * row..(y + 1) * row]);
        }
        Bitmap { w: t.w as u32, h: t.h as u32, data: out }
    }
}

impl Backend for Gl {
    fn make_texture(&mut self, b: &Bitmap) -> Tex {
        let id = self.next;
        self.next += 1;
        let t = unsafe { self.texture(b.w, b.h, Some(&b.data), false) };
        self.tex.insert(id, (t, b.w, b.h));
        Tex(id)
    }
    fn update_texture(&mut self, t: Tex, b: &Bitmap) {
        if let Some((g, w, h)) = self.tex.get(&t.0) {
            unsafe {
                self.gl.bind_texture(glow::TEXTURE_2D, Some(*g));
                self.gl.tex_sub_image_2d(glow::TEXTURE_2D, 0, 0, 0, *w as i32, *h as i32, glow::RGBA, glow::UNSIGNED_BYTE, glow::PixelUnpackData::Slice(Some(&b.data)));
            }
        }
    }
    fn drop_texture(&mut self, t: Tex) {
        if let Some((g, ..)) = self.tex.remove(&t.0) {
            unsafe { self.gl.delete_texture(g) };
        }
    }
    fn glyph_sheet(&mut self, w: u32, h: u32) {
        self.drop_texture(GLYPHS);
        let t = unsafe { self.texture(w, h, None, true) };
        self.tex.insert(GLYPHS.0, (t, w, h));
    }
    fn glyph_part(&mut self, x: u32, y: u32, w: u32, h: u32, data: &[u8]) {
        unsafe {
            self.gl.bind_texture(glow::TEXTURE_2D, Some(self.tex[&GLYPHS.0].0));
            self.gl.tex_sub_image_2d(glow::TEXTURE_2D, 0, x as i32, y as i32, w as i32, h as i32, glow::RED, glow::UNSIGNED_BYTE, glow::PixelUnpackData::Slice(Some(data)));
        }
    }
    fn draw(&mut self, s: &Scene) {
        unsafe {
            let (w, h) = (s.w as i32, s.h as i32);
            if self.main.as_ref().map_or(true, |m| (m.w, m.h) != (w, h)) {
                if let Some(t) = self.main.take() {
                    self.free(t);
                }
                if let Some([a, b]) = self.small.take() {
                    self.free(a);
                    self.free(b);
                }
                self.main = Some(self.target(w, h));
            }
            if let Some(a) = s.ambient {
                if self.ambient.as_ref().map_or(true, |(t, old)| *old != a || t.w != w) {
                    if let Some((t, _)) = self.ambient.take() {
                        self.free(t);
                    }
                    let k = (1080.0 / s.h).min(1.0);
                    let t = self.target((s.w * k) as i32, (s.h * k) as i32);
                    self.full(self.amb, &t, &[("u_st", [a.style, a.time, a.moving, 0.0]), ("u_a1", a.amb[0]), ("u_a2", a.amb[1]), ("u_a3", a.amb[2])], None);
                    self.ambient = Some((t, a));
                }
            }
            let gl = &self.gl;
            let main = self.main.as_ref().unwrap();
            gl.bind_buffer(glow::ARRAY_BUFFER, Some(self.vbo));
            let bytes = std::slice::from_raw_parts(s.quads.as_ptr() as *const u8, s.quads.len() * std::mem::size_of::<Quad>());
            gl.buffer_data_u8_slice(glow::ARRAY_BUFFER, bytes, glow::STREAM_DRAW);
            gl.bind_framebuffer(glow::FRAMEBUFFER, Some(main.fbo));
            gl.clear_color(s.clear.0 * s.clear.3, s.clear.1 * s.clear.3, s.clear.2 * s.clear.3, s.clear.3);
            gl.clear(glow::COLOR_BUFFER_BIT);
            for c in &s.cmds {
                match *c {
                    Cmd::Quads(t, first, n) => {
                        let tex = match t {
                            BLURRED => self.small.as_ref().map(|x| x[0].tex),
                            AMBIENT => self.ambient.as_ref().map(|x| x.0.tex),
                            t => self.tex.get(&t.0).map(|x| x.0),
                        }
                        .unwrap_or(self.tex[&0].0);
                        gl.bind_framebuffer(glow::FRAMEBUFFER, Some(main.fbo));
                        gl.viewport(0, 0, w, h);
                        gl.enable(glow::BLEND);
                        gl.blend_func(glow::ONE, glow::ONE_MINUS_SRC_ALPHA);
                        gl.use_program(Some(self.quad));
                        gl.uniform_4_f32(gl.get_uniform_location(self.quad, "u_res").as_ref(), s.w, s.h, 0.0, 0.0);
                        gl.bind_vertex_array(Some(self.vao));
                        gl.bind_buffer(glow::ARRAY_BUFFER, Some(self.vbo));
                        let size = std::mem::size_of::<Quad>() as i32;
                        for i in 0..12u32 {
                            gl.enable_vertex_attrib_array(i);
                            gl.vertex_attrib_pointer_f32(i, 4, glow::FLOAT, false, size, first as i32 * size + i as i32 * 16);
                            gl.vertex_attrib_divisor(i, 1);
                        }
                        gl.bind_texture(glow::TEXTURE_2D, Some(tex));
                        gl.draw_arrays_instanced(glow::TRIANGLE_STRIP, 0, 4, n as i32);
                    }
                    Cmd::Blur => {
                        let (bw, bh) = ((w / 6).max(1), (h / 6).max(1));
                        if self.small.is_none() {
                            self.small = Some([self.target(bw, bh), self.target(bw, bh)]);
                        }
                        let [a, b] = self.small.as_ref().unwrap();
                        gl.bind_framebuffer(glow::READ_FRAMEBUFFER, Some(main.fbo));
                        gl.bind_framebuffer(glow::DRAW_FRAMEBUFFER, Some(a.fbo));
                        gl.blit_framebuffer(0, h, w, 0, 0, 0, bw, bh, glow::COLOR_BUFFER_BIT, glow::LINEAR);
                        for i in 0..3 {
                            let k = 1.0 + i as f32 * 0.6;
                            self.full(self.blur, b, &[("u_st", [k / bw as f32, 0.0, 0.0, 0.0])], Some(a.tex));
                            self.full(self.blur, a, &[("u_st", [0.0, k / bh as f32, 0.0, 0.0])], Some(b.tex));
                        }
                    }
                }
            }
            gl.finish();
        }
    }
}
