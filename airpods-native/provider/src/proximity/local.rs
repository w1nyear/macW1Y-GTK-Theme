// SPDX-License-Identifier: AGPL-3.0-only
// The paired identity stays in memory across a supervised link closing.
// Only another instance of this exact executable may enroll the live pair.
use super::Keys;
use std::{
    io::{self, BufRead, Read, Write},
    os::unix::{fs::MetadataExt, net::{UnixListener, UnixStream}},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use zeroize::Zeroizing;

fn endpoint() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var_os("XDG_RUNTIME_DIR")?).join("airpods-native-proximity.sock"))
}

fn peer_matches(stream: &UnixStream) -> bool {
    let Ok(peer) = rustix::net::sockopt::socket_peercred(stream) else {return false};
    let Ok(me) = std::fs::metadata("/proc/self/exe") else {return false};
    let Ok(other) = std::fs::metadata(format!("/proc/{}/exe", peer.pid.as_raw_nonzero())) else {return false};
    me.ino() == other.ino() && me.dev() == other.dev() && peer.uid.as_raw() == me.uid()
}

pub fn enroll(frame: &[u8]) -> Option<()> {
    let keys = Keys::from_response(frame)?;
    let mut stream = UnixStream::connect(endpoint()?).ok()?;
    if !peer_matches(&stream) {return None}
    stream.set_write_timeout(Some(Duration::from_millis(100))).ok()?;
    stream.write_all(keys.bytes()).ok()
}

pub fn serve() -> io::Result<()> {
    let socket = endpoint().ok_or(io::ErrorKind::NotFound)?;
    if UnixStream::connect(&socket).is_ok() {return Err(io::ErrorKind::AddrInUse.into())}
    if socket.exists() {std::fs::remove_file(&socket)?;}
    let listener = UnixListener::bind(&socket)?;
    let enrolled = Arc::new(Mutex::new(None));
    let target = enrolled.clone();
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            if !peer_matches(&stream) {continue}
            if stream.set_read_timeout(Some(Duration::from_millis(250))).is_err() {continue}
            let mut bytes = Zeroizing::new([0u8;32]);
            if stream.read_exact(&mut *bytes).is_ok() {
                if let Some(keys) = Keys::checked(bytes) {
                    let mut active = target.lock().unwrap();
                    if active.is_none() { eprintln!("Paired proximity ready"); }
                    *active = Some(keys);
                }
            }
        }
    });
    for line in io::stdin().lock().lines() {
        let line = line?;
        let request = serde_json::from_str::<(String, Vec<u8>)>(&line).ok();
        let result = request.and_then(|(address, data)| {
            let locked = enrolled.lock().ok()?;
            let reading = locked.as_ref()?.read(address.parse().ok()?, &data)?;
            Some(reading.levels)
        });
        println!("{}",serde_json::to_string(&result)?);
        io::stdout().flush()?;
    }
    std::fs::remove_file(socket)
}
