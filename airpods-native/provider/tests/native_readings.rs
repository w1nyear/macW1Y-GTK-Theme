#[path="../src/proximity/wire.rs"]
mod wire;
#[path="../src/wear_projection.rs"]
mod wear_projection;
#[path="../src/battery_projection.rs"]
mod battery_projection;

use wire::Keys;
#[path="../src/proximity/local.rs"]
mod local;

#[test]
fn worker_process() {
    if std::env::var_os("NATIVE_FIXTURE_WORKER").is_some() {
        local::serve().unwrap();
    }
}

#[test]
fn paired_worker_recognises_fixture() {
    use std::io::{BufRead,BufReader,Write};
    use std::process::{Command,Stdio};
    use std::time::Duration;
    let temp=tempfile::tempdir().unwrap();
    let mut child=Command::new(std::env::current_exe().unwrap())
        .args(["--exact","worker_process","--nocapture"])
        .env("NATIVE_FIXTURE_WORKER","1")
        .env("XDG_RUNTIME_DIR",temp.path())
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let mut input=child.stdin.take().unwrap();
    let mut reader=BufReader::new(child.stdout.take().unwrap());
    for _ in 0..100 {
        if temp.path().join("airpods-native-proximity.sock").exists(){break}
        std::thread::sleep(Duration::from_millis(10));
    }
    let status=Command::new(std::env::current_exe().unwrap())
        .args(["--exact","fixture_sender"])
        .env("NATIVE_FIXTURE_SENDER","1")
        .env("XDG_RUNTIME_DIR",temp.path()).status().unwrap();
    assert!(status.success());
    let packet=[7,25,1,0x14,0x20,0x20,0,0,0,0,0,0xb6,0xb9,0xb5,0xd9,0xf7,0x99,0x1c,
                0x9b,0x29,0xb0,0x6d,0x3d,0x77,0x76,0xf4,0x1b];
    writeln!(input,"{}",serde_json::json!(["51:52:53:6B:EC:81",packet])).unwrap();
    drop(input);
    let mut line=String::new();
    while reader.read_line(&mut line).unwrap()!=0 {}
    assert!(child.wait().unwrap().success());
    assert!(line.contains("[[47,false],[90,true],null]"));
}

#[test]
fn fixture_sender() {
    if std::env::var_os("NATIVE_FIXTURE_SENDER").is_some() {
        local::enroll(&wire::tests::response()).unwrap();
    }
}
