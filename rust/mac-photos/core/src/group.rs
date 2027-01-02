//! Years, Months and All Photos, and what each row of the sidebar shows
use crate::library::Library;
use crate::model::*;
use crate::search::Filter;
use crate::{date, media};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Section { Library, Favorites, RecentlySaved, Map, Videos, Selfies, LivePhotos, Screenshots, Raw, Hidden, Deleted, Imports }

/// Items of a row, in the order of the grid: the oldest first, the newest at the bottom
pub fn items(lib: &Library, s: Section, f: &Filter) -> Vec<Id> {
    let now = date::now_utc();
    let mut v: Vec<&Item> = lib.state.items.iter().filter(|i| match s {
        Section::Deleted => i.deleted.is_some() && !i.missing,
        Section::Hidden => i.hidden && i.deleted.is_none() && !i.missing,
        _ => i.visible() && match s {
            Section::Favorites => i.favorite, Section::Map => i.meta.gps.is_some(), Section::Videos => i.kind == Kind::Video,
            Section::Selfies => i.selfie(), Section::LivePhotos => i.live.is_some(), Section::Screenshots => i.screenshot,
            Section::Raw => media::is_raw(&i.path), Section::Imports => i.import.is_some(),
            Section::RecentlySaved => i.added > now - 30 * 86400, _ => true,
        },
    }).filter(|i| f.ok(lib, i)).collect();
    match s {
        Section::RecentlySaved => v.sort_by_key(|i| (i.added, i.when(), i.id)),
        Section::Deleted => v.sort_by_key(|i| (i.deleted, i.id)),
        _ => v.sort_by_key(|i| (i.when(), i.id)),
    }
    v.iter().map(|i| i.id).collect()
}

#[derive(Clone, Debug, PartialEq)]
pub struct Group { pub year: i32, pub month: u32, pub day: u32, pub items: Vec<Id>, pub key: Id }
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum By { Year, Month, Day }

fn score(i: &Item) -> i32 {
    let (w, h) = i.meta.shown();
    i.favorite as i32 * 8 + i.rating as i32 * 2 + i.edited() as i32 * 3 + (i.kind == Kind::Photo) as i32 * 2 - i.screenshot as i32 * 12
        + (w > h) as i32 - ((w as u64 * h as u64) < 500_000) as i32 * 4
}
/// The picture that stands for a set
pub fn key_photo(lib: &Library, ids: &[Id]) -> Option<Id> {
    let mid = ids.len() as i32 / 2;
    // Of equal ones the nearest to the middle: the first is often a try
    ids.iter().enumerate().filter_map(|(n, i)| lib.get(*i).map(|i| (n as i32, i)))
        .max_by_key(|(n, i)| (score(i), -(n - mid).abs())).map(|(_, i)| i.id)
}
/// Cuts a list that is sorted by date
pub fn group(lib: &Library, ids: &[Id], by: By) -> Vec<Group> {
    let mut out: Vec<Group> = vec![];
    for id in ids {
        let Some(i) = lib.get(*id) else { continue };
        let c = date::civil(i.when());
        let k = (c.y, if by == By::Year { 0 } else { c.m }, if by == By::Day { c.d } else { 0 });
        match out.last_mut() {
            Some(g) if (g.year, g.month, g.day) == k => g.items.push(*id),
            _ => out.push(Group { year: k.0, month: k.1, day: k.2, items: vec![*id], key: *id }),
        }
    }
    for g in &mut out { g.key = key_photo(lib, &g.items).unwrap_or(g.key); }
    out
}
/// Photos and videos, for the footer
pub fn tally(lib: &Library, ids: &[Id]) -> (u64, u64) {
    let v = ids.iter().filter(|i| lib.get(**i).is_some_and(|i| i.kind == Kind::Video)).count() as u64;
    (ids.len() as u64 - v, v)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn years_months_days() {
        let mut l = Library::default();
        l.state.next = 1;
        for d in ["2026:02:03 10:00:00", "2025:12:31 23:59:59", "2026:01:01 00:00:00", "2026:02:03 11:00:00", "2026:02:04 11:00:00"] {
            l.push(Item { meta: Meta { taken: date::parse(d), width: 4000, height: 3000, ..Default::default() }, added: date::now_utc(), ..Default::default() });
        }
        l.get_mut(4).unwrap().screenshot = true;
        let all = items(&l, Section::Library, &Filter::default());
        assert_eq!(all, [2, 3, 1, 4, 5]);
        let y = group(&l, &all, By::Year);
        assert_eq!(y.iter().map(|g| (g.year, g.items.len())).collect::<Vec<_>>(), [(2025, 1), (2026, 4)]);
        assert_ne!(y[1].key, 4);
        assert_eq!(group(&l, &all, By::Month).len(), 3);
        assert_eq!(group(&l, &all, By::Day).len(), 4);
        l.toggle_favorite(&[5]);
        assert_eq!(group(&l, &all, By::Year)[1].key, 5);
        l.delete(&[1]); l.hide(&[2], true);
        assert_eq!(items(&l, Section::Library, &Filter::default()), [3, 4, 5]);
        assert_eq!((items(&l, Section::Deleted, &Filter::default()), items(&l, Section::Hidden, &Filter::default())), (vec![1], vec![2]));
        l.get_mut(4).unwrap().missing = true;
        assert_eq!(items(&l, Section::Library, &Filter::default()), [3, 5]);
        l.get_mut(5).unwrap().kind = Kind::Video;
        assert_eq!(tally(&l, &[3, 4, 5]), (2, 1));
    }
}
