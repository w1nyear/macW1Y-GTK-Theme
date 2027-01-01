use super::{App, Link, Request, Startup, State};
use anyhow::{Context, Result, ensure};

impl State {
    pub(super) fn already_selected(&self, req: &Request) -> bool {
        req.key == "select" && self.session.status == "ready" && self.current == req.text
    }
}

impl App<'_> {
    pub(super) fn check_target(&self, req: &Request) -> Result<()> {
        ensure!(req.target == self.state.current, "Device changed");
        Ok(())
    }

    async fn select(&mut self, req: &Request) -> Result<()> {
        let pair = self.pair(req.text.as_deref())?;
        pair.connect().await?;
        self.preferred = Some(pair.id.clone());
        self.restore.refreshing = None;
        Ok(())
    }

    pub(super) async fn idle(&mut self, req: Request) -> bool {
        if req.reply.is_closed() {
            return false;
        }
        let result = self.idle_request(&req).await;
        let retry = result.is_ok() && matches!(req.key.as_str(), "refresh" | "select");
        let _ = req.reply.send(result.map(|()| self.state.revision));
        retry
    }

    pub(super) async fn idle_request(&mut self, req: &Request) -> Result<()> {
        ensure!(!super::PRIVATE_TRIAL, "No disconnected actions in the supervised trial");
        self.check_target(req)?;
        match req.key.as_str() {
            "history" | "clearHistory" | "eraseAllHistory" => {
                // Consent can be saved even when removing the readings fails.
                let result = self.history_command(req);
                self.publish()?;
                result
            }
            "forgetPair" | "retryKeys" => {
                let result = self.erase_pair(req, None).await;
                self.publish()?;
                result
            }
            "forget" => self.forget(req.text.as_deref()),
            "select" => self.select(req).await,
            "disconnect" if self.state.session.status == "sync" => {
                let device = self
                    .pair(req.target.as_deref())?
                    .device
                    .clone()
                    .context("Device unavailable")?;
                self.disconnect(&device).await
            }
            "connect" if self.state.session.status == "offline" => {
                self.pair(req.target.as_deref())?.connect().await
            }
            "language" | "indicator" => {
                self.preference(&req.key, req.value)?;
                self.publish()
            }
            "refresh" => Ok(()),
            _ => Err(anyhow::anyhow!("AirPods disconnected")),
        }
    }

    pub(super) async fn request(
        &mut self,
        req: Request,
        link: Option<&Link>,
        startup: &mut Startup,
    ) -> Result<bool> {
        if req.reply.is_closed() {
            return Ok(false);
        }
        let result = self.link_request(&req, link, Some(startup)).await;
        let quit = matches!(result, Ok(true));
        // A rejected, stale, or unrelated request must not cancel the active pair's restore.
        if result.is_ok() {
            self.after_request(&req, quit, startup).await;
        } else {
            self.schedule_restore(startup);
        }
        self.finish_request(req, result.map(|_| ()), quit)
    }

    pub(super) fn finish_request(
        &mut self,
        req: Request,
        result: Result<()>,
        quit: bool,
    ) -> Result<bool> {
        if quit {
            self.reset("starting");
        }
        self.publish()?;
        let _ = req.reply.send(result.map(|()| self.state.revision));
        Ok(quit)
    }

    pub(super) async fn link_request(
        &mut self,
        req: &Request,
        link: Option<&Link>,
        startup: Option<&mut Startup>,
    ) -> Result<bool> {
        self.check_target(req)?;
        ensure!(!super::PRIVATE_TRIAL, "Generic linked actions disabled in the supervised trial");
        if req.key == "refreshOne" {
            // Return to the catalog without asking BlueZ to disconnect the pair.
            ensure!(
                req.value == 1 && self.can_refresh_one(),
                "Command unavailable"
            );
            self.restore.refreshing.clone_from(&req.target);
            return Ok(true);
        }
        if self.state.already_selected(req) {
            return Ok(false);
        }
        if req.key == "select" {
            self.pair(req.text.as_deref())?;
            if let Some(link) = link {
                self.state.microphone.stop(link).await;
            }
            self.select(req).await?;
            return Ok(true);
        }
        self.apply(req, link, startup).await?;
        if self.state.profiles.automated() && req.is_listening() {
            self.trigger.manual();
        }
        Ok(req.key == "disconnect")
    }

    pub(super) async fn apply(
        &mut self,
        req: &Request,
        link: Option<&Link>,
        startup: Option<&mut Startup>,
    ) -> Result<()> {
        if matches!(
            req.key.as_str(),
            "history" | "clearHistory" | "eraseAllHistory"
        ) {
            return self.history_command(req);
        }
        ensure!(
            self.state.session.status == "ready" || req.key == "disconnect",
            "Controls unavailable"
        );
        match (req.key.as_str(), link) {
            ("microphone", _) => self.choose_microphone_side(req.value, link).await,
            ("hdMic" | "hdMicStereo" | "sessionHD" | "rememberHD", _) => {
                self.hd_request(req, link).await
            }
            ("profileApply", _) => {
                self.apply_preset(self.state.profiles.get(req.value)?, link, startup)
                    .await
            }
            ("profileSave" | "profileDelete" | "profileRule" | "profileDetect", _) => {
                self.edit_profile(req, link).await
            }
            ("forgetPair" | "retryKeys", _) => self.erase_pair(req, link).await,
            ("forget", _) => self.forget(req.text.as_deref()),
            ("proximity", _) if req.value == 0 => self.forget(req.target.as_deref()),
            ("proximity", Some(link)) => {
                self.check_proximity(req.value)?;
                // This task reads the response only after the preference is committed and published.
                link.send(crate::proximity::REQUEST)
                    .await
                    .context("Could not request proximity keys")?;
                self.preference(&req.key, req.value)
            }
            (
                "pause" | "popup" | "alerts" | "osd" | "exportBattery" | "proximity"
                | "autoConnect" | "lidPopup" | "pauseLast" | "duckMode" | "duckResume" | "restore"
                | "language" | "resume" | "duck" | "indicator",
                _,
            ) => self.preference(&req.key, req.value),
            ("disconnect", Some(link)) => {
                self.state.microphone.stop(link).await;
                self.disconnect(&link.device).await
            }
            (key @ ("volume" | "mute" | "output"), audio) => match audio {
                Some(link) => self.change_audio(req, link).await,
                None => self.state.demo_audio(key, req.value),
            },
            ("rename", _) => {
                self.rename(req.text.as_deref().context("Invalid value")?, link)
                    .await
            }
            _ => match req.remembered_control() {
                Some(key) => self.choose_control(key, req.value, link).await,
                None => self.control(&req.key, req.value, link).await,
            },
        }
    }

    async fn rename(&mut self, name: &str, link: Option<&Link>) -> Result<()> {
        let packet = self
            .state
            .session
            .device
            .rename(name)
            .context("Invalid AirPods name")?;
        if let Some(link) = link {
            return link.send(&packet).await.context("Could not send command");
        }
        self.state.name = name.to_owned();
        if let Some(pair) = self
            .state
            .pairs
            .iter_mut()
            .find(|p| Some(&p.id) == self.state.current.as_ref())
        {
            pair.name = name.to_owned();
        }
        Ok(())
    }

    pub(super) async fn control(
        &mut self,
        key: &str,
        value: u8,
        link: Option<&Link>,
    ) -> Result<()> {
        self.send_control(key, value, async |frame| {
            if let Some(link) = link {
                link.send(frame).await?;
            }
            Ok(())
        })
        .await?;
        // Profiles and reconnects can also turn detection off without a reply.
        if key == "conversation" && value == 0 {
            self.restore_volume().await;
        }
        Ok(())
    }

    pub(super) async fn send_control(
        &mut self,
        key: &str,
        value: u8,
        send: impl AsyncFnOnce(&[u8]) -> Result<()>,
    ) -> Result<()> {
        let frame = self
            .state
            .session
            .device
            .command(key, value)
            .context("Command unavailable")?;
        if key == "mode" {
            if !self.state.session.needs_mode(value) {
                // Only choosing the current Reading supersedes an expired save.
                if self.state.session.pending_mode().is_none() {
                    self.state.save_pending_mode = None;
                }
                self.state.session.keep_mode();
                return Ok(());
            }
            self.state.session.ensure_mode_idle()?;
        }
        send(&frame).await.context("Could not send command")?;
        if key == "mode" {
            self.state.save_pending_mode = None;
        }
        if !self.state.demo || key == "stem" {
            self.state.session.sent(key, value);
            self.schedule_readback(key);
        } else {
            self.state.session.report(&frame);
        }
        Ok(())
    }
}
