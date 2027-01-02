//! Duplicates: the same file twice, or the same picture in another size or format
use crate::library::Library;
use crate::model::*;
use crate::scan::full_hash;
use image::{imageops::FilterType, DynamicImage};
use std::collections::HashMap;

/// 64 signs of "brighter than the neighbour" and the mean colour
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Look { pub bits: u64, pub mean: [u8; 3], pub flat: bool }
pub fn look(d: &DynamicImage) -> Look {
    let g = d.resize_exact(9, 8, FilterType::Triangle).to_luma8();
    let (mut bits, mut lo, mut hi) = (0, 255, 0);
    for y in 0..8 { for x in 0..8 {
        let (a, b) = (g.get_pixel(x, y).0[0], g.get_pixel(x + 1, y).0[0]);
        bits = bits << 1 | (a > b) as u64;
        lo = a.min(lo); hi = a.max(hi);
    } }
    Look { bits, mean: d.resize_exact(1, 1, FilterType::Triangle).to_rgb8().get_pixel(0, 0).0, flat: hi - lo < 12 }
}

/// Sets of two and more, newest first. `looks` holds what was worked out from the thumbnails.
pub fn find(lib: &Library, looks: &HashMap<Id, Look>) -> Vec<Vec<Id>> {
    let live: Vec<&Item> = lib.state.items.iter().filter(|i| i.visible() && !i.missing && i.copy_of.is_none()).collect();
    let mut set: Vec<usize> = (0..live.len()).collect();
    fn root(s: &mut [usize], mut i: usize) -> usize { while s[i] != i { s[i] = s[s[i]]; i = s[i]; } i }
    let mut join = |a: usize, b: usize| { let (a, b) = (root(&mut set, a), root(&mut set, b)); set[a.max(b)] = a.min(b); };

    let mut same: HashMap<(u64, &str), Vec<usize>> = HashMap::new();
    for (n, i) in live.iter().enumerate() { if !i.print.is_empty() { same.entry((i.size, &i.print)).or_default().push(n); } }
    for v in same.values().filter(|v| v.len() > 1) {
        // The fingerprint skips the middle of large files
        let mut h: HashMap<String, usize> = HashMap::new();
        for n in v { if let Ok(k) = full_hash(&live[*n].path) { if let Some(o) = h.get(&k) { join(*o, *n); } else { h.insert(k, *n); } } }
    }
    let mut pics: Vec<(f64, usize, Look)> = live.iter().enumerate()
        .filter(|(_, i)| i.kind == Kind::Photo && i.meta.width > 0)
        .filter_map(|(n, i)| { let (w, h) = i.meta.shown(); looks.get(&i.id).filter(|l| !l.flat).map(|l| (w as f64 / h.max(1) as f64, n, *l)) }).collect();
    pics.sort_by(|a, b| a.0.total_cmp(&b.0));
    for (k, a) in pics.iter().enumerate() {
        for b in pics[k + 1..].iter().take_while(|b| b.0 <= a.0 * 1.01) {
            let near = (a.2.bits ^ b.2.bits).count_ones() <= 2 && (0..3).all(|c| a.2.mean[c].abs_diff(b.2.mean[c]) <= 4);
            // Two frames of a burst look alike too, but the camera gave them different times
            let (x, y) = (live[a.1].meta.taken, live[b.1].meta.taken);
            if near && (x.is_none() || y.is_none() || x == y) { join(a.1, b.1); }
        }
    }
    let mut out: HashMap<usize, Vec<Id>> = HashMap::new();
    for n in 0..live.len() { let r = root(&mut set, n); out.entry(r).or_default().push(live[n].id); }
    let mut out: Vec<Vec<Id>> = out.into_values().filter(|v| v.len() > 1).collect();
    out.sort_by_key(|v| (std::cmp::Reverse(lib.get(v[0]).map_or(0, |i| i.when())), v[0]));
    out
}

/// The one to keep: most pixels, then raw, then the largest file, then the oldest in the library
pub fn best(lib: &Library, set: &[Id]) -> Option<Id> {
    set.iter().filter_map(|i| lib.get(*i))
        .max_by_key(|i| (i.meta.width as u64 * i.meta.height as u64, crate::media::is_raw(&i.path), i.size, std::cmp::Reverse(i.id))).map(|i| i.id)
}

/// Keeps the best with the words and albums of all; the others go to Recently Deleted
pub fn merge(lib: &mut Library, set: &[Id]) -> Option<Id> {
    let keep = best(lib, set)?;
    let all: Vec<Item> = set.iter().filter_map(|i| lib.get(*i).cloned()).collect();
    let now = crate::date::now_utc();
    lib.change_both(set, |lib| {
    for id in set {
        let Some(i) = lib.get_mut(*id) else { continue };
        if i.id != keep { i.deleted = Some(now); continue; }
        for o in &all {
            i.favorite |= o.favorite;
            i.rating = i.rating.max(o.rating);
            i.keywords.extend(o.keywords.iter().cloned());
            if i.title.is_empty() { i.title = o.title.clone(); }
            if i.caption.is_empty() { i.caption = o.caption.clone(); }
            if i.date.is_none() { i.date = o.date; }
            if i.meta.taken.is_none() { i.meta.taken = o.meta.taken; }
            if i.meta.gps.is_none() { i.meta.gps = o.meta.gps; }
        }
    }
    for a in &mut lib.state.albums {
        if let AlbumKind::Plain(v) = &mut a.kind {
            if let Some(p) = v.iter().position(|i| set.contains(i)) { if !v.contains(&keep) { v[p] = keep; } }
        }
    }
    });
    Some(keep)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::*;
    #[test]
    fn finds_and_merges() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("p");
        let big = picture(400, 300, 1);
        put(&p, "a.jpg", &jpeg(&big));
        put(&p, "b copy.jpg", &jpeg(&big));
        let small = image::imageops::resize(&big, 200, 150, FilterType::Triangle);
        small.save(p.join("small.png")).unwrap();
        put(&p, "other.jpg", &jpeg(&picture(400, 300, 2)));
        put(&p, "burst1.jpg", &add_exif(&jpeg(&picture(400, 300, 6)), &ExifSpec { date: "2026:01:01 10:00:00", ..Default::default() }));
        put(&p, "burst2.jpg", &add_exif(&jpeg(&picture(400, 300, 6)), &ExifSpec { date: "2026:01:01 10:00:01", ..Default::default() }));
        let mut l = Library::open(&d.path().join("l.json")).unwrap();
        crate::scan::sync(&mut l, &[p]);
        let looks = l.state.items.iter().map(|i| (i.id, look(&image::open(&i.path).unwrap()))).collect();
        let f = find(&l, &looks);
        assert_eq!(f.len(), 1, "{f:?}");
        let names: Vec<String> = f[0].iter().map(|i| l.get(*i).unwrap().file_name()).collect();
        assert_eq!(names, ["a.jpg", "b copy.jpg", "small.png"]);
        let s = f[0][2];
        l.get_mut(s).unwrap().keywords.insert("кот".into());
        l.toggle_favorite(&[s]);
        let al = crate::albums::create(&mut l, "A", None, AlbumKind::Plain(vec![s]));
        let k = merge(&mut l, &f[0]).unwrap();
        assert_eq!(k, f[0][0]);
        let i = l.get(k).unwrap();
        assert!(i.favorite && i.keywords.contains("кот") && i.deleted.is_none());
        assert!(l.get(s).unwrap().deleted.is_some());
        assert_eq!(crate::albums::contents(&l, al), [k]);
        assert!(find(&l, &looks).is_empty());
        l.undo();
        assert_eq!((crate::albums::contents(&l, al), find(&l, &looks).len()), (vec![s], 1));
    }
}
