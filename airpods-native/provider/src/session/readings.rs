use super::{App, Duration, Instant, Link, Startup, timeout};
use anyhow::Result;
use plasmapods::audio;

impl App<'_> {
    pub(super) async fn handle_frame(
        &mut self,
        link: &Link,
        data: &mut [u8],
        startup: &mut Startup,
    ) -> Result<()> {
        #[cfg(feature="lab-combined-control")]
        if super::PRIVATE_TRIAL && data.len() <= 1024
            && (matches!(data.get(..6), Some([4, 0, 4, 0, 0x0e | 0x11 | 0x2e, 0]))
                || data.starts_with(&[4,0,4,0,9,0,6]))
            && self.state.lab_binding.as_ref().is_some_and(|b| b.matches_link(link.device.adapter_name(), &link.device.address().to_string()))
        {
            if let Some(runtime) = std::env::var_os("XDG_RUNTIME_DIR") {
                let path = std::path::PathBuf::from(runtime).join("airpods-native-routing.sock");
                if let Ok(sock) = std::os::unix::net::UnixDatagram::unbound() {
                    if sock.set_nonblocking(true).is_ok() {
                        let _ = sock.send_to(data, path);
                    }
                }
            }
        }
        if data.starts_with(&[4, 0, 4, 0, 0x31, 0]) {
            if !super::PRIVATE_TRIAL {
                self.nearby.receive(link.device.address(), data);
            }
            #[cfg(feature="lab-combined-control")]
            if super::PRIVATE_TRIAL && self.state.session.device.model.is_some_and(|m|m.number=="A3047")
                && self.state.lab_binding.as_ref().is_some_and(|b| b.matches_link(link.device.adapter_name(), &link.device.address().to_string())) {
                crate::proximity::local::enroll(data);
            }
            zeroize::Zeroize::zeroize(data);
            return Ok(());
        }
        if !startup.subscribed && data.starts_with(&[1, 0, 4, 0]) {
            startup.subscribed = true;
            #[cfg(feature = "lab-combined-control")]
            super::diag_event("skip.subscribe.ack_d");
            #[cfg(not(feature = "lab-combined-control"))]
            link.subscribe().await?;
        }
        // Allow initial reports to settle once, unless a manual command intervenes.
        let waiting_for_model = self.state.session.device.model.is_none();
        self.report(link, data).await;
        if waiting_for_model && self.state.session.device.model.is_some() {
            self.replay_saved(Some(link), startup).await;
        } else if !startup.deferred.is_empty() {
            self.retry_deferred(startup, Some(link)).await;
        }
        self.finish_replay(startup);
        self.schedule_restore(startup);
        Ok(())
    }

    async fn report(&mut self, link: &Link, frame: &[u8]) {
        let device = &self.state.session.device;
        let address = link.device.address();
        let before = device.worn;
        #[cfg(feature = "lab-wear-projection")]
        let prior_wear = (device.worn, device.positions);
        if let Some(press) = device.press(frame) {
            let _ = timeout(
                Duration::from_secs(2),
                self.playback.skip(self.bus, address, press),
            )
            .await;
            return;
        }
        #[cfg(feature = "lab-ca-write")]
        let prior_ca=crate::ipc::lab_ca_gate::known(device.settings.get("conversation").copied());
        let was_disabled = device.conversation_disabled();
        #[cfg(feature = "lab-battery-projection")]
        let battery_reading = plasmapods::Session::is_battery_reading(frame);
        let Some(event) = self.state.session.report(frame) else {
            #[cfg(feature = "lab-battery-projection")]
            if battery_reading { self.state.lab_battery.invalidate(); }
            self.conversation_event(frame).await;
            return;
        };
        #[cfg(feature = "lab-wear-projection")]
        {
            use crate::ipc::wear_projection::{boottime_ms, Position, Wear};
            use plasmapods::Position as StockPosition;
            let device = &self.state.session.device;
            let after = (device.worn, device.positions);
            if !device.model.is_some_and(|m|m.number=="A3047") {
                self.state.lab_wear = None;
            } else if prior_wear != after {
                self.state.lab_wear = self.state.lab_binding.as_ref()
                    .filter(|s| s.matches_link(link.device.adapter_name(), &link.device.address().to_string()))
                    .and_then(|_| Wear::changed(self.lab_binding_epoch, boottime_ms()?,
                        device.model.is_some_and(|m| m.number == "A3047"), true,
                        device.worn, device.positions.map(|roles|roles.map(|p|match p {
                            StockPosition::InEar => Position::In,
                            StockPosition::OutOfEar => Position::Out,
                            StockPosition::InCase => Position::Case,
                            StockPosition::Disconnected => Position::Disconnected,
                        }))));
            }
        }
        #[cfg(feature = "lab-ca-write")]
        if super::PRIVATE_TRIAL {
            let d=&self.state.session.device;
            // Store typed receipts only for the exact Link. Some stock initial
            // settings arrive before identification. Capability and A3047
            // remain mandatory before exposing or dispatching any action.
            if self.state.lab_binding.as_ref().is_some_and(|b|
                  b.matches_link(link.device.adapter_name(),&link.device.address().to_string())) {
                let reported=crate::ipc::lab_ca_gate::known(d.settings.get("conversation").copied());
                self.state.lab_ca_report=self.state.lab_ca_report.observed(self.lab_binding_epoch,prior_ca,reported);
            }
        }
        if !was_disabled && self.state.session.device.conversation_disabled() {
            self.restore_volume().await;
        }
        #[cfg(feature = "lab-battery-projection")]
        if battery_reading && super::PRIVATE_TRIAL {
            let device = &self.state.session.device;
            let exact = device.model.is_some_and(|m|m.number=="A3047") && !device.headphones &&
                self.state.lab_binding.as_ref().is_some_and(|b|
                    b.matches_link(link.device.adapter_name(), &link.device.address().to_string()));
            if let Some(now) = crate::ipc::battery_projection::boottime_ms().filter(|_|exact) {
                self.state.lab_battery.report(self.lab_binding_epoch, now, device.reported,
                    device.levels, device.charging, device.optimized);
            } else {
                self.state.lab_battery.invalidate();
            }
        }
        #[cfg(feature = "lab-listening-write")]
        if super::PRIVATE_TRIAL && event.mode.is_some() {
            let device=&self.state.session.device;
            let valid=device.model.is_some_and(|m|m.number=="A3047") &&
                self.state.lab_binding.as_ref().is_some_and(|b|
                    b.matches_link(link.device.adapter_name(), &link.device.address().to_string()));
            let mode=event.mode.filter(|v|valid && self.state.session.pending_mode().is_none() &&
                device.settings.get("mode")==Some(v));
            self.state.lab_listening_report.observe(self.lab_binding_epoch,mode,
                super::trial_hd_gate::now_ms().unwrap_or(0));
        }
        self.confirm_manual_mode(event.mode);
        self.update_readings(frame);
        if event.connected {
            self.on_ready(link).await;
        }
        if let Some(level) = event.low_charge {
            tokio::spawn(audio::notify(self.state.language, Some(level)));
        }
        self.wear_change(address, before, event.pause).await;
    }

    pub(super) fn update_readings(&mut self, frame: &[u8]) {
        if frame.starts_with(&[4, 0, 4, 0, 0x1d, 0])
            && let Some(alias) = &self.state.session.device.details.alias
        {
            self.state.name.clone_from(alias);
        }
        if plasmapods::Session::is_battery_reading(frame) && self.record_battery().is_err() {
            self.state
                .session
                .report_error("Battery history unavailable");
        }
    }

    async fn on_ready(&mut self, link: &Link) {
        let managed_proximity = super::PRIVATE_TRIAL && cfg!(feature="lab-combined-control")
            && self.state.session.device.model.is_some_and(|m| m.number=="A3047");
        if managed_proximity {
            super::diag_event("defer.proximity.30_g");
        } else if !super::PRIVATE_TRIAL && self.state.proximity
            && link.send(crate::proximity::REQUEST).await.is_err()
        {
            self.state
                .session
                .report_error("Could not request proximity keys");
        }
        if self.state.popup {
            self.notify_once(link.device.address());
        }
    }

    fn notify_once(&mut self, address: bluer::Address) {
        if self.last_notice.is_some_and(|(previous, time)| {
            previous == address && time.elapsed() < Duration::from_secs(30)
        }) {
            return;
        }
        self.last_notice = Some((address, Instant::now()));
        tokio::spawn(audio::notify(self.state.language, None));
    }
}
