//! Explicit, short-lived local MPRIS pause authority; never a route or resume.
use crate::{DBUS,NONE,P,S,State,V,c,emit_handoff,g_dbus_connection_signal_subscribe,provider_readback,tuple,vtext};
use super::provider_graph::Target;
use std::ptr;
const MPRIS:&str="/org/mpris/MediaPlayer2";
const PLAYER:&str="org.mpris.MediaPlayer2.Player";
const BUS_PATH:&str="/org/freedesktop/DBus";
pub const XML:&str=r#"<method name="PrepareWearAutoPause"><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="ConfirmWearAutoPause"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="b" direction="out"/></method><method name="StopWearAutoPause"><arg type="s" direction="in"/><arg type="b" direction="out"/></method>"#;

pub const RESUME_XML:&str=r#"<method name="PrepareWearPauseAndResume"><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="ConfirmWearPauseAndResume"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="b" direction="out"/></method><method name="StopWearPauseAndResume"><arg type="s" direction="in"/><arg type="b" direction="out"/></method>"#;

pub struct Challenge{pub caller:String,pub epoch:u64,pub provider_epoch:u64,pub until:u64,pub ticket:String,pub may_resume:bool}
pub struct Grant{
 pub id:u64,pub epoch:u64,pub provider_epoch:u64,pub until:u64,pub caller:String,pub target:Option<Target>,pub checking:bool,
 pub may_resume:bool,pub resume:Option<crate::resume_evidence::AcceptedPause>,
 pub resume_count:Option<u8>,pub baseline:bool,pub resume_pending:bool,
 subs:[u32;3],bus:P,
}
#[derive(Default)]
pub struct Pause{
 pub enabled:bool,pub resume_enabled:bool,pub offer:Option<Challenge>,pub grant:Option<Grant>,pub serial:u64,pub outcome:Option<&'static str>,pub wire_inflight:bool,
}
#[link(name="libgio-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{
 fn g_dbus_connection_signal_unsubscribe(bus:P,id:u32);
 fn g_dbus_connection_call(bus:P,dest:S,path:S,iface:S,method:S,args:P,ty:P,
  flags:i32,ms:i32,cancel:P,ready:unsafe extern "C" fn(P,P,P),data:P);
 fn g_dbus_connection_call_finish(bus:P,result:P,error:*mut P)->P;
}
impl Pause{
 pub unsafe fn clear(&mut self){
  self.offer=None;
  self.disarm();
  self.outcome=None;
 }
 pub unsafe fn disarm(&mut self){
  if let Some(g)=self.grant.take(){
   for id in g.subs{if id!=0{g_dbus_connection_signal_unsubscribe(g.bus,id);}}
  }
 }
 pub fn grant(id:u64,o:Challenge,until:u64)->Grant{
  Grant{id,epoch:o.epoch,provider_epoch:o.provider_epoch,until,caller:o.caller,target:None,checking:false,may_resume:o.may_resume,resume:None,resume_count:None,baseline:false,resume_pending:false,subs:[0;3],bus:NONE}
 }
 pub unsafe fn anchor(&mut self,bus:P,target:Target,data:P)->bool{
  let Some(g)=self.grant.as_mut()else{return false};
  if let Some(t)=g.target.as_ref(){return t==&target}
  let unique=c(target.unique());
  let name=c(&target.name());
  let prop=g_dbus_connection_signal_subscribe(bus,unique.as_ptr(),c("org.freedesktop.DBus.Properties").as_ptr(),
   c("PropertiesChanged").as_ptr(),c(MPRIS).as_ptr(),c(PLAYER).as_ptr(),0,property,data,NONE);
  let seek=g_dbus_connection_signal_subscribe(bus,unique.as_ptr(),c(PLAYER).as_ptr(),c("Seeked").as_ptr(),
   c(MPRIS).as_ptr(),ptr::null(),0,intervention,data,NONE);
  let owner=g_dbus_connection_signal_subscribe(bus,c(DBUS).as_ptr(),c(DBUS).as_ptr(),c("NameOwnerChanged").as_ptr(),
   c(BUS_PATH).as_ptr(),name.as_ptr(),0,intervention,data,NONE);
  g.subs=[prop,seek,owner];
  g.bus=bus;
  g.target=Some(target);
  g.subs.iter().all(|id|*id!=0)
 }
 pub fn json(&self)->String{
  let now=crate::proposal_review::now().unwrap_or(u64::MAX);
  let state=self.grant.as_ref().filter(|g|now<g.until).map(|g|if g.baseline{"resume-armed"}else if g.resume.is_some(){"resume-awaiting-paused"}else if g.checking{"checking"}else{"armed"})
   .or(self.outcome).unwrap_or(if self.offer.as_ref().is_some_and(|o|now<o.until){"confirmation-required"}else{"off"});
  format!(r#"{{"state":"{state}"}}"#)
 }
}
unsafe extern "C" fn intervention(_:P,_:S,_:S,_:S,_:S,_:P,data:P){
 let s=&mut *data.cast::<State>();
 if s.readback.pause.grant.is_some(){
  s.readback.pause.disarm();s.readback.pause.outcome=Some("refused");emit_handoff(s);
 }
}
unsafe extern "C" fn property(bus:P,sender:S,path:S,iface:S,member:S,args:P,data:P){
 let Some(value)=V::new(args).map(std::mem::ManuallyDrop::new).filter(|x|x.ty("(sa{sv}as)"))else{return};
 let map=value.child(1);
 let removed=value.child(2);
 let regular=["PlaybackStatus","CanPause","CanControl","Metadata"];
 let optional=[regular[0],regular[1],regular[2],regular[3],"CanPlay"];
 let keys=if (*data.cast::<State>()).readback.pause.grant.as_ref().is_some_and(|g|g.may_resume){&optional[..]}else{&regular[..]};
 let changed=keys.iter().any(|key|map.as_ref().is_some_and(|m|m.get(key).is_some())||
  removed.as_ref().is_some_and(|m|(0..m.count()).any(|i|m.child(i).and_then(|a|a.text("s")).as_deref()==Some(*key))));
 if changed{
   let s=&mut *data.cast::<State>();
   if let Some(p)=s.readback.pause.grant.as_mut().and_then(|g|g.resume.as_mut()){
     use crate::resume_evidence::{one_paused_edge,PauseEdge};
     let now=crate::proposal_review::now().unwrap_or(u64::MAX);
     match p.observe(now,one_paused_edge(&value).then_some("Paused")){
       PauseEdge::Waiting=>return,
       PauseEdge::Candidate=>{crate::provider_readback::resume_baseline(s,data);return},
       PauseEdge::Revoked=>{}
     }
   }
   intervention(bus,sender,path,iface,member,args,data);
 }
}
pub fn player_fresh(session:P,target:&Target)->bool{
 use provider_readback::{small_call,owner,u32v};
 let name=target.name();
 let unique=target.unique();
 if owner(session,&name).as_deref()!=Some(unique){return false}
 let pid=small_call(session,DBUS,BUS_PATH,DBUS,"GetConnectionUnixProcessID",tuple(&[vtext(unique)]))
  .and_then(|v|v.child(0)).and_then(u32v);
 // Mirror existing compile-time-only isolated credentials fixture; never on release builds.
 #[cfg(debug_assertions)]
 let pid=pid.or_else(||option_env!("AIRPODS_BUILD_TEST_PROVIDER_GRAPH_PLAYER_PID")
  .filter(|_|std::env::var("DBUS_SESSION_BUS_ADDRESS").is_ok_and(|a|a.starts_with("nonce-tcp:host=127.0.0.1,")))
  .and_then(|n|n.parse::<u32>().ok()));
 if pid!=Some(target.pid()){return false}
 let get=|k|small_call(session,unique,MPRIS,"org.freedesktop.DBus.Properties","Get",tuple(&[vtext(PLAYER),vtext(k)]))
   .filter(|v|v.ty("(v)")).and_then(|v|v.child(0)).and_then(|v|V::new(unsafe{crate::g_variant_get_variant(v.0)}));
 let playing=get("PlaybackStatus").and_then(|v|v.text("s")).as_deref()==Some("Playing");
 let yes=|k|get(k).is_some_and(|v|v.ty("b")&&unsafe{crate::g_variant_get_boolean(v.0)!=0});
 playing&&yes("CanControl")&&yes("CanPause")&&owner(session,&name).as_deref()==Some(unique)
}
pub unsafe fn play(session:P,target:&Target,data:P){
 g_dbus_connection_call(session,c(target.unique()).as_ptr(),c(MPRIS).as_ptr(),c(PLAYER).as_ptr(),c("Play").as_ptr(),
  NONE,NONE,1,800,NONE,play_complete,data);
}
unsafe extern "C" fn play_complete(bus:P,result:P,data:P){
 let accepted=V::new(g_dbus_connection_call_finish(bus,result,ptr::null_mut())).is_some_and(|r|r.ty("()"));
 provider_readback::resume_ack(accepted,data);
}
pub unsafe fn send(session:P,target:&Target,data:P){
 g_dbus_connection_call(session,c(target.unique()).as_ptr(),c(MPRIS).as_ptr(),c(PLAYER).as_ptr(),c("Pause").as_ptr(),
  NONE,NONE,1,800,NONE,complete,data);
}
unsafe extern "C" fn complete(bus:P,result:P,data:P){
 let accepted=V::new(g_dbus_connection_call_finish(bus,result,ptr::null_mut())).is_some_and(|r|r.ty("()"));
 provider_readback::pause_ack(accepted,data);
}
