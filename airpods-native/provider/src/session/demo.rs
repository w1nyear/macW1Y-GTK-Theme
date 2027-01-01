use super::{App, Model, Pair, Request, State};
use anyhow::{Context, Result, ensure};

impl State {
    pub(super) fn demo_audio(&mut self, key: &str, value: u8) -> Result<()> {
        match (key, value) {
            ("output", 1) => self.default_output = true,
            ("volume", 0..=100) => self.volume = Some(value),
            ("mute", 0..=1) => self.muted = value == 1,
            _ => anyhow::bail!("Command unavailable"),
        }
        Ok(())
    }

    pub(super) fn simulate(&mut self, model: Model) {
        self.demo = true;
        self.microphone.demo(model.recording);
        self.session.status = "ready";
        self.name = model.name.into();
        self.session.device = plasmapods::Device {
            model: Some(model),
            headphones: model.headphones,
            ..Default::default()
        };
        self.session.device.firmware = Some("DEMO".into());
        self.session.device.extra_firmware = [
            Some("DEMO2".into()),
            Some("1.0.0".into()),
            Some("9441861".into()),
        ];
        self.session.device.details.serials[0] = Some("DEMO123".into());
        if self.session.device.supports("optimized") {
            self.session
                .device
                .receive(&[4, 0, 4, 0, 9, 0, 0x3b, 1, 0, 0, 0]);
        }
        self.volume = Some(62);
        self.codec = "AAC".into();
        let battery: &[u8] = if model.headphones {
            &[4, 0, 4, 0, 4, 0, 1, 1, 1, 81, 2, 0]
        } else {
            &[
                4, 0, 4, 0, 4, 0, 3, 4, 1, 86, 2, 0, 2, 1, 92, 2, 0, 8, 1, 64, 1, 0,
            ]
        };
        self.session.device.receive(battery);
        self.session.device.receive(&[4, 0, 4, 0, 6, 0, 0, 0]);
        for (key, value) in [
            (
                "mode",
                if self.session.device.supports("level") {
                    4
                } else {
                    2
                },
            ),
            ("level", 42),
            ("conversation", 1),
            ("one", 0),
            ("personal", 0),
            ("microphone", 0),
            ("hold", 0),
            ("allowOff", 1),
            ("cycle", 6),
            ("press", 0),
            ("swipe", 1),
            ("swipeInterval", 1),
            ("chime", 75),
            ("crown", 0),
            ("calls", 0),
        ] {
            if let Some(frame) = self.session.device.command(key, value) {
                self.session.device.receive(&frame);
            }
        }
    }
}

impl App<'_> {
    async fn show_demo(&mut self, id: Option<&str>) -> Result<()> {
        let pair = self.pair(id)?.clone();
        self.reset("ready");
        self.state.current = Some(pair.id.clone());
        for item in &mut self.state.pairs {
            item.connected = item.id == pair.id;
        }
        self.apply_preferences();
        self.state
            .simulate(pair.demo.context("Device unavailable")?);
        self.state.name = pair.name;
        self.restore_microphone_side(None).await;
        self.restore_controls(None).await;
        self.restore_listening(None).await;
        Ok(())
    }
    pub(super) async fn demo(&mut self, models: Vec<Model>) -> Result<()> {
        self.state.pairs = models
            .into_iter()
            .enumerate()
            .map(|(i, m)| Pair::simulated(i, m))
            .collect();
        self.show_demo(Some("demo-0")).await?;
        self.publish()?;
        loop {
            let req = tokio::select! {
                _ = self.nearby.changed() => { self.publish()?; continue; }
                req = self.rx.recv() => match req { Some(req) => req, None => break },
            };
            if req.reply.is_closed() {
                continue;
            }
            let result = self.demo_request(&req).await;
            self.finish_request(req, result, false)?;
        }
        Ok(())
    }
    async fn demo_request(&mut self, req: &Request) -> Result<()> {
        self.check_target(req)?;
        match req.key.as_str() {
            "demoLid" => self.demo_lid(req.value),
            "history" | "clearHistory" | "eraseAllHistory" => self.history_command(req),
            "forgetPair" | "retryKeys" => self.erase_pair(req, None).await,
            "forget" if self.state.session.status != "ready" => self.forget(req.text.as_deref()),
            "select" if self.state.already_selected(req) => Ok(()),
            "select" => self.show_demo(req.text.as_deref()).await,
            "connect" => self.show_demo(req.target.as_deref()).await,
            "language" | "indicator" => self.preference(&req.key, req.value),
            _ if self.state.session.status != "ready" => anyhow::bail!("AirPods disconnected"),
            "demoApp" => {
                self.on_application(req.text.clone().filter(|s| !s.is_empty()), None, None)
                    .await;
                Ok(())
            }
            "disconnect" => {
                self.reset("offline");
                for pair in &mut self.state.pairs {
                    pair.connected = false
                }
                Ok(())
            }
            _ => self.link_request(req, None, None).await.map(|_| ()),
        }
    }

    fn demo_lid(&self, value: u8) -> Result<()> {
        ensure!(
            self.state.session.status == "offline" && self.state.proximity && value <= 1,
            "Command unavailable"
        );
        self.nearby.demo_lid(
            self.state
                .current
                .as_deref()
                .context("Device unavailable")?,
            value == 1,
            self.state.lid_popup,
        );
        Ok(())
    }
}
