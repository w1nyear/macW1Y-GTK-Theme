//! EXIF out of JPEG, PNG, WebP, TIFF (most raw formats too) and HEIC. Files come from anywhere,
//! so every offset is checked and no loop can run for ever.
use crate::date;
use crate::model::Meta;

struct Tiff<'a> { d: &'a [u8], le: bool }

#[derive(Clone, Copy)]
struct Entry { tag: u16, kind: u16, count: usize, at: usize }

impl<'a> Tiff<'a> {
    fn new(d: &'a [u8]) -> Option<Self> {
        let le = match d.get(..4)? { [b'I', b'I', 42, 0] => true, [b'M', b'M', 0, 42] => false, _ => return None };
        Some(Tiff { d, le })
    }
    fn u16(&self, o: usize) -> Option<u16> {
        let b: [u8; 2] = self.d.get(o..o.checked_add(2)?)?.try_into().ok()?;
        Some(if self.le { u16::from_le_bytes(b) } else { u16::from_be_bytes(b) })
    }
    fn u32(&self, o: usize) -> Option<u32> {
        let b: [u8; 4] = self.d.get(o..o.checked_add(4)?)?.try_into().ok()?;
        Some(if self.le { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) })
    }
    /// Entries of a directory and where the next one is
    fn ifd(&self, o: usize) -> (Vec<Entry>, usize) {
        let n = self.u16(o).unwrap_or(0).min(512) as usize;
        let mut v = Vec::with_capacity(n);
        for i in 0..n {
            let e = o + 2 + i * 12;
            let (Some(tag), Some(kind), Some(count)) = (self.u16(e), self.u16(e + 2), self.u32(e + 4)) else { break };
            let count = count as usize;
            let Some(len) = Self::size(kind).checked_mul(count) else { continue };
            let at = if len <= 4 { e + 8 } else { self.u32(e + 8).unwrap_or(0) as usize };
            if len == 0 || at.checked_add(len).is_none_or(|x| x > self.d.len()) { continue; }
            v.push(Entry { tag, kind, count, at });
        }
        (v, self.u32(o + 2 + n * 12).unwrap_or(0) as usize)
    }
    fn size(kind: u16) -> usize {
        match kind { 1 | 2 | 6 | 7 => 1, 3 | 8 => 2, 4 | 9 | 11 | 13 => 4, 5 | 10 | 12 => 8, _ => 0 }
    }
    fn num(&self, e: &Entry, i: usize) -> Option<f64> {
        if i >= e.count { return None; }
        let o = e.at + i * Self::size(e.kind);
        Some(match e.kind {
            1 | 7 => *self.d.get(o)? as f64,
            3 => self.u16(o)? as f64,
            4 | 13 => self.u32(o)? as f64,
            9 => self.u32(o)? as i32 as f64,
            5 => { let d = self.u32(o + 4)?; if d == 0 { return None; } self.u32(o)? as f64 / d as f64 }
            10 => { let d = self.u32(o + 4)? as i32; if d == 0 { return None; } self.u32(o)? as i32 as f64 / d as f64 }
            _ => return None,
        })
    }
    fn text(&self, e: &Entry) -> String {
        let b = &self.d[e.at..e.at + e.count.min(4096)];
        let b = b.split(|c| *c == 0).next().unwrap_or(&[]);
        String::from_utf8_lossy(b).chars().filter(|c| !c.is_control()).collect::<String>().trim().to_string()
    }
}

/// Reads a TIFF block into `m`. Returns false when it is not one.
pub fn tiff(d: &[u8], m: &mut Meta) -> bool {
    let Some(t) = Tiff::new(d) else { return false };
    let (mut exif, mut gps, mut modified, mut original) = (0, 0, None, None);
    let (main, _) = t.ifd(t.u32(4).unwrap_or(0) as usize);
    for e in &main {
        let n = || t.num(e, 0);
        match e.tag {
            0x100 if m.width == 0 => m.width = n().unwrap_or(0.) as u32,
            0x101 if m.height == 0 => m.height = n().unwrap_or(0.) as u32,
            0x10f => m.make = t.text(e),
            0x110 => m.camera = t.text(e),
            0x112 => m.orientation = n().filter(|v| (1. ..=8.).contains(v)).unwrap_or(1.) as u8,
            0x131 => m.software = t.text(e),
            0x132 => modified = date::parse(&t.text(e)),
            0x8769 => exif = n().unwrap_or(0.) as usize,
            0x8825 => gps = n().unwrap_or(0.) as usize,
            _ => {}
        }
    }
    if exif != 0 {
        for e in &t.ifd(exif).0 {
            let n = || t.num(e, 0).filter(|v| v.is_finite());
            match e.tag {
                0x829a => m.exposure = n().filter(|v| *v > 0.),
                0x829d => m.f_number = n().filter(|v| *v > 0.),
                0x8827 => m.iso = n().map(|v| v as u32).filter(|v| *v > 0),
                0x9003 => original = date::parse(&t.text(e)),
                0x9004 if original.is_none() => original = date::parse(&t.text(e)),
                0x9204 => m.bias = n(),
                0x9209 => m.flash = n().map(|v| v as u32 & 1 == 1),
                0x920a => m.focal = n().filter(|v| *v > 0.),
                0xa405 => m.focal35 = n().map(|v| v as u32).filter(|v| *v > 0),
                0xa434 => m.lens = t.text(e),
                _ => {}
            }
        }
    }
    m.taken = original.or(modified).or(m.taken);
    if gps != 0 {
        let (mut lat, mut lon, mut alt) = ((None, false), (None, false), (None, false));
        for e in &t.ifd(gps).0 {
            let deg = || Some(t.num(e, 0)? + t.num(e, 1).unwrap_or(0.) / 60. + t.num(e, 2).unwrap_or(0.) / 3600.);
            match e.tag {
                1 => lat.1 = t.text(e).starts_with('S'),
                2 => lat.0 = deg(),
                3 => lon.1 = t.text(e).starts_with('W'),
                4 => lon.0 = deg(),
                5 => alt.1 = t.num(e, 0) == Some(1.),
                6 => alt.0 = t.num(e, 0),
                _ => {}
            }
        }
        let sign = |(v, neg): (Option<f64>, bool)| v.map(|v| if neg { -v } else { v });
        m.altitude = sign(alt);
        if let (Some(a), Some(o)) = (sign(lat), sign(lon)) {
            // 0, 0 is what cameras write when they do not know
            if a.abs() <= 90. && o.abs() <= 180. && (a, o) != (0., 0.) { m.gps = Some((a, o)); }
        }
    }
    true
}

/// The TIFF block inside a picture file
pub fn find(d: &[u8]) -> Option<&[u8]> {
    if Tiff::new(d).is_some() { return Some(d); }
    if d.starts_with(&[0xff, 0xd8]) {
        let mut p = 2;
        while p + 4 <= d.len() {
            if d[p] != 0xff { return None; }
            let k = d[p + 1];
            if k == 0xff { p += 1; continue; }
            if k == 0xda || k == 0xd9 { return None; }
            if k == 1 || (0xd0..=0xd7).contains(&k) { p += 2; continue; }
            let len = u16::from_be_bytes([d[p + 2], d[p + 3]]) as usize;
            if len < 2 { return None; }
            let b = d.get(p + 4..p + 2 + len)?;
            if k == 0xe1 && b.starts_with(b"Exif\0\0") { return Some(&b[6..]); }
            p += 2 + len;
        }
        return None;
    }
    if d.starts_with(b"\x89PNG\r\n\x1a\n") {
        let mut p = 8;
        while p + 12 <= d.len() {
            let len = u32::from_be_bytes(d[p..p + 4].try_into().ok()?) as usize;
            if &d[p + 4..p + 8] == b"eXIf" { return d.get(p + 8..(p + 8).checked_add(len)?); }
            p = p.checked_add(len)?.checked_add(12)?;
        }
        return None;
    }
    if d.starts_with(b"RIFF") && d.get(8..12) == Some(b"WEBP") {
        let mut p = 12;
        while p + 8 <= d.len() {
            let len = u32::from_le_bytes(d[p + 4..p + 8].try_into().ok()?) as usize;
            if &d[p..p + 4] == b"EXIF" {
                let b = d.get(p + 8..(p + 8).checked_add(len)?)?;
                return Some(b.strip_prefix(b"Exif\0\0").unwrap_or(b));
            }
            p = p.checked_add(8)?.checked_add(len)?.checked_add(len & 1)?;
        }
        return None;
    }
    if d.get(4..8) == Some(b"ftyp") {
        // HEIC and AVIF keep it as an item that starts with these bytes
        for m in [b"Exif\0\0II*\0", b"Exif\0\0MM\0*"] {
            if let Some(i) = d.windows(m.len()).position(|w| w == m) { return Some(&d[i + 6..]); }
        }
    }
    None
}

/// The block for a copy that was turned upright: orientation 1, without the small picture of before
/// the edits, and without the place when it is not wanted. What goes is overwritten, not only unlinked.
pub fn tidy(d: &[u8], location: bool) -> Vec<u8> {
    let mut out = d.to_vec();
    let Some(t) = Tiff::new(d) else { return vec![] };
    let first = t.u32(4).unwrap_or(0) as usize;
    let (main, next) = t.ifd(first);
    let mut wipe = |a: usize, n: usize| { let e = a.saturating_add(n).min(d.len()); if a < e { out[a..e].fill(0); } };
    let mut orient = None;
    for e in &main {
        if e.tag == 0x112 && e.kind == 3 { orient = Some(e.at); }
        if e.tag == 0x8825 && !location {
            let g = t.num(e, 0).unwrap_or(0.) as usize;
            for x in &t.ifd(g).0 { wipe(x.at, x.count * Tiff::size(x.kind)); }
            wipe(g, 2 + t.u16(g).unwrap_or(0) as usize * 12);
        }
    }
    if next != 0 {
        let one = t.ifd(next).0;
        let v = |tag| one.iter().find(|e| e.tag == tag).and_then(|e| t.num(e, 0)).unwrap_or(0.) as usize;
        wipe(v(0x201), v(0x202));
        wipe(first + 2 + t.u16(first).unwrap_or(0) as usize * 12, 4);
    }
    if let Some(o) = orient { out[o..o + 2].copy_from_slice(&if t.le { 1u16.to_le_bytes() } else { 1u16.to_be_bytes() }); }
    out
}

/// A JPEG without the blocks that says who, where and when
pub fn strip_jpeg(d: &[u8]) -> Vec<u8> {
    if !d.starts_with(&[0xff, 0xd8]) { return d.to_vec(); }
    let (mut out, mut p) = (vec![0xff, 0xd8], 2);
    while p + 4 <= d.len() && d[p] == 0xff && d[p + 1] != 0xda {
        let len = u16::from_be_bytes([d[p + 2], d[p + 3]]) as usize;
        let end = (p + 2 + len.max(2)).min(d.len());
        // APP1 is EXIF and XMP, APP13 is IPTC
        if !matches!(d[p + 1], 0xe1 | 0xed) { out.extend_from_slice(&d[p..end]); }
        p = end;
    }
    out.extend_from_slice(&d[p.min(d.len())..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{exif_block, jpeg_with_exif, ExifSpec};

    #[test]
    fn reads_everything_in_both_byte_orders() {
        for le in [true, false] {
            let s = ExifSpec { le, date: "2026:07:11 12:42:00", gps: Some((51.588, -0.066)), orientation: 6, ..Default::default() };
            let mut m = Meta::default();
            assert!(tiff(&exif_block(&s), &mut m));
            assert_eq!(m.taken, date::parse("2026:07:11 12:42:00"));
            assert_eq!((m.make.as_str(), m.camera.as_str(), m.lens.as_str()), ("Lab", "Lab One", "Lab back camera 6.8mm f/1.78"));
            assert_eq!((m.iso, m.orientation, m.focal35), (Some(100), 6, Some(24)));
            assert!((m.exposure.unwrap() - 1. / 60.).abs() < 1e-9 && (m.f_number.unwrap() - 1.78).abs() < 1e-9);
            assert!((m.bias.unwrap() + 0.8).abs() < 1e-9);
            let (a, o) = m.gps.unwrap();
            assert!((a - 51.588).abs() < 1e-3 && (o + 0.066).abs() < 1e-3, "{a} {o}");
        }
    }
    #[test]
    fn finds_the_block_in_every_container() {
        let s = ExifSpec::default();
        let b = exif_block(&s);
        let j = jpeg_with_exif(8, 6, &s);
        assert_eq!(find(&j).unwrap(), &b[..]);
        assert!(find(&strip_jpeg(&j)).is_none());
        assert!(image::load_from_memory(&strip_jpeg(&j)).is_ok());
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.extend(((b.len()) as u32).to_be_bytes());
        png.extend(b"eXIf"); png.extend(&b); png.extend([0; 4]);
        assert_eq!(find(&png).unwrap(), &b[..]);
        let mut w = b"RIFF\0\0\0\0WEBPEXIF".to_vec();
        w.extend((b.len() as u32).to_le_bytes()); w.extend(&b);
        assert_eq!(find(&w).unwrap(), &b[..]);
        let mut h = b"\0\0\0\x18ftypheic\0\0\0\0mif1heic....".to_vec();
        h.extend(b"Exif\0\0"); h.extend(&b);
        assert!(find(&h).unwrap().starts_with(&b));
    }
    #[test]
    fn broken_files_never_panic() {
        let good = jpeg_with_exif(8, 6, &ExifSpec::default());
        let block = exif_block(&ExifSpec::default());
        for cut in 0..block.len() { tiff(&block[..cut], &mut Meta::default()); }
        for cut in 0..good.len() { if let Some(b) = find(&good[..cut]) { tiff(b, &mut Meta::default()); tidy(b, false); } strip_jpeg(&good[..cut]); }
        let mut seed = 7u32;
        for _ in 0..20000 {
            let mut b = block.clone();
            for _ in 0..4 {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                let i = (seed >> 8) as usize % b.len();
                b[i] = seed as u8;
            }
            tiff(&b, &mut Meta::default());
            tidy(&b, false);
        }
    }
}
