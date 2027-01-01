use anyhow::{Context, Result, bail, ensure};
use bluer::{
    AddressType, Device, Session, Uuid,
    l2cap::{Security, SecurityLevel, SeqPacket, Socket, SocketAddr},
};
use tokio::time::{Duration, sleep, timeout};

const AACP: Uuid = Uuid::from_u128(0x74ec2172_0bad_4d01_8f77_997b2be0722a);
const HELLO: &[u8] = &[0, 0, 4, 0, 1, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const FEATURES: &[u8] = &[4, 0, 4, 0, 0x4d, 0, 0xff, 0, 0, 0, 0, 0, 0, 0];
const NOTIFY: &[u8] = &[4, 0, 4, 0, 0x0f, 0, 0xff, 0xff, 0xff, 0xff];

use bluer::{AdapterEvent, AdapterProperty, DeviceEvent, DeviceProperty, ErrorKind};
use futures_util::{
    StreamExt,
    stream::{BoxStream, SelectAll},
};

pub type Changes = SelectAll<BoxStream<'static, ()>>;

#[derive(Clone, serde::Serialize)]
pub struct Pair {
    pub id: String,
    pub name: String,
    pub connected: bool,
    #[serde(skip)]
    pub device: Option<Device>,
    #[serde(skip)]
    pub demo: Option<plasmapods::Model>,
}

impl Pair {
    pub fn simulated(index: usize, model: plasmapods::Model) -> Self {
        Self {
            id: format!("demo-{index}"),
            name: model.name.into(),
            connected: index == 0,
            device: None,
            demo: Some(model),
        }
    }
    pub fn preference_key(&self) -> String {
        self.device
            .as_ref()
            .map(|d| d.address().to_string())
            .unwrap_or_else(|| self.id.clone())
    }
    async fn read(device: Device) -> bluer::Result<Self> {
        use std::{
            hash::{BuildHasher, RandomState},
            sync::LazyLock,
        };
        static KEYS: LazyLock<RandomState> = LazyLock::new(RandomState::new);
        let id = format!("{:016x}", KEYS.hash_one(device.address()));
        let alias = device.alias().await.unwrap_or_default();
        let name = if alias.is_empty()
            || alias
                .replace('-', ":")
                .eq_ignore_ascii_case(&device.address().to_string())
        {
            "AirPods".into()
        } else {
            alias
        };
        Ok(Self {
            id,
            name,
            connected: device.is_connected().await?,
            device: Some(device),
            demo: None,
        })
    }
    pub async fn connect(&self) -> Result<()> {
        let device = self.device.as_ref().context("Device unavailable")?;
        timeout(Duration::from_secs(9), async {
            ensure!(supported(device).await?, "Device unavailable");
            if !device.is_connected().await? {
                device.connect().await?;
            }
            Ok::<(), anyhow::Error>(())
        })
        .await
        .context("Connection timed out")?
        .context("Bluetooth connection failed")
    }
}

async fn supported(device: &Device) -> bluer::Result<bool> {
    Ok(device.is_paired().await? && device.uuids().await?.is_some_and(|ids| ids.contains(&AACP)))
}

pub struct Catalog<'a> {
    session: &'a Session,
    changes: Changes,
}

impl<'a> Catalog<'a> {
    pub fn new(session: &'a Session) -> Self {
        Self {
            session,
            changes: Changes::new(),
        }
    }
    pub async fn changed(&mut self) {
        self.changes.next().await;
    }
    // Keep an in-flight scan alive across socket reads. A failed scan is retried
    // even if BlueZ sends no further events.
    pub fn updates(&mut self) -> impl futures_util::Stream<Item = Result<Option<Vec<Pair>>>> {
        futures_util::stream::unfold((self, false), |(catalog, retry)| async move {
            if retry {
                sleep(Duration::from_secs(5)).await;
            } else {
                catalog.changed().await;
            }
            let update = catalog.refresh().await;
            let failed = update.is_err();
            Some((update, (catalog, failed)))
        })
    }

    pub async fn refresh(&mut self) -> Result<Option<Vec<Pair>>> {
        let (pairs, changes) = timeout(Duration::from_secs(5), discover(self.session)).await??;
        self.changes = changes;
        Ok(pairs)
    }
}

// Subscribe before each read so a change during enumeration is queued.
async fn discover(session: &Session) -> Result<(Option<Vec<Pair>>, Changes)> {
    let mut changes = Changes::new();
    changes.push(session.events().await?.map(|_| ()).boxed());
    let adapter = match session.default_adapter().await {
        Ok(adapter) => adapter,
        Err(e) if e.kind == ErrorKind::NotFound => return Ok((None, changes)),
        Err(e) => return Err(e.into()),
    };
    changes.push(
        adapter
            .events()
            .await?
            .filter_map(|event| async move {
                match event {
                    AdapterEvent::PropertyChanged(AdapterProperty::Powered(_))
                    | AdapterEvent::DeviceAdded(_)
                    | AdapterEvent::DeviceRemoved(_) => Some(()),
                    _ => None,
                }
            })
            // BlueR ends this stream when any interface leaves the adapter path.
            // Refresh even if Adapter1 remains and the session emits no event.
            .chain(futures_util::stream::once(async {}))
            .boxed(),
    );
    if !adapter.is_powered().await? {
        return Ok((None, changes));
    }
    let mut pairs = Vec::new();
    let mut addresses = adapter.device_addresses().await?;
    addresses.sort();
    for address in addresses {
        match observe_pair(adapter.device(address)?, &mut changes).await {
            Ok(Some(pair)) => pairs.push(pair),
            Ok(None) => {}
            Err(e) if matches!(e.kind, ErrorKind::NotFound | ErrorKind::DoesNotExist) => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok((Some(pairs), changes))
}

async fn observe_pair(device: Device, changes: &mut Changes) -> bluer::Result<Option<Pair>> {
    changes.push(device.events().await?.filter_map(device_change).boxed());
    if !supported(&device).await? {
        return Ok(None);
    }
    Pair::read(device).await.map(Some)
}

async fn device_change(event: DeviceEvent) -> Option<()> {
    match event {
        DeviceEvent::PropertyChanged(
            DeviceProperty::Paired(_)
            | DeviceProperty::Connected(_)
            | DeviceProperty::Uuids(_)
            | DeviceProperty::Alias(_),
        ) => Some(()),
        _ => None,
    }
}

pub async fn disconnected<S: futures_util::Stream<Item = DeviceEvent>>(
    events: S,
    connected: impl AsyncFn() -> bluer::Result<bool>,
    subscribe: impl AsyncFn() -> bluer::Result<S>,
) {
    futures_util::pin_mut!(events);
    loop {
        match events.next().await {
            Some(DeviceEvent::PropertyChanged(DeviceProperty::Paired(false))) => return,
            // bluer also maps MediaControl1.Connected on this path.
            Some(DeviceEvent::PropertyChanged(DeviceProperty::Connected(false))) => {}
            Some(_) => continue,
            None => {
                // Removing any interface ends the stream. Subscribe before checking Device1.
                let Ok(next) = subscribe().await else { return };
                events.set(next);
            }
        }
        if device_gone(connected().await) {
            return;
        }
    }
}

fn device_gone(status: bluer::Result<bool>) -> bool {
    match status {
        Ok(connected) => !connected,
        Err(e) => matches!(e.kind, ErrorKind::NotFound | ErrorKind::DoesNotExist),
    }
}

pub async fn finish_after_read_error(
    error: anyhow::Error,
    disconnected: impl Future<Output = ()>,
) -> Result<()> {
    // L2CAP can close before BlueZ reports the device disconnect.
    timeout(Duration::from_secs(1), disconnected)
        .await
        .map_err(|_| error)
}

fn control_socket(local_adapter:Option<bluer::Address>) -> std::io::Result<Socket<SeqPacket>> {
    let socket = Socket::new_seq_packet()?;
    socket.bind(local_adapter.map_or_else(SocketAddr::any_br_edr,|addr|SocketAddr::new(addr,AddressType::BrEdr,0)))?;
    // A 0x58 audio packet can exceed Linux's 672-byte default. Request the
    // receive MTU reported for iOS before the peer chooses its packet size.
    if socket.set_recv_mtu(2582).is_err() {
        eprintln!("AACP: could not increase the receive MTU");
    }
    // Max can withhold the first model and battery reports on a Low channel.
    // Set the minimum before connecting, when the model is still unknown.
    let security = socket.security()?;
    if security.level < SecurityLevel::Medium {
        socket.set_security(Security {
            level: SecurityLevel::Medium,
            ..security
        })?;
    }
    Ok(socket)
}

#[derive(Clone)]
pub struct Link {
    pub local: Option<bluer::Address>,
    pub device: Device,
    socket: std::sync::Arc<SeqPacket>,
}
impl Link {
    pub async fn open(device: Device) -> Result<Self> {
        Self::open_with_adapter(device,None,std::future::ready(Ok(()))).await
    }
    #[cfg(feature = "lab-supervised-scope")]
    pub async fn open_scoped(device:Device,local_adapter:bluer::Address,
        validate_after_connect:impl Future<Output=Result<()>>)->Result<Self>{
        Self::open_with_adapter(device,Some(local_adapter),validate_after_connect).await
    }
    async fn open_with_adapter(device:Device,local_adapter:Option<bluer::Address>,
        validate_after_connect:impl Future<Output=Result<()>>)->Result<Self>{
        let address = SocketAddr::new(device.address(), AddressType::BrEdr, 0x1001);
        let link = Self {
            local: local_adapter,
            device,
            socket: control_socket(local_adapter)?.connect(address).await?.into(),
        };
        // Scope-only local fence: no stock command is sent if the already
        // connected BlueZ/adapter witness changed during the kernel bind/connect.
        validate_after_connect.await?;
        timeout(Duration::from_secs(10), link.wait_ready())
            .await
            .context("L2CAP channel not ready")??;
        link.send(HELLO).await?;
        sleep(Duration::from_millis(300)).await;
        link.subscribe().await?;
        Ok(link)
    }
    async fn wait_ready(&self) -> Result<()> {
        loop {
            match self.socket.peer_addr() {
                Ok(peer) if peer.cid != 0 => return Ok(()),
                Err(e) if e.kind() != std::io::ErrorKind::NotConnected => return Err(e.into()),
                _ => sleep(Duration::from_millis(100)).await,
            }
        }
    }

    pub async fn subscribe(&self) -> Result<()> {
        self.send(FEATURES).await?;
        sleep(Duration::from_millis(300)).await;
        self.request_reports().await?;
        if cfg!(feature = "lab-combined-control") {
            crate::session::diag_event("skip.subscribe.29_f");
            return Ok(());
        }
        self.send(&[4, 0, 4, 0, 0x29, 0, 255, 255, 255, 255, 255, 255, 255, 255])
            .await
    }
    pub async fn request_reports(&self) -> Result<()> {
        self.send(NOTIFY).await
    }

    pub async fn send(&self, frame: &[u8]) -> Result<()> {
        #[cfg(feature = "lab-combined-control")]
        if frame.starts_with(&[4, 0, 4, 0]) && frame.len() >= 6 {
            let opcode = u16::from_le_bytes([frame[4], frame[5]]);
            if opcode == 0x0009 {
                match frame.get(6) {
                    Some(id) => crate::session::diag_event(&format!("aacp.tx.op.{opcode:04x}.ctrl.{id:02x}")),
                    None => crate::session::diag_event("aacp.tx.op.0009.ctrl.missing"),
                }
            } else {
                crate::session::diag_event(&format!("aacp.tx.op.{opcode:04x}"));
            }
        } else if frame.starts_with(&[0, 0, 4, 0]) {
            crate::session::diag_event("aacp.tx.op.hello");
        } else {
            crate::session::diag_event("aacp.tx.op.unknown");
        }
        for attempt in 0..10 {
            match timeout(Duration::from_secs(2), self.socket.send(frame))
                .await
                .context("Send timed out")?
            {
                Ok(n) => {
                    ensure!(n == frame.len(), "Incomplete send");
                    return Ok(());
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotConnected && attempt < 9 => {
                    sleep(Duration::from_millis(100)).await
                }
                Err(e) => return Err(e.into()),
            }
        }
        bail!("Channel unavailable")
    }
    pub fn receive_mtu(&self) -> Option<usize> {
        self.socket.recv_mtu().ok().filter(|&mtu| mtu > 0)
    }

    pub async fn receive(&self, buf: &mut [u8]) -> Result<usize> {
        let n = self.socket.recv(buf).await?;
        ensure!(n != 0, "Channel closed");
        Ok(n)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::{FutureExt, stream};

    #[tokio::test]
    async fn aacp_requests_medium_security_and_room_for_hd_audio() -> std::io::Result<()> {
        use rustix::io::Errno;

        // A local socket needs no adapter or peer. Some CI kernels omit Bluetooth.
        let socket = match control_socket() {
            Err(error)
                if matches!(
                    Errno::from_io_error(&error),
                    Some(Errno::AFNOSUPPORT | Errno::PROTONOSUPPORT)
                ) =>
            {
                eprintln!("Skipping L2CAP socket check on a kernel without Bluetooth");
                return Ok(());
            }
            result => result?,
        };
        assert!(socket.security()?.level >= SecurityLevel::Medium);
        // A 0x58 header followed by four timestamps, lengths and full AAC units.
        let packet_size = 22 + 4 * (4 + 1 + u16::from(u8::MAX));
        let mtu = socket.recv_mtu()?;
        assert!(mtu >= packet_size, "MTU {mtu} below {packet_size} bytes");
        Ok(())
    }

    fn event(property: DeviceProperty) -> impl futures_util::Stream<Item = DeviceEvent> {
        stream::iter([DeviceEvent::PropertyChanged(property)]).chain(stream::pending())
    }

    #[tokio::test]
    async fn media_disconnect_keeps_the_device_session_alive() {
        let events = event(DeviceProperty::Connected(false));
        assert!(
            disconnected(events, async || Ok(true), async || unreachable!())
                .now_or_never()
                .is_none()
        );
    }

    #[tokio::test]
    async fn unpairing_ends_the_session_even_if_connected() {
        let events = event(DeviceProperty::Paired(false));
        assert!(
            disconnected(events, async || Ok(true), async || unreachable!())
                .now_or_never()
                .is_some()
        );
    }

    #[tokio::test]
    async fn device_disconnect_can_follow_socket_closure() {
        let events = stream::once(async {
            tokio::task::yield_now().await;
            DeviceEvent::PropertyChanged(DeviceProperty::Connected(false))
        })
        .chain(stream::pending());
        let disconnect = disconnected(events, async || Ok(false), async || unreachable!());
        finish_after_read_error(anyhow::anyhow!("Channel closed"), disconnect)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn removing_a_media_interface_cannot_hide_a_channel_failure() {
        let events = stream::iter([DeviceEvent::PropertyChanged(DeviceProperty::Connected(
            false,
        ))]);
        let disconnect = disconnected(
            events.boxed(),
            async || Ok(true),
            async || Ok(stream::pending().boxed()),
        );
        let error = finish_after_read_error(anyhow::anyhow!("Channel closed"), disconnect)
            .await
            .unwrap_err();
        assert_eq!(error.to_string(), "Channel closed");
    }
}
