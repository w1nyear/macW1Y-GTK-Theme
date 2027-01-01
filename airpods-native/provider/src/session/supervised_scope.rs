// SPDX-License-Identifier: AGPL-3.0-only
//! Exact supervised entry point; no stock catalog selection or retry.
use super::{App,Pair,Link,supervised_evidence::{one_link,scope_watch,validate}};
pub(super) use super::supervised_evidence::Scope;
use anyhow::{Context,Result,ensure};
use futures_util::stream;
use tokio::time::{Duration,timeout};
use zbus::Connection;
const IO_DEADLINE:Duration=Duration::from_millis(700);

impl App<'_>{
 pub(super) async fn supervised_live(&mut self,scope:Scope)->Result<()>{
  let system=timeout(IO_DEADLINE,Connection::system()).await??;
  let session=self.bus.clone();
  let loss=timeout(IO_DEADLINE,scope_watch(&system,&session,&scope)).await??;
  // Session::new only opens local D-Bus; adapter()/device() construct handles.
  // No default_adapter(), catalog enumeration, active discovery, or retry.
  let blue=timeout(IO_DEADLINE,bluer::Session::new()).await??;
  let device=blue.adapter(scope.adapter.strip_prefix("/org/bluez/").context("Invalid supervised adapter")?)?
     .device(scope.remote)?;
  self.lab_bluez_owner=Some(scope.bluez.clone());
  let (system,session,scope)=(&system,&session,&scope);
  let exact=||validate(system,session,scope);
  one_link(loss,exact,|v|async move{
    ensure!(device.address()==v.remote,"Supervised peer changed");
    Link::open_scoped(device,v.local,async move{
     ensure!(validate(system,session,scope).await==Some(v),"Supervised adapter changed during connection");
     Ok(())
    }).await
   },|link|async move{
    self.state.pairs=vec![Pair{id:"supervised".into(),name:"AirPods".into(),connected:true,device:Some(link.device.clone()),demo:None}];
    self.state.current=Some("supervised".into());
    self.reset("sync");
    self.publish()?;
    self.run_link(&link,std::future::pending(),stream::pending()).await
   }).await.map_err(|_|anyhow::anyhow!("Exact supervised scope ended"))
 }
}
