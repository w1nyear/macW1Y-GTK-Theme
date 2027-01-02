// SPDX-License-Identifier: GPL-3.0-or-later
//! Draws a made-up scene, runs every filter and the main sliders over it, and times the work.
//! cargo run --release --offline --example sheet -- FOLDER
use image::{imageops, Rgb, RgbImage};
use mac_photos_core::{edit::*, library::Library, scan, thumbs};
use std::time::Instant;

fn scene(w: u32, h: u32, k: u32) -> RgbImage {
    RgbImage::from_fn(w, h, |x, y| {
        let (u, v) = (x as f32 / w as f32, y as f32 / h as f32);
        let hill = 0.62 + 0.08 * (u * 7. + k as f32).sin();
        let sun = ((u - 0.75).powi(2) + (v - 0.25).powi(2)).sqrt();
        let c = if (u - 0.3).powi(2) + (v - 0.68).powi(2) < 0.018 { let s = 1. - (v - 0.55) * 2.2; [0.85 * s, 0.22 * s, 0.18 * s] }
            else if (u - 0.52).powi(2) + (v - 0.72).powi(2) < 0.01 { [0.9, 0.68, 0.55] }
            else if sun < 0.07 { [1., 0.97, 0.85] }
            else if v < hill { [0.45 + 0.35 * v, 0.62 + 0.2 * v, 0.9 - 0.1 * v] }
            else { let t = 0.5 + 0.5 * (u * 90.).sin() * (v * 70.).sin(); [0.16 + 0.1 * t, 0.34 + 0.16 * t, 0.12] };
        Rgb(c.map(|v: f32| (v.clamp(0., 1.) * 255.) as u8))
    })
}
fn main() {
    let dir = std::path::PathBuf::from(std::env::args().nth(1).expect("folder"));
    let small = scene(300, 200, 1);
    let mut all = vec![Edits::default()];
    for l in Look::ALL { all.push(Edits { look: Some((l, 1.)), ..Default::default() }); }
    let mut l = |f: fn(&mut Edits)| { let mut e = Edits::default(); f(&mut e); all.push(e); };
    l(|e| e.light.brilliance = 0.6); l(|e| e.light.shadows = 0.7); l(|e| e.light.highlights = -0.7); l(|e| e.light.exposure = 0.4); l(|e| e.light.contrast = 0.6);
    l(|e| e.balance.temperature = 0.5); l(|e| e.definition = 1.); l(|e| e.vignette.strength = 0.8); l(|e| e.geometry.straighten = 10.); l(|e| e.geometry.vertical = 0.7);
    let mut sheet = RgbImage::new(305 * 5, 205 * 4);
    for (n, e) in all.iter().enumerate() { imageops::replace(&mut sheet, &render(&small, e), (n as i64 % 5) * 305, (n as i64 / 5) * 205); }
    sheet.save(dir.join("sheet.png")).unwrap();

    let big = scene(4032, 3024, 2);
    let mut e = Edits { look: Some((Look::Dramatic, 0.7)), ..Default::default() };
    for (name, f) in [("colour", (|e| { e.light.exposure = 0.2; e.light.shadows = 0.3; e.color.saturation = 0.2; }) as fn(&mut Edits)), ("+ sharpen, definition, vignette", |e| { e.sharpen.intensity = 0.5; e.definition = 0.5; e.vignette.strength = 0.4; }), ("+ noise, straighten", |e| { e.noise = 0.5; e.geometry.straighten = 3.; })] {
        f(&mut e);
        let t = Instant::now(); render(&big, &e); println!("12 MP, {name}: {} ms", t.elapsed().as_millis());
        let p = thumbs::fit(&image::DynamicImage::ImageRgb8(big.clone()), 1600).to_rgb8();
        let t = Instant::now(); render(&p, &e); println!("   1600 px preview: {} ms", t.elapsed().as_millis());
    }
    let pics = dir.join("pictures");
    std::fs::create_dir_all(&pics).unwrap();
    for k in 0..60 { let p = pics.join(format!("{k}.jpg")); if !p.exists() { scene(4032, 3024, k).save(p).unwrap(); } }
    for k in 60..3000 { let p = pics.join(format!("{k}.jpg")); if !p.exists() { scene(64, 48, k).save(p).unwrap(); } }
    let mut lib = Library::open(&dir.join("library.json")).unwrap();
    for n in ["first", "second"] { let t = Instant::now(); let r = scan::sync(&mut lib, &[pics.clone()]); println!("{n} scan: {} new, {} ms", r.added.len(), t.elapsed().as_millis()); }
    let t = Instant::now(); lib.save().unwrap(); println!("save: {} ms", t.elapsed().as_millis());
    use rayon::prelude::*;
    let items: Vec<_> = lib.state.items.iter().filter(|i| i.meta.width > 1000).collect();
    let t = Instant::now();
    items.par_iter().for_each(|i| { thumbs::get(&dir.join("cache"), i, 256).unwrap(); });
    println!("{} thumbnails of 12 MP: {} ms", items.len(), t.elapsed().as_millis());
}
