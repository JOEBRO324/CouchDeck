use crate::keys::*;

#[test]
fn stick_as_dpad() {
    let p = Pad { lx: 20000, ly: 100, ..Default::default() };
    assert_eq!(p.buttons(), 0x8);
}
