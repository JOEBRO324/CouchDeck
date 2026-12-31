//! Screenshots taken with Couch Deck: a page of them, and one full screen.
use crate::anim::id;
use crate::app::*;
use crate::input::Btn;
use crate::sound::Snd;

#[derive(Default)]
pub struct Gallery {
    /// (file, what it's called), newest first
    pub list: Vec<(String, String)>,
    pub open: Option<usize>,
}
const L: Layer = Layer::Over(Over::Gallery);
impl App {
    pub fn open_gallery(&mut self, start: usize) {
        self.work(crate::shots::list, move |a, l| {
            a.gallery = Gallery { list: l, open: None };
            a.open_over(Over::Gallery, false);
            let i = start.min(a.gallery.list.len().saturating_sub(1));
            a.focus.insert(L, Foc { id: id(("shot", i)), row: 0, nth: i });
        });
    }
    pub fn show_shot(&mut self, i: usize) {
        self.gallery.open = Some(i);
        self.sound(Snd::Select);
        self.dirty = true;
    }
    fn at(&self) -> Option<usize> {
        match self.spot().map(|s| s.kind) {
            Some(Kind::Shot(i)) => Some(i),
            _ => None,
        }
    }
    /// True: used.
    pub fn gallery_button(&mut self, b: Btn) -> bool {
        if let Some(i) = self.gallery.open {
            match b {
                Btn::A | Btn::B => {
                    self.gallery.open = None;
                    self.focus.insert(L, Foc { id: id(("shot", i)), row: 0, nth: i });
                    self.sound(Snd::Back);
                }
                Btn::Left | Btn::Lb if i > 0 => {
                    self.gallery.open = Some(i - 1);
                    self.sound(Snd::Move);
                }
                Btn::Right | Btn::Rb if i + 1 < self.gallery.list.len() => {
                    self.gallery.open = Some(i + 1);
                    self.sound(Snd::Move);
                }
                Btn::X => self.delete_shot(i),
                _ => {}
            }
            return true;
        }
        match (b, self.at()) {
            (Btn::X, Some(i)) => self.delete_shot(i),
            (Btn::Y, _) => crate::shots::open_folder(),
            _ => return false,
        }
        true
    }
    fn delete_shot(&mut self, i: usize) {
        let Some((f, _)) = self.gallery.list.get(i).cloned() else { return };
        self.gallery.open = None;
        self.open_menu(
            menu(
                "Delete this screenshot?",
                vec![
                    item("Cancel", move |a| a.open_gallery(i)).keep(),
                    item("Delete (it goes to the Recycle Bin)", move |a| {
                        let f = f.clone();
                        a.work(move || crate::os::recycle(&f), move |a, ok| {
                            a.say(if ok { "Screenshot deleted" } else { "Windows couldn't delete it" });
                            a.open_gallery(i.saturating_sub(1))
                        })
                    })
                    .danger()
                    .keep(),
                ],
            )
            .back(move |a| a.open_gallery(i)),
        );
    }
}
