//! Import from a camera, a card or a folder: look first, then copy. The source is only read.
use crate::library::Library;
use crate::scan::{fingerprint, walk};
use crate::{date, media, Error, Result};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

pub struct Candidate { pub path: PathBuf, pub size: u64, pub print: String, pub taken: i64, pub known: bool }

/// What the window shows as "New Items" and "Already Imported"
pub fn look(lib: &Library, from: &[PathBuf]) -> Vec<Candidate> {
    let have: HashSet<&str> = lib.state.items.iter().map(|i| i.print.as_str()).collect();
    let mut v = vec![];
    for p in from {
        let found = if p.is_file() {
            let Ok(m) = p.metadata() else { continue };
            if media::kind(p).is_none() { continue; }
            use std::os::unix::fs::MetadataExt;
            vec![crate::scan::Found { path: p.clone(), size: m.len(), mtime: m.mtime() * 1_000_000_000 }]
        } else { walk(p) };
        for f in found {
            let Ok(print) = fingerprint(&f.path) else { continue };
            let taken = media::read_meta(&f.path, media::kind(&f.path).unwrap()).taken.unwrap_or_else(|| date::utc_to_local(f.mtime.div_euclid(1_000_000_000)));
            v.push(Candidate { known: have.contains(print.as_str()), path: f.path, size: f.size, print, taken });
        }
    }
    v
}

/// Copies under another name when this one is taken; never over a file
pub fn copy_new(from: &Path, dir: &Path) -> Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let stem = from.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let ext = from.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    for n in 1..100000 {
        let to = dir.join(if n == 1 { format!("{stem}{ext}") } else { format!("{stem} {n}{ext}") });
        let mut out = match std::fs::OpenOptions::new().write(true).create_new(true).open(&to) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        };
        let r = (|| -> Result<()> {
            let mut i = std::fs::File::open(from)?;
            let m = i.metadata()?;
            if std::io::copy(&mut i, &mut out)? != m.len() { return Err(Error::Other("copied in part".into())); }
            out.set_modified(m.modified()?)?;
            out.sync_all()?;
            Ok(())
        })();
        // Half a copy is ours and goes away; the source is as it was
        if let Err(e) = r { let _ = std::fs::remove_file(&to); return Err(e); }
        return Ok(to);
    }
    Err(Error::Other("no free name".into()))
}

pub struct Done { pub batch: u64, pub copied: Vec<PathBuf>, pub failed: Vec<(PathBuf, String)> }
/// Copies into `root`/year/date and takes them into the library as one import
pub fn run(lib: &mut Library, what: &[&Candidate], root: &Path, mut progress: impl FnMut(usize) -> bool) -> Done {
    let batch = date::now_utc() as u64;
    let (mut copied, mut failed) = (vec![], vec![]);
    for (n, c) in what.iter().enumerate() {
        if !progress(n) { break; }
        let d = date::civil(c.taken);
        match copy_new(&c.path, &root.join(format!("{:04}/{:04}-{:02}-{:02}", d.y, d.y, d.m, d.d))) {
            Ok(p) => copied.push(p),
            Err(e) => failed.push((c.path.clone(), e.to_string())),
        }
    }
    let r = crate::scan::sync(lib, &lib.folders().into_iter().chain([root.to_path_buf()]).collect::<Vec<_>>());
    for id in r.added { if let Some(i) = lib.get_mut(id) { if copied.contains(&i.path) { i.import = Some(batch); } } }
    Done { batch, copied, failed }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::*;
    #[test]
    fn copies_once_and_never_over() {
        let d = tempfile::tempdir().unwrap();
        let (card, pics) = (d.path().join("DCIM"), d.path().join("Pictures"));
        let s = |date| ExifSpec { date, ..Default::default() };
        put(&card, "100/IMG_1.JPG", &add_exif(&jpeg(&picture(20, 20, 1)), &s("2026:05:06 10:00:00")));
        put(&card, "101/IMG_1.JPG", &add_exif(&jpeg(&picture(20, 20, 2)), &s("2026:05:06 11:00:00")));
        let mut l = Library::open(&d.path().join("l.json")).unwrap();
        l.state.settings.folders = vec![pics.clone()];
        let c = look(&l, std::slice::from_ref(&card));
        assert_eq!(c.iter().filter(|c| !c.known).count(), 2);
        let r = run(&mut l, &c.iter().collect::<Vec<_>>(), &pics, |_| true);
        assert!(r.failed.is_empty());
        assert!(pics.join("2026/2026-05-06/IMG_1.JPG").exists() && pics.join("2026/2026-05-06/IMG_1 2.JPG").exists());
        assert!(l.state.items.len() == 2 && l.state.items.iter().all(|i| i.import == Some(r.batch)));
        assert!(look(&l, std::slice::from_ref(&card)).iter().all(|c| c.known));
        assert_eq!(walk(&card).len(), 2);
    }
}
