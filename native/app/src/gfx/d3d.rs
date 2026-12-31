//! Drawing on Windows, with Direct3D 11. One `Gpu` for the app, one `Screen` for each window it draws in.
use super::*;
use std::collections::HashMap;
use windows::core::{s, Interface, Result, PCSTR};
use windows::Win32::Foundation::{HMODULE, HWND};
use windows::Win32::Graphics::Direct3D::*;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::DirectComposition::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::*;

struct Texture {
    tex: ID3D11Texture2D,
    view: ID3D11ShaderResourceView,
    w: u32,
}
struct Target {
    tex: ID3D11Texture2D,
    view: ID3D11ShaderResourceView,
    rt: ID3D11RenderTargetView,
    w: u32,
    h: u32,
}
pub struct Gpu {
    pub dev: ID3D11Device,
    pub ctx: ID3D11DeviceContext,
    /// No graphics card Windows can use: everything is drawn by the processor.
    pub software: bool,
    pub name: String,
    quad: (ID3D11VertexShader, ID3D11PixelShader),
    full: ID3D11VertexShader,
    amb: ID3D11PixelShader,
    blur: ID3D11PixelShader,
    layout: ID3D11InputLayout,
    blend: ID3D11BlendState,
    solid: ID3D11BlendState,
    raster: ID3D11RasterizerState,
    smp: ID3D11SamplerState,
    cb: ID3D11Buffer,
    vb: Option<(ID3D11Buffer, usize)>,
    tex: HashMap<u32, Texture>,
    next: u32,
    small: Option<[Target; 2]>,
    ambient: Option<(Target, Ambient)>,
    /// where `draw` draws: set by `Screen::draw`
    out: Option<(ID3D11Texture2D, ID3D11RenderTargetView)>,
}

fn build(name: &str, code: &'static [u8], src: &[&str], target: PCSTR) -> Vec<u8> {
    if !code.is_empty() {
        return code.to_vec();
    }
    // built on another system: compile now
    let all = src.join("\n");
    let mut blob = None;
    let mut err = None;
    unsafe {
        let r = Fxc::D3DCompile(all.as_ptr() as _, all.len(), PCSTR::null(), None, None, s!("main"), target, 1 << 15, 0, &mut blob, Some(&mut err));
        if r.is_err() {
            let e: Option<ID3DBlob> = err;
            let m = e.map(|e| String::from_utf8_lossy(std::slice::from_raw_parts(e.GetBufferPointer() as *const u8, e.GetBufferSize())).to_string());
            panic!("shader {name}: {m:?}");
        }
        let b = blob.unwrap();
        std::slice::from_raw_parts(b.GetBufferPointer() as *const u8, b.GetBufferSize()).to_vec()
    }
}
macro_rules! code { ($n:literal) => { include_bytes!(concat!(env!("OUT_DIR"), "/", $n, ".cso")) } }
macro_rules! text { ($n:literal) => { include_str!(concat!("../../shaders/", $n)) } }

impl Gpu {
    pub fn new(video: bool) -> Result<Gpu> {
        unsafe {
            let (mut dev, mut ctx) = (None, None);
            let mut software = false;
            let mut name = String::new();
            let levels = [D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_10_1, D3D_FEATURE_LEVEL_10_0];
            let make = |kind, dev: &mut Option<ID3D11Device>, ctx: &mut Option<ID3D11DeviceContext>| {
                let one = |f, dev: &mut Option<ID3D11Device>, ctx: &mut Option<ID3D11DeviceContext>| D3D11CreateDevice(None, kind, HMODULE::default(), f, Some(&levels), D3D11_SDK_VERSION, Some(dev), None, Some(ctx));
                // video: for the intro
                if video && one(D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT, dev, ctx).is_ok() {
                    return Ok(());
                }
                one(D3D11_CREATE_DEVICE_BGRA_SUPPORT, dev, ctx)
            };
            if make(D3D_DRIVER_TYPE_HARDWARE, &mut dev, &mut ctx).is_err() {
                software = true;
                make(D3D_DRIVER_TYPE_WARP, &mut dev, &mut ctx)?;
            }
            let (dev, ctx): (ID3D11Device, ID3D11DeviceContext) = (dev.unwrap(), ctx.unwrap());
            if let Ok(d) = dev.cast::<IDXGIDevice1>() {
                let _ = d.SetMaximumFrameLatency(1);
                if let Ok(desc) = d.GetAdapter().and_then(|a| a.GetDesc()) {
                    software |= desc.VendorId == 0x1414 && desc.DeviceId == 0x8c;
                    name = String::from_utf16_lossy(&desc.Description[..desc.Description.iter().position(|c| *c == 0).unwrap_or(128)]);
                }
            }
            let pre = text!("prelude.hlsl");
            let vs = build("quad_v", code!("quad_v"), &[pre, text!("quad.hlslv")], s!("vs_4_0"));
            let ps = build("quad_f", code!("quad_f"), &[pre, text!("quad_fn.txt"), text!("quad.hlslf")], s!("ps_4_0"));
            let fv = build("full_v", code!("full_v"), &[pre, text!("full.hlslv")], s!("vs_4_0"));
            let af = build("ambient_f", code!("ambient_f"), &[pre, text!("ambient_fn.txt"), text!("ambient.hlslf")], s!("ps_4_0"));
            let bf = build("blur_f", code!("blur_f"), &[pre, text!("blur.hlslf")], s!("ps_4_0"));
            let v = |c: &[u8]| -> Result<ID3D11VertexShader> {
                let mut o = None;
                dev.CreateVertexShader(c, None, Some(&mut o))?;
                Ok(o.unwrap())
            };
            let p = |c: &[u8]| -> Result<ID3D11PixelShader> {
                let mut o = None;
                dev.CreatePixelShader(c, None, Some(&mut o))?;
                Ok(o.unwrap())
            };
            let desc: Vec<D3D11_INPUT_ELEMENT_DESC> = (0..12)
                .map(|i| D3D11_INPUT_ELEMENT_DESC { SemanticName: s!("A"), SemanticIndex: i, Format: DXGI_FORMAT_R32G32B32A32_FLOAT, InputSlot: 0, AlignedByteOffset: i * 16, InputSlotClass: D3D11_INPUT_PER_INSTANCE_DATA, InstanceDataStepRate: 1 })
                .collect();
            let mut layout = None;
            dev.CreateInputLayout(&desc, &vs, Some(&mut layout))?;
            let blend = |on: bool| -> Result<ID3D11BlendState> {
                let mut d = D3D11_BLEND_DESC::default();
                d.RenderTarget[0] = D3D11_RENDER_TARGET_BLEND_DESC {
                    BlendEnable: on.into(),
                    SrcBlend: D3D11_BLEND_ONE,
                    DestBlend: D3D11_BLEND_INV_SRC_ALPHA,
                    BlendOp: D3D11_BLEND_OP_ADD,
                    SrcBlendAlpha: D3D11_BLEND_ONE,
                    DestBlendAlpha: D3D11_BLEND_INV_SRC_ALPHA,
                    BlendOpAlpha: D3D11_BLEND_OP_ADD,
                    RenderTargetWriteMask: D3D11_COLOR_WRITE_ENABLE_ALL.0 as u8,
                };
                let mut o = None;
                dev.CreateBlendState(&d, Some(&mut o))?;
                Ok(o.unwrap())
            };
            let mut raster = None;
            dev.CreateRasterizerState(&D3D11_RASTERIZER_DESC { FillMode: D3D11_FILL_SOLID, CullMode: D3D11_CULL_NONE, DepthClipEnable: true.into(), ..Default::default() }, Some(&mut raster))?;
            let mut smp = None;
            dev.CreateSamplerState(
                &D3D11_SAMPLER_DESC { Filter: D3D11_FILTER_MIN_MAG_MIP_LINEAR, AddressU: D3D11_TEXTURE_ADDRESS_CLAMP, AddressV: D3D11_TEXTURE_ADDRESS_CLAMP, AddressW: D3D11_TEXTURE_ADDRESS_CLAMP, MaxLOD: f32::MAX, ..Default::default() },
                Some(&mut smp),
            )?;
            let mut cb = None;
            dev.CreateBuffer(&D3D11_BUFFER_DESC { ByteWidth: 80, Usage: D3D11_USAGE_DEFAULT, BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32, ..Default::default() }, None, Some(&mut cb))?;
            let mut g = Gpu {
                quad: (v(&vs)?, p(&ps)?),
                full: v(&fv)?,
                amb: p(&af)?,
                blur: p(&bf)?,
                layout: layout.unwrap(),
                blend: blend(true)?,
                solid: blend(false)?,
                raster: raster.unwrap(),
                smp: smp.unwrap(),
                cb: cb.unwrap(),
                vb: None,
                tex: HashMap::new(),
                next: FIRST_TEX,
                small: None,
                ambient: None,
                out: None,
                software,
                name,
                dev,
                ctx,
            };
            let white = g.texture(1, 1, Some(&[255; 4]), DXGI_FORMAT_R8G8B8A8_UNORM, false)?;
            g.tex.insert(0, white);
            Ok(g)
        }
    }
    fn view(&self, t: &ID3D11Texture2D) -> Result<ID3D11ShaderResourceView> {
        let mut v = None;
        unsafe { self.dev.CreateShaderResourceView(t, None, Some(&mut v))? };
        Ok(v.unwrap())
    }
    fn texture(&self, w: u32, h: u32, data: Option<&[u8]>, format: DXGI_FORMAT, target: bool) -> Result<Texture> {
        let bpp = if format == DXGI_FORMAT_R8_UNORM { 1 } else { 4 };
        let d = D3D11_TEXTURE2D_DESC {
            Width: w,
            Height: h,
            MipLevels: 1,
            ArraySize: 1,
            Format: format,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: (D3D11_BIND_SHADER_RESOURCE.0 | if target { D3D11_BIND_RENDER_TARGET.0 } else { 0 }) as u32,
            ..Default::default()
        };
        let init = data.map(|p| D3D11_SUBRESOURCE_DATA { pSysMem: p.as_ptr() as _, SysMemPitch: w * bpp, SysMemSlicePitch: 0 });
        let mut t = None;
        unsafe { self.dev.CreateTexture2D(&d, init.as_ref().map(|i| i as *const _), Some(&mut t))? };
        let tex: ID3D11Texture2D = t.unwrap();
        Ok(Texture { view: self.view(&tex)?, tex, w })
    }
    fn target(&self, w: u32, h: u32) -> Result<Target> {
        let t = self.texture(w, h, None, DXGI_FORMAT_R8G8B8A8_UNORM, true)?;
        let mut rt = None;
        unsafe { self.dev.CreateRenderTargetView(&t.tex, None, Some(&mut rt))? };
        Ok(Target { tex: t.tex, view: t.view, rt: rt.unwrap(), w, h })
    }
    /// A texture other parts of Windows draw in (the intro's video), used like any other.
    pub fn shared_texture(&mut self, w: u32, h: u32) -> Result<(Tex, ID3D11Texture2D)> {
        let t = self.texture(w, h, None, DXGI_FORMAT_B8G8R8A8_UNORM, true)?;
        let id = self.next;
        self.next += 1;
        let tex = t.tex.clone();
        self.tex.insert(id, t);
        Ok((Tex(id), tex))
    }
    unsafe fn full_pass(&self, ps: &ID3D11PixelShader, to: &ID3D11RenderTargetView, w: u32, h: u32, sets: &[[f32; 4]], from: Option<&ID3D11ShaderResourceView>) {
        let c = &self.ctx;
        let mut u = [[0f32; 4]; 5];
        u[0] = [w as f32, h as f32, 0.0, 0.0];
        for (i, s) in sets.iter().enumerate() {
            u[i + 1] = *s;
        }
        c.PSSetShaderResources(0, Some(&[None]));
        c.OMSetRenderTargets(Some(&[Some(to.clone())]), None);
        c.UpdateSubresource(&self.cb, 0, None, u.as_ptr() as _, 0, 0);
        c.RSSetViewports(Some(&[D3D11_VIEWPORT { Width: w as f32, Height: h as f32, MaxDepth: 1.0, ..Default::default() }]));
        c.OMSetBlendState(&self.solid, None, !0);
        c.IASetInputLayout(None);
        c.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
        c.VSSetShader(&self.full, None);
        c.PSSetShader(ps, None);
        c.PSSetConstantBuffers(0, Some(&[Some(self.cb.clone())]));
        c.PSSetSamplers(0, Some(&[Some(self.smp.clone())]));
        c.PSSetShaderResources(0, Some(&[from.cloned()]));
        c.Draw(3, 0);
    }
    /// The pixels of what was drawn last, for screenshots of the menus.
    pub fn read(&self) -> Result<Bitmap> {
        let Some((t, _)) = &self.out else { return Err(windows::core::Error::from_hresult(windows::Win32::Foundation::E_FAIL)) };
        unsafe { read_texture(&self.dev, &self.ctx, t) }
    }
    /// Give back memory that's only a cache (called when the menus are out of sight for a while).
    pub fn trim(&mut self) {
        self.small = None;
        self.ambient = None;
        unsafe {
            self.ctx.ClearState();
            self.ctx.Flush();
            if let Ok(d) = self.dev.cast::<IDXGIDevice3>() {
                d.Trim();
            }
        }
    }
}
unsafe fn read_texture(dev: &ID3D11Device, ctx: &ID3D11DeviceContext, t: &ID3D11Texture2D) -> Result<Bitmap> {
    let mut d = D3D11_TEXTURE2D_DESC::default();
    t.GetDesc(&mut d);
    let bgra = d.Format == DXGI_FORMAT_B8G8R8A8_UNORM;
    d.Usage = D3D11_USAGE_STAGING;
    d.BindFlags = 0;
    d.MiscFlags = 0;
    d.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
    let mut s = None;
    dev.CreateTexture2D(&d, None, Some(&mut s))?;
    let s = s.unwrap();
    ctx.CopyResource(&s, t);
    let mut m = D3D11_MAPPED_SUBRESOURCE::default();
    ctx.Map(&s, 0, D3D11_MAP_READ, 0, Some(&mut m))?;
    let mut data = Vec::with_capacity((d.Width * d.Height * 4) as usize);
    for y in 0..d.Height as usize {
        let row = std::slice::from_raw_parts((m.pData as *const u8).add(y * m.RowPitch as usize), d.Width as usize * 4);
        data.extend_from_slice(row);
    }
    ctx.Unmap(&s, 0);
    if bgra {
        data.chunks_exact_mut(4).for_each(|p| p.swap(0, 2));
    }
    Ok(Bitmap { w: d.Width, h: d.Height, data })
}

impl Backend for Gpu {
    fn make_texture(&mut self, b: &Bitmap) -> Tex {
        match self.texture(b.w, b.h, Some(&b.data), DXGI_FORMAT_R8G8B8A8_UNORM, false) {
            Ok(t) => {
                let id = self.next;
                self.next += 1;
                self.tex.insert(id, t);
                Tex(id)
            }
            Err(_) => NO_TEX,
        }
    }
    fn update_texture(&mut self, t: Tex, b: &Bitmap) {
        if let Some(t) = self.tex.get(&t.0) {
            unsafe { self.ctx.UpdateSubresource(&t.tex, 0, None, b.data.as_ptr() as _, t.w * 4, 0) };
        }
    }
    fn drop_texture(&mut self, t: Tex) {
        if t != NO_TEX {
            self.tex.remove(&t.0);
        }
    }
    fn glyph_sheet(&mut self, w: u32, h: u32) {
        if let Ok(t) = self.texture(w, h, None, DXGI_FORMAT_R8_UNORM, false) {
            self.tex.insert(GLYPHS.0, t);
        }
    }
    fn glyph_part(&mut self, x: u32, y: u32, w: u32, h: u32, data: &[u8]) {
        if let Some(t) = self.tex.get(&GLYPHS.0) {
            let b = D3D11_BOX { left: x, top: y, front: 0, right: x + w, bottom: y + h, back: 1 };
            unsafe { self.ctx.UpdateSubresource(&t.tex, 0, Some(&b), data.as_ptr() as _, w, 0) };
        }
    }
    fn draw(&mut self, s: &Scene) {
        let Some((out_tex, out)) = self.out.clone() else { return };
        unsafe {
            self.ctx.RSSetState(&self.raster);
            if let Some(a) = s.ambient {
                let k = (1080.0 / s.h).min(1.0) * if self.software { 0.5 } else { 1.0 };
                let (w, h) = (((s.w * k) as u32).max(1), ((s.h * k) as u32).max(1));
                let same = self.ambient.as_ref().is_some_and(|(t, old)| *old == a && t.w == w && t.h == h);
                if !same {
                    if self.ambient.as_ref().map_or(true, |(t, _)| t.w != w || t.h != h) {
                        self.ambient = self.target(w, h).ok().map(|t| (t, a));
                    }
                    if let Some((t, old)) = &mut self.ambient {
                        *old = a;
                        let rt = t.rt.clone();
                        self.full_pass(&self.amb, &rt, w, h, &[[a.style, a.time, a.moving, 0.0], a.amb[0], a.amb[1], a.amb[2]], None);
                    }
                }
            }
            let size = std::mem::size_of::<Quad>();
            if self.vb.as_ref().map_or(true, |(_, n)| *n < s.quads.len()) {
                let n = (s.quads.len() * 3 / 2).max(512);
                let mut b = None;
                let d = D3D11_BUFFER_DESC { ByteWidth: (n * size) as u32, Usage: D3D11_USAGE_DYNAMIC, BindFlags: D3D11_BIND_VERTEX_BUFFER.0 as u32, CPUAccessFlags: D3D11_CPU_ACCESS_WRITE.0 as u32, ..Default::default() };
                if self.dev.CreateBuffer(&d, None, Some(&mut b)).is_err() {
                    return;
                }
                self.vb = b.map(|b| (b, n));
            }
            let vb = self.vb.as_ref().unwrap().0.clone();
            let mut m = D3D11_MAPPED_SUBRESOURCE::default();
            if self.ctx.Map(&vb, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut m)).is_err() {
                return;
            }
            std::ptr::copy_nonoverlapping(s.quads.as_ptr() as *const u8, m.pData as *mut u8, s.quads.len() * size);
            self.ctx.Unmap(&vb, 0);
            let c = self.ctx.clone();
            let cl = s.clear;
            c.ClearRenderTargetView(&out, &[cl.0 * cl.3, cl.1 * cl.3, cl.2 * cl.3, cl.3]);
            let mut ready = false;
            for cmd in &s.cmds {
                match *cmd {
                    Cmd::Quads(t, first, n) => {
                        if !ready {
                            let u = [[s.w, s.h, 0.0, 0.0], [0.0; 4], [0.0; 4], [0.0; 4], [0.0; 4]];
                            c.PSSetShaderResources(0, Some(&[None]));
                            c.UpdateSubresource(&self.cb, 0, None, u.as_ptr() as _, 0, 0);
                            c.OMSetRenderTargets(Some(&[Some(out.clone())]), None);
                            c.RSSetViewports(Some(&[D3D11_VIEWPORT { Width: s.w, Height: s.h, MaxDepth: 1.0, ..Default::default() }]));
                            c.OMSetBlendState(&self.blend, None, !0);
                            c.IASetInputLayout(&self.layout);
                            c.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
                            c.IASetVertexBuffers(0, 1, Some(&Some(vb.clone())), Some(&(size as u32)), Some(&0));
                            c.VSSetShader(&self.quad.0, None);
                            c.PSSetShader(&self.quad.1, None);
                            c.VSSetConstantBuffers(0, Some(&[Some(self.cb.clone())]));
                            c.PSSetConstantBuffers(0, Some(&[Some(self.cb.clone())]));
                            c.PSSetSamplers(0, Some(&[Some(self.smp.clone())]));
                            ready = true;
                        }
                        let view = match t {
                            BLURRED => self.small.as_ref().map(|x| x[0].view.clone()),
                            AMBIENT => self.ambient.as_ref().map(|x| x.0.view.clone()),
                            t => self.tex.get(&t.0).map(|x| x.view.clone()),
                        };
                        let view = view.or_else(|| self.tex.get(&0).map(|x| x.view.clone()));
                        c.PSSetShaderResources(0, Some(&[view]));
                        c.DrawInstanced(4, n, 0, first);
                    }
                    Cmd::Blur => {
                        ready = false;
                        let (bw, bh) = ((s.w as u32 / 6).max(1), (s.h as u32 / 6).max(1));
                        if self.small.as_ref().map_or(true, |x| x[0].w != bw || x[0].h != bh) {
                            self.small = self.target(bw, bh).and_then(|a| Ok([a, self.target(bw, bh)?])).ok();
                        }
                        let Some([a, b]) = &self.small else { continue };
                        c.OMSetRenderTargets(Some(&[None]), None);
                        let Ok(src) = self.view(&out_tex) else { continue };
                        // smaller first, looking at a few points for each new one
                        let (fx, fy) = (1.2 / s.w, 1.2 / s.h);
                        self.full_pass(&self.blur, &b.rt, bw, bh, &[[fx, fy, 0.0, 0.0]], Some(&src));
                        self.full_pass(&self.blur, &a.rt, bw, bh, &[[1.0 / bw as f32, 0.0, 0.0, 0.0]], Some(&b.view));
                        for i in 0..3 {
                            let k = 1.0 + i as f32 * 0.6;
                            self.full_pass(&self.blur, &b.rt, bw, bh, &[[k / bw as f32, 0.0, 0.0, 0.0]], Some(&a.view));
                            self.full_pass(&self.blur, &a.rt, bw, bh, &[[0.0, k / bh as f32, 0.0, 0.0]], Some(&b.view));
                        }
                    }
                }
            }
        }
    }
}

/// A window's surface. `see_through`: the window shows what's behind it where nothing is drawn (the quick menu).
pub struct Screen {
    chain: IDXGISwapChain1,
    pub w: u32,
    pub h: u32,
    _comp: Option<(IDCompositionDevice, IDCompositionTarget, IDCompositionVisual)>,
    back: Option<(ID3D11Texture2D, ID3D11RenderTargetView)>,
}
impl Screen {
    pub fn new(g: &Gpu, win: HWND, w: u32, h: u32, see_through: bool) -> Result<Screen> {
        unsafe {
            let dx: IDXGIDevice = g.dev.cast()?;
            let f: IDXGIFactory2 = dx.GetAdapter()?.GetParent()?;
            let mut d = DXGI_SWAP_CHAIN_DESC1 {
                Width: w.max(1),
                Height: h.max(1),
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT | DXGI_USAGE_SHADER_INPUT,
                BufferCount: 2,
                Scaling: DXGI_SCALING_NONE,
                SwapEffect: DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL,
                AlphaMode: DXGI_ALPHA_MODE_IGNORE,
                ..Default::default()
            };
            let mut comp = None;
            let chain = if see_through {
                d.Scaling = DXGI_SCALING_STRETCH;
                d.AlphaMode = DXGI_ALPHA_MODE_PREMULTIPLIED;
                let chain = f.CreateSwapChainForComposition(&g.dev, &d, None)?;
                let dc: IDCompositionDevice = DCompositionCreateDevice(&dx)?;
                let t = dc.CreateTargetForHwnd(win, true)?;
                let v = dc.CreateVisual()?;
                v.SetContent(&chain)?;
                t.SetRoot(&v)?;
                dc.Commit()?;
                comp = Some((dc, t, v));
                chain
            } else {
                f.CreateSwapChainForHwnd(&g.dev, win, &d, None, None)?
            };
            let _ = f.MakeWindowAssociation(win, DXGI_MWA_NO_ALT_ENTER | DXGI_MWA_NO_WINDOW_CHANGES);
            Ok(Screen { chain, w: d.Width, h: d.Height, _comp: comp, back: None })
        }
    }
    pub fn resize(&mut self, g: &mut Gpu, w: u32, h: u32) {
        if (w, h) == (self.w, self.h) || w == 0 || h == 0 {
            return;
        }
        self.back = None;
        g.out = None;
        unsafe {
            g.ctx.ClearState();
            g.ctx.Flush();
            if self.chain.ResizeBuffers(0, w, h, DXGI_FORMAT_UNKNOWN, DXGI_SWAP_CHAIN_FLAG(0)).is_ok() {
                (self.w, self.h) = (w, h);
            }
        }
    }
    /// Draws and shows a frame. False: the graphics card was reset or taken away; everything has to be made again.
    pub fn draw(&mut self, g: &mut Gpu, s: &Scene, vsync: bool) -> bool {
        unsafe {
            if self.back.is_none() {
                let Ok(t) = self.chain.GetBuffer::<ID3D11Texture2D>(0) else { return false };
                let mut rt = None;
                if g.dev.CreateRenderTargetView(&t, None, Some(&mut rt)).is_err() {
                    return false;
                }
                self.back = rt.map(|r| (t, r));
            }
            g.out = self.back.clone();
            g.draw(s);
            let r = self.chain.Present(vsync as u32, DXGI_PRESENT(0));
            r != DXGI_ERROR_DEVICE_REMOVED && r != DXGI_ERROR_DEVICE_RESET
        }
    }
}
