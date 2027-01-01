// SPDX-License-Identifier: AGPL-3.0-only
//! Separate complete macro-gated interface. No stock setter, HD, or CA control.
use super::{Published,Request,lab_binding::{trial_build,unique},lab_binding_ipc::bluez_live,
    lab_listening::mode_id,lab_listening_action::Context};
#[cfg(not(feature = "lab-combined-control"))]
use super::lab_listening_action::Ledger;
use crate::session::trial_hd_gate::now_ms;
#[cfg(not(feature = "lab-combined-control"))]
use std::sync::Mutex;
use tokio::{sync::{mpsc,oneshot,watch},time::{timeout,Duration}};
use zbus::{Connection,fdo,message::Header};

const OBSERVER:&str="org.airpodsnative.Observer1";
pub(crate) struct ListeningRequest {
    pub device:String,pub adapter:String,pub caller:String,pub mode:String,
    pub epoch:u64,pub serial:u64,pub deadline:u64,
}
pub(crate) struct Writer{
    pub state:watch::Receiver<Published>,pub caller:String,pub actions:mpsc::Sender<Request>,
    #[cfg(not(feature = "lab-combined-control"))]
    ledger:Mutex<Ledger>,
    #[cfg(feature = "lab-combined-control")]
    ledger:super::lab_combined_gate::Handle<Context>,
}
pub(crate) async fn scoped_live(bus:&Connection,caller:&str,bluez:&str,device:&str,adapter:&str)->bool{
    async fn live(bus:&Connection,caller:&str)->Option<()>{
        if !unique(caller){return None}
        let proxy=fdo::DBusProxy::new(bus).await.ok()?;
        (proxy.get_name_owner(OBSERVER.try_into().ok()?).await.ok()?.as_str()==caller).then_some(())
    }
    live(bus,caller).await.is_some()&&bluez_live(bluez,device,adapter).await.is_some()&&live(bus,caller).await.is_some()
}
pub(crate) async fn caller_lost(bus:&Connection){
    use futures_util::StreamExt;
    let Some(caller)=std::env::var("PLASMAPODS_LAB_BINDING_CALLER").ok().filter(|c|unique(c))else{
        return std::future::pending().await
    };
    let Ok(proxy)=fdo::DBusProxy::new(bus).await else{return};
    let Ok(mut changes)=proxy.receive_name_owner_changed_with_args(&[(0,OBSERVER)]).await else{return};
    if proxy.get_name_owner(OBSERVER.try_into().expect("well-known name")).await.ok().is_none_or(|x|x.as_str()!=caller){return}
    let _=changes.next().await;
}
impl Writer{
    #[cfg(feature = "lab-combined-control")]
    pub(crate) fn from_combined(state:watch::Receiver<Published>,caller:String,actions:mpsc::Sender<Request>,
        ledger:super::lab_combined_gate::Handle<Context>)->Self{
        Self{state,caller,actions,ledger}
    }
    #[cfg(not(feature = "lab-combined-control"))]
    pub(crate) fn from_operator(state:watch::Receiver<Published>,caller:String,actions:mpsc::Sender<Request>)->Option<Self>{
        if !trial_build()||!unique(&caller)||std::env::var("PLASMAPODS_LAB_SUPERVISED_SCOPE").as_deref()!=Ok("1")||
           std::env::var("PLASMAPODS_LAB_LISTENING_WRITE").as_deref()!=Ok("1")||
           ["PLASMAPODS_LAB_LISTENING_MODE","PLASMAPODS_LAB_LISTENING_CONSENT",
            "PLASMAPODS_LAB_HD_CONSENT","PLASMAPODS_LAB_CA_WRITE","PLASMAPODS_LAB_CA_SETTING",
            "PLASMAPODS_LAB_CA_CONSENT","PLASMAPODS_LAB_CA_PER_ACTION","PLASMAPODS_LAB_READBACK_EVENTS"].iter()
             .any(|key|std::env::var_os(key).is_some()){return None}
        Some(Self{state,caller,actions,ledger:Default::default()})
    }
    fn sender(&self,header:&Header<'_>)->bool{
        trial_build()&&header.sender().is_some_and(|s|s.as_str()==self.caller.as_str())
    }
    fn context(&self,device:&str,adapter:&str,epoch:u64,wanted:u8)->Option<Context>{
        let snap=self.state.borrow();
        let binding=snap.lab_binding.as_ref().filter(|p|p.check(device,adapter)==Some(epoch))?;
        let r=snap.lab_listening_report;
        if r.epoch!=epoch||!r.fresh(now_ms()?)||r.mode==Some(wanted)||
           snap.lab_listening.current.and_then(mode_id)!=r.mode||
           !snap.lab_listening.allowed.iter().any(|s|mode_id(s)==Some(wanted)){return None}
        Some(Context{device:device.into(),adapter:adapter.into(),bluez:binding.owner().into(),epoch,serial:r.serial,wanted})
    }
    async fn live(&self,bus:&Connection,ctx:&Context)->bool{
        timeout(Duration::from_millis(800),scoped_live(bus,&self.caller,&ctx.bluez,&ctx.device,&ctx.adapter)).await.unwrap_or(false)&&
            self.context(&ctx.device,&ctx.adapter,ctx.epoch,ctx.wanted).as_ref()==Some(ctx)
    }
    fn forget_stale(&self){
        if let Ok(mut ledger)=self.ledger.lock(){ledger.revoke_stale(u64::MAX,None);}
    }
    async fn dispatch(&self,bus:&Connection,ctx:&Context,mode:&str,until:u64)->bool{
        let (reply,rx)=oneshot::channel();let mut state=self.state.clone();
        let req=Request{target:None,text:None,key:"mode".into(),value:0,reply,
            trial_listening:Some(ListeningRequest{device:ctx.device.clone(),adapter:ctx.adapter.clone(),caller:self.caller.clone(),
                epoch:ctx.epoch,serial:ctx.serial,mode:mode.into(),deadline:until})};
        if self.actions.try_send(req).is_err(){return false}
        if !matches!(timeout(Duration::from_millis(1_200),rx).await,Ok(Ok(Ok(serial))) if serial==ctx.serial){return false}
        let Some(expiry)=now_ms().and_then(|n|n.checked_add(4_000))else{return false};
        let bound=|s:&Published|s.lab_binding.as_ref().filter(|p|p.owner()==ctx.bluez)
                     .and_then(|p|p.check(&ctx.device,&ctx.adapter))==Some(ctx.epoch);
        timeout(Duration::from_secs(4),async{
            loop{
                let Some(now)=now_ms().filter(|n|*n<expiry)else{return false};
                let ready={
                    let curr=state.borrow_and_update();
                    if !bound(&curr){return false}
                    curr.lab_listening_report.confirms(ctx,now)&&curr.lab_listening.current==Some(mode)
                };
                if ready{
                    if !scoped_live(bus,&self.caller,&ctx.bluez,&ctx.device,&ctx.adapter).await{return false}
                    let last=state.borrow();
                    return bound(&last)&&now_ms().is_some_and(|n|n<expiry&&last.lab_listening_report.confirms(ctx,n))&&
                        last.lab_listening.current==Some(mode);
                }
                if state.changed().await.is_err(){return false}
            }
        }).await.unwrap_or(false)
    }
}
fn challenge()->Option<String>{
    use std::io::Read;
    let mut bytes=[0u8;16];std::fs::File::open("/dev/urandom").ok()?.read_exact(&mut bytes).ok()?;
    Some(bytes.iter().map(|n|format!("{n:02x}")).collect())
}
#[zbus::interface(name="io.github.Lucenx9.PlasmaPods.LabListeningWrite1")]
impl Writer{
    async fn prepare_trial_listening_mode(&self,device:&str,adapter:&str,epoch:u64,mode:&str,
        #[zbus(connection)] bus:&Connection,#[zbus(header)] header:Header<'_>)->String{
        if !self.sender(&header){return String::new()}
        let Some(ctx)=mode_id(mode).and_then(|v|self.context(device,adapter,epoch,v))else{
            self.forget_stale();return String::new()
        };
        if !self.live(bus,&ctx).await {self.forget_stale();return String::new()}
        let Some((stamp,token))=now_ms().zip(challenge())else{return String::new()};
        let Ok(mut l)=self.ledger.lock()else{return String::new()};
        l.revoke_stale(stamp,Some(&ctx));
        if l.prepare(stamp,ctx,token.clone()){token}else{String::new()}
    }
    async fn confirm_trial_listening_mode(&self,device:&str,adapter:&str,epoch:u64,mode:&str,confirmation:&str,
        #[zbus(connection)] bus:&Connection,#[zbus(header)] header:Header<'_>)->bool{
        if !self.sender(&header){return false}
        let Some(ctx)=mode_id(mode).and_then(|v|self.context(device,adapter,epoch,v))else{
            self.forget_stale();return false
        };
        if !self.live(bus,&ctx).await {self.forget_stale();return false}
        let Some(stamp)=now_ms()else{return false};
        let expiry={
            let Ok(mut l)=self.ledger.lock()else{return false};
            let Some(end)=l.confirm(stamp,&ctx,confirmation)else{return false};
            end
        };
        let confirmed=self.dispatch(bus,&ctx,mode,expiry.min(stamp.saturating_add(1_000))).await;
        if let Ok(mut l)=self.ledger.lock(){l.complete(confirmed);}
        confirmed
    }
    async fn cancel_trial_listening_mode(&self,device:&str,adapter:&str,epoch:u64,confirmation:&str,
        #[zbus(connection)] bus:&Connection,#[zbus(header)] header:Header<'_>)->bool{
        if !self.sender(&header){return false}
        let desired=self.ledger.lock().ok().and_then(|l|l.wanted());
        let Some(ctx)=desired.and_then(|v|self.context(device,adapter,epoch,v))else{
            self.forget_stale();return false
        };
        if !self.live(bus,&ctx).await {self.forget_stale();return false}
        let Some(stamp)=now_ms()else{return false};
        self.ledger.lock().is_ok_and(|mut l|l.cancel(stamp,&ctx,confirmation))
    }
}
