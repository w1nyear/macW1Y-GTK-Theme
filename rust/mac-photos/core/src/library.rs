//! The library in memory: reading and writing library.json, changing items, undo
use crate::model::*;
use crate::{date, Result};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const KEEP_DAYS: i64 = 30;

#[derive(Clone)]
struct Step { items: Vec<(Id, Option<Item>)>, albums: Option<Vec<Album>> }

#[derive(Default)]
pub struct Library {
    pub state: State,
    file: PathBuf,
    index: HashMap<Id, usize>,
    undo: Vec<Step>,
    redo: Vec<Step>,
    pub dirty: bool,
}

fn xdg(var: &str, fallback: &str) -> PathBuf {
    std::env::var_os(var).map(PathBuf::from).filter(|p| p.is_absolute())
        .unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(fallback))
}
pub fn data_dir() -> PathBuf { xdg("XDG_DATA_HOME", ".local/share").join("macw1y/photos") }
pub fn cache_dir() -> PathBuf { xdg("XDG_CACHE_HOME", ".cache").join("macw1y/photos") }

/// The user's Pictures folder, which may have another name
pub fn pictures_dir() -> PathBuf {
    let home = PathBuf::from(std::env::var_os("HOME").unwrap_or_default());
    let conf = std::fs::read_to_string(xdg("XDG_CONFIG_HOME", ".config").join("user-dirs.dirs")).unwrap_or_default();
    pictures_from(&conf, &home)
}
fn pictures_from(conf: &str, home: &Path) -> PathBuf {
    conf.lines().filter_map(|l| l.trim().strip_prefix("XDG_PICTURES_DIR=")).next_back()
        .map(|v| v.trim_matches('"'))
        .and_then(|v| match v.strip_prefix("$HOME") {
            Some(r) => Some(home.join(r.trim_start_matches('/'))),
            None if v.starts_with('/') => Some(PathBuf::from(v)),
            None => None,
        })
        // Switched off folders point at the home folder itself, which is not a photo library
        .filter(|p| p != home)
        .unwrap_or_else(|| home.join("Pictures"))
}

/// Writes next to the file and renames, so that a crash leaves the old or the new one
pub fn write_atomic(p: &Path, data: &[u8]) -> Result<()> {
    if let Some(d) = p.parent() { std::fs::create_dir_all(d)?; }
    let mut name = p.as_os_str().to_owned();
    name.push(format!(".{}.tmp", std::process::id()));
    let tmp = PathBuf::from(name);
    let r = (|| { let mut f = std::fs::File::create(&tmp)?; f.write_all(data)?; f.sync_all()?; std::fs::rename(&tmp, p) })();
    if r.is_err() { let _ = std::fs::remove_file(&tmp); }
    Ok(r?)
}

impl Library {
    /// A damaged file is put aside, never overwritten, and the last good copy is taken
    pub fn open(file: &Path) -> Result<Library> {
        let old = file.with_extension("json.old");
        let read = |p: &Path| std::fs::read(p).ok().and_then(|d| serde_json::from_slice::<State>(&d).ok());
        let state = match read(file) {
            Some(s) => s,
            None if file.exists() => {
                std::fs::rename(file, file.with_extension(format!("json.damaged-{}", date::now_utc())))?;
                read(&old).unwrap_or_default()
            }
            None => read(&old).unwrap_or_default(),
        };
        let mut l = Library { state, file: file.into(), ..Default::default() };
        l.state.version = 1;
        l.state.next = l.state.next.max(1)
            .max(l.state.items.iter().map(|i| i.id).chain(l.state.albums.iter().map(|a| a.id)).max().unwrap_or(0) + 1);
        l.reindex();
        Ok(l)
    }
    pub fn save(&mut self) -> Result<()> {
        if self.file.exists() { let _ = std::fs::copy(&self.file, self.file.with_extension("json.old")); }
        write_atomic(&self.file, &serde_json::to_vec(&self.state)?)?;
        self.dirty = false;
        Ok(())
    }
    pub fn new_id(&mut self) -> Id { self.state.next += 1; self.state.next - 1 }
    pub fn reindex(&mut self) { self.index = self.state.items.iter().enumerate().map(|(n, i)| (i.id, n)).collect(); }
    pub fn get(&self, id: Id) -> Option<&Item> { self.index.get(&id).map(|n| &self.state.items[*n]) }
    pub fn get_mut(&mut self, id: Id) -> Option<&mut Item> {
        self.dirty = true;
        self.index.get(&id).map(|n| &mut self.state.items[*n])
    }
    pub fn push(&mut self, mut i: Item) -> Id {
        i.id = self.new_id();
        let id = i.id;
        self.index.insert(id, self.state.items.len());
        self.state.items.push(i);
        self.dirty = true;
        id
    }
    pub fn folders(&self) -> Vec<PathBuf> {
        if self.state.settings.folders.is_empty() { vec![pictures_dir()] } else { self.state.settings.folders.clone() }
    }

    // ---- undo
    fn snapshot(&self, ids: &[Id], albums: bool) -> Step {
        Step { items: ids.iter().map(|i| (*i, self.get(*i).cloned())).collect(), albums: albums.then(|| self.state.albums.clone()) }
    }
    fn record(&mut self, s: Step) {
        self.redo.clear();
        self.undo.push(s);
        if self.undo.len() > 100 { self.undo.remove(0); }
        self.dirty = true;
    }
    /// Changes items as one step that can be undone
    pub fn change(&mut self, ids: &[Id], mut f: impl FnMut(&mut Item)) {
        let s = self.snapshot(ids, false);
        for id in ids { if let Some(i) = self.get_mut(*id) { f(i); } }
        self.record(s);
    }
    /// Items and albums together in one step
    pub fn change_both(&mut self, ids: &[Id], f: impl FnOnce(&mut Library)) {
        let s = self.snapshot(ids, true);
        f(self);
        self.record(s);
    }
    pub fn change_albums<T>(&mut self, f: impl FnOnce(&mut Library) -> T) -> T {
        let s = self.snapshot(&[], true);
        let r = f(self);
        self.record(s);
        r
    }
    fn swap(&mut self, s: Step) -> Step {
        let ids: Vec<Id> = s.items.iter().map(|i| i.0).collect();
        let back = self.snapshot(&ids, s.albums.is_some());
        for (id, old) in s.items {
            match old {
                Some(mut i) => match self.index.get(&id) {
                    Some(n) => {
                        // What the scanner learnt meanwhile stays
                        let now = &self.state.items[*n];
                        (i.path, i.size, i.mtime, i.missing) = (now.path.clone(), now.size, now.mtime, now.missing);
                        self.state.items[*n] = i;
                    }
                    None => self.state.items.push(i),
                },
                None => self.state.items.retain(|i| i.id != id),
            }
            self.reindex();
        }
        if let Some(a) = s.albums { self.state.albums = a; }
        self.dirty = true;
        back
    }
    pub fn undo(&mut self) -> bool {
        let Some(s) = self.undo.pop() else { return false };
        let b = self.swap(s);
        self.redo.push(b);
        true
    }
    pub fn redo(&mut self) -> bool {
        let Some(s) = self.redo.pop() else { return false };
        let b = self.swap(s);
        self.undo.push(b);
        true
    }

    // ---- what the menus do
    /// On for all unless all have it already, like the heart in the toolbar
    pub fn toggle_favorite(&mut self, ids: &[Id]) {
        let on = !ids.iter().all(|i| self.get(*i).is_some_and(|i| i.favorite));
        self.change(ids, |i| i.favorite = on);
    }
    pub fn hide(&mut self, ids: &[Id], on: bool) { self.change(ids, |i| i.hidden = on); }
    pub fn rate(&mut self, ids: &[Id], stars: u8) { self.change(ids, |i| i.rating = stars.min(5)); }
    pub fn delete(&mut self, ids: &[Id]) { let t = date::now_utc(); self.change(ids, |i| i.deleted = Some(t)); }
    pub fn recover(&mut self, ids: &[Id]) { self.change(ids, |i| i.deleted = None); }
    pub fn rotate(&mut self, ids: &[Id], clockwise: bool) {
        self.change(ids, |i| i.edits.get_or_insert_with(Default::default).geometry.rotate(clockwise));
    }
    pub fn duplicate(&mut self, ids: &[Id]) -> Vec<Id> {
        let made: Vec<Id> = ids.iter().filter_map(|id| {
            let mut i = self.get(*id)?.clone();
            i.copy_of = Some(i.copy_of.unwrap_or(i.id));
            i.added = date::now_utc();
            Some(self.push(i))
        }).collect();
        self.record(Step { items: made.iter().map(|i| (*i, None)).collect(), albums: None });
        made
    }
    pub fn days_left(i: &Item, now: i64) -> Option<i64> {
        i.deleted.map(|d| (KEEP_DAYS - (now - d).max(0) / 86400).max(0))
    }
    pub fn expired(&self, now: i64) -> Vec<Id> {
        self.state.items.iter().filter(|i| i.deleted.is_some() && Self::days_left(i, now) == Some(0)).map(|i| i.id).collect()
    }
    /// Takes items out of Recently Deleted for good. The file goes to the trash of the desktop,
    /// and only when no other version in the library uses it. An item whose file could not be
    /// moved stays. Returns the ones that failed.
    pub fn purge(&mut self, ids: &[Id], mut to_trash: impl FnMut(&Path) -> Result<()>) -> Vec<Id> {
        let mut failed = vec![];
        for id in ids {
            let Some(i) = self.get(*id).filter(|i| i.deleted.is_some()).cloned() else { continue };
            let shared = self.state.items.iter().any(|o| o.id != i.id && o.path == i.path);
            if !shared {
                let files = std::iter::once(&i.path).chain(i.live.as_ref()).filter(|p| p.symlink_metadata().is_ok());
                if files.map(|p| to_trash(p)).any(|r| r.is_err()) { failed.push(*id); continue; }
            }
            self.state.items.retain(|o| o.id != i.id);
            self.reindex();
            for a in &mut self.state.albums {
                if let AlbumKind::Plain(v) = &mut a.kind { v.retain(|x| x != id); }
                if a.key == Some(*id) { a.key = None; }
            }
            // A step back must not bring back an item whose file is gone
            for s in self.undo.iter_mut().chain(self.redo.iter_mut()) { s.items.retain(|x| x.0 != *id); }
            self.dirty = true;
        }
        failed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn lib(n: u64) -> (tempfile::TempDir, Library) {
        let d = tempfile::tempdir().unwrap();
        let mut l = Library::open(&d.path().join("library.json")).unwrap();
        for k in 0..n { l.push(Item { path: d.path().join(format!("{k}.jpg")), ..Default::default() }); }
        (d, l)
    }
    #[test]
    fn survives_a_damaged_file() {
        let (d, mut l) = lib(3);
        let f = d.path().join("library.json");
        l.save().unwrap();
        l.rate(&[1], 4);
        l.save().unwrap();
        std::fs::write(&f, b"{\"items\": [").unwrap();
        let l = Library::open(&f).unwrap();
        assert_eq!(l.state.items.len(), 3);
        assert!(std::fs::read_dir(d.path()).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().contains("damaged")));
        // An old file without new fields still opens
        std::fs::write(&f, br#"{"items":[{"id":7,"path":"/x.jpg"}]}"#).unwrap();
        let mut l = Library::open(&f).unwrap();
        assert_eq!((l.get(7).unwrap().rating, l.new_id()), (0, 8));
    }
    #[test]
    fn undo_and_redo() {
        let (_d, mut l) = lib(3);
        l.toggle_favorite(&[1, 2]);
        l.toggle_favorite(&[1, 2, 3]);
        assert!(l.state.items.iter().all(|i| i.favorite));
        l.undo();
        assert_eq!(l.state.items.iter().filter(|i| i.favorite).count(), 2);
        l.redo();
        assert!(l.get(3).unwrap().favorite);
        let c = l.duplicate(&[2]);
        assert_eq!(l.get(c[0]).unwrap().copy_of, Some(2));
        l.undo();
        assert!(l.get(c[0]).is_none());
        l.redo();
        assert!(l.get(c[0]).is_some());
    }
    #[test]
    fn nothing_leaves_before_its_time() {
        let (d, mut l) = lib(3);
        for k in 0..3 { std::fs::write(d.path().join(format!("{k}.jpg")), b"x").unwrap(); }
        l.delete(&[1, 2]);
        let t = l.get(1).unwrap().deleted.unwrap();
        assert_eq!(Library::days_left(l.get(1).unwrap(), t + 86400), Some(29));
        assert!(l.expired(t + 29 * 86400).is_empty());
        assert_eq!(l.expired(t + 30 * 86400), [1, 2]);
        assert!(d.path().join("0.jpg").exists());
        let copy = l.duplicate(&[1]);
        l.recover(&copy);
        let mut gone = vec![];
        // 3 was not deleted and must not be touched; 1 shares its file with a copy
        let failed = l.purge(&[1, 2, 3], |p| { gone.push(p.to_path_buf()); Ok(()) });
        assert!(failed.is_empty());
        assert_eq!(gone, [d.path().join("1.jpg")]);
        assert!(l.get(3).is_some() && l.get(1).is_none() && l.get(copy[0]).is_some());
        l.delete(&[3]);
        assert_eq!(l.purge(&[3], |_| Err(crate::Error::Other("no".into()))), [3]);
        assert!(l.get(3).is_some());
        while l.undo() {}
        assert!(l.get(1).is_none() && l.get(2).is_none());
    }
    #[test]
    fn pictures_folder() {
        let h = Path::new("/home/x");
        assert_eq!(pictures_from("XDG_PICTURES_DIR=\"$HOME/Картинки\"\n", h), h.join("Картинки"));
        assert_eq!(pictures_from("XDG_PICTURES_DIR=\"$HOME/\"\n", h), h.join("Pictures"));
        assert_eq!(pictures_from("XDG_PICTURES_DIR=\"/mnt/p\"", h), Path::new("/mnt/p"));
        assert_eq!(pictures_from("", h), h.join("Pictures"));
    }
}
