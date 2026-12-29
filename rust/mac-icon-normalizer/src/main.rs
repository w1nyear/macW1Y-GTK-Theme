use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use image::{imageops, DynamicImage, ImageFormat, Rgba, RgbaImage};
use rayon::prelude::*;
use resvg::{tiny_skia, usvg};
use std::collections::BTreeSet;
use std::env;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const NORMALIZED_MARKER: &str = "<!-- macW1Y-normalized-squircle -->";

const SHADOW_B64: &str = concat!(
    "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"
);

struct Paths {
    home: String,
    user_icons_dir: PathBuf,
    mactahoe_dir: PathBuf,
    mactahoe_dark_dir: PathBuf,
    local_apps_dir: PathBuf,
}

impl Paths {
    fn new() -> Self {
        let home = env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
        let user_icons_dir = PathBuf::from(&home).join(".local/share/icons");
        Self {
            mactahoe_dir: user_icons_dir.join("macW1Y"),
            mactahoe_dark_dir: user_icons_dir.join("macW1Y-dark"),
            local_apps_dir: PathBuf::from(&home).join(".local/share/applications"),
            user_icons_dir,
            home,
        }
    }
}

fn alpha_bbox(im: &RgbaImage) -> Option<(u32, u32, u32, u32)> {
    let (w, h) = im.dimensions();
    let mut min_x = w;
    let mut min_y = h;
    let mut max_x = 0u32;
    let mut max_y = 0u32;
    let mut any = false;

    for (x, y, p) in im.enumerate_pixels() {
        if p[3] > 0 {
            any = true;
            if x < min_x {
                min_x = x;
            }
            if y < min_y {
                min_y = y;
            }
            if x + 1 > max_x {
                max_x = x + 1;
            }
            if y + 1 > max_y {
                max_y = y + 1;
            }
        }
    }
    if any {
        Some((min_x, min_y, max_x, max_y))
    } else {
        None
    }
}

fn is_already_squircle(im: &RgbaImage) -> bool {
    let Some((bx0, by0, bx1, by1)) = alpha_bbox(im) else {
        return false;
    };
    let bw = bx1 - bx0;
    let bh = by1 - by0;
    if bw < 32 || bh < 32 {
        return false;
    }
    let max_dim = bw.max(bh) as f64;
    if (bw as f64 - bh as f64).abs() / max_dim > 0.08 {
        return false;
    }

    let (img_w, img_h) = im.dimensions();
    if img_w > 0 && img_h > 0 {
        let fill_w = bw as f64 / img_w as f64;
        let fill_h = bh as f64 / img_h as f64;
        if !(0.81..=1.0).contains(&fill_w) || !(0.81..=1.0).contains(&fill_h) {
            return false;
        }
    }

    let a = |x: u32, y: u32| -> u8 { im.get_pixel(x, y)[3] };
    if a(bx0, by0).max(a(bx1 - 1, by0)).max(a(bx0, by1 - 1)).max(a(bx1 - 1, by1 - 1)) > 50 {
        return false;
    }

    let kx = ((bw as f64 * 0.055) as u32).max(1);
    let ky = ((bh as f64 * 0.055) as u32).max(1);
    if a(bx0 + kx, by0 + ky)
        .max(a(bx1 - 1 - kx, by0 + ky))
        .max(a(bx0 + kx, by1 - 1 - ky))
        .max(a(bx1 - 1 - kx, by1 - 1 - ky))
        > 80
    {
        return false;
    }

    let mut solid_cnt = 0u64;
    for y in by0..by1 {
        for x in bx0..bx1 {
            if a(x, y) > 200 {
                solid_cnt += 1;
            }
        }
    }
    if (solid_cnt as f64) / ((bw * bh) as f64) < 0.80 {
        return false;
    }

    let cx = bx0 + bw / 2;
    let cy = by0 + bh / 2;
    if a(cx, cy) < 200 {
        return false;
    }

    let pt_top = a(cx, by0 + ((bh as f64 * 0.15) as u32).max(1));
    let pt_bot = a(cx, by1 - ((bh as f64 * 0.15) as u32).max(1));
    let pt_left = a(bx0 + ((bw as f64 * 0.15) as u32).max(1), cy);
    let pt_right = a(bx1 - ((bw as f64 * 0.15) as u32).max(1), cy);
    if pt_top.min(pt_bot).min(pt_left).min(pt_right) < 200 {
        return false;
    }

    let dx = ((bw as f64 * 0.12) as u32).max(1);
    let dy = ((bh as f64 * 0.12) as u32).max(1);
    if a(bx0 + dx, by0 + dy)
        .min(a(bx1 - 1 - dx, by0 + dy))
        .min(a(bx0 + dx, by1 - 1 - dy))
        .min(a(bx1 - 1 - dx, by1 - 1 - dy))
        < 200
    {
        return false;
    }

    true
}

fn analyze_icon_geometry(im: &RgbaImage) -> bool {
    let Some((bx0, by0, bx1, by1)) = alpha_bbox(im) else {
        return false;
    };
    let bw = bx1 - bx0;
    let bh = by1 - by0;
    if bw < 4 || bh < 4 {
        return false;
    }
    let a = |x: u32, y: u32| -> u8 { im.get_pixel(x, y)[3] };
    let ox = ((bw as f64 * 0.1) as u32).max(1);
    let oy = ((bh as f64 * 0.1) as u32).max(1);

    let top = a(bx0 + bw / 2, by0 + oy);
    let bot = a(bx0 + bw / 2, by1 - oy);
    let left = a(bx0 + ox, by0 + bh / 2);
    let right = a(bx1 - ox, by0 + bh / 2);

    let c1 = a(bx0 + ox, by0 + oy);
    let c2 = a(bx1 - ox, by0 + oy);
    let c3 = a(bx0 + ox, by1 - oy);
    let c4 = a(bx1 - ox, by1 - oy);

    top > 200 && bot > 200 && left > 200 && right > 200 && c1 > 200 && c2 > 200 && c3 > 200 && c4 > 200
}

fn render_svg_bytes_to_rgba(svg_data: &[u8], target_size: u32) -> Option<RgbaImage> {
    let opt = usvg::Options::default();
    let tree = usvg::Tree::from_data(svg_data, &opt).ok()?;
    let size = tree.size();
    let sx = target_size as f32 / size.width().max(1.0);
    let sy = target_size as f32 / size.height().max(1.0);
    let scale = sx.min(sy);
    let w = (size.width() * scale).round().max(1.0) as u32;
    let h = (size.height() * scale).round().max(1.0) as u32;
    let mut pixmap = tiny_skia::Pixmap::new(w, h)?;
    let transform = tiny_skia::Transform::from_scale(scale, scale);
    resvg::render(&tree, transform, &mut pixmap.as_mut());

    // tiny_skia outputs premultiplied RGBA; convert to straight RGBA
    let mut out = RgbaImage::new(w, h);
    for (idx, px) in out.pixels_mut().enumerate() {
        let off = idx * 4;
        let d = pixmap.data();
        let a = d[off + 3];
        if a == 0 {
            *px = Rgba([0, 0, 0, 0]);
        } else if a == 255 {
            *px = Rgba([d[off], d[off + 1], d[off + 2], 255]);
        } else {
            let af = a as f32 / 255.0;
            let r = ((d[off] as f32 / af).round() as u32).min(255) as u8;
            let g = ((d[off + 1] as f32 / af).round() as u32).min(255) as u8;
            let b = ((d[off + 2] as f32 / af).round() as u32).min(255) as u8;
            *px = Rgba([r, g, b, a]);
        }
    }
    Some(out)
}

fn render_image_to_rgba(src_path: &Path, target_size: u32) -> Option<RgbaImage> {
    if !src_path.exists() {
        return None;
    }
    let ext = src_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext == "svg" {
        let data = fs::read(src_path).ok()?;
        return render_svg_bytes_to_rgba(&data, target_size);
    }
    image::open(src_path).ok().map(|im| im.to_rgba8())
}

fn encode_png_b64(im: &RgbaImage) -> Option<String> {
    let mut buf = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(im.clone())
        .write_to(&mut buf, ImageFormat::Png)
        .ok()?;
    Some(B64.encode(buf.into_inner()))
}

fn generate_squircle_svg(src_im: &RgbaImage) -> Option<String> {
    let is_full_bleed = analyze_icon_geometry(src_im);
    let bbox = alpha_bbox(src_im);
    let mut cropped = if let Some((x0, y0, x1, y1)) = bbox {
        imageops::crop_imm(src_im, x0, y0, x1 - x0, y1 - y0).to_image()
    } else {
        src_im.clone()
    };

    let content = if is_full_bleed {
        let b64_data = encode_png_b64(&cropped)?;
        format!(
            r##"<clipPath id="tile-clip"><rect width="63.5" height="63.5" x="0.25" y="0.25" rx="14.75" ry="14.75"/></clipPath>
<rect width="63.5" height="63.5" x="0.25" y="0.25" rx="14.75" ry="14.75" fill="url(#bg)" stroke="#000000" stroke-width="0.5" stroke-opacity="0.08"/>
<image xlink:href="data:image/png;base64,{b64_data}" width="63.5" height="63.5" x="0.25" y="0.25" preserveAspectRatio="xMidYMid slice" clip-path="url(#tile-clip)"/>"##
        )
    } else {
        // Invert pure-white monochrome glyphs for legibility on white tile
        let mut lum_sum = 0.0f64;
        let mut vis_cnt = 0u64;
        let mut max_sat = 0i32;
        for p in cropped.pixels() {
            if p[3] > 50 {
                let r = p[0] as i32;
                let g = p[1] as i32;
                let b = p[2] as i32;
                lum_sum += 0.299 * r as f64 + 0.587 * g as f64 + 0.114 * b as f64;
                max_sat = max_sat.max((r - g).abs());
                vis_cnt += 1;
            }
        }
        if vis_cnt > 0 && (lum_sum / vis_cnt as f64) > 225.0 && max_sat < 20 {
            for p in cropped.pixels_mut() {
                p[0] = 255 - p[0];
                p[1] = 255 - p[1];
                p[2] = 255 - p[2];
            }
        }

        let (cw, ch) = cropped.dimensions();
        let target_size = 42.0f64;
        let aspect = cw as f64 / ch.max(1) as f64;
        let (gw, gh) = if aspect >= 1.0 {
            (target_size, target_size / aspect)
        } else {
            (target_size * aspect, target_size)
        };
        let gx = (64.0 - gw) / 2.0;
        let gy = (64.0 - gh) / 2.0;
        let b64_data = encode_png_b64(&cropped)?;

        format!(
            r##"<rect width="63.5" height="63.5" x="0.25" y="0.25" rx="14.75" ry="14.75" fill="url(#bg)" stroke="#000000" stroke-width="0.5" stroke-opacity="0.08"/>
<image xlink:href="data:image/png;base64,{b64_data}" width="{gw:.2}" height="{gh:.2}" x="{gx:.2}" y="{gy:.2}" preserveAspectRatio="xMidYMid meet"/>"##
        )
    };

    Some(format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="64" height="64" viewBox="0 0 64 64">
{NORMALIZED_MARKER}
<defs>
  <linearGradient id="bg" x1="0%" y1="0%" x2="0%" y2="100%">
    <stop offset="0%" stop-color="#ffffff"/>
    <stop offset="100%" stop-color="#f4f4f6"/>
  </linearGradient>
</defs>
{content}
</svg>"##
    ))
}

fn resolve_icon_path(icon_name: &str, paths: &Paths) -> Option<PathBuf> {
    if icon_name.is_empty() {
        return None;
    }
    let p = Path::new(icon_name);
    if p.is_absolute() && p.exists() {
        return Some(p.to_path_buf());
    }
    let search_dirs = [
        PathBuf::from(&paths.home).join(".local/share/icons/hicolor/512x512/apps"),
        PathBuf::from(&paths.home).join(".local/share/icons/hicolor/256x256/apps"),
        PathBuf::from(&paths.home).join(".local/share/icons/hicolor/scalable/apps"),
        PathBuf::from(&paths.home).join(".local/share/icons/hicolor/128x128/apps"),
        PathBuf::from(&paths.home).join(".local/share/icons/hicolor/64x64/apps"),
        PathBuf::from(&paths.home).join(".local/share/icons/hicolor/48x48/apps"),
        PathBuf::from(&paths.home).join(".local/share/icons/hicolor/32x32/apps"),
        PathBuf::from("/usr/share/icons/hicolor/512x512/apps"),
        PathBuf::from("/usr/share/icons/hicolor/256x256/apps"),
        PathBuf::from("/usr/share/icons/hicolor/scalable/apps"),
        PathBuf::from("/usr/share/icons/hicolor/128x128/apps"),
        PathBuf::from("/usr/share/icons/hicolor/64x64/apps"),
        PathBuf::from("/usr/share/icons/hicolor/48x48/apps"),
        PathBuf::from("/usr/share/pixmaps"),
        PathBuf::from(&paths.home).join(".local/share/Steam/steam/games"),
        PathBuf::from(&paths.home).join(".steam/steam/games"),
    ];
    for d in &search_dirs {
        for ext in ["svg", "png", "xpm", "ico"] {
            let cand = d.join(format!("{icon_name}.{ext}"));
            if cand.exists() {
                return Some(cand);
            }
        }
    }
    None
}

fn is_native_macw1y_icon(icon_name: &str, paths: &Paths) -> bool {
    if icon_name.is_empty() {
        return false;
    }
    let check_dirs = [
        paths.mactahoe_dir.clone(),
        paths.mactahoe_dark_dir.clone(),
        paths.user_icons_dir.join("MacTahoe"),
        PathBuf::from("/usr/share/icons/macW1Y"),
        PathBuf::from("/usr/share/icons/macW1Y-dark"),
        PathBuf::from("/usr/share/icons/MacTahoe"),
    ];
    for b in &check_dirs {
        for ext in ["svg", "png"] {
            let p = b.join("apps/scalable").join(format!("{icon_name}.{ext}"));
            if p.exists() {
                if ext == "svg" {
                    if let Ok(content) = fs::read_to_string(&p) {
                        if content.contains(NORMALIZED_MARKER) {
                            return false;
                        }
                    }
                }
                if let Some(im) = render_image_to_rgba(&p, 512) {
                    if is_already_squircle(&im) {
                        return true;
                    }
                }
            }
            for sz in ["256", "128", "64", "48"] {
                let psz = b.join(format!("apps/{sz}")).join(format!("{icon_name}.{ext}"));
                if psz.exists() {
                    if let Some(im) = render_image_to_rgba(&psz, 512) {
                        if is_already_squircle(&im) {
                            return true;
                        }
                    }
                }
            }
        }
    }
    false
}

fn install_normalized_icon(icon_name: &str, src_im: &RgbaImage, paths: &Paths) {
    let Some(svg_content) = generate_squircle_svg(src_im) else {
        return;
    };
    let png_opt = render_svg_bytes_to_rgba(svg_content.as_bytes(), 256);

    for base_d in [&paths.mactahoe_dir, &paths.mactahoe_dark_dir] {
        let scalable_dir = base_d.join("apps/scalable");
        let p256_dir = base_d.join("apps/256");
        let _ = fs::create_dir_all(&scalable_dir);
        let _ = fs::create_dir_all(&p256_dir);
        let _ = fs::write(scalable_dir.join(format!("{icon_name}.svg")), &svg_content);
        if let Some(ref png_im) = png_opt {
            let _ = png_im.save(p256_dir.join(format!("{icon_name}.png")));
        }
    }
}

fn update_local_desktop_icon(df_path: &Path, new_icon: &str, paths: &Paths) {
    let Some(fname) = df_path.file_name() else {
        return;
    };
    let local_df = paths.local_apps_dir.join(fname);
    let _ = fs::create_dir_all(&paths.local_apps_dir);
    if !local_df.exists() {
        let _ = fs::copy(df_path, &local_df);
    }
    if let Ok(content) = fs::read_to_string(&local_df) {
        let mut out = String::with_capacity(content.len());
        for line in content.lines() {
            if line.starts_with("Icon=") {
                out.push_str(&format!("Icon={new_icon}\n"));
            } else {
                out.push_str(line);
                out.push('\n');
            }
        }
        let _ = fs::write(&local_df, out);
    }
}

fn process_desktop_file(df_path: &Path, paths: &Paths) -> Option<(String, String)> {
    let content = fs::read_to_string(df_path).ok()?;
    let mut icon_val = None;
    let mut no_display = false;
    for line in content.lines() {
        if let Some(rest) = line.strip_prefix("Icon=") {
            icon_val = Some(rest.trim().to_string());
        } else if line.starts_with("NoDisplay=true") {
            no_display = true;
        }
    }
    let icon_val = icon_val?;
    if no_display || icon_val.is_empty() {
        return None;
    }

    let base_name = df_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("app");
    let is_abs = Path::new(&icon_val).is_absolute();
    let mut candidates = vec![base_name.to_ascii_lowercase().replace(' ', "-")];
    if let Some((a, b)) = base_name.split_once('_') {
        let p0 = a.to_ascii_lowercase();
        let p1 = b.to_ascii_lowercase();
        if p0 == p1 {
            candidates.insert(0, p0);
        } else {
            candidates.push(format!("{p0}-{p1}"));
            candidates.push(format!("{p0}_{p1}"));
            candidates.push(p0);
            candidates.push(p1);
        }
    }
    if !is_abs {
        candidates.insert(0, icon_val.clone());
    }

    for cand in &candidates {
        if is_native_macw1y_icon(cand, paths) {
            if is_abs
                || icon_val != *cand
                || df_path.starts_with("/var/lib/snapd/desktop/applications")
            {
                update_local_desktop_icon(df_path, cand, paths);
                return Some((
                    df_path.file_name()?.to_string_lossy().to_string(),
                    cand.clone(),
                ));
            }
            return None;
        }
    }

    let (target_icon_name, src_path) = if is_abs && Path::new(&icon_val).exists() {
        (candidates[0].clone(), PathBuf::from(&icon_val))
    } else {
        let p = resolve_icon_path(&icon_val, paths)?;
        (icon_val.clone(), p)
    };

    let im = render_image_to_rgba(&src_path, 512)?;
    if is_already_squircle(&im) {
        return None;
    }

    install_normalized_icon(&target_icon_name, &im, paths);
    if is_abs || df_path.starts_with("/var/lib/snapd/desktop/applications") {
        update_local_desktop_icon(df_path, &target_icon_name, paths);
    }
    Some((
        df_path.file_name()?.to_string_lossy().to_string(),
        target_icon_name,
    ))
}

fn update_icon_caches(paths: &Paths) {
    for d in [
        &paths.mactahoe_dir,
        &paths.mactahoe_dark_dir,
        &paths.user_icons_dir.join("hicolor"),
    ] {
        if d.exists() {
            let _ = Command::new("gtk-update-icon-cache")
                .args(["-q", "-f"])
                .arg(d)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }
}

fn solid_alpha_bbox(im: &RgbaImage, thresh: u8) -> Option<(u32, u32, u32, u32)> {
    let (w, h) = im.dimensions();
    let mut min_x = w;
    let mut min_y = h;
    let mut max_x = 0u32;
    let mut max_y = 0u32;
    let mut any = false;
    for (x, y, p) in im.enumerate_pixels() {
        if p[3] > thresh {
            any = true;
            if x < min_x { min_x = x; }
            if y < min_y { min_y = y; }
            if x + 1 > max_x { max_x = x + 1; }
            if y + 1 > max_y { max_y = y + 1; }
        }
    }
    if any { Some((min_x, min_y, max_x, max_y)) } else { None }
}

fn trim_svg_file(path: &Path) -> bool {
    let Ok(svg_text) = fs::read_to_string(path) else { return false; };
    let opt = usvg::Options::default();
    let Ok(tree) = usvg::Tree::from_data(svg_text.as_bytes(), &opt) else { return false; };
    let sz = tree.size();
    let orig_w = sz.width() as f64;
    let orig_h = sz.height() as f64;
    if orig_w < 4.0 || orig_h < 4.0 { return false; }

    let render_sz = 256u32;
    let Some(im) = render_svg_bytes_to_rgba(svg_text.as_bytes(), render_sz) else { return false; };
    let (rw, rh) = im.dimensions();
    let Some((bx0, by0, bx1, by1)) = solid_alpha_bbox(&im, 80) else { return false; };
    let bw = bx1 - bx0;
    let bh = by1 - by0;
    if bw < 16 || bh < 16 { return false; }
    // Skip if already trimmed (fills >= 98% on at least one axis)
    if (bw as f64 / rw as f64) >= 0.97 && (bh as f64 / rh as f64) >= 0.97 {
        return false;
    }

    // Use a centered square crop around the solid icon so aspect ratio stays 1:1
    let side = bw.max(bh) as f64;
    let cx = (bx0 as f64 + bx1 as f64) * 0.5;
    let cy = (by0 as f64 + by1 as f64) * 0.5;
    let sx = orig_w / rw as f64;
    let sy = orig_h / rh as f64;
    let vb_side = (side * sx.max(sy)).min(orig_w.min(orig_h));
    let mut vx = cx * sx - vb_side * 0.5;
    let mut vy = cy * sy - vb_side * 0.5;
    if vx < 0.0 { vx = 0.0; }
    if vy < 0.0 { vy = 0.0; }
    if vx + vb_side > orig_w { vx = (orig_w - vb_side).max(0.0); }
    if vy + vb_side > orig_h { vy = (orig_h - vb_side).max(0.0); }

    let new_vb = format!("viewBox=\"{:.3} {:.3} {:.3} {:.3}\"", vx, vy, vb_side, vb_side);
    let Some(svg_start) = svg_text.find("<svg") else { return false; };
    let Some(tag_rel_end) = svg_text[svg_start..].find('>') else { return false; };
    let tag_end = svg_start + tag_rel_end;
    let open_tag = &svg_text[svg_start..tag_end];

    let updated_tag = if let Some(vb_idx) = open_tag.find("viewBox=") {
        let after_eq = &open_tag[vb_idx + 8..];
        let quote = after_eq.chars().next().unwrap_or('"');
        if let Some(q_end) = after_eq[1..].find(quote) {
            let mut s = String::new();
            s.push_str(&open_tag[..vb_idx]);
            s.push_str(&new_vb);
            s.push_str(&after_eq[1 + q_end + 1..]);
            s
        } else {
            return false;
        }
    } else {
        format!("{open_tag} {new_vb}")
    };

    let mut out = String::with_capacity(svg_text.len() + 32);
    out.push_str(&svg_text[..svg_start]);
    out.push_str(&updated_tag);
    out.push_str(&svg_text[tag_end..]);
    fs::write(path, out).is_ok()
}

fn trim_png_file(path: &Path) -> bool {
    let Ok(dyn_im) = image::open(path) else { return false; };
    let im = dyn_im.to_rgba8();
    let (w, h) = im.dimensions();
    if w < 16 || h < 16 { return false; }
    let Some((bx0, by0, bx1, by1)) = solid_alpha_bbox(&im, 80) else { return false; };
    let bw = bx1 - bx0;
    let bh = by1 - by0;
    if bw < 8 || bh < 8 { return false; }
    if (bw as f64 / w as f64) >= 0.97 && (bh as f64 / h as f64) >= 0.97 {
        return false;
    }
    let side = bw.max(bh).min(w.min(h));
    let cx = (bx0 as f64 + bx1 as f64) * 0.5;
    let cy = (by0 as f64 + by1 as f64) * 0.5;
    let mut x0 = (cx - side as f64 * 0.5).round().max(0.0) as u32;
    let mut y0 = (cy - side as f64 * 0.5).round().max(0.0) as u32;
    if x0 + side > w { x0 = w.saturating_sub(side); }
    if y0 + side > h { y0 = h.saturating_sub(side); }
    let cropped = imageops::crop_imm(&im, x0, y0, side, side).to_image();
    let resized = imageops::resize(&cropped, w, h, imageops::FilterType::Lanczos3);
    resized.save(path).is_ok()
}

fn trim_icon_dir(root: &Path) -> usize {
    if !root.exists() { return 0; }
    let mut files = Vec::new();
    for sub in ["apps/scalable", "apps/256", "apps/128", "apps/64", "apps/48"] {
        let d = root.join(sub);
        if let Ok(rd) = fs::read_dir(&d) {
            for ent in rd.flatten() {
                let p = ent.path();
                if p.is_file() {
                    if let Ok(meta) = fs::symlink_metadata(&p) {
                        if !meta.file_type().is_symlink() {
                            files.push(p);
                        }
                    }
                }
            }
        }
    }
    files.par_iter().filter(|p| {
        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        if ext == "svg" { trim_svg_file(p) }
        else if ext == "png" { trim_png_file(p) }
        else { false }
    }).count()
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("mac-icon-normalizer {} (rust)", env!("CARGO_PKG_VERSION"));
        return;
    }
    let paths = Paths::new();
    if args.iter().any(|a| a == "--trim-margins") {
        let mut total = 0usize;
        total += trim_icon_dir(&paths.mactahoe_dir);
        total += trim_icon_dir(&paths.mactahoe_dark_dir);
        for extra in args.windows(2) {
            if extra[0] == "--dir" {
                total += trim_icon_dir(Path::new(&extra[1]));
            }
        }
        update_icon_caches(&paths);
        println!("✓ Trimmed transparent margins on {total} icon(s).");
        return;
    }
    let verbose = args.iter().any(|a| a == "-v" || a == "--verbose");
    let pos: Vec<&String> = args[1..].iter().filter(|a| !a.starts_with('-')).collect();
    let paths = Paths::new();

    if pos.len() == 1 && pos[0].ends_with(".desktop") {
        if let Some((_, res)) = process_desktop_file(Path::new(pos[0]), &paths) {
            update_icon_caches(&paths);
            println!("✓ Normalized {} -> {res}", pos[0]);
        } else {
            println!("No normalization needed for {}", pos[0]);
        }
    } else if pos.len() >= 2 {
        let icon_name = pos[0];
        let src_path = Path::new(pos[1]);
        if let Some(im) = render_image_to_rgba(src_path, 512) {
            install_normalized_icon(icon_name, &im, &paths);
            update_icon_caches(&paths);
            println!("✓ Normalized custom icon {icon_name} from {}", pos[1]);
        } else {
            eprintln!("Failed to load image from {}", pos[1]);
            std::process::exit(1);
        }
    } else {
        println!("===================================================================");
        println!("      macW1Y Icon Normalizer & Squircle Engine (Rust)              ");
        println!("===================================================================");
        let scan_dirs = [
            paths.local_apps_dir.clone(),
            PathBuf::from("/usr/share/applications"),
            PathBuf::from("/var/lib/snapd/desktop/applications"),
            PathBuf::from("/var/lib/flatpak/exports/share/applications"),
            PathBuf::from(&paths.home).join(".local/share/flatpak/exports/share/applications"),
        ];
        let mut all_dfs = BTreeSet::new();
        for d in &scan_dirs {
            if let Ok(rd) = fs::read_dir(d) {
                for ent in rd.flatten() {
                    let p = ent.path();
                    if p.extension().and_then(|e| e.to_str()) == Some("desktop") {
                        all_dfs.insert(p);
                    }
                }
            }
        }
        let dfs: Vec<PathBuf> = all_dfs.into_iter().collect();
        let results: Vec<(String, String)> = dfs
            .par_iter()
            .filter_map(|df| process_desktop_file(df, &paths))
            .collect();

        if !results.is_empty() {
            update_icon_caches(&paths);
        }
        if verbose {
            for (df_name, icon) in &results {
                println!("  ✓ Normalized {df_name} -> {icon}");
            }
        }
        println!(
            "\n🎉 Successfully processed and normalized {} application icon(s).",
            results.len()
        );
        println!("Icon caches refreshed for macW1Y (Light) and macW1Y-dark (Dark).");
    }
}
