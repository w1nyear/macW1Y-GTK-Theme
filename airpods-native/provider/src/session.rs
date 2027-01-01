#[cfg(feature="lab-combined-control")]
mod routing;
#[cfg(feature="lab-combined-control")]
mod advanced;
#[cfg(feature = "lab-bound-hd")]
mod trial_hd;
#[cfg(any(feature = "lab-bound-hd", feature = "lab-listening-write"))]
pub(crate) mod trial_hd_gate;
#[cfg(feature = "lab-listening-write")]
mod trial_listening;
#[cfg(all(feature = "lab-listening-write", feature = "lab-bound-hd"))]
compile_error!("Listening-write and HD are separate private trials");
mod bluez;
#[cfg(feature = "lab-ca-write")]
mod trial_ca;
#[cfg(feature = "lab-supervised-scope")]
mod supervised_scope;
#[cfg(feature = "lab-supervised-scope")]
mod supervised_evidence;
mod commands;
mod connection;
use connection::Restore;
mod controls;
mod demo;
mod forget;
mod hd;
mod listening;
mod output;
mod preferences;
mod publish;
mod readings;

use crate::{
    bluetooth::{self, Catalog, Link, Pair},
    ipc::{Published, Request},
    preferences::Preferences,
};
use anyhow::{Context, Result};
use plasmapods::audio::{self, Sink};
use plasmapods::{Model, Session};
use serde::Serialize;
use std::collections::HashMap;
use tokio::sync::{mpsc, watch};

#[derive(Default, Serialize)]
struct State {
    #[cfg(feature = "lab-binding-readonly")]
    #[serde(skip)]
    lab_binding: Option<crate::ipc::lab_binding::Selection>,
    #[cfg(feature = "lab-listening-write")]
    #[serde(skip)]
    lab_listening_report: crate::ipc::lab_listening_action::Report,
    #[cfg(feature = "lab-wear-projection")]
    #[serde(skip)]
    lab_wear: Option<crate::ipc::wear_projection::Wear>,
    #[cfg(feature = "lab-battery-projection")]
    #[serde(skip)]
    lab_battery: crate::ipc::battery_projection::Battery,
    #[cfg(feature = "lab-ca-write")]
    #[serde(skip)]
    lab_ca_report: crate::ipc::lab_ca_gate::Report,
    revision: u64,
    #[serde(flatten)]
    microphone: crate::microphone::Microphone,
    #[serde(rename = "rememberedHD")]
    remembered_hd: Option<crate::microphone::Mode>,
    #[serde(rename = "microphoneSide")]
    microphone_side: Option<u8>,
    #[serde(rename = "savedControls")]
    saved_controls: crate::preferences::Controls,
    #[serde(rename = "canRefreshOne")]
    can_refresh_one: bool,
    #[serde(skip)]
    save_pending_mode: Option<u8>,
    #[serde(skip)]
    readback_at: Option<Instant>,
    #[serde(skip)]
    hd_ear_deadline: Option<Instant>,
    #[serde(skip)]
    hd_playback: &'static str,
    demo: bool,
    pairs: Vec<Pair>,
    current: Option<String>,
    indicator: bool,
    osd: bool,
    default_output: bool,
    restore: bool,
    profiles: crate::profiles::Profiles,
    history_enabled: bool,
    history: crate::history::View,
    proximity: bool,
    nearby_ids: Vec<String>,
    #[serde(rename = "keyRemovals")]
    key_removals: std::collections::BTreeMap<String, crate::proximity::Removal>,
    nearby: crate::proximity::Snapshots,
    #[serde(rename = "lidPopup")]
    lid_popup: bool,
    #[serde(rename = "pauseLast")]
    pause_last: bool,
    #[serde(rename = "duckMode")]
    duck_mode: u8,
    #[serde(rename = "duckResume")]
    duck_resume: bool,
    #[serde(rename = "autoConnect")]
    auto_connect: bool,
    #[serde(rename = "exportBattery")]
    export_battery: bool,
    battery_unavailable: bool,
    #[serde(flatten)]
    session: Session,
    name: String,
    modes: Vec<u8>,
    cycle_mask: u8,
    muted: bool,
    volume: Option<u8>,
    codec: String,
    popup: bool,
    resume: bool,
    duck: u8,
    language: u8,
}

use tokio::time::{Duration, Instant, timeout};

// Diagnostic labels are fixed strings; no peer identity, frame or error data.
pub(super) fn diag_event(event: &str) {
    if !cfg!(feature = "lab-combined-control") { return; }
    use std::os::unix::net::UnixDatagram;
    use std::sync::OnceLock;
    static START: OnceLock<std::time::Instant> = OnceLock::new();
    static JOURNAL: OnceLock<Option<UnixDatagram>> = OnceLock::new();
    let elapsed = START.get_or_init(std::time::Instant::now).elapsed().as_micros();
    let Some(socket) = JOURNAL.get_or_init(|| {
        let socket = UnixDatagram::unbound().ok()?;
        socket.set_nonblocking(true).ok()?;
        Some(socket)
    }) else { return; };
    let message = format!("MESSAGE=airpods-native-diag t_us={elapsed} event={event}\nSYSLOG_IDENTIFIER=airpods-native-diag\n");
    let _ = socket.send_to(message.as_bytes(), "/run/systemd/journal/socket");
}

/// Compile-time, supervised-only draft; the normal build is unchanged.
pub(crate) const PRIVATE_TRIAL: bool = option_env!("PLASMAPODS_PRIVATE_TRIAL_BUILD").is_some();

pub(super) fn private_trial_hd_command(key: &str, value: u8, target: bool, linked: bool) -> bool {
    key == "hdMic" && matches!(value, 0 | 1) && target && linked
}

pub async fn run(
    demo: Option<Vec<Model>>,
    tx: watch::Sender<Published>,
    rx: mpsc::Receiver<Request>,
    bus: &zbus::Connection,
    #[cfg(feature = "lab-ca-write")] ca_rx:mpsc::Receiver<crate::ipc::lab_ca_ipc::Request>,
) -> Result<()> {
    diag_event("session.start");
    anyhow::ensure!(!PRIVATE_TRIAL || demo.is_none(), "Demo unavailable in the supervised trial");
    #[cfg(feature = "lab-supervised-scope")]
    let supervised=supervised_scope::Scope::from_operator().await?;
    let mut app = App {
        state: State {
            demo: demo.is_some(),
            session: Session::new("starting", false),
            popup: !PRIVATE_TRIAL,
            ..State::default()
        },
        tx,
        rx,
        #[cfg(feature = "lab-ca-write")]
        ca_rx,
        bus,
        last_notice: None,
        preferred: None,
        trigger: Default::default(),
        restore: Restore::default(),
        prefs: Preferences::default(),
        nearby: crate::proximity::Service::new(bus),
        playback: Default::default(),
        history: Default::default(),
        conversation: None,
        volume_restore: HashMap::new(),
        #[cfg(feature = "lab-bound-hd")]
        lab_hd: trial_hd_gate::Ledger::default(),
        #[cfg(feature = "lab-bound-hd")]
        lab_hd_deadline: None,
        #[cfg(feature = "lab-binding-readonly")]
        lab_binding_epoch: 0,
        #[cfg(feature = "lab-binding-readonly")]
        lab_bluez_owner: None,
    };
    if let Some(model) = demo {
        return app.demo(model).await;
    }
    app.prefs = Preferences::load();
    app.apply_preferences();
    use tokio::signal::unix::{SignalKind, signal};
    let mut term = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let result = tokio::select! {
        result = async{
            #[cfg(feature = "lab-supervised-scope")]
            {app.supervised_live(supervised).await.map_err(|_|anyhow::anyhow!("Exact supervised scope ended"))}
            #[cfg(not(feature = "lab-supervised-scope"))]
            {app.live().await}
        } => result,
        _ = term.recv() => Ok(()),
        _ = interrupt.recv() => Ok(()),
    };
    app.stop_conversation();
    let restores = std::mem::take(&mut app.volume_restore);
    let restore = async {
        for restore in restores.into_values() {
            let _ = restore.await;
        }
    };
    tokio::join!(restore, app.state.microphone.shutdown());
    result
}

async fn wait_trial_caller_loss(bus:&zbus::Connection){
    #[cfg(feature = "lab-bound-hd")]
    if PRIVATE_TRIAL && crate::ipc::lab_binding::trial_build(){
        return crate::ipc::lab_binding_ipc::caller_lost(bus).await
    }
    #[cfg(feature = "lab-listening-write")]
    if PRIVATE_TRIAL && crate::ipc::lab_binding::trial_build(){
        return crate::ipc::lab_listening_write_ipc::caller_lost(bus).await
    }
    let _=bus;
    std::future::pending().await
}

async fn wait_until(deadline: Option<Instant>) {
    match deadline {
        Some(when) => tokio::time::sleep_until(when).await,
        None => std::future::pending().await,
    }
}

#[derive(Default)]
struct Startup {
    subscribed: bool,
    deferred: crate::preferences::Controls,
    one_at: Option<Instant>,
    allow_restore: bool,
    restore_at: Option<Instant>,
    replaying: bool,
}

struct App<'a> {
    #[cfg(feature = "lab-bound-hd")]
    lab_hd: trial_hd_gate::Ledger,
    #[cfg(feature = "lab-bound-hd")]
    lab_hd_deadline: Option<Instant>,
    #[cfg(feature = "lab-binding-readonly")]
    lab_binding_epoch: u64,
    #[cfg(feature = "lab-binding-readonly")]
    lab_bluez_owner: Option<String>,
    state: State,
    tx: watch::Sender<Published>,
    rx: mpsc::Receiver<Request>,
    #[cfg(feature = "lab-ca-write")]
    ca_rx:mpsc::Receiver<crate::ipc::lab_ca_ipc::Request>,
    bus: &'a zbus::Connection,
    history: crate::history::History,
    playback: audio::Playback,
    conversation: Option<audio::Conversation>,
    // Each pair keeps its own pending restore until it reconnects.
    volume_restore: HashMap<bluer::Address, tokio::task::JoinHandle<Option<audio::Fade>>>,
    prefs: Preferences,
    nearby: crate::proximity::Service,
    preferred: Option<String>,
    trigger: crate::profiles::Trigger,
    restore: Restore,
    last_notice: Option<(bluer::Address, Instant)>,
}
impl App<'_> {
    fn reset(&mut self, status: &'static str) {
        if status == "radio" {
            self.state.pairs.clear();
            self.state.current = None;
            self.restore = Restore::default();
        }
        self.history.disconnect();
        if self.state.demo || status == "radio" {
            self.trigger = Default::default();
        }
        // The same Bluetooth connection can still resume a player paused on removal.
        if self.restore.refreshing.is_some() {
            self.playback.cancel_conversation();
        } else {
            self.playback = Default::default();
        }
        self.stop_conversation();
        self.state = State {
            revision: self.state.revision,
            demo: self.state.demo,
            pairs: std::mem::take(&mut self.state.pairs),
            current: self.state.current.take(),
            session: self.state.session.retry(status),
            ..Default::default()
        };
        if status == "unavailable"
            && let Ok(pair) = self.pair(self.state.current.as_deref())
        {
            self.state.name = pair.name.clone();
        }
        self.apply_preferences();
    }
    fn pair(&self, id: Option<&str>) -> Result<&Pair> {
        self.state
            .pairs
            .iter()
            .find(|p| Some(p.id.as_str()) == id)
            .context("Device unavailable")
    }
    fn preference_key(&self) -> Option<String> {
        self.pair(self.state.current.as_deref())
            .ok()
            .map(Pair::preference_key)
    }

    async fn run_link(
        &mut self,
        link: &Link,
        mut disconnected: impl Future<Output = ()> + Unpin,
        updates: impl futures_util::Stream<Item=Result<Option<Vec<Pair>>>>,
    ) -> Result<()> {
        #[cfg(feature="lab-combined-control")]
        let relay_started = std::time::Instant::now();
        diag_event("session.run_link_start");
        #[cfg(feature = "lab-binding-readonly")]
        let _lab_live = {
            self.state.lab_binding = None;
            self.lab_binding_epoch.checked_add(1).and_then(|next| {
                self.lab_binding_epoch = next;
                let (selected, live) = crate::ipc::lab_binding::Selection::from_current_link(
                    next, self.lab_bluez_owner.as_deref()?, link.device.adapter_name(), &link.device.address().to_string())?;
                self.state.lab_binding = Some(selected);
                Some(live)
            })
        };
        use futures_util::StreamExt;
        futures_util::pin_mut!(updates);
        let mut frame = [0; 4096];
        let mut stereo = false;
        let mut restore_hd = true;
        let native_hd = PRIVATE_TRIAL && cfg!(feature="lab-combined-control")
            && std::env::var("AIRPODS_NATIVE_HD").ok().as_deref()==Some("1");
        #[cfg(feature="lab-combined-control")]
        let (_keep, mut advanced_rx) = mpsc::channel(4);
        #[cfg(feature="lab-combined-control")]
        if native_hd {
            self.bus.object_server().at("/PlasmaPods/Controls",advanced::Controls(_keep.clone())).await?;
        }
        self.state.wait_for_ear_report();
        self.start_conversation(link.device.address());
        let mut battery = crate::battery_provider::Provider::new(&link.device);
        let mut sink = audio::monitor(link.device.address());
        let applications = crate::profiles::applications(self.bus, link.device.address());
        futures_util::pin_mut!(applications);
        let sync_deadline = Instant::now() + Duration::from_secs(12);
        let mut startup = self.startup()?;
        #[cfg(feature = "lab-bound-hd")]
        {self.lab_hd.take_owned();self.lab_hd_deadline=None;}
        #[cfg(feature="lab-combined-control")]
        let mut reports = routing::Reports::default();
        let mut checked_proximity = false;
        let mut next_report = Instant::now() + Duration::from_secs(12);
        diag_event("session.report_timer_armed");
        let mut caller_dead=false;
        let mut caller_lost=Box::pin(wait_trial_caller_loss(self.bus));

        loop {
            #[cfg(feature = "lab-bound-hd")]
            let lab_cutoff=self.lab_hd_deadline;
            #[cfg(not(feature = "lab-bound-hd"))]
            let lab_cutoff:Option<Instant>=None;
            tokio::select! {
                _ = tokio::time::sleep_until(next_report), if cfg!(feature="lab-combined-control") => {
                    next_report = Instant::now() + Duration::from_secs(15);
                    diag_event("session.report_tick");
                    if !caller_dead && self.state.session.pending_mode().is_none()
                        && self.state.session.device.model.is_some_and(|model| model.number == "A3047")
                    {
                        #[cfg(feature="lab-combined-control")]
                        if native_hd && !self.state.microphone.requested() {
                            reports.refresh(link).await;
                        }
                        if !checked_proximity && PRIVATE_TRIAL {
                            checked_proximity = true;
                            diag_event("tx.attempt.proximity");
                            diag_event(match timeout(Duration::from_secs(1), link.send(crate::proximity::REQUEST)).await {
                                Ok(Ok(())) => "tx.ok.proximity",
                                Ok(Err(_)) => "tx.error.proximity",
                                Err(_) => "tx.timeout.proximity",
                            });
                        }
                        diag_event("tx.attempt.request_reports");
                        diag_event(match tokio::time::timeout(Duration::from_secs(1), link.request_reports()).await {
                            Ok(Ok(())) => "tx.ok.request_reports",
                            Ok(Err(_)) => "tx.error.request_reports",
                            Err(_) => "tx.timeout.request_reports",
                        });
                    }
                }
                n = self.state.microphone.input().control(link, &mut frame) => {
                    match n {
                        Ok(Some(size)) => {
                            #[cfg(feature="lab-combined-control")]
                            if native_hd && !caller_dead && self.state.lab_binding.as_ref().is_some_and(
                                |b| b.matches_link(link.device.adapter_name(), &link.device.address().to_string())) {
                                reports.observe(link, &frame[..size], relay_started.elapsed()).await;
                            }
                            self.handle_frame(link, &mut frame[..size], &mut startup).await?
                        },
                        Ok(None) => self.state.microphone.stop_stray_stream(link).await,
                        Err(error) => return bluetooth::finish_after_read_error(error, &mut disconnected).await,
                    }
                }
                _ = wait_until(self.state.readback_at), if self.state.session.pending_mode().is_none() => {
                    diag_event("path.enter.request_missing_reports");
                    if self.state.session.device.pending_edits.has_controls() {
                        diag_event("tx.attempt.request_missing_reports");
                    }
                    self.request_missing_reports(link).await;
                    diag_event("path.done.request_missing_reports");
                },
                _ = wait_until(self.state.hd_ear_deadline) => self.state.hd_ear_deadline = None,
                _ = wait_until(self.edit_deadline()) => self.expire_edits(),
                _ = wait_until(startup.one_at) => self.restore_one(&mut startup, Some(link)).await,
                _ = wait_until(startup.restore_at) => {
                    self.consume_restore(&mut startup);
                    self.restore_listening(Some(link)).await;
                }
                Some(req) = async {
                    #[cfg(feature = "lab-ca-write")]
                    { self.ca_rx.recv().await }
                    #[cfg(not(feature = "lab-ca-write"))]
                    { std::future::pending::<Option<()>>().await }
                } => {
                    #[cfg(feature = "lab-ca-write")]
                    self.dispatch_trial_ca(req,link).await;
                    #[cfg(not(feature = "lab-ca-write"))]
                    let _=req;
                },
                Some(req) = async {
                    #[cfg(feature="lab-combined-control")]
                    { advanced_rx.recv().await }
                    #[cfg(not(feature="lab-combined-control"))]
                    { std::future::pending::<Option<()>>().await }
                } => {
                    #[cfg(feature="lab-combined-control")]
                    if native_hd && !caller_dead {self.advanced(req,link).await;}
                    #[cfg(not(feature="lab-combined-control"))]
                    let _=req;
                }
                Some(req) = self.rx.recv() => {
                    #[cfg(feature = "lab-bound-hd")]
                    if self.dispatch_on_link(req,link,&mut startup,caller_dead).await? {return Ok(());}
                    #[cfg(all(not(feature = "lab-bound-hd"), not(feature = "lab-listening-write")))]
                    if self.request(req, Some(link), &mut startup).await? {return Ok(());}
                    #[cfg(all(not(feature = "lab-bound-hd"), feature = "lab-listening-write"))]
                    if req.trial_listening.is_some(){
                        let result=self.trial_listening(&req,link,caller_dead).await;
                        self.publish()?;
                        let _=req.reply.send(result);
                    }else if self.request(req,Some(link),&mut startup).await?{return Ok(());}
                }
                _ = &mut caller_lost, if !caller_dead => {
                    caller_dead=true;
                    #[cfg(feature = "lab-bound-hd")]
                    {self.lab_hd_deadline=None;if self.lab_hd.take_owned(){self.state.microphone.stop(link).await;}}
                }
                _ = wait_until(lab_cutoff), if lab_cutoff.is_some() => {
                    #[cfg(feature = "lab-bound-hd")]
                    {self.lab_hd_deadline=None;if self.lab_hd.take_owned(){self.state.microphone.stop(link).await;}}
                }
                change = self.state.microphone.changed() => self.state.advance_hd(change, link, &sink).await,
                _ = &mut disconnected => return Ok(()),
                Some(update) = updates.next() => {
                    if !self.refresh_pairs(update) {
                        return Ok(());
                    }
                }
                Some(app) = applications.next(), if self.rules_enabled(&startup) => {
                    self.on_application(app, Some(link), Some(&mut startup)).await;
                }
                _ = self.nearby.changed() => {},
                _ = self.state.history.expired() => {},
                unavailable = battery.unavailable() => self.state.battery_unavailable = unavailable,
                result = sink.changed() => {
                    result.context("Audio monitor stopped")?;
                    stereo = self.sync_audio(sink.borrow_and_update().as_ref());
                }
                _ = tokio::time::sleep_until(sync_deadline), if self.state.session.status == "sync" => self.state.session.expire()?,
            }
            self.state.refresh_microphone(link, stereo).await?;
            #[cfg(feature="lab-combined-control")]
            if native_hd {
                let enabled = !caller_dead && self.state.lab_binding.is_some()
                    && self.state.session.device.model.is_some_and(|m| m.number=="A3047" && m.recording);
                if !enabled && self.state.remembered_hd.is_some() {
                    self.state.microphone.stop(link).await;
                }
                self.state.remembered_hd=enabled.then_some(crate::microphone::Mode::Stereo);
            }
            self.restore_hd(link, &mut restore_hd).await?;
            battery.update(self.state.export_battery, &self.state.session.device);
            self.publish()?;
        }
    }

    fn rules_enabled(&self, startup: &Startup) -> bool {
        startup.restore_at.is_none()
            && self.state.profiles.automated()
            && self.state.session.device.settings.contains_key("mode")
            && self.state.session.device.supports("mode")
            && !self.waiting()
    }

    fn waiting(&self) -> bool {
        self.state.session.pending_mode().is_some() || self.state.session.status == "sync"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct SilentLink;
    impl crate::microphone::Transport for SilentLink {
        async fn transmit(&self, _: &[u8]) -> Result<()> {
            panic!("Showing the HD option must not send microphone commands")
        }
    }

    #[tokio::test]
    async fn saved_hd_waits_for_a_worn_bud_after_opening_the_case() {
        use crate::microphone::Mode;
        let mut state = State {
            remembered_hd: Some(Mode::Stereo),
            ..Default::default()
        };
        state.wait_for_ear_report();
        state.session.device.model = Model::lookup("A3053");
        let mut pending = true;
        for (primary, expected) in [(2, None), (1, None), (0, Some(Mode::Stereo)), (0, None)] {
            state.session.report(&[4, 0, 4, 0, 6, 0, primary, 2]);
            state.refresh_microphone(&SilentLink, true).await.unwrap();
            assert!(state.microphone.can_enable());
            assert_eq!(state.due_hd(&mut pending), expected);
        }
    }

    #[tokio::test]
    async fn missing_ear_report_delays_only_automatic_hd() {
        use crate::microphone::Mode;
        let mut state = State {
            remembered_hd: Some(Mode::Plain),
            ..Default::default()
        };
        state.session.status = "ready";
        state.wait_for_ear_report();
        state.session.device.model = Model::lookup("A3056");
        state.refresh_microphone(&SilentLink, true).await.unwrap();
        let mut pending = true;
        assert_eq!(state.due_hd(&mut pending), None);
        assert!(state.microphone.can_enable());
        state.hd_ear_deadline = None;
        assert_eq!(state.due_hd(&mut pending), Some(Mode::Plain));
        assert_eq!(state.due_hd(&mut pending), None);
    }

    #[tokio::test]
    async fn saved_hd_returns_when_stereo_comes_back_on_the_same_connection() {
        use crate::microphone::Mode;
        let mut state = State {
            remembered_hd: Some(Mode::Stereo),
            ..Default::default()
        };
        state.session.status = "ready";
        state.session.device.model = Model::lookup("A3048");
        let mut pending = true;
        for stereo in [true, false, true] {
            state.refresh_microphone(&SilentLink, stereo).await.unwrap();
            assert_eq!(state.due_hd(&mut pending), stereo.then_some(Mode::Stereo));
            assert_eq!(state.due_hd(&mut pending), None);
        }
    }

    #[tokio::test]
    async fn hd_microphone_is_offered_without_starting_capture() {
        let mut state = State::default();
        state.session.status = "ready";
        state.refresh_microphone(&SilentLink, true).await.unwrap();
        assert!(serde_json::to_value(&state.microphone).unwrap()["hdMic"].is_null());
        state.session.device.model = Model::lookup("A3048");
        state.refresh_microphone(&SilentLink, true).await.unwrap();
        assert_eq!(
            serde_json::to_value(&state.microphone).unwrap()["hdMic"],
            "off"
        );
        state.refresh_microphone(&SilentLink, false).await.unwrap();
        assert!(serde_json::to_value(&state.microphone).unwrap()["hdMic"].is_null());
    }

    // AirPods 2 sent no 0x58 audio after START in #214. Apple lists studio
    // recording only for firmware on newer models.
    #[tokio::test]
    async fn hd_microphone_is_offered_only_on_models_that_can_record() {
        let hd = |state: &State| serde_json::to_value(&state.microphone).unwrap()["hdMic"].clone();
        for (number, offered) in [("A2031", false), ("A2096", false), ("A3048", true)] {
            let mut state = State::default();
            state.session.status = "ready";
            state.session.device.model = Model::lookup(number);
            state.refresh_microphone(&SilentLink, true).await.unwrap();
            assert_eq!(hd(&state).is_null(), !offered, "{number}");
            state.remembered_hd = Some(crate::microphone::Mode::Plain);
            let mut pending = true;
            assert_eq!(state.due_hd(&mut pending).is_some(), offered, "{number}");
            assert!(state.remembered_hd.is_some(), "{number}");
            let mut demo = State::default();
            demo.simulate(Model::lookup(number).unwrap());
            assert_eq!(hd(&demo).is_null(), !offered, "demo {number}");
        }
    }

    #[test]
    fn only_a_bluetooth_reconnect_rearms_the_preset() {
        let mut pair = Pair::simulated(0, Model::lookup("A3048").unwrap());
        let mut presets = Restore::default();
        assert!(presets.claim(&pair.id));
        presets.observe(std::slice::from_ref(&pair));
        assert!(!presets.claim(&pair.id));
        pair.connected = false;
        presets.observe(&[pair.clone()]);
        pair.connected = true;
        presets.observe(std::slice::from_ref(&pair));
        assert!(presets.claim(&pair.id));
    }

    #[test]
    fn active_pair_survives_failed_refresh_and_tracks_alias_changes() {
        let model = Model::lookup("A3048").unwrap();
        let mut current = Pair::simulated(0, model);
        let other = Pair::simulated(1, model);
        let mut state = State {
            current: Some(current.id.clone()),
            pairs: vec![current.clone()],
            name: "AACP name".into(),
            session: Session::new("ready", true),
            ..Default::default()
        };
        assert!(state.update_pairs(Err(anyhow::anyhow!("timeout"))));
        assert_eq!(state.pairs.len(), 1);
        assert!(state.update_pairs(Ok(Some(vec![other.clone(), current.clone()]))));
        assert_eq!(state.name, "AACP name");
        current.name = "New alias".into();
        assert!(state.update_pairs(Ok(Some(vec![current.clone()]))));
        assert_eq!(state.name, "New alias");
        assert_eq!(state.session.status, "ready");

        current.connected = false;
        assert!(!state.update_pairs(Ok(Some(vec![current]))));
        assert!(!state.update_pairs(Ok(Some(vec![other]))));
        assert!(!state.update_pairs(Ok(None)));
    }
}

#[cfg(test)]
#[path = "../tests/common/session_lifecycle.rs"]
mod lifecycle;
