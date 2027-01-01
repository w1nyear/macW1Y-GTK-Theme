use super::{Service, Settings, Target, wire::Reading};
use bluer::Address;
use serde::Serialize;
use std::{
    collections::BTreeMap,
    time::{Duration, SystemTime},
};
use tokio::sync::watch;

const RETENTION_MS: u64 = 15 * 60 * 1000;
const TRANSITION_MS: u64 = 90 * 1000;

pub type Snapshots = BTreeMap<String, Snapshot>;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    levels: [Option<u8>; 3],
    charging: [bool; 3],
    seen_at: u64,
    opened_at: Option<u64>,
    #[serde(skip)]
    lid_open: bool,
    #[serde(skip)]
    last_live_at: u64,
}

fn now_ms() -> u64 {
    SystemTime::UNIX_EPOCH
        .elapsed()
        .unwrap_or_default()
        .as_millis() as u64
}

impl Snapshot {
    fn new(reading: &Reading) -> Self {
        let seen_at = now_ms();
        Self {
            levels: reading.levels.map(|slot| slot.map(|(level, _)| level)),
            charging: reading
                .levels
                .map(|slot| slot.is_some_and(|(_, powered)| powered)),
            lid_open: reading.lid_open,
            seen_at,
            last_live_at: seen_at,
            opened_at: None,
        }
    }

    fn observe(&mut self, previous: &mut Self, animate: bool) -> bool {
        let age = self
            .seen_at
            .checked_sub(previous.seen_at)
            .unwrap_or(RETENTION_MS);
        let can_open = animate
            && self
                .seen_at
                .checked_sub(previous.last_live_at)
                .is_some_and(|gap| gap < TRANSITION_MS);
        if self.lid_open && can_open {
            self.opened_at = if previous.lid_open {
                previous.opened_at
            } else {
                Some(self.seen_at)
            };
        }
        // A duplicate still counts for lid transitions, even if the widget stays asleep.
        previous.last_live_at = self.seen_at;
        age >= 10_000
            || self.lid_open != previous.lid_open
            || self.levels != previous.levels
            || self.charging != previous.charging
    }
}

#[derive(Clone, Copy)]
pub(super) struct Observation<'a> {
    pub reading: &'a Reading,
    pub live: bool,
    pub observed_at: tokio::time::Instant,
    pub wall_time: SystemTime,
}

impl<'a> Observation<'a> {
    pub fn new(reading: &'a Reading, live: bool) -> Self {
        Self {
            reading,
            live,
            observed_at: tokio::time::Instant::now(),
            wall_time: SystemTime::now(),
        }
    }
}

pub(super) struct Publisher {
    pub current: watch::Receiver<Settings>,
    pub sender: watch::Sender<Snapshots>,
}

impl Publisher {
    pub fn report(&self, addr: Address, target: &Target, observation: Observation<'_>) -> bool {
        // Serialize with revocation. A cancelled scan cannot restore a forgotten observation.
        let settings = self.current.borrow();
        if settings.targets.get(&addr) != Some(target) {
            return false;
        }
        record(&self.sender, &target.pair.id, observation, target.lid_popup);
        true
    }
}

fn record(
    sender: &watch::Sender<Snapshots>,
    id: &str,
    observation: Observation<'_>,
    animate: bool,
) {
    sender.send_if_modified(|all| {
        let mut next = Snapshot::new(observation.reading);
        // BlueZ also returns its cached ManufacturerData when a scan starts.
        if !observation.live || all.get_mut(id).is_some_and(|p| !next.observe(p, animate)) {
            return false;
        }
        all.insert(id.to_owned(), next);
        true
    });
}

impl Service {
    pub fn demo_lid(&self, id: &str, open: bool, animate: bool) {
        let reading = Reading {
            levels: [Some((47, false)), Some((90, true)), Some((68, false))],
            free: false,
            lid_open: open,
        };
        record(&self.sender, id, Observation::new(&reading, true), animate);
    }

    pub fn clear(&self, id: &str) {
        self.sender.send_if_modified(|all| all.remove(id).is_some());
    }

    pub fn snapshots(&mut self, enabled: &[String]) -> Snapshots {
        self.sender.send_if_modified(|all| {
            let now = now_ms();
            let count = all.len();
            all.retain(|id, entry| {
                enabled.contains(id)
                    && now
                        .checked_sub(entry.seen_at)
                        .is_some_and(|age| age < RETENTION_MS)
            });
            count != all.len()
        });
        self.readings.borrow_and_update().clone()
    }

    pub async fn changed(&mut self) {
        let earliest = self.readings.borrow().values().map(|s| s.seen_at).min();
        let expiry = async {
            if let Some(seen) = earliest {
                let ms = (seen + RETENTION_MS).saturating_sub(now_ms());
                tokio::time::sleep(Duration::from_millis(ms)).await;
            } else {
                std::future::pending::<()>().await;
            }
        };
        tokio::select! {
            _ = self.readings.changed() => {},
            _ = expiry => {},
        }
    }
}

#[cfg(test)]
#[path = "../../tests/common/lid_window.rs"]
mod lid_window;
