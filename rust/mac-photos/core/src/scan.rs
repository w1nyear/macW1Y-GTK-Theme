//! Looks through the folders and brings the library up to date. Only reads.
use crate::library::Library;
use crate::media;
use crate::model::*;
use crate::{date, Result};
use rayon::prelude::*;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

#[derive(Debug, Default, PartialEq)]
pub struct Report { pub added: Vec<Id>, pub changed: Vec<Id>, pub moved: Vec<Id>, pub missing: Vec<Id> }

pub struct Found { pub path: PathBuf, pub size: u64, pub mtime: i64 }

/// Every picture and video under a folder. Links are not followed, hidden names are left out.
pub fn walk(root: &Path) -> Vec<Found> {
    let (mut out, mut todo) = (vec![], vec![root.to_path_buf()]);
    while let Some(d) = todo.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            if e.file_name().as_encoded_bytes().starts_with(b".") { continue; }
            let Ok(t) = e.file_type() else { continue };
            let p = e.path();
            if t.is_dir() {
                // A folder that says so is not for galleries
                if !p.join(".nomedia").exists() { todo.push(p); }
            } else if t.is_file() && media::kind(&p).is_some() {
                let Ok(m) = e.metadata() else { continue };
                if m.len() > 0 { out.push(Found { path: p, size: m.len(), mtime: m.mtime() * 1_000_000_000 + m.mtime_nsec() }); }
            }
        }
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

fn hex(h: impl AsRef<[u8]>) -> String { h.as_ref().iter().map(|b| format!("{b:02x}")).collect() }

pub fn fingerprint(p: &Path) -> Result<String> {
    let mut f = std::fs::File::open(p)?;
    let len = f.metadata()?.len();
    let mut h = Sha256::new();
    h.update(len.to_le_bytes());
    let mut b = vec![];
    f.by_ref().take(65536).read_to_end(&mut b)?;
    if len > 65536 { f.seek(SeekFrom::Start(len.saturating_sub(65536).max(65536)))?; f.take(65536).read_to_end(&mut b)?; }
    h.update(&b);
    Ok(hex(h.finalize()))
}
pub fn full_hash(p: &Path) -> Result<String> {
    let (mut f, mut h, mut b) = (std::fs::File::open(p)?, Sha256::new(), vec![0; 1 << 16]);
    loop { let n = f.read(&mut b)?; if n == 0 { return Ok(hex(h.finalize())); } h.update(&b[..n]); }
}

pub fn looks_like_screenshot(p: &Path) -> bool {
    let name = p.file_name().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
    let dir = p.parent().and_then(|d| d.file_name()).map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
    let starts = ["screenshot", "screen shot", "снимок экрана", "знімок екрана", "screencast"];
    starts.iter().any(|s| name.starts_with(s) || dir.starts_with(s))
}

/// Files under the folders compared with the library. Folders that are not there now (a disk that
/// is not connected) only mark their items as missing.
pub fn sync(lib: &mut Library, roots: &[PathBuf]) -> Report {
    let mut r = Report::default();
    let mut seen = HashSet::new();
    let found: Vec<Found> = roots.iter().flat_map(|d| walk(d)).filter(|f| seen.insert(f.path.clone())).collect();
    let mut known: HashMap<PathBuf, Vec<Id>> = HashMap::new();
    for i in &lib.state.items { known.entry(i.path.clone()).or_default().push(i.id); }
    let lives: HashSet<PathBuf> = lib.state.items.iter().filter_map(|i| i.live.clone()).collect();

    let mut fresh: Vec<&Found> = vec![];
    for f in &found {
        if lives.contains(&f.path) { continue; }
        match known.get(&f.path) {
            None => fresh.push(f),
            Some(ids) => for id in ids {
                let i = lib.get(*id).unwrap();
                if i.missing { lib.get_mut(*id).unwrap().missing = false; }
                let i = lib.get(*id).unwrap();
                if (i.size, i.mtime) != (f.size, f.mtime) {
                    let (meta, print) = (media::read_meta(&f.path, i.kind), fingerprint(&f.path).unwrap_or_default());
                    let i = lib.get_mut(*id).unwrap();
                    (i.size, i.mtime, i.meta, i.print) = (f.size, f.mtime, meta, print);
                    r.changed.push(*id);
                }
            },
        }
    }
    let gone: Vec<Id> = lib.state.items.iter().filter(|i| !seen.contains(&i.path) && !i.path.exists()).map(|i| i.id).collect();

    let mut read: Vec<Item> = fresh.par_iter().map(|f| {
        let kind = media::kind(&f.path).unwrap();
        Item {
            path: f.path.clone(), kind, size: f.size, mtime: f.mtime, added: date::now_utc(),
            print: fingerprint(&f.path).unwrap_or_default(), meta: media::read_meta(&f.path, kind),
            screenshot: looks_like_screenshot(&f.path), ..Default::default()
        }
    }).collect();

    // The same content somewhere else means the file was moved or renamed
    let mut by_print: HashMap<String, Vec<Id>> = HashMap::new();
    for id in &gone { let p = &lib.get(*id).unwrap().print; if !p.is_empty() { by_print.entry(p.clone()).or_default().push(*id); } }
    let mut taken = HashSet::new();
    read.retain(|n| {
        let Some(ids) = by_print.remove(&n.print) else { return true };
        // Versions of one file move together; of several files only the first
        let old = lib.get(ids[0]).unwrap().path.clone();
        let (same, rest): (Vec<Id>, Vec<Id>) = ids.into_iter().partition(|i| lib.get(*i).unwrap().path == old);
        for id in same {
            let i = lib.get_mut(id).unwrap();
            (i.path, i.mtime, i.missing) = (n.path.clone(), n.mtime, false);
            taken.insert(id);
            r.moved.push(id);
        }
        if !rest.is_empty() { by_print.insert(n.print.clone(), rest); }
        false
    });
    for id in gone {
        if taken.contains(&id) || lib.get(id).unwrap().missing { continue; }
        lib.get_mut(id).unwrap().missing = true;
        r.missing.push(id);
    }

    // IMG_1.HEIC with a short IMG_1.MOV beside it is one Live Photo
    let stem = |p: &Path| p.with_extension("");
    let movs: HashMap<PathBuf, PathBuf> = read.iter()
        .filter(|i| i.kind == Kind::Video && media::ext(&i.path) == "mov" && i.meta.duration.is_some_and(|d| d <= 4.))
        .map(|i| (stem(&i.path), i.path.clone())).collect();
    let mut used = HashSet::new();
    for i in read.iter_mut().filter(|i| i.kind == Kind::Photo && matches!(media::ext(&i.path).as_str(), "heic" | "jpg" | "jpeg")) {
        if let Some(m) = movs.get(&stem(&i.path)) { if used.insert(m.clone()) { i.live = Some(m.clone()); } }
    }
    for i in read { if !used.contains(&i.path) { r.added.push(lib.push(i)); } }
    r
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::*;
    fn setup() -> (tempfile::TempDir, PathBuf, Library) {
        let d = tempfile::tempdir().unwrap();
        let pics = d.path().join("Pictures");
        for k in 0..4 { put(&pics, &format!("2026/{k}.jpg"), &jpeg(&picture(32, 24, k))); }
        let l = Library::open(&d.path().join("library.json")).unwrap();
        (d, pics, l)
    }
    #[test]
    fn finds_moves_and_changes() {
        let (_d, pics, mut l) = setup();
        put(&pics, "notes.txt", b"x"); put(&pics, ".hidden/a.jpg", b"x"); put(&pics, "private/.nomedia", b"");
        put(&pics, "private/b.jpg", b"x"); put(&pics, "empty.jpg", b"");
        std::os::unix::fs::symlink(&pics, pics.join("loop")).unwrap();
        let roots = [pics.clone()];
        assert_eq!(sync(&mut l, &roots).added.len(), 4);
        assert_eq!(sync(&mut l, &roots), Report::default());
        l.rate(&[1], 5);
        let before = std::fs::read(pics.join("2026/1.jpg")).unwrap();
        std::fs::create_dir(pics.join("best")).unwrap();
        std::fs::rename(pics.join("2026/0.jpg"), pics.join("best/first.jpg")).unwrap();
        let r = sync(&mut l, &roots);
        assert_eq!((r.moved, r.added.len(), r.missing.len()), (vec![1], 0, 0));
        assert_eq!((l.get(1).unwrap().rating, l.get(1).unwrap().file_name().as_str()), (5, "first.jpg"));
        put(&pics, "2026/2.jpg", &jpeg(&picture(50, 24, 9)));
        assert_eq!(sync(&mut l, &roots).changed, [3]);
        assert_eq!(l.get(3).unwrap().meta.width, 50);
        assert_eq!(std::fs::read(pics.join("2026/1.jpg")).unwrap(), before);
    }
    #[test]
    fn a_missing_disk_forgets_nothing() {
        let (d, pics, mut l) = setup();
        sync(&mut l, &[pics.clone()]);
        l.toggle_favorite(&[2]);
        std::fs::rename(&pics, d.path().join("away")).unwrap();
        assert_eq!(sync(&mut l, &[pics.clone()]).missing.len(), 4);
        assert!(sync(&mut l, &[pics.clone()]).missing.is_empty());
        std::fs::rename(d.path().join("away"), &pics).unwrap();
        let r = sync(&mut l, &[pics]);
        assert!(r.added.is_empty());
        assert!(l.state.items.iter().all(|i| !i.missing) && l.get(2).unwrap().favorite);
    }
    #[test]
    fn screenshots_by_name() {
        for (p, y) in [("/p/Screenshots/a.png", true), ("/p/Снимок экрана 2026.png", true), ("/p/Знімок екрана.png", true), ("/p/cat.png", false)] {
            assert_eq!(looks_like_screenshot(Path::new(p)), y, "{p}");
        }
    }
}
