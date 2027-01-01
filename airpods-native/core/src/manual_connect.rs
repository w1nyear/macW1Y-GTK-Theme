//! Explicit one-shot local connect/release; no pairing/profile/default/radio writes.
use crate::{P,S,State,V,NONE,OBJECT,SHELL,ProviderState,c,call,mac,named_owner,pair_key,tuple,usb,vtext,
 g_dbus_method_invocation_return_dbus_error,g_dbus_method_invocation_return_value,g_variant_new_boolean,
 g_variant_get_boolean,g_idle_add,provider_guard,proposal_review};
use std::{collections::{BTreeMap,BTreeSet},ptr};
pub(super) mod transfer;
const DEVICE:&str="org.bluez.Device1";
const ADAPTER:&str="org.bluez.Adapter1";
const SINK_UUID:&str="0000110b-0000-1000-8000-00805f9b34fb";
pub const XML:&str=r#"<method name="PrepareLocalConnect"><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="ConfirmLocalConnect"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="CancelLocalConnect"><arg type="b" direction="out"/></method>"#;
pub const RELEASE_XML:&str=r#"<method name="PrepareLocalRelease"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="ConfirmLocalRelease"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="CancelLocalRelease"><arg type="b" direction="out"/></method>"#;
pub const NOTICE_XML:&str=r#"<method name="PrepareNoticeRelease"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="ConfirmNoticeRelease"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="b" direction="out"/></method><method name="CancelNoticeRelease"><arg type="b" direction="out"/></method>"#;
pub const RETURN_XML:&str=r#"<method name="PrepareReturnShortcut"><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="ConfirmReturnShortcut"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="b" direction="out"/></method><method name="CancelReturnShortcut"><arg type="b" direction="out"/></method>"#;
#[link(name="libgobject-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{fn g_object_ref(value:P)->P;fn g_object_unref(value:P);}
#[derive(Clone,Copy,Eq,PartialEq)]
enum Action{Connect,Release(u64),Return(u64)}
impl Action{
 fn release(self)->bool{matches!(self,Self::Release(_))}
 fn shortcut(self)->bool{matches!(self,Self::Return(_))}
}
#[link(name="libgio-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{
 fn g_dbus_connection_call(bus:P,dest:S,path:S,iface:S,method:S,args:P,ty:P,
  flags:i32,ms:i32,cancel:P,ready:unsafe extern "C" fn(P,P,P),data:P);
 fn g_dbus_connection_call_finish(bus:P,result:P,error:*mut P)->P;
}
#[derive(Default)]
pub struct Control{pub transfer:transfer::Control,pub enabled:bool,pub release_enabled:bool,pub notice_enabled:bool,pub return_enabled:bool,shortcut:Option<(Grant,Option<crate::phone_advisory::Issuer>)>,shortcut_job:bool,shortcut_result:&'static str,notice:Option<(Grant,Option<crate::phone_advisory::Issuer>)>,notice_job:bool,notice_result:&'static str,available:bool,grant:Option<Grant>,job:bool,job_release:bool,dispatched:bool,invalidated:bool}
#[derive(Clone,Eq,PartialEq)]
struct Target{owner:String,key:crate::freshness::Key}
struct Grant{action:Action,target:Target,caller:String,selector:String,challenge:String,expires:u64}
struct Pending{data:P,inv:P,grant:Grant,quiet_until:Option<u64>,issuer:Option<crate::phone_advisory::Issuer>}
impl Control{
 pub fn armed(&mut self){self.available=true;}
 // Provider launch and local BlueZ actions must not overlap, including the
 // short pre-name-owner transition and unconsumed local consent.
 pub fn blocks_managed(&self)->bool{
  self.transfer.busy()||self.blocks_transfer()
 }
 fn blocks_transfer(&self)->bool{
  self.job||proposal_review::now().is_some_and(|now|
   self.grant.as_ref().is_some_and(|g|now<g.expires)||
   self.notice.as_ref().is_some_and(|(g,_)|now<g.expires)||
   self.shortcut.as_ref().is_some_and(|(g,_)|now<g.expires))
 }
 pub fn invalidate(&mut self){self.transfer.revoke();self.grant=None;self.notice=None;self.invalidate_shortcut();if self.job{self.invalidated=true;}}
 pub fn invalidate_shortcut(&mut self){
  if self.shortcut.take().is_some(){self.shortcut_result="off";}
  if self.shortcut_job&&!self.dispatched{self.invalidated=true;}
 }
 pub fn shortcut_deadline(&self)->Option<u64>{self.shortcut.as_ref().map(|(g,_)|g.expires)}
 pub fn expire_shortcut(&mut self)->bool{
  if self.shortcut_deadline().is_some_and(|d|!proposal_review::now().is_some_and(|n|n<d)){self.invalidate_shortcut();return true}
  false
 }
 pub fn shortcut_status(&self)->&'static str{
  if self.shortcut_job{return if self.dispatched{"dispatched-unverified"}else{"checking"}}
  if let Some((_,issuer))=self.shortcut.as_ref().filter(|(g,_)|proposal_review::now().is_some_and(|n|n<g.expires)){return if issuer.is_some(){"armed"}else{"confirmation-required"}}
  if self.shortcut_result.is_empty(){"off"}else{self.shortcut_result}
 }
 pub fn invalidate_notice(&mut self){
  self.notice=None;
  if self.notice_job&&!self.dispatched{self.invalidated=true;}
 }
 pub fn invalidate_release(&mut self){
  self.invalidate_notice();
  if self.grant.as_ref().is_some_and(|g|g.action.release()){self.grant=None;}
  if self.job&&self.job_release&&!self.dispatched{self.invalidated=true;}
 }
 pub fn notice_deadline(&self)->Option<u64>{self.notice.as_ref().map(|(g,_)|g.expires)}
 pub fn expire_notice(&mut self)->bool{
  if self.notice_deadline().is_some_and(|d|!proposal_review::now().is_some_and(|n|n<d)){
   self.notice=None;self.notice_result="off";return true
  }
  false
 }
 pub fn notice_status(&self)->&'static str{
  if self.notice_job{return if self.dispatched{"dispatched-unverified"}else{"checking"}}
  if let Some((grant,issuer))=self.notice.as_ref().filter(|(g,_)|proposal_review::now().is_some_and(|n|n<g.expires)){
   let _=grant;
   return if issuer.is_some(){"armed"}else{"confirmation-required"}
  }
  if self.notice_result.is_empty(){"off"}else{self.notice_result}
 }
 pub fn withdrawn(&mut self){self.available=false;self.invalidate();}
}
fn bool_exact(obj:&V,key:&str,value:bool)->bool{
 obj.get(key).is_some_and(|p|p.ty("b")&&(unsafe{g_variant_get_boolean(p.0)}!=0)==value)
}
fn usb_selector(value:&str)->bool{
 value.len()==9&&value.bytes().enumerate().all(|(i,b)|if i==4{b==b':'}else{b.is_ascii_digit()||(b'a'..=b'f').contains(&b)})
}
fn adapter_usb(path:&str)->Option<String>{
 if cfg!(debug_assertions){
  if let Some(map)=option_env!("AIRPODS_BUILD_TEST_CONNECT_USB"){
   return map.split(',').filter_map(|v|v.split_once('=')).find_map(|(p,id)|(p==path&&usb_selector(id)).then(||id.into()));
  }
 }
 usb(path)
}
fn snapshot(bus:P,selector:&str,action:Action)->Option<Target>{
 if (action.release()||action.shortcut()||selector!="auto")&&!usb_selector(selector){return None}
 let owner=named_owner(bus,"org.bluez")?;
 let data=call(bus,&owner,"/",OBJECT,"GetManagedObjects",NONE)?;
 if !data.ty("(a{oa{sa{sv}}})"){return None}
 let rows=data.child(0)?;
 if rows.count()>2048{return None}
 let mut objects=BTreeMap::new();
 for n in 0..rows.count(){
  let row=rows.child(n)?;
  if objects.insert(row.child(0)?.text("o")?,row.child(1)?).is_some(){return None}
 }
 let mut adapters=BTreeMap::new();
 let mut selected=BTreeSet::new();
 for (path,ifaces) in &objects{
  if let Some(a)=ifaces.get(ADAPTER){
   if selector!="auto"&&adapter_usb(path).as_deref()!=Some(selector){continue}
   // Include even unpowered duplicate controllers in matching the selector.
   selected.insert(path.as_str());
   if bool_exact(&a,"Powered",true){adapters.insert(path.clone(),mac(a.field("Address","s")?)?);}
  }
 }
 if selector!="auto"&&selected.len()!=1{return None}
 let mut candidates=vec![];
 let mut connected=0;
 for (path,ifaces) in &objects{
  let Some(d)=ifaces.get(DEVICE)else{continue};
  if !d.field("Name","s").is_some_and(|name|name.split(|c:char|!c.is_ascii_alphanumeric())
      .any(|word|word.eq_ignore_ascii_case("AirPods"))){continue}
  if bool_exact(&d,"Connected",true){connected+=1;}
  else if !bool_exact(&d,"Connected",false){return None}
  // Connect requires a disconnected target; release requires an active resolved record.
  if !bool_exact(&d,"Connected",action.release()){continue}
  if action.release()&&!bool_exact(&d,"ServicesResolved",true){return None}
  // Disconnected Device1 usually has ServicesResolved=false; require a known
  // typed property and passive resolved model scope, never query GATT actively.
  if action.shortcut()&&!d.get("ServicesResolved").is_some_and(|v|v.ty("b")){return None}
  let adapter=d.field("Adapter","o")?;
  if !adapters.contains_key(&adapter){continue}
  if !bool_exact(&d,"Paired",true)||!bool_exact(&d,"Blocked",false){continue}
  let uuids=d.get("UUIDs")?;
  if !uuids.ty("as")||uuids.count()>128||!(0..uuids.count()).any(|i|uuids.child(i)
      .and_then(|x|x.text("s")).is_some_and(|x|x.eq_ignore_ascii_case(SINK_UUID))){continue}
  if (action.release()||action.shortcut())&&!crate::device_information::is_a3047(&rows,path){return None}
  candidates.push(pair_key(path,&d,&adapters)?);
 }
 if connected!=usize::from(action.release())||candidates.len()!=1||named_owner(bus,"org.bluez").as_deref()!=Some(owner.as_str()){return None}
 Some(Target{owner,key:candidates.pop()?})
}
fn stable(s:&State,caller:&str)->bool{
 s.connect.available&&!s.sleeping&&!s.hd.enabled&&!s.managed.blocks_manual()&&!s.readback.ear.write_pending()&&s.provider_watched&&provider_guard::probe(s.user)==ProviderState::Clear
   &&named_owner(s.user,SHELL).as_deref()==Some(caller)
}
fn ready_for_action(s:&State,target:&Target,action:Action)->bool{
 match action{
  Action::Connect|Action::Return(_)=>true,
  Action::Release(epoch)=>{
   let evidence=s.handoff.local();
   s.handoff.epoch()==Some(epoch)&&s.local.binding().is_some_and(|b|
     b.epoch==epoch&&b.owner==target.owner&&b.device==target.key.path)
     &&s.local.review_ready()&&evidence.idle_view=="quiet-view"&&evidence.playback=="none"
     &&evidence.capture=="none"&&evidence.communication=="unknown"
  }
 }
}
unsafe fn reply(inv:P,v:&str){g_dbus_method_invocation_return_value(inv,tuple(&[vtext(v)]));}
pub unsafe fn handle(s:&mut State,method:&[u8],caller:Option<&str>,args:P,inv:P,data:P){
 if caller.is_none()||named_owner(s.user,SHELL).as_deref()!=caller{
  g_dbus_method_invocation_return_dbus_error(inv,c("org.freedesktop.DBus.Error.AccessDenied").as_ptr(),
    c("Current GNOME Shell owner required").as_ptr());return
 }
 let caller=caller.unwrap();
 if s.connect.transfer.busy(){
  if method.starts_with(b"Cancel"){g_dbus_method_invocation_return_value(inv,tuple(&[g_variant_new_boolean(0)]));}
  else{reply(inv,if method.starts_with(b"Prepare"){""}else{"refused"});}
  return
 }
 let release=matches!(method,b"PrepareLocalRelease"|b"ConfirmLocalRelease"|b"CancelLocalRelease");
 if matches!(method,b"CancelLocalConnect"|b"CancelLocalRelease"){
  let canceled=!s.connect.job||!s.connect.dispatched;
  if canceled{
   if release{s.connect.invalidate_release();}
   else{
    if s.connect.grant.as_ref().is_some_and(|g|!g.action.release()){s.connect.grant=None;}
    if s.connect.job&&!s.connect.job_release{s.connect.invalidated=true;}
   }
  }
  g_dbus_method_invocation_return_value(inv,tuple(&[g_variant_new_boolean(i32::from(canceled))]));return
 }
 let text=|i|V::new(args).map(std::mem::ManuallyDrop::new).and_then(|a|a.child(i)?.text("s"));
 let selector=text(0).unwrap_or_default();
 let prepare=matches!(method,b"PrepareLocalConnect"|b"PrepareLocalRelease");
 if prepare{s.connect.invalidate_shortcut();crate::emit_handoff(s);}
 let action=if release{
   let Some(epoch)=text(1).and_then(|v|v.parse::<u64>().ok().filter(|n|*n>0&&n.to_string()==v))else{
    reply(inv,if prepare{""}else{"refused"});return
   };
   Action::Release(epoch)
  }else{Action::Connect};
 if prepare{
  let next=(||{
   if s.connect.job||!stable(s,caller){return None}
   let target=snapshot(s.bluez,&selector,action)?;
   if !stable(s,caller)||!ready_for_action(s,&target,action){return None}
   Some(Grant{action,target,caller:caller.into(),selector,challenge:proposal_review::ticket()?,
     expires:proposal_review::now()?.checked_add(15_000)?})
  })();
  let token=next.as_ref().map(|a|a.challenge.clone()).unwrap_or_default();
  s.connect.grant=next;
  reply(inv,&token);return
 }
 let Some(ticket)=text(if release{2}else{1})else{reply(inv,"refused");return};
 if s.connect.job||!s.connect.grant.as_ref().is_some_and(|a|a.action==action&&a.caller==caller&&a.selector==selector&&a.challenge==ticket){
  reply(inv,"refused");return
 }
 let grant=s.connect.grant.take().unwrap(); // consume before queueing any work
 s.connect.job=true;
 s.connect.job_release=action.release();
 s.connect.dispatched=false;
 s.connect.invalidated=false;
 let pending=Box::into_raw(Box::new(Pending{data,inv,grant,quiet_until:None,issuer:None})).cast();
 g_idle_add(dispatch,pending);
}
unsafe extern "C" fn dispatch(data:P)->i32{
 let p=&*data.cast::<Pending>();
 let s=&mut *p.data.cast::<State>();
 let grant=&p.grant;
 let ok=!s.connect.invalidated&&stable(s,&grant.caller)&&
   proposal_review::now().is_some_and(|n|n<grant.expires)&&
   ready_for_action(s,&grant.target,grant.action)&&
   snapshot(s.bluez,&grant.selector,grant.action).as_ref()==Some(&grant.target)&&
   ready_for_action(s,&grant.target,grant.action)&&
   stable(s,&grant.caller)&&proposal_review::now().is_some_and(|n|n<grant.expires)&&
   named_owner(s.bluez,"org.bluez").as_deref()==Some(grant.target.owner.as_str());
 let shortcut_ok=!grant.action.shortcut()||p.issuer.as_ref().zip(s.phone.shortcut().as_ref()).is_some_and(|(i,r)|i.matches(r));
 let quiet_ok=if grant.action.release()&&p.inv.is_null(){
  p.quiet_until.is_some_and(|until|proposal_review::now().is_some_and(|n|n<until))
   &&p.issuer.as_ref().zip(s.phone.notice().as_ref()).is_some_and(|(i,r)|i.matches(r))
 }else{true};
 if !ok||!quiet_ok||!shortcut_ok{
  s.connect.job=false;
  let p=Box::from_raw(data.cast::<Pending>());
  if p.inv.is_null(){if p.grant.action.shortcut(){s.connect.shortcut_job=false;s.connect.shortcut_result="refused";}else{s.connect.notice_job=false;s.connect.notice_result="refused";}crate::emit_handoff(s);}
  else{reply(p.inv,"refused");}return 0;
 }
 s.connect.dispatched=true;
 if s.connect.transfer.handback.enabled{
  transfer::handback::connect_dispatched(s,&p.grant,!p.inv.is_null());
 }
 if p.inv.is_null(){crate::emit_handoff(s);}
 // Destination is the immutable unique owner, never the well-known name.
 g_dbus_connection_call(s.bluez,c(&grant.target.owner).as_ptr(),c(&grant.target.key.path).as_ptr(),
  c(DEVICE).as_ptr(),c(if grant.action.release(){"Disconnect"}else{"Connect"}).as_ptr(),NONE,NONE,1,8000,NONE,completed,data);
 0
}
unsafe extern "C" fn completed(conn:P,result:P,data:P){
 let p=Box::from_raw(data.cast::<Pending>());
 let s=&mut *p.data.cast::<State>();
 let acknowledgment=V::new(g_dbus_connection_call_finish(conn,result,ptr::null_mut())).is_some_and(|r|r.ty("()"));
 let certain=acknowledgment&&!s.connect.invalidated&&stable(s,&p.grant.caller)&&
   named_owner(s.bluez,"org.bluez").as_deref()==Some(p.grant.target.owner.as_str());
 s.connect.job=false;
 let outcome=if certain{"accepted-unverified"}else{"uncertain"};
 if s.connect.transfer.handback.enabled{
  transfer::handback::connect_completed(s,&p.grant,!p.inv.is_null(),certain);
  crate::emit_handoff(s);
 }
 if p.inv.is_null(){if p.grant.action.shortcut(){s.connect.shortcut_job=false;s.connect.shortcut_result=outcome;}else{s.connect.notice_job=false;s.connect.notice_result=outcome;}crate::emit_handoff(s);}
 else{reply(p.inv,outcome);}

}
pub fn bluez_edge(ctrl:&mut Control,member:&[u8],args:P){
 if !ctrl.enabled&&!ctrl.release_enabled&&!ctrl.notice_enabled&&!ctrl.return_enabled&&!ctrl.transfer.enabled{return}
 if member==b"NameOwnerChanged"{ctrl.invalidate();return}
 if matches!(member,b"InterfacesRemoved"|b"InterfacesAdded"){
  let Some(value)=V::new(args).map(std::mem::ManuallyDrop::new).and_then(|a|a.child(1))else{ctrl.invalidate();return};
  let key=if member==b"InterfacesRemoved"{"s"}else{"{sa{sv}}"};
  let affects=(0..value.count()).any(|i|value.child(i).and_then(|row|
    if key=="s"{row.text("s")}else{row.child(0)?.text("s")}).is_some_and(|name|name==DEVICE||name==ADAPTER));
  if affects{ctrl.invalidate();}
  else if ctrl.release_enabled||ctrl.notice_enabled||ctrl.return_enabled||ctrl.transfer.enabled{
   // GATT cache removal/reappearance can change model eligibility pre-dispatch.
   ctrl.transfer.connection_edge();ctrl.invalidate_release();ctrl.invalidate_shortcut();
  }
 }
 if member==b"PropertiesChanged"{
  let Some(a)=V::new(args).map(std::mem::ManuallyDrop::new)else{ctrl.invalidate();return};
  let iface=a.child(0).and_then(|x|x.text("s"));
  let fields=match iface.as_deref(){Some(DEVICE)=>&["Paired","Blocked","Address","Adapter","Name","UUIDs"][..],
   Some(ADAPTER)=>&["Powered","Address"][..],
   Some("org.bluez.GattService1"|"org.bluez.GattCharacteristic1")=>{
    ctrl.transfer.connection_edge();ctrl.invalidate_release();ctrl.invalidate_shortcut();return
   },_=>return};
  let (to,invalid)=(a.child(1),a.child(2));
  let has=|k:&str|to.as_ref().is_some_and(|d|d.get(k).is_some())||
    invalid.as_ref().is_some_and(|d|(0..d.count()).any(|i|d.child(i).and_then(|c|c.text("s")).as_deref()==Some(k)));
  if fields.iter().any(|f|has(f)){ctrl.invalidate();}
  else if iface.as_deref()==Some(DEVICE)&&(has("Connected")||has("ServicesResolved")){
   ctrl.invalidate_release();ctrl.invalidate_shortcut();
   ctrl.transfer.connection_edge();
   if has("Connected"){ctrl.grant=None;}
   if ctrl.job&&!ctrl.dispatched{ctrl.invalidated=true;}
  }
 }
}

pub unsafe fn handle_notice(s:&mut State,method:&[u8],caller:Option<&str>,args:P,inv:P){
 if caller.is_none()||named_owner(s.user,SHELL).as_deref()!=caller{
  g_dbus_method_invocation_return_dbus_error(inv,c("org.freedesktop.DBus.Error.AccessDenied").as_ptr(),c("Current GNOME Shell owner required").as_ptr());return
 }
 let caller=caller.unwrap();
 let reply_bool=|v|g_dbus_method_invocation_return_value(inv,tuple(&[g_variant_new_boolean(i32::from(v))]));
 if s.connect.transfer.busy(){
  if method==b"PrepareNoticeRelease"{reply(inv,"");}else{reply_bool(false);}
  return
 }
 if method==b"CancelNoticeRelease"{
  let canceled=!s.connect.notice_job||!s.connect.dispatched;
  if canceled{
   s.connect.notice=None;
   if s.connect.notice_job{s.connect.invalidated=true;}
   s.connect.notice_result="off";
   crate::emit_handoff(s);
  }
  reply_bool(canceled);return
 }
 let text=|i|V::new(args).map(std::mem::ManuallyDrop::new).and_then(|a|a.child(i)?.text("s"));
 let prepare=method==b"PrepareNoticeRelease";
 if prepare{s.connect.invalidate_shortcut();}
 let scope=(||{
  let selector=text(0)?;
  let epoch=text(1).and_then(|v|v.parse::<u64>().ok().filter(|n|*n>0&&n.to_string()==v))?;
  let action=Action::Release(epoch);
  if s.connect.job||!s.phone.can_watch_notice()||!stable(s,caller){return None}
  let target=snapshot(s.bluez,&selector,action)?;
  if !ready_for_action(s,&target,action)||!stable(s,caller){return None}
  Some((selector,epoch,action,target,proposal_review::now()?))
 })();
 if prepare{
  let challenge=(||{
   let (selector,_,action,target,now)=scope?;
   if s.connect.notice.as_ref().is_some_and(|(g,_)|now<g.expires){return None}
   let challenge=proposal_review::ticket()?;
   s.connect.notice_result="off";
   s.connect.notice=Some((Grant{action,target,caller:caller.into(),selector,challenge:challenge.clone(),expires:now.checked_add(15_000)?},None));
   Some(challenge)
  })().unwrap_or_default();
  s.phone.rearm_notice(s.connect.notice_deadline());
  crate::emit_handoff(s);
  reply(inv,&challenge);return
 }
 let armed=(||{
  let (selector,epoch,action,target,now)=scope?;
  let (g,issued)=s.connect.notice.as_mut()?;
  if issued.is_some()||g.action!=action||g.target!=target||g.selector!=selector||
    g.caller!=caller||text(2).as_deref()!=Some(g.challenge.as_str())||now>=g.expires{return None}
  let expiry=now.checked_add(30_000)?;
  let issuer=crate::phone_advisory::Issuer::publish_notice(proposal_review::ticket()?,proposal_review::ticket()?,epoch,now,expiry)?;
  *issued=Some(issuer);g.expires=expiry;g.challenge.clear();Some(())
 })().is_some();
 crate::emit_handoff(s);reply_bool(armed);
}
pub unsafe fn notice(s:&mut State,data:P){
 let Some(receipt)=s.phone.notice() else{return};
 if s.connect.job||s.connect.transfer.busy()||!s.connect.notice.as_ref().and_then(|(_,i)|i.as_ref()).is_some_and(|i|i.matches(&receipt)){return}
 let (grant,issuer)=s.connect.notice.take().unwrap(); // consume before any worker/guard; never retry
 let binding=s.local.binding().cloned().filter(|_|ready_for_action(s,&grant.target,grant.action));
 let Some(binding)=binding.filter(|_|stable(s,&grant.caller))else{s.connect.notice_result="refused";crate::emit_handoff(s);return};
 if s.user.is_null(){return}
 s.connect.notice_job=true;s.connect.job=true;s.connect.job_release=true;s.connect.dispatched=false;s.connect.invalidated=false;
 let ptr=Box::into_raw(Box::new(Pending{data,inv:NONE,grant,quiet_until:None,issuer})) as usize;
 let bus=g_object_ref(s.user) as usize;
 if std::thread::Builder::new().spawn(move||{
  let mut p=Box::from_raw(ptr as *mut Pending);
  p.quiet_until=crate::provider_graph::sample_quiet(bus as P,&binding,p.grant.expires);
  g_object_unref(bus as P);
  g_idle_add(dispatch,Box::into_raw(p).cast());
 }).is_err(){
  drop(Box::from_raw(ptr as *mut Pending));g_object_unref(bus as P);
  s.connect.notice_job=false;s.connect.job=false;s.connect.notice_result="refused";
 }
 crate::emit_handoff(s);
}

// An explicitly user-operated same-UID Shortcut may submit one connect request.
// No remote identity/phone state is established by the receipt.
pub unsafe fn handle_shortcut(s:&mut State,method:&[u8],caller:Option<&str>,args:P,inv:P){
 if caller.is_none()||named_owner(s.user,SHELL).as_deref()!=caller{
  g_dbus_method_invocation_return_dbus_error(inv,c("org.freedesktop.DBus.Error.AccessDenied").as_ptr(),
    c("Current GNOME Shell owner required").as_ptr());return
 }
 let caller=caller.unwrap();
 let reply_bool=|v|g_dbus_method_invocation_return_value(inv,tuple(&[g_variant_new_boolean(i32::from(v))]));
 if method==b"CancelReturnShortcut"{
  let canceled=!s.connect.shortcut_job||!s.connect.dispatched;
  if canceled{s.connect.invalidate_shortcut();s.connect.shortcut_result="off";crate::emit_handoff(s);}
  reply_bool(canceled);return
 }
 let text=|i|V::new(args).map(std::mem::ManuallyDrop::new).and_then(|a|a.child(i)?.text("s"));
 let prepare=method==b"PrepareReturnShortcut";
 if s.connect.transfer.busy(){if prepare{reply(inv,"");}else{reply_bool(false);}return}
 let scope=(||{
  let selector=text(0)?;
  if s.connect.job||!s.phone.can_watch_notice()||!stable(s,caller){return None}
  // Disconnected devices have no connected Observer epoch. Bind to exact
  // current Device1+Adapter1+unique BlueZ owner and assign a fresh local grant
  // scope number, not a fabricated physical or connected lease epoch.
  let target=snapshot(s.bluez,&selector,Action::Return(0))?;
  if !stable(s,caller){return None}
  Some((selector,target,proposal_review::now()?))
 })();
 if prepare{
  let challenge=(||{
   let (selector,target,now)=scope?;
   if s.connect.shortcut.as_ref().is_some_and(|(g,_)|now<g.expires){return None}
   // Mutually exclude independently prepared local/manual/release grants.
   s.connect.grant=None;s.connect.invalidate_notice();
   let challenge=proposal_review::ticket()?;
   let epoch=u64::from_str_radix(&challenge[..16],16).ok()?.max(1);
   s.connect.shortcut_result="off";
   s.connect.shortcut=Some((Grant{action:Action::Return(epoch),target,caller:caller.into(),selector,challenge:challenge.clone(),expires:now.checked_add(15_000)?},None));
   Some(challenge)
  })().unwrap_or_default();
  s.phone.rearm_notice(s.connect.notice_deadline().into_iter().chain(s.connect.shortcut_deadline()).min());
  crate::emit_handoff(s);reply(inv,&challenge);return
 }
 let armed=(||{
  let (selector,target,now)=scope?;
  let (g,issued)=s.connect.shortcut.as_mut()?;
  let Action::Return(epoch)=g.action else{return None};
  if issued.is_some()||g.target!=target||g.selector!=selector||
    g.caller!=caller||text(1).as_deref()!=Some(g.challenge.as_str())||now>=g.expires{return None}
  let expiry=now.checked_add(30_000)?;
  let issuer=crate::phone_advisory::Issuer::publish_shortcut(proposal_review::ticket()?,proposal_review::ticket()?,epoch,now,expiry)?;
  *issued=Some(issuer);g.expires=expiry;g.challenge.clear();Some(())
 })().is_some();
 s.phone.rearm_notice(s.connect.notice_deadline().into_iter().chain(s.connect.shortcut_deadline()).min());
 crate::emit_handoff(s);reply_bool(armed);
}
pub unsafe fn shortcut(s:&mut State,data:P){
 let Some(receipt)=s.phone.shortcut() else{return};
 if s.connect.job||s.connect.transfer.busy()||!s.connect.shortcut.as_ref().and_then(|(_,i)|i.as_ref()).is_some_and(|i|i.matches(&receipt)){return}
 let (grant,issuer)=s.connect.shortcut.take().unwrap(); // consume before any dispatch, no retry
 if !stable(s,&grant.caller){s.connect.shortcut_result="refused";crate::emit_handoff(s);return}
 s.connect.shortcut_job=true;s.connect.job=true;s.connect.job_release=false;s.connect.dispatched=false;s.connect.invalidated=false;
 let pending=Box::into_raw(Box::new(Pending{data,inv:NONE,grant,quiet_until:None,issuer})).cast();
 g_idle_add(dispatch,pending);
 crate::emit_handoff(s);
}
