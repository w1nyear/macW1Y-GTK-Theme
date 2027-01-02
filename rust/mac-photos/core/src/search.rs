//! The search field and the filter menu
use crate::i18n::Lang;
use crate::library::Library;
use crate::model::*;
use crate::{albums, date};
use std::collections::BTreeSet;

/// What is ticked in the filter menu. Kinds add up, the rest narrows down.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Filter {
    pub favorites: bool, pub edited: bool, pub photos: bool, pub videos: bool, pub screenshots: bool, pub no_album: bool,
    pub keywords: BTreeSet<String>, pub rating: u8,
}
impl Filter {
    pub fn is_empty(&self) -> bool { *self == Filter::default() }
    pub fn ok(&self, lib: &Library, i: &Item) -> bool {
        let kinds = self.photos || self.videos || self.screenshots;
        (!kinds || self.photos && i.kind == Kind::Photo && !i.screenshot || self.videos && i.kind == Kind::Video || self.screenshots && i.screenshot)
            && (!self.favorites || i.favorite) && (!self.edited || i.edited())
            && (!self.no_album || albums::holding(lib, i.id).is_empty())
            && i.rating >= self.rating && self.keywords.iter().all(|k| i.keywords.contains(k))
    }
}

fn fold(s: &str) -> String { s.to_lowercase().replace('ё', "е") }

/// Words that are looked for in an item, months in all three languages
fn words(lib: &Library, i: &Item) -> String {
    let c = date::civil(i.when());
    let mut w = vec![i.title.clone(), i.caption.clone(), i.file_name(), i.meta.make.clone(), i.meta.camera.clone(), i.meta.lens.clone()];
    w.extend(i.keywords.iter().cloned());
    w.extend(albums::holding(lib, i.id).iter().map(|a| a.name.clone()));
    for l in [Lang::En, Lang::Ru, Lang::Uk] {
        w.push(date::long(i.when(), l));
        w.push(date::month_name(c.m, l).into());
        let mut t = |on: bool, k: &'static str| if on { w.push(crate::i18n::tr(k, l).into()); };
        t(i.kind == Kind::Video, "Videos"); t(i.screenshot, "Screenshots"); t(i.favorite, "Favorites"); t(i.selfie(), "Selfies"); t(i.edited(), "Edited");
    }
    fold(&w.join("\n"))
}
/// Every word of the question must be there; newest first
pub fn find(lib: &Library, q: &str) -> Vec<Id> {
    let q = fold(q);
    let q: Vec<&str> = q.split(|c: char| c.is_whitespace() || c == ',').filter(|w| !w.is_empty()).collect();
    if q.is_empty() { return vec![]; }
    let mut v: Vec<&Item> = lib.state.items.iter().filter(|i| i.visible()).filter(|i| { let t = words(lib, i); q.iter().all(|w| t.contains(w)) }).collect();
    v.sort_by_key(|i| (std::cmp::Reverse(i.when()), i.id));
    v.iter().map(|i| i.id).collect()
}
/// Keywords and albums that go on with what was typed
pub fn suggest(lib: &Library, q: &str, n: usize) -> Vec<String> {
    let q = fold(q.trim());
    if q.is_empty() { return vec![]; }
    let mut all: BTreeSet<&str> = lib.state.items.iter().filter(|i| i.visible()).flat_map(|i| i.keywords.iter().map(String::as_str)).collect();
    all.extend(lib.state.albums.iter().map(|a| a.name.as_str()));
    let (mut a, b): (Vec<&str>, Vec<&str>) = all.into_iter().filter(|s| fold(s).contains(&q)).partition(|s| fold(s).starts_with(&q));
    a.extend(b);
    a.into_iter().take(n).map(String::from).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn words_dates_and_filters() {
        let mut l = Library::default();
        l.state.next = 1;
        for (k, d) in [("кот", "2025:07:01 10:00:00"), ("Ёлка", "2025:12:31 10:00:00"), ("dog", "2026:07:02 10:00:00")] {
            let mut i = Item { path: "/p/a.jpg".into(), ..Default::default() };
            i.keywords.insert(k.into());
            i.meta.taken = date::parse(d);
            l.push(i);
        }
        assert_eq!(find(&l, "елка"), [2]);
        assert_eq!(find(&l, "июль"), [3, 1]);
        assert_eq!(find(&l, "July 2025"), [1]);
        assert_eq!(find(&l, "липень КОТ"), [1]);
        assert!(find(&l, "  ").is_empty());
        l.hide(&[1], true);
        assert!(find(&l, "кот").is_empty());
        l.get_mut(3).unwrap().kind = Kind::Video;
        l.rate(&[3], 4);
        let f = |f: Filter| l.state.items.iter().filter(|i| f.ok(&l, i)).map(|i| i.id).collect::<Vec<_>>();
        assert_eq!(f(Filter { videos: true, ..Default::default() }), [3]);
        assert_eq!(f(Filter { videos: true, photos: true, ..Default::default() }), [1, 2, 3]);
        assert_eq!(f(Filter { rating: 3, ..Default::default() }), [3]);
        assert_eq!(suggest(&l, "ел", 5), ["Ёлка"]);
    }
}
