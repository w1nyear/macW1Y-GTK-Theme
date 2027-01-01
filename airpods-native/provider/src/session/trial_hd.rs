// SPDX-License-Identifier: AGPL-3.0-only
//! Single serialized reducer, never a fallback to general SetFor.
use super::{App, Link, Request, Startup, PRIVATE_TRIAL};
use anyhow::{ensure,Result};

impl App<'_>{
 pub(super) async fn dispatch_trial_hd(&mut self,req:&Request,link:&Link,caller_dead:bool)->Result<()>{
  use crate::ipc::lab_binding_ipc::{bluez_live,caller_live};
  use super::trial_hd_gate::now_ms;
  use tokio::time::{timeout,Duration};
  let p=req.trial_hd.as_ref().ok_or_else(||anyhow::anyhow!("Expected trial request"))?;
  ensure!(PRIVATE_TRIAL&&!self.state.demo&&!caller_dead&&
   self.state.session.status=="ready"&&self.state.remembered_hd.is_none(),"Trial disabled");
  ensure!(req.key=="hdMic"&&req.value==u8::from(p.enable),"Unexpected trial action");
  let binding=self.state.lab_binding.clone().ok_or_else(||anyhow::anyhow!("Trial scope unavailable"))?;
  let same=||binding.check(&p.device,&p.adapter)==Some(p.epoch)&&
   binding.matches_link(link.device.adapter_name(),&link.device.address().to_string())&&
   self.pair(self.state.current.as_deref()).ok().is_some_and(|row|row.connected&&
    row.device.as_ref().is_some_and(|d|binding.matches_link(d.adapter_name(),&d.address().to_string())));
  ensure!(same(),"Trial scope changed");
  let fresh=timeout(Duration::from_millis(650),async {
   bluez_live(binding.owner(),&p.device,&p.adapter).await?;
   caller_live(self.bus,&p.caller).await.then_some(())
  }).await.ok().flatten().is_some();
  ensure!(fresh&&same()&&!req.reply.is_closed()&&now_ms().is_some_and(|now|now<p.deadline),"Trial expired or scope changed");
  ensure!(!p.enable||self.state.microphone.can_enable(),"Trial source is not available");
  ensure!(self.lab_hd.allow(p.enable,p.epoch,true),"Trial grant unavailable");
  // Existing official temporary source lifecycle, never the remember branch.
  // The immutable Link passed here is the very one checked above.
  let result=self.hd_request(req,Some(link)).await;
  self.lab_hd_deadline=if result.is_ok()&&p.enable{
   Some(tokio::time::Instant::now()+Duration::from_secs(45))
  }else{None};
  if result.is_err()&&(self.lab_hd.take_owned()||!p.enable){self.state.microphone.stop(link).await;}
  result
 }
}

impl App<'_>{
 pub(super) async fn dispatch_on_link(&mut self,req:Request,link:&Link,startup:&mut Startup,caller_dead:bool)->Result<bool>{
  if req.trial_hd.is_none(){return self.request(req,Some(link),startup).await}
  if req.reply.is_closed(){return Ok(false)}
  let result=self.dispatch_trial_hd(&req,link,caller_dead).await;
  self.publish()?;
  let _=req.reply.send(result.map(|_|self.state.revision));
  Ok(false)
 }
}
