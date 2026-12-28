use fast_image_resize::images::Image;
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::codecs::jpeg::JpegEncoder;
use image::{DynamicImage, ImageFormat, RgbaImage};
use notify::{Config as NotifyConfig, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use rayon::prelude::*;
use serde::Deserialize;
use std::collections::HashSet;
use std::env;
use std::fs;
use std::io::BufWriter;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
struct ScreenshotConfig {
    image_format: u8,          // 0=PNG, 1=JPEG, 2=WebP
    image_quality: u8,         // 70..100
    show_cursor: bool,
    shutter_sound: bool,
    timer_delay: u32,
    video_container: u8,       // 0=MP4, 1=WebM, 2=MKV
    video_codec: u8,           // 0=H.264, 1=VP9, 2=AV1
    video_fps: u8,             // 0=60, 1=30
    screencast_cursor: bool,
    record_audio: bool,
    processing_enabled: bool,
    processing_target: u8,     // 0=native, 1=1080p, 2=2K, 3=4K
    processing_algorithm: u8,  // 0=lanczos, 1=bicubic, 2=unsharp
    processing_scope: u8,      // 0=both, 1=screenshots, 2=screencasts
    keep_original: bool,
    screenshots_dir: String,
    screencasts_dir: String,
}

impl Default for ScreenshotConfig {
    fn default() -> Self {
        Self {
            image_format: 0,
            image_quality: 95,
            show_cursor: true,
            shutter_sound: true,
            timer_delay: 0,
            video_container: 0,
            video_codec: 0,
            video_fps: 0,
            screencast_cursor: true,
            record_audio: false,
            processing_enabled: true,
            processing_target: 2,
            processing_algorithm: 0,
            processing_scope: 0,
            keep_original: false,
            screenshots_dir: "~/Pictures/Screenshots".to_string(),
            screencasts_dir: "~/Videos/Screencasts".to_string(),
        }
    }
}

fn expand_home(p: &str) -> PathBuf {
    let home = env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    if let Some(rest) = p.strip_prefix("~/") {
        PathBuf::from(home).join(rest)
    } else if p == "~" {
        PathBuf::from(home)
    } else {
        PathBuf::from(p)
    }
}

fn load_config() -> ScreenshotConfig {
    let home = env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    let path = PathBuf::from(home).join(".config/mac-styling/screenshot.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<ScreenshotConfig>(&s).ok())
        .unwrap_or_default()
}

fn play_shutter_sound() {
    for p in [
        "/usr/share/sounds/macW1Y/stereo/camera-shutter.ogg",
        "/usr/share/sounds/macOS/stereo/camera-shutter.ogg",
    ] {
        if Path::new(p).is_file() {
            for player in ["pw-play", "paplay"] {
                if Command::new(player)
                    .arg(p)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .is_ok()
                {
                    return;
                }
            }
        }
    }
}

fn target_long_edge(target: u8) -> Option<u32> {
    match target {
        1 => Some(1920),
        2 => Some(2560),
        3 => Some(3840),
        _ => None,
    }
}

/// Contrast Adaptive Sharpening (CAS) in parallel across image rows.
/// Enhances text and UI edges proportionally to local contrast without ringing halos.
fn apply_cas(img: &mut RgbaImage, strength: f32) {
    let (w, h) = img.dimensions();
    if w < 3 || h < 3 || strength <= 0.0 {
        return;
    }
    let src = img.as_raw().clone();
    let stride = (w as usize) * 4;
    let peak = -1.0 / (8.0 - 3.0 * strength.clamp(0.0, 1.0));

    img.as_mut()
        .par_chunks_mut(stride)
        .enumerate()
        .for_each(|(y, row)| {
            if y == 0 || y + 1 >= h as usize {
                return;
            }
            for x in 1..(w as usize - 1) {
                let idx = (y * stride) + x * 4;
                let n = idx - stride;
                let s = idx + stride;
                let w_i = idx - 4;
                let e_i = idx + 4;

                for c in 0..3 {
                    let center = src[idx + c] as f32 / 255.0;
                    let up = src[n + c] as f32 / 255.0;
                    let down = src[s + c] as f32 / 255.0;
                    let left = src[w_i + c] as f32 / 255.0;
                    let right = src[e_i + c] as f32 / 255.0;

                    let min_v = center.min(up).min(down).min(left).min(right);
                    let max_v = center.max(up).max(down).max(left).max(right).max(1e-5);
                    let amp = ((min_v.min(1.0 - max_v)) / max_v).max(0.0).sqrt();
                    let w_coef = amp * peak;

                    let num = (up + down + left + right) * w_coef + center;
                    let den = 1.0 + 4.0 * w_coef;
                    let out = (num / den).clamp(0.0, 1.0);
                    row[x * 4 + c] = (out * 255.0).round() as u8;
                }
            }
        });
}

fn process_image(path: &Path, cfg: &ScreenshotConfig) -> Result<(), String> {
    if !cfg.processing_enabled || cfg.processing_scope == 2 {
        return Ok(());
    }
    let marker_path = path.with_extension("macw1y_done");
    if marker_path.exists() {
        return Ok(());
    }

    let dyn_im = image::open(path).map_err(|e| format!("open image: {e}"))?;
    let mut rgba = dyn_im.to_rgba8();
    let (src_w, src_h) = rgba.dimensions();
    if src_w == 0 || src_h == 0 {
        return Ok(());
    }

    let mut out_rgba = if let Some(target_edge) = target_long_edge(cfg.processing_target) {
        let cur_long = src_w.max(src_h);
        if cur_long < target_edge {
            let scale = (target_edge as f64 / cur_long as f64).min(8.0);
            let dst_w = ((src_w as f64 * scale).round() as u32).max(2);
            let dst_h = ((src_h as f64 * scale).round() as u32).max(2);

            let src_img = Image::from_vec_u8(src_w, src_h, rgba.into_raw(), PixelType::U8x4)
                .map_err(|e| format!("src image: {e}"))?;
            let mut dst_img = Image::new(dst_w, dst_h, PixelType::U8x4);

            let filter = match cfg.processing_algorithm {
                1 => FilterType::CatmullRom,
                _ => FilterType::Lanczos3,
            };
            let opts = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(filter));
            let mut resizer = Resizer::new();
            resizer
                .resize(&src_img, &mut dst_img, Some(&opts))
                .map_err(|e| format!("resize: {e}"))?;

            let mut resized = RgbaImage::from_raw(dst_w, dst_h, dst_img.into_vec())
                .ok_or("failed to build resized RgbaImage")?;

            let cas_strength = if cfg.processing_algorithm == 2 { 0.85 } else { 0.55 };
            apply_cas(&mut resized, cas_strength);
            resized
        } else {
            if cfg.processing_algorithm == 2 {
                apply_cas(&mut rgba, 0.5);
            }
            rgba
        }
    } else {
        if cfg.processing_algorithm == 2 {
            apply_cas(&mut rgba, 0.5);
        }
        rgba
    };

    if cfg.keep_original {
        let orig_bak = path.with_extension("orig.png");
        if !orig_bak.exists() {
            let _ = fs::copy(path, orig_bak);
        }
    }

    let (ext, fmt) = match cfg.image_format {
        1 => ("jpg", ImageFormat::Jpeg),
        2 => ("webp", ImageFormat::WebP),
        _ => ("png", ImageFormat::Png),
    };

    let out_path = path.with_extension(ext);
    let tmp_path = out_path.with_extension(format!("{ext}.tmp"));
    {
        let file = fs::File::create(&tmp_path).map_err(|e| format!("create tmp: {e}"))?;
        let mut writer = BufWriter::new(file);
        if fmt == ImageFormat::Jpeg {
            let rgb = DynamicImage::ImageRgba8(std::mem::take(&mut out_rgba)).to_rgb8();
            let mut enc = JpegEncoder::new_with_quality(&mut writer, cfg.image_quality.clamp(70, 100));
            enc.encode_image(&rgb).map_err(|e| format!("jpeg encode: {e}"))?;
        } else {
            DynamicImage::ImageRgba8(out_rgba)
                .write_to(&mut writer, fmt)
                .map_err(|e| format!("image encode: {e}"))?;
        }
    }
    fs::rename(&tmp_path, &out_path).map_err(|e| format!("rename: {e}"))?;
    if out_path != path {
        let _ = fs::remove_file(path);
    }
    let _ = fs::write(&marker_path, b"1");
    Ok(())
}

fn has_ffmpeg_encoder(name: &str) -> bool {
    Command::new("ffmpeg")
        .args(["-hide_banner", "-encoders"])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).contains(name))
        .unwrap_or(false)
}

fn process_video(path: &Path, audio_file: Option<&Path>, cfg: &ScreenshotConfig) -> Result<(), String> {
    if !cfg.processing_enabled || cfg.processing_scope == 1 {
        return Ok(());
    }
    let marker_path = path.with_extension("macw1y_done");
    if marker_path.exists() {
        return Ok(());
    }

    if cfg.keep_original {
        let orig_bak = path.with_extension("orig.mkv");
        if !orig_bak.exists() {
            let _ = fs::copy(path, orig_bak);
        }
    }

    let (ext, muxer) = match cfg.video_container {
        1 => ("webm", "webm"),
        2 => ("mkv", "matroska"),
        _ => ("mp4", "mp4"),
    };

    let fps = if cfg.video_fps == 1 { "30" } else { "60" };
    let vcodec = match cfg.video_codec {
        1 => "libvpx-vp9",
        2 => {
            if has_ffmpeg_encoder("av1_nvenc") {
                "av1_nvenc"
            } else if has_ffmpeg_encoder("libsvtav1") {
                "libsvtav1"
            } else {
                "libx264"
            }
        }
        _ => {
            if has_ffmpeg_encoder("h264_nvenc") {
                "h264_nvenc"
            } else {
                "libx264"
            }
        }
    };

    let scale_flags = if cfg.processing_algorithm == 1 {
        "bicubic"
    } else {
        "lanczos"
    };
    let vf = if let Some(target_edge) = target_long_edge(cfg.processing_target) {
        format!(
            "scale=w='if(gt(iw,ih),max(iw,{target_edge}),-2)':h='if(gt(iw,ih),-2,max(ih,{target_edge}))':flags={scale_flags},scale=trunc(iw/2)*2:trunc(ih/2)*2,cas=0.5"
        )
    } else {
        "scale=trunc(iw/2)*2:trunc(ih/2)*2,cas=0.35".to_string()
    };

    let out_path = path.with_extension(ext);
    let tmp_path = out_path.with_extension(format!("{ext}.tmp"));

    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(path);

    if let Some(wav) = audio_file {
        if wav.is_file() {
            cmd.arg("-i").arg(wav);
        }
    }

    cmd.args(["-vf", &vf, "-r", fps, "-c:v", vcodec, "-pix_fmt", "yuv420p"]);
    if vcodec == "h264_nvenc" || vcodec == "av1_nvenc" {
        cmd.args(["-preset", "p4", "-cq", "20"]);
    } else if vcodec == "libx264" {
        cmd.args(["-preset", "fast", "-crf", "18"]);
    }

    if audio_file.is_some_and(|w| w.is_file()) {
        if ext == "webm" {
            cmd.args(["-c:a", "libopus"]);
        } else {
            cmd.args(["-c:a", "aac", "-b:a", "192k"]);
        }
    }
    if ext == "mp4" {
        cmd.args(["-movflags", "+faststart"]);
    }
    cmd.args(["-f", muxer]).arg(&tmp_path);

    let status = cmd.status().map_err(|e| format!("ffmpeg spawn: {e}"))?;
    if !status.success() {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("ffmpeg exited with {}", status));
    }

    fs::rename(&tmp_path, &out_path).map_err(|e| format!("rename video: {e}"))?;
    if out_path != path {
        let _ = fs::remove_file(path);
    }
    let _ = fs::write(&marker_path, b"1");
    Ok(())
}

fn is_image_file(p: &Path) -> bool {
    matches!(
        p.extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("png" | "jpg" | "jpeg" | "webp")
    )
}

fn is_video_file(p: &Path) -> bool {
    matches!(
        p.extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("webm" | "mp4" | "mkv")
    )
}

fn process_file(path: &Path, audio_file: Option<&Path>) {
    if !path.is_file() {
        return;
    }
    let fname = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    if fname.ends_with(".tmp") || fname.contains(".orig.") || fname.ends_with(".macw1y_done") {
        return;
    }
    let cfg = load_config();
    if is_image_file(path) {
        if let Err(e) = process_image(path, &cfg) {
            eprintln!("[mac-screenshot-process] image error ({}): {e}", path.display());
        }
    } else if is_video_file(path) {
        if let Err(e) = process_video(path, audio_file, &cfg) {
            eprintln!("[mac-screenshot-process] video error ({}): {e}", path.display());
        }
    }
}

fn run_pick_folder() -> i32 {
    if let Ok(out) = Command::new("zenity")
        .args(["--file-selection", "--directory", "--title=Select Folder"])
        .output()
    {
        if out.status.success() {
            print!("{}", String::from_utf8_lossy(&out.stdout));
            return 0;
        }
        return 1;
    }
    1
}

fn run_record_audio(out_path: &str, mic: Option<&str>, sys_audio: bool) -> i32 {
    let mic_clean = mic.map(str::trim).filter(|s| !s.is_empty());
    if mic_clean.is_none() && !sys_audio {
        return 1;
    }
    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
    match (mic_clean, sys_audio) {
        (Some(m), true) => {
            cmd.args(["-f", "pulse", "-i", m, "-f", "pulse", "-i", "@DEFAULT_MONITOR@"]);
            cmd.args(["-filter_complex", "amix=inputs=2:duration=longest"]);
        }
        (Some(m), false) => {
            cmd.args(["-f", "pulse", "-i", m]);
        }
        (None, true) => {
            cmd.args(["-f", "pulse", "-i", "@DEFAULT_MONITOR@"]);
        }
        (None, false) => return 1,
    }
    cmd.arg(out_path);
    let _err = cmd.exec();
    1
}

fn run_daemon() {
    let cfg = load_config();
    let scr_dir = expand_home(&cfg.screenshots_dir);
    let vid_dir = expand_home(&cfg.screencasts_dir);
    let _ = fs::create_dir_all(&scr_dir);
    let _ = fs::create_dir_all(&vid_dir);

    let (tx, rx) = mpsc::channel();
    let mut watcher = RecommendedWatcher::new(
        move |res| {
            if let Ok(ev) = res {
                let _ = tx.send(ev);
            }
        },
        NotifyConfig::default(),
    )
    .expect("create inotify watcher");

    let _ = watcher.watch(&scr_dir, RecursiveMode::NonRecursive);
    let _ = watcher.watch(&vid_dir, RecursiveMode::NonRecursive);
    eprintln!(
        "[mac-screenshot-process] Rust daemon watching {} and {}",
        scr_dir.display(),
        vid_dir.display()
    );

    let recent = Mutex::new(HashSet::<PathBuf>::new());
    for ev in rx.iter() {
        if matches!(ev.kind, EventKind::Create(_) | EventKind::Modify(_)) {
            for p in ev.paths {
                if !is_image_file(&p) || p.extension().is_none() {
                    continue;
                }
                {
                    let mut guard = recent.lock().unwrap();
                    if !guard.insert(p.clone()) {
                        continue;
                    }
                }
                let p_clone = p.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(120));
                    let start = Instant::now();
                    let mut last_len = 0u64;
                    while start.elapsed() < Duration::from_secs(3) {
                        let len = fs::metadata(&p_clone).map(|m| m.len()).unwrap_or(0);
                        if len > 0 && len == last_len {
                            break;
                        }
                        last_len = len;
                        std::thread::sleep(Duration::from_millis(80));
                    }
                    process_file(&p_clone, None);
                });
            }
        }
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("mac-screenshot-process {} (rust)", env!("CARGO_PKG_VERSION"));
        return;
    }

    let mut file_arg: Option<PathBuf> = None;
    let mut audio_arg: Option<PathBuf> = None;
    let mut out_arg: Option<String> = None;
    let mut mic_arg: Option<String> = None;
    let mut play_shutter = false;
    let mut pick_folder = false;
    let mut record_audio = false;
    let mut sys_audio = false;
    let mut daemon = false;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--file" | "-f" if i + 1 < args.len() => {
                i += 1;
                file_arg = Some(PathBuf::from(&args[i]));
            }
            "--audio-file" if i + 1 < args.len() => {
                i += 1;
                audio_arg = Some(PathBuf::from(&args[i]));
            }
            "--out" if i + 1 < args.len() => {
                i += 1;
                out_arg = Some(args[i].clone());
            }
            "--mic" if i + 1 < args.len() => {
                i += 1;
                mic_arg = Some(args[i].clone());
            }
            "--play-shutter" => play_shutter = true,
            "--pick-folder" => pick_folder = true,
            "--record-audio" => record_audio = true,
            "--system-audio" => sys_audio = true,
            "--daemon" => daemon = true,
            _ => {}
        }
        i += 1;
    }

    if play_shutter {
        play_shutter_sound();
    }
    if pick_folder {
        std::process::exit(run_pick_folder());
    }
    if record_audio {
        let out = out_arg.unwrap_or_else(|| "/tmp/mac_audio.wav".to_string());
        std::process::exit(run_record_audio(&out, mic_arg.as_deref(), sys_audio));
    }
    if daemon {
        run_daemon();
        return;
    }
    if let Some(p) = file_arg {
        process_file(&p, audio_arg.as_deref());
    }
}
