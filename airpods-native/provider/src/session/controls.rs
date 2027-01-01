use super::{App, Link, Request, Startup};
use crate::preferences::Controls;
use anyhow::{Context, Result};
use tokio::time::{Duration, Instant};

impl Request {
    // Existing Set and SetFor integrations keep their session-only commands.
    pub(super) fn remembered_control(&self) -> Option<&str> {
        self.key
            .strip_prefix("remember.")
            .filter(|key| *key != "microphone")
    }

    pub(super) fn control_key(&self) -> &str {
        self.remembered_control().unwrap_or(&self.key)
    }

    pub(super) fn is_listening(&self) -> bool {
        matches!(
            self.control_key(),
            "profileApply" | "mode" | "level" | "personal" | "conversation"
        )
    }

    pub(super) fn consumes_restore(&self) -> bool {
        self.is_listening() || self.key == "restore"
    }
}

impl Startup {
    pub(super) fn cancel_deferred(&mut self, key: &str) {
        self.deferred.remove(key);
        if key == "one" {
            self.one_at = None;
        }
        if key == "allowOff" {
            self.deferred.remove("cycle");
        }
    }
}

impl App<'_> {
    pub(super) fn apply_saved_controls(&mut self, microphone: Option<u8>) {
        self.state.saved_controls = self.prefs.controls(self.preference_key().as_deref());
        self.state.microphone_side = microphone.filter(|side| *side <= 2);
        self.state
            .session
            .reconcile_control_saves(&self.state.saved_controls, self.state.microphone_side);
    }

    pub(super) async fn choose_control(
        &mut self,
        key: &str,
        value: u8,
        link: Option<&Link>,
    ) -> Result<()> {
        self.control(key, value, link).await?;
        if key == "mode" && self.state.session.pending_mode().is_some() {
            self.state.save_pending_mode = Some(value);
        } else {
            self.save_manual_choice(key, value);
        }
        Ok(())
    }

    fn save_manual_choice(&mut self, key: &str, value: u8) {
        let saved = self.remember_control(key, value);
        // A pinned preset can skip the save without resolving a manual choice.
        if saved.is_err() || self.state.saved_controls.get(key) == Some(&value) {
            self.state.session.report_control_save(key, value, saved);
        }
    }

    fn remember_control(&mut self, key: &str, value: u8) -> Result<()> {
        let address = self.preference_key().context("Device unavailable")?;
        let preset = self.prefs.get(Some(&address)).preset;
        if preset.is_some_and(|snapshot| snapshot.covers(key))
            || self.state.saved_controls.get(key) == Some(&value)
        {
            return Ok(());
        }
        let mut next = self.prefs.clone();
        next.remember_control(address, key, value);
        self.commit_preferences(next)
    }

    // A late Reading can answer an earlier edit while the new mode is still sent.
    pub(super) fn confirm_manual_mode(&mut self, reported: Option<u8>) {
        if reported.is_none() || self.state.session.pending_mode().is_some() {
            return;
        }
        let Some(mode) = self.state.save_pending_mode.take() else {
            return;
        };
        if reported == Some(mode) {
            self.save_manual_choice("mode", mode);
        }
    }

    pub(super) fn edit_deadline(&self) -> Option<Instant> {
        self.state.session.edit_deadline().map(Instant::from_std)
    }

    pub(super) fn expire_edits(&mut self) {
        self.state.session.expire_edits(std::time::Instant::now());
    }

    // A fresh control session must leave HD alone and keep the Bluetooth
    // connection's replay history. Recheck when handling the button press.
    pub(super) fn can_refresh_one(&self) -> bool {
        let state = &self.state;
        let session = &state.session;
        !state.demo
            && session.status == "ready"
            && session.device.pending_edits.is_unconfirmed("one")
            && session.edit_deadline().is_none()
            && state.remembered_hd.is_none()
            && (!state.microphone.offered() || state.microphone.can_enable())
            && state
                .current
                .as_ref()
                .is_some_and(|id| self.restore.controls.contains_key(id))
    }

    // Requesting notifications again may elicit otherwise missing reports.
    // Coalesce a reconnect batch or slider changes into one readback per burst.
    pub(super) fn schedule_readback(&mut self, key: &str) {
        let edits = &self.state.session.device.pending_edits;
        if edits.control(key).is_some() {
            self.state.readback_at = Some(Instant::now() + Duration::from_millis(350));
        }
    }

    pub(super) async fn request_missing_reports(&mut self, link: &Link) {
        self.state.readback_at = None;
        if self.state.session.device.pending_edits.has_controls() {
            // Ask for Readings only. Never repeat the write.
            let _ = link.request_reports().await;
        }
    }

    pub(super) async fn after_request(&mut self, req: &Request, quit: bool, startup: &mut Startup) {
        if req.key == "forgetPair" {
            startup.deferred.clear();
            startup.one_at = None;
            self.finish_replay(startup);
            self.consume_restore(startup);
            return;
        }
        if req.consumes_restore() {
            self.consume_restore(startup);
        } else if !quit {
            self.schedule_restore(startup);
        }
        startup.cancel_deferred(req.control_key());
        self.finish_replay(startup);
        match req.key.as_str() {
            "duck" | "duckMode" | "duckResume" => self.restore_volume().await,
            "pauseLast" => self.playback.cancel_resume(),
            _ => {}
        }
    }

    pub(super) fn schedule_restore(&self, startup: &mut Startup) {
        if !startup.allow_restore || self.state.session.device.model.is_none() {
            return;
        }
        // Late reports can unlock the saved mode. Start the settling interval once
        // it is available and cancel it again if a prerequisite disappears.
        if self.restore_mode().is_some() {
            startup
                .restore_at
                .get_or_insert_with(|| Instant::now() + Duration::from_secs(1));
        } else {
            startup.restore_at = None;
        }
    }

    fn mode_ready(&self, mode: u8) -> Option<u8> {
        let device = &self.state.session.device;
        device.settings.get("mode")?;
        device.command("mode", mode)?;
        Some(mode)
    }

    fn restore_mode(&self) -> Option<u8> {
        let mode = self
            .prefs
            .get(self.preference_key().as_deref())
            .preset
            .map(|preset| preset.mode)
            .or_else(|| self.state.saved_controls.get("mode").copied())?;
        self.mode_ready(mode)
    }

    fn manual_mode(&self) -> Option<u8> {
        self.state
            .saved_controls
            .get("mode")
            .copied()
            .and_then(|mode| self.mode_ready(mode))
    }

    pub(super) async fn restore_manual_mode(&mut self, link: Option<&Link>) -> Result<()> {
        if let Some(mode) = self.manual_mode() {
            self.control("mode", mode, link).await?;
        }
        Ok(())
    }

    // An AACP retry on the same Bluetooth link keeps profile and device changes.
    pub(super) async fn replay_saved(&mut self, link: Option<&Link>, startup: &mut Startup) {
        let Some(id) = self.state.current.as_deref() else {
            return;
        };
        if let Some((deferred, stem)) = self.restore.controls.get(id) {
            // Stem presses need local consent even when no write is due.
            self.state.session.device.stem = *stem;
            startup.deferred.clone_from(deferred);
            startup.replaying = true;
        } else {
            // A failed microphone write leaves the next AACP session to replay again.
            startup.replaying = self.restore_microphone_side(link).await;
            startup.deferred = self.saved_device_controls();
        }
        // The initial one-AirPod Reading can already be queued behind the model.
        if startup.deferred.contains_key("one") && self.state.session.device.supports("one") {
            startup.one_at = Some(Instant::now() + Duration::from_millis(350));
        }
        self.retry_deferred(startup, link).await;
    }

    pub(super) async fn restore_one(&mut self, startup: &mut Startup, link: Option<&Link>) {
        startup.one_at = None;
        if let Some((key, value)) = startup.deferred.remove_entry("one")
            && self.state.saved_controls.get(&key) == Some(&value)
        {
            let retry = self
                .replay_controls(Controls::from([(key, value)]), link)
                .await;
            startup.deferred.extend(retry);
        }
        self.finish_replay(startup);
    }

    // An AACP retry on this Bluetooth link may retry only the remaining choices.
    pub(super) fn finish_replay(&mut self, startup: &mut Startup) {
        if !startup.replaying {
            return;
        }
        let replay = (startup.deferred.clone(), self.state.session.device.stem);
        if let Some(id) = &self.state.current
            && self.restore.controls.get(id) != Some(&replay)
        {
            self.restore.controls.insert(id.clone(), replay);
        }
    }

    fn saved_device_controls(&self) -> Controls {
        let mut choices = self.state.saved_controls.clone();
        // Mode waits for initial readings and yields to a pinned listening snapshot.
        choices.remove("mode");
        choices
    }

    pub(super) async fn restore_controls(&mut self, link: Option<&Link>) -> Controls {
        self.replay_controls(self.saved_device_controls(), link)
            .await
    }

    pub(super) async fn retry_deferred(&mut self, startup: &mut Startup, link: Option<&Link>) {
        let mut choices = std::mem::take(&mut startup.deferred);
        // Preferences can be erased even if deleting a separate history file failed.
        choices.retain(|key, value| self.state.saved_controls.get(key) == Some(value));
        if self.state.session.device.settings.contains_key("one") {
            startup.one_at = None;
        }
        let waiting = startup.one_at.and_then(|_| choices.remove_entry("one"));
        startup.deferred = self.replay_controls(choices, link).await;
        startup.deferred.extend(waiting);
    }

    fn can_defer(&self, key: &str, value: u8) -> bool {
        const OFF: u8 = 1;
        let device = &self.state.session.device;
        match key {
            "optimized" => true,
            "cycle" if value & !device.cycle_mask() == OFF => {
                // An initial Off-disabled report can precede the reply to a saved
                // enable. Keep waiting in that case. Only command() can unlock Off.
                let permission = self
                    .state
                    .saved_controls
                    .get("allowOff")
                    .or_else(|| device.settings.get("allowOff"));
                device.supports("allowOff") && permission != Some(&0)
            }
            _ => false,
        }
    }

    fn defer_control(&self, deferred: &mut Controls, key: String, value: u8) {
        if self.can_defer(&key, value) {
            deferred.insert(key, value);
        }
    }

    async fn replay_controls(&mut self, choices: Controls, link: Option<&Link>) -> Controls {
        let mut deferred = Controls::new();
        // Sorted keys apply allowOff before cycle. Only a report can unlock Off or optimized.
        for (key, value) in choices {
            let device = &self.state.session.device;
            if !device.supports(&key) || device.settings.get(key.as_str()) == Some(&value) {
                continue;
            }
            if device.command(&key, value).is_none() {
                self.defer_control(&mut deferred, key, value);
                continue;
            }
            if self.control(&key, value, link).await.is_err() {
                self.state.session.report_error("Could not send command");
                // The next report or AACP session retries the write.
                deferred.insert(key, value);
            }
        }
        deferred
    }
}
