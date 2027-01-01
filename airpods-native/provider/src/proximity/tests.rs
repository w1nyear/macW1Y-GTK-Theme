use super::*;
use std::collections::HashMap;
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
    time::{Duration, Instant},
};
use zbus::{Connection, connection::Builder};

async fn private_daemon() -> (tokio::process::Child, String) {
    let mut daemon = Command::new("dbus-daemon")
        .args(["--session", "--nofork", "--print-address=1"])
        .env("XDG_DATA_DIRS", "/nonexistent")
        .env("XDG_DATA_HOME", "/nonexistent")
        .kill_on_drop(true)
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(daemon.stdout.take().unwrap())
        .read_line(&mut line)
        .await
        .unwrap();
    (daemon, line.trim().to_owned())
}

async fn private_bus() -> (tokio::process::Child, Connection) {
    let (daemon, address) = private_daemon().await;
    let bus = Builder::address(address.as_str()).build().await.unwrap();
    (daemon, bus)
}

type Entry = (String, String);
type Entries = HashMap<Entry, Vec<u8>>;
type Notification = (String, String);
type NoticeArgs = (
    String,
    u32,
    String,
    String,
    String,
    Vec<String>,
    HashMap<String, zbus::OwnedVariant>,
    i32,
);

struct Desktop {
    notices: mpsc::UnboundedSender<Notification>,
    entries: Entries,
}

async fn desktop(bus: &Connection) -> mpsc::UnboundedReceiver<Notification> {
    use futures_util::StreamExt;
    let (notices, rx) = mpsc::unbounded_channel();
    let mut desktop = Desktop {
        notices,
        entries: Entries::new(),
    };
    let mut messages = zbus::MessageStream::from(bus);
    bus.request_name("org.kde.kwalletd6").await.unwrap();
    bus.request_name("org.freedesktop.Notifications")
        .await
        .unwrap();
    let bus = bus.clone();
    tokio::spawn(async move {
        while let Some(Ok(message)) = messages.next().await {
            if message.message_type() == zbus::message::Type::MethodCall {
                desktop.respond(&bus, &message).await.unwrap();
            }
        }
    });
    rx
}

impl Desktop {
    async fn respond(&mut self, bus: &Connection, msg: &zbus::Message) -> zbus::Result<()> {
        let header = msg.header();
        let body = msg.body();
        match header.member().unwrap().as_str() {
            "Notify" => {
                let (_, _, _, title, body, ..) = body.deserialize::<NoticeArgs>()?;
                self.notices.send((title, body)).unwrap();
                bus.reply(&header, &1u32).await
            }
            "localWallet" => bus.reply(&header, &"test").await,
            "open" => bus.reply(&header, &4i32).await,
            "close" => bus.reply(&header, &0i32).await,
            "hasFolder" => bus.reply(&header, &true).await,
            "writeEntry" => {
                let (_, folder, id, value, _) =
                    body.deserialize::<(i32, String, String, Vec<u8>, String)>()?;
                self.entries.insert((folder, id), value);
                bus.reply(&header, &0i32).await
            }
            _ => self.query(bus, msg).await,
        }
    }

    async fn query(&mut self, bus: &Connection, msg: &zbus::Message) -> zbus::Result<()> {
        let header = msg.header();
        let (_, folder, id, _) = msg.body().deserialize::<(i32, String, String, String)>()?;
        let key = (folder, id);
        match header.member().unwrap().as_str() {
            "hasEntry" => bus.reply(&header, &self.entries.contains_key(&key)).await,
            "readEntry" => {
                bus.reply(
                    &header,
                    &self.entries.get(&key).cloned().unwrap_or_default(),
                )
                .await
            }
            "removeEntry" => {
                self.entries.remove(&key);
                bus.reply(&header, &0i32).await
            }
            _ => panic!("Unexpected KWallet operation"),
        }
    }
}

#[tokio::test]
async fn wallet_preserves_keys_across_sessions_and_removes_only_the_selected_pair() {
    use wallet::{Operation::*, access};
    let (_daemon, bus) = private_bus().await;

    let _notices = desktop(&bus).await;
    let first = bluer::Address([1; 6]);
    let second = bluer::Address([2; 6]);
    let keys = wire::Keys::from_response(&wire::tests::response()).unwrap();
    for addr in [first, second] {
        assert!(access(&bus, addr, Load).await.unwrap().is_none());
        access(&bus, addr, Save(&keys)).await.unwrap();
    }
    access(&bus, first, Delete).await.unwrap();
    assert!(access(&bus, first, Load).await.unwrap().is_none());
    assert!(access(&bus, second, Load).await.unwrap().as_ref() == Some(&keys));
}
#[tokio::test]
async fn nearby_notice_omits_unknown_components_and_repeats_cannot_trigger_reconnect() {
    let (_daemon, bus) = private_bus().await;
    let mut rx = desktop(&bus).await;
    let mut history = notice::History::default();
    let reading = wire::Reading {
        levels: [Some((47, false)), Some((90, true)), None],
        free: true,
        lid_open: true,
    };
    let address = bluer::Address([0x51, 0x52, 0x53, 0x6b, 0xec, 0x81]);
    let popup = notice::Popup {
        bus: &bus,
        language: 2,
        name: "<AirPods>",
        connect_generation: Some(1),
    };
    let pair = Pair::simulated(0, plasmapods::Model::lookup("A3048").unwrap());
    let mut active = Settings::default();
    active.targets.insert(
        address,
        Target {
            pair,
            enrollment: 1,
            connect_generation: None,
            lid_popup: false,
        },
    );
    let mut offline = active.clone();
    let target = offline.targets.get_mut(&address).unwrap();
    target.pair.connected = false;
    target.connect_generation = Some(1);
    let mut recent = BTreeMap::new();
    active.transition(offline, &mut recent);
    let interrupted = recent.entry(address).or_default();
    let observation = live(&reading, Instant::now());
    assert!(!interrupted.nearby(&popup, address, observation).await);
    assert!(
        !interrupted
            .nearby(&popup, bluer::Address([2; 6]), observation)
            .await
    );
    assert!(rx.try_recv().is_err());
    assert!(history.nearby(&popup, address, observation).await);
    let (title, body) = tokio::time::timeout(std::time::Duration::from_secs(2), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(title.contains("vicinanze"));
    assert!(body.contains("47%") && body.contains("90%"));
    assert!(!body.contains("Custodia") && !body.contains("<AirPods>"));
    assert!(!history.nearby(&popup, address, observation).await);
    assert!(
        !history
            .nearby(&popup, bluer::Address([2; 6]), observation)
            .await
    );
    assert!(rx.try_recv().is_err());
}

#[tokio::test]
async fn configured_auto_connect_respects_other_pairs_and_manual_disconnect() {
    // bluer reads the system bus address from the environment. Isolate it from parallel tests.
    if std::env::var_os("PLASMAPODS_TEST_BLUEZ").is_none() {
        let (_daemon, address) = private_daemon().await;
        let status = Command::new(std::env::current_exe().unwrap())
            .arg("--exact")
            .arg(std::thread::current().name().unwrap())
            .env("PLASMAPODS_TEST_BLUEZ", &address)
            .env("DBUS_SYSTEM_BUS_ADDRESS", &address)
            .env("DBUS_SESSION_BUS_ADDRESS", &address)
            .status()
            .await
            .unwrap();
        assert!(status.success());
        return;
    }
    let address = std::env::var("PLASMAPODS_TEST_BLUEZ").unwrap();
    assert_eq!(std::env::var("DBUS_SYSTEM_BUS_ADDRESS").unwrap(), address);
    assert_eq!(std::env::var("DBUS_SESSION_BUS_ADDRESS").unwrap(), address);
    let bus = Connection::session().await.unwrap();
    let mut service = Service::new(&bus);
    let addr = Address([1; 6]);
    let session = bluer::Session::new().await.unwrap();
    let model = plasmapods::Model::lookup("A3048").unwrap();
    let mut pairs = [Pair::simulated(1, model), Pair::simulated(2, model)];
    pairs[0].device = Some(session.adapter("hci0").unwrap().device(addr).unwrap());
    let mut prefs = Preferences::default();
    for key in ["proximity", "autoConnect"] {
        prefs.update(Some(addr.to_string()), key, 1).unwrap();
    }
    let generation = |s: &Service| s.settings.borrow().targets[&addr].connect_generation;
    service.configure(&pairs, &prefs);
    let first = generation(&service);
    assert!(first.is_some());
    service.configure(&pairs, &prefs);
    assert_eq!(generation(&service), first);

    pairs[1].connected = true;
    service.configure(&pairs, &prefs);
    assert_eq!(generation(&service), None);
    pairs[1].connected = false;
    service.configure(&pairs, &prefs);
    let restored = generation(&service);
    assert!(restored.is_some() && restored != first);
    service.inhibit(addr);
    assert_eq!(generation(&service), None);
    service.configure(&pairs, &prefs);
    assert_eq!(generation(&service), None);
}

fn auto_connect_popup(bus: &Connection) -> notice::Popup<'_> {
    notice::Popup {
        bus,
        language: 1,
        name: "AirPods",
        connect_generation: Some(1),
    }
}

const FREE: wire::Reading = wire::Reading {
    levels: [Some((47, false)), None, None],
    free: true,
    lid_open: true,
};
const BUSY: wire::Reading = wire::Reading {
    free: false,
    ..FREE
};
const CLOSED: wire::Reading = wire::Reading {
    lid_open: false,
    ..FREE
};

fn live(reading: &wire::Reading, observed_at: Instant) -> readings::Observation<'_> {
    readings::Observation {
        reading,
        live: true,
        observed_at,
        wall_time: std::time::SystemTime::UNIX_EPOCH,
    }
}

fn cached(reading: &wire::Reading, observed_at: Instant) -> readings::Observation<'_> {
    readings::Observation {
        live: false,
        ..live(reading, observed_at)
    }
}

async fn check_live_reports(
    popup: &notice::Popup<'_>,
    reports: &[(u64, Address, &wire::Reading, bool)],
) {
    let mut history = notice::History::default();
    let start = Instant::now();
    for &(seconds, addr, reading, expected) in reports {
        let report = live(reading, start + Duration::from_secs(seconds));
        assert_eq!(
            history.nearby(popup, addr, report).await,
            expected,
            "at {seconds}s"
        );
    }
}

#[tokio::test]
async fn busy_reports_cannot_renew_a_deferred_attempt() {
    let (_daemon, bus) = private_bus().await;
    let notices = desktop(&bus).await;
    let popup = auto_connect_popup(&bus);
    let addr = Address([1; 6]);
    for (deadline, allowed) in [(119, true), (120, false)] {
        check_live_reports(
            &popup,
            &[
                (0, addr, &BUSY, false),
                (60, addr, &BUSY, false),
                (deadline, addr, &FREE, allowed),
            ],
        )
        .await;
    }
    assert_eq!(notices.len(), 2);
}

#[tokio::test]
async fn long_suspend_expires_the_attempt_even_when_the_monotonic_clock_pauses() {
    let (_daemon, bus) = private_bus().await;
    let notices = desktop(&bus).await;
    let popup = auto_connect_popup(&bus);
    let addr = Address([1; 6]);
    let now = Instant::now();
    for (sleep, allowed) in [(30, true), (3600, false)] {
        let mut history = notice::History::default();
        let mut resumed = live(&FREE, now);
        resumed.wall_time += Duration::from_secs(sleep);
        assert!(!history.nearby(&popup, addr, live(&BUSY, now)).await);
        assert_eq!(history.nearby(&popup, addr, resumed).await, allowed);
    }
    assert_eq!(notices.len(), 2);
}

#[tokio::test]
async fn only_deferred_attempts_wait_for_the_lid_to_open() {
    let (_daemon, bus) = private_bus().await;
    let _notices = desktop(&bus).await;
    let popup = auto_connect_popup(&bus);
    let addr = Address([1; 6]);
    let now = Instant::now();
    let mut history = notice::History::default();
    for (reading, expected) in [(&BUSY, false), (&CLOSED, false), (&FREE, true)] {
        assert_eq!(
            history.nearby(&popup, addr, live(reading, now)).await,
            expected
        );
    }
    let mut immediate = notice::History::default();
    assert!(immediate.nearby(&popup, addr, cached(&CLOSED, now)).await);
}

#[tokio::test]
async fn cached_report_after_restart_does_not_extend_disconnect_suppression() {
    let (_daemon, bus) = private_bus().await;
    let notices = desktop(&bus).await;
    let popup = auto_connect_popup(&bus);
    let addr = Address([1; 6]);
    let mut history = notice::History::default();
    history.disconnected();
    let start = Instant::now();
    let cached = cached(&FREE, start + Duration::from_secs(60));
    let fresh = live(&FREE, start + Duration::from_secs(100));
    for (report, connect, count) in [(cached, false, 0), (fresh, true, 1)] {
        assert_eq!(history.nearby(&popup, addr, report).await, connect);
        assert_eq!(notices.len(), count);
    }
}

#[tokio::test]
async fn deferred_connect_waits_for_a_live_report_after_address_rotation() {
    let (_daemon, bus) = private_bus().await;
    let notices = desktop(&bus).await;
    let popup = auto_connect_popup(&bus);
    let addr = Address([1; 6]);
    let rotated = Address([2; 6]);
    let mut history = notice::History::default();
    let now = Instant::now();
    for (address, report, expected) in [
        (addr, cached(&BUSY, now), false),
        (rotated, cached(&FREE, now), false),
        (rotated, live(&FREE, now), true),
        (addr, live(&FREE, now), false),
    ] {
        assert_eq!(history.nearby(&popup, address, report).await, expected);
    }
    assert_eq!(notices.len(), 1);
}

#[tokio::test]
async fn deferred_connect_requires_uninterrupted_eligibility() {
    let (_daemon, bus) = private_bus().await;
    let _notices = desktop(&bus).await;
    let popup = auto_connect_popup(&bus);
    let addr = Address([1; 6]);
    let initial = cached(&BUSY, Instant::now());
    let mut disconnected = notice::History::default();
    assert!(!disconnected.nearby(&popup, addr, initial).await);
    disconnected.disconnected();
    let free = live(&FREE, Instant::now());
    assert!(!disconnected.nearby(&popup, addr, free).await);

    // Gaining or restoring permission cannot authorize an earlier sighting.
    for (before, after) in [(Some(1), None), (Some(1), Some(2)), (None, Some(1))] {
        let mut interrupted = notice::History::default();
        let original = notice::Popup {
            connect_generation: before,
            ..popup
        };
        let updated = notice::Popup {
            connect_generation: after,
            ..popup
        };
        assert!(!interrupted.nearby(&original, addr, initial).await);
        assert!(!interrupted.nearby(&updated, addr, free).await);
    }
}

#[tokio::test]
async fn deferred_attempt_respects_cooldown_and_recent_addresses_and_is_consumed_on_denial() {
    let (_daemon, bus) = private_bus().await;
    let _notices = desktop(&bus).await;
    let popup = auto_connect_popup(&bus);
    let first = Address([1; 6]);
    let second = Address([2; 6]);
    for (delay, addr, allowed) in [
        (119, second, false),
        (120, first, false),
        (120, second, true),
    ] {
        check_live_reports(
            &popup,
            &[
                (0, first, &FREE, true),
                (90, second, &BUSY, false),
                (delay, addr, &FREE, allowed),
                // A denied attempt cannot retry after cooldown on an unseen address.
                (121, Address([3; 6]), &FREE, false),
            ],
        )
        .await;
    }
}

#[tokio::test]
async fn disabling_proximity_forgets_material_and_late_responses_cannot_reenroll() {
    let (_daemon, bus) = private_bus().await;
    let mut rx = desktop(&bus).await;
    let addr = bluer::Address([1; 6]);
    let frame = wire::tests::response();
    let keys = wire::Keys::from_response(&frame).unwrap();
    wallet::access(&bus, addr, wallet::Operation::Save(&keys))
        .await
        .unwrap();
    let mut service = Service::new(&bus);
    service.forget(addr, 1);
    service.receive(addr, &frame);
    let (_, msg) = tokio::time::timeout(std::time::Duration::from_secs(2), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(msg.contains("removed"));
    assert!(
        wallet::access(&bus, addr, wallet::Operation::Load)
            .await
            .unwrap()
            .is_none()
    );
}
#[tokio::test]
async fn monitor_restarts_on_wake_only() {
    let (_daemon, bus) = private_bus().await;
    bus.request_name("org.freedesktop.login1").await.unwrap();
    let mut resumed = std::pin::pin!(monitor::resume(&bus));
    for sleeping in [true, false] {
        let signal = async {
            loop {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                bus.emit_signal(
                    None::<&str>,
                    "/org/freedesktop/login1",
                    "org.freedesktop.login1.Manager",
                    "PrepareForSleep",
                    &(sleeping,),
                )
                .await
                .unwrap();
            }
        };
        tokio::select! {
            result=&mut resumed=>{result.unwrap(); assert!(!sleeping);return}
            _=signal=>unreachable!(),
            _=tokio::time::sleep(std::time::Duration::from_millis(if sleeping{80}else{2000}))=>assert!(sleeping),
        }
    }
}

#[tokio::test]
async fn wake_rechecks_readings_even_when_the_only_pair_is_connected() {
    let (_daemon, bus) = private_bus().await;
    let mut settings = Settings::default();
    settings.targets.insert(
        Address([1; 6]),
        Target {
            pair: Pair::simulated(0, plasmapods::Model::lookup("A3048").unwrap()),
            enrollment: 1,
            connect_generation: None,
            lid_popup: false,
        },
    );
    let (_settings, current) = watch::channel(settings.clone());
    let (sender, changed) = watch::channel(Snapshots::new());
    let worker = Worker {
        bus,
        publisher: readings::Publisher { current, sender },
        loaded: BTreeMap::new(),
        waiting: HashSet::new(),
    };
    let mut scan = monitor::ScanState::default();
    let task = worker.monitor(&settings, &mut scan, std::future::ready(()));
    tokio::time::timeout(std::time::Duration::from_millis(250), task)
        .await
        .expect("resume ignored while scan is idle");
    assert!(changed.has_changed().unwrap());
}
