//! Explicit per-action, exact-scope conversation-awareness LAB control.
use super::*;
use crate::S;
const DYNAMIC_LISTENING:&str="io.github.Lucenx9.PlasmaPods.LabListeningWrite1";
const PREPARE_MODE:&str="PrepareTrialListeningMode";
const CONFIRM_MODE:&str="ConfirmTrialListeningMode";
const CANCEL_MODE:&str="CancelTrialListeningMode";
const CONTROL:&str="io.github.Lucenx9.PlasmaPods.LabConversationWrite1";
const PREPARE:&str="PrepareTrialConversationAwareness";
const CONFIRM:&str="ConfirmTrialConversationAwareness";
const CANCEL:&str="CancelTrialConversationAwareness";
pub const XML:&str=r#"<method name="PrepareProviderConversation"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="ConfirmProviderConversation"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="CancelProviderConversation"><arg type="b" direction="out"/></method>"#;

pub const LISTENING_XML:&str=r#"<method name="PrepareProviderListening"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="ConfirmProviderListening"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="CancelProviderListening"><arg type="b" direction="out"/></method>"#;
const SET_MODE:&str="SetTrialListeningMode";
pub(super) fn mode(value:&str)->Option<&'static str>{
 MODES[..4].iter().copied().find(|m|*m==value)
}
fn token_ok(x:&str)->bool{x.len()==32&&x.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b))}
#[repr(C)] struct Arg{refs:i32,name:S,signature:S}
#[repr(C)] struct Method{refs:i32,name:S,input:*const *const Arg,output:*const *const Arg}
#[link(name="libgio-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{fn g_dbus_interface_info_lookup_method(info:P,name:S)->*const Method;}
#[link(name="libglib-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{fn g_variant_new_uint64(value:u64)->P;}
pub(super) fn has_abi(bus:P,pin:&Pin,interface:&str,methods:&[(&str,&str,&str)])->bool{
 let Some(xml)=small_call(bus,&pin.owner,PATH,"org.freedesktop.DBus.Introspectable","Introspect",NONE)
  .and_then(|v|v.child(0)?.text("s")).filter(|s|s.len()<=16_384)else{return false};
 unsafe{
  let info=crate::g_dbus_node_info_new_for_xml(c(&xml).as_ptr(),ptr::null_mut());
  if info.is_null(){return false}
  let iface=crate::g_dbus_node_info_lookup_interface(info,c(interface).as_ptr());
  let args=|p:*const *const Arg,expected:&[u8]|->bool{
   if p.is_null(){return expected.is_empty()}
   for (i,v) in expected.iter().enumerate(){
    let a=*p.add(i);
    if a.is_null()||(*a).signature.is_null()||CStr::from_ptr((*a).signature).to_bytes()!=[*v]{return false}
   }
   (*p.add(expected.len())).is_null()
  };
  let ok=!iface.is_null()&&methods.iter().copied().all(|(n,i,o)|{
   g_dbus_interface_info_lookup_method(iface,c(n).as_ptr()).as_ref()
    .is_some_and(|m|args(m.input,i.as_bytes())&&args(m.output,o.as_bytes()))
  });
  crate::g_dbus_node_info_unref(info);ok
 }
}
pub(super) fn supports(bus:P,pin:&Pin,listening:bool,dynamic:bool)->bool{
 let methods=&[(PREPARE,"ssts","s"),(CONFIRM,"sstss","b"),(CANCEL,"ssts","b")][..];
 let methods=if dynamic{&[(PREPARE_MODE,"ssts","s"),(CONFIRM_MODE,"sstss","b"),(CANCEL_MODE,"ssts","b")][..]}
   else if listening{&[(SET_MODE,"sstss","b")][..]}else{methods};
 has_abi(bus,pin,if dynamic{DYNAMIC_LISTENING}else if listening{INTERFACE}else{CONTROL},methods)
}
#[derive(Default)] pub struct Control{
 pub enabled:bool,pub listening:bool,pub dynamic:bool,pub interactive:bool,grant:Option<(&'static str,String)>,grant_scope:Option<(Binding,u64)>,offer:Option<Scope>,pending:Option<(bool,Arc<AtomicBool>)>,outcome:&'static str,outcome_listening:bool,locked:Option<Pin>,
}
struct Scope{pin:Pin,binding:Binding,caller:String,epoch:u64,previous:&'static str,desired:&'static str,ticket:String,until:u64,static_consent:Option<String>,dynamic:bool,listening:bool}
impl Control{
 pub fn install_listening_grant(&mut self,line:&str)->Option<()>{
  let ("listening",rest)=line.split_once(' ')? else{return None};
  let (desired,key)=rest.split_once(' ')?;
  if !token_ok(key){return None}
  self.grant=Some((mode(desired)?,key.to_string()));Some(())
 }
 pub fn any_listening(&self)->bool{self.listening||self.dynamic||self.interactive}
 pub fn any_conversation(&self)->bool{self.enabled||self.interactive}
 pub fn invalidate(&mut self){self.offer=None;if let Some((_,p))=self.pending.as_ref(){p.store(true,Ordering::Release);}}
 pub fn active(&self)->bool{self.pending.is_some()}
 pub fn deadline(&self)->Option<u64>{self.offer.as_ref().map(|a|a.until)}
 pub fn expire(&mut self,now:u64){if self.deadline().is_some_and(|d|d<=now){self.offer=None;}}
 pub(super) fn observe(&mut self,binding:&Binding,epoch:u64){
  if self.listening&&self.grant.is_some(){
   if let Some((prior,e))=self.grant_scope.as_ref(){
    if prior!=binding||*e!=epoch{self.grant=None;}
   }else{self.grant_scope=Some((binding.clone(),epoch));}
  }
 }
 fn choices(&self,p:&Sample,listening:bool)->Vec<&'static str>{
  if listening&&(self.dynamic||self.interactive){
   return if p.ca_write&&p.mode!="unknown" {
    p.modes.iter().copied().filter(|m|*m!=p.mode).collect()
   }else{Vec::new()}
  }
  self.choice(p,listening).into_iter().collect()
 }
 fn choice(&self,p:&Sample,listening:bool)->Option<&'static str>{
  if listening&&self.listening{
   let (mode,_)=self.grant.as_ref()?;
   (self.grant_scope.as_ref().is_some_and(|(b,e)|b==&p.binding&&*e==p.provider_epoch)&&p.ca_write&&p.mode!="unknown"&&p.mode!=*mode&&p.modes.contains(mode)).then_some(*mode)
  }else if p.ca_write{match p.ca{"on"=>Some("off"),"off"=>Some("on"),_=>None}}else{None}
 }
 pub(super) fn json(&self,sample:Option<&Sample>,pin:Option<&Pin>,listening:bool)->String{
  let locked=self.locked.as_ref().is_some_and(|p|Some(p)==pin);
  let focused=self.pending.as_ref().map(|p|p.0).or_else(||self.offer.as_ref().map(|o|o.listening));
  let other=focused.is_some_and(|v|v!=listening);
  let live=sample.filter(|p|!locked&&!other&&stamp().is_some_and(|n|n<p.regular_until));
  let choice=live.and_then(|p|self.choice(p,listening));
  let desired=choice.map_or("null".into(),|v|format!(r#""{v}""#));
  let status=if locked{"unconfirmed"}else if other{"busy-other"}else if self.active(){"checking"}
   else if self.offer.is_some(){"confirmation-required"}
   else if self.outcome.is_empty()||self.outcome_listening!=listening{"off"}else{self.outcome};
  if listening&&(self.dynamic||self.interactive){
   let choices=live.map(|p|self.choices(p,true).into_iter().map(|v|format!(r#""{v}""#)).collect::<Vec<_>>().join(",")).unwrap_or_default();
   return format!(r#"{{"state":"{status}","choices":[{choices}],"scope":"supervised-dynamic-listening-only"}}"#);
  }
  let scope=if listening{"supervised-listening-only"}else{"supervised-conversation-only"};
  format!(r#"{{"state":"{status}","desired":{desired},"scope":"{scope}"}}"#)
 }

}
fn bounds(s:&State,scope:&Scope)->bool{
 !s.sleeping&&s.provider==ProviderState::Present&&s.local.binding()==Some(&scope.binding)&&
 s.handoff.epoch()==Some(scope.binding.epoch)&&s.readback.pin.as_ref()==Some(&scope.pin)&&
 owner(s.user,SHELL).as_deref()==Some(scope.caller.as_str())
}
fn result(inv:P,v:&str){unsafe{g_dbus_method_invocation_return_value(inv,tuple(&[vtext(v)]));}}
pub unsafe fn dispatch(s:&mut State,caller:Option<&str>,method:&[u8],args:P,inv:P,state:P){
 if caller.is_none()||owner(s.user,SHELL).as_deref()!=caller{
  g_dbus_method_invocation_return_dbus_error(inv,c("org.freedesktop.DBus.Error.AccessDenied").as_ptr(),
   c("Current GNOME Shell owner required").as_ptr());return
 }
 let caller=caller.unwrap();
 let listening=matches!(method,b"PrepareProviderListening"|b"ConfirmProviderListening"|b"CancelProviderListening");
 if matches!(method,b"CancelProviderConversation"|b"CancelProviderListening"){
  let other=s.readback.control.pending.as_ref().map(|p|p.0)
   .or_else(||s.readback.control.offer.as_ref().map(|o|o.listening)).is_some_and(|v|v!=listening);
  if !other{s.readback.control.invalidate();emit_handoff(s);}
  reply(inv,!other);return
 }
 let text_arg=|i|V::new(crate::g_variant_get_child_value(args,i)).and_then(|v|v.text("s"));
 let epoch=text_arg(0);
 let desired=text_arg(1).and_then(|v|if listening{mode(&v)}else{
  match v.as_str(){"on"=>Some("on"),"off"=>Some("off"),_=>None}
 });
 if matches!(method,b"PrepareProviderConversation"|b"PrepareProviderListening"){
  let prepared=(||{
   let now=stamp()?;
   if s.readback.pending||s.readback.control.active()||s.readback.control.locked.as_ref().is_some_and(|p|Some(p)==s.readback.pin.as_ref())||s.readback.control.deadline().is_some_and(|t|now<t){return None}
   let p=s.readback.sample.as_ref().filter(|p|now<p.regular_until&&p.ca_write)?;
   let desired=desired.filter(|x|s.readback.control.choices(p,listening).contains(x))?;
   if epoch.as_deref()!=Some(p.binding.epoch.to_string().as_str()){return None}
   let o=Scope{pin:s.readback.pin.clone()?,binding:p.binding.clone(),caller:caller.into(),epoch:p.provider_epoch,
    previous:if listening{p.mode}else{p.ca},desired,ticket:proposal_review::ticket()?,until:now.checked_add(15_000)?,static_consent:None,dynamic:listening&&(s.readback.control.dynamic||s.readback.control.interactive),listening};
   (bounds(s,&o)&&pinned(s.user,&o.pin)).then_some(o)
  })();
  let text=prepared.as_ref().map(|o|o.ticket.clone()).unwrap_or_default();
  if prepared.is_some(){s.readback.control.offer=prepared;s.readback.control.outcome="";s.readback.schedule(state);emit_handoff(s);}
  result(inv,&text);return
 }
 if s.readback.pending||s.readback.control.active(){result(inv,"refused");return}
 let Some(o)=s.readback.control.offer.as_ref().filter(|o|o.listening==listening&&o.caller==caller&&Some(o.desired)==desired&&
  epoch.as_deref()==Some(o.binding.epoch.to_string().as_str())&&text_arg(2).as_deref()==Some(o.ticket.as_str())&&
  stamp().is_some_and(|n|n<o.until)&&bounds(s,o)) else{result(inv,"refused");return};
 if !pinned(s.user,&o.pin)||s.bluez.is_null(){result(inv,"refused");return}
 let mut o=s.readback.control.offer.take().unwrap();
 if listening&&s.readback.control.listening{
  let Some((_,token))=s.readback.control.grant.take().filter(|(mode,_)|*mode==o.desired) else{result(inv,"refused");return};
  o.static_consent=Some(token);
 }
 let cancel=Arc::new(AtomicBool::new(false));s.readback.control.pending=Some((listening,cancel.clone()));
 let (user,bluez)=(g_object_ref(s.user) as usize,g_object_ref(s.bluez) as usize);
 let (state,inv)=(state as usize,inv as usize);
 emit_handoff(s);
 if std::thread::Builder::new().spawn(move||{
  let outcome=run(user as P,bluez as P,&o,&cancel);
  g_object_unref(user as P);g_object_unref(bluez as P);
  g_idle_add(finish,Box::into_raw(Box::new(Done{state,inv,o,outcome})).cast());
 }).is_err(){
  g_object_unref(user as P);g_object_unref(bluez as P);
  s.readback.control.pending=None;s.readback.control.outcome_listening=listening;s.readback.control.outcome="refused";emit_handoff(s);result(inv as P,"refused");
 }
}
#[derive(PartialEq,Eq)] enum Outcome{Refused,Unconfirmed,Confirmed}
struct Done{state:usize,inv:usize,o:Scope,outcome:Outcome}
fn exact(bus:P,bluez:P,o:&Scope)->bool{
 pinned(bus,&o.pin)&&owner(bus,SHELL).as_deref()==Some(o.caller.as_str())&&bluez_live(bluez,&o.binding)&&
 small_call(bus,&o.pin.owner,PATH,INTERFACE,"CheckSelectedBinding",tuple(&[vtext(&o.binding.device),vtext(&o.binding.adapter)]))
  .as_ref().and_then(binding_epoch)==Some(o.epoch)
}
fn configured(bus:P,o:&Scope,expected:&str)->bool{
 let call=small_call(bus,&o.pin.owner,PATH,INTERFACE,"GetSelectedConversationAwareness",
  tuple(&[vtext(&o.binding.device),vtext(&o.binding.adapter)]));
 call.is_some_and(|v|same(&v,"(tsss)",o.epoch).is_some()&&v.child(1).and_then(|x|x.text("s")).as_deref()==Some("supported")&&
  v.child(2).and_then(|x|x.text("s")).as_deref()==Some(expected)&&v.child(3).and_then(|x|x.text("s")).as_deref()==Some("unknown"))
}
fn mode_observed(bus:P,o:&Scope,expected:&str,must_be_allowed:bool)->bool{
 let value=small_call(bus,&o.pin.owner,PATH,INTERFACE,"GetSelectedListeningModes",
  tuple(&[vtext(&o.binding.device),vtext(&o.binding.adapter)]));
 value.is_some_and(|v|same(&v,"(tass)",o.epoch).is_some()&&v.child(2).and_then(|x|x.text("s")).as_deref()==Some(expected)&&
  v.child(1).is_some_and(|a|{
   if a.count()>4{return false}
   let mut modes=BTreeSet::new();
   for i in 0..a.count(){
    let Some(m)=a.child(i).and_then(|x|x.text("s")).and_then(|x|mode(&x)) else{return false};
    if !modes.insert(m){return false}
   }
   !must_be_allowed||modes.contains(o.desired)
  }))
}
fn run(bus:P,bluez:P,o:&Scope,cancel:&AtomicBool)->Outcome{
 let live=||!cancel.load(Ordering::Acquire)&&stamp().is_some_and(|n|n<o.until);
 let base=||vec![vtext(&o.binding.device),vtext(&o.binding.adapter),unsafe{g_variant_new_uint64(o.epoch)}];
 if let Some(token)=o.static_consent.as_ref(){
  if !live()||!exact(bus,bluez,o)||!mode_observed(bus,o,o.previous,true)||!supports(bus,&o.pin,true,false)||!live(){return Outcome::Refused}
  let mut args=base();args.push(vtext(o.desired));args.push(vtext(token));
  let reply=V::new(unsafe{g_dbus_connection_call_sync(bus,c(&o.pin.owner).as_ptr(),c(PATH).as_ptr(),c(INTERFACE).as_ptr(),
   c(SET_MODE).as_ptr(),tuple(&args),NONE,1,5600,NONE,ptr::null_mut())});
  return if !cancel.load(Ordering::Acquire)&&reply.is_some_and(|v|v.ty("(b)")&&v.child(0).and_then(boolv)==Some(true))&&
    exact(bus,bluez,o)&&mode_observed(bus,o,o.desired,false){Outcome::Confirmed}else{Outcome::Unconfirmed}
 }
 let (interface,prepare,confirm,stop)=if o.dynamic{(DYNAMIC_LISTENING,PREPARE_MODE,CONFIRM_MODE,CANCEL_MODE)}
   else{(CONTROL,PREPARE,CONFIRM,CANCEL)};
 let pre=||if o.dynamic{mode_observed(bus,o,o.previous,true)}else{configured(bus,o,o.previous)};
 let post=||if o.dynamic{mode_observed(bus,o,o.desired,false)}else{configured(bus,o,o.desired)};
 if !live()||!exact(bus,bluez,o)||!pre()||!supports(bus,&o.pin,o.dynamic,o.dynamic)||!live(){return Outcome::Refused}
 let mut args=base();args.push(vtext(o.desired));
 let Some(challenge)=small_call(bus,&o.pin.owner,PATH,interface,prepare,tuple(&args)).and_then(|v|v.child(0)?.text("s"))
  .filter(|x|token_ok(x))else{return Outcome::Refused};
 if !exact(bus,bluez,o)||!pre()||!live(){
  let mut args=base();args.push(vtext(&challenge));let _=small_call(bus,&o.pin.owner,PATH,interface,stop,tuple(&args));
  return Outcome::Refused
 }
 let mut args=base();args.push(vtext(o.desired));args.push(vtext(&challenge));
 let reply=V::new(unsafe{g_dbus_connection_call_sync(bus,c(&o.pin.owner).as_ptr(),c(PATH).as_ptr(),c(interface).as_ptr(),
  c(confirm).as_ptr(),tuple(&args),NONE,1,5600,NONE,ptr::null_mut())});
 if !cancel.load(Ordering::Acquire)&&reply.is_some_and(|v|v.ty("(b)")&&v.child(0).and_then(boolv)==Some(true))&&
    exact(bus,bluez,o)&&post(){Outcome::Confirmed}else{Outcome::Unconfirmed}
}
unsafe extern "C" fn finish(data:P)->i32{
 let done=Box::from_raw(data.cast::<Done>());
 let s=&mut *(done.state as *mut State);
 let canceled=s.readback.control.pending.take().is_none_or(|(_,p)|p.load(Ordering::Acquire));
 let outcome=match done.outcome{
  Outcome::Refused=>"refused",
  Outcome::Confirmed if !canceled&&bounds(s,&done.o)&&pinned(s.user,&done.o.pin)=>"confirmed",
  _=>"unconfirmed",
 };
 s.readback.control.outcome_listening=done.o.listening;
 s.readback.control.outcome=outcome;
 if outcome=="unconfirmed"{s.readback.control.locked=Some(done.o.pin.clone());}
 // Re-read the device immediately after acknowledgement, before the next periodic poll.
 if done.outcome!=Outcome::Refused{s.readback.sample=None;}
 emit_handoff(s);
 result(done.inv as P,outcome);
 if outcome=="confirmed"{
  super::refresh_interactive(s,&done.o.caller,done.state as P);
 }
 0
}
