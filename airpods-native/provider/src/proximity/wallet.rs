use super::wire::Keys;
use anyhow::{Context, Result, ensure};
use bluer::Address;
use tokio::time::{Duration, timeout};
use zbus::{Connection, Proxy};
use zeroize::Zeroizing;

const APP: &str = "PlasmaPods";

pub enum Operation<'a> {
    Load,
    Save(&'a Keys),
    Delete,
}

pub async fn access(bus: &Connection, addr: Address, op: Operation<'_>) -> Result<Option<Keys>> {
    timeout(Duration::from_secs(60), async {
        let proxy = Proxy::new(
            bus,
            "org.kde.kwalletd6",
            "/modules/kwalletd6",
            "org.kde.KWallet",
        )
        .await?;
        let wallet: String = proxy.call("localWallet", &()).await?;
        let handle: i32 = proxy.call("open", &(wallet, 0_i64, APP)).await?;
        ensure!(handle >= 0);
        let result = entry(&proxy, handle, &addr.to_string(), op).await;
        let _: zbus::Result<i32> = proxy.call("close", &(handle, false, APP)).await;
        result
    })
    .await?
}

async fn entry(
    proxy: &Proxy<'_>,
    handle: i32,
    id: &str,
    op: Operation<'_>,
) -> Result<Option<Keys>> {
    let params = (handle, APP, id, APP);
    match op {
        Operation::Save(keys) => {
            let folder = (handle, APP, APP);
            if !proxy.call::<_, _, bool>("hasFolder", &folder).await? {
                ensure!(proxy.call::<_, _, bool>("createFolder", &folder).await?);
            }
            let status: i32 = proxy
                .call("writeEntry", &(handle, APP, id, keys.bytes(), APP))
                .await?;
            ensure!(status == 0);
        }
        Operation::Load => {
            let value: Vec<u8> = proxy.call("readEntry", &params).await?;
            let value = Zeroizing::new(value);
            if !value.is_empty() {
                let bytes = value.as_slice().try_into()?;
                return Ok(Some(
                    Keys::checked(Zeroizing::new(bytes)).context("Invalid proximity data")?,
                ));
            }
        }
        Operation::Delete => {
            // Both hasEntry and keyDoesNotExist can report absence on a lookup error.
            let status: i32 = proxy.call("removeEntry", &params).await?;
            ensure!(status == 0);
        }
    }
    Ok(None)
}
