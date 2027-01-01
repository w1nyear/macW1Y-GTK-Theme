use super::{App, Link, Request, Sink};
use anyhow::Result;
use plasmapods::audio;
use tokio::time::{Duration, timeout};

impl App<'_> {
    pub(super) async fn restore_volume(&mut self) {
        // A private HD trial must not start or touch host conversation volume.
        if super::PRIVATE_TRIAL { return; }
        self.playback.cancel_conversation();
        if let Some(worker) = &self.conversation {
            worker.limit(100, false).await
        }
    }

    pub(super) async fn conversation_event(&mut self, frame: &[u8]) {
        // A private HD trial must not start or touch host conversation volume.
        if super::PRIVATE_TRIAL { return; }
        let state = &self.state;
        let policy = audio::ConversationPolicy {
            mode: state.duck_mode,
            volume: state.duck,
            resume: state.duck_resume,
        };
        if let Some(speech) = policy.speech(&state.session.device, frame)
            && let Some(worker) = &self.conversation
        {
            let action = self.playback.conversation(self.bus, worker, speech);
            let _ = timeout(Duration::from_secs(2), action).await;
        }
    }

    pub(super) async fn wear_change(
        &mut self,
        address: bluer::Address,
        before: Option<u8>,
        pause: bool,
    ) {
        let worn = self.state.session.device.worn;
        if before != worn {
            // A session can be ready before it reports wear. Keep the pair through retries until then.
            self.restore.refreshing = None;
            self.playback.cancel_conversation();
        }
        let policy = audio::PausePolicy {
            enabled: pause,
            resume: self.state.resume,
            last_only: self.state.pause_last,
        };
        let change = match (before, worn) {
            // Only a pause retained across a refresh can resume on the first report.
            (None, Some(count)) if policy.resume => Some(audio::Wear::Reinserted(count)),
            _ => audio::Wear::with_policy(before, worn, policy),
        };
        if let Some(change) = change {
            let action = self.playback.wear(self.bus, address, change);
            let _ = timeout(Duration::from_secs(2), action).await;
        }
    }

    /// Returns whether the output plays stereo A2DP.
    pub(super) fn sync_audio(&mut self, sink: Option<&Sink>) -> bool {
        self.state.default_output = sink.is_some_and(|s| s.default_output);
        self.state.volume = sink.map(|s| s.volume);
        self.state.muted = sink.is_some_and(|s| s.muted);
        self.state.codec = sink.map(|s| s.codec.clone()).unwrap_or_default();
        sink.is_some_and(|s| s.stereo_a2dp)
    }

    pub(super) async fn change_audio(&mut self, req: &Request, link: &Link) -> Result<()> {
        let address = link.device.address();
        if let ("volume", 0..=100, Some(worker)) = (req.key.as_str(), req.value, &self.conversation)
        {
            worker.set_volume(req.value).await?;
        } else {
            Sink::find(address).await?.set(&req.key, req.value).await?;
        }
        self.sync_audio(Sink::monitored(address).await.ok().as_ref());
        Ok(())
    }
}
