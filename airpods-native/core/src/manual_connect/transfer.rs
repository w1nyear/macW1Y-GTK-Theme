//! Explicit one-player Pause, observed state, then exact local BlueZ Disconnect.
//! No route changes, replay, auto-retry, Play, provider, or remote-state claim.
use super::*;
pub(crate) mod handback;
use crate::{g_dbus_connection_signal_subscribe,g_timeout_add,local_helper::Binding,
 provider_graph,provider_pause,resume_evidence::{SessionTrack,one_session_edge}};
use std::sync::{Arc,atomic::{AtomicBool,Ordering}};
const MEDIA:&str="/org/mpris/MediaPlayer2";
const PLAYER:&str="org.mpris.MediaPlayer2.Player";
const PROPS:&str="org.freedesktop.DBus.Properties";
pub const XML:&str=r#"<method name="PrepareActiveTransfer"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="ConfirmActiveTransfer"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="b" direction="out"/></method><method name="CancelActiveTransfer"><arg type="b" direction="out"/></method>"#;
#[link(name="libgio-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{fn g_dbus_connection_signal_unsubscribe(bus:P,id:u32);}
#[derive(Clone)]
struct Scope{binding:Binding,target:Target,caller:String,selector:String}
#[derive(Clone)]
struct Media{target:provider_graph::Target,track:SessionTrack}
#[derive(Clone,Copy,Eq,PartialEq)]
enum Phase{Prepare,Offer,Recheck,Pause{ack:bool,edge:bool},Quiet,Disconnect}
struct Job{id:u64,scope:Scope,phase:Phase,ticket:String,until:u64,media:Option<Media>,abort:Arc<AtomicBool>,bus:P,subs:[u32;3]}
impl Drop for Job{fn drop(&mut self){
 self.abort.store(true,Ordering::Release);
 for id in self.subs{if id!=0{unsafe{g_dbus_connection_signal_unsubscribe(self.bus,id)}}}
}}
#[derive(Default)]
pub struct Control{pub enabled:bool,pub handback:handback::Control,job:Option<Job>,sent:Option<u64>,serial:u64,outcome:&'static str}
impl Control{
 pub fn busy(&self)->bool{self.job.is_some()||self.sent.is_some()||self.handback.busy()}
 pub fn revoke(&mut self)->bool{
  let back=self.handback.clear();
  if let Some(j)=self.job.take(){
   self.outcome=if matches!(j.phase,Phase::Pause{..}){"pause-uncertain"}else if j.phase==Phase::Quiet{"paused-not-disconnected"}else if j.phase==Phase::Disconnect{"disconnect-uncertain"}else{"refused"};
   true
  }else{back}
 }
 pub fn connection_edge(&mut self){
  if self.job.as_ref().is_some_and(|j|j.phase!=Phase::Disconnect){self.revoke();}
 }
 pub fn json(&self)->String{
  let status=self.job.as_ref().map(|p|match p.phase{
   Phase::Prepare|Phase::Recheck=>"checking",Phase::Offer=>"confirmation-required",
   Phase::Pause{..}=>"pausing",Phase::Quiet=>"checking-quiet",Phase::Disconnect=>"disconnecting",
  }).unwrap_or(if self.outcome.is_empty(){"off"}else{self.outcome});
  format!(r#"{{"state":"{status}","scope":"local-pause-then-disconnect"}}"#)
 }
}
fn now()->Option<u64>{proposal_review::now()}
fn live(t:u64)->bool{now().is_some_and(|n|n<t)}
fn current(s:&State,o:&Scope)->bool{
 !s.connect.blocks_transfer()&&stable(s,&o.caller)&&s.local.binding()==Some(&o.binding)&&s.handoff.epoch()==Some(o.binding.epoch)&&
 snapshot(s.bluez,&o.selector,Action::Release(o.binding.epoch)).as_ref()==Some(&o.target)
}
fn boolean(inv:P,v:bool){unsafe{g_dbus_method_invocation_return_value(inv,tuple(&[g_variant_new_boolean(i32::from(v))]));}}
pub unsafe fn method(s:&mut State,caller:Option<&str>,method:&[u8],args:P,inv:P,data:P){
 let Some(caller)=caller.filter(|x|named_owner(s.user,SHELL).as_deref()==Some(*x))else{
  g_dbus_method_invocation_return_dbus_error(inv,c("org.freedesktop.DBus.Error.AccessDenied").as_ptr(),
    c("Current GNOME Shell owner required").as_ptr());return
 };
 if method==b"CancelActiveTransfer"{
  let safe=s.connect.transfer.job.as_ref().is_none_or(|j|j.phase!=Phase::Disconnect);
  if safe{s.connect.transfer.revoke();if s.connect.transfer.outcome.is_empty(){s.connect.transfer.outcome="off";}
   crate::emit_handoff(s);}
  boolean(inv,safe);return
 }
 let get=|i|V::new(crate::g_variant_get_child_value(args,i)).and_then(|v|v.text("s"));
 let (selector,epoch)=(get(0),get(1));
 if method==b"PrepareActiveTransfer"{
  let offer=(||{
   if s.connect.transfer.busy()||s.connect.blocks_transfer(){return None}
   let binding=s.local.binding().filter(|b|epoch.as_deref()==Some(b.epoch.to_string().as_str())&&s.handoff.epoch()==Some(b.epoch))?.clone();
   let selector=selector?;
   let target=snapshot(s.bluez,&selector,Action::Release(binding.epoch))
    .filter(|t|t.owner==binding.owner&&t.key.path==binding.device&&t.key.adapter==binding.adapter)?;
   let id=s.connect.transfer.serial.checked_add(1)?;
   let scope=Scope{binding,target,caller:caller.into(),selector};
   if !current(s,&scope){return None}
   Some(Job{id,scope,phase:Phase::Prepare,ticket:proposal_review::ticket()?,until:now()?.checked_add(7_000)?,
    media:None,abort:Arc::new(AtomicBool::new(false)),bus:NONE,subs:[0;3]})
  })();
  let Some(offer)=offer else{reply(inv,"");return};
  s.connect.grant=None;
  s.connect.transfer.handback.clear();
  s.connect.transfer.serial=offer.id;s.connect.transfer.job=Some(offer);s.connect.transfer.outcome="";
  start(s,data,Phase::Prepare,inv);
  return
 }
 let valid=s.connect.transfer.job.as_ref().is_some_and(|j|j.phase==Phase::Offer&&j.scope.caller==caller&&
  selector.as_deref()==Some(&j.scope.selector)&&epoch.as_deref()==Some(j.scope.binding.epoch.to_string().as_str())&&
  get(2).as_deref()==Some(&j.ticket)&&live(j.until)&&current(s,&j.scope));
 if !valid{boolean(inv,false);return}
 let Some(n)=now()else{boolean(inv,false);return};
 let j=s.connect.transfer.job.as_mut().unwrap();
 j.phase=Phase::Recheck;j.until=n.saturating_add(8_000);j.ticket.clear();
 start(s,data,Phase::Recheck,NONE);
 boolean(inv,s.connect.transfer.busy());
}
struct Work{state:usize,inv:usize,id:u64,scope:Scope,phase:Phase,until:u64,media:Option<Media>,abort:Arc<AtomicBool>,result:Option<(Media,u64)>}
unsafe fn start(s:&mut State,data:P,phase:Phase,inv:P){
 let j=s.connect.transfer.job.as_ref().unwrap();
 let frame=Work{state:data as usize,inv:inv as usize,id:j.id,scope:j.scope.clone(),phase,until:j.until,
  media:j.media.clone(),abort:j.abort.clone(),result:None};
 let (user,bluez)=(g_object_ref(s.user) as usize,g_object_ref(s.bluez) as usize);
 crate::emit_handoff(s);
 if std::thread::Builder::new().spawn(move||{
  let mut w=frame;
  w.result=read(user as P,bluez as P,&w);
  g_object_unref(user as P);g_object_unref(bluez as P);
  g_idle_add(finish,Box::into_raw(Box::new(w)).cast());
 }).is_err(){
  g_object_unref(user as P);g_object_unref(bluez as P);
  fail(s,if phase==Phase::Quiet{"paused-not-disconnected"}else{"refused"});
  if !inv.is_null(){reply(inv,"");}
 }
}
fn read(user:P,bluez:P,w:&Work)->Option<(Media,u64)>{
 let o=&w.scope;
 let peer=||!w.abort.load(Ordering::Acquire)&&live(w.until)&&provider_guard::probe(user)==ProviderState::Clear&&
   named_owner(user,SHELL).as_deref()==Some(&o.caller)&&snapshot(bluez,&o.selector,Action::Release(o.binding.epoch)).as_ref()==Some(&o.target);
 if !peer(){return None}
 let (media,until)=match w.phase{
  Phase::Prepare|Phase::Recheck=>{
   let graph=provider_graph::sample(user,&o.binding,w.until,&w.abort)?;
   let target=graph.target?;
   let media=match w.media.as_ref(){
    Some(m) if m.target==target&&m.track.matches(user,&m.target,true)=>m.clone(),
    Some(_)=>return None,
    None=>Media{track:SessionTrack::capture(user,&target)?,target},
   };
   if !provider_pause::player_fresh(user,&media.target){return None}
   (media,graph.until)
  }
  Phase::Quiet=>{
   let m=w.media.clone()?;
   if !m.track.matches(user,&m.target,false){return None}
   let until=provider_graph::sample_quiet(user,&o.binding,w.until)?;
   if !m.track.matches(user,&m.target,false){return None}
   (m,until)
  }
  _=>return None,
 };
 (peer()&&live(until)).then_some((media,until))
}
unsafe fn fail(s:&mut State,outcome:&'static str){
 s.connect.transfer.revoke();s.connect.transfer.outcome=outcome;crate::emit_handoff(s);
}
unsafe extern "C" fn finish(data:P)->i32{
 let w=Box::from_raw(data.cast::<Work>());
 let state=w.state as P;let s=&mut *state.cast::<State>();
 let expected=s.connect.transfer.job.as_ref().is_some_and(|j|j.id==w.id&&j.phase==w.phase&&live(j.until));
 if !expected{if w.inv!=0{reply(w.inv as P,"");}return 0}
 let Some((media,fresh))=w.result.filter(|(_,f)|live(*f)&&current(s,&w.scope))else{
  fail(s,if w.phase==Phase::Quiet{"paused-not-disconnected"}else{"refused"});
  if w.inv!=0{reply(w.inv as P,"");}return 0
 };
 match w.phase{
  Phase::Prepare=>{
   let bus=s.user;
   let r=&media.target;
   let subs=[
    g_dbus_connection_signal_subscribe(bus,c(r.unique()).as_ptr(),c(PROPS).as_ptr(),c("PropertiesChanged").as_ptr(),
     c(MEDIA).as_ptr(),c(PLAYER).as_ptr(),0,property,state,NONE),
    g_dbus_connection_signal_subscribe(bus,c(r.unique()).as_ptr(),c(PLAYER).as_ptr(),c("Seeked").as_ptr(),
     c(MEDIA).as_ptr(),ptr::null(),0,changed,state,NONE),
    g_dbus_connection_signal_subscribe(bus,c(crate::DBUS).as_ptr(),c(crate::DBUS).as_ptr(),c("NameOwnerChanged").as_ptr(),
     c("/org/freedesktop/DBus").as_ptr(),c(&r.name()).as_ptr(),0,changed,state,NONE),
   ];
   let p=s.connect.transfer.job.as_mut().unwrap();p.subs=subs;p.bus=bus;
   if subs.contains(&0)||!media.track.matches(bus,&media.target,true)||!live(fresh){
    fail(s,"refused");reply(w.inv as P,"");return 0
   }
   p.media=Some(media);p.phase=Phase::Offer;p.until=now().unwrap_or(0).saturating_add(15_000);
   let token=p.ticket.clone();g_timeout_add(15_000,expire,state);
   crate::emit_handoff(s);reply(w.inv as P,&token);
  }
  Phase::Recheck=>{
   if !media.track.matches(s.user,&media.target,true)||!provider_pause::player_fresh(s.user,&media.target)||!live(fresh){
    fail(s,"refused");return 0
   }
   let p=s.connect.transfer.job.as_mut().unwrap();p.phase=Phase::Pause{ack:false,edge:false};
   // Do not let a successful no-signal Pause authorize disconnection.
   p.until=now().unwrap_or(0).saturating_add(1200);
   g_timeout_add(1200,expire,state);
   s.connect.transfer.sent=Some(w.id);
   let cookie=Box::into_raw(Box::new((w.state,w.id))).cast();
   g_dbus_connection_call(s.user,c(media.target.unique()).as_ptr(),c(MEDIA).as_ptr(),c(PLAYER).as_ptr(),
    c("Pause").as_ptr(),NONE,NONE,1,850,NONE,pause_ack,cookie);
   crate::emit_handoff(s);
  }
  Phase::Quiet=>{
   if !media.track.matches(s.user,&media.target,false)||!current(s,&w.scope)||!live(fresh){
    fail(s,"paused-not-disconnected");return 0
   }
   let p=s.connect.transfer.job.as_mut().unwrap();p.phase=Phase::Disconnect;
   if !s.connect.transfer.handback.enabled{for id in std::mem::take(&mut p.subs){if id!=0{g_dbus_connection_signal_unsubscribe(p.bus,id);}}}
   s.connect.transfer.sent=Some(w.id);
   let cookie=Box::into_raw(Box::new((w.state,w.id))).cast();
   g_dbus_connection_call(s.bluez,c(&w.scope.target.owner).as_ptr(),c(&w.scope.target.key.path).as_ptr(),
    c(DEVICE).as_ptr(),c("Disconnect").as_ptr(),NONE,NONE,1,8000,NONE,disconnect_ack,cookie);
   crate::emit_handoff(s);
  }
  _=>fail(s,"refused")
 }
 0
}
unsafe extern "C" fn expire(data:P)->i32{
 let s=&mut *data.cast::<State>();
 if s.connect.transfer.job.as_ref().is_some_and(|j|matches!(j.phase,Phase::Offer|Phase::Pause{..})&&!live(j.until)){
  let _=s.connect.transfer.revoke();crate::emit_handoff(s);
 }
 0
}
unsafe extern "C" fn pause_ack(bus:P,result:P,data:P){
 let (state,id)=*Box::from_raw(data.cast::<(usize,u64)>());
 let s=&mut *(state as *mut State);
 let ok=V::new(g_dbus_connection_call_finish(bus,result,ptr::null_mut())).is_some_and(|r|r.ty("()"));
 if s.connect.transfer.sent==Some(id){s.connect.transfer.sent=None;if s.connect.transfer.job.is_none(){crate::emit_handoff(s);}}
 if !s.connect.transfer.job.as_ref().is_some_and(|j|j.id==id){return}
 if ok{paired(s,state as P,true);}else{fail(s,"pause-uncertain");}
}
unsafe fn paired(s:&mut State,state:P,reply_now:bool){
 let Some(j)=s.connect.transfer.job.as_mut()else{return};
 let Phase::Pause{ack,edge}=j.phase else{return};
 if !live(j.until)||if reply_now{ack}else{edge}{fail(s,"pause-uncertain");return}
 let (ack,edge)=(ack||reply_now,edge||!reply_now);
 if ack&&edge{
  j.phase=Phase::Quiet;j.until=now().unwrap_or(0).saturating_add(4_000);
  start(s,state,Phase::Quiet,NONE);
 }else{j.phase=Phase::Pause{ack,edge};}
}
unsafe extern "C" fn disconnect_ack(bus:P,result:P,data:P){
 let (state,id)=*Box::from_raw(data.cast::<(usize,u64)>());
 let s=&mut *(state as *mut State);
 let ok=V::new(g_dbus_connection_call_finish(bus,result,ptr::null_mut())).is_some_and(|r|r.ty("()"));
 if s.connect.transfer.sent==Some(id){s.connect.transfer.sent=None;if s.connect.transfer.job.is_none(){crate::emit_handoff(s);}}
 if !s.connect.transfer.job.as_ref().is_some_and(|j|j.id==id&&j.phase==Phase::Disconnect){return}
 let pinned=s.connect.transfer.job.as_ref().is_some_and(|j|
  stable(s,&j.scope.caller)&&named_owner(s.bluez,"org.bluez").as_deref()==Some(&j.scope.target.owner));
 if ok&&pinned&&s.connect.transfer.handback.enabled{
  if let Some(j)=s.connect.transfer.job.take(){
   handback::remember(s,j,state as P);
  }
  s.connect.transfer.outcome="disconnect-accepted-unverified";
  crate::emit_handoff(s);
 }else{fail(s,if ok&&pinned{"disconnect-accepted-unverified"}else{"disconnect-uncertain"});}
}
unsafe extern "C" fn changed(_:P,_:S,_:S,_:S,_:S,_:P,state:P){
 let s=&mut *state.cast::<State>();
 if s.connect.transfer.revoke(){crate::emit_handoff(s);}
}
unsafe extern "C" fn property(bus:P,a:S,b:S,c:S,d:S,args:P,state:P){
 let s=&mut *state.cast::<State>();
 let phase=s.connect.transfer.job.as_ref().map(|j|j.phase);
 if phase.is_none()&&s.connect.transfer.handback.memory.is_none(){return}
 let Some(v)=V::new(args).map(std::mem::ManuallyDrop::new).filter(|x|x.ty("(sa{sv}as)"))else{
  changed(bus,a,b,c,d,args,state);return
 };
 let (keys,invalid)=(v.child(1),v.child(2));
 let relevant=["PlaybackStatus","Metadata","CanPause","CanPlay","CanControl"].iter().any(|k|
  keys.as_ref().is_some_and(|m|m.get(k).is_some())||invalid.as_ref().is_some_and(|m|
   (0..m.count()).any(|i|m.child(i).and_then(|v|v.text("s")).as_deref()==Some(k))));
 if !relevant{return}
 if matches!(phase,Some(Phase::Pause{..}))&&one_session_edge(&v,false){paired(s,state,false);}
 else if phase.is_some(){changed(bus,a,b,c,d,args,state);}
 else{handback::media_property(s,&v);}
}
