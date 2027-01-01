use anyhow::{Result, bail};
use futures_util::StreamExt;
use zbus::{Connection, Proxy};

use super::{
    Keys, Settings, Target, Worker,
    notice::{self, History, Popup},
};
use anyhow::{Context, ensure};
use bluer::{
    Adapter, Address, AddressType, Device, DeviceEvent, DeviceProperty,
    monitor::{Monitor, MonitorEvent, Pattern},
};
use futures_util::stream::{self, BoxStream};
use std::collections::BTreeMap;
use tokio::time::{Duration, sleep, timeout};
use tokio_stream::StreamMap;

type Advertisement = (Vec<u8>, bool);
type Reports = StreamMap<Address, BoxStream<'static, Advertisement>>;
type Targets<'a> = BTreeMap<Address, (&'a Target, &'a Keys)>;

pub async fn resume(system: &Connection) -> Result<()> {
    let login = Proxy::new(
        system,
        "org.freedesktop.login1",
        "/org/freedesktop/login1",
        "org.freedesktop.login1.Manager",
    )
    .await?;
    let mut signals = login.receive_signal("PrepareForSleep").await?;
    while let Some(signal) = signals.next().await {
        if let Ok(false) = signal.body().deserialize::<bool>() {
            return Ok(());
        }
    }
    bail!("Resume monitor stopped")
}

pub(super) async fn wake() {
    loop {
        if let Ok(system) = Connection::system().await
            && resume(&system).await.is_ok()
        {
            return;
        }
        sleep(Duration::from_secs(30)).await;
    }
}

#[derive(Default)]
pub(super) struct ScanState {
    pub history: BTreeMap<Address, History>,
    warned: bool,
}

impl Worker {
    pub(super) async fn monitor(
        &self,
        settings: &Settings,
        state: &mut ScanState,
        wakeup: impl Future<Output = ()>,
    ) {
        tokio::select! {
            // A cached reading can expire during suspend even when scanning is idle.
            _ = wakeup, if !settings.targets.is_empty() => self.publisher.sender.send_modify(|_| {}),
            _ = self.scan(settings, &mut state.history, &mut state.warned) => {}
        }
    }

    async fn scan(
        &self,
        settings: &Settings,
        history: &mut BTreeMap<Address, History>,
        warned: &mut bool,
    ) {
        let eligible: Targets = settings
            .targets
            .iter()
            .filter(|(_, target)| !target.pair.connected)
            .filter_map(|(&addr, target)| Some((addr, (target, self.loaded.get(&addr)?.as_ref()?))))
            .collect();
        if eligible.is_empty() {
            return std::future::pending().await;
        }
        loop {
            let session = Scan {
                bus: &self.bus,
                targets: &eligible,
                publisher: &self.publisher,
                language: settings.language,
            };
            let _ = session.listen(history, warned).await;
            if !*warned {
                *warned = true;
                notice::status(
                    &self.bus,
                    settings.language,
                    "BlueZ proximity monitoring unavailable. Retrying.",
                    "Monitoraggio di prossimità BlueZ non disponibile. Riprovo.",
                )
                .await;
            }
            sleep(Duration::from_secs(30)).await;
        }
    }
}

struct Scan<'a> {
    bus: &'a Connection,
    publisher: &'a super::readings::Publisher,
    targets: &'a Targets<'a>,
    language: u8,
}

impl Scan<'_> {
    async fn listen(
        &self,
        history: &mut BTreeMap<Address, History>,
        warned: &mut bool,
    ) -> Result<()> {
        let session = bluer::Session::new().await?;
        let adapter = session.default_adapter().await?;
        ensure!(adapter.is_powered().await?);
        let manager = adapter.monitor().await?;
        let options = Monitor {
            // The paired record may follow another Apple record. Resolve the
            // private address in found() before subscribing to this advertiser.
            patterns: Some(vec![Pattern::new(0xff, 0, &[0x4c, 0])]),
            ..Monitor::default()
        };
        let mut monitor = timeout(Duration::from_secs(10), manager.register(options)).await??;
        *warned = false;
        let mut reports = Reports::new();
        loop {
            tokio::select! {
                event=monitor.next()=>self.track(&adapter,&mut reports,event.context("Monitor stopped")?).await,
                Some((rpa,advertisement))=reports.next(), if !reports.is_empty()=>{
                    self.advertisement(history,rpa,advertisement).await;
                }
            }
        }
    }

    fn resolve(&self, rpa: Address) -> Option<(Address, &Target, &Keys)> {
        let mut matches = self
            .targets
            .iter()
            .filter(|(_, (_, keys))| keys.resolves(rpa));
        let (&addr, &(target, keys)) = matches.next()?;
        matches.next().is_none().then_some((addr, target, keys))
    }

    async fn track(&self, adapter: &Adapter, reports: &mut Reports, event: MonitorEvent) {
        match event {
            MonitorEvent::DeviceFound(id) if id.adapter == adapter.name() => {
                self.found(adapter, reports, id.device).await;
            }
            MonitorEvent::DeviceLost(id) => {
                reports.remove(&id.device);
            }
            _ => {}
        }
    }

    async fn found(&self, adapter: &Adapter, reports: &mut Reports, addr: Address) {
        if reports.contains_key(&addr) || self.resolve(addr).is_none() {
            return;
        }
        if let Ok(device) = adapter.device(addr)
            && let Ok(stream) = subscribe(device).await
        {
            reports.insert(addr, stream);
        }
    }

    async fn advertisement(
        &self,
        history: &mut BTreeMap<Address, History>,
        rpa: Address,
        (data, live): Advertisement,
    ) {
        let Some((addr, target, keys)) = self.resolve(rpa) else {
            return;
        };
        let Some(reading) = keys.read(rpa, &data) else {
            return;
        };
        let Some(device) = target.pair.device.as_ref() else {
            return;
        };
        if !matches!(device.is_paired().await, Ok(true))
            || !matches!(device.is_connected().await, Ok(false))
        {
            return;
        }
        let observation = super::readings::Observation::new(&reading, live);
        if !self.publisher.report(addr, target, observation) {
            return;
        }
        let popup = Popup {
            bus: self.bus,
            language: self.language,
            name: &target.pair.name,
            connect_generation: target.connect_generation,
        };
        if history
            .entry(addr)
            .or_default()
            .nearby(&popup, rpa, observation)
            .await
        {
            // Connect only through the paired classic device. Pair::connect rechecks AACP.
            let _ = target.pair.connect().await;
        }
    }
}

async fn subscribe(device: Device) -> Result<BoxStream<'static, Advertisement>> {
    ensure!(device.address_type().await? == AddressType::LeRandom);
    let events = device.events().await?;
    let initial = device
        .manufacturer_data()
        .await?
        .and_then(|mut data| data.remove(&76));
    let updates = events.filter_map(|event| async move {
        match event {
            DeviceEvent::PropertyChanged(DeviceProperty::ManufacturerData(mut data)) => {
                data.remove(&76)
            }
            _ => None,
        }
    });
    Ok(stream::iter(initial)
        .map(|data| (data, false))
        .chain(updates.map(|data| (data, true)))
        .boxed())
}
