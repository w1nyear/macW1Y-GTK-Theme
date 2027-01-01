// SPDX-License-Identifier: AGPL-3.0-only
//! Explicit private one-shot device setting. Entire interface is feature gated.
use super::{Published,lab_binding::trial_build,lab_binding_ipc::bluez_live,lab_ca_gate};
use tokio::{sync::{mpsc,oneshot,watch},time::{timeout,Duration}};
use zbus::{Connection,fdo,message::Header};
const OBSERVER:&str="org.airpodsnative.Observer1";

pub(crate) fn now()->Option<u64>{super::wear_projection::boottime_ms()}
pub(crate) async fn scoped_live(bus:&Connection,caller:&str,bluez:&str,device:&str,adapter:&str)->bool{
    async fn own(bus:&Connection,caller:&str)->bool{
        let Ok(proxy)=fdo::DBusProxy::new(bus).await else{return false};
        proxy.get_name_owner(OBSERVER.try_into().expect("fixed Observer name")).await
             .is_ok_and(|x|x.as_str()==caller)
    }
    timeout(Duration::from_millis(650),async{
        own(bus,caller).await&&bluez_live(bluez,device,adapter).await.is_some()&&own(bus,caller).await
    }).await.unwrap_or(false)
}

pub(crate) struct Request {
    pub device:String,pub adapter:String,pub caller:String,pub epoch:u64,pub desired:bool,
    pub serial:u64,pub until:u64,pub reply:oneshot::Sender<Option<u64>>,
}
pub(crate) struct Writer{
    pub state:watch::Receiver<Published>,pub caller:String,pub actions:mpsc::Sender<Request>,
    #[cfg(not(feature = "lab-combined-control"))]
    ledger:std::sync::Mutex<lab_ca_gate::Ledger>,
    #[cfg(feature = "lab-combined-control")]
    ledger:super::lab_combined_gate::Handle<lab_ca_gate::Context>,
}
impl Writer {
    #[cfg(feature = "lab-combined-control")]
    pub(crate) fn from_combined(state:watch::Receiver<Published>,caller:String,actions:mpsc::Sender<Request>,
        ledger:super::lab_combined_gate::Handle<lab_ca_gate::Context>)->Self{
        Self{state,caller,actions,ledger}
    }
    #[cfg(not(feature = "lab-combined-control"))]
    pub(crate) fn from_operator(state:watch::Receiver<Published>,caller:String,actions:mpsc::Sender<Request>)->Option<Self>{
        if !trial_build()||std::env::var("PLASMAPODS_LAB_SUPERVISED_SCOPE").as_deref()!=Ok("1")||
           std::env::var("PLASMAPODS_LAB_CA_PER_ACTION").as_deref()!=Ok("1")||
           ["PLASMAPODS_LAB_CA_WRITE","PLASMAPODS_LAB_CA_SETTING","PLASMAPODS_LAB_CA_CONSENT",
            "PLASMAPODS_LAB_LISTENING_MODE","PLASMAPODS_LAB_LISTENING_CONSENT"].iter()
             .any(|k|std::env::var_os(k).is_some()){return None}
        Some(Self{state,caller,actions,ledger:Default::default()})
    }
    fn sender(&self,header:&Header<'_>)->bool {
        trial_build()&&header.sender().is_some_and(|x|x.as_str()==self.caller.as_str())
    }
    fn context(&self,device:&str,adapter:&str,epoch:u64,wanted:bool)->Option<lab_ca_gate::Context>{
        let s=self.state.borrow();
        let binding=s.lab_binding.as_ref().filter(|p|p.check(device,adapter)==Some(epoch))?;
        if !s.lab_conversation.confirms(!wanted){return None}
        let r=s.lab_ca_report;
        if r.epoch!=epoch || r.serial==0 || r.configured!=Some(!wanted){return None}
        Some(lab_ca_gate::Context{device:device.into(),adapter:adapter.into(),bluez:binding.owner().into(),
            epoch,serial:r.serial,wanted})
    }
    async fn live(&self,bus:&Connection,ctx:&lab_ca_gate::Context)->bool {
        scoped_live(bus,&self.caller,&ctx.bluez,&ctx.device,&ctx.adapter).await &&
          self.context(&ctx.device,&ctx.adapter,ctx.epoch,ctx.wanted).as_ref()==Some(ctx)
    }
    fn forget_stale(&self) {
        if let Ok(mut l)=self.ledger.lock(){l.revoke_stale(u64::MAX,None);}
    }
    async fn dispatch(&self,bus:&Connection,ctx:&lab_ca_gate::Context,until:u64)->bool {
        let (reply,rx)=oneshot::channel();
        let request=Request{device:ctx.device.clone(),adapter:ctx.adapter.clone(),caller:self.caller.clone(),
            epoch:ctx.epoch,desired:ctx.wanted,serial:ctx.serial,until,reply};
        let mut state=self.state.clone();
        if self.actions.try_send(request).is_err(){return false}
        let Ok(Ok(Some(serial)))=timeout(Duration::from_millis(1_550),rx).await else{return false};
        if serial!=ctx.serial{return false}
        let Some(expiry)=now().and_then(|n|n.checked_add(3_500))else{return false};
        let bound=|s:&Published|s.lab_binding.as_ref().filter(|p|p.owner()==ctx.bluez)
                     .and_then(|p|p.check(&ctx.device,&ctx.adapter))==Some(ctx.epoch);
        timeout(Duration::from_millis(3_500),async {
            loop {
                if !now().is_some_and(|n|n<expiry){return false}
                let ready={
                    let current=state.borrow_and_update();
                    if !bound(&current){return false}
                    current.lab_ca_report.confirms(ctx.epoch,serial,ctx.wanted)
                };
                if ready {
                    if !scoped_live(bus,&self.caller,&ctx.bluez,&ctx.device,&ctx.adapter).await{return false}
                    let last=state.borrow();
                    return now().is_some_and(|n|n<expiry)&&bound(&last)&&
                        last.lab_ca_report.confirms(ctx.epoch,serial,ctx.wanted)&&
                        last.lab_conversation.confirms(ctx.wanted)
                }
                if state.changed().await.is_err(){return false}
            }
        }).await.unwrap_or(false)
    }
}
fn challenge()->Option<String>{
    use std::io::Read;
    let mut bytes=[0u8;16];
    std::fs::File::open("/dev/urandom").ok()?.read_exact(&mut bytes).ok()?;
    Some(bytes.iter().map(|n|format!("{n:02x}")).collect())
}

#[zbus::interface(name="io.github.Lucenx9.PlasmaPods.LabConversationWrite1")]
impl Writer{
    async fn prepare_trial_conversation_awareness(&self,device:&str,adapter:&str,epoch:u64,
        desired:&str,#[zbus(connection)] bus:&Connection,#[zbus(header)] header:Header<'_>)->String{
        if !self.sender(&header){return String::new()}
        let Some(ctx)=lab_ca_gate::setting(desired).and_then(|v|self.context(device,adapter,epoch,v))else{
            self.forget_stale();return String::new()
        };
        if !self.live(bus,&ctx).await {self.forget_stale();return String::new()}
        let Some((stamp,token))=now().zip(challenge())else{return String::new()};
        let Ok(mut ledger)=self.ledger.lock()else{return String::new()};
        ledger.revoke_stale(stamp,Some(&ctx));
        if ledger.prepare(stamp,ctx,token.clone()){token}else{String::new()}
    }
    async fn confirm_trial_conversation_awareness(&self,device:&str,adapter:&str,epoch:u64,
        desired:&str,confirmation:&str,#[zbus(connection)] bus:&Connection,#[zbus(header)] header:Header<'_>)->bool{
        if !self.sender(&header){return false}
        let Some(ctx)=lab_ca_gate::setting(desired).and_then(|v|self.context(device,adapter,epoch,v))else{
            self.forget_stale();return false
        };
        if !self.live(bus,&ctx).await {self.forget_stale();return false}
        let Some(stamp)=now()else{return false};
        let expiry={
            let Ok(mut ledger)=self.ledger.lock()else{return false};
            let Some(end)=ledger.confirm(stamp,&ctx,confirmation)else{return false};
            end
        };
        // After consuming the challenge, every indeterminate result locks out
        // further writes for this run. Cancellation cannot undo a dispatch.
        let confirmed=self.dispatch(bus,&ctx,expiry.min(stamp.saturating_add(1_400))).await;
        if let Ok(mut ledger)=self.ledger.lock(){ledger.complete(confirmed);}
        confirmed
    }
    async fn cancel_trial_conversation_awareness(&self,device:&str,adapter:&str,epoch:u64,
        confirmation:&str,#[zbus(connection)] bus:&Connection,#[zbus(header)] header:Header<'_>)->bool{
        if !self.sender(&header){return false}
        let desired=self.ledger.lock().ok().and_then(|l|l.prepared_setting());
        let Some(ctx)=desired.and_then(|v|self.context(device,adapter,epoch,v))else{
            self.forget_stale();return false
        };
        if !self.live(bus,&ctx).await {self.forget_stale();return false}
        let Some(stamp)=now()else{return false};
        self.ledger.lock().is_ok_and(|mut l|l.cancel(stamp,&ctx,confirmation))
    }
}

#[cfg(test)]
mod private_xml {
    use super::*;
    #[cfg(feature = "lab-combined-control")]
    fn fixture_gate()->super::super::lab_combined_gate::Handle<lab_ca_gate::Context>{
        super::super::lab_combined_gate::Shared::default().handle()
    }
    #[cfg(not(feature = "lab-combined-control"))]
    fn fixture_gate()->std::sync::Mutex<lab_ca_gate::Ledger>{Default::default()}
    #[test]
    fn actual_writer_context_rejects_wrong_or_unconfirmed_and_dropped_link(){
        let adapter="/org/bluez/hci7";
        let device="/org/bluez/hci7/dev_02_00_00_00_00_42";
        let (binding,live)=super::super::lab_binding::Selection::from_current_link(2,":1.8","hci7","02:00:00:00:00:42").unwrap();
        let initial=Published{
            lab_binding:Some(binding.clone()),
            lab_ca_report:lab_ca_gate::Report{epoch:2,serial:7,configured:Some(false)},
            lab_conversation:super::super::lab_conversation::Conversation::project(Some("A3047"),true,Some(0),false),
            ..Published::default()
        };
        let (tx,state)=watch::channel(initial);
        let (actions,_rx)=mpsc::channel(1);
        let writer=Writer{state,caller:":1.9".into(),actions,ledger:fixture_gate()};
        assert_eq!(writer.context(device,adapter,2,true).map(|c|c.serial),Some(7));
        assert!(writer.context(device,adapter,2,false).is_none());
        assert!(writer.context(device,adapter,3,true).is_none());
        assert!(writer.context(device,"/org/bluez/hci8",2,true).is_none());
        tx.send_modify(|s| {
            s.lab_conversation=super::super::lab_conversation::Conversation::project(Some("A3047"),true,Some(0),true);
        });
        assert!(writer.context(device,adapter,2,true).is_none());
        tx.send_modify(|s| {
            s.lab_conversation=super::super::lab_conversation::Conversation::project(Some("A3047"),true,Some(0),false);
        });
        drop(live);
        assert!(writer.context(device,adapter,2,true).is_none());
    }
    #[test]
    fn only_exact_three_methods_are_exposed() {
        use zbus::object_server::Interface;
        let (_tx,state)=watch::channel(Published::default());
        let (actions,_rx)=mpsc::channel(1);
        let instance=Writer{state,caller:":1.8".into(),actions,ledger:fixture_gate()};
        let mut xml=String::new();instance.introspect_to_writer(&mut xml,0);
        assert!(xml.contains("io.github.Lucenx9.PlasmaPods.LabConversationWrite1"));
        assert_eq!(xml.matches("<method name=").count(),3);
        assert!(!xml.contains("SetTrial")&&!xml.contains("SetFor")&&!xml.contains("<signal")&&!xml.contains(":1.8"));
        for (name,expected_in,expected_out) in [
            ("PrepareTrialConversationAwareness","ssts","s"),("ConfirmTrialConversationAwareness","sstss","b"),
            ("CancelTrialConversationAwareness","ssts","b")]{
            let tag=format!("<method name=\"{name}\">");
            let node=xml.split(tag.as_str()).nth(1).unwrap().split("</method>").next().unwrap();
            for (d,sigs) in [("in",expected_in),("out",expected_out)]{
                let attr=format!("direction=\"{d}\"");
                let args:Vec<_>=node.lines().filter(|l|l.contains(&attr)).collect();
                assert_eq!(args.len(),sigs.len());
                for (line,sig) in args.iter().zip(sigs.chars()){
                    assert!(line.contains(&format!("type=\"{sig}\"")),"{line}");
                }
            }
        }
    }
}
