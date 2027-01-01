use anyhow::{Context, Result, ensure};
use tokio::{
    sync::watch,
    time::{Duration, timeout},
};
use zbus::{
    Address, Connection, ObjectPath,
    connection::Builder,
    fdo::{ObjectManager, ObjectManagerProxy},
};

#[cfg(test)]
mod tests;

const ROOT: &str = "/io/github/Lucenx9/PlasmaPods/Batteries";
const BATTERY: &str = "/io/github/Lucenx9/PlasmaPods/Batteries/Headset";

struct Battery {
    device: ObjectPath<'static>,
    percentage: u8,
}

#[zbus::interface(name = "org.bluez.BatteryProvider1")]
impl Battery {
    #[zbus(property)]
    fn device(&self) -> &ObjectPath<'static> {
        &self.device
    }
    #[zbus(property)]
    fn percentage(&self) -> u8 {
        self.percentage
    }
    #[zbus(property)]
    fn source(&self) -> &str {
        "PlasmaPods"
    }
}

pub struct Provider {
    levels: watch::Sender<Option<u8>>,
    stop: watch::Sender<()>,
    unavailable: watch::Receiver<bool>,
}

impl Provider {
    pub fn new(device: &bluer::Device) -> Self {
        Self::on_bus(Address::system(), device.adapter_name(), device.address())
    }

    fn on_bus(bus: zbus::Result<Address>, adapter: &str, address: bluer::Address) -> Self {
        let adapter = format!("/org/bluez/{adapter}");
        let device = format!("{adapter}/dev_{}", address.to_string().replace(':', "_"));
        let (levels, mut updates) = watch::channel(None);
        let (status, unavailable) = watch::channel(false);
        let (stop, mut stopped) = watch::channel(());
        tokio::spawn(async move {
            let Ok(bus) = bus else {
                status.send_replace(true);
                return;
            };
            while updates.changed().await.is_ok() {
                // Ignore older stops. Leave any new level change for the next iteration.
                stopped.mark_unchanged();
                if updates.borrow().is_none() {
                    continue;
                }
                let active = publish(&bus, &adapter, &device, updates.clone());
                // Dropping the dedicated connection removes this provider in BlueZ,
                // including when registration has not yet returned.
                let failed = tokio::select! {
                    _ = stopped.changed() => false,
                    result = active => result.is_err(),
                };
                if failed {
                    status.send_replace(true);
                    let _ = stopped.changed().await;
                }
                status.send_replace(false);
            }
        });
        Self {
            levels,
            stop,
            unavailable,
        }
    }

    pub fn update(&self, enabled: bool, device: &plasmapods::Device) {
        let level = device.levels[..2]
            .iter()
            .flatten()
            .copied()
            .min()
            .filter(|_| enabled);
        // A quick off/on can replace None before the worker sees it.
        if self
            .levels
            .send_if_modified(|old| std::mem::replace(old, level) != level)
            && level.is_none()
        {
            self.stop.send_replace(());
        }
    }

    pub async fn unavailable(&mut self) -> bool {
        if self.unavailable.changed().await.is_err() {
            std::future::pending().await
        } else {
            *self.unavailable.borrow_and_update()
        }
    }
}

async fn publish(
    bus: &Address,
    adapter: &str,
    device: &str,
    mut updates: watch::Receiver<Option<u8>>,
) -> Result<()> {
    let Some(initial) = *updates.borrow_and_update() else {
        return Ok(());
    };
    let connection = timeout(
        Duration::from_secs(3),
        register(bus, adapter, device, initial),
    )
    .await??;
    let interface = connection
        .object_server()
        .interface::<_, Battery>(BATTERY)
        .await?;
    while updates.changed().await.is_ok() {
        let Some(level) = *updates.borrow_and_update() else {
            break;
        };
        let mut battery = interface.get_mut().await;
        battery.percentage = level;
        battery
            .percentage_changed(interface.signal_emitter())
            .await?;
    }
    Ok(())
}

async fn register(
    bus: &Address,
    adapter: &str,
    device: &str,
    percentage: u8,
) -> Result<Connection> {
    let connection = Builder::address(bus.clone()).build().await?;
    let manager = ObjectManagerProxy::builder(&connection)
        .destination("org.bluez")
        .path("/")
        .build()
        .await?;
    let device = ObjectPath::try_from(device.to_owned())?;
    // BlueZ may still be removing the previous provider after its bus owner left.
    for delay in [50, 100, 200, 400, 0] {
        let objects = manager.get_managed_objects().await?;
        let interfaces = objects.get(&device).context("Device unavailable")?;
        ensure!(
            interfaces.contains_key("org.bluez.Device1"),
            "Device unavailable"
        );
        if !interfaces.contains_key("org.bluez.Battery1") {
            break;
        }
        ensure!(delay != 0, "Battery already provided");
        tokio::time::sleep(Duration::from_millis(delay)).await;
    }
    let battery = Battery { device, percentage };
    connection.object_server().at(BATTERY, battery).await?;
    connection.object_server().at(ROOT, ObjectManager).await?;
    connection
        .call_method(
            Some("org.bluez"),
            adapter,
            Some("org.bluez.BatteryProviderManager1"),
            "RegisterBatteryProvider",
            &ObjectPath::try_from(ROOT)?,
        )
        .await?;
    Ok(connection)
}
