//! Small pictures for the grid, kept on disk. The name says which file, which state of it and
//! which edits it was made from, so an old one is never shown.
use crate::library::write_atomic;
use crate::model::Item;
use crate::{edit, media, Result};
use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, DynamicImage, RgbImage};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// Longest side: small cells, large cells on a sharp display, the viewer before the original is read
pub const SIZES: [u32; 3] = [256, 640, 2048];

pub fn size_for(cell: f64, scale: f64) -> u32 {
    let want = (cell * scale).ceil() as u32;
    *SIZES.iter().find(|s| **s >= want).unwrap_or(&SIZES[2])
}
pub fn path(cache: &Path, i: &Item, size: u32) -> PathBuf {
    use std::os::unix::ffi::OsStrExt;
    let mut h = Sha256::new();
    h.update(i.path.as_os_str().as_bytes());
    h.update(i.size.to_le_bytes());
    h.update(i.mtime.to_le_bytes());
    if i.edited() { h.update(serde_json::to_vec(&i.edits).unwrap_or_default()); }
    let n: String = h.finalize().iter().take(16).map(|b| format!("{b:02x}")).collect();
    cache.join(size.to_string()).join(&n[..2]).join(format!("{n}.jpg"))
}
/// White behind what is transparent; JPEG has no alpha
pub fn flatten(d: &DynamicImage) -> RgbImage {
    if !d.color().has_alpha() { return d.to_rgb8(); }
    let a = d.to_rgba8();
    RgbImage::from_fn(a.width(), a.height(), |x, y| {
        let p = a.get_pixel(x, y).0;
        let f = |c: u8| ((c as u32 * p[3] as u32 + 255 * (255 - p[3] as u32) + 127) / 255) as u8;
        image::Rgb([f(p[0]), f(p[1]), f(p[2])])
    })
}
pub fn fit(d: &DynamicImage, side: u32) -> DynamicImage {
    if d.width().max(d.height()) <= side { return d.clone(); }
    // A rough step first: the fine filter on 48 megapixels is slow and looks the same
    if d.width().max(d.height()) > side * 4 { return d.thumbnail(side * 2, side * 2).resize(side, side, FilterType::CatmullRom); }
    d.resize(side, side, FilterType::CatmullRom)
}
pub fn get(cache: &Path, i: &Item, size: u32) -> Result<PathBuf> {
    let p = path(cache, i, size);
    if p.is_file() { return Ok(p); }
    let pic = media::open_item(i)?;
    // Twice the size is enough to edit on: a crop of less than half is rare
    let small = fit(&pic.image, size * 2);
    let mut rgb = flatten(&small);
    if let Some(e) = i.edits.as_ref().filter(|e| !e.is_identity()) { rgb = edit::render(&rgb, e); }
    let rgb = fit(&DynamicImage::ImageRgb8(rgb), size).to_rgb8();
    let mut v = vec![];
    let mut enc = JpegEncoder::new_with_quality(&mut v, 85);
    if let Some(icc) = pic.icc { use image::ImageEncoder; let _ = enc.set_icc_profile(icc); }
    enc.encode_image(&rgb)?;
    write_atomic(&p, &v)?;
    Ok(p)
}
/// Removes pictures that belong to nothing any more. Touches only names of our own form.
pub fn clean(cache: &Path, items: &[Item]) -> usize {
    let mut gone = 0;
    for s in SIZES {
        let keep: std::collections::HashSet<PathBuf> = items.iter().map(|i| path(cache, i, s)).collect();
        for d in std::fs::read_dir(cache.join(s.to_string())).into_iter().flatten().flatten() {
            for f in std::fs::read_dir(d.path()).into_iter().flatten().flatten() {
                let p = f.path();
                let ours = p.extension().is_some_and(|e| e == "jpg") && p.file_stem().is_some_and(|n| n.len() == 32);
                if ours && !keep.contains(&p) && std::fs::remove_file(&p).is_ok() { gone += 1; }
            }
        }
    }
    gone
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::*;
    #[test]
    fn made_once_and_again_after_an_edit() {
        let d = tempfile::tempdir().unwrap();
        let p = put(d.path(), "a.jpg", &add_exif(&jpeg(&picture(1200, 800, 3)), &ExifSpec { orientation: 6, ..Default::default() }));
        let c = d.path().join("cache");
        let mut i = Item { path: p, size: 1, ..Default::default() };
        let a = get(&c, &i, 256).unwrap();
        let t = image::open(&a).unwrap();
        assert_eq!((t.width(), t.height()), (171, 256));
        let when = a.metadata().unwrap().modified().unwrap();
        assert_eq!(get(&c, &i, 256).unwrap().metadata().unwrap().modified().unwrap(), when);
        i.edits = Some(Default::default());
        assert_eq!(path(&c, &i, 256), a);
        i.edits.as_mut().unwrap().geometry.rotate(true);
        let b = get(&c, &i, 256).unwrap();
        assert_ne!(a, b);
        assert_eq!(image::open(&b).unwrap().width(), 256);
        assert_eq!(clean(&c, std::slice::from_ref(&i)), 1);
        assert!(b.exists() && !a.exists());
        assert_eq!((size_for(177.6, 1.), size_for(177.6, 2.), size_for(9999., 2.)), (256, 640, 2048));
    }
}
