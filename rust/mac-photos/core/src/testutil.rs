//! Made-up pictures for the tests; nobody's own photo is ever used
use image::{codecs::jpeg::JpegEncoder, Rgb, RgbImage};
use std::path::{Path, PathBuf};

pub struct ExifSpec { pub le: bool, pub date: &'static str, pub gps: Option<(f64, f64)>, pub orientation: u16, pub lens: &'static str }
impl Default for ExifSpec {
    fn default() -> Self {
        ExifSpec { le: true, date: "2026:01:02 03:04:05", gps: None, orientation: 1, lens: "Lab back camera 6.8mm f/1.78" }
    }
}

pub fn exif_block(s: &ExifSpec) -> Vec<u8> {
    let w16 = |v: u16| if s.le { v.to_le_bytes() } else { v.to_be_bytes() };
    let w32 = |v: u32| if s.le { v.to_le_bytes() } else { v.to_be_bytes() };
    let text = |t: &str| { let mut v = t.as_bytes().to_vec(); v.push(0); v };
    let rat = |l: &[(i32, i32)]| l.iter().flat_map(|(a, b)| [w32(*a as u32), w32(*b as u32)].concat()).collect::<Vec<u8>>();
    let short = |v: u16| w16(v).to_vec();
    let long = |v: u32| w32(v).to_vec();
    type E = (u16, u16, u32, Vec<u8>);
    let dir = |at: usize, v: Vec<E>| -> Vec<u8> {
        let mut head = w16(v.len() as u16).to_vec();
        let mut data: Vec<u8> = vec![];
        let base = at + 2 + v.len() * 12 + 4;
        for (tag, kind, n, b) in v {
            head.extend(w16(tag)); head.extend(w16(kind)); head.extend(w32(n));
            if b.len() <= 4 { let mut b = b; b.resize(4, 0); head.extend(b); }
            else { head.extend(w32((base + data.len()) as u32)); data.extend(&b); if data.len() % 2 == 1 { data.push(0); } }
        }
        head.extend([0; 4]); head.extend(data); head
    };
    let t = |tag, s: &str| -> E { let b = text(s); (tag, 2, b.len() as u32, b) };
    let main = |exif: u32, gps: u32| {
        let mut v = vec![t(0x10f, "Lab"), t(0x110, "Lab One"), (0x112, 3, 1, short(s.orientation)), (0x8769, 4, 1, long(exif))];
        if gps != 0 { v.push((0x8825, 4, 1, long(gps))); }
        dir(8, v)
    };
    let has = s.gps.is_some() as u32;
    let exif_at = 8 + main(1, has).len();
    let exif = dir(exif_at, vec![
        (0x829a, 5, 1, rat(&[(1, 60)])), (0x829d, 5, 1, rat(&[(178, 100)])), (0x8827, 3, 1, short(100)),
        t(0x9003, s.date), (0x9204, 10, 1, rat(&[(-8, 10)])), (0xa405, 3, 1, short(24)), t(0xa434, s.lens),
    ]);
    let gps_at = exif_at + exif.len();
    let mut out = if s.le { b"II*\0".to_vec() } else { b"MM\0*".to_vec() };
    out.extend(w32(8));
    out.extend(main(exif_at as u32, if has == 1 { gps_at as u32 } else { 0 }));
    out.extend(exif);
    if let Some((a, o)) = s.gps {
        let dms = |v: f64| { let v = v.abs(); rat(&[(v as i32, 1), ((v.fract() * 60.) as i32, 1), (((v * 60.).fract() * 6000.).round() as i32, 100)]) };
        out.extend(dir(gps_at, vec![t(1, if a < 0. { "S" } else { "N" }), (2, 5, 3, dms(a)), t(3, if o < 0. { "W" } else { "E" }), (4, 5, 3, dms(o))]));
    }
    out
}

/// A picture with soft shapes that differ with the seed
pub fn picture(w: u32, h: u32, seed: u32) -> RgbImage {
    let s = seed as f32 * 1.7 + 1.;
    RgbImage::from_fn(w, h, |x, y| {
        let (u, v) = (x as f32 / w as f32, y as f32 / h as f32);
        let f = |k: f32| ((((u * (3. + (s * k).sin() * 2.) + v * (2. + (s + k).cos() * 3.) + s * k).sin() * 0.5 + 0.5) * 200.) + 28.) as u8;
        Rgb([f(1.), f(2.3), f(3.1)])
    })
}
pub fn jpeg(img: &RgbImage) -> Vec<u8> {
    let mut v = vec![];
    JpegEncoder::new_with_quality(&mut v, 92).encode_image(img).unwrap();
    v
}
pub fn add_exif(j: &[u8], s: &ExifSpec) -> Vec<u8> {
    let b = exif_block(s);
    let mut v = vec![0xff, 0xd8, 0xff, 0xe1];
    v.extend(((b.len() + 8) as u16).to_be_bytes());
    v.extend(b"Exif\0\0"); v.extend(b); v.extend(&j[2..]);
    v
}
pub fn jpeg_with_exif(w: u32, h: u32, s: &ExifSpec) -> Vec<u8> { add_exif(&jpeg(&picture(w, h, 1)), s) }

pub fn put(dir: &Path, name: &str, data: &[u8]) -> PathBuf {
    let p = dir.join(name);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(&p, data).unwrap();
    p
}
