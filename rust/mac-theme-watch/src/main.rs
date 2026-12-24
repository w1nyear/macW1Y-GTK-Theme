use std::env;
use std::path::Path;
use std::process::Command;
use zbus::blocking::{Connection, MessageIterator};
use zbus::MatchRule;

fn spawn_if_exists(candidates: &[&str], arg: Option<&str>) {
    for p in candidates {
        if Path::new(p).is_file() {
            let mut cmd = Command::new(p);
            if let Some(a) = arg {
                cmd.arg(a);
            }
            let _ = cmd.spawn();
            return;
        }
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("mac-theme-watch {} (rust)", env!("CARGO_PKG_VERSION"));
        return;
    }

    let Ok(conn) = Connection::session() else {
        eprintln!("[mac-theme-watch] Failed to connect to session D-Bus");
        std::process::exit(1);
    };

    let rule = MatchRule::builder()
        .msg_type(zbus::message::Type::Signal)
        .interface("ca.desrt.dconf.Writer")
        .expect("valid interface")
        .member("Notify")
        .expect("valid member")
        .build();

    let Ok(iter) = MessageIterator::for_match_rule(rule, &conn, Some(32)) else {
        eprintln!("[mac-theme-watch] Failed to subscribe to dconf Notify signals");
        std::process::exit(1);
    };

    println!("[mac-theme-watch] Theme sync listener active (Rust).");
    for msg in iter.flatten() {
        if let Ok((prefix, changes, _tag)) = msg.body().deserialize::<(String, Vec<String>, String)>() {
            let touches = |needle: &str| {
                prefix.contains(needle) || changes.iter().any(|c| format!("{prefix}{c}").contains(needle))
            };
            if touches("/org/gnome/desktop/interface/color-scheme") {
                let exe_sync = env::current_exe()
                    .ok()
                    .and_then(|p| p.parent().map(|d| d.join("mac-theme-sync")));
                let exe_sync_str = exe_sync.as_ref().and_then(|p| p.to_str());
                let mut candidates = vec!["/usr/local/bin/mac-theme-sync"];
                if let Some(s) = exe_sync_str {
                    candidates.push(s);
                }
                spawn_if_exists(&candidates, None);
                spawn_if_exists(&["/usr/local/bin/mac-leftbar-wallpaper"], None);
            } else if touches("/org/gnome/desktop/background/picture-uri") {
                spawn_if_exists(&["/usr/local/bin/mac-leftbar-wallpaper"], None);
            }
        }
    }
}
