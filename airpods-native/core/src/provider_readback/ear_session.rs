//! Separate opt-in, bounded same-track session media policy. No route/BT actions.
use super::*;
use crate::{S,provider_graph::Target,resume_evidence::{SessionTrack,one_session_edge}};
const CONTROL:&str="io.github.Lucenx9.PlasmaPods.LabWearTransition1";
const MEDIA:&str="/org/mpris/MediaPlayer2";
const PLAYER:&str="org.mpris.MediaPlayer2.Player";
const WINDOW:u64=1_800_000;
const MAX_WIRE:u64=1_100;
const MIN_ACTION:u64=500;
pub const XML:&str=r#"<method name="PrepareEarSession"><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="ConfirmEarSession"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="b" direction="out"/></method><method name="StopEarSession"><arg type="s" direction="in"/><arg type="b" direction="out"/></method>"#;
#[link(name="libglib-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{fn g_variant_new_uint64(value:u64)->P;}
#[link(name="libgio-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{
 fn g_dbus_connection_call(bus:P,dest:S,path:S,iface:S,method:S,args:P,ty:P,flags:i32,ms:i32,cancel:P,ready:unsafe extern "C" fn(P,P,P),data:P);
 fn g_dbus_connection_call_finish(bus:P,result:P,error:*mut P)->P;
}
#[derive(Clone)]
struct Scope{binding:Binding,pin:Pin,caller:String,epoch:u64,begin:u64,until:u64}
struct Offer{scope:Scope,token:String,until:u64}
#[derive(Clone)]
struct Track{target:Target,track:SessionTrack}
#[derive(Clone,Copy,Eq,PartialEq)]
enum Phase{Starting,Playing,Paused,Waiting{play:bool,ack:bool,edge:bool,until:u64},Verify{play:bool}}
struct Policy{
 id:u64,scope:Scope,phase:Phase,last_record:u64,last_count:Option<u8>,last_action:u64,track:Option<Track>,
 bus:P,subs:[u32;3],worker:Option<Arc<AtomicBool>>,
}
impl Drop for Policy{
 fn drop(&mut self){
  if let Some(c)=self.worker.as_ref(){c.store(true,Ordering::Release);}
  for id in self.subs{if id!=0{unsafe{g_dbus_connection_signal_unsubscribe(self.bus,id);}}}
 }
}
#[derive(Default)]
pub struct Control{
 pub enabled:bool,offer:Option<Offer>,policy:Option<Policy>,serial:u64,sent:Option<u64>,outcome:&'static str,
}
impl Control{
 pub fn clear(&mut self)->bool{
  let gone=self.offer.take().is_some()|self.policy.take().is_some();
  if gone{self.outcome="off";}
  gone
 }
 pub fn active(&self)->bool{self.policy.is_some()}
 // A revoked policy cannot issue anything further, but a method already on
 // the bus still owns the media/write fence until its bounded callback.
 pub fn write_pending(&self)->bool{self.sent.is_some()}
 pub fn protect_scope(&self)->bool{self.active()||self.write_pending()||self.offer.as_ref().is_some_and(|a|live(a.until))}
 pub fn deadline(&self)->Option<u64>{
  self.offer.as_ref().map(|a|a.until).into_iter().chain(self.policy.iter().flat_map(|p|
   [p.scope.until,if let Phase::Waiting{until,..}=p.phase{until}else{p.scope.until}])).min()
 }
 pub fn json(&self,eligible:bool)->String{
  let status=self.policy.as_ref().map(|p|match p.phase{
   Phase::Starting=>"checking",Phase::Playing=>"armed",Phase::Paused=>"paused",
   Phase::Waiting{..}|Phase::Verify{..}=>"checking",
  }).or_else(||self.offer.as_ref().filter(|a|live(a.until)).map(|_|"confirmation-required"))
    .unwrap_or(if self.outcome.is_empty(){"off"}else{self.outcome});
  format!(r#"{{"state":"{status}","eligible":{eligible},"scope":"exact-ear-session-only"}}"#)
 }
}
fn live(t:u64)->bool{stamp().is_some_and(|n|n<t)}
fn local(s:&State,o:&Scope)->bool{
 !s.sleeping&&s.provider==ProviderState::Present&&s.handoff.epoch()==Some(o.binding.epoch)&&
  s.local.binding()==Some(&o.binding)&&s.readback.pin.as_ref()==Some(&o.pin)&&
  s.readback.scope.as_ref().is_some_and(|r|r.owner==o.pin&&r.binding==o.binding&&r.provider_epoch==o.epoch&&r.caller==o.caller)&&
  owner(s.user,SHELL).as_deref()==Some(o.caller.as_str())
}
fn peer(bus:P,bluez:P,o:&Scope)->bool{
 pinned(bus,&o.pin)&&owner(bus,SHELL).as_deref()==Some(o.caller.as_str())&&bluez_live(bluez,&o.binding)&&
 small_call(bus,&o.pin.owner,PATH,INTERFACE,"CheckSelectedBinding",tuple(&[vtext(&o.binding.device),vtext(&o.binding.adapter)]))
  .as_ref().and_then(binding_epoch)==Some(o.epoch)
}
fn a3047(bus:P,o:&Scope)->bool{
 small_call(bus,&o.binding.owner,"/","org.freedesktop.DBus.ObjectManager","GetManagedObjects",NONE)
  .filter(|v|v.ty("(a{oa{sa{sv}}})")).and_then(|v|v.child(0))
  .filter(|v|v.count()<=2048).is_some_and(|v|crate::device_information::is_a3047(&v,&o.binding.device))
}
fn interface_exists(bus:P,pin:&Pin)->bool{
 control::has_abi(bus,pin,CONTROL,&[("GetLastWearTransition","sst","ttbyyuu")])
}
pub(super) fn available(bus:P,bluez:P,pin:&Pin,binding:&Binding,caller:&str,epoch:u64)->bool{
 let scope=Scope{binding:binding.clone(),pin:pin.clone(),caller:caller.into(),epoch,begin:0,until:0};
 interface_exists(bus,pin)&&a3047(bluez,&scope)&&peer(bus,bluez,&scope)
}
pub unsafe fn method(s:&mut State,caller:Option<&str>,method:&[u8],args:P,inv:P,state:P){
 let Some(caller)=caller.filter(|x|owner(s.user,SHELL).as_deref()==Some(*x))else{
  g_dbus_method_invocation_return_dbus_error(inv,c("org.freedesktop.DBus.Error.AccessDenied").as_ptr(),
   c("Current GNOME Shell owner required").as_ptr());return
 };
 let arg=|i|V::new(crate::g_variant_get_child_value(args,i)).and_then(|v|v.text("s"));
 let expected=arg(0);
 if method==b"StopEarSession"{
  let valid=s.readback.ear.policy.as_ref().map(|p|&p.scope).or(s.readback.ear.offer.as_ref().map(|a|&a.scope))
   .is_some_and(|o|o.caller==caller&&expected.as_deref()==Some(o.binding.epoch.to_string().as_str()));
  if valid{end(s,state,"off");}
  reply(inv,valid);return
 }
 if method==b"PrepareEarSession"{
  let grant=(||{
   let now=stamp()?;
   if s.readback.pending||s.readback.ear.protect_scope()||s.connect.blocks_managed(){return None}
   let r=s.readback.scope.as_ref()?;
   let o=Scope{binding:r.binding.clone(),pin:r.owner.clone(),caller:caller.into(),epoch:r.provider_epoch,begin:0,until:r.until};
   if expected.as_deref()!=Some(o.binding.epoch.to_string().as_str())||!live(r.until)||!local(s,&o)||
    !pinned(s.user,&o.pin)||!s.readback.sample.as_ref().is_some_and(|x|
       x.binding==o.binding&&x.provider_epoch==o.epoch&&x.ear_capable&&live(x.regular_until)){return None}
   Some(Offer{scope:o,token:proposal_review::ticket()?,until:now.checked_add(PAUSE_CHALLENGE)?.min(r.until)})
  })();
  let token=grant.as_ref().map(|o|o.token.clone()).unwrap_or_default();
  if grant.is_some(){s.readback.ear.offer=grant;s.readback.ear.outcome="";s.readback.schedule(state);emit_handoff(s);}
  g_dbus_method_invocation_return_value(inv,tuple(&[vtext(&token)]));return
 }
 let grant=s.readback.ear.offer.as_ref().filter(|a|a.scope.caller==caller&&live(a.until)&&local(s,&a.scope)&&
  expected.as_deref()==Some(a.scope.binding.epoch.to_string().as_str())&&arg(1).as_deref()==Some(&a.token));
 if grant.is_none()||s.readback.pending||s.readback.ear.active()||s.readback.ear.write_pending()||s.connect.blocks_managed()||s.bluez.is_null()||s.user.is_null(){reply(inv,false);return}
 let (Some(now),Some(id))=(stamp(),s.readback.ear.serial.checked_add(1))else{reply(inv,false);return};
 let Some(mut until)=now.checked_add(WINDOW)else{reply(inv,false);return};
 if s.managed.enabled{
  let Some(held)=crate::managed_provider::ear_deadline(s)else{reply(inv,false);return};
  until=until.min(held);
  if until<=now{reply(inv,false);return}
 }
 let mut scope=s.readback.ear.offer.take().unwrap().scope;
 scope.begin=now;scope.until=until;
 s.readback.ear.serial=id;
 s.readback.ear.policy=Some(Policy{id,scope,phase:Phase::Starting,last_record:0,last_count:None,last_action:0,
  track:None,bus:NONE,subs:[0;3],worker:None});
 if let Some(r)=s.readback.scope.as_mut(){r.until=until;r.queued=false;}
 if s.readback.queued_id!=0{crate::g_source_remove(s.readback.queued_id);s.readback.queued_id=0;}
 s.readback.schedule(state);emit_handoff(s);
 start(s,state,Kind::Bootstrap);
 reply(inv,s.readback.ear.active());
}
unsafe fn end(s:&mut State,state:P,outcome:&'static str){
 s.readback.ear.clear();
 s.readback.ear.outcome=outcome;
 // Extended subscription belongs to the explicit session, not the popup.
 s.readback.stop_scope();
 s.readback.schedule(state);
 emit_handoff(s);
}
pub unsafe fn expired(s:&mut State,state:P,now:u64)->bool{
 if s.readback.ear.policy.as_ref().is_some_and(|p|now>=p.scope.until||
    matches!(p.phase,Phase::Waiting{until,..} if now>=until)){
  let status=if s.readback.ear.policy.as_ref().is_some_and(|p|matches!(p.phase,Phase::Waiting{..})){"uncertain"}else{"expired"};
  end(s,state,status);return true
 }
 if s.readback.ear.offer.as_ref().is_some_and(|o|now>=o.until){s.readback.ear.offer=None;}
 false
}
#[derive(Clone,Copy)]
enum Kind{Bootstrap,Event{play:bool},Verify{play:bool}}
#[derive(Clone,Copy,Eq,PartialEq)]
struct Edge{serial:u64,old:u8,new:u8,until:u64}
enum Proof{Initial(Track),Change(Edge,u64,bool),Verify}
struct Work{state:usize,id:u64,scope:Scope,kind:Kind,track:Option<Track>,floor:u64,prior:Option<u8>,cancel:Arc<AtomicBool>,proof:Option<Proof>}
pub unsafe fn hint(s:&mut State,state:P){
 let Some(p)=s.readback.ear.policy.as_ref()else{return};
 if !live(p.scope.until){end(s,state,"expired");return}
 if p.worker.is_some()||!matches!(p.phase,Phase::Playing|Phase::Paused){
  end(s,state,if matches!(p.phase,Phase::Waiting{..}){"uncertain"}else{"refused"});return
 }
 let play=p.phase==Phase::Paused;
 start(s,state,Kind::Event{play});
}
unsafe fn start(s:&mut State,state:P,kind:Kind){
 let Some(p)=s.readback.ear.policy.as_mut()else{return};
 let cancel=Arc::new(AtomicBool::new(false));p.worker=Some(cancel.clone());
 let w=Work{state:state as usize,id:p.id,scope:p.scope.clone(),kind,track:p.track.clone(),floor:p.last_record,prior:p.last_count,cancel,proof:None};
 let (user,bluez)=(g_object_ref(s.user) as usize,g_object_ref(s.bluez) as usize);
 if std::thread::Builder::new().spawn(move||{
  let mut w=w;
  w.proof=read(user as P,bluez as P,&w);
  g_object_unref(user as P);g_object_unref(bluez as P);
  g_idle_add(finish,Box::into_raw(Box::new(w)).cast());
 }).is_err(){g_object_unref(user as P);g_object_unref(bluez as P);end(s,state,"refused");}
}
fn edge(bus:P,o:&Scope,floor:u64)->Option<Edge>{
 let request=stamp()?;
 let raw=small_call(bus,&o.pin.owner,PATH,CONTROL,"GetLastWearTransition",
  tuple(&[vtext(&o.binding.device),vtext(&o.binding.adapter),unsafe{g_variant_new_uint64(floor)}]))?;
 if !raw.ty("(ttbyyuu)")||raw.child(0).and_then(u64v)!=Some(o.epoch)||raw.child(2).and_then(boolv)!=Some(true){return None}
 let serial=raw.child(1).and_then(u64v)?;
 let (old,new)=unsafe{(g_variant_get_byte(raw.child(3)?.0),g_variant_get_byte(raw.child(4)?.0))};
 let (age_old,age_new)=(u32v(raw.child(5)?)? as u64,u32v(raw.child(6)?)? as u64);
 let until=request.checked_add(2_000u64.checked_sub(age_new)?)?.min(o.until);
 // Conservative: provider measured age after this request began.
 let receipt=request.checked_sub(age_new)?;
 if serial<=floor||old>2||new>2||old==new||age_old<=age_new||receipt<=o.begin||!live(until){return None}
 Some(Edge{serial,old,new,until})
}
fn read(bus:P,bluez:P,w:&Work)->Option<Proof>{
 let o=&w.scope;
 let good=||!w.cancel.load(Ordering::Acquire)&&live(o.until)&&peer(bus,bluez,o);
 if !good(){return None}
 match w.kind{
  Kind::Bootstrap=>{
   if !a3047(bluez,o)||!interface_exists(bus,&o.pin){return None}
   let graph=crate::provider_graph::sample(bus,&o.binding,o.until,&w.cancel)?;
   let target=graph.target?;
   let track=SessionTrack::capture(bus,&target)?;
   (live(graph.until)&&good()).then_some(Proof::Initial(Track{target,track}))
  }
  Kind::Event{play}=>{
   let transition=edge(bus,o,w.floor)?;
   if w.floor!=0&&(w.floor.checked_add(1)?!=transition.serial||w.prior!=Some(transition.old)){return None}
   let actionable=if play{transition.new>transition.old}else{transition.new<transition.old};
   let t=w.track.as_ref()?;
   let graph=if play{crate::provider_graph::sample_paused(bus,&o.binding,transition.until,&w.cancel,&t.target)}
    else{crate::provider_graph::sample(bus,&o.binding,transition.until,&w.cancel)}?;
   if graph.target.as_ref()!=Some(&t.target)||!t.track.matches(bus,&t.target,!play){return None}
   let fresh=edge(bus,o,w.floor)?;
   let until=fresh.until.min(transition.until).min(graph.until);
   if (fresh.serial,fresh.old,fresh.new)!=(transition.serial,transition.old,transition.new)||!live(until)||!good(){return None}
   Some(Proof::Change(transition,until,actionable))
  }
  Kind::Verify{play}=>{
   let t=w.track.as_ref()?;
   let graph=if play{crate::provider_graph::sample(bus,&o.binding,o.until,&w.cancel)}
    else{crate::provider_graph::sample_paused(bus,&o.binding,o.until,&w.cancel,&t.target)}?;
   (graph.target.as_ref()==Some(&t.target)&&t.track.matches(bus,&t.target,play)&&live(graph.until)&&good()).then_some(Proof::Verify)
  }
 }
}
unsafe extern "C" fn finish(data:P)->i32{
 let w=Box::from_raw(data.cast::<Work>());
 let state=w.state as P;let s=&mut *state.cast::<State>();
 if !s.readback.ear.policy.as_ref().is_some_and(|p|p.id==w.id){return 0}
 if !local(s,&w.scope)||!pinned(s.user,&w.scope.pin)||w.cancel.load(Ordering::Acquire){end(s,state,"refused");return 0}
 s.readback.ear.policy.as_mut().unwrap().worker=None;
 match (w.kind,w.proof){
  (Kind::Bootstrap,Some(Proof::Initial(t)))=>{
   let bus=s.user;
   let subs=[
    g_dbus_connection_signal_subscribe(bus,c(t.target.unique()).as_ptr(),c(PROPS).as_ptr(),c("PropertiesChanged").as_ptr(),c(MEDIA).as_ptr(),c(PLAYER).as_ptr(),0,property,state,NONE),
    g_dbus_connection_signal_subscribe(bus,c(t.target.unique()).as_ptr(),c(PLAYER).as_ptr(),c("Seeked").as_ptr(),c(MEDIA).as_ptr(),ptr::null(),0,intervention,state,NONE),
    g_dbus_connection_signal_subscribe(bus,c(DBUS).as_ptr(),c(DBUS).as_ptr(),c("NameOwnerChanged").as_ptr(),c(provider_guard::DBUS_PATH).as_ptr(),c(&t.target.name()).as_ptr(),0,intervention,state,NONE),
   ];
   let p=s.readback.ear.policy.as_mut().unwrap();p.subs=subs;p.bus=bus;
   if subs.contains(&0)||!t.track.matches(bus,&t.target,true){end(s,state,"refused");return 0}
   p.track=Some(t);p.phase=Phase::Playing;
  }
  (Kind::Event{..},Some(Proof::Change(e,until,false))) if live(until)=>{
   let p=s.readback.ear.policy.as_mut().unwrap();p.last_record=e.serial;p.last_count=Some(e.new);
  }
  (Kind::Event{play},Some(Proof::Change(e,until,true)))=>{
   let Some(now)=stamp()else{end(s,state,"refused");return 0};
   let p=s.readback.ear.policy.as_ref().unwrap();
   if !live(until)||now.saturating_sub(p.last_action)<MIN_ACTION||!matches!(p.phase,Phase::Playing|Phase::Paused){
    end(s,state,"refused");return 0
   }
   let Some(t)=p.track.clone()else{end(s,state,"refused");return 0};
   if s.readback.ear.write_pending()||s.connect.blocks_managed()||!t.track.matches(s.user,&t.target,!play)||!play&&!crate::provider_pause::player_fresh(s.user,&t.target)||!local(s,&w.scope)||!live(until){end(s,state,"refused");return 0}
   let p=s.readback.ear.policy.as_mut().unwrap();
   p.last_record=e.serial;p.last_count=Some(e.new);p.last_action=now;
   p.phase=Phase::Waiting{play,ack:false,edge:false,until:now.saturating_add(MAX_WIRE).min(p.scope.until)};
   s.readback.ear.sent=Some(w.id);
   let cookie=Box::into_raw(Box::new((w.state,w.id,play))).cast();
   g_dbus_connection_call(s.user,c(t.target.unique()).as_ptr(),c(MEDIA).as_ptr(),c(PLAYER).as_ptr(),
    c(if play{"Play"}else{"Pause"}).as_ptr(),NONE,NONE,1,800,NONE,ack,cookie);
  }
  (Kind::Verify{play},Some(Proof::Verify))=>{
   let p=s.readback.ear.policy.as_mut().unwrap();
   if p.phase!=(Phase::Verify{play}){end(s,state,"uncertain");return 0}
   p.phase=if play{Phase::Playing}else{Phase::Paused};
  }
  (kind,_)=>{end(s,state,if matches!(kind,Kind::Verify{..}){"uncertain"}else{"refused"});return 0}
 }
 s.readback.schedule(state);emit_handoff(s);0
}
unsafe extern "C" fn ack(bus:P,result:P,data:P){
 let (state,id,play)=*Box::from_raw(data.cast::<(usize,u64,bool)>());
 let s=&mut *(state as *mut State);
 let accepted=V::new(g_dbus_connection_call_finish(bus,result,ptr::null_mut())).is_some_and(|v|v.ty("()"));
 if s.readback.ear.sent!=Some(id){return}
 s.readback.ear.sent=None;
 if !s.readback.ear.policy.as_ref().is_some_and(|p|p.id==id){emit_handoff(s);return}
 if !accepted{end(s,state as P,"uncertain");return}
 advance(s,state as P,play,true);
}
unsafe fn advance(s:&mut State,state:P,play:bool,ack_now:bool){
 let Some(p)=s.readback.ear.policy.as_mut()else{return};
 let Phase::Waiting{play:expected,ack,edge,until}=p.phase else{end(s,state,"uncertain");return};
 if expected!=play||!live(until)||if ack_now{ack}else{edge}{end(s,state,"uncertain");return}
 let (ack,edge)=(ack||ack_now,edge||!ack_now);
 if ack&&edge{
  p.phase=Phase::Verify{play};start(s,state,Kind::Verify{play});
 }else{p.phase=Phase::Waiting{play,ack,edge,until};}
 s.readback.schedule(state);
}
unsafe extern "C" fn intervention(_:P,_:S,_:S,_:S,_:S,_:P,state:P){
 let s=&mut *state.cast::<State>();
 if s.readback.ear.active(){end(s,state,"refused");}
}
unsafe extern "C" fn property(_:P,_:S,_:S,_:S,_:S,args:P,state:P){
 let s=&mut *state.cast::<State>();
 let Some(p)=s.readback.ear.policy.as_ref()else{return};
 let Some(v)=V::new(args).map(std::mem::ManuallyDrop::new).filter(|x|x.ty("(sa{sv}as)"))else{end(s,state,"refused");return};
 let changed=v.child(1);let invalid=v.child(2);
 if !["PlaybackStatus","CanPause","CanPlay","CanControl","Metadata"].iter().any(|k|
  changed.as_ref().is_some_and(|m|m.get(k).is_some())||invalid.as_ref().is_some_and(|m|
   (0..m.count()).any(|i|m.child(i).and_then(|x|x.text("s")).as_deref()==Some(k)))){return}
 if let Phase::Waiting{play,..}=p.phase{
  if one_session_edge(&v,play){advance(s,state,play,false);return}
 }
 end(s,state,"refused");
}
