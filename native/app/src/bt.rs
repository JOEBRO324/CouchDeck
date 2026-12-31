//! "Pair a Bluetooth device" in the quick menu: what the screen says and which rows it has. The work itself is in
//! os::bluetooth.
use crate::gfx::icons::Icon;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Dev {
    pub id: String,
    pub name: String,
    /// "controller", "headphones", "speaker", "keyboard", "mouse", "phone" or "other"
    pub kind: String,
    pub connected: bool,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Job {
    /// pairing, confirm, display, paired, failed, forgetting, info
    pub step: String,
    pub id: String,
    pub name: String,
    pub kind: String,
    pub pin: String,
    pub message: String,
    pub waiting_output: bool,
    /// (id, name, is it the default already)
    pub output: Option<(String, String, bool)>,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct State {
    /// "" (not looked yet), on, off, none, turning, error
    pub radio: String,
    pub found: Vec<Dev>,
    pub paired: Vec<Dev>,
    pub job: Option<Job>,
    /// the row whose "Forget this device?" is up
    pub ask: String,
    pub open: bool,
}
#[derive(Clone, Debug, PartialEq)]
pub enum Do {
    Back,
    None,
    Pair(String),
    Confirm(bool),
    Cancel,
    RadioOn,
    Dismiss,
    ForgetAsk(String),
    ForgetCancel,
    Forget(String),
    Output(String, String),
}
pub struct Row {
    pub key: String,
    pub icon: Option<Icon>,
    pub label: String,
    pub value: String,
    pub primary: bool,
    pub danger: bool,
    pub act: Do,
}
pub struct View {
    pub title: String,
    pub note: String,
    pub pin: String,
    pub rows: Vec<Row>,
}
fn r(key: &str, label: impl Into<String>, act: Do) -> Row {
    Row { key: key.into(), icon: None, label: label.into(), value: String::new(), primary: false, danger: false, act }
}
impl Row {
    fn main(mut self) -> Row {
        self.primary = true;
        self
    }
}
fn icon(kind: &str) -> Icon {
    match kind {
        "controller" => Icon::Pad,
        "headphones" => Icon::Headphones,
        "speaker" => Icon::Speaker,
        "keyboard" | "mouse" => Icon::Keyboard,
        _ => Icon::Bluetooth,
    }
}
const TITLE: &str = "Pair a Bluetooth device";
/// Shown only with a Bluetooth adapter, or before anyone has looked.
pub fn available(radio: &str) -> bool {
    matches!(radio, "on" | "off" | "turning" | "")
}
pub fn view(s: &State) -> View {
    let back = || r("back", "Back", Do::Back);
    let v = |title: &str, note: String, rows: Vec<Row>| View { title: title.into(), note, pin: String::new(), rows };
    match s.radio.as_str() {
        "" => return v(TITLE, "Checking Bluetooth…".into(), vec![back()]),
        "none" => return v(TITLE, "This PC has no Bluetooth, or it is turned off in Device Manager.".into(), vec![back()]),
        "error" => return v(TITLE, "Bluetooth couldn't be started from Couch Deck on this PC. Report a bug includes the details.".into(), vec![back()]),
        "turning" => return v(TITLE, "Turning Bluetooth on…".into(), vec![back()]),
        "off" => return v(TITLE, "Bluetooth is off.".into(), vec![r("radio", "Turn Bluetooth on", Do::RadioOn).main(), back()]),
        _ => {}
    }
    if let Some(j) = &s.job {
        let n = if j.name.is_empty() { "the device" } else { &j.name };
        let done = |l: &str| r("done", l, Do::Dismiss);
        let mut out = match j.step.as_str() {
            "pairing" => v(TITLE, format!("Pairing with {n}… Keep it in pairing mode."), vec![r("cancel", "Cancel", Do::Cancel)]),
            "confirm" => v("Check the code", format!("Does {n} show {}? (If it has no screen, choose Yes.)", j.pin), vec![r("yes", "Yes, they match", Do::Confirm(true)).main(), r("no", "No, cancel", Do::Confirm(false))]),
            "display" => v("Type the code", format!("Type {} on {n}, then press its Enter key.", j.pin), vec![r("cancel", "Cancel", Do::Cancel)]),
            "paired" => match &j.output {
                Some((_, _, true)) => v(TITLE, format!("{n} is paired. Sound already plays on it."), vec![done("Done").main()]),
                Some((id, name, _)) => v(TITLE, format!("{n} is paired."), vec![r("output", format!("Play sound on {name}"), Do::Output(id.clone(), name.clone())).main(), done("Not now")]),
                None if j.waiting_output && matches!(j.kind.as_str(), "headphones" | "speaker" | "other") => v(TITLE, format!("{n} is paired. Waiting for Windows to add it as a sound output…"), vec![done("Done")]),
                None => v(TITLE, if j.kind == "controller" { format!("{n} is paired and ready to play.") } else { format!("{n} is paired.") }, vec![done("Done").main()]),
            },
            "failed" => v(TITLE, if j.message.is_empty() { format!("Couldn't pair {n}.") } else { j.message.clone() }, vec![r("again", "Try again", Do::Pair(j.id.clone())).main(), done("Back to the list")]),
            "forgetting" => v(TITLE, format!("Forgetting {n}…"), vec![r("wait", "One moment…", Do::None)]),
            _ => v(TITLE, j.message.clone(), vec![done("OK").main()]),
        };
        if matches!(j.step.as_str(), "confirm" | "display") {
            out.pin = j.pin.clone();
        }
        return out;
    }
    if let Some(d) = s.paired.iter().find(|d| !s.ask.is_empty() && d.id == s.ask) {
        let mut f = r("forget", format!("Forget {}", d.name), Do::Forget(d.id.clone()));
        f.danger = true;
        return v(&format!("Forget {}?", d.name), "It won't connect any more until you pair it again. Turning it off and on doesn't need this.".into(), vec![r("cancel", "Cancel", Do::ForgetCancel), f]);
    }
    let mut rows = vec![];
    for d in &s.found {
        rows.push(Row { icon: Some(icon(&d.kind)), value: "Pair".into(), ..r(&format!("f:{}", d.id), d.name.clone(), Do::Pair(d.id.clone())) });
    }
    for d in &s.paired {
        rows.push(Row { icon: Some(icon(&d.kind)), value: if d.connected { "Connected" } else { "Paired" }.into(), ..r(&format!("p:{}", d.id), d.name.clone(), Do::ForgetAsk(d.id.clone())) });
    }
    rows.push(back());
    let note = if s.found.is_empty() {
        "Looking for devices… Put your controller, headphones or speaker in pairing mode. (Xbox controller: hold the small pair button on top until the logo flashes fast.)"
    } else {
        "Pick your device to pair it. Still looking for more…"
    };
    v(TITLE, note.into(), rows)
}
/// B: one step back, and from the list itself back to the quick menu.
pub fn back(s: &State) -> Do {
    match s.job.as_ref().map(|j| j.step.as_str()) {
        Some("confirm") => Do::Confirm(false),
        Some("pairing" | "display") => Do::Cancel,
        Some("forgetting") => Do::None,
        Some(_) => Do::Dismiss,
        None if !s.ask.is_empty() => Do::ForgetCancel,
        None => Do::Back,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn screens() {
        let mut s = State { radio: "on".into(), ..Default::default() };
        assert_eq!(view(&s).rows.len(), 1);
        s.found.push(Dev { id: "1".into(), name: "Pad".into(), kind: "controller".into(), connected: false });
        assert_eq!(view(&s).rows[0].act, Do::Pair("1".into()));
        s.job = Some(Job { step: "confirm".into(), pin: "123456".into(), ..Default::default() });
        assert_eq!(view(&s).pin, "123456");
        assert_eq!(back(&s), Do::Confirm(false));
        s.job = None;
        s.radio = "off".into();
        assert_eq!(view(&s).rows[0].act, Do::RadioOn);
        assert!(available("off") && !available("none"));
    }
}
