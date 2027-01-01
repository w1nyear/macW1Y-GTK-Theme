use super::{App, Link, Request, Startup};
use anyhow::{Context, Result, ensure};
use plasmapods::audio;
use tokio::time::{Duration, timeout};

impl App<'_> {
    pub(super) async fn restore_listening(&mut self, link: Option<&Link>) {
        let preset = self.prefs.get(self.preference_key().as_deref()).preset;
        let result = if let Some(preset) = preset {
            let changes = preset.reconnect_changes(&self.state.session.device);
            self.send_changes(changes, link, None).await
        } else {
            self.restore_manual_mode(link).await
        };
        if result.is_err() {
            self.state
                .session
                .report_error("Could not restore listening settings");
        }
    }

    pub(super) async fn apply_preset(
        &mut self,
        preset: crate::preferences::Preset,
        link: Option<&Link>,
        mut startup: Option<&mut Startup>,
    ) -> Result<()> {
        let session = &self.state.session;
        session.ensure_mode_idle()?;
        ensure!(
            session.device.settings.contains_key("mode")
                && session.device.command("mode", preset.mode).is_some(),
            "Listening mode unavailable"
        );
        let changes = preset.profile_changes(&session.device);
        self.send_changes(changes, link, startup.as_deref_mut())
            .await?;
        if let Some(startup) = startup {
            // A successful profile also supersedes restores for matching Readings.
            let device = &self.state.session.device;
            startup.deferred.retain(|key, _| {
                !preset.covers(key) || !device.settings.contains_key(key.as_str())
            });
            self.finish_replay(startup);
        }
        Ok(())
    }

    async fn send_changes(
        &mut self,
        changes: Vec<(&'static str, u8)>,
        link: Option<&Link>,
        mut startup: Option<&mut Startup>,
    ) -> Result<()> {
        for (key, value) in changes {
            self.control(key, value, link).await?;
            // A later failure in the batch cannot undo a write already sent.
            if let Some(startup) = startup.as_deref_mut()
                && startup.deferred.remove(key).is_some()
            {
                self.finish_replay(startup);
            }
        }
        Ok(())
    }

    pub(super) async fn edit_profile(&mut self, req: &Request, link: Option<&Link>) -> Result<()> {
        let address = self.preference_key().context("Device unavailable")?;
        let mut next = self.prefs.clone();
        let profiles = next.profiles.entry(address).or_default();
        match req.key.as_str() {
            "profileSave" => profiles.save(req.value, &self.state.session)?,
            "profileDetect" => {
                let app = if let Some(link) = link {
                    timeout(
                        Duration::from_secs(2),
                        audio::active_app(self.bus, link.device.address()),
                    )
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .flatten()
                    .context("Play audio from a single app on these AirPods")?
                } else {
                    "org.example.Music".to_owned()
                };
                profiles.bind(&format!("{}:{app}", req.value))?;
            }
            "profileDelete" => profiles.remove(req.value)?,
            "profileRule" => profiles.bind(req.text.as_deref().context("Invalid value")?)?,
            _ => anyhow::bail!("Command unavailable"),
        }
        let newly_assigned = self.trigger.newly_assigned(&self.state.profiles, profiles);
        self.commit_preferences(next)?;
        if newly_assigned {
            self.trigger = Default::default();
        }
        Ok(())
    }

    pub(super) async fn on_application(
        &mut self,
        app: Option<String>,
        link: Option<&Link>,
        mut startup: Option<&mut Startup>,
    ) {
        let Some(preset) = self
            .trigger
            .change(app)
            .and_then(|app| self.state.profiles.for_app(app))
        else {
            return;
        };
        let preset = preset.without_pending(&self.state.session.device.pending_edits);
        if self
            .apply_preset(preset, link, startup.as_deref_mut())
            .await
            .is_ok()
        {
            if let Some(startup) = startup {
                self.consume_restore(startup);
            }
        } else {
            self.state
                .session
                .report_error("Could not apply listening profile");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        Model, Startup,
        lifecycle::{app, private_bus},
    };
    use anyhow::Result;

    #[tokio::test]
    async fn failed_profile_batch_preserves_earlier_writes() -> Result<()> {
        let (_daemon, bus) = private_bus().await;
        let mut app = app(&bus);
        app.state.current = Some("demo-0".into());
        app.state.simulate(Model::lookup("A3048").unwrap());
        app.state.demo = false;
        app.state.saved_controls.insert("level".into(), 0);
        let mut startup = Startup {
            deferred: app.state.saved_controls.clone(),
            replaying: true,
            ..app.startup()?
        };
        app.finish_replay(&mut startup);
        // Reject the second write without a Bluetooth socket.
        app.state.session.sent("mode", 3);
        let result = app
            .send_changes(vec![("level", 80), ("mode", 2)], None, Some(&mut startup))
            .await;
        assert_eq!(
            result.unwrap_err().to_string(),
            "Listening mode change in progress"
        );
        assert!(app.restore.controls["demo-0"].0.is_empty());
        app.retry_deferred(&mut startup, None).await;
        assert_eq!(
            app.state.session.device.pending_edits.control("level"),
            Some(80)
        );
        Ok(())
    }
}
