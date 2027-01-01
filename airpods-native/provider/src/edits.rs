//! Pending edits: explicit choices sent for a setting that no matching reading has
//! confirmed yet (ADR-0002). Published per setting as `{"value": u8, "state": "sent" |
//! "unconfirmed"}` under `device.pendingEdits`. A setting without an entry has no
//! pending edit: show its reading, then the saved choice, then the widget default.
use serde::Serialize;
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

/// How long a write waits for its reading before the session marks it unconfirmed.
const READING_WAIT: Duration = Duration::from_secs(4);

#[derive(Default, Debug, PartialEq)]
pub struct PendingEdits(BTreeMap<&'static str, PendingEdit>);

#[derive(Debug, Serialize)]
struct PendingEdit {
    value: u8,
    state: State,
    /// Oldest first. None holds a place for an Allow Off reply that can
    /// still affect access but can no longer answer a new edit (ADR-0002).
    #[serde(skip)]
    writes: Vec<Option<u8>>,
    /// A newer write restarts the wait.
    #[serde(skip)]
    deadline: Instant,
}

// Equal edits wait for the same readings. Ignoring the deadline lets protocol tests
// compare devices built a moment apart.
impl PartialEq for PendingEdit {
    fn eq(&self, other: &Self) -> bool {
        self.value == other.value && self.state == other.state && self.writes == other.writes
    }
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum State {
    Sent,
    Unconfirmed,
    Settled,
}

impl PendingEdit {
    fn earlier_write(&self, value: u8) -> Option<usize> {
        if value == self.value {
            return None;
        }
        self.writes.iter().position(|&write| write == Some(value))
    }

    // A Reading retires one possible reply for access to Off. For the toggle
    // it answers the oldest active write in a reversal, or settles the edit.
    fn read_allow_off(&mut self, earlier: bool) {
        if earlier {
            let oldest = self.writes.iter().position(Option::is_some).unwrap();
            self.writes.remove(oldest);
        } else {
            self.writes.pop();
            self.writes.fill(None);
            self.state = State::Settled;
        }
    }
}

impl PendingEdits {
    pub(crate) fn write(&mut self, key: &'static str, value: u8) {
        let deadline = Instant::now() + READING_WAIT;
        let edit = self.0.entry(key).or_insert(PendingEdit {
            value,
            state: State::Sent,
            writes: Vec::new(),
            deadline,
        });
        edit.value = value;
        edit.state = State::Sent;
        edit.writes.push(Some(value));
        edit.deadline = deadline;
    }

    /// Readings carry no request ID. One that equals the latest write confirms the
    /// edit. One that equals an earlier write answers that write and those before it,
    /// so later writes stay pending. One that equals no write answers them all.
    pub(crate) fn reading(&mut self, key: &str, value: u8) {
        let Some(edit) = self.0.get_mut(key) else {
            return;
        };
        let earlier = edit.earlier_write(value);
        if key == "allowOff" && edit.writes.len() > 1 {
            edit.read_allow_off(earlier.is_some());
        } else if let Some(index) = earlier {
            edit.writes.drain(..=index);
        } else {
            self.0.remove(key);
        }
    }

    pub(crate) fn mode(&self) -> Option<u8> {
        self.0
            .get("mode")
            .filter(|edit| edit.state == State::Sent)
            .map(|edit| edit.value)
    }

    /// Non-mode controls still awaiting Readings, including after expiry.
    pub fn control(&self, key: &str) -> Option<u8> {
        self.0
            .get(key)
            .filter(|_| key != "mode")
            .map(|edit| edit.value)
    }

    pub(crate) fn conversation_off(&self) -> bool {
        self.0
            .get("conversation")
            .is_some_and(|edit| edit.writes.contains(&Some(0)))
    }

    pub fn has_controls(&self) -> bool {
        self.0.keys().any(|&key| key != "mode")
    }

    pub fn is_unconfirmed(&self, key: &str) -> bool {
        self.0
            .get(key)
            .is_some_and(|edit| edit.state == State::Unconfirmed)
    }

    pub(crate) fn discard(&mut self, key: &str) {
        self.0.remove(key);
    }

    /// When the earliest sent edit runs out of time, if any.
    pub(crate) fn deadline(&self) -> Option<Instant> {
        let sent = self.0.values().filter(|edit| edit.state == State::Sent);
        sent.map(|edit| edit.deadline).min()
    }

    /// Edits past their deadline keep the explicit choice but become unconfirmed.
    /// Conversation reversals still need to distinguish a late On from a rejection.
    pub(crate) fn expire(&mut self, now: Instant) {
        for (&key, edit) in &mut self.0 {
            if edit.state != State::Sent || edit.deadline > now {
                continue;
            }
            edit.state = State::Unconfirmed;
            match key {
                "conversation" => continue,
                "allowOff" => {
                    edit.writes.pop();
                    edit.writes.fill(None);
                }
                _ => edit.writes.clear(),
            }
            edit.writes.push(Some(edit.value));
        }
    }
}

impl Serialize for PendingEdits {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_map(
            self.0
                .iter()
                .filter(|(_, edit)| edit.state != State::Settled),
        )
    }
}

// Older widgets need both fields until they all understand pendingEdits (ADR-0002).
pub(crate) fn publish_device<S: serde::Serializer>(
    device: &crate::Device,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    #[derive(Serialize)]
    struct Snapshot<'a> {
        device: WithControls<'a>,
        pending: Option<u8>,
    }
    #[derive(Serialize)]
    struct WithControls<'a> {
        #[serde(flatten)]
        device: &'a crate::Device,
        sent: BTreeMap<&'static str, u8>,
    }
    let edits = &device.pending_edits;
    let sent = edits
        .0
        .iter()
        .filter(|(_, edit)| edit.state != State::Settled)
        .filter_map(|(&key, edit)| (key != "mode").then_some((key, edit.value)))
        .collect();
    Snapshot {
        device: WithControls { device, sent },
        pending: edits.mode(),
    }
    .serialize(serializer)
}
