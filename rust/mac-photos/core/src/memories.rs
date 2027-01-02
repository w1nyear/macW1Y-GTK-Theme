//! Memories made on this computer from dates, places and hearts
use crate::date;
use crate::group::key_photo;
use crate::i18n::{tr, Lang};
use crate::library::Library;
use crate::model::*;
use std::collections::BTreeMap;

#[derive(Clone, Debug, PartialEq)]
pub enum About { OnThisDay(i32), Trip(i64, i64), Year(i32), Month(i32, u32), Holiday(&'static str, i32) }
#[derive(Clone, Debug, PartialEq)]
pub struct Memory { pub id: String, pub about: About, pub items: Vec<Id>, pub cover: Id }

impl Memory {
    pub fn title(&self, l: Lang) -> String {
        match &self.about {
            About::OnThisDay(_) => tr("On This Day", l).into(),
            About::Trip(..) => tr("Trip", l).into(),
            About::Year(_) => tr("Best of the Year", l).into(),
            About::Month(y, m) => format!("{} {y}", date::month_name(*m, l)),
            About::Holiday(n, _) => { let h = HOLIDAYS.iter().find(|h| h.0 == *n).unwrap(); [h.0, h.1, h.2][l as usize].into() }
        }
    }
    pub fn subtitle(&self, lib: &Library, l: Lang) -> String {
        if let About::Year(y) | About::Holiday(_, y) = self.about { return y.to_string(); }
        let t = |i: Option<&Id>| i.and_then(|i| lib.get(*i)).map_or(0, |i| i.when());
        date::range(t(self.items.first()), t(self.items.last()), l)
    }
}
const HOLIDAYS: [(&str, &str, &str, u32, u32); 4] = [
    ("New Year", "Новый год", "Новий рік", 1, 1), ("Christmas", "Рождество", "Різдво", 12, 25),
    ("Halloween", "Хэллоуин", "Гелловін", 10, 31), ("Valentine’s Day", "День святого Валентина", "День святого Валентина", 2, 14),
];

pub fn km(a: (f64, f64), b: (f64, f64)) -> f64 {
    let r = |v: f64| v.to_radians();
    let h = (r(b.0 - a.0) / 2.).sin().powi(2) + r(a.0).cos() * r(b.0).cos() * (r(b.1 - a.1) / 2.).sin().powi(2);
    12742. * h.sqrt().min(1.).asin()
}
/// The square of about 10 km with pictures on most days
fn home(v: &[&Item]) -> Option<(f64, f64)> {
    let mut m: BTreeMap<(i32, i32), std::collections::BTreeSet<i64>> = BTreeMap::new();
    for i in v { if let Some((a, o)) = i.meta.gps { m.entry(((a * 10.).round() as i32, (o * 10.).round() as i32)).or_default().insert(i.when().div_euclid(86400)); } }
    m.into_iter().max_by_key(|(_, d)| d.len()).map(|((a, o), _)| (a as f64 / 10., o as f64 / 10.))
}
/// The best ones, spread over the time
fn pick(lib: &Library, ids: &[Id], n: usize) -> Vec<Id> {
    if ids.len() <= n { return ids.to_vec(); }
    (0..n).filter_map(|k| key_photo(lib, &ids[k * ids.len() / n..(k + 1) * ids.len() / n])).collect()
}

pub fn make(lib: &Library, today: i64) -> Vec<Memory> {
    let s = &lib.state.settings;
    if !s.memories { return vec![]; }
    let mut v: Vec<&Item> = lib.state.items.iter().filter(|i| i.visible() && !i.missing && !i.screenshot && i.copy_of.is_none()).collect();
    v.sort_by_key(|i| (i.when(), i.id));
    let now = date::civil(today);
    let mut out = vec![];
    let mut add = |id: String, about: About, ids: Vec<Id>, least: usize| {
        if ids.len() < least || lib.state.muted.contains(&id) { return; }
        let items = pick(lib, &ids, 40);
        if let Some(cover) = key_photo(lib, &items) { out.push(Memory { id, about, items, cover }); }
    };
    let of = |f: &dyn Fn(&date::Civil) -> bool| v.iter().filter(|i| f(&date::civil(i.when()))).map(|i| i.id).collect::<Vec<_>>();
    let mut years: Vec<i32> = v.iter().map(|i| date::civil(i.when()).y).collect();
    years.dedup();
    for y in years.iter().rev().filter(|y| **y < now.y) { add(format!("day-{y}-{}-{}", now.m, now.d), About::OnThisDay(*y), of(&|c| (c.y, c.m, c.d) == (*y, now.m, now.d)), 3); }

    if let Some(h) = home(&v) {
        let mut trip: Vec<&Item> = vec![];
        let far: Vec<&Item> = v.iter().filter(|i| i.meta.gps.is_some_and(|g| km(g, h) > 80.)).copied().collect();
        let mut end = |t: &mut Vec<&Item>| {
            let (Some(a), Some(b)) = (t.first().map(|i| i.when()), t.last().map(|i| i.when())) else { return };
            // Also what was taken on the way without a place
            let ids: Vec<Id> = v.iter().filter(|i| i.when() >= a && i.when() <= b).map(|i| i.id).collect();
            add(format!("trip-{}", a.div_euclid(86400)), About::Trip(a, b), ids, 6);
            t.clear();
        };
        for i in far { if trip.last().is_some_and(|l| i.when() - l.when() > 3 * 86400) { end(&mut trip); } trip.push(i); }
        end(&mut trip);
    }
    for y in years.iter().rev() {
        if *y < now.y || now.m == 12 { add(format!("year-{y}"), About::Year(*y), of(&|c| c.y == *y), 12); }
        if s.holidays { for h in HOLIDAYS { add(format!("{}-{y}", h.0), About::Holiday(h.0, *y), of(&|c| (c.y, c.m, c.d) == (*y, h.3, h.4)), 3); } }
    }
    let (py, pm) = if now.m == 1 { (now.y - 1, 12) } else { (now.y, now.m - 1) };
    add(format!("month-{py}-{pm}"), About::Month(py, pm), of(&|c| (c.y, c.m) == (py, pm)), 8);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn days_trips_and_years() {
        let mut l = Library::default();
        l.state.next = 1;
        let mut add = |d: &str, gps| l.push(Item { meta: Meta { taken: date::parse(d), gps, width: 4000, height: 3000, ..Default::default() }, ..Default::default() });
        for d in 1..=28 { add(&format!("2025:03:{d:02} 09:00:00"), Some((50.45, 30.52))); }
        for d in 5..=8 { for h in [10, 15] { add(&format!("2025:07:{d:02} {h}:00:00"), Some((49.84, 24.03))); } }
        add("2025:07:06 12:00:00", None);
        for h in 10..14 { add(&format!("2024:07:20 {h}:00:00"), None); }
        for h in 10..14 { add(&format!("2025:12:25 {h}:00:00"), None); }
        let t = date::parse("2026:07:20 08:00:00").unwrap();
        let m = make(&l, t);
        let has = |k: &str| m.iter().find(|m| m.id.starts_with(k));
        assert_eq!(has("day-2024-7-20").unwrap().items.len(), 4);
        assert_eq!(has("trip-").unwrap().items.len(), 9);
        assert_eq!(has("trip-").unwrap().subtitle(&l, Lang::En), "Jul 5, 2025 – Jul 8, 2025");
        assert_eq!(has("year-2025").unwrap().items.len(), 40);
        assert_eq!(has("Christmas-2025").unwrap().title(Lang::Ru), "Рождество");
        assert!(has("month-").is_none() && has("year-2026").is_none());
        l.state.muted.insert("Christmas-2025".into());
        l.state.settings.holidays = true;
        assert!(!make(&l, t).iter().any(|m| m.id.starts_with("Christmas")));
        l.state.settings.memories = false;
        assert!(make(&l, t).is_empty());
        assert!((km((50.45, 30.52), (49.84, 24.03)) - 467.).abs() < 5.);
    }
}
