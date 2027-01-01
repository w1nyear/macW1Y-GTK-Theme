// SPDX-License-Identifier: AGPL-3.0-only
//! Disabled-by-default, read-only lab interface; errors carry no identifiers.
use super::{Published, lab_binding::{trial_build, unique}};
use tokio::{sync::watch, time::{Duration, timeout}};
use zbus::{Connection, Proxy, fdo, message::Header, OwnedObjectPath};

pub(crate) struct LabBinding {
    pub(crate) state: watch::Receiver<Published>,
    pub(crate) caller: String,
    #[cfg(feature = "lab-bound-hd")]
    pub(crate) actions: tokio::sync::mpsc::Sender<super::Request>,
    #[cfg(feature = "lab-bound-hd")]
    pub(crate) consent: Option<Consent>,
}
#[zbus::interface(name = "io.github.Lucenx9.PlasmaPods.LabBinding1")]
impl LabBinding {
    #[cfg(feature = "lab-bound-hd")]
    async fn set_trial_hd(&self, expected_device: &str, expected_adapter: &str, epoch:u64,
        enable:bool, confirmation:&str, #[zbus(header)] header:Header<'_>) -> bool {
        use crate::session::trial_hd_gate::now_ms;
        let Some(c)=self.consent.as_ref() else{return false};
        if !header.sender().is_some_and(|s|s.as_str()==self.caller.as_str())||
           !trial_build()||epoch==0{return false}
        let Some(now)=now_ms() else{return false};
        if enable&&(now>=c.until||confirmation!=c.token){return false}
        if !enable&&!confirmation.is_empty(){return false}
        if self.state.borrow().lab_binding.as_ref().and_then(|p|p.check(expected_device,expected_adapter))!=Some(epoch){
            return false
        }
        let Some(deadline)=now.checked_add(1000) else{return false};
        let (reply,rx)=tokio::sync::oneshot::channel();
        let request=super::Request{target:None,text:None,key:"hdMic".into(),value:u8::from(enable),
            reply,trial_hd:Some(TrialRequest{device:expected_device.into(),adapter:expected_adapter.into(),
                caller:self.caller.clone(),enable,epoch,deadline:if enable{deadline.min(c.until)}else{deadline}})};
        if self.actions.try_send(request).is_err(){return false}
        matches!(timeout(Duration::from_millis(1100),rx).await,Ok(Ok(Ok(_))))
    }
    #[cfg(feature = "lab-wear-projection")]
    async fn check_selected_wear(&self, expected_device: &str, expected_adapter: &str,
        #[zbus(header)] header: Header<'_>) -> (u64, String, String, u8, u32) {
        use crate::ipc::wear_projection::{boottime_ms, UNKNOWN};
        let (ok, epoch)=self.check_selected_binding(expected_device, expected_adapter, header).await;
        let view=if ok && trial_build(){
            let current=self.state.borrow();
            current.lab_binding.as_ref().filter(|b| b.check(expected_device,expected_adapter)==Some(epoch))
                .and_then(|_|current.lab_wear)
                .and_then(|s|Some(s.snapshot(epoch,boottime_ms()?)))
                .unwrap_or(UNKNOWN)
        }else{UNKNOWN};
        (if ok && trial_build(){epoch}else{0},view.0.into(),view.1.into(),view.2,view.3)
    }
    #[cfg(feature = "lab-listening-modes")]
    async fn get_selected_listening_modes(&self, expected_device: &str, expected_adapter: &str,
        #[zbus(header)] header: Header<'_>) -> (u64,Vec<String>,String) {
        let (ok,epoch)=self.check_selected_binding(expected_device,expected_adapter,header).await;
        if !ok{return (0,vec![],"unknown".into())}
        let view=self.state.borrow();
        if view.lab_binding.as_ref().and_then(|x|x.check(expected_device,expected_adapter))!=Some(epoch){
            return (0,vec![],"unknown".into())
        }
        view.lab_listening.output(epoch)
    }
    #[cfg(feature = "lab-battery-projection")]
    async fn get_selected_battery(&self, expected_device: &str, expected_adapter: &str,
        #[zbus(header)] header: Header<'_>) -> (u64, Vec<(String,u8,String,u32)>) {
        let (ok,epoch)=self.check_selected_binding(expected_device, expected_adapter, header).await;
        if !ok || !trial_build() { return (0,Vec::new()) }
        let current=self.state.borrow();
        if current.lab_binding.as_ref().and_then(|b|b.check(expected_device,expected_adapter))!=Some(epoch) {
            return (0,Vec::new())
        }
        let rows=crate::ipc::battery_projection::boottime_ms()
            .map(|now|current.lab_battery.view(epoch,now)).unwrap_or_default();
        (epoch,rows)
    }
    #[cfg(feature = "lab-conversation-awareness")]
    async fn get_selected_conversation_awareness(&self, expected_device: &str, expected_adapter: &str,
        #[zbus(header)] header: Header<'_>) -> (u64, String, String, String) {
        let (ok,epoch)=self.check_selected_binding(expected_device,expected_adapter,header).await;
        if !ok || !trial_build(){
            return super::lab_conversation::Conversation::default().output(0)
        }
        let view=self.state.borrow();
        if view.lab_binding.as_ref().and_then(|s|s.check(expected_device,expected_adapter))!=Some(epoch){
            return super::lab_conversation::Conversation::default().output(0)
        }
        view.lab_conversation.output(epoch)
    }
    async fn check_selected_binding(&self, expected_device: &str, expected_adapter: &str,
        #[zbus(header)] header: Header<'_>) -> (bool, u64) {
        if !header.sender().is_some_and(|s| s.as_str() == self.caller.as_str()) { return (false,0) }
        let prior=self.state.borrow().lab_binding.clone();
        let Some(prior)=prior else{return (false,0)};
        let Some(epoch)=prior.check(expected_device, expected_adapter) else {return (false,0)};
        // Between the two watch reads, require actual current BlueZ paths and
        // owner. No property is taken from the opaque provider pair ID.
        let good=timeout(Duration::from_millis(800), bluez_live(prior.owner(), expected_device, expected_adapter))
            .await.ok().flatten().is_some();
        let after=self.state.borrow().lab_binding.as_ref().filter(|p|p.owner()==prior.owner())
            .and_then(|p|p.check(expected_device, expected_adapter));
        if good && after==Some(epoch) {(true,epoch)}else{(false,0)}
    }
}
pub(crate) async fn acquire_bluez_owner(bus: &Connection)->Option<String>{
    // Do not probe just because the binary was compiled with lab support.
    if !trial_build() || !std::env::var("PLASMAPODS_LAB_BINDING_CALLER").ok().is_some_and(|s|unique(&s)){
        return None
    }
    timeout(Duration::from_millis(400), async {
        let dbus=fdo::DBusProxy::new(bus).await.ok()?;
        let owner=dbus.get_name_owner("org.bluez".try_into().ok()?).await.ok()?;
        unique(owner.as_str()).then(||owner.as_str().to_owned())
    }).await.ok().flatten()
}
pub(crate) async fn bluez_live(expected_owner:&str, device:&str, adapter:&str)->Option<()> {
    let bus=Connection::system().await.ok()?;
    let dbus=fdo::DBusProxy::new(&bus).await.ok()?;
    let owner=dbus.get_name_owner("org.bluez".try_into().ok()?).await.ok()?;
    if owner.as_str()!=expected_owner || !unique(owner.as_str()) {return None}
    // Unique destination means this cannot autostart BlueZ or hit a new owner.
    let d=Proxy::new(&bus,owner.as_str(),device,"org.bluez.Device1").await.ok()?;
    let a=Proxy::new(&bus,owner.as_str(),adapter,"org.bluez.Adapter1").await.ok()?;
    let actual:OwnedObjectPath=d.get_property("Adapter").await.ok()?;
    if actual.as_str()!=adapter || !a.get_property::<bool>("Powered").await.ok()? ||
       !d.get_property::<bool>("Connected").await.ok()? ||
       !d.get_property::<bool>("ServicesResolved").await.ok()? ||
       !d.get_property::<bool>("Paired").await.ok()? {return None}
    (dbus.get_name_owner("org.bluez".try_into().ok()?).await.ok()?==owner).then_some(())
}


#[cfg(feature = "lab-bound-hd")]
pub(crate) struct TrialRequest {
 pub(crate) device:String,pub(crate) adapter:String,pub(crate) caller:String,
 pub(crate) enable:bool,pub(crate) epoch:u64,pub(crate) deadline:u64,
}
#[cfg(feature = "lab-bound-hd")]
pub(crate) struct Consent { token:String, until:u64 }
#[cfg(feature = "lab-bound-hd")]
impl Consent {
 pub(crate) fn from_operator()->Option<Self>{
  use crate::session::trial_hd_gate::now_ms;
  let t=std::env::var("PLASMAPODS_LAB_HD_CONSENT").ok()?;
  if t.len()!=32||!t.bytes().all(|v|v.is_ascii_hexdigit()){return None}
  Some(Self{token:t,until:now_ms()?.checked_add(120_000)?})
 }
}
#[cfg(feature = "lab-bound-hd")]
pub(crate) async fn caller_live(bus:&Connection,caller:&str)->bool{
 if !unique(caller){return false}
 let Ok(proxy)=fdo::DBusProxy::new(bus).await else{return false};
 let Ok(name)=caller.try_into() else{return false};
 proxy.name_has_owner(name).await.unwrap_or(false)
}
#[cfg(feature = "lab-bound-hd")]
pub(crate) async fn caller_lost(bus:&Connection){
 use futures_util::StreamExt;
 let Some(caller)=std::env::var("PLASMAPODS_LAB_BINDING_CALLER").ok().filter(|v|unique(v)) else{
  return std::future::pending().await
 };
 let Ok(proxy)=fdo::DBusProxy::new(bus).await else{return};
 let Ok(mut events)=proxy.receive_name_owner_changed_with_args(&[(0,caller.as_str())]).await else{return};
 if !caller_live(bus,&caller).await{return}
 let _=events.next().await;
}
