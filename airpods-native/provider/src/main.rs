#[cfg(feature="lab-combined-control")]
mod battery_provider;
mod bluetooth;
mod history;
mod ipc;
mod microphone;
mod preferences;
mod profiles;
mod proximity;
mod session;
mod updates;
use anyhow::{Context, Result, bail};
use plasmapods::Model;
use tokio::sync::{mpsc, watch};

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    if cfg!(feature="lab-combined-control") && std::env::args().nth(1).as_deref()==Some("--paired-proximity") {
        return Ok(proximity::local::serve()?);
    }
    let demo = match std::env::args().skip(1).collect::<Vec<_>>().as_slice() {
        [] => None,
        [arg] if arg == "--demo" => Some(vec![
            Model::lookup("A3048").context("Missing Pro 2 profile")?,
        ]),
        [arg, numbers @ ..] if arg == "--demo" => Some(
            numbers
                .iter()
                .map(|n| Model::lookup(n).context("Unknown demo model"))
                .collect::<Result<Vec<_>>>()?,
        ),
        _ => bail!("Usage: plasmapods [--demo [MODEL_NUMBER ...]]"),
    };
    let (state, snapshot) = watch::channel(ipc::Published::default());
    let (actions, requests) = mpsc::channel(8);
    #[cfg(feature = "lab-ca-write")]
    let (ca_actions,ca_requests)=mpsc::channel(1);
    let bus = ipc::serve(snapshot, actions, demo.is_some(), #[cfg(feature = "lab-ca-write")] ca_actions).await?;
    session::run(demo, state, requests, &bus, #[cfg(feature = "lab-ca-write")] ca_requests).await
}
