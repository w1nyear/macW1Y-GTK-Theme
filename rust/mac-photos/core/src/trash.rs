//! The trash of the desktop (freedesktop.org Trash 1.0), for files in the home file system.
//! On another disk this returns an error and the window asks GIO, which knows the trash there.
use crate::{date, Error, Result};
use std::io::Write;
use std::path::Path;

pub fn encode(p: &Path) -> String {
    use std::os::unix::ffi::OsStrExt;
    p.as_os_str().as_bytes().iter().map(|b| match b {
        b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b'-' | b'_' | b'.' | b'~' => (*b as char).to_string(),
        _ => format!("%{b:02X}"),
    }).collect()
}

/// `trash` is normally $XDG_DATA_HOME/Trash
pub fn put(file: &Path, trash: &Path) -> Result<()> {
    if !file.is_absolute() { return Err(Error::Other("not absolute".into())); }
    let (files, info) = (trash.join("files"), trash.join("info"));
    std::fs::create_dir_all(&files)?;
    std::fs::create_dir_all(&info)?;
    let name = file.file_name().ok_or_else(|| Error::Other("no name".into()))?;
    for n in 1..10000 {
        let mut as_name = name.to_owned();
        if n > 1 { as_name.push(format!(".{n}")); }
        let mut note = as_name.clone();
        note.push(".trashinfo");
        let note = info.join(note);
        // The note is made first and only if there is none: that reserves the name
        let mut f = match std::fs::OpenOptions::new().write(true).create_new(true).open(&note) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        };
        let to = files.join(&as_name);
        if to.symlink_metadata().is_ok() { drop(f); std::fs::remove_file(&note)?; continue; }
        let c = date::civil(date::now_local());
        let r = write!(f, "[Trash Info]\nPath={}\nDeletionDate={:04}-{:02}-{:02}T{:02}:{:02}:{:02}\n", encode(file), c.y, c.m, c.d, c.h, c.min, c.s)
            .and_then(|_| std::fs::rename(file, &to));
        if let Err(e) = r { let _ = std::fs::remove_file(&note); return Err(e.into()); }
        return Ok(());
    }
    Err(Error::Other("no free name".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn two_files_of_one_name() {
        let d = tempfile::tempdir().unwrap();
        let t = d.path().join("Trash");
        for k in ["a", "b"] {
            let p = crate::testutil::put(&d.path().join(k), "фото 1.jpg", k.as_bytes());
            put(&p, &t).unwrap();
            assert!(!p.exists());
        }
        assert_eq!(std::fs::read(t.join("files/фото 1.jpg")).unwrap(), b"a");
        assert_eq!(std::fs::read(t.join("files/фото 1.jpg.2")).unwrap(), b"b");
        let note = std::fs::read_to_string(t.join("info/фото 1.jpg.2.trashinfo")).unwrap();
        assert!(note.contains("/b/%D1%84%D0%BE%D1%82%D0%BE%201.jpg"), "{note}");
        assert!(put(&d.path().join("none.jpg"), &t).is_err());
        assert_eq!(std::fs::read_dir(t.join("info")).unwrap().count(), 2);
    }
}
