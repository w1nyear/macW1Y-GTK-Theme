// SPDX-License-Identifier: GPL-3.0-or-later
//! Photos without a toolkit: the library, metadata, edits and everything the views need to know.
//! Originals are never written to. What the user changes lives in library.json, and a file leaves
//! its folder only through the trash of the desktop.
pub mod albums;
pub mod date;
pub mod dup;
pub mod edit;
pub mod exif;
pub mod export;
pub mod group;
pub mod i18n;
pub mod import;
pub mod layout;
pub mod library;
pub mod media;
pub mod memories;
pub mod model;
pub mod scan;
pub mod search;
pub mod slideshow;
pub mod thumbs;
pub mod trash;
pub mod view;

#[cfg(test)]
mod testutil;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug)]
pub enum Error {
    Io(std::io::Error),
    Image(image::ImageError),
    Json(serde_json::Error),
    Other(String),
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Error::Io(e) => e.fmt(f),
            Error::Image(e) => e.fmt(f),
            Error::Json(e) => e.fmt(f),
            Error::Other(s) => f.write_str(s),
        }
    }
}
impl std::error::Error for Error {}
impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self { Error::Io(e) }
}
impl From<image::ImageError> for Error {
    fn from(e: image::ImageError) -> Self { Error::Image(e) }
}
impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self { Error::Json(e) }
}
