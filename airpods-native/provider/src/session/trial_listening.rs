// SPDX-License-Identifier: AGPL-3.0-only
//! The dedicated trial does not use the generic SetFor or choose_control/save path.
use super::{App,Link,Request,PRIVATE_TRIAL};
use crate::ipc::lab_listening_write_ipc::scoped_live;
use crate::ipc::lab_listening::mode_id;
use anyhow::{ensure,Result};
use tokio::time::{timeout,Duration};

impl App<'_>{
 pub(super) async fn trial_listening(&mut self,req:&Request,link:&Link,caller_dead:bool)->Result<u64>{
  let p=req.trial_listening.as_ref().ok_or_else(||anyhow::anyhow!("Listening trial request missing"))?;
  ensure!(PRIVATE_TRIAL&&!self.state.demo&&!caller_dead&&
   self.state.session.status=="ready"&&self.state.session.device.model.is_some_and(|m|m.number=="A3047"),"Listening trial unavailable");
  let binding=self.state.lab_binding.clone().ok_or_else(||anyhow::anyhow!("Listening scope unavailable"))?;
  let same=||binding.check(&p.device,&p.adapter)==Some(p.epoch)&&
   binding.matches_link(link.device.adapter_name(),&link.device.address().to_string())&&
   self.pair(self.state.current.as_deref()).ok().is_some_and(|row|row.connected&&
    row.device.as_ref().is_some_and(|d|binding.matches_link(d.adapter_name(),&d.address().to_string())));
  ensure!(same(),"Listening scope changed");
  let fresh=timeout(Duration::from_millis(650),scoped_live(self.bus,&p.caller,binding.owner(),&p.device,&p.adapter)).await.unwrap_or(false);
  ensure!(fresh&&same()&&!req.reply.is_closed()&&super::trial_hd_gate::now_ms().is_some_and(|n|n<p.deadline),
   "Listening request expired");
  let d=&self.state.session.device;
  let allowed=d.available_modes();
  let reported=d.settings.get("mode").copied();
  let value=mode_id(&p.mode).filter(|v|eligible(*v,&allowed,reported,self.state.session.pending_mode().is_some()))
   .ok_or_else(||anyhow::anyhow!("Listening mode unavailable"))?;
  let report=self.state.lab_listening_report;
  ensure!(report.epoch==p.epoch&&report.serial==p.serial&&report.mode==reported&&
      super::trial_hd_gate::now_ms().is_some_and(|n|report.fresh(n)),
      "Listening report changed");
  // The broker has already consumed this exact one-use request. Use only
  // the stock current-link reducer, never the preference-saving command.
  self.control("mode",value,Some(link)).await?;
  Ok(p.serial)
 }
}
fn eligible(value:u8,allowed:&[u8],reported:Option<u8>,pending:bool)->bool{
 !pending && reported.is_some_and(|now|(1..=4).contains(&now)&&now!=value) && allowed.contains(&value)
}
#[test]
fn refuses_repeated_current_unknown_pending_and_disallowed_modes(){
 assert!(eligible(2,&[2,3],Some(3),false));
 for (target,current,pending) in [(1,Some(3),false),(4,Some(3),false),(2,Some(2),false),
  (2,None,false),(2,Some(250),false),(2,Some(3),true)]{
  assert!(!eligible(target,&[2,3],current,pending));
 }
}
