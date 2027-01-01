// SPDX-License-Identifier: AGPL-3.0-only
//! Aggregate readback only. Select this entire module at the interface boundary.
//! zbus_macros 6.6.0 gates dispatch but not method-name XML for method-level cfg.
use super::{Published, lab_binding::{trial_build, unique}};
use tokio::{sync::watch, time::{Duration, timeout}};
use zbus::{Connection, Proxy, fdo, message::Header, OwnedObjectPath};

pub(crate) struct LabBinding {
    pub(crate) state: watch::Receiver<Published>,
    pub(crate) caller: String,
}
#[zbus::interface(name = "io.github.Lucenx9.PlasmaPods.LabBinding1")]
impl LabBinding {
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

#[cfg(test)]
mod aggregate_readback_interface_writer {
    use super::*;
    use std::collections::BTreeSet;
    use zbus::object_server::Interface;

    #[test]
    fn aggregate_readback_has_exactly_five_read_methods_and_no_mutators() {
        // Synthetic state, no provider startup, D-Bus, audio, or hardware.
        let (_tx, state) = watch::channel(Published::default());
        let fake = LabBinding { state, caller: ":1.1".into() };
        let mut xml = String::new();
        Interface::introspect_to_writer(&fake, &mut xml, 0);
        let methods: BTreeSet<_> = xml.lines().filter_map(|line|
            line.trim().strip_prefix("<method name=\"")?.split('\"').next()).collect();
        assert!(xml.contains("io.github.Lucenx9.PlasmaPods.LabBinding1"));
        assert_eq!(methods, BTreeSet::from([
            "CheckSelectedBinding", "CheckSelectedWear", "GetSelectedListeningModes",
            "GetSelectedBattery", "GetSelectedConversationAwareness",
        ]));
        assert_eq!(xml.matches("<method name=").count(),5);
        assert!(!xml.contains("SetTrialHd"));
    }
}
