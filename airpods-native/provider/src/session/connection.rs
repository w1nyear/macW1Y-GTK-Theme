use super::{App, Catalog, Link, Pair, Request, Startup, bluetooth};
use anyhow::{Context, Result};
use futures_util::{FutureExt, StreamExt};
use std::{collections::HashMap, future::pending};
use tokio::time::{Duration, Instant, timeout};
use zbus::{Connection, Proxy, Variant, proxy::SignalStream};

const DEVICE: &str = "org.bluez.Device1";
const PROPERTIES: &str = "org.freedesktop.DBus.Properties";

// Keep one deadline across catalog refreshes. Switching pairs or leaving
// BlueZ's connected state discards both the timer and the failure count.
#[derive(Default)]
pub(super) struct LinkRetry {
    address: Option<bluer::Address>,
    failures: usize,
    deadline: Option<Instant>,
    events: Option<(Proxy<'static>, SignalStream<'static>)>,
    discovered: bool,
    reconnected: bool,
}

impl LinkRetry {
    fn observe(&mut self, address: Option<bluer::Address>) {
        if self.address != address {
            *self = Self {
                address,
                ..Self::default()
            };
        }
    }

    pub(super) fn failed(&mut self, was_ready: bool) {
        // The previous session's final error can arrive after a reconnect.
        if self.reconnected {
            self.deadline = Some(Instant::now());
            return;
        }
        if was_ready {
            self.failures = 0;
            self.discovered = false;
        }
        const FAST_RETRIES_MS: [u64; 3] = [1500, 3000, 6000];
        let delay = FAST_RETRIES_MS
            .get(self.failures)
            .copied()
            .unwrap_or(30_000);
        self.failures = self.failures.saturating_add(1);
        let millis = if self.discovered { 0 } else { delay };
        self.deadline = Some(Instant::now() + Duration::from_millis(millis));
    }

    pub(super) fn waiting(&self) -> bool {
        self.deadline.is_some_and(|at| at > Instant::now())
    }

    pub(super) async fn listen(&mut self, bus: &Connection, device: &bluer::Device) {
        if self.events.is_none() {
            let adapter = device.adapter_name();
            let address = device.address().to_string().replace(':', "_");
            let path = format!("/org/bluez/{adapter}/dev_{address}");
            self.events = device_signals(bus, path).await.ok();
        }
    }

    // Keep draining Device1 signals during BlueZ retries, socket opening and live sessions.
    async fn attempt<T>(&mut self, session: impl Future<Output = Result<T>>) -> Result<T> {
        tokio::pin!(session);
        loop {
            tokio::select! {
                result = &mut session => return result,
                _ = self.device_ready() => {},
            }
        }
    }

    async fn device_ready(&mut self) {
        if let Some((_, events)) = self.events.as_mut() {
            while let Some(message) = events.next().await {
                let body = message.body();
                let Ok((_, changed, _)) =
                    body.deserialize::<(&str, HashMap<&str, Variant>, Vec<&str>)>()
                else {
                    continue;
                };
                if matches!(changed.get("Connected"), Some(Variant::Bool(true))) {
                    self.deadline = None;
                    self.failures = 0;
                    self.reconnected = true;
                    return;
                }
                if matches!(changed.get("ServicesResolved"), Some(Variant::Bool(true))) {
                    self.deadline = None;
                    self.discovered = true;
                    return;
                }
            }
            self.events = None;
        }
        pending().await
    }
}

// Bluetooth sessions outlive AACP sockets. Only a new connection can apply a
// preset or replay saved controls over changes made since the last replay.
#[derive(Default)]
pub(super) struct Restore {
    pub(super) refreshing: Option<String>,
    pub(super) inactive_triggers: HashMap<String, crate::profiles::Trigger>,
    pub(super) presets: std::collections::HashSet<String>,
    pub(super) controls: HashMap<String, (crate::preferences::Controls, bool)>,
}

impl Restore {
    pub(super) fn observe(&mut self, pairs: &[Pair]) {
        let connected = |id: &String| pairs.iter().any(|pair| pair.connected && pair.id == *id);
        self.refreshing.take_if(|id| !connected(id));
        self.inactive_triggers.retain(|id, _| connected(id));
        self.presets.retain(connected);
        self.controls.retain(|id, _| connected(id));
    }

    pub(super) fn claim(&mut self, id: &str) -> bool {
        self.presets.insert(id.to_owned())
    }

    pub(super) fn rearm(&mut self, id: &str) {
        self.presets.remove(id);
        self.controls.remove(id);
    }
}

// bluer merges MediaControl1.Connected with Device1.Connected and ends its
// stream when any interface disappears. Follow Device1 on this path only.
async fn device_signals(
    bus: &Connection,
    path: String,
) -> zbus::Result<(Proxy<'static>, SignalStream<'static>)> {
    let properties = Proxy::new(bus, "org.bluez", path, PROPERTIES).await?;
    let events = properties
        .receive_signal_with_args("PropertiesChanged", &[(0, DEVICE)])
        .await?;
    Ok((properties, events))
}

impl App<'_> {
    pub(super) fn stop_conversation(&mut self) {
        // A private HD trial must not start or touch host conversation volume.
        if super::PRIVATE_TRIAL { return; }
        if let Some(worker) = self.conversation.take() {
            self.volume_restore.insert(worker.address, worker.finish());
        }
    }

    pub(super) fn start_conversation(&mut self, address: bluer::Address) {
        // A private HD trial must not start or touch host conversation volume.
        if super::PRIVATE_TRIAL { return; }
        self.conversation = Some(plasmapods::audio::Conversation::after_restore(
            address,
            self.volume_restore.remove(&address),
        ));
    }

    // A failed BlueZ read does not end the Bluetooth link. Show the radio state,
    // but keep the pair, its preset and app profile for the next read to judge.
    pub(super) async fn retry_bluez_read(
        &mut self,
        error: anyhow::Error,
        retry: &mut LinkRetry,
    ) -> Result<()> {
        let restore = std::mem::take(&mut self.restore);
        let trigger = std::mem::take(&mut self.trigger);
        let current = self.state.current.take();
        let session = self.state.session.retry("radio");
        retry.attempt(self.retry_bluez(error)).await?;
        (self.restore, self.trigger, self.state.current) = (restore, trigger, current);
        self.state.session = session;
        Ok(())
    }

    async fn sync_restore(&mut self, retry: &mut LinkRetry) -> Result<()> {
        if let Some((properties, _)) = &retry.events {
            // BlueZ flushes pending signals before replying to Properties.Get.
            // Use the subscription connection so those signals precede startup.
            let properties = properties.clone();
            let round_trip = async {
                let reply = properties
                    .call_method("Get", &(DEVICE, "Connected"))
                    .await?;
                anyhow::ensure!(
                    matches!(reply.body().deserialize::<Variant>()?, Variant::Bool(true)),
                    "AirPods disconnected"
                );
                Ok(())
            };
            timeout(Duration::from_secs(5), retry.attempt(round_trip)).await??;
        }
        self.rearm_restore(retry);
        Ok(())
    }

    pub(super) fn select_link(
        &mut self,
        pairs: Option<Vec<Pair>>,
        retry: &mut LinkRetry,
    ) -> Option<bluer::Device> {
        // Forget earlier discovery before draining signals queued during the scan.
        retry.discovered = false;
        // The subscription still belongs to the previous selection.
        self.rearm_restore(retry);
        let device = self.use_pairs(pairs);
        retry.observe(device.as_ref().map(bluer::Device::address));
        device
    }

    fn rearm_restore(&mut self, retry: &mut LinkRetry) {
        while retry.device_ready().now_or_never().is_some() {}
        if std::mem::take(&mut retry.reconnected) {
            self.reset_connection_state();
        }
    }

    fn reset_connection_state(&mut self) {
        if let Some(id) = self.state.current.as_deref() {
            self.restore.rearm(id);
            self.state.session.rearm_alerts();
            self.restore.refreshing = None;
            self.playback.cancel_resume();
            self.trigger = Default::default();
        }
    }

    pub(super) async fn wait_for_change(
        &mut self,
        catalog_changed: impl Future<Output = ()>,
        retry: &mut LinkRetry,
    ) -> Result<()> {
        tokio::pin!(catalog_changed);
        loop {
            self.publish()?;
            let deadline = retry.deadline;
            tokio::select! {
                _ = &mut catalog_changed => return Ok(()),
                _ = retry.device_ready() => {},
                _ = super::wait_until(deadline) => retry.deadline = None,
                _ = self.nearby.changed() => continue,
                req = self.rx.recv() => {
                    let retry_requested = self.idle(req.context("Bus closed")?).await;
                    if retry_requested {
                        retry.deadline = None;
                    }
                }
            }
            return Ok(());
        }
    }

    pub(super) async fn connected(
        &mut self,
        device: bluer::Device,
        catalog: &mut Catalog<'_>,
        retry: &mut LinkRetry,
    ) -> Result<()> {
        let events = device.events().await?;
        let disconnected = bluetooth::disconnected(
            events,
            async || Ok(device.is_connected().await? && device.is_paired().await?),
            async || device.events().await,
        );
        futures_util::pin_mut!(disconnected);
        if !device.is_connected().await? || !device.is_paired().await? {
            return Ok(());
        }
        let Some(link) = retry
            .attempt(self.open_link(Link::open(device.clone()), &mut disconnected))
            .await?
        else {
            return Ok(());
        };
        self.sync_restore(retry).await?;
        let result = retry
            .attempt(self.run_link(&link, disconnected, catalog.updates()))
            .await;
        self.state.microphone.stop(&link).await;
        result
    }

    pub(super) async fn open_link(
        &mut self,
        opening: impl Future<Output = Result<Link>>,
        disconnected: impl Future<Output = ()>,
    ) -> Result<Option<Link>> {
        let opening = timeout(Duration::from_secs(22), opening);
        tokio::pin!(opening, disconnected);
        loop {
            tokio::select! {
                _ = &mut disconnected => return Ok(None),
                result = &mut opening => {
                    match result? {
                        Ok(link) => return Ok(Some(link)),
                        Err(error) => {
                            bluetooth::finish_after_read_error(error, disconnected).await?;
                            return Ok(None);
                        }
                    }
                }
                Some(req) = self.rx.recv() => {
                    if self.opening_request(req).await? {
                        return Ok(None);
                    }
                }
            }
        }
    }

    async fn opening_request(&mut self, req: Request) -> Result<bool> {
        if req.reply.is_closed() {
            return Ok(false);
        }
        let result = self.idle_request(&req).await;
        let quit = result.is_ok() && matches!(req.key.as_str(), "select" | "disconnect");
        self.finish_request(req, result, quit)
    }

    pub(super) async fn disconnect(&mut self, device: &bluer::Device) -> Result<()> {
        timeout(Duration::from_secs(7), device.disconnect())
            .await
            .context("Disconnection timed out")?
            .context("Could not disconnect")?;
        self.nearby.inhibit(device.address());
        Ok(())
    }

    pub(super) fn refresh_pairs(&mut self, update: Result<Option<Vec<Pair>>>) -> bool {
        if let Ok(pairs) = &update {
            self.restore.observe(pairs.as_deref().unwrap_or_default());
        }
        let connected = self.state.update_pairs(update);
        if !connected {
            self.reset_connection_state();
        }
        connected
    }

    pub(super) async fn bluez_changed(&mut self) -> Result<()> {
        self.state.microphone.shutdown().await;
        self.reset("radio");
        self.publish()
    }

    pub(super) fn startup(&self) -> Result<Startup> {
        let id = self
            .state
            .current
            .as_deref()
            .context("Device unavailable")?;
        Ok(Startup {
            allow_restore: (self.state.restore || self.state.saved_controls.contains_key("mode"))
                && !self.restore.presets.contains(id),
            ..Startup::default()
        })
    }

    // A socket that closes during initial sync has not consumed the Bluetooth reconnect.
    pub(super) fn consume_restore(&mut self, startup: &mut Startup) {
        if let Some(id) = self.state.current.as_deref() {
            self.restore.claim(id);
        }
        startup.allow_restore = false;
        startup.restore_at = None;
    }
}

#[cfg(test)]
mod tests {
    use super::super::lifecycle::{app, private_bus, private_bus_address, request};
    use super::*;

    #[test]
    fn aacp_backoff_follows_one_bluetooth_connection() {
        let first = bluer::Address([1; 6]);
        let second = bluer::Address([2; 6]);
        let mut retry = LinkRetry::default();
        retry.observe(Some(first));
        assert!(retry.deadline.is_none());
        let check_delay = |retry: &mut LinkRetry, ready, millis| {
            let delay = Duration::from_millis(millis);
            let earliest = Instant::now() + delay;
            retry.failed(ready);
            assert!((earliest..=Instant::now() + delay).contains(&retry.deadline.unwrap()));
        };
        for millis in [1500, 3000, 6000, 30000, 30000] {
            check_delay(&mut retry, false, millis);
            let deadline = retry.deadline;
            retry.observe(Some(first));
            assert_eq!(retry.deadline, deadline);
        }
        check_delay(&mut retry, true, 1500);
        for address in [None, Some(first), Some(second)] {
            retry.observe(address);
            assert!(retry.deadline.is_none());
            if address.is_some() {
                check_delay(&mut retry, false, 1500);
            }
        }
    }

    const PATH: &str = "/org/bluez/hci0/dev_01_01_01_01_01_01";
    const WAIT: Duration = Duration::from_millis(500);

    enum Device {
        Connected,
        PendingReconnect,
    }

    #[zbus::interface(name = "org.bluez.Device1")]
    impl Device {
        async fn disconnect(&self) {
            pending::<()>().await
        }

        #[zbus(property)]
        async fn connected(&self, #[zbus(connection)] bus: &Connection) -> bool {
            // BlueZ flushes pending property changes before replying to Get.
            if matches!(self, Self::PendingReconnect) {
                reconnect(bus).await.unwrap();
            }
            true
        }
    }

    #[tokio::test]
    async fn disconnect_timeout_has_a_translatable_error() -> Result<()> {
        // bluer reads the system bus address from the environment, so isolate this test.
        if let Ok(address) = std::env::var("PLASMAPODS_TEST_DISCONNECT_BUS") {
            assert_eq!(std::env::var("DBUS_SYSTEM_BUS_ADDRESS")?, address);
            let bus = zbus::connection::Builder::address(address.as_str())
                .build()
                .await?;
            let session = bluer::Session::new().await?;
            let device = session.adapter("hci0")?.device(bluer::Address([1; 6]))?;
            let error = app(&bus).disconnect(&device).await.unwrap_err();
            assert_eq!(error.to_string(), "Disconnection timed out");
            return Ok(());
        }
        let (_daemon, address) = private_bus_address().await;
        let _bluez = zbus::connection::Builder::address(address.as_str())
            .name("org.bluez")
            .serve_at(PATH, Device::Connected)
            .build()
            .await?;
        let status = tokio::process::Command::new(std::env::current_exe()?)
            .arg("--exact")
            .arg(std::thread::current().name().unwrap())
            .env("PLASMAPODS_TEST_DISCONNECT_BUS", &address)
            .env("DBUS_SYSTEM_BUS_ADDRESS", &address)
            .status()
            .await?;
        assert!(status.success());
        Ok(())
    }

    async fn listen(device: Device) -> Result<(tokio::process::Child, Connection, LinkRetry)> {
        let (daemon, address) = private_bus_address().await;
        let bluez = zbus::connection::Builder::address(address.as_str())
            .name("org.bluez")
            .serve_at(PATH, device)
            .build()
            .await?;
        let subscriber = zbus::connection::Builder::address(address.as_str())
            .build()
            .await?;
        let retry = LinkRetry {
            events: Some(device_signals(&subscriber, PATH.into()).await?),
            ..Default::default()
        };
        Ok((daemon, bluez, retry))
    }

    async fn change(bus: &Connection, interface: &str, key: &str, value: bool) -> Result<()> {
        let properties = HashMap::from([(key, Variant::Bool(value))]);
        let body = (interface, properties, Vec::<&str>::new());
        bus.emit_signal(None::<&str>, PATH, PROPERTIES, "PropertiesChanged", &body)
            .await?;
        Ok(())
    }

    #[tokio::test]
    async fn retry_follows_device_across_rescan_and_interface_removal() -> Result<()> {
        let (_daemon, bus, mut retry) = listen(Device::Connected).await?;
        let mut app = app(&bus);
        let (_tx, rx) = tokio::sync::mpsc::channel(1);
        app.rx = rx;
        retry.failed(false);
        app.wait_for_change(async {}, &mut retry).await?;
        assert!(retry.waiting());
        for connected in [false, true] {
            change(&bus, "org.bluez.MediaControl1", "Connected", connected).await?;
        }
        change(&bus, DEVICE, "ServicesResolved", false).await?;
        let quiet = timeout(Duration::from_millis(40), retry.device_ready()).await;
        assert!(quiet.is_err());
        let removed = (
            zbus::ObjectPath::try_from(PATH)?,
            vec!["org.bluez.Battery1"],
        );
        bus.emit_signal(
            None::<&str>,
            "/",
            "org.freedesktop.DBus.ObjectManager",
            "InterfacesRemoved",
            &removed,
        )
        .await?;
        for connected in [false, true] {
            change(&bus, DEVICE, "Connected", connected).await?;
        }
        timeout(WAIT, app.wait_for_change(pending(), &mut retry)).await??;
        assert!(!retry.waiting());
        assert_eq!(retry.failures, 0);
        let due = Instant::now() + Duration::from_millis(10);
        retry.deadline = Some(due);
        app.wait_for_change(pending(), &mut retry).await?;
        assert!(Instant::now() >= due);
        assert!(retry.deadline.is_none());
        Ok(())
    }

    async fn reconnect(bus: &Connection) -> Result<()> {
        change(bus, DEVICE, "Connected", false).await?;
        change(bus, DEVICE, "Connected", true).await
    }

    #[tokio::test]
    async fn catalog_disconnect_ends_the_active_app_override() -> Result<()> {
        let (_daemon, bus) = private_bus().await;
        let mut app = app(&bus);
        app.state.demo = false;
        let first = Pair::simulated(0, plasmapods::Model::lookup("A3048").unwrap());
        app.use_pairs(Some(vec![first.clone()]));
        app.trigger.change(Some("music".into()));
        let mut offline = first.clone();
        offline.connected = false;
        assert!(!app.refresh_pairs(Ok(Some(vec![offline]))));
        // Connected again by the time the outer loop refreshes the catalog.
        app.use_pairs(Some(vec![first]));
        assert_eq!(app.trigger.change(Some("music".into())), Some("music"));
        Ok(())
    }

    #[tokio::test]
    async fn switch_preserves_the_app_override_only_without_a_reconnect() -> Result<()> {
        let model = plasmapods::Model::lookup("A3048").unwrap();
        let first = Pair::simulated(0, model);
        let mut second = Pair::simulated(1, model);
        second.connected = true;
        let pairs = || Some(vec![first.clone(), second.clone()]);
        let music = || Some("music".to_owned());

        for reconnected in [false, true] {
            let (_daemon, bus, mut retry) = listen(Device::Connected).await?;
            retry.address = Some(bluer::Address([1; 6]));
            let mut app = app(&bus);
            app.state.demo = false;
            app.state.current = Some(first.id.clone());
            app.trigger.change(music());
            app.trigger.manual();
            app.restore.claim(&first.id);
            app.restore.claim(&second.id);
            app.preferred = Some(second.id.clone());
            if reconnected {
                reconnect(&bus).await?;
                timeout(WAIT, retry.device_ready()).await?;
            }

            // The refreshed catalog still shows both pairs connected.
            app.select_link(pairs(), &mut retry);
            assert_eq!(app.state.current.as_ref(), Some(&second.id));
            assert!(!app.restore.claim(&second.id));
            app.preferred = Some(first.id.clone());
            app.select_link(pairs(), &mut retry);
            assert_eq!(app.trigger.change(music()), reconnected.then_some("music"));
            assert_eq!(app.restore.claim(&first.id), reconnected);
        }
        Ok(())
    }

    #[tokio::test]
    async fn reconnect_during_bluez_retry_rearms_the_pair() -> Result<()> {
        let (_daemon, bus, mut retry) = listen(Device::Connected).await?;
        let mut app = app(&bus);
        app.state.current = Some("demo-0".into());
        app.restore.claim("demo-0");
        app.restore.claim("demo-1");
        app.trigger.change(Some("music".into()));
        let (tx, rx) = tokio::sync::mpsc::channel(1);
        app.rx = rx;
        let mut state = app.tx.subscribe();
        let during_retry = async {
            state.changed().await?;
            assert!(state.borrow().json.contains(r#""status":"radio""#));
            reconnect(&bus).await?;
            let (refresh, reply) = request("refresh", 1);
            tx.send(refresh).await?;
            reply.await?
        };
        let error = anyhow::anyhow!("synthetic read timeout");
        timeout(WAIT, async {
            tokio::try_join!(app.retry_bluez_read(error, &mut retry), during_retry)
        })
        .await??;
        app.sync_restore(&mut retry).await?;
        assert!(app.restore.claim("demo-0"));
        assert!(!app.restore.claim("demo-1"));
        assert_eq!(app.trigger.change(Some("music".into())), Some("music"));
        Ok(())
    }

    #[tokio::test]
    async fn discovery_during_read_retry_ends_backoff() -> Result<()> {
        let (_daemon, bus, mut retry) = listen(Device::Connected).await?;
        retry.failed(false);
        change(&bus, DEVICE, "ServicesResolved", true).await?;
        timeout(WAIT, retry.device_ready()).await?;
        assert!(!retry.waiting());
        Ok(())
    }

    #[tokio::test]
    async fn restore_waits_for_the_device_to_flush_its_reconnect() -> Result<()> {
        let (_daemon, bus, mut retry) = listen(Device::PendingReconnect).await?;
        let mut app = app(&bus);
        app.state.current = Some("demo-0".into());
        app.restore.claim("demo-0");
        app.sync_restore(&mut retry).await?;
        assert!(app.restore.claim("demo-0"));
        Ok(())
    }

    #[tokio::test]
    async fn fast_reconnect_rearms_the_pair_preset_once() -> Result<()> {
        let (_daemon, bus, mut retry) = listen(Device::Connected).await?;
        let mut app = app(&bus);
        app.state.current = Some("demo-0".into());
        app.state.restore = true;
        app.consume_restore(&mut app.startup()?);
        // The socket can open before zbus queues the reconnect notification.
        reconnect(&bus).await?;
        app.sync_restore(&mut retry).await?;
        assert!(app.startup()?.allow_restore);
        app.consume_restore(&mut app.startup()?);
        retry.attempt(reconnect(&bus)).await?;
        app.sync_restore(&mut retry).await?;
        assert!(app.startup()?.allow_restore);
        app.consume_restore(&mut app.startup()?);
        // A control-channel failure alone must leave manual changes intact.
        assert!(
            retry
                .attempt::<()>(async { anyhow::bail!("AACP only") })
                .await
                .is_err()
        );
        retry.failed(true);
        app.sync_restore(&mut retry).await?;
        assert!(!app.startup()?.allow_restore);
        Ok(())
    }

    #[tokio::test]
    async fn reconnect_during_teardown_outlives_the_ready_session() -> Result<()> {
        let (_daemon, bus, mut retry) = listen(Device::Connected).await?;
        let cases = [
            (false, false, false),
            (true, false, true),
            (true, true, false),
        ];
        for (ready, reconnect, wait) in cases {
            let session = async {
                if reconnect {
                    change(&bus, DEVICE, "Connected", false).await?;
                    change(&bus, DEVICE, "Connected", true).await?;
                }
                change(&bus, DEVICE, "ServicesResolved", true).await?;
                tokio::time::sleep(Duration::from_millis(40)).await;
                anyhow::bail!("synthetic session failure")
            };
            assert!(retry.attempt::<()>(session).await.is_err());
            retry.failed(ready);
            assert_eq!(retry.waiting(), wait, "ready={ready} reconnect={reconnect}");
        }
        assert_eq!(retry.failures, 0);
        Ok(())
    }
}
