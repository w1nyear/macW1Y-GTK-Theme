//! Edits that never touch the original: what the panel sets, and the picture made from it.
//! Sliders run from -1 to 1 (0 is nothing) unless said otherwise. Places are fractions of the
//! picture, so the same edits draw a thumbnail and the full size alike.
use image::{Rgb, RgbImage};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Light { pub off: bool, pub brilliance: f32, pub exposure: f32, pub highlights: f32, pub shadows: f32, pub brightness: f32, pub contrast: f32, pub black_point: f32 }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Color { pub off: bool, pub saturation: f32, pub vibrance: f32, pub cast: f32 }
/// `intensity` 0-1: how grey
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Mono { pub off: bool, pub intensity: f32, pub neutrals: f32, pub tone: f32, pub grain: f32 }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Balance { pub off: bool, pub temperature: f32, pub tint: f32 }
/// Where on the input black, shadows, midtones, highlights and white are; RGB, red, green, blue
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Levels { pub off: bool, pub at: [[f32; 5]; 4] }
impl Default for Levels { fn default() -> Self { Levels { off: false, at: [[0., 0.25, 0.5, 0.75, 1.]; 4] } } }
/// Points of the curves, RGB, red, green, blue; none is a straight line
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Curves { pub off: bool, pub points: [Vec<(f32, f32)>; 4] }
/// Around one colour. `range` 0-2, 1 as it comes
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Well { pub center: f32, pub hue: f32, pub saturation: f32, pub luminance: f32, pub range: f32 }
impl Default for Well { fn default() -> Self { Well { center: 0., hue: 0., saturation: 0., luminance: 0., range: 1. } } }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Selective { pub off: bool, pub wells: [Well; 6] }
impl Default for Selective {
    fn default() -> Self { Selective { off: false, wells: [0., 60., 120., 180., 240., 300.].map(|center| Well { center, ..Default::default() }) } }
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Sharpen { pub off: bool, pub intensity: f32, pub edges: f32, pub falloff: f32 }
impl Default for Sharpen { fn default() -> Self { Sharpen { off: false, intensity: 0., edges: 0.22, falloff: 0.69 } } }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Vignette { pub off: bool, pub strength: f32, pub radius: f32, pub falloff: f32 }
impl Default for Vignette { fn default() -> Self { Vignette { off: false, strength: 0., radius: 0.5, falloff: 0.5 } } }

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Look { Vivid, VividWarm, VividCool, Dramatic, DramaticWarm, DramaticCool, Mono, Silvertone, Noir }
impl Look {
    pub const ALL: [Look; 9] = [Look::Vivid, Look::VividWarm, Look::VividCool, Look::Dramatic, Look::DramaticWarm, Look::DramaticCool, Look::Mono, Look::Silvertone, Look::Noir];
    pub fn name(self) -> &'static str {
        ["Vivid", "Vivid Warm", "Vivid Cool", "Dramatic", "Dramatic Warm", "Dramatic Cool", "Mono", "Silvertone", "Noir"][self as usize]
    }
}

/// Circle on the original. `r` is a part of the longer side
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Spot { pub x: f32, pub y: f32, pub r: f32, pub red_eye: bool }

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Rect { pub x: f32, pub y: f32, pub w: f32, pub h: f32 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Geometry {
    /// Quarter turns clockwise, then the mirrors
    pub quarters: u8,
    pub flip_h: bool,
    pub flip_v: bool,
    /// Degrees, -45 to 45
    pub straighten: f32,
    pub vertical: f32,
    pub horizontal: f32,
    /// What is kept of the straightened picture
    pub crop: Rect,
}
impl Default for Geometry {
    fn default() -> Self {
        Geometry { quarters: 0, flip_h: false, flip_v: false, straighten: 0., vertical: 0., horizontal: 0., crop: Rect { x: 0., y: 0., w: 1., h: 1. } }
    }
}
impl Geometry {
    /// Turns what is seen, mirrored or cropped as it may be
    pub fn rotate(&mut self, clockwise: bool) {
        let c = self.crop;
        self.crop = if clockwise { Rect { x: 1. - c.y - c.h, y: c.x, w: c.h, h: c.w } } else { Rect { x: c.y, y: 1. - c.x - c.w, w: c.h, h: c.w } };
        // One mirror reverses the sense of the turn below it
        let cw = clockwise != (self.flip_h != self.flip_v);
        self.quarters = (self.quarters + if cw { 1 } else { 3 }) % 4;
        let (v, h) = (self.vertical, self.horizontal);
        (self.vertical, self.horizontal) = if clockwise { (h, -v) } else { (-h, v) };
    }
    pub fn flip(&mut self, vertical: bool) {
        if vertical { self.flip_v = !self.flip_v; self.crop.y = 1. - self.crop.y - self.crop.h; self.vertical = -self.vertical; }
        else { self.flip_h = !self.flip_h; self.crop.x = 1. - self.crop.x - self.crop.w; self.horizontal = -self.horizontal; }
        self.straighten = -self.straighten;
    }
    /// Size before the crop
    pub fn frame(&self, w: u32, h: u32) -> (u32, u32) { if self.quarters % 2 == 1 { (h, w) } else { (w, h) } }
    pub fn size(&self, w: u32, h: u32) -> (u32, u32) {
        let (w, h) = self.frame(w, h);
        (((w as f32 * self.crop.w).round() as u32).clamp(1, w), ((h as f32 * self.crop.h).round() as u32).clamp(1, h))
    }
    /// The largest crop of a shape (width by height) inside the one there is, about its middle
    pub fn crop_to(&mut self, ratio: f32, w: u32, h: u32) {
        let (fw, fh) = self.frame(w, h);
        let (cw, ch) = (self.crop.w * fw as f32, self.crop.h * fh as f32);
        let (nw, nh) = if cw / ch > ratio { (ch * ratio, ch) } else { (cw, cw / ratio) };
        let (mx, my) = (self.crop.x + self.crop.w / 2., self.crop.y + self.crop.h / 2.);
        let (rw, rh) = (nw / fw as f32, nh / fh as f32);
        self.crop = Rect { x: (mx - rw / 2.).clamp(0., 1. - rw), y: (my - rh / 2.).clamp(0., 1. - rh), w: rw, h: rh };
    }
    fn straight(&self) -> bool { self.straighten == 0. && self.vertical == 0. && self.horizontal == 0. }
    /// From a place on the straightened frame to one on the frame as it was, both from the middle
    fn warp(&self, x: f32, y: f32, w: f32, h: f32, zoom: f32) -> (f32, f32) {
        let (s, c) = (-self.straighten.to_radians()).sin_cos();
        let (x, y) = ((x * c - y * s) / zoom, (x * s + y * c) / zoom);
        let d = 1. + self.horizontal * 0.6 * x / w + self.vertical * 0.6 * y / h;
        (x / d, y / d)
    }
    /// Just large enough that no empty corner is seen. Straight lines stay straight, so the
    /// corners tell for the whole picture.
    fn zoom(&self, w: f32, h: f32) -> f32 {
        if self.straight() { return 1.; }
        let fits = |z: f32| [(-1., -1.), (1., -1.), (-1., 1.), (1., 1.)].iter().all(|(a, b)| {
            let (x, y) = self.warp(a * w / 2., b * h / 2., w, h, z);
            x.abs() <= w / 2. + 0.01 && y.abs() <= h / 2. + 0.01
        });
        let (mut lo, mut hi) = (1., 8.);
        if fits(lo) { return lo; }
        for _ in 0..24 { let m = (lo + hi) / 2.; if fits(m) { hi = m } else { lo = m } }
        hi
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Edits {
    pub geometry: Geometry,
    pub light: Light,
    pub color: Color,
    pub mono: Mono,
    pub balance: Balance,
    pub levels: Levels,
    pub curves: Curves,
    pub selective: Selective,
    /// 0-1 each
    pub definition: f32,
    pub noise: f32,
    pub sharpen: Sharpen,
    pub vignette: Vignette,
    pub look: Option<(Look, f32)>,
    pub spots: Vec<Spot>,
    /// Seconds kept of a video
    pub trim: Option<(f64, f64)>,
}
impl Edits {
    pub fn is_identity(&self) -> bool { *self == Edits::default() }
    /// "Reset Adjustments" leaves the crop, the filter and the retouching
    pub fn reset_adjustments(&mut self) {
        *self = Edits { geometry: self.geometry, look: self.look, spots: std::mem::take(&mut self.spots), trim: self.trim, ..Default::default() };
    }
}

// ---- colour

fn luma(c: [f32; 3]) -> f32 { 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] }
fn mix(a: f32, b: f32, t: f32) -> f32 { a + (b - a) * t }
fn step(a: f32, b: f32, x: f32) -> f32 { let t = ((x - a) / (b - a)).clamp(0., 1.); t * t * (3. - 2. * t) }
fn to_linear(x: f32) -> f32 { if x <= 0.04045 { x / 12.92 } else { ((x + 0.055) / 1.055).powf(2.4) } }
fn to_srgb(x: f32) -> f32 { if x <= 0.0031308 { x * 12.92 } else { 1.055 * x.powf(1. / 2.4) - 0.055 } }

/// A smooth line through the points that never overshoots (Fritsch-Carlson)
pub fn spline(points: &[(f32, f32)], n: usize) -> Vec<f32> {
    let mut p: Vec<(f32, f32)> = points.iter().filter(|a| a.0.is_finite() && a.1.is_finite()).copied().collect();
    p.sort_by(|a, b| a.0.total_cmp(&b.0));
    p.dedup_by(|a, b| a.0 - b.0 < 1e-4);
    let id = |i: usize| i as f32 / (n - 1) as f32;
    if p.len() < 2 { return (0..n).map(id).collect(); }
    let d: Vec<f32> = p.windows(2).map(|w| (w[1].1 - w[0].1) / (w[1].0 - w[0].0)).collect();
    let mut m = vec![d[0]];
    for w in d.windows(2) { m.push(if w[0] * w[1] <= 0. { 0. } else { 2. * w[0] * w[1] / (w[0] + w[1]) }); }
    m.push(d[d.len() - 1]);
    let mut k = 0;
    (0..n).map(|i| {
        let x = id(i);
        if x <= p[0].0 { return p[0].1.clamp(0., 1.); }
        if x >= p[p.len() - 1].0 { return p[p.len() - 1].1.clamp(0., 1.); }
        while x > p[k + 1].0 { k += 1; }
        let h = p[k + 1].0 - p[k].0;
        let t = (x - p[k].0) / h;
        let (t2, t3) = (t * t, t * t * t);
        ((2. * t3 - 3. * t2 + 1.) * p[k].1 + (t3 - 2. * t2 + t) * h * m[k] + (3. * t2 - 2. * t3) * p[k + 1].1 + (t3 - t2) * h * m[k + 1]).clamp(0., 1.)
    }).collect()
}

fn hsl(c: [f32; 3]) -> (f32, f32, f32) {
    let (mx, mn) = (c[0].max(c[1]).max(c[2]), c[0].min(c[1]).min(c[2]));
    let (l, d) = ((mx + mn) / 2., mx - mn);
    if d < 1e-5 { return (0., 0., l); }
    let s = d / (1. - (2. * l - 1.).abs()).max(1e-5);
    let h = if mx == c[0] { ((c[1] - c[2]) / d).rem_euclid(6.) } else if mx == c[1] { (c[2] - c[0]) / d + 2. } else { (c[0] - c[1]) / d + 4. };
    (h * 60., s.min(1.), l)
}
fn rgb(h: f32, s: f32, l: f32) -> [f32; 3] {
    let a = s * l.min(1. - l);
    [0., 8., 4.].map(|n| { let k = (n + h / 30.).rem_euclid(12.); l - a * (k - 3.).min(9. - k).clamp(-1., 1.) })
}

fn contrast(x: f32, c: f32) -> f32 {
    if c >= 0. { mix(x, step(0., 1., x), c) } else { mix(x, 0.5 + (x - 0.5) * 0.4, -c) }
}
fn saturate(c: [f32; 3], by: f32) -> [f32; 3] { let l = luma(c); c.map(|v| l + (v - l) * by) }

fn look(k: Look, c: [f32; 3]) -> [f32; 3] {
    let warm = |c: [f32; 3], t: f32| [c[0] * (1. + 0.07 * t), c[1] * (1. + 0.01 * t), c[2] * (1. - 0.09 * t)];
    let vivid = |c: [f32; 3]| saturate(c.map(|v| contrast(v.clamp(0., 1.), 0.25)), 1.28);
    let drama = |c: [f32; 3]| saturate(c.map(|v| contrast(v.clamp(0., 1.).powf(1.12), 0.5) * 0.96 + 0.015), 0.82);
    let l = luma(c).clamp(0., 1.);
    match k {
        Look::Vivid => vivid(c),
        Look::VividWarm => warm(vivid(c), 1.),
        Look::VividCool => warm(vivid(c), -1.),
        Look::Dramatic => drama(c),
        Look::DramaticWarm => warm(drama(c), 1.),
        Look::DramaticCool => warm(drama(c), -1.),
        Look::Mono => [l; 3],
        Look::Silvertone => [(contrast(l.powf(0.88), 0.2) * 0.95 + 0.04); 3],
        Look::Noir => [contrast(contrast(l.powf(1.2), 1.), 0.4); 3],
    }
}

/// Everything that depends on one pixel only
struct Tone { e: Edits, gain: [f32; 3], lut: Option<Vec<[f32; 3]>>, wells: Vec<Well> }
const LUT: usize = 1024;
impl Tone {
    fn new(e: &Edits) -> Tone {
        let mut e = e.clone();
        if e.light.off { e.light = Light::default(); }
        if e.color.off { e.color = Color::default(); }
        if e.mono.off { e.mono = Mono::default(); }
        if e.balance.off { e.balance = Balance::default(); }
        let b = e.balance;
        let ev = 2f32.powf(e.light.exposure * 2.);
        let gain = [2f32.powf(0.5 * b.temperature) * ev, 2f32.powf(-0.5 * b.tint) * ev, 2f32.powf(-0.5 * b.temperature) * ev];
        let levels = !e.levels.off && e.levels.at != Levels::default().at;
        let curves = !e.curves.off && e.curves.points.iter().any(|p| p.len() > 1);
        let lut = (levels || curves).then(|| {
            let mut t: Vec<[f32; 3]> = (0..LUT).map(|i| [i as f32 / (LUT - 1) as f32; 3]).collect();
            let mut through = |ch: usize, l: &[f32]| for v in &mut t {
                for c in 0..3 { if ch == 0 || ch == c + 1 { v[c] = l[(v[c] * (LUT - 1) as f32).round() as usize]; } }
            };
            for ch in 0..4 {
                if levels {
                    let a = e.levels.at[ch];
                    let p: Vec<(f32, f32)> = a.iter().zip([0., 0.25, 0.5, 0.75, 1.]).map(|(x, y)| (*x, y)).collect();
                    through(ch, &spline(&p, LUT));
                }
            }
            for ch in 0..4 { if curves && e.curves.points[ch].len() > 1 { through(ch, &spline(&e.curves.points[ch], LUT)); } }
            t
        });
        let wells = if e.selective.off { vec![] } else {
            e.selective.wells.iter().filter(|w| w.hue != 0. || w.saturation != 0. || w.luminance != 0.).copied().collect()
        };
        Tone { e, gain, lut, wells }
    }
    fn apply(&self, mut c: [f32; 3]) -> [f32; 3] {
        let (l, k, m) = (&self.e.light, &self.e.color, &self.e.mono);
        if self.gain != [1.; 3] {
            for i in 0..3 { c[i] = to_srgb((to_linear(c[i].clamp(0., 1.)) * self.gain[i]).min(4.)); }
            // Bright parts bend towards white instead of breaking off
            if l.exposure > 0. { c = c.map(|v| if v > 0.8 { 0.8 + 0.2 * (1. - (-(v - 0.8) / 0.2).exp()) } else { v }); }
        }
        if l.black_point != 0. {
            let b = l.black_point * 0.25;
            c = c.map(|v| if b > 0. { ((v - b) / (1. - b)).max(0.) } else { v * (1. + b) - b });
        }
        if l.brightness != 0. { let g = 2f32.powf(-l.brightness); c = c.map(|v| v.max(0.).powf(g)); }
        if l.highlights != 0. || l.shadows != 0. || l.brilliance != 0. {
            let y = luma(c).clamp(0., 1.);
            let (dark, bright) = (y * (1. - step(0., 0.7, y)), (1. - y * 0.75) * step(0.35, 1., y));
            let n = (y + (l.shadows * 0.9 + l.brilliance * 0.6) * dark + (l.highlights * 0.55 - l.brilliance * 0.22) * bright).clamp(0., 1.);
            if y > 1e-4 { let r = n / y; c = c.map(|v| v * r); }
        }
        if l.contrast != 0. { c = c.map(|v| contrast(v.clamp(0., 1.), l.contrast)); }
        if let Some(t) = &self.lut {
            for i in 0..3 {
                let p = c[i].clamp(0., 1.) * (LUT - 1) as f32;
                let a = p as usize;
                c[i] = mix(t[a][i], t[(a + 1).min(LUT - 1)][i], p.fract());
            }
        }
        if k.saturation != 0. { c = saturate(c, if k.saturation > 0. { 1. + k.saturation } else { 1. + k.saturation }); }
        if k.vibrance != 0. {
            let (_, s, _) = hsl(c.map(|v| v.clamp(0., 1.)));
            c = saturate(c, 1. + k.vibrance * (1. - s) * 0.9);
        }
        if k.cast != 0. { c = [c[0] + 0.06 * k.cast, c[1] - 0.06 * k.cast, c[2] + 0.06 * k.cast]; }
        if !self.wells.is_empty() {
            let (mut h, mut s, mut y) = hsl(c.map(|v| v.clamp(0., 1.)));
            let (h0, s0) = (h, s);
            for w in &self.wells {
                let d = (h0 - w.center + 180.).rem_euclid(360.) - 180.;
                let reach = 30. * w.range.clamp(0.05, 2.);
                let f = (1. - step(reach * 0.5, reach * 1.5, d.abs())) * step(0., 0.15, s0);
                h += w.hue * 60. * f;
                s = (s * (1. + w.saturation * f)).clamp(0., 1.);
                y = (y * (1. + w.luminance * 0.5 * f)).clamp(0., 1.);
            }
            c = rgb(h, s, y);
        }
        if let Some((n, a)) = self.e.look { let d = look(n, c); for i in 0..3 { c[i] = mix(c[i], d[i], a); } }
        if m.intensity > 0. {
            let (_, s, _) = hsl(c.map(|v| v.clamp(0., 1.)));
            let mut g = luma(c).clamp(0., 1.);
            g = (g + m.neutrals * 0.3 * (1. - s) * g * (1. - g) * 2.).clamp(0., 1.);
            if m.tone != 0. { g = contrast(g, m.tone * 0.8); }
            for v in &mut c { *v = mix(*v, g, m.intensity); }
        }
        c
    }
}

// ---- retouching

fn clean(img: &mut RgbImage, s: &Spot) {
    let (w, h) = (img.width() as i32, img.height() as i32);
    let r = ((s.r * w.max(h) as f32).round() as i32).clamp(1, w.min(h).max(3) / 3);
    let (cx, cy) = ((s.x * w as f32) as i32, (s.y * h as f32) as i32);
    let inside = |x: i32, y: i32| x >= 0 && y >= 0 && x < w && y < h;
    let px = |i: &RgbImage, x: i32, y: i32| i.get_pixel(x.clamp(0, w - 1) as u32, y.clamp(0, h - 1) as u32).0;
    if s.red_eye {
        for y in cy - r..=cy + r { for x in cx - r..=cx + r {
            if !inside(x, y) || (x - cx).pow(2) + (y - cy).pow(2) > r * r { continue; }
            let p = px(img, x, y);
            if p[0] as u32 * 2 > p[1].max(p[2]) as u32 * 3 && p[0] > 50 {
                let v = ((p[1] as u32 + p[2] as u32) * 2 / 5) as u8;
                img.put_pixel(x as u32, y as u32, Rgb([v, p[1].min(v), p[2].min(v)]));
            }
        } }
        return;
    }
    // A patch from nearby whose rim looks most like the rim of the hole
    let rim: Vec<(i32, i32)> = (0..32).map(|i| { let (b, a) = (i as f32 * std::f32::consts::TAU / 32.).sin_cos(); ((a * r as f32 * 1.1) as i32, (b * r as f32 * 1.1) as i32) }).collect();
    let src = img.clone();
    let best = (0..48).filter_map(|i| {
        let (b, a) = ((i % 16) as f32 * std::f32::consts::TAU / 16.).sin_cos();
        let d = r as f32 * (2.4 + (i / 16) as f32);
        let (dx, dy) = ((a * d) as i32, (b * d) as i32);
        if !inside(cx + dx - r, cy + dy - r) || !inside(cx + dx + r, cy + dy + r) { return None; }
        let cost: i64 = rim.iter().map(|(x, y)| {
            let (p, q) = (px(&src, cx + x, cy + y), px(&src, cx + dx + x, cy + dy + y));
            (0..3).map(|c| (p[c] as i64 - q[c] as i64).pow(2)).sum::<i64>()
        }).sum();
        Some((cost, dx, dy))
    }).min();
    let Some((_, dx, dy)) = best else { return };
    // The difference at the rim is spread over the patch, so that no edge is seen
    let diff: Vec<[f32; 3]> = rim.iter().map(|(x, y)| {
        let (p, q) = (px(&src, cx + x, cy + y), px(&src, cx + dx + x, cy + dy + y));
        [0, 1, 2].map(|c| p[c] as f32 - q[c] as f32)
    }).collect();
    for y in cy - r..=cy + r { for x in cx - r..=cx + r {
        let d = (((x - cx).pow(2) + (y - cy).pow(2)) as f32).sqrt() / r as f32;
        if !inside(x, y) || d > 1. { continue; }
        let (mut sum, mut add) = (0., [0f32; 3]);
        for ((ex, ey), v) in rim.iter().zip(&diff) {
            let k = 1. / (((x - cx - ex).pow(2) + (y - cy - ey).pow(2)) as f32 + 1.);
            sum += k;
            for c in 0..3 { add[c] += v[c] * k; }
        }
        let (p, q) = (px(&src, x, y), px(&src, x + dx, y + dy));
        let a = 1. - step(0.85, 1., d);
        img.put_pixel(x as u32, y as u32, Rgb([0, 1, 2].map(|c| mix(p[c] as f32, q[c] as f32 + add[c] / sum, a).round().clamp(0., 255.) as u8)));
    } }
}

// ---- the whole

fn shape(img: &RgbImage, g: &Geometry) -> RgbImage {
    let (sw, sh) = (img.width() as f32, img.height() as f32);
    let (fw, fh) = { let f = g.frame(img.width(), img.height()); (f.0 as f32, f.1 as f32) };
    let (ow, oh) = g.size(img.width(), img.height());
    let z = g.zoom(fw, fh);
    let soft = !g.straight();
    // The crop starts on a whole pixel, otherwise a plain crop would blur
    let (x0, y0) = ((g.crop.x * fw).round().min(fw - ow as f32), (g.crop.y * fh).round().min(fh - oh as f32));
    let mut out = RgbImage::new(ow, oh);
    out.par_chunks_exact_mut(ow as usize * 3).enumerate().for_each(|(y, row)| {
        for x in 0..ow as usize {
            let (mut u, mut v) = (x0 + x as f32 + 0.5 - fw / 2., y0 + y as f32 + 0.5 - fh / 2.);
            if soft { (u, v) = g.warp(u, v, fw, fh, z); }
            if g.flip_h { u = -u; }
            if g.flip_v { v = -v; }
            let (u, v) = match g.quarters % 4 { 0 => (u, v), 1 => (v, -u), 2 => (-u, -v), _ => (-v, u) };
            let (u, v) = (u + sw / 2. - 0.5, v + sh / 2. - 0.5);
            let at = |x: i32, y: i32| img.get_pixel(x.clamp(0, sw as i32 - 1) as u32, y.clamp(0, sh as i32 - 1) as u32).0;
            let p = if soft {
                let (a, b) = (u.floor(), v.floor());
                let (fx, fy) = (u - a, v - b);
                let (a, b) = (a as i32, b as i32);
                let (p, q, r, s) = (at(a, b), at(a + 1, b), at(a, b + 1), at(a + 1, b + 1));
                [0, 1, 2].map(|c| mix(mix(p[c] as f32, q[c] as f32, fx), mix(r[c] as f32, s[c] as f32, fx), fy).round() as u8)
            } else { at(u.round() as i32, v.round() as i32) };
            row[x * 3..x * 3 + 3].copy_from_slice(&p);
        }
    });
    out
}

/// Brightness of a small copy, blurred: what is around a pixel, for Definition
fn around(img: &RgbImage) -> (Vec<f32>, usize, usize) {
    let k = (img.width().max(img.height()) as f32 / 256.).max(1.);
    let (w, h) = (((img.width() as f32 / k) as u32).max(1), ((img.height() as f32 / k) as u32).max(1));
    let s = image::imageops::thumbnail(img, w, h);
    let (w, h) = (w as usize, h as usize);
    let mut v: Vec<f32> = s.pixels().map(|p| luma(p.0.map(|c| c as f32 / 255.))).collect();
    for _ in 0..3 {
        let a = v.clone();
        for y in 0..h { for x in 0..w { let r = x.saturating_sub(3)..(x + 4).min(w); let n = r.len() as f32; v[y * w + x] = r.map(|i| a[y * w + i]).sum::<f32>() / n; } }
        let a = v.clone();
        for y in 0..h { for x in 0..w { let r = y.saturating_sub(3)..(y + 4).min(h); let n = r.len() as f32; v[y * w + x] = r.map(|i| a[i * w + x]).sum::<f32>() / n; } }
    }
    (v, w, h)
}

pub fn render(img: &RgbImage, e: &Edits) -> RgbImage {
    if img.width() == 0 || img.height() == 0 { return img.clone(); }
    let held;
    let img = if e.spots.is_empty() { img } else { let mut i = img.clone(); for s in &e.spots { clean(&mut i, s); } held = i; &held };
    let src = shape(img, &e.geometry);
    let plain = Edits { geometry: Default::default(), spots: vec![], trim: None, ..e.clone() };
    if plain.is_identity() { return src; }
    let (w, h) = (src.width() as i32, src.height() as i32);
    let tone = Tone::new(e);
    let near = (e.definition > 0.).then(|| around(&src));
    let (sharp, vig) = (if e.sharpen.off { 0. } else { e.sharpen.intensity }, if e.vignette.off { 0. } else { e.vignette.strength });
    let grain = if e.mono.off { 0. } else { e.mono.grain * e.mono.intensity };
    let at = |x: i32, y: i32| src.get_pixel(x.clamp(0, w - 1) as u32, y.clamp(0, h - 1) as u32).0.map(|c| c as f32 / 255.);
    let mut out = RgbImage::new(w as u32, h as u32);
    out.par_chunks_exact_mut(w as usize * 3).enumerate().for_each(|(y, row)| {
        let y = y as i32;
        for x in 0..w {
            let p = at(x, y);
            let mut c = p;
            if e.noise > 0. {
                let s = 2. * (0.02 + 0.10 * e.noise).powi(2);
                let (mut sum, mut a) = (1f32, p);
                for dy in -2i32..=2 { for dx in -2i32..=2 {
                    if dx == 0 && dy == 0 { continue; }
                    let q = at(x + dx, y + dy);
                    let d = (q[0] - p[0]).powi(2) + (q[1] - p[1]).powi(2) + (q[2] - p[2]).powi(2);
                    let k = (-d / s - (dx * dx + dy * dy) as f32 / 6.).exp();
                    sum += k;
                    for i in 0..3 { a[i] += q[i] * k; }
                } }
                c = a.map(|v| v / sum);
            }
            if sharp > 0. {
                let mut b = 0.;
                for dy in -1..=1 { for dx in -1..=1 { b += luma(at(x + dx, y + dy)) * [4., 2., 1.][(i32::abs(dx) + i32::abs(dy)) as usize]; } }
                let d = luma(p) - b / 16.;
                // Small differences are noise, `edges` says how small
                let k = step(e.sharpen.edges * 0.02, e.sharpen.edges * 0.02 + 0.03, d.abs());
                let d = d * sharp * 3. * mix(k, 1., (1. - e.sharpen.falloff) * 0.5);
                c = c.map(|v| v + d);
            }
            if let Some((n, nw, nh)) = &near {
                let (u, v) = (((x as f32 + 0.5) / w as f32 * *nw as f32 - 0.5).max(0.), ((y as f32 + 0.5) / h as f32 * *nh as f32 - 0.5).max(0.));
                let (a, b) = ((u as usize).min(nw - 1), (v as usize).min(nh - 1));
                let (a2, b2) = ((a + 1).min(nw - 1), (b + 1).min(nh - 1));
                let m = mix(mix(n[b * nw + a], n[b * nw + a2], u.fract()), mix(n[b2 * nw + a], n[b2 * nw + a2], u.fract()), v.fract());
                let l = luma(c).clamp(0., 1.);
                let d = (l - m) * e.definition * 0.8 * (4. * l * (1. - l));
                c = c.map(|v| v + d);
            }
            c = tone.apply(c);
            if vig != 0. {
                let (u, v) = ((x as f32 + 0.5) / w as f32 - 0.5, (y as f32 + 0.5) / h as f32 - 0.5);
                let d = (u * u + v * v).sqrt() / 0.7071;
                let r = e.vignette.radius.clamp(0., 1.);
                let k = step(r * 0.9, r * 0.9 + 0.15 + e.vignette.falloff.clamp(0., 1.) * 0.9, d) * vig.abs();
                c = c.map(|v| if vig > 0. { v * (1. - k) } else { mix(v, 1., k) });
            }
            if grain > 0. {
                let mut n = (x as u32).wrapping_mul(0x9E37_79B1) ^ (y as u32).wrapping_mul(0x85EB_CA77);
                n = (n ^ (n >> 15)).wrapping_mul(0x2C1B_3C6D);
                n ^= n >> 12;
                let d = ((n & 0xffff) as f32 / 65535. - 0.5) * 0.22 * grain;
                c = c.map(|v| v + d);
            }
            let o = x as usize * 3;
            for i in 0..3 { row[o + i] = (c[i].clamp(0., 1.) * 255.).round() as u8; }
        }
    });
    out
}

// ---- Auto, eyedroppers, histogram

/// Red, green, blue, brightness
pub fn histogram(img: &RgbImage) -> [[u32; 256]; 4] {
    let mut h = [[0; 256]; 4];
    for p in img.pixels() {
        for c in 0..3 { h[c][p.0[c] as usize] += 1; }
        h[3][(luma(p.0.map(f32::from))).round() as usize] += 1;
    }
    h
}
fn level(h: &[u32; 256], part: f64) -> f32 {
    let all: u64 = h.iter().map(|v| *v as u64).sum();
    let mut n = 0;
    for (i, v) in h.iter().enumerate() { n += *v as u64; if n as f64 >= all as f64 * part { return i as f32 / 255.; } }
    1.
}
pub fn auto_light(img: &RgbImage) -> Light {
    let h = &histogram(img)[3];
    let (lo, mid, hi) = (level(h, 0.005), level(h, 0.5), level(h, 0.995));
    Light {
        black_point: (lo * 2.5).clamp(0., 0.5),
        exposure: if hi > 0.05 { ((1. / hi).log2() * 0.55).clamp(0., 0.5) } else { 0. },
        brilliance: ((0.46 - mid) * 1.1).clamp(-0.2, 0.5),
        shadows: ((0.3 - level(h, 0.25)) * 0.7).clamp(0., 0.3),
        highlights: if level(h, 0.95) > 0.97 { -0.25 } else { 0. },
        contrast: (0.55 - (hi - lo)).clamp(0., 0.3),
        ..Default::default()
    }
}
pub fn auto_color(img: &RgbImage) -> Color {
    let n = (img.width() * img.height()).max(1) as f32;
    let s = img.pixels().map(|p| hsl(p.0.map(|c| c as f32 / 255.)).1).sum::<f32>() / n;
    Color { vibrance: ((0.45 - s) * 0.7).clamp(0., 0.3), ..Default::default() }
}
pub fn auto_levels(img: &RgbImage) -> Levels {
    let h = histogram(img);
    let mut l = Levels::default();
    for c in 0..3 {
        let (a, b) = (level(&h[c], 0.003), level(&h[c], 0.997));
        if b - a > 0.1 { for (i, v) in l.at[c + 1].iter_mut().enumerate() { *v = a + (b - a) * i as f32 / 4.; } }
    }
    l
}
/// The setting that makes this colour grey (eyedropper of White Balance)
pub fn balance_for(c: [u8; 3]) -> Balance {
    let [r, g, b] = c.map(|v| to_linear(v.max(2) as f32 / 255.));
    Balance { off: false, temperature: (b / r).log2().clamp(-2., 2.), tint: (2. * (g / (r * b).sqrt()).log2()).clamp(-2., 2.) }
}
/// Degrees that make the longest lines level, or nothing when there are none
pub fn auto_straighten(img: &RgbImage) -> Option<f32> {
    let s = crate::thumbs::fit(&image::DynamicImage::ImageRgb8(img.clone()), 512).to_luma8();
    // Steps of single pixels would pull every lean towards zero
    let s = image::imageops::blur(&s, 1.6);
    let mut bins = [0f32; 241];
    let mut all = 0.;
    let g = |x: u32, y: u32| s.get_pixel(x, y).0[0] as f32;
    for y in 1..s.height().saturating_sub(1) { for x in 1..s.width().saturating_sub(1) {
        let dx = g(x + 1, y - 1) + 2. * g(x + 1, y) + g(x + 1, y + 1) - g(x - 1, y - 1) - 2. * g(x - 1, y) - g(x - 1, y + 1);
        let dy = g(x - 1, y + 1) + 2. * g(x, y + 1) + g(x + 1, y + 1) - g(x - 1, y - 1) - 2. * g(x, y - 1) - g(x + 1, y - 1);
        let m = dx.hypot(dy);
        if m < 60. { continue; }
        // The lean of the line from the nearer of level and upright
        let a = dy.atan2(dx).to_degrees().rem_euclid(90.);
        let a = if a > 45. { a - 90. } else { a };
        all += m;
        if a.abs() <= 12. { bins[((a + 12.) * 10.).round() as usize] += m; }
    } }
    let sum = |i: usize| bins[i.saturating_sub(5)..(i + 6).min(241)].iter().sum::<f32>();
    let best = (0..241).max_by(|a, b| sum(*a).total_cmp(&sum(*b)))?;
    if all == 0. || sum(best) < all * 0.25 { return None; }
    let r = best.saturating_sub(5)..(best + 6).min(241);
    let a = r.clone().map(|i| bins[i] * (i as f32 / 10. - 12.)).sum::<f32>() / r.map(|i| bins[i]).sum::<f32>();
    (a.abs() > 0.2).then_some(-a)
}
/// The wand in the toolbar
pub fn enhance(img: &RgbImage, e: &mut Edits) { e.light = auto_light(img); e.color = auto_color(img); }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::picture;

    fn mean(i: &RgbImage) -> f32 { i.pixels().map(|p| luma(p.0.map(f32::from))).sum::<f32>() / (i.width() * i.height()) as f32 }
    fn colourful(i: &RgbImage) -> f32 { i.pixels().map(|p| (*p.0.iter().max().unwrap() - *p.0.iter().min().unwrap()) as f32).sum::<f32>() / (i.width() * i.height()) as f32 }
    fn with(f: impl FnOnce(&mut Edits)) -> Edits { let mut e = Edits::default(); f(&mut e); e }

    #[test]
    fn nothing_set_changes_nothing() {
        let p = picture(61, 40, 2);
        assert_eq!(render(&p, &Edits::default()), p);
        // Sections that are switched off do not count either
        let e = with(|e| { e.light = Light { off: true, exposure: 1., ..Default::default() }; e.color = Color { off: true, saturation: -1., ..Default::default() }; e.sharpen = Sharpen { off: true, intensity: 1., ..Default::default() }; });
        assert_eq!(render(&p, &e), p);
    }
    #[test]
    fn turns_and_mirrors_are_exact() {
        let p = picture(31, 20, 4);
        let mut e = Edits::default();
        e.geometry.rotate(true);
        assert_eq!(render(&p, &e), image::imageops::rotate90(&p));
        e.geometry.flip(false);
        assert_eq!(render(&p, &e), image::imageops::flip_horizontal(&image::imageops::rotate90(&p)));
        e.geometry.rotate(true);
        assert_eq!(render(&p, &e), image::imageops::rotate90(&image::imageops::flip_horizontal(&image::imageops::rotate90(&p))));
        e.geometry.rotate(false); e.geometry.flip(false); e.geometry.rotate(false);
        assert_eq!(render(&p, &e), p);
        assert!(e.is_identity(), "{:?}", e.geometry);
    }
    #[test]
    fn a_crop_turns_with_the_picture() {
        let p = picture(40, 20, 5);
        let e = with(|e| e.geometry.crop = Rect { x: 0.25, y: 0., w: 0.5, h: 0.5 });
        let a = render(&p, &e);
        assert_eq!(a, image::imageops::crop_imm(&p, 10, 0, 20, 10).to_image());
        for cw in [true, false] {
            let mut f = e.clone();
            f.geometry.rotate(cw);
            assert_eq!(render(&p, &f), if cw { image::imageops::rotate90(&a) } else { image::imageops::rotate270(&a) });
        }
        let mut g = Geometry::default();
        g.crop_to(1., 40, 20);
        assert_eq!(g.size(40, 20), (20, 20));
        g.crop_to(16. / 9., 40, 20);
        assert!((g.size(4000, 2000).0 as f32 / g.size(4000, 2000).1 as f32 - 16. / 9.).abs() < 0.01);
    }
    #[test]
    fn no_empty_corners() {
        let white = RgbImage::from_pixel(90, 60, Rgb([255; 3]));
        let mut g = Geometry::default();
        for (a, v, h) in [(10., 0., 0.), (-45., 0., 0.), (0., 1., 0.), (0., 0., -1.), (20., -1., 1.)] {
            (g.straighten, g.vertical, g.horizontal) = (a, v, h);
            let z = g.zoom(90., 60.);
            for x in [-45., 0., 45.] { for y in [-30., 0., 30.] {
                let (u, w) = g.warp(x, y, 90., 60., z);
                assert!(u.abs() <= 45.1 && w.abs() <= 30.1, "{a} {v} {h}: {u} {w} zoom {z}");
            } }
            assert!(z < 4.);
            assert!(render(&white, &Edits { geometry: g, ..Default::default() }).pixels().all(|p| p.0 == [255; 3]));
        }
    }
    #[test]
    fn sliders_go_the_right_way() {
        let p = picture(80, 60, 1);
        let (m, s) = (mean(&p), colourful(&p));
        type Set = fn(&mut Edits, f32);
        for (n, f) in [("exposure", (|e, v| e.light.exposure = v) as Set), ("brightness", |e, v| e.light.brightness = v), ("shadows", |e, v| e.light.shadows = v),
            ("highlights", |e, v| e.light.highlights = v), ("black", |e, v| e.light.black_point = -v)] {
            let (a, b) = (mean(&render(&p, &with(|e| f(e, 0.5)))), mean(&render(&p, &with(|e| f(e, -0.5)))));
            assert!(a > m + 0.3 && b < m - 0.3, "{n}: {b} {m} {a}");
        }
        for f in [(|e, v| e.color.saturation = v) as Set, |e, v| e.color.vibrance = v] {
            assert!(colourful(&render(&p, &with(|e| f(e, 0.5)))) > s + 1. && colourful(&render(&p, &with(|e| f(e, -0.5)))) < s - 1.);
        }
        assert!(colourful(&render(&p, &with(|e| e.mono.intensity = 1.))) < 0.5);
        for k in [Look::Mono, Look::Silvertone, Look::Noir] { assert!(colourful(&render(&p, &with(|e| e.look = Some((k, 1.))))) < 0.5); }
        let all: Vec<RgbImage> = Look::ALL.iter().map(|k| render(&p, &with(|e| e.look = Some((*k, 1.))))).collect();
        for a in 0..9 { assert_ne!(all[a], p); for b in 0..a { assert_ne!(all[a], all[b]); } }
        assert_eq!(render(&p, &with(|e| e.look = Some((Look::Noir, 0.)))), p);
    }
    #[test]
    fn tones_stay_in_order() {
        // A grey ramp must stay a ramp whatever the sliders say
        let ramp = RgbImage::from_fn(256, 1, |x, _| Rgb([x as u8; 3]));
        for v in [-1., -0.5, 0.5, 1.] {
            for k in 0..7 {
                let e = with(|e| { let l = &mut e.light; *[&mut l.brilliance, &mut l.exposure, &mut l.highlights, &mut l.shadows, &mut l.brightness, &mut l.contrast, &mut l.black_point][k] = v; });
                let r = render(&ramp, &e);
                for x in 1..256 { assert!(r.get_pixel(x, 0).0[1] as u32 + 1 >= r.get_pixel(x - 1, 0).0[1] as u32, "slider {k} at {v}, {x}"); }
            }
        }
    }
    #[test]
    fn curves_and_levels() {
        assert!(spline(&[(0., 0.), (1., 1.)], 256).iter().enumerate().all(|(i, v)| (v - i as f32 / 255.).abs() < 1e-3));
        let s = spline(&[(0., 0.), (0.5, 0.9), (0.6, 0.91), (1., 1.)], 256);
        assert!(s.windows(2).all(|w| w[1] >= w[0] - 1e-5));
        assert!(spline(&[(0.3, f32::NAN)], 16).len() == 16);
        let ramp = RgbImage::from_fn(256, 1, |x, _| Rgb([x as u8; 3]));
        let r = render(&ramp, &with(|e| e.levels.at[1] = [0.2, 0.35, 0.5, 0.65, 0.8]));
        assert_eq!((r.get_pixel(40, 0).0, r.get_pixel(230, 0).0), ([0, 40, 40], [255, 230, 230]));
        let r = render(&ramp, &with(|e| e.curves.points[0] = vec![(0., 1.), (1., 0.)]));
        assert!(r.get_pixel(0, 0).0[0] == 255 && r.get_pixel(255, 0).0[0] == 0);
    }
    #[test]
    fn one_colour_only() {
        let p = RgbImage::from_fn(2, 1, |x, _| if x == 0 { Rgb([200, 30, 30]) } else { Rgb([30, 30, 200]) });
        let r = render(&p, &with(|e| e.selective.wells[0].saturation = -1.));
        let (a, b) = (r.get_pixel(0, 0).0, r.get_pixel(1, 0).0);
        assert!(a[0].abs_diff(a[2]) < 3, "{a:?}");
        assert!(b[2].abs_diff(200) < 3, "{b:?}");
    }
    #[test]
    fn eyedropper_makes_grey() {
        let c = [180, 150, 110];
        let r = render(&RgbImage::from_pixel(1, 1, Rgb(c)), &with(|e| e.balance = balance_for(c))).get_pixel(0, 0).0;
        assert!(r[0].abs_diff(r[1]) < 3 && r[1].abs_diff(r[2]) < 3, "{r:?}");
    }
    #[test]
    fn detail_tools() {
        let mut p = RgbImage::from_pixel(60, 60, Rgb([120; 3]));
        for y in 0..60 { for x in 0..60 { let n = ((x * 7 + y * 13) % 5) as u8 * 3; let b = if x < 30 { 90 } else { 160 }; p.put_pixel(x, y, Rgb([b + n; 3])); } }
        let rough = |i: &RgbImage| (1..29).map(|x| (i.get_pixel(x, 30).0[0] as i32 - i.get_pixel(x - 1, 30).0[0] as i32).pow(2)).sum::<i32>();
        let n = render(&p, &with(|e| e.noise = 1.));
        assert!(rough(&n) * 3 < rough(&p));
        assert!(n.get_pixel(40, 30).0[0] - n.get_pixel(20, 30).0[0] > 55, "the edge stays");
        assert!(rough(&render(&p, &with(|e| e.sharpen = Sharpen { intensity: 1., edges: 0., falloff: 0., off: false }))) > rough(&p));
        assert_ne!(render(&p, &with(|e| e.definition = 1.)), p);
        let v = render(&p, &with(|e| e.vignette.strength = 1.));
        assert!(v.get_pixel(0, 0).0[0] < 60 && v.get_pixel(30, 30).0[0] == p.get_pixel(30, 30).0[0]);
    }
    #[test]
    fn a_speck_goes_away() {
        let sky = RgbImage::from_fn(200, 150, |x, y| Rgb([90 + (x / 4) as u8, 140 + (y / 5) as u8, 220]));
        let mut p = sky.clone();
        for y in 70..80 { for x in 95..105 { p.put_pixel(x, y, Rgb([20, 20, 20])); } }
        let r = render(&p, &with(|e| e.spots.push(Spot { x: 0.5, y: 0.5, r: 0.06, red_eye: false })));
        for (a, b) in r.pixels().zip(sky.pixels()) { for c in 0..3 { assert!(a.0[c].abs_diff(b.0[c]) <= 6, "{a:?} {b:?}"); } }
        let eye = RgbImage::from_pixel(30, 30, Rgb([210, 40, 45]));
        let r = render(&eye, &with(|e| e.spots.push(Spot { x: 0.5, y: 0.5, r: 0.2, red_eye: true })));
        assert!(r.get_pixel(15, 15).0[0] < 60 && r.get_pixel(0, 0).0[0] == 210);
    }
    #[test]
    fn auto_helps() {
        let dark = render(&picture(80, 60, 1), &with(|e| e.light = Light { exposure: -0.8, contrast: -0.3, ..Default::default() }));
        let mut e = Edits::default();
        enhance(&dark, &mut e);
        assert!(mean(&render(&dark, &e)) > mean(&dark) + 10.);
        let house = RgbImage::from_fn(300, 200, |x, y| if (80..220).contains(&x) && (60..150).contains(&y) { Rgb([230; 3]) } else { Rgb([40; 3]) });
        for lean in [4f32, -7.] {
            let t = render(&house, &with(|e| e.geometry.straighten = lean));
            let a = auto_straighten(&t).unwrap();
            assert!((a + lean).abs() < 0.6, "{lean}: {a}");
        }
        assert_eq!(auto_straighten(&house), None);
    }
    #[test]
    fn odd_sizes_and_values() {
        for (w, h) in [(1, 1), (1, 9), (7, 2)] {
            let e = with(|e| { e.definition = 1.; e.noise = 1.; e.sharpen.intensity = 1.; e.geometry.straighten = 12.; e.geometry.crop = Rect { x: 0.9, y: 0.9, w: 0.01, h: 0.01 };
                e.spots.push(Spot { x: 2., y: -1., r: 9., red_eye: false }); e.spots.push(Spot { x: 0.5, y: 0.5, r: 0.5, red_eye: true }); });
            assert!(render(&picture(w, h, 1), &e).width() >= 1);
        }
        let e: Edits = serde_json::from_str(r#"{"light":{"exposure":0.5}}"#).unwrap();
        assert_eq!(e.levels, Levels::default());
    }
}
