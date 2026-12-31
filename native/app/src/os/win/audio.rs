//! System volume and the default sound output (TV or headset), through Windows' Core Audio.
use serde_json::{json, Value};
use windows::core::{interface, GUID, HRESULT, HSTRING, PCWSTR};
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::*;
use windows::Win32::System::Com::StructuredStorage::PropVariantToStringAlloc;
use windows::Win32::System::Com::*;
use windows::Win32::Foundation::PROPERTYKEY;

// Undocumented but stable since Windows 7: how Windows' own sound settings change the default device.
#[interface("f8679f50-850a-41cf-9c72-430f290290c8")]
unsafe trait IPolicyConfig: windows::core::IUnknown {
    unsafe fn a0(&self) -> HRESULT;
    unsafe fn a1(&self) -> HRESULT;
    unsafe fn a2(&self) -> HRESULT;
    unsafe fn a3(&self) -> HRESULT;
    unsafe fn a4(&self) -> HRESULT;
    unsafe fn a5(&self) -> HRESULT;
    unsafe fn a6(&self) -> HRESULT;
    unsafe fn a7(&self) -> HRESULT;
    unsafe fn a8(&self) -> HRESULT;
    unsafe fn a9(&self) -> HRESULT;
    unsafe fn set_default_endpoint(&self, id: PCWSTR, role: i32) -> HRESULT;
}
const POLICY_CONFIG: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);
const FRIENDLY_NAME: PROPERTYKEY = PROPERTYKEY { fmtid: GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0), pid: 14 };

type Res<T> = windows::core::Result<T>;

fn devices() -> Res<IMMDeviceEnumerator> {
    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }
}
fn volume() -> Res<IAudioEndpointVolume> {
    unsafe { devices()?.GetDefaultAudioEndpoint(eRender, eMultimedia)?.Activate(CLSCTX_ALL, None) }
}
fn id_of(d: &IMMDevice) -> Res<String> {
    unsafe {
        let p = d.GetId()?;
        let s = p.to_string().unwrap_or_default();
        CoTaskMemFree(Some(p.0 as *const _));
        Ok(s)
    }
}
fn name_of(d: &IMMDevice) -> Res<String> {
    unsafe {
        let v = d.OpenPropertyStore(STGM_READ)?.GetValue(&FRIENDLY_NAME)?;
        let p = PropVariantToStringAlloc(&v)?;
        let s = p.to_string().unwrap_or_default();
        CoTaskMemFree(Some(p.0 as *const _));
        Ok(s)
    }
}
fn outputs() -> Res<Vec<Value>> {
    unsafe {
        let e = devices()?;
        let main = e.GetDefaultAudioEndpoint(eRender, eMultimedia).and_then(|d| id_of(&d)).unwrap_or_default();
        let list = e.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
        let mut out = Vec::new();
        for i in 0..list.GetCount()? {
            let Ok(d) = list.Item(i) else { continue };
            let id = id_of(&d).unwrap_or_default();
            out.push(json!({ "isDefault": id == main, "name": name_of(&d).unwrap_or_default(), "id": id }));
        }
        Ok(out)
    }
}
/// The answer to every sound command. Volume -1: no sound output at all.
pub fn state(with_outputs: bool) -> Value {
    let v = volume();
    let level = v.as_ref().ok().and_then(|v| unsafe { v.GetMasterVolumeLevelScalar() }.ok()).unwrap_or(-1.0);
    let mute = v.as_ref().ok().and_then(|v| unsafe { v.GetMute() }.ok()).is_some_and(|b| b.as_bool());
    let level: f64 = level.to_string().parse().unwrap_or(-1.0); // 0.4, not 0.4000000059604645
    let mut msg = json!({ "type": "audio", "volume": level, "mute": mute });
    if with_outputs {
        msg["outputs"] = outputs().unwrap_or_default().into();
    }
    msg
}
/// Without a sound output these do nothing: the answer's volume of -1 says it.
pub fn set_volume(level: f32) {
    let _ = volume().and_then(|v| unsafe { v.SetMasterVolumeLevelScalar(level.clamp(0.0, 1.0), std::ptr::null()) });
}
pub fn set_mute(mute: bool) {
    let _ = volume().and_then(|v| unsafe { v.SetMute(mute, std::ptr::null()) });
}
pub fn set_output(id: &str) -> Res<()> {
    unsafe {
        let p: IPolicyConfig = CoCreateInstance(&POLICY_CONFIG, None, CLSCTX_ALL)?;
        let id = HSTRING::from(id);
        for role in 0..3 {
            let _ = p.set_default_endpoint(PCWSTR(id.as_ptr()), role);
        }
        Ok(())
    }
}
