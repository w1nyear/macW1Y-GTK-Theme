// SPDX-License-Identifier: AGPL-3.0-only
//! Exact-scope one-shot grant state. No device methods.
pub(crate) struct Ledger { used: bool, owned: Option<u64> }
impl Default for Ledger { fn default()->Self { Self{used:false,owned:None} } }
impl Ledger {
 pub(crate) fn allow(&mut self,enable:bool,epoch:u64,exact:bool)->bool{
  if !exact||epoch==0{return false}
  if enable {
   if self.used||self.owned.is_some(){return false}
   self.used=true;
   self.owned=Some(epoch);
   true
  }else{
   if self.owned!=Some(epoch){return false}
   self.owned=None;
   true
  }
 }
 pub(crate) fn take_owned(&mut self)->bool{self.owned.take().is_some()}
}
pub(crate) fn now_ms()->Option<u64>{
 #[repr(C)] struct Timespec {sec:std::ffi::c_long,nsec:std::ffi::c_long}
 unsafe extern "C"{fn clock_gettime(clock:i32,t:*mut Timespec)->i32;}
 let mut t=Timespec{sec:0,nsec:0};
 if unsafe{clock_gettime(7,&mut t)}!=0||t.sec<0||!(0..1_000_000_000).contains(&t.nsec){return None}
 (t.sec as u64).checked_mul(1000)?.checked_add(t.nsec as u64/1_000_000)
}

#[cfg(test)]
mod tests{
 use super::*;
 #[test]fn wrong_scope_and_duplicate_stop_do_not_touch_owned_trial(){
  let mut g=Ledger::default();
  assert!(!g.allow(true,1,false));
  assert!(g.allow(true,1,true));
  assert!(!g.allow(false,2,true));
  assert!(!g.allow(false,1,false));
  assert!(g.allow(false,1,true));
  assert!(!g.allow(false,1,true));
  assert!(!g.allow(true,1,true));
 }
 #[test]fn owner_or_link_loss_revokes_without_rearming(){
  let mut g=Ledger::default();
  assert!(g.allow(true,1,true));
  assert!(g.take_owned());
  assert!(!g.take_owned());
  assert!(!g.allow(true,2,true));
 }
}
