//! Albums, folders and smart albums
use crate::library::Library;
use crate::model::*;
use crate::{date, media};

pub fn create(lib: &mut Library, name: &str, parent: Option<Id>, kind: AlbumKind) -> Id {
    let parent = parent.filter(|p| lib.state.albums.iter().any(|a| a.id == *p && a.kind == AlbumKind::Folder));
    lib.change_albums(|l| {
        let id = l.new_id();
        l.state.albums.push(Album { id, name: name.trim().into(), parent, key: None, sort: Sort::Manual, kind });
        id
    })
}
pub fn get(lib: &Library, id: Id) -> Option<&Album> { lib.state.albums.iter().find(|a| a.id == id) }
fn with(lib: &mut Library, id: Id, f: impl FnOnce(&mut Album)) {
    lib.change_albums(|l| if let Some(a) = l.state.albums.iter_mut().find(|a| a.id == id) { f(a) });
}
pub fn rename(lib: &mut Library, id: Id, name: &str) { if !name.trim().is_empty() { with(lib, id, |a| a.name = name.trim().into()); } }
pub fn set_key(lib: &mut Library, id: Id, key: Id) { with(lib, id, |a| a.key = Some(key)); }
pub fn set_rules(lib: &mut Library, id: Id, s: Smart) { with(lib, id, |a| if matches!(a.kind, AlbumKind::Smart(_)) { a.kind = AlbumKind::Smart(s) }); }
pub fn sort(lib: &mut Library, id: Id, s: Sort) { with(lib, id, |a| a.sort = s); }
pub fn add(lib: &mut Library, id: Id, items: &[Id]) {
    with(lib, id, |a| if let AlbumKind::Plain(v) = &mut a.kind { for i in items { if !v.contains(i) { v.push(*i); } } });
}
/// Out of the album only; the library keeps them
pub fn take_out(lib: &mut Library, id: Id, items: &[Id]) {
    with(lib, id, |a| { if let AlbumKind::Plain(v) = &mut a.kind { v.retain(|i| !items.contains(i)); } if a.key.is_some_and(|k| items.contains(&k)) { a.key = None; } });
}
/// Puts items before another one, or at the end
pub fn arrange(lib: &mut Library, id: Id, items: &[Id], before: Option<Id>) {
    with(lib, id, |a| if let AlbumKind::Plain(v) = &mut a.kind {
        let moved: Vec<Id> = v.iter().filter(|i| items.contains(i)).copied().collect();
        let before = before.filter(|b| !items.contains(b));
        v.retain(|i| !items.contains(i));
        let at = before.and_then(|b| v.iter().position(|i| *i == b)).unwrap_or(v.len());
        v.splice(at..at, moved);
        a.sort = Sort::Manual;
    });
}
/// Into a folder, but never into itself or what is in it
pub fn move_to(lib: &mut Library, id: Id, parent: Option<Id>) -> bool {
    let mut up = parent;
    while let Some(p) = up {
        if p == id { return false; }
        match get(lib, p) { Some(a) if a.kind == AlbumKind::Folder => up = a.parent, _ => return false }
    }
    with(lib, id, |a| a.parent = parent);
    true
}
/// With everything in a folder. The pictures stay in the library.
pub fn remove(lib: &mut Library, id: Id) {
    lib.change_albums(|l| {
        let mut gone = vec![id];
        let mut n = 0;
        while n < gone.len() { let p = gone[n]; gone.extend(l.state.albums.iter().filter(|a| a.parent == Some(p)).map(|a| a.id)); n += 1; }
        l.state.albums.retain(|a| !gone.contains(&a.id));
    });
}
pub fn children(lib: &Library, parent: Option<Id>) -> Vec<&Album> { lib.state.albums.iter().filter(|a| a.parent == parent).collect() }

pub fn contents(lib: &Library, id: Id) -> Vec<Id> { inside(lib, id, 0) }
fn inside(lib: &Library, id: Id, depth: u8) -> Vec<Id> {
    let Some(a) = get(lib, id) else { return vec![] };
    let mut v: Vec<&Item> = match &a.kind {
        AlbumKind::Plain(v) => v.iter().filter_map(|i| lib.get(*i)).filter(|i| i.visible()).collect(),
        // Smart albums may name each other; a circle ends here
        AlbumKind::Smart(_) if depth > 4 => return vec![],
        AlbumKind::Smart(s) => smart(lib, s, depth),
        AlbumKind::Folder => return vec![],
    };
    let plain = matches!(a.kind, AlbumKind::Plain(_));
    match a.sort {
        Sort::Manual if plain => {}
        Sort::Manual | Sort::Oldest => v.sort_by_key(|i| (i.when(), i.id)),
        Sort::Newest => v.sort_by_key(|i| (std::cmp::Reverse(i.when()), i.id)),
        Sort::Title => v.sort_by_cached_key(|i| (i.name().to_lowercase(), i.id)),
    }
    v.iter().map(|i| i.id).collect()
}
pub fn cover(lib: &Library, id: Id) -> Option<Id> {
    let c = contents(lib, id);
    get(lib, id)?.key.filter(|k| c.contains(k)).or_else(|| c.first().copied())
}
/// Albums made by hand that hold an item (info window, filter "Not in an Album")
pub fn holding(lib: &Library, item: Id) -> Vec<&Album> {
    lib.state.albums.iter().filter(|a| matches!(&a.kind, AlbumKind::Plain(v) if v.contains(&item))).collect()
}

pub fn matches(lib: &Library, s: &Smart) -> Vec<Id> { smart(lib, s, 0).iter().map(|i| i.id).collect() }
fn smart<'a>(lib: &'a Library, s: &Smart, depth: u8) -> Vec<&'a Item> {
    let today = date::now_local().div_euclid(86400) * 86400;
    let sets: std::collections::HashMap<Id, std::collections::HashSet<Id>> = s.rules.iter()
        .filter_map(|r| if let Rule::Album(a, _) = r { Some((*a, inside(lib, *a, depth + 1).into_iter().collect())) } else { None }).collect();
    let hidden = s.rules.iter().any(|r| matches!(r, Rule::Is(Trait::Hidden, true)));
    lib.state.items.iter().filter(|i| i.deleted.is_none() && !i.missing && (!i.hidden || hidden) && !s.rules.is_empty()).filter(|i| {
        let ok = |r: &Rule| match r {
            Rule::Text(f, o, v) => text(lib, i, *f, *o, &v.trim().to_lowercase()),
            Rule::Num(f, o, a, b) => number(i, *f).is_some_and(|n| {
                let eq = (n - a).abs() <= a.abs() * 1e-3;
                match o { NumOp::Is => eq, NumOp::IsNot => !eq, NumOp::Less => n < *a && !eq, NumOp::Greater => n > *a && !eq, NumOp::Between => n >= a.min(*b) && n <= a.max(*b) }
            }),
            Rule::Date(a, b, yes) => (i.when() >= *a && i.when() <= *b) == *yes,
            Rule::LastDays(n) => i.when() >= today - (*n as i64 - 1).max(0) * 86400 && i.when() < today + 86400,
            Rule::Album(a, yes) => sets.get(a).is_some_and(|s| s.contains(&i.id)) == *yes,
            Rule::Is(t, yes) => has(lib, i, *t) == *yes,
        };
        if s.all { s.rules.iter().all(ok) } else { s.rules.iter().any(ok) }
    }).collect()
}
fn text(lib: &Library, i: &Item, f: TextField, o: TextOp, v: &str) -> bool {
    let _ = lib;
    let mut t: Vec<String> = vec![];
    let any = f == TextField::Any;
    if any || f == TextField::Title { t.push(i.title.clone()); }
    if any || f == TextField::Caption { t.push(i.caption.clone()); }
    if any || f == TextField::FileName { t.push(i.file_name()); }
    if any || f == TextField::Camera { t.push(i.meta.camera.clone()); }
    if any || f == TextField::Lens { t.push(i.meta.lens.clone()); }
    if any || f == TextField::Keyword { t.extend(i.keywords.iter().cloned()); }
    let hit = |w: fn(&str, &str) -> bool| t.iter().any(|x| w(&x.to_lowercase(), v));
    match o {
        TextOp::Is => hit(|x, v| x == v), TextOp::IsNot => !hit(|x, v| x == v),
        TextOp::Contains => hit(|x, v| x.contains(v)), TextOp::NotContains => !hit(|x, v| x.contains(v)),
        TextOp::Starts => hit(|x, v| x.starts_with(v)), TextOp::Ends => hit(|x, v| x.ends_with(v)),
    }
}
fn number(i: &Item, f: NumField) -> Option<f64> {
    let m = &i.meta;
    match f {
        NumField::Iso => m.iso.map(f64::from), NumField::Aperture => m.f_number, NumField::Shutter => m.exposure, NumField::Focal => m.focal,
        NumField::Rating => Some(i.rating as f64), NumField::Width => Some(m.shown().0 as f64), NumField::Height => Some(m.shown().1 as f64),
        NumField::Megabytes => Some(i.size as f64 / 1e6),
    }
}
pub fn has(lib: &Library, i: &Item, t: Trait) -> bool {
    match t {
        Trait::Favorite => i.favorite, Trait::Edited => i.edited(), Trait::Hidden => i.hidden, Trait::Photo => i.kind == Kind::Photo,
        Trait::Video => i.kind == Kind::Video, Trait::Live => i.live.is_some(), Trait::Screenshot => i.screenshot, Trait::Selfie => i.selfie(),
        Trait::Raw => media::is_raw(&i.path), Trait::Gps => i.meta.gps.is_some(), Trait::InAlbum => !holding(lib, i.id).is_empty(), Trait::Flash => i.meta.flash == Some(true),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn lib() -> Library {
        let mut l = Library::default();
        l.state.next = 1;
        for k in 1..=6i64 {
            let mut i = Item { path: format!("/p/IMG_{k}.jpg").into(), size: k as u64 * 1_000_000, rating: k as u8 % 6, ..Default::default() };
            i.meta.taken = Some(date::parse("2026:01:01 12:00:00").unwrap() + (7 - k) * 86400);
            i.meta.iso = Some(100 * k as u32);
            if k % 2 == 0 { i.keywords.insert("Море".into()); }
            l.push(i);
        }
        l
    }
    #[test]
    fn order_and_folders() {
        let mut l = lib();
        let f = create(&mut l, "Folder", None, AlbumKind::Folder);
        let g = create(&mut l, "Inner", Some(f), AlbumKind::Folder);
        let a = create(&mut l, " A ", Some(g), AlbumKind::Plain(vec![]));
        assert_eq!(get(&l, a).unwrap().name, "A");
        add(&mut l, a, &[1, 2, 3, 2]);
        arrange(&mut l, a, &[3], Some(1));
        assert_eq!(contents(&l, a), [3, 1, 2]);
        arrange(&mut l, a, &[3, 1], Some(3));
        assert_eq!(contents(&l, a), [2, 3, 1]);
        sort(&mut l, a, Sort::Oldest);
        assert_eq!(contents(&l, a), [3, 2, 1]);
        set_key(&mut l, a, 2);
        assert_eq!(cover(&l, a), Some(2));
        l.hide(&[2], true);
        assert_eq!((contents(&l, a), cover(&l, a)), (vec![3, 1], Some(3)));
        assert!(!move_to(&mut l, f, Some(g)) && !move_to(&mut l, f, Some(f)) && !move_to(&mut l, a, Some(a)));
        assert!(move_to(&mut l, a, None));
        remove(&mut l, f);
        assert_eq!(l.state.albums.len(), 1);
        l.undo();
        assert_eq!(l.state.albums.len(), 3);
        take_out(&mut l, a, &[3]);
        assert!(l.get(3).unwrap().deleted.is_none());
        assert_eq!(holding(&l, 1).len(), 1);
    }
    #[test]
    fn smart_ones() {
        let mut l = lib();
        let m = |l: &Library, all, rules| { let mut v = matches(l, &Smart { all, rules }); v.sort(); v };
        let sea = Rule::Text(TextField::Keyword, TextOp::Is, "море".into());
        assert_eq!(m(&l, true, vec![sea.clone()]), [2, 4, 6]);
        assert_eq!(m(&l, true, vec![sea.clone(), Rule::Num(NumField::Iso, NumOp::Greater, 300., 0.)]), [4, 6]);
        assert_eq!(m(&l, false, vec![sea.clone(), Rule::Num(NumField::Rating, NumOp::Is, 5., 0.)]), [2, 4, 5, 6]);
        assert_eq!(m(&l, true, vec![Rule::Text(TextField::Keyword, TextOp::NotContains, "мор".into())]), [1, 3, 5]);
        assert_eq!(m(&l, true, vec![Rule::Num(NumField::Megabytes, NumOp::Between, 3., 2.)]), [2, 3]);
        let t = l.get(3).unwrap().when();
        assert_eq!(m(&l, true, vec![Rule::Date(t, t + 100, true)]), [3]);
        assert!(m(&l, true, vec![]).is_empty());
        l.delete(&[2]);
        let a = create(&mut l, "S", None, AlbumKind::Smart(Smart { all: true, rules: vec![sea] }));
        assert_eq!(contents(&l, a), [6, 4]);
        // An album that asks about itself
        set_rules(&mut l, a, Smart { all: true, rules: vec![Rule::Album(a, true)] });
        assert!(contents(&l, a).is_empty());
    }
}
