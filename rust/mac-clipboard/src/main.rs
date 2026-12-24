use std::env;
use zbus::blocking::Connection;

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("mac-clipboard {} (rust)", env!("CARGO_PKG_VERSION"));
        return;
    }

    let Ok(conn) = Connection::session() else {
        return;
    };

    let _ = conn.call_method(
        Some("org.gnome.Shell"),
        "/org/gnome/Shell/Extensions/EvalHelper",
        Some("org.gnome.Shell.Extensions.EvalHelper"),
        "Eval",
        &("globalThis.toggleMacClipboard ? globalThis.toggleMacClipboard() : 'not loaded'",),
    );
}
