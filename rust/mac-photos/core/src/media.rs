//! Opening pictures and frames of videos, with the camera's orientation applied
use crate::model::{Item, Kind, Meta};
use crate::{exif, Error, Result};
use image::{metadata::Orientation, DynamicImage, ImageDecoder, ImageReader};
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};

const PHOTO: &[&str] = &["jpg", "jpeg", "jpe", "png", "webp", "gif", "bmp"];
/// Through ffmpeg, or through the loaders of the desktop in the window itself
const OTHER: &[&str] = &["heic", "heif", "avif", "tif", "tiff", "jxl"];
const RAW: &[&str] = &["dng", "cr2", "cr3", "nef", "arw", "raf", "orf", "rw2", "pef", "srw"];
const VIDEO: &[&str] = &["mp4", "mov", "m4v", "mkv", "webm", "avi", "mpg", "mpeg", "3gp", "mts", "m2ts"];

pub fn ext(p: &Path) -> String { p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default() }
pub fn is_raw(p: &Path) -> bool { RAW.contains(&ext(p).as_str()) }
pub fn kind(p: &Path) -> Option<Kind> {
    let e = ext(p);
    let e = e.as_str();
    if PHOTO.contains(&e) || OTHER.contains(&e) || RAW.contains(&e) { Some(Kind::Photo) }
    else if VIDEO.contains(&e) { Some(Kind::Video) }
    else { None }
}

/// Runs a helper with a time limit, so that a broken file cannot hold a thread for ever
fn run(cmd: &mut Command, secs: u64) -> Result<Vec<u8>> {
    let mut c = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
    let mut out = c.stdout.take().unwrap();
    let t = std::thread::spawn(move || { let mut v = vec![]; out.read_to_end(&mut v).map(|_| v) });
    let end = std::time::Instant::now() + std::time::Duration::from_secs(secs);
    let ok = loop {
        if let Some(s) = c.try_wait()? { break s.success(); }
        if std::time::Instant::now() > end { let _ = c.kill(); let _ = c.wait(); break false; }
        std::thread::sleep(std::time::Duration::from_millis(5));
    };
    let v = t.join().map_err(|_| Error::Other("reader".into()))??;
    if ok && !v.is_empty() { Ok(v) } else { Err(Error::Other("cannot be decoded".into())) }
}
fn url(p: &Path) -> std::ffi::OsString { let mut s = std::ffi::OsString::from("file:"); s.push(p); s }

/// One frame, as a PNG in memory
pub fn frame(p: &Path, at: f64) -> Result<DynamicImage> {
    let mut c = Command::new("ffmpeg");
    c.args(["-v", "error", "-nostdin"]);
    if at > 0. { c.arg("-ss").arg(format!("{at:.3}")); }
    c.arg("-i").arg(url(p)).args(["-frames:v", "1", "-an", "-f", "image2pipe", "-c:v", "png", "-"]);
    Ok(image::load_from_memory(&run(&mut c, 20)?)?)
}

pub struct Picture { pub image: DynamicImage, pub icc: Option<Vec<u8>> }

pub fn open(p: &Path) -> Result<Picture> {
    if PHOTO.contains(&ext(p).as_str()) {
        // The content decides, a wrong extension does not matter
        let mut d = ImageReader::open(p)?.with_guessed_format()?.into_decoder()?;
        let o = d.orientation().unwrap_or(Orientation::NoTransforms);
        let icc = d.icc_profile().ok().flatten();
        let mut image = DynamicImage::from_decoder(d)?;
        image.apply_orientation(o);
        return Ok(Picture { image, icc });
    }
    Ok(Picture { image: frame(p, 0.)?, icc: None })
}

pub fn open_item(i: &Item) -> Result<Picture> {
    match i.kind {
        Kind::Photo => open(&i.path),
        Kind::Video => Ok(Picture { image: frame(&i.path, i.meta.duration.map_or(0., |d| (d * 0.1).min(1.)))?, icc: None }),
    }
}

pub fn read_meta(p: &Path, kind: Kind) -> Meta {
    let mut m = Meta { orientation: 1, ..Default::default() };
    match kind {
        Kind::Photo => {
            let mut head = vec![];
            if let Ok(f) = std::fs::File::open(p) { let _ = f.take(2 << 20).read_to_end(&mut head); }
            if let Ok(Ok(s)) = ImageReader::open(p).and_then(|r| r.with_guessed_format()).map(|r| r.into_dimensions()) {
                (m.width, m.height) = s;
            }
            if let Some(b) = exif::find(&head) { exif::tiff(b, &mut m); }
            if m.width == 0 { probe(p, &mut m); m.duration = None; }
        }
        Kind::Video => probe(p, &mut m),
    }
    m
}

fn probe(p: &Path, m: &mut Meta) {
    let mut c = Command::new("ffprobe");
    c.args(["-v", "error", "-of", "json", "-show_entries",
        "stream=width,height:stream_side_data=rotation:format=duration:format_tags", "-select_streams", "v:0"]).arg(url(p));
    if let Ok(v) = run(&mut c, 10) { if let Ok(j) = serde_json::from_slice(&v) { probe_json(&j, m); } }
}

pub fn probe_json(j: &serde_json::Value, m: &mut Meta) {
    let s = &j["streams"][0];
    let n = |k: &str| s[k].as_u64().unwrap_or(0) as u32;
    (m.width, m.height) = (n("width"), n("height"));
    if let Some(r) = s["side_data_list"].as_array().and_then(|l| l.iter().find_map(|d| d["rotation"].as_i64())) {
        m.orientation = match r.rem_euclid(360) { 90 => 8, 180 => 3, 270 => 6, _ => 1 };
    }
    m.duration = j["format"]["duration"].as_str().and_then(|d| d.parse().ok());
    let Some(tags) = j["format"]["tags"].as_object() else { return };
    let tag = |k: &str| tags.iter().find(|(n, _)| n.eq_ignore_ascii_case(k)).and_then(|(_, v)| v.as_str());
    // Apple writes the local time with its zone; the plain tag is in UTC
    if let Some(t) = tag("com.apple.quicktime.creationdate") { m.taken = crate::date::parse(t); }
    else if let Some(t) = tag("creation_time").and_then(crate::date::parse) { if t > 0 { m.taken = Some(crate::date::utc_to_local(t)); } }
    if let Some(v) = tag("com.apple.quicktime.make") { m.make = v.into(); }
    if let Some(v) = tag("com.apple.quicktime.model") { m.camera = v.into(); }
    if let Some(v) = tag("com.apple.quicktime.location.ISO6709").or_else(|| tag("location")) { m.gps = iso6709(v); }
}

/// "+51.5880-000.0660+012.3/"
fn iso6709(s: &str) -> Option<(f64, f64)> {
    let mut v = vec![];
    let mut cur = String::new();
    for c in s.chars() {
        if c == '+' || c == '-' { if !cur.is_empty() { v.push(std::mem::take(&mut cur)); } cur.push(c); }
        else if c.is_ascii_digit() || c == '.' { cur.push(c); } else { break; }
    }
    v.push(cur);
    let (a, o): (f64, f64) = (v.first()?.parse().ok()?, v.get(1)?.parse().ok()?);
    (a.abs() <= 90. && o.abs() <= 180. && (a, o) != (0., 0.)).then_some((a, o))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::*;
    #[test]
    fn orientation_is_applied() {
        let d = tempfile::tempdir().unwrap();
        let p = put(d.path(), "a.jpg", &jpeg_with_exif(40, 20, &ExifSpec { orientation: 6, ..Default::default() }));
        let i = open(&p).unwrap().image;
        assert_eq!((i.width(), i.height()), (20, 40));
        let m = read_meta(&p, Kind::Photo);
        assert_eq!(((m.width, m.height), m.shown()), ((40, 20), (20, 40)));
    }
    #[test]
    fn reads_what_ffprobe_says() {
        let j = serde_json::json!({"streams": [{"width": 1920, "height": 1080, "side_data_list": [{"rotation": -90}]}],
            "format": {"duration": "12.5", "tags": {"com.apple.quicktime.creationdate": "2026-05-06T07:08:09+0300",
            "creation_time": "2026-05-06T04:08:09.000000Z", "com.apple.quicktime.location.ISO6709": "+50.4500+030.5230+150.0/"}}});
        let mut m = Meta::default();
        probe_json(&j, &mut m);
        assert_eq!((m.shown(), m.duration, m.taken), ((1080, 1920), Some(12.5), crate::date::parse("2026:05:06 07:08:09")));
        assert_eq!(m.gps, Some((50.45, 30.523)));
        assert_eq!(iso6709("rubbish"), None);
    }
    #[test]
    fn video_of_our_own_making() {
        if Command::new("ffmpeg").arg("-version").stdout(Stdio::null()).stderr(Stdio::null()).status().is_err() { return; }
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("-odd name %d.mkv");
        let ok = Command::new("ffmpeg").args(["-v", "error", "-f", "lavfi", "-i", "testsrc=s=64x48:d=1:r=5", "-c:v", "ffv1"]).arg(url(&p))
            .stdin(Stdio::null()).status().unwrap().success();
        assert!(ok);
        let m = read_meta(&p, Kind::Video);
        assert_eq!((m.width, m.height), (64, 48));
        assert!((m.duration.unwrap() - 1.).abs() < 0.3);
        assert_eq!(frame(&p, 0.5).unwrap().width(), 64);
    }
    #[test]
    fn rubbish_is_an_error() {
        let d = tempfile::tempdir().unwrap();
        for n in ["a.jpg", "a.heic", "a.png"] { assert!(open(&put(d.path(), n, b"not a picture")).is_err()); }
    }
}
