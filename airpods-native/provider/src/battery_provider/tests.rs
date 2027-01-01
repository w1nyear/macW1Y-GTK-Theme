use super::Provider;
use anyhow::{Context, Result};
use futures_util::StreamExt;
use plasmapods::Device;
use std::process::Stdio;
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
    sync::mpsc,
    time::{Duration, timeout},
};
use zbus::{
    ObjectPath, OwnedObjectPath,
    connection::Builder,
    fdo::{ObjectManager, ObjectManagerProxy},
};

const DEVICE: &str = "/org/bluez/hci3/dev_AA_BB_CC_DD_EE_FF";
const WAIT: Duration = Duration::from_secs(2);

struct Headset;
#[zbus::interface(name = "org.bluez.Device1")]
impl Headset {}

struct ExistingBattery;
#[zbus::interface(name = "org.bluez.Battery1")]
impl ExistingBattery {}

struct Adapter(mpsc::UnboundedSender<(String, OwnedObjectPath)>, bool);

#[zbus::interface(name = "org.bluez.BatteryProviderManager1")]
impl Adapter {
    async fn register_battery_provider(
        &self,
        path: OwnedObjectPath,
        #[zbus(header)] header: zbus::message::Header<'_>,
    ) {
        self.0
            .send((header.sender().unwrap().to_string(), path))
            .unwrap();
        if self.1 {
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    }
}

async fn session(
    delay: bool,
) -> Result<(
    tokio::process::Child,
    zbus::Connection,
    Provider,
    mpsc::UnboundedReceiver<(String, OwnedObjectPath)>,
)> {
    let mut daemon = Command::new("dbus-daemon")
        .args(["--session", "--nofork", "--print-address=1"])
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let address = BufReader::new(daemon.stdout.take().unwrap())
        .lines()
        .next_line()
        .await?
        .context("bus")?;
    let (tx, rx) = mpsc::unbounded_channel();
    let bluez = Builder::address(address.as_str())
        .name("org.bluez")
        .serve_at("/org/bluez/hci3", Adapter(tx, delay))
        .serve_at(DEVICE, Headset)
        .serve_at("/", ObjectManager)
        .build()
        .await?;
    let provider = Provider::on_bus(address.parse(), "hci3", "AA:BB:CC:DD:EE:FF".parse()?);
    Ok((daemon, bluez, provider, rx))
}

#[tokio::test]
async fn existing_battery_is_left_alone() -> Result<()> {
    let (_daemon, bluez, mut provider, mut rx) = session(false).await?;
    bluez.object_server().at(DEVICE, ExistingBattery).await?;
    let max = Device {
        headphones: true,
        levels: [Some(71), None, None],
        ..Default::default()
    };
    provider.update(true, &max);
    assert!(timeout(WAIT, provider.unavailable()).await?);
    assert!(rx.try_recv().is_err());

    // Retry before the worker gets a chance to see sharing turned off.
    bluez
        .object_server()
        .remove::<ExistingBattery, _>(DEVICE)
        .await?;
    provider.update(false, &max);
    provider.update(true, &max);
    timeout(WAIT, rx.recv())
        .await
        .context("sharing did not restart")?
        .context("no registration")?;
    assert!(!timeout(WAIT, provider.unavailable()).await?);
    Ok(())
}

#[tokio::test]
async fn bluez_reads_lowest_bud_only_with_consent() -> Result<()> {
    let (_daemon, bluez, provider, mut rx) = session(false).await?;
    let mut buds = Device {
        levels: [Some(89), Some(76), Some(30)],
        ..Default::default()
    };
    provider.update(false, &buds);
    assert!(
        timeout(Duration::from_millis(100), rx.recv())
            .await
            .is_err()
    );
    provider.update(true, &buds);
    let (owner, root) = timeout(WAIT, rx.recv()).await?.context("no registration")?;
    let provider_objects = ObjectManagerProxy::builder(&bluez)
        .destination(owner.clone())
        .path(root)
        .build()
        .await?;
    let objects = provider_objects.get_managed_objects().await?;
    assert_eq!(objects.len(), 1);
    let properties = &objects.values().next().unwrap()["org.bluez.BatteryProvider1"];
    assert_eq!(u8::try_from(&properties["Percentage"])?, 76);
    assert_eq!(
        <&ObjectPath>::try_from(&properties["Device"])?.as_str(),
        DEVICE
    );
    let path = objects.keys().next().unwrap();
    let proxy = zbus::Proxy::new(
        &bluez,
        owner.as_str(),
        path.as_str(),
        "org.bluez.BatteryProvider1",
    )
    .await?;
    let mut changes = proxy.receive_property_changed::<u8>("Percentage").await;
    buds.levels = [Some(89), None, Some(12)];
    provider.update(true, &buds);
    timeout(WAIT, async {
        while let Some(change) = changes.next().await {
            if change.get().await? == 89 {
                return Ok(());
            }
        }
        anyhow::bail!("missing Percentage update")
    })
    .await??;
    provider.update(false, &buds);
    expect_gone(&bluez, &owner).await
}

async fn expect_gone(bluez: &zbus::Connection, owner: &str) -> Result<()> {
    let daemon = zbus::fdo::DBusProxy::new(bluez).await?;
    timeout(WAIT, async {
        while daemon.name_has_owner(owner.try_into()?).await? {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        anyhow::Ok(())
    })
    .await??;
    Ok(())
}

#[tokio::test]
async fn cancel_even_during_registration() -> Result<()> {
    let (_daemon, bluez, provider, mut rx) = session(true).await?;
    let max = Device {
        headphones: true,
        levels: [Some(71), None, None],
        ..Default::default()
    };
    let empty = Device::default();
    for (enabled, reading) in [(false, &max), (true, &empty)] {
        provider.update(true, &max);
        let (owner, _) = timeout(WAIT, rx.recv()).await?.context("no registration")?;
        provider.update(enabled, reading);
        expect_gone(&bluez, &owner).await?;
    }
    provider.update(true, &max);
    let (owner, _) = timeout(WAIT, rx.recv()).await?.context("no registration")?;
    drop(provider);
    expect_gone(&bluez, &owner).await
}

#[tokio::test]
async fn registration_survives_delayed_removal_of_the_previous_battery() -> Result<()> {
    let (_daemon, bluez, provider, mut registrations) = session(false).await?;
    let buds = Device {
        levels: [Some(71), None, None],
        ..Default::default()
    };
    provider.update(true, &buds);
    let (owner, _) = timeout(WAIT, registrations.recv())
        .await?
        .context("no registration")?;
    bluez.object_server().at(DEVICE, ExistingBattery).await?;
    provider.update(false, &buds);
    expect_gone(&bluez, &owner).await?;
    provider.update(true, &buds);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(registrations.try_recv().is_err());
    bluez
        .object_server()
        .remove::<ExistingBattery, _>(DEVICE)
        .await?;
    timeout(WAIT, registrations.recv())
        .await
        .context("no registration after removal")?
        .context("provider stopped")?;
    Ok(())
}
