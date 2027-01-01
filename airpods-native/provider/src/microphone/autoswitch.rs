//! One temporary override per enabled HD session. The helper owns restoration even if our
//! process dies. Dropping its stdin signals the end of the HD session.
use super::Phase;
use anyhow::{Result, ensure};
use bluer::Address;
use std::process::Stdio;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, Command},
    time::{Duration, timeout},
};

pub struct Policy {
    pub ready: Phase,
    _helper: Option<Child>,
}

pub async fn acquire(pair: Option<Address>) -> Policy {
    let Some(address) = pair else {
        return Policy {
            ready: Phase::Ready,
            _helper: None,
        };
    };
    let result = timeout(Duration::from_secs(10), protect(address))
        .await
        .ok()
        .and_then(Result::ok);
    match result {
        Some(helper) => Policy {
            ready: Phase::Ready,
            _helper: helper,
        },
        None => Policy {
            ready: Phase::Unmanaged,
            _helper: None,
        },
    }
}

// A2DP can appear several seconds before WirePlumber publishes the input.
// Never use another headset's loopback as consent to change global policy.
async fn wait_for_loopback(address: Address) -> Result<()> {
    while !plasmapods::audio::headset_loopback(address).await? {
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    Ok(())
}

async fn protect(address: Address) -> Result<Option<Child>> {
    // Don't kill on drop: the helper must outlive the daemon to restore policy.
    let mut helper = Command::new("sh")
        .args(["-c", include_str!("autoswitch.sh")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut lines = BufReader::new(helper.stdout.take().unwrap()).lines();
    match lines.next_line().await?.as_deref() {
        Some("ready") => return Ok(None),
        Some("locked") => {}
        _ => anyhow::bail!("Policy helper unavailable"),
    }
    // A device-specific opt-out removes this loopback. In that case leave
    // policy alone, including the setting for other Bluetooth headsets.
    timeout(Duration::from_secs(5), wait_for_loopback(address)).await??;
    helper.stdin.as_mut().unwrap().write_all(b"pause\n").await?;
    ensure!(lines.next_line().await?.as_deref() == Some("ready"));
    Ok(Some(helper))
}

// Driven by tests/autoswitch.py with a private manager and synthetic source list.
#[tokio::test]
#[ignore = "requires tests/autoswitch.py"]
async fn private_policy() -> Result<()> {
    use std::{env, io::Write};
    ensure!(env::var("PLASMAPODS_POLICY_LAB")? == env::var("PIPEWIRE_RUNTIME_DIR")?);
    ensure!(env::var("DBUS_SYSTEM_BUS_ADDRESS")? == env::var("DBUS_SESSION_BUS_ADDRESS")?);
    let address = "AA:11:22:33:44:55".parse()?;
    let policy = acquire(Some(address)).await;
    assert_eq!(policy.ready, Phase::Ready);
    println!("policy ready");
    std::io::stdout().flush()?;
    std::io::stdin().read_line(&mut String::new())?;
    drop(policy);
    Ok(())
}
