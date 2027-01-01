//! One virtual input per explicit request. No profile switches, output nodes,
//! disk buffers, or changes to the default input. All child pipes are private.
mod playout;
use super::{Packet, Phase, framing};
use anyhow::{Context, Result, bail, ensure};
use playout::Playout;
use std::{process::Stdio, time::Instant};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, Command},
    sync::{mpsc, watch},
    time::{Duration, timeout},
};
use zeroize::{Zeroize, Zeroizing};

type Events = mpsc::Sender<Phase>;
type Packets = mpsc::Receiver<Packet>;

fn source(reusable: bool) -> Result<Child> {
    // pw-cat uses fread on stdin. Disable read-ahead so queued PCM can be
    // discarded on pause without recreating the app's selected source.
    // A suspended pw-cat can keep its input node after a killed provider.
    // Terminate it on parent exit even if it never reads EOF on stdin.
    let mut command = Command::new("/usr/bin/setpriv");
    command.args(["--pdeathsig", "KILL", "--"]);
    if reusable {
        command.args(["stdbuf", "-i0"]);
    }
    command.arg("pw-cat");
    // On PipeWire 1.6 a shared driver can keep an unlinked leaf running.
    // A dedicated link group lets the source pause when the last reader leaves.
    Ok(command
        .args([
            "-p",
            "-v",
            "--raw",
            "--format=s16",
            "--channels=1",
            "--rate=64000",
            "--latency=20ms",
            "--target=0",
            "-P",
            r#"{ media.class = Audio/Source node.virtual = true node.name = PlasmaPods_HD
              node.description = "AirPods Pro HD" node.link-group = PlasmaPods_HD priority.session = 1
              adapter.auto-port-config = { mode = dsp monitor = false position = preserve } }"#,
            "-",
        ])
        .env("LC_ALL", "C")
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .stdout(Stdio::null())
        .kill_on_drop(true)
        .spawn()?)
}

// Experimental explicit laboratory only; does not alter the normal decoder.
const STOCK_DECODER_ARGS: &[&str] = &[
    "-nostdin",
    "-v",
    "error",
    "-xerror",
    "-protocol_whitelist",
    "pipe",
    "-f",
    "flv",
    "-probesize",
    "32",
    "-analyzeduration",
    "1",
    "-i",
    "pipe:0",
    "-map",
    "0:a:0",
    "-af",
    "asetrate=64000",
    "-ac",
    "1",
    "-f",
    "s16le",
    "-flush_packets",
    "1",
    "pipe:1",
];

fn checked_lab_executable(uid: u32, file: &std::path::Path) -> std::io::Result<()> {
    use std::os::unix::fs::MetadataExt;
    let denied = || std::io::Error::new(std::io::ErrorKind::PermissionDenied,
        "private FDK lab decoder unavailable");
    let dir = file.parent().ok_or_else(denied)?;
    let runtime = dir.parent().ok_or_else(denied)?;
    if uid == 0 || file.canonicalize()? != file {
        return Err(denied());
    }
    for p in [runtime, dir] {
        let m = p.symlink_metadata()?;
        if !m.is_dir() || m.uid() != uid || m.mode() & 0o7777 != 0o700 {
            return Err(denied());
        }
    }
    let m = file.symlink_metadata()?;
    if !m.is_file() || m.uid() != uid || m.mode() & 0o7777 != 0o700 {
        return Err(denied());
    }
    Ok(())
}

fn decoder_plan(
    use_lab: bool,
    uid: u32,
    check: impl FnOnce(u32, &std::path::Path) -> std::io::Result<()>,
) -> std::io::Result<(std::path::PathBuf, &'static [&'static str])> {
    if !use_lab {
        return Ok(("ffmpeg".into(), STOCK_DECODER_ARGS));
    }
    if uid == 0 {
        return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied,
            "private FDK lab decoder unavailable"));
    }
    let path = std::path::PathBuf::from(format!("/run/user/{uid}/plasmapods-fdk-lab/flv-eld-pcm"));
    check(uid, &path)?;
    Ok((path, &[]))
}

fn decoder() -> Result<Child> {
    use std::os::unix::fs::MetadataExt;
    let opt_in = std::env::var_os("PLASMAPODS_EXPERIMENTAL_FDK_LAB")
        .as_deref() == Some(std::ffi::OsStr::new("1"));
    let uid = if opt_in { std::fs::metadata("/proc/self")?.uid() } else { 0 };
    let (executable, args) = decoder_plan(opt_in, uid, checked_lab_executable)?;
    Ok(Command::new(executable)
        .args(args)
        .env_remove("FFREPORT")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?)
}

pub async fn run(
    packets: Packets,
    events: Events,
    protect: Option<bluer::Address>,
    demand: Option<watch::Sender<bool>>,
) -> Result<Phase> {
    let sleep = timeout(Duration::from_secs(3), sleep_signals())
        .await
        .context("logind timeout")?
        .context("logind unavailable")?;
    tokio::select! {
        biased;
        result = wait_for_sleep(sleep) => result.map(|()| Phase::Off),
        result = async {
            let policy = super::autoswitch::acquire(protect).await;
            serve(packets, events, policy.ready, demand).await
        } => result,
    }
}

async fn wait_for_sleep(
    mut signals: impl futures_util::Stream<Item = zbus::Message> + Unpin,
) -> Result<()> {
    use futures_util::StreamExt;
    while let Some(signal) = signals.next().await {
        let starting = signal.body().deserialize::<bool>()?;
        if starting {
            return Ok(());
        }
    }
    bail!("logind unavailable")
}

async fn sleep_signals() -> Result<zbus::proxy::SignalStream<'static>> {
    let bus = zbus::Connection::system().await?;
    let manager = zbus::Proxy::new(
        &bus,
        "org.freedesktop.login1",
        "/org/freedesktop/login1",
        "org.freedesktop.login1.Manager",
    )
    .await?;
    let sleep = manager.receive_signal("PrepareForSleep").await?;
    ensure!(!manager.get_property::<bool>("PreparingForSleep").await?);
    Ok(sleep)
}

async fn serve(
    mut packets: Packets,
    events: Events,
    ready: Phase,
    demand: Option<watch::Sender<bool>>,
) -> Result<Phase> {
    let mut pw = source(demand.is_some()).context("pw-cat unavailable")?;
    let mut lines = BufReader::new(pw.stderr.take().context("Missing events")?).lines();
    let mut output = pw.stdin.take().context("Missing source")?;
    // Only the state of this child counts. Fail closed on unknown output formats.
    wait_for_consumer(&mut lines, &events, ready)
        .await
        .context("PipeWire source unavailable")?;
    loop {
        tokio::select! {
            biased;
            result = wait_for_transition(&mut lines, "streaming -> paused") => result?,
            result = transfer(&mut output, &mut packets, &events, demand.as_ref()) => return result,
        }
        let Some(demand) = &demand else {
            return Ok(Phase::Off);
        };
        // A short-lived app can leave before the session processes Starting.
        demand.send_replace(false);
        // Keep the source and WirePlumber guard, but drop the decoder and
        // ask the transport to stop before accepting a new consumer.
        events.send(ready).await?;
        discard_pcm(&output).context("Could not clear idle microphone")?;
        wait_for_transition(&mut lines, "paused -> streaming").await?;
    }
}

fn discard_pcm(output: &ChildStdin) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    // Open a separate nonblocking reader on our own anonymous pipe. The
    // producer has stopped, and pw-cat must retain its blocking descriptor.
    let reader = tokio::net::unix::pipe::OpenOptions::new()
        .open_receiver(format!("/proc/self/fd/{}", output.as_raw_fd()))?;
    discard_available(std::fs::File::from(reader.into_nonblocking_fd()?))
}

fn discard_available(mut pipe: impl std::io::Read) -> std::io::Result<()> {
    let mut block = Zeroizing::new([0; 4096]);
    loop {
        match pipe.read(&mut block[..]) {
            Ok(0) => return Ok(()),
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => return Ok(()),
            Err(e) => return Err(e),
        }
    }
}

async fn wait_for_transition(
    lines: &mut tokio::io::Lines<impl tokio::io::AsyncBufRead + Unpin>,
    expected: &str,
) -> Result<()> {
    while let Some(line) = lines
        .next_line()
        .await
        .context("PipeWire stream read failed")?
    {
        if transition(&line, expected)? {
            return Ok(());
        }
    }
    bail!("PipeWire source closed")
}

fn transition(line: &str, expected: &str) -> Result<bool> {
    match line.strip_prefix("stream state changed ") {
        Some(state) if state == expected => Ok(true),
        Some(_) => bail!("Unexpected PipeWire stream transition"),
        None => Ok(false),
    }
}

async fn wait_for_consumer(
    lines: &mut tokio::io::Lines<impl tokio::io::AsyncBufRead + Unpin>,
    events: &Events,
    phase: Phase,
) -> Result<()> {
    timeout(Duration::from_secs(3), async {
        while let Some(line) = lines.next_line().await? {
            if line == "stream state changed connecting -> paused" {
                return Ok(());
            }
        }
        bail!("Source closed")
    })
    .await??;
    events.send(phase).await?;
    wait_for_transition(lines, "paused -> streaming").await
}

async fn transfer(
    output: &mut ChildStdin,
    packets: &mut Packets,
    events: &Events,
    demand: Option<&watch::Sender<bool>>,
) -> Result<Phase> {
    let mut ff = decoder().context("FFmpeg unavailable")?;
    let input = ff.stdin.take().context("No decoder input")?;
    let mut pcm = ff.stdout.take().context("No decoder output")?;
    let mut units_sent = None;
    let mut decoded = false;
    let pump = async {
        let mut block = Zeroizing::new([0; BLOCK]);
        let mut playout = Playout::new(Instant::now());
        let mut admitted = Instant::now();
        let mut tick = tokio::time::interval(CADENCE);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            {
                let next = timeout(PCM_TIMEOUT, pcm.read_exact(&mut block[..]));
                tokio::pin!(next);
                loop {
                    tokio::select! {
                        biased;
                        result = &mut next => {
                            if result.is_err() && !decoded {
                                return Ok(Phase::NoAudio);
                            }
                            result.context("PCM timeout")?.context("Decoder stopped")?;
                            break;
                        }
                        _ = tick.tick() => drain(output, &mut playout, &mut admitted).await?,
                    }
                }
            }
            let first = !decoded;
            decoded = true;
            playout.push(&block, queued(output)?, Instant::now());
            drain(output, &mut playout, &mut admitted).await?;
            if first {
                events.send(Phase::Active).await?;
            }
        }
    };
    let feed = async {
        let input = prepare(input, packets, events, demand).await?;
        send_frames(input, packets, units_sent.insert(0)).await
    };
    let result = tokio::select! {
        result = pump => result,
        result = feed => result.map(|()| Phase::Off),
    };
    match (&result, units_sent) {
        (Ok(Phase::NoAudio), None) => {
            eprintln!("HD microphone failed: Decoder startup timeout (first PCM=no)")
        }
        (Ok(Phase::NoAudio), Some(n)) => {
            eprintln!("HD microphone failed: PCM timeout (AAC units sent={n}, first PCM=no)")
        }
        (Err(_), Some(n)) if !decoded => {
            eprintln!("HD microphone startup: AAC units sent={n}, first PCM=no")
        }
        _ => {}
    }
    result
}

const BLOCK: usize = 960; // 480 mono samples at 64 kHz
const CADENCE: Duration = Duration::from_micros(7500);
// A radio gap can outlast a second while PipeWire is still consuming silence.
const PCM_TIMEOUT: Duration = Duration::from_secs(3);
const STALL: Duration = Duration::from_secs(1);

// Bytes still in the pipe. pw-cat's own read-ahead is not counted.
fn queued(output: &impl std::os::fd::AsFd) -> Result<u64> {
    rustix::io::ioctl_fionread(output).context("Audio pipe unavailable")
}

async fn drain(
    output: &mut (impl tokio::io::AsyncWrite + std::os::fd::AsFd + Unpin),
    playout: &mut Playout,
    admitted: &mut Instant,
) -> Result<()> {
    let now = Instant::now();
    let mut waiting = queued(output)?;
    while let Some(pcm) = playout.next(waiting, now) {
        timeout(STALL, output.write_all(&pcm))
            .await
            .context("PipeWire input stalled")?
            .context("PipeWire input closed")?;
        waiting += pcm.len() as u64;
        *admitted = Instant::now();
    }
    ensure!(admitted.elapsed() < STALL, "PipeWire input stalled");
    Ok(())
}

async fn prepare<W: tokio::io::AsyncWrite + std::os::fd::AsFd + Unpin>(
    mut input: W,
    packets: &mut Packets,
    events: &Events,
    demand: Option<&watch::Sender<bool>>,
) -> Result<W> {
    // A cold FFmpeg can take longer to start than the playout queue can hold.
    // Send only the FLV header until FFmpeg reads it. The PCM pump keeps
    // pw-cat supplied with silence and bounds this wait with its first timeout.
    let mut header = Vec::new();
    framing::header(&mut header)?;
    input
        .write_all(&header)
        .await
        .context("Decoder input closed")?;
    while queued(&input)? > 0 {
        tokio::time::sleep(CADENCE).await;
    }

    let start = events.reserve().await?;
    // Discard encoded frames queued before the previous STOP.
    while packets.try_recv().is_ok() {}
    if let Some(demand) = demand {
        demand.send_replace(true);
    }
    start.send(Phase::Starting);

    Ok(input)
}

async fn send_frames(
    mut input: impl tokio::io::AsyncWrite + Unpin,
    packets: &mut Packets,
    units_sent: &mut u64,
) -> Result<()> {
    let mut data = Zeroizing::new(Vec::new());
    let mut index = 0;
    while let Some(packet) = packets.recv().await {
        let units = framing::units(&packet).context("Malformed audio")?;
        for unit in units {
            framing::frame(&mut *data, index, unit)?;
            index += 1;
        }
        input
            .write_all(&data)
            .await
            .context("Decoder input closed")?;
        *units_sent = index;
        data.zeroize();
    }
    Ok(())
}

#[cfg(test)]
#[path = "../../tests/common/microphone_idle.rs"]
mod microphone_idle;

#[cfg(test)]
#[path = "../../tests/common/microphone_sleep.rs"]
mod microphone_sleep;

#[path = "../../tests/common"]
#[cfg(test)]
mod tests {
    use super::*;
    use tokio::time::sleep;

    mod microphone_gap;

    #[tokio::test]
    async fn pipewire_faults_are_not_normal_client_exits() {
        let transitions = b"stream state changed connecting -> paused\nstream state changed paused -> error\nstream state changed paused -> streaming\n";
        let (events, mut rx) = mpsc::channel(4);
        assert!(
            wait_for_consumer(&mut transitions.as_slice().lines(), &events, Phase::Ready)
                .await
                .is_err()
        );
        assert_eq!(rx.recv().await, Some(Phase::Ready));
        let consumer_left = |line: &str| transition(line, "streaming -> paused");
        assert!(consumer_left("stream state changed streaming -> error").is_err());
        assert!(consumer_left("stream state changed streaming -> paused").unwrap());
        assert!(!consumer_left("other output").unwrap());
    }

    // Bytes requested by pw-cat 1.4.2 for four 512-frame reads at 48 kHz
    // from the 64 kHz mono s16 pipe, including resampler startup.
    const READS_48_KHZ: [usize; 4] = [1444, 1366, 1366, 1364];

    #[tokio::test]
    async fn capture_waits_for_the_decoder_to_read_the_header() -> Result<()> {
        let (input, mut decoder) = tokio::net::unix::pipe::pipe()?;
        let (events, mut phases) = mpsc::channel(1);
        let (demand, requested) = watch::channel(false);
        let (sender, mut packets) = mpsc::channel(1);
        let mut header = Vec::new();
        framing::header(&mut header)?;
        let reader = async {
            let mut bytes = vec![0; header.len()];
            let last = bytes.len() - 1;
            tokio::select! {
                phase = phases.recv() => panic!("early capture request: {phase:?}"),
                result = decoder.read_exact(&mut bytes[..last]) => result?,
            };
            // Leave one byte in the pipe across multiple readiness checks.
            assert!(timeout(CADENCE * 3, phases.recv()).await.is_err());
            assert!(!*requested.borrow());
            stream(sender.clone(), 1).await?; // Left over from the previous call.
            decoder.read_exact(&mut bytes[last..]).await?;
            assert_eq!(bytes, header);
            assert_eq!(phases.recv().await, Some(Phase::Starting));
            assert!(*requested.borrow());
            stream(sender, 1).await?;

            // Only the new call's first tag should follow the header.
            let mut expected = Vec::new();
            framing::frame(&mut expected, 0, &[0; 6])?;
            let mut received = Vec::new();
            decoder.read_to_end(&mut received).await?;
            assert_eq!(received, expected);
            Ok::<_, anyhow::Error>(())
        };
        let feed = async {
            let input = prepare(input, &mut packets, &events, Some(&demand)).await?;
            send_frames(input, &mut packets, &mut 0).await
        };
        timeout(Duration::from_secs(1), async {
            tokio::try_join!(feed, reader)
        })
        .await??;
        Ok(())
    }

    #[tokio::test]
    async fn graph_reads_continue_while_the_producer_is_delayed() -> Result<()> {
        let (mut tx, rx) = tokio::net::unix::pipe::pipe()?;
        let mut admitted = Instant::now();
        let mut audio = Playout::new(admitted);
        for _ in 0..16 {
            audio.push(&[32; BLOCK], 0, admitted);
        }
        drain(&mut tx, &mut audio, &mut admitted).await?;
        // Four 512-frame reads at 48 kHz can fall in a 42 ms scheduling gap.
        for n in READS_48_KHZ {
            let mut chunk = vec![0; n];
            assert_eq!(rustix::io::read(&rx, &mut chunk[..])?, n);
            assert_eq!(chunk[n - 1], 32);
        }
        Ok(())
    }

    #[tokio::test]
    async fn priming_keeps_a_full_graph_read_available() -> Result<()> {
        let (mut tx, rx) = tokio::net::unix::pipe::pipe()?;
        let mut admitted = Instant::now();
        let mut audio = Playout::new(admitted);
        for n in READS_48_KHZ {
            drain(&mut tx, &mut audio, &mut admitted).await?;
            let mut chunk = vec![1; n];
            assert_eq!(rustix::io::read(&rx, &mut chunk[..])?, n);
            assert!(chunk.iter().all(|&b| b == 0));
        }
        Ok(())
    }

    #[tokio::test]
    async fn stalled_graph_has_bounded_input_and_times_out() -> Result<()> {
        let (mut tx, mut rx) = tokio::net::unix::pipe::pipe()?;
        let mut admitted = Instant::now();
        let mut audio = Playout::new(admitted);
        for _ in 0..40 {
            audio.push(&[1; BLOCK], queued(&rx)?, Instant::now());
            drain(&mut tx, &mut audio, &mut admitted).await?;
        }
        let queued_before = queued(&rx)?;
        assert!((6 * BLOCK as u64..=7 * BLOCK as u64).contains(&queued_before));
        rx.read_exact(&mut [0; BLOCK]).await?;
        drain(&mut tx, &mut audio, &mut admitted).await?;
        assert!(queued(&rx)? >= queued_before - 8);
        admitted -= STALL;
        let stalled = drain(&mut tx, &mut audio, &mut admitted).await;
        assert!(stalled.unwrap_err().to_string().contains("stalled"));
        Ok(())
    }

    struct Login;
    #[zbus::interface(name = "org.freedesktop.login1.Manager")]
    impl Login {
        #[zbus(property)]
        fn preparing_for_sleep(&self) -> bool {
            false
        }
    }

    async fn suspend(bus: &zbus::Connection) -> Result<()> {
        bus.emit_signal(
            None::<&str>,
            "/org/freedesktop/login1",
            "org.freedesktop.login1.Manager",
            "PrepareForSleep",
            &(true,),
        )
        .await?;
        Ok(())
    }

    async fn check_suspend(bus: &zbus::Connection) -> Result<()> {
        let (_input, packets) = mpsc::channel(8);
        let (events, mut rx) = mpsc::channel(4);
        let worker = tokio::spawn(run(packets, events, None, None));
        assert_eq!(rx.recv().await, Some(Phase::Ready));
        suspend(bus).await?;
        timeout(Duration::from_secs(2), worker).await???;
        Ok(())
    }

    async fn link_consumer() -> Result<()> {
        timeout(Duration::from_secs(2), async {
            loop {
                let status = Command::new("pw-link")
                    .args(["PlasmaPods_HD:capture_MONO", "MicReader:input_MONO"])
                    .stderr(Stdio::null())
                    .status()
                    .await
                    .unwrap();
                if status.success() {
                    break;
                }
                sleep(Duration::from_millis(30)).await;
            }
        })
        .await?;
        Ok(())
    }

    // A linked app reading the virtual source, as a call would.
    async fn consumer(rate: usize) -> Result<Child> {
        let mut command = Command::new("pw-cat");
        if rate == 48000 {
            // Only the private lab reader requests this graph configuration.
            command.env("PIPEWIRE_QUANTUM", "512/48000");
        }
        // With a policy manager, a manual pw-link can race its own routing.
        let managed = std::env::var_os("PLASMAPODS_POLICY_LAB").is_some();
        let target = if managed {
            "--target=PlasmaPods_HD"
        } else {
            "--target=0"
        };
        let reader = command
            .args(["-r", "--raw", &format!("--rate={rate}"), "--channels=1", "--format=s16", target, "-P"])
            .arg("{ node.name = MicReader adapter.auto-port-config = { mode = dsp monitor = false position = preserve } }")
            .arg("-")
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        if !managed {
            link_consumer().await?;
        }
        Ok(reader)
    }

    async fn capture(reader: &mut Child) -> Result<()> {
        let mut samples = [0; 8192];
        let pcm = reader.stdout.as_mut().context("No samples")?;
        timeout(Duration::from_secs(2), pcm.read_exact(&mut samples)).await??;
        Ok(())
    }

    // Synthetic silent packets at the device cadence of 480 samples per 7.5 ms.
    fn stream(input: mpsc::Sender<Packet>, frames: u32) -> tokio::task::JoinHandle<()> {
        tokio::spawn(async move {
            let mut packet = framing::AUDIO.to_vec();
            packet.resize(22, 0);
            packet.extend([0, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0]);
            let mut tick = tokio::time::interval(Duration::from_micros(7500));
            for i in 0..frames {
                tick.tick().await;
                packet[22..26].copy_from_slice(&(i * 480).to_le_bytes());
                if input.send(Zeroizing::new(packet.clone())).await.is_err() {
                    break;
                }
            }
        })
    }

    async fn lab() -> Result<zbus::Connection> {
        ensure!(std::env::var("PLASMAPODS_MIC_LAB")? == std::env::var("PIPEWIRE_RUNTIME_DIR")?);
        ensure!(
            std::env::var("DBUS_SYSTEM_BUS_ADDRESS")? == std::env::var("DBUS_SESSION_BUS_ADDRESS")?
        );
        Ok(zbus::connection::Builder::session()
            .name("org.freedesktop.login1")
            .serve_at("/org/freedesktop/login1", Login)
            .build()
            .await?)
    }

    // Run by scripts/mic-lab only. It creates a private server, no session
    // manager, no hardware nodes, and an independent stereo playback route.
    #[tokio::test]
    #[ignore = "requires scripts/mic-lab's isolated PipeWire"]
    async fn private_source() -> Result<()> {
        let bus = lab().await?;
        let (input, packets) = mpsc::channel(8);
        let (events, mut rx) = mpsc::channel(4);
        let worker = tokio::spawn(run(packets, events, None, None));
        assert_eq!(rx.recv().await, Some(Phase::Ready));
        assert!(
            timeout(Duration::from_millis(100), rx.recv())
                .await
                .is_err()
        );
        let mut reader = consumer(64000).await?;
        assert_eq!(rx.recv().await, Some(Phase::Starting));
        let feed = stream(input, 800);
        assert_eq!(rx.recv().await, Some(Phase::Active));
        capture(&mut reader).await?;
        reader.kill().await?;
        timeout(Duration::from_secs(2), worker).await???;
        feed.await?;
        check_suspend(&bus).await
    }

    // The source stays available between calls. Run by scripts/mic-lab only.
    #[tokio::test]
    #[ignore = "requires scripts/mic-lab's isolated PipeWire"]
    async fn reusable_source() -> Result<()> {
        let bus = lab().await?;
        let (input, packets) = mpsc::channel(8);
        // Like the session, receive each phase before the next one is sent.
        let (events, mut rx) = mpsc::channel(1);
        let (demand, requested) = watch::channel(false);
        let worker = tokio::spawn(run(packets, events, None, Some(demand)));
        assert_eq!(rx.recv().await, Some(Phase::Ready));
        // An app can leave before the AirPods send any audio, after the
        // source has started waiting for samples.
        let mut reader = consumer(64000).await?;
        assert_eq!(rx.recv().await, Some(Phase::Starting));
        assert!(*requested.borrow());
        sleep(Duration::from_millis(300)).await;
        reader.kill().await?;
        assert_eq!(rx.recv().await, Some(Phase::Ready));
        assert!(!*requested.borrow());
        // The second app leaves during a gap longer than the old PCM timeout.
        for frames in [400, 40] {
            let mut reader = consumer(64000).await?;
            assert_eq!(rx.recv().await, Some(Phase::Starting));
            let mut feed = stream(input.clone(), frames);
            assert_eq!(rx.recv().await, Some(Phase::Active));
            capture(&mut reader).await?;
            if frames == 40 {
                (&mut feed).await?;
                sleep(Duration::from_millis(1200)).await;
                assert!(*requested.borrow());
            }
            reader.kill().await?;
            let idle = timeout(Duration::from_secs(1), rx.recv()).await?;
            assert_eq!(idle, Some(Phase::Ready));
            assert!(!*requested.borrow());
            feed.abort();
        }
        suspend(&bus).await?;
        timeout(Duration::from_secs(2), worker).await???;
        Ok(())
    }

    const PACKETS: u32 = 55;

    async fn send_tone(input: &mpsc::Sender<Packet>, jitter_ms: u64) -> Result<()> {
        let mut due = 0;
        let begin = tokio::time::Instant::now();
        for i in 0..PACKETS {
            let mut packet = framing::AUDIO.to_vec();
            packet.resize(22, 0);
            // Four copies of a steady 800 Hz unit (fdk-aac 2.0.3,
            // ELD, mono, SBR off, 24 kb/s, 480 samples). No device data.
            for j in 0..4 {
                packet.extend(((4 * i + j) * 180).to_le_bytes());
                packet.extend([
                    36, 133, 46, 214, 251, 127, 197, 127, 191, 227, 141, 85, 96, 44, 20, 60, 56,
                    207, 40, 231, 50, 243, 146, 92, 115, 25, 69, 169, 154, 102, 202, 135, 58, 86,
                    83, 12, 0,
                ]);
            }
            // Delay every tenth packet, then catch up without losing one.
            let delay = if i > 0 && i % 10 == 0 { jitter_ms } else { 0 };
            due = due.max(u64::from(i) * 30 + delay);
            tokio::time::sleep_until(begin + Duration::from_millis(due)).await;
            input
                .try_send(Zeroizing::new(packet))
                .map_err(|_| anyhow::anyhow!("packet queue full"))?;
        }
        Ok(())
    }

    fn check_tone(pcm: &[u8], rate: usize) -> Result<()> {
        // Each block carries six cycles. Clock correction changes the duration,
        // so count cycles as well as looking for silence between samples.
        let mut active = pcm
            .chunks_exact(2)
            .map(|pair| i16::from_le_bytes([pair[0], pair[1]]))
            .enumerate()
            .filter(|(_, sample)| sample.unsigned_abs() > 300);
        let (first, mut prev) = active.next().context("missing signal")?;
        let mut last = first;
        let mut gaps = 0;
        let mut cycles = u32::from(prev > 0);
        for (i, sample) in active {
            gaps += u32::from(i - last > rate * 3 / 1000); // 3 ms
            cycles += u32::from(prev < 0 && sample > 0);
            last = i;
            prev = sample;
        }
        let length = (last - first) * 1000 / rate;
        eprintln!(
            "cycles={cycles} gaps={gaps} voiced span={length} ms of {} ms",
            PACKETS * 30
        );
        assert_eq!(gaps, 0);
        // Allow for decoder warmup and the fade, less than one whole block.
        assert!(cycles + 5 >= PACKETS * 4 * 6);
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires scripts/mic-lab's isolated PipeWire"]
    async fn continuous_audio() -> Result<()> {
        record_tone(64000).await
    }

    #[tokio::test]
    #[ignore = "requires scripts/mic-lab's isolated PipeWire"]
    async fn continuous_audio_at_48_khz_with_512_frames() -> Result<()> {
        record_tone(48000).await
    }

    async fn record_tone(rate: usize) -> Result<()> {
        let bus = lab().await?;
        let (input, packets) = mpsc::channel(8);
        let (events, mut rx) = mpsc::channel(4);
        let (demand, _) = watch::channel(false);
        let worker = tokio::spawn(run(packets, events, None, Some(demand)));
        assert_eq!(rx.recv().await, Some(Phase::Ready));
        let mut reader = consumer(rate).await?;
        assert_eq!(rx.recv().await, Some(Phase::Starting));
        let mut out = reader.stdout.take().unwrap();
        let recording = tokio::spawn(async move {
            let mut pcm = Vec::new();
            out.read_to_end(&mut pcm).await.map(|_| pcm)
        });
        send_tone(&input, 42).await?;
        assert_eq!(rx.recv().await, Some(Phase::Active));
        sleep(Duration::from_millis(250)).await;
        reader.kill().await?;
        let pcm = recording.await??;
        suspend(&bus).await?;
        timeout(Duration::from_secs(2), worker).await???;
        check_tone(&pcm, rate)
    }
}
