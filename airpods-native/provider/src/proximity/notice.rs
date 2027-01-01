use super::{readings::Observation, wire::Reading};
use bluer::Address;
use std::collections::{HashMap, VecDeque};
use tokio::time::{Duration, Instant, timeout};
use zbus::{Connection, Variant};

const DEFERRED_CONNECT_WINDOW: Duration = Duration::from_secs(120);

pub struct Popup<'a> {
    pub bus: &'a Connection,
    pub language: u8,
    pub name: &'a str,
    pub connect_generation: Option<u64>,
}

struct PendingConnect {
    generation: u64,
    started: Instant,
    wall_time: std::time::SystemTime,
}

impl PendingConnect {
    fn valid_at(&self, report: Observation<'_>) -> bool {
        // Linux pauses the monotonic clock during suspend. Check both clocks so
        // neither a long sleep nor a clock adjustment can extend the window.
        report.observed_at.duration_since(self.started) < DEFERRED_CONNECT_WINDOW
            && report
                .wall_time
                .duration_since(self.wall_time)
                .is_ok_and(|age| age < DEFERRED_CONNECT_WINDOW)
    }
}

#[derive(Default)]
pub struct History {
    last_seen: Option<Instant>,
    pending_connect: Option<PendingConnect>,
    last_attempt: Option<Instant>,
    attempted: VecDeque<Address>,
}

impl History {
    pub fn disconnected(&mut self) {
        self.last_seen = Some(Instant::now());
        self.pending_connect = None;
    }

    pub async fn nearby(
        &mut self,
        popup: &Popup<'_>,
        addr: Address,
        observation: Observation<'_>,
    ) -> bool {
        let now = observation.observed_at;
        let fresh = self
            .last_seen
            .is_none_or(|t| now.duration_since(t) >= Duration::from_secs(90));
        if !fresh && !observation.live {
            // BlueZ may replay ManufacturerData after a restart or address change.
            // Even on a new address, wait for a live update before acting.
            return false;
        }
        self.last_seen = Some(now);
        if fresh {
            self.pending_connect = popup.connect_generation.map(|generation| PendingConnect {
                generation,
                started: now,
                wall_time: observation.wall_time,
            });
            popup.show(observation.reading).await;
        } else if !observation.reading.lid_open {
            return false;
        }
        observation.reading.free
            && self.take_pending(popup.connect_generation, observation)
            && self.reserve(addr, now)
    }

    fn take_pending(&mut self, current: Option<u64>, report: Observation<'_>) -> bool {
        self.pending_connect
            .take()
            .is_some_and(|pending| current == Some(pending.generation) && pending.valid_at(report))
    }

    fn reserve(&mut self, addr: Address, now: Instant) -> bool {
        let cooling_down = self
            .last_attempt
            .is_some_and(|t| now.duration_since(t) < Duration::from_secs(120));
        if self.attempted.contains(&addr) || cooling_down {
            return false;
        }
        // BLE provides no authenticated counter. Never retry the same recent private address.
        self.last_attempt = Some(now);
        self.attempted.push_front(addr);
        self.attempted.truncate(64);
        true
    }
}

fn italian(language: u8) -> bool {
    language == 2 || (language == 0 && plasmapods::audio::italian_session())
}

impl Popup<'_> {
    async fn show(&self, reading: &Reading) {
        let (title, labels, charging) = if italian(self.language) {
            (
                "AirPods nelle vicinanze",
                ["Sinistro", "Destro", "Custodia"],
                "in carica",
            )
        } else {
            ("AirPods nearby", ["Left", "Right", "Case"], "charging")
        };
        let mut lines = vec![
            self.name
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;"),
        ];
        for (label, level) in labels.into_iter().zip(reading.levels) {
            if let Some((percent, powered)) = level {
                let mut line = format!("{label} {percent}%");
                if powered {
                    line.push_str(&format!(" ({charging})"))
                }
                lines.push(line);
            }
        }
        send(self.bus, title, &lines.join("\n")).await;
    }
}

async fn send(bus: &Connection, title: &str, body: &str) {
    let hints = HashMap::from([("transient", Variant::Bool(true))]);
    let params = (
        "PlasmaPods",
        0_u32,
        "audio-headphones",
        title,
        body,
        Vec::<String>::new(),
        hints,
        6000_i32,
    );
    let request = bus.call_method(
        Some("org.freedesktop.Notifications"),
        "/org/freedesktop/Notifications",
        Some("org.freedesktop.Notifications"),
        "Notify",
        &params,
    );
    let _ = timeout(Duration::from_secs(2), request).await;
}
pub async fn status(bus: &Connection, language: u8, en: &str, it: &str) {
    send(bus, "PlasmaPods", if italian(language) { it } else { en }).await;
}
