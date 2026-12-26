use std::env;
use std::ffi::{CStr, CString};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::raw::{c_char, c_int, c_ulong, c_void};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::{Duration, Instant};

const MAX_SLOTS: usize = 16;

const EV_SYN: u16 = 0x00;
const EV_KEY: u16 = 0x01;
const EV_ABS: u16 = 0x03;
const SYN_REPORT: u16 = 0;

const ABS_MT_SLOT: u16 = 0x2f;
const ABS_MT_POSITION_X: u16 = 0x35;
const ABS_MT_POSITION_Y: u16 = 0x36;
const ABS_MT_TRACKING_ID: u16 = 0x39;

const BTN_TOOL_TRIPLETAP: u16 = 0x14e;
const BTN_TOOL_QUADTAP: u16 = 0x14f;

const KEY_LEFTCTRL: u16 = 29;
const KEY_C: u16 = 46;
const KEY_V: u16 = 47;
const KEY_LEFTMETA: u16 = 125;

const BUS_USB: u16 = 0x03;

const O_RDONLY: c_int = 0;
const O_WRONLY: c_int = 1;
const O_NONBLOCK: c_int = 0o4000;
const POLLIN: i16 = 0x0001;
const POLLERR: i16 = 0x0008;
const POLLHUP: i16 = 0x0010;
const POLLNVAL: i16 = 0x0020;
const SIGPIPE: c_int = 13;
const SIG_IGN: usize = 1;

const UI_DEV_CREATE: c_ulong = 0x5501;
const UI_DEV_SETUP: c_ulong = 0x405c_5503;
const UI_SET_EVBIT: c_ulong = 0x4004_5564;
const UI_SET_KEYBIT: c_ulong = 0x4004_5565;

#[inline]
fn eviocgname(len: usize) -> c_ulong {
    0x8000_4506 | ((len as c_ulong) << 16)
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct InputEvent {
    tv_sec: i64,
    tv_usec: i64,
    type_: u16,
    code: u16,
    value: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct InputId {
    bustype: u16,
    vendor: u16,
    product: u16,
    version: u16,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct UinputSetup {
    id: InputId,
    name: [u8; 80],
    ff_effects_max: u32,
}

#[repr(C)]
struct PollFd {
    fd: c_int,
    events: i16,
    revents: i16,
}

#[link(name = "c")]
extern "C" {
    fn open(pathname: *const c_char, flags: c_int, ...) -> c_int;
    fn close(fd: c_int) -> c_int;
    fn read(fd: c_int, buf: *mut c_void, count: usize) -> isize;
    fn write(fd: c_int, buf: *const c_void, count: usize) -> isize;
    fn ioctl(fd: c_int, request: c_ulong, ...) -> c_int;
    fn poll(fds: *mut PollFd, nfds: c_ulong, timeout: c_int) -> c_int;
    fn signal(signum: c_int, handler: usize) -> usize;
    fn getuid() -> u32;
}

#[derive(Clone, Copy, Default)]
struct SlotData {
    active: bool,
    x: i32,
    y: i32,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum GestureMode {
    Idle,
    PendingTri,
    Drag,
    AltTab,
    Overview,
    PinchDone,
}

#[derive(Clone, Copy)]
struct TouchpadConfig {
    drag_mode: i32,
    copy_paste_enabled: bool,
    gesture_delay_ms: i64,
}

impl Default for TouchpadConfig {
    fn default() -> Self {
        Self {
            drag_mode: 0,
            copy_paste_enabled: true,
            gesture_delay_ms: 250,
        }
    }
}

fn read_touchpad_config() -> TouchpadConfig {
    let mut cfg = TouchpadConfig::default();
    let home = env::var("HOME").ok();
    let conf_path = if let Some(ref h) = home {
        if h != "/root" {
            format!("{h}/.config/mac-touchpad.conf")
        } else if Path::new("/etc/mac-touchpad.conf").exists() {
            "/etc/mac-touchpad.conf".to_string()
        } else {
            "/usr/share/mactheme/mac-touchpad.conf".to_string()
        }
    } else if Path::new("/etc/mac-touchpad.conf").exists() {
        "/etc/mac-touchpad.conf".to_string()
    } else {
        "/usr/share/mactheme/mac-touchpad.conf".to_string()
    };

    if let Ok(f) = File::open(&conf_path) {
        for line in BufReader::new(f).lines().map_while(Result::ok) {
            if line.contains("drag_mode=normal") {
                cfg.drag_mode = 1;
            } else if line.contains("drag_mode=fullscreen") {
                cfg.drag_mode = 0;
            } else if line.contains("copy_paste_enabled=0") {
                cfg.copy_paste_enabled = false;
            } else if line.contains("copy_paste_enabled=1") {
                cfg.copy_paste_enabled = true;
            } else if let Some(rest) = line.trim().strip_prefix("gesture_delay_ms=") {
                if let Ok(val) = rest.parse::<i64>() {
                    cfg.gesture_delay_ms = val.clamp(50, 1000);
                }
            }
        }
    }
    cfg
}

fn emit_event(fd: c_int, type_: u16, code: u16, val: i32) {
    let ie = InputEvent {
        tv_sec: 0,
        tv_usec: 0,
        type_,
        code,
        value: val,
    };
    unsafe {
        let _ = write(
            fd,
            (&ie as *const InputEvent).cast::<c_void>(),
            std::mem::size_of::<InputEvent>(),
        );
    }
}

fn emit_syn(fd: c_int) {
    emit_event(fd, EV_SYN, SYN_REPORT, 0);
}

fn emit_key_combo(uinput_fd: c_int, modifier: u16, key: u16) {
    if uinput_fd < 0 {
        return;
    }
    emit_event(uinput_fd, EV_KEY, modifier, 1);
    emit_syn(uinput_fd);
    std::thread::sleep(Duration::from_micros(6000));
    emit_event(uinput_fd, EV_KEY, key, 1);
    emit_syn(uinput_fd);
    std::thread::sleep(Duration::from_micros(8000));
    emit_event(uinput_fd, EV_KEY, key, 0);
    emit_syn(uinput_fd);
    std::thread::sleep(Duration::from_micros(6000));
    emit_event(uinput_fd, EV_KEY, modifier, 0);
    emit_syn(uinput_fd);
}

struct ShellSocket {
    stream: Option<UnixStream>,
    last_attempt: Option<Instant>,
}

impl ShellSocket {
    fn new() -> Self {
        Self {
            stream: None,
            last_attempt: None,
        }
    }

    fn ensure_connected(&mut self) {
        if self.stream.is_some() {
            return;
        }
        let now = Instant::now();
        if let Some(prev) = self.last_attempt {
            if now.duration_since(prev) < Duration::from_millis(500) {
                return;
            }
        }
        self.last_attempt = Some(now);

        let mut sock_path = String::new();
        if let Ok(rt) = env::var("XDG_RUNTIME_DIR") {
            if !rt.is_empty() {
                let cand = format!("{rt}/mac_touchpad.sock");
                if Path::new(&cand).exists() {
                    sock_path = cand;
                }
            }
        }

        if sock_path.is_empty() {
            if Path::new("/run/user/1000/mac_touchpad.sock").exists() {
                sock_path = "/run/user/1000/mac_touchpad.sock".to_string();
            } else if let Ok(entries) = fs::read_dir("/run/user") {
                for ent in entries.flatten() {
                    let name = ent.file_name();
                    let name_str = name.to_string_lossy();
                    if name_str
                        .chars()
                        .next()
                        .is_some_and(|c| ('1'..='9').contains(&c))
                    {
                        let cand = format!("/run/user/{name_str}/mac_touchpad.sock");
                        if Path::new(&cand).exists() {
                            sock_path = cand;
                            break;
                        }
                    }
                }
            }
        }

        if sock_path.is_empty() {
            let uid = unsafe { getuid() };
            sock_path = format!("/run/user/{uid}/mac_touchpad.sock");
        }

        if let Ok(stream) = UnixStream::connect(&sock_path) {
            let _ = stream.set_nonblocking(true);
            eprintln!("[mac-touchpad-daemon] Connected to GNOME Shell socket: {sock_path}");
            self.stream = Some(stream);
        }
    }

    fn send(&mut self, msg: &str) {
        self.ensure_connected();
        if let Some(ref mut s) = self.stream {
            if s.write_all(msg.as_bytes()).is_err() {
                self.stream = None;
            }
        }
    }

    fn check_incoming(&mut self, uinput_fd: c_int) {
        self.ensure_connected();
        let mut buf = [0u8; 256];
        let mut drop_conn = false;
        if let Some(ref mut s) = self.stream {
            match s.read(&mut buf) {
                Ok(0) => drop_conn = true,
                Ok(n) => {
                    let text = String::from_utf8_lossy(&buf[..n]);
                    if text.contains("CMD_COPY") {
                        eprintln!("[mac-touchpad-daemon] Executing hardware Ctrl+C (Copy)");
                        emit_key_combo(uinput_fd, KEY_LEFTCTRL, KEY_C);
                    } else if text.contains("CMD_PASTE") {
                        eprintln!("[mac-touchpad-daemon] Executing hardware Ctrl+V (Paste)");
                        emit_key_combo(uinput_fd, KEY_LEFTCTRL, KEY_V);
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {}
                Err(_) => drop_conn = true,
            }
        }
        if drop_conn {
            self.stream = None;
        }
    }
}

fn open_touchpad_device() -> c_int {
    let Ok(entries) = fs::read_dir("/dev/input") else {
        return -1;
    };
    for ent in entries.flatten() {
        let name = ent.file_name();
        let name_str = name.to_string_lossy();
        if !name_str.starts_with("event") {
            continue;
        }
        let path = format!("/dev/input/{name_str}");
        let Ok(cpath) = CString::new(path) else {
            continue;
        };
        let fd = unsafe { open(cpath.as_ptr(), O_RDONLY | O_NONBLOCK) };
        if fd < 0 {
            continue;
        }
        let mut dev_name = [0u8; 256];
        let rc = unsafe { ioctl(fd, eviocgname(dev_name.len()), dev_name.as_mut_ptr()) };
        if rc >= 0 {
            if let Ok(cstr) = CStr::from_bytes_until_nul(&dev_name) {
                let s = cstr.to_string_lossy();
                if s.contains("Touchpad") || s.contains("touchpad") || s.contains("TOUCHPAD") {
                    return fd;
                }
            }
        }
        unsafe { close(fd) };
    }
    -1
}

fn create_uinput_device() -> c_int {
    let Ok(cpath) = CString::new("/dev/uinput") else {
        return -1;
    };
    let fd = unsafe { open(cpath.as_ptr(), O_WRONLY | O_NONBLOCK) };
    if fd < 0 {
        return -1;
    }
    unsafe {
        ioctl(fd, UI_SET_EVBIT, EV_KEY as c_int);
        ioctl(fd, UI_SET_KEYBIT, KEY_LEFTCTRL as c_int);
        ioctl(fd, UI_SET_KEYBIT, KEY_C as c_int);
        ioctl(fd, UI_SET_KEYBIT, KEY_V as c_int);
        ioctl(fd, UI_SET_KEYBIT, KEY_LEFTMETA as c_int);

        let mut us = UinputSetup {
            id: InputId {
                bustype: BUS_USB,
                vendor: 0x1234,
                product: 0x5678,
                version: 0,
            },
            name: [0u8; 80],
            ff_effects_max: 0,
        };
        let dev_name = b"macW1Y Virtual Touchpad Drag Device";
        us.name[..dev_name.len()].copy_from_slice(dev_name);

        if ioctl(fd, UI_DEV_SETUP, &us as *const UinputSetup) < 0 {
            close(fd);
            return -1;
        }
        if ioctl(fd, UI_DEV_CREATE) < 0 {
            close(fd);
            return -1;
        }
    }
    fd
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("mac-touchpad-daemon {} (rust)", env!("CARGO_PKG_VERSION"));
        return;
    }

    unsafe {
        signal(SIGPIPE, SIG_IGN);
    }

    let mut touch_fd = open_touchpad_device();
    if touch_fd < 0 {
        eprintln!("[mac-touchpad-daemon] No touchpad in /dev/input, waiting for one");
        while touch_fd < 0 {
            std::thread::sleep(std::time::Duration::from_secs(10));
            touch_fd = open_touchpad_device();
        }
    }

    let uinput_fd = create_uinput_device();
    if uinput_fd < 0 {
        eprintln!("[mac-touchpad-daemon] Warning: /dev/uinput access failed, continuing without virtual device");
    }

    eprintln!("[mac-touchpad-daemon] Started successfully (Rust). Listening on touchpad...");

    let start_epoch = Instant::now();
    let now_ms = || start_epoch.elapsed().as_millis() as i64;

    let mut config = read_touchpad_config();
    let mut sock = ShellSocket::new();

    let mut slots = [SlotData::default(); MAX_SLOTS];
    let mut current_slot: usize = 0;
    let mut current_mode = GestureMode::Idle;

    let mut tripletap = false;
    let mut quadrap = false;
    let mut quad_down_time: i64 = 0;
    let mut last_quad_tap_time: i64 = 0;
    let mut last_quad_event_time: i64 = -1000;
    let mut quad_start_x: i32 = 0;
    let mut quad_start_y: i32 = 0;
    let mut quad_max_dist: i32 = 0;

    let mut tri_down_time: i64 = 0;
    let mut tri_down_x: i32 = 0;
    let mut tri_down_y: i32 = 0;
    let mut tri_initial_spread: f64 = 0.0;
    let mut tri_start_slots_captured = false;
    let mut drag_last_x: i32 = 0;
    let mut drag_last_y: i32 = 0;
    let mut drag_accum_x: f64 = 0.0;
    let mut drag_accum_y: f64 = 0.0;
    let mut alttab_last_x: i32 = 0;
    let mut alttab_accum_x: i32 = 0;
    let mut last_alttab_step_time: i64 = 0;

    let mut ev = InputEvent::default();
    let ev_size = std::mem::size_of::<InputEvent>();

    loop {
        sock.check_incoming(uinput_fd);

        let n = unsafe { read(touch_fd, (&mut ev as *mut InputEvent).cast::<c_void>(), ev_size) };
        if n < ev_size as isize {
            let mut pfd = PollFd {
                fd: touch_fd,
                events: POLLIN,
                revents: 0,
            };
            unsafe {
                poll(&mut pfd as *mut PollFd, 1, 15);
            }
            if pfd.revents & (POLLERR | POLLHUP | POLLNVAL) != 0 {
                // Unplugged: poll() now returns at once, looping would take a full core.
                eprintln!("[mac-touchpad-daemon] Touchpad disconnected, restarting");
                return;
            }
            continue;
        }

        if ev.type_ == EV_ABS {
            if ev.code == ABS_MT_SLOT {
                if ev.value >= 0 && (ev.value as usize) < MAX_SLOTS {
                    current_slot = ev.value as usize;
                }
            } else if ev.code == ABS_MT_TRACKING_ID {
                slots[current_slot].active = ev.value != -1;
            } else if ev.code == ABS_MT_POSITION_X {
                slots[current_slot].x = ev.value;
            } else if ev.code == ABS_MT_POSITION_Y {
                slots[current_slot].y = ev.value;
            }
        } else if ev.type_ == EV_KEY {
            if ev.code == BTN_TOOL_QUADTAP {
                quadrap = ev.value != 0;
                let now = now_ms();
                last_quad_event_time = now;

                if quadrap {
                    quad_down_time = now;
                    quad_max_dist = 0;

                    if current_mode == GestureMode::Drag {
                        sock.send("DRAG_END\n");
                    } else if current_mode == GestureMode::AltTab {
                        sock.send("ALTTAB_END\n");
                    }
                    current_mode = GestureMode::Idle;
                    drag_accum_x = 0.0;
                    drag_accum_y = 0.0;

                    let (mut count, mut sum_x, mut sum_y) = (0, 0, 0);
                    for s in &slots {
                        if s.active {
                            sum_x += s.x;
                            sum_y += s.y;
                            count += 1;
                        }
                    }
                    if count > 0 {
                        quad_start_x = sum_x / count;
                        quad_start_y = sum_y / count;
                    }
                } else {
                    let duration = now - quad_down_time;
                    if (30..=450).contains(&duration) && quad_max_dist < 180 {
                        let since_last = now - last_quad_tap_time;
                        if last_quad_tap_time > 0 && since_last <= 400 {
                            eprintln!("[mac-touchpad-daemon] 4-finger DOUBLE tap detected!");
                            sock.send("4FG_DOUBLE_TAP\n");
                            last_quad_tap_time = 0;
                        } else {
                            eprintln!("[mac-touchpad-daemon] 4-finger SINGLE tap detected!");
                            sock.send("4FG_TAP\n");
                            last_quad_tap_time = now;
                        }
                    }
                }
            } else if ev.code == BTN_TOOL_TRIPLETAP {
                tripletap = ev.value != 0;
                let now = now_ms();

                if tripletap {
                    if now - last_quad_event_time >= 180 && !quadrap {
                        config = read_touchpad_config();
                        current_mode = GestureMode::PendingTri;
                        tri_down_time = now;
                        tri_start_slots_captured = false;
                        sock.send("TRI_DOWN\n");

                        let (mut count, mut sum_x, mut sum_y) = (0, 0, 0);
                        for s in &slots {
                            if s.active {
                                sum_x += s.x;
                                sum_y += s.y;
                                count += 1;
                            }
                        }
                        if count > 0 {
                            tri_down_x = sum_x / count;
                            tri_down_y = sum_y / count;
                        } else {
                            tri_down_x = 0;
                            tri_down_y = 0;
                        }
                    }
                } else {
                    if current_mode == GestureMode::Drag {
                        eprintln!("[mac-touchpad-daemon] 3-finger DRAG ended");
                        sock.send("DRAG_END\n");
                    } else if current_mode == GestureMode::AltTab {
                        eprintln!("[mac-touchpad-daemon] 3-finger ALTTAB ended");
                        sock.send("ALTTAB_END\n");
                    }
                    sock.send("TRI_UP\n");
                    current_mode = GestureMode::Idle;
                    tri_start_slots_captured = false;
                    drag_accum_x = 0.0;
                    drag_accum_y = 0.0;
                }
            }
        } else if ev.type_ == EV_SYN && ev.code == SYN_REPORT {
            let now = now_ms();

            if quadrap {
                let (mut count, mut sum_x, mut sum_y) = (0, 0, 0);
                for s in &slots {
                    if s.active {
                        sum_x += s.x;
                        sum_y += s.y;
                        count += 1;
                    }
                }
                if count > 0 {
                    let cx = sum_x / count;
                    let cy = sum_y / count;
                    let dist = ((cx - quad_start_x) as f64).hypot((cy - quad_start_y) as f64) as i32;
                    if dist > quad_max_dist {
                        quad_max_dist = dist;
                    }
                }
            }

            if tripletap && !quadrap && (now - last_quad_event_time >= 180) {
                let mut xs = [0i32; 3];
                let mut ys = [0i32; 3];
                let mut found = 0usize;
                for s in &slots {
                    if s.active {
                        xs[found] = s.x;
                        ys[found] = s.y;
                        found += 1;
                        if found == 3 {
                            break;
                        }
                    }
                }

                if found == 3 {
                    let min_x = *xs.iter().min().unwrap();
                    let max_x = *xs.iter().max().unwrap();
                    let min_y = *ys.iter().min().unwrap();
                    let max_y = *ys.iter().max().unwrap();
                    let span_x = max_x - min_x;
                    let span_y = max_y - min_y;

                    let d01 = ((xs[0] - xs[1]) as f64).hypot((ys[0] - ys[1]) as f64);
                    let d12 = ((xs[1] - xs[2]) as f64).hypot((ys[1] - ys[2]) as f64);
                    let d02 = ((xs[0] - xs[2]) as f64).hypot((ys[0] - ys[2]) as f64);
                    let current_spread = (d01 + d12 + d02) / 3.0;

                    let centroid_x = (xs[0] + xs[1] + xs[2]) / 3;
                    let centroid_y = (ys[0] + ys[1] + ys[2]) / 3;

                    if !tri_start_slots_captured {
                        tri_down_x = centroid_x;
                        tri_down_y = centroid_y;
                        tri_initial_spread = current_spread;
                        tri_start_slots_captured = true;
                    }

                    let delta_x_start = centroid_x - tri_down_x;
                    let delta_y_start = centroid_y - tri_down_y;
                    let elapsed = now - tri_down_time;

                    let mut idx = [0usize, 1, 2];
                    idx.sort_by_key(|&i| ys[i]);
                    let (it, im, ib) = (idx[0], idx[1], idx[2]);
                    let area = 0.5
                        * (((xs[it] - xs[im]) as f64) * ((ys[ib] - ys[im]) as f64)
                            - ((xs[ib] - xs[im]) as f64) * ((ys[it] - ys[im]) as f64))
                            .abs();

                    let is_horizontal_row = span_x >= 70
                        && (span_y <= (span_x as f64 * 0.45) as i32 || span_y <= 90)
                        && (area <= 0.20 * ((span_x as f64) * (span_y as f64) + 1000.0)
                            || span_y <= 65);

                    let is_vertical_column =
                        span_y >= 300 && span_x <= (span_y as f64 * 0.35) as i32;

                    if current_mode == GestureMode::PendingTri {
                        if config.copy_paste_enabled && tri_start_slots_captured {
                            if tri_initial_spread >= 140.0
                                && ((current_spread <= tri_initial_spread * 0.70)
                                    || (tri_initial_spread - current_spread >= 110.0))
                            {
                                current_mode = GestureMode::PinchDone;
                                eprintln!(
                                    "[mac-touchpad-daemon] 3-finger PINCH IN -> Copy (init={tri_initial_spread:.1}, curr={current_spread:.1})"
                                );
                                sock.send("CMD_COPY\n");
                                emit_key_combo(uinput_fd, KEY_LEFTCTRL, KEY_C);
                            }

                            if tri_initial_spread <= 400.0
                                && current_mode == GestureMode::PendingTri
                                && ((current_spread >= tri_initial_spread * 1.35)
                                    || (current_spread - tri_initial_spread >= 110.0))
                            {
                                current_mode = GestureMode::PinchDone;
                                eprintln!(
                                    "[mac-touchpad-daemon] 3-finger PINCH OUT -> Paste (init={tri_initial_spread:.1}, curr={current_spread:.1})"
                                );
                                sock.send("CMD_PASTE\n");
                                emit_key_combo(uinput_fd, KEY_LEFTCTRL, KEY_V);
                            }
                        }

                        if current_mode == GestureMode::PendingTri && is_horizontal_row {
                            if delta_y_start <= -35 {
                                current_mode = GestureMode::Overview;
                                eprintln!(
                                    "[mac-touchpad-daemon] HORIZONTAL ROW -> OVERVIEW_OPEN (dy={delta_y_start}, span_x={span_x}, span_y={span_y})"
                                );
                                sock.send("OVERVIEW_OPEN\n");
                            } else if delta_y_start >= 35 {
                                current_mode = GestureMode::Overview;
                                eprintln!(
                                    "[mac-touchpad-daemon] HORIZONTAL ROW -> OVERVIEW_CLOSE (dy={delta_y_start}, span_x={span_x}, span_y={span_y})"
                                );
                                sock.send("OVERVIEW_CLOSE\n");
                            }
                        }

                        if current_mode == GestureMode::PendingTri
                            && is_vertical_column
                            && delta_x_start.abs() >= 40
                        {
                            current_mode = GestureMode::AltTab;
                            alttab_last_x = centroid_x;
                            alttab_accum_x = 0;
                            last_alttab_step_time = now;
                            eprintln!(
                                "[mac-touchpad-daemon] VERTICAL COLUMN -> ALTTAB_START (span_y={span_y}, span_x={span_x}, dx={delta_x_start})"
                            );
                            sock.send("ALTTAB_START\n");
                        }

                        if current_mode == GestureMode::PendingTri {
                            let is_circle_formation = !is_horizontal_row
                                && !is_vertical_column
                                && span_x >= 35
                                && span_y >= 35
                                && area >= 250.0
                                && tri_initial_spread > 0.0
                                && current_spread >= tri_initial_spread * 0.68
                                && current_spread <= tri_initial_spread * 1.32;

                            if is_circle_formation {
                                let dist = (delta_x_start as f64).hypot(delta_y_start as f64) as i32;
                                if (dist >= 20 && elapsed >= 50)
                                    || (dist >= 12 && elapsed >= config.gesture_delay_ms)
                                {
                                    current_mode = GestureMode::Drag;
                                    drag_last_x = centroid_x;
                                    drag_last_y = centroid_y;
                                    drag_accum_x = 0.0;
                                    drag_accum_y = 0.0;
                                    eprintln!(
                                        "[mac-touchpad-daemon] 3-finger CIRCLE MOVE CONFIRMED (span_x={span_x}, span_y={span_y}, area={area:.0}, spread={current_spread:.1}, dist={dist})"
                                    );
                                    sock.send(&format!("DRAG_START {centroid_x} {centroid_y}\n"));
                                }
                            }
                        }
                    }

                    if current_mode == GestureMode::Drag {
                        let dx = centroid_x - drag_last_x;
                        let dy = centroid_y - drag_last_y;
                        if dx != 0 || dy != 0 {
                            let scale_x = if config.drag_mode == 0 {
                                1920.0 / 3815.0 * 1.45
                            } else {
                                0.65
                            };
                            let scale_y = if config.drag_mode == 0 {
                                1080.0 / 2377.0 * 1.45
                            } else {
                                0.65
                            };
                            drag_accum_x += (dx as f64) * scale_x;
                            drag_accum_y += (dy as f64) * scale_y;
                            let mx = drag_accum_x.round() as i32;
                            let my = drag_accum_y.round() as i32;
                            if mx != 0 || my != 0 {
                                sock.send(&format!("DRAG_MOVE {mx} {my}\n"));
                                drag_accum_x -= mx as f64;
                                drag_accum_y -= my as f64;
                            }
                            drag_last_x = centroid_x;
                            drag_last_y = centroid_y;
                        }
                    } else if current_mode == GestureMode::AltTab {
                        let dx = centroid_x - alttab_last_x;
                        alttab_accum_x += dx;
                        alttab_last_x = centroid_x;

                        if alttab_accum_x >= 260 && (now - last_alttab_step_time >= 110) {
                            sock.send("ALTTAB_STEP +1\n");
                            alttab_accum_x = 0;
                            last_alttab_step_time = now;
                        } else if alttab_accum_x <= -260 && (now - last_alttab_step_time >= 110) {
                            sock.send("ALTTAB_STEP -1\n");
                            alttab_accum_x = 0;
                            last_alttab_step_time = now;
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_default_config_bounds() {
        let cfg = TouchpadConfig::default();
        assert_eq!(cfg.drag_mode, 0);
        assert!(cfg.copy_paste_enabled);
        assert_eq!(cfg.gesture_delay_ms, 250);
    }

    #[test]
    fn test_input_event_size() {
        assert_eq!(std::mem::size_of::<InputEvent>(), 24);
        assert_eq!(std::mem::size_of::<UinputSetup>(), 92);
    }
}
