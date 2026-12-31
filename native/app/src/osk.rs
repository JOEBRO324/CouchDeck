//! The on-screen keyboard: what's typed. A types, X deletes, Y is a space, LT is Shift, RT symbols, LB and RB move the
//! cursor, Menu is done and B cancels. A real keyboard works too.
use crate::app::App;
use std::rc::Rc;

type OnDone = Rc<dyn Fn(&mut App, String, bool, usize)>;
#[derive(Clone, Default)]
pub struct Osk {
    pub label: String,
    pub hint: String,
    /// "" says Done, or Go for web addresses
    pub done: String,
    pub url: bool,
    pub password: bool,
    pub compact: bool,
    pub text: String,
    /// where the cursor is, in bytes
    pub caret: usize,
    pub shift: bool,
    pub caps: bool,
    pub symbols: bool,
    /// everything is marked: the next letter replaces it
    pub marked: bool,
    pub scroll: f32,
    mark_first: bool,
    shift_at: f64,
    pub on_change: Option<Rc<dyn Fn(&mut App, &str)>>,
    pub on_done: Option<OnDone>,
    pub on_cancel: Option<Rc<dyn Fn(&mut App)>>,
}
pub enum Did {
    Yes,
    Nothing,
    Done,
}
const LETTERS: [&str; 4] = ["1234567890", "qwertyuiop", "asdfghjkl'", "zxcvbnm,.?"];
const SYMBOLS: [&str; 4] = ["1234567890", "!@#$%^&*()", "-_=+[]{};:", "\"/\\|<>~`?,"];

impl Osk {
    pub fn new(label: &str) -> Osk {
        Osk { label: label.into(), ..Default::default() }
    }
    pub fn hint(mut self, s: &str) -> Osk {
        self.hint = s.into();
        self
    }
    pub fn value(mut self, s: &str) -> Osk {
        self.text = s.into();
        self
    }
    pub fn done(mut self, s: &str) -> Osk {
        self.done = s.into();
        self
    }
    pub fn select_all(mut self) -> Osk {
        self.mark_first = true;
        self
    }
    pub fn url(mut self) -> Osk {
        self.url = true;
        self
    }
    pub fn compact(mut self) -> Osk {
        self.compact = true;
        self
    }
    pub fn changed(mut self, f: impl Fn(&mut App, &str) + 'static) -> Osk {
        self.on_change = Some(Rc::new(f));
        self
    }
    pub fn on_done(mut self, f: impl Fn(&mut App, String, bool, usize) + 'static) -> Osk {
        self.on_done = Some(Rc::new(f));
        self
    }
    pub fn on_cancel(mut self, f: impl Fn(&mut App) + 'static) -> Osk {
        self.on_cancel = Some(Rc::new(f));
        self
    }
    pub fn start(&mut self) {
        self.caret = self.text.len();
        self.marked = self.mark_first && !self.text.is_empty();
        self.shift_at = -1e9;
    }
    /// The four rows of characters as they are now.
    pub fn rows(&self) -> [Vec<String>; 4] {
        std::array::from_fn(|i| {
            let r = if self.symbols {
                SYMBOLS[i]
            } else if i == 3 && self.url {
                "zxcvbnm-./"
            } else {
                LETTERS[i]
            };
            r.chars().map(|c| c.to_string()).collect()
        })
    }
    pub fn show(&self, k: &str) -> String {
        if self.shift || self.caps { k.to_uppercase() } else { k.to_string() }
    }
    pub fn done_label(&self) -> &str {
        match (self.done.as_str(), self.url) {
            ("", true) => "Go",
            ("", false) => "Done",
            (d, _) => d,
        }
    }
    fn prev(&self) -> usize {
        self.text[..self.caret].char_indices().next_back().map_or(0, |c| c.0)
    }
    fn next(&self) -> usize {
        self.text[self.caret..].chars().next().map_or(self.text.len(), |c| self.caret + c.len_utf8())
    }
    pub fn insert(&mut self, s: &str) {
        if self.marked {
            self.text.clear();
            self.caret = 0;
            self.marked = false;
        }
        self.text.insert_str(self.caret, s);
        self.caret += s.len();
        if !self.caps {
            self.shift = false;
        }
    }
    pub fn press(&mut self, k: &str, now: f64) -> Did {
        match k {
            "shift" => {
                if now - self.shift_at < 400.0 {
                    self.caps = !self.caps;
                    self.shift = false;
                } else if self.caps {
                    self.caps = false;
                    self.shift = false;
                } else {
                    self.shift = !self.shift;
                }
                self.shift_at = now;
            }
            "symbols" => self.symbols = !self.symbols,
            "space" => self.insert(" "),
            "bksp" => {
                if self.marked {
                    return self.press("clear", now);
                }
                if self.caret > 0 {
                    let p = self.prev();
                    self.text.replace_range(p..self.caret, "");
                    self.caret = p;
                }
            }
            "del" => {
                if self.marked {
                    return self.press("clear", now);
                }
                let n = self.next();
                self.text.replace_range(self.caret..n, "");
            }
            "clear" => {
                self.text.clear();
                self.caret = 0;
                self.marked = false;
            }
            "left" | "right" | "home" | "end" => {
                let to = match k {
                    "left" if self.marked => 0,
                    "left" => self.prev(),
                    "right" => self.next(),
                    "home" => 0,
                    _ => self.text.len(),
                };
                let was = (self.caret, self.marked);
                self.caret = to;
                self.marked = false;
                if was == (to, false) {
                    return Did::Nothing;
                }
            }
            "done" => return Did::Done,
            k => {
                let s = if k.chars().count() == 1 { self.show(k) } else { k.to_string() };
                self.insert(&s)
            }
        }
        Did::Yes
    }
    /// What the box shows: a password as dots, line breaks as a mark.
    pub fn shown(&self) -> (String, String) {
        let f = |s: &str| -> String {
            if self.password {
                "•".repeat(s.chars().count())
            } else {
                s.chars().map(|c| match c { '\n' | '\r' => '⏎', '\t' => ' ', c => c }).collect()
            }
        };
        (f(&self.text[..self.caret]), f(&self.text[self.caret..]))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn types() {
        let mut o = Osk::new("x").value("héllo").select_all();
        o.start();
        assert!(o.marked);
        o.press("right", 0.0);
        o.press("left", 0.0);
        o.press("bksp", 0.0);
        assert_eq!(o.text, "hélo");
        o.press("shift", 1000.0);
        o.press("a", 1500.0);
        o.press("a", 1600.0);
        assert_eq!(o.text, "hélAao");
        o.press("shift", 2000.0);
        o.press("shift", 2100.0);
        o.press("b", 2200.0);
        o.press("b", 2300.0);
        assert_eq!(o.text, "hélAaBBo");
        o.press("home", 0.0);
        o.press("del", 0.0);
        o.press("del", 0.0);
        assert_eq!(o.text, "lAaBBo");
        o.press(".com", 0.0);
        assert_eq!(o.shown().0, ".com");
    }
}
