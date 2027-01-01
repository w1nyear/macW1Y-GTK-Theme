//! Process-local review consent only. Nothing can turn it into a route plan.
use crate::Binding;
use std::fmt::Write;
pub const XML:&str=r#"<method name="PrepareProposalReview"><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="ConfirmProposalReview"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="b" direction="out"/></method><method name="CancelProposalReview"><arg type="b" direction="out"/></method>"#;
#[repr(C)]
struct Timespec{seconds:std::ffi::c_long,nanos:std::ffi::c_long}
extern "C"{
 fn clock_gettime(clock:i32,ts:*mut Timespec)->i32;
 fn getrandom(out:*mut u8,len:usize,flags:u32)->isize;
}
pub fn now()->Option<u64>{
 let mut ts=Timespec{seconds:0,nanos:0};
 if unsafe{clock_gettime(7,&mut ts)}!=0||ts.seconds<0||!(0..1_000_000_000).contains(&ts.nanos){return None}
 (ts.seconds as u64).checked_mul(1000)?.checked_add(ts.nanos as u64/1_000_000)
}
pub fn ticket()->Option<String>{
 let mut b=[0u8;16];
 if unsafe{getrandom(b.as_mut_ptr(),b.len(),1)}!=16{return None} // GRND_NONBLOCK
 let mut out=String::with_capacity(32);
 for n in b{write!(out,"{n:02x}").ok()?;}
 Some(out)
}
#[derive(Default)]
pub struct Review{pub enabled:bool,pub linked:bool,state:Option<Entry>}
struct Entry{shell:String,binding:Binding,nonce:String,deadline:u64,confirmed:bool,issuer:Option<crate::phone_advisory::Issuer>,receipt:Option<crate::phone_advisory::Receipt>,receipt_seen:bool}
impl Review{
 pub fn observe_receipt(&mut self,candidate:Option<crate::phone_advisory::Receipt>)->Option<crate::phone_advisory::Receipt>{
  let e=self.state.as_mut()?;
  let next=candidate.filter(|r|e.issuer.as_ref().is_some_and(|i|i.matches(r)));
  if !e.receipt_seen&&next.is_some(){e.receipt_seen=true;e.receipt=next;}
  else if e.receipt!=next{e.receipt=None;}
  e.receipt.clone()
 }
 pub fn accepts_receipt(&self,receipt:&crate::phone_advisory::Receipt)->bool{
  self.state.as_ref().and_then(|e|e.issuer.as_ref()).is_some_and(|i|i.matches(receipt))
 }
 pub fn revoke(&mut self)->bool{self.state.take().is_some()}
 pub fn prepare(&mut self,shell:&str,binding:Binding)->Option<String>{
  let t=now()?;
  if self.state.as_ref().is_some_and(|e|t<e.deadline){return None}
  self.revoke();
  let challenge=ticket()?;
  self.state=Some(Entry{shell:shell.into(),binding,nonce:challenge.clone(),deadline:t.checked_add(15_000)?,confirmed:false,issuer:None,receipt:None,receipt_seen:false});
  Some(challenge)
 }
 pub fn confirm(&mut self,shell:&str,binding:Binding,nonce:&str)->bool{
  let Some(t)=now() else{self.revoke();return false};
  let Some(e)=self.state.as_mut() else{return false};
  if e.confirmed||e.nonce!=nonce||e.shell!=shell||e.binding!=binding||t>=e.deadline{return false}
  let Some(expiry)=t.checked_add(30_000) else{self.revoke();return false};
  if self.linked{
   let Some(generation)=ticket() else{return false};
   let Some(challenge)=ticket() else{return false};
   let Some(issuer)=crate::phone_advisory::Issuer::publish(generation,challenge,binding.epoch,t,expiry) else{return false};
   e.issuer=Some(issuer);
  }
  e.nonce.clear();
  e.confirmed=true;
  e.deadline=expiry;
  true
 }
}
