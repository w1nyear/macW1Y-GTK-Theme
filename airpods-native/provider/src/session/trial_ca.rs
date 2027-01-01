// SPDX-License-Identifier: AGPL-3.0-only
//! Exact dedicated reducer path: one stock volatile setting, no generic dispatch.
use super::{App,Link,PRIVATE_TRIAL};
use crate::ipc::{lab_ca_gate,lab_ca_ipc::{now,scoped_live,Request}};
use tokio::time::{timeout,Duration};
impl App<'_>{
    pub(super) async fn dispatch_trial_ca(&mut self,req:Request,link:&Link){
        let result=self.try_ca(&req,link).await;
        let _=req.reply.send(result);
    }
    async fn try_ca(&mut self,req:&Request,link:&Link)->Option<u64>{
        if !PRIVATE_TRIAL || self.state.demo || self.conversation.is_some()||
           !self.volume_restore.is_empty() || self.state.session.status!="ready"||req.reply.is_closed(){return None}
        let b=self.state.lab_binding.clone().filter(|x|x.check(&req.device,&req.adapter)==Some(req.epoch))?;
        let same=|| b.check(&req.device,&req.adapter)==Some(req.epoch)&&
            b.matches_link(link.device.adapter_name(),&link.device.address().to_string())&&
            self.pair(self.state.current.as_deref()).ok().is_some_and(|r|r.connected&&
                r.device.as_ref().is_some_and(|d|b.matches_link(d.adapter_name(),&d.address().to_string())));
        if !same()||!scoped_live(self.bus,&req.caller,b.owner(),&req.device,&req.adapter).await||
           !same()||req.reply.is_closed()||!now().is_some_and(|n|n<req.until){return None}
        let d=&self.state.session.device;
        if !lab_ca_gate::eligible(d.model.is_some_and(|m|m.number=="A3047"),d.supports("conversation"),
            lab_ca_gate::known(d.settings.get("conversation").copied()),
            d.pending_edits.control("conversation").is_some(),req.desired){return None}
        let report=self.state.lab_ca_report;
        let before=if report.epoch==req.epoch{report.serial}else{0};
        if before!=req.serial{return None}
        // Stock control only. On off, its host-volume restore is independently
        // inert in private builds; no save/preset/action or generic IPC path.
        timeout(Duration::from_millis(550),self.control("conversation",u8::from(req.desired),Some(link)))
            .await.ok()?.ok()?;
        Some(before)
    }
}
