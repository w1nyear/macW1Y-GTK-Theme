// SPDX-License-Identifier: AGPL-3.0-only
// AACP relay field layout from Airpods-Handoff/airpodsctl smart_routing.zig.
use super::{Duration, Link, diag_event, timeout};

#[derive(Default)]
pub(super) struct Reports {
    peer: Option<[u8; 6]>,
    playing: Option<bool>,
    sent: Option<bool>,
    hosts_at: Option<std::time::Instant>,
    source_at: Option<std::time::Instant>,
}

#[path="routing_codec.rs"]
mod codec;
use codec::{allow_local_relay, local_playing, relay};

// Trace classifications are read-only, and contain no address or payload data.
fn hosts_event(local: [u8;6], frame: &[u8]) -> &'static str {
    let Some(&count) = frame.get(8) else {return "rx.hosts.unknown"};
    if count > 2 || frame.len() != 9 + 8 * usize::from(count) {return "rx.hosts.unknown"}
    #[cfg(feature = "lab-combined-control")]
    {
        // Keep each event a single token for monitor-play-test.sh. No device addresses.
        let slots = frame[9..].chunks_exact(8);
        let selected = slots.clone().filter(|slot| slot[6] == 2).count();
        diag_event(&format!("hosts.2e.count.{count}.selected.{selected}"));
        for (i, slot) in slots.enumerate() {
            let role = if slot[..6] == local { "local" }
                else if slot[..6] == [0; 6] { "empty" } else { "peer" };
            let status = slot[6];
            let flags = slot[7];
            diag_event(&format!("hosts.2e.slot.{i}.{role}.status.{status:02x}.flags.{flags:02x}"));
        }
    }
    let mut hosts = frame[9..].chunks_exact(8).filter(|slot| slot[6] == 2);
    match (hosts.next(), hosts.next()) {
        (Some(first), Some(second)) if
            (first[..6] == local && second[..6] != local && second[..6] != [0;6]) ||
            (second[..6] == local && first[..6] != local && first[..6] != [0;6]) => "rx.hosts.two",
        (Some(first), None) if first[..6] == local => "rx.hosts.single",
        _ => "rx.hosts.other",
    }
}

fn source_event(local: [u8;6], peer: Option<[u8;6]>, frame: &[u8]) -> &'static str {
    if frame.len() != 13 {return "rx.source.unknown.unknown"}
    let mut address = [0;6];
    address.copy_from_slice(&frame[6..12]);
    address.reverse();
    let (pause, playing, unknown) = if address == [0;6] {
        ("rx.source.unknown.pause", "rx.source.unknown.playing", "rx.source.unknown.unknown")
    } else if address == local {
        ("rx.source.local.pause", "rx.source.local.playing", "rx.source.local.unknown")
    } else if peer == Some(address) {
        ("rx.source.remote.pause", "rx.source.remote.playing", "rx.source.remote.unknown")
    } else {
        ("rx.source.other.pause", "rx.source.other.playing", "rx.source.other.unknown")
    };
    match frame[12] {0 => pause, 2 => playing, _ => unknown}
}

impl Reports {
    // The session accepts evidence for 20 s. Refresh before expiry without
    // querying an already-complete snapshot again at the five-second mark.
    pub(super) async fn refresh(&self, link:&Link) {
        for (opcode,stamp) in [(0x0d,self.source_at),(0x2d,self.hosts_at)] {
            if stamp.is_some_and(|t| t.elapsed()<Duration::from_secs(4)) {continue}
            let (attempt, ok, error, expired) = if opcode == 0x0d {
                ("tx.attempt.refresh.0d", "tx.ok.refresh.0d", "tx.error.refresh.0d", "tx.timeout.refresh.0d")
            } else {
                ("tx.attempt.refresh.2d", "tx.ok.refresh.2d", "tx.error.refresh.2d", "tx.timeout.refresh.2d")
            };
            diag_event(attempt);
            let result=timeout(Duration::from_millis(250),link.send(&[4,0,4,0,opcode,0])).await;
            diag_event(match result {Ok(Ok(())) => ok, Ok(Err(_)) => error, Err(_) => expired});
        }
    }

    pub(super) async fn observe(&mut self, link: &Link, frame: &[u8], elapsed: Duration) {
        if frame.starts_with(&[4,0,4,0,46,0]) {
            diag_event(link.local.map_or("rx.hosts.unknown", |local| hosts_event(local.0, frame)));
        } else if frame.starts_with(&[4,0,4,0,14,0]) {
            diag_event(link.local.map_or("rx.source.unknown.unknown", |local| source_event(local.0, self.peer, frame)));
        }
        let Some(local) = link.local else {return};
        if frame.starts_with(&[4,0,4,0,46,0]) {
            self.hosts_at=Some(std::time::Instant::now());
            if frame.len()!=25 || frame[8]!=2 || frame[15]!=2 || frame[23]!=2 {
                self.peer=None; self.sent=None; self.playing=None; self.source_at=None;
                return;
            }
            let first = &frame[9..15];
            let second = &frame[17..23];
            let peer = if first == local.0 { second } else if second == local.0 { first } else { *self=Self::default(); return };
            if peer == local.0 || peer == [0;6] {*self=Self::default(); return}
            let address: [u8;6] = peer.try_into().unwrap();
            if self.peer != Some(address) {
                self.sent = None;
                if self.peer.take().is_some() {
                    self.playing=None;
                    self.source_at=None;
                }
                // Diagnostic B: suppress only the newTipi relay.
                diag_event("newtipi_suppressed_b");
                self.peer = Some(address);
            }
        } else if frame.len()==13 && frame.starts_with(&[4,0,4,0,14,0]) {
            self.source_at=Some(std::time::Instant::now());
            let ours = frame[6..12].iter().rev().copied().eq(local.0);
            self.playing = local_playing(ours, frame[12]);
            if self.playing.is_some_and(|active| !allow_local_relay(active, elapsed)) {
                // Drop the early source evidence even before a peer is known.
                // A later hosts report alone must not replay this candidate.
                self.playing = None;
                diag_event("skip.relay.local_play");
            }
            if !ours {
                // The next confirmed local report must not reuse old relay state.
                self.sent = None;
            }
        } else {return}
        if let (Some(peer),Some(active)) = (self.peer,self.playing) {
            // Discovery alone must not change the priority order of two hosts.
            if [self.hosts_at,self.source_at].iter().any(|t| t.is_none_or(|s|s.elapsed()>Duration::from_secs(20))) {return}
            if self.sent==Some(active) {return}
            let packet = relay(&local.to_string(),peer,Some(active));
            let (attempt, ok, error, expired) = if active {
                ("tx.attempt.relay.local_play", "tx.ok.relay.local_play", "tx.error.relay.local_play", "tx.timeout.relay.local_play")
            } else {
                ("tx.attempt.relay.local_idle", "tx.ok.relay.local_idle", "tx.error.relay.local_idle", "tx.timeout.relay.local_idle")
            };
            diag_event(attempt);
            let result=timeout(Duration::from_millis(200),link.send(&packet)).await;
            diag_event(match &result {Ok(Ok(())) => ok, Ok(Err(_)) => error, Err(_) => expired});
            if matches!(result,Ok(Ok(()))) {
                self.sent = Some(active);
            }
        }
    }
}

