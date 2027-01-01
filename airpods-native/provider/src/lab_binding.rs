// SPDX-License-Identifier: AGPL-3.0-only
//! Private lab snapshot of the provider's already selected link. No actions.
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};

#[derive(Clone)]
pub(crate) struct Selection {
    epoch: u64,
    bluez_owner: String,
    device: String,
    adapter: String,
    live: Arc<AtomicBool>,
}
impl PartialEq for Selection {
    fn eq(&self, rhs: &Self) -> bool {
        self.epoch == rhs.epoch && self.bluez_owner == rhs.bluez_owner && self.device == rhs.device && self.adapter == rhs.adapter
    }
}
pub(crate) struct Live(Arc<AtomicBool>);
impl Drop for Live {
    fn drop(&mut self) { self.0.store(false, Ordering::Release); }
}

pub(crate) const fn trial_build()->bool {
    option_env!("PLASMAPODS_PRIVATE_TRIAL_BUILD").is_some()
}
pub(crate) fn unique(s: &str) -> bool {
    s.len() <= 32 && s.strip_prefix(':').and_then(|s| s.split_once('.')).is_some_and(|(a, b)|
        [a, b].iter().all(|n| !n.is_empty() && n.bytes().all(|x| x.is_ascii_digit())))
}
fn adapter_ok(path: &str) -> bool {
    path.strip_prefix("/org/bluez/hci").is_some_and(|n|
        !n.is_empty() && n.len() <= 7 && n.bytes().all(|c| c.is_ascii_digit()))
}
fn device_ok(path: &str, adapter: &str) -> bool {
    adapter_ok(adapter) && path.strip_prefix(adapter).and_then(|p| p.strip_prefix("/dev_"))
        .is_some_and(|suffix| suffix.len() == 17 && suffix.split('_').count() == 6 &&
            suffix.split('_').all(|v| v.len() == 2 && v.bytes().all(|x| x.is_ascii_hexdigit())))
}

impl Selection {
    pub(crate) fn from_current_link(epoch: u64, bluez_owner: &str, adapter_name: &str, address: &str) -> Option<(Self, Live)> {
        let adapter = format!("/org/bluez/{adapter_name}");
        let device = format!("{adapter}/dev_{}", address.to_ascii_uppercase().replace(':', "_"));
        if epoch == 0 || !unique(bluez_owner) || !device_ok(&device, &adapter) { return None }
        let live=Arc::new(AtomicBool::new(true));
        Some((Self{epoch,bluez_owner:bluez_owner.into(),device,adapter,live:live.clone()},Live(live)))
    }
    pub(crate) fn owner(&self)->&str{&self.bluez_owner}
    pub(crate) fn matches_link(&self, adapter_name: &str, address: &str) -> bool {
        let adapter=format!("/org/bluez/{adapter_name}");
        let device=format!("{adapter}/dev_{}",address.to_ascii_uppercase().replace(':',"_"));
        self.check(&device,&adapter).is_some()
    }
    pub(crate) fn check(&self, device: &str, adapter: &str) -> Option<u64> {
        (self.live.load(Ordering::Acquire) && self.device == device && self.adapter == adapter)
            .then_some(self.epoch)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const BT: &str="/org/bluez/hci7";
    const DEVICE: &str="/org/bluez/hci7/dev_02_00_00_00_00_42";
    #[test]
    fn exact_device_and_adapter_both_required() {
        let (s,_l)=Selection::from_current_link(1, ":1.6", "hci7", "02:00:00:00:00:42").unwrap();
        assert_eq!(s.check(DEVICE,BT),Some(1));
        assert!(s.matches_link("hci7","02:00:00:00:00:42"));
        assert_eq!(s.owner(),":1.6");
        assert_eq!(s.check(DEVICE,"/org/bluez/hci8"),None);
        assert_eq!(s.check("/org/bluez/hci7/dev_02_00_00_00_00_43",BT),None);
        assert_eq!(s.check("/org/bluez/hci8/dev_02_00_00_00_00_42",BT),None);
    }
    #[test]
    fn drop_invalidates_old_snapshot_even_if_watch_not_republished() {
        let (old,l)=Selection::from_current_link(1, ":1.6", "hci7", "02:00:00:00:00:42").unwrap();
        let copy=old.clone();
        drop(l);
        let (new,_l)=Selection::from_current_link(2, ":1.6", "hci7", "02:00:00:00:00:42").unwrap();
        assert_eq!(old.check(DEVICE,BT),None);
        assert_eq!(copy.check(DEVICE,BT),None);
        assert_eq!(new.check(DEVICE,BT),Some(2));
    }
    #[test]
    fn malformed_scope_and_well_known_caller_refused() {
        assert!(Selection::from_current_link(0, ":1.6", "hci7","02:00:00:00:00:42").is_none());
        assert!(Selection::from_current_link(1, ":1.6", "hci7/extra","02:00:00:00:00:42").is_none());
        assert!(Selection::from_current_link(1, ":1.6", "hci7","02:00:00:00:00:4z").is_none());
        assert!(!unique("org.gnome.Shell"));
        assert!(!unique(":1."));
        assert!(unique(":1.5"));
    }
}
