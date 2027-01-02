//! Slideshows: what is on the screen at a given second
use crate::model::Id;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Theme { #[default] KenBurns, Origami, Reflections, Sliding, Places, Classic }
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Change { #[default] Dissolve, Push, Wipe, Fade, None }

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Show {
    pub id: Id,
    pub title: String,
    pub items: Vec<Id>,
    pub theme: Theme,
    pub change: Change,
    /// Seconds for one picture, when the music does not say
    pub seconds: f64,
    pub music: Vec<PathBuf>,
    pub fit_music: bool,
    pub again: bool,
    pub fill: bool,
}
impl Default for Show {
    fn default() -> Self {
        Show { id: 0, title: String::new(), items: vec![], theme: Theme::KenBurns, change: Change::Dissolve, seconds: 3., music: vec![], fit_music: false, again: true, fill: true }
    }
}
/// The picture shown, the one coming in and how far it is in (0-1)
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Now { pub index: usize, pub next: Option<usize>, pub mix: f64, pub part: f64 }

impl Show {
    pub fn each(&self, music: f64) -> f64 {
        if self.fit_music && music > 0. && !self.items.is_empty() { (music / self.items.len() as f64).max(0.5) } else { self.seconds.max(0.5) }
    }
    pub fn length(&self, music: f64) -> f64 { self.each(music) * self.items.len() as f64 }
    /// None when it is over
    pub fn at(&self, t: f64, music: f64) -> Option<Now> {
        let (n, e) = (self.items.len(), self.each(music));
        if n == 0 || (!self.again && t >= self.length(music)) { return None; }
        let k = (t.max(0.) / e) as usize;
        let part = t.max(0.) / e - k as f64;
        let fade = if self.change == Change::None { 0. } else { (1f64).min(e / 3.) / e };
        let next = if part > 1. - fade && n > 1 && (self.again || k + 1 < n) { Some((k + 1) % n) } else { None };
        Some(Now { index: k % n, next, mix: if next.is_some() { (part - 1. + fade) / fade } else { 0. }, part })
    }
}
/// The slow move of Ken Burns: zoom and shift at a part of a picture's time. Another way for each one.
pub fn burns(index: usize, part: f64) -> (f64, f64, f64) {
    let t = part.clamp(0., 1.);
    let (a, b) = [(-1., -1.), (1., 0.5), (-0.5, 1.), (1., -1.)][index % 4];
    let p = if index % 2 == 0 { t } else { 1. - t };
    let zoom = 1. + 0.14 * p;
    // Never further than the zoom leaves room for
    let room = (zoom - 1.) / 2.;
    (zoom, a * room * 0.9, b * room * 0.9)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn time_line() {
        let mut s = Show { items: vec![1, 2, 3], seconds: 3., again: false, ..Default::default() };
        assert_eq!(s.at(0., 0.), Some(Now { index: 0, next: None, mix: 0., part: 0. }));
        let n = s.at(2.5, 0.).unwrap();
        assert_eq!((n.index, n.next), (0, Some(1)));
        assert!((n.mix - 0.5).abs() < 1e-9);
        assert_eq!(s.at(8.9, 0.).unwrap().next, None);
        assert_eq!(s.at(9., 0.), None);
        s.again = true;
        assert_eq!((s.at(8.9, 0.).unwrap().next, s.at(9., 0.).unwrap().index), (Some(0), 0));
        s.fit_music = true;
        assert_eq!(s.length(60.), 60.);
        assert_eq!(Show::default().at(0., 0.), None);
        for i in 0..4 { for p in [0., 0.3, 1.] { let (z, x, y) = burns(i, p); assert!(x.abs() <= (z - 1.) / 2. && y.abs() <= (z - 1.) / 2.); } }
    }
}
