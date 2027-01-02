//! Export: a picture with its edits, or the original with a note beside it
use crate::edit;
use crate::import::copy_new;
use crate::library::Library;
use crate::model::*;
use crate::{date, exif, media, thumbs, Error, Result};
use image::{codecs::jpeg::JpegEncoder, codecs::png::PngEncoder, DynamicImage, ImageEncoder, RgbImage};
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format { Jpeg, Png, Tiff }
#[derive(Clone, Debug, PartialEq)]
pub enum Naming { Title, FileName, Sequence(String) }
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Folders { None, Day, Month }
#[derive(Clone, Debug)]
pub struct Options { pub format: Format, pub quality: u8, pub longest: Option<u32>, pub naming: Naming, pub folders: Folders, pub location: bool, pub info: bool }
impl Default for Options {
    fn default() -> Self { Options { format: Format::Jpeg, quality: 90, longest: None, naming: Naming::FileName, folders: Folders::None, location: true, info: true } }
}

/// The finished picture in full size
pub fn finished(i: &Item) -> Result<(RgbImage, Option<Vec<u8>>)> {
    let p = media::open_item(i)?;
    let rgb = thumbs::flatten(&p.image);
    Ok((match i.edits.as_ref().filter(|e| !e.is_identity()) { Some(e) => edit::render(&rgb, e), None => rgb }, p.icc))
}

fn clean_name(s: &str) -> String {
    let s: String = s.chars().map(|c| if c == '/' || c.is_control() { '-' } else { c }).collect();
    let s = s.trim().trim_start_matches('.').chars().take(80).collect::<String>();
    if s.is_empty() { "Photo".into() } else { s }
}
pub fn encode(img: &RgbImage, icc: Option<Vec<u8>>, exif: Option<&[u8]>, o: &Options) -> Result<Vec<u8>> {
    let mut v = vec![];
    match o.format {
        Format::Jpeg => {
            let mut e = JpegEncoder::new_with_quality(&mut v, o.quality.clamp(1, 100));
            if let Some(i) = icc { let _ = e.set_icc_profile(i); }
            e.encode_image(img)?;
            if let Some(b) = exif.filter(|b| b.len() < 65000) {
                let mut a = vec![0xff, 0xe1];
                a.extend(((b.len() + 8) as u16).to_be_bytes());
                a.extend(b"Exif\0\0");
                a.extend(b);
                v.splice(2..2, a);
            }
        }
        Format::Png => {
            let mut e = PngEncoder::new(&mut v);
            if let Some(i) = icc { let _ = e.set_icc_profile(i); }
            e.write_image(img, img.width(), img.height(), image::ExtendedColorType::Rgb8)?;
        }
        Format::Tiff => v = tiff(img, icc.as_deref())?,
    }
    Ok(v)
}
/// Plain TIFF, one strip, not compressed
fn tiff(img: &RgbImage, icc: Option<&[u8]>) -> Result<Vec<u8>> {
    let big = || Error::Other("too large for TIFF".into());
    let data = img.as_raw();
    let n = u32::try_from(data.len()).map_err(|_| big())?;
    let pad = n & 1;
    let dir = n.checked_add(8 + pad).ok_or_else(big)?;
    let count = 11 + icc.is_some() as u16;
    let extra = dir.checked_add(2 + count as u32 * 12 + 4).ok_or_else(big)?;
    let mut v = Vec::with_capacity(data.len() + 400);
    v.extend(b"II*\0");
    v.extend(dir.to_le_bytes());
    v.extend(data);
    v.extend(&[0][..pad as usize]);
    v.extend(count.to_le_bytes());
    // 0: three times 8 bits; 6: 72 dpi
    let mut e = |tag: u16, kind: u16, n: u32, val: u32| { v.extend(tag.to_le_bytes()); v.extend(kind.to_le_bytes()); v.extend(n.to_le_bytes()); v.extend(val.to_le_bytes()); };
    e(256, 4, 1, img.width()); e(257, 4, 1, img.height()); e(258, 3, 3, extra); e(259, 3, 1, 1); e(262, 3, 1, 2); e(273, 4, 1, 8);
    e(277, 3, 1, 3); e(278, 4, 1, img.height()); e(279, 4, 1, n); e(282, 5, 1, extra + 6); e(283, 5, 1, extra + 6);
    if let Some(i) = icc { e(34675, 7, i.len() as u32, extra + 14); }
    v.extend([0; 4]);
    for _ in 0..3 { v.extend(8u16.to_le_bytes()); }
    v.extend(72u32.to_le_bytes()); v.extend(1u32.to_le_bytes());
    if let Some(i) = icc { v.extend(i); }
    Ok(v)
}
fn place(i: &Item, dir: &Path, f: Folders) -> PathBuf {
    let c = date::civil(i.when());
    match f { Folders::None => dir.into(), Folders::Day => dir.join(format!("{:04}-{:02}-{:02}", c.y, c.m, c.d)), Folders::Month => dir.join(format!("{:04}-{:02}", c.y, c.m)) }
}
fn write_new(dir: &Path, stem: &str, ext: &str, data: &[u8]) -> Result<PathBuf> {
    use std::io::Write;
    std::fs::create_dir_all(dir)?;
    for n in 1..100000 {
        let p = dir.join(if n == 1 { format!("{stem}.{ext}") } else { format!("{stem} {n}.{ext}") });
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&p) {
            Ok(mut f) => { if let Err(e) = f.write_all(data) { let _ = std::fs::remove_file(&p); return Err(e.into()); } return Ok(p); }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.into()),
        }
    }
    Err(Error::Other("no free name".into()))
}

/// Writes one item; `n` counts from 1 for names in sequence. Videos are copied as they are.
pub fn write(i: &Item, dir: &Path, n: usize, o: &Options) -> Result<PathBuf> {
    let dir = place(i, dir, o.folders);
    if i.kind == Kind::Video { return copy_new(&i.path, &dir); }
    let (mut img, icc) = finished(i)?;
    if let Some(s) = o.longest.filter(|s| *s > 0) { img = thumbs::fit(&DynamicImage::ImageRgb8(img), s).to_rgb8(); }
    let block = if o.info { std::fs::read(&i.path).ok().and_then(|d| exif::find(&d).map(|b| exif::tidy(b, o.location))) } else { None };
    let data = encode(&img, icc, block.as_deref(), o)?;
    let stem = match &o.naming {
        Naming::Title => clean_name(&i.name()),
        Naming::FileName => clean_name(&i.path.file_stem().unwrap_or_default().to_string_lossy()),
        Naming::Sequence(p) => clean_name(&format!("{p}{n}")),
    };
    write_new(&dir, &stem, match o.format { Format::Jpeg => "jpg", Format::Png => "png", Format::Tiff => "tif" }, &data)
}

fn esc(s: &str) -> String { s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;") }
/// Title, caption, keywords, rating, date and place for other programs
pub fn xmp(i: &Item, location: bool) -> String {
    let mut a = format!(" xmp:Rating=\"{}\"", i.rating);
    let c = date::civil(i.when());
    a += &format!(" photoshop:DateCreated=\"{:04}-{:02}-{:02}T{:02}:{:02}:{:02}\"", c.y, c.m, c.d, c.h, c.min, c.s);
    if let Some((la, lo)) = i.meta.gps.filter(|_| location) {
        let f = |v: f64, p: char, n: char| format!("{},{:.6}{}", v.abs() as u32, v.abs().fract() * 60., if v < 0. { n } else { p });
        a += &format!(" exif:GPSLatitude=\"{}\" exif:GPSLongitude=\"{}\"", f(la, 'N', 'S'), f(lo, 'E', 'W'));
    }
    let alt = |t: &str, v: &str| if v.is_empty() { String::new() } else { format!("<dc:{t}><rdf:Alt><rdf:li xml:lang=\"x-default\">{}</rdf:li></rdf:Alt></dc:{t}>", esc(v)) };
    let keys: String = i.keywords.iter().map(|k| format!("<rdf:li>{}</rdf:li>", esc(k))).collect();
    let keys = if keys.is_empty() { keys } else { format!("<dc:subject><rdf:Bag>{keys}</rdf:Bag></dc:subject>") };
    format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"><rdf:Description rdf:about=\"\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\" xmlns:photoshop=\"http://ns.adobe.com/photoshop/1.0/\" xmlns:exif=\"http://ns.adobe.com/exif/1.0/\"{a}>{}{}{keys}</rdf:Description></rdf:RDF></x:xmpmeta>\n",
        alt("title", &i.title), alt("description", &i.caption))
}
pub fn original(i: &Item, dir: &Path, folders: Folders, sidecar: bool, location: bool) -> Result<PathBuf> {
    let p = copy_new(&i.path, &place(i, dir, folders))?;
    if let Some(m) = &i.live { copy_new(m, p.parent().unwrap())?; }
    if sidecar { write_new(p.parent().unwrap(), &p.file_stem().unwrap_or_default().to_string_lossy(), "xmp", xmp(i, location).as_bytes())?; }
    Ok(p)
}
/// "Save as Photo" of a video: a new picture beside it, taken into the library
pub fn save_frame(lib: &mut Library, id: Id, at: f64) -> Result<Id> {
    let i = lib.get(id).filter(|i| i.kind == Kind::Video).cloned().ok_or_else(|| Error::Other("not a video".into()))?;
    let data = encode(&media::frame(&i.path, at)?.to_rgb8(), None, None, &Options { quality: 95, ..Default::default() })?;
    let p = write_new(i.path.parent().unwrap(), &i.path.file_stem().unwrap_or_default().to_string_lossy(), "jpg", &data)?;
    let print = crate::scan::fingerprint(&p)?;
    let mut meta = media::read_meta(&p, Kind::Photo);
    (meta.taken, meta.gps, meta.camera, meta.make) = (Some(i.when() + at as i64), i.meta.gps, i.meta.camera, i.meta.make);
    use std::os::unix::fs::MetadataExt;
    let m = p.metadata()?;
    Ok(lib.push(Item { path: p, size: m.len(), mtime: m.mtime() * 1_000_000_000 + m.mtime_nsec(), added: date::now_utc(), print, meta, ..Default::default() }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::*;
    fn item(d: &Path, gps: bool) -> Item {
        let s = ExifSpec { gps: gps.then_some((50.45, 30.52)), orientation: 6, ..Default::default() };
        let p = put(d, "IMG_9.jpg", &add_exif(&jpeg(&picture(120, 80, 3)), &s));
        let meta = media::read_meta(&p, Kind::Photo);
        Item { path: p, title: "Кот / пёс".into(), meta, ..Default::default() }
    }
    #[test]
    fn upright_with_its_information() {
        let d = tempfile::tempdir().unwrap();
        let i = item(d.path(), true);
        let out = d.path().join("out");
        let a = write(&i, &out, 1, &Options::default()).unwrap();
        let b = write(&i, &out, 1, &Options::default()).unwrap();
        assert_eq!((a.file_name().unwrap(), b.file_name().unwrap()), ("IMG_9.jpg".as_ref(), "IMG_9 2.jpg".as_ref()));
        let m = media::read_meta(&a, Kind::Photo);
        assert_eq!((m.width, m.height, m.orientation), (80, 120, 1));
        assert!(m.gps.is_some() && m.camera == "Lab One" && m.taken == i.meta.taken);
    }
    #[test]
    fn no_place_when_not_wanted() {
        let d = tempfile::tempdir().unwrap();
        let i = item(d.path(), true);
        let p = write(&i, d.path(), 1, &Options { location: false, ..Default::default() }).unwrap();
        let m = media::read_meta(&p, Kind::Photo);
        assert!(m.gps.is_none() && m.iso == Some(100));
        // Not a trace: the degrees and minutes as they were written
        let raw = std::fs::read(&p).unwrap();
        for deg in [50u32, 30] { let n = [deg.to_le_bytes(), 1u32.to_le_bytes()].concat(); assert!(!raw[..600].windows(8).any(|w| w == n)); }
        assert!(!xmp(&i, false).contains("GPS") && xmp(&i, true).contains("exif:GPSLatitude=\"50,27.000000N\""));
    }
    #[test]
    fn names_sizes_and_formats() {
        let d = tempfile::tempdir().unwrap();
        let mut i = item(d.path(), false);
        i.edits = Some(edit::Edits { geometry: edit::Geometry { crop: edit::Rect { x: 0., y: 0., w: 1., h: 0.5 }, ..Default::default() }, ..Default::default() });
        let o = Options { format: Format::Png, longest: Some(40), naming: Naming::Title, folders: Folders::Day, ..Default::default() };
        let p = write(&i, d.path(), 1, &o).unwrap();
        assert!(p.ends_with("2026-01-02/Кот - пёс.png"), "{p:?}");
        let s = image::open(&p).unwrap();
        assert_eq!((s.width(), s.height()), (40, 30));
        let p = write(&i, d.path(), 7, &Options { format: Format::Tiff, naming: Naming::Sequence("Лето ".into()), ..Default::default() }).unwrap();
        assert!(p.ends_with("Лето 7.tif"));
        let mut m = Meta::default();
        assert!(exif::tiff(&std::fs::read(&p).unwrap(), &mut m));
        assert_eq!((m.width, m.height), (80, 60));
        // Another program reads it the same
        if std::process::Command::new("ffmpeg").arg("-version").output().is_ok() {
            assert_eq!(media::open(&p).unwrap().image.to_rgb8(), finished(&i).unwrap().0);
        }
        let p = original(&i, &d.path().join("o"), Folders::None, true, true).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), std::fs::read(&i.path).unwrap());
        assert!(std::fs::read_to_string(p.with_extension("xmp")).unwrap().contains("Кот / пёс"));
        assert_eq!(clean_name("../../etc"), "-..-etc");
    }
}
