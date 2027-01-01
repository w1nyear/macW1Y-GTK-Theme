//! Explicit, optional Play after a corroborated manual native return.
//! No automatic resume on connection and no inference about the phone.
use super::*;
const MAX_KEEP:u64=30*60*1000;
pub(crate)const XML:&str=r#"<method name="PrepareReturnedPlayback"><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="ConfirmReturnedPlayback"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="b" direction="out"/></method><method name="CancelReturnedPlayback"><arg type="b" direction="out"/></method>"#;
struct Offer{token:String,epoch:u64,until:u64}
#[derive(Clone,Copy,PartialEq)]
enum Return{None,Sent,Ack}
pub(crate) struct Memory{
 id:u64,scope:Scope,media:Media,until:u64,bus:P,subs:[u32;3],returned:Return,verified_epoch:Option<u64>,offer:Option<Offer>,
}
impl Drop for Memory{fn drop(&mut self){for id in self.subs{if id!=0{unsafe{g_dbus_connection_signal_unsubscribe(self.bus,id)}}}}}
struct Check{id:u64,epoch:u64,cancel:Arc<AtomicBool>}
#[derive(Default)]
pub struct Control{
 pub enabled:bool,pub(super) memory:Option<Memory>,check:Option<Check>,sent:Option<u64>,outcome:&'static str
}
impl Control{
 pub(super) fn busy(&self)->bool{self.check.is_some()||self.sent.is_some()||
  self.memory.as_ref().and_then(|m|m.offer.as_ref()).is_some_and(|o|live(o.until))}
 pub(super) fn clear(&mut self)->bool{
  let pending=self.memory.take().is_some();
  if let Some(c)=self.check.take(){c.cancel.store(true,Ordering::Release);}
  if self.sent.is_some(){self.outcome="play-uncertain";}else if pending{self.outcome="off";}
  pending
 }
}
pub(super) unsafe fn remember(s:&mut State,mut j:Job,data:P){
 let Some(media)=j.media.take()else{return};
 let Some(until)=now().and_then(|n|n.checked_add(MAX_KEEP))else{return};
 if j.subs.contains(&0)||snapshot(s.bluez,&j.scope.selector,Action::Connect).as_ref()!=Some(&j.scope.target)
  ||!media.track.matches(s.user,&media.target,false){return}
 let h=&mut s.connect.transfer.handback;
 h.memory=Some(Memory{id:j.id,scope:j.scope.clone(),media,until,bus:j.bus,
  subs:std::mem::take(&mut j.subs),returned:Return::None,verified_epoch:None,offer:None});
 h.outcome="";
 g_timeout_add(MAX_KEEP as u32,expire,data);
}
pub(in crate::manual_connect) fn connect_dispatched(s:&mut State,g:&Grant,direct:bool){
 let h=&s.connect.transfer.handback;
 let eligible=h.memory.as_ref().is_some_and(|m|direct&&g.action==Action::Connect&&m.returned==Return::None&&
  g.caller==m.scope.caller&&g.target==m.scope.target&&g.selector==m.scope.selector&&live(m.until)&&
  m.media.track.matches(s.user,&m.media.target,false));
 let h=&mut s.connect.transfer.handback;
 if eligible{h.memory.as_mut().unwrap().returned=Return::Sent;}else{h.clear();}
}
pub(in crate::manual_connect) fn connect_completed(s:&mut State,g:&Grant,direct:bool,ack:bool){
 let h=&mut s.connect.transfer.handback;
 if h.memory.as_ref().is_some_and(|m|m.returned==Return::Sent){
  if direct&&ack&&g.action==Action::Connect&&g.target==h.memory.as_ref().unwrap().scope.target{
   h.memory.as_mut().unwrap().returned=Return::Ack;
  }else{h.clear();}
 }
}
pub(crate) fn epoch_update(s:&mut State,binding:Option<&Binding>)->bool{
 let h=&mut s.connect.transfer.handback;
 let mut revoke=false;
 if let Some(m)=h.memory.as_mut(){
  if let Some(b)=binding{
   let currently_exact=m.returned!=Return::None&&m.scope.binding.epoch!=b.epoch&&
    (b.owner.as_str(),b.device.as_str(),b.adapter.as_str())==
    (m.scope.binding.owner.as_str(),m.scope.binding.device.as_str(),m.scope.binding.adapter.as_str());
   if !currently_exact||m.verified_epoch.is_some_and(|e|e!=b.epoch){revoke=true;}
   else{m.verified_epoch=Some(b.epoch);}
  }else{revoke=m.verified_epoch.is_some()||h.check.is_some()||h.sent.is_some()||m.offer.is_some();}
 }
 revoke&&h.clear()
}
fn scope(s:&State,m:&Memory)->Option<Binding>{
 let b=s.local.binding()?;
 if !live(m.until)||m.returned!=Return::Ack||m.verified_epoch!=Some(b.epoch)||b.epoch==m.scope.binding.epoch||
   s.handoff.epoch()!=Some(b.epoch)||b.owner!=m.scope.binding.owner||b.device!=m.scope.binding.device||
   b.adapter!=m.scope.binding.adapter||s.connect.blocks_transfer()||s.readback.ear.write_pending()||!stable(s,&m.scope.caller)||
   snapshot(s.bluez,&m.scope.selector,Action::Release(b.epoch)).as_ref()!=Some(&m.scope.target)||
   !m.media.track.matches(s.user,&m.media.target,false){return None}
 Some(b.clone())
}
pub(crate) fn status(s:&State)->String{
 let h=&s.connect.transfer.handback;
 // Status has no synchronous calls or raw identifiers.
 let b=s.local.binding();
 let eligible=!s.readback.ear.write_pending()&&h.memory.as_ref().is_some_and(|m|live(m.until)&&m.returned==Return::Ack&&
  b.is_some_and(|b|m.verified_epoch==Some(b.epoch)&&b.epoch!=m.scope.binding.epoch&&b.owner==m.scope.binding.owner&&b.device==m.scope.binding.device&&b.adapter==m.scope.binding.adapter));
 let state=if h.sent.is_some(){"playing-unverified"}else if h.check.is_some(){"checking"}
  else if h.memory.as_ref().and_then(|m|m.offer.as_ref()).is_some_and(|o|live(o.until)){"confirmation-required"}
  else if eligible{"ready"}else if h.memory.is_some(){"waiting-for-manual-return"}
  else if h.outcome.is_empty(){"off"}else{h.outcome};
 format!(r#"{{"state":"{state}","scope":"own-paused-track-after-manual-return","eligible":{eligible}}}"#)
}
pub(crate) unsafe fn method(s:&mut State,caller:Option<&str>,key:&[u8],args:P,inv:P,data:P){
 let Some(caller)=caller.filter(|x|named_owner(s.user,SHELL).as_deref()==Some(*x))else{
  g_dbus_method_invocation_return_dbus_error(inv,c("org.freedesktop.DBus.Error.AccessDenied").as_ptr(),
   c("Current GNOME Shell owner required").as_ptr());return
 };
 if key==b"CancelReturnedPlayback"{
  let accepted=s.connect.transfer.handback.sent.is_none();
  if accepted{s.connect.transfer.handback.clear();crate::emit_handoff(s);}
  boolean(inv,accepted);return
 }
 let text=|i|V::new(crate::g_variant_get_child_value(args,i)).and_then(|v|v.text("s"));
 let proof=(||{
  let h=&s.connect.transfer.handback;
  if s.connect.transfer.job.is_some()||s.connect.transfer.sent.is_some()||h.sent.is_some()||h.check.is_some(){return None}
  let m=h.memory.as_ref().filter(|m|m.scope.caller==caller)?;
  let b=scope(s,m)?;
  if text(0).as_deref()!=Some(b.epoch.to_string().as_str()){return None}
  Some((b,m.id,m.scope.clone(),m.media.clone()))
 })();
 if key==b"PrepareReturnedPlayback"{
  let offer=proof.and_then(|(b,_,_,_)|{
   let h=&s.connect.transfer.handback;
   if h.busy(){return None}
   Some(Offer{token:proposal_review::ticket()?,epoch:b.epoch,until:now()?.checked_add(15_000)?})
  });
  let token=offer.as_ref().map(|o|o.token.clone()).unwrap_or_default();
  if let Some(o)=offer{
   s.connect.transfer.handback.memory.as_mut().unwrap().offer=Some(o);g_timeout_add(15_000,expire,data);crate::emit_handoff(s);
  }
  reply(inv,&token);return
 }
 let Some((b,id,origin,media))=proof else{boolean(inv,false);return};
 let h=&mut s.connect.transfer.handback;
 if !h.memory.as_ref().and_then(|m|m.offer.as_ref()).is_some_and(|o|
  live(o.until)&&o.epoch==b.epoch&&text(1).as_deref()==Some(o.token.as_str())){boolean(inv,false);return}
 let Some(until)=now().and_then(|n|n.checked_add(4000))else{boolean(inv,false);return};
 h.memory.as_mut().unwrap().offer=None;
 let cancel=Arc::new(AtomicBool::new(false));
 h.check=Some(Check{id,epoch:b.epoch,cancel:cancel.clone()});
 let state=data as usize;
 let user=g_object_ref(s.user) as usize;
 let job=std::thread::Builder::new().spawn(move||{
  let fresh=if media.track.matches(user as P,&media.target,false)&&named_owner(user as P,SHELL).as_deref()==Some(&origin.caller){
   provider_graph::sample_returned_paused(user as P,&b,until,&cancel,&media.target).map(|g|g.until)
  }else{None};
  g_object_unref(user as P);
  g_idle_add(finished,Box::into_raw(Box::new((state,id,b,fresh))).cast());
 });
 if job.is_err(){g_object_unref(user as P);h.clear();h.outcome="refused";}
 crate::emit_handoff(s);boolean(inv,job.is_ok());
}
unsafe extern "C" fn expire(data:P)->i32{
 let s=&mut *data.cast::<State>();
 let h=&mut s.connect.transfer.handback;
 if h.memory.as_ref().is_some_and(|m|!live(m.until)){h.clear();crate::emit_handoff(s);}
 else if let Some(m)=h.memory.as_mut(){if m.offer.as_ref().is_some_and(|o|!live(o.until)){m.offer=None;crate::emit_handoff(s);}}
 0
}
unsafe extern "C" fn finished(data:P)->i32{
 let (state,id,b,fresh)=*Box::from_raw(data.cast::<(usize,u64,Binding,Option<u64>)>());
 let s=&mut *(state as *mut State);
 let h=&s.connect.transfer.handback;
 if !h.check.as_ref().is_some_and(|j|j.id==id&&j.epoch==b.epoch){return 0}
 let right=h.memory.as_ref().is_some_and(|m|scope(s,m).as_ref()==Some(&b)&&fresh.is_some_and(live));
 let h=&mut s.connect.transfer.handback;
 h.check=None;
 if !right{h.clear();h.outcome="refused";crate::emit_handoff(s);return 0}
 let target=h.memory.as_ref().unwrap().media.target.clone();
 h.sent=Some(id);
 let cookie=Box::into_raw(Box::new((state,id,b))).cast();
 g_dbus_connection_call(s.user,c(target.unique()).as_ptr(),c(MEDIA).as_ptr(),c(PLAYER).as_ptr(),c("Play").as_ptr(),
  NONE,NONE,1,850,NONE,played,cookie);
 crate::emit_handoff(s);0
}
pub(super) unsafe fn media_property(s:&mut State,v:&V){
 let h=&mut s.connect.transfer.handback;
 // Our own possible Playing edge is not proof of successful Play, but not
 // an unexpected intervention by itself. All other relevant edges revoke.
 if h.sent.is_some()&&one_session_edge(v,true){return}
 if h.clear(){crate::emit_handoff(s);}
}
unsafe extern "C" fn played(bus:P,result:P,data:P){
 let (state,id,b)=*Box::from_raw(data.cast::<(usize,u64,Binding)>());
 let s=&mut *(state as *mut State);
 let ok=V::new(g_dbus_connection_call_finish(bus,result,ptr::null_mut())).is_some_and(|v|v.ty("()"));
 let h=&s.connect.transfer.handback;
 if h.sent!=Some(id){return}
 let honest=ok&&s.local.binding()==Some(&b)&&h.memory.as_ref().is_some_and(|m|stable(s,&m.scope.caller));
 let h=&mut s.connect.transfer.handback;
 h.sent=None;h.clear();h.outcome=if honest{"play-accepted-unverified"}else{"play-uncertain"};
 crate::emit_handoff(s);
}
