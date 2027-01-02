//! What library.json holds
use crate::edit::Edits;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::PathBuf;

pub type Id = u64;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Kind { #[default] Photo, Video }

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Meta {
    /// Seconds of the local clock, see date.rs
    pub taken: Option<i64>,
    pub width: u32,
    pub height: u32,
    /// 1-8, as in EXIF
    pub orientation: u8,
    pub make: String,
    pub camera: String,
    pub lens: String,
    pub software: String,
    pub iso: Option<u32>,
    pub f_number: Option<f64>,
    /// Seconds
    pub exposure: Option<f64>,
    pub bias: Option<f64>,
    pub focal: Option<f64>,
    pub focal35: Option<u32>,
    pub flash: Option<bool>,
    pub gps: Option<(f64, f64)>,
    pub altitude: Option<f64>,
    /// Seconds of a video
    pub duration: Option<f64>,
}
impl Meta {
    /// The size as it is seen, with the camera held sideways taken into account
    pub fn shown(&self) -> (u32, u32) {
        if (5..=8).contains(&self.orientation) { (self.height, self.width) } else { (self.width, self.height) }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Item {
    pub id: Id,
    pub path: PathBuf,
    pub kind: Kind,
    pub size: u64,
    /// Nanoseconds, UTC
    pub mtime: i64,
    /// When it came into the library, UTC
    pub added: i64,
    /// Import it came with
    pub import: Option<u64>,
    /// Fingerprint of the size, the beginning and the end: recognises a file that was moved
    pub print: String,
    pub meta: Meta,
    /// The moving part of a Live Photo
    pub live: Option<PathBuf>,
    pub screenshot: bool,
    /// The user's own date instead of the camera's
    pub date: Option<i64>,
    pub title: String,
    pub caption: String,
    pub keywords: BTreeSet<String>,
    pub favorite: bool,
    pub hidden: bool,
    /// 0-5
    pub rating: u8,
    /// When it went to Recently Deleted, UTC
    pub deleted: Option<i64>,
    /// The file is not there now (a disk that is not connected); nothing of it is forgotten
    pub missing: bool,
    /// A second version over the same file (Duplicate)
    pub copy_of: Option<Id>,
    pub edits: Option<Edits>,
}
impl Item {
    pub fn when(&self) -> i64 {
        self.date.or(self.meta.taken).unwrap_or_else(|| crate::date::utc_to_local(self.mtime.div_euclid(1_000_000_000)))
    }
    pub fn file_name(&self) -> String {
        self.path.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
    }
    pub fn name(&self) -> String {
        if !self.title.is_empty() { return self.title.clone(); }
        self.path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
    }
    pub fn edited(&self) -> bool { self.edits.as_ref().is_some_and(|e| !e.is_identity()) }
    pub fn selfie(&self) -> bool { self.meta.lens.to_lowercase().contains("front") }
    /// Shown in the library. What has no file now waits unseen until the file is back.
    pub fn visible(&self) -> bool { self.deleted.is_none() && !self.hidden && !self.missing }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum AlbumKind {
    Plain(Vec<Id>),
    Smart(Smart),
    Folder,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Album {
    pub id: Id,
    pub name: String,
    pub parent: Option<Id>,
    pub key: Option<Id>,
    pub sort: Sort,
    pub kind: AlbumKind,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Sort { #[default] Manual, Oldest, Newest, Title }

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Smart { pub all: bool, pub rules: Vec<Rule> }

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TextOp { Is, IsNot, Contains, NotContains, Starts, Ends }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum NumOp { Is, IsNot, Less, Greater, Between }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TextField { Any, Title, Caption, Keyword, FileName, Camera, Lens }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum NumField { Iso, Aperture, Shutter, Focal, Rating, Width, Height, Megabytes }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Trait { Favorite, Edited, Hidden, Photo, Video, Live, Screenshot, Selfie, Raw, Gps, InAlbum, Flash }

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Rule {
    Text(TextField, TextOp, String),
    Num(NumField, NumOp, f64, f64),
    /// From and to on the local clock, the end included; true is "is in", false "is not in"
    Date(i64, i64, bool),
    LastDays(u32),
    Album(Id, bool),
    Is(Trait, bool),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Folders that make up the library; empty is the Pictures folder
    pub folders: Vec<PathBuf>,
    pub copy_on_import: bool,
    pub autoplay: bool,
    pub show_ratings: bool,
    pub show_titles: bool,
    pub show_hidden_album: bool,
    pub lock_hidden: bool,
    pub memories: bool,
    pub holidays: bool,
    pub include_location: bool,
    /// Square cells instead of whole pictures
    pub square: bool,
    /// Step of the grid, see layout.rs
    pub zoom: u8,
    /// Names of the sidebar rows under Pinned
    pub pinned: Vec<String>,
}
impl Default for Settings {
    fn default() -> Self {
        Settings {
            folders: vec![], copy_on_import: true, autoplay: true, show_ratings: false, show_titles: false,
            show_hidden_album: false, lock_hidden: true, memories: true, holidays: true, include_location: true,
            square: false, zoom: crate::layout::DEFAULT_ZOOM,
            pinned: ["Favorites", "Recently Saved", "Map", "Videos", "Screenshots", "People & Pets", "Recently Deleted"]
                .map(String::from).to_vec(),
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct State {
    pub version: u32,
    pub next: Id,
    pub items: Vec<Item>,
    pub albums: Vec<Album>,
    pub settings: Settings,
    pub slideshows: Vec<crate::slideshow::Show>,
    /// Memories the user asked to see less of
    pub muted: BTreeSet<String>,
}
