use crate::Device;
use anyhow::{Result, ensure};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Default, Serialize)]
pub struct Session {
    pub pause: bool,
    pub status: &'static str,
    #[serde(flatten, serialize_with = "crate::edits::publish_device")]
    pub device: Device,
    pub error: String,
    #[serde(skip)]
    save_errors: BTreeMap<String, (u8, String)>,
    #[serde(skip)]
    thresholds: crate::battery::Alerts,
    pub alerts: bool,
}

pub struct Event {
    pub pause: bool,
    pub connected: bool,
    pub low_charge: Option<u8>,
    pub mode: Option<u8>,
}

impl Session {
    pub fn new(status: &'static str, pause: bool) -> Self {
        Self {
            status,
            pause,
            ..Default::default()
        }
    }

    pub fn set_alerts(&mut self, enabled: bool) {
        if enabled != self.alerts {
            self.rearm_alerts();
            self.alerts = enabled;
        }
    }

    pub fn rearm_alerts(&mut self) {
        self.thresholds = Default::default();
    }

    // A control channel retry clears Readings but does not cross a battery threshold.
    pub fn retry(&mut self, status: &'static str) -> Self {
        Self {
            alerts: self.alerts,
            thresholds: std::mem::take(&mut self.thresholds),
            ..Self::new(status, false)
        }
    }

    pub fn pending_mode(&self) -> Option<u8> {
        self.device.pending_edits.mode()
    }

    pub fn ensure_mode_idle(&self) -> Result<()> {
        ensure!(
            self.pending_mode().is_none(),
            "Listening mode change in progress"
        );
        Ok(())
    }

    pub fn needs_mode(&self, desired: u8) -> bool {
        self.pending_mode()
            .or_else(|| self.device.settings.get("mode").copied())
            != Some(desired)
    }

    // Choosing the current Reading supersedes an expired edit without a write.
    pub fn keep_mode(&mut self) {
        if self.pending_mode().is_none() {
            self.device.pending_edits.discard("mode");
        }
        self.show_save_error();
    }

    pub fn sent(&mut self, key: &str, value: u8) {
        if key == "mode" {
            self.show_save_error();
            self.device.pending_edits.write("mode", value);
        } else {
            self.device.mark_sent(key, value);
        }
    }

    // A failed save cannot reject a write that already went out. SetFor must
    // return the revision so the widget keeps the choice until Wait catches up.
    pub fn report_control_save(&mut self, key: &str, value: u8, saved: Result<()>) {
        if let Err(error) = saved {
            self.error = error.to_string();
            self.save_errors
                .insert(key.to_owned(), (value, self.error.clone()));
        } else if let Some((_, resolved)) = self.save_errors.remove(key)
            && self.error == resolved
        {
            self.show_save_error();
        }
    }

    // A settings file can be saved without including a previously failed choice.
    pub fn reconcile_control_saves(
        &mut self,
        controls: &BTreeMap<String, u8>,
        microphone: Option<u8>,
    ) {
        let mut resolved = false;
        self.save_errors.retain(|key, (value, message)| {
            let saved = if key == "microphone" {
                microphone
            } else {
                controls.get(key).copied()
            };
            let matches = saved == Some(*value);
            resolved |= matches && self.error == *message;
            !matches
        });
        if resolved {
            self.show_save_error();
        }
    }

    pub fn clear_save_errors(&mut self) {
        if self
            .save_errors
            .values()
            .any(|(_, message)| message == &self.error)
        {
            self.error.clear();
        }
        self.save_errors.clear();
    }

    // The panel has one error label. Keep unsaved choices visible until resolved.
    pub fn report_error(&mut self, message: &str) {
        if self.save_errors.is_empty() {
            self.error = message.into();
        }
    }

    fn show_save_error(&mut self) {
        self.error = self
            .save_errors
            .values()
            .next()
            .map(|(_, message)| message.clone())
            .unwrap_or_default();
    }

    /// High-level classification already used by the stock battery reducer.
    pub fn is_battery_reading(frame: &[u8]) -> bool {
        frame.starts_with(&[4, 0, 4, 0, 4, 0])
    }

    pub fn report(&mut self, frame: &[u8]) -> Option<Event> {
        let expected = self.pending_mode();
        let before = self.device.worn;
        if !self.device.receive(frame) {
            return None;
        }
        let connected = self.status == "sync";
        self.status = "ready";
        let mode = frame
            .starts_with(&[4, 0, 4, 0, 9, 0, crate::MODE])
            .then(|| self.device.settings["mode"]);
        if let Some(mode) = mode
            && self.pending_mode().is_none()
        {
            self.show_save_error();
            if expected.is_some_and(|expected| mode != expected) {
                self.report_error("AirPods selected a different listening mode");
            }
        }
        let low_charge = if self.alerts && Self::is_battery_reading(frame) {
            self.thresholds.update(&self.device)
        } else {
            None
        };
        Some(Event {
            low_charge,
            connected,
            mode,
            pause: self.pause && before > self.device.worn,
        })
    }

    pub fn edit_deadline(&self) -> Option<std::time::Instant> {
        self.device.pending_edits.deadline()
    }

    pub fn expire_edits(&mut self, now: std::time::Instant) {
        let waiting = self.pending_mode().is_some();
        self.device.pending_edits.expire(now);
        if waiting && self.pending_mode().is_none() {
            self.report_error("AirPods did not confirm the listening mode");
        }
    }

    pub fn expire(&mut self) -> Result<()> {
        ensure!(self.status != "sync", "No response AACP");
        Ok(())
    }
}
