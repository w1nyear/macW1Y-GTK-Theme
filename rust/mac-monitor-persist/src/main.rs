use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use zbus::blocking::Connection;
use zbus::zvariant::{OwnedValue, Value};
use zbus::MatchRule;

const BUS_NAME: &str = "org.gnome.Mutter.DisplayConfig";
const OBJECT_PATH: &str = "/org/gnome/Mutter/DisplayConfig";
const INTERFACE: &str = "org.gnome.Mutter.DisplayConfig";
const APPLY_METHOD_PERSISTENT: u32 = 2;

type MonitorSpec = (String, String, String, String);
type ModeInfo = (String, i32, i32, f64, f64, Vec<f64>, HashMap<String, OwnedValue>);
type MonitorEntry = (MonitorSpec, Vec<ModeInfo>, HashMap<String, OwnedValue>);
type LogicalMonitorEntry = (
    i32,
    i32,
    f64,
    u32,
    bool,
    Vec<MonitorSpec>,
    HashMap<String, OwnedValue>,
);
type CurrentState = (
    u32,
    Vec<MonitorEntry>,
    Vec<LogicalMonitorEntry>,
    HashMap<String, OwnedValue>,
);

#[derive(Debug, Clone, Serialize, Deserialize)]
struct MonitorConfigEntry {
    connector: String,
    mode_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LogicalMonitorProfile {
    x: i32,
    y: i32,
    scale: f64,
    transform: u32,
    primary: bool,
    monitors: Vec<MonitorConfigEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DisplayProfile {
    fingerprint: String,
    connected_monitors: Vec<String>,
    #[serde(default = "default_layout_mode")]
    layout_mode: i32,
    logical_monitors: Vec<LogicalMonitorProfile>,
    #[serde(default)]
    saved_at: u64,
}

fn default_layout_mode() -> i32 {
    1
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct ProfileStore {
    #[serde(default)]
    profiles: BTreeMap<String, DisplayProfile>,
}

fn default_profile_path() -> PathBuf {
    if let Ok(p) = env::var("MACW1Y_MONITOR_PROFILES") {
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    let home = env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    PathBuf::from(home)
        .join(".config")
        .join("mac-styling")
        .join("monitor-profiles.json")
}

fn compute_hardware_fingerprint(monitors: &[MonitorEntry]) -> (String, Vec<String>) {
    let mut ids: Vec<String> = monitors
        .iter()
        .map(|mon| {
            let (c, v, p, s) = &mon.0;
            format!("{c}|{v}|{p}|{s}")
        })
        .collect();
    ids.sort();
    let joined = ids.join("\n");
    let digest = Sha256::digest(joined.as_bytes());
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    (hex[..16].to_string(), ids)
}

fn prop_is_true(props: &HashMap<String, OwnedValue>, key: &str) -> bool {
    props
        .get(key)
        .and_then(|v| bool::try_from(v).ok())
        .unwrap_or(false)
}

fn extract_current_modes(monitors: &[MonitorEntry]) -> HashMap<String, String> {
    let mut current = HashMap::new();
    for mon in monitors {
        let connector = &mon.0 .0;
        let modes = &mon.1;
        for m in modes {
            if prop_is_true(&m.6, "is-current") {
                current.insert(connector.clone(), m.0.clone());
                break;
            }
        }
        if !current.contains_key(connector) {
            for m in modes {
                if prop_is_true(&m.6, "is-preferred") {
                    current.insert(connector.clone(), m.0.clone());
                    break;
                }
            }
        }
        if !current.contains_key(connector) {
            if let Some(first) = modes.first() {
                current.insert(connector.clone(), first.0.clone());
            }
        }
    }
    current
}

fn snapshot_layout(state: &CurrentState) -> DisplayProfile {
    let (_serial, monitors, logical_monitors, props) = state;
    let (fp, monitor_ids) = compute_hardware_fingerprint(monitors);
    let mode_map = extract_current_modes(monitors);

    let mut saved_logical = Vec::new();
    for lm in logical_monitors {
        let (x, y, scale, transform, primary, lm_monitors, _) = lm;
        let mut entries = Vec::new();
        for spec in lm_monitors {
            if let Some(mode_id) = mode_map.get(&spec.0) {
                entries.push(MonitorConfigEntry {
                    connector: spec.0.clone(),
                    mode_id: mode_id.clone(),
                });
            }
        }
        if !entries.is_empty() {
            saved_logical.push(LogicalMonitorProfile {
                x: *x,
                y: *y,
                scale: *scale,
                transform: *transform,
                primary: *primary,
                monitors: entries,
            });
        }
    }

    let layout_mode = props
        .get("layout-mode")
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(1);

    let saved_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    DisplayProfile {
        fingerprint: fp,
        connected_monitors: monitor_ids,
        layout_mode,
        logical_monitors: saved_logical,
        saved_at,
    }
}

fn layouts_match(a: &DisplayProfile, b: &DisplayProfile) -> bool {
    if a.logical_monitors.len() != b.logical_monitors.len() {
        return false;
    }
    fn norm(lms: &[LogicalMonitorProfile]) -> Vec<(i32, i32, i64, u32, bool, Vec<(String, String)>)> {
        let mut out: Vec<_> = lms
            .iter()
            .map(|lm| {
                let mut mons: Vec<(String, String)> = lm
                    .monitors
                    .iter()
                    .map(|m| (m.connector.clone(), m.mode_id.clone()))
                    .collect();
                mons.sort();
                (
                    lm.x,
                    lm.y,
                    (lm.scale * 1000.0).round() as i64,
                    lm.transform,
                    lm.primary,
                    mons,
                )
            })
            .collect();
        out.sort();
        out
    }
    norm(&a.logical_monitors) == norm(&b.logical_monitors)
}

fn load_profiles(path: &Path) -> ProfileStore {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_profiles(path: &Path, store: &ProfileStore) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    fs::write(&tmp, json).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    Ok(())
}

fn fetch_current_state(conn: &Connection) -> Result<CurrentState, String> {
    let msg = conn
        .call_method(Some(BUS_NAME), OBJECT_PATH, Some(INTERFACE), "GetCurrentState", &())
        .map_err(|e| e.to_string())?;
    msg.body().deserialize::<CurrentState>().map_err(|e| e.to_string())
}

type ApplyMonitorTuple = (String, String, HashMap<String, Value<'static>>);
type ApplyLogicalTuple = (i32, i32, f64, u32, bool, Vec<ApplyMonitorTuple>);

fn apply_monitors_config(
    conn: &Connection,
    serial: u32,
    saved: &DisplayProfile,
    current_monitors: &[MonitorEntry],
) -> Result<bool, String> {
    let mut available: HashMap<&str, HashSet<&str>> = HashMap::new();
    for mon in current_monitors {
        let modes: HashSet<&str> = mon.1.iter().map(|m| m.0.as_str()).collect();
        available.insert(mon.0 .0.as_str(), modes);
    }

    let mut logical_arg: Vec<ApplyLogicalTuple> = Vec::new();
    for lm in &saved.logical_monitors {
        let mut mon_configs: Vec<ApplyMonitorTuple> = Vec::new();
        for m in &lm.monitors {
            let Some(modes) = available.get(m.connector.as_str()) else {
                return Ok(false);
            };
            let mode_id = if modes.contains(m.mode_id.as_str()) {
                m.mode_id.clone()
            } else if let Some(first) = modes.iter().min() {
                (*first).to_string()
            } else {
                return Ok(false);
            };
            mon_configs.push((m.connector.clone(), mode_id, HashMap::new()));
        }
        if !mon_configs.is_empty() {
            logical_arg.push((lm.x, lm.y, lm.scale, lm.transform, lm.primary, mon_configs));
        }
    }

    if logical_arg.is_empty() {
        return Ok(false);
    }

    let empty_props: HashMap<String, Value<'static>> = HashMap::new();
    conn.call_method(
        Some(BUS_NAME),
        OBJECT_PATH,
        Some(INTERFACE),
        "ApplyMonitorsConfig",
        &(serial, APPLY_METHOD_PERSISTENT, logical_arg, empty_props),
    )
    .map_err(|e| e.to_string())?;

    Ok(true)
}

fn cmd_save(profile_path: &Path, conn: &Connection) -> i32 {
    let state = match fetch_current_state(conn) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("mac-monitor-persist: save failed: {e}");
            return 1;
        }
    };
    let profile = snapshot_layout(&state);
    if profile.logical_monitors.is_empty() {
        eprintln!("mac-monitor-persist: no active logical monitors to save.");
        return 1;
    }
    let mut store = load_profiles(profile_path);
    let fp = profile.fingerprint.clone();
    let count = profile.logical_monitors.len();
    store.profiles.insert(fp.clone(), profile);
    if let Err(e) = save_profiles(profile_path, &store) {
        eprintln!("mac-monitor-persist: save failed: {e}");
        return 1;
    }
    println!("Saved monitor profile {fp} ({count} logical display(s)).");
    0
}

fn cmd_restore(profile_path: &Path, conn: &Connection) -> i32 {
    let store = load_profiles(profile_path);
    let state = match fetch_current_state(conn) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("mac-monitor-persist: restore failed: {e}");
            return 1;
        }
    };
    let current = snapshot_layout(&state);
    let Some(saved) = store.profiles.get(&current.fingerprint) else {
        println!(
            "No saved profile for hardware fingerprint {}; keeping current layout.",
            current.fingerprint
        );
        return 0;
    };
    if layouts_match(&current, saved) {
        println!(
            "Monitor layout already matches saved profile {}.",
            current.fingerprint
        );
        return 0;
    }
    match apply_monitors_config(conn, state.0, saved, &state.1) {
        Ok(true) => {
            println!("Restored monitor profile {}.", current.fingerprint);
            0
        }
        Ok(false) => {
            eprintln!(
                "mac-monitor-persist: saved profile {} is incompatible with current modes.",
                current.fingerprint
            );
            1
        }
        Err(e) => {
            eprintln!("mac-monitor-persist: restore failed: {e}");
            1
        }
    }
}

fn cmd_status(profile_path: &Path, conn: &Connection) -> i32 {
    let state = match fetch_current_state(conn) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("mac-monitor-persist: status failed: {e}");
            return 1;
        }
    };
    let current = snapshot_layout(&state);
    let store = load_profiles(profile_path);
    println!("Profile store: {}", profile_path.display());
    println!("Current hardware fingerprint: {}", current.fingerprint);
    println!(
        "Connected monitors: {}",
        current.connected_monitors.join(", ")
    );
    println!("Active logical displays: {}", current.logical_monitors.len());
    println!("Saved profiles: {}", store.profiles.len());
    for (fp, prof) in &store.profiles {
        println!(
            "  - {fp}: {} logical display(s) [{}]",
            prof.logical_monitors.len(),
            prof.connected_monitors.join(", ")
        );
    }
    0
}

fn cmd_watch(profile_path: &Path, debounce_ms: u64, conn: &Connection) -> i32 {
    let _ = cmd_restore(profile_path, conn);

    let rule = MatchRule::builder()
        .msg_type(zbus::message::Type::Signal)
        .interface(INTERFACE)
        .expect("valid interface")
        .member("MonitorsChanged")
        .expect("valid member")
        .build();

    let iter = match zbus::blocking::MessageIterator::for_match_rule(rule, conn, Some(16)) {
        Ok(it) => it,
        Err(e) => {
            eprintln!("mac-monitor-persist: failed to subscribe to MonitorsChanged: {e}");
            return 1;
        }
    };

    let (tx, rx) = mpsc::channel::<()>();
    thread::spawn(move || {
        for msg in iter {
            if msg.is_ok() {
                let _ = tx.send(());
            }
        }
    });

    println!(
        "Watching {} for MonitorsChanged (debounce={}ms)...",
        INTERFACE, debounce_ms
    );

    let debounce = Duration::from_millis(debounce_ms);
    let mut pending_save_at: Option<Instant> = None;

    loop {
        let timeout = pending_save_at
            .map(|t| t.saturating_duration_since(Instant::now()))
            .unwrap_or_else(|| Duration::from_secs(3600));

        match rx.recv_timeout(timeout) {
            Ok(()) => {
                pending_save_at = Some(Instant::now() + debounce);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if pending_save_at.take().is_some() {
                    let _ = cmd_save(profile_path, conn);
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    0
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("mac-monitor-persist {} (rust)", env!("CARGO_PKG_VERSION"));
        return;
    }

    let mut cmd = "status".to_string();
    let mut profile_path = default_profile_path();
    let mut debounce_ms: u64 = 1500;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "save" | "restore" | "watch" | "status" => {
                cmd = args[i].clone();
            }
            "--profile-file" if i + 1 < args.len() => {
                i += 1;
                profile_path = PathBuf::from(&args[i]);
            }
            "--debounce-ms" if i + 1 < args.len() => {
                i += 1;
                if let Ok(v) = args[i].parse::<u64>() {
                    debounce_ms = v;
                }
            }
            _ => {}
        }
        i += 1;
    }

    let conn = match Connection::session() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("mac-monitor-persist: unable to connect to session D-Bus: {e}");
            std::process::exit(1);
        }
    };

    let code = match cmd.as_str() {
        "save" => cmd_save(&profile_path, &conn),
        "restore" => cmd_restore(&profile_path, &conn),
        "watch" => cmd_watch(&profile_path, debounce_ms, &conn),
        _ => cmd_status(&profile_path, &conn),
    };
    std::process::exit(code);
}
